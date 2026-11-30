# Preferences for the app window (app.pyw). Download settings live in settings.json
# and go through core.py's load_settings()/save_settings() (which keep only the keys
# they know, with their defaults). The theme and the start page go in app-prefs.json. Both are personal files: gitignored and kept out of the release.
import functools
import json
import os
import threading
from pathlib import Path

import core

APP_PREFS = core.PIPELINE / "app-prefs.json"
THEMES = ("dark", "light", "system")
# pages the window can open on (index.html's START_PAGES must match); albums opens on the colour wall
START_PAGES = ("albums", "recent", "artists", "songs", "explore", "builder", "genres", "playlists", "get")
DEFAULT_START = "albums"
CHOICES = {"format": ("aac", "mp3"), "layout": ("flat", "folders")}
SWITCHES = ("square_art", "small_art", "playlist_files", "replaygain", "keep_tags")
MAX_PAUSE = 30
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
            # None until the window saves one (it then sends the theme it remembered itself)
            "theme": _app_prefs().get("theme") if _app_prefs().get("theme") in THEMES else None,
            "start": _app_prefs().get("start") if _app_prefs().get("start") in START_PAGES else DEFAULT_START}


@_locked
def save(changes) -> dict:
    """Checked changes to settings.json; anything not sent stays as it was."""
    if not isinstance(changes, dict) or not changes:
        raise ValueError("nothing to save")
    s = core.load_settings()
    for key, value in changes.items():
        if key in CHOICES and value in CHOICES[key]:
            s[key] = value
        elif key in SWITCHES and isinstance(value, bool):
            s[key] = value
        elif key == "pause" and isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_PAUSE:
            s[key] = value
        elif key == "output_dir" and value == "":   # back to the default folder
            s[key] = ""
        else:
            raise ValueError(f"can't set {key} to {value!r}")
    core.save_settings(s)
    return get()


@_locked
def set_folder(path: str) -> dict:
    """The music folder picked in the folder dialog. Songs already downloaded stay where they are."""
    p = Path(path)
    if not p.is_absolute() or not p.is_dir():
        raise ValueError("that folder doesn't exist")
    s = core.load_settings()
    s["output_dir"] = core.store_dir(p)
    core.save_settings(s)
    return get()


def _save_pref(key: str, value: str) -> dict:
    prefs = {**_app_prefs(), key: value}
    tmp = APP_PREFS.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(prefs, indent=2), encoding="utf-8")
    os.replace(tmp, APP_PREFS)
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
