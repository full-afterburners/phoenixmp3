# core.py helpers that need no disk: folder names, extra folders, which folder a file is in, and
# which step output lines the window shows.
import pytest

import core


def test_clean_label():
    assert core.clean_label("  My CDs\x00\n ") == "My CDs"
    assert core.clean_label("x" * 100) == "x" * core.LABEL_MAX
    assert core.clean_label(None) == ""
    assert core.clean_label(5) == ""


def test_clean_extra_drops_bad_entries_and_duplicates():
    value = [{"path": "D:\\Music", "label": "Disk"},
             {"path": "d:\\music"},                         # the same folder (Windows ignores case)
             {"path": "relative\\folder"},
             {"path": 5}, "D:\\Other", None,
             {"path": "E:\\Rips", "matching": {"": "off", "CDs": "full", "x": "bogus"}}]
    out = core.clean_extra(value)
    assert [x["path"] for x in out] == ["D:\\Music", "E:\\Rips"]
    assert out[0] == {"path": "D:\\Music", "matching": {"": core.DEFAULT_MATCHING}, "label": "Disk"}
    assert out[1]["matching"] == {"": "off", "CDs": "full"}
    assert core.clean_extra("nope") == []


def _settings():
    return {"output_dir": "C:\\Music", "matching": {"": "fill", "CDs": "off"},
            "extra_folders": [{"path": "D:\\More", "matching": {"": "full"}},
                              {"path": "C:\\Music\\Inner", "matching": {"": "off"}}]}


@pytest.mark.parametrize("path, n, rel", [
    ("C:\\Music\\Artist\\a.mp3", 0, "Artist/a.mp3"),
    ("Artist\\a.mp3", 0, "Artist/a.mp3"),                  # relative paths are in the main folder
    ("c:\\music\\Artist\\a.mp3", 0, "Artist/a.mp3"),
    ("D:\\More\\b.flac", 1, "b.flac"),
    ("C:\\Music\\Inner\\c.mp3", 2, "c.mp3"),               # the innermost folder wins
    (b"D:\\More\\b.flac", 1, "b.flac"),
])
def test_root_of(path, n, rel):
    found = core.root_of(path, _settings())
    assert (found[0], found[3]) == (n, rel)


@pytest.mark.parametrize("path", ["D:\\Moreover\\b.mp3", "E:\\x.mp3", "C:\\Musician\\a.mp3"])
def test_root_of_outside_every_folder(path):
    assert core.root_of(path, _settings()) is None


@pytest.mark.parametrize("rel, mode", [
    ("CDs/Album/a.mp3", "off"),
    ("CDs", "off"),
    ("CDsMore/a.mp3", "fill"),     # a prefix of the name isn't the folder
    ("Other/a.mp3", "fill"),
    ("", "fill"),
])
def test_mode_in(rel, mode):
    assert core.mode_in({"": "fill", "CDs": "off"}, rel) == mode


def test_matching_for():
    s = _settings()
    assert core.matching_for("C:\\Music\\CDs\\a.mp3", s) == "off"
    assert core.matching_for("D:\\More\\a.mp3", s) == "full"
    assert core.matching_for("E:\\elsewhere.mp3", s) == "fill"


@pytest.mark.parametrize("line", [
    "  identify: skipped (no answer) - song.mp3",
    "lookup failed for Song",
    "Traceback (most recent call last):",
    "ValueError: bad value",
    "couldn't write the file",
    "requests.exceptions.ConnectionError: refused",
])
def test_only_problems_shows(line):
    assert core.only_problems(line) == f"  Warning: {line.strip()}"


@pytest.mark.parametrize("line", ["  title: cleaned \"Human Error\"", "Downloading 3 of 10", "Errors and Omissions"])
def test_only_problems_hides(line):
    assert core.only_problems(line) is None
