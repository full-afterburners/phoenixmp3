# playlists.localplaylists: the Builder's playlist files. add() appends songs to one of your own playlists (never a
# synced one, never twice, keeping every line already there); membership() says which playlists each song is in.
# A temp Playlists folder and a made-up library; nothing real is read or written.
import pytest

from playlists import localplaylists as lp


@pytest.fixture
def lib(tmp_path, monkeypatch):
    music = tmp_path / "music"
    (music / "Playlists").mkdir(parents=True)
    songs = {k: (music / f"Song {k}.mp3", 200 + k, f"Artist {k}", f"Title {k}") for k in range(1, 7)}
    for p, *_ in songs.values():
        p.write_bytes(b"")
    by_path = {lp.os.path.normcase(lp.os.path.abspath(p)): k for k, (p, *_) in songs.items()}
    monkeypatch.setattr(lp, "folder", lambda: music / "Playlists")
    monkeypatch.setattr(lp, "_library_paths", lambda: (by_path, songs))
    monkeypatch.setattr(lp, "_synced_names", lambda: {"synced one"})
    return music / "Playlists"


def test_add_appends_new_songs_and_skips_ones_already_there(lib):
    lp.save("Road Trip", [1, 2])
    r = lp.add("Road Trip", [2, 3, 4, 3])
    assert r == {"name": "Road Trip", "added": 2, "already": 1}
    assert lp.read("Road Trip")["ids"] == [1, 2, 3, 4]


def test_add_keeps_lines_it_does_not_know(lib):
    f = lib / "Mine.m3u8"
    f.write_text("#EXTM3U\n#EXTINF:100,Gone - Song\n../Gone.mp3\n../Song 1.mp3\n", encoding="utf-8")
    lp.add("Mine", [5])
    text = f.read_text(encoding="utf-8")
    assert "../Gone.mp3" in text and "#EXTINF:100,Gone - Song" in text
    assert text.splitlines()[-1] == "../Song 5.mp3"
    assert lp.read("Mine") == {"name": "Mine", "ids": [1, 5], "missing": 1, "synced": False}


def test_add_refuses_synced_missing_and_bad_input(lib):
    (lib / "synced one.m3u8").write_text("#EXTM3U\n", encoding="utf-8")
    with pytest.raises(ValueError, match="synced"):
        lp.add("synced one", [1])
    with pytest.raises(ValueError, match="isn't there"):
        lp.add("Nope", [1])
    lp.save("Ok", [1])
    for bad in ([], None, [True], ["1"]):
        with pytest.raises(ValueError):
            lp.add("Ok", bad)


def test_add_of_songs_all_there_already_changes_nothing(lib):
    lp.save("Same", [1, 2])
    before = (lib / "Same.m3u8").read_bytes()
    assert lp.add("Same", [2, 1]) == {"name": "Same", "added": 0, "already": 2}
    assert (lib / "Same.m3u8").read_bytes() == before


def test_membership_lists_every_playlist_a_song_is_in(lib):
    lp.save("A", [1, 2])
    lp.save("B", [2, 3])
    (lib / "synced one.m3u8").write_text("#EXTM3U\n../Song 4.mp3\n", encoding="utf-8")
    m = lp.membership()
    assert m == {"1": ["A"], "2": ["A", "B"], "3": ["B"], "4": ["synced one"]}


def test_membership_without_a_playlists_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(lp, "folder", lambda: tmp_path / "none")
    assert lp.membership() == {}


def test_add_knows_songs_written_as_file_urls_by_other_players(lib):
    # foobar2000, VLC and MusicBee can write file:/// lines with %20 for spaces: those songs are already there
    f = lib / "Theirs.m3u8"
    url = (lib.parent / "Song 1.mp3").resolve().as_uri()
    assert "%20" in url
    f.write_text(f"#EXTM3U\n{url}\n", encoding="utf-8")
    assert lp.add("Theirs", [1, 2]) == {"name": "Theirs", "added": 1, "already": 1}
    assert lp.read("Theirs")["ids"] == [1, 2]
    assert lp.membership()["1"] == ["Theirs"]


def test_two_adds_at_once_both_land_once(lib, monkeypatch):
    # pywebview runs each call on its own thread: a double click mustn't lose an add or write a song twice
    import threading
    lp.save("Busy", [1])
    real, gate = lp._lines, threading.Barrier(2, timeout=2)

    def slow_lines(path):
        out = real(path)
        try:
            gate.wait()   # both calls have read the file before either writes, unless add() holds a lock
        except threading.BrokenBarrierError:
            pass
        return out
    monkeypatch.setattr(lp, "_lines", slow_lines)
    results = []
    calls = [threading.Thread(target=lambda ids=ids: results.append(lp.add("Busy", ids))) for ids in ([2, 3], [3, 4])]
    for t in calls:
        t.start()
    for t in calls:
        t.join()
    monkeypatch.setattr(lp, "_lines", real)
    assert lp.read("Busy")["ids"] == [1, 2, 3, 4] or lp.read("Busy")["ids"] == [1, 3, 4, 2]
