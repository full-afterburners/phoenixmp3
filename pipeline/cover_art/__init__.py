# cover_art, the cover art subsystem: every album's full-size cover (kept by the app) and the smaller copy
# that goes into the music files. Its own folder so it can be read, tested and changed on its own;
# README.md beside this file explains the whole of it.
#
#   coverart   masters, where covers come from, the Covers step and Find Better Covers
#              (python -m cover_art.coverart)
#   squareart  squares the covers of new downloads before beets sees them, keeping YouTube's original
#              thumbnail for coverart (python -m cover_art.squareart)
