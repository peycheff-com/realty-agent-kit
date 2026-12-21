"""Exercise the audio path on a private, temporary loopback SFU. No trunk or dialer."""
import asyncio
import contextlib
import json
import math
import os
import secrets
import socket
import statistics
import sys
import tempfile
from array import array
from pathlib import Path

from livekit import api, rtc

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from live_room import PROMPT, RATE, response, run_room, speech  # noqa: E402

HOST = "127.0.0.1"


def free_port(kind=socket.SOCK_STREAM):
    with socket.socket(type=kind) as sock:
        sock.bind((HOST, 0))
        return sock.getsockname()[1]


def envelope(data):
    # Compare speech over the Opus path on a time scale of 20 ms.
    audio = array("h", data)
    n = RATE // 50
    return [math.sqrt(sum(v * v for v in audio[i:i+n]) / n) for i in range(0, len(audio) - n, n)]


def audible(expected, rx):
    original, heard = envelope(expected), envelope(rx)
    assert len(heard) > len(original) * 0.87 and max(heard) > 400, "Too little audio received"
    offsets = range(-28, max(28, len(heard) - len(original) + 22))
    def score(i):
        start = max(0, -i)
        n = min(len(original) - start, len(heard) - start - i)
        return statistics.correlation(original[start:start+n], heard[start+i:start+i+n])
    fidelity = max(score(i) for i in offsets)
    assert fidelity > 0.80, f"Low envelope correlation ({fidelity:.2f})"
    return round(fidelity, 3)


@contextlib.asynccontextmanager
async def local_server(binary):
    key = secrets.token_urlsafe(34)
    port, tcp, udp = free_port(), free_port(), free_port(socket.SOCK_DGRAM)
    while tcp == port:
        tcp = free_port()
    with tempfile.TemporaryDirectory() as work:
        config = Path(work) / "local.yaml"
        config.touch(0o600)
        # JSON is a subset of YAML. Never persist or print a room grant.
        config.write_text(json.dumps({
            "port": port, "bind_addresses": [HOST],
            "rtc": {"node_ip": HOST, "tcp_port": tcp, "udp_port": udp, "enable_loopback_candidate": True,
                    "use_external_ip": False, "ips": {"includes": ["127.0.0.1/32"]}},
            "keys": {"local": key}, "logging": {"level": "warn"},
        }))
        process = await asyncio.create_subprocess_exec(
            str(Path(binary).resolve()), "--config", str(config), cwd=work,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
            env={"PATH": os.environ["PATH"], "HOME": work},
        )
        try:
            async with asyncio.timeout(7):
                while True:
                    if process.returncode is not None:
                        cause = (await process.stderr.read()).decode().replace(key, "private")
                        raise RuntimeError(cause[:500])
                    try:
                        _, writer = await asyncio.open_connection(HOST, port)
                        writer.close()
                        await writer.wait_closed()
                        break
                    except OSError:
                        await asyncio.sleep(.08)
            yield f"ws://{HOST}:{port}", key
        finally:
            if process.returncode is None:
                process.terminate()
                try:
                    await asyncio.wait_for(process.wait(), 4)
                except asyncio.TimeoutError:
                    process.kill()
                    await process.wait()


async def run(server, key, endpoint, language, interrupt=False):
    loop = asyncio.get_running_loop()
    room_name = secrets.token_hex(7)
    prompts, calls = asyncio.Queue(), []
    rx, reads = bytearray(), []
    caller, bot, extra = rtc.Room(), rtc.Room(), rtc.Room()
    outsider = asyncio.Event()
    extra.on("track_subscribed", lambda *_: outsider.set())

    async def join(room, identity):
        grant = (api.AccessToken("local", key).with_identity(identity)
                 .with_grants(api.VideoGrants(room_join=True, room=room_name)).to_jwt())
        await room.connect(server, grant, options=rtc.RoomOptions(auto_subscribe=identity != "assistant"))

    async def receive(track):
        stream = rtc.AudioStream(track, sample_rate=RATE)
        try:
            async for event in stream:
                rx.extend(bytes(event.frame.data))
        finally:
            await stream.aclose()

    @caller.on("track_subscribed")
    def subscribed(track, *_):
        reads.append(asyncio.create_task(receive(track)))

    def synthesize(text, lang):
        assert language == lang
        audio = speech(text, lang)
        calls.append(text)
        loop.call_soon_threadsafe(prompts.put_nowait, audio)
        return audio

    async def progress(task):
        pending = asyncio.create_task(prompts.get())
        try:
            done, _ = await asyncio.wait([pending, task], return_when=asyncio.FIRST_COMPLETED, timeout=15)
            if task in done:
                await task
            assert pending in done, "No speech synthesized"
            return pending.result()
        finally:
            if not pending.done():
                pending.cancel()

    task = None
    try:
        await join(caller, "buyer")
        await join(bot, "assistant")
        task = asyncio.create_task(run_room(bot, "buyer", "gr-athens", language, endpoint, synthesize))
        intro = await progress(task)
        await asyncio.sleep(len(intro) / (RATE * 2) + .7)
        if task.done():
            await task
        assert calls == [PROMPT[language]]
        start_quality = audible(intro, rx)
        if interrupt:
            seen = []
            bot.on("participant_connected", lambda _: seen.append(loop.time()))
            start = loop.time()
            await join(extra, "visitor")
            try:
                await asyncio.wait_for(task, 9)
                raise AssertionError("Session stayed open after audience changed")
            except RuntimeError as err:
                assert str(err) == "Room changed"
            assert not outsider.is_set() and len(calls) == 1
            assert seen and loop.time() - seen[0] < 1, "The session did not stop on the membership event"
            return {"private": True, "stoppedOnJoin": True, "noticeMs": round((seen[0] - start) * 1000),
                    "stopMs": round((loop.time() - seen[0]) * 1000)}
        rx.clear()
        for digit in "159000*80#":
            await caller.local_participant.publish_dtmf(code="0123456789*#".index(digit), digit=digit)
            await asyncio.sleep(.075)
        answer = await progress(task)
        result = await asyncio.wait_for(task, 28)
        await asyncio.sleep(.24)
        assert result["estimatedTotalEur"] == 167619
        assert calls == [PROMPT[language], response(result, language)]
        return {"language": language, "total": result["estimatedTotalEur"],
                "promptCorrelation": start_quality, "answerCorrelation": audible(answer, rx)}
    finally:
        if task:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        for room in [extra, bot, caller]:
            if room.isconnected():
                await room.disconnect()
        for reader in reads:
            reader.cancel()
        await asyncio.gather(*reads, return_exceptions=True)


async def main():
    async with local_server(sys.argv[1]) as (server, key):
        results = await asyncio.gather(
            *(run(server, key, sys.argv[2], lang, flag) for lang, flag in [
                ("en", False), ("ru", False), ("en", True)]), return_exceptions=True)
        for check in results:
            if isinstance(check, BaseException):
                raise check
            print(json.dumps(check))


if __name__ == "__main__":
    asyncio.run(main())
