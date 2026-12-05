# Playlist files for the Playlist Builder: the .m3u8 files in <music folder>\Playlists, the same
# folder writeplaylists.py fills for Synced Playlists, so every player and sync tool sees them.
#  - list(): every playlist file, with how many songs it has and whether it belongs to one of
#    Synced Playlists ("synced": Update Synced Playlists rewrites it, so the builder opens it read-only)
#  - read(name): its songs as library ids (lines matched to library files; others are counted)
#  - save(name, ids, replace): writes the file (relative paths, like writeplaylists.py), never over
#    a synced playlist, and over an existing one only when replace is true
#  - add(name, ids): appends songs to one of your own playlists (right-click > Add to playlist)
#  - membership(): which playlists each song is in (the Songs page's "In playlists" filter and column)
# A line is a path relative to the playlist (what this app writes), a full path, or a file:/// URL (what
# foobar2000, VLC and MusicBee may write): all three find their library song, so add() never adds it twice.
import functools
import json
import os
import threading
import urllib.parse
import urllib.request
from contextlib import closing
from pathlib import Path

from app_backend import appdata
from . import myplaylists
from core import load_settings, replace_file
from .writeplaylists import m3u_line, safe_name

MAX_SONGS = 20000
_lock = threading.Lock()   # the window calls in on several threads: one read-change-write of a file at a time


def _locked(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        with _lock:
            return fn(*args, **kwargs)
    return wrapper


def folder() -> Path:
    return appdata.output_dir(load_settings()) / "Playlists"


def _synced_names() -> set[str]:
    """File names Synced Playlists writes: from YouTube's titles (and the labels you gave them)."""
    names = {safe_name(t) for t in myplaylists._titles().values() if t}
    names |= {safe_name(p["name"]) for p in myplaylists.read()}
    return {n.lower() for n in names}


def _library_paths() -> tuple[dict, dict]:
    """{normalised file path: song id} and {song id: (path, length, artist, title)}."""
    by_path, by_id = {}, {}
    if not appdata.has_library():
        return by_path, by_id
    out = appdata.output_dir(load_settings())
    with closing(appdata.open_db()) as db:
        for rid, path, length, artist, title in db.execute("select id, path, length, artist, title from items"):
            p = Path(appdata.as_text(path))
            p = p if p.is_absolute() else out / p
            by_path[os.path.normcase(os.path.abspath(p))] = rid
            by_id[rid] = (p, length or 0, artist or "", title or "")
    return by_path, by_id


def _key(playlist: Path, line: str) -> str:
    """The normalised file path a playlist line points at (the keys of _library_paths' by_path)."""
    if line[:5].lower() == "file:":
        url = urllib.parse.urlparse(line)
        host = url.netloc if url.netloc.lower() not in ("", "localhost") else ""
        line = urllib.request.url2pathname(f"//{host}{url.path}" if host else url.path)
    return os.path.normcase(os.path.abspath(playlist.parent / line))


def _lines(path: Path) -> list[str]:
    return [ln.strip() for ln in path.read_text(encoding="utf-8-sig", errors="replace").splitlines()
            if ln.strip() and not ln.startswith("#")]


def list_all() -> list[dict]:
    d = folder()
    if not d.is_dir():
        return []
    synced = _synced_names()
    out = []
    for f in sorted(d.glob("*.m3u8"), key=lambda p: p.stem.lower()):
        try:
            n = len(_lines(f))
        except OSError:
            continue
        out.append({"name": f.stem, "songs": n, "synced": f.stem.lower() in synced, "modified": int(f.stat().st_mtime)})
    return out


def _file(name: str) -> Path:
    if not isinstance(name, str) or not name.strip():
        raise ValueError("give the playlist a name")
    clean = safe_name(name.strip())
    if len(clean) > 120:
        raise ValueError("that name is too long")
    return folder() / f"{clean}.m3u8"


def read(name: str) -> dict:
    f = _file(name)
    if not f.exists():
        raise ValueError("that playlist file isn't there any more")
    by_path, _ = _library_paths()
    ids, missing = [], 0
    for ln in _lines(f):
        rid = by_path.get(_key(f, ln))
        if rid is None:
            missing += 1
        elif rid not in ids:
            ids.append(rid)
    return {"name": f.stem, "ids": ids, "missing": missing, "synced": f.stem.lower() in _synced_names()}


@_locked
def save(name: str, ids, replace: bool = False) -> dict:
    f = _file(name)
    if f.stem.lower() in _synced_names():
        raise ValueError("that name belongs to one of your synced playlists, which Update rewrites: pick another name")
    if f.exists() and not replace:
        raise ValueError("a playlist with that name already exists")
    if not isinstance(ids, list) or not ids or len(ids) > MAX_SONGS or \
            not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
        raise ValueError("the playlist needs at least one song")
    _, by_id = _library_paths()
    lines = ["#EXTM3U"]
    for rid in dict.fromkeys(ids):
        if rid not in by_id:
            continue   # removed from the library meanwhile
        path, length, artist, title = by_id[rid]
        lines += [f"#EXTINF:{round(length)},{artist} - {title}", m3u_line(path, f.parent)]
    if len(lines) == 1:
        raise ValueError("none of those songs are in the library any more")
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".m3u8.tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    replace_file(tmp, f)
    return {"name": f.stem, "songs": (len(lines) - 1) // 2}


def _check_ids(ids) -> None:
    if not isinstance(ids, list) or not ids or len(ids) > MAX_SONGS or \
            not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
        raise ValueError("pick at least one song")


@_locked
def add(name: str, ids) -> dict:
    """Appends songs to one of your own playlist files (Add to playlist): songs already in it are left out, and
    every line already there stays as it is (songs not in the library too). Never a synced playlist."""
    f = _file(name)
    if f.stem.lower() in _synced_names():
        raise ValueError("that's one of your synced playlists, which Update rewrites: add to your own playlists only")
    if not f.exists():
        raise ValueError("that playlist file isn't there any more")
    _check_ids(ids)
    by_path, by_id = _library_paths()
    have = {by_path.get(_key(f, ln)) for ln in _lines(f)}
    wanted = [rid for rid in dict.fromkeys(ids) if rid in by_id]
    new = [rid for rid in wanted if rid not in have]
    if new:
        lines = [ln.rstrip() for ln in f.read_text(encoding="utf-8-sig", errors="replace").splitlines() if ln.strip()]
        if not lines or lines[0] != "#EXTM3U":
            lines.insert(0, "#EXTM3U")
        for rid in new:
            path, length, artist, title = by_id[rid]
            lines += [f"#EXTINF:{round(length)},{artist} - {title}", m3u_line(path, f.parent)]
        tmp = f.with_suffix(".m3u8.tmp")
        tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
        replace_file(tmp, f)
    return {"name": f.stem, "added": len(new), "already": len(wanted) - len(new)}


def membership() -> dict:
    """{song id (as text, for the page): [names of the playlist files it's in]}, synced ones too."""
    d = folder()
    if not d.is_dir():
        return {}
    by_path, _ = _library_paths()
    out: dict[str, list] = {}
    for f in sorted(d.glob("*.m3u8"), key=lambda p: p.stem.lower()):
        try:
            lines = _lines(f)
        except OSError:
            continue
        for rid in dict.fromkeys(by_path.get(_key(f, ln)) for ln in lines):
            if rid is not None:
                out.setdefault(str(rid), []).append(f.stem)
    return out


if __name__ == "__main__":
    print(json.dumps(list_all(), indent=1, ensure_ascii=False))
