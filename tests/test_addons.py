"""addons: Preferences > Add-ons switches. On by default; a sub-add-on (Search, Synced Playlists) is off
whenever its parent (Downloads) is; jobs that belong to a switched-off add-on are refused with its name."""
import pytest

import addons
import core


def settings(**off) -> dict:
    return {**core.DEFAULTS, **{f"addon_{k}": v for k, v in off.items()}}


def test_every_addon_is_on_by_default():
    assert all(addons.on(name, dict(core.DEFAULTS)) for name in addons.ADDONS)
    assert all(core.DEFAULTS[k] is True for k in addons.KEYS)


def test_a_missing_key_counts_as_on():
    assert addons.on("sound", {})


def test_children_follow_their_parent():
    s = settings(downloads=False)
    assert not addons.on("downloads", s)
    assert not addons.on("search", s) and not addons.on("synced", s)
    assert addons.on("sound", s)


def test_a_child_switches_off_on_its_own():
    s = settings(search=False)
    assert addons.on("downloads", s) and addons.on("synced", s) and not addons.on("search", s)


@pytest.mark.parametrize("job, off, said", [
    ({"kind": "links"}, {"downloads": False}, "Downloads"),
    ({"kind": "album"}, {"search": False}, "Search"),
    ({"kind": "album"}, {"downloads": False}, "Downloads"),   # the parent is what to switch back on
    ({"kind": "playlists"}, {"synced": False}, "Synced Playlists"),
    ({"kind": "service", "synced": True}, {"synced": False}, "Synced Playlists"),
    ({"kind": "sound"}, {"sound": False}, "Sound measuring"),
])
def test_jobs_of_a_switched_off_addon_are_refused(job, off, said):
    with pytest.raises(ValueError, match=said):
        addons.check_job(job, settings(**off))


@pytest.mark.parametrize("job", [{"kind": "service"}, {"kind": "import"}, {"kind": "scan"}, {"kind": "edit"}, {"kind": "covers"}])
def test_other_jobs_still_run(job):
    addons.check_job(job, settings(synced=False, sound=False, search=False))   # a pasted service link isn't synced


def test_core_jobs_run_with_everything_off():
    addons.check_job({"kind": "rematch"}, settings(downloads=False, sound=False))


def test_settings_save_accepts_the_switches():
    from app_backend import appsettings
    assert set(addons.KEYS) <= set(appsettings.SWITCHES)


def test_parse_job_refuses_before_looking_anything_up(monkeypatch):
    from app_backend import downloadrun
    monkeypatch.setattr(addons.core, "load_settings", lambda: settings(search=False))
    monkeypatch.setattr(downloadrun.musicinfo, "release", lambda *_: pytest.fail("looked up MusicBrainz"))
    with pytest.raises(ValueError, match="Search is switched off"):
        downloadrun.parse_job({"kind": "album", "release_id": "x"})
