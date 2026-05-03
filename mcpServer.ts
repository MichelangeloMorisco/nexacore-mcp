/**
 * @file mcpServer.ts
 * @description NexaCore MCP server — exposes the FileAnalyzer tool over the
 * Model Context Protocol so any MCP-compatible Claude client can invoke it.
 *
 * Architectural choice — stdio transport:
 * We use StdioServerTransport (stdin/stdout) rather than HTTP because MCP
 * clients (Claude Desktop, Claude Code) spawn the server as a child process
 * and communicate over pipes. This keeps the server stateless, portable, and
 * requires zero port management or TLS configuration.
 */

import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { FileAnalyzerInputSchema } from "./schemas.js";
import { AnthropicService } from "./anthropicService.js";

/** Singleton Anthropic service — shared across all tool invocations. */
const anthropic = new AnthropicService(process.env["ANTHROPIC_API_KEY"], {
  maxOutputTokens: 8192,
  truncationThreshold: 0.85,
});

/**
 * Builds and configures the MCP server instance.
 * Registers all tool handlers before connecting to the transport.
 */
export function createMcpServer(): Server {
  const server = new Server(
    { name: "nexacore-mcp", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  // ── List tools handler ─────────────────────────────────────────────────────
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: "FileAnalyzer",
        description:
          "Analyses a source file using Claude AI and returns a structured technical summary including complexity, key components, potential issues, and recommendations.",
        inputSchema: {
          type: "object" as const,
          properties: {
            filePath: {
              type: "string",
              description: "Absolute or relative path to the file to analyse",
            },
            extension: {
              type: "string",
              description: "File extension (e.g. .ts, .py, .sql)",
            },
            analysisDepth: {
              type: "number",
              enum: [1, 2, 3],
              description: "1=surface, 2=structural, 3=semantic",
            },
            contextHint: {
              type: "string",
              description: "Optional context hint for the AI analysis",
            },
          },
          required: ["filePath", "extension", "analysisDepth"],
        },
      },
    ],
  }));

  // ── Call tool handler ──────────────────────────────────────────────────────
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== "FileAnalyzer") {
      return {
        content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }],
        isError: true,
      };
    }

    // ── 1. Validate input with Zod ─────────────────────────────────────────
    const parseResult = FileAnalyzerInputSchema.safeParse(
      request.params.arguments
    );

    if (!parseResult.success) {
      return {
        content: [
          {
            type: "text",
            text: `Invalid tool input: ${parseResult.error.errors
              .map((e) => `${e.path.join(".")}: ${e.message}`)
              .join(", ")}`,
          },
        ],
        isError: true,
      };
    }

    const { filePath, extension, analysisDepth, contextHint } = parseResult.data;

    // ── 2. Validate extension matches actual file ──────────────────────────
    const resolvedPath = resolve(filePath);
    const actualExt    = extname(resolvedPath);

    if (actualExt !== extension) {
      return {
        content: [
          {
            type: "text",
            text: `Extension mismatch: file has '${actualExt}' but schema declares '${extension}'`,
          },
        ],
        isError: true,
      };
    }

    // ── 3. Read file content ───────────────────────────────────────────────
    let fileContent: string;
    try {
      fileContent = await readFile(resolvedPath, "utf-8");
    } catch (err) {
      return {
        content: [
          {
            type: "text",
            text: `Cannot read file '${resolvedPath}': ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }

    // ── 4. Build depth-aware context hint ─────────────────────────────────
    const depthHints = [
      "",
      "Focus on: file type, size, and primary language only.",
      "Focus on: imports, exports, class/function declarations, and module structure.",
      "Focus on: business logic, design patterns, anti-patterns, and security concerns.",
    ] as const;

    const enrichedHint = [depthHints[analysisDepth], contextHint]
      .filter(Boolean)
      .join(" ");

    // ── 5. Call AnthropicService ───────────────────────────────────────────
    const result = await anthropic.analyseContent(fileContent, enrichedHint);

    // ── 6. Format response based on discriminated union status ─────────────
    if (result.status === "error") {
      return {
        content: [
          { type: "text", text: `Analysis failed [${result.code}]: ${result.error}` },
        ],
        isError: true,
      };
    }

    const { data, durationMs } = result;
    const truncationNote =
      result.status === "truncated"
        ? `\n⚠️  File was truncated (~${result.truncatedTokens} tokens omitted to stay within budget).`
        : "";

    const output = [
      `## NexaCore File Analysis`,
      `**File:** \`${filePath}\``,
      `**Language:** ${data.language}`,
      `**Complexity:** ${data.complexity.toUpperCase()}`,
      `**Analysis time:** ${durationMs}ms${truncationNote}`,
      ``,
      `### Summary`,
      data.summary,
      ``,
      `### Key Components`,
      data.keyComponents.map((c) => `- ${c}`).join("\n"),
      ``,
      `### Potential Issues`,
      data.potentialIssues.length > 0
        ? data.potentialIssues.map((i) => `- ⚠️  ${i}`).join("\n")
        : "- None detected",
      ``,
      `### Recommendations`,
      data.recommendations.map((r) => `- ✅ ${r}`).join("\n"),
    ].join("\n");

    return { content: [{ type: "text", text: output }] };
  });

  return server;
}

/**
 * Starts the MCP server using stdio transport.
 * This is the main entry point when the process is spawned by a Claude client.
 */
export async function startServer(): Promise<void> {
  const server    = createMcpServer();
  const transport = new StdioServerTransport();

  await server.connect(transport);
  console.error("[NexaCore] MCP server running on stdio transport");
}
