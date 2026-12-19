# sound_measuring.table: everything measured, ready to use. Reads library.db read-only (appdata.open_db).
#  - matrix(): one row per song. 105 sound COLUMNS (sound_measuring.listen's 32 fingerprint directions and 60 class
#    scores, distortion, sub-bass, the 5 basic and 5 listening numbers, length), each ranked within the
#    library from -1.7 to 1.7 (ties share a rank: robust to skew and outliers, and every library is judged
#    against itself); beside them the 32-number tag summary (sound_measuring.tags), ranked the same way.
#    "measured" = heard by the current listen.VERSION with every number present (a broken packed field
#    counts as unmeasured and is logged); "tagged" = has a tag the summary knows. Cached in memory and in
#    cache/soundmodel.npz, rebuilt only when signature() changes (songs, tags or measurements).
#  - heard_counts(): how many songs were heard by this listening version, an older one, or never
#    (Preferences > Listen Again).
import hashlib
import json
import logging
import threading
from contextlib import closing
from dataclasses import dataclass

import numpy as np

from app_backend import appdata

from . import basic, fields, listen, tags

log = logging.getLogger(__name__)
CACHE = appdata.CACHE / "soundmodel.npz"
COLUMNS = ([f"fp{k}" for k in range(listen.N_FP)] + [f"cls{k}" for k in range(listen.N_CLS)]
           + [fields.FLAT, fields.SUB, *fields.BASIC, *fields.HEARD, "length"])
CLS0 = listen.N_FP              # first class column
_lock = threading.Lock()
_mem: "Table | None" = None


@dataclass(frozen=True, eq=False)
class Table:
    ids: np.ndarray        # library ids, ascending
    sound: np.ndarray      # (songs, COLUMNS) ranks, half precision; zeros where not measured
    tags: np.ndarray       # (songs, tags.DIMS) ranks; zeros where not tagged
    measured: np.ndarray   # bool
    tagged: np.ndarray     # bool
    classes: list          # names of the 60 class columns
    sig: str


def rank_z(x: np.ndarray) -> np.ndarray:
    """Ranks spread evenly over -1.7..1.7; equal values share their average rank."""
    n = len(x)
    if n < 2:
        return np.zeros(n)
    r = np.empty(n)
    r[np.argsort(x, kind="stable")] = np.arange(n)
    _, inv = np.unique(x, return_inverse=True)
    r = (np.bincount(inv, weights=r) / np.bincount(inv))[inv]
    return (r / (n - 1) - 0.5) * 3.4


def rank_z_columns(m: np.ndarray) -> np.ndarray:
    return np.column_stack([rank_z(m[:, j]) for j in range(m.shape[1])]) if m.size else np.zeros(m.shape)


def signature() -> str:
    """Changes whenever songs, their tags or their measurements change."""
    if not appdata.has_library():
        return "empty"
    with closing(appdata.open_db()) as db:
        a = db.execute("select count(*), coalesce(max(id), 0), coalesce(sum(id), 0) from items").fetchone()
        # sum(id): beets replaces a field's row whenever it stores it (a new row id), so a stamp rewritten
        # with the same length ("[1, ..." -> "[2, ...") still changes the signature
        b = db.execute("select count(*), coalesce(sum(length(value)), 0), coalesce(sum(id), 0) from item_attributes "
                       "where key in ('lastfm_key', 'open_tags_key', ?, ?)", (fields.BASIC_STAMP, fields.HEARD_STAMP)).fetchone()
    return hashlib.sha1(json.dumps([a, b, tags.DIMS, listen.VERSION, len(COLUMNS)]).encode()).hexdigest()[:16]


def _empty(sig: str, classes: list) -> Table:
    return Table(np.zeros(0, np.int64), np.zeros((0, len(COLUMNS)), np.float16), np.zeros((0, tags.DIMS), np.float16),
                 np.zeros(0, bool), np.zeros(0, bool), classes, sig)


def _classes() -> list:
    return [str(c) for c in np.load(listen.FP_TABLE)["classes"]] if listen.FP_TABLE.exists() else []


def build_table(sig: str) -> Table:
    """The table, read from library.db."""
    classes = _classes()
    if not appdata.has_library():
        return _empty(sig, classes)
    keys = (fields.HEARD_STAMP, fields.FP, fields.CLS, fields.FLAT, fields.SUB, *fields.BASIC, *fields.HEARD)
    with closing(appdata.open_db()) as db:
        items = db.execute("select id, length from items order by id").fetchall()
        attrs: dict = {}
        for eid, key, val in db.execute(f"select entity_id, key, value from item_attributes where key in ({','.join('?' * len(keys))})",
                                        keys):
            attrs.setdefault(eid, {})[key] = appdata.as_text(val)
    n = len(items)
    raw = np.zeros((n, len(COLUMNS)))
    measured = np.zeros(n, bool)
    broken = 0
    for r, (i, length) in enumerate(items):
        a = attrs.get(i, {})
        try:
            if json.loads(a.get(fields.HEARD_STAMP) or "[0]")[0] != listen.VERSION or not all(k in a for k in keys):
                continue
            raw[r, :CLS0] = listen.unpack(a[fields.FP], listen.N_FP)
            raw[r, CLS0:CLS0 + listen.N_CLS] = listen.unpack(a[fields.CLS], listen.N_CLS)
            raw[r, CLS0 + listen.N_CLS:-1] = [float(a[k]) for k in (fields.FLAT, fields.SUB, *fields.BASIC, *fields.HEARD)]
            raw[r, -1] = float(length or 0)
        except (ValueError, TypeError, IndexError):
            broken += 1
            continue
        measured[r] = True
    if broken:
        log.warning("sound table: %d songs with broken sound fields count as not measured", broken)
    sound = np.zeros_like(raw)
    if measured.any():
        sound[measured] = rank_z_columns(raw[measured])
    songs = tags.read_library()
    if [s["id"] for s in songs] != [i for i, _ in items]:
        raise RuntimeError("the library changed while the sound table was read")
    tag_cols = np.zeros((n, tags.DIMS))
    tagged = np.zeros(n, bool)
    if n >= 2:
        _, vocab, T = tags.tag_summary(songs)
        tagged = (np.abs(T).sum(axis=1) > 0) & bool(vocab)
        tag_cols[:, :T.shape[1]] = T
        if tagged.any():
            tag_cols[tagged] = rank_z_columns(tag_cols[tagged])
        tag_cols[~tagged] = 0
    return Table(np.array([i for i, _ in items], np.int64), sound.astype(np.float16), tag_cols.astype(np.float16),
                 measured, tagged, classes, sig)


def _save(t: Table) -> None:
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CACHE.with_name(CACHE.stem + ".tmp.npz")
    np.savez(tmp, ids=t.ids, sound=t.sound, tags=t.tags, measured=t.measured, tagged=t.tagged,
             classes=np.array(t.classes, dtype=str), sig=np.array(t.sig))
    tmp.replace(CACHE)


def _load(sig: str) -> Table | None:
    try:
        with np.load(CACHE, allow_pickle=False) as z:
            if str(z["sig"]) != sig or z["sound"].shape[1] != len(COLUMNS):
                return None
            return Table(z["ids"], z["sound"], z["tags"], z["measured"], z["tagged"], [str(c) for c in z["classes"]], sig)
    except (OSError, ValueError, KeyError):
        return None


def matrix() -> Table:
    """The table, from memory or the disk cache while the library hasn't changed. One build at a time."""
    global _mem
    with _lock:
        sig = signature()
        if _mem is not None and _mem.sig == sig:
            return _mem
        t = _load(sig)
        if t is None:
            t = build_table(sig)
            _save(t)
        _mem = t
        return t


def forget() -> None:
    """Drops the in-memory table (tests; the disk cache stays)."""
    global _mem
    with _lock:
        _mem = None


def _stamp_version(value):
    """The version a [version, path, length] stamp was measured with, or None when it's broken."""
    try:
        return json.loads(appdata.as_text(value))[0]
    except (ValueError, TypeError, IndexError, KeyError):
        return None


def heard_counts(version: int = listen.VERSION) -> dict:
    """How many songs were heard with this listening version, an older one, or never, and how many have basic
    numbers (tempo, energy...) from another basic.VERSION or none (basic_old: Listen Again measures them too)."""
    out = {"total": 0, "now": 0, "older": 0, "never": 0, "basic_old": 0}
    if not appdata.has_library():
        return out
    with closing(appdata.open_db()) as db:
        out["total"] = db.execute("select count(*) from items").fetchone()[0] or 0
        def stamps(key):
            return db.execute("select value from item_attributes where key = ? and entity_id in (select id from items)",
                              (key,)).fetchall()
        heard, measured = stamps(fields.HEARD_STAMP), stamps(fields.BASIC_STAMP)
    for (value,) in heard:
        v = _stamp_version(value)
        if v is not None:   # a broken stamp: counted as never heard
            out["now" if v == version else "older"] += 1
    out["never"] = out["total"] - out["now"] - out["older"]
    out["basic_old"] = out["total"] - sum(_stamp_version(value) == basic.VERSION for (value,) in measured)
    return out
    with closing(appdata.open_db()) as db:
        out["total"] = db.execute("select count(*) from items").fetchone()[0] or 0
        stamps = db.execute("select value from item_attributes where key = ? and entity_id in (select id from items)",
                            (fields.HEARD_STAMP,)).fetchall()
    for (value,) in stamps:
        try:
            heard = json.loads(appdata.as_text(value))[0]
        except (ValueError, TypeError, IndexError, KeyError):
            continue   # a broken stamp: counted as never heard
        out["now" if heard == version else "older"] += 1
    out["never"] = out["total"] - out["now"] - out["older"]
    return out
