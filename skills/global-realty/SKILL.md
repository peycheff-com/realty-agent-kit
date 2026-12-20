---
name: global-realty
description: Audit global residential property listings across 16 markets (EU, UK, UAE, US, Balkans) against official notarized deed benchmarks, landed closing costs, physical hazard risks (EFEHR seismic/flood), legal title traps, and 168h expiring zero-PII broker verification briefs via Peycheff Realty MCP.
---

# Global Realty Due-Diligence Skill

Use this skill whenever a user evaluates, compares, or negotiates residential real estate across Europe, the Balkans, the UK, UAE, or the US, or shares a listing URL from any supported portal (`imot.bg`, `spitogatos.gr`, `nepremicnine.net`, `4zida.rs`, `pazar3.mk`, `idealista.com`, `idealista.pt`, `idealista.it`, `immobiliare.it`, `seloger.com`, `leboncoin.fr`, `immobilienscout24.de`, `funda.nl`, `rightmove.co.uk`, `zoopla.co.uk`, `propertyfinder.ae`, `bayut.com`, `zillow.com`, `redfin.com`, and more).

## Zero-Auth Live MCP Endpoint

Connect directly to the public Streamable HTTP MCP server (no API key required):

```json
{
  "mcpServers": {
    "realty-agent-kit": {
      "url": "https://realty.peycheff.com/mcp"
    }
  }
}
```

For stdio-only desktop clients (Claude Desktop, Cursor, Windsurf, Zed, Codex) with Cloudflare Code Mode (5 compact tools, ~1,000 schema tokens) and SEP-1865 MCP Apps (`ui://realty/xray-card`):

```bash
npx -y @peycheff/realty-mcp
# or from a local checkout:
node mcp-bridge/bin/realty-mcp.mjs
```

## Code Mode Tool Surface (5 Tools)

1. **`search_realty_capabilities`** — Inspect supported countries (16 packs + live upstream), portal allowlists, statutory tax frameworks, legal red-flag checklists, and deed registries.
2. **`xray_property_url`** — Audit a listing URL or structured parameters (`url`, `countryCode`, `corridorId`, `askingEur`, `areaSqm`, `text`, `titleStage`). Returns ask-to-deed spread, full landed closing cost breakdown, legal title blockers, 3-tier truth tags, and SEP-1865 MCP App card metadata (`ui://realty/xray-card`).
3. **`execute_realty_audit`** — Run cross-border purchasing power comparisons (`compare_corridors`), official deed benchmark queries (`get_benchmarks`), or country-pack landed closing-cost simulations (`closing_cost_audit`).
4. **`audit_physical_risk`** — Evaluate seismic hazard (EFEHR/ESHM20 PGA), flood/coastal exposure, and building-era retrofit risk for a city, corridor, or latitude/longitude pair.
5. **`mint_verified_broker_brief`** — Mint a 168-hour expiring, zero-PII buyer verification link (`/b/<token>`) + private buyer receipt (`/r/<token>`) so buyers can request official title proof (Act 16, HTK, Nota Simple, DPE, Zemljiška knjiga, RGZ, Imoten list, Grundbuch, Oqood) before sharing personal phone or email.

## Direct REST Equivalents (Zero Auth)

- `POST https://realty.peycheff.com/api/xray`
- `GET https://realty.peycheff.com/api/benchmarks`
- `GET https://realty.peycheff.com/api/compare?budgetEur=180000&targetAreaSqm=65&walkableOnly=true`
- `POST https://realty.peycheff.com/api/briefs`

## Operating Rules

1. **Always tag provenance with 3-tier truth**:
   - `T1_OFFICIAL_DEED`: Official notarized deed registry or statistical index (Eurostat, DVF, HM Land Registry, Registradores, GURS, RGZ, NSI, DLD).
   - `T2_VERIFIED_LISTING`: Extracted portal asking price, area, or declared document status.
   - `T3_AI_ESTIMATE`: Modelled CapEx, seismic/flood heuristic, or inferred net-area adjustment.
2. **Never treat portal asking prices as market value**: Always report the ask-to-deed spread and all-in landed closing cost.
3. **Flag hard title blockers before any deposit**: Missing occupancy permit (Act 16 in BG, HTK in GR, uporabno dovoljenje in SI, neuknjiženo / ozakonjenje in RS, missing Imoten list in MK, illegal `αυθαίρετα`, Spanish `okupas` / missing Nota Simple, BG `atelie` non-residential zoning, French DPE F/G rental ban).
4. **Zero unsolicited outreach**: Never send cold messages or calls. Use the opt-in 168h `/b/<token>` broker brief link so the selling broker initiates contact.
5. **Independent counsel**: Recommend independent buyer-side title counsel, never the seller's or broker's lawyer.
