// Routing: the page for the address (route, go), the start page kept built, and refresh() after the library changes.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, L, derive, h, loadError, startPage, view } from "./core.js";
  import { viewAlbums, viewRecent } from "./albums.js";
  import { clearSelection } from "./editor.js";
  import { setIdle } from "./activity.js";
  import { drawNavPlaylists } from "./playlists.js";
  import { folderState, viewFolder } from "./folders.js";
  import { VIEWS } from "./main.js";
  export function route() {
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
    clearSelection();   // a selection belongs to the page it was made on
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
  export const go = hash => { if (location.hash === "#" + hash) route(); else location.hash = hash; };
  // The library changed (loaded, re-filed, playlists edited): rebuild what's derived from it, the sidebar, the page.
  export function refresh() { derive(); drawNavPlaylists(); setIdle(); route(); }
