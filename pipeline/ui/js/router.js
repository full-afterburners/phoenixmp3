// Routing: the page for the address (route, go), Albums and the start page kept built, and refresh() after the library changes.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, ADDONS, L, addonOn, applyAddons, artists, derive, h, icon, loadError, startPage, view } from "./core.js";
  import { viewRecent } from "./albums.js";
  import { clearSelection } from "./editor.js";
  import { setIdle } from "./activity.js";
  import { drawNavPlaylists } from "./playlists.js";
  import { folderState, viewFolder } from "./folders.js";
  import { VIEWS } from "./main.js";
  // pages that belong to an add-on (core.js ADDONS); a playlist file's page (#playlist-…) is core
  const PAGE_ADDON = { get: "downloads", mbartist: "search", mbalbum: "search", playlists: "synced", explore: "sound" };
  function addonOff(name) {   // a page whose add-on is switched off: say so, and where to switch it on
    const parent = ADDONS[name][0], n = parent && !addonOn(parent) ? parent : name;   // switch the parent on first
    return h("div", { class: "empty", id: "addonOff" }, h("p", {}, `${ADDONS[n][1]} is switched off.`),
      h("a", { class: "btn", href: "#prefs" }, icon("gear"), "Preferences > Add-ons"));
  }
  export function route() {
    const off = name => PAGE_ADDON[name] && !addonOn(PAGE_ADDON[name]);
    const raw = (location.hash || "#" + (L && off(startPage) ? "albums" : startPage)).slice(1);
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
    clearSelection();   // a selection belongs to the page it was made on
    if (!L) { view.replaceChildren(h("div", { class: "empty" }, loadError ? `Couldn't load the library (${loadError}).` : "Loading your library…")); return; }
    const left = Object.values(kept).find(k => k.el.parentNode === view);
    if (left) left.scroll = view.scrollTop;
    // Albums, and Artists or Songs when it's the start page, are kept built: coming back puts the same page
    // back, scrolled where it was, instead of drawing it again (Artists ~270 ms, Songs ~250 ms; keeping one
    // costs ~5 MB: dev/structure-plan/PLAN.md). Built afresh when what it was drawn from changes.
    const keep = !arg && fn === VIEWS[name] && KEEPABLE[name] && (name === "albums" || name === startPage) ? name : null;
    for (const k of Object.keys(kept)) if (k !== "albums" && k !== startPage) delete kept[k];   // the start page changed
    const k = keep && kept[keep];
    if (k && k.from === KEEPABLE[keep]()) {
      if (k.el.parentNode !== view) view.replaceChildren(k.el);
      // a selection belongs to the page it was made on: clearSelection() emptied it, so untick the boxes left here
      k.el.querySelectorAll(".selbox, .selall").forEach(c => { c.checked = false; });
      view.scrollTop = k.scroll;
      if (k.el.phxShown) k.el.phxShown();
      return;
    }
    if (fn === VIEWS[name] && off(name)) { view.replaceChildren(addonOff(PAGE_ADDON[name])); view.scrollTop = 0; return; }
    const el = fn(decodeURIComponent(arg));
    view.replaceChildren(el);
    view.scrollTop = 0;
    if (keep) kept[keep] = { el, from: KEEPABLE[keep](), scroll: 0 };
  }
  // the pages that can be kept, each with what it's drawn from: derive() makes a new artists list on every
  // refresh() (library loaded, re-filed, genres or playlists changed), so those two are rebuilt then
  const KEEPABLE = { albums: () => L.albums, artists: () => artists, songs: () => artists };
  const kept = {};   // {page: {el, from, scroll}}
  export const go = hash => { if (location.hash === "#" + hash) route(); else location.hash = hash; };
  // The library changed (loaded, re-filed, playlists edited): rebuild what's derived from it, the sidebar, the page.
  export function refresh() { derive(); applyAddons(); drawNavPlaylists(); setIdle(); route(); }
