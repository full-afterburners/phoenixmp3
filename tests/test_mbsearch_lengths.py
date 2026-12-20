"""mbsearch.tracks(): a track MusicBrainz has no length for (on its release and its recording) borrows the length
of the same song on another edition of the album. Without a length the album's YouTube playlist can't be matched
and a live take can pass for the studio one (Harry Belafonte's Calypso, 1956 US edition, 2026-12-20)."""
from music_finding import mbsearch


def _track(pos, title, length=None, rec_length=None):
    return {"position": pos, "title": title, "length": length, "recording": {"id": f"r-{title}-{pos}", "title": title, "length": rec_length}}


def _release(rid, tracks, status="Official"):
    return {"id": rid, "title": "Calypso", "status": status, "media": [{"format": "CD", "tracks": tracks}]}


class FakeApi:
    def __init__(self, release, others):
        self.release, self.others, self.browsed = release, others, 0

    def get_release(self, release_id, includes=None):
        return {**self.release, "artist_credit": [{"name": "Harry Belafonte", "artist": {"id": "a1", "name": "Harry Belafonte"}}],
                "release_group": {"id": "g1", "title": "Calypso", "first_release_date": "1956", "primary_type": "Album"}}

    def _browse(self, entity, **kwargs):
        assert entity == "release" and kwargs.get("release-group") == "g1" and "recordings" in kwargs.get("inc", "")
        self.browsed += 1
        return self.others if kwargs.get("offset", 0) == 0 else []


def lengths(api):
    return [t["length"] for t in mbsearch.tracks(api, "rel-1")["tracks"]]


def test_missing_lengths_come_from_the_same_song_on_another_edition():
    rel = _release("rel-1", [_track(1, "Day O"), _track(2, "Jamaica Farewell (Based On Traditional Aire)"), _track(3, "Dolly Dawn", 196000)])
    cd = _release("rel-2", [_track(1, "Day-O (The Banana Boat Song)", 182000), _track(2, "Jamaica Farewell", 185000), _track(3, "Dolly Dawn", 197000)])
    # punctuation and notes without a version word don't count: "Day O" is "Day-O (The Banana Boat Song)"
    assert lengths(FakeApi(rel, [rel, cd])) == [182, 185, 196]


def test_the_same_position_on_an_edition_with_as_many_tracks_wins():
    rel = _release("rel-1", [_track(1, "Hosanna"), _track(2, "Star O")])
    same_count = _release("rel-2", [_track(1, "Hosanna", 200000), _track(2, "Star O", 160000)])
    longer = _release("rel-3", [_track(1, "Star O", 300000), _track(2, "Hosanna", 290000), _track(3, "Bonus", 100000)])
    assert lengths(FakeApi(rel, [longer, same_count])) == [200, 160]


def test_otherwise_the_middle_of_the_matches():
    rel = _release("rel-1", [_track(1, "Hosanna"), _track(2, "x"), _track(3, "y")])
    others = [_release(f"rel-{i}", [_track(1, "Hosanna", ms)]) for i, ms in enumerate((150000, 210000, 212000), 2)]
    assert lengths(FakeApi(rel, others))[0] == 210


def test_a_version_never_lends_its_length():
    rel = _release("rel-1", [_track(1, "Jamaica Farewell")])
    live = _release("rel-2", [_track(1, "Jamaica Farewell (Live)", 313000)])
    assert lengths(FakeApi(rel, [live])) == [None]


def test_no_extra_request_when_every_length_is_known():
    rel = _release("rel-1", [_track(1, "Hosanna", None, 200000)])   # the recording's own length counts
    api = FakeApi(rel, [])
    assert lengths(api) == [200] and api.browsed == 0


def test_a_failed_lookup_leaves_the_lengths_missing():
    rel = _release("rel-1", [_track(1, "Hosanna")])

    class Down(FakeApi):
        def _browse(self, entity, **kwargs):
            raise OSError("MusicBrainz didn't answer")

    assert lengths(Down(rel, [])) == [None]
