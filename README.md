
#  phoenixmp3

Takes youtube playlists, albums or singles and downloades the audio. Tags them with metadata from musicbraniz so they are ready to use on any device.


## Getting it

Go to the Releases section on the right side of this page, open the newest one, and
download the big zip file under Assets (around 150 MB). Don't use the green "Code"
button or the "Source code" zips. Those don't have the stuff the app needs to run.

Before you unzip it, right-click the zip, go to Properties and tick "Unblock" at the
bottom. Otherwise Windows complains about every file. Then right-click it again,
choose Extract All, and put the folder wherever you want to keep it.

Open the folder and double-click phoenixmp3. The first time, it asks where your music should
live: pick any folder (one that already has your music is fine, on any drive) or let it make a
music_library folder next to the app. The app itself lives in a hidden pipeline folder.

## Using it

Go to Get Music and search for an album, song or artist, or paste a YouTube, Spotify or
Apple Music link. Pick the album (and the edition, if there's more than one), tick the songs you want and
hit Download. Click an artist's name to see their profile with all their albums. You can
watch it work in Activity. Downloads go into your music folder (or the downloads folder inside
it). Show in Folder on an album opens it at that album.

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
A pick is downloaded like the rest of its album or playlist. Look Again in Activity opens the list.

Music Folders, at the bottom of the sidebar, shows each music folder as a card:
- **Scan for New Songs** brings in music you put in that folder yourself (a CD collection, an old
  library). It shows what it found first, and the songs stay exactly where they are: nothing is
  moved, renamed or converted. Songs more than 6 folders down are left out unless you tick them.
- **Matching** decides how much MusicBrainz may change that music: Off (leaves your files alone),
  Fill gaps (keeps your tags, fills in what's missing) or Full (sets every tag). Set folder by
  folder gives any folder inside its own setting. A folder of a whole CD is matched as one album.
- **Move…** copies your music somewhere else and keeps using the same library; **Use Another
  Folder…** starts a new library somewhere else or opens one saved there.
- **Add a Music Folder…** adds another folder, on another drive if you like. If its drive is
  unplugged, its songs just wait; **Locate…** finds it again if it comes back under another letter.
- A copy of your library is saved inside the main music folder after every change, so after a
  reinstall or on another PC, picking that folder offers to restore it. You can name any folder.

If there are playlists you keep adding songs to, add them in My Playlists. After that,
Update checks those playlists for new songs that have been added and downloads them.

Preferences has the format (AAC or MP3) and the rest of the settings; where songs go and how
they're named is on the Music Folders page. Songs MusicBrainz couldn't match keep YouTube's
tags; Preferences > Songs without a match looks them up again (or checks every song again with
the current rules). Music you import with Import a Folder (Get Music or the Music Folders page)
keeps the tags and cover it already has; MusicBrainz only fills in what's missing (untick "Keep the
tags these files already have" on the import sheet to turn this off).

To fix a song's tags yourself, click the pencil on its row (or Edit on an album page, or tick
several songs and click Edit). You can change the title, artist, album, year, track number,
genre and cover. If a song got matched to the wrong song or album, Wrong song? / Wrong album?
lets you pick the right one on MusicBrainz. Anything you change stays as you set it: no
download or re-check changes it again, and a little lock shows on the song. Click the lock
to let phoenixmp3 work that field out again; Preferences > Set by hand lists every song
you've edited and can unlock them all. Right after saving, Undo puts the last edit back.
Re-file Genre on an album page picks the album's genre again with your genre settings,
showing what would change first.

Genres come from MusicBrainz (and Discogs and Wikidata when MusicBrainz has nothing). Last.fm
used to supply them, but since December 2026 it only answers apps with a paid Last.fm Pro key.
Songs you already had keep the genres Last.fm gave them. If you have Last.fm Pro, paste your
own API key in Preferences > Genres and Last.fm is used again. Artist pages now get their
bio from Wikipedia, tags from MusicBrainz, and listeners and top songs from ListenBrainz, and
search puts the most played first by asking YouTube Music. Popular albums in Browse by
Genre come from ListenBrainz.

phoenixmp3 needs Microsoft Edge WebView2, which comes with Windows 11 and with Edge on
Windows 10. If it's missing, phoenixmp3 says so and offers Microsoft's download page.

YouTube changes stuff every now and then, which breaks downloading. phoenixmp3 keeps
its YouTube downloader (yt-dlp) up to date by itself, once a day; Preferences > Updates
shows the versions and has Check Now. It also tells you when a new phoenixmp3 is out.


Only download stuff you're allowed to, for your own use. This is built on a bunch of
free open source tools (yt-dlp, beets, FFmpeg, Python and others), there's a list in
THIRD-PARTY-NOTICES.txt in the download.
