---
name: peycheff-realty-principal
description: Use when a buyer, seller, or real estate operator asks to submit an off-market Principal brief to Ari, inspect a Building Ledger, generate a shareable Negotiation Action Replay card, or audit a residential property listing across 33 European countries and 52 portals via Peycheff Realty MCP.
---

# Peycheff Realty Principal & Property Audit

Use this skill to work with the zero-auth Peycheff Realty MCP server (`https://realty.peycheff.com/mcp`) or the local stdio bridge (`@peycheff/realty-mcp`).

## Quick Connect

### One-command skill install
```bash
npx skills add peycheff-com/realty-agent-kit --skill peycheff-realty-principal
```

### Remote Streamable HTTP MCP (zero API keys)
```json
{
  "mcpServers": {
    "peycheff-realty": {
      "url": "https://realty.peycheff.com/mcp"
    }
  }
}
```

### Local stdio MCP bridge (Code Mode + SEP-1865 MCP App)
The package is not published to npm. Run it from a clone:

```bash
git clone https://github.com/peycheff-com/realty-agent-kit
node realty-agent-kit/mcp-bridge/bin/realty-mcp.mjs
```

## Available Tools

These are the local bridge's tool names. The remote server has nine tools under its own names: `xray_balkan_listing`, `compare_balkan_corridors`, `get_notary_benchmarks`, `create_broker_verification_brief`, `submit_principal_brief`, `get_building_ledger`, `get_action_replay`, `ask_ari_europe` and `ask_ari_autonomous`. A principal brief needs the side (`side` on the bridge, `role` on the remote server), the location, the floor area and the private limit.

| Tool | Purpose | Consent / Privacy Rule |
|---|---|---|
| `xray_property_url` | Compare an asking price against published references, landed closing taxes, and legal cues. | Read-only public listing facts only; no personal contacts or private links. |
| `get_building_ledger` | Read public building-level deed references, verified demand count, and structural notes for a district or building slug. | Read-only public facts; never includes private ceilings or reserves. |
| `get_action_replay` | Fetch or build a shareable zero-PII Negotiation Action Replay (`/{lang}/replay/...`) for a seller or broker. | Read-only; contains only public listing price, area, reference rate, and cost schedule. |
| `submit_principal_brief` | Register a blind off-market buyer or seller brief with Ari and receive a private `/p/<token>` receipt. | Requires explicit user confirmation (`principalRequested: true`). Keep `/p/<token>` private. |
| `mint_verified_broker_brief` | Mint an expiring 168-hour broker verification invitation (`/b/<token>`) and private buyer receipt (`/r/<token>`). | Requires explicit buyer confirmation (`buyerRequested: true`). Share only `portalInquiryMessage`. |
| `execute_realty_audit` | Compare corridors by budget, read notary benchmarks, audit closing costs, or run local listing text checks. | Read-only public facts. |
| `search_realty_capabilities` | List supported countries (33 European countries + global packs), portals (52+), 25 native cadastre registries, and closing-cost rules. | Local read-only lookup. |
| `audit_physical_risk` | Read EFEHR reference-rock ground motion at a public city anchor. | Local read-only lookup; does not replace a site engineer. |

## Workflow

1. **Audit first**: Run `xray_property_url` or `get_building_ledger` using public listing facts (`corridorId`, `askingEur`, `areaSqm`, `countryCode`, `district`).
2. **Verify provenance**: Keep every figure tagged with its source tier:
   - `T1_OFFICIAL_DEED`: official notarized registries and statistical indices.
   - `T2_VERIFIED_LISTING`: parsed asking price, area, or declared cues from a public listing.
   - `T3_AI_ESTIMATE`: modelled CapEx, hazard context, or heuristic adjustments. Never present estimates as official deeds.
3. **Prepare negotiation evidence**: Call `get_action_replay` when the user wants a shareable negotiation summary for a seller or broker.
4. **Submit an off-market Principal brief (only when explicitly requested)**:
   - Confirm the user's role (`buyer` or `seller`), location, area, and budget or asking price.
   - Strip personal emails, phone numbers, and identity numbers from `notes`.
   - Call `submit_principal_brief` with `principalRequested: true`.
   - Return the private `/p/<token>` receipt URL directly to the user and note that counterparty contact happens only after mutual opt-in.

## Pan-European Coverage (v3.0.0)

- **33 European Countries**: EU-27 (`AT, BE, BG, CY, CZ, DE, DK, EE, ES, FI, FR, GR, HR, HU, IE, IT, LT, LU, LV, MT, NL, PL, PT, RO, SE, SI, SK`) plus `GB, CH, NO, RS, MK, ME`.
- **52 Portals**: Full browser HUD and zero-slash natural chat intake across 52 European & global listing portals.
- **25 Native Languages & Cadastre Registries**: Automated verification across `Act 16`, `HTK`, `Nota Simple`, `DPE`, `Grundbuch`, `Caderneta Predial`, `Visura Catastale`, `Kadaster`, `Księga Wieczysta`, `List vlastnictví`, `List vlastníctva`, `Tulajdoni lap`, `Extras de Carte Funciară`, `Vlasnički list`, `Lantmäteriet`, `Tingbog`, `Folio/BER`, `Kinnistusraamat`, `Lainhuutotodistus`, `Registrų centras`, `Zemesgrāmata`, `Grunnboksutskrift`, `HM Land Registry`, `Zemljiška knjiga`, `uknjiženo`, `Imoten list`, and `List nepokretnosti`.

## Safety Boundaries

- Never submit `submit_principal_brief` or `mint_verified_broker_brief` without an explicit request from the user in the current session.
- Never paste private receipt URLs (`/p/<token>` or `/r/<token>`), private buyer ceilings, or seller reserves into public channels or broker messages.
- Never send unsolicited emails, SMS, or messages to brokers or owners on the user's behalf.
