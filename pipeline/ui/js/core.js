// Start-up and shared plumbing: app or mockup, data loading, the theme, tiny helpers, the derived library (derive), head(), filter boxes, saved view choices (prefGet/prefSet) and the small dialog.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  // In the desktop app (app.pyw opens this page with ?desktop) the library, genre tree and
  // Last.fm albums come from Python through window.pywebview.api. Anywhere else (the claude.ai
  // mockup) they come from JSON snapshots next to the page. demo.json (sample search results)
  // is used in both until the real search is wired in.
  export const IN_APP = new URLSearchParams(location.search).has("desktop");
  export const apiReady = IN_APP ? new Promise(res => {
    if (window.pywebview && window.pywebview.api && window.pywebview.api.load) res();
    else window.addEventListener("pywebviewready", res, { once: true });
  }) : null;
  export const fetchJSON = url => fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  export const load = name => IN_APP ? apiReady.then(() => window.pywebview.api.load(name)) : fetchJSON(name + ".json");
  export const errText = e => (e && (e.message || e.toString())) || "unknown error";
  // the window height left for the page: without the player bar while it shows (js/player.js sets --pb-h)
  export const roomHeight = () => innerHeight - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pb-h")) || 0);
  export let DEMO = null;
  if (IN_APP) document.querySelector(".mock-tag")?.remove();   // "Mockup" is only for the claude.ai copy
  export let theme = "dark";
  try { theme = localStorage.getItem("phx-theme") || "dark"; } catch (e) {}
  export const applyTheme = t => { if (t === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; };
  applyTheme(theme);
  // The page the window opens on (and the logo goes to). Kept in Python's app-prefs.json like the theme;
  // appsettings.START_PAGES must list the same pages. Albums opens on the colour wall.
  export const START_PAGES = { albums: "Albums", recent: "Recently Added", artists: "Artists", songs: "Songs", explore: "Explore",
    builder: "Playlist Builder", genres: "Genres", playlists: "Synced Playlists", get: "Get Music" };
  export let startPage = "albums";
  try { const p = localStorage.getItem("phx-start"); if (p in START_PAGES) startPage = p; } catch (e) {}
  export const $ = id => document.getElementById(id);
  export const view = $("view");
  export let L = null;   // library data
  export let loadError = "";   // why the library couldn't load, shown on every page instead of "Loading…"
  // Other files change these through setters (an imported variable can't be assigned).
  export const setLibrary = d => { L = d; };
  export const setDemo = d => { DEMO = d; };
  export const setLoadError = e => { loadError = e; };
  export function setTheme(t) { theme = t; applyTheme(t); try { localStorage.setItem("phx-theme", t); } catch (_) {} }
  export function setStartPage(p) {
    startPage = p; try { localStorage.setItem("phx-start", p); } catch (_) {}
    const brand = $("brand"); brand.href = "#" + p; brand.title = `phoenixmp3 · back to ${START_PAGES[p]}`;
  }
  // Add-ons (pipeline/addons.py): parts Preferences > Add-ons can switch off, on unless settings say false.
  // A switched-off one's pages say so (router.js), and anything marked data-addon="<name>" is hidden (base.css).
  export const ADDONS = { downloads: [null, "Downloads"], search: ["downloads", "Search"], synced: ["downloads", "Synced Playlists"], sound: [null, "Sound measuring"] };
  export function addonOn(name) {
    const [parent] = ADDONS[name];
    return (!L || !L.settings || L.settings["addon_" + name] !== false) && (!parent || addonOn(parent));
  }
  export function applyAddons() { Object.keys(ADDONS).forEach(n => document.body.classList.toggle("off-" + n, !addonOn(n))); }

  // ---------- tiny helpers ----------
  export function h(tag, attrs, ...kids) {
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
  // A long list drawn as it's scrolled: the first items at once, then `step` more whenever the last one drawn comes
  // near the screen. The box is emptied first; filling it again later simply forgets the old list.
  export function growList(box, list, make, first, step) {
    let drawn = 0;
    const add = n => {
      const next = list.slice(drawn, drawn + n);
      drawn += next.length;
      box.append(...next.map(make));
      if (drawn < list.length) near.observe(box.lastElementChild);
    };
    const near = new IntersectionObserver(seen => { if (seen.some(e => e.isIntersecting)) { near.disconnect(); add(step); } }, { rootMargin: "600px" });
    box.replaceChildren();
    add(first);
  }
  export const icon = (name, cls = "i") => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("class", cls); const u = document.createElementNS("http://www.w3.org/2000/svg", "use"); u.setAttribute("href", "#i-" + name); s.append(u); return s; };
  export const mins = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  export const norm = s => (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  export const plural = (n, w, ws) => `${n} ${n === 1 ? w : (ws || w + "s")}`;
  export const slug = s => encodeURIComponent(norm(s).replace(/ /g, "-") || "none");
  export const fmtDate = t => new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const HUES = [350, 18, 38, 160, 200, 230, 265, 300];
  export function placeholder(text, cls = "art art-ph") {
    const n = [...(text || "?")].reduce((a, c) => a + c.charCodeAt(0), 0);
    const hue = HUES[n % HUES.length];
    return h("div", { class: cls, style: `background: linear-gradient(135deg, hsl(${hue} 70% 58%), hsl(${(hue + 40) % 360} 75% 45%))`, "aria-hidden": "true" },
      (text || "?").replace(/^the /i, "").slice(0, 1).toUpperCase());
  }
  // An album's cover. Tiles and rows use the small size; big (album pages, side panels) swaps in the
  // full-size cover's medium size (appdata ART_SIZES) once it has loaded. Mockup data (data URIs, no
  // "art") only has the small one.
  export const cover = (al, cls = "art", big = false) => {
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
  export function openMusicFolder() {   // sidebar "Music Folder" and the Music Folders page's Open
    if (!IN_APP) { toast(`Would open the ${L ? L.folder : "music"} folder`); return; }
    apiReady.then(() => window.pywebview.api.open_music_folder()).catch(e => toast(`Couldn't open it (${errText(e)})`));
  }
  export function toast(msg, action) {   // action: {label, run}, a button in the toast (Undo), shown longer
    const t = $("toast");
    t.replaceChildren(msg, action ? h("button", { class: "toast-act", type: "button", id: "toastAct", onclick: () => { t.hidden = true; action.run(); } }, action.label) : "");
    t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, action ? 10000 : 2600);
  }

  // ---------- derived library ----------
  export let artists = [], genreMap = new Map(), libByMbid = new Map();
  export function derive() {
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
  }
  // An artist by name, through an index rebuilt whenever the library (artists) is: the Songs table asks
  // this for 600 rows, and scanning every artist name each time took most of its drawing time.
  let artistIndex = new Map(), artistIndexOf = null;
  export const artistOf = name => {
    if (artistIndexOf !== artists) {
      artistIndex = new Map();
      artists.forEach(a => { const k = norm(a.name); if (!artistIndex.has(k)) artistIndex.set(k, a); });   // first one wins, as find() did
      artistIndexOf = artists;
    }
    return artistIndex.get(norm(name));
  };
  export const albumSongs = al => al.songs.map(i => L.songs[i]);
  // an artist or album name that opens its library page (plain text for an artist the library doesn't list)
  export const libArtistLink = name => { const a = name && artistOf(name); return a ? h("a", { class: "namelink", href: "#artist-" + a.id }, name) : name || ""; };
  export const libAlbumLink = (al, text) => al ? h("a", { class: "namelink", href: "#album-" + al.id }, text || al.name) : text || "";


  export function head(title, sub, ...actions) {
    return h("div", { class: "head" }, h("div", {}, h("h1", {}, title), sub ? h("p", { class: "sub" }, sub) : null), actions.length ? h("div", { class: "row" }, actions) : null);
  }
  // the artist line under an album tile: the tile is a link to the album and links can't nest, so this
  // one opens the artist's page itself (and stops the album link) when the library lists the artist
  export function tileArtist(name) {
    const a = artistOf(name);
    if (!a) return h("span", { class: "t2" }, name);
    const open = e => { e.preventDefault(); e.stopPropagation(); location.hash = "#artist-" + a.id; };
    return h("span", { class: "t2 t2-link", role: "link", tabindex: "0", title: `Open ${name}`, onclick: open,
      onkeydown: e => { if (e.key === "Enter") open(e); } }, name);
  }
  export function albumTile(al) {
    return h("a", { class: "tile", href: "#album-" + al.id }, cover(al), h("span", { class: "t1", title: al.name }, al.name), tileArtist(al.artist));
  }

  // a filter box: every typed word has to appear somewhere in the item's text
  export const matchesAll = (text, q) => { const words = norm(q).split(" ").filter(Boolean); const t = norm(text); return words.every(w => t.includes(w)); };
  export function filterBox(id, label, value, onInput) {
    return h("input", { class: "select", id, type: "search", placeholder: label, "aria-label": label, value, style: "width:200px", autocomplete: "off", oninput: e => onInput(e.target.value) });
  }
  export const prefGet = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } };
  export const prefSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  // ---------- a small dialog ----------
  export function sheet(label, ...content) {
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

