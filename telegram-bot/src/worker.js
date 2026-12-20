/**
 * Cloudflare Workers webhook entrypoint for Global Realty Telegram Bot.
 * Zero runtime npm dependencies.
 */

import { ALLOWED_PORTALS, handleUpdate } from "./handler.js";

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
    if (expectedSecret) {
      const providedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
      if (!timingSafeEqual(providedSecret, expectedSecret)) {
        return jsonResponse({ ok: false, error: "unauthorized" }, 401);
      }
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const work = handleUpdate(update, env).catch((err) => {
      console.error("[realty-telegram-bot] update error:", err?.message ?? err);
    });

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(work);
    } else {
      await work;
    }

    return jsonResponse({ ok: true });
  },
};
