# appsettings.py's window preferences kept in app-prefs.json: the Wall Show time (minutes on the Albums
# colour wall before the show starts; 0 = never). Uses a temp file, never the live app-prefs.json.
import json

import pytest

from app_backend import appsettings


@pytest.fixture
def prefs(tmp_path, monkeypatch):
    path = tmp_path / "app-prefs.json"
    monkeypatch.setattr(appsettings, "APP_PREFS", path)
    monkeypatch.setattr(appsettings, "get", lambda: {})   # get() also reads the live settings.json
    return path


def test_wall_show_defaults_to_three_minutes():
    assert appsettings._wall_show(None) == 3
    assert appsettings._wall_show(7) == 3        # not one of the choices
    assert appsettings._wall_show("5") == 3      # text, not a number
    assert appsettings._wall_show(True) == 3     # a bool is an int in Python, but not a time


def test_wall_show_keeps_a_saved_choice():
    for minutes in (1, 3, 5, 0):
        assert appsettings._wall_show(minutes) == minutes


def test_set_wall_show_saves_alongside_other_prefs(prefs):
    prefs.write_text(json.dumps({"theme": "light"}), encoding="utf-8")
    appsettings.set_wall_show(0)
    assert json.loads(prefs.read_text(encoding="utf-8")) == {"theme": "light", "wall_show": 0}


@pytest.mark.parametrize("bad", [2, -1, "3", None, True, 3.0])
def test_set_wall_show_refuses_other_values(prefs, bad):
    with pytest.raises(ValueError):
        appsettings.set_wall_show(bad)
    assert not prefs.exists()


# covers across the Wall Show: 0 = like the colour wall in the app (the default), or bigger covers
def test_wall_across_defaults_to_like_the_wall():
    for bad in (None, 6, "9", True, False):
        assert appsettings._wall_across(bad) == 0
    for n in (0, 5, 7, 9, 12):
        assert appsettings._wall_across(n) == n


def test_set_wall_across_saves(prefs):
    appsettings.set_wall_across(12)
    assert json.loads(prefs.read_text(encoding="utf-8")) == {"wall_across": 12}


@pytest.mark.parametrize("bad", [6, -1, "7", None, True, False, 7.0])
def test_set_wall_across_refuses_other_values(prefs, bad):
    with pytest.raises(ValueError):
        appsettings.set_wall_across(bad)
    assert not prefs.exists()


# Wall Show speed in px a second (Slow / Medium / Fast)
def test_wall_speed_defaults_to_medium():
    for bad in (None, 0, 30, "24", True):
        assert appsettings._wall_speed(bad) == 24
    for n in (12, 24, 48):
        assert appsettings._wall_speed(n) == n


def test_set_wall_speed_saves(prefs):
    appsettings.set_wall_speed(48)
    assert json.loads(prefs.read_text(encoding="utf-8")) == {"wall_speed": 48}


@pytest.mark.parametrize("bad", [0, 30, "12", None, True, 24.0])
def test_set_wall_speed_refuses_other_values(prefs, bad):
    with pytest.raises(ValueError):
        appsettings.set_wall_speed(bad)
    assert not prefs.exists()
