# Deleting a playlist from the app (the Synced Playlists page and a playlist's own page): just the playlist,
# or the playlist and its songs. "The playlist" is its .m3u8 in the music folder's Playlists (to the Recycle
# Bin) and, for a synced one, its line in playlists.txt (it stops syncing). Its songs go through
# librarydelete.delete (Recycle Bin, out of the library, out of every playlist file), except songs that are
# also in another playlist file: those stay (the user's rule, 2026-12-19). A synced playlist used only for
# downloading has no file, so its songs are found from what it lists: a Spotify / Apple one from its last
# update (missedsongs.service_list), a YouTube one by asking YouTube (core.lookup), matched to library songs
# by the YouTube link in their tags (and also_youtube, the uploads of copies dedupe.py dropped).
#   plan(target) says what each choice would do; delete(target, with_songs) does it; drop_file(url) takes away
#   the file of a synced playlist switched to "just for downloading" (myplaylists.set_keep).
#   target = {"url": a synced playlist's link} or {"file": a playlist file's name}
import re
from contextlib import closing
from pathlib import Path

import core
from app_backend import appdata
from library_management import librarydelete
from music_finding import missedsongs

from . import localplaylists, myplaylists
from .writeplaylists import safe_name

ID_RE = re.compile(r"(?:v=|youtu\.be/)([0-9A-Za-z_-]{11})")
MP3_LINK_TAGS = ("TXXX:purl", "TXXX:comment")   # where ffmpeg puts an MP3's YouTube link (beets doesn't read them)


def _names(p: dict) -> set[str]:
    """The file names a synced playlist's .m3u8 can have: your label or YouTube's (the service's) title."""
    return {safe_name(n).lower() for n in (p["name"], myplaylists._titles().get(p["url"])) if n}


def _resolve(target) -> tuple[str | None, str | None, str]:
    """(synced link or None, existing playlist file name or None, the name to show)."""
    if not isinstance(target, dict) or not (isinstance(target.get("url"), str) or isinstance(target.get("file"), str)):
        raise ValueError("pick a playlist")
    synced = myplaylists.read()
    files = {f["name"].lower(): f["name"] for f in localplaylists.list_all()}
    if isinstance(target.get("url"), str):
        p = next((x for x in synced if x["url"] == target["url"]), None)
        if not p:
            raise ValueError("that playlist isn't in Synced Playlists")
        return p["url"], next((files[n] for n in _names(p) if n in files), None), p["name"]
    name = target["file"]
    if name.lower() not in files:
        raise ValueError("that playlist file isn't there any more")
    p = next((x for x in synced if name.lower() in _names(x)), None)
    return (p["url"] if p else None), files[name.lower()], (p["name"] if p else files[name.lower()])


def _video_index() -> dict[str, int]:
    """{YouTube video id: library song id}, read-only."""
    out: dict[str, int] = {}
    if not appdata.has_library():
        return out
    folder = appdata.output_dir(core.load_settings())
    with closing(appdata.open_db()) as db:
        rows = db.execute("select id, path, comments from items").fetchall()
        also = dict(db.execute("select entity_id, value from item_attributes where key = 'also_youtube'").fetchall())
    for rid, path, comments in rows:
        m = ID_RE.search(appdata.as_text(comments or ""))
        vid = m.group(1) if m else _mp3_link(Path(appdata.as_text(path)), folder)
        if vid:
            out[vid] = rid
        for alias in appdata.as_text(also.get(rid) or "").split(","):
            if alias:
                out.setdefault(alias, rid)
    return out


def _mp3_link(path: Path, folder: Path) -> str | None:
    if path.suffix.lower() != ".mp3":
        return None
    try:
        import mutagen
        tags = mutagen.File(path if path.is_absolute() else folder / path).tags or {}
    except Exception:   # noqa: BLE001 - an unreadable file just has no link
        return None
    for key in MP3_LINK_TAGS:
        m = ID_RE.search(str(tags[key])) if key in tags else None
        if m:
            return m.group(1)
    return None


def _listed(url: str) -> list[str]:
    """The video ids a synced playlist lists (for one without a playlist file)."""
    if myplaylists.is_service(url):
        return [v for v in (missedsongs.service_list(url) or {}).get("ids") or [] if v]
    try:
        data = core.lookup(url)
    except Exception as e:   # noqa: BLE001 - said in words on the sheet
        raise ValueError(f"couldn't read the playlist from YouTube ({e})") from e
    return [e["id"] for e in (data.get("entries") or []) if e and e.get("id")]


def _songs(url: str | None, file: str | None) -> list[int]:
    if file:
        return localplaylists.read(file)["ids"]
    index = _video_index()
    return list(dict.fromkeys(index[v] for v in _listed(url) if v in index))


def plan(target) -> dict:
    """{"name", "synced", "file", "songs", "kept", "deletes"}: what deleting would do. kept = its songs that
    are also in another playlist file (they stay even when its songs are deleted)."""
    url, file, name = _resolve(target)
    ids = _songs(url, file)
    elsewhere = {int(k) for k, names in localplaylists.membership().items()
                 if any(n.lower() != (file or "").lower() for n in names)}
    keep = [i for i in ids if i in elsewhere]
    return {"name": name, "url": url, "file": file, "synced": bool(url), "songs": len(ids), "kept": len(keep),
            "deletes": [i for i in ids if i not in elsewhere]}


def drop_file(url: str) -> str | None:
    """A synced playlist's .m3u8 to the Recycle Bin (it's now only for downloading); its songs stay. The name, or
    None when it had no file."""
    _, file, _ = _resolve({"url": url})
    if file:
        librarydelete.to_recycle_bin(localplaylists.folder() / f"{file}.m3u8")
    return file


def delete(target, with_songs) -> dict:
    """Deletes the playlist, and with with_songs its songs that aren't in another playlist. Songs first, so a
    failure leaves the playlist there to try again. {"name", "deleted", "kept", "failed"}."""
    if not isinstance(with_songs, bool):
        raise ValueError("say whether to delete the songs too")
    p = plan(target)
    deleted, failed = 0, []
    if with_songs and p["deletes"]:
        if len(p["deletes"]) > librarydelete.MAX_SONGS:
            raise ValueError(f"that's more than {librarydelete.MAX_SONGS} songs: delete them from the Songs page in parts")
        done = librarydelete.delete(p["deletes"])
        deleted, failed = done.get("deleted", 0), done.get("failed") or []
    if p["file"]:
        f = localplaylists.folder() / f"{p['file']}.m3u8"
        if f.exists():
            librarydelete.to_recycle_bin(f)
    if p["url"]:
        myplaylists.remove(p["url"])
    return {"name": p["name"], "deleted": deleted, "kept": p["kept"] if with_songs else 0, "failed": failed}


if __name__ == "__main__":   # what deleting a playlist file would do (read-only, except YouTube's answer)
    import json
    import sys
    print(json.dumps({k: v for k, v in plan({"file": sys.argv[1]}).items() if k != "deletes"}, ensure_ascii=False))
