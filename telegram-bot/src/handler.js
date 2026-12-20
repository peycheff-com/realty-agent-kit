/**
 * Pure, zero-dependency Telegram bot handler for Balkan Realty X-Ray.
 * Runs identically in Cloudflare Workers and Node 22/24.
 */

export const DEFAULT_API_BASE = "https://realty.peycheff.com";
export const DEFAULT_USER_AGENT = "balkan-realty-agent-kit/1.0";
export const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";

export const ALLOWED_PORTALS = Object.freeze([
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
]);

const URL_RE = /https?:\/\/[^\s<>()[\]"']+/gi;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const CORRIDOR_ID_RE = /^[a-z]{2}-[a-z0-9-]{2,32}$/;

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

export function isAllowedPortalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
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

function parseXrayPayload(args, portalUrl) {
  const payload = {};
  if (portalUrl) {
    payload.url = portalUrl;
  }
  const cleanText = String(args ?? "").trim();
  const nonUrlText = cleanText.replace(URL_RE, " ").replace(/\s+/g, " ").trim();
  if (nonUrlText) {
    payload.text = nonUrlText;
  } else if (!portalUrl && cleanText) {
    payload.text = cleanText;
  }
  // Extract explicit EUR price or m2 only from non-URL text (never from listing IDs in URLs)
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

export function buildMintBriefCallbackData(xray) {
  const corridorId = String(xray?.corridor?.id ?? "bg-sofia");
  const askingEur = clampInt(xray?.input?.askingEur ?? 150000, 10000, 5000000);
  const areaSqm = clampInt(xray?.input?.areaSqm ?? 65, 15, 500);
  const data = `mint_brief:${corridorId}:${askingEur}:${areaSqm}`;
  // Telegram callback_data limit is 64 bytes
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
      "<b>Balkan Realty X-Ray</b> — проверка объявлений по нотариальным сделкам (BG, GR, SI, RS, MK).",
      "",
      "<b>Команды:</b>",
      "• Просто отправьте ссылку с любого из 10 порталов (<code>imot.bg</code>, <code>spitogatos.gr</code>, <code>nepremicnine.net</code>, <code>4zida.rs</code>, <code>pazar3.mk</code> и др.)",
      "• <code>/xray &lt;ссылка или город цена м²&gt;</code> — X-Ray анализ цены, налогов и рисков",
      "• <code>/compare 180000</code> — сравнение 18 коридоров по бюджету (добавьте <code>walkable</code> для пеших локаций)",
      "• В группах бот молчит на обычный чат и отвечает только на ссылки объявлений",
      "",
      'Данные и MCP: <a href="https://realty.peycheff.com">realty.peycheff.com</a>',
    ].join("\n");
  }
  return [
    "<b>Balkan Realty X-Ray</b> — audit listings against notarized deed benchmarks across BG, GR, SI, RS, and MK.",
    "",
    "<b>How to use:</b>",
    "• Paste any listing URL from 10 Balkan portals (<code>imot.bg</code>, <code>spitogatos.gr</code>, <code>nepremicnine.net</code>, <code>4zida.rs</code>, <code>pazar3.mk</code>, etc.)",
    "• <code>/xray &lt;url or city price m2&gt;</code> — deed benchmark, closing costs &amp; title risks",
    "• <code>/compare 180000</code> — compare 18 corridors by all-in budget (add <code>walkable</code> for car-free)",
    "• In expat groups, the bot stays silent on chatter and only replies to listing URLs",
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
      `<b>Balkan X-Ray · ${corridorName} (${countryName})</b>`,
      `${verdictLabel}`,
      "",
      `• <b>Запрос:</b> ${askingTotal} (${areaSqm} м² · ${askingSqm}/м²)`,
      `• <b>Медиана сделок:</b> ${deedSqm}/м² (разница <b>${deltaSign}${delta}%</b>)`,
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
    `<b>Balkan X-Ray · ${corridorName} (${countryName})</b>`,
    `${verdictLabel}`,
    "",
    `• <b>Asking:</b> ${askingTotal} (${areaSqm} m² · ${askingSqm}/m²)`,
    `• <b>Deed median:</b> ${deedSqm}/m² (delta <b>${deltaSign}${delta}%</b>)`,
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
    : `<b>Balkan Corridors · ${budget} budget (${targetSqm} m² target)</b>\n`;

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
          text: lang === "ru" ? "Открыть Balkan X-Ray" : "Open Balkan X-Ray",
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
 * Useful for unit/live smoke tests and runtime adapters.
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
        title: lang === "ru" ? "Вставьте ссылку или бюджет (напр. 180000)" : "Paste a Balkan listing URL or budget (e.g. 180000)",
        description: lang === "ru" ? "imot.bg, spitogatos.gr, nepremicnine.net, 4zida.rs, pazar3.mk" : "imot.bg, spitogatos.gr, nepremicnine.net, 4zida.rs, pazar3.mk",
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
          : `Compare Balkan corridors: ${formatEur(params.budgetEur)}`,
        description: `${cmpRes.corridors?.length ?? 0} corridors · ${params.targetAreaSqm} m²`,
        input_message_content: {
          message_text: formatCompareHtml(cmpRes, lang),
          parse_mode: "HTML",
          disable_web_page_preview: true,
        },
      });
    } else {
      const portalUrl = extractPortalUrl(q);
      const xrayPayload = parseXrayPayload(q, portalUrl);
      const xrayRes = await callRealtyApi("/api/xray", {
        ...apiOpts,
        method: "POST",
        body: xrayPayload,
      });
      const corridorName = xrayRes.xray?.corridor?.name?.[lang] ?? xrayRes.xray?.corridor?.name?.en ?? "Balkan";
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
  // Ignore messages from other bots to prevent loops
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

  // /xray <url|params>
  if (cmd && cmd.name === "xray") {
    if (!cmd.args) {
      const hint = lang === "ru"
        ? "Укажите ссылку или параметры, например:\n<code>/xray Sofia Lozenets 185000 EUR 68 m2</code>"
        : "Provide a listing URL or params, e.g.:\n<code>/xray Sofia Lozenets 185000 EUR 68 m2</code>";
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
    const payload = parseXrayPayload(cmd.args, portalUrl);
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

  // Passive URL detection (works in both DMs and expat group chats)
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

  // Strictly silent on non-listing group chatter
  if (isGroup) {
    return { handled: false, actions: [] };
  }

  // In private DMs without a command or portal URL, guide the user cleanly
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
 * Full runtime entrypoint: plans actions and executes them against Telegram Bot API.
 */
export async function handleUpdate(update, env = {}, opts = {}) {
  const apiBase = opts.apiBase ?? env.REALTY_API_BASE ?? DEFAULT_API_BASE;
  const token = opts.token ?? env.TELEGRAM_BOT_TOKEN;
  const telegramApiBase = opts.telegramApiBase ?? env.TELEGRAM_API_BASE ?? DEFAULT_TELEGRAM_API_BASE;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const plan = await planUpdateActions(update, {
    apiBase,
    userAgent: opts.userAgent ?? DEFAULT_USER_AGENT,
    fetchImpl,
  });

  if (!plan.handled || plan.actions.length === 0) {
    return plan;
  }

  const responses = [];
  for (const action of plan.actions) {
    const res = await callTelegramApi(action.method, action.payload, {
      token,
      telegramApiBase,
      fetchImpl,
    });
    responses.push(res);
  }
  return { ...plan, responses };
}
