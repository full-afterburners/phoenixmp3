// New Playlist: the Playlist Builder's start. Two ways to build, side by side: from sound measurements (the
// standard: a song, album, artist, mood, words or a loop on the map, then 8 songs at a time to keep or skip, each
// answer teaching the playlist model) or by hand (an empty list next to your library). Opens blank.
// The design: dev/gui-mockup/new-playlist (approved v8); why 8, 2 per artist and skips: its sim/RESULTS.md.
// One of the page's plain scripts, loaded in a fixed order by index.html; they share one scope.
"use strict";
  const NP_BATCH = 8, NP_PER_ARTIST = 2;   // 8 at a time, a couple per artist in each 8 (the artist's page has the rest)
  const NP_MOODS = ["rainy", "calm", "sad", "happy", "focus", "acoustic", "gym", "party", "instrumental", "rap", "electronic"];
  // words that mean a measurement (key, direction, what it means): "electronic" is how it sounds, before any tag
  const NP_MEASURED = {
    electronic: ["el", 1, "electronic sounds"], acoustic: ["el", -1, "acoustic instruments"], danceable: ["dn", 1, "danceable"],
    dance: ["dn", 1, "danceable"], loud: ["e", 1, "loud"], energetic: ["e", 1, "loud"], intense: ["e", 1, "loud"],
    quiet: ["e", -1, "quiet"], soft: ["e", -1, "quiet"], gentle: ["e", -1, "quiet"], fast: ["t", 1, "fast"], upbeat: ["t", 1, "fast"],
    slow: ["t", -1, "slow"], bright: ["b", 1, "bright"], warm: ["b", -1, "warm"], dark: ["m", -1, "darker mood"], moody: ["m", -1, "darker mood"],
    sunny: ["m", 1, "brighter mood"], rapping: ["r", 1, "rapping"], vocals: ["v", 1, "lots of singing"], singing: ["v", 1, "lots of singing"],
    groovy: ["d", 1, "a strong beat"], beat: ["d", 1, "a strong beat"] };
  const NP_NOISE = new Set(["a", "an", "the", "and", "with", "of", "for", "to", "some", "songs", "song", "music", "like", "vibes", "vibe", "kind"]);
  // picks: songs you chose; kept/skipped: your answers; batch: the 8 on screen ({id, v: "" | "yes" | "no"}); passed: shown
  // and left unanswered by Others (they come back later); manual: the by-hand list
  // Running: songs whose measured tempo is within NP_RUN.gap of your pace's steps a minute (or half of it), loud with a
  // clear beat (ranked in your library). A song measured at HALF your stride is either a fast song the tempo reader halved
  // (Basket Case at 88) or a slow song (Slow Dancing in the Dark at 89): tempo can't tell them apart, so those also need a
  // driving, danceable beat (heard dance + pulse, halfDance; songs not heard yet: a very clear beat, halfBeat). cadence 0 = off.
  const NP_RUN = { start: 165, min: 120, max: 220, gap: .04, energy: .55, beat: .45, halfDance: .45, halfBeat: .6 };
  const NP_PACES = [["Easy jog", 155], ["Steady run", 165], ["Fast run", 175], ["Sprint", 185]];
  function npRunTest(c) {
    const at = (s, k) => Math.abs(s.bpm * k - c) / c <= NP_RUN.gap;
    return s => s.bpm > 0 && s.e >= NP_RUN.energy && s.d >= NP_RUN.beat
      && (at(s, 1) || at(s, .5) || (at(s, 2) && (s.ls ? s.dn >= NP_RUN.halfDance : s.d >= NP_RUN.halfBeat)));
  }
  const npPaceName = c => (NP_PACES.find(([, v]) => v === c) || [`${c} steps a minute`])[0];
  const NP = { picks: [], kept: [], skipped: new Set(), passed: new Set(), batch: [], held: new Map(), mood: "", words: "", area: null, cadence: 0,
    q: "", round: 0, how: "", lean: "", ask: 0, manual: [], lib: { tab: "albums", q: "", open: -1 } };

  // ---- the playlist model (sound_measuring/playlist.py through Api.playlist_model). Outside the app (the mockup)
  // the page ranks by its own likeness instead. Answers: {mode, suggest: [[id, score]], misfits, floor, sure, words} ----
  const NP_MAX_IDS = 5000;   // sound_measuring.playlist.MAX_IDS: the model takes this many of each list (the latest skips)
  function npModel(ids, skips = [], exclude = [], judge = false) {
    if (IN_APP) return apiReady.then(() => window.pywebview.api.playlist_model(ids.slice(0, NP_MAX_IDS), skips.slice(-NP_MAX_IDS), exclude.slice(-NP_MAX_IDS), judge));
    const yes = ids.map(i => BX.byId.get(i)).filter(Boolean), no = skips.map(i => BX.byId.get(i)).filter(Boolean), out = new Set([...ids, ...skips, ...exclude]);
    const mean = (c, list) => list.length ? list.reduce((t, o) => t + vibeSim(c, o), 0) / list.length : 0;
    const suggest = yes.length ? BX.S.filter(c => !out.has(c.id)).map(c => [c.id, mean(c, yes) - .7 * mean(c, no)]).sort((a, b) => b[1] - a[1]).slice(0, 2000) : [];
    return Promise.resolve({ mode: yes.length ? "near" : "fallback", suggest, misfits: [], floor: null, sure: null, words: { leans: [], steady: [], like: [] } });
  }
  // "Hide songs already in a playlist": the 8, suggestions and Refill leave out songs in any playlist file (finding
  // songs you never put anywhere). of: {id: [names]} from inPlaylists(), read when the Builder opens
  const NP_HIDE = { on: prefGet("phx-np-hide-inpl", "") === "1", of: null };
  const npHidden = id => NP_HIDE.on && !!NP_HIDE.of?.[id];
  function npHideToggle(changed) {
    return h("label", { class: "np-hide", title: "Leave out songs that are already in one of your playlist files (synced ones too)" },
      h("input", { type: "checkbox", checked: NP_HIDE.on, onchange: e => {
        NP_HIDE.on = e.target.checked; prefSet("phx-np-hide-inpl", NP_HIDE.on ? "1" : "");
        if (NP_HIDE.on && !NP_HIDE.of) inPlaylists().then(m => { NP_HIDE.of = m; changed(); }, err => toast(`Couldn't read your playlist files (${errText(err)})`));
        else changed();
      } }), "Hide songs already in a playlist");
  }
  const NP_HOW = { "sound+tags": "the playlist model", tags: "the playlist model, from tags (songs not heard yet)", near: "closest to your songs", fallback: "" };
  // consecutive 8s from a ranking, a couple per artist in each (the next 8 may bring more of them)
  function npBatches(ids, upto) {
    const out = [], left = ids.slice();
    while (left.length && out.length < upto) {
      const per = new Map(), b = [];
      for (let k = 0; k < left.length && b.length < NP_BATCH; k++) {
        const a = BX.byId.get(left[k])?.a || ""; if ((per.get(a) || 0) >= NP_PER_ARTIST) continue;
        per.set(a, (per.get(a) || 0) + 1); b.push(left[k]); left.splice(k--, 1);
      }
      if (!b.length) break;
      out.push(b);
    }
    return out;
  }

  // ---- reading the ways in ----
  function npReadWords(text) {   // longest phrases first: "house music", "indie folk"
    const w = norm(text).split(" ").filter(Boolean), out = [];
    for (let i = 0; i < w.length;) {
      let hit = null;
      for (let n = Math.min(3, w.length - i); n >= 1 && !hit; n--) hit = npMeaning(w.slice(i, i + n).join(" "));
      if (hit) { out.push(hit); i += hit.phrase.split(" ").length; }
      else { if (!NP_NOISE.has(w[i])) out.push({ phrase: w[i], say: "not in your library" }); i++; }
    }
    return out;
  }
  function npMeaning(p) {
    if (NP_MEASURED[p]) { const [k, dir, say] = NP_MEASURED[p];
      return { phrase: p, say: "measured: " + say, test: s => (HEARD_KEYS.includes(k) && !s.ls) ? false : dir > 0 ? npVal(s, k) >= .65 : npVal(s, k) <= .35 }; }
    if (MOODS[p]) return { phrase: p, say: "mood: " + MOODS[p].say, test: s => inMood(s, MOODS[p]) };
    const heard = [p, p + " music"].find(x => NP_VOCAB().heard.has(x));
    if (heard) return { phrase: p, say: `heard in ${plural(NP_VOCAB().heard.get(heard), "song")}`, test: s => (s.hd || []).some(x => x.toLowerCase() === heard) };
    if (BX.tagCount.has(p) && !BX.common.has(p)) return { phrase: p, say: `tag on ${plural(BX.tagCount.get(p), "song")}`, test: s => s.tm.has(p) };
    return null;
  }
  let npVocab = { forS: null, heard: new Map() };
  function NP_VOCAB() {   // the sounds listening heard, counted once per map load
    if (npVocab.forS !== BX.S) { const heard = new Map(); BX.S.forEach(s => (s.hd || []).forEach(x => { const k = x.toLowerCase(); heard.set(k, (heard.get(k) || 0) + 1); }));
      npVocab = { forS: BX.S, heard }; }
    return npVocab;
  }
  const npFilters = () => { const t = npReadWords(NP.words).filter(w => w.test).map(w => w.test); if (NP.mood) t.push(s => inMood(s, MOODS[NP.mood])); if (NP.cadence) t.push(npRunTest(NP.cadence)); return t; };
  const npHasInput = () => NP.picks.length || NP.kept.length || NP.mood || NP.area || NP.cadence || npReadWords(NP.words).some(w => w.test);
  const npMine = () => [...NP.picks, ...NP.kept];
  function npPool() {   // every song a start could reach before any answers (partial: nothing has all of it, the closest)
    const tests = npFilters(), done = new Set([...npMine(), ...NP.skipped]);
    const base = NP.area ? BX.S.filter(s => NP.area.ids.has(s.id)) : BX.S;
    let songs = base.filter(s => !done.has(s.id) && tests.every(t => t(s))), partial = false;
    if (songs.length < NP_BATCH && tests.length > 1) {
      partial = true;
      songs = base.filter(s => !done.has(s.id)).map(s => [s, tests.filter(t => t(s)).length]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([s]) => s);
    }
    return { songs, partial };
  }
  async function npNextBatch() {
    if (!npHasInput()) { ++NP.ask; NP.batch = []; NP.held = new Map(); NP.round = 0; npRenderAll(); return; }   // nothing to go on: no 8, nothing lit
    const ask = ++NP.ask, yes = npMine(), no = [...NP.skipped], { songs } = npPool(), reach = new Set(songs.map(s => s.id));
    let order;
    if (!yes.length) {   // only a mood, words or an area: the most typical first
      const mx = songs.reduce((t, s) => t + s.x, 0) / (songs.length || 1), my = songs.reduce((t, s) => t + s.y, 0) / (songs.length || 1);
      order = songs.slice().sort((a, b) => ((a.x - mx) ** 2 + (a.y - my) ** 2) - ((b.x - mx) ** 2 + (b.y - my) ** 2)).map(s => s.id); NP.how = ""; NP.lean = "";
    } else {
      let m;
      try { m = await npModel(yes, no, [...NP.passed], false); } catch (e) { toast(`Couldn't ask the playlist model (${errText(e)})`); return; }
      if (ask !== NP.ask) return;   // a newer answer is on its way
      NP.how = NP_HOW[m.mode] || ""; NP.lean = (m.words?.leans || []).slice(0, 3).map(w => w[0]).join(", ");
      order = m.suggest.map(([id]) => id).filter(id => reach.has(id) && !NP.passed.has(id));
      if (order.length < NP_BATCH) { const have = new Set(order); order = order.concat(songs.map(s => s.id).filter(id => !have.has(id) && !NP.passed.has(id))); }
    }
    const per = new Map(), held = new Map(), out = [];
    order = order.filter(id => !npHidden(id));
    for (const id of order) {
      if (out.length >= NP_BATCH) break;
      const a = BX.byId.get(id)?.a || "", n = per.get(a) || 0;
      if (n >= NP_PER_ARTIST) { held.set(a, (held.get(a) || 0) + 1); continue; }
      per.set(a, n + 1); out.push(id);
    }
    NP.batch = out.map(id => ({ id, v: "" })); NP.held = held; NP.round++;
    npRenderAll();
  }
  function npInputsChanged() { NP.passed.clear(); npNextBatch(); npRenderAll(); }
  function npAddPicks(ids) { ids.forEach(id => { if (!NP.picks.includes(id) && !NP.kept.includes(id)) NP.picks.push(id); NP.skipped.delete(id); }); npInputsChanged(); }
  function npDecide(k, v) {
    const b = NP.batch[k]; if (!b) return;
    b.v = b.v === v ? "" : v;   // a second click takes the answer back
    NP.kept = NP.kept.filter(i => i !== b.id); NP.skipped.delete(b.id);
    if (b.v === "yes") NP.kept.push(b.id); else if (b.v === "no") NP.skipped.add(b.id);
    npRenderAll();
    if (NP.batch.every(x => x.v)) setTimeout(() => { if (NP.batch.length && NP.batch.every(x => x.v)) { NP.passed.clear(); npNextBatch(); } }, 650);
  }
  function npDecideAll(v) {
    NP.batch.forEach(b => { if (!b.v) { b.v = v; if (v === "yes") NP.kept.push(b.id); else NP.skipped.add(b.id); } });
    NP.passed.clear(); npNextBatch();
  }
  function npOthers() { NP.batch.filter(b => !b.v).forEach(b => NP.passed.add(b.id)); npNextBatch(); }
  // "Start a playlist from this" (a right-click anywhere): a fresh start with these songs picked
  function npStartFrom(ids, label) {
    Object.assign(NP, { picks: ids.filter(id => BX.byId.has(id) || !BX.S.length), kept: [], skipped: new Set(), passed: new Set(), batch: [], mood: "", words: "", area: null, cadence: 0, round: 0 });
    if (label) toast(`New playlist from ${label}`);
    go("builder-new");
  }

  // ---- the page ----
  const npCover = s => cover(L.albums[s.alb], "np-cov");
  function npModeSwitch(active) {   // the two ways to build, side by side; sound measurements is the standard one
    const opt = (k, title, say, badge) => h("button", { type: "button", class: "np-mode" + (active === k ? " on" : ""), "aria-pressed": String(active === k),
      onclick: () => { if (active === k) return; if (k === "manual" && !NP.manual.length) NP.manual = npMine(); go(k === "sound" ? "builder-new" : "builder-manual"); } },
      h("span", { class: "ic" }, icon(k === "sound" ? "pulse" : "list")), h("span", {}, h("b", {}, title, badge ? h("small", {}, badge) : null), h("span", {}, say)));
    return h("div", { class: "np-modes", role: "group", "aria-label": "How to build it" },
      opt("sound", "Build from sound measurements", "Start from songs, a mood or a few words. It suggests 8 at a time and learns from your yes and no.", "Standard"),
      opt("manual", "Build manually", "An empty list next to your library. Add albums, artists and songs yourself.", null));
  }
  function npTop(active) {
    return h("div", { class: "np-top" }, h("h1", {}, "New Playlist"), npModeSwitch(active), openButton(),
      PL.ids.length ? h("a", { class: "btn ghost small", href: "#builder", title: `Back to “${PL.name}” in the Playlist Builder` }, "Back to the Builder") : null);
  }
  function npStartView() {   // one screen: ways in | the 8 over the map | your playlist (each column scrolls inside itself)
    NPM.src = npSource();
    return h("div", { class: "np fit" }, npTop("sound"),
      h("div", { class: "np-sgrid" },
        h("div", { class: "np-ways np-col" },
          h("section", { class: "np-card" }, h("h3", {}, "Start from songs", h("small", {}, "a song, album or artist")),
            h("label", { class: "np-in" }, icon("search"), h("input", { id: "npFind", type: "search", placeholder: "A song, an album, an artist…", autocomplete: "off", value: NP.q,
              "aria-label": "Find a song, album or artist to start from", oninput: e => { NP.q = e.target.value; npRenderFind(); } })), h("div", { class: "np-res", id: "npRes" }),
            h("p", { class: "np-note" }, "Or click songs on the map, or right-click anything in the app.")),
          h("section", { class: "np-card" }, h("h3", {}, "A mood", h("small", {}, "songs in your library")),
            h("div", { class: "np-chips", id: "npMoods" }), h("p", { class: "np-say", id: "npSay" })),
          h("section", { class: "np-card np-fold", id: "npRunCard" }),
          h("section", { class: "np-card" }, h("h3", {}, "Describe it", h("small", {}, "in a few words")),
            h("label", { class: "np-in" }, icon("tag"), h("input", { id: "npWords", type: "search", placeholder: "chill electronic, sad piano, loud guitars…", autocomplete: "off",
              "aria-label": "Describe the playlist in a few words", value: NP.words, oninput: e => { NP.words = e.target.value; npRenderWords(); npInputsChanged(); } })),
            h("div", { class: "np-words", id: "npRead" }),
            h("p", { class: "np-note" }, "Knows how songs sound (electronic, loud, slow…), what listening heard (piano, rapping…), your tags and the moods."))),
        h("section", { class: "np-stage np-col", "aria-label": "Songs to choose from" },
          h("div", { class: "np-sum" }, h("div", { class: "np-count", id: "npCount" }), h("div", { class: "np-used", id: "npUsed" })),
          h("div", { id: "npBatchBox" }),
          h("div", { class: "np-layouts" }, npLayoutSwitch(), npMapKey("the 8 to answer"), npHideToggle(npInputsChanged)),
          npMapBox("Click a song to pick it · draw a loop round an area · right-click for more")),
        h("section", { class: "np-plcol np-col", "aria-label": "Your playlist" },
          h("div", { class: "np-plhead" }, h("h3", {}, "Your playlist"), h("small", { id: "npPlSum" })),
          h("div", { class: "np-plscroll", id: "npPl" }),
          h("p", { class: "np-note", id: "npFootNote" }),
          h("div", { class: "np-plbtns" },
            h("button", { class: "btn primary", type: "button", id: "npDone", onclick: () => newPlaylistFrom(npMine(), [...NP.skipped]) }, "Open in Playlist Builder"),
            h("button", { class: "btn", type: "button", onclick: () => { NP.manual = npMine(); go("builder-manual"); } }, "Edit by Hand")))));
  }
  function npSource() {
    return { mine: new Set(npMine()), now: new Set(NP.batch.filter(b => !b.v).map(b => b.id)), gone: NP.skipped, picked: new Set(NP.picks),
      reach: npHasInput() ? new Set(npPool().songs.map(s => s.id)) : null, loop: NP.area && NP.area.layout === NPM.layout ? NP.area.poly : null,
      state: id => NP.picks.includes(id) ? "your pick" : NP.kept.includes(id) ? "kept" : NP.skipped.has(id) ? "skipped" : "",
      click: id => { if (NP.picks.includes(id)) { NP.picks = NP.picks.filter(x => x !== id); npInputsChanged(); } else npAddPicks([id]); },
      onLoop: (ids, poly) => { NP.area = ids.length ? { ids: new Set(ids), poly, layout: NPM.layout } : null; npInputsChanged(); },
      menu: (e, s) => npSongMenu(e, s) };
  }
  function npSongMenu(e, s) {
    const mine = NP.picks.includes(s.id);
    ctxMenu(e, `${s.t} · ${s.a}`, [
      [mine ? "Take it out of my picks" : "Add to my picks", () => { if (mine) { NP.picks = NP.picks.filter(x => x !== s.id); npInputsChanged(); } else npAddPicks([s.id]); }],
      [`Start a playlist from “${s.t}”`, () => npStartFrom([s.id], `“${s.t}”`)],
      ...playlistMenuItems([s.id])]);
  }
  function npRenderFind() {
    const box = $("npRes"), q = norm(NP.q); if (!box) return;
    if (q.length < 2) { box.replaceChildren(); return; }
    const has = t => q.split(" ").every(w => norm(t).includes(w));
    const pick = ids => { NP.q = ""; $("npFind").value = ""; npRenderFind(); npAddPicks(ids.filter(id => BX.byId.has(id))); };
    const ids = al => al.songs.map(i => L.songs[i].id);
    const items = [
      ...artists.filter(a => has(a.name)).slice(0, 2).map(a => { const all = a.albums.flatMap(ids);
        return h("button", { type: "button", onclick: () => pick(all.slice(0, NP_PER_ARTIST)) }, cover(a.albums[0], "np-cov round"),
          h("div", {}, h("b", {}, a.name), h("span", {}, "Artist")), h("small", {}, plural(a.songs, "song"))); }),
      ...L.albums.filter(al => has(`${al.name} ${al.artist}`)).slice(0, 3).map(al => h("button", { type: "button", onclick: () => pick(ids(al).slice(0, 12)) },
        cover(al, "np-cov"), h("div", {}, h("b", {}, al.name), h("span", {}, `Album · ${al.artist}`)), h("small", {}, plural(al.songs.length, "song")))),
      ...BX.S.filter(s => has(`${s.t} ${s.a}`)).slice(0, 5).map(s => h("button", { type: "button", onclick: () => pick([s.id]), oncontextmenu: e => npSongMenu(e, s) },
        npCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)), h("small", {}, "Song")))];
    box.replaceChildren(...(items.length ? items : [h("p", { class: "np-note" }, "Nothing in your library matches that.")]));
  }
  function npRenderMoods() {
    const box = $("npMoods"); if (!box) return;
    box.replaceChildren(...NP_MOODS.map(m => h("button", { type: "button", class: "np-chip", "aria-pressed": String(NP.mood === m), title: MOODS[m].say,
      onclick: () => { NP.mood = NP.mood === m ? "" : m; npRenderMoods(); npInputsChanged(); } }, m, h("small", {}, BX.S.filter(s => inMood(s, MOODS[m])).length))));
    $("npSay").textContent = NP.mood ? `${NP.mood[0].toUpperCase()}${NP.mood.slice(1)}: ${MOODS[NP.mood].say}, measured against the rest of your library.` : "";
  }
  function npRenderRun() {   // folded by default (an edge case): "Running playlist" and a +
    const card = $("npRunCard"); if (!card) return;
    const open = prefGet("phx-np-run-open", "") === "1", saved = +prefGet("phx-np-cadence", NP_RUN.start) || NP_RUN.start;
    const head = h("button", { type: "button", class: "np-foldhead", "aria-expanded": String(open), onclick: () => { prefSet("phx-np-run-open", open ? "" : "1"); npRenderRun(); } },
      h("b", {}, "Running playlist"), h("small", {}, NP.cadence ? npPaceName(NP.cadence) : "songs that match your stride"), h("span", { class: "np-foldicon", "aria-hidden": "true" }, open ? "−" : "+"));
    if (!open) { card.replaceChildren(head); return; }
    const use = c => { NP.cadence = NP.cadence === c ? 0 : c; if (NP.cadence) prefSet("phx-np-cadence", String(c)); npRenderRun(); npInputsChanged(); };
    const exact = NP.cadence && !NP_PACES.some(([, v]) => v === NP.cadence);
    card.replaceChildren(head,
      h("div", { class: "np-chips" }, NP_PACES.map(([name, c]) => h("button", { type: "button", class: "np-chip", "aria-pressed": String(NP.cadence === c),
        title: `About ${c} steps a minute`, onclick: () => use(c) }, name, h("small", {}, BX.S.filter(npRunTest(c)).length)))),
      h("details", { class: "np-exact", open: exact || null }, h("summary", {}, "Know your steps a minute?"),
        h("div", { class: "np-run" }, h("input", { type: "number", min: NP_RUN.min, max: NP_RUN.max, value: exact ? NP.cadence : saved, "aria-label": "Your steps a minute",
          onchange: e => { const c = Math.round(Math.min(NP_RUN.max, Math.max(NP_RUN.min, +e.target.value || NP_RUN.start))); NP.cadence = 0; use(c); } }),
          h("span", {}, "steps a minute"),
          h("small", { class: "np-note" }, "Count your steps for 15 seconds while running, times 4."))),
      h("p", { class: "np-note" }, "Songs whose beat matches your stride (or half or double it), and that are loud with a clear beat."));
  }
  function npRenderWords() {
    const box = $("npRead"); if (!box) return;
    box.replaceChildren(...npReadWords(NP.words).map(w => h("span", { class: "np-word" + (w.test ? "" : " off") }, h("b", {}, w.phrase), h("span", {}, w.say))));
  }
  const npTotal = ids => { const sec = ids.reduce((t, id) => t + (BX.byId.get(id)?.len || 0), 0), m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
  function npRenderSum() {
    if (!$("npCount")) return;
    const n = npMine().length, words = npReadWords(NP.words).filter(w => w.test), { songs, partial } = npPool();
    $("npCount").replaceChildren(!npHasInput() ? "Where to start?" : npFilters().length || NP.area ? `${plural(songs.length, "song")} to choose from` : "Your whole library",
      h("small", {}, !npHasInput() ? "Pick a way in on the left, or click songs on the map"
        : partial ? "nothing has all of it: the closest, by how much fits"
        : (n ? `learning from ${plural(n, "song")} you chose` : "keep or skip the 8 below") + (NP.skipped.size ? ` · ${NP.skipped.size} skipped` : "")));
    const chip = (label, what, clear) => h("button", { type: "button", class: "np-chip", title: "Take this out", onclick: clear }, label, " ", h("b", {}, what), " ×");
    $("npUsed").replaceChildren(...[   // (replaceChildren prints a null as "null")
      NP.mood ? chip("Mood", NP.mood, () => { NP.mood = ""; npRenderMoods(); npInputsChanged(); }) : null,
      words.length ? chip("Words", words.map(w => w.phrase).join(", "), () => { NP.words = ""; $("npWords").value = ""; npRenderWords(); npInputsChanged(); }) : null,
      NP.area ? chip("Area", plural(NP.area.ids.size, "song"), () => { NP.area = null; npInputsChanged(); }) : null,
      NP.cadence ? chip("Running", npPaceName(NP.cadence), () => { NP.cadence = 0; npRenderRun(); npInputsChanged(); }) : null].filter(Boolean));
    $("npPlSum").textContent = n ? `${plural(n, "song")} · ${npTotal(npMine())}` : "";
    $("npFootNote").textContent = n ? "Open it to name, order and save it; suggestions keep learning there." : "";
    $("npDone").disabled = !n;
  }
  function npRenderBatch() {
    const box = $("npBatchBox"); if (!box) return;
    if (!npHasInput()) { box.replaceChildren(h("p", { class: "np-learn" }, "Give it a song, a mood or a few words and 8 songs show up here to keep or skip.")); return; }
    if (!NP.batch.length) { box.replaceChildren(h("p", { class: "np-learn" }, NP.ask && NP.round ? "Nothing left that fits. Loosen the words or the mood, or add another song." : "Finding songs…")); return; }
    const yes = npMine().length, no = NP.skipped.size, held = [...NP.held].sort((a, b) => b[1] - a[1]);
    box.replaceChildren(h("div", { class: "np-pl" },
      h("div", { class: "np-batchhead" }, h("h3", {}, NP.round > 1 ? "Next 8 for you" : "8 to start with"),
        h("div", { class: "row" }, h("button", { class: "btn small", type: "button", onclick: () => npDecideAll("yes") }, "Keep the Rest"),
          h("button", { class: "btn small", type: "button", onclick: () => npDecideAll("no") }, "Skip the Rest"),
          h("button", { class: "btn ghost small", type: "button", onclick: npOthers, title: "Show 8 others; the ones you didn't answer come back later" }, icon("refresh"), "Others"))),
      h("p", { class: "np-learn" }, yes + no ? h("span", {}, "Learning from ", h("b", {}, plural(yes, "keep")), ", ", h("b", {}, plural(no, "skip")),
          NP.lean ? ": leans " : "", NP.lean ? h("b", {}, NP.lean) : "", NP.how ? h("span", { class: "np-note" }, ` · picked by ${NP.how}`) : "")
        : "Keep what fits, skip what doesn't. Every answer picks the next 8."),
      h("div", { class: "np-batch" }, NP.batch.map((b, k) => { const s = BX.byId.get(b.id); if (!s) return null;
        return h("div", { class: "np-dec" + (b.v === "yes" ? " kept" : b.v === "no" ? " skipped" : ""), oncontextmenu: e => npSongMenu(e, s) }, npCover(s),
          h("div", {}, h("b", {}, s.t), h("span", {}, s.a)),
          h("div", { class: "yn" },
            h("button", { class: "no", type: "button", "aria-label": `Skip ${s.t}`, "aria-pressed": String(b.v === "no"), title: "Skip: not this kind of song", onclick: () => npDecide(k, "no") }, icon("x")),
            h("button", { class: "yes", type: "button", "aria-label": `Keep ${s.t}`, "aria-pressed": String(b.v === "yes"), title: "Keep: add it to the playlist", onclick: () => npDecide(k, "yes") }, icon("check")))); })),
      held.length ? h("p", { class: "np-more" }, "A couple per artist: ", held.slice(0, 3).flatMap(([a, n], j) => { const art = artistOf(a);
        return [j ? ", " : "", art ? h("a", { href: `#artist-${art.id}` }, a) : a, ` ${n} more`]; }), ".") : null));
  }
  function npSimpleList(ids, onRemove, note = () => "") {   // the playlist as you build it: a plain numbered list
    return h("ol", { class: "np-simple" }, ids.map((id, k) => { const s = BX.byId.get(id); if (!s) return null;
      return h("li", { oncontextmenu: e => npSongMenu(e, s) }, h("span", { class: "n" }, k + 1),
        h("span", { class: "t" }, h("b", {}, s.t), h("span", {}, ` · ${s.a}${note(id)}`)), h("span", { class: "len" }, s.len ? mins(s.len) : ""),
        h("button", { class: "np-x", type: "button", "aria-label": `Take ${s.t} out`, title: "Take it out", onclick: () => onRemove(id) }, icon("x"))); }));
  }
  function npRenderPlaylist() {
    const box = $("npPl"); if (!box) return;
    const ids = npMine();
    box.replaceChildren(ids.length ? npSimpleList(ids, id => {
      if (NP.picks.includes(id)) { NP.picks = NP.picks.filter(x => x !== id); npInputsChanged(); return; }
      NP.kept = NP.kept.filter(x => x !== id); const b = NP.batch.find(x => x.id === id); if (b) b.v = ""; npRenderAll();
    }, id => NP.picks.includes(id) ? " · your pick" : "") : h("p", { class: "np-note" }, "Songs you pick or keep show up here."));
  }
  function npRenderAll() { npRenderBatch(); npRenderPlaylist(); npRenderSum(); if ($("npMap") && $("npCount")) { NPM.src = npSource(); npDraw(); } }

  // ---- by hand: an empty list next to your library ----
  function npToggleManual(ids) {
    const all = ids.every(i => NP.manual.includes(i));
    NP.manual = all ? NP.manual.filter(i => !ids.includes(i)) : [...NP.manual, ...ids.filter(i => !NP.manual.includes(i))];
    npRenderLib(); npRenderManual();
  }
  function npManualView() {
    return h("div", { class: "np fit" }, npTop("manual"),
      h("div", { class: "np-manual np-mfit" },
        h("section", { class: "np-card np-lib np-col np-flexcol" }, h("h3", {}, "Your library", h("small", {}, "add what you like · right-click anything in the app to add it too")),
          h("label", { class: "np-in" }, icon("search"), h("input", { type: "search", placeholder: "Filter albums, artists and songs", autocomplete: "off", value: NP.lib.q,
            "aria-label": "Filter your library", oninput: e => { NP.lib.q = e.target.value; npRenderLib(); } })),
          h("div", { class: "seg", role: "group", "aria-label": "Browse by" }, [["albums", "Albums"], ["artists", "Artists"], ["songs", "Songs"]].map(([k, t]) =>
            h("button", { type: "button", "data-k": k, "aria-pressed": String(NP.lib.tab === k), onclick: e => { NP.lib.tab = k; NP.lib.open = -1;
              e.currentTarget.parentNode.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.k === k))); npRenderLib(); } }, t))),
          h("div", { class: "np-res np-grow", id: "npLib" })),
        h("section", { class: "np-card np-col np-flexcol" }, h("h3", {}, "Your playlist", h("small", { id: "npManSum" })), h("div", { class: "np-grow", id: "npManList" }),
          h("div", { class: "np-foot" }, h("button", { class: "btn", type: "button", title: "Use these songs as picks and get 8 suggestions at a time",
            onclick: () => { Object.assign(NP, { picks: [...NP.manual], kept: [], skipped: new Set(), passed: new Set(), batch: [], round: 0 }); go("builder-new"); } }, "Get Suggestions from These"),
            h("button", { class: "btn primary", type: "button", id: "npManDone", onclick: () => newPlaylistFrom(NP.manual) }, "Open in Playlist Builder")))));
  }
  const NP_LIB_ROWS = 120;
  function npRenderLib() {
    const box = $("npLib"); if (!box) return;
    const words = norm(NP.lib.q).split(" ").filter(Boolean), has = t => { const n = norm(t); return words.every(w => n.includes(w)); };
    const addBtn = (ids, label) => { const inPl = ids.length && ids.every(i => NP.manual.includes(i));
      return h("button", { class: "np-add", type: "button", "aria-pressed": String(inPl), onclick: e => { e.stopPropagation(); npToggleManual(ids); } }, inPl ? "Added ✓" : label); };
    const idsOf = al => al.songs.map(i => L.songs[i].id);
    let rows = [];
    if (NP.lib.tab === "albums") {
      rows = L.albums.filter(al => has(`${al.name} ${al.artist}`)).slice(0, NP_LIB_ROWS).flatMap(al => { const open = NP.lib.open === al.id;
        return [h("div", { class: "np-albrow" }, h("button", { class: "open", type: "button", "aria-expanded": String(open), onclick: () => { NP.lib.open = open ? -1 : al.id; npRenderLib(); } },
            cover(al, "np-cov"), h("div", {}, h("b", {}, al.name), h("span", {}, `${al.artist} · ${plural(al.songs.length, "song")}`))),
          h("small", {}, open ? "▾" : "▸"), addBtn(idsOf(al), "Add Album")),
          open ? h("div", { class: "np-tracks" }, al.songs.map(i => { const s = L.songs[i];
            return h("div", { class: "np-albrow", oncontextmenu: e => { const m = BX.byId.get(s.id); if (m) npSongMenu(e, m); } }, h("div", {}, h("b", {}, s.t)), addBtn([s.id], "Add")); })) : null];
      });
    } else if (NP.lib.tab === "artists") {
      rows = artists.filter(a => has(a.name)).sort((a, b) => b.songs - a.songs).slice(0, NP_LIB_ROWS).map(a => h("div", { class: "np-albrow" },
        cover(a.albums[0], "np-cov round"), h("div", {}, h("b", {}, a.name), h("span", {}, plural(a.songs, "song"))), h("span", {}), addBtn(a.albums.flatMap(idsOf), "Add All")));
    } else {
      rows = L.songs.filter(s => has(`${s.t} ${s.a} ${s.al || ""}`)).slice(0, NP_LIB_ROWS).map(s => h("div", { class: "np-albrow", oncontextmenu: e => { const m = BX.byId.get(s.id); if (m) npSongMenu(e, m); } },
        cover(L.albums[s.alb], "np-cov"), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)), h("span", {}), addBtn([s.id], "Add")));
    }
    rows = rows.filter(Boolean);
    box.replaceChildren(...(rows.length ? rows : [h("p", { class: "np-note" }, "Nothing in your library matches that.")]));
  }
  function npRenderManual() {
    const list = $("npManList"); if (!list) return;
    $("npManSum").textContent = NP.manual.length ? `${plural(NP.manual.length, "song")} · ${npTotal(NP.manual)}` : "";
    $("npManDone").disabled = !NP.manual.length;
    list.replaceChildren(NP.manual.length ? npSimpleList(NP.manual, id => npToggleManual([id]))
      : h("div", { class: "np-empty" }, "Empty for now. Add albums, artists or songs from your library on the left."));
  }
