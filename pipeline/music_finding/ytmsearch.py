# "Most played first" for Get Music's live search, now that Last.fm answers only paid (Pro) keys
# (since 2026-12-01; dev/lastfm-replacement/PLAN.md, Phase 2b). MusicBrainz's own search scores
# every good text match about the same ("creep": no Radiohead in its top 100), so musicinfo.py
# orders its results by a popular source. This one is YouTube Music's search, asked through
# yt-dlp's own YouTube client: phoenixmp3 can't work without YouTube anyway (it downloads from
# there), so this adds no new service that could close or start charging, and yt-dlp's daily
# update keeps the client working. One request, about a second, famous first, with artist,
# album, length and play counts ("2.4B plays", "67.6M monthly audience").
# Read-only. Results are only used to order and annotate MusicBrainz's results (downloads and
# tags still come from MusicBrainz ids), and nothing is stored.
# search() never raises: when YouTube can't be asked, it returns [] and the window keeps
# MusicBrainz's own order (weaker, but it works), and the reason goes to app.log.
import logging
import re
import threading

FALLBACK_FILTERS = {   # used only if yt-dlp ever stops shipping them (YoutubeMusicSearchURLIE._SECTIONS)
    "songs": "EgWKAQIIAWoKEAoQAxAEEAkQBQ==",
    "albums": "EgWKAQIYAWoKEAoQAxAEEAkQBQ==",
    "artists": "EgWKAQIgAWoKEAoQAxAEEAkQBQ==",
}
COUNT = re.compile(r"^([\d.,]+)\s*([KMB]?)\b", re.I)
LENGTH = re.compile(r"^(?:(\d+):)?(\d{1,2}):(\d{2})$")
SCALE = {"": 1, "K": 1e3, "M": 1e6, "B": 1e9}
ARTIST_PAGE, ALBUM_PAGE = "MUSIC_PAGE_TYPE_ARTIST", "MUSIC_PAGE_TYPE_ALBUM"
LIMIT = 30
_lock = threading.Lock()
_ie = None
log = logging.getLogger(__name__)


def _extractor():
    """yt-dlp's YouTube Music search extractor (one for the window; it's only used under _lock)."""
    global _ie
    if _ie is None:
        from . import findcopy
        _ie = findcopy.searcher(1).get_info_extractor("YoutubeMusicSearchURL")
    return _ie


def count(text: str) -> int:
    """"2.4B plays" -> 2400000000, "469K monthly audience" -> 469000, "10 subscribers" -> 10."""
    m = COUNT.match((text or "").strip())
    if not m:
        return 0
    try:
        return int(float(m.group(1).replace(",", "")) * SCALE[m.group(2).upper()])
    except ValueError:
        return 0


def _seconds(text: str) -> int | None:
    m = LENGTH.match(text.strip())
    return int(m.group(1) or 0) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) if m else None


def _page_type(run: dict) -> str:
    browse = (run.get("navigationEndpoint") or {}).get("browseEndpoint") or {}
    return ((browse.get("browseEndpointContextSupportedConfigs") or {})
            .get("browseEndpointContextMusicConfig") or {}).get("pageType") or ""


def _rows(data) -> list[list[list[dict]]]:
    """Every result row's columns, each a list of text runs, in the order YouTube sent them."""
    out, stack = [], [data]
    while stack:
        o = stack.pop()
        if isinstance(o, dict):
            row = o.get("musicResponsiveListItemRenderer")
            if row is not None:
                out.append([((c.get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text") or {}).get("runs") or []
                            for c in row.get("flexColumns") or []])
                continue
            stack.extend(reversed(list(o.values())))
        elif isinstance(o, list):
            stack.extend(reversed(o))
    return out


def parse(kind: str, data) -> list[dict]:
    """[{"artist", "title" ("" for artists), "album", "length", "mbid": "", "listeners"}], YouTube's order.
    "listeners" is the play count for songs, the monthly audience for artists, 0 for albums (it shows none)."""
    found = []
    for cols in _rows(data):
        if not cols or not cols[0]:
            continue
        name = "".join(r.get("text") or "" for r in cols[0]).strip()
        info = cols[1] if len(cols) > 1 else []
        texts = [(r.get("text") or "").strip() for r in info]
        artists = [(r.get("text") or "").strip() for r in info if _page_type(r) == ARTIST_PAGE]
        album = next(((r.get("text") or "").strip() for r in info if _page_type(r) == ALBUM_PAGE), "")
        length = next((s for s in map(_seconds, texts) if s), None)
        extra = [(r.get("text") or "") for c in cols[2:] for r in c]
        if kind == "artists":
            if texts[:1] != ["Artist"]:
                continue
            found.append({"artist": name, "title": "", "album": "", "length": None, "mbid": "",
                          "listeners": count(texts[-1]) if len(texts) > 1 else 0})
            continue
        if not artists:
            continue
        found.append({"artist": artists[0], "title": name, "album": album if kind == "songs" else name,
                      "length": length, "mbid": "", "listeners": count(extra[0]) if kind == "songs" and extra else 0})
    return found[:LIMIT]


def search(kind: str, text: str, artist: str | None = None) -> list[dict]:
    """YouTube Music's results for `text` (songs/albums/artists), most played first; [] when YouTube can't be asked."""
    query = f"{artist} {text}" if artist and kind != "artists" else text
    try:
        with _lock:
            ie = _extractor()
            sections = getattr(type(ie), "_SECTIONS", None) or FALLBACK_FILTERS
            data = ie._call_api("search", {"query": query, "params": sections.get(kind) or FALLBACK_FILTERS[kind]},
                                query, default_client="web_music", note="Searching YouTube Music")
    except Exception as e:   # noqa: BLE001 - yt-dlp raises many kinds; search falls back to MusicBrainz's order
        log.warning("YouTube Music search failed (%s: %s); keeping MusicBrainz's order", type(e).__name__, e)
        return []
    return parse(kind, data)
