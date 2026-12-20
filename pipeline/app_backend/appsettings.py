# Preferences for the app window (app.pyw). Download settings live in settings.json
# and go through core.py's load_settings()/save_settings() (which keep only the keys
# they know, with their defaults). The theme and the start page go in app-prefs.json. Both are personal files: gitignored and kept out of the release.
# The music folder: chosen on the first start (first_folder), checked whenever the window asks
# (music_status: is it there, and is it this library's, by the marker file core.py describes), and
# changed only in ways that can't lose songs: set_folder while the library is empty, start_fresh (the
# old library.db kept as a backup) or a "move" job (librarymove.py) that ends in moved_to().
import functools
import json
import os
import secrets
import shutil
import threading
import time
from pathlib import Path

import core

APP_PREFS = core.PIPELINE / "app-prefs.json"
THEMES = ("dark", "light", "system")
# pages the window can open on (index.html's START_PAGES must match); albums opens on the colour wall
START_PAGES = ("albums", "recent", "artists", "songs", "explore", "builder", "genres", "playlists", "get")
DEFAULT_START = "albums"
# minutes left alone on the Albums colour wall before the Wall Show starts; 0 = never (index.html's
# WALL_SHOW_CHOICES must match)
WALL_SHOW_MINUTES = (1, 3, 5, 0)
DEFAULT_WALL_SHOW = 3
# covers across the Wall Show: 0 = as many as the colour wall in the app, else bigger covers
# (index.html's WALL_ACROSS_CHOICES must match)
WALL_ACROSS = (0, 5, 7, 9, 12)
DEFAULT_WALL_ACROSS = 0
WALL_SPEEDS = (12, 24, 48)   # Wall Show drift in px a second: Slow / Medium / Fast (index.html WALL_SPEED_CHOICES)
DEFAULT_WALL_SPEED = 24
PLAY_IN = ("app", "usual")   # Play in the built-in player, or in whatever Windows opens songs with (js/play.js)
DEFAULT_PLAY_IN = "app"
CHOICES = {"format": ("aac", "mp3"), "layout": ("flat", "folders")}
SIZES = {"file_art_size": core.FILE_ART_SIZES, "art_keep": core.ART_KEEP_SIZES}   # cover sizes in px (cover_art/coverart.py)
SWITCHES = ("square_art", "replaygain", "keep_tags", "sound_listen",
            "addon_downloads", "addon_search", "addon_synced", "addon_sound")   # addons.KEYS
MAX_PAUSE = 30
NEW_DOWNLOADS = "Downloads"   # a new library's downloads folder, inside the music folder
MAX_SUBFOLDERS = 200          # top-level folders listed in Preferences with their own matching mode
AUDIO = {".m4a", ".mp3", ".flac", ".wav", ".ogg", ".oga", ".opus", ".wma", ".aif", ".aiff", ".ape", ".wv", ".m4p"}
_lock = threading.Lock()   # the window calls in from several threads: one read-change-save at a time


def _locked(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        with _lock:
            return fn(*args, **kwargs)
    return wrapper


def _app_prefs() -> dict:
    try:
        data = json.loads(APP_PREFS.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def get() -> dict:
    s = core.load_settings()
    return {"settings": s, "folder": str(core.out_dir(s)), "default_folder": not s["output_dir"],
            "downloads": str(core.downloads_path(s)), "first_run": not s["folder_set"],
            # None until the window saves one (it then sends the theme it remembered itself)
            "theme": _app_prefs().get("theme") if _app_prefs().get("theme") in THEMES else None,
            "start": _app_prefs().get("start") if _app_prefs().get("start") in START_PAGES else DEFAULT_START,
            "wall_show": _wall_show(_app_prefs().get("wall_show")),
            "wall_across": _wall_across(_app_prefs().get("wall_across")),
            "wall_speed": _wall_speed(_app_prefs().get("wall_speed")),
            "play_in": _app_prefs().get("play_in") if _app_prefs().get("play_in") in PLAY_IN else DEFAULT_PLAY_IN}


def _choice(value, choices: tuple, default: int | None) -> int | None:
    """value when it's one of the whole-number choices (not a bool, float or text), else default."""
    return value if type(value) is int and value in choices else default


def _wall_show(value) -> int:
    """A saved Wall Show time, or the default when it's missing or not one of the choices."""
    return _choice(value, WALL_SHOW_MINUTES, DEFAULT_WALL_SHOW)


def _wall_across(value) -> int:
    """A saved number of covers across the Wall Show, or the default."""
    return _choice(value, WALL_ACROSS, DEFAULT_WALL_ACROSS)


def _wall_speed(value) -> int:
    """A saved Wall Show speed (px a second), or the default."""
    return _choice(value, WALL_SPEEDS, DEFAULT_WALL_SPEED)


@_locked
def save(changes) -> dict:
    """Checked changes to settings.json; anything not sent stays as it was."""
    if not isinstance(changes, dict) or not changes:
        raise ValueError("nothing to save")
    s = core.load_settings()
    for key, value in changes.items():
        if key in CHOICES and value in CHOICES[key]:
            s[key] = value
        elif key in SIZES and isinstance(value, int) and not isinstance(value, bool) and value in SIZES[key]:
            s[key] = value
        elif key in SWITCHES and isinstance(value, bool):
            s[key] = value
        elif key == "pause" and isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_PAUSE:
            s[key] = value
        elif key == "lastfm_key" and isinstance(value, str) and (not value.strip() or core.LASTFM_KEY_RE.match(value.strip().lower())):
            s[key] = value.strip().lower()   # "" = none (Last.fm only answers Pro accounts' keys since 2026-12-01)
        elif key == "lastfm_key":
            raise ValueError("a Last.fm API key is 32 letters and digits (the \"API key\" on last.fm/api/accounts, not the secret)")
        else:   # the music folder changes through set_folder / start_fresh / a "move" job, never here
            raise ValueError(f"can't set {key} to {value!r}")
    core.save_settings(s)
    return get()


@_locked
def set_songs_only(urls) -> None:
    """Which synced playlists are only for downloading (myplaylists.set_keep / add / remove)."""
    s = core.load_settings()
    s["playlists_songs_only"] = sorted({u for u in urls if isinstance(u, str)})
    core.save_settings(s)


def _new_id() -> str:
    return secrets.token_hex(8)


def _claim(s: dict) -> dict:
    """Write the music folder's marker (adopting the id of one that's there) and keep its id in settings."""
    root = core.out_dir(s)
    marker = root / core.MARKER_NAME
    lib_id = core.marker_id(marker) if marker.is_file() else ""
    lib_id = lib_id or s["library_id"] or _new_id()
    try:
        core.write_marker(root, lib_id)
    except OSError:   # a read-only folder still works; it's just recognised by its songs
        pass
    if s["library_id"] != lib_id:
        s["library_id"] = lib_id
        core.save_settings(s)
    return s


@_locked
def music_status() -> dict:
    """{"state": ok | missing | other, "folder", "first_run"}: whether the music folder is there (and
    is this library's). Marks a folder that has no marker yet."""
    s = core.load_settings()
    state = core.folder_state(s) if s["folder_set"] else "ok"
    if state == "missing" and not s["output_dir"] and not core.library_size():   # the default folder, nothing in it yet
        core.FINAL.mkdir(exist_ok=True)
        state = core.folder_state(s)
    if state == "unclaimed":
        _claim(s)
        state = "ok"
    extras = []
    for n, x in enumerate(s["extra_folders"], 1):   # other music folders: never block anything when missing
        st = core.root_state(n, s)
        if st == "unclaimed" and s["library_id"]:
            try:
                core.write_marker(Path(x["path"]), s["library_id"])
            except OSError:
                pass
            st = "ok"
        extras.append({"path": x["path"], "state": "ok" if st == "unclaimed" else st})
    return {"state": state, "folder": str(core.out_dir(s)), "first_run": not s["folder_set"], "extras": extras}


def check_folder(path: str) -> Path:
    p = Path(path)
    if not p.is_absolute() or not p.is_dir():
        raise ValueError("that folder doesn't exist")
    r = p.resolve()
    if r.parent == r:
        raise ValueError("that's a whole drive; pick a folder on it (or make one), like Music")
    if r == Path.home().resolve():
        raise ValueError("that's your whole user folder; pick a folder inside it, like Music")
    if r == core.PIPELINE or core.PIPELINE in r.parents or r in core.PIPELINE.parents:
        raise ValueError("that folder holds phoenixmp3 itself; pick another (or make a new one inside it)")
    for sys_dir in _system_folders():
        if r == sys_dir or sys_dir in r.parents:
            raise ValueError("that's a Windows or program folder; pick a folder of music")
    return p


def _system_folders() -> list[Path]:
    """Folders that are never music folders: Windows, programs, app data."""
    out = []
    for var in ("SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA", "LOCALAPPDATA"):
        v = os.environ.get(var)
        if v:
            try:
                out.append(Path(v).resolve())
            except OSError:
                pass
    return out


def _inherited(rel: str, matching: dict) -> str:
    """The mode a folder gets from the folders above it (its own setting left out)."""
    parts = rel.split("/")
    for n in range(len(parts) - 1, 0, -1):
        key = "/".join(parts[:n])
        if key in matching:
            return matching[key]
    return matching[""]


def _root(s: dict, root) -> tuple[Path, dict]:
    """(folder, matching) of music folder number root: 0 the main one, 1.. the extra ones."""
    if not isinstance(root, int) or isinstance(root, bool) or not 0 <= root <= len(s["extra_folders"]):
        raise ValueError("unknown music folder")
    _n, path, matching = core.roots(s)[root]
    return path, matching


def _real_subdir(s: dict, rel: str, root: int = 0) -> str:
    """rel checked: a folder inside music folder number root ("" = that folder itself)."""
    if rel and (core.clean_subdir(rel) != rel or not (_root(s, root)[0] / rel).is_dir()):
        raise ValueError("that folder isn't in your music folder")
    return rel


def subfolders(rel: str = "", root: int = 0) -> list[dict]:
    """The folders inside one folder of a music folder (rel "" = the top; root 0 = the main folder, 1..
    the extra ones), each with its own matching mode ("" = same as the folder above), the mode it would
    get from above, and whether it has folders inside. The downloads folder, Playlists and hidden folders
    are left out (Music Folder page)."""
    s = core.load_settings()
    base_root, matching = _root(s, root)
    rel = _real_subdir(s, rel if isinstance(rel, str) else "", root)
    base = base_root / rel if rel else base_root
    skip = {"Playlists"} if root == 0 else set()
    downloads = s["downloads_dir"] if root == 0 else None   # shown, marked: always matched in full
    out = []
    try:
        dirs = sorted((d for d in base.iterdir() if d.is_dir() and not d.name.startswith(".")), key=lambda d: d.name.lower())
    except OSError:
        return []
    for d in dirs:
        key = f"{rel}/{d.name}" if rel else d.name
        if key in skip:
            continue
        try:
            inside = any(x.is_dir() and not x.name.startswith(".") for x in d.iterdir())
        except OSError:
            inside = False
        out.append({"name": d.name, "path": key, "matching": matching.get(key, ""),
                    "inherited": _inherited(key, matching), "children": inside, "downloads": key == downloads})
        if len(out) >= MAX_SUBFOLDERS:
            break
    return out


def folder_info() -> dict:
    """Everything the Music Folder page shows: the folder and whether it's there, songs, downloads
    folder, the matching default, and the library backup kept in the folder."""
    s = core.load_settings()
    st = music_status()
    root = core.out_dir(s)
    extras = [{**x, "index": n, "songs": core.songs_in_root(s, n), "matching": s["extra_folders"][n - 1]["matching"][""],
               "label": s["extra_folders"][n - 1]["label"]} for n, x in enumerate(st["extras"], 1)]
    return {**st, "downloads": str(core.downloads_path(s)), "songs": core.songs_in_root(s, 0), "extras": extras, "label": s["folder_label"],
            "matching": s["matching"][""], "backup": core.backup_info(root) if st["state"] == "ok" else None}


@_locked
def restore_library(replace: bool = False) -> dict:
    """Use the library backed up in the music folder (a reinstall, another PC): its library.db and the
    files that go with it come into the app; settings keep this music folder. replace=False refuses when
    the library already has songs; with replace the files they'd overwrite are kept as "-before-<date>"."""
    s = core.load_settings()
    root = core.out_dir(s)
    src = core.backup_dir(root)
    if not (src / "library.db").is_file():
        raise ValueError("there's no library backed up in that folder")
    if core.library_size() and not replace:
        raise ValueError("your library has songs; start a new library there first")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    for name in ("library.db",) + core.BACKUP_FILES:
        here = core.PIPELINE / name
        if (src / name).is_file() and here.exists() and name not in ("settings.json", "app-prefs.json"):
            core.replace_file(here, here.with_name(f"{here.stem}-before-{stamp}{here.suffix}"))
    shutil.copy2(src / "library.db", core.LIBRARY_DB)
    for name in core.BACKUP_FILES:
        if name in ("settings.json", "app-prefs.json") or not (src / name).is_file():
            continue
        shutil.copy2(src / name, core.PIPELINE / name)
    if not APP_PREFS.exists() and (src / "app-prefs.json").is_file():
        shutil.copy2(src / "app-prefs.json", APP_PREFS)
    try:   # the backed-up settings (format, layout, matching...), but this music folder
        saved = json.loads((src / "settings.json").read_text(encoding="utf-8"))
        s.update({k: v for k, v in saved.items() if k in core.DEFAULTS and k not in ("output_dir", "folder_set", "library_id")})
    except (OSError, ValueError):
        pass
    s.update(folder_set=True, library_id="")
    core.save_settings(s)
    _claim(core.load_settings())
    return {**get(), "songs": core.library_size()}


@_locked
def set_matching(folder: str, mode: str, root: int = 0) -> dict:
    """folder "" = the default for music you put in music folder number root; any folder inside it
    ("CDs", "CDs/Dad") sets its own (mode "" = the same as the folder above)."""
    s = core.load_settings()
    _path, current = _root(s, root)
    folder = _real_subdir(s, folder if isinstance(folder, str) else "", root)
    if mode not in core.MATCHING_MODES and not (folder and mode == ""):
        raise ValueError("unknown matching mode")
    matching = dict(current)
    if mode:
        matching[folder] = mode
    else:
        matching.pop(folder, None)
    if root == 0:
        s["matching"] = matching
    else:
        s["extra_folders"] = [{**x, "matching": matching} if n == root else x for n, x in enumerate(s["extra_folders"], 1)]
    core.save_settings(s)
    return get()


def _overlaps(a: Path, b: Path) -> bool:
    a, b = a.resolve(), b.resolve()
    return a == b or a in b.parents or b in a.parents


@_locked
def set_label(root: int, label: str) -> dict:
    """A music folder's own name on the Music Folders page ("" = show its path). Optional."""
    s = core.load_settings()
    _root(s, root)
    if not isinstance(label, str) or len(label) > core.LABEL_MAX * 2:
        raise ValueError(f"a name of up to {core.LABEL_MAX} characters")
    label = core.clean_label(label)
    if root == 0:
        s["folder_label"] = label
    else:
        s["extra_folders"] = [{**x, "label": label} if n == root else x for n, x in enumerate(s["extra_folders"], 1)]
    core.save_settings(s)
    return {"root": root, "label": label}   # not folder_info(): it takes this lock again (music_status)


@_locked
def add_extra(path: str) -> dict:
    """Another music folder: music added where it is (Scan Music Folder), never moved or downloaded into.
    Not inside the main folder or another extra one (or the other way round)."""
    p = check_folder(path)
    s = core.load_settings()
    for _n, root, _m in core.roots(s):
        if _overlaps(p, root):
            raise ValueError("that folder is inside one of your music folders (or holds one); pick another")
    if not s["library_id"]:
        _claim(s)
        s = core.load_settings()
    try:
        core.write_marker(p, s["library_id"])
    except OSError as e:
        raise ValueError(f"phoenixmp3 can't write in that folder ({e.strerror or e})") from e
    s["extra_folders"] = s["extra_folders"] + [{"path": str(p), "matching": {"": core.DEFAULT_MATCHING}}]
    core.save_settings(s)
    return {**get(), "index": len(s["extra_folders"]), "has_music": has_music(p)}


@_locked
def drop_extra(path: str) -> None:
    """After a "forget" job took its songs out of the library: the extra folder leaves the settings."""
    s = core.load_settings()
    s["extra_folders"] = [x for x in s["extra_folders"] if os.path.normcase(x["path"]) != os.path.normcase(path)]
    core.save_settings(s)


@_locked
def set_extra_path(root: int, path: Path) -> None:
    s = core.load_settings()
    s["extra_folders"] = [{**x, "path": str(path)} if n == root else x for n, x in enumerate(s["extra_folders"], 1)]
    core.save_settings(s)


def check_locate(root: int, path: str) -> Path:
    """"It moved" (another drive letter, renamed): the folder picked must carry this library's marker."""
    s = core.load_settings()
    _root(s, root)
    p = check_folder(path)
    mid = core.marker_id(p / core.MARKER_NAME)
    if not mid or mid != s["library_id"]:
        raise ValueError("that isn't the folder phoenixmp3 is missing (it has no marker of this library)")
    for n, other, _m in core.roots(s):
        if n != root and _overlaps(p, other):
            raise ValueError("that folder is inside another of your music folders")
    return p


def has_music(p: Path) -> bool:
    """Any song file in the folder or its subfolders (stops at the first)."""
    for _root, _dirs, files in os.walk(p):
        if any(Path(f).suffix.lower() in AUDIO for f in files):
            return True
    return False


@_locked
def first_folder(path: str | None) -> dict:
    """The first-start screen: the folder picked (None = music_library next to the app). New libraries
    get a Downloads folder inside, so downloads don't mix with music that's already there."""
    s = core.load_settings()
    if s["folder_set"]:
        raise ValueError("the music folder is already set; change it in Preferences")
    if path is None:
        core.FINAL.mkdir(exist_ok=True)
        p = core.FINAL
    else:
        p = check_folder(path)
    s.update(output_dir=core.store_dir(p), downloads_dir=NEW_DOWNLOADS, folder_set=True, library_id="")
    core.save_settings(s)
    try:   # there from the start, so it's clear where downloads go
        (p / NEW_DOWNLOADS).mkdir(exist_ok=True)
    except OSError:
        pass
    _claim(s)
    return {**get(), "has_music": has_music(p), "backup": core.backup_info(p)}


@_locked
def set_folder(path: str) -> dict:
    """Switch to another music folder while the library is empty (nothing to move or lose)."""
    p = check_folder(path)
    if core.library_size():
        raise ValueError("your library has songs: move them there, or start a new library there")
    s = core.load_settings()
    s.update(output_dir=core.store_dir(p), library_id="")
    core.save_settings(s)
    _claim(s)
    return {**get(), "has_music": has_music(p), "backup": core.backup_info(p)}


@_locked
def start_fresh(path: str) -> dict:
    """Preferences > Change… > Start a new library there: the old library.db is kept as a backup
    (library-before-<date>.db, next to it) and the new folder starts empty; its songs come in with
    Scan Music Folder. downloaded.txt stays, so Synced Playlists don't download old songs again."""
    p = check_folder(path)
    s = core.load_settings()
    if p == core.out_dir(s):
        raise ValueError("that's the music folder already")
    try:   # saved in its own folder too, so choosing that folder again opens it (restore_library)
        if core.folder_state(s) in ("ok", "unclaimed"):
            core.backup_library(s)
    except Exception:   # noqa: BLE001 - the library.db copy below is still kept
        pass
    if core.LIBRARY_DB.exists():
        backup = core.LIBRARY_DB.with_name(f"library-before-{time.strftime('%Y%m%d-%H%M%S')}.db")
        core.replace_file(core.LIBRARY_DB, backup)
    s.update(output_dir=core.store_dir(p), downloads_dir=NEW_DOWNLOADS, library_id="")
    core.save_settings(s)
    try:
        (p / NEW_DOWNLOADS).mkdir(exist_ok=True)
    except OSError:
        pass
    _claim(s)
    return {**get(), "has_music": has_music(p), "backup": core.backup_info(p)}


@_locked
def moved_to(path: Path) -> dict:
    """After a "move" job copied the library: use the new folder (same library, same id)."""
    s = core.load_settings()
    s["output_dir"] = core.store_dir(path)
    core.save_settings(s)
    _claim(s)
    return get()


@_locked
def set_downloads(path: str) -> dict:
    """Where downloads go: the music folder or a folder inside it. Songs already downloaded stay put."""
    s = core.load_settings()
    root = core.out_dir(s).resolve()
    p = Path(path).resolve()
    if p != root and root not in p.parents:
        raise ValueError("pick a folder inside your music folder")
    p.mkdir(parents=True, exist_ok=True)
    s["downloads_dir"] = core.clean_subdir(p.relative_to(root).as_posix()) if p != root else ""
    core.save_settings(s)
    return get()


def _save_pref(key: str, value: str | int) -> dict:
    prefs = {**_app_prefs(), key: value}
    tmp = APP_PREFS.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(prefs, indent=2), encoding="utf-8")
    core.replace_file(tmp, APP_PREFS)
    return get()


@_locked
def set_theme(theme) -> dict:
    if theme not in THEMES:
        raise ValueError("unknown theme")
    return _save_pref("theme", theme)


@_locked
def set_start(page) -> dict:
    """The page the window opens on (Preferences > Appearance > Start page)."""
    if page not in START_PAGES:
        raise ValueError("unknown page")
    return _save_pref("start", page)


@_locked
def set_wall_show(minutes) -> dict:
    """Minutes on the Albums wall before the Wall Show starts (Preferences > Appearance); 0 = never."""
    if _choice(minutes, WALL_SHOW_MINUTES, None) is None:
        raise ValueError("unknown Wall Show time")
    return _save_pref("wall_show", minutes)


@_locked
def set_wall_across(covers) -> dict:
    """Covers across the Wall Show (Preferences > Appearance)."""
    if _choice(covers, WALL_ACROSS, None) is None:
        raise ValueError("unknown number of covers")
    return _save_pref("wall_across", covers)


@_locked
def set_wall_speed(speed) -> dict:
    """How fast the Wall Show drifts, px a second (Preferences > Appearance)."""
    if _choice(speed, WALL_SPEEDS, None) is None:
        raise ValueError("unknown Wall Show speed")
    return _save_pref("wall_speed", speed)


@_locked
def set_play_in(where) -> dict:
    """Where Play plays songs (Preferences > Playing): the built-in player or the usual one."""
    if where not in PLAY_IN:
        raise ValueError("unknown player")
    return _save_pref("play_in", where)
