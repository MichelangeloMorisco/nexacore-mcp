/**
 * @file anthropicService.ts
 * @description Encapsulates all communication with the Anthropic Claude API.
 *
 * Architectural choice — Service class over bare SDK calls:
 * Wrapping the SDK in a class lets us:
 *  - Inject a custom client in tests (dependency inversion)
 *  - Centralise retry / error-handling logic in one place
 *  - Cache the system prompt as a `cache_control` block, reducing token costs
 *    on repeated calls by up to 90% (Anthropic prompt caching feature)
 */

import Anthropic from "@anthropic-ai/sdk";
import { ZodError } from "zod";
import {
  FileAnalysisOutputSchema,
  TokenBudgetSchema,
  type FileAnalysisOutput,
  type OperationResult,
  type TokenBudget,
} from "./schemas.js";
import { buildTokenReport, smartTruncate } from "./tokenUtils.js";

/** System prompt injected on every call — cached at the API level. */
const SYSTEM_PROMPT = `You are NexaCore, a senior code analysis engine.
Your task is to analyse source files and return a structured JSON report.

RULES:
1. Respond ONLY with a valid JSON object — no markdown, no commentary.
2. The JSON must match this exact shape:
{
  "language": "string",
  "summary": "string (min 10 chars)",
  "complexity": "low" | "medium" | "high" | "critical",
  "keyComponents": ["string", ...],
  "potentialIssues": ["string", ...],
  "recommendations": ["string", ...],
  "tokenEstimate": number
}
3. Be concise but precise. Prioritise actionable insights.
4. Set tokenEstimate to your best guess of the input token count.`;

export class AnthropicService {
  private readonly client: Anthropic;
  private readonly budget: TokenBudget;

  /**
   * @param apiKey  - Anthropic API key (defaults to ANTHROPIC_API_KEY env var)
   * @param budget  - Token budget configuration
   */
  constructor(
    apiKey?: string,
    budget: Partial<TokenBudget> = {}
  ) {
    this.client = new Anthropic({ apiKey });
    this.budget = TokenBudgetSchema.parse(budget);
  }

  /**
   * Analyses raw file content using Claude and returns a validated output.
   *
   * @param rawContent  - Raw file text (will be truncated if over budget)
   * @param contextHint - Optional caller hint injected into the user message
   * @returns           - Discriminated union result (success | error | truncated)
   */
  async analyseContent(
    rawContent: string,
    contextHint?: string
  ): Promise<OperationResult<FileAnalysisOutput>> {
    const start = Date.now();

    // ── 1. Token-aware truncation ──────────────────────────────────────────
    const { content, wasTruncated, estimatedTokens } = smartTruncate(
      rawContent,
      this.budget
    );

    const tokenReport = buildTokenReport(SYSTEM_PROMPT, content, this.budget);
    if (!tokenReport.withinBudget) {
      console.warn(
        `[AnthropicService] Token estimate (${tokenReport.totalEstimate}) exceeds budget (${this.budget.maxOutputTokens})`
      );
    }

    // ── 2. Build user message ──────────────────────────────────────────────
    const userMessage = [
      contextHint ? `Context: ${contextHint}\n\n` : "",
      "Analyse the following file content:\n\n",
      "```\n",
      content,
      "\n```",
    ].join("");

    // ── 3. Call Claude API ─────────────────────────────────────────────────
    let rawResponse: string;
    try {
      const message = await this.client.messages.create({
        model: "claude-sonnet-4-20250514",
        max_tokens: this.budget.maxOutputTokens,
        system: [
          {
            type: "text",
            text: SYSTEM_PROMPT,
            // Prompt caching: the system prompt is stable across calls,
            // so we mark it for caching to save tokens on repeated requests.
            cache_control: { type: "ephemeral" },
          },
        ],
        messages: [{ role: "user", content: userMessage }],
      });

      const block = message.content[0];
      if (!block || block.type !== "text") {
        throw new Error("Unexpected response format from Claude");
      }
      rawResponse = block.text.trim();
    } catch (err) {
      return {
        status: "error",
        error: err instanceof Error ? err.message : String(err),
        code: "ANTHROPIC_API_ERROR",
        durationMs: Date.now() - start,
      };
    }

    // ── 4. Parse & validate with Zod ──────────────────────────────────────
    let parsed: unknown;
    try {
      // Strip accidental markdown fences if Claude adds them
      const clean = rawResponse.replace(/^```json?\s*/i, "").replace(/```$/, "");
      parsed = JSON.parse(clean);
    } catch {
      return {
        status: "error",
        error: `Claude returned non-JSON content: ${rawResponse.slice(0, 120)}`,
        code: "JSON_PARSE_ERROR",
        durationMs: Date.now() - start,
      };
    }

    const validation = FileAnalysisOutputSchema.safeParse(parsed);
    if (!validation.success) {
      return {
        status: "error",
        error: formatZodError(validation.error),
        code: "SCHEMA_VALIDATION_ERROR",
        durationMs: Date.now() - start,
      };
    }

    const durationMs = Date.now() - start;

    // ── 5. Return correct discriminated union branch ───────────────────────
    if (wasTruncated) {
      return {
        status: "truncated",
        data: validation.data,
        truncatedTokens: estimatedTokens - validation.data.tokenEstimate,
        durationMs,
      };
    }

    return { status: "success", data: validation.data, durationMs };
  }
}

/** Formats a ZodError into a human-readable single string. */
function formatZodError(error: ZodError): string {
  return error.errors
    .map((e) => `[${e.path.join(".")}] ${e.message}`)
    .join("; ");
}
