---
name: balkan-realty
description: Audit Balkan residential property listings across Bulgaria (BG), Greece (GR), Slovenia (SI), Serbia (RS), and North Macedonia (MK) using official deed benchmarks, full landed closing cost models, legal registry red flags, and zero-PII 168h expiring broker briefs via Peycheff Realty MCP.
---

# Balkan Realty Due-Diligence Skill

Use this skill whenever a user evaluates, compares, or negotiates residential real estate in **Bulgaria (BG)**, **Greece (GR)**, **Slovenia (SI)**, **Serbia (RS)**, or **North Macedonia (MK)**, or pastes a listing URL from `imot.bg`, `alo.bg`, `homes.bg`, `spitogatos.gr`, `xe.gr`, `nepremicnine.net`, `4zida.rs`, `halooglasi.com`, `pazar3.mk`, or `reklama5.mk`.

## Zero-Auth Live MCP Endpoint

Connect directly to the public Streamable HTTP MCP server (no API key required):

```json
{
  "mcpServers": {
    "balkan-realty": {
      "url": "https://realty.peycheff.com/mcp"
    }
  }
}
```

For stdio-only desktop clients, run the bridge in this repository:

```bash
node mcp-bridge/bin/balkan-realty-mcp.mjs
```

## Available Capabilities & REST Equivalents

1. **Listing X-Ray (`POST https://realty.peycheff.com/api/xray`)**
   - Pass `{ url, country, city, district, price_eur, area_sqm, notes }`.
   - Returns asking EUR/m² vs official deed benchmark, ask-to-deed spread, full buyer landed closing cost breakdown (transfer tax, notary, cadastre/registry fee, buyer legal & broker fees), and country-specific title red flags (Act 16 in BG, HTK Electronic Building ID in GR, Zemljiška knjiga in SI, RGZ uknjiženo status in RS, AKN Imoten list in MK).
2. **Official Deed Benchmarks (`GET https://realty.peycheff.com/api/benchmarks`)**
   - Returns city/district EUR/m² ranges and registry sources across BG, GR, SI, RS, MK, complemented by the live Eurostat `prc_hpi_q` dataset in `datasets/balkan-deed-benchmarks.json`.
3. **Cross-Border Comparison (`POST https://realty.peycheff.com/api/compare`)**
   - Compare total landed cash needed, annual holding costs, and closing friction across up to 5 countries for a given budget.
4. **Expiring Zero-PII Broker Brief (`POST https://realty.peycheff.com/api/briefs`)**
   - Mint a 168-hour expiring, privacy-preserving buyer brief link (`/b/<token>`) so buyers can query brokers and request Act 16 / HTK / ZK / Imoten list proof before exposing their personal phone number or email.

## Operating Rules

- Never rely on portal asking prices as market value; always quote the official deed spread and total landed closing cost.
- Flag missing occupancy or registry status (missing Act 16, missing HTK, uninscribed `neuknjiženo` Serbian units, missing Imoten list) as hard blockers before any deposit.
- Recommend independent buyer-side title counsel (never the seller's or broker's lawyer).
