# Spotify / Apple Music playlists in Synced Playlists: which links can be saved, how Update
# splits saved links into jobs, and how a remembered song list follows songs by name (not by
# place) when the playlist changes between updates.
import pytest

from music_finding import missedsongs
from playlists import myplaylists

SP_PLAYLIST = "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
SP_ALBUM = "https://open.spotify.com/album/37i9dQZF1DXcBWIGoYBM5M"
AM_PLAYLIST = "https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb"
YT_PLAYLIST = "https://music.youtube.com/playlist?list=PLxxxxxxxx"


def track(title, artist="A"):
    return {"title": title, "artist": artist, "credit": artist, "album": "", "length": 200}


@pytest.fixture
def lists(tmp_path, monkeypatch):
    monkeypatch.setattr(missedsongs, "LISTS", tmp_path / "service-lists.json")
    monkeypatch.setattr(missedsongs, "MISSED", tmp_path / "missed.json")
    return tmp_path


# ---------- which links Synced Playlists takes ----------

@pytest.mark.parametrize("url", [YT_PLAYLIST, SP_PLAYLIST, AM_PLAYLIST])
def test_playlist_links_are_accepted(url):
    assert myplaylists._check_url(url) == url


@pytest.mark.parametrize("url", [
    SP_ALBUM,                                             # an album doesn't change: nothing to sync
    "https://open.spotify.com/track/37i9dQZF1DXcBWIGoYBM5M",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",        # a single video
    SP_PLAYLIST + "\n# injected",                         # extra lines in playlists.txt
    "https://example.com/playlist?list=PL1",
])
def test_other_links_are_refused(url):
    with pytest.raises(ValueError):
        myplaylists._check_url(url)


def test_is_service_tells_the_kinds_apart():
    assert myplaylists.is_service(SP_PLAYLIST) and myplaylists.is_service(AM_PLAYLIST)
    assert not myplaylists.is_service(YT_PLAYLIST)


# ---------- Update: YouTube playlists in one job, each Spotify / Apple link its own ----------

def test_update_split_keeps_youtube_together_and_services_apart():
    jobs = myplaylists.update_jobs([YT_PLAYLIST, SP_PLAYLIST, YT_PLAYLIST + "2", AM_PLAYLIST])
    assert jobs == [{"kind": "playlists", "urls": [YT_PLAYLIST, YT_PLAYLIST + "2"]},
                    {"kind": "service", "url": SP_PLAYLIST, "synced": True},
                    {"kind": "service", "url": AM_PLAYLIST, "synced": True}]


def test_update_split_with_only_a_service_link_has_no_youtube_job():
    assert myplaylists.update_jobs([SP_PLAYLIST]) == [{"kind": "service", "url": SP_PLAYLIST, "synced": True}]


# ---------- the remembered list follows songs by name ----------

def test_remember_list_keeps_a_videos_song_when_the_playlist_shifts(lists):
    old = {"title": "L", "kind": "playlist", "service": "Spotify", "tracks": [track("One"), track("Two")]}
    missedsongs.remember_list(SP_PLAYLIST, old, {0: "vid1", 1: "vid2"})
    new = {**old, "tracks": [track("New"), track("One"), track("Two")]}   # a song added at the top
    ids = missedsongs.remember_list(SP_PLAYLIST, new, {0: "vidN"})
    assert ids == ["vidN", "vid1", "vid2"]


def test_remember_list_doesnt_lend_a_video_to_another_song_in_its_place(lists):
    old = {"title": "L", "kind": "playlist", "service": "Spotify", "tracks": [track("One")]}
    missedsongs.remember_list(SP_PLAYLIST, old, {0: "vid1"})
    ids = missedsongs.remember_list(SP_PLAYLIST, {**old, "tracks": [track("Other")]}, {})
    assert ids == [None]


def test_same_title_by_another_artist_is_another_song(lists):
    old = {"title": "L", "kind": "playlist", "service": "Spotify", "tracks": [track("Hello", "Adele")]}
    missedsongs.remember_list(SP_PLAYLIST, old, {0: "vid1"})
    ids = missedsongs.remember_list(SP_PLAYLIST, {**old, "tracks": [track("Hello", "Lionel Richie")]}, {})
    assert ids == [None]


def test_known_places_gives_remembered_videos_and_songs_waiting_in_look_again(lists):
    old = {"title": "L", "kind": "playlist", "service": "Spotify", "tracks": [track("One"), track("Lost"), track("Two")]}
    missedsongs.remember_list(SP_PLAYLIST, old, {0: "vid1", 2: "vid2"})
    missedsongs.add([{"key": f"service:{SP_PLAYLIST}:1", "title": "Lost", "artist": "A",
                      "origin": {"kind": "service", "url": SP_PLAYLIST, "i": 1}}])
    now = [track("Two"), track("Fresh"), track("Lost"), track("One")]
    videos, waiting = missedsongs.known_places(SP_PLAYLIST, now)
    assert videos == {0: "vid2", 3: "vid1"}
    assert waiting == {2}


def test_known_places_of_a_link_never_downloaded_is_empty(lists):
    assert missedsongs.known_places(SP_PLAYLIST, [track("One")]) == ({}, set())


def test_remember_list_moves_look_again_songs_to_their_new_place(lists):
    old = {"title": "L", "kind": "playlist", "service": "Spotify", "tracks": [track("Lost"), track("Gone")]}
    missedsongs.remember_list(SP_PLAYLIST, old, {})
    missedsongs.add([{"key": f"service:{SP_PLAYLIST}:{i}", "title": t, "artist": "A",
                      "origin": {"kind": "service", "url": SP_PLAYLIST, "i": i}} for i, t in enumerate(["Lost", "Gone"])])
    missedsongs.add([{"key": "album:r1:0", "title": "Lost", "artist": "A",
                      "origin": {"kind": "album", "release_id": "r1", "i": 0}}])
    missedsongs.remember_list(SP_PLAYLIST, {**old, "tracks": [track("New"), track("Lost")]}, {})
    by_title = {(x["origin"]["kind"], x["title"]): x for x in missedsongs.songs()}
    lost = by_title[("service", "Lost")]
    assert lost["origin"]["i"] == 1 and lost["key"] == f"service:{SP_PLAYLIST}:1"
    assert ("service", "Gone") not in by_title          # no longer in the playlist: off the list
    assert by_title[("album", "Lost")]["origin"]["i"] == 0   # other origins untouched
