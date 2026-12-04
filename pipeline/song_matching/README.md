# song_matching

Decides what every song is, once: which MusicBrainz recording, which album it belongs to (its "home"),
which edition of that album, how its artists are credited, and whether the library already has it.
Matching rules are general rules, never per-song or per-artist exceptions, and versions are never mixed
up: "(Live)", "(Remix)" and the like come from `beetsplugins/versionguard.py`'s `versions()`.

## Where it runs in a download

```
newdownloads/ ──► cleantitles.py   YouTube-style tags tidied (" - Topic", "(Official Video)"...)
              ──► presettags.py    a search pick's MusicBrainz ids written in (download by search only)
              ──► identify.py      recording ──► home album ──► release/track ──► credits; writes each
                                   file's tags once; decisions to cache/identify-run.json
              ──► beets import -A  (as-is: only duplicates checked, files moved)
              ──► identify.py --library pending   songs MusicBrainz/AcoustID didn't answer
              ──► albums.py        edition per release group, same-named albums told apart, locks stored
              ──► dedupe.py        the same song twice (Chromaprint windows agree): the better copy stays
Scan ──► (library_management/inplace.py) ──► cdmatch.py (whole-folder album pins) ──► identify.py --library ids:
```

Song status (`phx_status`): identified / unmatched / pending. Only pending is retried automatically.
Fields named in `phx_locked` (set by hand or kept from an imported file) are never overwritten.

## Files

| File | What it does |
|---|---|
| `identify.py` | `python -m song_matching.identify <run-config> <folder> [--keep-tags]` or `--library pending\|unmatched\|all\|ids:<file> [--redo-edited] [--pin <file>]`; `--decide <out.json>` decides without writing. Also `Services` (cached MusicBrainz lookups), `file_locks`, `name_guess`, `tag_key` for other modules |
| `tagnames.py` | `real()` (placeholder check), `from_name()`, `from_path()` (Artist/Album folders) |
| `cleantitles.py` | `python -m song_matching.cleantitles <folder>` (m4a/mp3 only) |
| `presettags.py` | `python -m song_matching.presettags <search-run.json> <folder>`: finds files by the `[videoid]` in their name |
| `cdmatch.py` | `python -m song_matching.cdmatch <run-config> <ids.json> <pins.json>`: folders of ≥ `CD_MIN` songs, track count + lengths within `CD_GAP` |
| `albums.py` | `python -m song_matching.albums <run-config> [--since <time>] [--pretend]`: `choose_edition`, `releasegroupdisambig` / year for same-named albums, `store_locks` |
| `dedupe.py` | `python -m song_matching.dedupe <run-config> [--pretend]`: pairs by `mb_trackid` or artist + title + version, lengths within 15 s, fingerprints in every window |

## Who uses it

| Who | Uses |
|---|---|
| `downloadrun.py` | runs every step above (downloads, imports, Scan, re-match, Edit Metadata's "auto" and "fix") |
| `library_management/importfolder.py`, `inplace.py` | `identify.file_locks` / `name_guess` / `tag_key`, `tagnames` |
| `cover_art/coverart.py` | `albums` (this run's decisions) |
| `genre_filing/fillgenres.py` | `identify.EDITION` (an album's plain name, without its edition) |

## Files it reads and writes

`config.yaml` / `run-config.yaml` (beets) and `beetsplugins/` in `pipeline/` (one folder up);
`cache/identify-run.json` (identify → albums), `cache/identify-pins.json`, `cache/scan-cd-pins.json`,
`cache/dedupe-distinct.json`.

## Tests

- Unit: `tests/test_identify_titles.py`, `tests/test_tagnames.py`, `tests/test_cleantitles.py`,
  `tests/test_cleantitles_files.py` (real 1-second files), `tests/test_versionguard.py`.
- Sandbox: `dev/keep-tags/keep_test.py` + `notags_test.py`, `dev/music-folder/cd_test.py`,
  `dev/tag-editor/edit_test.py` (Wrong song? / Wrong album?), and every download suite.
