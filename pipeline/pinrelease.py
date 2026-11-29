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
from fillalbums import EDITION, album_key, by_artist, main_title, norm, year_of

sys.path.insert(0, str(Path(__file__).resolve().parent / "beetsplugins"))
from versionguard import versions   # noqa: E402 - beetsplugins isn't a package

FLAG = "release_checked"
PER_RUN = 120         # songs a run (about 3 s each at MusicBrainz's rate limit)
LENGTH_GAP = 15          # seconds between a song and the album's track of the same title
GROUPS_TRIED = 4         # same-named release groups looked at per album
RELEASES_TRIED = 2       # releases looked at per release group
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
            year = year_of(group.get("first_release_date")) or year_of(rel.get("date")) or it.year
            new = {"mb_albumid": rel["id"], "mb_releasegroupid": group["id"], "track": t["position"], "tracktotal": t["count"],
                   "disc": t["disc"], "releasegroupdisambig": group.get("disambiguation") or "", "year": year, "month": 0, "day": 0}
            if t["recording"] and t["recording"] != it.mb_trackid:
                new["mb_trackid"] = t["recording"]   # the album's own copy of the recording (same title, version, length)
            notes = [f"track {t['position']} of {t['count']}"] + ([f"year {it.year} -> {year}"] if year != it.year else []) \
                + (["the album's recording"] if "mb_trackid" in new else [])
            print(f"  release: {name}: {', '.join(notes)}" + (" (pretend)" if pretend else ""), flush=True)
            if pretend:
                continue
            changed = {k: v for k, v in new.items() if it.get(k) != v}
            for k, v in changed.items():
                it[k] = v
            if changed and not it.try_write():
                print(f"  release: couldn't write tags, will try again next time - {name}", flush=True)
                continue
            it[FLAG] = 1
            old = os.fsdecode(it.path)
            try:
                it.move()
            except Exception as e:   # noqa: BLE001
                print(f"  release: couldn't move file ({e}) - {name}", flush=True)
            if os.fsdecode(it.path) != old:
                moves[old] = os.fsdecode(it.path)
            it.store()
    moves.update(disambiguate(list(lib.items()), pretend))
    if moves:
        writeplaylists.relink(moves, out_root)
    return 1 if failed and failed == len(groups) else 0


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
