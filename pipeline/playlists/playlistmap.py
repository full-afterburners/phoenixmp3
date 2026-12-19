# The Playlist Builder's map of your library (app.pyw serves it to the window).
# Reads each song's kept tags and measured sound through the sound_measuring subsystem (sound_measuring.tags.read_library:
# library.db read-only; the numbers come from sound_measuring.step). Works for any library, one genre or many,
# hundreds or (in principle) a million songs: nothing compares every song with every other one.
#  - fingerprint: the tag summary (sound_measuring.tags.tag_summary: IDF-weighted tags squeezed to DIMS numbers),
#    plus the sound measurements ranked within the library -> one short vector
#  - areas: k-means on the fingerprints (k grows with the library), each named after the tags most
#    typical of it compared with the whole library (an all-pop library gets "k-pop", not "pop")
#  - "Sounds alike" map: t-SNE on at most LANDMARKS songs; every other song sits among its nearest
#  - similar songs: each song's NEIGHBOURS closest, searched in its own and the 2 nearest areas
#  - sound: energy, brightness, pulse ranked 0-1 in this library, mood (major/minor leaning mixed
#    with brightness and tempo), BPM. Songs not measured yet sit in the middle (0.5).
#  - heard (sound_measuring.listen, when listening is on): vocals, rap/spoken, electronic (minus acoustic) and
#    dance (with the beat's pulse) ranked the same way, ties sharing a rank (many songs score 0),
#    plus the top sounds heard. Songs not heard yet sit in the middle and are marked ("ls": false).
# Cached in cache/playlistmap.json until the library changes (songs, tags or measurements).
import hashlib
import json
import math
import threading
from contextlib import closing

import numpy as np

from app_backend import appdata
from sound_measuring import tags as sound_tags

CACHE = appdata.CACHE / "playlistmap.json"
LANDMARKS, NEIGHBOURS, CHUNK = 1000, 40, 2048
DIMS = sound_tags.DIMS
SOUND_WEIGHT = 0.5 * math.sqrt(5 / 9)   # nine sound columns weigh what the first five did, so tags still lead
_lock = threading.Lock()


def rank01(v):
    return v.argsort().argsort() / max(1, len(v) - 1)


def rank_ties(v):
    """rank01, but equal values share their average rank (a heard score is often exactly 0)."""
    _, inv, counts = np.unique(v, return_inverse=True, return_counts=True)
    first = np.concatenate([[0], np.cumsum(counts)[:-1]])
    return (first + (counts - 1) / 2)[inv] / max(1, len(v) - 1)


def signature() -> str:
    """Changes whenever songs, their tags or their measurements change."""
    if not appdata.has_library():
        return "empty"
    with closing(appdata.open_db()) as db:
        a = db.execute("select count(*), coalesce(max(id), 0), coalesce(sum(id), 0) from items").fetchone()
        # sum(id): beets replaces a field's row whenever it stores it (a new row id), so a stamp rewritten
        # with the same length (a listening version bump: "[1, ..." -> "[2, ...") still changes it
        b = db.execute("select count(*), coalesce(sum(length(value)), 0), coalesce(sum(id), 0) from item_attributes "
                       "where key in ('lastfm_key', 'open_tags_key', 'sound_of', 'sound_heard_of', 'sound_shape_of')").fetchone()
    return hashlib.sha1(json.dumps([a, b, DIMS, NEIGHBOURS]).encode()).hexdigest()[:16]


def sound_table(songs):
    """Ranked 0-1 energy, brightness, pulse and mood, plus BPM; 0.5 / 120 for songs not measured yet."""
    have = [i for i, s in enumerate(songs) if s["snd"]]
    n = len(songs)
    out = {k: np.full(n, 0.5) for k in ("e", "b", "d", "m")}
    bpm = np.full(n, 0.0)
    if len(have) >= 2:
        def get(k):
            return np.array([songs[i]["snd"][k] for i in have])
        out["e"][have], out["b"][have], out["d"][have] = rank01(get("sound_energy")), rank01(get("sound_bright")), rank01(get("sound_pulse"))
        def z(v):
            return (v - v.mean()) / (v.std() or 1)
        bp = get("sound_bpm")
        out["m"][have] = rank01(z(get("sound_modality")) + 0.5 * z(get("sound_bright")) + 0.3 * z(np.log2(np.maximum(bp, 1))))
        bpm[have] = bp
    out.update(heard_table(songs, out["d"]))
    out.update(shape_table(songs))
    return out, bpm


def shape_table(songs):
    """Ranked 0-1 shape (sound_measuring.shape): sw how much the loudness swings, bu how much it builds up, io the
    start's loudness against the middle (low = a quiet start), ou the end's (low = it fades out); 0.5 for songs
    without a shape yet."""
    n = len(songs)
    out = {k: np.full(n, 0.5) for k in ("sw", "bu", "io", "ou")}
    have = [i for i, s in enumerate(songs) if s["shape"]]
    if len(have) < 2:
        return out
    for key, field in (("sw", "sound_swing"), ("bu", "sound_build"), ("io", "sound_intro"), ("ou", "sound_outro")):
        out[key][have] = rank_ties(np.array([songs[i]["shape"][field] for i in have]))
    return out


def heard_table(songs, pulse):
    """Ranked 0-1 vocals (v), rap/spoken (r), electronic over acoustic (el) and danceable (dn: dance
    music heard plus the beat's pulse rank); 0.5 for songs not heard yet."""
    n = len(songs)
    out = {k: np.full(n, 0.5) for k in ("v", "r", "el", "dn")}
    have = [i for i, s in enumerate(songs) if s["heard"]]
    if len(have) < 2:
        return out
    def get(k):
        return np.array([songs[i]["heard"][k] for i in have])
    def z(v):
        return (v - v.mean()) / (v.std() or 1)
    out["v"][have] = rank_ties(get("sound_vocal"))
    out["r"][have] = rank_ties(get("sound_speech"))
    out["el"][have] = rank_ties(get("sound_electronic") - get("sound_acoustic"))
    out["dn"][have] = rank_ties(z(get("sound_dance")) + 0.5 * z(pulse[have]))
    return out


def fingerprints(songs, snd, bpm):
    n = len(songs)
    X, vocab, T = sound_tags.tag_summary(songs)
    tempo = rank01(bpm) if bpm.any() else np.full(n, 0.5)
    F = np.stack([snd["e"], snd["b"], snd["d"], snd["m"], tempo, snd["v"], snd["r"], snd["el"], snd["dn"]], 1).astype(np.float32)
    E = np.hstack([T * 0.85, (F - 0.5) * SOUND_WEIGHT])   # tags lead, sound refines (unheard songs add 0)
    E /= np.maximum(np.linalg.norm(E, axis=1, keepdims=True), 1e-9)
    return X, vocab, E


def kmeans(E, k, iters=25, seed=3):
    C = E[np.random.default_rng(seed).choice(len(E), k, replace=False)].copy()
    for _ in range(iters):
        lab = np.concatenate([np.argmax(E[a:a + CHUNK] @ C.T, 1) for a in range(0, len(E), CHUNK)])
        for c in range(k):
            m = E[lab == c]
            if len(m):
                v = m.mean(0)
                C[c] = v / max(np.linalg.norm(v), 1e-9)
    return lab, C


def tsne(D, perplexity=25.0, iters=750, seed=7):
    n = len(D)
    P = np.zeros((n, n))
    target = math.log(min(perplexity, (n - 1) / 3))
    for i in range(n):
        lo, hi, beta = 1e-6, 1e6, 1.0
        d = np.delete(D[i], i)
        for _ in range(50):
            p = np.exp(-(d - d.min()) * beta)
            s = p.sum()
            hh = math.log(s) + beta * ((d - d.min()) * p).sum() / s
            if abs(hh - target) < 1e-4:
                break
            if hh > target:
                lo = beta
                beta = beta * 2 if hi == 1e6 else (beta + hi) / 2
            else:
                hi = beta
                beta = (beta + lo) / 2
        P[i, np.arange(n) != i] = p / s
    P = np.maximum((P + P.T) / (2 * n), 1e-12)
    Y = np.random.default_rng(seed).normal(0, 1e-4, (n, 2))
    vel, gains = np.zeros_like(Y), np.ones_like(Y)
    for it in range(iters):
        ex = 12.0 if it < 200 else 1.0
        sq = (Y ** 2).sum(1)
        num = 1 / (1 + sq[:, None] + sq[None, :] - 2 * Y @ Y.T)
        np.fill_diagonal(num, 0)
        Q = np.maximum(num / num.sum(), 1e-12)
        PQ = (ex * P - Q) * num
        grad = 4 * ((np.diag(PQ.sum(1)) - PQ) @ Y)
        gains = np.where(np.sign(grad) != np.sign(vel), gains + 0.2, gains * 0.8).clip(0.01)
        vel = (0.5 if it < 200 else 0.8) * vel - 200 * gains * grad
        Y += vel
        Y -= Y.mean(0)
    return Y


def build() -> dict:
    songs = sound_tags.read_library()
    n = len(songs)
    if n < 8:   # too few songs for a map
        return {"songs": [], "areas": [], "common": [], "measured": 0, "total": n}
    snd, bpm = sound_table(songs)
    X, vocab, E = fingerprints(songs, snd, bpm)
    k = int(min(40, max(6, round(math.sqrt(n / 3))), n // 2))
    lab, C = kmeans(E, k)
    overall = X.mean(0) + 1e-6
    areas = []
    for c in range(k):
        m = X[lab == c]
        if not len(m) or not vocab:
            areas.append({"label": "mixed" if len(m) else "", "size": int(len(m))})
            continue
        share = (m > 0).mean(0)
        score = m.mean(0) / overall * np.sqrt(share) * (share > 0.2)
        ranked = [vocab[j] for j in np.argsort(-score)[:6] if score[j] > 0]
        label = " · ".join(ranked[:2]) or "mixed"
        if any(x["label"] == label for x in areas) and len(ranked) > 2:   # two areas alike: the third tag tells them apart
            label = " · ".join([ranked[0], ranked[2]])
        areas.append({"label": label, "size": int(len(m))})
    rng = np.random.default_rng(5)
    L = np.sort(rng.choice(n, min(n, LANDMARKS), replace=False))
    Yl = tsne(np.clip(1 - E[L] @ E[L].T, 0, 2) * 8)
    Y = np.zeros((n, 2))
    Y[L] = Yl
    rest = np.setdiff1d(np.arange(n), L)
    spread = np.median(np.linalg.norm(Yl - Yl.mean(0), axis=1)) * 0.02
    for a in range(0, len(rest), CHUNK):
        idx = rest[a:a + CHUNK]
        S = E[idx] @ E[L].T
        nn = np.argpartition(-S, 6, axis=1)[:, :6]
        w = np.take_along_axis(S, nn, 1).clip(0) ** 4 + 1e-6
        Y[idx] = (Yl[nn] * w[..., None]).sum(1) / w.sum(1, keepdims=True) + rng.normal(0, spread, (len(idx), 2))
    lo, hi = np.percentile(Y, 1, 0), np.percentile(Y, 99, 0)
    Y = ((Y - lo) / np.where(hi - lo == 0, 1, hi - lo)).clip(0, 1)
    near = np.argsort(-(C @ C.T), 1)[:, :3]
    members = [np.nonzero(lab == c)[0] for c in range(k)]
    nbrs = [[] for _ in range(n)]
    for c in range(k):
        mine = members[c]
        if not len(mine):
            continue
        cand = np.concatenate([members[x] for x in near[c]])
        for a in range(0, len(mine), CHUNK):
            idx = mine[a:a + CHUNK]
            S = E[idx] @ E[cand].T
            kk = min(NEIGHBOURS + 1, len(cand))
            top = np.argpartition(-S, kk - 1, axis=1)[:, :kk]
            for r, i in enumerate(idx):
                order = top[r][np.argsort(-S[r, top[r]])]
                nbrs[i] = [int(cand[j]) for j in order if cand[j] != i][:NEIGHBOURS]
    cxy = np.array([Y[lab == c].mean(0) if (lab == c).any() else [0.5, 0.5] for c in range(k)])
    for c in range(k):
        areas[c]["hue"] = round(float(np.degrees(np.arctan2(cxy[c, 1] - 0.5, cxy[c, 0] - 0.5)) % 360))
    col = {t: j for j, t in enumerate(vocab)}
    df = {}
    for s in songs:
        for t in s["bag"]:
            df[t] = df.get(t, 0) + 1
    out = []
    for i, s in enumerate(songs):
        tags = sorted(((t, round(float(X[i, col[t]]), 3)) for t in s["bag"] if t in col and X[i, col[t]] > 0),
                      key=lambda p: -p[1])[:10]
        out.append({"id": s["id"], "x": round(float(Y[i, 0]), 4), "y": round(float(Y[i, 1]), 4),
                    "c": int(lab[i]),
                    "nb": nbrs[i], "tags": tags, "bpm": round(float(bpm[i])),
                    "e": round(float(snd["e"][i]), 3), "b": round(float(snd["b"][i]), 3),
                    "d": round(float(snd["d"][i]), 3), "m": round(float(snd["m"][i]), 3), "ms": bool(s["snd"]),
                    "v": round(float(snd["v"][i]), 3), "r": round(float(snd["r"][i]), 3), "el": round(float(snd["el"][i]), 3),
                    "dn": round(float(snd["dn"][i]), 3), "ls": bool(s["heard"]), "hd": s["hd"],
                    **{k: round(float(snd[k][i]), 3) for k in ("sw", "bu", "io", "ou")}, "sh": bool(s["shape"])})
    return {"songs": out, "areas": areas,
            "common": [t for t, k2 in df.items() if k2 > n * 0.6],   # tags most songs have: useless for searching
            "measured": sum(1 for s in songs if s["snd"]), "heard": sum(1 for s in songs if s["heard"]), "total": n}


def load() -> dict:
    """The map, from the cache when the library hasn't changed. One build at a time."""
    with _lock:
        sig = signature()
        try:
            cached = json.loads(CACHE.read_text(encoding="utf-8"))
            if cached.get("sig") == sig:
                return cached
        except (OSError, ValueError):
            pass
        data = build() | {"sig": sig}
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        tmp = CACHE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        tmp.replace(CACHE)
        return data
