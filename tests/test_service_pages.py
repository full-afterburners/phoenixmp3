# Reading Spotify / Apple Music pages: small pages built here in the shape each reader expects (no
# network). Whether the services still send that shape is checked by dev/service-links/service_test.py.
import json

import pytest

from music_finding import applemusiclist
from music_finding import servicelinks
from music_finding import spotifylist
from music_finding.servicelinks import ReadError

SP_ID = "37i9dQZF1DXcBWIGoYBM5M"


def _spotify_page(entity) -> str:
    data = {"props": {"pageProps": {"state": {"data": {"entity": entity}}}}}
    return f'<html><script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script></html>'


def _serve(monkeypatch, module, pages):
    """module.fetch returns pages[url] (or the one page given) and records what was asked."""
    asked = []

    def fetch(url):
        asked.append(url)
        return pages[url] if isinstance(pages, dict) else pages
    monkeypatch.setattr(module, "fetch", fetch)
    return asked


def test_spotify_playlist(monkeypatch):
    page = _spotify_page({"title": "Road Trip", "trackList": [
        {"title": "Use Somebody - 2009 Remaster", "subtitle": "Kings of Leon", "duration": 230500},
        {"title": "Yonkers", "subtitle": "Tyler, The Creator, Someone", "duration": 249000},   # plain comma in a name
        {"title": "No Artist", "subtitle": "", "duration": 1000},                                  # dropped
        {"title": "", "subtitle": "X"}, "junk"]})
    asked = _serve(monkeypatch, spotifylist, page)
    out = spotifylist.read(f"https://open.spotify.com/playlist/{SP_ID}?si=x")
    assert asked == [f"https://open.spotify.com/embed/playlist/{SP_ID}"]   # rebuilt from the parsed id only
    assert out["service"] == "Spotify" and out["kind"] == "playlist" and out["title"] == "Road Trip"
    assert out["cut"] is False
    assert [(t["title"], t["artist"], t["credit"], t["length"]) for t in out["tracks"]] == [
        ("Use Somebody", "Kings of Leon", "Kings of Leon", 230),
        ("Yonkers", "Tyler, The Creator", "Tyler, The Creator, Someone", 249)]


def test_spotify_playlist_at_the_page_limit_is_cut(monkeypatch):
    rows = [{"title": f"Song {i}", "subtitle": "A", "duration": 1000} for i in range(servicelinks.PAGE_LIMIT)]
    _serve(monkeypatch, spotifylist, _spotify_page({"name": "Big", "trackList": rows}))
    assert spotifylist.read(f"https://open.spotify.com/playlist/{SP_ID}")["cut"] is True


def test_spotify_album_gives_every_track_its_album(monkeypatch):
    _serve(monkeypatch, spotifylist, _spotify_page({"name": "Only by the Night", "trackList": [
        {"title": "Use Somebody", "subtitle": "Kings of Leon", "duration": 230000}]}))
    out = spotifylist.read(f"https://open.spotify.com/album/{SP_ID}")
    assert out["kind"] == "album" and out["tracks"][0]["album"] == "Only by the Night"


def test_spotify_track(monkeypatch):
    _serve(monkeypatch, spotifylist, _spotify_page({"name": "Use Somebody - Live", "duration": 230000,
                                                     "artists": [{"name": "Kings of Leon"}, "junk"]}))
    out = spotifylist.read(f"https://open.spotify.com/track/{SP_ID}")
    assert out["kind"] == "song"
    assert out["tracks"] == [{"title": "Use Somebody (Live)", "artist": "Kings of Leon", "credit": "Kings of Leon",
                              "album": "", "length": 230}]


@pytest.mark.parametrize("page", [
    "<html>no script</html>",
    '<script id="__NEXT_DATA__">{not json</script>',
    _spotify_page(None).replace('"entity": null', '"other": 1'),
])
def test_spotify_page_changed_or_private(monkeypatch, page):
    _serve(monkeypatch, spotifylist, page)
    with pytest.raises(ReadError):
        spotifylist.read(f"https://open.spotify.com/playlist/{SP_ID}")


def test_spotify_refuses_other_links():
    with pytest.raises(ReadError):
        spotifylist.read("https://open.spotify.com/artist/x")


def _apple_page(items, title="", extra="", kind="trackLockup", sections=None) -> str:
    data = {"data": [{"data": {"sections": sections if sections is not None else [{"itemKind": kind, "items": items}]}}]}
    meta = f'<meta name="apple:title" content="{title}">' if title else ""
    return f'<html>{meta}<script id="serialized-server-data" type="application/json">{json.dumps(data)}</script>{extra}</html>'


def _apple_item(title, artist="Kings of Leon", ms=230000, store="1", album=None):
    item = {"title": title, "artistName": artist, "duration": ms,
            "contentDescriptor": {"identifiers": {"storeAdamID": store}}}
    if album:
        item["tertiaryLinks"] = [{"title": album}]
    return item


ALBUM_URL = "https://music.apple.com/us/album/only-by-the-night/1440889530"


def test_apple_album(monkeypatch):
    page = _apple_page([_apple_item("Use Somebody"), _apple_item("Sex on Fire", ms=203000, store="2"),
                        _apple_item("Nobody", artist=" ")], title="Only by the Night - Single")
    asked = _serve(monkeypatch, applemusiclist, page)
    out = applemusiclist.read(ALBUM_URL)
    assert asked == [ALBUM_URL]
    assert out["kind"] == "album" and out["title"] == "Only by the Night"
    assert [(t["title"], t["album"], t["length"]) for t in out["tracks"]] == [
        ("Use Somebody", "Only by the Night", 230), ("Sex on Fire", "Only by the Night", 203)]


def test_apple_album_song_param_picks_one_song(monkeypatch):
    _serve(monkeypatch, applemusiclist, _apple_page([_apple_item("Use Somebody", store="11"),
                                                     _apple_item("Sex on Fire", store="12")], title="Album"))
    out = applemusiclist.read(ALBUM_URL + "?i=12")
    assert out["kind"] == "song" and out["title"] == "Sex on Fire"
    assert [t["title"] for t in out["tracks"]] == ["Sex on Fire"]


def test_apple_playlist_title_albums_and_cut(monkeypatch):
    url = "https://music.apple.com/us/playlist/road-trip/pl.f4d106fed2bd41149aaacabb233eb5eb"
    page = _apple_page([_apple_item("Use Somebody", album="Only by the Night - EP")], title="Road Trip &amp; More",
                       extra='{"trackCount":250}')
    _serve(monkeypatch, applemusiclist, page)
    out = applemusiclist.read(url)
    assert out["title"] == "Road Trip & More"
    assert out["tracks"][0]["album"] == "Only by the Night"
    assert out["cut"] is True   # the page says 250 songs and shows 1


def test_apple_other_sections_are_ignored(monkeypatch):
    _serve(monkeypatch, applemusiclist, _apple_page([_apple_item("Video")], kind="musicVideoLockup"))
    assert applemusiclist.read(ALBUM_URL)["tracks"] == []


def test_apple_song_page_goes_through_its_album(monkeypatch):
    song_url = "https://music.apple.com/us/song/use-somebody/1440889536"
    song_page = _apple_page(None, sections=[{"items": [{"albumLinks": [{"segue": {"destination": {
        "contentDescriptor": {"identifiers": {"storeAdamID": "1440889530"}}}}}]}]}])
    album_page = _apple_page([_apple_item("Use Somebody", store="1440889536"),
                              _apple_item("Sex on Fire", store="1440889537")], title="Only by the Night")
    asked = _serve(monkeypatch, applemusiclist, {song_url: song_page,
                                                 "https://music.apple.com/us/album/1440889530": album_page})
    out = applemusiclist.read(song_url)
    assert asked[-1] == "https://music.apple.com/us/album/1440889530"
    assert out["kind"] == "song" and [t["title"] for t in out["tracks"]] == ["Use Somebody"]


def test_apple_song_page_without_album(monkeypatch):
    _serve(monkeypatch, applemusiclist, _apple_page(None, sections=[{"items": [{"title": "x"}]}]))
    with pytest.raises(ReadError):
        applemusiclist.read("https://music.apple.com/us/song/x/1")


def test_apple_page_changed(monkeypatch):
    page = '<script id="serialized-server-data">{"data": [{"data": {"x": 1}}]}</script>'
    _serve(monkeypatch, applemusiclist, page)
    with pytest.raises(ReadError):
        applemusiclist.read(ALBUM_URL)


def test_servicelinks_read_refuses_empty_lists(monkeypatch):
    _serve(monkeypatch, spotifylist, _spotify_page({"name": "Empty", "trackList": []}))
    with pytest.raises(ReadError, match="no songs"):
        servicelinks.read(f"https://open.spotify.com/playlist/{SP_ID}")
    with pytest.raises(ReadError):
        servicelinks.read("https://www.youtube.com/watch?v=x")
