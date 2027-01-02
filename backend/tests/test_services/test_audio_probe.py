"""A recording's length is read from the file itself (mobile slice 04), so the
minutes charged are the audio's, and a file forged to look short is not."""

import io

import pytest

from app.services.audio_probe import AudioUnreadable, probe
from tests.audio_files import REAL_M4A, box, mp4, wav


def _probe(data: bytes):
    return probe(io.BytesIO(data))


def test_a_real_aac_recording_is_measured():
    info = _probe(REAL_M4A)
    assert info.format == "m4a"
    assert info.sample_rate == 16000 and info.channels == 1
    assert 1.9 < info.seconds < 2.2


def test_a_built_mp4_reads_as_long_as_it_says():
    assert _probe(mp4(seconds=65)).seconds == pytest.approx(65, abs=0.1)
    assert _probe(mp4(seconds=660)).seconds == pytest.approx(660, abs=0.1)


@pytest.mark.parametrize("field", ["mvhd_seconds", "mdhd_seconds", "stts_seconds"])
def test_one_field_forged_short_does_not_shorten_the_recording(field):
    info = _probe(mp4(seconds=600, **{field: 5}))
    assert info.seconds == pytest.approx(600, abs=0.1)


def test_headers_all_forged_short_are_still_measured_by_the_sample_count():
    forged = mp4(seconds=600, mvhd_seconds=5, mdhd_seconds=5, stts_seconds=5)
    assert _probe(forged).seconds == pytest.approx(600, abs=0.1)


def test_wav_is_measured_from_its_data():
    info = _probe(wav(seconds=3))
    assert info.format == "wav"
    assert info.seconds == pytest.approx(3)


def test_a_wav_claiming_more_data_than_it_holds_is_measured_by_what_it_holds():
    data = bytearray(wav(seconds=3))
    at = data.index(b"data") + 4
    data[at:at + 4] = (0xFFFFFFFF).to_bytes(4, "little")
    assert _probe(bytes(data)).seconds == pytest.approx(3)


@pytest.mark.parametrize("data, why", [
    (b"", "empty"),
    (b"not audio at all" * 10, "unknown format"),
    (b"ID3\x04\x00" + b"\0" * 100, "mp3 is not accepted"),
    (mp4(extra_top=box(b"moof")), "fragmented"),
    (mp4(handler=b"vide"), "no audio track"),
    (mp4(audio_tracks=2), "two audio tracks"),
    (mp4(codec=b"alac"), "not AAC"),
    (mp4(rate=4000), "sample rate out of range"),
    (mp4(channels=6), "too many channels"),
    (REAL_M4A[:200], "truncated"),
    (box(b"ftyp", b"M4A ") + box(b"mdat", b"\0" * 10), "no movie header"),
])
def test_what_cannot_be_measured_is_refused(data, why):
    with pytest.raises(AudioUnreadable):
        _probe(data)


def test_sample_tables_that_disagree_are_refused():
    data = bytearray(mp4(seconds=10))
    at = data.index(b"stsz") + 12  # its sample count
    data[at:at + 4] = (1).to_bytes(4, "big")
    with pytest.raises(AudioUnreadable):
        _probe(bytes(data))


def test_a_box_claiming_to_run_past_the_file_is_refused():
    data = bytearray(REAL_M4A)
    moov = data.index(b"moov") - 4
    data[moov:moov + 4] = (len(data) * 2).to_bytes(4, "big")
    with pytest.raises(AudioUnreadable):
        _probe(bytes(data))
