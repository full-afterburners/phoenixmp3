# Decides what each new song is and which album it belongs to, in one place, before it enters the
# library. Runs on the inbox (newdownloads) after squareart/cleantitles/presettags.
#
#   python -m song_matching.identify <run-config.yaml> <folder> [--keep-tags] [--decide <out.json>]   new files (the inbox)
#   python -m song_matching.identify <run-config.yaml> --library pending|unmatched|all|ids:<12,40 or ids.json> [--redo-edited]
#                      [--pin pins.json]             songs in the library (see library() below); pins:
#                                                    {"<id>": {"recording", "group"}} from the Edit sheet's
#                                                    "Wrong song?"/"Wrong album?" (pin_on)
#
# For each audio file, in this order:
#  1. Search terms. YouTube's artist tag lists everyone credited ("Pitbull, Afrojack, Ne-Yo"), and fan
#     uploads put the artist in the title under the uploader's name ("Azeria" / "Foster the People -
#     Pumped Up Kicks"). Matching with those failed on the artist, so the main artist (and a title split
#     at " - " when there's no album) is used first, the plain tags second.
#  2. Recording.
#     - A MusicBrainz recording id already in the file wins (a pick from Download by search, a file
#       tagged by Picard), unless it's another version than the title says (an old match to a demo,
#       live take or someone's radio edit): then the song is matched again, the id kept only if nothing
#       else is found.
#     - Otherwise beets' own matcher (AcoustID fingerprint plus a MusicBrainz search, with versionguard)
#       and only a strong match (match.strong_rec_thresh) is taken; a remix by another remixer
#       ("Aiju Remix" vs "Vaski remix") is never taken.
#     - Renamed artists ("Kanye West" -> "Ye"): a recording the fingerprint names, with the same title,
#       version and length, is taken even though the artist doesn't match.
#     - A file without a real title ("Track 01", none) gets artist/title from its file name first
#       ("07 - Basket Case"; tagnames.from_name), and that name is written even when nothing matches.
#       When it (or the file) has no usable name, the fingerprint alone may name it: AcoustID near-certain
#       (FP_ONLY_SCORE) and its fitting recordings clearly one song (fingerprint_only).
#     - Live recordings only for titles that say "live", unless MusicBrainz has no other recording of
#       the song by that artist (jazz albums recorded live, "Like A Version").
#     - A service that doesn't answer (MusicBrainz or AcoustID busy, rate limited, offline) is asked
#       again after WAITS; beets would treat that as "no match".
#  3. Home album: the artist's own release groups that have the song, never compilations or
#     soundtracks (and live albums only for live songs), official releases only. Albums before EPs
#     before singles, earliest first, but none released more than HOME_YEARS after the song first came
#     out (a later greatest-hits album or reissue doesn't count). Candidates come from the recording's
#     own releases, the album YouTube named, and (unless an album was found) the artist's other albums
#     and EPs, whose track lists are checked for the song: same recording, or same title without
#     brackets/"feat.", same version words, length within LENGTH_GAP (MusicBrainz often has a song as
#     several duplicate recordings, one per release). Remixes and other versions stay on their own release
#     (remix singles count for them). "Came out" = the earliest official release (not a demo or promo).
#     No home: YouTube's album name stays, even a compilation or soundtrack.
#  4. Release and track: a release of that group with the song (official, titled like the group,
#     earliest), its track/disc numbers, and the year the group first came out.
#  5. Credits: main artist as artist, the others as "(feat. X)" in the title, sort names = shown names.
#     MusicBrainz's spelling of the title, but the file's own notes stay ("(radio edit)", a remixer, and
#     "feat." guests MusicBrainz doesn't credit).
#     Unmatched songs keep their tags with the cleaned artist/title and the album's edition label off.
#
# Each song ends as "identified", "unmatched" (an answer, no sure match) or "pending" (no answer after
# the retries; tried again next run). GIVE_UP_AFTER songs in a row without an answer stop the run
# (exit 1). With --decide nothing is written, the decisions go to a JSON file (the test sandbox);
# without it the decided tags are written into the files (each file once).
#
# --keep-tags (Import a Folder / Scan Music Folder with the keep_tags setting, on by default): music the
# user already had keeps the tags it came with; only empty or placeholder fields ("Unknown Artist",
# "Track 01") are filled, and its album stays whole (see restore_locked). The kept fields go into
# phx_locked (stored by albums.py), so nothing changes them later.
import collections
import json
import logging
import os
import re
import sys
import time
import unicodedata
from pathlib import Path

import acoustid
import requests
from beets import config, plugins
from beets.library import Item

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "beetsplugins"))
from versionguard import versions  # noqa: E402  (the one list of version words)
from .tagnames import ID_IN_NAME, from_name, real  # noqa: E402  (what counts as a real tag)
import core  # noqa: E402  (music you put in the folder: matching mode, never moved)

AUDIO = core.SONG_EXTS   # downloads, plus imported files kept in their own format
# {song key: {"status", "moved", "locked"}} for albums.py, which stores the status (and kept fields) on
# the library entry once the song is imported (files can't carry them) and gives moved songs their new
# album's cover. The key is the YouTube id, else the file's tags (tag_key; beets renames the file).
RUN_FILE = Path(__file__).resolve().parents[1] / "cache" / "identify-run.json"
WAITS = (10, 30, 90)          # seconds before asking a service that didn't answer again
GIVE_UP_AFTER = 2             # songs in a row without an answer: the service is down, stop for now
LENGTH_GAP = 15               # seconds between a song and an album track of the same title
FP_LENGTH_GAP = 10            # seconds, for a fingerprint recording taken despite another artist name
FP_ONLY_SCORE = 0.9           # AcoustID score needed to name a file that has no usable name at all
FOLDER_GUESS = 2              # phx_name_guess when inplace.py took the artist from a folder name
FP_ONLY_MAJORITY = 2 / 3      # share of AcoustID's fitting recordings that must be that one song
HOME_YEARS = 3                # an album more than this many years after the song came out isn't its home (an early
                              # single or EP's songs do belong on the debut album 2 years later: "Ocean Eyes")
RELEASES_TRIED = 3            # releases of a group whose track lists are checked
ARTIST_GROUPS_TRIED = 6       # the artist's other albums/EPs whose track lists are checked
TIE = 0.02                    # candidates this close to the best one count as the same score
TIES_CHECKED = 4              # tied candidates whose releases are looked at
TYPE_RANK = {"album": 0, "ep": 1, "single": 2}
OWN_EXTRAS = {"soundtrack", "mixtape/street"}   # secondary types that can still be the artist's own album
STATUS_RANK = {"official": 0, "": 1, "promotion": 2}
COUNTRY_RANK = {"XW": 0, "US": 1, "GB": 2, "XE": 3}   # the standard release: worldwide first, then the US/UK one
FEAT = re.compile(r"\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+([^\)\]]+?)\s*[\)\]]"
                  r"|\s+(?:feat\.?|ft\.?|featuring)\s+([^\(\[]+?)(?=\s*[\(\[]|$)", re.I)
VERSION_TAG = re.compile(r"(?:\s*[\(\[][^\)\]]*\b(?:remix|mix|edit|version|live|remaster(?:ed)?|acoustic|"
                         r"instrumental|demo|mono|stereo)\b[^\)\]]*[\)\]])+\s*$", re.I)
SPLIT_TITLE = re.compile(r"^(.+?)\s+[-–—]\s+(.+)$")
EDITION = re.compile(r"\s*[\(\[][^\)\]]*\b(?:deluxe|edition|version|bonus|remaster(?:ed)?|expanded|anniversary|"
                     r"special|explicit|clean|reissue)\b[^\)\]]*[\)\]]", re.I)
BRACKETS = re.compile(r"[\(\[]([^\)\]]*)[\)\]]")
UNSPLIT = str.maketrans({"Ø": "O", "ø": "o", "Æ": "AE", "æ": "ae", "Œ": "OE", "œ": "oe", "ß": "ss", "Ł": "L",
                         "ł": "l", "Đ": "D", "đ": "d", "Þ": "Th", "þ": "th"})
MIX_NOTE = re.compile(r"\b(?:remix|edit|demo|sessions?|instrumental|acoustic|video)\b|\b(?<!atmos )mix\b", re.I)
NOT_A_NAME = {"remix", "mix", "edit", "version", "extended", "radio", "club", "original", "the", "a", "feat", "ft",
              "with", "and", "x", "vip", "dub", "rework", "bootleg", "flip", "live", "acoustic", "remixed"}


class NoAnswer(Exception):
    """MusicBrainz or AcoustID didn't answer (as opposed to answering "no match")."""


# --- names and titles ---------------------------------------------------------------------------

def plain(s: str) -> str:
    s = re.sub(r"[’‘'`´]", "", s or "")   # "It’s" and "It's" are the same word
    s = s.translate(UNSPLIT)   # letters NFKD doesn't take apart: "Ørjan" is "Orjan"
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def title_key(title: str) -> tuple:
    """A title for comparing songs: no brackets or "feat.", the same version words."""
    t = FEAT.sub("", title or "")   # spaces don't count: "Hashpipe" is "Hash Pipe"
    return plain(re.sub(r"\s*[\(\[][^\)\]]*[\)\]]", "", t)).replace(" ", ""), tuple(sorted(versions(title)))


def main_title(title: str) -> str:
    """'Jesus of Suburbia: I. Jesus of Suburbia / II. …' -> 'Jesus of Suburbia'."""
    return re.split(r"\s*:\s+|\s+[-–—]\s+", title or "", maxsplit=1)[0]


def remixer(title: str) -> set:
    """Names in a title's version brackets: "(Aiju Remix)" -> {"aiju"}."""
    out = set()
    for inner in BRACKETS.findall(title or ""):
        if versions(f"({inner})"):
            out |= {w for w in plain(inner).split() if w not in NOT_A_NAME and not w.isdigit()}
    return out


def same_version(file_title: str, mb_title: str) -> bool:
    """Not another remixer's version of it."""
    a, b = remixer(file_title), remixer(mb_title)
    return not (a and b and not a & b)


def first_artist(artist: str) -> str:
    """YouTube Music lists everyone credited, comma-separated; MusicBrainz bands ("Mumford & Sons")
    have no comma."""
    names = [n.strip() for n in (artist or "").split(",") if n.strip()]
    return names[0] if names else (artist or "")


def search_terms(item) -> list[tuple[str, str]]:
    """(artist, title) pairs to match with, best guess first."""
    artist, title = first_artist(item.artist), item.title or ""
    terms = []
    m = SPLIT_TITLE.match(title) if not item.album else None
    if m and plain(m.group(1)) != plain(artist):
        terms.append((m.group(1).strip(), m.group(2).strip()))   # a fan upload: "Artist - Title"
    terms.append((artist, title))
    return terms


def name_in(name: str, text: str) -> bool:
    """A name appears in a text, compared plain; names plain() can't spell in Latin letters ("ناي برغوثي")
    are compared as they are (their plain form is empty, which every text would "contain")."""
    key = plain(name)
    return key in plain(text) if key else (name or "").casefold() in (text or "").casefold()


def join_names(names: list[str]) -> str:
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " & " + names[-1]


def with_featured(title: str, extra: list[str]) -> str:
    """Everyone featured in one "(feat. …)", before a trailing "(remix)"-style tag; names already in
    the title (a remixer) aren't repeated."""
    m = FEAT.search(title)
    guests = []
    if m:
        guests = [n for n in re.split(r"\s*(?:,|&|\band\b)\s*", m.group(1) or m.group(2)) if n]
        at = m.start()
        title = title[:m.start()] + title[m.end():]
    else:
        v = VERSION_TAG.search(title)
        at = v.start() if v else len(title)
    shown = title + " " + " ".join(guests)
    names = [n for n in extra if not name_in(n, shown)] + guests
    if not names:
        return title
    return f"{title[:at].rstrip()} (feat. {join_names(names)}){title[at:]}".strip()


def year_of(date: str | None) -> int:
    y = (date or "")[:4]
    return int(y) if y.isdigit() else 0


def credited(x: dict) -> list[str]:
    """Names on a release/group's artist credit: as credited ("Kylie") and the artist's own."""
    return [n for c in x.get("artist_credit") or [] for n in (c.get("name"), (c.get("artist") or {}).get("name")) if n]


def artist_ids(x: dict) -> set:
    return {(c.get("artist") or {}).get("id") for c in x.get("artist_credit") or []} - {None}


def by_artist(x: dict, artist: str, ids: set = frozenset()) -> bool:
    """A release/group credited to the song's artist (by MusicBrainz id or by name), not "Various Artists"."""
    return bool(artist_ids(x) & ids) or plain(artist) in {plain(n) for n in credited(x)}


# --- talking to MusicBrainz and AcoustID ----------------------------------------------------------

class Services:
    """beets' matcher and MusicBrainz client, with errors raised as NoAnswer and lookups kept per run."""

    def __init__(self) -> None:
        plugins.load_plugins()
        plugins.send("pluginload")
        config["raise_on_error"] = True   # a MusicBrainz error must raise, not read as "no match"
        from beets import metadata_plugins
        from beets.autotag import match   # after the plugins: versionguard wraps beets' track distance
        from beets.autotag.source import Source
        from beetsplug import chroma
        from beetsplug._utils.musicbrainz import MusicBrainzAPI
        self.match, self.Source, self.chroma, self.sources = match, Source, chroma, metadata_plugins
        self.api, self.log, self._kept = MusicBrainzAPI(), logging.getLogger("identify"), {}
        self.fingerprint: list[dict] = []
        self.fp_score = 0.0
        original = acoustid.lookup

        def lookup(*args, **kwargs):   # beets' chroma swallows AcoustID errors: that looked like "no match"
            self.fingerprint, self.fp_score = [], 0.0
            try:
                res = original(*args, **kwargs)
            except acoustid.WebServiceError as e:
                raise NoAnswer(f"AcoustID: {e}") from e
            if res.get("status") != "ok":
                raise NoAnswer(f"AcoustID: {(res.get('error') or {}).get('message') or res.get('status')}")
            best = (res.get("results") or [{}])[0]
            self.fp_score = best.get("score", 0)
            if self.fp_score >= 0.5:
                self.fingerprint = [{"id": r.get("id"), "length": r.get("duration"), "title": r.get("title") or "",
                                     "artists": [a.get("name") or "" for a in r.get("artists") or []]}
                                    for r in best.get("recordings") or []]
            return res

        acoustid.lookup = lookup

    def ask(self, step, *args, **kwargs):
        """step(*args), asked again after WAITS when a service doesn't answer."""
        for wait in (*WAITS, None):
            try:
                try:
                    return step(*args, **kwargs)
                except requests.exceptions.RequestException as e:
                    raise NoAnswer(f"MusicBrainz: {e}") from e
            except NoAnswer as e:
                if wait is None:
                    raise
                print(f"  identify: no answer ({e}), asking again in {wait} s", flush=True)
                time.sleep(wait)
        raise AssertionError("unreachable")

    def kept(self, key: tuple, step):
        if key not in self._kept:
            self._kept[key] = self.ask(step)
        return self._kept[key]

    def recording(self, rid: str) -> dict:
        return self.kept(("rec", rid), lambda: self.api.get_base_recording_with_releases(
            rid, includes=["release-groups", "artist-credits"]))

    def artist_names(self, artist_id: str) -> set:
        """An artist's name, sort name and aliases ("Ye": also "Kanye West"), plain."""
        def fetch():
            a = self.api._lookup("artist", artist_id, includes=["aliases"])
            return [a.get("name"), a.get("sort_name")] + [x.get("name") for x in a.get("aliases") or []]
        return {plain(n) for n in self.kept(("aliases", artist_id), fetch) if n}

    def group(self, gid: str) -> dict:
        """A release group with its releases and its own artist credit (the album artist)."""
        return self.kept(("group", gid), lambda: self.api._lookup("release-group", gid,
                                                                  includes=["releases", "artist-credits"]))

    def group_releases(self, gid: str) -> list[dict]:
        return self.group(gid).get("releases") or []

    def tracks(self, release_id: str) -> list[dict]:
        def fetch():
            rel = self.api.get_release(release_id, includes=["recordings", "artist-credits"])
            out = []
            for medium in rel.get("media") or []:
                for t in medium.get("tracks") or medium.get("track") or []:
                    rec = t.get("recording") or {}
                    out.append({"recording": rec.get("id"), "title": t.get("title") or rec.get("title") or "",
                                "length": (t.get("length") or rec.get("length") or 0) / 1000,
                                "position": int(t.get("position") or 0), "count": int(medium.get("track_count") or 0),
                                "disc": int(medium.get("position") or 1),
                                "artists": [(c.get("artist") or {}).get("name") or c.get("name")
                                            for c in t.get("artist_credit") or t.get("artist-credit") or []
                                            if isinstance(c, dict)]})
            return out
        return self.kept(("tracks", release_id), fetch)

    def artist_groups(self, artist_id: str) -> list[dict]:
        return self.kept(("artist", artist_id), lambda: [
            g for g in self.api.browse_release_groups(artist=artist_id, type="album|ep", limit=100)
            if (g.get("primary_type") or "").lower() in ("album", "ep") and not g.get("secondary_types")])

    def groups_named(self, artist: str, album: str) -> list[dict]:
        name = EDITION.sub("", album).strip() or album
        return self.kept(("named", plain(artist), plain(name)), lambda: [
            g for g in self.api.search("release-group", {"releasegroup": name, "artist": artist}, limit=10)
            if plain(g.get("title")) in (plain(name), plain(main_title(name))) and by_artist(g, artist)])


# --- 2. the recording -----------------------------------------------------------------------------

def mb_side(info) -> str:
    """MusicBrainz's title with its disambiguation note, which is where it says "live"."""
    return f"{info.title or ''} ({info.get('trackdisambig') or ''})"


def close(a, b, gap: float) -> bool:
    return bool(a and b) and abs(a - b) <= gap


def strong(svc, item, candidates):
    """beets' best candidate under the strong threshold that isn't another remixer's version. MusicBrainz
    often has one song as several duplicate recordings that score the same; of those, the one on the
    artist's own releases wins (not a copy only a hits compilation lists), so the answer doesn't depend
    on the order candidates arrive in."""
    thresh = config["match"]["strong_rec_thresh"].as_number()
    ok = [c for c in candidates if float(c.distance) < thresh and same_version(item.title, c.info.title)]
    if "live" not in versions(item.title):   # a recording only live albums have is live, note or not
        ok = [c for c in ok if not only_on_live_albums(svc, c.info)]
    else:   # and the other way round: "This Here (Live / Alternate Take)" is "This Here (alternate take)" on a live album
        ok = ok or [c for c in candidates if float(c.distance) - dict(c.distance.items()).get("version", 0) < thresh
                    and versions(mb_side(c.info)) | {"live"} == versions(item.title)
                    and same_version(item.title, c.info.title) and only_on_live_albums(svc, c.info)]
    if not ok:
        return None
    tied = [c for c in ok if float(c.distance) - float(ok[0].distance) <= TIE][:TIES_CHECKED]
    if len(tied) == 1:
        return ok[0]
    return min(tied, key=lambda c: (-own_releases(svc, c.info), float(c.distance), c.info.track_id))


def only_on_live_albums(svc, info) -> bool:
    """Every release of the recording is a live album or a bootleg ("Dear Maria" on MTV Unplugged has
    no "live" note on MusicBrainz)."""
    rels = svc.recording(info.track_id).get("releases") or []
    return bool(rels) and all((r.get("status") or "").lower() == "bootleg" or "live" in {
        s.lower() for s in (r.get("release_group") or {}).get("secondary_types") or []} for r in rels)


def own_releases(svc, info) -> int:
    """How many official releases by the recording's own artist (not compilations) list it."""
    rec = svc.recording(info.track_id)
    ids = artist_ids(rec)
    return sum(1 for rel in rec.get("releases") or []
               if STATUS_RANK.get((rel.get("status") or "").lower(), 9) == 0 and by_artist(rel, info.artist or "", ids)
               and "compilation" not in {s.lower() for s in (rel.get("release_group") or {}).get("secondary_types") or []})


def renamed_artist(svc, item, candidates):
    """A recording the fingerprint names, same title, version and length, by an artist one of whose
    names is the file's artist ("Ye", alias "Kanye West"). AcoustID has mislabelled entries, so the
    fingerprint alone isn't enough."""
    fp = {r["id"]: r for r in svc.fingerprint}
    want = title_key(item.title)
    for c in candidates:
        if c.info.track_id in fp and title_key(c.info.title) == want and versions(mb_side(c.info)) == set(want[1]) \
                and same_version(item.title, c.info.title) and close(c.info.length, item.length, FP_LENGTH_GAP) \
                and c.info.artist_id and plain(item.artist) in svc.artist_names(c.info.artist_id):
            return c
    return None


def live_only(svc, item, candidates):
    """For a title that doesn't say "live": a live recording, when MusicBrainz has no other recording
    of the song by the artist among the candidates."""
    if "live" in versions(item.title):
        return None
    want, artist = title_key(item.title), plain(item.artist)
    same = [c for c in candidates if title_key(c.info.title)[0] == want[0] and plain(c.info.artist).startswith(artist)]
    if not same or any("live" not in versions(mb_side(c.info)) for c in same):
        return None
    ok = [c for c in same if versions(mb_side(c.info)) - {"live"} == set(want[1])
          and close(c.info.length, item.length, LENGTH_GAP)]
    return min(ok, key=lambda c: abs(c.info.length - item.length)) if ok else None


def fingerprint_only(svc, item):
    """A file without a usable name (no tags, "Unknown Artist", a title guessed from "track a.m4a"):
    AcoustID's recording on its own, only when the fingerprint is near-certain (FP_ONLY_SCORE), the
    recordings it names (length within FP_LENGTH_GAP; by the file's artist, when it has a real one) are
    clearly one song (FP_ONLY_MAJORITY of them, at least two, or the only one: AcoustID's lists carry
    some noise, a cover band's take or a mislabelled upload of the same length), and MusicBrainz has
    them. Of duplicate recordings, the one on the artist's own releases, not only on live albums."""
    if svc.fp_score < FP_ONLY_SCORE:
        return None
    fits = [r for r in svc.fingerprint if r["title"] and r["artists"] and close(r["length"], item.length, FP_LENGTH_GAP)]
    if real("artist", item.artist):
        want = plain(first_artist(item.artist))
        by_artist_ = [r for r in fits if any(plain(a) == want for a in r["artists"])]
        # an artist taken from a folder name (inplace.py, phx_name_guess 2) is only a hint: "CDs/Dad/..."
        fits = by_artist_ if by_artist_ or str(item.get("phx_name_guess")) != str(FOLDER_GUESS) else fits   # stored as text
    songs = collections.Counter((title_key(r["title"]), plain(r["artists"][0])) for r in fits)
    if not songs:
        return None
    (song, n), = songs.most_common(1)
    if not (len(fits) == 1 or (n >= 2 and n >= FP_ONLY_MAJORITY * len(fits))):
        return None   # AcoustID names more than one song about equally: no guess
    recs = [r for r in fits if (title_key(r["title"]), plain(r["artists"][0])) == song]
    from beets.autotag.match import TrackMatch
    infos = svc.ask(lambda: list(svc.sources.tracks_for_ids([r["id"] for r in recs])))
    cands = [TrackMatch(svc.match.track_distance(item, i, incl_artist=False), i, item) for i in infos if i]
    if not cands:
        return None
    cands = [c for c in cands if not only_on_live_albums(svc, c.info)] or cands
    return min(cands, key=lambda c: (-own_releases(svc, c.info), c.info.track_id))


def find_recording(svc, item):
    """(TrackMatch or None, how). item.artist/title are set to the search terms that were used."""
    known = None
    if item.mb_trackid:   # a pick from Download by search, or a file tagged elsewhere
        infos = svc.ask(lambda: list(svc.sources.tracks_for_ids([item.mb_trackid])))
        if infos:
            from beets.autotag.match import TrackMatch
            known = TrackMatch(svc.match.track_distance(item, infos[0], incl_artist=True), infos[0], item), "known id"
            if says_same_version(item.title, mb_side(infos[0])) or item.get("phx_pin_rec"):
                return known   # (a song the user picked in the Edit sheet is taken whatever its title says)
        if item.get("phx_pin_rec"):
            return None, "MusicBrainz doesn't have the song you picked"
        # Another version than the title says (an old match to a demo, a live take, a "Chab radio edit"):
        # matched again from scratch, without the id (beets would try it first); kept if nothing else is found.
        item.mb_trackid = ""
    svc.ask(svc.chroma.acoustid_match, svc.log, item.path)
    terms, fallback = search_terms(item), None
    for artist, title in terms:
        item.artist, item.title = artist, title
        src = svc.Source(type="track", artist=artist, name=title, data=None, items=[item], id="", id_consensus=False)
        candidates = svc.ask(svc.match.tag_item, src).candidates
        hit = strong(svc, item, candidates)
        if hit:
            return hit, "matched"
        if not fallback:
            pick = renamed_artist(svc, item, candidates)
            fallback = (pick, "renamed artist") if pick else None
        if not fallback:
            pick = live_only(svc, item, candidates)
            fallback = (pick, "live only") if pick else None
    if fallback or known:
        return fallback or known
    item.artist, item.title = terms[0]   # unmatched: keep the cleaned artist and title
    if not (real("artist", item.artist) and real("title", item.title)) or item.get("phx_name_guess"):
        pick = fingerprint_only(svc, item)
        if pick:
            return pick, "fingerprint only"
    return None, "no match"


def says_same_version(file_title: str, mb: str) -> bool:
    """A known recording is the version the title says: the same version words, not another remixer's,
    and no mix/edit/session note the title doesn't have ("DARE (Chab radio edit)" isn't "DARE")."""
    have = plain(file_title)
    missing = [x for x in BRACKETS.findall(mb) if MIX_NOTE.search(x) and plain(x) not in have]
    return versions(file_title) == versions(mb) and same_version(file_title, mb) and not missing


# --- 3/4. home album, release and track -----------------------------------------------------------

def find_on(tracks: list[dict], item) -> dict | None:
    """The track that is this song: its recording, else same title (or main title) and length."""
    hit = next((t for t in tracks if t["recording"] and t["recording"] == item.mb_trackid), None)
    if hit:
        return hit
    want = title_key(item.title)
    near = [t for t in tracks if want in (title_key(t["title"]), title_key(main_title(t["title"])))
            and (not t["length"] or not item.length or abs(t["length"] - item.length) <= LENGTH_GAP)]
    return min(near, key=lambda t: abs((t["length"] or item.length) - item.length)) if near else None


def group_ok(g: dict, live: bool, version: bool = False) -> bool:
    """The artist's own album/EP/single: no compilations, DJ mixes, live albums (unless the song is live),
    remix singles/EPs (unless the song is a remix or other version). Soundtracks and mixtapes count (callers check they're credited to the artist: the
    Seatbelts' COWBOY BEBOP, a G-Eazy mixtape), after the plain ones."""
    kind = (g.get("primary_type") or "").lower()
    extra = {s.lower() for s in g.get("secondary_types") or []} - OWN_EXTRAS
    return kind in TYPE_RANK and (not extra or (live and extra == {"live"}) or (version and extra == {"remix"}))


def rank(g: dict, version: bool = False) -> tuple:
    """Albums first, then EPs, then singles, earliest first. A remix or other version is the other way
    round: it keeps its own single/EP even when a deluxe album also lists it."""
    extra = bool({s.lower() for s in g.get("secondary_types") or []} & OWN_EXTRAS)
    kind = TYPE_RANK[(g.get("primary_type") or "").lower()]
    return (2 - kind if version else kind), extra, g.get("first_release_date") or "9999"


def release_order(r: dict, group_title: str) -> tuple:
    """Standard release first: official, titled like the album, no edition note, worldwide/US/UK, earliest."""
    return (STATUS_RANK.get((r.get("status") or "").lower(), 9), plain(r.get("title")) != plain(group_title),
            bool(r.get("disambiguation")), COUNTRY_RANK.get(r.get("country") or "", len(COUNTRY_RANK)),
            date_key(r.get("date")))


def date_key(date: str | None) -> str:
    """For sorting: a date with only a year ("2011") after the full dates of that year, since a release
    MusicBrainz knows less about is rarely the first one (Born This Way's 2-disc edition said "2011")."""
    d = date or "9999"
    return d + "-99-99"[len(d) - 4:] if len(d) < 10 else d


def on_group(svc, g: dict, item, known_release: str | None = None):
    """(release, track, on the standard release) of the group with the song: the standard release
    first, then the next ones, then the one the recording is known to be on."""
    rels = sorted(svc.group_releases(g["id"]), key=lambda r: release_order(r, g.get("title")))
    rels = [r for r in rels if STATUS_RANK.get((r.get("status") or "").lower(), 9) <= 1][:RELEASES_TRIED]
    if known_release and known_release not in {r["id"] for r in rels}:
        rels.append({"id": known_release})
    standard = True
    for rel in rels:
        tracks = svc.tracks(rel["id"])
        if not tracks:
            continue   # nobody entered its track list
        t = find_on(tracks, item)
        if t:
            return rel, t, standard
        standard = False
    return None


def candidate_groups(svc, item, rec: dict, hint: str, live: bool, version: bool) -> list[tuple[dict, str | None]]:
    """(group, a release known to have the recording) from the recording's own releases and the album
    YouTube named."""
    ids = {item.mb_artistid} - {""}   # the main artist only: not a guest's own album ("See You Again" isn't Charlie Puth's)
    seen: dict[str, tuple[dict, str | None]] = {}
    for rel in rec.get("releases") or []:
        g = rel.get("release_group") or {}
        if g.get("id") and g["id"] not in seen and group_ok(g, live, version) \
                and STATUS_RANK.get((rel.get("status") or "").lower(), 9) <= 1 and by_artist(rel, item.artist, ids):
            seen[g["id"]] = (g, rel["id"])
    if hint:
        for g in svc.groups_named(item.artist, hint):
            if g["id"] not in seen and group_ok(g, live, version):
                seen[g["id"]] = (g, None)
    return list(seen.values())


def came_out(rec: dict, groups: list) -> int:
    """The year the song first came out: its earliest official release, or the earliest group the
    recording itself is on (a group from YouTube's album name doesn't count: "Weezer" also names the 1994
    Blue Album). Promos, demos and bootlegs don't count (3 Doors Down's 1997 demo tape of "Kryptonite")."""
    official = [year_of(r.get("date")) for r in rec.get("releases") or [] if (r.get("status") or "").lower() == "official"]
    years = [y for y in official if y] or [year_of(rec.get("first_release_date"))]
    years = [y for y in years + [year_of(g.get("first_release_date")) for g, known in groups if known] if y]
    return min(years) if years else 0


def find_home(svc, item, live: bool, hint: str):
    """(group, release, track) or None. item has its recording, artist and title by now."""
    rec = svc.recording(item.mb_trackid)
    version = bool(versions(item.title) - {"live"})
    groups = candidate_groups(svc, item, rec, hint, live, version)
    first = came_out(rec, groups)
    def in_time(g):
        return not first or not year_of(g.get("first_release_date")) \
            or year_of(g.get("first_release_date")) <= first + HOME_YEARS
    # The best-ranked group with the song; among groups of that type, one whose standard release has it
    # beats one where only a special edition does (the 2011 Icelandic "My Head Is an Animal" has a
    # Japanese reissue listing the international songs; their home is the international album).
    best = None
    for g, known in sorted(groups, key=lambda x: rank(x[0], version)):
        if best and (rank(g, version)[0] != rank(best[0], version)[0] or best[3]):
            break
        found = in_time(g) and on_group(svc, g, item, known)
        if found and (not best or found[2]):
            best = (g, *found)
    if (best and rank(best[0])[0] == 0) or version or live or not item.mb_artistid:
        return best   # an album, or a remix/version that keeps its own release
    # The artist's other albums/EPs around the time the song came out (singles also come out up to two
    # years before their album); albums named like the song or its single first (title tracks, and the
    # only clue when MusicBrainz knows no date: "Get Up Offa That Thing").
    def near(g):
        return in_time(g) and (not first or year_of(g.get("first_release_date")) >= first - 2)
    names = {plain(main_title(item.title))} | ({plain(best[0].get("title"))} if best else set())
    known_ids, tried = {x["id"] for x, _ in groups}, 0
    for g in sorted(svc.artist_groups(item.mb_artistid), key=lambda g: (plain(g.get("title")) not in names, rank(g))):
        if (best and rank(g)[0] >= rank(best[0])[0]) or not near(g) or g["id"] in known_ids:
            continue
        found = on_group(svc, g, item)
        if found:
            return g, *found
        tried += 1
        if tried >= ARTIST_GROUPS_TRIED:
            break
    return best


# --- one song -------------------------------------------------------------------------------------

def keep_notes(item, file_title: str) -> list[str]:
    """The file's own title notes stay when MusicBrainz's title lacks them (it keeps "radio edit",
    "Orjan Nilsen remix" in its note): never strip version info. Returns the file's "feat." guests, which
    stay too when MusicBrainz doesn't credit them ("Satisfaction (feat. The Biz)")."""
    m = FEAT.search(file_title)
    guests = [n for n in re.split(r"\s*(?:,|&|\band\b)\s*", m.group(1) or m.group(2)) if n] if m else []
    for note in BRACKETS.findall(FEAT.sub("", file_title)):
        adds = versions(f"({note})") - versions(item.title)   # "remix", "live", "demo"...
        mix = not versions(f"({note})") and MIX_NOTE.search(note) and plain(note) not in plain(item.title)   # "radio edit"
        if adds or mix:   # not "(2019 Remaster)", "(mono)": not a version
            item.title += f" ({note})"
    return guests


def credit(item, guests: list[str] = ()) -> None:
    """Main artist as artist, the others (and the file's own guests) in the title; album artist and sort
    names follow."""
    names = [n for n in (item.artists or []) if n] if item.mb_trackid else []
    # MusicBrainz may list a duo's credit first and then each member: ["Steve Angello & Laidback Luke",
    # "Steve Angello", "Laidback Luke", "Robin S"] -> "(feat. Robin S)" only
    extra = [n for n in names[1:] if not name_in(n, names[0])] if names else []
    if names:
        item.artist = names[0]   # not beets' joined "Skrillex & ناي برغوثي"
    extra += [n for n in guests if not name_in(n, item.artist) and not any(name_in(n, e) for e in extra)]
    item.title = with_featured(item.title, extra)
    item.albumartist = item.artist
    item.artist_sort = item.albumartist_sort = item.artist


def album_artist(group_credit: list, item) -> str:
    """The album's main artist: the first on its release group's credit, the same for every song on it
    (Gershwin's "Rhapsody in Blue / An American in Paris" has two orchestras; each song's own main artist
    split it into two albums, in the window and on an iPod). The song's own spelling when that first
    artist is the song's main artist ("Ye", not "Kanye West")."""
    first = next((c for c in group_credit or [] if isinstance(c, dict)), None)
    if not first:
        return item.artist
    a = first.get("artist") or {}
    if (a.get("id") and a["id"] == item.mb_artistid) \
            or plain(item.artist) in {plain(n) for n in (a.get("name"), first.get("name")) if n}:
        return item.artist
    return a.get("name") or first.get("name") or item.artist


def identify(svc, item) -> dict:
    """Decide one song in place. Returns {"status", "how", "notes"}. Its length stays the file's own:
    beets' apply_metadata copies MusicBrainz's length too, and a re-check (--library) would store it.
    Put back only at the end, so the album choice compares the lengths it always has."""
    length = item.length
    try:
        return _decide(svc, item)
    finally:
        item.length = length


def _decide(svc, item) -> dict:
    hint, file_title = item.album or "", item.title or ""
    found, how = find_recording(svc, item)
    if not found:
        item.album = EDITION.sub("", item.album or "").strip()
        credit(item)
        return {"status": "unmatched", "how": how, "notes": []}
    for field in ("album", "albumartist", "mb_albumid", "mb_releasegroupid", "track", "tracktotal", "disc"):
        item[field] = 0 if field in ("track", "tracktotal", "disc") else ""
    found.apply_metadata(from_scratch=False)
    guests = keep_notes(item, file_title)
    credit(item, guests)
    live = "live" in versions(mb_side(found.info))
    if item.get("phx_pin_group"):   # the album the user picked, and only that one
        home = pinned_home(svc, item, item["phx_pin_group"])
        if not home:
            return {"status": "skipped", "how": "it isn't on the album you picked", "notes": []}
    else:
        home = find_home(svc, item, live, hint)
    notes = [how]
    if home:
        g, rel, t = home[:3]
        item.album = g.get("title") or item.album
        item.mb_releasegroupid, item.mb_albumid = g["id"], rel["id"]
        item.track, item.tracktotal, item.disc = t["position"], t["count"], t["disc"]
        item.releasegroupdisambig = g.get("disambiguation") or ""
        item.year = year_of(g.get("first_release_date")) or year_of(rel.get("date")) or item.year
        if t["recording"] and t["recording"] != item.mb_trackid and not live:
            item.mb_trackid = t["recording"]   # the album's own copy of the recording, with its credits
            item.artists = t["artists"] or item.artists   # in the album's order: Collision Course is "Linkin Park & JAY-Z"
        if t["title"] and title_key(t["title"]) == title_key(item.title):
            item.title = t["title"]   # spelled as on the album ("Hash Pipe", not the recording's "Hashpipe")
            keep_notes(item, file_title)
        credit(item, guests)
        item.albumartist = item.albumartist_sort = album_artist(
            svc.group(g["id"]).get("artist_credit") or g.get("artist_credit"), item)
        notes.append(f'{(g.get("primary_type") or "").lower()} "{item.album}"')
    else:
        rec = svc.recording(item.mb_trackid)
        item.year = year_of(rec.get("first_release_date")) or item.year
        # The album YouTube named, even a compilation or soundtrack ("Cars"): better than none
        item.album = EDITION.sub("", hint).strip()
        notes.append(f'album "{item.album}" (YouTube\'s)' if item.album else "no album")
    item.month = item.day = 0
    moved = bool(item.album) and plain(EDITION.sub("", hint)) != plain(EDITION.sub("", item.album))
    return {"status": "identified", "how": how, "notes": notes, "moved": moved}


DECIDED = ("artist", "title", "album", "albumartist", "year", "track", "tracktotal", "disc", "length",
           "mb_trackid", "mb_albumid", "mb_releasegroupid", "mb_artistid", "trackdisambig", "releasegroupdisambig")


EDIT_FIELDS = ("title", "artist", "album", "albumartist")   # what a hand edit in another program changes

# --- keeping a file's own tags (Import a Folder / Scan Music Folder with keep_tags on) -------------
# A field the file already has (and that isn't junk) is kept and named in the song's phx_locked, so
# nothing later (albums.py, fillgenres, a Preferences re-check) changes it either. MusicBrainz still
# fills the empty fields and the invisible ids (mb_trackid: duplicates, the sound map and genres need it).
# The album fields go together: the file's album keeps its own track/year, and MusicBrainz's numbers
# and album ids are used only when MusicBrainz's album has the same name (a compilation track stays on
# "Now 52" without Rumours' track number). A file's own cover is kept ("art").
IDENTITY = ("title", "artist", "artists", "artist_sort")
ALBUM_BLOCK = ("album", "albumartist", "albumartist_sort", "track", "tracktotal", "disc", "disctotal",
               "year", "month", "day")
KEEPABLE = IDENTITY + ALBUM_BLOCK + ("genres",)


def snapshot(item, fields) -> dict:
    return {f: item.get(f) for f in fields}


def file_locks(before: dict, has_art: bool) -> set:
    """The fields of a new file that stay as they are."""
    locks = {f for f in IDENTITY + ("genres",) if real(f, before.get(f))}
    if "artist" not in locks:
        locks -= {"artists", "artist_sort"}   # the credit list and sort name follow the shown name
    if real("album", before.get("album")):   # no album of its own: MusicBrainz's whole album block
        locks |= {f for f in ALBUM_BLOCK if real(f, before.get(f))}
        if "albumartist" not in locks:
            locks.discard("albumartist_sort")
    if has_art:
        locks.add("art")
    return locks


def same_name(a: str, b: str) -> bool:
    a, b = EDITION.sub("", a or "").strip(), EDITION.sub("", b or "").strip()
    return (plain(a) or a.lower()) == (plain(b) or b.lower())   # names plain() can't spell (non-Latin) as they are


def restore_locked(item, before: dict, locks: set) -> None:
    """Locked fields back to what they were, after identify decided the song."""
    if "album" in locks and not same_name(item.album, before.get("album")):
        # MusicBrainz put the song on another album: the file's album stays whole, without that album's
        # numbers or ids (albums.py would otherwise file it under MusicBrainz's album)
        for f in ALBUM_BLOCK:
            if before.get(f) is not None:
                item[f] = before[f]
        item.mb_albumid = item.mb_releasegroupid = ""
        item["releasegroupdisambig"] = ""
    for f in locks:
        if before.get(f) is not None:   # "art" and other non-tag names have no value here
            item[f] = before[f]


def tag_key(x) -> str:
    """A new file's key when it has no YouTube id: its tags as written, which beets imports as they are
    (the file name changes on import). albums.py finds the song by it."""
    return "tags:" + "|".join([plain(x.get("artist") or ""), plain(x.get("title") or ""),
                               plain(x.get("album") or ""), str(int(x.get("track") or 0))])


def name_guess(item, stem: str) -> bool:
    """A file without a real title tag ("Track 01", none): artist and title from its file name
    (tagnames.from_name), so it can be searched for, isn't nameless in the library, and beets' duplicate
    check (artist + title) doesn't take every nameless file for the same song. A guess is never kept as
    the file's own tag. Returns whether it guessed."""
    if real("title", item.title):
        return False
    item.artist, item.title = from_name(stem, item.artist)
    for f in ("album", "albumartist"):
        if not real(f, item.get(f)):
            item[f] = ""   # "Unknown Album" would stay on a song that isn't matched
    return True


def has_cover(path) -> bool:
    from mediafile import MediaFile
    try:
        return bool(MediaFile(str(path)).art)
    except Exception:   # noqa: BLE001 - unreadable art: nothing to keep
        return False


def kept_run() -> dict:
    try:
        return json.loads(RUN_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


class Run:
    """One identify pass: asks for each song, stops after GIVE_UP_AFTER songs in a row without an answer,
    and keeps what was decided for albums.py (merged into RUN_FILE: a download's pass and the pending
    pass after it both count)."""

    def __init__(self, svc) -> None:
        self.svc, self.silent, self.decided = svc, 0, {}

    @property
    def gave_up(self) -> bool:
        return self.silent >= GIVE_UP_AFTER

    def one(self, item, key: str, before: dict | None = None, locks: set = frozenset()) -> dict:
        """locks: fields put back to their value in before once the song is decided."""
        name = f"{item.artist} - {item.title}"
        try:
            result = identify(self.svc, item)
            self.silent = 0
        except NoAnswer as e:
            self.silent += 1
            result = {"status": "pending", "how": str(e), "notes": []}
            if self.gave_up:
                print(f"  identify: couldn't reach MusicBrainz/AcoustID ({e}), stopping for now", flush=True)
        if locks and result["status"] != "pending":
            restore_locked(item, before, locks)
            if "album" in locks:
                result["moved"] = False   # still on the album it came with
            result["notes"] = result["notes"] + ["kept its own tags"]
        print(f"  identify: {name} -> {item.artist} - {item.title}: {result['status']}, "
              f"{', '.join(result['notes']) or result['how']}", flush=True)
        self.decided[key] = {"status": result["status"], "moved": bool(result.get("moved"))}
        if locks:
            self.decided[key]["locked"] = sorted(locks)
        return result

    def rekey(self, old: str, new: str) -> None:
        if old != new and old in self.decided:
            self.decided[new] = self.decided.pop(old)

    def save(self) -> None:
        RUN_FILE.parent.mkdir(exist_ok=True)
        RUN_FILE.write_text(json.dumps({**kept_run(), **self.decided}, ensure_ascii=False), encoding="utf-8")


def inbox(run: Run, folder: Path, decide: str | None, keep: bool = False) -> None:
    """New files: decided and written before beets imports them (each file written once).
    keep: music the user already had; its own tags stay (see restore_locked)."""
    out = {}
    for path in sorted(p for p in folder.iterdir() if p.suffix.lower() in AUDIO):
        if run.gave_up:
            break
        item = Item.from_path(str(path))
        # the YouTube link yt-dlp put in the comment tag (albums.py finds the song by it after import),
        # else the id in the file name, else the tags (tag_key: beets renames the file on import)
        vid = re.search(r"(?:v=|youtu\.be/)([0-9A-Za-z_-]{11})", item.comments or "") \
            or re.search(r"\[([0-9A-Za-z_-]{11})\]$", path.stem)
        before = snapshot(item, KEEPABLE)
        locks = file_locks(before, has_cover(path)) if keep and not ID_IN_NAME.search(path.stem) else set()
        guessed = not vid and name_guess(item, path.stem)
        guess = snapshot(item, ("artist", "title"))
        if guessed:
            item["phx_name_guess"] = 1   # lets find_recording try the fingerprint alone (memory only, never stored)
        key = vid.group(1) if vid else path.stem
        result = run.one(item, key, before, locks)
        if guessed:
            del item["phx_name_guess"]
        if decide:
            out[path.name] = {**{k: item.get(k) for k in DECIDED}, **result, "locked": sorted(locks), "guessed": guessed}
            continue
        if guessed and result["status"] == "pending":
            # no answer, but the name from the file name still goes in (only that: the file is read again,
            # without identify's half-made changes): a nameless file would be imported as "_" and look
            # like every other nameless file to beets' duplicate check
            item = Item.from_path(str(path))
            item.update(guess)
        write = result["status"] != "pending" or guessed
        written = write and item.try_write()
        if write and not written:
            print(f"  identify: couldn't write tags - {path.name}", flush=True)
        if not vid:
            run.rekey(key, tag_key(item if written else before))   # the tags the file now carries
    if decide:
        Path(decide).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")


def edited_elsewhere(item) -> bool:
    """The file's tags no longer say what the library says: changed in another program."""
    from mediafile import MediaFile
    try:
        f = MediaFile(item.path.decode() if isinstance(item.path, bytes) else item.path)
    except Exception:   # noqa: BLE001 - unreadable file: treat as edited, never overwrite it
        return True
    return any((getattr(f, k) or "").strip() != (item.get(k) or "").strip() for k in EDIT_FIELDS)


def locked_fields(item) -> set:
    return {f.strip() for f in str(item.get("phx_locked") or "").split(",") if f.strip()}


PIN_FLAGS = ("phx_pin_rec", "phx_pin_group")


def pin_on(item, pin: dict) -> None:
    """The Edit sheet's "Wrong song?" / "Wrong album?" pick: the recording is taken as it is (no version
    check: the user chose it) and the album is that release group only (pinned_home)."""
    if pin.get("recording"):
        item.mb_trackid = pin["recording"]
        item["phx_pin_rec"] = 1
    if pin.get("group"):
        item["phx_pin_group"] = pin["group"]


def pinned_home(svc, item, gid: str):
    """(group, release, track) of the album the user picked, or None when the song isn't on it."""
    g = svc.group(gid)
    found = on_group(svc, {**g, "id": gid}, item)
    return ({**g, "id": gid}, *found) if found else None


def library(run: Run, lib, which: str, redo_edited: bool, pins: dict | None = None) -> dict:
    """Songs already in the library, decided again in place: "pending" (no answer last time; after
    every download), "unmatched" (Preferences > Songs without a match), "all" (check every song with
    the current rules: a song keeps its recording, its album, edition, track and credits are redone) or
    "ids:12,40" (those songs: the Edit sheet's "back to automatic"; asked for by hand, so a song changed
    in another program is checked too). Fields set by hand or kept from an imported file (phx_locked) are
    kept; songs changed in another program are skipped unless redo_edited. Music you put in the folder
    (core.is_yours) is never moved, and skipped when its folder's matching is off. Returns {old path: new
    path} of moved files."""
    if which.startswith("ids:"):
        spec = which[4:]   # "12,40", or a JSON file with the list (too many for a command line)
        raw = spec.split(",") if re.fullmatch(r"[\d,]+", spec) else json.loads(Path(spec).read_text(encoding="utf-8"))
        wanted = [int(x) for x in raw if str(x).strip().isdigit()]
        todo, redo_edited = [i for i in (lib.get_item(n) for n in wanted) if i], True
    else:
        pick = {"pending": lambda i: i.get("phx_status") == "pending",
                "unmatched": lambda i: not i.mb_trackid or i.get("phx_status") in ("unmatched", "pending"),
                "all": lambda i: True}[which]
        todo = [i for i in lib.items() if pick(i)]
    # an imported file that got no answer a moment ago: its kept fields are only in this run's file,
    # since albums.py stores them on the song after this pass
    run_locks = {k: set(v["locked"]) for k, v in kept_run().items() if isinstance(v, dict) and v.get("locked")}
    settings = core.load_settings()
    off = [i for i in todo if core.item_matching(i, settings) == "off"]
    todo = [i for i in todo if core.item_matching(i, settings) != "off"]
    if off:
        print(f"  identify: {len(off)} song{'' if len(off) == 1 else 's'} left as they are (matching is off for their folder)", flush=True)
    print(f"  identify: checking {len(todo)} song{'' if len(todo) == 1 else 's'}", flush=True)
    moves = {}
    for item in todo:
        if run.gave_up:
            break
        if not redo_edited and edited_elsewhere(item):
            print(f"  identify: {item.artist} - {item.title}: left as it is (changed in another program)", flush=True)
            continue
        pin = (pins or {}).get(str(item.id))
        locks = locked_fields(item) | run_locks.get(tag_key(item), set())
        if pin:   # the user picked the right song or album: what they set by hand is MusicBrainz's to decide now
            locks -= set(IDENTITY + ALBUM_BLOCK)
        if core.item_matching(item, settings) == "fill":   # music you put in the folder: its file's real tags stay,
            # even when cdmatch.py pinned it to its album (a pin then only fills what the file lacks)
            locks |= file_locks(snapshot(Item.from_path(item.path), KEEPABLE), has_cover(os.fsdecode(item.path)))
        if locks != locked_fields(item):
            item["phx_locked"] = ",".join(sorted(locks))
        before = snapshot(item, set(ALBUM_BLOCK) | locks)
        old_path, old_artist = item.path, plain(first_artist(item.artist))
        if pin:
            pin_on(item, pin)
        result = run.one(item, f"id:{item.id}", before, locks)
        if pin:
            for k in PIN_FLAGS:
                if k in item:
                    del item[k]   # memory only, never stored
            if result["status"] != "identified":   # the pick didn't work out: the song stays exactly as it was
                item.load()
                run.decided.pop(f"id:{item.id}", None)
                print(f"  identify: skipped ({result['how']}) - {item.artist} - {item.title}", flush=True)
                continue
        if result["status"] == "pending":
            # tags untouched, tried again next time: identify's half-made changes (it tries search terms
            # on the artist/title) are dropped, else the library would no longer match the file
            item.load()
            item["phx_status"] = "pending"
            if locks != locked_fields(item):
                item["phx_locked"] = ",".join(sorted(locks))
            item.store()
            continue
        item["phx_status"] = result["status"]
        if result["status"] == "identified" and "phx_name_guess" in item:   # inplace.py's guessed names: settled now
            del item["phx_name_guess"]
        if plain(first_artist(item.artist)) != old_artist and item.genres and item.genres[0] == item.get("genre_filed"):
            item.genres = []   # the pipeline's own genre pick for the old artist: fillgenres picks again
        if not core.may_write(item, settings):   # still a guess (not found on MusicBrainz): the library only
            item.store()
            continue
        if not item.try_write():
            print(f"  identify: couldn't write tags, will try again next time - {item.artist} - {item.title}", flush=True)
            continue
        try:
            if not core.is_yours(item):   # music you put in the folder stays where you put it
                item.move()
        except Exception as e:   # noqa: BLE001 - the tags are right; the old file name stays
            print(f"  identify: couldn't move file ({e}) - {item.artist} - {item.title}", flush=True)
        item.store()
        if item.path != old_path:
            moves[os.fsdecode(old_path)] = os.fsdecode(item.path)
    return moves


def main() -> int:
    args = sys.argv[1:]
    decide = args[args.index("--decide") + 1] if "--decide" in args else None
    config.read()
    config.set_file(args[0])
    run = Run(Services())
    if "--library" in args:
        from beets.library import Library

        from playlists import writeplaylists
        out_root = Path(config["directory"].as_filename())
        lib = Library(config["library"].as_filename(), str(out_root))
        pins = json.loads(Path(args[args.index("--pin") + 1]).read_text(encoding="utf-8")) if "--pin" in args else None
        moves = library(run, lib, args[args.index("--library") + 1], "--redo-edited" in args, pins)
        if moves:
            writeplaylists.relink(moves, out_root)
    else:
        inbox(run, Path(args[1]), decide, keep="--keep-tags" in args)
    if not decide:
        run.save()
    return 1 if run.gave_up else 0


if __name__ == "__main__":
    sys.exit(main())
