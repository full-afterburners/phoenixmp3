# phoenixmp3 internals

This is the technical side. The README in the top folder covers normal use.

phoenixmp3 is a music library: one place for the music you already have (any folder, any format,
scanned in place) and for music you download (YouTube, Spotify / Apple Music links, search), tagged
from MusicBrainz, browsable (albums, artists, genres, the Explore map), with a playlist builder and
plain files (tagged songs, .m3u8 playlists) any player or device can use. It started as a YouTube
downloader for an iPod; ID3v2.3 tags and the "Cover size in files" setting remain from that, for older players.

## Music you put in a folder

Scan Music Folder (a card's Scan for New Songs on the Music Folders page) works in place:
`importfolder.strays()` finds audio files the library doesn't know (after `scan_preview` showed
them; songs more than 6 folders down only when ticked), `inplace.py` adds them where they are
(`phx_origin` "yours": never moved, renamed or converted), `cdmatch.py` matches each folder of 3+
songs as one album by track count and lengths, then `identify.py --library ids:` matches them as
their folder's setting allows: off (nothing written), fill (the file's real tags locked) or full.
Names guessed from file or folder names stay in the library until MusicBrainz confirms the song.
Other music folders work the same way; their songs are stored with full paths, so moving one, or
finding it under another drive letter, rewrites the start of those paths in one go
(`librarymove.rewrite_prefix`). `library.db` stays in the app; a copy (with settings, download
history and playlists) is kept in `<music folder>\.phoenixmp3-backup\` after every job, and a
hidden `.phoenixmp3` marker tells the library's folder apart from another one at the same path.

## How a download works

Every way in (a pasted link, a search, Import a Folder) puts files in `newdownloads\` and then
runs the same steps (Scan Music Folder is different: see "Music you put in a folder" above):

1. The files arrive. yt-dlp downloads the audio with the YouTube thumbnail and basic tags
   embedded (for AAC it keeps YouTube's own ~128 kbps stream; MP3 is converted at LAME V0).
   Import a Folder copies your files in their own format (converting FLAC/WAV/OGG/Opus/WMA/AIFF to
   the format setting only when the import sheet's "Convert" box is ticked).
2. `cover_art/squareart.py` crops the thumbnail to a square at the "Cover size in files" setting (300, 500
   or 1000 px), keeping YouTube's untouched thumbnail in `cache/yt-art/` for step 8's covers.
3. `cleantitles.py` tidies the tags, e.g. "Caamp - Moonsmoke (Official Audio)" becomes
   "Moonsmoke". It only removes repeated artist names and things like "(Official Video)",
   never version info like "(Live)" or "(Remix)". For a search pick, `presettags.py` then
   writes the picked MusicBrainz recording (and album) into the file.
4. `prunelib.py` removes library entries for songs that were deleted by hand, so beets
   doesn't skip them as duplicates.
5. `identify.py` decides, in one place, what each song is and which album it belongs to,
   and writes the tags into the file once:
   - the recording: a MusicBrainz id already in the file wins; otherwise beets' own matcher
     (AcoustID fingerprint plus a MusicBrainz search) with the main artist, not YouTube's list
     of everyone credited. Only a strong match is taken. Our plugin
     `beetsplugins/versionguard.py` makes it reject another version of the song ("take 2",
     live, remix, demo...); MusicBrainz's disambiguation note counts as part of its title
     ("Everlong", note "live, 2003..."), and a recording only live albums have counts as live.
     A live recording is used only when the title says "live", or when MusicBrainz has no
     other recording of the song. A file with no title (or "Track 01") is named from its file
     name ("07 - Basket Case"), and a file with no usable name at all can be named by the
     fingerprint alone, when AcoustID is near-certain and its recordings agree on one song;
   - the home album: the artist's own album, else EP, else single that has the song (never a
     compilation; no later than three years after the song came out), its track number and the
     year the album first came out. Remixes keep their own single;
   - credits: the first credited artist, everyone else as "(feat. X)" in the title.
   A MusicBrainz or AcoustID that doesn't answer is asked again (10, 30, 90 s); a song still
   without an answer is "pending" and is tried again after the next download.
   **Music you already had** (Import a Folder) keeps its own tags while the
   "Keep imported tags" setting is on (the default): `identify.py --keep-tags` puts back every
   field the file already had (title, artist, album, album artist, track, disc, year, genre),
   leaving out placeholders like "Unknown Artist" or "Track 01", so MusicBrainz only fills the
   gaps and adds its ids. The album fields stay together: MusicBrainz's track number, year and
   album ids are used only when its album has the same name as the file's (a compilation track
   stays on its compilation). squareart is skipped, so the file's own cover stays too. The kept
   fields go into the song's `phx_locked`, so albums.py, fillgenres and later Preferences checks
   leave them alone.
6. beets imports the files as they are now (`import -A`): it checks for duplicates and moves
   them into the music folder (or its downloads folder). A downloaded or imported copy of a
   song you already have is deleted (the original is still on YouTube or in the folder you
   imported from); files you put in the music folder yourself are never moved or deleted.
7. `albums.py` makes the album-wide decisions for the albums that got a song: the edition
   (the release holding the most of your songs of the album, so 13 standard songs plus 2 bonus
   tracks file all 15 under "Midnights (3am Edition)"), MusicBrainz's label for two albums of
   one artist with the same name ("Weezer (Green Album)"). It also stores each song's status (identified, unmatched,
   pending) and the fields an imported file kept. Fields named in a song's `phx_locked` (set by hand
   in the Edit sheet, or kept from an imported file) are
   never changed.
8. `dedupe.py` keeps one copy of a song that ended up in the library twice: the same
   MusicBrainz recording, or the same artist and title (ignoring "feat." and brackets,
   same version words), checked by comparing the audio all the way through, so a duet
   version or a live take is never taken for a duplicate. The better-quality copy
   stays; the other goes to the Recycle Bin, and playlist files point at the one kept.
   Then `cover_art/coverart.py` gives covers to new songs, songs moved to another album and files
   without art. Each album has one full-size "master" cover, kept by the app in the music
   folder's hidden `.phoenixmp3-art/` (named by its picture's hash, `.phxart` so players and
   galleries ignore it): the album's existing one, else the biggest of the files' own art,
   the Cover Art Archive (by release, then release group, 1200 px or the original) and
   YouTube's thumbnail. Each file gets a copy at the "Cover size in files" setting (baseline
   JPEG); `phx_art` / `phx_art_file` on the song say which master and size. Older songs keep
   their covers until Preferences > Find Better Covers (`cover_art/coverart.py --all`) runs; a size
   change offers `--files-only`. Locked covers kept from imported files stay in their files.
9. `fillgenres.py` gives each song one broad genre from tags, from the short
   list in `genres.txt`. Since 2026-12-01 Last.fm answers only paid (Pro) keys, so the
   tags come from songs' kept Last.fm tags, Last.fm itself when a Pro key is set in
   Preferences, and otherwise open data (`genresources.py`: MusicBrainz tags of the
   song, album and artist, then the album's Discogs genres and styles, then Wikidata's
   genres, all through MusicBrainz's ids and links; kept in `open_tags`). On 100 of
   the library's songs MusicBrainz alone gave a genre for 95 (Last.fm 96).
   What to do when a source closes: `dev/lastfm-replacement/PLAN.md` (the mapping is in the `lastgenre` part of `config.yaml`).
   `source` picks song, album or artist tags first; `family: sound` regroups
   sub-genres by name and `moves` re-parents chosen genres (see the comments in
   `config.yaml` and `fillgenres.py`). Each song's Last.fm tags are kept in the
   library (`lastfm_*` fields), so `python -m genre_filing.fillgenres <run-config> --refile
   [--since <unix time>]` can re-file genres with new settings without asking
   Last.fm again. Genre settings saved in the new window go to `my-genres.txt`
   and `my-genres.yaml` (personal, so updates don't overwrite them), which win
   over `genres.txt` and `config.yaml`. `--preview` counts exactly which songs
   new settings would move (kept tags only, changes nothing), and `--rules <folder>`
   reads those two files from another folder. YouTube's category ("Music") is blanked when downloading. Songs no
   source knows get no genre and are tried again after 30 days.
10. The sound step (`python -m sound_measuring.step`; the sound_measuring subsystem, see `sound_measuring\README.md`)
   measures how each song sounds for the Playlist Builder:
   tempo, loudness, brightness, beat strength and a major/minor leaning, from the
   whole song (one ffmpeg decode shared with listening, numpy; the tempo is voted
   from 45 s sections), and the song's shape (`sound_measuring\shape.py`): a
   barcode of 160 slices (the notes playing, how clearly, and how loud) kept in
   `barcodes.db` next to `library.db`, shown as the album's flag in the album side
   panels (Albums and Explore), plus how much the
   loudness swings, builds or winds down, its range and a quiet start or fade
   (`sound_swing`, `sound_build`, `sound_range`, `sound_intro`, `sound_outro`,
   `sound_lively`; stamped `sound_shape_of`). A strip is only shown while its stamp
   matches the library's, so another library never shows strips that aren't its own.
   The numbers go into the library only (`sound_*` fields), never into the files. Every song that needs it is
   measured in the same run, newest first (a whole imported library too); a
   replaced file is measured again.
   With "Listen for vocals and instruments" on (Preferences > Kept by the app, the default)
   it also listens to the whole song with `sound_measuring\listen.py`: Google's YAMNet sound classifier
   (Apache-2.0), ported to plain numpy, with its weights in `models\`. ffmpeg decodes the
   song at 16 kHz in a stream and one 0.96 s patch in four (about every 4 s, at most 90,
   spread over long songs) is heard, so an hour-long mix needs no more memory than a short
   song. It scores how much singing, rapping, acoustic instruments, electronic sounds and
   dance music it hears and keeps the top sounds heard (`sound_vocal`, `sound_speech`,
   `sound_acoustic`, `sound_electronic`, `sound_dance`, `sound_heard`), the model's own
   answer packed into one short field each (`sound_fp`: its fingerprint in 32 numbers,
   through the fixed table `models\sound_fp.npz`; `sound_cls`: 60 class scores), and
   distortion and sub-bass over the whole song (`sound_flat`, `sound_sub`). About 0.5-0.8 s
   a song more on a 4-thread laptop (longer songs take longer). Downloads hear new and
   replaced songs only; songs heard by an older listening version wait for Preferences >
   Listen Again (`python -m sound_measuring.step --upgrade`, `--all` for every song). Numpy runs one
   thread per song and the step measures one song per logical CPU (at most 8).
   A missing model file is reported once and the rest still runs.
11. `writeplaylists.py` writes an .m3u8 into `Playlists\` in the output folder for each
   synced playlist kept as a playlist (not the ones just for downloading) and each pasted
   playlist link.

The app shows a short summary. Everything each step prints goes to `last-run.log`.

### Downloading by search

Albums and songs can be found by name instead of a YouTube link:

1. `python -m music_finding.mbsearch albums|songs "<text>" ["<artist>"]` searches MusicBrainz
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
   IDs) into the files, so `identify.py` takes that exact recording.

### Spotify and Apple Music links

A pasted Spotify or Apple Music playlist, album or song link is a `service` download:

1. `servicelinks.py` reads the song list (title, artist, length; the album too on
   Apple Music) with one reader per service, since these are the parts that break
   when a service changes its page: `spotifylist.py` reads the public embed player
   page (`open.spotify.com/embed/...`), `applemusiclist.py` the public
   `music.apple.com` page. Neither needs an account: Spotify's Web API needs a
   Premium developer account and only shows the signed-in user's own playlists
   (since February 2026), and Apple's needs a paid developer membership. Both
   pages show only the first 100 songs of a playlist; the run says so when a
   playlist was cut. Spotify's " - 2009 Remaster" title notes are dropped and
   " - Live" becomes "(Live)", so the version check compares like with like.
   `python -m music_finding.servicelinks <link>` prints what a link reads as.
2. `findtracks.py` finds each song like an album's songs found one by one
   (same artist, same version, length within 10 s); songs with no match are
   listed as not found.
3. The found videos download, are tagged as usual (no `presettags`: there's no
   MusicBrainz id yet, `identify.py` finds it), and a playlist gets an .m3u8 in
   its own order (a synced one only when it's kept as a playlist).

A Spotify or Apple Music **playlist** can also be saved in Synced Playlists. Update
then runs it as its own `service` download (`"synced": true`) that searches only the
songs no earlier update tried: songs are recognised by title and artist (not by
place, since a synced playlist gains and loses songs), a song downloaded before is
skipped, one whose video never finished downloading gets that video again without a
search, and one waiting in Look Again is left for you to pick. When it's kept as a
playlist, its playlist file is rewritten in the playlist's current order each time.

Test: `dev/service-links/service_test.py` (a sandbox: a Spotify playlist cut to
3 songs and an Apple Music song link, really downloaded and tagged);
`service_test.py synced_job.py` updates a saved Spotify playlist three times
(first songs, one added at the top, nothing new).

### Look again (songs without a safe match)

Album and Spotify / Apple Music songs that came back "not found" (or age-restricted
with no exact re-upload) go on a list in `cache/missed.json` (`missedsongs.py`), kept
across restarts; found later, they leave it. The window asks about them when the
download queue is done and once at start. `lookagain.py` (run in the background, not
as a download) searches more results (`findcopy.LOOK_RESULTS`), fully checks the
closest few (`LOOK_CHECKED`) and lists them with `findcopy.refusals()`: the automatic
checks in words. Nothing is picked automatically. A pick must be one of the offered
uploads and downloads through its song's route: an album song as an album download with
that video (so `presettags` still writes the album and recording), a Spotify / Apple song
as a `service` download with `picks`, which fills its place in the playlist file
(`cache/service-lists.json` keeps each link's song list and the video for each place).
Test: `service_test.py lookagain_job.py`.

Downloading too much at once gets you blocked by YouTube for a while (HTTP 403).
The "pause between songs" setting spaces downloads out to avoid that, and if
YouTube refuses 3 songs in a row the app stops downloading and tags what it got.
Stop (or closing the window) ends a run, and anything that finished downloading
gets tagged on the next run.

## The Playlist Builder

`sound_measuring\table.py` and `sound_measuring\playlist.py` are the ready-to-use form of everything measured (read-only, cached in
`cache/soundmodel.npz` until the library changes): one row per song with its whole-song
sound numbers and the map's tag summary, each ranked within your library. Asked about a
playlist (`Api.playlist_model`), it learns that playlist from its songs against the rest
of the library in a few hundredths of a second and answers with a ranking of songs to
suggest, the songs that fit least (where each would sit among the library if the model
never saw it), where Refill should stop, how sure it is, and words for what sets the
playlist apart. Songs you turned down count three times against; with 1 or 2 songs it
ranks by nearness in the table. Songs not heard by the current listening version count
as not measured; with fewer than 3 measured songs it learns from tags alone.

The window's Playlist Builder (New Playlist) has two ways to build. **From sound
measurements** (the standard): start from songs, an album, an artist, a mood, a few words
or a loop on the map, then keep or skip 8 songs at a time; every answer teaches the playlist
model above (skips count three times against), with at most 2 songs per artist in each 8.
**Manually**: an empty list next to your library. The Builder itself shows the playlist as a
plain list, suggestions that learn from songs you turn down, Refill (stops before the sound
drifts: below the playlist's own weakest songs), what holds it together, songs worth a second
look, and the map in four layouts (Sounds alike, Style = acoustic to electronic, Mood, Tempo;
energy up). Every page fits the window. Right-click any song, album or artist in the app to
start a playlist from it or add it to one (the playlist being built or one of your own
files). "Hide songs already in a playlist" leaves those out of the 8, the suggestions and
Refill; the Songs page can filter by In a playlist / In no playlist.
`playlistmap.py` builds the map from the kept tags (Last.fm's and the open-data ones) and the
measured sound (cached in `cache/playlistmap.json` until the library changes): areas named
after their most typical tags, each song's similar songs, and sound ranked within your
library, so mood words like "rainy" or "gym" mean "compared with your other songs". The heard
scores are ranked too (ties share a rank, since many songs score 0) and become Vocals, Rap,
Electronic (acoustic at the low end) and Dance; songs not heard yet sit in the middle and are
left out of moods that need them. Explore keeps its own map (Sounds alike, Mood × Energy,
Custom) and song table. `localplaylists.py` saves playlists as .m3u8 files in `Playlists\`,
the same folder Synced Playlists uses, appends for Add to playlist, and says which songs are
in which file; files belonging to Synced Playlists open as a copy, since Update rewrites them.

## The app window

`app.pyw` is the app: an Apple Music-style window. Run it with
`.\python\pythonw.exe app.pyw`. What the steps share with the window is in `core.py`.

- It's a web page, `ui/index.html`, shown in a native window by pywebview
  (in `libs/`), which uses Microsoft Edge WebView2. WebView2 is built into
  Windows 10/11. `index.html` is only the shell; the styles are in `ui/css/` and
  the code in `ui/js/`, one file per part of the app (Albums, Edit Metadata,
  Genres, Get Music, Playlist Builder, Explore, Preferences...), loaded in a
  fixed order: `core.js` first, `main.js` (the page list and start-up) last.
- `app.pyw` serves `ui/` on 127.0.0.1:47613. The port stays fixed because the
  page's saved preferences belong to its address.
- The page asks Python for data through `window.pywebview.api`.
  `appdata.py` reads `library.db` read-only (sqlite `mode=ro`) and supplies:
  - the library and album covers,
  - the genre tree, with which songs fall under each genre,
  - popular albums per genre (ListenBrainz's listeners, or Last.fm with your own
    Pro key), fetched when a genre is opened and kept for 30 days.
- Covers aren't sent inside the library data: each album carries an address the local
  server answers (`/art/<master>/s.jpg` 168 px for tiles and rows, `m.jpg` 480 px for album
  pages and side panels, made from the full-size cover on first use and kept in
  `cache/art/`; `/art/file/<id>.jpg` is a thumbnail of the file's own art for songs with no
  full-size cover yet). The browser loads only covers on screen and keeps them, since an
  address changes whenever its picture does.
- Cover thumbnails, answers from outside services and the WebView2 profile are
  cached in `cache/`.
- Genre changes are saved for real (`genrerules.py`). Saving shows the exact
  number of songs that would move, and "Also re-file my library" runs
  `fillgenres.py --refile` in the background, with its progress in the status
  capsule.
- Get Music searches MusicBrainz live (`musicinfo.py`, using `mbsearch.py`).
  YouTube Music's search is asked first (`ytmsearch.py`, through yt-dlp, or
  Last.fm with your own Pro key), because it's ordered by popularity and
  MusicBrainz free text can miss the famous song entirely. Artists are ranked
  yours first, then exact name matches, then by popularity (matched by
  MusicBrainz id, so a famous band's numbers don't rub off on lookalikes). Clicking an artist
  opens their profile (`opendata.py`): MusicBrainz facts, releases and tags, a
  Wikimedia Commons photo, the English Wikipedia intro as a bio, and ListenBrainz
  listeners and top songs. Albums open with their editions and track list.
  Profiles and album pages are cached for a week in `cache/`. Where each outside
  source is used, and what to do if one closes: `dev/lastfm-replacement/PLAN.md`.
- Download on an album page or a pasted YouTube, Spotify or Apple Music link runs `downloadrun.py` in
  the background, with progress in Activity and the status capsule. Album
  songs are found with `findtracks.py` first; "found" ones download, "unsure"
  ones wait for "Download Anyway", and `presettags.py` writes the picked album
  and recording into the files after `cleantitles.py`. The other steps run in the
  order above, with the shared helpers in `core.py`. A download started while another runs waits in a queue (kept in
  memory only, so closing the app forgets it); Activity lists it under Up Next.
  Stop ends the running one and the next starts; Stop All also empties the
  queue. A download and a genre re-file never run at the same time.
- Synced Playlists (`myplaylists.py`) reads and edits `playlists.txt`, keeping
  its comments; a "# Name" line right above a link names it. Each card's
  "Playlist in the app" switch (`set_playlist_keep`) keeps it as a playlist or
  only downloads its songs; the second kind's links are the `playlists_songs_only`
  setting, and switching one off sends its file to the Recycle Bin. Update runs
  Update Synced Playlists as a download job
  (`playlistrun.py`: list the playlists, look for another copy of songs
  YouTube won't serve, download, tag, write .m3u8 files for the ones kept as
  playlists). `playlistdelete.py` deletes a playlist, with or without its songs
  (songs also in another playlist file stay).
  Saved Spotify / Apple Music playlists each update as their own `service`
  download (see "Spotify and Apple Music links").
- Preferences (`appsettings.py`) go through `core.py`'s
  `load_settings()`/`save_settings()` into settings.json.
  The theme is kept in `app-prefs.json`.
- Edit Metadata (the pencil on a song row, Edit on an album page, or ticked songs) opens
  one sheet. The page reads the songs with `song_details` and saves through download jobs,
  so an edit queues behind a running download instead of being refused:
  - `edit` runs `tageditor.py`. It covers fields (title, artist, album, album artist, year,
    track, track count, disc, genre), covers (a picked picture squared at full size by
    `coverart.square`, the Cover Art Archive's front cover, or another library song's cover;
    each becomes the song's full-size cover and its file gets the smaller copy) and undo.
    Changed fields are written to the file, the file moves and playlists follow. The beets
    fields behind each one go into `phx_locked` (`tageditor.LOCKS`), which identify,
    albums.py and fillgenres already respect. Before each edit, the old values, locks and
    covers are kept in `cache/edit-undo.json` for one Undo.
  - `auto` (click a lock, or "Back to automatic") removes those locks and clears an
    unlocked genre or fetches an unlocked cover again. If an identity field was
    unlocked, it runs `identify.py --library ids:<file>`. Then it runs the steps after
    matching.
  - `fix` ("Wrong song?" / "Wrong album?") runs `identify.py --library ids:… --pin`
    with the recording and/or release group the user picked. `musicinfo.fix_search`
    lists every recording (not one per song); `recording_groups` lists a recording's
    albums. A picked recording skips the version check. A picked album is the only one
    tried (`pinned_home`). A song the pick doesn't fit stays exactly as it was. The
    identity and album locks of the songs it fits go, since MusicBrainz now decides them.

  - `regenre` (Re-file Genre on an album page) runs `fillgenres.py --ids <file>`. It
    re-picks those songs' genre with the saved genre settings. A genre set in another
    program is picked again too, but one locked in the Edit sheet stays unless the
    sheet's box is ticked, which unlocks it first. Before it runs, the sheet shows
    `genrerules.songs_preview` (`fillgenres --preview --ids`, kept tags only).

  Library songs carry `lk`, their locked fields by the sheet's names, for the lock badges.
  Songs has an "Edited by Hand" filter, and Preferences > Set by hand has Show Them
  and Unlock All. Sandbox test: `dev/tag-editor/edit_test.py`.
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
DevTools port and checks it end to end; `node ui/tests/pages_test.mjs` opens
every page and fails on any script error. `ui/tests/bundle.mjs` puts the page's
css/ and js/ files back into one file for the mockup.

## Files

Top folder:

- `phoenixmp3.exe` starts the app with the bundled Python. It's built from
  `pipeline\launcher.cs` by `build-release.ps1`, so it isn't in git.
- `music_library\` is the default music folder; it can be moved anywhere from the
  Music Folders page. (Older releases called it `downloadswithmeta\`; `installdir.py`
  renames it once at start.)

Everything else is in `pipeline\`, which the app hides so the top folder is just
the exe and the music. Show hidden items in File Explorer to see it.

In `pipeline\`:

- `playlists.txt` is the list of saved playlist links (it used to sit next to
  the exe and is moved here once). `READ ME.txt` and `THIRD-PARTY-NOTICES.txt`
  are here too in a release; Preferences > About opens them.
- `app.pyw` is the app; `core.py` has what its parts share. The rest of the code is
  in one folder per part, each with a README of its own: `song_matching\` (what each
  song is, which album), `genre_filing\`, `cover_art\`, `sound_measuring\`,
  `music_finding\` (searches, Spotify / Apple Music links, other uploads, yt-dlp
  updates), `playlists\`, `library_management\` (import, scan, edits, delete, move)
  and `app_backend\` (the window's data, settings, search pages and the job runner).
  A step runs as `python -m <folder>.<module>` from `pipeline\`.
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
  playlist still points at the old one. Update Synced Playlists searches YouTube Music
  (`findcopy.py`) and only takes a result by the same artist, the same version
  and within 10 seconds of the original length. A `-` means nothing matched.
  Delete a line to search for that song again.
- `library.db` is beets' database. `barcodes.db` (beside it) holds each song's shape
  strip; delete it and the next sound step measures them again.
- `python\`, `bin\` (ffmpeg, ffprobe, deno, fpcalc), `libs\` (beets and its
  libraries), `yt-dlp-master\` and `models\` (the listening model, YAMNet) are the
  bundled dependencies. The libraries are built for Python 3.11 and won't load in
  other versions. `models\sound_fp.npz` is in git; the rest comes from a release zip.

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

    .\build-release.ps1 -Version 1.4

It writes `dist\phoenixmp3-v1.4.zip` with everything bundled, and stops if any
personal file or your Windows user path ends up in it. Upload the zip as a new
release on GitHub.

If you set this up on a new PC, clone the repo and copy `python\`, `bin\`, `libs\`,
`yt-dlp-master\` and `models\yamnet.npz` + `models\yamnet_class_map.csv` from a release
zip into `pipeline\`.
