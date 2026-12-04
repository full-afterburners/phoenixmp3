# Matches a folder of music the user put in the music folder as one album, the way CD rippers do:
# a CD's track count and track lengths pick out its release far better than each song on its own.
# Runs in Scan Music Folder after inplace.py, before identify.py --library (downloadrun._scan).
#
#   python -m song_matching.cdmatch <run-config.yaml> <ids.json> <out pins.json>
#
# The songs (ids.json: the ones to be matched; matching off is never in it) are grouped by the folder
# they're in. For each folder of CD_MIN songs or more:
#  - artist and album: the songs' own tags (most common), else the folder names (inplace.py already
#    put tagnames.from_path's guess in the library);
#  - order: disc + track number when every song has one, else the number the file name starts with,
#    else the file name;
#  - the album's MusicBrainz release groups (identify.Services.groups_named; by name alone for an
#    album without a real artist, such as "Various Artists"), CD_GROUPS at most, and their releases in
#    identify's order (official, titled like the group, earliest), CD_RELEASES each: the first release
#    with exactly as many tracks as the folder has songs, every known length within CD_GAP seconds of
#    its song's, wins.
# Each song of a folder that fits is pinned to its track's recording and the release group, written to
# pins.json ({"<id>": {"recording", "group"}}) for identify.py --pin (the Edit sheet's "Wrong album?"
# uses the same pins). A song identify can't place there stays as it was. Folders that fit nothing are
# matched song by song as before. MusicBrainz not answering skips that folder, never the run.
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

from beets import config
from beets.library import Library

from . import identify as idf
from .tagnames import TRACK_PREFIX, real

CD_MIN = 3            # songs in a folder before it's taken for an album
CD_GROUPS = 5         # release groups of that name tried
CD_RELEASES = 6       # releases (editions) tried per group: each is one track-list lookup
CD_GAP = 5            # seconds a track may differ from its song (rips are exact; MusicBrainz rounds)
CD_KNOWN = 0.6        # share of tracks that need a length on MusicBrainz


def most(values: list[str]) -> str:
    found = Counter(v.strip() for v in values if v and v.strip())
    return found.most_common(1)[0][0] if found else ""


def ordered(items: list) -> list:
    """The folder's songs in album order."""
    if all(i.track for i in items) and len({(i.disc or 1, i.track) for i in items}) == len(items):
        return sorted(items, key=lambda i: (i.disc or 1, i.track))
    def number(i):
        m = re.match(r"^\s*(\d{1,2})[-.](\d{1,3})|^\s*(\d{1,3})", Path(i.path.decode() if isinstance(i.path, bytes) else i.path).stem)
        if not m or not TRACK_PREFIX.match(Path(i.path.decode() if isinstance(i.path, bytes) else i.path).stem):
            return (99, 999)
        return (int(m.group(1)), int(m.group(2))) if m.group(1) else (1, int(m.group(3)))
    return sorted(items, key=lambda i: (number(i), Path(i.path.decode() if isinstance(i.path, bytes) else i.path).name.lower()))


def groups(svc, artist: str, album: str) -> list[dict]:
    if artist:
        return svc.groups_named(artist, album)[:CD_GROUPS]
    name = idf.EDITION.sub("", album).strip() or album
    found = svc.kept(("named-only", idf.plain(name)), lambda: svc.api.search("release-group", {"releasegroup": name}, limit=10))
    return [g for g in found if idf.plain(g.get("title")) in (idf.plain(name), idf.plain(idf.main_title(name)))][:CD_GROUPS]


def fits(tracks: list[dict], songs: list) -> bool:
    if len(tracks) != len(songs):
        return False
    known = [(t["length"], s.length) for t, s in zip(tracks, songs, strict=True) if t["length"]]
    return len(known) >= CD_KNOWN * len(songs) and all(abs(a - b) <= CD_GAP for a, b in known)


def match_folder(svc, songs: list) -> tuple[dict, dict] | None:
    """(group, release) whose track list fits the folder, or None."""
    album = most([s.album for s in songs if real("album", s.album)])
    if not album:
        return None
    artist = most([s.albumartist for s in songs if real("artist", s.albumartist)]) \
        or most([s.artist for s in songs if real("artist", s.artist)])
    tried = set()
    # the artist's albums of that name first; then by name alone (the artist may be a folder name like
    # "Dad", or credited differently): the track count and lengths decide either way
    for g in groups(svc, artist, album) + (groups(svc, "", album) if artist else []):
        if g["id"] in tried:
            continue
        tried.add(g["id"])
        rels = sorted(svc.group_releases(g["id"]), key=lambda r: idf.release_order(r, g.get("title") or ""))
        for r in rels[:CD_RELEASES]:
            if fits(svc.tracks(r["id"]), songs):
                return g, r
    return None


def main() -> int:
    run_cfg, ids_json, out_json = sys.argv[1:4]
    config.read()
    config.set_file(run_cfg)
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())
    ids = json.loads(Path(ids_json).read_text(encoding="utf-8"))
    folders = defaultdict(list)
    for i in ids:
        item = lib.get_item(int(i))
        if item:
            folders[Path(item.path.decode() if isinstance(item.path, bytes) else item.path).parent].append(item)
    svc, pins = idf.Services(), {}
    for folder, items in sorted(folders.items()):
        if len(items) < CD_MIN:
            continue
        songs = ordered(items)
        try:
            found = match_folder(svc, songs)
        except idf.NoAnswer as e:
            print(f"  cd: {folder.name}: couldn't reach MusicBrainz ({e}), its songs are matched one by one", flush=True)
            continue
        if not found:
            print(f"  cd: {folder.name}: no album with these {len(songs)} tracks, its songs are matched one by one", flush=True)
            continue
        g, r = found
        for song, track in zip(songs, svc.tracks(r["id"]), strict=True):
            if track["recording"]:
                pins[str(song.id)] = {"recording": track["recording"], "group": g["id"]}
        print(f"  cd: {folder.name}: {g.get('title')} ({r.get('date') or '?'}, {len(songs)} tracks)", flush=True)
    Path(out_json).write_text(json.dumps(pins), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
