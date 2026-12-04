# importfolder.stage() on real files: Import a Folder keeps each file's own format (FLAC stays FLAC)
# unless the user asks to convert; a replaced song's YouTube link is carried into any format.
import subprocess

import pytest
from mediafile import MediaFile

import core
from library_management import importfolder
from conftest import PIPELINE

FFMPEG = PIPELINE / "bin" / "ffmpeg.exe"
pytestmark = pytest.mark.skipif(not FFMPEG.exists(), reason="needs the bundled ffmpeg")
LINK = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


def _song(folder, name):
    path = folder / name
    subprocess.run([str(FFMPEG), "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1",
                    "-metadata", "title=Moonsmoke", "-metadata", "artist=Caamp", str(path)], check=True, capture_output=True)
    return path


def _plan(path):
    return {"songs": [{"path": str(path), "artist": "Caamp", "title": "Moonsmoke", "album": "", "bitrate": 900,
                       "length": 1, "convert": path.suffix != ".mp3", "kind": "new"}], "covers": []}


@pytest.fixture
def aac_setting(monkeypatch):
    monkeypatch.setattr(core, "load_settings", lambda: {"format": "m4a"})


def test_flac_keeps_its_format_by_default(tmp_path, aac_setting):
    raw = tmp_path / "raw"
    result = importfolder.stage(_plan(_song(tmp_path, "a.flac")), False, False, raw, print)
    assert [p.name for p in raw.iterdir()] == ["Caamp - Moonsmoke.flac"]
    assert result["converted"] == 0 and result["copied"] == 1


def test_flac_converted_when_asked(tmp_path, aac_setting):
    raw = tmp_path / "raw"
    result = importfolder.stage(_plan(_song(tmp_path, "a.flac")), False, False, raw, print, convert=True)
    assert [p.name for p in raw.iterdir()] == ["Caamp - Moonsmoke.m4a"]
    assert result["converted"] == 1


def test_mp3_never_converted(tmp_path, aac_setting):
    raw = tmp_path / "raw"
    importfolder.stage(_plan(_song(tmp_path, "a.mp3")), False, False, raw, print, convert=True)
    assert [p.name for p in raw.iterdir()] == ["Caamp - Moonsmoke.mp3"]


@pytest.mark.parametrize("name", ["a.flac", "a.ogg", "a.m4a", "a.mp3"])
def test_link_carried_into_any_format(tmp_path, name):
    p = _song(tmp_path, name)
    importfolder._carry_link(p, LINK)
    assert MediaFile(str(p)).comments == LINK


def test_raw_songs_lists_native_formats(tmp_path, monkeypatch):
    monkeypatch.setattr(core, "RAW", tmp_path)
    for n in ("a.flac", "b.m4a", "c.wav", "cover.jpg", "d.part"):
        (tmp_path / n).write_bytes(b"")
    assert sorted(p.name for p in core.raw_songs()) == ["a.flac", "b.m4a", "c.wav"]
