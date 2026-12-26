
#  phoenixmp3

All your music in one place. phoenixmp3 brings in the music you already have, whatever folder
it's in and whatever format it is, lets you download more (from YouTube, or by pasting a Spotify or
Apple Music link), and tags everything with MusicBrainz so it all looks right. Then you can look
through your library by album, artist, genre or sound, build playlists, and take it with you on
your phone, an iPod or any other player.


## Getting it

Go to the Releases section on the right side of this page, open the newest one, and
download the big zip file under Assets (around 160 MB). Don't use the green "Code"
button or the "Source code" zips. Those don't have the stuff the app needs to run.

Before you unzip it, right-click the zip, go to Properties and tick "Unblock" at the
bottom. Otherwise Windows complains about every file. Then right-click it again,
choose Extract All, and put the folder wherever you want to keep it.

Open the folder and double-click phoenixmp3. The first time, it asks where your music
lives: pick any folder (one that already has your music is fine, on any drive) or let it make a
music_library folder next to the app. The app itself lives in a hidden pipeline folder.

phoenixmp3 needs Microsoft Edge WebView2, which comes with Windows 11 and with Edge on
Windows 10. If it's missing, phoenixmp3 says so and offers Microsoft's download page.

## Your music

Music Folders, at the bottom of the sidebar, shows each music folder as a card:
- **Scan for New Songs** brings in the music in that folder (a CD collection, an old library,
  whatever you've got). It shows what it found first, and the songs stay exactly where they are,
  in their own format (FLAC, WAV, OGG and the rest included): nothing is moved, renamed or
  converted. Songs more than 6 folders down are left out unless you tick them.
- **Matching** decides how much MusicBrainz may change that music: Off (leaves your files alone),
  Fill gaps (keeps your tags, fills in what's missing) or Full (sets every tag). Set folder by
  folder gives any folder inside its own setting. A folder of a whole CD is matched as one album.
- **Move…** copies your music somewhere else and keeps using the same library; **Use Another
  Folder…** starts a new library somewhere else or opens one saved there.
- **Add a Music Folder…** adds another folder, on another drive if you like. If its drive is
  unplugged, its songs just wait; **Locate…** finds it again if it comes back under another letter.
- A copy of your library is saved inside the main music folder after every change, so after a
  reinstall or on another PC, picking that folder offers to restore it. You can name any folder.

**Import a Folder** (on Get Music or the Music Folders page) is the other way in: it *copies*
music from somewhere else (a USB stick, an old library) into your music folder, and skips songs you
already have unless the folder's copy is better quality. It keeps the tags and cover the files
already have; MusicBrainz only fills in what's missing (untick "Keep the tags these files already
have" on the import sheet to turn this off). Every file keeps its own format (FLAC stays FLAC),
like Scan for New Songs. If an older player (an iPod) can't play FLAC, WAV, OGG and the like, tick
"Convert the FLAC, WAV… files" on the import sheet and they're converted to your format setting
(AAC or MP3); M4A and MP3 files are never re-encoded.

## Getting more music

The search box in the sidebar looks through your own library first; Find Music to Get on its results (or a
search your library has nothing for) goes on to Get Music.

Go to Get Music and search for an album, song or artist, or paste a YouTube, Spotify or
Apple Music link. Pick the album (and the edition, if there's more than one), tick the songs you want and
hit Download. Click an artist's name to see their profile with all their albums. You can
watch it work in Activity. Downloads go into your music folder (or the downloads folder inside
it), as AAC or MP3 (Preferences).

A Spotify or Apple Music link (a playlist, album or song) downloads its songs from YouTube Music:
each song is looked for there by artist, version and length, and songs without a safe match are
listed instead of swapped for something else. A playlist also gets a playlist file in the same order.
The playlist has to be public (on Apple Music: shared), and only its first 100 songs can be read,
because that's all either service shows without signing in. Liked Songs has no link, so copy those
songs into a playlist first.

Songs that find no safe match on YouTube Music (from an album or a Spotify / Apple Music link) are
kept for later. When the downloads are done, phoenixmp3 asks whether to look again: it shows the
closest uploads and why each was turned down ("different version: Classic Version", "20 s longer",
"different artist"). Listen first if you like, then pick one, skip the song, or decide later.
A pick is downloaded like the rest of its album or playlist. Look Again in Activity opens the list, and
searches YouTube Music again (the bar at the top and Activity show how far it's got).

If there are YouTube, Spotify or Apple Music playlists you keep adding songs to, add them in Synced
Playlists. After that, Update checks those playlists for new songs and downloads them. A Spotify or
Apple Music playlist has to be public (on Apple Music, shared), only its first 100 songs can be read,
and only songs it hasn't looked for before are searched for on YouTube Music.

## Looking through it

- **Albums** opens on a wall of every cover, sorted by colour (or switch to a grid, or Record
  Boxes: a record store counter with a box per genre; drag down through a box to flip records, drag
  sideways for the next box, click the front record to play it). Click one to see it, play it or open the
  album. Its panel shows the album's shape: one strip per song, read left to right, brighter where it's
  louder and coloured by the notes playing, so verses, choruses and quiet bridges show up and the songs
  stack into a striped flag (Explore's album panel has it too). Complete Albums lights up the albums you
  have every song of. Leave the wall alone for a few minutes (or press Wall Show) and it fills the screen
  and drifts slowly, like a screensaver, with the song playing in the corner;
  Preferences > Appearance sets when and how fast.
- **Artists** shows everyone in your library, ringed in their main genre's colour. An artist's page
  has their albums, their sound compared with the rest of your library, and who they sound like.
- **Songs** lists every song with its audio quality (format and bitrate, e.g. "AAC 128 kbps", which is
  what YouTube gives; "FLAC 16-bit/44.1 kHz" for lossless files). Sort by it, or pick one quality
  (Hi-Res, Lossless, High, Standard, Low) to find songs worth replacing with a better copy. An album's
  page shows its quality too.
- **Genres** shows your library as a genre chart, and Browse by Genre on Get Music shows popular
  albums in any genre.
- **Explore** puts every song on a map where songs that sound alike sit together, and has a
  table, a timeline of genres by year, an artist map, a genre treemap and sound comparisons. phoenixmp3
  listens to each whole song once (tempo, energy, mood, vocals, rap, acoustic, electronic, dance, and its
  shape: steady or swinging, building up, quiet start, fading out) to place it. When an update listens more
  closely, Preferences > Listen Again has the songs you already have heard again.
- **Playing:** every Play button plays right in phoenixmp3, with a bar at the bottom of the window:
  previous, play/pause, next, shuffle, repeat, volume, and a scrubber that shows the song's shape. Songs
  play at an even loudness when they have ReplayGain. A song row plays its album or playlist on from that
  song; right-click anything for Play Next or Add to Queue, and the bar's list button shows the queue.
  Space plays and pauses. The Visualizer button on the bar fills the window with a scene that moves to the music
  (Escape closes it). In Explore and the Playlist Builder, rest the pointer on a song to hear its
  liveliest part (the speaker button on each map turns that off). Prefer VLC or Media Player? Preferences
  > Playing > Play songs in: Your usual player.

## Playlists

Circle songs on the Explore map (or pick them from the table) to start a playlist, or open the
**Playlist Builder**: add songs by search or mood (calm, party, focus… or by shape: steady, builds up,
loud throughout, quiet start, fades out), get suggestions that fit what's already there, and
save it. Playlists are saved as .m3u8 files in the Playlists folder inside your music folder, so other
players can use them too. Synced Playlists lists every playlist file under Playlist Files, and you can
play or edit any of them.

Each synced playlist is either **kept as a playlist** (Update downloads its new songs and keeps it as a
playlist in the app and the sidebar) or **just for downloading** (its songs come into your library, and that's
all). Add Playlist asks which, and the "Playlist in the app" switch on its card changes it any time:
off sends its playlist file to the Recycle Bin (your songs stay), on again rebuilds it with the next
Update. **Delete…** (on a card, or on any playlist's page, yours too) asks whether to delete just the
playlist or the playlist and its songs. Songs that are also in another playlist always stay, and deleted
songs go to the Recycle Bin.

## Fixing tags

To fix a song's tags yourself, click the pencil on its row (or Edit on an album page, or tick
several songs and click Edit). You can change the title, artist, album, year, track number,
genre and cover. If a song got matched to the wrong song or album, Wrong song? / Wrong album?
lets you pick the right one on MusicBrainz. Anything you change stays as you set it: no
download or re-check changes it again, and a little lock shows on the song. Click the lock
to let phoenixmp3 work that field out again; Preferences > Set by hand lists every song
you've edited and can unlock them all. Right after saving, Undo puts the last edit back.
Re-file Genre on an album page picks the album's genre again with your genre settings,
showing what would change first.

Songs MusicBrainz couldn't match keep the tags they came with; Preferences > Songs without a
match looks them up again (or checks every song again with the current rules).

Genres come from MusicBrainz (and Discogs and Wikidata when MusicBrainz has nothing). Last.fm
used to supply them, but since December 2026 it only answers apps with a paid Last.fm Pro key.
Songs you already had keep the genres Last.fm gave them. If you have Last.fm Pro, paste your
own API key in Preferences > Genres and Last.fm is used again. Artist pages get their
bio from Wikipedia, tags from MusicBrainz, and listeners and top songs from ListenBrainz, and
search puts the most played first by asking YouTube Music. Popular albums in Browse by
Genre come from ListenBrainz.

## Taking it with you

Everything phoenixmp3 keeps is ordinary files in your music folder: tagged songs with their covers
and .m3u8 playlists, so any player or sync tool can use them. Downloads are made to work on older
players too: MP3s get ID3v2.3 tags, which old iPods need.

**Covers** come in two sizes. phoenixmp3 keeps a big copy of every album's cover for itself
(Preferences > Cover size in the app: up to 1200 px, the original size, or the same as the files' if
you want the app as small as possible), so covers look sharp in the app. Nothing is ever enlarged. The cover inside each song file is
a smaller copy, at the size Preferences > Cover size in files picks: Small (300 px) for older players
like iPods, Rockbox or SanDisk players, Medium (500 px, the default), or Large (1000 px) for phones,
car screens and Plex. Sync tools such as iTunes and iOpenPod make their own small copies for an iPod,
so any size works with them. Preferences > Find Better Covers finds big covers for the albums you
already have (your files' own art first, then the Cover Art Archive, then YouTube) and updates their
files to the chosen size.

The full-size covers are in a hidden `.phoenixmp3-art` folder inside your music folder, so they move
with it. If you copy music onto a player by hand, copy the artist folders (or the Downloads folder),
not the whole music folder: the hidden folders would only take up space there.

## Staying up to date

YouTube changes stuff every now and then, which breaks downloading. phoenixmp3 keeps
its YouTube downloader (yt-dlp) up to date by itself, once a day; Preferences > Updates
shows the versions and has Check Now. It also tells you when a new phoenixmp3 is out.

Only want it for the music you already have? Preferences > Add-ons switches off Downloads (Get Music,
Look Again and the daily yt-dlp update; Import and Scan still work), or just its Search or Synced
Playlists, or Sound (measuring new songs, Explore). Nothing is deleted, and switching one back on
brings it all back.


Only download stuff you're allowed to, for your own use. This is built on a bunch of
free open source tools (yt-dlp, beets, FFmpeg, Python and others), there's a list in
THIRD-PARTY-NOTICES.txt in the download.
