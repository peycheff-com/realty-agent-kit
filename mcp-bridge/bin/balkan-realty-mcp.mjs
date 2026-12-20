#!/usr/bin/env node
/**
 * Backward-compatible thin wrapper for @peycheff/balkan-realty-mcp.
 * Delegates to realty-mcp.mjs in legacy pass-through mode so existing
 * desktop clients and test harnesses keep working without changes.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(__dirname, "realty-mcp.mjs");

const child = spawn(
  process.execPath,
  [...process.execArgv, target, "--legacy-passthrough", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: { ...process.env, REALTY_MCP_LEGACY_COMPAT: "1" },
  },
);

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
