# The phoenixmp3 window. It's a web page (ui/index.html) shown in a native window through
# pywebview, which uses Microsoft Edge WebView2 (built into Windows 10/11). The page asks
# Python for data through window.pywebview.api (the Api class below); appdata.py does
# the reading, read-only. The page is served from a private 127.0.0.1 port.
#
#   pythonw app.pyw [--debug-port <port>]   (the port opens WebView2's DevTools protocol, for UI tests)
import functools
import http.server
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path

PIPELINE = Path(__file__).resolve().parent
LIBS = PIPELINE / "libs"
BIN = PIPELINE / "bin"
UI = PIPELINE / "ui"
LOG = PIPELINE / "app.log"
UI_PORT = 47613   # arbitrary, out of the common ranges
NOW_PLAYING = PIPELINE / "cache" / "now-playing.m3u8"   # an album handed to the music player
MAX_PLAY = 500
MAX_SHAPES = 5000      # song shapes asked for at once (an album, a side panel)
AUTO_DELAY = 20          # seconds after opening before the daily update check
AUTO_WAIT = 2 * 3600     # how long an automatic update waits for a running download

# Same environment the pipeline steps get (see child_env in core.py), set before beets is imported.
sys.path[:0] = [str(LIBS), str(PIPELINE)]
os.environ["BEETSDIR"] = str(PIPELINE)
os.environ["FPCALC"] = str(BIN / "fpcalc.exe")
os.environ["PATH"] = str(BIN) + os.pathsep + os.environ.get("PATH", "")
os.environ["PYTHONNOUSERSITE"] = "1"
os.environ["PYTHONUTF8"] = "1"
os.environ["PYTHONIOENCODING"] = "utf-8"

logging.basicConfig(filename=LOG, filemode="w", level=logging.INFO, encoding="utf-8",
                    format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("app")


WEBVIEW2_URL = "https://developer.microsoft.com/microsoft-edge/webview2/"
MB_OK, MB_YESNO, MB_ICONERROR, IDYES = 0x0, 0x4, 0x10, 6


def tell(text: str, ask: bool = False) -> bool:
    """A plain Windows message box: pythonw has no console, so it's the only way to say what went wrong.
    With ask=True it has Yes/No and returns whether Yes was picked."""
    try:
        import ctypes
        return ctypes.windll.user32.MessageBoxW(None, text, "phoenixmp3", (MB_YESNO if ask else MB_OK) | MB_ICONERROR) == IDYES
    except (AttributeError, OSError):
        return False


try:
    import webview  # noqa: E402  (needs libs on sys.path)

    import addons  # noqa: E402

    from app_backend import appdata  # noqa: E402
    from app_backend import appsettings  # noqa: E402
    import core  # noqa: E402
    from app_backend import downloadrun  # noqa: E402
    from genre_filing import genrerules  # noqa: E402
    import installdir  # noqa: E402
    from app_backend import musicinfo  # noqa: E402
    from app_backend import songaudio  # noqa: E402
    from app_backend import songmeasures  # noqa: E402
    from library_management import importfolder  # noqa: E402
    from library_management import librarydelete  # noqa: E402
    from library_management import librarymove  # noqa: E402
    from playlists import localplaylists  # noqa: E402
    from music_finding import missedsongs  # noqa: E402
    from playlists import myplaylists, playlistdelete  # noqa: E402
    from playlists import playlistmap  # noqa: E402
    from sound_measuring import playlist as sound_playlist  # noqa: E402
    from sound_measuring import shape as sound_shape  # noqa: E402
    from sound_measuring import table as sound_table  # noqa: E402
    from library_management import tageditor  # noqa: E402
    from music_finding import updates  # noqa: E402
except Exception:
    # pythonw has no console: without this a broken install would just show nothing at all
    log.exception("the window's parts didn't load")
    tell("phoenixmp3 couldn't start: part of it is missing or damaged. Download it again from the "
         "Releases page. (Details are in pipeline\\app.log.)")
    sys.exit(1)


class Api:
    """Everything the page can ask Python for. Public methods become window.pywebview.api.*;
    each runs on its own thread, and an exception rejects the page's promise with its message."""

    def __init__(self) -> None:
        self._refile = genrerules.Refile()   # underscore: not exposed to the page
        self._downloads = downloadrun.DownloadRun()
        self._look = missedsongs.LookAgain()   # "look again" for songs without a YouTube match
        self._busy = threading.Lock()   # a download and a re-file both change the library: one at a time
        self._picked: Path | None = None   # the folder picked in Change…, until use_picked_folder
        self._full = threading.Lock()   # the Wall Show's full screen: one switch at a time
        self._full_on = False
        self._was_maximized = False
        self._first_library: Future | None = None   # read while the window opens (_read_ahead), for the page's first load

    def _read_ahead(self) -> None:
        """Start reading the library while the window is still opening, so the page doesn't wait for it."""
        reader = ThreadPoolExecutor(max_workers=1)
        self._first_library = reader.submit(appdata.library)
        reader.shutdown(wait=False)

    def preview_genres(self, rules: dict) -> dict:
        """Exactly how many songs these (unsaved) genre settings would move."""
        return _logged("counting genre changes", genrerules.preview, rules)

    def save_genres(self, rules: dict, refile: bool) -> dict:
        """Save the genre settings; refile=True also re-files the library in the background."""
        with self._busy:
            if refile is True and self._downloads.running():
                raise genrerules.RulesError("a download is running; save again when it's finished")
            return _logged("saving genre settings", genrerules.save, rules, self._refile, refile is True)

    def start_download(self, job: dict) -> dict:
        """job: {"kind": "links", "urls": [...]}, {"kind": "service", "url"} (Spotify / Apple Music),
        {"kind": "album", "release_id", "picks": [...]}, {"kind": "playlists", "urls": [...]} and the
        other kinds in downloadrun.py. Queued behind a running download ("queued": true).
        Update Synced Playlists becomes one job for the YouTube playlists and one per Spotify /
        Apple Music playlist (myplaylists.update_jobs); one of those already queued doesn't stop the rest."""
        raw = [job]
        if isinstance(job, dict) and job.get("kind") == "playlists" and isinstance(job.get("urls"), list):
            raw = myplaylists.update_jobs([u for u in job["urls"] if isinstance(u, str)]) or [job]
        # may ask MusicBrainz: not under the lock
        checked = [_logged("checking a download", downloadrun.parse_job, j) for j in raw]
        with self._busy:
            if self._refile.running():
                raise ValueError("genres are being re-filed; download when that's finished")
            if updates.installing():
                raise ValueError("yt-dlp is being updated; download again in a minute")
            answer, refused = None, None
            for c in checked:
                try:
                    answer = _logged("starting a download", self._downloads.start, c)
                except ValueError as e:   # already running or queued
                    refused = e
            if answer is None:
                raise refused
            return answer

    def delete_songs(self, song_ids: list) -> dict:
        """Files to the Recycle Bin, songs out of the library and the playlist files. Not while a
        download or a genre re-file changes the library."""
        with self._busy:
            if self._downloads.running():
                raise ValueError("a download is running; delete when it's finished")
            if self._refile.running():
                raise ValueError("genres are being re-filed; delete when that's finished")
            return _logged("deleting songs", librarydelete.delete, song_ids)

    # ---------- Edit Metadata (the edit sheet; the changes themselves run as "edit"/"auto" jobs) ----------

    def song_details(self, song_ids: list) -> list:
        """Every field the edit sheet shows for these songs, with which are set by hand (read-only)."""
        return _logged("reading songs to edit", appdata.song_details, song_ids)

    def choose_cover(self) -> dict | None:
        """Pick a picture with Windows' file dialog; it's squared and kept under a token for a "cover"
        edit. None if the dialog was cancelled."""
        picked = webview.windows[0].create_file_dialog(
            webview.FileDialog.OPEN, directory=str(Path.home() / "Pictures"),
            file_types=("Pictures (*.jpg;*.jpeg;*.png;*.webp;*.gif;*.bmp)", "All files (*.*)"))
        if not picked:
            return None
        return _logged("reading a picture for a cover", tageditor.prepare_cover, picked[0])

    def cover_preview(self, kind: str, ref) -> dict:
        """A cover from the Cover Art Archive ("caa", release group id) or a library song ("song", id)."""
        return _logged("getting a cover to show", tageditor.preview, kind, ref)

    def fix_search(self, kind: str, text: str, artist: str | None = None) -> list:
        """"Wrong song?" / "Wrong album?": MusicBrainz's recordings or albums, every version listed."""
        return _logged("searching MusicBrainz for a match", musicinfo.fix_search, kind, text, artist)

    def recording_groups(self, rec_id: str) -> list:
        """The albums a recording is on, for "Which album?"."""
        return _logged("listing a song's albums", musicinfo.recording_groups, rec_id)

    def genre_preview(self, song_ids: list) -> dict:
        """What Re-file Genre would give these songs with the saved genre settings (kept tags only)."""
        return _logged("previewing a genre re-file", genrerules.songs_preview, song_ids)

    def download_status(self) -> dict:
        return self._downloads.status()

    def stop_download(self, everything: bool = False) -> bool:
        """Stop the running download; the next queued one starts unless everything is True."""
        return self._downloads.stop(everything is True)

    def library_album(self, name: str, artist: str) -> dict:
        """How many tracks an album in your library has, from MusicBrainz ({} when it doesn't know it)."""
        return _logged("looking up an album's track count", musicinfo.library_album, name, artist)

    def unqueue_download(self, qid: int) -> bool:
        """Take a download that hasn't started yet out of the queue."""
        return self._downloads.unqueue(qid)

    # ---------- Look again: songs a download found no safe YouTube match for (missedsongs.py) ----------

    def missed_songs(self) -> dict:
        """{"songs": the waiting songs with their candidates, "look": the look-again run's status}."""
        keep = ("key", "title", "credit", "length", "why", "from", "seen", "cands", "looked", "error")
        return {"songs": [{k: x.get(k) for k in keep} for x in _logged("reading songs without a match", missedsongs.songs)],
                "look": self._look.status()}

    def look_again(self, keys: list) -> dict:
        if not isinstance(keys, list) or not all(isinstance(k, str) for k in keys):
            raise ValueError("bad song list")
        return _logged("looking again", self._look.start, keys)

    def missed_seen(self) -> None:
        _logged("marking songs without a match as seen", missedsongs.mark_seen)

    def skip_missed(self, keys: list) -> None:
        if not isinstance(keys, list) or not all(isinstance(k, str) for k in keys):
            raise ValueError("bad song list")
        _logged("skipping songs without a match", missedsongs.drop, keys)

    def pick_missed(self, picks: list) -> dict:
        """Download the picked uploads, each through its song's own route (album or link). Picked songs
        leave the list once their download is queued."""
        groups = _logged("checking the picks", missedsongs.pick_jobs, picks)
        checked = [(_logged("checking a download", downloadrun.parse_job, j), keys) for j, keys in groups]   # all, before starting any
        started = 0
        for job, keys in checked:
            with self._busy:
                if self._refile.running():
                    raise ValueError("genres are being re-filed; download when that's finished")
                if updates.installing():
                    raise ValueError("yt-dlp is being updated; download again in a minute")
                _logged("starting a download", self._downloads.start, job)
            missedsongs.drop(keys)   # only songs whose download is queued leave the list
            started += 1
        return {"downloads": started, **self._downloads.status()}

    def open_youtube(self, video: str) -> None:
        """Open a candidate in the browser, to listen before picking it."""
        if not (isinstance(video, str) and downloadrun.VIDEO_ID.match(video)):
            raise ValueError("bad YouTube video id")
        os.startfile(f"https://music.youtube.com/watch?v={video}")

    def open_wikipedia(self, title: str) -> None:
        """Open the English Wikipedia article an artist page's bio came from (its attribution link)."""
        if not (isinstance(title, str) and 0 < len(title) <= 300 and title.isprintable()):
            raise ValueError("bad article title")
        os.startfile("https://en.wikipedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"), safe=""))

    # ---------- Updates (updates.py) ----------

    def update_status(self) -> dict:
        return _logged("reading update status", updates.status)

    def check_updates(self) -> dict:
        """Ask GitHub now (Preferences > Check Now)."""
        return _logged("checking for updates", updates.check, True)

    def install_update(self, tool: str) -> dict:
        """Install the newest yt-dlp or Deno now; refused while a download or a re-file runs."""
        self._reserve_update()
        return _logged(f"updating {tool}", updates.install, tool)

    def _reserve_update(self) -> None:
        with self._busy:   # the same lock downloads start under, so one can't begin halfway through
            if self._downloads.running():
                raise ValueError("a download is running; update when it's finished")
            if self._refile.running():
                raise ValueError("genres are being re-filed; update when that's finished")
            if not updates.reserve():
                raise ValueError("an update is already running")

    def set_auto_update(self, on: bool) -> dict:
        return _logged("saving the update setting", updates.set_auto, on is True)

    def open_release_page(self) -> None:
        """phoenixmp3's newest release on GitHub (only ever that page)."""
        os.startfile(updates.status()["app"]["url"])

    def _auto_update(self) -> None:
        """Once a day, a while after the window opens: check, and install newer download tools when no
        download or re-file is running (waiting up to AUTO_WAIT for one to finish). Runs on its own thread."""
        time.sleep(AUTO_DELAY)
        try:
            if not updates.auto_enabled():
                return
            updates.check()
            # yt-dlp and deno are only used for downloads: not updated while Downloads is switched off
            for tool in updates.pending() if addons.on("downloads") else []:
                for _ in range(AUTO_WAIT // 60):
                    try:
                        self._reserve_update()
                        break
                    except ValueError:
                        time.sleep(60)
                else:
                    log.info("skipped updating %s: busy the whole time", tool)
                    continue
                updates.install(tool)
                log.info("updated %s automatically", tool)
        except Exception:   # noqa: BLE001 - a failed update must never bother the window; it's retried next start
            log.exception("automatic update failed")

    def refile_library(self) -> None:
        """Re-file every song's genre with the settings in use (Preferences > Re-file my library)."""
        with self._busy:
            if self._downloads.running():
                raise ValueError("a download is running; re-file when it's finished")
            if self._refile.running():
                raise ValueError("genres are already being re-filed")
            _logged("starting a re-file", self._refile.start)

    # ---------- Preferences ----------

    def match_counts(self) -> dict:
        """{"total", "unmatched"}: songs without a MusicBrainz match (Preferences > Check Unmatched Songs)."""
        return _logged("counting unmatched songs", appdata.match_counts)

    def sound_counts(self) -> dict:
        """{"total", "now", "older", "never"}: songs heard by this listening version, an older one, or never
        (Preferences > Listen Again)."""
        return _logged("counting heard songs", sound_table.heard_counts)

    def song_shapes(self, song_ids: list) -> dict:
        """{id: base64 strip}: the barcodes of these library songs that have one (sound_measuring.shape; album pages
        and side panels draw them). Read-only."""
        if not isinstance(song_ids, list) or len(song_ids) > MAX_SHAPES:
            raise ValueError("bad song list")
        if not all(isinstance(i, int) and not isinstance(i, bool) for i in song_ids):
            raise ValueError("bad song id")
        return _logged("reading song shapes", lambda: sound_shape.strips(song_ids))

    def get_settings(self) -> dict:
        # the player's key comes with the settings the page reads at start, so the first Play doesn't wait for it
        return {**_logged("reading settings", appsettings.get), "player_key": songaudio.KEY}

    def _not_downloading(self) -> None:
        # Settings are locked while a download runs: the page would show settings the running
        # download isn't using.
        if self._downloads.running():
            raise ValueError("a download is running; change settings when it's finished")

    def save_settings(self, changes: dict) -> dict:
        self._not_downloading()
        return _logged("saving settings", appsettings.save, changes)

    def check_lastfm(self) -> str:
        """Ask Last.fm one thing with the key in use: "" when it answers, else why not (in words)."""
        try:
            musicinfo.lastfm("artist.getInfo", artist="Radiohead")
            return ""
        except (OSError, ValueError) as e:
            return " ".join(str(e).split())[:200]

    def set_theme(self, theme: str) -> dict:
        return _logged("saving the theme", appsettings.set_theme, theme)

    def set_start_page(self, page: str) -> dict:
        return _logged("saving the start page", appsettings.set_start, page)

    def set_wall_show(self, minutes: int) -> dict:
        return _logged("saving the Wall Show time", appsettings.set_wall_show, minutes)

    def set_wall_across(self, covers: int) -> dict:
        return _logged("saving the Wall Show size", appsettings.set_wall_across, covers)

    def set_wall_speed(self, speed: int) -> dict:
        return _logged("saving the Wall Show speed", appsettings.set_wall_speed, speed)

    def wall_fullscreen(self, on: bool) -> bool:
        """The Wall Show fills the screen (on) and gives the window back afterwards (off). Python's full
        screen, not the page's: the page's needs a click or key press, and an idle show starts without one.
        Only switches when the state differs, so a repeated call never flips it the wrong way."""
        return _logged("switching full screen for the Wall Show", self._fullscreen, on is True)

    def _fullscreen(self, on: bool) -> bool:
        with self._full:
            if on == self._full_on:
                return on
            w = webview.windows[0]
            form = w.native   # pywebview's WinForms form; its own restore always comes back un-maximised
            if on:
                self._was_maximized = form is not None and str(form.WindowState) == "Maximized"
            w.toggle_fullscreen()
            self._full_on = on
            if not on and self._was_maximized:
                w.maximize()
            return on

    def scan_import_folder(self) -> dict | None:
        """Pick a folder of music you already have and see what importing it would do (reads only;
        nothing is copied until an import job starts). None if the picker was cancelled."""
        picked = webview.windows[0].create_file_dialog(webview.FileDialog.FOLDER, directory=str(Path.home() / "Music"))
        if not picked:
            return None
        return _logged("scanning a folder to import", importfolder.scan, picked[0])

    # ---------- the music folder (where it is, whether it's there) ----------

    def _pick(self, start: Path) -> str | None:
        picked = webview.windows[0].create_file_dialog(webview.FileDialog.FOLDER, directory=str(start if start.is_dir() else Path.home()))
        return picked[0] if picked else None

    def music_status(self) -> dict:
        """{"state": ok | missing | other, "folder", "first_run"}. Seeing the folder again wakes a job waiting for it."""
        st = _logged("checking the music folder", appsettings.music_status)
        if st["state"] == "ok":
            self._downloads.folder_back()
        return st

    def first_folder(self, choose: bool) -> dict | None:
        """The first-start screen: choose=True asks with Windows' folder picker (None if cancelled),
        False uses music_library next to the app."""
        path = self._pick(Path.home() / "Music") if choose is True else None
        if choose is True and not path:
            return None
        return _logged("setting the music folder", appsettings.first_folder, path)

    def pick_folder(self) -> dict | None:
        """Preferences > Music folder > Change…: the folder picker. The pick is kept here (the page never
        sends paths back) for use_picked_folder; returns what the page needs to offer the right choices."""
        self._not_downloading()
        path = self._pick(Path(appsettings.get()["folder"]))
        if not path:
            return None
        p = _logged("checking a music folder", appsettings.check_folder, path)
        self._picked = p
        same = p.resolve() == Path(appsettings.get()["folder"]).resolve()
        try:   # what moving there means: size, room, files in the way (the reason when it can't)
            move, why = librarymove.check(Path(appsettings.get()["folder"]), p), ""
        except (OSError, ValueError) as e:
            move, why = None, str(e)
        return {"folder": str(p), "has_music": appsettings.has_music(p), "songs": core.library_size(),
                "same": same, "backup": core.backup_info(p), "move": move, "move_problem": why}

    def use_picked_folder(self, how: str) -> dict:
        """how: "switch" (an empty library just points there), "fresh" (a new library there; the old
        library.db kept as a backup), "restore" (a new library there from the backup in it) or "move"
        (a queued job copies the music there, then uses it)."""
        if not self._picked or how not in ("switch", "fresh", "restore", "move"):
            raise ValueError("pick the folder again")
        path, self._picked = str(self._picked), None
        if how == "move":
            return self.start_download({"kind": "move", "dest": path})
        with self._busy:
            if self._downloads.running() or self._refile.running():
                raise ValueError("something is running; change the folder when it's finished")
            if how == "switch":
                return _logged("changing the music folder", appsettings.set_folder, path)
            # the current library (if it has songs) is kept as a backup file, then the new folder is used
            n = _logged("starting a new library", appsettings.start_fresh if core.library_size() else appsettings.set_folder, path)
            if how == "fresh":
                return n
            return _logged("restoring a library", appsettings.restore_library, False)

    def folder_info(self) -> dict:
        """The Music Folder page: where the music is, whether it's there, downloads, the backup."""
        return _logged("reading the music folder", appsettings.folder_info)

    def restore_library(self) -> dict:
        """The first-start screen's "Restore it": the library backed up in the folder just picked."""
        with self._busy:
            if self._downloads.running():
                raise ValueError("a download is running")
            return _logged("restoring a library", appsettings.restore_library, False)

    def back_up_now(self) -> dict:
        """The Music Folder page's Back Up Now."""
        with self._busy:
            if self._downloads.running():
                raise ValueError("a download is running; it backs up when it's finished")
            st = appsettings.music_status()
            if st["state"] != "ok":
                raise ValueError("your music folder isn't there")
            _logged("backing up the library", core.backup_library, core.load_settings())
            return appsettings.folder_info()

    def choose_downloads(self) -> dict | None:
        """Where downloads go: the music folder or a folder inside it (Windows' folder picker)."""
        self._not_downloading()
        path = self._pick(Path(appsettings.get()["downloads"]))
        if not path:
            return None
        return _logged("changing the downloads folder", appsettings.set_downloads, path)

    def music_subfolders(self, rel: str = "", root: int = 0) -> list:
        """The folders inside one folder of a music folder ("" = the top; root 0 = main, 1.. = extra)."""
        return _logged("listing the music folder", appsettings.subfolders, rel, root)

    def set_matching(self, folder: str, mode: str, root: int = 0) -> dict:
        """How much matching may change music you put in a music folder: folder "" = its default."""
        self._not_downloading()
        return _logged("saving a matching setting", appsettings.set_matching, folder, mode, root)

    # ---------- other music folders (music added where it is, never downloaded into) ----------

    def add_extra_folder(self) -> dict | None:
        """Music Folder > Add a Music Folder…: Windows' folder picker; None if cancelled."""
        self._not_downloading()
        path = self._pick(Path.home() / "Music")
        if not path:
            return None
        return _logged("adding a music folder", appsettings.add_extra, path)

    def move_extra_folder(self, root: int) -> dict | None:
        """An extra folder's Move…: the picker, then a queued "move" job (copy, check, then its songs' paths)."""
        self._not_downloading()
        path = self._pick(Path.home())
        if not path:
            return None
        return self.start_download({"kind": "move", "root": root, "dest": path})

    def scan_preview(self, root: int) -> dict:
        """What Scan for New Songs would bring in from one music folder (reads only)."""
        return _logged("looking for new songs", importfolder.scan_preview, root)

    def set_folder_label(self, root: int, label: str) -> dict:
        """A music folder's own name on the Music Folders page ("" = show its path)."""
        return _logged("naming a music folder", appsettings.set_label, root, label)

    def remove_extra_folder(self, root: int) -> dict:
        """An extra folder's Remove: a queued "forget" job takes its songs out of the library (files stay)."""
        return self.start_download({"kind": "forget", "root": root})

    def locate_folder(self, root: int) -> dict | None:
        """"It moved" (another drive letter, renamed): pick where it is now. The folder must carry this
        library's marker; nothing is copied. Main folder: the setting; an extra one: its songs' paths."""
        path = self._pick(Path.home())
        if not path:
            return None
        with self._busy:
            if self._downloads.running() or self._refile.running():
                raise ValueError("something is running; find the folder when it's finished")
            p = _logged("finding a music folder", appsettings.check_locate, root, path)
            if root == 0:
                appsettings.moved_to(p)
            else:
                old = Path(core.load_settings()["extra_folders"][root - 1]["path"])
                _logged("finding a music folder", downloadrun.DownloadRun.relocate, root, old, p)
        self._downloads.folder_back()
        return appsettings.folder_info()

    def recycle_old_folder(self) -> dict:
        """After a move: the old music folder to the Recycle Bin (only that folder, only once)."""
        old = self._downloads.moved_from
        if not old or not old.is_dir():
            raise ValueError("there's no old music folder to remove")
        now = Path(appsettings.get()["folder"]).resolve()
        if old.resolve() == now or old.resolve() in now.parents:
            raise ValueError("that folder holds your music now")
        _logged("putting the old music folder in the Recycle Bin", librarydelete.to_recycle_bin, old)
        self._downloads.moved_from = None
        return {"folder": str(old)}

    def _missing_why(self, default: str) -> str:
        """A song's file isn't there: say so, or say the whole music folder isn't."""
        st = appsettings.music_status()
        if st["state"] != "ok":
            return f"your music folder ({st['folder']}) isn't there; plug the drive in, then try again"
        return default

    # ---------- Synced Playlists ----------

    def add_playlist(self, url: str, name: str, keep: bool = True) -> list:
        return _logged("adding a playlist", myplaylists.add, url, name, keep)

    def set_playlist_keep(self, url: str, keep: bool) -> list:
        """A synced playlist kept as a playlist, or only for downloading its songs (its playlist file goes to
        the Recycle Bin; the page's Update writes one again for a playlist kept)."""
        def change():
            out = myplaylists.set_keep(url, keep)
            if keep is False:
                playlistdelete.drop_file(url)
            return out
        with self._busy:
            if self._downloads.running():
                raise ValueError("a download is running; change it when it's finished")
            return _logged("changing what a playlist is for", change)

    def playlist_delete_plan(self, target: dict) -> dict:
        """What deleting a playlist would do: its songs, and how many stay for being in another playlist."""
        p = _logged("reading a playlist to delete", playlistdelete.plan, target)
        return {k: v for k, v in p.items() if k != "deletes"} | {"deletes": len(p["deletes"])}

    def delete_playlist(self, target: dict, with_songs: bool) -> dict:
        """Deletes a playlist (a synced one stops syncing), with its songs if asked. Not while a download or
        a genre re-file changes the library."""
        with self._busy:
            if self._downloads.running():
                raise ValueError("a download is running; delete when it's finished")
            if self._refile.running():
                raise ValueError("genres are being re-filed; delete when that's finished")
            return _logged("deleting a playlist", playlistdelete.delete, target, with_songs)

    def check_playlist(self, url: str) -> dict:
        """New songs in one saved playlist (yt-dlp lists it; nothing downloads)."""
        return _logged("checking a playlist", myplaylists.check, url)

    # ---------- the Playlist Builder ----------

    def playlist_map(self) -> dict:
        """The map of the library (areas, positions, similar songs, sound); built once per library change."""
        return _logged("building the playlist map", playlistmap.load)

    def playlist_model(self, ids: list, skips: list | None = None, exclude: list | None = None, judge: bool = True) -> dict:
        """What the playlist model makes of these songs (sound_measuring.playlist.answer): the ranking (never a
        skipped or excluded song; skips teach it too), misfits, the Refill floor, sure, recipe words and the mode
        it used. judge=False skips the held-out rounds (the keep/skip loop). Read-only, so it doesn't wait for downloads."""
        return _logged("asking the playlist model", sound_playlist.answer, ids, None, skips or [], exclude or [], bool(judge))

    def playlist_files(self) -> list:
        """Every .m3u8 in the music folder's Playlists, with whether Synced Playlists owns it."""
        return _logged("listing playlist files", localplaylists.list_all)

    def open_playlist_file(self, name: str) -> dict:
        return _logged("opening a playlist file", localplaylists.read, name)

    def save_playlist_file(self, name: str, song_ids: list, replace: bool = False) -> dict:
        return _logged("saving a playlist file", localplaylists.save, name, song_ids, bool(replace))

    def add_to_playlist(self, name: str, song_ids: list) -> dict:
        """Right-click > Add to playlist: appends to one of your own playlist files (never a synced one)."""
        return _logged("adding to a playlist file", localplaylists.add, name, song_ids)

    def playlist_membership(self) -> dict:
        """{song id: [playlist names]} for the Songs page's In playlists filter and column."""
        return _logged("reading which songs are in playlists", localplaylists.membership)

    # ---------- the music folder and the files around the app ----------

    def open_music_folder(self) -> None:
        """Open the music folder in File Explorer."""
        folder = appdata.output_dir(appdata.load_settings())
        if not folder.is_dir():
            raise ValueError(f"your music folder ({folder}) isn't there; plug the drive in, then try again")
        os.startfile(folder)

    def show_song(self, song_id: int) -> None:
        """Open File Explorer at one song's file, selected."""
        path = _logged("finding a song's file", appdata.song_file, song_id)
        if not path.is_file():
            raise ValueError(self._missing_why("that song's file isn't there any more"))
        subprocess.Popen(["explorer", "/select,", str(path)])

    def play(self, song_ids: list) -> int:
        """Play library songs in whatever Windows opens them with (VLC, Media Player...). One song
        opens as itself; several (an album) go into a temporary .m3u8 so the player queues them
        in order. Only ids from the library: the page never sends a path. Returns how many."""
        if not isinstance(song_ids, list) or not 1 <= len(song_ids) <= MAX_PLAY:
            raise ValueError("bad song list")
        if not all(isinstance(i, int) and not isinstance(i, bool) for i in song_ids):
            raise ValueError("bad song id")
        paths = []
        for i in song_ids:   # a song removed since the page loaded is skipped, not the whole album
            try:
                p = appdata.song_file(i)
            except ValueError:
                continue
            if p.is_file():
                paths.append(p)
        if not paths:
            raise ValueError(self._missing_why("that song's file isn't there any more" if len(song_ids) == 1
                                               else "those songs' files aren't there any more"))
        if len(paths) == 1:
            os.startfile(paths[0])
            return 1
        NOW_PLAYING.parent.mkdir(exist_ok=True)
        NOW_PLAYING.write_text("#EXTM3U\n" + "".join(f"{p}\n" for p in paths), encoding="utf-8")
        os.startfile(NOW_PLAYING)
        return len(paths)

    def player_key(self) -> str:
        """The secret in the built-in player's song addresses (/song/<key>/<id>), new at every start."""
        return songaudio.KEY

    def song_measures(self, song_id: int) -> dict | None:
        """The playing song's sound measurements as ranks in the library, for the visualizer. Read-only."""
        if not isinstance(song_id, int) or isinstance(song_id, bool):
            raise ValueError("bad song id")
        return _logged("reading a song's measurements", songmeasures.measures, song_id)

    def set_play_in(self, where: str) -> dict:
        """Preferences > Playing: "app" (the built-in player) or "usual" (whatever Windows opens songs with)."""
        return _logged("saving where songs play", appsettings.set_play_in, where)

    def open_doc(self, name: str) -> None:
        """The read me or the third-party notices (both in the pipeline folder of a release)."""
        docs = {"readme": [PIPELINE / "READ ME.txt", PIPELINE.parent / "README.md"],
                "notices": [PIPELINE / "THIRD-PARTY-NOTICES.txt"]}
        found = next((p for p in docs.get(name, []) if p.is_file()), None)
        if not found:
            raise ValueError("that file only comes with the release download")
        os.startfile(found)

    def refile_status(self) -> dict:
        return self._refile.status()

    def load(self, name: str) -> dict:
        loaders = {"data": appdata.library, "genres": appdata.genres}
        if name not in loaders:
            raise ValueError(f"unknown data set: {name!r}")
        early = None
        if name == "data":   # used once: any later load reads the library as it is then
            early, self._first_library = self._first_library, None
        try:
            return early.result() if early else loaders[name]()
        except Exception:
            log.exception("loading %s failed", name)
            raise

    def genre_albums(self, tag: str) -> list:
        if not isinstance(tag, str) or not tag.strip() or len(tag) > 100:
            raise ValueError("bad genre name")
        return _logged(f"popular albums for {tag}", appdata.genre_albums, tag.strip().lower())

    def search(self, kind: str, text: str, artist: str | None = None) -> list:
        """MusicBrainz search: kind is albums, songs or artists."""
        return _logged(f"searching {kind}", musicinfo.search, kind, text, artist)

    def artist_profile(self, mbid: str) -> dict:
        return _logged("loading an artist profile", musicinfo.artist, mbid)

    def album_page(self, group_id: str) -> dict:
        return _logged("loading an album", musicinfo.album, group_id)

    def release_tracks(self, release_id: str) -> dict:
        return _logged("loading an edition", musicinfo.release, release_id)


def _logged(what: str, fn, *args):
    """Run fn, logging unexpected failures; settings the page got wrong (RulesError) aren't logged as crashes."""
    try:
        return fn(*args)
    except genrerules.RulesError:
        raise
    except (OSError, ValueError) as e:   # offline, a service said no, bad input: the page shows it
        log.warning("%s failed: %s", what, e)
        raise
    except Exception:
        log.exception("%s failed", what)
        raise


class ExclusiveServer(http.server.ThreadingHTTPServer):
    # Windows lets a second program bind a port marked reuse-address, so the "port taken" fallback
    # would never happen and two windows could end up sharing one address.
    allow_reuse_address = False


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    NO_KEEPING = "no-store"   # always show the current page after an update
    caching = NO_KEEPING
    # keep-alive: a page of covers is a hundred small requests, and HTTP/1.0 opened a connection for each
    protocol_version = "HTTP/1.1"
    # The page's scripts are JavaScript modules, which WebView2 refuses unless served as JavaScript; without this
    # the type comes from the Windows registry, which some machines map to text/plain for .js.
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def log_message(self, format, *args):   # pythonw has no console to log to
        pass

    def end_headers(self):
        self.send_header("Cache-Control", self.caching)
        super().end_headers()

    def do_GET(self):
        self.caching = self.NO_KEEPING   # one handler answers every request on a kept-open connection: only _art changes it, for its cover
        if self.path.startswith("/art/"):
            self._art()
        elif self.path.startswith("/song/"):
            try:
                self._song()
            except (ConnectionError, OSError) as e:   # the player moved on (a seek, the next song) mid-send
                if not isinstance(e, ConnectionError):
                    log.warning("couldn't send a song (%s): %s", self.path, e)
                self.close_connection = True
        else:
            super().do_GET()

    def _song(self):
        """The built-in player's audio (app_backend/songaudio.py): a library song by id, with the run's key."""
        req = songaudio.parse(self.path)
        song = songaudio.lookup(req.song_id) if req else None
        if not song or not song.path.is_file():
            self.send_error(404)
            return
        if req.info:
            return self._send_bytes(songaudio.info(song), "application/json")
        if song.converted:
            return self._send_converted(song, req.start)
        size = song.path.stat().st_size
        try:
            part = songaudio.byte_range(self.headers.get("Range"), size)
        except ValueError:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        first, last = part or (0, size - 1)
        self.send_response(206 if part else 200)
        self.send_header("Content-Type", songaudio.TYPES[song.path.suffix.lower()])
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(last - first + 1))
        if part:
            self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
        self.end_headers()
        with open(song.path, "rb") as f:
            f.seek(first)
            left = last - first + 1
            while left > 0:
                data = f.read(min(songaudio.CHUNK, left))
                if not data:
                    break
                self.wfile.write(data)
                left -= len(data)

    def _send_converted(self, song, start: float):
        """A format the window can't play, as FLAC made while it plays; no length, so the connection closes."""
        proc = songaudio.convert(song, start)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "audio/flac")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            while data := proc.stdout.read(songaudio.CHUNK):
                self.wfile.write(data)
        finally:
            proc.kill()
            proc.wait()

    def _send_bytes(self, data: bytes, kind: str):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _art(self):
        """A cover (appdata.parse_art_path). Its address changes whenever the picture does (a full-size
        cover's name is its picture's hash; a thumbnail's carries its time), so the browser may keep it."""
        found = appdata.parse_art_path(self.path)
        try:
            data = appdata.art_bytes(*found) if found else None
        except OSError as e:
            log.warning("couldn't read a cover (%s): %s", self.path, e)
            data = None
        if not data:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(len(data)))
        self.caching = "max-age=31536000, immutable"
        self.end_headers()
        self.wfile.write(data)


def clear_kept_pages(storage: Path) -> None:
    """Once per install: empty the window's browser cache. Until 2026-12-24 a page file or a song sent after a cover
    was kept for a year (see do_GET), so the window could go on running an old js/player.js after an update. The
    page's saved preferences live elsewhere in storage and stay; covers are fetched again as they're shown."""
    done = storage / "pages-cleared"
    if done.exists() or not storage.is_dir():
        return
    try:
        cache = storage / "EBWebView" / "Default" / "Cache"
        if cache.is_dir():
            shutil.rmtree(cache)
        done.touch()
    except OSError as e:   # a window that's still closing holds it: tried again at the next start
        log.warning("couldn't empty the window's browser cache: %s", e)


def serve_ui() -> int:
    """Serve ui/ on 127.0.0.1. Always the same port when it's free, because the page's saved
    preferences (localStorage) belong to its address; a random port would forget them each start."""
    handler = functools.partial(QuietHandler, directory=str(UI))
    try:
        server = ExclusiveServer(("127.0.0.1", UI_PORT), handler)
    except OSError:
        log.warning("port %s is taken; preferences saved in the page won't carry over this time", UI_PORT)
        server = ExclusiveServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def main() -> None:
    args = sys.argv[1:]
    # Hover to hear starts a song without a click, which a browser only allows after one; this is a local app.
    browser_args = ["--autoplay-policy=no-user-gesture-required"]
    if "--debug-port" in args:
        port = int(args[args.index("--debug-port") + 1])
        browser_args.append(f"--remote-debugging-port={port}")
    os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = " ".join(browser_args)
    for problem in installdir.tidy():   # music_library + playlists.txt in place, pipeline hidden
        log.warning(problem)
    api = Api()
    if "--debug-port" not in args:   # UI test runs never update anything by themselves
        threading.Thread(target=api._auto_update, daemon=True).start()
    url = f"http://127.0.0.1:{serve_ui()}/index.html?desktop"
    log.info("serving %s", url)
    api._read_ahead()
    webview.create_window("phoenixmp3", url, js_api=api, width=1280, height=820, min_size=(900, 600),
                          background_color="#1e1e20")
    # Its own taskbar entry with the app's icon, instead of being grouped under Python's.
    try:
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("phoenixmp3.app")
    except (AttributeError, OSError):
        log.warning("couldn't set the taskbar id; the taskbar may show Python's icon")
    # private_mode off + a storage folder so the page remembers things like the theme between runs.
    storage = PIPELINE / "cache" / "webview"
    clear_kept_pages(storage)
    try:
        webview.start(gui="edgechromium", private_mode=False, storage_path=str(storage),
                      icon=str(PIPELINE / "icon.ico"))
    except Exception:
        # Almost always: no Microsoft Edge WebView2 on this PC (Windows 11 has it; Windows 10 gets it
        # with Edge). Say so and offer the download instead of showing nothing.
        log.exception("the window couldn't start")
        if tell("phoenixmp3 needs Microsoft Edge WebView2, which this PC doesn't seem to have.\n\n"
                "Open Microsoft's download page now? (Get the \"Evergreen Bootstrapper\", run it, "
                "then start phoenixmp3 again.)", ask=True):
            os.startfile(WEBVIEW2_URL)


if __name__ == "__main__":
    main()
