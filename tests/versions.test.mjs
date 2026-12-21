/**
 * One version per product: the manifests that describe the public server agree
 * with each other, and the local bridge states its own package version.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildMcpbManifest } from "../mcp-bridge/build-mcpb.mjs";
import { dispatch } from "../mcp-bridge/lib/protocol.mjs";

const json = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

test("the manifests for the public server state one version", () => {
  const versions = ["server.json", ".well-known/mcp/server-card.json", ".well-known/agent-card.json"].map((path) => json(path).version);
  assert.equal(new Set(versions).size, 1, versions.join(", "));
});

test("the bridge and its bundle state the bridge package version", async () => {
  const { version } = json("mcp-bridge/package.json");
  const res = await dispatch({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } },
  }, {});
  assert.equal(res.result.serverInfo.version, version);
  assert.equal(buildMcpbManifest().version, version);
});
