# Album covers: one full-size "master" per cover, kept by the app, and the smaller copy that goes into
# the music files.
#
# The window draws covers from the masters (sharp on any screen), while each file carries a copy at the
# size Preferences > "Cover size in files" picks (300 / 500 / 1000 px; players read embedded art
# themselves and older ones want it small, baseline JPEG). Masters live in the music folder, in the
# hidden folder .phoenixmp3-art/<first 2>/<name>.phxart, named by the first 16 hex digits of their
# picture's sha1: the same cover is stored once, and a changed cover gets a new name (and a new address
# in the window, so its cache never shows an old one). The .phxart extension and a .nomedia file keep
# players and phone galleries from picking them up if someone copies the whole music folder over.
# Songs point at their master with phx_art; phx_art_file = "<name>:<size>" says what's in the file,
# so a file is rewritten only when its cover or the size setting changed.
#
# Where a master comes from, the first that's bigger than the art already in the files:
#   1. a cover locked by hand stays as it is (art picked in Edit, or kept from an imported file);
#   2. the files' own art, when it's at least GOOD_PX (CD rips, purchases);
#   3. the Cover Art Archive, by the album's release, then its release group;
#   4. YouTube: the original thumbnail cover_art/squareart.py saved, else the video's largest thumbnail;
#   5. else the files' own art as it is.
# A cover's songs all share their release group's master (one per album), unless their art is locked.
#
#   python -m cover_art.coverart <run-config.yaml> [--since <unix time>]   after a download: this run's songs
#   python -m cover_art.coverart <run-config.yaml> --all                   Preferences > Find Better Covers
#   python -m cover_art.coverart <run-config.yaml> --files-only            the file size changed: rewrite files
#
# After a download, only songs that need a cover get one: new songs, songs identify.py moved to another
# album, and files without art. Older songs keep theirs until Find Better Covers runs (user decision).
import hashlib
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import core

ART_NAME = ".phoenixmp3-art"      # hidden folder in the main music folder
EXT = ".phxart"                   # a JPEG, under a name no player or gallery looks for
HASH_LEN = 16
HASH_RE = re.compile(r"^[0-9a-f]{16}$")
GOOD_PX = 1200                    # a cover this big needs nothing better
FILE_SIZES = core.FILE_ART_SIZES  # px of the copy in music files (Small / Medium / Large)
YT_ART = core.PIPELINE / "cache" / "yt-art"   # cover_art/squareart.py's untouched YouTube thumbnails, <video id>.jpg
YT_ART_DAYS = 30                  # kept that long for songs that never made it into the library
TIDY_MIN = 10                     # unused masters deleted without question (more needs TIDY_SHARE)
TIDY_SHARE = 0.5                  # never delete more than this share of the masters in one go
COVER_AGENT = "phoenixmp3 (https://github.com/full-afterburners/phoenixmp3)"   # generic, no personal details
COVER_GAP = 1.0                   # seconds between Cover Art Archive downloads
COVER_RETRY = 5                   # seconds to wait when it says "too many requests", once
MASTER_Q = 2                      # ffmpeg JPEG quality (2 best .. 31 worst)
FILE_Q = 3
SAME_AS_FILES = core.ART_SAME_AS_FILES   # art_keep: masters no bigger than the file covers (a tiny app)
NO_LIMIT = 10 ** 6                # "Original size": no cover is ever big enough not to look further
ENOUGH_SHARE = 0.95               # a cover this close to the kept size is done (CAA's "1200" covers are often 1190-1199)
BETTER_BY = 1.1                   # a new cover replaces one only when this much bigger: no file rewrites for a few px
_last_cover = [0.0]
_session = [None]


# --- names and places ------------------------------------------------------------------------------

def is_hash(x) -> bool:
    return isinstance(x, str) and bool(HASH_RE.match(x))


def name_for(jpg: bytes) -> str:
    return hashlib.sha1(jpg).hexdigest()[:HASH_LEN]


def art_dir(root: Path) -> Path:
    return Path(root) / ART_NAME


def master_path(root: Path, h) -> Path:
    if not is_hash(h):
        raise ValueError("not a cover name")
    return art_dir(root) / h[:2] / f"{h}{EXT}"


def read_master(root: Path, h) -> bytes | None:
    try:
        return master_path(root, h).read_bytes()
    except (OSError, ValueError):
        return None


# --- pictures --------------------------------------------------------------------------------------

def jpeg_size(data: bytes) -> tuple[int, int] | None:
    """Width and height of a JPEG, read from its header. None if not a JPEG."""
    if data[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            return None
        marker = data[i + 1]
        seglen = int.from_bytes(data[i + 2:i + 4], "big")
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
        i += 2 + seglen
    return None


def size_of(data: bytes | None) -> tuple[int, int] | None:
    """(width, height) of any picture ffmpeg reads; None if it isn't one."""
    if not data:
        return None
    found = jpeg_size(data)
    if found:
        return found
    p = subprocess.run([str(core.BIN / "ffprobe.exe"), "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height", "-of", "csv=p=0", "pipe:0"],
                       input=data, capture_output=True, creationflags=core.NO_WINDOW, timeout=30, check=False)
    m = re.match(rb"\s*(\d+),(\d+)", p.stdout)
    return (int(m[1]), int(m[2])) if p.returncode == 0 and m else None


def edge(data: bytes | None) -> int:
    """The picture's shorter side in px (what's left after squaring it); 0 if it isn't a picture."""
    found = size_of(data)
    return min(found) if found else 0


def square(data: bytes, size: int, pre: str = "", quality: int = FILE_Q) -> bytes:
    """Any picture ffmpeg reads, cropped to a centred square and shrunk (never enlarged) to size px
    (0: as big as it is), as a baseline JPEG. pre: an ffmpeg filter run first (squareart.letterbox).
    RuntimeError if it isn't a picture."""
    vf = pre + "crop='min(iw,ih)':'min(iw,ih)'" + (f",scale='min({size},iw)':'min({size},ih)'" if size else "")
    p = subprocess.run([str(core.BIN / "ffmpeg.exe"), "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
                        "-vf", vf, "-frames:v", "1", "-c:v", "mjpeg", "-q:v", str(quality), "-f", "image2pipe", "pipe:1"],
                       input=data, capture_output=True, creationflags=core.NO_WINDOW, timeout=60, check=False)
    if p.returncode or not p.stdout:
        raise RuntimeError(p.stderr.decode(errors="replace").strip() or "ffmpeg couldn't read the cover")
    return p.stdout


def _letterbox(data: bytes) -> str:
    from . import squareart   # old YouTube thumbnails are 4:3 with black bars around the 16:9 picture
    return squareart.letterbox(data)


def store(data: bytes, root: Path, keep: int) -> str:
    """Keep a picture as a master (squared, keep px at most, 0 = as it is); returns its name."""
    jpg = square(data, keep, _letterbox(data), MASTER_Q)
    h = name_for(jpg)
    path = master_path(root, h)
    if not path.exists():
        folder = art_dir(root)
        if not folder.exists():
            folder.mkdir(parents=True)
            core._set_hidden(folder, True)
        (folder / ".nomedia").touch(exist_ok=True)   # Android and many players: nothing to scan here
        path.parent.mkdir(exist_ok=True)
        tmp = path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_bytes(jpg)
        os.replace(tmp, path)
    return h


# --- which source -----------------------------------------------------------------------------------

def keep_px(s: dict) -> int:
    """How big masters are kept: 1200, 0 (as big as the source) or, for SAME_AS_FILES, the file cover size."""
    return s["file_art_size"] if s["art_keep"] == SAME_AS_FILES else s["art_keep"]


def enough(keep: int) -> int:
    """A cover this big needs nothing better: about the kept size (ENOUGH_SHARE); for Original, none is (always look)."""
    return int(keep * ENOUGH_SHARE) if keep > 0 else NO_LIMIT


def pick(have_px: int, sources: list, measure=edge, good: int = GOOD_PX) -> tuple[str | None, bytes | None, list[str]]:
    """The first source whose picture is clearly bigger than have_px (BETTER_BY): (label, picture, problems).
    Nothing is asked when have_px is already good. A source that fails is skipped and named in problems."""
    problems: list[str] = []
    if have_px >= good:
        return None, None, problems
    for label, fetch in sources:
        try:
            data = fetch()
        except (OSError, RuntimeError, ValueError) as e:   # offline, refused, not a picture
            problems.append(f"{label} ({e})")
            continue
        if data and measure(data) > have_px * BETTER_BY:
            return label, data, problems
    return None, None, problems


def _web():
    """One requests session for the whole run: the Cover Art Archive redirects every cover to archive.org,
    and a new connection for each was most of Find Better Covers' time."""
    import requests
    if _session[0] is None:
        _session[0] = requests.Session()
        _session[0].headers["User-Agent"] = COVER_AGENT
    return _session[0]


def caa(kind: str, mbid: str, keep: int) -> bytes | None:
    """The front cover of a MusicBrainz release or release group (kind) from the Cover Art Archive: its
    500 or 1200 px copy, whichever covers keep px (keep 0: the original). None when it has none."""
    import requests

    if not mbid:
        return None
    size = "front" if keep == 0 else "front-500" if keep <= 500 else "front-1200"
    url = f"https://coverartarchive.org/{kind}/{mbid}/{size}"
    for wait in (COVER_RETRY, None):   # it answers 429 when asked too fast, and archive.org drops connections now and then
        time.sleep(max(0.0, _last_cover[0] + COVER_GAP - time.time()))
        _last_cover[0] = time.time()
        try:
            r = _web().get(url, timeout=30)
        except requests.ConnectionError:
            if wait is None:
                raise
            time.sleep(wait)
            continue
        if r.status_code != 429 or wait is None:
            break
        time.sleep(wait)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.content


def youtube(video: str | None) -> bytes | None:
    """The video's thumbnail: the untouched one cover_art/squareart.py kept at download, else YouTube's largest."""
    if not video:
        return None
    kept = YT_ART / f"{video}.jpg"
    if kept.is_file():
        return kept.read_bytes()
    for name in ("maxresdefault", "hqdefault"):   # 1280x720; 480x360 (4:3, letterboxed) for older videos
        r = _web().get(f"https://i.ytimg.com/vi/{video}/{name}.jpg", timeout=30)
        if r.status_code == 200 and r.content:
            return r.content
        if r.status_code != 404:
            r.raise_for_status()
    return None


def keep_youtube(video: str, data: bytes) -> None:
    """cover_art/squareart.py: the thumbnail as YouTube gave it, before it's shrunk for the file."""
    YT_ART.mkdir(parents=True, exist_ok=True)
    (YT_ART / f"{video}.jpg").write_bytes(data)
    cutoff = time.time() - YT_ART_DAYS * 86400
    for old in YT_ART.glob("*.jpg"):
        if old.stat().st_mtime < cutoff:
            old.unlink(missing_ok=True)


# --- songs and files ---------------------------------------------------------------------------------

def locks_of(item) -> set[str]:
    return {f.strip() for f in str(item.get("phx_locked") or "").split(",") if f.strip()}


def app_cover(item) -> bool:
    """Whether the cover in this song's file is the app's to rewrite: not when it's locked and the app
    never wrote it (a cover kept from an imported file), but yes for one picked in Edit (written from a master)."""
    return "art" not in locks_of(item) or bool(item.get("phx_art_file"))


def needs_write(item, h: str, size: int) -> bool:
    return item.get("phx_art_file") != f"{h}:{size}"


def file_art(item) -> bytes | None:
    from mediafile import MediaFile
    try:
        return MediaFile(os.fsdecode(item.path)).art
    except Exception:   # noqa: BLE001 - unreadable file: no art to use
        return None


def write_file_art(item, jpg: bytes | None) -> None:
    """The file's embedded cover replaced (None: removed). Raises when the file can't be written."""
    from beets import config
    from mediafile import MediaFile

    from app_backend import appdata
    mf = MediaFile(os.fsdecode(item.path), id3v23=config["id3v23"].get(bool))   # MP3s: ID3v2.3 for older players (iPods)
    if jpg:
        mf.art = jpg
    else:
        del mf.art
    mf.save()
    appdata.cover_cache_file(Path(os.fsdecode(item.path))).unlink(missing_ok=True)   # the window's old thumbnail


def give(item, h: str, root: Path, s: dict, write: bool = True) -> bool:
    """Point the song at master h; with write, also put the copy for files into its file when the app may
    (core.may_write, app_cover) and it isn't there yet. Returns whether the file was written. Raises when
    the file can't be written (the song keeps its old cover)."""
    size = s["file_art_size"]
    wrote = False
    if write and core.may_write(item, s) and app_cover(item) and needs_write(item, h, size):
        master = read_master(root, h)
        if not master:
            raise RuntimeError("its full-size cover is missing")
        write_file_art(item, square(master, size))
        item["phx_art_file"] = f"{h}:{size}"
        wrote = True
    item["phx_art"] = h
    item.store()
    return wrote


def set_cover(item, picture: bytes, root: Path, s: dict) -> str:
    """Edit Metadata: a picture chosen for this song becomes its master, and its file gets the copy
    (hand edits always write the file). Returns the master's name."""
    same = name_for(picture)   # another song's full-size cover: the same master, not a re-encoded copy
    h = same if read_master(root, same) == picture else store(picture, root, keep_px(s))
    write_file_art(item, square(read_master(root, h), s["file_art_size"]))
    item["phx_art"] = h
    item["phx_art_file"] = f"{h}:{s['file_art_size']}"
    item.store()
    return h


# --- albums --------------------------------------------------------------------------------------

def group_key(item) -> str:
    return item.mb_releasegroupid or f"song:{item.id}"


def members(lib, item) -> list:
    return list(lib.items(f"mb_releasegroupid:{item.mb_releasegroupid}")) if item.mb_releasegroupid else [item]


def _video(item) -> str | None:
    from playlists import writeplaylists
    return writeplaylists.video_id(item, os.fsdecode(item.path))


def album_master(songs: list, root: Path, keep: int, fresh: bool) -> tuple[str | None, str, list[str]]:
    """The master for one album's songs (those whose cover is the app's): (name, where it came from,
    problems). fresh=False reuses a master the album already has; fresh=True (Find Better Covers) looks
    for a bigger one unless the one it has is big enough for keep (enough()). A master bigger than keep
    (the setting got smaller) is shrunk without looking anywhere."""
    ours = [it for it in songs if app_cover(it)] or songs
    known = next((h for it in ours if (h := it.get("phx_art")) and read_master(root, h)), None)
    known_px = edge(read_master(root, known)) if known else 0
    if known and keep and known_px > keep:
        return store(read_master(root, known), root, keep), "made smaller", []
    if known and (not fresh or known_px >= enough(keep)):
        return known, "", []
    arts = [a for it in ours if (a := file_art(it))]
    have = max(arts, key=edge, default=None)
    file_px = edge(have)
    first = ours[0]
    sources = [("the Cover Art Archive", lambda: caa("release", first.mb_albumid, keep)),
               ("the Cover Art Archive", lambda: caa("release-group", first.mb_releasegroupid, keep)),
               ("YouTube", lambda: youtube(next((v for it in ours if (v := _video(it))), None)))]
    label, data, problems = pick(max(file_px, known_px), sources, good=enough(keep))
    if data:
        h = store(data, root, keep)
        return h, "" if h == known else f"from {label}", problems   # the same cover again isn't news
    if have and (not known or file_px > known_px * BETTER_BY):   # the files' own art beats what the app had
        return store(have, root, keep), "from the files", problems
    return known, "", problems


def name(item) -> str:
    return f"{item.artist} - {item.title}"


def cover_album(songs: list, root: Path, s: dict, fresh: bool, pool: list | None = None) -> int:
    """Give one album's songs their master (and their files the copy). pool: every library song of the
    album, whose master and art count when choosing (default: songs). Returns how many files were written."""
    wrote = 0
    try:
        h, where, problems = album_master(pool or songs, root, keep_px(s), fresh)
    except (OSError, RuntimeError) as e:
        print(f"  cover: couldn't make the cover ({e}) - {name(songs[0])}", flush=True)
        return 0
    for p in problems:
        print(f"  cover: couldn't reach {p} - {name(songs[0])}", flush=True)
    for it in songs:
        try:
            mine = h
            if not app_cover(it):   # a locked cover: its own picture is its master (made once)
                had = it.get("phx_art")
                own = None if had and read_master(root, had) else file_art(it)
                mine = str(had) if not own and had else store(own, root, keep_px(s)) if own else None
            if mine:
                wrote += give(it, mine, root, s)
        except Exception as e:   # noqa: BLE001 - read-only file, open in a player: it keeps its cover
            print(f"  cover: couldn't write the cover ({e}) - {name(it)}", flush=True)
    album = songs[0].album or songs[0].title
    print(f"  cover: {album} {where or 'kept'}" + (f", {core.plural(wrote, 'file')} updated" if wrote else ""), flush=True)
    return wrote


def needs_cover(item, run: dict, since: float | None) -> bool:
    """After a download: new songs, songs identify.py moved to another album, files without art."""
    from song_matching import albums
    return ((since is not None and (item.added or 0) >= since) or bool(albums.decided(run, item).get("moved"))
            or not file_art(item))


def tidy(lib, root: Path) -> int:
    """Delete masters no song points at (and the last edit's Undo doesn't need). Refuses when most would go."""
    import json

    from library_management import tageditor
    folder = art_dir(root)
    stored = {p.stem for p in folder.glob(f"*/*{EXT}")} if folder.exists() else set()
    used = {str(h) for it in lib.items("phx_art::.") if (h := it.get("phx_art"))}
    try:
        undo = json.loads(tageditor.UNDO_FILE.read_text(encoding="utf-8"))
        used |= {str(e["phx_art"]) for e in undo["songs"].values() if e.get("phx_art")}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    gone = tidy_plan(stored, used)
    if gone is None:
        print(f"  cover: kept every cover ({len(stored)} stored, only {len(used)} in use: the library looks incomplete)", flush=True)
        return 0
    for h in gone:
        master_path(root, h).unlink(missing_ok=True)
    return len(gone)


def tidy_plan(stored: set, used: set) -> set | None:
    """Which stored masters may go; None when that looks like a mistake (no songs, or most of them)."""
    if not used:
        return None
    gone = stored - used
    if len(gone) > TIDY_MIN and len(gone) > len(stored) * TIDY_SHARE:
        return None
    return gone


# --- the step ------------------------------------------------------------------------------------

def by_album(items: list) -> dict[str, list]:
    out: dict[str, list] = {}
    for it in items:
        out.setdefault(group_key(it), []).append(it)
    return out


def main() -> int:
    from beets import config
    from beets.library import Library

    from song_matching import albums
    args = sys.argv[1:]
    config.read()
    config.set_file(args[0])
    s = core.load_settings()
    root = Path(config["directory"].as_filename())   # the run's music folder (= core.out_dir(s); a sandbox's own in tests)
    lib = Library(config["library"].as_filename(), str(root))
    if "--all" in args or "--files-only" in args:
        files_only = "--files-only" in args
        groups = by_album(list(lib.items()))
        print(f"  covers: to check {len(groups)}", flush=True)
        wrote = 0
        for songs in groups.values():
            if files_only:   # no looking for covers: files follow the masters they have
                songs = [it for it in songs if it.get("phx_art")]
                for it in songs:
                    try:
                        wrote += give(it, str(it.get("phx_art")), root, s)
                    except Exception as e:   # noqa: BLE001
                        print(f"  cover: couldn't write the cover ({e}) - {name(it)}", flush=True)
                print("  cover: checked", flush=True)
            else:
                wrote += cover_album(songs, root, s, fresh=True)
        gone = tidy(lib, root)
        print(f"  covers: {core.plural(wrote, 'file')} updated" + (f", {gone} unused covers deleted" if gone else ""), flush=True)
        return 0
    since = float(args[args.index("--since") + 1]) if "--since" in args else None
    run = albums.identify_run()
    todo = [it for it in albums.this_runs_songs(lib, run, since) if needs_cover(it, run, since)]
    for songs in by_album(todo).values():   # the album's older songs lend their master; their files stay as they are
        cover_album(songs, root, s, fresh=False, pool=members(lib, songs[0]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
