/**
 * Cloudflare Agentic Inbox Worker (`realty-deal-inbox`)
 * Supports:
 *   - `deals@peycheff.com` and `deals+<slug>@peycheff.com`
 *   - Legacy `brief-<slug>@realty.peycheff.com`
 *
 * Parses raw MIME broker replies & attachment filenames, extracts EU/Balkan legal/registry
 * signals (BG Act 16, GR HTK, ES Nota Simple, FR DPE, SI ZK, RS uknjizeno/neuknjizeno,
 * MK Imoten list, DE/AT Grundbuch), redacts PII, emits an HMAC-SHA256 broker-response receipt,
 * archives redacted payload + receipt to R2 (`peycheff-personal-artifacts`), dispatches webhook,
 * and gates any outbound Cloudflare Email Service behind `OUTBOUND_ENABLED=false`.
 */

import { OPT_OUT_RE } from "../control-plane/opt-out.mjs";

const MAX_RAW_EMAIL_BYTES = 2 * 1024 * 1024;
const MAX_MIME_DEPTH = 4;
const USER_AGENT = "realty-agent-kit-deal-inbox/3.0";
const BRIEF_RECIPIENT_RX = /^brief-([a-z0-9][a-z0-9-]{1,62})@realty\.peycheff\.com$/i;
const DEALS_RECIPIENT_RX = /^deals(?:\+([a-z0-9][a-z0-9-]{0,62}))?@peycheff\.com$/i;

/**
 * Extract the brief slug from a `brief-<slug>@realty.peycheff.com` or `deals[+<slug>]@peycheff.com` address.
 * @param {string} addressHeader
 * @returns {string|null}
 */
export function extractBriefSlug(addressHeader) {
  if (typeof addressHeader !== "string" || !addressHeader.trim()) return null;
  const emailMatch = addressHeader.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  const candidate = emailMatch ? emailMatch[0] : addressHeader.trim();
  const briefMatch = candidate.match(BRIEF_RECIPIENT_RX);
  if (briefMatch) return briefMatch[1].toLowerCase();
  const dealsMatch = candidate.match(DEALS_RECIPIENT_RX);
  if (dealsMatch) return (dealsMatch[1] || "general").toLowerCase();
  return null;
}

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

function decodeTransferBody(body, transferEncoding) {
  const enc = (transferEncoding || "").trim().toLowerCase();
  if (enc === "quoted-printable") return decodeQuotedPrintable(body);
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

function parseHeaders(headerBlock) {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const headers = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim().toLowerCase();
    const val = line.slice(sep + 1).trim();
    headers[key] = key in headers ? `${headers[key]}, ${val}` : val;
  }
  return headers;
}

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
      if (cleaned.trim()) walkMimeEntity(cleaned, acc, depth + 1);
    }
    return;
  }

  if (filename) acc.attachments.push(filename);

  const decoded = decodeTransferBody(body, headers["content-transfer-encoding"] || "");
  if (/^text\/plain/i.test(contentType)) acc.plainParts.push(decoded.trim());
  else if (/^text\/html/i.test(contentType)) acc.htmlParts.push(stripHtml(decoded));
}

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
    // `from` prefers the envelope, which can be a bounce address; a reply names its author here.
    headerFrom: decodeMimeWords(topHeaders.from || ""),
    to: decodeMimeWords(toHeader),
    subject,
    date: topHeaders.date || null,
    messageId: topHeaders["message-id"] || null,
    textBody,
    attachments,
    hasAttachments: attachments.length > 0,
  };
}

export function redactPii(input) {
  if (typeof input !== "string" || !input) return "";
  let out = input;
  out = out.replace(/\b(?:mailto:)?[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi, "[REDACTED_EMAIL]");
  out = out.replace(/\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,4})?\b/g, "[REDACTED_IBAN]");
  out = out.replace(
    /\b(EGN|ЕГН|JMBG|ЈМБГ|EMŠO|EMSO|AFM|ΑΦΜ|NIE|NIF|DNI|Steuer-ID|Passport|ID\s*No\.?)(\s*[:#-]?\s*)([A-Z0-9-]{6,15})\b/gi,
    "$1$2[REDACTED_ID]"
  );
  out = out.replace(/(?<!\w)(?:\+|00)\d{1,3}[\s./()-]*\d(?:[\s./()-]*\d){6,12}(?!\w)/g, "[REDACTED_PHONE]");
  out = out.replace(
    /\b0[1-9]\d{1,2}(?:[\s./-]?\d{2,4}){2,3}\b(?!\s*(?:€|EUR|BGN|RSD|MKD|m2|m²))/gi,
    "[REDACTED_PHONE]"
  );
  return out;
}

function foldLatin(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Detect EU + Balkan property legal & registry signals:
 * BG Act 16, GR HTK, ES Nota Simple, FR DPE, SI ZK, RS uknjizeno/neuknjizeno, MK Imoten list, DE/AT Grundbuch.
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

  const corpus = [foldLatin(safeText), ...normalizedAttachments.map((a) => a.searchable)].join("\n");

  const positive = new Set();
  const blockers = new Set();
  const countries = new Set();
  const matchedAttachments = new Set();

  const recordAttachmentMatches = (rx) => {
    for (const item of normalizedAttachments) {
      if (rx.test(item.searchable)) matchedAttachments.add(item.raw);
    }
  };

  // BG: Act 16 / Act 14 / Act 15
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

  // GR: HTK (Electronic Building ID)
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

  // ES: Nota Simple (Registro de la Propiedad)
  const notaSimpleRx = /(?:\bnota\s+simple\b|\bregistro\s+de\s+la\s+propiedad\b)/i;
  if (notaSimpleRx.test(corpus)) {
    positive.add("nota_simple");
    countries.add("ES");
    recordAttachmentMatches(notaSimpleRx);
  }

  // FR: DPE (Diagnostic de Performance Energetique) + F/G passoire thermique blocker
  const dpeBlockerRx = /\bdpe\s*[:=]?\s*[fg]\b|\bpassoire\s+thermique\b/i;
  const dpeRx = /(?:\bdpe\b|\bdiagnostic\s+de\s+performance\s+energetique\b)/i;
  if (dpeBlockerRx.test(corpus)) {
    blockers.add("dpe_class_fg");
    countries.add("FR");
    recordAttachmentMatches(dpeRx);
  } else if (dpeRx.test(corpus)) {
    positive.add("dpe");
    countries.add("FR");
    recordAttachmentMatches(dpeRx);
  }

  // SI: Zemljiska knjiga / ZK izpisek / uporabno dovoljenje
  const zkRx = /(?:\bzemljiska\s+knjiga\b|\bzk\s+izpisek\b|\bzk\b|\bzemljiskoknjizn|\buporabno\s+dovoljenje\b)/i;
  if (zkRx.test(corpus)) {
    positive.add("zemljiska_knjiga");
    countries.add("SI");
    recordAttachmentMatches(zkRx);
  }

  // RS: neuknjizeno vs uknjizeno
  const neuknjizenoRx = /(?:\bneuknjizeno\b|неукњижено|\bnije\s+uknjizeno\b|није\s+укњижено)/i;
  const uknjizenoRx = /(?:(?<![a-z])uknjizeno\b|(?<![а-яА-Я])укњижено)/i;
  if (neuknjizenoRx.test(corpus)) {
    blockers.add("neuknjizeno");
    countries.add("RS");
    recordAttachmentMatches(neuknjizenoRx);
  }
  const strippedNegations = corpus.replace(neuknjizenoRx, " ");
  if (uknjizenoRx.test(strippedNegations)) {
    positive.add("uknjizeno");
    countries.add("RS");
    recordAttachmentMatches(uknjizenoRx);
  }

  // MK: Imoten list (AKN)
  const imotenListRx = /(?:\bimoten\s+list\b|имотен\s+лист|\bakn\b)/i;
  if (imotenListRx.test(corpus)) {
    positive.add("imoten_list");
    countries.add("MK");
    recordAttachmentMatches(imotenListRx);
  }

  // DE/AT/CH: Grundbuch / Grundbuchauszug
  const grundbuchRx = /(?:\bgrundbuch(?:auszug)?\b|\bteilungserklarung\b|\bextrait\s+du\s+registre\s+foncier\b)/i;
  if (grundbuchRx.test(corpus)) {
    positive.add("grundbuch");
    countries.add("DE");
    recordAttachmentMatches(grundbuchRx);
  }

  // PT: Caderneta Predial / Certidao Permanente / Licenca de Utilizacao
  const cadernetaRx = /(?:\bcaderneta\s+predial\b|\bcertidao\s+permanente\b|\blicenca\s+de\s+utilizacao\b)/i;
  if (cadernetaRx.test(corpus)) {
    positive.add("caderneta_predial");
    countries.add("PT");
    recordAttachmentMatches(cadernetaRx);
  }

  // IT: Visura Catastale / Conformita Urbanistica / APE
  const visuraRx = /(?:\bvisura\s+catastale\b|\bconformita\s+urbanistica\b|\batto\s+di\s+provenienza\b)/i;
  if (visuraRx.test(corpus)) {
    positive.add("visura_catastale");
    countries.add("IT");
    recordAttachmentMatches(visuraRx);
  }

  // NL: Kadaster / Erfpacht
  const kadasterRx = /(?:\bkadaster\b|\beigendomsinformatie\b|\bnen\s*2580\b)/i;
  if (kadasterRx.test(corpus)) {
    positive.add("kadaster");
    countries.add("NL");
    recordAttachmentMatches(kadasterRx);
  }
  if (/\berfpacht\b/i.test(corpus)) {
    blockers.add("erfpacht_ground_lease");
    countries.add("NL");
  }

  // PL: Ksiega Wieczysta
  const kwRx = /(?:\bksiega\s+wieczysta\b|\bksiegi\s+wieczystej\b|\bekw\b)/i;
  if (kwRx.test(corpus)) {
    positive.add("ksiega_wieczysta");
    countries.add("PL");
    recordAttachmentMatches(kwRx);
  }

  // CZ: List vlastnictvi (CUZK)
  const lvCzRx = /(?:\blist\s+vlastnictvi\b|\bcuzk\b|\bkatastr\s+nemovitosti\b)/i;
  if (lvCzRx.test(corpus)) {
    positive.add("list_vlastnictvi");
    countries.add("CZ");
    recordAttachmentMatches(lvCzRx);
  }

  // SK: List vlastnictva (Kataster nehnutelnosti)
  const lvSkRx = /(?:\blist\s+vlastnictva\b|\bkataster\s+nehnutelnosti\b|\bkolaudacne\s+rozhodnutie\b)/i;
  if (lvSkRx.test(corpus)) {
    positive.add("list_vlastnictva");
    countries.add("SK");
    recordAttachmentMatches(lvSkRx);
  }

  // HU: Tulajdoni lap (TakarNet / Foldhivatal)
  const tulajdoniRx = /(?:\btulajdoni\s+lap\b|\btakarnet\b|\bfoldhivatal\b)/i;
  if (tulajdoniRx.test(corpus)) {
    positive.add("tulajdoni_lap");
    countries.add("HU");
    recordAttachmentMatches(tulajdoniRx);
  }

  // RO: Extras de Carte Funciara (ANCPI) + seismic risk blocker
  const cfRx = /(?:\bextras\s+de\s+carte\s+funciara\b|\bcarte\s+funciara\b|\bancpi\b)/i;
  if (cfRx.test(corpus)) {
    positive.add("carte_funciara");
    countries.add("RO");
    recordAttachmentMatches(cfRx);
  }
  if (/\brisc\s+seismic\s*(?:i|1|rs\s*i)\b|\bbulina\s+rosie\b/i.test(corpus)) {
    blockers.add("seismic_risk_class_i");
    countries.add("RO");
  }

  // HR: Vlasnicki list / Zemljisnoknjizni izvadak / Uporabna dozvola
  const vlasnickiRx = /(?:\bvlasnicki\s+list\b|\bzemljisnoknjizni\s+izvadak\b|\be-?izvadak\b|\buporabna\s+dozvola\b)/i;
  if (vlasnickiRx.test(corpus)) {
    positive.add("vlasnicki_list");
    countries.add("HR");
    recordAttachmentMatches(vlasnickiRx);
  }

  // SE: Lantmateriet / Fastighetsutdrag / BRF Arsredovisning
  const lantmaterietRx = /(?:\blantmateriet\b|\bfastighetsutdrag\b|\blagenhetsforteckning\b|\barsredovisning\b)/i;
  if (lantmaterietRx.test(corpus)) {
    positive.add("lantmateriet");
    countries.add("SE");
    recordAttachmentMatches(lantmaterietRx);
  }

  // DK: Tingbog / Tingbogsattest / BBR-meddelelse
  const tingbogRx = /(?:\btingbog(?:sattest)?\b|\bbbr[\s-]?meddelelse\b|\btilstandsrapport\b)/i;
  if (tingbogRx.test(corpus)) {
    positive.add("tingbog");
    countries.add("DK");
    recordAttachmentMatches(tingbogRx);
  }

  // IE: Tailte Eireann Folio / BER
  const ieFolioRx = /(?:\btailte\s+eireann\b|\bland\s+registry\s+folio\b|\bfolio\s+number\b|\bber\s+cert(?:ificate)?\b)/i;
  if (ieFolioRx.test(corpus)) {
    positive.add("ie_folio_ber");
    countries.add("IE");
    recordAttachmentMatches(ieFolioRx);
  }

  // GB: HM Land Registry / Leasehold blocker
  const hmlrRx = /(?:\bhm\s+land\s+registry\b|\btitle\s+register\b|\bews1\b)/i;
  if (hmlrRx.test(corpus)) {
    positive.add("hm_land_registry");
    countries.add("GB");
    recordAttachmentMatches(hmlrRx);
  }
  if (/\bshort\s+lease(?:hold)?\b|\bsection\s*20\b/i.test(corpus)) {
    blockers.add("leasehold_or_section20");
    countries.add("GB");
  }

  // BE: Kadastraal uittreksel / Extrait cadastral / Bodemattest
  const beCadRx = /(?:\bkadastraal\s+uittreksel\b|\bbodemattest\b|\brevenu\s+cadastral\b|\bextrait\s+cadastral\b)/i;
  if (beCadRx.test(corpus)) {
    positive.add("kadastraal_uittreksel");
    countries.add("BE");
    recordAttachmentMatches(beCadRx);
  }

  // LU: Extrait cadastral ACT / Passeport energetique
  const luRx = /(?:\bpasseport\s+energetique\b|\badministration\s+du\s+cadastre\b|\bbellegen\s+akt\b)/i;
  if (luRx.test(corpus)) {
    positive.add("extrait_cadastral_lu");
    countries.add("LU");
    recordAttachmentMatches(luRx);
  }

  // EE: Kinnistusraamat / Kasutusluba
  const eeRx = /(?:\bkinnistusraamat\b|\bkasutusluba\b|\behitisregister\b)/i;
  if (eeRx.test(corpus)) {
    positive.add("kinnistusraamat");
    countries.add("EE");
    recordAttachmentMatches(eeRx);
  }

  // FI: Lainhuutotodistus / Isannoitsijantodistus
  const fiRx = /(?:\blainhuutotodistus\b|\brasitustodistus\b|\bisannoitsijantodistus\b)/i;
  if (fiRx.test(corpus)) {
    positive.add("lainhuutotodistus");
    countries.add("FI");
    recordAttachmentMatches(fiRx);
  }

  // LT: Registru centras / NTR israsas
  const ltRx = /(?:\bregistru\s+centras\b|\bntr\s+israsas\b|\bnekilnojamojo\s+turto\s+registr)/i;
  if (ltRx.test(corpus)) {
    positive.add("registru_centras");
    countries.add("LT");
    recordAttachmentMatches(ltRx);
  }

  // LV: Zemesgramata
  const lvRx = /(?:\bzemesgramat[au]\b|\bzemesgramatas\s+aplieciba\b)/i;
  if (lvRx.test(corpus)) {
    positive.add("zemesgramata");
    countries.add("LV");
    recordAttachmentMatches(lvRx);
  }

  // NO: Grunnboksutskrift / Kartverket
  const noRx = /(?:\bgrunnboksutskrift\b|\bkartverket\b|\bgrunnboken\b)/i;
  if (noRx.test(corpus)) {
    positive.add("grunnboksutskrift");
    countries.add("NO");
    recordAttachmentMatches(noRx);
  }

  // CY: Cyprus Title Deed (DLS)
  const cyRx = /(?:\btitle\s+deed\b|\bτιτλος\s+ιδιοκτησιας\b|\bdepartment\s+of\s+lands\s+and\s+surveys\b)/i;
  if (cyRx.test(corpus)) {
    positive.add("cy_title_deed");
    countries.add("CY");
    recordAttachmentMatches(cyRx);
  }

  // MT: Malta Public Registry / Land Registry / PA Compliance
  const mtRx = /(?:\bpublic\s+registry\s+search(?:es)?\b|\bpa\s+compliance\s+certificate\b|\bspecial\s+designated\s+area\b)/i;
  if (mtRx.test(corpus)) {
    positive.add("mt_land_registry");
    countries.add("MT");
    recordAttachmentMatches(mtRx);
  }

  // ME: Montenegro List nepokretnosti (Uprava za nekretnine)
  const meRx = /(?:\blist\s+nepokretnosti\b|\buprava\s+za\s+nekretnine\b|\bg-?list\b)/i;
  if (meRx.test(corpus)) {
    positive.add("list_nepokretnosti");
    countries.add("ME");
    recordAttachmentMatches(meRx);
  }
  if (/\bbez\s+dozvole\b|\bprekoracenje\s+dozvole\b/i.test(corpus)) {
    blockers.add("unpermitted_construction");
    countries.add("ME");
  }

  return {
    detected: [...new Set([...positive, ...blockers])],
    positive: [...positive],
    blockers: [...blockers],
    countries: [...countries],
    matchedAttachments: [...matchedAttachments],
  };
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signBrokerReceipt(receiptBody, hmacSecret) {
  const canonical = JSON.stringify(receiptBody);
  const enc = new TextEncoder();
  const payloadHash = toHex(await crypto.subtle.digest("SHA-256", enc.encode(canonical)));

  if (!hmacSecret) {
    return {
      ...receiptBody,
      payload_sha256: payloadHash,
      signature_alg: "HMAC-SHA256",
      signature_status: "unsigned_no_secret",
      signature_hex: null,
    };
  }

  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(hmacSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(canonical));
  return {
    ...receiptBody,
    payload_sha256: payloadHash,
    signature_alg: "HMAC-SHA256",
    signature_status: "signed",
    signature_hex: toHex(sigBuf),
  };
}

// The same fingerprint the outbound gate compares, so the address itself never leaves the worker.
async function addressFingerprints(...headers) {
  const addresses = headers.flatMap((value) => String(value || "").match(/[^\s<>,;"()]+@[^\s<>,;"()]+\.[a-z]{2,}/gi) || []);
  const digests = await Promise.all(
    addresses.map((address) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(address.toLowerCase())))
  );
  return [...new Set(digests.map((digest) => toHex(digest).slice(0, 16)))];
}

export function canSendOutboundEmail(env) {
  return String(env?.OUTBOUND_ENABLED || "false").trim().toLowerCase() === "true" && Boolean(env?.SEND_EMAIL);
}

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
  async email(message, env = {}, ctx = {}) {
    const slug = extractBriefSlug(message.to || "");
    if (!slug) {
      message.setReject("Recipient must match deals@peycheff.com or brief-<slug>@realty.peycheff.com");
      return;
    }

    const rawMime = await readBoundedStream(message.raw, MAX_RAW_EMAIL_BYTES);
    const parsed = parseBrokerEmail(rawMime, {
      from: message.from,
      to: message.to,
    });

    const legalSignals = extractLegalSignals(`${parsed.subject}\n${parsed.textBody}`, parsed.attachments);
    const receivedAt = new Date().toISOString();
    const receiptId = `rcpt_${receivedAt.replace(/[^0-9]/g, "").slice(0, 14)}_${crypto.randomUUID().slice(0, 8)}`;

    const receiptCore = {
      receipt_id: receiptId,
      schema: "realty-agent-kit.broker-receipt.v1",
      received_at: receivedAt,
      route_key: slug,
      message_id: parsed.messageId,
      attachments_redacted: parsed.attachments.map((name) => redactPii(name)),
      legal_signals: legalSignals,
    };
    const signedReceipt = await signBrokerReceipt(receiptCore, env.RECEIPT_HMAC_SECRET || "");

    const payload = {
      schema: "realty-agent-kit.deal-inbox.v2",
      received_at: receivedAt,
      brief_slug: slug,
      route_key: slug,
      recipient: message.to || `deals@peycheff.com`,
      sender_redacted: redactPii(parsed.from),
      subject_redacted: redactPii(parsed.subject),
      message_id: parsed.messageId,
      body_redacted: redactPii(parsed.textBody).slice(0, 12_000),
      attachments: receiptCore.attachments_redacted,
      legal_signals: legalSignals,
      receipt: signedReceipt,
      outbound_enabled: canSendOutboundEmail(env),
    };
    if (OPT_OUT_RE.test(`${parsed.subject}\n${parsed.textBody}`)) {
      payload.opt_out_hashes = await addressFingerprints(parsed.headerFrom, message.from);
    }

    const tasks = [];

    // 1. R2 Archival (redacted payload + signed receipt only, never raw PII)
    if (env.DEAL_ARCHIVE_R2 && typeof env.DEAL_ARCHIVE_R2.put === "function") {
      const prefix = (env.R2_ARCHIVE_PREFIX || "deal-inbox").replace(/^\/+|\/+$/g, "");
      const datePath = receivedAt.slice(0, 7).replace("-", "/");
      const r2Key = `${prefix}/${datePath}/${slug}/${receiptId}.json`;
      tasks.push(
        env.DEAL_ARCHIVE_R2.put(r2Key, JSON.stringify(payload, null, 2), {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
          customMetadata: {
            route_key: slug,
            receipt_id: receiptId,
            signature_status: signedReceipt.signature_status,
          },
        })
      );
    }

    // 2. Webhook dispatch to control-plane
    if (env.INBOX_WEBHOOK_URL) {
      const headers = {
        "content-type": "application/json",
        "user-agent": USER_AGENT,
        "x-receipt-id": receiptId,
      };
      if (env.INBOX_WEBHOOK_SECRET) headers["x-webhook-secret"] = env.INBOX_WEBHOOK_SECRET;
      if (signedReceipt.signature_hex) headers["x-receipt-signature"] = signedReceipt.signature_hex;
      tasks.push(
        fetch(env.INBOX_WEBHOOK_URL, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        }).then((response) => {
          // There is no retry queue: the archived copy is how an unrecorded stop gets replayed.
          if (!response.ok && payload.opt_out_hashes) {
            console.error(JSON.stringify({ event: "opt_out_not_recorded", receipt_id: receiptId, status: response.status }));
          }
        })
      );
    }

    // 3. Outbound Cloudflare Email Service is strictly gated behind OUTBOUND_ENABLED=true
    // Default is false — never sends unsolicited or automatic replies unless explicitly enabled.

    if (tasks.length > 0 && ctx?.waitUntil) {
      ctx.waitUntil(Promise.allSettled(tasks));
    } else if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  },

  async fetch(request, env = {}) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/healthz") {
      return Response.json({
        ok: true,
        service: "realty-deal-inbox",
        accepted_patterns: ["deals@peycheff.com", "deals+<slug>@peycheff.com", "brief-<slug>@realty.peycheff.com"],
        r2_archive_bound: Boolean(env.DEAL_ARCHIVE_R2),
        webhook_configured: Boolean(env.INBOX_WEBHOOK_URL),
        hmac_receipt_signing: Boolean(env.RECEIPT_HMAC_SECRET),
        outbound_enabled: canSendOutboundEmail(env),
      });
    }
    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  },
};
