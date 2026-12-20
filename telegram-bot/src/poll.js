/**
 * Long-polling Telegram runtime for Docker / Hetzner / Coolify (Node 22/24).
 * Zero runtime npm dependencies.
 */

import http from "node:http";
import {
  ALLOWED_PORTALS,
  DEFAULT_API_BASE,
  DEFAULT_TELEGRAM_API_BASE,
  DEFAULT_USER_AGENT,
  handleUpdate,
} from "./handler.js";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("[realty-telegram-bot] Missing TELEGRAM_BOT_TOKEN environment variable.");
  process.exit(1);
}

const apiBase = process.env.REALTY_API_BASE || DEFAULT_API_BASE;
const telegramApiBase = process.env.TELEGRAM_API_BASE || DEFAULT_TELEGRAM_API_BASE;
const outboundMode = process.env.OUTBOUND_MODE || "dry_run";
const pollTimeoutSec = Math.max(5, Math.min(50, Number(process.env.POLL_TIMEOUT_SEC || 30)));
const healthPort = Number(process.env.PORT || process.env.HEALTH_PORT || 0);

const controller = new AbortController();
let offset = 0;
let backoffMs = 1000;
let healthServer = null;

if (healthPort > 0) {
  healthServer = http.createServer((req, res) => {
    if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          ok: true,
          service: "realty-telegram-bot",
          mode: "long-polling",
          portals: ALLOWED_PORTALS.length,
          outboundMode,
        }),
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "not_found" }));
  });
  healthServer.listen(healthPort, "127.0.0.1", () => {
    console.error(`[realty-telegram-bot] health server listening on 127.0.0.1:${healthPort}`);
  });
}

function shutdown(signal) {
  console.error(`[realty-telegram-bot] received ${signal}, shutting down...`);
  controller.abort();
  if (healthServer) {
    healthServer.close();
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

async function sleep(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function pollLoop() {
  console.error(`[realty-telegram-bot] polling started (api=${apiBase}, portals=${ALLOWED_PORTALS.length}, outbound=${outboundMode})`);
  const env = {
    TELEGRAM_BOT_TOKEN: token,
    REALTY_API_BASE: apiBase,
    TELEGRAM_API_BASE: telegramApiBase,
    OUTBOUND_MODE: outboundMode,
  };

  while (!controller.signal.aborted) {
    try {
      const url = new URL(`${telegramApiBase.replace(/\/$/, "")}/bot${token}/getUpdates`);
      url.searchParams.set("timeout", String(pollTimeoutSec));
      url.searchParams.set("allowed_updates", JSON.stringify(["message", "callback_query", "inline_query"]));
      if (offset > 0) {
        url.searchParams.set("offset", String(offset));
      }

      const res = await fetch(url, {
        headers: { "User-Agent": DEFAULT_USER_AGENT },
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout((pollTimeoutSec + 10) * 1000),
        ]),
      });

      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(`getUpdates failed (${res.status}): ${data?.description ?? "unknown"}`);
      }

      backoffMs = 1000;
      const updates = Array.isArray(data.result) ? data.result : [];
      for (const update of updates) {
        if (typeof update.update_id === "number") {
          offset = Math.max(offset, update.update_id + 1);
        }
        try {
          await handleUpdate(update, env);
        } catch (err) {
          console.error(`[realty-telegram-bot] failed update ${update.update_id}:`, err?.message ?? err);
        }
      }
    } catch (err) {
      if (controller.signal.aborted) break;
      console.error(`[realty-telegram-bot] poll error (retrying in ${backoffMs}ms):`, err?.message ?? err);
      await sleep(backoffMs, controller.signal);
      backoffMs = Math.min(30000, backoffMs * 2);
    }
  }
  console.error("[realty-telegram-bot] polling stopped.");
}

await pollLoop();
