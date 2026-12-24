// Play: where every Play button sends songs. The built-in player (js/player.js: the now-playing bar, the queue and
// hover to hear) is loaded with import() on the first Play or hover, so the app starts no slower for having it;
// with Preferences > Playing set to "Your usual player" it never loads and Play opens whatever Windows plays songs
// with, as before (Api.play). Plan: dev/player/PLAN.md.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { IN_APP, L, apiReady, errText, h, icon, plural, prefGet, prefSet, toast } from "./core.js";
  export let playIn = "app";   // "app" | "usual": Python's app-prefs.json, read at start (main.js)
  let playerLoad = null;       // the player module, once asked for
  let wantHear = null;         // the song the pointer rests on (hover to hear), so a late load doesn't start a stale one
  const inApp = () => IN_APP && playIn === "app";
  const player = () => playerLoad || (playerLoad = import("./player.js").catch(e => { playerLoad = null; throw e; }));
  export let playerKey = null;   // the secret in song addresses (app_backend/songaudio.py), sent with the settings at start
  // The window starts its sound system the first time anything plays, and again after a minute or so of quiet, which
  // held Play back by half a second; it takes longer than the hand takes from a Play button to the click. So while
  // someone uses the window (the pointer moves, a key is pressed), a tenth of a second of silence keeps it ready, at
  // most every WARM_AGAIN_MS. Nothing is heard, and nothing runs while the window is left alone.
  const WARM_AGAIN_MS = 10000, WARM_RATE = 8000;
  let warmedAt = -WARM_AGAIN_MS, warmUrl = null;
  function warmSound() {
    if (performance.now() - warmedAt < WARM_AGAIN_MS) return;
    warmedAt = performance.now();
    if (!warmUrl) {
      const n = WARM_RATE / 10, wav = new DataView(new ArrayBuffer(44 + n));   // 8-bit mono WAV, all silence (128)
      const text = (at, t) => [...t].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF"); wav.setUint32(4, 36 + n, true); text(8, "WAVEfmt ");
      wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
      wav.setUint32(24, WARM_RATE, true); wav.setUint32(28, WARM_RATE, true); wav.setUint16(32, 1, true); wav.setUint16(34, 8, true);
      text(36, "data"); wav.setUint32(40, n, true);
      for (let i = 0; i < n; i++) wav.setUint8(44 + i, 128);
      warmUrl = URL.createObjectURL(new Blob([wav.buffer], { type: "audio/wav" }));
    }
    new Audio(warmUrl).play().catch(() => {});
  }
  const warmIfUsed = () => { if (inApp() && performance.now() - warmedAt >= WARM_AGAIN_MS) warmSound(); };
  window.addEventListener("pointermove", warmIfUsed, { passive: true });
  window.addEventListener("keydown", warmIfUsed, { passive: true });
  export function setPlayIn(where, key) {
    playIn = where === "usual" ? "usual" : "app";
    if (key) playerKey = key;
    if (playIn === "usual" && playerLoad) playerLoad.then(p => p.stop(), () => {});
  }
  // ids in order; at = the song to start with (a row's own song when its list plays on from there). The usual player
  // gets the whole list from Play buttons, but only the row's song from a row (as before the built-in player)
  export function playSongs(ids, at = 0, fromRow = false) {
    if (!ids || !ids.length) return;
    if (!IN_APP) { toast(`Would play ${plural(ids.length, "song")}`); return; }
    if (!inApp()) {
      const send = fromRow ? [ids[at]] : ids;
      apiReady.then(() => window.pywebview.api.play(send)).catch(e => toast(`Couldn't play it (${errText(e)})`));
      return;
    }
    player().then(p => p.playIds(ids, at), e => toast(`Couldn't start the player (${errText(e)})`));
  }
  // right-click > Play Next / Add to Queue; with the usual player there's no queue, so it just plays
  export function queueSongs(ids, next) {
    if (!ids || !ids.length) return;
    if (!inApp()) { playSongs(ids); return; }
    player().then(p => p.enqueue(ids, next), e => toast(`Couldn't start the player (${errText(e)})`));
  }
  export const canQueue = () => inApp();
  // the library was read again: songs no longer in it leave the player's queue
  export function forgetGoneSongs() {
    if (!playerLoad) return;
    const here = new Set(L.songs.map(s => s.id));
    playerLoad.then(p => p.dropQueued(id => !here.has(id)), () => {});
  }
  // ---------- hover to hear (Explore and the Playlist Builder) ----------
  export const HEAR_PREF = "phx-hover-hear";
  export const hearOn = () => inApp() && prefGet(HEAR_PREF, "1") !== "0";
  // from: the row or map the pointer is on. When the page takes it away under a still pointer (another page, a redrawn
  // list) no pointerout ever comes, so the preview is stopped as soon as it's gone
  let hearFrom = null;
  const hearGone = new MutationObserver(() => { if (hearFrom && !hearFrom.isConnected) hearStop(); });
  export function hearSong(id, from = null) {
    if (!hearOn()) return;
    if (from && from !== hearFrom) { hearFrom = from; hearGone.observe(document.body, { childList: true, subtree: true }); }
    if (wantHear === id) return;
    wantHear = id;
    warmSound();
    player().then(p => { if (wantHear === id) p.peek(id); }, () => {});
  }
  export function hearStop() {
    wantHear = null; hearFrom = null;
    hearGone.disconnect();
    if (playerLoad) playerLoad.then(p => p.unpeek(), () => {});
  }
  // rows marked data-hear="<song id>" (Explore's table, the Builder's suggestions) are heard as the pointer rests on them
  document.addEventListener("pointerover", e => {
    const el = e.target.closest?.("[data-hear]");
    if (el) hearSong(+el.dataset.hear, el);
  }, { passive: true });
  document.addEventListener("pointerout", e => {
    const from = e.target.closest?.("[data-hear]");
    if (from && e.relatedTarget?.closest?.("[data-hear]") !== from) hearStop();
  }, { passive: true });
  // the preview being heard now (player.js says when one starts and stops): rows marked data-hear="<id>" pulse
  // through one swapped style rule (css/new-playlist.css .hearing), and a map puts a pulsing ring on its dot
  export let hearing = null;
  export function setHearing(id) {
    hearing = id;
    let st = document.getElementById("hearNow");
    if (!st) { st = h("style", { id: "hearNow" }); document.head.append(st); }
    st.textContent = id == null ? "" : `[data-hear="${id}"] { background-color: color-mix(in srgb, var(--accent) 16%, transparent); animation: hear-pulse 1.1s ease-in-out infinite; }`;
    document.dispatchEvent(new CustomEvent("phx-hearing", { detail: id }));
  }
  // the song the built-in player is playing right now (null while paused or stopped; player.js says when it changes),
  // for pages that show it without loading the player: the Wall Show's corner (js/albums.js)
  export let playingNow = null;
  export function setPlayingNow(id) {
    if (id === playingNow) return;
    playingNow = id;
    document.dispatchEvent(new CustomEvent("phx-playing", { detail: id }));
  }
  // a pulsing ring over a map's dot while its song is heard; posOf(id) = the dot's [x, y] in box, or null.
  // The listener goes away the first time it fires after its map left the page
  export function hearRing(box, posOf) {
    const ring = h("div", { class: "hear-ring", hidden: true, "aria-hidden": "true" });
    box.append(ring);
    const on = e => {
      if (!box.isConnected) { document.removeEventListener("phx-hearing", on); return; }
      const p = e.detail == null ? null : posOf(e.detail);
      ring.hidden = !p;
      if (p) { ring.style.left = p[0] + "px"; ring.style.top = p[1] + "px"; }
    };
    document.addEventListener("phx-hearing", on);
  }
  // the speaker button on a map: hover to hear on or off (kept for every map)
  export function hearButton() {
    const btn = h("button", { type: "button", class: "btn small hear-btn", "data-hear-btn": "", onclick: () => {
      prefSet(HEAR_PREF, hearOn() ? "0" : "1"); if (!hearOn()) hearStop();
      document.querySelectorAll("[data-hear-btn]").forEach(draw);
    } });
    const draw = b => {
      const on = hearOn();
      b.replaceChildren(icon(on ? "sound" : "mute"));
      b.setAttribute("aria-pressed", String(on));
      b.title = on ? "Hover to hear is on: rest on a song to hear its liveliest part. Click to turn it off."
        : "Hover to hear is off. Click to hear songs as you rest on them.";
      b.setAttribute("aria-label", b.title);
    };
    draw(btn);
    btn.hidden = !inApp();
    return btn;
  }
