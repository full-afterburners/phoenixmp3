# sound_measuring.step: the "Sound" step. Runs after fillgenres.py on every download and import, and on its own as
# Preferences > Listen Again (downloadrun's "sound" job):
#
#   python -m sound_measuring.step <run-config.yaml> [--upgrade | --all]      (from pipeline/)
#
# For every song that needs it, one whole-song decode (sound_measuring.stream) feeds all three, each stamped on its
# own so a song gets only what's due: the basic measurements (sound_measuring.basic, fields.BASIC_STAMP), the shape
# (sound_measuring.shape: its barcode strip into barcodes.db, its numbers into the library, fields.SHAPE_STAMP; a
# song whose strip is missing from barcodes.db is due too) and, with listening on (setting sound_listen, the
# default), listening (sound_measuring.listen: the listening fields, distortion and sub-bass, fields.HEARD_STAMP;
# switching listening on doesn't re-measure the rest). Library and barcodes.db only:
# nothing is written into the files. A missing or broken model or table says "couldn't" once a run and
# the basic measurements carry on; with listening off nothing is heard.
# Who gets heard (heard_due): after a download, songs never heard and songs whose file changed (name or
# length; a moved music folder doesn't count). Songs heard by an older listen.VERSION wait for --upgrade (Listen Again), so an app update
# doesn't make the next download re-hear the whole library; --all hears every song again.
# Every song that needs it is measured in the same run, newest first (a whole imported library too:
# about 1.2 s a song on a 4-thread laptop with everything due, ~0.9 s without listening, longer songs longer), so the step's "N of M" lines count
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

from . import basic, fields, listen, shape, stream  # noqa: E402

MAX_WORKERS = 8        # past this, memory (a song's clips each) matters more than speed


def _file_of(stamp) -> list | None:
    """[version, file name, length] of a stamp, or None when it's missing or broken."""
    try:
        version, path, length = json.loads(stamp)
        return [version, Path(path).name, length]
    except (TypeError, ValueError):
        return None


def same_file(have, now: str) -> bool:
    """Whether a song was measured by this version from the file it has now: the same name and length. The
    folder doesn't count, so moving the music folder or opening the library on another PC measures nothing again."""
    old = _file_of(have)
    return old is not None and old == _file_of(now)


def heard_due(have, now: str, mode: str) -> bool:
    """Whether a song is listened to in this run, from its fields.HEARD_STAMP (have) and what it would
    be now. "new" (after a download): never heard, or its file changed; an older version waits for
    "upgrade" (Listen Again); "all" hears everything."""
    if mode == "all":
        return True
    if mode == "upgrade" or same_file(have, now):
        return not same_file(have, now)
    old = _file_of(have)
    return old is None or old[1:] != _file_of(now)[1:]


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


BASIC, SHAPE, HEARD = "basic", "shape", "heard"   # what can be due for a song


def measure(model, path: str, length: float, due) -> tuple[dict, bytes | None]:
    """One decode for whatever is due ({BASIC, SHAPE, HEARD}): (the library fields: fields.BASIC, fields.SHAPE,
    fields.LISTENING with `model`; the barcode strip or None). Raises what the decode or a measurement raised
    (ValueError: too short)."""
    meters = {BASIC: basic.Meter(), SHAPE: shape.Meter()}
    meters = {k: m for k, m in meters.items() if k in due}
    song = stream.read_song(path, length, clips=HEARD in due, meters=meters.values())
    found, strip = meters[BASIC].result() if BASIC in meters else {}, None
    if SHAPE in meters:
        strip, numbers = meters[SHAPE].result()
        found.update(numbers)
    if HEARD in due:
        found.update(model.hear(song.clips))
        found[fields.FLAT] = round(song.flatness, 4)
        found[fields.SUB] = round(song.sub_bass, 5)
    return found, strip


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
    items = list(lib.items())
    with shape.store(Path(config["library"].as_filename()).parent / shape.DB_NAME) as strips:   # next to the library
        shape.keep_only(strips, {i.id for i in items})
        kept = shape.stored(strips)   # {id: the stamp its strip was measured under}
        def due(i):
            out = set()
            if not same_file(i.get(fields.BASIC_STAMP), stamp(i, basic.VERSION)):
                out.add(BASIC)
            now = stamp(i, shape.VERSION)
            if not same_file(i.get(fields.SHAPE_STAMP), now) or kept.get(i.id) != i.get(fields.SHAPE_STAMP):   # a missing or stale strip too
                out.add(SHAPE)
            if model is not None and heard_due(i.get(fields.HEARD_STAMP), stamp(i, listen.VERSION), mode):
                out.add(HEARD)
            return out
        todo = sorted(((i, d) for i in items if (d := due(i))), key=lambda p: -(p[0].added or 0))
        if todo:   # the window's step counter reads this and the "measured N of M" lines (downloadrun._sound_progress)
            print(f"  sound: to measure {len(todo)}", flush=True)
        done = run(model, todo, strips)
    print(f"  sound: measured {done} song{'' if done == 1 else 's'}", flush=True)


STAMPED = ((BASIC, fields.BASIC_STAMP, basic.VERSION), (SHAPE, fields.SHAPE_STAMP, shape.VERSION),
           (HEARD, fields.HEARD_STAMP, listen.VERSION))


def run(model, todo: list, strips) -> int:
    """Measures [(item, due)] on the workers; stores each song's strip (barcodes.db) and then its fields
    (library.db) as it comes in, so a stopped run carries on. Returns how many were measured."""
    def work(pair):
        item, due = pair
        path = item.path.decode() if isinstance(item.path, bytes) else item.path
        try:
            found, strip = measure(model, path, float(item.length or 0), due)
        except Exception as e:   # noqa: BLE001 - one bad file mustn't stop the rest
            return item, {}, None, why(e)
        for what, key, version in STAMPED:
            if what in due:
                found[key] = stamp(item, version)
        return item, found, strip, None

    done = 0
    with ThreadPoolExecutor(workers(os.cpu_count())) as pool:
        for item, found, strip, err in pool.map(work, todo):
            if err:
                print(f"  sound: couldn't measure ({err[:120]}) - {item.artist} - {item.title}", flush=True)
                continue
            if strip is not None:   # first: a library stamp without its strip is measured again, never the reverse
                shape.save(strips, item.id, found[fields.SHAPE_STAMP], strip)
            for k, v in found.items():
                item[k] = v
            item.store()   # library only: nothing is written into the file
            done += 1
            if done % 10 == 0:
                print(f"  sound: measured {done} of {len(todo)}", flush=True)
    return done


if __name__ == "__main__":
    main()
