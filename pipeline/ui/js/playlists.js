// Synced Playlists, one playlist file, my playlists.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, L, apiReady, artistOf, errText, h, head, icon, mins, norm, placeholder, plural, sheet, toast } from "./core.js";
  import { go, refresh, route } from "./router.js";
  import { playBtn, playOnDouble, playSongs } from "./albums.js";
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
    frag.append(h("div", { class: "plist", id: "plist" }, L.playlists.map(plCard)));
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
    return h("div", { class: "pcard", "data-url": p.url }, mos,
      h("div", {}, file ? h("a", { class: "pcard-name", href: plFileHref(file.name), title: "See its songs" }, h("b", {}, p.name)) : h("b", {}, p.name), h("p", { class: "note", title: ready ? c.title : "" }, desc),
        h("div", { class: "row" }, status,
          h("button", { class: "btn ghost small", type: "button", onclick: () => startDownload({ kind: "playlists", urls: [p.url] }) }, "Update"),
          h("button", { class: "btn ghost small", type: "button", onclick: () => removePlaylistSheet(p) }, "Remove"))));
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
    // a synced playlist opens its file when Update has written one (its YouTube title or your label)
    $("navPlaylists").replaceChildren(...L.playlists.map(p => { const f = fileFor(p.name, plChecks.get(p.url)?.title);
      return h("a", { href: f ? plFileHref(f.name) : "#playlists", "data-addon": "synced" }, icon("list"), p.name); }));
    if (plFiles === null && IN_APP) { plFiles = []; loadPlFiles(); }
  }
  function redrawCard(p) {
    const old = [...document.querySelectorAll("#plist .pcard")].find(x => x.dataset.url === p.url);
    if (old) old.replaceWith(plCard(p));
  }
  function playlistsChanged(list) { L.playlists = list; refresh(); }
  function addPlaylistSheet() {
    const url = h("input", { type: "url", id: "plUrl", placeholder: "https://music.youtube.com/playlist?list=… or open.spotify.com/playlist/…", autocomplete: "off" });
    const name = h("input", { type: "text", id: "plName", placeholder: "Gym", maxlength: 39, autocomplete: "off" });
    const err = h("p", { class: "err", role: "alert" });
    const save = h("button", { class: "btn primary", type: "button", id: "plSave", onclick: () => {
      save.disabled = true; err.textContent = "";
      apiReady.then(() => window.pywebview.api.add_playlist(url.value.trim(), name.value.trim()))
        .then(list => { close(); playlistsChanged(list); toast(`Added ${name.value.trim() || "the playlist"}`); },
          e => { err.textContent = `Couldn't add it: ${errText(e)}`; save.disabled = false; });
    } }, "Add");
    const close = sheet("Add a playlist", h("h3", {}, "Add a Playlist"),
      h("p", { class: "note" }, "Update downloads the songs in it you don't have yet. It stays saved in playlists.txt."),
      h("p", { class: "note" }, "Spotify and Apple Music songs are looked for on YouTube Music. The playlist has to be public (on Apple Music, shared), and only its first 100 songs can be read."),
      h("label", { class: "field" }, "YouTube, Spotify or Apple Music playlist link", url),
      h("label", { class: "field" }, "Name (optional)", name), err,
      h("div", { class: "row" }, save, h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    [url, name].forEach(i => i.addEventListener("keydown", e => { if (e.key === "Enter") save.click(); }));
  }
  function removePlaylistSheet(p) {
    const close = sheet("Remove a playlist", h("h3", {}, `Remove ${p.name}?`),
      h("p", { class: "note", style: "margin-top:6px" }, "It comes out of Synced Playlists. Songs you downloaded from it stay in your library."),
      h("div", { class: "row" },
        h("button", { class: "btn primary", type: "button", onclick: () => window.pywebview.api.remove_playlist(p.url)
          .then(list => { close(); plChecks.delete(p.url); playlistsChanged(list); toast(`Removed ${p.name}`); }, e => toast(`Couldn't remove it (${errText(e)})`)) }, "Remove"),
        h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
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
        h("a", { class: "btn ghost", href: "#playlists", "data-addon": "synced" }, "All Playlists")),
      songs.length ? h("table", { class: "tbl", id: "plSongs" },
        h("thead", {}, h("tr", {}, h("th", { class: "num" }, "#"), h("th", {}, "Title"), h("th", {}, "Artist"), h("th", {}, "Album"), h("th", { class: "time" }, "Time"))),
        h("tbody", {}, songs.map((s, i) => { const a = artistOf(s.a);
          return h("tr", { class: "r", "data-song": s.id, ondblclick: playOnDouble(s) },
            h("td", { class: "num" }, h("span", { class: "n" }, i + 1), playBtn(s)), h("td", {}, s.t),
            h("td", {}, a ? h("a", { class: "dim", href: "#artist-" + a.id }, s.a) : s.a),
            h("td", {}, L.albums[s.alb] ? h("a", { class: "dim", href: "#album-" + s.alb }, s.al) : s.al), h("td", { class: "time" }, mins(s.len))); })))
        : h("div", { class: "empty" }, r.missing ? "None of this playlist's songs are in your library any more." : "This playlist is empty."));
  }
  function playlistFilesSection() {   // Synced Playlists page: every playlist file, yours and synced
    const box = h("div", { class: "plist", id: "plFiles" }, h("p", { class: "note" }, "Reading your playlist files…"));
    loadPlFiles().then(list => {
      if (!box.isConnected) return;
      if (!list.length) { box.replaceChildren(h("p", { class: "note" }, "No playlist files yet. Save one from the Playlist Builder, or turn on Playlist files in Preferences so Update writes them.")); return; }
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

