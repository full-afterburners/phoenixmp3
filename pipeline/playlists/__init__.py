# playlists, the playlist subsystem: Synced Playlists (saved YouTube / Spotify / Apple Music links kept up
# to date), the .m3u8 files every player reads, the Playlist Builder's files and its map of the library.
# Its own folder so it can be read, tested and changed on its own; README.md beside this file explains it.
#
#   myplaylists     the saved links in playlists.txt (add, remove, names, what's new)
#   playlistrun     the Synced Playlists parts of a download job (check, swap, write files)
#   writeplaylists  .m3u8 files in <music folder>/Playlists (python -m playlists.writeplaylists)
#   localplaylists  the Playlist Builder's .m3u8 files: list, read, save
#   playlistmap     the Playlist Builder's map of the library (tags + measured sound)
