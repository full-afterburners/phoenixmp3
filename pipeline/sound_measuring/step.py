# sound_measuring.step: the "Sound" step. Runs after fillgenres.py on every download and import, and on its own as
# Preferences > Listen Again (downloadrun's "sound" job):
#
#   python -m sound_measuring.step <run-config.yaml> [--upgrade | --all]      (from pipeline/)
#
# For every song that needs it, one whole-song decode (sound_measuring.stream) feeds both: the basic measurements
# (sound_measuring.basic, stamped fields.BASIC_STAMP) and, with listening on (setting sound_listen, the default),
# listening (sound_measuring.listen: the listening fields, distortion and sub-bass, stamped fields.HEARD_STAMP with
# listen.VERSION, separately, so switching listening on doesn't re-measure the rest; a song due only one of the two
# gets only that one). Library only:
# nothing is written into the files. A missing or broken model or table says "couldn't" once a run and
# the basic measurements carry on; with listening off nothing is heard.
# Who gets heard (heard_due): after a download, songs never heard and songs whose file changed (path or
# length). Songs heard by an older listen.VERSION wait for --upgrade (Listen Again), so an app update
# doesn't make the next download re-hear the whole library; --all hears every song again.
# Every song that needs it is measured in the same run, newest first (a whole imported library too:
# about 0.75-1.2 s a song on a 4-thread laptop, longer songs longer), so the step's "N of M" lines count
# it down. A song that can't be decoded prints a "couldn't measure" line and is skipped; the step only
# exits non-zero if it crashes. Stamps are stored song by song, so a stopped run carries on.
# Workers: one per logical CPU (MAX_WORKERS at most), each with numpy's maths library held to one
# thread. numpy's default gives every worker a thread per CPU, so 4 workers ran 16 threads on a
# 2-core/4-thread i7: no faster than one song at a time (0.96 vs 0.91 s a song; 0.58 with one thread
# each), and whole-song listening crashed. Must be set before numpy loads, so it's the first thing here.
import os

os.environ["OPENBLAS_NUM_THREADS"] = "1"

import json  # noqa: E402
import sys  # noqa: E402
from concurrent.futures import ThreadPoolExecutor  # noqa: E402
from pathlib import Path  # noqa: E402

from beets import config  # noqa: E402
from beets.library import Library  # noqa: E402

import core  # noqa: E402

from . import basic, fields, listen, stream  # noqa: E402

MAX_WORKERS = 8        # past this, memory (a song's clips each) matters more than speed


def heard_due(have, now: str, mode: str) -> bool:
    """Whether a song is listened to in this run, from its fields.HEARD_STAMP (have) and what it would
    be now. "new" (after a download): never heard, or its file changed; an older version waits for
    "upgrade" (Listen Again); "all" hears everything."""
    if mode == "all" or have != now and mode == "upgrade":
        return True
    if have == now:
        return False
    try:
        old = json.loads(have)
    except (TypeError, ValueError):
        return True
    return not isinstance(old, list) or old[1:] != json.loads(now)[1:]


def mode_from(args: list) -> str:
    return "all" if "--all" in args else "upgrade" if "--upgrade" in args else "new"


def workers(cpus: int | None) -> int:
    """How many songs to measure at once: one per logical CPU, 1 when unknown, MAX_WORKERS at most."""
    return max(1, min(cpus or 1, MAX_WORKERS))


def stamp(item, version: int) -> str:
    return json.dumps([version, str(Path(item.path.decode() if isinstance(item.path, bytes) else item.path)), round(item.length or 0)])


def load_model():
    """The listening model, or None (said once) when it's missing or broken: the rest still gets measured."""
    try:
        return listen.Model()
    except Exception as e:   # noqa: BLE001 - a bad model file mustn't stop the other measurements
        print(f"  sound: couldn't load the listening model ({str(e)[:120]}); vocals and instruments not measured this time",
              flush=True)
        return None


def why(err: Exception) -> str:
    return str(err) or type(err).__name__


def measure(model, path: str, length: float, basic_due: bool, heard_due_: bool) -> dict:
    """The fields due for one song from one decode: fields.BASIC (basic_due) and fields.LISTENING (heard_due_,
    with `model`). Raises what the decode or a measurement raised (ValueError: too short for the basic numbers)."""
    meter = basic.Meter() if basic_due else None
    song = stream.read_song(path, length, clips=heard_due_, meter=meter)
    found = meter.result() if meter else {}
    if heard_due_:
        found.update(model.hear(song.clips))
        found[fields.FLAT] = round(song.flatness, 4)
        found[fields.SUB] = round(song.sub_bass, 5)
    return found


def main():
    args = sys.argv[1:]
    mode = mode_from(args)
    config.read()
    cfg = [a for a in args if not a.startswith("--")]
    if cfg:
        config.set_file(cfg[0])
    lib = Library(config["library"].as_filename(), config["directory"].as_filename())
    listening = core.load_settings()["sound_listen"]
    model = load_model() if listening else None
    if not listening and mode != "new":
        print("  sound: couldn't listen again: listening is off in Preferences", flush=True)
    def needs_basic(i):
        return i.get(fields.BASIC_STAMP) != stamp(i, basic.VERSION)
    def needs_heard(i):
        return model is not None and heard_due(i.get(fields.HEARD_STAMP), stamp(i, listen.VERSION), mode)
    todo = sorted((i for i in lib.items() if needs_basic(i) or needs_heard(i)), key=lambda i: -(i.added or 0))
    if todo:   # the window's step counter reads this and the "measured N of M" lines (downloadrun._sound_progress)
        print(f"  sound: to measure {len(todo)}", flush=True)

    def work(item):
        path = item.path.decode() if isinstance(item.path, bytes) else item.path
        length = float(item.length or 0)
        basic_due, heard = needs_basic(item), needs_heard(item)
        try:
            found = measure(model, path, length, basic_due, heard)
        except Exception as e:   # noqa: BLE001 - one bad file mustn't stop the rest
            return item, {}, [why(e)]
        if basic_due:
            found[fields.BASIC_STAMP] = stamp(item, basic.VERSION)
        if heard:
            found[fields.HEARD_STAMP] = stamp(item, listen.VERSION)
        return item, found, []

    done = 0
    with ThreadPoolExecutor(workers(os.cpu_count())) as pool:
        for item, found, errors in pool.map(work, todo):
            for err in errors:
                print(f"  sound: couldn't measure ({err[:120]}) - {item.artist} - {item.title}", flush=True)
            if not found:
                continue
            for k, v in found.items():
                item[k] = v
            item.store()   # library only: nothing is written into the file
            done += 1
            if done % 10 == 0:
                print(f"  sound: measured {done} of {len(todo)}", flush=True)
    print(f"  sound: measured {done} song{'' if done == 1 else 's'}", flush=True)


if __name__ == "__main__":
    main()
