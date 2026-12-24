# Searches MusicBrainz so albums and songs can be downloaded without a YouTube
# link. MusicBrainz says what to get (the real track list, order and lengths; a
# length an edition lacks comes from the same song on another edition);
# findtracks.py then finds each track on YouTube Music. Goes through beets'
# MusicBrainz client, which keeps to MusicBrainz's rate limit.
#
#   python -m music_finding.mbsearch albums "<text>" ["<artist>"]  albums, EPs and singles matching the text
#   python -m music_finding.mbsearch songs "<text>" ["<artist>"]   songs (recordings) matching the text
#   python -m music_finding.mbsearch artists "<text>"        artists matching the text
#   python -m music_finding.mbsearch discography <artist id> that artist's own albums and EPs
#   python -m music_finding.mbsearch editions <album id>     the album's releases (standard, deluxe...)
#                                              and the one suggested as the default
#   python -m music_finding.mbsearch tracks <release id>     one release's album details and track list
#
# With an artist, the text must match the title and the artist the artist field;
# without one the text is matched against everything (titles of covers too).
# Prints one JSON object. Search results come best match first, but a search can
# rank another artist's album with the same name first, so let the user pick.
# On failure it prints {"error": "..."} and exits 1.
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

from beets import config
# beets' client handles MusicBrainz's rate limit and retries.
from beetsplug._utils.musicbrainz import MusicBrainzAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "beetsplugins"))
import versionguard   # noqa: E402 - the version words the tagging uses (beetsplugins isn't a package)

LIMIT = 25
EDIT = re.compile(r"\bedit\b", re.I)   # no version when tagging, but ranked after the original here
# Video discs on deluxe editions (concert DVDs...) have no songs to download.
VIDEO_MEDIA = re.compile(r"DVD|Blu-ray|VHS|Video", re.I)
PAGE = 100        # MusicBrainz's most results per browse request
MAX_PAGES = 10
# Prefer worldwide / US releases when choosing an album's default edition.
COUNTRY_RANK = {"XW": 0, "US": 1, "GB": 2}


def credit(artist_credit: list) -> str:
    """'Machine Gun Kelly feat. Halsey' from MusicBrainz's artist credit list."""
    return "".join(c.get("name", "") + c.get("joinphrase", "") for c in artist_credit or []).strip()


def names(artist_credit: list) -> list[str]:
    """Every name the artists go by here: as credited ("Machine Gun Kelly") and
    their own ("mgk"), for checking YouTube's artist or channel name."""
    out = []
    for c in artist_credit or []:
        for n in (c.get("name"), (c.get("artist") or {}).get("name")):
            if n and n not in out:
                out.append(n)
    return out


def artist_id(artist_credit: list) -> str | None:
    """The first credited artist's MusicBrainz id, for opening their profile."""
    return next(((c.get("artist") or {}).get("id") for c in artist_credit or [] if (c.get("artist") or {}).get("id")), None)


def years_active(life_span: dict | None) -> str:
    """'1988–' or '1965–1970' from a life span; '' when MusicBrainz doesn't know."""
    ls = life_span or {}
    begin, end = (ls.get("begin") or "")[:4], (ls.get("end") or "")[:4]
    if not begin:
        return ""
    return f"{begin}–{end}" if end or ls.get("ended") else f"{begin}–"


def year(date: str | None) -> int | None:
    return int(date[:4]) if date and date[:4].isdigit() else None


def seconds(ms) -> int | None:
    return round(ms / 1000) if ms else None


def query(api, entity: str, title_field: str, text: str, artist: str | list[str] | None, limit: int = LIMIT,
          release: str | None = None) -> list:
    """Search one entity. With an artist, match it as credited ("Machine Gun Kelly")
    or by the artist's own name ("mgk"), which beets' search() can't combine.
    A list of artists matches any of them (the app passes the popular source's most played ones).
    `release` (recordings, with an artist) also needs that album name: a famous song can have
    dozens of bootleg recordings that crowd out the album one."""
    artists = [a for a in ([artist] if isinstance(artist, str) else artist or []) if a and a.strip()]
    if not artists:
        return api.search(entity, {"": text}, limit=limit)
    t = api.format_search_term("", text)
    who = " OR ".join(f"artist:({a}) OR artistname:({a})" for a in map(lambda n: api.format_search_term("", n), artists))
    q = f"{title_field}:({t}) AND ({who})"
    if release:
        q += f" AND release:({api.format_search_term('', release)})"
    return api._get_resource(entity, query=q, limit=limit)[entity.replace("-", "_") + "s"]


def search_albums(api, text: str, artist: str | list[str] | None = None, limit: int = LIMIT) -> dict:
    found = query(api, "release-group", "releasegroup", text, artist, limit)
    return {"results": [{
        "id": rg["id"], "title": rg.get("title"), "artist": credit(rg.get("artist_credit")),
        "artist_id": artist_id(rg.get("artist_credit")), "type": rg.get("primary_type"), "secondary": rg.get("secondary_types") or [],
        "year": year(rg.get("first_release_date")), "score": rg.get("score"),
    } for rg in found]}


def search_songs(api, text: str, artist: str | list[str] | None = None, limit: int = LIMIT,
                 release: str | None = None) -> dict:
    found = query(api, "recording", "recording", text, artist, limit, release)
    out = []
    for rec in found:
        releases = rec.get("releases") or []
        studio = [r for r in releases if r.get("status") == "Official"
                  and (r.get("release_group") or {}).get("primary_type") == "Album"
                  and not (r.get("release_group") or {}).get("secondary_types")]
        first = min(studio or releases, key=lambda r: r.get("date") or "9999", default={})
        out.append({
            "id": rec["id"], "title": rec.get("title"), "artist": credit(rec.get("artist_credit")),
            "artist_id": artist_id(rec.get("artist_credit")), "artist_names": names(rec.get("artist_credit")), "length": seconds(rec.get("length")), "disambiguation": rec.get("disambiguation") or "",
            "album": (first.get("release_group") or {}).get("title") or first.get("title"),
            "album_id": (first.get("release_group") or {}).get("id"),
            "year": year(rec.get("first_release_date") or first.get("date")),
            "score": rec.get("score"), "_studio": bool(studio),
            "_version": is_version(f"{rec.get('title')} {rec.get('disambiguation') or ''}"),
        })
    # The same song turns up once per recording: the studio original first, then
    # ones only on compilations or with no length, which match YouTube worse.
    # MusicBrainz scores 80+ are all good text matches, so those are ordered by the rest.
    out.sort(key=lambda r: ((r["score"] or 0) < 80, r["_version"], not r["_studio"],
                            r["length"] is None, r["year"] or 9999))
    for r in out:
        del r["_studio"], r["_version"]
    return {"results": out}


def search_artists(api, text: str) -> dict:
    found = api.search("artist", {"": text}, limit=LIMIT)
    return {"results": [{
        "id": a["id"], "name": a.get("name"), "disambiguation": a.get("disambiguation") or "",
        "country": a.get("country"), "type": a.get("type"), "score": a.get("score"),
        "area": (a.get("area") or {}).get("name") or "", "years": years_active(a.get("life_span")),
    } for a in found]}


def browse_all(api, entity: str, max_pages: int = MAX_PAGES, **kwargs) -> list:
    """Every page of a browse: popular albums have more than 100 releases."""
    out = []
    for page in range(max_pages):
        got = api._browse(entity, limit=PAGE, offset=page * PAGE, **kwargs)
        out += got
        if len(got) < PAGE:
            break
    return out


def discography(api, artist_id: str) -> dict:
    groups = browse_all(api, "release-group", artist=artist_id, type="album|ep")
    own = [g for g in groups if not g.get("secondary_types")]   # no live albums, compilations...
    own.sort(key=lambda g: g.get("first_release_date") or "9999")
    return {"results": [{
        "id": g["id"], "title": g.get("title"), "type": g.get("primary_type"),
        "year": year(g.get("first_release_date")),
    } for g in own]}


def editions(api, group_id: str) -> dict:
    releases = browse_all(api, "release", inc="media", **{"release-group": group_id})
    rows = [{
        "id": r["id"], "title": r.get("title"), "date": r.get("date"), "country": r.get("country"),
        "status": r.get("status"), "disambiguation": r.get("disambiguation") or "",
        "format": " + ".join(sorted({m.get("format") or "?" for m in r.get("media") or []})),
        "tracks": sum(m.get("track_count") or 0 for m in r.get("media") or []),
    } for r in releases]
    return {"default": default_edition(rows), "editions": rows}


def default_edition(rows: list[dict]) -> str | None:
    """The standard edition: official, the most common track count (deluxe and
    bonus-track editions are the odd ones out), digital first, then the earliest."""
    official = [r for r in rows if r["status"] == "Official"] or rows
    if not official:
        return None
    usual = Counter(r["tracks"] for r in official).most_common(1)[0][0]
    pick = min((r for r in official if r["tracks"] == usual), key=lambda r: (
        "Digital Media" not in r["format"], r["date"] or "9999", COUNTRY_RANK.get(r["country"], 9)))
    return pick["id"]


def is_version(text: str) -> bool:
    """Whether a title or note names a version of a song (live, remix, unplugged, edit...)."""
    return bool(EDIT.search(text) or versionguard.versions(text))


def same_song_key(title: str | None) -> str:
    """A title as the same song on another edition would have it: lower case, letters and digits only, notes in
    brackets without a version word dropped ("Jamaica Farewell (Based On Traditional Aire)" = "Jamaica Farewell"),
    version words kept ("... (Live)" stays its own song)."""
    kept = re.sub(r"[(\[][^()\[\]]*[)\]]", lambda m: m.group(0) if is_version(m.group(0)) else " ", title or "")
    return re.sub(r"[^\w]+", "", unicodedata.normalize("NFKD", kept).lower())


def borrow_lengths(api, group_id: str | None, release_id: str, out: list[dict]) -> None:
    """Fills the lengths MusicBrainz lacks on this release and its recordings from the same song on another edition
    of the album: the same position on an edition with as many tracks first, else the middle of the matches. A
    track without a length can't be matched to the album's YouTube playlist, and a live take could pass for it.
    One browse (the first PAGE editions, with their tracks); if MusicBrainz doesn't answer, they stay missing."""
    if not group_id or all(t["length"] for t in out):
        return
    try:
        others = browse_all(api, "release", max_pages=1, inc="recordings", **{"release-group": group_id})
    except Exception as e:   # not fatal: the download goes on as before, asking the user to confirm those songs
        print(f"note: couldn't read the album's other editions for lengths ({' '.join(str(e).split())[:150]})", file=sys.stderr)
        return
    same_count, by_key = {}, {}
    for r in others:
        if r.get("id") == release_id:
            continue
        flat = [t for m in r.get("media") or [] if not VIDEO_MEDIA.search(m.get("format") or "") for t in m.get("tracks") or []]
        for i, t in enumerate(flat):
            ms = t.get("length") or (t.get("recording") or {}).get("length")
            if not ms:
                continue
            key = same_song_key(t.get("title") or (t.get("recording") or {}).get("title"))
            by_key.setdefault(key, []).append(ms)
            if len(flat) == len(out):
                same_count.setdefault((i, key), ms)
    for i, t in enumerate(out):
        if t["length"]:
            continue
        key = same_song_key(t["title"])
        ms = same_count.get((i, key)) or (sorted(by_key[key])[len(by_key[key]) // 2] if by_key.get(key) else None)
        t["length"] = seconds(ms)


def tracks(api, release_id: str) -> dict:
    rel = api.get_release(release_id, includes=["recordings", "artist-credits", "release-groups"])
    group = rel.get("release_group") or {}
    album_artist = credit(rel.get("artist_credit"))
    media = [m for m in rel.get("media") or [] if not VIDEO_MEDIA.search(m.get("format") or "")]
    out = []
    for disc, medium in enumerate(media, 1):
        for t in medium.get("tracks") or []:
            rec = t.get("recording") or {}
            track_credit = t.get("artist_credit") or rec.get("artist_credit") or rel.get("artist_credit")
            out.append({
                "disc": disc, "n": t.get("position"), "title": t.get("title") or rec.get("title"),
                "artist": credit(track_credit) or album_artist, "artist_names": names(track_credit),
                "length": seconds(t.get("length") or rec.get("length")), "recording_id": rec.get("id"),
            })
    borrow_lengths(api, group.get("id"), rel["id"], out)
    return {"release": {
        "id": rel["id"], "group_id": group.get("id"),
        # The release group title is the plain album name, without "(Deluxe Edition)" etc.,
        # the plain name identify.py starts from.
        "title": group.get("title") or rel.get("title"), "edition": rel.get("title"),
        "artist": album_artist, "artist_names": names(rel.get("artist_credit")),
        "artist_id": artist_id(rel.get("artist_credit")),
        "year": year(group.get("first_release_date") or rel.get("date")),
        "type": group.get("primary_type"), "discs": len(media),
        "disc_tracks": [len(m.get("tracks") or []) for m in media],
    }, "tracks": out}


COMMANDS = {"albums": search_albums, "songs": search_songs, "artists": search_artists,
            "discography": discography, "editions": editions, "tracks": tracks}


def main():
    with_artist = {"albums", "songs"}
    args_ok = len(sys.argv) == 3 or (len(sys.argv) == 4 and sys.argv[1] in with_artist)
    if not args_ok or sys.argv[1] not in COMMANDS:
        print(json.dumps({"error": "usage: python -m music_finding.mbsearch " + "|".join(COMMANDS) + ' <text or id> ["<artist>"]'}))
        sys.exit(1)
    config.read()
    try:
        result = COMMANDS[sys.argv[1]](MusicBrainzAPI(), *sys.argv[2:])
    except Exception as e:
        print(json.dumps({"error": f"MusicBrainz lookup failed: {type(e).__name__}: {' '.join(str(e).split())[:300]}"}))
        sys.exit(1)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
