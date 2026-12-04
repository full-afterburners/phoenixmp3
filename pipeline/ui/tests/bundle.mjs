// The page as one file: index.html with its css/ and js/ files put back inline, for the mockup tests
// (they serve a copy of the page next to JSON snapshots) and the claude.ai mockup, which take one file.
// The app itself loads the separate files.
//   import { bundle } from ".../pipeline/ui/tests/bundle.mjs"; bundle()        -> the HTML text
//   node pipeline/ui/tests/bundle.mjs <out.html>                                 -> writes it
// A page without css/ or js/ links (an older single-file copy) comes back unchanged.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function bundle(index = path.join(UI, "index.html")) {
  const dir = path.dirname(index);
  const read = rel => {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) throw new Error(`bundle: ${rel} is linked from ${index} but missing`);
    return fs.readFileSync(file, "utf8");
  };
  return fs.readFileSync(index, "utf8")
    .replace(/<link rel="stylesheet" href="(css\/[\w.-]+\.css)">/g, (_, rel) =>
      // url() in a css/ file is relative to css/; inline, it's relative to the page again
      `<style>\n${read(rel).replace(/url\("\.\.\//g, 'url("')}</style>`)
    .replace(/<script src="(js\/[\w.-]+\.js)"><\/script>/g, (_, rel) => {
      const code = read(rel);
      if (/<\/script/i.test(code)) throw new Error(`bundle: ${rel} contains "</script", which would end the inline script`);
      return `<script>\n${code}</script>`;
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error("usage: node bundle.mjs <out.html>"); process.exit(2); }
  fs.writeFileSync(out, bundle());
  console.log("wrote", out);
}
