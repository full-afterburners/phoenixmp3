// Synced Playlists, one playlist file, my playlists.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, L, apiReady, artistOf, errText, h, head, icon, mins, norm, placeholder, plural, sheet, toast } from "./core.js";
  import { go, refresh, route } from "./router.js";
  import { playBtn, playOnDouble } from "./albums.js";
  import { playSongs } from "./play.js";
  import { reloadLibrary } from "./genres.js";
  import { ctxMenu } from "./playlist-menu.js";
  import { later, sep } from "./get-music.js";
  import { startDownload } from "./downloads.js";
  import { startRun } from "./activity.js";
  // ---------- my playlists in the app (playlists.txt via myplaylists.py) ----------
  export const plChecks = new Map();   // url -> "checking", a check_playlist() answer, or {error}
  let plChecking = false;
  function viewPlaylistsApp() {
    const frag = h("div", {});
    frag.append(head("Synced Playlists", "YouTube, Spotify and Apple Music playlists phoenixmp3 keeps in sync",
      h("button", { class: "btn", type: "button", id: "addPlaylist", onclick: addPlaylistSheet }, icon("plus"), "Add Playlist"),
      L.playlists.length ? h("button", { class: "btn", type: "button", onclick: () => { if (!plChecking) { plChecks.clear(); route(); } } }, icon("refresh"), "Check Again") : null,
      L.playlists.length ? h("button", { class: "btn primary", type: "button", id: "updateAll",
        onclick: () => startDownload({ kind: "playlists", urls: L.playlists.map(p => p.url) }) }, icon("get"), "Update All") : null));
    if (!L.playlists.length) {
      frag.append(h("div", { class: "empty" }, "No playlists yet. Add a YouTube, Spotify or Apple Music playlist and Update gets its new songs whenever you like."));
      frag.append(h("h2", { class: "section-title" }, "Playlist Files"), playlistFilesSection());
      return frag;
    }
    // each one is kept as a playlist (Update writes its file, it's in the sidebar) or only for downloading its songs
    const kept = L.playlists.filter(p => p.keep !== false), only = L.playlists.filter(p => p.keep === false);
    frag.append(h("div", { id: "plist" },
      kept.length ? [h("h2", { class: "section-title" }, "Kept as Playlists"),
        h("p", { class: "note", style: "margin:-6px 0 12px" }, "Update downloads their new songs and keeps each one as a playlist in the app."),
        h("div", { class: "plist" }, kept.map(plCard))] : null,
      only.length ? [h("h2", { class: "section-title" }, "Just for Downloading"),
        h("p", { class: "note", style: "margin:-6px 0 12px" }, "Update downloads their new songs into your library. They aren't playlists in the app."),
        h("div", { class: "plist" }, only.map(plCard))] : null));
    frag.append(h("p", { class: "note", style: "margin-top:16px" }, "Songs YouTube no longer plays are swapped for another upload of the same song when one exists (same artist, same version, within 10 seconds)."));
    frag.append(h("h2", { class: "section-title" }, "Playlist Files"), h("p", { class: "note", style: "margin:-6px 0 12px" }, "Every playlist in your music folder's Playlists, yours and the synced ones. Click one to see its songs."), playlistFilesSection());
    if (!plChecking && L.playlists.some(p => !plChecks.has(p.url))) checkPlaylists();
    return frag;
  }
  function plCard(p) {
    const c = plChecks.get(p.url), ready = c && c !== "checking" && !c.error;
    const status = !c || c === "checking" ? h("span", { class: "chip mute" }, "Checking…")
      : c.error ? h("span", { class: "chip bad", title: c.error }, "Couldn't read it")
      : c.new.length ? h("span", { class: "chip acc" }, `${c.new.length} new`) : h("span", { class: "chip ok" }, icon("check"), "Up to date");
    const desc = ready ? sep(c.service ? `${c.service} · ${plural(c.total, "song")}${c.cut ? " (the first " + c.total + " only)" : ""}` : plural(c.total, "song"),
      c.unavailable ? `${c.unavailable} unavailable` : "", c.swapped ? `${c.swapped} from another copy` : "",
      c.missed ? `${c.missed} not found on YouTube` : "")
      : c && c.error ? c.error : "Looking for new songs…";
    const thumbs = ready ? c.thumbs : [];
    const mos = thumbs.length >= 4 ? h("div", { class: "pmos" }, thumbs.slice(0, 4).map(t => h("img", { src: t, alt: "", loading: "lazy" })))
      : thumbs.length ? h("div", { class: "pmos one" }, h("img", { src: thumbs[0], alt: "" })) : h("div", { class: "pmos" }, placeholder(p.name, "art-ph"));
    const file = fileFor(p.name, ready ? c.title : "");
    // Delete sits in a menu ("⋯", or right-click the card): the cards are narrow. What it's for is the card's switch.
    const more = e => ctxMenu(e, p.name, [
      ["Delete…", () => deletePlaylistSheet({ url: p.url }, p.name), "Just the playlist, or the playlist and its songs"]]);
    return h("div", { class: "pcard", "data-url": p.url, oncontextmenu: more }, mos,
      h("div", {}, file ? h("a", { class: "pcard-name", href: plFileHref(file.name), title: "See its songs" }, h("b", {}, p.name)) : h("b", {}, p.name), h("p", { class: "note", title: ready ? c.title : "" }, desc),
        h("div", { class: "row" }, status),
        keepSwitch(p),
        h("div", { class: "row pc-acts" },
          h("button", { class: "btn ghost small", type: "button", onclick: () => startDownload({ kind: "playlists", urls: [p.url] }) }, "Update"),
          h("button", { class: "btn ghost small pc-more", type: "button", title: "Delete…", "aria-label": `More for ${p.name}`, "aria-haspopup": "menu", onclick: more }, "⋯"))));
  }
  // on = Update keeps it as a playlist in the app (its file, the sidebar); off = Update only downloads its songs.
  // Off sends its file to the Recycle Bin but no song goes, so it has no confirm sheet: on again rebuilds the file.
  function keepSwitch(p) {
    const on = p.keep !== false;
    const box = h("input", { type: "checkbox", role: "switch", class: "pc-keep", checked: on, "aria-label": `Keep ${p.name} as a playlist in the app`,
      onchange: e => { e.target.disabled = true; (e.target.checked ? keepAsPlaylist(p) : downloadOnly(p)); } });
    return h("label", { class: "pc-switch", title: on ? "Update downloads its songs and keeps it as a playlist in the app. Switch off to only download its songs."
      : "Update only downloads its songs. Switch on to make it a playlist in the app again." },
      h("span", { class: "switch" }, box, h("span", {})), h("span", {}, "Playlist in the app"));
  }
  function downloadOnly(p) {
    apiReady.then(() => window.pywebview.api.set_playlist_keep(p.url, false)).then(list => {
      plFiles = null; playlistsChanged(list); toast(`${p.name} is just for downloading now: its songs stay in your library`);
    }, e => { toast(`Couldn't change it (${errText(e)})`); route(); });
  }
  function keepAsPlaylist(p) {   // its file comes with the next Update, so one starts now
    apiReady.then(() => window.pywebview.api.set_playlist_keep(p.url, true)).then(list => {
      playlistsChanged(list); toast(`${p.name} is kept as a playlist: updating it to make its playlist`);
      startDownload({ kind: "playlists", urls: [p.url] });
    }, e => { toast(`Couldn't change it (${errText(e)})`); route(); });
  }
  function checkPlaylists() {   // one at a time (each asks YouTube), each card redrawn as its answer comes
    plChecking = true;
    const next = () => {
      const p = L.playlists.find(x => !plChecks.has(x.url));
      if (!p) { plChecking = false; return; }
      plChecks.set(p.url, "checking"); redrawCard(p);
      window.pywebview.api.check_playlist(p.url).then(c => {
        plChecks.set(p.url, c);
        // no "# Name" of its own: show YouTube's title (Python remembers it for next time)
        if (!p.named && c.title && p.name !== c.title) { p.name = c.title; drawNavPlaylists(); }
      }, e => plChecks.set(p.url, { error: errText(e) }))
        .then(() => { redrawCard(p); next(); });
    };
    apiReady.then(next);
  }
  export function drawNavPlaylists() {
    // your own playlist files first (saved from the Builder, Add to playlist, other players' .m3u8 in Playlists),
    // then the synced ones kept as playlists; a letter tile in the playlist's own colour (as on its card),
    // so the closed rail tells them apart
    const own = (plFiles || []).filter(f => !f.synced).map(f =>
      h("a", { href: plFileHref(f.name), title: f.name }, placeholder(f.name, "nav-pl"), f.name));
    // a synced playlist opens its file when Update has written one (its YouTube title or your label)
    const synced = L.playlists.filter(p => p.keep !== false).map(p => { const f = fileFor(p.name, plChecks.get(p.url)?.title);
      return h("a", { href: f ? plFileHref(f.name) : "#playlists", "data-addon": "synced", title: p.name }, placeholder(p.name, "nav-pl"), p.name); });
    $("navPlaylists").replaceChildren(...own, ...synced);
    if (plFiles === null && IN_APP) { plFiles = []; loadPlFiles(); }
  }
  // a playlist file was saved, added to or deleted: read the list again for the sidebar and the links
  export function plFilesChanged() { plFiles = null; drawNavPlaylists(); }
  function redrawCard(p) {
    const old = [...document.querySelectorAll("#plist .pcard")].find(x => x.dataset.url === p.url);   // in either group
    if (old) old.replaceWith(plCard(p));
  }
  function playlistsChanged(list) { L.playlists = list; refresh(); }
  function addPlaylistSheet() {
    const url = h("input", { type: "url", id: "plUrl", placeholder: "https://music.youtube.com/playlist?list=… or open.spotify.com/playlist/…", autocomplete: "off" });
    const name = h("input", { type: "text", id: "plName", placeholder: "Gym", maxlength: 39, autocomplete: "off" });
    const err = h("p", { class: "err", role: "alert" });
    const mode = (value, title, note, on) => h("label", { class: "pl-mode" }, h("input", { type: "radio", name: "plMode", value, checked: on }),
      h("span", {}, h("b", {}, title), h("small", {}, note)));
    const modes = h("fieldset", { class: "pl-modes" }, h("legend", {}, "What's it for?"),
      mode("keep", "Keep it as a playlist", "Its songs download and it's a playlist in the app, in the sidebar and as a file other players can use", true),
      mode("songs", "Just download its songs", "Its new songs come into your library; no playlist in the app", false));
    const save = h("button", { class: "btn primary", type: "button", id: "plSave", onclick: () => {
      save.disabled = true; err.textContent = "";
      const keep = modes.querySelector("input:checked").value === "keep";
      apiReady.then(() => window.pywebview.api.add_playlist(url.value.trim(), name.value.trim(), keep))
        .then(list => { close(); playlistsChanged(list); toast(`Added ${name.value.trim() || "the playlist"}`); },
          e => { err.textContent = `Couldn't add it: ${errText(e)}`; save.disabled = false; });
    } }, "Add");
    const close = sheet("Add a playlist", h("h3", {}, "Add a Playlist"),
      h("p", { class: "note" }, "Update downloads the songs in it you don't have yet. It stays saved in playlists.txt; you can change what it's for later."),
      h("p", { class: "note" }, "Spotify and Apple Music songs are looked for on YouTube Music. The playlist has to be public (on Apple Music, shared), and only its first 100 songs can be read."),
      h("label", { class: "field" }, "YouTube, Spotify or Apple Music playlist link", url),
      h("label", { class: "field" }, "Name (optional)", name), modes, err,
      h("div", { class: "row" }, save, h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    [url, name].forEach(i => i.addEventListener("keydown", e => { if (e.key === "Enter") save.click(); }));
  }
  // Delete a playlist (a synced card: {url}; a playlist file, synced or yours: {file}): just the playlist, or the
  // playlist and its songs, except songs also in another playlist (playlists/playlistdelete.py)
  function deletePlaylistSheet(target, name) {
    if (!IN_APP) { toast(`Would offer to delete ${name}, with or without its songs (mockup)`); return; }
    const body = h("div", {}, h("p", { class: "note" }, "Reading the playlist…"));
    const close = sheet("Delete a playlist", h("h3", {}, `Delete ${name}?`), body,
      h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    const run = (withSongs, btn) => {
      body.querySelectorAll("button").forEach(b => { b.disabled = true; }); btn.textContent = "Deleting…";
      apiReady.then(() => window.pywebview.api.delete_playlist(target, withSongs)).then(r => {
        close(); plFiles = null; if (target.url) plChecks.delete(target.url);
        toast(!withSongs ? `Deleted ${r.name}. Its songs are still in your library`
          : `Deleted ${r.name} and ${plural(r.deleted, "song")}${r.kept ? ` (${r.kept} kept: in another playlist)` : ""}${r.failed.length ? `; ${r.failed.length} couldn't be moved (open in a player?)` : ""}. They're in the Recycle Bin`);
        if (location.hash.startsWith("#playlist-")) go("playlists");
        reloadLibrary();
      }, e => { close(); toast(`Couldn't delete it (${errText(e)})`); });
    };
    apiReady.then(() => window.pywebview.api.playlist_delete_plan(target)).then(p => {
      if (!body.isConnected) return;
      const what = p.synced ? (p.file ? "It stops syncing and its playlist file goes to the Recycle Bin." : "It stops syncing.") : "Its playlist file goes to the Recycle Bin.";
      const just = h("button", { class: "btn", type: "button", id: "delPlaylistOnly", onclick: e => run(false, e.currentTarget) }, "Just the Playlist");
      const all = p.deletes ? h("button", { class: "btn primary danger", type: "button", id: "delPlaylistSongs", onclick: e => run(true, e.currentTarget) },
        `The Playlist and ${plural(p.deletes, "Song")}`) : null;
      body.replaceChildren(
        h("div", { class: "pl-choice" }, just, h("p", { class: "note" }, `${what} Its ${plural(p.songs, "song")} stay in your library.`)),
        h("div", { class: "pl-choice" }, all || h("b", {}, "Its songs stay"),
          h("p", { class: "note" }, p.deletes
            ? `${what} ${plural(p.deletes, "song")} go to the Recycle Bin and leave your library.${p.kept ? ` ${p.kept} ${p.kept === 1 ? "stays" : "stay"}: also in another playlist.` : ""}`
            : p.songs ? `Every one of its songs is also in another playlist, so none would be deleted.` : "None of its songs are in your library.")));
    }, e => body.replaceChildren(h("p", { class: "err" }, `Couldn't read it: ${errText(e)}`)));
  }


  // ---------- one playlist file, song by song (any .m3u8 in Playlists, synced ones too) ----------
  let plFiles = null;   // [{name, songs, synced}] from Python, for links to the files
  export let pendingOpen = null;   // a playlist file the builder opens once it's ready
  export const takePendingOpen = () => { const n = pendingOpen; pendingOpen = null; return n; };
  const plFileHref = name => "#playlist-" + encodeURIComponent(name);
  function loadPlFiles() {
    if (!IN_APP) { plFiles = []; return Promise.resolve(plFiles); }
    return apiReady.then(() => window.pywebview.api.playlist_files()).then(list => { plFiles = list; drawNavPlaylists(); return list; }, () => (plFiles = plFiles || []));
  }
  const fileFor = (...names) => (plFiles || []).find(f => names.some(n => n && norm(f.name) === norm(n)));
  function editInBuilder(name) {
    if (!IN_APP) { toast(`Would open “${name}” in the Playlist Builder`); go("builder"); return; }   // the mockup has no playlist files
    pendingOpen = name; go("builder");
  }
  export function viewPlaylistFile(name) {
    const sample = !IN_APP;   // the mockup: some library songs stand in
    const ask = sample ? Promise.resolve({ name, ids: L.songs.slice(0, 25).map(s => s.id), missing: 0, synced: false })
      : apiReady.then(() => window.pywebview.api.open_playlist_file(name));
    return later(ask, playlistFilePage, "Reading the playlist…");
  }
  function playlistFilePage(r) {
    const at = new Map(L.songs.map((s, i) => [s.id, i])), songs = r.ids.map(id => L.songs[at.get(id)]).filter(Boolean);
    const total = songs.reduce((t, s) => t + (s.len || 0), 0);
    const sub = [plural(songs.length, "song"), songs.length ? `${total >= 3600 ? `${Math.floor(total / 3600)} h ` : ""}${Math.round(total % 3600 / 60)} min` : "",
      r.missing ? `${r.missing} not in your library` : "", r.synced ? "kept in sync by Update" : ""].filter(Boolean).join(" · ");
    return h("div", { class: "plfile" },
      head(r.name, sub,
        h("button", { class: "btn primary", type: "button", id: "plPlay", disabled: !songs.length, onclick: () => playSongs(songs.map(s => s.id)) }, icon("play"), "Play"),
        h("button", { class: "btn", type: "button", id: "plEdit", title: r.synced ? "Update rewrites this file, so the builder works on your own copy" : "Open it in the Playlist Builder to change it",
          onclick: () => editInBuilder(r.name) }, icon("list"), r.synced ? "Open a Copy in the Builder" : "Edit in Playlist Builder"),
        h("button", { class: "btn ghost", type: "button", id: "plDelete", onclick: () => deletePlaylistSheet({ file: r.name }, r.name) }, "Delete…"),
        h("a", { class: "btn ghost", href: "#playlists", "data-addon": "synced" }, "All Playlists")),
      songs.length ? h("table", { class: "tbl", id: "plSongs" },
        h("thead", {}, h("tr", {}, h("th", { class: "num" }, "#"), h("th", {}, "Title"), h("th", {}, "Artist"), h("th", {}, "Album"), h("th", { class: "time" }, "Time"))),
        h("tbody", {}, songs.map((s, i) => { const a = artistOf(s.a);
          return h("tr", { class: "r", "data-song": s.id, ondblclick: playOnDouble(s, songs) },
            h("td", { class: "num" }, h("span", { class: "n" }, i + 1), playBtn(s, songs)), h("td", {}, s.t),
            h("td", {}, a ? h("a", { class: "dim", href: "#artist-" + a.id }, s.a) : s.a),
            h("td", {}, L.albums[s.alb] ? h("a", { class: "dim", href: "#album-" + s.alb }, s.al) : s.al), h("td", { class: "time" }, mins(s.len))); })))
        : h("div", { class: "empty" }, r.missing ? "None of this playlist's songs are in your library any more." : "This playlist is empty."));
  }
  function playlistFilesSection() {   // Synced Playlists page: every playlist file, yours and synced
    const box = h("div", { class: "plist", id: "plFiles" }, h("p", { class: "note" }, "Reading your playlist files…"));
    loadPlFiles().then(list => {
      if (!box.isConnected) return;
      if (!list.length) { box.replaceChildren(h("p", { class: "note" }, "No playlist files yet. Save one from the Playlist Builder, or keep a synced playlist as a playlist and Update writes its file.")); return; }
      box.replaceChildren(...list.map(f => h("a", { class: "pcard plf", href: plFileHref(f.name) }, h("div", { class: "pmos" }, placeholder(f.name, "art-ph")),
        h("div", {}, h("b", {}, f.name), h("p", { class: "note" }, sep(plural(f.songs, "song"), f.synced ? "synced" : "yours"))))));
    });
    return box;
  }

  // ---------- my playlists ----------
  export function viewPlaylists() {
    if (IN_APP) return viewPlaylistsApp();
    const frag = h("div", {});
    frag.append(head("Synced Playlists", "YouTube, Spotify and Apple Music playlists phoenixmp3 keeps in sync",
      h("button", { class: "btn", type: "button", onclick: () => toast("Paste a YouTube, Spotify or Apple Music playlist link to keep it in sync") }, icon("plus"), "Add Playlist"),
      h("button", { class: "btn primary", type: "button", onclick: () => startRun([{ t: "Holocene", a: "Bon Iver", al: "Bon Iver, Bon Iver" }, { t: "Numb", a: "Linkin Park", al: "Meteora" }], "Update Synced Playlists") }, icon("refresh"), "Update All")));
    const covers = L.albums.filter(a => a.cover);
    frag.append(h("div", { class: "plist" }, L.playlists.map((p, i) => h("div", { class: "pcard" },
      h("div", { class: "pmos" }, [0, 1, 2, 3].map(k => h("img", { src: covers[(i * 7 + k * 13) % covers.length].cover, alt: "" }))),
      h("div", {}, h("b", {}, p.name), h("p", { class: "note" }, i % 3 === 1 ? "2 new songs to get" : "Up to date"),
        h("div", { class: "row" },
          i % 3 === 1 ? h("span", { class: "chip acc" }, "2 new") : h("span", { class: "chip ok" }, icon("check"), "Synced"),
          h("button", { class: "btn ghost", type: "button", onclick: () => startRun([{ t: "Holocene", a: "Bon Iver", al: "Bon Iver, Bon Iver" }], "Update " + p.name) }, "Update")))))));
    frag.append(h("p", { class: "note", style: "margin-top:16px" }, "Songs YouTube no longer plays are swapped for another upload of the same song when one exists (same artist, same version, within 10 seconds)."));
    return frag;
  }

