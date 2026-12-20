# Synced playlists kept as playlists vs used only for downloading (myplaylists.songs_only / set_keep, which files a
# job writes: downloadrun._with_files / _first_step), and deleting a playlist with or without its songs
# (playlists.playlistdelete). The user's rules, 2026-12-19: each synced playlist says what it's for; deleting can
# take its songs too, but songs also in another playlist stay. Temp files only; nothing real is read or written.
import pytest

import core
from app_backend import appsettings, downloadrun
from playlists import localplaylists, myplaylists, playlistdelete

A = "https://music.youtube.com/playlist?list=PLaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
B = "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
C = "https://www.youtube.com/playlist?list=PLcccccccccccccccccccccccccccccccc"


@pytest.fixture
def saved(tmp_path, monkeypatch):
    """playlists.txt with A, B and C, and a settings.json of our own."""
    pl = tmp_path / "playlists.txt"
    pl.write_text(f"# Gym\n{A}\n\n{B}\n\n{C}\n", encoding="utf-8")
    settings = {}
    monkeypatch.setattr(myplaylists.installdir, "playlists_file", lambda: pl)
    monkeypatch.setattr(myplaylists, "TITLES", tmp_path / "titles.json")
    monkeypatch.setattr(core, "load_settings", lambda: dict(settings))
    monkeypatch.setattr(core, "save_settings", lambda s: settings.update(s))
    return settings


def test_older_settings_follow_the_one_switch_they_had(saved):
    saved["playlist_files"] = True
    assert all(p["keep"] for p in myplaylists.read())
    saved["playlist_files"] = False
    assert not any(p["keep"] for p in myplaylists.read())   # no files before: every one was only for downloading


def test_each_playlist_keeps_its_own_choice(saved):
    saved["playlist_files"] = True
    myplaylists.set_keep(B, False)
    assert {p["url"]: p["keep"] for p in myplaylists.read()} == {A: True, B: False, C: True}
    saved["playlist_files"] = False   # the old switch no longer decides once a choice was made
    assert {p["url"]: p["keep"] for p in myplaylists.read()} == {A: True, B: False, C: True}
    myplaylists.set_keep(B, True)
    assert all(p["keep"] for p in myplaylists.read())


def test_adding_saves_its_choice_and_removing_forgets_it(saved):
    url = "https://www.youtube.com/playlist?list=PLdddddddddddddddddddddddddddddddd"
    myplaylists.add(url, "Discover", keep=False)
    assert next(p for p in myplaylists.read() if p["url"] == url)["keep"] is False
    myplaylists.remove(url)
    assert url not in saved["playlists_songs_only"]


def test_keep_refuses_unknown_playlists_and_bad_values(saved):
    with pytest.raises(ValueError, match="isn't in Synced"):
        myplaylists.set_keep("https://www.youtube.com/playlist?list=PLnope", True)
    with pytest.raises(ValueError, match="keep it as a playlist"):
        myplaylists.set_keep(A, "yes")
    with pytest.raises(ValueError, match="keep it as a playlist"):
        myplaylists.add(C.replace("ccc", "eee"), "", keep=None)


def test_set_songs_only_saves_a_sorted_list(saved):
    appsettings.set_songs_only({B, A, 3})
    assert saved["playlists_songs_only"] == sorted([A, B])


# ---- which playlist files a job writes ----

def test_an_update_writes_files_only_for_playlists_kept_as_playlists():
    s = {"playlists_songs_only": [B]}
    plists = [{"title": "Gym", "ids": [], "url": A}, {"title": "Weekly", "ids": [], "url": B}]
    assert downloadrun._with_files({"kind": "playlists"}, plists, s) == plists[:1]
    assert downloadrun._with_files({"kind": "service", "synced": True}, plists[1:], s) == []
    assert downloadrun._with_files({"kind": "links"}, plists, s) == plists   # a pasted playlist link: always
    assert downloadrun._with_files({"kind": "playlists"}, None, s) == []


def test_the_playlist_files_step_is_skipped_when_none_is_kept():
    job = {"kind": "playlists", "urls": [B]}
    assert downloadrun._first_step("lists", "Lists", job, {"playlists_songs_only": [B]})["state"] == "skipped"
    assert downloadrun._first_step("lists", "Lists", job, {"playlists_songs_only": []})["state"] == "waiting"
    pasted = {"kind": "links", "urls": [A]}
    assert downloadrun._first_step("lists", "Lists", pasted, {"playlists_songs_only": [A]})["state"] == "waiting"


# ---- deleting a playlist ----

@pytest.fixture
def lib(tmp_path, monkeypatch):
    """Playlist files Gym (synced, A) = songs 1 2 3, Mine = 3 4; a synced playlist C used only for
    downloading (no file) that lists videos v5 v6 vX (vX isn't in the library)."""
    folder = tmp_path / "Playlists"
    folder.mkdir()
    files = {"Gym": [1, 2, 3], "Mine": [3, 4]}
    for n in files:
        (folder / f"{n}.m3u8").write_text("#EXTM3U\n", encoding="utf-8")
    synced = [{"name": "Gym", "url": A, "named": True, "keep": True},
              {"name": "Weekly", "url": C, "named": False, "keep": False}]
    calls = {"songs": [], "bin": [], "removed": []}
    monkeypatch.setattr(localplaylists, "folder", lambda: folder)
    monkeypatch.setattr(localplaylists, "list_all", lambda: [{"name": n} for n in files if (folder / f"{n}.m3u8").exists()])
    monkeypatch.setattr(localplaylists, "read", lambda n: {"ids": files[n]})
    monkeypatch.setattr(localplaylists, "membership", lambda: {
        str(i): [n for n, ids in files.items() if i in ids and (folder / f"{n}.m3u8").exists()] for i in range(1, 7)})
    monkeypatch.setattr(myplaylists, "read", lambda: synced)
    monkeypatch.setattr(myplaylists, "_titles", lambda: {})
    monkeypatch.setattr(myplaylists, "remove", lambda url: calls["removed"].append(url))
    monkeypatch.setattr(playlistdelete, "_listed", lambda url: ["v5", "v6", "vX"])
    monkeypatch.setattr(playlistdelete, "_video_index", lambda: {"v5": 5, "v6": 6})
    monkeypatch.setattr(playlistdelete.librarydelete, "delete", lambda ids: calls["songs"].append(ids) or {"deleted": len(ids), "failed": []})
    monkeypatch.setattr(playlistdelete.librarydelete, "to_recycle_bin", lambda p: calls["bin"].append(p.name) or p.unlink())
    return calls


def test_plan_keeps_songs_that_are_in_another_playlist(lib):
    p = playlistdelete.plan({"file": "Gym"})
    assert (p["url"], p["file"], p["songs"], p["kept"], p["deletes"]) == (A, "Gym", 3, 1, [1, 2])


def test_a_synced_card_finds_its_file_by_name(lib):
    assert playlistdelete.plan({"url": A})["file"] == "Gym"


def test_a_download_only_playlist_finds_its_songs_from_its_list(lib):
    p = playlistdelete.plan({"url": C})
    assert (p["file"], p["songs"], p["deletes"]) == (None, 2, [5, 6])


def test_deleting_just_the_playlist_leaves_every_song(lib):
    r = playlistdelete.delete({"url": A}, False)
    assert lib == {"songs": [], "bin": ["Gym.m3u8"], "removed": [A]}
    assert r["deleted"] == 0


def test_deleting_with_songs_spares_the_shared_ones(lib):
    r = playlistdelete.delete({"file": "Gym"}, True)
    assert lib["songs"] == [[1, 2]] and lib["bin"] == ["Gym.m3u8"] and lib["removed"] == [A]
    assert (r["deleted"], r["kept"]) == (2, 1)


def test_your_own_playlist_file_is_deleted_without_touching_synced_ones(lib):
    playlistdelete.delete({"file": "Mine"}, True)
    assert lib == {"songs": [[4]], "bin": ["Mine.m3u8"], "removed": []}   # song 3 is also in Gym


def test_delete_refuses_bad_targets(lib):
    for bad in (None, {}, {"url": 5}, {"file": "Nope"}, {"url": "https://www.youtube.com/playlist?list=PLx"}):
        with pytest.raises(ValueError):
            playlistdelete.plan(bad)
    with pytest.raises(ValueError, match="songs too"):
        playlistdelete.delete({"file": "Gym"}, "yes")


def test_switching_to_download_only_drops_just_the_file(lib):
    assert playlistdelete.drop_file(A) == "Gym"
    assert lib == {"songs": [], "bin": ["Gym.m3u8"], "removed": []}   # still synced, songs untouched
    assert playlistdelete.drop_file(C) is None   # no file to drop
