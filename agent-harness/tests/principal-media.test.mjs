import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import {
  BiTemporalGraphStore,
  CONTROL_PLANE_VERSION,
  OutboundEmailClient,
  OutboundPolicyGate,
  buildVisualDealEmailHtml,
  createControlPlaneHandler,
  loadOutboundPolicyConfig,
} from "../control-plane/server.mjs";
import { extractLegalSignals } from "../deal-inbox-worker/worker.js";
import {
  PALETTE,
  SUPPORTED_TEMPLATES,
  buildViralLoopSpec,
  probeVideo,
  renderLoopFrameSvg,
  renderViralLoopMp4,
  sampleLoopState,
} from "../media/viral_loop_factory.mjs";

const VOICE_AGENT_PATH = resolve(import.meta.dirname, "../voice-agent/agent.py");

test("control-plane v3.0.0: Ari Principal double-opt-in, deed-anchored back-channel math, persistence & zero private leak", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "realty-principal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, "principal-state.json");
  const secret = randomUUID();
  const auth = { "content-type": "application/json", authorization: `Bearer ${secret}` };

  const graph = new BiTemporalGraphStore({ respClient: async () => "+OK" });
  const handler = createControlPlaneHandler({
    env: {
      WEBHOOK_SHARED_SECRET: secret,
      OUTBOUND_MODE: "autopilot",
      OUTBOUND_AUTOPILOT_ENABLED: "true",
      OUTBOUND_MAX_DAILY_CAP: "10",
      PRINCIPAL_STATE_PATH: statePath,
    },
    graphStore: graph,
    respClient: async () => "+OK",
  });
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;

  // 1. Version & EU-33 metadata check on /healthz
  const health = await (await fetch(`${origin}/healthz`, { headers: { authorization: `Bearer ${secret}` } })).json();
  assert.equal(health.ok, true);
  assert.equal(health.version, "3.0.0");
  assert.equal(CONTROL_PLANE_VERSION, "3.0.0");
  assert.deepEqual(health.europe_markets, { countries: 33, languages: 25, portals: 52 });

  // 2. Auth boundary: unauthenticated /principal/intent rejected
  const unauth = await fetch(`${origin}/principal/intent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ side: "buyer", principal_id: "b1", corridor: "bg-sofia", ceiling_eur: 220000 }),
  });
  assert.equal(unauth.status, 401);

  // 3. Cross-side validation: buyer cannot submit reserve_eur
  const badSide = await fetch(`${origin}/principal/intent`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ side: "buyer", principal_id: "b1", corridor: "bg-sofia", reserve_eur: 200000 }),
  });
  assert.equal(badSide.status, 400);

  // 4. Record confidential buyer ceiling (221337) and quiet-seller reserve (197777)
  const buyerCeiling = 221337;
  const sellerReserve = 197777;
  const deedBenchmark = 204000;

  const bRes = await fetch(`${origin}/principal/intent`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      side: "buyer",
      principal_id: "buyer-ivan-private",
      corridor: "bg-sofia",
      listing_ref: "https://imot.bg/obiava-777",
      ceiling_eur: buyerCeiling,
      deed_benchmark_eur: deedBenchmark,
    }),
  });
  assert.equal(bRes.status, 201);
  const bText = await bRes.text();
  assert.equal(bText.includes(String(buyerCeiling)), false, "buyer ceiling must never leak in response");
  assert.equal(bText.includes("buyer-ivan-private"), false, "raw principal_id must be hashed");
  const buyerIntent = JSON.parse(bText);
  assert.equal(buyerIntent.confidential_vault_stored, true);
  assert.equal(buyerIntent.persisted_to_falkordb, true);

  const sRes = await fetch(`${origin}/principal/intent`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      side: "seller",
      principal_id: "seller-quiet-owner",
      corridor: "bg-sofia",
      listing_ref: "https://imot.bg/obiava-777",
      reserve_eur: sellerReserve,
    }),
  });
  assert.equal(sRes.status, 201);
  const sText = await sRes.text();
  assert.equal(sText.includes(String(sellerReserve)), false, "seller reserve must never leak in response");
  const sellerIntent = JSON.parse(sText);

  // Verify FalkorDB bi-temporal edges never contain raw private bounds
  const edgesJson = JSON.stringify([...graph.edges.values()]);
  assert.equal(edgesJson.includes(String(buyerCeiling)), false, "graph edges must never store plaintext ceiling");
  assert.equal(edgesJson.includes(String(sellerReserve)), false, "graph edges must never store plaintext reserve");

  // 5. Strict Double Opt-In Gate: buyer opts in first -> reveals NOTHING
  const opt1Res = await fetch(`${origin}/principal/match/opt-in`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      buyer_intent_id: buyerIntent.intent_id,
      seller_intent_id: sellerIntent.intent_id,
      actor_side: "buyer",
      opt_in: true,
    }),
  });
  assert.equal(opt1Res.status, 200);
  const opt1Text = await opt1Res.text();
  assert.equal(opt1Text.includes(String(buyerCeiling)), false);
  assert.equal(opt1Text.includes(String(sellerReserve)), false);
  const opt1 = JSON.parse(opt1Text);
  assert.equal(opt1.double_opt_in_complete, false);
  assert.equal(opt1.revealed, false);
  assert.equal(opt1.clearing_proposal, null);
  assert.equal(opt1.outbound_policy, null);
  assert.equal(opt1.status, "pending_counterparty_opt_in");

  // 6. Seller opts in -> Double Opt-In complete -> deed-anchored clearing + OutboundPolicyGate
  const opt2Res = await fetch(`${origin}/principal/match/opt-in`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      match_id: opt1.match_id,
      actor_side: "seller",
      opt_in: true,
      deed_benchmark_eur: deedBenchmark,
      dispatch_channel: "outbound_email",
      recipient: "deals@peycheff.com",
    }),
  });
  assert.equal(opt2Res.status, 200);
  const opt2Text = await opt2Res.text();
  assert.equal(opt2Text.includes(String(buyerCeiling)), false, "clearing response must never leak buyer ceiling");
  assert.equal(opt2Text.includes(String(sellerReserve)), false, "clearing response must never leak seller reserve");
  const opt2 = JSON.parse(opt2Text);
  assert.equal(opt2.double_opt_in_complete, true);
  assert.equal(opt2.revealed, true);
  assert.equal(opt2.status, "clearing_proposed");
  assert.equal(opt2.clearing_proposal.feasible, true);
  assert.equal(opt2.clearing_proposal.confidential_bounds_disclosed, false);
  assert.equal(opt2.clearing_proposal.clearing_method, "deed_anchored_blend");
  // Independent oracle: mid = round((221337+197777)/2) = 209557; anchored = 204000;
  // blend = round(204000 * 0.6 + 209557 * 0.4) = round(122400 + 83822.8) = 206223
  assert.equal(opt2.clearing_proposal.clearing_price_eur, 206223);
  assert.ok(opt2.clearing_proposal.clearing_price_eur >= sellerReserve);
  assert.ok(opt2.clearing_proposal.clearing_price_eur <= buyerCeiling);
  assert.equal(opt2.outbound_policy.policy.allowed, true);
  assert.equal(opt2.outbound_policy.policy.reason, "would_allow_autopilot");

  // 7. Non-overlapping bounds: buyer ceiling < seller reserve -> no leak of bounds or gap
  const lowBuyer = await (
    await fetch(`${origin}/principal/intent`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ side: "buyer", principal_id: "b-low", corridor: "bg-sofia", ceiling_eur: 151111 }),
    })
  ).json();
  await fetch(`${origin}/principal/match/opt-in`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      buyer_intent_id: lowBuyer.intent_id,
      seller_intent_id: sellerIntent.intent_id,
      actor_side: "buyer",
      opt_in: true,
    }),
  });
  const noOverlapRes = await fetch(`${origin}/principal/match/opt-in`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      buyer_intent_id: lowBuyer.intent_id,
      seller_intent_id: sellerIntent.intent_id,
      actor_side: "seller",
      opt_in: true,
    }),
  });
  const noOverlapText = await noOverlapRes.text();
  assert.equal(noOverlapText.includes("151111"), false);
  assert.equal(noOverlapText.includes(String(sellerReserve)), false);
  const noOverlap = JSON.parse(noOverlapText);
  assert.equal(noOverlap.status, "no_clearing_overlap");
  assert.equal(noOverlap.clearing_proposal.feasible, false);

  // 8. Durable persistence across control-plane restart
  const reloadedHandler = createControlPlaneHandler({
    env: { WEBHOOK_SHARED_SECRET: secret, PRINCIPAL_STATE_PATH: statePath },
    respClient: async () => "+OK",
  });
  const s2 = createServer(reloadedHandler);
  s2.listen(0, "127.0.0.1");
  await once(s2, "listening");
  t.after(() => s2.close());
  const health2 = await (await fetch(`http://127.0.0.1:${s2.address().port}/healthz`, { headers: { authorization: `Bearer ${secret}` } })).json();
  assert.equal(health2.principal.intents, 3);
  assert.equal(health2.principal.matches, 2);
});

test("control-plane v3.0.0: POST /principal/vet-listing & OutboundEmailClient send multipart visual HTML email cards", async (t) => {
  const secret = randomUUID();
  const auth = { "content-type": "application/json", authorization: `Bearer ${secret}` };
  const handler = createControlPlaneHandler({
    env: {
      WEBHOOK_SHARED_SECRET: secret,
      OUTBOUND_MODE: "autopilot",
      OUTBOUND_AUTOPILOT_ENABLED: "true",
      OUTBOUND_MAX_DAILY_CAP: "5",
    },
    respClient: async () => "+OK",
  });
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;

  // Seed a cross-portal duplicate so vet-listing picks it up automatically
  await fetch(`${origin}/duplicates/ingest`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      country: "BG",
      city: "Sofia",
      listing_url: "https://imot.bg/obiava-vet-1",
      match_url: "https://alo.bg/obiava-vet-1",
      listing_price_eur: 210000,
      match_price_eur: 196000,
      savings_eur: 14000,
      score: 0.992,
    }),
  });

  const vetRes = await fetch(`${origin}/principal/vet-listing`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      listing_url: "https://imot.bg/obiava-vet-1",
      listing_title: "Sofia Lozenets 2-Bed",
      country: "BG",
      city: "Sofia",
      asking_eur: 210000,
      area_sqm: 84,
      deed_benchmark_eur_sqm: 2150,
      broker_phone: "+359888123456",
    }),
  });
  assert.equal(vetRes.status, 201);
  const vet = await vetRes.json();
  assert.equal(vet.ok, true);
  assert.equal(vet.xray_summary.ask_eur_sqm, 2500);
  assert.equal(vet.xray_summary.spread_pct, 16.3);
  assert.equal(vet.duplicate_summary.detected, true);
  assert.equal(vet.duplicate_summary.duplicate_spread_eur, 14000);
  assert.match(vet.pre_read_scripts.agentphone_voice.opening_sentence, /EUR 210,000/);
  assert.match(vet.pre_read_scripts.agentphone_voice.opening_sentence, /14,000/);
  assert.match(vet.pre_read_scripts.deals_email.from, /deals@peycheff\.com/);
  assert.match(vet.pre_read_scripts.deals_email.html, /https:\/\/realty\.peycheff\.com\/og\/eu\/bg-sofia\.png/);
  assert.match(vet.pre_read_scripts.deals_email.html, /Confirm availability in 1 tap/);
  assert.match(vet.pre_read_scripts.deals_email.html, /Asking/);
  assert.match(vet.pre_read_scripts.deals_email.html, /Official Benchmark/);
  assert.match(vet.pre_read_scripts.deals_email.html, /All-In Cash/);
  assert.match(vet.verify_unit.url, /^https:\/\/realty\.peycheff\.com\/verify-unit\?vet_id=vet_/);
  assert.match(vet.verify_unit.url, /duration=30s&mode=3d_cadastre/);
  assert.equal(vet.verify_unit.duration_seconds, 30);
  assert.equal(vet.verify_unit.checklist.length, 3);
  assert.equal(vet.outbound_policy_preview.allowed, true);

  // Verify OutboundEmailClient sends multipart html + text via Resend
  const sentPayloads = [];
  const gate = new OutboundPolicyGate(loadOutboundPolicyConfig({
    OUTBOUND_MODE: "autopilot",
    OUTBOUND_AUTOPILOT_ENABLED: "true",
    OUTBOUND_MAX_DAILY_CAP: "5",
  }));
  const emailClient = new OutboundEmailClient({
    resendApiKey: "re_test_key_only",
    fromAddress: "deals@peycheff.com",
    policyGate: gate,
    fetchImpl: async (_url, init) => {
      sentPayloads.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: "email_visual_1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const sendRes = await emailClient.sendEmail({
    toEmail: "broker@example.org",
    subject: "Sofia Lozenets 84 m² — Confirm availability",
    body: "Asking €210,000 · Official Benchmark €2,150/m² · All-In Cash €223,650.",
    card: {
      title: "Sofia Lozenets 2-Bed",
      corridor: "bg-sofia",
      country: "BG",
      askingEur: 210000,
      benchmarkPerSqmEur: 2150,
      allInEur: 223650,
      areaSqm: 84,
      spreadPct: 16.3,
    },
    dealId: "vet-bg-001",
    listingRef: "https://imot.bg/obiava-vet-1",
    templateId: "principal_supply_vetting",
  });
  assert.equal(sendRes.dispatched, true);
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].from, "deals@peycheff.com");
  assert.ok(typeof sentPayloads[0].text === "string" && sentPayloads[0].text.length > 10);
  assert.ok(typeof sentPayloads[0].html === "string" && sentPayloads[0].html.includes("<!doctype html>"));
  assert.match(sentPayloads[0].html, /https:\/\/realty\.peycheff\.com\/og\/eu\/bg-sofia\.png/);
  assert.match(sentPayloads[0].html, /Confirm availability in 1 tap/);
  assert.equal(buildVisualDealEmailHtml({ title: "Smoke" }).includes("<ul>"), false, "Visual email must not have geek bullet lists");
});

test("voice-agent & EU-33 markets: covers all 33 European countries, 25 native languages & EU-33 cadastre MIME inbox", async (t) => {
  const expected33 = [
    "AT", "BE", "BG", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI",
    "FR", "GB", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "ME",
    "MK", "MT", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK",
  ];

  // 0. Verify datasets/europe-markets.json covers all 33 countries & 25 unique primary languages
  const euMarkets = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../datasets/europe-markets.json"), "utf8"));
  assert.equal(euMarkets.countryCount, 33);
  assert.equal(euMarkets.languageCount, 25);
  assert.equal(euMarkets.portalCount, 52);
  assert.deepEqual(euMarkets.markets.map((m) => m.iso2).sort(), expected33);
  assert.equal(new Set(euMarkets.markets.map((m) => m.primaryLanguage)).size, 25);

  // 1. Verify all 33 countries exist in COUNTRY_LEGAL_CHECKS and produce valid prompts
  const pyCheck = execFileSync(
    "python3",
    [
      "-c",
      `import json, sys; sys.path.insert(0, ${JSON.stringify(resolve(import.meta.dirname, "../voice-agent"))}); ` +
        `import agent; print(json.dumps({"counts": {k: len(v) for k, v in agent.COUNTRY_LEGAL_CHECKS.items()}, "langs": len(set(agent.COUNTRY_PRIMARY_LANGUAGE.values()))}))`,
    ],
    { encoding: "utf8" }
  );
  const { counts, langs } = JSON.parse(pyCheck);
  for (const code of expected33) {
    assert.ok(counts[code] >= 3, `expected >=3 legal checks for ${code}, got ${counts[code]}`);
  }
  assert.equal(Object.keys(counts).length, 33);
  assert.equal(langs, 25);

  // 1b. Verify --language auto selects native language greeting (CZ -> cs, List vlastnictvi)
  const czOut = execFileSync(
    "python3",
    [VOICE_AGENT_PATH, "--country", "CZ", "--corridor", "cz-prague", "--language", "auto", "--dry-run"],
    { encoding: "utf8" }
  );
  const czSpec = JSON.parse(czOut);
  assert.equal(czSpec.language, "cs");
  assert.equal(czSpec.supportedCountryCount, 33);
  assert.equal(czSpec.supportedLanguageCount, 25);
  assert.match(czSpec.instructions, /Dobrý den/);
  assert.match(czSpec.instructions, /List vlastnictví/);

  // 1c. Verify deal-inbox-worker detects EU-33 cadastre documents across languages
  const euCorpus = [
    "Caderneta Predial", "Visura Catastale", "Kadaster", "Grundbuchauszug",
    "Nota Simple", "DPE B", "Księga Wieczysta", "List vlastnictví",
    "List vlastníctva", "Tulajdoni lap", "Extras de Carte Funciară",
    "Vlasnički list", "Lantmäteriet", "Tingbogsattest", "Tailte Éireann Folio",
    "HTK", "Act 16", "Zemljiška knjiga", "Kinnistusraamat", "Lainhuutotodistus",
    "Registrų centras", "Zemesgrāmata", "Grunnboksutskrift", "HM Land Registry",
  ].join(" | ");
  const euSignals = extractLegalSignals(euCorpus, []);
  for (const sig of [
    "caderneta_predial", "visura_catastale", "kadaster", "grundbuch",
    "nota_simple", "dpe", "ksiega_wieczysta", "list_vlastnictvi",
    "list_vlastnictva", "tulajdoni_lap", "carte_funciara", "vlasnicki_list",
    "lantmateriet", "tingbog", "ie_folio_ber", "htk", "act_16",
    "zemljiska_knjiga", "kinnistusraamat", "lainhuutotodistus",
    "registru_centras", "zemesgramata", "grunnboksutskrift", "hm_land_registry",
  ]) {
    assert.ok(euSignals.positive.includes(sig), `Expected EU-33 signal ${sig} to be detected`);
  }

  // 2. CLI --pre-read-json injects X-Ray + duplicate + deed benchmark BEFORE sentence #1 & 30s verify-unit link
  const preReadPayload = JSON.stringify({
    title: "Madrid Salamanca 2-Bed",
    asking_eur: 485000,
    area_sqm: 88,
    deed_benchmark_eur_sqm: 4950,
    duplicate_spread_eur: 24000,
    duplicate_portal: "Fotocasa",
    verify_unit_url: "https://realty.peycheff.com/verify-unit?vet_id=vet_es1&duration=30s&mode=3d_cadastre",
  });
  const cliOut = execFileSync(
    "python3",
    [
      VOICE_AGENT_PATH,
      "--country", "ES",
      "--corridor", "es-madrid",
      "--dry-run",
      "--pre-read-json", preReadPayload,
    ],
    { encoding: "utf8" }
  );
  const spec = JSON.parse(cliOut);
  assert.equal(spec.persona, "ari_principal");
  assert.equal(spec.country, "ES");
  assert.equal(spec.preReadLoaded, true);
  assert.match(spec.instructions, /PRE-READ BRIEF \(ABSORB BEFORE SENTENCE #1/);
  assert.match(spec.instructions, /EUR 485,000/);
  assert.match(spec.instructions, /EUR 24,000/);
  assert.match(spec.instructions, /Nota Simple Informativa/);
  assert.match(spec.instructions, /Never disclose the buyer's private ceiling/);
  assert.match(spec.instructions, /30-second continuous unedited camera walkthrough/);

  // 3. Live loopback /api/xray pre-read lookup (--pre-read-url + --xray-endpoint)
  const mockXray = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/xray") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          title: "Berlin Mitte Loft",
          country: "DE",
          asking_eur: 620000,
          area_sqm: 95,
          deed_benchmark_eur_sqm: 5800,
          duplicate_spread_eur: 18500,
          duplicate_portal: "Immowelt",
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  mockXray.listen(0, "127.0.0.1");
  await once(mockXray, "listening");
  t.after(() => mockXray.close());
  const xrayPort = mockXray.address().port;

  const { stdout: liveOut } = await execFileAsync(
    "python3",
    [
      VOICE_AGENT_PATH,
      "--country", "DE",
      "--corridor", "de-berlin",
      "--dry-run",
      "--pre-read-url", "https://immobilienscout24.de/expose/12345",
      "--xray-endpoint", `http://127.0.0.1:${xrayPort}/api/xray`,
    ],
    { encoding: "utf8" }
  );
  const liveSpec = JSON.parse(liveOut);
  assert.equal(liveSpec.preReadLoaded, true);
  assert.match(liveSpec.instructions, /Berlin Mitte Loft/);
  assert.match(liveSpec.instructions, /Grundbuchauszug/);
  assert.match(liveSpec.instructions, /EUR 18,500/);

  // 4. Post-viewing feedback check-in mode
  const fbOut = execFileSync(
    "python3",
    [
      VOICE_AGENT_PATH,
      "--country", "FR",
      "--corridor", "fr-paris",
      "--mode", "post_viewing_feedback",
      "--dry-run",
      "--pre-read-json", preReadPayload,
    ],
    { encoding: "utf8" }
  );
  const fbSpec = JSON.parse(fbOut);
  assert.equal(fbSpec.mode, "post_viewing_feedback");
  assert.match(fbSpec.instructions, /Post-Viewing Feedback Check-In/);
  assert.match(fbSpec.instructions, /Double Opt-In back-channel clearing/);
  assert.match(fbSpec.instructions, /Loi Carrez/);
  assert.match(fbSpec.instructions, /Never disclose the buyer's private ceiling/);
});

test("media/viral_loop_factory: bookend seamless loop invariant across 3 templates + deterministic ffmpeg MP4 smoke test", async (t) => {
  assert.deepEqual([...SUPPORTED_TEMPLATES], ["duplicate_markup", "fake_sqm_xray", "city_deed_gap"]);
  assert.equal(PALETTE.stageBg, "#09090b");
  assert.equal(PALETTE.champagne, "#f1d9a7");

  for (const template of SUPPORTED_TEMPLATES) {
    const spec = buildViralLoopSpec({ template, fps: 30, durationSeconds: 12 });
    assert.equal(spec.canvas.width, 1080);
    assert.equal(spec.canvas.height, 1920);
    assert.equal(spec.canvas.aspect_ratio, "9:16");
    assert.equal(spec.canvas.total_frames, 360);
    assert.equal(spec.bookend.seamless_loop, true);
    assert.equal(spec.motion_doctrine.current, "LEFT");

    // Exact bookend invariant: frame 0 (u=0) and final frame (u=1) share identical state & momentum
    const startState = sampleLoopState(spec, 0);
    const endState = sampleLoopState(spec, 1);
    const midState = sampleLoopState(spec, 0.35);
    assert.deepEqual(startState, endState, `${template}: frame 0 and final frame state must match exactly`);
    assert.notEqual(midState.beat_id, startState.beat_id, `${template}: mid-clip must advance to data expose`);

    // SVG bookend equality
    const svgStart = renderLoopFrameSvg(spec, 0);
    const svgEnd = renderLoopFrameSvg(spec, 1);
    assert.equal(svgStart, svgEnd, `${template}: SVG at u=0 and u=1 must be identical`);
    assert.match(svgStart, /#09090b/);
    assert.match(svgStart, /#f1d9a7/);
  }

  // Real deterministic ffmpeg MP4 render smoke test
  const dir = mkdtempSync(join(tmpdir(), "realty-viral-mp4-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mp4Path = join(dir, "smoke-loop.mp4");
  const spec = buildViralLoopSpec({
    template: "city_deed_gap",
    fps: 30,
    durationSeconds: 12,
    data: { country: "BG", city: "Sofia", ask_eur_sqm: 2680, deed_eur_sqm: 2190, area_sqm: 82 },
  });
  const renderRes = await renderViralLoopMp4(spec, mp4Path);
  assert.equal(renderRes.ok, true);
  const stream = probeVideo(mp4Path);
  assert.equal(stream.codec_name, "h264");
  assert.equal(stream.pix_fmt, "yuv420p");
  assert.equal(Number(stream.width), 1080);
  assert.equal(Number(stream.height), 1920);
  assert.equal(stream.r_frame_rate, "30/1");
  assert.equal(Number(stream.nb_frames), 360);
});
