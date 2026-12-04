# Finds songs that are in the library twice and keeps one copy. Runs after albums.py, so the
# MusicBrainz ids and titles are final.
#
#   python -m song_matching.dedupe <run-config.yaml> [--pretend]
#
# beets' own duplicate check at import compares artist + title only, so the same song slips in twice
# when the two copies are titled a little differently ("Big Yellow Taxi" and "Big Yellow Taxi (feat.
# Vanessa Carlton)"), when MusicBrainz labels one copy differently, or when two YouTube uploads of a
# song arrive in one run. Here two songs are the same when:
#  - they are the same MusicBrainz recording, or they have the same main artist and the same title
#    once bracketed parts and "feat." are left out, with the same version words (versionguard's list:
#    a live, remix or acoustic version is never a duplicate of the studio one), and
#  - their lengths are within LENGTH_GAP seconds, and
#  - their audio matches all the way through (Chromaprint fingerprints compared in short windows; a
#    duet version that shares the backing track differs where the guest sings, so it stays).
# The copy with the higher bitrate stays (the older one when equal). The other goes to the Recycle Bin
# and leaves the library; every playlist file pointing at it points at the kept copy instead, and its
# YouTube id is kept on the kept song (flexible attribute also_youtube) so writeplaylists.py still finds
# the song when a playlist lists that upload. Pairs found to be different songs are remembered in
# cache/dedupe-distinct.json (by file size), so they aren't fingerprinted on every run.
# Playlist files that list a song twice are tidied to list it once.
import json
import os
import re
import subprocess
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

from beets import config
from beets.library import Library

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "beetsplugins"))
from versionguard import versions   # noqa: E402 - beetsplugins isn't a package

import core   # noqa: E402
from library_management import librarydelete   # noqa: E402 - to_recycle_bin()
from playlists import writeplaylists   # noqa: E402

LENGTH_GAP = 15.0      # seconds; only picks pairs to compare (a stored length can be off), the audio decides
WINDOW = 60            # fingerprint items per window (about 7.5 s)
SAME_AUDIO = 0.88      # every window at least this alike (different songs score about 0.5, duets dip to 0.7-0.8)
MAX_SHIFT = 15         # fingerprint items one copy may be shifted against the other (a second or two of silence)
CACHE = core.PIPELINE / "cache" / "dedupe-distinct.json"
FEAT = re.compile(r"\s*[\(\[]\s*(feat|ft|featuring|with)\b.*?[\)\]]|\s+(feat|ft|featuring)\.?\s.*$", re.I)


def plain(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def main_artist(artist: str) -> str:
    return plain(re.split(r"\s+(?:feat\.?|ft\.?|featuring|&|x|with)\s+|,\s*", artist or "", flags=re.I)[0])


def title_key(title: str) -> tuple:
    base = re.sub(r"[\(\[].*?[\)\]]", " ", FEAT.sub(" ", title or ""))
    return plain(base), tuple(sorted(versions(title)))


def fingerprint(path: Path) -> list[int]:
    r = subprocess.run([str(core.BIN / "fpcalc.exe") if (core.BIN / "fpcalc.exe").exists() else "fpcalc", "-raw", "-length", "1200", str(path)],
                       capture_output=True, text=True, creationflags=core.NO_WINDOW, check=False)
    if r.returncode or "FINGERPRINT=" not in r.stdout:
        raise RuntimeError((r.stderr or r.stdout).strip().splitlines()[-1] if (r.stderr or r.stdout).strip() else f"fpcalc exit {r.returncode}")
    return [int(x) for x in r.stdout.split("FINGERPRINT=")[1].strip().split(",") if x]


def same_audio(a: list[int], b: list[int]) -> bool:
    """Every window of the shorter fingerprint has a close match in the other (allowing a small shift)."""
    n = min(len(a), len(b))
    if n < WINDOW:
        return False
    for s in range(0, n - WINDOW + 1, WINDOW):
        best = 0.0
        for off in range(-MAX_SHIFT, MAX_SHIFT + 1):
            pairs = [(a[k], b[k + off]) for k in range(s, s + WINDOW) if 0 <= k + off < len(b)]
            if len(pairs) < WINDOW // 2:
                continue
            best = max(best, 1 - sum(bin((x ^ y) & 0xFFFFFFFF).count("1") for x, y in pairs) / (32 * len(pairs)))
            if best >= SAME_AUDIO:
                break
        if best < SAME_AUDIO:
            return False
    return True


def candidates(items) -> list[tuple]:
    """Pairs of items that may be the same song: same recording, or same artist + title + version."""
    groups = defaultdict(list)
    for it in items:
        if it.mb_trackid:
            groups[("mb", it.mb_trackid)].append(it)
        groups[("t", main_artist(it.artist), *title_key(it.title))].append(it)
    pairs = set()
    for g in groups.values():
        for i, a in enumerate(g):
            for b in g[i + 1:]:
                if abs((a.length or 0) - (b.length or 0)) <= LENGTH_GAP:
                    pairs.add((min(a.id, b.id), max(a.id, b.id)))
    return sorted(pairs)


def load_cache() -> dict:
    try:
        return json.loads(CACHE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def main() -> int:
    pretend = "--pretend" in sys.argv
    config.read()
    if len(sys.argv) > 1 and not sys.argv[1].startswith("--"):
        config.set_file(sys.argv[1])
    out_root = Path(config["directory"].as_filename())
    lib = Library(config["library"].as_filename(), str(out_root))
    # music you put in the folder yourself is never removed: two copies of a song stay two songs
    items = {it.id: it for it in lib.items() if not core.is_yours(it)}
    path = {i: Path(os.fsdecode(it.path)) for i, it in items.items()}
    distinct, size = load_cache(), {}
    for i, p in path.items():
        try:
            size[i] = p.stat().st_size
        except OSError:
            size[i] = None   # missing file: prunelib's business, not compared
    prints, failures = {}, 0

    def fp(i):
        if i not in prints:
            prints[i] = fingerprint(path[i])
        return prints[i]

    parent = {}
    def root(i):
        while parent.get(i, i) != i:
            i = parent[i]
        return i

    for a, b in candidates(items.values()):
        if size[a] is None or size[b] is None:
            continue
        key, stamp = f"{a}-{b}", f"{size[a]}-{size[b]}"
        if distinct.get(key) == stamp:
            continue
        try:
            same = same_audio(fp(a), fp(b))
        except Exception as e:   # noqa: BLE001 - one unreadable file mustn't stop the rest
            print(f"  dupe: couldn't compare {items[a].artist} - {items[a].title} ({type(e).__name__}: {e})", flush=True)
            failures += 1
            continue
        if same:
            parent[root(b)] = root(a)
        else:
            distinct[key] = stamp

    clusters = defaultdict(list)
    for i in list(parent):
        clusters[root(i)].append(i)
    for r in list(clusters):
        clusters[r] = sorted(set(clusters[r]) | {r})

    moves, removed = {}, 0
    for ids in clusters.values():
        keep = max(ids, key=lambda i: (items[i].bitrate or 0, -i))
        k = items[keep]
        for i in ids:
            if i == keep:
                continue
            it = items[i]
            what = f"{it.artist} - {it.title}"
            print(f"  dupe: {what} ({round((it.bitrate or 0) / 1000)} kbps, {it.album or 'no album'}) is the same as "
                  f"{k.artist} - {k.title} ({round((k.bitrate or 0) / 1000)} kbps, {k.album or 'no album'})"
                  + (": would recycle the first" if pretend else ": kept the second"), flush=True)
            if pretend:
                continue
            vids = [v for v in [writeplaylists.video_id(it, path[i])] + (it.get("also_youtube") or "").split(",") if v]
            try:
                librarydelete.to_recycle_bin(path[i])
            except OSError as e:
                print(f"  dupe: couldn't move {what} to the Recycle Bin ({e}), kept both", flush=True)
                failures += 1
                continue
            if vids:
                have = [v for v in (k.get("also_youtube") or "").split(",") if v]
                k["also_youtube"] = ",".join(dict.fromkeys(have + vids))
                k.store()
            moves[str(path[i])] = path[keep]
            it.remove(delete=False)
            removed += 1
    if not pretend:
        if moves:
            writeplaylists.relink(moves, out_root)
        tidied = writeplaylists.unique_lines(out_root)
        if tidied:
            print(f"  dupe: playlist files list each song once now ({tidied} repeated lines taken out)", flush=True)
        try:
            CACHE.parent.mkdir(exist_ok=True)
            tmp = CACHE.with_suffix(".tmp")
            tmp.write_text(json.dumps(distinct), encoding="utf-8")
            core.replace_file(tmp, CACHE)
        except OSError as e:
            print(f"  dupe: couldn't save {CACHE.name} ({e}); the pairs are compared again next run", flush=True)
    if removed:
        print(f"  dupe: {removed} extra cop{'y' if removed == 1 else 'ies'} in the Recycle Bin", flush=True)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
