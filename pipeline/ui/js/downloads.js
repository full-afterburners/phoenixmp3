// Downloads (downloadrun.py, polled) and Look Again.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { $, IN_APP, addonOn, apiReady, errText, h, head, icon, mins, norm, placeholder, plural, sheet, toast } from "./core.js";
  import { go } from "./router.js";
  import { startEdit } from "./editor.js";
  import { reloadLibrary } from "./genres.js";
  import { sep } from "./get-music.js";
  import { setIdle } from "./activity.js";
  import { plChecks } from "./playlists.js";
  import { checkFolder, folderMoved, folderState } from "./folders.js";
  // ---------- real downloads (the app: downloadrun.py, polled) ----------
  export let dl = null, dlWatching = false, dlLogOpen = false;
  export const setDl = st => { dl = st; };   // other files can't assign dl
  export function openRun(st) { dl = st; dlLogOpen = false; watchDownload(); go("activity"); }   // a job Python just started, on Activity
  const STEP_VERB = { find: "Finding songs on YouTube Music", download: "Downloading", clean: "Cleaning titles and art",
    tag: "Matching on MusicBrainz", albums: "Albums and years", genres: "Looking up genres", sound: "Measuring how songs sound" };
  // A download started while one runs waits in Python's queue; Activity lists it under Up Next.
  export function startDownload(job) {
    return apiReady.then(() => window.pywebview.api.start_download(job)).then(st => {
      if (st.queued) {
        dl = st; dlLcd(); drawRun(); watchDownload();
        toast(`Added to the queue: ${st.queue.length === 1 ? "next up" : `${st.queue.length} waiting`}`);
        return;
      }
      openRun(st);
    }, e => toast(`Couldn't start the download (${errText(e)})`));
  }
  function downloadEnded(f, kind) {   // one download finished: its songs are in the library now
    if (kind === "playlists") plChecks.clear();   // counts changed: check them again next time
    const nothing = /^0 songs/.test(f && f.summary || "");   // every song was refused: don't say "Saved", and Undo would undo an older edit
    const undoable = kind === "edit" && f && f.result === "done" && !nothing && !(f.label || "").startsWith("Undo");
    const why = f && f.problems && f.problems.length ? ` (${f.problems.length === 1 ? f.problems[0] : `${plural(f.problems.length, "problem")}: see Activity`})` : "";
    if (f && ["edit", "auto", "fix", "regenre"].includes(kind))
      toast((nothing ? "Nothing was changed" : f.result === "done" ? `Saved: ${f.summary}` : f.summary || "The edit ended") + why,
        undoable ? { label: "Undo", run: () => startEdit({ kind: "edit", request: { action: "undo" } }, "undo") } : null);
    else if (f && kind === "move") folderMoved(f);
    else if (f) toast(f.result === "done" ? `Finished: ${f.summary}` : f.summary || "The download ended");
    reloadLibrary().catch(e => toast(`Couldn't reload the library (${errText(e)})`));
  }
  export function watchDownload() {
    if (dlWatching) return;
    dlWatching = true;
    $("actDot").hidden = false;
    const tick = () => window.pywebview.api.download_status().then(st => {
      if (!st.steps) { dlWatching = false; return; }   // nothing has run in this window: nothing to show or reload
      const changed = JSON.stringify(st) !== JSON.stringify(dl);
      const prev = dl;
      dl = st; dlLcd();
      if (prev && prev.running && st.running && prev.seq !== st.seq) {   // one ended and the next in the queue began
        dlLogOpen = false;
        downloadEnded((st.finished || []).find(f => f.seq === prev.seq), prev.kind);
      }
      if (changed) drawRun();
      if (st.running) { setTimeout(tick, 800); return; }
      dlWatching = false;
      downloadEnded(st, st.kind);
      checkMissed("queue");   // the queue is done: ask about songs without a match
    }, e => { dlWatching = false; toast(`Lost track of the download (${errText(e)})`); });
    tick();
  }
  export function dlLcd() {
    if (!dl || !dl.steps || !dl.running) { $("lcdBar").style.width = "0"; setIdle(); return; }
    const step = dl.steps.find(s => s.state === "active");
    if (dl.waiting_folder && (!folderState || folderState.state === "ok")) checkFolder();   // show the banner
    $("lcdTitle").textContent = dl.waiting_folder ? "Waiting for your music folder" : dl.kind === "move" && step ? "Moving your music"
      : !step ? "Starting" : step.key === "download" && step.total
      ? `Downloading ${Math.min(step.done + 1, step.total)} of ${plural(step.total, "song")}` : STEP_VERB[step.key];
    const waiting = (dl.queue || []).length;
    $("lcdSub").textContent = (dl.now || dl.label) + (waiting ? ` · ${waiting} up next` : "");
    $("lcdBar").style.width = Math.round((dl.progress || 0) * 100) + "%";
  }
  const SONG_CHIP = {
    queued: ["mute", "Queued"], finding: ["acc", "Searching"], found: ["acc", "Found"], unsure: ["warn", "Check match"],
    notfound: ["warn", "Not on YouTube Music"], searchfail: ["bad", "Search failed"], downloading: ["acc", "Downloading"],
    downloaded: ["acc", "Downloaded"], done: ["ok", "Done"], archived: ["mute", "Downloaded before"], failed: ["bad", "Failed"],
    have: ["ok", "Already in library"], agegated: ["warn", "Age-restricted"],
    retry: ["mute", "Waiting to retry"], replaced: ["ok", "Replaced"],
  };
  function runSong(s) {
    const [cls, text] = SONG_CHIP[s.state] || ["mute", s.state];
    // an album's song goes back through its album (tags); a Spotify / Apple Music song is just that YouTube video
    const anyway = s.state === "unsure" && s.video ? h("button", { class: "btn small", type: "button",
      title: "There's no length for this song, so only the title and artist were matched",
      onclick: () => startDownload(dl.release_id ? { kind: "album", release_id: dl.release_id, picks: [{ i: s.i, video: s.video }] }
        : { kind: "links", urls: ["https://music.youtube.com/watch?v=" + s.video] }) }, "Download Anyway") : null;
    // the YouTube match is only worth showing when it isn't simply "artist - title" again
    const note = norm(s.note) === norm(`${s.artist} ${s.title}`) ? "" : s.note;
    return h("div", { class: "runrow" }, placeholder(s.title),
      h("div", {}, h("b", {}, s.title), h("small", {}, sep(s.artist, note))),
      h("div", { class: "act" }, anyway, h("span", { class: "chip " + cls }, text)));
  }

  // ---------- Look again: songs a download found no safe YouTube match for (missedsongs.py) ----------
  // Asked about once the download queue is done (and at start); the user picks an upload (shown with why the
  // automatic search refused it) or skips the song. A pick downloads through the song's own album or link.
  let missed = { songs: [], look: { running: false, keys: [] } }, missedAsked = false, lookOpen = null, lookPoll = null;
  const LOOK_POLL_MS = 1200;
  // the look-again search runs beside downloads (not a job): "N of M" for the top bar and Activity while it runs
  export const lookProgress = () => missed.look.running ? { done: missed.look.done || 0, total: missed.look.keys.length } : null;
  const stillLooking = x => missed.look.running && missed.look.keys.includes(x.key) && !(x.looked >= missed.look.since);
  export function lookCard() {   // Activity: the search running, or the songs waiting for a pick
    const p = lookProgress();
    if (!p && !missed.songs.length) return null;
    return h("div", { class: "summary" + (p ? "" : " warn"), id: "lookCard", "data-addon": "downloads" },
      h("div", { style: "flex:1" }, p ? [h("b", {}, `Looking on YouTube Music: ${p.done} of ${plural(p.total, "song")} done`),
          h("div", { class: "pb" }, h("i", { style: `width:${Math.round(p.done / Math.max(1, p.total) * 100)}%` }))]
        : [h("b", {}, `${plural(missed.songs.length, "song")} without a safe YouTube match`),
          h("p", { class: "note" }, "Pick an upload for each, or skip it.")]),
      h("button", { class: "btn", type: "button", id: "lookAgainBtn", onclick: lookAgainSheet }, icon("search"), p ? "Show" : `Look Again (${missed.songs.length})`));
  }
  function lookChanged(was) {   // redraw what shows the search, and say when it ends
    const card = $("lookCard"), fresh = lookCard();
    if (card) card.replaceWith(fresh || h("div", { id: "lookCard", hidden: true }));
    if (!dl || !dl.running) setIdle();
    clearTimeout(lookPoll);
    if (missed.look.running) lookPoll = setTimeout(() => checkMissed(), LOOK_POLL_MS);
    else if (was) toast(missed.look.problem ? `Look Again stopped: ${missed.look.problem}` : "Look Again finished: the results are in");
  }
  export function checkMissed(when) {
    if (!IN_APP) return Promise.resolve();
    return apiReady.then(() => window.pywebview.api.missed_songs()).then(m => {
      const was = missed.look.running;
      missed = m;
      lookChanged(was);
      if (dl && !dl.running) drawRun();
      if (lookOpen) { lookOpen(); return; }
      const fresh = m.songs.some(x => !x.seen);
      if (m.songs.length && addonOn("downloads") && ((when === "queue" && fresh) || (when === "start" && !missedAsked))) lookAgainSheet();
    }, e => toast(`Couldn't read the songs without a match (${errText(e)})`));
  }
  function lookAgainSheet() {
    missedAsked = true;
    const choice = new Map();   // key -> video id, or "skip"
    const list = h("div", { class: "la-list", id: "laList" });
    const count = h("span", { class: "note" });
    const doBtn = h("button", { class: "btn primary", type: "button", id: "laDo", onclick: apply }, "Done");
    function songBlock(x) {
      const looking = stillLooking(x);   // its old results hide until its own new ones are in
      const pick = choice.get(x.key) || "";
      const radio = (value, kids) => {
        const r = h("input", { type: "radio", name: "la-" + x.key, value, checked: pick === value });
        r.addEventListener("change", () => { value ? choice.set(x.key, value) : choice.delete(x.key); tally(); });
        return h("label", { class: "choice" }, r, h("div", {}, ...kids));
      };
      const cands = (x.cands || []).map(c => {
        const gap = x.length && c.length ? c.length - x.length : null;
        return radio(c.video, [h("b", {}, c.title),
          h("small", {}, sep(c.artist, c.length ? mins(c.length) : null, gap != null && Math.abs(gap) <= 2 ? "same length" : null)),
          h("div", { class: "la-why" }, c.refused.length ? c.refused.map(r => h("span", { class: "chip warn" }, r))
            : h("span", { class: "chip ok" }, icon("check"), "Passes every check (it was further down the results)"),
            h("button", { class: "btn ghost small", type: "button", title: "Open it on YouTube Music to listen first",
              onclick: e => { e.preventDefault(); window.pywebview.api.open_youtube(c.video).catch(err => toast(`Couldn't open it (${errText(err)})`)); } },
              icon("play"), "Listen"))]);
      });
      const body = looking ? h("p", { class: "note" }, "Looking on YouTube Music…")
        : x.error ? h("p", { class: "note" }, `Couldn't search (${x.error}). Look Again tries it once more.`)
        : !x.cands ? h("p", { class: "note" }, "Waiting to be looked for.")
        : h("div", { class: "choices" }, ...cands,
          !cands.length ? h("p", { class: "note" }, "Nothing on YouTube Music has that title. Skip it, or look for it yourself later.") : null,
          radio("skip", [h("b", {}, "Skip it"), h("small", {}, "Don't download this song; it leaves this list")]),
          radio("", [h("b", {}, "Decide later"), h("small", {}, "It stays on this list")]));
      return h("div", { class: "la-song" },
        h("div", { class: "la-head" }, h("div", {}, h("b", {}, x.title), h("small", {}, sep(x.credit, x.length ? mins(x.length) : null, x.from))),
          h("span", { class: "chip " + (x.why === "agegated" ? "warn" : "mute") }, x.why === "agegated" ? "Age-restricted" : "No safe match")),
        body);
    }
    function tally() {
      const picks = [...choice.values()].filter(v => v !== "skip").length, skips = [...choice.values()].filter(v => v === "skip").length;
      count.textContent = sep(picks ? `${plural(picks, "song")} to download` : null, skips ? `${skips} to skip` : null).join("") || "Pick an upload for a song, or skip it";
      doBtn.textContent = picks ? `Download ${plural(picks, "Song")}` : skips ? "Skip Them" : "Done";
    }
    function draw() {
      const keep = list.scrollTop;
      for (const k of [...choice.keys()]) if (!missed.songs.some(x => x.key === k)) choice.delete(k);
      const p = lookProgress();
      const blocks = missed.songs.map(songBlock);   // (never a null in replaceChildren: it prints "null")
      list.replaceChildren(...(p ? [h("p", { class: "note la-progress" }, icon("refresh"), ` Looking on YouTube Music: ${p.done} of ${plural(p.total, "song")} done…`)] : []), ...blocks);
      list.scrollTop = keep;
      tally();
      retry.disabled = !!p;   // already looking (the search answers "already looking" otherwise)
      retry.lastChild.textContent = p ? `Looking… ${p.done} of ${p.total}` : "Look Again";
      if (!missed.songs.length) close();
    }
    function look(keys) {
      return window.pywebview.api.look_again(keys).then(st => { missed.look = st; lookChanged(false); draw(); },
        e => toast(`Couldn't look again (${errText(e)})`));
    }
    function apply() {
      const picks = [...choice].filter(([, v]) => v !== "skip").map(([key, video]) => ({ key, video }));
      const skips = [...choice].filter(([, v]) => v === "skip").map(([k]) => k);
      if (!picks.length && !skips.length) { close(); return; }
      doBtn.disabled = true;
      (skips.length ? window.pywebview.api.skip_missed(skips) : Promise.resolve())
        .then(() => picks.length ? window.pywebview.api.pick_missed(picks) : null)
        .then(st => {
          if (st) { dl = st; dlLcd(); drawRun(); watchDownload(); }
          toast(sep(picks.length ? `Downloading ${plural(picks.length, "song")} you picked` : null, skips.length ? `skipped ${skips.length}` : null).join(""));
          choice.clear();
          return checkMissed();
        }, e => toast(`Couldn't do that (${errText(e)})`))
        .finally(() => { doBtn.disabled = false; });
    }
    // the songs not looked for yet; when every song has been, all of them again (YouTube's results change, and
    // a search on a bad day can miss the artist's own uploads: never a button that does nothing)
    const retry = h("button", { class: "btn", type: "button", id: "laAgain", title: "Search YouTube Music again", onclick: () => {
      const waiting = missed.songs.filter(x => !x.cands || x.error).map(x => x.key);
      look(waiting.length ? waiting : missed.songs.map(x => x.key));
    } }, icon("refresh"), "Look Again");
    const close0 = sheet("Songs without a safe match", h("div", { class: "tagedit" },
      h("h3", {}, "Songs without a safe YouTube match"),
      h("p", { class: "note ed-sub" }, "These weren't downloaded: no upload passed the checks (same artist, same version, about the same length). "
        + "Here are the closest ones and why each was refused. Pick one only when you're sure it's the right recording."),
      list, h("div", { class: "row ed-actions" }, count, h("span", { style: "flex:1" }),
        retry, h("button", { class: "btn ghost", type: "button", onclick: () => close() }, "Not Now"), doBtn)));
    function close() { lookOpen = null; close0(); }
    lookOpen = draw;
    window.pywebview.api.missed_seen().catch(() => {});
    draw();
    const waiting = missed.songs.filter(x => !x.cands && !x.error).map(x => x.key);
    if (waiting.length && !missed.look.running) look(waiting);
  }
  export function drawRun() {
    const box = $("runBox");
    if (!box || !dl || !dl.steps) return;
    const logScroll = box.querySelector(".log")?.scrollTop;
    const title = dl.running ? "Working…" : dl.result === "done" ? "Finished" : dl.result === "stopped" ? "Stopped" : "Stopped with a problem";
    const queue = dl.queue || [];
    const stop = everything => window.pywebview.api.stop_download(everything)
      .then(() => toast(everything ? "Stopping everything…" : queue.length ? "Stopping… the next one starts after" : "Stopping…"),
        e => toast(`Couldn't stop (${errText(e)})`));
    const kids = [head(title, dl.label,
      dl.running && queue.length ? h("button", { class: "btn ghost", type: "button", id: "stopAll", onclick: () => stop(true) }, "Stop All") : null,
      dl.running ? h("button", { class: "btn", type: "button", id: "stopDownload", onclick: () => stop(false) }, icon("x"), "Stop")
        : h("button", { class: "btn primary", type: "button", "data-addon": "downloads", onclick: () => go("get") }, icon("get"), "Get More Music"))];
    if (!dl.running) kids.push(h("div", { class: "summary" + (dl.result === "done" && !dl.problems.length ? "" : " warn") },
      h("div", {}, h("b", {}, dl.summary || title),
        dl.problems.length ? h("ul", {}, dl.problems.slice(-5).map(p => h("li", {}, p))) : null),
      dl.result === "done" ? h("button", { class: "btn", type: "button", onclick: () => go("genres") }, icon("tag"), "Review Genres") : null,
      // yt-dlp's own words when it's out of date with YouTube: offer the fix right here
      /requested format is not available|unable to extract|nsig|signature (function|extraction)|please report this issue/i.test([...dl.problems, ...dl.log].join("\n"))
        ? h("button", { class: "btn primary", type: "button", id: "fixYtdlp", onclick: e => {
            const b = e.currentTarget; b.disabled = true; b.textContent = "Updating yt-dlp…";
            window.pywebview.api.check_updates()
              .then(st => st.ytdlp.newer ? window.pywebview.api.install_update("ytdlp") : Promise.reject(new Error("yt-dlp is already the newest; YouTube may have changed again since")))
              .then(st => { b.textContent = "Updated"; toast(`yt-dlp updated to ${st.ytdlp.have}. Try the download again.`); },
                err => { b.disabled = false; b.textContent = "Update yt-dlp"; toast(`Couldn't update (${errText(err)})`); });
          } }, icon("refresh"), "Update yt-dlp") : null));
    const look = lookCard();   // Look Again: searching, or songs waiting for a pick
    if (look) kids.push(look);
    kids.push(h("div", { class: "steps" }, dl.steps.map(st => {
      const pct = st.state === "done" ? 100 : st.total ? Math.round(st.done / st.total * 100) : 0;
      // "12 of 718 albums": each step says what it counts (downloadrun._first_step's unit)
      const sub = { done: "Done", active: st.total ? `${Math.min(st.done, st.total)} of ${st.unit ? plural(st.total, st.unit) : st.total}` : STEP_VERB[st.key], skipped: "Not needed", stopped: "Stopped", waiting: "Waiting", notrun: "Didn't run" }[st.state];
      return h("div", { class: "step " + st.state }, h("b", {}, st.name), h("small", {}, sub), h("div", { class: "pb" }, h("i", { style: `width:${pct}%` })));
    })));
    if (dl.running && dl.now) kids.push(h("p", { class: "note", style: "margin:-10px 0 14px" }, dl.now));
    kids.push(h("div", { class: "runlist", id: "runSongs" }, dl.songs.map(runSong)));
    const KIND = { album: "Album", links: "YouTube link", service: "Spotify / Apple Music link", playlists: "Playlist update", import: "Import", rematch: "Match check", scan: "Folder scan" };
    if (queue.length) kids.push(h("h2", { class: "section-title" }, "Up Next"), h("div", { class: "runlist", id: "runQueue" },
      queue.map(q => h("div", { class: "runrow" }, placeholder(q.label), h("div", {}, h("b", {}, q.label), h("small", {}, (q.kind === "links" || q.kind === "service") && q.urls.length ? q.urls.join(" · ") : KIND[q.kind] || "")),
        h("div", { class: "act" }, h("button", { class: "btn ghost small", type: "button", title: "Take it out of the queue",
          onclick: () => window.pywebview.api.unqueue_download(q.qid).then(gone => {
            toast(gone ? "Removed from the queue" : "It already started");
            return window.pywebview.api.download_status().then(st => { dl = st; dlLcd(); drawRun(); });
          }, e => toast(`Couldn't remove it (${errText(e)})`)) }, "Remove"))))));
    // downloads that finished earlier in this session (the newest is the one shown above once all are done)
    const earlier = (dl.finished || []).filter(f => f.seq !== dl.seq || dl.running);
    const CHIP = { done: ["ok", "Finished"], stopped: ["mute", "Stopped"], failed: ["bad", "Problem"] };
    if (earlier.length) kids.push(h("h2", { class: "section-title" }, "Earlier"), h("div", { class: "runlist", id: "runEarlier" },
      earlier.map(f => h("div", { class: "runrow" }, placeholder(f.label), h("div", {}, h("b", {}, f.label), h("small", {}, f.summary || "")),
        h("div", { class: "act" }, h("span", { class: "chip " + (CHIP[f.result] || CHIP.failed)[0] }, (CHIP[f.result] || CHIP.failed)[1]))))));
    const logBox = h("pre", { class: "log", hidden: !dlLogOpen }, dl.log.join("\n") || "Nothing yet");
    kids.push(h("button", { class: "btn ghost", type: "button", style: "margin-top:10px", onclick: () => { dlLogOpen = !dlLogOpen; logBox.hidden = !dlLogOpen; } }, "Show Log"), logBox);
    box.replaceChildren(...kids);
    if (logScroll != null) logBox.scrollTop = logScroll;
  }

