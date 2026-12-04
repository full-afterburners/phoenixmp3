# library_management

The library's songs as files and entries: bringing music in, editing it by hand, deleting it, moving the
music folder, and forgetting files deleted outside the app. What a song *is* (matching, albums, genres) is
decided elsewhere (song_matching, genre_filing); this folder only adds, changes and removes.

## How music comes in

```
Import a Folder ──► importfolder.scan()   read-only; cache/import-plan.json + token; summary sheet
                ──► "import" job: importfolder.stage()   copies in their own format (convert only if asked),
                    replaces a song you have only when the folder's bitrate is higher (old file to the
                    Recycle Bin, its YouTube link carried over)
                ──► the usual tagging steps ──► importfolder.relink()

Scan (music put in the music folder by hand) ──► importfolder.strays() ──► inplace.py
                ──► Item.from_path + lib.add, phx_origin "yours" (never moved, renamed or converted),
                    a missing album/artist guessed from the folder (library only) ──► matching
```

## Files

| File | What it does |
|---|---|
| `importfolder.py` | `scan` (the plan), `stage` (copy / convert), `relink`, `load`, `strays` + `scan_preview` (Scan; `SOFT_DEPTH`) |
| `inplace.py` | `python -m library_management.inplace <run-config> <files.json> <out ids.json>` |
| `tageditor.py` | Edit Metadata: `python -m library_management.tageditor <run-config> <request.json>` (`fields` / `cover` / `undo` / `unlock`); `check` / `check_fix` validate before a job is queued; `LOCKS` maps sheet fields to beets fields and `phx_locked` names; `prepare_cover`; one level of Undo (`UNDO_FILE`) |
| `librarydelete.py` | `delete`: files to the Recycle Bin (`to_recycle_bin`), `beets remove`, playlist lines dropped |
| `librarymove.py` | `check`, `copy` (a music folder's tree), `rewrite_prefix` (path starts, one sqlite transaction) |
| `prunelib.py` | `python -m library_management.prunelib [run-config]`; refuses when the folder is missing or more than half the library (and > 10 songs) is missing at once |

## Who uses it

| Who | Uses |
|---|---|
| `downloadrun.py` | runs `prunelib`, `inplace`, `tageditor`; `importfolder.stage/relink/strays`, `librarymove` (move, Locate, forget jobs) |
| `app.pyw` | `importfolder.scan` / `scan_preview`, `librarydelete.delete`, `librarymove.check`, `tageditor` (checks, cover picks, Undo info) |
| `genre_filing/genrerules.py` | `tageditor.song_ids` |

## Files it reads and writes

In `pipeline/cache/` (one folder up): `import-plan.json`, `scan-files.json` / `scan-ids.json`,
`edit-request.json`, `edit-undo.json` + `edit-undo/`, `edit-covers/`. Music files: only through the
guards in `core` (`is_yours`, `may_write`); hand edits always write the file.

## Tests

- Unit: `tests/test_importfolder_files.py`.
- Sandbox: `dev/tag-editor/edit_test.py`, `dev/keep-tags/keep_test.py` + `notags_test.py` (Import, keep tags),
  `dev/music-folder/folder_test.py` (Scan, move, Locate, forget), `cd_test.py`, `dev/cover-art/art_test.py`
  (covers set in Edit Metadata).
