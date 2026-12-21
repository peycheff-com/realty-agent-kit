/**
 * Zero-Friction Server-Side Multimodal Property AI Auditor (Cloudflare Workers AI).
 *
 * - ZERO user API keys ever accepted or requested (any client key fields are stripped).
 * - Runs native Cloudflare Workers AI [ai] binding:
 *     1) Text LLM (@cf/meta/llama-3.3-70b-instruct-fp8-fast, fallback llama-3.1-8b-instruct-fast)
 *     2) Vision LLM (@cf/meta/llama-3.2-11b-vision-instruct, fallback llava-1.5-7b-hf)
 *   merged with deterministic 16-country legal trap & CapEx baseline.
 * - SSRF-safe public https:// image fetching only (blocks loopback/private CIDRs).
 */

import {
  extractDeterministicTraps,
  estimateCapex,
  buildGeolocationTask
} from "../listing_auditor.mjs";

const CLIENT_KEY_RE = /(api[_-]?key|token|secret|authorization|bearer|credential)/i;

function stripClientKeys(input) {
  const sanitized = {};
  const strippedFields = [];
  for (const [k, v] of Object.entries(input || {})) {
    if (CLIENT_KEY_RE.test(k)) {
      strippedFields.push(k);
    } else {
      sanitized[k] = v;
    }
  }
  return { sanitized, strippedFields };
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_CHARS = 24000;
const MAX_IMAGE_BYTES = 1500000;

const BLOCKED_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "metadata.google.internal",
  "169.254.169.254"
]);

function isSafePublicHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (BLOCKED_HOSTS.has(host)) return false;
    if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return false;
    if (host.endsWith(".local") || host.endsWith(".internal")) return false;
    return true;
  } catch {
    return false;
  }
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type"
    }
  });
}

function parseDataUrlToBytes(dataUrl) {
  const m = String(dataUrl || "").match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const bin = atob(m[2].replace(/\s+/g, ""));
  if (bin.length > MAX_IMAGE_BYTES) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime: m[1].toLowerCase(), bytes };
}

async function fetchPublicImageBytes(url) {
  if (!isSafePublicHttpsUrl(url)) return null;
  const res = await fetch(url, {
    redirect: "follow",
    headers: { "user-agent": "realty-ai-auditor/2.0" }
  });
  if (!res.ok) return null;
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!ct.startsWith("image/")) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
  return { mime: ct.split(";")[0], bytes: buf };
}

function extractJsonObject(rawText) {
  const s = String(rawText || "").trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function runTextAudit(env, payload, deterministicTraps, capex) {
  const textModel = env.TEXT_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const fallbackModel = env.TEXT_FALLBACK_MODEL || "@cf/meta/llama-3.1-8b-instruct-fast";

  const systemPrompt =
    "You are an independent cross-border real estate due-diligence auditor covering Europe and global markets. " +
    "Return ONLY valid JSON with keys: summary (string, max 220 chars), semanticTraps (array of {title, severity, confidence, evidence, impact}), " +
    "missingDisclosures (array of strings), negotiationPoints (array of strings). " +
    "Confidence MUST be one of verified_fact, inferred_signal, unverified_claim. Never invent deed prices or legal guarantees.";

  const userPrompt = JSON.stringify({
    country: payload.country || "UNKNOWN",
    url: payload.url || null,
    askingEur: payload.askingEur || null,
    areaSqm: payload.areaSqm || null,
    deterministicTrapIds: deterministicTraps.map((t) => t.id),
    capexTier: capex?.tier || null,
    listingText: String(payload.text || payload.descriptionText || "").slice(0, MAX_TEXT_CHARS)
  });

  for (const model of [textModel, fallbackModel]) {
    try {
      const out = await env.AI.run(model, {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        max_tokens: 650,
        temperature: 0.1
      });
      const raw = out?.response ?? out?.choices?.[0]?.message?.content ?? "";
      const parsed = typeof raw === "object" && raw !== null ? raw : extractJsonObject(raw);
      return {
        ok: true,
        model,
        parsed: parsed || { summary: String(raw).slice(0, 260), semanticTraps: [], missingDisclosures: [], negotiationPoints: [] }
      };
    } catch (err) {
      if (model === fallbackModel) {
        return { ok: false, model, error: String(err?.message || err) };
      }
    }
  }
  return { ok: false, model: textModel, error: "text_model_unavailable" };
}

function bytesToDataUrl(mime, bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime || "image/jpeg"};base64,${btoa(binary)}`;
}

async function runVisionAudit(env, imageAsset) {
  const visionModel = env.VISION_MODEL || "@cf/meta/llama-4-scout-17b-16e-instruct";
  const fallbackModel = env.VISION_FALLBACK_MODEL || "@cf/google/gemma-3-12b-it";
  const prompt =
    "Inspect this real estate photo for buyer due diligence. Return ONLY valid JSON with keys: " +
    "conditionTier (turnkey|cosmetic|gut_renovation|shell|exterior_only), visualSignals (array of short strings), " +
    "redFlags (array of short strings such as damp, mold, bars, heavy wear, AI staging, or empty), " +
    "estimatedCapexNote (short string). " +
    "Rule: if the photo only shows an exterior facade, street, courtyard, balcony, or architectural elevation with no interior rooms/kitchen/bathroom visible, you MUST set conditionTier to \"exterior_only\" and estimatedCapexNote to \"Exterior only - request interior/utility photos to estimate CapEx\". " +
    "Be strictly factual about what is visible.";

  const dataUrl = bytesToDataUrl(imageAsset.mime, imageAsset.bytes);
  const errors = [];

  for (const model of [visionModel, fallbackModel]) {
    try {
      const out = await env.AI.run(model, {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: dataUrl } }
            ]
          }
        ],
        max_tokens: 350,
        temperature: 0.1
      });
      const raw = out?.description ?? out?.response ?? out?.choices?.[0]?.message?.content ?? "";
      const parsed = typeof raw === "object" && raw !== null ? raw : extractJsonObject(raw);
      return {
        ok: true,
        model,
        audit: parsed || {
          conditionTier: "inferred",
          visualSignals: [String(raw).slice(0, 260)],
          redFlags: [],
          estimatedCapexNote: "See visualSignals"
        }
      };
    } catch (err) {
      errors.push(`${model}: ${String(err?.message || err)}`);
    }
  }
  return { ok: false, model: visionModel, error: errors.join(" | ") };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type"
        }
      });
    }

    if (request.method === "GET" && (url.pathname === "/healthz" || url.pathname === "/")) {
      return jsonResponse({
        ok: true,
        service: "realty-ai-auditor",
        ai_binding: Boolean(env.AI),
        zero_user_keys: true,
        models: {
          text: env.TEXT_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          textFallback: env.TEXT_FALLBACK_MODEL || "@cf/meta/llama-3.1-8b-instruct-fast",
          vision: env.VISION_MODEL || "@cf/meta/llama-4-scout-17b-16e-instruct",
          visionFallback: env.VISION_FALLBACK_MODEL || "@cf/google/gemma-3-12b-it"
        }
      });
    }

    if (request.method !== "POST" || url.pathname !== "/audit") {
      return jsonResponse({ ok: false, error: "not_found" }, 404);
    }

    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > MAX_BODY_BYTES) {
      return jsonResponse({ ok: false, error: "payload_too_large" }, 413);
    }

    let rawBody;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const { sanitized, strippedFields } = stripClientKeys(rawBody || {});
    const listingText = String(sanitized.text || sanitized.descriptionText || "").slice(0, MAX_TEXT_CHARS);
    const country = sanitized.country ? String(sanitized.country).toUpperCase() : "BG";
    const areaSqm = Number.isFinite(Number(sanitized.areaSqm)) ? Number(sanitized.areaSqm) : null;
    const askingEur = Number.isFinite(Number(sanitized.askingEur)) ? Number(sanitized.askingEur) : null;

    const deterministicTraps = extractDeterministicTraps(listingText, country, areaSqm, askingEur);
    const capex = estimateCapex(listingText, country, areaSqm);
    const geolocationTask = buildGeolocationTask(sanitized);

    const modelsExecuted = [];
    let textAudit = null;
    let visionAudit = null;

    if (env.AI && listingText.trim().length > 0) {
      textAudit = await runTextAudit(env, { ...sanitized, text: listingText, country, areaSqm, askingEur }, deterministicTraps, capex);
      if (textAudit.ok) modelsExecuted.push(textAudit.model);
    }

    let imageAsset = null;
    if (sanitized.imageDataUrl) {
      imageAsset = parseDataUrlToBytes(sanitized.imageDataUrl);
    } else if (Array.isArray(sanitized.photoUrls) && sanitized.photoUrls.length > 0) {
      for (const candidateUrl of sanitized.photoUrls.slice(0, 2)) {
        imageAsset = await fetchPublicImageBytes(candidateUrl);
        if (imageAsset) break;
      }
    }

    if (env.AI && imageAsset?.bytes) {
      visionAudit = await runVisionAudit(env, imageAsset);
      if (visionAudit.ok) modelsExecuted.push(visionAudit.model);
    }

    const inferenceMode = modelsExecuted.length > 0 ? "workers_ai_live" : "deterministic_fallback";

    return jsonResponse({
      ok: true,
      inferenceMode,
      zeroUserKeys: true,
      strippedClientKeyFields: strippedFields,
      modelsExecuted,
      country,
      traps: deterministicTraps,
      aiFindings: textAudit?.ok ? textAudit.parsed : null,
      aiTextError: textAudit && !textAudit.ok ? textAudit.error : null,
      visionAudit: visionAudit?.ok ? visionAudit.audit : null,
      visionError: visionAudit && !visionAudit.ok ? visionAudit.error : null,
      capex,
      geolocationTask
    });
  }
};
