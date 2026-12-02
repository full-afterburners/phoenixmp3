# Hears what's in a song: vocals, rapping, acoustic instruments, electronic sounds, dance music.
# Used by soundfeatures.py (the "sound" step) for the Playlist Builder and Explore. Library only:
# nothing here touches the music files.
#
# It runs YAMNet, Google's AudioSet sound classifier (Apache-2.0, tensorflow/models
# research/audioset/yamnet), in plain numpy so no machine-learning library is needed: the official
# yamnet.h5 weights were saved once as models/yamnet.npz (half precision, 7.5 MB) next to the class
# list models/yamnet_class_map.csv. The port gives the same top 10 classes, in the same order, as
# Google's own notebook on its speech_whistling2.wav test clip (dev/sound-ai/check.py).
#  - features: 16 kHz audio -> log-mel spectrogram (25 ms window, 10 ms hop, 64 bands 125-7500 Hz)
#    cut into 0.96 s patches (side by side here: a whole-clip average doesn't need YAMNet's overlap)
#  - model: MobileNet v1 (a 3x3 conv, 13 depthwise-separable blocks, average pool), 521 sigmoid scores
#  - groups: each GROUPS entry's score per patch is its strongest class, then averaged over the clip.
#    On whole songs YAMNet mostly says "Music", so the numbers are small (0.00-0.2); playlistmap.py
#    ranks them within the library, which is what the map uses.
# Tried on 50 of the user's songs (2026-12-01): acoustic, electronic and dance sort songs well;
# rap/spoken mostly; vocals only tell instrumentals from songs with singing.
import csv
import json
from pathlib import Path

import numpy as np

MODEL_DIR = Path(__file__).resolve().parent / "models"
WEIGHTS, CLASS_MAP = MODEL_DIR / "yamnet.npz", MODEL_DIR / "yamnet_class_map.csv"
VERSION = 1             # bump when GROUPS or the measuring changes, so every song is heard again
SR = 16000
WIN, HOP, NFFT = 400, 160, 512
MELS, FMIN, FMAX, LOG_OFFSET = 64, 125.0, 7500.0, 0.001
PATCH = 96              # spectrogram frames in a 0.96 s patch
EPS = 1e-4              # BatchNorm epsilon
LAYERS = [(2, 32), (1, 64), (2, 128), (1, 128), (2, 256), (1, 256), (2, 512),
          (1, 512), (1, 512), (1, 512), (1, 512), (1, 512), (2, 1024), (1, 1024)]   # (stride, filters)
GROUPS = {   # library field -> AudioSet classes (display names in yamnet_class_map.csv)
    "sound_vocal": ["Singing", "Choir", "Child singing", "Synthetic singing", "Rapping", "Humming", "Vocal music",
                    "A capella", "Yodeling", "Chant"],
    "sound_speech": ["Rapping", "Speech", "Narration, monologue"],
    "sound_acoustic": ["Acoustic guitar", "Piano", "Bowed string instrument", "String section", "Violin, fiddle",
                       "Cello", "Harp", "Orchestra", "Banjo", "Mandolin", "Ukulele", "Harpsichord", "Folk music"],
    "sound_electronic": ["Synthesizer", "Sampler", "Drum machine", "Electronic music", "House music", "Techno",
                         "Dubstep", "Drum and bass", "Electronica", "Electronic dance music", "Trance music"],
    "sound_dance": ["Dance music", "Electronic dance music", "House music", "Disco", "Techno", "Hip hop music",
                    "Trance music", "Drum and bass"],
}
HEARD = "sound_heard"   # the clip's TOP_HEARD classes as JSON [[name, score], ...]
TOP_HEARD = 5
NOT_HEARD = {"Music", "Musical instrument"}   # true of nearly every song, so never listed
FIELDS = (*GROUPS, HEARD)


def _hz_to_mel(f):
    return 1127.0 * np.log1p(np.asarray(f, dtype=np.float64) / 700.0)


def _mel_matrix() -> np.ndarray:
    """tf.signal.linear_to_mel_weight_matrix: HTK mel scale, DC bin zeroed, unnormalised triangles."""
    spec = _hz_to_mel(np.linspace(0.0, SR / 2, NFFT // 2 + 1)[1:])[:, None]
    edges = np.linspace(_hz_to_mel(FMIN), _hz_to_mel(FMAX), MELS + 2)
    lower, center, upper = edges[:-2], edges[1:-1], edges[2:]
    w = np.maximum(0.0, np.minimum((spec - lower) / (center - lower), (upper - spec) / (upper - center)))
    return np.vstack([np.zeros((1, MELS)), w]).astype(np.float32)


def _patches(y: np.ndarray, mel: np.ndarray) -> np.ndarray:
    """Waveform -> (patches, 96, 64) log-mel. Padded with silence to whole patches, like YAMNet."""
    first = WIN + (PATCH - 1) * HOP   # samples for one patch (0.975 s)
    n = max(len(y), first)
    y = np.pad(y, (0, n - len(y) + (-(n - first)) % (PATCH * HOP)))
    frames = np.lib.stride_tricks.sliding_window_view(y, WIN)[::HOP]
    window = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(WIN) / WIN)   # periodic Hann, like tf.signal.stft
    spec = np.log(np.abs(np.fft.rfft(frames * window, n=NFFT, axis=1)).astype(np.float32) @ mel + LOG_OFFSET)
    if len(spec) < PATCH:
        return np.zeros((0, PATCH, MELS), np.float32)
    return np.lib.stride_tricks.sliding_window_view(spec, PATCH, axis=0)[::PATCH].transpose(0, 2, 1)


def _conv3(x: np.ndarray, k: np.ndarray, stride: int) -> np.ndarray:
    """3x3 conv with TF 'same' padding: depthwise (k: 3,3,c) or the first layer's 1 -> n channels
    (k: 3,3,n), as nine shifted multiply-adds."""
    _, h, w, _ = x.shape
    oh, ow = -(-h // stride), -(-w // stride)
    ph, pw = max((oh - 1) * stride + 3 - h, 0), max((ow - 1) * stride + 3 - w, 0)
    xp = np.pad(x, ((0, 0), (ph // 2, ph - ph // 2), (pw // 2, pw - pw // 2), (0, 0)))
    out = np.zeros((x.shape[0], oh, ow, k.shape[-1]), np.float32)
    tmp = np.empty_like(out)
    for i in range(3):
        for j in range(3):
            np.multiply(xp[:, i:i + (oh - 1) * stride + 1:stride, j:j + (ow - 1) * stride + 1:stride, :], k[i, j], out=tmp)
            out += tmp
    return out


class Model:
    """YAMNet with its BatchNorms folded into the kernels. Safe to share between threads."""

    def __init__(self, weights: Path = WEIGHTS, class_map: Path = CLASS_MAP):
        w = np.load(weights)

        def folded(name: str, kernel: np.ndarray) -> tuple[np.ndarray, np.ndarray]:   # BN (no scale) -> kernel * inv + bias
            inv = 1.0 / np.sqrt(w[f"{name}/bn/moving_variance"].astype(np.float32) + EPS)
            bias = w[f"{name}/bn/beta"].astype(np.float32) - w[f"{name}/bn/moving_mean"].astype(np.float32) * inv
            return (kernel.astype(np.float32) * inv).astype(np.float32), bias.astype(np.float32)

        self.layers = [(LAYERS[0][0], *folded("layer1/conv", w["layer1/conv/kernel"][:, :, 0, :]), None, None)]
        for n, (stride, _) in enumerate(LAYERS[1:], 2):
            dk, db = folded(f"layer{n}/depthwise_conv", w[f"layer{n}/depthwise_conv/depthwise_kernel"][..., 0])
            pk, pb = folded(f"layer{n}/pointwise_conv", w[f"layer{n}/pointwise_conv/kernel"][0, 0])
            self.layers.append((stride, dk, db, pk, pb))
        self.dense = (w["logits/kernel"].astype(np.float32), w["logits/bias"].astype(np.float32))
        self.mel = _mel_matrix()
        with open(class_map, encoding="utf-8", newline="") as f:
            self.names = [row[2] for row in list(csv.reader(f))[1:]]
        if len(self.names) != self.dense[0].shape[1]:
            raise ValueError(f"the class list has {len(self.names)} names for {self.dense[0].shape[1]} scores")
        missing = [c for cs in GROUPS.values() for c in cs if c not in self.names]
        if missing:
            raise ValueError(f"classes not in the class list: {', '.join(missing)}")
        self.groups = {field: [self.names.index(c) for c in cs] for field, cs in GROUPS.items()}

    def scores(self, wave: np.ndarray) -> np.ndarray:
        """16 kHz mono float waveform -> (patches, 521) class scores, 0-1."""
        x = _patches(np.asarray(wave, np.float32), self.mel)
        if not len(x):
            return np.zeros((0, len(self.names)), np.float32)
        x = x[..., None]
        for stride, dk, db, pk, pb in self.layers:
            x = np.maximum(_conv3(x, dk, stride) + db, 0)
            if pk is not None:   # 1x1 conv as one plain 2-D matrix multiply (fast BLAS path)
                b, h, w, c = x.shape
                x = np.maximum(x.reshape(-1, c) @ pk + pb, 0).reshape(b, h, w, -1)
        logits = x.mean(axis=(1, 2)) @ self.dense[0] + self.dense[1]
        return 1.0 / (1.0 + np.exp(-np.clip(logits, -60, 60)))

    def listen(self, wave: np.ndarray) -> dict:
        """The library fields for one clip: GROUPS scores and the top classes heard."""
        s = self.scores(wave)
        if not len(s):
            raise ValueError("less than a second of audio")
        out = {field: round(float(s[:, ix].max(axis=1).mean()), 4) for field, ix in self.groups.items()}
        mean = s.mean(axis=0)
        top = [i for i in np.argsort(-mean) if self.names[i] not in NOT_HEARD][:TOP_HEARD]
        out[HEARD] = json.dumps([[self.names[i], round(float(mean[i]), 3)] for i in top], ensure_ascii=False)
        return out
