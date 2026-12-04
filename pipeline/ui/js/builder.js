// Playlist Builder: the playlist, the map, Recipe, files, the song table and the Builder page.
// One of the page's plain scripts, loaded in a fixed order by index.html; they share one scope.
"use strict";
  // ---------- Playlist Builder: circle a vibe on a map of your library, or describe it in Recipe ----------
  // The map comes from playlistmap.py (Python builds it once per library change): areas named after their tags,
  // positions for three layouts, each song's similar songs, and how it sounds (energy, brightness, beat, mood,
  // BPM; ranked within YOUR library). Playlists are saved as .m3u8 files in the music folder's Playlists.
  // e energy, m mood (darker..brighter), t tempo, d beat: ranks 0-1 within this library; heard by sound_measuring/listen.py
  // (listening on): v vocals, r rap/spoken, el electronic (low = acoustic), dn danceable
  const HEARD_KEYS = ["v", "r", "el", "dn"];
  const MOODS = {
    rainy: { e: [0, .4], m: [0, .5], tags: ["acoustic", "piano", "jazz", "mellow", "sad", "chill", "ambient", "lo-fi"], say: "calm and darker" },
    calm: { e: [0, .35], tags: ["chill", "mellow", "acoustic", "ambient"], say: "calm" },
    chill: { e: [0, .45], tags: ["chill", "lo-fi", "mellow", "chillout"], say: "calm" },
    sad: { m: [0, .35], e: [0, .55], tags: ["sad", "melancholy", "emotional", "ballad"], say: "darker, not loud" },
    happy: { m: [.6, 1], e: [.4, 1], tags: ["happy", "upbeat", "summer", "feel good"], say: "brighter, lively" },
    summer: { m: [.55, 1], e: [.45, 1], tags: ["summer", "upbeat", "latin", "reggae"], say: "brighter, lively" },
    gym: { e: [.7, 1], t: [.55, 1], tags: ["workout", "edm", "hard rock", "metal", "rap", "dance"], say: "loud and fast" },
    workout: { e: [.7, 1], t: [.55, 1], tags: ["workout", "edm", "dance", "rap"], say: "loud and fast" },
    energetic: { e: [.7, 1], tags: ["upbeat", "energetic"], say: "loud" },
    party: { e: [.6, 1], dn: [.6, 1], tags: ["party", "dance", "club", "house"], say: "loud and danceable" },
    dance: { dn: [.65, 1], e: [.4, 1], tags: ["dance", "house", "disco", "club"], say: "danceable" },
    focus: { e: [0, .5], v: [0, .4], tags: ["instrumental", "ambient", "lo-fi", "jazz", "piano"], say: "calm, few or no vocals" },
    study: { e: [0, .5], v: [0, .35], tags: ["instrumental", "lo-fi", "ambient", "classical"], say: "calm, few or no vocals" },
    sleep: { e: [0, .2], t: [0, .45], tags: ["ambient", "piano", "sleep"], say: "very calm and slow" },
    acoustic: { el: [0, .3], e: [0, .65], tags: ["acoustic", "folk", "singer-songwriter", "unplugged"], say: "acoustic instruments, not loud" },
    instrumental: { v: [0, .2], tags: ["instrumental", "classical", "jazz", "post-rock", "soundtrack"], say: "no singing" },
    rap: { r: [.75, 1], tags: ["rap", "hip-hop", "hip hop", "trap"], say: "rapping" },
    electronic: { el: [.75, 1], tags: ["electronic", "edm", "house", "techno", "synthpop"], say: "electronic sounds" },
  };
  Object.assign(MOODS, { rain: MOODS.rainy, relax: MOODS.calm, relaxing: MOODS.calm, pump: MOODS.gym, hype: MOODS.energetic, upbeat: MOODS.happy,
    unplugged: MOODS.acoustic, "hip hop": MOODS.rap, edm: MOODS.electronic });
  const MOOD_CHIPS = ["rainy", "calm", "sad", "happy", "focus", "acoustic", "gym", "party"];
  const BX = { forL: null, loading: null, S: [], byId: new Map(), areas: [], tagCount: new Map(), common: new Set(), bpmRank: new Map(), measured: 0, total: 0 };
  const PL = (() => { try { const s = JSON.parse(localStorage.getItem("phx-builder") || "null");
    if (s && Array.isArray(s.ids)) return { ids: s.ids, name: s.name || "New playlist", from: s.from || "", past: [] }; } catch (e) {}
    return { ids: [], name: "New playlist", from: "", past: [] }; })();
  const MAP = { axes: "alike", cur: null, from: null, to: null, t0: 0, stroke: null, sel: [], pool: 0, want: 30, seed: 7, preview: null, poly: null, hover: -1, lit: null, W: 0, H: 0 };
  const RX = { tags: new Map(), mood: "", e0: "", e1: "", b0: "", b1: "", cap: 3, size: 50, open: false, filled: false };
  let saveArmed = "";   // a name the next Save may replace (asked once)
  // genres unticked in the side list: their songs leave the map and the table (Recipe's Refill still uses everything)
  const GF = (() => { try { return new Set(JSON.parse(localStorage.getItem("phx-builder-genres") || "[]")); } catch (e) { return new Set(); } })();
  const genreOf = s => s.g || "No genre";
  const shownSong = s => !GF.has(genreOf(s));
  const genreHue = g => { const k = g.toLowerCase(); if (k in FAMILY_HUE) return FAMILY_HUE[k]; let x = 0; for (const c of k) x = (x * 31 + c.charCodeAt(0)) % 360; return x; };
  function genreList() {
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

  function savePL() { try { localStorage.setItem("phx-builder", JSON.stringify({ ids: PL.ids, name: PL.name, from: PL.from })); } catch (e) {} }
  function builderData() {
    if (BX.forL !== L) BX.loading = null;   // the library reloaded (a download): the map may have changed
    if (BX.loading) return BX.loading;
    BX.forL = L;
    const get = IN_APP ? apiReady.then(() => window.pywebview.api.playlist_map())
      : fetch("playlistmap.json").then(r => { if (!r.ok) throw new Error("the sample map isn't here"); return r.json(); });
    BX.loading = get.then(d => { prepareMap(d); return d; }, e => { BX.loading = null; throw e; });
    return BX.loading;
  }
  function prepareMap(d) {
    const at = new Map(L.songs.map((s, i) => [s.id, i]));
    const pos = new Int32Array(d.songs.length).fill(-1), S = [];
    d.songs.forEach((m, k) => { const i = at.get(m.id); if (i == null) return; const s = L.songs[i];
      pos[k] = S.length; S.push({ ...m, t: s.t, a: s.a, aid: s.aid, ft: s.ft, al: s.al, alb: s.alb, len: s.len, g: s.g, yr: s.y, add: s.add, tm: new Map(m.tags) }); });
    S.forEach(s => { s.nb = s.nb.map(j => pos[j]).filter(j => j >= 0); });
    BX.S = S; BX.byId = new Map(S.map(s => [s.id, s])); BX.areas = d.areas || [];
    BX.measured = d.measured || 0; BX.heard = d.heard || 0; BX.total = d.total || S.length;
    BX.tagCount = new Map(); S.forEach(s => s.tags.forEach(([t]) => BX.tagCount.set(t, (BX.tagCount.get(t) || 0) + 1)));
    BX.common = new Set([...(d.common || []), ...[...BX.tagCount].filter(([, n]) => n > S.length * 0.6).map(([t]) => t)]);
    BX.bpmRank = new Map(); S.slice().sort((a, b) => a.bpm - b.bpm).forEach((s, i) => BX.bpmRank.set(s.id, i / Math.max(1, S.length - 1)));
    // ranks 0-1 for the Custom layout's axes that aren't ranks already; songs without a value sit in the middle
    const rankBy = f => { const have = S.filter(s => f(s)), m = new Map(); have.slice().sort((a, b) => f(a) - f(b)).forEach((s, i) => m.set(s.id, i / Math.max(1, have.length - 1))); return m; };
    BX.rank = { bpm: BX.bpmRank, len: rankBy(s => s.len), y: rankBy(s => s.yr) };   // (yr: s.y is the map position)
    PL.ids = PL.ids.filter(id => BX.byId.has(id));
    MAP.cur = MAP.from = MAP.to = S.map(s => mapTarget(s, MAP.axes)); MAP.sel = []; MAP.poly = null; MAP.lit = null;
  }

  // similarity: kept Last.fm tags (75%) + measured sound (25%); double-time tempo counts as close
  const tempoGap = (a, b) => { const d = Math.abs(Math.log2(a.bpm || 120) - Math.log2(b.bpm || 120)) % 1; return Math.min(d, 1 - d); };
  function tagSim(a, b) { let s = 0; for (const [t, w] of a.tags) { const v = b.tm.get(t); if (v) s += w * v; } return s; }
  function soundSim(a, b) { const d = (a.e - b.e) ** 2 + (a.b - b.b) ** 2 + (a.d - b.d) ** 2 + (a.m - b.m) ** 2 + (2 * tempoGap(a, b)) ** 2; return Math.exp(-d / 0.25); }
  const vibeSim = (a, b) => 0.75 * tagSim(a, b) + 0.25 * soundSim(a, b);
  function vibeTags(songs, n = 5) {
    const w = new Map(); songs.forEach(s => s.tags.forEach(([t, v]) => { if (!BX.common.has(t)) w.set(t, (w.get(t) || 0) + v); }));
    return [...w].sort((a, b) => b[1] - a[1]).slice(0, n).map(([t]) => t);
  }
  function inMood(s, mood) {
    const v = { e: s.e, m: s.m, d: s.d, t: BX.bpmRank.get(s.id) ?? .5, v: s.v, r: s.r, el: s.el, dn: s.dn };
    let keys = ["e", "m", "d", "t", ...HEARD_KEYS].filter(k => mood[k]);
    if (!s.ls && keys.some(k => HEARD_KEYS.includes(k))) {   // not heard yet: judged on the rest, or left out if that's all there is
      keys = keys.filter(k => !HEARD_KEYS.includes(k));
      if (!keys.length) return false;
    }
    return keys.every(k => v[k] >= mood[k][0] && v[k] <= mood[k][1]);
  }
  const songCover = s => cover(L.albums[s.alb], "art");

  // ---- the playlist: every change can be undone (Undo or Ctrl+Z) ----
  function plRemember(label) { PL.past.push({ ids: PL.ids.slice(), name: PL.name, from: PL.from, label }); if (PL.past.length > 50) PL.past.shift(); }
  function plChanged() { savePL(); renderPl(); drawMap(); if (RX.open) renderRecipe(); if (TB.pane === "table") renderTable(); renderSuggest(); drawMini(); }
  function plAdd(ids, quiet) {
    const fresh = ids.filter(id => BX.byId.has(id) && !PL.ids.includes(id));
    if (!fresh.length) { if (!quiet) toast("Already in the playlist"); return; }
    plRemember(fresh.length === 1 ? `Adding ${BX.byId.get(fresh[0]).t}` : `Adding ${fresh.length} songs`);
    PL.ids.push(...fresh); plChanged();
    if (!quiet) toast(fresh.length === 1 ? `Added ${BX.byId.get(fresh[0]).t}` : `Added ${fresh.length} songs`);
  }
  function plRemove(id) { const s = BX.byId.get(id); plRemember(`Removing ${s ? s.t : "a song"}`); PL.ids = PL.ids.filter(x => x !== id); plChanged(); }
  function plUndo() {
    const prev = PL.past.pop(); if (!prev) { toast("Nothing to undo"); return; }
    PL.ids = prev.ids; PL.name = prev.name; PL.from = prev.from ?? PL.from; if ($("blName")) $("blName").value = PL.name; plChanged(); toast(`${prev.label} undone`);
  }
  addEventListener("keydown", e => {
    if (!(location.hash || "").startsWith("#builder") || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || e.target.matches?.("input, textarea")) return;
    e.preventDefault(); plUndo();
  });
  function blRow(s, act) {
    return h("div", { class: "bl-row" }, songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)),
      act === "add" ? h("button", { type: "button", title: "Add to the playlist", "aria-label": `Add ${s.t}`, onclick: () => plAdd([s.id]) }, icon("plus"))
        : h("button", { type: "button", title: "Take it out", "aria-label": `Remove ${s.t}`, onclick: () => plRemove(s.id) }, icon("x")));
  }
  const PL_SHOW = 300;
  function renderPl() {
    const list = $("blPlList"); if (!list) return;
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean), total = songs.reduce((t, s) => t + (s.len || 0), 0);
    $("blPlMeta").textContent = (songs.length ? `${plural(songs.length, "song")} · ${total >= 3600 ? `${Math.floor(total / 3600)} h ` : ""}${Math.round(total % 3600 / 60)} min` : "Empty")
      + (PL.from ? ` · from “${PL.from}”` : "");
    $("blClose").hidden = !songs.length && !PL.from && PL.name === "New playlist";
    const row = s => h("div", { class: "pb-row" }, songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)), h("span", { class: "dim" }, s.al || ""),
      h("span", { class: "dim" }, mins(s.len || 0)), h("button", { type: "button", title: "Take it out", "aria-label": `Remove ${s.t}`, onclick: () => plRemove(s.id) }, icon("x")));
    list.replaceChildren(...(songs.length ? songs.slice(0, PL_SHOW).map(row)
      : [h("p", { class: "note pb-empty" }, "Empty. Find songs to add, pick a mood on the right, or circle songs on the map in Explore.")]),
      ...(songs.length > PL_SHOW ? [h("p", { class: "note" }, `…and ${songs.length - PL_SHOW} more`)] : []));   // (replaceChildren prints a null)
    $("blSave").disabled = !songs.length;
    $("blUndo").disabled = !PL.past.length;
  }

  // ---- the map ----
  // Custom layout: any two of the table's attributes, each ranked within your library (so the dots spread evenly)
  const AXIS_ATTRS = { e: ["Energy", "calmer", "louder"], m: ["Mood", "darker", "brighter"], d: ["Beat", "looser", "steadier beat"],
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
  function mapTarget(s, axes) {
    if (axes === "mood") return [s.m, 1 - s.e];
    if (axes === "custom") {   // a little jitter from the song id, so equal values don't stack on one spot
      const j = k => (((s.id * (k ? 2654435761 : 40503)) >>> 0) % 1000 / 1000 - .5) * .012;
      return [Math.min(1, Math.max(0, attrVal(s, CUSTOM.x, "x") + j(0))), Math.min(1, Math.max(0, 1 - attrVal(s, CUSTOM.y, "y") + j(1)))];
    }
    return [s.x, s.y];
  }
  function setCustomAxis(which, key) {
    CUSTOM[which] = key;
    if (key === "tags" && !CUSTOM[which + "t"].every(Boolean)) CUSTOM[which + "t"] = defaultTagPair(which === "y" ? CUSTOM.xt : CUSTOM.yt);
    try { localStorage.setItem("phx-builder-axes", JSON.stringify(CUSTOM)); } catch (e) {}
    const tb = $(which === "x" ? "blTagsX" : "blTagsY");
    if (tb) { tb.hidden = key !== "tags"; tb.querySelectorAll("input").forEach((inp, k) => { inp.value = CUSTOM[which + "t"][k]; }); }
    if (MAP.axes !== "custom") { setMapAxes("custom"); return; }
    if (MAP.poly) { MAP.poly = null; showSel([]); }
    MAP.from = MAP.cur; MAP.to = BX.S.map(s => mapTarget(s, "custom")); MAP.t0 = performance.now();
    requestAnimationFrame(animateMap);
  }
  // the mockup only (never the app): where each song sits on the map now, for dev/gui-mockup/tests/builder_test.mjs
  if (!IN_APP) window.__phxMap = () => BX.S.map((s, i) => ({ tm: Object.fromEntries(s.tm), x: MAP.cur?.[i]?.[0], y: MAP.cur?.[i]?.[1], el: s.el, ls: s.ls }));
  const BL_PAD = 40;
  function mapScreen(v) {   // the whole stage is the map; the circled-songs panel opens on the side away from the loop
    return [BL_PAD + v[0] * (MAP.W - 2 * BL_PAD), BL_PAD + 18 + v[1] * (MAP.H - 2 * BL_PAD - 30)];
  }
  const cssVar = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const isDark = () => document.documentElement.dataset.theme === "dark" || (document.documentElement.dataset.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  function setMapAxes(a) {
    if (a === MAP.axes || !MAP.cur) return;
    $("blTip")?.classList.remove("on"); MAP.hover = -1;
    if (MAP.poly) { MAP.poly = null; showSel([]); }   // a drawn loop belonged to the old layout
    MAP.from = MAP.cur; MAP.to = BX.S.map(s => mapTarget(s, a)); MAP.axes = a; MAP.t0 = performance.now();
    document.querySelectorAll("#blAxes button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.axes === a)));
    if ($("blCustom")) $("blCustom").hidden = a !== "custom";
    requestAnimationFrame(animateMap);
  }
  function animateMap(now) {
    const k = Math.min(1, (now - MAP.t0) / 700), e = k < .5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
    MAP.cur = MAP.to.map((p, i) => [MAP.from[i][0] + (p[0] - MAP.from[i][0]) * e, MAP.from[i][1] + (p[1] - MAP.from[i][1]) * e]);
    drawMap();
    if (k < 1 && $("blCv")) requestAnimationFrame(animateMap);
  }
  function sizeMap() {
    const cv = $("blCv"); if (!cv) return;
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    MAP.W = r.width; MAP.H = r.height; cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    cv.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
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
    const mine = new Set(PL.ids.map(id => BX.byId.get(id)).filter(Boolean).map(s => S.indexOf(s)));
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
  function insidePoly(poly, p) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c; } return c; }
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
      MAP.stroke = [[press.x, press.y]]; cv.setPointerCapture(e.pointerId); $("blTip").classList.remove("on");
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
      if (i < 0) { tip.classList.remove("on"); return; }
      const s = BX.S[i], area = BX.areas[s.c]?.label;
      tip.replaceChildren(songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a), h("span", {}, [s.g || area || "", s.bpm ? `${s.bpm} BPM` : ""].filter(Boolean).join(" · ")),
        s.hd?.length ? h("span", {}, `Heard: ${s.hd.join(", ")}`) : null));
      tip.classList.add("on");
      tip.style.left = Math.min(MAP.W - tip.offsetWidth - 8, x + 14) + "px"; tip.style.top = Math.max(8, y - 54) + "px";
    });
    cv.addEventListener("pointerleave", () => { if (!press) { MAP.hover = -1; $("blTip")?.classList.remove("on"); drawMap(); } });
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

  // ---- Recipe: rules the playlist follows; Refill grows it without drifting, Clean Up takes out what breaks them ----
  const rNum = (v, dflt) => (v === "" || v == null || isNaN(+v)) ? dflt : +v;   // a blank box means no limit
  function recipeDefaults() {   // start from what the playlist already is
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    if (!songs.length) return false;
    const q = (f, a, b) => { const v = songs.map(f).sort((x, y) => x - y); return [v[Math.floor(v.length * a)], v[Math.ceil(v.length * b) - 1]]; };
    const [e0, e1] = q(s => s.e, .05, .95), [b0, b1] = q(s => s.bpm, .05, .95);
    Object.assign(RX, { e0: Math.max(0, Math.floor(e0 * 100) - 5), e1: Math.min(100, Math.ceil(e1 * 100) + 5),
      b0: Math.max(30, b0 - 5), b1: Math.min(260, b1 + 5), size: Math.max(songs.length + 10, 30) });
    return true;
  }
  function fitsRecipe(x) {
    const e = x.e * 100;
    if (e < rNum(RX.e0, 0) || e > rNum(RX.e1, 100)) return false;
    if (x.bpm && (x.bpm < rNum(RX.b0, 0) || x.bpm > rNum(RX.b1, 999))) return false;
    if (RX.mood && !inMood(x, MOODS[RX.mood])) return false;
    const need = [...RX.tags].filter(([, st]) => st === "need").map(([t]) => t);
    if (need.length && !need.some(t => x.tm.has(t))) return false;   // required tags: any one of them
    for (const [t, st] of RX.tags) if (st === "ban" && x.tm.has(t)) return false;
    return true;
  }
  function refill() {
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean), target = rNum(RX.size, 50), cap = rNum(RX.cap, 3) || 3, S = BX.S;
    if (!songs.length && !RX.tags.size && !RX.mood) { toast("Pick a mood, require a tag or add a song first, so Refill knows the vibe"); return; }
    if (songs.length >= target) { toast(`Already ${songs.length} of ${target}. Raise Size to add more`); return; }
    const per = new Map(); songs.forEach(x => per.set(x.a, (per.get(x.a) || 0) + 1));
    // candidates: the playlist's similar-song lists first (quick in any library); the whole library only if that runs dry
    const near = new Set(); songs.forEach(x => (x.nb || []).forEach(j => near.add(S[j])));
    if (!songs.length) S.forEach(c => { if (fitsRecipe(c)) near.add(c); });
    const taken = new Set(PL.ids), need = [...RX.tags].filter(([, st]) => st === "need").map(([t]) => t), moodTags = RX.mood ? MOODS[RX.mood].tags : [];
    const bonus = c => 0.3 * need.filter(t => c.tm.has(t)).length + 0.15 * moodTags.filter(t => c.tm.has(t)).length;
    let pool = [...near].filter(c => c && !taken.has(c.id) && fitsRecipe(c));
    if (pool.length < target - songs.length) pool = pool.concat(S.filter(c => !near.has(c) && !taken.has(c.id) && fitsRecipe(c)));
    const anchor = songs.slice(0, 12), base = songs.slice(-20), add = [], scores = [];   // the first songs keep the vibe from drifting
    if (!base.length) pool.sort((a, b) => bonus(b) - bonus(a));
    pool = pool.slice(0, 1500);   // the best-placed candidates are plenty; keeps Refill quick in a big library
    let stoppedEarly = false;
    while (songs.length + add.length < target && pool.length) {
      let bi = -1, bv = -Infinity;
      const ref = [...anchor, ...base];
      pool.forEach((c, k) => { if ((per.get(c.a) || 0) >= cap) return; const v = (ref.length ? ref.reduce((t, o) => t + vibeSim(c, o), 0) / ref.length : 0) + bonus(c); if (v > bv) { bv = v; bi = k; } });
      if (bi < 0) break;
      // stop rather than change the vibe: once picks are much weaker than the early ones, the rest sounds different
      const early = scores.slice(0, 10).sort((x, y) => x - y)[Math.min(4, scores.length - 1)];
      if (scores.length >= 8 && bv < 0.66 * early) { stoppedEarly = true; break; }
      scores.push(bv);
      const c = pool.splice(bi, 1)[0];
      per.set(c.a, (per.get(c.a) || 0) + 1); add.push(c.id); taken.add(c.id);
      if (anchor.length < 12) anchor.push(c); else { base.push(c); if (base.length > 20) base.shift(); }
    }
    if (!add.length) { toast("Nothing else in your library fits these rules. Loosen a range or a tag"); return; }
    plRemember("Refill"); PL.ids.push(...add); plChanged();
    const n = songs.length + add.length, short = n < target;
    toast(`Added ${plural(add.length, "song")} that fit` + (!short ? "" : stoppedEarly ? `. Stopped at ${n}: the next ones would change the vibe. Refill again to go further` : `; that's all that fit (${n} of ${target})`));
  }
  function cleanUp() {
    const cap = rNum(RX.cap, 3) || 3, per = new Map(), keep = new Set(), songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    const typical = x => songs.reduce((t, o) => t + (o === x ? 0 : vibeSim(x, o)), 0);
    songs.slice().sort((a, b) => typical(b) - typical(a)).forEach(x => { if (!fitsRecipe(x) || (per.get(x.a) || 0) >= cap) return; per.set(x.a, (per.get(x.a) || 0) + 1); keep.add(x.id); });
    const gone = PL.ids.length - keep.size;
    if (!gone) { toast("Every song already follows the rules"); return; }
    plRemember("Clean Up"); PL.ids = PL.ids.filter(id => keep.has(id)); plChanged();
    toast(`Removed ${plural(gone, "song")} that broke the rules`);
  }
  function renderRecipe() {
    const box = $("blRecipe"); if (!box) return;
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    $("blMoods").replaceChildren(...MOOD_CHIPS.map(m => h("button", { type: "button", class: RX.mood === m ? "need" : "", "aria-pressed": String(RX.mood === m), title: MOODS[m].say,
      onclick: () => { RX.mood = RX.mood === m ? "" : m; renderRecipe(); } }, m)));
    const tags = [...new Set([...RX.tags.keys(), ...vibeTags(songs, 8)])];
    $("blRTags").replaceChildren(...tags.map(t => h("button", { type: "button", class: RX.tags.get(t) || "", "aria-pressed": String(RX.tags.has(t)),
      title: { need: "Required: songs need this tag (or another required one). Click to ban it", ban: "Banned: no song may have it. Click to clear" }[RX.tags.get(t)] || "Click to require this tag",
      onclick: () => { const st = RX.tags.get(t); if (!st) RX.tags.set(t, "need"); else if (st === "need") RX.tags.set(t, "ban"); else RX.tags.delete(t); renderRecipe(); } }, t)));
    const broken = songs.filter(x => !fitsRecipe(x)).length, fit = BX.S.filter(fitsRecipe).length;
    $("blRStatus").textContent = `${plural(songs.length, "song")} now${broken ? ` · ${broken} break the rules` : ""} · ${fit.toLocaleString()} in your library fit`;
  }
  function recipePanel() {
    const num = (key, label, min, max) => h("input", { type: "number", min, max, value: RX[key], "aria-label": label, placeholder: "any",
      oninput: e => { RX[key] = e.target.value; renderRecipe(); } });
    const res = h("div", { class: "bl-res", id: "blTagRes", hidden: true });
    const add = h("input", { type: "search", placeholder: "Add a tag (shoegaze, 80s, female vocalists…)", "aria-label": "Add a tag to the recipe", autocomplete: "off",
      oninput: e => {
        const q = e.target.value.trim().toLowerCase();
        const found = q.length < 2 ? [] : [...BX.tagCount].filter(([t]) => !BX.common.has(t) && t.includes(q)).sort((a, b) => b[1] - a[1]).slice(0, 8);
        res.hidden = !found.length;
        res.replaceChildren(...found.map(([t, n]) => h("button", { type: "button", onclick: () => { RX.tags.set(t, "need"); e.target.value = ""; res.hidden = true; renderRecipe(); } }, t, h("span", {}, plural(n, "song")))));
      } });
    return h("div", { class: "bl-recipe", id: "blRecipe", hidden: !RX.open },
      h("h4", {}, "MOOD (for your library)"), h("div", { class: "bl-chips", id: "blMoods" }),
      h("h4", {}, "TAGS · click: require, again: ban"), h("div", { class: "bl-chips", id: "blRTags" }), h("div", { class: "bl-addtag" }, add, res),
      h("div", { class: "bl-ranges" },
        "Energy", num("e0", "Lowest energy, 0 to 100", 0, 100), "to", num("e1", "Highest energy, 0 to 100", 0, 100),
        "BPM", num("b0", "Slowest tempo in BPM", 30, 260), "to", num("b1", "Fastest tempo in BPM", 30, 260),
        "Per artist", num("cap", "Most songs per artist", 1, 50), "Size", num("size", "Songs to aim for", 1, 2000)),
      h("div", { class: "row" }, h("button", { class: "btn primary small", type: "button", id: "blRefill", onclick: refill, title: "Add songs like the playlist that follow these rules" }, "Refill"),
        h("button", { class: "btn small", type: "button", onclick: cleanUp, title: "Take out songs that break these rules (and extra songs past the per-artist limit)" }, "Clean Up")),
      h("p", { class: "note", id: "blRStatus" }));
  }

  // ---- open and save playlist files ----
  function openMenu() {
    const sel = h("select", { class: "btn", id: "blOpen", "aria-label": "Open a playlist", onchange: e => { const v = e.target.value; e.target.value = ""; if (v) openPlaylist(v); } },
      h("option", { value: "" }, "Open…"), h("option", { value: "\u0000new" }, "New playlist"));
    const fill = list => sel.append(...list.map(p => h("option", { value: p.name }, `${p.name} (${p.songs})${p.synced ? " · synced" : ""}`)));
    if (IN_APP) apiReady.then(() => window.pywebview.api.playlist_files()).then(fill, () => {});
    return sel;
  }
  function closePlaylist() {
    if (!PL.ids.length && !PL.from && PL.name === "New playlist") return;
    const was = PL.from || PL.name;
    plRemember(`Closing ${was}`); PL.ids = []; PL.name = "New playlist"; PL.from = ""; saveArmed = "";
    $("blName").value = PL.name; $("blSave").textContent = "Save"; plChanged();
    toast(`Closed “${was}”. Undo brings it back`);
  }
  function openPlaylist(name) {
    if (name === "\u0000new") { plRemember("New playlist"); PL.ids = []; PL.name = "New playlist"; PL.from = ""; $("blName").value = PL.name; plChanged(); return; }
    apiReady.then(() => window.pywebview.api.open_playlist_file(name)).then(r => {
      plRemember(`Opening ${r.name}`);
      PL.ids = r.ids.filter(id => BX.byId.has(id));
      PL.name = r.synced ? `${r.name} (my version)` : r.name; PL.from = r.synced ? "" : r.name;
      $("blName").value = PL.name; plChanged();
      toast(r.synced ? `“${r.name}” is one of your synced playlists, which Update rewrites, so saving makes your own copy` : `Opened “${r.name}”` + (r.missing ? ` (${r.missing} songs aren't in your library)` : ""));
    }, e => toast(`Couldn't open it (${errText(e)})`));
  }
  function savePlaylist() {
    const name = (PL.name || "").trim();
    if (!name) { toast("Give the playlist a name first"); $("blName").focus(); return; }
    if (!IN_APP) { toast(`Would save “${name}” with ${plural(PL.ids.length, "song")} to Playlists`); return; }
    const replace = name === PL.from || saveArmed === name;
    apiReady.then(() => window.pywebview.api.save_playlist_file(name, PL.ids, replace)).then(r => {
      PL.from = r.name; saveArmed = ""; savePL(); $("blSave").textContent = "Save";
      toast(`Saved “${r.name}” (${plural(r.songs, "song")}) in your Playlists folder`);
    }, e => {
      const msg = errText(e);
      if (/already exists/.test(msg)) { saveArmed = name; $("blSave").textContent = `Replace “${name}”?`; setTimeout(() => { if (saveArmed === name) { saveArmed = ""; if ($("blSave")) $("blSave").textContent = "Save"; } }, 5000); return; }
      toast(`Couldn't save (${msg})`);
    });
  }

  // ---- the song table: every song with how it sounds, sortable and filterable ----
  const TB = { pane: (() => { try { return localStorage.getItem("phx-builder-pane") === "table" ? "table" : "map"; } catch (e) { return "map"; } })(),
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
      return h("tr", { class: "r" + (mine ? " in" : ""), onclick: e => { if (!e.target.closest("button")) showAlbumSide(s); } },
        h("td", {}, h("button", { type: "button", class: "bl-add", "aria-pressed": String(mine), "aria-label": `${mine ? "Remove" : "Add"} ${s.t}`, title: mine ? "In the playlist: click to take it out" : "Add to the playlist",
          onclick: () => mine ? plRemove(s.id) : plAdd([s.id], true) }, icon(mine ? "check" : "plus"))),
        h("td", { class: "bl-t" }, h("div", {}, songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)))),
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
  function showPane(which) {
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
    const cv = $("blCv"); wireMap(cv); new ResizeObserver(() => sizeMap()).observe(cv); sizeMap(); showSel(MAP.sel);
  }
  // A new playlist from songs picked in Explore: the builder takes over (Undo there brings back the old one)
  function newPlaylistFrom(ids) {
    if (!ids.length) return;
    plRemember("New playlist"); PL.ids = ids.slice(); PL.name = "New playlist"; PL.from = ""; saveArmed = ""; savePL();
    toast(`New playlist with ${plural(ids.length, "song")}`); go("builder");
  }

  // ---------- Playlist Builder: one playlist, and the tools to grow it ----------
  function viewBuilder() {
    const body = h("div", { class: "pb-body" }, h("div", { class: "empty" }, "Getting your library ready…"));
    const page = h("div", { class: "builder" }, head("Playlist Builder", "Start from a mood, a few songs, or songs circled in Explore. Refill and Suggestions grow it.", openMenu()), body);
    builderData().then(() => {
      if (!page.isConnected) return;
      if (BX.S.length < 8) { body.replaceChildren(h("div", { class: "empty" }, "The builder needs a few more songs. Download some, then come back.")); return; }
      RX.open = true; if (!RX.filled) RX.filled = recipeDefaults();
      body.replaceChildren(plPanel(), h("div", { class: "pb-side" }, startCard(), h("section", { class: "pb-card" }, h("h3", {}, "Recipe"), recipePanel()), suggestCard(), miniCard()));
      renderPl(); renderRecipe(); renderSuggest(); drawMini();
      if (pendingOpen) { const n = pendingOpen; pendingOpen = null; openPlaylist(n); }   // "Edit in Playlist Builder" on a playlist's page
    }, e => body.replaceChildren(h("div", { class: "empty" }, `Couldn't read your library (${errText(e)}).`)));
    return page;
  }
  function startCard() {
    const res = h("div", { class: "bl-res", id: "pbFindRes", hidden: true });
    const find = h("input", { type: "search", id: "pbFind", placeholder: "Find a song or artist to add", "aria-label": "Find songs to add", autocomplete: "off",
      oninput: e => {
        const words = norm(e.target.value).split(" ").filter(Boolean), inPl = new Set(PL.ids);
        const hits = words.length && e.target.value.trim().length > 1 ? BX.S.filter(s => !inPl.has(s.id) && words.every(w => norm(`${s.t} ${s.a}`).includes(w))).slice(0, 8) : [];
        res.hidden = !hits.length;
        res.replaceChildren(...hits.map(s => h("button", { type: "button", onclick: () => { plAdd([s.id]); e.target.value = ""; res.hidden = true; e.target.focus(); } }, `${s.t} · ${s.a}`)));
      } });
    return h("section", { class: "pb-card" }, h("h3", {}, "Add songs"),
      h("div", { class: "bl-addtag" }, find, res),
      h("p", { class: "note" }, "Or start from a mood: Refill picks songs that fit it in your library."),
      h("div", { class: "bl-chips" }, MOOD_CHIPS.map(m => h("button", { type: "button", title: MOODS[m].say, onclick: () => { RX.mood = m; renderRecipe(); refill(); } }, m))),
      h("a", { class: "btn ghost small", href: "#explore", style: "justify-self:start" }, "Circle songs on the map in Explore →"));
  }
  // Suggestions: songs most like the playlist (similar-song lists of its songs, scored against a sample of them)
  const SUG = { skip: 0 };
  function suggestCard() {
    return h("section", { class: "pb-card" }, h("div", { class: "pb-cardhead" }, h("h3", {}, "Suggestions"),
      h("button", { class: "btn ghost small", type: "button", title: "Show the next ones", onclick: () => { SUG.skip += 8; renderSuggest(); } }, icon("refresh"), "More")),
      h("div", { class: "bl-list", id: "pbSuggest" }));
  }
  function renderSuggest() {
    const box = $("pbSuggest"); if (!box) return;
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    if (!songs.length) { box.replaceChildren(h("p", { class: "note" }, "Add a few songs and songs like them show up here.")); return; }
    const inPl = new Set(PL.ids), cand = new Set(), sample = songs.slice(-25);
    songs.slice(-40).forEach(s => s.nb.forEach(j => { const c = BX.S[j]; if (c && !inPl.has(c.id)) cand.add(c); }));
    const scored = [...cand].map(c => { let best = null, bv = -1, tot = 0; sample.forEach(o => { const v = vibeSim(c, o); tot += v; if (v > bv) { bv = v; best = o; } }); return [c, tot / sample.length, best]; })
      .sort((a, b) => b[1] - a[1]);
    if (SUG.skip >= scored.length) SUG.skip = 0;
    const shown = scored.slice(SUG.skip, SUG.skip + 8);
    if (!shown.length) { box.replaceChildren(h("p", { class: "note" }, "Nothing close left to suggest. Try Refill with a looser Recipe.")); return; }
    box.replaceChildren(...shown.map(([c, , like]) => h("div", { class: "bl-row" }, songCover(c), h("div", {}, h("b", {}, c.t), h("span", {}, `${c.a} · like ${like.t}`)),
      h("button", { type: "button", title: "Add to the playlist", "aria-label": `Add ${c.t}`, onclick: () => plAdd([c.id], true) }, icon("plus")))));
  }
  // the mini map: where the playlist sits in the library (click to open Explore)
  function miniCard() {
    return h("section", { class: "pb-card" }, h("div", { class: "pb-cardhead" }, h("h3", {}, "Where it sits"), h("a", { class: "btn ghost small", href: "#explore" }, "Open Explore →")),
      h("canvas", { id: "pbMini", class: "pb-mini", title: "Your library, with this playlist's songs lit. Click to explore", onclick: () => go("explore") }),
      h("div", { id: "pbFp" }));
  }
  function drawMini() {
    const cv = $("pbMini"); if (!cv) return;
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1; if (!r.width) return;
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    const ctx = cv.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const inPl = new Set(PL.ids), pad = 10, X = v => pad + v * (r.width - 2 * pad), Y = v => pad + v * (r.height - 2 * pad), dark = isDark();
    ctx.fillStyle = dark ? "rgba(255,255,255,.16)" : "rgba(0,0,0,.14)";
    BX.S.forEach(s => { if (!inPl.has(s.id)) { ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), 1.6, 0, 7); ctx.fill(); } });
    ctx.fillStyle = cssVar("--accent");
    BX.S.forEach(s => { if (inPl.has(s.id)) { ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), 2.8, 0, 7); ctx.fill(); } });
    const fp = $("pbFp"), songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);   // the playlist's sound, against the library's
    if (fp) fp.replaceChildren(...(songs.length ? [fingerprintBlock(songs, "this playlist")] : []));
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
            h("button", { class: "btn small", type: "button", title: "Play them in your music player", onclick: () => playSongs(selIds()) }, icon("play")),
            h("button", { class: "btn small", type: "button", id: "blReroll", title: "A different spread of songs from the same area", onclick: () => redrawLoop(false) }, icon("refresh")),
            h("button", { class: "btn small", type: "button", id: "blMore", title: "Take 10 more from the area", onclick: () => redrawLoop(true) }, "+10"))))),
      h("p", { class: "note" }, "Click a dot to see its album. Draw a loop around dots to circle a vibe."
        + (unmeasured > 0 ? ` ${plural(unmeasured, "song")} haven't been measured yet, so their energy and tempo count as average until the next download measures them.` : "")));
  }
  function plPanel() {
    return h("section", { class: "pb-main", "aria-label": "The playlist" },
      h("div", { class: "pb-plhead" },
        h("div", { class: "bl-namerow" }, h("input", { class: "bl-name", id: "blName", value: PL.name, "aria-label": "Playlist name",
          oninput: e => { PL.name = e.target.value; saveArmed = ""; $("blSave").textContent = "Save"; savePL(); } }),
          h("button", { type: "button", class: "bl-close", id: "blClose", title: "Close this playlist and start a new one (Undo brings it back; a saved file isn't touched)",
            "aria-label": "Close this playlist", onclick: closePlaylist }, icon("x"))),
        h("p", { class: "note", id: "blPlMeta" }),
        h("div", { class: "row" },
          h("button", { class: "btn primary", type: "button", id: "blSave", onclick: savePlaylist }, "Save"),
          h("button", { class: "btn small", type: "button", title: "Play it in your music player", onclick: () => PL.ids.length && playSongs(PL.ids.slice()) }, icon("play"), "Play"),
          h("button", { class: "btn small", type: "button", id: "blUndo", onclick: plUndo }, "Undo"),
          h("button", { class: "btn small", type: "button", onclick: () => { if (!PL.ids.length) return; plRemember("Clear"); const n = PL.ids.length; PL.ids = []; plChanged(); toast(`Cleared ${plural(n, "song")}. Undo brings them back`); } }, "Clear"),
          h("span", { class: "note", style: "margin-left:auto" }, "Saves to your music folder's Playlists, for any player."))),
      h("div", { class: "bl-pllist pb-list", id: "blPlList" }));
  }

