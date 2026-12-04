"""How a crashed step is named in the window's problem list (DownloadRun._stream)."""
from app_backend import downloadrun


def test_script_run_by_path_is_named_by_its_file():
    assert downloadrun.step_name(["py", r"C:\x\pipeline\core.py", "a"]) == "core.py"


def test_beets_is_named_by_its_command():
    assert downloadrun.step_name(["py", "-m", "beets", "-c", "run-config.yaml", "import", "-A"]) == "beets import"


def test_subsystem_step_is_named_by_its_module():
    # sound_measuring.step and cover_art.coverart are short commands: cmd[5] doesn't exist
    assert downloadrun.step_name(["py", "-m", "sound_measuring.step", "run-config.yaml"]) == "sound_measuring.step"
    assert downloadrun.step_name(["py", "-m", "cover_art.coverart", "cfg", "--all"]) == "cover_art.coverart"
