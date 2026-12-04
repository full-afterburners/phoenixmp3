# song_matching, deciding what each song is: its MusicBrainz recording, its home album and edition, its
# credits, and whether it's already in the library. Its own folder so it can be read, tested and changed
# on its own; README.md beside this file explains it.
#
#   cleantitles  tidies YouTube-style tags before anything else (python -m song_matching.cleantitles)
#   presettags   writes a search pick into the files (python -m song_matching.presettags)
#   identify     recording -> home album -> release/track -> credits, once per song
#                (python -m song_matching.identify)
#   tagnames     what counts as a real tag; names from file and folder names
#   cdmatch      a folder put in by hand matched as one album, CD-ripper style (python -m song_matching.cdmatch)
#   albums       album-wide decisions after import: edition, names, locks (python -m song_matching.albums)
#   dedupe       songs in the library twice: one copy stays (python -m song_matching.dedupe)
