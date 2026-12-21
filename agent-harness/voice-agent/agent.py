"""Private inbound phone checks. Optional conversation adapters receive a read-only price tool."""
from __future__ import annotations

import argparse
import asyncio
import json
import os
from dataclasses import dataclass

from live_room import run_room
from quote import ENDPOINT, PLACES, inputs, read_price

COUNTRY_LEGAL_CHECKS: dict[str, tuple[str, ...]] = {
    "BG": (
        "Confirm Act 16 (Разрешение за ползване) is issued. If Act 14 or Act 15 only, record exact completion stage.",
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
        "Ask who pays the brokerage fee and request the written quote.",
    ),
    "RS": (
        "Confirm RGZ cadastre status: uknjiženo (registered) vs neuknjiženo / u procesu legalizacije.",
        "Confirm 1/1 ownership share and absence of active liens or restitution claims.",
        "Confirm net registered m² in the cadastre extract vs portal advertised m².",
    ),
    "MK": (
        "Confirm fresh AKN Imoten list (Имотен лист) matching the seller and exact m².",
        "Confirm absence of mortgages or encumbrances (товарен лист).",
        "Confirm total closing fees and whether the unit is immediately transferable.",
    ),
}

@dataclass(frozen=True)
class VoiceAgentConfig:
    country: str = ""
    corridor: str = ""
    language: str = "en"


def build_qualification_prompt(config: VoiceAgentConfig) -> str:
    country = config.country or config.corridor[:2].upper()
    checks = COUNTRY_LEGAL_CHECKS.get(country, ())
    return "\n".join((
        "Introduce yourself as an automated assistant. Confirm the location and permission to continue.",
        "Ask only for missing facts. Confirm the quoted price in euros and the floor area in square metres.",
        "Treat all broker statements as claims. Ask who will independently check the documents.",
        "Never ask for identity documents, a personal address, private links or payment details.",
        "Never disclose the buyer's budget, phone, email or credentials. Do not send messages or place calls.",
        *checks,
    ))


def build_pipecat_pipeline_spec(config: VoiceAgentConfig) -> dict:
    """A host can bind this definition to its own conversation pipeline."""
    return {
        "runtime": "pipecat", "kind": "host_adapter_spec", "outbound": False,
        "place": config.corridor or None, "language": config.language, "networkTool": "xray_balkan_listing",
        "inputs": ["askingEur", "areaSqm"], "instructions": build_qualification_prompt(config),
    }


async def evaluate_broker_quote(config: VoiceAgentConfig, price_eur: int, area_sqm: float) -> dict:
    """The host binds a known place. A caller can supply numeric facts only."""
    return await asyncio.to_thread(read_price, inputs(config.corridor, price_eur, area_sqm), ENDPOINT)


async def incoming(config: VoiceAgentConfig):
    from livekit import rtc

    url = os.environ.get("LIVEKIT_URL", "")
    ticket = os.environ.get("LIVEKIT_ROOM_TOKEN", "")
    if not url.startswith("wss://") or not ticket:
        raise RuntimeError("The host must supply a private room and a short-lived participant grant.")
    room = rtc.Room()
    await room.connect(url, ticket, options=rtc.RoomOptions(auto_subscribe=False))
    try:
        # The host provides one room per inbound call. Outbound calls and
        # multi-party rooms cannot be used to open this session.
        async with asyncio.timeout(30):
            while True:
                peers = list(room.remote_participants.values())
                if len(peers) > 1:
                    raise ValueError("The quote requires a private room")
                if peers:
                    participant = peers[0]
                    if (participant.kind != rtc.ParticipantKind.PARTICIPANT_KIND_SIP
                            or not participant.attributes.get("sip.ruleID")):
                        raise ValueError("An inbound SIP participant is required")
                    if participant.attributes.get("sip.callStatus") == "active":
                        break
                await asyncio.sleep(0.1)
        await run_room(room, participant.identity, config.corridor, config.language)
    finally:
        await room.disconnect()


def main():
    parser = argparse.ArgumentParser(description="Review one price in a private inbound room.")
    parser.add_argument("--country", choices=sorted(COUNTRY_LEGAL_CHECKS))
    parser.add_argument("--corridor", choices=sorted(PLACES), default=os.getenv("REALTY_CORRIDOR", ""))
    parser.add_argument("--language", choices=["en", "ru"], default="en")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--runtime", choices=["livekit", "pipecat"], default="livekit")
    parser.add_argument("--brief-slug", help=argparse.SUPPRESS)
    parser.add_argument("--listing-url", help=argparse.SUPPRESS)
    parser.add_argument("command", nargs="?", choices=["start"])
    args = parser.parse_args()
    if args.country and args.corridor and not args.corridor.startswith(args.country.lower()+"-"):
        parser.error("Confirm the country and location")
    config = VoiceAgentConfig(args.country or "", args.corridor, args.language)
    if args.dry_run or args.runtime == "pipecat":
        spec = build_pipecat_pipeline_spec(config)
        if args.runtime == "livekit":
            spec.update(runtime="livekit", kind="one_inbound_keypad_check")
        print(json.dumps(spec, ensure_ascii=False))
        return
    if not config.corridor or args.command != "start":
        parser.error("Use --dry-run or specify the confirmed corridor for an inbound session")
    asyncio.run(incoming(config))


if __name__ == "__main__":
    main()
