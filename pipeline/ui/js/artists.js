// Artists: tiles, fingerprints, an artist's page and Sounds like.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { IN_APP, L, albumTile, artistOf, artists, filterBox, growList, h, head, icon, matchesAll, placeholder, plural, prefGet, prefSet } from "./core.js";
  import { go } from "./router.js";
  import { BX, builderData, genreHue } from "./soundmap.js";
  import { playSongs } from "./play.js";
  import { songTable } from "./songs.js";
  import { getState, sep } from "./get-music.js";
  import { FP_AXES, fingerprint, fingerprintBlock, svgEl } from "./explore.js";
  let artistFilter = "";   // kept while the app runs
  // Artists: tiles ringed in their main genre's colour, each with a small sound fingerprint once the map
  // is loaded; group by genre or not. An artist's page adds the fingerprint against your library and
  // "Sounds like": the artists whose songs show up most among theirs' similar songs (the map's neighbours).
  let artistSort = "name", artistGroup = prefGet("phx-artists-group", "") === "1";
  const ARTX = { forL: null, info: new Map() };
  function artistInfo(a) {   // {genre, ids} for a library artist (album artist), worked out once per library load
    if (ARTX.forL !== L) { ARTX.forL = L; ARTX.info = new Map(); }
    if (!ARTX.info.has(a.id)) {
      const ids = a.albums.flatMap(al => al.songs), g = new Map();
      ids.forEach(i => { const k = L.songs[i].g || "No genre"; g.set(k, (g.get(k) || 0) + 1); });
      const years = a.albums.map(al => al.year).filter(Boolean);
      ARTX.info.set(a.id, { genre: [...g].sort((x, y) => y[1] - x[1])[0]?.[0] || "No genre", ids, from: years.length ? Math.min(...years) : null, to: years.length ? Math.max(...years) : null });
    }
    return ARTX.info.get(a.id);
  }
  const mapReady = () => BX.forL === L && BX.S.length > 0;
  const artistMapSongs = a => artistInfo(a).ids.map(i => BX.byId.get(L.songs[i].id)).filter(Boolean);
  function miniRadar(v, color, size = 46) {   // a fingerprint without words, for tiles
    const c = size / 2, R = c - 3, pt = (k, x) => { const ang = -Math.PI / 2 + k * 2 * Math.PI / v.length; return [c + Math.cos(ang) * R * x, c + Math.sin(ang) * R * x]; };
    const poly = vals => vals.map((x, k) => pt(k, Math.max(.06, x)).join(",")).join(" ");
    return svgEl("svg", { class: "mini-radar", viewBox: `0 0 ${size} ${size}`, width: size, height: size, "aria-hidden": "true" },
      svgEl("polygon", { points: poly(v.map(() => 1)), class: "grid" }), svgEl("polygon", { points: poly(v.map(() => .5)), class: "grid" }),
      svgEl("polygon", { points: poly(v), fill: color, "fill-opacity": .35, stroke: color, "stroke-width": 1.4 }));
  }
  // the label shown when hovering a tile's star: what the shape says, in words, then one bar per point.
  // The values are ranks in your library (0.5 = the middle), so "louder" means louder than most of your songs.
  const FP_ENDS = [["calmer", "louder"], ["darker", "brighter"], ["looser", "steadier beat"], ["warmer", "brighter sound"],
    ["slower", "faster"], ["more instrumental", "more vocals"], ["more acoustic", "more electronic"]];
  const FP_STANDOUT = .12;   // how far from the middle a point has to be to be worth saying
  function fpTip(v, color) {
    const said = v.map((x, k) => [Math.abs(x - .5), FP_ENDS[k][x > .5 ? 1 : 0]]).filter(([d]) => d >= FP_STANDOUT)
      .sort((p, q) => q[0] - p[0]).slice(0, 3).map(([, w]) => w);
    return h("span", { class: "fp-tip", role: "tooltip" },
      h("b", {}, "Their sound"),
      h("span", { class: "fp-say" }, said.length ? `${said.join(", ")} than most of your library` : "Close to the middle of your library"),
      h("span", { class: "fp-bars" }, FP_AXES.map(([name], k) => [h("span", {}, name),
        h("span", { class: "fp-bar" }, h("i", { style: `width:${Math.round(v[k] * 100)}%;background:${color}` }))])),
      h("small", {}, "The star's points, from the top: each one further out = more of it. The line marks your library's middle."));
  }
  function soundsLike(a, n = 8) {   // [[artist, score]] from the map's similar songs
    const mine = new Set(artistInfo(a).ids.map(i => L.songs[i].id)), score = new Map();
    artistMapSongs(a).forEach(s => s.nb.slice(0, 15).forEach(j => { const o = BX.S[j]; if (!o || mine.has(o.id)) return;
      const other = artistOf(L.albums[o.alb]?.artist || o.a); if (other && other.id !== a.id) score.set(other.id, (score.get(other.id) || 0) + 1); }));
    return [...score].map(([id, v]) => [artists[id], v / Math.sqrt(artists[id].songs)]).sort((x, y) => y[1] - x[1]).slice(0, n);
  }
  export function artistTile(a) {
    const info = artistInfo(a), hue = genreHue(info.genre);
    const fp = h("span", { class: "ar-fp", title: "" });   // title "": the tile's own tooltip would cover the label
    // its label shows while the star is hovered (CSS: .ar-fp:hover + .fp-tip), centred over the picture; it's made the
    // first time (made for every tile up front, the labels were half of the page)
    if (mapReady()) { const songs = artistMapSongs(a); if (songs.length) { const v = fingerprint(songs), col = `hsl(${hue},70%,55%)`; fp.append(miniRadar(v, col));
      fp.addEventListener("pointerenter", () => fp.after(fpTip(v, col)), { once: true }); } }
    return h("a", { class: "avatar ar-tile", href: "#artist-" + a.id, style: `--ring:hsl(${hue},70%,55%)`, title: `${a.name} · mostly ${info.genre}` },
      h("span", { class: "ar-pic" }, a.albums[0].cover ? h("img", { src: a.albums[0].cover, alt: "", loading: "lazy" }) : placeholder(a.name, "art-ph"), fp),
      h("span", {}, a.name), h("small", {}, sep(plural(a.songs, "song"), artistGroup ? "" : info.genre)));
  }
  const TILES_FIRST = 120, TILES_STEP = 120, GROUPS_FIRST = 6, GROUPS_STEP = 4;   // drawn at once, then as you scroll
  export function viewArtists() {
    const sorts = {
      name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      songs: (a, b) => b.songs - a.songs || a.name.localeCompare(b.name),
      recent: (a, b) => Math.max(...b.albums.map(x => x.added)) - Math.max(...a.albums.map(x => x.added)),
    };
    const body = h("div", {}), sub = h("span", {});
    const fill = () => {
      const shown = [...artists].filter(a => !artistFilter.trim() || matchesAll(`${a.name} ${a.albums.map(x => x.name).join(" ")} ${artistInfo(a).genre}`, artistFilter)).sort(sorts[artistSort]);
      sub.textContent = artistFilter.trim() ? `${shown.length} of ${plural(artists.length, "artist")}` : plural(artists.length, "artist");
      if (!shown.length) { body.replaceChildren(h("div", { class: "empty" }, `No artists match “${artistFilter.trim()}”.`)); return; }
      if (!artistGroup) { const tiles = h("div", { class: "avatars" }); body.replaceChildren(tiles); growList(tiles, shown, artistTile, TILES_FIRST, TILES_STEP); return; }
      const by = new Map(); shown.forEach(a => { const g = artistInfo(a).genre; (by.get(g) || by.set(g, []).get(g)).push(a); });
      growList(body, [...by].sort((x, y) => (x[0] === "No genre") - (y[0] === "No genre") || y[1].length - x[1].length || x[0].localeCompare(y[0])), ([g, list]) =>
        h("section", { class: "ar-group" }, h("h2", { class: "section-title" }, h("i", { class: "bl-dot", style: `background:hsl(${genreHue(g)},70%,55%)` }), g, h("small", { class: "note" }, ` ${list.length}`)),
          h("div", { class: "avatars" }, list.map(artistTile))), GROUPS_FIRST, GROUPS_STEP);
    };
    const sel = h("select", { class: "select", id: "artistSort", "aria-label": "Sort artists", onchange: e => { artistSort = e.target.value; fill(); } },
      Object.entries({ name: "Name", songs: "Most Songs", recent: "Recently Added" }).map(([v, t]) => h("option", { value: v, selected: v === artistSort }, t)));
    const group = h("button", { type: "button", class: "btn small al-complete", id: "artistGroup", "aria-pressed": String(artistGroup), title: "Group artists under their main genre",
      onclick: e => { artistGroup = !artistGroup; prefSet("phx-artists-group", artistGroup ? "1" : ""); e.currentTarget.setAttribute("aria-pressed", String(artistGroup)); fill(); } }, icon("list"), "Group by Genre");
    const find = filterBox("artistFilter", "Filter artists", artistFilter, v => { artistFilter = v; fill(); });
    fill();
    let withMap = mapReady();
    const page = h("div", {}, head("Artists", sub, group, find, sel), body);
    const catchUp = () => { if (!withMap && mapReady() && page.isConnected) { withMap = true; fill(); } };   // then the tiles get their fingerprints
    if (!withMap && L.songs.length >= 8) builderData().then(catchUp, () => {});
    page.phxShown = catchUp;   // kept as the start page (router.js): the map may have loaded while away
    return page;
  }
  export function viewArtist(id) {
    const a = artists[+id];
    if (!a) return h("div", { class: "empty" }, "That artist isn't in your library.");
    const info = artistInfo(a), songs = info.ids, hue = genreHue(info.genre);
    const years = info.from ? (info.from === info.to ? `${info.from}` : `${info.from}–${info.to}`) : "";
    const sound = h("div", { class: "ar-sound", id: "artistSound" });
    const drawSound = () => {
      if (!mapReady()) { sound.replaceChildren(h("p", { class: "note" }, "Working out how they sound…")); return; }
      const mapped = artistMapSongs(a), like = soundsLike(a);
      sound.replaceChildren(
        mapped.length ? h("div", { class: "ar-card" }, h("h3", {}, "Their sound"), fingerprintBlock(mapped, a.name)) : null,
        h("div", { class: "ar-card" }, h("h3", {}, "Sounds like"),
          like.length ? h("div", { class: "ar-like" }, like.map(([o]) => { const oi = artistInfo(o);
            return h("a", { class: "ar-likeone", href: "#artist-" + o.id, title: `${o.name}: mostly ${oi.genre}` },
              o.albums[0].cover ? h("img", { src: o.albums[0].cover, alt: "", loading: "lazy" }) : placeholder(o.name, "art-ph"),
              h("span", {}, o.name), h("small", {}, oi.genre)); }))
            : h("p", { class: "note" }, "No other artist in your library sounds close yet."),
          h("p", { class: "note" }, "From your songs' genre tags and measured sound: the artists whose songs sit nearest theirs on the map.")));
    };
    drawSound();
    if (!mapReady() && L.songs.length >= 8) builderData().then(() => { if (sound.isConnected) drawSound(); }, () => sound.replaceChildren());
    else if (!mapReady()) sound.replaceChildren();
    return h("div", { class: "ar-page", "data-artist": a.id, style: `--ring:hsl(${hue},70%,55%)` },
      head(a.name, sep(plural(a.albums.length, "album"), plural(a.songs, "song"), `mostly ${info.genre}`, years),
        h("button", { class: "btn primary", type: "button", id: "artistPlay", onclick: () => playSongs(songs.map(i => L.songs[i].id)) }, icon("play"), "Play All"),
        IN_APP && a.mbid ? h("a", { class: "btn", id: "profileBtn", "data-addon": "search", href: "#mbartist-" + a.mbid }, icon("search"), "Artist Profile")
          : h("button", { class: "btn", type: "button", "data-addon": "search", onclick: () => { getState.q = a.name; getState.tab = "albums"; go("get"); } }, icon("search"), "Find More by " + a.name)),
      sound,
      h("h2", { class: "section-title" }, "Albums"), h("div", { class: "grid" }, a.albums.map(albumTile)),
      h("h2", { class: "section-title" }, "Songs"), songTable(songs, { artist: false }));
  }

