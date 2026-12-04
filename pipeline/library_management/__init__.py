# library_management, the library's files and entries: bringing music in (Import a Folder, Scan), hand
# edits (Edit Metadata), deleting songs, moving the music folder, forgetting deleted files.
# Its own folder so it can be read, tested and changed on its own; README.md beside this file explains it.
#
#   importfolder   Import a Folder (scan, stage the copies, relink) and the strays Scan finds
#   inplace        songs put in the music folder added where they are (python -m library_management.inplace)
#   tageditor      Edit Metadata's writes, locks, covers and Undo (python -m library_management.tageditor)
#   librarydelete  songs to the Recycle Bin, out of the library and the playlists
#   librarymove    moving a music folder: check, copy, rewrite path starts
#   prunelib       forgets songs whose file was deleted (python -m library_management.prunelib)
