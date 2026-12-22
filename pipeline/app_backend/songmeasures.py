# A song's sound measurements for the player's visualizer (ui/js/visualizer.js), as the song's standing in your
# library: 0 = the lowest of all measured songs, 1 = the highest, ties sharing a rank. The raw numbers sit on very
# different scales (listening's scores are a few hundredths, brightness is in Hz, loudness in dB), so a rank is what
# a picture can use: "faster than most of your music" means the same for every library.
#
# The library's values are read once (one query) into sorted lists and kept until library.db changes (its time or
# size), so asking for the next song is one indexed query. Read-only, through appdata.open_db. Which measurement
# means what: sound_measuring/fields.py. Called by app.pyw's Api.song_measures.
import bisect
import json
import threading
from contextlib import closing

from app_backend import appdata

# the visualizer's name for each measured field (sound_measuring/fields.py BASIC, HEARD, SHAPE, flat/sub)
FIELDS = {
    "sound_bpm": "bpm", "sound_energy": "energy", "sound_bright": "bright", "sound_pulse": "pulse",
    "sound_modality": "modality",
    "sound_vocal": "vocal", "sound_speech": "speech", "sound_acoustic": "acoustic",
    "sound_electronic": "electronic", "sound_dance": "dance",
    "sound_swing": "swing", "sound_build": "build", "sound_range": "range", "sound_intro": "intro",
    "sound_outro": "outro", "sound_flat": "flat", "sound_sub": "sub",
}
SAMPLE_SONGS = 20000      # a library bigger than this is ranked against an even sample of it
HEARD_TOP = "sound_heard"   # [[class name, score], ...], best first
_KEYS = (*FIELDS, HEARD_TOP)
_LOCK = threading.Lock()
_CACHE = {"stamp": None, "sorted": {}}


def forget() -> None:
    """Drop the kept values (tests; the next call reads the library again)."""
    with _LOCK:
        _CACHE.update(stamp=None, sorted={})


def _number(v) -> float | None:
    try:
        f = float(appdata.as_text(v) if isinstance(v, bytes) else v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def _sorted_values(db) -> dict:
    """Every measured field's values, sorted. A big library is read as an even sample of up to SAMPLE_SONGS songs
    (every n-th song by id): a rank against that is within about half a percent, and it stays quick for any size."""
    songs = db.execute("select count(*) from items").fetchone()[0]
    step = max(1, -(-songs // SAMPLE_SONGS))
    found = {k: [] for k in FIELDS}
    marks = ",".join("?" * len(FIELDS))
    for key, value in db.execute(f"select key, value from item_attributes where key in ({marks}) and entity_id % ? = 0",
                                 (*FIELDS, step)):
        f = _number(value)
        if f is not None:
            found[key].append(f)
    return {k: sorted(v) for k, v in found.items() if v}


def _library(db):
    """The sorted values of every measured field, read again when library.db has changed."""
    st = appdata.LIBRARY_DB.stat()
    stamp = (str(appdata.LIBRARY_DB), st.st_mtime_ns, st.st_size)
    with _LOCK:
        if _CACHE["stamp"] != stamp:
            _CACHE.update(stamp=stamp, sorted=_sorted_values(db))
        return _CACHE["sorted"]


def _rank(values: list, v: float) -> float:
    """Where v stands among the sorted values, 0-1; equal values share the middle of their run."""
    n = len(values)
    if n < 2:
        return 0.5
    below = bisect.bisect_left(values, v)
    equal = bisect.bisect_right(values, v) - below
    return round(min(1.0, (below + max(0, equal - 1) / 2) / (n - 1)), 4)


def _heard(value) -> list:
    try:
        top = json.loads(appdata.as_text(value))
        return [str(x[0]) for x in top if isinstance(x, list) and x][:5]
    except (TypeError, ValueError):
        return []


def measures(song_id: int) -> dict | None:
    """{rank: {field: 0-1}, bpm, heard: [names], genre, year} for one song; fields it has no measurement of are left
    out. None when there's no library or no such song."""
    if not appdata.has_library():
        return None
    with closing(appdata.open_db()) as db:
        row = db.execute("select genres, year from items where id = ?", (song_id,)).fetchone()
        if not row:
            return None
        marks = ",".join("?" * len(_KEYS))
        attrs = dict(db.execute(f"select key, value from item_attributes where entity_id = ? and key in ({marks})",
                                (song_id, *_KEYS)).fetchall())
        library = _library(db)
    rank, bpm = {}, None
    for key, name in FIELDS.items():
        v = _number(attrs.get(key))
        if v is None or key not in library:
            continue
        rank[name] = _rank(library[key], v)
        if key == "sound_bpm":
            bpm = v
    return {"rank": rank, "bpm": bpm, "heard": _heard(attrs.get(HEARD_TOP)),
            "genre": appdata.as_text(row[0] or "").split("\x00")[0], "year": int(row[1] or 0)}
