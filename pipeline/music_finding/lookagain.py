# "Look again" for songs a download found no safe YouTube Music match for (missedsongs.py keeps
# them): more search results than the automatic search reads, the closest uploads checked in full,
# and why each one was refused (another version, another artist, 14 s longer). The user then picks
# one or skips the song in the window; nothing is chosen here.
#
#   python -m music_finding.lookagain <songs.json>
#
# songs.json: [{"key", "title", "artist", "artists", "duration", "age", "id"}]; "age": the song's
# uploads need a YouTube sign-in (age-restricted), so only someone else's upload can be offered,
# "id" is that blocked video. Prints one line per song, in order:
#   cands <key> <JSON list from findcopy.candidates()>
#   error <key> <reason>        blocked, offline, yt-dlp broken: the window offers to try again
import json
import sys
import time
from pathlib import Path

from . import findcopy   # also puts the bundled yt-dlp on the path
import yt_dlp

PAUSE = 1.5   # seconds between songs, like findcopy.py


def main() -> None:
    songs = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    search = findcopy.searcher(findcopy.LOOK_RESULTS)
    full = yt_dlp.YoutubeDL({**findcopy.OPTS, "simulate": True, "format": "bestaudio"})
    for n, song in enumerate(songs):
        if n:
            time.sleep(PAUSE)
        try:
            found = findcopy.candidates(search, full, song, age=bool(song.get("age")))
        except Exception as e:   # one song's failed search mustn't stop the others
            print(f"error {song['key']} {' '.join(str(e).split())[:200] or type(e).__name__}", flush=True)
            continue
        print(f"cands {song['key']} {json.dumps(found, ensure_ascii=False)}", flush=True)


if __name__ == "__main__":
    main()
