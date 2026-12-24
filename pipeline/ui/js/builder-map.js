// The New Playlist / Playlist Builder map: your library from playlistmap.py (BX.S), in four layouts (Sounds alike,
// Style = acoustic to electronic, Mood, Tempo; energy up in the last three). Click a song, draw a loop (the start
// page only), right-click for the menu. The page that shows it sets NPM.src: what to light and what a click does.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, h, prefGet, prefSet } from "./core.js";
  import { BX, HEARD_KEYS } from "./soundmap.js";
  import { cssVar, insidePoly, isDark } from "./explore-map.js";
  import { hearButton, hearRing, hearSong, hearStop } from "./play.js";
  const NP_LAYOUTS = { alike: ["Sounds alike", "Songs that sound alike sit close together; the directions don't mean anything"],
    style: ["Style", "Acoustic to electronic across, calmer to louder up: what playlists keep steady most"],
    mood: ["Mood", "Darker to brighter across, calmer to louder up"], tempo: ["Tempo", "Slower to faster across, calmer to louder up"] };
  const NP_AXES = { el: ["Electronic", "acoustic", "electronic"], m: ["Mood", "darker", "brighter"], t: ["Tempo", "slower", "faster"], e: ["Energy", "calmer", "louder"] };
  export const NPM = { layout: prefGet("phx-np-layout", "alike"), cur: null, from: null, to: null, t0: 0, W: 0, H: 0, drawing: null, down: null, hover: -1, src: null, forS: null };
  if (!NP_LAYOUTS[NPM.layout]) NPM.layout = "alike";
  const NPM_PAD = 26;
  const npX = x => NPM_PAD + x * (NPM.W - 2 * NPM_PAD), npY = y => NPM_PAD + y * (NPM.H - 2 * NPM_PAD);
  // a measured rank 0-1 (tempo: the BPM's rank in this library); songs not heard yet sit in the middle on heard measures
  export const npVal = (s, k) => k === "t" ? (BX.bpmRank.get(s.id) ?? .5) : (HEARD_KEYS.includes(k) && !s.ls) ? .5 : (s[k] ?? .5);
  function npTarget(s, i) {
    if (NPM.layout === "alike") return [s.x, s.y];
    const ax = { style: "el", mood: "m", tempo: "t" }[NPM.layout];
    const j = k => ((((i + 1) * (k ? 2654435761 : 40503)) >>> 0) % 1000 / 1000 - .5) * .015;   // a little jitter so equal values don't stack
    return [Math.min(1, Math.max(0, npVal(s, ax) + j(0))), Math.min(1, Math.max(0, 1 - npVal(s, "e") + j(1)))];
  }
  export function npLayoutSwitch() {
    return h("div", { class: "seg", role: "group", "aria-label": "Map layout", id: "npLayout" }, Object.entries(NP_LAYOUTS).map(([k, [name, tip]]) =>
      h("button", { type: "button", "data-k": k, title: tip, "aria-pressed": String(NPM.layout === k), onclick: () => npSetLayout(k) }, name)));
  }
  // what the map's marks mean: red = your playlist, a glow = the songs the page is showing you now
  export const npMapKey = lit => h("span", { class: "np-key", "aria-hidden": "true", hidden: true }, h("i", { class: "mine" }), "your playlist", h("i", { class: "lit" }), lit);
  function npSetLayout(k) {
    NPM.layout = k; prefSet("phx-np-layout", k);
    document.querySelectorAll("#npLayout button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.k === k)));
    if ($("npHint")) $("npHint").hidden = k !== "alike";
    const S = BX.S;
    NPM.from = NPM.cur && NPM.cur.length === S.length ? NPM.cur.map(p => p.slice()) : S.map(npTarget); NPM.to = S.map(npTarget); NPM.t0 = performance.now();
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = now => { const t = reduce ? 1 : Math.min(1, (now - NPM.t0) / 450), e = 1 - (1 - t) ** 3;
      NPM.cur = NPM.to.map((p, i) => [NPM.from[i][0] + (p[0] - NPM.from[i][0]) * e, NPM.from[i][1] + (p[1] - NPM.from[i][1]) * e]);
      npDraw(); if (t < 1 && $("npMap")) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  // NPM.src: { mine: Set of ids (your playlist), now: Set of ids (lit: the 8 or the suggestions), gone: Set (skipped),
  //   reach: Set of ids or null (songs the start could pick from), picked: Set (your picks, drawn bigger), loop: poly or null,
  //   state(id): words for the tooltip, click(id), onLoop(ids, poly) or none (no loops), menu(e, song) }
  export function npDraw() {
    const cv = $("npMap"), src = NPM.src; if (!cv || !src || !BX.S.length) return;
    const S = BX.S;
    if (!NPM.cur || NPM.forS !== S) { NPM.cur = S.map(npTarget); NPM.forS = S; }
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1; if (!r.width) return;
    NPM.W = r.width; NPM.H = r.height; cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, r.width, r.height);
    const dark = isDark(), P = NPM.cur, accent = cssVar("--accent");
    const label = (text, x, y, align = "center") => { g.textAlign = align; g.lineWidth = 4; g.strokeStyle = dark ? "rgba(30,30,32,.85)" : "rgba(255,255,255,.85)";
      g.strokeText(text, x, y); g.fillStyle = dark ? "rgba(245,245,247,.8)" : "rgba(29,29,31,.75)"; g.fillText(text, x, y); };
    const key = document.querySelector(".np-key"); if (key) key.hidden = !(src.mine.size || src.now.size);   // nothing to explain yet
    const active = src.mine.size || src.now.size || src.reach;
    S.forEach((s, i) => { if (src.mine.has(s.id) || src.now.has(s.id)) return;
      const hue = BX.areas[s.c]?.hue ?? 230;
      g.fillStyle = !active ? `hsla(${hue},55%,${dark ? 60 : 48}%,.55)` : src.gone.has(s.id) ? (dark ? "rgba(255,255,255,.05)" : "rgba(0,0,0,.05)")
        : (!src.reach || src.reach.has(s.id)) ? `hsla(${hue},60%,${dark ? 62 : 46}%,.5)` : (dark ? "rgba(255,255,255,.11)" : "rgba(0,0,0,.1)");
      g.beginPath(); g.arc(npX(P[i][0]), npY(P[i][1]), i === NPM.hover ? 5 : 2, 0, 7); g.fill(); });
    const at = new Map(S.map((s, i) => [s.id, i]));
    src.now.forEach(id => { const i = at.get(id); if (i == null) return; const hue = BX.areas[S[i].c]?.hue ?? 230, x = npX(P[i][0]), y = npY(P[i][1]);
      g.fillStyle = `hsla(${hue},80%,60%,.25)`; g.beginPath(); g.arc(x, y, 10, 0, 7); g.fill();
      g.fillStyle = `hsl(${hue},75%,${dark ? 64 : 45}%)`; g.beginPath(); g.arc(x, y, 4.8, 0, 7); g.fill(); });
    src.mine.forEach(id => { const i = at.get(id); if (i == null) return; const big = src.picked?.has(id);
      g.fillStyle = accent; g.strokeStyle = dark ? "#fff" : "#111"; g.lineWidth = big ? 2 : 1.2;
      g.beginPath(); g.arc(npX(P[i][0]), npY(P[i][1]), big ? 6 : 4.5, 0, 7); g.fill(); g.stroke(); });
    g.font = "600 11.5px InterApp, Inter, system-ui, sans-serif"; g.lineJoin = "round";
    if (NPM.layout === "alike") npAreaLabels(g, label);
    else {
      const ax = NP_AXES[{ style: "el", mood: "m", tempo: "t" }[NPM.layout]], ay = NP_AXES.e;
      label(`← ${ax[1]}`, 10, NPM.H - 10, "left"); label(`${ax[2]} →`, NPM.W - 10, NPM.H - 10, "right");
      label(`↑ ${ay[2]}`, 10, 18, "left"); label(`${ax[0]} across · ${ay[0]} up`, NPM.W / 2, 18);
    }
    const loop = NPM.drawing || src.loop;
    if (loop && loop.length > 1) { g.strokeStyle = accent; g.lineWidth = 2; g.setLineDash([6, 5]); g.beginPath();
      loop.forEach(([x, y], k) => k ? g.lineTo(npX(x), npY(y)) : g.moveTo(npX(x), npY(y))); if (!NPM.drawing) g.closePath(); g.stroke(); g.setLineDash([]); }
  }
  function npAreaLabels(g, label) {   // biggest areas first; a label that would overlap one already drawn is left out
    const sums = new Map(), P = NPM.cur, placed = [];
    BX.S.forEach((s, i) => { const a = sums.get(s.c) || [0, 0, 0]; a[0] += P[i][0]; a[1] += P[i][1]; a[2]++; sums.set(s.c, a); });
    const minN = Math.max(5, BX.S.length * 0.012);
    [...sums].filter(([c, a]) => BX.areas[c]?.label && a[2] >= minN).sort((a, b) => b[1][2] - a[1][2]).forEach(([c, a]) => {
      const text = BX.areas[c].label.split(/\s*[·•]\s*/).slice(0, 2).join(" · "), w = g.measureText(text).width;
      const tx = Math.min(Math.max(npX(a[0] / a[2]), w / 2 + 8), NPM.W - w / 2 - 8), ty = npY(a[1] / a[2]), box = [tx - w / 2 - 4, ty - 12, tx + w / 2 + 4, ty + 4];
      if (placed.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return;
      placed.push(box); label(text, tx, ty); });
  }
  function npNearest(px, py, within = 10) {
    let best = -1, bd = within * within;
    NPM.cur.forEach((p, i) => { const d = (npX(p[0]) - px) ** 2 + (npY(p[1]) - py) ** 2; if (d < bd) { bd = d; best = i; } });
    return best;
  }
  function npInLoop(poly) { return BX.S.filter((s, i) => insidePoly(poly, NPM.cur[i])).map(s => s.id); }
  // the map's canvas, its tooltip and hint; wired once it's on the page
  export function npMapBox(hint) {
    const cv = h("canvas", { id: "npMap", tabindex: "0", "aria-label": `Your library's sound map. ${hint}` });
    const box = h("div", { class: "np-map grow" }, cv, h("div", { class: "np-tip", id: "npTip" }), h("div", { class: "np-hear" }, hearButton()), h("div", { class: "np-hint", id: "npHint", hidden: NPM.layout !== "alike" }, hint));
    hearRing(box, id => { const i = BX.S.findIndex(s => s.id === id), p = i >= 0 && NPM.cur?.[i]; return p ? [npX(p[0]), npY(p[1])] : null; });
    requestAnimationFrame(() => npWireMap(cv));
    return box;
  }
  function npWireMap(cv) {
    const tip = $("npTip");
    const at = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left - NPM_PAD) / (NPM.W - 2 * NPM_PAD), (e.clientY - r.top - NPM_PAD) / (NPM.H - 2 * NPM_PAD), e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener("pointerdown", e => { if (e.button !== 0 || !NPM.cur) return; cv.setPointerCapture(e.pointerId); const p = at(e); NPM.down = p; NPM.drawing = [p.slice(0, 2)]; tip.classList.remove("on"); hearStop(); });
    cv.addEventListener("pointermove", e => {
      if (!NPM.cur) return;
      const [x, y, px, py] = at(e);
      if (NPM.drawing) { if (NPM.src?.onLoop && Math.hypot(px - NPM.down[2], py - NPM.down[3]) > 6) { NPM.drawing.push([x, y]); npDraw(); } return; }
      const i = npNearest(px, py);
      if (i !== NPM.hover) { NPM.hover = i; npDraw(); }
      if (i < 0) { tip.classList.remove("on"); hearStop(); cv.style.cursor = NPM.src?.onLoop ? "crosshair" : "default"; return; }
      cv.style.cursor = "pointer";
      hearSong(BX.S[i].id, cv);   // hover to hear (js/play.js): plays after the pointer rests
      const s = BX.S[i], state = NPM.src?.state?.(s.id) || "";
      tip.replaceChildren(h("b", {}, s.t), " ", h("span", {}, `· ${s.a}${state ? ` · ${state}` : ""}`)); tip.classList.add("on");
      tip.style.left = Math.min(px + 12, NPM.W - tip.offsetWidth - 6) + "px"; tip.style.top = Math.max(py - 34, 6) + "px";
    });
    cv.addEventListener("pointerleave", () => { hearStop(); tip.classList.remove("on"); if (NPM.hover >= 0) { NPM.hover = -1; npDraw(); } });
    cv.addEventListener("pointerup", e => {
      const p = NPM.drawing; NPM.drawing = null;
      if (!p || !NPM.src) return;
      if (p.length > 8 && NPM.src.onLoop) { NPM.src.onLoop(npInLoop(p), p); return; }   // a loop: the songs inside, in this layout
      const [, , px, py] = at(e), i = npNearest(px, py);
      if (i >= 0) NPM.src.click(BX.S[i].id); else npDraw();
    });
    cv.addEventListener("contextmenu", e => { const [, , px, py] = at(e), i = npNearest(px, py); e.preventDefault(); if (i >= 0 && NPM.src?.menu) NPM.src.menu(e, BX.S[i]); });
    new ResizeObserver(() => npDraw()).observe(cv);
    npDraw();
  }
