# Artist page extras from open data, now that Last.fm answers only paid (Pro) keys (since
# 2026-12-01; dev/lastfm-replacement/PLAN.md, Phase 2a). musicinfo.py's artist profile uses these
# when the user hasn't set their own Last.fm key, or Last.fm can't fill a part:
#  - bio: the intro of the artist's English Wikipedia article, found through the Wikidata link
#    MusicBrainz has (CC BY-SA: the page says "From Wikipedia" and links the article);
#  - listeners: ListenBrainz's count of people who played the artist (popularity/artist);
#  - top songs: the artist's most played recordings on ListenBrainz. Its top-recordings and
#    top-release-groups endpoints need an account token since late 2026, so the candidates are
#    the recordings on the artist's MusicBrainz releases (musicinfo) plus lb-radio's most played
#    band, ranked by popularity/recording (which still answers without a token);
#  - popular albums for a genre (Browse by Genre, appdata.genre_albums): ListenBrainz's tag radio
#    -> albums -> popularity/release-group (Phase 3).
# Failures are told apart like genresources.py's: Refused (needs a key now, said in the profile's
# "Not shown" note) or Down (offline/busy); "not found" is just nothing to show.
import re
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

from genre_filing.genresources import Down, Refused, _get_json  # noqa: F401 - Down/Refused are part of this module's API

LB = "https://api.listenbrainz.org/1"
QID = re.compile(r"/(Q\d+)$")
RADIO_BAND = 90            # lb-radio's top 10% of the artist's recordings: returned whole, not sampled
RADIO_FETCH = 100
AT_ONCE = 50               # recording ids per metadata request (a GET: the ids go in the URL)
PLAYS_AT_ONCE = 200        # recording ids per popularity POST (measured 2026-12-01: 200 works, 8 s for 1,187)
PLAYS_PARALLEL = 2
TAG_RADIO_BAND = 70        # Browse by Genre: the popular end of a tag's recordings
TAG_RADIO_CALLS = 2        # the tag radio samples at random: two calls give ~110 albums to rank
BIO_MAX = 2000


def _links(url_relations: list, kind: str) -> list[str]:
    return [r["url"]["resource"] for r in url_relations or []
            if r.get("type") == kind and (r.get("url") or {}).get("resource")]


def wikipedia_title(url_relations: list) -> str | None:
    """The English Wikipedia article's title, through the artist's Wikidata link on MusicBrainz."""
    for url in _links(url_relations, "wikidata"):
        m = QID.search(url)
        if not m:
            continue
        q = urllib.parse.urlencode({"action": "wbgetentities", "ids": m.group(1), "props": "sitelinks",
                                    "sitefilter": "enwiki", "format": "json"})
        ent = ((_get_json("https://www.wikidata.org/w/api.php?" + q, "Wikidata") or {}).get("entities") or {}).get(m.group(1)) or {}
        title = ((ent.get("sitelinks") or {}).get("enwiki") or {}).get("title")
        if title:
            return title
    return None


def wikipedia_bio(url_relations: list) -> dict | None:
    """{"text", "title"}: the article's intro, or None when there's no article (or only a disambiguation page)."""
    title = wikipedia_title(url_relations)
    if not title:
        return None
    page = _get_json("https://en.wikipedia.org/api/rest_v1/page/summary/"
                     + urllib.parse.quote(title.replace(" ", "_"), safe=""), "Wikipedia") or {}
    text = " ".join((page.get("extract") or "").split())
    if not text or page.get("type") == "disambiguation":
        return None
    return {"text": text[:BIO_MAX], "title": page.get("title") or title}


def listeners(mbid: str) -> int:
    """How many ListenBrainz users played the artist (0 when it doesn't know them)."""
    rows = _get_json(f"{LB}/popularity/artist", "ListenBrainz", {"artist_mbids": [mbid]}) or []
    row = rows[0] if isinstance(rows, list) and rows else {}
    return int(row.get("total_user_count") or 0)


def _radio(mbid: str) -> list[str]:
    """Recording ids in the artist's most played popularity band on lb-radio (the same ones every time)."""
    q = urllib.parse.urlencode({"mode": "easy", "max_similar_artists": 0, "max_recordings_per_artist": RADIO_FETCH,
                                "pop_begin": RADIO_BAND, "pop_end": 100})
    found = (_get_json(f"{LB}/lb-radio/artist/{mbid}?{q}", "ListenBrainz") or {}).get(mbid) or []
    return [r["recording_mbid"] for r in found if r.get("recording_mbid")]


def _names(ids: list[str]) -> dict[str, str]:
    out = {}
    for i in range(0, len(ids), AT_ONCE):
        q = urllib.parse.urlencode({"recording_mbids": ",".join(ids[i:i + AT_ONCE])})
        meta = _get_json(f"{LB}/metadata/recording/?{q}", "ListenBrainz") or {}
        for rid, m in meta.items():
            name = ((m or {}).get("recording") or {}).get("name")
            if name:
                out[rid] = name
    return out


def _plays(ids: list[str]) -> dict[str, int]:
    """Listen counts of recordings, PLAYS_AT_ONCE per request, PLAYS_PARALLEL requests at a time
    (a big discography has over a thousand recordings)."""
    def ask(batch: list[str]) -> list:
        return _get_json(f"{LB}/popularity/recording", "ListenBrainz", {"recording_mbids": batch}) or []
    batches = [ids[i:i + PLAYS_AT_ONCE] for i in range(0, len(ids), PLAYS_AT_ONCE)]
    with ThreadPoolExecutor(PLAYS_PARALLEL) as pool:
        answers = list(pool.map(ask, batches))
    return {r.get("recording_mbid"): r.get("total_listen_count") or 0 for rows in answers for r in rows}


def tag_albums(tag: str, n: int) -> list[dict]:
    """[{"title", "artist", "cover", "id"}]: popular albums for a genre tag (Browse by Genre), most
    listeners first. Candidates are the albums of ListenBrainz's tag radio, popular end
    (TAG_RADIO_BAND), asked TAG_RADIO_CALLS times since it samples at random; only songs whose own
    recording or album carries the tag count (an artist's tag would put every album of theirs in,
    like the Smashing Pumpkins under shoegaze), and Various Artists compilations are left out.
    Ranked by popularity/release-group's listener count."""
    recs = set()
    for _ in range(TAG_RADIO_CALLS):
        q = urllib.parse.urlencode({"tag": tag, "operator": "or", "pop_begin": TAG_RADIO_BAND, "pop_end": 100,
                                    "count": RADIO_FETCH})
        for r in _get_json(f"{LB}/lb-radio/tags?{q}", "ListenBrainz") or []:
            if r.get("recording_mbid") and r.get("source") != "artist":
                recs.add(r["recording_mbid"])
    albums, ids = {}, sorted(recs)
    for i in range(0, len(ids), AT_ONCE):
        q = urllib.parse.urlencode({"recording_mbids": ",".join(ids[i:i + AT_ONCE]), "inc": "release"})
        for m in (_get_json(f"{LB}/metadata/recording/?{q}", "ListenBrainz") or {}).values():
            rel = (m or {}).get("release") or {}
            rg, artist = rel.get("release_group_mbid"), rel.get("album_artist_name") or ""
            if rg and rel.get("name") and artist and artist.casefold() != "various artists":
                albums.setdefault(rg, {"title": rel["name"], "artist": artist, "id": rg,
                                       "cover": f"https://coverartarchive.org/release-group/{rg}/front-250"})
    rgs = list(albums)
    listeners = {}
    for i in range(0, len(rgs), PLAYS_AT_ONCE):
        for p in _get_json(f"{LB}/popularity/release-group", "ListenBrainz",
                           {"release_group_mbids": rgs[i:i + PLAYS_AT_ONCE]}) or []:
            listeners[p.get("release_group_mbid")] = p.get("total_user_count") or 0
    ranked = sorted(albums.values(), key=lambda a: -listeners.get(a["id"], 0))
    return [a for a in ranked if listeners.get(a["id"])][:n]


def top_songs(mbid: str, recordings: dict[str, str], n: int) -> list[dict]:
    """[{"title", "plays"}], most played first, from the artist's recordings on MusicBrainz
    (`recordings`: id -> title, from their releases) plus lb-radio's most played band (it reaches
    later songs a big discography's first pages miss, but leaves out some studio hits, so neither
    is enough alone). One song often has several recordings (album, single, remaster): same-titled
    ones are counted together under the most played one's spelling; versions ("(live)") stay apart."""
    titles = dict(recordings)
    extra = [r for r in _radio(mbid) if r not in titles]
    titles.update(_names(extra))
    songs: dict[str, dict] = {}
    for rid, count in sorted(_plays(list(titles)).items(), key=lambda p: -p[1]):
        title = titles.get(rid)
        if not title or not count:
            continue
        song = songs.setdefault(title.casefold(), {"title": title, "plays": 0})
        song["plays"] += count
    return sorted(songs.values(), key=lambda s: -s["plays"])[:n]
