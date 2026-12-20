"""downloadrun.songs_to_write(): whether a job added songs `beet write` would write (added since the job started, not
music you put in the folder). Without any, beets says "No matching items to write." and exits 1, which marked an
Update with no new songs, and every Scan, as finished with a problem (sandbox, 2026-12-20)."""
import sqlite3

import core
from app_backend import downloadrun


def _library(path, songs):
    db = sqlite3.connect(path)
    db.execute("create table items (id integer primary key, added real)")
    db.execute("create table item_attributes (id integer primary key, entity_id integer, key text, value text)")
    for i, (added, origin) in enumerate(songs, 1):
        db.execute("insert into items (id, added) values (?, ?)", (i, added))
        if origin:
            db.execute("insert into item_attributes (entity_id, key, value) values (?, 'phx_origin', ?)", (i, origin))
    db.commit()
    db.close()
    return path


def test_new_downloads_are_written(tmp_path):
    db = _library(tmp_path / "library.db", [(100.0, None), (200.0, None)])
    assert downloadrun.songs_to_write(150.0, db)


def test_nothing_new_means_nothing_to_write(tmp_path):
    db = _library(tmp_path / "library.db", [(100.0, None)])
    assert not downloadrun.songs_to_write(150.0, db)


def test_music_you_put_in_the_folder_is_never_written(tmp_path):
    db = _library(tmp_path / "library.db", [(200.0, core.ORIGIN_YOURS)])
    assert not downloadrun.songs_to_write(150.0, db)


def test_no_library_yet(tmp_path):
    assert not downloadrun.songs_to_write(150.0, tmp_path / "missing.db")
    assert not (tmp_path / "missing.db").exists()   # opened read-only: never creates an empty one
