# sound_measuring.table and sound_measuring.playlist: the ranked table every feature reads (sound + tags per song) and the playlist model on top
# (suggestions, misfits, sure, recipe words). Model tests use a made-up table; the reader uses a temp library.
import json
import sqlite3

import numpy as np
import pytest

from app_backend import appdata
from sound_measuring import fields, tags
from sound_measuring import listen as soundtags
from sound_measuring import playlist as sm
from sound_measuring import table as tb

N = 400
ELECTRONIC = tb.COLUMNS.index("sound_electronic")
ACOUSTIC = tb.COLUMNS.index("sound_acoustic")


def _table(n=N, measured=None, tagged=None, seed=0):
    rng = np.random.default_rng(seed)
    # the shape columns stay 0 (shapes not measured yet), so the random draw is the one these tests were written on:
    # the misfit test below holds for this seed, not every seed (in a table of pure noise the planted song comes
    # first in 9 of 20 seeds and within the 3 the page shows in 13 of 20, with or without shape columns)
    sound = np.zeros((n, len(tb.COLUMNS)))
    sound[:, :tb.SHAPE0] = tb.rank_z_columns(rng.normal(size=(n, tb.SHAPE0)))
    tag_cols = tb.rank_z_columns(rng.normal(size=(n, tags.DIMS)))
    return tb.Table(ids=np.arange(1, n + 1), sound=sound.astype(np.float16), tags=tag_cols.astype(np.float16),
                    measured=np.ones(n, bool) if measured is None else measured,
                    tagged=np.ones(n, bool) if tagged is None else tagged,
                    classes=[f"class {k}" for k in range(soundtags.N_CLS)], sig="test")


def _electronic_playlist(t, size=25):
    """The most electronic songs that aren't acoustic: a playlist built on one measurement."""
    order = np.argsort(-t.sound[:, ELECTRONIC].astype(float))
    return [int(t.ids[i]) for i in order[:size * 2] if t.sound[i, ACOUSTIC] < 0.5][:size]


# ---- ranking ----
def test_rank_z_spreads_evenly_and_ties_share():
    r = tb.rank_z(np.array([5.0, 1.0, 3.0, 3.0, 9.0]))
    assert r[1] == pytest.approx(-1.7) and r[4] == pytest.approx(1.7)
    assert r[2] == r[3]                                   # ties share a rank
    assert r[0] > r[2] > r[1]


def test_rank_z_of_one_or_none():
    assert tb.rank_z(np.array([4.0])).tolist() == [0.0]
    assert tb.rank_z(np.array([])).shape == (0,)


# ---- the model ----
def test_fit_separates_a_clear_case():
    rng = np.random.default_rng(1)
    X = rng.normal(size=(300, 4))
    y = (X[:, 2] > 0.5).astype(float)
    w = sm.fit(X, y)
    assert sm.auc(X @ w[:-1] + w[-1], y) > 0.97
    assert abs(w[2]) == max(abs(w[:-1]))


def test_auc():
    assert sm.auc(np.array([3.0, 2.0, 1.0]), np.array([1.0, 0.0, 0.0])) == 1.0
    assert sm.auc(np.array([1.0, 2.0]), np.array([1.0, 0.0])) == 0.0


def test_answer_suggests_more_of_what_the_playlist_is():
    t = _table()
    pl = _electronic_playlist(t)
    a = sm.answer(pl, t)
    assert a["mode"] == "sound+tags" and a["measured"] == a["of"] == len(pl)
    top = [i for i, _ in a["suggest"][:20]]
    assert not set(top) & set(pl)
    # suggestions lean electronic too: the library averages 0 and a random 20 songs vary by about 0.22
    # (the other 136 columns are noise here, so the model can't be perfect)
    assert np.mean([t.sound[i - 1, ELECTRONIC] for i in top]) > 0.45
    assert a["sure"] > 0.8
    assert a["words"]["leans"][0][0] == "electronic"


def test_a_planted_odd_song_is_the_first_misfit():
    t = _table()
    pl = _electronic_playlist(t, 24)
    odd = int(t.ids[int(np.argmin(t.sound[:, ELECTRONIC].astype(float)))])
    a = sm.answer(pl + [odd], t)
    assert a["misfits"][0][0] == odd
    # a misfit = held out, it would sit below MISFIT_PLACE among the library's others (a place is 0-1)
    assert all(0 <= p < sm.MISFIT_PLACE for _, p in a["misfits"])
    assert len(a["misfits"]) <= len(pl) // 2          # most of a clear playlist's own songs aren't flagged


def test_skips_push_songs_like_them_down():
    t = _table()
    pl = _electronic_playlist(t)
    bright = tb.COLUMNS.index("sound_bright")
    first = sm.answer(pl, t)
    # the user turns down the bright ones among the first suggestions
    skips = [i for i, _ in first["suggest"][:40] if t.sound[i - 1, bright] > 0.3][:8]
    assert len(skips) >= 4
    after = sm.answer(pl, t, skips=skips)
    top = lambda a: [i for i, _ in a["suggest"][:20]]
    assert not set(top(after)) & set(skips)
    assert np.mean([t.sound[i - 1, bright] for i in top(after)]) < np.mean([t.sound[i - 1, bright] for i in top(first)])


def test_a_skipped_song_that_is_in_the_playlist_counts_as_in_it():
    t = _table()
    pl = _electronic_playlist(t)
    assert sm.answer(pl, t, skips=pl[:3]) == sm.answer(pl, t)


def test_excluded_songs_are_never_suggested():
    t = _table()
    pl = _electronic_playlist(t)
    shown = [i for i, _ in sm.answer(pl, t)["suggest"][:8]]
    assert not set(i for i, _ in sm.answer(pl, t, exclude=shown)["suggest"]) & set(shown)


def test_under_three_songs_the_nearest_in_the_table_come_first():
    t = _table()
    a = sm.answer([5], t)
    X = np.hstack([t.sound, t.tags]).astype(float)
    d = ((X - X[4]) ** 2).sum(1)
    d[4] = np.inf
    assert a["mode"] == "near" and a["suggest"][0][0] == int(np.argmin(d)) + 1
    assert all(i != 5 for i, _ in a["suggest"]) and a["misfits"] == [] and a["sure"] is None


def test_under_three_songs_skips_push_away_too():
    t = _table()
    near = [i for i, _ in sm.answer([5], t)["suggest"][:8]]
    skipped, shown = sm.answer([5], t, skips=near), sm.answer([5], t, exclude=near)
    assert not set(i for i, _ in skipped["suggest"]) & set(near)
    X = np.hstack([t.sound, t.tags]).astype(float)
    away = X[[i - 1 for i in near]].mean(0)
    gap = lambda a: np.mean([((X[i - 1] - away) ** 2).sum() for i, _ in a["suggest"][:8]])
    assert gap(skipped) > gap(shown)      # turned down: the next 8 move away from them; only shown: they don't


def test_the_refill_floor_sits_below_most_of_the_playlist():
    t = _table()
    a = sm.answer(_electronic_playlist(t), t)
    scores = [z for _, z in a["suggest"]]
    assert a["floor"] is not None
    assert scores[0] > a["floor"] > scores[-1]          # some suggestions fit as well as the playlist's weakest, not all


def test_judge_false_skips_the_held_out_rounds():
    t = _table()
    pl = _electronic_playlist(t)
    a, b = sm.answer(pl, t), sm.answer(pl, t, judge=False)
    assert b["suggest"] == a["suggest"] and b["misfits"] == [] and b["sure"] is None and b["floor"] is None


def test_the_ranking_is_long_enough_for_the_page_to_filter(monkeypatch):
    monkeypatch.setattr(sm, "RANK_TOP", 50)
    t = _table()
    a = sm.answer(_electronic_playlist(t), t)
    assert len(a["suggest"]) == 50
    assert [z for _, z in a["suggest"]] == sorted((z for _, z in a["suggest"]), reverse=True)


def test_same_answer_twice():
    t = _table()
    pl = _electronic_playlist(t)
    assert sm.answer(pl, t) == sm.answer(list(reversed(pl)), t)


def test_others_are_sampled_the_same_way_each_time(monkeypatch):
    monkeypatch.setattr(sm, "MAX_OTHERS", 100)
    t = _table()
    pl = _electronic_playlist(t)
    first = sm.answer(pl, t)
    assert first == sm.answer(pl, t)
    assert first["suggest"]


def test_modes_follow_what_is_measured():
    measured = np.zeros(N, bool)
    measured[:2] = True
    t = _table(measured=measured)
    assert sm.answer([1, 2, 3, 4], t)["mode"] == "tags"                  # 2 measured: tags alone
    assert sm.answer([1, 2, 3, 4], t)["measured"] == 2
    t2 = _table(measured=measured, tagged=np.zeros(N, bool))
    assert sm.answer([1, 2, 3, 4], t2)["mode"] == "fallback"           # nothing to learn from
    assert sm.answer([1, 2], _table())["mode"] == "near"                # under 3 songs: nearest in the table
    assert sm.answer([], _table())["mode"] == "fallback"                # no songs at all


def test_tags_mode_never_suggests_untagged_songs():
    measured = np.zeros(N, bool)
    tagged = np.ones(N, bool)
    tagged[200:] = False
    a = sm.answer(list(range(1, 30)), _table(measured=measured, tagged=tagged))
    assert a["mode"] == "tags" and all(i <= 200 for i, _ in a["suggest"])


def test_unknown_ids_are_ignored_and_bad_input_refused():
    t = _table()
    pl = _electronic_playlist(t)
    assert sm.answer(pl + [999999], t)["of"] == len(pl)
    for bad in (None, "1,2", [1, "2"], [True, 2], list(range(sm.MAX_IDS + 1))):
        with pytest.raises(ValueError):
            sm.answer(bad, t)
        with pytest.raises(ValueError):
            sm.answer(pl, t, skips=bad)
        with pytest.raises(ValueError):
            sm.answer(pl, t, exclude=bad)


def test_a_playlist_of_the_whole_library_has_nothing_to_learn_against():
    t = _table(n=50)
    assert sm.answer([int(i) for i in t.ids], t)["mode"] == "fallback"


def test_few_members_still_answer_without_misfits():
    t = _table()
    a = sm.answer(_electronic_playlist(t, 4), t)
    assert a["mode"] == "sound+tags" and a["suggest"] and a["misfits"] == [] and a["sure"] is None


# ---- reading the table from the library ----
def _library(path, songs):
    db = sqlite3.connect(path)
    db.execute("create table items (id integer primary key, title text, artist text, path blob, length real)")
    db.execute("create table item_attributes (id integer primary key, entity_id integer, key text, value text)")
    for i, attrs in songs.items():
        db.execute("insert into items (id, title, artist, path, length) values (?, ?, ?, ?, ?)", (i, f"t{i}", f"a{i % 7}", b"x", 180.0 + i))
        for k, v in attrs.items():
            db.execute("insert into item_attributes (entity_id, key, value) values (?, ?, ?)", (i, k, v))
    db.commit()
    db.close()


def _heard(i, rng):
    out = {"sound_heard_of": json.dumps([soundtags.VERSION, "x", 180]), "sound_of": json.dumps([1, "x", 180]),
           "sound_fp": soundtags.pack(rng.normal(size=soundtags.N_FP)), "sound_cls": soundtags.pack(rng.random(soundtags.N_CLS)),
           "sound_flat": str(rng.random()), "sound_sub": str(rng.random()),
           "lastfm_track": json.dumps(["rock", "indie"] if i % 2 else ["electronic", "house"])}
    for k in fields.BASIC + fields.HEARD:
        out[k] = str(rng.random())
    return out


@pytest.fixture
def library(tmp_path, monkeypatch):
    rng = np.random.default_rng(3)
    songs = {i: _heard(i, rng) for i in range(1, 41)}
    songs[41] = {**_heard(41, rng), "sound_fp": "h1:broken"}               # a broken packed field
    songs[42] = {k: v for k, v in _heard(42, rng).items() if k not in ("sound_fp", "sound_cls")}   # heard by version 1
    songs[43] = {"lastfm_track": json.dumps(["rock"])}                     # never measured
    path = tmp_path / "library.db"
    _library(path, songs)
    monkeypatch.setattr(appdata, "LIBRARY_DB", path)
    monkeypatch.setattr(tb, "CACHE", tmp_path / "soundmodel.npz")
    tb.forget()
    return path


def test_shape_columns_are_optional(tmp_path, monkeypatch):
    # songs measured before shapes existed (or whose shape couldn't be read) stay measured; their shape columns sit in
    # the middle (0) while songs with a shape are ranked among themselves
    from sound_measuring import shape
    rng = np.random.default_rng(4)
    songs = {i: _heard(i, rng) for i in range(1, 31)}
    for i in range(1, 21):
        songs[i][fields.SHAPE_STAMP] = json.dumps([shape.VERSION, "x", 180])
        for k in fields.SHAPE:
            songs[i][k] = str(rng.normal())
    songs[21][fields.SHAPE_STAMP] = json.dumps([shape.VERSION - 1, "x", 180])   # an older shape: not used
    songs[21][fields.SHAPE_SWING] = "5"
    path = tmp_path / "library.db"
    _library(path, songs)
    monkeypatch.setattr(appdata, "LIBRARY_DB", path)
    monkeypatch.setattr(tb, "CACHE", tmp_path / "soundmodel.npz")
    tb.forget()
    t = tb.matrix()
    cols = [tb.COLUMNS.index(k) for k in tb.SHAPE_COLUMNS]
    assert t.measured.all()
    with_shape = t.sound[:20][:, cols].astype(float)
    assert np.allclose(t.sound[20:][:, cols].astype(float), 0)
    assert with_shape.min() == pytest.approx(-1.7, abs=.01) and with_shape.max() == pytest.approx(1.7, abs=.01)
    assert fields.SHAPE_LIVELY not in tb.SHAPE_COLUMNS   # where the loudest part sits says nothing about the sound
    tb.forget()


def test_the_table_reads_the_library(library):
    t = tb.matrix()
    assert t.ids.tolist() == list(range(1, 44))
    assert t.measured.tolist() == [True] * 40 + [False] * 3
    assert t.sound.shape == (43, len(tb.COLUMNS)) and t.tags.shape[0] == 43
    assert float(np.abs(t.sound[t.measured]).max()) <= 1.7 + 1e-3
    assert not t.sound[~t.measured].any()                                 # unmeasured rows stay empty
    assert t.tagged.all()


def test_the_table_is_cached_until_the_library_changes(library, monkeypatch):
    built = []
    real = tb.build_table
    monkeypatch.setattr(tb, "build_table", lambda sig: built.append(sig) or real(sig))
    monkeypatch.setattr(tb, "signature", lambda: "one")
    tb.matrix()
    tb.matrix()
    tb.forget()                                                           # a new app start: read from the disk cache
    tb.matrix()
    assert built == ["one"]
    monkeypatch.setattr(tb, "signature", lambda: "two")
    tb.matrix()
    assert built == ["one", "two"]


def test_an_empty_library(tmp_path, monkeypatch):
    monkeypatch.setattr(appdata, "LIBRARY_DB", tmp_path / "missing.db")
    monkeypatch.setattr(tb, "CACHE", tmp_path / "soundmodel.npz")
    tb.forget()
    t = tb.matrix()
    assert len(t.ids) == 0
    assert sm.answer([1, 2, 3], t)["mode"] == "fallback"


def test_no_steady_words_from_a_handful_of_songs():
    t = _table()
    assert sm.answer(_electronic_playlist(t, 4), t)["words"]["steady"] == []


def _rewrite_stamp(path, eid, version):
    """What beets does when it stores a song: the field's row is replaced (a new row id), same length."""
    db = sqlite3.connect(path)
    old = db.execute("select value from item_attributes where entity_id = ? and key = 'sound_heard_of'", (eid,)).fetchone()[0]
    st = json.loads(old)
    st[0] = version
    db.execute("delete from item_attributes where entity_id = ? and key = 'sound_heard_of'", (eid,))
    db.execute("insert into item_attributes (entity_id, key, value) values (?, 'sound_heard_of', ?)", (eid, json.dumps(st)))
    db.commit()
    db.close()


def test_the_signature_notices_a_version_change_of_the_same_length(library):
    from playlists import playlistmap
    before, map_before = tb.signature(), playlistmap.signature()
    _rewrite_stamp(library, 5, soundtags.VERSION + 1)                 # "[2, ...]" -> "[3, ...]": same length
    assert tb.signature() != before
    assert playlistmap.signature() != map_before                      # the map must rebuild too
