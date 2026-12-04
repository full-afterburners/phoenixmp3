# cover_art

Every album's cover, in two forms: one full-size **master** kept by the app (what the window shows, sharp
on any screen) and a smaller **copy in each music file** at the size Preferences > "Cover size in files"
picks (300 / 500 / 1000 px, baseline JPEG for older players). User design, 2026-12-02: "files small, app
sharp".

## How covers flow

```
new download ──► squareart.py   square the file's cover (YouTube's 16:9 thumbnails), keep the original
                                thumbnail in cache/yt-art/<video>.jpg for coverart
        │  (beets import, identify, albums, dedupe)
        ▼
coverart.py (the Covers step) ──► one master per album (release group):
        a locked cover stays · the files' own art if ≥ 1200 px · Cover Art Archive (release, then release
        group) · YouTube's thumbnail · else the files' art
        ──► masters in <music folder>/.phoenixmp3-art/<hh>/<hash>.phxart (hidden, .nomedia)
        ──► each file gets the master shrunk to the file size (only when it changed: phx_art_file)
```

Outside users, all at the edges:

| Who | Uses |
|---|---|
| `downloadrun.py` | runs `python -m cover_art.squareart` (prep) and `python -m cover_art.coverart` (the Covers step, `--all` for Find Better Covers, `--files-only` when the file size changed) |
| `appdata.py` | `read_master`, `is_hash`, `master_path`: the window's `/art/` sizes |
| `tageditor.py` | `set_cover`, `square`, `caa`, `cover_album`, `write_file_art`: covers picked in Edit Metadata, Undo |

## Files

| File | What it does |
|---|---|
| `coverart.py` | Masters (`store`, `read_master`, `name_for`), sources (`caa`, `youtube`, `pick`), `cover_album`, `set_cover`, `square`, `tidy` (unused masters), the step's `main` |
| `squareart.py` | Squares each new download's embedded cover and keeps YouTube's original thumbnail |

## Settings and fields

- Settings: `file_art_size` (the copy in files) and `art_keep` (masters: up to 1200 px, original size,
  or the same as files).
- Fields (library only): `phx_art` (the song's master), `phx_art_file` (`<master>:<size>` in its file).
  `phx_locked` containing `art` = a cover set by hand or kept from an imported file: never replaced.

## Tests

- Unit: `tests/test_coverart.py`.
- Sandbox: `dev/cover-art/art_test.py` (7 songs: `--all`, `--files-only`, tidy, sizes),
  `dev/tag-editor/edit_job.py` (covers picked in Edit Metadata, Undo).
