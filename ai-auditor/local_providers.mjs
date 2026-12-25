/**
 * Portable Node-only multi-provider & local official CLI runner adapter for
 * `auditListing(input, { enableServerAi: true, suggestChecks })`.
 *
 * Security & privacy invariants:
 * - Node-only, zero external runtime npm dependencies.
 * - Preserves `auditListing`'s strict topic-ID-only privacy boundary: only
 *   validated `countryCode`, `topics` (rule IDs), and `condition` (tier ID)
 *   are ever formatted into prompts. Raw listing text, contacts, links,
 *   photos, and monetary inputs are never read or sent.
 * - Local CLI subscription runners (`gemini-cli`, `agy-cli`, `opencode-cli`)
 *   invoke ONLY the unmodified official binary via `child_process.execFile`
 *   with `shell: false` and a fixed argument array, strict model regex
 *   validation, zero token extraction, and zero OAuth spoofing.
 * - Local CLI runners are STRICTLY REFUSED in hosted environments
 *   (`VERCEL === '1'`, `CF_PAGES === '1'`, `REALTY_HOSTED === '1'`, or
 *   non-Node runtimes).
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  ANTHROPIC_MESSAGES_URL,
  GEMINI_OPENAI_CHAT_URL,
  GEMINI_PAID_MODELS,
  GOOGLE_FREE_MODELS,
  GROQ_CHAT_URL,
  GROQ_FREE_TEXT_MODEL,
  GROQ_MAX_PROMPT_BYTES,
  MISTRAL_CHAT_URL,
  MISTRAL_FREE_TEXT_MODEL,
  OPENAI_CHAT_URL,
  OPENCODE_CHAT_URL,
  OPENCODE_FREE_TEXT_MODELS,
  OPENROUTER_CHAT_URL,
  OPENROUTER_FREE_TEXT_MODELS,
  OPENROUTER_REFERER,
  OPENROUTER_TITLE,
  extractAssistantContent,
  isFreeOpenCodeModel,
  isFreeOpenRouterModel,
  stripThinkTags,
  verifyGeminiApiKey
} from "./worker/worker.js";

export { verifyGeminiApiKey };

export const CLI_MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,199}$/;

const TOPIC_ID_RE = /^[a-z0-9_]{1,64}$/;
const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
const DEFAULT_CLI_TIMEOUT_MS = 120_000;
const MAX_CLI_BUFFER = 16 * 1024 * 1024;
const MAX_NOTE_CHARS = 1600;

export const LOCAL_CLI_PROVIDERS = Object.freeze({
  "opencode-cli": Object.freeze({
    label: "OpenCode CLI (local subscription)",
    binary: "opencode",
    homeBin: ".opencode/bin/opencode",
    defaultModel: "opencode/deepseek-v4.1-flash-free",
    buildArgs: ({ model, prompt }) => [
      "run", "--format", "json", "--archived",
      ...(model ? ["--model", model] : []),
      "--", prompt
    ]
  }),
  "agy-cli": Object.freeze({
    label: "Antigravity CLI (local subscription)",
    binary: "agy",
    homeBin: ".local/bin/agy",
    defaultModel: null,
    buildArgs: ({ model, prompt }) => [
      "--print", "--output-format", "json", "--disable-slash-commands",
      ...(model ? ["--model", model] : []),
      "--", prompt
    ]
  }),
  "gemini-cli": Object.freeze({
    label: "Gemini CLI (local subscription)",
    binary: "gemini",
    homeBin: null,
    defaultModel: null,
    buildArgs: ({ model, prompt }) => [
      "--output-format", "json",
      ...(model ? ["--model", model] : []),
      `--prompt=${prompt}`
    ]
  })
});

export const HTTP_PROVIDERS = Object.freeze({
  anthropic: Object.freeze({
    envKey: "ANTHROPIC_API_KEY",
    wire: "anthropic",
    url: ANTHROPIC_MESSAGES_URL,
    models: Object.freeze(["claude-sonnet-5-6"])
  }),
  openai: Object.freeze({
    envKey: "OPENAI_API_KEY",
    wire: "openai",
    url: OPENAI_CHAT_URL,
    models: Object.freeze(["gpt-6.2-sol"])
  }),
  gemini: Object.freeze({
    envKey: "GEMINI_API_KEY",
    wire: "openai",
    url: GEMINI_OPENAI_CHAT_URL,
    models: GEMINI_PAID_MODELS
  }),
  openrouter: Object.freeze({
    envKey: "OPENROUTER_API_KEY",
    wire: "openai",
    url: OPENROUTER_CHAT_URL,
    models: OPENROUTER_FREE_TEXT_MODELS,
    extraHeaders: Object.freeze({
      "HTTP-Referer": OPENROUTER_REFERER,
      "X-Title": OPENROUTER_TITLE
    })
  }),
  opencode: Object.freeze({
    envKey: "OPENCODE_API_KEY",
    wire: "openai",
    url: OPENCODE_CHAT_URL,
    models: OPENCODE_FREE_TEXT_MODELS
  }),
  google: Object.freeze({
    envKey: "GOOGLE_AI_API_KEY",
    wire: "openai",
    url: GEMINI_OPENAI_CHAT_URL,
    models: GOOGLE_FREE_MODELS
  }),
  groq: Object.freeze({
    envKey: "GROQ_API_KEY",
    wire: "openai",
    url: GROQ_CHAT_URL,
    models: Object.freeze([GROQ_FREE_TEXT_MODEL]),
    maxPromptBytes: GROQ_MAX_PROMPT_BYTES
  }),
  mistral: Object.freeze({
    envKey: "MISTRAL_API_KEY",
    wire: "openai",
    url: MISTRAL_CHAT_URL,
    models: Object.freeze([MISTRAL_FREE_TEXT_MODEL])
  })
});

function makeError(code, message) {
  return Object.assign(new Error(message), { code });
}

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function utf8Bytes(text) {
  return new TextEncoder().encode(String(text || "")).byteLength;
}

/**
 * Returns true when running in a hosted environment or non-Node runtime where
 * local CLI subscription runners MUST be strictly refused.
 */
export function isHostedEnvironment(env = typeof process !== "undefined" ? process.env : {}, options = {}) {
  const isNodeRuntime = options.isNodeRuntime ?? (typeof process !== "undefined" && Boolean(process.versions?.node));
  if (!isNodeRuntime) return true;
  const userAgent = options.userAgent ?? globalThis?.navigator?.userAgent;
  if (userAgent === "Cloudflare-Workers") return true;
  const e = env || {};
  return e.VERCEL === "1" || e.CF_PAGES === "1" || e.REALTY_HOSTED === "1";
}

export function assertLocalCliAllowed(env = typeof process !== "undefined" ? process.env : {}, provider = "local-cli", options = {}) {
  if (isHostedEnvironment(env, options)) {
    throw makeError(
      "hosted_cli_refused",
      `Local CLI provider "${provider}" is strictly refused in hosted or non-Node environments.`
    );
  }
}

export function validateModelName(model, provider = "provider") {
  if (model === null || model === undefined || model === "") return null;
  if (typeof model !== "string" || !CLI_MODEL_NAME_RE.test(model)) {
    throw makeError("invalid_model", `Invalid model name "${String(model)}" for ${provider}.`);
  }
  return model;
}

/**
 * Strictly whitelists ONLY topic IDs, ISO country code, and condition tier ID.
 * Never reads raw listing text, contacts, URLs, photos, or monetary amounts.
 */
export function sanitizeCheckRequest(raw = {}) {
  const ccRaw = typeof raw?.countryCode === "string" ? raw.countryCode.trim().toUpperCase() : "";
  const countryCode = COUNTRY_CODE_RE.test(ccRaw) ? ccRaw : null;

  const rawTopics = Array.isArray(raw?.topics) ? raw.topics : [];
  const seen = new Set();
  const topics = [];
  for (const item of rawTopics) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!TOPIC_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    topics.push(id);
    if (topics.length >= 20) break;
  }

  const condRaw = typeof raw?.condition === "string" ? raw.condition.trim() : "";
  const condition = TOPIC_ID_RE.test(condRaw) ? condRaw : "unknown_inspect";

  return { countryCode, topics, condition };
}

export function buildTopicChecksPrompt(safeReq) {
  const system =
    "You are an independent cross-border real estate due-diligence checklist assistant. " +
    "You receive ONLY abstract country code, deterministic risk topic IDs, and condition tier ID. " +
    "Provide concise, practical buyer verification questions (max 1200 chars, plain text bullets). " +
    "Never invent deed prices, parcel data, or legal guarantees.";

  const user = JSON.stringify({
    countryCode: safeReq.countryCode,
    topics: safeReq.topics,
    condition: safeReq.condition
  });

  return { system, user };
}

/** Resolves the unmodified official executable path for a local CLI provider. */
export function resolveCliBinary(kind, { env = process.env, exists = existsSync } = {}) {
  const spec = Object.hasOwn(LOCAL_CLI_PROVIDERS, kind) ? LOCAL_CLI_PROVIDERS[kind] : null;
  if (!spec) throw makeError("unknown_provider", `Unknown local CLI provider "${kind}".`);
  if (spec.homeBin) {
    const home = cleanString(env?.HOME) || homedir();
    if (home) {
      const candidate = join(home, spec.homeBin);
      if (exists(candidate)) return candidate;
    }
  }
  return spec.binary;
}

const REASONING_CLI_TYPES = new Set([
  "reasoning",
  "thinking",
  "redacted_thinking",
  "thought"
]);

function isReasoningType(type) {
  return REASONING_CLI_TYPES.has(String(type || "").toLowerCase());
}

function rawTextFromCliNode(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => {
        if (typeof item === "string") return true;
        if (!item || typeof item !== "object") return false;
        return !isReasoningType(item.type) && !isReasoningType(item.part?.type);
      })
      .map(rawTextFromCliNode)
      .filter(Boolean)
      .join("\n");
  }
  if (!value || typeof value !== "object") return "";
  if (isReasoningType(value.type) || isReasoningType(value.part?.type)) return "";
  if (typeof value.response === "string") return value.response;
  if (typeof value.result === "string") return value.result;
  if (typeof value.text === "string") return value.text;
  if (value.part && !isReasoningType(value.part.type) && typeof value.part.text === "string") {
    return value.part.text;
  }
  if (typeof value.content === "string") return value.content;
  if (Array.isArray(value.content)) return rawTextFromCliNode(value.content);
  if (typeof value.message?.content === "string") return value.message.content;
  if (Array.isArray(value.message?.content)) return rawTextFromCliNode(value.message.content);
  return "";
}

function textFromCliNode(value) {
  return stripThinkTags(rawTextFromCliNode(value));
}

/** Parses JSON, NDJSON event streams, or plain text emitted by official local CLIs. */
export function parseCliOutput(stdout) {
  const raw = String(stdout || "").trim();
  if (!raw) return { text: "", model: null };
  let model = null;
  const captureModel = (obj) => {
    if (obj && typeof obj === "object" && typeof obj.model === "string" && obj.model) {
      model = obj.model;
    }
  };

  try {
    const parsed = JSON.parse(raw);
    captureModel(parsed);
    const text = textFromCliNode(parsed);
    if (text) return { text, model };
    // Valid JSON object without extractable text (e.g. reasoning-only payload)
    return { text: "", model };
  } catch { /* fall through to NDJSON */ }

  const pieces = [];
  let parsedAny = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const event = JSON.parse(trimmed);
      parsedAny = true;
      captureModel(event);
      if (isReasoningType(event.type) || isReasoningType(event.part?.type)) continue;
      if (event.type === "text" || event.type === "result" || event.type === "assistant" || !event.type) {
        const piece = rawTextFromCliNode(event);
        if (piece) pieces.push(piece);
      }
    } catch { /* ignore non-JSON log lines */ }
  }
  if (parsedAny) return { text: stripThinkTags(pieces.join("")), model };
  return { text: stripThinkTags(raw), model };
}

function runExecFile(execImpl, file, args, options) {
  return new Promise((resolve, reject) => {
    execImpl(file, args, options, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function makeTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

function buildLocalHttpCandidates({ provider = "auto", model = null, env = {}, promptBytes = 0 }) {
  const validatedModel = validateModelName(model, provider || "auto");
  const candidates = [];

  const pushProvider = (name, explicitModel = null, includePaidOnly = false, includeFreeOnly = false) => {
    const spec = HTTP_PROVIDERS[name];
    const apiKey = cleanString(env?.[spec.envKey]);
    if (!apiKey) return;

    if (explicitModel) {
      const extraHeaders = name === "opencode"
        ? (cleanString(env?.OPENCODE_ORG_ID) ? { "x-opencode-org-id": cleanString(env.OPENCODE_ORG_ID) } : null)
        : (spec.extraHeaders || null);
      candidates.push({
        provider: name,
        wire: spec.wire,
        url: spec.url,
        apiKey,
        model: explicitModel,
        extraHeaders,
        skipReason: spec.maxPromptBytes && promptBytes > spec.maxPromptBytes ? "prompt_exceeds_24kb" : null
      });
      return;
    }

    if (name === "openrouter") {
      const paidModel = cleanString(env?.OPENROUTER_MODEL);
      if (!includeFreeOnly && paidModel && !isFreeOpenRouterModel(paidModel)) {
        candidates.push({
          provider: "openrouter",
          wire: spec.wire,
          url: spec.url,
          apiKey,
          model: paidModel,
          extraHeaders: spec.extraHeaders
        });
      }
      if (!includePaidOnly) {
        for (const m of spec.models) {
          candidates.push({
            provider: "openrouter_free",
            wire: spec.wire,
            url: spec.url,
            apiKey,
            model: m,
            extraHeaders: spec.extraHeaders
          });
        }
      }
      return;
    }

    if (name === "opencode") {
      const paidModel = cleanString(env?.OPENCODE_MODEL);
      const opencodeOrgId = cleanString(env?.OPENCODE_ORG_ID);
      const opencodeHeaders = opencodeOrgId ? { "x-opencode-org-id": opencodeOrgId } : null;
      if (!includeFreeOnly && paidModel && !isFreeOpenCodeModel(paidModel)) {
        candidates.push({
          provider: "opencode",
          wire: spec.wire,
          url: spec.url,
          apiKey,
          model: paidModel,
          extraHeaders: opencodeHeaders
        });
      }
      if (!includePaidOnly) {
        for (const m of spec.models) {
          candidates.push({
            provider: "opencode_free",
            wire: spec.wire,
            url: spec.url,
            apiKey,
            model: m,
            extraHeaders: opencodeHeaders
          });
        }
      }
      return;
    }

    for (const m of spec.models) {
      candidates.push({
        provider: name,
        wire: spec.wire,
        url: spec.url,
        apiKey,
        model: m,
        extraHeaders: spec.extraHeaders || null,
        skipReason: spec.maxPromptBytes && promptBytes > spec.maxPromptBytes ? "prompt_exceeds_24kb" : null
      });
    }
  };

  if (!provider || provider === "auto") {
    // Tier 1 Paid
    pushProvider("anthropic", validatedModel);
    pushProvider("openai", validatedModel);
    pushProvider("gemini", validatedModel);
    pushProvider("openrouter", validatedModel, true, false);
    pushProvider("opencode", validatedModel, true, false);
    // Tier 2 Free
    if (!validatedModel) {
      pushProvider("openrouter", null, false, true);
      pushProvider("opencode", null, false, true);
    }
    pushProvider("google", validatedModel);
    pushProvider("groq", validatedModel);
    pushProvider("mistral", validatedModel);
    return candidates;
  }

  if (!Object.hasOwn(HTTP_PROVIDERS, provider)) {
    throw makeError("unknown_provider", `Unknown AI provider "${provider}".`);
  }
  pushProvider(provider, validatedModel);
  return candidates;
}

async function callHttpProvider(candidate, { system, user }, { fetchImpl = fetch, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS } = {}) {
  const headers = {
    "content-type": "application/json",
    ...(candidate.extraHeaders || {})
  };
  let body;
  if (candidate.wire === "anthropic") {
    headers["x-api-key"] = candidate.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: candidate.model,
      max_tokens: 1024,
      output_config: { effort: "low" },
      system,
      messages: [{ role: "user", content: user }]
    };
  } else if (candidate.provider === "openai") {
    headers.authorization = `Bearer ${candidate.apiKey}`;
    body = {
      model: candidate.model,
      max_completion_tokens: 1024,
      reasoning_effort: "low",
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ]
    };
  } else {
    headers.authorization = `Bearer ${candidate.apiKey}`;
    body = {
      model: candidate.model,
      max_tokens: 450,
      temperature: 0.1,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ]
    };
  }

  const res = await fetchImpl(candidate.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: makeTimeoutSignal(timeoutMs)
  });

  if (!res.ok) {
    try { await res?.body?.cancel?.(); } catch { /* ignore */ }
    const err = new Error(`http_${res.status}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const content = extractAssistantContent(data, candidate.wire);
  if (!content || typeof content !== "string") {
    throw makeError("provider_response", "empty_assistant_content");
  }
  return content.slice(0, MAX_NOTE_CHARS);
}

/**
 * Creates a `suggestChecks` callback compatible with
 * `auditListing(input, { enableServerAi: true, suggestChecks })`.
 *
 * Supports:
 * - HTTP providers & cascade (`auto`, `anthropic`, `openai`, `gemini`,
 *   `openrouter`, `opencode`, `google`, `groq`, `mistral`)
 * - Unmodified official local CLI subscription runners (`gemini-cli`,
 *   `agy-cli`, `opencode-cli`) — strictly refused in hosted environments.
 */
export function createLocalSuggestChecksAdapter({
  provider = "auto",
  model = null,
  env = typeof process !== "undefined" ? process.env : {},
  fetchImpl = globalThis.fetch,
  execFileImpl = execFile,
  exists = existsSync,
  timeoutMs = null,
  isNodeRuntime,
  userAgent
} = {}) {
  const mode = cleanString(provider) || "auto";
  const isLocalCli = Object.hasOwn(LOCAL_CLI_PROVIDERS, mode);

  if (isLocalCli) {
    assertLocalCliAllowed(env, mode, { isNodeRuntime, userAgent });
    const spec = LOCAL_CLI_PROVIDERS[mode];
    const chosenModel = validateModelName(model || spec.defaultModel || null, mode);
    const binary = resolveCliBinary(mode, { env, exists });
    const cliTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : DEFAULT_CLI_TIMEOUT_MS;

    return async function suggestChecksLocalCli(rawReq) {
      assertLocalCliAllowed(env, mode, { isNodeRuntime, userAgent });
      const safeReq = sanitizeCheckRequest(rawReq);
      const { system, user } = buildTopicChecksPrompt(safeReq);
      const prompt = `${system}\n\nTopic payload:\n${user}`;
      const args = spec.buildArgs({ model: chosenModel, prompt });

      let out;
      try {
        out = await runExecFile(execFileImpl, binary, args, {
          shell: false,
          windowsHide: true,
          timeout: cliTimeout,
          maxBuffer: MAX_CLI_BUFFER,
          env
        });
      } catch (error) {
        if (error?.code === "ENOENT") {
          throw makeError("provider_unavailable", `Local CLI "${spec.binary}" was not found. Install the official ${spec.label} binary first.`);
        }
        if (error?.killed || error?.code === "ETIMEDOUT") {
          throw makeError("provider_timeout", `${spec.label} timed out.`);
        }
        const detail = String(error?.stderr || error?.message || "").replace(/\s+/g, " ").trim().slice(0, 240);
        throw makeError("provider_response", `${spec.label} failed${detail ? `: ${detail}` : "."}`);
      }

      const parsed = parseCliOutput(out.stdout);
      if (!parsed.text) {
        throw makeError("provider_response", `${spec.label} returned an empty response.`);
      }
      return parsed.text.slice(0, MAX_NOTE_CHARS);
    };
  }

  if (mode !== "auto" && !Object.hasOwn(HTTP_PROVIDERS, mode)) {
    throw makeError("unknown_provider", `Unknown AI provider "${mode}".`);
  }
  const validatedModel = validateModelName(model, mode);
  const httpTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : DEFAULT_HTTP_TIMEOUT_MS;

  return async function suggestChecksHttp(rawReq) {
    const safeReq = sanitizeCheckRequest(rawReq);
    const prompt = buildTopicChecksPrompt(safeReq);
    const promptBytes = utf8Bytes(prompt.system) + utf8Bytes(prompt.user);
    const candidates = buildLocalHttpCandidates({
      provider: mode,
      model: validatedModel,
      env,
      promptBytes
    });

    if (!candidates.length) {
      if (mode !== "auto") {
        const keyName = HTTP_PROVIDERS[mode].envKey;
        throw makeError("provider_unavailable", `Missing ${keyName} for provider "${mode}".`);
      }
      return null;
    }

    const errors = [];
    for (const candidate of candidates) {
      if (candidate.skipReason) continue;
      try {
        return await callHttpProvider(candidate, prompt, { fetchImpl, timeoutMs: httpTimeout });
      } catch (err) {
        errors.push(`${candidate.provider}/${candidate.model}: ${String(err?.message || err)}`);
      }
    }

    throw makeError("provider_exhausted", `All configured providers failed: ${errors.join(" | ")}`);
  };
}
