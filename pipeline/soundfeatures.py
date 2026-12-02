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
# Listening (setting sound_listen, Preferences > Library, on by default): the same clip at 16 kHz
# goes through soundtags.py (YAMNet) for vocals, rapping, acoustic, electronic and dance scores and
# the top sounds heard (sound_vocal/speech/acoustic/electronic/dance, sound_heard), stamped
# separately in sound_heard_of, so switching it on doesn't re-measure the rest. A missing or broken
# model says "couldn't" once a run and the other measurements carry on.
# New songs are measured first; older unmeasured ones follow, at most MAX_PER_RUN a run
# (LISTEN_PER_RUN when listening, which takes about 1 s a song), so a big library gets measured over
# several downloads. A song is measured again when its file is replaced (the path or length
# changes). A song that can't be decoded prints a "couldn't measure" line and is skipped; the step
# only exits non-zero if it crashes.
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from beets import config
from beets.library import Library

import core
import soundtags

VERSION = 1            # bump when the measurements change, so every song is measured again
MAX_PER_RUN = 1000     # ~7 minutes at most per download
LISTEN_PER_RUN = 500   # with listening on: ~0.85 s a song more (4 threads), so about the same time
WORKERS = 4
SR, HOP, N = 22050, 512, 2048
FPS = SR / HOP
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
FIELDS = ("sound_bpm", "sound_energy", "sound_bright", "sound_pulse", "sound_modality")
STAMP = "sound_of"           # [version, path, length] the numbers belong to
HEARD_STAMP = "sound_heard_of"   # the same for soundtags' fields, with soundtags.VERSION


def decode(path: str, length: float, sr: int = SR) -> np.ndarray:
    start = max(0.0, (length or 0) * 0.3 - 5)
    out = subprocess.run([str(core.BIN / "ffmpeg.exe"), "-v", "error", "-ss", f"{start:.1f}", "-t", "45", "-i", path,
                          "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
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


def stamp(item, version: int = VERSION) -> str:
    return json.dumps([version, str(Path(item.path.decode() if isinstance(item.path, bytes) else item.path)), round(item.length or 0)])


def load_model():
    """soundtags' model, or None (said once) when it's missing or broken: the rest still gets measured."""
    try:
        return soundtags.Model()
    except Exception as e:   # noqa: BLE001 - a bad model file mustn't stop the other measurements
        print(f"  sound: couldn't load the listening model ({str(e)[:120]}); vocals and instruments not measured this time",
              flush=True)
        return None


def why(err: Exception) -> str:
    if isinstance(err, subprocess.CalledProcessError):
        return (err.stderr.decode(errors="replace").strip().splitlines() or ["ffmpeg failed"])[-1]
    return str(err)


def main():
    config.read()
    if len(sys.argv) > 1:
        config.set_file(sys.argv[1])
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())
    model = load_model() if core.load_settings()["sound_listen"] else None
    needs_basic = lambda i: i.get(STAMP) != stamp(i)
    needs_heard = lambda i: model is not None and i.get(HEARD_STAMP) != stamp(i, soundtags.VERSION)
    todo = sorted((i for i in lib.items() if needs_basic(i) or needs_heard(i)), key=lambda i: -(i.added or 0))
    cap = LISTEN_PER_RUN if model is not None else MAX_PER_RUN
    later = max(0, len(todo) - cap)
    todo = todo[:cap]

    def work(item):
        path = item.path.decode() if isinstance(item.path, bytes) else item.path
        length = float(item.length or 0)
        found, errors = {}, []
        if needs_basic(item):
            try:
                found.update(measure(decode(path, length)))
                found[STAMP] = stamp(item)
            except Exception as e:   # noqa: BLE001 - one bad file mustn't stop the rest
                errors.append(why(e))
        if needs_heard(item) and not errors:
            try:
                found.update(model.listen(decode(path, length, soundtags.SR)))
                found[HEARD_STAMP] = stamp(item, soundtags.VERSION)
            except Exception as e:   # noqa: BLE001
                errors.append(why(e))
        return item, found, errors

    done = 0
    with ThreadPoolExecutor(WORKERS) as pool:
        for item, found, errors in pool.map(work, todo):
            for err in errors:
                print(f"  sound: couldn't measure ({err[:120]}) - {item.artist} - {item.title}", flush=True)
            if not found:
                continue
            for k, v in found.items():
                item[k] = v
            item.store()   # library only: nothing is written into the file
            done += 1
            if done % 25 == 0:
                print(f"  sound: measured {done} of {len(todo)}", flush=True)
    print(f"  sound: measured {done} song{'' if done == 1 else 's'}"
          + (f", {later} more next time" if later else ""), flush=True)


if __name__ == "__main__":
    main()
