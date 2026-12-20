// Preferences.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, ADDONS, IN_APP, L, START_PAGES, addonOn, apiReady, applyAddons, errText, h, head, icon, plural, setStartPage, setTheme,
    prefGet, prefSet, sheet, startPage, theme, toast } from "./core.js";
  import { go } from "./router.js";
  import { BX, builderData } from "./soundmap.js";
  import { wallAcrossSelect, wallShowSelect, wallSpeedSelect } from "./albums.js";
  import { unlockSongs } from "./editor.js";
  import { showByHand } from "./songs.js";
  import { watchRefile } from "./genres.js";
  import { later } from "./get-music.js";
  import { startDownload } from "./downloads.js";
  import { MATCHING } from "./folders.js";
  import { HEAR_PREF, hearStop, playIn, setPlayIn } from "./play.js";
  // ---------- preferences ----------
  export const prefsState = { format: "aac", layout: "flat", pause: 10, square_art: true, file_art_size: "500", replaygain: false, sound_listen: true, source: "album", family: "sound" };
  // In the app, settings are read from and saved to settings.json through Python (appsettings.py)
  function viewPrefsApp() {
    return later(apiReady.then(() => window.pywebview.api.get_settings()), prefsPage, "Loading your preferences…");
  }
  function themeSeg(onPick) {
    return h("div", { class: "seg", role: "group", "aria-label": "Theme" }, ["dark", "light", "system"].map(t => h("button", { type: "button",
      "aria-pressed": String(theme === t),
      onclick: e => { const btn = e.currentTarget; setTheme(t);
        [...btn.parentNode.children].forEach(b => b.setAttribute("aria-pressed", String(b === btn))); onPick && onPick(t); } }, t[0].toUpperCase() + t.slice(1))));
  }
  function startSelect(onPick) {
    return h("select", { class: "select", id: "startPage", "aria-label": "Start page", onchange: e => { setStartPage(e.target.value); onPick && onPick(e.target.value); } },
      Object.entries(START_PAGES).map(([v, t]) => h("option", { value: v, selected: v === startPage }, t)));
  }
  // Preferences > Updates (updates.py): yt-dlp and Deno update themselves once a day when that's on,
  // never during a download; a newer phoenixmp3 release is only pointed to, with a link to its page.
  function updatesGroup(pref) {
    const card = h("div", { class: "card", id: "updatesCard" }, pref("Updates", "Checking…", null));
    const when = t => t ? new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "not yet";
    const load = () => apiReady.then(() => window.pywebview.api.update_status())
      .then(draw, e => card.replaceChildren(pref("Updates", `Couldn't read them (${errText(e)})`, null)));
    function tool(st, key, name, desc) {
      const t = st[key];
      const btn = t.newer ? h("button", { class: "btn primary small", type: "button", id: `update-${key}`, disabled: st.installing,
        onclick: e => {
          const b = e.currentTarget; b.disabled = true; b.textContent = "Updating…";
          window.pywebview.api.install_update(key).then(n => { toast(`${name} updated to ${n[key].have}`); draw(n); },
            err => { toast(`Couldn't update ${name} (${errText(err)})`); load(); });
        } }, `Update to ${t.latest}`) : null;
      return pref(name, desc, h("div", { class: "row" },
        h("span", { class: "note" }, !t.have ? "not found" : t.newer ? t.have : `${t.have} · up to date`), btn));
    }
    function draw(st) {
      const app = st.app;
      const auto = h("input", { type: "checkbox", id: "autoUpdate", role: "switch", checked: st.auto,
        onchange: e => window.pywebview.api.set_auto_update(e.target.checked).then(() => toast("Saved"), err => { e.target.checked = !e.target.checked; toast(`Couldn't save (${errText(err)})`); }) });
      const checkBtn = h("button", { class: "btn small", type: "button", id: "checkUpdates", onclick: e => {
        e.currentTarget.disabled = true; e.currentTarget.textContent = "Checking…";
        window.pywebview.api.check_updates().then(n => { draw(n); toast(n.error ? "Couldn't reach GitHub" : "Checked"); }, err => { toast(`Couldn't check (${errText(err)})`); load(); });
      } }, "Check Now");
      card.replaceChildren(
        tagged(tool(st, "ytdlp", "yt-dlp", "Downloads from YouTube. When YouTube changes something, a newer yt-dlp is what gets downloads working again."), "downloads"),
        tagged(tool(st, "deno", "Deno", "Helps yt-dlp get past YouTube's checks."), "downloads"),
        pref("phoenixmp3", app.have ? "This app. New versions are on its GitHub page." : "This is a working copy, not a release, so it isn't checked for new versions.",
          h("div", { class: "row" }, h("span", { class: "note" }, !app.have ? "" : app.newer ? `${app.have} · ${app.latest} is out` : `${app.have} · up to date`),
            app.newer ? h("button", { class: "btn primary small", type: "button", onclick: () => window.pywebview.api.open_release_page()
              .catch(e => toast(`Couldn't open it (${errText(e)})`)) }, "Download") : null)),
        pref("Update automatically", "Once a day, yt-dlp and Deno are updated when there's a new version. Never during a download.",
          h("label", { class: "switch" }, auto, h("span", {}))),
        pref("Last checked", st.error ? "Couldn't reach GitHub last time; it tries again tomorrow, or now with Check Now." : when(st.checked), checkBtn));
    }
    load();
    return prefGroup("pf-updates", "Updates", null, card);
  }
  // One Preferences section: a heading, an optional line saying what the section covers, and its card
  const tagged = (el, addon) => { el.dataset.addon = addon; return el; };   // hidden while that add-on is off (base.css)
  // Preferences > Add-ons (pipeline/addons.py): switch parts of the app off. Off hides their pages and buttons and skips
  // their steps; nothing is deleted, and on again is instant. Search and Synced Playlists sit under Downloads.
  const ADDON_TEXT = {
    downloads: "YouTube, Spotify and Apple Music links, Look Again, and keeping yt-dlp up to date. Off: Get Music is hidden; importing and scanning your own music still work.",
    search: "Get Music's search, Browse by Genre, and MusicBrainz artist and album pages to download from.",
    synced: "Playlists from YouTube, Spotify and Apple Music that you keep up to date here. Their playlist files stay in your music folder.",
    sound: "Measures how each song sounds after downloads and imports, for Explore, artists' sound and the Playlist Builder's suggestions. Off: new songs aren't measured (no Explore); what was measured stays.",
  };
  function addonsGroup(pref, save) {   // save({addon_x: bool}) -> Promise; the mockup's just says Saved
    const boxes = {};
    const sync = () => Object.entries(boxes).forEach(([n, b]) => { const parent = ADDONS[n][0]; if (parent) b.disabled = !addonOn(parent); });
    const rows = Object.entries(ADDONS).map(([n, [parent, name]]) => {
      const key = "addon_" + n;
      const box = boxes[n] = h("input", { type: "checkbox", id: key, role: "switch", checked: !L || !L.settings || L.settings[key] !== false,
        onchange: e => { const v = e.target.checked;
          save({ [key]: v }).then(() => { if (L) { L.settings = { ...(L.settings || {}), [key]: v }; } applyAddons(); sync(); }, () => { e.target.checked = !v; }); } });
      const row = pref(name, ADDON_TEXT[n], h("label", { class: "switch" }, box, h("span", {})));
      if (parent) row.classList.add("pref-sub");
      return row;
    });
    sync();
    return prefGroup("pf-addons", "Add-ons", "Parts of phoenixmp3 you can switch off if you don't use them. Your library, folders, matching, covers, editing and your own playlists are always on.", ...rows);
  }
  // Preferences > Playing (js/play.js): the built-in player or the usual one, and hover to hear. save(where) -> Promise
  function playingGroup(pref, save) {
    const where = h("div", { class: "seg", role: "group", "aria-label": "Play songs in", id: "playIn" }, [["app", "phoenixmp3"], ["usual", "Your usual player"]].map(([v, t]) =>
      h("button", { type: "button", "aria-pressed": String(playIn === v), onclick: e => { const btn = e.currentTarget;
        save(v).then(() => { setPlayIn(v); [...btn.parentNode.children].forEach(b => b.setAttribute("aria-pressed", String(b === btn))); hearRow.hidden = v !== "app"; }, () => {}); } }, t)));
    const hear = h("input", { type: "checkbox", id: "hoverHear", role: "switch", checked: prefGet(HEAR_PREF, "1") !== "0",
      onchange: e => { prefSet(HEAR_PREF, e.target.checked ? "1" : "0"); if (!e.target.checked) hearStop(); toast("Saved"); } });
    const hearRow = pref("Hover to hear", "Rest the pointer on a song in Explore or the Playlist Builder to hear its liveliest part. The speaker button on each map switches it too.",
      h("label", { class: "switch" }, hear, h("span", {})));
    hearRow.hidden = playIn !== "app";
    return prefGroup("pf-play", "Playing", null,
      pref("Play songs in", "phoenixmp3 plays them here, with a bar at the bottom of the window. Your usual player is whatever Windows opens music files with (VLC, Media Player…).", where),
      hearRow);
  }
  function prefGroup(id, title, desc, ...rows) {
    const card = rows.length === 1 && rows[0] && rows[0].classList && rows[0].classList.contains("card") ? rows[0] : h("div", { class: "card" }, rows);
    return h("section", { class: "group", id, "aria-labelledby": id + "-h" }, h("h3", { id: id + "-h" }, title), desc ? h("p", { class: "gdesc" }, desc) : null, card);
  }
  // The row of section links at the top of Preferences; it stays in view and marks the section you're in
  function prefJump(sections) {
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mark = id => btns.forEach(b => b.setAttribute("aria-current", String(b.dataset.for === id)));
    let pickedUntil = 0;   // a clicked section stays marked while the page scrolls to it (the last ones can't reach the top)
    const btns = sections.map(([id, t]) => h("button", { type: "button", "data-for": id, "data-addon": id === "pf-dl" ? "downloads" : null,
      onclick: () => { const el = document.getElementById(id); if (!el) return;
        mark(id); pickedUntil = performance.now() + JUMP_SETTLE_MS; el.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" }); } }, t));
    const bar = h("nav", { class: "pf-jump", "aria-label": "Preferences sections" }, btns);
    const io = new IntersectionObserver(entries => {
      if (!bar.isConnected) { io.disconnect(); return; }
      if (performance.now() < pickedUntil) return;
      const seen = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (seen) mark(seen.target.id);
    }, { rootMargin: "-90px 0px -65% 0px" });
    requestAnimationFrame(() => sections.forEach(([id]) => { const el = document.getElementById(id); if (el) io.observe(el); }));
    return bar;
  }
  const JUMP_SETTLE_MS = 900;
  const PREF_SECTIONS = [["pf-addons", "Add-ons"], ["pf-files", "Music Files"], ["pf-app", "App"], ["pf-play", "Playing"], ["pf-dl", "Downloads"], ["pf-fix", "Matches"],
    ["pf-genres", "Genres"], ["pf-folders", "Folders"], ["pf-look", "Appearance"], ["pf-updates", "Updates"], ["pf-about", "About"]];
  function soundStatus() {   // "640 of 670 measured", once the map is read
    const out = h("span", { class: "note", id: "soundStatus" }, "…");
    builderData().then(() => { out.textContent = BX.total ? (BX.measured >= BX.total ? `All ${BX.total.toLocaleString()} measured` : `${BX.measured.toLocaleString()} of ${BX.total.toLocaleString()} measured`)
      + (BX.heard ? `, ${BX.heard >= BX.total ? "all" : BX.heard.toLocaleString()} heard` : "") : "No songs yet"; },
      () => { out.textContent = "Not available"; });
    return out;
  }
  // Preferences > Listen Again: sound_measuring.step --upgrade as a "sound" job, for songs heard by an older
  // listening version (an app update; downloads only hear new songs). Never greyed out: with none left it
  // offers to listen to every song again. Needs "Listen for vocals and instruments" on.
  function listenAgain() {
    const note = h("span", { class: "note", id: "heardCount" }, "…");
    const btn = h("button", { class: "btn", type: "button", id: "listenAgain" }, icon("refresh"), "Listen Again");
    const listening = () => { const on = $("sndListen"); return !on || on.checked; };
    const everySheet = total => {
      const close = sheet("Listen to every song again", h("h3", {}, `Listen to ${plural(total, "song")} again?`),
        h("p", { class: "note", style: "margin-top:6px" }, "Every song is heard again from start to end, on your computer. Nothing in your files changes."),
        h("p", { class: "note" }, `That takes about ${plural(Math.max(1, Math.round(total * 1.2 / 60)), "minute")}. You can stop it in Activity and carry on later.`),
        h("div", { class: "row", style: "margin-top:10px" },
          h("button", { class: "btn primary", type: "button", id: "confirmListenAll", onclick: () => { close(); startDownload({ kind: "sound", all: true }); } }, "Listen Again"),
          h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    };
    const listenNow = c => {
      const remeasure = c && c.measure_old > 0;   // tempo, energy, shape measured the old way: a plain Listen Again does them
      if (!listening()) { toast("Turn on Listen for vocals and instruments first"); return; }
      if (c && c.total && !c.older && !c.never && !remeasure) everySheet(c.total); else startDownload({ kind: "sound" });
    };
    btn.onclick = () => listenNow(null);
    apiReady.then(() => window.pywebview.api.sound_counts()).then(c => {
      const waiting = c.older + c.never + (c.measure_old || 0);
      note.textContent = !c.total ? "No songs yet" : c.older ? `${plural(c.older, "song")} heard the old way`
        : c.never ? `${plural(c.never, "song")} not heard yet`
        : c.measure_old ? `${plural(c.measure_old, "song")} to measure again (tempo, energy, shape)` : "Every song heard";
      btn.lastChild.textContent = waiting || !c.total ? "Listen Again" : "Listen to Every Song Again…";
      btn.onclick = () => listenNow(c);
    }, e => { note.textContent = `Couldn't count them (${errText(e)})`; });
    return h("div", { class: "row" }, note, btn);
  }
  // Preferences > Songs without a match: identify.py --library as a "rematch" job. Never greyed out: with
  // nothing unmatched it offers to check every song again with the current rules.
  function matchCheck() {
    const note = h("span", { class: "note", id: "matchCount" }, "…");
    const btn = h("button", { class: "btn", type: "button", id: "matchCheck", disabled: true }, icon("refresh"), "Check");
    const all = h("button", { class: "btn ghost small", type: "button", id: "matchAll", disabled: true }, "Check All…");
    apiReady.then(() => window.pywebview.api.match_counts()).then(c => {
      note.textContent = c.unmatched ? `${plural(c.unmatched, "song")} unmatched` : "Every song has a match";
      btn.lastChild.textContent = c.unmatched ? `Check ${plural(c.unmatched, "Unmatched Song")}` : "Check Songs";
      btn.disabled = all.disabled = false;
      btn.onclick = () => c.unmatched ? startDownload({ kind: "rematch", every: false, redo_edited: false }) : checkAllSheet(c);
      all.onclick = () => checkAllSheet(c);
    }, e => { note.textContent = `Couldn't count them (${errText(e)})`; btn.disabled = all.disabled = false;
      btn.onclick = () => startDownload({ kind: "rematch", every: false, redo_edited: false }); all.onclick = () => checkAllSheet(null); });
    return h("div", { class: "row" }, note, btn, all);
  }
  // Preferences > Set by hand: how many songs have locked fields, a way to see them and to unlock them all
  function handEdits() {
    const songs = L.songs.filter(s => s.lk && s.lk.length);
    const show = h("button", { class: "btn", type: "button", id: "showByHand", onclick: showByHand }, icon("list"), "Show Them");
    if (!songs.length) return h("div", { class: "row" }, h("span", { class: "note", id: "byHandCount" }, "No song has fields set by hand"));
    const all = h("button", { class: "btn ghost small", type: "button", id: "unlockAllHand", onclick: () => {
      const close = sheet("Unlock everything", h("h3", {}, `Unlock ${plural(songs.length, "song")}?`),
        h("p", { class: "note", style: "margin-top:6px" }, "Every field you set by hand (and every tag kept from imported music) goes back to automatic: phoenixmp3 looks the songs up on MusicBrainz again and fills in their titles, albums, genres and covers its own way."),
        h("p", { class: "note" }, `That takes about ${plural(Math.max(1, Math.round(songs.length * 3 / 60)), "minute")}. To unlock only some songs, edit them instead and click their locks.`),
        h("div", { class: "row", style: "margin-top:10px" },
          h("button", { class: "btn primary", type: "button", id: "confirmUnlockAll", onclick: () => { close(); unlockSongs(songs, ["all"]); } }, "Unlock All"),
          h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
    } }, icon("unlock"), "Unlock All…");
    return h("div", { class: "row" }, h("span", { class: "note", id: "byHandCount" }, `${plural(songs.length, "song")} with fields set by hand`), show, all);
  }
  function checkAllSheet(c) {
    const n = c ? c.total : 0;
    const mins = Math.max(1, Math.round(n * 3 / 60));
    const redo = h("input", { type: "checkbox", id: "matchRedo" });
    const close = sheet("Check all songs", h("h3", {}, c && !c.unmatched ? `Every song has a match. Check all ${n.toLocaleString()} again?` : `Check all ${n ? n.toLocaleString() + " " : ""}songs again?`),
      h("p", { class: "note", style: "margin-top:6px" }, `Each song is looked up on MusicBrainz again${n ? `, which takes about ${mins < 60 ? plural(mins, "minute") : plural(Math.round(mins / 6) / 10, "hour")}` : ""}. You can keep using the app meanwhile, but not download.`),
      h("p", { class: "note" }, "Songs keep their recording; their album, edition, track number and credits are worked out again with the current rules, and unmatched songs are looked for again. Songs whose tags you changed in another program are left as they are."),
      h("label", { class: "row", style: "margin-top:8px;gap:8px" }, redo, "Also redo songs I changed in another program"),
      h("div", { class: "row", style: "margin-top:10px" },
        h("button", { class: "btn primary", type: "button", id: "confirmMatchAll", onclick: () => {
          close(); startDownload({ kind: "rematch", every: true, redo_edited: redo.checked }); } }, "Check All"),
        h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel")));
  }
  function lastfmKey(s, save) {   // Preferences > Genres: the user's own Last.fm (Pro) API key
    const input = h("input", { class: "select", id: "lastfmKey", type: "password", autocomplete: "off", spellcheck: "false",
      value: s.lastfm_key || "", placeholder: "32-character API key", "aria-label": "Last.fm API key", style: "width:250px" });
    const said = h("span", { class: "note", id: "lastfmSaid" }, s.lastfm_key ? "Saved" : "");
    const check = () => { said.textContent = "Checking…";
      return window.pywebview.api.check_lastfm().then(why => { said.textContent = why ? `Last.fm said no: ${why}` : "Works: Last.fm answers this key"; }); };
    return h("div", { class: "row" }, input,
      h("button", { class: "btn", type: "button", id: "lastfmSave", onclick: () => save({ lastfm_key: input.value.trim() })
        .then(() => input.value.trim() ? check() : (said.textContent = "Removed"), () => {}) }, "Save"), said);
  }
  function prefsPage(r) {
    const s = { ...r.settings };
    const save = changes => window.pywebview.api.save_settings(changes)
      .then(n => { Object.assign(s, n.settings); toast("Saved"); return n; }, e => { toast(`Couldn't save (${errText(e)})`); throw e; });
    const pref = (title, desc, control) => h("div", { class: "pref" }, h("div", {}, h("b", {}, title), h("small", {}, desc)), control);
    // opts: {value: text}, or [[value, text], ...] for numbers (an object would sort them and make them text)
    const seg = (key, opts, after) => h("div", { class: "seg", role: "group", "aria-label": key }, (Array.isArray(opts) ? opts : Object.entries(opts)).map(([v, t]) => h("button", {
      type: "button", "aria-pressed": String(s[key] === v),
      onclick: e => { const btn = e.currentTarget; save({ [key]: v }).then(() => { [...btn.parentNode.children].forEach(b => b.setAttribute("aria-pressed", String(b === btn))); after && after(); }, () => {}); } }, t)));
    const sw = (key, id, after) => {
      const input = h("input", { type: "checkbox", id, role: "switch", checked: s[key],
        onchange: e => { const v = e.target.checked; save({ [key]: v }).then(() => after && after(), () => { e.target.checked = !v; }); } });
      return h("label", { class: "switch" }, input, h("span", {}));
    };
    const pauseText = v => v ? `about ${Math.round(v * 1.5)} s` : "no wait";
    const pauseOut = h("span", { class: "note", style: "width:70px" }, pauseText(s.pause));
    const confirmRow = h("div", { class: "pref", hidden: true },
      h("div", {}, h("b", {}, "Re-file every song?"), h("small", {}, "Songs whose genre you set by hand keep it. Nothing downloads; it uses saved tags, and looks up songs that have none yet.")),
      h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => confirmRow.hidden = true }, "Cancel"),
        h("button", { class: "btn primary", type: "button", id: "refileNow", onclick: () => { confirmRow.hidden = true;
          window.pywebview.api.refile_library().then(() => { toast("Re-filing genres…"); watchRefile(); }, e => toast(`Couldn't start it (${errText(e)})`)); } }, "Re-file")));
    const mainMatching = (s.matching && s.matching[""]) || "fill";
    const extraFolders = (s.extra_folders || []).length;
    return h("div", {}, head("Preferences", "Changes save as soon as you make them"),
      h("div", { class: "prefs" },
        prefJump(PREF_SECTIONS),
        addonsGroup(pref, save),
        prefGroup("pf-files", "Written to your music files",
          "Everything here goes into each song file, so it decides how much space your music takes and what other players and devices show. It applies to songs you download or import from now on.",
          pref("Format", "AAC (.m4a) keeps YouTube's audio as it is and is the smallest. MP3 (about 245 kbps) plays on everything, car stereos included, and takes about twice as much space.", seg("format", { aac: "AAC", mp3: "MP3" })),
          pref("Cover size in files", "The cover copied into each song's file. Small suits older players (iPods, Rockbox, SanDisk) and saves space; Large suits phones, car screens and Plex. The app always shows its own sharp copy.",
            seg("file_art_size", [[300, "Small 300"], [500, "Medium 500"], [1000, "Large 1000"]], () => toast("New songs get covers this size. Your other songs' files change when you update them.",
              { label: "Update Files", run: () => startDownload({ kind: "covers", files_only: true }) }))),
          pref("Square cover art", "Crops YouTube's widescreen thumbnails to square.", sw("square_art", "sqArt")),
          pref("Even out loudness", "ReplayGain tags (and iTunes Sound Check), so songs play at the same volume. Tagging gets a bit slower.", sw("replaygain", "rg")),
          pref("Tags in music you add yourself", "Music you put in your folders yourself is only written to when its folder's matching allows it: Off leaves those files alone, Fill gaps and Full write tags into them. Downloads are always tagged.",
            h("div", { class: "row" }, h("span", { class: "note", id: "prefMatching" }, `Main folder: ${MATCHING[mainMatching] ? MATCHING[mainMatching][0] : mainMatching}`
              + (extraFolders ? ` · ${plural(extraFolders, "more folder")}` : "")),
              h("button", { class: "btn small", type: "button", id: "prefMatchingGo", onclick: () => go("folder") }, "Change…")))),
        prefGroup("pf-app", "Kept by the app",
          "Stored by phoenixmp3 in its library and in a hidden folder inside your music folder. Your music files don't change.",
          pref("Cover size in the app", "The covers phoenixmp3 shows. Original size can be several MB an album. "
            + "Same as files is only recommended if you're trying to keep the app tiny: big covers will look soft.",
            seg("art_keep", [[1200, "Up to 1200 px"], [0, "Original size"], [-1, "Same as files"]], () => toast("New covers are kept at this size. Covers you already have change when you find better covers.",
              { label: "Find Better Covers", run: () => startDownload({ kind: "covers" }) }))),
          pref("Better covers", "Looks for a bigger cover for every album (your files' own art first, then the Cover Art Archive and YouTube), shows it sharp here and updates each file's cover to the file size above. "
            + "It asks the Cover Art Archive one album a second, so a big library takes a while.",
            h("button", { class: "btn", type: "button", id: "getCovers", onclick: () => startDownload({ kind: "covers" }) }, icon("refresh"), "Find Better Covers")),
          tagged(pref("Sound for Explore and the builder", "How each song sounds (energy, mood, tempo) is measured after each download or import, every new song at once.", soundStatus()), "sound"),
          tagged(pref("Listen for vocals and instruments", "Also hears whether a song has singing or rapping, acoustic or electronic instruments, and a dance beat, "
            + "for the builder's moods and Explore. Done on your computer after downloads and imports, about a second a song. "
            + "Off: new songs skip it; what was already heard stays.", sw("sound_listen", "sndListen")), "sound"),
          tagged(pref("Listen again", "After an update that listens more closely, songs you already have are heard again only when you ask, "
            + "so your next download isn't held up. Each song is heard from start to end.", listenAgain()), "sound")),
        playingGroup(pref, where => window.pywebview.api.set_play_in(where).then(() => toast("Saved"), e => { toast(`Couldn't save it (${errText(e)})`); throw e; })),
        tagged(prefGroup("pf-dl", "Downloading", "How phoenixmp3 gets music from YouTube.",
          pref("Pause between songs", "A wait after each song avoids blocking. With no wait, YouTube can start refusing downloads after 50 or so songs.",
            h("div", { class: "range" }, h("input", { type: "range", id: "pause", min: 0, max: 30, value: s.pause, "aria-label": "Seconds between songs",
              oninput: e => { pauseOut.textContent = pauseText(+e.target.value); }, onchange: e => save({ pause: +e.target.value }).catch(() => {}) }), pauseOut))), "downloads"),
        prefGroup("pf-fix", "Fixing matches", "Songs MusicBrainz couldn't match, and the fields you've set yourself.",
          pref("Songs without a match", "Songs MusicBrainz couldn't match keep YouTube's tags. Downloads already ask again when MusicBrainz didn't answer; this checks them all now.", matchCheck()),
          pref("Set by hand", "Fields you change in Edit (the pencil on a song's row, or Edit on an album) stay as you set them, and so do the tags of music you imported. Unlock them and phoenixmp3 works them out again.", handEdits())),
        prefGroup("pf-genres", "Genres", null,
          pref("Genre settings", "Which genres to use, where tags come from and how sub-genres group are set in the Genres tab, which shows how many songs a change moves.",
            h("button", { class: "btn", type: "button", onclick: () => go("genres") }, icon("chart"), "Open Genres")),
          pref("Re-file my library", "Apply the genre settings in use to songs you already have.", h("button", { class: "btn", type: "button", onclick: () => confirmRow.hidden = false }, icon("refresh"), "Re-file…")),
          confirmRow,
          pref("Last.fm key (optional)", "Genres come from MusicBrainz, Discogs and Wikidata. Since December 2026 Last.fm only answers apps with a paid Last.fm Pro "
            + "account's key: if you have Pro, make an API key on last.fm/api and paste it here, and Last.fm is used first again (genres, search order, artist bios).",
            lastfmKey(s, save))),
        prefGroup("pf-folders", "Music folders", null,
          pref("Music folders", "Where your music lives, where downloads go and how they're named, matching, importing a folder and backups have their own page.",
            h("div", { class: "row" }, h("button", { class: "btn", type: "button", id: "manageFolder", onclick: () => go("folder") }, icon("folder"), "Open Music Folders")))),
        prefGroup("pf-look", "Appearance", null,
          pref("Theme", "Dark unless you pick another. System follows Windows.", themeSeg(t => window.pywebview.api.set_theme(t).catch(e => toast(`Couldn't save the theme (${errText(e)})`)))),
          pref("Start page", "The page phoenixmp3 opens on, and where the logo takes you.", startSelect(p => window.pywebview.api.set_start_page(p)
            .then(() => toast("Saved"), e => toast(`Couldn't save the start page (${errText(e)})`)))),
          pref("Wall Show", "Left alone on the Albums colour wall, the wall fills the window and slowly drifts. Albums' Wall Show button starts it any time. Fewer covers across means bigger covers.",
            h("div", { class: "row" },
              wallShowSelect(m => window.pywebview.api.set_wall_show(m).then(() => toast("Saved"), e => toast(`Couldn't save the Wall Show time (${errText(e)})`))),
              wallAcrossSelect(n => window.pywebview.api.set_wall_across(n).then(() => toast("Saved"), e => toast(`Couldn't save the Wall Show size (${errText(e)})`))),
              wallSpeedSelect(v => window.pywebview.api.set_wall_speed(v).then(() => toast("Saved"), e => toast(`Couldn't save the Wall Show speed (${errText(e)})`)))))),
        updatesGroup(pref),
        prefGroup("pf-about", "About", null,
          pref("phoenixmp3", "How it works, and the free open source tools it's built on.", h("div", { class: "row" },
            ...[["readme", "Read Me"], ["notices", "Licences"]].map(([doc, text]) => h("button", { class: "btn", type: "button",
              onclick: () => window.pywebview.api.open_doc(doc).catch(e => toast(`Couldn't open it (${errText(e)})`)) }, text)))))));
  }

  export function viewPrefs() {
    if (IN_APP) return viewPrefsApp();
    const s = prefsState;
    const seg = (key, opts) => h("div", { class: "seg", role: "group" }, Object.entries(opts).map(([v, t]) => h("button", { type: "button", "aria-pressed": String(s[key] === v),
      onclick: e => { s[key] = v; [...e.target.parentNode.children].forEach(b => b.setAttribute("aria-pressed", String(b === e.target))); saved(); } }, t)));
    const sw = (key, id) => h("label", { class: "switch" }, h("input", { type: "checkbox", id, checked: s[key], role: "switch", onchange: e => { s[key] = e.target.checked; saved(); } }), h("span", {}));
    const pref = (title, desc, control) => h("div", { class: "pref" }, h("div", {}, h("b", {}, title), h("small", {}, desc)), control);
    const pauseOut = h("span", { class: "note", style: "width:40px" }, s.pause + " s");
    const confirmRow = h("div", { class: "pref", hidden: true },
      h("div", {}, h("b", {}, "Re-file every song?"), h("small", {}, "Songs whose genre you set by hand keep it. Nothing downloads; it uses saved tags.")),
      h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => confirmRow.hidden = true }, "Cancel"),
        h("button", { class: "btn primary", type: "button", onclick: () => { confirmRow.hidden = true; toast("Would re-file genres for your whole library"); } }, "Re-file")));
    function saved() { toast("Saved"); }
    // the mockup (no Python): same sections and order as prefsPage, fewer rows, nothing really saved
    const sections = PREF_SECTIONS.filter(([id]) => id !== "pf-updates");
    return h("div", {}, head("Preferences", "Changes save as soon as you make them"),
      h("div", { class: "prefs" },
        prefJump(sections),
        addonsGroup(pref, () => { saved(); return Promise.resolve(); }),
        prefGroup("pf-files", "Written to your music files",
          "Everything here goes into each song file, so it decides how much space your music takes and what other players and devices show.",
          pref("Format", "AAC (.m4a) is the smallest. MP3 plays everywhere and takes about twice as much space.", seg("format", { aac: "AAC", mp3: "MP3" })),
          pref("Cover size in files", "Small for older players, Large for phones and Plex. The app shows its own sharp copy.",
            seg("file_art_size", { 300: "Small 300", 500: "Medium 500", 1000: "Large 1000" })),
          pref("Square cover art", "Crops YouTube's wide thumbnails to square.", sw("square_art", "sqArt")),
          pref("Even out loudness", "ReplayGain, so songs play at the same volume.", sw("replaygain", "rg")),
          pref("Tags in music you add yourself", "Off leaves your own files alone; Fill gaps and Full write tags into them. Downloads are always tagged.",
            h("div", { class: "row" }, h("span", { class: "note" }, "Main folder: Fill gaps"), h("button", { class: "btn small", type: "button", onclick: () => go("folder") }, "Change…")))),
        prefGroup("pf-app", "Kept by the app", "Stored by phoenixmp3 only. Your music files don't change.",
          pref("Better covers", "A bigger cover for every album, shown sharp here.", h("button", { class: "btn", type: "button",
            onclick: () => toast("Would look for better covers") }, icon("refresh"), "Find Better Covers")),
          pref("Listen for vocals and instruments", "Hears singing, rapping, acoustic or electronic instruments and a dance beat, on your computer.", sw("sound_listen", "sndListen"))),
        playingGroup(pref, () => { saved(); return Promise.resolve(); }),
        prefGroup("pf-dl", "Downloading", "How phoenixmp3 gets music from YouTube.",
          pref("Pause between songs", "A wait after each song avoids blocking.", h("div", { class: "range" },
            h("input", { type: "range", id: "pause", min: 0, max: 30, value: s.pause, "aria-label": "Seconds between songs", oninput: e => { s.pause = +e.target.value; pauseOut.textContent = s.pause + " s"; }, onchange: saved }), pauseOut))),
        prefGroup("pf-fix", "Fixing matches", "Songs MusicBrainz couldn't match, and the fields you've set yourself.",
          pref("Songs without a match", "Looks every unmatched song up again.", h("button", { class: "btn", type: "button", onclick: () => toast("Would check unmatched songs") }, icon("refresh"), "Check Songs"))),
        prefGroup("pf-genres", "Genres", null,
          pref("Look up tags by", "Album keeps every song on an album together.", seg("source", { track: "Song", album: "Album", artist: "Artist" })),
          pref("Group sub-genres by", "Music history puts dream pop under Rock; Sounds like puts it under Pop.", seg("family", { history: "Music history", sound: "Sounds like" })),
          pref("Genre list", "Switch genres on or off and drag styles around, right in the Genres tab.", h("button", { class: "btn", type: "button", onclick: () => go("genres") }, icon("chart"), "Open Genres")),
          pref("Re-file my library", "Apply these genre settings to songs you already have.", h("button", { class: "btn", type: "button", onclick: () => confirmRow.hidden = false }, icon("refresh"), "Re-file…")),
          confirmRow),
        prefGroup("pf-folders", "Music folders", null,
          pref("Music folders", "Where your music lives, where downloads go and how they're named, and backups have their own page.",
            h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => go("folder") }, icon("folder"), "Open Music Folders")))),
        prefGroup("pf-look", "Appearance", null,
          pref("Theme", "Dark unless you pick another. System follows Windows.", themeSeg()),
          pref("Start page", "The page phoenixmp3 opens on, and where the logo takes you.", startSelect(saved)),
          pref("Wall Show", "Left alone on the Albums colour wall, the wall fills the window and slowly drifts. Albums' Wall Show button starts it any time. Fewer covers across means bigger covers.",
            h("div", { class: "row" }, wallShowSelect(saved), wallAcrossSelect(saved), wallSpeedSelect(saved)))),
        prefGroup("pf-about", "About", null,
          pref("phoenixmp3", "How it works, and the free open source tools it's built on.", h("span", { class: "note" }, "In the app: Read Me and Licences")))));
  }

