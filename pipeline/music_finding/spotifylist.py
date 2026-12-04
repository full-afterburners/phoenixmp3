# Reads a Spotify playlist, album or song link (servicelinks.py explains why and what it
# returns). Spotify's Web API needs a developer account with Premium and, since February
# 2026, only shows playlists the signed-in user owns, so this reads the public embed player
# page (open.spotify.com/embed/...) instead: its __NEXT_DATA__ script holds the song list
# with title, artists and length (no album), at most 100 songs.
#
# Links: open.spotify.com/[intl-xx/]playlist|album|track/<22-character id>[?si=...]
import re
import urllib.parse

from .servicelinks import PAGE_LIMIT, ReadError, clean_title, fetch, script_json, seconds

SERVICE = "Spotify"
LINK = re.compile(r"^/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(playlist|album|track)/([0-9A-Za-z]{22})/?$")
KIND = {"playlist": "playlist", "album": "album", "track": "song"}
SPLIT = ",\u00a0"   # the embed joins artists with a comma and a no-break space ("Tyler, The Creator" has a plain one)


def parse(url: str) -> tuple[str, str] | None:
    """("playlist" | "album" | "track", id) for a Spotify link, else None."""
    try:
        u = urllib.parse.urlsplit(url.strip())
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or (u.hostname or "").lower() != "open.spotify.com":
        return None
    m = LINK.match(u.path)
    return (m.group(1), m.group(2)) if m else None


def _track(title: str, artists: list[str], ms) -> dict:
    artists = [a.strip() for a in artists if a and a.strip()]
    return {"title": clean_title(title), "artist": artists[0] if artists else "", "credit": ", ".join(artists),
            "album": "", "length": seconds(ms)}


def what(url: str) -> str | None:
    """playlist / album / song, without reading the page."""
    p = parse(url)
    return KIND[p[0]] if p else None


def read(url: str) -> dict:
    kind, sid = parse(url) or (None, None)
    if not kind:
        raise ReadError("that isn't a Spotify playlist, album or song link")
    data = script_json(fetch(f"https://open.spotify.com/embed/{kind}/{sid}"), "__NEXT_DATA__")
    try:
        ent = data["props"]["pageProps"]["state"]["data"]["entity"]
    except (KeyError, TypeError) as e:
        raise ReadError("Spotify didn't send that " + KIND[kind] + " (is it private, or gone?)") from e
    if kind == "track":
        names = [a.get("name") for a in ent.get("artists") or [] if isinstance(a, dict)]
        tracks = [_track(ent.get("title") or ent.get("name") or "", names, ent.get("duration"))]
    else:
        tracks = [_track(t.get("title") or "", (t.get("subtitle") or "").split(SPLIT), t.get("duration"))
                  for t in ent.get("trackList") or [] if isinstance(t, dict) and t.get("title")]
    if kind == "album":
        for t in tracks:
            t["album"] = ent.get("title") or ent.get("name") or ""
    return {"service": SERVICE, "kind": KIND[kind], "title": ent.get("title") or ent.get("name") or "Spotify " + KIND[kind],
            "cut": kind == "playlist" and len(tracks) >= PAGE_LIMIT, "tracks": [t for t in tracks if t["title"] and t["artist"]]}
