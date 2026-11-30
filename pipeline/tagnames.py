# What counts as a real tag, and the artist/title a file name gives when the tags have none.
# Shared by identify.py (keeping an imported file's own tags; naming a file without a title) and
# importfolder.py (the import plan's duplicate check and the copied files' names), so both read a
# file the same way.
#  - Placeholders aren't real tags: "Unknown Artist", "Track 01", YouTube's "Music" genre.
#  - A file name gives "Artist - Title", or a title after a track number ("07 - Basket Case",
#    "1-07 Basket Case"); "21 Guns" and "4-3-2-1" are titles, not track numbers.
#  - The folders give artist and album for music put in the music folder (from_path: Artist/Album,
#    "Artist - Album", "Album (1969) [FLAC]", Album/CD1); inplace.py and cdmatch.py use it.
import re
import time

JUNK_TEXT = {"unknown", "unknown artist", "unknown album", "unknown title", "untitled", "no artist", "no album",
             "no title", "artist", "album", "title", "track"}
JUNK_TITLE = re.compile(r"^(?:track|audio\s*track|piste|titel|pista)\s*\d+$", re.I)
JUNK_GENRE = {"music", "other", "others", "unknown", "none", "misc", "genre"}
ID_IN_NAME = re.compile(r"\s*\[[0-9A-Za-z_-]{11}\]$")   # yt-dlp's file name ends in "[video id]"
# "1-07 ", "1-07_", "07 - ", "07. ", "07) ", "07_", "07 ": not "21 Guns" or "4-3-2-1"
TRACK_PREFIX = re.compile(r"^\d{1,2}[-.]\d{1,3}[\s_]+|^\d{1,3}\s*[-.)]\s+|^\d{1,3}_+|^0\d\s+")
SPLIT_NAME = re.compile(r"^(.+?)\s+[-–—]\s+(.+)$")


def real(field: str, value) -> bool:
    """A tag worth keeping: not empty and not a ripper's or tagger's placeholder."""
    if value in (None, "", 0) or value == []:
        return False
    if field == "genres":
        return real("genre", value[0]) and value[0].strip().lower() not in JUNK_GENRE
    if field == "artists":
        return any(real("artist", v) for v in value)
    if field == "year":
        return 1000 <= int(value) <= time.localtime().tm_year + 1
    if isinstance(value, str):
        text = value.strip().strip("<>[]()").strip().lower()
        if not text or text in JUNK_TEXT:
            return False
        if field == "title" and JUNK_TITLE.match(value.strip()):
            return False
        if field == "artist" and text == "various artists":   # fine as an album artist, not a song's
            return False
    return True


def from_name(stem: str, artist: str = "") -> tuple[str, str]:
    """(artist, title) from a file name, for a file whose title tag isn't real. artist: the file's own
    artist tag, kept when real (a name "Artist - Title" by that artist gives just the title)."""
    name = TRACK_PREFIX.sub("", ID_IN_NAME.sub("", stem).strip()).strip() or stem
    artist = artist if real("artist", artist) else ""
    m = SPLIT_NAME.match(name)
    if m and not artist:
        return m.group(1).strip(), m.group(2).strip()
    if m and _plain(m.group(1)) == _plain(artist):
        return artist, m.group(2).strip()
    return artist, name


# A CD collection is usually laid out Artist/Album/NN Title (or "Artist - Album/NN Title"), and a
# ripper's folder names carry extras: "Abbey Road (1969)", "Abbey Road [FLAC]", "CD1"/"Disc 2".
FOLDER_EXTRAS = re.compile(r"\s*[\(\[\{](?:\d{4}|flac|mp3|aac|alac|wav|v0|320|cd|disc|remaster(?:ed)?|"
                           r"\d{2,4}\s*kbps|[^\)\]\}]*rip[^\)\]\}]*)[\)\]\}]\s*", re.I)
DISC_FOLDER = re.compile(r"^(?:cd|disc|disk)\s*\d{1,2}$", re.I)
YEAR_FIRST = re.compile(r"^(?:19|20)\d{2}\s*[-–—.]\s*")


def from_path(parts: list[str]) -> tuple[str, str]:
    """(artist, album) from the folders a song sits in, innermost last (relative to the music folder,
    so the music folder's own name never counts). "" where the folders don't say."""
    parts = [p for p in parts if p]
    if parts and DISC_FOLDER.match(parts[-1].strip()):   # Album/CD1/01 Song: the album is one up
        parts = parts[:-1]
    if not parts:
        return "", ""
    album = FOLDER_EXTRAS.sub(" ", parts[-1]).strip()
    album = YEAR_FIRST.sub("", album).strip()
    m = SPLIT_NAME.match(album)
    if m:   # "Artist - Album"
        return m.group(1).strip(), m.group(2).strip()
    artist = FOLDER_EXTRAS.sub(" ", parts[-2]).strip() if len(parts) >= 2 else ""
    return (artist if real("artist", artist) else ""), (album if real("album", album) else "")


def _plain(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()
