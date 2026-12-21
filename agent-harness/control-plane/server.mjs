import crypto from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  AUTOPILOT_DOC_TEMPLATES,
  OPT_OUT_RE,
  hashTarget,
  OutboundPolicyGate,
  loadOutboundPolicyConfig,
} from "./approvals.mjs";
export { AUTOPILOT_DOC_TEMPLATES, OutboundPolicyGate, loadOutboundPolicyConfig };
import http from "node:http";
import net from "node:net";
import { pathToFileURL } from "node:url";

async function recordRestateDealEvent(dealId, stage, source, summary, fetchImpl = globalThis.fetch, env = process.env) {
  const restateBase = (env.RESTATE_INGRESS_URL || "http://restate:8080").replace(/\/$/, "");
  try {
    const r = await fetchImpl(`${restateBase}/DealWorkflow/${encodeURIComponent(dealId)}/recordEvent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stage, source, summary: String(summary || "").slice(0, 240) }),
      signal: AbortSignal.timeout(4000),
    });
    return r.ok ? await r.json() : { ok: false, status: r.status };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

const MAX_BODY_BYTES = 128 * 1024;
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_XRAY_URL = "https://realty.peycheff.com/api/xray";
const DEFAULT_USER_AGENT = "realty-agent-kit-control-plane/2.0";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_AGENTPHONE_BASE_URL = "https://api.agentphone.ai";

// ---------------------------------------------------------------------------
// 2. Restate Durable Deal State-Machine
// ---------------------------------------------------------------------------

export const DEAL_TRANSITIONS = Object.freeze({
  DISCOVERED: ["XRAYED", "ARCHIVED"],
  XRAYED: ["LEGAL_REVIEW", "CLOSED_REJECTED", "ARCHIVED"],
  LEGAL_REVIEW: ["APPROVED_FOR_OUTREACH", "CLOSED_REJECTED", "ARCHIVED"],
  APPROVED_FOR_OUTREACH: ["BROKER_CONTACTED", "CLOSED_REJECTED", "ARCHIVED"],
  BROKER_CONTACTED: ["DOCS_RECEIVED", "CLOSED_REJECTED", "ARCHIVED"],
  DOCS_RECEIVED: ["UNDER_OFFER", "LEGAL_REVIEW", "CLOSED_REJECTED", "ARCHIVED"],
  UNDER_OFFER: ["CLOSED_WON", "CLOSED_REJECTED", "ARCHIVED"],
  CLOSED_WON: ["ARCHIVED"],
  CLOSED_REJECTED: ["ARCHIVED"],
  ARCHIVED: [],
});

export class DealStateMachine {
  constructor() {
    this.deals = new Map();
    this.idempotencyKeys = new Set();
  }

  getDeal(dealId) {
    return this.deals.get(dealId) || null;
  }

  transition({ dealId, toState, actor = "agent", reason = "", idempotencyKey = null, metadata = {} }) {
    if (!dealId || typeof dealId !== "string") {
      throw Object.assign(new Error("dealId is required"), { statusCode: 400 });
    }
    const target = String(toState || "").trim().toUpperCase();
    if (!(target in DEAL_TRANSITIONS)) {
      throw Object.assign(new Error(`Unknown deal state: ${target}`), { statusCode: 400 });
    }

    const existing = this.deals.get(dealId);
    if (idempotencyKey && this.idempotencyKeys.has(`${dealId}:${idempotencyKey}`)) {
      return { deal: existing, idempotent_replay: true };
    }

    if (!existing) {
      if (target !== "DISCOVERED") {
        throw Object.assign(
          new Error(`New deal must start at DISCOVERED, not ${target}`),
          { statusCode: 409 }
        );
      }
      const now = new Date().toISOString();
      const deal = {
        deal_id: dealId,
        state: "DISCOVERED",
        created_at: now,
        updated_at: now,
        history: [{ from: null, to: "DISCOVERED", at: now, actor, reason }],
        metadata: { ...metadata },
      };
      this.deals.set(dealId, deal);
      if (idempotencyKey) this.idempotencyKeys.add(`${dealId}:${idempotencyKey}`);
      return { deal, idempotent_replay: false };
    }

    const allowedNext = DEAL_TRANSITIONS[existing.state] || [];
    if (!allowedNext.includes(target)) {
      throw Object.assign(
        new Error(`Invalid transition ${existing.state} -> ${target}`),
        { statusCode: 409 }
      );
    }

    const now = new Date().toISOString();
    existing.history.push({ from: existing.state, to: target, at: now, actor, reason });
    existing.state = target;
    existing.updated_at = now;
    existing.metadata = { ...existing.metadata, ...metadata };
    if (idempotencyKey) this.idempotencyKeys.add(`${dealId}:${idempotencyKey}`);
    return { deal: existing, idempotent_replay: false };
  }
}

// ---------------------------------------------------------------------------
// 3. FalkorDB / Graphiti Bi-Temporal Edge Store (zero-dep RESP2 TCP client)
// ---------------------------------------------------------------------------

function encodeRespCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const s = String(arg);
    out += `$${Buffer.byteLength(s, "utf8")}\r\n${s}\r\n`;
  }
  return out;
}

export function sendRespCommand({ host = "falkordb", port = 6379, args = ["PING"], timeoutMs = 3000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let data = "";
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(val);
    };

    socket.setTimeout(timeoutMs, () => finish(new Error(`RESP timeout (${host}:${port})`)));
    socket.on("error", (err) => finish(err));
    socket.on("connect", () => {
      socket.write(encodeRespCommand(args));
    });
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.endsWith("\r\n")) {
        if (data.startsWith("-")) {
          finish(new Error(data.slice(1).trim()));
        } else {
          finish(null, data.trim());
        }
      }
    });
  });
}

function cypherEscape(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function sanitizeLabel(label, fallback = "RELATES_TO") {
  const cleaned = String(label || fallback).toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  return /^[A-Z]/.test(cleaned) ? cleaned : fallback;
}

export class BiTemporalGraphStore {
  constructor({ host = "falkordb", port = 6379, graphName = "realty_bitemporal", respClient = sendRespCommand } = {}) {
    this.host = host;
    this.port = Number(port);
    this.graphName = graphName;
    this.respClient = respClient;
    this.edges = new Map();
  }

  async ping() {
    try {
      const res = await this.respClient({ host: this.host, port: this.port, args: ["PING"], timeoutMs: 2000 });
      return { ok: String(res).includes("PONG"), raw: res };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async upsertEdge({ sourceId, targetId, relation = "HAS_FACT", validAt, invalidAt = null, sourceRef = "control-plane", confidence = 1.0, payload = {} }) {
    if (!sourceId || !targetId) {
      throw Object.assign(new Error("sourceId and targetId are required"), { statusCode: 400 });
    }
    const now = new Date().toISOString();
    const factId = `fact_${crypto.randomBytes(8).toString("hex")}`;
    const edge = {
      fact_id: factId,
      source_id: String(sourceId),
      target_id: String(targetId),
      relation: sanitizeLabel(relation, "HAS_FACT"),
      valid_at: validAt || now,
      invalid_at: invalidAt,
      recorded_at: now,
      source_ref: String(sourceRef),
      confidence: Number(confidence),
      payload,
    };
    this.edges.set(factId, edge);

    const cypher =
      `MERGE (s:Entity {id: '${cypherEscape(edge.source_id)}'}) ` +
      `MERGE (t:Entity {id: '${cypherEscape(edge.target_id)}'}) ` +
      `CREATE (s)-[r:${edge.relation} {` +
      `fact_id: '${cypherEscape(edge.fact_id)}', ` +
      `valid_at: '${cypherEscape(edge.valid_at)}', ` +
      `invalid_at: '${cypherEscape(edge.invalid_at || "")}', ` +
      `recorded_at: '${cypherEscape(edge.recorded_at)}', ` +
      `source_ref: '${cypherEscape(edge.source_ref)}', ` +
      `confidence: ${Number.isFinite(edge.confidence) ? edge.confidence : 1.0}` +
      `}]->(t) RETURN r.fact_id`;

    let persisted = false;
    let falkorError = null;
    try {
      await this.respClient({
        host: this.host,
        port: this.port,
        args: ["GRAPH.QUERY", this.graphName, cypher],
        timeoutMs: 3000,
      });
      persisted = true;
    } catch (err) {
      falkorError = err instanceof Error ? err.message : String(err);
    }

    return { edge, persisted_to_falkordb: persisted, ...(falkorError ? { falkordb_error: falkorError } : {}) };
  }

  async invalidateEdge(factId, invalidAt = new Date().toISOString()) {
    const edge = this.edges.get(factId);
    if (!edge) {
      throw Object.assign(new Error(`Unknown fact_id: ${factId}`), { statusCode: 404 });
    }
    edge.invalid_at = invalidAt;

    const cypher =
      `MATCH ()-[r {fact_id: '${cypherEscape(factId)}'}]->() ` +
      `SET r.invalid_at = '${cypherEscape(invalidAt)}' RETURN r.fact_id`;
    let persisted = false;
    try {
      await this.respClient({
        host: this.host,
        port: this.port,
        args: ["GRAPH.QUERY", this.graphName, cypher],
        timeoutMs: 3000,
      });
      persisted = true;
    } catch {
      persisted = false;
    }
    return { edge, persisted_to_falkordb: persisted };
  }

  queryAsOf(asOfIso = new Date().toISOString(), sourceId = null) {
    const targetMs = Date.parse(asOfIso);
    const results = [];
    for (const edge of this.edges.values()) {
      if (sourceId && edge.source_id !== sourceId) continue;
      const validMs = Date.parse(edge.valid_at);
      const invalidMs = edge.invalid_at ? Date.parse(edge.invalid_at) : Infinity;
      if (validMs <= targetMs && targetMs < invalidMs) {
        results.push(edge);
      }
    }
    return results;
  }
}

// ---------------------------------------------------------------------------
// 4. AgentPhone REST Client (strictly gated behind OUTBOUND_POLICY_GATE)
// ---------------------------------------------------------------------------

export class AgentPhoneClient {
  constructor({ apiKey = "", agentId = "", numberId = "", phoneNumber = "", baseUrl = DEFAULT_AGENTPHONE_BASE_URL, policyGate, fetchImpl = globalThis.fetch }) {
    this.apiKey = apiKey;
    this.agentId = agentId;
    this.numberId = numberId;
    this.phoneNumber = phoneNumber;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.policyGate = policyGate;
    this.fetchImpl = fetchImpl;
  }

  getPublicStatus() {
    return {
      configured: Boolean(this.apiKey && this.agentId),
      number_configured: Boolean(this.numberId || this.phoneNumber),
    };
  }

  async getUsage() {
    if (!this.apiKey) return { ok: false, error: "AGENTPHONE_API_KEY not configured" };
    const res = await this.fetchImpl(`${this.baseUrl}/v1/usage`, {
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async sendMessage({ toNumber, body, dealId = null, humanApprovalToken = null, inboundConsentRef = null, listingRef = null, templateId = null }) {
    const decision = this.policyGate.evaluate({
      channel: "agentphone_sms", body,
      recipient: toNumber,
      dealId,
      humanApprovalToken,
      inboundConsentRef,
      listingRef,
      templateId,
      isColdUnsolicited: !(inboundConsentRef || listingRef),
    });
    if (!decision.allowed) {
      return { dispatched: false, policy: decision };
    }
    if (!this.apiKey || !this.agentId) {
      return { dispatched: false, policy: decision, error: "AgentPhone credentials incomplete" };
    }
    const res = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ agent_id: this.agentId, to_number: toNumber, body }),
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({}));
    return { dispatched: res.ok, status: res.status, policy: decision, data };
  }

  async placeCall({ toNumber, systemPrompt, initialGreeting, dealId = null, humanApprovalToken = null, inboundConsentRef = null, listingRef = null, templateId = null }) {
    const decision = this.policyGate.evaluate({
      channel: "agentphone_voice", systemPrompt, initialGreeting,
      recipient: toNumber,
      dealId,
      humanApprovalToken,
      inboundConsentRef,
      listingRef,
      templateId,
      isColdUnsolicited: !(inboundConsentRef || listingRef),
    });
    if (!decision.allowed) {
      return { dispatched: false, policy: decision };
    }
    if (!this.apiKey || !this.agentId) {
      return { dispatched: false, policy: decision, error: "AgentPhone credentials incomplete" };
    }
    const res = await this.fetchImpl(`${this.baseUrl}/v1/calls`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agentId: this.agentId,
        toNumber,
        systemPrompt,
        initialGreeting,
      }),
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({}));
    return { dispatched: res.ok, status: res.status, policy: decision, data };
  }
}

export class OutboundEmailClient {
  constructor({ resendApiKey = "", webhookUrl = "", fromAddress = "deals@peycheff.com", policyGate, fetchImpl = globalThis.fetch }) {
    this.resendApiKey = resendApiKey;
    this.webhookUrl = webhookUrl;
    this.fromAddress = fromAddress;
    this.policyGate = policyGate;
    this.fetchImpl = fetchImpl;
  }

  getPublicStatus() {
    return {
      configured: Boolean(this.resendApiKey || this.webhookUrl),
      transport: this.resendApiKey ? "resend" : this.webhookUrl ? "webhook" : "unconfigured",
      from: this.fromAddress,
    };
  }

  async sendEmail({ toEmail, subject, body, dealId = null, listingRef = null, inboundConsentRef = null, templateId = null, humanApprovalToken = null }) {
    const decision = this.policyGate.evaluate({
      channel: "outbound_email",
      recipient: toEmail,
      body,
      dealId,
      listingRef,
      inboundConsentRef,
      templateId,
      humanApprovalToken,
      isColdUnsolicited: !(inboundConsentRef || listingRef),
    });
    if (!decision.allowed) {
      return { dispatched: false, policy: decision };
    }
    if (this.resendApiKey) {
      const res = await this.fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ from: this.fromAddress, to: [toEmail], subject, text: body }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      const data = await res.json().catch(() => ({}));
      return { dispatched: res.ok, status: res.status, policy: decision, data };
    }
    if (this.webhookUrl) {
      const res = await this.fetchImpl(this.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: this.fromAddress, to: toEmail, subject, text: body, dealId }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      const data = await res.json().catch(() => ({}));
      return { dispatched: res.ok, status: res.status, policy: decision, data };
    }
    return { dispatched: false, policy: decision, error: "Outbound email transport not configured" };
  }
}

// ---------------------------------------------------------------------------
// 5. HTTP Control Plane Server
// ---------------------------------------------------------------------------

function verifySecret(headers, expectedSecret) {
  if (!expectedSecret) return false;
  const direct = typeof headers["x-webhook-secret"] === "string" ? headers["x-webhook-secret"] : "";
  const auth = typeof headers.authorization === "string" ? headers.authorization : "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const candidate = direct || bearer;
  if (!candidate) return false;
  const a = Buffer.from(expectedSecret, "utf8");
  const b = Buffer.from(candidate, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Payload too large"), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) throw Object.assign(new Error("Empty request body"), { statusCode: 400 });
  try {
    const value = JSON.parse(raw);
    if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("Invalid object");
    return value;
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { statusCode: 400 });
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

export function createControlPlaneHandler(options = {}) {
  const env = options.env || process.env;
  const xrayApiUrl = options.xrayApiUrl || env.XRAY_API_URL || DEFAULT_XRAY_URL;
  const userAgent = options.userAgent || env.USER_AGENT || DEFAULT_USER_AGENT;
  const sharedSecret = options.sharedSecret !== undefined ? options.sharedSecret : env.WEBHOOK_SHARED_SECRET || "";
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const policyGate = options.policyGate || new OutboundPolicyGate(loadOutboundPolicyConfig(env));
  const stateMachine = options.stateMachine || new DealStateMachine();
  const graphStore =
    options.graphStore ||
    new BiTemporalGraphStore({
      host: env.FALKORDB_HOST || "falkordb",
      port: Number(env.FALKORDB_PORT_INTERNAL || 6379),
      graphName: env.FALKORDB_GRAPH || "realty_bitemporal",
      respClient: options.respClient || sendRespCommand,
    });
  const agentPhone =
    options.agentPhone ||
    new AgentPhoneClient({
      apiKey: env.AGENTPHONE_API_KEY || "",
      agentId: env.AGENTPHONE_AGENT_ID || "",
      numberId: env.AGENTPHONE_NUMBER_ID || "",
      phoneNumber: env.AGENTPHONE_PHONE_NUMBER || "",
      baseUrl: env.AGENTPHONE_BASE_URL || DEFAULT_AGENTPHONE_BASE_URL,
      policyGate,
      fetchImpl,
    });
  const emailClient =
    options.emailClient ||
    new OutboundEmailClient({
      resendApiKey: env.RESEND_API_KEY || "",
      webhookUrl: env.OUTBOUND_EMAIL_WEBHOOK_URL || "",
      fromAddress: env.OUTBOUND_EMAIL_FROM || "deals@peycheff.com",
      policyGate,
      fetchImpl,
    });
  const qdrantUrl = (options.qdrantUrl || env.QDRANT_URL || "http://qdrant:6333").replace(/\/$/, "");
  const qdrantCollection = env.QDRANT_COLLECTION || "realty_listing_photos";
  const duplicatesStatePath = String(options.duplicatesStatePath ?? env.DUPLICATES_STATE_PATH ?? "").trim();
  const recentDuplicates = [];
  if (duplicatesStatePath) {
    try {
      const saved = JSON.parse(readFileSync(duplicatesStatePath, "utf8"));
      if (Array.isArray(saved)) recentDuplicates.push(...saved.slice(-200));
    } catch {}
  }
  const persistDuplicates = () => {
    if (!duplicatesStatePath) return;
    try {
      mkdirSync(dirname(duplicatesStatePath), { recursive: true });
      const tmp = `${duplicatesStatePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(recentDuplicates.slice(-200), null, 2) + "\n", { mode: 0o600 });
      renameSync(tmp, duplicatesStatePath);
    } catch {}
  };

  return async function handleRequest(req, res) {
    const method = (req.method || "GET").toUpperCase();
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/healthz") {
      const deep = url.searchParams.get("deep") === "1";
      const deps = {};
      if (deep) {
        deps.falkordb = await graphStore.ping();
      }
      return sendJson(res, 200, {
        ok: true,
        service: "realty-control-plane",
        outbound_policy: {
          mode: policyGate.config.mode,
          autopilot_enabled: policyGate.config.autopilotEnabled,
          require_human_approval: policyGate.config.requireHumanApproval,
          max_daily_cap: policyGate.config.maxDailyCap,
          daily_count: policyGate.getDailyCount(),
        },
        agentphone: agentPhone.getPublicStatus(),
        outbound_email: emailClient.getPublicStatus(),
        duplicates_buffered: recentDuplicates.length,
        ...(deep ? { dependencies: deps } : {}),
      });
    }

    if (method === "GET" && pathname === "/restate/discover") {
      return sendJson(res, 200, {
        service: "DealWorkflow",
        states: Object.keys(DEAL_TRANSITIONS),
        transitions: DEAL_TRANSITIONS,
      });
    }

    if (method === "GET" && pathname === "/duplicates/public") {
      const limit = Math.max(1, Math.min(25, Number(url.searchParams.get("limit") || 10)));
      const items = recentDuplicates.slice(-limit).reverse().map((r) => ({
        id: r.id,
        country: r.country,
        city: r.city,
        listing_price_eur: r.listing_price_eur,
        match_price_eur: r.match_price_eur,
        savings_eur: r.savings_eur,
        score: r.score,
        vector_mode: r.vector_mode,
        observed_at: r.observed_at,
      }));
      return sendJson(res, 200, { ok: true, count: recentDuplicates.length, items });
    }

    if (method === "POST" && pathname === "/outbound/approve") {
      const key = policyGate.config.approvalSecret;
      if (!sharedSecret || !key || key.length < 32 || key === sharedSecret || !verifySecret(req.headers, key)) {
        return sendJson(res, 401, { ok:false, error:"Reviewer authorization required" });
      }
      let request;
      try { request = await readJsonBody(req); }
      catch { return sendJson(res,400,{ ok:false, error:"Expected a reviewed action" }); }
      const token = policyGate.registerHumanApproval(request);
      if (!token) return sendJson(res,403,{ ok:false, error:"Approval unavailable" });
      return sendJson(res,200,{ ok:true, humanApprovalToken:token, expiresInSeconds:300 });
    }

    if (method === "POST" && pathname === "/webhook/agentphone") {
      const chunks = [];
      let total = 0;
      for await (const c of req) {
        total += c.length;
        if (total > MAX_BODY_BYTES) return sendJson(res, 413, { ok: false, error: "Payload too large" });
        chunks.push(c);
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const apSecret = env.AGENTPHONE_WEBHOOK_SECRET || "";
      if (apSecret) {
        const ts = String(req.headers["x-webhook-timestamp"] || "");
        const sig = String(req.headers["x-webhook-signature"] || "");
        const expected = "sha256=" + crypto.createHmac("sha256", apSecret).update(`${ts}.${rawBody}`).digest("hex");
        if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
          return sendJson(res, 401, { ok: false, error: "Invalid AgentPhone webhook signature" });
        }
      }
      let payload = {};
      try { payload = JSON.parse(rawBody || "{}"); } catch {}
      const eventType = String(req.headers["x-webhook-event"] || payload.event || "agent.message");
      const dealId = String(payload.conversationId || payload.callId || "agentphone-inbound").replace(/[^a-zA-Z0-9_-]/g, "-");
      const inboundText = String(payload.body || payload.text || payload.transcript || "");
      let optedOut = false;
      if (OPT_OUT_RE.test(inboundText) && (payload.from || payload.fromNumber)) {
        policyGate.recordOptOut(String(payload.from || payload.fromNumber));
        optedOut = true;
      }
      const edgeRes = await graphStore.upsertEdge({
        sourceId: `deal:${dealId}`,
        targetId: `agentphone:${String(req.headers["x-webhook-id"] || Date.now())}`,
        relation: eventType.toUpperCase().replace(/[^A-Z0-9_]/g, "_"),
        sourceRef: "agentphone",
        payload: { event: eventType, opted_out: optedOut },
      });
      const restateRes = await recordRestateDealEvent(dealId, "AGENTPHONE_EVENT", "agentphone", eventType, fetchImpl, env);
      return sendJson(res, 200, {
        ok: true,
        event: eventType,
        deal_id: dealId,
        opted_out: optedOut,
        fact_id: edgeRes.edge.fact_id,
        persisted_to_falkordb: edgeRes.persisted_to_falkordb,
        restate: restateRes,
      });
    }

    if (!verifySecret(req.headers, sharedSecret)) {
      return sendJson(res, 401, { ok:false, error:"Unauthorized" });
    }

    if (method === "POST" && pathname === "/outbound/autopilot/doc-request") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      const tpl = AUTOPILOT_DOC_TEMPLATES[body.templateId];
      if (!tpl) {
        return sendJson(res, 422, { ok: false, error: "Unsupported autopilot document template" });
      }
      const channel = body.channel;
      if (!["agentphone_sms", "agentphone_voice", "outbound_email"].includes(channel)) {
        return sendJson(res, 422, { ok: false, error: "Unsupported channel" });
      }
      const refLine = body.listingRef ? ` Listing: ${String(body.listingRef).slice(0, 180)}` : "";
      try {
        let result;
        if (channel === "outbound_email") {
          result = await emailClient.sendEmail({
            toEmail: body.recipient || body.toEmail,
            subject: tpl.subject,
            body: `${tpl.body}${refLine}`,
            dealId: body.dealId,
            listingRef: body.listingRef,
            inboundConsentRef: body.inboundConsentRef,
            templateId: body.templateId,
          });
        } else if (channel === "agentphone_voice") {
          result = await agentPhone.placeCall({
            toNumber: body.recipient || body.toNumber,
            systemPrompt: `${tpl.body}${refLine} Never disclose buyer budget or personal contact details.`,
            initialGreeting: tpl.greeting,
            dealId: body.dealId,
            listingRef: body.listingRef,
            inboundConsentRef: body.inboundConsentRef,
            templateId: body.templateId,
          });
        } else {
          result = await agentPhone.sendMessage({
            toNumber: body.recipient || body.toNumber,
            body: `${tpl.body}${refLine}`,
            dealId: body.dealId,
            listingRef: body.listingRef,
            inboundConsentRef: body.inboundConsentRef,
            templateId: body.templateId,
          });
        }
        if (result.dispatched) {
          await graphStore.upsertEdge({
            sourceId: `deal:${String(body.dealId || "autopilot").replace(/[^a-zA-Z0-9_-]/g, "-")}`,
            targetId: `outbound:${result.data?.id || Date.now()}`,
            relation: "OUTBOUND_DOC_REQUEST",
            sourceRef: `autopilot:${channel}`,
            payload: { template_id: body.templateId },
          });
          await recordRestateDealEvent(
            String(body.dealId || "autopilot"),
            "BROKER_DOC_REQUESTED",
            `autopilot:${channel}`,
            body.templateId,
            fetchImpl,
            env
          );
        }
        const status = result.dispatched ? 200 : result.status ? 502 : result.policy?.allowed ? 503 : 403;
        return sendJson(res, status, {
          ok: result.dispatched,
          dispatched: result.dispatched,
          policy: result.policy,
          providerStatus: result.status,
          error: result.error || null,
          id: result.data?.id || null,
        });
      } catch {
        return sendJson(res, 502, { ok: false, dispatched: null, error: "Delivery unknown. Check the provider before retrying." });
      }
    }

    if (method === "GET" && pathname === "/duplicates/recent") {
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") || 25)));
      return sendJson(res, 200, { ok: true, count: recentDuplicates.length, items: recentDuplicates.slice(-limit).reverse() });
    }

    if (method === "POST" && pathname === "/duplicates/ingest") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      if (!body.listing_url || !body.match_url) {
        return sendJson(res, 400, { ok: false, error: "listing_url and match_url are required" });
      }
      const record = {
        id: `dup_${crypto.randomBytes(6).toString("hex")}`,
        observed_at: new Date().toISOString(),
        country: String(body.country || "EU").toUpperCase(),
        city: String(body.city || ""),
        listing_url: String(body.listing_url),
        match_url: String(body.match_url),
        listing_price_eur: Number.isFinite(Number(body.listing_price_eur)) ? Number(body.listing_price_eur) : null,
        match_price_eur: Number.isFinite(Number(body.match_price_eur)) ? Number(body.match_price_eur) : null,
        savings_eur: Number.isFinite(Number(body.savings_eur)) ? Number(body.savings_eur) : null,
        score: Number.isFinite(Number(body.score)) ? Number(body.score) : null,
        vector_mode: String(body.vector_mode || "visual_hash"),
      };
      recentDuplicates.push(record);
      if (recentDuplicates.length > 200) recentDuplicates.shift();
      persistDuplicates();
      const edgeRes = await graphStore.upsertEdge({
        sourceId: `listing:${hashTarget(record.listing_url)}`,
        targetId: `listing:${hashTarget(record.match_url)}`,
        relation: "POTENTIAL_DUPLICATE_LISTING",
        sourceRef: "realty-crawler",
        confidence: record.score ?? 0.9,
        payload: { savings_eur: record.savings_eur, country: record.country },
      });
      return sendJson(res, 201, { ok: true, duplicate: record, fact_id: edgeRes.edge.fact_id, persisted_to_falkordb: edgeRes.persisted_to_falkordb });
    }

    if (method === "POST" && pathname === "/duplicates/search") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      if (!Array.isArray(body.vector) || body.vector.length !== 64) {
        return sendJson(res, 400, { ok: false, error: "vector must be a 64-element numeric array" });
      }
      const filter = body.country
        ? { must: [{ key: "country", match: { value: String(body.country).toUpperCase() } }] }
        : undefined;
      try {
        const qRes = await fetchImpl(`${qdrantUrl}/collections/${encodeURIComponent(qdrantCollection)}/points/search`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            vector: body.vector,
            limit: Math.max(1, Math.min(20, Number(body.limit || 5))),
            with_payload: true,
            ...(filter ? { filter } : {}),
          }),
          signal: AbortSignal.timeout(5000),
        });
        const qData = await qRes.json().catch(() => ({}));
        return sendJson(res, qRes.ok ? 200 : 502, { ok: qRes.ok, matches: qData.result || [] });
      } catch {
        return sendJson(res, 502, { ok: false, error: "Qdrant search unavailable" });
      }
    }

    if (method === "GET" && pathname === "/agentphone/status") {
      return sendJson(res, 200, {
        ok: true,
        agentphone: agentPhone.getPublicStatus(),
        outbound_mode: policyGate.config.mode,
      });
    }

    if (method === "GET" && pathname === "/outbound/audit") {
      return sendJson(res, 200, {
        ok: true,
        mode: policyGate.config.mode,
        daily_count: policyGate.getDailyCount(),
        max_daily_cap: policyGate.config.maxDailyCap,
        entries: policyGate.auditLog.slice(-50),
      });
    }

    if (method === "POST" && (pathname === "/outbound/simulate" || pathname === "/outbound/request")) {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      if (pathname === "/outbound/simulate") {
        const decision = policyGate.evaluate(body, new Date(), { preview:true });
        return sendJson(res, decision.allowed ? 200 : 403, { ok: decision.allowed, decision });
      }
      if (!["agentphone_sms","agentphone_voice"].includes(body.channel) || body.isColdUnsolicited === true ||
          (body.recipient && body.recipient !== body.toNumber)) {
        return sendJson(res,422,{ ok:false, error:"Unsupported action" });
      }
      try {
        const result = body.channel === "agentphone_voice" ? await agentPhone.placeCall(body) : await agentPhone.sendMessage(body);
        const status = result.dispatched ? 200 : result.status ? 502 : 403;
        return sendJson(res,status,{
          ok:result.dispatched, dispatched:result.dispatched, policy:result.policy,
          providerStatus:result.status, id:result.data?.id,
        });
      } catch {
        // The provider may already have accepted the action. Never retry
        // automatically or return a raw upstream error with credentials.
        return sendJson(res,502,{ ok:false, dispatched:null, error:"Delivery unknown. Check the provider before retrying." });
      }
    }

    const dealMatch = pathname.match(/^\/deals\/([a-zA-Z0-9_-]{1,80})\/transition$/);
    if (method === "POST" && dealMatch) {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      try {
        const result = stateMachine.transition({
          dealId: dealMatch[1],
          toState: body.to_state || body.toState,
          actor: body.actor || "agent",
          reason: body.reason || "",
          idempotencyKey: body.idempotency_key || body.idempotencyKey || null,
          metadata: body.metadata || {},
        });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
    }

    const dealGetMatch = pathname.match(/^\/deals\/([a-zA-Z0-9_-]{1,80})$/);
    if (method === "GET" && dealGetMatch) {
      const deal = stateMachine.getDeal(dealGetMatch[1]);
      if (!deal) return sendJson(res, 404, { ok: false, error: "Deal not found" });
      return sendJson(res, 200, { ok: true, deal });
    }

    if (method === "POST" && pathname === "/graph/edges") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      try {
        const result = await graphStore.upsertEdge({
          sourceId: body.source_id || body.sourceId,
          targetId: body.target_id || body.targetId,
          relation: body.relation || "HAS_FACT",
          validAt: body.valid_at || body.validAt,
          invalidAt: body.invalid_at || body.invalidAt || null,
          sourceRef: body.source_ref || body.sourceRef || "control-plane",
          confidence: body.confidence ?? 1.0,
          payload: body.payload || {},
        });
        return sendJson(res, 201, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
    }

    const invalidateMatch = pathname.match(/^\/graph\/edges\/([a-zA-Z0-9_-]+)\/invalidate$/);
    if (method === "POST" && invalidateMatch) {
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch {
        body = {};
      }
      try {
        const result = await graphStore.invalidateEdge(invalidateMatch[1], body.invalid_at || new Date().toISOString());
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
    }

    if (method === "GET" && pathname === "/graph/edges") {
      const asOf = url.searchParams.get("as_of") || new Date().toISOString();
      const sourceId = url.searchParams.get("source_id");
      return sendJson(res, 200, {
        ok: true,
        as_of: asOf,
        edges: graphStore.queryAsOf(asOf, sourceId),
      });
    }

    if (
      method === "POST" &&
      (pathname === "/webhook/changedetection" || pathname === "/webhook/deal-inbox" || pathname === "/webhook")
    ) {
      let payload;
      try {
        payload = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }

      if (pathname === "/webhook/deal-inbox") {
        const dealId = String(payload.brief_slug || payload.route_key || "inbox-deal").replace(/[^a-zA-Z0-9_-]/g, "-");
        const textSample = String(payload.subject || "") + " " + String(payload.body_redacted || payload.text || "");
        let optedOut = false;
        if (OPT_OUT_RE.test(textSample) && payload.from_email) {
          policyGate.recordOptOut(String(payload.from_email));
          optedOut = true;
        }
        const edgeRes = await graphStore.upsertEdge({
          sourceId: `deal:${dealId}`,
          targetId: `receipt:${payload.receipt?.receipt_id || payload.message_id || Date.now()}`,
          relation: "RECEIVED_BROKER_DOC",
          sourceRef: "realty-deal-inbox",
          payload: { legal_signals: payload.legal_signals || null, opted_out: optedOut },
        });
        const restateRes = await recordRestateDealEvent(
          dealId,
          "BROKER_EMAIL_RECEIVED",
          "realty-deal-inbox",
          JSON.stringify(payload.legal_signals || payload.subject || "broker email"),
          fetchImpl,
          env
        );
        return sendJson(res, 200, {
          ok: true,
          ingested: true,
          deal_id: dealId,
          opted_out: optedOut,
          fact_id: edgeRes.edge.fact_id,
          persisted_to_falkordb: edgeRes.persisted_to_falkordb,
          restate: restateRes,
        });
      }

      // changedetection.io webhook -> forward to X-Ray API + store bi-temporal observation
      const watchUrl = typeof payload.watch_url === "string" ? payload.watch_url : payload.url;
      if (!watchUrl || !/^https?:\/\//i.test(watchUrl)) {
        return sendJson(res, 422, { ok: false, error: "Missing or invalid HTTP(S) watch_url" });
      }
      let xrayResult = null;
      try {
        const xrayRes = await fetchImpl(xrayApiUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "user-agent": userAgent,
          },
          body: JSON.stringify({
            url: watchUrl,
            notes: `control-plane changedetection trigger: ${String(payload.watch_title || "").slice(0, 120)}`,
          }),
          redirect: "error", signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        });
        if (xrayRes.ok) {
          xrayResult = await xrayRes.json();
        }
      } catch {
        xrayResult = null;
      }

      const edgeRes = await graphStore.upsertEdge({
        sourceId: `listing:${hashTarget(watchUrl)}`,
        targetId: `watch:${payload.watch_uuid || "manual"}`,
        relation: "PRICE_SIGNAL_OBSERVED",
        sourceRef: "changedetection.io",
      });
      return sendJson(res, 200, {
        ok: true,
        watch_url: watchUrl,
        xray_result: xrayResult,
        fact_id: edgeRes.edge.fact_id,
      });
    }

    return sendJson(res, 404, { ok: false, error: "Not found" });
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const port = Number(process.env.PORT || DEFAULT_PORT);
  const host = process.env.HOST || DEFAULT_HOST;
  const server = http.createServer(createControlPlaneHandler());

  server.listen(port, host, () => {
    const policy = loadOutboundPolicyConfig();
    console.log(
      JSON.stringify({
        event: "listening",
        service: "realty-control-plane",
        host,
        port,
        outbound_mode: policy.mode,
        require_human_approval: policy.requireHumanApproval,
        max_daily_cap: policy.maxDailyCap,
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
