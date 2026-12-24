# What the app's pieces share: where things are, settings and the beets run-config,
# yt-dlp's download archive and the songs YouTube won't serve, the environment every
# step runs in, and small helpers (reading a link with yt-dlp, the run log). The app
# window (app.pyw), downloadrun.py, playlistrun.py, myplaylists.py, appsettings.py and
# genrerules.py use it, along with most pipeline steps.
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.parse
from contextlib import closing
from pathlib import Path

import installdir

APP_NAME = "phoenixmp3"

PIPELINE = Path(__file__).resolve().parent
MUSIC = PIPELINE.parent
BIN = PIPELINE / "bin"
LIBS = PIPELINE / "libs"
RAW = PIPELINE / "newdownloads"
# song files newdownloads may hold: downloads are m4a/mp3, Import a Folder keeps other formats as they are
SONG_EXTS = frozenset({".m4a", ".mp3", ".flac", ".wav", ".ogg", ".oga", ".opus", ".wma",
                       ".aif", ".aiff", ".ape", ".wv"})
FINAL = installdir.FINAL                     # music_library (installdir.py: the old name, moving it)
YTDLP = PIPELINE / "yt-dlp-master" / "yt_dlp" / "__main__.py"
RUNLOG = PIPELINE / "last-run.log"
ARCHIVE = PIPELINE / "downloaded.txt"        # yt-dlp's list of already downloaded IDs
UNAVAILABLE = PIPELINE / "unavailable.txt"   # IDs YouTube won't serve
REPLACED = PIPELINE / "replaced.txt"         # other uploads found for those
PLAYLISTS = installdir.PLAYLISTS             # where it's made; installdir.playlists_file() is where it is
SETTINGS_FILE = PIPELINE / "settings.json"
LIBRARY_DB = PIPELINE / "library.db"         # beets' library (config.yaml's "library")
MARKER_NAME = ".phoenixmp3"                  # hidden file in the music folder: which library it is
SAMPLE_SONGS = 25                            # songs looked for when a folder has no marker yet
BACKUP_NAME = ".phoenixmp3-backup"           # hidden folder in the music folder: a copy of the library
BACKUP_FILES = ("settings.json", "downloaded.txt", "unavailable.txt", "replaced.txt", "playlists.txt",
                "my-genres.txt", "my-genres.yaml", "app-prefs.json")
ORIGIN_YOURS = "yours"                      # phx_origin of music matched where it is (Scan Music Folder)
MATCHING_MODES = ("off", "fill", "full")
LABEL_MAX = 60                               # characters in a music folder's own name
DEFAULT_MATCHING = "fill"
RUN_CONFIG = PIPELINE / "run-config.yaml"    # beets config overlay, rebuilt each run

PLAYLISTS_TEMPLATE = """\
# phoenixmp3 - Synced Playlists
# Put one YouTube / YouTube Music, Spotify or Apple Music playlist link per line, then save this file.
# "Update Synced Playlists" in the app downloads only the songs you don't have yet.
# Lines starting with # are ignored, so you can label your playlists:
#
# Gym
# https://music.youtube.com/playlist?list=PLxxxxxxxx
"""

DEFAULTS = {
    "lastfm_key": "",         # the user's own Last.fm API key (only a Pro account's key works since 2026-12-01)
    "format": "aac",          # aac or mp3
    "layout": "flat",         # flat or folders
    "output_dir": "",         # "" means FINAL
    "downloads_dir": "",      # where downloads go, inside the music folder ("" = the music folder itself)
    "folder_set": False,      # the music folder was chosen (the first-start screen asks until it is)
    "library_id": "",         # written into the music folder's marker file, so a different folder isn't taken for it
    "matching": {"": "fill"},  # music you put in the folder: off / fill / full per folder (see matching_for)
    "extra_folders": [],      # other music folders: [{"path", "matching", "label"}], music added where it is (see roots)
    "folder_label": "",       # the main music folder's name on the Music Folders page ("" = its path)
    "square_art": True,
    "file_art_size": 500,     # px of the cover copied into music files (FILE_ART_SIZES; cover_art/coverart.py)
    "art_keep": 1200,         # px of the full-size covers the app keeps (ART_KEEP_SIZES; 0 = the original)
    "playlist_files": False,  # before 2026-12-19: one switch for every synced playlist; now only read once, when
                              # playlists_songs_only was never set (myplaylists.songs_only)
    "playlists_songs_only": None,  # synced playlists only for downloading (no playlist file): their links
    "replaygain": False,
    "keep_tags": True,        # Import a Folder / Scan Music Folder: the files' own tags stay, gaps get filled
    "sound_listen": True,     # sound_measuring.step also hears each whole song (sound_measuring.listen, ~0.5-0.8 s a song)
    "pause": 10,              # seconds between songs, so YouTube doesn't block us
    # Preferences > Add-ons (addons.py): parts of the app that can be switched off, all on by default
    "addon_downloads": True,
    "addon_search": True,
    "addon_synced": True,
    "addon_sound": True,
}
FILE_ART_SIZES = (300, 500, 1000)   # Small (older players), Medium, Large (phones, Plex)
ART_SAME_AS_FILES = -1              # art_keep: the app keeps covers only as big as the files' (a tiny app)
ART_KEEP_SIZES = (1200, 0, ART_SAME_AS_FILES)   # 1200 = up to 1200 px, 0 = as big as the source
LAYOUTS = {
    "flat": "$artist - $title",
    "folders": "$artist/%if{$album,$album,Singles}/$title",
}

NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

# Run helper steps with python.exe rather than pythonw.exe. A pythonw child has
# no console, so every console tool it starts (ffmpeg, deno, fpcalc) would flash
# up its own window.
_console_py = Path(sys.executable).with_name("python.exe")
PY = str(_console_py) if _console_py.exists() else sys.executable

# yt-dlp errors that won't go away by retrying. Kept specific on purpose: an
# outdated yt-dlp says "Requested format is not available", and a bare "not
# available" used to mark whole playlists as dead after one broken run.
_ERR_RE = re.compile(r"ERROR: \[youtube\] ([0-9A-Za-z_-]{11}): (.+)")
_PERMANENT = ("video unavailable", "video is not available", "not made this video available",
              "private video", "has been removed", "copyright", "terminated",
              "confirm your age", "inappropriate", "members-only", "join this channel")
_NOT_PERMANENT = ("requested format", "on this app", "not a bot")
AGE_WORDS = ("confirm your age", "inappropriate for some users")   # same as findcopy.AGE_WORDS
# how the window words an age-restricted song (downloadrun.py and playlistrun.py)
AGE_NOTE = "YouTube wants a sign-in to confirm your age, and no other upload matched"
REUPLOAD_NOTE = "Someone else's upload: YouTube's own needs a sign-in to confirm your age"
# Since 2026-12-01 Last.fm answers only API keys of paid (Pro) accounts (error 33); beets' shared key isn't one.
LASTFM_PRO_ERROR = 33
LASTFM_PRO_NOTE = "Last.fm now only answers apps with a paid Last.fm Pro key"


LASTFM_KEY_RE = re.compile(r"^[0-9a-f]{32}$")


def own_lastfm_key() -> str:
    """The user's own Last.fm key from Preferences, or "" when none is set."""
    own = load_settings().get("lastfm_key") or ""
    return own if LASTFM_KEY_RE.match(own) else ""


def lastfm_key() -> str:
    """The Last.fm API key to use: the user's own from Preferences, else beets' shared one."""
    own = own_lastfm_key()
    if own:
        return own
    from beets import plugins
    return plugins.LASTFM_KEY


def lastfm_get(url: str, timeout: int = 20, agent: str | None = None) -> dict:
    """A Last.fm API answer as JSON. Last.fm sends its errors (error 33 "Pro Required" too) with an
    HTTP error status and a JSON body: that body is returned, so callers read "error" either way."""
    import urllib.error
    import urllib.request
    try:
        req = urllib.request.Request(url, headers={"User-Agent": agent} if agent else {})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read().decode("utf-8", "replace"))
        except ValueError:
            raise e from None
        if isinstance(body, dict) and "error" in body:
            return body
        raise


# Settings. The output folder is saved as "" (default) or relative to the app
# folder, so moving or renaming the folder doesn't break it.

def out_dir(s):
    p = Path(s.get("output_dir") or installdir.default_dir())
    return p if p.is_absolute() else MUSIC / p


def store_dir(path):
    p = Path(path)
    if p in (FINAL, installdir.default_dir()):
        return ""
    try:
        return str(p.relative_to(MUSIC))
    except ValueError:
        return str(p)


def load_settings():
    s = dict(DEFAULTS)
    saved = {}
    try:
        saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
        s.update({k: v for k, v in saved.items() if k in DEFAULTS})
    except (OSError, ValueError):
        pass
    s.update(art_settings(saved if isinstance(saved, dict) else {}))
    # Older versions saved a full path. Reset it if it's the default folder or
    # points into a folder that has since been renamed.
    p = Path(s["output_dir"]) if s["output_dir"] else None
    if p and p.is_absolute() and (p in (FINAL, installdir.OLD_FINAL) or (p.name in (FINAL.name, installdir.OLD_FINAL.name) and not p.parent.exists())):
        s["output_dir"] = ""
    elif p and p.is_absolute():
        s["output_dir"] = store_dir(p)
    s["downloads_dir"] = clean_subdir(s["downloads_dir"])
    s["matching"] = clean_matching(s["matching"])
    s["extra_folders"] = clean_extra(s["extra_folders"])
    s["folder_label"] = clean_label(s["folder_label"])
    if not s["folder_set"] and LIBRARY_DB.exists():   # an install from before the first-start screen: it has its folder
        s["folder_set"] = True
    return s


def _size_in(value, sizes: tuple, default: int) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value in sizes else default


def art_settings(saved: dict) -> dict:
    """The two cover sizes from saved settings. Before 2026-12-02 a "small_art" switch chose 300 px
    instead of 500 for files; a saved one still counts until the new setting is saved."""
    old = 300 if saved.get("small_art") is True else DEFAULTS["file_art_size"]
    return {"file_art_size": _size_in(saved.get("file_art_size", old), FILE_ART_SIZES, DEFAULTS["file_art_size"]),
            "art_keep": _size_in(saved.get("art_keep"), ART_KEEP_SIZES, DEFAULTS["art_keep"])}


def clean_subdir(value) -> str:
    """A folder inside the music folder as settings keep it ("Downloads", "Music/New"); "" for the music
    folder itself or anything that would point outside it."""
    if not isinstance(value, str):
        return ""
    p = Path(value.strip())
    if not value.strip() or p.is_absolute() or p.drive or any(part in ("..", ".") for part in p.parts):
        return ""
    return p.as_posix()


def downloads_path(s) -> Path:
    return out_dir(s) / s["downloads_dir"] if s["downloads_dir"] else out_dir(s)


# Music the user put in the music folder (Scan Music Folder) stays where it is: its library entry has
# phx_origin "yours", and nothing moves, renames or converts it. How much MusicBrainz may change its tags
# is set per folder (settings "matching": {"": default, "CDs": ..., longest prefix wins):
#   off   matching never writes to the file (genres and the rest are kept in the library only)
#   fill  the file's own tags stay, only missing ones are filled in (identify --keep-tags style locks)
#   full  MusicBrainz decides everything and can overwrite its tags
# Downloads and Import a Folder copies are the app's own: always full, laid out in the downloads folder.

def is_yours(item) -> bool:
    return item.get("phx_origin") == ORIGIN_YOURS


def clean_matching(value) -> dict:
    out = {"": DEFAULT_MATCHING}
    if isinstance(value, dict):
        for k, v in value.items():
            if v in MATCHING_MODES and isinstance(k, str) and (k == "" or clean_subdir(k)):
                out[clean_subdir(k) if k else ""] = v
    return out


def clean_label(value) -> str:
    """A music folder's own name (optional): plain text, at most LABEL_MAX characters."""
    if not isinstance(value, str):
        return ""
    return re.sub(r"[\x00-\x1f\x7f]", "", value).strip()[:LABEL_MAX]


def clean_extra(value) -> list[dict]:
    """settings["extra_folders"]: [{"path": absolute, "matching": {...}}], other entries dropped."""
    out, seen = [], set()
    for x in value if isinstance(value, list) else []:
        path = x.get("path") if isinstance(x, dict) else None
        if isinstance(path, str) and Path(path).is_absolute() and os.path.normcase(path) not in seen:
            seen.add(os.path.normcase(path))
            out.append({"path": str(Path(path)), "matching": clean_matching(x.get("matching")), "label": clean_label(x.get("label"))})
    return out


def roots(s) -> list[tuple[int, Path, dict]]:
    """Every music folder: (0, the main one, its matching), then (1.., each extra folder, its matching)."""
    return [(0, out_dir(s), s["matching"])] + [(n, Path(x["path"]), x["matching"]) for n, x in enumerate(s["extra_folders"], 1)]


def _rel(path: Path, root: Path) -> str | None:
    """path relative to root as "a/b", or None when it isn't inside (text only: no disk access, so a
    drive that's unplugged or slow never stalls this)."""
    p, r = os.path.normcase(os.path.normpath(str(path))), os.path.normcase(os.path.normpath(str(root)))
    if p == r:
        return ""
    if p.startswith(r.rstrip(os.sep) + os.sep):
        return Path(str(path)[len(r.rstrip(os.sep)) + 1:]).as_posix()
    return None


def root_of(path, s) -> tuple[int, Path, dict, str] | None:
    """(index, root, matching, path relative to it) of the music folder a file is in (the innermost)."""
    p = Path(os.fsdecode(path) if isinstance(path, bytes) else path)
    if not p.is_absolute():
        p = out_dir(s) / p
    best = None
    for n, root, matching in roots(s):
        rel = _rel(p, root)
        if rel is not None and (best is None or len(str(root)) > len(str(best[1]))):
            best = (n, root, matching, rel)
    return best


def mode_in(matching: dict, rel: str) -> str:
    best = ""
    for k in matching:
        if k and (rel == k or rel.startswith(k + "/")) and len(k) > len(best):
            best = k
    return matching[best]


def matching_for(path, s) -> str:
    """The matching mode of the folder a file is in (a file outside every music folder: the main default)."""
    found = root_of(path, s)
    return mode_in(found[2], found[3]) if found else s["matching"][""]


def item_matching(item, s) -> str:
    return matching_for(item.path, s) if is_yours(item) else "full"


def song_paths() -> list[tuple[int, Path, bool]]:
    """(id, path as stored, yours) of every song, read-only."""
    if not LIBRARY_DB.exists():
        return []
    with closing(sqlite3.connect(f"file:{LIBRARY_DB.as_posix()}?mode=ro", uri=True)) as db:
        yours = {r[0] for r in db.execute("select entity_id from item_attributes where key = 'phx_origin' and value = ?", (ORIGIN_YOURS,))}
        return [(i, Path(os.fsdecode(raw) if isinstance(raw, bytes) else raw), i in yours) for i, raw in db.execute("select id, path from items")]


def yours_in(folder: str, s, root: int = 0) -> list[int]:
    """Library ids of the music you put in a folder ("" = all of it) of music folder number root."""
    out = []
    for song_id, p, yours in song_paths():
        found = root_of(p, s) if yours else None
        if found and found[0] == root and (not folder or found[3] == folder or found[3].startswith(folder + "/")):
            out.append(song_id)
    return out


def songs_in_root(s, root: int) -> int:
    return sum(1 for _i, p, _y in song_paths() if (f := root_of(p, s)) and f[0] == root)


def may_write(item, s) -> bool:
    """Whether the automatic steps (identify, albums, fillgenres) may write this song's file. Not when its
    folder's matching is off, and not while music you put in a folder carries names guessed from its file
    or folder names (inplace.py's phx_name_guess, dropped once MusicBrainz confirms the song): a guess
    like "Old Stuff" for the artist of Music/Old Stuff/Mix 2/track.mp3 stays in the library only."""
    if is_yours(item) and item.get("phx_name_guess"):
        return False
    return item_matching(item, s) != "off"


# The music folder can be anywhere (another drive, an SSD that gets unplugged). A small hidden marker
# file in it holds the library's id, so an empty or different folder that turns up at the same path
# (another drive given the same letter) isn't mistaken for the library and nothing gets pruned.

def folder_state(s) -> str:
    """"ok", "unclaimed" (the library's folder, no marker yet: appsettings.music_status() writes one),
    "missing" (not there) or "other" (a folder that isn't this library's). Reads only."""
    root = out_dir(s)
    try:
        if not root.is_dir():
            return "missing"
        marker = root / MARKER_NAME
        if marker.is_file():
            mid = marker_id(marker)
            if not s["library_id"] or mid == s["library_id"] or library_size() == 0:
                return "ok" if mid and mid == s["library_id"] else "unclaimed"
            return "other"
        return "unclaimed" if _songs_found(root) else "other"
    except OSError:
        return "missing"


def root_state(n: int, s) -> str:
    """folder_state for music folder number n: an extra folder is "ok", "unclaimed" (no marker:
    appsettings.music_status writes one), "missing" or "other" (another library's marker)."""
    if n == 0:
        return folder_state(s)
    path = Path(s["extra_folders"][n - 1]["path"])
    try:
        if not path.is_dir():
            return "missing"
        marker = path / MARKER_NAME
        if not marker.is_file():
            return "unclaimed"
        mid = marker_id(marker)
        return "other" if s["library_id"] and mid and mid != s["library_id"] else "ok"
    except OSError:
        return "missing"


def marker_id(marker: Path) -> str:
    try:
        data = json.loads(marker.read_text(encoding="utf-8"))
        return data.get("library", "") if isinstance(data, dict) else ""
    except (OSError, ValueError):
        return ""


def write_marker(root: Path, library_id: str) -> None:
    """Raises OSError if the folder can't be written to."""
    marker = root / MARKER_NAME
    if marker.exists():   # hidden files refuse to be overwritten on Windows: unhide first
        _set_hidden(marker, False)
    marker.write_text(json.dumps({"library": library_id, "app": "phoenixmp3"}) + "\n", encoding="utf-8")
    _set_hidden(marker, True)


def _set_hidden(path: Path, hidden: bool) -> None:
    if os.name != "nt":
        return
    import ctypes
    k32 = ctypes.windll.kernel32
    attrs = k32.GetFileAttributesW(str(path))
    if attrs != 0xFFFFFFFF:
        k32.SetFileAttributesW(str(path), (attrs | 0x2) if hidden else (attrs & ~0x2))


# A copy of the library kept in the music folder itself (BACKUP_DIR), refreshed after every job: the
# working library.db stays in the app, but a reinstall or another PC pointed at the folder can restore
# it (appsettings.restore_library), with the download history, Synced Playlists and settings that go with it.

def backup_dir(root: Path) -> Path:
    return root / BACKUP_NAME


def backup_library(s) -> Path | None:
    """Copy library.db (sqlite's backup API: consistent even while it's open) and the small personal
    files into the music folder. Returns the folder, or None when there's nothing to back up. Raises OSError."""
    if not LIBRARY_DB.exists():
        return None
    dest = backup_dir(out_dir(s))
    dest.mkdir(exist_ok=True)
    _set_hidden(dest, True)
    tmp = dest / "library.db.tmp"
    tmp.unlink(missing_ok=True)
    with closing(sqlite3.connect(f"file:{LIBRARY_DB.as_posix()}?mode=ro", uri=True)) as src, closing(sqlite3.connect(tmp)) as out:
        src.backup(out)
    replace_file(tmp, dest / "library.db")
    for f in BACKUP_FILES:
        p = PIPELINE / f
        if p.is_file():
            shutil.copy2(p, dest / f)
    return dest


def backup_info(root: Path) -> dict | None:
    """{"songs", "when"} of the library backed up in a music folder, or None."""
    db = backup_dir(root) / "library.db"
    try:
        when = db.stat().st_mtime
        with closing(sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)) as c:
            songs = c.execute("select count(*) from items").fetchone()[0]
    except (OSError, sqlite3.Error):
        return None
    return {"songs": songs, "when": when}


def library_size() -> int:
    if not LIBRARY_DB.exists():
        return 0
    with closing(sqlite3.connect(f"file:{LIBRARY_DB.as_posix()}?mode=ro", uri=True)) as db:
        try:
            return db.execute("select count(*) from items").fetchone()[0]
        except sqlite3.Error:   # a library.db beets hasn't set up yet
            return 0


def _songs_found(root: Path) -> bool:
    """True when the library is empty or some of its songs are in root (a sample, so it's quick)."""
    if not LIBRARY_DB.exists():
        return True
    with closing(sqlite3.connect(f"file:{LIBRARY_DB.as_posix()}?mode=ro", uri=True)) as db:
        try:
            rows = db.execute("select path from items order by random() limit ?", (SAMPLE_SONGS,)).fetchall()
        except sqlite3.Error:
            return True
    if not rows:
        return True
    for (raw,) in rows:
        p = Path(os.fsdecode(raw) if isinstance(raw, bytes) else raw)
        if (p if p.is_absolute() else root / p).exists():
            return True
    return False


REPLACE_TRIES = 10    # os.replace attempts while a file is briefly locked
REPLACE_WAIT = 0.05   # seconds, growing each try: about 2 s in all, so a save never hangs for long


def replace_file(src, dst) -> None:
    """os.replace that waits out Windows' brief locks: antivirus and the search indexer open a file
    that was just written for a moment, and replacing it then fails with "Access is denied". Only that
    is retried; any other error, or a lock that outlasts the tries, is raised."""
    for attempt in range(1, REPLACE_TRIES + 1):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == REPLACE_TRIES:
                raise
            time.sleep(REPLACE_WAIT * attempt)


def write_text(path: Path, text: str) -> None:
    """Save a text file whole: written next to it first, then swapped in, so a crash can't leave half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    replace_file(tmp, path)


def save_settings(s):
    # Write then rename: reading a half-written file would fall back to the defaults,
    # and the next save would keep those (the new window reads settings from other threads).
    tmp = SETTINGS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(s, indent=2), encoding="utf-8")
    replace_file(tmp, SETTINGS_FILE)


def write_run_config(s):
    plugins = "musicbrainz chroma versionguard" + (" replaygain" if s["replaygain"] else "")
    lines = [
        "# Generated from settings.json on every run.",
        f"directory: {json.dumps(out_dir(s).as_posix())}",
        "paths:",
        f"  singleton: {json.dumps((s['downloads_dir'] + '/' if s['downloads_dir'] else '') + LAYOUTS[s['layout']])}",
        f"plugins: {plugins}",
        f"pluginpath: [{json.dumps((PIPELINE / 'beetsplugins').as_posix())}]",
    ]
    if s["replaygain"]:
        lines += ["replaygain:", "  backend: ffmpeg", "  auto: yes"]
    RUN_CONFIG.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return RUN_CONFIG





# Saved playlists, download archive, unavailable songs




def archived_ids():
    try:
        lines = ARCHIVE.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return set()
    return {ln.split()[-1] for ln in lines if ln.strip()}


def unavailable_ids():
    try:
        lines = UNAVAILABLE.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return set()
    return {ln.split()[0] for ln in lines if ln.strip() and not ln.startswith("#")}


def age_restricted_ids():
    """Songs in unavailable.txt because YouTube wants a sign-in to confirm the viewer's age."""
    try:
        lines = UNAVAILABLE.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return set()
    return {ln.split()[0] for ln in lines if ln.strip() and not ln.startswith("#")
            and any(w in ln.lower() for w in AGE_WORDS)}


def record_unavailable(log_lines):
    """Add songs that failed for a permanent reason to unavailable.txt, so they
    don't show up as new on every playlist check. Returns how many were added,
    not counting age-restricted ones."""
    known = unavailable_ids() | archived_ids()
    found = {}
    for ln in log_lines:
        m = _ERR_RE.search(ln)
        if not m or m.group(1) in known:
            continue
        why = m.group(2).lower()
        if any(p in why for p in _PERMANENT) and not any(p in why for p in _NOT_PERMANENT):
            found[m.group(1)] = m.group(2).strip()
    if found:
        with UNAVAILABLE.open("a", encoding="utf-8") as f:
            for vid, why in found.items():
                f.write(f"{vid}  # {why}\n")
    # age-restricted ones are reported on their own (the window shows them per song)
    return sum(1 for why in found.values() if not any(w in why.lower() for w in AGE_WORDS))


def is_youtube_link(url):
    try:
        u = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    return u.scheme in ("http", "https") and (
        host == "youtu.be" or host == "youtube.com" or host.endswith(".youtube.com"))


def replacements():
    """{old id: new id} from replaced.txt. The new id is "" when no other
    upload was found, so the song isn't searched for again."""
    out = {}
    try:
        lines = REPLACED.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return out
    for ln in lines:
        parts = ln.split("#")[0].split()
        if len(parts) >= 2:
            out[parts[0]] = "" if parts[1] == "-" else parts[1]
    return out


def dead_note(entries, dead):
    """"  (3 from another copy, 2 unavailable)" for a playlist summary."""
    have, rep, age = archived_ids(), replacements(), age_restricted_ids()
    ids = [e.get("id") for e in entries if e.get("id") in dead]
    swapped = sum(1 for i in ids if rep.get(i) in have)
    gated = sum(1 for i in ids if i in age and rep.get(i) not in have)
    gone = len(ids) - swapped - gated
    parts = ([f"{swapped} from another copy"] if swapped else []) + \
            ([f"{gated} age-restricted"] if gated else []) + \
            ([f"{gone} unavailable"] if gone else [])
    return f"  ({', '.join(parts)})" if parts else ""


# Helpers

def runlog(line):
    try:
        with RUNLOG.open("a", encoding="utf-8", errors="replace") as f:
            f.write(line if line.endswith("\n") else line + "\n")
    except OSError:
        pass


def child_env():
    env = os.environ.copy()
    env["PYTHONPATH"] = str(LIBS)
    env["BEETSDIR"] = str(PIPELINE)
    env["FPCALC"] = str(BIN / "fpcalc.exe")
    env["PATH"] = str(BIN) + os.pathsep + env.get("PATH", "")
    env["PIP_USER"] = "0"
    env["PYTHONNOUSERSITE"] = "1"   # ignore packages installed elsewhere on the PC
    # Song names can have characters the Windows console encoding can't print
    # (yt-dlp swaps "/" in titles for a lookalike Unicode slash), which used to
    # crash the helpers halfway through a folder.
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    return env


def plural(n, word):
    return f"{n} {word}" + ("" if n == 1 else "s")


def strip_id(name):
    return re.sub(r"\s*\[[0-9A-Za-z_-]{11}\]$", "", name)


def kill_tree(pid):
    # taskkill /T also ends the ffmpeg/deno processes yt-dlp started.
    subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)],
                   creationflags=NO_WINDOW, capture_output=True, check=False)


def clean_raw():
    """Delete leftovers from newdownloads: cover art from failed downloads and
    half-finished files. A song file whose ID isn't in downloaded.txt didn't
    finish (yt-dlp only records it once it's done), so it goes too and gets
    downloaded again next time."""
    if not RAW.exists():
        return
    done = archived_ids()
    for p in RAW.iterdir():
        if not p.is_file():
            continue
        ext = p.suffix.lower()
        m = re.search(r"\[([0-9A-Za-z_-]{11})\]", p.name)
        unfinished = ext in (".m4a", ".mp3") and m and m.group(1) not in done
        if ext in (".jpg", ".webp", ".png", ".part", ".ytdl") or ".temp." in p.name or unfinished:
            try:
                p.unlink()
            except OSError:
                pass


def raw_songs():
    if not RAW.exists():
        return []
    return [p for p in RAW.iterdir() if p.suffix.lower() in SONG_EXTS]


def start_runlog(what):
    """Start last-run.log afresh for a new run."""
    import datetime
    try:
        RUNLOG.write_text(f"{datetime.datetime.now():%Y-%m-%d %H:%M}  {what}\n", encoding="utf-8")
    except OSError:
        pass


def lookup(url):
    """Get a link's info and track list from yt-dlp without downloading."""
    out = subprocess.run(
        [PY, str(YTDLP), "--flat-playlist", "--dump-single-json",
         "--remote-components", "ejs:github", "--", url],
        capture_output=True, text=True, env=child_env(),
        creationflags=NO_WINDOW, timeout=120, check=False
    )
    # On failure yt-dlp prints "null" or nothing, with the reason on stderr.
    data = json.loads(out.stdout) if out.stdout.strip() else None
    if not isinstance(data, dict):
        err = [ln for ln in (out.stderr or "").splitlines() if "ERROR" in ln]
        msg = err[-1] if err else "yt-dlp couldn't read this link"
        raise RuntimeError(msg.replace("ERROR: ", "", 1))
    return data


def only_problems(line):
    """A step's output line worth showing (warnings, errors), reworded; None for the rest."""
    low = line.lower()
    # Needs the colon so a song called "Human Error" doesn't count. No \b in
    # front, so Python's "ValueError: ..." (the line that says what went
    # wrong after a traceback) is shown too.
    if ("skipped (" in low or "lookup failed" in low or "traceback" in low
            or "couldn't" in low or re.search(r"(error|exception)\b:", low)):
        return f"  Warning: {line.strip()}"
    return None
