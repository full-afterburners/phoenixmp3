// Adding songs to the playlist being built (builder.js plAdd) in the real window: each song once, the toast says
// which were already there, and after a download (a new library) songs the old sound map didn't have are added
// once the new map loads, not refused as "already in the playlist". Read-only: the playlist in progress
// (localStorage phx-builder) is put back.
//   node pipeline/ui/tests/pladd_test.mjs      (the app window must be closed)
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PIPELINE = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), PORT = 9341;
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
const keptPL = await js(`localStorage.getItem("phx-builder")`);
const libWas = "__phx_lib_was";
try {
  await js(`__phx.builderData()`);
  const ids = await js(`__phx.BX.S.slice(0, 4).map(s => s.id)`);
  const [a, b, c, d] = ids;
  await js(`__phx.PL.ids.length = 0; __phx.PL.skips.clear()`);
  const lastToast = () => js(`(document.getElementById("toast")?.textContent || "")`);
  await js(`__phx.plAdd([${a}, ${a}])`); await sleep(300);
  check(await js(`__phx.PL.ids.filter(x => x === ${a}).length === 1`), "a song given twice is added once");
  await js(`__phx.plAdd([${a}])`); await sleep(300);
  check(await js(`__phx.PL.ids.length === 1`) && /Already in the playlist/.test(await lastToast()), "adding it again says it's already there", await lastToast());
  await js(`__phx.plAdd([${a}, ${b}])`); await sleep(300);
  check(await js(`JSON.stringify(__phx.PL.ids) === JSON.stringify([${a}, ${b}])`) && /\(1 song already there\)/.test(await lastToast()), "a mix adds only the new one and says one was already there", await lastToast());
  // a download: a new library, and the map in memory is the old one, which didn't have song c
  await js(`window.${libWas} = __phx.L; __phx.BX.byId.delete(${c}); __phx.setLibrary({ ...__phx.L })`);
  await js(`__phx.plAdd([${c}])`); await sleep(2500);
  check(await js(`__phx.PL.ids.includes(${c})`) && !/Already/.test(await lastToast()), "after a download, a song the old map lacked is added (the new map loads first)", await lastToast());
  await js(`__phx.plAdd([${c}, ${d}])`); await sleep(400);
  check(await js(`__phx.PL.ids.filter(x => x === ${c}).length === 1 && __phx.PL.ids.includes(${d})`), "and the new map doesn't let it in twice");
} catch (e) { check(false, "no test error", e.message); }
finally {
  await js(`if (window.${libWas}) __phx.setLibrary(window.${libWas}); ${keptPL === null ? `localStorage.removeItem("phx-builder")` : `localStorage.setItem("phx-builder", ${JSON.stringify(keptPL)})`}; location.hash = ""`).catch(() => {});
  await sleep(500);
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T"], { stdio: "ignore" }); } catch {}
  for (let i = 0; i < 20 && proc.exitCode === null; i++) await sleep(250);
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
}
console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
