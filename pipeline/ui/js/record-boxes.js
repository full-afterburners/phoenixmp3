// Record Boxes (Albums' third view): a record store's bin counter, one compartment per genre, to flip through.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { albumSongs, artistOf, cover, h, icon, plural } from "./core.js";
  import { genreHue } from "./soundmap.js";
  import { playSongs } from "./play.js";
  import { G, chainOf } from "./genres.js";
  // The user's design (2026-12-05, prototype dev/record-boxes/index.html): the box you're on sits in the
  // middle under a lamp, its neighbours either side, genres in family order (rock next to folk next to
  // country...). Records in a box are shuffled once per app start (BOX_SEED: the same order all session,
  // a new dig next time; a new album lands at its own random spot). Drag down through the middle box (or
  // the wheel, arrow keys, the slider) flips records toward you; drag sideways, Shift+wheel, a side box or
  // the arrows moves along the counter; clicking the front record plays it, a record peeking out behind
  // comes to the front. Cost stays flat for any library: only the boxes on screen (near) hold records, and only
  // BOX_BEHIND behind + BOX_FLIPPED in front of each one's front record exist; the strip animates only
  // while it moves.
  const BOX_SEED = Math.floor(Math.random() * 2147483647);
  const BOX_BEHIND = 14, BOX_FLIPPED = 3;          // records drawn per box
  const BOX_WHEEL = 60, BOX_DRAG = 26, BOX_SLOP = 6, BOX_PICKS = 6, BOX_INFO_H = 118;
  // top-level genres in an order where neighbouring boxes sound alike; others follow by size
  const BOX_FAMILIES = ["rock", "metal", "punk", "blues", "folk", "country", "pop", "soul", "r&b", "funk", "hip hop",
    "electronic", "ambient", "soundtrack", "classical", "jazz", "latin", "reggae", "world"];
  const boxRank = id => { let x = 2166136261 ^ BOX_SEED; for (const ch of String(id)) x = Math.imul(x ^ ch.charCodeAt(0), 16777619); return x >>> 0; };
  const boxPos = new Map();   // genre -> the record at the front, kept while you look elsewhere
  let boxSel = null;          // the genre in the middle
  let boxKeys = null;         // the shown counter's keys
  let boxSize = null;         // its resize watcher (let go when it's replaced)
  document.addEventListener("keydown", e => {
    if (boxKeys && !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey && !document.querySelector(".sheet-back") && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) boxKeys(e);
  });
  function boxFamily(g) {
    const k = g.toLowerCase();
    const top = typeof G !== "undefined" && G ? (chainOf(k).at(-1) || k) : k;   // the genre tree, once it's loaded
    const i = BOX_FAMILIES.indexOf(top);
    return i < 0 ? BOX_FAMILIES.length : i;
  }

  export function recordBoxes(shown, open, mark) {
    const by = new Map();
    shown.forEach(al => { const g = al.genre || "No genre"; (by.get(g) || by.set(g, []).get(g)).push(al); });
    const bins = [...by].map(([genre, list]) => ({ genre, list: list.sort((a, b) => boxRank(a.id) - boxRank(b.id)), fam: boxFamily(genre) }))
      .sort((a, b) => (a.genre === "No genre") - (b.genre === "No genre") || a.fam - b.fam || b.list.length - a.list.length || a.genre.localeCompare(b.genre));
    let sel = Math.max(0, bins.findIndex(b => b.genre === boxSel));
    let bw = 300, rs = 234, near = 1, x = 0, tx = 0, anim = 0, drag = null, vWheel = 0, hWheel = 0, hLock = 0;

    const strip = h("div", { class: "rb-strip" });
    const stage = h("div", { class: "rb-stage" }, strip);
    const title = h("div", { class: "rb-t" }), sub = h("div", { class: "rb-s" }), what = h("div", { class: "rb-what", "aria-live": "polite" }, title, sub);
    const pos = h("span", {});
    const scrub = h("input", { type: "range", min: 0, value: 0, "aria-label": "Position in this box", oninput: e => flip(bins[sel], +e.target.value) });
    const prev = h("button", { type: "button", class: "rb-nav l", "aria-label": "Previous box", onclick: () => select(sel - 1) }, icon("chevron"));
    const next = h("button", { type: "button", class: "rb-nav r", "aria-label": "Next box", onclick: () => select(sel + 1) }, icon("chevron"));
    const picks = h("div", { class: "rb-picks" }, h("span", { class: "rb-cap" }, "Picks"),
      [...shown].sort((a, b) => boxRank("p" + a.id) - boxRank("p" + b.id)).slice(0, BOX_PICKS).map(al =>
        h("button", { type: "button", class: "rb-frame", title: `${al.name} — ${al.artist}`, "aria-label": `Play ${al.name} by ${al.artist}`,
          onclick: () => playAlbum(al) }, cover(al))));
    const lamps = [-1, 0, 1].map(f => h("div", { class: "rb-lamp" + (f ? " side" : ""), "aria-hidden": "true" }));
    const scene = h("div", { class: "rb-store", tabindex: "-1" },
      h("div", { class: "rb-wall" }), h("div", { class: "rb-floor" }),
      h("div", { class: "rb-sign" }, "phoenix records", h("small", {}, "Your library, by the crate")), picks, ...lamps,
      stage, h("div", { class: "rb-glow", "aria-hidden": "true" }), prev, next,
      h("div", { class: "rb-info" }, what,
        h("button", { type: "button", class: "rb-play", "aria-label": "Play this record", onclick: () => play(bins[sel]) }, icon("play")),
        h("button", { type: "button", class: "btn small rb-details", onclick: () => open(bins[sel].list[bins[sel].cur]) }, "Details"),
        h("label", { class: "rb-scrub" }, pos, scrub)));

    bins.forEach((b, i) => {
      b.i = i; b.cur = Math.min(boxPos.get(b.genre) || 0, b.list.length - 1); b.recs = new Map(); b.hover = -1;
      b.lay = h("div", { class: "rb-lay" });
      b.crate = h("div", { class: "rb-crate" }, h("div", { class: "rb-back" }), h("div", { class: "rb-tab" }, b.genre), b.lay,
        h("div", { class: "rb-front" }, h("div", { class: "rb-card" }, h("b", {}, b.genre), plural(b.list.length, "record"))));
      b.node = h("div", { class: "rb-bin", style: `--hue:${genreHue(b.genre)}` }, b.crate, h("div", { class: "rb-base" }));
      b.lay.addEventListener("pointerover", e => {
        const r = e.target.closest(".rb-rec"); if (!r || b.i !== sel || drag) return;
        const n = +r.dataset.i; if (n > b.cur && n !== b.hover) { b.hover = n; draw(b); }
      });
      b.lay.addEventListener("pointerleave", () => { if (b.hover >= 0) { b.hover = -1; draw(b); } });
      strip.append(b.node);
    });

    // ----- sizes and the strip's position (one vanishing point: the middle of the counter) -----
    function sizes() {
      const W = scene.clientWidth, H = scene.clientHeight; if (!W) return;
      const fw = Math.max(48, Math.min(84, H * .09)), top = 16 + fw + 22 + 34;
      bw = Math.max(200, Math.min(W * .32, (H - top - BOX_INFO_H - 26) / .9)); rs = bw * .78;
      near = Math.ceil((W / bw - 1) / 2);   // boxes either side of the middle one that are (partly) on screen
      scene.style.setProperty("--fw", fw + "px"); scene.style.setProperty("--rb-top", top + "px");
      scene.style.setProperty("--bw", bw + "px"); scene.style.setProperty("--rs", rs + "px");
      lamps.forEach((l, k) => { l.style.left = W / 2 + (k - 1) * bw + "px"; l.style.height = top - 34 + "px"; });
    }
    const target = i => scene.clientWidth / 2 - (i + .5) * bw;
    function moveTo(px, now) { tx = px; if (now) x = px; if (!anim) anim = requestAnimationFrame(tick); }
    function tick() {
      x += (tx - x) * .2; if (Math.abs(tx - x) < .4) x = tx;
      strip.style.transform = `translateX(${x}px)`;
      const mid = scene.clientWidth / 2;
      // the side boxes look in from no further than half a box beyond their wall, so their records don't lean far over
      bins.forEach((b, i) => { if (Math.abs(i - sel) <= near + 1) b.crate.style.perspectiveOrigin = `${Math.max(-bw * .5, Math.min(bw * 1.5, mid - (x + i * bw)))}px -15%`; });
      anim = x === tx ? 0 : requestAnimationFrame(tick);
    }

    // ----- records -----
    function place(d, peek) {
      if (d < 0) { const n = -d - 1; return `translateZ(${8 + n * 5}px) rotateX(${-64 + n * 7}deg)`; }
      return `translateY(${-d * rs * .022 - (peek ? rs * .16 : 0)}px) translateZ(${-d * rs * .05}px) rotateX(${d === 0 ? 7 : 10}deg)`;
    }
    function sharpen(node, al) {   // the front few get the medium-size cover (the thumbnail is 168 px)
      const img = node.firstChild;
      if (!al.art || img.tagName !== "IMG" || img.dataset.sharp) return;
      img.dataset.sharp = "1"; const url = `art/${al.art}/m.jpg`, s = new Image(); s.onload = () => { img.src = url; }; s.src = url;
    }
    function draw(b) {
      const shown = Math.abs(b.i - sel) <= near;
      const lo = shown ? Math.max(0, b.cur - BOX_FLIPPED) : 1, hi = shown ? Math.min(b.list.length - 1, b.cur + BOX_BEHIND) : 0;
      for (const [i, node] of b.recs) if (i < lo || i > hi) { node.remove(); b.recs.delete(i); }
      for (let i = lo; i <= hi; i++) {
        const d = i - b.cur, al = b.list[i];
        let node = b.recs.get(i);
        if (!node) {   // comes in from where it would have been, so the flip animates
          const img = cover(al); img.loading = "eager"; img.draggable = false;
          node = mark(h("div", { class: "rb-rec", "data-i": i, title: `${al.name} — ${al.artist}` }, img), al);
          node.style.transition = "none"; node.style.transform = place(d + (d < 0 ? -1 : 1));
          b.lay.append(node); b.recs.set(i, node);
          node.getBoundingClientRect(); node.style.transition = "";
        }
        node.style.transform = place(d, i === b.hover);
        node.style.zIndex = d < 0 ? 300 + d : 200 - d;
        node.style.filter = d > 0 && i !== b.hover ? `brightness(${Math.max(.42, .86 - d * .035).toFixed(2)})` : "";
        node.classList.toggle("rb-on", d === 0);
        node.classList.toggle("rb-flipped", d < 0);
        if (b.i === sel && d >= -1 && d <= 2) sharpen(node, al);
      }
      if (b.i === sel) showInfo();
    }
    function flip(b, to) {
      to = Math.max(0, Math.min(b.list.length - 1, to));
      if (to === b.cur) return;
      b.cur = to; b.hover = -1; boxPos.set(b.genre, to); draw(b);
    }
    function select(i, now) {
      i = Math.max(0, Math.min(bins.length - 1, i));
      const old = bins[sel]; if (old && old.hover >= 0) old.hover = -1;
      sel = i; boxSel = bins[i].genre;
      bins.forEach(b => { b.node.classList.toggle("rb-sel", b.i === sel); draw(b); });
      moveTo(target(sel), now);
      prev.disabled = sel === 0; next.disabled = sel === bins.length - 1;
    }
    function showInfo() {
      const b = bins[sel], peek = b.hover >= 0, al = b.list[peek ? b.hover : b.cur];
      title.replaceChildren(h("a", { href: "#album-" + al.id }, al.name));   // the album and its artist open their pages
      const ar = artistOf(al.artist);
      sub.replaceChildren(peek ? "Click to pull it to the front · " : "", ar ? h("a", { href: "#artist-" + ar.id }, al.artist) : al.artist || "",
        [al.year, plural(al.songs.length, "song")].filter(Boolean).map(x => ` · ${x}`).join(""));
      what.classList.toggle("peek", peek);
      scrub.max = b.list.length - 1; scrub.value = b.cur;
      pos.textContent = `${b.genre} · ${b.cur + 1} of ${b.list.length}`;
    }
    const playAlbum = al => playSongs(albumSongs(al).map(s => s.id));
    function play(b) {   // the front record comes up out of the box and drops back
      const node = b.recs.get(b.cur);
      if (node && !node.classList.contains("rb-pull")) {
        const rest = node.style.transform;
        node.classList.add("rb-pull"); node.style.zIndex = 600;
        node.style.transform = "translateY(-55%) translateZ(40px) rotateX(0deg) scale(1.04)";
        setTimeout(() => { node.style.transform = rest; node.style.zIndex = 200; }, 520);
        setTimeout(() => node.classList.remove("rb-pull"), 900);
      }
      playAlbum(b.list[b.cur]);
    }

    // ----- mouse: drag down to flip, sideways to move, click to pick -----
    stage.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      const b = bins.find(v => v.node.contains(e.target)), rec = e.target.closest(".rb-rec");
      drag = { x0: e.clientX, y0: e.clientY, sx: x, b, rec: rec ? +rec.dataset.i : -1, cur0: b ? b.cur : 0, mode: null };
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener("pointermove", e => {
      if (!drag) return;
      const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
      if (!drag.mode) {
        if (Math.hypot(dx, dy) < BOX_SLOP) return;
        drag.mode = Math.abs(dy) > Math.abs(dx) && drag.b && drag.b.i === sel ? "flip" : "pan";
        stage.classList.toggle("panning", drag.mode === "pan");
        if (drag.b && drag.b.hover >= 0) { drag.b.hover = -1; draw(drag.b); }
      }
      if (drag.mode === "flip") flip(drag.b, drag.cur0 + Math.round(dy / BOX_DRAG));
      else moveTo(drag.sx + dx, true);
    });
    const endDrag = e => {
      if (!drag) return;
      const d = drag; drag = null; stage.classList.remove("panning");
      if (d.mode === "pan") {
        const dx = e.clientX - d.x0;
        let i = Math.round((scene.clientWidth / 2 - x) / bw - .5);
        if (i === sel && Math.abs(dx) > bw * .18) i += dx < 0 ? 1 : -1;   // a short flick still moves one box
        select(i);
      } else if (!d.mode && d.b) {
        if (d.b.i !== sel) select(d.b.i);
        else if (d.rec === d.b.cur) play(d.b);
        else if (d.rec >= 0) flip(d.b, d.rec);
      }
    };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
    scene.addEventListener("wheel", e => {
      if (e.target.closest(".rb-info")) return;
      e.preventDefault();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        hWheel += e.shiftKey ? e.deltaY : e.deltaX;
        if (Math.abs(hWheel) > 70 && performance.now() > hLock) { select(sel + Math.sign(hWheel)); hWheel = 0; hLock = performance.now() + 280; }
        return;
      }
      vWheel += e.deltaY;
      const steps = Math.trunc(vWheel / BOX_WHEEL);
      if (steps) { vWheel -= steps * BOX_WHEEL; flip(bins[sel], bins[sel].cur + steps); }
    }, { passive: false });
    boxKeys = e => {
      if (!scene.isConnected) return;
      const b = bins[sel], k = e.key;
      if (k === "ArrowLeft") select(sel - 1);
      else if (k === "ArrowRight") select(sel + 1);
      else if (k === "ArrowDown" || k === "PageDown") flip(b, b.cur + (k === "PageDown" ? 10 : 1));
      else if (k === "ArrowUp" || k === "PageUp") flip(b, b.cur - (k === "PageUp" ? 10 : 1));
      else if (k === "Home") flip(b, 0);
      else if (k === "End") flip(b, b.list.length - 1);
      else if (k === "Enter" && !/^(BUTTON|A)$/.test(e.target.tagName)) play(b);
      else return;
      e.preventDefault();
    };
    boxSize?.disconnect();
    boxSize = new ResizeObserver(() => { if (!scene.isConnected) return; sizes(); select(sel, true); });
    boxSize.observe(scene);
    return scene;
  }
