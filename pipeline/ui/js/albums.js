// Recently Added, the Albums page (colour wall, grid, Record Shelf, Wall Show, side panel, cover colours), an album page, playing and deleting songs.
// One of the page's plain scripts, loaded in a fixed order by index.html; they share one scope.
"use strict";
  function viewRecent() {
    const sorted = [...L.albums].sort((a, b) => b.added - a.added);
    if (!sorted.length) return h("div", {}, head("Recently Added"), h("div", { class: "empty" }, "No music yet. ",
      h("a", { href: "#get", style: "color:var(--accent)" }, "Get Music"), " to download your first songs, or ",
      h("a", { href: "#", style: "color:var(--accent)", onclick: e => { e.preventDefault(); importFolder(); } }, "import the music you already have"), "."));
    return h("div", {}, head("Recently Added"), h("div", { class: "grid" }, sorted.slice(0, 60).map(albumTile)));
  }
  function lastRun() {   // songs added in the most recent session (within 3 h of the newest)
    if (!L.songs.length) return null;
    const newest = Math.max(...L.songs.map(s => s.add));
    return L.songs.map((s, i) => [s, i]).filter(([s]) => newest - s.add < 3 * 3600).map(([, i]) => i);
  }
  function summarizeGenres(idxs) {
    const c = new Map(); idxs.forEach(i => { const g = L.songs[i].g || "No genre"; c.set(g, (c.get(g) || 0) + 1); });
    return [...c].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g, n]) => `${g} ${n}`).join(", ");
  }

  // Albums: a colour wall of every cover (default) or the grid. A click opens the album at the side;
  // "Open Album" there goes to its page. "Complete albums" greys out the ones you don't have every song
  // of, when MusicBrainz knows the album's track count (al.total); albums without one stay as they are.
  let albumView = prefGet("phx-albums-view", "wall"); if (!["wall", "grid", "shelf"].includes(albumView)) albumView = "wall";
  let albumComplete = prefGet("phx-albums-complete", "") === "1";
  let albumSideId = null;   // the album open in the side panel
  const albumState = al => !al.total ? "unknown" : al.songs.length >= al.total ? "complete" : "incomplete";
  // Complete Albums greys everything but complete albums: incomplete ones, ones without a track count
  // (mostly unmatched YouTube songs) and singles. The
  // library doesn't store a release's type, so a release of up to SINGLE_MAX tracks counts as a single
  // (singles with a B-side are still checked)
  const SINGLE_MAX = 1, isSingle = al => al.total > 0 && al.total <= SINGLE_MAX;
  const WALL_STEP = 1500;   // covers drawn at a time (big libraries)
  function viewAlbums() {
    const sorts = {
      recent: (a, b) => b.added - a.added,
      artist: (a, b) => a.artist.localeCompare(b.artist, undefined, { sensitivity: "base" }) || a.name.localeCompare(b.name),
      title: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      year: (a, b) => (b.year || 0) - (a.year || 0),
    };
    const main = h("div", { class: "al-main" }), sub = h("span", {});
    const side = h("aside", { class: "ex-album al-side", id: "alSide", hidden: true, "aria-label": "Album" });
    let wallLimit = WALL_STEP, run = 0, wallCols = 0, unfinished = false;
    const wallSpace = () => main.parentNode?.clientWidth || main.clientWidth || 1200;   // the side panel's width included
    const wallWidth = () => Math.max(3, Math.floor(wallSpace() / WALL_TILE));
    const open = al => { albumSideId = al.id; albumSide(al, side); main.querySelectorAll("[data-al]").forEach(el => el.classList.toggle("cur", +el.dataset.al === al.id)); };
    const shownAlbums = () => L.albums.filter(a => !albumFilter.trim() || matchesAll(`${a.name} ${a.artist} ${a.genre || ""} ${a.year || ""}`, albumFilter));
    const mark = (el, al) => { el.dataset.al = al.id; if (albumComplete && (isSingle(al) || albumState(al) !== "complete")) el.classList.add("al-incomplete"); if (al.id === albumSideId) el.classList.add("cur"); return el; };
    const counts = () => { const c = { complete: 0, incomplete: 0, unknown: 0, single: 0 }; L.albums.forEach(a => c[isSingle(a) ? "single" : albumState(a)]++); return c; };
    const sel = h("select", { class: "select", id: "albumSort", "aria-label": "Sort albums", onchange: e => { albumSort = e.target.value; fill(); } },
      ...Object.entries({ recent: "Recently Added", artist: "Artist", title: "Title", year: "Year" }).map(([v, t]) => h("option", { value: v, selected: v === albumSort }, t)));
    const fill = () => {
      const shown = shownAlbums(), my = ++run;
      let text = albumFilter.trim() ? `${shown.length} of ${plural(L.albums.length, "album")}` : `${plural(L.albums.length, "album")}, singles included`;
      if (albumComplete) { const c = counts(); text += ` · ${c.complete} complete, ${c.incomplete} missing songs` + (c.unknown ? `, ${c.unknown} couldn't be checked (track count unknown)` : "") + (c.single ? `, ${plural(c.single, "single")}` : ""); }
      sub.textContent = text;
      sel.hidden = albumView !== "grid"; showBtn.hidden = albumView !== "wall";
      if (!shown.length) { main.replaceChildren(h("div", { class: "empty" }, albumFilter.trim() ? `No albums match “${albumFilter.trim()}”.` : "No albums yet.")); return; }
      if (albumView === "grid") {
        main.replaceChildren(h("div", { class: "grid" }, shown.sort(sorts[albumSort]).map(al => mark(h("a", { class: "tile", href: "#album-" + al.id,
          onclick: e => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); open(al); } },
          cover(al), h("span", { class: "t1" }, al.name), h("span", { class: "t2" }, al.artist)), al))));
        return;
      }
      if (albumView === "shelf") { main.replaceChildren(recordShelf(shown, open, mark)); return; }
      main.replaceChildren(h("p", { class: "note", id: "alWallNote" }, "Sorting covers by colour…"));
      coverColours(shown, (n, all) => { const p = $("alWallNote"); if (p && my === run) p.textContent = `Sorting covers by colour… ${n} of ${all}`; }).then(cols => {
        if (my !== run) return;
        wallShown = { albums: shown, colours: cols };   // what the Wall Show shows
        if (!main.isConnected) { unfinished = true; return; }   // left before the colours were sorted: drawn on return
        wallCols = wallWidth();
        const order = wallOrder(shown, cols, wallCols);
        const tiles = order.slice(0, wallLimit).map(al => mark(h("button", { type: "button", class: "al-wtile", "aria-label": `${al.name} by ${al.artist}`, onclick: () => open(al) },
          cover(al), h("span", { class: "al-wlabel" }, h("b", {}, al.name), " — ", al.artist)), al));
        main.replaceChildren(h("div", { class: "al-wall", id: "alWall", style: `grid-template-columns: repeat(${wallCols}, minmax(0, 1fr))` }, tiles),
          ...(order.length > wallLimit ? [h("div", { style: "text-align:center;padding:12px" }, h("button", { type: "button", class: "btn small",
            onclick: () => { wallLimit += WALL_STEP; fill(); } }, `Show more (${(order.length - wallLimit).toLocaleString()} left)`))] : []));
        // The covers on screen load first (lazy); once the page is idle every other cover of the wall loads
        // too, so scrolling never waits for a row of covers to be fetched and decoded (that made the
        // first scroll stutter). At most WALL_STEP covers.
        const rest = () => tiles.forEach(t => { const img = t.firstChild; if (img.tagName === "IMG") img.loading = "eager"; });
        if (window.requestIdleCallback) requestIdleCallback(rest, { timeout: 1500 }); else setTimeout(rest, 300);
      });
    };
    const find = filterBox("albumFilter", "Filter albums", albumFilter, v => { albumFilter = v; wallLimit = WALL_STEP; fill(); });
    const viewSeg = h("div", { class: "seg", role: "group", "aria-label": "Show albums as", id: "albumView" }, [["wall", "Colour Wall"], ["grid", "Grid"], ["shelf", "Record Shelf"]].map(([k, t]) =>
      h("button", { type: "button", "data-view": k, "aria-pressed": String(albumView === k), onclick: e => {
        albumView = k; prefSet("phx-albums-view", k);
        e.currentTarget.parentNode.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.view === k))); fill(); } }, t)));
    const complete = h("button", { type: "button", class: "btn small al-complete", id: "albumComplete", "aria-pressed": String(albumComplete),
      title: "Light up only the albums you have every song of; singles and albums whose track count MusicBrainz doesn't know are greyed too",
      onclick: e => { albumComplete = !albumComplete; prefSet("phx-albums-complete", albumComplete ? "1" : ""); e.currentTarget.setAttribute("aria-pressed", String(albumComplete)); fill(); } },
      h("span", { class: "al-tick", "aria-hidden": "true" }, icon("check")), "Complete Albums");
    const showBtn = h("button", { type: "button", class: "btn small", id: "wallShowBtn", title: "Fill the window with the wall and let it drift; move the mouse or press a key to stop",
      onclick: () => { if (canShow()) startShow(); else toast("The wall is still sorting its covers"); } }, icon("play"), "Wall Show");
    // the wall's rows are part of its gradient: a window resize that changes the column count lays it out
    // again (opening the side panel only narrows the tiles, so the clicked cover stays where it is)
    const body = h("div", { class: "ex-body al-body" }, main, side);
    // (not disconnected when the page is left: route() keeps this page and puts it back)
    // held while the Wall Show has the window full screen: it comes back to the same size, so the wall
    // shouldn't be laid out twice for nothing (wallRefit checks once it's back)
    const refit = () => { if (!body.isConnected || wallHeld) return;
      // with some slack (tiles stretch or shrink up to ~30%), so a scrollbar coming and going can't flip it
      const fit = wallSpace() / WALL_TILE;
      if (albumView === "wall" && wallCols && (fit < wallCols - .3 || fit >= wallCols + 1.3)) fill(); };
    wallRefit = refit;
    new ResizeObserver(refit).observe(body);
    fill();
    const al0 = albumSideId != null && L.albums[albumSideId];
    if (al0) albumSide(al0, side);
    const page = h("div", {}, head("Albums", sub, viewSeg, showBtn, complete, find, sel), body);
    page.phxShown = () => { if (unfinished) { unfinished = false; fill(); } };   // route() put the kept page back
    return page;
  }
  // One rainbow from top to bottom, then the neutrals white to black. Covers go in hue order (OKLCH,
  // starting just before red so pinks end it), the sequence is cut into rows of the wall's width and
  // each row runs light to dark, so the covers above and below have nearly the same hue and lightness
  // and the wall reads as one gradient. (It used to be 7 lightness bands each sorted by hue, which
  // restarted the rainbow every few rows.) Muted covers (most photos) sort by their tint; only covers
  // with almost none (mean chroma under WALL_NEUTRAL) go with the neutrals. Covers without art last.
  const WALL_TILE = 90, WALL_HUE_START = 15, WALL_NEUTRAL = .02;
  function wallOrder(albums, colours, cols) {
    const keyed = albums.map((al, i) => { const c = colours[i];
      return c ? { al, H: (c[0] - WALL_HUE_START + 360) % 360, C: c[1], L: c[2] } : null; }).filter(Boolean);
    const seq = [...keyed.filter(k => k.C >= WALL_NEUTRAL).sort((x, y) => x.H - y.H),
                 ...keyed.filter(k => k.C < WALL_NEUTRAL).sort((x, y) => y.L - x.L)];
    const out = [];
    for (let i = 0; i < seq.length; i += cols) out.push(...seq.slice(i, i + cols).sort((x, y) => y.L - x.L).map(k => k.al));
    return [...out, ...albums.filter((al, i) => !colours[i])];
  }
  // Record Shelf (Albums): one box per genre, its records shuffled once per app start (SHELF_SEED: the
  // same order all session, a new dig next time; a new album lands at its own random spot). The shelf
  // shows each box's spines in their cover's colour, as thick as the songs you have; a spine or a box's
  // name opens the box as a crate to flip through (wheel, arrow keys, clicks). Only the records near the
  // front exist in the crate (one flipped forward, SHELF_BEHIND behind), so any box size costs the same;
  // the shelf draws at most SHELF_SPINES spines a box.
  const SHELF_SEED = Math.floor(Math.random() * 2147483647), SHELF_BEHIND = 14, SHELF_SPINES = 400, SHELF_FLIP_MS = 80;
  const shelfRank = id => { let x = 2166136261 ^ SHELF_SEED; for (const ch of String(id)) x = Math.imul(x ^ ch.charCodeAt(0), 16777619); return x >>> 0; };
  let shelfBox = null;              // the box open as a crate (its genre), kept while you look elsewhere
  const shelfPos = new Map();       // where each box was left: genre -> index of the front record
  let shelfKeys = null;             // the open crate's keys
  let shelfSize = null;             // the open crate's resize watcher (let go when it closes)
  document.addEventListener("keydown", e => {
    if (shelfKeys && !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey && !document.querySelector(".sheet-back") && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) shelfKeys(e);
  });
  // a cover colour ([hue, chroma, lightness] from coverColours) as a spine: a little richer than the
  // cover's average so the shelf isn't all grey, with ink that reads on it
  const spineColour = c => c ? { bg: `oklch(${c[2].toFixed(3)} ${Math.min(.19, c[1] * 1.8).toFixed(3)} ${c[0]})`, ink: c[2] > .66 ? "#161616" : "#f6f6f6" } : null;
  function recordShelf(shown, open, mark) {
    const byGenre = new Map();
    shown.forEach(al => { const g = al.genre || "No genre"; if (!byGenre.has(g)) byGenre.set(g, []); byGenre.get(g).push(al); });
    const boxes = [...byGenre].map(([name, list]) => ({ name, list: list.sort((a, b) => shelfRank(a.id) - shelfRank(b.id)) }))
      .sort((a, b) => b.list.length - a.list.length || a.name.localeCompare(b.name));
    const wrap = h("div", { class: "rs" });
    const showShelf = () => { shelfBox = null; shelfKeys = null; shelfSize?.disconnect(); wrap.replaceChildren(shelfView()); };
    const showBox = (box, at) => { shelfBox = box.name; if (at != null) shelfPos.set(box.name, at); wrap.replaceChildren(crateView(box)); };
    function shelfView() {
      const spines = new Map();
      const out = h("div", { class: "rs-shelf" }, boxes.map(box => h("section", { class: "rs-box" },
        h("button", { type: "button", class: "rs-boxname", onclick: () => showBox(box, shelfPos.get(box.name) || 0) },
          h("b", {}, box.name), h("span", {}, plural(box.list.length, "record")), h("span", { class: "rs-dig" }, "Dig through", icon("chevron"))),
        h("div", { class: "rs-row" }, box.list.slice(0, SHELF_SPINES).map((al, i) => {
          const w = Math.round(Math.max(10, Math.min(44, 7 + al.songs.length * 2.6))), ht = Math.round(148 + (shelfRank("h" + al.id) % 40));
          // the button is a slot as tall as a shelf row (so the planks line up); the spine stands in it
          const sp = h("span", { class: "rs-sp", style: `height:${ht}px` }, w >= 15 ? h("span", { class: "rs-st" }, al.name) : null, h("span", { class: "rs-peek", "aria-hidden": "true" }, cover(al)));
          spines.set(al.id, sp);
          return mark(h("button", { type: "button", class: "rs-spine", "aria-label": `${al.name} by ${al.artist}`, style: `width:${w}px`, onclick: () => showBox(box, i) }, sp), al);
        }), box.list.length > SHELF_SPINES ? h("button", { type: "button", class: "rs-more", onclick: () => showBox(box, SHELF_SPINES) }, `+${(box.list.length - SHELF_SPINES).toLocaleString()} more`) : null,
          h("span", { class: "rs-end", "aria-hidden": "true" })))));
      coverColours(shown, () => {}).then(cols => shown.forEach((al, i) => { const el = spines.get(al.id), c = spineColour(cols[i]); if (el && c) { el.style.background = c.bg; el.style.color = c.ink; } }));
      return out;
    }
    function crateView(box) {
      const list = box.list, recs = new Map();
      let cur = Math.min(shelfPos.get(box.name) || 0, list.length - 1), wheelAt = 0;
      const stack = h("div", { class: "rs-stack" }), scene = h("div", { class: "rs-scene" }, stack);
      const count = h("span", { class: "rs-count" }), info = h("div", { class: "rs-info", "aria-live": "polite" });
      const front = h("div", { class: "rs-front", "aria-hidden": "true" }, h("span", { class: "rs-tape" }, box.name), count);
      stack.append(front);
      const tabs = h("div", { class: "rs-tabs", role: "group", "aria-label": "Boxes" }, boxes.map(b => h("button", { type: "button", "aria-pressed": String(b === box),
        onclick: () => showBox(b) }, b.name)));
      const sizeIt = () => { const r = scene.getBoundingClientRect(), S = Math.round(Math.max(150, Math.min(330, r.height * .56, r.width * .62)));
        stack.style.setProperty("--S", S + "px"); };
      const place = (el, k) => {
        const tilt = ((+el.dataset.rank % 7) - 3) * .3;
        // a record flipped past swings forward and fades as it goes (left standing, it would hang over the crate's front)
        el.style.transform = k < 0 ? `translate3d(0, 12%, ${50 + k * 6}px) rotateX(-58deg)`
          : k === 0 ? "translate3d(0, -26%, 34px) rotateX(2deg)"
          : `translate3d(0, ${-k * 6}px, ${-k * 20}px) rotateX(15deg) rotateZ(${tilt}deg)`;
        el.style.opacity = k < 0 || k > SHELF_BEHIND ? 0 : 1;
        el.style.filter = k < 0 ? "brightness(.7)" : k === 0 ? "none" : `brightness(${Math.max(.42, 1 - k * .05).toFixed(2)})`;
        el.style.zIndex = String(k < 0 ? 600 : 500 - k);
        el.classList.toggle("on", k === 0);
        el.tabIndex = k === 0 ? 0 : -1;
        const img = el.firstChild, al = list[+el.dataset.i];
        if (k >= -1 && k <= 3 && al.art && !img.dataset.sharp) { img.dataset.sharp = "1"; const url = `art/${al.art}/m.jpg`, s = new Image(); s.onload = () => { img.src = url; }; s.src = url; }
      };
      const go = i => {
        cur = Math.max(0, Math.min(list.length - 1, i)); shelfPos.set(box.name, cur);
        for (const [i2, el] of recs) if (i2 < cur - 2 || i2 > cur + SHELF_BEHIND + 1) { el.remove(); recs.delete(i2); }
        for (let i2 = Math.max(0, cur - 2); i2 <= Math.min(list.length - 1, cur + SHELF_BEHIND + 1); i2++) {
          let el = recs.get(i2);
          if (!el) {   // a record coming into the window starts invisible where it belongs, then fades in
            const al = list[i2];
            el = h("div", { class: "rs-rec", role: "button", "aria-label": `${al.name} by ${al.artist}`, "data-i": i2, "data-rank": shelfRank(al.id) % 997,
              onclick: () => { const j = +el.dataset.i; if (j === cur) open(al); else go(j); },
              onkeydown: e => { if (e.key === " " && +el.dataset.i === cur) { e.preventDefault(); open(al); } } }, cover(al, "art"));
            el.classList.add("still"); place(el, i2 - cur); el.style.opacity = 0;
            stack.insertBefore(el, front); recs.set(i2, el);
            el.getBoundingClientRect(); el.classList.remove("still");   // the start state is drawn before the move
          }
          place(el, i2 - cur);
        }
        const al = list[cur];
        count.textContent = `${cur + 1} / ${list.length}`;
        info.replaceChildren(h("div", { class: "rs-title" }, h("b", {}, al.name), h("span", {}, [al.artist, al.year].filter(Boolean).join(" · "))),
          h("div", { class: "row" }, h("button", { type: "button", class: "btn primary small", onclick: () => playSongs(albumSongs(al).map(x => x.id)) }, icon("play"), "Play"),
            h("button", { type: "button", class: "btn small", onclick: () => open(al) }, "Details")));
      };
      scene.addEventListener("wheel", e => { e.preventDefault(); const t = performance.now(); if (t - wheelAt < SHELF_FLIP_MS) return; wheelAt = t; go(cur + (e.deltaY > 0 || e.deltaX > 0 ? 1 : -1)); }, { passive: false });
      const page = h("div", { class: "rs-crate" },
        h("div", { class: "rs-top" }, h("button", { type: "button", class: "btn small", onclick: showShelf }, icon("chevron", "i rs-back"), "All Boxes"), tabs,
          h("span", { class: "note" }, "Scroll or use the arrow keys to flip · Enter opens it")),
        scene, info);
      shelfKeys = e => {
        if (!page.isConnected) return;
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
        if (step) { e.preventDefault(); go(cur + step); }
        else if (e.key === "Home") { e.preventDefault(); go(0); }
        else if (e.key === "End") { e.preventDefault(); go(list.length - 1); }
        else if (e.key === "Enter" && !/^(BUTTON|A)$/.test(e.target.tagName)) { e.preventDefault(); open(list[cur]); }
        else if (e.key === "Escape" && !document.querySelector(".ex-album:not([hidden]) .side-close")) { e.preventDefault(); showShelf(); }   // an open side panel closes first
      };
      shelfSize?.disconnect(); shelfSize = new ResizeObserver(sizeIt); shelfSize.observe(scene);
      requestAnimationFrame(() => { sizeIt(); go(cur); });
      return page;
    }
    const box = shelfBox && boxes.find(b => b.name === shelfBox);
    if (box) wrap.append(crateView(box)); else wrap.append(shelfView());
    return wrap;
  }
  // Wall Show (dev/brainstorm/idle-wall.md): left alone on the colour wall for the Preferences time
  // (wallShowMin minutes; 0 = never), or started with the Wall Show button, the sidebar and header fade
  // away, the window goes full screen (showFullscreen) and the wall fills it with big covers, starting at the row that was in the middle of the
  // screen and drifting up at wallSpeed px a second (Preferences: Slow / Medium / Fast). After the neutrals it fades through black and
  // comes back in at the reds. Any mouse move, key, click or wheel ends it; that first input does nothing
  // else, and the wall underneath is left scrolled to the cover the show was on. Only the rows near the
  // screen exist (recycled as it drifts), so it costs the same for any library. wallAcross covers across
  // (Preferences), each a copy of the full-size cover just big enough for the screen's real pixels: the
  // 480 px m.jpg, or the 1000 px l.jpg on TVs and 4K screens (SHOW_SIZES). With reduced motion it shows
  // still screens that crossfade every SHOW_STILL_SECS instead of drifting.
  const SHOW_GAP_ROWS = 2, SHOW_STILL_SECS = 20, SHOW_WAKE_PX = 8, SHOW_FADE_OUT_MS = 300;
  // up to this many real pixels a cover -> that copy (a copy stretched ~12% still looks fine); "s" is the
  // wall's own thumbnail, already loaded
  const SHOW_SIZES = [[190, "s"], [540, "m"], [Infinity, "l"]];
  const WALL_SHOW_CHOICES = { 1: "After 1 minute", 3: "After 3 minutes", 5: "After 5 minutes", 0: "Never" };
  // appsettings.WALL_ACROSS; 0 = as many as the wall in the app (WALL_TILE), with the page gone
  const WALL_ACROSS_CHOICES = { 0: "Like the wall", 12: "12 across", 9: "9 across", 7: "7 across", 5: "5 across" };
  const WALL_SPEED_CHOICES = { 12: "Slow", 24: "Medium", 48: "Fast" };   // px a second, appsettings.WALL_SPEEDS
  let wallShowMin = 3, wallAcross = 0, wallSpeed = 24;
  try { const m = localStorage.getItem("phx-wall-show"); if (m in WALL_SHOW_CHOICES) wallShowMin = +m; } catch (e) {}
  try { const n = localStorage.getItem("phx-wall-across"); if (n in WALL_ACROSS_CHOICES) wallAcross = +n; } catch (e) {}
  try { const v = localStorage.getItem("phx-wall-speed"); if (v in WALL_SPEED_CHOICES) wallSpeed = +v; } catch (e) {}
  let wallShown = null;   // {albums, colours} of the wall last drawn
  let show = null;        // the running show: {stop(wake)}
  let wallHeld = false, wallRefit = null;   // the wall's resize layout, paused while the show is full screen
  // The show fills the screen: Python switches the window (app.pyw wall_fullscreen; the page's own full
  // screen needs a click, and an idle show has none). Resolves once Python has switched (or, given `size`,
  // the window is back at that [width, height]: quicker than Python's answer, so waking feels instant) and
  // the window has stopped resizing (SHOW_SETTLE_MS without a resize event), and after SHOW_SWITCH_MAX_MS
  // whatever happens, so waking can never leave a black screen; never rejects. Chained, so leaving always
  // comes after entering. The mockup has no window to switch.
  const SHOW_SETTLE_MS = 250, SHOW_SWITCH_MAX_MS = 4000;
  let fullChain = Promise.resolve();
  function showFullscreen(on, size) {
    const api = IN_APP && window.pywebview && window.pywebview.api;
    if (!api || !api.wall_fullscreen) return fullChain;
    return fullChain = fullChain.then(() => new Promise(done => {
      let quiet = 0, switched = false;
      const there = () => switched || (!!size && innerWidth === size[0] && innerHeight === size[1]);
      const finish = () => { clearTimeout(quiet); clearTimeout(most); removeEventListener("resize", wait); done(); };
      const wait = () => { clearTimeout(quiet); if (there()) quiet = setTimeout(finish, size && !switched ? SHOW_SETTLE_MS / 2 : SHOW_SETTLE_MS); };
      const most = setTimeout(finish, SHOW_SWITCH_MAX_MS);
      addEventListener("resize", wait);
      // a failed switch is in app.log; the show then runs in the window
      api.wall_fullscreen(on).then(() => { switched = true; wait(); }, finish);
    }));
  }
  // a window left full screen (the page reloaded mid-show) gets its frame back
  if (IN_APP) apiReady.then(() => window.pywebview.api.wall_fullscreen && window.pywebview.api.wall_fullscreen(false)).catch(() => {});
  const canShow = () => albumView === "wall" && !!wallShown && !!$("alWall")?.isConnected && !show
    && document.visibilityState === "visible" && !document.querySelector(".sheet-back");
  // the album on the wall in the middle of the page (where the show starts)
  function wallMiddle() {
    const r = view.getBoundingClientRect(), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const tile = el && el.closest(".al-wtile");
    return tile ? +tile.dataset.al : null;
  }
  // Black first (the page fades out under it), then full screen, then the covers fade in at the screen's
  // size. Waking reverses it: the window gets its frame back behind the black, the wall underneath is
  // scrolled to the show's middle cover, then the black fades away.
  const SHOW_BLACK_MS = 1500;   // .al-show's fade in
  function startShow() {
    if (!canShow()) return;
    const { albums, colours } = wallShown, keep = albums.map((al, i) => i).filter(i => albums[i].cover && colours[i]);
    if (!keep.length) return;
    const from = L.albums[wallMiddle()], windowSize = [innerWidth, innerHeight];
    const el = h("div", { class: "al-show", "aria-hidden": "true" }), inner = h("div", { class: "al-sin" });
    el.append(inner);
    document.body.append(el);
    document.body.classList.add("wall-show");
    wallHeld = true;
    requestAnimationFrame(() => el.classList.add("on"));
    let rolling = null, full = false, ended = false;
    const timer = setTimeout(() => {
      full = true; show.switching = true;
      showFullscreen(true).then(() => {
        if (ended) return;
        // the window moved under a still mouse: that wasn't someone moving it (wakeShow ignores pointer
        // moves while switching), and "moved" counts from where the pointer is now
        show.switching = false; showFrom = null;
        rolling = showRows(el, inner, keep.map(i => albums[i]), keep.map(i => colours[i]), from);
      });
    }, SHOW_BLACK_MS);
    show = { switching: false, stop: () => {
      ended = true; show = null; clearTimeout(timer);
      if (rolling) rolling.stop();
      // the cover in the middle of the show, so the wall comes back at the same place
      const c = document.elementFromPoint(innerWidth / 2, innerHeight / 2), id = c && c.dataset && c.dataset.al;
      const back = () => {
        wallHeld = false; if (wallRefit) wallRefit();
        const t = id != null && document.querySelector(`#alWall [data-al="${id}"]`);
        if (t) view.scrollTop += t.getBoundingClientRect().top - view.getBoundingClientRect().top - (view.clientHeight - t.offsetHeight) / 2;
        el.style.transitionDuration = `${SHOW_FADE_OUT_MS}ms`; el.classList.remove("on");
        document.body.classList.remove("wall-show");
        setTimeout(() => el.remove(), SHOW_FADE_OUT_MS);
      };
      if (full) showFullscreen(false, windowSize).then(back); else back();
    } };
  }
  // the drifting rows inside the show (sized for the window as it is now); {stop}
  function showRows(el, inner, list, colours, from) {
    const cols = wallAcross || Math.max(3, Math.floor(innerWidth / WALL_TILE)), tile = innerWidth / cols;
    const seq = wallOrder(list, colours, cols);
    const rowsN = Math.ceil(seq.length / cols), cycle = rowsN + SHOW_GAP_ROWS;   // the wall, then black rows
    const size = SHOW_SIZES.find(([px]) => tile * (devicePixelRatio || 1) <= px)[1];
    const src = al => al.art && size !== "s" ? `art/${al.art}/${size}.jpg` : al.cover;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rows = new Map(), loading = new Map();   // row box -> its sharp copies still on the way
    const at = al => { const k = seq.indexOf(al); return k < 0 ? 0 : Math.floor(k / cols); };
    let offset = Math.max(0, at(from) * tile - (innerHeight - tile) / 2), last = 0, frame = 0, timer = 0;
    // a row that drifted off (or a show that ended) drops its unfinished requests: the window only opens a
    // few connections at a time, and a full screen of covers asks for hundreds, so leftovers would hold up
    // the rows on screen (the server still finishes and keeps each copy, so the work isn't lost)
    const cancel = box => { (loading.get(box) || new Set()).forEach(s => { s.src = ""; }); loading.delete(box); };
    const makeRow = r => {
      const k = ((r % cycle) + cycle) % cycle, box = h("div", { class: "al-srow", style: `height:${tile}px` });
      const wait = new Set();
      if (k < rowsN) seq.slice(k * cols, k * cols + cols).forEach(al => {
        // the thumbnail (already decoded for the wall) at once, the sharp copy once it's there: a 480 px
        // copy is made from the full-size cover the first time it's asked for, which takes a moment
        const img = h("img", { src: al.cover, alt: "", decoding: "async", style: `width:${tile}px` });
        img.dataset.al = al.id;
        if (src(al) !== al.cover) { const sharp = new Image(); sharp.decoding = "async"; sharp.src = src(al); wait.add(sharp);
          sharp.decode().then(() => { img.src = sharp.src; }, () => {}).finally(() => wait.delete(sharp)); }
        box.append(img);
      });
      loading.set(box, wait);
      inner.append(box); return box;
    };
    const place = () => {
      const first = Math.floor(offset / tile), lastRow = Math.floor((offset + innerHeight) / tile);
      rows.forEach((box, r) => { if (r < first || r > lastRow) { cancel(box); box.remove(); rows.delete(r); } });
      for (let r = first; r <= lastRow; r++) (rows.get(r) || rows.set(r, makeRow(r)).get(r)).style.transform = `translate3d(0, ${(r * tile - offset).toFixed(2)}px, 0)`;
    };
    const drift = now => {
      if (last) offset += Math.min(now - last, 100) / 1000 * wallSpeed;   // a hidden window doesn't jump on return
      last = now; place(); frame = requestAnimationFrame(drift);
    };
    const flip = () => {   // reduced motion: the next screenful, crossfaded
      el.classList.remove("ready");
      timer = setTimeout(() => { offset += Math.floor(innerHeight / tile) * tile; place(); el.classList.add("ready"); timer = setTimeout(flip, SHOW_STILL_SECS * 1000); }, 1600);
    };
    place();
    requestAnimationFrame(() => { el.classList.add("ready"); if (still) timer = setTimeout(flip, SHOW_STILL_SECS * 1000); else frame = requestAnimationFrame(drift); });
    return { stop: () => { cancelAnimationFrame(frame); clearTimeout(timer); [...loading.keys()].forEach(cancel); } };
  }
  let showTimer = 0, showFrom = null;
  const armShow = () => { clearTimeout(showTimer); if (wallShowMin) showTimer = setTimeout(() => { if (canShow()) { showFrom = null; startShow(); } else armShow(); }, wallShowMin * 60000); };
  const wakeShow = e => {
    if (show) {
      if (e.type === "pointermove") {   // a nudged desk or a jittery mouse doesn't count
        if (show.switching) return;
        if (!showFrom) { showFrom = [e.clientX, e.clientY]; return; }
        if (Math.hypot(e.clientX - showFrom[0], e.clientY - showFrom[1]) < SHOW_WAKE_PX) return;
      } else if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }   // waking up isn't also a click or a key
      show.stop();
    }
    armShow();
  };
  // passive where they can be, so scrolling never waits for this listener
  ["pointermove", "wheel"].forEach(t => document.addEventListener(t, wakeShow, { capture: true, passive: true }));
  ["pointerdown", "keydown"].forEach(t => document.addEventListener(t, wakeShow, { capture: true, passive: false }));
  armShow();
  function setWallShow(m) {
    wallShowMin = +m; try { localStorage.setItem("phx-wall-show", String(m)); } catch (_) {}
    armShow();   // Preferences changed the time
  }
  function wallShowSelect(onPick) {
    return h("select", { class: "select", id: "wallShowPref", "aria-label": "Wall Show", onchange: e => { setWallShow(e.target.value); onPick && onPick(+e.target.value); } },
      [1, 3, 5, 0].map(v => h("option", { value: v, selected: v === wallShowMin }, WALL_SHOW_CHOICES[v])));
  }
  function setWallAcross(n) { wallAcross = +n; try { localStorage.setItem("phx-wall-across", String(n)); } catch (_) {} }
  function setWallSpeed(v) { wallSpeed = +v; try { localStorage.setItem("phx-wall-speed", String(v)); } catch (_) {} }   // a running show picks it up at once
  function wallSpeedSelect(onPick) {
    return h("select", { class: "select", id: "wallSpeedPref", "aria-label": "Wall Show speed", onchange: e => { setWallSpeed(e.target.value); onPick && onPick(+e.target.value); } },
      [12, 24, 48].map(v => h("option", { value: v, selected: v === wallSpeed }, WALL_SPEED_CHOICES[v])));
  }
  function wallAcrossSelect(onPick) {
    return h("select", { class: "select", id: "wallAcrossPref", "aria-label": "Covers across the Wall Show", onchange: e => { setWallAcross(e.target.value); onPick && onPick(+e.target.value); } },
      [0, 12, 9, 7, 5].map(v => h("option", { value: v, selected: v === wallAcross }, WALL_ACROSS_CHOICES[v])));
  }
  // the top of an album side panel (Albums, Explore): a plain Close button above the cover, not an x on it;
  // Escape closes the open panel too (unless a sheet is open: Escape is the sheet's then)
  function sideTop(close) {
    return h("div", { class: "side-top" }, h("span", {}, "Album"),
      h("button", { type: "button", class: "btn small side-close", title: "Close this panel (Esc)", onclick: close }, icon("x"), "Close"));
  }
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".sheet-back")) return;
    const btn = document.querySelector(".ex-album:not([hidden]) .side-close");
    if (btn) { e.preventDefault(); btn.click(); }
  });
  // the album at the side of the Albums page: cover, songs, Play, Open Album; with the map loaded also
  // its sound fingerprint and + to add songs to the playlist being built
  function albumSide(al, box) {
    const songs = albumSongs(al).sort((a, b) => (a.d || 1) - (b.d || 1) || (a.n || 99) - (b.n || 99) || a.t.localeCompare(b.t));
    const mapped = BX.forL === L && BX.S.length ? songs.map(x => BX.byId.get(x.id)).filter(Boolean) : [];
    const inPl = new Set(PL.ids), st = albumState(al), a = artistOf(al.artist);
    box.hidden = false; box.dataset.al = al.id;
    box.replaceChildren(
      sideTop(() => { box.hidden = true; albumSideId = null; document.querySelectorAll("[data-al].cur").forEach(el => el.classList.remove("cur")); }),
      cover(al, "art", true),
      h("div", { class: "ex-atitle" }, h("b", {}, al.name),
        h("span", {}, a ? h("a", { href: "#artist-" + a.id }, al.artist) : al.artist, [al.year, al.genre].filter(Boolean).map(x => ` · ${x}`).join(""))),
      h("p", { class: "note al-have" }, st === "unknown" ? plural(songs.length, "song") : st === "complete" ? `All ${plural(al.total, "song")}` : `You have ${songs.length} of ${al.total} songs`),
      mapped.length ? fingerprintBlock(mapped, "this album") : "",   // not null: replaceChildren would print "null"
      h("div", { class: "row" },
        h("button", { class: "btn primary small", type: "button", onclick: () => playSongs(songs.map(x => x.id)) }, icon("play"), "Play"),
        h("a", { class: "btn small", href: "#album-" + al.id, id: "alOpen" }, "Open Album")),
      h("div", { class: "ex-tracks" }, songs.map(x => h("div", { class: "ex-track", "data-song": x.id, ondblclick: playOnDouble(x) },
        h("button", { type: "button", class: "ex-play", title: "Play", "aria-label": `Play ${x.t}`, onclick: () => playSongs([x.id]) }, icon("play")),
        h("span", { title: x.t }, x.t),
        mapped.length && BX.byId.has(x.id) ? h("button", { type: "button", class: "bl-add", "aria-pressed": String(inPl.has(x.id)),
          title: inPl.has(x.id) ? "In the playlist you're building: click to take it out" : "Add to the playlist you're building",
          "aria-label": `${inPl.has(x.id) ? "Remove" : "Add"} ${x.t}`, onclick: () => { inPl.has(x.id) ? plRemove(x.id) : plAdd([x.id]); albumSide(al, box); } }, icon(inPl.has(x.id) ? "check" : "plus"))
          : h("span", { class: "time dim" }, mins(x.len))))));
    if (!mapped.length && L.songs.length >= 8 && !box.dataset.waiting) {   // the map (fingerprint, +) isn't loaded yet: load it, then redraw
      box.dataset.waiting = "1";
      builderData().then(() => { delete box.dataset.waiting; if (box.isConnected && !box.hidden && +box.dataset.al === al.id && BX.S.length) albumSide(al, box); },
        () => { delete box.dataset.waiting; });
    }
  }

  // "You have 5 of 14 songs · Get the Rest" on an album page, only when some are missing. The count
  // comes from the library when MusicBrainz tagged the album (al.total), else Python looks the album
  // up by name (cached a week): the box stays hidden until then, and for good when you have at least
  // the standard edition's tracks. Unknown albums keep the plain "N songs from this album" box.
  function getRest(al, have, sample) {
    const tickets = sample && !IN_APP;   // the mockup's sample album only
    const box = h("div", { class: "callout", id: "getRest", hidden: true });
    const show = (tracks, rg) => {
      if (tracks && have >= tracks) return;
      box.replaceChildren(
        h("span", {}, h("b", {}, `You have ${tracks ? `${have} of ${tracks} songs` : plural(have, "song")}`),
          tickets ? " of 15 on the standard edition." : tracks ? " on the standard edition." : " from this album."),
        h("button", { class: "btn primary", type: "button", onclick: () => {
          if (IN_APP && rg) { go("mbalbum-" + rg); return; }   // the album's own page: tick what's missing
          getState.q = `${al.name} ${al.artist}`; getState.pick = tickets ? 0 : null; go("get");
        } }, icon("get"), "Get the Rest"));
      box.hidden = false;
    };
    if (!IN_APP) { if (tickets || have > 1) show(null, null); return box; }   // the mockup: sample data
    if (al.total) { show(al.total, al.rg); return box; }
    if (have < 2 && !al.rg) return box;   // one song that isn't a single: not worth a lookup
    const ask = al.lookup || (al.lookup = apiReady.then(() => window.pywebview.api.library_album(al.name, al.artist))
      .catch(() => { al.lookup = null; return {}; }));   // offline: try again next time the page opens
    ask.then(r => show(r.tracks, r.rg || al.rg));
    return box;
  }

  // Play hands library songs to Windows (VLC, Media Player, whatever opens .m4a/.mp3); an album
  // goes as a playlist so the player queues it. Only song ids go to Python, never paths.
  function playSongs(ids) {
    if (!IN_APP) { toast(`Would play ${plural(ids.length, "song")} in your music player`); return; }
    apiReady.then(() => window.pywebview.api.play(ids)).catch(e => toast(`Couldn't play it (${errText(e)})`));
  }
  // Delete songs: files to the Recycle Bin, out of the library and your playlist files (librarydelete.py)
  function deleteSongs(songs, what) {
    if (!songs.length) return;
    const one = songs.length === 1;
    const close = sheet("Delete from library", h("h3", {}, `Delete ${what}?`),
      h("p", { class: "note", style: "margin-top:6px" }, one ? `“${songs[0].t}” by ${songs[0].a}` : plural(songs.length, "song")),
      h("p", { class: "note" }, `${one ? "The file goes" : "The files go"} to the Recycle Bin, so you can put ${one ? "it" : "them"} back from there. ${one ? "It leaves" : "They leave"} your library and your playlist files, and Update Synced Playlists won't download ${one ? "it" : "them"} again.`),
      h("div", { class: "row", style: "margin-top:10px" },
        h("button", { class: "btn primary danger", type: "button", id: "confirmDelete", onclick: e => {
          e.currentTarget.disabled = true;
          if (!IN_APP) { close(); toast(`Would delete ${plural(songs.length, "song")} (mockup)`); return; }
          apiReady.then(() => window.pywebview.api.delete_songs(songs.map(x => x.id))).then(r => {
            close();
            toast(r.failed.length ? `Deleted ${plural(r.deleted, "song")}; ${r.failed.length} couldn't be moved (open in a player?)` : `Deleted ${plural(r.deleted, "song")} (in the Recycle Bin)`);
            reloadLibrary();
          }, err => { close(); toast(`Couldn't delete (${errText(err)})`); });
        } }, "Delete"),
        h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
  }
  const delBtn = s => h("button", { class: "delbtn", type: "button", title: "Delete from your library", "aria-label": `Delete ${s.t}`,
    onclick: e => { e.stopPropagation(); deleteSongs([s], `“${s.t}”`); } }, icon("x"));
  const playBtn = s => h("button", { class: "playbtn", type: "button", title: "Play in your music player", "aria-label": `Play ${s.t}`,
    onclick: e => { e.stopPropagation(); playSongs([s.id]); } }, icon("play"));
  const playOnDouble = s => e => {   // double-click a row: play, unless it was on a link
    if (e.target.closest("a, button, input")) return;
    getSelection()?.removeAllRanges();
    playSongs([s.id]);
  };

  function viewAlbum(id) {
    const al = L.albums[+id];
    if (!al) return h("div", { class: "empty" }, "That album isn't in your library.");
    const songs = albumSongs(al).sort((a, b) => (a.n || 99) - (b.n || 99) || a.t.localeCompare(b.t));
    const total = songs.reduce((t, s) => t + s.len, 0);
    const isSingle = songs.length === 1 && norm(songs[0].t) === norm(al.name);
    const a = artistOf(al.artist);
    const tickets = norm(al.name).includes("tickets to my downfall");
    const frag = h("div", {});
    frag.append(h("div", { class: "album-hero", "data-al": al.id }, cover(al, "art", true),
      h("div", {},
        h("h1", {}, al.name),
        a ? h("a", { class: "by", href: "#artist-" + a.id }, al.artist) : h("span", { class: "by" }, al.artist),
        h("p", { class: "meta" }, [al.genre || "No genre", al.year, isSingle ? "Single" : null].filter(Boolean).join(" · ")),
        h("p", { class: "note" }, `${plural(songs.length, "song")}, ${Math.round(total / 60)} min · `, albumQuality(songs),
          songs.some(s => s.lk && s.lk.length) ? h("button", { class: "chip acc lockchip", type: "button", id: "albumLocks", title: "Fields you set by hand. Click to edit or unlock them.",
            onclick: () => openEditor(songs, { album: al }) }, icon("lock"), `${songs.filter(s => s.lk && s.lk.length).length} set by hand`) : null),
        h("div", { class: "row" },
          h("button", { class: "btn primary", type: "button", id: "playAlbum", title: "Play in your music player",
            onclick: () => playSongs(songs.map(s => s.id)) }, icon("play"), "Play"),
          h("button", { class: "btn", type: "button", id: "editAlbum", title: "Change this album's tags or its songs' titles",
            onclick: () => openEditor(songs, { album: al }) }, icon("pencil"), "Edit"),
          h("button", { class: "btn", type: "button", id: "showInFolder", onclick: () => IN_APP
            ? window.pywebview.api.show_song(songs[0].id).catch(e => toast(`Couldn't show it (${errText(e)})`))
            : toast(`Would open ${L.folder}\\${songs[0].f}`) }, icon("folder"), "Show in Folder"),
          h("button", { class: "btn", type: "button", id: "refileAlbum", title: "Pick this album's genre again with your genre settings", onclick: () => refileSheet(al, songs) }, icon("refresh"), "Re-file Genre"),
          h("button", { class: "btn", type: "button", id: "deleteAlbum", title: "Delete this album's songs from your library", onclick: () => deleteSongs(songs, `“${al.name}” (${plural(songs.length, "song")})`) }, icon("x"), "Delete")),
        isSingle ? null : getRest(al, songs.length, tickets))));
    const order = () => songs.map(s => s.id);
    const mixedQ = new Set(songs.map(s => s.ql)).size > 1;   // then each row shows its own quality
    frag.append(h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, h("th", { class: "selcol" }, selAllBox(order)), h("th", { class: "num" }, "#"), h("th", {}, "Title"), h("th", {}, "File"),
        mixedQ ? h("th", { class: "qual" }, "Quality") : null, h("th", { class: "time" }, "Time"), h("th", { class: "delcol" }))),
      h("tbody", {}, songs.map((s, i) => h("tr", { class: "r", "data-song": s.id, ondblclick: playOnDouble(s) },
        h("td", { class: "selcol" }, selBox(s, order)),
        h("td", { class: "num" }, h("span", { class: "n" }, s.n || i + 1), playBtn(s)), h("td", {}, s.t, lockBadge(s)), h("td", { class: "dim" }, s.f), mixedQ ? h("td", { class: "dim qual" }, qualityCell(s)) : null, h("td", { class: "time" }, mins(s.len)), h("td", { class: "delcol" }, rowBtns(s)))))));
    return frag;
  }

  // ---- album covers' average colours (the Albums page's colour wall), cached by cover file ----
  // A cover's colour is its main colour, not its average: a red-and-blue cover is red or blue, not
  // purple-grey. Pixels vote for one of HUE_BINS hues by saturation; the strongest hue (with its
  // neighbours) wins and the cover gets the mean of the pixels near it. Covers with little colour
  // (under GREY_SHARE of the votes a fully coloured cover gets) count as grey at their mean lightness.
  // The wall sorts by wallColour(): [hue, chroma, lightness] in OKLab/OKLCH, where equal steps look equal.
  // Hue is the main colour's; a cover mainColour calls grey takes its tint instead (the chroma-weighted
  // direction of its pixels: a beige photo is warm, a blue-grey one cool). Chroma and lightness are the
  // whole cover's mean, which is how the tile looks at a glance.
  // older colour caches (col3 was keyed by whole data URIs; covers are addresses since 2026-12-02)
  try { ["phx-cover-hsl", "phx-cover-hsl2", "phx-cover-col3"].forEach(k => localStorage.removeItem(k)); } catch (e) {}
  const COVER_COL = (() => { try { return new Map(JSON.parse(localStorage.getItem("phx-cover-col4") || "[]")); } catch (e) { return new Map(); } })();
  const toLinear = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  function oklab(r, g, b) {   // sRGB 0..1 -> OKLab
    r = toLinear(r); g = toLinear(g); b = toLinear(b);
    const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b),
      s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
    return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s];
  }
  function hslToRgb(hh, s, l) {
    const k = n => (n + hh / 30) % 12, a = s * Math.min(l, 1 - l), f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4)];
  }
  const hueOf = (a, b) => (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
  function wallColour(d) {
    const main = mainColour(d); let L = 0, a = 0, b = 0, ta = 0, tb = 0;
    for (let i = 0; i < d.length; i += 4) {
      const p = oklab(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255), c = Math.hypot(p[1], p[2]);
      L += p[0]; a += p[1]; b += p[2]; ta += p[1] * c; tb += p[2] * c;
    }
    const n = d.length / 4, m = main[1] ? oklab(...hslToRgb(...main)) : null;
    return [Math.round(m ? hueOf(m[1], m[2]) : hueOf(ta, tb)), +Math.hypot(a / n, b / n).toFixed(4), +(L / n).toFixed(3)];
  }
  const COVER_CACHE_MAX = 50000, COVER_PX = 16, HUE_BINS = 24, GREY_SHARE = .15;
  function rgbToHsl(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, s = mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1));
    let hh = 0; if (mx !== mn) hh = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4;
    return [(hh * 60 + 360) % 360, s, l];
  }
  function mainColour(d) {
    const px = [], votes = new Float64Array(HUE_BINS); let lSum = 0;
    for (let i = 0; i < d.length; i += 4) {
      const p = rgbToHsl(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255); lSum += p[2];
      if (p[1] < .2 || p[2] < .1 || p[2] > .93) continue;   // greys, near-black and near-white don't vote
      const w = p[1] * (1 - Math.abs(2 * p[2] - 1)); px.push([...p, w]); votes[Math.floor(p[0] / 360 * HUE_BINS) % HUE_BINS] += w;
    }
    const n = d.length / 4, total = votes.reduce((a, v) => a + v, 0);
    if (total < n * GREY_SHARE) return [0, 0, +(lSum / n).toFixed(3)];
    let peak = 0, best = -1;
    for (let k = 0; k < HUE_BINS; k++) { const v = votes[k] + .5 * (votes[(k + 1) % HUE_BINS] + votes[(k + HUE_BINS - 1) % HUE_BINS]); if (v > best) { best = v; peak = k; } }
    const centre = (peak + .5) * 360 / HUE_BINS; let x = 0, y = 0, s = 0, l = 0, w = 0;
    px.forEach(([hh, ss, ll, ww]) => { const gap = Math.abs(((hh - centre + 540) % 360) - 180); if (gap > 30) return;
      x += Math.cos(hh * Math.PI / 180) * ww; y += Math.sin(hh * Math.PI / 180) * ww; s += ss * ww; l += ll * ww; w += ww; });
    return [Math.round((Math.atan2(y, x) * 180 / Math.PI + 360) % 360), +(s / w).toFixed(3), +(l / w).toFixed(3)];
  }
  function coverColour(al) {
    if (!al.cover) return Promise.resolve(null);
    if (COVER_COL.has(al.cover)) return Promise.resolve(COVER_COL.get(al.cover));
    return new Promise(res => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas"); c.width = c.height = COVER_PX; const x = c.getContext("2d"); x.drawImage(img, 0, 0, COVER_PX, COVER_PX);
        const col = wallColour(x.getImageData(0, 0, COVER_PX, COVER_PX).data); COVER_COL.set(al.cover, col); res(col);
      };
      img.onerror = () => res(null);   // not cached: the thumbnail may be made later
      img.src = al.cover;
    });
  }
  // colours for many albums, a few covers at a time; progress(n, total) as they come
  function coverColours(albums, progress) {
    const out = new Array(albums.length), before = COVER_COL.size; let next = 0, done = 0;
    const worker = () => { if (next >= albums.length) return Promise.resolve(); const k = next++;
      return coverColour(albums[k]).then(c => { out[k] = c; done++; if (done % 50 === 0) progress(done, albums.length); }).then(worker); };
    return Promise.all(Array.from({ length: 16 }, worker)).then(() => {
      if (COVER_COL.size !== before) try { localStorage.setItem("phx-cover-col4", JSON.stringify([...COVER_COL].slice(-COVER_CACHE_MAX))); } catch (e) {}
      return out;
    });
  }

