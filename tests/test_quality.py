# appdata.quality(): how good a song's file is, from what beets reads (format, bitrate in bit/s,
# sample rate, bit depth), as a tier the window sorts and filters by and a short label it shows.
import pytest

from app_backend.appdata import quality


@pytest.mark.parametrize("fmt, bps, sr, bd, tier, label", [
    ("FLAC", 900_000, 44100, 16, "lossless", "FLAC 16-bit/44.1 kHz"),
    ("FLAC", 3_000_000, 96000, 24, "hires", "FLAC 24-bit/96 kHz"),
    ("ALAC", 1_000_000, 48000, 24, "hires", "ALAC 24-bit/48 kHz"),    # 24-bit alone is hi-res
    ("WAVE", 1_411_000, 44100, 16, "lossless", "WAV 16-bit/44.1 kHz"),
    ("AAC", 256_000, 44100, 16, "high", "AAC 256 kbps"),             # bit depth means nothing for lossy files
    ("MP3", 320_000, 44100, 0, "high", "MP3 320 kbps"),
    ("MP3", 192_000, 44100, 0, "standard", "MP3 192 kbps"),
    ("AAC", 127_000, 44100, 16, "standard", "AAC 127 kbps"),          # YouTube's 128k stream reads as 127
    ("MP3", 96_000, 44100, 0, "low", "MP3 96 kbps"),
    ("Opus", 160_000, 48000, 0, "high", "Opus 160 kbps"),           # Opus/Vorbis do more with fewer bits
    ("OGG", 112_000, 44100, 0, "standard", "Ogg Vorbis 112 kbps"),
    ("Windows Media", 64_000, 44100, 16, "low", "WMA 64 kbps"),
])
def test_tiers_and_labels(fmt, bps, sr, bd, tier, label):
    assert quality(fmt, bps, sr, bd) == (tier, label)


def test_unknown_bitrate_or_format():
    assert quality("AAC", 0, 44100, 16) == ("unknown", "AAC")
    assert quality("", 0, 0, 0) == ("unknown", "")
    assert quality(None, None, None, None) == ("unknown", "")


def test_lossless_without_bit_depth():
    assert quality("APE", 800_000, 44100, 0) == ("lossless", "APE 44.1 kHz")
