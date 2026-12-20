/**
 * W3C WebMCP drop-in bridge for Peycheff Realty Global Agent Kit.
 * Registers lean cross-border real estate tools on `navigator.modelContext`
 * or `document.modelContext` when available in WebMCP-capable browsers.
 * Zero external dependencies.
 */

export const DEFAULT_API_BASE = "https://realty.peycheff.com";

function getModelContext(globalObj = globalThis) {
  if (globalObj?.navigator?.modelContext && typeof globalObj.navigator.modelContext.registerTool === "function") {
    return globalObj.navigator.modelContext;
  }
  if (globalObj?.document?.modelContext && typeof globalObj.document.modelContext.registerTool === "function") {
    return globalObj.document.modelContext;
  }
  return null;
}

async function fetchJson(url, options = {}, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Realty API HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }
  return res.json();
}

export function createWebMcpTools({ apiBase = DEFAULT_API_BASE, fetchImpl = fetch } = {}) {
  const base = apiBase.replace(/\/$/, "");

  return [
    {
      name: "xray_property_url",
      description:
        "Audit a residential property listing URL or structured parameters against official notarized deed benchmarks, landed closing costs, and title risks.",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "Listing URL from any residential real estate portal." },
          corridorId: { type: "string", description: "Optional corridor slug (e.g. bg-sofia, gr-athens)." },
          askingEur: { type: "number", description: "Asking price in EUR." },
          areaSqm: { type: "number", description: "Net habitable floor area in m2." },
          text: { type: "string", description: "Optional listing text or neighborhood notes." },
        },
      },
      async execute(args = {}) {
        return fetchJson(`${base}/api/xray`, { method: "POST", body: JSON.stringify(args) }, fetchImpl);
      },
    },
    {
      name: "search_realty_capabilities",
      description:
        "List official deed benchmark ranges, statutory buyer closing taxes, and registry sources across supported cross-border markets.",
      inputSchema: {
        type: "object",
        properties: {
          countryCode: { type: "string", description: "Optional 2-letter ISO country code filter (e.g. BG, GR, SI, RS, MK)." },
        },
      },
      async execute(args = {}) {
        const data = await fetchJson(`${base}/api/benchmarks`, { method: "GET" }, fetchImpl);
        if (args.countryCode && Array.isArray(data?.markets)) {
          const cc = String(args.countryCode).toUpperCase();
          return { ...data, markets: data.markets.filter((m) => m.code === cc) };
        }
        return data;
      },
    },
    {
      name: "compare_realty_corridors",
      description:
        "Compare all-in buyer purchasing power, walkability, statutory closing costs, and gross yield across residential corridors.",
      inputSchema: {
        type: "object",
        properties: {
          budgetEur: { type: "number", description: "All-in buyer budget in EUR (default 150000)." },
          targetAreaSqm: { type: "number", description: "Target area in m2 (default 65)." },
          walkableOnly: { type: "boolean", description: "Filter to car-free walkable corridors." },
        },
      },
      async execute(args = {}) {
        const qs = new URLSearchParams({
          budgetEur: String(args.budgetEur ?? 150000),
          targetAreaSqm: String(args.targetAreaSqm ?? 65),
          walkableOnly: String(Boolean(args.walkableOnly)),
        });
        return fetchJson(`${base}/api/compare?${qs.toString()}`, { method: "GET" }, fetchImpl);
      },
    },
    {
      name: "mint_verified_broker_brief",
      description:
        "Mint a 168-hour expiring zero-PII broker verification brief link (/b/<token>) localized in the selling broker's language.",
      inputSchema: {
        type: "object",
        properties: {
          corridorId: { type: "string", description: "Corridor slug (e.g. bg-sofia)." },
          budgetEur: { type: "number", description: "Verified buyer budget ceiling in EUR." },
          askingEur: { type: "number", description: "Optional listing asking price in EUR." },
          areaSqm: { type: "number", description: "Optional area in m2." },
        },
        required: ["corridorId", "budgetEur"],
      },
      async execute(args = {}) {
        return fetchJson(`${base}/api/briefs`, { method: "POST", body: JSON.stringify(args) }, fetchImpl);
      },
    },
  ];
}

export function registerRealtyWebMcp(opts = {}) {
  const ctx = opts.modelContext || getModelContext(opts.globalObj || globalThis);
  if (!ctx) {
    return { registered: false, reason: "webmcp_unsupported", tools: [] };
  }
  const tools = createWebMcpTools(opts);
  const registeredNames = [];
  for (const tool of tools) {
    ctx.registerTool(tool);
    registeredNames.push(tool.name);
  }
  return { registered: true, tools: registeredNames };
}

// Auto-register when loaded in a WebMCP-enabled browser document
if (typeof globalThis !== "undefined" && getModelContext(globalThis)) {
  registerRealtyWebMcp();
}
