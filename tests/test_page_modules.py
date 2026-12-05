# The page's JavaScript modules (pipeline/ui/js/) pass ui/tests/modules_check.py, and that check catches each kind
# of mistake it's there for, shown on small made-up modules (a browser only reports these when the code runs).
import importlib.util
import sys
from pathlib import Path

import pytest

CHECK = Path(__file__).resolve().parent.parent / "pipeline" / "ui" / "tests" / "modules_check.py"


@pytest.fixture(scope="module")
def mc():
    spec = importlib.util.spec_from_file_location("modules_check", CHECK)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["modules_check"] = mod
    spec.loader.exec_module(mod)
    return mod


def write(folder: Path, files: dict) -> Path:
    for name, body in files.items():
        (folder / name).write_text(body, encoding="utf-8")
    return folder


CORE = ('// core\n  export const h = (tag) => tag;\n  export let L = null;\n'
        '  export const setLibrary = d => { L = d; };\n  export const prefGet = (k, d) => d;\n')
MAIN = '// main\n  import "./core.js";\n  import "./page.js";\n'


def test_the_real_page_has_no_problems(mc):
    assert mc.problems() == []


def test_a_clean_made_up_page_passes(mc, tmp_path):
    write(tmp_path, {"core.js": CORE, "main.js": MAIN,
                     "page.js": '// page\n  import { h, setLibrary } from "./core.js";\n'
                                '  export function viewPage() { setLibrary(1); return h("div"); }\n'})
    assert mc.problems(tmp_path) == []


def test_a_name_used_without_its_import(mc, tmp_path):
    write(tmp_path, {"core.js": CORE, "main.js": MAIN,
                     "page.js": '// page\n  export function viewPage() { return h(`${prefGet("x", 1)}`); }\n'})
    found = mc.problems(tmp_path)
    assert "page.js uses h from core.js without importing it" in found
    assert "page.js uses prefGet from core.js without importing it" in found   # inside a template's ${…}


def test_a_spread_name_is_a_use_not_a_property(mc, tmp_path):
    # `...items()` starts with dots like a property access (`x.items`), but it's the name itself
    write(tmp_path, {"core.js": CORE, "main.js": MAIN,
                     "page.js": '// page\n  export const f = () => [...h("a"), ...L, x.prefGet];\n'})
    found = mc.problems(tmp_path)
    assert "page.js uses h from core.js without importing it" in found
    assert "page.js uses L from core.js without importing it" in found
    assert "page.js uses prefGet from core.js without importing it" not in found


def test_an_unused_import_and_one_not_exported(mc, tmp_path):
    write(tmp_path, {"core.js": CORE + "  const hidden = 1;\n", "main.js": MAIN,
                     "page.js": '// page\n  import { h, hidden } from "./core.js";\n  export const x = 1;\n'})
    found = mc.problems(tmp_path)
    assert "page.js imports h from core.js but doesn't use it" in found
    assert "page.js imports hidden from core.js, which doesn't export it" in found


def test_assigning_an_imported_variable(mc, tmp_path):
    write(tmp_path, {"core.js": CORE, "main.js": MAIN,
                     "page.js": '// page\n  import { L } from "./core.js";\n  export function load(d) { L = d; }\n'})
    assert "page.js assigns L, imported from core.js: use a setter in that file" in mc.problems(tmp_path)


def test_a_local_with_the_same_name_is_not_an_import(mc, tmp_path):
    write(tmp_path, {"core.js": CORE, "main.js": MAIN,
                     "page.js": '// page\n  export function f() { let a = 0, h = 2; h = 3; return a + h; }\n'})
    assert mc.problems(tmp_path) == []


def test_load_time_use_of_a_module_that_runs_later(mc, tmp_path):
    # core imports page (a cycle): page runs first in the app, and reads core's prefGet at load
    write(tmp_path, {"core.js": '// core\n  import { viewPage } from "./page.js";\n'
                                '  export const prefGet = (k, d) => d;\n  export const go = () => viewPage();\n',
                     "main.js": MAIN,
                     "page.js": '// page\n  import { prefGet } from "./core.js";\n  const mode = prefGet("m", "a");\n'
                                '  export const viewPage = () => mode;\n'})
    found = mc.problems(tmp_path)
    assert any(p.startswith("page.js:3 uses prefGet at load, but core.js runs later in the app") for p in found), found
    # an arrow function's body runs later, so it isn't a load-time use
    assert not any("viewPage at load" in p for p in found)


def test_one_file_copy_order_and_missing_and_clashing_files(mc, tmp_path):
    write(tmp_path, {"core.js": CORE, "main.js": '// main\n  import "./page.js";\n  import "./core.js";\n',
                     "page.js": '// page\n  import { prefGet } from "./core.js";\n  const mode = prefGet("m", "a");\n'
                                '  export const x = mode;\n',
                     "extra.js": "// extra\n  const x = 2;\n"})
    found = mc.problems(tmp_path)
    assert "page.js:3 uses prefGet at load, but core.js runs later in the one-file copy" in found
    assert "main.js doesn't import extra.js" in found
    assert any(p.startswith("x is declared in ") for p in found), found
