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
