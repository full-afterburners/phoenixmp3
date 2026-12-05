// Right-click menus: one small menu for the whole page (ctxMenu), and what every song, album and artist offers
// (libraryMenu): Start a playlist from it, and Add to playlist, a short drop list of the playlist being built and
// your own playlist files (synced ones aren't listed: Update rewrites them). Keyboard: the menu key or Shift+F10
// opens it on the focused row, arrows move, Enter picks, Escape closes.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { IN_APP, L, apiReady, artists, errText, h, plural, toast } from "./core.js";
  import { go } from "./router.js";
  import { SEL } from "./editor.js";
  import { NP_PER_ARTIST, npStartFrom } from "./new-playlist.js";
  import { PL, newPlaylistFrom, plAdd } from "./builder.js";
  export const CTX = { el: null, from: null };
  const CTX_EDGE = 8;   // px kept between the menu and the window's edge
  function ctxClose() { if (!CTX.el || CTX.el.hidden) return; CTX.el.hidden = true; CTX.from?.focus?.({ preventScroll: true }); CTX.from = null; }
  function ctxPlace(x, y) {
    const m = CTX.el;
    m.style.left = Math.max(CTX_EDGE, Math.min(x, innerWidth - m.offsetWidth - CTX_EDGE)) + "px";
    m.style.top = Math.max(CTX_EDGE, Math.min(y, innerHeight - m.offsetHeight - CTX_EDGE)) + "px";
  }
  // items: [label, run] pairs (nulls skipped); run may return a list of items to show instead (a drop list)
  export function ctxMenu(e, title, items) {
    e.preventDefault(); e.stopPropagation();
    if (!CTX.el) {
      CTX.el = h("div", { class: "ctx-menu", role: "menu", hidden: true });
      document.body.append(CTX.el);
      addEventListener("pointerdown", ev => { if (!ev.target.closest?.(".ctx-menu")) ctxClose(); }, true);
      addEventListener("blur", ctxClose); addEventListener("resize", ctxClose); addEventListener("hashchange", ctxClose);
      CTX.el.addEventListener("keydown", ctxKeys);
    }
    let x = e.clientX, y = e.clientY;
    if (!x && !y && e.target?.getBoundingClientRect) { const r = e.target.getBoundingClientRect(); x = r.left + 24; y = r.top + r.height / 2; }   // the menu key
    CTX.from = document.activeElement;
    ctxFill(title, items);
    CTX.el.hidden = false; ctxPlace(x, y);
    CTX.el.querySelector("button")?.focus();
  }
  export function ctxFill(title, items) {
    CTX.el.replaceChildren(h("div", { class: "mh" }, title), ...items.filter(Boolean).map(([label, run, hint]) => h("button", { type: "button", role: "menuitem", title: hint || null,
      onclick: async () => {
        const next = run();
        if (next && typeof next.then === "function") { CTX.el.querySelectorAll("button").forEach(b => { b.disabled = true; }); }
        const more = await next;
        if (Array.isArray(more)) { const r = CTX.el.getBoundingClientRect(); ctxFill(more.title || title, more); ctxPlace(r.left, r.top); CTX.el.querySelector("button")?.focus(); }
        else ctxClose();
      } }, label)));
  }
  function ctxKeys(e) {
    const btns = [...CTX.el.querySelectorAll("button:not([disabled])")], at = btns.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); ctxClose(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); btns[(at + (e.key === "ArrowDown" ? 1 : btns.length - 1)) % btns.length]?.focus(); }
    else if (e.key === "Home" || e.key === "End") { e.preventDefault(); btns[e.key === "Home" ? 0 : btns.length - 1]?.focus(); }
    else if (e.key === "Tab") ctxClose();
  }

  // which playlist files each song is in ({id: [names]}; Api.playlist_membership), read when first needed, again after a change
  let IN_PL = null;
  export function inPlaylists() {
    if (!IN_PL) IN_PL = IN_APP ? apiReady.then(() => window.pywebview.api.playlist_membership()).catch(e => { IN_PL = null; throw e; }) : Promise.resolve({});
    return IN_PL;
  }
  export function inPlaylistsChanged() { IN_PL = null; }

  // ---- Add to playlist: the playlist being built, then your own playlist files (newest first), then a new one ----
  export function playlistMenuItems(ids, opts = {}) {
    return [[`Add to playlist…`, () => addToPlaylistChoices(ids, opts), "Add to the playlist you're building or one of your own playlist files"]];
  }
  async function addToPlaylistChoices(ids, opts) {
    const n = plural(ids.length, "song"), out = [];
    if (opts.builder !== false && (PL.ids.length || PL.from)) out.push([`“${PL.name}” (in the Builder)`, () => { plAdd(ids); }]);
    let files = [];
    if (IN_APP) {
      try { files = (await apiReady.then(() => window.pywebview.api.playlist_files())).filter(p => !p.synced && p.name !== PL.from).sort((a, b) => b.modified - a.modified); }
      catch (e) { toast(`Couldn't list your playlists (${errText(e)})`); }
    }
    files.slice(0, 12).forEach(p => out.push([p.name, () => addToPlaylistFile(p.name, ids)]));
    out.push(["New playlist from these", () => newPlaylistFrom(ids), "Opens the Playlist Builder with them"]);
    out.title = `Add ${n} to`;
    return out;
  }
  function addToPlaylistFile(name, ids) {
    return apiReady.then(() => window.pywebview.api.add_to_playlist(name, ids)).then(r => {
      inPlaylistsChanged();
      toast(r.added ? `Added ${plural(r.added, "song")} to “${r.name}”${r.already ? ` (${r.already} already there)` : ""}` : `Already in “${r.name}”`,
        { label: "Open", run: () => go(`playlist-${encodeURIComponent(r.name)}`) });
    }, e => toast(`Couldn't add them (${errText(e)})`));
  }

  // ---- the menu every library page shows for songs, albums and artists (ids: library song ids) ----
  // Start a playlist: an album starts from up to START_ALBUM songs, an artist from a couple (the 8 bring the rest)
  const START_ALBUM = 12;
  function libraryMenu(e, title, ids, label, startWith = ids) {
    if (!ids.length) return;
    ctxMenu(e, title, [
      [label ? `Start a playlist from ${label}` : "Start a playlist from this", () => npStartFrom(startWith, label || title)],
      ...playlistMenuItems(ids)]);
  }
  const songIds = idx => idx.map(i => L.songs[i].id);
  function albumMenu(e, al) { const ids = songIds(al.songs); libraryMenu(e, `${al.name} · ${al.artist}`, ids, `the album “${al.name}”`, ids.slice(0, START_ALBUM)); }
  function artistMenu(e, a) {
    const all = a.albums.flatMap(al => songIds(al.songs));
    ctxMenu(e, a.name, [[`Start a playlist from ${a.name}`, () => npStartFrom(all.slice(0, NP_PER_ARTIST), a.name)], ...playlistMenuItems(all)]);
  }
  // one listener for the whole page: the innermost song row ([data-song]), album ([data-al], an album link) or artist
  // ([data-artist], an artist link) under the pointer gets its menu; text boxes and everything else keep the usual one.
  // A song row that's part of a selection stands for the whole selection.
  const CTX_TARGETS = '[data-song], [data-al], a[href^="#album-"], [data-artist], a[href^="#artist-"]';
  document.addEventListener("contextmenu", e => {
    if (!L || e.target.closest?.("input, textarea, select, [contenteditable], .ctx-menu")) return;
    const el = e.target.closest?.(CTX_TARGETS); if (!el) return;
    if (el.dataset.song) { const id = +el.dataset.song; songsMenu(e, SEL.has(id) && SEL.size > 1 ? [...SEL] : [id]); return; }
    const al = el.dataset.al ?? (el.getAttribute("href") || "").match(/^#album-(\d+)$/)?.[1];
    if (al != null && L.albums[+al]) { albumMenu(e, L.albums[+al]); return; }
    const ar = el.dataset.artist ?? (el.getAttribute("href") || "").match(/^#artist-(\d+)$/)?.[1];
    if (ar != null && artists[+ar]) artistMenu(e, artists[+ar]);
  });
  export function songsMenu(e, ids) {   // song rows: the selection when the row is in it, else that one song
    const s = ids.length === 1 ? L.songs.find(x => x.id === ids[0]) : null;
    libraryMenu(e, s ? `${s.t} · ${s.a}` : plural(ids.length, "song"), ids, s ? "" : `these ${plural(ids.length, "song")}`);
  }
