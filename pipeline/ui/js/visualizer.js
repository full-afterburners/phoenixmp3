// The visualizer: full screen pictures that move with the playing song, opened from the player bar's button (a
// prototype, 2026-12-20). Loaded by js/player.js with import() on the first click and never by main.js, so the app and
// plain playing don't carry it. It adds css/visualizer.css itself.
//
// What it uses: the live sound (Web Audio's analyser on the player's own audio element: started on that first click,
// a one-time cost of about half a second, and from then on the player's sound goes through it), the song's barcode
// (sound_measuring/shape.py: 160 slices of notes, clarity and loudness, so it knows what's coming), its measurements as
// ranks in your library (app_backend/songmeasures.py: tempo, energy, minor/major, acoustic, danceable…) and its cover.
// A "director" turns the measurements into how a scene moves (speed, punch, calm, darkness, grit) and, on Auto, picks
// the scene. Scenes: Flight (fly over the song's barcode as a landscape; the louder parts ahead rise on the horizon),
// Dust (the cover as particles that breathe with the bass and scatter on hits) and Warp (the cover itself bends:
// bright parts swell, edges shimmer with the highs, beats send ripples; nothing in the picture is recognised).
// Loaded on demand by js/player.js (not by main.js); names from other files come in through the imports.
  import { L, apiReady, h, icon, prefGet, prefSet } from "./core.js";
  import { nowPlaying, playerControls, playerParts, volumeThrough } from "./player.js";
  const VIS_PREF = "phx-visual";                // {scene, kal}
  const VIS_SCENES = [["auto", "Auto"], ["flight", "Flight"], ["dust", "Dust"], ["warp", "Warp"],
    ["kaleido", "Kaleidoscope"]];
  const VIS_2D = new Set(["flight"]);
  const VIS_AUTO_LOUD = ["kaleido", "dust", "warp"];   // Auto takes the next of these at each rise of the song (js/vis-protos.js)
  const VIS_KAL = ["Mirrors", "Tunnel", "Honeycomb", "Folds"];   // the Kaleidoscope's styles (K changes it)
  const VIS_BANDS = 64;                         // the live spectrum's steps (vis-listen.js's LISTEN_BANDS)
  const VIS_IDLE_MS = 2500;                     // the controls and the pointer hide after this long without a move
  const VIS_RIPPLES = 4;
  const VIS_SURGE_FROM = 0.75;                  // level (against the loudest lately) from which the background starts to move
  const VIS_ROWS = 44;                          // Flight's ridgelines
  const VIS_AHEAD_S = [18, 45];                 // Flight looks this far ahead (a quarter of the song, within these)
  const VIS_MAX_PX = 2048;                      // canvases are at most this many pixels across (see frame)
  const VIS_POINTS = 96;                        // points across one ridgeline
  const VIS_DUST_GRID = 128;
  const VIS_DUST_FLOATS = 6;                    // per particle: x, y, r, g, b, seed
  const visSaved = (() => { try { return JSON.parse(prefGet(VIS_PREF, "{}")) || {}; } catch (e) { return {}; } })();
  const VZ = {
    box: null, c2: null, gl: null, ctx: null, g: null, raf: 0, idle: 0, scene: VIS_SCENES.some(([k]) => k === visSaved.scene) ? visSaved.scene : "auto", kal: visSaved.kal >= 0 && visSaved.kal < VIS_KAL.length ? visSaved.kal : 0, travel: 0,
    ac: null, an: null, ear: null, bins: null, spec: new Float32Array(VIS_BANDS),
    bass: 0, mid: 0, high: 0, level: 0, surge: 0, kick: 0, snap: 0, voice: 0, ripples: [], frames: 0,
    id: null, song: null, last: 0, time: 0, pr: null, form: false, spin: 0, auto: "flight", part: -1, now: { coming: 0, flash: 0, part: 0 },
  };

  // ---------- opening and closing ----------
  export function openVisualizer() {
    if (VZ.box) return;
    if (!document.querySelector('link[href="css/visualizer.css"]')) document.head.append(h("link", { rel: "stylesheet", href: "css/visualizer.css" }));
    const sceneBtns = VIS_SCENES.map(([k, label]) => h("button", { type: "button", class: "vz-scene", "data-scene": k, "aria-pressed": String(VZ.scene === k),
      onclick: () => { VZ.scene = k; saveVis(); drawControls(); } }, label));
    const ctl = (label, ico, fn, cls = "") => h("button", { type: "button", class: "vz-btn " + cls, title: label, "aria-label": label, onclick: fn }, icon(ico));
    VZ.c2 = h("canvas", { class: "vz-canvas" }); VZ.gl = h("canvas", { class: "vz-canvas" });
    VZ.veil = h("div", { class: "vz-veil" }); VZ.ov = h("canvas", { class: "vz-ov", hidden: true });   // ov: the form strip (T)
    VZ.box = h("div", { class: "vz", id: "visualizer", role: "dialog", "aria-label": "Visualizer", tabindex: "-1" },
      VZ.gl, VZ.c2, VZ.veil, VZ.ov,
      h("div", { class: "vz-top" },
        h("div", { class: "vz-song" }, h("b", { class: "vz-t" }), h("span", { class: "vz-a" })),
        h("div", { class: "vz-scenes", role: "group", "aria-label": "Scene" }, ...sceneBtns),
        ctl("Close the visualizer (Esc)", "x", closeVisualizer, "vz-close")),
      h("div", { class: "vz-bottom" },
        h("p", { class: "vz-why" }),
        h("div", { class: "vz-ctls" }, ctl("Previous", "prev", playerControls.prev), ctl("Play", "play", playerControls.toggle, "vz-play"), ctl("Next", "next", playerControls.next))),
      h("p", { class: "vz-wait" }, "Starting the visualizer…"));
    document.body.append(VZ.box);
    VZ.box.addEventListener("pointermove", wake);
    window.addEventListener("keydown", visKey, true);
    VZ.box.focus();
    import("./vis-protos.js").then(m => { VZ.pr = m; if (VZ.song && VZ.song.ready) prepSong(VZ.song); }).catch(() => {});
    const np = nowPlaying();
    if (np) { VZ.id = np.id; visLoad(np.id); }
    fullscreen(true);
    wake();
    try { listen(); } catch (e) { VZ.box.querySelector(".vz-wait").textContent = "The visualizer couldn't listen to the sound, so it follows the song's measurements only."; }
    VZ.last = performance.now();
    VZ.raf = requestAnimationFrame(frame);
  }
  export function closeVisualizer() {
    if (!VZ.box) return;
    cancelAnimationFrame(VZ.raf); clearTimeout(VZ.idle);
    window.removeEventListener("keydown", visKey, true);
    VZ.box.remove(); VZ.box = null; VZ.ctx = null; VZ.g = null; VZ.id = null;
    fullscreen(false);
    // the audio stays connected through the analyser: an element given to Web Audio can't be given back
  }
  function fullscreen(on) {
    const api = window.pywebview && window.pywebview.api;
    if (api && api.wall_fullscreen) api.wall_fullscreen(on).catch(() => {});
  }
  function visKey(e) {
    if (!VZ.box) return;
    const act = { k: nextKal, K: nextKal, t: toggleForm, T: toggleForm, Escape: closeVisualizer, " ": playerControls.toggle, ArrowRight: playerControls.next, ArrowLeft: playerControls.prev }[e.key];
    const pick = VIS_SCENES[+e.key - 1];
    if (act) act(); else if (pick) { VZ.scene = pick[0]; saveVis(); drawControls(); } else return;
    e.preventDefault(); e.stopPropagation(); wake();
  }
  function toggleForm() { VZ.form = !VZ.form; }
  const saveVis = () => prefSet(VIS_PREF, JSON.stringify({ scene: VZ.scene, kal: VZ.kal }));
  function nextKal() { VZ.kal = (VZ.kal + 1) % VIS_KAL.length; if (VZ.scene !== "kaleido") VZ.scene = "kaleido"; saveVis(); drawControls(); }
  function wake() {
    if (!VZ.box) return;
    VZ.box.classList.remove("idle");
    clearTimeout(VZ.idle);
    VZ.idle = setTimeout(() => VZ.box && VZ.box.classList.add("idle"), VIS_IDLE_MS);
  }

  // ---------- the live sound ----------
  function listen() {
    if (VZ.an) { VZ.ac.resume(); return; }
    const { PB } = playerParts();
    const ac = new AudioContext(), src = ac.createMediaElementSource(PB.el), an = ac.createAnalyser(), out = ac.createGain();
    an.fftSize = 2048; an.smoothingTimeConstant = 0.55; an.minDecibels = -90; an.maxDecibels = -18;
    src.connect(an); an.connect(out); out.connect(ac.destination);
    volumeThrough(out);   // the volume moves after the analyser, so it hears the song at full level
    VZ.ac = ac; VZ.an = an; VZ.bins = new Uint8Array(an.frequencyBinCount);
    import("./vis-listen.js").then(m => { VZ.ear = m.makeListener(ac.sampleRate, an.frequencyBinCount); }).catch(() => {});
    ac.resume();
  }
  // The live sound, judged by js/vis-listen.js (loaded with the visualizer; dev/visualizer/listen_timeline.mjs runs the
  // same file over whole songs to check it): kick/snap only for drum hits you can hear, voice only while the singing
  // range is up from the song's quiet floor, level against the loudest lately; nothing moves in quiet parts. The
  // spectrum here is absolute (not levelled), so quiet music draws small.
  function hear(dt, now) {
    const sp = VZ.spec;
    VZ.kick *= Math.exp(-dt * 7); VZ.snap *= Math.exp(-dt * 9); VZ.voice *= Math.exp(-dt * 3); VZ.level *= Math.exp(-dt * 3);
    if (!VZ.an || !VZ.ear) { for (let b = 0; b < VIS_BANDS; b++) sp[b] *= Math.exp(-dt * 4); VZ.bass = VZ.mid = VZ.high = 0; return; }
    VZ.an.getByteFrequencyData(VZ.bins);
    const e = VZ.ear.step(VZ.bins, dt, now);
    for (let b = 0; b < VIS_BANDS; b++) sp[b] = e.spec[b] * e.spec[b];
    const avg = (a, z) => { let t = 0; for (let k = a; k < z; k++) t += sp[k]; return t / (z - a); };
    VZ.bass = avg(0, 12); VZ.mid = avg(12, 40); VZ.high = avg(40, VIS_BANDS);
    VZ.kick = e.kick; VZ.snap = e.snap; VZ.voice = e.voice; VZ.level = e.level;
    VZ.surge = Math.max(0, (e.level - VIS_SURGE_FROM) / (1 - VIS_SURGE_FROM));   // only the loudest stretches (a chorus) move the background
    if (e.hit) {
      VZ.ripples.unshift({ x: 0.5 + (Math.random() - 0.5) * 0.4, y: 0.5 + (Math.random() - 0.5) * 0.4, t: now, s: 0.5 + e.hit * 0.5 });
      VZ.ripples.length = Math.min(VZ.ripples.length, VIS_RIPPLES);
    }
  }

  // ---------- the song: measurements, barcode, cover, and what the director makes of them ----------
  const visSong = id => L.songs.find(s => s.id === id);
  const VIS_KEEP = 12;   // songs whose data stays loaded (reopening, or going back a song, is then instant)
  const visKept = new Map();
  function visLoad(id) {
    const s = visSong(id), al = s && L.albums[s.alb];
    const was = visKept.get(id);
    if (was && was.ready && was.s === s) { VZ.song = was; showSong(was); return; }
    const song = VZ.song = { id, s, al, m: null, strip: null, img: null, d: direct(null), ready: false, took: {} };   // took: ms per part (the test reads it)
    const t0 = performance.now(), took = k => () => { song.took[k] = Math.round(performance.now() - t0); };
    visKept.delete(id); visKept.set(id, song);
    if (visKept.size > VIS_KEEP) visKept.delete(visKept.keys().next().value);
    const api = window.pywebview && window.pywebview.api;
    const ready = [];
    if (api) {
      ready.push(apiReady.then(() => api.song_measures(id)).then(m => { song.m = m; song.d = direct(m); }, () => {}).then(took("measures")));
      ready.push(apiReady.then(() => api.song_shapes([id])).then(d => {
        const b64 = d && d[id]; if (b64) song.strip = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      }, () => {}).then(took("strip")));
    }
    const src = al && (al.art ? `art/${al.art}/l.jpg` : al.cover);
    if (src) ready.push(new Promise(done => { const img = new Image(); img.onload = () => { song.img = img; took("cover")(); done(); }; img.onerror = () => done(); img.src = src; }));
    Promise.all(ready).then(() => {
      song.ready = true;
      if (VZ.pr) prepSong(song);
      if (VZ.song === song && VZ.box) showSong(song);
    });
    if (VZ.box) {
      VZ.box.querySelector(".vz-t").textContent = s ? s.t : "";
      VZ.box.querySelector(".vz-a").textContent = s ? [s.a, al && al.name].filter(Boolean).join(" · ") : "";
    }
  }
  function showSong(song) {
    if (!VZ.box) return;
    const s = song.s, al = song.al;
    VZ.box.querySelector(".vz-t").textContent = s ? s.t : "";
    VZ.box.querySelector(".vz-a").textContent = s ? [s.a, al && al.name].filter(Boolean).join(" · ") : "";
    VZ.box.querySelector(".vz-wait").hidden = true;
    drawControls();
  }
  // the song's form (js/vis-protos.js), for Auto's changes and the lean before a rise
  function prepSong(song) {
    if (song.prepped || !VZ.pr) return;
    song.prepped = true;
    const t0 = performance.now();
    song.form = VZ.pr.songForm(song.strip, song.s && song.s.len);
    song.took.prep = Math.round(performance.now() - t0);
  }
  // the director: the song's ranks (0-1 among your songs; 0.5 when not measured) become how the pictures move
  function direct(m) {
    const r = (m && m.rank) || {}, g = k => typeof r[k] === "number" ? r[k] : 0.5;
    return {
      measured: !!(m && Object.keys(r).length),
      speed: 0.55 + g("bpm") * 0.9,                                   // faster songs drift faster
      punch: 0.35 + (g("dance") + g("pulse") + g("energy")) / 3 * 0.9, // danceable, strong-beat songs hit harder
      calm: (g("acoustic") + 1 - g("energy")) / 2,                     // acoustic, quiet songs flow
      dark: 1 - g("modality"),                                         // minor keys: darker, cooler
      grit: g("flat"),                                                 // distorted sound: grain
      glow: g("bright"),                                               // bright sound: edges glow
      build: g("build"),
      words: m ? traits(r) : [],
    };
  }
  // the two or three things that stand out about a song, for the line at the bottom
  function traits(r) {
    const say = [["bpm", "fast", "slow"], ["energy", "loud", "quiet"], ["dance", "danceable", null], ["acoustic", "acoustic", null],
      ["electronic", "electronic", null], ["modality", "major key", "minor key"], ["build", "builds up", null], ["flat", "distorted", null], ["vocal", "lots of singing", "instrumental"]];
    return say.map(([k, hi, lo]) => typeof r[k] !== "number" ? null : r[k] > 0.8 && hi ? [r[k], hi] : r[k] < 0.2 && lo ? [1 - r[k], lo] : null)
      .filter(Boolean).sort((a, b) => b[0] - a[0]).slice(0, 3).map(x => x[1]);
  }
  function sceneNow() {
    if (VZ.scene !== "auto") return VZ.scene;
    const song = VZ.song, d = song && song.d;
    if (!song || !song.img) return "flight";
    if (song.form && song.form.turns.length) return VZ.auto;   // follows the song's form (frame)
    if (d.punch > 0.75) return "dust";
    if (d.calm > 0.62) return "warp";
    return "flight";
  }
  function drawControls() {
    if (!VZ.box) return;
    VZ.box.querySelectorAll(".vz-scene").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.scene === VZ.scene)));
    const now = sceneNow(), d = VZ.song && VZ.song.d;
    const name = VIS_SCENES.find(([k]) => k === now)[1] + (now === "kaleido" ? `: ${VIS_KAL[VZ.kal]} (K for the next)` : "");
    const words = d && d.words.length ? d.words.join(", ") : d && !d.measured ? "not measured yet: following the sound only" : "";
    VZ.box.querySelector(".vz-why").textContent = (VZ.scene === "auto" ? `Auto: ${name}` : name) + (words ? ` · ${words}` : "");
  }
  // the barcode at a point of the song (0-1): [hue 0-360, clarity 0-1, loudness 0-1]; without one, the live level
  function sliceAt(f) {
    const st = VZ.song && VZ.song.strip;
    if (!st) return [210, 0.3, f < 1 ? 0.35 + VZ.level * 0.5 : 0];
    const n = st.length / 3;
    if (f < 0 || f >= 1) return [st[(f < 0 ? 0 : n - 1) * 3] / 255 * 360, 0, 0];
    const k = Math.min(n - 1, Math.floor(f * n)), j = Math.min(n - 1, k + 1), t = f * n - k;
    const hue = st[k * 3] / 255 * 360, clar = (st[k * 3 + 1] * (1 - t) + st[j * 3 + 1] * t) / 255, loud = (st[k * 3 + 2] * (1 - t) + st[j * 3 + 2] * t) / 255;
    return [hue, clar, loud];
  }

  // ---------- each frame ----------
  function frame(now) {
    if (!VZ.box) return;
    VZ.raf = requestAnimationFrame(frame);
    const np = nowPlaying();
    if (!np) { closeVisualizer(); return; }   // the player was closed
    const dt = Math.min(0.1, (now - VZ.last) / 1000); VZ.last = now;
    if (np.id !== VZ.id) { VZ.id = np.id; visLoad(np.id); drawControls(); }
    const play = VZ.box.querySelector(".vz-play");
    if (play.dataset.on !== String(!np.paused)) { play.dataset.on = String(!np.paused); play.replaceChildren(icon(np.paused ? "play" : "pause")); play.title = np.paused ? "Play" : "Pause"; }
    const d = VZ.song.d;
    VZ.time += dt * d.speed * (np.paused ? 0 : 0.05 + 1.4 * VZ.level);   // drifting stops in quiet parts
    VZ.frames++;
    hear(dt, now);
    const song = VZ.song;
    VZ.now = VZ.pr && song.form ? VZ.pr.formNow(song.form, np.at) : { coming: 0, flash: 0, part: 0 };
    if (song.form && VZ.now.part !== VZ.part) {   // a turn of the song: Auto changes scene on it
      const turn = song.form.turns[VZ.now.part - 1];
      VZ.auto = !turn || turn[1] === "fall" ? "flight" : VIS_AUTO_LOUD[(VZ.now.part >> 0) % VIS_AUTO_LOUD.length];
      if (VZ.part >= 0 && VZ.scene === "auto") drawControls();
      VZ.part = VZ.now.part;
    }
    // a rise coming: the picture leans in for the last seconds, then flashes as it lands
    const lean = 1 + 0.05 * VZ.now.coming - 0.03 * VZ.now.flash;
    VZ.c2.style.transform = VZ.gl.style.transform = lean === 1 ? "" : `scale(${lean})`;
    const glow = Math.max(0.5 * VZ.now.flash, 0.12 * VZ.now.coming);   // a white veil (a CSS filter on a 4K canvas costs whole frames)
    if (VZ.veil.dataset.on !== glow.toFixed(2)) { VZ.veil.dataset.on = glow.toFixed(2); VZ.veil.style.opacity = glow.toFixed(2); }
    // drawn at up to VIS_MAX_PX across and stretched: lines and a bending cover look the same, at a third of the pixels on 4K
    const dpr = Math.min(window.devicePixelRatio || 1, VIS_MAX_PX / innerWidth), W = Math.round(innerWidth * dpr), H = Math.round(innerHeight * dpr);
    const scene = sceneNow();
    VZ.c2.hidden = !VIS_2D.has(scene); VZ.gl.hidden = VIS_2D.has(scene);
    if (VIS_2D.has(scene) && (VZ.c2.width !== W || VZ.c2.height !== H)) { VZ.c2.width = W; VZ.c2.height = H; }
    if (scene === "flight" || !song.img) flight(VZ.c2, W, H, np, d);
    else glScene(scene, W, H, np, d, now, dt);
    VZ.ov.hidden = !(VZ.form && VZ.pr && song.form);
    if (!VZ.ov.hidden) {   // a strip-sized transparent canvas: a full-screen one would cost whole frames at 4K
      const ow = Math.round(W * 0.64), oh = Math.round(H * 0.1);
      if (VZ.ov.width !== ow || VZ.ov.height !== oh) { VZ.ov.width = ow; VZ.ov.height = oh; }
      const o = VZ.ov.getContext("2d"); o.clearRect(0, 0, ow, oh);
      VZ.pr.drawForm(o, ow, oh, song.form, np.at, np.len || 1);
    }
  }

  // ---------- Flight: the song as a landscape ahead ----------
  // Ridgelines from here to the horizon, each one a moment of the song: the nearest is now, the farthest VIS_AHEAD_S
  // later, so a loud chorus rises on the horizon before it arrives and the song's end is flat ground. The nearest
  // lines carry the live spectrum (bass in the middle, highs to the sides) and jump on each kick. Drawn nearest first,
  // keeping only what rises above the lines in front (a skyline per column): no filled shapes, which at 4K were
  // dozens of screen-sized fills a frame (about 4 frames a second).
  function flight(cv, W, H, np, d) {
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const ctx = VZ.ctx || (VZ.ctx = cv.getContext("2d", { alpha: false }));
    const len = np.len || 1, pos = np.at, ahead = Math.min(VIS_AHEAD_S[1], Math.max(VIS_AHEAD_S[0], len / 4));
    const [hueNow, clarNow] = sliceAt(pos / len);
    const dark = 0.5 + d.dark * 0.5, horizon = H * 0.4;
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, `hsl(${hueNow} 40% ${4 + 4 * (1 - dark)}%)`);
    sky.addColorStop(1, `hsl(${hueNow} ${40 + clarNow * 40}% ${14 + 12 * (1 - dark) + VZ.surge * 10}%)`);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, horizon + 1);
    ctx.fillStyle = `hsl(${hueNow} 30% ${3 + 3 * (1 - dark)}%)`; ctx.fillRect(0, horizon, W, H - horizon);
    if (d.dark > 0.5) stars(ctx, W, horizon, d);
    const r = H * (0.07 + 0.03 * VZ.level + 0.05 * VZ.kick * d.punch);   // the sun on the horizon jumps with the kick
    const sun = ctx.createRadialGradient(W / 2, horizon, 0, W / 2, horizon, r * 2.2);
    sun.addColorStop(0, `hsla(${(hueNow + 30) % 360} 90% ${66 + 14 * VZ.kick}% / 0.9)`);
    sun.addColorStop(0.45, `hsla(${(hueNow + 30) % 360} 90% 60% / ${0.4 + 0.3 * VZ.kick})`);
    sun.addColorStop(1, `hsla(${hueNow} 90% 50% / 0)`);
    ctx.fillStyle = sun; ctx.fillRect(W / 2 - r * 2.2, horizon - r * 2.2, r * 4.4, r * 2.2);
    const step = ahead / VIS_ROWS, first = Math.floor(pos / step) + 1;
    const amp = H * (0.22 + 0.16 * d.punch), lw = Math.max(1, H / 700);
    const sky2 = VZ.skyline && VZ.skyline.length === VIS_POINTS + 1 ? VZ.skyline : (VZ.skyline = new Float32Array(VIS_POINTS + 1));
    sky2.fill(H * 2);
    ctx.lineJoin = "round";
    for (let k = 0; k <= VIS_ROWS; k++) {
      const T = (first + k) * step, z = Math.max(0, (T - pos) / ahead);
      const f = (0.11 / (Math.min(1, z) + 0.11) - 0.1) / 0.9;              // perspective: 1 here, 0 at the horizon
      const y0 = horizon + (H * 1.02 - horizon) * f;
      const [hue, clar, loud] = sliceAt(T / len), seed = first + k, near = Math.max(0, 1 - z / 0.16);
      const tall = Math.pow(loud, 1.5) * amp * f * (1 + VZ.kick * 0.5 * d.punch * near);
      ctx.beginPath();
      let drawing = false;
      for (let p = 0; p <= VIS_POINTS; p++) {
        const x = p / VIS_POINTS, env = Math.exp(-Math.pow((x - 0.5) / (0.2 + 0.1 * d.calm), 2));
        const rough = 0.55 + 0.25 * Math.sin(x * 13 + seed * 1.7) + 0.13 * Math.sin(x * 31 + seed * 0.9) + 0.07 * Math.sin(x * 57 + seed * 2.3) * (0.5 + d.grit);
        let y = y0 - tall * env * rough;
        if (near > 0) {   // the live spectrum, smoothed over neighbouring bands
          const at = Math.abs(x - 0.5) * 2 * (VIS_BANDS - 1), b = Math.floor(at), t = at - b, sp = VZ.spec;
          const v = sp[b] * (1 - t) + sp[Math.min(VIS_BANDS - 1, b + 1)] * t;
          y -= v * amp * 0.45 * near * (0.5 + 0.7 * env);
        }
        if (y < sky2[p] - 0.5) {
          if (!drawing) { ctx.moveTo(x * W, Math.min(y, sky2[p])); drawing = true; } else ctx.lineTo(x * W, y);
          sky2[p] = y;
        } else if (drawing) { ctx.lineTo(x * W, sky2[p]); drawing = false; }
      }
      const fade = Math.pow(1 - Math.min(1, z), 0.6);
      ctx.strokeStyle = `hsla(${hue} ${25 + clar * 65}% ${40 + loud * 38 + near * VZ.kick * 15}% / ${0.25 + 0.75 * fade})`;
      ctx.lineWidth = lw * (0.6 + 1.8 * f) * (1 + near * VZ.kick * d.punch);
      ctx.stroke();
    }
  }
  const VIS_STARS = Array.from({ length: 90 }, (_, i) => [((i * 7919) % 997) / 997, ((i * 104729) % 991) / 991, ((i * 31) % 17) / 17]);
  function stars(ctx, W, horizon, d) {
    for (const [x, y, t] of VIS_STARS) {
      const a = (d.dark - 0.5) * 2 * (0.3 + 0.7 * Math.abs(Math.sin(VZ.time * (0.5 + t) + t * 9))) * (0.6 + VZ.snap);
      ctx.fillStyle = `rgba(255,255,255,${Math.min(1, a) * 0.7})`;
      ctx.fillRect(x * W, y * horizon * 0.92, 1.5, 1.5);
    }
  }

  // ---------- Dust and Warp: the cover, through WebGL ----------
  const VIS_QUAD_VS = `#version 300 es
in vec2 pos; out vec2 uv0;
void main() { uv0 = pos * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;
  // Warp: the cover bends with the music as one piece: it swells and sways around its middle with the voice (the
  // singing range), punches with the kick, splits its colours with snares and hats and rolls in slow waves that grow
  // as the song builds. A kick also sends a short ripple across it; between sounds it settles back to the plain cover.
  const VIS_WARP_FS = `#version 300 es
precision highp float;
in vec2 uv0; out vec4 o;
uniform sampler2D img;
uniform float time, kick, snap, surge, voice, punch, calm, aspect, size, glow, grit;
uniform vec4 rip[${VIS_RIPPLES}];
uniform vec3 tint;
void main() {
  vec2 c = (uv0 - 0.5) * vec2(aspect, 1.0) / size;
  c /= 1.0 + kick * punch * 0.025;
  for (int i = 0; i < ${VIS_RIPPLES}; i++) {
    vec4 r = rip[i];
    if (r.w <= 0.0) continue;
    vec2 q = c - (r.xy - 0.5);
    float dq = length(q), front = r.z * 0.9;
    float w = sin((dq - front) * 30.0) * exp(-r.z * 9.0) * exp(-abs(dq - front) * 6.0) * r.w;
    c += (dq > 0.0 ? q / dq : vec2(0.0)) * w * 0.012 * punch;
  }
  vec2 p0 = c + 0.5, d = c;
  vec2 p = p0;
  float sway = sin(time * 1.3) * voice * (0.015 + 0.025 * calm);
  p -= d * voice * 0.04 * punch + vec2(-d.y, d.x) * sway;
  p += vec2(sin(p0.y * 11.0 + time * 1.1), cos(p0.x * 9.0 - time * 0.9)) * (0.01 * surge);
  float ab = snap * 0.012 + snap * snap * 0.004;
  vec2 dir = normalize(d + 1e-5);
  vec3 col = vec3(texture(img, p + dir * ab).r, texture(img, p).g, texture(img, p - dir * ab).b);
  col *= 1.0 + snap * 0.3 * (0.5 + glow) + voice * 0.08 + kick * 0.15 * punch;
  col = mix(col, col * tint * 1.6, surge * 0.15);
  float n = fract(sin(dot(uv0 * 913.0 + time, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) * 0.09 * grit;
  float inside = smoothstep(0.0, 0.006, min(min(p.x, p.y), min(1.0 - p.x, 1.0 - p.y)));
  vec3 back = textureLod(img, clamp((uv0 - 0.5) * vec2(aspect, 1.0) * 0.5 + 0.5, 0.0, 1.0), 7.0).rgb * (0.2 + 0.15 * kick + 0.1 * surge);
  o = vec4(mix(back, col, inside), 1.0);
}`;
  // Dust: the cover as particles that swell out from and turn around the middle with the voice, burst on each kick,
  // flare with snares and hats, and drift in currents that grow as the song builds and stop in quiet parts.
  const VIS_DUST_VS = `#version 300 es
in vec2 home; in vec3 col; in float seed;
uniform float time, kick, snap, surge, voice, punch, calm, aspect, scale, psize;
out vec3 vcol;
void main() {
  vec2 p = home;
  vec2 flow = vec2(sin(p.y * 6.1 + time * 1.3 + seed * 6.28), cos(p.x * 5.3 - time * 1.1 + seed * 3.1));
  float turn = sin(time * 1.1) * voice * (0.05 + 0.07 * calm);
  p += home * voice * 0.08 * punch + vec2(-home.y, home.x) * turn + flow * voice * 0.01;
  p += home * kick * (0.12 + 0.12 * fract(seed * 7.13)) * punch + flow * kick * 0.02;
  p += flow * snap * 0.03 * fract(seed * 3.7);
  p += flow * 0.03 * surge;
  p *= scale;
  gl_Position = vec4(p.x / aspect, p.y, 0.0, 1.0);
  gl_PointSize = psize * (0.9 + voice * 0.3 + kick * 0.5 * punch + snap * 0.6);
  vcol = col * (0.9 + voice * 0.2 + kick * 0.3 + snap * 0.4);
}`;
  // Kaleidoscope: the cover folded by mirrors, in four styles (VIS_KAL, K changes it). Mirrors: wedges around the middle
  // that turn with the kick and open up with the voice. Tunnel: the wedges stretched into a tunnel you fly down, pushed
  // on by each kick. Honeycomb: a small kaleidoscope in every cell of a honeycomb that breathes with the voice. Folds:
  // the picture folded over itself four times, the folds bending with the kick. All of them get more wedges in the loud
  // parts and drift slowly through the cover, so the pattern keeps changing. The cover itself stays whole in the middle.
  const VIS_KALEIDO_FS = `#version 300 es
precision highp float;
in vec2 uv0; out vec4 o;
uniform sampler2D img;
uniform float time, kick, snap, surge, voice, punch, aspect, glow, spin, segs, coming, travel;
uniform int style;
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec2 wedge(vec2 c, float n) {
  float r = length(c), a = atan(c.y, c.x), s = 6.2831853 / n;
  a = mod(a, s); a = min(a, s - a);
  return vec2(cos(a), sin(a)) * r;
}
const float OUT = 1.7;    // zoomed out: each wedge holds more of the cover, so its pieces stay recognisable
void main() {
  vec2 c = (uv0 - 0.5) * vec2(aspect, 1.0);
  float r = length(c), shade = smoothstep(1.15, 0.2, r);
  vec2 drift = 0.22 * vec2(sin(time * 0.071), cos(time * 0.053));
  float zoom = OUT * (0.9 - 0.18 * voice - 0.08 * kick * punch + 0.1 * coming);
  vec2 q;
  if (style == 1) {
    float a = atan(c.y, c.x) + spin, s = 6.2831853 / segs;
    float u = mod(a, s); u = min(u, s - u) / s * 2.0;
    q = vec2(u * 0.8 * OUT, 0.32 / max(r, 0.015) + travel) + drift;
    shade = smoothstep(0.12, 0.36, r) * (0.85 + 0.15 * smoothstep(1.2, 0.3, r));
  } else if (style == 2) {
    vec2 p = rot(spin * 0.25) * c * OUT * (2.4 - 0.9 * voice - 0.4 * coming);
    vec2 s = vec2(1.0, 1.7320508), h = s * 0.5;
    vec2 a1 = mod(p, s) - h, b1 = mod(p - h, s) - h;
    vec2 g = dot(a1, a1) < dot(b1, b1) ? a1 : b1;
    q = wedge(rot(spin) * g, 6.0) * 1.3 * zoom / OUT + vec2(0.5) + drift;
  } else if (style == 3) {
    vec2 p = rot(spin) * c * 1.7 * zoom;
    for (int i = 0; i < 4; i++) {
      p = abs(p) - vec2(0.32 + 0.08 * sin(time * 0.11 + float(i)), 0.22 + 0.08 * voice);
      p = rot(0.55 + 0.25 * kick * punch + float(i) * 0.3 + 0.05 * segs) * p;
    }
    q = p * 0.9 + vec2(0.5) + drift;
  } else {
    q = wedge(rot(-spin) * c, segs) * zoom + vec2(0.5) + drift;
  }
  q = 1.0 - abs(1.0 - mod(q, 2.0));
  vec3 col = texture(img, q).rgb;
  col *= 1.0 + 0.45 * snap * (0.5 + glow) + 0.25 * kick * punch;
  col *= shade;
  // the cover itself, whole and still, in the middle: a rounded square that breathes with the kick,
  // with a dark rim so the pattern seems to grow out of it
  float R = 0.16 + 0.012 * kick * punch + 0.015 * coming, corner = 0.025;
  vec2 b = abs(c) - vec2(R - corner);
  float box = length(max(b, 0.0)) + min(max(b.x, b.y), 0.0) - corner;
  col *= mix(0.25, 1.0, smoothstep(0.0, 0.045, box));
  vec3 cover = texture(img, c / (2.0 * R) + 0.5).rgb;
  o = vec4(mix(cover, col, smoothstep(-0.002, 0.002, box)), 1.0);
}`;
  const VIS_DUST_FS = `#version 300 es
precision mediump float;
in vec3 vcol; out vec4 o;
void main() { vec2 d = gl_PointCoord - 0.5; float r = dot(d, d); if (r > 0.25) discard; o = vec4(vcol, 0.85 * (1.0 - r * 3.0)); }`;

  function program(gl, vs, fs) {
    const make = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, make(gl.VERTEX_SHADER, vs)); gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ""); u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }
  function glSetup() {
    if (VZ.g) return VZ.g;
    const gl = VZ.gl.getContext("webgl2", { antialias: false, alpha: false });
    if (!gl) throw new Error("no WebGL2");
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const specTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, specTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return VZ.g = { gl, quad, specTex, warp: program(gl, VIS_QUAD_VS, VIS_WARP_FS), dust: program(gl, VIS_DUST_VS, VIS_DUST_FS), kaleido: program(gl, VIS_QUAD_VS, VIS_KALEIDO_FS), img: null, imgOf: null, dustBuf: null, dustOf: null };
  }
  // the cover as a texture with mipmaps (Warp reads blurred levels for its bends and its background)
  function coverTexture(g, img) {
    if (g.imgOf === img) return;
    const gl = g.gl;
    if (g.img) gl.deleteTexture(g.img);
    g.img = gl.createTexture(); g.imgOf = img;
    gl.bindTexture(gl.TEXTURE_2D, g.img);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  // the cover's pixels as particles: [x, y, r, g, b, seed] each
  function dustBuffer(g, img) {
    if (g.dustOf === img) return;
    const n = VIS_DUST_GRID, cv = document.createElement("canvas"); cv.width = cv.height = n;
    const c = cv.getContext("2d", { willReadFrequently: true }); c.drawImage(img, 0, 0, n, n);
    const px = c.getImageData(0, 0, n, n).data, data = new Float32Array(n * n * VIS_DUST_FLOATS);
    for (let i = 0; i < n * n; i++) {
      const x = i % n, y = Math.floor(i / n), r = px[i * 4] / 255, gg = px[i * 4 + 1] / 255, b = px[i * 4 + 2] / 255;
      data.set([(x + 0.5) / n * 2 - 1, 1 - (y + 0.5) / n * 2, r, gg, b, ((i * 2654435761) % 1000) / 1000], i * VIS_DUST_FLOATS);
    }
    const gl = g.gl;
    if (!g.dustBuf) g.dustBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, g.dustBuf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    g.dustOf = img;
  }
  function glScene(scene, W, H, np, d, now, dt = 0) {
    let g;
    try { g = glSetup(); } catch (e) { VZ.scene = "flight"; drawControls(); return; }
    const gl = g.gl, cv = VZ.gl;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    gl.viewport(0, 0, W, H);
    const img = VZ.song.img;
    coverTexture(g, img);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, g.specTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, VIS_BANDS, 1, 0, gl.RED, gl.FLOAT, VZ.spec);
    const [hue] = sliceAt(np.at / (np.len || 1));
    const shared = (pr) => {
      const u = pr.u, set = (k, v) => { if (u[k] != null) gl.uniform1f(u[k], v); };
      set("time", VZ.time); set("bass", VZ.bass); set("mid", VZ.mid); set("high", VZ.high); set("kick", VZ.kick); set("snap", VZ.snap); set("surge", VZ.surge); set("voice", VZ.voice);
      set("punch", d.punch); set("calm", d.calm); set("glow", d.glow); set("grit", d.grit); set("aspect", W / H);
    };
    if (scene === "kaleido") {
      const pr = g.kaleido; gl.useProgram(pr.p); shared(pr);
      VZ.spin += dt * d.speed * (0.04 + 0.6 * VZ.kick * d.punch) * (np.paused ? 0 : 1);
      VZ.travel += dt * d.speed * (0.12 + 0.25 * VZ.level + 1.2 * VZ.kick * d.punch) * (np.paused ? 0 : 1);   // the Tunnel's flight
      gl.uniform1f(pr.u.spin, VZ.spin); gl.uniform1f(pr.u.segs, VZ.surge > 0.3 ? 10 : 6); gl.uniform1f(pr.u.coming, VZ.now.coming);
      gl.uniform1f(pr.u.travel, VZ.travel); gl.uniform1i(pr.u.style, VZ.kal);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, g.img); gl.uniform1i(pr.u.img, 0);
      gl.disable(gl.BLEND); gl.bindBuffer(gl.ARRAY_BUFFER, g.quad);
      const at = gl.getAttribLocation(pr.p, "pos"); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disableVertexAttribArray(at);
      return;
    }
    if (scene === "warp") {
      const pr = g.warp; gl.useProgram(pr.p); shared(pr);
      gl.uniform1f(pr.u.size, 0.86);
      const rip = new Float32Array(VIS_RIPPLES * 4);
      VZ.ripples.forEach((r, i) => rip.set([r.x, r.y, (now - r.t) / 1000, r.s], i * 4));
      gl.uniform4fv(pr.u.rip, rip);
      const t = hslRgb(hue, 0.8, 0.6); gl.uniform3f(pr.u.tint, t[0], t[1], t[2]);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, g.img); gl.uniform1i(pr.u.img, 0);
      gl.disable(gl.BLEND);
      gl.bindBuffer(gl.ARRAY_BUFFER, g.quad);
      const at = gl.getAttribLocation(pr.p, "pos"); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disableVertexAttribArray(at);
      return;
    }
    dustBuffer(g, img);
    const bg = hslRgb(hue, 0.35, 0.04 + 0.03 * (1 - d.dark) + 0.05 * VZ.kick * d.punch);
    gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
    const pr = g.dust; gl.useProgram(pr.p); shared(pr);
    const scale = 0.78;
    gl.uniform1f(pr.u.scale, scale); gl.uniform1f(pr.u.psize, scale * H / VIS_DUST_GRID * 1.05);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.dustBuf);
    const attrs = [["home", 2, 0], ["col", 3, 2], ["seed", 1, 5]].map(([name, size, off]) => {
      const at = gl.getAttribLocation(pr.p, name); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, size, gl.FLOAT, false, VIS_DUST_FLOATS * 4, off * 4); return at; });
    gl.drawArrays(gl.POINTS, 0, VIS_DUST_GRID * VIS_DUST_GRID);
    attrs.forEach(at => gl.disableVertexAttribArray(at));
  }
  function hslRgb(hue, s, l) {
    const k = n => (n + hue / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4)];
  }
  export const visualizerParts = () => VZ;   // for dev/player/visualizer_test.mjs
