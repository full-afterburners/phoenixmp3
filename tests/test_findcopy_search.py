"""findcopy.search_title(): the words YouTube Music is searched with. A bracketed note without a version word
is left out of the search, since YouTube's titles rarely carry it ("Harry Belafonte Brown Skin Girl (Calypso)"
found only "Skin To Skin"); a version note stays, so a search never drifts to another version. The title the
match is judged on is unchanged."""
from music_finding import findcopy


def test_notes_without_version_words_are_left_out():
    assert findcopy.search_title("Jamaica Farewell (Based On Traditional Aire)") == "Jamaica Farewell"
    assert findcopy.search_title("Brown Skin Girl (Calypso)") == "Brown Skin Girl"
    assert findcopy.search_title("Song [Bonus Track]") == "Song"


def test_version_notes_stay():
    assert findcopy.search_title("Jamaica Farewell (Live)") == "Jamaica Farewell (Live)"
    assert findcopy.search_title("Hold On (Acoustic Version) (Bonus)") == "Hold On (Acoustic Version)"
    assert findcopy.search_title("Song (Mark Ronson Remix)") == "Song (Mark Ronson Remix)"


def test_plain_and_all_bracket_titles_are_kept_whole():
    assert findcopy.search_title("Day O") == "Day O"
    assert findcopy.search_title("(Untitled)") == "(Untitled)"   # nothing left: search with the title as it is
    assert findcopy.search_title("") == ""


class _Search:
    """Records the URLs searched; returns no results."""

    def __init__(self):
        self.urls = []

    def extract_info(self, url, download=False):
        self.urls.append(url)
        return {"entries": []}


def test_find_and_candidates_search_without_the_note():
    song = {"id": None, "title": "Brown Skin Girl (Calypso)", "artist": "Harry Belafonte", "duration": None}
    s = _Search()
    assert findcopy.find(s, None, song) is None
    findcopy.candidates(s, None, song)
    assert s.urls and all("Calypso" not in u and "Brown%20Skin%20Girl" in u for u in s.urls)
