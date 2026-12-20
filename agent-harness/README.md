# Sovereign Balkan Realty Agent Harness

Self-hosted, $0 extra-spend autonomous monitoring, deal-inbox, and broker-qualification stack for cross-border residential real estate across Bulgaria (BG), Greece (GR), Slovenia (SI), Serbia (RS), and North Macedonia (MK).

## Components

| Module | Path | Purpose |
| --- | --- | --- |
| **Docker Compose Stack** | `docker-compose.yml` | 5-service stack (`searxng`, `crawl4ai`, `changedetection`, `webhook-bridge`, `monitor-worker`) sized for an 8 vCPU / 16 GB RAM host (Hetzner CX43 + Docker 29 + Coolify). |
| **Webhook Bridge** | `webhook-bridge/server.mjs` | Zero-dep Node 22 HTTP server receiving `changedetection.io` price-drop webhooks, calling `POST https://realty.peycheff.com/api/xray`, and forwarding concise Telegram alerts. |
| **Async Monitor Worker** | `monitor/balkan_monitor.py` | Python 3.12 async worker querying SearXNG -> Crawl4AI -> `POST https://realty.peycheff.com/api/xray` with per-host rate limits and backoff. |
| **Deal Inbox Worker** | `deal-inbox-worker/worker.js` | Cloudflare Email Routing Worker (`brief-<slug>@realty.peycheff.com`) parsing raw MIME broker replies & attachment filenames, detecting Act 16 / HTK / Zemljiška knjiga / uknjiženo / neuknjiženo / Imoten list, and redacting PII before webhook forwarding. |
| **Voice Qualification Agent** | `voice-agent/agent.py` | LiveKit Agents SIP + Pipecat broker-qualification worker wired to `https://realty.peycheff.com/mcp` with BYO SIP trunk templates. |

## Quick Verification

```bash
docker compose -f docker-compose.yml config >/dev/null
python3 -m py_compile monitor/balkan_monitor.py voice-agent/agent.py
```

## Deploying on Coolify / Hetzner CX43

1. Copy `.env.example` to `.env` (or paste variables into Coolify) and set a random `SEARXNG_SECRET` and `WEBHOOK_SHARED_SECRET`.
2. All published ports bind to `127.0.0.1` by default so Coolify/Traefik or SSH tunneling handles external ingress.
3. Run `docker compose up -d --build`.
