// The visualizer: full screen pictures that move with the playing song, opened from the player bar's button (a
// prototype, 2026-12-20). Loaded by js/player.js with import() on the first click and never by main.js, so the app and
// plain playing don't carry it. It adds css/visualizer.css itself.
//
// What it uses: the live sound (Web Audio's analyser on the player's own audio element: started on that first click,
// a one-time cost of about half a second, and from then on the player's sound goes through it), the song's barcode
// (sound_measuring/shape.py: 160 slices of notes, clarity and loudness, so it knows what's coming), its measurements as
// ranks in your library (app_backend/songmeasures.py: tempo, energy, minor/major, acoustic, danceable…) and its cover.
// A "director" turns the measurements into how a scene moves (speed, punch, calm, darkness, grit). Two scenes (keys
// 1-2): Flight (fly over the song's barcode as a landscape in the cover's colours, towards the colour wall of your
// albums drifting past behind the horizon (js/vis-sky.js); the louder parts ahead rise on the horizon) and Dust (the
// cover as particles that swell with the voice and burst on hits, over a still wall of related albums' covers). The
// song's form (js/vis-protos.js) makes both lean in before a rise and flash as it lands.
// Loaded on demand by js/player.js (not by main.js); names from other files come in through the imports.
  import { L, apiReady, h, icon, prefGet, prefSet } from "./core.js";
  import { nowPlaying, playerControls, playerParts, volumeThrough } from "./player.js";
  import { BX, builderData } from "./soundmap.js";
  const VIS_PREF = "phx-visual";                // {scene}
  const VIS_SCENES = [["flight", "Flight"], ["dust", "Dust"]];
  const VIS_BANDS = 64;                         // the live spectrum's steps (vis-listen.js's LISTEN_BANDS)
  const VIS_IDLE_MS = 2500;                     // the controls and the pointer hide after this long without a move
  const VIS_SURGE_FROM = 0.75;                  // level (against the loudest lately) from which the background starts to move
  const VIS_ROWS = 44;                          // Flight's ridgelines
  const VIS_AHEAD_S = [18, 45];                 // Flight looks this far ahead (a quarter of the song, within these)
  const VIS_MAX_PX = 2048;                      // canvases are at most this many pixels across (see frame)
  const VIS_SKY_PX = 4;                         // the wall behind Flight drifts this many px a second (of a 1080 px high screen) at full level
  const VIS_SKY_DIM = [0.48, 0.34];             // its brightness for major and minor songs; a kick lifts it a little
  const VIS_POINTS = 96;                        // points across one ridgeline
  const VIS_DUST_GRID = 128;
  const VIS_DUST_FLOATS = 6;                    // per particle: x, y, r, g, b, seed
  const VIS_DUST_SCALE = 0.78;                  // the particle cover's height, of the screen's
  const VIS_WALL_ROWS = 5;                      // Dust's background: rows of covers on screen
  const VIS_WALL_GAP = 0.04;                    // the gap between them, of a cover
  const VIS_WALL_PX = 1024;                     // the wall is drawn at most this wide and stretched (it's dim and still)
  const VIS_WALL_DIM = 0.26;                    // its brightness; a kick lifts it a little
  const VIS_WALL_FADE_MS = 600;                 // a new wall fades in
  const VIS_NEAR = 15;                          // sound-map neighbours per song counted for "sounds alike"
  const visSaved = (() => { try { return JSON.parse(prefGet(VIS_PREF, "{}")) || {}; } catch (e) { return {}; } })();
  const VZ = {
    box: null, c2: null, gl: null, ctx: null, g: null, raf: 0, idle: 0, scene: VIS_SCENES.some(([k]) => k === visSaved.scene) ? visSaved.scene : "flight",
    ac: null, an: null, ear: null, bins: null, spec: new Float32Array(VIS_BANDS),
    level: 0, surge: 0, kick: 0, snap: 0, voice: 0, frames: 0,
    id: null, song: null, last: 0, time: 0, pr: null, sky: null, form: false, now: { coming: 0, flash: 0 },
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
    import("./vis-sky.js").then(m => { VZ.sky = m; }).catch(() => {});   // without it: the notes' own hues and stars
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
    if (VZ.sky) VZ.sky.forgetSky();   // opened again, the wall starts at the album playing then
    fullscreen(false);
    // the audio stays connected through the analyser: an element given to Web Audio can't be given back
  }
  function fullscreen(on) {
    const api = window.pywebview && window.pywebview.api;
    if (api && api.wall_fullscreen) api.wall_fullscreen(on).catch(() => {});
  }
  function visKey(e) {
    if (!VZ.box) return;
    const act = { t: toggleForm, T: toggleForm, Escape: closeVisualizer, " ": playerControls.toggle, ArrowRight: playerControls.next, ArrowLeft: playerControls.prev }[e.key];
    const pick = VIS_SCENES[+e.key - 1];
    if (act) act(); else if (pick) { VZ.scene = pick[0]; saveVis(); drawControls(); } else return;
    e.preventDefault(); e.stopPropagation(); wake();
  }
  function toggleForm() { VZ.form = !VZ.form; }
  const saveVis = () => prefSet(VIS_PREF, JSON.stringify({ scene: VZ.scene }));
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
  function hear(dt) {
    const sp = VZ.spec;
    VZ.kick *= Math.exp(-dt * 7); VZ.snap *= Math.exp(-dt * 9); VZ.voice *= Math.exp(-dt * 3); VZ.level *= Math.exp(-dt * 3);
    if (!VZ.an || !VZ.ear) { for (let b = 0; b < VIS_BANDS; b++) sp[b] *= Math.exp(-dt * 4); return; }
    VZ.an.getByteFrequencyData(VZ.bins);
    const e = VZ.ear.step(VZ.bins, dt, performance.now());
    for (let b = 0; b < VIS_BANDS; b++) sp[b] = e.spec[b] * e.spec[b];
    VZ.kick = e.kick; VZ.snap = e.snap; VZ.voice = e.voice; VZ.level = e.level;
    VZ.surge = Math.max(0, (e.level - VIS_SURGE_FROM) / (1 - VIS_SURGE_FROM));   // only the loudest stretches (a chorus) move the background
  }

  // ---------- the song: measurements, barcode, cover, and what the director makes of them ----------
  const visSong = id => L.songs.find(s => s.id === id);
  const VIS_KEEP = 12;   // songs whose data stays loaded (reopening, or going back a song, is then instant)
  const visKept = new Map();
  function visLoad(id) {
    const s = visSong(id), al = s && L.albums[s.alb];
    const was = visKept.get(id);
    if (was && was.ready && was.s === s) { VZ.song = was; showSong(was); return; }
    const song = VZ.song = { id, s, al, m: null, strip: null, img: null, pal: null, places: null, d: direct(null), ready: false, took: {} };   // took: ms per part (the test reads it)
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
  // the song's form (js/vis-protos.js), for the lean before a rise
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
      grit: g("flat"),                                                 // distorted sound: rougher ridgelines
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
  // Dust needs the cover: without one it's Flight
  const sceneNow = () => VZ.scene === "dust" && VZ.song && VZ.song.img ? "dust" : "flight";
  function drawControls() {
    if (!VZ.box) return;
    VZ.box.querySelectorAll(".vz-scene").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.scene === VZ.scene)));
    const now = sceneNow(), d = VZ.song && VZ.song.d;
    const name = VIS_SCENES.find(([k]) => k === now)[1];
    const words = d && d.words.length ? d.words.join(", ") : d && !d.measured ? "not measured yet: following the sound only" : "";
    VZ.box.querySelector(".vz-why").textContent = name + (words ? ` · ${words}` : "");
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
    hear(dt);
    const song = VZ.song;
    VZ.now = VZ.pr && song.form ? VZ.pr.formNow(song.form, np.at) : { coming: 0, flash: 0 };
    // a rise coming: the picture leans in for the last seconds, then flashes as it lands
    const lean = 1 + 0.05 * VZ.now.coming - 0.03 * VZ.now.flash;
    VZ.c2.style.transform = VZ.gl.style.transform = lean === 1 ? "" : `scale(${lean})`;
    const glow = Math.max(0.5 * VZ.now.flash, 0.12 * VZ.now.coming);   // a white veil (a CSS filter on a 4K canvas costs whole frames)
    if (VZ.veil.dataset.on !== glow.toFixed(2)) { VZ.veil.dataset.on = glow.toFixed(2); VZ.veil.style.opacity = glow.toFixed(2); }
    // drawn at up to VIS_MAX_PX across and stretched: lines and particles look the same, at a third of the pixels on 4K
    const dpr = Math.min(window.devicePixelRatio || 1, VIS_MAX_PX / innerWidth), W = Math.round(innerWidth * dpr), H = Math.round(innerHeight * dpr);
    const scene = sceneNow();
    VZ.c2.hidden = scene !== "flight"; VZ.gl.hidden = scene === "flight";
    if (scene === "flight") flight(VZ.c2, W, H, np, d);
    else dust(W, H, np, d);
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
    const song = VZ.song, wall = VZ.sky;
    if (wall && song.ready && song.img && !song.pal) { song.pal = wall.paletteOf(song.img); song.places = wall.noteSpread(song.strip); }
    const pal = song.pal, colour = (hue, clar) => pal ? wall.paletteAt(pal, song.places[Math.round(hue / 360 * 255)]) : [hue, 25 + clar * 65, 55];   // no cover: the notes' own hues
    const [noteNow, clarNow] = sliceAt(pos / len), [hueNow, satNow] = colour(noteNow, clarNow);
    const dark = 0.5 + d.dark * 0.5, horizon = H * 0.4;
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, `hsl(${hueNow} ${satNow * 0.6}% ${4 + 4 * (1 - dark)}%)`);
    sky.addColorStop(1, `hsl(${hueNow} ${satNow}% ${14 + 12 * (1 - dark) + VZ.surge * 10}%)`);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, horizon + 1);
    ctx.fillStyle = `hsl(${hueNow} ${satNow * 0.5}% ${3 + 3 * (1 - dark)}%)`; ctx.fillRect(0, horizon, W, H - horizon);
    const dim = VIS_SKY_DIM[0] + (VIS_SKY_DIM[1] - VIS_SKY_DIM[0]) * d.dark + 0.06 * VZ.kick * d.punch;
    if (!(wall && wall.drawSky(ctx, W, horizon, VZ.time * VIS_SKY_PX * H / 1080, dim, song.al)) && d.dark > 0.5) stars(ctx, W, horizon, d);   // stars until the wall is there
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
      const [lineHue, lineSat, lineLight] = colour(hue, clar);   // the cover's colour for this note; louder = lighter
      ctx.strokeStyle = `hsla(${lineHue} ${lineSat}% ${lineLight - 15 + loud * 38 + near * VZ.kick * 15}% / ${0.25 + 0.75 * fade})`;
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

  // ---------- Dust: the cover as particles, through WebGL ----------
  // The cover as particles that swell out from the middle with the voice, burst on each kick, flare with snares and
  // hats, and drift in currents that grow as the song builds and stop in quiet parts.
  const VIS_DUST_VS = `#version 300 es
in vec2 home; in vec3 col; in float seed;
uniform float time, kick, snap, surge, voice, punch, aspect, scale, psize;
out vec3 vcol;
void main() {
  vec2 p = home;
  vec2 flow = vec2(sin(p.y * 6.1 + time * 1.3 + seed * 6.28), cos(p.x * 5.3 - time * 1.1 + seed * 3.1));
  p += home * voice * 0.08 * punch + flow * voice * 0.01;
  p += home * kick * (0.12 + 0.12 * fract(seed * 7.13)) * punch + flow * kick * 0.02;
  p += flow * snap * 0.03 * fract(seed * 3.7);
  p += flow * 0.03 * surge;
  p *= scale;
  gl_Position = vec4(p.x / aspect, p.y, 0.0, 1.0);
  gl_PointSize = psize * (0.9 + voice * 0.3 + kick * 0.5 * punch + snap * 0.6);
  vcol = col * (0.9 + voice * 0.2 + kick * 0.3 + snap * 0.4);
}`;
  const VIS_DUST_FS = `#version 300 es
precision mediump float;
in vec3 vcol; out vec4 o;
void main() { vec2 d = gl_PointCoord - 0.5; float r = dot(d, d); if (r > 0.25) discard; o = vec4(vcol, 0.85 * (1.0 - r * 3.0)); }`;
  // the wall behind it: one screen-sized picture, dimmed, darker still under the particle cover so it stays clear
  const VIS_WALL_VS = `#version 300 es
in vec2 pos; out vec2 uv0;
void main() { uv0 = pos * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;
  const VIS_WALL_FS = `#version 300 es
precision mediump float;
in vec2 uv0; out vec4 o;
uniform sampler2D wall;
uniform float dim, aspect, half_;
void main() {
  vec2 q = abs((uv0 - 0.5) * vec2(aspect, 1.0));
  float out_ = smoothstep(0.0, 0.2, max(q.x, q.y) - half_);
  o = vec4(texture(wall, uv0).rgb * dim * mix(0.3, 1.0, out_), 1.0);
}`;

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
    return VZ.g = { gl, quad, dust: program(gl, VIS_DUST_VS, VIS_DUST_FS), wall: program(gl, VIS_WALL_VS, VIS_WALL_FS), dustBuf: null, dustOf: null,
      wallTex: null, wallKey: null, wallCv: null, wallDirty: false, wallAt: 0, wallAlbs: [] };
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
  function dust(W, H, np, d) {
    let g;
    try { g = glSetup(); } catch (e) { VZ.scene = "flight"; drawControls(); return; }
    const gl = g.gl, cv = VZ.gl, img = VZ.song.img;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    gl.viewport(0, 0, W, H);
    const [hue] = sliceAt(np.at / (np.len || 1));
    dustBuffer(g, img);
    const bg = hslRgb(hue, 0.35, 0.04 + 0.03 * (1 - d.dark) + 0.05 * VZ.kick * d.punch);
    gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
    drawWall(g, W, H, d);
    const pr = g.dust; gl.useProgram(pr.p);
    for (const [k, v] of [["time", VZ.time], ["kick", VZ.kick], ["snap", VZ.snap], ["surge", VZ.surge], ["voice", VZ.voice],
      ["punch", d.punch], ["aspect", W / H]]) gl.uniform1f(pr.u[k], v);
    const scale = VIS_DUST_SCALE;
    gl.uniform1f(pr.u.scale, scale); gl.uniform1f(pr.u.psize, scale * H / VIS_DUST_GRID * 1.05);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.dustBuf);
    const attrs = [["home", 2, 0], ["col", 3, 2], ["seed", 1, 5]].map(([name, size, off]) => {
      const at = gl.getAttribLocation(pr.p, name); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, size, gl.FLOAT, false, VIS_DUST_FLOATS * 4, off * 4); return at; });
    gl.drawArrays(gl.POINTS, 0, VIS_DUST_GRID * VIS_DUST_GRID);
    attrs.forEach(at => gl.disableVertexAttribArray(at));
  }

  // ---------- Dust's wall: albums related to the one playing ----------
  // Most related first: the queue's albums in play order (a playlist shows its own albums), then, for the queue's first
  // album, the same artist's other albums, albums that sound alike (the sound map's neighbours of its songs) and the
  // same genre, nearest year first. A queue of one album leaves that album out (it's the particles). Only albums with
  // a cover; fewer than the wall's places repeat; none = the plain dark background. One wall per queue, so it holds
  // still from song to song.
  let visById = null, visByIdOf = null;
  const songIndex = id => {
    if (visByIdOf !== L) { visById = new Map(L.songs.map((s, i) => [s.id, i])); visByIdOf = L; }
    return visById.get(id);
  };
  function queueAlbums() {
    const { PB } = playerParts(), out = [], seen = new Set();
    for (const i of PB.order) { const k = songIndex(PB.ids[i]); const a = k != null ? L.songs[k].alb : null; if (a != null && !seen.has(a)) { seen.add(a); out.push(a); } }
    if (!out.length && VZ.song && VZ.song.s) out.push(VZ.song.s.alb);
    return out;
  }
  function relatedAlbums(n) {
    const queue = queueAlbums(), alb = queue[0], cur = L.albums[alb], out = [], seen = new Set(queue.length === 1 ? [alb] : []);
    const add = a => { const al = L.albums[a]; if (out.length < n && al && al.cover && !seen.has(a)) { seen.add(a); out.push(a); } };
    if (queue.length > 1) queue.forEach(add);
    if (!cur) return out;
    L.albums.forEach(al => { if (al.artist === cur.artist) add(al.id); });
    if (BX.readyFor === L) {
      const score = new Map();
      for (const i of cur.songs) {
        const m = BX.byId.get(L.songs[i].id);
        if (m) m.nb.slice(0, VIS_NEAR).forEach(j => { const o = BX.S[j]; if (o && o.alb !== alb) score.set(o.alb, (score.get(o.alb) || 0) + 1); });
      }
      [...score].map(([a, v]) => [a, v / Math.sqrt(L.albums[a].songs.length)]).sort((x, y) => y[1] - x[1]).forEach(([a]) => add(a));
    }
    if (cur.genre) L.albums.filter(al => al.genre === cur.genre && !seen.has(al.id))
      .sort((x, y) => Math.abs((x.year || 0) - (cur.year || 0)) - Math.abs((y.year || 0) - (cur.year || 0))).forEach(al => add(al.id));
    return out;
  }
  // The wall's places, nearest the middle first, leaving out those the particle cover hides
  function wallPlaces(cw, ch) {
    const tile = ch / VIS_WALL_ROWS, cols = Math.ceil(cw / tile) + 1, x0 = (cw - cols * tile) / 2, half = ch * VIS_DUST_SCALE / 2;
    const places = [];
    for (let r = 0; r < VIS_WALL_ROWS; r++) for (let c = 0; c < cols; c++) {
      const x = x0 + c * tile, y = r * tile, cx = x + tile / 2 - cw / 2, cy = y + tile / 2 - ch / 2;
      const hidden = Math.abs(cx) + tile / 2 <= half + 1 && Math.abs(cy) + tile / 2 <= half + 1;
      if (!hidden) places.push({ x, y, tile, d: Math.hypot(cx, cy) });
    }
    return places.sort((a, b) => a.d - b.d);
  }
  // Drawn into a small canvas as the covers load, then handed to WebGL as one texture
  function buildWall(g, W, H) {
    const { PB } = playerParts(), ids = PB.ids, ord = PB.order;
    const key = `${ids.length}|${ids[ord[0]]}|${ids[ord[ord.length - 1]]}|${W}x${H}|${BX.readyFor === L}`;
    if (g.wallKey === key) return;
    g.wallKey = key;
    if (BX.readyFor !== L) builderData().then(() => { if (VZ.g) VZ.g.wallKey = null; }, () => {});   // sounds-alike once the map is in
    const k = Math.min(1, VIS_WALL_PX / W), cw = Math.round(W * k), ch = Math.round(H * k);
    const places = wallPlaces(cw, ch), albs = relatedAlbums(places.length);
    const cv = g.wallCv = document.createElement("canvas"); cv.width = cw; cv.height = ch;
    const ctx = cv.getContext("2d", { alpha: false });
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, cw, ch);
    const before = new Set(g.wallAlbs), same = albs.filter(a => before.has(a)).length * 2 >= albs.length;   // mostly the same albums (a resize, the map coming in, a song added): no fade again
    g.wallAlbs = albs; g.wallDirty = !!albs.length;
    if (!same) g.wallAt = 0;
    if (!albs.length) return;
    const pics = new Map();
    places.forEach((p, i) => {
      const a = albs[i % albs.length];
      let img = pics.get(a);
      if (!img) { img = new Image(); img.decoding = "async"; img.src = L.albums[a].cover; pics.set(a, img); }
      const draw = () => {
        if (g.wallCv !== cv) return;   // a newer wall
        const gap = p.tile * VIS_WALL_GAP, side = p.tile - gap, sw = img.naturalWidth, sh = img.naturalHeight, m = Math.min(sw, sh);
        ctx.drawImage(img, (sw - m) / 2, (sh - m) / 2, m, m, p.x + gap / 2, p.y + gap / 2, side, side);
        g.wallDirty = true;
      };
      if (img.complete && img.naturalWidth) draw(); else img.addEventListener("load", draw, { once: true });
    });
  }
  function drawWall(g, W, H, d) {
    buildWall(g, W, H);
    if (!g.wallAlbs.length) return;
    const gl = g.gl;
    gl.activeTexture(gl.TEXTURE0);
    if (g.wallDirty) {
      if (!g.wallTex) {
        g.wallTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, g.wallTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      gl.bindTexture(gl.TEXTURE_2D, g.wallTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, g.wallCv);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      g.wallDirty = false;
      if (!g.wallAt) g.wallAt = performance.now();
    }
    if (!g.wallAt) return;   // nothing loaded yet
    const pr = g.wall, fade = Math.min(1, (performance.now() - g.wallAt) / VIS_WALL_FADE_MS);
    gl.useProgram(pr.p); gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, g.wallTex); gl.uniform1i(pr.u.wall, 0);
    gl.uniform1f(pr.u.dim, (VIS_WALL_DIM + 0.1 * VZ.kick * d.punch) * fade);
    gl.uniform1f(pr.u.aspect, W / H); gl.uniform1f(pr.u.half_, VIS_DUST_SCALE / 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.quad);
    const at = gl.getAttribLocation(pr.p, "pos"); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disableVertexAttribArray(at);
  }
  function hslRgb(hue, s, l) {
    const k = n => (n + hue / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4)];
  }
  export const visualizerParts = () => VZ;   // for dev/player/visualizer_test.mjs
