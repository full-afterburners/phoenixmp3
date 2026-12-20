# Checks the page's JavaScript modules (ui/js/; js/main.js imports every other file) for the mistakes a browser
# only reports when the code runs, or never. Exits 1 on any of:
#   - a name used from another file without importing it (a ReferenceError when that code runs)
#   - an import the file doesn't use
#   - a file assigning a name it imports (a TypeError at run time: use the owning file's setter)
#   - a top-level line that runs at load using a module that hasn't run yet. Checked twice: in the app, modules run
#     their imports first, depth first from main.js (an import cycle can make a file run after one that imports it);
#     in the one-file copy (tests/bundle.mjs) the files run in main.js's import order
#   - a top-level name declared in two files (the one-file copy puts every file in one scope)
#   - a js/ file main.js doesn't import (it would never run, and the one-file copy would leave it out), unless a module
#     loads it on demand with import("./x.js") (js/player.js: the app starts without it)
# It reads code, not a parse tree: a local variable that shares a name with another file's top-level name counts as
# local everywhere in that file, and code inside arrow functions counts as running later. Run after changing which
# names files share; tests/test_page_modules.py runs it with the unit tests.
#   python pipeline/ui/tests/modules_check.py
import re
import sys
from pathlib import Path

UI = Path(__file__).resolve().parents[1]
JS = UI / "js"
TOP = re.compile(r"^  (?:export )?(?:async )?function\*? ([\w$]+)")
DECL = re.compile(r"^  (?:export )?(?:let|const|class) ")
IMPORT = re.compile(r'^  import (?:\{([^}]*)\} from |\* as [\w$]+ from )?"\./([\w.-]+\.js)";', re.M)
# an identifier, not a property after "." (but `...name`, a spread, is the name itself)
USE = re.compile(r"(?<![\w$])(?:(?<=\.\.\.)|(?<!\.))[A-Za-z_$][\w$]*")
REGEX_AFTER = set("(,=:[!&|?{};+-*%<>~^") | {""}
KEYWORDS_BEFORE_REGEX = ("return", "typeof", "case", "of", "in", "void", "throw", "yield", "await", "else")


def code_only(src: str) -> str:
    """The code with comments and the text of strings, template literals and regex literals blanked out, but the
    code inside a template's ${…} kept."""
    out, i, n = [], 0, len(src)
    stack = []   # one entry per open ${ … }: its brace depth
    while i < n:
        c = src[i]
        if src.startswith("//", i):
            j = src.find("\n", i)
            i = n if j < 0 else j
            continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c in "\"'":
            j = i + 1
            while j < n and src[j] != c and src[j] != "\n":
                j += 2 if src[j] == "\\" else 1
            out.append('""')
            i = j + 1
            continue
        if c == "`" or (c == "}" and stack and stack[-1] == 0):
            if c == "}":
                stack.pop()
            j = i + 1   # inside the template's text: on to its end or the next ${
            while j < n and src[j] != "`" and not src.startswith("${", j):
                j += 2 if src[j] == "\\" else 1
            if src.startswith("${", j):
                stack.append(0)
                out.append(" ")
                i = j + 2
            else:
                out.append('""')
                i = j + 1
            continue
        if c == "/":
            prev = "".join(out[-40:]).rstrip()
            word = re.search(r"[\w$]+$", prev)
            if prev[-1:] in REGEX_AFTER or (word and word.group(0) in KEYWORDS_BEFORE_REGEX):
                j, in_class = i + 1, False
                while j < n and src[j] != "\n":
                    if src[j] == "\\":
                        j += 2
                        continue
                    if src[j] == "[":
                        in_class = True
                    elif src[j] == "]":
                        in_class = False
                    elif src[j] == "/" and not in_class:
                        break
                    j += 1
                j += 1
                while j < n and src[j].isalpha():
                    j += 1
                out.append("/x/")
                i = j
                continue
        if stack:
            stack[-1] += (c == "{") - (c == "}")
        out.append(c)
        i += 1
    return "".join(out)


def drop_arrow_bodies(code: str) -> str:
    """The code without the bodies of arrow functions (they run when called): `=> { … }` to its closing brace,
    `=> expr` to the , ) ] } or ; that ends it."""
    out, i, n = [], 0, len(code)
    while i < n:
        if not code.startswith("=>", i):
            out.append(code[i])
            i += 1
            continue
        out.append("=> 0")
        j = i + 2
        while j < n and code[j] in " \t\n":
            j += 1
        depth = 0
        if j < n and code[j] == "{":
            while j < n:
                depth += (code[j] in "([{") - (code[j] in ")]}")
                j += 1
                if depth == 0:
                    break
        else:
            while j < n:
                if code[j] in "([{":
                    depth += 1
                elif code[j] in ")]}":
                    if depth == 0:
                        break
                    depth -= 1
                elif code[j] in ",;" and depth == 0:
                    break
                j += 1
        i = j
    return "".join(out)


def names_in(code: str) -> set:
    """Identifiers used: not property names after ".", not object keys (`{ ask: 0 }`)."""
    return set(USE.findall(re.sub(r"([{,]\s*)[A-Za-z_$][\w$]*\s*:(?!:)", r"\1", code)))


def blocks(lines: list[str]):
    """Top-level statements as (first line number, lines): a 2-space-indented line and the deeper or closing lines after it."""
    cur = []
    for no, line in enumerate(lines, 1):
        top = line.startswith("  ") and not line.startswith("   ") and line.strip() and not re.match(r"^  [}\])]", line)
        if top and cur:
            yield cur[0][0], [ln for _, ln in cur]
            cur = []
        cur.append((no, line))
    if cur:
        yield cur[0][0], [ln for _, ln in cur]


def declared(first: str, text: str) -> set:
    """The top-level names a statement declares."""
    if m := TOP.match(first):
        return {m.group(1)}
    if not DECL.match(first):
        return set()
    text = re.sub(r"^\s*(?:export\s+)?(?:let|const|class)\s", "", code_only(text))
    names, depth, cur = set(), 0, ""
    for ch in text:
        depth += (ch in "([{") - (ch in ")]}")
        if ch in ",;" and depth == 0:
            if n := re.match(r"\s*([\w$]+)", cur):
                names.add(n.group(1))
            cur = ""
            if ch == ";":
                break
        else:
            cur += ch
    if n := re.match(r"\s*([\w$]+)", cur):
        names.add(n.group(1))
    return names


def locals_in(code: str) -> set:
    """Names declared anywhere below the top level: const/let/var, parameters, catch."""
    found = set()
    for m in re.finditer(r"(?<=[\s(;{])(?:const|let|var)\s+(?=[\w$])", code):   # each name of `let a = 1, b = 2`
        depth, cur = 0, ""
        for ch in code[m.end():]:
            depth += (ch in "([{") - (ch in ")]}")
            if depth < 0 or (depth == 0 and ch in ",;\n"):
                if k := re.match(r"\s*([\w$]+)", cur):
                    found.add(k.group(1))
                cur = ""
                if ch != ",":
                    break
            elif depth == 0:
                cur += ch
    for m in re.finditer(r"(?:const|let|var)\s+[\[{]([^=]*?)[\]}]\s*=", code):
        found |= set(re.findall(r"[A-Za-z_$][\w$]*", m.group(1)))
    for m in re.finditer(r"function\s*\*?\s*[\w$]*\s*\(([^)]*)\)", code):
        found |= set(re.findall(r"[A-Za-z_$][\w$]*", m.group(1)))
    for m in re.finditer(r"(?:\(([^()]*)\)|([\w$]+))\s*=>", code):
        found |= set(re.findall(r"[A-Za-z_$][\w$]*", m.group(1) if m.group(1) is not None else m.group(2)))
    return found | set(re.findall(r"catch\s*\(\s*([\w$]+)", code))


class Module:
    def __init__(self, name: str, js: Path = JS):
        self.name = name
        self.src = (js / name).read_text(encoding="utf-8")
        lines = self.src.split("\n")
        self.blocks = [(no, blk, declared(blk[0], "\n".join(blk))) for no, blk in blocks(lines)]
        self.top = set().union(*(d for _, _, d in self.blocks)) if self.blocks else set()
        self.lets = set().union(*(d for _, blk, d in self.blocks if re.match(r"^  (?:export )?let ", blk[0])), set())
        self.deps = [m.group(2) for m in IMPORT.finditer(self.src)]   # in order, side-effect imports too
        self.imported = {}
        for m in IMPORT.finditer(self.src):
            for n in (x.strip() for x in (m.group(1) or "").split(",") if x.strip()):
                self.imported[n] = m.group(2)
        body = IMPORT.sub("", self.src)
        self.code = code_only(body)
        self.used = names_in(self.code)
        nested = "\n".join("\n".join(blk) for _, blk, _ in self.blocks if not blk[0].startswith("  import "))
        namespaces = set(re.findall(r"^  import \* as ([\w$]+)", self.src, re.M))
        self.local = (locals_in(code_only(nested)) - self.top) | namespaces

    def load_time_uses(self):
        """(line, names) for each top-level statement that runs at load."""
        for no, blk, decl in self.blocks:
            if TOP.match(blk[0]) or blk[0].startswith("  import "):
                continue
            yield no, names_in(drop_arrow_bodies(code_only("\n".join(blk)))) - decl


def run_order(mods: dict, entry: str = "main.js") -> list[str]:
    done, order = set(), []

    def visit(m):
        if m in done:
            return
        done.add(m)
        for dep in mods[m].deps:
            visit(dep)
        order.append(m)

    visit(entry)
    return order


def lazy_files(mods: dict) -> set:
    """Files a module loads on demand with import("./x.js") (js/player.js): main.js leaves them out on purpose, so
    the app starts without them. They run after every module main.js imports, so their load-time uses are fine."""
    return {f for m in mods.values() for f in re.findall(r'\bimport\(\s*"\./([\w.-]+\.js)"\s*\)', m.src)} & set(mods)


def problems(js: Path = JS) -> list[str]:
    names = sorted(p.name for p in js.glob("*.js"))
    mods = {n: Module(n, js) for n in names}
    owner, out = {}, []
    for m in mods.values():
        for n in m.top:
            owner.setdefault(n, []).append(m.name)
    out += [f"{n} is declared in {' and '.join(f)}" for n, f in owner.items() if len(f) > 1]
    for m in mods.values():
        for n, src in m.imported.items():
            if src not in mods:
                out.append(f"{m.name} imports {n} from {src}, which doesn't exist")
            elif n not in mods[src].top:
                out.append(f"{m.name} imports {n} from {src}, which doesn't declare it")
            elif not re.search(rf"^  export (?:async )?(?:function\*? |class |const |let )(?:.*[\s,])?{re.escape(n)}(?![\w$])",
                               mods[src].src, re.M):
                out.append(f"{m.name} imports {n} from {src}, which doesn't export it")
            if n not in m.used:
                out.append(f"{m.name} imports {n} from {src} but doesn't use it")
        for n in sorted(m.used - m.top - set(m.imported) - m.local):
            if n in owner:
                out.append(f"{m.name} uses {n} from {owner[n][0]} without importing it")
        for n in sorted(set(m.imported) - m.local):
            if re.search(rf"(?<![\w$.])(?<!const )(?<!let )(?<!var ){re.escape(n)}\s*(?:[-+*/%|&]|\?\?|\|\||&&)?=(?![=>])"
                         rf"|(?<![\w$.]){re.escape(n)}\s*(?:\+\+|--)|(?:\+\+|--)\s*{re.escape(n)}(?![\w$])", m.code):
                out.append(f"{m.name} assigns {n}, imported from {m.imported[n]}: use a setter in that file")
    main = mods["main.js"]
    out += [f"main.js doesn't import {n}" for n in names if n != "main.js" and n not in main.deps and n not in lazy_files(mods)]
    for label, order in (("in the app", run_order(mods)),
                         ("in the one-file copy", [d for d in dict.fromkeys(main.deps) if d != "handle.js"] + ["main.js"])):
        at = {n: i for i, n in enumerate(order)}
        for m in mods.values():
            if m.name not in at:
                continue
            for no, used in m.load_time_uses():
                for n in sorted(used):
                    if n in owner and m.name not in owner[n] and owner[n][0] in at and at[owner[n][0]] > at[m.name]:
                        out.append(f"{m.name}:{no} uses {n} at load, but {owner[n][0]} runs later {label}")
    return out


def main() -> int:
    found = problems()
    for p in found:
        print(p)
    print(f"{len(list(JS.glob('*.js')))} modules, {len(found)} problems")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
