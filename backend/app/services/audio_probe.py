"""How long a recording is, read from the file itself (mobile slice 04).

The phone app records AAC in an MP4 container (.m4a) on iOS and Android; WAV
is accepted too. Both are read here from their headers, with no decoder and no
new dependency, so the server counts transcription minutes from the audio and
not from anything the client claims.

An MP4 file says how long it is in several places: the movie header, the
audio track's header, its table of sample durations, and its sample count
(each AAC frame is 1,024 samples). A file forged to look short in one of them
is still measured by the others, so the longest reading is the one charged. A
fragmented MP4 keeps samples outside those tables and is refused.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass
from typing import BinaryIO, Iterator, Optional, Tuple

# The box that holds an MP4's tables is small (kilobytes for ten minutes); this
# bounds what a forged header can make the server read into memory.
MAX_MOOV_BYTES = 8 * 1024 * 1024
AAC_SAMPLES_PER_FRAME = 1024
MIN_SAMPLE_RATE, MAX_SAMPLE_RATE = 8000, 48000
MAX_CHANNELS = 2


class AudioUnreadable(ValueError):
    """The file is not a recording this server can measure."""


@dataclass(frozen=True)
class AudioInfo:
    format: str  # "m4a" or "wav"
    seconds: float
    sample_rate: int
    channels: int


def probe(fh: BinaryIO) -> AudioInfo:
    """Measure the recording in ``fh`` (a file open for binary reading)."""
    fh.seek(0)
    head = fh.read(12)
    if len(head) == 12 and head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return _probe_wav(fh)
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return _probe_mp4(fh)
    raise AudioUnreadable("not an M4A or WAV recording")


# --- MP4 / M4A ---------------------------------------------------------------

def _file_boxes(fh: BinaryIO) -> Iterator[Tuple[bytes, int, int]]:
    """(type, payload offset, payload size) for each top-level box."""
    fh.seek(0, 2)
    end = fh.tell()
    pos = 0
    while pos + 8 <= end:
        fh.seek(pos)
        size, kind = struct.unpack(">I4s", fh.read(8))
        header = 8
        if size == 1:
            raw = fh.read(8)
            if len(raw) < 8:
                raise AudioUnreadable("truncated box header")
            size = struct.unpack(">Q", raw)[0]
            header = 16
        elif size == 0:
            size = end - pos
        if size < header or pos + size > end:
            raise AudioUnreadable("box runs past the end of the file")
        yield kind, pos + header, size - header
        pos += size


def _boxes(data: bytes, start: int = 0, end: Optional[int] = None) -> Iterator[Tuple[bytes, int, int]]:
    """(type, payload start, payload end) for each box inside ``data[start:end]``."""
    end = len(data) if end is None else end
    pos = start
    while pos + 8 <= end:
        size, kind = struct.unpack_from(">I4s", data, pos)
        header = 8
        if size == 1:
            if pos + 16 > end:
                raise AudioUnreadable("truncated box header")
            size = struct.unpack_from(">Q", data, pos + 8)[0]
            header = 16
        elif size == 0:
            size = end - pos
        if size < header or pos + size > end:
            raise AudioUnreadable("box runs past its parent")
        yield kind, pos + header, pos + size
        pos += size


def _child(data: bytes, start: int, end: int, kind: bytes) -> Optional[Tuple[int, int]]:
    for k, s, e in _boxes(data, start, end):
        if k == kind:
            return s, e
    return None


def _need(data: bytes, start: int, end: int, length: int) -> None:
    if start + length > end or end > len(data):
        raise AudioUnreadable("box too short")


def _header_duration(data: bytes, start: int, end: int) -> Tuple[int, int]:
    """(timescale, duration) from an mvhd or mdhd box payload."""
    _need(data, start, end, 4)
    version = data[start]
    if version == 1:
        _need(data, start, end, 32)
        timescale, duration = struct.unpack_from(">IQ", data, start + 20)
    else:
        _need(data, start, end, 20)
        timescale, duration = struct.unpack_from(">II", data, start + 12)
    return timescale, duration


def _probe_mp4(fh: BinaryIO) -> AudioInfo:
    moov = None
    for kind, offset, size in _file_boxes(fh):
        if kind in (b"moof", b"mvex"):
            raise AudioUnreadable("fragmented MP4 is not accepted")
        if kind == b"moov":
            if size > MAX_MOOV_BYTES:
                raise AudioUnreadable("MP4 tables too large")
            fh.seek(offset)
            moov = fh.read(size)
    if moov is None:
        raise AudioUnreadable("MP4 without a movie header")
    if _child(moov, 0, len(moov), b"mvex"):
        raise AudioUnreadable("fragmented MP4 is not accepted")

    readings = []
    mvhd = _child(moov, 0, len(moov), b"mvhd")
    if mvhd:
        timescale, duration = _header_duration(moov, *mvhd)
        if timescale:
            readings.append(duration / timescale)

    sound = None
    for kind, start, end in _boxes(moov):
        if kind != b"trak":
            continue
        mdia = _child(moov, start, end, b"mdia")
        hdlr = mdia and _child(moov, *mdia, b"hdlr")
        if hdlr:
            _need(moov, hdlr[0], hdlr[1], 12)
            if moov[hdlr[0] + 8:hdlr[0] + 12] == b"soun":
                if sound is not None:
                    raise AudioUnreadable("more than one audio track")
                sound = mdia
    if sound is None:
        raise AudioUnreadable("MP4 without an audio track")

    mdhd = _child(moov, *sound, b"mdhd")
    minf = _child(moov, *sound, b"minf")
    stbl = minf and _child(moov, *minf, b"stbl")
    if not (mdhd and stbl):
        raise AudioUnreadable("audio track without its tables")
    timescale, duration = _header_duration(moov, *mdhd)
    if not timescale:
        raise AudioUnreadable("audio track without a timescale")
    readings.append(duration / timescale)

    stts = _child(moov, *stbl, b"stts")
    stsz = _child(moov, *stbl, b"stsz")
    stsd = _child(moov, *stbl, b"stsd")
    if not (stts and stsz and stsd):
        raise AudioUnreadable("audio track without its sample tables")

    _need(moov, stts[0], stts[1], 8)
    entries = struct.unpack_from(">I", moov, stts[0] + 4)[0]
    _need(moov, stts[0], stts[1], 8 + 8 * entries)
    ticks = timed = 0
    for i in range(entries):
        count, delta = struct.unpack_from(">II", moov, stts[0] + 8 + 8 * i)
        ticks += count * delta
        timed += count
    readings.append(ticks / timescale)

    _need(moov, stsz[0], stsz[1], 12)
    samples = struct.unpack_from(">I", moov, stsz[0] + 8)[0]
    if samples == 0 or timed != samples:
        raise AudioUnreadable("audio sample tables disagree")

    # stsd: version/flags, entry count, then the first sample entry's box.
    _need(moov, stsd[0], stsd[1], 8)
    entry = next(_boxes(moov, stsd[0] + 8, stsd[1]), None)
    if entry is None or entry[0] != b"mp4a":
        raise AudioUnreadable("audio is not AAC")
    # SampleEntry (8) + AudioSampleEntry: reserved 8, channels 2, size 2,
    # pre_defined 2, reserved 2, sample rate 16.16.
    _need(moov, entry[1], entry[2], 28)
    channels = struct.unpack_from(">H", moov, entry[1] + 16)[0]
    sample_rate = struct.unpack_from(">I", moov, entry[1] + 24)[0] >> 16
    _check_shape(sample_rate, channels)
    readings.append(samples * AAC_SAMPLES_PER_FRAME / sample_rate)

    return AudioInfo("m4a", max(readings), sample_rate, channels)


# --- WAV ---------------------------------------------------------------------

def _probe_wav(fh: BinaryIO) -> AudioInfo:
    fh.seek(0, 2)
    end = fh.tell()
    pos = 12
    fmt = None
    while pos + 8 <= end:
        fh.seek(pos)
        kind, size = struct.unpack("<4sI", fh.read(8))
        body = pos + 8
        if kind == b"fmt ":
            raw = fh.read(min(size, 40))
            if len(raw) < 16:
                raise AudioUnreadable("WAV format chunk too short")
            fmt = struct.unpack_from("<HHIIHH", raw)
        elif kind == b"data":
            if fmt is None:
                raise AudioUnreadable("WAV data before its format")
            audio_format, channels, sample_rate, byte_rate, block_align, bits = fmt
            if audio_format not in (1, 0xFFFE) or bits not in (8, 16, 24, 32):
                raise AudioUnreadable("WAV is not PCM")
            _check_shape(sample_rate, channels)
            if block_align != channels * bits // 8 or byte_rate != sample_rate * block_align:
                raise AudioUnreadable("WAV format fields disagree")
            data_bytes = min(size, end - body)
            return AudioInfo("wav", data_bytes / byte_rate, sample_rate, channels)
        pos = body + size + (size & 1)
    raise AudioUnreadable("WAV without audio data")


def _check_shape(sample_rate: int, channels: int) -> None:
    if not MIN_SAMPLE_RATE <= sample_rate <= MAX_SAMPLE_RATE:
        raise AudioUnreadable("unsupported sample rate")
    if not 1 <= channels <= MAX_CHANNELS:
        raise AudioUnreadable("unsupported channel count")
