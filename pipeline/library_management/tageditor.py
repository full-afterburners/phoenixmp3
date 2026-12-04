# Hand edits from the window's Edit sheet (Edit Metadata). One request per run, read from a JSON file:
#  - "fields": {"edits": {"<song id>": {"title": ..., "artist": ..., ...}}}. Each changed field is written
#    into the file and the library and named in the song's phx_locked, so nothing later (identify.py,
#    albums.py, fillgenres, a Preferences re-check) changes it again. The file moves when its folder or
#    name follows from an edited field (the path layout setting); playlist files follow it.
#  - "cover": {"ids": [...], "source": {"kind": "file", "token"} | {"kind": "caa"} | {"kind": "song", "id"}}:
#    a picture you chose (squared by the window first), the album's front cover from the Cover Art
#    Archive, or another song's cover becomes the songs' full-size cover (cover_art/coverart.py), each file gets the
#    copy at the file cover size, and "art" is locked.
#  - "unlock": {"ids": [...], "fields": [...] or ["all"]}: back to automatic. The locks go, an unlocked
#    genre is cleared (fillgenres picks it again) and an unlocked cover goes back to its album's
#    (coverart.cover_album). downloadrun.py's "auto" job then has identify.py decide the songs again.
#  - "undo": the last "fields" or "cover" edit put back (values, locks and covers) from cache/edit-undo.json.
# check() validates a request without opening the library: the window calls it before queueing the job.
#
#   python -m library_management.tageditor <run-config.yaml> <request.json>
import datetime
import json
import os
import re
import shutil
import sys
from pathlib import Path

import core

PIPELINE = Path(__file__).resolve().parents[1]
CACHE = PIPELINE / "cache"
UNDO_FILE = CACHE / "edit-undo.json"
UNDO_DIR = CACHE / "edit-undo"         # covers the last edit replaced, one file per song
COVERS_DIR = CACHE / "edit-covers"     # pictures picked in the window (Api.choose_cover), squared at full size
MAX_SONGS = 20000
MAX_TEXT = 500
TOKEN = re.compile(r"^[0-9a-f]{32}$")
CONTROL = re.compile(r"[\x00-\x1f\x7f]")

# What the sheet edits -> the library fields it sets, which are also the names that go into phx_locked
# (identify.py, albums.py and fillgenres skip a song's locked fields). "cover" is the embedded picture.
LOCKS = {
    "title": ("title",),
    "artist": ("artist", "artists", "artist_sort"),
    "album": ("album",),
    "albumartist": ("albumartist", "albumartist_sort"),
    "year": ("year", "month", "day"),
    "track": ("track",),
    "tracktotal": ("tracktotal",),
    "disc": ("disc",),
    "genre": ("genres",),
    "cover": ("art",),
}
TEXT = {"title", "artist", "album", "albumartist", "genre"}
NUMBERS = {"year": 0, "track": 999, "tracktotal": 999, "disc": 99}   # highest allowed (year: next year)
NEEDED = {"title", "artist"}   # can't be emptied
IDENTITY_LOCKS = {f for k in ("title", "artist", "album", "albumartist", "year", "track", "tracktotal", "disc")
                  for f in LOCKS[k]}


# --- checking a request (no library needed) ---------------------------------------------------------

def song_id(x) -> int:
    if isinstance(x, str) and x.isdigit():
        x = int(x)
    if not isinstance(x, int) or isinstance(x, bool) or x <= 0:
        raise ValueError("bad song id")
    return x


def song_ids(raw) -> list[int]:
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_SONGS:
        raise ValueError("pick at least one song")
    return list(dict.fromkeys(song_id(x) for x in raw))


def value(field: str, raw):
    if field in TEXT:
        if not isinstance(raw, str):
            raise ValueError(f"{field} must be text")
        text = raw.strip()
        if len(text) > MAX_TEXT or CONTROL.search(text):
            raise ValueError(f"that {field} is too long or has characters a tag can't hold")
        if field in NEEDED and not text:
            raise ValueError(f"a song needs a {field}")
        return text
    if isinstance(raw, str) and raw.strip().isdigit():
        raw = int(raw.strip())
    if raw in ("", None):
        raw = 0
    top = datetime.date.today().year + 1 if field == "year" else NUMBERS[field]
    if not isinstance(raw, int) or isinstance(raw, bool) or not 0 <= raw <= top:
        raise ValueError(f"{field} must be a number from 0 to {top}")
    return raw


def check(req) -> dict:
    """The request, cleaned; ValueError with a plain message if anything in it is wrong."""
    if not isinstance(req, dict):
        raise ValueError("bad edit request")
    action = req.get("action")
    if action == "fields":
        edits = req.get("edits")
        if not isinstance(edits, dict) or not 1 <= len(edits) <= MAX_SONGS:
            raise ValueError("nothing to change")
        out = {}
        for sid, changes in edits.items():
            if not isinstance(changes, dict) or not changes or any(f not in LOCKS or f == "cover" for f in changes):
                raise ValueError("unknown field to change")
            out[str(song_id(sid))] = {f: value(f, v) for f, v in changes.items()}
        return {"action": "fields", "edits": out}
    if action == "cover":
        src = req.get("source")
        if not isinstance(src, dict) or src.get("kind") not in ("file", "caa", "song"):
            raise ValueError("bad cover choice")
        if src["kind"] == "file":
            if not isinstance(src.get("token"), str) or not TOKEN.match(src["token"]) \
                    or not (COVERS_DIR / f"{src['token']}.jpg").is_file():
                raise ValueError("that picture isn't ready any more; choose it again")
            src = {"kind": "file", "token": src["token"]}
        elif src["kind"] == "song":
            src = {"kind": "song", "id": song_id(src.get("id"))}
        else:
            src = {"kind": "caa"}
        return {"action": "cover", "ids": song_ids(req.get("ids")), "source": src}
    if action == "unlock":
        fields = req.get("fields")
        if not isinstance(fields, list) or not fields or any(f != "all" and f not in LOCKS for f in fields):
            raise ValueError("unknown field to unlock")
        return {"action": "unlock", "ids": song_ids(req.get("ids")), "fields": sorted(set(fields))}
    if action == "undo":
        last = undo_info()
        if not last:
            raise ValueError("there's nothing to undo")
        return {"action": "undo"}
    raise ValueError("unknown kind of edit")


MBID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def check_fix(req) -> dict:
    """"Wrong song?" (one song, a MusicBrainz recording, maybe its album) or "Wrong album?" (songs, a
    release group): identify.py --pin decides them with that choice."""
    if not isinstance(req, dict):
        raise ValueError("bad match request")
    ids, rec, group = song_ids(req.get("ids")), req.get("recording"), req.get("group")
    for v in (rec, group):
        if v is not None and not (isinstance(v, str) and MBID.match(v)):
            raise ValueError("that isn't a MusicBrainz id")
    if not rec and not group:
        raise ValueError("pick the right song or album")
    if rec and len(ids) != 1:
        raise ValueError("a song can be picked for one song at a time")
    return {"ids": ids, "recording": rec, "group": group}


def undo_info() -> dict | None:
    """{"label", "when"} of the edit Undo would put back, or None."""
    try:
        data = json.loads(UNDO_FILE.read_text(encoding="utf-8"))
        return {"label": data.get("label") or "the last edit", "when": data.get("when")}
    except (OSError, ValueError):
        return None


def label(req: dict) -> str:
    """How the job is named in Activity."""
    from core import plural
    if "action" not in req:   # check_fix()
        return f"Match by hand · {plural(len(req['ids']), 'song')}"
    if req["action"] == "fields":
        return f"Edit · {plural(len(req['edits']), 'song')}"
    if req["action"] == "cover":
        return f"New cover · {plural(len(req['ids']), 'song')}"
    if req["action"] == "unlock":
        return f"Back to automatic · {plural(len(req['ids']), 'song')}"
    return f"Undo · {undo_info()['label']}"


def unlocked_identity(req: dict) -> bool:
    """An unlock that needs the songs decided again by identify.py (not only genre/cover)."""
    return "all" in req["fields"] or any(set(LOCKS[f]) & IDENTITY_LOCKS for f in req["fields"])


# --- covers for the window (run in the app process, before an edit job) ------------------------------

MAX_PICTURE = 20 * 1024 * 1024
COVER_KEEP = 24 * 3600   # seconds a picked picture waits to be used
PREVIEW_PX = 300         # the sheet shows a choice this big


def data_uri(jpg: bytes | None) -> str | None:
    import base64
    return "data:image/jpeg;base64," + base64.b64encode(jpg).decode() if jpg else None


def small(jpg: bytes | None) -> str | None:
    """A choice as the sheet shows it."""
    from cover_art import coverart
    return data_uri(coverart.square(jpg, PREVIEW_PX)) if jpg else None


def prepare_cover(path: str) -> dict:
    """A picture picked in the window's file dialog, squared at the full-size cover setting and kept
    under a token for the "cover" edit: {"token", "preview"}. The page never sends a path itself."""
    import secrets
    import time

    from cover_art import coverart
    p = Path(path)
    if not p.is_file() or p.stat().st_size > MAX_PICTURE:
        raise ValueError("that picture is missing or bigger than 20 MB")
    try:
        jpg = coverart.square(p.read_bytes(), coverart.keep_px(core.load_settings()), quality=coverart.MASTER_Q)
    except (RuntimeError, OSError) as e:
        raise ValueError("that file isn't a picture phoenixmp3 can read") from e
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    for old in COVERS_DIR.glob("*.jpg"):   # pictures picked and never used
        if old.stat().st_mtime < time.time() - COVER_KEEP:
            old.unlink(missing_ok=True)
    token = secrets.token_hex(16)
    (COVERS_DIR / f"{token}.jpg").write_bytes(jpg)
    return {"token": token, "preview": small(jpg)}


def preview(kind: str, ref) -> dict:
    """What a cover choice would look like before it's applied: {"preview": data URI or None}.
    kind "caa": ref is a MusicBrainz release group; "song": ref is a library song id."""
    from cover_art import coverart
    if kind == "caa":
        from app_backend import musicinfo
        return {"preview": small(coverart.caa("release-group", musicinfo.check_id(ref), coverart.GOOD_PX))}
    if kind == "song":
        from app_backend import appdata
        from mediafile import MediaFile
        try:
            art = appdata.master_of(song_id(ref)) or MediaFile(str(appdata.song_file(song_id(ref)))).art
        except (OSError, ValueError) as e:
            raise ValueError(f"couldn't read that song's cover ({e})") from e
        return {"preview": small(art)}
    raise ValueError("unknown cover choice")


# --- the library ------------------------------------------------------------------------------------

def locks_of(item) -> set:
    return {f.strip() for f in str(item.get("phx_locked") or "").split(",") if f.strip()}


def set_locks(item, locks: set) -> None:
    if locks:
        item["phx_locked"] = ",".join(sorted(locks))
    elif "phx_locked" in item:
        del item["phx_locked"]


def name(item) -> str:
    return f"{item.artist} - {item.title}"


def current(item, field: str):
    if field == "genre":
        return (list(item.genres or []) or [""])[0]
    return item.get(field) if field in TEXT else int(item.get(field) or 0)


def put(item, field: str, new) -> None:
    if field == "artist":
        item.artist, item.artists, item.artist_sort = new, [new], new
    elif field == "albumartist":
        item.albumartist = item.albumartist_sort = new
    elif field == "year":
        item.year, item.month, item.day = new, 0, 0
    elif field == "genre":
        item.genres = [new] if new else []
    else:
        item[field] = new


def save(item, moves: dict) -> bool:
    """Write the file, move it where its tags say, store it. False if the file couldn't be written."""
    if not item.try_write():
        print(f"  edit: couldn't write tags (is the file open in a player?) - {name(item)}", flush=True)
        return False
    old = os.fsdecode(item.path)
    try:
        if not core.is_yours(item):   # music you put in the folder stays where you put it (edits still save)
            item.move()
    except Exception as e:   # noqa: BLE001 - the tags are right; the old file name stays
        print(f"  edit: couldn't move file ({e}) - {name(item)}", flush=True)
    item.store()
    if os.fsdecode(item.path) != old:
        moves[old] = os.fsdecode(item.path)
    return True


def read_art(item) -> bytes | None:
    from mediafile import MediaFile
    try:
        return MediaFile(os.fsdecode(item.path)).art
    except Exception:   # noqa: BLE001 - unreadable art: none
        return None


def put_back_art(item, art: bytes | None, entry: dict) -> None:
    """Undo: the file's old cover exactly as it was (None: none), and the song's pointers to its
    full-size cover (cover_art/coverart.py) as they were."""
    from cover_art import coverart
    coverart.write_file_art(item, art)
    for f in ("phx_art", "phx_art_file"):
        if entry.get(f):
            item[f] = entry[f]
        elif f in item:
            del item[f]


class Undo:
    """What the running edit replaced, for one Undo: raw library fields, the lock list and covers."""

    def __init__(self, what: str) -> None:
        shutil.rmtree(UNDO_DIR, ignore_errors=True)   # only the last edit can be undone
        UNDO_FILE.unlink(missing_ok=True)
        self.data = {"label": what, "when": datetime.datetime.now().isoformat(timespec="seconds"), "songs": {}}

    def keep(self, item, fields=(), art: bool = False) -> None:
        entry = self.data["songs"].setdefault(str(item.id), {"raw": {}, "locked": item.get("phx_locked") or ""})
        for f in fields:
            old = item.get(f)
            entry["raw"].setdefault(f, list(old) if isinstance(old, (list, tuple)) else old)
        if art and "art" not in entry:
            pic = read_art(item)
            if pic:
                UNDO_DIR.mkdir(parents=True, exist_ok=True)
                (UNDO_DIR / f"{item.id}.img").write_bytes(pic)
            entry["art"] = bool(pic)
            entry["phx_art"] = str(item.get("phx_art") or "")   # coverart.tidy keeps this cover while Undo may need it
            entry["phx_art_file"] = str(item.get("phx_art_file") or "")

    def drop(self, item) -> None:   # a song that couldn't be changed has nothing to put back
        self.data["songs"].pop(str(item.id), None)

    def save(self) -> None:
        if self.data["songs"]:
            CACHE.mkdir(exist_ok=True)
            UNDO_FILE.write_text(json.dumps(self.data, ensure_ascii=False), encoding="utf-8")


def items(lib, ids) -> list:
    out = []
    for sid in ids:
        it = lib.get_item(int(sid))
        if it:
            out.append(it)
        else:
            print(f"  edit: skipped (song {sid} isn't in the library any more)", flush=True)
    return out


def do_fields(lib, req: dict, moves: dict) -> int:
    from core import plural
    edits = req["edits"]
    undo = Undo(f"edit of {plural(len(edits), 'song')}")
    done = 0
    for item in items(lib, edits):
        changes = {f: v for f, v in edits[str(item.id)].items() if current(item, f) != v}
        if not changes:
            continue
        undo.keep(item, [r for f in changes for r in LOCKS[f]])
        for f, v in changes.items():
            put(item, f, v)
        set_locks(item, locks_of(item) | {r for f in changes for r in LOCKS[f]})
        if save(item, moves):
            done += 1
            print(f"  edit: {name(item)}: {', '.join(sorted(changes))} set by hand", flush=True)
        else:
            undo.drop(item)
    undo.save()
    return done


def cover_bytes(lib, src: dict, item, kept: dict) -> bytes | None:
    """The chosen picture at full size: a picked file, another song's full-size cover (else its file's),
    or the Cover Art Archive's front cover of the song's album."""
    from cover_art import coverart
    if src["kind"] == "file":
        return (COVERS_DIR / f"{src['token']}.jpg").read_bytes()
    if src["kind"] == "song":
        if "song" not in kept:
            other = lib.get_item(src["id"])
            root = core.out_dir(core.load_settings())
            kept["song"] = (coverart.read_master(root, other.get("phx_art")) or read_art(other)) if other else None
        return kept["song"]
    gid = item.mb_releasegroupid
    if not gid:
        return None
    if gid not in kept:
        kept[gid] = coverart.caa("release-group", gid, coverart.keep_px(core.load_settings()))
    return kept[gid]


def do_cover(lib, req: dict, moves: dict) -> int:
    from cover_art import coverart
    from core import plural
    undo, kept, done = Undo(f"new cover for {plural(len(req['ids']), 'song')}"), {}, 0
    s = core.load_settings()
    root = core.out_dir(s)
    for item in items(lib, req["ids"]):
        try:
            art = cover_bytes(lib, req["source"], item, kept)
        except Exception as e:   # noqa: BLE001 - the Cover Art Archive didn't answer: this song keeps its cover
            print(f"  edit: couldn't get the cover ({e}) - {name(item)}", flush=True)
            continue
        if not art:
            why = "that song has no cover" if req["source"]["kind"] == "song" else \
                "no MusicBrainz album" if not item.mb_releasegroupid else "the Cover Art Archive has no cover for its album"
            print(f"  edit: skipped ({why}) - {name(item)}", flush=True)
            continue
        undo.keep(item, art=True)
        try:
            coverart.set_cover(item, art, root, s)
        except Exception as e:   # noqa: BLE001 - open in a player, read-only...: keeps its cover
            print(f"  edit: couldn't write the cover ({e}) - {name(item)}", flush=True)
            undo.drop(item)
            continue
        set_locks(item, locks_of(item) | {"art"})
        item.store()
        done += 1
        print(f"  edit: {name(item)}: new cover", flush=True)
    undo.save()
    return done


def do_unlock(lib, req: dict, moves: dict) -> int:
    from cover_art import coverart
    every = "all" in req["fields"]
    drop = {r for f in req["fields"] if f != "all" for r in LOCKS[f]}
    done = 0
    s = core.load_settings()
    root = core.out_dir(s)
    for item in items(lib, req["ids"]):
        had = locks_of(item)
        gone = had if every else had & drop
        set_locks(item, had - gone)
        if "genres" in gone:   # fillgenres picks it again
            item.genres = []
            if "genre_filed" in item:
                del item["genre_filed"]
        if "art" in gone:   # back to its album's cover (the one it has stays when there's none)
            if "phx_art" in item:
                del item["phx_art"]   # its own picked cover mustn't count as the album's
            others = [o for o in coverart.members(lib, item) if o.id != item.id]
            coverart.cover_album([item], root, s, fresh=False, pool=[item] + others)
        if "genres" in gone:
            if not save(item, moves):
                continue
        else:
            item.store()
        done += 1
        print(f"  edit: {name(item)}: back to automatic ({', '.join(sorted(gone)) or 'nothing was set by hand'})", flush=True)
    return done


def do_undo(lib, req: dict, moves: dict) -> int:
    data = json.loads(UNDO_FILE.read_text(encoding="utf-8"))
    done = 0
    for item in items(lib, data["songs"]):
        entry = data["songs"][str(item.id)]
        for f, v in entry["raw"].items():
            item[f] = v
        set_locks(item, {f for f in entry["locked"].split(",") if f})
        if entry["raw"] and not save(item, moves):
            continue
        if "art" in entry:
            pic = UNDO_DIR / f"{item.id}.img"
            try:
                put_back_art(item, pic.read_bytes() if entry["art"] else None, entry)
            except Exception as e:   # noqa: BLE001
                print(f"  edit: couldn't put the old cover back ({e}) - {name(item)}", flush=True)
        item.store()
        done += 1
        print(f"  edit: {name(item)}: put back", flush=True)
    UNDO_FILE.unlink(missing_ok=True)
    shutil.rmtree(UNDO_DIR, ignore_errors=True)
    return done


ACTIONS = {"fields": do_fields, "cover": do_cover, "unlock": do_unlock, "undo": do_undo}


def main() -> int:
    from beets import config
    from beets.library import Library

    from playlists import writeplaylists
    run_cfg, req_file = sys.argv[1:3]
    config.read()
    config.set_file(run_cfg)
    req = check(json.loads(Path(req_file).read_text(encoding="utf-8")))
    out_root = Path(config["directory"].as_filename())
    lib = Library(config["library"].as_filename(), str(out_root))
    moves: dict = {}
    done = ACTIONS[req["action"]](lib, req, moves)
    if moves:
        writeplaylists.relink(moves, out_root)
    print(f"  edit: {done} changed", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
