# sound_measuring.basic: the basic measurements, from 45 seconds starting about a third of the way into the song,
# measured with numpy (no audio library needed): tempo, loudness (energy), brightness, how clear the beat
# is, and a major/minor leaning (fields.BASIC). Used by sound_measuring.step.
#  - tempo: autocorrelation of the spectral flux finds the beat (60-200 BPM, a gentle pull toward 120), which gets
#    the period right but often the octave wrong (Basket Case read at 88, Heat Waves at 162). So the reading is folded
#    into 60-120 BPM and a small model decides whether the song is felt at that or at double (_felt_double): the
#    folded tempo, how strongly the kick drum repeats at the faster tempo, how clear the beat is, the kick-to-snare
#    timing (a snare one felt beat after the kick) and onsets a second. Made and checked on 53 songs with known
#    tempos (dev/tempo-fix: 47 of 53 right held out, against 40 for the reading alone).
#  - energy: RMS loudness in dB. brightness: spectral centroid. pulse: how strong the beat's
#    autocorrelation peak is. modality: major minus minor key-profile correlation.
#  - The key itself isn't kept: its estimates were too unreliable to build on.
import subprocess

import numpy as np

import core

VERSION = 2            # bump when these measurements change, so every song is measured again (2: the tempo's octave)
SR, HOP, N = 22050, 512, 2048
FPS = SR / HOP
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
KICK, SNARE = (30, 150), (150, 2500)   # Hz bands for the kick drum and the snare (with everything else in the middle)
ONSET_GAP = 0.07                       # s between counted onsets
# the octave model (dev/tempo-fix/with_style.py --export): features (log2 folded tempo, kick at the faster tempo,
# pulse, kick-to-snare timing, onsets a second) scaled by OCTAVE_MEAN/OCTAVE_SPREAD, then a logistic regression
OCTAVE_MEAN = np.array([6.371, 0.2841, 0.4534, 0.0074, 3.0756])
OCTAVE_SPREAD = np.array([0.2497, 0.1955, 0.1399, 0.1183, 0.6112])
OCTAVE_WEIGHTS = np.array([-1.6373, 0.7994, 0.7008, 1.1165, 0.6026])
OCTAVE_BIAS = 0.7746


def decode(path: str, length: float, sr: int = SR) -> np.ndarray:
    """45 s of the song from about 30% in, mono float32."""
    start = max(0.0, (length or 0) * 0.3 - 5)
    out = subprocess.run([str(core.BIN / "ffmpeg.exe"), "-v", "error", "-ss", f"{start:.1f}", "-t", "45", "-i", path,
                          "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                         capture_output=True, check=True, creationflags=core.NO_WINDOW).stdout
    return np.frombuffer(out, dtype=np.float32)


def _flux(mag: np.ndarray, band: np.ndarray) -> np.ndarray:
    return np.maximum(0, np.diff(np.log1p(100 * mag[:, band]), axis=0)).sum(axis=1)


def _autocorr(flux: np.ndarray) -> np.ndarray:
    flux = flux - flux.mean()
    ac = np.correlate(flux, flux, "full")[len(flux) - 1:]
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
    thr, last, n = flux.mean() + flux.std(), -99, 0
    for k in range(1, len(flux) - 1):
        if flux[k] > thr and flux[k] >= flux[k - 1] and flux[k] >= flux[k + 1] and k - last > ONSET_GAP * FPS:
            n, last = n + 1, k
    return n / (len(flux) / FPS)


def fold(bpm: float) -> float:
    """The same tempo in 60-120 BPM (halved or doubled)."""
    while bpm >= 120:
        bpm /= 2
    while bpm < 60:
        bpm *= 2
    return bpm


def _felt_double(slow: float, mag: np.ndarray, freqs: np.ndarray, flux: np.ndarray, pulse: float) -> bool:
    """Is a song whose beat folds to `slow` (60-120 BPM) felt at double that? (the octave model, top of the file)"""
    lag_slow, lag_fast = FPS * 60 / slow, FPS * 60 / (2 * slow)
    kick = _flux(mag, (freqs >= KICK[0]) & (freqs < KICK[1]))
    snare = _flux(mag, (freqs >= SNARE[0]) & (freqs < SNARE[1]))
    kick_c, snare_c = kick - kick.mean(), snare - snare.mean()
    x = np.array([np.log2(slow), _ac_near(_autocorr(kick), lag_fast), pulse,
                  _kick_to_snare(kick_c, snare_c, lag_fast) - _kick_to_snare(kick_c, snare_c, lag_slow), _onsets_per_second(flux)])
    return float((x - OCTAVE_MEAN) / OCTAVE_SPREAD @ OCTAVE_WEIGHTS + OCTAVE_BIAS) > 0


def measure(y: np.ndarray) -> dict:
    """The fields.BASIC numbers for decode()'s audio."""
    if len(y) < SR * 5:
        raise ValueError("less than 5 seconds of audio")
    frames = np.lib.stride_tricks.sliding_window_view(y, N)[::HOP] * np.hanning(N)
    mag = np.abs(np.fft.rfft(frames, axis=1))
    freqs = np.fft.rfftfreq(N, 1 / SR)
    flux = _flux(mag, np.ones(len(freqs), bool))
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
    slow = fold(round(60 * FPS / lag, 1))
    bpm = 2 * slow if _felt_double(slow, mag, freqs, flux, pulse) else slow
    rms = float(np.sqrt(np.mean(y ** 2)))
    band = (freqs > 55) & (freqs < 2000)
    pcs = np.round(12 * np.log2(freqs[band] / 440) + 9).astype(int) % 12
    chroma = np.bincount(pcs, weights=(mag[:, band] ** 2).sum(axis=0), minlength=12)
    chroma = chroma / (chroma.max() or 1)
    major = max(np.corrcoef(chroma, np.roll(MAJOR, k))[0, 1] for k in range(12))
    minor = max(np.corrcoef(chroma, np.roll(MINOR, k))[0, 1] for k in range(12))
    return {"sound_bpm": round(bpm, 1), "sound_energy": round(20 * float(np.log10(rms + 1e-9)), 2),
            "sound_bright": round(float((mag * freqs).sum() / (mag.sum() or 1))),
            "sound_pulse": pulse, "sound_modality": round(float(major - minor), 3)}
