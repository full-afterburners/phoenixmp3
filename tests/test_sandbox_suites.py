# The sandbox suites in dev/ as pytest tests, marked "integration": slow (minutes), they use the network
# (MusicBrainz, AcoustID, YouTube) and real files, and never touch the live library (each builds its own
# sandbox; see CLAUDE.md "Testing"). Skipped by default; run them with  .\tests\run.ps1 -Integration
#
# Each suite gives a verdict: PASS/FAIL lines (any FAIL fails the test) and its exit code. dev/ is
# gitignored: on a fresh clone these are skipped.
import os
import subprocess

import pytest

from conftest import PIPELINE

ROOT = PIPELINE.parent
DEV = ROOT / "dev"
RAW = DEV / "tagging-refactor" / "raw"   # the tagging test downloads (in the Recycle Bin since 2026-12-01)
PY = PIPELINE / "python" / "python.exe"
TIMEOUT = 45 * 60

pytestmark = pytest.mark.integration


def _env() -> dict:
    """core.child_env(), for the live pipeline folder (the suites make their own sandboxes from it)."""
    return {**os.environ, "PATH": f"{PIPELINE / 'bin'};{os.environ['PATH']}", "PYTHONPATH": str(PIPELINE / "libs"),
            "PYTHONNOUSERSITE": "1", "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8", "BEETSDIR": str(PIPELINE),
            "FPCALC": str(PIPELINE / "bin" / "fpcalc.exe")}


def _run(script: str, *args: str, cwd: str = "pipeline", needs_pass: bool = True) -> None:
    path = DEV / script
    if not path.exists():
        pytest.skip(f"dev/{script} isn't here (dev/ isn't in the repo)")
    where = PIPELINE if cwd == "pipeline" else path.parent
    out = subprocess.run([str(PY), str(path), *args], cwd=where, env=_env(), capture_output=True, text=True,
                         encoding="utf-8", errors="replace", timeout=TIMEOUT, check=False)
    text = out.stdout + out.stderr
    fails = [ln for ln in text.splitlines() if ln.lstrip().startswith("FAIL")]
    assert not fails, "\n".join(fails) + "\n\n" + text[-4000:]
    assert out.returncode == 0, f"exit {out.returncode}\n" + text[-4000:]
    if needs_pass:
        assert any(ln.lstrip().startswith("PASS") for ln in text.splitlines()), "no PASS lines\n" + text[-4000:]


def test_edit_metadata():
    if not RAW.exists():
        pytest.skip("needs dev/tagging-refactor/raw/ (restore it from the Recycle Bin)")
    _run("tag-editor/edit_test.py")


def _needs_raw() -> None:
    if not RAW.exists():
        pytest.skip("needs dev/tagging-refactor/raw/ (restore it from the Recycle Bin)")


def test_keep_imported_tags():
    _needs_raw()
    _run("keep-tags/keep_test.py")


def test_files_without_tags():
    _needs_raw()
    _run("keep-tags/notags_test.py")


def test_music_folders():
    # builds its folders from keep_test's import-src: test_keep_imported_tags runs first (file order)
    if not (DEV / "keep-tags" / "import-src").exists():
        pytest.skip("needs dev/keep-tags/import-src (made by keep_test.py)")
    _run("music-folder/folder_test.py")


def test_cd_folder_is_an_album():
    _run("music-folder/cd_test.py")


def test_spotify_apple_service_job():
    _run("service-links/service_test.py")   # service_job.py prints PASS/FAIL (service_test repeats them)


def test_synced_spotify_playlist_updates():
    _run("service-links/service_test.py", "synced_job.py")


def test_look_again_job():
    _run("service-links/service_test.py", "lookagain_job.py")   # prints PASS/FAIL (service_test repeats them)


def test_listening_model_matches_yamnet():
    weights = PIPELINE / "models" / "yamnet.npz"
    if not weights.exists() or not (DEV / "sound-ai" / "dl" / "yamnet_class_map.csv").exists():
        pytest.skip("needs pipeline/models/yamnet.npz and dev/sound-ai/dl/")
    _run("sound-ai/check.py", str(weights), cwd="script")


def test_sound_features_step():
    _run("sound-ai/step_test.py")


def test_download_retry_rows():
    # FAIL lines and the exit code (1 after any FAIL or a crash) both decide
    _run("pipeline-tests/retry_test.py")


def test_full_size_covers():
    # a sandbox library of 7 live songs (only read); Cover Art Archive + YouTube thumbnails
    _run("cover-art/art_test.py")


def test_playlist_switch_and_delete():
    # a real Update and real deletes, in its own window sandbox (dev/playlist-modes/run.py builds and removes it)
    _run("playlist-modes/run.py", cwd="script")
