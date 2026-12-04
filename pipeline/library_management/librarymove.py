# Moves the music folder somewhere else (Preferences > Music folder > Change… > Move my music there),
# for a "move" job in downloadrun.py. The library keeps every song's path relative to the music folder
# (beets does that for files inside its directory) and playlist files point at "../<song>", so copying
# the whole folder and pointing the setting at the copy is all it takes: library.db isn't rewritten.
#  - check(src, dest): refuses a folder inside the other one, too little free space, or files in the
#    way (a different file with the same name; one with the same size counts as already copied).
#  - copy(src, dest, ...): copies file by file (to a temporary name, then renamed, so a stopped move
#    leaves no half files), skipping ones already there, then compares every file's size.
# The old folder is left as it is; the window offers to put it in the Recycle Bin afterwards.
# An extra music folder's songs are stored with full paths (they're outside beets' directory), so moving
# one, or finding it again under another drive letter, ends with rewrite_prefix: one find-and-replace on
# the start of those paths.
import os
import shutil
from pathlib import Path

import core

SPACE_MARGIN = 200 * 1024 * 1024   # bytes left free on the new drive
TMP_SUFFIX = ".phx-copying"


def _files(src: Path) -> list[Path]:
    out = []
    for root, _dirs, files in os.walk(src):
        out += [Path(root) / f for f in files if not f.endswith(TMP_SUFFIX)]
    return out


def check(src: Path, dest: Path) -> dict:
    """{"files", "bytes", "copy_bytes"}: what moving src into dest means; ValueError when it can't."""
    s, d = src.resolve(), dest.resolve()
    if not s.is_dir():
        raise ValueError("the music folder isn't there, so there's nothing to move")
    if not d.is_dir():
        raise ValueError("that folder doesn't exist")
    if s == d:
        raise ValueError("that's the music folder already")
    if s in d.parents or d in s.parents:
        raise ValueError("pick a folder that isn't inside the music folder (or the other way round)")
    files = _files(s)
    total = copy_bytes = 0
    clashes = []
    for f in files:
        size = f.stat().st_size
        total += size
        there = d / f.relative_to(s)
        if there.exists():
            if not there.is_file() or there.stat().st_size != size:
                clashes.append(str(f.relative_to(s)))
        else:
            copy_bytes += size
    if clashes:
        raise ValueError(f"{len(clashes)} file(s) in that folder have the same names as yours, e.g. {clashes[0]}; "
                         "pick an empty folder")
    free = shutil.disk_usage(d).free
    if copy_bytes + SPACE_MARGIN > free:
        raise ValueError(f"not enough room there: it needs {copy_bytes / 1e9:.1f} GB and has {free / 1e9:.1f} GB free")
    return {"files": len(files), "bytes": total, "copy_bytes": copy_bytes}


def rewrite_prefix(db_path: Path, old: Path, new: Path) -> dict:
    """An extra music folder moved (copied there, or found under another drive letter): its songs' stored
    paths (absolute, since they're outside beets' directory) start with new instead of old, all in one
    transaction. Returns {old path: new path} for writeplaylists.relink."""
    import sqlite3
    from contextlib import closing
    o = os.path.normpath(str(old))
    prefix = os.path.normcase(o.rstrip(os.sep) + os.sep)
    moves, rows = {}, []
    with closing(sqlite3.connect(db_path)) as db:
        for song_id, raw in db.execute("select id, path from items").fetchall():
            text = os.fsdecode(raw) if isinstance(raw, bytes) else raw
            if os.path.normcase(os.path.normpath(text)).startswith(prefix):
                moved = str(Path(new) / os.path.normpath(text)[len(o.rstrip(os.sep)) + 1:])
                rows.append((os.fsencode(moved) if isinstance(raw, bytes) else moved, song_id))
                moves[text] = moved
        with db:
            db.executemany("update items set path = ? where id = ?", rows)
    return moves


def copy(src: Path, dest: Path, progress=None, check_stop=None) -> dict:
    """Copy src's whole tree into dest. progress(done, total) after each file; check_stop() may raise to
    stop between files. Returns {"copied", "skipped"}; raises OSError if a copy doesn't match afterwards."""
    s, d = src.resolve(), dest.resolve()
    files = _files(s)
    copied = skipped = 0
    for n, f in enumerate(files, 1):
        if check_stop:
            check_stop()
        target = d / f.relative_to(s)
        size = f.stat().st_size
        if target.is_file() and target.stat().st_size == size:
            skipped += 1
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_name(target.name + TMP_SUFFIX)
            shutil.copy2(f, tmp)
            core.replace_file(tmp, target)
            copied += 1
        if progress:
            progress(n, len(files))
    bad = [f for f in files if not (d / f.relative_to(s)).is_file()
           or (d / f.relative_to(s)).stat().st_size != f.stat().st_size]
    if bad:
        raise OSError(f"{len(bad)} file(s) didn't copy correctly, e.g. {bad[0].relative_to(s)}; the old folder is still in use")
    return {"copied": copied, "skipped": skipped, "files": len(files)}
