# sound_measuring

Measures how every song in the library sounds, on this computer, and gets the numbers ready for the
features that interpret them (the Playlist Builder, Explore, album pages). Nothing here is ever written into a
music file: every number lives in `library.db` as a beets flexible attribute (`fields.py` lists them all); the
songs' barcode strips live in `barcodes.db` next to it.

The plan behind it is the "Measuring Songs" master plan (phases 1 and 2). Phase 1 measures, phase 2
prepares; every later feature only reads what this folder produces.

## How the data flows

```
download / import / Listen Again
        │
        ▼
step.py ──► stream.py   whole song, one 16 kHz decode, read in blocks
               │
               ├──► basic.Meter   every block → tempo (45 s sections vote), energy, brightness, pulse,
               │                   major/minor                                        (sound_of stamp)
               ├──► shape.Meter   every block → the barcode (160 slices: notes, clarity, loudness)
               │                   → barcodes.db; swing, build, range, intro, outro, liveliest part
               │                                                                      (sound_shape_of stamp)
               └──► listen.py     clips every ~4 s → YAMNet
                         │            → vocal/speech/acoustic/electronic/dance, top heard,
                         │              sound_fp (32), sound_cls (60)
                         └──────────→ distortion (sound_flat), sub-bass (sound_sub)  (sound_heard_of stamp)
        │
        ▼  library.db (read-only from here on)
tags.py   every song's tags + stored numbers; the 32-number tag summary
        │
        ▼
table.py  one ranked row per song (110 sound columns, 5 of them the optional shape + 32 tag columns), cached in
          cache/soundmodel.npz
        │
        ▼
playlist.py  answer(ids, skips, exclude): ranking, misfits, floor, sure, words  ← app.pyw Api.playlist_model
```

Outside users, all at the edges:

| Who | Uses |
|---|---|
| `downloadrun.py` | runs `python -m sound_measuring.step <run-config> [--upgrade/--all]` (the Sound step and the `sound` job) |
| `app.pyw` | `table.heard_counts` (Api.sound_counts), `playlist.answer` (Api.playlist_model), `shape.strips` (Api.song_shapes) |
| `playlistmap.py` (the map) | `tags.read_library`, `tags.tag_summary`; the shape numbers ranked for the page's moods (`shape_table`) |
| the page | `js/shapes.js` draws an album's flag in both album side panels (Albums and Explore); `js/soundmap.js` shape moods |

## Files

| File | What it does |
|---|---|
| `step.py` | The step. `measure()`: one decode per song for whatever is due (`BASIC`, `SHAPE`, `HEARD`); `run()` stores each song's strip, then its fields. barcodes.db is the one next to the library being measured (a sandbox writes its own). Who gets measured (`heard_due`: a download hears new and changed songs; `--upgrade` older listening versions; `--all` everything), one worker per CPU (1-8) with numpy held to one thread each |
| `basic.py` | The basic measurements (`fields.BASIC`) of the whole song: `Meter` is fed the stream's blocks (16 kHz, 93 ms frames 43.5 a second) and keeps three flux numbers a frame plus running sums. Tempo: the beat from the flux autocorrelation, folded to 60-120 BPM, then `felt_double()` (a 5-feature logistic: folded tempo, kick repeat at the faster tempo, pulse, kick-to-snare timing, onsets a second) picks that or double, in 45 s `sections()` every 15 s that vote (`tempo()`): the model was made on 45 s stretches and reads whole songs worse. Made on 53 songs with known tempos: `dev/tempo-fix/` (labels.json, experiment.py, with_style.py --export, check_basic.py: 47/53 right, 40 before; whole_song.py: retrained on whole songs, worse). VERSION 3 (2026-12-19, was 45 s at 22 kHz) re-measures every song on the next run |
| `stream.py` | `read_song(meters=, clips=)`: ffmpeg into a pipe, read in blocks; feeds the meters (`basic.Meter`, `shape.Meter`), keeps only the chosen clips and sums distortion and sub-bass (`clips=False`, when listening isn't due: just the meters), so an hour-long mix needs no more memory than a short song |
| `shape.py` | The song's shape, its barcode (2026-12-19, from the Visual Gallery prototype; plan `dev/barcodes-plan.md`). `Meter`: 0.256 s frames → power + 12 note strengths each; `result()` = 160 slices × [hue on the circle of fifths, clarity, loudness] (480 bytes) + `summary()` (`fields.SHAPE`: swing, build, range, intro, outro, liveliest part, from the loudness per slice). `store()`/`save()`/`stored()`/`keep_only()` write `barcodes.db` (id, the `SHAPE_STAMP` it was measured under, strip); `strips(ids)` reads it for the app and only returns a strip whose stamp matches the library's, so another library.db (Start Fresh, a restore) never shows strips that aren't its own. Costs nothing measurable on the shared decode (G3 1.20 s a song either way) |
| `listen.py` | YAMNet ported to numpy (weights in `models/yamnet.npz`), `patch_starts` (one 0.96 s patch in four, at most 90), `Model.hear`, `pack`/`unpack` (half floats, base64), the fixed 32-direction table `models/sound_fp.npz` |
| `tags.py` | `read_library`, `tag_summary` (shared with the map) |
| `table.py` | `matrix()`, `signature()`, `rank_z`, `heard_counts()`. `SHAPE_COLUMNS` (not the liveliest part's place) are optional: ranked among songs with a current shape, 0 for the rest, so songs without one stay in the model |
| `playlist.py` | `fit` (weighted L2 logistic, Newton), `answer`: the ranking (skips count `SKIP_WEIGHT` 3 as others; 1-2 songs = `near`, the nearest in the table), held-out places (misfit below `MISFIT_PLACE` 0.75), the Refill `floor`, recipe words. Checked by `dev/gui-mockup/new-playlist/sim/check_python.py` (G1) and `speed.py` (G2: under 2 s at a million songs) |
| `fields.py` | Every field name |

## Versions and re-measuring

- `basic.VERSION`, `shape.VERSION` and `listen.VERSION` are stamped on every song, with its file's path and length
  (`step.same_file` compares version, file name and length: a moved music folder isn't measured again).
  Bumping one makes the step measure again; a bumped `basic.VERSION` re-measures on the next run (cheap: no listening), a bumped `listen.VERSION`
  only re-hears songs through Listen Again (downloads hear new songs). `shape.VERSION` works like
  `basic.VERSION`. `table.heard_counts` counts songs whose basic numbers or shape are out of date
  (`measure_old`), so Listen Again offers that re-measure too.
- `models/sound_fp.npz` is made by `dev/sound-correlations/make_sound_fp.py` from the research data
  and tracked in git (the research data isn't). Changing it means bumping `listen.VERSION`.

## Tests

- Unit: `tests/test_sound_listen.py`, `test_sound_step.py` (incl. real ffmpeg-made files),
  `test_sound_shape.py` (the barcode, shape numbers, barcodes.db), `test_sound_model.py`,
  `test_listen_again.py` (the job and the counts). `tests\run.ps1`.
- Sandbox: `dev/sound-ai/step_test.py` (the step on 6 copied songs: fields, stamps, `--upgrade`,
  `--all`, listening off, basic re-measure, shapes and barcodes.db, never the live barcodes.db), `dev/sound-ai/check.py` (the numpy port matches Google's).
- Research gates: `dev/sound-correlations/phase1_gates.py` (same numbers as the research, speed,
  memory), `phase2_gates.py` (table and answer speed; `g8`: suggestions on your playlists).
