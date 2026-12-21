/**
 * The local bridge forwards to the public server, which refuses unknown field
 * names. The expected names below come from the server's tools/list schemas,
 * not from the bridge.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { dispatch } from "../mcp-bridge/lib/protocol.mjs";

async function forwarded(name, args) {
  const calls = [];
  const remote = {
    async call(tool, body) {
      calls.push({ tool, body });
      return { ok: true };
    },
  };
  const res = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, remote);
  return { error: res.result.isError, calls };
}

test("a buyer brief reaches the server as role and ceiling", async () => {
  const { calls } = await forwarded("submit_principal_brief", {
    side: "buyer", countryCode: "BG", corridorId: "bg-sofia", areaSqm: 70, budgetEur: 200000,
    financingMode: "cash_ready", lang: "en", principalRequested: true,
  });
  assert.deepEqual(calls, [{
    tool: "submit_principal_brief",
    body: { role: "buyer", corridorId: "bg-sofia", areaSqm: 70, ceilingEur: 200000, financingMode: "cash_ready" },
  }]);
});

test("a seller brief carries the private minimum, never the asking price", async () => {
  const seller = { side: "seller", corridorId: "bg-sofia", areaSqm: 70, principalRequested: true };
  const { calls } = await forwarded("submit_principal_brief", { ...seller, reserveEur: 190000 });
  assert.deepEqual(calls[0].body, { role: "seller", corridorId: "bg-sofia", areaSqm: 70, reserveEur: 190000 });

  const askingOnly = await forwarded("submit_principal_brief", { ...seller, askingEur: 210000 });
  assert.equal(askingOnly.error, true);
  assert.equal(askingOnly.calls.length, 0);
});

test("ledger and replay calls use the server's field names", async () => {
  const ledger = await forwarded("get_building_ledger", {
    countryCode: "BG", district: "sofia", buildingSlug: "lozenets-14", lang: "en",
  });
  assert.deepEqual(ledger.calls[0].body, { countryCode: "BG", districtSlug: "sofia", buildingCode: "lozenets-14" });

  const replay = await forwarded("get_action_replay", { corridorId: "bg-sofia", askingEur: 185000, areaSqm: 82, lang: "en" });
  assert.deepEqual(replay.calls[0].body, { corridorId: "bg-sofia", askingEur: 185000, areaSqm: 82 });

  const saved = await forwarded("get_action_replay", { replayId: "a1234567890" });
  assert.deepEqual(saved.calls[0].body, { code: "a1234567890" });
});
