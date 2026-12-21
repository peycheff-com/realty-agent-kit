import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

dns.setDefaultResultOrder("ipv4first");
if (typeof net.setDefaultAutoSelectFamily === "function") {
  net.setDefaultAutoSelectFamily(false);
}

import {
  buildEfehrHazardCurveUrl,
  buildEeaDiscomapIdentifyUrl,
  buildOvertureDuckDbTemplates,
} from "../etl/enrich_physical_risk.mjs";
import { auditListing } from "../ai-auditor/listing_auditor.mjs";
import {
  bazaarManifest,
  buildPaymentRequiredResponse,
  isFreeTierRoute,
  validateX402Payment,
} from "../mcp-bridge/x402.mjs";
import {
  ALLOWED_PORTALS,
  checkOutboundPolicy,
  isAllowedPortalUrl,
  planUpdateActions,
} from "../telegram-bot/src/handler.js";
import telegramWorker from "../telegram-bot/src/worker.js";
import {
  canSendOutboundEmail,
  extractBriefSlug,
  extractLegalSignals,
  parseBrokerEmail,
  redactPii,
  signBrokerReceipt,
} from "../agent-harness/deal-inbox-worker/worker.js";
import {
  OutboundPolicyGate,
  loadOutboundPolicyConfig,
} from "../agent-harness/control-plane/server.mjs";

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

function makeFakeDoc({ title = "", h1 = "", bodyText = "", jsonLd = [], og = {}, imgs = [] }) {
  return {
    title,
    querySelector(sel) {
      const ogMatch = sel.match(/meta\[property="([^"]+)"\]/);
      if (ogMatch && og[ogMatch[1]]) {
        return { getAttribute: () => og[ogMatch[1]], content: og[ogMatch[1]] };
      }
      if (sel === "h1" && h1) return { textContent: h1 };
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "h1" && h1) return [{ textContent: h1 }];
      if (sel.includes("application/ld+json")) {
        return jsonLd.map((obj) => ({ textContent: JSON.stringify(obj) }));
      }
      if (sel.includes("meta[property^=")) {
        return Object.entries(og).map(([k, v]) => ({
          getAttribute: (attr) => (attr === "property" ? k : attr === "content" ? v : null),
        }));
      }
      if (sel === "img" || sel.includes("img[")) {
        return imgs.map((src) => ({
          src,
          currentSrc: src,
          naturalWidth: 1200,
          naturalHeight: 800,
          getAttribute: (a) => (a === "src" ? src : null),
        }));
      }
      return [];
    },
    body: {
      innerText: bodyText,
      textContent: bodyText,
    },
  };
}

function runMcpSession(binRelPath, messages, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const binPath = path.join(ROOT, binRelPath);
    const child = spawn(
      process.execPath,
      ["--dns-result-order=ipv4first", "--no-network-family-autoselection", binPath],
      {
        cwd: ROOT,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`MCP bridge (${binRelPath}) timed out after ${timeoutMs}ms. stderr=${stderr}`));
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
// G1: Global Data, 16 Country Packs, Eurostat 38 Geos, Live Probes, ZSTD Parquet & Physical Risk
// ============================================================================
test("G1a: 16 Global Country Packs are schema-valid and indexed", () => {
  const index = JSON.parse(fs.readFileSync(path.join(ROOT, "packs/index.json"), "utf8"));
  const expectedIso2 = [
    "AE", "BG", "DE", "ES", "FR", "GB", "GR", "HR",
    "IT", "MK", "NL", "PL", "PT", "RS", "SI", "US",
  ];
  assert.equal(index.packCount, 16);
  const actualIso2 = index.priorityMarkets.map((m) => m.iso2).sort();
  assert.deepEqual(actualIso2, expectedIso2);

  for (const iso2 of expectedIso2) {
    const packPath = path.join(ROOT, `packs/${iso2}.json`);
    assert.equal(fs.existsSync(packPath), true, `Missing pack ${iso2}.json`);
    const pack = JSON.parse(fs.readFileSync(packPath, "utf8"));
    assert.equal(pack.iso2, iso2);
    assert.ok(typeof pack.name === "string" && pack.name.length > 1);
    assert.ok(typeof pack.currency === "string" && pack.currency.length === 3);
    const market = ['BG','GR','SI','MK','RS'].includes(iso2);
    const rates = pack.closingCosts;
    assert.equal(rates.enabled,market);
    for(const k of ['transferTaxPct','notaryRegistryPct','legalTechEur']) {
      if(market) assert.ok(Number.isFinite(rates[k]) && rates[k]>=0);
      else assert.equal(rates[k],null);
    }
    assert.equal(rates.buyerBrokerTypicalPct,null);
    assert.match(rates.sourceUrl,/^https:\/\//);
    assert.ok(pack.officialDeedSources.every(s=>s.confidenceTier !== 'official_deed'));
    assert.equal(pack.pricingCoverage,market ? 'resale_estimate' : 'sources_only');
    assert.ok(pack.foreignBuyerRule, `${iso2} missing foreignBuyerRule`);
    assert.ok(Array.isArray(pack.mandatoryTitleChecks) && pack.mandatoryTitleChecks.length >= 1);
    assert.ok(Array.isArray(pack.officialDeedSources) && pack.officialDeedSources.length >= 1);
    assert.ok(Array.isArray(pack.portals) && pack.portals.length >= 1);
    assert.ok(typeof pack.brokerLocale === "string" && pack.brokerLocale.length >= 2);
    assert.ok(pack.brokerOutreachTemplate, `${iso2} missing brokerOutreachTemplate`);
  }
});

test("G1b: Global & Balkan deed datasets, Eurostat 38 geos, live national probes, and SHA-256 provenance", () => {
  const globalJsonPath = path.join(ROOT, "datasets/global-deed-benchmarks.json");
  const globalCsvPath = path.join(ROOT, "datasets/global-deed-benchmarks.csv");
  const globalMdPath = path.join(ROOT, "datasets/GLOBAL_DEED_INDEX.md");

  assert.equal(fs.existsSync(globalJsonPath), true);
  assert.equal(fs.existsSync(globalCsvPath), true);
  assert.equal(fs.existsSync(globalMdPath), true);

  const payload = JSON.parse(fs.readFileSync(globalJsonPath, "utf8"));
  const csvLines = fs.readFileSync(globalCsvPath, "utf8").trim().split(/\r?\n/);
  const mdText = fs.readFileSync(globalMdPath, "utf8");

  // Eurostat 38 geos
  const eurostatCountries = payload.eurostat?.countries || {};
  assert.equal(Object.keys(eurostatCountries).length, 38, "Eurostat prc_hpi_q must cover 38 geos");
  const liveEurostatCount = Object.values(eurostatCountries).filter(
    (g) => g.reportedInEurostatPrcHpiQ && typeof g.latestIndex2015 === "number",
  ).length;
  assert.ok(liveEurostatCount >= 30, `Expected >=30 live Eurostat geos, got ${liveEurostatCount}`);

  // Live feeds & national registry probes across FR/UK/ES/PT/IT/SI/RS/BG/GR/MK/US/AE
  assert.ok(payload.liveFeeds?.franceDvf, "Missing France DVF live feed");
  assert.ok(payload.liveFeeds?.ukHmlr, "Missing UK HMLR live feed");
  assert.ok(payload.liveFeeds?.spainIne, "Missing Spain INE live feed");
  assert.ok(payload.liveFeeds?.portugalIne, "Missing Portugal INE live feed");
  assert.ok(payload.liveFeeds?.usFhfa, "Missing US FHFA live feed");
  assert.ok(payload.liveFeeds?.gursEtn, "Missing GURS ETN live feed");
  assert.ok(payload.liveFeeds?.rgzReport, "Missing RGZ quarterly report live feed");
  assert.equal(payload.liveFeeds.gursEtn.corridors.length, 3, "GURS ETN must map 3 SI corridors");
  assert.equal(payload.liveFeeds.rgzReport.corridors.length, 3, "RGZ report must map 3 RS corridors");
  assert.equal(mdText.includes("[undefined](undefined)"), false, "GLOBAL_DEED_INDEX.md must not emit undefined links");
  const refreshReceiptPath = path.join(ROOT, "datasets/balkan-registry-refresh.json");
  assert.equal(fs.existsSync(refreshReceiptPath), true, "Missing balkan-registry-refresh.json");
  const refreshReceipt = JSON.parse(fs.readFileSync(refreshReceiptPath, "utf8"));
  assert.equal(refreshReceipt.parity.filter((p) => p.exactMatch).length, 6, "Expected 6/6 exact GURS/RGZ parity matches");
  const lawyerPolicy = JSON.parse(fs.readFileSync(path.join(ROOT, "agent-harness/lawyer-onboarding.json"), "utf8"));
  assert.equal(lawyerPolicy.paidReservationsEnabled, false, "Paid reservations must stay gated");
  assert.equal(lawyerPolicy.outboundMode, "dry_run", "Outbound mode must stay dry_run");
  assert.equal(lawyerPolicy.markets.length, 5, "Expected 5 Balkan market bar entries");
  assert.ok(Array.isArray(payload.registryProbes) && payload.registryProbes.length >= 10);
  const probedMarkets = new Set(payload.registryProbes.map((p) => p.market || p.iso2 || p.country));
  for (const m of ["IT", "SI", "RS", "BG", "GR", "MK"]) {
    assert.ok(probedMarkets.has(m), `registryProbes missing ${m}`);
  }

  // Row count consistency
  assert.equal(csvLines.length - 1, payload.rows.length, "Global CSV row count must match JSON rows");

  const scoped=payload.rows.filter(r=>r.reference_kind && r.reference_kind!=='bank_valuation');
  assert.ok(scoped.length>=35, `Expected >=35 scoped global rows, got ${scoped.length}`);
  assert.ok(scoped.filter(r=>r.deed_median_eur_sqm!==null).length>=17);
  for(const r of payload.rows){
    assert.equal(r.individual_title_verified,false);
    assert.notEqual(r.confidence_tier,'official_deed');
    if(!['transfer','resale','registered_sales'].includes(r.reference_kind)) assert.equal(r.deed_median_eur_sqm,null);
    if(r.reference_kind) {
      const hasMeasure = r.reference_eur_sqm > 0 || (['GBP','EUR','PLN'].includes(r.currency) && Number(r.national_metric_value) > 0);
      assert.ok(hasMeasure && r.reference_method && r.reference_scope && r.primary_source_url, `Invalid scoped row ${r.corridor_id}`);
    }
    if(r.record_type==='eurostat_fallback'){
      assert.equal(r.transfer_tax_pct,null);
      assert.equal(r.reference_eur_sqm,null);
    }
  }

  // Recompute core SHA-256 independently
  const globalCoreData = {
    eurostat: payload.eurostat,
    priorityMarkets: payload.priorityMarkets,
    liveFeeds: {
      franceDvf: {
        releaseYears: payload.liveFeeds.franceDvf.releaseYears,
        latestYear: payload.liveFeeds.franceDvf.latestYear,
      },
      spainIne: {
        latestYear: payload.liveFeeds.spainIne.latestYear,
        nationalIndex: payload.liveFeeds.spainIne.nationalIndex,
        nationalYoyPct: payload.liveFeeds.spainIne.nationalYoyPct,
      },
      portugalIne: {
        latestPeriod: payload.liveFeeds.portugalIne.latestPeriod,
        portugalMedianEurSqm: payload.liveFeeds.portugalIne.portugalMedianEurSqm,
        lisboaMedianEurSqm: payload.liveFeeds.portugalIne.lisboaMedianEurSqm,
        portoMedianEurSqm: payload.liveFeeds.portugalIne.portoMedianEurSqm,
      },
    },
    rows: payload.rows,
  };
  const recomputedSha = crypto.createHash("sha256").update(JSON.stringify(globalCoreData)).digest("hex");
  assert.equal(payload.provenance.dataSha256, recomputedSha, "Global JSON provenance SHA-256 mismatch");
  assert.ok(mdText.includes(recomputedSha), "GLOBAL_DEED_INDEX.md must contain matching SHA-256");

  // Backward-compat Balkan dataset check
  const balkanPayload = JSON.parse(
    fs.readFileSync(path.join(ROOT, "datasets/balkan-deed-benchmarks.json"), "utf8"),
  );
  assert.deepEqual(
    balkanPayload.markets.map((m) => m.code).sort(),
    ["BG", "GR", "MK", "RS", "SI"],
  );
});

test("G1c: ZSTD datasets/global-deed-benchmarks.parquet is readable by DuckDB and matches JSON rows", () => {
  const parquetPath = path.join(ROOT, "datasets/global-deed-benchmarks.parquet");
  assert.equal(fs.existsSync(parquetPath), true, "global-deed-benchmarks.parquet missing");
  const globalPayload = JSON.parse(
    fs.readFileSync(path.join(ROOT, "datasets/global-deed-benchmarks.json"), "utf8"),
  );

  const out = execFileSync(
    "uv",
    [
      "run",
      "--with",
      "duckdb==1.5.6",
      "python3",
      "-c",
      `import duckdb, json
con = duckdb.connect()
rows = con.execute("SELECT COUNT(*) FROM read_parquet('${parquetPath}')").fetchone()[0]
cols = [r[0] for r in con.execute("DESCRIBE SELECT * FROM read_parquet('${parquetPath}')").fetchall()]
comp = con.execute("SELECT DISTINCT compression FROM parquet_metadata('${parquetPath}')").fetchall()
print(json.dumps({"rows": rows, "cols": len(cols), "compression": [c[0] for c in comp]}))`,
    ],
    { encoding: "utf8" },
  );
  const meta = JSON.parse(out.trim());
  assert.equal(meta.rows, globalPayload.rows.length, "Parquet row count must match JSON rows");
  assert.ok(meta.cols >= 32, `Expected >=32 Parquet columns, got ${meta.cols}`);
  assert.ok(meta.compression.includes("ZSTD"), `Expected ZSTD compression, got ${JSON.stringify(meta.compression)}`);
});

test("G1d: etl/enrich_physical_risk.mjs EFEHR, EEA Discomap, and Overture Maps helpers work", () => {
  const efehrUrl = buildEfehrHazardCurveUrl({ lat: 42.6977, lon: 23.3219 });
  assert.ok(efehrUrl.startsWith("https://efehr-services.ethz.ch/hazard/api/v1/curves?"));
  assert.ok(efehrUrl.includes("modelid=81") && efehrUrl.includes("lat=42.6977") && efehrUrl.includes("soiltype=rock_vs30_800ms-1"));

  const eeaUrl = buildEeaDiscomapIdentifyUrl({ lat: 48.8566, lon: 2.3522 });
  assert.ok(eeaUrl.startsWith("https://noise.discomap.eea.europa.eu/arcgis/rest/services/"));
  assert.ok(eeaUrl.includes("esriGeometryPoint"));

  const overture = buildOvertureDuckDbTemplates({ lat: 40.4168, lon: -3.7038 });
  assert.ok(overture.buildingsSql.includes("read_parquet('s3://overturemaps-us-west-2/release/"));
  assert.ok(overture.placesSql.includes("theme=places/type=place/*"));
});

// ============================================================================
// G2: Global Extension (32+ Portals + Universal Fallback) & 3-Stage Photo Dedupe
// ============================================================================
test("G2a: Extension manifest permissions are strictly scoped (32+ portals, no <all_urls>), PNG icons valid, zero unsafe DOM sinks", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);

  const hosts = manifest.host_permissions || [];
  assert.ok(hosts.includes("https://realty.peycheff.com/*"), "Must allow https://realty.peycheff.com/*");
  for (const forbidden of ["<all_urls>", "http://*/*", "https://*/*", "*://*/*"]) {
    assert.equal(hosts.includes(forbidden), false, `Forbidden broad host permission: ${forbidden}`);
  }
  assert.deepEqual(hosts, ['https://realty.peycheff.com/*']);
  const matches = manifest.content_scripts[0].matches;
  const portalHosts = loadExtensionParser().PORTALS.map(p => `https://*.${p.domain}/*`);
  assert.ok(matches.length >= 32);
  assert.deepEqual(matches.sort(), [...portalHosts].sort());
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting']);

  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const size of [16, 48, 128]) {
    const buf = fs.readFileSync(path.join(ROOT, `extension/icons/icon-${size}.png`));
    assert.equal(buf.subarray(0, 8).equals(pngMagic), true, `icon-${size}.png is not a valid PNG`);
  }

  for (const rel of ["extension/content.js", "extension/background.js", "extension/popup.js", "extension/lib/parser.js", "extension/lib/reading.js"]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(/\binnerHTML\b/.test(src), false, `${rel} must not use innerHTML`);
    assert.equal(/\beval\s*\(/.test(src), false, `${rel} must not use eval()`);
    assert.equal(/\bnew\s+Function\s*\(/.test(src), false, `${rel} must not use new Function()`);
  }
});

test("G2b: Extension parser supports 32+ global portals, multi-currency, sqft->m2, legal trap cues, and universal JSON-LD fallback", () => {
  const parser = loadExtensionParser();
  assert.ok(parser.PORTALS.length >= 32, `Expected >=32 portals, got ${parser.PORTALS.length}`);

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
      url: "https://www.spitogatos.gr/en/property/123456",
      title: "Apartment 88 τ.μ. Kolonaki Athens",
      bodyText: "245.000 € Surface: 88 τ.μ. Complete HTK (Ηλεκτρονική Ταυτότητα Κτιρίου).",
      country: "GR",
      expectedEur: 245000,
      expectedSqm: 88,
      expectedCueId: "gr-htk",
    },
    {
      url: "https://www.idealista.com/inmueble/99887766/",
      title: "Piso en venta en Salamanca, Madrid",
      bodyText: "420.000 € | 92 m² | Vivienda ocupada ilegalmente (okupas), sin posesión.",
      country: "ES",
      expectedEur: 420000,
      expectedSqm: 92,
    },
    {
      url: "https://www.seloger.com/annonces/achat/appartement/paris-11eme-75/219001122.htm",
      title: "Appartement 3 pièces 64 m² Paris 11e",
      bodyText: "590 000 € | 64 m² | DPE G passoire thermique.",
      country: "FR",
      expectedEur: 590000,
      expectedSqm: 64,
    },
    {
      url: "https://www.rightmove.co.uk/properties/148990123",
      title: "2 bedroom flat for sale in Canary Wharf, London",
      bodyText: "£525,000 | 750 sq ft | Leasehold 98 years remaining.",
      country: "GB",
      expectedSqm: 70,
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
  ];

  for (const fx of fixtures) {
    const parsed = parser.parseListing(makeFakeDoc({ title: fx.title, bodyText: fx.bodyText }), fx.url);
    assert.equal(parsed.countryCode, fx.country, `Country mismatch for ${fx.url}`);
    if (fx.expectedEur) {
      assert.ok(
        Math.abs(parsed.askingEur - fx.expectedEur) <= 5,
        `EUR mismatch for ${fx.url}: got ${parsed.askingEur}, expected ${fx.expectedEur}`,
      );
    } else {
      assert.ok(parsed.askingEur > 100000, `Expected converted EUR > 100000 for ${fx.url}, got ${parsed.askingEur}`);
    }
    assert.ok(
      Math.abs(parsed.areaSqm - fx.expectedSqm) <= 2,
      `Area mismatch for ${fx.url}: got ${parsed.areaSqm}, expected ${fx.expectedSqm}`,
    );
    if (fx.expectedCueId) {
      assert.ok(
        parsed.legalCues.some((c) => c.id === fx.expectedCueId),
        `Expected legal cue ${fx.expectedCueId} for ${fx.url}`,
      );
    }
  }

  // Universal JSON-LD fallback on an unlisted independent boutique agency domain
  const universalDoc = makeFakeDoc({
    title: "Dubai Marina 1BR Sea View",
    bodyText: "Luxury apartment in Dubai Marina.",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "RealEstateListing",
        name: "Dubai Marina 1BR",
        offers: { "@type": "Offer", price: 1470000, priceCurrency: "AED" },
        floorSize: { "@type": "QuantitativeValue", value: 947, unitCode: "FTK" },
        image: ["https://cdn.boutique-agency.example/p1.jpg", "https://cdn.boutique-agency.example/p2.jpg"],
      },
    ],
  });
  const universalParsed = parser.parseListing(universalDoc, "https://boutique-dubai.example/listings/marina-1");
  assert.ok(universalParsed.askingEur > 300000, `Universal AED->EUR failed: ${universalParsed.askingEur}`);
  assert.ok(Math.abs(universalParsed.areaSqm - 88) <= 2, `Universal FTK->m2 failed: ${universalParsed.areaSqm}`);
  assert.ok(Array.isArray(universalParsed.photoUrls) && universalParsed.photoUrls.length === 2);
});

test("An advert cannot verify title, invent a city or silently pick a candidate", () => {
  const parser = loadExtensionParser();
  const read = (title, bodyText = "€123000 64.5 m²") =>
    parser.parseListing(makeFakeDoc({ title, bodyText }), "https://imot.bg/property/123?location=Sofia");
  assert.equal(read("No location").corridorId, null);
  assert.equal(read("Vienna").corridorId, null);
  assert.equal(read("София или Варна").corridorId, null);
  assert.equal(read("София, Акт 16").titleStage, "unverified_stage");
  assert.equal(read("Sofia, Act 16").legalCues[0].status, "mentioned");
  assert.equal(read("Sofia, leasehold, застроена площ").titleStage, "unverified_stage");
  assert.equal(read("Sofia, В строеж").titleStage, "offplan_or_act14");
  assert.equal(read("Варна").areaSqm, 64.5);
  assert.equal(read("Варна").askingEur, 123000);
  assert.equal(read("София", "EUR 100000 120 m² | EUR 130000 130 m²").askingEur, null);
  assert.equal(read("София", "EUR 100000 120 m² | EUR 130000 130 m²").areaSqm, null);
  assert.equal(read("София", "€150000/m²").askingEur, null);
  assert.equal(read("Под наем София").askingEur, null);
  assert.equal(parser.convertToEur(200000, "XYZ"), null);
  assert.equal(parser.detectPortal("https://imot.bg.evil.example"), null);
  assert.equal(parser.detectPortal("https://owner@imot.bg"), null);
  assert.equal(parser.detectCorridor("Novi Sad", "", null).corridorId, "rs-novisad");
  assert.equal(parser.detectCorridor("Niš", "", null).corridorId, "rs-nis");
  assert.equal(parser.detectCorridor("κέντρο Θεσσαλονίκης", "", null).corridorId, "gr-thessaloniki");
});

test("G2c: ai-auditor/dedupe_engine.py passes py_compile and 3-stage self-test (watermarked crop matches, distinct rejected)", () => {
  const dedupePath = path.join(ROOT, "ai-auditor/dedupe_engine.py");
  execFileSync("python3", ["-m", "py_compile", dedupePath], { stdio: ["ignore", "ignore", "pipe"] });
  const raw = execFileSync("uv", [
    "run", "--no-project", "--python", "3.12", "--with", "pillow==13.0.0",
    "python", dedupePath, "--self-test",
  ], { encoding: "utf8" });
  const res = JSON.parse(raw);
  assert.equal(res.ok, true);
  assert.equal(res.tests.exact_repost.verdict, "exact_repost");
  assert.equal(res.tests.watermarked_cropped_copy.verdict, "watermarked_duplicate");
  assert.equal(res.tests.distinct_unit.verdict, "distinct_unit");
  assert.equal(res.tests.geo_prefilter_reject.prefilter_passed, false);
});

// ============================================================================
// G3: Multimodal AI Auditor (Legal Traps, 3-Tier Confidence, Zero User API Key)
// ============================================================================
test("G3: ai-auditor/listing_auditor.mjs catches legal traps across markets with 3-tier truth tags and rejects client API keys", async () => {
  const bg = await auditListing({
    countryCode: "BG",
    corridorId: "bg-sofia",
    askingEur: 195000,
    areaSqm: 90,
    title: "Тристаен Лозенец със статут на ателие",
    descriptionText: "Продава се със статут на ателие, на шпакловка и замазка, 90 кв.м с общи части.",
    photoUrls: ["https://cdn.imot.bg/a.jpg"],
    apiKey: "sk-user-should-be-rejected",
  });
  assert.equal(bg.ok, true);
  assert.equal(bg.zeroFrictionServerManaged, true);
  assert.equal(bg.clientKeyRejected, true);
  assert.ok(bg.traps.some((t) => t.id === "atelier_status" && t.confidence === "unverified_claim" && !t.evidence.propertyVerified && t.evidence.type === "quoted_text"));
  assert.ok(bg.traps.some((t) => t.id === "gross_vs_net_haircut" && t.confidence === "inferred_signal"));
  assert.equal(bg.capex.scenarioOnly,true);
  assert.ok(bg.capex && bg.capex.totalCapexEurLow > 0 && bg.capex.totalCapexEurHigh > bg.capex.totalCapexEurLow);

  const gr = await auditListing({
    countryCode: "GR",
    askingEur: 220000,
    areaSqm: 80,
    descriptionText: "Κλειστός ημιυπαίθριος, εκκρεμεί τακτοποίηση αυθαιρέτων.",
  });
  assert.ok(gr.traps.some((t) => t.id === "greek_afthaireta"));

  const es = await auditListing({
    countryCode: "ES",
    askingEur: 145000,
    areaSqm: 70,
    descriptionText: "Inmueble ocupado ilegalmente (okupas), sin posesión, a reformar integralmente.",
  });
  assert.ok(es.traps.some((t) => t.id === "spanish_okupas"));

  const rs = await auditListing({
    countryCode: "RS",
    askingEur: 120000,
    areaSqm: 55,
    descriptionText: "Stan je neuknjiženo, u postupku ozakonjenja.",
  });
  assert.ok(rs.traps.some((t) => t.id === "serbian_ozakonjenje"));
});

// ============================================================================
// G4: AAIF, MCP Code Mode + MCP Apps, A2A v1.0, x402, MCPB, Telegram, Email Worker, Outbound Gate
// ============================================================================
test("G4a: MCP stdio bridge Code Mode + MCP Apps ui://realty/xray-card live roundtrip against https://realty.peycheff.com/mcp", async () => {
  const { code, lines } = await runMcpSession("mcp-bridge/bin/realty-mcp.mjs", [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "global-verifier", version: "2.0.0" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "xray_property_url",
        arguments: {
          corridorId: "bg-sofia",
          askingEur: 185000,
          areaSqm: 82,
        },
      },
    },
    {
      jsonrpc: "2.0",
      id: 4,
      method: "resources/read",
      params: { uri: "ui://realty/xray-card" },
    },
  ]);

  assert.equal(code, 0, "realty-mcp.mjs must exit 0 cleanly");
  assert.equal(lines.length, 4, `Expected 4 JSON-RPC responses, got ${lines.length}`);
  assert.ok(lines[0].result?.serverInfo?.name);

  const tools = lines[1].result?.tools || [];
  assert.equal(tools.length, 5, `Expected 5 Code Mode tools, got ${tools.length}`);
  const xrayTool = tools.find((t) => t.name === "xray_property_url");
  assert.ok(xrayTool, "Missing xray_property_url tool");
  assert.equal(xrayTool._meta?.ui?.resourceUri, "ui://realty/xray-card");

  assert.ok(!lines[2].error, `xray_property_url failed: ${JSON.stringify(lines[2].error)}`);
  const xray = lines[2].result;
  assert.equal(xray.isError,false,'An MCP tool error is not a successful quote');
  assert.deepEqual(JSON.parse(xray.content[0].text),xray.structuredContent);
  const quote = xray.structuredContent;
  assert.equal(quote.input.corridorId,'bg-sofia');
  assert.equal(quote.reference.kind,'agency');
  assert.equal(quote.metrics.deedMedianPerSqm,null);
  assert.equal(quote.closing.allInEur,192888);
  assert.deepEqual(quote.checked,['default_fee_schedule','whole_euro_lines']);

  const resource = lines[3].result?.contents?.[0];
  assert.ok(resource, "resources/read ui://realty/xray-card returned no content");
  assert.equal(resource.mimeType, "text/html;profile=mcp-app");
  assert.ok(resource.text.includes("<svg") || resource.text.includes("xray-card"));
  assert.equal(/\binnerHTML\b/.test(resource.text), false, "xray-card.html must not use innerHTML");
  assert.equal(/https:\/\/cdn\./i.test(resource.text), false, "xray-card.html must not load external CDNs");
});

test("G4b: AAIF discovery manifests, A2A v1.0, x402 402 flow, and .mcpb bundle build", async () => {
  const agentCard = JSON.parse(fs.readFileSync(path.join(ROOT, ".well-known/agent-card.json"), "utf8"));
  assert.ok(Array.isArray(agentCard.supportedInterfaces) && agentCard.supportedInterfaces.length >= 1);
  assert.ok(Array.isArray(agentCard.skills) && agentCard.skills.length >= 1);

  const serverCard = JSON.parse(fs.readFileSync(path.join(ROOT, ".well-known/mcp/server-card.json"), "utf8"));
  assert.ok(serverCard.name || serverCard.serverInfo);

  const apiCatalog = JSON.parse(fs.readFileSync(path.join(ROOT, ".well-known/api-catalog"), "utf8"));
  assert.ok(Array.isArray(apiCatalog.linkset) && apiCatalog.linkset.length >= 1);

  const serverJson = JSON.parse(fs.readFileSync(path.join(ROOT, "server.json"), "utf8"));
  assert.equal(serverJson.remotes?.[0]?.url, "https://realty.peycheff.com/mcp");

  const serverYaml = fs.readFileSync(path.join(ROOT, "server.yaml"), "utf8");
  assert.ok(serverYaml.includes("realty"));

  const smitheryYaml = fs.readFileSync(path.join(ROOT, "smithery.yaml"), "utf8");
  assert.ok(smitheryYaml.includes("mcp-bridge/bin/realty-mcp.mjs"));

  const glamaJson = JSON.parse(fs.readFileSync(path.join(ROOT, "glama.json"), "utf8"));
  assert.ok(Array.isArray(glamaJson.maintainers) && glamaJson.maintainers.includes("peycheff-com"));

  const agentsMd = fs.readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
  assert.ok(agentsMd.includes("realty"));

  const llmsFull = fs.readFileSync(path.join(ROOT, "llms-full.txt"), "utf8");
  assert.ok(llmsFull.includes("https://realty.peycheff.com/mcp"));

  const readmeMd = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.equal(readmeMd.includes("—"), false, "README.md must not contain em-dashes");

  // x402 flow
  assert.equal(isFreeTierRoute("/api/benchmarks"), true);
  assert.equal(isFreeTierRoute("/api/xray"), true);
  assert.equal(isFreeTierRoute("/api/deep-title-ocr"), false);

  const payReq = buildPaymentRequiredResponse({
    resource: "https://fixture.invalid/example",
    payTo: "0x" + "12".repeat(20),
    maxAmountRequired: "250000",
  });
  assert.equal(payReq.status, 402);
  assert.equal(payReq.body.accepts[0].network, "eip155:8453");

  const missingPayment = await validateX402Payment({ headers: {} }, payReq.body.accepts[0]);
  assert.equal(missingPayment.valid, false);

  const bazaar = bazaarManifest();
  assert.deepEqual(bazaar.paidResources, []);
  assert.throws(() => buildPaymentRequiredResponse({resource:"https://fixture.invalid/a",amount:"1"}),/recipient/);
  assert.throws(() => buildPaymentRequiredResponse({resource:"https://realty.peycheff.com/api/xray"}),/own HTTPS/);
  for (const header of ["e30=", payReq.headers["PAYMENT-REQUIRED"]]) {
    const result = await validateX402Payment({ "PAYMENT-SIGNATURE": header },payReq.body.accepts[0],
      { verifyFn: async () => ({ valid:true }) });
    assert.equal(result.valid,false);
    assert.equal(result.reason,"settlement_unavailable");
  }

  // .mcpb build script
  const tmpMcpb = path.join(os.tmpdir(), `realty-kit-test-${Date.now()}.mcpb`);
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, "mcp-bridge/build-mcpb.mjs"), "--out", tmpMcpb], {
      encoding: "utf8",
    });
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.ok, true);
    assert.ok(fs.existsSync(tmpMcpb) && fs.statSync(tmpMcpb).size > 1000);
  } finally {
    if (fs.existsSync(tmpMcpb)) fs.unlinkSync(tmpMcpb);
  }
});

test("G4c: Telegram bot supports 32+ global portals, strict group silence, outbound policy guard, and Worker webhook auth", async () => {
  assert.ok(ALLOWED_PORTALS.length >= 32, `Expected >=32 Telegram portals, got ${ALLOWED_PORTALS.length}`);
  assert.equal(isAllowedPortalUrl("https://www.imot.bg/obiava-1"), true);
  assert.equal(isAllowedPortalUrl("https://www.idealista.com/inmueble/123/"), true);
  assert.equal(isAllowedPortalUrl("https://www.rightmove.co.uk/properties/123"), true);
  assert.equal(isAllowedPortalUrl("https://imot.bg.evil.example/x"), false);
  assert.equal(isAllowedPortalUrl("javascript:alert(1)"), false);

  // Group silence on normal chatter
  const silentPlan = await planUpdateActions({
    update_id: 2001,
    message: {
      message_id: 10,
      chat: { id: -10012345, type: "supergroup" },
      from: { id: 1, language_code: "en" },
      text: "Anyone recommend a good coffee shop in Lisbon?",
    },
  });
  assert.equal(silentPlan.handled, false);
  assert.equal(silentPlan.actions.length, 0);

  // Outbound guard blocks unsolicited cold sends
  const coldCheck = checkOutboundPolicy(
    { method: "sendMessage", payload: { chat_id: 999999, text: "Cold pitch" } },
    { outboundMode: "dry_run", isReplyToInbound: false, humanApproved: false },
  );
  assert.equal(coldCheck.allowed, false);

  // Worker /health & 401 on wrong secret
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

test("G4d: Deal inbox worker (HMAC receipt + PII redaction + EU/Balkan signals) & Control-Plane OUTBOUND_POLICY_GATE", async () => {
  const rawMime = [
    "From: Broker Maria <maria@sofia-agency.bg>",
    "To: deals+sofia-lozenets-82@peycheff.com",
    "Subject: Re: Lozenets 82 m2 Act 16 confirmation",
    'Content-Type: multipart/mixed; boundary="BOUND42"',
    "",
    "--BOUND42",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hello, price is 185,000 EUR for 82 m2. Building has Act 16.",
    "Buyer contact: buyer.ivan@example.org, +359 888 123 456, IBAN: BG80 BNBG 9661 1020 3456 78, EGN: 8501011234.",
    "--BOUND42",
    'Content-Type: application/pdf; name="Act_16_Permit.pdf"',
    'Content-Disposition: attachment; filename="Act_16_Permit.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    "JVBERi0xLjQK",
    "--BOUND42--",
  ].join("\r\n");

  const parsed = parseBrokerEmail(rawMime);
  assert.equal(parsed.briefSlug, "sofia-lozenets-82");
  assert.equal(extractBriefSlug("deals@peycheff.com"), "general");
  assert.deepEqual(parsed.attachments, ["Act_16_Permit.pdf"]);

  const signals = extractLegalSignals(parsed.textBody, parsed.attachments);
  assert.ok(signals.positive.includes("act_16"));

  const redacted = redactPii(parsed.textBody);
  assert.equal(redacted.includes("buyer.ivan@example.org"), false);
  assert.equal(redacted.includes("+359 888 123 456"), false);
  assert.equal(redacted.includes("BG80 BNBG"), false);
  assert.equal(redacted.includes("8501011234"), false);
  assert.ok(redacted.includes("185,000 EUR"));

  const receipt = await signBrokerReceipt({ briefSlug: parsed.briefSlug, signals }, "test-hmac-secret");
  assert.equal(receipt.signature_status, "signed");
  assert.ok(typeof receipt.signature_hex === "string" && receipt.signature_hex.length === 64);

  assert.equal(canSendOutboundEmail({ OUTBOUND_ENABLED: "false" }), false);

  // Hard OUTBOUND_POLICY_GATE fail-closed checks
  const gate = new OutboundPolicyGate(loadOutboundPolicyConfig({}));
  const coldBlocked = gate.evaluate({
    channel: "voice",
    recipient: "+359888000111",
    isColdUnsolicited: true,
  });
  assert.equal(coldBlocked.allowed, false);

  const dryRunBlocked = gate.evaluate({
    channel: "email",
    recipient: "broker@example.org",
    isColdUnsolicited: false,
    inboundConsentRef: "inbound-123",
  });
  assert.equal(dryRunBlocked.allowed, false);

  // Docker compose & Python harness syntax checks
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
      path.join(ROOT, "agent-harness/radar/monid_radar.py"),
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
});

// ============================================================================
// G5: Repository Security Hygiene (Zero Secrets in Git Tree)
// ============================================================================
test("G5: Security audit scan finds zero real secrets or private keys in repository tree", () => {
  const secretPatterns = [
    /\bsk_live_[A-Za-z0-9]{16,}/,
    /\bsk_test_[A-Za-z0-9]{16,}/,
    /\bghp_[A-Za-z0-9]{20,}/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\bap_live_[A-Za-z0-9]{12,}/,
    /\bAIzaSy[0-9A-Za-z_-]{20,}/,
  ];

  const violations = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "__pycache__") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.(mjs|js|ts|py|json|yaml|yml|toml|md|html|txt|env|example)$/i.test(entry.name)) {
        const content = fs.readFileSync(full, "utf8");
        for (const re of secretPatterns) {
          if (re.test(content)) {
            violations.push(`${path.relative(ROOT, full)} matched ${re}`);
          }
        }
      }
    }
  }
  walk(ROOT);
  assert.deepEqual(violations, [], `Secret patterns found in repo: ${violations.join("; ")}`);
});
