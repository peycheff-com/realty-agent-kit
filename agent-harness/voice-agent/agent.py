"""Ari Principal voice agent across all 33 European markets (EU-27 + GB, CH, NO, RS, MK, ME).

Pre-reads listing X-Ray, cross-portal duplicate spread, and official deed benchmark
BEFORE sentence #1, speaks 25 native European languages plus English and Russian,
enforces strict confidentiality (never disclosing buyer ceiling or identity),
requests a Mercor-style 30s camera/cadastre verification, and supports
post-viewing feedback check-in mode.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
from dataclasses import dataclass
from pathlib import Path

from live_room import run_room
from quote import ENDPOINT, PLACES, XRAY_ENDPOINT, fetch_preread_xray, inputs, normalize_preread, read_price

DEFAULT_VERIFY_UNIT_URL = "https://realty.peycheff.com/verify-unit"

COUNTRY_LEGAL_CHECKS: dict[str, tuple[str, ...]] = {
    "BG": (
        "Confirm Act 16 (Разрешение за ползване) is issued. If Act 14 or Act 15 only, record exact completion stage.",
        "Confirm net built-up area vs gross area with common parts (общи части).",
        "Confirm whether buyer-side commission is charged and whether the seller has a clean encumbrance certificate (Удостоверение за тежести).",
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
    "ES": (
        "Confirm a fresh Nota Simple Informativa from Registro de la Propiedad free of cargas or embargos.",
        "Confirm Cédula de Habitabilidad / ITE inspection status and zero comunidad de propietarios arrears.",
        "Confirm registered escritura m² vs Catastro m² and exact ITP/AJD transfer tax exposure.",
    ),
    "PT": (
        "Confirm updated Caderneta Predial and Certidão Permanente do Registo Predial with clean title.",
        "Confirm Licença de Utilização (occupancy license) and valid Certificado Energético.",
        "Confirm IMT/stamp duty basis, condominium reserve arrears, and net private area (área bruta privativa).",
    ),
    "IT": (
        "Confirm Visura Catastale, Atto di Provenienza, and full conformità urbanistica e catastale (no abusivismo edilizio).",
        "Confirm valid APE energy certificate and recent assemblea condominiale minutes for extraordinary works.",
        "Confirm net walkable area (superficie calpestabile) vs commercial m² and imposta di registro basis.",
    ),
    "FR": (
        "Confirm complete DDT (Dossier de Diagnostic Technique) including DPE class — flag class F or G passoire thermique.",
        "Confirm certified Loi Carrez net floor area and Loi ALUR copropriété pre-état daté.",
        "Confirm whether agency fees (honoraires) are charge vendeur or charge acquéreur and recent PV d'assemblée générale.",
    ),
    "DE": (
        "Confirm current Grundbuchauszug (Abteilung II easements & Abteilung III mortgages) is clean.",
        "Confirm Teilungserklärung, last three WEG Eigentümerversammlung Protokolle, Hausgeld, and Instandhaltungsrücklage.",
        "Confirm WoFlV net living area, Energieausweis, and Maklerprovision split under the 50/50 statutory cap.",
    ),
    "AT": (
        "Confirm clean Grundbuchauszug (A/B/C-Blatt) free of Pfandrechte or Vorkaufsrechte.",
        "Confirm Nutzwertgutachten, WEG Reparaturrücklage balance, and monthly Betriebskosten.",
        "Confirm net usable m² (Nutzfläche) and Maklerprovision compliance under Bestellerprinzip.",
    ),
    "NL": (
        "Confirm Kadaster eigendomsinformatie and whether the property is eigen grond or erfpacht (ground lease canon/afkoop).",
        "Confirm active VvE status, MJOP (multi-year maintenance plan), and reserve fund adequacy.",
        "Confirm NEN 2580 measured usable floor area, official energielabel, and foundation/asbestos disclosures.",
    ),
    "GB": (
        "Confirm HM Land Registry title register and freehold vs leasehold status (remaining lease years, ground rent, service charge).",
        "Confirm Section 20 major works notices, EPC rating, and EWS1 cladding certificate where applicable.",
        "Confirm RICS GIA/NIA floor area and whether chain-free completion is available.",
    ),
    "PL": (
        "Confirm Księga Wieczysta (KW sections II-IV) for clean ownership, claims, and absence of hipoteka.",
        "Confirm pełna własność vs spółdzielcze własnościowe status, monthly czynsz, and fundusz remontowy.",
        "Confirm net usable area (powierzchnia użytkowa) vs advertised m² and świadectwo charakterystyki energetycznej.",
    ),
    "RO": (
        "Confirm fresh Extras de Carte Funciară pentru Informare (ANCPI) free of sarcini or litigii.",
        "Confirm Autorizație de Construire, Proces-Verbal de Recepție, and building seismic risk class (clasa de risc seismic).",
        "Confirm cadastral net usable area (suprafață utilă) vs built area and certificatul energetic.",
    ),
    "HR": (
        "Confirm clean Vlasnički list / Zemljišnoknjižni izvadak (ZK uložak / e-Izvadak) aligned with Katastar records.",
        "Confirm Uporabna dozvola (occupancy permit) and completed etažiranje (condominium subdivision).",
        "Confirm energetski certifikat, net interior m², and whether buyer-side agency commission is charged.",
    ),
    "BE": (
        "Confirm Kadastraal uittreksel / Extrait cadastral and kadastraal inkomen (KI / revenu cadastral).",
        "Confirm valid EPC / PEB energy certificate, electrical inspection (AREI/RGIE), and soil certificate (bodemattest).",
        "Confirm net interior m² and co-ownership syndicus reserve fund and upcoming extraordinary works.",
    ),
    "CH": (
        "Confirm current cantonal Grundbuchauszug / Extrait du registre foncier free of Schuldbriefe or Dienstbarkeiten.",
        "Confirm Lex Koller eligibility for non-resident buyers and Stockwerkeigentum (PPE) Erneuerungsfonds balance.",
        "Confirm net living area (Nettowohnfläche / surface habitable nette) and GEAK/CECB energy certificate.",
    ),
    "CY": (
        "Confirm separate Title Deed (Τίτλος Ιδιοκτησίας) is issued and free of developer mortgages or memos at DLS.",
        "Confirm Final Approval Certificate and planning/building permits match built area.",
        "Confirm VAT status (5% reduced vs 19% standard vs resale transfer fee) and net covered internal m².",
    ),
    "CZ": (
        "Confirm fresh List vlastnictví (LV) from ČÚZK free of zástavní právo (liens), věcné břemeno, or exekuce.",
        "Confirm osobní vlastnictví (OV) vs družstevní vlastnictví (cooperative) and SVJ fond oprav balance.",
        "Confirm PENB energy label and net floor area (podlahová plocha) excluding balcony/cellar.",
    ),
    "DK": (
        "Confirm Tingbogsattest (Tingbog) free of pantehæftelser or restrictive servitutter and check BBR-meddelelse accuracy.",
        "Confirm ejerlejlighed vs andelsbolig ownership, ejerforening financials, and Tilstandsrapport / Energimærke.",
        "Confirm residency rule compliance (bopælspligt) and net interior area vs BBR bruttoareal.",
    ),
    "EE": (
        "Confirm clean Kinnistusraamat (Land Register) extract free of hüpoteek (mortgages) or märked.",
        "Confirm kasutusluba (use permit) in Ehitisregister (EHR) matches the actual layout.",
        "Confirm korteriühistu (apartment association) loan obligations, utility arrears, and net heated area.",
    ),
    "FI": (
        "Confirm Lainhuutotodistus / Rasitustodistus or Asunto-osakeyhtiö Isännöitsijäntodistus and yhtiölaina (housing company debt share).",
        "Confirm 5-year maintenance plan (PTS), upcoming putkiremontti (pipe renovation), and own vs leased plot.",
        "Confirm velaton hinta (debt-free price), hoitovastike, and official net area (huoneistoala).",
    ),
    "HU": (
        "Confirm fresh Tulajdoni lap (Parts I-III) free of jelzálogjog (mortgages), végrehajtási jog, or haszonélvezeti jog.",
        "Confirm társasházi alapító okirat, közös költség (common charges), and Energetikai tanúsítvány.",
        "Confirm net floor area (nettó alapterület) and 4% transfer duty (illeték).",
    ),
    "IE": (
        "Confirm Tailte Éireann Land Registry Folio and freehold vs long leasehold status free of burdens.",
        "Confirm valid BER energy rating, OMC management company accounts, sinking fund, and MUD Act compliance.",
        "Confirm planning compliance certificate, LPT clearance, and net internal floor area.",
    ),
    "LT": (
        "Confirm fresh Registrų centras (NTR) extract verifying 100% baigtumas (completion) and residential paskirtis.",
        "Confirm absence of hipoteka, areštas, or servitutai on the unit and land share.",
        "Confirm energy performance certificate and exact kadastrinė byla net area.",
    ),
    "LU": (
        "Confirm Extrait cadastral (ACT) and certificat hypothécaire free of inscriptions or privileges.",
        "Confirm valid Passeport énergétique (CPE) and copropriété procès-verbaux for voted travaux.",
        "Confirm surface habitable nette, droit d'enregistrement (7% / Bëllegen Akt), and agency fee split.",
    ),
    "LV": (
        "Confirm clean Zemesgrāmata (Land Register) extract free of hipotēka, aizlieguma atzīmes, or unapproved pārbūve.",
        "Confirm whether land under the building is owned (īpašumā) or subject to statutory land use fee.",
        "Confirm kadastrālās uzmērīšanas lieta net area and zero utility/management arrears.",
    ),
    "ME": (
        "Confirm fresh List nepokretnosti (LN) from Uprava za nekretnine with 1/1 ownership and clean G-list.",
        "Confirm absence of 'bez dozvole' / 'prekoračenje dozvole' annotations and verify upotrebna dozvola.",
        "Confirm net registered area in LN vs advertised m² and progressive transfer tax.",
    ),
    "MT": (
        "Confirm clean Public Registry / Land Registry searches and freehold vs emphyteusis (cens / ground rent) terms.",
        "Confirm Planning Authority (PA) compliance certificate and whether AIP permit or SDA exemption applies.",
        "Confirm EPC certificate, internal vs external m², and stamp duty schedule.",
    ),
    "NO": (
        "Confirm Grunnboksutskrift from Kartverket free of pengeheftelser and verify selveier vs borettslag (fellesgjeld).",
        "Confirm NS 3600 Tilstandsrapport (TG2/TG3 items) and egenerklæringsskjema.",
        "Confirm BRA-i (internal usable area), felleskostnader, and dokumentavgift exposure.",
    ),
    "SE": (
        "Confirm Lantmäteriet fastighetsutdrag (for äganderätt) or BRF lägenhetsförteckning + senaste årsredovisning (skuld per m²).",
        "Confirm whether the BRF owns the land (friköpt) or holds a tomträtt (leasehold) and upcoming avgiftshöjningar.",
        "Confirm boarea (BOA) vs biarea (BIA), energideklaration, and confirmed pantsättningar.",
    ),
    "SK": (
        "Confirm fresh List vlastníctva (LV) from Kataster nehnuteľností (Part C free of záložné právo or ťarchy).",
        "Confirm kolaudačné rozhodnutie (occupancy decision) and správca confirmation of zero arrears.",
        "Confirm net floor area (podlahová plocha) and energetický certifikát.",
    ),
}

COUNTRY_PRIMARY_LANGUAGE: dict[str, str] = {
    "AT": "de", "BE": "nl", "BG": "bg", "CH": "de", "CY": "el", "CZ": "cs",
    "DE": "de", "DK": "da", "EE": "et", "ES": "es", "FI": "fi", "FR": "fr",
    "GB": "en", "GR": "el", "HR": "hr", "HU": "hu", "IE": "en", "IT": "it",
    "LT": "lt", "LU": "fr", "LV": "lv", "ME": "sr", "MK": "mk", "MT": "en",
    "NL": "nl", "NO": "no", "PL": "pl", "PT": "pt", "RO": "ro", "RS": "sr",
    "SE": "sv", "SI": "sl", "SK": "sk",
}

NATIVE_GREETINGS: dict[str, str] = {
    "bg": "Здравейте, обажда се Ари от Peycheff Realty относно обявата.",
    "cs": "Dobrý den, volá Ari z Peycheff Realty ohledně vaší nabídky.",
    "da": "Hej, det er Ari fra Peycheff Realty angående boligen.",
    "de": "Guten Tag, hier spricht Ari von Peycheff Realty bezüglich des Inserats.",
    "el": "Γεια σας, είμαι η Άρι από την Peycheff Realty σχετικά με το ακίνητο.",
    "en": "Hello, this is Ari from Peycheff Realty calling about the property listing.",
    "es": "Hola, soy Ari de Peycheff Realty llamando por el anuncio del inmueble.",
    "et": "Tere, helistab Ari ettevõttest Peycheff Realty korterikuulutuse asjus.",
    "fi": "Hei, täällä Ari Peycheff Realtyltä koskien asuntoilmoitusta.",
    "fr": "Bonjour, ici Ari de Peycheff Realty au sujet de l'annonce immobilière.",
    "hr": "Dobar dan, zove Ari iz Peycheff Realtyja u vezi oglasa za nekretninu.",
    "hu": "Jó napot kívánok, Ari vagyok a Peycheff Realty-től az ingatlanhirdetéssel kapcsolatban.",
    "it": "Buongiorno, sono Ari di Peycheff Realty in merito all'annuncio immobiliare.",
    "lt": "Laba diena, skambina Ari iš Peycheff Realty dėl nekilnojamojo turto skelbimo.",
    "lv": "Labdien, zvana Ari no Peycheff Realty saistībā ar nekustamā īpašuma sludinājumu.",
    "mk": "Добар ден, се јавува Ари од Peycheff Realty во врска со огласот.",
    "nl": "Goedendag, u spreekt met Ari van Peycheff Realty over de woningadvertentie.",
    "no": "Hei, dette er Ari fra Peycheff Realty angående boligannonsen.",
    "pl": "Dzień dobry, dzwoni Ari z Peycheff Realty w sprawie ogłoszenia nieruchomości.",
    "pt": "Olá, fala Ari da Peycheff Realty sobre o anúncio do imóvel.",
    "ro": "Bună ziua, sunt Ari de la Peycheff Realty în legătură cu anunțul imobiliar.",
    "ru": "Здравствуйте, это Ари из Peycheff Realty по поводу объявления о квартире.",
    "sk": "Dobrý deň, volá Ari z Peycheff Realty ohľadom ponuky nehnuteľnosti.",
    "sl": "Dober dan, kliče Ari iz Peycheff Realty glede nepremičninskega oglasa.",
    "sr": "Dobar dan, zove Ari iz Peycheff Realty u vezi oglasa za stan.",
    "sv": "Hej, det här är Ari från Peycheff Realty angående bostadsannonsen.",
}

SUPPORTED_LANGUAGES = tuple(sorted(NATIVE_GREETINGS))

SUPPORTED_MODES = ("supply_vetting", "post_viewing_feedback")


@dataclass(frozen=True)
class VoiceAgentConfig:
    country: str = ""
    corridor: str = ""
    language: str = "en"
    mode: str = "supply_vetting"
    pre_read: dict | None = None
    verify_unit_url: str = ""


def _format_preread_block(pre_read: dict | None) -> tuple[str, ...]:
    if not pre_read:
        return (
            "PRE-READ STATUS: No listing X-Ray pre-read supplied; confirm asking price in euros and net area in m² in sentence #1.",
        )
    normalized = normalize_preread(pre_read)
    lines = ["PRE-READ BRIEF (ABSORB BEFORE SENTENCE #1 — REFERENCE IMMEDIATELY):"]
    if normalized["title"] or normalized["listing_url"]:
        lines.append(f"- Listing: {normalized['title'] or normalized['listing_url']}")
    if normalized["asking_eur"] and normalized["area_sqm"]:
        ask_sqm = normalized["ask_eur_sqm"] or round(normalized["asking_eur"] / max(normalized["area_sqm"], 1.0))
        lines.append(
            f"- Listing X-Ray: EUR {normalized['asking_eur']:,} for {normalized['area_sqm']:g} m² (EUR {ask_sqm:,}/m²)."
        )
    if normalized["deed_benchmark_eur_sqm"]:
        spread = normalized["spread_pct"]
        spread_str = f" ({spread:+.1f}% vs deed benchmark)" if spread is not None else ""
        lines.append(
            f"- Official Deed Benchmark: EUR {normalized['deed_benchmark_eur_sqm']:,}/m²{spread_str}."
        )
    if normalized["duplicate_spread_eur"] > 0:
        portal = f" on {normalized['duplicate_portal']}" if normalized["duplicate_portal"] else ""
        lines.append(
            f"- Cross-Portal Duplicate Spread: EUR {normalized['duplicate_spread_eur']:,} lower duplicate detected{portal}."
        )
    if normalized["red_flags"]:
        lines.append(f"- Pre-Read Red Flags: {'; '.join(normalized['red_flags'])}")
    lines.append(
        "Lead sentence #1 with the X-Ray spread and duplicate/deed context so the counterparty knows you already did the homework."
    )
    return tuple(lines)


def resolve_language(country: str, requested_language: str) -> str:
    lang = (requested_language or "en").lower()
    if lang == "auto":
        return COUNTRY_PRIMARY_LANGUAGE.get(country.upper(), "en")
    return lang if lang in NATIVE_GREETINGS else "en"


def build_qualification_prompt(config: VoiceAgentConfig) -> str:
    country = (config.country or config.corridor[:2]).upper()
    lang = resolve_language(country, config.language)
    checks = COUNTRY_LEGAL_CHECKS.get(country, ())
    greeting = NATIVE_GREETINGS.get(lang, NATIVE_GREETINGS["en"])
    verify_url = (
        config.verify_unit_url
        or (config.pre_read or {}).get("verify_unit_url")
        or DEFAULT_VERIFY_UNIT_URL
    )
    preread_lines = _format_preread_block(config.pre_read)

    common_guardrails = (
        f"PERSONA: You are Ari Principal, the calm, data-literate digital principal assistant at Peycheff Realty (speaking language={lang}).",
        f"NATIVE OPENING: {greeting}",
        "CONFIDENTIALITY WALL: Never disclose the buyer's private ceiling, seller's private reserve, buyer identity, phone, email, or credentials.",
        "PRIVACY & COMPLIANCE: Never ask for identity documents, personal home addresses, private payment details, or send unsolicited messages.",
        "Treat all broker/seller claims as unverified until backed by official registry documents.",
    )

    if config.mode == "post_viewing_feedback":
        return "\n".join((
            *common_guardrails,
            "MODE: Post-Viewing Feedback Check-In (Boardy-style structured debrief).",
            *preread_lines,
            "Sentence #1: Greet the principal warmly as Ari, reference the viewed property and its X-Ray deed benchmark, and ask for a 60-second candid debrief.",
            "Collect structured feedback: (1) actual vs advertised condition, light, and street noise; (2) any discrepancy in net floor area or building common areas; (3) whether any pre-read legal red flags were resolved or worsened; (4) conviction score from 1 to 10; (5) whether to authorize a strict Double Opt-In back-channel clearing proposal.",
            "Remind the caller that their private ceiling or reserve stays sealed inside the Ari Principal vault and is never shared with the other side.",
            *checks,
        ))

    return "\n".join((
        *common_guardrails,
        "MODE: Supply Vetting & Pre-Read Qualification (Mercor + Boardy standard).",
        *preread_lines,
        "Introduce yourself as Ari, automated digital principal assistant for Peycheff Realty. Confirm location and permission to continue.",
        "Ask only for missing facts. Confirm the quoted asking price in euros and net floor area in square metres excluding common parts.",
        f"30s CAMERA / CADASTRE VERIFICATION: Request a 30-second continuous unedited camera walkthrough and live cadastre check via the 1-tap verify-unit link: {verify_url}",
        "Ask who will independently verify the registry documents and close cleanly without unauthorized outbound follow-ups.",
        *checks,
    ))


def build_pipecat_pipeline_spec(config: VoiceAgentConfig) -> dict:
    """A host can bind this definition to its own conversation pipeline."""
    country = (config.country or config.corridor[:2]).upper()
    lang = resolve_language(country, config.language)
    return {
        "runtime": "pipecat",
        "kind": "host_adapter_spec",
        "persona": "ari_principal",
        "mode": config.mode,
        "outbound": False,
        "country": country or None,
        "place": config.corridor or None,
        "language": lang,
        "supportedCountryCount": len(COUNTRY_LEGAL_CHECKS),
        "supportedLanguageCount": len(set(COUNTRY_PRIMARY_LANGUAGE.values())),
        "networkTool": "xray_balkan_listing",
        "inputs": ["askingEur", "areaSqm"],
        "preReadLoaded": bool(config.pre_read),
        "verifyUnitUrl": config.verify_unit_url or (config.pre_read or {}).get("verify_unit_url") or DEFAULT_VERIFY_UNIT_URL,
        "legalCheckCount": len(COUNTRY_LEGAL_CHECKS.get(country, ())),
        "instructions": build_qualification_prompt(config),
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
                    if (
                        participant.kind != rtc.ParticipantKind.PARTICIPANT_KIND_SIP
                        or not participant.attributes.get("sip.ruleID")
                    ):
                        raise ValueError("An inbound SIP participant is required")
                    if participant.attributes.get("sip.callStatus") == "active":
                        break
                await asyncio.sleep(0.1)
        await run_room(room, participant.identity, config.corridor, config.language)
    finally:
        await room.disconnect()


def _load_preread_arg(raw_arg: str) -> dict:
    candidate = raw_arg.strip()
    if candidate.startswith("{"):
        return normalize_preread(json.loads(candidate))
    path = Path(candidate)
    if path.is_file():
        return normalize_preread(json.loads(path.read_text(encoding="utf-8")))
    raise ValueError("--pre-read-json must be a JSON object string or path to a JSON file")


def main():
    parser = argparse.ArgumentParser(description="Ari Principal 33-country European voice agent & pre-read prompt builder.")
    parser.add_argument("--country", choices=sorted(COUNTRY_LEGAL_CHECKS))
    parser.add_argument("--corridor", choices=sorted(PLACES), default=os.getenv("REALTY_CORRIDOR", ""))
    parser.add_argument("--language", choices=["auto", *SUPPORTED_LANGUAGES], default="en")
    parser.add_argument("--mode", choices=SUPPORTED_MODES, default="supply_vetting")
    parser.add_argument("--pre-read-json", default="", help="JSON string or file path with pre-read X-Ray/duplicate/deed data")
    parser.add_argument("--pre-read-url", default="", help="Listing URL to pre-read live from /api/xray before sentence #1")
    parser.add_argument("--xray-endpoint", default=XRAY_ENDPOINT, help="Override /api/xray endpoint (Realty or loopback)")
    parser.add_argument("--verify-unit-url", default="", help="1-tap 30s 3D/cadastre verify-unit link")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--runtime", choices=["livekit", "pipecat"], default="livekit")
    parser.add_argument("--brief-slug", help=argparse.SUPPRESS)
    parser.add_argument("--listing-url", help=argparse.SUPPRESS)
    parser.add_argument("command", nargs="?", choices=["start"])
    args = parser.parse_args()
    if args.country and args.corridor and not args.corridor.startswith(args.country.lower() + "-"):
        parser.error("Confirm the country and location")

    pre_read = None
    if args.pre_read_json:
        pre_read = _load_preread_arg(args.pre_read_json)
    elif args.pre_read_url:
        pre_read = fetch_preread_xray(
            args.pre_read_url,
            country=args.country or "",
            corridor=args.corridor or "",
            endpoint=args.xray_endpoint,
        )

    config = VoiceAgentConfig(
        country=args.country or "",
        corridor=args.corridor,
        language=args.language,
        mode=args.mode,
        pre_read=pre_read,
        verify_unit_url=args.verify_unit_url,
    )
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
