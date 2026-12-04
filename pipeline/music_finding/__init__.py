# music_finding, finding music to download: MusicBrainz and YouTube Music searches, Spotify / Apple Music
# links, another upload when YouTube won't serve a song, Look Again, and keeping yt-dlp current.
# Its own folder so it can be read, tested and changed on its own; README.md beside this file explains it.
#
#   mbsearch        MusicBrainz search (python -m music_finding.mbsearch)
#   ytmsearch       YouTube Music's search, for "most played first"
#   findtracks      an album's / a link's songs on YouTube Music (python -m music_finding.findtracks)
#   findcopy        another upload of a song YouTube won't serve (python -m music_finding.findcopy)
#   servicelinks    Spotify / Apple Music links -> a song list, through
#   spotifylist     the Spotify embed page reader
#   applemusiclist  the Apple Music page reader
#   missedsongs     songs nothing safe was found for, kept for Look Again
#   lookagain       the wider search behind Look Again (python -m music_finding.lookagain)
#   updates         the daily yt-dlp / deno update
