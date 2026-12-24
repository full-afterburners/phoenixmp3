# Downloads for the new app window (app.pyw), run in the background while the window
# polls status(). A download started while one runs waits in a queue. Kinds:
#  - "links": YouTube links (a song or playlist) pasted into Get Music.
#  - "album": songs picked on an album page of the search. findtracks.py finds each
#    on YouTube Music first; "found" ones are downloaded, "unsure" ones (MusicBrainz
#    has no length, so only title and artist matched) wait for the user to say
#    "download anyway", which sends the video id back. presettags.py then writes the
#    picked album and recording into the files before beets sees them.
#  - "service": a Spotify or Apple Music playlist, album or song link. servicelinks.py reads its song
#    list (title, artist, length; the first 100 songs of a longer playlist), then findtracks.py finds
#    each on YouTube Music like an album's songs, and a playlist gets its .m3u8 in the same order.
#  - "rematch": Preferences > Songs without a match: identify.py --library on the unmatched songs (or
#    every song, with the current rules), then the album, genre and sound steps. Nothing is downloaded.
#  - "edit": the Edit sheet (Edit Metadata): tageditor.py changes fields or covers by hand (or undoes the
#    last edit). Queued behind a running download like any other job, so Save always works.
#  - "auto": "back to automatic": tageditor.py unlocks fields, identify.py --library ids:... decides the
#    songs again, then the album, genre and sound steps.
#  - "fix": "Wrong song?"/"Wrong album?": identify.py --pin decides the songs with the recording or album
#    the user picked, then the album, genre and sound steps.
#  - "regenre": Re-file Genre on an album page: fillgenres.py --ids picks those songs' genre again with
#    the genre settings in use (unlock: their hand-set genres too, unlocked first by tageditor.py).
#  - "move": Preferences > Music folder > Change… > Move my music there: librarymove.py copies the music
#    folder to the new place, then the settings point at it. Nothing is tagged.
#  - "sound": Preferences > Listen Again: python -m sound_measuring.step --upgrade hears the songs heard by an older
#    listening version (after an app update; downloads only hear new and changed songs), or --all every
#    song. Nothing else runs; stopping and starting again carries on (stamps are stored song by song).
# Every job first waits for the music folder (an unplugged drive): _wait_for_folder.
#  - "import" (Import a Folder): files copied into newdownloads, then tagged like downloads. With the
#    keep_tags setting (on by default) their own tags and cover stay: no squareart, identify.py
#    --keep-tags only fills in what's missing.
#  - "scan" (Scan Music Folder): songs put in the music folder by hand are added where they are
#    (inplace.py; never moved), then matched as their folder's matching setting allows (off / fill / full).
# After downloading, every route runs the same steps on newdownloads:
#   prep:     squareart, cleantitles, (presettags)
#   identify: prunelib, identify.py (decides each song and writes its tags), beets import -A (files into
#             the library as they are now, with beets' duplicate check), identify.py --library pending
#             (songs MusicBrainz/AcoustID didn't answer for last time)
#   albums:   albums.py (editions, same-named albums, covers, song status), dedupe
#   then fillgenres, beets write when ReplayGain is on, the sound step (python -m sound_measuring.step).
# Settings, run-config, download archive, unavailable songs and newdownloads cleanup come from core.py.
# Album and Spotify / Apple songs with no safe YouTube match go on the "look again" list
# (missedsongs.py, _keep_misses); a pick comes back as an "album" / "service" job with "picks".
# A song that failed but will be tried again (an age-restricted album track, or an unavailable song
# of a pasted playlist, both looked for elsewhere) shows as "retry" until that settles.
import collections
import datetime
import json
import re
import sqlite3
import subprocess
import threading
import time
from pathlib import Path

import addons
import core
from library_management import importfolder, librarymove, tageditor
from music_finding import missedsongs, servicelinks
from playlists import myplaylists, playlistrun
from . import appsettings, musicinfo

PIPELINE = core.PIPELINE
RAW = core.RAW
FIND_FILE = PIPELINE / "findtracks-run.json"
PRESET_FILE = PIPELINE / "search-run.json"
IDENTIFY_RUN = PIPELINE / "cache" / "identify-run.json"   # identify.py's decisions this run, for albums.py
EDIT_REQUEST = PIPELINE / "cache" / "edit-request.json"   # the running edit, for tageditor.py
EDIT_IDS = PIPELINE / "cache" / "edit-ids.json"           # songs identify.py decides again after an unlock
PINS = PIPELINE / "cache" / "identify-pins.json"          # "Wrong song?"/"Wrong album?" picks, for identify.py --pin
SCAN_FILES = PIPELINE / "cache" / "scan-files.json"       # Scan Music Folder: the new files, for inplace.py
SCAN_IDS = PIPELINE / "cache" / "scan-ids.json"           # ... and the songs it added that get matched
CD_PINS = PIPELINE / "cache" / "scan-cd-pins.json"        # ... those cdmatch.py placed on a whole album
EDIT_KINDS = ("edit", "auto", "fix", "regenre")           # jobs that change the library by hand, not download
MAX_URLS = 20
MAX_TRACKS = 200
REFUSED_LIMIT = 3        # YouTube refusing this many songs in a row: stop downloading, tag what came
LOG_KEEP = 300
MAX_QUEUE = 20           # downloads waiting behind the running one
FINISHED_KEEP = 10       # finished downloads listed in Activity
FORGET_BATCH = 200       # songs per "beets remove" when an extra music folder is removed
FOLDER_RECHECK = 30      # seconds between looks for a music folder that isn't there
SOUND_TOTAL = re.compile(r"\s*sound: to measure (?P<total>\d+)$")            # sound_measuring.step's progress lines
SOUND_DONE = re.compile(r"\s*sound: measured (?P<done>\d+) of (?P<total>\d+)$")
EDIT_REFUSED = re.compile(r"\s*edit: (?P<why>(?:couldn't|skipped \().*)")   # tageditor.py's line for a song it left as it was
SOUND_MEASURED = re.compile(r"\s*sound: measured (?P<n>\d+) songs?$")             # its last line
VIDEO_ID = re.compile(r"^[0-9A-Za-z_-]{11}$")
ID_IN_NAME = re.compile(r"\[([0-9A-Za-z_-]{11})\]")
AGE_NOTE, REUPLOAD_NOTE = core.AGE_NOTE, core.REUPLOAD_NOTE
AGE_FAIL = "age-restricted: YouTube wants a sign-in to confirm your age"
# How much of the bar each step fills
STEPS = [("find", "Find", 0.12), ("download", "Download", 0.5), ("clean", "Clean up", 0.06),
         ("tag", "Tag", 0.14), ("albums", "Albums", 0.08), ("genres", "Genres", 0.1), ("sound", "Sound", 0.04), ("lists", "Playlist files", 0.02)]

# yt-dlp's output
ITEM_RE = re.compile(r"\[download\] Downloading item (\d+) of (\d+)")
URL_RE = re.compile(r"Extracting URL: .*(?:v=|youtu\.be/)([0-9A-Za-z_-]{11})")
DEST_RE = re.compile(r"\[download\] Destination: (.+)")
PCT_RE = re.compile(r"\[download\]\s+([\d.]+)%")
SLEEP_RE = re.compile(r"Sleeping ([\d.]+) seconds")
ARCHIVED_RE = re.compile(r"\[download\] (.+?):? has already been recorded in the archive")
ERR_RE = re.compile(r"^ERROR: (?:\[\w+\] ([0-9A-Za-z_-]{11}): )?(.*)")


class Stopped(Exception):
    """The user pressed Stop."""


def _picks(raw, n_tracks: int) -> dict[int, str | None]:
    """{track index: forced video id or None} from the page's picks: ints, or {"i", "video"}
    for an "unsure" match the user said to download anyway."""
    if not isinstance(raw, list) or not raw or len(raw) > MAX_TRACKS:
        raise ValueError("pick at least one song")
    out = {}
    for p in raw:
        i, video = (p, None) if isinstance(p, int) else ((p or {}).get("i"), (p or {}).get("video"))
        if not isinstance(i, int) or isinstance(i, bool) or not 0 <= i < n_tracks:
            raise ValueError("a picked song isn't on that album")
        if video is not None and not (isinstance(video, str) and VIDEO_ID.match(video)):
            raise ValueError("bad YouTube video id")
        if video and video in out.values():
            raise ValueError("two songs can't be the same YouTube video")
        out[i] = video
    return out


def parse_job(job) -> dict:
    """A checked job from the page. Album track lists are read again from MusicBrainz (cached),
    not taken from the page. Jobs of an add-on switched off in Preferences are refused (addons.py), before
    anything is looked up."""
    if isinstance(job, dict):
        addons.check_job(job)
    return _parse_job(job)


def _parse_job(job) -> dict:
    if not isinstance(job, dict):
        raise ValueError("bad download request")
    if job.get("kind") == "links":
        urls = job.get("urls")
        if not isinstance(urls, list) or not 1 <= len(urls) <= MAX_URLS:
            raise ValueError("paste one YouTube link")
        urls = [u.strip() for u in urls if isinstance(u, str)]
        if len(urls) != len(job["urls"]) or not all(core.is_youtube_link(u) for u in urls):
            raise ValueError("that isn't a YouTube link")
        return {"kind": "links", "urls": urls, "label": "YouTube playlist" if any("list=" in u for u in urls) else "YouTube link"}
    if job.get("kind") == "service":   # a Spotify or Apple Music link: its song list is read when the job runs
        url = job.get("url").strip() if isinstance(job.get("url"), str) else ""
        found = servicelinks.describe(url)
        if not found:
            raise ValueError("that isn't a Spotify or Apple Music playlist, album or song link")
        if job.get("synced") is True:   # Update Synced Playlists: only songs no earlier update tried
            saved = {p["url"]: p["name"] for p in myplaylists.read()}
            if url not in saved or not myplaylists.is_service(url):
                raise ValueError("that isn't in Synced Playlists")
            return {"kind": "service", "urls": [url], "service": found[0], "what": found[1], "synced": True,
                    "label": saved[url]}
        if job.get("picks") is None:
            return {"kind": "service", "urls": [url], "service": found[0], "what": found[1], "label": f"{found[0]} {found[1]}"}
        # songs picked in "look again": the link's song list as its last download left it
        kept = missedsongs.service_list(url)
        if not kept:
            raise ValueError("that link's song list is gone; download the link again")
        picks = _picks(job["picks"], len(kept["tracks"]))
        if not all(picks.values()):
            raise ValueError("pick a YouTube upload for each song")
        return {"kind": "service", "urls": [url], "service": found[0], "what": kept["kind"], "picks": picks,
                "label": f"{kept['title']} · {core.plural(len(picks), 'song')} you picked"}
    if job.get("kind") == "album":
        data = musicinfo.release(job.get("release_id"))
        picks = _picks(job.get("picks"), len(data["tracks"]))
        rel = data["release"]
        return {"kind": "album", "release": rel, "tracks": data["tracks"], "picks": picks,
                "label": f"{rel['title']} · {rel['artist']}"}
    if job.get("kind") == "playlists":
        saved = {p["url"]: p["name"] for p in myplaylists.read()}
        urls = job.get("urls")
        if not isinstance(urls, list) or not urls or not all(isinstance(u, str) and u in saved for u in urls):
            raise ValueError("those aren't in Synced Playlists")
        if any(myplaylists.is_service(u) for u in urls):   # myplaylists.update_jobs() gives those their own jobs
            raise ValueError("Spotify and Apple Music playlists update as their own downloads")
        urls = list(dict.fromkeys(urls))
        return {"kind": "playlists", "urls": urls, "names": {u: saved[u] for u in urls},
                "label": saved[urls[0]] if len(urls) == 1 else f"Synced Playlists ({len(urls)})"}
    if job.get("kind") == "import":
        plan = importfolder.load(job.get("token"))   # the folder's songs, as the last scan found them
        if not all(isinstance(job.get(k), bool) for k in ("better", "covers")) \
                or not isinstance(job.get("convert", False), bool):   # convert: optional, off by default
            raise ValueError("bad import request")
        return {"kind": "import", "token": plan["token"], "better": job["better"], "covers": job["covers"],
                "convert": job.get("convert", False),
                "label": f"Import · {Path(plan['folder']).name or plan['folder']}"}
    if job.get("kind") == "rematch":
        if not isinstance(job.get("every"), bool) or not isinstance(job.get("redo_edited"), bool):
            raise ValueError("bad check request")
        folder = job.get("folder")
        if folder is not None and not (isinstance(folder, str) and (folder == "" or core.clean_subdir(folder) == folder)):
            raise ValueError("bad folder")
        root = _root_arg(job, core.load_settings())
        return {"kind": "rematch", "every": job["every"], "redo_edited": job["redo_edited"], "folder": folder, "root": root,
                "label": (f"Check the songs in {folder or 'your music folder'}" if folder is not None
                          else "Check All Songs" if job["every"] else "Check Unmatched Songs")}
    if job.get("kind") == "scan":   # root: one music folder (Music Folders page), missing: all of them
        s = core.load_settings()
        deep = job.get("deep") is True   # songs more than importfolder.SOFT_DEPTH folders down too
        if "root" not in job or job["root"] is None:
            return {"kind": "scan", "root": None, "deep": deep, "label": "Scan Music Folders"}
        root = _root_arg(job, s)
        name = s["folder_label"] if root == 0 else s["extra_folders"][root - 1]["label"]
        return {"kind": "scan", "root": root, "deep": deep, "label": f"Scan {name or core.roots(s)[root][1]}"}
    if job.get("kind") == "edit":
        req = tageditor.check(job.get("request"))
        if req["action"] == "unlock":
            raise ValueError("bad edit request")   # unlocking is an "auto" job: the songs are decided again
        return {"kind": "edit", "request": req, "label": tageditor.label(req)}
    if job.get("kind") == "auto":
        req = tageditor.check({**(job.get("request") or {}), "action": "unlock"})
        return {"kind": "auto", "request": req, "label": tageditor.label(req)}
    if job.get("kind") == "fix":
        req = tageditor.check_fix(job.get("request"))
        return {"kind": "fix", "request": req, "label": tageditor.label(req)}
    if job.get("kind") == "move":
        s = core.load_settings()
        root = _root_arg(job, s)
        dest = appsettings.check_folder(job.get("dest") if isinstance(job.get("dest"), str) else "")
        src = core.roots(s)[root][1]
        if root and any(n != root and appsettings._overlaps(dest, r) for n, r, _m in core.roots(s)):
            raise ValueError("that folder is inside another of your music folders")
        plan = librarymove.check(src, dest)
        return {"kind": "move", "root": root, "dest": str(dest), "plan": plan, "label": f"Move music to {dest}"}
    if job.get("kind") == "forget":   # Music Folder page > an extra folder's Remove: its songs leave the library
        s = core.load_settings()
        root = _root_arg(job, s)
        if not root:
            raise ValueError("the main music folder can't be removed")
        path = s["extra_folders"][root - 1]["path"]
        return {"kind": "forget", "root": root, "dest": path, "label": f"Remove {path} from the library"}
    if job.get("kind") == "regenre":
        raw = job.get("request") or {}
        if not isinstance(raw, dict) or not isinstance(raw.get("unlock"), bool):
            raise ValueError("bad re-file request")
        name = raw.get("name") if isinstance(raw.get("name"), str) else ""
        name = " ".join(name.split())[:80] or core.plural(len(raw.get("ids") or []), "song")
        req = {"ids": tageditor.song_ids(raw.get("ids")), "unlock": raw["unlock"]}
        return {"kind": "regenre", "request": req, "label": f"Re-file genre · {name}"}
    if job.get("kind") == "covers":   # Preferences: full-size covers for the whole library, or files at the new size
        files_only = job.get("files_only") is True
        return {"kind": "covers", "files_only": files_only,
                "label": "Update covers in your files" if files_only else "Find Better Covers"}
    if job.get("kind") == "sound":   # Preferences: hear songs again with the current listening version (or every song)
        every = job.get("all") is True
        return {"kind": "sound", "all": every, "label": "Listen to every song again" if every else "Listen Again"}
    raise ValueError("unknown kind of download")


def _root_arg(job: dict, s: dict) -> int:
    """job["root"]: which music folder (0 the main one, 1.. the extra ones; missing = 0)."""
    root = job.get("root", 0)
    if not isinstance(root, int) or isinstance(root, bool) or not 0 <= root <= len(s["extra_folders"]):
        raise ValueError("unknown music folder")
    return root


def _job_key(job: dict) -> str:
    """What makes two checked jobs the same download, to refuse queueing one twice."""
    return json.dumps({"kind": job["kind"], "urls": job.get("urls"), "picks": job.get("picks"), "token": job.get("token"), "dest": job.get("dest"),
                       "folder": job.get("folder"), "every": job.get("every"), "root": job.get("root"), "files_only": job.get("files_only"),
                       "all": job.get("all"),
                       "release": (job.get("release") or {}).get("id"), "request": job.get("request")}, sort_keys=True)


def songs_to_write(since: float, db: Path = core.LIBRARY_DB) -> bool:
    """Whether the job added songs `beet write` would write: added since it started, not music you put in the
    folder. Without any, beets answers "No matching items to write." and exits 1 (an Update with no new songs,
    every Scan). The library is opened read-only, so a missing one is never created."""
    if not Path(db).is_file():
        return False
    con = sqlite3.connect(f"file:{Path(db).as_posix()}?mode=ro", uri=True)
    try:
        return con.execute("select exists (select 1 from items i where i.added >= ? and not exists (select 1 from "
                           "item_attributes a where a.entity_id = i.id and a.key = 'phx_origin' and a.value = ?))",
                           (since, core.ORIGIN_YOURS)).fetchone()[0] == 1
    finally:
        con.close()


def step_name(cmd: list[str]) -> str:
    """How a crashed step is named: "beets import" ([PY, -m, beets, -c, cfg, import]), a subsystem step by
    its module ("song_matching.identify"), a script run by path by its file name."""
    if cmd[1] != "-m":
        return Path(cmd[1]).name
    return f"beets {cmd[5]}" if cmd[2] == "beets" else cmd[2]


class DownloadRun:
    """One download at a time, in the background. Downloads started while one runs wait in a
    queue (in memory: closing the app forgets it) and start one after another; the run never
    shows as "not running" between two of them, so a re-file or a settings change can't slip in."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: subprocess.Popen | None = None
        self._stopping = False
        self._cut = False      # a filter decided to end the current step early
        self._state: dict = {"running": False, "seq": 0}
        self._key = ""         # _job_key of the running download
        self._queue: list[dict] = []      # [{"qid", "key", "job"}], next first
        self._finished: list[dict] = []   # [{"seq", "label", "result", "summary"}], newest first
        self._qid = 0
        self._wake = threading.Event()    # Stop or "Try Again" while a job waits for the music folder
        self.moved_from: Path | None = None   # the old folder after a "move" job, for "put it in the Recycle Bin"

    # ---------- for the window ----------

    def running(self) -> bool:
        with self._lock:
            return self._state["running"]

    def start(self, job: dict) -> dict:
        """job: a checked job from parse_job() (which may ask MusicBrainz, so callers do it before locking).
        Starts it, or queues it behind the running one; the answer's "queued" says which."""
        key = _job_key(job)
        with self._lock:
            queued = self._state["running"]
            if queued:
                if key == self._key:
                    raise ValueError("that's downloading right now")
                if any(q["key"] == key for q in self._queue):
                    raise ValueError("that's already waiting in the queue")
                if len(self._queue) >= MAX_QUEUE:
                    raise ValueError(f"the queue is full ({MAX_QUEUE} downloads); add more when some have finished")
                self._qid += 1
                self._queue.append({"qid": self._qid, "key": key, "job": job})
            else:
                self._begin(job, key)
        if not queued:
            threading.Thread(target=self._worker, args=(job, False), daemon=True).start()
        return {**self.status(), "queued": queued}

    def stop(self, everything: bool = False) -> bool:
        """Stop the running download; the next queued one then starts, unless everything=True."""
        with self._lock:
            if not self._state["running"]:
                return False
            if everything:
                self._queue = []
            self._stopping = True
            proc = self._proc
            self._state["now"] = "Stopping…"
        self._wake.set()
        if proc:
            core.kill_tree(proc.pid)
        return True

    def folder_back(self) -> None:
        """The window saw the music folder again (or the user pressed Try Again): a waiting job checks now."""
        self._wake.set()

    def unqueue(self, qid) -> bool:
        """Take a waiting download out of the queue. False if it already started (or never was)."""
        with self._lock:
            before = len(self._queue)
            self._queue = [q for q in self._queue if q["qid"] != qid]
            return len(self._queue) < before

    def status(self) -> dict:
        with self._lock:
            st = json.loads(json.dumps(self._state))
            st["queue"] = [{"qid": q["qid"], "label": q["job"]["label"], "kind": q["job"]["kind"],
                            "urls": q["job"]["urls"] if q["job"]["kind"] in ("links", "service") else []} for q in self._queue]
            st["finished"] = [dict(f) for f in self._finished]
        if "steps" in st:
            st["progress"] = _progress(st["steps"])
        return st

    def _begin(self, job: dict, key: str) -> None:
        """Make job the running download. Under the lock; the caller starts its worker thread."""
        album = job["kind"] == "album"
        songs = [{"i": i, "title": job["tracks"][i]["title"], "artist": job["tracks"][i]["artist"],
                  "video": v, "state": "found" if v else "queued", "note": ""} for i, v in sorted(job["picks"].items())] if album else []
        steps = [_first_step(k, n, job, core.load_settings()) for k, n, _ in STEPS]   # may raise: before changing anything
        self._stopping, self._cut, self._key = False, False, key
        self._state = {
            "running": True, "seq": self._state["seq"] + 1, "label": job["label"], "kind": job["kind"],
            "release_id": job["release"]["id"] if album else None, "result": None, "summary": "", "problems": [],
            "now": "Starting", "steps": steps, "songs": songs, "log": [],
        }

    def _end(self, result: str) -> None:
        """The running download is over: record it, then start the next queued one, if any."""
        nxt = None
        with self._lock:
            st = self._state
            for x in st["steps"]:
                if x["state"] == "active":
                    x["state"] = "stopped"
                elif x["state"] == "waiting":   # never got to it
                    x["state"] = "notrun"
            self._finished = ([{"seq": st["seq"], "label": st["label"], "result": result, "summary": st["summary"]}]
                              + self._finished)[:FINISHED_KEEP]
            while self._queue and nxt is None:
                q = self._queue.pop(0)
                try:
                    self._begin(q["job"], q["key"])
                    nxt = q["job"]
                except Exception as e:   # noqa: BLE001 - e.g. settings.json unreadable: skip that one, keep the queue going
                    core.runlog(f"!! couldn't start the queued download {q['job']['label']}: {type(e).__name__}: {e}\n")
            if nxt is None:
                st.update(running=False, result=result, now="")
                self._key = ""
        if nxt is not None:
            threading.Thread(target=self._worker, args=(nxt, True), daemon=True).start()

    # ---------- state, under the lock ----------

    def _set(self, **kw) -> None:
        with self._lock:
            self._state.update(kw)

    def _log(self, line: str) -> None:
        with self._lock:
            self._state["log"] = (self._state["log"] + [line])[-LOG_KEEP:]

    def _problem(self, text: str) -> None:
        with self._lock:
            self._state["problems"].append(text)
            self._state["log"] = (self._state["log"] + ["  Problem: " + text])[-LOG_KEEP:]

    def _step(self, key: str, state: str | None = None, done: int | None = None, total: int | None = None) -> None:
        with self._lock:
            for s in self._state["steps"]:
                if s["key"] == key:
                    if state:
                        s["state"] = state
                    if done is not None:
                        s["done"] = done
                    if total is not None:
                        s["total"] = total

    def _song(self, match, **kw) -> dict | None:
        with self._lock:
            for s in self._state["songs"]:
                if match(s):
                    s.update(kw)
                    return s
        return None

    def _add_song(self, **kw) -> None:
        with self._lock:
            self._state["songs"].append({"i": None, "video": None, "note": "", **kw})

    # ---------- running steps ----------

    def _check(self) -> None:
        if self._stopping:
            raise Stopped

    def _wait_for_folder(self) -> None:
        """Every job needs the music folder. When it isn't there (a drive unplugged), the job waits for
        it, checking every FOLDER_RECHECK seconds, instead of failing; the queue waits behind it."""
        waited = False
        while True:
            st = appsettings.music_status()
            if st["state"] == "ok":
                if waited:
                    self._set(waiting_folder=None, now="Starting")
                    self._log("  The music folder is back")
                return
            if not waited:
                why = "isn't there" if st["state"] == "missing" else "isn't this library's folder"
                self._log(f"  Waiting: the music folder {st['folder']} {why} (plugged in?)")
                waited = True
            self._set(waiting_folder=st["folder"], now="Waiting for your music folder")
            self._wake.wait(FOLDER_RECHECK)
            self._wake.clear()
            self._check()

    def _move(self, job: dict) -> str:
        """A "move" job: copy a music folder's tree to job["dest"], then use it (librarymove.py). The main
        folder: the settings point there (song paths are relative to it). An extra folder: its songs'
        full paths are rewritten (one transaction) and playlist files follow."""
        root = job.get("root", 0)
        src, dest = core.roots(core.load_settings())[root][1], Path(job["dest"])
        plan = librarymove.check(src, dest)   # again: things may have changed while it was queued
        self._step("find", "active", 0, plan["files"])
        self._set(now=f"Copying {core.plural(plan['files'], 'file')} ({plan['copy_bytes'] / 1e9:.1f} GB) to {dest}")
        self._log(f"  Copying {src} to {dest}")
        done = librarymove.copy(src, dest, progress=lambda n, total: self._step("find", done=n, total=total),
                                check_stop=self._check)
        self._step("find", "done", done["files"], done["files"])
        if root:
            self.relocate(root, src, dest)
        else:
            appsettings.moved_to(dest)
            core.write_run_config(core.load_settings())
        self.moved_from = src
        self._log(f"  Copied {core.plural(done['copied'], 'file')}"
                  + (f" ({done['skipped']} were there already)" if done["skipped"] else "") + f"; the music folder is now {dest}")
        return f"Your music is now in {dest}. The old folder is still there."

    @staticmethod
    def relocate(root: int, old: Path, new: Path) -> int:
        """An extra music folder is now at new (moved, or found under another drive letter): its songs'
        paths, its setting, and playlist files that list them. Returns how many songs moved."""
        from playlists import writeplaylists
        moves = librarymove.rewrite_prefix(core.LIBRARY_DB, old, new)
        appsettings.set_extra_path(root, new)
        if moves:
            writeplaylists.relink(moves, core.out_dir(core.load_settings()))
        return len(moves)

    def _forget(self, job: dict, run_cfg: str) -> str:
        """An extra music folder's Remove: its songs leave the library (beets remove, without -d: the
        files are never touched), then the folder leaves the settings."""
        s = core.load_settings()
        root, path = job["root"], job["dest"]
        ids = [i for i, p, _y in core.song_paths() if (f := core.root_of(p, s)) and f[0] == root]
        self._step("find", "active", 0, len(ids))
        self._set(now=f"Taking {core.plural(len(ids), 'song')} out of the library")
        for start in range(0, len(ids), FORGET_BATCH):   # beets' query: "id:1 , id:2 , ..." (an OR)
            query = []
            for i in ids[start:start + FORGET_BATCH]:
                query += [f"id:{i}", ","]
            code = self._stream([core.PY, "-m", "beets", "-c", run_cfg, "remove", "-f"] + query[:-1])
            if code:
                raise RuntimeError("beets couldn't take the songs out of the library")
            self._step("find", done=min(start + FORGET_BATCH, len(ids)))
        appsettings.drop_extra(path)
        self._step("find", "done", len(ids), len(ids))
        return f"{core.plural(len(ids), 'song')} from {path} taken out of the library; the files are still there"

    def _stream(self, cmd: list[str], on_line=None, ytdlp: bool = False) -> int:
        """Run one step; every line goes to last-run.log. on_line(line) handles it for the window."""
        self._check()
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                             errors="replace", env=core.child_env(), creationflags=core.NO_WINDOW, bufsize=1, cwd=PIPELINE)
        with self._lock:
            self._proc, self._cut = p, False
            stop_now = self._stopping   # Stop pressed while this was starting: it found no process to end
        tail = collections.deque(maxlen=5)
        try:
            if stop_now:
                core.kill_tree(p.pid)
            for line in p.stdout:
                core.runlog(line)
                if line.strip():
                    tail.append(line.strip())
                shown = (on_line or core.only_problems)(line.rstrip())
                if shown:
                    self._log(shown)
                if self._cut:
                    core.kill_tree(p.pid)
                    break
        except BaseException:
            # Never leave a step running unwatched: the job would look finished while
            # beets or yt-dlp still writes to the library and newdownloads.
            core.kill_tree(p.pid)
            raise
        finally:
            p.wait()
            with self._lock:
                self._proc = None
        self._check()
        # yt-dlp exits with 1 whenever one song failed, which is reported per song
        if p.returncode and not ytdlp and not self._cut:
            name = step_name(cmd)
            errs = [ln for ln in tail if core.only_problems(ln) and "traceback" not in ln.lower()]
            self._problem(f"{name} crashed: {(errs or list(tail) or [f'exit code {p.returncode}'])[-1]}")
        return p.returncode

    def _sound_progress(self, line: str):
        """sound_measuring.step's "sound: to measure M" / "sound: measured N of M" lines -> the sound step's
        counter, so measuring a whole imported library shows how far it is."""
        m = SOUND_TOTAL.match(line) or SOUND_DONE.match(line)
        if m:
            self._step("sound", done=int(m["done"]) if "done" in m.groupdict() else 0, total=int(m["total"]))
        return core.only_problems(line)

    def _counted(self, key: str, prefixes: tuple[str, ...]):
        """A line handler counting songs done in a step (lines starting with prefixes)."""
        def on_line(line: str):
            if line.strip().startswith(prefixes):
                with self._lock:
                    step = next(s for s in self._state["steps"] if s["key"] == key)
                    step["done"] = min(step["done"] + 1, step["total"] or step["done"] + 1)
            return core.only_problems(line)
        return on_line

    def _find(self, job: dict, gated: dict[int, str] | None = None) -> list[tuple[int, str]]:
        """findtracks.py on the picked tracks that have no video yet. Returns [(track index, video id)] to download.
        gated: {track index: video id} of tracks whose video turned out age-restricted when downloading;
        only someone else's exact upload is searched for those (findtracks --reupload)."""
        if gated:
            want, get = sorted(gated), []
        else:
            want = [i for i, v in sorted(job["picks"].items()) if not v]
            get = [(i, v) for i, v in sorted(job["picks"].items()) if v]
        if not want:
            self._step("find", "skipped")
            return get
        self._step("find", "active", 0, len(want))
        self._set(now=f"Looking for other uploads of {core.plural(len(want), 'age-restricted song')}" if gated
                  else f"Finding {core.plural(len(want), 'song')} on YouTube Music")
        for i in want:
            self._song(lambda s, i=i: s["i"] == i, state="finding")
        tracks = [{**job["tracks"][i], **({"skip": gated[i]} if gated else {})} for i in want]
        FIND_FILE.write_text(json.dumps({"release": job["release"], "tracks": tracks}, ensure_ascii=False), encoding="utf-8")
        pending = list(want)   # findtracks answers in track order
        found: list[tuple[int, str]] = []

        def on_line(line: str):
            parts = line.split(" ", 3)
            if parts[0] == "playlist" and len(parts) > 2:
                return f"  Found the album on YouTube Music ({parts[2]} tracks from its playlist)"
            if parts[0] not in ("found", "unsure", "none", "error", "reupload", "agegated") or len(parts) < 2 or not pending:
                return core.only_problems(line)
            i = pending.pop(0)
            title = job["tracks"][i]["title"]
            with self._lock:
                step = next(s for s in self._state["steps"] if s["key"] == "find")
                step["done"] += 1
            if parts[0] == "found" and len(parts) > 2:
                found.append((i, parts[2]))
                self._song(lambda s: s["i"] == i, state="found", video=parts[2], note=parts[3] if len(parts) > 3 else "")
                return None
            if parts[0] == "unsure" and len(parts) > 2:
                self._song(lambda s: s["i"] == i, state="unsure", video=parts[2], note=parts[3] if len(parts) > 3 else "")
                return f"  Check this match: {title} -> {parts[3] if len(parts) > 3 else parts[2]}"
            if parts[0] == "reupload" and len(parts) > 2:
                found.append((i, parts[2]))
                self._song(lambda s: s["i"] == i, state="found", video=parts[2], note=REUPLOAD_NOTE)
                return f"  Age-restricted on YouTube, using someone else's upload: {title} -> {parts[3] if len(parts) > 3 else parts[2]}"
            if parts[0] == "agegated":
                self._song(lambda s: s["i"] == i, state="agegated", note=AGE_NOTE)
                return f"  Age-restricted on YouTube, no other upload matched: {title}"
            if parts[0] == "none":
                self._song(lambda s: s["i"] == i, state="notfound", note="No match on YouTube Music")
                return f"  Not found on YouTube Music: {title}"
            why = line.split(" ", 2)[2] if len(line.split(" ", 2)) > 2 else "unknown error"
            self._song(lambda s: s["i"] == i, state="searchfail", note=why)
            return f"  Couldn't search for {title} ({why})"

        self._stream([core.PY, "-m", "music_finding.findtracks", str(FIND_FILE), *(["--reupload"] if gated else [])], on_line)
        for i in pending:   # findtracks stopped early (crashed): those weren't searched
            self._song(lambda s, i=i: s["i"] == i, state="searchfail", note="the search stopped early")
        self._step("find", "done")
        return sorted(get + found)

    def _retry_age_gated(self, job: dict, s: dict, get: list[tuple[int, str]], yt: dict) -> list[tuple[int, str]]:
        """Album tracks taken from YouTube Music's album playlist aren't checked before downloading, so an
        age-restricted one only shows up as a failed download. Look for someone else's exact upload of those
        and download what's found. Returns the album's [(track index, video id)] with the new videos in place."""
        with self._lock:
            gated = {x["i"]: x["video"] for x in self._state["songs"]
                     if x["state"] == "retry" and AGE_FAIL in x["note"] and x.get("i") is not None and x.get("video")}
        if not gated:
            return get
        used = {v for i, v in get if i not in gated}
        more = [(i, v) for i, v in self._find(job, gated) if v not in used]
        if not more:
            return get
        for i, v in more:
            self._song(lambda x, i=i: x["i"] == i, video=v)
        again = self._download([f"https://music.youtube.com/watch?v={v}" for _, v in more], s)   # no second retry
        yt["songs"] += again["songs"]
        yt["dead"] += again["dead"]
        yt["blocked"] = yt["blocked"] or again["blocked"]
        swap = dict(more)
        return [(i, swap.get(i, v)) for i, v in get]

    def _one_track_per_video(self, get: list[tuple[int, str]], tracks: list[dict]) -> list[tuple[int, str]]:
        """findtracks can match one video to two tracks. A file can't be both, so only the first track
        downloads; the other is marked (presettags would otherwise skip both)."""
        seen, out = {}, []
        for i, v in get:
            if v in seen:
                self._song(lambda x, i=i: x["i"] == i, state="searchfail",
                           note=f"same YouTube video as “{tracks[seen[v]]['title']}”")
                self._log(f"  Same video found for two tracks, kept for {tracks[seen[v]]['title']} only: {tracks[i]['title']}")
                continue
            seen[v] = i
            out.append((i, v))
        return out

    def _service(self, job: dict) -> tuple[dict, list[tuple[int, str]]]:
        """A Spotify / Apple Music link: read its song list, then find the songs on YouTube Music the way
        an album's are found (_find: same title, version and artist, length within 10 s). Songs picked in
        "look again" (job["picks"]) use the list as the link's last download left it and their picked
        videos. Returns the job with "list", "tracks" and "picks" filled in (for _find, _retry_age_gated
        and the playlist file) and [(track index, video id)] to download."""
        self._step("find", "active")
        picked = job.get("picks")
        if picked:
            data = missedsongs.service_list(job["urls"][0])
            if not data:
                raise RuntimeError("that link's song list is gone; download the link again")
        else:
            self._set(now=f"Reading the {job['service']} {job['what']}")
            try:
                data = servicelinks.read(job["urls"][0])
            except servicelinks.ReadError as e:
                raise RuntimeError(f"couldn't read the {job['service']} {job['what']}: {e}") from e
            data = {**data, "tracks": data["tracks"][:MAX_TRACKS]}
            if not job.get("synced"):   # a synced one keeps its Synced Playlists name
                self._set(label=f"{data['title']} · {data['service']}")
            self._log(f"  {data['service']} {data['kind']} “{data['title']}”: {core.plural(len(data['tracks']), 'song')}")
            if data["cut"]:
                self._log(f"  Only the first {len(data['tracks'])} songs could be read: {data['service']} shows no more "
                          "of a playlist to someone who isn't signed in")
        tracks = data["tracks"]
        if job.get("synced") and not picked:
            picked = self._synced_todo(job["urls"][0], tracks)
            if not picked:
                self._step("find", "done")
                return {**job, "release": None, "tracks": tracks, "list": data, "picks": {}}, []
        for i, t in enumerate(tracks):
            if not picked or i in picked:
                self._add_song(i=i, title=t["title"], artist=t["credit"], length=t["length"],
                               state="found" if (picked or {}).get(i) else "queued",
                               video=(picked or {}).get(i), note=t["album"])
        job = {**job, "release": None, "tracks": tracks, "list": data,
               "picks": picked or {i: None for i in range(len(tracks))}}
        get = self._one_track_per_video(self._find(job), tracks)
        for i, v in get:
            self._song(lambda x, i=i: x["i"] == i, video=v)
        return job, get

    def _synced_todo(self, url: str, tracks: list[dict]) -> dict[int, str | None]:
        """A synced Spotify / Apple playlist's update: {place: video or None (search)} for the songs still
        to get. A song an earlier update downloaded is left out (the playlist file keeps its video); one
        whose video didn't finish downloading gets that video again without a search; one waiting in
        "look again" is left to the user (the same search would find nothing again)."""
        videos, waiting = missedsongs.known_places(url, tracks)
        have = core.archived_ids()
        todo = {i: videos.get(i) for i in range(len(tracks)) if i not in waiting and videos.get(i) not in have}
        held = len(tracks) - len(todo) - len(waiting)
        self._log(f"  {core.plural(len(todo), 'song')} to get, {held} you have"
                  + (f", {len(waiting)} waiting in Look Again" if waiting else ""))
        return todo

    def _keep_misses(self, job: dict) -> None:
        """Album and Spotify / Apple songs with no safe YouTube match (or age-restricted with no exact
        re-upload) go on the "look again" list (missedsongs.py), with what's needed to pick one later.
        Never fails the job."""
        if job["kind"] not in ("album", "service") or "tracks" not in job:
            return
        try:
            with self._lock:
                rows = [dict(x) for x in self._state["songs"] if x.get("i") is not None]
            label = self._state.get("label") or job["label"]
            out, got = [], []
            for x in rows:
                t = job["tracks"][x["i"]]
                if job["kind"] == "album":
                    key, origin = f"album:{job['release']['id']}:{x['i']}", {"kind": "album", "release_id": job["release"]["id"], "i": x["i"]}
                else:
                    key, origin = f"service:{job['urls'][0]}:{x['i']}", {"kind": "service", "url": job["urls"][0], "i": x["i"]}
                if x["state"] in ("done", "downloaded", "archived", "have"):   # found this time: off the list
                    got.append(key)
                if x["state"] not in ("notfound", "agegated"):
                    continue
                out.append({"key": key, "title": t["title"], "artist": t["artist"], "credit": t.get("credit") or t["artist"],
                            "artists": t.get("artist_names") or [t["artist"]], "length": t.get("length"), "why": x["state"],
                            "skip": x.get("video") if x["state"] == "agegated" else None, "from": label, "origin": origin})
            if got:
                missedsongs.drop(got)
            if missedsongs.add(out):
                self._log(f"  {core.plural(len(out), 'song')} without a safe YouTube match: you can look again for "
                          f"{'it' if len(out) == 1 else 'them'} when the downloads are done")
        except Exception as e:   # noqa: BLE001 - the download itself went fine
            core.runlog(f"  couldn't keep the songs without a match for later ({type(e).__name__}: {e})\n")

    def _settle_retries(self) -> None:
        """Songs still waiting to be retried when the run moves on without trying them (Stop, YouTube
        blocking the run, the search stopping early) get their final state; they weren't searched."""
        with self._lock:
            for x in self._state["songs"]:
                if x["state"] == "retry":
                    age = AGE_FAIL in x["note"]
                    x["state"] = "agegated" if age else "failed"
                    x["note"] = AGE_FAIL if age else "not available on YouTube (no other upload was looked for this time)"

    def _download(self, targets: list[str], s: dict, known_only: bool = False, retry: bool = False) -> dict:
        """yt-dlp on the targets, with the download settings (format, archive, pause). Returns {"songs", "blocked", "dead"}.
        known_only: a playlist lists every song it has had; only new ones (already in the list) get a row.
        retry: songs YouTube won't serve (unavailable or age-restricted) are looked for elsewhere afterwards,
        so they show as "retry" instead of failed until that's done."""
        if s["format"] == "mp3":
            # LAME V0 (~245 kbps), as Import a Folder converts: the source is lossy already, so the
            # re-encode should lose as little more as it can
            fmt_args = ["-f", "bestaudio", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
        else:
            fmt_args = ["-f", "bestaudio[ext=m4a]/bestaudio", "-x", "--audio-format", "m4a", "--audio-quality", "160K"]
        pause = int(s.get("pause") or 0)
        pause_args = ["--sleep-requests", "0.75", "--sleep-interval", str(pause), "--max-sleep-interval", str(pause * 2)] if pause else []
        st = {"n": 0, "total": len(targets), "songs": 0, "refused": 0, "blocked": False, "id": None, "title": ""}
        ytlog: list[str] = []
        self._step("download", "active", 0, len(targets))
        self._set(now=f"Starting the download of {core.plural(len(targets), 'song')}")

        def finish_current():
            if st["id"]:
                self._song(lambda x: x["video"] == st["id"] and x["state"] == "downloading", state="downloaded")

        def on_line(line: str):
            ytlog.append(line)
            if m := ITEM_RE.search(line):
                st["n"], st["total"] = int(m.group(1)), int(m.group(2))
                self._step("download", total=st["total"])
                return None
            if m := URL_RE.search(line):
                finish_current()
                st["id"] = m.group(1)
                return None
            if m := ARCHIVED_RE.search(line):
                # A single link: yt-dlp checks the archive before looking the video up, so the id is on the line.
                # In a playlist it's the song's title, and the last id seen belongs to another song.
                said = m.group(1)
                vid = said if VIDEO_ID.match(said) else None if known_only else st["id"]
                note = "Downloaded before (in downloaded.txt)"
                waiting = ("queued", "found")   # never relabel a song that's downloading or done
                hit = self._song(lambda x: x["state"] in waiting and (x["video"] == vid if vid else x["title"].lower() == said.lower()),
                                 state="archived", note=note)
                if not hit and not known_only:
                    self._add_song(title=m.group(1) if vid != m.group(1) else f"YouTube video {vid}", artist="",
                                   video=vid, state="archived", note=note)
                st["n"] = st["n"] or 1
                self._step("download", done=st["n"])
                return None
            if m := DEST_RE.search(line):
                path = Path(m.group(1))
                vid = (ID_IN_NAME.search(path.name) or [None, st["id"]])[1]
                st["id"], st["title"], st["refused"] = vid, core.strip_id(path.stem), 0
                if path.suffix.lower() in (".jpg", ".webp", ".png"):
                    return None
                st["songs"] += 1
                if not self._song(lambda x: x["video"] == vid, state="downloading"):
                    self._add_song(title=st["title"], artist="", video=vid, state="downloading")
                self._step("download", done=max(st["n"], st["songs"]) - 1)
                self._set(now=f"Downloading {st['n'] or st['songs']} of {st['total']}: {st['title']}")
                return f"  {st['title']}"
            if m := SLEEP_RE.search(line):
                self._set(now=f"Waiting {round(float(m.group(1)))} s before the next song (avoids blocking)")
                return None
            if m := PCT_RE.search(line):
                if st["title"]:
                    self._set(now=f"Downloading {st['n'] or st['songs']} of {st['total']}: {st['title']} {m.group(1)}%")
                return None
            if m := ERR_RE.search(line):
                vid, reason = m.group(1) or st["id"], m.group(2)
                if "403" in reason:
                    st["refused"] += 1
                    if st["refused"] >= REFUSED_LIMIT:
                        st["blocked"], self._cut = True, True
                    why = "YouTube refused the download"
                elif any(w in reason.lower() for w in core.AGE_WORDS):
                    why = AGE_FAIL
                elif "unavailable" in reason.lower() or "not available" in reason.lower():
                    why = "not available on YouTube"
                else:
                    why = reason
                state = "agegated" if why.startswith("age-restricted") else "failed"
                # album tracks: only age-restricted ones are looked for again (_retry_age_gated); a pasted
                # playlist's unavailable songs too (Update's swap)
                if retry and (state == "agegated" or (why == "not available on YouTube" and self._state.get("kind") == "links")):
                    state, why = "retry", f"{why}; looking for another upload next"
                # A line naming no video is about the song in progress: never flip one that already finished
                unfinished = ("queued", "found", "downloading")
                if not self._song(lambda x: x["video"] == vid and (m.group(1) or x["state"] in unfinished), state=state, note=why) \
                        and m.group(1) and not known_only:
                    self._add_song(title=vid, artist="", video=vid, state=state, note=why)
                return f"  Will retry: {why}" if state == "retry" else f"  Failed: {why}"
            return None

        try:
            self._stream([core.PY, str(core.YTDLP), "--ffmpeg-location", str(core.BIN), "--remote-components", "ejs:github",
                          *fmt_args, *pause_args, "--embed-thumbnail", "--embed-metadata", "--no-embed-chapters", "--convert-thumbnails", "jpg",
                          "--parse-metadata", ":(?P<meta_genre>)",   # YouTube's category ("Music") would be the genre
                          "--no-overwrites", "--ignore-errors", "--newline", "--download-archive", str(core.ARCHIVE),
                          "-o", str(RAW / "%(title)s [%(id)s].%(ext)s"),
                          "--", *targets], on_line, ytdlp=True)   # "--": a link can never be read as an option
        except Stopped:
            core.record_unavailable(ytlog)   # even when stopped: songs YouTube won't serve aren't retried
            raise
        finish_current()
        self._step("download", "done", st["total"])
        return {"songs": st["songs"], "blocked": st["blocked"], "dead": core.record_unavailable(ytlog)}

    def _swap_pasted(self, s: dict, plists: list[dict], listed: dict, yt: dict) -> None:
        """A pasted playlist's songs YouTube won't serve: Update Synced Playlists' search for another
        upload (playlistrun.swap, the same code), then download what it found."""
        with self._lock:   # failed rows only know the video id; the playlist knows the song
            for x in self._state["songs"]:
                info = listed.get(x["video"]) or {}
                if x["title"] == x["video"] and info.get("title"):
                    x["title"], x["artist"] = info["title"], info.get("artist") or ""
        more = playlistrun.swap(self, plists, listed)
        if not more:
            return
        again = self._download([f"https://music.youtube.com/watch?v={v}" for v in more], s, known_only=True)
        yt["songs"] += again["songs"]
        yt["dead"] += again["dead"]
        yt["blocked"] = yt["blocked"] or again["blocked"]

    def _tag(self, s: dict, run_cfg: str, preset: dict | None, keep: bool = False) -> dict:
        """Everything after downloading: prep, identify, import, then the album-wide and extra steps.
        keep: music the user already had (Import a Folder) with the keep_tags setting on: the files'
        own tags and cover stay, identify only fills in what's missing."""
        n_files = len(core.raw_songs())
        IDENTIFY_RUN.unlink(missing_ok=True)   # albums.py's list of this run's decisions starts empty
        self._step("clean", "active", 0, n_files)
        self._set(now="Fixing cover art and titles")
        if s["square_art"] and not keep:   # a file you already had keeps its own cover as it is
            self._stream([core.PY, "-m", "cover_art.squareart", str(RAW), str(s["file_art_size"])],
                         self._counted("clean", ("art:",)))
        self._stream([core.PY, "-m", "song_matching.cleantitles", str(RAW)])
        if preset:
            PRESET_FILE.write_text(json.dumps(preset, ensure_ascii=False), encoding="utf-8")
            self._stream([core.PY, "-m", "song_matching.presettags", str(PRESET_FILE), str(RAW)])
        self._step("clean", "done", n_files)

        self._step("tag", "active", 0, n_files)
        self._set(now=f"Identifying {core.plural(n_files, 'song')} on MusicBrainz")
        self._stream([core.PY, "-m", "library_management.prunelib", run_cfg])   # forget songs deleted from the folder
        started = time.time() - 1
        decided = self._identify([core.PY, "-m", "song_matching.identify", run_cfg, str(RAW)] + (["--keep-tags"] if keep else []))
        beets_log: list[str] = []

        def on_beets(line: str):
            beets_log.append(line)
            return None

        self._set(now="Adding the songs to your library")
        self._stream([core.PY, "-m", "beets", "-c", run_cfg, "import", "-A", "-q", "-s", str(RAW)], on_beets)
        dupes, current = [], None   # already in the library: beets leaves the extra copy in newdownloads
        for ln in beets_log:
            if ln.strip().startswith(str(RAW)):
                current = Path(ln.strip())
            elif "already in the library" in ln and current:
                dupes.append(current)
        for p in dupes:
            self._log(f"  Skipped, already in your library: {core.strip_id(p.stem)}")
            vid = (ID_IN_NAME.search(p.name) or [None, None])[1]
            self._song(lambda x, vid=vid: x["video"] == vid and vid, state="have", note="Already in your library")
            self._drop_extra(p)
        # songs MusicBrainz/AcoustID didn't answer for on an earlier run: asked again now
        retried = self._identify([core.PY, "-m", "song_matching.identify", run_cfg, "--library", "pending"], progress=False)
        self._step("tag", "done", n_files)

        n_matched = max(decided["identified"] + retried["identified"] - len(dupes), 0)
        album_log = self._after_matching(s, run_cfg, n_matched, max(n_files - len(dupes), 0), since=started)
        return {"files": n_files, "dupes": len(dupes), "asis": decided["unmatched"], "matched": n_matched,
                "pending": decided["pending"] + retried["pending"],
                "albums": sum(1 for ln in album_log if 'album "' in ln or '" -> "' in ln)}

    def _drop_extra(self, p: Path) -> None:
        """The extra copy of a song the library already has (a download or an Import a Folder copy): deleted,
        since the original is still on YouTube or in the folder."""
        try:
            p.unlink()
        except OSError as e:
            self._log(f"  couldn't remove the extra copy {p.name} ({e}), left in newdownloads")

    def _scan(self, s: dict, run_cfg: str, root: int | None = None, deep: bool = False) -> str:
        """Preferences > Scan Music Folder: songs put straight into the music folder are added where they
        are (inplace.py: never moved, renamed or converted), then matched as their folder's matching mode
        allows (identify.py --library ids:), then the album, genre and sound steps. Returns the summary."""
        IDENTIFY_RUN.unlink(missing_ok=True)
        self._step("find", "active")
        self._set(now="Looking for new songs in your music folder")
        self._stream([core.PY, "-m", "library_management.prunelib", run_cfg])   # forget songs deleted from the folder
        found = importfolder.strays(root, deep)
        self._step("find", total=len(found))
        started = time.time() - 1
        to_match: list[int] = []
        if found:
            SCAN_FILES.parent.mkdir(exist_ok=True)
            SCAN_FILES.write_text(json.dumps([str(p) for p in found], ensure_ascii=False), encoding="utf-8")
            SCAN_IDS.unlink(missing_ok=True)
            self._set(now=f"Adding {core.plural(len(found), 'song')} where they are")
            self._stream([core.PY, "-m", "library_management.inplace", run_cfg, str(SCAN_FILES), str(SCAN_IDS)],
                         self._counted("find", ("scan: added",)))
            to_match = json.loads(SCAN_IDS.read_text(encoding="utf-8")) if SCAN_IDS.exists() else []
        added = next((x["done"] for x in self.status()["steps"] if x["key"] == "find"), 0)
        self._step("find", "done", added, len(found))
        self._log(f"  Found {core.plural(len(found), 'new song')} in your music folder; {added} added where they are")
        self._check()
        count: collections.Counter = collections.Counter()
        if to_match:
            self._step("tag", "active", 0, len(to_match))
            # a folder of songs (a CD) is matched as one album first: track count and lengths (cdmatch.py)
            self._set(now="Looking for your folders' albums on MusicBrainz")
            CD_PINS.unlink(missing_ok=True)
            self._stream([core.PY, "-m", "song_matching.cdmatch", run_cfg, str(SCAN_IDS), str(CD_PINS)])
            pinned = json.loads(CD_PINS.read_text(encoding="utf-8")) if CD_PINS.exists() else {}
            if pinned:
                self._log(f"  {core.plural(len(pinned), 'song')} matched as whole albums")
            self._set(now=f"Matching {core.plural(len(to_match), 'song')} on MusicBrainz")
            count = self._identify([core.PY, "-m", "song_matching.identify", run_cfg, "--library", f"ids:{SCAN_IDS}"]
                                   + (["--pin", str(CD_PINS)] if pinned else []))
            self._step("tag", "done")
        else:
            self._step("tag", "skipped")
        if not added:
            for k in ("albums", "genres", "sound"):
                self._step(k, "skipped")
            return "No new songs in your music folder" if not found else "The new songs couldn't be read (see the log)"
        self._after_matching(s, run_cfg, count["identified"], added, since=started)
        parts = [f"{core.plural(added, 'song')} added where they are"]
        if count["identified"]:
            parts.append(f"{count['identified']} matched on MusicBrainz")
        if added - len(to_match):
            parts.append(f"{added - len(to_match)} left as they are (matching off)")
        if count["pending"]:
            parts.append(f"{count['pending']} to check again (MusicBrainz didn't answer)")
        return ", ".join(parts)

    def _identify(self, args: list[str], progress: bool = True) -> collections.Counter:
        """identify.py (inbox or --library); counts its songs by status ("identified", "unmatched",
        "pending") and, with progress, moves the "tag" step's bar."""
        count: collections.Counter = collections.Counter()

        def on_line(line: str):
            text = line.strip()
            m = re.match(r"identify: checking (\d+) ", text)
            if m and progress:
                self._step("tag", done=0, total=int(m.group(1)))
            elif text.startswith("identify: ") and " -> " in text:
                count[text.rsplit(": ", 1)[-1].split(",")[0].strip()] += 1
                if progress:
                    self._step("tag", done=sum(count.values()))
            return core.only_problems(line)

        self._stream(args, on_line)
        return count

    def _after_matching(self, s: dict, run_cfg: str, n_matched: int, n_new: int, since: float | None = None) -> list[str]:
        """Editions, same-named albums, covers, duplicates, genres and sound, after songs got (new) matches.
        Returns albums.py's lines."""
        self._step("albums", "active", 0, n_matched)
        self._set(now="Albums, editions and covers")
        album_log: list[str] = []

        def on_albums(line: str):
            album_log.append(line)
            return core.only_problems(line)

        self._stream([core.PY, "-m", "song_matching.albums", run_cfg] + (["--since", str(since)] if since else []), on_albums)
        dupes_gone = []   # songs that turned out to be in the library twice: one copy stays (dedupe.py)

        def on_dupes(line: str):
            if line.strip().startswith("dupe:") and "kept the second" in line:
                dupes_gone.append(line)
            return core.only_problems(line)

        self._stream([core.PY, "-m", "song_matching.dedupe", run_cfg], on_dupes)
        if dupes_gone:
            self._log(f"  {core.plural(len(dupes_gone), 'song')} turned out to be in your library already: the extra "
                      f"cop{'y' if len(dupes_gone) == 1 else 'ies'} went to the Recycle Bin")
        # covers for new songs and songs moved to another album (older songs: Find Better Covers)
        self._set(now="Album covers")
        self._stream([core.PY, "-m", "cover_art.coverart", run_cfg] + (["--since", str(since)] if since else []))
        self._step("albums", "done", n_matched)

        self._step("genres", "active", 0, n_new)
        self._set(now="Finding their genres")
        self._stream([core.PY, "-m", "genre_filing.fillgenres", run_cfg], self._counted("genres", ("genre:",)))
        if s["replaygain"] and since and songs_to_write(since):
            # beets doesn't always write the loudness values into files it couldn't match. This run's songs
            # only: a library-wide write rewrote every MP3 each time, since ID3v2.3 (for older players) has no
            # artist-sort frame and the sort name never "matched" the file
            added = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(since))
            # never music you put in the folder (its tags are only written by matching, as its folder allows)
            self._stream([core.PY, "-m", "beets", "-c", run_cfg, "write", f"added:{added}..", f"^phx_origin:{core.ORIGIN_YOURS}"])
        self._step("genres", "done")

        # how each song sounds, for the Playlist Builder (library only; every song that needs it, in this run)
        if not addons.on("sound"):   # Preferences > Add-ons: Sound measuring is off
            self._step("sound", "done")
            return album_log
        self._step("sound", "active", 0, n_new)
        self._set(now="Measuring how the songs sound")
        self._stream([core.PY, "-m", "sound_measuring.step", run_cfg], self._sound_progress)
        self._step("sound", "done")
        return album_log

    def _covers(self, job: dict, run_cfg: str) -> str:
        """Preferences > Find Better Covers (cover_art/coverart.py --all: a bigger cover for every album, files
        rewritten at the file cover size) or, after that size changed, --files-only. Returns the summary."""
        self._step("albums", "active")
        self._set(now="Updating covers in your files" if job["files_only"] else "Looking for full-size covers")
        said: list[str] = []
        count = self._counted("albums", ("cover:",))

        def on_line(line: str):
            text = line.strip()
            m = re.match(r"covers: to check (\d+)$", text)
            if m:
                self._step("albums", done=0, total=int(m.group(1)))
            elif text.startswith("covers: "):
                said.append(text[len("covers: "):])
            return count(line)

        code = self._stream([core.PY, "-m", "cover_art.coverart", run_cfg, "--files-only" if job["files_only"] else "--all"], on_line)
        self._step("albums", "done")
        if code:
            return "Covers stopped with a problem (see the log)"
        return f"Covers: {said[-1]}" if said else "Covers checked"

    def _listen_again(self, job: dict, run_cfg: str) -> str:
        """Preferences > Listen Again: sound_measuring.step --upgrade (songs heard by an older listening version)
        or --all (every song). Returns the summary."""
        self._step("sound", "active", 0, 0)
        self._set(now="Listening to every song again" if job["all"] else "Listening to songs again")
        said: list[str] = []

        def on_line(line: str):
            m = SOUND_MEASURED.match(line)
            if m:
                said.append(m["n"])
            return self._sound_progress(line)
        code = self._stream([core.PY, "-m", "sound_measuring.step", run_cfg, "--all" if job["all"] else "--upgrade"], on_line)
        self._step("sound", "done")
        if code:
            return "Listening stopped with a problem (see the log)"
        n = int(said[-1]) if said else 0
        return f"Listened to {core.plural(n, 'song')} again" if n else "Every song was already heard"

    def _rematch(self, job: dict, s: dict, run_cfg: str) -> str:
        """Preferences > Songs without a match: identify.py --library on the unmatched songs (or every
        song, with the current rules), then the steps after matching. Returns the summary."""
        IDENTIFY_RUN.unlink(missing_ok=True)
        self._step("tag", "active")
        self._set(now="Checking songs on MusicBrainz")
        which = "all" if job["every"] else "unmatched"
        if job.get("folder") is not None:   # a folder's matching setting changed: the music you put there
            EDIT_IDS.parent.mkdir(exist_ok=True)
            EDIT_IDS.write_text(json.dumps(core.yours_in(job["folder"], s, job.get("root", 0))), encoding="utf-8")
            which = f"ids:{EDIT_IDS}"
        args = [core.PY, "-m", "song_matching.identify", run_cfg, "--library", which]
        count = self._identify(args + (["--redo-edited"] if job["redo_edited"] else []))
        self._step("tag", "done")
        checked = sum(count.values())
        if checked:
            self._after_matching(s, run_cfg, count["identified"], checked)
        else:
            for k in ("albums", "genres", "sound"):
                self._step(k, "skipped")
            return "Every song already has a match" if not job["every"] else "No songs to check"
        parts = [f"{core.plural(checked, 'song')} checked", f"{count['identified']} matched"]
        if count["unmatched"]:
            parts.append(f"{count['unmatched']} without a match on MusicBrainz")
        if count["pending"]:
            parts.append(f"{count['pending']} couldn't be checked (MusicBrainz didn't answer; tried again next time)")
        return ", ".join(parts)

    def _edit(self, job: dict, s: dict, run_cfg: str) -> str:
        """The Edit sheet's changes (tageditor.py); for "auto" (back to automatic) the unlocked songs are
        then decided again and go through the steps after matching. Returns the summary."""
        req = job["request"]
        if job["kind"] == "fix":
            return self._fix(req, s, run_cfg)
        if job["kind"] == "regenre":
            return self._regenre(req, run_cfg)
        EDIT_REQUEST.write_text(json.dumps(req, ensure_ascii=False), encoding="utf-8")
        changed = []

        def on_line(line: str):
            m = re.match(r"\s*edit: (\d+) changed", line)
            if m:
                changed.append(int(m.group(1)))
            why = EDIT_REFUSED.match(line)
            if why:   # the window says why a song wasn't changed, not only "0 songs"
                self._problem(why["why"].strip())
            return core.only_problems(line)

        self._step("tag", "active")
        self._set(now="Saving your changes" if job["kind"] == "edit" else "Unlocking")
        if job["kind"] == "auto":
            IDENTIFY_RUN.unlink(missing_ok=True)   # albums.py: only the songs decided again below
        self._stream([core.PY, "-m", "library_management.tageditor", run_cfg, str(EDIT_REQUEST)], on_line)
        n = changed[-1] if changed else 0
        if job["kind"] == "edit":
            self._step("tag", "done", n, n)
            what = {"fields": "changed", "cover": "got the new cover", "undo": "put back"}[req["action"]]
            return f"{core.plural(n, 'song')} {what}"
        count: collections.Counter = collections.Counter()
        if tageditor.unlocked_identity(req):
            self._set(now="Matching the songs again on MusicBrainz")
            EDIT_IDS.write_text(json.dumps(req["ids"]), encoding="utf-8")
            count = self._identify([core.PY, "-m", "song_matching.identify", run_cfg, "--library", f"ids:{EDIT_IDS}"])
        self._step("tag", "done")
        self._after_matching(s, run_cfg, count["identified"], len(req["ids"]))
        parts = [f"{core.plural(n, 'song')} back to automatic"]
        if count["pending"]:
            parts.append(f"{count['pending']} couldn't be checked (MusicBrainz didn't answer; tried again next time)")
        return ", ".join(parts)

    def _regenre(self, req: dict, run_cfg: str) -> str:
        """Re-file Genre on an album page: fillgenres.py --ids, after unlocking hand-set genres when asked.
        Returns the summary."""
        self._step("genres", "active", 0, len(req["ids"]))
        if req["unlock"]:
            self._set(now="Unlocking genres")
            EDIT_REQUEST.write_text(json.dumps({"action": "unlock", "ids": req["ids"], "fields": ["genre"]}), encoding="utf-8")
            self._stream([core.PY, "-m", "library_management.tageditor", run_cfg, str(EDIT_REQUEST)])
        self._set(now="Finding their genres")
        EDIT_IDS.write_text(json.dumps(req["ids"]), encoding="utf-8")
        picked: collections.Counter = collections.Counter()
        kept = []

        def on_line(line: str):
            m = re.match(r"\s*genre: .+: (.+)$", line)
            if m:
                if m.group(1).endswith("(set by hand)"):
                    kept.append(line)
                else:   # "Rock", "none found, kept Folk", "none found, Shoegaze -> Rock", "none found"
                    said = m.group(1)
                    picked["no genre" if said == "none found" else said.rsplit(" ", 1)[-1] if said.startswith("none found") else said] += 1
                self._step("genres", done=sum(picked.values()) + len(kept))
            return core.only_problems(line)

        self._stream([core.PY, "-m", "genre_filing.fillgenres", run_cfg, "--ids", str(EDIT_IDS)], on_line)
        self._step("genres", "done")
        parts = [f"{core.plural(sum(picked.values()), 'song')} re-filed"
                 + (": " + ", ".join(f"{g} ({n})" for g, n in picked.most_common(3)) if picked else "")]
        if kept:
            parts.append(f"{len(kept)} kept the genre you set by hand")
        return ", ".join(parts)

    def _fix(self, req: dict, s: dict, run_cfg: str) -> str:
        """"Wrong song?" / "Wrong album?": identify.py decides the songs with the user's pick (--pin), then
        the steps after matching. A song the pick doesn't fit stays as it was. Returns the summary."""
        IDENTIFY_RUN.unlink(missing_ok=True)
        EDIT_IDS.write_text(json.dumps(req["ids"]), encoding="utf-8")
        PINS.write_text(json.dumps({str(i): {"recording": req["recording"], "group": req["group"]} for i in req["ids"]}), encoding="utf-8")
        self._step("tag", "active")
        self._set(now="Matching on MusicBrainz")
        count = self._identify([core.PY, "-m", "song_matching.identify", run_cfg, "--library", f"ids:{EDIT_IDS}", "--pin", str(PINS)])
        self._step("tag", "done")
        self._after_matching(s, run_cfg, count["identified"], len(req["ids"]))
        parts = [f"{core.plural(count['identified'], 'song')} matched"]
        missed = len(req["ids"]) - count["identified"]
        if missed:
            parts.append(f"{missed} left as {'it was' if missed == 1 else 'they were'} (not on that album, or MusicBrainz didn't answer)")
        return ", ".join(parts)

    def _worker(self, job: dict, queued: bool) -> None:
        result = "failed"
        try:
            if queued or job["kind"] in EDIT_KINDS + ("move", "forget"):   # one log for the whole queue; an edit doesn't wipe the last download's
                core.runlog(f"\n{datetime.datetime.now():%Y-%m-%d %H:%M}  {'Next in the queue: ' if queued else ''}{job['label']}")
            else:
                core.start_runlog(f"New window: {job['label']}")
            self._wait_for_folder()
            if job["kind"] == "move":
                self._set(summary=self._move(job))
                result = "done"
                return
            if job["kind"] == "forget":
                self._set(summary=self._forget(job, str(core.write_run_config(core.load_settings()))))
                result = "done"
                return
            s = core.load_settings()
            run_cfg = str(core.write_run_config(s))
            preset, plists, targets, listed = None, None, list(job.get("urls") or []), {}
            if job["kind"] == "links":   # a pasted playlist gets its .m3u8 too, and other uploads of songs YouTube won't serve
                plists, listed = playlistrun.pasted_playlists(self, targets)
            if job["kind"] == "playlists":
                plan = playlistrun.check(self, job)
                plists, targets = plan["plists"], plan["targets"]
                if not targets and not core.raw_songs():   # nothing to download or tag: skip those steps
                    for k in ("download", "clean", "tag", "albums", "genres", "sound"):
                        self._step(k, "skipped")
                    if _with_files(job, plists, s):
                        playlistrun.write_files(self, s, _with_files(job, plists, s))
                    result = "done"
                    self._set(summary="Up to date: no new songs")
                    return
            if job["kind"] in EDIT_KINDS:   # by hand: nothing downloaded or imported
                self._set(summary=self._edit(job, s, run_cfg))
                result = "done"
                return
            if job["kind"] == "scan":   # music put in the folder by hand: added where it is, then matched
                self._set(summary=self._scan(s, run_cfg, job.get("root"), job.get("deep") is True))
                result = "done"
                return
            if job["kind"] == "rematch":   # no downloading: match the library again, then the steps after matching
                self._set(summary=self._rematch(job, s, run_cfg))
                result = "done"
                return
            if job["kind"] == "covers":
                self._set(summary=self._covers(job, run_cfg))
                result = "done"
                return
            if job["kind"] == "sound":
                self._set(summary=self._listen_again(job, run_cfg))
                result = "done"
                return
            imported = None
            if job["kind"] == "import":   # music you already have: copied (or converted) in, then tagged like downloads
                self._step("find", "active")
                self._set(now="Copying songs from the folder")
                imported = importfolder.stage(importfolder.load(job["token"]), job["better"], job["covers"], RAW, self._log,
                                              convert=job.get("convert", False))
                self._step("find", "done", imported["copied"], imported["copied"])
                self._log(f"  Copied {core.plural(imported['copied'], 'song')}" + (f", {imported['converted']} converted" if imported["converted"] else "")
                          + (f", {imported['replaced']} replacing lower-quality copies" if imported["replaced"] else "")
                          + (f"; {imported['failed']} couldn't be copied" if imported["failed"] else ""))
                self._check()
            get = []
            if job["kind"] == "album":
                get = self._one_track_per_video(self._find(job), job["tracks"])
                targets = [f"https://music.youtube.com/watch?v={v}" for _, v in get]
                for i, v in get:
                    self._song(lambda x, i=i: x["i"] == i, video=v)
            if job["kind"] == "service":   # Spotify / Apple Music: from here on like an album's songs
                job, get = self._service(job)
                targets = [f"https://music.youtube.com/watch?v={v}" for _, v in get]
            yt = {"songs": 0, "blocked": False, "dead": 0}
            if targets:
                yt = self._download(targets, s, known_only=job["kind"] == "playlists",
                                    retry=job["kind"] in ("album", "service") or (job["kind"] == "links" and bool(plists)))
                if job["kind"] in ("album", "service") and not yt["blocked"]:
                    get = self._retry_age_gated(job, s, get, yt)
                if job["kind"] == "links" and plists and not yt["blocked"]:   # Update Synced Playlists swaps before downloading (check)
                    self._swap_pasted(s, plists, listed, yt)
                self._settle_retries()
                if yt["blocked"]:
                    self._log("  YouTube is refusing downloads right now, so downloading stopped. "
                              "The songs that did download still get tagged.")
            else:
                self._step("download", "skipped")
            if job["kind"] == "service":   # each place's video (re-uploads included, earlier picks kept)
                ids = missedsongs.remember_list(job["urls"][0], job["list"], dict(get))
                if job["list"]["kind"] == "playlist" and any(ids):
                    plists = [{"title": job["list"]["title"], "ids": [v for v in ids if v], "url": job["urls"][0]}]
            if job["kind"] == "album":
                t = job["tracks"]
                # no recording id (rare): it still downloads, beets tags it the usual way
                preset = {"release": job["release"], "tracks": [{
                    "video_id": v, "recording_id": t[i]["recording_id"], "title": t[i]["title"], "artist": t[i]["artist"],
                    "disc": t[i].get("disc"), "n": t[i].get("n")} for i, v in get if t[i].get("recording_id")]}
            core.clean_raw()
            self._check()
            # Always, even with nothing new: prunelib forgets deleted songs
            # and fillgenres backfills Last.fm tags for older songs on every run.
            tagged = self._tag(s, run_cfg, preset, keep=s["keep_tags"] and job["kind"] == "import")
            if imported:
                importfolder.relink(imported["links"])   # playlist files follow songs replaced by better copies
            if _with_files(job, plists, s):
                playlistrun.write_files(self, s, _with_files(job, plists, s))
            core.clean_raw()
            with self._lock:
                for x in self._state["songs"]:
                    if x["state"] == "downloaded":
                        x["state"] = "done"
            result = "done"
            if imported:
                parts = [f"{core.plural(imported['copied'], 'song')} imported"]
                if imported["replaced"]:
                    parts.append(f"{imported['replaced']} replaced by better copies")
                if tagged and tagged["matched"]:
                    parts.append(f"{tagged['matched']} matched on MusicBrainz")
                if tagged and tagged["dupes"]:
                    parts.append(f"{tagged['dupes']} already in library")
                self._set(summary=", ".join(parts))
            else:
                songs = self.status()["songs"]
                self._set(summary="Up to date: no new songs" if job.get("synced") and not songs
                          else _summary(yt, tagged, songs))
        except Stopped:
            result = "stopped"
            core.clean_raw()   # half-finished files; finished ones stay and are tagged next time
            self._set(summary="Stopped. Anything already downloaded is tagged on the next download.")
        except Exception as e:   # noqa: BLE001 - shown in the window and the log; the run must end cleanly
            core.runlog(f"!! new window download crashed: {type(e).__name__}: {e}\n")
            self._problem(f"{type(e).__name__}: {e}")
            self._set(summary="The download stopped with a problem.")
        finally:
            self._settle_retries()
            self._keep_misses(job)
            if result == "done":
                self._backup()
            self._end(result)

    def _backup(self) -> None:
        """The library's copy in the music folder (core.backup_library), after every job that finished:
        a reinstall or another PC can restore it. A failed backup is logged, never fails the job."""
        try:
            core.backup_library(core.load_settings())
        except (OSError, Exception) as e:   # noqa: BLE001 - sqlite errors too
            core.runlog(f"  couldn't back up the library into the music folder ({type(e).__name__}: {e})")


def _with_files(job: dict, plists: list[dict] | None, s: dict) -> list[dict]:
    """The playlists a job writes files for: a synced playlist's only when it's kept as a playlist
    (myplaylists.keeps; one only for downloading gets none), a pasted playlist link's always."""
    if not plists:
        return []
    if job["kind"] == "playlists" or job.get("synced"):
        only = myplaylists.songs_only(s)
        return [p for p in plists if p.get("url") not in only]
    return plists


def _first_step(key: str, name: str, job: dict, s: dict) -> dict:
    """A step as a job starts: "Find" is "Check" for playlists, links don't search, and only
    pasted playlist links and synced playlists kept as playlists write playlist files."""
    playlists = job["kind"] == "playlists"
    has_lists = (playlists or (job["kind"] == "links" and any("list=" in u for u in job.get("urls") or []))
                 or (job["kind"] == "service" and job["what"] == "playlist"))
    if has_lists and (playlists or job.get("synced")):   # synced: only if one of them is kept as a playlist
        has_lists = bool(_with_files(job, [{"url": u} for u in job.get("urls") or []], s))
    skipped = ((key == "find" and job["kind"] == "links")
               or (key == "lists" and not has_lists)
               or (key == "download" and job["kind"] in ("import", "scan"))
               or (key in ("clean", "lists") and job["kind"] == "scan")
               or (job["kind"] in ("rematch", "auto", "fix") and key in ("find", "download", "clean", "lists"))
               or (job["kind"] == "edit" and key != "tag")
               or (job["kind"] == "regenre" and key != "genres")
               or (job["kind"] in ("move", "forget") and key != "find")
               or (job["kind"] == "covers" and key != "albums")
               or (job["kind"] == "sound" and key != "sound"))
    name = "Covers" if key == "albums" and job["kind"] == "covers" else name
    name = "Remove" if key == "find" and job["kind"] == "forget" else name
    name = ("Check" if key == "find" and playlists else "Copy" if key == "find" and job["kind"] in ("import", "move")
            else "Scan" if key == "find" and job["kind"] == "scan" else name)
    name = "Match" if key == "tag" and job["kind"] in ("rematch", "auto", "fix") else name
    name = "Save" if key == "tag" and job["kind"] == "edit" else name
    # what the step's "N of M" counts, for Activity ("12 of 718 albums")
    unit = ("file" if key == "find" and job["kind"] == "move" else "playlist" if key == "lists" or (key == "find" and playlists)
            else "album" if job["kind"] == "covers" else "song")
    return {"key": key, "name": name, "unit": unit,
            "state": "skipped" if skipped else "waiting", "done": 0, "total": 0}


def _progress(steps: list[dict]) -> float:
    weight = {k: w for k, _, w in STEPS}
    live = [s for s in steps if s["state"] != "skipped"]
    total = sum(weight[s["key"]] for s in live) or 1
    done = 0.0
    for s in live:
        if s["state"] == "done":
            done += weight[s["key"]]
        elif s["state"] == "active" and s["total"]:
            done += weight[s["key"]] * min(s["done"] / s["total"], 1)
    return round(done / total, 3)


def _summary(yt: dict, tagged: dict | None, songs: list[dict]) -> str:
    parts = [f"{core.plural(yt['songs'], 'song')} downloaded"]
    count = collections.Counter(x["state"] for x in songs)
    if yt["blocked"]:
        parts.append("stopped early because YouTube is blocking downloads")
    if count["unsure"]:
        parts.append(f"{count['unsure']} to check")
    if count["notfound"]:
        parts.append(f"{count['notfound']} not found on YouTube Music")
    if count["archived"]:
        parts.append(f"{count['archived']} downloaded before")
    if yt["dead"]:
        parts.append(f"{yt['dead']} unavailable")
    if count["replaced"]:
        parts.append(f"{count['replaced']} replaced by another upload")
    if count["agegated"]:
        parts.append(f"{count['agegated']} age-restricted")
    reuploads = sum(1 for x in songs if x.get("note") == REUPLOAD_NOTE and x["state"] in ("done", "downloaded"))
    if reuploads:
        parts.append(f"{reuploads} from someone else's upload")
    if tagged:
        if tagged["dupes"]:
            parts.append(f"{tagged['dupes']} already in library")
        if tagged["matched"]:
            parts.append(f"{tagged['matched']} matched on MusicBrainz")
        if tagged["asis"]:
            parts.append(f"{tagged['asis']} kept YouTube's info")
        if tagged.get("pending"):
            parts.append(f"{tagged['pending']} couldn't be checked yet (MusicBrainz didn't answer; tried again next time)")
    return ", ".join(parts)
