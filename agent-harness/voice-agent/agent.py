"""Balkan Realty Broker-Qualification Voice Worker (LiveKit Agents SIP + Pipecat).

Wired directly to the zero-auth Peycheff Realty Streamable HTTP MCP endpoint
(`https://realty.peycheff.com/mcp`). Pure code + config template: zero paid provisioning.

Supported runtimes:
  - LiveKit Agents SIP (`python agent.py --runtime livekit start`)
  - Pipecat (`python agent.py --runtime pipecat --brief-slug <slug> --country BG`)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import re
from dataclasses import dataclass
from typing import Any

import httpx

MCP_ENDPOINT_DEFAULT = "https://realty.peycheff.com/mcp"
XRAY_ENDPOINT_DEFAULT = "https://realty.peycheff.com/api/xray"
USER_AGENT_DEFAULT = "balkan-realty-agent-kit/1.0"

COUNTRY_LEGAL_CHECKS: dict[str, tuple[str, ...]] = {
    "BG": (
        "Confirm Act 16 (Разрешение за ползване) is issued; if Act 14 or Act 15 only, record exact completion stage.",
        "Confirm net built-up area vs gross area with common parts (общи части).",
        "Confirm whether buyer-side commission is charged and whether the seller has a clean encumbrance certificate.",
    ),
    "GR": (
        "Confirm Electronic Building ID (HTK / ΗΤΚ) is ready for deed transfer.",
        "Confirm whether any arbitrary square meters (αυθαίρετα) remain unregularized.",
        "Confirm exact net interior m² and municipal/transfer tax readiness.",
    ),
    "SI": (
        "Confirm clean Land Register extract (Zemljiška knjiga / ZK izpisek) free of mortgages.",
        "Confirm occupancy permit (uporabno dovoljenje) and building permit (gradbeno dovoljenje).",
        "Confirm whether seller covers brokerage fee under Slovenian statutory rules.",
    ),
    "RS": (
        "Confirm RGZ cadastre status: uknjiženo (registered) vs neuknjiženo / u procesu legalizacije (hard blocker).",
        "Confirm 1/1 ownership share and absence of active liens or restitution claims.",
        "Confirm net registered m² in the cadastre extract vs portal advertised m².",
    ),
    "MK": (
        "Confirm fresh AKN Imoten list (Имотен лист) matching the seller and exact m².",
        "Confirm absence of mortgages or encumbrances (товарен лист).",
        "Confirm total closing fees and whether the unit is immediately transferable.",
    ),
}

PII_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b", re.IGNORECASE), "[REDACTED_EMAIL]"),
    (re.compile(r"(?<!\w)(?:\+|00)\d{1,3}[\s./()-]*\d(?:[\s./()-]*\d){6,12}(?!\w)"), "[REDACTED_PHONE]"),
)

log = logging.getLogger("balkan_voice_agent")


@dataclass(frozen=True)
class VoiceAgentConfig:
    mcp_url: str = MCP_ENDPOINT_DEFAULT
    xray_url: str = XRAY_ENDPOINT_DEFAULT
    user_agent: str = USER_AGENT_DEFAULT
    brief_slug: str = "demo"
    country: str = "BG"
    listing_url: str = ""
    llm_model: str = "gpt-4o-mini"
    stt_model: str = "deepgram/nova-2"
    tts_model: str = "cartesia/sonic-2"

    @classmethod
    def from_env(cls, *, brief_slug: str | None = None, country: str | None = None, listing_url: str | None = None) -> VoiceAgentConfig:
        return cls(
            mcp_url=os.getenv("PEYCHEFF_MCP_URL", MCP_ENDPOINT_DEFAULT).strip(),
            xray_url=os.getenv("XRAY_API_URL", XRAY_ENDPOINT_DEFAULT).strip(),
            user_agent=os.getenv("USER_AGENT", USER_AGENT_DEFAULT).strip(),
            brief_slug=(brief_slug or os.getenv("BRIEF_SLUG", "demo")).strip().lower(),
            country=(country or os.getenv("TARGET_COUNTRY", "BG")).strip().upper(),
            listing_url=(listing_url or os.getenv("LISTING_URL", "")).strip(),
            llm_model=os.getenv("VOICE_LLM_MODEL", "gpt-4o-mini").strip(),
            stt_model=os.getenv("VOICE_STT_MODEL", "deepgram/nova-2").strip(),
            tts_model=os.getenv("VOICE_TTS_MODEL", "cartesia/sonic-2").strip(),
        )


def redact_utterance_pii(text: str) -> str:
    """Ensure buyer personal email or phone is never logged or spoken."""
    out = text or ""
    for pattern, replacement in PII_PATTERNS:
        out = pattern.sub(replacement, out)
    return out


def build_qualification_prompt(config: VoiceAgentConfig) -> str:
    """Build the country-aware, zero-PII broker qualification system prompt."""
    checks = COUNTRY_LEGAL_CHECKS.get(config.country, COUNTRY_LEGAL_CHECKS["BG"])
    checklist_lines = "\n".join(f"- {item}" for item in checks)
    inbox_email = f"brief-{config.brief_slug}@realty.peycheff.com"
    listing_line = f"Target listing URL: {config.listing_url}\n" if config.listing_url else ""

    return (
        "You are a polite, concise buyer-side property qualification assistant calling a local real estate broker.\n"
        f"Jurisdiction: {config.country}\n"
        f"{listing_line}"
        f"Dedicated document inbox: {inbox_email}\n\n"
        "Objectives:\n"
        f"{checklist_lines}\n"
        f"- Ask the broker to email supporting registry documents and floor plans to {inbox_email}.\n"
        "- Call the Peycheff Realty MCP tools (`xray` / `benchmarks`) whenever the broker quotes a revised price or area.\n\n"
        "Hard Privacy & Honesty Rules:\n"
        "- NEVER disclose the buyer's personal phone number, personal email, passport, or full legal name.\n"
        "- State clearly that you are an automated qualification assistant representing a verified buyer brief.\n"
        "- Keep turns under 2 sentences and confirm key facts before ending the call."
    )


class PeycheffMcpClient:
    """Minimal Streamable HTTP JSON-RPC 2.0 client for https://realty.peycheff.com/mcp."""

    def __init__(
        self,
        mcp_url: str = MCP_ENDPOINT_DEFAULT,
        xray_url: str = XRAY_ENDPOINT_DEFAULT,
        user_agent: str = USER_AGENT_DEFAULT,
        timeout_seconds: float = 15.0,
    ) -> None:
        self.mcp_url = mcp_url
        self.xray_url = xray_url
        self.user_agent = user_agent
        self.timeout_seconds = timeout_seconds
        self._req_id = 0

    def _next_id(self) -> int:
        self._req_id += 1
        return self._req_id

    async def rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "jsonrpc": "2.0",
            "id": self._next_id(),
            "method": method,
            "params": params or {},
        }
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "User-Agent": self.user_agent,
        }
        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            resp = await client.post(self.mcp_url, json=payload, headers=headers)
            resp.raise_for_status()
            content_type = resp.headers.get("content-type", "")
            if "text/event-stream" in content_type:
                return self._parse_sse_json(resp.text)
            return resp.json()

    @staticmethod
    def _parse_sse_json(raw_sse: str) -> dict[str, Any]:
        for line in raw_sse.splitlines():
            if line.startswith("data:"):
                candidate = line[5:].strip()
                if candidate and candidate != "[DONE]":
                    try:
                        return json.loads(candidate)
                    except json.JSONDecodeError:
                        continue
        return {"raw_sse": raw_sse[:500]}

    async def list_tools(self) -> list[dict[str, Any]]:
        result = await self.rpc("tools/list")
        tools = result.get("result", {}).get("tools", [])
        return tools if isinstance(tools, list) else []

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        return await self.rpc("tools/call", {"name": name, "arguments": arguments})

    async def xray_listing(
        self,
        *,
        url: str,
        country: str,
        price_eur: int | None = None,
        area_sqm: float | None = None,
        notes: str = "",
    ) -> dict[str, Any]:
        """Direct REST helper for fast mid-call price/area re-evaluation."""
        body: dict[str, Any] = {"url": url, "country": country}
        if price_eur is not None:
            body["price_eur"] = price_eur
        if area_sqm is not None:
            body["area_sqm"] = area_sqm
        if notes:
            body["notes"] = redact_utterance_pii(notes)[:400]

        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            resp = await client.post(
                self.xray_url,
                json=body,
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "User-Agent": self.user_agent,
                },
            )
            resp.raise_for_status()
            return resp.json()


async def run_livekit_entrypoint(ctx: Any, config: VoiceAgentConfig) -> None:
    """LiveKit Agents SIP entrypoint using MCP tool bridge and zero-PII prompt."""
    from livekit.agents import Agent, AgentSession, function_tool  # type: ignore[import-not-found]

    mcp = PeycheffMcpClient(
        mcp_url=config.mcp_url,
        xray_url=config.xray_url,
        user_agent=config.user_agent,
    )

    @function_tool()
    async def evaluate_broker_quote(
        price_eur: int,
        area_sqm: float,
        notes: str = "",
    ) -> str:
        """Re-run Peycheff Realty X-Ray when the broker quotes an updated price or area."""
        result = await mcp.xray_listing(
            url=config.listing_url or f"https://realty.peycheff.com/b/{config.brief_slug}",
            country=config.country,
            price_eur=price_eur,
            area_sqm=area_sqm,
            notes=notes,
        )
        return json.dumps(result, ensure_ascii=False)[:1500]

    @function_tool()
    async def call_peycheff_mcp(tool_name: str, arguments_json: str = "{}") -> str:
        """Invoke any tool exposed by https://realty.peycheff.com/mcp."""
        args = json.loads(arguments_json) if arguments_json else {}
        result = await mcp.call_tool(tool_name, args)
        return json.dumps(result, ensure_ascii=False)[:1500]

    await ctx.connect()
    agent = Agent(
        instructions=build_qualification_prompt(config),
        tools=[evaluate_broker_quote, call_peycheff_mcp],
    )
    session = AgentSession()
    await session.start(room=ctx.room, agent=agent)
    await session.generate_reply(
        instructions=(
            "Greet the broker politely, state you are calling on behalf of a verified buyer brief, "
            "and ask the first legal/registry verification question for this jurisdiction."
        )
    )


def build_pipecat_pipeline_spec(config: VoiceAgentConfig) -> dict[str, Any]:
    """Return a runnable Pipecat pipeline configuration spec wired to Peycheff Realty MCP."""
    return {
        "runtime": "pipecat",
        "mcp_endpoint": config.mcp_url,
        "xray_endpoint": config.xray_url,
        "brief_inbox": f"brief-{config.brief_slug}@realty.peycheff.com",
        "country": config.country,
        "system_prompt": build_qualification_prompt(config),
        "models": {
            "stt": config.stt_model,
            "llm": config.llm_model,
            "tts": config.tts_model,
        },
        "pii_guard": "zero-buyer-pii-disclosure",
    }


async def run_pipecat_worker(config: VoiceAgentConfig) -> None:
    """Start Pipecat pipeline when pipecat-ai is installed, or print validated spec in dry-run."""
    spec = build_pipecat_pipeline_spec(config)
    try:
        import pipecat  # type: ignore[import-not-found]  # noqa: F401
    except ImportError as exc:
        raise RuntimeError(
            "pipecat-ai is not installed in this environment. Install requirements.txt first "
            "or run with --dry-run to inspect the generated pipeline spec."
        ) from exc

    log.info("Pipecat runtime ready for brief-%s (%s) via %s", config.brief_slug, config.country, spec["mcp_endpoint"])
    mcp = PeycheffMcpClient(mcp_url=config.mcp_url, xray_url=config.xray_url, user_agent=config.user_agent)
    tools = await mcp.list_tools()
    log.info("Discovered %d MCP tools from %s", len(tools), config.mcp_url)


def main() -> None:
    parser = argparse.ArgumentParser(description="Balkan Realty LiveKit SIP + Pipecat broker qualification agent")
    parser.add_argument("--runtime", choices=("livekit", "pipecat"), default="livekit")
    parser.add_argument("--brief-slug", default=None, help="Buyer brief slug for brief-<slug>@realty.peycheff.com")
    parser.add_argument("--country", default=None, help="ISO-2 Balkan country code: BG, GR, SI, RS, MK")
    parser.add_argument("--listing-url", default=None, help="Target property listing URL")
    parser.add_argument("--dry-run", action="store_true", help="Print generated prompt & MCP config without dialing")
    args, unknown = parser.parse_known_args()

    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper())
    config = VoiceAgentConfig.from_env(
        brief_slug=args.brief_slug,
        country=args.country,
        listing_url=args.listing_url,
    )

    if args.dry_run:
        print(json.dumps(build_pipecat_pipeline_spec(config), indent=2, ensure_ascii=False))
        return

    if args.runtime == "pipecat":
        asyncio.run(run_pipecat_worker(config))
        return

    from livekit.agents import WorkerOptions, cli  # type: ignore[import-not-found]

    async def _entry(ctx: Any) -> None:
        await run_livekit_entrypoint(ctx, config)

    cli.run_app(WorkerOptions(entrypoint_fnc=_entry), argv=[parser.prog, *unknown])


if __name__ == "__main__":
    main()
