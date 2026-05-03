/**
 * @file schemas.ts
 * @description Schema-first contract definitions using Zod.
 *
 * Architectural choice — Discriminated Unions for server state:
 * Instead of a generic `{ status: string, data?: any }` shape, we use
 * discriminated unions so TypeScript can narrow the type at compile-time
 * based on the `status` field. This eliminates entire classes of runtime
 * errors (accessing `.data` on an error state, etc.) and makes every
 * state transition explicit and exhaustive.
 */

import { z } from "zod";

// ── Supported file extensions ─────────────────────────────────────────────────
const SUPPORTED_EXTENSIONS = [
  ".ts", ".js", ".py", ".java", ".go", ".rs",
  ".json", ".yaml", ".yml", ".md", ".txt", ".sql",
] as const;

/**
 * Input schema for the FileAnalyzer MCP tool.
 * Validates path, extension, and analysis depth before any I/O occurs.
 */
export const FileAnalyzerInputSchema = z.object({
  /** Absolute or relative path to the file to analyse */
  filePath: z
    .string()
    .min(1, "filePath cannot be empty")
    .refine(
      (p) => !p.includes(".."),
      "Path traversal (..) is not allowed for security reasons"
    ),

  /** File extension — must be in the supported set */
  extension: z.enum(SUPPORTED_EXTENSIONS, {
    errorMap: () => ({
      message: `Extension must be one of: ${SUPPORTED_EXTENSIONS.join(", ")}`,
    }),
  }),

  /**
   * Analysis depth controls how deeply Claude inspects the file:
   *  1 = surface (name, size, language)
   *  2 = structural (imports, exports, top-level declarations)
   *  3 = semantic  (business logic, patterns, anti-patterns)
   */
  analysisDepth: z.union([z.literal(1), z.literal(2), z.literal(3)], {
    errorMap: () => ({ message: "analysisDepth must be 1, 2, or 3" }),
  }),

  /** Optional caller-supplied context injected into the system prompt */
  contextHint: z.string().max(500).optional(),
});

export type FileAnalyzerInput = z.infer<typeof FileAnalyzerInputSchema>;

// ── AI analysis output schema ─────────────────────────────────────────────────

/**
 * Structured output that Claude must return.
 * Using a strict schema here means any hallucinated fields are stripped
 * and missing required fields surface as validation errors — not silent bugs.
 */
export const FileAnalysisOutputSchema = z.object({
  language: z.string(),
  summary: z.string().min(10),
  complexity: z.enum(["low", "medium", "high", "critical"]),
  keyComponents: z.array(z.string()).min(1),
  potentialIssues: z.array(z.string()),
  recommendations: z.array(z.string()),
  tokenEstimate: z.number().int().positive(),
});

export type FileAnalysisOutput = z.infer<typeof FileAnalysisOutputSchema>;

// ── Discriminated Union: server operation states ──────────────────────────────

/**
 * Every async operation in NexaCore returns one of these three shapes.
 * The discriminant field `status` lets TypeScript narrow the union:
 *
 * @example
 * if (result.status === "success") {
 *   console.log(result.data); // TypeScript knows .data exists here
 * } else if (result.status === "error") {
 *   console.error(result.error); // .error is only available in this branch
 * }
 */
export type OperationResult<T> =
  | { status: "success"; data: T; durationMs: number }
  | { status: "error"; error: string; code: string; durationMs: number }
  | { status: "truncated"; data: T; truncatedTokens: number; durationMs: number };

// ── Token management schema ───────────────────────────────────────────────────

export const TokenBudgetSchema = z.object({
  /** Hard ceiling for output tokens sent to Claude */
  maxOutputTokens: z.number().int().min(1).max(8192).default(8192),
  /** Ratio of the budget to use before triggering truncation (0.0–1.0) */
  truncationThreshold: z.number().min(0.1).max(1.0).default(0.85),
});

export type TokenBudget = z.infer<typeof TokenBudgetSchema>;
