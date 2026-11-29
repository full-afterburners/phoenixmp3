# Matches songs on MusicBrainz again, with beets' own matching. Two uses:
#
#   python rematch.py <run-config.yaml> --since <unix time>     after a download's beets import
#   python rematch.py <run-config.yaml> [--all] [--redo-edited] [--pretend]
#                                                                Preferences > "Check Unmatched Songs"
#
# beets imports a song "as is" (YouTube's or the file's tags) when it finds no confident match, and
# it does the same when MusicBrainz or AcoustID simply didn't answer (busy, rate limited, offline):
# it logs the error and carries on. On 2026-11-28, 101 songs had stayed unmatched that way since
# their download. So after every import the songs it left unmatched are looked up once more here,
# and when a service doesn't answer this waits and asks again (WAITS) instead of giving up on the
# song. A song that gets an answer but no sure match is a real "no match" and stays as it is.
#
# Without --since it checks every unmatched song (the Preferences button). --all checks every song:
# a song that already has a match is judged by its audio fingerprint (AcoustID), not its tags, since
# a wrong match also wrote wrong tags that would steer a new search. AcoustID lists every recording
# submitted for the audio, a few mislabelled, so its titled recordings of the right length
# (LENGTH_GAP) vote: the song changes only when none of them is its recording, and a clear winner
# (MIN_VOTES, twice the runner-up) is another song (artist + title + version words); its recording
# with the usual title and the closest length is applied. Anything less clear is left alone, so a library that is right stays as
# it is. Songs whose file tags were changed in another program are skipped unless --redo-edited is
# given (that's how hand edits are recognised: the file no longer says what the library says).
#
# For an unmatched song only a strong match (beets' strong_rec_thresh) is applied. Either way it goes
# to the same library entry, like the import would have (beets' "import -L" isn't used: it adds new
# library entries beside the old ones). The song's run-once flags are then cleared so fixartists, fillalbums and pinrelease, run
# next, give it its album, year and track number again; a genre this pipeline chose is cleared when
# the artist changed, so fillgenres picks it again. Files renamed by the new tags are followed in
# the playlist files. Exits 1 when the services couldn't be reached, so the run shows a problem.
import logging
import os
import sys
import time
from collections import Counter
from pathlib import Path

import acoustid
import requests
from beets import config, plugins
from beets.library import Library
from mediafile import MediaFile

import writeplaylists
from dedupe import main_artist, title_key

WAITS = (10, 30, 90)          # seconds to wait before asking a service that didn't answer again
GIVE_UP_AFTER = 2             # songs in a row no service answered for: it's down, stop for now
LENGTH_GAP = 10               # seconds: a fingerprint recording this much longer or shorter isn't this file
MIN_VOTES = 3                 # fingerprint recordings that must name the other song, and twice the runner-up
CANDIDATES = 5                # of those, how many are looked up on MusicBrainz (closest length first)
RERUN_FLAGS = ("credits_checked", "mbfill_checked", "single_checked", "studio_checked", "release_checked")
EDIT_FIELDS = ("title", "artist", "album", "albumartist")
OLD_RECORDING_FIELDS = ("trackdisambig", "isrc", "mb_releasetrackid", "mb_workid", "work", "work_disambig")
OLD_RELEASE_FIELDS = ("album", "mb_albumid", "mb_releasegroupid", "mb_albumartistid", "releasegroupdisambig",
                      "track", "tracktotal", "disc", "disctotal", "year", "month", "day")
NUMBER_FIELDS = {"track", "tracktotal", "disc", "disctotal", "year", "month", "day"}


class NoAnswer(Exception):
    """MusicBrainz or AcoustID didn't answer (as opposed to answering "no match")."""


_acoustid_lookup = acoustid.lookup
_last_answer: list[dict] = [{}]   # AcoustID's answer for the song being checked


def _lookup_or_raise(*args, **kwargs):
    # beets' chroma plugin swallows AcoustID errors, which looks exactly like "no fingerprint match".
    # The answer (recordings with titles, artists and lengths) is kept for judging matched songs.
    _last_answer[0] = {}
    try:
        res = _acoustid_lookup(*args, **kwargs)
    except acoustid.WebServiceError as e:
        raise NoAnswer(f"AcoustID: {e}") from e
    if res.get("status") != "ok":   # rate limited or refused: an answer, but not about the song
        raise NoAnswer(f"AcoustID: {(res.get('error') or {}).get('message') or res.get('status')}")
    _last_answer[0] = res
    return res


def fingerprint_recordings() -> list[dict]:
    """Recordings of AcoustID's best result, when it's a sure one: [{"id", "title", "artist", "length"}]."""
    res = _last_answer[0] or {}
    results = res.get("results") or []
    if res.get("status") != "ok" or not results or results[0].get("score", 0) < 0.5:
        return []
    out = []
    for r in results[0].get("recordings") or []:
        artist = "".join(a.get("name", "") + a.get("joinphrase", "") for a in r.get("artists") or [])
        out.append({"id": r.get("id"), "title": r.get("title") or "", "artist": artist, "length": r.get("duration")})
    return out


def edited_elsewhere(item) -> bool:
    """True when the file's tags no longer say what the library says: changed in another program."""
    try:
        f = MediaFile(os.fsdecode(item.path))
    except Exception:   # noqa: BLE001 - unreadable file: treat as edited, never overwrite it
        return True
    return any((getattr(f, k) or "").strip() != (item.get(k) or "").strip() for k in EDIT_FIELDS)


def same_song(artist_a: str, title_a: str, artist_b: str, title_b: str) -> bool:
    return main_artist(artist_a) == main_artist(artist_b) and title_key(title_a) == title_key(title_b)


class Matcher:
    def __init__(self) -> None:
        plugins.load_plugins()
        plugins.send("pluginload")
        config["raise_on_error"] = True   # a MusicBrainz error must raise, not read as "no match"
        acoustid.lookup = _lookup_or_raise
        from beets import metadata_plugins
        from beets.autotag import match   # after the plugins: versionguard wraps beets' track distance
        from beets.autotag.source import Source
        from beetsplug import chroma
        self.match, self.Source, self.chroma, self.sources = match, Source, chroma, metadata_plugins
        self.log = logging.getLogger("rematch")

    def ask(self, item, step):
        """step(item), asked again after WAITS when a service doesn't answer."""
        for wait in (*WAITS, None):
            try:
                try:
                    return step(item)
                except requests.exceptions.RequestException as e:   # unreachable, 5xx, timeouts (beets' errors too)
                    raise NoAnswer(f"MusicBrainz: {e}") from e
            except NoAnswer as e:
                if wait is None:
                    raise
                print(f"  rematch: no answer ({e}), asking again in {wait} s", flush=True)
                time.sleep(wait)
        raise AssertionError("unreachable")

    def _search(self, item):
        """beets' proposal for an unmatched song: fingerprint, then a MusicBrainz search, as the import does."""
        _last_answer[0] = {}   # a file fpcalc can't read never reaches the lookup: don't judge it by the last song
        self.chroma.acoustid_match(self.log, item.path)
        src = self.Source(type="track", artist=item.artist, name=item.title, data=None,
                          items=[item], id="", id_consensus=False)
        return self.match.tag_item(src)

    def _fingerprint_choice(self, item):
        """For a matched song: the recording its fingerprint clearly says it is, when that's another song."""
        _last_answer[0] = {}   # a file fpcalc can't read never reaches the lookup: don't judge it by the last song
        self.chroma.acoustid_match(self.log, item.path)
        recs = fingerprint_recordings()
        if any(r["id"] == item.mb_trackid for r in recs):
            return None   # the fingerprint knows the song's recording
        # AcoustID lists every recording ever submitted for this audio, some mislabelled ("Stand by Me"
        # beside 15 "Hash Pipe"s), so it's a vote: titled recordings of a fitting length (or unknown)
        recs = [r for r in recs if r["title"] and not (r["length"] and abs(float(r["length"]) - float(item.length or 0)) > LENGTH_GAP)]
        votes = Counter((main_artist(r["artist"]), title_key(r["title"])) for r in recs)
        if not votes:
            return None
        (song, n), *rest = votes.most_common()
        if n < MIN_VOTES or (rest and n < 2 * rest[0][1]):
            return None   # too few, or no clear winner: not sure enough
        if song == (main_artist(item.artist), title_key(item.title)):
            return None   # the fingerprint agrees: another copy of the same recording
        fits = [r for r in recs if (main_artist(r["artist"]), title_key(r["title"])) == song]
        usual = Counter(r["title"] for r in fits).most_common(1)[0][0]   # "Hash Pipe", not "(iTunes Originals version)"
        fits.sort(key=lambda r: (r["title"] != usual,
                                 abs(float(r["length"]) - float(item.length or 0)) if r["length"] else LENGTH_GAP))
        by_id = {i.track_id: i for i in self.sources.tracks_for_ids([r["id"] for r in fits[:CANDIDATES]]) if i}
        info = next((by_id[r["id"]] for r in fits if r["id"] in by_id), None)
        if info is None:
            return None
        return self.match.TrackMatch(self.match.track_distance(item, info, incl_artist=True), info, item)

    def better_match(self, item):
        """The TrackMatch to apply to this song, or None to leave it."""
        if item.mb_trackid:
            return self.ask(item, self._fingerprint_choice)
        found = self.ask(item, self._search)
        best = found.candidates[0] if found.candidates else None
        return best if best and found.recommendation == self.match.Recommendation.strong else None


def pick(lib, every: bool, since: float | None):
    items = list(lib.items())
    if since is not None:
        return [i for i in items if not i.mb_trackid and float(i.added or 0) >= since]
    return items if every else [i for i in items if not i.mb_trackid]


def apply(item, best, pretend: bool, moves: dict) -> bool:
    """Apply the match to the same library entry. False when the file couldn't be written."""
    name = f"{item.artist} - {item.title}"
    info = best.info
    said = f"  rematch: {name} -> {info.artist} - {info.title}"
    if pretend:
        print(said + " (pretend)", flush=True)
        return True
    old_path, old_artist, was_matched = os.fsdecode(item.path), main_artist(item.artist), bool(item.mb_trackid)
    for field in OLD_RECORDING_FIELDS:   # the old recording's, which the new match may not overwrite
        item[field] = ""
    if was_matched:   # another song now: the old one's album, track and year don't belong to it
        for field in OLD_RELEASE_FIELDS:
            item[field] = 0 if field in NUMBER_FIELDS else ""
    best.apply_metadata(from_scratch=False)
    if was_matched:
        item.albumartist = item.artist
    for flag in RERUN_FLAGS:
        if flag in item:
            del item[flag]
    if main_artist(item.artist) != old_artist and item.genres and item.genres[0] == item.get("genre_filed"):
        item.genres = []   # the pipeline's own pick for the old artist: fillgenres picks again
    if not item.try_write():
        print(f"  rematch: couldn't write tags - {name}", flush=True)
        return False
    try:
        item.move()
    except Exception as e:   # noqa: BLE001 - the tags are right; the old file name stays
        print(f"  rematch: couldn't move file ({e}) - {name}", flush=True)
    item.store()
    if os.fsdecode(item.path) != old_path:
        moves[old_path] = os.fsdecode(item.path)
    print(said, flush=True)   # only once it's written: the window counts these lines as changed songs
    return True


def main() -> int:
    args = sys.argv[1:]
    pretend, every, redo_edited = "--pretend" in args, "--all" in args, "--redo-edited" in args
    since = float(args[args.index("--since") + 1]) if "--since" in args else None
    config.read()
    if args and not args[0].startswith("--"):
        config.set_file(args[0])
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())
    todo = pick(lib, every, since)
    if not todo:
        if since is None:
            print("  rematch: nothing to check", flush=True)
        return 0
    which = "song" if every else "unmatched song"
    print(f"  rematch: checking {len(todo)} {which}{'' if len(todo) == 1 else 's'}", flush=True)
    matcher = Matcher()
    moves, changed, kept_edited, unanswered, in_a_row, checked, not_written = {}, 0, 0, 0, 0, 0, 0
    for n, item in enumerate(todo):
        name = f"{item.artist} - {item.title}"
        if not redo_edited and edited_elsewhere(item):
            kept_edited += 1
            print(f"  checked: {name} (left: changed in another program)", flush=True)
            continue
        try:
            best = matcher.better_match(item)
        except NoAnswer as e:
            unanswered += 1
            in_a_row += 1
            print(f"  rematch: couldn't check, {str(e).split(':', 1)[0]} didn't answer - {name}", flush=True)
            if in_a_row >= GIVE_UP_AFTER:
                left = len(todo) - n - 1
                unanswered += left
                print(f"  rematch: couldn't reach MusicBrainz/AcoustID, stopped; {left} more song"
                      f"{'' if left == 1 else 's'} not checked (Preferences > Songs without a match tries again)", flush=True)
                break
            continue
        in_a_row = 0
        checked += 1
        if best:
            if apply(item, best, pretend, moves):
                changed += 1
            else:
                not_written += 1
        print(f"  checked: {name}", flush=True)
    if moves:
        writeplaylists.relink(moves, Path(config["directory"].as_filename()))
    verb = "would change" if pretend else "changed" if every else "matched"
    parts = [f"{changed} of {checked} song{'' if checked == 1 else 's'} {verb}"]
    if kept_edited:
        parts.append(f"{kept_edited} you changed in another program left as they are")
    if unanswered:
        parts.append(f"{unanswered} couldn't be checked")
    if not_written:
        parts.append(f"{not_written} couldn't be written (file open in another program?)")
    print("  rematch: done: " + ", ".join(parts), flush=True)
    return 1 if unanswered or not_written else 0


if __name__ == "__main__":
    sys.exit(main())
