// Explore: the map and table, fingerprints, Eras, Artists constellation, Treemap and Sound.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, L, artistOf, cover, errText, h, head, icon, plural, prefGet, prefSet } from "./core.js";
  import { BX, HEARD_KEYS, builderData, genreHue } from "./soundmap.js";
  import { sideTop } from "./albums.js";
  import { playSongs } from "./play.js";
  import { PL, newPlaylistFrom, plAdd, plRemove } from "./builder.js";
  import { AXIS_ATTRS, TB, cssVar, genreList, genreOf, isDark, showPane, shownSong } from "./explore-map.js";
  import { paintShapes, shapeFlag } from "./shapes.js";
  // ---------- Explore Library: the map and the table of every song, for looking around ----------
  let exAlbum = null;   // the song whose album shows in the side panel
  export function viewExplore() {
    STARS.pick = -1; STARS.path = null;   // only an album panel comes back with the page, so no artist stays picked without its panel
    const body = h("div", { class: "ex-body" }, h("div", { class: "empty" }, "Building the map of your library…"));
    const pane = h("div", { class: "seg", id: "blPane", role: "group", "aria-label": "Show the songs as" },
      EX_PANES.map(([k, t]) => h("button", { type: "button", "data-pane": k, "aria-pressed": String(TB.pane === k), onclick: () => showPane(k) }, t)));
    const page = h("div", { class: "explore" }, head("Explore Library", "Your songs laid out by how they sound. Click a dot to see its album; draw a loop to circle a vibe.", pane), body);
    builderData().then(() => {
      if (!page.isConnected) return;
      if (BX.S.length < 8) { body.replaceChildren(h("div", { class: "empty" }, "The map needs a few more songs. Download some, then come back.")); return; }
      body.replaceChildren(h("section", { class: "bl-map" }), h("aside", { class: "ex-album", id: "exAlbum", hidden: true, "aria-label": "Album" }));
      showPane(EX_PANES.some(([k]) => k === TB.pane) ? TB.pane : "map");
      if (exAlbum && BX.byId.has(exAlbum)) showAlbumSide(BX.byId.get(exAlbum));
    }, e => body.replaceChildren(h("div", { class: "empty" }, `Couldn't build the map (${errText(e)}).`)));
    return page;
  }
  export function showAlbumSide(s) {
    const box = $("exAlbum"), al = s && L.albums[s.alb]; if (!box) return;
    if (!al) { box.hidden = true; exAlbum = null; return; }
    exAlbum = s.id;
    const songs = al.songs.map(i => L.songs[i]).sort((a, b) => (a.n || 99) - (b.n || 99) || a.t.localeCompare(b.t)), inPl = new Set(PL.ids);
    box.hidden = false;
    box.replaceChildren(
      sideTop(closeSide),
      cover(al, "art", true),
      h("div", { class: "ex-atitle" }, h("b", {}, al.name), h("span", {}, [al.artist, al.year].filter(Boolean).join(" · "))),
      fingerprintBlock(songs.map(x => BX.byId.get(x.id)).filter(Boolean), "this album"),
      shapeFlag(songs),
      h("div", { class: "row" },
        h("button", { class: "btn primary small", type: "button", onclick: () => playSongs(songs.map(x => x.id)) }, icon("play"), "Play"),
        h("a", { class: "btn small", href: "#album-" + al.id }, "Open Album")),
      h("div", { class: "ex-tracks" }, songs.map(x => h("div", { class: "ex-track" + (x.id === s.id ? " cur" : ""), "data-song": x.id },
        h("button", { type: "button", class: "ex-play", title: "Play", "aria-label": `Play ${x.t}`, onclick: () => playSongs([x.id]) }, icon("play")),
        h("span", { title: x.t }, x.t),
        h("button", { type: "button", class: "bl-add", "aria-pressed": String(inPl.has(x.id)), title: inPl.has(x.id) ? "In the playlist you're building: click to take it out" : "Add to the playlist you're building",
          "aria-label": `${inPl.has(x.id) ? "Remove" : "Add"} ${x.t}`, onclick: () => { inPl.has(x.id) ? plRemove(x.id) : plAdd([x.id]); showAlbumSide(s); } }, icon(inPl.has(x.id) ? "check" : "plus"))))));
    paintShapes(box);
  }

  // ---------- Explore: more ways to see the library (all follow the genre list on the left) ----------
  const EX_PANES = [["map", "Map"], ["table", "Table"], ["eras", "Eras"], ["stars", "Artists"], ["tree", "Treemap"], ["sound", "Sound"]];
  const shownSongs = () => BX.S.filter(shownSong);
  export const svgEl = (tag, attrs = {}, ...kids) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v); kids.flat().forEach(k => k != null && e.append(k.nodeType ? k : document.createTextNode(String(k)))); return e; };
  export function vizCard(id, note) {   // a pane: the genre list, then a box the pane draws into (it redraws when the box resizes)
    const box = h("div", { class: "ex-viz", id });
    const card = h("section", { class: "bl-map", "aria-label": note }, h("div", { class: "bl-split" }, genreList(), box), h("p", { class: "note" }, note));
    return card;
  }
  export function renderPane() {
    ({ eras: renderEras, stars: renderStars, tree: renderTree, sound: renderSound })[TB.pane]?.();
  }
  export function watchPane(id) {
    const el = $(id); if (!el) return;
    let w = 0; new ResizeObserver(() => { const nw = Math.round(el.getBoundingClientRect().width); if (nw && nw !== w) { w = nw; renderPane(); } }).observe(el);
  }
  const vizTip = (box, html, x, y) => {
    let tip = box.querySelector(".bl-tip"); if (!tip) { tip = h("div", { class: "bl-tip" }); box.append(tip); }
    if (!html) { tip.classList.remove("on"); return; }
    tip.replaceChildren(...html); tip.classList.add("on");
    const bw = box.clientWidth; tip.style.left = Math.min(bw - tip.offsetWidth - 6, x + 14) + "px"; tip.style.top = Math.max(6, y - 40) + "px";
  };

  // ---- sound fingerprints: average energy, mood, beat, brightness and tempo (ranks in your library) ----
  export const FP_AXES = [["Energy", s => s.e], ["Mood", s => s.m], ["Beat", s => s.d], ["Bright", s => s.b], ["Tempo", s => BX.bpmRank.get(s.id) ?? .5],
    ["Vocals", s => s.v], ["Electronic", s => s.el]];
  export const fingerprint = songs => FP_AXES.map(([, f]) => songs.length ? songs.reduce((t, s) => t + f(s), 0) / songs.length : .5);
  function radar(sets, size = 190) {   // sets: [{ v: [5 numbers 0-1], color, label, dash }]
    const c = size / 2, R = size / 2 - 28, pt = (k, v) => { const a = -Math.PI / 2 + k * 2 * Math.PI / FP_AXES.length; return [c + Math.cos(a) * R * v, c + Math.sin(a) * R * v]; };
    const poly = v => v.map((x, k) => pt(k, Math.max(.04, x)).join(",")).join(" ");
    return svgEl("svg", { class: "ex-radar", viewBox: `0 0 ${size} ${size}`, width: size, height: size, role: "img",
      "aria-label": sets.map(s => `${s.label}: ` + FP_AXES.map(([n], k) => `${n} ${Math.round(s.v[k] * 100)}`).join(", ")).join("; ") },
      [.25, .5, .75, 1].map(r => svgEl("polygon", { points: poly(FP_AXES.map(() => r)), class: "grid" })),
      FP_AXES.map(([n], k) => { const [x, y] = pt(k, 1), [lx, ly] = pt(k, 1.18); return [svgEl("line", { x1: c, y1: c, x2: x, y2: y, class: "grid" }),
        svgEl("text", { x: lx, y: ly + 4, "text-anchor": Math.abs(lx - c) < 4 ? "middle" : lx < c ? "end" : "start" }, n)]; }),
      sets.map(s => svgEl("polygon", { points: poly(s.v), fill: s.color, "fill-opacity": s.dash ? 0 : .22, stroke: s.color, "stroke-width": 1.8, "stroke-dasharray": s.dash ? "4 3" : null },
        svgEl("title", {}, s.label))));
  }
  const libFingerprint = () => fingerprint(BX.S);
  function fpLegend(sets) {
    return h("div", { class: "ex-fplegend" }, sets.map(s => h("span", {}, h("i", { style: `border-color:${s.color};${s.dash ? "border-style:dashed" : `background:${s.color}`}` }), s.label)));
  }
  export function fingerprintBlock(songs, label) {
    const sets = [{ v: fingerprint(songs), color: cssVar("--accent"), label }, { v: libFingerprint(), color: cssVar("--ink-3"), label: "your whole library", dash: true }];
    return h("div", { class: "ex-fp" }, radar(sets), fpLegend(sets));
  }

  // ---- a list of songs in the side panel (an artist, a day's downloads) ----
  function sideSongs(songs) {
    const inPl = new Set(PL.ids);
    return h("div", { class: "ex-tracks" }, songs.map(x => h("div", { class: "ex-track", "data-song": x.id },
      h("button", { type: "button", class: "ex-play", title: "Play", "aria-label": `Play ${x.t}`, onclick: () => playSongs([x.id]) }, icon("play")),
      h("span", { title: `${x.t} · ${x.a}` }, x.t, h("small", {}, ` · ${x.a}`)),
      h("button", { type: "button", class: "bl-add", "aria-pressed": String(inPl.has(x.id)), title: inPl.has(x.id) ? "In the playlist you're building: click to take it out" : "Add to the playlist you're building",
        "aria-label": `${inPl.has(x.id) ? "Remove" : "Add"} ${x.t}`, onclick: e => { inPl.has(x.id) ? (plRemove(x.id), inPl.delete(x.id)) : (plAdd([x.id]), inPl.add(x.id));
          const b = e.currentTarget, on = inPl.has(x.id); b.setAttribute("aria-pressed", String(on)); b.replaceChildren(icon(on ? "check" : "plus")); } }, icon(inPl.has(x.id) ? "check" : "plus")))));
  }
  // closing the side panel also lets go of the artist picked in the Artists pane, so its connections stop showing
  function closeSide() {
    const box = $("exAlbum"); if (box) box.hidden = true;
    exAlbum = null;
    if (STARS.pick < 0 && !STARS.path) return;
    STARS.pick = -1; STARS.path = null;
    const stars = $("exStars"), cv = stars?.querySelector("canvas"); if (cv) { starChain(stars); drawStars(cv); }
  }
  function sideBox() { const box = $("exAlbum"); if (box) { box.hidden = false; exAlbum = null; } return box; }
  function showArtistSide(name, compare) {
    const box = sideBox(); if (!box) return;
    const songs = BX.S.filter(s => s.a === name).sort((a, b) => (b.yr || 0) - (a.yr || 0));
    if (!songs.length) { box.hidden = true; return; }
    const g = new Map(); songs.forEach(s => g.set(genreOf(s), (g.get(genreOf(s)) || 0) + 1));
    const top = [...g].sort((a, b) => b[1] - a[1])[0][0], lib = artistOf(name);
    const others = [...new Set(BX.S.map(s => s.a))].filter(a => a !== name).sort((a, b) => a.localeCompare(b));
    const sets = [{ v: fingerprint(songs), color: cssVar("--accent"), label: name }];
    if (compare) sets.push({ v: fingerprint(BX.S.filter(s => s.a === compare)), color: `hsl(${genreHue(genreOf(BX.S.find(s => s.a === compare)))},70%,55%)`, label: compare });
    sets.push({ v: libFingerprint(), color: cssVar("--ink-3"), label: "your whole library", dash: true });
    box.replaceChildren(
      h("button", { type: "button", class: "bl-close ex-x2", title: "Close", "aria-label": "Close", onclick: closeSide }, icon("x")),
      h("div", { class: "ex-atitle" }, h("b", {}, name), h("span", {}, `${plural(songs.length, "song")} · mostly ${top}`)),
      h("div", { class: "ex-fp" }, radar(sets), fpLegend(sets)),
      h("select", { class: "btn small", "aria-label": "Compare with another artist", onchange: e => showArtistSide(name, e.target.value || null) },
        h("option", { value: "" }, "Compare with…"), others.map(a => h("option", { value: a, selected: a === compare }, a))),
      h("div", { class: "row" },
        h("button", { class: "btn primary small", type: "button", onclick: () => playSongs(songs.map(s => s.id)) }, icon("play"), "Play"),
        h("button", { class: "btn small", type: "button", onclick: () => newPlaylistFrom(songs.map(s => s.id)) }, "New Playlist"),
        lib ? h("a", { class: "btn small", href: "#artist-" + lib.id }, "Artist") : null),
      sideSongs(songs));
  }
  function showSongsSide(day, songs, title, what = "that day") {
    const box = sideBox(); if (!box) return;
    box.replaceChildren(
      h("button", { type: "button", class: "bl-close ex-x2", title: "Close", "aria-label": "Close", onclick: closeSide }, icon("x")),
      h("div", { class: "ex-atitle" }, h("b", {}, title || new Date(day).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" })),
        h("span", {}, `${plural(songs.length, "song")}${title ? "" : " added"}`)),
      fingerprintBlock(songs, what),
      h("div", { class: "row" }, h("button", { class: "btn primary small", type: "button", onclick: () => playSongs(songs.map(s => s.id)) }, icon("play"), "Play"),
        h("button", { class: "btn small", type: "button", onclick: () => newPlaylistFrom(songs.map(s => s.id)) }, "New Playlist")),
      sideSongs(songs));
  }

  // ---- Eras: genres through the years, as a stream ----
  function renderEras() {
    const box = $("exEras"); if (!box) return;
    const W = box.clientWidth, H = Math.max(360, Math.min(620, window.innerHeight - 300)), padL = 10, padB = 28;
    const songs = shownSongs().filter(s => s.yr > 1900);
    if (songs.length < 5) { box.replaceChildren(h("p", { class: "note" }, "Not enough songs with a release year to show.")); return; }
    const byG = new Map(); songs.forEach(s => byG.set(genreOf(s), (byG.get(genreOf(s)) || 0) + 1));
    const top = [...byG].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([g]) => g), bands = byG.size > top.length ? [...top, "Other"] : top;
    const y0 = Math.min(...songs.map(s => s.yr)), y1 = Math.max(...songs.map(s => s.yr)), years = y1 - y0 + 1;
    const counts = bands.map(() => new Float64Array(years));
    songs.forEach(s => { const k = top.includes(genreOf(s)) ? top.indexOf(genreOf(s)) : bands.length - 1; counts[k][s.yr - y0]++; });
    const smooth = a => a.map((v, i) => (2 * v + (a[i - 1] || 0) + (a[i + 1] || 0)) / 4);   // so one-song years don't spike
    const sm = counts.map(c => smooth([...c]));
    const totals = Array.from({ length: years }, (_, i) => sm.reduce((t, c) => t + c[i], 0)), maxT = Math.max(...totals) || 1;
    const X = i => padL + (years === 1 ? .5 : i / (years - 1)) * (W - 2 * padL), Yv = v => (v / maxT) * (H - padB - 10) / 2, mid = (H - padB) / 2;
    const paths = [], base = totals.map(t => -t / 2);   // stream: centred on the middle line
    bands.forEach((g, k) => {
      const lo = base.slice(), hi = base.map((b, i) => b + sm[k][i]);
      const d = hi.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${(mid + Yv(v)).toFixed(1)}`).join("") + lo.map((v, i) => i).reverse().map(i => `L${X(i).toFixed(1)},${(mid + Yv(lo[i])).toFixed(1)}`).join("") + "Z";
      for (let i = 0; i < years; i++) base[i] = hi[i];
      paths.push(svgEl("path", { d, fill: g === "Other" ? "hsl(0,0%,55%)" : `hsl(${genreHue(g)},68%,55%)`, "fill-opacity": .85, stroke: cssVar("--raised"), "stroke-width": .6 }, svgEl("title", {}, g)));
    });
    const step = years > 50 ? 10 : years > 20 ? 5 : years > 8 ? 2 : 1, ticks = [];
    for (let yr = Math.ceil(y0 / step) * step; yr <= y1; yr += step) ticks.push(svgEl("text", { x: X(yr - y0), y: H - 8, "text-anchor": "middle", class: "tick" }, yr));
    const guide = svgEl("line", { y1: 0, y2: H - padB, class: "guide", visibility: "hidden" });
    const svg = svgEl("svg", { width: W, height: H, class: "ex-eras", role: "img", "aria-label": `Your songs by release year, ${y0} to ${y1}, coloured by genre` }, paths, ticks, guide);
    svg.addEventListener("pointermove", e => {
      const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(years - 1, Math.round((e.clientX - r.left - padL) / (W - 2 * padL) * (years - 1))));
      guide.setAttribute("x1", X(i)); guide.setAttribute("x2", X(i)); guide.setAttribute("visibility", "visible");
      const rows = bands.map((g, k) => [g, counts[k][i]]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
      vizTip(box, [h("div", {}, h("b", {}, `${y0 + i}`), h("span", {}, rows.length ? rows.map(([g, n]) => `${g} ${n}`).join(" · ") : "no songs"))], e.clientX - r.left, e.clientY - r.top);
    });
    svg.addEventListener("pointerleave", () => { guide.setAttribute("visibility", "hidden"); vizTip(box, null); });
    svg.addEventListener("click", e => {
      const r = svg.getBoundingClientRect(), i = Math.round((e.clientX - r.left - padL) / (W - 2 * padL) * (years - 1));
      const these = songs.filter(s => s.yr === y0 + i); if (these.length) showSongsSide(null, these, `Released in ${y0 + i}`, `${y0 + i}`);
    });
    box.replaceChildren(svg, h("div", { class: "ex-fplegend" }, bands.map(g => h("span", {}, h("i", { style: `background:${g === "Other" ? "hsl(0,0%,55%)" : `hsl(${genreHue(g)},68%,55%)`}` }), g))));
  }

  // ---- Artists: a constellation. Stars sit where their songs sit on the map, sized by songs. The lines are
  // credits (who features whom, from the songs' credited artists, appdata.guests: a guest you have no songs
  // of is a small open star by its host, or between its hosts), or, switched, the two artists each one
  // sounds most like. With credits, shift-click a second artist to see the chain between the two. ----
  const STARS = { nodes: [], links: [], hover: -1, pick: -1, path: null };
  let starLinks = prefGet("phx-stars-links", "credits") === "sound" ? "sound" : "credits";
  const STAR_NOTES = {
    credits: "Each star is an artist, placed where their songs sit on the map and sized by songs; lines are credits, who features whom (small open stars are guests you have no songs of). Click a star for its sound and songs; shift-click a second to see how two connect.",
    sound: "Each star is an artist, placed where their songs sit on the map and sized by songs; lines join artists that sound alike. Click a star for its sound and songs." };
  function soundLinks(songs, idx) {   // each artist's two most-shared map neighbours
    const w = new Map();
    songs.forEach(s => s.nb.slice(0, 10).forEach(j => { const o = BX.S[j]; if (!o || o.a === s.a || !idx.has(o.a)) return; const a = idx.get(s.a), b = idx.get(o.a), k = a < b ? `${a},${b}` : `${b},${a}`; w.set(k, (w.get(k) || 0) + 1); }));
    const best = new Map(); [...w].forEach(([k, v]) => { const [a, b] = k.split(",").map(Number); [[a, b], [b, a]].forEach(([p, q]) => { const l = best.get(p) || []; l.push([q, v]); best.set(p, l); }); });
    const links = new Set(); best.forEach((l, p) => l.sort((x, y) => y[1] - x[1]).slice(0, 2).forEach(([q]) => links.add(p < q ? `${p},${q}` : `${q},${p}`)));
    return [...links].map(k => [...k.split(",").map(Number), 1]);
  }
  const GUEST_R = 2.4;
  // [a, b, songs together]; a credit counts both ways (A features B = B features A), read from every song, so
  // hiding a genre can't drop one direction; the other side of a credit that isn't a star (a guest you have
  // no songs of, or an artist whose genres are hidden) becomes an open star (added to nodes)
  function creditLinks(nodes, idx) {
    const byId = new Map(), yours = new Set(); BX.S.forEach(s => { yours.add(s.a); if (s.aid) byId.set(s.aid, s.a); });
    const w = new Map(), open = new Map();
    BX.S.forEach(s => (s.ft || []).forEach(([name, id]) => {
      const other = (id && byId.get(id)) || name;   // a guest with songs of their own goes by their own spelling
      if (other === s.a) return;
      const a = idx.get(s.a), b = idx.get(other);
      if (a != null && b != null) { const k = a < b ? `${a},${b}` : `${b},${a}`; w.set(k, (w.get(k) || 0) + 1); return; }
      if (a == null && b == null) return;
      const star = a == null ? b : a, off = a == null ? s.a : other;
      const g = open.get(off) || open.set(off, { name: off, hosts: new Map(), on: [], hidden: yours.has(off) }).get(off);
      g.on.push(s); g.hosts.set(star, (g.hosts.get(star) || 0) + 1);
    }));
    const links = [...w].map(([k, v]) => [...k.split(",").map(Number), v]), around = new Map();
    open.forEach(g => {
      const hosts = [...g.hosts.keys()], i = nodes.length, mean = f => hosts.reduce((t, j) => t + nodes[j][f], 0) / hosts.length;
      const n = { name: g.name, songs: [], guest: true, hidden: g.hidden, on: g.on, hosts, genre: nodes[hosts[0]].genre, x: mean("x"), y: mean("y") };
      if (hosts.length === 1) { const k = around.get(hosts[0]) || 0; around.set(hosts[0], k + 1); n.ring = k; }   // circles its one host (placed in drawStars)
      nodes.push(n); hosts.forEach(j => links.push([j, i, g.hosts.get(j)]));
    });
    nodes.forEach(n => { if (n.ring != null) n.ringOf = around.get(n.hosts[0]); });
    return links;
  }
  function renderStars() {
    const box = $("exStars"); if (!box) return;
    let cv = box.querySelector("canvas");
    if (!cv) {
      cv = h("canvas", { class: "ex-stars", "aria-label": "Your artists as stars, linked by credits or by sound; click one to see it" });
      const seg = h("div", { class: "seg ex-starseg", role: "group", "aria-label": "Lines" }, [["credits", "Credits"], ["sound", "Sounds Alike"]].map(([k, t]) =>
        h("button", { type: "button", "data-links": k, "aria-pressed": String(starLinks === k), onclick: () => {
          starLinks = k; prefSet("phx-stars-links", k); seg.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.links === k)));
          STARS.pick = -1; STARS.path = null; renderStars(); } }, t)));
      box.replaceChildren(h("div", { class: "ex-starbar" }, seg, h("p", { class: "ex-chain", "aria-live": "polite" })), cv); wireStars(cv, box);
    }
    const songs = shownSongs(), by = new Map();
    songs.forEach(s => { const n = by.get(s.a) || { name: s.a, songs: [], x: 0, y: 0, g: new Map() }; n.songs.push(s); n.x += s.x; n.y += s.y; n.g.set(genreOf(s), (n.g.get(genreOf(s)) || 0) + 1); by.set(s.a, n); });
    const nodes = [...by.values()].map(n => ({ ...n, x: n.x / n.songs.length, y: n.y / n.songs.length, genre: [...n.g].sort((a, b) => b[1] - a[1])[0][0] }));
    const idx = new Map(nodes.map((n, i) => [n.name, i]));
    const links = starLinks === "credits" ? creditLinks(nodes, idx) : soundLinks(songs, idx);
    // the picked star and its chain survive a redraw (opening the side panel narrows the pane), by name
    const named = new Map(nodes.map((n, i) => [n.name, i])), was = STARS.nodes;
    const pick = STARS.pick >= 0 && was[STARS.pick] ? named.get(was[STARS.pick].name) ?? -1 : -1;
    const path = STARS.path ? STARS.path.map(([i, w]) => [named.get(was[i]?.name), w]) : STARS.path;
    Object.assign(STARS, { nodes, links, hover: -1, pick, path: path && path.some(([i]) => i == null) ? null : path });
    const note = box.closest(".bl-map")?.querySelector(":scope > p.note"); if (note) note.textContent = STAR_NOTES[starLinks];
    starChain(box);
    const r = box.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, H = Math.max(420, Math.min(720, window.innerHeight - 280));
    cv.style.height = H + "px"; cv.width = Math.round(r.width * dpr); cv.height = Math.round(H * dpr);
    STARS.W = r.width; STARS.H = H; STARS.dpr = dpr; drawStars(cv);
  }
  const starR = n => n.guest ? GUEST_R : 2.5 + Math.sqrt(n.songs.length) * 2.2;
  const starXY = n => {
    if (n.ring == null) return [30 + n.x * (STARS.W - 60), 24 + n.y * (STARS.H - 48)];
    const host = STARS.nodes[n.hosts[0]], [hx, hy] = starXY(host), a = (n.ring / n.ringOf) * Math.PI * 2 + host.name.length, d = starR(host) + 9 + (n.ring % 2) * 6;
    return [hx + Math.cos(a) * d, hy + Math.sin(a) * d];
  };
  // the shortest chain of credits between two stars (indexes), or null
  function starPath(from, to) {
    const adj = new Map(); STARS.links.forEach(([a, b, w]) => { [[a, b], [b, a]].forEach(([p, q]) => (adj.get(p) || adj.set(p, []).get(p)).push([q, w])); });
    const prev = new Map([[from, null]]), queue = [from];
    while (queue.length) { const p = queue.shift(); if (p === to) break; (adj.get(p) || []).forEach(([q, w]) => { if (!prev.has(q)) { prev.set(q, [p, w]); queue.push(q); } }); }
    if (!prev.has(to)) return null;
    const out = [[to, 0]]; for (let p = to; prev.get(p); p = prev.get(p)[0]) out.unshift([prev.get(p)[0], prev.get(p)[1]]);
    return out;   // [[star, songs together with the next], …]
  }
  function starChain(box) {   // the words above the canvas: the picked star, or the chain to the shift-clicked one
    const el = box.querySelector(".ex-chain"); if (!el) return;
    const N = STARS.nodes;
    if (STARS.path) el.replaceChildren(...STARS.path.flatMap(([i, w], k) => k < STARS.path.length - 1 ? [h("b", {}, N[i].name), h("span", {}, ` ↔ (${plural(w, "song")}) ↔ `)] : [h("b", {}, N[i].name)]));
    else if (STARS.path === false) el.textContent = "No chain of credits joins those two.";
    else if (STARS.pick >= 0 && starLinks === "credits") el.replaceChildren(h("b", {}, N[STARS.pick].name), " picked: shift-click another artist to see how they connect.");
    else el.textContent = "";
  }
  function drawStars(cv) {
    const ctx = cv.getContext("2d"), dark = isDark(); ctx.setTransform(STARS.dpr, 0, 0, STARS.dpr, 0, 0); ctx.clearRect(0, 0, STARS.W, STARS.H);
    const P = STARS.nodes.map(starXY), hov = STARS.hover, credits = starLinks === "credits";
    const onPath = new Set((STARS.path || []).map(([i]) => i)), pathLink = ([a, b]) => onPath.has(a) && onPath.has(b) && Math.abs(STARS.path.findIndex(p => p[0] === a) - STARS.path.findIndex(p => p[0] === b)) === 1;
    // the star in focus: the one under the pointer, else the clicked one (its connections stay lit), unless a path is shown
    const mid = hov >= 0 ? hov : onPath.size ? -1 : STARS.pick;
    const near = new Set(mid >= 0 ? STARS.links.filter(([a, b]) => a === mid || b === mid).flatMap(([a, b]) => [a, b]) : onPath);
    const focus = mid >= 0 || onPath.size > 0;
    STARS.links.forEach(l => { const [a, b, w] = l, on = mid >= 0 ? a === mid || b === mid : pathLink(l), guest = STARS.nodes[a].guest || STARS.nodes[b].guest;
      ctx.strokeStyle = on ? cssVar("--accent") : credits && !guest ? (dark ? "rgba(255,110,130,.38)" : "rgba(220,40,70,.32)") : (dark ? "rgba(255,255,255,.10)" : "rgba(0,0,0,.10)");
      ctx.globalAlpha = focus && !on ? .45 : 1; ctx.lineWidth = on ? 2 : credits && !guest ? 1 + Math.min(2, (w - 1) * .5) : 1;
      ctx.beginPath(); ctx.moveTo(...P[a]); ctx.lineTo(...P[b]); ctx.stroke(); });
    ctx.globalAlpha = 1;
    STARS.nodes.forEach((n, i) => { const [x, y] = P[i], hue = genreHue(n.genre), dim = focus && i !== mid && !near.has(i), big = i === hov || i === STARS.pick;
      ctx.save(); ctx.globalAlpha = dim ? .3 : 1;
      if (n.guest) { ctx.strokeStyle = `hsl(${hue},60%,${dark ? 70 : 42}%)`; ctx.lineWidth = 1.3; ctx.fillStyle = cssVar("--sunk"); ctx.beginPath(); ctx.arc(x, y, starR(n) + (big ? 1.5 : 0), 0, 7); ctx.fill(); ctx.stroke(); }
      else { ctx.shadowColor = `hsl(${hue},80%,60%)`; ctx.shadowBlur = big ? 16 : 6; ctx.fillStyle = `hsl(${hue},72%,${dark ? 64 : 48}%)`; ctx.beginPath(); ctx.arc(x, y, starR(n) + (big ? 2 : 0), 0, 7); ctx.fill(); }
      if (i === STARS.pick) { ctx.shadowBlur = 0; ctx.strokeStyle = cssVar("--accent"); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, starR(n) + 5, 0, 7); ctx.stroke(); }
      ctx.restore(); });
    ctx.font = "600 11px InterApp, Inter, system-ui, sans-serif"; ctx.textAlign = "center"; ctx.lineJoin = "round";
    const placed = [], first = i => (i === hov) * 4 + (i === STARS.pick) * 3 + near.has(i) * 2;
    STARS.nodes.map((n, i) => i).sort((a, b) => first(b) - first(a) || STARS.nodes[b].songs.length - STARS.nodes[a].songs.length).forEach(i => {
      const n = STARS.nodes[i], [x, y] = P[i], ty = y - starR(n) - 5, w = ctx.measureText(n.name).width, bx = [x - w / 2 - 3, ty - 11, x + w / 2 + 3, ty + 2];
      const wanted = i === hov || i === STARS.pick || near.has(i) || (n.songs.length >= 2 && !(focus && credits));
      if (!wanted || (i !== hov && placed.some(b => bx[0] < b[2] && bx[2] > b[0] && bx[1] < b[3] && bx[3] > b[1]))) return;
      placed.push(bx); ctx.lineWidth = 3.5; ctx.strokeStyle = cssVar("--sunk"); ctx.strokeText(n.name, x, ty); ctx.fillStyle = cssVar(i === mid || near.has(i) ? "--ink" : "--ink-2"); ctx.fillText(n.name, x, ty);
    });
  }
  function wireStars(cv, box) {
    const at = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let best = -1, bd = 1e9;
      STARS.nodes.forEach((n, i) => { const [nx, ny] = starXY(n), d = Math.hypot(nx - x, ny - y); if (d < starR(n) + 6 && d < bd) { bd = d; best = i; } }); return [best, x, y]; };
    cv.addEventListener("pointermove", e => { const [i, x, y] = at(e); if (i !== STARS.hover) { STARS.hover = i; drawStars(cv); }
      if (i < 0) { vizTip(box, null); cv.style.cursor = "default"; return; } cv.style.cursor = "pointer";
      const n = STARS.nodes[i], with_ = n.guest ? n.hosts.map(j => STARS.nodes[j].name).join(", ") : "";
      vizTip(box, [h("div", {}, h("b", {}, n.name), h("span", {}, n.hidden ? `${plural(n.on.length, "song")} with ${with_} (their genres are hidden)`
        : n.guest ? `featured on ${plural(n.on.length, "song")} by ${with_}` : `${plural(n.songs.length, "song")} · mostly ${n.genre}`))], x, y); });
    cv.addEventListener("pointerleave", () => { STARS.hover = -1; drawStars(cv); vizTip(box, null); });
    cv.addEventListener("click", e => {
      const [i] = at(e); if (i < 0) { STARS.pick = -1; STARS.path = null; starChain(box); drawStars(cv); return; }
      if (e.shiftKey && starLinks === "credits" && STARS.pick >= 0 && i !== STARS.pick) {
        STARS.path = starPath(STARS.pick, i) || false; starChain(box); drawStars(cv); return; }
      STARS.pick = i; STARS.path = null; starChain(box); drawStars(cv);
      const n = STARS.nodes[i];
      if (n.guest) showSongsSide(null, n.on.slice().sort((a, b) => (b.yr || 0) - (a.yr || 0)), n.hidden ? `${n.name}, credits` : `${n.name}, featured`, "these songs"); else showArtistSide(n.name);
    });
  }
  // the mockup's tests find stars by name (dev/gui-mockup/tests/stars_test.mjs)
  if (!IN_APP) window.__phxStars = () => ({ mode: starLinks, links: STARS.links.length, path: STARS.path ? STARS.path.map(([i]) => STARS.nodes[i].name) : STARS.path,
    pick: STARS.pick >= 0 ? STARS.nodes[STARS.pick].name : null,
    nodes: STARS.nodes.map(n => ({ name: n.name, guest: !!n.guest, songs: n.songs.length, xy: starXY(n) })),
    edges: STARS.links.map(([a, b, w]) => [STARS.nodes[a].name, STARS.nodes[b].name, w]) });

  // ---- Treemap: genre > map area > artist, each box sized by its songs ----
  function squarify(items, x, y, w, h) {   // items: [{ v }] sorted big to small -> adds x, y, w, h to each
    const total = items.reduce((t, it) => t + it.v, 0); if (!total) return;
    const scale = (w * h) / total; let row = [], rest = items.slice();
    const worst = (r, side) => { const s = r.reduce((t, it) => t + it.v * scale, 0), mx = Math.max(...r.map(it => it.v * scale)), mn = Math.min(...r.map(it => it.v * scale)); return Math.max(side * side * mx / (s * s), (s * s) / (side * side * mn)); };
    const lay = r => { const s = r.reduce((t, it) => t + it.v * scale, 0);
      if (w >= h) { const cw = s / h; let cy = y; r.forEach(it => { const ch = it.v * scale / cw; Object.assign(it, { x, y: cy, w: cw, h: ch }); cy += ch; }); x += cw; w -= cw; }
      else { const ch = s / w; let cx = x; r.forEach(it => { const iw = it.v * scale / ch; Object.assign(it, { x: cx, y, w: iw, h: ch }); cx += iw; }); y += ch; h -= ch; } };
    while (rest.length) { const it = rest[0], side = Math.min(w, h);
      if (!row.length || worst([...row, it], side) <= worst(row, side)) { row.push(it); rest.shift(); } else { lay(row); row = []; } }
    if (row.length) lay(row);
  }
  function renderTree() {
    const box = $("exTree"); if (!box) return;
    const W = box.clientWidth, H = Math.max(420, Math.min(720, window.innerHeight - 280)), songs = shownSongs();
    const tree = new Map();
    songs.forEach(s => { const g = genreOf(s), a = BX.areas[s.c]?.label || "mixed";
      const G = tree.get(g) || tree.set(g, new Map()).get(g), A = G.get(a) || G.set(a, new Map()).get(a); A.set(s.a, (A.get(s.a) || 0) + 1); });
    const genres = [...tree].map(([g, areas]) => ({ g, v: [...areas.values()].reduce((t, A) => t + [...A.values()].reduce((x, y) => x + y, 0), 0), areas })).sort((a, b) => b.v - a.v);
    squarify(genres, 0, 0, W, H);
    const out = h("div", { class: "ex-tree", style: `height:${H}px` });
    genres.forEach(G => {
      const hue = genreHue(G.g), gb = h("div", { class: "ex-tg", style: `left:${G.x}px;top:${G.y}px;width:${G.w}px;height:${G.h}px` },
        G.w > 60 && G.h > 22 ? h("b", { class: "ex-tgl", style: `color:hsl(${hue},70%,${isDark() ? 72 : 32}%)` }, `${G.g} ${G.v}`) : null);
      out.append(gb);
      const head = G.w > 60 && G.h > 22 ? 18 : 0;
      const areas = [...G.areas].map(([a, arts]) => ({ a, arts, v: [...arts.values()].reduce((t, n) => t + n, 0) })).sort((x, y) => y.v - x.v);
      squarify(areas, 0, head, G.w, G.h - head);
      areas.forEach((A, ai) => {
        const artists = [...A.arts].map(([name, v]) => ({ name, v })).sort((x, y) => y.v - x.v);
        squarify(artists, A.x, A.y, A.w, A.h);
        artists.forEach(t => {
          const big = t.w > 54 && t.h > 26;
          gb.append(h("button", { type: "button", class: "ex-tb", title: `${t.name}: ${plural(t.v, "song")} · ${G.g} · ${A.a}`,
            style: `left:${t.x}px;top:${t.y}px;width:${Math.max(0, t.w - 1)}px;height:${Math.max(0, t.h - 1)}px;background:hsl(${hue},${55 + (ai % 3) * 8}%,${(isDark() ? 30 : 62) + (ai % 4) * 5}%)`,
            onclick: () => showArtistSide(t.name) }, big ? [h("span", {}, t.name), h("small", {}, t.v)] : null));
        });
      });
    });
    box.replaceChildren(out);
  }

  // ---- Sound: how each genre spreads along one measurement (ridgelines) ----
  let soundAttr = "e";
  function renderSound() {
    const box = $("exSound"); if (!box) return;
    const W = box.clientWidth, attrs = [["e", "Energy"], ["m", "Mood"], ["d", "Beat"], ["b", "Bright"], ["bpm", "BPM"],
      ["v", "Vocals"], ["r", "Rap"], ["el", "Electronic"], ["dn", "Dance"]];
    const val = s => soundAttr === "bpm" ? s.bpm : s[soundAttr];
    const songs = shownSongs().filter(s => soundAttr === "bpm" ? s.bpm > 0 : !HEARD_KEYS.includes(soundAttr) || s.ls);
    const byG = new Map(); songs.forEach(s => (byG.get(genreOf(s)) || byG.set(genreOf(s), []).get(genreOf(s))).push(s));
    const genres = [...byG].filter(([, l]) => l.length >= 5).sort((a, b) => b[1].length - a[1].length).slice(0, 14);
    const [lo, hi] = soundAttr === "bpm" ? [60, 200] : [0, 1], bins = 40, rowH = 34, pad = 110, top = 24;
    const H = top + genres.length * rowH + 40;
    const X = v => pad + (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * (W - pad - 20);
    const svg = svgEl("svg", { width: W, height: H, class: "ex-ridge", role: "img", "aria-label": `How each genre spreads along ${attrs.find(a => a[0] === soundAttr)[1]}` });
    genres.forEach(([g, list], k) => {
      const hist = new Float64Array(bins); list.forEach(s => { const i = Math.min(bins - 1, Math.max(0, Math.floor((val(s) - lo) / (hi - lo) * bins))); hist[i]++; });
      const sm = hist.map((v, i) => (hist[i - 2] || 0) * .1 + (hist[i - 1] || 0) * .2 + v * .4 + (hist[i + 1] || 0) * .2 + (hist[i + 2] || 0) * .1), mx = Math.max(...sm) || 1;
      const base = top + (k + 1) * rowH, hue = genreHue(g);
      const pts = [...sm].map((v, i) => `${X(lo + (i + .5) / bins * (hi - lo)).toFixed(1)},${(base - v / mx * rowH * 1.5).toFixed(1)}`);
      const med = list.map(val).sort((a, b) => a - b)[Math.floor(list.length / 2)];
      const grp = svgEl("g", { class: "ex-rg" },
        svgEl("path", { d: `M${X(lo)},${base} L${pts.join(" L")} L${X(hi)},${base} Z`, fill: `hsl(${hue},68%,55%)`, "fill-opacity": .55, stroke: `hsl(${hue},70%,${isDark() ? 70 : 40}%)`, "stroke-width": 1.4 }),
        svgEl("line", { x1: X(med), x2: X(med), y1: base, y2: base - rowH * .9, class: "med" }),
        svgEl("text", { x: pad - 10, y: base - 4, "text-anchor": "end", class: "lbl" }, `${g} (${list.length})`),
        svgEl("title", {}, `${g}: ${list.length} songs, middle ${soundAttr === "bpm" ? Math.round(med) + " BPM" : Math.round(med * 100)}`));
      grp.addEventListener("click", () => showSongsSide(null, list.slice().sort((a, b) => val(b) - val(a)), `${g}, by ${attrs.find(a => a[0] === soundAttr)[1].toLowerCase()}`, g));
      svg.append(grp);
    });
    const ends = soundAttr === "bpm" ? ["60 BPM", "200 BPM"] : AXIS_ATTRS[soundAttr].slice(1);   // the builder's axis words
    svg.append(svgEl("text", { x: pad, y: H - 12, class: "tick" }, ends[0]), svgEl("text", { x: W - 20, y: H - 12, "text-anchor": "end", class: "tick" }, ends[1]));
    box.replaceChildren(h("div", { class: "seg", role: "group", "aria-label": "Measurement" }, attrs.map(([k, n]) => h("button", { type: "button", "aria-pressed": String(soundAttr === k),
      onclick: () => { soundAttr = k; renderSound(); } }, n))), genres.length ? svg : h("p", { class: "note" }, "Not enough songs per genre to draw."));
  }

