# Writes an .m3u8 file for each saved playlist into <output folder>\Playlists.
#
#   python -m playlists.writeplaylists <run-config.yaml> <playlists.json>
#
# playlists.json comes from the app: [{"title": ..., "ids": [video ids]}].
# Songs are matched to files by the YouTube link yt-dlp stores in their tags.
# Paths are relative so the playlists still work after copying to a player.
# relink() is used by identify.py, albums.py and dedupe.py: when a song file is moved or renamed (or a
# duplicate copy is dropped for the one kept), every .m3u8 line pointing at it is updated.
# A song is written once per playlist, even when the YouTube playlist has two uploads of it;
# unique_lines() tidies files written before that. A song dedupe.py kept also answers to the
# YouTube ids of the copies it replaced (flexible attribute also_youtube).
import json
import os
import re
import sys
from pathlib import Path

from beets import config
from beets.library import Library

import core

ID_RE = re.compile(r"(?:v=|youtu\.be/)([0-9A-Za-z_-]{11})")


def video_id(item, path):
    # .m4a files have the link in the normal comment tag. In MP3s ffmpeg puts it
    # in TXXX:purl / TXXX:comment, which beets doesn't read, so check the file.
    m = ID_RE.search(item.comments or "")
    if m:
        return m.group(1)
    try:
        import mutagen
        tags = mutagen.File(path).tags or {}
        for key in ("TXXX:purl", "TXXX:comment"):
            if key in tags:
                m = ID_RE.search(str(tags[key]))
                if m:
                    return m.group(1)
    except Exception:
        pass
    return None


def safe_name(title):
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", title).strip(" .")
    return name or "Playlist"


def m3u_line(song, folder) -> str:
    """A playlist file's line for a song: relative to the playlist's folder ("../Song.m4a"), so the music
    folder can move; a song in another music folder on another drive (no relative path exists across
    drives on Windows) gets its full path."""
    try:
        return Path(os.path.relpath(song, folder)).as_posix()
    except ValueError:
        return Path(song).as_posix()


def relink(moves: dict, out_root: Path) -> int:
    """After songs were moved or renamed ({old path: new path}), point the lines of every .m3u8 in
    <out_root>/Playlists at the new paths, so a playlist this app wrote (or one pasted once, which
    nothing rewrites) never loses a song. Returns how many lines changed."""
    pl_dir = out_root / "Playlists"
    if not moves or not pl_dir.is_dir():
        return 0
    moved = {os.path.normcase(os.path.abspath(o)): Path(n) for o, n in moves.items()}
    changed = 0
    for m3u in pl_dir.glob("*.m3u8"):
        lines = m3u.read_text(encoding="utf-8-sig").splitlines()
        out = []
        for ln in lines:
            if ln and not ln.startswith("#"):
                new = moved.get(os.path.normcase(os.path.abspath(pl_dir / ln)))
                if new:
                    ln = m3u_line(new, pl_dir)
                    changed += 1
            out.append(ln)
        if out != lines:
            tmp = m3u.with_suffix(".m3u8.tmp")
            tmp.write_text("\n".join(out) + "\n", encoding="utf-8")
            core.replace_file(tmp, m3u)
    return changed


def unique_lines(out_root: Path) -> int:
    """Take repeats of a song out of every .m3u8 in <out_root>/Playlists (its later line and that
    line's #EXTINF). Returns how many lines went."""
    pl_dir = out_root / "Playlists"
    if not pl_dir.is_dir():
        return 0
    removed = 0
    for m3u in pl_dir.glob("*.m3u8"):
        lines = m3u.read_text(encoding="utf-8-sig").splitlines()
        out, seen = [], set()
        for ln in lines:
            if ln and not ln.startswith("#"):
                key = os.path.normcase(os.path.abspath(pl_dir / ln))
                if key in seen:
                    if out and out[-1].startswith("#EXTINF"):
                        out.pop()
                    removed += 1
                    continue
                seen.add(key)
            out.append(ln)
        if out != lines:
            tmp = m3u.with_suffix(".m3u8.tmp")
            tmp.write_text("\n".join(out) + "\n", encoding="utf-8")
            core.replace_file(tmp, m3u)
    return removed


def drop(paths, out_root: Path) -> int:
    """Take songs deleted from the library out of every .m3u8 in <out_root>/Playlists (the line and
    its #EXTINF line). Returns how many songs were taken out."""
    pl_dir = out_root / "Playlists"
    if not paths or not pl_dir.is_dir():
        return 0
    gone = {os.path.normcase(os.path.abspath(p)) for p in paths}
    removed = 0
    for m3u in pl_dir.glob("*.m3u8"):
        lines = m3u.read_text(encoding="utf-8-sig").splitlines()
        out = []
        for ln in lines:
            if ln and not ln.startswith("#") and os.path.normcase(os.path.abspath(pl_dir / ln)) in gone:
                if out and out[-1].startswith("#EXTINF"):
                    out.pop()
                removed += 1
                continue
            out.append(ln)
        if out != lines:
            tmp = m3u.with_suffix(".m3u8.tmp")
            tmp.write_text("\n".join(out) + "\n", encoding="utf-8")
            core.replace_file(tmp, m3u)
    return removed


def main():
    config.read()
    config.set_file(sys.argv[1])
    plists = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8-sig"))
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())

    by_id = {}
    for item in lib.items():
        path = Path(os.fsdecode(item.path))
        if path.exists():
            vid = video_id(item, path)
            if vid:
                by_id[vid] = (item, path)
            for alias in (item.get("also_youtube") or "").split(","):   # uploads of copies dedupe.py dropped
                if alias and alias not in by_id:
                    by_id[alias] = (item, path)

    out_dir = Path(config["directory"].as_filename()) / "Playlists"
    out_dir.mkdir(parents=True, exist_ok=True)
    for pl in plists:
        lines = ["#EXTM3U"]
        found, written = 0, set()
        for vid in pl["ids"]:
            if vid not in by_id:
                continue
            item, path = by_id[vid]
            found += 1
            if item.id in written:   # two uploads of one song in the YouTube playlist: listed once
                continue
            written.add(item.id)
            rel = m3u_line(path, out_dir)
            lines += [f"#EXTINF:{round(item.length or 0)},{item.artist} - {item.title}", rel]
        target = out_dir / f"{safe_name(pl['title'])}.m3u8"
        target.write_text("\n".join(lines) + "\n", encoding="utf-8")
        missing = len(pl["ids"]) - found
        print(f"playlist: {target.name}, {len(written)} song" + ("" if len(written) == 1 else "s")
              + (f" ({missing} not downloaded)" if missing else ""), flush=True)


if __name__ == "__main__":
    main()
