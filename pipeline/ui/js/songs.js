// Songs: audio quality, song tables and the Songs page.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { L, artistOf, cover, errText, growList, h, head, icon, mins, norm, plural, slug } from "./core.js";
  import { go } from "./router.js";
  import { inPlaylists } from "./playlist-menu.js";
  import { playBtn, playOnDouble } from "./albums.js";
  import { lockBadge, rowBtns, selAllBox, selBox } from "./editor.js";
  let songSort = { key: "add", dir: -1 }, songFilter = "";
  // the Songs page's Sort by list: [column, name, first direction]; a column header sorts by the same columns
  const SONG_SORTS = [["add", "Recently Added", -1], ["t", "Title", 1], ["a", "Artist", 1], ["al", "Album", 1], ["g", "Genre", 1],
    ["y", "Year", -1], ["qr", "Quality", -1], ["pl", "Playlists", -1], ["len", "Length", -1]];
  // what each direction means, for the button beside it
  const SORT_WORDS = { add: ["Oldest first", "Newest first"], y: ["Oldest first", "Newest first"], qr: ["Lowest first", "Best first"],
    pl: ["Fewest first", "Most first"], len: ["Shortest first", "Longest first"] };
  const byText = new Intl.Collator(undefined, { sensitivity: "base" });
  const sortWord = () => (SORT_WORDS[songSort.key] || ["A to Z", "Z to A"])[songSort.dir > 0 ? 0 : 1];
  // Audio quality (appdata.quality: tier q + label ql per song). Mockup data has none: nothing is shown.
  const QUALITY = { hires: { name: "Hi-Res lossless", bars: 4 }, lossless: { name: "Lossless", bars: 4 }, high: { name: "High", bars: 3 },
    standard: { name: "Standard", bars: 2 }, low: { name: "Low", bars: 1 }, unknown: { name: "Unknown", bars: 0 } };
  const Q_ORDER = Object.keys(QUALITY);   // best first
  const qTier = s => QUALITY[s.q] ? s.q : "unknown";
  // sort value: tier first, then kbps within it (lossless labels have none)
  const qRank = s => (Q_ORDER.length - Q_ORDER.indexOf(qTier(s))) * 10000 + (+((s.ql || "").match(/(\d+) kbps/) || [])[1] || 0);
  export function qualityCell(s) {
    if (!s.q) return "";
    const t = QUALITY[qTier(s)];
    return h("span", { class: "qcell q-" + qTier(s), title: t.name + (s.ql ? `: ${s.ql}` : "") },
      h("span", { class: "qbars", "aria-hidden": "true" }, [1, 2, 3, 4].map(n => h("i", n <= t.bars ? { class: "on" } : {}))), h("span", { class: "qname" }, s.ql || t.name));
  }
  export function albumQuality(songs) {   // "AAC 256 kbps", or "Mixed quality" with the counts on hover
    const n = new Map();
    songs.forEach(s => { const k = s.ql || (s.ext || "").toUpperCase(); n.set(k, (n.get(k) || 0) + 1); });
    if (n.size <= 1) return h("span", {}, [...n.keys()][0] || "");
    return h("span", { title: [...n].sort((a, b) => b[1] - a[1]).map(([k, c]) => `${c} × ${k}`).join("\n") }, "Mixed quality");
  }
  // Song tables list up to ROWS_MAX rows; ROWS_FIRST are drawn at once and the rest ROWS_STEP at a time
  // as you scroll (drawing all 600 at once took most of the Songs page's ~0.8 s)
  const ROWS_FIRST = 120, ROWS_STEP = 160, ROWS_MAX = 600;
  // opts.ranked: idxs come best match first (the sidebar's search) and stay so until a column header is clicked;
  // opts.onSort() runs after a header click
  export function songTable(idxs, opts = {}) {
    let ranked = !!opts.ranked;
    const cols = [
      { key: "t", label: "Title", cls: "tcol" },
      opts.artist !== false ? { key: "a", label: "Artist" } : null,
      { key: "al", label: "Album" },
      { key: "g", label: "Genre", cls: "gen" },
      { key: "y", label: "Year", cls: "yr" },
      L.songs.some(s => s.q) ? { key: "qr", label: "Quality", cls: "qual" } : null,
      opts.playlists && songsPlOf ? { key: "pl", label: "Playlists", cls: "plcount" } : null,
      { key: "len", label: "Time", cls: "time" },
    ].filter(Boolean);
    const tbody = h("tbody", {});
    const thead = h("thead", {});
    function draw() {
      const f = norm(songFilter);
      let rows = idxs.map(i => L.songs[i]);
      if (f && opts.filterable) rows = rows.filter(s => norm(`${s.t} ${s.a} ${s.al} ${s.g}`).includes(f));
      const k = songSort.key, d = songSort.dir;
      const val = s => k === "qr" ? qRank(s) : k === "pl" ? (songsPlOf?.[s.id] || []).length : s[k];
      const inOrder = (a, b) => typeof a === "number" && typeof b === "number" ? a - b : byText.compare(String(a), String(b));
      // songs of one artist or album stay in album and track order, whichever way the names run
      const sameName = (x, y) => k === "a" || k === "al" ? inOrder(x.al ?? "", y.al ?? "") || (x.alb - y.alb) || (x.n || 0) - (y.n || 0) : 0;
      if (!ranked) rows.sort((x, y) => inOrder(val(x) ?? "", val(y) ?? "") * d || sameName(x, y));
      order = () => rows.slice(0, ROWS_MAX).map(s => s.id);   // select-all and shift-click work on every listed row, drawn yet or not
      thead.replaceChildren(h("tr", {}, h("th", { class: "selcol" }, selAllBox(order)), h("th", { class: "delcol" }), cols.map(c => h("th", {
        class: "sortable " + (c.cls || ""), scope: "col", tabindex: "0",
        "aria-sort": !ranked && songSort.key === c.key ? (songSort.dir > 0 ? "ascending" : "descending") : "none",
        onclick: () => { songSort = { key: c.key, dir: !ranked && songSort.key === c.key ? -songSort.dir : 1 }; ranked = false; draw(); if (opts.onSort) opts.onSort(); },
        onkeydown: e => { if (e.key === "Enter") e.target.click(); },
      }, c.label + (!ranked && songSort.key === c.key ? (songSort.dir > 0 ? " ↑" : " ↓") : ""))).concat([])));
      growList(tbody, rows.slice(0, ROWS_MAX), row, ROWS_FIRST, ROWS_STEP);
    }
    let order = () => [];
    function row(s) {
      const al = L.albums[s.alb], ar = artistOf(s.a);
      return h("tr", { class: "r", "data-song": s.id, ondblclick: playOnDouble(s) }, h("td", { class: "selcol" }, selBox(s, () => order())), h("td", { class: "delcol" }, rowBtns(s)), cols.map(c => {
        if (c.key === "t") return h("td", {}, h("div", { class: "ttl" }, h("span", { class: "thumb" }, cover(al, ""), playBtn(s)), h("span", { title: s.t }, s.t), lockBadge(s)));
        if (c.key === "a") return h("td", { class: "dim" }, ar ? h("a", { href: "#artist-" + ar.id }, s.a) : s.a);
        if (c.key === "al") return h("td", { class: "dim" }, h("a", { href: "#album-" + s.alb }, s.al || al.name));
        if (c.key === "g") return h("td", { class: "dim gen" }, s.g ? h("a", { href: "#genre-" + slug(s.g) }, s.g) : h("span", { class: "chip warn" }, "None"));
        if (c.key === "len") return h("td", { class: "time" }, mins(s.len));
        if (c.key === "qr") return h("td", { class: "dim qual" }, qualityCell(s));
        if (c.key === "pl") { const names = songsPlOf?.[s.id] || [];
          return h("td", { class: "dim plcount", title: names.length ? `In ${names.join(", ")}` : "Not in any playlist" }, names.length || "–"); }
        return h("td", { class: "dim " + (c.cls || "") }, s[c.key] ?? "");
      }));
    }
    draw();
    return h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" }, thead, tbody));
  }
  let songsByHand = false;   // Songs: only songs with fields set by hand (Preferences > Set by hand > Show Them)
  export const showByHand = () => { songsByHand = true; go("songs"); };
  let songsQuality = "";     // Songs: only one quality tier ("" = all)
  let songsInPl = "";        // Songs: "in" (in a playlist file), "none" (in none) or "" (all)
  let songsPlOf = null;      // {song id: [playlist names]} once Python has read the Playlists folder (inPlaylists())
  export function viewSongs() {
    const all = L.songs.map((_, i) => i), byHand = all.filter(i => L.songs[i].lk && L.songs[i].lk.length);
    const holder = h("div", {});
    const tierCount = new Map();
    L.songs.forEach(s => { if (s.q) tierCount.set(qTier(s), (tierCount.get(qTier(s)) || 0) + 1); });
    if (songsQuality && !tierCount.has(songsQuality)) songsQuality = "";
    const showSort = () => { sortSel.value = songSort.key; dirBtn.textContent = sortWord(); };   // follows the headers too
    const fill = () => {
      const inPl = i => !!songsPlOf?.[L.songs[i].id];
      const shown = (songsByHand ? byHand : all).filter(i => (!songsQuality || qTier(L.songs[i]) === songsQuality)
        && (!songsInPl || !songsPlOf || (songsInPl === "in") === inPl(i)));
      holder.replaceChildren(songsByHand && !byHand.length
        ? h("div", { class: "empty" }, "No song has fields set by hand. Edit a song (the pencil on its row) and the fields you change stay as you set them.")
        : !shown.length ? h("div", { class: "empty" }, songsInPl === "in" ? "None of these songs are in a playlist yet." : songsInPl === "none" ? "Every one of these songs is in a playlist." : "No songs of that quality here.")
        : songTable(shown, { filterable: true, playlists: true, onSort: showSort }));
    };
    // In playlists: which of your songs are in a playlist file (your own or synced), and which aren't in any yet
    const plSel = h("select", { class: "select", id: "songsInPl", "aria-label": "Show songs by whether they're in a playlist",
      title: "Songs in a playlist file in your music folder's Playlists (yours and synced ones), or in none yet",
      onchange: e => { songsInPl = e.target.value; fill(); } },
      h("option", { value: "" }, "In playlists or not"), h("option", { value: "in", selected: songsInPl === "in" }, "In a playlist"), h("option", { value: "none", selected: songsInPl === "none" }, "In no playlist"));
    const readPlaylists = () => inPlaylists().then(m => {
      if (m === songsPlOf && plSel.options[1].textContent.includes("(")) return;   // the same answer as last time
      songsPlOf = m;
      const n = L.songs.filter(x => m[x.id]).length;
      plSel.options[1].textContent = `In a playlist (${n})`; plSel.options[2].textContent = `In no playlist (${L.songs.length - n})`;
      fill();
    }, e => { plSel.title = `Couldn't read the playlist files (${errText(e)})`; });
    readPlaylists();
    const qualitySel = tierCount.size ? h("select", { class: "select", id: "songsQuality", "aria-label": "Show songs of one quality",
      title: "Lossless keeps everything; YouTube's own stream is Standard (AAC 128 kbps)",
      onchange: e => { songsQuality = e.target.value; fill(); } },
      h("option", { value: "" }, "All qualities"),
      Q_ORDER.filter(t => tierCount.has(t)).map(t => h("option", { value: t, selected: t === songsQuality }, `${QUALITY[t].name} (${tierCount.get(t)})`))) : null;
    const sortSel = h("select", { class: "select", id: "songSort", "aria-label": "Sort songs by",
      onchange: e => { const [key, , dir] = SONG_SORTS.find(([k]) => k === e.target.value); songSort = { key, dir }; showSort(); fill(); } },
      SONG_SORTS.filter(([k]) => k !== "qr" || tierCount.size).map(([k, name]) => h("option", { value: k }, `Sort by ${name}`)));
    const dirBtn = h("button", { type: "button", class: "btn small", id: "songSortDir", title: "Turn the order around",
      onclick: () => { songSort = { ...songSort, dir: -songSort.dir }; showSort(); fill(); } });
    showSort();
    const input = h("input", { class: "select", id: "songFilter", type: "search", placeholder: "Filter songs", "aria-label": "Filter songs", value: songFilter, style: "width:200px",
      oninput: e => { songFilter = e.target.value; fill(); } });
    const handBtn = h("button", { type: "button", class: "btn small al-complete", id: "songsByHand", "aria-pressed": String(songsByHand),
      title: "Only songs with fields you set by hand (they have a lock on their row)",
      onclick: e => { songsByHand = !songsByHand; e.currentTarget.setAttribute("aria-pressed", String(songsByHand)); fill(); } }, icon("lock"), `Edited by Hand (${byHand.length})`);
    fill();
    const page = h("div", {}, head("Songs", `${plural(L.songs.length, "song")} · files in ${L.folder}`, handBtn, plSel, qualitySel, sortSel, dirBtn, input), holder);
    // kept as the start page (router.js): catch up with what changed while away (Show Them, songs added to a playlist file)
    page.phxShown = () => {
      if (sortSel.value !== songSort.key || dirBtn.textContent !== sortWord()) { showSort(); fill(); }   // sorted by a header on another page
      if (handBtn.getAttribute("aria-pressed") !== String(songsByHand)) { handBtn.setAttribute("aria-pressed", String(songsByHand)); fill(); }
      readPlaylists();
    };
    return page;
  }

