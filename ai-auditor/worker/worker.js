/**
 * Zero-Friction Server-Side Multimodal Property AI Auditor (Cloudflare Workers).
 *
 * - Pure Web APIs / fetch, zero external runtime dependencies.
 * - ZERO user API keys ever accepted or requested (any client key fields are stripped).
 * - 3-Tier Cascade for BOTH text and vision audits:
 *     Tier 1 (Paid): Anthropic -> OpenAI -> Google Gemini Paid (GEMINI_API_KEY, strictly
 *       separate from GOOGLE_AI_API_KEY) -> Paid OpenRouter -> Paid OpenCode
 *     Tier 2 (Free): OpenRouter :free -> OpenCode Free (cascades cleanly on 403 FreeTierError) ->
 *       Google AI Studio Free (GOOGLE_AI_API_KEY) -> Groq Free (text <=24 KB) -> Mistral Free (text)
 *     Tier 3 (Zero-key floor): Cloudflare Workers AI binding (`env.AI.run`)
 * - Reads ONLY `message.content` (or Anthropic text blocks); never leaks `reasoning_content`.
 * - SSRF-safe public https:// image fetching only (blocks loopback/private CIDRs).
 */

import {
  extractDeterministicTraps,
  estimateCapex,
  buildGeolocationTask
} from "../listing_auditor.mjs";

export const OPENROUTER_REFERER = "https://realty.peycheff.com";
export const OPENROUTER_TITLE = "Peycheff Realty AI Auditor";

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";
export const GEMINI_OPENAI_CHAT_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
export const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
export const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENCODE_CHAT_URL = "https://opencode.ai/inference/openai/v1/chat/completions";
export const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
export const MISTRAL_CHAT_URL = "https://api.mistral.ai/v1/chat/completions";

export const GEMINI_PAID_MODELS = Object.freeze([
  "gemini-4-neon",
  "gemini-helium"
]);

export const OPENROUTER_FREE_TEXT_MODELS = Object.freeze([
  "z-ai/glm-5.3:free",
  "prime-intellect/intellect-4:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "particle-ai/particle-1:free",
  "google/gemma-4-31b-it:free",
  "recursive/flint-v1.1:free",
  "openrouter/free"
]);

export const OPENROUTER_FREE_VISION_MODELS = Object.freeze([
  "nvidia/nemotron-3.5-super-vl:free",
  "particle-ai/particle-1:free",
  "google/gemma-4-31b-it:free"
]);

export const OPENCODE_FREE_TEXT_MODELS = Object.freeze([
  "deepseek-v4.1-flash-free",
  "hy4-flash-free",
  "flint-v1.1-free"
]);

export const OPENCODE_FREE_VISION_MODELS = Object.freeze([
  "nemotron-3.5-super-vl-free"
]);

export const GOOGLE_FREE_MODELS = Object.freeze([
  "gemini-helium",
  "gemini-3.8-flash",
  "gemini-3.6-flash"
]);

export const GROQ_FREE_TEXT_MODEL = "qwen/qwen3.8-27b";
export const GROQ_MAX_PROMPT_BYTES = 24 * 1024;
export const MISTRAL_FREE_TEXT_MODEL = "mistral-small-latest";

export const WORKERS_AI_TEXT_MODELS = Object.freeze([
  "@cf/qwen/qwen3.8-27b",
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3.1-8b-instruct-fast"
]);

export const WORKERS_AI_VISION_MODELS = Object.freeze([
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/google/gemma-3-12b-it"
]);

const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-6";
const DEFAULT_OPENAI_MODEL = "gpt-6.2-sol";
const DEFAULT_UPSTREAM_TIMEOUT_MS = 20_000;
const MAX_UPSTREAM_RESPONSE_BYTES = 1024 * 1024;

const EXPLICIT_CLIENT_KEY_FIELDS = new Set([
  "apikey",
  "api_key",
  "geminiapikey",
  "openrouterapikey",
  "opencodeapikey",
  "googleaiapikey",
  "anthropicapikey",
  "openaiapikey",
  "groqapikey",
  "mistralapikey",
  "cloudflareapitoken",
  "token"
]);

const CLIENT_KEY_RE = /(api[_-]?key|token|secret|authorization|bearer|credential)/i;

function isClientKeyField(key) {
  const k = String(key || "");
  return EXPLICIT_CLIENT_KEY_FIELDS.has(k.toLowerCase()) || CLIENT_KEY_RE.test(k);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function stripClientKeys(input) {
  const strippedFields = [];
  function walkValue(val, pathKey) {
    if (Array.isArray(val)) {
      return val.map((item, idx) => walkValue(item, `${pathKey}[${idx}]`));
    }
    if (isPlainObject(val)) {
      return walkObject(val, pathKey);
    }
    return val;
  }
  function walkObject(obj, prefix) {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) {
      const pathKey = prefix ? `${prefix}.${k}` : k;
      if (isClientKeyField(k)) {
        strippedFields.push(pathKey);
      } else {
        out[k] = walkValue(v, pathKey);
      }
    }
    return out;
  }
  const sanitized = isPlainObject(input) ? walkObject(input, "") : {};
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

function normalizeImageMime(mime) {
  const m = String(mime || "image/jpeg").toLowerCase().split(";")[0].trim();
  if (m === "image/jpg") return "image/jpeg";
  if (m === "image/png" || m === "image/jpeg" || m === "image/webp" || m === "image/gif") return m;
  return "image/jpeg";
}

function parseDataUrlToBytes(dataUrl) {
  const m = String(dataUrl || "").match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const bin = atob(m[2].replace(/\s+/g, ""));
  if (bin.length > MAX_IMAGE_BYTES) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime: normalizeImageMime(m[1]), bytes };
}

async function fetchPublicImageBytes(url, fetchImpl = fetch) {
  if (!isSafePublicHttpsUrl(url)) return null;
  const res = await fetchImpl(url, {
    redirect: "follow",
    headers: { "user-agent": "realty-ai-auditor/2.0" }
  });
  if (!res.ok) return null;
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!ct.startsWith("image/")) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
  return { mime: normalizeImageMime(ct), bytes: buf };
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function bytesToDataUrl(mime, bytes) {
  return `data:${normalizeImageMime(mime)};base64,${bytesToBase64(bytes)}`;
}

function utf8ByteLength(text) {
  return new TextEncoder().encode(String(text || "")).byteLength;
}

function cleanEnvValue(value) {
  return typeof value === "string" ? value.trim() : "";
}

function dedupeStrings(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const val = cleanEnvValue(item);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

export function isFreeOpenRouterModel(model) {
  const m = cleanEnvValue(model).toLowerCase();
  return !m || m === "openrouter/free" || m.endsWith(":free");
}

export function isFreeOpenCodeModel(model) {
  const m = cleanEnvValue(model).toLowerCase();
  return !m || m.endsWith("-free") || m === "big-pickle";
}

function makeTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

async function readBoundedText(res, maxBytes = MAX_UPSTREAM_RESPONSE_BYTES) {
  const declared = Number(res?.headers?.get?.("content-length") || 0);
  if (declared > maxBytes) {
    try { await res?.body?.cancel?.(); } catch { /* ignore cancel errors */ }
    throw new Error("response_too_large");
  }
  if (res?.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let received = 0;
    let text = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          received += value.byteLength;
          if (received > maxBytes) {
            await reader.cancel();
            throw new Error("response_too_large");
          }
          text += decoder.decode(value, { stream: true });
        }
      }
      text += decoder.decode();
      return text;
    } finally {
      try { reader.releaseLock(); } catch { /* ignore */ }
    }
  }
  if (typeof res?.text === "function") {
    const text = await res.text();
    if (utf8ByteLength(text) > maxBytes) throw new Error("response_too_large");
    return text;
  }
  if (typeof res?.json === "function") {
    const data = await res.json();
    return JSON.stringify(data);
  }
  return "";
}

const REASONING_PART_TYPES = new Set([
  "reasoning",
  "thinking",
  "redacted_thinking",
  "thought"
]);

export function stripThinkTags(text) {
  return String(text || "")
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
    .replace(/<think\b[^>]*>[\s\S]*$/gi, "")
    .trim();
}

function stripReasoningKeys(obj) {
  if (!isPlainObject(obj)) return obj;
  const copy = { ...obj };
  delete copy.reasoning_content;
  delete copy.reasoning;
  delete copy.thinking;
  return copy;
}

/**
 * Extracts ONLY final assistant text content from OpenAI-compatible, Anthropic,
 * or Cloudflare Workers AI payloads. NEVER reads `reasoning_content`, `reasoning`,
 * or `thinking` blocks, and strips inline `<think>...</think>` blocks.
 */
export function extractAssistantContent(payload, wire = "openai") {
  if (!payload || typeof payload !== "object") return "";

  if (wire === "anthropic") {
    if (!Array.isArray(payload.content)) return "";
    return stripThinkTags(
      payload.content
        .filter((block) => block && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n")
    );
  }

  // OpenAI-compatible chat completions (and Workers AI chat responses)
  if (Array.isArray(payload.choices) && payload.choices.length > 0) {
    const message = payload.choices[0]?.message;
    if (!message || typeof message !== "object") return "";
    const content = message.content;
    if (typeof content === "string") return stripThinkTags(content);
    if (Array.isArray(content)) {
      return stripThinkTags(
        content
          .filter(
            (part) =>
              part &&
              !REASONING_PART_TYPES.has(String(part.type || "").toLowerCase()) &&
              part.type === "text" &&
              typeof part.text === "string"
          )
          .map((part) => part.text)
          .join("\n")
      );
    }
    return "";
  }

  // Cloudflare Workers AI legacy shapes (`response` / `description`)
  if (wire === "workers_ai") {
    if (typeof payload.response === "string") return stripThinkTags(payload.response);
    if (isPlainObject(payload.response)) return stripReasoningKeys(payload.response);
    if (typeof payload.description === "string") return stripThinkTags(payload.description);
  }

  return "";
}

function extractJsonObject(rawText) {
  const s = stripThinkTags(rawText);
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return isPlainObject(parsed) ? stripReasoningKeys(parsed) : null;
  } catch {
    return null;
  }
}

/**
 * Validates a Google Gemini API key against `GET /v1beta/models` using the
 * `x-goog-api-key` header ONLY. Never puts the key in a `?key=` query string
 * and never echoes the key in return values or error messages.
 */
export async function verifyGeminiApiKey(apiKey, fetchImpl = fetch, { timeoutMs = 10_000 } = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || /[\s\r\n]/.test(key)) {
    return { ok: false, status: 0, error: "invalid_api_key" };
  }
  try {
    const res = await fetchImpl(GEMINI_MODELS_URL, {
      method: "GET",
      headers: { "x-goog-api-key": key },
      redirect: "manual",
      signal: makeTimeoutSignal(timeoutMs)
    });
    if (!res.ok) {
      try { await res?.body?.cancel?.(); } catch { /* ignore */ }
      return { ok: false, status: res.status, error: `http_${res.status}` };
    }
    const raw = await readBoundedText(res);
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    const models = Array.isArray(data?.models)
      ? data.models.map((m) => m?.name).filter((n) => typeof n === "string")
      : [];
    return { ok: true, status: res.status, modelCount: models.length, models };
  } catch (err) {
    const message = String(err?.message || err || "network_error").split(key).join("[redacted]");
    return { ok: false, status: 0, error: message };
  }
}

/**
 * Builds the ordered 3-tier candidate list for text audits.
 */
export function buildTextCascade(env = {}, promptBytes = 0) {
  const candidates = [];
  const anthropicKey = cleanEnvValue(env.ANTHROPIC_API_KEY);
  const openaiKey = cleanEnvValue(env.OPENAI_API_KEY);
  const geminiPaidKey = cleanEnvValue(env.GEMINI_API_KEY);
  const openrouterKey = cleanEnvValue(env.OPENROUTER_API_KEY);
  const opencodeKey = cleanEnvValue(env.OPENCODE_API_KEY);
  const googleFreeKey = cleanEnvValue(env.GOOGLE_AI_API_KEY);
  const groqKey = cleanEnvValue(env.GROQ_API_KEY);
  const mistralKey = cleanEnvValue(env.MISTRAL_API_KEY);
  const opencodeOrgId = cleanEnvValue(env.OPENCODE_ORG_ID);
  const opencodeExtraHeaders = opencodeOrgId ? { "x-opencode-org-id": opencodeOrgId } : undefined;

  // Tier 1: Paid
  if (anthropicKey) {
    candidates.push({
      tier: "paid",
      provider: "anthropic",
      wire: "anthropic",
      url: ANTHROPIC_MESSAGES_URL,
      apiKey: anthropicKey,
      model: cleanEnvValue(env.ANTHROPIC_MODEL) || DEFAULT_ANTHROPIC_MODEL
    });
  }
  if (openaiKey) {
    candidates.push({
      tier: "paid",
      provider: "openai",
      wire: "openai",
      url: OPENAI_CHAT_URL,
      apiKey: openaiKey,
      model: cleanEnvValue(env.OPENAI_MODEL) || DEFAULT_OPENAI_MODEL
    });
  }
  if (geminiPaidKey) {
    for (const model of dedupeStrings([env.GEMINI_MODEL, ...GEMINI_PAID_MODELS])) {
      candidates.push({
        tier: "paid",
        provider: "gemini",
        wire: "openai",
        url: GEMINI_OPENAI_CHAT_URL,
        apiKey: geminiPaidKey,
        model
      });
    }
  }
  const openrouterPaidModel = cleanEnvValue(env.OPENROUTER_MODEL);
  if (openrouterKey && openrouterPaidModel && !isFreeOpenRouterModel(openrouterPaidModel)) {
    candidates.push({
      tier: "paid",
      provider: "openrouter",
      wire: "openai",
      url: OPENROUTER_CHAT_URL,
      apiKey: openrouterKey,
      model: openrouterPaidModel,
      extraHeaders: {
        "HTTP-Referer": OPENROUTER_REFERER,
        "X-Title": OPENROUTER_TITLE
      }
    });
  }
  const opencodePaidModel = cleanEnvValue(env.OPENCODE_MODEL);
  if (opencodeKey && opencodePaidModel && !isFreeOpenCodeModel(opencodePaidModel)) {
    candidates.push({
      tier: "paid",
      provider: "opencode",
      wire: "openai",
      url: OPENCODE_CHAT_URL,
      apiKey: opencodeKey,
      model: opencodePaidModel,
      ...(opencodeExtraHeaders ? { extraHeaders: opencodeExtraHeaders } : {})
    });
  }

  // Tier 2: Free
  if (openrouterKey) {
    for (const model of OPENROUTER_FREE_TEXT_MODELS) {
      candidates.push({
        tier: "free",
        provider: "openrouter_free",
        wire: "openai",
        url: OPENROUTER_CHAT_URL,
        apiKey: openrouterKey,
        model,
        extraHeaders: {
          "HTTP-Referer": OPENROUTER_REFERER,
          "X-Title": OPENROUTER_TITLE
        }
      });
    }
  }
  if (opencodeKey) {
    for (const model of OPENCODE_FREE_TEXT_MODELS) {
      candidates.push({
        tier: "free",
        provider: "opencode_free",
        wire: "openai",
        url: OPENCODE_CHAT_URL,
        apiKey: opencodeKey,
        model,
        ...(opencodeExtraHeaders ? { extraHeaders: opencodeExtraHeaders } : {})
      });
    }
  }
  if (googleFreeKey) {
    for (const model of GOOGLE_FREE_MODELS) {
      candidates.push({
        tier: "free",
        provider: "google_free",
        wire: "openai",
        url: GEMINI_OPENAI_CHAT_URL,
        apiKey: googleFreeKey,
        model
      });
    }
  }
  if (groqKey) {
    candidates.push({
      tier: "free",
      provider: "groq_free",
      wire: "openai",
      url: GROQ_CHAT_URL,
      apiKey: groqKey,
      model: GROQ_FREE_TEXT_MODEL,
      skipReason: promptBytes > GROQ_MAX_PROMPT_BYTES ? "prompt_exceeds_24kb" : null
    });
  }
  if (mistralKey) {
    candidates.push({
      tier: "free",
      provider: "mistral_free",
      wire: "openai",
      url: MISTRAL_CHAT_URL,
      apiKey: mistralKey,
      model: MISTRAL_FREE_TEXT_MODEL
    });
  }

  // Tier 3: Zero-key floor (Cloudflare Workers AI)
  if (env.AI && typeof env.AI.run === "function") {
    const cfModels = dedupeStrings([
      env.TEXT_MODEL,
      env.TEXT_FALLBACK_MODEL,
      ...WORKERS_AI_TEXT_MODELS
    ]);
    for (const model of cfModels) {
      candidates.push({
        tier: "workers_ai",
        provider: "workers_ai",
        wire: "workers_ai",
        model
      });
    }
  }

  return candidates;
}

/**
 * Builds the ordered 3-tier candidate list for vision audits.
 */
export function buildVisionCascade(env = {}) {
  const candidates = [];
  const anthropicKey = cleanEnvValue(env.ANTHROPIC_API_KEY);
  const openaiKey = cleanEnvValue(env.OPENAI_API_KEY);
  const geminiPaidKey = cleanEnvValue(env.GEMINI_API_KEY);
  const openrouterKey = cleanEnvValue(env.OPENROUTER_API_KEY);
  const opencodeKey = cleanEnvValue(env.OPENCODE_API_KEY);
  const googleFreeKey = cleanEnvValue(env.GOOGLE_AI_API_KEY);
  const opencodeOrgId = cleanEnvValue(env.OPENCODE_ORG_ID);
  const opencodeExtraHeaders = opencodeOrgId ? { "x-opencode-org-id": opencodeOrgId } : undefined;

  // Tier 1: Paid
  if (anthropicKey) {
    candidates.push({
      tier: "paid",
      provider: "anthropic",
      wire: "anthropic",
      url: ANTHROPIC_MESSAGES_URL,
      apiKey: anthropicKey,
      model: cleanEnvValue(env.ANTHROPIC_VISION_MODEL) || cleanEnvValue(env.ANTHROPIC_MODEL) || DEFAULT_ANTHROPIC_MODEL
    });
  }
  if (openaiKey) {
    candidates.push({
      tier: "paid",
      provider: "openai",
      wire: "openai",
      url: OPENAI_CHAT_URL,
      apiKey: openaiKey,
      model: cleanEnvValue(env.OPENAI_VISION_MODEL) || cleanEnvValue(env.OPENAI_MODEL) || DEFAULT_OPENAI_MODEL
    });
  }
  if (geminiPaidKey) {
    for (const model of dedupeStrings([env.GEMINI_VISION_MODEL || env.GEMINI_MODEL, ...GEMINI_PAID_MODELS])) {
      candidates.push({
        tier: "paid",
        provider: "gemini",
        wire: "openai",
        url: GEMINI_OPENAI_CHAT_URL,
        apiKey: geminiPaidKey,
        model
      });
    }
  }
  const openrouterPaidVisionModel = cleanEnvValue(env.OPENROUTER_VISION_MODEL) || cleanEnvValue(env.OPENROUTER_MODEL);
  if (openrouterKey && openrouterPaidVisionModel && !isFreeOpenRouterModel(openrouterPaidVisionModel)) {
    candidates.push({
      tier: "paid",
      provider: "openrouter",
      wire: "openai",
      url: OPENROUTER_CHAT_URL,
      apiKey: openrouterKey,
      model: openrouterPaidVisionModel,
      extraHeaders: {
        "HTTP-Referer": OPENROUTER_REFERER,
        "X-Title": OPENROUTER_TITLE
      }
    });
  }
  const opencodePaidVisionModel = cleanEnvValue(env.OPENCODE_VISION_MODEL) || cleanEnvValue(env.OPENCODE_MODEL);
  if (opencodeKey && opencodePaidVisionModel && !isFreeOpenCodeModel(opencodePaidVisionModel)) {
    candidates.push({
      tier: "paid",
      provider: "opencode",
      wire: "openai",
      url: OPENCODE_CHAT_URL,
      apiKey: opencodeKey,
      model: opencodePaidVisionModel,
      ...(opencodeExtraHeaders ? { extraHeaders: opencodeExtraHeaders } : {})
    });
  }

  // Tier 2: Free
  if (openrouterKey) {
    for (const model of OPENROUTER_FREE_VISION_MODELS) {
      candidates.push({
        tier: "free",
        provider: "openrouter_free",
        wire: "openai",
        url: OPENROUTER_CHAT_URL,
        apiKey: openrouterKey,
        model,
        extraHeaders: {
          "HTTP-Referer": OPENROUTER_REFERER,
          "X-Title": OPENROUTER_TITLE
        }
      });
    }
  }
  if (opencodeKey) {
    for (const model of OPENCODE_FREE_VISION_MODELS) {
      candidates.push({
        tier: "free",
        provider: "opencode_free",
        wire: "openai",
        url: OPENCODE_CHAT_URL,
        apiKey: opencodeKey,
        model,
        ...(opencodeExtraHeaders ? { extraHeaders: opencodeExtraHeaders } : {})
      });
    }
  }
  if (googleFreeKey) {
    for (const model of GOOGLE_FREE_MODELS) {
      candidates.push({
        tier: "free",
        provider: "google_free",
        wire: "openai",
        url: GEMINI_OPENAI_CHAT_URL,
        apiKey: googleFreeKey,
        model
      });
    }
  }

  // Tier 3: Zero-key floor (Cloudflare Workers AI)
  if (env.AI && typeof env.AI.run === "function") {
    const cfModels = dedupeStrings([
      env.VISION_MODEL,
      env.VISION_FALLBACK_MODEL,
      ...WORKERS_AI_VISION_MODELS
    ]);
    for (const model of cfModels) {
      candidates.push({
        tier: "workers_ai",
        provider: "workers_ai",
        wire: "workers_ai",
        model
      });
    }
  }

  return candidates;
}

async function callHttpCandidate(candidate, body, { fetchImpl = fetch, timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS } = {}) {
  const headers = {
    "content-type": "application/json",
    ...(candidate.extraHeaders || {})
  };
  if (candidate.wire === "anthropic") {
    headers["x-api-key"] = candidate.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    headers.authorization = `Bearer ${candidate.apiKey}`;
  }

  const res = await fetchImpl(candidate.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: makeTimeoutSignal(timeoutMs)
  });

  if (!res.ok) {
    let detail = "";
    try {
      const errText = await readBoundedText(res, 16 * 1024);
      detail = errText.replace(/\s+/g, " ").trim().slice(0, 160);
    } catch { /* ignore body read failure */ }
    const err = new Error(detail ? `http_${res.status}: ${detail}` : `http_${res.status}`);
    err.status = res.status;
    throw err;
  }

  const rawText = await readBoundedText(res);
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error("invalid_upstream_json");
  }

  const content = extractAssistantContent(data, candidate.wire);
  if (!content) {
    throw new Error("empty_assistant_content");
  }
  return content;
}

function resolveTimeoutMs(env, explicitTimeoutMs) {
  const n = Number(explicitTimeoutMs ?? env?.AI_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 120_000) : DEFAULT_UPSTREAM_TIMEOUT_MS;
}

export async function runTextAudit(env, payload, deterministicTraps, capex, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = resolveTimeoutMs(env, options.timeoutMs);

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
    capexTier: capex?.conditionTier || capex?.tier || null,
    listingText: String(payload.text || payload.descriptionText || "").slice(0, MAX_TEXT_CHARS)
  });

  const promptBytes = utf8ByteLength(systemPrompt) + utf8ByteLength(userPrompt);
  const candidates = buildTextCascade(env, promptBytes);
  const attempts = [];
  const errors = [];

  for (const candidate of candidates) {
    if (candidate.skipReason) {
      attempts.push({
        provider: candidate.provider,
        tier: candidate.tier,
        model: candidate.model,
        skipped: true,
        reason: candidate.skipReason
      });
      continue;
    }

    try {
      let raw;
      if (candidate.wire === "workers_ai") {
        const out = await env.AI.run(candidate.model, {
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
          ],
          max_tokens: 650,
          temperature: 0.1
        });
        raw = extractAssistantContent(out, "workers_ai");
      } else if (candidate.wire === "anthropic") {
        raw = await callHttpCandidate(
          candidate,
          {
            model: candidate.model,
            max_tokens: 1024,
            output_config: { effort: "low" },
            system: systemPrompt,
            messages: [{ role: "user", content: userPrompt }]
          },
          { fetchImpl, timeoutMs }
        );
      } else if (candidate.provider === "openai") {
        raw = await callHttpCandidate(
          candidate,
          {
            model: candidate.model,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt }
            ],
            max_completion_tokens: 1024,
            reasoning_effort: "low"
          },
          { fetchImpl, timeoutMs }
        );
      } else {
        raw = await callHttpCandidate(
          candidate,
          {
            model: candidate.model,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt }
            ],
            max_tokens: 650,
            temperature: 0.1
          },
          { fetchImpl, timeoutMs }
        );
      }

      const parsed = isPlainObject(raw) ? stripReasoningKeys(raw) : extractJsonObject(raw);
      if (!parsed) {
        throw new Error("invalid_audit_json");
      }

      attempts.push({
        provider: candidate.provider,
        tier: candidate.tier,
        model: candidate.model,
        ok: true
      });
      return {
        ok: true,
        provider: candidate.provider,
        tier: candidate.tier,
        model: candidate.model,
        parsed,
        attempts
      };
    } catch (err) {
      const msg = String(err?.message || err);
      attempts.push({
        provider: candidate.provider,
        tier: candidate.tier,
        model: candidate.model,
        ok: false,
        status: err?.status ?? null,
        error: msg
      });
      errors.push(`${candidate.provider}/${candidate.model}: ${msg}`);
    }
  }

  const last = candidates[candidates.length - 1] || null;
  return {
    ok: false,
    provider: last?.provider || null,
    tier: last?.tier || null,
    model: last?.model || null,
    error: errors.join(" | ") || "text_model_unavailable",
    attempts
  };
}

export async function runVisionAudit(env, imageAsset, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = resolveTimeoutMs(env, options.timeoutMs);

  const prompt =
    "Inspect this real estate photo for buyer due diligence. Return ONLY valid JSON with keys: " +
    "conditionTier (turnkey|cosmetic|gut_renovation|shell|exterior_only), visualSignals (array of short strings), " +
    "redFlags (array of short strings such as damp, mold, bars, heavy wear, AI staging, or empty), " +
    "estimatedCapexNote (short string). " +
    "Rule: if the photo only shows an exterior facade, street, courtyard, balcony, or architectural elevation with no interior rooms/kitchen/bathroom visible, you MUST set conditionTier to \"exterior_only\" and estimatedCapexNote to \"Exterior only - request interior/utility photos to estimate CapEx\". " +
    "Be strictly factual about what is visible.";

  const normalizedMime = normalizeImageMime(imageAsset.mime);
  const base64 = bytesToBase64(imageAsset.bytes);
  const dataUrl = `data:${normalizedMime};base64,${base64}`;
  const candidates = buildVisionCascade(env);
  const attempts = [];
  const errors = [];

  for (const candidate of candidates) {
    try {
      let raw;
      if (candidate.wire === "workers_ai") {
        const out = await env.AI.run(candidate.model, {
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
        raw = extractAssistantContent(out, "workers_ai");
      } else if (candidate.wire === "anthropic") {
        raw = await callHttpCandidate(
          candidate,
          {
            model: candidate.model,
            max_tokens: 1024,
            output_config: { effort: "low" },
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: normalizedMime,
                      data: base64
                    }
                  },
                  { type: "text", text: prompt }
                ]
              }
            ]
          },
          { fetchImpl, timeoutMs }
        );
      } else if (candidate.provider === "openai") {
        raw = await callHttpCandidate(
          candidate,
          {
            model: candidate.model,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: prompt },
                  { type: "image_url", image_url: { url: dataUrl } }
                ]
              }
            ],
            max_completion_tokens: 1024,
            reasoning_effort: "low"
          },
          { fetchImpl, timeoutMs }
        );
      } else {
        raw = await callHttpCandidate(
          candidate,
          {
            model: candidate.model,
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
          },
          { fetchImpl, timeoutMs }
        );
      }

      const parsed = isPlainObject(raw) ? stripReasoningKeys(raw) : extractJsonObject(raw);
      if (!parsed) {
        throw new Error("invalid_vision_json");
      }

      attempts.push({
        provider: candidate.provider,
        tier: candidate.tier,
        model: candidate.model,
        ok: true
      });
      return {
        ok: true,
        provider: candidate.provider,
        tier: candidate.tier,
        model: candidate.model,
        audit: parsed,
        attempts
      };
    } catch (err) {
      const msg = String(err?.message || err);
      attempts.push({
        provider: candidate.provider,
        tier: candidate.tier,
        model: candidate.model,
        ok: false,
        status: err?.status ?? null,
        error: msg
      });
      errors.push(`${candidate.provider}/${candidate.model}: ${msg}`);
    }
  }

  const last = candidates[candidates.length - 1] || null;
  return {
    ok: false,
    provider: last?.provider || null,
    tier: last?.tier || null,
    model: last?.model || null,
    error: errors.join(" | ") || "vision_model_unavailable",
    attempts
  };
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
        ai_binding: Boolean(env?.AI),
        zero_user_keys: true,
        providers_configured: {
          anthropic: Boolean(cleanEnvValue(env?.ANTHROPIC_API_KEY)),
          openai: Boolean(cleanEnvValue(env?.OPENAI_API_KEY)),
          gemini_paid: Boolean(cleanEnvValue(env?.GEMINI_API_KEY)),
          openrouter: Boolean(cleanEnvValue(env?.OPENROUTER_API_KEY)),
          opencode: Boolean(cleanEnvValue(env?.OPENCODE_API_KEY)),
          google_free: Boolean(cleanEnvValue(env?.GOOGLE_AI_API_KEY)),
          groq_free: Boolean(cleanEnvValue(env?.GROQ_API_KEY)),
          mistral_free: Boolean(cleanEnvValue(env?.MISTRAL_API_KEY)),
          workers_ai: Boolean(env?.AI && typeof env.AI.run === "function")
        },
        models: {
          text: cleanEnvValue(env?.TEXT_MODEL) || WORKERS_AI_TEXT_MODELS[0],
          textFallback: cleanEnvValue(env?.TEXT_FALLBACK_MODEL) || WORKERS_AI_TEXT_MODELS[1],
          vision: cleanEnvValue(env?.VISION_MODEL) || WORKERS_AI_VISION_MODELS[0],
          visionFallback: cleanEnvValue(env?.VISION_FALLBACK_MODEL) || WORKERS_AI_VISION_MODELS[1]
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
    const providersExecuted = [];
    let textAudit = null;
    let visionAudit = null;

    if (listingText.trim().length > 0 && buildTextCascade(env || {}).length > 0) {
      textAudit = await runTextAudit(
        env || {},
        { ...sanitized, text: listingText, country, areaSqm, askingEur },
        deterministicTraps,
        capex
      );
      if (textAudit.ok) {
        modelsExecuted.push(textAudit.model);
        providersExecuted.push({
          task: "text",
          provider: textAudit.provider,
          tier: textAudit.tier,
          model: textAudit.model
        });
      }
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

    if (imageAsset?.bytes && buildVisionCascade(env || {}).length > 0) {
      visionAudit = await runVisionAudit(env || {}, imageAsset);
      if (visionAudit.ok) {
        modelsExecuted.push(visionAudit.model);
        providersExecuted.push({
          task: "vision",
          provider: visionAudit.provider,
          tier: visionAudit.tier,
          model: visionAudit.model
        });
      }
    }

    const inferenceMode =
      modelsExecuted.length === 0
        ? "deterministic_fallback"
        : providersExecuted.every((p) => p.tier === "workers_ai")
          ? "workers_ai_live"
          : "multi_provider_live";

    return jsonResponse({
      ok: true,
      inferenceMode,
      zeroUserKeys: true,
      strippedClientKeyFields: strippedFields,
      modelsExecuted,
      providersExecuted,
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
