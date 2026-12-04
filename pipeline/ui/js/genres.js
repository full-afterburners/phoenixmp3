// Genres: the genre tree, the org chart and editing the genre chart.
// One of the page's plain scripts, loaded in a fixed order by index.html; they share one scope.
"use strict";
  function genreCard(g, idxs) {
    const albs = [...new Set(idxs.map(i => L.songs[i].alb))].map(i => L.albums[i]).filter(a => a.cover).slice(0, 4);
    while (albs.length && albs.length < 4) albs.push(albs[albs.length % albs.length]);
    return h("a", { class: "gcard", href: "#genre-" + slug(g) },
      h("div", { class: "mosaic" }, albs.map(a => h("img", { src: a.cover, alt: "", loading: "lazy" }))),
      h("div", { class: "shade" }), h("div", { class: "lbl" }, h("b", {}, g), h("small", {}, plural(idxs.length, "song"))));
  }
  function viewGenres() {
    const how = ({ track: "song, then album, then artist", album: "album, then artist", artist: "artist" })[prefsState.source];
    return h("div", {},
      head("Genres", `Genre tags, looked up by ${how}, climb this tree to the nearest genre on your list`),
      genreExplorer("library", libPath));
  }
  function viewGenre(sl) {   // deep link from "Review genres": open the tree at that genre
    const raw = norm(decodeURIComponent(sl).replace(/-/g, " "));
    const name = G ? (Object.keys(G.nodes).find(n => norm(n) === raw) || raw) : raw;
    libPath.sel = name;
    return viewGenres();
  }

  // ----- the genre tree: one explorer for the Genres tab (with Edit) and Get Music -----
  const parentMap = () => G[prefsState.family === "sound" ? "sound" : "hist"];
  const tc = s => s.replace(/(^|[\s\-&\/])([a-z])/g, (_, a, b) => a + b.toUpperCase());
  const gEdit = { on: false, picked: null, moves: {}, before: null };
  const pickedSet = () => gEdit.picked || (gEdit.picked = new Set((L.genres || []).map(g => g.toLowerCase())));
  const parentOf = n => Object.prototype.hasOwnProperty.call(gEdit.moves, n) ? (gEdit.moves[n] || null) : parentMap()[n];
  function chainOf(n) { const out = []; while (n && out.length < 40) { out.push(n); n = parentOf(n); } return out; }
  const filedUnder = n => chainOf(n).find(g => pickedSet().has(g)) || null;
  function gkids(g) { return Object.keys(G.nodes).filter(n => parentOf(n) === g); }
  const gtops = () => Object.keys(G.nodes).filter(n => !parentOf(n));
  function subtreeLib(g, seen = new Set()) {
    if (seen.has(g)) return new Set(); seen.add(g);
    const out = new Set(G.nodes[g] ? G.nodes[g].lib : []);
    gkids(g).forEach(k => subtreeLib(k, seen).forEach(i => out.add(i)));
    return out;
  }
  const libCount = new Map();
  const countOf = g => { if (!libCount.has(g)) libCount.set(g, subtreeLib(g).size); return libCount.get(g); };
  function ownedAlbum(title, artist) {
    const t = norm(title), a = norm(artist);
    return L.albums.find(al => norm(al.name) === t && (norm(al.artist).includes(a) || a.includes(norm(al.artist)) || !a)) ||
      L.albums.find(al => norm(al.name) === t);
  }
  // The app's genre tree names songs by library id (the library may have changed since it was read);
  // the page works with positions in L.songs. Songs it doesn't have (deleted meanwhile) are dropped.
  function songIdsToPositions(d) {
    if (d.by !== "id") return d;
    const pos = new Map(L.songs.map((s, i) => [s.id, i]));
    Object.values(d.nodes).forEach(n => { n.lib = n.lib.map(id => pos.get(id)).filter(i => i !== undefined); });
    return d;
  }
  function loadGenres(box, back) {
    box.append(h("div", { class: "empty" }, "Loading the genre tree…"));
    if (!gLoading) {
      gLoading = true;
      load("genres")
        .then(d => { G = songIdsToPositions(d); if ((location.hash || "").startsWith("#" + back)) route(); })
        .catch(err => { gLoading = false; box.replaceChildren(h("div", { class: "empty" }, `Couldn't load the genre tree (${errText(err)}).`)); });
    }
    return box;
  }
  const libPath = { sel: null };
  // One genre explorer, two behaviours:
  //  - browsing (Genres tab and Get Music): click a box to select it; the panel beside the
  //    chart shows its music while you keep exploring. Nothing else changes.
  //  - in the Genres tab you can also drag a box onto another to move it, and switch a genre on
  //    or off in the panel. A save bar appears once something changed; nothing changes by accident.
  // Clicks redraw the explorer in place (never the whole page), so nothing jumps.
  function genreExplorer(ctx, st) {
    const box = h("div", { class: "browse in-lib" });
    if (!G) return loadGenres(box, ctx === "get" ? "get" : "genre");
    function render() {
      const old = box.querySelector(".ochart");
      if (old) { chartView.sx = old.scrollLeft; chartView.sy = old.scrollTop; }
      libCount.clear();
      const canEdit = ctx === "library";
      if (canEdit) baseline();
      if (st.sel && !G.nodes[st.sel]) st.sel = null;
      const labelled = (text, seg) => h("div", { class: "row", style: "gap:6px" }, h("span", { class: "note" }, text), seg);
      const grouping = labelled("Group genre children by:", h("div", { class: "seg", role: "group", "aria-label": "Group genre children by" },
        [["sound", "Sound alike"], ["history", "Music history"]].map(([v, t]) => h("button", { type: "button", "aria-pressed": String(prefsState.family === v),
          title: { sound: "By what the name says: dream pop under pop, not rock", history: "By where a style came from (beets' genre tree as it is)" }[v],
          onclick: () => { prefsState.family = v; chartView.open.clear(); chartView.sx = null; render(); } }, t))));
      // where each song's Last.fm tags come from: its album's or its artist's ("track", the song's own
      // first, still works when saved by hand in my-genres.yaml, but isn't offered here)
      const lookup = labelled("Determine genre from:", h("div", { class: "seg lookup-seg", role: "group", "aria-label": "Determine genre from" },
        [["album", "Album"], ["artist", "Artist"]].map(([v, t]) => h("button", { type: "button", "aria-pressed": String(prefsState.source === v),
          title: { album: "The album's tags, then the artist's: songs on one album stay together", artist: "The artist's tags: everything by one artist gets the same genre" }[v],
          onclick: () => { prefsState.source = v; render(); } }, t))));
      const top = h("div", { class: "gdetail-head" },
        h("p", { class: "note" }, ctx === "get" ? "Click a genre to see what's popular in it" : "Click a genre to see your music in it. Drag a box onto another to move it."),
        h("div", { class: "row" }, grouping, canEdit ? lookup : null));
      const chart = orgChart({
        canEdit, discover: ctx === "get", sel: st.sel,
        onSelect: n => { st.sel = n; chartView.hidden.delete(n); render(); },
        onChange: render,
        onMove: (g, parent) => {
          const own = parentMap()[g] || null;
          if ((parent || null) === own) putBack(g);   // back home: on or off as it was
          else {
            gEdit.moves[g] = parent || null;
            if (parent) pickedSet().delete(g);   // off, so its songs go to the new parent
          }
          toast(parent ? `${tc(g)} is now under ${tc(parent)}` : `${tc(g)} is now a top-level genre`);
          st.sel = g;   // show where it went, with a way to put it back,
          if (!chartView.open.has(g)) chartView.hidden.add(g);   // without opening its children
          render();
        },
      });
      const bar = canEdit && editChanges().length ? editBar(render) : null;
      box.replaceChildren(top, h("div", { class: "gsplit" }, h("div", { class: "gleft" }, chart, bar), genrePanel(ctx, st, render)));
    }
    render();
    return box;
  }

  function genrePanel(ctx, st, render) {
    const p = h("aside", { class: "gpanel", "aria-live": "polite", "aria-label": "Music in this genre" });
    const sel = st.sel;
    if (!sel) {
      p.append(h("h3", {}, ctx === "get" ? "Pick a genre" : "Your genres"),
        h("p", { class: "note" }, ctx === "get" ? "Click any box in the chart. Popular albums for it show up here while you keep exploring."
          : "Click a box to see your music in that genre. These are the genres your songs are filed under:"));
      if (ctx === "library") p.append(h("div", { class: "glist" }, [...genreMap].sort((a, b) => b[1].length - a[1].length).map(([g, idxs]) => {
        const name = Object.keys(G.nodes).find(n => norm(n) === norm(g));
        return h("button", { class: "gitem", type: "button", disabled: !name, onclick: () => { if (name) { st.sel = name; chartView.hidden.delete(name); render(); } } },
          h("span", {}, g), h("span", { class: "note" }, idxs.length));
      })));
      return p;
    }
    const node = G.nodes[sel];
    const tagged = [...subtreeLib(sel)];
    const filed = L.songs.filter(s => (s.g || "").toLowerCase() === sel).length;
    const parents = chainOf(sel).slice(1).reverse().map(tc);
    const on = pickedSet().has(sel), goesTo = filedUnder(sel);
    const moved = Object.prototype.hasOwnProperty.call(gEdit.moves, sel);
    const homeParent = parentMap()[sel];
    const toggle = ctx === "library" ? h("label", { class: "ptoggle" },
      h("span", {}, h("b", {}, `File songs under ${tc(sel)}`),
        h("small", {}, on ? "On. Songs tagged with it or anything below it get this genre." : goesTo ? `Off. Its songs get ${tc(goesTo)}.` : "Off. Its songs get no genre from it.")),
      h("span", { class: "switch" }, h("input", { type: "checkbox", id: "fileHere", role: "switch", checked: on,
        onchange: () => { on ? pickedSet().delete(sel) : pickedSet().add(sel); render(); } }), h("span", {}))) : null;
    const movedNote = ctx === "library" && moved ? h("div", { class: "row note" },
      `Moved here from ${homeParent ? tc(homeParent) : "the top level"}.`,
      h("button", { class: "btn small", type: "button", onclick: () => { putBack(sel); toast(`${tc(sel)} is back under ${homeParent ? tc(homeParent) : "the top level"}`); render(); } }, "Put Back")) : null;
    p.append(h("div", {},
      h("p", { class: "note" }, parents.length ? parents.join(" › ") : "Top-level genre"),
      h("h3", {}, tc(sel)),
      h("div", { class: "row", style: "margin-top:6px" },
        ctx === "get" ? (tagged.length ? h("span", { class: "chip ok" }, icon("check"), `You have ${plural(tagged.length, "song")} in this genre`) : h("span", { class: "chip mute" }, "None in your library yet"))
          : on ? h("span", { class: "chip ok" }, icon("check"), `On your list · ${plural(filed, "song")} filed here`)
          : h("span", { class: "chip mute" }, goesTo ? `Off · filed under ${tc(goesTo)}` : "Off · not on your list"),
        ctx === "library" && tagged.length ? h("span", { class: "chip mute" }, plural(tagged.length, "song") + " tagged") : null),
      h("div", { class: "row", style: "margin-top:8px" },
        ctx === "library" ? h("button", { class: "btn small", type: "button", onclick: () => { getState.mode = "browse"; getState.sel = sel; go("get"); } }, icon("get"), "Find More")
          : h("button", { class: "btn small", type: "button", onclick: () => { libPath.sel = sel; go("genres"); } }, icon("tag"), "In My Library"))),
      ...[toggle, movedNote].filter(Boolean));
    const popular = [h("h4", { class: "ptitle" }, "Popular in This Genre"),
      node.albums == null ? popularPending(sel, node, () => { if (st.sel === sel && document.body.contains(p)) render(); })
        : node.albums.length ? h("div", { class: "pop-grid" }, node.albums.map(a => popTile(a))) : h("p", { class: "note" }, "No popular albums found for this genre.")];
    // Albums, newest first. In the library: albums with songs filed here first, then the ones only
    // carrying the tag (an artist tagged "hip hop" whose song is filed under pop shows there, not as filed).
    const albumsOf = idxs => [...new Set(idxs.map(i => L.songs[i].alb))].map(i => L.albums[i]).sort((a, b) => b.added - a.added);
    const albGrid = (title, albs, empty) => [h("h4", { class: "ptitle" }, title, h("span", { class: "note" }, albs.length ? plural(albs.length, "album") : "")),
      albs.length ? h("div", { class: "grid" }, albs.slice(0, 18).map(albumTile)) : h("p", { class: "note" }, empty)];
    let yours;
    if (ctx === "library" && on) {
      const filedAlbs = albumsOf(L.songs.map((s, i) => i).filter(i => (L.songs[i].g || "").toLowerCase() === sel));
      const alsoAlbs = albumsOf(tagged).filter(a => !filedAlbs.includes(a));
      yours = [...albGrid("Filed here", filedAlbs, "No songs filed here yet."),
        ...(alsoAlbs.length ? albGrid("Also tagged with it, filed elsewhere", alsoAlbs, "") : [])];
    } else {
      yours = albGrid(ctx === "library" ? "Tagged with it" : "In your library", albumsOf(tagged), "None of your songs have this tag yet.");
    }
    p.append(...(ctx === "library" ? [...yours, ...popular] : [...popular, ...yours]));
    return p;
  }

  // ----- the org chart -----
  const ZOOM_BASE = 0.9;   // the chart's 100%: what used to be 90%, so more of the tree fits at first
  const chartView = { zoom: 1, sx: null, sy: null, open: new Set(), hidden: new Set() };
  // dragging and panning use window listeners (like the genre picker), set up once
  const cdrag = { src: null, x: 0, y: 0, on: false, ghost: null, target: null, onMove: null, done: false };
  const cpan = { el: null, x: 0, y: 0, l: 0, t: 0 };
  window.addEventListener("pointermove", e => {
    if (cpan.el) { cpan.el.scrollLeft = cpan.l - (e.clientX - cpan.x); cpan.el.scrollTop = cpan.t - (e.clientY - cpan.y); return; }
    if (!cdrag.src) return;
    if (!cdrag.on) {
      if (Math.hypot(e.clientX - cdrag.x, e.clientY - cdrag.y) < 6) return;
      cdrag.on = true; cdrag.ghost = h("div", { class: "drag-ghost" }, tc(cdrag.src)); document.body.append(cdrag.ghost);
      document.body.classList.add("dragging-box");
    }
    cdrag.ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 8}px)`;
    cdrag.px = e.clientX; cdrag.py = e.clientY;
    dropTarget();
    if (!cdrag.raf) cdrag.raf = requestAnimationFrame(edgeScroll);
  });
  function dropTarget() {
    const t = document.elementFromPoint(cdrag.px, cdrag.py)?.closest(".ochart .ocard[data-name], .ochart .ocard[data-root]");
    const to = t ? (t.dataset.root ? "" : t.dataset.name) : null;
    const ok = t && to !== cdrag.src && !(to && chainOf(to).includes(cdrag.src));
    if (cdrag.target && cdrag.target !== t) cdrag.target.classList.remove("drop-here");
    cdrag.target = ok ? t : null;
    if (ok) t.classList.add("drop-here");
  }
  // Holding a box near an edge keeps scrolling (every frame, not just when the mouse moves),
  // faster the closer it is; past the chart's end the page itself scrolls.
  const EDGE = 70, MAX_STEP = 22;
  const edgeSpeed = d => d >= EDGE ? 0 : Math.ceil(MAX_STEP * (1 - Math.max(d, -EDGE) / EDGE) / 2);
  function edgeScroll() {
    cdrag.raf = 0;
    const chart = document.querySelector(".ochart"), page = $("view");
    if (!cdrag.on || !chart) return;
    const r = chart.getBoundingClientRect(), x = cdrag.px, y = cdrag.py;
    const dx = edgeSpeed(r.right - x) - edgeSpeed(x - r.left);
    const dy = edgeSpeed(Math.min(r.bottom, innerHeight) - y) - edgeSpeed(y - Math.max(r.top, 0));
    const before = [chart.scrollLeft, chart.scrollTop, page.scrollTop];
    chart.scrollLeft += dx; chart.scrollTop += dy;
    if (dy && chart.scrollTop === before[1]) page.scrollTop += dy;
    if (chart.scrollLeft !== before[0] || chart.scrollTop !== before[1] || page.scrollTop !== before[2]) dropTarget();
    if (dx || dy) cdrag.raf = requestAnimationFrame(edgeScroll);
  }
  const endDrag = () => {
    if (cpan.el) { cpan.el.classList.remove("panning"); cpan.el = null; }
    if (cdrag.src && cdrag.on) {
      cdrag.ghost.remove(); document.body.classList.remove("dragging-box");
      cdrag.done = true; setTimeout(() => cdrag.done = false, 0);   // swallow the click that follows a drop
      const t = cdrag.target, src = cdrag.src, onMove = cdrag.onMove;
      if (t) { t.classList.remove("drop-here"); onMove(src, t.dataset.root ? null : t.dataset.name); }
    }
    cdrag.src = null; cdrag.on = false; cdrag.target = null;
  };
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);

  // One width for every genre box: the longest single word in any genre name (multi-word names wrap
  // onto more lines), or the count line under it, whichever is wider. Measured once the font is in.
  let ocardWidth = 0;
  function cardWidth() {
    if (ocardWidth) return ocardWidth;
    const ctx = document.createElement("canvas").getContext("2d"), fam = getComputedStyle(document.body).fontFamily;
    let w = 0;
    ctx.font = `700 12.5px ${fam}`;
    Object.keys(G.nodes).forEach(n => tc(n).split(/\s+|(?<=-)/).forEach(word => { w = Math.max(w, ctx.measureText(word).width); }));
    ctx.font = `400 11px ${fam}`;
    ["none of yours", "9,999 songs", "99 styles"].forEach(t => { w = Math.max(w, ctx.measureText(t).width); });
    const px = Math.ceil(w) + 14 + 3 + 2;   // + padding, border, a hair of slack
    if (document.fonts.status === "loaded") ocardWidth = px;   // before the font is in, measure again next time
    return px;
  }
  // A hue per genre family (its top-level genre), so a family's boxes share a colour; others get one from their name.
  const FAMILY_HUE = { rock: 4, metal: 345, punk: 18, electronic: 200, "hip hop": 45, pop: 318, folk: 95, country: 30, jazz: 268,
    blues: 222, "r&b": 285, soul: 300, reggae: 130, latin: 24, classical: 52, soundtrack: 175, world: 160, ambient: 190, funk: 330 };
  function familyHue(n) {
    const top = chainOf(n).at(-1) || n;
    if (top in FAMILY_HUE) return FAMILY_HUE[top];
    let hue = 0; for (const ch of top) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
    return hue;
  }
  // Songs filed under a genre (what the "Your genres" list counts), as opposed to countOf: songs tagged with it or below it
  const filedCount = n => { for (const [g, songs] of genreMap) if (g.toLowerCase() === n) return songs.length; return 0; };
  // The chart's own choices, kept in this browser: one or two rows of top-level genres, empty genres hidden or not
  const chartPrefs = (() => { try { return { rows: 2, hideEmpty: true, ...JSON.parse(localStorage.getItem("phx-chart") || "{}") }; } catch (e) { return { rows: 2, hideEmpty: true }; } })();
  const saveChartPrefs = () => { try { localStorage.setItem("phx-chart", JSON.stringify(chartPrefs)); } catch (e) {} };
  // Two rows: CSS draws each row's own lines; this adds the one that joins row 2 to the root, round the left
  // of row 1 so it never crosses a box. Positions are measured, then divided by the zoom the drawing is in.
  function linkRows(org) {
    org.querySelector(":scope > svg.obypass")?.remove();
    const r1 = org.querySelector(":scope > li > ul.row1"), r2 = org.querySelector(":scope > li > ul.row2");
    if (!r1 || !r2 || !r1.firstElementChild || !r2.firstElementChild) return;
    const z = chartView.zoom * ZOOM_BASE, ob = org.getBoundingClientRect();
    const box = el => { const b = el.getBoundingClientRect(); return { l: (b.left - ob.left) / z, t: (b.top - ob.top) / z, cx: ((b.left + b.right) / 2 - ob.left) / z }; };
    const a = box(r1.firstElementChild), b = box(r2.firstElementChild);
    const x0 = Math.min(a.l, b.l) - 8, rad = 6;
    const d = `M ${a.cx} ${a.t} H ${x0 + rad} Q ${x0} ${a.t} ${x0} ${a.t + rad} V ${b.t - rad} Q ${x0} ${b.t} ${x0 + rad} ${b.t} H ${b.cx}`;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "obypass"); svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d); svg.append(path); org.append(svg);
  }
  function orgChart(o) {
    const picked = pickedSet();
    const isMoved = n => Object.prototype.hasOwnProperty.call(gEdit.moves, n);
    // Shown as boxes: genres on the list, moved ones, and (when browsing) the selected genre's
    // line; plus everything above them. The rest of a parent's children wait in one "+N more" chip.
    // With "hide empty" on, genres none of your songs are tagged with join that chip too.
    const anchors = new Set([...picked, ...Object.keys(gEdit.moves), ...(o.sel ? chainOf(o.sel) : [])].filter(n => G.nodes[n]));
    const above = new Set(); anchors.forEach(a => chainOf(a).slice(1).forEach(p => above.add(p)));
    const hidesEmpty = !o.discover && chartPrefs.hideEmpty;
    const shows = n => (anchors.has(n) || above.has(n)) && !(hidesEmpty && !countOf(n) && n !== o.sel && !isMoved(n));
    const maxCount = Math.max(1, ...gtops().map(countOf));
    // the library chart orders by your songs; the discovery chart by how many styles a genre has
    const size = n => { let k = 0; const walk = g => gkids(g).forEach(c => { k++; walk(c); }); walk(n); return k; };
    const byCount = o.discover ? (a, b) => size(b) - size(a) || a.localeCompare(b) : (a, b) => countOf(b) - countOf(a) || a.localeCompare(b);

    function card(n) {
      const cnt = countOf(n), on = !o.discover && picked.has(n), styles = gkids(n).length, filed = on ? filedCount(n) : 0;
      // the more of your songs, the stronger the fill (square root, so small genres still show)
      const strength = (0.1 + 0.42 * Math.sqrt(Math.min(1, cnt / maxCount))).toFixed(2);
      const c = h("button", { class: "ocard" + (o.discover ? " disc" : on ? " on" : "") + (n === o.sel ? " sel" : "") + (isMoved(n) ? " moved" : ""), type: "button", "data-name": n,
        style: `--fh:${familyHue(n)}; --fa:${strength}`,
        "aria-pressed": String(n === o.sel), title: `Show ${tc(n)}` + (o.canEdit ? " (drag to move it)" : "") },
        h("span", { class: "nm" }, tc(n)),
        // on your list: songs filed here, like the "Your genres" list; off: songs carrying the tag
        o.discover ? h("span", { class: "ct" }, styles ? plural(styles, "style") : "")
          : h("span", { class: "ct", title: filed ? "Songs filed under this genre" : cnt ? "Songs with this genre (or one below it) in their tags" : "" },
            filed ? plural(filed, "song") : cnt ? `${cnt} tagged` : "none of yours"),
        isMoved(n) ? h("span", { class: "mv" }, "moved") : null);
      c.addEventListener("click", () => {
        if (cdrag.done) return;
        o.onSelect(n);
      });
      if (o.canEdit) c.addEventListener("pointerdown", e => {
        if (e.button !== 0) return;
        Object.assign(cdrag, { src: n, x: e.clientX, y: e.clientY, on: false, target: null, onMove: o.onMove });
      });
      return c;
    }
    function drawer(key, off) {
      const open = chartView.open.has(key) || (key === o.sel && !chartView.hidden.has(key));
      if (!open) {
        const withSongs = off.filter(k => countOf(k)).length;
        return h("li", {}, h("button", { class: "ochip more", type: "button",
          title: o.discover ? `${off.length} more styles` : `${off.length} more, off your list` + (withSongs ? `; ${withSongs} of them with your songs` : ""),
          onclick: () => { chartView.open.add(key); chartView.hidden.delete(key); o.onChange(); } },
          `+${off.length} more`, !o.discover && withSongs ? h("span", { class: "yours" }, withSongs) : null));
      }
      return h("li", {}, h("div", { class: "odrawer" },
        h("div", { class: "odrawer-top" }, h("button", { class: "btn small", type: "button", onclick: () => { chartView.open.delete(key); chartView.hidden.add(key); o.onChange(); } }, "Hide"),
          h("span", {}, o.discover ? `${off.length} more styles` : `${off.length} off, most of your songs first`)),
        h("div", { class: "odrawer-grid" }, off.map(card))));
    }
    function branch(n) {
      const li = h("li", {}, card(n));
      const kids = gkids(n).sort(byCount);
      if (!kids.length || !(anchors.has(n) || above.has(n))) return li;
      const ul = h("ul", {});
      kids.filter(shows).forEach(k => ul.append(branch(k)));
      const off = kids.filter(k => !shows(k));
      if (off.length) ul.append(drawer(n, off));
      li.append(ul);
      return li;
    }
    const tops = gtops().sort(byCount);
    const shownTops = tops.filter(shows), offTops = tops.filter(t => !shows(t));
    // two rows (when there are enough top-level genres): the bigger half on top
    const twoRows = chartPrefs.rows === 2 && shownTops.length > 3;
    const split = twoRows ? Math.ceil(shownTops.length / 2) : shownTops.length;
    const rowUls = (twoRows ? [shownTops.slice(0, split), shownTops.slice(split)] : [shownTops])
      .map((ts, i) => h("ul", { class: twoRows ? `row${i + 1}` : "" }, ts.map(branch)));
    if (offTops.length) rowUls.at(-1).append(drawer("__top", offTops));
    const root = o.discover
      ? h("div", { class: "ocard root", "data-root": "1" }, h("span", { class: "nm" }, "All music"), h("span", { class: "ct" }, plural(tops.length, "genre")))
      : h("div", { class: "ocard root", "data-root": "1" }, h("span", { class: "nm" }, "Your library"), h("span", { class: "ct" }, plural(L.songs.length, "song")));
    const org = h("ul", { class: "org" + (twoRows ? " two-rows" : ""), style: `--zoom:${chartView.zoom * ZOOM_BASE}; --ow:${cardWidth()}px` }, h("li", {}, root, ...rowUls));
    if (twoRows) {   // the joining line follows the layout: drawn once it's laid out, again whenever its size changes
      new ResizeObserver(() => linkRows(org)).observe(org);
    }
    const chart = h("div", { class: "ochart" + (o.canEdit ? " can-edit" : "") }, org);
    chart.addEventListener("pointerdown", e => {   // drag empty space to pan
      if (e.button !== 0 || e.target.closest("button")) return;
      Object.assign(cpan, { el: chart, x: e.clientX, y: e.clientY, l: chart.scrollLeft, t: chart.scrollTop });
      chart.classList.add("panning");
    });
    chart.addEventListener("scroll", () => { chartView.sx = chart.scrollLeft; chartView.sy = chart.scrollTop; });
    requestAnimationFrame(() => {
      if (chartView.sx != null) { chart.scrollLeft = chartView.sx; chart.scrollTop = chartView.sy; }
      else chart.scrollLeft = (chart.scrollWidth - chart.clientWidth) / 2;   // first look: centred under "Your library"
    });
    const zv = h("output", {}, Math.round(chartView.zoom * 100) + "%");
    const setZoom = z => { chartView.zoom = Math.min(1.6, Math.max(0.35, Math.round(z * 100) / 100)); org.style.setProperty("--zoom", chartView.zoom * ZOOM_BASE); zv.textContent = Math.round(chartView.zoom * 100) + "%"; };
    const tools = h("div", { class: "row ozoom" },
      h("span", { class: "note legend", title: o.discover ? "" : "Solid boxes are on your list; the stronger the colour, the more of your songs. Dashed boxes are off: "
          + "their songs go to the nearest solid box above. Each genre family has its own colour." + (o.canEdit ? " Drop a box on “Your library” to make it top-level." : "") },
        o.discover ? "Click a genre to see its popular albums. Click again deeper to narrow it down." : "Solid: on your list. Dashed: off. Stronger colour: more songs."),
      !o.discover ? h("button", { class: "btn small", type: "button", id: "hideEmpty", "aria-pressed": String(chartPrefs.hideEmpty),
        title: "Genres none of your songs are tagged with wait in the “+N more” chips",
        onclick: () => { chartPrefs.hideEmpty = !chartPrefs.hideEmpty; saveChartPrefs(); o.onChange(); } }, chartPrefs.hideEmpty ? "Show Empty" : "Hide Empty") : null,
      h("div", { class: "seg", role: "group", "aria-label": "Rows of top-level genres", id: "chartRows" }, [1, 2].map(n => h("button", { type: "button", "aria-pressed": String(chartPrefs.rows === n),
        onclick: () => { chartPrefs.rows = n; saveChartPrefs(); chartView.sx = null; o.onChange(); } }, n === 1 ? "1 Row" : "2 Rows"))),
      h("button", { class: "btn small", type: "button", "aria-label": "Zoom out", onclick: () => setZoom(chartView.zoom - 0.1) }, "−"), zv,
      h("button", { class: "btn small", type: "button", "aria-label": "Zoom in", onclick: () => setZoom(chartView.zoom + 0.1) }, "+"),
      h("button", { class: "btn small", type: "button", title: "Zoom so the whole chart fits", onclick: () => {
        // the whole chart, both ways: two rows make it narrow and tall, so width alone would zoom it past the bottom
        const b = org.getBoundingClientRect(), z = chartView.zoom * ZOOM_BASE;
        setZoom(Math.min((chart.clientWidth - 32) / (b.width / z), (chart.clientHeight - 32) / (b.height / z)) / ZOOM_BASE);
        chart.scrollLeft = 0; chart.scrollTop = 0;
      } }, "Fit"));
    return h("div", { class: "ochart-wrap" }, tools, chart);
  }

  // ----- editing the genre tree (the genre chart, built in) -----
  function useSavedRules() {   // the app sends the settings in use; the mockup keeps its defaults
    const r = L.genre_rules;
    if (!r) return;
    prefsState.source = r.source; prefsState.family = r.family;
    gEdit.moves = { ...r.moves }; gEdit.picked = new Set(r.list); gEdit.before = null;
  }
  const rulesNow = () => ({ list: [...pickedSet()], source: prefsState.source, family: prefsState.family, moves: { ...gEdit.moves } });
  function reloadLibrary() {   // after a re-file: songs have new genres, so the tree's counts change too
    return load("data").then(d => {
      L = d; G = null; gLoading = false; libCount.clear(); albumsAsked.clear();
      useSavedRules(); derive(); route();
    });
  }
  function watchRefile() {
    const total = L.songs.length;
    const tick = () => apiReady.then(() => window.pywebview.api.refile_status()).then(st => {
      if (st.running) {
        $("lcdTitle").textContent = "Re-filing genres";
        $("lcdSub").textContent = `${st.done} of ${plural(total, "song")}`;
        $("lcdBar").style.width = (total ? Math.min(100, Math.round(st.done / total * 100)) : 0) + "%";
        setTimeout(tick, 700);
        return;
      }
      $("lcdBar").style.width = "0";
      toast(st.code === 0 ? `Genres re-filed: ${plural(st.done, "song")} checked${st.kept ? `, ${st.kept} set by hand kept` : ""}`
        : `Re-filing stopped with a problem: ${st.errors.slice(-1)[0] || "exit code " + st.code}`);
      reloadLibrary().catch(e => toast(`Couldn't reload the library (${errText(e)})`));
    }, e => toast(`Lost track of the re-file (${errText(e)})`));
    tick();
  }
  function baseline() {   // the saved state that changes are counted against
    if (!gEdit.before) gEdit.before = { picked: new Set(pickedSet()), moves: { ...gEdit.moves }, family: prefsState.family, source: prefsState.source };
  }
  // A genre moved back where it belongs is also switched on or off as it was when saved
  // (moving it switched it off), so moving it back and forth changes nothing.
  function putBack(g) {
    delete gEdit.moves[g];
    const b = gEdit.before;
    if (b && b.picked.has(g)) pickedSet().add(g);
    else if (b) pickedSet().delete(g);
  }
  function editChanges() {
    const b = gEdit.before, out = [];
    pickedSet().forEach(g => { if (!b.picked.has(g)) out.push(`${tc(g)} on`); });
    b.picked.forEach(g => { if (!pickedSet().has(g)) out.push(`${tc(g)} off`); });
    Object.keys({ ...b.moves, ...gEdit.moves }).forEach(g => { if (b.moves[g] !== gEdit.moves[g]) out.push(`${tc(g)} → ${gEdit.moves[g] ? tc(gEdit.moves[g]) : (g in gEdit.moves ? "top level" : "back")}`); });
    if (b.family !== prefsState.family) out.push(prefsState.family === "sound" ? "Grouped by sound" : "Grouped by history");
    if (b.source !== prefsState.source) out.push(`Look up by ${prefsState.source === "track" ? "song" : prefsState.source}`);
    return out;
  }
  // Mockup estimate of songs your edits move: each song goes to the genre on the list above its
  // most specific tag, worked out with the saved settings and with your changes; count the
  // songs where those differ. (The app runs the real genre rules on each song's saved tags.)
  function songsThatMove() {
    const tagsOf = new Map();
    Object.entries(G.nodes).forEach(([g, n]) => n.lib.forEach(i => { if (!tagsOf.has(i)) tagsOf.set(i, []); tagsOf.get(i).push(g); }));
    const estimate = () => {
      const out = new Map();
      tagsOf.forEach((tags, i) => out.set(i, filedUnder([...tags].sort((a, b) => chainOf(b).length - chainOf(a).length)[0])));
      return out;
    };
    const now = estimate();
    const b = gEdit.before, keep = { picked: gEdit.picked, moves: gEdit.moves, family: prefsState.family };
    gEdit.picked = b.picked; gEdit.moves = b.moves; prefsState.family = b.family;
    const saved = estimate();
    gEdit.picked = keep.picked; gEdit.moves = keep.moves; prefsState.family = keep.family;
    let moved = 0;
    now.forEach((g, i) => { if (g !== saved.get(i)) moved++; });
    return moved;
  }
  function editBar(refresh) {
    const changes = editChanges();
    return h("div", { class: "editbar" },
      h("div", { style: "min-width:0" }, h("b", {}, plural(changes.length, "unsaved change")),
        h("p", { class: "note" }, changes.slice(0, 4).join(" · ") + (changes.length > 4 ? " · …" : ""))),
      h("div", { class: "row" },
        h("button", { class: "btn", type: "button", onclick: () => { const b = gEdit.before; gEdit.picked = new Set(b.picked); gEdit.moves = { ...b.moves };
          prefsState.family = b.family; prefsState.source = b.source; toast("Changes discarded"); refresh(); } }, "Discard"),
        h("button", { class: "btn primary", type: "button", onclick: () => saveSheet(changes) }, "Save…")));
  }
  function saveSheet(changes) {
    const n = IN_APP ? 0 : songsThatMove();
    const close = () => back.remove();
    let refile = false, busy = false;
    const refileDesc = h("span", {}, IN_APP ? "Counting exactly which songs would move…"
      : n ? `About ${plural(n, "song")} would move. Genres you set by hand stay.` : "No songs would move.");
    if (IN_APP) apiReady.then(() => window.pywebview.api.preview_genres(rulesNow())).then(pv => {
      const moves = pv.top.map(m => `${m.from} → ${m.to}${m.n > 1 ? ` (${m.n})` : ""}`).join(", ");
      const parts = [pv.edits ? `${plural(pv.edits, "song")} would move: ${moves}${pv.edits > pv.top.reduce((a, m) => a + m.n, 0) ? ", …" : ""}.` : "Your changes move no songs."];
      if (pv.refile > pv.edits) parts.push(`${plural(pv.refile - pv.edits, "more song")} filed under older rules would be updated too.`);
      if (pv.untagged) parts.push(`${plural(pv.untagged, "song")} have no saved tags yet, so they're looked up again (slower).`);
      parts.push("Genres you set by hand stay.");
      refileDesc.textContent = parts.join(" ");
    }, e => { refileDesc.textContent = `Couldn't count the songs (${errText(e)}). Saving still works.`; });
    const save = btn => {
      if (!IN_APP) { close(); gEdit.before = null; route(); toast(refile ? `Saved. Re-filing ${plural(n, "song")}…` : "Saved. New downloads use these genres."); return; }
      if (busy) return;
      busy = true; btn.disabled = true; btn.textContent = "Saving…";
      apiReady.then(() => window.pywebview.api.save_genres(rulesNow(), refile)).then(saved => {
        close(); L.genre_rules = saved; L.genres = saved.list; useSavedRules(); route();
        if (refile) { toast("Saved. Re-filing your library…"); watchRefile(); } else toast("Saved. New downloads use these genres.");
      }, e => { busy = false; btn.disabled = false; btn.textContent = "Save"; toast(`Couldn't save (${errText(e)})`); });
    };
    const opt = (val, title, desc) => h("label", { class: "choice" }, h("input", { type: "radio", name: "applyTo", checked: val === refile, onchange: () => refile = val }),
      h("span", {}, h("b", {}, title), h("small", {}, desc)));
    const back = h("div", { class: "sheet-back", onclick: e => { if (e.target === back) close(); } },
      h("div", { class: "sheet wide", role: "dialog", "aria-modal": "true", "aria-label": "Save genre changes" },
        h("div", {}, h("h3", {}, "Save genre changes"), h("p", { class: "note", style: "margin:4px 0 14px" }, changes.join(" · ")),
          h("div", { class: "choices" },
            opt(false, "New downloads only", "Songs you already have keep their genre."),
            opt(true, "Also re-file my library", refileDesc)),
          h("div", { class: "row", style: "justify-content:flex-end" },
            h("button", { class: "btn", type: "button", onclick: close }, "Back"),
            h("button", { class: "btn primary", type: "button", onclick: e => save(e.currentTarget) }, "Save")))));
    document.body.append(back);
  }
  // Last.fm albums for a genre, fetched once per genre when it's opened; redraws only if still selected.
  const albumsAsked = new Map();
  function popularPending(sel, node, redraw) {
    if (!IN_APP) return h("p", { class: "note" }, "In the app these load from ListenBrainz when you open the genre. This mockup has them for the genres your library uses most.");
    const failed = albumsAsked.get(sel);
    if (failed instanceof Error) return h("p", { class: "note" }, `Couldn't load popular albums (${errText(failed)}). `,
      h("button", { class: "btn small", type: "button", onclick: () => { albumsAsked.delete(sel); redraw(); } }, "Try Again"));
    if (!albumsAsked.has(sel)) {
      albumsAsked.set(sel, true);
      apiReady.then(() => window.pywebview.api.genre_albums(sel))
        .then(list => { node.albums = list || []; })
        .catch(err => { albumsAsked.set(sel, err instanceof Error ? err : new Error(errText(err))); })
        .finally(redraw);
    }
    return h("p", { class: "note" }, "Finding popular albums…");
  }
  function popTile(a) {
    const own = ownedAlbum(a.title, a.artist);
    const img = a.cover ? h("img", { class: "art", src: a.cover, alt: "", loading: "lazy" }) : placeholder(a.title);
    return h("button", { class: "pop", type: "button", "aria-label": `${a.title} by ${a.artist}`, onclick: () => albumSheet(a, own) },
      img, own ? h("span", { class: "chip ok badge" }, icon("check"), "In library") : null,
      own ? null : h("span", { class: "get", "aria-hidden": "true" }, icon("get")),
      h("span", { class: "t1" }, a.title), h("span", { class: "t2" }, a.artist));
  }
  function albumSheet(a, own) {
    const close = () => back.remove();
    const back = h("div", { class: "sheet-back", onclick: e => { if (e.target === back) close(); } },
      h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": a.title },
        a.cover ? h("img", { class: "art", src: a.cover, alt: "" }) : placeholder(a.title),
        h("div", {},
          h("p", { class: "meta note" }, "Album"),
          h("h3", {}, a.title), h("p", { class: "by" }, a.artist),
          h("p", { class: "note", style: "margin-top:8px" }, own ? `You have ${plural(own.songs.length, "song")} from this album.` :
            "phoenixmp3 looks it up on MusicBrainz, lets you pick the edition, then finds each track on YouTube Music."),
          h("div", { class: "row" },
            own ? h("button", { class: "btn", type: "button", onclick: () => { close(); go("album-" + own.id); } }, "Show in Library") : null,
            h("button", { class: "btn primary", type: "button", onclick: () => {
              close();
              if (isDemo(a.title)) { getState.mode = "search"; getState.q = a.title; getState.tab = "albums"; getState.pick = 0; getState.edition = DEMO.editions.findIndex(e => e.default); getState.chosen = null; route(); }
              else startRun([{ t: "Whole album", a: a.artist, al: a.title, cover: a.cover }], `${a.title} · ${a.artist}`);
            } }, icon("get"), own ? "Get the Rest" : "Get Album"),
            h("button", { class: "btn ghost", type: "button", onclick: close }, "Close")))));
    document.body.append(back);
    const onKey = e => { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } };
    document.addEventListener("keydown", onKey);
    back.querySelector(".btn.primary").focus();
  }
  const isYouTube = q => /^(https?:\/\/)?((www|m|music)\.)?(youtube\.com|youtu\.be)\//i.test(q.trim());
  // Spotify / Apple Music links: their song list is read and each song found on YouTube Music (servicelinks.py)
  function serviceLink(q) {
    const m = q.trim().match(/^(?:https?:\/\/)?(open\.spotify\.com|music\.apple\.com)\/(?:[a-z]{2}(?:-[a-z]{2})?\/|intl-[a-z]{2}(?:-[a-z]{2})?\/)?(playlist|album|track|song)\//i);
    if (!m) return null;
    const what = /^(track|song)$/i.test(m[2]) || /[?&]i=\d/.test(q) ? "song" : m[2].toLowerCase();
    return { service: /spotify/i.test(m[1]) ? "Spotify" : "Apple Music", what };
  }
  const serviceHost = q => (q.trim().match(/^(?:https?:\/\/)?(open\.spotify\.com|music\.apple\.com)(?:\/|$)/i) || [])[1];
  const isLink = q => isYouTube(q) || !!serviceHost(q);
  const isDemo = q => norm(q).includes("tickets to my downfall") || norm(q).includes("tickets to my");
  // the same heading in Search and Browse by Genre, so the switch under it stays put
  const getHead = () => h("div", { class: "head", style: "margin:0;justify-content:center;text-align:center" }, h("div", {}, h("h1", {}, "Get Music"),
    h("p", { class: "sub" }, "Search, paste a link or browse by genre. phoenixmp3 finds the official album or song, matches it on YouTube Music and tags it properly.")));
  function viewGet() {
    if (getState.mode === "browse") {   // same layout as the Genres tab: chart left, music panel right
      return h("div", {}, h("div", { class: "hero-search" }, getHead(), modeSwitch()), genreExplorer("get", getState));
    }
    const wrap = h("div", {});
    const input = h("input", { id: "getQ", type: "search", value: getState.q, autocomplete: "off",
      placeholder: "Search for an album, song or artist — or paste a YouTube, Spotify or Apple Music link", "aria-label": "Search or paste a link" });
    const out = h("div", {});
    const tabs = h("div", { class: "seg", role: "group", "aria-label": "Result type" },
      ["all", "albums", "songs", "artists"].map(t => h("button", { type: "button", "aria-pressed": String(getState.tab === t),
        onclick: () => { getState.tab = t; getState.pick = null; draw(); } }, t[0].toUpperCase() + t.slice(1))));
    const filterBox = h("div", { class: "artist-filter" });
    function draw() {
      [...tabs.children].forEach(b => b.setAttribute("aria-pressed", String(b.textContent.toLowerCase() === getState.tab)));
      const ar = getState.artist;
      filterBox.replaceChildren(ar && getState.tab !== "artists" ? h("span", { class: "chip acc", id: "artistFilter" }, `Only ${ar.name}`,
        h("button", { type: "button", "aria-label": "Search every artist", onclick: () => { getState.artist = null; draw(); } }, "×")) : "");
      const q = getState.q.trim();
      if (!q) { out.replaceChildren(); tabs.hidden = true; return; }
      if (isLink(q)) { tabs.hidden = true; out.replaceChildren(linkCard(q)); return; }
      tabs.hidden = false;
      if (IN_APP) { out.replaceChildren(liveResults(q)); return; }
      if (getState.pick != null && ["all", "albums"].includes(getState.tab) && isDemo(q)) { out.replaceChildren(releaseView()); return; }
      out.replaceChildren(resultsList(q));
    }
    // In the app every search asks MusicBrainz (one request a second), so wait until typing stops
    let typing;
    input.addEventListener("input", () => {
      getState.q = input.value; getState.pick = null;
      clearTimeout(typing);
      if (IN_APP && !isLink(input.value)) typing = setTimeout(draw, 450); else draw();
    });
    input.addEventListener("paste", () => setTimeout(() => { getState.q = input.value; draw(); }, 0));
    wrap.append(h("div", { class: "hero-search" },
      getHead(),
      modeSwitch(),
      h("div", { class: "big-input" }, icon("search"), input),
      IN_APP ? null : h("div", { class: "tries" }, ["tickets to my downfall", "fade into you", "https://music.youtube.com/playlist?list=…"].map(t =>   // the mockup's sample searches
        h("button", { type: "button", onclick: () => { getState.q = t; getState.pick = null; getState.artist = null; input.value = t; draw(); } },
          t.startsWith("http") ? "Paste a link" : t))),
      h("div", { style: "display:flex;justify-content:center" }, tabs), filterBox), out);
    draw();
    setTimeout(() => input.focus(), 0);
    return wrap;
  }
  function libraryMatches(q) {
    const f = norm(q); if (!f) return [];
    return L.albums.filter(al => norm(`${al.name} ${al.artist}`).includes(f) || f.includes(norm(al.name)) && norm(al.name).length > 5).slice(0, 4);
  }
  function resultsList(q) {
    const box = h("div", { class: "results" });
    const lib = libraryMatches(q);
    const libAlbum = name => L.albums.find(al => norm(al.name) === norm(name));
    if (getState.tab === "albums" || getState.tab === "all") {
      if (isDemo(q)) {
        DEMO.albums.forEach((r, i) => {
          const mine = libAlbum(r.title);
          box.append(h("button", { class: "res", type: "button", onclick: () => { getState.pick = i; getState.edition = DEMO.editions.findIndex(e => e.default); getState.chosen = null; route(); } },
            mine && i === 0 ? cover(mine) : placeholder(r.title),
            h("div", {}, h("b", {}, r.title), h("small", {}, `${r.type || "Album"} · ${r.artist} · ${r.year || "?"}`)),
            i === 0 && mine ? h("span", { class: "chip ok" }, icon("check"), "Some in library") : h("span", { class: "chip mute" }, `Match ${r.score}%`)));
        });
      } else {
        box.append(h("p", { class: "note", style: "padding:6px 10px" }, "In the app this searches MusicBrainz live. This mockup has one sample search: try “tickets to my downfall”."));
      }
    } else if (getState.tab === "songs") {
      const sample = [
        { t: "Fade Into You", a: "Mazzy Star", al: "So Tonight That I Might See", y: 1993, len: 295 },
        { t: "Fade Into You (live)", a: "Mazzy Star", al: "KCRW session", y: 1993, len: 196, v: true },
      ];
      if (norm(q).includes("fade")) sample.forEach(r => box.append(h("button", { class: "res", type: "button", onclick: () => startRun([{ t: r.t, a: r.a, al: r.al }], "Fade Into You") },
        placeholder(r.al), h("div", {}, h("b", {}, r.t), h("small", {}, `${r.a} · ${r.al} · ${r.y} · ${mins(r.len)}`)),
        r.v ? h("span", { class: "chip warn" }, "Live version") : h("span", { class: "chip acc" }, icon("get"), "Get"))));
      else box.append(h("p", { class: "note", style: "padding:6px 10px" }, "Song search runs live in the app. Sample: try “fade into you”."));
    } else {
      const ar = artists.filter(a => norm(a.name).includes(norm(q))).slice(0, 6);
      ar.forEach(a => box.append(h("button", { class: "res", type: "button", onclick: () => go("artist-" + a.id) },
        a.albums[0].cover ? h("img", { class: "art", src: a.albums[0].cover, alt: "", style: "border-radius:50%" }) : placeholder(a.name),
        h("div", {}, h("b", {}, a.name), h("small", {}, `In your library · ${plural(a.songs, "song")}`)), h("span", { class: "chip ok" }, icon("check"), "In library"))));
      if (!ar.length) box.append(h("p", { class: "note", style: "padding:6px 10px" }, "Artist search with their full discography runs live in the app."));
    }
    if (lib.length && (getState.tab === "albums" || getState.tab === "all")) {
      box.append(h("h2", { class: "section-title" }, "Already in your library"));
      lib.forEach(al => box.append(h("button", { class: "res", type: "button", onclick: () => go("album-" + al.id) }, cover(al),
        h("div", {}, h("b", {}, al.name), h("small", {}, `${al.artist} · ${plural(al.songs.length, "song")}`)), h("span", { class: "chip ok" }, icon("check"), "In library"))));
    }
    return box;
  }
  function releaseView() {
    const rel = DEMO.release, mine = L.albums.find(al => norm(al.name) === norm(rel.title));
    const have = new Set(L.songs.filter(s => norm(s.a).includes("mgk") || norm(s.a).includes("machine gun kelly")).map(s => norm(s.t)));
    const ed = DEMO.editions[getState.edition] || DEMO.editions[0];
    const tracks = DEMO.tracks.slice(0, Math.min(ed.tracks, DEMO.tracks.length));
    const extra = Math.max(0, ed.tracks - DEMO.tracks.length);
    const status = t => have.has(norm(t.title)) ? "have" : (t.n === 9 ? "unsure" : "found");
    if (!getState.chosen) getState.chosen = new Set(tracks.filter(t => status(t) === "found").map(t => t.n));
    const box = h("div", { class: "release" });
    const count = h("b", {});
    const dlBtn = h("button", { class: "btn primary", type: "button" }, icon("get"), "Download");
    const refresh = () => { const n = getState.chosen.size; count.textContent = n ? plural(n, "song") + " to download" : "Nothing selected"; dlBtn.disabled = !n; };
    dlBtn.addEventListener("click", () => {
      const pick = tracks.filter(t => getState.chosen.has(t.n)).map(t => ({ t: t.title, a: "mgk", al: rel.title }));
      startRun(pick, rel.title);
    });
    box.append(h("button", { class: "btn ghost", type: "button", onclick: () => { getState.pick = null; route(); } }, "‹ All results"));
    box.append(h("div", { class: "album-hero", style: "margin-top:12px" }, mine ? cover(mine) : placeholder(rel.title),
      h("div", {},
        h("p", { class: "meta" }, `${rel.type} · ${rel.year} · MusicBrainz`),
        h("h1", {}, rel.title), h("span", { class: "by" }, rel.artist),
        h("p", { class: "note" }, "Edition"),
        h("div", { class: "editions", role: "group", "aria-label": "Edition" }, DEMO.editions.map((e, i) => h("button", {
          class: "ed", type: "button", "aria-pressed": String(i === getState.edition),
          onclick: () => { getState.edition = i; getState.chosen = null; route(); } },
          e.default ? "Standard" : (e.tracks > 20 ? "Deluxe" : "Expanded"), h("small", {}, `${e.tracks} tracks · ${e.formats.join(", ")}`)))))));
    box.append(h("div", { class: "row", style: "margin-bottom:10px" },
      h("span", { class: "chip ok" }, icon("check"), `${tracks.filter(t => status(t) === "have").length} in your library`),
      h("span", { class: "chip acc" }, icon("play"), `${tracks.filter(t => status(t) === "found").length} found on YouTube Music`),
      h("span", { class: "chip warn" }, icon("q"), "1 to check"),
      extra ? h("span", { class: "chip mute" }, `${extra} more tracks load in the app`) : null));
    box.append(h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, h("th", { style: "width:34px" }, ""), h("th", { class: "num" }, "#"), h("th", {}, "Title"), h("th", {}, "Status"), h("th", { class: "time" }, "Time"))),
      h("tbody", {}, tracks.map(t => {
        const st = status(t);
        const cb = h("input", { type: "checkbox", class: "chk", "aria-label": "Download " + t.title, checked: getState.chosen.has(t.n), disabled: st === "have" });
        cb.addEventListener("change", () => { cb.checked ? getState.chosen.add(t.n) : getState.chosen.delete(t.n); refresh(); });
        return h("tr", { class: "r" }, h("td", {}, cb), h("td", { class: "num" }, t.n), h("td", {}, t.title),
          h("td", {}, st === "have" ? h("span", { class: "chip ok" }, icon("check"), "In library")
            : st === "unsure" ? h("span", { class: "chip warn", title: "MusicBrainz has no length for it, so only the title and artist matched" }, icon("q"), "Check match")
            : h("span", { class: "chip acc" }, icon("play"), "Album playlist")),
          h("td", { class: "time" }, t.length ? mins(t.length) : "–"));
      }))));
    box.append(h("div", { class: "sticky-foot" }, h("div", {}, count, h("p", { class: "note" }, "Tagged with this exact album, track numbers and year. Songs you already have are skipped.")), dlBtn));
    refresh();
    return box;
  }
