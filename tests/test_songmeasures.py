"""songmeasures: a song's sound measurements as its standing in the library (0 = lowest, 1 = highest), for the
visualizer. Built from a temp library, never the live one."""
import json
import os
import sqlite3

import pytest

from app_backend import appdata, songmeasures


def make_db(path, songs):
    db = sqlite3.connect(path)
    db.execute("create table items (id integer primary key, title text, artist text, genres text, year integer)")
    db.execute("create table item_attributes (id integer primary key, entity_id integer, key text, value text)")
    for sid, attrs in songs.items():
        db.execute("insert into items values (?, ?, ?, ?, ?)", (sid, f"t{sid}", "a", "Rock\x00Blues", 1999))
        for k, v in attrs.items():
            db.execute("insert into item_attributes (entity_id, key, value) values (?, ?, ?)", (sid, k, v))
    db.commit()
    db.close()


@pytest.fixture
def lib(tmp_path, monkeypatch):
    path = tmp_path / "library.db"
    monkeypatch.setattr(appdata, "LIBRARY_DB", path)
    songmeasures.forget()
    yield path
    songmeasures.forget()


def test_ranks_go_from_lowest_to_highest(lib):
    make_db(lib, {1: {"sound_bpm": "80", "sound_energy": "-20"}, 2: {"sound_bpm": "120", "sound_energy": "-10"},
                  3: {"sound_bpm": "160", "sound_energy": "-5"}})
    assert songmeasures.measures(1)["rank"]["bpm"] == 0
    assert songmeasures.measures(2)["rank"]["bpm"] == 0.5
    assert songmeasures.measures(3)["rank"]["energy"] == 1


def test_raw_tempo_and_heard_sounds_come_along(lib):
    heard = json.dumps([["Piano", 0.03], ["Singing", 0.02]])
    make_db(lib, {7: {"sound_bpm": "96.5", "sound_heard": heard}})
    m = songmeasures.measures(7)
    assert m["bpm"] == 96.5
    assert m["heard"] == ["Piano", "Singing"]
    assert m["genre"] == "Rock" and m["year"] == 1999


def test_ties_share_a_rank_and_one_song_sits_in_the_middle(lib):
    make_db(lib, {1: {"sound_pulse": "0.5"}, 2: {"sound_pulse": "0.5"}, 3: {"sound_pulse": "0.9"}})
    assert songmeasures.measures(1)["rank"]["pulse"] == songmeasures.measures(2)["rank"]["pulse"]
    songmeasures.forget()
    make_db_one = lib.with_name("one.db")
    make_db(make_db_one, {5: {"sound_pulse": "0.2"}})
    appdata.LIBRARY_DB = make_db_one
    assert songmeasures.measures(5)["rank"]["pulse"] == 0.5


def test_unmeasured_fields_are_left_out_not_guessed(lib):
    make_db(lib, {1: {"sound_bpm": "100", "sound_vocal": "junk"}, 2: {"sound_bpm": "110"}})
    m = songmeasures.measures(2)
    assert "vocal" not in m["rank"] and "bpm" in m["rank"]
    assert "vocal" not in songmeasures.measures(1)["rank"]


def test_unknown_song_and_missing_library(lib, tmp_path):
    make_db(lib, {1: {"sound_bpm": "100"}})
    assert songmeasures.measures(99) is None
    appdata.LIBRARY_DB = tmp_path / "none.db"
    songmeasures.forget()
    assert songmeasures.measures(1) is None


def test_a_changed_library_is_read_again(lib):
    make_db(lib, {1: {"sound_bpm": "100"}, 2: {"sound_bpm": "200"}})
    assert songmeasures.measures(1)["rank"]["bpm"] == 0
    db = sqlite3.connect(lib)
    db.execute("insert into items values (3, 't3', 'a', '', 0)")
    db.execute("insert into item_attributes (entity_id, key, value) values (3, 'sound_bpm', '50')")
    db.commit()
    db.close()
    st = lib.stat()
    os.utime(lib, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))   # the same size can come back within a tick
    assert songmeasures.measures(1)["rank"]["bpm"] == 0.5


def test_a_big_library_is_ranked_against_an_even_sample(lib, monkeypatch):
    monkeypatch.setattr(songmeasures, "SAMPLE_SONGS", 10)
    make_db(lib, {i: {"sound_bpm": str(i)} for i in range(1, 101)})   # 100 songs, bpm = id
    assert abs(songmeasures.measures(50)["rank"]["bpm"] - 0.5) < 0.1
    assert songmeasures.measures(1)["rank"]["bpm"] == 0
    assert songmeasures.measures(100)["rank"]["bpm"] == 1
