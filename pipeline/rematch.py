# Gives songs that beets couldn't match on MusicBrainz another try. Runs after the beets import.
#
#   python rematch.py <run-config.yaml> [--pretend]
#
# A song is imported "as is" (YouTube's or the file's tags) when beets finds no confident match. Often
# that is because MusicBrainz or AcoustID didn't answer at the time (busy, rate limited, offline), not
# because the song is unknown: on 2026-11-28, songs like Miles Davis' "All Blues" that had stayed
# unmatched since their download matched perfectly on a second look. So each unmatched song is tried
# again, at most once every RETRY_DAYS days and PER_RUN songs a run, with beets' own matching (AcoustID
# fingerprint + MusicBrainz, our versionguard and ftintitle loaded as in an import). Only a strong match
# (beets' match.strong_rec_thresh) is applied, to the same library entry, the way the import would have;
# anything less leaves the song as it is. (beets' "import -L" re-import isn't used: it adds new library
# entries beside the old ones.) fillalbums.py and pinrelease.py, run next, then give newly matched songs
# their album, year and track number. Files renamed by the new title are followed in the playlist files.
import logging
import os
import sys
import time
from pathlib import Path

from beets import config, plugins
from beets.library import Library

import writeplaylists

TRIED = "rematch_at"   # flexible attribute: when the song was last tried (unix time), library only
RETRY_DAYS = 7
PER_RUN = 100


def main() -> int:
    pretend = "--pretend" in sys.argv
    config.read()
    if len(sys.argv) > 1 and not sys.argv[1].startswith("--"):
        config.set_file(sys.argv[1])
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())
    now = time.time()
    due = [i for i in lib.items() if not i.mb_trackid and float(i.get(TRIED) or 0) < now - RETRY_DAYS * 86400]
    due = sorted(due, key=lambda i: (float(i.get(TRIED) or 0), i.id))[:PER_RUN]   # never tried first
    if not due:
        return 0
    plugins.load_plugins()
    plugins.send("pluginload")
    from beets.autotag import match            # after the plugins: versionguard wraps beets' track distance
    from beets.autotag.source import Source
    from beetsplug import chroma
    log = logging.getLogger("rematch")
    print(f"  rematch: looking up {len(due)} unmatched song{'' if len(due) == 1 else 's'} again", flush=True)
    moves, matched, failed = {}, 0, 0
    for item in due:
        name = f"{item.artist} - {item.title}"
        try:
            chroma.acoustid_match(log, item.path)   # what the import's fingerprint stage does
            src = Source(type="track", artist=item.artist, name=item.title, data=None, items=[item], id="", id_consensus=False)
            found = match.tag_item(src)
        except Exception as e:   # noqa: BLE001 - not marked as tried: next run tries again
            print(f"  rematch: lookup failed ({e}) - {name}", flush=True)
            failed += 1
            continue
        best = found.candidates[0] if found.candidates else None
        if best and found.recommendation == match.Recommendation.strong:
            info = best.info
            print(f"  rematch: {name} -> {info.artist} - {info.title}" + (" (pretend)" if pretend else ""), flush=True)
            if pretend:
                continue
            old = os.fsdecode(item.path)
            best.apply_metadata(from_scratch=False)
            if not item.try_write():
                print(f"  rematch: couldn't write tags, will try again next time - {name}", flush=True)
                continue
            try:
                item.move()
            except Exception as e:   # noqa: BLE001
                print(f"  rematch: couldn't move file ({e}) - {name}", flush=True)
            if os.fsdecode(item.path) != old:
                moves[old] = os.fsdecode(item.path)
            matched += 1
        if not pretend:
            item[TRIED] = now
            item.store()
    if moves:
        writeplaylists.relink(moves, Path(config["directory"].as_filename()))
    print(f"  rematch: {matched} of {len(due)} matched this time", flush=True)
    return 1 if failed == len(due) else 0


if __name__ == "__main__":
    sys.exit(main())
