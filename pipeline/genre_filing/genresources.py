# Where a song's genre tags come from now that Last.fm answers only paid (Pro) keys (since
# 2026-12-01; see dev/lastfm-replacement/PLAN.md, also for what to do when one of these closes).
# fillgenres.py picks the genre from these lists with the same genre tree and settings as before.
# All open data (CC0), reached through the song's MusicBrainz ids, so no names are guessed:
#  1. MusicBrainz tags of the recording, its release group and its artist (beets' MusicBrainz
#     client, which keeps to MusicBrainz's one request a second).
#  2. Discogs genres and styles of the album, through the release group's Discogs link
#     (api.discogs.com masters/releases: no account needed; DISCOGS_GAP between requests).
#  3. Wikidata genres (P136) of the album and the artist, through their Wikidata links.
# Discogs and Wikidata are only asked when MusicBrainz's tags give no listed genre.
# Failures are told apart (the contingency rules in PLAN.md): a source that refuses us
# (401/403/410) raises Refused, said once and skipped for the rest of the run; a source that is
# down or busy raises Down, so the song is tried again next run; "not found" is just no tags.
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

AGENT = "phoenixmp3/1.0 (desktop music tagger)"
TIMEOUT = 20
DISCOGS_GAP = 2.5      # seconds between Discogs requests: 25 a minute without an account
WIKIDATA_GAP = 1.0
QID = re.compile(r"/(Q\d+)$")
DISCOGS_LINK = re.compile(r"discogs\.com/(master|release)/(\d+)")
SOURCES = ("musicbrainz", "discogs", "wikidata")


class Down(Exception):
    """The source couldn't be asked (offline, busy, server trouble): try the song again later."""


class Refused(Exception):
    """The source refuses this app now (needs a key, account or payment): skip it for the run."""

    def __init__(self, source: str, why: str):
        super().__init__(f"{source} {why}")
        self.source = source


def _norm(tags) -> list[str]:
    """Lower case, "pop-punk" -> "pop punk" (the genre tree's spelling), duplicates dropped."""
    return list(dict.fromkeys(" ".join(t.lower().replace("-", " ").split()) for t in tags if t and t.strip()))


def _counted(entity: dict) -> list[str]:
    """MusicBrainz tags (genres are tags too), most votes first."""
    tags = sorted(entity.get("tags") or [], key=lambda t: -(t.get("count") or 0))
    return _norm(t["name"] for t in tags if (t.get("count") or 0) >= 1)


def _links(entity: dict, kind: str) -> list[str]:
    return [r["url"]["resource"] for r in entity.get("url_relations") or []
            if r.get("type") == kind and (r.get("url") or {}).get("resource")]


def _get_json(url: str, source: str, body: object = None):
    """JSON from an open-data service (POSTed `body` as JSON when given); None when it has no such page (404)."""
    headers = {"User-Agent": AGENT, "Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        if e.code in (401, 403, 410):
            raise Refused(source, f"refused the request (HTTP {e.code})") from e
        raise Down(f"{source}: HTTP {e.code}") from e
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        raise Down(f"{source}: {getattr(e, 'reason', e)}") from e


class OpenTags:
    """Tag lists for songs from MusicBrainz, Discogs and Wikidata, with albums and artists
    remembered for the run (they repeat a lot)."""

    def __init__(self) -> None:
        from beetsplug._utils.musicbrainz import MusicBrainzAPI
        self.mb = MusicBrainzAPI()
        self.cache: dict[tuple, object] = {}
        self.refused: set[str] = set()   # sources that refused us this run
        self.last: dict[str, float] = {}

    def _mb(self, kind: str, mbid: str, includes: list[str]) -> dict:
        key = ("mb", kind, mbid)
        if key not in self.cache:
            try:
                self.cache[key] = self.mb._lookup(kind, mbid, includes=includes) or {}
            except Exception as e:   # requests errors: 404 = gone from MusicBrainz, the rest = try later
                status = getattr(getattr(e, "response", None), "status_code", None)
                if status == 404:
                    self.cache[key] = {}
                elif status in (401, 403):
                    raise Refused("musicbrainz", f"refused the request (HTTP {status})") from e
                else:
                    raise Down(f"musicbrainz: {e}") from e
        return self.cache[key]

    def musicbrainz(self, item) -> dict:
        """{"track", "album", "artist"} MusicBrainz tag lists (empty when the id is missing)."""
        rec = self._mb("recording", item.mb_trackid, ["tags", "genres"]) if item.get("mb_trackid") else {}
        rg = self._mb("release-group", item.mb_releasegroupid, ["tags", "genres", "url-rels"]) if item.get("mb_releasegroupid") else {}
        art = self._mb("artist", item.mb_artistid, ["tags", "genres", "url-rels"]) if item.get("mb_artistid") else {}
        return {"track": _counted(rec), "album": _counted(rg), "artist": _counted(art)}

    def _wait(self, source: str, gap: float) -> None:
        pause = self.last.get(source, 0) + gap - time.time()
        if pause > 0:
            time.sleep(pause)
        self.last[source] = time.time()

    def discogs(self, item) -> list[str]:
        """Discogs genres and styles of the song's album (styles first: they're the specific ones)."""
        if "discogs" in self.refused or not item.get("mb_releasegroupid"):
            return []
        rg = self._mb("release-group", item.mb_releasegroupid, ["tags", "genres", "url-rels"])
        for url in _links(rg, "discogs"):
            m = DISCOGS_LINK.search(url)
            if not m:
                continue
            key = ("discogs", m.group(1), m.group(2))
            if key not in self.cache:
                self._wait("discogs", DISCOGS_GAP)
                page = _get_json(f"https://api.discogs.com/{m.group(1)}s/{m.group(2)}", "Discogs") or {}
                self.cache[key] = _norm((page.get("styles") or []) + (page.get("genres") or []))
            if self.cache[key]:
                return self.cache[key]
        return []

    def wikidata(self, item) -> list[str]:
        """Wikidata genres of the album, then the artist."""
        if "wikidata" in self.refused:
            return []
        qids = []
        if item.get("mb_releasegroupid"):
            qids += _links(self._mb("release-group", item.mb_releasegroupid, ["tags", "genres", "url-rels"]), "wikidata")
        if item.get("mb_artistid"):
            qids += _links(self._mb("artist", item.mb_artistid, ["tags", "genres", "url-rels"]), "wikidata")
        out = []
        for url in qids:
            m = QID.search(url)
            if not m:
                continue
            key = ("wikidata", m.group(1))
            if key not in self.cache:
                self.cache[key] = self._wikidata_genres(m.group(1))
            out += self.cache[key]
        return list(dict.fromkeys(out))

    def _wikidata_genres(self, qid: str) -> list[str]:
        self._wait("wikidata", WIKIDATA_GAP)
        q = urllib.parse.urlencode({"action": "wbgetclaims", "entity": qid, "property": "P136", "format": "json"})
        claims = (_get_json("https://www.wikidata.org/w/api.php?" + q, "Wikidata") or {}).get("claims", {}).get("P136") or []
        ids = [c["mainsnak"]["datavalue"]["value"]["id"] for c in claims if (c.get("mainsnak") or {}).get("datavalue")]
        if not ids:
            return []
        self._wait("wikidata", WIKIDATA_GAP)
        q = urllib.parse.urlencode({"action": "wbgetentities", "ids": "|".join(ids[:50]), "props": "labels",
                                    "languages": "en", "format": "json"})
        ents = (_get_json("https://www.wikidata.org/w/api.php?" + q, "Wikidata") or {}).get("entities") or {}
        return _norm(((ents.get(i) or {}).get("labels") or {}).get("en", {}).get("value", "") for i in ids)
