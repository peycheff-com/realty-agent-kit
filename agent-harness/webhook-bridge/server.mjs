import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_XRAY_URL = "https://realty.peycheff.com/api/xray";
const DEFAULT_USER_AGENT = "balkan-realty-agent-kit/1.0";
const DEFAULT_TIMEOUT_MS = 15_000;

const PORTAL_COUNTRY_MAP = new Map([
  ["imot.bg", "BG"],
  ["alo.bg", "BG"],
  ["homes.bg", "BG"],
  ["spitogatos.gr", "GR"],
  ["xe.gr", "GR"],
  ["nepremicnine.net", "SI"],
  ["4zida.rs", "RS"],
  ["halooglasi.com", "RS"],
  ["pazar3.mk", "MK"],
  ["reklama5.mk", "MK"],
]);

/**
 * Infer Balkan ISO-2 country code from a listing URL hostname.
 * @param {string} rawUrl
 * @returns {"BG"|"GR"|"SI"|"RS"|"MK"|null}
 */
export function inferCountryFromUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  for (const [domain, code] of PORTAL_COUNTRY_MAP.entries()) {
    if (host === domain || host.endsWith(`.${domain}`)) return code;
  }
  if (host.endsWith(".bg")) return "BG";
  if (host.endsWith(".gr")) return "GR";
  if (host.endsWith(".si")) return "SI";
  if (host.endsWith(".rs")) return "RS";
  if (host.endsWith(".mk")) return "MK";
  return null;
}

/**
 * Validate that an incoming URL uses http: or https: and is not a malformed/non-web scheme.
 * @param {string} rawUrl
 * @returns {string|null}
 */
export function sanitizeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Extract asking price (EUR) and area (m2) from free-form snapshot or diff text.
 * @param {string} text
 * @returns {{ price_eur: number|null, area_sqm: number|null }}
 */
export function extractListingMetrics(text) {
  if (typeof text !== "string" || !text) {
    return { price_eur: null, area_sqm: null };
  }

  let priceEur = null;
  const pricePatterns = [
    /(?:€|EUR)\s*([0-9]{2,3}(?:[ .,\u00A0][0-9]{3})+|[0-9]{4,7})/i,
    /([0-9]{2,3}(?:[ .,\u00A0][0-9]{3})+|[0-9]{4,7})\s*(?:€|EUR|евро|евра)/i,
  ];
  for (const rx of pricePatterns) {
    const m = text.match(rx);
    if (m) {
      const normalized = Number(m[1].replace(/[ .,\u00A0]/g, ""));
      if (Number.isFinite(normalized) && normalized >= 5_000 && normalized <= 25_000_000) {
        priceEur = normalized;
        break;
      }
    }
  }

  let areaSqm = null;
  const areaMatch = text.match(/(\d{2,4}(?:[.,]\d{1,2})?)\s*(?:m2|m²|sqm|кв\.?\s*м|τ\.μ\.?)/i);
  if (areaMatch) {
    const parsed = Number(areaMatch[1].replace(",", "."));
    if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 2_500) {
      areaSqm = Math.round(parsed * 10) / 10;
    }
  }

  return { price_eur: priceEur, area_sqm: areaSqm };
}

/**
 * Parse a changedetection.io webhook payload into a clean X-Ray request body.
 * @param {Record<string, unknown>} payload
 */
export function parseChangedetectionPayload(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Webhook payload must be a JSON object");
  }

  const rawUrl =
    (typeof payload.watch_url === "string" && payload.watch_url) ||
    (typeof payload.url === "string" && payload.url) ||
    "";
  const url = sanitizeHttpUrl(rawUrl);
  if (!url) {
    throw new Error("Missing or invalid HTTP(S) watch_url");
  }

  const title = typeof payload.watch_title === "string" ? payload.watch_title.trim() : "";
  const diffAdded = typeof payload.diff_added === "string" ? payload.diff_added : "";
  const diff = typeof payload.diff === "string" ? payload.diff : "";
  const snapshot =
    typeof payload.current_snapshot === "string" ? payload.current_snapshot : "";

  const combinedText = [diffAdded, title, diff, snapshot].filter(Boolean).join("\n");
  const inferred = extractListingMetrics(combinedText);

  const explicitPrice = Number(payload.price_eur);
  const explicitArea = Number(payload.area_sqm);

  const price_eur =
    Number.isFinite(explicitPrice) && explicitPrice > 0 ? explicitPrice : inferred.price_eur;
  const area_sqm =
    Number.isFinite(explicitArea) && explicitArea > 0 ? explicitArea : inferred.area_sqm;

  const country =
    (typeof payload.country === "string" && payload.country.trim().toUpperCase()) ||
    inferCountryFromUrl(url);

  const city = typeof payload.city === "string" ? payload.city.trim() : undefined;
  const district = typeof payload.district === "string" ? payload.district.trim() : undefined;

  const noteParts = [
    "changedetection.io price-drop trigger",
    title ? `title: ${title.slice(0, 140)}` : null,
    diffAdded ? `diff_added: ${diffAdded.replace(/\s+/g, " ").trim().slice(0, 240)}` : null,
  ].filter(Boolean);

  const xrayBody = {
    url,
    ...(country ? { country } : {}),
    ...(city ? { city } : {}),
    ...(district ? { district } : {}),
    ...(price_eur !== null ? { price_eur } : {}),
    ...(area_sqm !== null ? { area_sqm } : {}),
    notes:
      typeof payload.notes === "string" && payload.notes.trim()
        ? payload.notes.trim().slice(0, 500)
        : noteParts.join(" | ").slice(0, 500),
  };

  return {
    watchUuid: typeof payload.watch_uuid === "string" ? payload.watch_uuid : null,
    watchTitle: title || url,
    xrayBody,
  };
}

/**
 * Constant-time verification of optional WEBHOOK_SHARED_SECRET.
 * Accepts either `x-webhook-secret: <secret>` or `authorization: Bearer <secret>`.
 * @param {import("node:http").IncomingHttpHeaders} headers
 * @param {string} expectedSecret
 */
export function verifyWebhookSecret(headers, expectedSecret) {
  if (!expectedSecret) return true;
  const direct = typeof headers["x-webhook-secret"] === "string" ? headers["x-webhook-secret"] : "";
  const auth = typeof headers.authorization === "string" ? headers.authorization : "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const candidate = direct || bearer;
  if (!candidate) return false;

  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  const candidateBuf = Buffer.from(candidate, "utf8");
  if (expectedBuf.length !== candidateBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

/**
 * Format a concise plain-text Telegram alert for a price drop + X-Ray result.
 * @param {{ watchTitle: string, xrayBody: Record<string, unknown>, xrayResult: Record<string, unknown> }} data
 */
export function formatTelegramAlert({ watchTitle, xrayBody, xrayResult }) {
  const country = xrayResult?.country || xrayBody.country || "BALKAN";
  const price = xrayBody.price_eur ? `€${Math.round(xrayBody.price_eur).toLocaleString("en-US")}` : "n/a";
  const area = xrayBody.area_sqm ? `${xrayBody.area_sqm} m²` : "n/a";

  const askPerSqm =
    xrayResult?.ask_eur_sqm ??
    xrayResult?.asking_eur_per_sqm ??
    xrayResult?.metrics?.ask_eur_per_sqm ??
    null;
  const deedMedian =
    xrayResult?.deed_benchmark_eur_sqm ??
    xrayResult?.benchmark_eur_per_sqm ??
    xrayResult?.metrics?.deed_median_eur_per_sqm ??
    null;
  const spreadPct =
    xrayResult?.spread_pct ??
    xrayResult?.ask_vs_deed_pct ??
    xrayResult?.metrics?.spread_pct ??
    null;
  const landedTotal =
    xrayResult?.total_landed_eur ??
    xrayResult?.closing_costs?.total_landed_eur ??
    null;

  const redFlags = Array.isArray(xrayResult?.red_flags)
    ? xrayResult.red_flags.slice(0, 3)
    : Array.isArray(xrayResult?.legal_flags)
      ? xrayResult.legal_flags.slice(0, 3)
      : [];

  const lines = [
    `[Balkan Realty Price Alert | ${country}]`,
    watchTitle.slice(0, 120),
    `Ask: ${price} (${area})${askPerSqm ? ` -> €${Math.round(askPerSqm)}/m²` : ""}`,
  ];

  if (deedMedian !== null || spreadPct !== null) {
    const parts = [];
    if (deedMedian !== null) parts.push(`Deed benchmark: €${Math.round(deedMedian)}/m²`);
    if (spreadPct !== null) parts.push(`Spread: ${Number(spreadPct) >= 0 ? "+" : ""}${Number(spreadPct).toFixed(1)}%`);
    lines.push(parts.join(" | "));
  }
  if (landedTotal !== null) {
    lines.push(`Est. landed cash: €${Math.round(landedTotal).toLocaleString("en-US")}`);
  }
  if (redFlags.length > 0) {
    const flagSummary = redFlags
      .map((f) => (typeof f === "string" ? f : f?.title || f?.code || JSON.stringify(f)))
      .join("; ");
    lines.push(`Checks: ${flagSummary.slice(0, 180)}`);
  }
  lines.push(String(xrayBody.url));

  return lines.join("\n").slice(0, 3800);
}

/**
 * Read request body up to MAX_BODY_BYTES.
 * @param {import("node:http").IncomingMessage} req
 */
async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      const err = new Error("Payload too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    const err = new Error("Empty request body");
    err.statusCode = 400;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON body");
    err.statusCode = 400;
    throw err;
  }
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

/**
 * Create the HTTP request handler (injectable fetch for unit tests).
 */
export function createServerHandler(options = {}) {
  const xrayApiUrl = options.xrayApiUrl || process.env.XRAY_API_URL || DEFAULT_XRAY_URL;
  const userAgent = options.userAgent || process.env.USER_AGENT || DEFAULT_USER_AGENT;
  const sharedSecret =
    options.sharedSecret !== undefined
      ? options.sharedSecret
      : process.env.WEBHOOK_SHARED_SECRET || "";
  const telegramBotToken =
    options.telegramBotToken !== undefined
      ? options.telegramBotToken
      : process.env.TELEGRAM_BOT_TOKEN || "";
  const telegramChatId =
    options.telegramChatId !== undefined
      ? options.telegramChatId
      : process.env.TELEGRAM_CHAT_ID || "";
  const timeoutMs = Number(options.timeoutMs || process.env.REQUEST_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  return async function handleRequest(req, res) {
    const method = (req.method || "GET").toUpperCase();
    const pathname = new URL(req.url || "/", "http://localhost").pathname;

    if (method === "GET" && pathname === "/healthz") {
      return sendJson(res, 200, {
        ok: true,
        service: "balkan-realty-webhook-bridge",
        xray_api_url: xrayApiUrl,
        telegram_enabled: Boolean(telegramBotToken && telegramChatId),
      });
    }

    if (method !== "POST" || (pathname !== "/webhook/changedetection" && pathname !== "/webhook")) {
      return sendJson(res, 404, { ok: false, error: "Not found" });
    }

    if (!verifyWebhookSecret(req.headers, sharedSecret)) {
      return sendJson(res, 401, { ok: false, error: "Unauthorized webhook secret" });
    }

    let rawPayload;
    try {
      rawPayload = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }

    let parsed;
    try {
      parsed = parseChangedetectionPayload(rawPayload);
    } catch (err) {
      return sendJson(res, 422, { ok: false, error: err.message });
    }

    let xrayResult;
    try {
      const xrayRes = await fetchImpl(xrayApiUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": userAgent,
        },
        body: JSON.stringify(parsed.xrayBody),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!xrayRes.ok) {
        return sendJson(res, 502, {
          ok: false,
          error: `X-Ray upstream returned HTTP ${xrayRes.status}`,
        });
      }
      xrayResult = await xrayRes.json();
    } catch (err) {
      return sendJson(res, 502, {
        ok: false,
        error: `X-Ray request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    const alertText = formatTelegramAlert({
      watchTitle: parsed.watchTitle,
      xrayBody: parsed.xrayBody,
      xrayResult,
    });

    let telegramSent = false;
    let telegramError = null;
    if (telegramBotToken && telegramChatId) {
      try {
        const tgRes = await fetchImpl(
          `https://api.telegram.org/bot${encodeURIComponent(telegramBotToken)}/sendMessage`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "user-agent": userAgent,
            },
            body: JSON.stringify({
              chat_id: telegramChatId,
              text: alertText,
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(timeoutMs),
          }
        );
        telegramSent = tgRes.ok;
        if (!tgRes.ok) {
          telegramError = `Telegram HTTP ${tgRes.status}`;
        }
      } catch (err) {
        telegramError = err instanceof Error ? err.message : String(err);
      }
    }

    return sendJson(res, 200, {
      ok: true,
      watch_uuid: parsed.watchUuid,
      xray_request: parsed.xrayBody,
      xray_result: xrayResult,
      telegram_sent: telegramSent,
      ...(telegramError ? { telegram_error: telegramError } : {}),
    });
  };
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const port = Number(process.env.PORT || DEFAULT_PORT);
  const host = process.env.HOST || DEFAULT_HOST;
  const server = http.createServer(createServerHandler());

  server.listen(port, host, () => {
    console.log(
      JSON.stringify({
        event: "listening",
        service: "balkan-realty-webhook-bridge",
        host,
        port,
        xray_api_url: process.env.XRAY_API_URL || DEFAULT_XRAY_URL,
        telegram_enabled: Boolean(
          process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID
        ),
      })
    );
  });

  const shutdown = (signal) => {
    console.log(JSON.stringify({ event: "shutdown", signal }));
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
