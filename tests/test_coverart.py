# cover_art/coverart.py: full-size master covers (stored once, named by their picture), the sizes made from
# them, which source wins, when a file's cover is rewritten, and what tidying may delete. Pictures
# are made by the bundled ffmpeg in a temp folder.
import subprocess

import pytest

from app_backend import appdata
import core
from cover_art import coverart
from conftest import PIPELINE

FFMPEG = PIPELINE / "bin" / "ffmpeg.exe"
needs_ffmpeg = pytest.mark.skipif(not FFMPEG.exists(), reason="needs the bundled ffmpeg")


def _picture(w: int, h: int, fmt: str = "mjpeg", colour: str = "red") -> bytes:
    out = subprocess.run([str(FFMPEG), "-loglevel", "error", "-f", "lavfi", "-i", f"color={colour}:s={w}x{h}",
                          "-frames:v", "1", "-c:v", fmt, "-f", "image2pipe", "pipe:1"], check=True, capture_output=True)
    return out.stdout


def _baseline(jpg: bytes) -> bool:
    """A baseline JPEG has an SOF0 marker and no SOF2 (progressive), which Rockbox can't show."""
    return b"\xff\xc0" in jpg and b"\xff\xc2" not in jpg


class Song(dict):
    """Enough of a beets item for the rules: flexible fields by key."""


# --- names and places ------------------------------------------------------------------------------

def test_name_is_16_hex_and_follows_the_picture():
    a, b = coverart.name_for(b"one picture"), coverart.name_for(b"another picture")
    assert coverart.is_hash(a) and len(a) == 16
    assert a == coverart.name_for(b"one picture") and a != b


@pytest.mark.parametrize("bad", ["", "../../etc/passwd", "0123456789ABCDEF", "0123456789abcde", "0123456789abcdefg",
                                 "0123456789abcde/", None, 5])
def test_master_path_refuses_anything_but_a_name(tmp_path, bad):
    assert not coverart.is_hash(bad)
    with pytest.raises(ValueError):
        coverart.master_path(tmp_path, bad)


def test_master_path_is_hidden_folder_and_no_picture_extension(tmp_path):
    p = coverart.master_path(tmp_path, "0123456789abcdef")
    assert p == tmp_path / ".phoenixmp3-art" / "01" / "0123456789abcdef.phxart"
    assert p.suffix not in (".jpg", ".jpeg", ".png")   # players and galleries skip it if the folder is copied over


# --- pictures --------------------------------------------------------------------------------------

@needs_ffmpeg
def test_square_crops_the_middle_and_never_enlarges():
    wide = _picture(1600, 900)
    assert coverart.edge(coverart.square(wide, 1200)) == 900    # smaller than the cap: kept at its size
    assert coverart.edge(coverart.square(wide, 500)) == 500
    assert coverart.edge(coverart.square(wide, 0)) == 900       # 0 = Original
    assert coverart.size_of(coverart.square(wide, 500)) == (500, 500)


@needs_ffmpeg
def test_square_writes_baseline_jpeg_even_from_png():
    out = coverart.square(_picture(700, 700, "png"), 500)
    assert out[:2] == b"\xff\xd8" and _baseline(out)


@needs_ffmpeg
def test_edge_reads_png_too_and_zero_for_junk():
    assert coverart.edge(_picture(640, 480, "png")) == 480
    assert coverart.edge(b"not a picture") == 0
    assert coverart.edge(b"") == 0


def test_square_refuses_junk():
    if not FFMPEG.exists():
        pytest.skip("needs the bundled ffmpeg")
    with pytest.raises(RuntimeError):
        coverart.square(b"not a picture", 500)


@needs_ffmpeg
def test_store_keeps_one_copy_and_marks_the_folder(tmp_path):
    big = _picture(1500, 1500)
    h = coverart.store(big, tmp_path, 1200)
    path = coverart.master_path(tmp_path, h)
    assert path.is_file() and coverart.edge(path.read_bytes()) == 1200
    assert coverart.store(big, tmp_path, 1200) == h                  # the same cover isn't stored twice
    assert (tmp_path / ".phoenixmp3-art" / ".nomedia").is_file()     # Android/players: don't scan this
    assert coverart.read_master(tmp_path, h) == path.read_bytes()
    assert coverart.read_master(tmp_path, "ffffffffffffffff") is None


# --- which source wins -----------------------------------------------------------------------------

def _source(px):
    def fetch():
        return None if px is None else b"x" * px   # the fake measure below reads the length
    return fetch


def _measure(data: bytes) -> int:
    return len(data)


def test_pick_takes_the_first_source_bigger_than_the_file():
    sources = [("Cover Art Archive", _source(None)), ("YouTube", _source(720)), ("other", _source(1400))]
    label, data, problems = coverart.pick(300, sources, _measure)
    assert (label, len(data), problems) == ("YouTube", 720, [])


def test_pick_skips_smaller_sources_and_says_what_failed():
    def down():
        raise OSError("offline")
    label, data, problems = coverart.pick(500, [("Cover Art Archive", down), ("YouTube", _source(360))], _measure)
    assert label is None and data is None
    assert problems == ["Cover Art Archive (offline)"]


def test_pick_asks_nothing_when_the_file_is_big_enough():
    def never():
        raise AssertionError("shouldn't be asked")
    assert coverart.pick(coverart.GOOD_PX, [("Cover Art Archive", never)], _measure) == (None, None, [])


# --- files ---------------------------------------------------------------------------------------

def test_file_is_rewritten_only_when_its_cover_or_size_changed():
    h = "0123456789abcdef"
    assert coverart.needs_write(Song(), h, 500)
    assert not coverart.needs_write(Song(phx_art_file=f"{h}:500"), h, 500)
    assert coverart.needs_write(Song(phx_art_file=f"{h}:500"), h, 300)
    assert coverart.needs_write(Song(phx_art_file=f"{h}:500"), "fedcba9876543210", 500)


def test_a_locked_cover_the_app_never_wrote_is_left_alone():
    assert coverart.app_cover(Song())
    assert not coverart.app_cover(Song(phx_locked="title,art"))                    # kept from an imported file
    assert coverart.app_cover(Song(phx_locked="art", phx_art_file="0123456789abcdef:500"))   # picked in Edit


# --- albums (fake songs; files, the Cover Art Archive and YouTube stubbed) -------------------------

class Item(dict):
    """A beets item as coverart uses it: attributes plus flexible fields by key."""

    def __init__(self, id, rg="", album_id="", **fields):
        super().__init__(**fields)
        self.id, self.mb_releasegroupid, self.mb_albumid = id, rg, album_id
        self.path, self.artist, self.title, self.album, self.added = f"C:/m/{id}.m4a".encode(), "A", f"T{id}", "Al", 0
        self.stored = 0

    def store(self):
        self.stored += 1


@pytest.fixture
def world(monkeypatch, tmp_path):
    """Stubs for everything outside: file art per song id, CAA/YouTube answers, written files."""
    w = {"art": {}, "caa": None, "yt": None, "written": {}, "asked": []}
    monkeypatch.setattr(coverart, "file_art", lambda it: w["art"].get(it.id))

    def caa(kind, mbid, keep):
        w["asked"].append(kind)
        return w["caa"] if kind == "release-group" else None
    monkeypatch.setattr(coverart, "caa", caa)
    monkeypatch.setattr(coverart, "youtube", lambda video: w["yt"])
    monkeypatch.setattr(coverart, "_video", lambda it: "dQw4w9WgXcQ")
    monkeypatch.setattr(coverart, "write_file_art", lambda it, jpg: w["written"].__setitem__(it.id, jpg))
    w["root"], w["s"] = tmp_path, {"file_art_size": 500, "art_keep": 1200, "matching": {"": "fill"}, "extra_folders": [],
                                    "output_dir": str(tmp_path)}
    return w


@needs_ffmpeg
def test_album_gets_the_cover_art_archive_cover_and_files_the_small_copy(world):
    world["art"] = {1: _picture(300, 300), 2: _picture(300, 300)}
    world["caa"] = _picture(1200, 1200, colour="blue")
    songs = [Item(1, "rg1"), Item(2, "rg1")]
    wrote = coverart.cover_album(songs, world["root"], world["s"], fresh=True)
    assert wrote == 2
    h = songs[0]["phx_art"]
    assert songs[1]["phx_art"] == h and coverart.edge(coverart.read_master(world["root"], h)) == 1200
    assert {coverart.edge(j) for j in world["written"].values()} == {500}
    assert songs[0]["phx_art_file"] == f"{h}:500"


@needs_ffmpeg
def test_big_file_art_wins_without_asking_anyone(world):
    world["art"] = {1: _picture(1400, 1400)}
    songs = [Item(1, "rg1")]
    coverart.cover_album(songs, world["root"], world["s"], fresh=True)
    assert world["asked"] == []
    assert coverart.edge(coverart.read_master(world["root"], songs[0]["phx_art"])) == 1200


@needs_ffmpeg
def test_after_a_download_the_albums_master_is_reused(world):
    old_master = coverart.store(_picture(800, 800), world["root"], 1200)
    older, new = Item(1, "rg1", phx_art=old_master), Item(2, "rg1")
    world["art"] = {2: _picture(300, 300)}
    coverart.cover_album([new], world["root"], world["s"], fresh=False, pool=[older, new])
    assert new["phx_art"] == old_master and world["asked"] == []
    assert 1 not in world["written"]                                   # the older song's file isn't touched


@needs_ffmpeg
def test_a_cover_kept_from_an_imported_file_stays(world):
    own = _picture(1000, 1000, colour="green")
    world["art"] = {1: own, 2: _picture(300, 300)}
    world["caa"] = _picture(1200, 1200, colour="blue")
    kept, other = Item(1, "rg1", phx_locked="art"), Item(2, "rg1")
    coverart.cover_album([kept, other], world["root"], world["s"], fresh=True)
    assert 1 not in world["written"]                                   # its file keeps its own art
    assert coverart.edge(coverart.read_master(world["root"], kept["phx_art"])) == 1000   # the app shows that one
    assert other["phx_art"] != kept["phx_art"] and 2 in world["written"]


@needs_ffmpeg
def test_matching_off_keeps_the_file_but_the_app_gets_the_cover(world):
    world["art"] = {1: _picture(300, 300)}
    world["yt"] = _picture(1280, 720)
    world["s"]["matching"] = {"": "off"}
    song = Item(1, phx_origin=core.ORIGIN_YOURS)
    song.path = str(world["root"] / "a.m4a").encode()
    coverart.cover_album([song], world["root"], world["s"], fresh=True)
    assert world["written"] == {} and coverart.edge(coverart.read_master(world["root"], song["phx_art"])) == 720


@needs_ffmpeg
def test_a_second_run_writes_no_files(world):
    world["art"] = {1: _picture(300, 300)}
    world["caa"] = _picture(1200, 1200)
    song = Item(1, "rg1")
    coverart.cover_album([song], world["root"], world["s"], fresh=True)
    world["written"].clear()
    assert coverart.cover_album([song], world["root"], world["s"], fresh=True) == 0 and world["written"] == {}
    world["s"]["file_art_size"] = 300                                  # the size setting changed: rewritten
    assert coverart.give(song, song["phx_art"], world["root"], world["s"]) and coverart.edge(world["written"][1]) == 300


@needs_ffmpeg
def test_nothing_anywhere_leaves_the_song_as_it_is(world):
    song = Item(1, "rg1")
    assert coverart.cover_album([song], world["root"], world["s"], fresh=True) == 0
    assert "phx_art" not in song and world["written"] == {}


@needs_ffmpeg
def test_same_as_files_shrinks_a_big_master_without_asking(world):
    big = coverart.store(_picture(1200, 1200), world["root"], 1200)
    song = Item(1, "rg1", phx_art=big)
    world["s"]["art_keep"] = core.ART_SAME_AS_FILES
    coverart.cover_album([song], world["root"], world["s"], fresh=True)
    assert world["asked"] == [] and song["phx_art"] != big
    assert coverart.edge(coverart.read_master(world["root"], song["phx_art"])) == 500   # the file size


@needs_ffmpeg
def test_original_size_keeps_looking_past_1200(world):
    old = coverart.store(_picture(1200, 1200), world["root"], 1200)
    song = Item(1, "rg1", phx_art=old)
    world["caa"] = _picture(2000, 2000, colour="blue")
    world["s"]["art_keep"] = 0
    coverart.cover_album([song], world["root"], world["s"], fresh=True)
    assert coverart.edge(coverart.read_master(world["root"], song["phx_art"])) == 2000


@needs_ffmpeg
def test_bigger_file_art_beats_a_smaller_master(world):
    small = coverart.store(_picture(300, 300), world["root"], 1200)
    song = Item(1, "rg1", phx_art=small)
    world["art"] = {1: _picture(1400, 1400)}
    coverart.cover_album([song], world["root"], world["s"], fresh=True)
    assert coverart.edge(coverart.read_master(world["root"], song["phx_art"])) == 1200


@needs_ffmpeg
def test_a_cover_a_few_px_short_of_1200_is_left_alone(world):
    nearly = coverart.store(_picture(1196, 1196), world["root"], 1200)   # CAA's "1200" covers often are
    song = Item(1, "rg1", phx_art=nearly, phx_art_file=f"{nearly}:500")
    coverart.cover_album([song], world["root"], world["s"], fresh=True)
    assert world["asked"] == [] and song["phx_art"] == nearly and world["written"] == {}


@needs_ffmpeg
def test_a_slightly_bigger_cover_doesnt_replace_one(world, capsys):
    had = coverart.store(_picture(1000, 1000), world["root"], 1200)
    song = Item(1, "rg1", phx_art=had, phx_art_file=f"{had}:500")
    world["caa"] = _picture(1080, 1080, colour="blue")                    # under BETTER_BY: not worth rewriting files
    coverart.cover_album([song], world["root"], world["s"], fresh=True)
    assert world["asked"] and song["phx_art"] == had and world["written"] == {}
    assert "from the Cover Art Archive" not in capsys.readouterr().out


def test_enough_is_close_to_the_kept_size():
    assert coverart.enough(1200) == 1140 and coverart.enough(300) == 285
    assert coverart.enough(0) == coverart.NO_LIMIT


def test_keep_px():
    assert coverart.keep_px({"art_keep": 1200, "file_art_size": 300}) == 1200
    assert coverart.keep_px({"art_keep": 0, "file_art_size": 300}) == 0
    assert coverart.keep_px({"art_keep": core.ART_SAME_AS_FILES, "file_art_size": 300}) == 300


def test_source_problems_are_reported(world, capsys):
    def down(kind, mbid, keep):
        raise OSError("offline")
    coverart.caa = down   # restored by monkeypatch's undo of the fixture's setattr
    coverart.cover_album([Item(1, "rg1")], world["root"], world["s"], fresh=True)
    assert "couldn't reach the Cover Art Archive (offline)" in capsys.readouterr().out


# --- tidying -------------------------------------------------------------------------------------

def test_tidy_deletes_only_unused_masters():
    stored = {f"{i:016x}" for i in range(20)}
    used = set(sorted(stored)[:15])
    assert coverart.tidy_plan(stored, used) == stored - used


def test_tidy_refuses_with_no_library_or_when_most_would_go():
    stored = {f"{i:016x}" for i in range(40)}
    assert coverart.tidy_plan(stored, set()) is None
    assert coverart.tidy_plan(stored, set(sorted(stored)[:5])) is None     # 35 of 40: something's wrong, keep them
    assert coverart.tidy_plan({"0123456789abcdef"}, {"fedcba9876543210"}) == {"0123456789abcdef"}   # a few: fine


# --- settings ------------------------------------------------------------------------------------

@pytest.mark.parametrize("saved, sizes", [
    ({}, (500, 1200)),
    ({"small_art": True}, (300, 1200)),                                  # the old switch
    ({"small_art": True, "file_art_size": 1000}, (1000, 1200)),          # the new setting wins
    ({"file_art_size": 777, "art_keep": 5}, (500, 1200)),                # nonsense: defaults
    ({"file_art_size": True, "art_keep": 0}, (500, 0)),                  # True isn't a size; 0 = Original
])
def test_art_settings(saved, sizes):
    s = core.art_settings(saved)
    assert (s["file_art_size"], s["art_keep"]) == sizes


# --- the window's addresses ----------------------------------------------------------------------

@pytest.mark.parametrize("path, want", [
    ("/art/0123456789abcdef/s.jpg", ("master", "0123456789abcdef", "s")),
    ("/art/0123456789abcdef/m.jpg", ("master", "0123456789abcdef", "m")),
    ("/art/0123456789abcdef/l.jpg", ("master", "0123456789abcdef", "l")),   # the Wall Show on big screens
    ("/art/file/" + "a" * 40 + ".jpg?v=123", ("file", "a" * 40, "s")),
    ("/art/0123456789abcdef/x.jpg", None),
    ("/art/../library.db", None),
    ("/art/0123456789ABCDEF/s.jpg", None),
    ("/art/file/../../x.jpg", None),
    ("/index.html", None),
])
def test_art_address(path, want):
    assert appdata.parse_art_path(path) == want
