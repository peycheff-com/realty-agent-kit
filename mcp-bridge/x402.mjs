/**
 * Coinbase x402 HTTP 402 Payment Required middleware & Bazaar resource descriptor
 * for Peycheff Realty Global MCP & REST endpoints.
 *
 * Policy:
 * - Open deed lookups, standard listing X-Ray, corridor comparisons, and 168h broker briefs
 *   remain permanently FREE with zero API keys.
 * - Deep compute endpoints (multi-document title OCR, portfolio batch audits, satellite/DEM
 *   physical hazard runs) are gated via x402 USDC on Base (eip155:8453).
 *
 * Zero runtime npm dependencies.
 */

export const X402_VERSION = 2;
export const BASE_MAINNET_NETWORK = "eip155:8453";
export const BASE_USDC_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const DEFAULT_FACILITATOR_URL = "https://x402.org/facilitator";
export const DEFAULT_PAY_TO = "0x000000000000000000000000000000000000dEaD";

const ETH_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

export const FREE_TIER_ROUTES = Object.freeze([
  "/api/benchmarks",
  "/api/xray",
  "/api/compare",
  "/api/briefs",
  "/mcp",
]);

export const DEEP_COMPUTE_PRICING = Object.freeze({
  "/api/deep-title-ocr": {
    description: "Multi-document legal title OCR & discrepancy audit (Act 16, HTK, Nota Simple, DPE, ZK, Grundbuch).",
    maxAmountRequired: "250000", // $0.25 USDC (6 decimals)
    displayPriceUsd: "0.25",
    maxTimeoutSeconds: 120,
  },
  "/api/portfolio-batch-audit": {
    description: "Batch X-Ray + 3-stage deduplication + physical risk scoring across up to 50 listings.",
    maxAmountRequired: "500000", // $0.50 USDC
    displayPriceUsd: "0.50",
    maxTimeoutSeconds: 180,
  },
  "/api/satellite-hazard-audit": {
    description: "High-resolution EFEHR seismic + flood + coastal elevation hazard report for exact parcel coordinates.",
    maxAmountRequired: "150000", // $0.15 USDC
    displayPriceUsd: "0.15",
    maxTimeoutSeconds: 90,
  },
});

export function isFreeTierRoute(pathname = "") {
  const clean = String(pathname).split("?")[0].replace(/\/+$/, "") || "/";
  return FREE_TIER_ROUTES.some((route) => clean === route || clean.startsWith(`${route}/`));
}

export function buildPaymentRequirement({
  resource,
  description = "Peycheff Realty deep compute audit",
  maxAmountRequired = "250000",
  payTo = process.env.X402_PAY_TO || DEFAULT_PAY_TO,
  network = BASE_MAINNET_NETWORK,
  asset = BASE_USDC_ASSET,
  maxTimeoutSeconds = 120,
  mimeType = "application/json",
} = {}) {
  if (!resource || typeof resource !== "string") {
    throw new Error("x402 requirement requires a resource URL or path");
  }
  if (!ETH_ADDRESS_RE.test(payTo)) {
    throw new Error(`Invalid x402 payTo EVM address: ${payTo}`);
  }
  const atomic = BigInt(maxAmountRequired);
  if (atomic <= 0n) {
    throw new Error("maxAmountRequired must be a positive atomic USDC integer");
  }

  return {
    scheme: "exact",
    network,
    asset,
    payTo,
    maxAmountRequired: atomic.toString(),
    resource,
    description,
    mimeType,
    maxTimeoutSeconds,
    extra: {
      name: "USD Coin",
      version: "2",
      decimals: 6,
    },
  };
}

export function buildPaymentRequiredResponse(requirementInput) {
  const requirement =
    requirementInput && requirementInput.scheme === "exact"
      ? requirementInput
      : buildPaymentRequirement(requirementInput);

  const payload = {
    x402Version: X402_VERSION,
    error: "Payment Required",
    accepts: [requirement],
    freeTierNote:
      "Open deed lookups (/api/benchmarks, /api/xray, /api/compare, /api/briefs, /mcp) remain free with zero API keys.",
  };

  const encodedHeader = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");

  return {
    status: 402,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "PAYMENT-REQUIRED": encodedHeader,
      "X-PAYMENT-REQUIRED": encodedHeader,
    },
    body: payload,
  };
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") {
    return headers.get(name) ?? headers.get(name.toLowerCase()) ?? null;
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return null;
}

function decodePaymentHeader(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Try raw JSON first, then base64-encoded JSON
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8");
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

/**
 * Validates an incoming x402 PAYMENT-SIGNATURE / X-PAYMENT header against a requirement.
 * Supports optional async `verifyFn(paymentPayload, requirement)` for live facilitator settlement.
 */
export async function validateX402Payment(requestOrHeaders, requirementInput, options = {}) {
  const requirement =
    requirementInput && requirementInput.scheme === "exact"
      ? requirementInput
      : buildPaymentRequirement(requirementInput);

  const headers = requestOrHeaders?.headers ?? requestOrHeaders;
  const rawHeader =
    readHeader(headers, "PAYMENT-SIGNATURE") ??
    readHeader(headers, "X-PAYMENT") ??
    null;

  if (!rawHeader) {
    return {
      valid: false,
      reason: "missing_payment_header",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  const parsed = decodePaymentHeader(rawHeader);
  if (!parsed || typeof parsed !== "object") {
    return {
      valid: false,
      reason: "malformed_payment_payload",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  const version = Number(parsed.x402Version ?? 0);
  if (version !== 1 && version !== 2) {
    return {
      valid: false,
      reason: "unsupported_x402_version",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  if (parsed.scheme !== requirement.scheme) {
    return {
      valid: false,
      reason: `scheme_mismatch:${parsed.scheme ?? "none"}`,
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  if (parsed.network !== requirement.network) {
    return {
      valid: false,
      reason: `network_mismatch:${parsed.network ?? "none"}`,
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  const auth = parsed.payload?.authorization ?? parsed.authorization ?? {};
  const signature = parsed.payload?.signature ?? parsed.signature ?? "";
  if (typeof signature !== "string" || !/^0x[a-fA-F0-9]{130}$/.test(signature)) {
    return {
      valid: false,
      reason: "invalid_eip3009_signature_format",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  const toAddr = String(auth.to ?? "").toLowerCase();
  if (toAddr !== requirement.payTo.toLowerCase()) {
    return {
      valid: false,
      reason: "recipient_mismatch",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  const fromAddr = String(auth.from ?? "");
  if (!ETH_ADDRESS_RE.test(fromAddr)) {
    return {
      valid: false,
      reason: "invalid_payer_address",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  let amount;
  try {
    amount = BigInt(auth.value ?? "0");
  } catch {
    return {
      valid: false,
      reason: "invalid_amount",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  if (amount < BigInt(requirement.maxAmountRequired)) {
    return {
      valid: false,
      reason: "insufficient_amount",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const validBefore = Number(auth.validBefore ?? 0);
  if (!Number.isFinite(validBefore) || validBefore <= nowSec) {
    return {
      valid: false,
      reason: "authorization_expired",
      response: buildPaymentRequiredResponse(requirement),
    };
  }

  if (typeof options.verifyFn === "function") {
    const settlement = await options.verifyFn(parsed, requirement);
    if (!settlement?.valid) {
      return {
        valid: false,
        reason: settlement?.reason ?? "facilitator_rejected",
        response: buildPaymentRequiredResponse(requirement),
      };
    }
    return {
      valid: true,
      payer: fromAddr,
      amountAtomic: amount.toString(),
      network: requirement.network,
      asset: requirement.asset,
      settlement,
    };
  }

  return {
    valid: true,
    payer: fromAddr,
    amountAtomic: amount.toString(),
    network: requirement.network,
    asset: requirement.asset,
    verifiedLocally: true,
  };
}

/**
 * Generates an x402 Bazaar discovery descriptor for Peycheff Realty endpoints.
 */
export function bazaarManifest({
  baseUrl = "https://realty.peycheff.com",
  payTo = process.env.X402_PAY_TO || DEFAULT_PAY_TO,
  facilitatorUrl = DEFAULT_FACILITATOR_URL,
} = {}) {
  const origin = baseUrl.replace(/\/$/, "");
  const resources = Object.entries(DEEP_COMPUTE_PRICING).map(([route, spec]) => ({
    resource: `${origin}${route}`,
    type: "http",
    x402Version: X402_VERSION,
    accepts: [
      buildPaymentRequirement({
        resource: `${origin}${route}`,
        description: spec.description,
        maxAmountRequired: spec.maxAmountRequired,
        maxTimeoutSeconds: spec.maxTimeoutSeconds,
        payTo,
      }),
    ],
    metadata: {
      category: "real-estate-due-diligence",
      displayPriceUsd: spec.displayPriceUsd,
      assetSymbol: "USDC",
      chain: "base",
    },
  }));

  return {
    schema: "x402-bazaar/v1",
    x402Version: X402_VERSION,
    provider: {
      name: "Peycheff Realty Global Agent Kit",
      url: origin,
      repository: "https://github.com/peycheff-com/realty-agent-kit",
      facilitatorUrl,
    },
    freeOpenResources: FREE_TIER_ROUTES.map((route) => ({
      resource: `${origin}${route}`,
      priceUsd: "0.00",
      auth: "none",
    })),
    paidResources: resources,
  };
}
