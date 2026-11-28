# Measures how each song sounds, for the Playlist Builder: tempo, loudness (energy), brightness,
# how clear the beat is, and a major/minor leaning. Runs after fillgenres.py on every download.
#
#   python soundfeatures.py <run-config.yaml>
#
# Reads 45 seconds from about a third of the way into the song with ffmpeg and measures it with
# numpy (no audio library needed). Read-only on the files: the numbers are kept in the library
# only (beets flexible attributes sound_*), never written into the files.
#  - tempo: autocorrelation of the spectral flux, lags for 60-200 BPM with a gentle pull toward
#    120 BPM. It sometimes reads double or half speed, so the builder only uses it in ranges.
#  - energy: RMS loudness in dB. brightness: spectral centroid. pulse: how strong the beat's
#    autocorrelation peak is. modality: major minus minor key-profile correlation.
#  - The key itself isn't kept: its estimates were too unreliable to build on.
# New songs are measured first; older unmeasured ones follow, at most MAX_PER_RUN a run, so a
# big library gets measured over several downloads. A song is measured again when its file is
# replaced (the path or length changes). A song that can't be decoded prints a "couldn't measure"
# line and is skipped; the step only exits non-zero if it crashes.
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from beets import config
from beets.library import Library

import core

VERSION = 1            # bump when the measurements change, so every song is measured again
MAX_PER_RUN = 1000     # ~7 minutes at most per download
WORKERS = 4
SR, HOP, N = 22050, 512, 2048
FPS = SR / HOP
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
FIELDS = ("sound_bpm", "sound_energy", "sound_bright", "sound_pulse", "sound_modality")
STAMP = "sound_of"     # [version, path, length] the numbers belong to


def decode(path: str, length: float) -> np.ndarray:
    start = max(0.0, (length or 0) * 0.3 - 5)
    out = subprocess.run([str(core.BIN / "ffmpeg.exe"), "-v", "error", "-ss", f"{start:.1f}", "-t", "45", "-i", path,
                          "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True, creationflags=core.NO_WINDOW).stdout
    return np.frombuffer(out, dtype=np.float32)


def measure(y: np.ndarray) -> dict:
    if len(y) < SR * 5:
        raise ValueError("less than 5 seconds of audio")
    frames = np.lib.stride_tricks.sliding_window_view(y, N)[::HOP] * np.hanning(N)
    mag = np.abs(np.fft.rfft(frames, axis=1))
    freqs = np.fft.rfftfreq(N, 1 / SR)
    flux = np.maximum(0, np.diff(np.log1p(100 * mag), axis=0)).sum(axis=1)
    flux = flux - flux.mean()
    ac = np.correlate(flux, flux, "full")[len(flux) - 1:]
    ac = ac / (ac[0] or 1)
    lags = np.arange(int(FPS * 60 / 200), int(FPS * 60 / 60) + 1)
    bpms = 60 * FPS / lags
    score = ac[lags] * np.exp(-0.5 * (np.log2(bpms / 120) / 0.9) ** 2)
    best = int(np.argmax(score))
    lag = float(lags[best])
    if 0 < best < len(lags) - 1:   # refine the peak
        a, b, c = ac[lags[best] - 1], ac[lags[best]], ac[lags[best] + 1]
        if a - 2 * b + c:
            lag += 0.5 * (a - c) / (a - 2 * b + c)
    rms = float(np.sqrt(np.mean(y ** 2)))
    band = (freqs > 55) & (freqs < 2000)
    pcs = np.round(12 * np.log2(freqs[band] / 440) + 9).astype(int) % 12
    chroma = np.bincount(pcs, weights=(mag[:, band] ** 2).sum(axis=0), minlength=12)
    chroma = chroma / (chroma.max() or 1)
    major = max(np.corrcoef(chroma, np.roll(MAJOR, k))[0, 1] for k in range(12))
    minor = max(np.corrcoef(chroma, np.roll(MINOR, k))[0, 1] for k in range(12))
    return {"sound_bpm": round(60 * FPS / lag, 1), "sound_energy": round(20 * float(np.log10(rms + 1e-9)), 2),
            "sound_bright": round(float((mag * freqs).sum() / (mag.sum() or 1))),
            "sound_pulse": round(float(ac[lags[best]]), 3), "sound_modality": round(float(major - minor), 3)}


def stamp(item) -> str:
    return json.dumps([VERSION, str(Path(item.path.decode() if isinstance(item.path, bytes) else item.path)), round(item.length or 0)])


def main():
    config.read()
    if len(sys.argv) > 1:
        config.set_file(sys.argv[1])
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())
    todo = sorted((i for i in lib.items() if i.get(STAMP) != stamp(i)), key=lambda i: -(i.added or 0))
    later = max(0, len(todo) - MAX_PER_RUN)
    todo = todo[:MAX_PER_RUN]

    def work(item):
        path = item.path.decode() if isinstance(item.path, bytes) else item.path
        try:
            return item, measure(decode(path, float(item.length or 0))), None
        except Exception as e:   # noqa: BLE001 - one bad file mustn't stop the rest
            return item, None, e

    done = 0
    with ThreadPoolExecutor(WORKERS) as pool:
        for item, found, err in pool.map(work, todo):
            if err is not None:
                why = (err.stderr.decode(errors="replace").strip().splitlines() or ["ffmpeg failed"])[-1] \
                    if isinstance(err, subprocess.CalledProcessError) else str(err)
                print(f"  sound: couldn't measure ({why[:120]}) - {item.artist} - {item.title}", flush=True)
                continue
            for k, v in found.items():
                item[k] = v
            item[STAMP] = stamp(item)
            item.store()   # library only: nothing is written into the file
            done += 1
            if done % 25 == 0:
                print(f"  sound: measured {done} of {len(todo)}", flush=True)
    print(f"  sound: measured {done} song{'' if done == 1 else 's'}"
          + (f", {later} more next time" if later else ""), flush=True)


if __name__ == "__main__":
    main()
