import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BODY_BYTES = 128 * 1024;
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_XRAY_URL = "https://realty.peycheff.com/api/xray";
const DEFAULT_USER_AGENT = "realty-agent-kit-control-plane/2.0";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_AGENTPHONE_BASE_URL = "https://api.agentphone.ai";

// ---------------------------------------------------------------------------
// 1. Hard Steve-Yegge OUTBOUND_POLICY_GATE (fail-closed)
// ---------------------------------------------------------------------------

export function loadOutboundPolicyConfig(env = process.env) {
  const rawMode = String(env.OUTBOUND_MODE || "dry_run").trim().toLowerCase();
  const mode = rawMode === "live" ? "live" : "dry_run";
  const requireHumanApproval =
    String(env.OUTBOUND_REQUIRE_HUMAN_APPROVAL ?? "true").trim().toLowerCase() !== "false";
  const parsedCap = Number(env.OUTBOUND_MAX_DAILY_CAP ?? 10);
  const maxDailyCap =
    Number.isFinite(parsedCap) && parsedCap >= 0 ? Math.min(Math.floor(parsedCap), 500) : 10;
  const allowlistRaw = String(env.OUTBOUND_ALLOWED_RECIPIENTS || "").trim();
  const allowedRecipients = allowlistRaw
    ? new Set(
        allowlistRaw
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      )
    : null;
  const approvalSecret = String(env.OUTBOUND_APPROVAL_SECRET || "").trim();
  const auditLogPath = String(env.OUTBOUND_AUDIT_LOG_PATH || "").trim();

  return {
    mode,
    requireHumanApproval,
    maxDailyCap,
    allowedRecipients,
    approvalSecret,
    auditLogPath,
  };
}

function hashTarget(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex").slice(0, 16);
}

function utcDayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export class OutboundPolicyGate {
  constructor(config = loadOutboundPolicyConfig()) {
    this.config = config;
    this.dailyCounts = new Map();
    this.auditLog = [];
    this.approvedIds = new Set();
  }

  registerHumanApproval(approvalId) {
    if (typeof approvalId === "string" && approvalId.trim().length >= 8) {
      this.approvedIds.add(approvalId.trim());
      return true;
    }
    return false;
  }

  getDailyCount(now = new Date()) {
    return this.dailyCounts.get(utcDayKey(now)) || 0;
  }

  _recordAudit(entry) {
    this.auditLog.push(entry);
    if (this.auditLog.length > 500) {
      this.auditLog.shift();
    }
    if (this.config.auditLogPath) {
      try {
        fs.mkdirSync(path.dirname(this.config.auditLogPath), { recursive: true });
        fs.appendFileSync(this.config.auditLogPath, `${JSON.stringify(entry)}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
      } catch {
        // Non-fatal in read-only test containers
      }
    }
  }

  verifyApprovalToken(token) {
    if (typeof token !== "string" || !token.trim()) return false;
    const trimmed = token.trim();
    if (this.approvedIds.has(trimmed)) return true;
    if (this.config.approvalSecret) {
      const a = Buffer.from(trimmed, "utf8");
      const b = Buffer.from(this.config.approvalSecret, "utf8");
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return true;
      }
    }
    return false;
  }

  evaluate(request, now = new Date()) {
    const channel = String(request?.channel || "unknown").toLowerCase();
    const recipient = String(request?.recipient || "").trim();
    const dealId = request?.dealId ? String(request.dealId) : null;
    const isColdUnsolicited = request?.isColdUnsolicited !== false && !request?.inboundConsentRef;
    const day = utcDayKey(now);
    const currentCount = this.dailyCounts.get(day) || 0;

    let allowed = false;
    let reason = "blocked";

    if (!recipient) {
      reason = "missing_recipient";
    } else if (isColdUnsolicited) {
      reason = "cold_unsolicited_outbound_forbidden";
    } else if (this.config.mode !== "live") {
      reason = "outbound_mode_dry_run";
    } else if (this.config.requireHumanApproval && !this.verifyApprovalToken(request?.humanApprovalToken)) {
      reason = "human_approval_required";
    } else if (currentCount >= this.config.maxDailyCap) {
      reason = `daily_cap_exceeded (${currentCount}/${this.config.maxDailyCap})`;
    } else if (
      this.config.allowedRecipients &&
      !this.config.allowedRecipients.has(recipient.toLowerCase())
    ) {
      reason = "recipient_not_in_allowlist";
    } else {
      allowed = true;
      reason = "approved_live_dispatch";
      this.dailyCounts.set(day, currentCount + 1);
    }

    const auditEntry = {
      ts: now.toISOString(),
      gate: "OUTBOUND_POLICY_GATE",
      mode: this.config.mode,
      channel,
      deal_id: dealId,
      recipient_sha256_16: hashTarget(recipient),
      allowed,
      reason,
      daily_count: this.dailyCounts.get(day) || 0,
      daily_cap: this.config.maxDailyCap,
      require_human_approval: this.config.requireHumanApproval,
    };
    this._recordAudit(auditEntry);

    return {
      allowed,
      mode: this.config.mode,
      reason,
      audit: auditEntry,
    };
  }
}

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
      configured: Boolean(this.apiKey),
      agent_id: this.agentId || null,
      number_id: this.numberId || null,
      phone_number: this.phoneNumber || null,
      base_url: this.baseUrl,
    };
  }

  async getUsage() {
    if (!this.apiKey) return { ok: false, error: "AGENTPHONE_API_KEY not configured" };
    const res = await this.fetchImpl(`${this.baseUrl}/v1/usage`, {
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async sendMessage({ toNumber, body, dealId = null, humanApprovalToken = null, inboundConsentRef = null }) {
    const decision = this.policyGate.evaluate({
      channel: "agentphone_sms",
      recipient: toNumber,
      dealId,
      humanApprovalToken,
      inboundConsentRef,
      isColdUnsolicited: !inboundConsentRef,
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
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({}));
    return { dispatched: res.ok, status: res.status, policy: decision, data };
  }

  async placeCall({ toNumber, systemPrompt, initialGreeting, dealId = null, humanApprovalToken = null, inboundConsentRef = null }) {
    const decision = this.policyGate.evaluate({
      channel: "agentphone_voice",
      recipient: toNumber,
      dealId,
      humanApprovalToken,
      inboundConsentRef,
      isColdUnsolicited: !inboundConsentRef,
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
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({}));
    return { dispatched: res.ok, status: res.status, policy: decision, data };
  }
}

// ---------------------------------------------------------------------------
// 5. HTTP Control Plane Server
// ---------------------------------------------------------------------------

function verifySecret(headers, expectedSecret) {
  if (!expectedSecret) return true;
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
    return JSON.parse(raw);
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
          require_human_approval: policyGate.config.requireHumanApproval,
          max_daily_cap: policyGate.config.maxDailyCap,
          daily_count: policyGate.getDailyCount(),
        },
        agentphone: agentPhone.getPublicStatus(),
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
      if (!verifySecret(req.headers, sharedSecret)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      if (pathname === "/outbound/simulate") {
        const decision = policyGate.evaluate(body);
        return sendJson(res, decision.allowed ? 200 : 403, { ok: decision.allowed, decision });
      }
      if (body.channel === "agentphone_voice") {
        const result = await agentPhone.placeCall(body);
        return sendJson(res, result.dispatched ? 200 : 403, { ok: result.dispatched, ...result });
      }
      const result = await agentPhone.sendMessage(body);
      return sendJson(res, result.dispatched ? 200 : 403, { ok: result.dispatched, ...result });
    }

    const dealMatch = pathname.match(/^\/deals\/([a-zA-Z0-9_-]{1,80})\/transition$/);
    if (method === "POST" && dealMatch) {
      if (!verifySecret(req.headers, sharedSecret)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }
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
      if (!verifySecret(req.headers, sharedSecret)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }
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
      if (!verifySecret(req.headers, sharedSecret)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }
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
      if (!verifySecret(req.headers, sharedSecret)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized webhook secret" });
      }
      let payload;
      try {
        payload = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }

      if (pathname === "/webhook/deal-inbox") {
        const dealId = String(payload.brief_slug || payload.route_key || "inbox-deal").replace(/[^a-zA-Z0-9_-]/g, "-");
        const edgeRes = await graphStore.upsertEdge({
          sourceId: `deal:${dealId}`,
          targetId: `receipt:${payload.receipt?.receipt_id || payload.message_id || Date.now()}`,
          relation: "RECEIVED_BROKER_DOC",
          sourceRef: "realty-deal-inbox",
          payload: { legal_signals: payload.legal_signals || null },
        });
        return sendJson(res, 200, {
          ok: true,
          ingested: true,
          deal_id: dealId,
          fact_id: edgeRes.edge.fact_id,
          persisted_to_falkordb: edgeRes.persisted_to_falkordb,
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
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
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
