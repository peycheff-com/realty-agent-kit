// Public statistical series, release directories and reachability probes.
import { execFileSync } from "node:child_process";
import dns from "node:dns";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const PACKS_DIR = path.join(ROOT, "packs");

const UA = "realty-agent-kit/2.1 (+https://github.com/peycheff-com/realty-agent-kit)";
export const BENCHMARKS_URL = "https://realty.peycheff.com/api/benchmarks";

export const EUROSTAT_GLOBAL_URL =
  "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hpi_q?purchase=TOTAL&unit=I15_Q&unit=RCH_A&lastTimePeriod=4";
export const EUROSTAT_BALKAN_URL =
  "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hpi_q?geo=BG&geo=EL&geo=SI&geo=RS&geo=MK&purchase=TOTAL&unit=I15_Q&unit=RCH_A&lastTimePeriod=8";

const FRANCE_DVF_URL = "https://files.data.gouv.fr/geo-dvf/latest/csv/";
const UK_HMLR_URL = "https://landregistry.data.gov.uk/app/root/doc/ppd";
const UK_HMLR_SPARQL_ENDPOINT = "https://landregistry.data.gov.uk/landregistry/query";
const SPAIN_INE_URL = "https://servicios.ine.es/wstempus/js/EN/DATOS_TABLA/25171?nult=2";
const SPAIN_MIVAU_URL = "https://cdn.mivau.gob.es/portal-web-mivau/Datos_MIVAU/CSV/VDP006_01.csv";
const NL_CBS_ODATA_BASE = "https://opendata.cbs.nl/ODataApi/odata/83625ENG";
const PORTUGAL_INE_URL = "https://www.ine.pt/ine/json_indicador/pindica.jsp?op=2&varcd=0010042&lang=EN";
const US_FHFA_URL = "https://www.fhfa.gov/hpi/download/monthly/hpi_master.csv";
const GURS_ETN_REPORT_URL =
  "https://www.e-prostor.gov.si/fileadmin/Podrocja/Trg_vrednosti_nep/Trg_nepremicnin/Porocila_o_trgu_nepremicnin/2025/Letno_porocilo_za_leto_2025.pdf";
const RGZ_QUARTERLY_REPORT_URL =
  "https://www.rgz.gov.rs/content/docs/000/000/007/%D0%9A%D0%B2%D0%B0%D1%80%D1%82%D0%B0%D0%BB%D0%BD%D0%B8%20%D0%B8%D0%B7%D0%B2%D0%B5%D1%88%D1%82%D0%B0%D1%98%20III%202026.pdf";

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
  { country: "BG", name: "NSI Housing Price Index", url: "https://www.nsi.bg/en/statistical-data/99", confidenceTier: "source_link" },
  { country: "BG", name: "AGKK Cadastre (KAIS)", url: "https://kais.cadastre.bg/", confidenceTier: "source_link" },
  { country: "GR", name: "Bank of Greece Residential Index", url: "https://www.bankofgreece.gr/en/statistics/real-estate-market/residential-and-commercial-property-price-indices-and-other-short-term-indices", confidenceTier: "source_link" },
  { country: "SI", name: "GURS ETN / e-Prostor", url: "https://www.e-prostor.gov.si/", confidenceTier: "source_link" },
  { country: "RS", name: "RGZ Republic Geodetic Authority", url: "https://www.rgz.gov.rs/", confidenceTier: "source_link" },
  { country: "MK", name: "AKN Cadastre OSSP", url: "https://ossp.katastar.gov.mk/", confidenceTier: "source_link" },
];

const GLOBAL_EXTRA_PORTALS = [
  { country: "IT", name: "Agenzia delle Entrate OMI Quotazioni", url: "https://www.agenziaentrate.gov.it/portale/schede/fabbricatiterreni/omi/banche-dati/quotazioni-immobiliari", confidenceTier: "source_link" },
  { country: "AE", name: "Dubai Land Department (DLD) Open Data", url: "https://dubailand.gov.ae/en/open-data/real-estate-data/", confidenceTier: "source_link" },
  { country: "US", name: "FHFA House Price Index Master CSV", url: US_FHFA_URL, confidenceTier: "source_link" },
  { country: "GB", name: "HM Land Registry Price Paid Data (PPD)", url: UK_HMLR_URL, confidenceTier: "source_link" },
  { country: "HR", name: "Croatia OSS Land Registry (Uredjena Zemlja)", url: "https://oss.uredjenazemlja.hr/", confidenceTier: "source_link" },
];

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

async function fetchJson(url, timeoutMs = 45000) {
  const res = await fetchWithTimeout(url, { headers: { Accept: "application/json" } }, timeoutMs);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return await res.json();
}

async function probePortal(portal, timeoutMs = 18000) {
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
      confidenceTier: portal.confidenceTier || "source_link",
      note: res.status === 403 || res.status === 429 ? "access_limited" : res.ok ? "reachable" : "unavailable",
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
      confidenceTier: portal.confidenceTier || "source_link",
      note: err?.name === "AbortError" ? "timeout" : `error:${err?.message || "fetch_failed"}`,
    };
  }
}

async function fetchFranceDvfIndex() {
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(FRANCE_DVF_URL, { headers: { Accept: "text/html" } }, 30000);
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
      confidenceTier: "release_inventory",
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
      confidenceTier: "release_inventory",
      error: err?.message || "fetch_failed",
    };
  }
}

async function fetchSpainIneHpi() {
  const started = Date.now();
  try {
    const rows = await fetchJson(SPAIN_INE_URL, 30000);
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
      confidenceTier: "index_only",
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
      confidenceTier: "index_only",
      error: err?.message || "fetch_failed",
    };
  }
}

async function fetchPortugalIneValuation() {
  const started = Date.now();
  try {
    const raw = await fetchJson(PORTUGAL_INE_URL, 30000);
    const root = Array.isArray(raw) ? raw[0] : raw;
    const dados = root?.Dados || {};
    const periods = Object.keys(dados);
    const latestPeriod = periods.filter(p=>Number.isFinite(Date.parse(p))).sort((a,b)=>Date.parse(b)-Date.parse(a))[0] || null;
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
      confidenceTier: "bank_valuation",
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
      confidenceTier: "bank_valuation",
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

async function fetchUsFhfaHpi() {
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(US_FHFA_URL, { headers: { Accept: "text/csv" } }, 35000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const usaQuarterly = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("traditional,purchase-only,quarterly,United States,USA,")) continue;
      const parts = line.split(",");
      const yr = Number(parts[6]);
      const qtr = Number(parts[7]);
      const nsa = Number(parts[8]);
      const sa = Number(parts[9]);
      if (Number.isFinite(yr) && Number.isFinite(qtr) && Number.isFinite(nsa)) {
        usaQuarterly.push({ period: `${yr}-Q${qtr}`, yr, qtr, indexNsa: nsa, indexSa: Number.isFinite(sa) ? sa : null });
      }
    }
    usaQuarterly.sort((a, b) => (a.yr - b.yr) || (a.qtr - b.qtr));
    const latest = usaQuarterly.length ? usaQuarterly[usaQuarterly.length - 1] : null;
    const prevYear = latest ? usaQuarterly.find((r) => r.yr === latest.yr - 1 && r.qtr === latest.qtr) : null;
    const yoyPct = latest && prevYear && prevYear.indexNsa > 0
      ? Number((((latest.indexNsa - prevYear.indexNsa) / prevYear.indexNsa) * 100).toFixed(2))
      : null;
    return {
      country: "US",
      name: "FHFA House Price Index (Purchase-Only, Quarterly)",
      url: US_FHFA_URL,
      httpStatus: res.status,
      reachable: Boolean(latest),
      latencyMs: Date.now() - started,
      latestPeriod: latest?.period ?? null,
      nationalIndexNsa: latest?.indexNsa ?? null,
      nationalIndexSa: latest?.indexSa ?? null,
      nationalYoyPct: yoyPct,
      confidenceTier: "index_only",
    };
  } catch (err) {
    return {
      country: "US",
      name: "FHFA House Price Index (Purchase-Only, Quarterly)",
      url: US_FHFA_URL,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      latestPeriod: null,
      nationalIndexNsa: null,
      nationalIndexSa: null,
      nationalYoyPct: null,
      confidenceTier: "index_only",
      error: err?.message || "fetch_failed",
    };
  }
}

async function loadRegionalHighlights() {
  const parquetPath = path.join(ROOT, "datasets", "regional-prices.parquet");
  try {
    await fs.access(parquetPath);
    const py = [
      "import duckdb, json, sys",
      "con = duckdb.connect()",
      "p = sys.argv[1]",
      "fr = con.execute(\"SELECT code, observations, p25, median, p75, period FROM read_parquet(?) WHERE country='FR' AND segment='flat' AND period='2025' AND code IN ('75111','75115','69383','13208','06088','33063','31555') ORDER BY median DESC\", [p]).fetchall()",
      "gb = con.execute(\"SELECT code, observations, p25, median, p75, period FROM read_parquet(?) WHERE country='GB' AND segment='flat' AND period='2025' AND code IN ('city-of-westminster','camden','manchester','birmingham','leeds') ORDER BY median DESC\", [p]).fetchall()",
      "it = con.execute(\"SELECT code, midpoint, period FROM read_parquet(?) WHERE country='IT' AND segment='normal' AND code IN ('B15','B12','B16','B18','B19') ORDER BY midpoint DESC\", [p]).fetchall()",
      "print(json.dumps({'fr': fr, 'gb': gb, 'it': it}))",
    ].join("\n");
    const raw = execFileSync("uv", ["run", "--with", "duckdb", "python3", "-c", py, parquetPath], {
      encoding: "utf8",
      timeout: 25000,
    });
    const parsed = JSON.parse(raw);
    const loadNames = async (cc) => {
      const d = JSON.parse(await fs.readFile(path.join(ROOT, "datasets", "district-boundaries", `${cc}.json`), "utf8"));
      return d.districts || {};
    };
    const [frNames, gbNames, itNames] = await Promise.all([loadNames("fr"), loadNames("gb"), loadNames("it")]);
    return {
      fr: parsed.fr.map(([code, observations, p25, median, p75, period]) => ({
        code,
        name: frNames[code]?.name || code,
        observations,
        p25,
        median,
        p75,
        period,
      })),
      gb: parsed.gb.map(([code, observations, p25, median, p75, period]) => ({
        code,
        name: gbNames[code]?.name || code,
        observations,
        p25,
        median,
        p75,
        period,
      })),
      it: parsed.it.map(([code, midpoint, period]) => ({
        code,
        name: itNames[code]?.name || code,
        midpoint,
        period,
      })),
    };
  } catch {
    return { fr: [], gb: [], it: [] };
  }
}

async function fetchSpainMivauAppraised() {
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(SPAIN_MIVAU_URL, { headers: { Accept: "text/csv" } }, 30000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = (await res.text()).replace(/^\uFEFF/, "");
    const lines = text.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) throw new Error("empty_csv");
    const parsed = [];
    let bestYr = 0, bestQ = 0;
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(";");
      const yr = Number(cols[0]), q = Number(cols[1]), val = Number(String(cols[2] || "").replace(",", "."));
      const regimen = (cols[3] || "").trim();
      const prov = (cols[5] || "").trim();
      const ccaa = (cols[6] || "").trim();
      if (regimen !== "Libre" || !Number.isFinite(yr) || !Number.isFinite(q) || !Number.isFinite(val) || val <= 0) continue;
      if (yr > bestYr || (yr === bestYr && q > bestQ)) { bestYr = yr; bestQ = q; }
      parsed.push({ yr, q, val, prov, ccaa });
    }
    const targetDefs = [
      { id: "es-madrid", name: "Madrid", match: (r) => /^Madrid$/i.test(r.prov) || /Comunidad de Madrid/i.test(r.ccaa) },
      { id: "es-barcelona", name: "Barcelona", match: (r) => /^Barcelona$/i.test(r.prov) },
      { id: "es-malaga", name: "Málaga", match: (r) => /^Málaga$/i.test(r.prov) },
      { id: "es-balears", name: "Balearic Islands", match: (r) => /Balears/i.test(r.prov) },
      { id: "es-alicante", name: "Alicante", match: (r) => /Alicante/i.test(r.prov) },
      { id: "es-valencia", name: "Valencia", match: (r) => /Valencia/i.test(r.prov) },
    ];
    const latestRows = parsed.filter((r) => r.yr === bestYr && r.q === bestQ);
    const provinces = [];
    for (const def of targetDefs) {
      const hit = latestRows.find(def.match);
      if (hit) provinces.push({ id: def.id, name: def.name, eurSqm: Math.round(hit.val) });
    }
    return {
      country: "ES",
      name: "Spain MIVAU Appraised Housing Value (Valor Tasado Libre, VDP006_01)",
      url: SPAIN_MIVAU_URL,
      httpStatus: res.status,
      reachable: provinces.length > 0,
      latencyMs: Date.now() - started,
      latestPeriod: bestYr ? `${bestYr}-Q${bestQ}` : null,
      provinces,
      confidenceTier: "bank_valuation",
    };
  } catch (err) {
    return {
      country: "ES",
      name: "Spain MIVAU Appraised Housing Value (Valor Tasado Libre, VDP006_01)",
      url: SPAIN_MIVAU_URL,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      latestPeriod: null,
      provinces: [],
      confidenceTier: "bank_valuation",
      error: err?.message || "fetch_failed",
    };
  }
}

async function fetchNetherlandsCbsOdata() {
  const started = Date.now();
  try {
    const periodsJson = await fetchJson(`${NL_CBS_ODATA_BASE}/Periods?$format=json`, 25000);
    const annual = (periodsJson?.value || []).map((p) => p.Key).filter((k) => typeof k === "string" && k.endsWith("JJ00")).sort();
    const latestPeriod = annual.length ? annual[annual.length - 1] : null;
    if (!latestPeriod) throw new Error("no_periods");
    const dataJson = await fetchJson(
      `${NL_CBS_ODATA_BASE}/TypedDataSet?$format=json&$filter=Periods%20eq%20'${encodeURIComponent(latestPeriod)}'`,
      30000
    );
    const want = {
      NL01: { id: "nl-netherlands", name: "Netherlands" },
      GM0363: { id: "nl-amsterdam", name: "Amsterdam" },
      GM0344: { id: "nl-utrecht", name: "Utrecht" },
      GM0772: { id: "nl-eindhoven", name: "Eindhoven" },
      GM0518: { id: "nl-the-hague", name: "The Hague" },
      GM0599: { id: "nl-rotterdam", name: "Rotterdam" },
    };
    const regions = [];
    for (const row of dataJson?.value || []) {
      const code = String(row.Regions || "").trim();
      const val = Number(row.AveragePurchasePrice_1);
      if (want[code] && Number.isFinite(val) && val > 0) {
        regions.push({ code, id: want[code].id, name: want[code].name, meanHomeEur: Math.round(val) });
      }
    }
    return {
      country: "NL",
      name: "Statistics Netherlands CBS StatLine (83625ENG, Existing Own Homes)",
      url: `${NL_CBS_ODATA_BASE}/TypedDataSet`,
      httpStatus: 200,
      reachable: regions.length > 0,
      latencyMs: Date.now() - started,
      latestPeriod: latestPeriod.slice(0, 4),
      regions,
      confidenceTier: "registered_sales",
    };
  } catch (err) {
    return {
      country: "NL",
      name: "Statistics Netherlands CBS StatLine (83625ENG, Existing Own Homes)",
      url: `${NL_CBS_ODATA_BASE}/TypedDataSet`,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      latestPeriod: null,
      regions: [],
      confidenceTier: "registered_sales",
      error: err?.message || "fetch_failed",
    };
  }
}

function fetchBalkanPdfReports() {
  const scriptPath = path.join(ROOT, "etl", "balkan_pdf.py");
  try {
    const raw = execFileSync(
      "uv",
      [
        "run",
        "--with",
        "pypdf",
        "python3",
        scriptPath,
        "all",
        "--gurs-url",
        GURS_ETN_REPORT_URL,
        "--rgz-url",
        RGZ_QUARTERLY_REPORT_URL,
      ],
      { encoding: "utf8", timeout: 90000 },
    );
    return JSON.parse(raw);
  } catch (err) {
    const message = err?.message || "balkan_pdf_failed";
    return {
      gursEtn: {
        country: "SI",
        name: "GURS ETN Annual Market Report (Preglednica 9)",
        url: GURS_ETN_REPORT_URL,
        reachable: false,
        httpStatus: null,
        period: null,
        regionCount: 0,
        regions: [],
        corridors: [],
        confidenceTier: "resale",
        error: message,
      },
      rgzReport: {
        country: "RS",
        name: "RGZ Quarterly Real Estate Market Report (Tabela 10 & 11)",
        url: RGZ_QUARTERLY_REPORT_URL,
        reachable: false,
        httpStatus: null,
        period: null,
        cityCount: 0,
        cities: [],
        belgradeDistrictCount: 0,
        belgradeDistricts: [],
        corridors: [],
        confidenceTier: "resale",
        error: message,
      },
    };
  }
}

export async function collect(inputUrl = BENCHMARKS_URL) {
  const [
    benchmarksResp,
    eurostatGlobalCube,
    eurostatBalkanCube,
    balkanProbes,
    globalExtraProbes,
    franceDvf,
    spainIne,
    spainMivau,
    netherlandsCbs,
    portugalIne,
    usFhfa,
    regionalHighlights,
    packBundle,
  ] = await Promise.all([
    fetchJson(inputUrl),
    fetchJson(EUROSTAT_GLOBAL_URL),
    fetchJson(EUROSTAT_BALKAN_URL),
    Promise.all(BALKAN_PORTALS.map((p) => probePortal(p))),
    Promise.all(GLOBAL_EXTRA_PORTALS.map((p) => probePortal(p))),
    fetchFranceDvfIndex(),
    fetchSpainIneHpi(),
    fetchSpainMivauAppraised(),
    fetchNetherlandsCbsOdata(),
    fetchPortugalIneValuation(),
    fetchUsFhfaHpi(),
    loadRegionalHighlights(),
    loadCountryPacks(),
  ]);
  const { gursEtn, rgzReport } = fetchBalkanPdfReports();

  const eurostatGlobal = parseEurostatCube(eurostatGlobalCube, EUROSTAT_GLOBAL_URL);
  const eurostatBalkan = parseEurostatCube(eurostatBalkanCube, EUROSTAT_BALKAN_URL);

  // 1. Backward-compatible Balkan dataset (preserves exact Gate 1 schema)
  const ukHmlrProbe = globalExtraProbes.find((p) => p.country === "GB");
  const allRegistryProbes = [...globalExtraProbes, ...balkanProbes];

  const liveFeeds = {
    franceDvf,
    ukHmlr: {
      ...ukHmlrProbe,
      sparqlEndpoint: UK_HMLR_SPARQL_ENDPOINT,
      sparqlTemplate: UK_HMLR_SPARQL_TEMPLATE,
    },
    spainIne,
    spainMivau,
    netherlandsCbs,
    portugalIne,
    usFhfa,
    gursEtn,
    rgzReport,
    regionalHighlights,
  };

  return { benchmarksResp,eurostatGlobal,eurostatBalkan,liveFeeds,balkanProbes,allRegistryProbes,packBundle };
}
