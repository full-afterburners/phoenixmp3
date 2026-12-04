# Spotify and Apple Music links as a download: reads the song list of a playlist, album or
# song link, so each song can be looked for on YouTube Music (findtracks.py) and then
# downloaded and tagged like any other download (downloadrun.py, kind "service").
#
# Each service has its own small reader, because these are the parts that break when a
# service changes its web page: spotifylist.py (the public embed player's page) and
# applemusiclist.py (the public music.apple.com page). Neither needs an account or an
# API key, but both only see what a signed-out visitor sees:
#  - the playlist must be public (or shared, on Apple Music); Liked Songs and the
#    library itself have no link;
#  - only the first 100 songs of a longer playlist are on the page ("cut").
# A reader returns {"service", "kind" (playlist / album / song), "title", "cut",
# "tracks": [{"title", "artist", "credit", "album", "length"}]}: "artist" is what the
# YouTube search uses (Spotify: the first artist), "credit" the whole credit for the window,
# "length" in seconds or None. This file holds what both readers share.
#
#   python -m music_finding.servicelinks <link>      prints what a link reads as (for checking a reader)
import json
import re
import sys
import urllib.error
import urllib.request

AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
TIMEOUT = 20          # seconds for one page
MAX_PAGE = 8_000_000  # bytes: these pages are well under 1 MB
PAGE_LIMIT = 100      # songs a playlist page shows signed out
# Spotify writes versions after " - ": "Heaven - 2004 Remaster", "Hey Jude - Live". Notes
# that are the same recording are dropped; others become "(Live)" like YouTube writes them,
# so findcopy's version check compares like with like.
SAME_RECORDING = re.compile(r"^(\d{4} )?(digital(ly)? )?remaster(ed)?( \d{4})?( version)?$|^(mono|stereo)( version)?$"
                            r"|^(single|album|original) version$|^from .+", re.I)


class ReadError(Exception):
    """The link couldn't be read; the message is for the window."""


def fetch(url: str) -> str:
    """A page as a signed-out browser gets it."""
    req = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept-Language": "en-US,en;q=0.8"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            body = r.read(MAX_PAGE + 1)
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 404):
            raise ReadError("that page isn't there for someone who isn't signed in "
                            "(a private playlist? make it public, or share it, and try again)") from e
        raise ReadError(f"the page answered with an error ({e.code}); try again later") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise ReadError(f"couldn't reach the page ({getattr(e, 'reason', e)})") from e
    if len(body) > MAX_PAGE:
        raise ReadError("the page is far bigger than a playlist page should be")
    return body.decode("utf-8", errors="replace")


def script_json(page: str, script_id: str) -> object:
    """The JSON in <script id="script_id">, which is where both services keep the song list."""
    m = re.search(r'<script[^>]*\bid="%s"[^>]*>(.*?)</script>' % re.escape(script_id), page, re.S)
    if not m:
        raise ReadError("the page has no song list where it used to be (the service changed its page; "
                        "an update of phoenixmp3 should fix it)")
    try:
        return json.loads(m.group(1))
    except ValueError as e:
        raise ReadError("the page's song list couldn't be read (the service changed its page)") from e


def clean_title(title: str) -> str:
    """Spotify's " - 2009 Remaster" / " - Live" notes: dropped when it's the same recording,
    otherwise written in brackets."""
    title = " ".join((title or "").split())
    head, sep, note = title.rpartition(" - ")
    if not sep or not head or "(" in note:
        return title
    return head if SAME_RECORDING.match(note.strip()) else f"{head} ({note.strip()})"


def seconds(ms) -> int | None:
    return round(ms / 1000) if isinstance(ms, (int, float)) and ms > 0 else None


def service_of(url: str):
    """The reader module for a link, or None when it's neither service."""
    from . import applemusiclist
    from . import spotifylist
    for reader in (spotifylist, applemusiclist):
        if reader.parse(url):
            return reader
    return None


def describe(url: str) -> tuple[str, str] | None:
    """("Spotify" | "Apple Music", "playlist" | "album" | "song") for a link, without reading it."""
    reader = service_of(url)
    return (reader.SERVICE, reader.what(url)) if reader else None


def read(url: str) -> dict:
    reader = service_of(url)
    if not reader:
        raise ReadError("that isn't a Spotify or Apple Music link")
    data = reader.read(url)
    if not data["tracks"]:
        raise ReadError(f"no songs on that {data['service']} {data['kind']} (is it empty, or private?)")
    return data


if __name__ == "__main__":
    try:
        print(json.dumps(read(sys.argv[1]), ensure_ascii=False, indent=1))
    except ReadError as e:
        print(f"couldn't read it: {e}")
        sys.exit(1)
