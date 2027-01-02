"""Recordings for the voice-answer tests (mobile slice 04).

``REAL_M4A`` is two seconds of tone from a real AAC encoder in an MP4
container, the shape the phone app records. ``mp4`` builds the same structure
by hand, so a test can say exactly what each of the file's length fields
claims; ``wav`` writes PCM with the standard library.
"""

import io
import struct
import wave
from pathlib import Path

REAL_M4A = (Path(__file__).parent / "fixtures" / "audio" / "tone-2s.m4a").read_bytes()


def box(kind: bytes, payload: bytes = b"") -> bytes:
    return struct.pack(">I4s", 8 + len(payload), kind) + payload


def _full(version: int, payload: bytes) -> bytes:
    return bytes([version, 0, 0, 0]) + payload


def mp4(
    *,
    seconds: float = 2.0,
    rate: int = 16000,
    channels: int = 1,
    mvhd_seconds: float = None,
    mdhd_seconds: float = None,
    stts_seconds: float = None,
    samples: int = None,
    codec: bytes = b"mp4a",
    handler: bytes = b"soun",
    extra_top: bytes = b"",
    audio_tracks: int = 1,
) -> bytes:
    """An MP4 whose length fields each claim ``seconds`` unless told otherwise."""
    frames = samples if samples is not None else int(seconds * rate / 1024)

    def ticks(s):
        return int((seconds if s is None else s) * rate)

    mvhd = box(b"mvhd", _full(0, struct.pack(">IIII", 0, 0, rate, ticks(mvhd_seconds)) + b"\0" * 80))
    mdhd = box(b"mdhd", _full(0, struct.pack(">IIII", 0, 0, rate, ticks(mdhd_seconds)) + b"\0" * 4))
    hdlr = box(b"hdlr", _full(0, b"\0" * 4 + handler + b"\0" * 12 + b"\0"))
    # One stts entry: every frame lasts the same number of ticks.
    delta = round(ticks(stts_seconds) / frames) if frames else 0
    stts = box(b"stts", _full(0, struct.pack(">III", 1, frames, delta)))
    stsz = box(b"stsz", _full(0, struct.pack(">II", 0, frames)))
    entry = box(codec, b"\0" * 6 + struct.pack(">H", 1) + b"\0" * 8
                + struct.pack(">HHHHI", channels, 16, 0, 0, rate << 16))
    stsd = box(b"stsd", _full(0, struct.pack(">I", 1) + entry))
    stbl = box(b"stbl", stsd + stts + stsz)
    trak = box(b"trak", box(b"mdia", mdhd + hdlr + box(b"minf", stbl)))
    moov = box(b"moov", mvhd + trak * audio_tracks)
    return box(b"ftyp", b"M4A \0\0\0\0M4A isom") + extra_top + moov + box(b"mdat", b"\0" * 64)


def wav(seconds: float = 2.0, rate: int = 16000, channels: int = 1) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\0\0" * channels * int(seconds * rate))
    return out.getvalue()
