"""Read back one estimate to one participant in an existing private room."""
from __future__ import annotations

import asyncio
import platform
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Callable

from quote import ENDPOINT, PLACES, keypad, read_price

RATE = 24000
BLOCK = RATE // 100
PROMPT = {
    "en": "This is an automated estimate. Enter asking euros, star, floor area, then hash.",
    "ru": "Это голосовой помощник. Введите цену в евро, звёздочку, площадь в метрах и решётку.",
}


def speech(text: str, language: str) -> bytes:
    """Host-local synthesis. Never download a voice or call a model service."""
    with tempfile.TemporaryDirectory() as work:
        directory = Path(work)
        if shutil.which("espeak-ng"):
            source = directory / "speech.wav"
            command = ["espeak-ng", "-v", language, "-w", str(source), text]
        elif platform.system() == "Darwin" and shutil.which("say"):
            source = directory / "speech.aiff"
            command = ["say", "-v", "Milena" if language == "ru" else "Samantha", "-o", str(source), text]
        else:
            raise RuntimeError("The voice host needs a local speech engine")
        subprocess.run(command, check=True, capture_output=True, timeout=15)
        return subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(source), "-ar", str(RATE),
                                        "-ac", "1", "-f", "s16le", "-"], timeout=15)


def response(report: dict, language: str) -> str:
    rate, total = report["askingPerSqm"], report["estimatedTotalEur"]
    if language == "ru":
        return (f"Продавец просит {rate} евро за квадратный метр. "
                f"С расходами получится примерно {total} евро. Документы нужно проверить отдельно.")
    return (f"The ask is {rate} euros per square metre. With fees, allow about {total} euros. "
            "Please check title separately.")


async def run_room(room, identity: str, place: str, language: str = "en",
                   endpoint: str = ENDPOINT, synthesize: Callable = speech) -> dict:
    """Consume one price query. No arbitrary tools, speech recognition or dialing."""
    from livekit import rtc

    if place not in PLACES or language not in PROMPT or not identity:
        raise ValueError("Confirm the location, language and inbound participant")
    if set(room.remote_participants) != {identity}:
        raise ValueError("Expected one private inbound session")

    source = rtc.AudioSource(RATE, 1)
    track = rtc.LocalAudioTrack.create_audio_track("estimate", source)
    options = rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
    digits = asyncio.Queue(maxsize=16)
    interrupted = asyncio.Event()
    ready = False

    def stop(_):
        interrupted.set()
        source.clear_queue()
        if digits.empty():
            digits.put_nowait(None)

    def tone(event):
        if not ready or getattr(event.participant, "identity", None) != identity:
            return
        if digits.full():
            interrupted.set()
            return
        digits.put_nowait(event.digit)

    async def speak(text):
        audio = await asyncio.to_thread(synthesize, text, language)
        for start in range(0, len(audio), 2 * BLOCK):
            if interrupted.is_set() or set(room.remote_participants) != {identity}:
                source.clear_queue()
                raise RuntimeError("Room changed")
            frame = audio[start:start + 2 * BLOCK].ljust(2 * BLOCK, b"\x00")
            await source.capture_frame(rtc.AudioFrame(data=frame, sample_rate=RATE,
                                                      num_channels=1, samples_per_channel=BLOCK))
        await source.wait_for_playout()
        if interrupted.is_set():
            raise RuntimeError("Room changed")

    for name in ("participant_connected", "participant_disconnected"):
        room.on(name, stop)
    room.on("sip_dtmf_received", tone)
    publication = None
    try:
        room.local_participant.set_track_subscription_permissions(
            allow_all_participants=False,
            participant_permissions=[rtc.ParticipantTrackPermission(participant_identity=identity, allow_all=True)],
        )
        publication = await room.local_participant.publish_track(track, options)
        await asyncio.sleep(0.35)
        await speak(PROMPT[language])
        ready = True
        entry = ""
        async with asyncio.timeout(45):
            while not interrupted.is_set():
                digit = await digits.get()
                if digit is None or interrupted.is_set():
                    raise RuntimeError("Room changed")
                if len(entry) >= 13 or digit not in "0123456789*#" or len(digit) != 1:
                    raise ValueError("Unexpected keypad input")
                entry += digit
                if digit == "#":
                    break
        ready = False
        if interrupted.is_set():
            raise RuntimeError("Room changed")
        facts = keypad(place, entry)
        report = await asyncio.to_thread(read_price, facts, endpoint)
        await speak(response(report, language))
        return report
    finally:
        room.off("sip_dtmf_received", tone)
        for name in ("participant_connected", "participant_disconnected"):
            room.off(name, stop)
        try:
            if publication and room.isconnected():
                await room.local_participant.unpublish_track(publication.sid)
        finally:
            await source.aclose()
