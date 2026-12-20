// Starts the real app window (app.pyw) with WebView2's DevTools port open and checks that the
// page gets its data from Python: library, covers, genre tree, Last.fm albums on demand, and
// that preferences (theme) survive a restart. The window shows on screen while it runs.
//   node pipeline/ui/tests/desktop_test.mjs        (Node 22+, for the built-in WebSocket)
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PIPELINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 9334;
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`); };

function launch() {
  return spawn(path.join(PIPELINE, "python", "pythonw.exe"), ["app.pyw", "--debug-port", String(PORT)], { cwd: PIPELINE, stdio: "ignore" });
}
async function stop(proc) {   // ask the window to close like a user would (so WebView2 saves its storage), then make sure
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T"], { stdio: "ignore" }); } catch {}
  for (let i = 0; i < 20 && proc.exitCode === null; i++) await sleep(250);
  try { execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
  for (let i = 0; i < 40; i++) {   // wait until WebView2 has let go of the debug port, or the next start can't open it
    try { await fetch(`http://127.0.0.1:${PORT}/json`); } catch { return; }
    await sleep(250);
  }
}

async function connect() {
  let page;
  for (let i = 0; i < 160 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.type === "page" && t.url.includes("?desktop")); } catch {}
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("app window never showed up on the debug port");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener("message", m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const js = async expr => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text + " " + (r.result.exceptionDetails.exception?.description || ""));
    return r.result.result.value;
  };
  const waitFor = async (expr, ms = 10000) => {   // tolerates errors while the page is still loading
    for (let t = 0; t < ms; t += 150) { try { if (await js(expr)) return true; } catch {} await sleep(150); }
    return false;
  };
  return { ws, js, waitFor };
}

let app = launch();
let userTheme = null;   // the theme you picked, restored when the test ends
try {
  let { ws, js, waitFor } = await connect();
  check("page runs in app mode with the Python bridge", await waitFor(`!!(window.pywebview && window.pywebview.api && window.pywebview.api.load)`));
  // your own theme choice (kept by Python in app-prefs.json, and by the page) is put back at the end
  await waitFor(`!!window.pywebview.api.get_settings`);
  userTheme = (await js(`window.pywebview.api.get_settings().then(r => r.theme)`)) || (await js(`localStorage.getItem('phx-theme')`)) || "dark";
  await js(`window.pywebview.api.set_theme('dark').then(() => { localStorage.removeItem('phx-theme'); location.reload(); })`);
  await sleep(500);
  check("dark theme shows", await waitFor(`document.readyState === 'complete' && document.documentElement.dataset.theme === 'dark'`));
  check("library loads from Python", await waitFor(`!document.querySelector('#view .empty') && document.querySelectorAll('#view .tile, #view .art').length > 0`, 60000),
    await js(`document.querySelector('#view')?.innerText.slice(0, 80)`));

  check("the bundled Inter font loads (no Google Fonts in the app)", await waitFor(`document.fonts.ready.then(() =>
    [...document.fonts].some(f => f.family.includes('InterApp') && f.status === 'loaded') && !document.querySelector('link[href*="fonts.googleapis"]'))`, 10000));
  await js(`location.hash = 'albums'`);
  check("Albums shows the library's albums (colour wall)", await waitFor(`document.querySelectorAll('#view .al-wtile').length > 50`, 20000), (await js(`document.querySelectorAll('#view .al-wtile').length`)) + " covers");
  // covers come by address from the local server (/art/...), loaded as they show, never inside the data
  check("album covers come through", await waitFor(`[...document.querySelectorAll('#view img')].filter(i => i.src.includes('/art/') && i.complete && i.naturalWidth > 0).length > 50`, 20000));
  check("no cover comes as a data URI", await js(`![...document.querySelectorAll('#view img')].some(i => i.src.startsWith('data:image/jpeg'))`));
  // the wall is kept built: leaving it and coming back puts the same wall back, scrolled where it was
  await waitFor(`!!document.getElementById('alWall')`, 20000);
  await js(`window.__wall = document.getElementById('alWall'); document.querySelector('#view').scrollTop = 600`);
  await js(`location.hash = 'album-0'`);
  await waitFor(`!!document.querySelector('.album-hero')`, 10000);
  await js(`history.back()`);
  check("coming back to Albums keeps the wall and where you'd scrolled", await waitFor(`document.getElementById('alWall') === window.__wall && document.querySelector('#view').scrollTop === 600`, 5000),
    await js(`(document.getElementById('alWall') === window.__wall ? 'same wall' : 'rebuilt') + ', scrollTop ' + document.querySelector('#view').scrollTop`));
  await js(`delete window.__wall`);
  await js(`location.hash = 'album-0'`);
  check("an album page's cover settles sharp (full-size cover) or stays as the file's", await waitFor(`(() => { const i = document.querySelector('.album-hero img');
    return !!i && i.complete && !i.classList.contains('soft'); })()`, 10000), await js(`document.querySelector('.album-hero img')?.src || 'no cover'`));
  await js(`location.hash = 'albums'`);

  await js(`location.hash = 'genres'`);
  check("genre tree loads from Python", await waitFor(`!!document.querySelector('.ochart .ocard[data-name]')`, 20000));
  const g = await js(`(() => { const b = [...document.querySelectorAll('.gpanel .gitem')].find(b => !b.disabled); if (!b) return null; b.click(); return b.firstChild.textContent; })()`);
  check(`clicking ${g} in the panel selects it`, !!g && await waitFor(`(document.querySelector('.gpanel h3')?.textContent || '').toLowerCase() === ${JSON.stringify((g || "").toLowerCase())}`));
  check("no stray 'null' text in the panel", await js(`!/\\bnull\\b/.test(document.querySelector('.gpanel').innerText)`));
  check("no Mockup tag in the app", await js(`!document.querySelector('.mock-tag')`));
  check("Music Folder is in the sidebar, wired to Python", await js(`!!document.getElementById('openFolder') && typeof window.pywebview.api.open_music_folder === 'function'`));
  check("its albums from your library show",await js(`document.querySelectorAll('.gpanel .tile').length > 0`));
  check("an on-list genre lists the albums filed there first", await js(`document.querySelector('.gpanel .ptitle')?.firstChild.textContent === 'Filed here'`),
    await js(`[...document.querySelectorAll('.gpanel .ptitle')].map(t => t.firstChild.textContent).join(' / ')`));
  check("popular albums arrive (ListenBrainz, or Last.fm with a Pro key)", await waitFor(`document.querySelectorAll('.gpanel .pop').length > 0`, 45000),
    (await js(`[...document.querySelectorAll('.gpanel .pop')].map(p => p.getAttribute('aria-label')).slice(0, 3).join(' / ') || document.querySelector('.gpanel').innerText.slice(-160)`)));
  await js(`document.querySelector('.gpanel .pop img')?.scrollIntoView({ block: 'center' })`);   // covers load lazily, when seen
  check("their covers are real images", await waitFor(`[...document.querySelectorAll('.gpanel .pop img')].some(i => i.complete && i.naturalWidth > 0)`, 20000));
  check("the section is called Popular in This Genre", await js(`[...document.querySelectorAll('.gpanel .ptitle')].some(t => t.textContent.startsWith('Popular in This Genre'))`));

  // Get Music > Browse by Genre: a genre the library doesn't have asks for popular albums on click
  await js(`location.hash = 'get'`);
  await waitFor(`!!document.querySelector('.mode-switch')`);
  await js(`[...document.querySelectorAll('.mode-switch button')].find(b => b.textContent === 'Browse by Genre').click()`);
  check("Browse by Genre shows the tree", await waitFor(`!!document.querySelector('.ochart .ocard[data-name]')`));
  await js(`document.querySelector('.ochart .ocard[data-name]').click()`);
  check("clicking a genre fetches its popular albums", await waitFor(`document.querySelectorAll('.gpanel .pop').length > 0`, 45000),
    await js(`document.querySelector('.gpanel h3')?.textContent`));

  // ---- live search (real MusicBrainz/Last.fm lookups, read-only), artist profile, album page
  await js(`[...document.querySelectorAll('.mode-switch button')].find(b => b.textContent === 'Search').click()`);
  await waitFor(`!!document.getElementById('getQ')`);
  const switchTop = () => js(`Math.round(document.querySelector('.mode-switch').getBoundingClientRect().top)`);
  const searchTop = await switchTop();
  await js(`[...document.querySelectorAll('.mode-switch button')].find(b => b.textContent === 'Browse by Genre').click()`);
  await sleep(300);
  const browseTop = await switchTop();
  check("the Search / Browse by Genre switch stays in the same place", Math.abs(searchTop - browseTop) <= 1, `search ${searchTop}px, browse ${browseTop}px`);
  await js(`[...document.querySelectorAll('.mode-switch button')].find(b => b.textContent === 'Search').click()`);
  await waitFor(`!!document.getElementById('getQ')`);
  check("no example searches under the search box", await js(`!document.querySelector('.tries')`));
  await js(`(() => { const i = document.getElementById('getQ'); i.value = 'mazzy star'; i.dispatchEvent(new Event('input')); })()`);
  check("search starts on All, with artists, albums and songs", await waitFor(`document.querySelector('.seg[aria-label="Result type"] [aria-pressed="true"]')?.textContent === 'All'
    && document.querySelectorAll('#liveResults .all-sec').length === 3 && document.querySelectorAll('#liveResults .all-sec .res.live').length >= 6`, 60000),
    await js(`document.getElementById('liveResults')?.innerText.slice(0, 200)`));
  await js(`[...document.querySelectorAll('#liveResults .all-head button')].find(b => b.textContent === 'See All Albums').click()`);
  check("See All Albums switches to the Albums tab", await waitFor(`document.querySelector('.seg[aria-label="Result type"] [aria-pressed="true"]')?.textContent === 'Albums'
    && document.querySelectorAll('#liveResults .res.live').length > 4`, 30000));
  const type = async (text, tab) => js(`(() => {
    [...document.querySelectorAll('.seg button')].find(b => b.textContent === ${JSON.stringify(tab)})?.click();
    const i = document.getElementById('getQ'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`);
  await type("mazzy star", "Artists");
  check("artist search shows MusicBrainz results", await waitFor(`[...document.querySelectorAll('#liveResults .res-main b')].some(b => b.textContent === 'Mazzy Star')`, 30000),
    await js(`document.getElementById('liveResults')?.innerText.slice(0, 120)`));
  await js(`[...document.querySelectorAll('#liveResults .res-main')].find(b => b.textContent === 'Mazzy Star').click()`);
  check("clicking an artist opens their profile", await waitFor(`document.querySelector('#profile h1')?.textContent === 'Mazzy Star'`, 60000),
    await js(`document.getElementById('view').innerText.slice(0, 160)`));
  check("the profile lists their albums", await js(`[...document.querySelectorAll('#profile .section-title')].some(h => h.textContent.startsWith('Albums')) && document.querySelectorAll('#profile .tile').length >= 3`));
  check("the profile has top songs, a bio from Wikipedia and a listener count", await js(`document.querySelectorAll('#profile .top-song').length >= 5
    && [...document.querySelectorAll('#profile .bio button')].some(b => b.textContent === 'From Wikipedia')
    && /listeners on (ListenBrainz|Last\\.fm)/.test(document.querySelector('#profile .facts')?.textContent || '')`),
    await js(`(document.querySelector('#profile .top-song b')?.textContent || 'no top songs') + ' | ' + (document.querySelector('#profile .facts')?.textContent || '')`));
  await js(`document.querySelector('#profile .tile').click()`);
  check("an album on the profile opens its page with the track list", await waitFor(`document.querySelectorAll('#albumPage tbody tr').length >= 3`, 60000),
    await js(`document.getElementById('view').innerText.slice(0, 160)`));
  const ticked = () => js(`[...document.querySelectorAll('#albumPage tbody input.chk')].filter(c => !c.disabled).map(c => c.checked)`);
  const allBox = `document.getElementById('albumAll')`;
  if (await js(`!${allBox}.disabled`)) {
    if (await js(`${allBox}.checked`)) await js(`${allBox}.click()`);
    check("the header box unticks every song", (await ticked()).every(c => !c) && await js(`/Nothing selected/.test(document.querySelector('#albumPage .sticky-foot b').textContent)`));
    await js(`${allBox}.click()`);
    check("the header box ticks every song you don't have", (await ticked()).every(Boolean) && await js(`${allBox}.checked && !${allBox}.indeterminate`));
    await js(`document.querySelector('#albumPage tbody input.chk:not(:disabled)').click()`);
    check("unticking one song half-ticks the header box", await js(`${allBox}.indeterminate`) || (await ticked()).length === 1);
  } else console.log("SKIP  every song on that album is already in the library");
  await js(`document.getElementById('albumArtist').click()`);
  check("the album's artist name leads back to the profile", await waitFor(`document.querySelector('#profile h1')?.textContent === 'Mazzy Star'`, 10000));
  await js(`location.hash = 'get'`);
  await waitFor(`!!document.getElementById('getQ')`);
  await type("fade into you", "Songs");
  // (the Songs tab first shows the previous search's songs until this one answers: wait for this one's)
  check("song search shows results with clickable artists", await waitFor(`/fade into you/i.test(document.querySelector('#liveResults .res.live b')?.textContent || '')
    && document.querySelectorAll('#liveResults .res.live small a[href^="#mbartist-"]').length > 0`, 30000));
  check("the most played version comes first, with its plays (YouTube Music order)",
    await js(`/Mazzy Star/.test(document.querySelector('#liveResults .res.live small')?.textContent || '') && /plays|listeners/.test(document.querySelector('#liveResults .res.live small')?.textContent || '')`),
    await js(`document.querySelector('#liveResults .res.live small')?.textContent || 'no results'`));
  await js(`document.querySelector('#liveResults .res-main').click()`);
  check("a song opens its album with that song picked", await waitFor(`!!document.querySelector('#albumPage tr.focus')`, 60000),
    await js(`document.getElementById('view').innerText.slice(0, 160)`));
  // Download sends the picked song to Python. Faked here: a real download would change your library
  // (downloadrun.py is tested end to end in a sandbox copy of the app instead).
  // tick exactly one song that isn't in the library (the picked one may already be)
  const pickIndex = await js(`(() => { const boxes = [...document.querySelectorAll('#albumPage tbody input.chk')];
    boxes.forEach(c => { if (c.checked) c.click(); });
    const i = boxes.findIndex(c => !c.disabled); if (i >= 0) boxes[i].click(); return i; })()`);
  await js(`window.pywebview.api.start_download = job => { window.__job = job; return Promise.resolve({ running: false, seq: 0 }); }`);
  await js(`document.getElementById('albumDownload').click()`);
  check("Download asks Python for just the ticked song", pickIndex >= 0 && await waitFor(`!!window.__job`, 3000) &&
    await js(`window.__job.kind === 'album' && window.__job.picks.length === 1 && window.__job.picks[0] === ${pickIndex} && /^[0-9a-f-]{36}$/.test(window.__job.release_id)`),
    await js(`JSON.stringify(window.__job || null)`));
  // A second download while one runs joins the queue (faked status: one running, one waiting)
  await js(`history.back()`);
  await waitFor(`!!document.getElementById('albumDownload')`, 30000);
  await js(`(() => { const boxes = [...document.querySelectorAll('#albumPage tbody input.chk')];
    boxes.forEach(c => { if (c.checked) c.click(); }); boxes.find(c => !c.disabled)?.click(); })()`);
  await js(`(() => {
    const st = { running: true, seq: 5, label: 'Running Album · Someone', kind: 'album', release_id: null, result: null, summary: '',
      problems: [], now: 'Downloading', progress: 0.3, steps: [{ key: 'download', name: 'Download', state: 'active', done: 0, total: 2 }],
      songs: [], log: [], queue: [{ qid: 7, label: 'Queued Album · Someone', kind: 'album' }],
      finished: [{ seq: 4, label: 'Earlier Album · Someone', result: 'done', summary: '2 new songs' }] };
    const api = window.pywebview.api;
    window.__real = { start: api.start_download, status: api.download_status, unqueue: api.unqueue_download, stop: api.stop_download };
    window.__fakeSt = st;
    api.start_download = () => Promise.resolve({ ...st, queued: true });
    api.download_status = () => Promise.resolve(window.__fakeSt);
    api.unqueue_download = qid => { window.__unqueued = qid; window.__fakeSt = { ...st, queue: [] }; return Promise.resolve(true); };
    api.stop_download = everything => { window.__stopAll = everything; return Promise.resolve(true); };
  })()`);
  await js(`document.getElementById('albumDownload').click()`);
  check("a download while one runs says it was queued and stays on the page",
    await waitFor(`/Added to the queue/.test(document.getElementById('toast').textContent)`, 3000) &&
    await js(`!!document.getElementById('albumDownload')`), await js(`document.getElementById('toast').textContent`));
  await js(`location.hash = 'activity'`);
  check("Activity lists the queue and earlier downloads", await waitFor(`/Queued Album/.test(document.getElementById('runQueue')?.innerText || '')
    && /Earlier Album/.test(document.getElementById('runEarlier')?.innerText || '')`, 5000), await js(`document.getElementById('view').innerText.slice(0, 300)`));
  await js(`document.getElementById('stopAll').click()`);
  check("Stop All asks Python to stop the queue too", await waitFor(`window.__stopAll === true`, 3000));
  await js(`[...document.querySelectorAll('#runQueue button')].find(b => b.textContent === 'Remove').click()`);
  check("Remove takes a download out of the queue", await waitFor(`window.__unqueued === 7 && !document.getElementById('runQueue')`, 5000));
  await js(`(() => { const api = window.pywebview.api, r = window.__real;
    window.__fakeSt = { ...window.__fakeSt, running: false, result: 'done', summary: 'test' };   // lets the page's poll end
    setTimeout(() => { api.start_download = r.start; api.download_status = r.status; api.unqueue_download = r.unqueue; api.stop_download = r.stop; }, 2000);
  })()`);
  await new Promise(r => setTimeout(r, 2500));
  await js(`location.hash = 'artists'`);
  await waitFor(`document.querySelectorAll('#view .avatar').length > 0`);
  await js(`document.querySelector('#view .avatar').click()`);
  check("a library artist page links to their profile", await waitFor(`!!document.getElementById('profileBtn') || !!document.querySelector('#view .head .btn')`, 5000),
    await js(`document.getElementById('profileBtn') ? 'has profile' : 'no MusicBrainz id for this artist'`));
  // An album you have every track of shows no "Get the Rest" (needs one tagged by MusicBrainz in the library)
  const whole = await js(`window.pywebview.api.load('data').then(d => d.albums.findIndex(a => a.total && a.songs.length >= a.total))`);
  if (whole >= 0) {
    await js(`location.hash = 'album-${whole}'`);
    await waitFor(`!!document.querySelector('.album-hero')`, 5000);
    await new Promise(r => setTimeout(r, 1500));
    check("an album you have all of shows no Get the Rest", await js(`!document.getElementById('getRest') || document.getElementById('getRest').hidden`),
      await js(`document.querySelector('.album-hero h1')?.textContent`));
    // With Preferences > Playing set to your usual player, Play hands song ids to Python (faked: a real one would start
    // your music player); the built-in player has its own test (dev/player/player_test.mjs)
    await js(`window.__realPlay = window.pywebview.api.play; window.pywebview.api.play = ids => { window.__played = ids; return Promise.resolve(ids.length); }`);
    await js(`import("/js/play.js").then(m => m.setPlayIn("usual"))`);
    await js(`document.getElementById('playAlbum').click()`);
    check("Play on an album sends every song, in track order", await waitFor(`Array.isArray(window.__played) && window.__played.length === document.querySelectorAll('.tbl tbody tr').length`, 3000),
      await js(`JSON.stringify(window.__played)`));
    await js(`window.__played = null; document.querySelector('.tbl tbody tr td:nth-child(2)').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    check("double-clicking a song plays just that song", await waitFor(`Array.isArray(window.__played) && window.__played.length === 1`, 3000));
    await js(`import("/js/play.js").then(m => m.setPlayIn("app"))`);
    check("each song has a play button", await js(`document.querySelectorAll('.tbl tbody .playbtn').length === document.querySelectorAll('.tbl tbody tr').length`));
    await js(`window.pywebview.api.play = window.__realPlay`);

    // ---- Edit Metadata. song_details is the real (read-only) call; saving is faked: start_download records
    // the job, and a faked status then reports it finished, so the page's Undo offer can be checked too.
    const nRows = await js(`document.querySelectorAll('.tbl tbody tr').length`);
    check("each song has an edit button and a tick", await js(`document.querySelectorAll('.tbl tbody .editbtn').length === ${nRows} && document.querySelectorAll('.tbl tbody .selbox').length === ${nRows}`));
    await js(`(() => { const api = window.pywebview.api; window.__realEd = { start: api.start_download, status: api.download_status }; window.__edJobs = [];
      api.start_download = job => { window.__edJobs.push(job); return Promise.resolve({ running: true, seq: 900 + window.__edJobs.length, kind: job.kind, label: job.kind === 'edit' && job.request.action === 'undo' ? 'Undo · x' : 'Edit · test', steps: [{ key: 'tag', name: 'Save', state: 'active', done: 0, total: 0 }], songs: [], log: [], problems: [], queue: [], finished: [] }); };
      api.download_status = () => Promise.resolve({ running: false, seq: 900 + window.__edJobs.length, kind: window.__edJobs.at(-1)?.kind || 'edit', result: 'done', summary: 'test edit done',
        label: window.__edJobs.at(-1)?.request?.action === 'undo' ? 'Undo · x' : 'Edit · test', steps: [{ key: 'tag', name: 'Save', state: 'done', done: 1, total: 1 }], songs: [], log: [], problems: [], queue: [], finished: [] }); })()`);
    await js(`document.getElementById('editAlbum').click()`);
    check("Edit on an album opens the sheet with every track", await waitFor(`document.querySelectorAll('.sheet .ed-tracks tbody tr').length === ${nRows}`, 10000),
      await js(`document.querySelector('.sheet')?.innerText.slice(0, 60)`));
    check("the album's shared artist is filled in", await js(`document.getElementById('ed-artist').value.length > 0 && !document.getElementById('ed-title')`));
    await js(`(() => { const y = document.getElementById('ed-year'); y.value = '1987'; y.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('edSave').click(); })()`);
    check("Save sends the year for every song of the album, and only the year", await waitFor(`window.__edJobs.length === 1`, 3000) &&
      await js(`(() => { const j = window.__edJobs[0]; const e = Object.values(j.request.edits); return j.kind === 'edit' && j.request.action === 'fields' && e.length === ${nRows} && e.every(x => x.year === 1987 && Object.keys(x).length === 1); })()`),
      await js(`JSON.stringify(window.__edJobs[0]).slice(0, 120)`));
    check("when the edit finishes the toast offers Undo", await waitFor(`document.getElementById('toastAct')?.textContent === 'Undo'`, 8000), await js(`document.getElementById('toast').textContent`));
    await js(`document.getElementById('toastAct').click()`);
    check("Undo asks Python to put the last edit back", await waitFor(`window.__edJobs.length === 2 && window.__edJobs[1].request.action === 'undo'`, 3000));
    await waitFor(`!!document.querySelector('.album-hero') && document.querySelectorAll('.tbl tbody .editbtn').length > 0`, 15000);
    await new Promise(r => setTimeout(r, 1500));   // the library reload after the faked edit redraws the page
    // Change Cover: the Cover Art Archive preview is real (read-only); applying another album's cover is faked
    await js(`document.getElementById('editAlbum').click()`);
    await waitFor(`!!document.getElementById('edCover')`, 10000);
    await js(`document.getElementById('edCover').click()`);
    check("Change Cover opens on MusicBrainz's cover for the album", await waitFor(`!!document.querySelector('.cv-preview img[src^="data:image/jpeg"]') || /has no cover|Couldn't get it/.test(document.querySelector('.cv-preview')?.innerText || '')`, 30000),
      await js(`document.querySelector('.cv-preview')?.innerText || 'a preview'`));
    await js(`document.getElementById('cvTab-album').click()`);
    await waitFor(`document.querySelectorAll('.cv-tile').length > 1`, 5000);
    await js(`document.querySelectorAll('.cv-tile')[1].click()`);
    check("picking another album shows its cover and enables Use This Cover", await waitFor(`!!document.querySelector('.cv-preview img') && !document.getElementById('cvApply').disabled`, 3000));
    const nj = await js(`window.__edJobs.length`);
    await js(`document.getElementById('cvApply').click()`);
    check("Use This Cover sends a cover edit for every song of the album", await waitFor(`window.__edJobs.length === ${nj + 1}`, 3000) &&
      await js(`(() => { const r = window.__edJobs.at(-1).request; return r.action === 'cover' && r.source.kind === 'song' && Number.isInteger(r.source.id) && r.ids.length === ${nRows}; })()`),
      await js(`JSON.stringify(window.__edJobs.at(-1))`));
    await js(`document.querySelectorAll('.sheet-back').forEach(b => b.remove())`);   // the edit sheet underneath
    await new Promise(r => setTimeout(r, 2500));
    const nt = await js(`window.__edJobs.length`);
    const t0 = await js(`document.querySelector('.tbl tbody tr td:nth-child(3)').firstChild.textContent`);
    await js(`document.querySelector('.tbl tbody .editbtn').click()`);
    check("a song's edit button opens it alone, with its title", await waitFor(`document.getElementById('ed-title')?.value === ${JSON.stringify(t0)}`, 10000), t0);
    await js(`(() => { const t = document.getElementById('ed-title'); t.value = t.value + ' (test)'; t.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('edSave').click(); })()`);
    check("Save sends just that song's new title", await waitFor(`window.__edJobs.length === ${nt + 1}`, 3000) &&
      await js(`(() => { const e = window.__edJobs.at(-1).request.edits; const ids = Object.keys(e); return ids.length === 1 && Object.keys(e[ids[0]]).join() === 'title' && e[ids[0]].title === ${JSON.stringify(t0 + " (test)")}; })()`));
    await waitFor(`!document.querySelector('.sheet')`, 3000);
    await new Promise(r => setTimeout(r, 1500));
    // Wrong song? / Wrong album?: the MusicBrainz search and album list are real (read-only); the fix is faked
    await waitFor(`document.querySelectorAll('.tbl tbody .editbtn').length > 0`, 10000);
    await js(`document.querySelector('.tbl tbody .editbtn').click()`);
    await waitFor(`!!document.getElementById('edWrong')`, 10000);
    await js(`document.getElementById('edWrong').click()`);
    check("Wrong song? searches MusicBrainz for the song", await waitFor(`document.querySelectorAll('#fxList .fx-row').length > 0`, 45000),
      await js(`document.getElementById('fxList')?.innerText.slice(0, 80)`));
    await js(`document.querySelector('#fxList .fx-row').click()`);
    check("picking a recording lists the albums it's on", await waitFor(`document.querySelectorAll('input[name="fxAlbum"]').length > 1`, 30000),
      (await js(`document.querySelectorAll('input[name="fxAlbum"]').length`)) + " choices");
    const nf = await js(`window.__edJobs.length`);
    await js(`document.getElementById('fxGo').click()`);
    check("Match It sends the picked recording for that one song (album: the usual rules)", await waitFor(`window.__edJobs.length === ${nf + 1}`, 3000) &&
      await js(`(() => { const j = window.__edJobs.at(-1); return j.kind === 'fix' && j.request.ids.length === 1 && /^[0-9a-f-]{36}$/.test(j.request.recording) && j.request.group === null; })()`),
      await js(`JSON.stringify(window.__edJobs.at(-1))`));
    check("both sheets close", await waitFor(`!document.querySelector('.sheet-back')`, 3000));
    await new Promise(r => setTimeout(r, 2000));
    await waitFor(`!!document.getElementById('editAlbum')`, 10000);
    await js(`document.getElementById('editAlbum').click()`);
    await waitFor(`!!document.getElementById('edWrong')`, 10000);
    await js(`document.getElementById('edWrong').click()`);
    check("Wrong album? searches MusicBrainz for the album", await waitFor(`document.querySelectorAll('#fxList .fx-row').length > 0`, 45000));
    await js(`document.querySelector('#fxList .fx-row').click()`);
    await waitFor(`!!document.getElementById('fxGo')`, 3000);
    await js(`document.getElementById('fxGo').click()`);
    check("Match Them sends the picked album for every song", await waitFor(`window.__edJobs.length === ${nf + 2}`, 3000) &&
      await js(`(() => { const j = window.__edJobs.at(-1); return j.kind === 'fix' && j.request.ids.length === ${nRows} && j.request.recording === null && /^[0-9a-f-]{36}$/.test(j.request.group); })()`),
      await js(`JSON.stringify(window.__edJobs.at(-1)).slice(0, 120)`));
    check("no sheet is left open", await waitFor(`!document.querySelector('.sheet-back')`, 3000), await js(`[...document.querySelectorAll('.sheet h3')].map(x => x.textContent).join(' | ')`));
    await new Promise(r => setTimeout(r, 2000));
    // Re-file Genre: the preview is real (fillgenres --preview --ids changes nothing); starting it is faked
    await waitFor(`!!document.getElementById('refileAlbum')`, 10000);
    await js(`document.getElementById('refileAlbum').click()`);
    check("Re-file Genre shows what would change before it runs", await waitFor(`/change|Nothing changes|No change|Last\\.fm tags yet/.test(document.getElementById('rfResult')?.innerText || '') && !/Working out/.test(document.getElementById('rfResult').innerText)`, 60000),
      await js(`document.getElementById('rfResult')?.innerText`));
    const nr = await js(`window.__edJobs.length`);
    await js(`document.getElementById('rfGo').click()`);
    check("Re-file sends the album's songs as a regenre job", await waitFor(`window.__edJobs.length === ${nr + 1}`, 3000) &&
      await js(`(() => { const j = window.__edJobs.at(-1); return j.kind === 'regenre' && j.request.ids.length === ${nRows} && j.request.unlock === false && !!j.request.name; })()`),
      await js(`JSON.stringify(window.__edJobs.at(-1)).slice(0, 120)`));
    await new Promise(r => setTimeout(r, 2000));
    // ticks: two songs from different albums on the Songs page -> one sheet, mixed album
    await js(`location.hash = 'songs'`);
    await waitFor(`document.querySelectorAll('#view .tbl tbody .selbox').length > 1`, 10000);
    const two = await js(`(() => { const rows = [...document.querySelectorAll('#view .tbl tbody tr')]; const a = rows[0]; const al = r => r.querySelector('td:nth-child(5)')?.textContent;
      const b = rows.find(r => al(r) !== al(a)); if (!b) return false; a.querySelector('.selbox').click(); b.querySelector('.selbox').click(); return true; })()`);
    if (two) {
      check("ticking two songs shows the selection bar", await waitFor(`/2 songs selected/.test(document.getElementById('selbar')?.innerText || '')`, 3000));
      await js(`document.getElementById('selEdit').click()`);
      check("editing them together shows their different albums as Mixed", await waitFor(`document.getElementById('ed-album')?.placeholder === 'Mixed' && document.getElementById('ed-album').value === ''`, 10000));
      await js(`document.getElementById('edCancel').click()`);
    }
    // a song with fields set by hand: its lock unlocks that field when saved (an "auto" job)
    const locked = await js(`window.pywebview.api.load('data').then(d => { const s = d.songs.find(s => s.lk && s.lk.length); return s ? { alb: s.alb, t: s.t, lk: s.lk } : null; })`);
    if (locked) {
      await js(`location.hash = 'album-${locked.alb}'`);
      await waitFor(`!!document.querySelector('.tbl tbody .lockbadge')`, 10000);
      check("a song set by hand has a lock on its row", await js(`!!document.querySelector('.tbl tbody .lockbadge')`));
      await js(`document.querySelector('.tbl tbody .lockbadge').click()`);
      await waitFor(`!!document.querySelector('.sheet .ed-lock')`, 10000);
      const n0 = await js(`window.__edJobs.length`);
      await js(`document.querySelector('.sheet .ed-lock').click(); document.getElementById('edSave').click()`);
      check("clicking a lock and saving sends that field back to automatic", await waitFor(`window.__edJobs.length === ${n0 + 1} && window.__edJobs.at(-1).kind === 'auto'`, 3000),
        await js(`JSON.stringify(window.__edJobs.at(-1))`));
    } else console.log("SKIP  no song with fields set by hand in this library");
    await new Promise(r => setTimeout(r, 1500));
    await js(`window.pywebview.api.start_download = window.__realEd.start; window.pywebview.api.download_status = window.__realEd.status`);
  } else console.log("SKIP  no fully owned MusicBrainz-tagged album in this library");

  // ---- saving genre changes. The count is the real one (fillgenres --preview changes nothing), but
  // save_genres and refile_status are swapped for fakes in the page: a real save would change your
  // genre settings and re-file your music files. genrerules.py's own save/re-file is tested on a scratch copy.
  await js(`location.hash = 'genres'`);
  await waitFor(`(document.querySelector('.gpanel h3')?.textContent || '') === ${JSON.stringify(g)}`);
  const bar = () => js(`document.querySelector('.editbar b')?.textContent || ''`);
  check("starts with no unsaved changes (saved rules loaded)", (await bar()) === "", await bar());
  await js(`document.getElementById('fileHere').click()`);
  check(`switching ${g} off shows 1 unsaved change`, await waitFor(`document.querySelector('.editbar b')?.textContent === '1 unsaved change'`, 3000), await bar());
  await js(`[...document.querySelectorAll('.editbar button')].find(b => b.textContent === 'Save…').click()`);
  check("Save… asks Python for exact numbers", await waitFor(`!!document.querySelector('.sheet') && !/Counting/.test(document.querySelector('.sheet').innerText)`, 30000),
    await js(`[...document.querySelectorAll('.sheet .choice small')].pop()?.textContent`));
  check("the count mentions songs without saved tags", await js(`/no saved Last\\.fm tags|would move|move no songs/.test(document.querySelector('.sheet').innerText)`));
  await js(`(() => {
    const api = window.pywebview.api; let n = 0; window.__saved = null;
    api.save_genres = (rules, refile) => { window.__saved = { rules, refile }; return Promise.resolve({ ...rules }); };
    api.refile_status = () => Promise.resolve(++n < 4 ? { running: true, done: n * 100, kept: 0, errors: [], code: null }
      : { running: false, done: 396, kept: 2, errors: [], code: 0 });
  })()`);
  await js(`document.querySelectorAll('.sheet input[name=applyTo]')[1].click(); [...document.querySelectorAll('.sheet button')].find(b => b.textContent === 'Save').click()`);
  check("Save sends the new rules with the genre switched off", await waitFor(`!!window.__saved && !window.__saved.rules.list.includes(${JSON.stringify(g.toLowerCase())}) && window.__saved.refile === true`, 3000),
    await js(`JSON.stringify(window.__saved)`));
  check("the sheet closes and the save bar goes away", await waitFor(`!document.querySelector('.sheet') && !document.querySelector('.editbar')`, 3000));
  check("re-file progress shows in the status capsule", await waitFor(`document.getElementById('lcdTitle').textContent === 'Re-filing genres'`, 3000));
  check("when it's done the library reloads and says so", await waitFor(`/Genres re-filed/.test(document.getElementById('toast').textContent) && document.getElementById('lcdTitle').textContent === 'Ready'`, 15000),
    await js(`document.getElementById('toast').textContent`));
  check("after the reload the chart shows the settings actually saved", await waitFor(`document.querySelector('.ochart .ocard[data-name="${g.toLowerCase()}"]')?.classList.contains('on')`, 15000));

  // ---- Preferences and Synced Playlists (read-only here: saving or editing them would change your files;
  // they're tested in a sandbox copy of the app)
  await js(`location.hash = 'prefs'`);
  const real = await js(`window.pywebview.api.get_settings()`);
  check("Preferences show the real settings", await waitFor(`!!document.getElementById('manageFolder')`, 10000) &&
    await js(`[...document.querySelectorAll('[aria-label=format] button')].find(b => b.getAttribute('aria-pressed') === 'true')?.textContent.toLowerCase() === ${JSON.stringify(real.settings.format)}`),
    real.folder);
  check("bad settings are refused", (await js(`window.pywebview.api.save_settings({format: 'wav'}).then(() => 'saved', e => e.message)`)).includes("can't set"));
  // Start page (Appearance): shows the saved one (Albums unless picked), and a page without a hash opens it
  check("Start page shows the saved choice", await js(`document.getElementById('startPage')?.value === ${JSON.stringify(real.start)}`),
    await js(`document.getElementById('startPage')?.value`) + " / saved " + real.start);
  check("an unknown start page is refused", (await js(`window.pywebview.api.set_start_page('../x').then(() => 'saved', e => e.message)`)).includes("unknown page"));
  await js(`location.hash = ''`);
  check("with no page picked the window shows the start page", await waitFor(`document.querySelector('.nav a[aria-current=page]')?.getAttribute('href') === ${JSON.stringify("#" + real.start)}`, 10000) &&
    await js(`document.getElementById('brand').getAttribute('href') === ${JSON.stringify("#" + real.start)}`),
    await js(`document.querySelector('.nav a[aria-current=page]')?.getAttribute('href')`));
  await js(`location.hash = 'prefs'`);
  await waitFor(`!!document.getElementById('matchCheck')`, 10000);
  // Songs without a match: the count is the library's, the button is never greyed out, and with nothing
  // unmatched it asks before checking every song (starting is faked: a real check would re-tag files)
  const mc = await js(`window.pywebview.api.match_counts()`);
  check("Songs without a match shows the real count", await waitFor(`!document.getElementById('matchCheck').disabled`, 10000) &&
    await js(`document.getElementById('matchCount').textContent === ${JSON.stringify(mc.unmatched ? `${mc.unmatched} song${mc.unmatched === 1 ? "" : "s"} unmatched` : "Every song has a match")}`),
    await js(`document.getElementById('matchCount').textContent + ' · ' + document.getElementById('matchCheck').textContent`));
  await js(`window.__jobs = []; window.pywebview.api.start_download = job => { window.__jobs.push(job); return Promise.reject(new Error('faked by the test')); }`);
  await js(`document.getElementById('matchAll').click()`);
  check("Check All asks first, with how long it takes", await waitFor(`/Check all|Every song has a match/.test(document.querySelector('.sheet')?.innerText || '') && /minute|hour/.test(document.querySelector('.sheet').innerText)`, 5000),
    await js(`document.querySelector('.sheet')?.innerText.split(String.fromCharCode(10))[0]`));
  await js(`document.getElementById('matchRedo').click(); document.getElementById('confirmMatchAll').click()`);
  check("confirming starts a check of every song", await waitFor(`window.__jobs.length === 1`, 5000) &&
    await js(`JSON.stringify(window.__jobs[0]) === JSON.stringify({kind: 'rematch', every: true, redo_edited: true})`), await js(`JSON.stringify(window.__jobs[0])`));
  if (mc.unmatched) {
    await js(`document.getElementById('matchCheck').click()`);
    check("the button checks the unmatched songs straight away", await waitFor(`window.__jobs.length === 2`, 5000) &&
      await js(`JSON.stringify(window.__jobs[1]) === JSON.stringify({kind: 'rematch', every: false, redo_edited: false})`), await js(`JSON.stringify(window.__jobs[1])`));
  }
  // Listen Again: the count is the library's (read-only); starting is faked (a real run re-hears every song)
  const sc = await js(`window.pywebview.api.sound_counts()`);
  check("Listen Again shows how many songs were heard the old way", await waitFor(`/heard the old way|not heard yet|to measure again|Every song heard|No songs yet/.test(document.getElementById('heardCount')?.textContent || '')`, 10000),
    await js(`document.getElementById('heardCount').textContent + ' · ' + JSON.stringify(${JSON.stringify(sc)})`));
  const listenOn = await js(`document.getElementById('sndListen')?.checked !== false`);
  await js(`window.__jobs = []; document.getElementById('listenAgain').click()`);
  if (!listenOn) {
    check("with listening off, Listen Again says to turn it on", await waitFor(`/Turn on Listen/.test(document.body.innerText)`, 5000));
  } else if (sc.older || sc.never || sc.measure_old) {
    check("Listen Again starts a sound job", await waitFor(`window.__jobs.length === 1`, 5000) &&
      await js(`JSON.stringify(window.__jobs[0]) === JSON.stringify({kind: 'sound'})`), await js(`JSON.stringify(window.__jobs[0])`));
  } else {
    check("with every song heard, it asks before listening to all again", await waitFor(`!!document.getElementById('confirmListenAll')`, 5000));
    await js(`document.getElementById('confirmListenAll').click()`);
    check("confirming starts a sound job for every song", await waitFor(`window.__jobs.length === 1`, 5000) &&
      await js(`JSON.stringify(window.__jobs[0]) === JSON.stringify({kind: 'sound', all: true})`), await js(`JSON.stringify(window.__jobs[0])`));
  }
  // Updates: the real check (asks GitHub, writes cache/updates.json); installing is faked so the test
  // never changes your yt-dlp
  check("Updates shows the installed yt-dlp", await waitFor(`/yt-dlp/.test(document.getElementById('updatesCard')?.innerText || '') && /\\d{4}\\.\\d+\\.\\d+/.test(document.getElementById('updatesCard').innerText)`, 15000),
    await js(`document.getElementById('updatesCard')?.innerText.split(String.fromCharCode(10)).slice(0, 4).join(' | ')`));
  await js(`window.pywebview.api.install_update = tool => { window.__installed = tool; return window.pywebview.api.update_status(); }`);
  await js(`document.getElementById('checkUpdates').click()`);
  check("Check Now asks GitHub and says when", await waitFor(`!/not yet|Checking/.test(document.getElementById('updatesCard').innerText)`, 30000),
    await js(`document.getElementById('updatesCard').innerText.split(String.fromCharCode(10)).slice(-3).join(' | ')`));
  if (await js(`!!document.getElementById('update-ytdlp')`)) {
    await js(`document.getElementById('update-ytdlp').click()`);
    check("Update asks Python to install the newer yt-dlp", await waitFor(`window.__installed === 'ytdlp'`, 5000));
  } else console.log("SKIP  yt-dlp is already the newest, nothing to update");
  await js(`location.hash = 'playlists'`);
  const nLists = await js(`window.pywebview.api.load('data').then(d => d.playlists.length)`);
  check("Synced Playlists shows each saved playlist", await waitFor(`document.querySelectorAll('#plist .pcard').length === ${nLists}`, 10000), `${nLists} playlists`);
  if (nLists) check("the first playlist gets checked for new songs", await waitFor(`!/Checking/.test(document.querySelector('#plist .pcard .chip').textContent)`, 90000),
    await js(`document.querySelector('#plist .pcard').innerText.split(String.fromCharCode(10)).join(' | ')`));

  check("the sidebar's Synced Playlists link opens this page", await js(`(() => { const a = document.querySelector('#nav > div:first-child a[href="#playlists"]'); return !!a && a.getAttribute('aria-current') === 'page'; })()`));

  // A MusicBrainz album page counts what you have; tracks filed under another album say where
  const rg = await js(`window.pywebview.api.search('albums', 'Norman Fucking Rockwell', 'Lana Del Rey').then(r => (Array.isArray(r) ? r : r.results || []).find(x => /norman/i.test(x.title))?.id || '')`);
  if (rg) {
    await js(`location.hash = 'mbalbum-${rg}'`);
    check("album page shows what's in your library", await waitFor(`!!document.getElementById('albumHave')`, 30000),
      await js(`document.getElementById('albumHave')?.textContent || document.getElementById('view').innerText.slice(0, 120)`));
    const elsewhere = await js(`[...document.querySelectorAll('#albumPage .chip')].filter(c => / on /.test(c.textContent)).length`);
    check("tracks on another album say where (none for NFR after the studio fix)", /\\bfiled under another album\\b/.test(await js(`document.getElementById('albumHave').textContent`)) === elsewhere > 0,
      `${elsewhere} elsewhere`);
  } else console.log("SKIP  couldn't find the album on MusicBrainz");

  // Playlist Builder with the real Python side (read-only: nothing is saved)
  await js(`location.hash = 'explore'`);
  check("Explore gets its map from Python", await waitFor(`!!document.getElementById('blCv') && document.getElementById('blCv').width > 0`, 60000),
    await js(`document.getElementById('view').innerText.slice(0, 160)`));
  // New Playlist and the Builder on the real playlist model. The playlist being built lives in this profile's
  // localStorage (yours): kept here and put back before the window closes. Add to playlist is faked (no file written).
  const keptPL = await js(`localStorage.getItem('phx-builder')`);
  await js(`window.pywebview.api.add_to_playlist = (name, ids) => { window.__added = { name, ids }; return Promise.resolve({ name, added: ids.length, already: 0 }); }`);
  await js(`location.hash = 'builder-new'`);
  check("New Playlist opens blank, two ways to build, sound measurements first", await waitFor(`document.querySelectorAll('.np-mode').length === 2 && document.querySelector('.np-mode').getAttribute('aria-pressed') === 'true' && /Give it a song/.test(document.getElementById('npBatchBox')?.innerText || '')`, 60000),
    await js(`document.getElementById('view').innerText.slice(0, 120)`));
  await js(`[...document.querySelectorAll('#npMoods .np-chip')].sort((a, b) => +b.querySelector('small').textContent - +a.querySelector('small').textContent)[0].click()`);
  check("a mood brings 8 songs to keep or skip", await waitFor(`document.querySelectorAll('.np-dec').length === 8`, 15000));
  for (let k = 0; k < 8; k++) { await js(`document.querySelectorAll('.np-dec')[${k}].querySelector(${JSON.stringify(k % 3 === 2 ? ".no" : ".yes")}).click()`); await sleep(40); }
  check("answering all 8 asks the playlist model for the next 8", await waitFor(`/picked by the playlist model/.test(document.querySelector('.np-learn')?.innerText || '') && document.querySelectorAll('.np-dec:not(.kept):not(.skipped)').length > 0`, 30000),
    await js(`document.querySelector('.np-learn')?.innerText`));
  const kept = await js(`__phx.NP.kept.length + __phx.NP.picks.length`);
  check("kept songs make the playlist list", await js(`document.querySelectorAll('#npPl .np-simple li').length`) === kept, `${kept} kept`);
  check("New Playlist fits the window (no page scroll)", await js(`(v => v.scrollHeight - v.clientHeight)(document.getElementById('view'))`) <= 1);
  await js(`document.getElementById('npDone').click()`);
  // what holds it together: the model's answer (its meter), however sure it is of these random picks (it said "hard to
  // pin down" at 0.57 once: an honest answer for a mixed 8, not a failure)
  check("Open in Playlist Builder: suggestions, what holds it together, the map", await waitFor(`document.querySelectorAll('#npBList .np-brow').length === ${kept} && document.querySelectorAll('#npSugs .np-sug').length > 0 && !!document.querySelector('#npHold .np-sure') && document.getElementById('npMap')?.width > 0`, 30000),
    await js(`document.getElementById('npHold')?.innerText.split(String.fromCharCode(10)).join(' | ')`));
  check("the Builder fits the window (no page scroll)", await js(`(v => v.scrollHeight - v.clientHeight)(document.getElementById('view'))`) <= 1);
  await js(`document.querySelector('.np-refill input').value = ${kept + 16}; document.querySelector('.np-refill input').dispatchEvent(new Event('input')); document.getElementById('npRefill').click()`);
  check("Refill grows it (or says why it stopped)", await waitFor(`document.querySelectorAll('#npBList .np-brow').length > ${kept} && /Added/.test(document.getElementById('npRefillNote').innerText)`, 30000),
    await js(`document.getElementById('npRefillNote').innerText`));
  // Hide songs already in a playlist (the setting is put back afterwards)
  const hideWas = await js(`localStorage.getItem('phx-np-hide-inpl')`);
  const hideBox = `document.querySelector('#npSugs')?.closest('.np-card')?.querySelector('.np-hide input')`;
  if (!(await js(`${hideBox}.checked`))) await js(`${hideBox}.click()`);
  check("Hide songs already in a playlist leaves them out of the suggestions", await waitFor(`!!__phx.NP_HIDE.of && document.querySelectorAll('#npSugs .np-sug').length > 0 && __phx.BU.sugs.every(id => !__phx.NP_HIDE.of[id])`, 20000),
    await js(`__phx.BU.sugs.length + ' shown, ' + Object.keys(__phx.NP_HIDE.of || {}).length + ' songs in playlists'`));
  if (hideWas !== "1") await js(`${hideBox}.click()`);
  await js(`document.querySelector('#npBList .np-brow').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }))`);
  check("right-click a song: a menu with Add to playlist", await waitFor(`!document.querySelector('.ctx-menu').hidden && /Add to playlist/.test(document.querySelector('.ctx-menu').innerText)`, 3000));
  await js(`[...document.querySelectorAll('.ctx-menu button')].find(b => /Add to playlist/.test(b.textContent)).click()`);
  check("Add to playlist lists your own playlist files, not synced ones", await waitFor(`document.querySelectorAll('.ctx-menu button').length > 1 && /New playlist from these/.test(document.querySelector('.ctx-menu').innerText)`, 10000),
    await js(`document.querySelector('.ctx-menu').innerText.split(String.fromCharCode(10)).join(' | ')`));
  const ownFile = await js(`window.pywebview.api.playlist_files().then(f => (f.find(p => !p.synced) || {}).name || '')`);
  if (ownFile) {
    await js(`[...document.querySelectorAll('.ctx-menu button')].find(b => b.textContent === ${JSON.stringify(ownFile)})?.click()`);
    check("picking one adds the song to that file", await waitFor(`window.__added && window.__added.name === ${JSON.stringify(ownFile)} && window.__added.ids.length === 1`, 5000));
  } else console.log("SKIP  no playlist file of your own to add to");
  // a playlist file opens in the Builder: your own one as itself, a synced one as "(my version)"
  const plFilesNow = await js(`window.pywebview.api.playlist_files()`);
  for (const f of [plFilesNow.find(p => !p.synced), plFilesNow.find(p => p.synced)].filter(Boolean)) {
    const want = await js(`window.pywebview.api.open_playlist_file(${JSON.stringify(f.name)}).then(r => r.ids.filter(id => __phx.BX.byId.has(id)).length)`);
    await js(`location.hash = ${JSON.stringify("playlist-" + encodeURIComponent(f.name))}`);
    await waitFor(`[...document.querySelectorAll('#view button')].some(b => /in the Builder|in Playlist Builder/.test(b.textContent))`, 20000);
    await js(`[...document.querySelectorAll('#view button')].find(b => /in the Builder|in Playlist Builder/.test(b.textContent)).click()`);
    check(`${f.synced ? "a synced playlist opens as your own copy" : "your playlist opens"} in the Builder with its songs`,
      await waitFor(`location.hash === '#builder' && document.querySelectorAll('#npBList .np-brow').length === ${want} && document.getElementById('blName').value === ${JSON.stringify(f.synced ? `${f.name} (my version)` : f.name)}`, 30000),
      `${f.name}: ${want} songs; ${await js(`document.getElementById('blName')?.value`)}`);
  }

  // right-click anywhere: an album on the wall, a song row, an artist
  const rclick = sel => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })); return true; })()`);
  const menuText = () => js(`(m => m && !m.hidden ? m.innerText.split(String.fromCharCode(10)).join(' | ') : '')(document.querySelector('.ctx-menu'))`);
  await js(`location.hash = 'albums'`); await waitFor(`!!document.querySelector('#view [data-al]')`, 20000);
  await rclick('#view [data-al]');
  check("right-click an album: Start a playlist from it, Add to playlist", /Start a playlist from the album/.test(await menuText()) && /Add to playlist/.test(await menuText()), await menuText());
  await js(`[...document.querySelectorAll('.ctx-menu button')].find(b => /Start a playlist/.test(b.textContent)).click()`);
  check("Start a playlist from an album opens New Playlist with its songs picked", await waitFor(`location.hash === '#builder-new' && __phx.NP.picks.length > 0 && document.querySelectorAll('#npPl .np-simple li').length === __phx.NP.picks.length`, 30000),
    await js(`__phx.NP.picks.length + ' picks'`));
  await js(`location.hash = 'songs'`); await waitFor(`!!document.querySelector('#view tr[data-song]')`, 20000);
  // In playlists: the filter's counts add up to the library, and each choice shows only its own
  check("Songs: In a playlist / In no playlist, counted", await waitFor(`/\\(\\d+\\)/.test(document.querySelector('#songsInPl').options[1].textContent)`, 20000)
    && await js(`(o => +o[1].textContent.match(/\\d+/)[0] + +o[2].textContent.match(/\\d+/)[0] === __phx.L.songs.length)(document.querySelector('#songsInPl').options)`),
    await js(`[...document.querySelector('#songsInPl').options].map(o => o.textContent).join(' | ')`));
  const pickPl = v => js(`(s => { s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change')); })(document.querySelector('#songsInPl'))`);
  await pickPl("none"); await sleep(400);
  check("In no playlist lists songs whose Playlists column is empty", await js(`(r => r.length > 0 && r.every(td => td.textContent === '–'))([...document.querySelectorAll('#view td.plcount')])`));
  await pickPl("in"); await sleep(400);
  check("In a playlist lists songs with a count (names on hover)", await js(`(r => r.length > 0 && r.every(td => +td.textContent > 0 && /^In /.test(td.title)))([...document.querySelectorAll('#view td.plcount')])`),
    await js(`document.querySelector('#view td.plcount')?.title`));
  await pickPl("");
  await rclick('#view tr[data-song]');
  check("right-click a song row: the same menu", /Start a playlist from this/.test(await menuText()) && /Add to playlist/.test(await menuText()), await menuText());
  await js(`document.querySelector('.ctx-menu button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  check("Escape closes it", await js(`document.querySelector('.ctx-menu').hidden`));
  // Edit Metadata… and Delete… open the same sheets as the row's buttons (the sheets are only closed here: nothing is written)
  const menuPick = word => js(`[...document.querySelectorAll('.ctx-menu button')].find(b => b.textContent.startsWith(${JSON.stringify(word)}))?.click() ?? false`);
  const closeSheets = () => js(`document.querySelectorAll('.sheet-back').forEach(b => b.closeSheet())`);
  await rclick('#view tr[data-song]');
  check("the song menu offers Edit Metadata and Delete", /Edit Metadata…/.test(await menuText()) && /Delete…/.test(await menuText()), await menuText());
  await menuPick("Edit Metadata");
  check("Edit Metadata… opens the tag editor for that song", await waitFor(`!!document.querySelector('.sheet-back .tagedit')`, 15000));
  await closeSheets();
  await rclick('#view tr[data-song]'); await menuPick("Delete");
  check("Delete… asks first, naming the song", await waitFor(`!!document.querySelector('.sheet-back #confirmDelete')`) && /Delete “/.test(await js(`document.querySelector('.sheet-back h3').textContent`)),
    await js(`document.querySelector('.sheet-back h3')?.textContent`));
  await closeSheets();
  await js(`location.hash = 'albums'`); await waitFor(`!!document.querySelector('#view [data-al]')`, 20000);
  await rclick('#view [data-al]'); await menuPick("Delete");
  check("an album's Delete… names the album and its songs", await waitFor(`/song/.test(document.querySelector('.sheet-back h3')?.textContent || '')`), await js(`document.querySelector('.sheet-back h3')?.textContent`));
  await closeSheets();
  await rclick('#view [data-al]'); await menuPick("Edit Metadata");
  check("an album's Edit Metadata… opens the editor with its songs", await waitFor(`!!document.querySelector('.sheet-back .tagedit')`, 15000));
  await closeSheets();
  await js(`location.hash = 'artists'`); await waitFor(`!!document.querySelector('#view a[href^="#artist-"]')`, 20000);
  await rclick('#view a[href^="#artist-"]');
  check("right-click an artist: Start a playlist from them", /Start a playlist from /.test(await menuText()), await menuText());
  await js(`document.querySelector('.ctx-menu button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await js(`(k => { const s = k ? JSON.parse(k) : null; Object.assign(__phx.PL, { ids: s?.ids || [], name: s?.name || 'New playlist', from: s?.from || '', skips: new Set(s?.skips || []), past: [] }); if (k == null) localStorage.removeItem('phx-builder'); else localStorage.setItem('phx-builder', k); })(${JSON.stringify(keptPL)})`);   // the playlist you were building, in memory and stored (nothing may save over it later)
  const files = await js(`window.pywebview.api.playlist_files()`);
  check("it lists the playlist files", Array.isArray(files) && files.length > 0, files.map(f => `${f.name}${f.synced ? "*" : ""}`).join(", "));
  const own = files.find(f => !f.synced) || files[0];
  if (own) {
    const opened = await js(`window.pywebview.api.open_playlist_file(${JSON.stringify(own.name)})`);
    check("a playlist file opens as library songs", opened.ids.length > 0 && opened.ids.length + opened.missing >= own.songs - 1, `${own.name}: ${opened.ids.length} songs, ${opened.missing} not in library`);
  }
  const synced = files.find(f => f.synced);   // only with one: any other name would really be saved
  if (synced) check("saving over one of Synced Playlists is refused", /synced playlists/i.test(await js(`window.pywebview.api.save_playlist_file(${JSON.stringify(synced.name)}, [1], true).then(() => 'saved', e => e.message)`)));
  else console.log("SKIP  no synced playlist file to try saving over");

  // preferences survive a restart: the theme comes back from Python even if WebView2 lost the page's copy
  await js(`window.pywebview.api.set_theme('light').then(() => localStorage.removeItem('phx-theme'))`);
  ws.close(); await stop(app); await sleep(1000);
  app = launch();
  ({ ws, js, waitFor } = await connect());
  check("theme choice is remembered after a restart", await waitFor(`document.documentElement.dataset.theme === 'light'`),
    await js(`'stored=' + localStorage.getItem('phx-theme') + ' theme=' + document.documentElement.dataset.theme + ' ' + location.href`));
  await js(`window.pywebview.api.set_theme(${JSON.stringify(userTheme)}).then(() => localStorage.setItem('phx-theme', ${JSON.stringify(userTheme)}))`);
  check("second start is fast (covers cached)", await waitFor(`document.querySelectorAll('#view .tile, #view .art').length > 0`, 5000));
  ws.close();
} catch (e) {
  check("test ran to the end", false, e.message);
} finally {
  await stop(app);
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
