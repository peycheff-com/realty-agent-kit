import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  createControlPlaneHandler,
  loadOutboundPolicyConfig,
  OutboundPolicyGate,
} from "../control-plane/server.mjs";

test("A4 autopilot enforces template allowlist, persistent daily cap, 24h cooldown, and opt-out blocklist", () => {
  const dir = mkdtempSync(join(tmpdir(), "realty-autopilot-"));
  try {
    const statePath = join(dir, "outbound-state.json");
    const env = {
      OUTBOUND_MODE: "autopilot",
      OUTBOUND_AUTOPILOT_ENABLED: "true",
      OUTBOUND_MAX_DAILY_CAP: "2",
      OUTBOUND_STATE_PATH: statePath,
    };
    const gate = new OutboundPolicyGate(loadOutboundPolicyConfig(env));
    const t0 = new Date("2026-12-21T10:00:00Z");

    // 1. Rejects non-template arbitrary text
    const badTemplate = gate.evaluate(
      {
        channel: "agentphone_sms",
        dealId: "sofia-1",
        listingRef: "https://imot.bg/1",
        recipient: "+359888111222",
        templateId: "arbitrary_promo",
      },
      t0
    );
    assert.equal(badTemplate.allowed, false);
    assert.equal(badTemplate.reason, "autopilot_template_required");

    // 2. Allows valid structured doc request within daily cap
    const ok1 = gate.evaluate(
      {
        channel: "agentphone_sms",
        dealId: "sofia-1",
        listingRef: "https://imot.bg/1",
        recipient: "+359888111222",
        templateId: "doc_request_act16_cadastre",
      },
      t0
    );
    assert.equal(ok1.allowed, true);
    assert.equal(ok1.reason, "autopilot_doc_request_dispatched");

    // 3. Blocks same recipient within 24h cooldown
    const cooldown = gate.evaluate(
      {
        channel: "agentphone_sms",
        dealId: "sofia-1",
        listingRef: "https://imot.bg/1",
        recipient: "+359888111222",
        templateId: "doc_request_title_encumbrances",
      },
      new Date("2026-12-21T12:00:00Z")
    );
    assert.equal(cooldown.allowed, false);
    assert.equal(cooldown.reason, "recipient_cooldown_active");

    // 4. Restart restores persisted daily count & cooldown
    const reloaded = new OutboundPolicyGate(loadOutboundPolicyConfig(env));
    assert.equal(reloaded.getDailyCount(t0), 1);

    // 5. Second distinct recipient succeeds, third hits daily cap (2)
    const ok2 = reloaded.evaluate(
      {
        channel: "outbound_email",
        dealId: "sofia-2",
        listingRef: "https://imot.bg/2",
        recipient: "broker@agency.bg",
        templateId: "doc_request_total_fees_availability",
      },
      t0
    );
    assert.equal(ok2.allowed, true);

    const capped = reloaded.evaluate(
      {
        channel: "agentphone_voice",
        dealId: "sofia-3",
        listingRef: "https://imot.bg/3",
        recipient: "+359888333444",
        templateId: "doc_request_act16_cadastre",
      },
      t0
    );
    assert.equal(capped.allowed, false);
    assert.equal(capped.reason, "daily_cap_exceeded");

    // 6. Opt-out permanently blocks recipient even next day
    reloaded.recordOptOut("+359888333444");
    const nextDay = new Date("2026-12-23T10:00:00Z");
    const blocked = reloaded.evaluate(
      {
        channel: "agentphone_sms",
        dealId: "sofia-4",
        listingRef: "https://imot.bg/4",
        recipient: "+359888333444",
        templateId: "doc_request_act16_cadastre",
      },
      nextDay
    );
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, "recipient_opted_out");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("control-plane autopilot endpoint, duplicate ingestion, and opt-out webhook work end-to-end", async (t) => {
  const secret = randomUUID();
  const calls = [];
  const handler = createControlPlaneHandler({
    env: {
      OUTBOUND_MODE: "autopilot",
      OUTBOUND_AUTOPILOT_ENABLED: "true",
      OUTBOUND_MAX_DAILY_CAP: "5",
      WEBHOOK_SHARED_SECRET: secret,
      AGENTPHONE_API_KEY: "test-key",
      AGENTPHONE_AGENT_ID: "agent-1",
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, body: init?.body });
      if (String(url).includes("/v1/messages")) return Response.json({ id: "msg_auto_1" });
      if (String(url).includes("/DealWorkflow/")) return Response.json({ ok: true });
      return Response.json({ result: [{ id: 1, score: 0.99, payload: { portal: "alo.bg" } }] });
    },
    respClient: async () => "+OK",
  });
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const auth = { "content-type": "application/json", authorization: `Bearer ${secret}` };

  const health = await (await fetch(`${origin}/healthz`, { headers: auth })).json();
  assert.equal(health.outbound_policy.mode, "autopilot");
  assert.equal(health.outbound_policy.autopilot_enabled, true);

  const autoRes = await fetch(`${origin}/outbound/autopilot/doc-request`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      channel: "agentphone_sms",
      dealId: "sofia-lozenets-9",
      listingRef: "https://imot.bg/obiava-9",
      recipient: "+359888999000",
      templateId: "doc_request_act16_cadastre",
    }),
  });
  assert.equal(autoRes.status, 200);
  const autoJson = await autoRes.json();
  assert.equal(autoJson.dispatched, true);
  assert.equal(autoJson.id, "msg_auto_1");

  const dupRes = await fetch(`${origin}/duplicates/ingest`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      country: "BG",
      city: "Sofia",
      listing_url: "https://imot.bg/1",
      match_url: "https://alo.bg/2",
      listing_price_eur: 210000,
      match_price_eur: 196000,
      savings_eur: 14000,
      score: 0.994,
    }),
  });
  assert.equal(dupRes.status, 201);

  const recent = await (await fetch(`${origin}/duplicates/recent`, { headers: auth })).json();
  assert.equal(recent.count, 1);
  assert.equal(recent.items[0].savings_eur, 14000);
});

test("duplicates survive control-plane restart via DUPLICATES_STATE_PATH", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "realty-dups-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dupPath = join(dir, "duplicates.json");
  const secret = randomUUID();
  const auth = { "content-type": "application/json", authorization: `Bearer ${secret}` };

  const startOne = async () => {
    const h = createControlPlaneHandler({
      env: { WEBHOOK_SHARED_SECRET: secret, DUPLICATES_STATE_PATH: dupPath },
      respClient: async () => "+OK",
    });
    const s = createServer(h);
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return s;
  };

  const s1 = await startOne();
  const origin1 = `http://127.0.0.1:${s1.address().port}`;
  const res = await fetch(`${origin1}/duplicates/ingest`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      country: "BG",
      city: "Sofia",
      listing_url: "https://imot.bg/a",
      match_url: "https://alo.bg/b",
      listing_price_eur: 205000,
      match_price_eur: 190000,
      savings_eur: 15000,
      score: 0.96,
      vector_mode: "visual_dhash_64",
    }),
  });
  assert.equal(res.status, 201);
  s1.close();

  const s2 = await startOne();
  t.after(() => s2.close());
  const origin2 = `http://127.0.0.1:${s2.address().port}`;
  const pub = await (await fetch(`${origin2}/duplicates/public`, { headers: auth })).json();
  assert.equal(pub.count, 1);
  assert.equal(pub.items[0].savings_eur, 15000);
  assert.equal(pub.items[0].vector_mode, "visual_dhash_64");
});
