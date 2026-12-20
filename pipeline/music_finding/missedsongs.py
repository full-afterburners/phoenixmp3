# Songs a download found no safe YouTube Music match for, kept until the user deals with them
# ("look again" in the window). Album downloads and Spotify / Apple Music links add their songs
# that came back "not found" or age-restricted with no exact re-upload (downloadrun.py, at the end
# of each job). The window asks about them once the download queue is done and at start.
#  - LookAgain runs lookagain.py in the background for the songs asked about; its candidates
#    (with why each was refused) are stored on the song.
#  - A pick goes back through the song's own route, so it's tagged as before: an album song as an
#    "album" download with that video (presettags writes the album and recording), a Spotify /
#    Apple song as a "service" download with that video, which also fills its place in the
#    playlist file. Picking or skipping takes the song off the list.
# Spotify / Apple playlists are remembered (song list and the video found for each place) in
# cache/service-lists.json, so a song picked later lands in the right place of the .m3u8.
# Both files are in cache/ (gitignored); writes are atomic and under one lock (the download
# thread and the look-again thread both write).
import json
import subprocess
import threading
import time
from pathlib import Path

import core

MISSED = core.PIPELINE / "cache" / "missed.json"
LISTS = core.PIPELINE / "cache" / "service-lists.json"
LOOK_FILE = core.PIPELINE / "cache" / "lookagain-run.json"
MAX_KEPT = 1000   # songs kept at most (oldest go first)
_lock = threading.RLock()


def _read(path: Path, empty):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return empty
    except (OSError, ValueError) as e:   # a damaged file: start again rather than break every download
        core.runlog(f"  couldn't read {path.name} ({type(e).__name__}: {e}); starting it again\n")
        return empty


def _write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    core.replace_file(tmp, path)


def songs() -> list[dict]:
    with _lock:
        return _read(MISSED, [])


def add(entries: list[dict]) -> int:
    """New misses (same key: replaced, keeping nothing of the old one). Returns how many."""
    if not entries:
        return 0
    now = time.time()
    with _lock:
        keys = {e["key"] for e in entries}
        kept = [x for x in songs() if x["key"] not in keys]
        _write(MISSED, (kept + [{**e, "added": now, "seen": False, "cands": None, "looked": None, "error": ""}
                                for e in entries])[-MAX_KEPT:])
    return len(entries)


def drop(keys) -> None:
    keys = set(keys)
    with _lock:
        _write(MISSED, [x for x in songs() if x["key"] not in keys])


def mark_seen() -> None:
    with _lock:
        _write(MISSED, [{**x, "seen": True} for x in songs()])


def _set(key: str, **fields) -> None:
    with _lock:
        _write(MISSED, [{**x, **fields} if x["key"] == key else x for x in songs()])


def pick_jobs(picks) -> list[tuple[dict, list[str]]]:
    """The downloads for the window's picks [{"key", "video"}]: one per album or link, through the song's
    own route. A video must be one of that song's candidates (the page can't name any other).
    Returns [(a raw job for downloadrun.parse_job, the keys it picks)]."""
    if not isinstance(picks, list) or not picks or len(picks) > MAX_KEPT:
        raise ValueError("pick at least one song")
    have = {x["key"]: x for x in songs()}
    jobs: dict[str, dict] = {}
    keys: dict[str, list[str]] = {}
    for p in picks:
        x = have.get((p or {}).get("key")) if isinstance(p, dict) else None
        if not x:
            raise ValueError("that song isn't waiting any more")
        video = p.get("video")
        if video not in {c["video"] for c in x.get("cands") or []}:
            raise ValueError(f"that upload wasn't one offered for {x['title']}")
        o = x["origin"]
        group = f"{o['kind']}:{o.get('release_id') or o.get('url')}"
        job = jobs.setdefault(group, {"kind": o["kind"], "picks": [],
                                      **({"release_id": o["release_id"]} if o["kind"] == "album" else {"url": o["url"]})})
        job["picks"].append({"i": o["i"], "video": video})
        keys.setdefault(group, []).append(x["key"])
    return [(jobs[g], keys[g]) for g in jobs]


# ---------- Spotify / Apple Music playlists, for picks that come later ----------

def service_list(url: str) -> dict | None:
    """{"title", "kind", "tracks", "ids"} as the last download of that link left it."""
    with _lock:
        return _read(LISTS, {}).get(url)


def _song_key(t: dict) -> tuple[str, str]:
    """A song of a list, wherever it sits: a synced playlist gains and loses songs between updates."""
    return (t.get("title") or "", t.get("artist") or "")


def _old_videos(old: dict) -> dict[tuple[str, str], str]:
    ids = old.get("ids") or []
    return {_song_key(t): ids[i] for i, t in enumerate(old.get("tracks") or []) if i < len(ids) and ids[i]}


def known_places(url: str, tracks: list[dict]) -> tuple[dict[int, str], set[int]]:
    """For a synced Spotify / Apple playlist's update: ({place: the video an earlier download used for
    that song}, {places whose song is waiting in "look again"}), so only songs never tried are searched."""
    with _lock:
        videos = _old_videos(_read(LISTS, {}).get(url) or {})
        waiting = {_song_key(x) for x in songs() if (x.get("origin") or {}).get("url") == url}
    return ({i: videos[_song_key(t)] for i, t in enumerate(tracks) if _song_key(t) in videos},
            {i for i, t in enumerate(tracks) if _song_key(t) in waiting})


def _repoint_missed(url: str, tracks: list[dict]) -> None:
    """A link's "look again" songs follow their song to its new place (a pick downloads tracks[i]);
    one no longer on the list is dropped."""
    place = {}
    for i, t in enumerate(tracks):
        place.setdefault(_song_key(t), i)
    out = []
    for x in songs():
        o = x.get("origin") or {}
        if o.get("kind") != "service" or o.get("url") != url:
            out.append(x)
        elif _song_key(x) in place:
            i = place[_song_key(x)]
            out.append({**x, "key": f"service:{url}:{i}", "origin": {**o, "i": i}})
    _write(MISSED, out)


def remember_list(url: str, data: dict, found: dict[int, str]) -> list[str | None]:
    """Store a Spotify / Apple list after a download: found = {track index: video id}. A song the
    run found nothing for keeps the video an earlier download or pick gave it (matched by title and
    artist, since a synced playlist's songs move). Returns the videos by place (None: none yet), for
    the playlist file."""
    with _lock:
        lists = _read(LISTS, {})
        old = _old_videos(lists.get(url) or {})
        ids = [found.get(i) or old.get(_song_key(t)) for i, t in enumerate(data["tracks"])]
        lists[url] = {"title": data["title"], "kind": data["kind"], "service": data["service"],
                      "tracks": data["tracks"], "ids": ids}
        _write(LISTS, lists)
        _repoint_missed(url, data["tracks"])
        return ids


# ---------- looking again, in the background ----------

class LookAgain:
    """lookagain.py for some missed songs, one run at a time; the window polls status()."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._state = {"running": False, "keys": [], "done": 0, "problem": "", "since": None}

    def status(self) -> dict:
        with self._lock:
            return dict(self._state, keys=list(self._state["keys"]))

    def start(self, keys: list[str]) -> dict:
        wanted = [x for x in songs() if x["key"] in set(keys)]
        if not wanted:
            raise ValueError("none of those songs are waiting any more")
        with self._lock:
            if self._state["running"]:
                raise ValueError("already looking; wait for it to finish")
            # since: a song whose "looked" is older is still being looked for (the window shows its old results only after)
            self._state = {"running": True, "keys": [x["key"] for x in wanted], "done": 0, "problem": "", "since": time.time()}
        threading.Thread(target=self._run, args=(wanted,), daemon=True).start()
        return self.status()

    def _run(self, wanted: list[dict]) -> None:
        problem = ""
        try:
            LOOK_FILE.parent.mkdir(parents=True, exist_ok=True)
            LOOK_FILE.write_text(json.dumps([{"key": x["key"], "title": x["title"], "artist": x["artist"],
                                              "artists": x.get("artists") or [x["artist"]], "duration": x.get("length"),
                                              "age": x["why"] == "agegated", "id": x.get("skip")} for x in wanted],
                                            ensure_ascii=False), encoding="utf-8")
            core.runlog(f"\nLook again: {core.plural(len(wanted), 'song')}\n")
            p = subprocess.Popen([core.PY, "-m", "music_finding.lookagain", str(LOOK_FILE)], stdout=subprocess.PIPE,
                                 stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                                 env=core.child_env(), creationflags=core.NO_WINDOW, cwd=core.PIPELINE)
            for line in p.stdout:
                core.runlog(line)
                parts = line.rstrip("\n").split(" ", 2)
                if parts[0] == "cands" and len(parts) == 3:
                    _set(parts[1], cands=json.loads(parts[2]), looked=time.time(), error="")
                elif parts[0] == "error" and len(parts) >= 2:
                    _set(parts[1], error=parts[2] if len(parts) > 2 else "the search failed", looked=time.time())
                else:
                    continue
                with self._lock:
                    self._state["done"] += 1
            if p.wait():
                problem = "the search stopped with a problem (see last-run.log)"
        except Exception as e:   # noqa: BLE001 - shown in the window; the run must end cleanly
            core.runlog(f"!! look again crashed: {type(e).__name__}: {e}\n")
            problem = f"{type(e).__name__}: {e}"
        finally:
            with self._lock:
                self._state.update(running=False, problem=problem)
