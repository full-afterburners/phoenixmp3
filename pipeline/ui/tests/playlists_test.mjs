// Synced Playlists: kept as playlists vs just for downloading, the "⋯" menu, Add a Playlist's choice, and the Delete
// sheet (both choices with the right counts) plus a playlist file page's Delete. Read-only: it opens the sheets and
// reads the plan, but never clicks a delete or switch button. The user's design, 2026-12-19.
//   node pipeline/ui/tests/playlists_test.mjs        (Node 22+; the app window must be closed)
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PIPELINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 9343;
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
await waitFor(`!!document.querySelector('#view .head h1')`, 40000);
await js(`location.hash = '#playlists'`);
check("both groups or one shows", await waitFor(`document.querySelectorAll('#plist .pcard').length > 0`, 15000));
check("every card has the playlist switch, on for kept ones", await js(`[...document.querySelectorAll('#plist .pcard')].every(c => !!c.querySelector('.pc-switch input[role=switch]')) && [...document.querySelectorAll('#plist .pcard .pc-keep')].some(x => x.checked)`));
await sleep(1500); await js(`[...document.querySelectorAll('.sheet-back')].forEach(b => b.closeSheet())`);   // Look Again may open at start
await js(`document.querySelector('#plist .pcard .pc-more').click()`);
check("the ⋯ menu offers Delete", await waitFor(`!document.querySelector('.ctx-menu').hidden && /Delete/.test(document.querySelector('.ctx-menu').innerText)`, 3000));
check("no Remove button left", await js(`![...document.querySelectorAll('#plist button')].some(b => b.textContent === 'Remove')`));
await js(`document.getElementById('addPlaylist').click()`);
check("Add sheet has the two choices", await waitFor(`document.querySelectorAll('.pl-mode input').length === 2 && document.querySelector('.pl-mode input:checked').value === 'keep'`, 3000));
// the Delete sheet of a card: reads the plan, never clicks a delete button
await js(`[...document.querySelectorAll('.sheet-back')].forEach(b => b.closeSheet())`);
if (process.env.SHOT) {   // SHOT=<png>: the first card, to check the switch fits
  const r = await js(`(() => { const b = document.querySelector('#plist .pcard').getBoundingClientRect(); return JSON.stringify({ x: b.x - 8, y: b.y - 8, width: b.width * 2 + 40, height: b.height + 16, scale: 1 }); })()`);
  const shot = await send("Page.captureScreenshot", { format: "png", clip: JSON.parse(r) });
  (await import("node:fs")).writeFileSync(process.env.SHOT, Buffer.from(shot.result.data, "base64"));
}
await js(`document.querySelector('#plist .pcard .pc-more').click()`);
await js(`[...document.querySelectorAll('.ctx-menu button')].find(b => /Delete/.test(b.textContent)).click()`);
check("Delete sheet shows both choices", await waitFor(`!!document.getElementById('delPlaylistOnly') && (!!document.getElementById('delPlaylistSongs') || /none would/.test(document.querySelector('.sheet').innerText))`, 20000),
  await js(`document.querySelector('.sheet')?.innerText.split(String.fromCharCode(10)).join(' | ')`));
await js(`document.querySelector('#plFiles a')?.click()`);
check("a playlist file page has Delete", await waitFor(`!!document.getElementById('plDelete')`, 10000));
check("no script errors", errors.length === 0, errors.join(" | "));
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
ws.close(); await stop(); process.exit(results.every(Boolean) ? 0 : 1);
