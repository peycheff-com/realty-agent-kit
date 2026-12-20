---
name: balkan-realty
description: Alias for skills/global-realty/SKILL.md — audit Balkan residential property listings across Bulgaria (BG), Greece (GR), Slovenia (SI), Serbia (RS), and North Macedonia (MK) using official deed benchmarks, full landed closing cost models, legal registry red flags, and zero-PII 168h expiring broker briefs via Peycheff Realty MCP.
---

# Balkan Realty Due-Diligence Skill (Alias)

> This skill is maintained as a backward-compatible alias for [`skills/global-realty/SKILL.md`](../global-realty/SKILL.md), which expands coverage from the 5 Balkan markets (BG, GR, SI, RS, MK) to 16 global cross-border markets (EU, UK, UAE, US, Balkans).

## Live MCP & Stdio Bridge

- **Remote Streamable HTTP MCP (Zero Auth)**: `https://realty.peycheff.com/mcp`
- **Global Stdio Bridge**: `npx -y @peycheff/realty-mcp` (`node mcp-bridge/bin/realty-mcp.mjs`)
- **Legacy Stdio Alias**: `node mcp-bridge/bin/balkan-realty-mcp.mjs`

See [`skills/global-realty/SKILL.md`](../global-realty/SKILL.md) for the complete 5-tool Cloudflare Code Mode surface, SEP-1865 MCP Apps card (`ui://realty/xray-card`), 3-tier truth rules, and REST endpoints.
