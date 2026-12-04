// Start-up and shared plumbing: app or mockup, data loading, the theme, tiny helpers, the derived library, routing (route, go, head), filter boxes, saved view choices (prefGet/prefSet) and the small dialog.
// One of the page's plain scripts, loaded in a fixed order by index.html; they share one scope.
"use strict";
  // In the desktop app (app.pyw opens this page with ?desktop) the library, genre tree and
  // Last.fm albums come from Python through window.pywebview.api. Anywhere else (the claude.ai
  // mockup) they come from JSON snapshots next to the page. demo.json (sample search results)
  // is used in both until the real search is wired in.
  const IN_APP = new URLSearchParams(location.search).has("desktop");
  const apiReady = IN_APP ? new Promise(res => {
    if (window.pywebview && window.pywebview.api && window.pywebview.api.load) res();
    else window.addEventListener("pywebviewready", res, { once: true });
  }) : null;
  const fetchJSON = url => fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const load = name => IN_APP ? apiReady.then(() => window.pywebview.api.load(name)) : fetchJSON(name + ".json");
  const errText = e => (e && (e.message || e.toString())) || "unknown error";
  let DEMO = null;
  if (IN_APP) document.querySelector(".mock-tag")?.remove();   // "Mockup" is only for the claude.ai copy
  let theme = "dark";
  try { theme = localStorage.getItem("phx-theme") || "dark"; } catch (e) {}
  const applyTheme = t => { if (t === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; };
  applyTheme(theme);
  // The page the window opens on (and the logo goes to). Kept in Python's app-prefs.json like the theme;
  // appsettings.START_PAGES must list the same pages. Albums opens on the colour wall.
  const START_PAGES = { albums: "Albums", recent: "Recently Added", artists: "Artists", songs: "Songs", explore: "Explore",
    builder: "Playlist Builder", genres: "Genres", playlists: "Synced Playlists", get: "Get Music" };
  let startPage = "albums";
  try { const p = localStorage.getItem("phx-start"); if (p in START_PAGES) startPage = p; } catch (e) {}
  const $ = id => document.getElementById(id);
  const view = $("view");
  let L = null;   // library data
  let loadError = "";   // why the library couldn't load, shown on every page instead of "Loading…"

  // ---------- tiny helpers ----------
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "html") e.innerHTML = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat(9)) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }
  const icon = (name, cls = "i") => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("class", cls); const u = document.createElementNS("http://www.w3.org/2000/svg", "use"); u.setAttribute("href", "#i-" + name); s.append(u); return s; };
  const mins = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const norm = s => (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const plural = (n, w, ws) => `${n} ${n === 1 ? w : (ws || w + "s")}`;
  const slug = s => encodeURIComponent(norm(s).replace(/ /g, "-") || "none");
  const fmtDate = t => new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const HUES = [350, 18, 38, 160, 200, 230, 265, 300];
  function placeholder(text, cls = "art art-ph") {
    const n = [...(text || "?")].reduce((a, c) => a + c.charCodeAt(0), 0);
    const hue = HUES[n % HUES.length];
    return h("div", { class: cls, style: `background: linear-gradient(135deg, hsl(${hue} 70% 58%), hsl(${(hue + 40) % 360} 75% 45%))`, "aria-hidden": "true" },
      (text || "?").replace(/^the /i, "").slice(0, 1).toUpperCase());
  }
  // An album's cover. Tiles and rows use the small size; big (album pages, side panels) swaps in the
  // full-size cover's medium size (appdata ART_SIZES) once it has loaded. Mockup data (data URIs, no
  // "art") only has the small one.
  const cover = (al, cls = "art", big = false) => {
    if (!(al && al.cover)) return placeholder(al ? al.name : "?", cls + " art-ph");
    const img = h("img", { class: cls, src: al.cover, alt: "", loading: big ? "eager" : "lazy", decoding: "async" });
    if (big && al.art) {
      const sharp = new Image(), url = `art/${al.art}/m.jpg`;
      sharp.src = url;
      if (sharp.complete && sharp.naturalWidth) img.src = url;   // seen before: straight from the browser's cache
      else {
        img.classList.add("soft", "sharp");
        sharp.onload = () => { img.src = url; img.classList.remove("soft"); };
        sharp.onerror = () => img.classList.remove("soft");
      }
    }
    return img;
  };
  let toastTimer;
  function openMusicFolder() {   // sidebar "Music Folder" and the Music Folders page's Open
    if (!IN_APP) { toast(`Would open the ${L ? L.folder : "music"} folder`); return; }
    apiReady.then(() => window.pywebview.api.open_music_folder()).catch(e => toast(`Couldn't open it (${errText(e)})`));
  }
  function toast(msg, action) {   // action: {label, run}, a button in the toast (Undo), shown longer
    const t = $("toast");
    t.replaceChildren(msg, action ? h("button", { class: "toast-act", type: "button", id: "toastAct", onclick: () => { t.hidden = true; action.run(); } }, action.label) : "");
    t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, action ? 10000 : 2600);
  }

  // ---------- derived library ----------
  let artists = [], genreMap = new Map(), libByMbid = new Map();
  function derive() {
    const byArtist = new Map();
    L.albums.forEach(al => {
      const key = norm(al.artist);
      if (!byArtist.has(key)) byArtist.set(key, { name: al.artist, albums: [], songs: 0 });
      const a = byArtist.get(key); a.albums.push(al); a.songs += al.songs.length;
    });
    artists = [...byArtist.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    artists.forEach((a, i) => { a.id = i; a.albums.sort((x, y) => (y.year || 0) - (x.year || 0)); });
    // Each library artist's MusicBrainz id (the commonest one on their songs), for opening their profile
    libByMbid = new Map();
    artists.forEach(a => {
      const c = new Map();
      a.albums.forEach(al => al.songs.forEach(i => { const id = L.songs[i].aid; if (id) c.set(id, (c.get(id) || 0) + 1); }));
      a.mbid = [...c].sort((x, y) => y[1] - x[1])[0]?.[0] || null;
      if (a.mbid) libByMbid.set(a.mbid, a);
    });
    genreMap = new Map();
    L.songs.forEach((s, i) => { const g = s.g || "No genre"; if (!genreMap.has(g)) genreMap.set(g, []); genreMap.get(g).push(i); });
    $("nArtists").textContent = artists.length; $("nAlbums").textContent = L.albums.length; $("nSongs").textContent = L.songs.length;
    drawNavPlaylists();
    setIdle();
  }
  // An artist by name, through an index rebuilt whenever the library (artists) is: the Songs table asks
  // this for 600 rows, and scanning every artist name each time took most of its drawing time.
  let artistIndex = new Map(), artistIndexOf = null;
  const artistOf = name => {
    if (artistIndexOf !== artists) {
      artistIndex = new Map();
      artists.forEach(a => { const k = norm(a.name); if (!artistIndex.has(k)) artistIndex.set(k, a); });   // first one wins, as find() did
      artistIndexOf = artists;
    }
    return artistIndex.get(norm(name));
  };
  const albumSongs = al => al.songs.map(i => L.songs[i]);

  function route() {
    const raw = (location.hash || "#" + startPage).slice(1);
    const [name, ...rest] = raw.split("-");
    const arg = rest.join("-");
    const fn = folderState && folderState.first_run ? viewFolder : VIEWS[name] || viewRecent;
    document.querySelectorAll(".nav a").forEach(a => {
      const target = a.getAttribute("href").slice(1);
      // a sidebar playlist lights up for its own page only (one without a file links to #playlists, like the Synced Playlists link)
      const match = a.closest("#navPlaylists") ? target === raw : target === name || (name === "album" && target === "albums") || (name === "artist" && target === "artists") || (name === "genre" && target === "genres") || (name === "playlist" && target === "playlists") || (name.startsWith("mb") && target === "get");
      a.toggleAttribute("aria-current", match); if (match) a.setAttribute("aria-current", "page");
    });
    $("app").classList.remove("open");
    SEL.clear(); selLast = null;   // a selection belongs to the page it was made on
    if ($("selbar")) $("selbar").hidden = true;
    if (!L) { view.replaceChildren(h("div", { class: "empty" }, loadError ? `Couldn't load the library (${loadError}).` : "Loading your library…")); return; }
    if (keptPage && keptPage.el.parentNode === view) keptPage.scroll = view.scrollTop;
    // The Albums page (the start page) is kept built: coming back puts the same page back, scrolled where
    // it was, instead of drawing and decoding every cover again. A reloaded library builds it afresh.
    if (fn === viewAlbums && keptPage && keptPage.albums === L.albums) {
      if (keptPage.el.parentNode !== view) view.replaceChildren(keptPage.el);
      view.scrollTop = keptPage.scroll;
      if (keptPage.el.phxShown) keptPage.el.phxShown();
      return;
    }
    const el = fn(decodeURIComponent(arg));
    view.replaceChildren(el);
    view.scrollTop = 0;
    if (fn === viewAlbums) keptPage = { el, albums: L.albums, scroll: 0 };
  }
  let keptPage = null;   // {el, albums, scroll}: the Albums page, kept while L.albums is the same
  const go = hash => { if (location.hash === "#" + hash) route(); else location.hash = hash; };

  function head(title, sub, ...actions) {
    return h("div", { class: "head" }, h("div", {}, h("h1", {}, title), sub ? h("p", { class: "sub" }, sub) : null), actions.length ? h("div", { class: "row" }, actions) : null);
  }
  function albumTile(al) {
    return h("a", { class: "tile", href: "#album-" + al.id }, cover(al), h("span", { class: "t1" }, al.name), h("span", { class: "t2" }, al.artist));
  }

  let albumSort = "recent", albumFilter = "", artistFilter = "";
  // a filter box: every typed word has to appear somewhere in the item's text
  const matchesAll = (text, q) => { const words = norm(q).split(" ").filter(Boolean); const t = norm(text); return words.every(w => t.includes(w)); };
  function filterBox(id, label, value, onInput) {
    return h("input", { class: "select", id, type: "search", placeholder: label, "aria-label": label, value, style: "width:200px", autocomplete: "off", oninput: e => onInput(e.target.value) });
  }
  const prefGet = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } };
  const prefSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  // ---------- a small dialog ----------
  function sheet(label, ...content) {
    const back = h("div", { class: "sheet-back", onclick: e => { if (e.target === back) close(); } });
    const onKey = e => { if (e.key === "Escape" && [...document.querySelectorAll(".sheet-back")].at(-1) === back) close(); };   // the top one only
    function close() { back.remove(); document.removeEventListener("keydown", onKey); }
    back.closeSheet = close;   // closeSheets() ends a stack of sheets (a choice made in a sheet opened from another)
    back.append(h("div", { class: "sheet wide", role: "dialog", "aria-modal": "true", "aria-label": label }, h("div", {}, ...content)));
    document.body.append(back);
    document.addEventListener("keydown", onKey);
    setTimeout(() => (back.querySelector("input") || back.querySelector(".btn.primary"))?.focus(), 0);
    return close;
  }

