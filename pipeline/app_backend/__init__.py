# app_backend, what the window (app.pyw) stands on: the library as the page sees it, Preferences and the
# music folders, Get Music's search and artist pages, and the job runner every download, import and edit
# goes through. Its own folder so it can be read, tested and changed on its own; README.md beside this
# file explains it.
#
#   downloadrun  the job queue: runs each step of the other subsystems as its own process
#   appdata      read-only library data for the page (songs, albums, covers, genre tree, quality)
#   appsettings  Preferences, the music folders, backup and restore
#   musicinfo    Get Music's search, artist and album pages
#   opendata     artist page extras from open data (Wikipedia bio, MusicBrainz tags, ListenBrainz)
