# sound_measuring.basic: the basic measurements of the whole song, measured with numpy (no audio library needed):
# tempo, loudness (energy), brightness, how clear the beat is, and a major/minor leaning (fields.BASIC). Used by
# sound_measuring.step, fed by the same 16 kHz whole-song stream listening uses (stream.read_song(meters=[Meter()])),
# so a song is decoded once. Meter keeps only a few numbers a frame, so an hour-long mix needs little memory.
#  - tempo: autocorrelation of the spectral flux finds the beat (60-200 BPM, a gentle pull toward 120), which gets
#    the period right but often the octave wrong (Basket Case read at 88, Heat Waves at 162). So the reading is folded
#    into 60-120 BPM and a small model decides whether the song is felt at that or at double (felt_double): the
#    folded tempo, how strongly the kick drum repeats at the faster tempo, how clear the beat is, the kick-to-snare
#    timing (a snare one felt beat after the kick) and onsets a second. Made and checked on 53 songs with known
#    tempos (dev/tempo-fix). That model was made on 45 s stretches and judges whole songs worse (intros, breaks
#    and outros blur its cues; made again on whole songs it was worse still: dev/tempo-fix/whole_song.py), so the
#    tempo is read in SECTION_S stretches every SECTION_STEP_S across the whole song and the sections vote
#    (sections within AGREE of each other back each other, weighted by how clear their beat is): 47 of 53 right,
#    against 48 for one 45 s stretch and 43 for the whole song read at once. pulse is the sections' average.
#  - energy: RMS loudness in dB. brightness: spectral centroid. pulse: how strong the beat's
#    autocorrelation peak is. modality: major minus minor key-profile correlation.
#  - The key itself isn't kept: its estimates were too unreliable to build on.
# Until VERSION 3 (2026-12-19) these came from 45 s a third of the way in, decoded separately at 22.05 kHz.
import numpy as np

from . import listen

VERSION = 3            # bump when these measurements change, so every song is measured again (2: the tempo's octave,
                       # 3: the whole song, from the listening stream)
SR = listen.SR         # 16 kHz: the listening stream's rate
N, HOP = 1488, 368     # 93 ms frames, 43.5 a second (as 2048/512 were at 22.05 kHz, so the tempo model carried over)
FPS = SR / HOP
WINDOW = np.hanning(N).astype(np.float32)
FREQS = np.fft.rfftfreq(N, 1 / SR)
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
KICK, SNARE = (30, 150), (150, 2500)   # Hz bands for the kick drum and the snare (with everything else in the middle)
IN_KICK = (FREQS >= KICK[0]) & (FREQS < KICK[1])
IN_SNARE = (FREQS >= SNARE[0]) & (FREQS < SNARE[1])
IN_NOTES = (FREQS > 55) & (FREQS < 2000)
NOTE_OF = np.round(12 * np.log2(FREQS[IN_NOTES] / 440) + 9).astype(int) % 12
MIN_SECONDS = 5
ONSET_GAP = 0.07                       # s between counted onsets
SECTION_S, SECTION_STEP_S = 45, 15     # the tempo is read in 45 s sections, one every 15 s
MAX_SECTIONS = 40                      # long mixes: this many sections, spread over the whole
AGREE = 0.04                           # sections within 4% of each other's tempo agree
# the octave model (dev/tempo-fix/with_style.py --export): features (log2 folded tempo, kick at the faster tempo,
# pulse, kick-to-snare timing, onsets a second) scaled by OCTAVE_MEAN/OCTAVE_SPREAD, then a logistic regression
OCTAVE_MEAN = np.array([6.371, 0.2841, 0.4534, 0.0074, 3.0756])
OCTAVE_SPREAD = np.array([0.2497, 0.1955, 0.1399, 0.1183, 0.6112])
OCTAVE_WEIGHTS = np.array([-1.6373, 0.7994, 0.7008, 1.1165, 0.6026])
OCTAVE_BIAS = 0.7746


def _autocorr(x: np.ndarray) -> np.ndarray:
    """Autocorrelation of the mean-removed series, 1 at lag 0 (through the FFT: a long song's flux is long)."""
    x = x - x.mean()
    size = 1 << (2 * len(x) - 1).bit_length()
    f = np.fft.rfft(x, size)
    ac = np.fft.irfft(f * np.conj(f), size)[:len(x)]
    return ac / (ac[0] or 1)


def _ac_near(ac: np.ndarray, lag: float) -> float:
    i = int(round(lag))
    return float(ac[max(1, i - 1):i + 2].max())


def _kick_to_snare(kick: np.ndarray, snare: np.ndarray, lag: float) -> float:
    """How well the snare follows the kick `lag` frames later (the best of lag-1..lag+1), -1..1."""
    def at(lag):
        i = int(round(lag))
        u, v = kick[:len(kick) - i - 1], snare[i:len(kick) - 1]
        return float(np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v) + 1e-9))
    return max(at(lag + d) for d in (-1, 0, 1))


def _onsets_per_second(flux: np.ndarray) -> float:
    thr, gap = flux.mean() + flux.std(), ONSET_GAP * FPS
    peaks = np.flatnonzero((flux[1:-1] > thr) & (flux[1:-1] >= flux[:-2]) & (flux[1:-1] >= flux[2:])) + 1
    last, n = -99, 0
    for k in peaks:
        if k - last > gap:
            n, last = n + 1, k
    return n / (len(flux) / FPS)


def fold(bpm: float) -> float:
    """The same tempo in 60-120 BPM (halved or doubled)."""
    while bpm >= 120:
        bpm /= 2
    while bpm < 60:
        bpm *= 2
    return bpm


def beat(flux: np.ndarray, kick: np.ndarray, snare: np.ndarray):
    """(folded tempo, pulse, the octave model's features) of a stretch of Meter.tracks()."""
    ac = _autocorr(flux)
    lags = np.arange(int(FPS * 60 / 200), int(FPS * 60 / 60) + 1)
    bpms = 60 * FPS / lags
    score = ac[lags] * np.exp(-0.5 * (np.log2(bpms / 120) / 0.9) ** 2)
    best = int(np.argmax(score))
    lag = float(lags[best])
    if 0 < best < len(lags) - 1:   # refine the peak
        a, b, c = ac[lags[best] - 1], ac[lags[best]], ac[lags[best] + 1]
        if a - 2 * b + c:
            lag += 0.5 * (a - c) / (a - 2 * b + c)
    pulse = round(float(ac[lags[best]]), 3)
    slow = fold(round(float(60 * FPS / lag), 1))
    lag_slow, lag_fast = FPS * 60 / slow, FPS * 60 / (2 * slow)
    kick_c, snare_c = kick - kick.mean(), snare - snare.mean()
    x = np.array([np.log2(slow), _ac_near(_autocorr(kick), lag_fast), pulse,
                  _kick_to_snare(kick_c, snare_c, lag_fast) - _kick_to_snare(kick_c, snare_c, lag_slow),
                  _onsets_per_second(flux)])
    return slow, pulse, x


def felt_double(x: np.ndarray) -> bool:
    """The octave model: is a beat with these features felt at double its folded tempo?"""
    return float((x - OCTAVE_MEAN) / OCTAVE_SPREAD @ OCTAVE_WEIGHTS + OCTAVE_BIAS) > 0


def sections(frames: int) -> list:
    """(first, end) frames of the stretches the tempo is read in: SECTION_S long, one every SECTION_STEP_S, the last
    ending at the song's end, at most MAX_SECTIONS spread evenly; a short song is one section."""
    size, step = int(SECTION_S * FPS), int(SECTION_STEP_S * FPS)
    if frames <= size:
        return [(0, frames)]
    starts = list(range(0, frames - size + 1, step))
    if starts[-1] != frames - size:
        starts.append(frames - size)
    if len(starts) > MAX_SECTIONS:
        starts = [starts[int(k)] for k in np.linspace(0, len(starts) - 1, MAX_SECTIONS)]
    return [(a, a + size) for a in starts]


def tempo(flux: np.ndarray, kick: np.ndarray, snare: np.ndarray):
    """(felt tempo, pulse) of a whole song's tracks: each section's tempo (beat + felt_double), the one most
    sections agree with (weighted by their pulse) wins; pulse = the sections' average."""
    bpms, pulses = [], []
    for a, b in sections(len(flux)):
        slow, pulse, x = beat(flux[a:b], kick[a:b], snare[a:b])
        bpms.append(2 * slow if felt_double(x) else slow)
        pulses.append(pulse)
    def backing(bpm):
        return sum(p for other, p in zip(bpms, pulses, strict=True) if abs(other - bpm) / bpm <= AGREE)
    return max(bpms, key=backing), round(float(np.mean(pulses)), 3)


class Meter:
    """The basic measurements of a song fed to it in blocks of 16 kHz mono float32 (feed), read at the end (result).
    Keeps per frame only the spectral flux (all, kick band, snare band); the rest are running sums."""

    def __init__(self):
        self._buf = np.zeros(0, np.float32)
        self._prev = None                  # the last frame's log spectrum, for the next block's first flux
        self._flux, self._kick, self._snare = [], [], []
        self.samples, self._square = 0, 0.0
        self._notes = np.zeros(int(IN_NOTES.sum()))
        self._centre, self._weight = 0.0, 0.0

    def feed(self, y: np.ndarray) -> None:
        y = np.asarray(y, np.float32)
        self.samples += len(y)
        self._square += float(np.dot(y, y.astype(np.float64)))
        buf = np.concatenate([self._buf, y])
        n = 0 if len(buf) < N else (len(buf) - N) // HOP + 1
        if n:
            mag = np.abs(np.fft.rfft(np.lib.stride_tricks.sliding_window_view(buf, N)[::HOP][:n] * WINDOW, axis=1))
            log = np.log1p(100 * mag)
            rise = np.maximum(0, np.diff(log if self._prev is None else np.vstack([self._prev, log]), axis=0))
            self._flux.append(rise.sum(axis=1))
            self._kick.append(rise[:, IN_KICK].sum(axis=1))
            self._snare.append(rise[:, IN_SNARE].sum(axis=1))
            self._prev = log[-1:]
            self._notes += (mag[:, IN_NOTES].astype(np.float64) ** 2).sum(axis=0)
            self._centre += float((mag * FREQS).sum())
            self._weight += float(mag.sum())
            buf = buf[n * HOP:]
        self._buf = buf

    def tracks(self):
        """The per-frame spectral flux so far: (all, kick band, snare band)."""
        return np.concatenate(self._flux), np.concatenate(self._kick), np.concatenate(self._snare)

    def result(self) -> dict:
        """The fields.BASIC numbers. ValueError for less than MIN_SECONDS of audio."""
        if self.samples < SR * MIN_SECONDS:
            raise ValueError(f"less than {MIN_SECONDS} seconds of audio")
        bpm, pulse = tempo(*self.tracks())
        rms = np.sqrt(self._square / self.samples)
        chroma = np.bincount(NOTE_OF, weights=self._notes, minlength=12)
        chroma = chroma / (chroma.max() or 1)
        major = max(np.corrcoef(chroma, np.roll(MAJOR, k))[0, 1] for k in range(12))
        minor = max(np.corrcoef(chroma, np.roll(MINOR, k))[0, 1] for k in range(12))
        return {"sound_bpm": round(bpm, 1), "sound_energy": round(20 * float(np.log10(rms + 1e-9)), 2),
                "sound_bright": round(self._centre / (self._weight or 1)),
                "sound_pulse": pulse, "sound_modality": round(float(major - minor), 3)}


def measure(y: np.ndarray) -> dict:
    """The fields.BASIC numbers for 16 kHz mono audio held in memory (tests, dev scripts)."""
    meter = Meter()
    meter.feed(y)
    return meter.result()
