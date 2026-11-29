# Pins each matched song to one release of its album. Runs after fillalbums.py (which picks the album).
#
#   python pinrelease.py <run-config.yaml> [--limit <songs>] [--pretend]
#
# beets imports downloads one song at a time ("singletons"): that matches a recording but no release of
# an album. So songs had no track numbers (albums played in A-Z order on players), each song's year came
# from its own recording (songs of one album disagreed), and two albums with the same name ("Weezer", the
# Green and the Red Album) looked like one. The song's own recording often doesn't help either: many
# famous songs are matched to one of MusicBrainz's duplicate recordings that only one compilation lists.
# So this works per album, from the album's side:
#  - MusicBrainz release groups named like the album (edition labels ignored) by the album artist,
#    albums before singles/EPs of the same name, compilations and live albums last, earliest first; for each, its best release (titled exactly like the album first, so "(Deluxe
#    Version)" picks the deluxe track list, then official, earliest), and that release's track list
#  - a song is on it when the track is its recording, or has its title (without brackets and "feat.",
#    with the same version words) and a length within LENGTH_GAP seconds: then it takes that track's
#    recording, number, count and disc, the release ids, and the album's year (its first release)
#  - songs not found are tried on the next release of the group, then the next same-named group
#  - albums of one artist with one name but different release groups get MusicBrainz's label in the
#    name: "Weezer (Green Album)", "Weezer (Red Album)"
#  - a song pinned to a single moves to the artist's EP or studio album with that song on it (same
#    recording, or same title and length as above), released no later than a year after the single:
#    albums before EPs, earliest first. YouTube files many songs under their single, and fillalbums only
#    looks for albums that list the song's own recording, which misses EPs and the many songs whose single
#    and EP are separate recordings on MusicBrainz. Remixes and other versions keep their single. The song
#    takes the album's name (as the library's other songs of it spell it), track, year and cover. Each
#    song is checked once (flag home_checked), at most SINGLES_PER_RUN a run.
# Each song is done once (flag release_checked); a failed lookup leaves the album for next run. At most
# PER_RUN songs a run, so a big library catches up over a few downloads (--limit changes that:
# "Check Unmatched Songs" in Preferences pins every song it re-matched in one go).
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

from beets import config
from beets.library import Library
from beetsplug._utils.musicbrainz import MusicBrainzAPI

import writeplaylists
from fillalbums import EDITION, VERSION, adopt_album_art, album_key, by_artist, main_title, norm, year_of

sys.path.insert(0, str(Path(__file__).resolve().parent / "beetsplugins"))
from versionguard import versions   # noqa: E402 - beetsplugins isn't a package

FLAG = "release_checked"
PER_RUN = 120         # songs a run (about 3 s each at MusicBrainz's rate limit)
LENGTH_GAP = 15          # seconds between a song and the album's track of the same title
GROUPS_TRIED = 4         # same-named release groups looked at per album
RELEASES_TRIED = 2       # releases looked at per release group
HOME_FLAG = "home_checked"   # a song on a single was looked for on the artist's EPs and albums
SINGLES_PER_RUN = 60     # such songs a run (a few lookups each)
SINGLE_TRACKS = 4        # releases with more tracks than this aren't singles: their songs aren't looked up
HOMES_TRIED = 4          # official EPs/albums whose track lists are checked per song
HOMES_LOOKED = 12        # EPs/albums looked at per song (unofficial ones are skipped without a track list)
GOOD_STATUS = {"official": 0, "": 1, "promotion": 2, "pseudo-release": 3, "bootleg": 4}
FEAT = re.compile(r"\s+(?:feat|ft|featuring)\.?\s.*$", re.I)


def credited(x) -> list[str]:
    return [n for c in x.get("artist_credit") or [] for n in (c.get("name"), (c.get("artist") or {}).get("name")) if n]


def song_key(title: str) -> tuple:
    return norm(FEAT.sub("", title or "")), tuple(sorted(versions(title)))


class Albums:
    """MusicBrainz lookups, each made once a run."""

    def __init__(self, api):
        self.api, self.groups, self.releases, self.tracks = api, {}, {}, {}
        self.group_info, self.artist_groups = {}, {}

    def group(self, gid: str) -> dict:
        if gid not in self.group_info:
            self.group_info[gid] = self.api._lookup("release-group", gid)
        return self.group_info[gid]

    def homes(self, artist_id: str) -> list[dict]:
        """The artist's own studio albums and EPs (no compilations, live albums, soundtracks…)."""
        if artist_id not in self.artist_groups:
            found = self.api.browse_release_groups(artist=artist_id, type="album|ep", limit=100)
            self.artist_groups[artist_id] = [g for g in found if (g.get("primary_type") or "").lower() in ("album", "ep")
                                             and not g.get("secondary_types")]
        return self.artist_groups[artist_id]

    def groups_named(self, artist: str, album: str) -> list[dict]:
        key = (artist.lower(), album.lower())
        if key not in self.groups:
            found = self.api.search("release-group", {"releasegroup": EDITION.sub("", main_title(album)).strip() or album, "artist": artist}, limit=25)
            want = {norm(album), norm(main_title(album))} - {""}
            ok = [g for g in found if want & {norm(g.get("title")), norm(main_title(g.get("title")))}
                  and by_artist(credited(g), artist)]
            # an album before a single or EP of the same name ("Back In Black"), compilations and live albums last
            kind = lambda g: ({"album": 0, "ep": 1, "single": 2}.get((g.get("primary_type") or "").lower(), 3)
                              + 4 * bool(set(map(str.lower, g.get("secondary_types") or [])) & {"compilation", "live"}))
            self.groups[key] = sorted(ok, key=lambda g: (kind(g), g.get("first_release_date") or "9999"))[:GROUPS_TRIED]
        return self.groups[key]

    def best_releases(self, group: dict, album: str) -> list[dict]:
        gid = group["id"]
        if gid not in self.releases:
            rels = self.api._lookup("release-group", gid, includes=["releases"]).get("releases") or []
            self.releases[gid] = sorted(rels, key=lambda r: (r.get("title") != album and norm(r.get("title")) != norm(album),
                                                            GOOD_STATUS.get((r.get("status") or "").lower(), 5),
                                                            r.get("date") or "9999"))[:RELEASES_TRIED]
        return self.releases[gid]

    def track_list(self, release_id: str) -> list[dict]:
        """[{recording, title, length, position, count, disc}] of one release."""
        if release_id not in self.tracks:
            rel = self.api.get_release(release_id, includes=["recordings"])
            out = []
            for medium in rel.get("media") or []:
                for t in medium.get("tracks") or medium.get("track") or []:
                    rec = t.get("recording") or {}
                    out.append({"recording": rec.get("id"), "title": t.get("title") or rec.get("title") or "",
                                "length": (t.get("length") or rec.get("length") or 0) / 1000,
                                "position": int(t.get("position") or 0), "count": int(medium.get("track_count") or 0),
                                "disc": int(medium.get("position") or 1)})
            self.tracks[release_id] = out
        return self.tracks[release_id]


def find_on(tracks: list[dict], item) -> dict | None:
    hit = next((t for t in tracks if t["recording"] and t["recording"] == item.mb_trackid), None)
    if hit:
        return hit
    want = song_key(item.title)
    # "Jesus of Suburbia" is "Jesus of Suburbia: I. Jesus of Suburbia / II. City of the Damned / …" on the album
    close = [t for t in tracks if want in (song_key(t["title"]), song_key(main_title(t["title"]))) and (not t["length"] or not item.length
                                                                     or abs(t["length"] - item.length) <= LENGTH_GAP)]
    return min(close, key=lambda t: abs((t["length"] or item.length) - item.length)) if close else None


def pin_album(albums: Albums, songs: list) -> dict:
    """{item id: (group, release, track)} for the songs of one album found on MusicBrainz."""
    first = songs[0]
    artist, album = first.albumartist or first.artist, first.album
    out, left = {}, list(songs)
    for group in albums.groups_named(artist, album):
        for rel in albums.best_releases(group, album):
            if not left:
                return out
            tracks = albums.track_list(rel["id"])
            for it in list(left):
                t = find_on(tracks, it)
                if t:
                    out[it.id] = (group, rel, t)
                    left.remove(it)
    return out


def find_home(albums: Albums, it, single: dict):
    """(group, release, track) of the artist's EP or studio album that has this single's song, or None."""
    year = year_of(single.get("first_release_date"))
    near = [g for g in albums.homes(it.mb_artistid) if g["id"] != single["id"]
            and (not year or year - 2 <= year_of(g.get("first_release_date")) <= year + 1)]   # singles also come after their album
    near.sort(key=lambda g: ((g.get("primary_type") or "").lower() != "album", g.get("first_release_date") or "9999"))
    tried = 0
    for g in near[:HOMES_LOOKED]:
        rel = next(iter(albums.best_releases(g, g["title"])), None)
        if not rel or (rel.get("status") or "").lower() != "official":   # demo bootlegs and promos the artist listing calls albums
            continue
        t = find_on(albums.track_list(rel["id"]), it)
        if t:
            return g, rel, t
        tried += 1
        if tried >= HOMES_TRIED:
            break
    return None


def pin_fields(it, group: dict, rel: dict, t: dict) -> dict:
    """The tags that pin a song to track t of a release."""
    year = year_of(group.get("first_release_date")) or year_of(rel.get("date")) or it.year
    new = {"mb_albumid": rel["id"], "mb_releasegroupid": group["id"], "track": t["position"], "tracktotal": t["count"],
           "disc": t["disc"], "releasegroupdisambig": group.get("disambiguation") or "", "year": year, "month": 0, "day": 0}
    if t["recording"] and t["recording"] != it.mb_trackid:
        new["mb_trackid"] = t["recording"]   # the album's own copy of the recording (same title, version, length)
    return new


def save(it, new: dict, flag: str, name: str, moves: dict) -> bool:
    """Write the changed tags, flag the song, move the file to the folder layout. False if the file couldn't be written."""
    changed = {k: v for k, v in new.items() if it.get(k) != v}
    for k, v in changed.items():
        it[k] = v
    if changed and not it.try_write():
        print(f"  release: couldn't write tags, will try again next time - {name}", flush=True)
        return False
    it[flag] = 1
    old = os.fsdecode(it.path)
    try:
        it.move()
    except Exception as e:   # noqa: BLE001
        print(f"  release: couldn't move file ({e}) - {name}", flush=True)
    if os.fsdecode(it.path) != old:
        moves[old] = os.fsdecode(it.path)
    it.store()
    return True


def move_off_singles(lib, albums: Albums, pretend: bool, moves: dict) -> bool:
    """Songs pinned to a single go to the artist's EP or album that has them. True if every lookup failed."""
    todo = [i for i in lib.items() if i.get(FLAG) and not i.get(HOME_FLAG) and i.mb_releasegroupid and i.mb_artistid
            and 0 < (i.tracktotal or 0) <= SINGLE_TRACKS][:SINGLES_PER_RUN]
    names = {}   # release group id -> album name the library already uses for it
    for i in lib.items():
        if i.mb_releasegroupid and i.album:
            names.setdefault(i.mb_releasegroupid, i.album)
    failed = 0
    for it in todo:
        name = f"{it.artist} - {it.title}"
        try:
            single = albums.group(it.mb_releasegroupid)
            is_single = (single.get("primary_type") or "").lower() == "single"
            found = find_home(albums, it, single) if is_single and not VERSION.search(it.title or "") else None
        except Exception as e:   # noqa: BLE001 - not flagged: tried again next run
            print(f"  release: lookup failed ({e}) - {name}", flush=True)
            failed += 1
            continue
        if not found:
            if not pretend:
                it[HOME_FLAG] = 1
                it.store()
            continue
        group, rel, t = found
        album = names.get(group["id"]) or group["title"]
        print(f'  release: {name}: album "{it.album}" -> "{album}", track {t["position"]} of {t["count"]}'
              + (" (pretend)" if pretend else ""), flush=True)
        if pretend:
            continue
        if save(it, {**pin_fields(it, group, rel, t), "album": album}, HOME_FLAG, name, moves):
            names.setdefault(group["id"], album)
            if adopt_album_art(lib, it, group=group["id"]):
                print(f"  release: {name}: took the album's cover", flush=True)
    return bool(todo) and failed == len(todo)


def main() -> int:
    pretend = "--pretend" in sys.argv
    limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else PER_RUN
    config.read()
    if len(sys.argv) > 1 and not sys.argv[1].startswith("--"):
        config.set_file(sys.argv[1])
    out_root = Path(config["directory"].as_filename())
    lib = Library(config["library"].as_filename(), str(out_root))
    todo = [i for i in lib.items() if i.mb_trackid and i.album and not i.get(FLAG)]
    groups = defaultdict(list)
    for it in todo:
        groups[album_key(it.albumartist or it.artist, it.album)].append(it)
    albums, moves, failed, done = Albums(MusicBrainzAPI()), {}, 0, 0
    for songs in groups.values():
        if done >= limit:
            break
        done += len(songs)
        try:
            found = pin_album(albums, songs)
        except Exception as e:   # noqa: BLE001 - not flagged: the album is tried again next run
            print(f"  release: lookup failed ({e}) - {songs[0].albumartist or songs[0].artist} - {songs[0].album}", flush=True)
            failed += 1
            continue
        for it in songs:
            name = f"{it.artist} - {it.title}"
            if it.id not in found:
                print(f'  release: {name}: not on any release of "{it.album}" on MusicBrainz, left as it is', flush=True)
                if not pretend:
                    it[FLAG] = 1
                    it.store()
                continue
            group, rel, t = found[it.id]
            new = pin_fields(it, group, rel, t)
            notes = [f"track {t['position']} of {t['count']}"] + ([f"year {it.year} -> {new['year']}"] if new["year"] != it.year else []) \
                + (["the album's recording"] if "mb_trackid" in new else [])
            print(f"  release: {name}: {', '.join(notes)}" + (" (pretend)" if pretend else ""), flush=True)
            if not pretend:
                save(it, new, FLAG, name, moves)
    singles_failed = move_off_singles(lib, albums, pretend, moves)
    moves.update(disambiguate(list(lib.items()), pretend))
    if moves:
        writeplaylists.relink(moves, out_root)
    return 1 if (failed and failed == len(groups)) or singles_failed else 0


def disambiguate(items, pretend: bool) -> dict:
    """One artist, two albums with one name (different release groups): add MusicBrainz's label.
    Returns {old path: new path} of renamed files."""
    by_name = defaultdict(list)
    for it in items:
        if it.album and it.mb_releasegroupid:
            by_name[album_key(it.albumartist or it.artist, it.album)].append(it)
    moves = {}
    for songs in by_name.values():
        if len({it.mb_releasegroupid for it in songs}) < 2:
            continue
        for it in songs:
            label = it.get("releasegroupdisambig") or ""
            if not label or label.lower() in it.album.lower():
                continue
            new = f"{it.album} ({label})"
            print(f'  release: {it.artist} - {it.title}: album "{it.album}" -> "{new}" (another album has the same name)', flush=True)
            if pretend:
                continue
            it.album = new
            if not it.try_write():
                print(f"  release: couldn't write tags, will try again next time - {it.artist} - {it.title}", flush=True)
                continue
            old = os.fsdecode(it.path)
            try:
                it.move()
            except Exception as e:   # noqa: BLE001
                print(f"  release: couldn't move file ({e}) - {it.artist} - {it.title}", flush=True)
            if os.fsdecode(it.path) != old:
                moves[old] = os.fsdecode(it.path)
            it.store()
    return moves


if __name__ == "__main__":
    sys.exit(main())
