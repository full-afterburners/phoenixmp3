# playlists

Playlists in two kinds, both written as `.m3u8` files in `<music folder>/Playlists` so every player and
sync tool sees them:

- **Synced Playlists**: YouTube, Spotify and Apple Music playlists saved in `playlists.txt`. Update Synced
  Playlists downloads what's new. Each one is either **kept as a playlist** (Update rewrites its file; it's in
  the sidebar) or **just for downloading** (no file): the second kind's links are in settings.json's
  `playlists_songs_only` (user design 2026-12-19; before, one Preferences switch, Playlist files, decided for all,
  and it still decides for settings that never chose: `myplaylists.songs_only`).
- **Your own playlists**: made in the Playlist Builder, saved as `.m3u8` files of library songs.

## How a synced playlist is updated

```
playlists.txt (myplaylists.py) ──► Update ──► downloadrun job {"kind": "playlists"} (YouTube links)
                                            + one {"kind": "service", "synced": true} job per Spotify / Apple link
        ▼
playlistrun.check: list each playlist with yt-dlp; new = not in downloaded.txt / unavailable.txt
        ──► playlistrun.swap: songs YouTube won't serve ──► music_finding.findcopy (another upload)
        ──► download ──► tag ──► writeplaylists.py: one .m3u8 per playlist, each song once
```

A pasted playlist link (`links` job) gets its file too (`playlistrun.pasted_playlists`, then `write_files`).
Songs deleted, moved or found twice keep their playlist lines right: `writeplaylists.drop` (delete),
`relink` (dedupe, Locate), `m3u_line` (full paths across drives).

## Files

| File | What it does |
|---|---|
| `myplaylists.py` | `read` (with `keep`), `add` (with `keep`), `remove`, `set_keep`, `songs_only`/`keeps`, `check` (what's new, YouTube's titles for unnamed links in `cache/playlist-titles.json`), `is_service`, `update_jobs` (splits an Update into YouTube and service jobs) |
| `playlistrun.py` | The Synced Playlists parts of a download job: `check`, `swap`, `pasted_playlists`, `write_files` |
| `writeplaylists.py` | `python -m playlists.writeplaylists <run-config> <playlists.json>`; `drop`, `relink`, `unique_lines`, `video_id`, `m3u_line`, `safe_name` |
| `localplaylists.py` | The builder's files: `list_all`, `read` (lines matched to library songs), `save` (names of synced playlists refused) |
| `playlistdelete.py` | Delete a playlist (`{url}` synced card / `{file}`): `plan` (its songs, those `kept` for being in another playlist file), `delete(target, with_songs)` (songs through `librarydelete`, then the file to the Recycle Bin, then `myplaylists.remove`), `drop_file(url)` (switched to just for downloading). A playlist without a file finds its songs from its list (service: `missedsongs.service_list`; YouTube: `core.lookup`) by the YouTube link in the songs' tags |
| `playlistmap.py` | `load()`: the builder's map (tag fingerprint from `sound_measuring.tags` + ranked measured sound, k-means areas, t-SNE), cached in `cache/playlistmap.json` until the library changes |

## Who uses it

| Who | Uses |
|---|---|
| `downloadrun.py` | `playlistrun` (playlists and links jobs), `myplaylists`, `writeplaylists` |
| `app.pyw` | `myplaylists` (Synced Playlists page), `playlistdelete` (Delete…, the card's "Playlist in the app" switch turned off), `localplaylists` (builder), `playlistmap.load` (builder, Explore) |
| `librarydelete.py`, `dedupe.py`, `librarymove.py`, `importfolder.py`, `tageditor.py`, `identify.py`, `albums.py` | `writeplaylists` (keep playlist lines pointing at the right files) |

## Files it reads and writes

`playlists.txt` and the hand-off files `playlists-run.json` / `findcopy-run.json` in `pipeline/` (one folder
up), `cache/playlist-titles.json`, `cache/playlistmap.json`, and `<music folder>/Playlists/*.m3u8`.

## Tests

- Unit: `tests/test_synced_service.py` (service links in Synced Playlists), `tests/test_playlist_modes.py` (kept vs
  just for downloading, which files a job writes, Delete's plan and what it keeps).
- Window: `pipeline/ui/tests/playlists_test.mjs` (read-only: the groups, each card's switch, the ⋯ menu, Add's choice, the Delete sheet).
- Sandbox: `dev/pipeline-tests/retry_test.py` (pasted playlist swap, Update unchanged),
  `dev/service-links/synced_job.py`, `dev/music-folder/folder_job.py` (Locate relinks playlists).
- Window / mockup: `dev/gui-mockup/tests/builder_test.mjs` (feeds a `playlistmap.json` snapshot).
