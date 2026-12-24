# step.py's worker setup: one measuring thread per logical CPU (capped), and numpy's own
# maths threads turned off so the workers don't overbook the CPU (4 workers x 4 OpenBLAS threads made
# the step no faster than one at a time on a 2-core/4-thread i7, and crashed whole-song listening).
import json
import os
import subprocess

import numpy as np
import pytest

from sound_measuring import listen, step, stream
from conftest import PIPELINE

FFMPEG = PIPELINE / "bin" / "ffmpeg.exe"
needs_ffmpeg = pytest.mark.skipif(not FFMPEG.exists(), reason="needs the bundled ffmpeg")


@pytest.mark.parametrize("cpus, expected", [
    (None, 1),    # os.cpu_count() can't tell: one at a time is always safe
    (1, 1),
    (2, 2),
    (4, 4),       # a 2-core/4-thread laptop: 4 was fastest
    (8, 8),
    (32, step.MAX_WORKERS),   # big desktops: capped, so memory and the window stay fine
])
def test_workers_follow_the_cpu(cpus, expected):
    assert step.workers(cpus) == expected


def test_cap_is_sane():
    assert 4 <= step.MAX_WORKERS <= 16


def test_numpy_runs_one_thread_per_worker():
    assert os.environ.get("OPENBLAS_NUM_THREADS") == "1"


# ---- who gets heard when: a download hears new and changed songs; Listen Again (--upgrade) the older
# versions; --all every song ----
def _stamp(version, path="C:/m/a.m4a", length=200):
    return json.dumps([version, path, length])


@pytest.mark.parametrize("have, mode, due", [
    (None, "new", True),                                  # never heard
    ("", "new", True),
    ("not json", "new", True),
    (_stamp(2), "new", False),                            # heard by this version
    (_stamp(1), "new", False),                            # older version: waits for Listen Again
    (_stamp(1, path="C:/m/b.m4a"), "new", True),          # the file moved or was replaced
    (_stamp(1, length=201), "new", True),
    (_stamp(1), "upgrade", True),
    (_stamp(2), "upgrade", False),
    (None, "upgrade", True),
    (_stamp(2), "all", True),
])
def test_heard_due(have, mode, due):
    assert step.heard_due(have, _stamp(2), mode) is due


def test_mode_from_arguments():
    assert step.mode_from(["run-config.yaml"]) == "new"
    assert step.mode_from(["run-config.yaml", "--upgrade"]) == "upgrade"
    assert step.mode_from(["run-config.yaml", "--all"]) == "all"


# ---- reading a whole song in a stream: the chosen clips, distortion and sub-bass ----
def _make(folder, name, source, seconds):
    path = folder / name
    subprocess.run([str(FFMPEG), "-loglevel", "error", "-f", "lavfi", "-i", source, "-t", str(seconds), "-ac", "1",
                    "-ar", "16000", "-c:a", "pcm_f32le", str(path)], check=True, capture_output=True)
    return path


def _full(path):
    out = subprocess.run([str(FFMPEG), "-v", "error", "-i", str(path), "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(out, np.float32)


@needs_ffmpeg
def test_stream_gives_the_same_clips_as_a_full_decode(tmp_path):
    p = _make(tmp_path, "noise.wav", "anoisesrc=r=16000:a=0.3:seed=5", 30)
    y = _full(p)
    want = [y[s:s + listen.CLIP] for s in listen.patch_starts(len(y))]
    for block in (stream.BLOCK, 1000, 15361):      # block edges land everywhere
        song = stream.read_song(str(p), 30.0, block=block)
        assert len(song.clips) == len(want) == 8
        assert all(np.array_equal(a, b) for a, b in zip(song.clips, want, strict=True))


@needs_ffmpeg
def test_unknown_length_still_reads_the_song(tmp_path):
    p = _make(tmp_path, "noise.wav", "anoisesrc=r=16000:a=0.3:seed=5", 30)
    known, unknown = stream.read_song(str(p), 30.0), stream.read_song(str(p), 0)
    assert len(unknown.clips) == len(known.clips)
    assert unknown.flatness == pytest.approx(known.flatness) and unknown.sub_bass == pytest.approx(known.sub_bass)


@needs_ffmpeg
def test_noise_is_flatter_than_a_tone(tmp_path):
    noise = stream.read_song(str(_make(tmp_path, "n.wav", "anoisesrc=r=16000:a=0.3", 10)), 10.0)
    tone = stream.read_song(str(_make(tmp_path, "t.wav", "sine=frequency=440:sample_rate=16000", 10)), 10.0)
    assert noise.flatness > 0.5 > 0.05 > tone.flatness


@needs_ffmpeg
def test_sub_bass_share(tmp_path):
    low = stream.read_song(str(_make(tmp_path, "low.wav", "sine=frequency=40:sample_rate=16000", 10)), 10.0)
    high = stream.read_song(str(_make(tmp_path, "high.wav", "sine=frequency=1000:sample_rate=16000", 10)), 10.0)
    assert low.sub_bass > 0.9
    assert high.sub_bass < 0.01


@needs_ffmpeg
def test_a_song_longer_than_its_tag_says_is_fine_and_shorter_drops_missing_clips(tmp_path):
    p = _make(tmp_path, "noise.wav", "anoisesrc=r=16000:a=0.3:seed=5", 20)
    planned = int((10 + stream.PLAN_MARGIN_S) * 16000)
    assert len(stream.read_song(str(p), 10.0).clips) == len(listen.patch_starts(planned))
    assert len(stream.read_song(str(p), 40.0).clips) == len(listen.patch_starts(20 * 16000))


@needs_ffmpeg
def test_a_tag_a_hair_short_still_hears_the_last_patch(tmp_path):
    # 59 s of audio tagged 58 s: the 16th patch (it starts at 57.6 s) would be lost without the planning margin
    p = _make(tmp_path, "noise.wav", "anoisesrc=r=16000:a=0.3:seed=5", 59)
    full = listen.patch_starts(len(_full(p)))
    assert len(full) == 16 and len(listen.patch_starts(58 * 16000)) == 15
    assert len(stream.read_song(str(p), 58.0).clips) == 16


@needs_ffmpeg
def test_a_missing_file_says_what_ffmpeg_said(tmp_path):
    with pytest.raises(RuntimeError) as e:
        stream.read_song(str(tmp_path / "gone.m4a"), 100.0)
    assert str(e.value)


@needs_ffmpeg
def test_unknown_length_is_measured_in_blocks_too(tmp_path):
    p = _make(tmp_path, "noise.wav", "anoisesrc=r=16000:a=0.3:seed=5", 30)
    whole = stream.read_song(str(p), 0)
    small = stream.read_song(str(p), 0, block=777)
    assert len(small.clips) == len(whole.clips) and small.frames == whole.frames
    assert small.flatness == pytest.approx(whole.flatness)


# ---- the basic measurements (sound_measuring.basic.measure) ----
def _clicks(bpm, seconds=20, level=0.5, sr=None):
    from sound_measuring import basic
    sr = sr or basic.SR
    y = np.zeros(int(seconds * sr), np.float32)
    every = int(sr * 60 / bpm)
    for start in range(0, len(y) - 200, every):
        y[start:start + 200] = level * np.hanning(200)
    return y


def test_basic_reads_the_tempo_of_a_click_track():
    from sound_measuring import basic
    m = basic.measure(_clicks(120))
    assert 115 <= m["sound_bpm"] <= 125
    assert m["sound_pulse"] > 0.3                            # a click track has a very clear beat
    assert set(m) == set(("sound_bpm", "sound_energy", "sound_bright", "sound_pulse", "sound_modality"))


def _drums(bpm, hats=False, seconds=24):
    """A rock beat: kick on 1 and 3, snare on 2 and 4 (one felt beat apart), hi-hats on every eighth if asked; played
    a little loosely (±8 ms) over a quiet instrument bed, like a recording (a perfect machine beat alone has a beat
    clarity no real song has, outside what the octave model was made on)."""
    from sound_measuring import basic
    sr, rng = basic.SR, np.random.default_rng(3)
    t = np.arange(int(seconds * sr)) / sr
    y = (0.05 * np.sin(2 * np.pi * 220 * t) * (1 + 0.5 * np.sin(2 * np.pi * 0.3 * t)) + 0.02 * rng.normal(size=len(t))).astype(np.float32)
    beat = 60 / bpm
    kick = (np.sin(2 * np.pi * 55 * np.arange(int(.12 * sr)) / sr) * np.exp(-np.arange(int(.12 * sr)) / (.03 * sr))).astype(np.float32)
    snare = (rng.normal(size=int(.1 * sr)) * np.exp(-np.arange(int(.1 * sr)) / (.025 * sr)) * .5).astype(np.float32)
    hat = (np.diff(rng.normal(size=int(.03 * sr) + 1)) * np.exp(-np.arange(int(.03 * sr)) / (.006 * sr)) * .15).astype(np.float32)
    k = 0
    while (k + 1) * beat < seconds - .2:
        at = max(0, int((k * beat + rng.uniform(-.008, .008)) * sr))
        part = kick if k % 2 == 0 else snare
        y[at:at + len(part)] += part
        if hats:
            for half in (0, .5):
                h0 = int((k + half) * beat * sr)
                y[h0:h0 + len(hat)] += hat
        k += 1
    return y


@pytest.mark.parametrize("bpm", [176, 186])
def test_basic_reads_a_fast_punk_beat_at_its_real_speed(bpm):
    from sound_measuring import basic
    assert basic.measure(_drums(bpm))["sound_bpm"] == pytest.approx(bpm, rel=.05)   # not half speed


@pytest.mark.parametrize("bpm", [80, 90])
def test_basic_reads_a_slow_beat_with_eighth_hats_at_its_real_speed(bpm):
    from sound_measuring import basic
    assert basic.measure(_drums(bpm, hats=True))["sound_bpm"] == pytest.approx(bpm, rel=.05)   # not the hi-hats' double


def test_basic_louder_is_more_energy():
    from sound_measuring import basic
    assert basic.measure(_clicks(100, level=0.8))["sound_energy"] > basic.measure(_clicks(100, level=0.1))["sound_energy"]


def test_basic_needs_five_seconds():
    from sound_measuring import basic
    with pytest.raises(ValueError):
        basic.measure(np.zeros(basic.SR * 4, np.float32))


# ---- the basic measurements share the whole-song stream: same numbers whatever the block size ----
def test_basic_in_blocks_matches_one_go():
    from sound_measuring import basic
    y = _drums(140, hats=True)
    whole = basic.measure(y)
    for block in (1000, 15361, stream.BLOCK):      # block edges land everywhere, also inside a frame
        meter = basic.Meter()
        for a in range(0, len(y), block):
            meter.feed(y[a:a + block])
        assert meter.result() == whole


def test_basic_runs_at_the_stream_rate():
    from sound_measuring import basic
    assert basic.SR == listen.SR                   # one decode feeds both


@needs_ffmpeg
def test_stream_measures_the_whole_song(tmp_path):
    from sound_measuring import basic
    # 20 s loud then 20 s quiet: the whole song's energy is between the two halves'
    p = tmp_path / "two.wav"
    subprocess.run([str(FFMPEG), "-loglevel", "error", "-f", "lavfi", "-i", "anoisesrc=r=16000:a=0.5:seed=1",
                    "-f", "lavfi", "-i", "anoisesrc=r=16000:a=0.05:seed=2", "-filter_complex",
                    "[0]atrim=0:20[a];[1]atrim=0:20[b];[a][b]concat=n=2:v=0:a=1", "-ac", "1", "-ar", "16000",
                    "-c:a", "pcm_f32le", str(p)], check=True, capture_output=True)
    y = _full(p)
    meter = basic.Meter()
    song = stream.read_song(str(p), 40.0, meters=[meter])
    assert meter.result() == basic.measure(y)
    loud, quiet = basic.measure(y[:20 * 16000])["sound_energy"], basic.measure(y[20 * 16000:])["sound_energy"]
    assert quiet < meter.result()["sound_energy"] < loud
    assert song.clips                              # listening still gets its clips


@needs_ffmpeg
def test_stream_without_listening_keeps_no_clips(tmp_path):
    from sound_measuring import basic
    p = _make(tmp_path, "noise.wav", "anoisesrc=r=16000:a=0.3:seed=5", 30)
    meter = basic.Meter()
    song = stream.read_song(str(p), 30.0, clips=False, meters=[meter])
    assert song.clips == [] and meter.result()["sound_energy"] < 0
    assert song.frames == 0                        # distortion and sub-bass are listening's: not measured either


@pytest.mark.parametrize("have, same", [
    (_stamp(2), True),
    (_stamp(2, path="D:/Music/a.m4a"), True),        # the music folder moved, or the library opened on another PC
    (_stamp(2, path="C:/m/b.m4a"), False),           # another file
    (_stamp(2, length=201), False),
    (_stamp(1), False),                              # an older version
    (None, False), ("broken", False), ("[2]", False), ("7", False),
])
def test_a_moved_music_folder_keeps_its_measurements(have, same):
    assert step.same_file(have, _stamp(2)) is same


def test_a_moved_music_folder_is_not_heard_again():
    assert step.heard_due(_stamp(2, path="D:/Music/a.m4a"), _stamp(2), "new") is False
    assert step.heard_due(_stamp(1, path="D:/Music/a.m4a"), _stamp(2), "new") is False   # still waits for Listen Again
