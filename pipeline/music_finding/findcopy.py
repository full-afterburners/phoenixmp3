# Finds another upload of songs YouTube won't serve anymore.
#
#   python -m music_finding.findcopy <songs.json>
#
# songs.json comes from the app: [{"id", "title", "artist", "duration"}].
# Labels sometimes pull an upload and YouTube Music quietly plays a different
# one, but the playlist still points at the old one. This searches YouTube
# Music for the same song and only accepts a result that is by the same artist,
# is the same version (a remix doesn't match the original) and is within 10
# seconds of the original length. A song YouTube age-restricts ("age": true from
# the app, or every match needs a sign-in) may instead get someone else's upload
# of the same recording: same title, version and artist, within 2 seconds of the
# original length, and downloadable without signing in (find_reupload).
# Prints one line per song:
#   found <old id> <new id> <artist> - <title>
#   none <old id>
#   error <old id> <reason>
# "none" means the search worked and nothing matched, so the app remembers it.
# "error" (blocked, offline, yt-dlp broken) isn't remembered and is retried.
# candidates() is for "look again" (lookagain.py): when nothing matched, the closest uploads with
# why each was refused (refusals(), the same checks in words), for the user to pick from.
import json
import re
import sys
import time
import unicodedata
import urllib.parse
from difflib import SequenceMatcher
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "yt-dlp-master"))
import yt_dlp

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "beetsplugins"))
import versionguard   # noqa: E402 - the version words the tagging uses (beetsplugins isn't a package)

# YouTube's titles are judged more strictly than MusicBrainz's: the whole note counts ("live at Wembley"
# isn't "live in Paris"), and so do "edit" and "version". versions() adds the words only versionguard has.
VERSION = re.compile(r"\b(remix|mix|edit|live|acoustic|instrumental|extended|version|"
                     r"demo|cover|sped|slowed)\b[^()\[\]]*", re.I)
class _Silent:
    """yt-dlp prints a candidate's error even when the exception is caught here. Every failure
    is handled (and reported on its own line), so those printouts would only confuse the window."""
    def debug(self, msg): pass
    def info(self, msg): pass
    def warning(self, msg): pass
    def error(self, msg): pass


OPTS = {"quiet": True, "no_warnings": True, "remote_components": ["ejs:github"], "logger": _Silent()}
AGE_WORDS = ("confirm your age", "inappropriate for some users")   # YouTube's age check
REUPLOAD_RESULTS = 6   # video search results checked for a re-upload
REUPLOAD_SECONDS = 2   # a re-upload must be this close to the real length
SONG_RESULTS = 3       # song search results checked by find()
# Search results fetched at all: without a limit yt-dlp reads every page of a YouTube Music
# search (hundreds of results, ~16 s) before returning the few that are checked (~1.5 s).
SEARCH_RESULTS = max(SONG_RESULTS, REUPLOAD_RESULTS)
LOOK_RESULTS = 20      # "look again" (the user picks): results fetched per search, about one page
LOOK_CHECKED = 5       # ... of which fully checked (artist, length, downloadable: 3-5 s each)
LENGTH_GAP = 10        # seconds: find()'s length check


class AgeGated(Exception):
    """Every matching upload needs a YouTube sign-in to confirm the viewer's age."""


def searcher(results: int = SEARCH_RESULTS):
    """The yt-dlp object for YouTube Music searches: flat results, the first `results` only."""
    return yt_dlp.YoutubeDL({**OPTS, "extract_flat": True, "playlistend": results})


def age_gated(err) -> bool:
    return any(w in str(err).lower() for w in AGE_WORDS)


def norm(s):
    s = unicodedata.normalize("NFKD", s or "").lower()
    s = re.sub(r"\(.*?\)|\[.*?\]", " ", s)
    s = re.sub(r"\b(official|audio|video|lyrics?|remaster(ed)?|topic|vevo|music)\b", " ", s)
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", s).split())


def clean_artist(name):
    return re.sub(r"\s*-\s*Topic$|\s+Official$|VEVO$", "", (name or "").strip())


def versions(title):
    # "Radio Edit" is left out on purpose: the album version usually is the
    # radio edit, so it shouldn't stop a match.
    own = {" ".join(m.group(0).lower().split()) for m in VERSION.finditer(title or "")
           if not m.group(0).lower().startswith("edit")}
    return own | versionguard.versions(VERSION.sub(" ", title or ""))   # karaoke, unplugged, take 2...


def has_version(note):
    """Whether a bracketed note names a version ("(Live)", "(Unplugged)", "(Radio Edit)")."""
    return bool(VERSION.search(note) or versionguard.versions(note))


def search_title(title):
    """The title as YouTube Music is searched for it: a bracketed note without a version word is left out
    ("Jamaica Farewell (Based On Traditional Aire)", "Brown Skin Girl (Calypso)": YouTube's titles rarely
    carry it, and "... (Calypso)" found only "Skin To Skin"); a version note stays, so the search doesn't
    drift to another version. Only the search words: matches are still judged on the whole title."""
    kept = re.sub(r"\s*[(\[][^()\[\]]*[)\]]", lambda m: m.group(0) if has_version(m.group(0)) else "", title or "")
    return " ".join(kept.split()) or (title or "")


def same_artist(a, b):
    a, b = norm(a), norm(b)
    return bool(a and b) and (a in b or b in a or SequenceMatcher(None, a, b).ratio() > 0.8)


def same_title(a, b):
    a, b = norm(a), norm(b)
    return bool(a and b) and (a in b or SequenceMatcher(None, a, b).ratio() >= 0.75)


def find(flat, full, song):
    title, artist, length = song["title"], clean_artist(song["artist"]), song.get("duration")
    q = urllib.parse.quote(f"{artist} {search_title(title)}")
    res = flat.extract_info(f"https://music.youtube.com/search?q={q}#songs", download=False)
    failed = gated = None
    for e in list((res or {}).get("entries") or [])[:SONG_RESULTS]:
        if not e or e.get("id") == song["id"]:
            continue
        if not same_title(title, e.get("title")) or versions(e.get("title")) != versions(title):
            continue
        # Search results don't include the artist or length, and this also
        # checks that the copy can actually be downloaded.
        try:
            info = full.extract_info(f"https://www.youtube.com/watch?v={e['id']}", download=False)
        except Exception as err:
            if age_gated(err):
                gated = err   # permanent without a sign-in: not a reason to retry later
            else:
                failed = err  # this candidate may be dead too, try the next one
            continue
        names = [info.get("artist"), info.get("creator"), info.get("channel"),
                 info.get("uploader"), *(info.get("artists") or [])]
        if not any(same_artist(artist, n) for n in names if n):
            continue
        if length and info.get("duration") and abs(info["duration"] - length) > LENGTH_GAP:
            continue
        return info
    if failed:
        # A title match that couldn't be checked isn't a real "no copy".
        raise failed
    if gated:
        raise AgeGated(str(gated))
    return None


def find_reupload(flat, full, song, artists=None):
    """Someone else's upload of the same recording, for a song whose official uploads
    YouTube won't play without a sign-in (age-restricted). Searches YouTube Music's
    videos and only accepts one with the same title and version, the artist in its
    title or channel, a length within REUPLOAD_SECONDS of the real one (which keeps
    out sped-up, slowed, live and cut versions), and that downloads without signing in.
    Needs the real length: without it nothing is accepted."""
    length = song.get("duration")
    if not length:
        return None
    title = song["title"]
    names = [clean_artist(a) for a in (artists or [song["artist"]]) if a]
    q = urllib.parse.quote(f"{names[0] if names else ''} {search_title(title)}")
    res = flat.extract_info(f"https://music.youtube.com/search?q={q}#videos", download=False)
    for e in list((res or {}).get("entries") or [])[:REUPLOAD_RESULTS]:
        if not e or e.get("id") == song.get("id"):
            continue
        if not same_title(title, e.get("title")) or versions(e.get("title")) != versions(title):
            continue
        if e.get("duration") and abs(e["duration"] - length) > REUPLOAD_SECONDS:
            continue
        try:
            info = full.extract_info(f"https://www.youtube.com/watch?v={e['id']}", download=False)
        except Exception:
            continue   # gated or dead as well: try the next one
        credited = [info.get("artist"), info.get("creator"), info.get("channel"), info.get("uploader"),
                    *(info.get("artists") or [])]
        by_artist = any(same_artist(a, n) for a in names for n in credited if n) or \
            any(norm(a) and norm(a) in norm(info.get("title")) for a in names)
        if not by_artist or not info.get("duration") or abs(info["duration"] - length) > REUPLOAD_SECONDS:
            continue
        return info
    return None


def _version_words(title, words):
    """The version words as the title writes them: the bracket holding one ("Classic Version") rather
    than the bare word VERSION matched ("version")."""
    out = []
    for w in sorted(words):
        m = re.search(r"[(\[]([^()\[\]]*%s[^()\[\]]*)[)\]]" % re.escape(w), title or "", re.I)
        out.append(m.group(1).strip() if m else w)
    return list(dict.fromkeys(out))


def refusals(song, info, age=False):
    """Why find() (or, for an age-restricted song, find_reupload()) wouldn't take this upload, in
    words for the window. An empty list: it passes (it was just further down the results)."""
    out = []
    want, got = versions(song["title"]), versions(info.get("title"))
    if got - want:
        out.append("different version: " + ", ".join(_version_words(info.get("title"), got - want)))
    if want - got:
        out.append("not the " + ", ".join(_version_words(song["title"], want - got)) + " version")
    names = [clean_artist(a) for a in (song.get("artists") or [song["artist"]]) if a]
    credited = [info.get("artist"), info.get("creator"), info.get("channel"), info.get("uploader"), *(info.get("artists") or [])]
    who = clean_artist(next((n for n in credited if n), "")) or "unknown"
    by_artist = any(same_artist(a, n) for a in names for n in credited if n)
    in_title = any(norm(a) and norm(a) in norm(info.get("title")) for a in names)   # "Green Day - F.O.D." by a fan
    if not by_artist and not (age and in_title):   # an age-restricted song may take someone else's exact upload
        out.append(f"someone else's upload ({who})" if in_title else f"different artist: {who}")
    gap = REUPLOAD_SECONDS if age else LENGTH_GAP
    length, dur = song.get("duration"), info.get("duration")
    if length and dur and abs(dur - length) > gap:
        out.append(f"{abs(round(dur - length))} s {'longer' if dur > length else 'shorter'}")
    elif not dur:
        out.append("length unknown")
    return out


def candidates(search, full, song, age=False):
    """For the user to choose from when find() found nothing ("look again"): the uploads whose title
    matches, from YouTube Music's songs and videos (videos only for an age-restricted song: its songs
    need a sign-in), the first LOOK_CHECKED of them checked in full. Uploads that need a sign-in or
    won't play are left out. Returns [{"video", "title", "artist", "length", "refused": [...]}],
    the ones that pass first. search: searcher(LOOK_RESULTS)."""
    q = urllib.parse.quote(f"{clean_artist(song['artist'])} {search_title(song['title'])}")
    seen, entries = {song.get("id")}, []
    for kind in (("videos",) if age else ("songs", "videos")):
        res = search.extract_info(f"https://music.youtube.com/search?q={q}#{kind}", download=False)
        for e in (res or {}).get("entries") or []:
            if e and e.get("id") not in seen and same_title(song["title"], e.get("title")):
                seen.add(e["id"])
                entries.append(e)
    out = []
    for e in entries[:LOOK_CHECKED]:
        try:
            info = full.extract_info(f"https://www.youtube.com/watch?v={e['id']}", download=False)
        except Exception:
            continue   # needs a sign-in, or won't play: nothing the user could download
        out.append({"video": info["id"], "title": info.get("title") or e.get("title") or "",
                    "artist": info.get("artist") or clean_artist(info.get("channel") or info.get("uploader")),
                    "length": info.get("duration"), "refused": refusals(song, info, age)})
    return sorted(out, key=lambda c: len(c["refused"]))   # stable: search order within each count


def main():
    songs = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    flat = searcher()
    full = yt_dlp.YoutubeDL({**OPTS, "simulate": True, "format": "bestaudio"})
    for i, song in enumerate(songs):
        if i:
            time.sleep(1.5)
        try:
            try:
                info = find(flat, full, song)
            except AgeGated:
                info, song = None, {**song, "age": True}
            if not info and song.get("age"):   # age-restricted: someone else's upload, if one matches exactly
                info = find_reupload(flat, full, song)
        except Exception as e:
            reason = " ".join(str(e).split())[:200] or type(e).__name__
            print(f"error {song['id']} {reason}", flush=True)
            continue
        if info:
            artist = info.get("artist") or clean_artist(info.get("channel"))
            print(f"found {song['id']} {info['id']} {artist} - {info.get('title')}", flush=True)
        else:
            print(f"none {song['id']}", flush=True)


if __name__ == "__main__":
    main()
