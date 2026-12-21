/**
 * Cloudflare Workers webhook entrypoint for Global Realty Telegram Bot.
 * Zero runtime npm dependencies.
 */

import { ALLOWED_PORTALS, DEFAULT_TELEGRAM_API_BASE, extractMediaIntake, handleUpdate } from "./handler.js";

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function fetchTelegramMediaPayload(update, env) {
  const media = extractMediaIntake(update?.message);
  if (!media?.fileId || !env?.TELEGRAM_BOT_TOKEN) return null;
  const maxBytes = media.kind === "photo" ? 1_500_000 : 4_000_000;
  try {
    const infoRes = await fetch(
      `${DEFAULT_TELEGRAM_API_BASE}/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(media.fileId)}`,
      { redirect: "error", signal: AbortSignal.timeout(8000) },
    );
    if (!infoRes.ok) return null;
    const info = await infoRes.json();
    const filePath = info?.result?.file_path;
    if (typeof filePath !== "string" || !filePath || filePath.includes("..") || filePath.startsWith("/")) return null;
    const fileRes = await fetch(
      `${DEFAULT_TELEGRAM_API_BASE}/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`,
      { redirect: "error", signal: AbortSignal.timeout(10000) },
    );
    if (!fileRes.ok) return null;
    const bytes = new Uint8Array(await fileRes.arrayBuffer());
    if (!bytes.length || bytes.length > maxBytes) return null;
    const b64 = bytesToBase64(bytes);
    if (media.kind === "photo") {
      const mime = media.mimeType || "image/jpeg";
      return { imageDataUrl: `data:${mime};base64,${b64}` };
    }
    return { audioBase64: b64 };
  } catch {
    return null;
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
      const mediaPayload = await fetchTelegramMediaPayload(update, env);
      await handleUpdate(update, env, { ...(mediaPayload ? { mediaPayload } : {}) });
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
