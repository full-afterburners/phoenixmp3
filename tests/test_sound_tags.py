"""sound_measuring.tags.clean: which tags may describe a song (they also name the areas on Explore's map)."""
import pytest

from sound_measuring import tags


@pytest.mark.parametrize("tag", ["funk_add_to_lidarr_batch_8", "ph_4_stars", "2012", "best of 2008", "2010s", "Seen Live", "", "G-Eazy"])
def test_tags_that_say_nothing_about_the_sound_are_dropped(tag):
    assert tags.clean(tag, "G‐Eazy feat. Halsey") is None


@pytest.mark.parametrize("tag, kept", [("Hip Hop", "hip hop"), ("70s rock", "70s rock"), ("r&b", "r&b"), ("lo-fi", "lo-fi")])
def test_real_tags_stay(tag, kept):
    assert tags.clean(tag, "G‐Eazy") == kept
