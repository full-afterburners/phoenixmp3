# sound_measuring.playlist: the playlist model. answer(ids) learns a playlist from its songs against the library's
# others with a small L2 logistic model on sound_measuring.table (all others up to MAX_OTHERS, then a sample seeded by
# the playlist, so the same playlist gets the same answer) and scores every song:
#  - suggest: the best non-members, 0-1
#  - misfits: members scored by a model that never saw them (FOLDS held-out rounds), lowest first
#  - sure: how well those held-out scores tell members from the rest (0.5 = no idea, 1 = sure)
#  - words: recipe words from the named columns only (leans, holds steady) and class names (sounds like)
#  - mode: "sound+tags" with at least MIN_SONGS measured members; "tags" with fewer (listening off, or not
#    heard yet); "fallback" when there is nothing to learn from (the page keeps its own ranking)
# Read-only. Checked on 16 playlists before it was built (dev/sound-correlations/phase2_checks.py): sound
# + tags put 39% of a playlist's hidden songs in the top 8 against 27% for the builder's old ranking.
import hashlib

import numpy as np

from . import fields, listen, table

# the named columns, for recipe words: (noun, high, low)
NAMED = {fields.FLAT: ("distortion", "distorted", "clean"), fields.SUB: ("sub-bass", "deep sub-bass", "light on bass"),
         "sound_bpm": ("tempo", "fast", "slow"), "sound_energy": ("loudness", "loud", "quiet"),
         "sound_bright": ("brightness", "bright", "warm"), "sound_pulse": ("beat", "a strong beat", "a loose beat"),
         "sound_modality": ("major/minor", "major-key", "minor-key"), "sound_vocal": ("vocals", "vocals", "instrumental"),
         "sound_speech": ("rapping", "rapping", "sung, not rapped"), "sound_acoustic": ("acoustic sound", "acoustic", "not acoustic"),
         "sound_electronic": ("electronic sound", "electronic", "not electronic"),
         "sound_dance": ("danceability", "danceable", "not for dancing"), "length": ("length", "long", "short")}
MIN_SONGS = 3          # fewer measured songs than this: tags alone (or the page's own ranking)
MAX_OTHERS = 20000     # non-members the model learns against; a seeded sample beyond
MAX_IDS = 5000         # songs in one request
TOP_SUGGEST = 200      # suggestions returned (the page filters and pages through them)
FOLDS = 5              # held-out rounds for misfits and sure (needs at least this many members)
LAMBDA, STEPS = 3.0, 30
LEAN_MIN, LEANS = 0.5, 4        # a word when the members' average rank is this far from the library's
STEADY_MAX, STEADIES = 0.6, 3   # "holds steady" when the members vary this much less than the library
LIKE_MIN, LIKES = 0.8, 3        # sound classes the members rank this high on
CHUNK = 65536                   # songs scored at once (a million songs never need one big copy)


def fit(X: np.ndarray, y: np.ndarray, lam: float = LAMBDA, steps: int = STEPS, start: np.ndarray | None = None) -> np.ndarray:
    """L2 logistic regression by Newton steps; weights with the intercept last. The big products run in
    single precision (the slow part for 20,000 songs), the small solve in double; `start` warm-starts
    from another fit (the held-out rounds start from the full model and need only a few steps)."""
    Xb = np.hstack([X, np.ones((len(X), 1), X.dtype)]).astype(np.float32, copy=False)
    w = np.zeros(Xb.shape[1]) if start is None else start.astype(np.float64).copy()
    pen = np.eye(Xb.shape[1]) * lam
    pen[-1, -1] = 0
    for _ in range(steps):
        p = 1 / (1 + np.exp(-np.clip(Xb @ w.astype(np.float32), -60, 60)))
        g = (Xb.T @ (p - y).astype(np.float32)).astype(np.float64) + pen @ w
        H = ((Xb * (p * (1 - p)).astype(np.float32)[:, None]).T @ Xb).astype(np.float64) + pen + np.eye(len(w)) * 1e-9
        step = np.linalg.solve(H, g)
        w -= step
        if np.abs(step).max() < 1e-4:
            break
    return w


def auc(score: np.ndarray, y: np.ndarray) -> float:
    """The chance a random member scores above a random non-member (ties count half)."""
    pos, neg = int((y == 1).sum()), int((y == 0).sum())
    if not pos or not neg:
        return float("nan")
    r = table.rank_z(score)
    r = (r / 3.4 + 0.5) * (len(score) - 1) + 1
    return float((r[y == 1].sum() - pos * (pos + 1) / 2) / (pos * neg))


def _check_ids(ids) -> list[int]:
    if not isinstance(ids, list) or len(ids) > MAX_IDS or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
        raise ValueError(f"a playlist is a list of up to {MAX_IDS} song ids")
    return ids


def _words(t: table.Table, members: np.ndarray, pool: np.ndarray) -> dict:
    """Recipe words from the named columns and the class names: what sets the playlist apart."""
    S = t.sound.astype(np.float32)
    leans, steady = [], []
    for name, (noun, high, low) in NAMED.items():
        j = table.COLUMNS.index(name)
        d = float(S[members, j].mean() - S[pool, j].mean())
        if abs(d) >= LEAN_MIN:
            leans.append((abs(d), high if d > 0 else low, round(d, 2)))
        spread = float(S[pool, j].std())
        ratio = float(S[members, j].std()) / spread if spread else 1.0
        if ratio <= STEADY_MAX and len(members) >= FOLDS:   # a spread from 3 or 4 songs is mostly chance
            steady.append((ratio, noun))
    c0, c1 = table.CLS0, table.CLS0 + listen.N_CLS
    cls = S[members, c0:c1].mean(axis=0) - S[pool, c0:c1].mean(axis=0)
    like = [t.classes[k].lower() for k in np.argsort(-cls)[:LIKES] if cls[k] >= LIKE_MIN and k < len(t.classes)]
    return {"leans": [[w, d] for _, w, d in sorted(leans, key=lambda x: -x[0])[:LEANS]],
            "steady": [[n, round(r, 2)] for r, n in sorted(steady)[:STEADIES]], "like": like}


def answer(ids, t: table.Table | None = None) -> dict:
    """What the playlist model makes of these songs (see the top of this file)."""
    ids = _check_ids(ids)
    t = t if t is not None else table.matrix()
    wanted = np.unique(np.array(ids, np.int64)) if ids else np.zeros(0, np.int64)
    at = np.searchsorted(t.ids, wanted)
    known = (at < len(t.ids)) & (t.ids[np.minimum(at, max(len(t.ids) - 1, 0))] == wanted) if len(t.ids) else np.zeros(len(wanted), bool)
    members = at[known]
    out = {"mode": "fallback", "measured": int(t.measured[members].sum()), "of": int(len(members)),
           "suggest": [], "misfits": [], "sure": None, "words": {"leans": [], "steady": [], "like": []}}
    if t.measured[members].sum() >= MIN_SONGS:
        mode, pool_mask = "sound+tags", t.measured
    elif t.tagged[members].sum() >= MIN_SONGS:
        mode, pool_mask = "tags", t.tagged
    else:
        return out
    members = members[pool_mask[members]]
    is_member = np.zeros(len(t.ids), bool)
    is_member[members] = True
    pool = np.nonzero(pool_mask)[0]
    others = pool[~is_member[pool]]
    if len(others) < MIN_SONGS:
        return out
    seed = int(hashlib.sha1(",".join(map(str, t.ids[members])).encode()).hexdigest()[:12], 16)
    rng = np.random.default_rng(seed)
    if len(others) > MAX_OTHERS:
        others = np.sort(rng.choice(others, MAX_OTHERS, replace=False))

    def features(rows):
        if mode == "tags":
            return t.tags[rows].astype(np.float32)
        return np.hstack([t.sound[rows], t.tags[rows]]).astype(np.float32)

    X_others = features(others)

    def learn(mem, start=None):
        return fit(np.vstack([features(mem), X_others]), np.concatenate([np.ones(len(mem)), np.zeros(len(others))]), start=start)

    w = learn(members)
    score = np.empty(len(pool))
    for a in range(0, len(pool), CHUNK):
        score[a:a + CHUNK] = features(pool[a:a + CHUNK]) @ w[:-1] + w[-1]
    cand = np.nonzero(~is_member[pool])[0]
    top = cand[np.lexsort((t.ids[pool[cand]], -score[cand]))[:TOP_SUGGEST]]
    out.update(mode=mode, suggest=[[int(t.ids[pool[k]]), round(float(1 / (1 + np.exp(-score[k]))), 3)] for k in top])
    if len(members) >= FOLDS:
        fold = rng.permutation(len(members)) % FOLDS
        held = np.empty(len(members))
        for f in range(FOLDS):
            wf = learn(members[fold != f], start=w)
            held[fold == f] = features(members[fold == f]) @ wf[:-1] + wf[-1]
        rest = X_others @ w[:-1] + w[-1]
        out["sure"] = round(auc(np.concatenate([held, rest]), np.concatenate([np.ones(len(held)), np.zeros(len(rest))])), 3)
        order = np.lexsort((t.ids[members], held))
        out["misfits"] = [[int(t.ids[members[k]]), round(float(1 / (1 + np.exp(-held[k]))), 3)] for k in order]
    if mode == "sound+tags":
        out["words"] = _words(t, members, pool)
    return out
