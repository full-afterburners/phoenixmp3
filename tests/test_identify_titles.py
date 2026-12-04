# identify.py's title rules: comparing titles, remixers, kept notes, date order.
from types import SimpleNamespace

import pytest

from song_matching import identify
from song_matching.identify import date_key, keep_notes, plain, remixer, says_same_version, title_key


@pytest.mark.parametrize("a, b", [
    ("Hashpipe", "Hash Pipe"),                                  # spaces don't count
    ("It's My Life", "It’s My Life"),                           # apostrophes don't count
    ("Song (feat. Someone)", "Song"),
    ("Song feat. Someone", "Song"),
    ("Song [2019 Remaster]", "Song"),
    ("Ørjan", "Orjan"),
    ("Beyoncé", "Beyonce"),
])
def test_title_key_same(a, b):
    assert title_key(a) == title_key(b)


@pytest.mark.parametrize("a, b", [
    ("Everlong", "Everlong (Live)"),
    ("Strobe (Club Mix)", "Strobe (Acoustic)"),
    ("Song", "Other Song"),
])
def test_title_key_different(a, b):
    assert title_key(a) != title_key(b)


def test_plain():
    assert plain("  Ærøskøbing’s Ł!  ") == "aeroskobings l"
    assert plain(None) == ""


@pytest.mark.parametrize("title, expected", [
    ("Song (Aiju Remix)", {"aiju"}),
    ("Song [Orjan Nilsen Remix]", {"orjan", "nilsen"}),
    ("Song (Extended Mix)", set()),
    ("Song (Radio Edit)", set()),          # no version word: no remixer
    ("Song (Remix 2020)", set()),
    ("Song (feat. Someone)", set()),
    ("Song", set()),
])
def test_remixer(title, expected):
    assert remixer(title) == expected


@pytest.mark.parametrize("file_title, mb, same", [
    ("Song", "Song", True),
    ("Song (Aiju Remix)", "Song (Aiju Remix)", True),
    ("Song (Aiju Remix)", "Song (Other Remix)", False),        # another remixer
    ("Song", "Song (Live)", False),                             # other version words
    ("DARE", "DARE (Chab radio edit)", False),                  # a mix/edit note the title lacks
    ("DARE (Chab Radio Edit)", "DARE (Chab radio edit)", True),
    ("Song", "Song (Dolby Atmos mix)", True),                   # same performance
    ("Song", "Song (2019 remaster)", True),
])
def test_says_same_version(file_title, mb, same):
    assert says_same_version(file_title, mb) is same


@pytest.mark.parametrize("date, expected", [
    ("2011-05-23", "2011-05-23"),
    ("2011-05", "2011-05-99"),
    ("2011", "2011-99-99"),
    (None, "9999-99-99"),
    ("", "9999-99-99"),
])
def test_date_key(date, expected):
    assert date_key(date) == expected


def test_year_only_sorts_after_full_dates():
    assert sorted(["2011", "2011-05-23", "2011-12"], key=date_key) == ["2011-05-23", "2011-12", "2011"]


@pytest.mark.parametrize("mb_title, file_title, title, guests", [
    ("DARE", "DARE (Chab Radio Edit)", "DARE (Chab Radio Edit)", []),
    ("Song", "Song (Orjan Nilsen Remix)", "Song (Orjan Nilsen Remix)", []),
    ("Song (Remix)", "Song (Orjan Nilsen Remix)", "Song (Remix)", []),       # MusicBrainz already says remix
    ("Song", "Song (2019 Remaster)", "Song", []),                            # not a version
    ("Song", "Song (Mono)", "Song", []),
    ("Satisfaction", "Satisfaction (feat. The Biz)", "Satisfaction", ["The Biz"]),
    ("Song", "Song (feat. A & B) (Live)", "Song (Live)", ["A", "B"]),
])
def test_keep_notes(mb_title, file_title, title, guests):
    item = SimpleNamespace(title=mb_title)
    assert keep_notes(item, file_title) == guests
    assert item.title == title


@pytest.mark.parametrize("g, live, version, ok", [
    ({"primary_type": "Album"}, False, False, True),
    ({"primary_type": "Single"}, False, False, True),
    ({"primary_type": "Album", "secondary_types": ["Compilation"]}, False, False, False),
    ({"primary_type": "Album", "secondary_types": ["Live"]}, False, False, False),
    ({"primary_type": "Album", "secondary_types": ["Live"]}, True, False, True),
    ({"primary_type": "Single", "secondary_types": ["Remix"]}, False, False, False),
    ({"primary_type": "Single", "secondary_types": ["Remix"]}, False, True, True),
    ({"primary_type": "Album", "secondary_types": ["Soundtrack"]}, False, False, True),
    ({"primary_type": "Album", "secondary_types": ["Mixtape/Street"]}, False, False, True),
    ({"primary_type": "Broadcast"}, False, False, False),
])
def test_group_ok(g, live, version, ok):
    assert identify.group_ok(g, live, version) is ok


def test_rank_albums_before_eps_before_singles():
    groups = [{"primary_type": "Single", "first_release_date": "2010"},
              {"primary_type": "EP", "first_release_date": "2011"},
              {"primary_type": "Album", "first_release_date": "2012"}]
    assert [g["primary_type"] for g in sorted(groups, key=identify.rank)] == ["Album", "EP", "Single"]
    reverse = sorted(groups, key=lambda g: identify.rank(g, version=True))
    assert [g["primary_type"] for g in reverse] == ["Single", "EP", "Album"]


def test_release_order_prefers_the_standard_release():
    rels = [{"id": "promo", "status": "Promotion", "title": "X", "date": "2010-01-01"},
            {"id": "jp", "status": "Official", "title": "X", "country": "JP", "date": "2010-01-01"},
            {"id": "deluxe", "status": "Official", "title": "X (Deluxe)", "country": "US", "date": "2010"},
            {"id": "note", "status": "Official", "title": "X", "country": "US", "disambiguation": "clean"},
            {"id": "us", "status": "Official", "title": "X", "country": "US", "date": "2010-02-01"}]
    assert [r["id"] for r in sorted(rels, key=lambda r: identify.release_order(r, "X"))] == \
        ["us", "jp", "note", "deluxe", "promo"]


GERSHWIN = [{"name": "George Gershwin", "artist": {"id": "gg", "name": "George Gershwin"}, "joinphrase": "; "},
            {"name": "Columbia Symphony Orchestra", "artist": {"id": "cso", "name": "Columbia Symphony Orchestra"}},
            {"name": "New York Philharmonic", "artist": {"id": "nyp", "name": "New York Philharmonic"}}]


@pytest.mark.parametrize("credit, artist, artist_id, expected", [
    # one album, songs by different performers: all get the album's own first artist
    (GERSHWIN, "Columbia Symphony Orchestra", "cso", "George Gershwin"),
    (GERSHWIN, "New York Philharmonic", "nyp", "George Gershwin"),
    # a collaboration album: Kanye's songs on Watch the Throne go under its first artist too
    ([{"name": "JAY-Z", "artist": {"id": "jz", "name": "JAY-Z"}, "joinphrase": " & "},
      {"name": "Kanye West", "artist": {"id": "kw", "name": "Kanye West"}}], "Kanye West", "kw", "JAY-Z"),
    # the album's artist is the song's own: the song's spelling stays (credited "Kylie", alias "Ye")
    ([{"name": "Kylie", "artist": {"id": "km", "name": "Kylie Minogue"}}], "Kylie Minogue", "km", "Kylie Minogue"),
    ([{"name": "Kanye West", "artist": {"id": "kw", "name": "Kanye West"}}], "Ye", "kw", "Ye"),
    ([{"name": "Olivia Rodrigo", "artist": {"id": "or", "name": "Olivia Rodrigo"}}], "olivia rodrigo", "", "olivia rodrigo"),
    ([], "Someone", "x", "Someone"),   # MusicBrainz gave no credit: the song's artist
])
def test_album_artist(credit, artist, artist_id, expected):
    item = SimpleNamespace(artist=artist, mb_artistid=artist_id)
    assert identify.album_artist(credit, item) == expected
