# cleantitles: tidying YouTube-style tags. It only removes things; version info stays.
import pytest

from song_matching.cleantitles import clean_artist, clean_title, unfeat_artist


@pytest.mark.parametrize("title, artist, expected", [
    ("Caamp - Moonsmoke (Official Audio)", "Caamp", "Moonsmoke"),
    ("Moonsmoke (Lyric Video)", "Caamp", "Moonsmoke"),
    ("Moonsmoke [Official Music Video]", "Caamp", "Moonsmoke"),
    ("Moonsmoke (Visualizer)", "Caamp", "Moonsmoke"),
    ("Moonsmoke (HD)", "Caamp", "Moonsmoke"),
    ("Moonsmoke (Live)", "Caamp", "Moonsmoke (Live)"),               # version info stays
    ("Moonsmoke (Remix) (Official Audio)", "Caamp", "Moonsmoke (Remix)"),
    ("Caamp: Moonsmoke", "Caamp", "Moonsmoke"),
    ("Caamp – Moonsmoke", "Caamp", "Moonsmoke"),
    ("Caamp -Moonsmoke", "Caamp", "Moonsmoke"),
    ("Caamp | Moonsmoke", "Caamp", "Moonsmoke"),
    ("Zach Bryan - Spotless", "Zach Bryan, The Lumineers", "Spotless"),  # first of several artists
    ("Caamp - ", "Caamp", "Caamp -"),                                   # nothing left: keep it
    ("Air-Conditioned Nightmare", "Air", "Air-Conditioned Nightmare"),  # a dash inside a word isn't a separator
])
def test_clean_title(title, artist, expected):
    assert clean_title(title, artist) == expected


@pytest.mark.parametrize("artist, expected", [
    ("Caamp - Topic", "Caamp"),
    ("CaampVEVO", "Caamp"),
    ("Simon & Garfunkel / Simon & Garfunkel", "Simon & Garfunkel"),
    ("Simon & Garfunkel; Simon & Garfunkel", "Simon & Garfunkel"),
    ("Tyler, The Creator", "Tyler, The Creator"),
    ("AC/DC", "AC/DC"),
    ("A / B", "A / B"),
])
def test_clean_artist(artist, expected):
    assert clean_artist(artist) == expected


@pytest.mark.parametrize("title, artist, expected", [
    ("Spotless (feat. The Lumineers)", "Zach Bryan, The Lumineers", "Zach Bryan"),
    ("Spotless [ft. The Lumineers]", "Zach Bryan & The Lumineers", "Zach Bryan"),
    ("Song feat. B and C", "A, B and C", "A"),
    ("Spotless", "Zach Bryan, The Lumineers", "Zach Bryan, The Lumineers"),   # no credit in the title
    ("Song (feat. Earth)", "Earth, Wind & Fire", "Earth, Wind & Fire"),        # a band name, not a credit
])
def test_unfeat_artist(title, artist, expected):
    assert unfeat_artist(title, artist) == expected
