import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { auditListing } from "../ai-auditor/listing_auditor.mjs";
import worker, {
  ANTHROPIC_MESSAGES_URL,
  GEMINI_MODELS_URL,
  GEMINI_OPENAI_CHAT_URL,
  GOOGLE_FREE_MODELS,
  GROQ_CHAT_URL,
  MISTRAL_CHAT_URL,
  OPENAI_CHAT_URL,
  OPENCODE_CHAT_URL,
  OPENCODE_FREE_TEXT_MODELS,
  OPENCODE_FREE_VISION_MODELS,
  OPENROUTER_CHAT_URL,
  OPENROUTER_FREE_TEXT_MODELS,
  OPENROUTER_FREE_VISION_MODELS,
  OPENROUTER_REFERER,
  OPENROUTER_TITLE,
  WORKERS_AI_TEXT_MODELS,
  WORKERS_AI_VISION_MODELS,
  buildTextCascade,
  buildVisionCascade,
  extractAssistantContent,
  runTextAudit,
  runVisionAudit,
  stripClientKeys,
  stripThinkTags,
  verifyGeminiApiKey
} from "../ai-auditor/worker/worker.js";
import {
  CLI_MODEL_NAME_RE,
  createLocalSuggestChecksAdapter,
  isHostedEnvironment,
  parseCliOutput,
  resolveCliBinary,
  sanitizeCheckRequest
} from "../ai-auditor/local_providers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function jsonRes(body, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

const SAMPLE_TEXT_JSON = JSON.stringify({
  summary: "Check Act 16 and common parts denominator before deposit.",
  semanticTraps: [],
  missingDisclosures: ["Building permit"],
  negotiationPoints: ["Request net floor plan"]
});

const SAMPLE_VISION_JSON = JSON.stringify({
  conditionTier: "cosmetic",
  visualSignals: ["Dated kitchen cabinets"],
  redFlags: [],
  estimatedCapexNote: "Cosmetic kitchen refresh"
});

const SAMPLE_IMAGE = {
  mime: "image/jpeg",
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
};

// ============================================================================
// 1. Canonical 3-tier cascade construction & banned-model exclusion
// ============================================================================
test("Worker text & vision cascades follow exact 3-tier order, separate Gemini keys, and exclude banned slugs", () => {
  const fullEnv = {
    ANTHROPIC_API_KEY: "test-anthropic-key",
    OPENAI_API_KEY: "test-openai-key",
    GEMINI_API_KEY: "test-gemini-paid-key",
    OPENROUTER_API_KEY: "test-openrouter-key",
    OPENROUTER_MODEL: "anthropic/claude-sonnet-5.6",
    OPENCODE_API_KEY: "test-opencode-key",
    OPENCODE_MODEL: "deepseek-v4.1",
    GOOGLE_AI_API_KEY: "test-google-free-key",
    GROQ_API_KEY: "test-groq-key",
    MISTRAL_API_KEY: "test-mistral-key",
    AI: { run: async () => ({}) }
  };

  const textPlan = buildTextCascade(fullEnv, 1024);
  assert.deepEqual(
    textPlan.map((c) => `${c.tier}:${c.provider}:${c.model}`),
    [
      "paid:anthropic:claude-sonnet-5-6",
      "paid:openai:gpt-6.2-sol",
      "paid:gemini:gemini-4-neon",
      "paid:gemini:gemini-helium",
      "paid:openrouter:anthropic/claude-sonnet-5.6",
      "paid:opencode:deepseek-v4.1",
      "free:openrouter_free:z-ai/glm-5.3:free",
      "free:openrouter_free:prime-intellect/intellect-4:free",
      "free:openrouter_free:nvidia/nemotron-3.5-super-vl:free",
      "free:openrouter_free:particle-ai/particle-1:free",
      "free:openrouter_free:google/gemma-4-31b-it:free",
      "free:openrouter_free:recursive/flint-v1.1:free",
      "free:openrouter_free:openrouter/free",
      "free:opencode_free:deepseek-v4.1-flash-free",
      "free:opencode_free:hy4-flash-free",
      "free:opencode_free:flint-v1.1-free",
      "free:google_free:gemini-helium",
      "free:google_free:gemini-3.8-flash",
      "free:google_free:gemini-3.6-flash",
      "free:groq_free:qwen/qwen3.8-27b",
      "free:mistral_free:mistral-small-latest",
      "workers_ai:workers_ai:@cf/qwen/qwen3.8-27b",
      "workers_ai:workers_ai:@cf/google/gemma-4-26b-a4b-it",
      "workers_ai:workers_ai:@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "workers_ai:workers_ai:@cf/meta/llama-3.1-8b-instruct-fast"
    ]
  );

  // OpenCode org header is NOT sent unless OPENCODE_ORG_ID is explicitly provided
  const paidOpencodeNoOrg = textPlan.find((c) => c.provider === "opencode");
  assert.equal(paidOpencodeNoOrg.extraHeaders, undefined);

  const withExplicitOrg = buildTextCascade({
    OPENCODE_API_KEY: "test-opencode-key",
    OPENCODE_MODEL: "deepseek-v4.1",
    OPENCODE_ORG_ID: "org_fixture_explicit_01"
  });
  assert.equal(withExplicitOrg[0].extraHeaders?.["x-opencode-org-id"], "org_fixture_explicit_01");
  assert.equal(withExplicitOrg[1].extraHeaders?.["x-opencode-org-id"], "org_fixture_explicit_01");

  // Vision cascade omits text-only Groq and Mistral
  const visionPlan = buildVisionCascade(fullEnv);
  assert.deepEqual(
    visionPlan.map((c) => `${c.tier}:${c.provider}:${c.model}`),
    [
      "paid:anthropic:claude-sonnet-5-6",
      "paid:openai:gpt-6.2-sol",
      "paid:gemini:gemini-4-neon",
      "paid:gemini:gemini-helium",
      "paid:openrouter:anthropic/claude-sonnet-5.6",
      "paid:opencode:deepseek-v4.1",
      "free:openrouter_free:nvidia/nemotron-3.5-super-vl:free",
      "free:openrouter_free:particle-ai/particle-1:free",
      "free:openrouter_free:google/gemma-4-31b-it:free",
      "free:opencode_free:nemotron-3.5-super-vl-free",
      "free:google_free:gemini-helium",
      "free:google_free:gemini-3.8-flash",
      "free:google_free:gemini-3.6-flash",
      "workers_ai:workers_ai:@cf/meta/llama-4-scout-17b-16e-instruct",
      "workers_ai:workers_ai:@cf/google/gemma-3-12b-it"
    ]
  );

  // Strict separation of GEMINI_API_KEY vs GOOGLE_AI_API_KEY
  const paidOnly = buildTextCascade({ GEMINI_API_KEY: "paid-only" });
  assert.deepEqual(paidOnly.map((c) => c.provider), ["gemini", "gemini"]);
  assert.ok(paidOnly.every((c) => c.apiKey === "paid-only"));

  const freeOnly = buildTextCascade({ GOOGLE_AI_API_KEY: "free-only" });
  assert.deepEqual(freeOnly.map((c) => c.provider), ["google_free", "google_free", "google_free"]);
  assert.ok(freeOnly.every((c) => c.apiKey === "free-only"));

  // Free OPENROUTER_MODEL / OPENCODE_MODEL must NOT enter Tier 1 Paid
  const freeSlugsAsEnv = buildTextCascade({
    OPENROUTER_API_KEY: "or-k",
    OPENROUTER_MODEL: "z-ai/glm-5.3:free",
    OPENCODE_API_KEY: "oc-k",
    OPENCODE_MODEL: "deepseek-v4.1-flash-free"
  });
  assert.equal(freeSlugsAsEnv.some((c) => c.tier === "paid"), false);

  // Banned slugs must NEVER appear in cascades or implementation files
  const banned = [
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "~z-ai/glm-latest:free",
    "~recursive/flint-latest:free",
    "nvidia/nemotron-3-super-120b-a12b:free",
    "google/gemini-2.5-flash"
  ];
  const allModels = [
    ...OPENROUTER_FREE_TEXT_MODELS,
    ...OPENROUTER_FREE_VISION_MODELS,
    ...OPENCODE_FREE_TEXT_MODELS,
    ...OPENCODE_FREE_VISION_MODELS,
    ...GOOGLE_FREE_MODELS,
    ...WORKERS_AI_TEXT_MODELS,
    ...WORKERS_AI_VISION_MODELS
  ];
  const workerSrc = fs.readFileSync(path.join(ROOT, "ai-auditor/worker/worker.js"), "utf8");
  const localSrc = fs.readFileSync(path.join(ROOT, "ai-auditor/local_providers.mjs"), "utf8");
  for (const slug of banned) {
    assert.equal(allModels.includes(slug), false, `Banned slug in model list: ${slug}`);
    assert.equal(workerSrc.includes(slug), false, `Banned slug in worker.js: ${slug}`);
    assert.equal(localSrc.includes(slug), false, `Banned slug in local_providers.mjs: ${slug}`);
  }
});

// ============================================================================
// 2. Worker Text failover across HTTP 403 (OpenCode), 429, 402, 5xx, network, timeout, empty/invalid
// ============================================================================
test("runTextAudit cascades cleanly across Tier 1 -> Tier 2 (403/429/402/5xx/network/timeout/invalid) -> Tier 3 Workers AI", async () => {
  const seenCalls = [];
  const workersAiCalls = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seenCalls.push({ url, model: body.model, headers: init.headers });

    if (url === ANTHROPIC_MESSAGES_URL) {
      assert.equal(body.temperature, undefined, "Anthropic claude-sonnet-5-6 must omit temperature");
      assert.ok(body.max_tokens >= 512, `Anthropic max_tokens must be >= 512, got ${body.max_tokens}`);
      assert.equal(body.output_config?.effort, "low");
      return jsonRes({ error: { type: "billing_error" } }, 402);
    }
    if (url === OPENAI_CHAT_URL) {
      assert.equal(body.temperature, undefined, "OpenAI gpt-6.2-sol must omit temperature");
      assert.equal(body.max_tokens, undefined, "OpenAI gpt-6.2-sol must not send max_tokens");
      assert.ok(body.max_completion_tokens >= 512, `OpenAI max_completion_tokens must be >= 512, got ${body.max_completion_tokens}`);
      assert.equal(body.reasoning_effort, "low");
      return jsonRes({ error: { message: "rate_limited" } }, 429);
    }
    if (url === GEMINI_OPENAI_CHAT_URL && init.headers.authorization === "Bearer paid-gem-key") {
      if (body.model === "gemini-4-neon") {
        throw new Error("ECONNRESET network failure");
      }
      return jsonRes({ error: "internal" }, 503);
    }
    if (url === OPENROUTER_CHAT_URL) {
      assert.equal(init.headers["HTTP-Referer"], OPENROUTER_REFERER);
      assert.equal(init.headers["X-Title"], OPENROUTER_TITLE);
      if (body.model === "z-ai/glm-5.3:free") return jsonRes({ error: "rate_limited" }, 429);
      if (body.model === "prime-intellect/intellect-4:free") {
        const timeoutErr = new Error("The operation was aborted due to timeout");
        timeoutErr.name = "TimeoutError";
        throw timeoutErr;
      }
      if (body.model === "nvidia/nemotron-3.5-super-vl:free") return new Response("<html>502</html>", { status: 502 });
      if (body.model === "particle-ai/particle-1:free") return new Response("not-json-at-all", { status: 200 });
      if (body.model === "google/gemma-4-31b-it:free") {
        // Reasoning-only content with empty message.content MUST cascade and never leak
        return jsonRes({
          choices: [{ message: { content: "", reasoning_content: "SECRET_INTERNAL_THOUGHT" } }]
        });
      }
      if (body.model === "recursive/flint-v1.1:free") {
        return jsonRes({ choices: [{ message: { content: "plain prose without json" } }] });
      }
      return jsonRes({ error: "upstream_error" }, 500);
    }
    if (url === OPENCODE_CHAT_URL) {
      assert.equal(init.headers["x-opencode-org-id"], undefined, "x-opencode-org-id must be omitted when env.OPENCODE_ORG_ID is unset");
      return jsonRes(
        { error: { type: "FreeTierError", message: "Free-tier chat models require OpenCode" } },
        403
      );
    }
    if (url === GEMINI_OPENAI_CHAT_URL && init.headers.authorization === "Bearer free-google-key") {
      return jsonRes({ error: "quota_exceeded" }, 429);
    }
    if (url === GROQ_CHAT_URL) {
      return jsonRes({ error: "overload" }, 503);
    }
    if (url === MISTRAL_CHAT_URL) {
      return jsonRes({ error: "payment_required" }, 402);
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const env = {
    ANTHROPIC_API_KEY: "anth-key",
    OPENAI_API_KEY: "oa-key",
    GEMINI_API_KEY: "paid-gem-key",
    OPENROUTER_API_KEY: "or-key",
    OPENCODE_API_KEY: "oc-key",
    GOOGLE_AI_API_KEY: "free-google-key",
    GROQ_API_KEY: "groq-key",
    MISTRAL_API_KEY: "mistral-key",
    AI: {
      async run(model) {
        workersAiCalls.push(model);
        if (model === "@cf/qwen/qwen3.8-27b") {
          // Workers AI reasoning-only response cascades to next Workers AI model
          return { choices: [{ message: { content: "", reasoning_content: "DO_NOT_LEAK_WORKERS_AI" } }] };
        }
        return {
          choices: [{ message: { content: SAMPLE_TEXT_JSON, reasoning_content: "HIDDEN_REASONING" } }]
        };
      }
    }
  };

  const res = await runTextAudit(
    env,
    { country: "BG", text: "Продава ателие 80 кв.м с общи части" },
    [{ id: "atelier_status" }],
    { conditionTier: "shell_and_core" },
    { fetchImpl: mockFetch, timeoutMs: 2000 }
  );

  assert.equal(res.ok, true);
  assert.equal(res.tier, "workers_ai");
  assert.equal(res.provider, "workers_ai");
  assert.equal(res.model, "@cf/google/gemma-4-26b-a4b-it");
  assert.equal(res.parsed.summary, "Check Act 16 and common parts denominator before deposit.");
  assert.equal(JSON.stringify(res).includes("SECRET_INTERNAL_THOUGHT"), false);
  assert.equal(JSON.stringify(res).includes("DO_NOT_LEAK_WORKERS_AI"), false);
  assert.equal(JSON.stringify(res).includes("HIDDEN_REASONING"), false);

  // Confirm OpenCode 403 FreeTierError was encountered and cascaded cleanly
  const opencodeAttempts = res.attempts.filter((a) => a.provider === "opencode_free");
  assert.equal(opencodeAttempts.length, 3);
  assert.ok(opencodeAttempts.every((a) => a.status === 403 && a.error.includes("FreeTierError")));

  // Confirm Groq ran for short prompt, and Workers AI tried Qwen 3.8 then Gemma 4
  assert.ok(seenCalls.some((c) => c.url === GROQ_CHAT_URL && c.model === "qwen/qwen3.8-27b"));
  assert.ok(seenCalls.some((c) => c.url === MISTRAL_CHAT_URL && c.model === "mistral-small-latest"));
  assert.deepEqual(workersAiCalls, ["@cf/qwen/qwen3.8-27b", "@cf/google/gemma-4-26b-a4b-it"]);
});

test("runTextAudit skips Groq when prompt exceeds 24 KB and falls through to Mistral", async () => {
  const calledUrls = [];
  const mockFetch = async (url) => {
    calledUrls.push(url);
    if (url === MISTRAL_CHAT_URL) {
      return jsonRes({ choices: [{ message: { content: SAMPLE_TEXT_JSON } }] });
    }
    throw new Error(`Unexpected call to ${url}`);
  };

  // Multi-byte Cyrillic text (~24,000 chars -> ~45 KB UTF-8, strictly > 24 KB)
  const hugeListingText = "Апартамент с общи части ".repeat(1100);
  const res = await runTextAudit(
    { GROQ_API_KEY: "groq-key", MISTRAL_API_KEY: "mistral-key" },
    { country: "BG", text: hugeListingText },
    [],
    { conditionTier: "unknown_inspect" },
    { fetchImpl: mockFetch }
  );

  assert.equal(res.ok, true);
  assert.equal(res.provider, "mistral_free");
  assert.equal(res.model, "mistral-small-latest");
  assert.equal(calledUrls.includes(GROQ_CHAT_URL), false, "Groq must be skipped when prompt > 24 KB");
  const groqAttempt = res.attempts.find((a) => a.provider === "groq_free");
  assert.equal(groqAttempt?.skipped, true);
  assert.equal(groqAttempt?.reason, "prompt_exceeds_24kb");
});

// ============================================================================
// 3. Worker Vision 3-tier cascade & failover (incl. Anthropic base64 + OpenCode 403)
// ============================================================================
test("runVisionAudit cascades Paid (Anthropic/OpenAI/Gemini) -> Free (OpenRouter/OpenCode 403/Google) -> Workers AI", async () => {
  const visionCalls = [];
  const cfVisionCalls = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    visionCalls.push({ url, model: body.model, body, headers: init.headers });

    if (url === ANTHROPIC_MESSAGES_URL) {
      assert.equal(body.temperature, undefined, "Anthropic vision must omit temperature");
      assert.ok(body.max_tokens >= 512, `Anthropic vision max_tokens must be >= 512, got ${body.max_tokens}`);
      assert.equal(body.output_config?.effort, "low");
      // Verify Anthropic native base64 image block
      const imgBlock = body.messages[0].content[0];
      assert.equal(imgBlock.type, "image");
      assert.equal(imgBlock.source.type, "base64");
      assert.equal(imgBlock.source.media_type, "image/jpeg");
      return jsonRes({ error: { type: "overloaded_error" } }, 529);
    }
    if (url === OPENAI_CHAT_URL) {
      assert.equal(body.temperature, undefined, "OpenAI vision must omit temperature");
      assert.equal(body.max_tokens, undefined, "OpenAI vision must not send max_tokens");
      assert.ok(body.max_completion_tokens >= 512, `OpenAI vision max_completion_tokens must be >= 512, got ${body.max_completion_tokens}`);
      assert.equal(body.reasoning_effort, "low");
      return jsonRes({ error: "insufficient_quota" }, 402);
    }
    if (url === GEMINI_OPENAI_CHAT_URL && init.headers.authorization === "Bearer gem-paid") {
      return jsonRes({ error: "rate_limit" }, 429);
    }
    if (url === OPENROUTER_CHAT_URL) {
      assert.equal(init.headers["HTTP-Referer"], OPENROUTER_REFERER);
      assert.equal(init.headers["X-Title"], OPENROUTER_TITLE);
      return jsonRes({ error: "unavailable" }, 503);
    }
    if (url === OPENCODE_CHAT_URL) {
      return jsonRes({ error: { type: "FreeTierError" } }, 403);
    }
    if (url === GEMINI_OPENAI_CHAT_URL && init.headers.authorization === "Bearer google-free") {
      return jsonRes({ choices: [{ message: { content: null, reasoning_content: "NEVER_LEAK_VISION" } }] });
    }
    throw new Error(`Unexpected vision URL: ${url}`);
  };

  const env = {
    ANTHROPIC_API_KEY: "anth-k",
    OPENAI_API_KEY: "oa-k",
    GEMINI_API_KEY: "gem-paid",
    OPENROUTER_API_KEY: "or-k",
    OPENCODE_API_KEY: "oc-k",
    GOOGLE_AI_API_KEY: "google-free",
    GROQ_API_KEY: "groq-k",
    MISTRAL_API_KEY: "mistral-k",
    AI: {
      async run(model) {
        cfVisionCalls.push(model);
        if (model === "@cf/meta/llama-4-scout-17b-16e-instruct") {
          throw new Error("scout_unavailable");
        }
        return { response: SAMPLE_VISION_JSON };
      }
    }
  };

  const res = await runVisionAudit(env, SAMPLE_IMAGE, { fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.provider, "workers_ai");
  assert.equal(res.model, "@cf/google/gemma-3-12b-it");
  assert.equal(res.audit.conditionTier, "cosmetic");
  assert.equal(JSON.stringify(res).includes("NEVER_LEAK_VISION"), false);

  // Confirm exact vision HTTP call order and exclusion of Groq/Mistral
  assert.deepEqual(
    visionCalls.map((c) => c.model),
    [
      "claude-sonnet-5-6",
      "gpt-6.2-sol",
      "gemini-4-neon",
      "gemini-helium",
      "nvidia/nemotron-3.5-super-vl:free",
      "particle-ai/particle-1:free",
      "google/gemma-4-31b-it:free",
      "nemotron-3.5-super-vl-free",
      "gemini-helium",
      "gemini-3.8-flash",
      "gemini-3.6-flash"
    ]
  );
  assert.deepEqual(cfVisionCalls, [
    "@cf/meta/llama-4-scout-17b-16e-instruct",
    "@cf/google/gemma-3-12b-it"
  ]);
});

// ============================================================================
// 4. Client key stripping (Worker + listing_auditor) & Worker HTTP fetch handler
// ============================================================================
test("stripClientKeys and Worker /audit strip all provider API keys and never accept client credentials", async () => {
  const payload = {
    country: "BG",
    text: "Продава се със статут на ателие 85 кв.м",
    apiKey: "k1",
    geminiApiKey: "k2",
    openrouterApiKey: "k3",
    opencodeApiKey: "k4",
    googleAiApiKey: "k5",
    anthropicApiKey: "k6",
    openaiApiKey: "k7",
    groqApiKey: "k8",
    mistralApiKey: "k9",
    nested: { openrouterApiKey: "k10", keep: "ok" },
    items: [
      { openrouterApiKey: "k11", label: "keep-array-obj" },
      [{ geminiApiKey: "k12", ok: true }]
    ]
  };

  const { sanitized, strippedFields } = stripClientKeys(payload);
  for (const field of [
    "apiKey",
    "geminiApiKey",
    "openrouterApiKey",
    "opencodeApiKey",
    "googleAiApiKey",
    "anthropicApiKey",
    "openaiApiKey",
    "groqApiKey",
    "mistralApiKey",
    "nested.openrouterApiKey",
    "items[0].openrouterApiKey",
    "items[1][0].geminiApiKey"
  ]) {
    assert.ok(strippedFields.includes(field), `Expected ${field} to be stripped`);
  }
  assert.equal(sanitized.nested.keep, "ok");
  assert.equal(sanitized.items[0].label, "keep-array-obj");
  assert.equal("openrouterApiKey" in sanitized.items[0], false);
  assert.equal(sanitized.items[1][0].ok, true);
  assert.equal("geminiApiKey" in sanitized.items[1][0], false);
  assert.equal("openrouterApiKey" in sanitized, false);
  assert.equal("openrouterApiKey" in sanitized.nested, false);

  // Also verify listing_auditor.mjs detects & strips every new provider key field
  for (const field of [
    "openrouterApiKey",
    "opencodeApiKey",
    "googleAiApiKey",
    "anthropicApiKey",
    "openaiApiKey",
    "groqApiKey",
    "mistralApiKey"
  ]) {
    const audit = await auditListing({
      countryCode: "BG",
      descriptionText: "Продава ателие",
      [field]: "client-supplied-value"
    });
    assert.equal(audit.clientKeyRejected, true, `auditListing must flag ${field}`);
  }

  // End-to-end Worker POST /audit with OpenRouter free only (no env.AI binding)
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, OPENROUTER_CHAT_URL);
    assert.equal(init.headers.authorization, "Bearer server-or-key");
    const sent = init.body;
    assert.equal(sent.includes("k3"), false, "Stripped client key must never reach upstream");
    return jsonRes({ choices: [{ message: { content: SAMPLE_TEXT_JSON } }] });
  };
  try {
    const req = new Request("https://auditor.example/audit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    const res = await worker.fetch(req, { OPENROUTER_API_KEY: "server-or-key" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.zeroUserKeys, true);
    assert.equal(body.inferenceMode, "multi_provider_live");
    assert.deepEqual(body.modelsExecuted, ["z-ai/glm-5.3:free"]);
    assert.equal(body.providersExecuted[0].provider, "openrouter_free");
    assert.ok(body.strippedClientKeyFields.includes("openrouterApiKey"));
    assert.ok(body.strippedClientKeyFields.includes("opencodeApiKey"));
    assert.ok(body.strippedClientKeyFields.includes("googleAiApiKey"));
    assert.ok(body.strippedClientKeyFields.includes("anthropicApiKey"));
    assert.ok(body.strippedClientKeyFields.includes("openaiApiKey"));
    assert.ok(body.strippedClientKeyFields.includes("groqApiKey"));
    assert.ok(body.strippedClientKeyFields.includes("mistralApiKey"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ============================================================================
// 5. verifyGeminiApiKey uses x-goog-api-key header ONLY (never ?key=)
// ============================================================================
test("verifyGeminiApiKey validates via x-goog-api-key header ONLY and never uses ?key= query param", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return jsonRes({
      models: [{ name: "models/gemini-4-neon" }, { name: "models/gemini-helium" }]
    });
  };

  const fixtureKey = "fixture-gemini-header-check-01";
  const okRes = await verifyGeminiApiKey(fixtureKey, mockFetch);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.modelCount, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, GEMINI_MODELS_URL);
  assert.equal(calls[0].url.includes("?key="), false, "Must NEVER pass ?key= in URL");
  assert.equal(calls[0].url.includes(fixtureKey), false, "Must NEVER embed key in URL");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers["x-goog-api-key"], fixtureKey);

  // Rejects HTTP 403 cleanly
  const denied = await verifyGeminiApiKey(fixtureKey, async () => jsonRes({ error: "denied" }, 403));
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);

  // Redacts key if fetch error message includes it
  const netErr = await verifyGeminiApiKey(fixtureKey, async () => {
    throw new Error(`failed for ${fixtureKey}`);
  });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.error.includes(fixtureKey), false);

  // Rejects empty/whitespace key without calling fetch
  let called = false;
  const bad = await verifyGeminiApiKey("   ", async () => {
    called = true;
    return jsonRes({});
  });
  assert.equal(bad.ok, false);
  assert.equal(called, false);
});

// ============================================================================
// 6. reasoning_content suppression across OpenAI, Anthropic, Workers AI, and CLI output
// ============================================================================
test("extractAssistantContent and parseCliOutput read ONLY message.content/text and never leak reasoning_content", () => {
  // OpenAI-compatible with both content and reasoning_content
  const oaiBoth = extractAssistantContent({
    choices: [{ message: { content: "{\"ok\":true}", reasoning_content: "chain-of-thought-secret" } }]
  });
  assert.equal(oaiBoth, "{\"ok\":true}");
  assert.equal(oaiBoth.includes("chain-of-thought-secret"), false);

  // OpenAI-compatible with ONLY reasoning_content
  const oaiReasoningOnly = extractAssistantContent({
    choices: [{ message: { content: "", reasoning_content: "chain-of-thought-secret" } }]
  });
  assert.equal(oaiReasoningOnly, "");

  // OpenAI-compatible multipart content with thinking part
  const oaiParts = extractAssistantContent({
    choices: [
      {
        message: {
          content: [
            { type: "thinking", text: "hidden thinking" },
            { type: "text", text: "visible answer" }
          ]
        }
      }
    ]
  });
  assert.equal(oaiParts, "visible answer");

  // Anthropic thinking + text blocks
  const anth = extractAssistantContent(
    {
      content: [
        { type: "thinking", thinking: "hidden claude thoughts" },
        { type: "text", text: "{\"summary\":\"clean\"}" }
      ]
    },
    "anthropic"
  );
  assert.equal(anth, "{\"summary\":\"clean\"}");

  // Local CLI JSON/NDJSON ignores reasoning events, part.type reasoning/thinking/thought, and <think> tags
  const cliNdjson = [
    JSON.stringify({ type: "reasoning", text: "secret cli thought" }),
    JSON.stringify({ type: "text", part: { type: "reasoning", text: "secret reasoning part" } }),
    JSON.stringify({ type: "text", part: { type: "thinking", text: "secret thinking part" } }),
    JSON.stringify({ type: "text", part: { type: "redacted_thinking", text: "secret redacted part" } }),
    JSON.stringify({ type: "text", part: { type: "thought", text: "secret thought part" } }),
    JSON.stringify({ type: "text", part: { type: "text", text: "<think>cross-chunk " }, model: "deepseek-v4.1-flash-free" }),
    JSON.stringify({ type: "text", part: { type: "text", text: "secret</think>Check parcel extract." } }),
    JSON.stringify({ type: "result", text: " Confirm Act 16." })
  ].join("\n");
  const parsedCli = parseCliOutput(cliNdjson);
  assert.equal(parsedCli.text, "Check parcel extract. Confirm Act 16.");
  assert.equal(parsedCli.text.includes("secret"), false);
  assert.equal(parsedCli.model, "deepseek-v4.1-flash-free");

  // Single JSON CLI output with reasoning part or thought-only <think> returns empty string
  assert.equal(
    parseCliOutput(JSON.stringify({ part: { type: "reasoning", text: "do not leak" } })).text,
    ""
  );
  assert.equal(
    parseCliOutput(JSON.stringify({ response: "<think>{\"leaked\":true}</think>" })).text,
    ""
  );
  assert.equal(
    parseCliOutput(JSON.stringify({ response: "<THINK>unclosed thought {\"leaked\":true}" })).text,
    ""
  );
});

test("Inline <think>...</think> blocks are stripped and thought-only responses cascade cleanly", async () => {
  assert.equal(
    stripThinkTags("<think>{\"summary\":\"LEAKED\"}</think>\n{\"summary\":\"REAL\"}"),
    "{\"summary\":\"REAL\"}"
  );
  assert.equal(stripThinkTags("<think>{\"summary\":\"ONLY_THINK\"}</think>"), "");
  assert.equal(stripThinkTags("<THINK>unclosed trailing {\"summary\":\"LEAKED\"}"), "");

  const seenModels = [];
  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seenModels.push(body.model);
    if (body.model === "z-ai/glm-5.3:free") {
      // Closed thought-only JSON inside <think> MUST cascade, NEVER return leaked JSON
      return jsonRes({
        choices: [{ message: { content: "<think>{\"summary\":\"LEAKED_CLOSED\"}</think>" } }]
      });
    }
    if (body.model === "prime-intellect/intellect-4:free") {
      // Unclosed trailing <think> with JSON MUST cascade
      return jsonRes({
        choices: [{ message: { content: "<think>working... {\"summary\":\"LEAKED_UNCLOSED\"}" } }]
      });
    }
    if (body.model === "nvidia/nemotron-3.5-super-vl:free") {
      // Mixed <think> + real JSON MUST strip <think> and return only real JSON
      return jsonRes({
        choices: [{ message: { content: `<think>{"summary":"IGNORED_THOUGHT"}</think>\n${SAMPLE_TEXT_JSON}` } }]
      });
    }
    throw new Error(`Unexpected model ${body.model}`);
  };

  const res = await runTextAudit(
    { OPENROUTER_API_KEY: "or-think-test" },
    { country: "BG", text: "Продава имот със статут на ателие" },
    [{ id: "atelier_status" }],
    { conditionTier: "shell_and_core" },
    { fetchImpl: mockFetch }
  );

  assert.equal(res.ok, true);
  assert.equal(res.model, "nvidia/nemotron-3.5-super-vl:free");
  assert.equal(res.parsed.summary, "Check Act 16 and common parts denominator before deposit.");
  assert.equal(JSON.stringify(res).includes("LEAKED"), false);
  assert.equal(JSON.stringify(res).includes("IGNORED_THOUGHT"), false);
  assert.deepEqual(seenModels, [
    "z-ai/glm-5.3:free",
    "prime-intellect/intellect-4:free",
    "nvidia/nemotron-3.5-super-vl:free"
  ]);
});

// ============================================================================
// 7. Portable local providers: topic-ID privacy boundary, HTTP cascade, fixed-arg execFile, hosted refusal
// ============================================================================
test("createLocalSuggestChecksAdapter preserves strict topic-ID-only privacy boundary in auditListing and HTTP cascade", async () => {
  const sentBodies = [];
  const mockFetch = async (url, init) => {
    sentBodies.push({ url, headers: init.headers, body: init.body });
    if (url === OPENROUTER_CHAT_URL) {
      return jsonRes({ error: "rate_limited" }, 429);
    }
    if (url === OPENCODE_CHAT_URL) {
      return jsonRes({ error: { type: "FreeTierError" } }, 403);
    }
    if (url === GEMINI_OPENAI_CHAT_URL) {
      assert.equal(init.headers.authorization, "Bearer free-google-key");
      return jsonRes({
        choices: [
          {
            message: {
              reasoning_content: "NEVER_SHOW_THIS",
              content: "- Request registered use extract.\n- Verify net floor area plan."
            }
          }
        ]
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const suggestChecks = createLocalSuggestChecksAdapter({
    provider: "auto",
    env: {
      OPENROUTER_API_KEY: "or-local-key",
      OPENCODE_API_KEY: "oc-local-key",
      GOOGLE_AI_API_KEY: "free-google-key"
    },
    fetchImpl: mockFetch
  });

  const audit = await auditListing(
    {
      url: "https://www.imot.bg/obiava-secret-12345",
      countryCode: "BG",
      askingEur: 245000,
      areaSqm: 92,
      address: "14 Vitosha Blvd, Sofia",
      descriptionText: "Продава имот със статут на ателие с 16% общи части. Contact broker@agency.bg or +359888999000."
    },
    { enableServerAi: true, suggestChecks }
  );

  assert.equal(audit.aiProvider, "host_adapter");
  assert.equal(audit.aiNotes, "- Request registered use extract.\n- Verify net floor area plan.");
  assert.equal(audit.aiNotes.includes("NEVER_SHOW_THIS"), false);

  // Confirm ZERO raw listing text, contacts, links, or monetary inputs were sent
  assert.ok(sentBodies.length >= 3);
  for (const req of sentBodies) {
    assert.equal(req.body.includes("broker@agency.bg"), false);
    assert.equal(req.body.includes("359888999000"), false);
    assert.equal(req.body.includes("obiava-secret-12345"), false);
    assert.equal(req.body.includes("245000"), false);
    assert.equal(req.body.includes("Vitosha"), false);
    assert.equal(req.body.includes("Продава"), false);
    assert.ok(req.body.includes("atelier_status"));
    assert.ok(req.body.includes("gross_vs_net_haircut"));
  }

  // Direct call sanitization defense-in-depth
  const clean = sanitizeCheckRequest({
    countryCode: "bg",
    topics: ["atelier_status", "BAD TOPIC; DROP TABLE", "atelier_status"],
    condition: "shell_and_core",
    descriptionText: "raw secret",
    askingEur: 999999,
    email: "private@example.com"
  });
  assert.deepEqual(clean, {
    countryCode: "BG",
    topics: ["atelier_status"],
    condition: "shell_and_core"
  });
});

test("Local CLI subscription runners use fixed-arg execFile with shell:false, strict model regex, and JSON/NDJSON parsing", async () => {
  // Model regex checks
  assert.equal(CLI_MODEL_NAME_RE.test("opencode/deepseek-v4.1-flash-free"), true);
  assert.equal(CLI_MODEL_NAME_RE.test("gemini-4-neon"), true);
  assert.equal(CLI_MODEL_NAME_RE.test("z-ai/glm-5.3:free"), true);
  assert.equal(CLI_MODEL_NAME_RE.test("--injected-flag"), false);
  assert.equal(CLI_MODEL_NAME_RE.test("model;rm -rf /"), false);
  assert.equal(CLI_MODEL_NAME_RE.test("model $(whoami)"), false);
  assert.equal(CLI_MODEL_NAME_RE.test("a".repeat(201)), false);

  const cliCases = [
    {
      provider: "opencode-cli",
      model: "opencode/deepseek-v4.1-flash-free",
      expectedBin: "/mock-home/.opencode/bin/opencode",
      existsPath: "/mock-home/.opencode/bin/opencode",
      stdout: `${JSON.stringify({ type: "text", part: { text: "Check Bulgarian cadastre." } })}\n`,
      checkArgs: (args) => {
        assert.deepEqual(args.slice(0, 7), [
          "run", "--format", "json", "--archived",
          "--model", "opencode/deepseek-v4.1-flash-free", "--"
        ]);
        assert.equal(args.length, 8);
      }
    },
    {
      provider: "agy-cli",
      model: "gemini-4-neon",
      expectedBin: "/mock-home/.local/bin/agy",
      existsPath: "/mock-home/.local/bin/agy",
      stdout: JSON.stringify({ response: "Verify Act 16 and energy certificate." }),
      checkArgs: (args) => {
        assert.deepEqual(args.slice(0, 6), [
          "--print", "--output-format", "json", "--disable-slash-commands",
          "--model", "gemini-4-neon"
        ]);
        assert.equal(args[6], "--");
        assert.equal(args.length, 8);
      }
    },
    {
      provider: "gemini-cli",
      model: "gemini-helium",
      expectedBin: "gemini",
      existsPath: null,
      stdout: JSON.stringify({ result: "Verify registered use and common-parts share." }),
      checkArgs: (args) => {
        assert.deepEqual(args.slice(0, 4), [
          "--output-format", "json", "--model", "gemini-helium"
        ]);
        assert.ok(args[4].startsWith("--prompt="));
        assert.equal(args.length, 5);
      }
    }
  ];

  for (const tc of cliCases) {
    const execCalls = [];
    const fakeExecFile = (file, args, options, cb) => {
      execCalls.push({ file, args, options });
      cb(null, tc.stdout, "");
    };
    const fakeExists = (p) => Boolean(tc.existsPath && p === tc.existsPath);
    const localEnv = { HOME: "/mock-home" };

    assert.equal(resolveCliBinary(tc.provider, { env: localEnv, exists: fakeExists }), tc.expectedBin);

    const adapter = createLocalSuggestChecksAdapter({
      provider: tc.provider,
      model: tc.model,
      env: localEnv,
      execFileImpl: fakeExecFile,
      exists: fakeExists
    });

    const out = await auditListing(
      {
        countryCode: "BG",
        askingEur: 180000,
        descriptionText: "Продава имот със статут на ателие 80 кв.м. Call +359888111222."
      },
      { enableServerAi: true, suggestChecks: adapter }
    );

    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].file, tc.expectedBin);
    assert.equal(execCalls[0].options.shell, false, `${tc.provider} must set shell: false`);
    tc.checkArgs(execCalls[0].args);
    // Privacy check on CLI prompt
    const promptArg = execCalls[0].args.at(-1);
    assert.equal(promptArg.includes("180000"), false);
    assert.equal(promptArg.includes("359888111222"), false);
    assert.ok(promptArg.includes("atelier_status"));
    assert.ok(out.aiNotes.length > 10);
  }

  // Invalid model name is rejected before execFile is ever called
  assert.throws(
    () => createLocalSuggestChecksAdapter({
      provider: "gemini-cli",
      model: "gemini-helium; echo pwned",
      env: { HOME: "/mock-home" }
    }),
    (err) => err.code === "invalid_model"
  );
});

test("Local CLI runners are strictly refused in hosted environments (VERCEL, CF_PAGES, REALTY_HOSTED, Cloudflare-Workers, non-Node)", () => {
  const hostedEnvs = [
    { label: "VERCEL=1", env: { VERCEL: "1" }, opts: {} },
    { label: "CF_PAGES=1", env: { CF_PAGES: "1" }, opts: {} },
    { label: "REALTY_HOSTED=1", env: { REALTY_HOSTED: "1" }, opts: {} },
    { label: "Cloudflare-Workers navigator", env: {}, opts: { userAgent: "Cloudflare-Workers" } },
    { label: "non-Node runtime", env: {}, opts: { isNodeRuntime: false } }
  ];

  for (const { label, env, opts } of hostedEnvs) {
    assert.equal(isHostedEnvironment(env, opts), true, `Expected hosted=true for ${label}`);
    for (const provider of ["gemini-cli", "agy-cli", "opencode-cli"]) {
      let execCalled = false;
      assert.throws(
        () => createLocalSuggestChecksAdapter({
          provider,
          env,
          execFileImpl: () => { execCalled = true; },
          ...opts
        }),
        (err) => err.code === "hosted_cli_refused",
        `Expected ${provider} to be refused under ${label}`
      );
      assert.equal(execCalled, false);
    }
  }
});

// ============================================================================
// 8. agent-harness/.env.example documents optional keys with zero secrets
// ============================================================================
test("agent-harness/.env.example documents optional AI provider keys with empty values", () => {
  const envExample = fs.readFileSync(path.join(ROOT, "agent-harness/.env.example"), "utf8");
  for (const key of [
    "GEMINI_API_KEY",
    "GOOGLE_AI_API_KEY",
    "OPENROUTER_API_KEY",
    "OPENCODE_API_KEY",
    "GROQ_API_KEY",
    "MISTRAL_API_KEY"
  ]) {
    assert.match(envExample, new RegExp(`^${key}=$`, "m"), `Missing empty ${key}= in agent-harness/.env.example`);
  }
});

test("Worker /healthz exposes provider flags without leaking secrets or org ID, and local HTTP providers follow payload & key rules", async () => {
  const healthRes = await worker.fetch(new Request("https://auditor.example/healthz"), {
    GEMINI_API_KEY: "secret-paid-value",
    OPENROUTER_API_KEY: "secret-or-value",
    OPENCODE_ORG_ID: "org_private_should_never_appear"
  });
  assert.equal(healthRes.status, 200);
  const raw = await healthRes.text();
  assert.equal(raw.includes("secret-paid-value"), false);
  assert.equal(raw.includes("secret-or-value"), false);
  assert.equal(raw.includes("org_private_should_never_appear"), false);
  const health = JSON.parse(raw);
  assert.equal(health.ok, true);
  assert.equal(health.zero_user_keys, true);
  assert.equal("opencode_org_id" in health, false, "/healthz must never expose opencode_org_id");
  assert.equal(health.providers_configured.gemini_paid, true);
  assert.equal(health.providers_configured.google_free, false);
  assert.equal(health.providers_configured.openrouter, true);

  // Verify local HTTP payloads for Anthropic, OpenAI, and OpenCode optional org header
  const localBodies = [];
  const localHeaders = [];
  const mockLocalFetch = async (url, init) => {
    localBodies.push({ url, body: JSON.parse(init.body) });
    localHeaders.push({ url, headers: init.headers });
    if (url === ANTHROPIC_MESSAGES_URL) {
      return jsonRes({ content: [{ type: "text", text: "- Confirm Act 16." }] });
    }
    if (url === OPENAI_CHAT_URL) {
      return jsonRes({ choices: [{ message: { content: "- Confirm title." } }] });
    }
    if (url === OPENCODE_CHAT_URL) {
      return jsonRes({ choices: [{ message: { content: "- Confirm floor plan." } }] });
    }
    throw new Error(`Unexpected local fetch URL: ${url}`);
  };

  const anthLocal = createLocalSuggestChecksAdapter({
    provider: "anthropic",
    env: { ANTHROPIC_API_KEY: "anth-local-key" },
    fetchImpl: mockLocalFetch
  });
  assert.equal(await anthLocal({ countryCode: "BG", topics: ["atelier_status"], condition: "shell_and_core" }), "- Confirm Act 16.");
  assert.equal(localBodies[0].body.temperature, undefined);
  assert.ok(localBodies[0].body.max_tokens >= 512);
  assert.equal(localBodies[0].body.output_config?.effort, "low");

  const oaiLocal = createLocalSuggestChecksAdapter({
    provider: "openai",
    env: { OPENAI_API_KEY: "oai-local-key" },
    fetchImpl: mockLocalFetch
  });
  assert.equal(await oaiLocal({ countryCode: "BG", topics: ["atelier_status"], condition: "shell_and_core" }), "- Confirm title.");
  assert.equal(localBodies[1].body.temperature, undefined);
  assert.equal(localBodies[1].body.max_tokens, undefined);
  assert.ok(localBodies[1].body.max_completion_tokens >= 512);
  assert.equal(localBodies[1].body.reasoning_effort, "low");

  const ocNoOrg = createLocalSuggestChecksAdapter({
    provider: "opencode",
    env: { OPENCODE_API_KEY: "oc-local-key" },
    fetchImpl: mockLocalFetch
  });
  await ocNoOrg({ countryCode: "BG", topics: ["atelier_status"], condition: "shell_and_core" });
  assert.equal(localHeaders[2].headers["x-opencode-org-id"], undefined);

  const ocWithOrg = createLocalSuggestChecksAdapter({
    provider: "opencode",
    env: { OPENCODE_API_KEY: "oc-local-key", OPENCODE_ORG_ID: "org_explicit_local_42" },
    fetchImpl: mockLocalFetch
  });
  await ocWithOrg({ countryCode: "BG", topics: ["atelier_status"], condition: "shell_and_core" });
  assert.equal(localHeaders[3].headers["x-opencode-org-id"], "org_explicit_local_42");

  // Verify Workers observability is enabled in wrangler.toml and cloudflare.config.ts
  const wranglerToml = fs.readFileSync(path.join(ROOT, "ai-auditor/worker/wrangler.toml"), "utf8");
  assert.match(wranglerToml, /\[observability\][\s\S]*enabled\s*=\s*true/);
  assert.match(wranglerToml, /\[observability\.traces\][\s\S]*enabled\s*=\s*true/);
  const cfConfig = fs.readFileSync(path.join(ROOT, "ai-auditor/worker/cloudflare.config.ts"), "utf8");
  assert.match(cfConfig, /observability:\s*\{[\s\S]*enabled:\s*true[\s\S]*traces:\s*\{[\s\S]*enabled:\s*true/);

  // Explicit `gemini` local provider MUST NOT fall back to GOOGLE_AI_API_KEY
  const geminiAdapter = createLocalSuggestChecksAdapter({
    provider: "gemini",
    env: { GOOGLE_AI_API_KEY: "only-free-set" }
  });
  await assert.rejects(
    () => geminiAdapter({ countryCode: "BG", topics: ["atelier_status"], condition: "shell_and_core" }),
    (err) => err.code === "provider_unavailable" && err.message.includes("GEMINI_API_KEY")
  );

  // Explicit `google` local provider MUST NOT fall back to GEMINI_API_KEY
  const googleAdapter = createLocalSuggestChecksAdapter({
    provider: "google",
    env: { GEMINI_API_KEY: "only-paid-set" }
  });
  await assert.rejects(
    () => googleAdapter({ countryCode: "BG", topics: ["atelier_status"], condition: "shell_and_core" }),
    (err) => err.code === "provider_unavailable" && err.message.includes("GOOGLE_AI_API_KEY")
  );
});
