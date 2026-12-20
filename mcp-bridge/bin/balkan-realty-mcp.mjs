#!/usr/bin/env node
/**
 * Zero-dependency newline-delimited JSON-RPC 2.0 stdio-to-HTTP MCP bridge.
 * Forwards local MCP client stdin/stdout traffic to https://realty.peycheff.com/mcp
 * supporting both application/json and text/event-stream responses.
 */

import readline from "node:readline";

const DEFAULT_ENDPOINT = "https://realty.peycheff.com/mcp";
const USER_AGENT = "balkan-realty-agent-kit/1.0";
const REQUEST_TIMEOUT_MS = 30000;

function parseArgs(argv) {
  let endpoint = process.env.BALKAN_REALTY_MCP_URL || DEFAULT_ENDPOINT;
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === "--url" || arg === "-u") && argv[i + 1]) {
      endpoint = argv[i + 1];
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      process.stderr.write(
        "Usage: balkan-realty-mcp [--url https://realty.peycheff.com/mcp]\n" +
          "Zero-dependency JSON-RPC 2.0 stdio bridge for Peycheff Realty Streamable HTTP MCP.\n",
      );
      process.exit(0);
    }
  }
  return { endpoint: validateEndpoint(endpoint) };
}

function validateEndpoint(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid MCP endpoint URL: ${raw}`);
  }
  const isLoopback =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new Error(`MCP endpoint must use https:// (or http://localhost for local dev): ${raw}`);
  }
  return parsed.toString();
}

function writeJsonLine(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function makeJsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error: err };
}

async function consumeEventStream(response) {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines = [];

  const flushEvent = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join("\n").trim();
    dataLines = [];
    if (!payload || payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) {
        for (const item of parsed) writeJsonLine(item);
      } else {
        writeJsonLine(parsed);
      }
    } catch {
      process.stderr.write(`[balkan-realty-mcp] Ignoring non-JSON SSE data: ${payload.slice(0, 120)}\n`);
    }
  };

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nlIdx;
    while ((nlIdx = buffer.indexOf("\n")) !== -1) {
      const rawLine = buffer.slice(0, nlIdx).replace(/\r$/, "");
      buffer = buffer.slice(nlIdx + 1);
      if (rawLine === "") {
        flushEvent();
      } else if (rawLine.startsWith(":")) {
        // SSE keep-alive comment
      } else if (rawLine.startsWith("data:")) {
        const value = rawLine.slice(5);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
  }
  buffer += decoder.decode();
  if (buffer.startsWith("data:")) {
    const value = buffer.slice(5).replace(/\r$/, "");
    dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
  }
  flushEvent();
}

async function main() {
  const { endpoint } = parseArgs(process.argv);
  let sessionId = null;
  let protocolVersion = null;

  async function forwardMessage(msg) {
    const isNotification =
      msg &&
      typeof msg === "object" &&
      !Array.isArray(msg) &&
      msg.id === undefined;

    if (
      msg &&
      typeof msg === "object" &&
      msg.method === "initialize" &&
      typeof msg.params?.protocolVersion === "string"
    ) {
      protocolVersion = msg.params.protocolVersion;
    }

    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": USER_AGENT,
    };
    if (sessionId) {
      headers["Mcp-Session-Id"] = sessionId;
    }
    if (protocolVersion) {
      headers["MCP-Protocol-Version"] = protocolVersion;
    }

    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(msg),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      if (!isNotification) {
        writeJsonLine(
          makeJsonRpcError(msg?.id, -32000, `Upstream MCP fetch failed: ${err?.message ?? err}`),
        );
      }
      return;
    }

    const newSessionId = response.headers.get("mcp-session-id");
    if (newSessionId) {
      sessionId = newSessionId;
    }

    // 202 Accepted / 204 No Content: normal for JSON-RPC notifications
    if (response.status === 202 || response.status === 204) {
      await response.body?.cancel?.().catch(() => {});
      return;
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      if (!isNotification) {
        try {
          const parsedErr = JSON.parse(errText);
          if (parsedErr && parsedErr.jsonrpc === "2.0") {
            writeJsonLine(parsedErr);
            return;
          }
        } catch {
          // Fall through to synthesized JSON-RPC error
        }
        writeJsonLine(
          makeJsonRpcError(
            msg?.id,
            -32000,
            `Upstream MCP HTTP ${response.status}`,
            errText.slice(0, 300),
          ),
        );
      }
      return;
    }

    if (contentType.includes("text/event-stream")) {
      await consumeEventStream(response);
      return;
    }

    const text = (await response.text()).trim();
    if (!text) return;

    try {
      const parsed = JSON.parse(text);
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        typeof parsed.result?.protocolVersion === "string"
      ) {
        protocolVersion = parsed.result.protocolVersion;
      }
      if (Array.isArray(parsed)) {
        for (const item of parsed) writeJsonLine(item);
      } else {
        writeJsonLine(parsed);
      }
    } catch (err) {
      if (!isNotification) {
        writeJsonLine(
          makeJsonRpcError(msg?.id, -32700, `Invalid JSON from upstream MCP: ${err?.message ?? err}`),
        );
      }
    }
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let chain = Promise.resolve();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        writeJsonLine(makeJsonRpcError(null, -32700, `Parse error: ${err?.message ?? err}`));
        return;
      }
      await forwardMessage(msg);
    });
  });

  await new Promise((resolve) => {
    rl.on("close", resolve);
  });
  await chain;
}

main().catch((err) => {
  process.stderr.write(`[balkan-realty-mcp] fatal: ${err?.message ?? err}\n`);
  process.exit(1);
});
