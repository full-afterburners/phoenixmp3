// Activity.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, L, cover, fmtDate, h, head, icon, libAlbumLink, libArtistLink, placeholder, plural, toast } from "./core.js";
  import { go, route } from "./router.js";
  import { lastRun, playOnDouble, summarizeGenres } from "./albums.js";
  import { dl, drawRun, lookCard, lookProgress } from "./downloads.js";
  // ---------- activity (simulated run) ----------
  const STEPS = [
    { key: "dl", name: "Download", verb: "Downloading" },
    { key: "clean", name: "Clean up", verb: "Cleaning titles and art" },
    { key: "tag", name: "Tag", verb: "Matching on MusicBrainz" },
    { key: "albums", name: "Albums", verb: "Albums and years" },
    { key: "genres", name: "Genres", verb: "Looking up genres" },
    { key: "lists", name: "Playlists", verb: "Writing playlist files" },
  ];
  let run = null;
  export function startRun(songs, label) {
    if (run && !run.done) { toast("A download is already running"); go("activity"); return; }
    run = { label, songs: songs.map(s => ({ ...s, stage: -1, genre: null })), step: 0, tick: 0, done: false, log: [`Started: ${label} (${plural(songs.length, "song")})`] };
    $("actDot").hidden = false;
    go("activity");
    const GEN = ["Rock", "Folk", "Rock", "Folk", "Rock"];
    const timer = setInterval(() => {
      const r = run; r.tick++;
      const stepSongs = r.songs;
      if (r.step === 0) {   // downloads one by one
        const next = stepSongs.find(s => s.stage < 0);
        if (next) { next.stage = 0; r.log.push(`[download] ${next.a} - ${next.t}`); }
        else r.step = 1;
      } else if (r.step < STEPS.length) {
        stepSongs.forEach((s, i) => { s.stage = r.step; if (r.step === 4) s.genre = GEN[i % GEN.length]; });
        r.log.push(r.step === 4 ? stepSongs.map(s => `  genre: ${s.a} - ${s.t}: ${s.genre}`).join("\n") : `[${STEPS[r.step].key}] ${STEPS[r.step].verb} - ${plural(stepSongs.length, "song")}`);
        r.step++;
      }
      if (r.step >= STEPS.length) { r.done = true; r.log.push("Finished"); clearInterval(timer); toast(`Finished: ${plural(stepSongs.length, "new song")}`); }
      updateLcd();
      if ((location.hash || "").startsWith("#activity")) route();
    }, 900);
    updateLcd();
  }
  function progress() {
    if (!run) return 0;
    const dl = run.songs.filter(s => s.stage >= 0).length / run.songs.length;
    return run.step === 0 ? dl * 0.6 : Math.min(1, 0.6 + (run.step - 1) / (STEPS.length - 1) * 0.4);
  }
  function updateLcd() {
    if (!run) return setIdle();
    $("lcdBar").style.width = Math.round(progress() * 100) + "%";
    if (run.done) { $("lcdTitle").textContent = `Finished · ${plural(run.songs.length, "new song")}`; $("lcdSub").textContent = run.label + " · click for details"; setTimeout(() => { if (run.done) $("lcdBar").style.width = "0"; }, 1500); return; }
    const st = STEPS[Math.min(run.step, STEPS.length - 1)];
    const cur = run.step === 0 ? run.songs.filter(s => s.stage >= 0).slice(-1)[0] : null;
    $("lcdTitle").textContent = run.step === 0 ? `Downloading ${run.songs.filter(s => s.stage >= 0).length} of ${run.songs.length}` : st.verb;
    $("lcdSub").textContent = cur ? `${cur.a} — ${cur.t}` : run.label;
  }
  export function setIdle() {
    if (!L) return;
    const look = lookProgress();   // Look Again's search runs beside downloads: say so while nothing else does
    if (look) {
      $("lcdTitle").textContent = `Looking again · ${look.done} of ${plural(look.total, "song")}`;
      $("lcdSub").textContent = "Songs without a safe match, on YouTube Music · click for details";
      $("lcdBar").style.width = Math.round(look.done / Math.max(1, look.total) * 100) + "%";
      return;
    }
    $("lcdBar").style.width = "0";
    $("lcdTitle").textContent = "Ready";
    const last = lastRun();
    $("lcdSub").textContent = `${plural(L.songs.length, "song")} · last download ${last ? fmtDate(L.songs[last[0]].add) : "never"}`;
  }
  export function viewActivity() {
    const frag = h("div", {});
    if (IN_APP && dl && dl.steps) {   // the app's real download; redrawn in place while it runs, so the page doesn't jump
      const box = h("div", { id: "runBox" });
      setTimeout(drawRun, 0);
      return box;
    }
    if (!run) {
      const last = lastRun() || [];
      frag.append(head("Activity", "What phoenixmp3 is doing, step by step"));
      if (IN_APP) { const look = lookCard(); if (look) frag.append(look); }
      frag.append(h("div", { class: "summary" }, h("div", {}, h("b", {}, `Last download finished · ${plural(last.length, "new song")}`),
        h("p", { class: "note" }, `${last.length ? fmtDate(L.songs[last[0]].add) : ""} · ${summarizeGenres(last)}`)),
        h("button", { class: "btn primary", type: "button", "data-addon": "downloads", onclick: () => go("get") }, icon("get"), "Get Music")));
      frag.append(h("div", { class: "runlist" }, last.slice(0, 20).map(i => { const s = L.songs[i], al = L.albums[s.alb];
        return h("div", { class: "runrow", "data-song": s.id, title: "Double-click to play · right-click for more", ondblclick: playOnDouble(s) }, h("a", { href: "#album-" + al.id, "aria-label": al.name }, cover(al, "")), h("div", {}, h("b", {}, s.t), h("small", {}, libArtistLink(s.a), " · ", libAlbumLink(al, s.al))),
          s.g ? h("span", { class: "chip ok" }, icon("check"), s.g) : h("span", { class: "chip warn" }, "No genre found")); })));
      return frag;
    }
    frag.append(head(run.done ? "Finished" : "Working…", run.label,
      run.done ? h("button", { class: "btn primary", type: "button", onclick: () => go("genres") }, icon("tag"), "Review Genres")
        : h("button", { class: "btn", type: "button", onclick: () => toast("Stop ends the run; anything downloaded gets tagged next time") }, icon("x"), "Stop")));
    if (run.done) frag.append(h("div", { class: "summary" }, h("div", {}, h("b", {}, `${plural(run.songs.length, "new song")}, no problems`),
      h("p", { class: "note" }, "Tagged from MusicBrainz, albums and years filled in, genres from MusicBrainz."))));
    frag.append(h("div", { class: "steps" }, STEPS.map((st, i) => {
      const state = run.done || i < run.step ? "done" : i === run.step ? "active" : "";
      const pct = i === 0 ? run.songs.filter(s => s.stage >= 0).length / run.songs.length * 100 : (state === "done" ? 100 : 0);
      return h("div", { class: "step " + state }, h("b", {}, st.name), h("small", {}, state === "done" ? "Done" : state === "active" ? st.verb : "Waiting"),
        h("div", { class: "pb" }, h("i", { style: `width:${pct}%` })));
    })));
    frag.append(h("div", { class: "runlist" }, run.songs.map(s => h("div", { class: "runrow" }, s.cover ? h("img", { src: s.cover, alt: "" }) : placeholder(s.al), h("div", {}, h("b", {}, s.t), h("small", {}, `${s.a} · ${s.al}`)),
      s.genre ? h("span", { class: "chip ok" }, icon("check"), s.genre) : s.stage >= 0 ? h("span", { class: "chip acc" }, STEPS[Math.min(s.stage, 5)].name) : h("span", { class: "chip mute" }, "Queued")))));
    const logBox = h("pre", { class: "log", hidden: true }, run.log.join("\n"));
    frag.append(h("button", { class: "btn ghost", type: "button", style: "margin-top:10px", onclick: () => { logBox.hidden = !logBox.hidden; } }, "Show full log"), logBox);
    return frag;
  }

