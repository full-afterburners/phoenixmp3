// Last: the page table (VIEWS, which names every page) and the start-up wiring.
// One of the page's plain scripts, loaded in a fixed order by index.html; they share one scope.
"use strict";
  // ---------- views ----------
  const VIEWS = {
    recent: viewRecent, albums: viewAlbums, album: viewAlbum, artists: viewArtists, artist: viewArtist,
    songs: viewSongs, genres: viewGenres, genre: viewGenre, get: viewGet, activity: viewActivity,
    playlists: viewPlaylists, playlist: viewPlaylistFile, prefs: viewPrefs, folder: viewFolder, mbartist: viewMbArtist, mbalbum: viewMbAlbum, builder: viewBuilder, explore: viewExplore,
  };
  // ---------- wiring ----------
  window.addEventListener("focus", () => { if (folderState) checkFolder(); });
  $("lcd").addEventListener("click", () => go("activity"));
  $("menuBtn").addEventListener("click", () => $("app").classList.toggle("open"));
  view.addEventListener("click", e => { if (e.target === view) $("app").classList.remove("open"); });
  $("sideSearch").addEventListener("submit", e => { e.preventDefault(); getState.q = $("sideQ").value; getState.pick = null; go("get"); });
  window.addEventListener("hashchange", route);
  setStartPage(startPage);
  route();
  checkFolder();   // the first-start screen, or the banner when the music folder isn't there
  checkMissed("start");   // songs without a YouTube match from an earlier session
  Promise.all([load("data"), fetchJSON("demo.json")]).then(([d, demo]) => {
    DEMO = demo; L = d;
    Object.assign(prefsState, Object.fromEntries(Object.entries(d.settings || {}).filter(([k]) => k in prefsState)));
    useSavedRules();
    derive(); route();
    // a re-file started before the page reloaded keeps running in Python: show its progress again
    if (IN_APP) window.pywebview.api.refile_status().then(st => { if (st.running) watchRefile(); }, () => {});
    // the same for a download started before a reload
    if (IN_APP) window.pywebview.api.download_status().then(st => { if (st.running) { dl = st; watchDownload();
      if ((location.hash || "").startsWith("#activity")) route();   // already on Activity: show the run, not the last summary
    } }, () => {});
    // The theme is kept in Python too (app-prefs.json): WebView2 can lose a just-saved localStorage value
    if (IN_APP) window.pywebview.api.get_settings().then(r => {
      // Python's start page wins too; if the window is still on it (no page picked yet), go there
      if (r.start in START_PAGES && r.start !== startPage) { setStartPage(r.start); if (!location.hash) route(); }
      if (r.wall_show in WALL_SHOW_CHOICES && r.wall_show !== wallShowMin) setWallShow(r.wall_show);
      if (r.wall_across in WALL_ACROSS_CHOICES) setWallAcross(r.wall_across);
      if (r.wall_speed in WALL_SPEED_CHOICES) setWallSpeed(r.wall_speed);
      if (!r.theme) return window.pywebview.api.set_theme(theme);   // first start: keep the one the page remembered
      if (r.theme !== theme) { theme = r.theme; applyTheme(theme); try { localStorage.setItem("phx-theme", theme); } catch (_) {} }
    }).catch(() => {});
  }).catch(err => { loadError = errText(err); route(); });
