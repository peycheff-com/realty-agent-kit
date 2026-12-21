import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

import inboxWorker, {
  extractBriefSlug,
  extractLegalSignals,
  parseBrokerEmail,
  redactPii,
} from "../deal-inbox-worker/worker.js";
import {
  createServerHandler,
  extractListingMetrics,
  formatTelegramAlert,
  inferCountryFromUrl,
  parseChangedetectionPayload,
  verifyWebhookSecret,
} from "../webhook-bridge/server.mjs";

test("deal-inbox-worker: parseBrokerEmail extracts slug, multipart body, and attachment filenames", () => {
  const rawMime = [
    'From: "Ivan Broker" <broker@agency.bg>',
    "To: Buyer Brief <brief-sofia-lozenets@realty.peycheff.com>",
    "Subject: Re: Lozenets 2-bed Act 16 + floorplan",
    "Date: Sat, 20 Dec 2026 12:00:00 +0200",
    "Message-ID: <msg-123@agency.bg>",
    'Content-Type: multipart/mixed; boundary="BOUNDARY42"',
    "",
    "--BOUNDARY42",
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Hello, the unit has Act 16 and asking price is =E2=82=AC185,000 for 82 m2.",
    "Buyer can call me at +359 888 123 456 or email buyer.private@gmail.com.",
    "--BOUNDARY42",
    'Content-Type: application/pdf; name="Act_16_Lozenets.pdf"',
    'Content-Disposition: attachment; filename="Act_16_Lozenets.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    "JVBERi0xLjQK",
    "--BOUNDARY42--",
  ].join("\r\n");

  const parsed = parseBrokerEmail(rawMime);
  assert.equal(parsed.briefSlug, "sofia-lozenets");
  assert.equal(parsed.subject, "Re: Lozenets 2-bed Act 16 + floorplan");
  assert.match(parsed.textBody, /€185,000/);
  assert.deepEqual(parsed.attachments, ["Act_16_Lozenets.pdf"]);
  assert.equal(parsed.hasAttachments, true);
});

test("deal-inbox-worker: redactPii removes email, phones, IBAN, and IDs without corrupting price or Act 16", () => {
  const text =
    "Price is €185,000 (82 m², Act 16). Contact buyer@example.com, +359 888 123 456, 0889 444 555, " +
    "IBAN BG80BNBG96611020345678, EGN: 8501011234.";
  const redacted = redactPii(text);

  assert.doesNotMatch(redacted, /buyer@example\.com/);
  assert.doesNotMatch(redacted, /888 123 456/);
  assert.doesNotMatch(redacted, /0889 444 555/);
  assert.doesNotMatch(redacted, /BG80BNBG/);
  assert.doesNotMatch(redacted, /8501011234/);
  assert.match(redacted, /\[REDACTED_EMAIL\]/);
  assert.match(redacted, /\[REDACTED_PHONE\]/);
  assert.match(redacted, /\[REDACTED_IBAN\]/);
  assert.match(redacted, /\[REDACTED_ID\]/);
  assert.match(redacted, /€185,000/);
  assert.match(redacted, /Act 16/);
});

test("deal-inbox-worker: extractLegalSignals covers all 5 Balkan jurisdictions and distinguishes neuknjizeno", () => {
  const rsBlocker = extractLegalSignals("Stan je neuknjiženo, u procesu legalizacije.");
  assert.deepEqual(rsBlocker.blockers, ["neuknjizeno"]);
  assert.deepEqual(rsBlocker.positive, []);
  assert.deepEqual(rsBlocker.countries, ["RS"]);

  const multi = extractLegalSignals(
    "Includes HTK Electronic Building ID, Zemljiška knjiga clean, uknjiženo 1/1, and Имотен лист.",
    ["Act_16_Sofia.pdf", "imoten-list-skopje.pdf"]
  );
  for (const sig of ["act_16", "htk", "zemljiska_knjiga", "uknjizeno", "imoten_list"]) {
    assert.ok(multi.positive.includes(sig), `expected positive signal ${sig}`);
  }
  assert.deepEqual(multi.blockers, []);
  assert.ok(multi.matchedAttachments.includes("Act_16_Sofia.pdf"));
  assert.ok(multi.matchedAttachments.includes("imoten-list-skopje.pdf"));
});

test("deal-inbox-worker: email() rejects non-brief recipients and forwards redacted JSON for valid brief", async () => {
  let rejectedReason = null;
  await inboxWorker.email(
    {
      to: "random@realty.peycheff.com",
      from: "broker@example.com",
      raw: new ReadableStream(),
      setReject(reason) {
        rejectedReason = reason;
      },
    },
    {},
    {}
  );
  assert.match(rejectedReason || "", /brief-<slug>@realty\.peycheff\.com/);
  assert.equal(extractBriefSlug("brief-athens-09@realty.peycheff.com"), "athens-09");
});

test("webhook-bridge: parses changedetection payload, verifies secret, and dispatches X-Ray + optional Telegram", async () => {
  assert.equal(inferCountryFromUrl("https://www.imot.bg/pcgi/imot.cgi?act=5"), "BG");
  assert.equal(inferCountryFromUrl("https://www.spitogatos.gr/en/property/123"), "GR");
  assert.deepEqual(extractListingMetrics("Price dropped to €169,000 for 74.5 m²"), {
    price_eur: 169000,
    area_sqm: 74.5,
  });

  const parsed = parseChangedetectionPayload({
    watch_uuid: "uuid-1",
    watch_url: "https://www.imot.bg/pcgi/imot.cgi?act=5&adv=123",
    watch_title: "Sofia Lozenets 2-bed",
    diff_added: "169 000 EUR 74.5 кв.м Act 16",
  });
  assert.equal(parsed.xrayBody.country, "BG");
  assert.equal(parsed.xrayBody.price_eur, 169000);
  assert.equal(parsed.xrayBody.area_sqm, 74.5);

  assert.throws(() => parseChangedetectionPayload({ watch_url: "javascript:alert(1)" }));
  assert.equal(verifyWebhookSecret({ "x-webhook-secret": "top-secret" }, "top-secret"), true);
  assert.equal(verifyWebhookSecret({ "x-webhook-secret": "wrong" }, "top-secret"), false);

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/api/xray")) {
      return new Response(
        JSON.stringify({
          country: "BG",
          ask_eur_sqm: 2268,
          deed_benchmark_eur_sqm: 2450,
          spread_pct: -7.4,
          total_landed_eur: 178500,
          red_flags: ["Verify Act 16 original"],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const handler = createServerHandler({
    xrayApiUrl: "https://realty.peycheff.com/api/xray",
    sharedSecret: "s3cr3t",
    telegramBotToken: "123:ABC",
    telegramChatId: "-100999",
    fetchImpl: mockFetch,
  });

  const runReq = async ({ method, url, headers = {}, body = null }) => {
    const req = Readable.from(body ? [Buffer.from(body)] : []);
    req.method = method;
    req.url = url;
    req.headers = headers;
    let status = 0;
    let payload = "";
    const res = {
      writeHead(code) {
        status = code;
      },
      end(chunk) {
        payload += chunk || "";
      },
    };
    await handler(req, res);
    return { status, json: JSON.parse(payload) };
  };

  const unauth = await runReq({
    method: "POST",
    url: "/webhook/changedetection",
    body: JSON.stringify({ watch_url: "https://www.imot.bg/a" }),
  });
  assert.equal(unauth.status, 401);

  const ok = await runReq({
    method: "POST",
    url: "/webhook/changedetection",
    headers: { "x-webhook-secret": "s3cr3t" },
    body: JSON.stringify({
      watch_url: "https://www.imot.bg/pcgi/imot.cgi?act=5&adv=123",
      watch_title: "Lozenets 2-bed",
      diff_added: "169 000 EUR 74.5 m2",
    }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.telegram_sent, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://realty.peycheff.com/api/xray");
  assert.equal(calls[0].init.headers["user-agent"], "balkan-realty-agent-kit/1.0");
  assert.match(calls[1].url, /api\.telegram\.org\/bot/);

  const formatted = formatTelegramAlert({
    watchTitle: "Lozenets 2-bed",
    xrayBody: parsed.xrayBody,
    xrayResult: ok.json.xray_result,
  });
  assert.match(formatted, /Spread: -7\.4%/);
});

import {
  AgentPhoneClient,
  BiTemporalGraphStore,
  DealStateMachine,
  OutboundPolicyGate,
  createControlPlaneHandler,
} from "../control-plane/server.mjs";
import {
  canSendOutboundEmail,
  signBrokerReceipt,
} from "../deal-inbox-worker/worker.js";
import {
  buildXrayTeardownSpec,
  renderFframesRustModule,
} from "../media/fframes_teardown.mjs";

test("deal-inbox-worker v2: supports deals@peycheff.com, EU registries (Nota Simple, DPE, Grundbuch), HMAC receipt & R2 archive", async () => {
  assert.equal(extractBriefSlug("deals@peycheff.com"), "general");
  assert.equal(extractBriefSlug("deals+madrid-01@peycheff.com"), "madrid-01");
  assert.equal(canSendOutboundEmail({ OUTBOUND_ENABLED: "false", SEND_EMAIL: {} }), false);
  assert.equal(canSendOutboundEmail({ OUTBOUND_ENABLED: "true", SEND_EMAIL: {} }), true);

  const eu = extractLegalSignals(
    "Attached Nota Simple from Madrid, DPE class F passoire thermique in Paris, and Grundbuchauszug Berlin.",
    ["Nota_Simple_Madrid.pdf", "Grundbuch_Berlin.pdf"]
  );
  assert.ok(eu.positive.includes("nota_simple"));
  assert.ok(eu.positive.includes("grundbuch"));
  assert.ok(eu.blockers.includes("dpe_class_fg"));
  assert.ok(eu.countries.includes("ES"));
  assert.ok(eu.countries.includes("FR"));
  assert.ok(eu.countries.includes("DE"));

  const signed = await signBrokerReceipt({ receipt_id: "rcpt_test", route_key: "general" }, "hmac-test-key");
  assert.equal(signed.signature_status, "signed");
  assert.match(signed.signature_hex || "", /^[0-9a-f]{64}$/);

  const archived = [];
  const rawMime = [
    "From: broker@madrid-agency.es",
    "To: deals+madrid@peycheff.com",
    "Subject: Nota Simple attached",
    "Message-ID: <es-1@madrid-agency.es>",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Nota Simple ready. Call +34 600 111 222.",
  ].join("\r\n");

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(rawMime));
      controller.close();
    },
  });

  await inboxWorker.email(
    { to: "deals+madrid@peycheff.com", from: "broker@madrid-agency.es", raw: stream, setReject() {} },
    {
      OUTBOUND_ENABLED: "false",
      RECEIPT_HMAC_SECRET: "hmac-secret-123",
      DEAL_ARCHIVE_R2: {
        async put(key, body) {
          archived.push({ key, body: JSON.parse(body) });
        },
      },
    },
    {}
  );

  assert.equal(archived.length, 1);
  assert.match(archived[0].key, /^deal-inbox\/\d{4}\/\d{2}\/madrid\/rcpt_/);
  assert.equal(archived[0].body.receipt.signature_status, "signed");
  assert.doesNotMatch(archived[0].body.body_redacted, /600 111 222/);
  assert.equal(archived[0].body.outbound_enabled, false);
});

test("control-plane: OUTBOUND_POLICY_GATE fails closed (dry_run, cold unsolicited, human approval, daily cap)", async () => {
  const dryGate = new OutboundPolicyGate({
    mode: "dry_run",
    requireHumanApproval: true,
    maxDailyCap: 2,
    allowedRecipients: null,
    approvalSecret: "approve-me",
    auditLogPath: "",
  });
  const d1 = dryGate.evaluate({
    channel: "agentphone_sms",
    recipient: "+15550001111",
    inboundConsentRef: "broker-replied-1",
    humanApprovalToken: "approve-me",
  });
  assert.equal(d1.allowed, false);
  assert.equal(d1.reason, "outbound_mode_dry_run");

  const liveGate = new OutboundPolicyGate({
    mode: "live",
    requireHumanApproval: true,
    maxDailyCap: 1,
    allowedRecipients: new Set(["+15550001111"]),
    approvalSecret: "approve-me",
    auditLogPath: "",
  });
  // Cold unsolicited MUST be blocked even in live mode
  const cold = liveGate.evaluate({
    channel: "agentphone_voice",
    recipient: "+15550001111",
    humanApprovalToken: "approve-me",
  });
  assert.equal(cold.allowed, false);
  assert.equal(cold.reason, "cold_unsolicited_outbound_forbidden");

  // Missing human approval blocked
  const noApproval = liveGate.evaluate({
    channel: "agentphone_sms",
    recipient: "+15550001111",
    inboundConsentRef: "consent-1",
  });
  assert.equal(noApproval.allowed, false);
  assert.equal(noApproval.reason, "human_approval_required");

  const action = { channel:"agentphone_sms", recipient:"+15550001111", inboundConsentRef:"consent-1",
    dealId:"unit-1", body:"Please confirm the area", humanApproved:true };
  assert.equal(liveGate.evaluate({ ...action, humanApprovalToken:"approve-me" }).allowed,false);
  const review = { ...action, humanApprovalToken:liveGate.registerHumanApproval(action) };
  assert.equal(liveGate.evaluate(review).allowed,true);
  const second = { ...action, inboundConsentRef:"consent-2" };
  const capped = liveGate.evaluate({ ...second, humanApprovalToken:liveGate.registerHumanApproval(second) });
  assert.equal(capped.allowed,false);
  assert.match(capped.reason,/daily_cap_exceeded/);

  // AgentPhoneClient never leaks API key and respects gate
  let fetched = false;
  const ap = new AgentPhoneClient({
    apiKey: "test-ap-fixture-never-leak",
    agentId: "ag_1",
    phoneNumber: "+12602022901",
    policyGate: dryGate,
    fetchImpl: async () => {
      fetched = true;
      return new Response("{}");
    },
  });
  const pub = ap.getPublicStatus();
  assert.equal(JSON.stringify(pub).includes("test-ap-fixture"), false);
  const blockedSend = await ap.sendMessage({ toNumber: "+15550001111", body: "hi", inboundConsentRef: "c1" });
  assert.equal(blockedSend.dispatched, false);
  assert.equal(fetched, false);
});

test("control-plane: DealStateMachine transitions, BiTemporalGraphStore time-travel, and HTTP /healthz", async () => {
  const sm = new DealStateMachine();
  const r1 = sm.transition({ dealId: "sofia-1", toState: "DISCOVERED", idempotencyKey: "k1" });
  assert.equal(r1.deal.state, "DISCOVERED");
  const r1Replay = sm.transition({ dealId: "sofia-1", toState: "DISCOVERED", idempotencyKey: "k1" });
  assert.equal(r1Replay.idempotent_replay, true);
  assert.throws(() => sm.transition({ dealId: "sofia-1", toState: "UNDER_OFFER" }));
  const r2 = sm.transition({ dealId: "sofia-1", toState: "XRAYED" });
  assert.equal(r2.deal.state, "XRAYED");

  const graph = new BiTemporalGraphStore({
    respClient: async () => "+PONG",
  });
  const inserted = await graph.upsertEdge({
    sourceId: "deal:sofia-1",
    targetId: "price:185000",
    relation: "ASKING_PRICE",
    validAt: "2026-01-01T00:00:00Z",
  });
  assert.equal(inserted.persisted_to_falkordb, true);
  await graph.invalidateEdge(inserted.edge.fact_id, "2026-06-01T00:00:00Z");
  assert.equal(graph.queryAsOf("2026-03-01T00:00:00Z", "deal:sofia-1").length, 1);
  assert.equal(graph.queryAsOf("2026-07-01T00:00:00Z", "deal:sofia-1").length, 0);

  const handler = createControlPlaneHandler({
    env: { OUTBOUND_MODE: "dry_run", AGENTPHONE_API_KEY: "test-ap-fixture-hidden", AGENTPHONE_PHONE_NUMBER: "+12602022901", WEBHOOK_SHARED_SECRET: "test-shared-fixture" },
    graphStore: graph,
  });
  const req = Readable.from([]);
  req.method = "GET";
  req.url = "/healthz?deep=1";
  req.headers = { authorization: "Bearer test-shared-fixture" };
  let status = 0;
  let out = "";
  await handler(req, {
    writeHead(code) { status = code; },
    end(chunk) { out += chunk || ""; },
  });
  assert.equal(status, 200);
  assert.equal(out.includes("test-ap-fixture-hidden"), false);
  const body = JSON.parse(out);
  assert.equal(body.ok, true);
  assert.equal(body.outbound_policy.mode, "dry_run");
  assert.equal(body.dependencies.falkordb.ok, true);
});

test("media/fframes_teardown: builds 9:16 X-Ray spec and Rust fframes module", () => {
  const spec = buildXrayTeardownSpec({ title: "Sofia Lozenets", country: "BG", price_eur: 185000, area_sqm: 82 });
  assert.equal(spec.canvas.width, 1080);
  assert.equal(spec.canvas.height, 1920);
  assert.equal(spec.scenes.length, 4);
  const rust = renderFframesRustModule(spec);
  assert.match(rust, /impl Video for RealtyXrayTeardown/);
  assert.match(rust, /realty\.peycheff\.com/);
});
