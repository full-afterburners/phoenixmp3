# genre_filing, the genre subsystem: one broad genre per song (rock, jazz, folk...) from tags, and the
# genre settings the window edits. Its own folder so it can be read, tested and changed on its own;
# README.md beside this file explains the whole of it.
#
#   fillgenres    the Genres step: tags -> beets' genre tree -> the nearest listed genre
#                 (python -m genre_filing.fillgenres)
#   genresources  where tags come from without Last.fm: MusicBrainz, Discogs, Wikidata
#   genrerules    the window's genre settings: read, count a change, save, re-file the library
