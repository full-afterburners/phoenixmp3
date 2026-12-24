// The sidebar's search: your own library first (artists, albums, songs), then, one click further, music to get.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
// Enter opens #find-<words>. A link goes straight to Get Music, and so do words nothing in the library matches (when
// Search is switched on in Preferences > Add-ons), so nothing outside is asked while the library has an answer.
  import { $, L, addonOn, albumTile, artists, h, head, icon, plural, toast } from "./core.js";
  import { go } from "./router.js";
  import { artistTile } from "./artists.js";
  import { songTable } from "./songs.js";
  import { getState, isLink } from "./get-music.js";
  const FIND_ARTISTS = 6, FIND_ALBUMS = 12;   // shown before Show All
  // Letters and digits of any script, without accents or apostrophes ("Don't" = "dont", "Björk" = "bjork"); a name
  // that is only signs ("!!!") stays as it is. core.js norm() keeps a-z only, so a Japanese title would be empty.
  const foldText = s => {
    const raw = String(s || "").toLowerCase().trim();
    return raw.normalize("NFKD").replace(/[\p{M}'’‘`]/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim() || raw;
  };
  // The library's names folded once per library load: [name, everything the words may be in]
  let findIndex = null, findIndexOf = null;
  function libraryIndex() {
    if (findIndexOf !== L) {
      const entry = (name, ...more) => { const n = foldText(name); return [n, [n, ...more.map(foldText)].join(" ")]; };
      findIndex = {
        artists: artists.map(a => entry(a.name)),
        albums: L.albums.map(al => entry(al.name, al.artist)),
        songs: L.songs.map(s => entry(s.t, s.a, s.al, ...(s.ft || []).map(([name]) => name))),
      };
      findIndexOf = L;
    }
    return findIndex;
  }
  const noThe = s => s.replace(/^the /, "");
  // how well an entry fits, 0 = best: the exact name, a name starting with the words, every word starting one in the
  // name, every word somewhere in the name, every word somewhere (a song's artist or album); -1 = it doesn't
  function fitOf([name, all], q, words) {
    if (!words.every(w => all.includes(w))) return -1;
    if (noThe(name) === noThe(q)) return 0;
    if (noThe(name).startsWith(noThe(q))) return 1;
    if (words.every(w => ` ${name}`.includes(` ${w}`))) return 2;
    return words.every(w => name.includes(w)) ? 3 : 4;
  }
  // {artists, albums, songs}: positions in each list, best first, in library order within a rank
  function searchLibrary(text) {
    const q = foldText(text), words = q.split(" ").filter(Boolean), index = libraryIndex();
    const best = list => !words.length ? [] : list.map((e, i) => [fitOf(e, q, words), i]).filter(([fit]) => fit >= 0)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, i]) => i);
    return { artists: best(index.artists), albums: best(index.albums), songs: best(index.songs) };
  }
  const foundAny = r => r.artists.length + r.albums.length + r.songs.length > 0;

  function searchOutside(q) {
    Object.assign(getState, { q, mode: "search", tab: "all", pick: null, artist: null });
    go("get");
  }
  export function sideSearch(text) {
    const q = text.trim();
    if (!q) return;
    if (isLink(q)) { searchOutside(q); return; }
    if (L && !foundAny(searchLibrary(q)) && addonOn("search")) { toast(`Nothing in your library for “${q}”: looking for music to get`); searchOutside(q); return; }
    go("find-" + encodeURIComponent(q));
  }

  // one kind of result: the first few, and Show All when there are more
  function findSection(title, ids, first, cls, make) {
    if (!ids.length) return null;
    const box = h("div", { class: cls }, ids.slice(0, first).map(make));
    const all = ids.length > first ? h("button", { class: "btn ghost small", type: "button",
      onclick: () => { box.append(...ids.slice(first).map(make)); all.remove(); } }, `Show All ${ids.length}`) : null;
    return h("section", { class: "all-sec", "aria-label": title }, h("div", { class: "all-head" }, h("h2", { class: "section-title" }, title), all), box);
  }
  export function viewFind(q) {
    if ($("sideQ").value !== q) $("sideQ").value = q;   // Back to an earlier search
    const r = searchLibrary(q);
    const count = [[r.artists, "artist"], [r.albums, "album"], [r.songs, "song"]].filter(([l]) => l.length).map(([l, w]) => plural(l.length, w)).join(" · ");
    const more = h("button", { class: "btn", type: "button", id: "findMore", "data-addon": "search", title: "Search for music you don't have yet",
      onclick: () => searchOutside(q) }, icon("get"), "Find Music to Get");
    return h("div", { id: "findPage" }, head(`“${q}”`, count ? `In your library: ${count}` : "In your library", more),
      foundAny(r) ? null : h("div", { class: "empty" }, `Nothing in your library matches “${q}”.`),
      findSection("Artists", r.artists, FIND_ARTISTS, "avatars", i => artistTile(artists[i])),
      findSection("Albums", r.albums, FIND_ALBUMS, "grid", i => albumTile(L.albums[i])),
      r.songs.length ? h("section", { class: "all-sec", "aria-label": "Songs" }, h("div", { class: "all-head" }, h("h2", { class: "section-title" }, "Songs")), songTable(r.songs, { ranked: true })) : null);
  }
