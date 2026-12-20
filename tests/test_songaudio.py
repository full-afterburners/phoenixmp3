"""songaudio: the built-in player's song addresses (a library id and the run's key, never a path), range requests
(what makes starting and seeking instant) and the lookup of what the player needs."""
import json
import sqlite3
import subprocess

import pytest

from app_backend import appdata, songaudio


# ---------- addresses ----------

def test_song_address():
    assert songaudio.parse("/song/abc/12", key="abc") == songaudio.Request(12, False, 0.0)


def test_info_address():
    assert songaudio.parse("/song/abc/12/info", key="abc") == songaudio.Request(12, True, 0.0)


def test_converted_song_starts_where_asked():
    assert songaudio.parse("/song/abc/12?t=61.5", key="abc").start == 61.5


@pytest.mark.parametrize("path", [
    "/song/wrong/12",            # another key: another web page guessing
    "/song/abc/-1", "/song/abc/x", "/song/abc/12/../../library.db", "/song/abc/C:/music/a.mp3",
    "/song/abc/12?t=abc", "/song/abc/12?t=999999",
    "/song/abc/12/info/more",
])
def test_bad_addresses_are_refused(path):
    assert songaudio.parse(path, key="abc") is None


def test_every_start_has_its_own_key():
    assert len(songaudio.KEY) >= 20


# ---------- ranges ----------

@pytest.mark.parametrize("header, want", [
    (None, None), ("", None),
    ("bytes=0-", (0, 999)),
    ("bytes=100-199", (100, 199)),
    ("bytes=900-5000", (900, 999)),     # past the end: up to the end
    ("bytes=-100", (900, 999)),         # the last 100 bytes (where an .m4a may keep its index)
    ("bytes=-5000", (0, 999)),
    ("bytes=0-1,5-6", None),            # several ranges: the whole file is a fine answer
    ("items=0-5", None),
])
def test_byte_range(header, want):
    assert songaudio.byte_range(header, 1000) == want


def test_open_ended_range_is_sent_in_parts():
    size = songaudio.MAX_PART * 3
    assert songaudio.byte_range("bytes=0-", size) == (0, songaudio.MAX_PART - 1)
    assert songaudio.byte_range(f"bytes={size - 10}-", size) == (size - 10, size - 1)
    assert songaudio.byte_range(f"bytes=0-{size - 1}", size) == (0, size - 1)   # a range asked for in full is sent in full


@pytest.mark.parametrize("header", ["bytes=1000-", "bytes=500-100", "bytes=-0"])
def test_ranges_outside_the_file(header):
    with pytest.raises(ValueError):
        songaudio.byte_range(header, 1000)


# ---------- what the window plays itself ----------

@pytest.mark.parametrize("fmt, name, converted", [
    ("AAC", "a.m4a", False), ("MP3", "a.mp3", False), ("FLAC", "a.flac", False), ("Opus", "a.opus", False),
    ("OGG", "a.ogg", False), ("WAVE", "a.wav", False),
    ("ALAC", "a.m4a", True),            # same .m4a, but WebView2 can't play Apple Lossless
    ("AIFF", "a.aiff", True), ("Windows Media", "a.wma", True), ("WavPack", "a.wv", True), ("APE", "a.ape", True),
])
def test_converted_formats(tmp_path, fmt, name, converted):
    assert songaudio.Song(tmp_path / name, fmt, 1.0, None, None, None).converted is converted


# ---------- the lookup ----------

@pytest.fixture
def library(tmp_path, monkeypatch):
    db = tmp_path / "library.db"
    con = sqlite3.connect(db)
    con.execute("create table items (id integer primary key, path blob, format text, length real, "
                "rg_track_gain real, rg_track_peak real)")
    con.execute("create table item_attributes (id integer primary key, entity_id integer, key text, value text)")
    con.execute("insert into items values (1, ?, 'AAC', 201.5, -8.4, 1.07)", (b"Artist/Album/01 Song.m4a",))
    con.execute("insert into items values (2, ?, 'MP3', 180, null, null)", (str(tmp_path / "elsewhere" / "b.mp3").encode(),))
    con.execute("insert into item_attributes (entity_id, key, value) values (1, 'sound_lively', '0.456')")
    con.commit()
    con.close()
    monkeypatch.setattr(appdata, "LIBRARY_DB", db)
    monkeypatch.setattr(appdata, "has_library", lambda: True)
    monkeypatch.setattr(appdata, "load_settings", lambda: {})
    monkeypatch.setattr(appdata, "output_dir", lambda s: tmp_path / "music")
    return tmp_path


def test_lookup(library):
    song = songaudio.lookup(1)
    assert song.path == library / "music" / "Artist" / "Album" / "01 Song.m4a"
    assert (song.fmt, song.length, song.gain, song.peak, song.lively) == ("AAC", 201.5, -8.4, 1.07, 0.456)
    assert json.loads(songaudio.info(song)) == {"len": 201.5, "gain": -8.4, "peak": 1.07, "lively": 0.456, "conv": False}


def test_lookup_full_path_and_no_loudness(library):
    song = songaudio.lookup(2)
    assert song.path == library / "elsewhere" / "b.mp3"
    assert (song.gain, song.peak, song.lively) == (None, None, None)


def test_lookup_unknown_song(library):
    assert songaudio.lookup(99) is None


# ---------- formats the window can't play: converted as they play ----------

FFMPEG = appdata.FFMPEG


@pytest.mark.skipif(not FFMPEG.exists(), reason="needs the bundled ffmpeg")
@pytest.mark.parametrize("start", [0.0, 1.5])
def test_apple_lossless_streams_as_flac(tmp_path, start):
    path = tmp_path / "a.m4a"
    subprocess.run([str(FFMPEG), "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "alac",
                    str(path)], check=True, capture_output=True)
    song = songaudio.Song(path, "ALAC", 3.0, None, None, None)
    assert song.converted
    proc = songaudio.convert(song, start)
    try:
        data = proc.stdout.read()
    finally:
        proc.wait()
    assert proc.returncode == 0 and data[:4] == b"fLaC"
    assert len(data) > 1000
