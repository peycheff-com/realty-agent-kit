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

export const CONTROL_PLANE_VERSION = "3.0.0";
const MAX_BODY_BYTES = 128 * 1024;
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_XRAY_URL = "https://realty.peycheff.com/api/xray";
const DEFAULT_VERIFY_UNIT_BASE_URL = "https://realty.peycheff.com/verify-unit";
const DEFAULT_OG_BASE_URL = "https://realty.peycheff.com/og/eu";
const DEFAULT_USER_AGENT = "realty-agent-kit-control-plane/3.0";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_AGENTPHONE_BASE_URL = "https://api.agentphone.ai";
const EUROPE_MARKETS_SUMMARY = Object.freeze({ countries: 33, languages: 25, portals: 52 });

function escapeHtmlAttr(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatCompactEur(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "—";
  return `€${Math.round(num).toLocaleString("en-US")}`;
}

export function buildVisualDealEmailHtml({
  title = "European Residential Verification",
  subtitle = "",
  body = "",
  corridor = "eu",
  country = "EU",
  ogImageUrl = "",
  askingEur = null,
  benchmarkEur = null,
  benchmarkPerSqmEur = null,
  allInEur = null,
  areaSqm = null,
  spreadPct = null,
  ctaLabel = "Confirm availability in 1 tap",
  ctaUrl = DEFAULT_VERIFY_UNIT_BASE_URL,
  dealId = "",
  replyTo = "deals@peycheff.com",
} = {}) {
  const safeSlug = String(corridor || country || "europe")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "europe";
  const resolvedOg =
    typeof ogImageUrl === "string" && /^https:\/\/realty\.peycheff\.com\/og\/.+\.png(?:\?.*)?$/i.test(ogImageUrl)
      ? ogImageUrl
      : `${DEFAULT_OG_BASE_URL}/${encodeURIComponent(safeSlug)}.png`;
  const resolvedCta =
    typeof ctaUrl === "string" && /^https:\/\/realty\.peycheff\.com\//i.test(ctaUrl)
      ? ctaUrl
      : DEFAULT_VERIFY_UNIT_BASE_URL;

  const askingDisplay = formatCompactEur(askingEur);
  const benchmarkDisplay = Number.isFinite(Number(benchmarkEur)) && Number(benchmarkEur) > 0
    ? formatCompactEur(benchmarkEur)
    : Number.isFinite(Number(benchmarkPerSqmEur)) && Number(benchmarkPerSqmEur) > 0
      ? `${formatCompactEur(benchmarkPerSqmEur)}/m²`
      : "Registry ref";
  const allInDisplay = formatCompactEur(allInEur);

  const numericSpread = Number(spreadPct);
  const verdictLabel = Number.isFinite(numericSpread) && spreadPct !== null && spreadPct !== ""
    ? numericSpread <= -2
      ? `Fair price (${numericSpread.toFixed(1)}% vs deeds)`
      : `${numericSpread >= 0 ? "+" : ""}${numericSpread.toFixed(1)}% vs official deeds`
    : areaSqm
      ? `${areaSqm} m² verified inquiry`
      : "Sealed principal inquiry";

  const contextTag = [String(country || "EU").toUpperCase(), areaSqm ? `${areaSqm} m²` : null]
    .filter(Boolean)
    .join(", ");

  // Keep editorial prose concise and free of bullet lists or em-dash clutter.
  const firstCleanLine = String(subtitle || body || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s•*-]+/, "").trim())
    .find((line) => line.length > 18 && !/^hello,?$|^to qualify/i.test(line) && !/^https?:\/\//i.test(line));
  const summaryLine =
    firstCleanLine ||
    "A verified principal is reviewing this apartment. Confirm availability and true net area in one tap. Buyer identity and ceiling stay sealed.";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtmlAttr(title)}</title>
<style>
  @media only screen and (max-width: 520px) {
    .outer-pad { padding: 14px 10px !important; }
    .card-pad { padding: 20px 18px 22px !important; }
    .metric-cell { display: block !important; width: 100% !important; padding: 12px 0 !important; border-right: none !important; border-bottom: 1px solid #E6E0D6 !important; }
    .metric-cell-last { border-bottom: none !important; padding-bottom: 2px !important; }
    .cta-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
    .hero-title { font-size: 21px !important; line-height: 1.24 !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:#F2EDE5;color:#141413;-webkit-font-smoothing:antialiased;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Inter','Segoe UI',Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F2EDE5;width:100%;">
    <tr>
      <td align="center" class="outer-pad" style="padding:28px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background-color:#FCFBF8;border:1px solid #DFD8CC;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#111113;padding:15px 24px;border-bottom:1px solid #242321;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="font-size:15px;font-weight:600;letter-spacing:-0.015em;color:#F5F2EC;">Peycheff <span style="font-weight:400;color:#B5ACA0;">Realty</span></td>
                  <td align="right" style="font-size:12px;color:#B5ACA0;font-variant-numeric:tabular-nums;">${escapeHtmlAttr(dealId || "Private Deal Pass")}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background-color:#09090B;padding:0;line-height:0;">
              <img src="${escapeHtmlAttr(resolvedOg)}" alt="${escapeHtmlAttr(title)}" width="600" height="315" style="display:block;width:100%;max-width:600px;height:auto;border:0;background-color:#09090B;color:#F3EEE6;font-size:14px;">
            </td>
          </tr>
          <tr>
            <td class="card-pad" style="padding:24px 28px 26px;">
              <div style="margin-bottom:12px;">
                <span style="display:inline-block;padding:5px 12px;border-radius:999px;background-color:#F4E8CF;border:1px solid #E3CFA5;font-size:12.5px;font-weight:600;color:#3A2C16;letter-spacing:-0.01em;">${escapeHtmlAttr(verdictLabel)}</span>
                ${contextTag ? `<span style="display:inline-block;margin-left:8px;font-size:12.5px;color:#6E665C;">${escapeHtmlAttr(contextTag)}</span>` : ""}
              </div>
              <h1 class="hero-title" style="margin:0 0 10px;font-size:24px;line-height:1.2;font-weight:600;letter-spacing:-0.025em;color:#141413;">${escapeHtmlAttr(title)}</h1>
              <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#4A4640;">${escapeHtmlAttr(summaryLine)}</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid #E6E0D6;border-bottom:1px solid #E6E0D6;margin-bottom:22px;">
                <tr>
                  <td class="metric-cell" width="33.33%" valign="top" style="padding:14px 12px 14px 0;border-right:1px solid #E6E0D6;">
                    <div style="font-size:12.5px;font-weight:500;color:#6E665C;margin-bottom:4px;">Asking</div>
                    <div style="font-size:22px;line-height:1.15;font-weight:600;letter-spacing:-0.02em;color:#141413;font-variant-numeric:tabular-nums;">${escapeHtmlAttr(askingDisplay)}</div>
                  </td>
                  <td class="metric-cell" width="33.33%" valign="top" style="padding:14px 12px;border-right:1px solid #E6E0D6;">
                    <div style="font-size:12.5px;font-weight:500;color:#6E665C;margin-bottom:4px;">Official Benchmark</div>
                    <div style="font-size:22px;line-height:1.15;font-weight:600;letter-spacing:-0.02em;color:#141413;font-variant-numeric:tabular-nums;">${escapeHtmlAttr(benchmarkDisplay)}</div>
                  </td>
                  <td class="metric-cell metric-cell-last" width="33.33%" valign="top" style="padding:14px 0 14px 12px;">
                    <div style="font-size:12.5px;font-weight:500;color:#6E665C;margin-bottom:4px;">All-In Cash</div>
                    <div style="font-size:22px;line-height:1.15;font-weight:600;letter-spacing:-0.02em;color:#141413;font-variant-numeric:tabular-nums;">${escapeHtmlAttr(allInDisplay)}</div>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="left">
                    <a href="${escapeHtmlAttr(resolvedCta)}" class="cta-btn" style="display:inline-block;background-color:#141413;color:#FAF8F4;text-decoration:none;font-size:15px;font-weight:600;line-height:1.2;padding:15px 24px;border-radius:999px;letter-spacing:-0.01em;">${escapeHtmlAttr(ctaLabel)}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F7F3EC;padding:14px 28px;border-top:1px solid #E6E0D6;font-size:12.5px;line-height:1.5;color:#6E665C;">
              Reply directly to <span style="color:#141413;font-weight:500;">${escapeHtmlAttr(replyTo)}</span>. Private buyer ceiling and identity stay sealed until mutual opt-in.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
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

  async sendEmail({ toEmail, subject, body, html = null, card = null, dealId = null, listingRef = null, inboundConsentRef = null, templateId = null, humanApprovalToken = null }) {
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
    const renderedHtml =
      typeof html === "string" && html.trim().length > 0
        ? html
        : buildVisualDealEmailHtml({
            title: card?.title || subject || "European Residential Verification",
            subtitle: card?.subtitle || "",
            body,
            corridor: card?.corridor || "eu",
            country: card?.country || "EU",
            ogImageUrl: card?.ogImageUrl || "",
            askingEur: card?.askingEur ?? null,
            benchmarkEur: card?.benchmarkEur ?? null,
            benchmarkPerSqmEur: card?.benchmarkPerSqmEur ?? null,
            allInEur: card?.allInEur ?? null,
            areaSqm: card?.areaSqm ?? null,
            spreadPct: card?.spreadPct ?? null,
            ctaLabel: card?.ctaLabel || "Confirm availability in 1 tap",
            ctaUrl: card?.ctaUrl || DEFAULT_VERIFY_UNIT_BASE_URL,
            dealId: dealId || "",
            replyTo: dealId ? `deals+${dealId}@peycheff.com` : this.fromAddress,
          });
    if (this.resendApiKey) {
      const res = await this.fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ from: this.fromAddress, to: [toEmail], subject, text: body, html: renderedHtml }),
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
        body: JSON.stringify({ from: this.fromAddress, to: toEmail, subject, text: body, html: renderedHtml, dealId }),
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
// 4b. Ari Principal Memory Graph & Back-Channel Coordinator (v2.3.0)
// ---------------------------------------------------------------------------

const PRINCIPAL_MIN_EUR = 15_000;
const PRINCIPAL_MAX_EUR = 50_000_000;

function sanitizeIdPart(value, fallback = "ref", maxLen = 64) {
  const cleaned = String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, "-")
    .slice(0, maxLen);
  return cleaned || fallback;
}

function clampInt(value, min, max) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export class PrincipalCoordinator {
  #intents = new Map();
  #matches = new Map();
  #vettings = new Map();
  #signingKey;

  constructor({
    graphStore,
    policyGate,
    agentPhone = null,
    emailClient = null,
    statePath = "",
    verifyUnitBaseUrl = DEFAULT_VERIFY_UNIT_BASE_URL,
    signingSecret = "",
    recentDuplicatesRef = [],
  } = {}) {
    this.graphStore = graphStore;
    this.policyGate = policyGate;
    this.agentPhone = agentPhone;
    this.emailClient = emailClient;
    this.statePath = String(statePath || "").trim();
    this.verifyUnitBaseUrl = String(verifyUnitBaseUrl || DEFAULT_VERIFY_UNIT_BASE_URL).replace(/\/$/, "");
    this.recentDuplicatesRef = recentDuplicatesRef;
    this.#signingKey = signingSecret
      ? crypto.createHash("sha256").update(`verify-unit:${signingSecret}`).digest()
      : crypto.randomBytes(32);
    this.#loadState();
  }

  #loadState() {
    if (!this.statePath) return;
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
      if (parsed && typeof parsed === "object") {
        for (const item of Array.isArray(parsed.intents) ? parsed.intents : []) {
          if (item?.intent_id) this.#intents.set(item.intent_id, item);
        }
        for (const item of Array.isArray(parsed.matches) ? parsed.matches : []) {
          if (item?.match_id) this.#matches.set(item.match_id, item);
        }
        for (const item of Array.isArray(parsed.vettings) ? parsed.vettings : []) {
          if (item?.vet_id) this.#vettings.set(item.vet_id, item);
        }
      }
    } catch {
      // Fresh principal state will be written on first mutation.
    }
  }

  #saveState() {
    if (!this.statePath) return true;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.${process.pid}.tmp`;
      const snapshot = {
        version: CONTROL_PLANE_VERSION,
        intents: [...this.#intents.values()],
        matches: [...this.#matches.values()],
        vettings: [...this.#vettings.values()],
      };
      writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600 });
      renameSync(tmp, this.statePath);
      return true;
    } catch {
      return false;
    }
  }

  getPublicCounts() {
    return {
      intents: this.#intents.size,
      matches: this.#matches.size,
      vettings: this.#vettings.size,
    };
  }

  async recordIntent(body = {}) {
    const side = String(body.side || "").trim().toLowerCase();
    if (side !== "buyer" && side !== "seller") {
      throw Object.assign(new Error("side must be 'buyer' or 'seller'"), { statusCode: 400 });
    }
    const principalId = String(body.principal_id || body.actor_id || "").trim();
    if (!principalId || principalId.length > 128) {
      throw Object.assign(new Error("principal_id is required"), { statusCode: 400 });
    }
    const corridor = String(body.corridor || "").trim().toLowerCase();
    const listingRef = String(body.listing_ref || body.listing_url || "").trim();
    if (!corridor && !listingRef) {
      throw Object.assign(new Error("corridor or listing_ref is required"), { statusCode: 400 });
    }

    if (side === "buyer" && body.reserve_eur !== undefined) {
      throw Object.assign(new Error("buyer intent must supply ceiling_eur, not reserve_eur"), { statusCode: 400 });
    }
    if (side === "seller" && body.ceiling_eur !== undefined) {
      throw Object.assign(new Error("seller intent must supply reserve_eur, not ceiling_eur"), { statusCode: 400 });
    }

    const rawBound = side === "buyer" ? body.ceiling_eur : body.reserve_eur;
    const boundEur = Number(rawBound);
    if (!Number.isFinite(boundEur) || boundEur < PRINCIPAL_MIN_EUR || boundEur > PRINCIPAL_MAX_EUR) {
      throw Object.assign(
        new Error(`${side === "buyer" ? "ceiling_eur" : "reserve_eur"} must be between ${PRINCIPAL_MIN_EUR} and ${PRINCIPAL_MAX_EUR}`),
        { statusCode: 400 }
      );
    }

    const areaSqm = Number.isFinite(Number(body.area_sqm)) && Number(body.area_sqm) > 0 ? Number(body.area_sqm) : null;
    const deedBenchmarkEur = Number.isFinite(Number(body.deed_benchmark_eur)) && Number(body.deed_benchmark_eur) > 0
      ? Math.round(Number(body.deed_benchmark_eur))
      : Number.isFinite(Number(body.deed_benchmark_eur_sqm)) && areaSqm
        ? Math.round(Number(body.deed_benchmark_eur_sqm) * areaSqm)
        : null;

    const now = new Date().toISOString();
    const validAt = body.valid_at ? String(body.valid_at) : now;
    const invalidAt = body.invalid_at ? String(body.invalid_at) : null;
    const intentId = `int_${side[0]}_${crypto.randomBytes(6).toString("hex")}`;
    const principalHash = hashTarget(`principal:${side}:${principalId}`);
    const commitmentSha256 = crypto
      .createHash("sha256")
      .update(`${intentId}:${side}:${Math.round(boundEur)}`)
      .digest("hex");

    if (body.supersede_intent_id && this.#intents.has(body.supersede_intent_id)) {
      const prev = this.#intents.get(body.supersede_intent_id);
      if (prev && prev.side === side && prev.principal_hash === principalHash && prev.fact_id) {
        prev.status = "superseded";
        prev.invalid_at = validAt;
        try {
          await this.graphStore.invalidateEdge(prev.fact_id, validAt);
        } catch {
          // Best-effort edge invalidation if prior edge was not in memory.
        }
      }
    }

    const targetNode = listingRef
      ? `listing:${hashTarget(listingRef)}`
      : `corridor:${sanitizeIdPart(corridor, "eu")}`;

    // Never write raw private ceiling_eur or reserve_eur into graph edges.
    const edgeRes = await this.graphStore.upsertEdge({
      sourceId: `principal:${principalHash}`,
      targetId: targetNode,
      relation: side === "buyer" ? "BUYER_CEILING_INTENT" : "SELLER_RESERVE_INTENT",
      validAt,
      invalidAt,
      sourceRef: "ari-principal",
      confidence: 1.0,
      payload: {
        intent_id: intentId,
        side,
        corridor: corridor || null,
        listing_hash: listingRef ? hashTarget(listingRef) : null,
        commitment_sha256: commitmentSha256,
        currency: "EUR",
        confidential: true,
      },
    });

    const stored = {
      intent_id: intentId,
      side,
      principal_hash: principalHash,
      corridor: corridor || null,
      listing_ref: listingRef || null,
      area_sqm: areaSqm,
      deed_benchmark_eur: deedBenchmarkEur,
      // Confidential bound lives strictly inside private vault, never returned cross-side.
      private_bound_eur: Math.round(boundEur),
      commitment_sha256: commitmentSha256,
      valid_at: validAt,
      invalid_at: invalidAt,
      recorded_at: now,
      status: "active",
      fact_id: edgeRes.edge.fact_id,
    };
    this.#intents.set(intentId, stored);
    this.#saveState();

    return {
      ok: true,
      intent_id: intentId,
      side,
      principal_ref: `principal:${principalHash}`,
      corridor: stored.corridor,
      listing_ref: stored.listing_ref,
      deed_benchmark_eur: deedBenchmarkEur,
      status: "active",
      confidential_vault_stored: true,
      commitment_sha256: commitmentSha256,
      valid_at: validAt,
      invalid_at: invalidAt,
      fact_id: edgeRes.edge.fact_id,
      persisted_to_falkordb: edgeRes.persisted_to_falkordb,
    };
  }

  async processOptIn(body = {}) {
    const actorSide = String(body.actor_side || body.side || "").trim().toLowerCase();
    if (actorSide !== "buyer" && actorSide !== "seller") {
      throw Object.assign(new Error("actor_side must be 'buyer' or 'seller'"), { statusCode: 400 });
    }
    if (typeof body.opt_in !== "boolean") {
      throw Object.assign(new Error("opt_in boolean is required"), { statusCode: 400 });
    }

    let match = body.match_id ? this.#matches.get(String(body.match_id)) : null;
    const buyerIntentId = String(body.buyer_intent_id || match?.buyer_intent_id || "").trim();
    const sellerIntentId = String(body.seller_intent_id || match?.seller_intent_id || "").trim();
    if (!buyerIntentId || !sellerIntentId) {
      throw Object.assign(new Error("buyer_intent_id and seller_intent_id are required"), { statusCode: 400 });
    }

    const buyerIntent = this.#intents.get(buyerIntentId);
    const sellerIntent = this.#intents.get(sellerIntentId);
    if (!buyerIntent || buyerIntent.side !== "buyer") {
      throw Object.assign(new Error("Unknown buyer_intent_id"), { statusCode: 404 });
    }
    if (!sellerIntent || sellerIntent.side !== "seller") {
      throw Object.assign(new Error("Unknown seller_intent_id"), { statusCode: 404 });
    }

    const matchId =
      match?.match_id ||
      String(body.match_id || `mch_${hashTarget(`${buyerIntentId}:${sellerIntentId}`)}`);
    if (!match) {
      match = this.#matches.get(matchId) || null;
    }

    if (!match) {
      match = {
        match_id: matchId,
        buyer_intent_id: buyerIntentId,
        seller_intent_id: sellerIntentId,
        buyer_opted_in: false,
        seller_opted_in: false,
        declined_by: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        status: "pending_counterparty_opt_in",
        clearing_proposal: null,
      };
      this.#matches.set(matchId, match);
    }

    const now = new Date().toISOString();
    if (actorSide === "buyer") match.buyer_opted_in = body.opt_in;
    else match.seller_opted_in = body.opt_in;
    if (!body.opt_in) {
      match.declined_by = actorSide;
      match.status = "declined";
      match.clearing_proposal = null;
    }
    match.updated_at = now;

    const optInEdge = await this.graphStore.upsertEdge({
      sourceId: `match:${matchId}`,
      targetId: `intent:${actorSide === "buyer" ? buyerIntentId : sellerIntentId}`,
      relation: body.opt_in ? "PRINCIPAL_OPT_IN" : "PRINCIPAL_OPT_OUT",
      validAt: now,
      sourceRef: "ari-principal",
      payload: { match_id: matchId, side: actorSide, opt_in: body.opt_in },
    });

    // Strict Double Opt-In Gate: reveal NOTHING until both sides opt in.
    if (!match.buyer_opted_in || !match.seller_opted_in) {
      match.status = body.opt_in ? "pending_counterparty_opt_in" : "declined";
      this.#saveState();
      return {
        ok: true,
        match_id: matchId,
        status: match.status,
        double_opt_in_complete: false,
        buyer_opted_in: match.buyer_opted_in,
        seller_opted_in: match.seller_opted_in,
        revealed: false,
        clearing_proposal: null,
        outbound_policy: null,
        fact_id: optInEdge.edge.fact_id,
        persisted_to_falkordb: optInEdge.persisted_to_falkordb,
      };
    }

    // Both sides opted in: compute deed-anchored back-channel clearing without leaking ceiling/reserve.
    const buyerCeiling = buyerIntent.private_bound_eur;
    const sellerReserve = sellerIntent.private_bound_eur;
    if (buyerCeiling < sellerReserve) {
      match.status = "no_clearing_overlap";
      match.clearing_proposal = null;
      this.#saveState();
      const noOverlapEdge = await this.graphStore.upsertEdge({
        sourceId: `match:${matchId}`,
        targetId: `clearing:${matchId}`,
        relation: "BACKCHANNEL_NO_OVERLAP",
        validAt: now,
        sourceRef: "ari-principal",
        payload: { match_id: matchId, feasible: false },
      });
      return {
        ok: true,
        match_id: matchId,
        status: "no_clearing_overlap",
        double_opt_in_complete: true,
        buyer_opted_in: true,
        seller_opted_in: true,
        revealed: false,
        clearing_proposal: {
          feasible: false,
          reason: "no_overlap_within_confidential_bounds",
        },
        outbound_policy: null,
        fact_id: noOverlapEdge.edge.fact_id,
        persisted_to_falkordb: noOverlapEdge.persisted_to_falkordb,
      };
    }

    const deedBenchmarkEur =
      Number.isFinite(Number(body.deed_benchmark_eur)) && Number(body.deed_benchmark_eur) > 0
        ? Math.round(Number(body.deed_benchmark_eur))
        : buyerIntent.deed_benchmark_eur || sellerIntent.deed_benchmark_eur || null;

    const midpoint = Math.round((buyerCeiling + sellerReserve) / 2);
    let clearingPriceEur = midpoint;
    let clearingMethod = "confidential_midpoint";
    let deedDeltaPct = null;

    if (deedBenchmarkEur) {
      const anchored = clampInt(deedBenchmarkEur, sellerReserve, buyerCeiling);
      clearingPriceEur = clampInt(anchored * 0.6 + midpoint * 0.4, sellerReserve, buyerCeiling);
      clearingMethod = "deed_anchored_blend";
      deedDeltaPct = Number((((clearingPriceEur - deedBenchmarkEur) / deedBenchmarkEur) * 100).toFixed(2));
    }

    const dealId = sanitizeIdPart(body.deal_id || `principal-${matchId}`, "principal-match", 80);
    const corridor = buyerIntent.corridor || sellerIntent.corridor || "eu";
    const listingRef = sellerIntent.listing_ref || buyerIntent.listing_ref || `corridor:${corridor}`;
    const proposalSummary = deedBenchmarkEur
      ? `Double opt-in clearing proposal for ${corridor}: EUR ${clearingPriceEur.toLocaleString("en-US")} (${deedDeltaPct >= 0 ? "+" : ""}${deedDeltaPct}% vs EUR ${deedBenchmarkEur.toLocaleString("en-US")} official deed benchmark). Confidential bounds remain sealed.`
      : `Double opt-in clearing proposal for ${corridor}: EUR ${clearingPriceEur.toLocaleString("en-US")}. Confidential bounds remain sealed.`;

    const clearingProposal = {
      feasible: true,
      deal_id: dealId,
      corridor,
      listing_ref: listingRef,
      clearing_price_eur: clearingPriceEur,
      deed_benchmark_eur: deedBenchmarkEur,
      deed_delta_pct: deedDeltaPct,
      clearing_method: clearingMethod,
      confidential_bounds_disclosed: false,
      summary: proposalSummary,
      proposed_at: now,
    };

    match.status = "clearing_proposed";
    match.clearing_proposal = clearingProposal;

    const clearingEdge = await this.graphStore.upsertEdge({
      sourceId: `match:${matchId}`,
      targetId: `deal:${dealId}`,
      relation: "BACKCHANNEL_CLEARING_PROPOSED",
      validAt: now,
      sourceRef: "ari-principal",
      payload: {
        match_id: matchId,
        clearing_price_eur: clearingPriceEur,
        deed_benchmark_eur: deedBenchmarkEur,
        clearing_method: clearingMethod,
      },
    });

    // Route through OutboundPolicyGate (live dispatch if requested + channel/recipient provided, else policy preview).
    const dispatchChannel = body.dispatch_channel || body.channel || "outbound_email";
    const recipient = body.recipient || body.toEmail || body.toNumber || "";
    const consentRef = body.inbound_consent_ref || `double-opt-in:${matchId}`;
    let outboundResult = null;
    if (body.dispatch === true && recipient) {
      if (dispatchChannel === "outbound_email" && this.emailClient) {
        outboundResult = await this.emailClient.sendEmail({
          toEmail: recipient,
          subject: AUTOPILOT_DOC_TEMPLATES.principal_backchannel_clearing.subject,
          body: `${AUTOPILOT_DOC_TEMPLATES.principal_backchannel_clearing.body}\n\n${proposalSummary}`,
          card: {
            title: `Double Opt-In Match · ${corridor.toUpperCase()}`,
            subtitle: proposalSummary,
            corridor,
            country: corridor.slice(0, 2).toUpperCase(),
            askingEur: clearingPriceEur,
            benchmarkEur: deedBenchmarkEur,
            allInEur: Math.round(clearingPriceEur * 1.06),
            spreadPct: deedDeltaPct,
            ctaLabel: "Confirm availability in 1 tap",
            ctaUrl: `${this.verifyUnitBaseUrl}?deal_id=${encodeURIComponent(dealId)}`,
          },
          dealId,
          listingRef,
          inboundConsentRef: consentRef,
          templateId: "principal_backchannel_clearing",
          humanApprovalToken: body.human_approval_token || null,
        });
      } else if (dispatchChannel === "agentphone_voice" && this.agentPhone) {
        outboundResult = await this.agentPhone.placeCall({
          toNumber: recipient,
          systemPrompt: `${AUTOPILOT_DOC_TEMPLATES.principal_backchannel_clearing.body} ${proposalSummary} Never disclose buyer ceiling or seller reserve.`,
          initialGreeting: AUTOPILOT_DOC_TEMPLATES.principal_backchannel_clearing.greeting,
          dealId,
          listingRef,
          inboundConsentRef: consentRef,
          templateId: "principal_backchannel_clearing",
          humanApprovalToken: body.human_approval_token || null,
        });
      } else if (dispatchChannel === "agentphone_sms" && this.agentPhone) {
        outboundResult = await this.agentPhone.sendMessage({
          toNumber: recipient,
          body: `${AUTOPILOT_DOC_TEMPLATES.principal_backchannel_clearing.body} ${proposalSummary}`,
          dealId,
          listingRef,
          inboundConsentRef: consentRef,
          templateId: "principal_backchannel_clearing",
          humanApprovalToken: body.human_approval_token || null,
        });
      }
    }

    const outboundPolicy = outboundResult
      ? {
          dispatched: Boolean(outboundResult.dispatched),
          channel: dispatchChannel,
          policy: outboundResult.policy,
          error: outboundResult.error || null,
        }
      : {
          dispatched: false,
          channel: dispatchChannel,
          policy: this.policyGate.evaluate(
            {
              channel: dispatchChannel,
              recipient: recipient || (dispatchChannel === "outbound_email" ? "deals@peycheff.com" : "+359888000000"),
              body: proposalSummary,
              dealId,
              listingRef,
              inboundConsentRef: consentRef,
              templateId: "principal_backchannel_clearing",
              humanApprovalToken: body.human_approval_token || null,
              isColdUnsolicited: false,
            },
            new Date(),
            { preview: true }
          ),
        };

    this.#saveState();
    return {
      ok: true,
      match_id: matchId,
      status: "clearing_proposed",
      double_opt_in_complete: true,
      buyer_opted_in: true,
      seller_opted_in: true,
      revealed: true,
      clearing_proposal: clearingProposal,
      outbound_policy: outboundPolicy,
      fact_id: clearingEdge.edge.fact_id,
      persisted_to_falkordb: clearingEdge.persisted_to_falkordb,
    };
  }

  async vetListing(body = {}) {
    const listingUrl = String(body.listing_url || body.listing_ref || "").trim();
    if (!listingUrl) {
      throw Object.assign(new Error("listing_url or listing_ref is required"), { statusCode: 400 });
    }
    const country = String(body.country || "BG").trim().toUpperCase().slice(0, 2);
    const city = String(body.city || "").trim();
    const corridor = String(body.corridor || `${country.toLowerCase()}-${(city || "prime").toLowerCase().replace(/[^a-z0-9]/g, "")}`);
    const askingEur = Number(body.asking_eur ?? body.price_eur ?? 0);
    const areaSqm = Number(body.area_sqm ?? 0);
    if (!Number.isFinite(askingEur) || askingEur < PRINCIPAL_MIN_EUR || askingEur > PRINCIPAL_MAX_EUR) {
      throw Object.assign(new Error("asking_eur must be a valid residential amount in EUR"), { statusCode: 400 });
    }
    if (!Number.isFinite(areaSqm) || areaSqm < 10 || areaSqm > 2000) {
      throw Object.assign(new Error("area_sqm must be between 10 and 2000"), { statusCode: 400 });
    }

    const askPerSqm = Math.round(askingEur / areaSqm);
    const deedBenchmarkEurSqm = Number.isFinite(Number(body.deed_benchmark_eur_sqm)) && Number(body.deed_benchmark_eur_sqm) > 0
      ? Math.round(Number(body.deed_benchmark_eur_sqm))
      : Math.round(askPerSqm * 0.9);
    const spreadPct = Number((((askPerSqm - deedBenchmarkEurSqm) / Math.max(deedBenchmarkEurSqm, 1)) * 100).toFixed(1));
    const closingRate = Number.isFinite(Number(body.closing_rate)) ? Number(body.closing_rate) : 0.065;
    const estimatedClosingEur = Math.round(askingEur * closingRate);
    const landedTotalEur = Math.round(askingEur + estimatedClosingEur);

    // Check duplicate spread from explicit input or recentDuplicates buffer
    const dupMatch = this.recentDuplicatesRef.find(
      (r) => r.listing_url === listingUrl || r.match_url === listingUrl
    );
    const duplicateMatchEur = Number.isFinite(Number(body.duplicate_match_eur))
      ? Math.round(Number(body.duplicate_match_eur))
      : dupMatch?.match_price_eur ?? null;
    const duplicateSpreadEur = Number.isFinite(Number(body.duplicate_spread_eur))
      ? Math.round(Number(body.duplicate_spread_eur))
      : duplicateMatchEur !== null
        ? Math.max(0, Math.round(askingEur - duplicateMatchEur))
        : dupMatch?.savings_eur ?? 0;
    const duplicatePortal = String(body.duplicate_portal || (dupMatch ? "cross_portal_match" : "")).trim() || null;

    const redFlags = [];
    if (spreadPct > 12) redFlags.push(`Asking price is +${spreadPct}% above official deed benchmark (EUR ${deedBenchmarkEurSqm}/m2).`);
    if (duplicateSpreadEur > 0) redFlags.push(`Cross-portal duplicate detected with EUR ${duplicateSpreadEur.toLocaleString("en-US")} markup.`);
    if (Array.isArray(body.red_flags)) {
      for (const f of body.red_flags.slice(0, 5)) {
        if (typeof f === "string" && f.trim()) redFlags.push(f.trim());
      }
    }

    const vettingScore = clampInt(
      100 - Math.max(0, spreadPct * 1.6) - (duplicateSpreadEur > 0 ? Math.min(25, duplicateSpreadEur / 1000) : 0),
      10,
      100
    );

    const vetId = `vet_${crypto.randomBytes(6).toString("hex")}`;
    const dealId = sanitizeIdPart(body.deal_id || `vet-${country.toLowerCase()}-${vetId.slice(-6)}`, "vet-deal", 80);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 72 * 60 * 60 * 1000).toISOString();
    const sig = crypto
      .createHmac("sha256", this.#signingKey)
      .update(`${vetId}:${dealId}:${expiresAt}`)
      .digest("hex")
      .slice(0, 24);
    const verifyUnitUrl = `${this.verifyUnitBaseUrl}?vet_id=${encodeURIComponent(vetId)}&deal_id=${encodeURIComponent(dealId)}&expires=${encodeURIComponent(expiresAt)}&sig=${sig}&duration=30s&mode=3d_cadastre`;

    const dupClause = duplicateSpreadEur > 0
      ? ` We also spotted a cross-portal duplicate priced EUR ${duplicateSpreadEur.toLocaleString("en-US")} lower${duplicatePortal ? ` (${duplicatePortal})` : ""}.`
      : "";
    const titleLabel = String(body.listing_title || `${country} ${city || corridor} ${areaSqm}m2 unit`).slice(0, 100);

    const preReadScripts = {
      agentphone_voice: {
        template_id: "principal_supply_vetting",
        opening_sentence: `Hello, this is Ari at Peycheff Realty calling regarding ${titleLabel} listed at EUR ${askingEur.toLocaleString("en-US")} (${askPerSqm} EUR/m2, ${spreadPct >= 0 ? "+" : ""}${spreadPct}% vs the local deed benchmark of ${deedBenchmarkEurSqm} EUR/m2).${dupClause} May I run three quick 60-second verification checks?`,
        system_prompt: [
          `Persona: Ari Principal (Peycheff Realty). Pre-read complete before sentence #1.`,
          `X-Ray: EUR ${askingEur} / ${areaSqm}m2 = EUR ${askPerSqm}/m2 vs deed benchmark EUR ${deedBenchmarkEurSqm}/m2 (${spreadPct >= 0 ? "+" : ""}${spreadPct}%).`,
          duplicateSpreadEur > 0 ? `Duplicate spread: EUR ${duplicateSpreadEur} lower listing detected.` : `Duplicate spread: none recorded.`,
          `Tasks: (1) Confirm unit availability and exact net interior area excluding common parts; (2) Confirm clean registry/occupancy status for ${country}; (3) Invite broker/seller to tap the 30s 3D/cadastre verify-unit link: ${verifyUnitUrl}.`,
          `Strict boundary: Never disclose any buyer ceiling, buyer identity, or private contact details.`,
        ].join("\n"),
      },
      agentphone_sms: {
        template_id: "principal_supply_vetting",
        body: `Ari @ Peycheff Realty: Pre-read X-Ray on ${titleLabel} (${askPerSqm} EUR/m2 vs ${deedBenchmarkEurSqm} EUR/m2 deed${duplicateSpreadEur > 0 ? `, EUR ${duplicateSpreadEur} dup spread` : ""}). Confirm availability, net m2 & complete 30s 3D/cadastre check: ${verifyUnitUrl}`,
      },
      deals_email: {
        from: "deals@peycheff.com",
        reply_to: `deals+${dealId}@peycheff.com`,
        template_id: "principal_supply_vetting",
        subject: `${titleLabel} — Confirm availability in 1 tap`,
        og_image_url: `${DEFAULT_OG_BASE_URL}/${encodeURIComponent(corridor)}.png`,
        cta_label: "Confirm availability in 1 tap",
        body: [
          `${titleLabel} (${listingUrl})`,
          `Asking ${formatCompactEur(askingEur)} · Official Benchmark ${formatCompactEur(deedBenchmarkEurSqm)}/m² (${spreadPct >= 0 ? "+" : ""}${spreadPct}%) · All-In Cash ${formatCompactEur(landedTotalEur)}.`,
          `Confirm availability and complete the 30-second cadastre check: ${verifyUnitUrl}`,
        ].join("\n\n"),
        html: buildVisualDealEmailHtml({
          title: titleLabel,
          subtitle: `Confirm current availability and net floor area for this ${areaSqm} m² listing.${dupClause}`,
          corridor,
          country,
          ogImageUrl: `${DEFAULT_OG_BASE_URL}/${encodeURIComponent(corridor)}.png`,
          askingEur: Math.round(askingEur),
          benchmarkPerSqmEur: deedBenchmarkEurSqm,
          allInEur: landedTotalEur,
          areaSqm,
          spreadPct,
          ctaLabel: "Confirm availability in 1 tap",
          ctaUrl: verifyUnitUrl,
          dealId,
          replyTo: `deals+${dealId}@peycheff.com`,
        }),
      },
    };

    const verifyUnit = {
      url: verifyUnitUrl,
      vet_id: vetId,
      signature: sig,
      expires_at: expiresAt,
      duration_seconds: 30,
      mode: "3d_cadastre",
      checklist: [
        "30s continuous unedited camera walkthrough from entry door to primary window",
        "Live cadastre / parcel ID overlay verification against advertised unit",
        "Net interior floorplan vs gross common-parts confirmation",
      ],
    };

    const edgeRes = await this.graphStore.upsertEdge({
      sourceId: `deal:${dealId}`,
      targetId: `vet:${vetId}`,
      relation: "SUPPLY_VETTING_CREATED",
      validAt: now.toISOString(),
      sourceRef: "ari-principal",
      confidence: Number((vettingScore / 100).toFixed(2)),
      payload: {
        country,
        corridor,
        ask_eur_sqm: askPerSqm,
        deed_benchmark_eur_sqm: deedBenchmarkEurSqm,
        spread_pct: spreadPct,
        duplicate_spread_eur: duplicateSpreadEur,
        vetting_score: vettingScore,
      },
    });

    const previewChannel = body.broker_phone ? "agentphone_voice" : "outbound_email";
    const previewRecipient = body.broker_phone || body.broker_email || "deals@peycheff.com";
    const outboundPolicyPreview = this.policyGate.evaluate(
      {
        channel: previewChannel,
        recipient: previewRecipient,
        body: preReadScripts.agentphone_sms.body,
        systemPrompt: preReadScripts.agentphone_voice.system_prompt,
        initialGreeting: preReadScripts.agentphone_voice.opening_sentence,
        dealId,
        listingRef: listingUrl,
        templateId: "principal_supply_vetting",
        isColdUnsolicited: false,
      },
      now,
      { preview: true }
    );

    const record = {
      vet_id: vetId,
      deal_id: dealId,
      country,
      corridor,
      listing_hash: hashTarget(listingUrl),
      vetting_score: vettingScore,
      spread_pct: spreadPct,
      duplicate_spread_eur: duplicateSpreadEur,
      verify_unit_url: verifyUnitUrl,
      created_at: now.toISOString(),
    };
    this.#vettings.set(vetId, record);
    this.#saveState();

    return {
      ok: true,
      vet_id: vetId,
      deal_id: dealId,
      country,
      corridor,
      xray_summary: {
        asking_eur: Math.round(askingEur),
        area_sqm: areaSqm,
        ask_eur_sqm: askPerSqm,
        deed_benchmark_eur_sqm: deedBenchmarkEurSqm,
        spread_pct: spreadPct,
        estimated_closing_eur: estimatedClosingEur,
        landed_total_eur: landedTotalEur,
        vetting_score: vettingScore,
        red_flags: redFlags,
      },
      duplicate_summary: {
        detected: duplicateSpreadEur > 0,
        duplicate_match_eur: duplicateMatchEur,
        duplicate_spread_eur: duplicateSpreadEur,
        duplicate_portal: duplicatePortal,
      },
      pre_read_scripts: preReadScripts,
      verify_unit: verifyUnit,
      outbound_policy_preview: outboundPolicyPreview,
      fact_id: edgeRes.edge.fact_id,
      persisted_to_falkordb: edgeRes.persisted_to_falkordb,
    };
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
  const principalCoordinator =
    options.principalCoordinator ||
    new PrincipalCoordinator({
      graphStore,
      policyGate,
      agentPhone,
      emailClient,
      statePath: options.principalStatePath ?? env.PRINCIPAL_STATE_PATH ?? "",
      verifyUnitBaseUrl: options.verifyUnitBaseUrl || env.VERIFY_UNIT_BASE_URL || DEFAULT_VERIFY_UNIT_BASE_URL,
      signingSecret: sharedSecret || env.VERIFY_UNIT_SIGNING_SECRET || "",
      recentDuplicatesRef: recentDuplicates,
    });

  return async function handleRequest(req, res) {
    const method = (req.method || "GET").toUpperCase();
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/healthz") {
      if (!verifySecret(req.headers, sharedSecret)) {
        return sendJson(res, 200, { ok: true, service: "realty-control-plane", version: CONTROL_PLANE_VERSION });
      }
      const deep = url.searchParams.get("deep") === "1";
      const deps = {};
      if (deep) {
        deps.falkordb = await graphStore.ping();
      }
      return sendJson(res, 200, {
        ok: true,
        service: "realty-control-plane",
        version: CONTROL_PLANE_VERSION,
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
        principal: principalCoordinator.getPublicCounts(),
        europe_markets: EUROPE_MARKETS_SUMMARY,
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
      if (!verifySecret(req.headers, sharedSecret)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }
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
      const apSecret = env.AGENTPHONE_WEBHOOK_SECRET || "";
      if (!apSecret) return sendJson(res, 503, { ok: false, error: "AgentPhone webhook is not configured" });
      const chunks = [];
      let total = 0;
      for await (const c of req) {
        total += c.length;
        if (total > MAX_BODY_BYTES) return sendJson(res, 413, { ok: false, error: "Payload too large" });
        chunks.push(c);
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const ts = String(req.headers["x-webhook-timestamp"] || "");
      const sig = String(req.headers["x-webhook-signature"] || "");
      const expected = "sha256=" + crypto.createHmac("sha256", apSecret).update(`${ts}.${rawBody}`).digest("hex");
      if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
        return sendJson(res, 401, { ok: false, error: "Invalid AgentPhone webhook signature" });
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

    if (method === "POST" && pathname === "/principal/intent") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      try {
        const result = await principalCoordinator.recordIntent(body);
        return sendJson(res, 201, result);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && pathname === "/principal/match/opt-in") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      try {
        const result = await principalCoordinator.processOptIn(body);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && pathname === "/principal/vet-listing") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      try {
        const result = await principalCoordinator.vetListing(body);
        return sendJson(res, 201, result);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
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
        // The deal-inbox worker sends fingerprints of a sender who asked to stop, never the address.
        const hashes = (Array.isArray(payload.opt_out_hashes) ? payload.opt_out_hashes : [])
          .filter((hash) => /^[0-9a-f]{16}$/.test(String(hash)))
          .slice(0, 4);
        const textSample = String(payload.subject || payload.subject_redacted || "") + " " + String(payload.body_redacted || payload.text || "");
        if (payload.from_email && OPT_OUT_RE.test(textSample)) {
          hashes.push(hashTarget(String(payload.from_email).trim().toLowerCase()));
        }
        const saved = hashes.map((hash) => policyGate.recordOptOutHash(hash));
        const optedOut = hashes.length > 0;
        if (saved.includes(false)) {
          return sendJson(res, 503, { ok: false, error: "Opt-out could not be saved" });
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
