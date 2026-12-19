# sound_measuring.stream: decodes a whole song at 16 kHz in a stream (ffmpeg into a pipe, read in blocks) and keeps
# only what listening needs: the 0.975 s clips listen.patch_starts picks, plus the whole song's
# distortion (fields.FLAT: spectral flatness 100-7500 Hz) and sub-bass (fields.SUB: share of the power
# under 60 Hz) summed on the way. The same blocks feed the meters given (meters=: basic.Meter, shape.Meter), so
# every measurement shares one decode. An hour-long mix needs no more memory than a short song. Used by
# sound_measuring.step; read-only on the files.
import subprocess
import tempfile
from dataclasses import dataclass, field

import numpy as np

import core

from . import listen

BLOCK = 1 << 16                    # samples read from ffmpeg at a time (~4 s)
PLAN_MARGIN_S = 2.0                # clips are planned this far past beets' length (it can be a hair short); past the end they're left out
UNKNOWN_MAX_S = 1800               # a song whose length beets doesn't know: read at most this much
FLAT_WIN, FLAT_HOP = 2048, 2976    # distortion/sub-bass frames: 0.13 s every 0.19 s
FLAT_BAND = (100.0, 7500.0)
SUB_HZ = 60.0
_FREQS = np.fft.rfftfreq(FLAT_WIN, 1 / listen.SR)
_IN_BAND = (_FREQS > FLAT_BAND[0]) & (_FREQS < FLAT_BAND[1])
_HANN = np.hanning(FLAT_WIN).astype(np.float32)


@dataclass
class Song:
    """What read_song keeps of a song: the clips to listen to and the whole-song distortion/sub-bass sums."""
    starts: np.ndarray
    meters: tuple = ()      # fed every block (basic.Meter, shape.Meter)
    listening: bool = True  # False: only feed the meters (no clips, distortion or sub-bass)
    clips: list = field(default_factory=list)
    flat_sum: float = 0.0
    frames: int = 0
    power: np.ndarray = field(default_factory=lambda: np.zeros(len(_FREQS)))
    _buf: np.ndarray = field(default_factory=lambda: np.zeros(0, np.float32))
    _at: int = 0            # the song's sample number of _buf[0]
    _next: int = 0          # the next distortion frame's first sample
    _k: int = 0             # the next clip in starts

    def feed(self, y: np.ndarray) -> None:
        for meter in self.meters:
            meter.feed(y)
        if not self.listening:
            return
        self._buf = np.concatenate([self._buf, y])
        end = self._at + len(self._buf)
        while self._k < len(self.starts) and self.starts[self._k] + listen.CLIP <= end:
            s = int(self.starts[self._k]) - self._at
            self.clips.append(self._buf[s:s + listen.CLIP].copy())
            self._k += 1
        n = 0 if self._next + FLAT_WIN > end else (end - FLAT_WIN - self._next) // FLAT_HOP + 1
        if n:
            offs = self._next - self._at + np.arange(n) * FLAT_HOP
            p = np.abs(np.fft.rfft(self._buf[offs[:, None] + np.arange(FLAT_WIN)] * _HANN, axis=1)).astype(np.float64) ** 2
            self.power += p.sum(axis=0)
            band = p[:, _IN_BAND] + 1e-20
            self.flat_sum += float((np.exp(np.log(band).mean(axis=1)) / band.mean(axis=1)).sum())
            self.frames += n
            self._next += n * FLAT_HOP
        upto = min(int(self.starts[self._k]) if self._k < len(self.starts) else end, self._next)
        drop = max(0, min(upto - self._at, len(self._buf)))
        self._buf, self._at = self._buf[drop:], self._at + drop

    @property
    def flatness(self) -> float:
        return self.flat_sum / self.frames if self.frames else 0.0

    @property
    def sub_bass(self) -> float:
        total = float(self.power.sum())
        return float(self.power[_FREQS < SUB_HZ].sum()) / total if total > 0 else 0.0


def read_song(path: str, length: float, block: int = BLOCK, clips: bool = True, meters=()) -> Song:
    """Decodes the whole song at 16 kHz in a stream: the clips to listen to (planned from beets' length;
    clips past the real end are left out) and the whole-song distortion and sub-bass, feeding `meters` (basic.Meter,
    shape.Meter) on the way. clips=False: only the meters (listening isn't due). RuntimeError with ffmpeg's message when it can't decode."""
    def plan(samples: int) -> np.ndarray:
        return listen.patch_starts(samples) if clips else np.zeros(0, np.int64)

    known = bool(length and length > 0)
    cmd = [str(core.BIN / "ffmpeg.exe"), "-v", "error", "-nostdin", *([] if known else ["-t", str(UNKNOWN_MAX_S)]),
           "-i", path, "-ac", "1", "-ar", str(listen.SR), "-f", "f32le", "-"]
    with tempfile.TemporaryFile() as err:   # a full stderr pipe could stall ffmpeg, so its messages go to a file
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err, creationflags=core.NO_WINDOW)
        try:
            if known:
                song = Song(plan(int((length + PLAN_MARGIN_S) * listen.SR)), tuple(meters), clips)
                rest = b""
                while chunk := proc.stdout.read(block * 4):
                    chunk = rest + chunk
                    cut = len(chunk) - len(chunk) % 4
                    song.feed(np.frombuffer(chunk[:cut], np.float32))
                    rest = chunk[cut:]
            else:
                data = proc.stdout.read()
                y = np.frombuffer(data[:len(data) - len(data) % 4], np.float32)
                song = Song(plan(len(y)), tuple(meters), clips)
                for a in range(0, len(y), block):   # in blocks, like a known length: no huge spectrum at once
                    song.feed(y[a:a + block])
        except BaseException:
            proc.kill()
            raise
        finally:
            proc.stdout.close()
            code = proc.wait()
        if code:
            err.seek(0)
            said = err.read().decode(errors="replace").strip().splitlines()
            raise RuntimeError(said[-1] if said else f"ffmpeg stopped ({code})")
    return song
