# sound_measuring.tags: every song's kept tags and stored sound numbers, read straight from library.db (read-only),
# and the tags squeezed into a short summary. Shared by sound_measuring.table and the Explore/builder map
# (playlistmap.py), so both read tags the same way. (Moved out of playlistmap.py on 2026-12-03.)
#  - read_library(): each song's tag bag (Last.fm's lastfm_* lists and the open-data open_tags, weighted
#    by list, junk and the artist's own name dropped) plus its basic and heard sound numbers
#  - tag_summary(): the bags IDF-weighted (the MAX_VOCAB most used tags), then a randomized SVD to DIMS
#    numbers per song
import json
import math
import re
from contextlib import closing

import numpy as np

from app_backend import appdata

from . import fields

DIMS, MAX_VOCAB = 32, 4000
TAG_WEIGHT = {"lastfm_track": 1.0, "lastfm_album": 0.8, "lastfm_artist": 0.5, "lastfm_track1": 0.9, "lastfm_artist1": 0.5}
# the open-data lists (fillgenres' open_tags, since Last.fm closed on 2026-12-01), by list
OPEN_WEIGHT = {"track": 1.0, "album": 0.8, "discogs": 0.8, "artist": 0.5, "wikidata": 0.5}
JUNK = {"vinyl", "albums", "testing", "test", "personal", "seen live", "totec radio", "favorites", "favourite", "favorite", "my music",
        "under 2000 listeners", "spotify", "check out", "awesome", "love", "loved"}
HEARD_SHOWN = 3                  # top sounds heard kept per song (the map sends them to the page)


def _bare(s: str) -> str:
    return re.sub(r"\W+", "", (s or "").casefold())


def clean(tag: str, artist: str) -> str | None:
    """A tag worth using: not junk, not another program's bookkeeping ("add_to_lidarr_batch_8": people don't type
    underscores in a genre), not a year, not the artist's own name (spelled any way:
    "g-eazy" for "G‐Eazy", and the first artist of "A feat. B")."""
    t = tag.strip().lower()
    if not t or t in JUNK or "_" in t or re.fullmatch(r"(best of )?\d{4}s?", t):
        return None
    names = {_bare(artist)} | {_bare(p) for p in re.split(r"\s+(?:feat\.?|ft\.?|featuring|&|x|and|with)\s+|,\s*", artist or "", flags=re.I)}
    return None if _bare(t) in names - {""} else t


def _floats(a: dict, keys) -> dict | None:
    """The keys as floats, or None unless every one is there."""
    out = {}
    for k in keys:
        try:
            out[k] = float(a[k])
        except (KeyError, TypeError, ValueError):
            return None
    return out


def _heard_names(raw) -> list:
    try:
        return [str(n) for n, _ in json.loads(raw or "[]")][:HEARD_SHOWN]
    except (ValueError, TypeError):
        return []


def read_library() -> list[dict]:
    """Every song, by id: {"id", "a" artist, "bag" {tag: weight}, "snd" basic numbers or None, "heard"
    listening scores or None, "shape" the shape numbers (fields.SHAPE) or None, "hd" top sounds heard}."""
    with closing(appdata.open_db()) as db:
        rows = db.execute("select id, title, artist from items order by id").fetchall()
        attrs = {}
        for eid, key, val in db.execute("select entity_id, key, value from item_attributes "
                                        "where key like 'lastfm_%' or key like 'sound_%' or key = 'open_tags'"):
            attrs.setdefault(eid, {})[key] = val
    songs = []
    for rid, _title, artist in rows:
        a = attrs.get(rid, {})
        bag = {}
        try:
            open_lists = json.loads(a.get("open_tags") or "{}")
        except ValueError:
            open_lists = {}
        lists = []
        for key, w in TAG_WEIGHT.items():
            try:
                lists.append((json.loads(a.get(key) or "[]"), w))
            except ValueError:
                pass
        if isinstance(open_lists, dict):
            lists += [(open_lists.get(k) or [], w) for k, w in OPEN_WEIGHT.items()]
        for tags, w in lists:
            for t in tags:
                c = clean(t, artist)
                if c:
                    bag[c] = max(bag.get(c, 0), w)
        songs.append({"id": rid, "a": artist or "", "bag": bag, "snd": _floats(a, fields.BASIC),
                      "heard": _floats(a, fields.HEARD), "shape": _floats(a, fields.SHAPE),
                      "hd": _heard_names(a.get(fields.HEARD_TOP))})
    return songs


def tag_summary(songs):
    """Each song's tags as DIMS numbers: the tag bags IDF-weighted (the MAX_VOCAB most used tags), then
    squeezed with a randomized SVD. Returns (X the weighted tags, vocab, T the summary, unit length)."""
    df = {}
    for s in songs:
        for t in s["bag"]:
            df[t] = df.get(t, 0) + 1
    n = len(songs)
    vocab = [t for t, k in sorted(df.items(), key=lambda kv: -kv[1]) if 2 <= k < n * 0.9][:MAX_VOCAB]
    col = {t: i for i, t in enumerate(vocab)}
    X = np.zeros((n, max(1, len(vocab))), dtype=np.float32)
    if vocab:
        idf = np.array([math.log(n / df[t]) for t in vocab])
        for i, s in enumerate(songs):
            for t, w in s["bag"].items():
                j = col.get(t)
                if j is not None:
                    X[i, j] = w * idf[j]
        X /= np.maximum(np.linalg.norm(X, axis=1, keepdims=True), 1e-9)
    rng = np.random.default_rng(1)
    k = max(1, min(DIMS, len(vocab) - 1))
    Q, _ = np.linalg.qr(X @ rng.normal(size=(X.shape[1], k + 8)).astype(np.float32))
    _, _, Vt = np.linalg.svd(Q.T @ X, full_matrices=False)
    T = X @ Vt[:k].T
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-9)
    return X, vocab, T
