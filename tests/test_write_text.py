"""core.write_text: a text file saved whole (the helper every small state file and playlist uses)."""
import core


def test_saves_the_text_and_leaves_no_temp_file(tmp_path):
    f = tmp_path / "new folder" / "list.m3u8"
    core.write_text(f, "é\n")
    core.write_text(f, "second\n")
    assert f.read_text(encoding="utf-8") == "second\n"
    assert [p.name for p in f.parent.iterdir()] == ["list.m3u8"]
