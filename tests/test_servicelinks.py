# Spotify / Apple Music links: which links are accepted, and Spotify's title notes.
import pytest

from music_finding import applemusiclist
from music_finding import servicelinks
from music_finding import spotifylist

SP_ID = "37i9dQZF1DXcBWIGoYBM5M"   # 22 characters


@pytest.mark.parametrize("title, expected", [
    ("Use Somebody", "Use Somebody"),
    ("Use Somebody - 2009 Remaster", "Use Somebody"),
    ("Use Somebody - Remastered 2011", "Use Somebody"),
    ("Use Somebody - Digital Remaster", "Use Somebody"),
    ("Use Somebody - Mono", "Use Somebody"),
    ("Use Somebody - Single Version", "Use Somebody"),
    ("Use Somebody - From \"Some Film\"", "Use Somebody"),
    ("Use Somebody - Live", "Use Somebody (Live)"),
    ("Use Somebody - Acoustic Version", "Use Somebody (Acoustic Version)"),
    ("Use Somebody - Live (2010)", "Use Somebody - Live (2010)"),    # a bracketed note: left as it is
    ("Use  Somebody  ", "Use Somebody"),
    ("Jesus of Suburbia - I. Jesus - II. City", "Jesus of Suburbia - I. Jesus (II. City)"),
    ("", ""),
])
def test_clean_title(title, expected):
    assert servicelinks.clean_title(title) == expected


@pytest.mark.parametrize("ms, expected", [(215000, 215), (215600, 216), (0, None), (None, None), ("215000", None)])
def test_seconds(ms, expected):
    assert servicelinks.seconds(ms) == expected


@pytest.mark.parametrize("url, expected", [
    (f"https://open.spotify.com/playlist/{SP_ID}", ("playlist", SP_ID)),
    (f"https://open.spotify.com/album/{SP_ID}?si=abc", ("album", SP_ID)),
    (f"https://open.spotify.com/intl-de/track/{SP_ID}", ("track", SP_ID)),
    (f"  https://OPEN.spotify.com/track/{SP_ID}/  ", ("track", SP_ID)),
    (f"https://open.spotify.com/artist/{SP_ID}", None),
    (f"https://open.spotify.com/track/{SP_ID[:-1]}", None),
    (f"https://evil.example/open.spotify.com/track/{SP_ID}", None),
    (f"https://open.spotify.com.evil.example/track/{SP_ID}", None),
    (f"ftp://open.spotify.com/track/{SP_ID}", None),
    ("not a link", None),
])
def test_spotify_parse(url, expected):
    assert spotifylist.parse(url) == expected


def test_spotify_track_row():
    row = spotifylist._track("Use Somebody - 2009 Remaster", ["Kings of Leon", " ", "Someone"], 230500)
    assert row == {"title": "Use Somebody", "artist": "Kings of Leon", "credit": "Kings of Leon, Someone",
                   "album": "", "length": 230}


@pytest.mark.parametrize("url, kind, ident, song", [
    ("https://music.apple.com/us/album/only-by-the-night/1440889530", "album", "1440889530", ""),
    ("https://music.apple.com/us/album/only-by-the-night/1440889530?i=1440889536", "album", "1440889530", "1440889536"),
    ("https://music.apple.com/gb/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb", "playlist",
     "pl.f4d106fed2bd41149aaacabb233eb5eb", ""),
    ("https://music.apple.com/us/song/use-somebody/1440889536", "song", "1440889536", ""),
    ("https://music.apple.com/us/album/1440889530", "album", "1440889530", ""),          # no slug
])
def test_apple_parse(url, kind, ident, song):
    link = applemusiclist.parse(url)
    assert link and (link["kind"], link["id"], link["song"]) == (kind, ident, song)


@pytest.mark.parametrize("url", [
    "https://music.apple.com/us/album/x/pl.abc",           # an album id must be numeric
    "https://music.apple.com/us/playlist/x/12345",         # a playlist id must be pl.
    "https://music.apple.com/us/artist/x/12345",
    "https://music.apple.com.evil.example/us/album/x/1",
    "http://itunes.apple.com/us/album/x/1",
])
def test_apple_parse_refuses(url):
    assert applemusiclist.parse(url) is None


def test_apple_song_param_must_be_numeric():
    link = applemusiclist.parse("https://music.apple.com/us/album/x/1?i=../../etc")
    assert link["song"] == ""


def test_apple_page_url_is_rebuilt_from_checked_parts():
    link = applemusiclist.parse("https://music.apple.com/us/album/caf%C3%A9%20x/1440889530?i=1&evil=1#frag")
    assert applemusiclist._page_url(link) == "https://music.apple.com/us/album/caf%C3%A9%20x/1440889530"


def test_apple_slug_cannot_add_path_parts():
    # an encoded "/" or "?" in the slug is decoded before matching, so it can't sneak in another path
    assert applemusiclist.parse("https://music.apple.com/us/album/a%2Fb%3Fx/1440889530") is None


@pytest.mark.parametrize("title, expected", [
    ("Only by the Night - Single", "Only by the Night"),
    ("Only by the Night - EP", "Only by the Night"),
    ("Only by the Night", "Only by the Night"),
    ("EP - Single - EP", "EP - Single"),
    (None, ""),
])
def test_apple_plain(title, expected):
    assert applemusiclist.plain(title) == expected


def test_describe():
    assert servicelinks.describe(f"https://open.spotify.com/playlist/{SP_ID}") == ("Spotify", "playlist")
    assert servicelinks.describe("https://music.apple.com/us/song/x/1") == ("Apple Music", "song")
    assert servicelinks.describe("https://www.youtube.com/watch?v=abc") is None
