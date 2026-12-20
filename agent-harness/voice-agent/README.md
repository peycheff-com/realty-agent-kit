# Balkan Realty Broker-Qualification Voice Agent

Runnable **LiveKit Agents SIP** + **Pipecat** voice worker wired to the zero-auth Peycheff Realty Streamable HTTP MCP server (`https://realty.peycheff.com/mcp`).

> **Zero Paid Provisioning:** This directory contains pure code and bring-your-own-trunk templates. No SIP trunks, cloud servers, or paid APIs are provisioned automatically.

## What It Does

1. Calls or receives callbacks from local Balkan real estate brokers using a country-specific legal checklist:
   - **Bulgaria (BG):** Act 16 (`Разрешение за ползване`), net vs gross m², encumbrance status.
   - **Greece (GR):** Electronic Building ID (`HTK / ΗΤΚ`), unregularized area (`αυθαίρετα`), net m².
   - **Slovenia (SI):** Land Register extract (`Zemljiška knjiga` / `ZK izpisek`), `uporabno dovoljenje`.
   - **Serbia (RS):** RGZ cadastre registration (`uknjiženo` vs `neuknjiženo` blocker), 1/1 ownership.
   - **North Macedonia (MK):** AKN `Imoten list` (`Имотен лист`), clean encumbrance sheet.
2. Evaluates any revised broker price/area mid-call via `https://realty.peycheff.com/mcp` and `POST https://realty.peycheff.com/api/xray`.
3. Directs brokers to send proof documents to the buyer's expiring zero-PII inbox (`brief-<slug>@realty.peycheff.com`) without ever exposing the buyer's personal phone number or email.

## Quickstart (Dry Run — $0)

```bash
python3 agent.py --dry-run --brief-slug sofia-lozenets --country BG --listing-url https://www.imot.bg/pcgi/imot.cgi?act=5&adv=123456
```

## Running with Self-Hosted LiveKit + BYO SIP Trunk

1. Install dependencies in a virtualenv:
   ```bash
   python3 -m venv .venv && source .venv/bin/activate
   pip install -r requirements.txt
   ```
2. Export your self-hosted LiveKit connection and model credentials:
   ```bash
   export LIVEKIT_URL="wss://your-livekit-host"
   export LIVEKIT_API_KEY="REPLACE_WITH_KEY"
   export LIVEKIT_API_SECRET="REPLACE_WITH_SECRET"
   export PEYCHEFF_MCP_URL="https://realty.peycheff.com/mcp"
   export BRIEF_SLUG="sofia-lozenets"
   export TARGET_COUNTRY="BG"
   ```
3. Fill in `sip-trunk-template.json` with your SIP carrier credentials and register the trunk/dispatch rule via `lk sip`.
4. Start the LiveKit worker:
   ```bash
   python agent.py --runtime livekit start
   ```
   Or run the Pipecat pipeline entrypoint:
   ```bash
   python agent.py --runtime pipecat --brief-slug sofia-lozenets --country BG
   ```
