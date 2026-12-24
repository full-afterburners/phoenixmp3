// Opens every page of the real app window and fails on any script error: every route in VIEWS, each
// Albums view (wall / grid / boxes), each Explore pane, and the pages that take an argument (an album,
// artist, genre, playlist file, a MusicBrainz artist and album), picked from links the app shows.
// Read-only like desktop_test.mjs: nothing is downloaded, edited or saved; the Albums view and the
// Explore pane you had are put back. Built as the safety net for splitting index.html (2026-12-03).
//   node pipeline/ui/tests/pages_test.mjs        (Node 22+; the app window must be closed)
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PIPELINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 9337;
const SETTLE_MS = 900;   // a page draws some parts after its data arrives
const results = [];
const check = (name, ok, extra = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`); };

const proc = spawn(path.join(PIPELINE, "python", "pythonw.exe"), ["app.pyw", "--debug-port", String(PORT)], { cwd: PIPELINE, stdio: "ignore" });
async function stop() {   // close like a user would, so WebView2 saves its storage
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T"], { stdio: "ignore" }); } catch {}
  for (let i = 0; i < 20 && proc.exitCode === null; i++) await sleep(250);
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
}

let page;
for (let i = 0; i < 160 && !page; i++) {
  try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.type === "page" && t.url.includes("?desktop")); } catch {}
  if (!page) await sleep(250);
}
if (!page) { console.log("FAIL  app window never showed up on the debug port"); await stop(); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener("message", m => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") {
    const x = d.params.exceptionDetails;
    errors.push((x.exception && x.exception.description || x.text || "error").split("\n").slice(0, 2).join(" "));
  }
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async expr => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const waitFor = async (expr, ms = 15000) => { for (let t = 0; t < ms; t += 200) { if (await js(expr)) return true; await sleep(200); } return false; };
await send("Runtime.enable");

check("the library loads", await waitFor(`!!document.querySelector('#view') && !document.querySelector('#view .empty') && document.querySelectorAll('#view .head h1, #view h1').length > 0`, 40000));
// The page's own css/ and js/ files: a stylesheet served wrong is skipped without any script error.
const files = await js(`(() => {
  const links = [...document.querySelectorAll('link[rel=stylesheet][href^="css/"]')].map(l => l.getAttribute('href'));
  const sheets = [...document.styleSheets].filter(s => s.href && /\\/css\\//.test(s.href));
  const empty = sheets.filter(s => { try { return !s.cssRules.length; } catch (e) { return true; } }).map(s => s.href);
  const loaded = performance.getEntriesByType('resource').filter(r => /\\/js\\/[\\w.-]+\\.js$/.test(r.name) && r.responseStatus === 200).map(r => r.name.split('/').pop());
  return { links: links.length, sheets: sheets.length, empty, loaded, handle: typeof window.__phx === 'object' && 'route' in window.__phx };
})()`);
check("every css/ stylesheet loads with its rules", files.links === files.sheets && !files.empty.length, JSON.stringify({ ...files, loaded: files.loaded.length }));
// js/main.js imports every other module: each file in js/ must have been fetched (one that fails stops the whole page),
// except files a module loads on demand with import("./x.js") (js/player.js), which must NOT have been: the app starts without them
const jsDir = path.join(PIPELINE, "ui", "js"), jsFiles = fs.readdirSync(jsDir).filter(f => f.endsWith(".js"));
const lazy = new Set(jsFiles.flatMap(f => [...fs.readFileSync(path.join(jsDir, f), "utf8").matchAll(/\bimport\(\s*"\.\/([\w.-]+\.js)"\s*\)/g)].map(m => m[1])));
const missing = jsFiles.filter(f => !lazy.has(f) && !files.loaded.includes(f)), early = [...lazy].filter(f => files.loaded.includes(f));
check("every js/ module loads", !missing.length, missing.length ? `not loaded: ${missing.join(", ")}` : `${jsFiles.length - lazy.size} files`);
check("files loaded on demand aren't loaded at start", !early.length, early.length ? `loaded at start: ${early.join(", ")}` : [...lazy].join(", "));
check("the tests' handle (window.__phx) reaches the modules", files.handle);

// One page: go there, let it draw, and report any script error it threw.
async function visit(label, hash, ready = `document.querySelector('#view').children.length > 0`) {
  const before = errors.length;
  await js(`location.hash = ${JSON.stringify(hash)}`);
  const drawn = await waitFor(`location.hash === ${JSON.stringify(hash)} && (${ready})`);
  await sleep(SETTLE_MS);
  const errs = errors.slice(before);
  check(`${label} (${hash}) draws without script errors`, drawn && !errs.length, errs.join(" | ").slice(0, 300) || (drawn ? "" : "never drew"));
}
const firstHref = prefix => js(`(document.querySelector('#view a[href^="${prefix}"]') || {}).getAttribute?.('href') || ''`);

for (const name of ["recent", "albums", "artists", "songs", "genres", "get", "activity", "playlists", "prefs", "folder", "builder", "explore"])
  await visit(name, "#" + name);

// pages with an argument, from links on the pages above
await visit("recent", "#recent");   // its tiles link to album pages (the colour wall opens a side panel)
const album = await firstHref("#album-");
if (album) await visit("an album page", album); else check("an album link to open", false);
await visit("artists", "#artists");
const artist = await firstHref("#artist-");
if (artist) {
  await visit("an artist page", artist);
  const mb = await js(`(document.getElementById('profileBtn') || document.querySelector('#view a[href^="#mbartist-"]') || {}).getAttribute?.('href') || ''`);
  if (mb && mb.startsWith("#mbartist-")) await visit("their MusicBrainz profile", mb, `!!document.querySelector('#profile h1') || !!document.querySelector('#view .empty')`);
  else check("a MusicBrainz profile link on the artist page", false, String(mb));
  const mbAlbum = await waitFor(`!!document.querySelector('#view a[href^="#mbalbum-"]')`, 20000) ? await firstHref("#mbalbum-") : "";
  if (mbAlbum) await visit("an album from MusicBrainz", mbAlbum, `!!document.querySelector('#albumPage') || !!document.querySelector('#view .empty')`);
  else check("an album link on the MusicBrainz profile", false);
} else check("an artist link to open", false);
await visit("genres", "#genres", `!!document.querySelector('.ochart .ocard[data-name]')`);
const genreName = await js(`document.querySelector('.ochart .ocard[data-name]').dataset.name`);
if (genreName) await visit("a genre page", "#genre-" + encodeURIComponent(genreName)); else check("a genre in the chart", false);
await visit("synced playlists", "#playlists");
const plist = await waitFor(`!!document.querySelector('#view a[href^="#playlist-"]')`, 8000) ? await firstHref("#playlist-") : "";
if (plist) await visit("a playlist file", plist); else check("a playlist file link (Playlist Files)", false);

// the sidebar's search: your library first; only words nothing in it matches go to Get Music (its search faked here)
const typed = q => js(`(() => { document.querySelector('#sideQ').value = ${JSON.stringify(q)}; document.querySelector('#sideSearch').requestSubmit(); })()`);
const known = await js(`(() => { const s = __phx.L.songs.find(x => /^[a-z ]{6,}$/i.test(x.t)); return s && { t: s.t, a: s.a, id: s.id }; })()`);
if (known) {
  await js(`window.__asked = 0; window.__search = window.pywebview.api.search; window.pywebview.api.search = async () => { window.__asked++; return []; }`);
  await typed(`${known.t} ${known.a}`); await sleep(SETTLE_MS);
  check("the sidebar's search finds a song of yours by title and artist", await js(`!!document.querySelector('#findPage tr[data-song="${known.id}"]')`), `${known.t} / ${known.a}`);
  await typed(known.a); await sleep(SETTLE_MS);
  check("an artist's name finds the artist and their songs", await js(`!!document.querySelector('#findPage') && document.querySelectorAll('#findPage tr[data-song]').length > 0`));
  check("nothing outside is asked while the library has an answer", await js(`window.__asked === 0`));
  await typed("zzqqxx nothing here"); await sleep(SETTLE_MS * 2);
  check("words nothing matches go on to Get Music", await js(`location.hash === '#get' && window.__asked > 0`));
  await js(`window.pywebview.api.search = window.__search; __phx.getState.q = ''`);
}

// Songs: the Sort by list and its direction button order the rows, and a header click shows in them
await visit("songs", "#songs", `!!document.querySelector('#songSort')`);
const sortedBy = (key, dir) => js(`(() => { const pick = document.querySelector('#songSort'); pick.value = ${JSON.stringify(key)}; pick.dispatchEvent(new Event('change'));
  ${dir ? `document.querySelector('#songSortDir').click();` : ""}
  const by = new Map(__phx.L.songs.map(s => [String(s.id), s])), v = [...document.querySelectorAll('#view tr[data-song]')].slice(0, 100).map(r => by.get(r.dataset.song)[${JSON.stringify(key)}] || 0);
  return { word: document.querySelector('#songSortDir').textContent, up: v.every((x, i) => !i || v[i - 1] <= x), down: v.every((x, i) => !i || v[i - 1] >= x) }; })()`);
const longest = await sortedBy("len"), shortest = await sortedBy("len", true), newest = await sortedBy("add");
check("Songs sorts by length, both ways", longest.down && longest.word === "Longest first" && shortest.up && shortest.word === "Shortest first", JSON.stringify([longest, shortest]));
await js(`[...document.querySelectorAll('#view th.sortable')].find(t => /^Title/.test(t.textContent)).click()`);
check("a header click shows in Sort by", await js(`document.querySelector('#songSort').value === 't' && document.querySelector('#songSortDir').textContent === 'A to Z'`));
check("Songs goes back to the newest first", newest.down && newest.word === "Newest first" && (await sortedBy("add")).down, JSON.stringify(newest));

// every Albums view, then the one you had
await visit("albums", "#albums", `!!document.querySelector('#albumView button[aria-pressed="true"]')`);
const myView = await js(`document.querySelector('#albumView button[aria-pressed="true"]').dataset.view`);
for (const v of ["wall", "grid", "boxes"]) {
  const before = errors.length;
  await js(`document.querySelector('#albumView button[data-view="${v}"]').click()`);
  await sleep(SETTLE_MS * 2);
  check(`Albums as ${v} without script errors`, errors.length === before, errors.slice(before).join(" | ").slice(0, 300));
  if (v === "boxes") {
    // a compartment per genre, records only in the boxes on screen, and the down arrow flips the middle one
    const got = await js(`(() => { const bins = document.querySelectorAll('.rb-bin'), full = [...bins].filter(b => b.querySelector('.rb-rec'));
      return { bins: bins.length, full: full.length, recs: document.querySelectorAll('.rb-rec').length }; })()`);
    check("Record Boxes draws its compartments, records only near the middle", got.bins > 0 && got.full > 0 && got.full <= 5 && got.recs <= 5 * 18, JSON.stringify(got));
    // a sheet (z-index 45, like .sheet-back) must cover the boxes' play bar: Record Boxes' own z-indexes went over
    // the Look Again sheet's buttons and left the app unusable (2026-12-20)
    check("a sheet sits above Record Boxes", await js(`(() => { const cover = document.createElement('div');
      cover.style.cssText = 'position:fixed;inset:0;z-index:45'; document.body.append(cover);
      const r = document.querySelector('.rb-info').getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      cover.remove(); return top === cover; })()`));
    // keys are ignored while a sheet is open on purpose, and Look Again opens one at start when songs wait there
    await js(`[...document.querySelectorAll('.sheet-back')].forEach(b => b.closeSheet())`);
    await sleep(100);
    const openSheet = await js(`document.querySelector('.sheet-back h3')?.textContent || (document.querySelector('.sheet-back') ? 'a sheet' : '')`);
    const at = await js(`+document.querySelector('.rb-scrub input').value`);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
    await sleep(100);
    const now = await js(`+document.querySelector('.rb-scrub input').value`);
    const max = await js(`+document.querySelector('.rb-scrub input').max`);
    check("the down arrow flips to the next record", now === at + 1 || (at === max && now === at), `${at} -> ${now} of ${max}${openSheet ? `, open: ${openSheet}` : ""}`);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`);
  }
}
await js(`document.querySelector('#albumView button[data-view="${myView}"]').click()`);
check("your Albums view is put back", await waitFor(`document.querySelector('#albumView button[aria-pressed="true"]').dataset.view === ${JSON.stringify(myView)}`, 3000), myView);

// every Explore pane, then the one you had
await visit("explore", "#explore", `!!document.querySelector('#view [data-pane][aria-pressed="true"]')`);
const myPane = await js(`document.querySelector('#view [data-pane][aria-pressed="true"]').dataset.pane`);
for (const p of ["map", "table", "eras", "stars", "tree", "sound"]) {
  const before = errors.length;
  await js(`document.querySelector('#view [data-pane="${p}"]').click()`);
  await sleep(SETTLE_MS * 2);
  check(`Explore's ${p} pane without script errors`, errors.length === before, errors.slice(before).join(" | ").slice(0, 300));
  if (p === "table") {   // a row's album in the side panel, with its song shapes (barcodes) painted from barcodes.db
    await js(`document.querySelector('#blTbody tr.r .bl-t').click()`);
    check("Explore's album side panel shows the album's shape flag", await waitFor(`!!document.querySelector('#exAlbum .shape-flag:not([hidden]) canvas.shape.on')`, 8000));
    await js(`document.querySelector('#exAlbum .side-top button, #exAlbum button')?.click()`);
  }
}
await js(`document.querySelector('#view [data-pane="${myPane}"]').click()`);
check("your Explore pane is put back", await waitFor(`document.querySelector('#view [data-pane][aria-pressed="true"]').dataset.pane === ${JSON.stringify(myPane)}`, 3000), myPane);

check("no script errors anywhere in the run", errors.length === 0, errors.join(" | ").slice(0, 400));
await stop();
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
