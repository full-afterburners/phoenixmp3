// Playlist Builder: the playlist, the map, Recipe, files, the song table and the Builder page.
// One of the page's plain scripts, loaded in a fixed order by index.html; they share one scope.
"use strict";
  const PL = (() => { try { const s = JSON.parse(localStorage.getItem("phx-builder") || "null");
    if (s && Array.isArray(s.ids)) return { ids: s.ids, name: s.name || "New playlist", from: s.from || "", past: [] }; } catch (e) {}
    return { ids: [], name: "New playlist", from: "", past: [] }; })();
  const RX = { tags: new Map(), mood: "", e0: "", e1: "", b0: "", b1: "", cap: 3, size: 50, open: false, filled: false };
  let saveArmed = "";   // a name the next Save may replace (asked once)

  function savePL() { try { localStorage.setItem("phx-builder", JSON.stringify({ ids: PL.ids, name: PL.name, from: PL.from })); } catch (e) {} }


  // ---- the playlist: every change can be undone (Undo or Ctrl+Z) ----
  function plRemember(label) { PL.past.push({ ids: PL.ids.slice(), name: PL.name, from: PL.from, label }); if (PL.past.length > 50) PL.past.shift(); }
  function plChanged() { savePL(); renderPl(); drawMap(); if (RX.open) renderRecipe(); if (TB.pane === "table") renderTable(); renderSuggest(); drawMini(); }
  function plAdd(ids, quiet) {
    const fresh = ids.filter(id => BX.byId.has(id) && !PL.ids.includes(id));
    if (!fresh.length) { if (!quiet) toast("Already in the playlist"); return; }
    plRemember(fresh.length === 1 ? `Adding ${BX.byId.get(fresh[0]).t}` : `Adding ${fresh.length} songs`);
    PL.ids.push(...fresh); plChanged();
    if (!quiet) toast(fresh.length === 1 ? `Added ${BX.byId.get(fresh[0]).t}` : `Added ${fresh.length} songs`);
  }
  function plRemove(id) { const s = BX.byId.get(id); plRemember(`Removing ${s ? s.t : "a song"}`); PL.ids = PL.ids.filter(x => x !== id); plChanged(); }
  function plUndo() {
    const prev = PL.past.pop(); if (!prev) { toast("Nothing to undo"); return; }
    PL.ids = prev.ids; PL.name = prev.name; PL.from = prev.from ?? PL.from; if ($("blName")) $("blName").value = PL.name; plChanged(); toast(`${prev.label} undone`);
  }
  addEventListener("keydown", e => {
    if (!(location.hash || "").startsWith("#builder") || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || e.target.matches?.("input, textarea")) return;
    e.preventDefault(); plUndo();
  });
  function blRow(s, act) {
    return h("div", { class: "bl-row" }, songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)),
      act === "add" ? h("button", { type: "button", title: "Add to the playlist", "aria-label": `Add ${s.t}`, onclick: () => plAdd([s.id]) }, icon("plus"))
        : h("button", { type: "button", title: "Take it out", "aria-label": `Remove ${s.t}`, onclick: () => plRemove(s.id) }, icon("x")));
  }
  const PL_SHOW = 300;
  function renderPl() {
    const list = $("blPlList"); if (!list) return;
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean), total = songs.reduce((t, s) => t + (s.len || 0), 0);
    $("blPlMeta").textContent = (songs.length ? `${plural(songs.length, "song")} · ${total >= 3600 ? `${Math.floor(total / 3600)} h ` : ""}${Math.round(total % 3600 / 60)} min` : "Empty")
      + (PL.from ? ` · from “${PL.from}”` : "");
    $("blClose").hidden = !songs.length && !PL.from && PL.name === "New playlist";
    const row = s => h("div", { class: "pb-row" }, songCover(s), h("div", {}, h("b", {}, s.t), h("span", {}, s.a)), h("span", { class: "dim" }, s.al || ""),
      h("span", { class: "dim" }, mins(s.len || 0)), h("button", { type: "button", title: "Take it out", "aria-label": `Remove ${s.t}`, onclick: () => plRemove(s.id) }, icon("x")));
    list.replaceChildren(...(songs.length ? songs.slice(0, PL_SHOW).map(row)
      : [h("p", { class: "note pb-empty" }, "Empty. Find songs to add, pick a mood on the right, or circle songs on the map in Explore.")]),
      ...(songs.length > PL_SHOW ? [h("p", { class: "note" }, `…and ${songs.length - PL_SHOW} more`)] : []));   // (replaceChildren prints a null)
    $("blSave").disabled = !songs.length;
    $("blUndo").disabled = !PL.past.length;
  }


  // ---- Recipe: rules the playlist follows; Refill grows it without drifting, Clean Up takes out what breaks them ----
  const rNum = (v, dflt) => (v === "" || v == null || isNaN(+v)) ? dflt : +v;   // a blank box means no limit
  function recipeDefaults() {   // start from what the playlist already is
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    if (!songs.length) return false;
    const q = (f, a, b) => { const v = songs.map(f).sort((x, y) => x - y); return [v[Math.floor(v.length * a)], v[Math.ceil(v.length * b) - 1]]; };
    const [e0, e1] = q(s => s.e, .05, .95), [b0, b1] = q(s => s.bpm, .05, .95);
    Object.assign(RX, { e0: Math.max(0, Math.floor(e0 * 100) - 5), e1: Math.min(100, Math.ceil(e1 * 100) + 5),
      b0: Math.max(30, b0 - 5), b1: Math.min(260, b1 + 5), size: Math.max(songs.length + 10, 30) });
    return true;
  }
  function fitsRecipe(x) {
    const e = x.e * 100;
    if (e < rNum(RX.e0, 0) || e > rNum(RX.e1, 100)) return false;
    if (x.bpm && (x.bpm < rNum(RX.b0, 0) || x.bpm > rNum(RX.b1, 999))) return false;
    if (RX.mood && !inMood(x, MOODS[RX.mood])) return false;
    const need = [...RX.tags].filter(([, st]) => st === "need").map(([t]) => t);
    if (need.length && !need.some(t => x.tm.has(t))) return false;   // required tags: any one of them
    for (const [t, st] of RX.tags) if (st === "ban" && x.tm.has(t)) return false;
    return true;
  }
  function refill() {
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean), target = rNum(RX.size, 50), cap = rNum(RX.cap, 3) || 3, S = BX.S;
    if (!songs.length && !RX.tags.size && !RX.mood) { toast("Pick a mood, require a tag or add a song first, so Refill knows the vibe"); return; }
    if (songs.length >= target) { toast(`Already ${songs.length} of ${target}. Raise Size to add more`); return; }
    const per = new Map(); songs.forEach(x => per.set(x.a, (per.get(x.a) || 0) + 1));
    // candidates: the playlist's similar-song lists first (quick in any library); the whole library only if that runs dry
    const near = new Set(); songs.forEach(x => (x.nb || []).forEach(j => near.add(S[j])));
    if (!songs.length) S.forEach(c => { if (fitsRecipe(c)) near.add(c); });
    const taken = new Set(PL.ids), need = [...RX.tags].filter(([, st]) => st === "need").map(([t]) => t), moodTags = RX.mood ? MOODS[RX.mood].tags : [];
    const bonus = c => 0.3 * need.filter(t => c.tm.has(t)).length + 0.15 * moodTags.filter(t => c.tm.has(t)).length;
    let pool = [...near].filter(c => c && !taken.has(c.id) && fitsRecipe(c));
    if (pool.length < target - songs.length) pool = pool.concat(S.filter(c => !near.has(c) && !taken.has(c.id) && fitsRecipe(c)));
    const anchor = songs.slice(0, 12), base = songs.slice(-20), add = [], scores = [];   // the first songs keep the vibe from drifting
    if (!base.length) pool.sort((a, b) => bonus(b) - bonus(a));
    pool = pool.slice(0, 1500);   // the best-placed candidates are plenty; keeps Refill quick in a big library
    let stoppedEarly = false;
    while (songs.length + add.length < target && pool.length) {
      let bi = -1, bv = -Infinity;
      const ref = [...anchor, ...base];
      pool.forEach((c, k) => { if ((per.get(c.a) || 0) >= cap) return; const v = (ref.length ? ref.reduce((t, o) => t + vibeSim(c, o), 0) / ref.length : 0) + bonus(c); if (v > bv) { bv = v; bi = k; } });
      if (bi < 0) break;
      // stop rather than change the vibe: once picks are much weaker than the early ones, the rest sounds different
      const early = scores.slice(0, 10).sort((x, y) => x - y)[Math.min(4, scores.length - 1)];
      if (scores.length >= 8 && bv < 0.66 * early) { stoppedEarly = true; break; }
      scores.push(bv);
      const c = pool.splice(bi, 1)[0];
      per.set(c.a, (per.get(c.a) || 0) + 1); add.push(c.id); taken.add(c.id);
      if (anchor.length < 12) anchor.push(c); else { base.push(c); if (base.length > 20) base.shift(); }
    }
    if (!add.length) { toast("Nothing else in your library fits these rules. Loosen a range or a tag"); return; }
    plRemember("Refill"); PL.ids.push(...add); plChanged();
    const n = songs.length + add.length, short = n < target;
    toast(`Added ${plural(add.length, "song")} that fit` + (!short ? "" : stoppedEarly ? `. Stopped at ${n}: the next ones would change the vibe. Refill again to go further` : `; that's all that fit (${n} of ${target})`));
  }
  function cleanUp() {
    const cap = rNum(RX.cap, 3) || 3, per = new Map(), keep = new Set(), songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    const typical = x => songs.reduce((t, o) => t + (o === x ? 0 : vibeSim(x, o)), 0);
    songs.slice().sort((a, b) => typical(b) - typical(a)).forEach(x => { if (!fitsRecipe(x) || (per.get(x.a) || 0) >= cap) return; per.set(x.a, (per.get(x.a) || 0) + 1); keep.add(x.id); });
    const gone = PL.ids.length - keep.size;
    if (!gone) { toast("Every song already follows the rules"); return; }
    plRemember("Clean Up"); PL.ids = PL.ids.filter(id => keep.has(id)); plChanged();
    toast(`Removed ${plural(gone, "song")} that broke the rules`);
  }
  function renderRecipe() {
    const box = $("blRecipe"); if (!box) return;
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    $("blMoods").replaceChildren(...MOOD_CHIPS.map(m => h("button", { type: "button", class: RX.mood === m ? "need" : "", "aria-pressed": String(RX.mood === m), title: MOODS[m].say,
      onclick: () => { RX.mood = RX.mood === m ? "" : m; renderRecipe(); } }, m)));
    const tags = [...new Set([...RX.tags.keys(), ...vibeTags(songs, 8)])];
    $("blRTags").replaceChildren(...tags.map(t => h("button", { type: "button", class: RX.tags.get(t) || "", "aria-pressed": String(RX.tags.has(t)),
      title: { need: "Required: songs need this tag (or another required one). Click to ban it", ban: "Banned: no song may have it. Click to clear" }[RX.tags.get(t)] || "Click to require this tag",
      onclick: () => { const st = RX.tags.get(t); if (!st) RX.tags.set(t, "need"); else if (st === "need") RX.tags.set(t, "ban"); else RX.tags.delete(t); renderRecipe(); } }, t)));
    const broken = songs.filter(x => !fitsRecipe(x)).length, fit = BX.S.filter(fitsRecipe).length;
    $("blRStatus").textContent = `${plural(songs.length, "song")} now${broken ? ` · ${broken} break the rules` : ""} · ${fit.toLocaleString()} in your library fit`;
  }
  function recipePanel() {
    const num = (key, label, min, max) => h("input", { type: "number", min, max, value: RX[key], "aria-label": label, placeholder: "any",
      oninput: e => { RX[key] = e.target.value; renderRecipe(); } });
    const res = h("div", { class: "bl-res", id: "blTagRes", hidden: true });
    const add = h("input", { type: "search", placeholder: "Add a tag (shoegaze, 80s, female vocalists…)", "aria-label": "Add a tag to the recipe", autocomplete: "off",
      oninput: e => {
        const q = e.target.value.trim().toLowerCase();
        const found = q.length < 2 ? [] : [...BX.tagCount].filter(([t]) => !BX.common.has(t) && t.includes(q)).sort((a, b) => b[1] - a[1]).slice(0, 8);
        res.hidden = !found.length;
        res.replaceChildren(...found.map(([t, n]) => h("button", { type: "button", onclick: () => { RX.tags.set(t, "need"); e.target.value = ""; res.hidden = true; renderRecipe(); } }, t, h("span", {}, plural(n, "song")))));
      } });
    return h("div", { class: "bl-recipe", id: "blRecipe", hidden: !RX.open },
      h("h4", {}, "MOOD (for your library)"), h("div", { class: "bl-chips", id: "blMoods" }),
      h("h4", {}, "TAGS · click: require, again: ban"), h("div", { class: "bl-chips", id: "blRTags" }), h("div", { class: "bl-addtag" }, add, res),
      h("div", { class: "bl-ranges" },
        "Energy", num("e0", "Lowest energy, 0 to 100", 0, 100), "to", num("e1", "Highest energy, 0 to 100", 0, 100),
        "BPM", num("b0", "Slowest tempo in BPM", 30, 260), "to", num("b1", "Fastest tempo in BPM", 30, 260),
        "Per artist", num("cap", "Most songs per artist", 1, 50), "Size", num("size", "Songs to aim for", 1, 2000)),
      h("div", { class: "row" }, h("button", { class: "btn primary small", type: "button", id: "blRefill", onclick: refill, title: "Add songs like the playlist that follow these rules" }, "Refill"),
        h("button", { class: "btn small", type: "button", onclick: cleanUp, title: "Take out songs that break these rules (and extra songs past the per-artist limit)" }, "Clean Up")),
      h("p", { class: "note", id: "blRStatus" }));
  }

  // ---- open and save playlist files ----
  function openMenu() {
    const sel = h("select", { class: "btn", id: "blOpen", "aria-label": "Open a playlist", onchange: e => { const v = e.target.value; e.target.value = ""; if (v) openPlaylist(v); } },
      h("option", { value: "" }, "Open…"), h("option", { value: "\u0000new" }, "New playlist"));
    const fill = list => sel.append(...list.map(p => h("option", { value: p.name }, `${p.name} (${p.songs})${p.synced ? " · synced" : ""}`)));
    if (IN_APP) apiReady.then(() => window.pywebview.api.playlist_files()).then(fill, () => {});
    return sel;
  }
  function closePlaylist() {
    if (!PL.ids.length && !PL.from && PL.name === "New playlist") return;
    const was = PL.from || PL.name;
    plRemember(`Closing ${was}`); PL.ids = []; PL.name = "New playlist"; PL.from = ""; saveArmed = "";
    $("blName").value = PL.name; $("blSave").textContent = "Save"; plChanged();
    toast(`Closed “${was}”. Undo brings it back`);
  }
  function openPlaylist(name) {
    if (name === "\u0000new") { plRemember("New playlist"); PL.ids = []; PL.name = "New playlist"; PL.from = ""; $("blName").value = PL.name; plChanged(); return; }
    apiReady.then(() => window.pywebview.api.open_playlist_file(name)).then(r => {
      plRemember(`Opening ${r.name}`);
      PL.ids = r.ids.filter(id => BX.byId.has(id));
      PL.name = r.synced ? `${r.name} (my version)` : r.name; PL.from = r.synced ? "" : r.name;
      $("blName").value = PL.name; plChanged();
      toast(r.synced ? `“${r.name}” is one of your synced playlists, which Update rewrites, so saving makes your own copy` : `Opened “${r.name}”` + (r.missing ? ` (${r.missing} songs aren't in your library)` : ""));
    }, e => toast(`Couldn't open it (${errText(e)})`));
  }
  function savePlaylist() {
    const name = (PL.name || "").trim();
    if (!name) { toast("Give the playlist a name first"); $("blName").focus(); return; }
    if (!IN_APP) { toast(`Would save “${name}” with ${plural(PL.ids.length, "song")} to Playlists`); return; }
    const replace = name === PL.from || saveArmed === name;
    apiReady.then(() => window.pywebview.api.save_playlist_file(name, PL.ids, replace)).then(r => {
      PL.from = r.name; saveArmed = ""; savePL(); $("blSave").textContent = "Save";
      toast(`Saved “${r.name}” (${plural(r.songs, "song")}) in your Playlists folder`);
    }, e => {
      const msg = errText(e);
      if (/already exists/.test(msg)) { saveArmed = name; $("blSave").textContent = `Replace “${name}”?`; setTimeout(() => { if (saveArmed === name) { saveArmed = ""; if ($("blSave")) $("blSave").textContent = "Save"; } }, 5000); return; }
      toast(`Couldn't save (${msg})`);
    });
  }
  // A new playlist from songs picked in Explore: the builder takes over (Undo there brings back the old one)
  function newPlaylistFrom(ids) {
    if (!ids.length) return;
    plRemember("New playlist"); PL.ids = ids.slice(); PL.name = "New playlist"; PL.from = ""; saveArmed = ""; savePL();
    toast(`New playlist with ${plural(ids.length, "song")}`); go("builder");
  }

  // ---------- Playlist Builder: one playlist, and the tools to grow it ----------
  function viewBuilder() {
    const body = h("div", { class: "pb-body" }, h("div", { class: "empty" }, "Getting your library ready…"));
    const page = h("div", { class: "builder" }, head("Playlist Builder", "Start from a mood, a few songs, or songs circled in Explore. Refill and Suggestions grow it.", openMenu()), body);
    builderData().then(() => {
      if (!page.isConnected) return;
      if (BX.S.length < 8) { body.replaceChildren(h("div", { class: "empty" }, "The builder needs a few more songs. Download some, then come back.")); return; }
      RX.open = true; if (!RX.filled) RX.filled = recipeDefaults();
      body.replaceChildren(plPanel(), h("div", { class: "pb-side" }, startCard(), h("section", { class: "pb-card" }, h("h3", {}, "Recipe"), recipePanel()), suggestCard(), miniCard()));
      renderPl(); renderRecipe(); renderSuggest(); drawMini();
      if (pendingOpen) { const n = pendingOpen; pendingOpen = null; openPlaylist(n); }   // "Edit in Playlist Builder" on a playlist's page
    }, e => body.replaceChildren(h("div", { class: "empty" }, `Couldn't read your library (${errText(e)}).`)));
    return page;
  }
  function startCard() {
    const res = h("div", { class: "bl-res", id: "pbFindRes", hidden: true });
    const find = h("input", { type: "search", id: "pbFind", placeholder: "Find a song or artist to add", "aria-label": "Find songs to add", autocomplete: "off",
      oninput: e => {
        const words = norm(e.target.value).split(" ").filter(Boolean), inPl = new Set(PL.ids);
        const hits = words.length && e.target.value.trim().length > 1 ? BX.S.filter(s => !inPl.has(s.id) && words.every(w => norm(`${s.t} ${s.a}`).includes(w))).slice(0, 8) : [];
        res.hidden = !hits.length;
        res.replaceChildren(...hits.map(s => h("button", { type: "button", onclick: () => { plAdd([s.id]); e.target.value = ""; res.hidden = true; e.target.focus(); } }, `${s.t} · ${s.a}`)));
      } });
    return h("section", { class: "pb-card" }, h("h3", {}, "Add songs"),
      h("div", { class: "bl-addtag" }, find, res),
      h("p", { class: "note" }, "Or start from a mood: Refill picks songs that fit it in your library."),
      h("div", { class: "bl-chips" }, MOOD_CHIPS.map(m => h("button", { type: "button", title: MOODS[m].say, onclick: () => { RX.mood = m; renderRecipe(); refill(); } }, m))),
      h("a", { class: "btn ghost small", href: "#explore", style: "justify-self:start" }, "Circle songs on the map in Explore →"));
  }
  // Suggestions: songs most like the playlist (similar-song lists of its songs, scored against a sample of them)
  const SUG = { skip: 0 };
  function suggestCard() {
    return h("section", { class: "pb-card" }, h("div", { class: "pb-cardhead" }, h("h3", {}, "Suggestions"),
      h("button", { class: "btn ghost small", type: "button", title: "Show the next ones", onclick: () => { SUG.skip += 8; renderSuggest(); } }, icon("refresh"), "More")),
      h("div", { class: "bl-list", id: "pbSuggest" }));
  }
  function renderSuggest() {
    const box = $("pbSuggest"); if (!box) return;
    const songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);
    if (!songs.length) { box.replaceChildren(h("p", { class: "note" }, "Add a few songs and songs like them show up here.")); return; }
    const inPl = new Set(PL.ids), cand = new Set(), sample = songs.slice(-25);
    songs.slice(-40).forEach(s => s.nb.forEach(j => { const c = BX.S[j]; if (c && !inPl.has(c.id)) cand.add(c); }));
    const scored = [...cand].map(c => { let best = null, bv = -1, tot = 0; sample.forEach(o => { const v = vibeSim(c, o); tot += v; if (v > bv) { bv = v; best = o; } }); return [c, tot / sample.length, best]; })
      .sort((a, b) => b[1] - a[1]);
    if (SUG.skip >= scored.length) SUG.skip = 0;
    const shown = scored.slice(SUG.skip, SUG.skip + 8);
    if (!shown.length) { box.replaceChildren(h("p", { class: "note" }, "Nothing close left to suggest. Try Refill with a looser Recipe.")); return; }
    box.replaceChildren(...shown.map(([c, , like]) => h("div", { class: "bl-row" }, songCover(c), h("div", {}, h("b", {}, c.t), h("span", {}, `${c.a} · like ${like.t}`)),
      h("button", { type: "button", title: "Add to the playlist", "aria-label": `Add ${c.t}`, onclick: () => plAdd([c.id], true) }, icon("plus")))));
  }
  // the mini map: where the playlist sits in the library (click to open Explore)
  function miniCard() {
    return h("section", { class: "pb-card" }, h("div", { class: "pb-cardhead" }, h("h3", {}, "Where it sits"), h("a", { class: "btn ghost small", href: "#explore" }, "Open Explore →")),
      h("canvas", { id: "pbMini", class: "pb-mini", title: "Your library, with this playlist's songs lit. Click to explore", onclick: () => go("explore") }),
      h("div", { id: "pbFp" }));
  }
  function drawMini() {
    const cv = $("pbMini"); if (!cv) return;
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1; if (!r.width) return;
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    const ctx = cv.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const inPl = new Set(PL.ids), pad = 10, X = v => pad + v * (r.width - 2 * pad), Y = v => pad + v * (r.height - 2 * pad), dark = isDark();
    ctx.fillStyle = dark ? "rgba(255,255,255,.16)" : "rgba(0,0,0,.14)";
    BX.S.forEach(s => { if (!inPl.has(s.id)) { ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), 1.6, 0, 7); ctx.fill(); } });
    ctx.fillStyle = cssVar("--accent");
    BX.S.forEach(s => { if (inPl.has(s.id)) { ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), 2.8, 0, 7); ctx.fill(); } });
    const fp = $("pbFp"), songs = PL.ids.map(id => BX.byId.get(id)).filter(Boolean);   // the playlist's sound, against the library's
    if (fp) fp.replaceChildren(...(songs.length ? [fingerprintBlock(songs, "this playlist")] : []));
  }
  function plPanel() {
    return h("section", { class: "pb-main", "aria-label": "The playlist" },
      h("div", { class: "pb-plhead" },
        h("div", { class: "bl-namerow" }, h("input", { class: "bl-name", id: "blName", value: PL.name, "aria-label": "Playlist name",
          oninput: e => { PL.name = e.target.value; saveArmed = ""; $("blSave").textContent = "Save"; savePL(); } }),
          h("button", { type: "button", class: "bl-close", id: "blClose", title: "Close this playlist and start a new one (Undo brings it back; a saved file isn't touched)",
            "aria-label": "Close this playlist", onclick: closePlaylist }, icon("x"))),
        h("p", { class: "note", id: "blPlMeta" }),
        h("div", { class: "row" },
          h("button", { class: "btn primary", type: "button", id: "blSave", onclick: savePlaylist }, "Save"),
          h("button", { class: "btn small", type: "button", title: "Play it in your music player", onclick: () => PL.ids.length && playSongs(PL.ids.slice()) }, icon("play"), "Play"),
          h("button", { class: "btn small", type: "button", id: "blUndo", onclick: plUndo }, "Undo"),
          h("button", { class: "btn small", type: "button", onclick: () => { if (!PL.ids.length) return; plRemember("Clear"); const n = PL.ids.length; PL.ids = []; plChanged(); toast(`Cleared ${plural(n, "song")}. Undo brings them back`); } }, "Clear"),
          h("span", { class: "note", style: "margin-left:auto" }, "Saves to your music folder's Playlists, for any player."))),
      h("div", { class: "bl-pllist pb-list", id: "blPlList" }));
  }

