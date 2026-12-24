// Get Music: the page, live search, artist profiles and album pages from MusicBrainz.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { DEMO, IN_APP, L, addonOn, albumTile, apiReady, artistOf, artists, cover, errText, h, icon, libByMbid, mins, norm, placeholder,
    plural, toast } from "./core.js";
  import { go, route } from "./router.js";
  import { genreExplorer } from "./genres.js";
  import { startDownload } from "./downloads.js";
  import { startRun } from "./activity.js";
  import { importFolder } from "./folders.js";
  // ---------- get music ----------
  // artist: {name, id} narrows song and album searches to one artist (set from an artist's profile)
  export const getState = { q: "", tab: "all", pick: null, edition: null, chosen: null, mode: "search", path: [], artist: null };

  function modeSwitch() {
    return h("div", { class: "mode-switch" }, h("div", { class: "seg", role: "group", "aria-label": "How to find music", "data-addon": "search" },
      [["search", "Search"], ["browse", "Browse by Genre"]].map(([m, t]) => h("button", { type: "button", "aria-pressed": String(getState.mode === m),
        onclick: () => { getState.mode = m; route(); } }, t))),
      h("button", { class: "btn", type: "button", id: "importFolder", title: "Bring in music you already have: a folder, an old library, a device export", onclick: importFolder }, icon("folder"), "Import a Folder"));
  }
  const isYouTube = q => /^(https?:\/\/)?((www|m|music)\.)?(youtube\.com|youtu\.be)\//i.test(q.trim());
  // Spotify / Apple Music links: their song list is read and each song found on YouTube Music (servicelinks.py)
  function serviceLink(q) {
    const m = q.trim().match(/^(?:https?:\/\/)?(open\.spotify\.com|music\.apple\.com)\/(?:[a-z]{2}(?:-[a-z]{2})?\/|intl-[a-z]{2}(?:-[a-z]{2})?\/)?(playlist|album|track|song)\//i);
    if (!m) return null;
    const what = /^(track|song)$/i.test(m[2]) || /[?&]i=\d/.test(q) ? "song" : m[2].toLowerCase();
    return { service: /spotify/i.test(m[1]) ? "Spotify" : "Apple Music", what };
  }
  const serviceHost = q => (q.trim().match(/^(?:https?:\/\/)?(open\.spotify\.com|music\.apple\.com)(?:\/|$)/i) || [])[1];
  export const isLink = q => isYouTube(q) || !!serviceHost(q);
  export const isDemo = q => norm(q).includes("tickets to my downfall") || norm(q).includes("tickets to my");
  // the same heading in Search and Browse by Genre, so the switch under it stays put
  const getHead = () => h("div", { class: "head", style: "margin:0;justify-content:center;text-align:center" }, h("div", {}, h("h1", {}, "Get Music"),
    h("p", { class: "sub" }, "Search, paste a link or browse by genre. phoenixmp3 finds the official album or song, matches it on YouTube Music and tags it properly.")));
  export function viewGet() {
    const searching = addonOn("search");   // off (Preferences > Add-ons): only pasted links
    if (!searching) getState.mode = "search";
    if (getState.mode === "browse") {   // same layout as the Genres tab: chart left, music panel right
      return h("div", {}, h("div", { class: "hero-search" }, getHead(), modeSwitch()), genreExplorer("get", getState));
    }
    const wrap = h("div", {});
    const input = h("input", { id: "getQ", type: "search", value: getState.q, autocomplete: "off",
      placeholder: searching ? "Search for an album, song or artist — or paste a YouTube, Spotify or Apple Music link" : "Paste a YouTube, Spotify or Apple Music link",
      "aria-label": searching ? "Search or paste a link" : "Paste a link" });
    const out = h("div", {});
    const tabs = h("div", { class: "seg", role: "group", "aria-label": "Result type" },
      ["all", "albums", "songs", "artists"].map(t => h("button", { type: "button", "aria-pressed": String(getState.tab === t),
        onclick: () => { getState.tab = t; getState.pick = null; draw(); } }, t[0].toUpperCase() + t.slice(1))));
    const filterBox = h("div", { class: "artist-filter" });
    function draw() {
      [...tabs.children].forEach(b => b.setAttribute("aria-pressed", String(b.textContent.toLowerCase() === getState.tab)));
      const ar = getState.artist;
      filterBox.replaceChildren(ar && getState.tab !== "artists" ? h("span", { class: "chip acc", id: "artistFilter" }, `Only ${ar.name}`,
        h("button", { type: "button", "aria-label": "Search every artist", onclick: () => { getState.artist = null; draw(); } }, "×")) : "");
      const q = getState.q.trim();
      if (!q) { out.replaceChildren(); tabs.hidden = true; return; }
      if (isLink(q)) { tabs.hidden = true; out.replaceChildren(linkCard(q)); return; }
      if (!searching) { tabs.hidden = true; out.replaceChildren(h("div", { class: "empty" }, "Search is switched off in Preferences > Add-ons: paste a link instead.")); return; }
      tabs.hidden = false;
      if (IN_APP) { out.replaceChildren(liveResults(q)); return; }
      if (getState.pick != null && ["all", "albums"].includes(getState.tab) && isDemo(q)) { out.replaceChildren(releaseView()); return; }
      out.replaceChildren(resultsList(q));
    }
    // In the app every search asks MusicBrainz (one request a second), so wait until typing stops
    let typing;
    input.addEventListener("input", () => {
      getState.q = input.value; getState.pick = null;
      clearTimeout(typing);
      if (IN_APP && !isLink(input.value)) typing = setTimeout(draw, 450); else draw();
    });
    input.addEventListener("paste", () => setTimeout(() => { getState.q = input.value; draw(); }, 0));
    wrap.append(h("div", { class: "hero-search" },
      getHead(),
      modeSwitch(),
      h("div", { class: "big-input" }, icon("search"), input),
      IN_APP ? null : h("div", { class: "tries" }, ["tickets to my downfall", "fade into you", "https://music.youtube.com/playlist?list=…"].map(t =>   // the mockup's sample searches
        h("button", { type: "button", onclick: () => { getState.q = t; getState.pick = null; getState.artist = null; input.value = t; draw(); } },
          t.startsWith("http") ? "Paste a link" : t))),
      h("div", { style: "display:flex;justify-content:center" }, tabs), filterBox), out);
    draw();
    setTimeout(() => input.focus(), 0);
    return wrap;
  }
  function libraryMatches(q) {
    const f = norm(q); if (!f) return [];
    return L.albums.filter(al => norm(`${al.name} ${al.artist}`).includes(f) || f.includes(norm(al.name)) && norm(al.name).length > 5).slice(0, 4);
  }
  function resultsList(q) {
    const box = h("div", { class: "results" });
    const lib = libraryMatches(q);
    const libAlbum = name => L.albums.find(al => norm(al.name) === norm(name));
    if (getState.tab === "albums" || getState.tab === "all") {
      if (isDemo(q)) {
        DEMO.albums.forEach((r, i) => {
          const mine = libAlbum(r.title);
          box.append(h("button", { class: "res", type: "button", onclick: () => { getState.pick = i; getState.edition = DEMO.editions.findIndex(e => e.default); getState.chosen = null; route(); } },
            mine && i === 0 ? cover(mine) : placeholder(r.title),
            h("div", {}, h("b", {}, r.title), h("small", {}, `${r.type || "Album"} · ${r.artist} · ${r.year || "?"}`)),
            i === 0 && mine ? h("span", { class: "chip ok" }, icon("check"), "Some in library") : h("span", { class: "chip mute" }, `Match ${r.score}%`)));
        });
      } else {
        box.append(h("p", { class: "note", style: "padding:6px 10px" }, "In the app this searches MusicBrainz live. This mockup has one sample search: try “tickets to my downfall”."));
      }
    } else if (getState.tab === "songs") {
      const sample = [
        { t: "Fade Into You", a: "Mazzy Star", al: "So Tonight That I Might See", y: 1993, len: 295 },
        { t: "Fade Into You (live)", a: "Mazzy Star", al: "KCRW session", y: 1993, len: 196, v: true },
      ];
      if (norm(q).includes("fade")) sample.forEach(r => box.append(h("button", { class: "res", type: "button", onclick: () => startRun([{ t: r.t, a: r.a, al: r.al }], "Fade Into You") },
        placeholder(r.al), h("div", {}, h("b", {}, r.t), h("small", {}, `${r.a} · ${r.al} · ${r.y} · ${mins(r.len)}`)),
        r.v ? h("span", { class: "chip warn" }, "Live version") : h("span", { class: "chip acc" }, icon("get"), "Get"))));
      else box.append(h("p", { class: "note", style: "padding:6px 10px" }, "Song search runs live in the app. Sample: try “fade into you”."));
    } else {
      const ar = artists.filter(a => norm(a.name).includes(norm(q))).slice(0, 6);
      ar.forEach(a => box.append(h("button", { class: "res", type: "button", onclick: () => go("artist-" + a.id) },
        a.albums[0].cover ? h("img", { class: "art", src: a.albums[0].cover, alt: "", style: "border-radius:50%" }) : placeholder(a.name),
        h("div", {}, h("b", {}, a.name), h("small", {}, `In your library · ${plural(a.songs, "song")}`)), h("span", { class: "chip ok" }, icon("check"), "In library"))));
      if (!ar.length) box.append(h("p", { class: "note", style: "padding:6px 10px" }, "Artist search with their full discography runs live in the app."));
    }
    if (lib.length && (getState.tab === "albums" || getState.tab === "all")) {
      box.append(h("h2", { class: "section-title" }, "Already in your library"));
      lib.forEach(al => box.append(h("button", { class: "res", type: "button", onclick: () => go("album-" + al.id) }, cover(al),
        h("div", {}, h("b", {}, al.name), h("small", {}, `${al.artist} · ${plural(al.songs.length, "song")}`)), h("span", { class: "chip ok" }, icon("check"), "In library"))));
    }
    return box;
  }
  function releaseView() {
    const rel = DEMO.release, mine = L.albums.find(al => norm(al.name) === norm(rel.title));
    const have = new Set(L.songs.filter(s => norm(s.a).includes("mgk") || norm(s.a).includes("machine gun kelly")).map(s => norm(s.t)));
    const ed = DEMO.editions[getState.edition] || DEMO.editions[0];
    const tracks = DEMO.tracks.slice(0, Math.min(ed.tracks, DEMO.tracks.length));
    const extra = Math.max(0, ed.tracks - DEMO.tracks.length);
    const status = t => have.has(norm(t.title)) ? "have" : (t.n === 9 ? "unsure" : "found");
    if (!getState.chosen) getState.chosen = new Set(tracks.filter(t => status(t) === "found").map(t => t.n));
    const box = h("div", { class: "release" });
    const count = h("b", {});
    const dlBtn = h("button", { class: "btn primary", type: "button" }, icon("get"), "Download");
    const refresh = () => { const n = getState.chosen.size; count.textContent = n ? plural(n, "song") + " to download" : "Nothing selected"; dlBtn.disabled = !n; };
    dlBtn.addEventListener("click", () => {
      const pick = tracks.filter(t => getState.chosen.has(t.n)).map(t => ({ t: t.title, a: "mgk", al: rel.title }));
      startRun(pick, rel.title);
    });
    box.append(h("button", { class: "btn ghost", type: "button", onclick: () => { getState.pick = null; route(); } }, "‹ All results"));
    box.append(h("div", { class: "album-hero", style: "margin-top:12px" }, mine ? cover(mine) : placeholder(rel.title),
      h("div", {},
        h("p", { class: "meta" }, `${rel.type} · ${rel.year} · MusicBrainz`),
        h("h1", {}, rel.title), h("span", { class: "by" }, rel.artist),
        h("p", { class: "note" }, "Edition"),
        h("div", { class: "editions", role: "group", "aria-label": "Edition" }, DEMO.editions.map((e, i) => h("button", {
          class: "ed", type: "button", "aria-pressed": String(i === getState.edition),
          onclick: () => { getState.edition = i; getState.chosen = null; route(); } },
          e.default ? "Standard" : (e.tracks > 20 ? "Deluxe" : "Expanded"), h("small", {}, `${e.tracks} tracks · ${e.formats.join(", ")}`)))))));
    box.append(h("div", { class: "row", style: "margin-bottom:10px" },
      h("span", { class: "chip ok" }, icon("check"), `${tracks.filter(t => status(t) === "have").length} in your library`),
      h("span", { class: "chip acc" }, icon("play"), `${tracks.filter(t => status(t) === "found").length} found on YouTube Music`),
      h("span", { class: "chip warn" }, icon("q"), "1 to check"),
      extra ? h("span", { class: "chip mute" }, `${extra} more tracks load in the app`) : null));
    box.append(h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, h("th", { style: "width:34px" }, ""), h("th", { class: "num" }, "#"), h("th", {}, "Title"), h("th", {}, "Status"), h("th", { class: "time" }, "Time"))),
      h("tbody", {}, tracks.map(t => {
        const st = status(t);
        const cb = h("input", { type: "checkbox", class: "chk", "aria-label": "Download " + t.title, checked: getState.chosen.has(t.n), disabled: st === "have" });
        cb.addEventListener("change", () => { cb.checked ? getState.chosen.add(t.n) : getState.chosen.delete(t.n); refresh(); });
        return h("tr", { class: "r" }, h("td", {}, cb), h("td", { class: "num" }, t.n), h("td", {}, t.title),
          h("td", {}, st === "have" ? h("span", { class: "chip ok" }, icon("check"), "In library")
            : st === "unsure" ? h("span", { class: "chip warn", title: "MusicBrainz has no length for it, so only the title and artist matched" }, icon("q"), "Check match")
            : h("span", { class: "chip acc" }, icon("play"), "Album playlist")),
          h("td", { class: "time" }, t.length ? mins(t.length) : "–"));
      }))));
    box.append(h("div", { class: "sticky-foot" }, h("div", {}, count, h("p", { class: "note" }, "Tagged with this exact album, track numbers and year. Songs you already have are skipped.")), dlBtn));
    refresh();
    return box;
  }
  // ---------- live search, artist profiles and album pages (the app; MusicBrainz + Last.fm via Python) ----------
  const caa = id => `https://coverartarchive.org/release-group/${id}/front-250`;
  const compact = n => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
  export const sep = (...parts) => parts.filter(p => p != null && p !== "").flatMap((p, i) => i ? [" · ", p] : [p]);
  const artistLink = (name, id) => id ? h("a", { href: "#mbartist-" + id }, name) : name;
  function remoteArt(url, label, cls = "art") {   // a picture from the web, or the coloured letter if it won't load
    if (!url) return placeholder(label, cls + " art-ph");
    const img = h("img", { class: cls, src: url, alt: "", loading: "lazy" });
    img.addEventListener("error", () => img.replaceWith(placeholder(label, cls + " art-ph")), { once: true });
    return img;
  }
  const asked = new Map();   // answers already asked for this session; failures are forgotten so Try Again asks again
  function ask(key, call) {
    if (!asked.has(key)) {
      const p = apiReady.then(call);
      asked.set(key, p);
      p.catch(() => asked.delete(key));
    }
    return asked.get(key);
  }
  export function later(promise, render, waitText) {   // a box that shows a spinner until the answer comes
    const box = h("div", {}, h("div", { class: "loading" }, h("span", { class: "spinner", "aria-hidden": "true" }), waitText));
    promise.then(d => { if (box.isConnected) box.replaceChildren(render(d)); },
      e => { if (box.isConnected) box.replaceChildren(h("div", { class: "empty" }, `Couldn't load it (${errText(e)}). `,
        h("button", { class: "btn small", type: "button", onclick: () => route() }, "Try Again"))); });
    return box;
  }
  // "Summertime (feat. Louis Armstrong)" in the library is "Summertime" on MusicBrainz
  const songTitle = t => norm((t || "").replace(/\s*[([](feat|ft|featuring|with)\.?\s[^)\]]*[)\]]/gi, ""));
  function libSongs(title, artistId, names) {   // library songs with this title by this artist
    const t = songTitle(title), ns = (names || []).map(norm).filter(Boolean);
    return L.songs.filter(s => songTitle(s.t) === t && ((artistId && s.aid === artistId) || ns.some(n => norm(s.a).includes(n))));
  }
  const libHas = (title, artistId, names) => libSongs(title, artistId, names).length > 0;
  function ownedBy(title, artist) {   // stricter than ownedAlbum: the artist has to match too
    const t = norm(title), a = norm(artist);
    return a ? L.albums.find(al => norm(al.name) === t && (norm(al.artist).includes(a) || a.includes(norm(al.artist)))) : null;
  }
  function searchBy(p, tab, q) {
    Object.assign(getState, { mode: "search", tab, q, pick: null, artist: { name: p.name, id: p.id } });
    go("get");
  }

  function liveRow(art, title, sub, chip, open) {
    return h("div", { class: "res live" }, art,
      h("div", {}, h("button", { class: "res-main", type: "button", onclick: open }, h("b", {}, title)), h("small", {}, sub)),
      chip || h("span", {}));
  }
  let mbFocus = null;   // {album, rec, title}: the song picked in a song search, preselected on its album page
  function albumResult(r) {
    const own = ownedBy(r.title, r.artist);
    return liveRow(own ? cover(own) : remoteArt(caa(r.id), r.title), r.title,
      sep([r.type || "Album", ...r.secondary].join(" + "), artistLink(r.artist, r.artist_id), r.year),
      own ? h("span", { class: "chip ok" }, icon("check"), `${plural(own.songs.length, "song")} in library`) : null,
      () => { mbFocus = null; go("mbalbum-" + r.id); });
  }
  // the popular source's count, short: "7.8M plays", "83K monthly listeners" (r.unit: YouTube Music's or Last.fm's)
  const listeners = (n, unit) => !n ? "" : (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n)) + " " + (unit || "listeners");
  function songResult(r) {
    const have = libHas(r.title, r.artist_id, r.artist_names);
    return liveRow(remoteArt(r.album_id && caa(r.album_id), r.album || r.title), r.title,
      sep(artistLink(r.artist, r.artist_id), r.album, r.year, r.length ? mins(r.length) : "", listeners(r.listeners, r.unit)),
      have ? h("span", { class: "chip ok" }, icon("check"), "In library") : r.disambiguation ? h("span", { class: "chip mute" }, r.disambiguation) : null,
      () => {
        if (!r.album_id) { toast("MusicBrainz doesn't list an album for this recording"); return; }
        mbFocus = { album: r.album_id, rec: r.id, title: r.title }; go("mbalbum-" + r.album_id);
      });
  }
  function artistResult(r) {
    const mine = libByMbid.get(r.id);
    const art = mine && mine.albums[0].cover ? h("img", { class: "art round", src: mine.albums[0].cover, alt: "" }) : placeholder(r.name, "art art-ph round");
    return liveRow(art, r.name, sep(listeners(r.listeners, r.unit), r.type, r.area, r.years, r.disambiguation),
      mine ? h("span", { class: "chip ok" }, icon("check"), `In library · ${plural(mine.songs, "song")}`) : null,
      () => go("mbartist-" + r.id));
  }
  // one search, cached for the session and shared by All and the single tabs
  function searchRows(tab, q) {
    const ar = tab !== "artists" && getState.artist ? getState.artist.name : null;
    const key = ["search", tab, q.toLowerCase(), (ar || "").toLowerCase()].join("\u0000");
    return ask(key, () => window.pywebview.api.search(tab, q, ar));
  }
  const RESULT_ROW = { albums: r => albumResult(r), songs: r => songResult(r), artists: r => artistResult(r) };
  function libraryRows(q, box) {   // albums you already have that match the search
    const lib = libraryMatches(q);
    if (!lib.length) return;
    box.append(h("h2", { class: "section-title" }, "Already in your library"));
    lib.forEach(al => box.append(h("button", { class: "res", type: "button", onclick: () => go("album-" + al.id) }, cover(al),
      h("div", {}, h("b", {}, al.name), h("small", {}, `${al.artist} · ${plural(al.songs.length, "song")}`)), h("span", { class: "chip ok" }, icon("check"), "In library"))));
  }
  function liveResults(q) {
    const tab = getState.tab, ar = tab !== "artists" && getState.artist ? getState.artist.name : null;
    if (tab === "all") return allResults(q);
    return h("div", { id: "liveResults" }, later(searchRows(tab, q), rows => {
      const box = h("div", { class: "results" });
      if (!rows.length) box.append(h("p", { class: "empty" }, `MusicBrainz found no ${tab} for “${q}”${ar ? ` by ${ar}` : ""}.`));
      rows.forEach(r => box.append(RESULT_ROW[tab](r)));
      if (tab === "albums") libraryRows(q, box);
      return box;
    }, "Searching MusicBrainz…"));
  }
  // All (the default): the best few of each kind, each with See All (its own tab); a kind with nothing found drops out
  const ALL_SHOWN = { artists: 3, albums: 4, songs: 5 };
  function allResults(q) {
    const ar = getState.artist ? getState.artist.name : null;
    const kinds = Object.keys(ALL_SHOWN).filter(k => !(k === "artists" && ar));
    const box = h("div", { class: "results", id: "liveResults" });
    const none = h("p", { class: "empty", hidden: true }, `MusicBrainz found nothing for “${q}”${ar ? ` by ${ar}` : ""}.`);
    const counts = kinds.map(kind => {
      const name = kind[0].toUpperCase() + kind.slice(1);
      const rowsP = searchRows(kind, q);
      const sec = h("section", { class: "all-sec", "aria-label": name },
        h("div", { class: "all-head" }, h("h2", { class: "section-title" }, name),
          h("button", { class: "btn ghost small", type: "button", onclick: () => { getState.tab = kind; getState.pick = null; route(); } }, `See All ${name}`)),
        later(rowsP, rows => { if (!rows.length) sec.remove(); return h("div", {}, rows.slice(0, ALL_SHOWN[kind]).map(RESULT_ROW[kind])); }, `Searching ${kind}…`));
      box.append(sec);
      return rowsP.then(rows => rows.length, () => 1);   // a failed search keeps its section, with Try Again
    });
    box.append(none);
    Promise.all(counts).then(n => { if (box.isConnected && !n.some(Boolean)) none.hidden = false; });
    libraryRows(q, box);
    return box;
  }

  export function viewMbArtist(id) {
    if (!IN_APP) return h("div", { class: "empty" }, "Artist profiles load in the app.");
    return later(ask("artist\u0000" + id, () => window.pywebview.api.artist_profile(id)), artistProfile, "Loading the artist…");
  }
  function releaseTile(r, p) {
    const own = ownedBy(r.title, p.name);
    return h("a", { class: "tile", href: "#mbalbum-" + r.id },
      h("div", { class: "art-wrap" }, own ? cover(own) : remoteArt(caa(r.id), r.title), own ? h("span", { class: "chip ok owned" }, icon("check"), `${plural(own.songs.length, "song")} in library`) : null),
      h("span", { class: "t1" }, r.title), h("span", { class: "t2" }, r.year || ""));
  }
  function artistProfile(p) {
    const mine = libByMbid.get(p.id) || artistOf(p.name);
    const where = p.from && p.area && p.from !== p.area ? `${p.from}, ${p.area}` : (p.from || p.area);
    const years = p.years ? (p.years.endsWith("–") ? p.years + "present" : p.years) : "";
    const frag = h("div", { class: "profile", id: "profile" });
    frag.append(h("section", { class: "profile-hero", "aria-label": p.name },
      p.photo ? h("div", { class: "wash", style: `background-image:url("${p.photo}")` }) : null,
      p.photo ? remoteArt(p.photo, p.name, "photo") : placeholder(p.name, "art-ph"),
      h("div", {},
        h("p", { class: "kind" }, p.type || "Artist"),
        h("h1", {}, p.name),
        h("p", { class: "facts" }, sep(where, years, p.disambiguation, p.listeners ? `${compact(p.listeners)} listeners on ${p.listeners_from || "Last.fm"}` : "")),
        p.tags.length ? h("div", { class: "tags" }, p.tags.map(t => h("span", { class: "chip mute" }, t))) : null,
        h("div", { class: "row" },
          mine ? h("a", { class: "btn", href: "#artist-" + mine.id }, icon("check"), `In Your Library · ${plural(mine.songs, "song")}`) : null,
          h("button", { class: "btn", type: "button", onclick: () => searchBy(p, "songs", "") }, icon("search"), "Search Their Songs")))));
    if (p.bio) {
      const bio = h("div", { class: "bio" }, h("p", {}, p.bio));
      const more = h("button", { type: "button", onclick: () => { bio.classList.toggle("open"); more.textContent = bio.classList.contains("open") ? "Less" : "More"; } }, "More");
      bio.append(more);
      // Wikipedia's text is CC BY-SA: say where it's from and link the article
      const wiki = p.bio_from && p.bio_from.site === "Wikipedia" && p.bio_from.title;
      if (wiki) bio.append(" · ", h("button", { type: "button", title: "Open the article in your browser",
        onclick: () => IN_APP && window.pywebview.api.open_wikipedia(wiki).catch(err => toast(`Couldn't open it (${errText(err)})`)) }, "From Wikipedia"));
      frag.append(bio);
    }
    if (p.top.length) {
      const plays = p.top_from ? `Most played on ${p.top_from}` : "";
      frag.append(h("h2", { class: "section-title", title: plays }, "Top Songs"), h("div", { class: "top-songs" }, p.top.map((t, i) => {
        const have = libHas(t.title, p.id, [p.name]);
        return h("button", { class: "top-song", type: "button", title: "Find this song on MusicBrainz", onclick: () => searchBy(p, "songs", t.title) },
          h("span", { class: "n" }, i + 1), h("span", {}, h("b", {}, t.title), h("small", {}, `${compact(t.plays)} plays`)),
          have ? h("span", { class: "chip ok" }, icon("check"), "In library") : h("span", { class: "chip acc" }, icon("search"), "Find"));
      })));
    }
    const section = (title, rows, limit) => {
      if (!rows.length) return [];
      const grid = h("div", { class: "grid" });
      const fill = all => grid.replaceChildren(...(all ? rows : rows.slice(0, limit)).map(r => releaseTile(r, p)));
      fill(false);
      const more = rows.length > limit ? h("button", { class: "btn ghost small", type: "button", onclick: e => { fill(true); e.currentTarget.remove(); } }, `Show All ${rows.length}`) : null;
      return [h("h2", { class: "section-title" }, title, more), grid];
    };
    frag.append(...section("Albums", p.albums, 18), ...section("EPs", p.eps, 12), ...section("Singles", p.singles, 12));
    if (mine) frag.append(h("h2", { class: "section-title" }, "In Your Library"), h("div", { class: "grid" }, mine.albums.map(albumTile)));
    if (!p.albums.length && !p.eps.length && !p.singles.length) frag.append(h("p", { class: "empty" }, "MusicBrainz lists no albums, EPs or singles of their own."));
    if (p.problems.length) frag.append(h("p", { class: "note", style: "margin-top:20px" }, "Not shown this time: " + p.problems.join(", ")));
    return frag;
  }

  const mbEdition = new Map();   // album id -> the edition (release id) picked on its page
  export function viewMbAlbum(gid) {
    if (!IN_APP) return h("div", { class: "empty" }, "Album pages load in the app.");
    return later(ask("album\u0000" + gid, () => window.pywebview.api.album_page(gid)), d => {
      const rel = mbEdition.get(gid);
      if (!rel || rel === d.release.id) return albumPage(gid, d, d);
      return later(ask("release\u0000" + rel, () => window.pywebview.api.release_tracks(rel)), t => albumPage(gid, d, t), "Loading that edition…");
    }, "Loading the album…");
  }
  function editionName(e, all) {
    const std = (all.find(x => x.default) || all[0]).tracks, most = Math.max(...all.map(x => x.tracks));
    return e.default ? "Standard" : e.tracks < std ? "Shorter" : e.tracks === most ? "Deluxe" : "Expanded";
  }
  function albumPage(gid, d, cur) {
    const rel = cur.release, tracks = cur.tracks;
    const own = ownedBy(rel.title, rel.artist);
    const mine = tracks.map(t => libSongs(t.title, rel.artist_id, (t.artist_names || []).concat(rel.artist_names || [rel.artist])));
    const have = mine.map(m => m.length > 0);
    // a song you have, but filed under another album (a compilation, a single): it isn't downloaded again,
    // so say where it is, or the album looks incomplete with nothing left to tick
    const elsewhere = mine.map(m => m.length && !m.some(s => norm(s.al) === norm(rel.title)) ? m[0].al || "no album" : null);
    // the same song can be a different recording on this edition, so fall back to its title
    const focusAt = () => { const byRec = tracks.findIndex(t => t.recording_id === mbFocus.rec); return byRec >= 0 ? byRec : tracks.findIndex(t => norm(t.title) === norm(mbFocus.title)); };
    const focus = mbFocus && mbFocus.album === gid ? focusAt() : -1;
    const chosen = new Set(focus >= 0 ? (have[focus] ? [] : [focus]) : tracks.map((_, i) => i).filter(i => !have[i]));
    const total = tracks.reduce((s, t) => s + (t.length || 0), 0);
    const box = h("div", { class: "release", id: "albumPage" });
    const count = h("b", {});
    const dlBtn = h("button", { class: "btn primary", type: "button", id: "albumDownload",
      onclick: () => startDownload({ kind: "album", release_id: rel.id, picks: [...chosen].sort((a, b) => a - b) }) }, icon("get"), "Download");
    const refresh = () => { count.textContent = chosen.size ? plural(chosen.size, "song") + " to download" : "Nothing selected"; dlBtn.disabled = !chosen.size; showAll(); };
    box.append(h("button", { class: "btn ghost", type: "button", onclick: () => history.length > 1 ? history.back() : go("get") }, "‹ Back"));
    box.append(h("div", { class: "album-hero", style: "margin-top:12px" }, own ? cover(own) : remoteArt(caa(gid), rel.title),
      h("div", {},
        h("p", { class: "meta" }, sep(rel.type || "Album", rel.year, "MusicBrainz")),
        h("h1", {}, rel.title),
        rel.artist_id ? h("a", { class: "by", href: "#mbartist-" + rel.artist_id, id: "albumArtist" }, rel.artist) : h("span", { class: "by" }, rel.artist),
        rel.edition && rel.edition !== rel.title ? h("p", { class: "note" }, rel.edition) : null,
        d.editions.length > 1 ? [h("p", { class: "note", style: "margin-top:6px" }, "Edition"),
          h("div", { class: "editions", role: "group", "aria-label": "Edition" }, d.editions.map(e => h("button", {
            class: "ed", type: "button", "aria-pressed": String(e.release === rel.id),
            onclick: () => { mbEdition.set(gid, e.release); route(); } },
            editionName(e, d.editions), h("small", {}, `${e.tracks} tracks · ${e.formats.slice(0, 2).join(", ")}`))))] : null)));
    const nHave = have.filter(Boolean).length, nElse = elsewhere.filter(Boolean).length;
    box.append(h("div", { class: "row", style: "margin-bottom:10px" },
      nHave ? h("span", { class: "chip ok", id: "albumHave" }, icon("check"), `${nHave} in your library`
        + (nElse ? ` · ${nElse} filed under another album` : "")) : null,
      h("span", { class: "chip mute" }, `${plural(tracks.length, "track")}${total ? ` · ${Math.round(total / 60)} min` : ""}`)));
    const discs = rel.discs > 1;
    // the header box ticks or unticks every track you don't have yet (half-ticked when some are)
    const pickable = tracks.map((_, i) => i).filter(i => !have[i]), boxes = [];
    const allCb = h("input", { type: "checkbox", class: "chk", id: "albumAll", "aria-label": "Select all songs", title: "Select all / none", disabled: !pickable.length });
    allCb.addEventListener("change", () => {
      pickable.forEach(i => allCb.checked ? chosen.add(i) : chosen.delete(i));
      boxes.forEach(([i, cb]) => { cb.checked = chosen.has(i); });
      refresh();
    });
    function showAll() { const n = pickable.filter(i => chosen.has(i)).length; allCb.checked = !!n && n === pickable.length; allCb.indeterminate = n > 0 && n < pickable.length; }
    box.append(h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, h("th", { style: "width:34px" }, allCb), h("th", { class: "num" }, "#"), h("th", {}, "Title"), h("th", {}, ""), h("th", { class: "time" }, "Time"))),
      h("tbody", {}, tracks.map((t, i) => {
        const cb = h("input", { type: "checkbox", class: "chk", "aria-label": "Download " + t.title, checked: chosen.has(i), disabled: have[i] });
        boxes.push([i, cb]);
        cb.addEventListener("change", () => { cb.checked ? chosen.add(i) : chosen.delete(i); refresh(); });
        const feat = t.artist && norm(t.artist) !== norm(rel.artist) ? t.artist : null;
        return h("tr", { class: "r" + (i === focus ? " focus" : "") }, h("td", {}, cb), h("td", { class: "num" }, discs ? `${t.disc}-${t.n}` : t.n),
          h("td", {}, t.title, feat ? h("span", { class: "dim" }, " · " + feat) : null),
          h("td", {}, have[i] ? h("span", { class: "chip ok", title: elsewhere[i] ? `You have it, filed under “${elsewhere[i]}”` : "" },
            icon("check"), elsewhere[i] ? `In library · on ${elsewhere[i]}` : "In library") : null),
          h("td", { class: "time" }, t.length ? mins(t.length) : "–"));
      }))));
    box.append(h("div", { class: "sticky-foot" }, h("div", {}, count, h("p", { class: "note" }, "Tagged with this exact album, track numbers and year. Songs you already have are skipped.")), dlBtn));
    refresh();
    return box;
  }

  const fullUrl = q => /^https?:\/\//i.test(q.trim()) ? q.trim() : "https://" + q.trim();
  function serviceCard(q, sv) {
    const about = sv.what === "song" ? "The song is looked for on YouTube Music: the same artist, the same version and about the same length. Then it's downloaded and tagged from MusicBrainz."
      : `Every song ${sv.what === "album" ? "on the album" : "in the playlist"} is looked for on YouTube Music: the same artist, the same version and about the same length. `
        + "Songs with no safe match are listed, never swapped for something else. Then they're downloaded and tagged from MusicBrainz.";
    const limits = sv.what === "playlist" ? `The playlist has to be public${sv.service === "Apple Music" ? " (shared)" : ""}. `
      + `${sv.service} shows only the first 100 songs of a playlist to someone who isn't signed in, so that's all that can be read.` : "";
    return h("div", { class: "linkcard" }, h("div", { class: "yt" }, icon(sv.what === "song" ? "play" : "list")),
      h("div", {}, h("b", {}, `${sv.service} ${sv.what}`),
        h("p", { class: "note" }, about), limits ? h("p", { class: "note" }, limits) : null,
        h("div", { class: "row", style: "margin-top:10px" },
          h("button", { class: "btn primary", type: "button", id: "linkDownload",
            onclick: () => IN_APP ? startDownload({ kind: "service", url: fullUrl(q) }) : toast("The app reads the song list, then finds each song on YouTube Music") },
            icon("get"), "Download"))));
  }
  function linkCard(q) {
    const sv = serviceLink(q);
    if (sv) return serviceCard(q, sv);
    const host = serviceHost(q);
    if (host) return h("div", { class: "linkcard" }, h("div", { class: "yt" }, icon("list")),
      h("div", {}, h("b", {}, `${/spotify/i.test(host) ? "Spotify" : "Apple Music"} link`),
        h("p", { class: "note" }, "Paste the link of a playlist, album or song. In the app: Share, then Copy Link.")));
    const isList = /list=/.test(q);
    return h("div", { class: "linkcard" }, h("div", { class: "yt" }, icon(isList ? "list" : "play")),
      h("div", {}, h("b", {}, isList ? "YouTube playlist" : "YouTube video"),
        h("p", { class: "note" }, IN_APP ? (isList ? "Every song in the playlist you don't have yet. Each is tagged from MusicBrainz after it downloads."
          : "One song. It's tagged from MusicBrainz after it downloads.")
          : isList ? "Preview shows every song in the playlist and which ones you already have." : "One song. It's tagged from MusicBrainz after it downloads."),
        IN_APP ? h("div", { class: "row", style: "margin-top:10px" },
          h("button", { class: "btn primary", type: "button", id: "linkDownload",
            onclick: () => startDownload({ kind: "links", urls: [fullUrl(q)] }) }, icon("get"), "Download"))
        : h("div", { class: "row", style: "margin-top:10px" },
          h("button", { class: "btn", type: "button", onclick: () => toast("Preview lists the songs before anything downloads") }, "Preview"),
          h("button", { class: "btn primary", type: "button", onclick: () => startRun([{ t: "Holocene", a: "Bon Iver", al: "Bon Iver, Bon Iver" }, { t: "White Winter Hymnal", a: "Fleet Foxes", al: "Fleet Foxes" }, { t: "Stick Season", a: "Noah Kahan", al: "Stick Season" }], "YouTube playlist") }, icon("get"), "Download"),
          h("label", { class: "row note", style: "gap:6px" }, h("input", { type: "checkbox", class: "chk", id: "savePl" }), "Save to Synced Playlists"))));
  }

