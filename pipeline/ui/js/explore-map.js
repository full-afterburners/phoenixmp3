// Explore's map and song table: layouts (Sounds alike, Mood x Energy, Custom), lasso, genre side list,
// the sortable table, and the pane switch. (Was part of the old Playlist Builder.)
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, h, icon, libArtistLink, mins, norm, plural, toast } from "./core.js";
  import { BX, MOODS, genreHue, inMood, songCover, vibeTags } from "./soundmap.js";
  import { songsMenu } from "./playlist-menu.js";
  import { hearButton, hearRing, hearSong, hearStop, playSongs } from "./play.js";
  import { PL, newPlaylistFrom, plAdd, plRemove } from "./builder.js";
  import { renderPane, showAlbumSide, vizCard, watchPane } from "./explore.js";
  export const MAP = { axes: "alike", cur: null, from: null, to: null, t0: 0, stroke: null, sel: [], pool: 0, want: 30, seed: 7, preview: null, poly: null, hover: -1, lit: null, W: 0, H: 0 };
  // genres unticked in the side list: their songs leave the map and the table (Recipe's Refill still uses everything)
  const GF = (() => { try { return new Set(JSON.parse(localStorage.getItem("phx-builder-genres") || "[]")); } catch (e) { return new Set(); } })();
  export const genreOf = s => s.g || "No genre";
  export const shownSong = s => !GF.has(genreOf(s));
  export function genreList() {
    const counts = new Map(); BX.S.forEach(s => counts.set(genreOf(s), (counts.get(genreOf(s)) || 0) + 1));
    const names = [...counts.keys()].sort((a, b) => (a === "No genre") - (b === "No genre") || counts.get(b) - counts.get(a) || a.localeCompare(b));
    const hidden = names.filter(g => GF.has(g)).length;
    return h("aside", { class: "bl-genres", "aria-label": "Genres to show" },
      h("div", { class: "bl-ghead" }, h("b", {}, "Genres"), h("small", { class: "note" }, hidden ? `${names.length - hidden} of ${names.length}` : "all"),
        h("button", { type: "button", class: "btn ghost small", title: "Show every genre", onclick: () => { GF.clear(); genresChanged(); } }, "All"),
        h("button", { type: "button", class: "btn ghost small", title: "Hide every genre, then tick the ones you want", onclick: () => { names.forEach(g => GF.add(g)); genresChanged(); } }, "None")),
      h("div", { class: "bl-glist" }, names.map(g => h("label", { class: "bl-gitem" + (GF.has(g) ? " off" : "") },
        h("input", { type: "checkbox", checked: !GF.has(g), "aria-label": `Show ${g}`, onchange: e => { e.target.checked ? GF.delete(g) : GF.add(g); genresChanged(); } }),
        h("i", { class: "bl-dot", style: `background:hsl(${genreHue(g)},70%,55%)` }), h("span", {}, g), h("small", {}, counts.get(g))))));
  }
  function genresChanged() {
    try { localStorage.setItem("phx-builder-genres", JSON.stringify([...GF])); } catch (e) {}
    document.querySelectorAll(".bl-genres").forEach(el => { const top = el.querySelector(".bl-glist")?.scrollTop; const nu = genreList(); el.replaceWith(nu); nu.querySelector(".bl-glist").scrollTop = top || 0; });
    if (MAP.sel.length) showSel(MAP.sel.filter(i => shownSong(BX.S[i])));   // a circle keeps only what's still shown
    const v = $("blVibe"); if (v && v.value.trim()) v.dispatchEvent(new Event("input")); else drawMap();
    if (TB.pane === "table") { TB.limit = 300; renderTable(); }
    renderPane();
  }

  // ---- the map ----
  // Custom layout: any two of the table's attributes, each ranked within your library (so the dots spread evenly)
  export const AXIS_ATTRS = { e: ["Energy", "calmer", "louder"], m: ["Mood", "darker", "brighter"], d: ["Beat", "looser", "steadier beat"],
    b: ["Bright", "warmer", "brighter sound"], v: ["Vocals", "instrumental", "vocals"], r: ["Rap", "sung", "rapped"],
    el: ["Electronic", "acoustic", "electronic"], dn: ["Dance", "still", "danceable"], bpm: ["BPM", "slower", "faster"], len: ["Length", "shorter", "longer"], y: ["Year", "older", "newer"],
    tags: ["Two tags…", "", ""] };   // tags: one tag at each end (CUSTOM.xt / .yt), songs placed by how much they lean to either
  const CUSTOM = (() => { const base = { x: "y", y: "e", xt: ["", ""], yt: ["", ""] };
    try { const c = JSON.parse(localStorage.getItem("phx-builder-axes") || "null"); if (c && AXIS_ATTRS[c.x] && AXIS_ATTRS[c.y]) return { ...base, ...c }; } catch (e) {} return base; })();
  const attrVal = (s, k, which) => k === "tags" ? (tagAxis(which).get(s.id) ?? .5) : ["e", "m", "d", "b", "v", "r", "el", "dn"].includes(k) ? s[k] : (BX.rank?.[k]?.get(s.id) ?? .5);
  // A tag axis: each song's lean, (weight of the far tag) - (weight of the near tag) from its kept Last.fm tags.
  // A song with neither leans half as far as its similar songs that have one. Then ranked (ties share a rank),
  // so the dots spread across the map instead of piling up at the two ends.
  const TAGAX = { x: { key: "", vals: new Map() }, y: { key: "", vals: new Map() } };
  function tagAxis(which) {
    const pair = CUSTOM[which + "t"].map(t => (t || "").trim().toLowerCase()), memo = TAGAX[which], key = pair.join("\u0000") + "|" + BX.S.length;
    if (memo.key === key && memo.forL === BX.forL) return memo.vals;
    const own = BX.S.map(s => { const a = s.tm.get(pair[0]) || 0, b = s.tm.get(pair[1]) || 0; return a || b ? b - a : null; });
    const lean = BX.S.map((s, i) => { if (own[i] != null) return own[i]; let t = 0, n = 0; for (const j of s.nb) if (own[j] != null) { t += own[j]; n++; } return n ? .5 * t / n : 0; });
    const order = BX.S.map((s, i) => i).sort((a, b) => lean[a] - lean[b]), vals = new Map(), last = Math.max(1, order.length - 1);
    for (let k = 0; k < order.length;) { let e = k; while (e + 1 < order.length && lean[order[e + 1]] === lean[order[k]]) e++;
      const mid = (k + e) / 2 / last, half = Math.min(.04, (e - k) / 2 / last);   // a tie spreads a little round its rank, so it isn't one stripe
      for (let q = k; q <= e; q++) { const id = BX.S[order[q]].id; vals.set(id, mid + half * ((((id * 2246822519) >>> 0) % 1000) / 500 - 1)); }
      k = e + 1; }
    Object.assign(memo, { key, forL: BX.forL, vals });
    return vals;
  }
  // first time Two tags… is picked: two common tags that rarely go together, so the axis means something
  function defaultTagPair(skip = []) {
    const top = [...BX.tagCount].filter(([t]) => !BX.common.has(t) && !skip.includes(t)).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([t]) => t);
    if (top.length < 2) return ["", ""];
    const with1 = BX.S.filter(s => s.tm.has(top[0]));
    const overlap = t => with1.filter(s => s.tm.has(t)).length / Math.max(1, BX.tagCount.get(t));
    return [top[0], top.slice(1).sort((a, b) => overlap(a) - overlap(b))[0]];
  }
  const axisEnds = which => { const k = CUSTOM[which]; return k === "tags" ? ["Tags", ...CUSTOM[which + "t"].map(t => t || "?")] : AXIS_ATTRS[k]; };
  export function mapTarget(s, axes) {
    if (axes === "mood") return [s.m, 1 - s.e];
    if (axes === "custom") {   // a little jitter from the song id, so equal values don't stack on one spot
      const j = k => (((s.id * (k ? 2654435761 : 40503)) >>> 0) % 1000 / 1000 - .5) * .012;
      return [Math.min(1, Math.max(0, attrVal(s, CUSTOM.x, "x") + j(0))), Math.min(1, Math.max(0, 1 - attrVal(s, CUSTOM.y, "y") + j(1)))];
    }
    return [s.x, s.y];
  }
  // Songs that sound and are tagged nearly alike (often one album) land on one spot and drew a solid blob. Dots
  // closer than SPREAD_PX on screen are pushed apart (a grid hash, a few passes), so a blob opens into a small disc;
  // dots that didn't touch stay put, so the layout keeps its shape. Fewer passes for very big libraries.
  const MAP_MOVE_MS = 700;      // a layout change's animation
  const SPREAD_PX = 7;          // the dots' 3.2 px radius, side by side with a hair between
  const SPREAD_SIZE = [1200, 700];   // the map's size in px before its canvas is measured
  function spreadOut(pts) {
    const n = pts.length, passes = n <= 20000 ? 16 : n <= 200000 ? 5 : 0;
    if (!passes) return pts;
    const [W, H] = MAP.W ? [MAP.W, MAP.H] : SPREAD_SIZE;
    const sx = Math.max(1, W - 2 * BL_PAD), sy = Math.max(1, H - 2 * BL_PAD - 30);
    const x = Float64Array.from(pts, p => p[0] * sx), y = Float64Array.from(pts, p => p[1] * sy);
    const cell = SPREAD_PX, cols = Math.ceil(sx / cell) + 1, next = new Int32Array(n);
    const head = new Map();
    for (let pass = 0; pass < passes; pass++) {
      head.clear();
      for (let i = 0; i < n; i++) { const k = Math.floor(y[i] / cell) * cols + Math.floor(x[i] / cell); next[i] = head.has(k) ? head.get(k) : -1; head.set(k, i); }
      let moved = 0;
      for (let i = 0; i < n; i++) {
        const cx = Math.floor(x[i] / cell), cy = Math.floor(y[i] / cell);
        for (let gy = cy - 1; gy <= cy + 1; gy++) for (let gx = cx - 1; gx <= cx + 1; gx++) {
          for (let j = head.has(gy * cols + gx) ? head.get(gy * cols + gx) : -1; j >= 0; j = next[j]) {
            if (j <= i) continue;
            const dx = x[j] - x[i], dy = y[j] - y[i], d = Math.hypot(dx, dy);
            if (d >= SPREAD_PX) continue;
            const a = (i * 2.39996 + j) % (2 * Math.PI);   // the same spot: a fixed direction per pair
            const [ux, uy] = d > 1e-6 ? [dx / d, dy / d] : [Math.cos(a), Math.sin(a)], half = (SPREAD_PX - d) / 2;
            x[i] -= ux * half; y[i] -= uy * half; x[j] += ux * half; y[j] += uy * half; moved++;
          }
        }
      }
      // into half the map's padding, so a cluster on the edge doesn't flatten into a straight line
      const m = BL_PAD / 2;
      for (let i = 0; i < n; i++) { x[i] = Math.min(sx + m, Math.max(-m, x[i])); y[i] = Math.min(sy + m, Math.max(-m, y[i])); }
      if (!moved) break;
    }
    return pts.map((_, i) => [x[i] / sx, y[i] / sy]);
  }
  export const mapTargets = axes => spreadOut(BX.S.map(s => mapTarget(s, axes)));
  function setCustomAxis(which, key) {
    CUSTOM[which] = key;
    if (key === "tags" && !CUSTOM[which + "t"].every(Boolean)) CUSTOM[which + "t"] = defaultTagPair(which === "y" ? CUSTOM.xt : CUSTOM.yt);
    try { localStorage.setItem("phx-builder-axes", JSON.stringify(CUSTOM)); } catch (e) {}
    const tb = $(which === "x" ? "blTagsX" : "blTagsY");
    if (tb) { tb.hidden = key !== "tags"; tb.querySelectorAll("input").forEach((inp, k) => { inp.value = CUSTOM[which + "t"][k]; }); }
    if (MAP.axes !== "custom") { setMapAxes("custom"); return; }
    if (MAP.poly) { MAP.poly = null; showSel([]); }
    MAP.from = MAP.cur; MAP.to = mapTargets("custom"); MAP.t0 = performance.now();
    requestAnimationFrame(animateMap);
  }
  // the mockup only (never the app): where each song sits on the map now, for dev/gui-mockup/tests/builder_test.mjs
  if (!IN_APP) window.__phxMap = () => BX.S.map((s, i) => ({ tm: Object.fromEntries(s.tm), x: MAP.cur?.[i]?.[0], y: MAP.cur?.[i]?.[1], el: s.el, ls: s.ls }));
  const BL_PAD = 40;
  function mapScreen(v) {   // the whole stage is the map; the circled-songs panel opens on the side away from the loop
    return [BL_PAD + v[0] * (MAP.W - 2 * BL_PAD), BL_PAD + 18 + v[1] * (MAP.H - 2 * BL_PAD - 30)];
  }
  export const cssVar = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  export const isDark = () => document.documentElement.dataset.theme === "dark" || (document.documentElement.dataset.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  function setMapAxes(a) {
    if (a === MAP.axes || !MAP.cur) return;
    $("blTip")?.classList.remove("on"); MAP.hover = -1;
    if (MAP.poly) { MAP.poly = null; showSel([]); }   // a drawn loop belonged to the old layout
    MAP.from = MAP.cur; MAP.to = mapTargets(a); MAP.axes = a; MAP.t0 = performance.now();
    document.querySelectorAll("#blAxes button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.axes === a)));
    if ($("blCustom")) $("blCustom").hidden = a !== "custom";
    requestAnimationFrame(animateMap);
  }
  function animateMap(now) {
    const k = Math.min(1, (now - MAP.t0) / MAP_MOVE_MS), e = k < .5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
    MAP.cur = MAP.to.map((p, i) => [MAP.from[i][0] + (p[0] - MAP.from[i][0]) * e, MAP.from[i][1] + (p[1] - MAP.from[i][1]) * e]);
    drawMap();
    if (k < 1 && $("blCv")) requestAnimationFrame(animateMap);
  }
  function sizeMap() {
    const cv = $("blCv"); if (!cv) return;
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const resized = Math.abs(r.width - MAP.W) > 1 || Math.abs(r.height - MAP.H) > 1;
    MAP.W = r.width; MAP.H = r.height; cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    cv.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
    // the dots are spread for the map's size in px: again at the new size, unless a layout change is still moving them
    if (resized && MAP.cur && BX.S.length && !(performance.now() - MAP.t0 < MAP_MOVE_MS)) MAP.cur = MAP.from = MAP.to = mapTargets(MAP.axes);
    drawMap();
  }
  function drawMap() {
    const cv = $("blCv"); if (!cv || !MAP.cur || !MAP.W) return;
    const ctx = cv.getContext("2d"), S = BX.S, { W, H } = MAP, dark = isDark();
    ctx.clearRect(0, 0, W, H);
    const P = MAP.cur.map(mapScreen), label = cssVar("--ink-2"), accent = cssVar("--accent"), ink = cssVar("--ink"), bg = cssVar("--sunk");
    if (MAP.poly) {   // the circled area stays faintly filled
      ctx.save(); ctx.fillStyle = accent; ctx.globalAlpha = .07; ctx.beginPath(); MAP.poly.forEach((p, k) => k ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); ctx.fill();
      ctx.globalAlpha = .4; ctx.strokeStyle = accent; ctx.setLineDash([4, 5]); ctx.stroke(); ctx.restore();
    }
    ctx.font = "600 11px InterApp, Inter, system-ui, sans-serif"; ctx.fillStyle = label;
    if (MAP.axes !== "alike") {
      const lo = mapScreen([0, 1]), hi = mapScreen([1, 0]);
      const ax = axisEnds("x"), ay = axisEnds("y");
      const xs = MAP.axes === "custom" ? [ax[1], ax[2]] : ["darker, minor keys", "brighter, major keys"];
      ctx.textAlign = "left"; ctx.fillText(xs[0], lo[0], lo[1] + 26); ctx.textAlign = "right"; ctx.fillText(xs[1], hi[0], lo[1] + 26);
      if (MAP.axes === "custom") { ctx.textAlign = "center"; ctx.fillText(ax[0], (lo[0] + hi[0]) / 2, lo[1] + 26); }
      ctx.save(); ctx.translate(lo[0] - 22, (lo[1] + hi[1]) / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center";
      ctx.fillText(MAP.axes === "custom" ? `${ay[1]}    ${ay[0].toLowerCase()}    ${ay[2]}` : "calmer    energy    louder", 0, 0); ctx.restore();
    }
    // (the Builder's playlist isn't marked here: with no key it read as random lit dots; the Builder's own map shows it)
    const mine = new Set();
    if (mine.size) {   // where the playlist lives: a soft cloud around its songs
      ctx.save(); ctx.globalCompositeOperation = dark ? "lighter" : "multiply";
      mine.forEach(i => { const [x, y] = P[i], g = ctx.createRadialGradient(x, y, 0, x, y, 28);
        g.addColorStop(0, dark ? "rgba(255,77,99,.16)" : "rgba(240,48,74,.12)"); g.addColorStop(1, "rgba(255,77,99,0)"); ctx.fillStyle = g; ctx.fillRect(x - 28, y - 28, 56, 56); });
      ctx.restore();
    }
    const pick = MAP.preview || new Set(MAP.sel), lit = MAP.lit, busy = pick.size > 0;
    const byArea = MAP.axes === "alike";   // area colours where area names are drawn; else genre colours (the side list is the key)
    S.forEach((s, i) => {
      if (!shownSong(s)) return;   // its genre is unticked
      const [x, y] = P[i], on = pick.has(i), inPl = mine.has(i), hov = i === MAP.hover, glow = lit && lit.has(i);
      const r = hov ? 6.5 : on ? 5.2 : glow ? 4.6 : inPl ? 4.2 : 3.2, hue = byArea ? (BX.areas[s.c]?.hue ?? 230) : genreHue(genreOf(s));
      const dim = (busy && !on && !inPl) || (lit && !glow && !on);
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7);
      ctx.fillStyle = `hsla(${hue}, 72%, ${dark ? 64 : 44}%, ${dim ? (lit ? .16 : .3) : 1})`;
      if (on || hov || glow) { ctx.save(); ctx.shadowColor = `hsl(${hue}, 80%, 60%)`; ctx.shadowBlur = 12; ctx.fill(); ctx.restore(); } else ctx.fill();
      if (on) { ctx.lineWidth = 2; ctx.strokeStyle = accent; ctx.beginPath(); ctx.arc(x, y, r + 2.6, 0, 7); ctx.stroke(); }
      else if (inPl) { ctx.lineWidth = 1.4; ctx.strokeStyle = ink; ctx.beginPath(); ctx.arc(x, y, r + 2.2, 0, 7); ctx.stroke(); }
    });
    if (MAP.axes === "alike") {   // each area's name at its middle; small areas and overlapping names are left out
      const groups = new Map();
      S.forEach((s, i) => { if (!shownSong(s)) return; const g = groups.get(s.c) || { x: 0, y: 0, n: 0 }; g.x += P[i][0]; g.y += P[i][1]; g.n++; groups.set(s.c, g); });
      ctx.font = "750 11.5px InterApp, Inter, system-ui, sans-serif"; ctx.textAlign = "center";
      const placed = [], minN = Math.max(5, S.length * 0.012);
      [...groups].sort((a, b) => b[1].n - a[1].n).forEach(([c, g]) => {
        const a = BX.areas[c]; if (!a || !a.label || g.n < minN) return;
        const w = ctx.measureText(a.label).width, x = g.x / g.n, y = g.y / g.n - 14, box = [x - w / 2 - 6, y - 12, x + w / 2 + 6, y + 4];
        if (placed.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return;
        placed.push(box);
        ctx.lineWidth = 4; ctx.lineJoin = "round"; ctx.strokeStyle = bg; ctx.strokeText(a.label, x, y);
        ctx.fillStyle = `hsl(${a.hue}, 70%, ${dark ? 74 : 32}%)`; ctx.fillText(a.label, x, y);
      });
    }
    if (MAP.stroke && MAP.stroke.length > 1) {
      ctx.save(); ctx.setLineDash([5, 5]); ctx.lineWidth = 1.6; ctx.strokeStyle = label; ctx.fillStyle = cssVar("--hover");
      ctx.beginPath(); MAP.stroke.forEach((p, k) => k ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
    }
  }
  function nearestDot(x, y, within = 12) {
    let best = -1, bd = within * within;
    MAP.cur.forEach((v, i) => { if (!shownSong(BX.S[i])) return; const p = mapScreen(v), d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < bd) { bd = d; best = i; } });
    return best;
  }
  export function insidePoly(poly, p) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c; } return c; }
  const inLoop = poly => MAP.cur.map((v, i) => i).filter(i => shownSong(BX.S[i]) && (!MAP.lit || MAP.lit.has(i)) && insidePoly(poly, mapScreen(MAP.cur[i])));
  // Up to `want` songs spread over the whole circled area (round-robin over a 6x6 grid, random within each cell),
  // no artist taking more than about 15%. Reroll draws again with a new seed; +10 takes more.
  function spreadPick(ids, want) {
    let seed = MAP.seed;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const cap = Math.max(2, Math.ceil(want * 0.15)), cells = new Map();
    const pts = ids.map(i => mapScreen(MAP.cur[i])), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), wx = (Math.max(...xs) - x0) / 6 + 1e-6, wy = (Math.max(...ys) - y0) / 6 + 1e-6;
    ids.forEach((i, k) => { const key = Math.min(5, Math.floor((pts[k][0] - x0) / wx)) * 6 + Math.min(5, Math.floor((pts[k][1] - y0) / wy)); (cells.get(key) || cells.set(key, []).get(key)).push([rnd(), i]); });
    const queues = [...cells.values()].map(q => q.sort((a, b) => a[0] - b[0]).map(x => x[1]));
    const out = [], per = new Map();
    let progress = true;
    while (out.length < want && progress) {
      progress = false;
      for (const q of queues) {
        while (q.length) { const i = q.shift(), a = BX.S[i].a; if ((per.get(a) || 0) >= cap) continue; per.set(a, (per.get(a) || 0) + 1); out.push(i); progress = true; break; }
        if (out.length >= want) break;
      }
    }
    MAP.pool = ids.length; return out;
  }
  function blRow(s, act) {   // a circled song: add it to the Builder's playlist, or take it out
    return h("div", { class: "bl-row" }, songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)),
      act === "add" ? h("button", { type: "button", title: "Add to the playlist", "aria-label": `Add ${s.t}`, onclick: () => plAdd([s.id]) }, icon("plus"))
        : h("button", { type: "button", title: "Take it out", "aria-label": `Remove ${s.t}`, onclick: () => plRemove(s.id) }, icon("x")));
  }
  function showSel(idx) {
    MAP.sel = idx;
    const panel = $("blSel"); if (!panel) return;
    panel.hidden = !idx.length;
    if (MAP.poly) panel.classList.toggle("left", MAP.poly.reduce((t, p) => t + p[0], 0) / MAP.poly.length > MAP.W / 2);
    if (!idx.length) { MAP.poly = null; drawMap(); return; }
    const songs = idx.map(i => BX.S[i]), total = songs.reduce((t, s) => t + (s.len || 0), 0);
    $("blSelTitle").textContent = `Circled · ${plural(idx.length, "song")} · ${Math.round(total / 60)} min`;
    $("blSelPool").textContent = MAP.pool > idx.length ? `${idx.length} of ${MAP.pool} in this area, spread out` : "";
    const byArea = new Map(); songs.forEach(x => byArea.set(x.c, (byArea.get(x.c) || 0) + 1));
    const groups = [...byArea].filter(([c, n]) => BX.areas[c] && n >= Math.max(3, idx.length * 0.15)).sort((a, b) => b[1] - a[1]);
    $("blGroups").hidden = groups.length < 2;
    $("blGroups").replaceChildren(h("span", { class: "note" }, "Two vibes here. Keep only:"), ...groups.map(([c, n]) => h("button", { type: "button",
      style: `border-color:hsl(${BX.areas[c].hue},60%,50%)`, onclick: () => showSel(idx.filter(i => BX.S[i].c === c)) }, `${BX.areas[c].label} ${n}`)));
    $("blMore").hidden = $("blReroll").hidden = !(MAP.pool > idx.length);
    $("blSelTags").replaceChildren(...vibeTags(songs, 4).map(t => h("span", { class: "chip acc" }, t)));
    $("blSelList").replaceChildren(...songs.map(s => blRow(s, PL.ids.includes(s.id) ? "remove" : "add")));
    drawMap();
  }
  function redrawLoop(more) {
    if (!MAP.poly) return;
    if (more) MAP.want += 10; else MAP.seed = (MAP.seed * 48271) % 2147483647;
    showSel(spreadPick(inLoop(MAP.poly), MAP.want));
  }
  function wireMap(cv) {
    let press = null;
    cv.addEventListener("pointerdown", e => {
      const r = cv.getBoundingClientRect(); press = { x: e.clientX - r.left, y: e.clientY - r.top, moved: false };
      MAP.stroke = [[press.x, press.y]]; cv.setPointerCapture(e.pointerId); $("blTip").classList.remove("on"); hearStop();
    });
    cv.addEventListener("pointermove", e => {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      if (press) {
        if (Math.hypot(x - press.x, y - press.y) > 5) press.moved = true;
        const last = MAP.stroke.at(-1);
        if (Math.hypot(x - last[0], y - last[1]) > 3) { MAP.stroke.push([x, y]); if (press.moved) MAP.preview = new Set(inLoop(MAP.stroke)); drawMap(); }
        return;
      }
      const i = nearestDot(x, y);
      if (i !== MAP.hover) { MAP.hover = i; drawMap(); }
      const tip = $("blTip");
      if (i < 0) { tip.classList.remove("on"); hearStop(); return; }
      hearSong(BX.S[i].id, cv);   // hover to hear (js/play.js): plays after the pointer rests
      const s = BX.S[i], area = BX.areas[s.c]?.label;
      tip.replaceChildren(songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a), h("span", {}, [s.g || area || "", s.bpm ? `${s.bpm} BPM` : ""].filter(Boolean).join(" · ")),
        s.hd?.length ? h("span", {}, `Heard: ${s.hd.join(", ")}`) : null));
      tip.classList.add("on");
      tip.style.left = Math.min(MAP.W - tip.offsetWidth - 8, x + 14) + "px"; tip.style.top = Math.max(8, y - 54) + "px";
    });
    cv.addEventListener("pointerleave", () => { hearStop(); if (!press) { MAP.hover = -1; $("blTip")?.classList.remove("on"); drawMap(); } });
    cv.addEventListener("pointerup", () => {
      if (!press) return;
      const p = press, stroke = MAP.stroke; press = null; MAP.stroke = null; MAP.preview = null;
      if (!p.moved) {   // a click shows that song's album at the side
        const i = nearestDot(p.x, p.y);
        if (i >= 0) showAlbumSide(BX.S[i]);
        drawMap(); return;
      }
      MAP.want = 30;
      const ids = spreadPick(inLoop(stroke), MAP.want);
      MAP.poly = ids.length ? stroke : null;
      showSel(ids);
      if (!ids.length) toast(MAP.lit ? "None of the lit songs are inside that loop" : "No songs inside that loop");
    });
    cv.addEventListener("keydown", e => { if (e.key === "Escape") { press = null; MAP.stroke = null; MAP.preview = null; drawMap(); } });
    cv.addEventListener("contextmenu", e => {   // a dot: Start a playlist from it / Add to playlist; the circled songs when it's one of them
      const r = cv.getBoundingClientRect(), i = nearestDot(e.clientX - r.left, e.clientY - r.top);
      if (i < 0) return;
      const circled = MAP.sel.includes(i) ? MAP.sel.map(k => BX.S[k].id) : [BX.S[i].id];
      songsMenu(e, circled);
    });
  }
  // vibe: light up songs whose tags match every typed word (or a mood word: its measured ranges, in this library)
  function onVibe(e) {
    const q = e.target.value.toLowerCase().trim(), out = $("blVibeN"), sugg = $("blSugg"), S = BX.S;
    const show = (n, title) => { out.hidden = false; out.textContent = n ? plural(n, "song") : "none"; out.title = title || ""; };
    if (q.length < 2) { MAP.lit = null; out.hidden = true; sugg.hidden = true; drawMap(); return; }
    const mood = MOODS[q];
    if (mood) {
      MAP.lit = new Map(); S.forEach((s, i) => { if (shownSong(s) && inMood(s, mood)) MAP.lit.set(i, mood.tags.some(t => s.tm.has(t)) ? 1 : .6); });
      show(MAP.lit.size, `“${q}” here means ${mood.say}, compared with the rest of your library`);
      sugg.replaceChildren(h("span", { class: "chip acc" }, `${q}: ${mood.say} for your library`)); sugg.hidden = false; drawMap(); return;
    }
    const words = BX.tagCount.has(q) ? [q] : q.split(/[\s,]+/).filter(w => w.length > 1);
    const flat = x => x.replace(/[\s-]+/g, "");
    const fits = (t, w) => !BX.common.has(t) && (t.startsWith(w) || flat(t).startsWith(flat(w)) || t.split(/[\s-]+/).some(x => x.startsWith(w)));
    MAP.lit = new Map();
    S.forEach((s, i) => { if (!shownSong(s)) return; const hits = words.filter(w => s.tags.some(([t]) => fits(t, w))).length; if (hits) MAP.lit.set(i, hits / words.length); });
    const last = words.at(-1) || "";
    let tags = [...BX.tagCount].filter(([t]) => !BX.common.has(t) && t !== q && fits(t, last)).sort((a, b) => b[1] - a[1]).slice(0, 7);
    const moods = Object.keys(MOODS).filter(m => m.startsWith(last) && m !== q).slice(0, 3);
    if (!tags.length && !moods.length) tags = [...BX.tagCount].filter(([t]) => !BX.common.has(t) && t[0] === last[0]).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const pickT = t => { const v = $("blVibe"); v.value = t; v.dispatchEvent(new Event("input")); };
    sugg.replaceChildren(...moods.map(m => h("button", { type: "button", onclick: () => pickT(m) }, m, h("b", {}, " mood"))),
      ...tags.map(([t, n]) => h("button", { type: "button", onclick: () => pickT(t) }, t, h("b", {}, ` ${n}`))));
    sugg.hidden = !sugg.children.length;
    show(MAP.lit.size, words.some(w => BX.common.has(w)) ? "Nearly every song has that tag, so it can't pick songs out" : "");
    drawMap();
  }


  // ---- the song table: every song with how it sounds, sortable and filterable ----
  const rNum = (v, dflt) => (v === "" || v == null || isNaN(+v)) ? dflt : +v;   // a blank box means no limit
  export const TB = { pane: (() => { try { return localStorage.getItem("phx-builder-pane") === "table" ? "table" : "map"; } catch (e) { return "map"; } })(),
    sort: "e", dir: -1, q: "", bpm0: "", bpm1: "", e0: "", limit: 300 };
  const TB_COLS = [   // key, header, sort value, first click direction, tooltip
    ["t", "Song", s => s.t.toLowerCase(), 1, ""], ["g", "Genre", s => s.g || "~", 1, ""],
    ["c", "Area", s => BX.areas[s.c]?.label || "~", 1, "The group it sits in on the map"],
    ["bpm", "BPM", s => s.bpm, -1, "Measured tempo (sometimes reads double or half speed)"],
    ["e", "Energy", s => s.e, -1, "Loudness, ranked against your other songs (100 = loudest)"],
    ["m", "Mood", s => s.m, -1, "Darker (minor, dull) to brighter (major, sparkly), ranked against your other songs"],
    ["d", "Beat", s => s.d, -1, "How clear and steady the beat is, ranked"],
    ["b", "Bright", s => s.b, -1, "How much treble and sparkle, ranked"],
    ["v", "Vocals", s => s.v, -1, "Singing or rapping heard, ranked (low = instrumental). Needs listening on (Preferences)"],
    ["r", "Rap", s => s.r, -1, "Rapping or speech heard, ranked. Needs listening on (Preferences)"],
    ["el", "Electronic", s => s.el, -1, "Electronic sounds over acoustic instruments, ranked (low = acoustic). Needs listening on (Preferences)"],
    ["dn", "Dance", s => s.dn, -1, "Dance music heard plus a steady beat, ranked. Needs listening on (Preferences)"],
    ["len", "Length", s => s.len || 0, -1, ""]];
  function tableRows() {
    const words = norm(TB.q).split(" ").filter(Boolean), lo = rNum(TB.bpm0, 0), hi = rNum(TB.bpm1, 999), em = rNum(TB.e0, 0) / 100;
    let rows = BX.S.filter(s => shownSong(s) && (!s.bpm || (s.bpm >= lo && s.bpm <= hi)) && s.e >= em &&
      words.every(w => norm(`${s.t} ${s.a} ${s.g || ""} ${s.tags.map(t => t[0]).join(" ")}`).includes(w)));
    const col = TB_COLS.find(c => c[0] === TB.sort);
    if (col) rows = rows.slice().sort((a, b) => { const x = col[2](a), y = col[2](b); return (x > y ? 1 : x < y ? -1 : 0) * TB.dir; });
    return rows;
  }
  function renderTable() {
    const body = $("blTbody"); if (!body) return;
    const rows = tableRows(), shown = rows.slice(0, TB.limit), inPl = new Set(PL.ids);
    $("blTCount").textContent = rNum(TB.bpm0, 0) > rNum(TB.bpm1, 999) ? "The lowest BPM is above the highest" : `${rows.length.toLocaleString()} of ${BX.S.length.toLocaleString()} songs`
      + (GF.size ? ` (${plural([...GF].filter(g => BX.S.some(s => genreOf(s) === g)).length, "genre")} hidden)` : "");
    const WIDTH = { g: 86, c: 124, bpm: 52, e: 54, m: 54, d: 54, b: 54, v: 54, r: 54, el: 66, dn: 54, len: 58 };   // the song column takes the rest (.tbl min-width)
    $("blThead").replaceChildren(h("tr", {}, h("th", { style: "width:42px" }), ...TB_COLS.map(([k, name, , first, tip]) =>
      h("th", { class: "sortable", style: WIDTH[k] ? `width:${WIDTH[k]}px` : null, title: tip || null, "aria-sort": TB.sort === k ? (TB.dir > 0 ? "ascending" : "descending") : null,
        onclick: () => { TB.dir = TB.sort === k ? -TB.dir : first; TB.sort = k; renderTable(); } }, name + (TB.sort === k ? (TB.dir > 0 ? " ↑" : " ↓") : "")))));
    const bar = v => h("span", { class: "bl-bar-v" }, h("span", { style: `--v:${Math.round(v * 100)}%` }), h("small", {}, Math.round(v * 100)));
    const heardBar = (s, v) => s.ls ? bar(v) : h("span", { class: "dim", title: "Not heard yet" }, "–");
    body.replaceChildren(...shown.map(s => { const mine = inPl.has(s.id), area = BX.areas[s.c];
      return h("tr", { class: "r" + (mine ? " in" : ""), "data-hear": s.id, onclick: e => { if (!e.target.closest("button, a")) showAlbumSide(s); } },
        h("td", {}, h("button", { type: "button", class: "bl-add", "aria-pressed": String(mine), "aria-label": `${mine ? "Remove" : "Add"} ${s.t}`, title: mine ? "In the playlist: click to take it out" : "Add to the playlist",
          onclick: () => mine ? plRemove(s.id) : plAdd([s.id], true) }, icon(mine ? "check" : "plus"))),
        h("td", { class: "bl-t" }, h("div", {}, songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, libArtistLink(s.a))))),
        h("td", { class: "dim" }, s.g || "–"),
        h("td", { class: "dim" }, area ? [h("i", { class: "bl-dot", style: `background:hsl(${area.hue},70%,55%)` }), area.label] : "–"),
        h("td", { class: "time" }, s.bpm || "–"), h("td", {}, bar(s.e)), h("td", {}, bar(s.m)), h("td", {}, bar(s.d)), h("td", {}, bar(s.b)),
        ...["v", "r", "el", "dn"].map(k => h("td", {}, heardBar(s, s[k]))),
        h("td", { class: "time" }, mins(s.len || 0))); }),
      ...(rows.length > shown.length ? [h("tr", {}, h("td", { colspan: 14, style: "text-align:center;padding:12px" },
        h("button", { type: "button", class: "btn small", onclick: () => { TB.limit += 300; renderTable(); } }, `Show more (${(rows.length - shown.length).toLocaleString()} left)`)))] : []));
  }
  function tableCard() {
    const box = (key, label, ph) => h("input", { type: "number", class: "bl-tnum", value: TB[key], placeholder: ph, "aria-label": label,
      oninput: e => { TB[key] = e.target.value; TB.limit = 300; renderTable(); } });
    let armed = false;
    return h("section", { class: "bl-map bl-table", "aria-label": "Every song and how it sounds" },
      h("div", { class: "bl-bar" },
        h("label", { class: "bl-vibebox" }, icon("search"), h("input", { type: "search", class: "bl-vibe", id: "blTq", value: TB.q, autocomplete: "off",
          placeholder: "Filter by title, artist, genre or tag", "aria-label": "Filter the songs", oninput: e => { TB.q = e.target.value; TB.limit = 300; renderTable(); } })),
        h("span", { class: "note" }, "BPM"), box("bpm0", "Slowest BPM", "from"), box("bpm1", "Fastest BPM", "to"),
        h("span", { class: "note" }, "Energy at least"), box("e0", "Lowest energy, 0 to 100", "0"),
        h("button", { class: "btn small", type: "button", id: "blAddShown", onclick: () => {
          const rows = tableRows();
          if (!rows.length) { toast("No songs match the filters"); return; }
          if (rows.length > 100 && !armed) { armed = true; toast(`That's ${rows.length.toLocaleString()} songs. Click again to add them all`); setTimeout(() => { armed = false; }, 4000); return; }
          plAdd(rows.map(s => s.id)); } }, icon("plus"), "Add All Shown")),
      h("p", { class: "note", id: "blTCount" }),
      h("div", { class: "bl-split" }, genreList(), h("div", { class: "bl-tscroll" }, h("table", { class: "tbl" }, h("thead", { id: "blThead" }), h("tbody", { id: "blTbody" })))));
  }
  export function showPane(which) {
    TB.pane = which; try { localStorage.setItem("phx-builder-pane", which); } catch (e) {}
    document.querySelectorAll("#blPane button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.pane === which)));
    const old = document.querySelector("#view .bl-map"); if (!old) return;
    if (which === "table") { old.replaceWith(tableCard()); renderTable(); return; }
    const viz = { eras: ["exEras", "Your songs by release year, stacked by genre. Hover for a year's genres; click to list that year's songs."],
      stars: ["exStars", "Each star is an artist, placed where their songs sit on the map and sized by songs; lines join artists that sound alike. Click a star for its sound and songs."],
      tree: ["exTree", "Genre, then map area, then artist: each box is sized by its songs. Click an artist."],
      sound: ["exSound", "How each genre spreads along one measurement (the line marks its middle). Click a genre to list its songs."] }[which];
    if (viz) { old.replaceWith(vizCard(...viz)); watchPane(viz[0]); renderPane(); return; }
    old.replaceWith(mapCard());
    const cv = $("blCv"); wireMap(cv);
    hearRing(cv.parentElement, id => { const i = BX.S.findIndex(s => s.id === id); return i >= 0 && MAP.cur?.[i] ? mapScreen(MAP.cur[i]) : null; });
    new ResizeObserver(() => sizeMap()).observe(cv); sizeMap(); showSel(MAP.sel);
  }

  function mapCard() {
    const axes = [["alike", "Sounds alike", "Songs that sound alike sit close together; the directions don't mean anything"],
      ["mood", "Mood × Energy", "Measured: darker to brighter across, calmer to louder up"],
      ["custom", "Custom", "Choose what goes across and what goes up: a measurement, the year, or two tags (folk ↔ electronic)"]];
    const unmeasured = BX.total - BX.measured;
    const pickAxis = (which, label) => h("select", { class: "btn small", id: which === "x" ? "blAxisX" : "blAxisY", "aria-label": label,
      onchange: e => setCustomAxis(which, e.target.value) }, Object.entries(AXIS_ATTRS).map(([k, [name]]) => h("option", { value: k, selected: CUSTOM[which] === k }, name)));
    const tagBoxes = (which, label) => {   // "folk ↔ electronic": typed or picked from your tags; Enter or leaving the box applies it
      const apply = () => { const v = [...box.querySelectorAll("input")].map(i => i.value.trim().toLowerCase());
        if (v.join("\u0000") === CUSTOM[which + "t"].join("\u0000")) return;
        CUSTOM[which + "t"] = v; setCustomAxis(which, "tags"); };
      const inp = (k, ph) => h("input", { type: "text", class: "bl-tagend", list: "blTagList", value: CUSTOM[which + "t"][k], placeholder: ph, autocomplete: "off",
        "aria-label": `${label}: tag at the ${k ? "far" : "near"} end`, onchange: apply, onkeydown: e => { if (e.key === "Enter") apply(); } });
      const box = h("span", { class: "bl-tagpair", id: which === "x" ? "blTagsX" : "blTagsY", hidden: CUSTOM[which] !== "tags" }, inp(0, which === "x" ? "left" : "bottom"), "↔", inp(1, which === "x" ? "right" : "top"));
      return box;
    };
    const tagList = h("datalist", { id: "blTagList" }, [...BX.tagCount].filter(([t]) => !BX.common.has(t)).sort((a, b) => b[1] - a[1]).slice(0, 300).map(([t, n]) => h("option", { value: t }, `${n} songs`)));
    const selIds = () => MAP.sel.map(i => BX.S[i].id);
    return h("section", { class: "bl-map", "aria-label": "Map of your library" },
      h("div", { class: "bl-bar" },
        hearButton(),
        h("div", { class: "seg", id: "blAxes", role: "group", "aria-label": "Layout" }, axes.map(([k, t, tt]) =>
          h("button", { type: "button", "data-axes": k, "aria-pressed": String(MAP.axes === k), title: tt, onclick: () => setMapAxes(k) }, t))),
        h("span", { class: "row", id: "blCustom", hidden: MAP.axes !== "custom", style: "gap:6px" },
          h("span", { class: "note" }, "Across"), pickAxis("x", "What goes across"), tagBoxes("x", "Across"),
          h("span", { class: "note" }, "Up"), pickAxis("y", "What goes up"), tagBoxes("y", "Up"), tagList),
        h("label", { class: "bl-vibebox" }, icon("search"), h("input", { type: "search", id: "blVibe", class: "bl-vibe", autocomplete: "off",
          placeholder: "Light up a vibe: a tag or a mood (indie folk, rainy, gym…)", "aria-label": "Light up songs by tag or mood", oninput: onVibe }),
          h("span", { class: "chip mute", id: "blVibeN", hidden: true }))),
      h("div", { class: "bl-sugg", id: "blSugg", hidden: true }),
      h("div", { class: "bl-split" }, genreList(), h("div", { class: "bl-stage" }, h("canvas", { id: "blCv", tabindex: "0", "aria-label": "Map of your songs: click a dot to see its album, draw a loop to circle a vibe" }),
        h("div", { class: "bl-tip", id: "blTip" }),
        h("aside", { class: "bl-sel", id: "blSel", hidden: true, "aria-label": "Circled songs" },
          h("div", { class: "bl-selhead" }, h("b", { id: "blSelTitle" }), h("button", { class: "btn small", type: "button", title: "Clear the circle", onclick: () => showSel([]) }, icon("x"))),
          h("p", { class: "note", id: "blSelPool" }), h("div", { class: "bl-groups", id: "blGroups", hidden: true }), h("div", { class: "bl-tags", id: "blSelTags" }),
          h("div", { class: "bl-list", id: "blSelList" }),
          h("div", { class: "row" },
            h("button", { class: "btn primary small", type: "button", id: "blNewPl", title: "Start a new playlist with these songs in the Playlist Builder", onclick: () => newPlaylistFrom(selIds()) }, "New Playlist"),
            h("button", { class: "btn small", type: "button", id: "blAddAll", title: "Add them to the playlist you're building", onclick: () => plAdd(selIds()) }, icon("plus"), "Add"),
            h("button", { class: "btn small", type: "button", title: "Play them", onclick: () => playSongs(selIds()) }, icon("play")),
            h("button", { class: "btn small", type: "button", id: "blReroll", title: "A different spread of songs from the same area", onclick: () => redrawLoop(false) }, icon("refresh")),
            h("button", { class: "btn small", type: "button", id: "blMore", title: "Take 10 more from the area", onclick: () => redrawLoop(true) }, "+10"))))),
      h("p", { class: "note" }, "Click a dot to see its album. Draw a loop around dots to circle a vibe."
        + (unmeasured > 0 ? ` ${plural(unmeasured, "song")} haven't been measured yet, so their energy and tempo count as average until the next download measures them.` : "")));
  }
