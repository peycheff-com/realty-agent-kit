/**
 * The promises the control plane makes to the people it contacts and to the
 * operator: an opt-out holds, unsigned webhooks are refused, and anonymous
 * callers learn only that the service is up.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createControlPlaneHandler } from "../control-plane/server.mjs";
import inboxWorker from "../deal-inbox-worker/worker.js";

async function controlPlane(t, env) {
  const handler = createControlPlaneHandler({
    env,
    respClient: async () => "+OK",
    fetchImpl: async () => Response.json({ ok: true }),
  });
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

function stateFile(t) {
  const dir = mkdtempSync(join(tmpdir(), "realty-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "outbound-state.json");
}

const autopilotEnv = (secret, statePath) => ({
  OUTBOUND_MODE: "autopilot",
  OUTBOUND_AUTOPILOT_ENABLED: "true",
  OUTBOUND_MAX_DAILY_CAP: "5",
  OUTBOUND_STATE_PATH: statePath,
  WEBHOOK_SHARED_SECRET: secret,
});

const emailRequest = (recipient) => ({
  channel: "outbound_email",
  dealId: "sofia-lozenets-9",
  listingRef: "https://imot.bg/obiava-9",
  recipient,
  templateId: "doc_request_act16_cadastre",
});

async function decisionFor(origin, secret, request) {
  const res = await fetch(`${origin}/outbound/simulate`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify(request),
  });
  return (await res.json()).decision;
}

async function deliver({ origin, secret, from, envelope, subject, body }) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push(String(init?.body || ""));
    return realFetch(url, init);
  };
  try {
    const mime = `From: ${from}\r\nTo: deals@peycheff.com\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`;
    await inboxWorker.email(
      {
        from: envelope,
        to: "deals@peycheff.com",
        raw: new Response(mime).body,
        setReject: (reason) => assert.fail(reason),
      },
      { INBOX_WEBHOOK_URL: `${origin}/webhook/deal-inbox`, INBOX_WEBHOOK_SECRET: secret },
      {}
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent;
}

for (const [label, subject, body] of [
  ["in the body", "Re: documents", "STOP"],
  ["in the subject", "Unsubscribe", "Thank you."],
  ["in Bulgarian", "Re: documents", "Моля, отписване."],
]) {
  test(`a stop request by email ${label} blocks later mail to that address, also after a restart`, async (t) => {
    const secret = randomUUID();
    const statePath = stateFile(t);
    const origin = await controlPlane(t, autopilotEnv(secret, statePath));
    const address = "Broker.Desk@agency.example";
    assert.equal((await decisionFor(origin, secret, emailRequest(address))).allowed, true);

    const sent = await deliver({ origin, secret, from: `Broker <${address}>`, envelope: "bounce@agency.example", subject, body });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].toLowerCase().includes("broker.desk@"), false, "the address itself is not forwarded");
    for (const target of [address, address.toLowerCase(), "bounce@agency.example"]) {
      assert.equal((await decisionFor(origin, secret, emailRequest(target))).reason, "recipient_opted_out");
    }
    const restarted = await controlPlane(t, autopilotEnv(secret, statePath));
    assert.equal((await decisionFor(restarted, secret, emailRequest(address))).reason, "recipient_opted_out");
  });
}

test("ordinary broker mail opts nobody out and carries no sender fingerprint", async (t) => {
  const secret = randomUUID();
  const origin = await controlPlane(t, autopilotEnv(secret, stateFile(t)));
  const sent = await deliver({
    origin, secret, from: "broker@agency.example", envelope: "broker@agency.example",
    subject: "Re: documents", body: "The flat is available. Act 16 is attached.",
  });
  assert.equal(JSON.parse(sent[0]).opt_out_hashes, undefined);
  assert.equal((await decisionFor(origin, secret, emailRequest("broker@agency.example"))).allowed, true);
});

test("an unreadable outbound state blocks contact instead of forgetting who said stop", async (t) => {
  const secret = randomUUID();
  const statePath = stateFile(t);
  writeFileSync(statePath, "{ truncated");
  const origin = await controlPlane(t, autopilotEnv(secret, statePath));
  const decision = await decisionFor(origin, secret, emailRequest("broker@agency.example"));
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, "state_unreadable");
});

test("AgentPhone webhooks are refused until a signing secret is set, and must carry its signature", async (t) => {
  const secret = randomUUID();
  const phone = "+359888000111";
  const sms = { channel: "agentphone_sms", dealId: "d1", listingRef: "r1", recipient: phone, templateId: "doc_request_act16_cadastre" };
  const stop = JSON.stringify({ from: phone, body: "STOP" });
  const post = (origin, headers = {}) =>
    fetch(`${origin}/webhook/agentphone`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: stop });

  const open = await controlPlane(t, autopilotEnv(secret, stateFile(t)));
  assert.equal((await post(open)).status, 503);
  assert.equal((await decisionFor(open, secret, sms)).allowed, true);

  const signingKey = randomUUID();
  const signed = await controlPlane(t, { ...autopilotEnv(secret, stateFile(t)), AGENTPHONE_WEBHOOK_SECRET: signingKey });
  assert.equal((await post(signed)).status, 401);
  const stamp = "1700000000";
  const res = await post(signed, {
    "x-webhook-timestamp": stamp,
    "x-webhook-signature": "sha256=" + createHmac("sha256", signingKey).update(`${stamp}.${stop}`).digest("hex"),
  });
  assert.equal(res.status, 200);
  assert.equal((await decisionFor(signed, secret, sms)).reason, "recipient_opted_out");
});

test("anonymous callers learn only that the control plane is up", async (t) => {
  const secret = randomUUID();
  const origin = await controlPlane(t, autopilotEnv(secret, stateFile(t)));
  for (const path of ["/healthz", "/healthz?deep=1"]) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(await res.json()).sort(), ["ok", "service", "version"]);
  }
  const wrong = await fetch(`${origin}/healthz`, { headers: { authorization: "Bearer wrong" } });
  assert.deepEqual(Object.keys(await wrong.json()).sort(), ["ok", "service", "version"]);
  assert.equal((await fetch(`${origin}/duplicates/public`)).status, 401);

  const auth = { headers: { authorization: `Bearer ${secret}` } };
  const detail = await (await fetch(`${origin}/healthz`, auth)).json();
  assert.equal(detail.outbound_policy.mode, "autopilot");
  assert.equal((await fetch(`${origin}/duplicates/public`, auth)).status, 200);
});
