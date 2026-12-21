"""One fixed loopback SIP/RTP session. No public number or SIP trunk."""
import os
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HOST = "127.0.0.1"
DESTINATION = (HOST, 26468)
DIGITS = "159000*80#"


def keypad(rtp, port):
    # RFC 4733, payload 101, 8000 Hz. End packets repeat. The receiver
    # should record each digit once even when the last packet repeats.
    sequence = 1
    for i, char in enumerate(DIGITS):
        code = "0123456789*#".index(char)
        for part in range(7):
            kind = 101 | (0x80 if part == 0 else 0)
            rtp_header = struct.pack("!BBHII", 0x80, kind, sequence, 8000 + i * 1600, 0x99887766)
            event = struct.pack("!BBH", code, 10 | (0x80 if part >= 4 else 0), min(part + 1, 5) * 160)
            rtp.sendto(rtp_header + event, (HOST, port))
            sequence += 1
            time.sleep(0.02)
        time.sleep(0.06)


def exchange(audio):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sip, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as rtp:
        for sock in (sip, rtp):
            sock.settimeout(2)
            sock.bind((HOST, 0))
        remote = f"sip:quote@{HOST}:{DESTINATION[1]}"
        local = f"{HOST}:{sip.getsockname()[1]}"
        to = f"<{remote}>"
        session = os.urandom(8).hex()

        def send(verb, number, sdp=""):
            headers = [
                f"{verb} {remote} SIP/2.0",
                f"Via: SIP/2.0/UDP {local};branch=z9hG4bK{session}{verb}",
                f"From: <sip:fixture@{local}>;tag={session}", f"To: {to}",
                f"Call-ID: {session}@{HOST}", f"CSeq: {number} {verb}",
                "Max-Forwards: 1", f"Contact: <sip:fixture@{local}>",
            ]
            if sdp:
                headers.append("Content-Type: application/sdp")
            sip.sendto(("\r\n".join(headers) + f"\r\nContent-Length: {len(sdp)}\r\n\r\n" + sdp).encode(), DESTINATION)

        def reply():
            packet, address = sip.recvfrom(8192)
            assert address == DESTINATION and packet.startswith(b"SIP/2.0 200")
            assert session.encode() in packet
            return packet.decode()

        send("INVITE", 1, "\r\n".join([
            "v=0", f"o=test 1 1 IN IP4 {HOST}", "s=Private fixture", f"c=IN IP4 {HOST}", "t=0 0",
            f"m=audio {rtp.getsockname()[1]} RTP/AVP 0 101", "a=rtpmap:0 PCMU/8000",
            "a=rtpmap:101 telephone-event/8000", "a=fmtp:101 0-15", "",
        ]))
        answer = reply()
        to = re.search(r"To: ([^\r\n]+)", answer)[1]
        port = int(re.search(r"m=audio (\d+) RTP/AVP 0 101", answer)[1])
        assert 29600 <= port <= 29619 and f"c=IN IP4 {HOST}" in answer
        send("ACK", 1)
        samples = bytearray()
        packets = 0
        while len(samples) < len(audio):
            data, address = rtp.recvfrom(2048)
            assert address == (HOST, port) and data[0] == 128 and data[1] & 127 == 0
            samples.extend(data[12:])
            packets += 1
        assert samples[:len(audio)] == audio and packets > 200
        keypad(rtp, port)
        time.sleep(0.25)
        send("BYE", 2)
        reply()
        return packets


def rehearse(sipp, audio):
    assert 32000 < len(audio) < 59500
    with tempfile.TemporaryDirectory() as test:
        folder = Path(test)
        (folder / "prompt.ulaw").write_bytes(audio)
        agent = (folder / "agent.xml").resolve()
        agent.write_bytes(Path(__file__).with_name("agent.xml").read_bytes())
        args = [str(Path(sipp).resolve()), "-sf", str(agent), "-i", HOST, "-mi", HOST, "-bind_local",
                "-p", str(DESTINATION[1]), "-ci", HOST, "-cp", "26576", "-m", "1",
                "-min_rtp_port", "29600", "-max_rtp_port", "29619", "-trace_logs", "-log_file", "agent.log",
                "-trace_err", "-error_file", "errors.log", "-timeout", "20s", "-timeout_error", "-nostdin"]
        with subprocess.Popen(args, cwd=test, stdout=subprocess.DEVNULL) as service:
            try:
                time.sleep(0.4)
                assert service.poll() is None
                packets = exchange(audio)
                assert service.wait(timeout=3) == 0
            finally:
                if service.poll() is None:
                    service.kill()
        errors = folder / "errors.log"
        if errors.exists() and errors.stat().st_size:
            raise RuntimeError(errors.read_text()[-500:])
        result = (folder / "agent.log").read_text().strip()
        assert result == "Quote " + DIGITS
        print(f"Loopback SIP closed. Verified {packets} PCMU packets, {len(audio)} bytes and {len(DIGITS)} keypad events.")
        return result.split()[1]


if __name__ == "__main__":
    rehearse(sys.argv[1], Path(sys.argv[2]).read_bytes())
