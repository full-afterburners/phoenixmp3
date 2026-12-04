# Album-wide decisions, after new songs are in the library (identify.py decided each song on its own).
# Runs on the albums that got a song this run.
#
#   python -m song_matching.albums <run-config.yaml> [--since <unix time>] [--pretend]
#
# This run's songs are those imported since <unix time> plus those identify.py decided again in the
# library (cache/identify-run.json); downloadrun.py deletes that file when a job starts.
#
#  - Edition. An album (MusicBrainz release group) has several releases: standard, deluxe, "3am
#    Edition", "Paradise Edition"... The album takes the edition that holds the most of your songs of
#    it, the standard one on a tie (official, titled like the album, earliest). All 15 songs on the
#    standard: "Midnights". 13 standard + 2 bonus tracks only the 3am Edition has: all 15 under
#    "Midnights (3am Edition)", with that edition's track numbers. So a bonus track downloaded later can
#    rename an album you already have; its files move and the playlists follow.
#  - Same name, two albums. One artist, two albums with one name (Weezer's Green and Red): MusicBrainz's
#    label goes in the name, "Weezer (Green Album)", else the year.
#  - Covers are cover_art/coverart.py's (the step after dedupe.py): songs moved to another album, new songs and
#    files without art get their album's cover there.
#  - Fields named in a song's phx_locked (set by hand, or kept from an imported file: identify.py
#    --keep-tags, stored here first) are never changed here.
#  - Music you put in the music folder yourself (core.is_yours) is never moved; when its folder's
#    matching is off, changes go into the library only and its file isn't touched (core.may_write).
# Each album needs one track-list lookup per edition looked at (EDITIONS_TRIED at most).
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

from beets import config

import core
from . import identify as idf

SETTINGS = core.load_settings()   # music you put in the folder: never moved, not written when matching is off
EDITIONS_TRIED = 8           # releases of an album whose track lists are compared
EDITION_NOTE = re.compile(r"\b(deluxe|expanded|anniversary|bonus|special|complete|tour|collector'?s|extended|"
                          r"edition|remaster(ed)?|reissue)\b", re.I)


# --- decisions (no library needed: songs are anything with title, length, mb_trackid) ---------------

def locked(song, field: str) -> bool:
    return field in {f.strip() for f in str(getattr(song, "phx_locked", "") or "").split(",")}


def editions(svc, gid: str, group_title: str) -> list[dict]:
    """The album's official releases, standard first, one per distinct edition (title, note, size)."""
    rels = sorted(svc.group_releases(gid), key=lambda r: idf.release_order(r, group_title))
    out, seen = [], set()
    for r in rels:
        if idf.STATUS_RANK.get((r.get("status") or "").lower(), 9) > 1:
            continue
        key = (idf.plain(r.get("title")), idf.plain(r.get("disambiguation")), r.get("track_count"))
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out[:EDITIONS_TRIED]


def edition_name(group_title: str, rel: dict, standard: bool) -> str:
    """'Midnights' for the standard edition. Another edition: its own title when that extends the
    album's ("Born to Die – The Paradise Edition"; never a censored "NFR!"), else the album's title with
    the edition's note ("Get Born (Expanded Edition)")."""
    if standard:
        return group_title
    title, note = rel.get("title") or group_title, (rel.get("disambiguation") or "").strip()
    if idf.plain(title) != idf.plain(group_title) and idf.plain(title).startswith(idf.plain(group_title)):
        return title
    if not EDITION_NOTE.search(note):   # "explicit", "Japan version", "Amazon exclusive": not an edition's name
        return group_title
    if note == note.lower():   # MusicBrainz writes notes in lower case: "expanded edition"
        note = re.sub(r"\b[a-z]", lambda m: m.group(0).upper(), note)
    return f"{group_title} ({note})" if note else group_title


def choose_edition(svc, gid: str, group_title: str, songs: list):
    """(album name, release, {index in songs: track}) for the edition holding the most of the songs.
    The first release with a track list is the standard one (MusicBrainz has releases nobody entered
    tracks for); another edition wins only by holding more of the songs, so labels like "explicit",
    "Japan version" or "Amazon exclusive" never name an album that has nothing extra."""
    best, standard = None, None
    for rel in editions(svc, gid, group_title):
        tracks = svc.tracks(rel["id"])
        if not tracks:
            continue
        hits = {i: t for i, s in enumerate(songs) if (t := idf.find_on(tracks, s))}
        standard = standard or rel["id"]
        name = edition_name(group_title, rel, standard=(rel["id"] == standard))
        # Of editions holding as many, one shown under the plain name wins (American Idiot's first
        # release has an incomplete track list; its "Mastered for iTunes" one isn't a different album)
        if best is None or len(hits) > len(best[2]) or (len(hits) == len(best[2]) and name == group_title != best[0]):
            best = (name, rel, hits)
        if len(hits) == len(songs) and best[0] == group_title:
            break   # every song is on it, under the plain name: nothing further down can do better
    return best


def labels(albums: dict) -> dict:
    """albums: {(artist, base name): {group id: (label, year)}} -> {(artist, base name, group id): name}
    for names shared by two or more of one artist's albums."""
    out = {}
    for (artist, base), groups in albums.items():
        if len(groups) < 2:
            continue
        for gid, (label, year) in groups.items():
            out[(artist, base, gid)] = f"{base} ({label or year})" if (label or year) else base
    return out


# --- the library ----------------------------------------------------------------------------------

VIDEO_IN = re.compile(r"(?:v=|youtu\.be/)([0-9A-Za-z_-]{11})")


def song_key(item) -> str:
    """identify.py's key for a new song: its YouTube id (comment tag), else its file name without extension."""
    m = VIDEO_IN.search(item.comments or "")
    return m.group(1) if m else Path(os.fsdecode(item.path)).stem


def decided(run: dict, item) -> dict:
    """What identify.py decided about this song this run ({} if nothing): a new file is keyed by its
    YouTube id or its tags (identify.tag_key: beets renamed the file), a library song by its id."""
    return run.get(f"id:{item.id}") or run.get(song_key(item)) or run.get(idf.tag_key(item)) or {}


def identify_run() -> dict:
    """What identify.py decided this run: {song key: {"status", "moved", "locked"}}."""
    import json
    try:
        return json.loads(idf.RUN_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def store_status(new: list, run: dict, pretend: bool) -> None:
    """The song's state (identified / unmatched / pending) on its library entry; files can't carry it."""
    for it in new:
        status = decided(run, it).get("status") or ("identified" if it.mb_trackid else "unmatched")
        if it.get("phx_status") != status and not pretend:
            it["phx_status"] = status
            it.store()


def store_locks(new: list, run: dict, pretend: bool) -> None:
    """Fields an imported file kept (identify.py --keep-tags) go into phx_locked, before anything here
    looks at the song, so its album, track numbers and cover stay as they came."""
    for it in new:
        kept = set(decided(run, it).get("locked") or [])
        have = {f.strip() for f in str(it.get("phx_locked") or "").split(",") if f.strip()}
        if kept - have and not pretend:
            it["phx_locked"] = ",".join(sorted(have | kept))
            it.store()


def save(item, changes: dict, moves: dict, pretend: bool) -> bool:
    """Apply the changed fields not locked by hand, write the file and move it. False if it couldn't be written."""
    changes = {k: v for k, v in changes.items() if item.get(k) != v and not locked(item, k)}
    if not changes or pretend:
        return bool(changes)
    for k, v in changes.items():
        item[k] = v
    if not core.may_write(item, SETTINGS):   # matching is off for this folder: the library only
        item.store()
        return True
    if not item.try_write():
        print(f"  albums: couldn't write tags, will try again next time - {item.artist} - {item.title}", flush=True)
        return False
    old = os.fsdecode(item.path)
    try:
        if not core.is_yours(item):   # music you put in the folder stays where you put it
            item.move()
    except Exception as e:   # noqa: BLE001 - the tags are right; the old file name stays
        print(f"  albums: couldn't move file ({e}) - {item.artist} - {item.title}", flush=True)
    item.store()
    if os.fsdecode(item.path) != old:
        moves[old] = os.fsdecode(item.path)
    return True


def do_editions(svc, lib, touched: set, moves: dict, pretend: bool) -> set:
    """Edition names and track numbers for the touched albums. Returns the ids of songs whose album changed."""
    changed = set()
    for gid in sorted(touched):
        songs = list(lib.items(f"mb_releasegroupid:{gid}"))
        group = svc.kept(("group", gid), lambda gid=gid: svc.api._lookup("release-group", gid))
        found = choose_edition(svc, gid, group.get("title") or songs[0].album, songs)
        if not found:
            continue
        name, rel, hits = found
        for i, it in enumerate(songs):
            # the album's MusicBrainz label ("Green Album") is library-only: files don't carry it
            new = {"album": name, "releasegroupdisambig": group.get("disambiguation") or ""}
            if i in hits:
                t = hits[i]
                new.update({"mb_albumid": rel["id"], "track": t["position"], "tracktotal": t["count"], "disc": t["disc"]})
            before = it.album
            if save(it, new, moves, pretend):
                print(f'  albums: {it.artist} - {it.title}: "{before}" -> "{name}"' + (" (pretend)" if pretend else ""), flush=True)
                if before != name:
                    changed.add(it.id)
    return changed


def artist_songs(lib, names: set) -> list:
    """The library's songs by these artists (album artist, or artist), asked of the database so a big
    library isn't read whole on every download."""
    from beets.dbcore.query import MatchQuery, OrQuery
    seen, out = set(), []
    for name in names:
        for it in lib.items(OrQuery([MatchQuery("albumartist", name), MatchQuery("artist", name)])):
            if it.id not in seen:
                seen.add(it.id)
                out.append(it)
    return out


def do_labels(lib, artists: set, moves: dict, pretend: bool) -> None:
    """Same-named albums of one artist get MusicBrainz's label (or the year). artists: names as tagged."""
    by_name: dict = defaultdict(dict)
    keys = {idf.plain(a) for a in artists}
    songs = [it for it in artist_songs(lib, artists) if it.mb_releasegroupid and idf.plain(it.albumartist or it.artist) in keys]
    for it in songs:
        label = it.get("releasegroupdisambig") or ""
        base = re.sub(rf"\s*\({re.escape(label)}\)$", "", it.album) if label else it.album
        by_name[(idf.plain(it.albumartist or it.artist), base)][it.mb_releasegroupid] = (label, it.year)
    names = labels(by_name)
    for it in songs:
        label = it.get("releasegroupdisambig") or ""
        base = re.sub(rf"\s*\({re.escape(label)}\)$", "", it.album) if label else it.album
        name = names.get((idf.plain(it.albumartist or it.artist), base, it.mb_releasegroupid))
        if name and save(it, {"album": name}, moves, pretend):
            print(f'  albums: {it.artist} - {it.title}: album "{name}" (another album has the same name)', flush=True)


def this_runs_songs(lib, run: dict, since: float | None) -> list:
    """Songs imported since the run started, plus library songs identify.py --library decided again
    (keyed "id:<n>"). Asked of the database, not by reading the whole library."""
    from beets.dbcore.query import NumericQuery
    out = {it.id: it for it in lib.items(NumericQuery("added", f"{since}.."))} if since is not None else {}
    for key in run:
        if key.startswith("id:") and key[3:].isdigit() and int(key[3:]) not in out:
            it = lib.get_item(int(key[3:]))
            if it:
                out[it.id] = it
    return list(out.values())


def main() -> int:
    from beets.library import Library

    from playlists import writeplaylists
    args = sys.argv[1:]
    pretend = "--pretend" in args
    since = float(args[args.index("--since") + 1]) if "--since" in args else None
    config.read()
    config.set_file(args[0])
    out_root = Path(config["directory"].as_filename())
    lib = Library(config["library"].as_filename(), str(out_root))
    run = identify_run()
    new = this_runs_songs(lib, run, since)
    store_locks(new, run, pretend)
    touched = {it.mb_releasegroupid for it in new if it.mb_releasegroupid}
    svc, moves = idf.Services(), {}
    try:
        do_editions(svc, lib, touched, moves, pretend)
    except idf.NoAnswer as e:
        print(f"  albums: couldn't reach MusicBrainz ({e}), albums are checked again next run", flush=True)
        return 1
    do_labels(lib, {n for it in new for n in (it.albumartist, it.artist) if n}, moves, pretend)
    store_status(new, run, pretend)
    if moves:
        writeplaylists.relink(moves, out_root)
    return 0


if __name__ == "__main__":
    sys.exit(main())
