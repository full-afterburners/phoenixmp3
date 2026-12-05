// The page as one file: index.html with its css/ and js/ files put back inline, for the mockup tests
// (they serve a copy of the page next to JSON snapshots) and the claude.ai mockup, which take one file.
// The app itself loads the separate files.
//   import { bundle } from ".../pipeline/ui/tests/bundle.mjs"; bundle()        -> the HTML text
//   node pipeline/ui/tests/bundle.mjs <out.html>                                 -> writes it
// The page's scripts are modules (js/main.js imports every other file, in order). A module page can't be inlined
// as is (an inline module can't import its neighbours), so the files are joined, in main.js's import order, into
// one plain script with their import lines and "export " words taken out: the names are unique across files, so
// that's one shared scope again, as the page was before the modules. js/handle.js (the tests' window.__phx) is
// replaced by a handle that looks names up in that scope.
// A page with plain <script src="js/…"> tags, or none (an older single-file copy), is handled as before.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMPORT = /^[ \t]*import\s+(?:[^;'"]*?\s+from\s+)?["'][^"']+["'];[ \t]*\r?\n/gm;
const EXPORT = /^([ \t]*)export (?=(?:async\s+)?function|const |let |class )/gm;
const HANDLE = `  window.__phx = new Proxy({}, { get: (_, k) => { try { return (0, eval)(k); } catch (e) { return undefined; } },
    has: (_, k) => { try { (0, eval)(k); return true; } catch (e) { return false; } } });\n`;

export function moduleOrder(dir) {
  const main = fs.readFileSync(path.join(dir, "js", "main.js"), "utf8");
  const files = [...main.matchAll(/^[ \t]*import\s+["']\.\/([\w.-]+\.js)["'];/gm)].map(m => m[1]);
  return [...files.filter(f => f !== "handle.js"), "main.js"];
}

export function bundle(index = path.join(UI, "index.html")) {
  const dir = path.dirname(index);
  const read = rel => {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) throw new Error(`bundle: ${rel} is linked from ${index} but missing`);
    return fs.readFileSync(file, "utf8");
  };
  const inline = (rel, code) => {
    if (/<\/script/i.test(code)) throw new Error(`bundle: ${rel} contains "</script", which would end the inline script`);
    return code;
  };
  return fs.readFileSync(index, "utf8")
    .replace(/<link rel="stylesheet" href="(css\/[\w.-]+\.css)">/g, (_, rel) =>
      // url() in a css/ file is relative to css/; inline, it's relative to the page again
      `<style>\n${read(rel).replace(/url\("\.\.\//g, 'url("')}</style>`)
    .replace(/<script type="module" src="js\/main\.js"><\/script>/, () => {
      const code = moduleOrder(dir).map(f => inline(`js/${f}`, read(`js/${f}`).replace(IMPORT, "").replace(EXPORT, "$1"))).join("\n");
      if (new RegExp(IMPORT.source, "m").test(code) || /^\s*export\s/m.test(code)) throw new Error("bundle: an import or export line wasn't taken out");
      return `<script>\n"use strict";\n${code}\n${HANDLE}</script>`;
    })
    .replace(/<script src="(js\/[\w.-]+\.js)"><\/script>/g, (_, rel) => `<script>\n${inline(rel, read(rel))}</script>`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error("usage: node bundle.mjs <out.html>"); process.exit(2); }
  fs.writeFileSync(out, bundle());
  console.log("wrote", out);
}
