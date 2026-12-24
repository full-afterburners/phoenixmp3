// Preferences > Add-ons in the real window (read-only: the switches are flipped in the page's copy of the settings
// and save_settings is faked, so settings.json never changes). Checks that a switched-off add-on's sidebar links,
// buttons and Preferences rows hide, its pages say it's off, a switched-off start page falls back to Albums, every
// page still opens without a script error with each add-on off, and the Preferences switches work.
//   node pipeline/ui/tests/addons_test.mjs      (the app window must be closed)
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PIPELINE = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), PORT = 9340;
const proc = spawn(PIPELINE + "python/pythonw.exe", ["app.pyw", "--debug-port", String(PORT)], { cwd: PIPELINE, stdio: "ignore" });
let page;
for (let i = 0; i < 160 && !page; i++) {
  try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.type === "page" && t.url.includes("?desktop")); } catch {}
  if (!page) await sleep(250);
}
if (!page) { console.log("FAIL  app window never showed up on the debug port"); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener("message", m => { const d = JSON.parse(m.data);
  if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async expr => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
await send("Runtime.enable");
for (let t = 0; t < 40000 && !(await js(`!!(window.__phx && __phx.L && document.querySelector('#view .head h1, #view h1'))`).catch(() => false)); t += 250) await sleep(250);

let pass = 0, fail = 0;
const check = (ok, what, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? "  (" + detail + ")" : ""}`); };
const go = async hash => { await js(`location.hash = ${JSON.stringify(hash)}; __phx.route()`); await sleep(350); };
const shown = sel => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
const setOff = names => js(`(() => { __phx.L.settings = { ...__phx.L.settings, ${["downloads", "search", "synced", "sound"].map(n => `addon_${n}: ${!names.includes(n)}`).join(", ")} }; __phx.applyAddons(); })()`);
const settingsWas = await js(`JSON.stringify(__phx.L.settings)`);
const startWas = await js(`__phx.startPage`), lsWas = await js(`localStorage.getItem("phx-start")`);
const ROUTES = ["albums", "recent", "artists", "songs", "genres", "explore", "builder", "get", "activity", "playlists", "prefs", "folder"];

try {
  await setOff([]);
  await go("albums");
  check(await shown('.nav a[href="#get"]') && await shown('.nav a[href="#explore"]') && await shown('.nav a[href="#playlists"]') && await shown("#sideSearch"),
    "everything on: Get Music, Explore, Synced Playlists and the search box show");

  await setOff(["downloads"]);
  check(!(await shown('.nav a[href="#get"]')) && !(await shown('.nav a[href="#playlists"]')) && await shown("#sideSearch") && await shown('.nav a[href="#explore"]'),
    "Downloads off: Get Music and Synced Playlists hide (Synced follows it); Explore and the library search stay");
  await go("get");
  check(await js(`!!document.querySelector("#addonOff") && /Downloads is switched off/.test(document.querySelector("#addonOff").textContent)`), "Downloads off: Get Music says it's switched off");
  await go("mbartist-x");
  check(await js(`/Downloads is switched off/.test(document.querySelector("#addonOff")?.textContent || "")`), "Downloads off: an artist profile names Downloads (the parent), not Search");

  await setOff(["search"]);
  await go("get");
  check(!(await js(`!!document.querySelector("#addonOff")`)) && await js(`/Paste a/.test(document.querySelector("#getQ").placeholder)`) && !(await shown(".mode-switch .seg")),
    "Search off: Get Music still takes links, without search or Browse by Genre");
  await js(`(() => { const i = document.querySelector("#getQ"); i.value = "radiohead"; i.dispatchEvent(new Event("input")); })()`); await sleep(700);
  check(await js(`/Search is switched off/.test(document.querySelector("#view").textContent)`), "Search off: typed words say search is off");
  await js(`__phx.getState.q = ""`);
  await go("artist-0");
  check(!(await shown("#profileBtn")) && !(await js(`[...document.querySelectorAll("#view .btn")].some(b => /Find More by/.test(b.textContent) && b.getClientRects().length)`)),
    "Search off: an artist page has no Artist Profile / Find More");

  await setOff(["sound"]);
  await go("explore");
  check(await js(`/Sound measuring is switched off/.test(document.querySelector("#addonOff")?.textContent || "")`) && !(await shown('.nav a[href="#explore"]')), "Sound off: Explore hides and says so");
  await js(`__phx.setStartPage("explore")`); await js(`history.replaceState(null, "", location.pathname + location.search); __phx.route()`); await sleep(500);
  check(await js(`!document.querySelector("#addonOff") && /Albums/.test(document.querySelector("#view h1")?.textContent || "")`), "Sound off: Explore as the start page opens Albums instead");
  await js(`__phx.setStartPage(${JSON.stringify(startWas)})`);

  for (const off of [["downloads"], ["sound"], ["search", "synced"]]) {
    await setOff(off);
    const before = errors.length;
    for (const r of ROUTES) await go(r);
    check(errors.length === before, `with ${off.join(" + ")} off every page opens without a script error`, errors.slice(before).join(" | ").slice(0, 200));
  }

  // Preferences: the switches (save faked), children greyed while Downloads is off, Downloading section hidden
  await setOff([]);
  await js(`(() => { const api = window.pywebview.api; window.__saved = []; api.__realSave = api.__realSave || api.save_settings;
    api.save_settings = c => { window.__saved.push(c); return Promise.resolve({ settings: { ...__phx.L.settings, ...c } }); }; })()`);
  await go("prefs"); await sleep(1500);
  check(await js(`new Set([...document.querySelectorAll(".pf-jump button")].filter(b => b.getClientRects().length).map(b => b.offsetTop)).size === 1`), "Preferences: the jump links fit on one row");
  check(await js(`["addon_downloads", "addon_search", "addon_synced", "addon_sound"].every(k => document.getElementById(k)?.checked)`), "Preferences: four add-on switches, all on");
  await js(`document.getElementById("addon_downloads").click()`); await sleep(400);
  check(await js(`JSON.stringify(window.__saved) === '[{"addon_downloads":false}]'`), "Preferences: switching Downloads off saves addon_downloads: false", await js(`JSON.stringify(window.__saved)`));
  check(await js(`document.getElementById("addon_search").disabled && document.getElementById("addon_synced").disabled && !document.getElementById("addon_sound").disabled`), "Preferences: Search and Synced Playlists wait for Downloads");
  check(!(await shown("#pf-dl")) && !(await shown('.nav a[href="#get"]')), "Preferences: the Downloading section and Get Music hide at once");
  await js(`document.getElementById("addon_downloads").click()`); await sleep(400);
  check(await shown("#pf-dl") && !(await js(`document.getElementById("addon_search").disabled`)), "Preferences: switching it back on brings them back");
} catch (e) { check(false, "no test error", e.message); }
finally {
  await js(`__phx.L.settings = ${settingsWas}; __phx.applyAddons(); __phx.setStartPage(${JSON.stringify(startWas)});
    ${lsWas === null ? `localStorage.removeItem("phx-start")` : `localStorage.setItem("phx-start", ${JSON.stringify(lsWas)})`};
    if (window.pywebview.api.__realSave) window.pywebview.api.save_settings = window.pywebview.api.__realSave; location.hash = ""`).catch(() => {});
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T"], { stdio: "ignore" }); } catch {}
  for (let i = 0; i < 20 && proc.exitCode === null; i++) await sleep(250);
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
}
console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
