/**
 * @file index.ts
 * @description NexaCore-MCP entry point.
 * Validates environment and starts the MCP server.
 */

import { startServer } from "./mcpServer.js";

if (!process.env["ANTHROPIC_API_KEY"]) {
  console.error(
    "[NexaCore] FATAL: ANTHROPIC_API_KEY environment variable is not set.\n" +
    "Set it before starting the server: export ANTHROPIC_API_KEY=sk-ant-..."
  );
  process.exit(1);
}

startServer().catch((err) => {
  console.error("[NexaCore] Unhandled server error:", err);
  process.exit(1);
});
