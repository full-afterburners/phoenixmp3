// Music Folders: first start, the missing-folder banner, the folder cards and Import a Folder.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, apiReady, errText, h, head, icon, openMusicFolder, plural, sheet, toast, view } from "./core.js";
  import { go, route } from "./router.js";
  import { reloadLibrary } from "./genres.js";
  import { later } from "./get-music.js";
  import { openRun, startDownload } from "./downloads.js";
  // ---------- the music folder: chosen on the first start, watched for when it isn't there ----------
  // Python (appsettings.music_status) says "ok", "missing" (an unplugged drive) or "other" (a folder at that
  // path that isn't this library's). While it isn't ok the library still browses from library.db; jobs
  // wait in Python until the folder is back (Try Again, or the window getting focus, wakes them).
  const FOLDER_RECHECK_MS = 60000;
  export let folderState = null, folderTimer = null, folderBoot = true;
  export function checkFolder() {
    if (!IN_APP) return Promise.resolve(null);
    return apiReady.then(() => window.pywebview.api.music_status()).then(st => {
      const was = folderState && folderState.state;
      const boot = folderBoot;
      folderBoot = false;
      folderState = st;
      // first start, or the main folder isn't there when the app opens: start on the Music Folders page
      if (st.first_run || (boot && st.state !== "ok")) { if (location.hash !== "#folder") go("folder"); else route(); }
      if (st.first_run) return st;
      drawFolderBanner(st);
      clearTimeout(folderTimer);
      if (st.state !== "ok") folderTimer = setTimeout(checkFolder, FOLDER_RECHECK_MS);
      else if (was && was !== "ok") { toast("Your music folder is back"); reloadLibrary().catch(() => {}); }
      return st;
    }, () => null);
  }
  function drawFolderBanner(st) {
    const b = $("folderBanner");
    if (st.state === "ok") { b.hidden = true; b.replaceChildren(); return; }
    const missing = st.state === "missing";
    b.replaceChildren(icon("folder"),
      h("div", {}, h("b", {}, missing ? "Your music folder isn't there" : "That isn't your music folder"),
        h("small", {}, missing ? `${st.folder}: plug the drive in (or switch it on). Your library still shows; downloads and edits wait until the folder is back.`
          : `${st.folder} doesn't hold this library's songs (another drive with the same letter?). Downloads and edits wait until the right one is back.`)),
      h("div", { class: "row" },
        h("button", { class: "btn", type: "button", id: "folderRetry", onclick: () => checkFolder().then(n => { if (n && n.state !== "ok") toast("Still not there"); }) }, "Try Again"),
        h("button", { class: "btn", type: "button", id: "bannerLocate", title: "Found it on another drive, or renamed it? Point at it: nothing is copied", onclick: () => locateFolder(0) }, "Locate…"),
        h("button", { class: "btn ghost", type: "button", onclick: () => go("folder") }, "Change…")));
    b.hidden = false;
  }
  // First start: the Music Folders page in setup mode (no folder chosen yet): where should the music live?
  // Then, for the folder picked: open the library saved there, bring in the music already in it, or start.
  function setupPage() {
    const msg = h("p", { class: "fr-msg", role: "status" });
    const box = h("div", { class: "mf-setup" });
    const finish = then => { folderState = null; checkFolder().then(() => { if (location.hash === "#folder") route(); }); reloadLibrary().catch(() => {}); if (then) then(); };
    const use = choose => window.pywebview.api.first_folder(choose).then(r => { if (r) done(r); },
      e => { msg.textContent = `Couldn't use that folder (${errText(e)})`; });
    const pick = (cls, ic, title, text, onclick, id) => h("button", { class: "fr-pick " + cls, type: "button", id, onclick }, icon(ic), h("b", {}, title), h("small", {}, text));
    box.append(h("span", { class: "logo", "aria-hidden": "true" }),
      h("h1", {}, "Where's your music?"),
      h("p", { class: "lede" }, "Pick the folder phoenixmp3 keeps your music in. It can be anywhere: this PC, another drive, an SSD you plug in. You can add more folders later."),
      h("div", { class: "fr-picks" },
        pick("main", "folder", "Choose a folder…", "A folder that already has your music is fine: the songs stay exactly where they are. You can also make a new folder in the picker.", () => use(true), "frChoose"),
        pick("", "plus", "Make one for me", "A music_library folder next to phoenixmp3.", () => use(false), "frDefault")),
      msg);
    function done(r) {
      const b = r.backup;
      const restore = e => {
        const btn = e.currentTarget; btn.disabled = true;
        window.pywebview.api.restore_library().then(n => finish(() => toast(`Library restored: ${plural(n.songs, "song")}`)),
          err => { btn.disabled = false; toast(`Couldn't restore it (${errText(err)})`); });
      };
      box.classList.add("fr-done");
      box.replaceChildren(...[h("span", { class: "logo", "aria-hidden": "true" }),
        h("h1", {}, b ? "Welcome back" : "All set"),
        b ? h("p", { class: "lede" }, `This folder has your library from before: ${plural(b.songs, "song")}, saved ${ago(b.when)}. Open it and your edits, genres and download history come back.`) : null,
        h("p", {}, "Your music lives in ", h("code", {}, r.folder), "."),
        h("p", {}, "Downloads go in ", h("code", {}, r.downloads), "."),
        r.has_music && !b ? h("p", { class: "lede" }, "That folder already has music in it. Bring it in now: it stays where it is, and MusicBrainz only fills in tags that are missing.") : null,
        h("div", { class: "row" },
          b ? h("button", { class: "btn primary", type: "button", id: "frRestore", onclick: restore }, "Open My Library") : null,
          r.has_music && !b ? h("button", { class: "btn primary", type: "button", id: "frScan", onclick: () => finish(() => scanFolder(0)) }, "Bring In My Music") : null,
          h("button", { class: r.has_music || b ? "btn" : "btn primary", type: "button", id: "frStart", onclick: () => finish() },
            b ? "Start a New Library" : r.has_music ? "Later" : "Done"))]
        .filter(Boolean));   // replaceChildren would show a null as the word "null"
      box.querySelector(".btn.primary")?.focus();
    }
    setTimeout(() => $("frChoose")?.focus(), 0);
    return h("div", { class: "mfolder" }, box);
  }
  const ago = t => { const m = Math.round((Date.now() / 1000 - t) / 60);
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); };
  const gb = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
  function folderChanged(after) {
    folderState = null; checkFolder(); reloadLibrary().catch(() => {});
    if (after) after();
  }
  // Move… (same library, somewhere else) and Use Another Folder… (a different library) are separate:
  // the picked folder is kept in Python (pick_folder), the page only says which of the two to do.
  function moveFolder(current, after) {
    window.pywebview.api.pick_folder().then(p => {
      if (!p) return;
      if (p.same) { toast("That's your music folder already"); return; }
      if (!p.move) { toast(`Can't move there: ${p.move_problem}`); return; }
      const close = sheet("Move your music", h("h3", {}, "Move your music"),
        h("div", { class: "mv-from" }, h("small", {}, "From"), h("code", {}, current), h("small", {}, "To"), h("code", {}, p.folder)),
        h("p", {}, `Copies all ${plural(p.songs, "song")} (${gb(p.move.copy_bytes)}) and your playlists, checks every file, then uses the new folder. Your library stays exactly as it is.`),
        h("p", { class: "note" }, "The old folder isn't touched. When the move is done you can put it in the Recycle Bin."),
        h("div", { class: "row" },
          h("button", { class: "btn primary", type: "button", id: "moveGo", onclick: () => { close();
            window.pywebview.api.use_picked_folder("move").then(st => { openRun(st); },
              e => toast(`Couldn't move it (${errText(e)})`)); } }, "Move"),
          h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    }).catch(e => toast(`Couldn't move it (${errText(e)})`));
  }
  function useOtherFolder(current, after) {
    window.pywebview.api.pick_folder().then(p => {
      if (!p) return;
      if (p.same) { toast("That's your music folder already"); return; }
      const opts = [];
      if (p.backup) opts.push({ v: "restore", title: "Open the library saved there",
        desc: `${plural(p.backup.songs, "song")}, last saved ${ago(p.backup.when)}, with their edits, genres and download history.` });
      opts.push({ v: p.songs ? "fresh" : "switch", title: "Start a new library there",
        desc: p.has_music ? "Begins empty, then brings in the music already in that folder." : "Begins empty: downloads and music you add go there." });
      let how = opts[0].v;
      const close = sheet("Use another folder", h("h3", {}, "Use another folder"),
        h("p", { class: "note", style: "margin:6px 0 14px" }, h("code", {}, p.folder)),
        h("div", { class: "choices" }, opts.map(o => h("label", { class: "choice" },
          h("input", { type: "radio", name: "folderHow", value: o.v, checked: o.v === how, onchange: () => { how = o.v; } }),
          h("div", {}, h("b", {}, o.title), h("small", {}, o.desc))))),
        p.songs ? h("p", { class: "note" }, `Your current library (${plural(p.songs, "song")}) isn't deleted: it's saved in ${current}. Choose that folder again to get it back.`) : null,
        h("div", { class: "row" },
          h("button", { class: "btn primary", type: "button", id: "folderGo", onclick: () => {
            close();
            window.pywebview.api.use_picked_folder(how).then(n => {
              folderChanged(after);
              toast(how === "restore" ? `Library opened: ${plural(n.songs, "song")}` : "New library started");
              if (how !== "restore" && n.has_music) scanFolder(0);
            }, e => toast(`Couldn't switch (${errText(e)})`));
          } }, "Continue"),
          h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    }).catch(e => toast(`Couldn't switch (${errText(e)})`));
  }
  // How much matching may change music you put in a folder yourself (downloads: always Full)
  export const MATCHING = {
    off: ["Off", "Leaves your files alone. Songs show with the tags they already have."],
    fill: ["Fill gaps", "Keeps your tags and only fills in what's missing: an album, a year, a cover, a real title for \"Track 01\"."],
    full: ["Full", "MusicBrainz sets every tag and can overwrite yours."],
  };
  function setMatching(folder, mode, effective, root = 0) {
    return window.pywebview.api.set_matching(folder, mode, root).then(n => {
      toast(effective === "off" ? "Saved: songs added from now on are left as they are" : "Saved: applies to songs added from now on",
        effective !== "off" ? { label: "Apply to Songs Already There", run: () => startDownload({ kind: "rematch", every: false, redo_edited: false, folder, root }) } : null);
      return n;
    }, e => { toast(`Couldn't save it (${errText(e)})`); throw e; });
  }
  // Every folder in a music folder (root 0 = the main one, 1.. = others), at any depth, can have its own
  // mode; one without its own follows the folder above it. The downloads folder is shown, always Full.
  function folderTree(root = 0) {
    const open = new Set();
    const box = h("div", { class: "ftree", role: "tree", "aria-label": "Folders in this music folder", "data-root": root });
    function rows(rel, depth) {
      return window.pywebview.api.music_subfolders(rel, root).then(list => Promise.all(list.map(f => {
        const isOpen = open.has(f.path);
        const effective = f.downloads ? "full" : f.matching || f.inherited;
        const chev = f.children && !f.downloads ? h("button", { class: "ft-chev", type: "button", "aria-label": (isOpen ? "Close " : "Open ") + f.name, "aria-expanded": String(isOpen),
          onclick: () => { if (isOpen) open.delete(f.path); else open.add(f.path); draw(); } }, icon("chevron")) : h("span", { class: "ft-chev" });
        const sel = f.downloads ? h("span", { class: "ft-fixed" }, "Downloads go here")
          : h("select", { "aria-label": `Matching for ${f.path}`, class: f.matching ? "own" : "",
            onchange: e => setMatching(f.path, e.target.value, e.target.value || f.inherited, root).then(draw, () => { e.target.value = f.matching; }) },
            h("option", { value: "", selected: !f.matching }, `Same as above (${MATCHING[f.inherited][0]})`),
            ...Object.entries(MATCHING).map(([v, [t]]) => h("option", { value: v, selected: f.matching === v }, t)));
        const row = h("div", { class: "ft-row" + (isOpen ? " open" : "") + (f.downloads ? " dl" : ""), role: "treeitem", "data-path": f.path, style: `--d:${depth}` },
          chev, icon(f.downloads ? "get" : "folder"), h("span", { class: "ft-name", title: f.path }, f.name),
          h("span", { class: "ft-mode m-" + effective }, f.downloads ? "Always Full" : MATCHING[effective][0]), sel);
        return isOpen ? rows(f.path, depth + 1).then(kids => [row, ...kids]) : [row];
      }))).then(r => r.flat());
    }
    function draw() {
      rows("", 0).then(list => box.replaceChildren(...(list.length ? list : [h("p", { class: "note" }, "No folders in here yet.")])),
        e => box.replaceChildren(h("p", { class: "note" }, `Couldn't list the folders (${errText(e)})`)));
    }
    draw();
    box.redraw = draw;
    return box;
  }
  // a folder card's matching: the default for that folder, what it means, and (opened on request) its folders
  function matchingBlock(root, mode, there) {
    const desc = h("small", { class: "mf-desc" }, MATCHING[mode][1]);
    let tree = null;
    const treeBox = h("div", { class: "mf-tree", hidden: true });
    const toggle = h("button", { class: "btn ghost small mf-tree-btn", type: "button", "aria-expanded": "false", disabled: !there, onclick: () => {
      const opening = treeBox.hidden;
      if (opening && !tree) { tree = folderTree(root); treeBox.append(tree); }
      treeBox.hidden = !opening; toggle.setAttribute("aria-expanded", String(opening));
      toggle.firstChild.textContent = opening ? "Hide folders" : "Set folder by folder";
    } }, h("span", {}, "Set folder by folder"), icon("chevron"));
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Matching for music you add to this folder" },
      Object.entries(MATCHING).map(([v, [t]]) => h("button", { type: "button", "aria-pressed": String(mode === v), onclick: e => {
        const btn = e.currentTarget;
        setMatching("", v, v, root).then(() => { [...btn.parentNode.children].forEach(b => b.setAttribute("aria-pressed", String(b === btn)));
          desc.textContent = MATCHING[v][1]; if (tree) tree.redraw(); }, () => {});
      } }, t)));
    return h("div", { class: "mf-match" },
      h("div", { class: "mf-match-row" }, h("span", { class: "mf-label" }, "Matching"), seg, toggle), desc, treeBox);
  }
  function locateFolder(root, after) {   // "it moved": a drive letter changed, or it was renamed
    window.pywebview.api.locate_folder(root).then(n => { if (!n) return; toast("Found it: everything points there now"); folderState = null; checkFolder(); reloadLibrary().catch(() => {}); if (after) after(n); },
      e => toast(`Couldn't use that folder (${errText(e)})`));
  }
  const stateChip = x => h("span", { class: "chip " + (x.state === "ok" ? "ok" : "warn") },
    x.state === "ok" ? "Connected" : x.state === "missing" ? "Not there: drive unplugged?" : "Not this library's folder");
  // a folder's title: its own name if it has one (the path under it), else the path; Name… edits it in place
  function folderTitle(x, root, path, main) {
    const tag = h("span", { class: "chip " + (main ? "acc" : "mute") }, main ? "Main folder" : "Added folder");
    const box = h("div", { class: "mf-titlebox" });
    const show = label => box.replaceChildren(...[   // filtered: replaceChildren shows a null as "null"
      h("div", { class: "mf-title" }, label ? h("b", { class: "mf-label-text" }, label) : h("code", { class: "mf-path", id: main ? "mfPath" : null }, path), tag,
        h("button", { class: "btn ghost small mf-name-btn", type: "button", title: label ? "Rename this folder" : "Give this folder a name (optional)", onclick: edit },
          icon("pencil"), label ? "Rename" : "Name…")),
      label ? h("code", { class: "mf-path sub", id: main ? "mfPath" : null }, path) : null].filter(Boolean));
    function edit() {
      const input = h("input", { type: "text", maxlength: 60, value: x.label || "", placeholder: "A name, like CDs or Dad's music", "aria-label": "Folder name",
        onkeydown: e => { if (e.key === "Enter") save(); if (e.key === "Escape") show(x.label); } });
      const save = () => window.pywebview.api.set_folder_label(root, input.value).then(r => { x.label = r.label; show(r.label); toast(r.label ? "Name saved" : "Name removed"); },
        e => toast(`Couldn't save the name (${errText(e)})`));
      box.replaceChildren(h("div", { class: "mf-title mf-naming" }, input,
        h("button", { class: "btn primary small", type: "button", onclick: save }, "Save"),
        h("button", { class: "btn ghost small", type: "button", onclick: () => show(x.label) }, "Cancel")),
        h("code", { class: "mf-path sub" }, path));
      input.focus(); input.select();
    }
    show(x.label);
    return box;
  }
  // the main card's "Named like": how downloads are laid out in the downloads folder (settings.layout;
  // was Preferences > Folder layout)
  function layoutRow() {
    const example = h("code", { id: "layoutExample" });
    const opts = { flat: "One folder", folders: "Artist / Album" };
    let current = null;
    const show = () => { example.textContent = current === "flat" ? "Artist - Title.m4a" : "Artist\\Album\\Title.m4a"; };
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Folder layout for downloads" },
      Object.entries(opts).map(([v, t]) => h("button", { type: "button", "aria-pressed": "false", "data-v": v, onclick: e => {
        const btn = e.currentTarget;
        window.pywebview.api.save_settings({ layout: v }).then(() => {
          current = v; show(); toast("Saved: applies to your next download");
          [...seg.children].forEach(b => b.setAttribute("aria-pressed", String(b === btn)));
        }, err => toast(`Couldn't save (${errText(err)})`));
      } }, t)));
    window.pywebview.api.get_settings().then(r => {
      current = r.settings.layout; show();
      [...seg.children].forEach(b => b.setAttribute("aria-pressed", String(b.dataset.v === current)));
    }, () => {});
    return h("div", { class: "mf-dl mf-layout" }, icon("list"), h("span", {}, "Named like ", example), seg);
  }
  // one card per music folder: the main one (downloads, backup, move or switch) and each other one
  function folderCard(x, main, redraw) {
    const there = x.state === "ok";
    const btn = (label, onclick, extra = {}) => h("button", { class: "btn", type: "button", onclick, ...extra }, label);
    const dlRel = main && x.downloads.length > x.folder.length ? x.downloads.slice(x.folder.length + 1) : "";
    const remove = () => {
      const close = sheet("Remove this folder", h("h3", {}, "Remove this folder?"),
        h("p", { class: "note", style: "margin:6px 0 14px" }, h("code", {}, x.path)),
        h("p", {}, `Its ${plural(x.songs, "song")} leave your library. The files stay where they are, and you can add the folder again any time.`),
        h("div", { class: "row" },
          h("button", { class: "btn primary", type: "button", id: "extraRemoveGo", onclick: () => { close();
            window.pywebview.api.remove_extra_folder(x.index).then(st => { openRun(st); },
              e => toast(`Couldn't remove it (${errText(e)})`)); } }, "Remove"),
          h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    };
    const path = main ? x.folder : x.path;
    const root = main ? 0 : x.index;
    const scan = btn([icon("refresh"), "Scan for New Songs"], () => scanFolder(root),
      { class: "btn primary", id: main ? "prefScan" : null, disabled: !there, title: "Add music put in this folder since the last scan" });
    const actions = main
      ? [scan, there ? btn([icon("folder"), "Open"], openMusicFolder) : btn("Locate…", () => locateFolder(0, redraw), { class: "btn primary", id: "mfLocate", title: "Found it on another drive, or renamed it? Point at it: nothing is copied" }),
         btn("Move…", () => moveFolder(path, redraw), { id: "mfMove", disabled: !there || !x.songs, title: "Copy your music to another place and keep using the same library" }),
         btn("Use Another Folder…", () => useOtherFolder(path, redraw), { id: "mfOther", title: "Start a new library somewhere else, or open one saved there" }),
         btn("Back Up Now", () => window.pywebview.api.back_up_now().then(n => { toast("Backed up"); redraw(); }, e => toast(`Couldn't back up (${errText(e)})`)), { id: "backUpNow", disabled: !there })]
      : [...(there ? [scan] : []), there ? btn("Move…", () => window.pywebview.api.move_extra_folder(x.index)
          .then(st => { if (st) { openRun(st); } }, e => toast(`Couldn't move it (${errText(e)})`)))
          : btn("Locate…", () => locateFolder(x.index, redraw), { class: "btn primary", title: "Found it on another drive, or renamed it? Point at it: nothing is copied" }),
         btn("Remove…", remove, { class: "btn ghost" })];
    return h("section", { class: "mf-folder" + (main ? " main" : "") + (there ? "" : " gone"), "data-root": main ? 0 : x.index },
      h("div", { class: "mf-folder-head" },
        h("div", { class: "mf-icon" + (main ? "" : " small") }, icon("folder")),
        h("div", { class: "mf-main" },
          folderTitle(x, root, path, main),
          h("div", { class: "mf-chips" }, stateChip(x), h("span", { class: "chip mute" }, plural(x.songs, "song")),
            main ? h("span", { class: "chip mute", id: "mfBackup" }, x.backup ? `Backed up ${ago(x.backup.when)}` : "Not backed up yet") : null),
          main ? h("div", { class: "mf-dl" }, icon("get"), h("span", {}, "Downloads go to ", h("code", { id: "downloadsFolder", title: x.downloads }, dlRel || "this folder itself")),
            h("button", { class: "btn ghost small", type: "button", id: "chooseDownloads", disabled: !there, onclick: () => window.pywebview.api.choose_downloads()
              .then(n => { if (n) { toast("Downloads folder changed"); redraw(); } }, e => toast(`Couldn't change it (${errText(e)})`)) }, "Change…")) : null,
          main ? layoutRow() : null,
          h("div", { class: "row mf-actions" }, ...actions))),
      matchingBlock(main ? 0 : x.index, x.matching, there));
  }
  export function viewFolder() {
    if (!IN_APP) return h("div", {}, head("Music Folders", "Where your music lives"), h("p", { class: "empty" }, "In the app, this page manages your music folders."));
    return later(apiReady.then(() => window.pywebview.api.folder_info()), drawFolderPage, "Looking at your music folders…");
  }
  function drawFolderPage(f) {
    if (f.first_run) return setupPage();
    const redraw = () => window.pywebview.api.folder_info().then(n => { if (location.hash === "#folder") view.replaceChildren(drawFolderPage(n)); }, () => {});
    const addExtra = () => window.pywebview.api.add_extra_folder().then(n => {
      if (!n) return;
      redraw();
      toast(n.has_music ? "Folder added" : "Folder added: put music in it, then Scan for New Songs", n.has_music ? { label: "Scan It Now", run: () => scanFolder(n.index) } : null);
    }, e => toast(`Couldn't add it (${errText(e)})`));
    return h("div", { class: "mfolder" },
      head("Music Folders", "phoenixmp3 plays and tags the music in these folders where it is: nothing gets moved or renamed."),
      h("div", { class: "mf-list", id: "mfExtras" },
        folderCard(f, true, redraw),
        ...(f.extras || []).map(x => folderCard(x, false, redraw))),
      h("button", { class: "mf-add", type: "button", id: "addExtra", onclick: addExtra }, icon("plus"),
        h("span", {}, h("b", {}, "Add a Music Folder…"), h("small", {}, "Keep some music apart, on another drive if you like. Downloads never go there."))),
      h("button", { class: "mf-add", type: "button", id: "prefImport", onclick: () => importFolder() }, icon("get"),
        h("span", {}, h("b", {}, "Import a Folder…"), h("small", {}, "Copies music from somewhere else (a USB stick, an old drive) into your library and tags it like a download. Songs you have are skipped, unless the folder's copy is better quality."))),
      h("p", { class: "note mf-foot" }, "Matching decides how much MusicBrainz may change the music in a folder. A backup of your library is saved in the main folder after every change, so a new PC or a reinstall can pick up where you left off."));
  }
  // Scan for New Songs, always through a preview: how many new songs, where, and songs deeper than the
  // soft limit (importfolder.SOFT_DEPTH) left out unless ticked. Nothing changes until Bring In.
  function scanFolder(root) {
    window.pywebview.api.scan_preview(root).then(p => {
      if (!p.songs) { toast("No new songs in this folder"); return; }
      let deep = false;
      const shallow = p.songs - p.deep;
      const goBtn = h("button", { class: "btn primary", type: "button", id: "scanGo" });
      const sync = () => { const n = deep ? p.songs : shallow; goBtn.textContent = `Bring In ${plural(n, "Song")}`; goBtn.disabled = !n; };
      const more = p.folders - p.top.length;
      const close = sheet("New songs", h("h3", {}, "New songs found"),
        h("p", {}, `${plural(p.songs, "new song")} in ${plural(p.folders, "folder")}. They're added where they are: nothing is moved or renamed.`),
        h("ul", { class: "scan-top" }, p.top.map(t => h("li", {}, icon("folder"), h("code", {}, t.folder || "(directly in the folder)"), h("span", {}, plural(t.songs, "song")))),
          more > 0 ? h("li", { class: "more" }, `and ${plural(more, "more folder")}`) : null),
        p.deep ? h("label", { class: "choice scan-deep" },
          h("input", { type: "checkbox", id: "scanDeep", onchange: e => { deep = e.target.checked; sync(); } }),
          h("div", {}, h("b", {}, `Also bring in ${plural(p.deep, "song")} more than ${p.depth} folders down`),
            h("small", {}, "Folders that deep are often backups, app files or sound effects. Look at them first if you're not sure."))) : null,
        h("div", { class: "row" }, goBtn, h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
      goBtn.onclick = () => { close(); startDownload({ kind: "scan", root, deep }); };
      sync();
    }, e => toast(`Couldn't look for new songs (${errText(e)})`));
  }
  export function folderMoved(f) {   // a "move" job finished: offer to put the old folder in the Recycle Bin
    folderState = null; checkFolder();
    if (!f || f.result !== "done") return;
    toast(f.summary, { label: "Recycle Old Folder", run: () => window.pywebview.api.recycle_old_folder()
      .then(r => toast(`Put ${r.folder} in the Recycle Bin`), e => toast(`Couldn't remove it (${errText(e)})`)) });
  }

  // Import music you already have (importfolder.py): pick a folder, see what would happen, then it runs like a download
  export function importFolder() {
    if (!IN_APP) { toast("Would ask for a folder of music to bring in"); return; }
    toast("Choose the folder with your music…");
    apiReady.then(() => window.pywebview.api.scan_import_folder()).then(r => { if (r) importSheet(r); }, e => toast(`Couldn't read that folder (${errText(e)})`));
  }
  function importSheet(r) {
    const total = r.new + r.have;
    if (!total && !r.covers) { toast(r.protected || r.unreadable ? "No songs there that can be imported" : "No music found in that folder"); return; }
    const opt = { better: true, covers: false, convert: false };
    // the keep_tags setting: changed only here (it was a Preferences switch until 2026-11-30)
    const keep = h("input", { type: "checkbox", class: "chk", id: "impKeepTags", checked: true,
      onchange: e => { const v = e.target.checked; window.pywebview.api.save_settings({ keep_tags: v })
        .catch(err => { e.target.checked = !v; toast(`Couldn't save (${errText(err)})`); }); } });
    window.pywebview.api.get_settings().then(st => { keep.checked = st.settings.keep_tags !== false; }, () => {});
    const line = (n, text) => n ? h("li", {}, text) : null;
    const eta = m => m < 60 ? `about ${plural(m, "minute")}` : `about ${Math.round(m / 6) / 10} hours`;
    const close = sheet("Import a folder", h("h3", {}, `Import from “${r.folder.split(/[\/]/).pop() || r.folder}”`),
      h("ul", { class: "imp-list" },
        line(r.new, `${plural(r.new, "song")} you don't have yet`),
        line(r.have, `${plural(r.have, "song")} you already have` + (r.better ? ` (${r.better} in better quality here)` : "")),
        line(r.twice, `${plural(r.twice, "song")} in the folder twice: the better copy is used`),
        line(r.covers, `${plural(r.covers, "tribute, karaoke or cover-band track")}` + (r.examples.covers.length ? ` (e.g. ${r.examples.covers[0]})` : "")),
        line(r.convert, `${plural(r.convert, "file")} in other formats (FLAC, WAV…), kept in their own format`),
        line(r.protected, `${plural(r.protected, "copy-protected iTunes file")} (.m4p): can't be imported`),
        line(r.unreadable, `${plural(r.unreadable, "file")} that couldn't be read`)),
      r.better ? h("label", { class: "row note imp-opt" }, h("input", { type: "checkbox", class: "chk", checked: true, onchange: e => { opt.better = e.target.checked; } }),
        "Replace songs I have when this folder's copy is better quality") : null,
      r.covers ? h("label", { class: "row note imp-opt" }, h("input", { type: "checkbox", class: "chk", onchange: e => { opt.covers = e.target.checked; } }),
        "Bring in the tribute / karaoke tracks too") : null,
      r.convert ? h("label", { class: "row note imp-opt" }, h("input", { type: "checkbox", class: "chk", id: "impConvert", onchange: e => { opt.convert = e.target.checked; } }),
        "Convert the FLAC, WAV… files to my download format (AAC or MP3, for older players like iPods)") : null,
      h("label", { class: "row note imp-opt" }, keep, "Keep the tags these files already have (only fill in what's missing)"),
      h("p", { class: "note" }, `Your folder isn't changed: songs are copied in and matched on MusicBrainz (album, year, genre, sound). Tagging takes ${eta(r.minutes)}; it shows in Activity.`),
      h("div", { class: "row", style: "margin-top:10px" },
        h("button", { class: "btn primary", type: "button", id: "startImport", onclick: () => {
          close(); startDownload({ kind: "import", token: r.token, better: opt.better, covers: opt.covers, convert: opt.convert }); } }, "Import"),
        h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
  }

