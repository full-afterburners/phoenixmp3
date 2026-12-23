// Playlist Builder: the playlist being built (PL: kept in localStorage until saved, Undo for every change), open and
// save .m3u8 files, and the Builder view: the playlist | suggestions and Refill | what holds it together, what may
// not fit, the map. Suggestions, misfits and Refill's stopping point come from the playlist model
// (npModel: sound_measuring/playlist.py), learning from the songs you turned down too. Routes: #builder (this
// playlist, or New Playlist when it's empty), #builder-new and #builder-manual (new-playlist.js).
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, L, apiReady, errText, h, icon, libArtistLink, mins, norm, plural, toast, view } from "./core.js";
  import { go, route } from "./router.js";
  import { BX, builderData } from "./soundmap.js";
  import { CTX, ctxFill, ctxMenu, inPlaylists, inPlaylistsChanged, playlistMenuItems } from "./playlist-menu.js";
  import { playSongs } from "./play.js";
  import { NPM, npDraw, npLayoutSwitch, npMapBox, npMapKey } from "./builder-map.js";
  import { NP, NP_BATCH, NP_HIDE, NP_HOW, npBatches, npCover, npHasInput, npHidden, npHideToggle, npManualView, npModel,
    npNextBatch, npRenderAll, npRenderFind, npRenderLib, npRenderManual, npRenderMoods, npRenderWords, npStartFrom, npStartView,
    npTotal } from "./new-playlist.js";
  import { pendingOpen, takePendingOpen } from "./playlists.js";
  export const PL = (() => { try { const s = JSON.parse(localStorage.getItem("phx-builder") || "null");
    if (s && Array.isArray(s.ids)) return { ids: s.ids, name: s.name || "New playlist", from: s.from || "", copyOf: s.copyOf || "", skips: new Set(s.skips || []), past: [] }; } catch (e) {}
    return { ids: [], name: "New playlist", from: "", copyOf: "", skips: new Set(), past: [] }; })();
  // from: the file it was opened from or saved as (Save writes it again); copyOf: the synced playlist this is your own copy of
  // model: the last answer for this playlist; keepAnyway: misfits you kept; undo: the list before the last Refill
  export const BU = { model: null, ask: 0, sugPage: 0, sugs: [], keepAnyway: new Set(), target: 30, undo: null, q: "", note: "" };
  let saveArmed = "";   // a name the next Save may replace (asked once)
  const MISFITS_SHOWN = 3;
  const REFILL_DRIFT = 4;   // Refill also stops when a song scores this far below the first picks (log-odds)

  // ---- the playlist: every change can be undone (Undo or Ctrl+Z) ----
  function savePL() { try { localStorage.setItem("phx-builder", JSON.stringify({ ids: PL.ids, name: PL.name, from: PL.from, copyOf: PL.copyOf, skips: [...PL.skips] })); } catch (e) {} }
  function plRemember(label) { PL.past.push({ ids: PL.ids.slice(), name: PL.name, from: PL.from, copyOf: PL.copyOf, skips: new Set(PL.skips), label }); if (PL.past.length > 50) PL.past.shift(); }
  function plChanged() { savePL(); if ($("npBList")) buChanged(); }
  // Adds songs to the playlist being built, each once. The playlist shows songs from the sound map, so after a
  // download (a new library) the new map is loaded first: with the old one, new songs looked "already in the playlist".
  export function plAdd(ids, quiet) {
    ids = [...new Set(ids)];
    if (L && BX.readyFor !== L && L.songs.length) { builderData().then(() => plAddNow(ids, quiet), () => plAddNow(ids, quiet)); return; }
    plAddNow(ids, quiet);
  }
  function plAddNow(ids, quiet) {
    const already = ids.filter(id => PL.ids.includes(id)).length;
    const fresh = ids.filter(id => !PL.ids.includes(id) && (BX.byId.has(id) || !BX.S.length));
    const notOnMap = ids.length - already - fresh.length;   // not in the map Python made (shouldn't happen: it has every song)
    const why = [already ? `${plural(already, "song")} already there` : "",
      notOnMap ? `${plural(notOnMap, "song")} not on the sound map yet` : ""].filter(Boolean).join(", ");
    if (!fresh.length) { if (!quiet) toast(already === ids.length ? "Already in the playlist" : `Nothing added: ${why}`); return; }
    const one = BX.byId.get(fresh[0]);
    plRemember(fresh.length === 1 ? `Adding ${one ? one.t : "a song"}` : `Adding ${fresh.length} songs`);
    PL.ids.push(...fresh); fresh.forEach(id => PL.skips.delete(id)); plChanged();
    if (!quiet) toast((fresh.length === 1 && one ? `Added ${one.t} to “${PL.name}”` : `Added ${plural(fresh.length, "song")} to “${PL.name}”`) + (why ? ` (${why})` : ""));
  }
  export function plRemove(id) { const s = BX.byId.get(id); plRemember(`Removing ${s ? s.t : "a song"}`); PL.ids = PL.ids.filter(x => x !== id); plChanged(); }
  function plUndo() {
    const prev = PL.past.pop(); if (!prev) { toast("Nothing to undo"); return; }
    Object.assign(PL, { ids: prev.ids, name: prev.name, from: prev.from ?? PL.from, copyOf: prev.copyOf ?? "", skips: prev.skips || PL.skips });
    if ($("blName")) $("blName").value = PL.name; plChanged(); toast(`${prev.label} undone`);
  }
  addEventListener("keydown", e => {
    if (!(location.hash || "").startsWith("#builder") || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || e.target.matches?.("input, textarea")) return;
    e.preventDefault(); plUndo();
  });
  // A playlist from songs picked elsewhere (New Playlist, Explore, a right-click): the Builder takes over (Undo brings the old one back)
  export function newPlaylistFrom(ids, skips = []) {
    if (!ids.length) return;
    plRemember("New playlist");
    Object.assign(PL, { ids: [...new Set(ids)], name: "New playlist", from: "", copyOf: "", skips: new Set(skips.filter(id => !ids.includes(id))) });
    Object.assign(BU, { model: null, sugPage: 0, keepAnyway: new Set(), undo: null, note: "" });
    saveArmed = ""; savePL(); go("builder");
  }

  // ---- open and save playlist files ----
  // Open a Playlist…: your own files open as themselves (Save writes them again); a synced one opens as your own copy
  export function openButton() {
    return h("button", { class: "btn small", type: "button", id: "blOpen", title: "Open one of your playlist files to change it",
      onclick: e => { ctxMenu(e, "Open a playlist", [["Loading your playlists…", () => {}]]); openChoices(); } }, icon("list"), "Open a Playlist…");
  }
  async function openChoices() {
    if (!IN_APP) { ctxFill("Open a playlist", [["(the mockup has no playlist files)", () => {}]]); return; }
    let files = [];
    try { files = await apiReady.then(() => window.pywebview.api.playlist_files()); } catch (e) { ctxFill("Open a playlist", [[`Couldn't list them (${errText(e)})`, () => {}]]); return; }
    const own = files.filter(p => !p.synced).sort((a, b) => b.modified - a.modified), synced = files.filter(p => p.synced);
    ctxFill("Open a playlist", [...own.map(p => [`${p.name} (${p.songs})`, () => openPlaylist(p.name)]),
      ...synced.map(p => [`${p.name} (${p.songs}) · synced: opens your own copy`, () => openPlaylist(p.name),
        "A synced playlist is rewritten by Update, so it opens as your own copy: changes here don't change the synced one"])].concat(files.length ? [] : [["No playlist files yet", () => {}]]));
    CTX.el.querySelector("button")?.focus();
  }
  function openPlaylist(name) {
    apiReady.then(() => window.pywebview.api.open_playlist_file(name)).then(r => {
      plRemember(`Opening ${r.name}`);
      Object.assign(PL, { ids: r.ids.filter(id => BX.byId.has(id)), name: r.synced ? `${r.name} (my version)` : r.name, from: r.synced ? "" : r.name, copyOf: r.synced ? r.name : "", skips: new Set() });
      Object.assign(BU, { model: null, sugPage: 0, keepAnyway: new Set(), undo: null, note: "" });
      saveArmed = ""; savePL();
      if ((location.hash || "") === "#builder") route(); else go("builder");
      toast(r.synced ? `Opened your own copy of “${r.name}”: changes here won't change the synced playlist` : `Opened “${r.name}”` + (r.missing ? ` (${r.missing} songs aren't in your library)` : ""));
    }, e => toast(`Couldn't open it (${errText(e)})`));
  }
  function savePlaylist() {
    const name = (PL.name || "").trim();
    if (!name) { toast("Give the playlist a name first"); $("blName")?.focus(); return; }
    if (!IN_APP) { toast(`Would save “${name}” with ${plural(PL.ids.length, "song")} to Playlists`); return; }
    const replace = name === PL.from || saveArmed === name;
    apiReady.then(() => window.pywebview.api.save_playlist_file(name, PL.ids, replace)).then(r => {
      PL.from = r.name; saveArmed = ""; savePL(); inPlaylistsChanged(); if ($("blSave")) $("blSave").textContent = "Save";
      toast(`Saved “${r.name}” (${plural(r.songs, "song")}) in your Playlists folder`);
    }, e => {
      const msg = errText(e);
      if (/already exists/.test(msg)) { saveArmed = name; $("blSave").textContent = `Replace “${name}”?`; setTimeout(() => { if (saveArmed === name) { saveArmed = ""; if ($("blSave")) $("blSave").textContent = "Save"; } }, 5000); return; }
      toast(`Couldn't save (${msg})`);
    });
  }

  // ---- the page ----
  export function viewBuilder(arg) {
    const page = h("div", { class: "builder" }, h("div", { class: "empty" }, "Getting your library ready…"));
    inPlaylists().then(m => { NP_HIDE.of = m; }, () => {});   // for "Hide songs already in a playlist" (fresh each visit)
    builderData().then(() => {
      if (!page.isConnected) return;
      if (BX.S.length < 8) { page.replaceChildren(h("div", { class: "empty" }, "The Playlist Builder needs a few more songs. Download some, then come back.")); return; }
      PL.ids = PL.ids.filter(id => BX.byId.has(id));
      NP.picks = NP.picks.filter(id => BX.byId.has(id));   // a right-click elsewhere may have brought songs the map doesn't have
      if (pendingOpen) {   // "Edit in Playlist Builder" / "Open a Copy" on a playlist's page: it draws once the file is read
        const n = takePendingOpen();
        page.replaceChildren(h("div", { class: "empty" }, `Opening “${n}”…`)); openPlaylist(n); return;
      }
      const which = arg === "new" ? "start" : arg === "manual" ? "manual" : PL.ids.length || PL.from ? "builder" : "start";
      page.replaceChildren(which === "start" ? npStartView() : which === "manual" ? npManualView() : buView());
      if (which === "start") { npRenderMoods(); npRenderWords(); npRenderFind(); if (npHasInput() && !NP.batch.length) npNextBatch(); npRenderAll(); }
      else if (which === "manual") { npRenderLib(); npRenderManual(); }
      else buChanged();
      requestAnimationFrame(fitView);
    }, e => page.replaceChildren(h("div", { class: "empty" }, `Couldn't read your library (${errText(e)}).`)));
    return page;
  }
  // a page marked "fit" fills the window under the top bar and its columns scroll inside themselves (no page scroll)
  const FIT_MIN_WIDTH = 980;
  function fitView() {
    const el = view.firstElementChild?.firstElementChild, on = !!el && el.classList.contains("fit") && innerWidth > FIT_MIN_WIDTH;
    view.classList.toggle("np-fitview", on);
    if (!el) return;
    if (!on) { el.style.removeProperty("--np-h"); return; }
    const cs = getComputedStyle(view);
    el.style.setProperty("--np-h", `${view.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)}px`);
  }
  addEventListener("resize", () => { if (view.classList.contains("np-fitview") || $("npMap")) fitView(); });
  addEventListener("hashchange", () => requestAnimationFrame(fitView));   // leaving the Builder gives the page its padding back

  function buView() {   // one screen: your playlist | suggestions and Refill | what holds it together, second look, the map
    NPM.src = buSource();
    return h("div", { class: "np fit" },
      h("div", { class: "np-top" }, h("div", { class: "np-btitle" },
        h("input", { class: "np-plname", id: "blName", value: PL.name, "aria-label": "Playlist name",
          oninput: e => { PL.name = e.target.value; saveArmed = ""; $("blSave").textContent = "Save"; savePL(); } }), h("small", { id: "npBSum" })),
        h("div", { class: "row" },
          h("a", { class: "btn ghost small", href: "#builder-new", title: "Start another playlist (this one stays here until you start the next)" }, "+ New Playlist"),
          openButton(),
          h("button", { class: "btn small", type: "button", title: "Play it", onclick: () => PL.ids.length && playSongs(PL.ids.slice()) }, icon("play"), "Play"),
          h("button", { class: "btn small", type: "button", id: "blUndo", onclick: plUndo }, "Undo"),
          h("button", { class: "btn small", type: "button", id: "blClear", title: "Drop this playlist and start a new one (a saved file isn't touched; Undo brings it back)", onclick: buClear }, "Clear"),
          h("button", { class: "btn primary", type: "button", id: "blSave", onclick: savePlaylist, title: "Saves to your music folder's Playlists, for any player" }, "Save")),
        PL.copyOf ? h("p", { class: "np-copynote", id: "npCopyNote" }, icon("link"), `Your own copy of the synced playlist “${PL.copyOf}”. Changes here don't change the synced one, which Update keeps in step with its source; Save makes a separate file.`) : null),
      h("div", { class: "np-bfit" },
        h("section", { class: "np-plcol np-col", "aria-label": "The playlist" },
          h("label", { class: "np-in" }, icon("search"), h("input", { type: "search", placeholder: "Add songs: search your library", autocomplete: "off", value: BU.q, id: "npPlFind",
            "aria-label": "Search your library to add songs", oninput: e => { BU.q = e.target.value; buRenderFind(); } })),
          h("div", { class: "np-res", id: "npPlRes" }), h("div", { class: "np-plscroll" }, h("div", { class: "np-blist", id: "npBList" })),
          h("p", { class: "np-note" }, "Drag to reorder · right-click for more")),
        h("div", { class: "np-col np-colstack" },
          h("section", { class: "np-card grow" }, h("div", { class: "np-batchhead" }, h("h3", {}, "Suggestions"),
            h("button", { class: "btn ghost small", type: "button", onclick: () => { BU.sugPage++; buRenderSugs(); NPM.src = buSource(); npDraw(); } }, icon("refresh"), "More")),
            npHideToggle(() => { BU.sugPage = 0; buRenderSugs(); NPM.src = buSource(); npDraw(); }),
            h("div", { class: "np-grow", id: "npSugs" })),
          h("section", { class: "np-card" }, h("h3", {}, "Refill"),
            h("div", { class: "np-refill" }, "Grow it to", h("input", { type: "number", min: 1, max: 2000, value: BU.target, "aria-label": "Songs to grow to", oninput: e => { BU.target = +e.target.value || BU.target; } }), "songs",
              h("button", { class: "btn small primary", type: "button", id: "npRefill", onclick: buRefill }, "Refill"), h("button", { class: "btn small", type: "button", id: "npUndo", hidden: !BU.undo, onclick: buUndoRefill }, "Undo")),
            h("p", { class: "np-note", id: "npRefillNote" }, BU.note || "Adds the best fits, a couple per artist in each 8, and stops early when the next ones fit noticeably worse."))),
        h("div", { class: "np-col np-colstack" },
          h("section", { class: "np-card" }, h("h3", {}, "What holds it together"), h("div", { id: "npHold" })),
          h("section", { class: "np-card" }, h("h3", {}, "Worth a second look", h("small", {}, "may not quite fit")), h("div", { id: "npMis" })),
          h("section", { class: "np-card grow" }, h("div", { class: "np-layouts" }, npLayoutSwitch(), npMapKey("this page of suggestions")), npMapBox("Click a song to add or remove it")))));
  }
  function buSource() {
    return { mine: new Set(PL.ids), now: new Set(BU.sugs), gone: PL.skips, picked: null, reach: null, loop: null,
      state: id => PL.ids.includes(id) ? "in the playlist" : PL.skips.has(id) ? "turned down" : "",
      click: id => { if (PL.ids.includes(id)) plRemove(id); else plAdd([id], true); },
      menu: (e, s) => buSongMenu(e, s) };
  }
  function buSongMenu(e, s) {
    const inPl = PL.ids.includes(s.id);
    ctxMenu(e, `${s.t} · ${s.a}`, [
      [inPl ? "Take it out of the playlist" : "Add to the playlist", () => inPl ? plRemove(s.id) : plAdd([s.id], true)],
      !inPl ? ["Not this: suggestions learn from it", () => { PL.skips.add(s.id); plChanged(); }] : null,
      [`Start a new playlist from “${s.t}”`, () => npStartFrom([s.id], `“${s.t}”`)],
      ...playlistMenuItems([s.id], { builder: false })].filter(Boolean));
  }
  // ask the model about the playlist, then draw everything that depends on it
  async function buChanged() {
    buRenderList();
    const ask = ++BU.ask;
    if ($("npSugs") && PL.ids.length) $("npSugs").prepend(h("p", { class: "np-busy" }, "Thinking…"));
    try { BU.model = PL.ids.length ? await npModel(PL.ids, [...PL.skips], [], true) : null; } catch (e) { BU.model = null; toast(`Couldn't ask the playlist model (${errText(e)})`); }
    if (ask !== BU.ask || !$("npBList")) return;
    buRenderList(); buRenderFind(); buRenderHold(); buRenderMis(); buRenderSugs();
    if ($("npUndo")) $("npUndo").hidden = !BU.undo;
    if ($("blUndo")) $("blUndo").disabled = !PL.past.length;
    NPM.src = buSource(); npDraw();
  }
  function buMisfits() {   // held out, the model would place these below MISFIT_PLACE among your other songs: worst first
    return (BU.model?.misfits || []).filter(([id]) => PL.ids.includes(id) && !BU.keepAnyway.has(id)).slice(0, MISFITS_SHOWN);
  }
  function buRenderFind() {
    const box = $("npPlRes"), q = norm(BU.q); if (!box) return;
    if (q.length < 2) { box.replaceChildren(); return; }
    const words = q.split(" "), inPl = new Set(PL.ids);
    const hits = BX.S.filter(s => { const t = norm(`${s.t} ${s.a}`); return words.every(w => t.includes(w)); }).slice(0, 6);
    box.replaceChildren(...(hits.length ? hits.map(s => h("button", { type: "button", "data-hear": s.id, onclick: () => { if (!inPl.has(s.id)) plAdd([s.id], true); BU.q = ""; $("npPlFind").value = ""; buRenderFind(); } },
      npCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, libArtistLink(s.a))), h("small", {}, inPl.has(s.id) ? "In it" : "Add"))) : [h("p", { class: "np-note" }, "Nothing in your library matches that.")]));
  }
  let buDragFrom = -1;
  function buRenderList() {
    const box = $("npBList"); if (!box) return;
    const mis = new Set(buMisfits().map(([id]) => id)), songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    box.replaceChildren(...(songs.length ? songs.map((s, k) =>
      h("div", { class: "np-brow", draggable: "true", "data-hear": s.id, oncontextmenu: e => buSongMenu(e, s),
        ondragstart: e => { buDragFrom = k; e.currentTarget.classList.add("drag"); e.dataTransfer.effectAllowed = "move"; },
        ondragend: e => { e.currentTarget.classList.remove("drag"); box.querySelectorAll(".over").forEach(x => x.classList.remove("over")); },
        ondragover: e => { e.preventDefault(); e.currentTarget.classList.add("over"); }, ondragleave: e => e.currentTarget.classList.remove("over"),
        ondrop: e => { e.preventDefault(); if (buDragFrom < 0 || buDragFrom === k) return; plRemember("Moving a song");
          const [moved] = PL.ids.splice(buDragFrom, 1); PL.ids.splice(k, 0, moved); buDragFrom = -1; savePL(); buRenderList(); } },
        h("span", { class: "grip", "aria-hidden": "true" }, "⋮⋮"), h("span", { class: "n" }, k + 1), h("span", { class: "t" }, h("b", {}, s.t), h("span", {}, " · ", libArtistLink(s.a))),
        mis.has(s.id) ? h("span", { class: "np-flag", title: "The playlist model places it low even when it learns without it" }, "doesn't quite fit") : h("span", {}),
        h("span", { class: "len" }, s.len ? mins(s.len) : ""),
        h("button", { class: "np-x", type: "button", "aria-label": `Take ${s.t} out`, onclick: () => plRemove(s.id) }, icon("x"))))
      : [h("div", { class: "np-empty" }, "Empty for now. Search above, click songs on the map, or add suggestions.")]));
    $("npBSum").textContent = (songs.length ? `${plural(songs.length, "song")} · ${npTotal(PL.ids)}` : "No songs yet") + (PL.from ? ` · saved as “${PL.from}”` : "");
  }
  function buRenderHold() {
    const box = $("npHold"); if (!box) return;
    const m = BU.model, words = m?.words || {}, leans = (words.leans || []).map(w => w[0]), steady = (words.steady || []).map(w => w[0]), like = words.like || [];
    if (PL.ids.length < 3) { box.replaceChildren(h("p", {}, "Add a few songs and it says what they have in common.")); return; }
    const sure = m?.sure ?? null;
    const say = sure == null ? "Add a couple more songs and it can tell how clear the sound is." : sure >= .9 ? "Clear sound: suggestions should land close."
      : sure >= .8 ? "Fairly clear sound." : sure >= .7 ? "A mixed sound: some suggestions will miss."
      : "Hard to pin down by sound: it's held together by something else (a mood, a memory). Add a few more songs that belong; suggestions stay rough until then.";
    box.replaceChildren(...[   // (replaceChildren prints a null as "null")
      leans.length ? h("div", { class: "np-leans" }, leans.map(w => h("span", {}, w))) : h("p", {}, m?.mode === "tags" ? "Its songs haven't been listened to yet, so it goes by tags." : "Nothing stands out from the rest of your library yet."),
      steady.length ? h("p", {}, "Keeps steady on ", h("b", {}, steady.join(", ")), ".") : null,
      like.length ? h("p", {}, "Sounds like ", h("b", {}, like.join(", ")), ".") : null,
      sure != null ? h("div", { class: "np-sure" }, h("div", { class: "np-meter", title: `How well its own songs stand out (0.5 = not at all, 1 = completely): ${sure.toFixed(2)}` },
        h("i", { style: `width:${Math.max(4, Math.min(100, (sure - .5) / .5 * 100))}%` })), h("small", { class: "np-note" }, sure.toFixed(2))) : null,
      h("p", {}, say)].filter(Boolean));
  }
  function buRenderMis() {
    const box = $("npMis"); if (!box) return;
    if (PL.ids.length < 5) { box.replaceChildren(h("p", {}, "From 5 songs it points out any that don't sound like the rest. Nothing is ever taken out for you.")); return; }
    const list = buMisfits();
    if (!list.length) { box.replaceChildren(h("p", {}, "Everything fits.")); return; }
    box.replaceChildren(...list.map(([id]) => { const s = BX.byId.get(id); if (!s) return null;
      return h("div", { class: "np-sug", "data-hear": s.id, oncontextmenu: e => buSongMenu(e, s) }, npCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, libArtistLink(s.a))),
        h("div", { class: "row" },
          h("button", { class: "btn small", type: "button", onclick: () => { BU.keepAnyway.add(id); buRenderMis(); buRenderList(); } }, "Keep It"),
          h("button", { class: "btn small", type: "button", onclick: () => { plRemember(`Removing ${s.t}`); PL.ids = PL.ids.filter(x => x !== id); PL.skips.add(id); plChanged(); } }, "Remove"))); }).filter(Boolean));
  }
  const buRanked = () => (BU.model?.suggest || []).filter(([id]) => !PL.ids.includes(id) && !PL.skips.has(id) && !npHidden(id));
  function buRenderSugs() {
    const box = $("npSugs"); if (!box) return;
    if (!PL.ids.length) { box.replaceChildren(h("p", {}, "Add a song and songs like it show up here.")); BU.sugs = []; return; }
    const all = npBatches(buRanked().map(([id]) => id), BU.sugPage + 1);
    if (BU.sugPage >= all.length) BU.sugPage = Math.max(0, all.length - 1);
    BU.sugs = all[BU.sugPage] || [];
    const how = NP_HOW[BU.model?.mode] || "";
    box.replaceChildren(h("p", { class: "np-note" }, how ? `Picked by ${how}${PL.skips.size ? `, learning from ${plural(PL.skips.size, "song")} you turned down` : ""}. A couple per artist.` : "Nothing to go on yet."),
      ...BU.sugs.map(id => { const c = BX.byId.get(id); if (!c) return null;
        return h("div", { class: "np-sug", "data-hear": c.id, oncontextmenu: e => buSongMenu(e, c) }, npCover(c), h("div", {}, h("b", {}, c.t), h("span", {}, libArtistLink(c.a))),
          h("div", { class: "yn" },
            h("button", { class: "no", type: "button", "aria-label": `Not ${c.t}`, title: "Not this: suggestions learn from it", onclick: () => { PL.skips.add(id); plChanged(); } }, icon("x")),
            h("button", { class: "yes", type: "button", "aria-label": `Add ${c.t}`, title: "Add it to the playlist", onclick: () => plAdd([id], true) }, icon("plus")))); }).filter(Boolean));
  }
  function buRefill() {
    const m = BU.model, need = BU.target - PL.ids.length;
    if (need <= 0) { toast(`Already ${PL.ids.length} songs. Raise the number to add more`); return; }
    if (!PL.ids.length || !m) { toast("Add a song first, so Refill knows the sound"); return; }
    const score = new Map(buRanked()), add = [], first = [];
    batches: for (const b of npBatches(buRanked().map(([id]) => id), Math.ceil(need / NP_BATCH) + 2)) {
      for (const id of b) {
        if (add.length >= need) break batches;
        const z = score.get(id);   // stop rather than drift: below the playlist's own weakest songs, or far below the first picks
        if (first.length < NP_BATCH) first.push(z);
        const early = first.slice().sort((a, c) => c - a)[Math.min(3, first.length - 1)];
        if (add.length >= NP_BATCH && ((m.floor != null && z < m.floor) || z < early - REFILL_DRIFT)) break batches;
        add.push(id);
      }
    }
    if (!add.length) { toast("Nothing else fits well enough. Add a few songs that belong, or turn some suggestions down"); return; }
    BU.undo = PL.ids.slice(); plRemember("Refill");
    PL.ids.push(...add);
    BU.note = `Added ${plural(add.length, "song")}.` + (PL.ids.length < BU.target ? ` Stopped at ${PL.ids.length}: the next ones fit noticeably worse. Refill again to go further, or turn some down first.` : "");
    plChanged();
    if ($("npRefillNote")) $("npRefillNote").textContent = BU.note;
  }
  function buClear() {   // back to a blank New Playlist; the dropped one comes back with Undo there
    const was = PL.name || "the playlist";
    plRemember(`Clearing ${was}`);
    Object.assign(PL, { ids: [], name: "New playlist", from: "", copyOf: "", skips: new Set() });
    Object.assign(BU, { model: null, sugPage: 0, keepAnyway: new Set(), undo: null, note: "" });
    saveArmed = ""; savePL(); go("builder-new");
    toast(`Cleared “${was}”`, { label: "Undo", run: () => { plUndo(); go("builder"); } });
  }
  function buUndoRefill() {
    if (!BU.undo) return;
    plRemember("Undo Refill"); PL.ids = BU.undo; BU.undo = null; BU.note = "Refill undone."; plChanged();
    if ($("npRefillNote")) $("npRefillNote").textContent = BU.note;
  }
