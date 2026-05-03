/**
 * @file tokenUtils.test.ts
 * @description Unit tests for token management utilities.
 */

import { describe, it, expect } from "vitest";
import { estimateTokens, smartTruncate } from "../src/tokenUtils";
import type { TokenBudget } from "../src/schemas";

const DEFAULT_BUDGET: TokenBudget = {
  maxOutputTokens: 8192,
  truncationThreshold: 0.85,
};

describe("estimateTokens", () => {
  it("returns 0 for empty string", () => {
    expect(estimateTokens("")).toBe(0);
  });

  it("estimates tokens for a short string", () => {
    const result = estimateTokens("Hello world");
    expect(result).toBeGreaterThan(0);
    expect(result).toBeLessThan(10);
  });

  it("scales linearly with content length", () => {
    const short = estimateTokens("a".repeat(100));
    const long  = estimateTokens("a".repeat(1000));
    expect(long).toBeGreaterThan(short);
  });
});

describe("smartTruncate", () => {
  it("does not truncate content within budget", () => {
    const content = "x".repeat(100);
    const result  = smartTruncate(content, DEFAULT_BUDGET);
    expect(result.wasTruncated).toBe(false);
    expect(result.content).toBe(content);
  });

  it("truncates oversized content and inserts sentinel", () => {
    // Generate content that exceeds 85% of 8192 tokens
    const content = "a".repeat(30_000);
    const result  = smartTruncate(content, DEFAULT_BUDGET);
    expect(result.wasTruncated).toBe(true);
    expect(result.content).toContain("NexaCore");
    expect(result.content.length).toBeLessThan(content.length);
  });

  it("truncated content stays within budget", () => {
    const content = "b".repeat(50_000);
    const result  = smartTruncate(content, DEFAULT_BUDGET);
    expect(result.estimatedTokens).toBeLessThanOrEqual(DEFAULT_BUDGET.maxOutputTokens);
  });
});

describe("schemas - FileAnalyzerInputSchema", () => {
  it("rejects path traversal", async () => {
    const { FileAnalyzerInputSchema } = await import("../src/schemas");
    const result = FileAnalyzerInputSchema.safeParse({
      filePath: "../secret/.env",
      extension: ".ts",
      analysisDepth: 1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects unsupported extensions", async () => {
    const { FileAnalyzerInputSchema } = await import("../src/schemas");
    const result = FileAnalyzerInputSchema.safeParse({
      filePath: "/app/file.exe",
      extension: ".exe",
      analysisDepth: 2,
    });
    expect(result.success).toBe(false);
  });

  it("accepts valid input", async () => {
    const { FileAnalyzerInputSchema } = await import("../src/schemas");
    const result = FileAnalyzerInputSchema.safeParse({
      filePath: "/app/src/index.ts",
      extension: ".ts",
      analysisDepth: 3,
      contextHint: "Authentication module",
    });
    expect(result.success).toBe(true);
  });
});
