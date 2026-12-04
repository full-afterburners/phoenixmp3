# Load-order check for the page's plain scripts (ui/js/, loaded in index.html's order, sharing one scope).
# Functions may live in any file: they run after every file has loaded. But a top-level line that runs AT
# LOAD (a let/const initialiser, a top-level call) can only use names from earlier files or earlier lines;
# otherwise the page breaks at start-up. This lists every such use it can find. It errs on the cautious side:
# a name used inside an arrow function body or as a property name also shows up, so read each finding;
# "0 findings" means safe. Run after moving code between files:
#   python pipeline/ui/tests/load_order.py
import re
from pathlib import Path

UI = Path(__file__).resolve().parents[1]
ID = re.compile(r"[A-Za-z_$][\w$]*")
FN = re.compile(r"^  (?:async )?function\*? ([\w$]+)")


def strip(s: str) -> str:
    s = re.sub(r"//.*$", "", s, flags=re.M)
    return re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|`(?:\\.|[^`\\])*`', '""', s)


def blocks(lines):
    """Top-level statements: a 2-space-indented line and the deeper or closing lines after it."""
    cur = []
    for no, line in lines:
        top = line.startswith("  ") and not line.startswith("   ") and line.strip() and not re.match(r"^  [}\])]", line)
        if top and cur:
            yield cur
            cur = []
        cur.append((no, line))
    if cur:
        yield cur


def declared(block) -> set:
    m = FN.match(block[0][1])
    if m:
        return {m.group(1)}
    if not re.match(r"^  (?:let|const|class) ", block[0][1]):
        return set()
    text = re.sub(r"^\s*(?:let|const|class)\s", "", strip(" ".join(ln for _, ln in block)))
    names, depth, cur = set(), 0, ""
    for ch in text:
        depth += ch in "([{"
        depth -= ch in ")]}"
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


def main() -> int:
    files = re.findall(r'<script src="(js/[\w.-]+\.js)"></script>', (UI / "index.html").read_text(encoding="utf-8"))
    plan = []
    for rel in files:
        lines = (UI / rel).read_text(encoding="utf-8").split("\n")
        plan.append((rel, [(b, declared(b)) for b in blocks(enumerate(lines, 1))]))
    findings = 0
    for i, (rel, blks) in enumerate(plan):
        later_files = {n for _, bb in plan[i + 1:] for _, d in bb for n in d}
        seen = set()
        for k, (blk, decl) in enumerate(blks):
            if not FN.match(blk[0][1]) and (decl or not blk[0][1].lstrip().startswith(('"use strict"', "//"))):
                used = set(ID.findall(strip(" ".join(ln for _, ln in blk)))) - decl
                later_here = {n for b2, d in blks[k + 1:] if not FN.match(b2[0][1]) for n in d}
                bad = (used & later_files) | ((used & later_here) - seen)
                if bad:
                    findings += 1
                    print(f"{rel}:{blk[0][0]} uses {sorted(bad)} at load: {blk[0][1].strip()[:90]}")
            seen |= decl
    print(f"{len(files)} files, {findings} findings")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
