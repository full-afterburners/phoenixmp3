# cleantitles.process() on real files: a 1-second MP3 / M4A made by the bundled ffmpeg in a temp folder.
import subprocess
import sys

import mutagen
import pytest

from song_matching import cleantitles
from conftest import PIPELINE

FFMPEG = PIPELINE / "bin" / "ffmpeg.exe"
pytestmark = pytest.mark.skipif(not FFMPEG.exists(), reason="needs the bundled ffmpeg")


def _song(folder, name, **tags):
    path = folder / name
    meta = [x for k, v in tags.items() for x in ("-metadata", f"{k}={v}")]
    codec = ["-c:a", "libmp3lame", "-id3v2_version", "3"] if name.endswith(".mp3") else ["-c:a", "aac"]
    subprocess.run([str(FFMPEG), "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1",
                    *meta, *codec, str(path)], check=True, capture_output=True)
    return path


def _tags(path):
    f = mutagen.File(path, easy=True)
    return {k: f.get(k, [""])[0] for k in ("title", "artist", "date")}


def test_cleans_title_artist_and_date(tmp_path):
    p = _song(tmp_path, "a.mp3", title="Caamp - Moonsmoke (Official Audio)", artist="Caamp - Topic", date="20190726")
    result = cleantitles.process(p)
    assert result.startswith("cleaned ")
    assert _tags(p) == {"title": "Moonsmoke", "artist": "Caamp", "date": "2019"}
    assert mutagen.File(p).tags.version[:2] == (2, 3)   # still ID3v2.3 for older players


def test_m4a_and_featured_artist(tmp_path):
    p = _song(tmp_path, "b.m4a", title="Spotless (feat. The Lumineers)", artist="Zach Bryan, The Lumineers")
    cleantitles.process(p)
    assert _tags(p)["artist"] == "Zach Bryan"
    assert _tags(p)["title"] == "Spotless (feat. The Lumineers)"


def test_clean_file_is_left_alone(tmp_path):
    p = _song(tmp_path, "c.mp3", title="Moonsmoke (Live)", artist="Caamp", date="2019")
    before = p.stat().st_mtime_ns
    assert cleantitles.process(p) == "ok"
    assert p.stat().st_mtime_ns == before


def test_no_title(tmp_path):
    assert cleantitles.process(_song(tmp_path, "d.mp3", artist="Caamp")) == "no title"


def test_main_reports_changes_and_skips_other_files(tmp_path, monkeypatch, capsys):
    _song(tmp_path, "e.mp3", title="Caamp - Moonsmoke", artist="Caamp")
    _song(tmp_path, "f.mp3", title="Fine", artist="Caamp")
    (tmp_path / "cover.jpg").write_bytes(b"not audio")
    (tmp_path / "broken.mp3").write_bytes(b"not audio either")
    monkeypatch.setattr(sys, "argv", ["cleantitles.py", str(tmp_path)])
    cleantitles.main()
    out = capsys.readouterr().out
    assert '"Caamp - Moonsmoke" -> "Moonsmoke"' in out
    assert "Fine" not in out and "cover.jpg" not in out
    assert "broken.mp3" in out   # a file mutagen can't read is reported, not a crash
