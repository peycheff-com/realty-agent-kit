import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { OPT_OUT_RE } from "./opt-out.mjs";

export { OPT_OUT_RE };

export const AUTOPILOT_DOC_TEMPLATES = Object.freeze({
  doc_request_act16_cadastre: {
    subject: "Verification request: occupancy permit (Act 16) and cadastre plan",
    body: "Hello, I am verifying this residential listing for a buyer. Could you confirm availability, whether the building holds a final occupancy permit (Act 16 / Gebrauchsgenehmigung), and whether the cadastre unit plan matches the advertised residential status?",
    greeting: "Hello, I am a digital assistant for Peycheff Realty verifying a residential listing. Could you confirm availability and whether the occupancy permit and cadastre unit plan are ready?",
  },
  doc_request_title_encumbrances: {
    subject: "Verification request: title registry and encumbrance status",
    body: "Hello, I am verifying this property for a buyer. Could you confirm whether the unit has clean individual title in the land registry with no registered mortgages, liens, or pending court entries?",
    greeting: "Hello, I am a digital assistant for Peycheff Realty following up on a residential listing. Could you confirm whether clean individual title and an encumbrance check are available?",
  },
  doc_request_total_fees_availability: {
    subject: "Verification request: total buyer fees, net area, and availability",
    body: "Hello, I am verifying this listing for a buyer. Could you confirm current availability, net built area excluding common parts, and any buyer-side agency commission or extra closing charges?",
    greeting: "Hello, I am a digital assistant for Peycheff Realty. Could you confirm current availability, net floor area excluding common parts, and any buyer-side commission?",
  },
  principal_backchannel_clearing: {
    subject: "Double opt-in clearing proposal: deed-anchored residential match",
    body: "Both sides have independently opted in for a confidential back-channel introduction anchored to the official deed benchmark. No private ceiling or reserve has been disclosed. Reply to confirm next steps and document verification.",
    greeting: "Hello, this is Ari, digital principal assistant at Peycheff Realty. Both sides have completed double opt-in for a deed-anchored residential match. May I share the clearing summary and verification checklist?",
  },
  principal_supply_vetting: {
    subject: "Supply verification & 30s cadastre walkthrough request",
    body: "Hello, this is Ari at Peycheff Realty. We have pre-read the listing X-Ray, portal duplicate spread, and local deed benchmark. Could you confirm availability, net area, registry status, and complete the 30-second cadastre verification link?",
    greeting: "Hello, this is Ari, digital principal assistant at Peycheff Realty calling about your residential listing. I have already reviewed the X-Ray and deed benchmark and have three brief verification questions.",
  },
});

const COOLDOWN_MS = 24 * 60 * 60 * 1000;
const PHONE_RE = /^\+[1-9]\d{6,14}$/;
const EMAIL_RE = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[^\s@<>]{2,24}$/;

export function loadOutboundPolicyConfig(env = process.env) {
  const rawCap = Number(env.OUTBOUND_MAX_DAILY_CAP ?? 10);
  const autopilotRequested =
    env.OUTBOUND_MODE === "autopilot" &&
    String(env.OUTBOUND_AUTOPILOT_ENABLED || "").toLowerCase() === "true";
  const mode = autopilotRequested
    ? "autopilot"
    : env.OUTBOUND_MODE === "live"
      ? "live"
      : "dry_run";
  const capCeiling = mode === "autopilot" ? 50 : 500;
  return {
    mode,
    requireHumanApproval: mode !== "autopilot",
    autopilotEnabled: mode === "autopilot",
    allowedRecipients: new Set(
      String(env.OUTBOUND_ALLOWED_RECIPIENTS || "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean)
    ),
    maxDailyCap: Number.isSafeInteger(rawCap) && rawCap >= 0 ? Math.min(rawCap, capCeiling) : 0,
    approvalSecret: String(env.OUTBOUND_APPROVAL_SECRET || "").trim(),
    auditLogPath: String(env.OUTBOUND_AUDIT_LOG_PATH || "").trim(),
    statePath: String(env.OUTBOUND_STATE_PATH || "").trim(),
    cooldownMs: Number.isFinite(Number(env.OUTBOUND_COOLDOWN_MS))
      ? Math.max(0, Number(env.OUTBOUND_COOLDOWN_MS))
      : COOLDOWN_MS,
  };
}

const day = (now) => now.toISOString().slice(0, 10);
const digest = (value) => createHash("sha256").update(String(value || "")).digest("hex");
export const hashTarget = (value) => digest(value).slice(0, 16);
const bounded = (s, max) => typeof s === "string" && s.trim().length > 0 && s.length <= max;
const channels = new Set(["agentphone_sms", "agentphone_voice", "outbound_email"]);

function isValidRecipient(channel, recipient) {
  if (typeof recipient !== "string") return false;
  if (channel === "outbound_email") return EMAIL_RE.test(recipient.trim());
  return PHONE_RE.test(recipient.trim());
}

function action(request) {
  const { channel, dealId, inboundConsentRef, recipient, toNumber, body, systemPrompt, initialGreeting } = request;
  const target = recipient ?? toNumber;
  if (
    !channels.has(channel) ||
    !bounded(dealId, 80) ||
    !bounded(inboundConsentRef, 256) ||
    (recipient && toNumber && recipient !== toNumber) ||
    !isValidRecipient(channel, target)
  ) {
    return null;
  }
  const content = channel === "agentphone_voice" ? [systemPrompt, initialGreeting] : [body];
  if (!content.every((s) => bounded(s, channel === "agentphone_voice" ? 4096 : 1600))) return null;
  return digest(JSON.stringify([channel, dealId, inboundConsentRef, target, ...content]));
}

export class OutboundPolicyGate {
  #approvals = new Map();
  #daily = new Map();
  #lastContacted = new Map();
  #optOut = new Set();
  #stateUnreadable = false;

  constructor(config = loadOutboundPolicyConfig()) {
    const mode = config.mode === "autopilot" && config.autopilotEnabled ? "autopilot" : config.mode === "live" ? "live" : "dry_run";
    this.config = {
      ...config,
      mode,
      requireHumanApproval: mode !== "autopilot",
      autopilotEnabled: mode === "autopilot",
      cooldownMs: Number.isFinite(config.cooldownMs) ? config.cooldownMs : COOLDOWN_MS,
    };
    this.auditLog = [];
    this.#loadPersistentState();
  }

  #loadPersistentState() {
    if (!this.config.statePath) return;
    try {
      const parsed = JSON.parse(readFileSync(this.config.statePath, "utf8"));
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed.daily || {})) {
          if (Number.isSafeInteger(v) && v >= 0) this.#daily.set(k, v);
        }
        for (const [k, v] of Object.entries(parsed.lastContacted || {})) {
          if (Number.isFinite(v)) this.#lastContacted.set(k, v);
        }
        for (const h of Array.isArray(parsed.optOut) ? parsed.optOut : []) {
          if (typeof h === "string" && h.length > 0) this.#optOut.add(h);
        }
      }
    } catch (error) {
      // A missing file is a fresh start. A damaged one may hold opt-outs, so
      // nothing is sent and nothing overwrites it until someone repairs it.
      if (error?.code !== "ENOENT") this.#stateUnreadable = true;
    }
  }

  #savePersistentState() {
    if (!this.config.statePath) return true;
    if (this.#stateUnreadable) return false;
    try {
      mkdirSync(dirname(this.config.statePath), { recursive: true });
      const tmp = `${this.config.statePath}.${process.pid}.tmp`;
      const snapshot = {
        daily: Object.fromEntries(this.#daily.entries()),
        lastContacted: Object.fromEntries(this.#lastContacted.entries()),
        optOut: [...this.#optOut.values()],
      };
      writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600 });
      renameSync(tmp, this.config.statePath);
      return true;
    } catch {
      return false;
    }
  }

  getDailyCount(now = new Date()) {
    return this.#daily.get(day(now)) || 0;
  }

  recordOptOut(recipient) {
    if (!recipient || typeof recipient !== "string") return null;
    const h = hashTarget(recipient.trim().toLowerCase());
    this.recordOptOutHash(h);
    return h;
  }

  /** Returns false when the opt-out holds in memory but could not be saved. */
  recordOptOutHash(hash) {
    this.#optOut.add(hash);
    return this.#savePersistentState();
  }

  isOptedOut(recipient) {
    if (!recipient || typeof recipient !== "string") return false;
    return this.#optOut.has(hashTarget(recipient.trim().toLowerCase()));
  }

  registerHumanApproval(request, now = new Date()) {
    if (
      this.config.mode !== "live" ||
      request?.humanApproved !== true ||
      request?.isColdUnsolicited === true ||
      !this.config.allowedRecipients?.has(request.recipient ?? request.toNumber)
    ) {
      return null;
    }
    const binding = action(request);
    if (!binding) return null;
    for (const [id, info] of this.#approvals) if (info.until <= +now) this.#approvals.delete(id);
    if (this.#approvals.size >= 128) return null;
    const id = randomUUID();
    this.#approvals.set(digest(id), { binding, until: +now + 5 * 60 * 1000 });
    return id;
  }

  evaluate(request, now = new Date(), { preview = false } = {}) {
    const { channel, dealId, inboundConsentRef, listingRef, templateId, humanApprovalToken } = request || {};
    const recipient = request?.recipient ?? request?.toNumber;
    const recipientNorm = typeof recipient === "string" ? recipient.trim() : "";
    const recipientHash = recipientNorm ? hashTarget(recipientNorm.toLowerCase()) : null;
    const count = this.getDailyCount(now);
    let allowed = false;
    let reason;

    if (!recipientNorm || !isValidRecipient(channel, recipientNorm)) {
      reason = recipientNorm ? "invalid_recipient" : "missing_recipient";
    } else if (this.#optOut.has(recipientHash)) {
      reason = "recipient_opted_out";
    } else if (this.#stateUnreadable) {
      reason = "state_unreadable";
    } else if (this.config.mode === "autopilot") {
      const ref = inboundConsentRef || listingRef;
      const lastTs = this.#lastContacted.get(recipientHash);
      if (!channels.has(channel)) reason = "unsupported_channel";
      else if (request?.isColdUnsolicited === true) reason = "cold_unsolicited_outbound_forbidden";
      else if (!bounded(dealId, 80) || !bounded(ref, 256)) reason = "missing_deal_or_listing_ref";
      else if (!templateId || !Object.hasOwn(AUTOPILOT_DOC_TEMPLATES, templateId)) reason = "autopilot_template_required";
      else if (this.config.allowedRecipients.size > 0 && !this.config.allowedRecipients.has(recipientNorm)) {
        reason = "recipient_not_in_allowlist";
      } else if (!(count < this.config.maxDailyCap)) {
        reason = "daily_cap_exceeded";
      } else if (lastTs !== undefined && +now - lastTs < this.config.cooldownMs) {
        reason = "recipient_cooldown_active";
      } else {
        allowed = true;
        reason = preview ? "would_allow_autopilot" : "autopilot_doc_request_dispatched";
        if (!preview) {
          this.#daily.set(day(now), count + 1);
          this.#lastContacted.set(recipientHash, +now);
          if (!this.#savePersistentState()) {
            this.#daily.set(day(now), count);
            if (lastTs === undefined) this.#lastContacted.delete(recipientHash);
            else this.#lastContacted.set(recipientHash, lastTs);
            allowed = false;
            reason = "state_persistence_unavailable";
          }
        }
      }
    } else {
      const id = digest(typeof humanApprovalToken === "string" ? humanApprovalToken : "");
      const grant = this.#approvals.get(id);
      if (!bounded(inboundConsentRef, 256) || request.isColdUnsolicited === true) {
        reason = "cold_unsolicited_outbound_forbidden";
      } else if (this.config.mode !== "live") {
        reason = "outbound_mode_dry_run";
      } else if (!grant || grant.until <= +now || grant.binding !== action(request)) {
        reason = "human_approval_required";
      } else if (!this.config.allowedRecipients?.has(recipientNorm)) {
        reason = "recipient_not_in_allowlist";
      } else if (!(count < this.config.maxDailyCap)) {
        reason = "daily_cap_exceeded";
      } else {
        allowed = true;
        reason = preview ? "would_allow" : "approved_live_dispatch";
        if (!preview) {
          this.#approvals.delete(id);
          this.#daily.set(day(now), count + 1);
          this.#savePersistentState();
        }
      }
    }

    const audit = {
      ts: now.toISOString(),
      gate: "OUTBOUND_POLICY_GATE",
      mode: this.config.mode,
      preview,
      channel: channels.has(channel) ? channel : "other",
      template_id: templateId && Object.hasOwn(AUTOPILOT_DOC_TEMPLATES, templateId) ? templateId : null,
      deal_sha256_16: dealId ? hashTarget(dealId) : null,
      recipient_sha256_16: recipientHash,
      allowed,
      reason,
      daily_count: this.getDailyCount(now),
      daily_cap: this.config.maxDailyCap,
      require_human_approval: this.config.requireHumanApproval,
    };
    this.auditLog.push(audit);
    if (this.auditLog.length > 500) this.auditLog.shift();
    if (this.config.auditLogPath && !preview) {
      try {
        mkdirSync(dirname(this.config.auditLogPath), { recursive: true });
        appendFileSync(this.config.auditLogPath, JSON.stringify(audit) + "\n", { mode: 0o600 });
      } catch {
        audit.allowed = false;
        audit.reason = "audit_unavailable";
        return { allowed: false, mode: this.config.mode, reason: audit.reason, audit };
      }
    }
    return { allowed, mode: this.config.mode, reason, audit };
  }
}
