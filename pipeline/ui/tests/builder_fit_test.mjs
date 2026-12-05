// Gate G4 of the Phase 3a plan: New Playlist, Build manually and the Playlist Builder fit the window (no page
// scroll, nothing wider than the window) at 1920x1080, 1440x900, 1366x768 and 1280x720, light and dark, in the
// real app window. Read-only: the playlist you're building (localStorage phx-builder) is put back, the theme is
// only switched on the page (not saved). Screenshots go to the folder given, to look at.
//   node pipeline/ui/tests/builder_fit_test.mjs [screenshot folder]   (Node 22+; the app window must be closed)
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PIPELINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 9338, SHOTS = process.argv[2] || "";
const SIZES = [[1920, 1080], [1440, 900], [1366, 768], [1280, 720]];
const results = [];
const check = (name, ok, extra = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`); };
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const proc = spawn(path.join(PIPELINE, "python", "pythonw.exe"), ["app.pyw", "--debug-port", String(PORT)], { cwd: PIPELINE, stdio: "ignore" });
async function stop() {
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
let id = 0; const pending = new Map(), errors = [];
ws.addEventListener("message", m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") errors.push((d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text || "").split("\n")[0]); });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async expr => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const waitFor = async (expr, ms = 15000) => { for (let t = 0; t < ms; t += 200) { if (await js(expr)) return true; await sleep(200); } return false; };
await send("Runtime.enable");
try {
  check("the library loads", await waitFor(`typeof __phx !== 'undefined' && !!__phx.L`, 40000));
  const keptPL = await js(`localStorage.getItem('phx-builder')`);
  // a start with answers, so every column has something in it
  await js(`location.hash = 'builder-new'`);
  await waitFor(`document.querySelectorAll('#npMoods .np-chip').length > 0`, 60000);
  await js(`[...document.querySelectorAll('#npMoods .np-chip')].sort((a, b) => +b.querySelector('small').textContent - +a.querySelector('small').textContent)[0].click()`);
  await waitFor(`document.querySelectorAll('.np-dec').length === 8`);
  for (let k = 0; k < 8; k++) { await js(`document.querySelectorAll('.np-dec')[${k}].querySelector(${JSON.stringify(k % 3 === 2 ? ".no" : ".yes")}).click()`); await sleep(30); }
  await waitFor(`/picked by/.test(document.querySelector('.np-learn')?.innerText || '')`, 30000);
  const views = [["New Playlist", "builder-new", `document.querySelectorAll('.np-dec').length > 0`],
    ["Build manually", "builder-manual", `document.querySelectorAll('#npLib .np-albrow').length > 0`],
    ["Playlist Builder", "builder", `document.querySelectorAll('#npSugs .np-sug').length > 0`]];
  await js(`__phx.newPlaylistFrom(__phx.NP.kept.concat(__phx.NP.picks), [...__phx.NP.skipped])`);
  for (const [w, hgt] of SIZES) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: hgt, deviceScaleFactor: 1, mobile: false });
    for (const theme of ["dark", "light"]) {
      await js(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      for (const [label, hash, ready] of views) {
        await js(`location.hash = ${JSON.stringify(hash)}`);
        await waitFor(`location.hash === '#${hash}' && (${ready})`, 30000);
        await sleep(500);
        const m = await js(`(() => { const v = document.getElementById('view'); return { scroll: v.scrollHeight - v.clientHeight, wide: document.documentElement.scrollWidth > innerWidth || v.scrollWidth > v.clientWidth + 1,
          map: document.getElementById('npMap')?.getBoundingClientRect().height || 0 }; })()`);
        check(`${label} at ${w}x${hgt} ${theme}: one screen`, m.scroll <= 1 && !m.wide && (hash === "builder-manual" || m.map >= 120), JSON.stringify(m));
        if (SHOTS && theme === "dark" || SHOTS && w === 1440) fs.writeFileSync(path.join(SHOTS, `${hash}-${w}x${hgt}-${theme}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).result.data, "base64"));
      }
    }
  }
  await send("Emulation.clearDeviceMetricsOverride");
  check("no script errors", !errors.length, errors.slice(0, 3).join(" | "));
  await js(`(k => { const s = k ? JSON.parse(k) : null; Object.assign(__phx.PL, { ids: s?.ids || [], name: s?.name || 'New playlist', from: s?.from || '', skips: new Set(s?.skips || []), past: [] }); if (k == null) localStorage.removeItem('phx-builder'); else localStorage.setItem('phx-builder', k); })(${JSON.stringify(keptPL)})`);
  await js(`delete document.documentElement.dataset.theme; __phx.applyTheme(__phx.theme)`);
} finally {
  ws.close(); await stop();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
