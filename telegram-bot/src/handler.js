/**
 * Pure, zero-dependency Telegram bot handler for Global Realty X-Ray.
 * Covers 37 EU/UK/UAE/US/Balkan portals + universal /xray <any-url>,
 * voice-note & photo AI intake hooks, hard outbound policy guard,
 * and strict group silence on normal chat.
 *
 * Runs identically in Cloudflare Workers and Node 22/24.
 */

export const DEFAULT_API_BASE = "https://realty.peycheff.com";
export const DEFAULT_USER_AGENT = "realty-agent-kit/1.0";
export const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";

export const ALLOWED_PORTALS = Object.freeze([
  // Balkans (12)
  "imot.bg",
  "alo.bg",
  "homes.bg",
  "spitogatos.gr",
  "xe.gr",
  "nepremicnine.net",
  "4zida.rs",
  "halooglasi.com",
  "pazar3.mk",
  "reklama5.mk",
  "njuskalo.hr",
  "imobiliare.ro",
  // Western & Southern Europe (16)
  "idealista.com",
  "idealista.pt",
  "idealista.it",
  "fotocasa.es",
  "habitaclia.com",
  "immobiliare.it",
  "casa.it",
  "seloger.com",
  "leboncoin.fr",
  "bienici.com",
  "immobilienscout24.de",
  "immowelt.de",
  "funda.nl",
  "willhaben.at",
  "immoweb.be",
  "otodom.pl",
  // United Kingdom (3)
  "rightmove.co.uk",
  "zoopla.co.uk",
  "onthemarket.com",
  // UAE (3)
  "propertyfinder.ae",
  "bayut.com",
  "dubizzle.com",
  // United States (4)
  "zillow.com",
  "redfin.com",
  "realtor.com",
  "streeteasy.com",
]);

const URL_RE = /https?:\/\/[^\s<>()[\]"']+/gi;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const CORRIDOR_ID_RE = /^[a-z]{2}-[a-z0-9-]{2,32}$/;

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?)/i;

const VERDICT_LABELS = {
  en: {
    severe_overprice: "🔴 Severe overprice vs deeds",
    portal_markup: "🟠 Portal markup vs deeds",
    fair_band: "🟢 Inside notarized deed band",
    below_deed_median: "🟢 Below deed median",
    suspicious_bait: "⚠️ Suspicious bait price",
  },
  ru: {
    severe_overprice: "🔴 Сильная переплата к реестру",
    portal_markup: "🟠 Наценка портала к сделкам",
    fair_band: "🟢 В диапазоне нотариальных сделок",
    below_deed_median: "🟢 Ниже медианы сделок",
    suspicious_bait: "⚠️ Подозрительно низкая цена (приманка)",
  },
};

/**
 * Hard Outbound Policy Gate:
 * Prevents unsolicited cold Telegram sends.
 * Only allows:
 *   1. Direct reactive replies to an inbound user update (`isReplyToInbound === true`), OR
 *   2. Explicitly human-approved sends when `outboundMode === "live"`.
 */
export function checkOutboundPolicy(
  action,
  {
    outboundMode = "dry_run",
    isReplyToInbound = false,
    humanApproved = false,
  } = {},
) {
  if (!action || typeof action !== "object") {
    return { allowed: false, reason: "invalid_action" };
  }
  // Reactive replies to an inbound user command / portal URL / callback / inline query are always permitted
  if (isReplyToInbound) {
    return { allowed: true, reason: "reactive_inbound_reply" };
  }
  // Any proactive/unsolicited outbound send is strictly blocked unless live + humanApproved
  if (String(outboundMode).toLowerCase() !== "live") {
    return { allowed: false, reason: "outbound_policy_dry_run_blocked" };
  }
  if (!humanApproved) {
    return { allowed: false, reason: "outbound_policy_requires_human_approval" };
  }
  return { allowed: true, reason: "explicit_human_approved_live" };
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function formatEur(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return "€0";
  return `€${Math.round(num).toLocaleString("en-US")}`;
}

export function detectLang(from, text = "") {
  const code = String(from?.language_code ?? "").toLowerCase();
  if (code === "ru" || code.startsWith("ru-") || code.startsWith("ru_")) {
    return "ru";
  }
  if (CYRILLIC_RE.test(String(text ?? ""))) {
    return "ru";
  }
  return "en";
}

export function isSafePublicHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes(".") || PRIVATE_HOST_RE.test(host) || host.endsWith(".local") || host.endsWith(".internal")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isAllowedPortalUrl(rawUrl) {
  if (!isSafePublicHttpUrl(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return ALLOWED_PORTALS.some(
      (portal) => host === portal || host.endsWith(`.${portal}`),
    );
  } catch {
    return false;
  }
}

export function extractPortalUrl(text = "", entities = []) {
  if (Array.isArray(entities)) {
    for (const ent of entities) {
      if (ent?.type === "text_link" && typeof ent.url === "string") {
        if (isAllowedPortalUrl(ent.url)) {
          return ent.url;
        }
      }
    }
  }
  const matches = String(text ?? "").match(URL_RE) ?? [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)]+$/, "");
    if (isAllowedPortalUrl(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

export function extractAnyPublicUrl(text = "", entities = []) {
  if (Array.isArray(entities)) {
    for (const ent of entities) {
      if (ent?.type === "text_link" && typeof ent.url === "string") {
        if (isSafePublicHttpUrl(ent.url)) {
          return ent.url;
        }
      }
    }
  }
  const matches = String(text ?? "").match(URL_RE) ?? [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)]+$/, "");
    if (isSafePublicHttpUrl(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

function parseCommand(text = "") {
  const trimmed = String(text ?? "").trim();
  if (!trimmed.startsWith("/")) return null;
  const match = trimmed.match(/^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    args: (match[2] ?? "").trim(),
  };
}

function parseCompareArgs(args = "") {
  const raw = String(args ?? "").trim();
  const walkableOnly = /\b(walkable|walk|car-?free|пеш|без\s*авто)\b/i.test(raw);
  const nums = [];
  const tokenRe = /(\d+(?:[.,]\d+)?)\s*(k|к|m2|м2|sqm|кв\.?м?)?/gi;
  let targetAreaSqm;
  let budgetEur;

  for (const m of raw.matchAll(tokenRe)) {
    const num = Number(m[1].replace(",", "."));
    const unit = (m[2] ?? "").toLowerCase();
    if (!Number.isFinite(num) || num <= 0) continue;
    if (unit === "k" || unit === "к") {
      budgetEur = Math.round(num * 1000);
    } else if (unit === "m2" || unit === "м2" || unit === "sqm" || unit.startsWith("кв")) {
      targetAreaSqm = Math.round(num);
    } else {
      nums.push(num);
    }
  }

  for (const n of nums) {
    if (budgetEur === undefined && n >= 10000) {
      budgetEur = Math.round(n);
    } else if (targetAreaSqm === undefined && n >= 15 && n <= 500) {
      targetAreaSqm = Math.round(n);
    }
  }

  return {
    budgetEur: clampInt(budgetEur ?? 150000, 20000, 5000000),
    targetAreaSqm: clampInt(targetAreaSqm ?? 65, 20, 400),
    walkableOnly,
  };
}

function clampInt(val, min, max) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function parseXrayPayload(args, targetUrl) {
  const payload = {};
  if (targetUrl) {
    payload.url = targetUrl;
  }
  const cleanText = String(args ?? "").trim();
  const nonUrlText = cleanText.replace(URL_RE, " ").replace(/\s+/g, " ").trim();
  if (nonUrlText) {
    payload.text = nonUrlText;
  } else if (!targetUrl && cleanText) {
    payload.text = cleanText;
  }
  const priceMatch = nonUrlText.match(
    /(?:€|eur\s*)?(\d{2,3}(?:[.,\s]\d{3})+|\d{5,7}|\d{2,4}\s*[kк])\s*(?:€|eur|евро)?/i,
  );
  if (priceMatch) {
    const raw = priceMatch[1].replace(/[\s,]/g, "").toLowerCase();
    const eur = raw.endsWith("k") || raw.endsWith("к")
      ? Math.round(Number(raw.slice(0, -1)) * 1000)
      : Math.round(Number(raw));
    if (Number.isFinite(eur) && eur >= 10000 && eur <= 10000000) {
      payload.askingEur = eur;
    }
  }
  const sqmMatch = nonUrlText.match(/(\d{2,3})\s*(?:m2|m²|м2|м²|sqm|кв\.?м?)/i);
  if (sqmMatch) {
    const sqm = Math.round(Number(sqmMatch[1]));
    if (Number.isFinite(sqm) && sqm >= 15 && sqm <= 1000) {
      payload.areaSqm = sqm;
    }
  }
  return payload;
}

/**
 * Extracts voice-note or photo attachment descriptors for server-side AI
 * transcription / CapEx photo audit pipelines (zero user API keys required).
 */
export function extractMediaIntake(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (msg.voice && msg.voice.file_id) {
    return {
      kind: "voice",
      route: "ai_voice_transcription_intake",
      fileId: msg.voice.file_id,
      durationSec: Number(msg.voice.duration ?? 0),
      mimeType: msg.voice.mime_type || "audio/ogg",
      caption: msg.caption || "",
    };
  }
  if (msg.audio && msg.audio.file_id) {
    return {
      kind: "audio",
      route: "ai_voice_transcription_intake",
      fileId: msg.audio.file_id,
      durationSec: Number(msg.audio.duration ?? 0),
      mimeType: msg.audio.mime_type || "audio/mpeg",
      caption: msg.caption || "",
    };
  }
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    return {
      kind: "photo",
      route: "ai_capex_photo_intake",
      fileId: largest.file_id,
      width: Number(largest.width ?? 0),
      height: Number(largest.height ?? 0),
      caption: msg.caption || "",
    };
  }
  if (msg.document && msg.document.file_id && String(msg.document.mime_type || "").startsWith("image/")) {
    return {
      kind: "photo",
      route: "ai_capex_photo_intake",
      fileId: msg.document.file_id,
      mimeType: msg.document.mime_type,
      fileName: msg.document.file_name || "image",
      caption: msg.caption || "",
    };
  }
  return null;
}

export function buildMintBriefCallbackData(xray) {
  const corridorId = String(xray?.corridor?.id ?? "bg-sofia");
  const askingEur = clampInt(xray?.input?.askingEur ?? 150000, 10000, 5000000);
  const areaSqm = clampInt(xray?.input?.areaSqm ?? 65, 15, 500);
  const data = `mint_brief:${corridorId}:${askingEur}:${areaSqm}`;
  return data.length <= 64 ? data : `mint_brief:bg-sofia:${askingEur}:${areaSqm}`;
}

export function parseMintBriefCallbackData(data) {
  if (typeof data !== "string" || !data.startsWith("mint_brief:")) return null;
  const parts = data.split(":");
  if (parts.length < 3 || parts.length > 4) return null;
  const corridorId = parts[1];
  if (!CORRIDOR_ID_RE.test(corridorId)) return null;
  const budgetEur = clampInt(parts[2], 10000, 5000000);
  const areaSqm = parts[3] ? clampInt(parts[3], 15, 500) : 65;
  return { corridorId, budgetEur, askingEur: budgetEur, areaSqm };
}

export function formatStartHtml(lang) {
  if (lang === "ru") {
    return [
      `<b>Global Realty X-Ray</b> — проверка объявлений по нотариальным сделкам (${ALLOWED_PORTALS.length} порталов EU/UK/UAE/US/Balkans + универсальный <code>/xray</code>).`,
      "",
      "<b>Команды:</b>",
      "• Отправьте ссылку с любого из 37 порталов (<code>imot.bg</code>, <code>spitogatos.gr</code>, <code>idealista.com</code>, <code>seloger.com</code>, <code>rightmove.co.uk</code>, <code>bayut.com</code>, <code>zillow.com</code> и др.)",
      "• <code>/xray &lt;любая ссылка или город цена м²&gt;</code> — X-Ray анализ цены, налогов и рисков",
      "• <code>/compare 180000</code> — сравнение коридоров по бюджету (добавьте <code>walkable</code>)",
      "• Отправьте фото квартиры или голосовое сообщение в ЛС — разбор CapEx / транскрипция",
      "• В группах бот строго молчит на обычный чат",
      "",
      'Web &amp; MCP: <a href="https://realty.peycheff.com">realty.peycheff.com</a>',
    ].join("\n");
  }
  return [
    `<b>Global Realty X-Ray</b> — audit listings against notarized deed benchmarks (${ALLOWED_PORTALS.length} EU/UK/UAE/US/Balkan portals + universal <code>/xray</code>).`,
    "",
    "<b>How to use:</b>",
    "• Paste any listing URL from 37 global portals (<code>imot.bg</code>, <code>spitogatos.gr</code>, <code>idealista.com</code>, <code>seloger.com</code>, <code>rightmove.co.uk</code>, <code>bayut.com</code>, <code>zillow.com</code>, etc.)",
    "• <code>/xray &lt;any-url or city price m2&gt;</code> — universal deed benchmark, closing costs &amp; title risks",
    "• <code>/compare 180000</code> — compare corridors by all-in budget (add <code>walkable</code> for car-free)",
    "• Send a property photo or voice note in DM for server-side CapEx / voice intake",
    "• In groups, the bot stays strictly silent on normal chatter",
    "",
    'Web &amp; MCP: <a href="https://realty.peycheff.com">realty.peycheff.com</a>',
  ].join("\n");
}

export function formatXrayHtml(data, lang = "en") {
  const x = data?.xray;
  if (!x) {
    return lang === "ru"
      ? "Не удалось получить X-Ray по этому запросу."
      : "Could not compute an X-Ray for that input.";
  }

  const countryName = escapeHtml(x.country?.name?.[lang] ?? x.country?.name?.en ?? x.country?.code ?? "");
  const corridorName = escapeHtml(x.corridor?.name?.[lang] ?? x.corridor?.name?.en ?? x.corridor?.id ?? "");
  const verdictKey = x.metrics?.verdict ?? "portal_markup";
  const verdictLabel = VERDICT_LABELS[lang]?.[verdictKey] ?? VERDICT_LABELS.en[verdictKey] ?? escapeHtml(verdictKey);
  const delta = Number(x.metrics?.deltaPct ?? 0);
  const deltaSign = delta > 0 ? "+" : "";
  const askingSqm = formatEur(x.metrics?.askingPerSqm);
  const deedSqm = formatEur(x.metrics?.deedMedianPerSqm);
  const askingTotal = formatEur(x.input?.askingEur);
  const areaSqm = Number(x.input?.areaSqm ?? 0);
  const statutoryClosing = formatEur(x.closing?.statutoryClosingEur);
  const allInFlat = formatEur(x.closing?.allInWithFlatMandateEur);
  const allInPortal = formatEur(x.closing?.allInTypicalPortalEur);
  const saved = formatEur(x.closing?.commissionSavedEur);
  const topRisk = x.riskFlags?.[0]?.[lang] ?? x.riskFlags?.[0]?.en ?? null;
  const firstCheck = x.country?.deedChecks?.[lang]?.[0] ?? x.country?.deedChecks?.en?.[0] ?? null;

  if (lang === "ru") {
    const lines = [
      `<b>Realty X-Ray · ${corridorName} (${countryName})</b>`,
      `${verdictLabel}`,
      "",
      `• <b>Запрос:</b> ${askingTotal} (${areaSqm} м² · ${askingSqm}/м²)`,
      `• <b>Медиана сделок [T1]:</b> ${deedSqm}/м² (разница <b>${deltaSign}${delta}%</b>)`,
      `• <b>Налоги и нотариус:</b> ${statutoryClosing}`,
      `• <b>Итого под ключ:</b> ${allInFlat} (вместо ${allInPortal} на портале, экономия ${saved})`,
    ];
    if (topRisk) {
      lines.push("", `⚠️ <b>Риск:</b> ${escapeHtml(topRisk)}`);
    }
    if (firstCheck) {
      lines.push(`📋 <b>Проверка титула:</b> ${escapeHtml(firstCheck)}`);
    }
    return lines.join("\n");
  }

  const lines = [
    `<b>Realty X-Ray · ${corridorName} (${countryName})</b>`,
    `${verdictLabel}`,
    "",
    `• <b>Asking:</b> ${askingTotal} (${areaSqm} m² · ${askingSqm}/m²)`,
    `• <b>Deed median [T1]:</b> ${deedSqm}/m² (delta <b>${deltaSign}${delta}%</b>)`,
    `• <b>Statutory closing:</b> ${statutoryClosing}`,
    `• <b>All-in landed:</b> ${allInFlat} (vs ${allInPortal} typical portal, saves ${saved})`,
  ];
  if (topRisk) {
    lines.push("", `⚠️ <b>Risk:</b> ${escapeHtml(topRisk)}`);
  }
  if (firstCheck) {
    lines.push(`📋 <b>Title check:</b> ${escapeHtml(firstCheck)}`);
  }
  return lines.join("\n");
}

export function formatCompareHtml(data, lang = "en") {
  const corridors = Array.isArray(data?.corridors) ? data.corridors : [];
  const budget = formatEur(data?.budgetEur ?? 150000);
  const targetSqm = Number(data?.targetAreaSqm ?? 65);
  const top = corridors.slice(0, 6);

  if (top.length === 0) {
    return lang === "ru"
      ? `Нет подходящих коридоров для бюджета ${budget}.`
      : `No matching corridors found for ${budget}.`;
  }

  const header = lang === "ru"
    ? `<b>Сравнение коридоров · бюджет ${budget} (цель ${targetSqm} м²)</b>\n`
    : `<b>Cross-Border Corridors · ${budget} budget (${targetSqm} m² target)</b>\n`;

  const rows = top.map((c, idx) => {
    const name = escapeHtml(c.corridorName?.[lang] ?? c.corridorName?.en ?? c.corridorId);
    const cc = escapeHtml(c.countryCode ?? "");
    const walk = c.walkable ? "🚶" : "🚗";
    const fit = c.fitsTargetArea ? "✅" : "⚠️";
    const sqm = Number(c.affordableSqmAtDeedMedian ?? 0);
    const deed = formatEur(c.deedMedianPerSqm);
    const allIn = formatEur(c.targetDeedAllInEur);
    const yieldPct = Number(c.grossYieldPct ?? 0).toFixed(1);
    return `${idx + 1}. ${fit} <b>${name}</b> (${cc}) ${walk} — ${deed}/m² · ~${sqm} m² · ${targetSqm}m² all-in ${allIn} · ${yieldPct}% yield`;
  });

  return `${header}\n${rows.join("\n")}`;
}

export function formatBriefHtml(data, lang = "en") {
  const b = data?.brief;
  if (!b) {
    return lang === "ru"
      ? "Не удалось создать ссылку для брокера."
      : "Could not mint broker verification link.";
  }

  const corridor = escapeHtml(b.corridorName?.[lang] ?? b.corridorName?.en ?? b.corridorId);
  const brokerUrl = escapeHtml(b.brokerUrl);
  const receiptUrl = escapeHtml(b.buyerReceiptUrl);
  const msg = escapeHtml(b.portalInquiryMessage);
  const hours = Number(b.evidenceWindowHours ?? 168);

  if (lang === "ru") {
    return [
      `<b>Ссылка для брокера готова (${hours}ч · Zero-PII)</b>`,
      `Локация: <b>${corridor}</b> · Бюджет: ${formatEur(b.budgetEur)}`,
      "",
      `🔗 <b>Ссылка брокеру:</b> <a href="${brokerUrl}">${brokerUrl}</a>`,
      `🧾 <b>Ваш приватный чек:</b> <a href="${receiptUrl}">${receiptUrl}</a>`,
      "",
      `<b>Готовое сообщение брокеру (${escapeHtml(b.nativeLangLabel ?? "")}):</b>`,
      `<code>${msg}</code>`,
    ].join("\n");
  }

  return [
    `<b>Broker Verification Link Ready (${hours}h · Zero-PII)</b>`,
    `Corridor: <b>${corridor}</b> · Budget: ${formatEur(b.budgetEur)}`,
    "",
    `🔗 <b>Broker link:</b> <a href="${brokerUrl}">${brokerUrl}</a>`,
    `🧾 <b>Private buyer receipt:</b> <a href="${receiptUrl}">${receiptUrl}</a>`,
    "",
    `<b>Native inquiry copy (${escapeHtml(b.nativeLangLabel ?? "")}):</b>`,
    `<code>${msg}</code>`,
  ].join("\n");
}

function formatMediaIntakeHtml(intake, lang = "en") {
  if (intake.kind === "voice" || intake.kind === "audio") {
    return lang === "ru"
      ? `🎙️ <b>Голосовая заявка принята</b> (${intake.durationSec}с). Маршрут: <code>${escapeHtml(intake.route)}</code>. Укажите ссылку или <code>/xray город цена м²</code> для мгновенного расчёта по сделкам.`
      : `🎙️ <b>Voice note queued</b> (${intake.durationSec}s) for server-side transcription (<code>${escapeHtml(intake.route)}</code>). Add a listing URL or <code>/xray city price m2</code> for instant deed benchmarks.`;
  }
  return lang === "ru"
    ? `📸 <b>Фото принято на CapEx-аудит</b>. Маршрут: <code>${escapeHtml(intake.route)}</code>. Добавьте подпись с ценой и м² или ссылку на объявление для полного X-Ray.`
    : `📸 <b>Photo queued for CapEx &amp; condition audit</b> (<code>${escapeHtml(intake.route)}</code>). Add a caption with price &amp; m² or a listing URL for a full deed X-Ray.`;
}

function xrayReplyMarkup(xray, lang) {
  const callbackData = buildMintBriefCallbackData(xray);
  return {
    inline_keyboard: [
      [
        {
          text: lang === "ru" ? "🔗 Создать 168ч ссылку брокеру" : "🔗 Mint 168h Broker Link",
          callback_data: callbackData,
        },
      ],
      [
        {
          text: lang === "ru" ? "Открыть Realty X-Ray" : "Open Realty X-Ray",
          url: "https://realty.peycheff.com",
        },
      ],
    ],
  };
}

export async function callRealtyApi(path, { method = "GET", body, apiBase = DEFAULT_API_BASE, userAgent = DEFAULT_USER_AGENT, fetchImpl = fetch } = {}) {
  const url = `${apiBase.replace(/\/$/, "")}${path}`;
  const headers = {
    "User-Agent": userAgent,
    Accept: "application/json",
  };
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(15000),
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetchImpl(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Realty API ${method} ${path} failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return res.json();
}

export async function callTelegramApi(method, payload, { token, telegramApiBase = DEFAULT_TELEGRAM_API_BASE, fetchImpl = fetch } = {}) {
  if (!token) {
    throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  }
  const url = `${telegramApiBase.replace(/\/$/, "")}/bot${token}/${method}`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": DEFAULT_USER_AGENT,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || (data && data.ok === false)) {
    throw new Error(`Telegram ${method} failed (${res.status}): ${data?.description ?? "unknown error"}`);
  }
  return data;
}

/**
 * Pure update planner: calls live Peycheff Realty APIs and returns an array of
 * Telegram API actions [{ method, payload }] without sending them yet.
 */
export async function planUpdateActions(update, opts = {}) {
  const apiBase = opts.apiBase ?? DEFAULT_API_BASE;
  const userAgent = opts.userAgent ?? DEFAULT_USER_AGENT;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const apiOpts = { apiBase, userAgent, fetchImpl };

  if (!update || typeof update !== "object") {
    return { handled: false, actions: [] };
  }

  // 1. Callback query: 1-tap mint_brief:...
  if (update.callback_query) {
    const cq = update.callback_query;
    const lang = detectLang(cq.from, cq.message?.text ?? "");
    const parsed = parseMintBriefCallbackData(cq.data);
    if (!parsed) {
      return {
        handled: true,
        actions: [
          {
            method: "answerCallbackQuery",
            payload: {
              callback_query_id: cq.id,
              text: lang === "ru" ? "Некорректная кнопка" : "Invalid action",
            },
          },
        ],
      };
    }

    const briefRes = await callRealtyApi("/api/briefs", {
      ...apiOpts,
      method: "POST",
      body: parsed,
    });

    const actions = [
      {
        method: "answerCallbackQuery",
        payload: {
          callback_query_id: cq.id,
          text: lang === "ru" ? "168ч ссылка создана" : "168h broker link ready",
        },
      },
    ];

    const chatId = cq.message?.chat?.id ?? cq.from?.id;
    if (chatId) {
      actions.push({
        method: "sendMessage",
        payload: {
          chat_id: chatId,
          text: formatBriefHtml(briefRes, lang),
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(cq.message?.message_id ? { reply_to_message_id: cq.message.message_id } : {}),
        },
      });
    }
    return { handled: true, actions, data: briefRes };
  }

  // 2. Inline query: @bot <url | budget | city>
  if (update.inline_query) {
    const iq = update.inline_query;
    const q = String(iq.query ?? "").trim();
    const lang = detectLang(iq.from, q);
    const results = [];

    if (!q) {
      results.push({
        type: "article",
        id: "help-xray",
        title: lang === "ru" ? "Вставьте ссылку или бюджет (напр. 180000)" : "Paste a listing URL or budget (e.g. 180000)",
        description: "37 EU/UK/UAE/US/Balkan portals + universal X-Ray",
        input_message_content: {
          message_text: formatStartHtml(lang),
          parse_mode: "HTML",
          disable_web_page_preview: true,
        },
      });
    } else if (/^(?:compare\s+)?\d+(?:[.,]\d+)?\s*[kк]?(?:\s+\d+\s*(?:m2|м2)?)?(?:\s+walkable)?$/i.test(q)) {
      const params = parseCompareArgs(q.replace(/^compare\s+/i, ""));
      const qs = new URLSearchParams({
        budgetEur: String(params.budgetEur),
        targetAreaSqm: String(params.targetAreaSqm),
        walkableOnly: String(params.walkableOnly),
      });
      const cmpRes = await callRealtyApi(`/api/compare?${qs.toString()}`, apiOpts);
      results.push({
        type: "article",
        id: `cmp-${params.budgetEur}-${params.targetAreaSqm}`,
        title: lang === "ru"
          ? `Сравнение коридоров: ${formatEur(params.budgetEur)}`
          : `Compare corridors: ${formatEur(params.budgetEur)}`,
        description: `${cmpRes.corridors?.length ?? 0} corridors · ${params.targetAreaSqm} m²`,
        input_message_content: {
          message_text: formatCompareHtml(cmpRes, lang),
          parse_mode: "HTML",
          disable_web_page_preview: true,
        },
      });
    } else {
      const anyUrl = extractAnyPublicUrl(q);
      const xrayPayload = parseXrayPayload(q, anyUrl);
      const xrayRes = await callRealtyApi("/api/xray", {
        ...apiOpts,
        method: "POST",
        body: xrayPayload,
      });
      const corridorName = xrayRes.xray?.corridor?.name?.[lang] ?? xrayRes.xray?.corridor?.name?.en ?? "Global";
      const delta = Number(xrayRes.xray?.metrics?.deltaPct ?? 0);
      results.push({
        type: "article",
        id: `xray-${xrayRes.xray?.fingerprintHash ?? Date.now()}`,
        title: `X-Ray · ${corridorName} (${delta > 0 ? "+" : ""}${delta}% vs deeds)`,
        description: `${formatEur(xrayRes.xray?.metrics?.askingPerSqm)}/m² vs ${formatEur(xrayRes.xray?.metrics?.deedMedianPerSqm)}/m² deed median`,
        input_message_content: {
          message_text: formatXrayHtml(xrayRes, lang),
          parse_mode: "HTML",
          disable_web_page_preview: true,
        },
        reply_markup: xrayReplyMarkup(xrayRes.xray, lang),
      });
    }

    return {
      handled: true,
      actions: [
        {
          method: "answerInlineQuery",
          payload: {
            inline_query_id: iq.id,
            results,
            cache_time: 60,
            is_personal: false,
          },
        },
      ],
    };
  }

  // 3. Messages (DMs and group chats)
  const msg = update.message;
  if (!msg || !msg.chat?.id) {
    return { handled: false, actions: [] };
  }
  if (msg.from?.is_bot) {
    return { handled: false, actions: [] };
  }

  const text = msg.text ?? msg.caption ?? "";
  const entities = msg.entities ?? msg.caption_entities ?? [];
  const chatType = msg.chat.type ?? "private";
  const isGroup = chatType === "group" || chatType === "supergroup";
  const lang = detectLang(msg.from, text);
  const cmd = parseCommand(text);
  const portalUrl = extractPortalUrl(text, entities);
  const mediaIntake = extractMediaIntake(msg);

  // /start or /help
  if (cmd && (cmd.name === "start" || cmd.name === "help")) {
    return {
      handled: true,
      actions: [
        {
          method: "sendMessage",
          payload: {
            chat_id: msg.chat.id,
            text: formatStartHtml(lang),
            parse_mode: "HTML",
            disable_web_page_preview: true,
            ...(isGroup ? { reply_to_message_id: msg.message_id } : {}),
          },
        },
      ],
    };
  }

  // /compare <budget_eur> [sqm] [walkable]
  if (cmd && cmd.name === "compare") {
    const params = parseCompareArgs(cmd.args);
    const qs = new URLSearchParams({
      budgetEur: String(params.budgetEur),
      targetAreaSqm: String(params.targetAreaSqm),
      walkableOnly: String(params.walkableOnly),
    });
    const cmpRes = await callRealtyApi(`/api/compare?${qs.toString()}`, apiOpts);
    return {
      handled: true,
      data: cmpRes,
      actions: [
        {
          method: "sendMessage",
          payload: {
            chat_id: msg.chat.id,
            text: formatCompareHtml(cmpRes, lang),
            parse_mode: "HTML",
            disable_web_page_preview: true,
            ...(isGroup ? { reply_to_message_id: msg.message_id } : {}),
          },
        },
      ],
    };
  }

  // /xray <any-url | params> (universal URL support!)
  if (cmd && cmd.name === "xray") {
    if (!cmd.args) {
      const hint = lang === "ru"
        ? "Укажите любую ссылку или параметры, например:\n<code>/xray Sofia Lozenets 185000 EUR 68 m2</code>"
        : "Provide any listing URL or params, e.g.:\n<code>/xray Sofia Lozenets 185000 EUR 68 m2</code>";
      return {
        handled: true,
        actions: [
          {
            method: "sendMessage",
            payload: {
              chat_id: msg.chat.id,
              text: hint,
              parse_mode: "HTML",
              ...(isGroup ? { reply_to_message_id: msg.message_id } : {}),
            },
          },
        ],
      };
    }
    const universalUrl = portalUrl || extractAnyPublicUrl(cmd.args, entities);
    const payload = parseXrayPayload(cmd.args, universalUrl);
    const xrayRes = await callRealtyApi("/api/xray", {
      ...apiOpts,
      method: "POST",
      body: payload,
    });
    return {
      handled: true,
      data: xrayRes,
      actions: [
        {
          method: "sendMessage",
          payload: {
            chat_id: msg.chat.id,
            text: formatXrayHtml(xrayRes, lang),
            parse_mode: "HTML",
            disable_web_page_preview: true,
            reply_markup: xrayReplyMarkup(xrayRes.xray, lang),
            ...(isGroup ? { reply_to_message_id: msg.message_id } : {}),
          },
        },
      ],
    };
  }

  // Passive URL detection for 37 allowlisted global portals (DMs and groups)
  if (portalUrl) {
    const payload = parseXrayPayload(text, portalUrl);
    const xrayRes = await callRealtyApi("/api/xray", {
      ...apiOpts,
      method: "POST",
      body: payload,
    });
    return {
      handled: true,
      data: xrayRes,
      actions: [
        {
          method: "sendMessage",
          payload: {
            chat_id: msg.chat.id,
            text: formatXrayHtml(xrayRes, lang),
            parse_mode: "HTML",
            disable_web_page_preview: true,
            reply_to_message_id: msg.message_id,
            reply_markup: xrayReplyMarkup(xrayRes.xray, lang),
          },
        },
      ],
    };
  }

  // Strictly silent on non-listing group chatter (including group photos/voice without commands)
  if (isGroup) {
    return { handled: false, actions: [] };
  }

  // Voice-note & photo attachment intake hook in private DMs
  if (mediaIntake) {
    let hookResult = null;
    if (typeof opts.mediaIntakeHook === "function") {
      hookResult = await opts.mediaIntakeHook(mediaIntake, { chatId: msg.chat.id, lang });
    }
    return {
      handled: true,
      mediaIntake,
      hookResult,
      actions: [
        {
          method: "sendMessage",
          payload: {
            chat_id: msg.chat.id,
            text: formatMediaIntakeHtml(mediaIntake, lang),
            parse_mode: "HTML",
            disable_web_page_preview: true,
            reply_to_message_id: msg.message_id,
          },
        },
      ],
    };
  }

  // In private DMs without a command, portal URL, or media, guide the user cleanly
  return {
    handled: true,
    actions: [
      {
        method: "sendMessage",
        payload: {
          chat_id: msg.chat.id,
          text: formatStartHtml(lang),
          parse_mode: "HTML",
          disable_web_page_preview: true,
        },
      },
    ],
  };
}

/**
 * Full runtime entrypoint: plans actions, enforces hard outbound policy gate,
 * and executes approved actions against Telegram Bot API.
 */
export async function handleUpdate(update, env = {}, opts = {}) {
  const apiBase = opts.apiBase ?? env.REALTY_API_BASE ?? DEFAULT_API_BASE;
  const token = opts.token ?? env.TELEGRAM_BOT_TOKEN;
  const telegramApiBase = opts.telegramApiBase ?? env.TELEGRAM_API_BASE ?? DEFAULT_TELEGRAM_API_BASE;
  const outboundMode = opts.outboundMode ?? env.OUTBOUND_MODE ?? "dry_run";
  const fetchImpl = opts.fetchImpl ?? fetch;

  const plan = await planUpdateActions(update, {
    apiBase,
    userAgent: opts.userAgent ?? DEFAULT_USER_AGENT,
    fetchImpl,
    mediaIntakeHook: opts.mediaIntakeHook,
  });

  if (!plan.handled || plan.actions.length === 0) {
    return plan;
  }

  const responses = [];
  for (const action of plan.actions) {
    const decision = checkOutboundPolicy(action, {
      outboundMode,
      isReplyToInbound: true,
      humanApproved: Boolean(opts.humanApproved),
    });
    if (!decision.allowed) {
      responses.push({ blocked: true, reason: decision.reason });
      continue;
    }
    const res = await callTelegramApi(action.method, action.payload, {
      token,
      telegramApiBase,
      fetchImpl,
    });
    responses.push(res);
  }
  return { ...plan, responses };
}
