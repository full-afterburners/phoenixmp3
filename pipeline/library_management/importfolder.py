# Imports music you already have (a folder, a device export, an old library) into the library, so it
# meshes with what phoenixmp3 downloads. app.pyw's scan_import_folder() calls scan(); an "import" job in
# downloadrun.py calls stage(), then runs the usual tagging steps on the copies (MusicBrainz, albums,
# genres, sound), then relink().
#  - scan(folder): reads the tags of every audio file (read-only) and sorts them: new songs; songs you
#    already have (same artist, title and version: a live take isn't a copy of the studio one); songs
#    in the folder twice (the best copy is kept); tribute / karaoke / cover-band tracks; copy-protected
#    .m4p files (can't be played outside iTunes: skipped); files that can't be read.
#  - stage(plan, ...): copies (never moves) the chosen files into newdownloads, each in its own format
#    (FLAC stays FLAC, like Scan Music Folder). Only when the user ticks "convert" (an older player)
#    are FLAC, WAV, OGG, Opus, WMA, AIFF, APE and WavPack converted to the format setting (AAC 256 kbps
#    or MP3 V0); m4a and mp3 are never re-encoded. A song you already have is replaced only when
#    the folder's copy has a higher bitrate (with "keep the better copy"); the old file goes to the
#    Recycle Bin and its YouTube link moves into the new file, so Synced Playlists still find it.
#  - relink(): playlist files that listed a replaced song point at its new file.
#  - strays(): Preferences > Scan Music Folder. Songs put straight into the music folder (which the
#    library doesn't know); inplace.py adds them where they are (nothing is moved or converted).
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path

import mutagen
from mediafile import MediaFile
from mutagen.id3 import COMM, ID3

import core
from app_backend import appdata
from playlists import writeplaylists
from song_matching import tagnames
from . import librarydelete

sys.path.insert(0, str(core.PIPELINE / "beetsplugins"))
from versionguard import versions  # noqa: E402  (the same version words the tagging uses)

PLAN_FILE = core.PIPELINE / "cache" / "import-plan.json"
KEEP = {".m4a", ".mp3"}
CONVERT = core.SONG_EXTS - KEEP   # kept as they are unless the user asks to convert them
PROTECTED = {".m4p"}
MAX_FILES = 100000
SOFT_DEPTH = 6        # folders down from a music folder before Scan asks (Artist/Album/CD1 is 3)
PREVIEW_FOLDERS = 6   # busiest folders listed in the scan preview
SONGS_PER_MINUTE = 5   # tagging speed, set by MusicBrainz's one-request-a-second limit
COVER = re.compile(r"tribute|karaoke|hits band|cover band|made famous by|originally performed|in the style of|"
                   r"party hits|sound-?alike|re-?recorded by", re.I)


def _norm(s: str) -> str:
    s = re.sub(r"\(.*?\)|\[.*?\]", " ", (s or "").lower().replace("’", "'"))
    s = re.split(r"\s+(?:feat\.?|ft\.?|featuring)\s", s)[0]
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def _key(artist: str, title: str) -> tuple:
    return _norm(artist), _norm(title), tuple(sorted(versions(title)))


def _tags(path: Path) -> dict:
    """artist, title, album, bitrate (kbps) and length of one file; artist/title from the file name
    ("Artist - Title", "07 - Title") when the title tag is missing or a placeholder ("Track 01"), the
    same way identify.py reads it (tagnames)."""
    m = mutagen.File(path, easy=True)
    if m is None:
        raise ValueError("not an audio file mutagen knows")
    def g(k):
        return ((m.tags or {}).get(k) or [""])[0] if m.tags else ""
    artist, title = g("artist"), g("title")
    if not tagnames.real("title", title):
        artist, title = tagnames.from_name(path.stem, artist)
    elif not tagnames.real("artist", artist):
        artist = ""   # "Unknown Artist" isn't an artist for the duplicate check or the copy's name
    return {"artist": artist.strip(), "title": title.strip(), "album": g("album"),
            "bitrate": int(getattr(m.info, "bitrate", 0) or 0) // 1000, "length": round(getattr(m.info, "length", 0) or 0)}


def scan(folder: str) -> dict:
    src = Path(folder)
    if not src.is_dir():
        raise ValueError("that folder isn't there")
    out_dir = appdata.output_dir(core.load_settings())
    if src.resolve() == out_dir.resolve() or out_dir.resolve() in src.resolve().parents:
        raise ValueError("that's your music folder already; pick the folder you want to bring in")
    lib = {}
    if appdata.has_library():
        with closing(appdata.open_db()) as db:
            for rid, a, t, path, comments, br in db.execute("select id, artist, title, path, comments, bitrate from items"):
                p = Path(appdata.as_text(path))
                lib.setdefault(_key(a, t), {"id": rid, "path": str(p if p.is_absolute() else out_dir / p),
                                            "comments": comments or "", "bitrate": (br or 0) // 1000})
    plan = {"token": secrets.token_hex(8), "folder": str(src), "made": int(time.time()),
            "songs": [], "covers": [], "twice": [], "protected": [], "unreadable": []}
    best = {}
    files = 0
    for f in src.rglob("*"):
        ext = f.suffix.lower()
        if not f.is_file() or ext not in KEEP | CONVERT | PROTECTED:
            continue
        files += 1
        if files > MAX_FILES:
            raise ValueError(f"that folder has more than {MAX_FILES:,} songs; import it in parts")
        if ext in PROTECTED:
            plan["protected"].append(str(f))
            continue
        try:
            t = _tags(f)
        except Exception:   # noqa: BLE001 - one broken file mustn't stop the scan
            plan["unreadable"].append(str(f))
            continue
        rec = {"path": str(f), **t, "convert": ext in CONVERT}
        if COVER.search(f"{t['artist']} | {t['album']}"):
            plan["covers"].append(rec)
            continue
        k = _key(t["artist"], t["title"])
        if k in best:   # the same song twice in the folder: keep the better copy
            other = best[k]
            keep, drop = (rec, other) if (rec["bitrate"], f.stat().st_size) > (other["bitrate"], Path(other["path"]).stat().st_size) else (other, rec)
            best[k] = keep
            plan["twice"].append(drop)
            continue
        best[k] = rec
    for k, rec in best.items():
        old = lib.get(k) if k[1] else None
        plan["songs"].append(rec | ({"kind": "have", "old": old} if old else {"kind": "new"}))
    PLAN_FILE.parent.mkdir(parents=True, exist_ok=True)
    PLAN_FILE.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
    return summary(plan)


def summary(plan: dict) -> dict:
    songs = plan["songs"]
    have = [s for s in songs if s["kind"] == "have"]
    better = [s for s in have if s["bitrate"] > (s["old"]["bitrate"] or 0)]
    n_new = len(songs) - len(have)
    def ex(lst):
        return [f"{s['artist']} - {s['title']}" for s in lst[:6]]
    return {"token": plan["token"], "folder": plan["folder"], "new": n_new, "have": len(have), "better": len(better),
            "twice": len(plan["twice"]), "covers": len(plan["covers"]), "protected": len(plan["protected"]),
            "unreadable": len(plan["unreadable"]), "convert": sum(1 for s in songs if s["convert"]),
            "examples": {"new": ex([s for s in songs if s["kind"] == "new"]), "covers": ex(plan["covers"]), "better": ex(better)},
            "minutes": max(1, round((n_new + len(better)) / SONGS_PER_MINUTE))}


def load(token: str) -> dict:
    try:
        plan = json.loads(PLAN_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ValueError("scan the folder again: the list of its songs is gone") from None
    if plan.get("token") != token:
        raise ValueError("scan the folder again: that list is out of date")
    return plan


def _safe(s: str) -> str:
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", s or "").strip(" .")[:120] or "song"


def _convert(src: Path, dst: Path, fmt: str) -> None:
    codec = ["-c:a", "aac", "-b:a", "256k"] if fmt == "m4a" else ["-c:a", "libmp3lame", "-q:a", "0", "-id3v2_version", "3"]
    p = subprocess.run([str(core.BIN / "ffmpeg.exe"), "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
                        "-map", "0:a:0", "-map", "0:v?", "-c:v", "copy", "-disposition:v", "attached_pic", "-map_metadata", "0",
                        *codec, str(dst)], capture_output=True, creationflags=core.NO_WINDOW, check=False)
    if p.returncode or not dst.exists():
        dst.unlink(missing_ok=True)
        raise RuntimeError((p.stderr.decode(errors="replace").strip().splitlines() or ["ffmpeg failed"])[-1][:200])


def _carry_link(dst: Path, link: str) -> None:
    """The old copy's YouTube link goes into the new file, so Synced Playlists find the song by it."""
    if dst.suffix == ".m4a":
        m = mutagen.File(dst)
        m.tags["\xa9cmt"] = [link]
        m.save()
    elif dst.suffix == ".mp3":
        t = ID3(dst)
        t.delall("COMM")
        t.add(COMM(encoding=3, lang="eng", desc="", text=[link]))
        t.save(v2_version=3)
    else:   # FLAC, OGG, WMA, ...: beets' own comment field, which writeplaylists reads
        f = MediaFile(str(dst))
        f.comments = link
        f.save()


def stage(plan: dict, better: bool, covers: bool, raw: Path, log, convert: bool = False) -> dict:
    """Copy the chosen songs into raw for tagging. better: replace songs you have when the folder's copy
    has a higher bitrate (else they're skipped); covers: bring in tribute/karaoke tracks too; convert:
    turn formats other than m4a/mp3 into the format setting (else each file keeps its own format).
    Returns counts and {YouTube link: old path} for relink()."""
    fmt = "mp3" if core.load_settings().get("format") == "mp3" else "m4a"
    raw.mkdir(exist_ok=True)
    picked = [s for s in plan["songs"] if s["kind"] == "new" or (better and s["bitrate"] > (s["old"]["bitrate"] or 0))]
    if covers:
        picked += [s | {"kind": "new"} for s in plan["covers"]]
    copied = converted = failed = 0
    replaced, links = [], {}
    for s in picked:
        src = Path(s["path"])
        recode = convert and s["convert"]
        ext = f".{fmt}" if recode else src.suffix.lower()
        base = f"{_safe(s['artist'])} - {_safe(s['title'])}" if s["artist"] else _safe(s["title"])
        dst, n = raw / f"{base}{ext}", 2
        while dst.exists():
            dst, n = raw / f"{base} ({n}){ext}", n + 1
        try:
            if recode:
                _convert(src, dst, fmt)
                converted += 1
            else:
                shutil.copy2(src, dst)
            if s["kind"] == "have" and s["old"]["comments"]:
                _carry_link(dst, s["old"]["comments"])
                links[s["old"]["comments"]] = s["old"]["path"]
            if s["kind"] == "have":
                replaced.append(s["old"])
            copied += 1
        except Exception as e:   # noqa: BLE001 - reported per song, the rest still come in
            dst.unlink(missing_ok=True)
            failed += 1
            log(f"  Couldn't copy {src.name}: {e}")
    if replaced:   # the copies they replace: to the Recycle Bin, out of the library
        gone = []
        for o in replaced:
            p = Path(o["path"])
            try:
                if p.exists():
                    librarydelete.to_recycle_bin(p)
                gone.append(o["id"])
            except OSError as e:
                log(f"  Couldn't replace {p.name} (kept the one you had): {e}")
        if gone:
            q = []
            for rid in gone:
                q += [f"id:{rid}", ","]
            r = subprocess.run([core.PY, "-m", "beets", "-c", str(core.write_run_config(core.load_settings())), "remove", "-f", *q[:-1]],
                               cwd=core.PIPELINE, env=core.child_env(), capture_output=True, text=True, encoding="utf-8",
                               errors="replace", creationflags=core.NO_WINDOW, check=False)
            if r.returncode:
                raise RuntimeError("couldn't take the replaced songs out of the library: " + ((r.stderr or r.stdout).strip().splitlines() or ["beets failed"])[-1])
    return {"copied": copied, "converted": converted, "replaced": len(replaced), "failed": failed, "links": links}


def strays(root: int | None = None, deep: bool = True) -> list[Path]:
    """Audio files in the music folders (the main one and every extra one that's there; root: just that
    one) that the library doesn't know: songs put there by hand (Scan Music Folder). Playlists/ and
    copy-protected .m4p files are left out; deep=False also leaves out songs more than SOFT_DEPTH
    folders down (scan_preview counts them, the user can include them)."""
    s = core.load_settings()
    out_dir = appdata.output_dir(s)
    if not out_dir.is_dir():
        return []
    folders = [r for n, r, _m in core.roots(s) if (root is None or n == root)
               and (n == 0 or core.root_state(n, s) in ("ok", "unclaimed"))]
    known = set()
    if appdata.has_library():
        with closing(appdata.open_db()) as db:
            for (path,) in db.execute("select path from items"):
                p = Path(appdata.as_text(path))
                known.add(os.path.normcase(str(p if p.is_absolute() else out_dir / p)))
    playlists = out_dir / "Playlists"
    found = set()
    for folder in folders:
        found |= {f for f in folder.rglob("*") if f.is_file() and f.suffix.lower() in KEEP | CONVERT
                  and playlists not in f.parents and os.path.normcase(str(f)) not in known
                  and (deep or len(f.relative_to(folder).parts) - 1 <= SOFT_DEPTH)}
    return sorted(found)


def scan_preview(root: int) -> dict:
    """What Scan for New Songs would bring in from one music folder, before anything changes: how many new
    songs, in how many folders, the folders with the most, and how many are more than SOFT_DEPTH folders
    down (left out unless the user includes them). Reads only."""
    s = core.load_settings()
    if not isinstance(root, int) or isinstance(root, bool) or not 0 <= root <= len(s["extra_folders"]):
        raise ValueError("unknown music folder")
    base = core.roots(s)[root][1]
    files = strays(root)
    by_folder: dict = {}
    deep = 0
    for f in files:
        rel = f.relative_to(base)
        depth = len(rel.parts) - 1
        deep += depth > SOFT_DEPTH
        key = Path(*rel.parts[:-1]).as_posix() if depth else ""
        by_folder[key] = by_folder.get(key, 0) + 1
    top = sorted(by_folder.items(), key=lambda kv: -kv[1])[:PREVIEW_FOLDERS]
    return {"songs": len(files), "folders": len(by_folder), "deep": deep, "depth": SOFT_DEPTH,
            "top": [{"folder": k, "songs": n} for k, n in top]}


def relink(links: dict) -> int:
    """After tagging: playlist files that listed a replaced song point at the new file (found by the link it carries)."""
    if not links or not appdata.has_library():
        return 0
    out_dir = appdata.output_dir(core.load_settings())
    moves = {}
    with closing(appdata.open_db()) as db:
        for path, comments in db.execute("select path, comments from items where comments like '%youtu%'"):
            if comments in links:
                p = Path(appdata.as_text(path))
                new = str(p if p.is_absolute() else out_dir / p)
                if os.path.normcase(new) != os.path.normcase(links[comments]):
                    moves[links[comments]] = new
    return writeplaylists.relink(moves, out_dir) if moves else 0
