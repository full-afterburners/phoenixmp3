// Edit Metadata: the edit sheet, covers, Re-file Genre, Wrong song?/Wrong album?, selection and row buttons.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, L, apiReady, cover, errText, h, icon, mins, norm, plural, sheet, toast } from "./core.js";
  import { songsMenu } from "./playlist-menu.js";
  import { delBtn, deleteSongs } from "./albums.js";
  import { playSongs } from "./play.js";
  import { dlLcd, setDl, watchDownload } from "./downloads.js";
  import { prefsState } from "./preferences.js";
  // ---------- Edit Metadata: one sheet for a song, a selection or a whole album (tageditor.py) ----------
  // A field you change is written into the file and set by hand (locked), so no download, re-check or
  // genre re-file changes it again. Each lock is a button: click it and that field goes back to
  // automatic when you save (the pipeline works it out again). Saves run as "edit" / "auto" jobs, so they
  // wait behind a running download instead of being refused.
  const EDIT_FIELDS = [   // span: grid columns of 6; one: only when editing a single song
    { k: "title", label: "Title", span: 6, one: true },
    { k: "artist", label: "Artist", span: 3 },
    { k: "albumartist", label: "Album artist", span: 3 },
    { k: "album", label: "Album", span: 6 },
    { k: "year", label: "Year", span: 2, num: true },
    { k: "track", label: "Track", span: 1, num: true, one: true },
    { k: "tracktotal", label: "of", span: 1, num: true },
    { k: "disc", label: "Disc", span: 2, num: true },
    { k: "genre", label: "Genre", span: 6 },
  ];
  const LOCK_LABEL = { title: "title", artist: "artist", album: "album", albumartist: "album artist", year: "year",
    track: "track", tracktotal: "track count", disc: "disc", genre: "genre", cover: "cover" };
  const lockList = ks => ks.map(k => LOCK_LABEL[k] || k).join(", ");
  function songDetails(songs) {   // the sheet's fields for these songs: from Python, or the library data in the mockup
    if (IN_APP) return apiReady.then(() => window.pywebview.api.song_details(songs.map(s => s.id)));
    return Promise.resolve(songs.map(s => ({ id: s.id, title: s.t, artist: s.a, albumartist: L.albums[s.alb]?.artist || s.a, album: s.al,
      year: s.y || 0, track: s.n || 0, tracktotal: L.albums[s.alb]?.total || 0, disc: 1, genre: s.g || "", file: s.f, locked: s.lk || [], status: "", mb_releasegroupid: s.rg || "" })));
  }
  export function startEdit(job, what) {   // an edit or back-to-automatic job; downloadEnded() reports it and offers Undo
    if (!IN_APP) { toast(`Would save ${what} (mockup)`); return Promise.resolve(); }
    return apiReady.then(() => window.pywebview.api.start_download(job)).then(st => {
      setDl(st); dlLcd(); watchDownload();
      toast(st.queued ? `${what[0].toUpperCase() + what.slice(1)}: saved when the running download finishes` : `Saving ${what}…`);
    }, e => toast(`Couldn't save ${what} (${errText(e)})`));
  }
  export function unlockSongs(songs, fields, what) {   // back to automatic: the pipeline works those fields out again
    return startEdit({ kind: "auto", request: { ids: songs.map(s => s.id), fields } }, what || `${plural(songs.length, "song")} back to automatic`);
  }
  export function openEditor(songs, opts = {}) {
    if (!songs.length) return;
    const close = sheet("Edit", h("p", { class: "note" }, "Reading the songs…"));
    songDetails(songs).then(rows => { close(); if (rows.length) editorSheet(rows, opts); else toast("Those songs aren't in the library any more"); },
      e => { close(); toast(`Couldn't open the songs (${errText(e)})`); });
  }
  function editorSheet(rows, opts) {
    const one = rows.length === 1, album = opts.album || null;
    const shared = k => { const vals = new Set(rows.map(r => r[k] ?? "")); return vals.size === 1 ? [...vals][0] : null; };
    const lockedOn = k => rows.filter(r => (r.locked || []).includes(k)).length;
    const anyLocked = rows.some(r => (r.locked || []).length);
    const dirty = new Set(), unlock = new Set(), inputs = {}, err = h("p", { class: "err", role: "alert" });
    const fields = EDIT_FIELDS.filter(f => one || !f.one);
    const genreList = h("datalist", { id: "edGenres" }, (L.genres || []).map(g => h("option", { value: g })));
    function lockBtn(k, input) {
      const n = lockedOn(k);
      if (!n) return null;
      const say = one ? "Set by hand" : `Set by hand on ${n} of ${rows.length}`;
      const b = h("button", { type: "button", class: "ed-lock", "aria-pressed": "false", title: "Click to let phoenixmp3 work this out again when you save",
        onclick: () => {
          const on = !unlock.has(k);
          on ? unlock.add(k) : unlock.delete(k);
          b.setAttribute("aria-pressed", String(on));
          b.replaceChildren(icon(on ? "unlock" : "lock"), on ? "Automatic after saving" : say);
          if (input) { input.disabled = on; if (on) { dirty.delete(k); input.value = input.dataset.orig; } }
        } }, icon("lock"), say);
      return b;
    }
    const grid = h("div", { class: "ed-grid" }, fields.map(f => {
      const v = shared(f.k);
      const input = h("input", { id: "ed-" + f.k, type: f.num ? "number" : "text", min: f.num ? 0 : null, inputmode: f.num ? "numeric" : null,
        value: v === null ? "" : (f.num && !v ? "" : v), placeholder: v === null ? "Mixed" : (f.num ? "–" : ""), list: f.k === "genre" ? "edGenres" : null,
        "aria-label": f.label, autocomplete: "off", spellcheck: "false",
        oninput: () => { dirty.add(f.k); follow(f.k); } });
      input.dataset.orig = input.value;
      inputs[f.k] = input;
      const many = f.k === "tracktotal" && !one;   // without the Track box beside it, "of" says nothing
      return h("label", { class: "field ed-f", style: `grid-column: span ${many ? 2 : f.span}` },
        h("span", { class: "ed-lbl" }, many ? "Tracks on album" : f.label, lockBtn(f.k, input)), input);
    }));
    // The album artist follows the artist while it said the same (the pipeline sets them alike)
    const follow = k => {
      const aa = inputs.albumartist;
      if (k === "artist" && aa && !dirty.has("albumartist") && aa.dataset.orig === inputs.artist.dataset.orig && !aa.disabled) {
        aa.value = inputs.artist.value; dirty.add("albumartist"); aa.dataset.followed = "1";
      } else if (k === "albumartist") delete aa.dataset.followed;
    };
    // An album: each song's track number and title in a small grid
    const trackEdits = new Map();   // id -> {track, title}
    const tracks = album && !one ? h("div", { class: "ed-tracks" }, h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, h("th", { class: "num" }, "#"), h("th", {}, "Title"), h("th", {}, ""))),
      h("tbody", {}, [...rows].sort((a, b) => (a.disc || 1) - (b.disc || 1) || (a.track || 99) - (b.track || 99)).map(r => {
        const mark = (k, v) => { const e = trackEdits.get(r.id) || {}; e[k] = v; trackEdits.set(r.id, e); };
        return h("tr", {},
          h("td", { class: "num" }, h("input", { class: "ed-num", type: "number", min: 0, value: r.track || "", "aria-label": `Track number of ${r.title}`,
            oninput: e => mark("track", e.target.value) })),
          h("td", {}, h("input", { class: "ed-title", type: "text", value: r.title, "aria-label": `Title of track ${r.track || ""}`, spellcheck: "false",
            oninput: e => mark("title", e.target.value) })),
          h("td", { class: "ed-lockcell" }, (r.locked || []).length ? h("span", { class: "lockbadge", title: `Set by hand: ${lockList(r.locked)}` }, icon("lock")) : null));
      })))) : null;
    const coverLocked = lockedOn("cover");
    const albs = [...new Set(rows.map(r => L.songs.find(s => s.id === r.id)?.alb).filter(a => a !== undefined))];
    const coverRow = h("div", { class: "ed-cover" },
      albs.length === 1 ? cover(L.albums[albs[0]], "ed-art") : h("span", { class: "ed-art ed-art-many" }, icon("album")),
      h("div", { class: "ed-cover-txt" }, h("b", {}, "Cover"),
        h("small", {}, coverLocked ? (one ? "Set by hand" : `Set by hand on ${coverLocked} of ${rows.length}`) : albs.length > 1 ? "Each song keeps its album's cover" : "From the album")),
      h("button", { class: "btn small", type: "button", id: "edCover", onclick: () => coverSheet(rows) }, icon("album"), "Change Cover…"),
      coverLocked ? lockBtn("cover", null) : null);
    let allArmed = false;
    const allBtn = anyLocked ? h("button", { class: "btn ghost small", type: "button", id: "edUnlockAll",
      onclick: e => {
        if (!allArmed) { allArmed = true; e.currentTarget.lastChild.textContent = "Click again: every field goes back to automatic"; return; }
        close(); unlockSongs(rows, ["all"]);
      } }, icon("unlock"), one ? "Back to automatic: all fields" : `Unlock all edits on ${plural(rows.length, "song")}`) : null;
    const title = one ? `${rows[0].artist} – ${rows[0].title}` : album ? album.name
      : rows.slice(0, 2).map(r => `“${r.title}”`).join(", ") + (rows.length > 2 ? ` and ${rows.length - 2} more` : "");
    const close = sheet("Edit", h("div", { class: "tagedit" },
      h("div", { class: "ed-head" }, h("h3", {}, one ? "Edit song" : album ? "Edit album" : `Edit ${plural(rows.length, "song")}`),
        h("button", { class: "btn ghost small", type: "button", id: "edWrong", title: one ? "Pick the right song on MusicBrainz" : "Pick the right album on MusicBrainz",
          onclick: () => matchSheet(rows, one ? "song" : "album") }, icon("search"), one ? "Wrong song?" : "Wrong album?")),
      h("p", { class: "note ed-sub" }, title, one && rows[0].file ? h("span", { class: "dim" }, ` · ${rows[0].file}`) : null),
      genreList, grid, coverRow, tracks,
      h("p", { class: "note ed-help" }, icon("lock"), "Fields you change stay as you set them: no download or re-check changes them again. Click a lock to undo that."),
      err,
      h("div", { class: "row ed-actions" },
        h("button", { class: "btn primary", type: "button", id: "edSave", onclick: save }, "Save"),
        h("button", { class: "btn ghost", type: "button", id: "edCancel", onclick: () => close() }, "Cancel"),
        h("span", { class: "grow" }), allBtn)));
    function save() {
      err.textContent = "";
      const edits = {}, put = (id, k, v) => { (edits[id] = edits[id] || {})[k] = v; };
      for (const f of fields) {
        if (!dirty.has(f.k) || unlock.has(f.k)) continue;
        const raw = inputs[f.k].value.trim();
        if (!f.num && !raw && (f.k === "title" || f.k === "artist")) { err.textContent = `A song needs ${f.k === "title" ? "a title" : "an artist"}.`; inputs[f.k].focus(); return; }
        if (f.num && raw && !/^\d+$/.test(raw)) { err.textContent = `${f.label} must be a whole number.`; inputs[f.k].focus(); return; }
        rows.forEach(r => put(r.id, f.k, f.num ? +raw || 0 : raw));
      }
      for (const [id, e] of trackEdits) {
        if ("title" in e) { if (!e.title.trim()) { err.textContent = "Every song needs a title."; return; } put(id, "title", e.title.trim()); }
        if ("track" in e) put(id, "track", +e.track || 0);
      }
      // only real changes: a field typed back to what it was isn't set by hand
      const before = new Map(rows.map(r => [r.id, r]));
      Object.entries(edits).forEach(([id, e]) => { Object.keys(e).forEach(k => { const o = before.get(+id)[k]; if (String(o ?? "") === String(e[k]) || (!o && e[k] === 0)) delete e[k]; }); if (!Object.keys(e).length) delete edits[id]; });
      const n = Object.keys(edits).length;
      if (!n && !unlock.size) { close(); toast("Nothing changed"); return; }
      close();
      const done = n ? startEdit({ kind: "edit", request: { action: "fields", edits } }, `changes to ${plural(n, "song")}`) : Promise.resolve();
      if (unlock.size) done.then(() => unlockSongs(rows, [...unlock], `${lockList([...unlock])} back to automatic`));
    }
  }
  // Change Cover: a picture file, the album's front from the Cover Art Archive, or another album's cover.
  // Each shows a preview first; Apply puts it into every song's file and locks "cover".
  function coverSheet(rows) {
    const ids = rows.map(r => r.id), groups = [...new Set(rows.map(r => r.mb_releasegroupid).filter(Boolean))];
    let choice = null;   // the "cover" edit's source, once a preview is showing
    const preview = h("div", { class: "cv-preview" }, h("span", { class: "note" }, "Pick where the cover comes from."));
    const apply = h("button", { class: "btn primary", type: "button", id: "cvApply", disabled: true, onclick: () => {
      close(); startEdit({ kind: "edit", request: { action: "cover", ids, source: choice } }, `the new cover for ${plural(ids.length, "song")}`);
    } }, "Use This Cover");
    const show = (src, uri, note) => {
      choice = uri || (src && src.kind === "caa" && groups.length > 1) ? src : null;
      apply.disabled = !choice;
      preview.replaceChildren(...[uri ? h("img", { src: uri, alt: "The chosen cover" }) : null, note ? h("span", { class: "note" }, note) : null].filter(Boolean));
    };
    const busy = text => preview.replaceChildren(h("span", { class: "note" }, text));
    const failed = e => show(null, null, `Couldn't get it (${errText(e)})`);
    const panes = {
      file: () => h("div", {}, h("p", { class: "note" }, "A JPEG, PNG or WebP picture from your PC. It's cropped to a square and sized like your other covers."),
        h("button", { class: "btn", type: "button", id: "cvFile", onclick: () => {
          if (!IN_APP) { toast("Would open Windows' file picker (mockup)"); return; }
          busy("Reading the picture…");
          window.pywebview.api.choose_cover().then(r => r ? show({ kind: "file", token: r.token }, r.preview) : show(null, null, "No picture chosen."), failed);
        } }, icon("folder"), "Choose a Picture…")),
      caa: () => {
        if (!groups.length) return h("p", { class: "note" }, "MusicBrainz doesn't know which album these songs are on, so there's no cover to fetch. Use a picture file or another album's cover.");
        if (groups.length > 1) { queueMicrotask(() => show({ kind: "caa" }, null, "These songs are on different albums: each gets its own album's front cover.")); return h("p", { class: "note" }, "From the Cover Art Archive, MusicBrainz's library of covers."); }
        queueMicrotask(() => {
          if (!IN_APP) { show(null, null, "Would fetch the album's cover (mockup)"); return; }
          busy("Fetching the album's cover…");
          window.pywebview.api.cover_preview("caa", groups[0]).then(r => r.preview ? show({ kind: "caa" }, r.preview) : show(null, null, "The Cover Art Archive has no cover for this album."), failed);
        });
        return h("p", { class: "note" }, "The album's front cover from the Cover Art Archive, MusicBrainz's library of covers.");
      },
      album: () => {
        const grid = h("div", { class: "cv-albums" }), q = h("input", { class: "select", type: "search", placeholder: "Find an album", "aria-label": "Find an album", style: "width:100%" });
        const fill = () => {
          const f = norm(q.value), list = L.albums.filter(a => a.cover && (!f || norm(`${a.name} ${a.artist}`).includes(f))).slice(0, 48);
          grid.replaceChildren(...list.map(a => h("button", { type: "button", class: "cv-tile", title: `${a.name} — ${a.artist}`, onclick: () => {
            const songs = a.songs.map(i => L.songs[i]), from = songs.find(s => s.rg && s.n) || songs[0];   // the song the album's picture is read from
            grid.querySelectorAll(".cv-tile").forEach(t => t.removeAttribute("aria-pressed"));
            grid.querySelectorAll(".cv-tile")[list.indexOf(a)].setAttribute("aria-pressed", "true");
            show({ kind: "song", id: from.id }, a.cover, `${a.name} — ${a.artist}`);
          } }, h("img", { src: a.cover, alt: "", loading: "lazy" }))));
          if (!list.length) grid.append(h("span", { class: "note" }, "No album with a cover matches."));
        };
        q.addEventListener("input", fill); fill();
        setTimeout(() => q.focus(), 0);
        return h("div", {}, q, grid);
      },
    };
    const body = h("div", { class: "cv-body" });
    const tabs = h("div", { class: "seg", role: "group", "aria-label": "Where the cover comes from" }, [["file", "From a File"], ["caa", "From MusicBrainz"], ["album", "From Another Album"]].map(([k, t]) =>
      h("button", { type: "button", "aria-pressed": "false", id: "cvTab-" + k, onclick: e => {
        tabs.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
        show(null, null, null); body.replaceChildren(panes[k]());
      } }, t)));
    const close = sheet("Change cover", h("div", { class: "tagedit" },
      h("h3", {}, "Change cover"), h("p", { class: "note ed-sub" }, plural(ids.length, "song"), " get", ids.length === 1 ? "s" : "", " it. It stays as you set it: no download or re-check changes it."),
      h("div", { class: "row" }, tabs), body, preview,
      h("div", { class: "row ed-actions" }, apply, h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel"))));
    tabs.querySelector(groups.length ? "#cvTab-caa" : "#cvTab-file").click();
  }
  // Re-file Genre (album page): what the genre settings in use would give these songs, from their kept
  // Last.fm tags (fillgenres --preview --ids), then a "regenre" job. Genres set by hand stay unless ticked.
  export function refileSheet(al, songs) {
    const ids = songs.map(s => s.id), byHand = songs.filter(s => (s.lk || []).includes("genre"));
    const now = new Map(); songs.forEach(s => now.set(s.g || "no genre", (now.get(s.g || "no genre") || 0) + 1));
    const nowText = [...now].sort((a, b) => b[1] - a[1]).map(([g, n]) => songs.length === 1 ? g : `${g} (${n})`).join(", ");
    const result = h("div", { class: "rf-result", id: "rfResult" }, h("p", { class: "note" }, "Working out what changes…"));
    const unlock = byHand.length ? h("input", { type: "checkbox", id: "rfUnlock" }) : null;
    const how = { album: "the album's tags, then the artist's", artist: "the artist's tags", track: "the song's, album's or artist's tags" }[prefsState.source] || "tags";
    const close = sheet("Re-file genre", h("div", { class: "tagedit" },
      h("h3", {}, "Re-file genre"),
      h("p", { class: "note ed-sub" }, `${al.name} · now ${nowText}`),
      h("p", { class: "note" }, `The genre is picked again from ${how}, with the genres on your list (`, h("a", { href: "#genres", onclick: () => close() }, "Genres"), ").",),
      result,
      unlock ? h("label", { class: "row", style: "gap:8px;margin-top:10px" }, unlock,
        `Also re-file the ${plural(byHand.length, "song")} whose genre you set by hand (${byHand.map(s => s.g || "none").filter((g, i, a) => a.indexOf(g) === i).join(", ")})`) : null,
      h("div", { class: "row ed-actions" },
        h("button", { class: "btn primary", type: "button", id: "rfGo", onclick: () => {
          close(); startEdit({ kind: "regenre", request: { ids, unlock: !!(unlock && unlock.checked), name: al.name } }, `the genre re-file for ${al.name}`);
        } }, icon("refresh"), "Re-file"),
        h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel"))));
    if (!IN_APP) { result.replaceChildren(h("p", { class: "note" }, "Would show what changes (mockup)")); return; }
    apiReady.then(() => window.pywebview.api.genre_preview(ids)).then(r => {
      const moves = Object.entries(r.moves), to = new Map();
      moves.forEach(([, [, then]]) => to.set(then || "no genre", (to.get(then || "no genre") || 0) + 1));
      const fixed = byHand.length, same = songs.length - moves.length - r.untagged - fixed;
      result.replaceChildren(...[
        moves.length ? h("p", {}, h("b", {}, `${plural(moves.length, "song")} change: `), [...to].map(([g, n]) => songs.length === 1 ? g : `${g} (${n})`).join(", "))
          : h("p", {}, h("b", {}, r.untagged ? "No change from the tags phoenixmp3 has." : "Nothing changes: the genre is already what your settings pick.")),
        same > 0 && moves.length ? h("p", { class: "note" }, `${plural(same, "song")} stay${same === 1 ? "s" : ""} as ${same === 1 ? "it is" : "they are"}.`) : null,
        r.untagged ? h("p", { class: "note" }, `${plural(r.untagged, "song")} ha${r.untagged === 1 ? "s" : "ve"} no genre tags yet; Re-file looks them up.`) : null,
        fixed ? h("p", { class: "note" }, `${plural(fixed, "song")} keep${fixed === 1 ? "s" : ""} the genre you set by hand unless you tick the box.`) : null]
        .filter(Boolean));   // replaceChildren would show a null as the word "null"
    }, e => result.replaceChildren(h("p", { class: "note" }, `Couldn't work it out beforehand (${errText(e)}); Re-file still works.`)));
  }
  // Wrong song? / Wrong album?: search MusicBrainz (every recording listed, live takes and demos too) and
  // pick the right one; identify.py then decides the songs with that pick ("fix" job). A song the pick
  // doesn't fit (not on that album) stays as it was.
  function matchSheet(rows, mode) {
    const song = mode === "song", r0 = rows[0];
    const shared = k => { const v = new Set(rows.map(r => r[k] || "")); return v.size === 1 ? [...v][0] : ""; };
    const text = h("input", { class: "select", type: "search", id: "fxText", value: song ? r0.title : shared("album"), "aria-label": song ? "Song title" : "Album title", placeholder: song ? "Song title" : "Album title" });
    const who = h("input", { class: "select", type: "search", id: "fxArtist", value: song ? r0.artist : shared("albumartist") || shared("artist"), "aria-label": "Artist", placeholder: "Artist (helps a lot)" });
    const list = h("div", { class: "fx-list", id: "fxList", role: "list" });
    const step2 = h("div", { class: "fx-step2" });
    const go = () => {
      if (!text.value.trim()) { text.focus(); return; }
      if (!IN_APP) { list.replaceChildren(h("p", { class: "note" }, "Would search MusicBrainz (mockup)")); return; }
      list.replaceChildren(h("p", { class: "note" }, "Searching MusicBrainz…")); step2.replaceChildren();
      window.pywebview.api.fix_search(song ? "songs" : "albums", text.value.trim(), who.value.trim() || null).then(found => {
        if (!found.length) { list.replaceChildren(h("p", { class: "note" }, "MusicBrainz found nothing. Try fewer words, or check the artist's spelling.")); return; }
        list.replaceChildren(...found.map(f => h("button", { type: "button", class: "fx-row", role: "listitem", onclick: e => {
          list.querySelectorAll(".fx-row").forEach(b => b.removeAttribute("aria-pressed")); e.currentTarget.setAttribute("aria-pressed", "true");
          song ? pickAlbum(f) : confirmAlbum(f);
        } }, h("b", {}, f.title, f.disambiguation ? h("span", { class: "dim" }, ` (${f.disambiguation})`) : null),
          h("small", {}, song
            ? [f.artist, f.album, f.year, f.length ? mins(f.length) + (r0.length && Math.abs(f.length - r0.length) <= 10 ? " ✓ same length" : ` (yours ${mins(r0.length)})`) : null].filter(Boolean).join(" · ")
            : [f.artist, [f.type, ...(f.secondary || [])].filter(Boolean).join(" + "), f.year].filter(Boolean).join(" · ")))));
      }, e => list.replaceChildren(h("p", { class: "note" }, `Couldn't search MusicBrainz (${errText(e)})`)));
    };
    const matchBtn = (label, request) => h("button", { class: "btn primary", type: "button", id: "fxGo", onclick: () => {
      closeAll(); startEdit({ kind: "fix", request }, `the match for ${plural(rows.length, "song")}`);
    } }, label);
    function pickAlbum(rec) {   // the song is picked: which of its albums? (or the usual rules)
      const choose = h("div", { class: "choices" }, h("label", { class: "choice" }, h("input", { type: "radio", name: "fxAlbum", value: "", checked: true }),
        h("div", {}, h("b", {}, "Let phoenixmp3 choose"), h("small", {}, "The artist's own album the song first came out on, like every download"))));
      step2.replaceChildren(h("p", { class: "note" }, "Which album?"), choose, h("div", { class: "row" },
        h("button", { class: "btn primary", type: "button", id: "fxGo", onclick: () => {
          const g = step2.querySelector('input[name="fxAlbum"]:checked')?.value || null;
          closeAll(); startEdit({ kind: "fix", request: { ids: [r0.id], recording: rec.id, group: g } }, "the match");
        } }, "Match It")));
      window.pywebview.api.recording_groups(rec.id).then(groups => {
        choose.append(...groups.map(g => h("label", { class: "choice" }, h("input", { type: "radio", name: "fxAlbum", value: g.id }),
          h("div", {}, h("b", {}, g.title), h("small", {}, [g.artist, [g.type, ...(g.secondary || [])].filter(Boolean).join(" + "), g.year, g.official ? null : "not an official release"].filter(Boolean).join(" · "))))));
      }, e => choose.append(h("p", { class: "note" }, `Couldn't list its albums (${errText(e)}); phoenixmp3 can still choose.`)));
    }
    function confirmAlbum(g) {
      step2.replaceChildren(h("p", { class: "note" }, `${plural(rows.length, "song")} go on “${g.title}”${g.artist ? ` by ${g.artist}` : ""}${g.year ? ` (${g.year})` : ""}, with its track numbers. Songs that aren't on it stay as they are.`),
        h("div", { class: "row" }, matchBtn("Match Them", { ids: rows.map(r => r.id), recording: null, group: g.id })));
    }
    [text, who].forEach(i => i.addEventListener("keydown", e => { if (e.key === "Enter") go(); }));
    const close = sheet(song ? "Wrong song" : "Wrong album", h("div", { class: "tagedit" },
      h("h3", {}, song ? "Pick the right song" : "Pick the right album"),
      h("p", { class: "note ed-sub" }, song ? "MusicBrainz's recordings, live takes and demos included. The song's title, artist, album and track number come from your pick."
        : "The album these songs belong on. Their album name, artist, year and track numbers come from it."),
      h("div", { class: "row fx-search" }, text, who, h("button", { class: "btn", type: "button", id: "fxSearch", onclick: go }, icon("search"), "Search")),
      list, step2,
      h("div", { class: "row ed-actions" }, h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Cancel"))));
    const closeAll = () => document.querySelectorAll(".sheet-back").forEach(b => b.closeSheet ? b.closeSheet() : b.remove());   // this and the edit sheet under it
    go();
  }
  // Selection in song tables: ticks (shift-click a tick for a range) and a bar to edit, play or delete them
  export const SEL = new Set();
  let selLast = null;
  export function clearSelection() { SEL.clear(); selLast = null; if ($("selbar")) $("selbar").hidden = true; }
  function selBar() {
    let bar = $("selbar");
    if (!bar) { bar = h("div", { class: "selbar", id: "selbar", role: "region", "aria-label": "Selected songs" }); document.body.append(bar); }
    const picked = () => L.songs.filter(s => SEL.has(s.id));
    if (!SEL.size) { bar.hidden = true; return; }
    bar.hidden = false;
    bar.replaceChildren(h("b", {}, `${plural(SEL.size, "song")} selected`),
      h("button", { class: "btn primary small", type: "button", id: "selEdit", onclick: () => openEditor(picked()) }, icon("pencil"), "Edit"),
      h("button", { class: "btn small", type: "button", onclick: () => playSongs(picked().map(s => s.id)) }, icon("play"), "Play"),
      h("button", { class: "btn small", type: "button", id: "selPlaylist", title: "Start a playlist from them, or add them to one", onclick: e => songsMenu(e, [...SEL]) }, icon("plus"), "Playlist…"),
      h("button", { class: "btn small", type: "button", onclick: () => deleteSongs(picked(), plural(SEL.size, "song")) }, icon("x"), "Delete"),
      h("button", { class: "btn ghost small", type: "button", onclick: () => { SEL.clear(); document.querySelectorAll(".selbox").forEach(c => c.checked = false); selBar(); } }, "Clear"));
  }
  export function selBox(s, order) {   // order(): the ids of the rows shown, for shift-click ranges
    return h("input", { type: "checkbox", class: "selbox", checked: SEL.has(s.id), "aria-label": `Select ${s.t}`,
      onclick: e => {
        e.stopPropagation();
        const ids = order(), on = e.target.checked;
        if (e.shiftKey && selLast !== null && ids.includes(selLast)) {
          const [a, b] = [ids.indexOf(selLast), ids.indexOf(s.id)].sort((x, y) => x - y);
          ids.slice(a, b + 1).forEach(id => on ? SEL.add(id) : SEL.delete(id));
          document.querySelectorAll(".selbox").forEach(c => { const id = +c.dataset.id; if (ids.slice(a, b + 1).includes(id)) c.checked = on; });
        } else on ? SEL.add(s.id) : SEL.delete(s.id);
        selLast = s.id; selBar();
      }, "data-id": s.id });
  }
  export function selAllBox(order) {
    const box = h("input", { type: "checkbox", class: "selall", "aria-label": "Select all shown",
      onclick: e => { const on = e.target.checked; order().forEach(id => on ? SEL.add(id) : SEL.delete(id));
        document.querySelectorAll(".selbox").forEach(c => c.checked = on); selBar(); } });
    queueMicrotask(() => { const ids = order(); box.checked = ids.length > 0 && ids.every(id => SEL.has(id)); });
    return box;
  }
  const editBtn = s => h("button", { class: "delbtn editbtn", type: "button", title: "Edit this song", "aria-label": `Edit ${s.t}`,
    onclick: e => { e.stopPropagation(); openEditor([s]); } }, icon("pencil"));
  export const lockBadge = s => s.lk && s.lk.length ? h("button", { class: "lockbadge", type: "button", title: `Set by hand: ${lockList(s.lk)}. Click to edit or unlock.`,
    "aria-label": `${s.t}: set by hand (${lockList(s.lk)})`, onclick: e => { e.stopPropagation(); openEditor([s]); } }, icon("lock")) : null;
  export const rowBtns = s => h("span", { class: "rowbtns" }, editBtn(s), delBtn(s));

