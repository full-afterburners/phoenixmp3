# Add-ons: the parts of phoenixmp3 that Preferences > Add-ons can switch off. The core (the album wall,
# songs, artists, genres, music folders, scanning and importing, matching, covers, editing, your own
# playlists and the Playlist Builder) is always on. The zip ships every add-on; a switched-off one hides
# its pages and buttons in the window and its steps and jobs are skipped or refused here. Nothing is
# deleted, so switching it back on is instant. Each switch is a settings.json key (addon_<name>, default
# on, saved through appsettings.save like any other switch); an add-on under a parent is off whenever its
# parent is. The window reads the same switches from the library data's "settings" (ui/js/core.js addonOn).
import core

# name: (parent, what it's called in Preferences)
ADDONS = {
    "downloads": (None, "Downloads"),         # YouTube / Spotify / Apple links, Look Again, yt-dlp and deno updates
    "search": ("downloads", "Search"),         # Get Music's search and MusicBrainz artist/album pages, download by search
    "synced": ("downloads", "Synced Playlists"),  # saved playlists kept up to date
    "sound": (None, "Sound measuring"),      # sound_measuring after each download/import, Listen Again, Explore
}
KEYS = tuple(f"addon_{name}" for name in ADDONS)

# job kinds (downloadrun.parse_job) that need an add-on; a synced service job needs "synced"
JOBS = {"links": "downloads", "service": "downloads", "album": "search", "playlists": "synced", "sound": "sound"}


def on(name: str, s: dict | None = None) -> bool:
    """Whether an add-on is switched on (and its parent too)."""
    s = core.load_settings() if s is None else s
    parent = ADDONS[name][0]
    return s.get(f"addon_{name}", True) is not False and (parent is None or on(parent, s))


def check_job(job: dict, s: dict | None = None) -> None:
    """Refuse a checked job whose add-on is switched off (ValueError, said in the window)."""
    name = "synced" if job.get("kind") == "service" and job.get("synced") else JOBS.get(job.get("kind"))
    if name and not on(name, s):
        off = name if ADDONS[name][0] is None or on(ADDONS[name][0], s) else ADDONS[name][0]
        raise ValueError(f"{ADDONS[off][1]} is switched off in Preferences > Add-ons")
