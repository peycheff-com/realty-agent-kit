# AGENTS.md — Realty Agent Kit

Open-source global cross-border real estate intelligence, verification, and autonomous deal-ops kit backed by the live zero-auth Peycheff Realty MCP and REST API at `https://realty.peycheff.com`.

## Discovery & Protocols

| Surface | Path / URL | Standard |
|---|---|---|
| Live MCP Server | `https://realty.peycheff.com/mcp` | MCP Streamable HTTP (`2025-03-26`) |
| Local MCP Bridge (Code Mode + MCP Apps) | `node mcp-bridge/bin/realty-mcp.mjs` (`@peycheff/realty-mcp`) | MCP stdio + Cloudflare Code Mode (5 tools) + SEP-1865 `ui://realty/xray-card` |
| Official MCP Registry | `server.json` | `2025-12-11` server schema |
| Docker MCP Registry | `server.yaml` | Docker MCP catalog |
| Smithery | `smithery.yaml` | Smithery stdio config |
| Glama | `glama.json` | Glama server metadata |
| Google A2A | `.well-known/agent-card.json` | A2A v1.0 |
| Remote MCP Server Card | `.well-known/mcp/server-card.json` | MCP Server Card |
| API Catalog | `.well-known/api-catalog` | RFC 9727 `application/linkset+json` |
| Agent Skills | `.well-known/agent-skills/index.json` | Agent Skills Index (`skills/global-realty/SKILL.md`) |
| W3C WebMCP | `mcp-app/webmcp-bridge.js` | `navigator.modelContext` / `document.modelContext.registerTool` |
| Payment Gating | `mcp-bridge/x402.mjs` | HTTP 402 x402 USDC on Base (`eip155:8453`) + Bazaar manifest |

## Repository Layout

- `packs/` — 16 country packs (EU, UK, UAE, US, Balkans) with official deed registries, closing costs, legal traps, and portal lists.
- `etl/` & `datasets/` — Live Eurostat `prc_hpi_q` + national cadastre/registry probes, ZSTD Parquet export, EFEHR physical hazard enrichment, and SHA-256 provenance.
- `mcp-bridge/` — Zero-dependency Cloudflare Code Mode stdio-to-HTTP bridge (`bin/realty-mcp.mjs`), x402 middleware (`x402.mjs`), and `.mcpb` desktop bundle builder (`build-mcpb.mjs`).
- `mcp-app/` — Self-contained CSP-safe SEP-1865 MCP App card (`xray-card.html`) and W3C WebMCP drop-in module (`webmcp-bridge.js`).
- `extension/` — 32+ portal Chrome MV3 Shadow-DOM X-Ray extension with SPA navigation detection and universal fallback parser.
- `ai-auditor/` — 3-stage duplicate photo detection (`dedupe_engine.py`) and multimodal legal/CapEx listing auditor (`listing_auditor.mjs`).
- `telegram-bot/` — Zero-dependency Node 22+ / Cloudflare Workers Telegram bot (32+ portals, universal `/xray`, voice/photo intake hooks, strict group silence, hard outbound policy guard).
- `agent-harness/` — Self-hosted sovereign deal control plane, Restate/FalkorDB/Qdrant stack, Cloudflare Email Worker (`deals@peycheff.com`), and outbound policy gate.
- `tests/` — Verification suite (`npm test`).

## Guardrails for Coding Agents

1. **Zero secrets in git**: Never commit API keys, bot tokens, or credentials.
2. **Zero runtime npm dependencies** in `mcp-bridge/`, `mcp-app/`, and `telegram-bot/`.
3. **Hard Outbound Policy Gate**: Never enable unsolicited outbound messaging or calling by default (`OUTBOUND_MODE=dry_run`, explicit human approval required).
4. **3-Tier Truth Hygiene**: Always distinguish `[T1: OFFICIAL_DEED]`, `[T2: VERIFIED_LISTING]`, and `[T3: AI_ESTIMATE]` — never present asking prices or estimates as official notarized deeds.
5. **Verification**: Run `npm test` and live smoke checks against `https://realty.peycheff.com/mcp` before shipping.
