// Offline x402 v2 response fixtures for private hosts. The public service
// has no paid routes or facilitator. No funds move through this module.
export const X402_VERSION = 2;
export const BASE_MAINNET_NETWORK = "eip155:8453";
export const BASE_USDC_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const DEFAULT_FACILITATOR_URL = null;
export const DEFAULT_PAY_TO = null;
export const DEEP_COMPUTE_PRICING = Object.freeze({});
export const FREE_TIER_ROUTES = Object.freeze([
  "/api/benchmarks", "/api/xray", "/api/compare", "/api/briefs",
  "/api/offers", "/api/watch", "/api/reply", "/mcp", "/api/mcp", "/a2a",
]);

export function isFreeTierRoute(pathname = "") {
  const clean = String(pathname).split("?")[0].replace(/\/+$/, "");
  return FREE_TIER_ROUTES.includes(clean);
}

export function buildPaymentRequirement({ resource, description = "Private host fixture", amount,
  maxAmountRequired, payTo, network = BASE_MAINNET_NETWORK, asset = BASE_USDC_ASSET,
  maxTimeoutSeconds = 120, mimeType = "application/json" } = {}) {
  const url = new URL(typeof resource === "string" ? resource : resource?.url);
  if (url.protocol !== "https:" || url.username || url.password ||
    url.hostname === "realty.peycheff.com") throw new Error("Provide your own HTTPS resource.");
  if (!/^0x[\da-f]{40}$/i.test(payTo) || /^0x0+(dead)?$/i.test(payTo))
    throw new Error("An explicit recipient is required.");
  const units = String(amount ?? maxAmountRequired);
  if (!/^[1-9]\d{0,70}$/.test(units) || !Number.isSafeInteger(maxTimeoutSeconds) || maxTimeoutSeconds < 1)
    throw new Error("Expected an atomic amount and a positive timeout.");
  return {
    scheme: "exact", network, asset, payTo, amount: units, maxTimeoutSeconds,
    resource: { url: url.href, description, mimeType },
    extra: { name: "USD Coin", version: "2" },
  };
}

export function buildPaymentRequiredResponse(input) {
  const { resource, ...requirement } = buildPaymentRequirement(input);
  const body = { x402Version: X402_VERSION, error: "Payment Required", resource, accepts: [requirement] };
  return {
    status: 402,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(body)).toString("base64"),
    },
    body,
  };
}

// A header, well-formed signature or local callback can never attest to
// settlement. Keep the compatibility entry point closed until the host
// integrates a real provider, a settlement ledger and replay protection.
export async function validateX402Payment(requestOrHeaders) {
  const headers = requestOrHeaders?.headers ?? requestOrHeaders;
  const header = headers?.get?.("PAYMENT-SIGNATURE") || headers?.["payment-signature"] || headers?.["PAYMENT-SIGNATURE"];
  return { valid: false, reason: header ? "settlement_unavailable" : "missing_payment_header" };
}

export function bazaarManifest({ baseUrl = "https://realty.peycheff.com" } = {}) {
  const origin = new URL(baseUrl).origin;
  return { x402Version: X402_VERSION, provider: { name: "Peycheff Realty", url: origin },
    freeOpenResources: FREE_TIER_ROUTES.map(route => ({ resource: origin + route, priceUsd: "0.00", auth: "none" })),
    paidResources: [] };
}
