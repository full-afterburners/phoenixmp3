# versionguard.versions(): the one list of version words (identify, albums, dedupe, importfolder).
import pytest

from versionguard import differs, versions


@pytest.mark.parametrize("title, expected", [
    ("Everlong", set()),
    ("Everlong (Live)", {"live"}),
    ("Strobe (Club Mix)", {"remix"}),
    ("Strobe (Remixed)", {"remix"}),
    ("Hurt (Acoustic Version)", {"acoustic"}),
    ("Song (Demo)", {"demo"}),
    ("Song (Take 2)", {"take 2"}),
    ("Song (take  2)", {"take 2"}),
    ("Song (Alt. Take)", {"alternate"}),
    ("Song (Acapella)", {"a cappella"}),
    ("Song (A Capella)", {"a cappella"}),
    ("Song (Acappella)", {"a cappella"}),
    ("Song (A Cappella)", {"a cappella"}),
    ("Song (BBC Sessions)", {"session"}),
    ("Love Story (Taylor's Version) [Re-Recorded]", {"rerecorded"}),
    ("Song (Live Acoustic)", {"live", "acoustic"}),
    ("Song (Slowed + Reverb)", {"slowed"}),
    ("", set()),
    (None, set()),
])
def test_version_words(title, expected):
    assert versions(title) == expected


@pytest.mark.parametrize("title", [
    "Dock of the Bay (2020 Remaster)",   # same recording
    "Song (Radio Edit)",                  # the album version usually is the radio edit
    "Song (Single Version)",
    "Song (Original Mix)",
    "Song (Radio Mix)",
    "Song (Dolby Atmos mix)",             # MusicBrainz's note for the same performance
    "Song (Mono Mix)",
])
def test_same_performance_labels_are_no_version(title):
    assert versions(title) == set()


def test_words_inside_other_words_dont_count():
    assert versions("Olive Tree") == set()      # "live" inside "Olive"
    assert versions("Mixtape Memories") == set()


def test_differs():
    assert differs("Everlong", "Everlong (live, 2003-05-01: Black Cat)")
    assert not differs("Everlong (Live)", "Everlong (live, 2003-05-01: Black Cat)")
    assert not differs("Dock of the Bay [2020 Remaster]", "(Sittin' On) The Dock of the Bay ()")
