# sound_measuring, the sound measuring subsystem: measures how every song sounds, on this computer, and gets those numbers ready for
# the features that read them (the Playlist Builder, Explore). Its own folder so it can be read, tested
# and changed on its own; README.md beside this file explains the whole of it.
#
#   step      the step run after downloads/imports and by Preferences > Listen Again  (python -m sound_measuring.step)
#   basic     the whole-song measurements: tempo, loudness, brightness, beat, major/minor
#   stream    the whole song decoded in a stream: the clips to listen to, distortion, sub-bass
#   listen    the listening model (YAMNet in numpy): what it hears, its fingerprint, packing
#   tags      every song's tags and stored numbers from library.db, and the tag summary
#   table     everything measured as one ranked table (cached), and the heard counts
#   playlist  the playlist model: suggestions, misfits, how sure, recipe words
#   fields    every library field name the subsystem uses
#
# Nothing is imported here on purpose: sound_measuring.step must hold numpy to one thread before numpy loads.
