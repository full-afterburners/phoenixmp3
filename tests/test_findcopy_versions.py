"""findcopy.versions() and mbsearch.same_song_key(): every version word versionguard knows also counts when a
YouTube upload is compared with a song ("never match across versions")."""
import pytest

from music_finding import findcopy, mbsearch

NOTES = ["Karaoke", "Nightcore", "A Cappella", "Acapella", "Unplugged", "Reprise", "Alternate Take", "Take 2",
         "Rehearsal", "BBC Session", "Re-Recorded", "Remixed", "Live", "Acoustic", "Sped Up"]


@pytest.mark.parametrize("note", NOTES)
def test_a_version_note_never_equals_the_plain_song(note):
    assert findcopy.versions(f"Everlong ({note})") != findcopy.versions("Everlong")


@pytest.mark.parametrize("note", NOTES)
def test_a_version_note_stays_in_the_search(note):
    assert findcopy.search_title(f"Everlong ({note})") == f"Everlong ({note})"


@pytest.mark.parametrize("note", NOTES)
def test_a_version_never_lends_its_length_to_the_plain_song(note):
    assert mbsearch.same_song_key(f"Everlong ({note})") != mbsearch.same_song_key("Everlong")


@pytest.mark.parametrize("note", ["Radio Edit", "2011 Remaster", "Bonus Track"])
def test_notes_for_the_same_performance_still_match(note):
    assert findcopy.versions(f"Everlong ({note})") == findcopy.versions("Everlong")


def test_two_spellings_of_one_version_match():
    assert findcopy.versions("Everlong (Acapella)") == findcopy.versions("Everlong (A Cappella)")


def test_refusals_name_the_version_once():
    song = {"title": "Everlong", "artist": "Foo Fighters", "duration": 250}
    info = {"title": "Everlong (Unplugged)", "artist": "Foo Fighters", "duration": 250}
    assert findcopy.refusals(song, info) == ["different version: Unplugged"]
