# app_backend

What the window stands on. `app.pyw` (one folder up) is the window and its `Api` (the calls the page makes);
these modules hold the work behind those calls. The other subsystems (song_matching, genre_filing,
cover_art, sound_measuring, music_finding, playlists, library_management) do the actual steps; this folder
runs them and shows their results.

## How it fits together

```
ui/ (page)    ──► window.pywebview.api (app.pyw's Api; ui/ = index.html + css/ + js/)
                    ├─ appdata.py      library.db read-only (sqlite mode=ro): songs, albums, covers (/art/),
                    │                  genre tree, quality tiers
                    ├─ appsettings.py  Preferences (settings.json, app-prefs.json), music folders, backup
                    ├─ musicinfo.py    Get Music: search, artist and album pages (cached a week)
                    │    └─ opendata.py   bio / tags / listeners from open data
                    ├─ downloadrun.py  start_download / download_status: one job at a time, the rest queued
                    │    └─ each step: python -m <subsystem>.<module> in pipeline/ (child_env), every line
                    │       to last-run.log, problems to the window (core.only_problems)
                    └─ songaudio.py    the built-in player's songs: app.pyw's server sends /song/<key>/<id>
                                       (range requests; odd formats as FLAC made while they play)
```

## Files

| File | What it does |
|---|---|
| `downloadrun.py` | `DownloadRun`: `parse_job` (every job kind), the queue (`_job_key` refuses duplicates), `_stream` (one step; a non-zero exit is a problem, named by `step_name`), the step order (`_worker`, `_tag`, `_after_matching`), backup after every job |
| `appdata.py` | `library()` for the page, `/art/` sizes (`parse_art_path`, `art_bytes`), `quality()`, `guests()`, the genre tree; never writes |
| `appsettings.py` | Preferences (`core.load_settings` / `save_settings`, `app-prefs.json`), the music folders (`music_status`, `check_folder`, `drop_extra`, `moved_to`, `restore_library`), Wall Show settings |
| `musicinfo.py` | `popular_search()`, artist profiles (`_build_artist`), album pages, `fix_search` / `recording_groups` for Wrong song?/Wrong album?; cached in `cache/artists|albums|releases|recgroups/` |
| `songaudio.py` | The built-in player's side of the local server (`QuietHandler._song` in app.pyw): `parse()` (`/song/<KEY>/<id>`, `/info`, `?t=`; `KEY` is new every start, sent with `get_settings`), `byte_range()` (an open-ended range is answered with at most `MAX_PART` 2 MB, so a song never holds one of the window's 6 connections), `lookup()` (path, format, length, ReplayGain, peak, `sound_lively`), `convert()` (ffmpeg → FLAC on stdout for formats not in `PLAYS_AS_IS`); read-only. Plan and measurements: `dev/player/PLAN.md` |
| `opendata.py` | `wikipedia_bio` (English Wikipedia intro via the Wikidata link), `listeners` and `top_songs` (ListenBrainz), `tag_albums` (Browse by Genre); `Refused` / `Down` from `genre_filing.genresources` |

## Who uses it

`app.pyw` uses all of it. `playlists/playlistmap.py`, `playlists/localplaylists.py`,
`sound_measuring/table.py` and `tags.py` read through `appdata` (paths, the read-only connection);
`library_management` and `cover_art` use `appdata` / `appsettings` helpers.

## Tests

- Unit: `tests/test_step_names.py`, `tests/test_listen_again.py` (downloadrun), `tests/test_appsettings.py`,
  `tests/test_quality.py`, `tests/test_appdata_guests.py`, `tests/test_songaudio.py` (addresses, ranges, lookup, ALAC streamed as FLAC).
- Window: `pipeline/ui/tests/desktop_test.mjs` (the real window, read-only); `dev/player/player_test.mjs` (the built-in player: speed, seeking, queue, hover to hear; port 9346, read-only).
- Sandbox: every suite in `tests/test_sandbox_suites.py` drives `downloadrun` end to end.
