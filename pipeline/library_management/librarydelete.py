# Deletes songs from the library for the app window (app.pyw's delete_songs).
#  - each file goes to the Windows Recycle Bin (SHFileOperation with undo), so a mistake can be put back
#  - beets forgets the song (beets remove, without -d: the file is already in the Recycle Bin)
#  - .m3u8 lines in the music folder's Playlists that point at it are taken out (Synced Playlists' files
#    are rewritten on their next Update anyway)
#  - the song's YouTube id stays in downloaded.txt on purpose, so Update Synced Playlists doesn't download
#    a song you deleted again
# A file that can't be moved to the Recycle Bin (open in a player, say) is left alone, and so is its
# library entry; the others still go.
import ctypes
import subprocess
from contextlib import closing
from ctypes import wintypes
from pathlib import Path

from app_backend import appdata
import core
from playlists import writeplaylists

MAX_SONGS = 5000


class _SHFILEOPSTRUCTW(ctypes.Structure):
    _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR), ("pTo", wintypes.LPCWSTR),
                ("fFlags", wintypes.WORD), ("fAnyOperationsAborted", wintypes.BOOL), ("hNameMappings", ctypes.c_void_p),
                ("lpszProgressTitle", wintypes.LPCWSTR)]


FO_DELETE, FOF_SILENT, FOF_NOCONFIRMATION, FOF_ALLOWUNDO, FOF_NOERRORUI = 3, 0x4, 0x10, 0x40, 0x400


def to_recycle_bin(path: Path) -> None:
    """Move one file to the Recycle Bin; raises OSError if Windows refuses."""
    op = _SHFILEOPSTRUCTW(None, FO_DELETE, str(path) + "\0\0", None,
                          FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI, False, None, None)
    code = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if code or op.fAnyOperationsAborted or path.exists():
        raise OSError(f"Windows couldn't move it to the Recycle Bin (code {code})")


def delete(song_ids) -> dict:
    if not isinstance(song_ids, list) or not song_ids or len(song_ids) > MAX_SONGS or \
            not all(isinstance(i, int) and not isinstance(i, bool) for i in song_ids):
        raise ValueError("pick at least one song")
    if not appdata.has_library():
        raise ValueError("there's no library yet")
    out_dir = appdata.output_dir(core.load_settings())
    with closing(appdata.open_db()) as db:
        rows = db.execute(f"select id, path, artist, title from items where id in ({','.join('?' * len(song_ids))})", song_ids).fetchall()
    gone, files, failed = [], [], []
    for rid, path, artist, title in rows:
        p = Path(appdata.as_text(path))
        p = p if p.is_absolute() else out_dir / p
        try:
            if p.exists():
                to_recycle_bin(p)
            gone.append(rid)
            files.append(str(p))
        except OSError as e:
            failed.append(f"{artist} - {title}: {e}")
    if gone:
        query = []
        for rid in gone:
            query += [f"id:{rid}", ","]
        r = subprocess.run([core.PY, "-m", "beets", "-c", str(core.write_run_config(core.load_settings())), "remove", "-f", *query[:-1]],
                           cwd=core.PIPELINE, env=core.child_env(), capture_output=True, text=True, encoding="utf-8",
                           errors="replace", creationflags=core.NO_WINDOW, check=False)
        if r.returncode:
            raise RuntimeError("the files are in the Recycle Bin, but the library couldn't forget them: "
                               + ((r.stderr or r.stdout).strip().splitlines() or ["beets failed"])[-1])
        writeplaylists.drop(files, out_dir)
    return {"deleted": len(gone), "failed": failed}
