import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

dns.setDefaultResultOrder("ipv4first");
if (typeof net.setDefaultAutoSelectFamily === "function") {
  net.setDefaultAutoSelectFamily(false);
}

import {
  planUpdateActions,
  isAllowedPortalUrl,
  ALLOWED_PORTALS,
} from "../telegram-bot/src/handler.js";
import telegramWorker from "../telegram-bot/src/worker.js";
import {
  parseBrokerEmail,
  redactPii,
  extractLegalSignals,
  extractBriefSlug,
} from "../agent-harness/deal-inbox-worker/worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadExtensionParser() {
  const code = fs.readFileSync(path.join(ROOT, "extension/lib/parser.js"), "utf8");
  const sandbox = {
    URL,
    module: { exports: {} },
    exports: {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "extension/lib/parser.js" });
  return sandbox.BalkanRealtyParser;
}

function makeFakeDoc({ title = "", h1 = "", bodyText = "" }) {
  return {
    title,
    querySelectorAll(sel) {
      if (sel === "h1" && h1) return [{ textContent: h1 }];
      return [];
    },
    body: {
      innerText: bodyText,
      textContent: bodyText,
    },
  };
}

function runMcpBridgeSession(messages, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const binPath = path.join(ROOT, "mcp-bridge/bin/balkan-realty-mcp.mjs");
    const child = spawn(
      process.execPath,
      ["--dns-result-order=ipv4first", "--no-network-family-autoselection", binPath],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`MCP bridge timed out after ${timeoutMs}ms. stderr=${stderr}`));
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      resolve({ code, lines, stderr });
    });

    for (const msg of messages) {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    }
    child.stdin.end();
  });
}

// ============================================================================
// Gate 1: ETL & Datasets
// ============================================================================
test("Gate 1: ETL datasets exist, cover 5 markets, >15 corridors, valid SHA-256, live Eurostat BG & SI", () => {
  const jsonPath = path.join(ROOT, "datasets/balkan-deed-benchmarks.json");
  const csvPath = path.join(ROOT, "datasets/balkan-deed-benchmarks.csv");
  const mdPath = path.join(ROOT, "datasets/BALKAN_DEED_INDEX.md");

  assert.equal(fs.existsSync(jsonPath), true, "balkan-deed-benchmarks.json missing");
  assert.equal(fs.existsSync(csvPath), true, "balkan-deed-benchmarks.csv missing");
  assert.equal(fs.existsSync(mdPath), true, "BALKAN_DEED_INDEX.md missing");

  const payload = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const csvLines = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
  const mdText = fs.readFileSync(mdPath, "utf8");

  const marketCodes = payload.markets.map((m) => m.code).sort();
  assert.deepEqual(marketCodes, ["BG", "GR", "MK", "RS", "SI"]);

  assert.ok(Array.isArray(payload.corridorRows), "corridorRows must be an array");
  assert.ok(payload.corridorRows.length > 15, `expected >15 corridors, got ${payload.corridorRows.length}`);
  assert.equal(csvLines.length - 1, payload.corridorRows.length, "CSV row count must match JSON corridorRows");

  // Recompute core data SHA-256 independently
  const coreData = {
    eurostat: payload.eurostat,
    markets: payload.markets,
    flatRows: payload.corridorRows,
  };
  const recomputedSha = crypto.createHash("sha256").update(JSON.stringify(coreData)).digest("hex");
  assert.equal(payload.provenance.dataSha256, recomputedSha, "JSON provenance SHA-256 mismatch");
  assert.ok(mdText.includes(recomputedSha), "Markdown index must contain matching provenance SHA-256");

  // Verify live Eurostat prc_hpi_q for BG & SI and honest status for GR/RS/MK
  for (const code of ["BG", "SI"]) {
    const es = payload.eurostat.countries[code];
    assert.ok(es, `Eurostat entry missing for ${code}`);
    assert.equal(es.reportedInEurostatPrcHpiQ, true, `${code} must be reported in Eurostat prc_hpi_q`);
    assert.equal(typeof es.latestIndex2015, "number");
    assert.ok(Number.isFinite(es.latestIndex2015) && es.latestIndex2015 > 100);
    assert.equal(typeof es.latestYoyPct, "number");
    assert.ok(Array.isArray(es.quarters) && es.quarters.length >= 4);
  }
  for (const code of ["GR", "RS", "MK"]) {
    const m = payload.markets.find((x) => x.code === code);
    assert.equal(m.eurostat.reportedInEurostatPrcHpiQ, false, `${code} should honestly report non-Eurostat status`);
  }

  // Verify 6 national registry HTTP probes
  assert.equal(payload.registryProbes.length, 6);
});

// ============================================================================
// Gate 2: Chrome MV3 Extension (manifest, icons, parser across all 10 portals, security)
// ============================================================================
test("Gate 2a: Extension manifest permissions are strictly scoped and PNG icons are valid", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);

  const hosts = manifest.host_permissions || [];
  assert.ok(hosts.includes("https://realty.peycheff.com/*"), "Must allow https://realty.peycheff.com/*");
  for (const forbidden of ["<all_urls>", "http://*/*", "https://*/*", "*://*/*"]) {
    assert.equal(hosts.includes(forbidden), false, `Forbidden broad host permission: ${forbidden}`);
  }

  const expectedPortals = [
    "imot.bg",
    "alo.bg",
    "homes.bg",
    "spitogatos.gr",
    "xe.gr",
    "nepremicnine.net",
    "4zida.rs",
    "halooglasi.com",
    "pazar3.mk",
    "reklama5.mk",
  ];
  const contentMatches = manifest.content_scripts?.[0]?.matches || [];
  for (const domain of expectedPortals) {
    assert.ok(hosts.includes(`https://${domain}/*`), `host_permissions missing ${domain}`);
    assert.ok(contentMatches.includes(`https://${domain}/*`), `content_scripts missing ${domain}`);
  }

  // Verify PNG magic bytes on icons
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const size of [16, 48, 128]) {
    const buf = fs.readFileSync(path.join(ROOT, `extension/icons/icon-${size}.png`));
    assert.equal(buf.subarray(0, 8).equals(pngMagic), true, `icon-${size}.png is not a valid PNG`);
  }

  // Static security check: no innerHTML / eval / new Function in extension JS
  for (const rel of ["extension/content.js", "extension/background.js", "extension/popup.js", "extension/lib/parser.js"]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(/\binnerHTML\b/.test(src), false, `${rel} must not use innerHTML`);
    assert.equal(/\beval\s*\(/.test(src), false, `${rel} must not use eval()`);
    assert.equal(/\bnew\s+Function\s*\(/.test(src), false, `${rel} must not use new Function()`);
  }
});

test("Gate 2b: Extension parser extracts EUR/BGN/RSD/MKD prices, m2, country, and legal cues across all 10 portals", () => {
  const parser = loadExtensionParser();
  assert.equal(parser.PORTALS.length, 10);

  const fixtures = [
    {
      url: "https://www.imot.bg/obiava-1a123",
      title: "Продава 3-СТАЕН, София, Лозенец",
      bodyText: "Цена: 361 828 лв. Площ: 82 кв.м. Сградата е с Акт 16.",
      country: "BG",
      expectedEur: Math.round(361828 / 1.95583),
      expectedSqm: 82,
      expectedCueId: "bg-act16",
    },
    {
      url: "https://www.alo.bg/991122",
      title: "Двустаен апартамент Пловдив Капана",
      bodyText: "112 000 EUR, 64 m2, на етап Акт 14.",
      country: "BG",
      expectedEur: 112000,
      expectedSqm: 64,
      expectedCueId: "bg-act14-15",
    },
    {
      url: "https://www.homes.bg/offer/bg-varna-99",
      title: "Тристаен Варна Бриз",
      bodyText: "149 500 € | 78 кв.м | Разрешение за ползване",
      country: "BG",
      expectedEur: 149500,
      expectedSqm: 78,
      expectedCueId: "bg-act16",
    },
    {
      url: "https://www.spitogatos.gr/en/property/123456",
      title: "Apartment 88 τ.μ. Kolonaki Athens",
      bodyText: "245.000 € Surface: 88 τ.μ. Complete HTK (Ηλεκτρονική Ταυτότητα Κτιρίου).",
      country: "GR",
      expectedEur: 245000,
      expectedSqm: 88,
      expectedCueId: "gr-htk",
    },
    {
      url: "https://www.xe.gr/property/d/pwlhseis-katoikiwn/998877",
      title: "Thessaloniki Kalamaria 72 m²",
      bodyText: "178.000 EUR | 72 m² | Υπό κατασκευή off-plan",
      country: "GR",
      expectedEur: 178000,
      expectedSqm: 72,
      expectedCueId: "gr-offplan",
    },
    {
      url: "https://www.nepremicnine.net/oglasi-prodaja/ljubljana-siska-stanovanje_654321/",
      title: "Ljubljana Šiška, 2-sobno stanovanje",
      bodyText: "298.000,00 € | 70 m² | Vpisano v Zemljiško knjigo, uporabno dovoljenje.",
      country: "SI",
      expectedEur: 298000,
      expectedSqm: 70,
      expectedCueId: "si-zk",
    },
    {
      url: "https://www.4zida.rs/prodaja-stanova/beograd/vracar/oglas/1234",
      title: "Beograd Vračar 76 m2",
      bodyText: "24 591 000 RSD | 76 m2 | Stan je uknjižen u RGZ.",
      country: "RS",
      expectedEur: Math.round(24591000 / 117.1),
      expectedSqm: 76,
      expectedCueId: "rs-uknjizeno",
    },
    {
      url: "https://www.halooglasi.com/nekretnine/prodaja-stanova/novi-sad-liman/54321",
      title: "Novi Sad Liman 55 m2",
      bodyText: "118.000 € | 55 m² | Neuknjiženo, predato za legalizaciju.",
      country: "RS",
      expectedEur: 118000,
      expectedSqm: 55,
      expectedCueId: "rs-neuknjizeno",
    },
    {
      url: "https://www.pazar3.mk/oglas/zivealista/stanovi/skopje/karpos/111222",
      title: "Стан 68 m2 Скопје Карпош",
      bodyText: "6 765 000 денари | 68 м2 | Чист Имотен лист.",
      country: "MK",
      expectedEur: Math.round(6765000 / 61.5),
      expectedSqm: 68,
      expectedCueId: "mk-imoten-list",
    },
    {
      url: "https://reklama5.mk/AdDetails?ad=554433",
      title: "Ohrid lakefront apartment 60 m2",
      bodyText: "92.000 EUR | 60 m² | Во градба без имотен лист.",
      country: "MK",
      expectedEur: 92000,
      expectedSqm: 60,
      expectedCueId: "mk-no-imoten",
    },
  ];

  for (const fx of fixtures) {
    const parsed = parser.parseListing(makeFakeDoc({ title: fx.title, bodyText: fx.bodyText }), fx.url);
    assert.equal(parsed.countryCode, fx.country, `Country mismatch for ${fx.url}`);
    assert.ok(
      Math.abs(parsed.askingEur - fx.expectedEur) <= 2,
      `EUR mismatch for ${fx.url}: got ${parsed.askingEur}, expected ${fx.expectedEur}`,
    );
    assert.equal(parsed.areaSqm, fx.expectedSqm, `Area mismatch for ${fx.url}`);
    assert.ok(
      parsed.legalCues.some((c) => c.id === fx.expectedCueId),
      `Expected legal cue ${fx.expectedCueId} for ${fx.url}, got ${JSON.stringify(parsed.legalCues)}`,
    );
  }
});

// ============================================================================
// Gate 3: Telegram Bot & MCP Bridge (against live realty.peycheff.com)
// ============================================================================
test("Gate 3a: Telegram bot handler covers DM /xray, group passive URL, group silence, /compare, inline query, 1-tap brief callback, and worker auth", async () => {
  assert.equal(ALLOWED_PORTALS.length, 10);
  assert.equal(isAllowedPortalUrl("https://www.imot.bg/obiava-1"), true);
  assert.equal(isAllowedPortalUrl("https://imot.bg.evil.example/x"), false);
  assert.equal(isAllowedPortalUrl("javascript:alert(1)"), false);

  // 1. Non-listing group chatter -> strictly silent
  const silentPlan = await planUpdateActions({
    update_id: 1001,
    message: {
      message_id: 10,
      chat: { id: -10012345, type: "supergroup" },
      from: { id: 1, language_code: "en" },
      text: "Anyone recommend a good coffee shop in Sofia?",
    },
  });
  assert.equal(silentPlan.handled, false);
  assert.equal(silentPlan.actions.length, 0);

  // 2. DM /xray (live API)
  const dmXray = await planUpdateActions({
    update_id: 1002,
    message: {
      message_id: 11,
      chat: { id: 42, type: "private" },
      from: { id: 42, language_code: "en" },
      text: "/xray Sofia Lozenets 185000 EUR 82 m2",
    },
  });
  assert.equal(dmXray.handled, true);
  assert.equal(dmXray.actions[0].method, "sendMessage");
  assert.ok(dmXray.actions[0].payload.text.includes("€"), "DM /xray should render EUR figures");

  // 3. Group passive URL detection (live API)
  const groupUrl = await planUpdateActions({
    update_id: 1003,
    message: {
      message_id: 12,
      chat: { id: -10012345, type: "supergroup" },
      from: { id: 2, language_code: "en" },
      text: "Check this out https://www.imot.bg/obiava-1a123 185000 EUR 68 m2 Sofia",
    },
  });
  assert.equal(groupUrl.handled, true);
  assert.equal(groupUrl.actions[0].method, "sendMessage");
  assert.equal(groupUrl.actions[0].payload.reply_to_message_id, 12);
  const cbData = groupUrl.actions[0].payload.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
  assert.ok(typeof cbData === "string" && cbData.startsWith("mint_brief:"), `Expected mint_brief callback, got ${cbData}`);

  // 4. /compare (live API)
  const comparePlan = await planUpdateActions({
    update_id: 1004,
    message: {
      message_id: 13,
      chat: { id: 42, type: "private" },
      from: { id: 42, language_code: "en" },
      text: "/compare 180000 walkable",
    },
  });
  assert.equal(comparePlan.handled, true);
  assert.equal(comparePlan.actions[0].method, "sendMessage");
  assert.ok(comparePlan.actions[0].payload.text.includes("€"));

  // 5. Inline @bot query (live API)
  const inlinePlan = await planUpdateActions({
    update_id: 1005,
    inline_query: {
      id: "iq_test_1",
      from: { id: 42, language_code: "en" },
      query: "https://www.spitogatos.gr/en/property/123 245000 EUR 88 m2 Athens",
    },
  });
  assert.equal(inlinePlan.handled, true);
  assert.equal(inlinePlan.actions[0].method, "answerInlineQuery");
  assert.ok(inlinePlan.actions[0].payload.results.length >= 1);

  // 6. 1-tap mint_brief callback -> live POST https://realty.peycheff.com/api/briefs
  const briefPlan = await planUpdateActions({
    update_id: 1006,
    callback_query: {
      id: "cb_test_1",
      from: { id: 42, language_code: "en" },
      message: { message_id: 12, chat: { id: 42, type: "private" } },
      data: cbData,
    },
  });
  assert.equal(briefPlan.handled, true);
  const sendAction = briefPlan.actions.find((a) => a.method === "sendMessage");
  assert.ok(sendAction, "mint_brief callback should send a message with the expiring brief link");
  assert.match(sendAction.payload.text, /https:\/\/realty\.peycheff\.com\/b\/[A-Za-z0-9_-]+/);

  // 7. Cloudflare Worker webhook secret enforcement + /health
  const healthRes = await telegramWorker.fetch(new Request("https://bot.example/health"), {});
  assert.equal(healthRes.status, 200);

  const unauthRes = await telegramWorker.fetch(
    new Request("https://bot.example/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "wrong" },
      body: JSON.stringify({ update_id: 1 }),
    }),
    { TELEGRAM_WEBHOOK_SECRET: "top-secret-token" },
  );
  assert.equal(unauthRes.status, 401);
});

test("Gate 3b: MCP stdio bridge works end-to-end against live https://realty.peycheff.com/mcp", async () => {
  const { code, lines } = await runMcpBridgeSession([
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "kit-verifier", version: "1.0.0" },
      },
    },
    {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    },
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    },
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "xray_balkan_listing",
        arguments: {
          corridorId: "bg-sofia",
          askingEur: 185000,
          areaSqm: 82,
        },
      },
    },
  ]);

  assert.equal(code, 0, "MCP bridge should exit 0 cleanly on EOF");
  // Expect 3 responses (notification must NOT emit a JSON-RPC response)
  assert.equal(lines.length, 3, `Expected 3 JSON-RPC responses, got ${lines.length}`);
  assert.equal(lines[0].id, 1);
  assert.ok(lines[0].result?.serverInfo?.name, "initialize must return serverInfo");

  assert.equal(lines[1].id, 2);
  const tools = lines[1].result?.tools || [];
  assert.ok(tools.length >= 3, `Expected >=3 MCP tools, got ${tools.length}`);
  assert.ok(tools.some((t) => t.name === "xray_balkan_listing"));

  assert.equal(lines[2].id, 3);
  assert.ok(!lines[2].error, `tools/call failed: ${JSON.stringify(lines[2].error)}`);
  assert.ok(Array.isArray(lines[2].result?.content) && lines[2].result.content.length > 0);
});

// ============================================================================
// Gate 4: Sovereign Agent Harness
// ============================================================================
test("Gate 4a: Deal inbox worker parses MIME replies, detects Act 16 / HTK / uknjizeno / neuknjizeno, and redacts PII", () => {
  const rawBgMime = [
    "From: Broker Maria <maria@sofia-agency.bg>",
    "To: brief-sofia-lozenets-82@realty.peycheff.com",
    "Subject: Re: Lozenets 82 m2 Act 16 confirmation",
    'Content-Type: multipart/mixed; boundary="BOUND42"',
    "",
    "--BOUND42",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hello, price is 185,000 EUR for 82 m2. Building has Act 16.",
    "Buyer contact: buyer.ivan@example.org, +359 888 123 456, 0889 444 555.",
    "Escrow IBAN: BG80 BNBG 9661 1020 3456 78, EGN: 8501011234.",
    "--BOUND42",
    'Content-Type: application/pdf; name="Act_16_Permit_Lozenets.pdf"',
    'Content-Disposition: attachment; filename="Act_16_Permit_Lozenets.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    "JVBERi0xLjQK",
    "--BOUND42--",
  ].join("\r\n");

  const parsed = parseBrokerEmail(rawBgMime);
  assert.equal(parsed.briefSlug, "sofia-lozenets-82");
  assert.deepEqual(parsed.attachments, ["Act_16_Permit_Lozenets.pdf"]);

  const bgSignals = extractLegalSignals(parsed.textBody, parsed.attachments);
  assert.ok(bgSignals.positive.includes("act_16"));
  assert.ok(bgSignals.countries.includes("BG"));

  const redacted = redactPii(parsed.textBody);
  assert.equal(redacted.includes("buyer.ivan@example.org"), false, "Email must be redacted");
  assert.equal(redacted.includes("+359 888 123 456"), false, "Intl phone must be redacted");
  assert.equal(redacted.includes("0889 444 555"), false, "Local phone must be redacted");
  assert.equal(redacted.includes("BG80 BNBG"), false, "IBAN must be redacted");
  assert.equal(redacted.includes("8501011234"), false, "EGN must be redacted");
  assert.ok(redacted.includes("185,000 EUR"), "EUR price must be preserved");
  assert.ok(redacted.includes("Act 16"), "Act 16 must be preserved");

  // GR HTK + RS neuknjizeno vs uknjizeno
  const grSignals = extractLegalSignals("Property in Athens has valid HTK Electronic Building ID.", ["HTK_Certificate.pdf"]);
  assert.ok(grSignals.positive.includes("htk"));
  assert.ok(grSignals.countries.includes("GR"));

  const rsNeg = extractLegalSignals("Stan je neuknjiženo, u postupku ozakonjenja.");
  assert.ok(rsNeg.blockers.includes("neuknjizeno"));
  assert.equal(rsNeg.positive.includes("uknjizeno"), false);

  const rsPos = extractLegalSignals("Stan je uknjiženo 1/1 u RGZ.");
  assert.ok(rsPos.positive.includes("uknjizeno"));

  assert.equal(extractBriefSlug("random@realty.peycheff.com"), null);
});

test("Gate 4b: Docker Compose config and Python py_compile pass cleanly", () => {
  execFileSync("docker", ["compose", "-f", path.join(ROOT, "agent-harness/docker-compose.yml"), "config"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  execFileSync(
    "python3",
    [
      "-m",
      "py_compile",
      path.join(ROOT, "agent-harness/monitor/balkan_monitor.py"),
      path.join(ROOT, "agent-harness/voice-agent/agent.py"),
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
});

// ============================================================================
// Gate 5: Discovery & Growth Docs
// ============================================================================
test("Gate 5: Discovery manifests, SKILL.md, growth/TRAFFIC_AND_LAWYERS.md, and README.md are valid", () => {
  const serverJson = JSON.parse(fs.readFileSync(path.join(ROOT, "server.json"), "utf8"));
  assert.equal(serverJson.remotes?.[0]?.url, "https://realty.peycheff.com/mcp");
  assert.equal(serverJson.packages?.[0]?.identifier, "@peycheff/balkan-realty-mcp");

  const skillIndex = JSON.parse(fs.readFileSync(path.join(ROOT, ".well-known/agent-skills/index.json"), "utf8"));
  assert.equal(skillIndex.skills?.[0]?.name, "balkan-realty");
  assert.equal(skillIndex.skills?.[0]?.path, "skills/balkan-realty/SKILL.md");

  const glamaJson = JSON.parse(fs.readFileSync(path.join(ROOT, "glama.json"), "utf8"));
  assert.ok(Array.isArray(glamaJson.maintainers) && glamaJson.maintainers.includes("peycheff-com"));

  const smitheryYaml = fs.readFileSync(path.join(ROOT, "smithery.yaml"), "utf8");
  assert.ok(smitheryYaml.includes("mcp-bridge/bin/balkan-realty-mcp.mjs"));

  const llmsTxt = fs.readFileSync(path.join(ROOT, "llms.txt"), "utf8");
  assert.ok(llmsTxt.includes("https://realty.peycheff.com/mcp"));

  const skillMd = fs.readFileSync(path.join(ROOT, "skills/balkan-realty/SKILL.md"), "utf8");
  assert.match(skillMd, /^---\nname:\s*balkan-realty\n/);
  assert.match(skillMd, /description:/);

  const growthMd = fs.readFileSync(path.join(ROOT, "growth/TRAFFIC_AND_LAWYERS.md"), "utf8");
  for (const country of ["Bulgaria", "Greece", "Slovenia", "Serbia", "North Macedonia"]) {
    assert.ok(growthMd.includes(country), `TRAFFIC_AND_LAWYERS.md missing ${country}`);
  }
  const urls = growthMd.match(/https:\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s)|]*/gi) || [];
  assert.ok(urls.length >= 15, `Expected >=15 real URLs in TRAFFIC_AND_LAWYERS.md, got ${urls.length}`);
  assert.equal(/\b(TODO|TBD|example\.com|lorem ipsum)\b/i.test(growthMd), false, "Placeholder text found in TRAFFIC_AND_LAWYERS.md");

  const readmeMd = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.equal(readmeMd.includes("—"), false, "README.md must not contain em-dashes");
  for (const country of ["Bulgaria", "Greece", "Slovenia", "Serbia", "North Macedonia"]) {
    assert.ok(readmeMd.includes(country), `README.md missing ${country}`);
  }
});
