# sound_measuring.playlist: the playlist model. answer(ids, skips=, exclude=) learns a playlist from its songs
# against the library's others with a small L2 logistic model on sound_measuring.table (all others up to MAX_OTHERS,
# then a sample seeded by the playlist, so the same playlist gets the same answer). Songs the user turned down
# (skips) count SKIP_WEIGHT times as others. It answers:
#  - suggest: up to RANK_TOP songs, best first, [id, score]; never a member, a skipped or an excluded song. The page
#    filters this (mood, words) and takes 8 at a time with a couple per artist in each 8
#  - misfits: members a model that never saw them (FOLDS held-out rounds) would place below MISFIT_PLACE among the
#    library's others (1 = above all of them), lowest first, [id, place]
#  - floor: Refill stops below this score (the playlist's own weakest FLOOR_SHARE, held out)
#  - sure: how well those held-out scores tell members from the rest (0.5 = no idea, 1 = sure)
#  - words: recipe words from the named columns only (leans, holds steady) and class names (sounds like)
#  - mode: "sound+tags" with at least MIN_SONGS measured members; "tags" with fewer (listening off, or not heard
#    yet); "near" with 1 or 2 songs (the songs nearest them in the table, away from skipped ones); "fallback" when
#    there is nothing to learn from (the page keeps its own ranking)
# judge=False skips the held-out rounds (misfits, floor, sure): the keep/skip loop only needs the ranking.
# A playlist is a few songs of a whole library, so the model's odds are low for every song: places and the floor
# compare scores, never odds. Read-only. Checked by simulated users on 16 playlists before it was built
# (dev/gui-mockup/new-playlist/sim/RESULTS.md): skips x3, the table start and 2 per artist per batch found 22.0
# songs in 10 rounds of 8, against 16.6 for the old Builder's ranking.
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
         "sound_dance": ("danceability", "danceable", "not for dancing"), "length": ("length", "long", "short"),
         fields.SHAPE_SWING: ("loudness swings", "big swings between quiet and loud", "steady loudness"),
         fields.SHAPE_BUILD: ("build", "builds up", "winds down"),
         fields.SHAPE_RANGE: ("dynamic range", "wide dynamic range", "loud all the way through")}
MIN_SONGS = 3          # fewer songs than this: the nearest in the table; fewer measured: tags alone
MAX_OTHERS = 20000     # non-members the model learns against; a seeded sample beyond
MAX_IDS = 5000         # songs in one request (each of ids, skips, exclude)
RANK_TOP = 2000        # ranked songs returned (the page filters them, then pages through them 8 at a time)
FOLDS = 5              # held-out rounds for misfits, floor and sure (needs at least this many members)
SKIP_WEIGHT = 3.0      # a turned-down song counts this many times (the sim's best: 2-3; 5 and 8 were worse)
MISFIT_PLACE = 0.75    # flagged below this place among the others (sim/misfits.py: the 3 shown hold 59% of planted songs)
FLOOR_SHARE = 0.10     # Refill stops below the playlist's own weakest tenth
NEAR_AWAY, NEAR_FULL = 0.5, 8   # under 3 songs: how hard skipped songs push away, full strength from this many
LAMBDA, STEPS = 3.0, 30
LEAN_MIN, LEANS = 0.5, 4        # a word when the members' average rank is this far from the library's
STEADY_MAX, STEADIES = 0.6, 3   # "holds steady" when the members vary this much less than the library
LIKE_MIN, LIKES = 0.8, 3        # sound classes the members rank this high on
CHUNK = 65536                   # songs scored at once (a million songs never need one big copy)


def fit(X: np.ndarray, y: np.ndarray, lam: float = LAMBDA, steps: int = STEPS, start: np.ndarray | None = None,
        weight: np.ndarray | None = None) -> np.ndarray:
    """L2 logistic regression by Newton steps; weights with the intercept last. The big products run in
    single precision (the slow part for 20,000 songs), the small solve in double; `start` warm-starts
    from another fit (the held-out rounds start from the full model and need only a few steps); `weight`
    counts each row that many times."""
    Xb = np.hstack([X, np.ones((len(X), 1), X.dtype)]).astype(np.float32, copy=False)
    wt = np.ones(len(X)) if weight is None else np.asarray(weight, np.float64)
    w = np.zeros(Xb.shape[1]) if start is None else start.astype(np.float64).copy()
    pen = np.eye(Xb.shape[1]) * lam
    pen[-1, -1] = 0
    for _ in range(steps):
        p = 1 / (1 + np.exp(-np.clip(Xb @ w.astype(np.float32), -60, 60)))
        g = (Xb.T @ (wt * (p - y)).astype(np.float32)).astype(np.float64) + pen @ w
        H = ((Xb * (wt * p * (1 - p)).astype(np.float32)[:, None]).T @ Xb).astype(np.float64) + pen + np.eye(len(w)) * 1e-9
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
    if isinstance(ids, tuple):
        ids = list(ids)
    if not isinstance(ids, list) or len(ids) > MAX_IDS or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
        raise ValueError(f"a playlist is a list of up to {MAX_IDS} song ids")
    return ids


def _rows(t: table.Table, ids: list[int]) -> np.ndarray:
    """Row numbers of the ids the table knows, ascending, each once (unknown ids are ignored)."""
    if not ids or not len(t.ids):
        return np.zeros(0, np.int64)
    wanted = np.unique(np.array(ids, np.int64))
    at = np.minimum(np.searchsorted(t.ids, wanted), len(t.ids) - 1)
    return at[t.ids[at] == wanted]


def _pick_mode(t: table.Table, members: np.ndarray) -> tuple[str, np.ndarray, bool] | None:
    """(mode, the songs it can rank, whether sound counts) or None when there is nothing to learn from."""
    if not len(members):
        return None
    if len(members) < MIN_SONGS:
        if t.measured[members].all():
            return "near", t.measured, True
        return ("near", t.tagged, False) if t.tagged[members].any() else None
    if t.measured[members].sum() >= MIN_SONGS:
        return "sound+tags", t.measured, True
    if t.tagged[members].sum() >= MIN_SONGS:
        return "tags", t.tagged, False
    return None


def _ranked(t: table.Table, pool: np.ndarray, blocked: np.ndarray, score_of) -> list:
    """The pool's best RANK_TOP songs that aren't blocked, as [id, score] (ties: the lower id first)."""
    score = np.empty(len(pool))
    for a in range(0, len(pool), CHUNK):
        score[a:a + CHUNK] = score_of(pool[a:a + CHUNK])
    cand = np.nonzero(~blocked[pool])[0]
    if len(cand) > RANK_TOP:   # only the best RANK_TOP need sorting (ties at the edge all stay in)
        edge = np.partition(-score[cand], RANK_TOP - 1)[RANK_TOP - 1]
        cand = cand[-score[cand] <= edge]
    top = cand[np.lexsort((t.ids[pool[cand]], -score[cand]))[:RANK_TOP]]
    return [[int(t.ids[pool[k]]), round(float(score[k]), 3)] for k in top]


def _linear(t: table.Table, w: np.ndarray, sound: bool):
    """The fitted model's score for rows of the table, without joining sound and tags into one copy first.
    Weights go float32: float64 ones would turn every chunk of songs into float64."""
    w32 = w[:-1].astype(np.float32)
    ns = t.sound.shape[1] if sound else 0

    def score(rows):
        s = t.tags[rows].astype(np.float32) @ w32[ns:]
        if sound:
            s += t.sound[rows].astype(np.float32) @ w32[:ns]
        return s + w[-1]
    return score


def _nearness(feats, members: np.ndarray, skipped: np.ndarray):
    """Under 3 songs: closest to the songs' middle in the table, pushed away from the turned-down ones."""
    # -|x - centre|^2 + push |x - away|^2, written out as one product and each song's own length (the terms
    # that are the same for every song left out): the same order, without a squared copy of every chunk
    centre = feats(members).astype(np.float64).mean(axis=0)
    push = NEAR_AWAY * min(1.0, len(skipped) / NEAR_FULL)
    away = feats(skipped).astype(np.float64).mean(axis=0) if len(skipped) else np.zeros_like(centre)
    toward = (2 * (centre - push * away)).astype(np.float32)

    def score(rows):
        X = feats(rows)
        return X @ toward - (1 - push) * np.einsum("ij,ij->i", X, X)
    return score


def _judge(t: table.Table, members: np.ndarray, others: np.ndarray, learn, w: np.ndarray, feats, rng) -> dict:
    """Held-out rounds: each member scored by a model that never saw it, placed among the others."""
    fold = rng.permutation(len(members)) % FOLDS
    held = np.empty(len(members))
    for f in range(FOLDS):
        wf = learn(members[fold != f], start=w)
        held[fold == f] = feats(members[fold == f]) @ wf[:-1] + wf[-1]
    rest = feats(others) @ w[:-1] + w[-1]
    sure = auc(np.concatenate([held, rest]), np.concatenate([np.ones(len(held)), np.zeros(len(rest))]))
    place = np.searchsorted(np.sort(rest), held) / len(rest)
    order = np.lexsort((t.ids[members], place))
    return {"sure": round(sure, 3), "floor": round(float(np.sort(held)[int(len(held) * FLOOR_SHARE)]), 3),
            "misfits": [[int(t.ids[members[k]]), round(float(place[k]), 3)] for k in order if place[k] < MISFIT_PLACE]}


def answer(ids, t: table.Table | None = None, skips=(), exclude=(), judge: bool = True) -> dict:
    """What the playlist model makes of these songs (see the top of this file)."""
    ids, skips, exclude = _check_ids(ids), _check_ids(skips), _check_ids(exclude)
    t = t if t is not None else table.matrix()
    members = _rows(t, ids)
    out = {"mode": "fallback", "measured": int(t.measured[members].sum()), "of": int(len(members)),
           "suggest": [], "misfits": [], "sure": None, "floor": None, "words": {"leans": [], "steady": [], "like": []}}
    picked = _pick_mode(t, members)
    if picked is None:
        return out
    mode, pool_mask, sound = picked
    members = members[pool_mask[members]]
    blocked = np.zeros(len(t.ids), bool)
    blocked[members] = True
    skipped = _rows(t, skips)
    skipped = skipped[pool_mask[skipped] & ~blocked[skipped]]
    pool = np.nonzero(pool_mask)[0]
    others = pool[~blocked[pool]]
    blocked[skipped] = True
    blocked[_rows(t, exclude)] = True
    if len(others) < MIN_SONGS:
        return out

    def feats(rows):
        return np.hstack([t.sound[rows], t.tags[rows]]).astype(np.float32) if sound else t.tags[rows].astype(np.float32)

    if mode == "near":
        out.update(mode=mode, suggest=_ranked(t, pool, blocked, _nearness(feats, members, skipped)))
        return out
    others = others[~np.isin(others, skipped)]
    seed = int(hashlib.sha1(",".join(map(str, t.ids[members])).encode()).hexdigest()[:12], 16)
    rng = np.random.default_rng(seed)
    if len(others) > MAX_OTHERS:
        others = np.sort(rng.choice(others, MAX_OTHERS, replace=False))
    X_neg = feats(np.concatenate([others, skipped]))
    w_neg = np.concatenate([np.ones(len(others)), np.full(len(skipped), SKIP_WEIGHT)])

    def learn(mem, start=None):
        return fit(np.vstack([feats(mem), X_neg]), np.concatenate([np.ones(len(mem)), np.zeros(len(X_neg))]),
                   start=start, weight=np.concatenate([np.ones(len(mem)), w_neg]))

    w = learn(members)
    out.update(mode=mode, suggest=_ranked(t, pool, blocked, _linear(t, w, sound)))
    if judge and len(members) >= FOLDS:
        out.update(_judge(t, members, others, learn, w, feats, rng))
    if mode == "sound+tags":
        out["words"] = _words(t, members, pool)
    return out


def _column_stats(S: np.ndarray, pool: np.ndarray, cols: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Mean and spread of a few columns over the pool: evenly spaced songs, at most MAX_OTHERS of them (the
    library's averages don't need every song, and a million would take a second and a half)."""
    pool = pool[::max(1, -(-len(pool) // MAX_OTHERS))]
    total, squares = np.zeros(len(cols)), np.zeros(len(cols))
    for a in range(0, len(pool), CHUNK):
        part = S[pool[a:a + CHUNK]][:, cols].astype(np.float64)
        total += part.sum(axis=0)
        squares += (part ** 2).sum(axis=0)
    mean = total / max(len(pool), 1)
    return mean, np.sqrt(np.maximum(squares / max(len(pool), 1) - mean ** 2, 0))


def _words(t: table.Table, members: np.ndarray, pool: np.ndarray) -> dict:
    """Recipe words from the named columns and the class names: what sets the playlist apart."""
    named = [table.COLUMNS.index(name) for name in NAMED]
    c0, c1 = table.CLS0, table.CLS0 + listen.N_CLS
    cols = np.array(named + list(range(c0, c1)))
    mine = t.sound[members][:, cols].astype(np.float64)
    lib_mean, lib_std = _column_stats(t.sound, pool, cols)
    leans, steady = [], []
    for k, (noun, high, low) in enumerate(NAMED.values()):
        d = float(mine[:, k].mean() - lib_mean[k])
        if abs(d) >= LEAN_MIN:
            leans.append((abs(d), high if d > 0 else low, round(d, 2)))
        ratio = float(mine[:, k].std()) / lib_std[k] if lib_std[k] else 1.0
        if ratio <= STEADY_MAX and len(members) >= FOLDS:   # a spread from 3 or 4 songs is mostly chance
            steady.append((ratio, noun))
    cls = mine[:, len(named):].mean(axis=0) - lib_mean[len(named):]
    like = [t.classes[k].lower() for k in np.argsort(-cls)[:LIKES] if cls[k] >= LIKE_MIN and k < len(t.classes)]
    return {"leans": [[w, d] for _, w, d in sorted(leans, key=lambda x: -x[0])[:LEANS]],
            "steady": [[n, round(r, 2)] for r, n in sorted(steady)[:STEADIES]], "like": like}
