# Synced Playlists for the new app window (app.pyw): the YouTube, Spotify and Apple Music
# playlists saved in playlists.txt (in the pipeline folder; installdir.py moves an older one there).
# One link per line; a short "# Name"
# comment right above a link is its name. Adding appends "# Name" + the link, removing
# takes out the link and its name line, and every other line (your own comments, the
# instructions at the top) stays as it was. check() says which songs are new: yt-dlp lists a
# YouTube playlist; a Spotify / Apple Music one is read like a pasted link (servicelinks.py) and
# compared with what its last update found (missedsongs.known_places). update_jobs() turns an
# Update into downloads: one "playlists" job for the YouTube ones, a "service" job per other link.
# Each one is either kept as a playlist (Update writes its .m3u8, it's in the sidebar) or only for
# downloading its songs: the second kind's links are in settings.json's playlists_songs_only
# (songs_only(), set_keep()); playlistdelete.py deletes one, with or without its songs.
import json
import threading

import core
import installdir
from app_backend import appsettings
from music_finding import missedsongs, servicelinks

TITLES = installdir.PIPELINE / "cache" / "playlist-titles.json"   # YouTube's names, for unnamed playlists
MAX_NAME = 40
NOT_A_PLAYLIST = "that isn't a YouTube, YouTube Music, Spotify or Apple Music playlist link"
THUMBS = 4
_lock = threading.Lock()


def _label(line: str) -> str | None:
    """The name in a "# Name" line, or None if it's another kind of comment."""
    text = line.strip().lstrip("#").strip()
    if not line.strip().startswith("#") or not text or len(text) >= MAX_NAME or "http" in text or "playlist" in text.lower():
        return None
    return text


def _lines() -> list[str]:
    try:
        return installdir.playlists_file().read_text(encoding="utf-8-sig").splitlines()
    except FileNotFoundError:
        return []


def _titles() -> dict:
    """YouTube's own title for each playlist, remembered from its last check."""
    try:
        return json.loads(TITLES.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _remember_title(url: str, title: str) -> None:
    with _lock:
        titles = _titles()
        if not title or titles.get(url) == title:
            return
        titles[url] = title
        try:
            TITLES.parent.mkdir(exist_ok=True)
            tmp = TITLES.with_suffix(".tmp")
            tmp.write_text(json.dumps(titles, ensure_ascii=False, indent=1), encoding="utf-8")
            core.replace_file(tmp, TITLES)
        except OSError:
            pass   # only a nicer name; the next check tries again


def songs_only(s: dict | None = None, urls=None) -> set[str]:
    """The synced playlists that are only for downloading. Never chosen yet (older settings): the one
    switch Preferences had before, Playlist files, for every saved playlist (urls, else playlists.txt's)."""
    s = s if s is not None else core.load_settings()
    chosen = s.get("playlists_songs_only")
    if chosen is None:
        return set() if s.get("playlist_files") else set(urls if urls is not None else (p["url"] for p in _read()))
    return {u for u in chosen if isinstance(u, str)}


def keeps(url: str, s: dict | None = None) -> bool:
    """Whether Update writes this synced playlist's file (it's kept as a playlist in the app)."""
    return url not in songs_only(s)


def read() -> list[dict]:
    """[{"name", "url", "named", "keep"}] in file order. A playlist without its own "# Name" line shows
    YouTube's title (once it has been checked), else "Playlist N"; keep = kept as a playlist."""
    out = _read()
    only = songs_only(urls=[p["url"] for p in out])
    return [{**p, "keep": p["url"] not in only} for p in out]


def set_keep(url, keep) -> list[dict]:
    """Keep a synced playlist as a playlist, or use it only for downloading its songs."""
    if not isinstance(keep, bool):
        raise ValueError("say whether to keep it as a playlist")
    with _lock:
        urls = [p["url"] for p in _read()]
        if url not in urls:
            raise ValueError("that playlist isn't in Synced Playlists")
        only = songs_only(urls=urls)
        appsettings.set_songs_only((only - {url}) if keep else (only | {url}))
    return read()


def _read() -> list[dict]:
    out, label, titles = [], None, _titles()
    for line in _lines():
        s = line.strip()
        if not s or s.startswith("#"):
            # A name counts only right above its link (what remove() takes out with it), so the
            # instructions' example "# Gym" doesn't name the first real playlist
            label = _label(s) if s else None
        else:
            url = s.strip('"')
            out.append({"name": label or titles.get(url) or f"Playlist {len(out) + 1}", "url": url, "named": bool(label)})
            label = None
    return out


def _write(lines: list[str]) -> None:
    f = installdir.playlists_file()
    tmp = f.with_suffix(".txt.tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    core.replace_file(tmp, f)   # all or nothing


def _check_url(url) -> str:
    url = url.strip() if isinstance(url, str) else ""
    # urlsplit quietly drops line breaks inside a link, so check for them first: one could
    # otherwise write extra lines into playlists.txt
    if not url.isprintable() or any(c.isspace() or c in "\"'<>" for c in url) or url.startswith("#"):
        raise ValueError(NOT_A_PLAYLIST)
    if not ((core.is_youtube_link(url) and "list=" in url) or is_service(url)):
        raise ValueError(NOT_A_PLAYLIST)
    return url


def is_service(url: str) -> bool:
    """A Spotify or Apple Music playlist link (albums and songs don't change, so they aren't synced)."""
    found = servicelinks.describe(url)
    return bool(found) and found[1] == "playlist"


def update_jobs(urls: list[str]) -> list[dict]:
    """Update's downloads: the YouTube playlists together (yt-dlp lists them in one check), then one
    "service" job per Spotify / Apple playlist, each searched song by song on YouTube Music."""
    youtube = [u for u in urls if not is_service(u)]
    return (([{"kind": "playlists", "urls": youtube}] if youtube else [])
            + [{"kind": "service", "url": u, "synced": True} for u in urls if is_service(u)])


def add(url, name, keep: bool = True) -> list[dict]:
    url = _check_url(url)
    if not isinstance(keep, bool):
        raise ValueError("say whether to keep it as a playlist")
    name = name.strip() if isinstance(name, str) else ""
    if name and (len(name) >= MAX_NAME or not name.isprintable() or "http" in name or "playlist" in name.lower()):
        # the same rules as reading names back, so the name isn't lost on the next read
        raise ValueError(f"names need to be under {MAX_NAME} characters, without “http” or “playlist”")
    with _lock:
        lines = _lines() or core.PLAYLISTS_TEMPLATE.splitlines()
        if any(line.strip().strip('"') == url for line in lines):
            raise ValueError("that playlist is already in Synced Playlists")
        while lines and not lines[-1].strip():
            lines.pop()
        only = songs_only(urls=[p["url"] for p in _read()])   # chosen now, so an older default doesn't decide it
        _write(lines + [""] + ([f"# {name}"] if name else []) + [url])
        appsettings.set_songs_only((only - {url}) if keep else (only | {url}))
    return read()


def remove(url) -> list[dict]:
    if not isinstance(url, str):
        raise ValueError("bad playlist link")
    with _lock:
        lines = _lines()
        at = next((i for i, line in enumerate(lines) if line.strip() and not line.strip().startswith("#")
                   and line.strip().strip('"') == url.strip()), None)
        if at is None:
            raise ValueError("that playlist isn't in Synced Playlists")
        start = at - 1 if at and _label(lines[at - 1]) else at   # its name line goes too
        only = songs_only(urls=[p["url"] for p in _read()])
        _write(lines[:start] + lines[at + 1:])
        appsettings.set_songs_only(only - {url.strip()})
    return read()


def _thumb(entry: dict) -> str | None:
    thumbs = [t for t in entry.get("thumbnails") or [] if t.get("url")]
    if not thumbs:
        return None
    return min(thumbs, key=lambda t: abs((t.get("width") or 320) - 320))["url"]


def _check_service(url: str) -> dict:
    """check() for a Spotify / Apple playlist: songs no update has tried are new; songs an update
    found no safe match for are waiting in "look again" (missed)."""
    try:
        data = servicelinks.read(url)
    except servicelinks.ReadError as e:
        raise ValueError(str(e)) from e
    _remember_title(url, data["title"].strip()[:MAX_NAME * 2])
    tracks = data["tracks"]
    videos, waiting = missedsongs.known_places(url, tracks)
    return {
        "url": url, "title": data["title"], "total": len(tracks), "service": data["service"], "cut": data["cut"],
        "new": [{"id": str(i), "title": t["title"]} for i, t in enumerate(tracks) if i not in videos and i not in waiting],
        "missed": len(waiting), "swapped": 0, "unavailable": 0, "thumbs": [],
    }


def check(url) -> dict:
    """What Update would get from one saved playlist: new songs, and songs YouTube won't serve."""
    if url not in {p["url"] for p in read()}:
        raise ValueError("that playlist isn't in Synced Playlists")
    if is_service(url):
        return _check_service(url)
    data = core.lookup(url)   # yt-dlp, no download; raises with yt-dlp's reason
    _remember_title(url, (data.get("title") or "").strip()[:MAX_NAME * 2])
    entries = [e for e in (data.get("entries") or [data]) if e and e.get("id")]
    have, dead, rep = core.archived_ids(), core.unavailable_ids(), core.replacements()
    fresh = [e for e in entries if e["id"] not in have | dead]
    gone = [e for e in entries if e["id"] in dead]
    return {
        "url": url, "title": data.get("title") or "", "total": len(entries),
        "new": [{"id": e["id"], "title": e.get("title") or e["id"]} for e in fresh],
        "swapped": sum(1 for e in gone if rep.get(e["id"]) in have),
        "unavailable": sum(1 for e in gone if rep.get(e["id"]) not in have),
        "thumbs": [t for t in (_thumb(e) for e in entries[:THUMBS * 3]) if t][:THUMBS],
    }
