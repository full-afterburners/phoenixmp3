# Crops the embedded cover art of every .m4a/.mp3 in a folder to a centred
# square and shrinks it. YouTube thumbnails are 16:9 and players show art square.
# The thumbnail as YouTube gave it is kept first (coverart.keep_youtube, by the [video id] in the file
# name): cover_art/coverart.py makes the app's full-size cover from it instead of the shrunk copy.
#
#   python -m cover_art.squareart <folder> [size]     (size defaults to 500 px)
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from mutagen.id3 import APIC, ID3, ID3NoHeaderError
from mutagen.mp4 import MP4, MP4Cover

from . import coverart
from .coverart import jpeg_size

SIZE = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 500
NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
ID_IN_NAME = re.compile(r"\[([0-9A-Za-z_-]{11})\]")

HERE = Path(__file__).resolve().parent
FFMPEG = shutil.which("ffmpeg") or str(HERE / "bin" / "ffmpeg.exe")

# Crop to the shorter side, then scale down (never up).
VF = f"crop='min(iw,ih)':'min(iw,ih)',scale='min({SIZE},iw)':'min({SIZE},ih)'"


def letterbox(data):
    """Older videos only have 4:3 thumbnails, which YouTube makes by adding black
    bars above and below the 16:9 frame. Returns an ffmpeg crop that removes the
    bars, or "" if there aren't any. Only cuts when the non-black area is exactly
    that 16:9 band, so dark covers don't lose their edges."""
    size = jpeg_size(data)
    if not size or abs(size[0] / size[1] - 4 / 3) > 0.02:
        return ""
    w, h = size
    p = subprocess.run(
        # skip=0: cropdetect ignores the first 2 frames by default, and an image only has one
        [FFMPEG, "-hide_banner", "-i", "pipe:0", "-vf", "cropdetect=limit=24:round=2:skip=0",
         "-frames:v", "1", "-f", "null", "-"],
        input=data, capture_output=True, creationflags=NO_WINDOW, check=False
    )
    found = re.findall(r"crop=(\d+):(\d+):(\d+):(\d+)", p.stderr.decode(errors="replace"))
    if not found:
        return ""
    cw, ch, cx, cy = map(int, found[-1])
    band = round(w * 9 / 16)
    if cw >= w - 4 and abs(ch - band) <= 6 and abs(cy - (h - band) / 2) <= 6:
        return f"crop={w}:{band}:0:{(h - band) // 2},"
    return ""


def fix_image(data):
    p = subprocess.run(
        [FFMPEG, "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
         "-vf", letterbox(data) + VF, "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "3",
         "-f", "image2pipe", "pipe:1"],
        input=data, capture_output=True, creationflags=NO_WINDOW, check=False
    )
    if p.returncode != 0 or not p.stdout:
        raise RuntimeError(p.stderr.decode(errors="replace").strip() or "ffmpeg failed")
    return p.stdout


def needs_fix(data):
    size = jpeg_size(data)
    return not (size and size[0] == size[1] and size[0] <= SIZE)


def keep_original(path, data):
    """The thumbnail before it's shrunk, for the app's full-size cover. Losing it only means cover_art/coverart.py
    asks YouTube for it again."""
    m = ID_IN_NAME.search(path.name)
    if m:
        try:
            coverart.keep_youtube(m.group(1), data)
        except OSError:
            pass


def process_m4a(path):
    mp4 = MP4(path)
    covers = (mp4.tags or {}).get("covr") or []
    if not covers:
        return "no art"
    if not any(needs_fix(bytes(c)) for c in covers):
        return "ok already"
    keep_original(path, bytes(covers[0]))
    mp4.tags["covr"] = [
        MP4Cover(fix_image(bytes(c)) if needs_fix(bytes(c)) else bytes(c),
                 imageformat=MP4Cover.FORMAT_JPEG)
        for c in covers
    ]
    mp4.save()
    return "squared"


def process_mp3(path):
    try:
        tags = ID3(path)
    except ID3NoHeaderError:
        return "no tags"
    frames = tags.getall("APIC")
    if not frames:
        return "no art"
    changed = False
    for f in frames:
        if not needs_fix(f.data):
            continue
        if not changed:
            keep_original(path, f.data)
        new = fix_image(f.data)
        tags.delall(f"APIC:{f.desc}")
        tags.add(APIC(encoding=f.encoding, mime="image/jpeg", type=f.type, desc=f.desc, data=new))
        changed = True
    if not changed:
        return "ok already"
    tags.save(path, v2_version=3)  # older players (iPods) need ID3v2.3
    return "squared"


def process(path):
    return process_m4a(path) if path.suffix.lower() == ".m4a" else process_mp3(path)


def main():
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "newdownloads"
    for f in sorted(p for p in folder.iterdir() if p.suffix.lower() in (".m4a", ".mp3")):
        try:
            result = process(f)
        except Exception as e:
            result = f"skipped ({e})"
        print(f"  art: {result} - {f.name}", flush=True)


if __name__ == "__main__":
    main()
