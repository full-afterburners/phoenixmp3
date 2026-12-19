# sound_measuring.shape: each song's barcode (SLICES slices of notes, clarity and loudness) and the shape numbers
# the playlist tools use (how much the loudness swings, whether it builds, quiet start, fade-out, liveliest part).
import sqlite3

import numpy as np
import pytest

from sound_measuring import fields, shape

SR = shape.SR


def _tone(seconds, hz=440.0, level=0.3):
    t = np.arange(int(seconds * SR)) / SR
    return (level * np.sin(2 * np.pi * hz * t)).astype(np.float32)


def _measure(y, block=None):
    m = shape.Meter()
    for a in range(0, len(y), block or len(y)):
        m.feed(y[a:a + (block or len(y))])
    return m.result()


def test_a_strip_is_three_bytes_a_slice():
    strip, _ = _measure(_tone(60))
    assert len(strip) == 3 * shape.SLICES


def test_blocks_give_the_same_barcode():
    rng = np.random.default_rng(2)
    y = (_tone(40) * (1 + rng.normal(0, .3, int(40 * SR)))).astype(np.float32)
    whole = _measure(y)
    for block in (1000, 4097, 65536):
        assert _measure(y, block) == whole


def test_a_short_song_still_fills_every_slice():
    strip, _ = _measure(_tone(8))           # fewer frames than slices
    assert len(strip) == 3 * shape.SLICES
    assert min(strip[2::3]) > 0             # every slice has the tone's loudness


def test_less_than_a_frame_is_refused():
    with pytest.raises(ValueError):
        _measure(_tone(0.1))


def test_loud_half_then_quiet_half():
    y = np.concatenate([_tone(30, level=.5), _tone(30, level=.02)])
    strip, s = _measure(y)
    loud = np.frombuffer(strip, np.uint8)[2::3]
    assert loud[:70].mean() > loud[-70:].mean() + 100
    assert s[fields.SHAPE_BUILD] < -10       # it winds down
    assert s[fields.SHAPE_OUTRO] < -5         # and the end is quiet
    assert s[fields.SHAPE_LIVELY] < 0.5       # the liveliest part is early


def test_a_build_up():
    y = np.concatenate([_tone(20, level=.02), _tone(20, level=.1), _tone(20, level=.5)])
    _, s = _measure(y)
    assert s[fields.SHAPE_BUILD] > 10
    assert s[fields.SHAPE_INTRO] < -5         # a quiet start
    assert s[fields.SHAPE_LIVELY] > 0.6


def test_steady_swings_less_than_dramatic():
    steady = _measure(_tone(60))[1]
    drama = _measure(np.concatenate([_tone(15, level=.5), _tone(15, level=.01)] * 2))[1]
    assert steady[fields.SHAPE_SWING] < 1 < drama[fields.SHAPE_SWING]
    assert steady[fields.SHAPE_RANGE] < 1 < drama[fields.SHAPE_RANGE]


def test_notes_a_fifth_apart_get_neighbouring_colours():
    hue = lambda hz: int(np.median(np.frombuffer(_measure(_tone(20, hz))[0], np.uint8)[0::3]))  # noqa: E731
    c, g, fsharp = hue(261.63), hue(392.0), hue(369.99)
    gap = lambda a, b: min(abs(a - b), 256 - abs(a - b))  # noqa: E731
    assert gap(c, g) < gap(c, fsharp)          # C-G are neighbours on the circle of fifths, C-F# are opposite
    assert gap(c, fsharp) > 100


def test_summary_fields_are_the_shape_fields():
    _, s = _measure(_tone(30))
    assert set(s) == set(fields.SHAPE)


def _library(path, stamps):
    """A library.db with songs 1..n and their fields.SHAPE_STAMP (None = no stamp)."""
    db = sqlite3.connect(path)
    db.execute("create table items (id integer primary key)")
    db.execute("create table item_attributes (id integer primary key, entity_id integer, key text, value text)")
    for i, st in enumerate(stamps, 1):
        db.execute("insert into items (id) values (?)", (i,))
        if st is not None:
            db.execute("insert into item_attributes (entity_id, key, value) values (?, ?, ?)", (i, fields.SHAPE_STAMP, st))
    db.commit()
    db.close()


@pytest.fixture
def where(tmp_path, monkeypatch):
    from app_backend import appdata
    monkeypatch.setattr(shape, "DB", tmp_path / "barcodes.db")
    monkeypatch.setattr(appdata, "LIBRARY_DB", tmp_path / "library.db")
    return tmp_path


def test_store_keeps_strips_and_drops_songs_gone(where):
    with shape.store() as db:
        shape.save(db, 1, "s1", b"\x01" * 480)
        shape.save(db, 2, "s2", b"\x02" * 480)
        shape.save(db, 1, "s1b", b"\x03" * 480)   # measured again: replaced
        assert shape.stored(db) == {1: "s1b", 2: "s2"}
        shape.keep_only(db, {2, 5})
        assert shape.stored(db) == {2: "s2"}


def test_a_strip_counts_only_for_the_song_it_was_measured_from(where):
    # library 2 has another song under id 2 (a fresh library, a restore, a replaced file): its strip isn't shown
    _library(where / "library.db", ["s1", "other", None])
    with shape.store() as db:
        for i in (1, 2, 3):
            shape.save(db, i, f"s{i}", b"\x00" * 480)
    got = shape.strips([1, 2, 3, 9])
    assert list(got) == [1] and len(got[1]) == 640   # base64 of 480 bytes


def test_strips_without_a_store(where):
    _library(where / "library.db", ["s1"])
    assert shape.strips([1]) == {}
    assert not (where / "barcodes.db").exists()      # reading never creates it


def test_strips_ask_for_many_ids(where):
    _library(where / "library.db", [f"s{i}" for i in range(1, 2001)])
    with shape.store() as db:
        for i in range(1, 2001):
            shape.save(db, i, f"s{i}", b"\x00" * 480)
    assert len(shape.strips(list(range(1, 2001)))) == 2000   # more ids than sqlite takes in one query
