/**
 * Cloudflare Email Routing Worker (cloudflare/agentic-inbox pattern)
 * Dedicated deal inboxes: brief-<slug>@realty.peycheff.com
 *
 * Parses raw MIME broker replies & attachment filenames, extracts Balkan legal/registry
 * signals (BG Act 16, GR HTK, SI Zemljiska knjiga, RS uknjizeno/neuknjizeno, MK Imoten list),
 * redacts buyer email/phone/IBAN/ID PII, and forwards structured JSON to a configured webhook.
 */

const MAX_RAW_EMAIL_BYTES = 2 * 1024 * 1024;
const MAX_MIME_DEPTH = 4;
const USER_AGENT = "balkan-realty-agent-kit/1.0";
const BRIEF_RECIPIENT_RX = /^brief-([a-z0-9][a-z0-9-]{1,62})@realty\.peycheff\.com$/i;

/**
 * Extract the brief slug from a `brief-<slug>@realty.peycheff.com` address.
 * @param {string} addressHeader
 * @returns {string|null}
 */
export function extractBriefSlug(addressHeader) {
  if (typeof addressHeader !== "string" || !addressHeader.trim()) return null;
  const emailMatch = addressHeader.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  const candidate = emailMatch ? emailMatch[0] : addressHeader.trim();
  const m = candidate.match(BRIEF_RECIPIENT_RX);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Decode RFC 2047 encoded-word header fragments (`=?UTF-8?B?...?=` / `=?UTF-8?Q?...?=`).
 * @param {string} value
 */
function decodeMimeWords(value) {
  if (typeof value !== "string" || !value.includes("=?")) return value || "";
  return value.replace(
    /=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi,
    (_full, _charset, encoding, payload) => {
      try {
        if (encoding.toUpperCase() === "B") {
          const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
          return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        }
        const q = payload
          .replace(/_/g, " ")
          .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
        const bytes = Uint8Array.from(q, (c) => c.charCodeAt(0));
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      } catch {
        return payload;
      }
    }
  );
}

/**
 * Decode quoted-printable transfer encoding to UTF-8 text.
 * @param {string} input
 */
function decodeQuotedPrintable(input) {
  const unfolded = input.replace(/=\r?\n/g, "");
  const bytes = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    if (unfolded[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff);
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
}

/**
 * Decode MIME part body according to Content-Transfer-Encoding.
 * @param {string} body
 * @param {string} transferEncoding
 */
function decodeTransferBody(body, transferEncoding) {
  const enc = (transferEncoding || "").trim().toLowerCase();
  if (enc === "quoted-printable") {
    return decodeQuotedPrintable(body);
  }
  if (enc === "base64") {
    try {
      const compact = body.replace(/\s+/g, "");
      const bytes = Uint8Array.from(atob(compact), (c) => c.charCodeAt(0));
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {
      return body;
    }
  }
  return body;
}

/**
 * Parse RFC 5322 header block into a lowercase-keyed map.
 * @param {string} headerBlock
 * @returns {Record<string, string>}
 */
function parseHeaders(headerBlock) {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const headers = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim().toLowerCase();
    const val = line.slice(sep + 1).trim();
    if (key in headers) {
      headers[key] = `${headers[key]}, ${val}`;
    } else {
      headers[key] = val;
    }
  }
  return headers;
}

/**
 * Extract filename parameter from Content-Disposition or Content-Type headers.
 * @param {Record<string, string>} headers
 * @returns {string|null}
 */
function extractAttachmentFilename(headers) {
  const combined = `${headers["content-disposition"] || ""}; ${headers["content-type"] || ""}`;
  const rfc2231 = combined.match(/(?:filename|name)\*\s*=\s*(?:[^']*'[^']*')([^;\r\n]+)/i);
  if (rfc2231) {
    try {
      return decodeURIComponent(rfc2231[1].trim().replace(/^"|"$/g, ""));
    } catch {
      return rfc2231[1].trim().replace(/^"|"$/g, "");
    }
  }
  const quoted = combined.match(/(?:filename|name)\s*=\s*"([^"]+)"/i);
  if (quoted) return decodeMimeWords(quoted[1].trim());
  const bare = combined.match(/(?:filename|name)\s*=\s*([^;\s]+)/i);
  if (bare) return decodeMimeWords(bare[1].trim());
  return null;
}

function stripHtml(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Recursively walk MIME parts to gather text bodies and attachment filenames.
 */
function walkMimeEntity(rawEntity, acc, depth = 0) {
  if (depth > MAX_MIME_DEPTH) return;
  const splitMatch = rawEntity.match(/\r?\n\r?\n/);
  const headerBlock = splitMatch ? rawEntity.slice(0, splitMatch.index) : rawEntity;
  const body = splitMatch ? rawEntity.slice(splitMatch.index + splitMatch[0].length) : "";
  const headers = parseHeaders(headerBlock);

  const contentType = headers["content-type"] || "text/plain; charset=utf-8";
  const disposition = (headers["content-disposition"] || "").toLowerCase();
  const filename = extractAttachmentFilename(headers);

  if (filename && (disposition.includes("attachment") || !/^text\/(plain|html)/i.test(contentType))) {
    acc.attachments.push(filename);
    return;
  }

  const boundaryMatch = contentType.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
  if (/^multipart\//i.test(contentType) && boundaryMatch) {
    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const delimiter = `--${boundary}`;
    const parts = body.split(delimiter).slice(1);
    for (const part of parts) {
      if (part.startsWith("--")) break;
      const cleaned = part.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      if (cleaned.trim()) {
        walkMimeEntity(cleaned, acc, depth + 1);
      }
    }
    return;
  }

  if (filename) {
    acc.attachments.push(filename);
  }

  const decoded = decodeTransferBody(body, headers["content-transfer-encoding"] || "");
  if (/^text\/plain/i.test(contentType)) {
    acc.plainParts.push(decoded.trim());
  } else if (/^text\/html/i.test(contentType)) {
    acc.htmlParts.push(stripHtml(decoded));
  }
}

/**
 * Parse a raw RFC 5322 / MIME broker email into structured fields and attachment filenames.
 * @param {string} rawMime
 * @param {{ from?: string, to?: string }} [metadata]
 */
export function parseBrokerEmail(rawMime, metadata = {}) {
  const source = typeof rawMime === "string" ? rawMime : "";
  const splitMatch = source.match(/\r?\n\r?\n/);
  const topHeaders = parseHeaders(splitMatch ? source.slice(0, splitMatch.index) : source);

  const acc = { plainParts: [], htmlParts: [], attachments: [] };
  walkMimeEntity(source, acc, 0);

  const toHeader = metadata.to || topHeaders.to || "";
  const fromHeader = metadata.from || topHeaders.from || "";
  const subject = decodeMimeWords(topHeaders.subject || "");
  const textBody = (
    acc.plainParts.length > 0 ? acc.plainParts.join("\n\n") : acc.htmlParts.join("\n\n")
  ).trim();
  const attachments = [...new Set(acc.attachments)];

  return {
    briefSlug: extractBriefSlug(toHeader),
    from: decodeMimeWords(fromHeader),
    to: decodeMimeWords(toHeader),
    subject,
    date: topHeaders.date || null,
    messageId: topHeaders["message-id"] || null,
    textBody,
    attachments,
    hasAttachments: attachments.length > 0,
  };
}

/**
 * Redact buyer email addresses, phone numbers, IBANs, and labeled national IDs before forwarding.
 * Preserves numeric property prices (EUR/m2) and legal codes (Act 16).
 * @param {string} input
 * @returns {string}
 */
export function redactPii(input) {
  if (typeof input !== "string" || !input) return "";

  let out = input;

  // 1. Email addresses (including mailto:)
  out = out.replace(
    /\b(?:mailto:)?[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi,
    "[REDACTED_EMAIL]"
  );

  // 2. IBANs (e.g. BG80 BNBG 9661 1020 3456 78, GR16..., SI56..., RS35..., MK07...)
  out = out.replace(
    /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,4})?\b/g,
    "[REDACTED_IBAN]"
  );

  // 3. Labeled personal IDs (EGN / JMBG / EMŠO / AFM / Passport)
  out = out.replace(
    /\b(EGN|ЕГН|JMBG|ЈМБГ|EMŠO|EMSO|AFM|ΑΦΜ|Passport|ID\s*No\.?)(\s*[:#-]?\s*)([A-Z0-9-]{6,15})\b/gi,
    "$1$2[REDACTED_ID]"
  );

  // 4. International phone numbers (+359, +30, +386, +381, +389, 00..., etc.)
  out = out.replace(
    /(?<!\w)(?:\+|00)\d{1,3}[\s./()-]*\d(?:[\s./()-]*\d){6,12}(?!\w)/g,
    "[REDACTED_PHONE]"
  );

  // 5. Local Balkan mobile/landline numbers starting with 0 (e.g. 0888 123 456, 064/123-4567, 0889444555)
  // Negative lookahead avoids matching currency amounts.
  out = out.replace(
    /\b0[1-9]\d{1,2}(?:[\s./-]?\d{2,4}){2,3}\b(?!\s*(?:€|EUR|BGN|RSD|MKD|m2|m²))/gi,
    "[REDACTED_PHONE]"
  );

  return out;
}

/**
 * Normalize Latin diacritics for reliable Balkan legal-term matching.
 * @param {string} value
 */
function foldLatin(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Detect Balkan property legal & registry signals from email text and attachment filenames.
 * @param {string} text
 * @param {string[]} [attachments]
 */
export function extractLegalSignals(text, attachments = []) {
  const safeText = typeof text === "string" ? text : "";
  const safeAttachments = Array.isArray(attachments)
    ? attachments.filter((a) => typeof a === "string" && a.trim())
    : [];

  const normalizedAttachments = safeAttachments.map((name) => ({
    raw: name,
    searchable: foldLatin(name.replace(/[_\-.]+/g, " ")),
  }));

  const corpus = [
    foldLatin(safeText),
    ...normalizedAttachments.map((a) => a.searchable),
  ].join("\n");

  const positive = new Set();
  const blockers = new Set();
  const countries = new Set();
  const matchedAttachments = new Set();

  const recordAttachmentMatches = (rx) => {
    for (const item of normalizedAttachments) {
      if (rx.test(item.searchable)) {
        matchedAttachments.add(item.raw);
      }
    }
  };

  // Bulgaria: Act 16 / Act 14 / Act 15
  const missingAct16Rx = /(?:no|without|missing|bez|без|няма)\s+(?:act|akt|акт)\s*16\b/i;
  const act16Rx = /(?:\b(?:act|akt)\s*16\b|акт\s*16|разрешение за ползване)/i;
  const act1415Rx = /(?:\b(?:act|akt)\s*(?:14|15)\b|акт\s*(?:14|15))/i;

  if (missingAct16Rx.test(corpus)) {
    blockers.add("missing_act_16");
    countries.add("BG");
  } else if (act16Rx.test(corpus)) {
    positive.add("act_16");
    countries.add("BG");
    recordAttachmentMatches(act16Rx);
  }
  if (act1415Rx.test(corpus)) {
    blockers.add("pre_act_16_stage");
    countries.add("BG");
    recordAttachmentMatches(act1415Rx);
  }

  // Greece: HTK (Electronic Building ID)
  const missingHtkRx = /(?:no|without|missing|χωρίς)\s+(?:htk|ητκ|electronic building id)/i;
  const htkRx = /(?:\bhtk\b|ητκ|\belectronic building id\b|ηλεκτρονική ταυτότητα κτιρίου)/i;
  if (missingHtkRx.test(corpus)) {
    blockers.add("missing_htk");
    countries.add("GR");
  } else if (htkRx.test(corpus)) {
    positive.add("htk");
    countries.add("GR");
    recordAttachmentMatches(htkRx);
  }

  // Slovenia: Zemljiska knjiga / ZK izpisek / uporabno dovoljenje
  const zkRx = /(?:\bzemljiska\s+knjiga\b|\bzk\s+izpisek\b|\bzemljiskoknjizn|\buporabno\s+dovoljenje\b)/i;
  if (zkRx.test(corpus)) {
    positive.add("zemljiska_knjiga");
    countries.add("SI");
    recordAttachmentMatches(zkRx);
  }

  // Serbia: neuknjizeno (blocker) vs uknjizeno (positive)
  const neuknjizenoRx = /(?:\bneuknjizeno\b|неукњижено|\bnije\s+uknjizeno\b|није\s+укњижено)/i;
  const uknjizenoRx = /(?:(?<![a-z])uknjizeno\b|(?<![а-яА-Я])укњижено)/i;
  if (neuknjizenoRx.test(corpus)) {
    blockers.add("neuknjizeno");
    countries.add("RS");
    recordAttachmentMatches(neuknjizenoRx);
  }
  // Check for standalone positive uknjizeno (excluding negated phrases)
  const strippedNegations = corpus.replace(neuknjizenoRx, " ");
  if (uknjizenoRx.test(strippedNegations)) {
    positive.add("uknjizeno");
    countries.add("RS");
    recordAttachmentMatches(uknjizenoRx);
  }

  // North Macedonia: Imoten list (AKN)
  const imotenListRx = /(?:\bimoten\s+list\b|имотен\s+лист|\bakn\b)/i;
  if (imotenListRx.test(corpus)) {
    positive.add("imoten_list");
    countries.add("MK");
    recordAttachmentMatches(imotenListRx);
  }

  const detected = [...new Set([...positive, ...blockers])];
  return {
    detected,
    positive: [...positive],
    blockers: [...blockers],
    countries: [...countries],
    matchedAttachments: [...matchedAttachments],
  };
}

/**
 * Read a ReadableStream up to a strict byte cap.
 * @param {ReadableStream<Uint8Array>} stream
 * @param {number} maxBytes
 */
async function readBoundedStream(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Email exceeds ${maxBytes} byte limit`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export default {
  async email(message, env, ctx) {
    const slug = extractBriefSlug(message.to || "");
    if (!slug) {
      message.setReject("Recipient must match brief-<slug>@realty.peycheff.com");
      return;
    }

    const rawMime = await readBoundedStream(message.raw, MAX_RAW_EMAIL_BYTES);
    const parsed = parseBrokerEmail(rawMime, {
      from: message.from,
      to: message.to,
    });

    const legalSignals = extractLegalSignals(
      `${parsed.subject}\n${parsed.textBody}`,
      parsed.attachments
    );

    const payload = {
      schema: "balkan-realty.deal-inbox.v1",
      received_at: new Date().toISOString(),
      brief_slug: slug,
      recipient: `brief-${slug}@realty.peycheff.com`,
      sender_redacted: redactPii(parsed.from),
      subject_redacted: redactPii(parsed.subject),
      message_id: parsed.messageId,
      body_redacted: redactPii(parsed.textBody).slice(0, 12_000),
      attachments: parsed.attachments.map((name) => redactPii(name)),
      legal_signals: legalSignals,
    };

    const forwardTasks = [];

    if (env.INBOX_WEBHOOK_URL) {
      const headers = {
        "content-type": "application/json",
        "user-agent": USER_AGENT,
      };
      if (env.INBOX_WEBHOOK_SECRET) {
        headers["x-webhook-secret"] = env.INBOX_WEBHOOK_SECRET;
      }
      forwardTasks.push(
        fetch(env.INBOX_WEBHOOK_URL, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        })
      );
    }

    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      const summary = [
        `[Deal Inbox | brief-${slug}]`,
        `Subject: ${payload.subject_redacted.slice(0, 100)}`,
        `Signals: ${legalSignals.detected.length ? legalSignals.detected.join(", ") : "none detected"}`,
        legalSignals.blockers.length ? `Blockers: ${legalSignals.blockers.join(", ")}` : null,
        payload.attachments.length ? `Files: ${payload.attachments.slice(0, 5).join(", ")}` : null,
      ]
        .filter(Boolean)
        .join("\n");

      forwardTasks.push(
        fetch(
          `https://api.telegram.org/bot${encodeURIComponent(env.TELEGRAM_BOT_TOKEN)}/sendMessage`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "user-agent": USER_AGENT,
            },
            body: JSON.stringify({
              chat_id: env.TELEGRAM_CHAT_ID,
              text: summary,
              disable_web_page_preview: true,
            }),
          }
        )
      );
    }

    if (forwardTasks.length > 0 && ctx?.waitUntil) {
      ctx.waitUntil(Promise.allSettled(forwardTasks));
    } else if (forwardTasks.length > 0) {
      await Promise.allSettled(forwardTasks);
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/healthz") {
      return Response.json({
        ok: true,
        service: "balkan-deal-inbox-worker",
        pattern: "brief-<slug>@realty.peycheff.com",
        webhook_configured: Boolean(env.INBOX_WEBHOOK_URL),
        telegram_configured: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
      });
    }
    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  },
};
