// The built-in player: the now-playing bar at the bottom of the window, its queue, and hover to hear. Loaded by
// js/play.js with import() on the first Play or hover (main.js doesn't import it: the app starts as fast as without
// it), with css/player.css added at the same time. Songs come from the app's own server by library id
// (app_backend/songaudio.py: /song/<key>/<id> answers range requests, so starting and seeking are a local file read;
// formats the window can't play arrive as FLAC made while they play, and a seek asks again with ?t=). ReplayGain is
// applied through the audio element's own volume, capped by the song's peak (not Web Audio: starting its engine took
// about half a second on the first Play). Closing the window stops the music. Plan: dev/player/PLAN.md.
// Loaded on demand by js/play.js (not by main.js); names from other files come in through the imports.
  import { $, L, apiReady, artistOf, cover, errText, h, icon, plural, prefGet, prefSet, toast } from "./core.js";
  import { go } from "./router.js";
  import { paintShapes } from "./shapes.js";
  import { playerKey, setHearing, setPlayingNow } from "./play.js";
  const HEAR_REST_MS = 250;     // a song starts after the pointer rests this long, so sweeping across a map stays quiet
  const HEAR_LOAD_MS = 100;     // ...and its sound is asked for after this long (not for every dot crossed)
  const HEAR_FADE_MS = 150;     // hover previews fade in and out
  const FADE_STEP_MS = 15;
  const PREV_RESTARTS_S = 3;    // Previous after this much of a song starts it again instead
  const SEEK_STEP_S = 5;        // arrow keys on the scrubber
  const DEFAULT_GAIN_DB = -7;   // a song without ReplayGain: about the median of measured songs (live library 2026-12-20)
  const UNHEARD_AT = 0.5;       // a song without a measured liveliest part is heard from its middle
  const MAX_SKIPS_IN_A_ROW = 5; // songs that won't play are skipped, but not forever
  const PREFS = "phx-player";   // {vol, shuffle, repeat, small}
  const savedPrefs = (() => { try { return JSON.parse(prefGet(PREFS, "{}")) || {}; } catch (e) { return {}; } })();
  const PB = {
    key: null, el: null, bar: null, out: null,
    ids: [], order: [], pos: -1, song: null,   // song: {id, info, offset}; info from /info, offset = where a converted song's stream began
    vol: typeof savedPrefs.vol === "number" ? Math.min(1, Math.max(0, savedPrefs.vol)) : 0.8,
    shuffle: !!savedPrefs.shuffle, repeat: ["off", "all", "one"].includes(savedPrefs.repeat) ? savedPrefs.repeat : "off", small: !!savedPrefs.small,
    skips: 0, byId: null, byIdOf: null, playingAt: 0,   // when sound last started (the speed test reads it)
  };
  const HEAR = { el: null, id: null, timer: 0, load: 0, resume: false, playing: false, fade: 0 };
  const keepPrefs = () => prefSet(PREFS, JSON.stringify({ vol: PB.vol, shuffle: PB.shuffle, repeat: PB.repeat, small: PB.small }));
  const keyReady = playerKey ? Promise.resolve(PB.key = playerKey)   // normally sent with the settings at start
    : apiReady.then(() => window.pywebview.api.player_key()).then(k => { PB.key = k; return k; });
  const songUrl = (id, t) => `song/${PB.key}/${id}` + (t ? `?t=${t.toFixed(2)}` : "");
  const songInfo = id => fetch(`song/${PB.key}/${id}/info`).then(r => r.ok ? r.json() : null).catch(() => null);
  // The bar's height as --pb-h (it wraps to two lines on narrow windows), so pages sized to the window leave room for
  // it; and a resize event whenever it changes, so pages that size themselves in script (Explore's panes, the
  // Builder's one-screen view) lay out again.
  let barWatch = null;
  function barRoom(bar) {
    if (barWatch) { barWatch.disconnect(); barWatch = null; }
    const set = px => {
      const v = `${Math.round(px)}px`, root = document.documentElement.style;
      if (root.getPropertyValue("--pb-h") === v) return;
      root.setProperty("--pb-h", v);
      dispatchEvent(new Event("resize"));
    };
    if (!bar) { set(0); return; }
    barWatch = new ResizeObserver(() => set(bar.offsetHeight));
    barWatch.observe(bar);
    set(bar.offsetHeight);
  }
  function songOf(id) {
    if (PB.byIdOf !== L) { PB.byId = new Map(L.songs.map(s => [s.id, s])); PB.byIdOf = L; }
    return PB.byId.get(id);
  }
  // how loud a song plays (0-1, the element's volume): its ReplayGain (or the default) and the volume slider, never
  // above what keeps its peak from clipping. A rare quiet song's boost past full volume is lost.
  function loudness(info) {
    const db = info && typeof info.gain === "number" ? info.gain : DEFAULT_GAIN_DB;
    const f = Math.pow(10, db / 20);
    return Math.min(1, (info && info.peak > 0 ? Math.min(f, 1 / info.peak) : f) * PB.vol * PB.vol);
  }

  // ---------- sound ----------
  function audio() {
    if (PB.el) return;
    PB.el = new Audio(); PB.el.preload = "auto";
    HEAR.el = new Audio(); HEAR.el.preload = "auto";
    PB.el.addEventListener("ended", () => next(true));
    PB.el.addEventListener("error", failed);
    PB.el.addEventListener("playing", () => { PB.skips = 0; PB.playingAt = performance.now(); tellPlaying(); drawState(); });
    PB.el.addEventListener("pause", () => { tellPlaying(); drawState(); });
    PB.el.addEventListener("timeupdate", drawTime);
    window.addEventListener("keydown", onKey);
  }
  // the volume: the element's own, or, once the visualizer listens (PB.out, a Web Audio gain after its analyser), that
  // gain with the element at full, so the analyser hears the song the same at any volume
  const setGain = () => {
    if (!PB.el) return;
    const v = loudness(PB.song && PB.song.info);
    if (PB.out) { PB.el.volume = 1; PB.out.gain.value = v; } else PB.el.volume = v;
  };
  const position = () => PB.song ? PB.song.offset + (PB.el.currentTime || 0) : 0;
  const duration = () => {
    const s = PB.song; if (!s) return 0;
    if (s.info && s.info.len) return s.info.len;
    const d = PB.el.duration; return isFinite(d) ? d : (songOf(s.id) || {}).len || 0;
  };
  function loadSong(id, autoplay = true) {
    audio();
    const song = PB.song = { id, info: null, offset: 0 };
    PB.el.src = songUrl(id); setGain();
    if (autoplay) PB.el.play().catch(() => {});
    songInfo(id).then(info => { if (PB.song === song) { song.info = info; setGain(); drawTime(); } });
    drawSong(); media(); markNow(id); tellPlaying();
  }
  const tellPlaying = () => setPlayingNow(PB.song && !PB.el.paused ? PB.song.id : null);
  // the song playing now stands out in any list showing it: one style rule, swapped per song, so no list redraws
  function markNow(id) {
    let st = $("pbNow");
    if (!st) { st = h("style", { id: "pbNow" }); document.head.append(st); }
    st.textContent = id == null ? "" : `tr[data-song="${id}"] td, .ex-track[data-song="${id}"], .np-sug[data-hear="${id}"] b, .np-dec[data-hear="${id}"] b { color: var(--accent); }`;
  }
  function seek(t) {
    const s = PB.song; if (!s) return;
    t = Math.max(0, Math.min(t, Math.max(0, duration() - 0.5)));
    if (s.info && s.info.conv) {   // a stream made as it plays can't jump: ask again from there
      const was = !PB.el.paused; s.offset = t; PB.el.src = songUrl(s.id, t); if (was) PB.el.play().catch(() => {});
    } else PB.el.currentTime = t;
    drawTime();
  }
  function failed() {
    if (!PB.song) return;
    const s = songOf(PB.song.id);
    PB.skips++;
    if (PB.skips > Math.min(MAX_SKIPS_IN_A_ROW, PB.order.length)) { toast("Couldn't play these songs: their files may have moved"); PB.el.pause(); drawState(); return; }
    toast(`Couldn't play ${s ? s.t : "a song"} (its file may have moved), so it was skipped`);
    next(true);
  }

  // ---------- the queue ----------
  const shuffled = a => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
  // play order: every song once; with shuffle on, at's song first (when asked for) and the rest in a random order
  function makeOrder(at, keepFirst) {
    const all = PB.ids.map((_, i) => i);
    if (!PB.shuffle) return all;
    return keepFirst ? [at, ...shuffled(all.filter(i => i !== at))] : shuffled(all);
  }
  export function playIds(ids, at = 0) {
    if (!PB.key) { keyReady.then(() => playIds(ids, at), e => toast(`Couldn't start the player (${errText(e)})`)); return; }
    PB.ids = ids.slice(); PB.skips = 0;
    at = Math.min(Math.max(0, at | 0), ids.length - 1);
    PB.order = makeOrder(at, at > 0 || ids.length === 1);
    PB.pos = PB.shuffle ? 0 : at;
    showBar();
    loadSong(PB.ids[PB.order[PB.pos]]);
  }
  export function enqueue(ids, soon) {
    if (!PB.song) { playIds(ids); return; }
    const first = PB.ids.length;
    PB.ids.push(...ids);
    const added = ids.map((_, i) => first + i);
    if (soon) PB.order.splice(PB.pos + 1, 0, ...added); else PB.order.push(...(PB.shuffle ? shuffled(added) : added));
    drawQueue();
    toast(soon ? `${plural(ids.length, "song")} playing next` : `${plural(ids.length, "song")} added to the queue`);
  }
  // songs that left the library (deleted, a duplicate removed) leave the queue; when the one playing did, the next
  // one starts. gone(id) says which
  export function dropQueued(gone) {
    if (!PB.song || !PB.ids.some(gone)) return;
    const lost = gone(PB.song.id), playing = !PB.el.paused;
    const kept = PB.ids.map((_, i) => i).filter(i => !gone(PB.ids[i])), place = new Map(kept.map((i, k) => [i, k]));
    const before = PB.order.slice(0, PB.pos).filter(i => place.has(i)).length;
    PB.order = PB.order.filter(i => place.has(i)).map(i => place.get(i));
    PB.ids = kept.map(i => PB.ids[i]);
    if (lost && before >= PB.order.length) { stop(); return; }   // nothing left to play after it
    PB.pos = before;
    if (lost) loadSong(PB.ids[PB.order[PB.pos]], playing); else drawQueue();
  }
  function next(auto = false) {
    if (!PB.order.length) return;
    if (auto && PB.repeat === "one" && PB.skips === 0) { seek(0); PB.el.play().catch(() => {}); return; }
    if (PB.pos + 1 >= PB.order.length) {
      if (PB.repeat === "off" && auto) { PB.el.pause(); seek(0); drawState(); return; }   // the end: ready to play again
      PB.order = makeOrder(0, false); PB.pos = 0;
    } else PB.pos++;
    loadSong(PB.ids[PB.order[PB.pos]]);
    drawQueue();
  }
  function prev() {
    if (position() > PREV_RESTARTS_S || PB.pos <= 0) { seek(0); return; }
    PB.pos--; loadSong(PB.ids[PB.order[PB.pos]]); drawQueue();
  }
  function toggle() {
    if (!PB.song) return;
    if (PB.el.paused) { audio(); PB.el.play().catch(() => {}); } else PB.el.pause();
  }
  export function stop() {
    unpeek();
    if (PB.el) { PB.el.pause(); PB.el.removeAttribute("src"); PB.el.load(); }
    PB.song = null; setPlayingNow(null); PB.ids = []; PB.order = []; PB.pos = -1;
    if (PB.bar) { PB.bar.remove(); PB.bar = null; }
    document.body.classList.remove("has-player");
    barRoom(null);
    if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
    markNow(null);
  }

  // ---------- hover to hear ----------
  // It plays once the pointer has rested HEAR_REST_MS, from its liveliest part (sound_measuring's shape: the loudest
  // fifth), pausing the bar's song until the pointer leaves. The sound is asked for once the pointer has stayed
  // HEAR_LOAD_MS, from where it will play (#t=): sweeping across a map read the start of every song it crossed.
  const startAt = (i, s) => ((i && i.len) || (s && s.len) || 0) * (i && typeof i.lively === "number" ? i.lively : UNHEARD_AT);
  export function peek(id) {
    if (!PB.key) { keyReady.then(() => { if (HEAR.id === null) peek(id); }, () => {}); return; }
    audio();
    clearTimeout(HEAR.timer); clearTimeout(HEAR.load);
    HEAR.id = id;
    const s = songOf(id), arrived = performance.now(), info = songInfo(id);
    const rest = new Promise(r => { HEAR.timer = setTimeout(r, HEAR_REST_MS); });
    const loaded = info.then(i => new Promise(r => {
      HEAR.load = setTimeout(() => {
        if (HEAR.id === id) { const at = startAt(i, s); HEAR.el.src = i && i.conv ? songUrl(id, at) : `${songUrl(id)}#t=${at.toFixed(2)}`; }
        r(i);
      }, Math.max(0, HEAR_LOAD_MS - (performance.now() - arrived)));
    }));
    Promise.all([loaded, rest]).then(([i]) => {
      if (HEAR.id !== id) return;
      if (PB.el && !PB.el.paused) { HEAR.resume = true; PB.el.pause(); }
      HEAR.playing = true;
      fadeHear(0, loudness(i));
      HEAR.el.play().then(() => { if (HEAR.id === id) setHearing(id); }, () => {});
    });
  }
  // the preview's volume from one level to another over HEAR_FADE_MS (a new fade replaces one under way)
  function fadeHear(from, to, then) {
    clearTimeout(HEAR.fade);
    const t0 = performance.now();
    const step = now => {
      const k = Math.min(1, (now - t0) / HEAR_FADE_MS);
      HEAR.el.volume = Math.max(0, Math.min(1, from + (to - from) * k));
      if (k < 1) HEAR.fade = setTimeout(() => step(performance.now()), FADE_STEP_MS); else if (then) then();
    };
    HEAR.el.volume = Math.max(0, Math.min(1, from));
    HEAR.fade = setTimeout(() => step(performance.now()), FADE_STEP_MS);   // a timer, not frames: they stop while minimised
  }
  // let go of the preview's file, so it doesn't hold one of the window's connections (or keep reading) while unheard
  const dropHear = () => { if (HEAR.id === null) { HEAR.el.pause(); HEAR.el.removeAttribute("src"); HEAR.el.load(); } };
  export function unpeek() {
    clearTimeout(HEAR.timer); clearTimeout(HEAR.load);
    HEAR.id = null;
    setHearing(null);
    if (!HEAR.el) return;
    if (HEAR.playing) {
      HEAR.playing = false;
      fadeHear(HEAR.el.volume, 0, dropHear);
    } else dropHear();
    if (HEAR.resume) { HEAR.resume = false; if (PB.song) PB.el.play().catch(() => {}); }
  }

  // ---------- the bar ----------
  const fmt = t => { t = Math.max(0, Math.floor(t || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
  const btn = (cls, label, ico, onclick) => h("button", { type: "button", class: "pb-btn " + cls, title: label, "aria-label": label, onclick }, icon(ico));
  // css/player.css, added once; settles when its rules are in. Until then the bar stays hidden (the song plays
  // already): without them it showed as one cover filling the window
  let stylesIn = null;
  function playerStyles() {
    return stylesIn || (stylesIn = new Promise(done => {
      const link = h("link", { rel: "stylesheet", href: "css/player.css" });
      link.addEventListener("load", done); link.addEventListener("error", done);   // an unstyled bar beats none
      document.head.append(link);
    }));
  }
  function showBar() {
    if (PB.bar) return;
    const styled = playerStyles();
    const seekBar = h("div", { class: "pb-seek", role: "slider", tabindex: "0", "aria-label": "Position in the song",
      "aria-valuemin": "0", onkeydown: e => {
        const step = { ArrowRight: SEEK_STEP_S, ArrowLeft: -SEEK_STEP_S }[e.key];
        if (step) { e.preventDefault(); e.stopPropagation(); seek(position() + step); }
      } },
      h("canvas", { class: "shape", width: 1, height: 1, "aria-hidden": "true" }), h("div", { class: "pb-fill" }), h("div", { class: "pb-head" }));
    seekBar.addEventListener("pointerdown", e => {
      const at = ev => { const r = seekBar.getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * duration(); };
      seekBar.setPointerCapture(e.pointerId);
      const move = ev => { seekBar.style.setProperty("--at", at(ev) / (duration() || 1)); };
      const up = ev => { seekBar.removeEventListener("pointermove", move); seekBar.removeEventListener("pointerup", up); seekBar.classList.remove("drag"); seek(at(ev)); };
      seekBar.classList.add("drag"); move(e);
      seekBar.addEventListener("pointermove", move); seekBar.addEventListener("pointerup", up);
    });
    const vol = h("input", { type: "range", class: "pb-vol", min: 0, max: 1, step: 0.01, value: PB.vol, "aria-label": "Volume",
      oninput: e => { PB.vol = +e.target.value; setGain(); }, onchange: keepPrefs });
    PB.bar = h("div", { class: "pb" + (PB.small ? " small" : ""), id: "playerBar", hidden: true, role: "region", "aria-label": "Now playing" },
      h("div", { class: "pb-now" }, h("span", { class: "pb-art" }), h("div", { class: "pb-txt" }, h("b", { class: "pb-t" }), h("span", { class: "pb-a" }))),
      h("div", { class: "pb-mid" },
        h("div", { class: "pb-btns" },
          btn("pb-shuffle", "Shuffle", "shuffle", () => { PB.shuffle = !PB.shuffle; reorder(); keepPrefs(); drawState(); }),
          btn("pb-prev", "Previous", "prev", prev),
          btn("pb-play", "Play", "play", toggle),
          btn("pb-next", "Next", "next", () => next(false)),
          btn("pb-repeat", "Repeat", "repeat", () => { PB.repeat = { off: "all", all: "one", one: "off" }[PB.repeat]; keepPrefs(); drawState(); })),
        h("div", { class: "pb-time" }, h("span", { class: "pb-pos" }, "0:00"), seekBar, h("span", { class: "pb-len" }, "0:00"))),
      h("div", { class: "pb-side" },
        btn("pb-vis", "Visualizer", "vis", openVis),
        btn("pb-queue", "Queue", "list", () => { const q = $("pbQueue"); if (q) q.remove(); else openQueue(); }),
        h("span", { class: "pb-volbox" }, icon("sound"), vol),
        btn("pb-small", "Smaller", "chevron", () => { PB.small = !PB.small; PB.bar.classList.toggle("small", PB.small); keepPrefs(); drawState(); }),
        btn("pb-close", "Stop and close the player", "x", stop)));
    document.querySelector(".main").append(PB.bar);
    document.body.classList.add("has-player");
    drawState();
    const bar = PB.bar;
    styled.then(() => { bar.hidden = false; if (PB.bar === bar) barRoom(bar); });
  }
  // shuffle switched: the songs after the current one get the new order
  function reorder() {
    if (!PB.song) return;
    const cur = PB.order[PB.pos], rest = PB.order.filter((_, i) => i !== PB.pos);
    PB.order = [cur, ...(PB.shuffle ? shuffled(rest) : rest.sort((a, b) => a - b))];
    PB.pos = 0;
    drawQueue();
  }
  function drawSong() {
    if (!PB.bar || !PB.song) return;
    const s = songOf(PB.song.id), al = s && L.albums[s.alb], a = s && artistOf(s.a);
    const t = PB.bar.querySelector(".pb-t"), by = PB.bar.querySelector(".pb-a");
    // the links look the song up again when clicked: a download reloads the library and renumbers albums and artists
    const id = PB.song.id, open = where => e => { e.preventDefault(); const x = songOf(id), y = x && where(x); if (y) go(y); };
    PB.bar.querySelector(".pb-art").replaceChildren(al ? h("a", { href: "#album-" + al.id, title: `Open ${al.name}`, "aria-label": `Open ${al.name}`,
      onclick: open(x => L.albums[x.alb] && "album-" + L.albums[x.alb].id) }, cover(al, "art")) : "");
    t.replaceChildren(s ? (al ? h("a", { href: "#album-" + al.id, title: s.t, onclick: open(x => L.albums[x.alb] && "album-" + L.albums[x.alb].id) }, s.t) : s.t) : "");
    by.replaceChildren(s ? (a ? h("a", { href: "#artist-" + a.id, onclick: open(x => artistOf(x.a) && "artist-" + artistOf(x.a).id) }, s.a) : s.a || "") : "");
    const strip = PB.bar.querySelector(".pb-seek canvas");
    strip.classList.remove("on"); strip.dataset.shape = PB.song.id; strip.width = 1;
    paintShapes(PB.bar.querySelector(".pb-seek"));
    drawTime(); drawQueue();
  }
  function drawState() {
    if (!PB.bar) return;
    const playing = PB.el && !PB.el.paused;
    const p = PB.bar.querySelector(".pb-play");
    p.replaceChildren(icon(playing ? "pause" : "play")); p.title = playing ? "Pause" : "Play"; p.setAttribute("aria-label", p.title);
    PB.bar.querySelector(".pb-shuffle").setAttribute("aria-pressed", String(PB.shuffle));
    const r = PB.bar.querySelector(".pb-repeat");
    r.setAttribute("aria-pressed", String(PB.repeat !== "off")); r.classList.toggle("one", PB.repeat === "one");
    r.title = { off: "Repeat: off", all: "Repeat: the whole queue", one: "Repeat: this song" }[PB.repeat]; r.setAttribute("aria-label", r.title);
    const sm = PB.bar.querySelector(".pb-small"); sm.title = PB.small ? "Bigger" : "Smaller"; sm.setAttribute("aria-label", sm.title);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  }
  function drawTime() {
    if (!PB.bar) return;
    const d = duration(), p = position(), seekBar = PB.bar.querySelector(".pb-seek");
    PB.bar.querySelector(".pb-pos").textContent = fmt(p);
    PB.bar.querySelector(".pb-len").textContent = fmt(d);
    if (!seekBar.classList.contains("drag")) seekBar.style.setProperty("--at", d ? Math.min(1, p / d) : 0);
    seekBar.setAttribute("aria-valuemax", String(Math.round(d))); seekBar.setAttribute("aria-valuenow", String(Math.round(p)));
    seekBar.setAttribute("aria-valuetext", `${fmt(p)} of ${fmt(d)}`);
  }
  function openQueue() {
    const box = h("div", { class: "pb-queue-box", id: "pbQueue", role: "dialog", "aria-label": "Queue" });
    PB.bar.append(box);
    drawQueue();
  }
  function drawQueue() {
    const box = $("pbQueue"); if (!box) return;
    const rows = PB.order.slice(PB.pos).map((i, k) => {
      const s = songOf(PB.ids[i]);
      return h("li", { class: k === 0 ? "cur" : "" },
        h("button", { type: "button", class: "pb-qsong", onclick: () => { PB.pos += k; loadSong(PB.ids[i]); } },
          h("b", {}, s ? s.t : "A song no longer in the library"), h("span", {}, s ? s.a : "")),
        k ? h("button", { type: "button", class: "pb-btn", title: "Take out of the queue", "aria-label": "Take out of the queue",
          onclick: () => { PB.order.splice(PB.pos + k, 1); drawQueue(); } }, icon("x")) : "");
    });
    box.replaceChildren(h("div", { class: "pb-qhead" }, h("b", {}, "Queue"), h("span", { class: "note" }, plural(PB.order.length - PB.pos, "song")),
      h("button", { type: "button", class: "btn small ghost", onclick: () => { PB.order.splice(PB.pos + 1); drawQueue(); } }, "Clear")),
      h("ol", {}, rows));
  }

  // ---------- keys and Windows' media controls ----------
  function onKey(e) {
    if (!PB.bar || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key !== " ") return;   // media keys come through the Media Session below
    const t = e.target;
    // a bar button keeps the focus after a click: Space then means play/pause, not "press Next again"
    if (t.closest && t.closest(".pb button") && !t.closest(".pb-play, .pb-queue-box")) { e.preventDefault(); toggle(); return; }
    if (t.closest && t.closest("input, textarea, select, button, a, [contenteditable], [role=slider], .sheet-back")) return;
    if (document.querySelector(".sheet-back")) return;
    e.preventDefault(); toggle();
  }
  function media() {
    if (!("mediaSession" in navigator) || !PB.song) return;
    const s = songOf(PB.song.id), al = s && L.albums[s.alb];
    navigator.mediaSession.metadata = new MediaMetadata({ title: s ? s.t : "", artist: s ? s.a : "", album: s ? s.al : "",
      artwork: al && al.art ? [{ src: new URL(`art/${al.art}/m.jpg`, location.href).href, sizes: "480x480", type: "image/jpeg" }] : [] });
    const set = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch (e) { /* not offered here */ } };
    set("play", toggle); set("pause", toggle); set("previoustrack", prev); set("nexttrack", () => next(false));
    set("seekto", d => seek(d.seekTime));
  }
  // for the window tests (dev/player/player_test.mjs): the player's state, read-only by convention
  export const playerParts = () => ({ PB, HEAR });
  // ---------- the visualizer ----------
  // its own file, loaded on the first click (js/visualizer.js): listening to the sound for it starts Web Audio, which
  // costs about half a second once, so plain playing never pays for it
  export const nowPlaying = () => PB.song && PB.el ? { id: PB.song.id, at: position(), len: duration(), paused: PB.el.paused, el: PB.el } : null;
  export const playerControls = { toggle, next: () => next(false), prev };
  export function volumeThrough(gainNode) { PB.out = gainNode; setGain(); }
  let visLoading = null;
  function openVis() {
    if (!PB.song) return;
    visLoading = visLoading || import("./visualizer.js");
    visLoading.then(m => m.openVisualizer(), e => { visLoading = null; toast(`Couldn't open the visualizer (${errText(e)})`); });
  }
