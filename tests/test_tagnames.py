# tagnames: what counts as a real tag, and names from file and folder names.
import time

import pytest

from song_matching.tagnames import from_name, from_path, real


@pytest.mark.parametrize("field, value", [
    ("artist", "Unknown Artist"),
    ("artist", "<unknown>"),
    ("artist", "[Unknown]"),
    ("artist", "Various Artists"),
    ("album", "Unknown Album"),
    ("title", "Track 01"),
    ("title", "Audio Track 3"),
    ("title", "piste 12"),
    ("title", "  "),
    ("title", ""),
    ("title", None),
    ("track", 0),
    ("genres", ["Music"]),
    ("genres", ["Other"]),
    ("genres", []),
    ("artists", ["Unknown Artist", ""]),
    ("year", 999),
    ("year", time.localtime().tm_year + 2),
])
def test_placeholders_are_not_real(field, value):
    assert not real(field, value)


@pytest.mark.parametrize("field, value", [
    ("artist", "Green Day"),
    ("albumartist", "Various Artists"),   # fine as an album artist, not a song's artist
    ("title", "Track 01 Remix"),
    ("title", "21 Guns"),
    ("genres", ["Punk Rock"]),
    ("artists", ["Unknown Artist", "Green Day"]),
    ("year", 1969),
    ("year", time.localtime().tm_year + 1),
    ("track", 7),
])
def test_real_tags(field, value):
    assert real(field, value)


@pytest.mark.parametrize("stem, artist, expected", [
    ("07 - Basket Case", "", ("", "Basket Case")),
    ("1-07 Basket Case", "", ("", "Basket Case")),
    ("07. Basket Case", "", ("", "Basket Case")),
    ("07) Basket Case", "", ("", "Basket Case")),
    ("07_Basket Case", "", ("", "Basket Case")),
    ("07 Basket Case", "", ("", "Basket Case")),
    ("21 Guns", "", ("", "21 Guns")),               # a title, not a track number
    ("4-3-2-1", "", ("", "4-3-2-1")),
    ("Green Day - Basket Case", "", ("Green Day", "Basket Case")),
    ("03 - Green Day - Basket Case", "", ("Green Day", "Basket Case")),
    ("Green Day - Basket Case", "Green Day", ("Green Day", "Basket Case")),
    ("green day - Basket Case", "Green Day", ("Green Day", "Basket Case")),
    ("Basket Case", "Green Day", ("Green Day", "Basket Case")),
    ("Basket Case", "Unknown Artist", ("", "Basket Case")),
    ("Caamp - Moonsmoke [AbCdEfGhIjK]", "", ("Caamp", "Moonsmoke")),   # yt-dlp's "[video id]"
])
def test_from_name(stem, artist, expected):
    assert from_name(stem, artist) == expected


def test_from_name_other_artists_split_keeps_whole_name():
    # The file's own artist differs from the name's first part: the whole name is the title.
    assert from_name("Live - Lightning Crashes", "Pearl Jam") == ("Pearl Jam", "Live - Lightning Crashes")


@pytest.mark.parametrize("parts, expected", [
    (["The Beatles", "Abbey Road"], ("The Beatles", "Abbey Road")),
    (["The Beatles", "Abbey Road (1969)"], ("The Beatles", "Abbey Road")),
    (["The Beatles", "Abbey Road [FLAC]"], ("The Beatles", "Abbey Road")),
    (["The Beatles", "Abbey Road (1969) [FLAC]"], ("The Beatles", "Abbey Road")),
    (["The Beatles - Abbey Road"], ("The Beatles", "Abbey Road")),
    (["1969 - Abbey Road"], ("", "Abbey Road")),
    (["The Beatles", "Abbey Road", "CD1"], ("The Beatles", "Abbey Road")),
    (["The Beatles", "White Album", "Disc 2"], ("The Beatles", "White Album")),
    (["Abbey Road"], ("", "Abbey Road")),
    (["Unknown Artist", "Unknown Album"], ("", "")),
    (["CD1"], ("", "")),
    ([], ("", "")),
    (["", "Abbey Road"], ("", "Abbey Road")),
])
def test_from_path(parts, expected):
    assert from_path(parts) == expected
