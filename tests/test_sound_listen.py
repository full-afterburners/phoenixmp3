# sound_measuring.listen: which 0.96 s patches of a song are listened to, how the stored numbers are packed,
# and what hear() returns (the model parts need the bundled models/ files and are skipped without them).
import numpy as np
import pytest

from sound_measuring import listen as st

SECOND = st.SR


def test_patch_starts_one_in_four_across_the_song():
    starts = st.patch_starts(200 * SECOND)              # a 200 s song: ~208 patches side by side
    assert starts[0] == 0
    assert np.all(np.diff(starts) == 4 * st.STEP)       # one patch in four (~every 3.8 s)
    assert starts[-1] + st.CLIP <= 200 * SECOND        # every clip fits in the song
    assert len(starts) == 52


def test_patch_starts_capped_and_spread_over_long_songs():
    starts = st.patch_starts(60 * 60 * SECOND)          # an hour-long mix
    assert len(starts) == st.MAX_PATCHES
    assert starts[0] == 0
    assert starts[-1] > 59 * 60 * SECOND                # still reaches the end, not just the first 6 minutes
    assert np.all(np.diff(starts) > 0)
    assert np.all(starts % st.STEP == 0)                # on the same patch grid as the research


def test_patch_starts_short_songs():
    assert len(st.patch_starts(st.CLIP - 1)) == 0       # under one patch: nothing to hear
    assert list(st.patch_starts(st.CLIP)) == [0]        # exactly one patch
    assert len(st.patch_starts(0)) == 0


def test_pack_round_trip_within_half_precision():
    values = np.array([0.0, 1.0, -1.5, 3.14159, 1e-3, -42.25])
    back = st.unpack(st.pack(values), len(values))
    assert np.allclose(back, values, rtol=1e-3, atol=1e-3)
    assert isinstance(st.pack(values), str) and len(st.pack(np.zeros(32))) < 100   # one short text field


@pytest.mark.parametrize("bad", ["", "h1:", "x1:AAAA", "h1:not base64!", None, 12])
def test_unpack_refuses_bad_text(bad):
    with pytest.raises(ValueError):
        st.unpack(bad, 2)


def test_unpack_refuses_the_wrong_count():
    with pytest.raises(ValueError):
        st.unpack(st.pack(np.zeros(31)), 32)


needs_model = pytest.mark.skipif(not (st.WEIGHTS.exists() and st.FP_TABLE.exists()),
                                 reason="needs pipeline/models/yamnet.npz and sound_fp.npz")


@pytest.fixture(scope="module")
def model():
    return st.Model()


def _clips(n=6, seed=1):
    rng = np.random.default_rng(seed)
    t = np.arange(st.CLIP) / st.SR
    return [(0.3 * np.sin(2 * np.pi * (220 + 40 * k) * t) + 0.05 * rng.normal(size=st.CLIP)).astype(np.float32) for k in range(n)]


@needs_model
def test_hear_returns_the_stored_fields(model):
    out = model.hear(_clips())
    assert set(out) == set(st.FIELDS)
    fp, cls = st.unpack(out[st.FP], st.N_FP), st.unpack(out[st.CLS], st.N_CLS)
    assert fp.shape == (32,) and cls.shape == (60,)
    assert np.all((cls >= 0) & (cls <= 1))
    for field in st.GROUPS:
        assert 0 <= out[field] <= 1


@needs_model
def test_hear_fingerprint_is_the_projected_mean(model):
    clips = _clips()
    x = np.stack([st.logmel(c, model.mel)[:st.PATCH] for c in clips])
    emb = model.embed(x)
    want = (emb.mean(0) - model.fp_mean) @ model.fp_proj.T
    got = st.unpack(model.hear(clips)[st.FP], st.N_FP)
    assert np.allclose(got, want, rtol=2e-3, atol=2e-3)


@needs_model
def test_hear_needs_at_least_one_clip(model):
    with pytest.raises(ValueError):
        model.hear([])


@needs_model
def test_a_broken_table_is_refused(tmp_path):
    bad = tmp_path / "sound_fp.npz"
    np.savez(bad, fp_mean=np.zeros(1024, np.float32), fp_proj=np.zeros((32, 999), np.float32), classes=np.array(["Jazz"] * 60))
    with pytest.raises(ValueError):
        st.Model(fp_table=bad)
