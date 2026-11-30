
#  phoenixmp3

Takes youtube playlists, albums or singles and downloades the audio. Tags them with metadata from musicbraniz so they are ready to use on any device.


## Getting it

Go to the Releases section on the right side of this page, open the newest one, and
download the big zip file under Assets (around 150 MB). Don't use the green "Code"
button or the "Source code" zips. Those don't have the stuff the app needs to run.

Before you unzip it, right-click the zip, go to Properties and tick "Unblock" at the
bottom. Otherwise Windows complains about every file. Then right-click it again,
choose Extract All, and put the folder wherever you want to keep it.

Open the folder and double-click phoenixmp3. That folder only shows phoenixmp3 and
music_library, where your songs go. The app itself lives in a hidden pipeline folder.

## Using it

Go to Get Music and search for an album, song or artist, or paste a YouTube link.
Pick the album (and the edition, if there's more than one), tick the songs you want and
hit Download. Click an artist's name to see their profile with all their albums. You can
watch it work in Activity. Your songs go into the music_library folder: Music Folder at
the bottom of the sidebar opens it, and Show in Folder on an album opens it at that album.

If there are playlists you keep adding songs to, add them in My Playlists. After that,
Update checks those playlists for new songs that have been added and downloads them.

Preferences has the format (AAC or MP3), where songs go and the rest of the settings.
Songs MusicBrainz couldn't match keep YouTube's tags; Preferences > Songs without a match
looks them up again (or checks every song again with the current rules). Songs you put
straight into your music folder are added with Preferences > Scan Music Folder. Music you
import or scan keeps the tags and cover it already has; MusicBrainz only fills in what's
missing (Preferences > Keep imported tags turns this off).

To fix a song's tags yourself, click the pencil on its row (or Edit on an album page, or tick
several songs and click Edit). You can change the title, artist, album, year, track number,
genre and cover. If a song got matched to the wrong song or album, Wrong song? / Wrong album?
lets you pick the right one on MusicBrainz. Anything you change stays as you set it: no
download or re-check changes it again, and a little lock shows on the song. Click the lock
to let phoenixmp3 work that field out again; Preferences > Set by hand lists every song
you've edited and can unlock them all. Right after saving, Undo puts the last edit back.
Re-file Genre on an album page picks the album's genre again with your genre settings,
showing what would change first.

phoenixmp3 needs Microsoft Edge WebView2, which comes with Windows 11 and with Edge on
Windows 10. If it's missing, phoenixmp3 says so and offers Microsoft's download page.

YouTube changes stuff every now and then, which breaks downloading. phoenixmp3 keeps
its YouTube downloader (yt-dlp) up to date by itself, once a day; Preferences > Updates
shows the versions and has Check Now. It also tells you when a new phoenixmp3 is out.


Only download stuff you're allowed to, for your own use. This is built on a bunch of
free open source tools (yt-dlp, beets, FFmpeg, Python and others), there's a list in
THIRD-PARTY-NOTICES.txt in the download.
