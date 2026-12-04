# Read-only data for the new app window (app.pyw): the library with cover art, the
# genre tree in both groupings with which songs fall under each genre, and Last.fm's
# popular albums per genre. library.db is opened read-only (sqlite mode=ro), never
# through beets' Library, so the window can't change the library while it's showing it.
# Cover thumbnails and Last.fm answers are cached in pipeline/cache/; covers are served by address
# (art_bytes, for app.pyw's /art/ route), not sent inside the library data.
import hashlib
import json
import re
import sqlite3
import subprocess
import threading
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import core
from cover_art import coverart
import installdir

PIPELINE = Path(__file__).resolve().parents[1]
MUSIC = PIPELINE.parent
CACHE = PIPELINE / "cache"
COVERS = CACHE / "covers"
ALBUMS_CACHE = CACHE / "genre-albums.json"   # was lastfm-albums.json (Last.fm only) until 2026-12-01
FFMPEG = PIPELINE / "bin" / "ffmpeg.exe"
THUMB = 168             # px; grid tiles are 84 css px, so this is sharp at 2x
# Covers go to the window by address (app.pyw serves /art/...), never inside the library data: the
# browser loads only those on screen and caches them. Full-size covers (cover_art/coverart.py) come in sizes:
# s for tiles and rows, m for album pages and side panels (about 230-345 screen px at 125-150%),
# l for the Wall Show's big covers on TVs and 4K screens (index.html SHOW_SIZES).
ART = CACHE / "art"
ART_SIZES = {"s": THUMB, "m": 480, "l": 1000}   # l: the Wall Show's big covers on TVs and 4K screens
SMALL_SHARPEN = ",unsharp=3:3:0.5"   # shrinking a big cover this far softens it
ART_PATH = re.compile(r"^/art/([0-9a-f]{16})/([sml])\.jpg$")
FILE_THUMB_PATH = re.compile(r"^/art/file/([0-9a-f]{40})\.jpg$")
ALBUMS_PER_GENRE = 6
ALBUMS_MAX_AGE = 30 * 24 * 3600
# kept by fillgenres: Last.fm's lists (songs from before 2026-12-01) and the open-data ones (genresources.py,
# one JSON object of lists)
TAG_FIELDS = ("lastfm_track", "lastfm_album", "lastfm_artist", "lastfm_track1", "lastfm_artist1", "open_tags")
CREATE_NO_WINDOW = 0x08000000
ALBUMS_LOCK = threading.Lock()   # the window calls in from several threads
LIBRARY_LOCK = threading.Lock()

# Genres the "Browse by Genre" tree always shows, on top of the ones on your list and
# in your library, so there's something to explore beyond what you already have.
POPULAR = set("""alternative rock|indie rock|punk rock|pop punk|emo|heavy metal|grunge|classic rock|hard rock|
post-punk|shoegaze|dream pop|indie pop|synth-pop|electropop|dance-pop|k-pop|house|deep house|techno|trance|
drum and bass|dubstep|ambient|trip hop|downtempo|disco|bebop|hard bop|cool jazz|swing|smooth jazz|jazz fusion|
soul jazz|vocal jazz|indie folk|americana|folk rock|bluegrass|alternative country|country pop|outlaw country|
gangsta rap|trap|southern hip hop|alternative hip hop|conscious hip hop|neo soul|funk|soul|reggaeton|salsa|
bossa nova|dancehall|ska|roots reggae|delta blues|chicago blues|blues rock|opera|baroque|modern classical|
metalcore|progressive rock|psychedelic rock|garage rock|new wave|post-rock|lo-fi|chillwave|electro house|
progressive house""".replace("\n", "").split("|"))

# Audio quality tiers (the Quality column and filter). Lossless formats keep everything; above 16-bit or
# 48 kHz is hi-res. Lossy files by bitrate: AAC 256 / MP3 V0-320 are high, YouTube's AAC 128 (read as
# 127) is standard. Opus and Vorbis sound as good with fewer bits, so their cut-offs are lower.
LOSSLESS = {"FLAC", "ALAC", "APE", "WavPack", "AIFF", "WAVE", "DSD Stream File"}
EFFICIENT = {"Opus", "OGG"}
HIGH_KBPS, STANDARD_KBPS = 220, 120
HIGH_KBPS_EFFICIENT, STANDARD_KBPS_EFFICIENT = 160, 96
FORMAT_NAMES = {"WAVE": "WAV", "Windows Media": "WMA", "OGG": "Ogg Vorbis", "DSD Stream File": "DSD"}


def quality(fmt: str | None, bitrate: int | None, samplerate: int | None, bitdepth: int | None) -> tuple[str, str]:
    """(tier, label) for a file, from beets' format, bitrate (bit/s), sample rate (Hz) and bit depth:
    tier is hires / lossless / high / standard / low / unknown; label like "AAC 256 kbps" or
    "FLAC 24-bit/96 kHz". Bit depth only counts for lossless files (beets says 16 for AAC too)."""
    fmt = fmt or ""
    name = FORMAT_NAMES.get(fmt, fmt)
    if fmt in LOSSLESS:
        khz = f"{(samplerate or 0) / 1000:g} kHz" if samplerate else ""
        detail = f"{bitdepth}-bit/{khz}" if bitdepth and khz else khz or (f"{bitdepth}-bit" if bitdepth else "")
        hires = (bitdepth or 0) > 16 or (samplerate or 0) > 48000
        return ("hires" if hires else "lossless"), f"{name} {detail}".strip()
    kbps = round((bitrate or 0) / 1000)
    if not kbps:
        return "unknown", name
    high, standard = (HIGH_KBPS_EFFICIENT, STANDARD_KBPS_EFFICIENT) if fmt in EFFICIENT else (HIGH_KBPS, STANDARD_KBPS)
    tier = "high" if kbps >= high else "standard" if kbps >= standard else "low"
    return tier, f"{name} {kbps} kbps"


def load_settings() -> dict:
    try:
        return json.loads((PIPELINE / "settings.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def output_dir(settings: dict) -> Path:
    out = Path(settings.get("output_dir") or installdir.default_dir())
    return out if out.is_absolute() else MUSIC / out


def song_file(song_id) -> Path:
    """Where one library song's file is (Show in Folder)."""
    if not isinstance(song_id, int) or isinstance(song_id, bool):
        raise ValueError("bad song id")
    if not has_library():
        raise ValueError("there's no library yet")
    with closing(open_db()) as db:
        row = db.execute("select path from items where id = ?", (song_id,)).fetchone()
    if not row:
        raise ValueError("that song isn't in the library any more")
    p = Path(as_text(row[0]))
    return p if p.is_absolute() else output_dir(load_settings()) / p


LIBRARY_DB = PIPELINE / "library.db"


def open_db() -> sqlite3.Connection:
    return sqlite3.connect(f"file:{LIBRARY_DB.as_posix()}?mode=ro", uri=True)


def has_library() -> bool:
    """beets makes library.db on the first download; a fresh install has none yet."""
    return LIBRARY_DB.exists()


def match_counts() -> dict:
    """How many songs have no MusicBrainz match, for Preferences > Check Unmatched Songs."""
    if not has_library():
        return {"total": 0, "unmatched": 0}
    with closing(open_db()) as db:
        total, unmatched = db.execute("select count(*), sum(coalesce(mb_trackid, '') = '') from items").fetchone()
    return {"total": total or 0, "unmatched": unmatched or 0}


def lock_names(value) -> list[str]:
    """phx_locked ("album,art,title") as the Edit sheet's field names (tageditor.LOCKS)."""
    from library_management import tageditor
    have = {f.strip() for f in as_text(value).split(",") if f.strip()}
    return [k for k, raw in tageditor.LOCKS.items() if have & set(raw)]


DETAIL_FIELDS = ("title", "artist", "album", "albumartist", "year", "track", "tracktotal", "disc", "disctotal",
                 "genres", "length", "bitrate", "format", "path", "mb_trackid", "mb_releasegroupid", "mb_albumid")
MAX_DETAILS = 20000


def song_details(ids) -> list[dict]:
    """What the Edit sheet shows for these songs: every field it edits, which of them are locked, how the
    song was matched. Read-only, like everything here."""
    if not isinstance(ids, list) or not 1 <= len(ids) <= MAX_DETAILS \
            or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
        raise ValueError("bad song ids")
    if not has_library():
        return []
    out = {}
    with closing(open_db()) as db:
        for start in range(0, len(ids), 900):   # sqlite's limit on ? per query
            chunk = ids[start:start + 900]
            marks = ",".join("?" * len(chunk))
            for row in db.execute(f"select id, {', '.join(DETAIL_FIELDS)} from items where id in ({marks})", chunk):
                d = dict(zip(("id",) + DETAIL_FIELDS, row, strict=True))
                d["genre"] = as_text(d.pop("genres")).split("\x00")[0]
                d["file"] = Path(as_text(d.pop("path"))).name
                d["format"] = as_text(d["format"])
                for k in ("title", "artist", "album", "albumartist", "mb_trackid", "mb_releasegroupid", "mb_albumid"):
                    d[k] = as_text(d[k])
                d["length"] = round(d["length"] or 0)
                out[d["id"]] = {**d, "locked": [], "status": ""}
            for rid, key, value in db.execute(f"select entity_id, key, value from item_attributes where key in "
                                              f"('phx_locked', 'phx_status') and entity_id in ({marks})", chunk):
                if rid in out:
                    if key == "phx_locked":
                        out[rid]["locked"] = lock_names(value)
                    else:
                        out[rid]["status"] = as_text(value)
    return [out[i] for i in ids if i in out]


def as_text(value) -> str:
    return value.decode("utf-8", "replace") if isinstance(value, bytes) else (value or "")


MULTI = "\\␀"   # beets.dbcore.types.MULTI_VALUE_DELIMITER (not imported: the window loads without beets)


def guests(artists, artist_ids) -> list[list[str]]:
    """A song's featured artists as [name, MusicBrainz id or ""]: the credited artists after the first
    (the song's own artist), from beets' multi-value artists / mb_artistids. Explore's Artists pane
    draws them as credits."""
    names, ids = as_text(artists).split(MULTI), as_text(artist_ids).split(MULTI)
    out, seen = [], {names[0]}
    for i, name in enumerate(names[1:], 1):
        if name and name not in seen:
            seen.add(name)
            out.append([name, ids[i] if i < len(ids) else ""])
    return out


def cover_cache_file(path: Path) -> Path:
    """Where a file's cover thumbnail is cached. A script that changes a file's embedded art deletes this."""
    return COVERS / (hashlib.sha1(str(path).encode("utf-8")).hexdigest() + ".jpg")


def parse_art_path(path: str) -> tuple[str, str, str] | None:
    """A cover address the window asks the local server for -> ("master", name, size) for a full-size
    cover's size, ("file", thumbnail name, "s") for a file's own thumbnail; None for anything else."""
    path = path.split("?", 1)[0]
    m = ART_PATH.match(path)
    if m:
        return "master", m.group(1), m.group(2)
    m = FILE_THUMB_PATH.match(path)
    return ("file", m.group(1), "s") if m else None


def art_bytes(kind: str, key: str, size: str) -> bytes | None:
    """The JPEG behind a cover address (parse_art_path), made from the full-size cover on first use and
    kept in cache/art. None when there's no such cover."""
    if kind == "file":
        p = COVERS / f"{key}.jpg"
        return (p.read_bytes() or None) if p.is_file() else None
    out = ART / f"{key}-{size}.jpg"
    if out.is_file():
        return out.read_bytes()
    master = coverart.read_master(output_dir(load_settings()), key)
    if not master:
        return None
    px = ART_SIZES[size]
    vf = f"scale='min({px},iw)':'min({px},ih)':flags=lanczos" + (SMALL_SHARPEN if size == "s" else "")
    try:
        jpg = subprocess.run([str(FFMPEG), "-loglevel", "error", "-i", "pipe:0", "-vf", vf, "-q:v", "3",
                              "-f", "image2", "-c:v", "mjpeg", "pipe:1"], input=master,
                             capture_output=True, timeout=20, creationflags=CREATE_NO_WINDOW, check=False).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    if not jpg:
        return None
    ART.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(f".{threading.get_ident()}.tmp")
    tmp.write_bytes(jpg)
    try:
        core.replace_file(tmp, out)
    except OSError:   # another thread made the same size at the same time; theirs will do
        tmp.unlink(missing_ok=True)
    return jpg


def master_of(song_id: int) -> bytes | None:
    """A library song's full-size cover (cover_art/coverart.py), None when it has none yet."""
    if not has_library():
        return None
    with closing(open_db()) as db:
        row = db.execute("select value from item_attributes where key = 'phx_art' and entity_id = ?", (song_id,)).fetchone()
    return coverart.read_master(output_dir(load_settings()), as_text(row[0])) if row else None


def cover_for(path: Path) -> str | None:
    """The address of a square JPEG thumbnail of the file's embedded art, for songs without a full-size
    cover yet, cached by path. (Not by modified time: re-filing genres rewrites every file's tags, which
    would redo every thumbnail.) The thumbnail's own time goes in the address, so a new one shows."""
    if not path.exists():
        return None
    COVERS.mkdir(parents=True, exist_ok=True)
    cached = cover_cache_file(path)
    if not cached.exists():
        scale = f"scale={THUMB}:{THUMB}:force_original_aspect_ratio=increase,crop={THUMB}:{THUMB}"
        try:
            jpg = subprocess.run([str(FFMPEG), "-loglevel", "error", "-i", str(path), "-an", "-frames:v", "1",
                                  "-vf", scale, "-q:v", "6", "-f", "image2", "-c:v", "mjpeg", "pipe:1"],
                                 capture_output=True, timeout=20, creationflags=CREATE_NO_WINDOW, check=False).stdout
        except (OSError, subprocess.TimeoutExpired):
            return None
        # Write then rename, so a crash can't leave half a picture. An empty file means "no art",
        # so it isn't retried every start.
        tmp = cached.with_suffix(f".{threading.get_ident()}.tmp")
        tmp.write_bytes(jpg)
        try:
            core.replace_file(tmp, cached)
        except OSError:   # Windows: someone else is writing or reading the same picture; theirs will do
            tmp.unlink(missing_ok=True)
    try:
        st = cached.stat()
    except OSError:
        return None
    return f"art/file/{cached.stem}.jpg?v={st.st_mtime_ns}" if st.st_size else None


def read_playlists() -> list[dict]:
    """Synced Playlists: [{"name", "url"}] from playlists.txt (myplaylists.py reads and edits it)."""
    from playlists import myplaylists

    return myplaylists.read()


def read_genre_list() -> list[str]:
    """The genre list in use (my-genres.txt when you've saved your own, else genres.txt)."""
    from genre_filing import fillgenres as fg

    lines = fg.list_file().read_text(encoding="utf-8").splitlines()
    return [ln.strip() for ln in lines if ln.strip() and not ln.startswith("#")]


def library() -> dict:
    """Songs, albums (grouped by album artist + album, with cover art), playlists, genre list, settings.
    One load at a time: a page reload during a slow first load waits, then gets the cached covers."""
    with LIBRARY_LOCK:
        return _library()


def _library() -> dict:
    settings = load_settings()
    out_dir = output_dir(settings)
    rows = []
    if has_library():
        with closing(open_db()) as db:
            rows = db.execute("select id, title, artist, albumartist, album, year, genres, length, added, track, path, "
                              "mb_artistid, disc, disctotal, tracktotal, mb_releasegroupid, format, bitrate, samplerate, bitdepth, "
                              "artists, mb_artistids from items order by added, id").fetchall()
            locks = dict(db.execute("select entity_id, value from item_attributes where key = 'phx_locked'").fetchall())
            arts = {i: as_text(v) for i, v in db.execute("select entity_id, value from item_attributes where key = 'phx_art'")}
    else:
        locks, arts = {}, {}
    songs, paths, groups = [], [], defaultdict(list)
    discs = defaultdict(dict)        # album key -> {disc: its track count}, where MusicBrainz gave one
    disc_count = defaultdict(int)    # album key -> how many discs the album has
    for (rid, title, artist, aa, album, year, genres, length, added, track, path, aid, disc, disctotal, tracktotal, rg,
         fmt, bitrate, samplerate, bitdepth, artists, artist_ids) in rows:
        key = ((aa or artist or "").strip(), (album or title or "").strip())
        if tracktotal:
            discs[key][disc or 1] = max(tracktotal, discs[key].get(disc or 1, 0))
            disc_count[key] = max(disc_count[key], disctotal or 1)
        p = Path(as_text(path))
        full = p if p.is_absolute() else out_dir / p
        groups[key].append(len(songs))
        songs.append({"id": rid, "t": title, "a": artist, "al": album or "", "y": year or None,
                      "g": as_text(genres).split("\x00")[0], "len": round(length or 0), "add": int(added or 0),
                      "n": track or 0, "ext": full.suffix.lstrip("."), "f": full.name,
                      "aid": as_text(aid),   # MusicBrainz artist id: opens the artist's profile
                      "rg": as_text(rg)})    # MusicBrainz release group: "Get the Rest" opens the album's page
        songs[-1]["q"], songs[-1]["ql"] = quality(as_text(fmt), bitrate, samplerate, bitdepth)   # tier + "AAC 256 kbps"
        lk = lock_names(locks.get(rid))
        if lk:
            songs[-1]["lk"] = lk   # fields set by hand (or kept from an imported file): the lock badge
        ft = guests(artists, artist_ids)
        if ft:
            songs[-1]["ft"] = ft   # featured artists [name, MusicBrainz id]: Explore's credits
        paths.append(full)
    keys = list(groups)

    def cover_song(idxs: list[int]) -> int:
        # A song tagged with the album's exact release (album download, full MusicBrainz match) carries the
        # album's own art; one moved onto the album later may still have a compilation's or a video's picture.
        return next((i for i in idxs if songs[i]["rg"] and songs[i]["n"]), idxs[0])

    def album_art(idxs: list[int]) -> tuple[str | None, str]:
        """(small cover address, full-size cover name or "") for an album: its full-size cover when one
        of its songs has one (cover_art/coverart.py), else a thumbnail of the cover song's file art."""
        first = cover_song(idxs)
        for i in [first] + idxs:
            h = arts.get(songs[i]["id"], "")
            if coverart.is_hash(h) and coverart.master_path(out_dir, h).is_file():
                return f"art/{h}/s.jpg", h
        return cover_for(paths[first]), ""

    with ThreadPoolExecutor(max_workers=4) as pool:
        covers = list(pool.map(lambda k: album_art(groups[k]), keys))
    albums = []
    for (artist, name), (cover, art) in zip(keys, covers, strict=True):
        idxs = groups[(artist, name)]
        years = [songs[i]["y"] for i in idxs if songs[i]["y"]]
        for i in idxs:
            songs[i]["alb"] = len(albums)
        albums.append({"id": len(albums), "name": name, "artist": artist, "songs": idxs,
                       "year": min(years) if years else None, "genre": songs[idxs[0]]["g"],
                       "added": max(songs[i]["add"] for i in idxs), "cover": cover,
                       "art": art,   # full-size cover's name: the page asks for art/<name>/m.jpg where it's drawn big
                       # tracks on the whole album, None when unknown: MusicBrainz never said, or you
                       # have songs from only some of its discs (their counts don't cover the others)
                       "total": sum(discs[(artist, name)].values())
                       if discs[(artist, name)] and len(discs[(artist, name)]) >= disc_count[(artist, name)] else None,
                       "rg": next((songs[i]["rg"] for i in idxs if songs[i]["rg"]), "")})
    from genre_filing import genrerules

    return {"songs": songs, "albums": albums, "playlists": read_playlists(), "genres": read_genre_list(),
            "genre_rules": genrerules.current_rules(),
            "settings": {k: v for k, v in settings.items() if k != "output_dir"}, "folder": out_dir.name}


def song_tags() -> dict[int, set[str]]:
    """Per song id, every tag kept by fillgenres (Last.fm and open data) plus the song's own genres."""
    if not has_library():
        return {}
    with closing(open_db()) as db:
        rows = db.execute("select id, genres from items").fetchall()
        attrs = db.execute("select entity_id, key, value from item_attributes where key in (%s)"
                           % ",".join("?" * len(TAG_FIELDS)), TAG_FIELDS).fetchall()
    kept = defaultdict(set)
    for rid, _, value in attrs:
        try:
            lists = json.loads(as_text(value))
            for tags in lists.values() if isinstance(lists, dict) else [lists]:
                kept[rid].update(t.lower() for t in tags)
        except (ValueError, TypeError, AttributeError):
            continue   # a hand-edited or damaged value: just don't use it
    out = {}
    for rid, genres in rows:
        own = {g.lower() for g in as_text(genres).split("\x00") if g}
        out[rid] = kept[rid] | own
    return out


def genres() -> dict:
    """The genre tree (beets' history grouping and our sounds-like grouping), trimmed to the
    genres worth showing, with the songs under each genre. Albums come from genre_albums()."""
    import yaml
    from beetsplug.lastgenre import flatten_tree

    from genre_filing import fillgenres as fg

    tree = PIPELINE / "libs" / "beetsplug" / "lastgenre" / "genres-tree.yaml"
    branches = []
    flatten_tree(yaml.safe_load(tree.read_text(encoding="utf-8")), [], branches)
    hist = fg.tree_parents(branches)
    sound = fg.sound_parents(hist)
    top = sorted(fg.allowed())
    tags = song_tags()
    present = {t for ts in tags.values() for t in ts}
    wanted = {g for g in set(top) | POPULAR | present if g in hist}
    for g in list(wanted):   # keep every genre's parents so the tree stays connected in both groupings
        for parents in (hist, sound):
            wanted.update(fg.ancestors(g, parents))
    # "lib" holds song ids, not positions: the library may have changed since library() was read.
    # The page turns them into positions in its own song list ("by": "id").
    nodes = {g: {"albums": None, "lib": sorted(i for i, ts in tags.items() if g in ts)} for g in wanted}
    return {"top": top, "hist": {g: hist[g] for g in wanted}, "sound": {g: sound[g] for g in wanted}, "nodes": nodes,
            "by": "id"}


def _albums_cache() -> dict:
    try:
        return json.loads(ALBUMS_CACHE.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}


def _lastfm_albums(tag: str) -> list[dict]:
    """Last.fm's top albums for a tag (only asked with the user's own Pro key)."""
    q = urllib.parse.urlencode({"method": "tag.gettopalbums", "tag": tag, "api_key": core.lastfm_key(),
                                "format": "json", "limit": ALBUMS_PER_GENRE})
    body = core.lastfm_get("https://ws.audioscrobbler.com/2.0/?" + q)
    if body.get("error") == core.LASTFM_PRO_ERROR:
        raise ValueError(f"no popular albums: {core.LASTFM_PRO_NOTE}")
    if "error" in body or "albums" not in body:   # rate limit, service down...: an error, not "no albums"
        raise ValueError(body.get("message") or "Last.fm sent an answer without albums")
    found = body["albums"].get("album", [])
    if isinstance(found, dict):   # Last.fm sends a single album as an object, not a list
        found = [found]
    return [{"title": a.get("name"), "artist": (a.get("artist") or {}).get("name"),
             "cover": next((i["#text"] for i in a.get("image", []) if i.get("size") == "large" and i.get("#text")), None)}
            for a in found]


def genre_albums(tag: str) -> list[dict]:
    """Popular albums for a genre tag (title, artist, cover URL; "id" = release group from
    ListenBrainz), cached for 30 days: Last.fm's with the user's own Pro key, else ListenBrainz's
    (opendata.tag_albums). Raises OSError/ValueError if neither can be reached; the page shows that."""
    from . import opendata
    cache = _albums_cache()
    hit = cache.get(tag)
    if hit and time.time() - hit["at"] < ALBUMS_MAX_AGE:
        return hit["albums"]
    albums = []
    if core.own_lastfm_key():
        try:
            albums = _lastfm_albums(tag)
        except (OSError, ValueError):
            albums = []
    if not albums:
        try:
            albums = opendata.tag_albums(tag, ALBUMS_PER_GENRE)
        except (opendata.Down, opendata.Refused) as e:
            raise ValueError(str(e)) from e
    with ALBUMS_LOCK:
        cache = _albums_cache()   # re-read: another genre may have been saved meanwhile
        cache[tag] = {"at": time.time(), "albums": albums}
        CACHE.mkdir(parents=True, exist_ok=True)
        ALBUMS_CACHE.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    return albums
