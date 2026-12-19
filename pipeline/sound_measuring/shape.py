# sound_measuring.shape: each song's shape, its "barcode". Fed by the same 16 kHz whole-song stream as the basic
# measurements and listening (stream.read_song(meters=[...])), so it adds no decode of its own. Used by
# sound_measuring.step (measuring) and app.pyw (Api.song_shapes, the pictures).
#  - The song is cut into SLICES equal slices (a short song repeats frames so every slice is filled). Each slice keeps
#    3 bytes: the notes playing as a direction on the circle of fifths (related keys get neighbouring colours), how
#    clearly one direction leads, and the loudness (QUIET_DB..LOUD_DB). Drawn left to right it shows the song's
#    sections; an album's strips stacked make a striped flag. The note colours are for the picture only: per slice
#    they're too noisy to build tools on (the single-key estimate was dropped as unreliable for the same reason).
#  - From the loudness per slice: the fields.SHAPE numbers the playlist tools use (fields.py says what each means).
#  - The strips (480 bytes a song) live in their own file, barcodes.db next to library.db: at a million songs they'd
#    be ~480 MB, too much for library.db. The library keeps only the summary numbers and the fields.SHAPE_STAMP.
#    barcodes.db is derived data: a song whose strip is missing is measured again by the next run (step.py). The
#    step writes it next to the library it measures (a sandbox's own), the app reads the one next to its library.
# Made from the Visual Gallery prototype (dev/visual-gallery/barcodes.py, 2026-12-02); plan: dev/barcodes-plan.md.
import base64
import sqlite3
from contextlib import closing, contextmanager

import numpy as np

import core
from app_backend import appdata

from . import fields, listen

VERSION = 1             # bump when the strip or the shape numbers change, so every song is measured again
SR = listen.SR
FRAME = 4096            # 0.256 s frames, side by side
SLICES = 160
LOW_HZ, HIGH_HZ = 55, 2000          # the notes' band
QUIET_DB, LOUD_DB = -42.0, -8.0     # loudness byte 0 and 255
FLOOR_DB = -60.0                    # silence counts as this in the shape numbers (not -inf)
CLARITY_GAIN = 3                    # a chroma leaning this much in one direction is fully clear
LIVELY_PART = 5                     # the liveliest part = the loudest 1/5 of the song
EDGE_PART = 10                      # intro / outro = the first / last 1/10
DB_NAME = "barcodes.db"
DB = core.PIPELINE / DB_NAME        # the app's, next to its library.db
_FREQS = np.fft.rfftfreq(FRAME, 1 / SR)
_BAND = (_FREQS >= LOW_HZ) & (_FREQS <= HIGH_HZ)
_PITCH = (np.round(12 * np.log2(_FREQS[_BAND] / 440.0)).astype(int) + 9) % 12   # C = 0
_TO_PITCH = np.eye(12)[_PITCH]                                                   # bins -> 12 notes
_ANGLE = np.radians(((np.arange(12) * 7) % 12) * 30)                             # C, G, D … around the circle
_WINDOW = np.hanning(FRAME).astype(np.float32)


class Meter:
    """A song's barcode and shape numbers from 16 kHz mono float32 fed in blocks (feed), read at the end (result).
    Keeps per frame only its power and 12 note strengths."""

    def __init__(self):
        self._buf = np.zeros(0, np.float32)
        self._power, self._notes = [], []

    def feed(self, y: np.ndarray) -> None:
        buf = np.concatenate([self._buf, np.asarray(y, np.float32)])
        n = len(buf) // FRAME
        if n:
            frames = buf[:n * FRAME].reshape(n, FRAME)
            self._power.append((frames.astype(np.float64) ** 2).mean(axis=1))
            spec = np.abs(np.fft.rfft(frames * _WINDOW, axis=1))[:, _BAND].astype(np.float64) ** 2
            self._notes.append(spec @ _TO_PITCH)
            buf = buf[n * FRAME:]
        self._buf = buf

    def result(self) -> tuple[bytes, dict]:
        """(the strip: SLICES x [hue, clarity, loudness] bytes, the fields.SHAPE numbers). ValueError when the song
        is shorter than one frame."""
        if not self._power:
            raise ValueError("too short for a barcode")
        power, notes = np.concatenate(self._power), np.vstack(self._notes)
        n = len(power)
        edges = np.linspace(0, n, SLICES + 1)
        strip, db = bytearray(), np.empty(SLICES)
        for k in range(SLICES):
            a = min(int(edges[k]), n - 1)
            b = max(a + 1, min(int(edges[k + 1]), n))
            db[k] = 10 * np.log10(max(float(power[a:b].mean()), 1e-12))
            chroma = notes[a:b].sum(axis=0)
            total = chroma.sum()
            if total > 0:
                chroma = chroma / total
                x, y = (chroma * np.cos(_ANGLE)).sum(), (chroma * np.sin(_ANGLE)).sum()
                hue, clarity = (np.degrees(np.arctan2(y, x)) + 360) % 360, min(1.0, float(np.hypot(x, y)) * CLARITY_GAIN)
            else:
                hue, clarity = 0.0, 0.0
            loud = min(1.0, max(0.0, (db[k] - QUIET_DB) / (LOUD_DB - QUIET_DB)))
            strip += bytes([int(hue / 360 * 255) % 256, int(clarity * 255), int(loud * 255)])
        return bytes(strip), summary(db)


def summary(db: np.ndarray) -> dict:
    """The fields.SHAPE numbers from the loudness of each slice (dB), smoothed over its neighbours."""
    db = np.maximum(db, FLOOR_DB)
    smooth = np.convolve(np.pad(db, 1, mode="edge"), np.ones(3) / 3, mode="valid")
    third, edge, part = len(smooth) // 3, max(1, len(smooth) // EDGE_PART), max(1, len(smooth) // LIVELY_PART)
    middle = float(np.median(smooth))
    run = np.convolve(smooth, np.ones(part), mode="valid")
    return {fields.SHAPE_SWING: round(float(smooth.std()), 2),
            fields.SHAPE_BUILD: round(float(smooth[-third:].mean() - smooth[:third].mean()), 2),
            fields.SHAPE_RANGE: round(float(np.percentile(smooth, 95) - np.percentile(smooth, 10)), 2),
            fields.SHAPE_INTRO: round(float(smooth[:edge].mean()) - middle, 2),
            fields.SHAPE_OUTRO: round(float(smooth[-edge:].mean()) - middle, 2),
            fields.SHAPE_LIVELY: round(int(np.argmax(run)) / len(smooth), 3)}


@contextmanager
def store(path=None):
    """barcodes.db (`path`, else DB) for writing, made when missing; commits when the block ends."""
    with closing(sqlite3.connect(path or DB)) as db:
        db.execute("create table if not exists shapes (id integer primary key, stamp text not null, strip blob not null)")
        yield db
        db.commit()


def save(db, song_id: int, stamp: str, strip: bytes) -> None:
    """A song's strip with the fields.SHAPE_STAMP it was measured under (path and length included)."""
    db.execute("insert or replace into shapes (id, stamp, strip) values (?, ?, ?)", (song_id, stamp, strip))
    db.commit()


def stored(db) -> dict:
    """{id: stamp} of every strip kept."""
    return dict(db.execute("select id, stamp from shapes"))


def keep_only(db, ids: set) -> None:
    """Drops the strips of songs no longer in the library."""
    gone = set(stored(db)) - set(ids)
    db.executemany("delete from shapes where id = ?", [(i,) for i in gone])


def strips(ids) -> dict:
    """{id: base64 strip} for the songs whose strip was measured from them: its stamp is the library's
    fields.SHAPE_STAMP for that id (another library.db, a restore or a replaced file never shows a strip that
    isn't theirs). Read-only; {} without barcodes.db or a library."""
    if not DB.exists() or not appdata.has_library():
        return {}
    out, ids = {}, [int(i) for i in ids]
    with closing(appdata.open_db()) as lib, closing(sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True)) as db:
        for a in range(0, len(ids), 900):   # sqlite takes at most 999 values in one query
            part, marks = ids[a:a + 900], ",".join("?" * len(ids[a:a + 900]))
            now = {i: appdata.as_text(v) for i, v in lib.execute(
                f"select entity_id, value from item_attributes where key = ? and entity_id in ({marks})", [fields.SHAPE_STAMP, *part])}
            for i, stamp, strip in db.execute(f"select id, stamp, strip from shapes where id in ({marks})", part):
                if now.get(i) == stamp:
                    out[i] = base64.b64encode(strip).decode()
    return out
