# The built-in player's side of the app's local server (app.pyw's QuietHandler sends /song/... here).
# The page asks for a library song by id, never by path: /song/<key>/<id> is the song's audio and
# /song/<key>/<id>/info a little JSON (length, ReplayGain, peak, where its liveliest part starts, whether it's
# converted). <key> is a random secret made at every start and given to the page by Api.player_key(), so another
# web page in your browser can't point an audio tag at the server. Files the window plays itself are sent as they
# are, answering range requests (part of the file), which is what makes starting and seeking instant; the formats
# WebView2 can't play (ALAC, AIFF, WMA, WavPack, APE...) are converted to FLAC by ffmpeg as they play, from ?t=<s>,
# so a seek asks again. Read-only: nothing here writes to the library or a file. Plan: dev/player/PLAN.md.
import hmac
import json
import re
import secrets
import subprocess
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

import core
from app_backend import appdata

KEY = secrets.token_urlsafe(18)   # new every start; the page asks Api.player_key() for it
# beets' format names the window plays itself (tested: dev/brainstorm/audio-player.md); anything else is converted
PLAYS_AS_IS = {"MP3", "AAC", "FLAC", "OGG", "Opus", "WAVE"}
TYPES = {".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".mp4": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac",
         ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".webm": "audio/webm", ".wav": "audio/wav"}
CHUNK = 256 * 1024       # bytes sent at a time
# An open-ended range ("bytes=0-") is answered with at most this much; the player asks for the next part when it
# needs it. Sent whole, a song held its connection until the end, and the window only opens 6 to the app's server,
# so after a seek or two the next song (and the covers) waited for a free one (0.6 s instead of 0.09 s).
MAX_PART = 2 * 1024 * 1024
MAX_START_S = 24 * 3600  # a ?t= past a day is a bad address
PATH = re.compile(r"^/song/([\w-]{1,64})/(\d{1,12})(/info)?(?:\?t=(\d{1,6}(?:\.\d{1,3})?))?$")


@dataclass(frozen=True)
class Song:
    path: Path
    fmt: str
    length: float
    gain: float | None    # ReplayGain track gain, dB (None when the song has none)
    peak: float | None
    lively: float | None  # where the liveliest part starts, 0-1 of the song (sound_measuring shape)

    @property
    def converted(self) -> bool:
        return self.fmt not in PLAYS_AS_IS or self.path.suffix.lower() not in TYPES


@dataclass(frozen=True)
class Request:
    song_id: int
    info: bool
    start: float   # seconds into a converted song (?t=)


def parse(path: str, key: str = KEY) -> Request | None:
    """The request a /song/ address makes, or None when it's malformed or carries the wrong key."""
    m = PATH.match(path)
    if not m or not hmac.compare_digest(m.group(1), key):
        return None
    start = float(m.group(4) or 0)
    if start > MAX_START_S:
        return None
    return Request(int(m.group(2)), bool(m.group(3)), start)


def byte_range(header: str | None, size: int) -> tuple[int, int] | None:
    """(first, last) byte for a Range header ("bytes=a-b", "bytes=a-", "bytes=-n"), None for the whole file.
    Raises ValueError when it asks for nothing the file has (the answer is 416)."""
    if not header:
        return None
    m = re.fullmatch(r"\s*bytes=(\d*)-(\d*)\s*", header)
    if not m or (not m.group(1) and not m.group(2)):
        return None   # several ranges or another unit: the whole file is a valid answer
    if not m.group(1):   # the last n bytes
        n = int(m.group(2))
        if n == 0 or size == 0:
            raise ValueError("empty range")
        return max(0, size - n), size - 1
    first = int(m.group(1))
    last = min(int(m.group(2)), size - 1) if m.group(2) else min(size - 1, first + MAX_PART - 1)
    if first >= size or last < first:
        raise ValueError("range outside the file")
    return first, last


def lookup(song_id: int) -> Song | None:
    """The song's file and what the player needs, or None when the id isn't in the library."""
    if not appdata.has_library():
        return None
    with closing(appdata.open_db()) as db:
        row = db.execute("select path, format, length, rg_track_gain, rg_track_peak from items where id = ?",
                         (song_id,)).fetchone()
        if not row:
            return None
        lively = db.execute("select value from item_attributes where entity_id = ? and key = 'sound_lively'",
                            (song_id,)).fetchone()
    p = Path(appdata.as_text(row[0]))
    full = p if p.is_absolute() else appdata.output_dir(appdata.load_settings()) / p
    return Song(full, appdata.as_text(row[1]), float(row[2] or 0), _number(row[3]), _number(row[4]),
                _number(lively[0]) if lively else None)


def _number(v) -> float | None:
    try:
        f = float(appdata.as_text(v) if isinstance(v, bytes) else v)
    except (TypeError, ValueError):
        return None
    return f if f == f else None   # not NaN


def info(song: Song) -> bytes:
    return json.dumps({"len": round(song.length, 2), "gain": song.gain, "peak": song.peak,
                       "lively": song.lively, "conv": song.converted}).encode()


def convert(song: Song, start: float) -> subprocess.Popen:
    """ffmpeg turning the song into FLAC on its stdout from start seconds; the caller reads and ends it."""
    cmd = [str(appdata.FFMPEG), "-nostdin", "-loglevel", "error", "-ss", f"{start:.3f}", "-i", str(song.path),
           "-map", "0:a:0", "-vn", "-c:a", "flac", "-f", "flac", "pipe:1"]
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                            creationflags=core.NO_WINDOW)
