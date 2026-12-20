#!/usr/bin/env node
/**
 * Official Balkan Deed & House Price Index ETL
 *
 * Pulls live quarterly House Price Index (prc_hpi_q: I15_Q and RCH_A) from the
 * official Eurostat Dissemination API, probes national cadastre/registry endpoints
 * across BG, GR, SI, RS, and MK, merges with live city/district EUR/m² deed
 * benchmarks from https://realty.peycheff.com/api/benchmarks, and writes
 * SHA-256 provenance-stamped JSON, CSV, and Markdown datasets.
 */

import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATASETS_DIR = path.join(ROOT, "datasets");

const UA = "balkan-realty-agent-kit/1.0 (+https://github.com/peycheff-com/balkan-realty-agent-kit)";
const BENCHMARKS_URL = process.env.REALTY_BENCHMARKS_URL || "https://realty.peycheff.com/api/benchmarks";
const EUROSTAT_URL =
  "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hpi_q?geo=BG&geo=EL&geo=SI&geo=RS&geo=MK&purchase=TOTAL&unit=I15_Q&unit=RCH_A&lastTimePeriod=8";

const NATIONAL_PORTALS = [
  { country: "BG", name: "NSI Housing Price Index", url: "https://www.nsi.bg/en/content/3170/housing-price-statistics" },
  { country: "BG", name: "AGKK Cadastre (KAIS)", url: "https://kais.cadastre.bg/" },
  { country: "GR", name: "Bank of Greece Residential Index", url: "https://www.bankofgreece.gr/en/statistics/real-estate-market/residential-and-commercial-property-price-indices-and-other-short-term-indices" },
  { country: "SI", name: "GURS ETN / e-Prostor", url: "https://www.e-prostor.gov.si/" },
  { country: "RS", name: "RGZ Republic Geodetic Authority", url: "https://www.rgz.gov.rs/" },
  { country: "MK", name: "AKN Cadastre OSSP", url: "https://ossp.katastar.gov.mk/" },
];

async function fetchJson(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function probePortal(portal, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(portal.url, {
      method: "HEAD",
      redirect: "follow",
      headers: { "User-Agent": UA },
      signal: controller.signal,
    });
    return {
      country: portal.country,
      name: portal.name,
      url: portal.url,
      httpStatus: res.status,
      reachable: res.status >= 200 && res.status < 400,
      latencyMs: Date.now() - started,
      note: res.status === 403 || res.status === 429 ? "bot_or_rate_limited_use_crawl4ai" : "direct_ok",
    };
  } catch (err) {
    return {
      country: portal.country,
      name: portal.name,
      url: portal.url,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      note: err?.name === "AbortError" ? "timeout_use_crawl4ai" : `error:${err?.message || "fetch_failed"}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decode JSON-stat 2.0 hypercube from Eurostat prc_hpi_q.
 */
export function parseEurostatCube(cube) {
  const dims = cube.id || [];
  const sizes = cube.size || [];
  const strides = new Array(dims.length).fill(1);
  for (let i = dims.length - 2; i >= 0; i--) {
    strides[i] = strides[i + 1] * sizes[i + 1];
  }

  const unitIdx = cube.dimension?.unit?.category?.index || {};
  const geoIdx = cube.dimension?.geo?.category?.index || {};
  const timeIdx = cube.dimension?.time?.category?.index || {};
  const values = cube.value || {};

  const timeEntries = Object.entries(timeIdx).sort((a, b) => a[1] - b[1]);
  const geoDimPos = dims.indexOf("geo");
  const unitDimPos = dims.indexOf("unit");
  const timeDimPos = dims.indexOf("time");

  const result = {};
  for (const [geoCode, gPos] of Object.entries(geoIdx)) {
    const countryCode = geoCode === "EL" ? "GR" : geoCode;
    const series = [];
    for (const [period, tPos] of timeEntries) {
      const point = { period, index2015: null, yoyPct: null };
      if (unitIdx.I15_Q !== undefined) {
        const flat = gPos * strides[geoDimPos] + unitIdx.I15_Q * strides[unitDimPos] + tPos * strides[timeDimPos];
        if (values[flat] !== undefined) point.index2015 = values[flat];
      }
      if (unitIdx.RCH_A !== undefined) {
        const flat = gPos * strides[geoDimPos] + unitIdx.RCH_A * strides[unitDimPos] + tPos * strides[timeDimPos];
        if (values[flat] !== undefined) point.yoyPct = values[flat];
      }
      if (point.index2015 !== null || point.yoyPct !== null) {
        series.push(point);
      }
    }
    const latest = series.length ? series[series.length - 1] : null;
    result[countryCode] = {
      eurostatGeo: geoCode,
      reportedInEurostatPrcHpiQ: series.length > 0,
      latestPeriod: latest?.period || null,
      latestIndex2015: latest?.index2015 ?? null,
      latestYoyPct: latest?.yoyPct ?? null,
      quarters: series,
    };
  }
  return {
    dataset: "prc_hpi_q",
    updated: cube.updated || null,
    sourceUrl: EUROSTAT_URL,
    countries: result,
  };
}

function csvEscape(v) {
  const s = v === null || v === undefined ? "" : String(v);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildCsv(rows) {
  const headers = [
    "country",
    "corridor_id",
    "corridor",
    "walkable",
    "deed_p25_eur_sqm",
    "deed_median_eur_sqm",
    "deed_p75_eur_sqm",
    "portal_typical_markup_pct",
    "gross_yield_pct",
    "transfer_tax_pct",
    "notary_registry_pct",
    "legal_tech_eur",
    "eurostat_latest_period",
    "eurostat_index_2015",
    "eurostat_yoy_pct",
    "authority",
  ];
  const lines = [headers.join(",")];
  for (const r of rows) {
    lines.push(headers.map((h) => csvEscape(r[h])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function buildMarkdown(payload, rows) {
  const lines = [
    "# Official Balkan Residential Deed & House Price Index",
    "",
    "> Generated automatically by `etl/refresh_deed_index.mjs` from live Eurostat Dissemination API (`prc_hpi_q`), national registry reachability probes, and Peycheff Realty corridor deed benchmarks (`https://realty.peycheff.com/api/benchmarks`).",
    "",
    `- **Provenance SHA-256 (core data):** \`${payload.provenance.dataSha256}\``,
    `- **Eurostat \`prc_hpi_q\` updated:** \`${payload.eurostat.updated || "n/a"}\``,
    `- **Markets covered:** ${payload.markets.map((m) => m.code).join(", ")}`,
    `- **Corridor rows:** ${rows.length}`,
    "",
    "## Live Eurostat House Price Index (`prc_hpi_q`, 2015=100)",
    "",
    "| Country | Status | Latest Quarter | Index (2015=100) | YoY Change (%) |",
    "| --- | --- | --- | ---: | ---: |",
  ];

  for (const m of payload.markets) {
    const es = m.eurostat;
    if (es?.reportedInEurostatPrcHpiQ) {
      lines.push(
        `| ${m.code} (${m.name}) | Live Eurostat API | ${es.latestPeriod} | ${es.latestIndex2015 ?? "n/a"} | ${es.latestYoyPct !== null ? `${es.latestYoyPct > 0 ? "+" : ""}${es.latestYoyPct}%` : "n/a"} |`
      );
    } else {
      lines.push(`| ${m.code} (${m.name}) | National registry / Crawl4AI (not in Eurostat prc_hpi_q) | n/a | n/a | n/a |`);
    }
  }

  lines.push(
    "",
    "## Corridor Deed Benchmarks (EUR/m²)",
    "",
    "| Country | Corridor | Deed P25 | Deed Median | Deed P75 | Ask Markup | Gross Yield | Transfer Tax |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const r of rows) {
    lines.push(
      `| ${r.country} | ${r.corridor} | €${r.deed_p25_eur_sqm} | €${r.deed_median_eur_sqm} | €${r.deed_p75_eur_sqm} | +${r.portal_typical_markup_pct}% | ${r.gross_yield_pct}% | ${r.transfer_tax_pct}% |`
    );
  }

  lines.push(
    "",
    "## National Registry Direct HTTP Probe",
    "",
    "| Country | Registry / Portal | HTTP Status | Note |",
    "| --- | --- | ---: | --- |"
  );

  for (const p of payload.registryProbes) {
    lines.push(`| ${p.country} | [${p.name}](${p.url}) | ${p.httpStatus ?? "timeout"} | \`${p.note}\` |`);
  }

  lines.push("");
  return lines.join("\n");
}

export async function runEtl() {
  const [benchmarksResp, eurostatCube, registryProbes] = await Promise.all([
    fetchJson(BENCHMARKS_URL),
    fetchJson(EUROSTAT_URL),
    Promise.all(NATIONAL_PORTALS.map((p) => probePortal(p))),
  ]);

  const eurostat = parseEurostatCube(eurostatCube);
  const rawMarkets = Array.isArray(benchmarksResp.markets) ? benchmarksResp.markets : [];

  const markets = rawMarkets.map((m) => {
    const es = eurostat.countries[m.code] || {
      eurostatGeo: m.code === "GR" ? "EL" : m.code,
      reportedInEurostatPrcHpiQ: false,
      latestPeriod: null,
      latestIndex2015: null,
      latestYoyPct: null,
      quarters: [],
    };
    return {
      code: m.code,
      name: m.name?.en || m.code,
      authority: m.authority?.name?.en || "",
      authorityUrl: m.authority?.url || "",
      cadastreUrl: m.authority?.cadastreUrl || "",
      closing: m.closing || {},
      deedChecks: m.deedChecks?.en || [],
      eurostat: es,
      corridors: m.corridors || [],
    };
  });

  const flatRows = [];
  for (const m of markets) {
    for (const c of m.corridors) {
      flatRows.push({
        country: m.code,
        corridor_id: c.id || "",
        corridor: c.name?.en || c.name || c.id || "Unknown",
        walkable: Boolean(c.walkable),
        deed_p25_eur_sqm: c.deedP25 ?? 0,
        deed_median_eur_sqm: c.deedMedian ?? 0,
        deed_p75_eur_sqm: c.deedP75 ?? 0,
        portal_typical_markup_pct: c.portalTypicalMarkupPct ?? 0,
        gross_yield_pct: c.grossYieldPct ?? 0,
        transfer_tax_pct: m.closing?.transferTaxPct ?? 0,
        notary_registry_pct: m.closing?.notaryAndRegistryPct ?? 0,
        legal_tech_eur: m.closing?.legalAndTechnicalEur ?? 0,
        eurostat_latest_period: m.eurostat.latestPeriod || "",
        eurostat_index_2015: m.eurostat.latestIndex2015 ?? "",
        eurostat_yoy_pct: m.eurostat.latestYoyPct ?? "",
        authority: m.authority,
      });
    }
  }

  const coreData = { eurostat, markets, flatRows };
  const dataSha256 = crypto.createHash("sha256").update(JSON.stringify(coreData)).digest("hex");

  const payload = {
    schemaVersion: "1.0.0",
    provenance: {
      dataSha256,
      benchmarksUrl: BENCHMARKS_URL,
      eurostatUrl: EUROSTAT_URL,
      generatedBy: "etl/refresh_deed_index.mjs",
    },
    eurostat,
    registryProbes,
    markets,
    corridorRows: flatRows,
  };

  await fs.mkdir(DATASETS_DIR, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(DATASETS_DIR, "balkan-deed-benchmarks.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8"),
    fs.writeFile(path.join(DATASETS_DIR, "balkan-deed-benchmarks.csv"), buildCsv(flatRows), "utf8"),
    fs.writeFile(path.join(DATASETS_DIR, "BALKAN_DEED_INDEX.md"), buildMarkdown(payload, flatRows), "utf8"),
  ]);

  return {
    dataSha256,
    marketCount: markets.length,
    rowCount: flatRows.length,
    eurostatCountries: Object.keys(eurostat.countries),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary = await runEtl();
  console.log(JSON.stringify(summary, null, 2));
}
