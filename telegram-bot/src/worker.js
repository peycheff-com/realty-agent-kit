/**
 * Cloudflare Workers webhook entrypoint for Global Realty Telegram Bot.
 * Zero runtime npm dependencies.
 */

import { ALLOWED_PORTALS, callTelegramApi, escapeHtml, handleUpdate } from "./handler.js";

async function runLiveAiFollowup(update, env) {
  const msg = update?.message;
  const chat = msg?.chat;
  const from = msg?.from;
  const text = (msg?.text || msg?.caption || "").trim();
  if (!msg || !chat || chat.type !== "private" || !from || from.is_bot === true || chat.id !== from.id) return { ran: false };
  if (!text || /^\/(?:start|help)\b/i.test(text) || text.length < 12) return { ran: false };
  if (!env?.TELEGRAM_BOT_TOKEN || env?.OUTBOUND_MODE !== "live") return { ran: false };
  if (!env?.AI_AUDITOR && !env?.REALTY_AI_AUDITOR_URL) return { ran: false };

  try {
    const reqInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, country: "BG" }),
      signal: AbortSignal.timeout(12000),
    };
    const res = env.AI_AUDITOR
      ? await env.AI_AUDITOR.fetch("https://realty-ai-auditor.internal/audit", reqInit)
      : await fetch(env.REALTY_AI_AUDITOR_URL, reqInit);
    if (!res.ok) return { ran: true, ok: false, status: res.status };
    const data = await res.json();
    if (!data?.ok) return { ran: true, ok: false };
    const summary = data.aiFindings?.summary || "";
    const traps = [...(data.traps || []), ...(data.aiFindings?.semanticTraps || [])].slice(0, 4);
    const lines = ["<b>AI Audit (Workers AI Live)</b>"];
    if (summary) lines.push(escapeHtml(summary));
    if (traps.length > 0) {
      lines.push("Risks:");
      for (const t of traps) {
        lines.push(`• ${escapeHtml(t.title || t.id || "signal")} (${escapeHtml(t.severity || "medium")})`);
      }
    }
    if (Array.isArray(data.modelsExecuted) && data.modelsExecuted.length > 0) {
      lines.push(`Models: <code>${escapeHtml(data.modelsExecuted.join(", "))}</code>`);
    }
    await callTelegramApi(
      "sendMessage",
      { chat_id: chat.id, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true },
      { token: env.TELEGRAM_BOT_TOKEN }
    );
    return { ran: true, ok: true, models: data.modelsExecuted || [] };
  } catch {
    return { ran: true, ok: false };
  }
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a ?? ""));
  const bb = enc.encode(String(b ?? ""));
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return jsonResponse({
        ok: true,
        service: "realty-telegram-bot",
        portals: ALLOWED_PORTALS.length,
        outboundMode: env?.OUTBOUND_MODE ?? "dry_run",
      });
    }

    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
    }

    if (url.pathname !== "/" && url.pathname !== "/webhook") {
      return jsonResponse({ ok: false, error: "not_found" }, 404);
    }

    const expectedSecret = env?.TELEGRAM_WEBHOOK_SECRET;
    if (!expectedSecret) return jsonResponse({ ok:false,error:"unconfigured" },503);
    const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    if (!timingSafeEqual(supplied,expectedSecret)) return jsonResponse({ ok:false,error:"unauthorized" },401);
    if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) {
      return jsonResponse({ ok:false,error:"expected_json" },415);
    }
    if (Number(request.headers.get("Content-Length")) > 65536) return jsonResponse({ ok:false },413);
    if (env.OUTBOUND_MODE !== "live") return jsonResponse({ ok:true,delivery:"disabled" });

    let update;
    try {
      const text = await request.text();
      if (new TextEncoder().encode(text).length > 65536) return jsonResponse({ ok:false },413);
      update = JSON.parse(text);
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const work = (async () => {
      await handleUpdate(update, env);
      await runLiveAiFollowup(update, env);
    })().catch(() => {
      console.error("Realty update failed");
    });

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(work);
    } else {
      await work;
    }

    return jsonResponse({ ok: true });
  },
};
