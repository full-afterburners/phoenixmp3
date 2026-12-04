# Adds music the user put in the music folder to the library where it is (Scan Music Folder, and the
# first-start screen's "Bring In My Music"). Nothing is moved, renamed or converted: a CD collection in
# Artist/Album/ folders stays exactly as it is. Each song is marked phx_origin "yours" (core.is_yours),
# which keeps every later step from moving it, and gets its folder's matching mode (core.matching_for):
#   off   added as it is; nothing will write to the file
#   fill  the file's real tags are locked (identify.file_locks, the same as Keep imported tags), so
#         matching only fills in what's missing
#   full  nothing locked: matching decides everything
# A file without a real title gets one from its file name in the library (identify.name_guess), and
# one without an album or artist gets them from its folders (tagnames.from_path: Artist/Album/...).
# The ids of the songs to match (fill and full) go to <out ids.json>, for identify.py --library ids:.
#
#   python -m library_management.inplace <run-config.yaml> <files.json> <out ids.json>
import json
import sys
import time
from pathlib import Path

from beets import config
from beets.library import Item, Library

import core
from song_matching import identify as idf
from song_matching.tagnames import from_path, real


def add(lib, path: str, s: dict) -> tuple[int, str]:
    """Adds one file; returns (library id, its matching mode)."""
    item = Item.from_path(path)
    mode = core.matching_for(path, s)
    before = idf.snapshot(item, idf.KEEPABLE)
    item["phx_origin"] = core.ORIGIN_YOURS
    if mode == "fill":
        locks = idf.file_locks(before, idf.has_cover(path))
        if locks:
            item["phx_locked"] = ",".join(sorted(locks))
    guessed = idf.name_guess(item, Path(path).stem)   # the library's name for now; matching writes it if it finds the song
    had_artist = real("artist", item.artist)
    found = core.root_of(path, s)   # Artist/Album/NN Title, inside whichever music folder it's in:
    folders = list(Path(found[3]).parts[:-1]) if found else []   # the folders name what the tags don't
    artist, album = from_path(folders)
    if not (artist and album):   # a lone "Misc" or "Loose" folder isn't an album
        artist = album = ""
    if album and not real("album", item.album):
        item.album = album
    if artist and not real("artist", item.artist):
        item.artist, item.artists = artist, [artist]
    if artist and not real("albumartist", item.albumartist) and item.album:
        item.albumartist = artist
    if guessed or (artist and not had_artist):
        # names from the file or folder names aren't the file's own: identify may still name the song by its
        # fingerprint alone (fingerprint_only; a folder's artist doesn't even narrow it); dropped once matched
        item["phx_name_guess"] = idf.FOLDER_GUESS if artist and not had_artist else 1
    item.added = time.time()
    lib.add(item)
    return item.id, mode


def main() -> int:
    run_cfg, files_json, out_json = sys.argv[1:4]
    config.read()
    config.set_file(run_cfg)
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())
    s = core.load_settings()
    files = json.loads(Path(files_json).read_text(encoding="utf-8"))
    to_match, counts = [], {"off": 0, "fill": 0, "full": 0, "failed": 0}
    for path in files:
        try:
            song_id, mode = add(lib, path, s)
        except Exception as e:   # noqa: BLE001 - an unreadable file is reported and skipped, the rest go in
            print(f"  scan: couldn't read {path} ({type(e).__name__}: {e})", flush=True)
            counts["failed"] += 1
            continue
        counts[mode] += 1
        if mode != "off":
            to_match.append(song_id)
        print(f"  scan: added {path} ({mode})", flush=True)
    Path(out_json).write_text(json.dumps(to_match), encoding="utf-8")
    print(f"  scan: {sum(counts[m] for m in core.MATCHING_MODES)} added where they are "
          f"(matching off {counts['off']}, fill gaps {counts['fill']}, full {counts['full']})", flush=True)
    return 1 if counts["failed"] and counts["failed"] == len(files) else 0


if __name__ == "__main__":
    sys.exit(main())
