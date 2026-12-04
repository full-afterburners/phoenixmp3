"""A song's length is its file's, never MusicBrainz's.

beets' TrackMatch.apply_metadata copies every field of the matched TrackInfo onto the song, length
included. For a new download that didn't matter (beets reads the real length from the file at import),
but identify --library re-checks songs already in the library, and stored MusicBrainz's length over the
real one (91 songs were 2-7 s off, found 2026-12-02)."""
from types import SimpleNamespace

from beets.autotag.distance import Distance
from beets.autotag.hooks import TrackInfo
from beets.autotag.match import TrackMatch
from beets.library import Item

from song_matching import identify


def _recheck(monkeypatch, home):
    item = Item(title="Basket Case", artist="Green Day", album="Dookie", length=181.03, mb_trackid="")
    info = TrackInfo(title="Basket Case", artist="Green Day", length=184.4, track_id="rec-1", artist_id="art-1")
    match = TrackMatch(distance=Distance(), info=info, item=item)
    monkeypatch.setattr(identify, "find_recording", lambda svc, it: (match, "fingerprint"))
    monkeypatch.setattr(identify, "find_home", lambda *a: home)
    svc = SimpleNamespace(recording=lambda rid: {"first_release_date": "1994-02-01"},
                          group=lambda gid: {"artist_credit": [{"name": "Green Day", "artist": {"id": "art-1"}}]})
    return item, identify.identify(svc, item)


def test_a_recheck_keeps_the_files_own_length(monkeypatch):
    item, result = _recheck(monkeypatch, home=None)
    assert result["status"] == "identified"
    assert item.mb_trackid == "rec-1"   # MusicBrainz's match was applied...
    assert item.length == 181.03        # ...but not its length


def test_a_song_given_a_home_album_keeps_its_length_too(monkeypatch):
    group = {"id": "rg-1", "title": "Dookie", "first_release_date": "1994-02-01"}
    track = {"position": 7, "count": 14, "disc": 1, "recording": "rec-1", "artists": [], "title": "Basket Case"}
    item, result = _recheck(monkeypatch, home=(group, {"id": "rel-1"}, track))
    assert result["status"] == "identified" and item.album == "Dookie" and item.track == 7
    assert item.length == 181.03
