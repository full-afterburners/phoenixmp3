# phoenixmp3 internals

This is the technical side. The README in the top folder covers normal use.

## How a download works

1. yt-dlp downloads the audio into `newdownloads\` with the YouTube thumbnail and
   basic tags embedded. For AAC it keeps YouTube's own ~128 kbps stream without
   re-encoding. For MP3 it converts at LAME V2.
2. `squareart.py` crops the thumbnail to a square (500 px, or 300 with the smaller
   art setting).
3. `cleantitles.py` tidies the tags, e.g. "Caamp - Moonsmoke (Official Audio)"
   becomes "Moonsmoke", and "Simon & Garfunkel / Simon & Garfunkel" becomes one
   name. It only removes repeated artist names and things like
   "(Official Video)", never version info like "(Live)" or "(Remix)".
4. `prunelib.py` removes library entries for songs that were deleted by hand, so
   beets doesn't skip them as duplicates.
5. beets fingerprints each song with fpcalc, matches it on MusicBrainz, writes the
   tags and moves it into the output folder. Songs it can't match keep YouTube's tags.
   Our plugin `beetsplugins/versionguard.py` makes beets reject a match whose version
   words differ from the download's ("take 2", live, remix, demo...), since a sound
   fingerprint can't tell a recording from its alternate takes. MusicBrainz's
   disambiguation note counts as part of its title ("Everlong", note "live, 2003..."),
   so a plain-titled download never gets a live recording.
6. `rematch.py` asks again for the songs the import left unmatched. beets treats a
   MusicBrainz or AcoustID that didn't answer (busy, rate limited, offline) like "no match",
   so this waits and asks again (10, 30, 90 s) and only a real "no match" stays as it is.
   Preferences > Songs without a match runs it on every unmatched song, or on every song,
   where an already matched one changes only when its audio fingerprint clearly says it's
   another song. Songs whose tags were changed in another program are left alone.
7. `fixartists.py` tidies the artist of songs that kept YouTube's tags. YouTube
   Music credits songwriters as artists too, so only the first name is kept, and
   fan uploads titled "Artist - Title" get split into artist and title.
8. `fillalbums.py` looks up each matched song on MusicBrainz. If YouTube didn't give
   an album it uses the earliest official studio album (or the single/EP), and it
   always sets the real release year, since YouTube's year is the upload date. That is
   the album's first release; when beets matched a copy of the recording that
   MusicBrainz only lists on a later compilation, the album is looked up by name.
9. `pinrelease.py` pins each matched song to one release of its album, found from the
   album's side (its track list, by recording or by title and length), since a song's
   own recording is often a duplicate that MusicBrainz only lists on one compilation.
   That gives track numbers, one year per album (its first release) and, for two albums
   of one artist with the same name, MusicBrainz's label: "Weezer (Green Album)".
   A song pinned to a single then moves to the artist's official EP or studio album
   that has it (same check), released no later than a year after the single, and takes
   that album's cover. Remixes and other versions keep their single.
10. `dedupe.py` keeps one copy of a song that ended up in the library twice: the same
   MusicBrainz recording, or the same artist and title (ignoring "feat." and brackets,
   same version words), checked by comparing the audio all the way through, so a duet
   version or a live take is never taken for a duplicate. The better-quality copy
   stays; the other goes to the Recycle Bin, and playlist files point at the one kept.
11. `fillgenres.py` gives each song one broad genre from Last.fm, from the short
   list in `genres.txt` (the mapping is in the `lastgenre` part of `config.yaml`).
   `source` picks song, album or artist tags first; `family: sound` regroups
   sub-genres by name and `moves` re-parents chosen genres (see the comments in
   `config.yaml` and `fillgenres.py`). Each song's Last.fm tags are kept in the
   library (`lastfm_*` fields), so `fillgenres.py <run-config> --refile
   [--since <unix time>]` can re-file genres with new settings without asking
   Last.fm again. Genre settings saved in the new window go to `my-genres.txt`
   and `my-genres.yaml` (personal, so updates don't overwrite them), which win
   over `genres.txt` and `config.yaml`. `--preview` counts exactly which songs
   new settings would move (kept tags only, changes nothing), and `--rules <folder>`
   reads those two files from another folder. YouTube's category ("Music") is blanked when downloading. Songs Last.fm doesn't
   know get no genre and are tried again next run.
12. `soundfeatures.py` measures how each song sounds for the Playlist Builder:
   tempo, loudness, brightness, beat strength and a major/minor leaning, from 45 s
   of audio (ffmpeg + numpy, about 0.25 s a song). The numbers go into the library
   only (`sound_*` fields), never into the files. New songs first, then older
   ones, at most 1000 a run; a replaced file is measured again.
13. With playlist files turned on, `writeplaylists.py` writes an .m3u8 for each
   saved playlist into `Playlists\` in the output folder.

The app shows a short summary. Everything each step prints goes to `last-run.log`.

### Downloading by search (backend only, not in the app yet)

Albums and songs can be found by name instead of a YouTube link:

1. `mbsearch.py albums|songs "<text>" ["<artist>"]` searches MusicBrainz
   (`artists` + `discography` browse an artist; `editions` lists an album's
   releases with a suggested standard edition; `tracks <release id>` gives the
   track list). Results are JSON; the user picks one, since another artist's
   album with the same name can rank first.
2. `findtracks.py <tracks.json>` finds each track on YouTube Music: from the
   official album playlist where its positions line up, otherwise one by one with
   `findcopy.py`'s rules (same artist, same version, length within 10 s). It
   prints `found` / `none` / `error` per track.
3. The found video IDs are downloaded like pasted links. After `cleantitles.py`,
   `presettags.py <search-run.json> newdownloads` writes the picked recording's
   MusicBrainz ID (and for albums the album, track numbers, year and release
   IDs) into the files, so beets matches that exact recording and `fillalbums.py`
   keeps the album.

Downloading too much at once gets you blocked by YouTube for a while (HTTP 403).
The "pause between songs" setting spaces downloads out to avoid that, and if
YouTube refuses 3 songs in a row the app stops downloading and tags what it got.
Stop (or closing the window) ends a run, and anything that finished downloading
gets tagged on the next run.

## The Playlist Builder

The window's Playlist Builder page makes playlists from a map of your library.
`playlistmap.py` builds the map from the kept Last.fm tags and the measured sound
(cached in `cache/playlistmap.json` until the library changes): areas named after
their most typical tags, three layouts (Sounds alike, Mood ×
Energy, and Custom: any two measurements, the year, or a pair of tags per axis), each song's similar songs, and sound ranked within your library, so mood
words like "rainy" or "gym" mean "compared with your other songs". Circling an area
picks songs spread over it with no artist taking over; Recipe (mood, required and
banned tags, energy and BPM ranges, songs per artist) drives Refill, which grows the
playlist from what's in it and stops before the vibe drifts. `localplaylists.py`
saves playlists as .m3u8 files in `Playlists\`, the same folder My Playlists uses;
files belonging to My Playlists open as a copy, since Update rewrites them.

## The app window

`app.pyw` is the app: an Apple Music-style window. Run it with
`.\python\pythonw.exe app.pyw`. (The old tkinter window, `gui.pyw`, was removed;
what the steps share with the window is in `core.py`.)

- It's a web page, `ui/index.html`, shown in a native window by pywebview
  (in `libs/`), which uses Microsoft Edge WebView2. WebView2 is built into
  Windows 10/11.
- `app.pyw` serves `ui/` on 127.0.0.1:47613. The port stays fixed because the
  page's saved preferences belong to its address.
- The page asks Python for data through `window.pywebview.api`.
  `appdata.py` reads `library.db` read-only (sqlite `mode=ro`) and supplies:
  - the library and album covers,
  - the genre tree, with which songs fall under each genre,
  - Last.fm's popular albums per genre, fetched when a genre is opened.
- Cover thumbnails, Last.fm answers and the WebView2 profile are cached in `cache/`.
- Genre changes are saved for real (`genrerules.py`). Saving shows the exact
  number of songs that would move, and "Also re-file my library" runs
  `fillgenres.py --refile` in the background, with its progress in the status
  capsule.
- Get Music searches MusicBrainz live (`musicinfo.py`, using `mbsearch.py`).
  Last.fm is asked first, because its search is ordered by listeners and
  MusicBrainz free text can miss the famous song entirely. Artists are ranked
  yours first, then exact name matches, then by Last.fm listeners (matched by
  MusicBrainz id, so a famous band's numbers don't rub off on lookalikes). Clicking an artist
  opens their profile: MusicBrainz facts and releases, a Wikimedia Commons photo,
  and Last.fm bio, tags and top songs. Albums open with their editions and track
  list. Profiles and album pages are cached for a week in `cache/`.
- Download on an album page or a pasted YouTube link runs `downloadrun.py` in
  the background, with progress in Activity and the status capsule. Album
  songs are found with `findtracks.py` first; "found" ones download, "unsure"
  ones wait for "Download Anyway", and `presettags.py` writes the picked album
  and recording into the files after `cleantitles.py`. The other steps run in the
  order above, with the shared helpers in `core.py`. A download started while another runs waits in a queue (kept in
  memory only, so closing the app forgets it); Activity lists it under Up Next.
  Stop ends the running one and the next starts; Stop All also empties the
  queue. A download and a genre re-file never run at the same time.
- My Playlists (`myplaylists.py`) reads and edits `playlists.txt`, keeping
  its comments; a "# Name" line right above a link names it. Update runs
  Update My Playlists as a download job
  (`playlistrun.py`: list the playlists, look for another copy of songs
  YouTube won't serve, download, tag, write .m3u8 files when that's on).
- Preferences (`appsettings.py`) go through `core.py`'s
  `load_settings()`/`save_settings()` into settings.json.
  The theme is kept in `app-prefs.json`.
- Double-clicking a song (or its play button) opens it in whatever Windows
  plays that file type with; Play on an album opens the album as a temporary
  playlist (`cache/now-playing.m3u8`) so the player queues it.
- The page uses Inter from `ui/fonts/` (SIL Open Font License), so the app
  makes no request to Google Fonts. A fresh install with no `library.db` yet
  opens to an empty library.
- `phoenixmp3.exe` opens this window. On a PC without WebView2 it says so and
  offers Microsoft's download page.

The same page also runs outside the app as a design mockup. Without
`?desktop` it loads `data.json`/`genres.json` snapshots and `demo.json`
(sample search results).

`node ui/tests/desktop_test.mjs` opens the real window with WebView2's
DevTools port and checks it end to end.

## Files

Top folder:

- `phoenixmp3.exe` starts the app with the bundled Python. It's built from
  `pipeline\launcher.cs` by `build-release.ps1`, so it isn't in git.
- `music_library\` is the default output folder (called `downloadswithmeta\` before;
  `installdir.py` renames it once, when either window opens).

Everything else is in `pipeline\`, which the app hides so the top folder is just
the exe and the music. Show hidden items in File Explorer to see it.

In `pipeline\`:

- `playlists.txt` is the list of saved playlist links (it used to sit next to
  the exe and is moved here once). `READ ME.txt` and `THIRD-PARTY-NOTICES.txt`
  are here too in a release; Preferences > About opens them.
- `app.pyw` is the app; `core.py` has what its parts share.
- `get-music.ps1` is a command line version that always uses the default settings.
- `config.yaml` is the beets config. The app writes `run-config.yaml` from its
  settings on every run and passes it to beets on top of this.
- `settings.json` holds the app settings.
- `downloaded.txt` is yt-dlp's list of downloaded video IDs. Anything in it is
  skipped. Delete a line to download that song again.
- `unavailable.txt` lists songs YouTube won't serve, so they don't count as new.
  That includes age-restricted ones (YouTube wants a sign-in to confirm your age).
  For those, album downloads and playlist updates look for someone else's upload
  of the same recording: same title, version and artist, and within 2 seconds of
  the real length. The window labels such songs as someone else's upload.
  Delete it to retry them.
- `replaced.txt` lists other uploads found for those songs. Labels sometimes
  pull an upload, and YouTube Music quietly plays a different one while the
  playlist still points at the old one. Update My Playlists searches YouTube Music
  (`findcopy.py`) and only takes a result by the same artist, the same version
  and within 10 seconds of the original length. A `-` means nothing matched.
  Delete a line to search for that song again.
- `library.db` is beets' database.
- `python\`, `bin\` (ffmpeg, ffprobe, deno, fpcalc), `libs\` (beets and its
  libraries) and `yt-dlp-master\` are the bundled dependencies. The libraries are
  built for Python 3.11 and won't load in other versions.

## Updating yt-dlp

When downloads start failing it's usually because YouTube changed something, and
a newer yt-dlp fixes it. The app does this itself (`updates.py`, Preferences >
Updates): once a day it asks GitHub for the newest yt-dlp and Deno, checks the
download against the published checksum, tries it, and swaps it in, keeping the
old copy (`yt_dlp.previous`, `deno.exe.previous`) and putting it back if the new
one doesn't run. Never during a download. Deno only updates within its major
version. A failed download that looks like an outdated yt-dlp offers "Update
yt-dlp" in Activity. A newer phoenixmp3 release is only pointed to (its version
is in `version.txt`, written by `build-release.ps1`).

By hand, if ever needed: download the latest source from
https://github.com/yt-dlp/yt-dlp and replace `yt-dlp-master\yt_dlp\` with the
new `yt_dlp` folder.

## Releases

The git repo only has the code. The dependencies are too big for it (ffmpeg is
over GitHub's 100 MB limit) and personal files are excluded in `.gitignore`.

To make a release zip, run this in the `pipeline` folder:

    .\build-release.ps1 -Version 1.1

It writes `dist\phoenixmp3-v1.1.zip` with everything bundled, and stops if any
personal file or your Windows user path ends up in it. Upload the zip as a new
release on GitHub.

If you set this up on a new PC, clone the repo and copy `python\`, `bin\`, `libs\`
and `yt-dlp-master\` from a release zip into `pipeline\`.
