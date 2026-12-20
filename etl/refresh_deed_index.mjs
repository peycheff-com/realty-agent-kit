#!/usr/bin/env node
/**
 * Global & Balkan Official Deed and House Price Index ETL
 *
 * Pulls live verified feeds:
 * - Eurostat prc_hpi_q for all 38 geos (I15_Q + RCH_A, latest 4 quarters)
 * - France DVF open bulk CSV release index (files.data.gouv.fr/geo-dvf/latest/csv/)
 * - UK HM Land Registry Price Paid Data probe + SPARQL query template
 * - Spain INE House Price Index live JSON (DATOS_TABLA/25171)
 * - Portugal INE Bank Valuation Survey live JSON (varcd=0010042)
 * - US FHFA HPI master CSV HEAD probe
 * - Italy OMI, Dubai DLD, Croatia eNekretnine, Slovenia GURS ETN, Serbia RGZ,
 *   Bulgaria NSI & KAIS, Greece Bank of Greece, North Macedonia AKN live probes
 * - Peycheff Realty live corridor benchmarks (realty.peycheff.com/api/benchmarks)
 *
 * Emits SHA-256 stamped global datasets (JSON, CSV, Markdown) and refreshes
 * backward-compatible Balkan datasets (datasets/balkan-deed-benchmarks.*).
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
const PACKS_DIR = path.join(ROOT, "packs");

const UA = "realty-agent-kit/2.0 (+https://github.com/peycheff-com/balkan-realty-agent-kit)";
const BENCHMARKS_URL = process.env.REALTY_BENCHMARKS_URL || "https://realty.peycheff.com/api/benchmarks";

const EUROSTAT_GLOBAL_URL =
  "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hpi_q?purchase=TOTAL&unit=I15_Q&unit=RCH_A&lastTimePeriod=4";
const EUROSTAT_BALKAN_URL =
  "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hpi_q?geo=BG&geo=EL&geo=SI&geo=RS&geo=MK&purchase=TOTAL&unit=I15_Q&unit=RCH_A&lastTimePeriod=8";

const FRANCE_DVF_URL = "https://files.data.gouv.fr/geo-dvf/latest/csv/";
const UK_HMLR_URL = "https://landregistry.data.gov.uk/app/root/doc/ppd";
const UK_HMLR_SPARQL_ENDPOINT = "https://landregistry.data.gov.uk/landregistry/query";
const SPAIN_INE_URL = "https://servicios.ine.es/wstempus/js/EN/DATOS_TABLA/25171?nult=2";
const PORTUGAL_INE_URL = "https://www.ine.pt/ine/json_indicador/pindica.jsp?op=2&varcd=0010042&lang=EN";
const US_FHFA_URL = "https://www.fhfa.gov/hpi/download/monthly/hpi_master.csv";

const UK_HMLR_SPARQL_TEMPLATE = `PREFIX lrppi: <http://landregistry.data.gov.uk/def/ppi/>
PREFIX lrcommon: <http://landregistry.data.gov.uk/def/common/>
SELECT ?date ?amount ?paon ?street ?town ?postcode
WHERE {
  ?trans lrppi:pricePaid ?amount ;
         lrppi:transactionDate ?date ;
         lrppi:propertyAddress ?addr .
  ?addr lrcommon:postcode ?postcode .
  OPTIONAL { ?addr lrcommon:paon ?paon }
  OPTIONAL { ?addr lrcommon:street ?street }
  OPTIONAL { ?addr lrcommon:town ?town }
  FILTER(STRSTARTS(?postcode, "{{POSTCODE_PREFIX}}"))
}
ORDER BY DESC(?date)
LIMIT 50`;

const BALKAN_PORTALS = [
  { country: "BG", name: "NSI Housing Price Index", url: "https://www.nsi.bg/en/content/3170/housing-price-statistics", confidenceTier: "official_deed" },
  { country: "BG", name: "AGKK Cadastre (KAIS)", url: "https://kais.cadastre.bg/", confidenceTier: "official_deed" },
  { country: "GR", name: "Bank of Greece Residential Index", url: "https://www.bankofgreece.gr/en/statistics/real-estate-market/residential-and-commercial-property-price-indices-and-other-short-term-indices", confidenceTier: "official_deed" },
  { country: "SI", name: "GURS ETN / e-Prostor", url: "https://www.e-prostor.gov.si/", confidenceTier: "official_deed" },
  { country: "RS", name: "RGZ Republic Geodetic Authority", url: "https://www.rgz.gov.rs/", confidenceTier: "official_deed" },
  { country: "MK", name: "AKN Cadastre OSSP", url: "https://ossp.katastar.gov.mk/", confidenceTier: "official_deed" },
];

const GLOBAL_EXTRA_PORTALS = [
  { country: "IT", name: "Agenzia delle Entrate OMI Quotazioni", url: "https://www.agenziaentrate.gov.it/portale/schede/fabbricatiterreni/omi/banche-dati/quotazioni-immobiliari", confidenceTier: "official_deed" },
  { country: "AE", name: "Dubai Land Department (DLD) Open Data", url: "https://dubailand.gov.ae/en/open-data/real-estate-data/", confidenceTier: "official_deed" },
  { country: "US", name: "FHFA House Price Index Master CSV", url: US_FHFA_URL, confidenceTier: "official_deed" },
  { country: "GB", name: "HM Land Registry Price Paid Data (PPD)", url: UK_HMLR_URL, confidenceTier: "official_deed" },
  { country: "HR", name: "Croatia OSS Land Registry (Uredjena Zemlja)", url: "https://oss.uredjenazemlja.hr/", confidenceTier: "official_deed" },
];

const CONFIDENCE_TIERS = {
  official_deed: "Government land registry, notary deed feed, or national statistical office HPI/valuation series.",
  cross_portal_comp: "Normalized asking-price distribution across multiple verified listing portals adjusted for market markup.",
  ai_estimate: "Model-inferred estimate where neither official deeds nor sufficient multi-portal comparables exist.",
};

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      redirect: "follow",
      ...options,
      headers: { "User-Agent": UA, ...(options.headers || {}) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, timeoutMs = 18000) {
  const res = await fetchWithTimeout(url, { headers: { Accept: "application/json" } }, timeoutMs);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return await res.json();
}

async function probePortal(portal, timeoutMs = 8000) {
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(portal.url, { method: "HEAD" }, timeoutMs);
    const contentLength = res.headers.get("content-length");
    const lastModified = res.headers.get("last-modified");
    return {
      country: portal.country,
      name: portal.name,
      url: portal.url,
      httpStatus: res.status,
      reachable: res.status >= 200 && res.status < 400,
      latencyMs: Date.now() - started,
      contentLengthBytes: contentLength ? Number(contentLength) : null,
      lastModified: lastModified || null,
      confidenceTier: portal.confidenceTier || "official_deed",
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
      contentLengthBytes: null,
      lastModified: null,
      confidenceTier: portal.confidenceTier || "official_deed",
      note: err?.name === "AbortError" ? "timeout_use_crawl4ai" : `error:${err?.message || "fetch_failed"}`,
    };
  }
}

async function fetchFranceDvfIndex() {
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(FRANCE_DVF_URL, { headers: { Accept: "text/html" } }, 12000);
    const html = res.ok ? await res.text() : "";
    const years = [...html.matchAll(/href="[^"]*\/(20\d{2})\/"/g)].map((m) => m[1]);
    const uniqueYears = [...new Set(years)].sort();
    return {
      country: "FR",
      name: "DGFiP Geo-DVF Open Deed CSV Index",
      url: FRANCE_DVF_URL,
      httpStatus: res.status,
      reachable: res.ok && uniqueYears.length > 0,
      latencyMs: Date.now() - started,
      releaseYears: uniqueYears,
      latestYear: uniqueYears.length ? uniqueYears[uniqueYears.length - 1] : null,
      confidenceTier: "official_deed",
    };
  } catch (err) {
    return {
      country: "FR",
      name: "DGFiP Geo-DVF Open Deed CSV Index",
      url: FRANCE_DVF_URL,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      releaseYears: [],
      latestYear: null,
      confidenceTier: "official_deed",
      error: err?.message || "fetch_failed",
    };
  }
}

async function fetchSpainIneHpi() {
  const started = Date.now();
  try {
    const rows = await fetchJson(SPAIN_INE_URL, 15000);
    const generalIndex = rows.find((r) => /Nacional\.\s*General\.\s*Index/i.test(r.Nombre || ""));
    const generalAnnual = rows.find((r) => /Nacional\.\s*General\.\s*Annual variation/i.test(r.Nombre || ""));
    const generalQuarterly = rows.find((r) => /Nacional\.\s*General\.\s*Quarterly variation/i.test(r.Nombre || ""));
    const latestIdx = generalIndex?.Data?.[0] || null;
    const latestYoy = generalAnnual?.Data?.[0] || null;
    const latestQoq = generalQuarterly?.Data?.[0] || null;
    return {
      country: "ES",
      name: "INE Spain House Price Index (IPV, table 25171)",
      url: SPAIN_INE_URL,
      httpStatus: 200,
      reachable: Boolean(latestIdx),
      latencyMs: Date.now() - started,
      seriesCount: Array.isArray(rows) ? rows.length : 0,
      latestYear: latestIdx?.Anyo ?? null,
      latestPeriodCode: latestIdx?.FK_Periodo ?? null,
      nationalIndex: latestIdx?.Valor ?? null,
      nationalYoyPct: latestYoy?.Valor ?? null,
      nationalQoqPct: latestQoq?.Valor ?? null,
      confidenceTier: "official_deed",
    };
  } catch (err) {
    return {
      country: "ES",
      name: "INE Spain House Price Index (IPV, table 25171)",
      url: SPAIN_INE_URL,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      seriesCount: 0,
      nationalIndex: null,
      nationalYoyPct: null,
      nationalQoqPct: null,
      confidenceTier: "official_deed",
      error: err?.message || "fetch_failed",
    };
  }
}

async function fetchPortugalIneValuation() {
  const started = Date.now();
  try {
    const raw = await fetchJson(PORTUGAL_INE_URL, 15000);
    const root = Array.isArray(raw) ? raw[0] : raw;
    const dados = root?.Dados || {};
    const periods = Object.keys(dados);
    const latestPeriod = periods[0] || null;
    const records = latestPeriod ? dados[latestPeriod] : [];
    const pick = (geoName) => {
      const hit = records.find(
        (r) => r.geodsg === geoName && (r.dim_3 === "T" || r.dim_3_t === "Total") && r.valor
      );
      return hit ? Number(hit.valor) : null;
    };
    const numericCount = records.filter((r) => r.valor && !Number.isNaN(Number(r.valor))).length;
    return {
      country: "PT",
      name: "INE Portugal Bank Valuation Survey (0010042)",
      url: PORTUGAL_INE_URL,
      httpStatus: 200,
      reachable: Boolean(latestPeriod && numericCount > 0),
      latencyMs: Date.now() - started,
      latestPeriod,
      municipalityRowsWithValues: numericCount,
      portugalMedianEurSqm: pick("Portugal"),
      lisboaMedianEurSqm: pick("Lisboa"),
      portoMedianEurSqm: pick("Porto"),
      confidenceTier: "official_deed",
    };
  } catch (err) {
    return {
      country: "PT",
      name: "INE Portugal Bank Valuation Survey (0010042)",
      url: PORTUGAL_INE_URL,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      latestPeriod: null,
      municipalityRowsWithValues: 0,
      portugalMedianEurSqm: null,
      lisboaMedianEurSqm: null,
      portoMedianEurSqm: null,
      confidenceTier: "official_deed",
      error: err?.message || "fetch_failed",
    };
  }
}

/**
 * Decode JSON-stat 2.0 hypercube from Eurostat prc_hpi_q.
 */
export function parseEurostatCube(cube, sourceUrl = EUROSTAT_GLOBAL_URL) {
  const dims = cube.id || [];
  const sizes = cube.size || [];
  const strides = new Array(dims.length).fill(1);
  for (let i = dims.length - 2; i >= 0; i--) {
    strides[i] = strides[i + 1] * sizes[i + 1];
  }

  const unitIdx = cube.dimension?.unit?.category?.index || {};
  const geoIdx = cube.dimension?.geo?.category?.index || {};
  const geoLabels = cube.dimension?.geo?.category?.label || {};
  const timeIdx = cube.dimension?.time?.category?.index || {};
  const values = cube.value || {};

  const timeEntries = Object.entries(timeIdx).sort((a, b) => a[1] - b[1]);
  const geoDimPos = dims.indexOf("geo");
  const unitDimPos = dims.indexOf("unit");
  const timeDimPos = dims.indexOf("time");

  const countries = {};
  const geos = {};
  for (const [geoCode, gPos] of Object.entries(geoIdx)) {
    const iso2 = geoCode === "EL" ? "GR" : geoCode === "UK" ? "GB" : geoCode;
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
    const entry = {
      eurostatGeo: geoCode,
      iso2,
      label: geoLabels[geoCode] || geoCode,
      reportedInEurostatPrcHpiQ: series.length > 0,
      latestPeriod: latest?.period || null,
      latestIndex2015: latest?.index2015 ?? null,
      latestYoyPct: latest?.yoyPct ?? null,
      quarters: series,
    };
    geos[geoCode] = entry;
    countries[iso2] = entry;
  }

  return {
    dataset: "prc_hpi_q",
    updated: cube.updated || null,
    sourceUrl,
    geoCount: Object.keys(geos).length,
    reportedGeoCount: Object.values(geos).filter((g) => g.reportedInEurostatPrcHpiQ).length,
    geos,
    countries,
  };
}

async function loadCountryPacks() {
  const indexRaw = await fs.readFile(path.join(PACKS_DIR, "index.json"), "utf8");
  const index = JSON.parse(indexRaw);
  const packs = [];
  for (const item of index.priorityMarkets || []) {
    const raw = await fs.readFile(path.join(ROOT, item.file), "utf8");
    packs.push(JSON.parse(raw));
  }
  return { index, packs };
}

function csvEscape(v) {
  const s = v === null || v === undefined ? "" : String(v);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildBalkanCsv(rows) {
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

function buildGlobalCsv(rows) {
  const headers = [
    "record_type",
    "iso2",
    "eurostat_geo",
    "market_name",
    "corridor_id",
    "corridor",
    "currency",
    "deed_p25_eur_sqm",
    "deed_median_eur_sqm",
    "deed_p75_eur_sqm",
    "portal_typical_markup_pct",
    "gross_yield_pct",
    "transfer_tax_pct",
    "notary_registry_pct",
    "legal_tech_eur",
    "buyer_broker_typical_pct",
    "eurostat_latest_period",
    "eurostat_index_2015",
    "eurostat_yoy_pct",
    "national_metric_label",
    "national_metric_value",
    "confidence_tier",
    "primary_source_url",
    "authority",
  ];
  const lines = [headers.join(",")];
  for (const r of rows) {
    lines.push(headers.map((h) => csvEscape(r[h])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function buildBalkanMarkdown(payload, rows) {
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
    "## Corridor Deed Benchmarks (EUR/m2)",
    "",
    "| Country | Corridor | Deed P25 | Deed Median | Deed P75 | Ask Markup | Gross Yield | Transfer Tax |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const r of rows) {
    lines.push(
      `| ${r.country} | ${r.corridor} | EUR ${r.deed_p25_eur_sqm} | EUR ${r.deed_median_eur_sqm} | EUR ${r.deed_p75_eur_sqm} | +${r.portal_typical_markup_pct}% | ${r.gross_yield_pct}% | ${r.transfer_tax_pct}% |`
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

function buildGlobalMarkdown(payload) {
  const lines = [
    "# Global Residential Deed & House Price Index",
    "",
    "> Generated by `etl/refresh_deed_index.mjs` from live Eurostat `prc_hpi_q` (all 38 geos), France DVF, UK HM Land Registry, Spain INE, Portugal INE, US FHFA, Italy OMI, Dubai DLD, and national registry probes.",
    "",
    `- **Provenance SHA-256 (core data):** \`${payload.provenance.dataSha256}\``,
    `- **Eurostat \`prc_hpi_q\` updated:** \`${payload.eurostat.updated || "n/a"}\``,
    `- **Eurostat geos tracked:** ${payload.eurostat.geoCount} (${payload.eurostat.reportedGeoCount} with live quarterly observations)`,
    `- **Priority country packs:** ${payload.priorityMarkets.length} (${payload.priorityMarkets.map((m) => m.iso2).join(", ")})`,
    `- **Total benchmark rows (CSV / Parquet):** ${payload.rows.length}`,
    "",
    "## Confidence Tiers",
    "",
    "- `official_deed`: Government land registry, notary deed feed, or national statistical office HPI/valuation series.",
    "- `cross_portal_comp`: Normalized asking-price distribution across multiple verified listing portals adjusted for market markup.",
    "- `ai_estimate`: Model-inferred estimate where neither official deeds nor sufficient multi-portal comparables exist.",
    "",
    "## Live National Open-Data Feeds",
    "",
    "| Market | Source | Status | Live Signal | Confidence |",
    "| --- | --- | --- | --- | --- |",
    `| FR | [DGFiP Geo-DVF](${payload.liveFeeds.franceDvf.url}) | HTTP ${payload.liveFeeds.franceDvf.httpStatus ?? "err"} | Releases: ${payload.liveFeeds.franceDvf.releaseYears.join(", ") || "n/a"} | \`${payload.liveFeeds.franceDvf.confidenceTier}\` |`,
    `| ES | [INE Spain IPV 25171](${payload.liveFeeds.spainIne.url}) | HTTP ${payload.liveFeeds.spainIne.httpStatus ?? "err"} | Index ${payload.liveFeeds.spainIne.nationalIndex ?? "n/a"} (${payload.liveFeeds.spainIne.latestYear ?? "n/a"}), YoY ${payload.liveFeeds.spainIne.nationalYoyPct ?? "n/a"}% | \`${payload.liveFeeds.spainIne.confidenceTier}\` |`,
    `| PT | [INE Portugal 0010042](${payload.liveFeeds.portugalIne.url}) | HTTP ${payload.liveFeeds.portugalIne.httpStatus ?? "err"} | ${payload.liveFeeds.portugalIne.latestPeriod ?? "n/a"}: PT EUR ${payload.liveFeeds.portugalIne.portugalMedianEurSqm ?? "n/a"}/m2, Lisboa EUR ${payload.liveFeeds.portugalIne.lisboaMedianEurSqm ?? "n/a"}/m2, Porto EUR ${payload.liveFeeds.portugalIne.portoMedianEurSqm ?? "n/a"}/m2 | \`${payload.liveFeeds.portugalIne.confidenceTier}\` |`,
    `| GB | [HM Land Registry PPD](${payload.liveFeeds.ukHmlr.url}) | HTTP ${payload.liveFeeds.ukHmlr.httpStatus ?? "err"} | SPARQL endpoint + bulk PPD live | \`${payload.liveFeeds.ukHmlr.confidenceTier}\` |`,
    `| US | [FHFA HPI Master CSV](${payload.liveFeeds.usFhfa.url}) | HTTP ${payload.liveFeeds.usFhfa.httpStatus ?? "err"} | Size: ${payload.liveFeeds.usFhfa.contentLengthBytes ? `${(payload.liveFeeds.usFhfa.contentLengthBytes / 1048576).toFixed(2)} MB` : "n/a"} | \`${payload.liveFeeds.usFhfa.confidenceTier}\` |`,
    "",
    "## Priority Markets Snapshot (16 Country Packs)",
    "",
    "| ISO2 | Market | Currency | Transfer Tax | Notary/Reg | Buyer Broker | Eurostat Latest | Index (2015=100) | YoY (%) | Confidence |",
    "| --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: | --- |",
  ];

  for (const m of payload.priorityMarkets) {
    const es = m.eurostat;
    lines.push(
      `| ${m.iso2} | ${m.name} | ${m.currency} | ${m.closingCosts.transferTaxPct}% | ${m.closingCosts.notaryRegistryPct}% | ${m.closingCosts.buyerBrokerTypicalPct}% | ${es?.latestPeriod || "n/a"} | ${es?.latestIndex2015 ?? "n/a"} | ${es?.latestYoyPct !== null && es?.latestYoyPct !== undefined ? `${es.latestYoyPct > 0 ? "+" : ""}${es.latestYoyPct}%` : "n/a"} | \`${m.confidenceTier}\` |`
    );
  }

  lines.push(
    "",
    "## All 38 Eurostat `prc_hpi_q` Geos",
    "",
    "| Geo | ISO2 | Label | Latest Quarter | Index (2015=100) | YoY (%) |",
    "| --- | --- | --- | --- | ---: | ---: |"
  );

  for (const g of Object.values(payload.eurostat.geos)) {
    lines.push(
      `| ${g.eurostatGeo} | ${g.iso2} | ${g.label} | ${g.latestPeriod || "n/a"} | ${g.latestIndex2015 ?? "n/a"} | ${g.latestYoyPct !== null && g.latestYoyPct !== undefined ? `${g.latestYoyPct > 0 ? "+" : ""}${g.latestYoyPct}%` : "n/a"} |`
    );
  }

  lines.push(
    "",
    "## National Registry Direct HTTP Probes",
    "",
    "| Country | Registry / Portal | HTTP Status | Confidence | Note |",
    "| --- | --- | ---: | --- | --- |"
  );

  for (const p of payload.registryProbes) {
    lines.push(`| ${p.country} | [${p.name}](${p.url}) | ${p.httpStatus ?? "timeout"} | \`${p.confidenceTier}\` | \`${p.note}\` |`);
  }

  lines.push("");
  return lines.join("\n");
}

export async function runEtl() {
  const [
    benchmarksResp,
    eurostatGlobalCube,
    eurostatBalkanCube,
    balkanProbes,
    globalExtraProbes,
    franceDvf,
    spainIne,
    portugalIne,
    packBundle,
  ] = await Promise.all([
    fetchJson(BENCHMARKS_URL),
    fetchJson(EUROSTAT_GLOBAL_URL),
    fetchJson(EUROSTAT_BALKAN_URL),
    Promise.all(BALKAN_PORTALS.map((p) => probePortal(p))),
    Promise.all(GLOBAL_EXTRA_PORTALS.map((p) => probePortal(p))),
    fetchFranceDvfIndex(),
    fetchSpainIneHpi(),
    fetchPortugalIneValuation(),
    loadCountryPacks(),
  ]);

  const eurostatGlobal = parseEurostatCube(eurostatGlobalCube, EUROSTAT_GLOBAL_URL);
  const eurostatBalkan = parseEurostatCube(eurostatBalkanCube, EUROSTAT_BALKAN_URL);

  // 1. Backward-compatible Balkan dataset (preserves exact Gate 1 schema)
  const rawBalkanMarkets = Array.isArray(benchmarksResp.markets) ? benchmarksResp.markets : [];
  const balkanMarkets = rawBalkanMarkets.map((m) => {
    const es = eurostatBalkan.countries[m.code] || {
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

  const balkanFlatRows = [];
  for (const m of balkanMarkets) {
    for (const c of m.corridors) {
      balkanFlatRows.push({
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

  const balkanCoreData = { eurostat: eurostatBalkan, markets: balkanMarkets, flatRows: balkanFlatRows };
  const balkanSha256 = crypto.createHash("sha256").update(JSON.stringify(balkanCoreData)).digest("hex");
  const balkanPayload = {
    schemaVersion: "1.0.0",
    provenance: {
      dataSha256: balkanSha256,
      benchmarksUrl: BENCHMARKS_URL,
      eurostatUrl: EUROSTAT_BALKAN_URL,
      generatedBy: "etl/refresh_deed_index.mjs",
    },
    eurostat: eurostatBalkan,
    registryProbes: balkanProbes,
    markets: balkanMarkets,
    corridorRows: balkanFlatRows,
  };

  // 2. Global dataset covering all 16 priority country packs + all 38 Eurostat geos + live corridors
  const ukHmlrProbe = globalExtraProbes.find((p) => p.country === "GB");
  const usFhfaProbe = globalExtraProbes.find((p) => p.country === "US");
  const allRegistryProbes = [...globalExtraProbes, ...balkanProbes];

  const liveFeeds = {
    franceDvf,
    ukHmlr: {
      ...ukHmlrProbe,
      sparqlEndpoint: UK_HMLR_SPARQL_ENDPOINT,
      sparqlTemplate: UK_HMLR_SPARQL_TEMPLATE,
    },
    spainIne,
    portugalIne,
    usFhfa: usFhfaProbe,
  };

  const priorityMarkets = packBundle.packs.map((pack) => {
    const es = pack.eurostatGeo ? eurostatGlobal.geos[pack.eurostatGeo] || null : null;
    const primarySource = pack.officialDeedSources?.[0] || null;
    return {
      iso2: pack.iso2,
      name: pack.name,
      currency: pack.currency,
      eurostatGeo: pack.eurostatGeo,
      closingCosts: pack.closingCosts,
      foreignBuyerRule: pack.foreignBuyerRule,
      mandatoryTitleChecksCount: (pack.mandatoryTitleChecks || []).length,
      portals: pack.portals,
      brokerLocale: pack.brokerLocale,
      officialDeedSources: pack.officialDeedSources,
      eurostat: es,
      confidenceTier: primarySource?.confidenceTier || (es?.reportedInEurostatPrcHpiQ ? "official_deed" : "cross_portal_comp"),
    };
  });

  const globalRows = [];
  const packByIso = new Map(packBundle.packs.map((p) => [p.iso2, p]));

  // Country-level rows for all 16 priority markets
  for (const pm of priorityMarkets) {
    let metricLabel = "";
    let metricValue = "";
    let medianEurSqm = "";
    if (pm.iso2 === "FR" && franceDvf.latestYear) {
      metricLabel = "dvf_latest_release_year";
      metricValue = franceDvf.latestYear;
    } else if (pm.iso2 === "ES" && spainIne.nationalIndex !== null) {
      metricLabel = "ine_ipv_national_index";
      metricValue = String(spainIne.nationalIndex);
    } else if (pm.iso2 === "PT" && portugalIne.portugalMedianEurSqm !== null) {
      metricLabel = "ine_bank_eval_median_eur_sqm";
      metricValue = String(portugalIne.portugalMedianEurSqm);
      medianEurSqm = portugalIne.portugalMedianEurSqm;
    } else if (pm.iso2 === "US" && usFhfaProbe?.contentLengthBytes) {
      metricLabel = "fhfa_hpi_master_csv_bytes";
      metricValue = String(usFhfaProbe.contentLengthBytes);
    } else if (pm.eurostat?.latestIndex2015 !== null && pm.eurostat?.latestIndex2015 !== undefined) {
      metricLabel = "eurostat_hpi_2015";
      metricValue = String(pm.eurostat.latestIndex2015);
    }

    globalRows.push({
      record_type: "priority_market",
      iso2: pm.iso2,
      eurostat_geo: pm.eurostatGeo || "",
      market_name: pm.name,
      corridor_id: `${pm.iso2.toLowerCase()}-national`,
      corridor: `${pm.name} (National)`,
      currency: pm.currency,
      deed_p25_eur_sqm: "",
      deed_median_eur_sqm: medianEurSqm,
      deed_p75_eur_sqm: "",
      portal_typical_markup_pct: "",
      gross_yield_pct: "",
      transfer_tax_pct: pm.closingCosts.transferTaxPct,
      notary_registry_pct: pm.closingCosts.notaryRegistryPct,
      legal_tech_eur: pm.closingCosts.legalTechEur,
      buyer_broker_typical_pct: pm.closingCosts.buyerBrokerTypicalPct,
      eurostat_latest_period: pm.eurostat?.latestPeriod || "",
      eurostat_index_2015: pm.eurostat?.latestIndex2015 ?? "",
      eurostat_yoy_pct: pm.eurostat?.latestYoyPct ?? "",
      national_metric_label: metricLabel,
      national_metric_value: metricValue,
      confidence_tier: pm.confidenceTier,
      primary_source_url: pm.officialDeedSources?.[0]?.url || "",
      authority: pm.officialDeedSources?.[0]?.name || "",
    });
  }

  // Pan-EU Eurostat fallback rows for remaining Eurostat geos not already covered by a priority pack
  const coveredEurostatGeos = new Set(priorityMarkets.map((m) => m.eurostatGeo).filter(Boolean));
  const fallbackCosts = packBundle.index.panEuEurostatFallback.defaultClosingCostsEstimate;
  for (const g of Object.values(eurostatGlobal.geos)) {
    if (coveredEurostatGeos.has(g.eurostatGeo)) continue;
    globalRows.push({
      record_type: "eurostat_fallback",
      iso2: g.iso2,
      eurostat_geo: g.eurostatGeo,
      market_name: g.label,
      corridor_id: `${g.eurostatGeo.toLowerCase()}-eurostat`,
      corridor: `${g.label} (Eurostat prc_hpi_q)`,
      currency: "EUR",
      deed_p25_eur_sqm: "",
      deed_median_eur_sqm: "",
      deed_p75_eur_sqm: "",
      portal_typical_markup_pct: "",
      gross_yield_pct: "",
      transfer_tax_pct: fallbackCosts.transferTaxPct,
      notary_registry_pct: fallbackCosts.notaryRegistryPct,
      legal_tech_eur: fallbackCosts.legalTechEur,
      buyer_broker_typical_pct: fallbackCosts.buyerBrokerTypicalPct,
      eurostat_latest_period: g.latestPeriod || "",
      eurostat_index_2015: g.latestIndex2015 ?? "",
      eurostat_yoy_pct: g.latestYoyPct ?? "",
      national_metric_label: g.latestIndex2015 !== null ? "eurostat_hpi_2015" : "",
      national_metric_value: g.latestIndex2015 !== null ? String(g.latestIndex2015) : "",
      confidence_tier: g.reportedInEurostatPrcHpiQ ? "official_deed" : "ai_estimate",
      primary_source_url: EUROSTAT_GLOBAL_URL,
      authority: "Eurostat prc_hpi_q",
    });
  }

  // Portugal live INE municipality benchmarks (Lisboa & Porto)
  if (portugalIne.lisboaMedianEurSqm) {
    const ptPack = packByIso.get("PT");
    const ptEs = eurostatGlobal.geos.PT;
    for (const [slug, label, val] of [
      ["pt-lisboa", "Lisboa (INE Bank Valuation)", portugalIne.lisboaMedianEurSqm],
      ["pt-porto", "Porto (INE Bank Valuation)", portugalIne.portoMedianEurSqm],
    ]) {
      if (!val) continue;
      globalRows.push({
        record_type: "corridor_benchmark",
        iso2: "PT",
        eurostat_geo: "PT",
        market_name: "Portugal",
        corridor_id: slug,
        corridor: label,
        currency: "EUR",
        deed_p25_eur_sqm: "",
        deed_median_eur_sqm: val,
        deed_p75_eur_sqm: "",
        portal_typical_markup_pct: "",
        gross_yield_pct: "",
        transfer_tax_pct: ptPack.closingCosts.transferTaxPct,
        notary_registry_pct: ptPack.closingCosts.notaryRegistryPct,
        legal_tech_eur: ptPack.closingCosts.legalTechEur,
        buyer_broker_typical_pct: ptPack.closingCosts.buyerBrokerTypicalPct,
        eurostat_latest_period: ptEs?.latestPeriod || "",
        eurostat_index_2015: ptEs?.latestIndex2015 ?? "",
        eurostat_yoy_pct: ptEs?.latestYoyPct ?? "",
        national_metric_label: "ine_bank_eval_median_eur_sqm",
        national_metric_value: String(val),
        confidence_tier: "official_deed",
        primary_source_url: PORTUGAL_INE_URL,
        authority: "INE Portugal (varcd 0010042)",
      });
    }
  }

  // Balkan live corridor benchmarks from Peycheff Realty
  for (const r of balkanFlatRows) {
    const pack = packByIso.get(r.country);
    globalRows.push({
      record_type: "corridor_benchmark",
      iso2: r.country,
      eurostat_geo: pack?.eurostatGeo || r.country,
      market_name: pack?.name || r.country,
      corridor_id: r.corridor_id,
      corridor: r.corridor,
      currency: pack?.currency || "EUR",
      deed_p25_eur_sqm: r.deed_p25_eur_sqm,
      deed_median_eur_sqm: r.deed_median_eur_sqm,
      deed_p75_eur_sqm: r.deed_p75_eur_sqm,
      portal_typical_markup_pct: r.portal_typical_markup_pct,
      gross_yield_pct: r.gross_yield_pct,
      transfer_tax_pct: r.transfer_tax_pct,
      notary_registry_pct: r.notary_registry_pct,
      legal_tech_eur: r.legal_tech_eur,
      buyer_broker_typical_pct: pack?.closingCosts?.buyerBrokerTypicalPct ?? 2.0,
      eurostat_latest_period: r.eurostat_latest_period,
      eurostat_index_2015: r.eurostat_index_2015,
      eurostat_yoy_pct: r.eurostat_yoy_pct,
      national_metric_label: "corridor_deed_median_eur_sqm",
      national_metric_value: String(r.deed_median_eur_sqm),
      confidence_tier: r.country === "SI" || r.country === "BG" ? "official_deed" : "cross_portal_comp",
      primary_source_url: BENCHMARKS_URL,
      authority: r.authority,
    });
  }

  const globalCoreData = {
    eurostat: eurostatGlobal,
    priorityMarkets,
    liveFeeds: {
      franceDvf: { releaseYears: franceDvf.releaseYears, latestYear: franceDvf.latestYear },
      spainIne: {
        latestYear: spainIne.latestYear,
        nationalIndex: spainIne.nationalIndex,
        nationalYoyPct: spainIne.nationalYoyPct,
      },
      portugalIne: {
        latestPeriod: portugalIne.latestPeriod,
        portugalMedianEurSqm: portugalIne.portugalMedianEurSqm,
        lisboaMedianEurSqm: portugalIne.lisboaMedianEurSqm,
        portoMedianEurSqm: portugalIne.portoMedianEurSqm,
      },
    },
    rows: globalRows,
  };
  const globalSha256 = crypto.createHash("sha256").update(JSON.stringify(globalCoreData)).digest("hex");

  const globalPayload = {
    schemaVersion: "2.0.0",
    provenance: {
      dataSha256: globalSha256,
      eurostatUrl: EUROSTAT_GLOBAL_URL,
      benchmarksUrl: BENCHMARKS_URL,
      generatedBy: "etl/refresh_deed_index.mjs",
      confidenceTiers: CONFIDENCE_TIERS,
    },
    eurostat: eurostatGlobal,
    liveFeeds,
    registryProbes: allRegistryProbes,
    priorityMarkets,
    rows: globalRows,
  };

  await fs.mkdir(DATASETS_DIR, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(DATASETS_DIR, "global-deed-benchmarks.json"), `${JSON.stringify(globalPayload, null, 2)}\n`, "utf8"),
    fs.writeFile(path.join(DATASETS_DIR, "global-deed-benchmarks.csv"), buildGlobalCsv(globalRows), "utf8"),
    fs.writeFile(path.join(DATASETS_DIR, "GLOBAL_DEED_INDEX.md"), buildGlobalMarkdown(globalPayload), "utf8"),
    fs.writeFile(path.join(DATASETS_DIR, "balkan-deed-benchmarks.json"), `${JSON.stringify(balkanPayload, null, 2)}\n`, "utf8"),
    fs.writeFile(path.join(DATASETS_DIR, "balkan-deed-benchmarks.csv"), buildBalkanCsv(balkanFlatRows), "utf8"),
    fs.writeFile(path.join(DATASETS_DIR, "BALKAN_DEED_INDEX.md"), buildBalkanMarkdown(balkanPayload, balkanFlatRows), "utf8"),
  ]);

  return {
    globalSha256,
    balkanSha256,
    eurostatGeoCount: eurostatGlobal.geoCount,
    eurostatReportedGeoCount: eurostatGlobal.reportedGeoCount,
    priorityMarketCount: priorityMarkets.length,
    globalRowCount: globalRows.length,
    balkanCorridorCount: balkanFlatRows.length,
    franceDvfLatestYear: franceDvf.latestYear,
    spainIneNationalIndex: spainIne.nationalIndex,
    portugalIneLisboaEurSqm: portugalIne.lisboaMedianEurSqm,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary = await runEtl();
  console.log(JSON.stringify(summary, null, 2));
}
