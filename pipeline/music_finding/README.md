# music_finding

Everything that finds music to download, short of the download itself (yt-dlp, run by `downloadrun.py`):
searching MusicBrainz and YouTube Music, reading Spotify / Apple Music links, finding another upload when
YouTube won't serve a song, keeping the songs nothing safe was found for (Look Again), and keeping yt-dlp
current. No YouTube sign-in anywhere (user decision 2026-12-02).

## How a song is found

```
Get Music search ──► mbsearch.py (MusicBrainz: what to get, real track lists and lengths)
                     ytmsearch.py (YouTube Music's order, so popular results come first)
pasted Spotify / Apple Music link ──► servicelinks.py ──► spotifylist.py / applemusiclist.py
                                      (signed-out page, first 100 songs) ──► [{title, artist, album, length}]
        ▼
findtracks.py ──► the album's YouTube Music playlist first (matched by position), else per track
                  (findcopy.find: same title/version, the artist, length close) ──► video ids to download
        │ nothing safe / age-restricted with no exact re-upload
        ▼
missedsongs.py (cache/missed.json) ──► Look Again in the window ──► lookagain.py (wider search, every
                                       candidate with why it was refused) ──► the user picks or skips
```

`findcopy.py` also swaps songs YouTube stopped serving in synced and pasted playlists (`found` / `none` /
`error`; `error` isn't recorded, so the song is tried again).

## Files

| File | What it does |
|---|---|
| `mbsearch.py` | MusicBrainz searches through beets' client (`search_albums`, `search_songs`, `search_artists`, `tracks`, `editions`, `browse_all`); `tracks` fills a length the release lacks from the same song on another edition (`borrow_lengths`, `same_song_key`); also a step: `python -m music_finding.mbsearch albums\|songs\|… <text> ["<artist>"]`, JSON out |
| `ytmsearch.py` | `search()`: YouTube Music's search through yt-dlp's own client; never raises ([] = use MusicBrainz's order) |
| `findtracks.py` | `python -m music_finding.findtracks <tracks.json> [--reupload]`: each track's video (`unsure` lines for the user to confirm) |
| `findcopy.py` | `find()`, `find_reupload()`, `candidates()`, `searcher()`; all three search with `search_title()` (a bracketed note without a version word, "(Calypso)", left out of the search words; matches are still judged on the whole title); as a step, another upload for each song in a list (`python -m music_finding.findcopy <songs.json>`) |
| `servicelinks.py` | `describe()` (what a pasted link is), `read()` (its songs), `ReadError`, `clean_title()` |
| `spotifylist.py` | Spotify's public embed page (`__NEXT_DATA__`) |
| `applemusiclist.py` | Apple Music's page (`serialized-server-data` "trackLockup" items) |
| `missedsongs.py` | Look Again's list: `add`, `songs`, `drop`, `pick_jobs`, `remember_list` / `service_list` / `known_places` (what each service link held), and `LookAgain` (runs lookagain in the background) |
| `lookagain.py` | `python -m music_finding.lookagain <songs.json>`: `findcopy.candidates()` for each song |
| `updates.py` | The daily yt-dlp and deno update: `check`, `install`, `status`, `installing` (SHA2-256SUMS checked, tried from a scratch folder, old copy kept) |

## Who uses it

| Who | Uses |
|---|---|
| `downloadrun.py` | runs `findtracks` and `findcopy` (album, service and retry jobs), `servicelinks.read`, `missedsongs` after each job |
| `playlistrun.py` | runs `findcopy` for synced playlists |
| `myplaylists.py` | `servicelinks` for saved Spotify / Apple Music playlists |
| `musicinfo.py` | `mbsearch`, `ytmsearch` for Get Music's search and album pages |
| `app.pyw` | `missedsongs` (Look Again), `servicelinks.describe`, `updates` |

## Files it reads and writes

In `pipeline/`, one folder up: `cache/missed.json`, `cache/service-lists.json`, `cache/lookagain-run.json`,
`cache/updates.json` + `cache/updates/`, `unavailable.txt` (through `core`). The steps read the song lists
their callers write (`findtracks-run.json` from downloadrun, `findcopy-run.json` from playlistrun).

## Tests

- Unit: `tests/test_servicelinks.py`, `tests/test_service_pages.py`, `tests/test_synced_service.py`
  (pages built in the test; whether the services still send that shape is the integration suite's job).
- Sandbox: `dev/service-links/service_test.py` + `lookagain_job.py` (real YouTube downloads),
  `dev/pipeline-tests/retry_test.py` (scripted findcopy). `tests/test_findcopy_search.py` (`search_title`), `tests/test_mbsearch_lengths.py` (`borrow_lengths`).
