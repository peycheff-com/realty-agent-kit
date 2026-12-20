#!/usr/bin/env node
/**
 * Peycheff Realty Global MCP Bridge (Zero Runtime Dependencies)
 *
 * Implements:
 * - Cloudflare Code Mode: 5 compact tools (~1,000 schema tokens total)
 * - SEP-1865 MCP Apps: ui://realty/xray-card (text/html;profile=mcp-app)
 * - Live Streamable HTTP bridge to https://realty.peycheff.com/mcp (User-Agent: realty-agent-kit/1.0)
 * - Local global country packs loader (packs/*.json when present)
 * - Legacy pass-through mode (--legacy-passthrough) for balkan-realty-mcp backward compatibility
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const XRAY_CARD_URI = "ui://realty/xray-card";
const MCP_APP_MIME = "text/html;profile=mcp-app";
const DEFAULT_ENDPOINT = "https://realty.peycheff.com/mcp";
const USER_AGENT = "realty-agent-kit/1.0";
const REQUEST_TIMEOUT_MS = 30000;
const BALKAN_CODES = new Set(["BG", "GR", "SI", "RS", "MK"]);

// Lean 5-tool Cloudflare Code Mode surface (~1,000 schema tokens)
const CODE_MODE_TOOLS = [
  {
    name: "search_realty_capabilities",
    description:
      "Discover supported countries (16 packs + live upstream), 32+ portals, official deed registries, closing taxes, and legal red-flag rules.",
    inputSchema: {
      type: "object",
      properties: {
        countryCode: { type: "string", description: "Optional 2-letter ISO code (e.g. BG, GR, FR, ES, UK, AE, US)." },
        query: { type: "string", description: "Optional keyword filter (e.g. seismic, Act 16, DPE, idealista)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "execute_realty_audit",
    description:
      "Run cross-border corridor comparison (compare_corridors), official deed benchmarks (get_benchmarks), or country closing-cost breakdown (closing_cost_audit).",
    inputSchema: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: ["compare_corridors", "get_benchmarks", "closing_cost_audit"],
          description: "Audit operation to execute.",
        },
        countryCode: { type: "string", description: "Optional 2-letter ISO country code." },
        budgetEur: { type: "number", description: "Buyer all-in budget in EUR (default 150000)." },
        targetAreaSqm: { type: "number", description: "Target net area in m2 (default 65)." },
        walkableOnly: { type: "boolean", description: "Filter to car-free walkable corridors." },
      },
      required: ["operation"],
      additionalProperties: false,
    },
  },
  {
    name: "xray_property_url",
    description:
      "Audit any residential property listing URL or structured parameters against official notarized deed benchmarks, landed closing costs, and legal title traps.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Listing URL from any global residential portal." },
        text: { type: "string", description: "Optional city, district, price, area, or legal notes." },
        countryCode: { type: "string", description: "Optional 2-letter ISO country code." },
        corridorId: { type: "string", description: "Optional corridor slug (e.g. bg-sofia, gr-thessaloniki)." },
        askingEur: { type: "number", description: "Asking price in EUR." },
        areaSqm: { type: "number", description: "Net habitable area in m2." },
        titleStage: {
          type: "string",
          enum: ["clean_deed", "offplan_or_act14", "unverified_stage"],
          description: "Occupancy permit and registry status.",
        },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        resourceUri: XRAY_CARD_URI,
      },
    },
  },
  {
    name: "audit_physical_risk",
    description:
      "Assess seismic hazard (EFEHR/ESHM20 PGA), flood/coastal exposure, and building-era structural risk for a city, country, or coordinate pair.",
    inputSchema: {
      type: "object",
      properties: {
        countryCode: { type: "string", description: "2-letter ISO country code." },
        city: { type: "string", description: "City or district name." },
        lat: { type: "number", description: "Optional latitude." },
        lon: { type: "number", description: "Optional longitude." },
        buildYear: { type: "number", description: "Optional construction year for seismic/energy code era." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mint_verified_broker_brief",
    description:
      "Mint an expiring 168h zero-PII broker verification link (/b/<token>) localized for the selling broker plus a private buyer receipt (/r/<token>).",
    inputSchema: {
      type: "object",
      properties: {
        corridorId: { type: "string", description: "Corridor slug (e.g. bg-sofia, gr-thessaloniki)." },
        budgetEur: { type: "number", description: "Verified buyer budget ceiling in EUR." },
        askingEur: { type: "number", description: "Optional listing asking price in EUR." },
        areaSqm: { type: "number", description: "Optional apartment area in m2." },
        url: { type: "string", description: "Optional portal listing URL." },
        financingMode: { type: "string", enum: ["cash_ready", "mortgage_preapproved", "exploring"] },
      },
      required: ["corridorId", "budgetEur"],
      additionalProperties: false,
    },
  },
];

// Regional ESHM20 / EFEHR baseline seismic & flood reference lookup (T3 heuristic + authoritative URLs)
const PHYSICAL_RISK_BASELINES = {
  GR: { seismicBand: "High (ESHM20 Zone 3, 0.24-0.36g)", seismicLevel: "high", floodBand: "Moderate (Coastal/Flash)", floodLevel: "moderate", codeYear: 1995 },
  IT: { seismicBand: "High (ESHM20 Zone 2-3, 0.18-0.30g)", seismicLevel: "high", floodBand: "Moderate (River/Coastal)", floodLevel: "moderate", codeYear: 2008 },
  BG: { seismicBand: "Moderate-High (ESHM20, 0.15-0.27g)", seismicLevel: "moderate", floodBand: "Low-Moderate", floodLevel: "low", codeYear: 1987 },
  MK: { seismicBand: "High (Skopje/Ohrid 0.25-0.32g)", seismicLevel: "high", floodBand: "Low-Moderate", floodLevel: "low", codeYear: 1981 },
  RS: { seismicBand: "Moderate (ESHM20, 0.10-0.20g)", seismicLevel: "moderate", floodBand: "Moderate (Danube/Sava)", floodLevel: "moderate", codeYear: 1981 },
  SI: { seismicBand: "Moderate-High (Ljubljana 0.20-0.25g)", seismicLevel: "moderate", floodBand: "Moderate (Alpine/Karst)", floodLevel: "moderate", codeYear: 1998 },
  HR: { seismicBand: "High (Zagreb/Adriatic 0.22-0.30g)", seismicLevel: "high", floodBand: "Moderate (Coastal)", floodLevel: "moderate", codeYear: 1998 },
  RO: { seismicBand: "High (Vrancea 0.24-0.35g)", seismicLevel: "high", floodBand: "Moderate", floodLevel: "moderate", codeYear: 1992 },
  PT: { seismicBand: "Moderate-High (Lisbon/Algarve 0.15-0.25g)", seismicLevel: "moderate", floodBand: "Moderate (Coastal)", floodLevel: "moderate", codeYear: 1983 },
  ES: { seismicBand: "Low-Moderate (South 0.12-0.20g)", seismicLevel: "low", floodBand: "Moderate (DANA/Mediterranean)", floodLevel: "moderate", codeYear: 2002 },
  FR: { seismicBand: "Low (Zones 1-3, <0.11g)", seismicLevel: "low", floodBand: "Moderate (Georisques PPRI)", floodLevel: "moderate", codeYear: 2011 },
  DE: { seismicBand: "Low (<0.08g)", seismicLevel: "low", floodBand: "Moderate (River basins)", floodLevel: "moderate", codeYear: 2005 },
  NL: { seismicBand: "Very Low (<0.04g)", seismicLevel: "low", floodBand: "High (Sub-sea level polders)", floodLevel: "high", codeYear: 2000 },
  PL: { seismicBand: "Very Low (<0.05g)", seismicLevel: "low", floodBand: "Moderate (Vistula/Odra basins)", floodLevel: "moderate", codeYear: 2002 },
  GB: { seismicBand: "Very Low (<0.04g)", seismicLevel: "low", floodBand: "Moderate (EA Flood Zones 2/3)", floodLevel: "moderate", codeYear: 2000 },
  UK: { seismicBand: "Very Low (<0.04g)", seismicLevel: "low", floodBand: "Moderate (EA Flood Zones 2/3)", floodLevel: "moderate", codeYear: 2000 },
  AE: { seismicBand: "Low-Moderate (UBC Zone 2A)", seismicLevel: "low", floodBand: "Low-Moderate (Stormwater)", floodLevel: "low", codeYear: 2013 },
  US: { seismicBand: "Region-dependent (Check USGS)", seismicLevel: "moderate", floodBand: "Region-dependent (Check FEMA)", floodLevel: "moderate", codeYear: 2000 },
};

function parseArgs(argv) {
  let endpoint = process.env.REALTY_MCP_URL || process.env.BALKAN_REALTY_MCP_URL || DEFAULT_ENDPOINT;
  let legacyPassthrough = process.env.REALTY_MCP_LEGACY_COMPAT === "1";
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === "--url" || arg === "-u") && argv[i + 1]) {
      endpoint = argv[i + 1];
      i += 1;
    } else if (arg === "--legacy-passthrough") {
      legacyPassthrough = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stderr.write(
        "Usage: realty-mcp [--url https://realty.peycheff.com/mcp] [--legacy-passthrough]\n" +
          "Zero-dependency Cloudflare Code Mode + SEP-1865 MCP Apps stdio bridge for Peycheff Realty.\n",
      );
      process.exit(0);
    }
  }
  return { endpoint: validateEndpoint(endpoint), legacyPassthrough };
}

function validateEndpoint(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid MCP endpoint URL: ${raw}`);
  }
  const isLoopback =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new Error(`MCP endpoint must use https:// (or http://localhost for local dev): ${raw}`);
  }
  return parsed.toString();
}

function loadCountryPacks() {
  const packsDir = process.env.REALTY_PACKS_DIR || path.join(REPO_ROOT, "packs");
  const packs = [];
  if (!fs.existsSync(packsDir)) return packs;
  let entries;
  try {
    entries = fs.readdirSync(packsDir, { withFileTypes: true });
  } catch {
    return packs;
  }
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith(".json") || ent.name === "index.json") continue;
    try {
      const raw = fs.readFileSync(path.join(packsDir, ent.name), "utf8");
      const parsed = JSON.parse(raw);
      const code = String(parsed.iso2 || parsed.countryCode || parsed.code || ent.name.replace(/\.json$/i, "")).toUpperCase();
      packs.push({ ...parsed, code, _file: ent.name });
    } catch {
      // Skip unreadable/malformed pack file gracefully
    }
  }
  return packs.sort((a, b) => a.code.localeCompare(b.code));
}

function readXrayCardHtml() {
  const candidates = [
    path.join(REPO_ROOT, "mcp-app/xray-card.html"),
    path.resolve(__dirname, "../mcp-app/xray-card.html"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, "utf8");
    }
  }
  return "<!doctype html><html><body><p>Peycheff Realty X-Ray Card unavailable.</p></body></html>";
}

function writeJsonLine(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function makeJsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function makeJsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error: err };
}

async function parseSseEvents(response) {
  const events = [];
  if (!response.body) return events;
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines = [];

  const flush = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join("\n").trim();
    dataLines = [];
    if (!payload || payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) events.push(...parsed);
      else events.push(parsed);
    } catch {
      // ignore non-JSON SSE line
    }
  };

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line === "") flush();
      else if (line.startsWith("data:")) {
        const val = line.slice(5);
        dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
      }
    }
  }
  buffer += decoder.decode();
  if (buffer.startsWith("data:")) {
    const val = buffer.slice(5).replace(/\r$/, "");
    dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
  }
  flush();
  return events;
}

function computePhysicalRisk(args = {}) {
  const cc = String(args.countryCode || "BG").toUpperCase();
  const base = PHYSICAL_RISK_BASELINES[cc] || {
    seismicBand: "Verify local seismic map (EFEHR / USGS)",
    seismicLevel: "moderate",
    floodBand: "Verify local flood zone (EEA / FEMA)",
    floodLevel: "moderate",
    codeYear: 2000,
  };
  const buildYear = Number(args.buildYear);
  const eraFlags = [];
  if (Number.isFinite(buildYear) && buildYear > 1800) {
    if (buildYear < base.codeYear) {
      eraFlags.push(
        `Built in ${buildYear} (predates modern ${cc} seismic/structural code era ${base.codeYear}+): require structural engineer & retrofit check.`,
      );
    } else {
      eraFlags.push(`Built in ${buildYear} (post-${base.codeYear} code era): verify as-built conformity certificate.`);
    }
  }
  return {
    truthTier: "T3_AI_ESTIMATE",
    countryCode: cc,
    city: args.city || null,
    coordinates: Number.isFinite(args.lat) && Number.isFinite(args.lon) ? { lat: args.lat, lon: args.lon } : null,
    seismicBand: base.seismicBand,
    seismicLevel: base.seismicLevel,
    floodBand: base.floodBand,
    floodLevel: base.floodLevel,
    modernCodeCutoffYear: base.codeYear,
    eraFlags,
    verificationSources: [
      { name: "EFEHR / ESHM20 European Seismic Hazard", url: "https://hazard.efehr.org/" },
      { name: "EEA European Flood Hazard Map", url: "https://www.eea.europa.eu/" },
    ],
  };
}

function inferCountryFromArgs(args = {}, packs = []) {
  if (args.countryCode) return String(args.countryCode).toUpperCase();
  if (typeof args.corridorId === "string" && /^[a-z]{2}-/i.test(args.corridorId)) {
    return args.corridorId.slice(0, 2).toUpperCase();
  }
  if (typeof args.url === "string") {
    try {
      const host = new URL(args.url).hostname.toLowerCase();
      for (const p of packs) {
        const portals = Array.isArray(p.portals) ? p.portals : [];
        if (portals.some((d) => {
          const dom = typeof d === "string" ? d : d?.domain || "";
          return dom && (host === dom || host.endsWith(`.${dom}`));
        })) {
          return p.code;
        }
      }
      if (host.endsWith(".bg")) return "BG";
      if (host.endsWith(".gr")) return "GR";
      if (host.endsWith(".si") || host.includes("nepremicnine.net")) return "SI";
      if (host.endsWith(".rs") || host.includes("halooglasi.com")) return "RS";
      if (host.endsWith(".mk")) return "MK";
      if (host.endsWith(".fr") || host.includes("seloger.com") || host.includes("bienici.com")) return "FR";
      if (host.endsWith(".es") || host.includes("fotocasa.es")) return "ES";
      if (host.endsWith(".pt")) return "PT";
      if (host.endsWith(".it")) return "IT";
      if (host.endsWith(".de")) return "DE";
      if (host.endsWith(".uk") || host.includes("rightmove") || host.includes("zoopla")) return "GB";
      if (host.endsWith(".ae") || host.includes("bayut.com")) return "AE";
      if (host.includes("zillow.com") || host.includes("redfin.com") || host.includes("realtor.com")) return "US";
    } catch {
      // ignore invalid URL
    }
  }
  return null;
}

function extractUpstreamJson(mcpResponse) {
  const content = mcpResponse?.result?.content;
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    if (item?.type === "text" && typeof item.text === "string") {
      try {
        return JSON.parse(item.text);
      } catch {
        // not JSON text
      }
    }
  }
  return null;
}

async function main() {
  const { endpoint, legacyPassthrough } = parseArgs(process.argv);
  let sessionId = null;
  let protocolVersion = "2025-03-26";

  async function callUpstream(msg) {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": USER_AGENT,
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const newSessionId = response.headers.get("mcp-session-id");
    if (newSessionId) sessionId = newSessionId;

    if (response.status === 202 || response.status === 204) {
      await response.body?.cancel?.().catch(() => {});
      return null;
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      try {
        const parsedErr = JSON.parse(errText);
        if (parsedErr && parsedErr.jsonrpc === "2.0") return parsedErr;
      } catch {
        // fall through
      }
      return makeJsonRpcError(msg?.id, -32000, `Upstream MCP HTTP ${response.status}`, errText.slice(0, 300));
    }

    if (contentType.includes("text/event-stream")) {
      const events = await parseSseEvents(response);
      return events.length === 1 ? events[0] : events;
    }

    const text = (await response.text()).trim();
    if (!text) return null;
    const parsed = JSON.parse(text);
    if (parsed?.result?.protocolVersion) {
      protocolVersion = parsed.result.protocolVersion;
    }
    return parsed;
  }

  async function handleCodeModeCall(id, name, args = {}) {
    const packs = loadCountryPacks();

    if (name === "search_realty_capabilities") {
      const cc = args.countryCode ? String(args.countryCode).toUpperCase() : null;
      const q = args.query ? String(args.query).toLowerCase() : null;
      let filtered = packs;
      if (cc) filtered = filtered.filter((p) => p.code === cc);
      if (q) filtered = filtered.filter((p) => JSON.stringify(p).toLowerCase().includes(q));

      const summary = {
        truthTier: "T1_OFFICIAL_DEED",
        endpoint,
        codeModeTools: CODE_MODE_TOOLS.map((t) => t.name),
        mcpAppResource: XRAY_CARD_URI,
        liveUpstreamMarkets: ["BG", "GR", "SI", "RS", "MK"],
        localPacksCount: packs.length,
        matchedPacks: filtered.map((p) => ({
          code: p.code,
          name: p.name || p.countryName || p.code,
          currency: p.currency || "EUR",
          portalsCount: Array.isArray(p.portals) ? p.portals.length : 0,
          deedRegistry: p.officialDeedSources || p.deedRegistry || p.registry || null,
          closingCosts: p.closingCosts || p.taxes || null,
          mandatoryTitleChecks: p.mandatoryTitleChecks || p.legalTraps || [],
        })),
      };
      return makeJsonRpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
        structuredContent: summary,
      });
    }

    if (name === "audit_physical_risk") {
      const risk = computePhysicalRisk(args);
      return makeJsonRpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(risk, null, 2) }],
        structuredContent: risk,
      });
    }

    if (name === "execute_realty_audit") {
      const op = args.operation;
      if (op === "compare_corridors") {
        const upArgs = {
          budgetEur: args.budgetEur ?? 150000,
          targetAreaSqm: args.targetAreaSqm ?? 65,
          ...(args.walkableOnly !== undefined ? { walkableOnly: Boolean(args.walkableOnly) } : {}),
          ...(args.countryCode && BALKAN_CODES.has(String(args.countryCode).toUpperCase())
            ? { countries: [String(args.countryCode).toUpperCase()] }
            : {}),
        };
        const up = await callUpstream({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: "compare_balkan_corridors", arguments: upArgs },
        });
        return up?.jsonrpc === "2.0" ? up : makeJsonRpcResult(id, { content: [{ type: "text", text: JSON.stringify(up) }] });
      }

      if (op === "get_benchmarks") {
        const cc = args.countryCode ? String(args.countryCode).toUpperCase() : null;
        if (cc && !BALKAN_CODES.has(cc)) {
          const pack = packs.find((p) => p.code === cc);
          const payload = pack
            ? { truthTier: "T1_OFFICIAL_DEED", source: "local_country_pack", pack }
            : { truthTier: "T3_AI_ESTIMATE", note: `Country pack ${cc} not loaded locally; query live Balkan markets BG/GR/SI/RS/MK or add packs/${cc.toLowerCase()}.json.` };
          return makeJsonRpcResult(id, {
            content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
            structuredContent: payload,
          });
        }
        const up = await callUpstream({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: {
            name: "get_notary_benchmarks",
            arguments: cc ? { countryCode: cc } : {},
          },
        });
        return up?.jsonrpc === "2.0" ? up : makeJsonRpcResult(id, { content: [{ type: "text", text: JSON.stringify(up) }] });
      }

      // closing_cost_audit
      const cc = String(args.countryCode || "BG").toUpperCase();
      const budget = Number(args.budgetEur ?? 150000);
      const pack = packs.find((p) => p.code === cc);
      if (pack && (pack.closingCosts || pack.taxes)) {
        const payload = {
          truthTier: "T1_OFFICIAL_DEED",
          countryCode: cc,
          budgetEur: budget,
          closingCosts: pack.closingCosts || pack.taxes,
          legalTraps: pack.legalTraps || pack.redFlags || [],
        };
        return makeJsonRpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        });
      }
      // Fallback to live upstream benchmarks
      const up = await callUpstream({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "get_notary_benchmarks",
          arguments: BALKAN_CODES.has(cc) ? { countryCode: cc } : {},
        },
      });
      return up?.jsonrpc === "2.0" ? up : makeJsonRpcResult(id, { content: [{ type: "text", text: JSON.stringify(up) }] });
    }

    if (name === "xray_property_url") {
      const inferredCc = inferCountryFromArgs(args, packs);
      const pack = inferredCc ? packs.find((p) => p.code === inferredCc) : null;
      const risk = computePhysicalRisk({ countryCode: inferredCc || "BG" });

      // Non-Balkan local pack path
      if (inferredCc && !BALKAN_CODES.has(inferredCc) && pack) {
        const askingEur = Number(args.askingEur || 0);
        const areaSqm = Number(args.areaSqm || 0);
        const askingPerSqm = askingEur > 0 && areaSqm > 0 ? Math.round(askingEur / areaSqm) : null;
        const structured = {
          truthTier: "T2_VERIFIED_LISTING",
          countryCode: inferredCc,
          corridorName: pack.name || inferredCc,
          askingEur,
          areaSqm,
          askingPerSqm,
          packSummary: {
            deedRegistry: pack.officialDeedSources || pack.deedRegistry || pack.registry || null,
            closingCosts: pack.closingCosts || pack.taxes || null,
            legalTraps: pack.mandatoryTitleChecks || pack.legalTraps || pack.redFlags || [],
          },
          physicalRisk: risk,
          physicalRiskChips: [
            { label: `Seismic: ${risk.seismicBand}`, level: risk.seismicLevel },
            { label: `Flood: ${risk.floodBand}`, level: risk.floodLevel },
          ],
        };
        return makeJsonRpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
          _meta: { ui: { resourceUri: XRAY_CARD_URI } },
        });
      }

      // Live upstream Balkan X-Ray + MCP App card enrichment
      const upArgs = {};
      for (const k of ["url", "text", "corridorId", "askingEur", "areaSqm", "titleStage"]) {
        if (args[k] !== undefined) upArgs[k] = args[k];
      }
      const up = await callUpstream({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "xray_balkan_listing", arguments: upArgs },
      });
      if (up?.error) return up;

      const parsedUp = extractUpstreamJson(up);
      const structured = {
        truthTier: "T1_OFFICIAL_DEED",
        ...(parsedUp && typeof parsedUp === "object" ? parsedUp : { raw: up?.result }),
        physicalRisk: risk,
        physicalRiskChips: [
          { label: `Seismic: ${risk.seismicBand}`, level: risk.seismicLevel },
          { label: `Flood: ${risk.floodBand}`, level: risk.floodLevel },
        ],
      };
      return makeJsonRpcResult(id, {
        content: up?.result?.content || [{ type: "text", text: JSON.stringify(structured, null, 2) }],
        structuredContent: structured,
        _meta: { ui: { resourceUri: XRAY_CARD_URI } },
      });
    }

    if (name === "mint_verified_broker_brief") {
      const up = await callUpstream({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "create_broker_verification_brief", arguments: args },
      });
      return up?.jsonrpc === "2.0" ? up : makeJsonRpcResult(id, { content: [{ type: "text", text: JSON.stringify(up) }] });
    }

    // Transparent fallback for legacy upstream tool names (e.g. xray_balkan_listing)
    const up = await callUpstream({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return up?.jsonrpc === "2.0" ? up : makeJsonRpcError(id, -32601, `Unknown tool: ${name}`);
  }

  async function handleMessage(msg) {
    const isNotification =
      msg && typeof msg === "object" && !Array.isArray(msg) && msg.id === undefined;

    if (msg?.method === "initialize" && typeof msg?.params?.protocolVersion === "string") {
      protocolVersion = msg.params.protocolVersion;
    }

    if (legacyPassthrough) {
      try {
        const res = await callUpstream(msg);
        if (!isNotification && res) {
          if (Array.isArray(res)) {
            for (const item of res) writeJsonLine(item);
          } else {
            writeJsonLine(res);
          }
        }
      } catch (err) {
        if (!isNotification) {
          writeJsonLine(makeJsonRpcError(msg?.id, -32000, `Upstream MCP fetch failed: ${err?.message ?? err}`));
        }
      }
      return;
    }

    // Code Mode + SEP-1865 MCP Apps mode
    if (isNotification) {
      if (msg.method === "notifications/initialized") {
        // Fire-and-forget upstream init notification; emit no stdout response
        await callUpstream(msg).catch(() => {});
      }
      return;
    }

    try {
      switch (msg.method) {
        case "initialize": {
          // Warm upstream session silently while returning Code Mode + MCP Apps capabilities
          await callUpstream(msg).catch(() => {});
          writeJsonLine(
            makeJsonRpcResult(msg.id, {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
              },
              serverInfo: {
                name: "realty-agent-kit",
                title: "Peycheff Realty Global MCP",
                version: "2.0.0",
              },
              instructions:
                "Cloudflare Code Mode 5-tool surface (~1,000 schema tokens) with SEP-1865 MCP Apps (ui://realty/xray-card). Use xray_property_url for listing audits, search_realty_capabilities for country packs/portals, execute_realty_audit for comparisons/benchmarks, audit_physical_risk for EFEHR seismic/flood checks, and mint_verified_broker_brief for 168h zero-PII broker links.",
            }),
          );
          return;
        }
        case "ping": {
          writeJsonLine(makeJsonRpcResult(msg.id, {}));
          return;
        }
        case "tools/list": {
          writeJsonLine(makeJsonRpcResult(msg.id, { tools: CODE_MODE_TOOLS }));
          return;
        }
        case "resources/list": {
          writeJsonLine(
            makeJsonRpcResult(msg.id, {
              resources: [
                {
                  uri: XRAY_CARD_URI,
                  name: "Peycheff Realty X-Ray Card",
                  description:
                    "Self-contained CSP-safe interactive SVG deed-range gauge, 3-tier truth badge, and physical risk chips.",
                  mimeType: MCP_APP_MIME,
                },
              ],
            }),
          );
          return;
        }
        case "resources/read": {
          const uri = msg.params?.uri;
          if (uri !== XRAY_CARD_URI) {
            writeJsonLine(makeJsonRpcError(msg.id, -32002, `Resource not found: ${uri}`));
            return;
          }
          const html = readXrayCardHtml();
          writeJsonLine(
            makeJsonRpcResult(msg.id, {
              contents: [
                {
                  uri: XRAY_CARD_URI,
                  mimeType: MCP_APP_MIME,
                  text: html,
                },
              ],
            }),
          );
          return;
        }
        case "tools/call": {
          const toolName = msg.params?.name;
          const toolArgs = msg.params?.arguments ?? {};
          const res = await handleCodeModeCall(msg.id, toolName, toolArgs);
          writeJsonLine(res);
          return;
        }
        default: {
          const res = await callUpstream(msg);
          if (res) writeJsonLine(res);
          else writeJsonLine(makeJsonRpcError(msg.id, -32601, `Method not found: ${msg.method}`));
        }
      }
    } catch (err) {
      writeJsonLine(makeJsonRpcError(msg?.id, -32000, `MCP bridge error: ${err?.message ?? err}`));
    }
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let chain = Promise.resolve();
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        writeJsonLine(makeJsonRpcError(null, -32700, `Parse error: ${err?.message ?? err}`));
        return;
      }
      await handleMessage(msg);
    });
  });

  await new Promise((resolve) => rl.on("close", resolve));
  await chain;
}

main().catch((err) => {
  process.stderr.write(`[realty-mcp] fatal: ${err?.message ?? err}\n`);
  process.exit(1);
});
