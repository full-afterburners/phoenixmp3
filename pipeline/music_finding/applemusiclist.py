# Reads an Apple Music playlist, album or song link (servicelinks.py explains why and what it
# returns). Apple's MusicKit API needs a paid developer membership, so this reads the public
# music.apple.com page: its "serialized-server-data" script holds the page's sections, and the
# "trackLockup" items are the songs (title, artist, length, and on playlists the album), at
# most 100 songs.
#
# Links: music.apple.com/<country>/playlist/<name>/pl.<id>
#        music.apple.com/<country>/album/<name>/<id>[?i=<song id>]   (?i= is one song of it)
#        music.apple.com/<country>/song/<name>/<id>
# A user's own playlist (pl.u-...) reads once it's shared; hiding it from the profile is fine.
import html
import re
import urllib.parse

from .servicelinks import PAGE_LIMIT, ReadError, clean_title, fetch, script_json, seconds

SERVICE = "Apple Music"
LINK = re.compile(r"^/([a-z]{2})/(playlist|album|song)/(?:([^/]+)/)?(pl\.[0-9A-Za-z_.-]+|\d+)/?$")
SONG_ID = re.compile(r"^\d+$")


def parse(url: str) -> dict | None:
    """{"country", "kind", "slug", "id", "song"} for an Apple Music link, else None."""
    try:
        u = urllib.parse.urlsplit(url.strip())
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or (u.hostname or "").lower() != "music.apple.com":
        return None
    m = LINK.match(urllib.parse.unquote(u.path))
    if not m or (m.group(2) == "playlist") != m.group(4).startswith("pl."):
        return None
    song = (urllib.parse.parse_qs(u.query).get("i") or [""])[0]
    return {"country": m.group(1), "kind": m.group(2), "slug": m.group(3) or "", "id": m.group(4),
            "song": song if SONG_ID.match(song) else ""}


def _page_url(link: dict) -> str:
    """The page again, built from the checked parts only (nothing else from the paste is fetched)."""
    slug = urllib.parse.quote(link["slug"], safe="") + "/" if link["slug"] else ""
    return f"https://music.apple.com/{link['country']}/{link['kind']}/{slug}{link['id']}"


def _store_id(item: dict) -> str:
    desc = item.get("contentDescriptor") or {}
    return str((desc.get("identifiers") or {}).get("storeAdamID") or "")


def _album_of(item: dict) -> str:
    for ln in item.get("tertiaryLinks") or []:
        if isinstance(ln, dict) and ln.get("title"):
            return plain(ln["title"])
    return ""


def plain(title: str) -> str:
    """Apple's album names end in " - Single" / " - EP"."""
    return re.sub(r" - (Single|EP)$", "", title or "")


def _sections(page: str) -> list:
    data = script_json(page, "serialized-server-data")
    try:
        return [s for s in data["data"][0]["data"]["sections"] if isinstance(s, dict)]
    except (KeyError, IndexError, TypeError) as e:
        raise ReadError("Apple Music's page has no song list where it used to be (the service changed its page)") from e


def _album_link(link: dict) -> dict:
    """A song page has no length: the song's album page, with this song picked (like ?i=)."""
    for s in _sections(fetch(_page_url(link))):
        for item in s.get("items") or []:
            for ln in (item.get("albumLinks") or []) if isinstance(item, dict) else []:
                ids = ((((ln.get("segue") or {}).get("destination") or {}).get("contentDescriptor") or {})
                       .get("identifiers") or {})
                if SONG_ID.match(str(ids.get("storeAdamID") or "")):
                    return {**link, "kind": "album", "slug": "", "id": str(ids["storeAdamID"]), "song": link["id"]}
    raise ReadError("Apple Music's song page doesn't say which album it's on")


def what(url: str) -> str | None:
    """playlist / album / song, without reading the page."""
    p = parse(url)
    return None if not p else "song" if p["kind"] == "song" or p["song"] else p["kind"]


def read(url: str) -> dict:
    link = parse(url)
    if not link:
        raise ReadError("that isn't an Apple Music playlist, album or song link")
    if link["kind"] == "song":
        link = _album_link(link)
    page = fetch(_page_url(link))
    items = [i for s in _sections(page) if s.get("itemKind") == "trackLockup"
             for i in s.get("items") or [] if isinstance(i, dict) and i.get("title")]
    m = re.search(r'<meta name="apple:title" content="([^"]*)"', page)
    title = html.unescape(m.group(1)) if m else ""
    album = plain(title) if link["kind"] == "album" else ""
    if link["song"]:
        items = [i for i in items if _store_id(i) == link["song"]]
    kind = "song" if link["song"] else link["kind"]
    tracks = [{"title": clean_title(i["title"]), "artist": (i.get("artistName") or "").strip(),
               "credit": (i.get("artistName") or "").strip(), "album": _album_of(i) or album,
               "length": seconds(i.get("duration"))} for i in items]
    if kind == "song" and tracks:
        title = tracks[0]["title"]
    counted = re.search(r'"trackCount":(\d+)', page)
    cut = kind == "playlist" and (len(items) >= PAGE_LIMIT or (counted is not None and int(counted.group(1)) > len(items)))
    return {"service": SERVICE, "kind": kind, "title": (album or title) if kind == "album" else title or "Apple Music " + kind,
            "cut": cut, "tracks": [t for t in tracks if t["title"] and t["artist"]]}
