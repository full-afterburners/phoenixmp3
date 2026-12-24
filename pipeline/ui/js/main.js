// Last: the page table (VIEWS, which names every page) and the start-up wiring.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import "./core.js";
  import "./play.js";
  import "./router.js";
  import "./soundmap.js";
  import "./playlist-menu.js";
  import "./shapes.js";
  import "./albums.js";
  import "./record-boxes.js";
  import "./editor.js";
  import "./artists.js";
  import "./songs.js";
  import "./genres.js";
  import "./get-music.js";
  import "./library-search.js";
  import "./downloads.js";
  import "./activity.js";
  import "./builder-map.js";
  import "./new-playlist.js";
  import "./builder.js";
  import "./explore-map.js";
  import "./explore.js";
  import "./playlists.js";
  import "./preferences.js";
  import "./folders.js";
  import "./handle.js";
  import { $, IN_APP, START_PAGES, apiReady, errText, fetchJSON, load, setDemo, setLibrary, setLoadError, setStartPage, setTheme,
    startPage, theme, view } from "./core.js";
  import { go, refresh, route } from "./router.js";
  import { WALL_ACROSS_CHOICES, WALL_SHOW_CHOICES, WALL_SPEED_CHOICES, setWallAcross, setWallShow, setWallSpeed, viewAlbum,
    viewAlbums, viewRecent, wallShowMin } from "./albums.js";
  import { viewArtist, viewArtists } from "./artists.js";
  import { viewSongs } from "./songs.js";
  import { useSavedRules, viewGenre, viewGenres, watchRefile } from "./genres.js";
  import { viewGet, viewMbAlbum, viewMbArtist } from "./get-music.js";
  import { sideSearch, viewFind } from "./library-search.js";
  import { checkMissed, setDl, watchDownload } from "./downloads.js";
  import { viewActivity } from "./activity.js";
  import { viewBuilder } from "./builder.js";
  import { viewExplore } from "./explore.js";
  import { viewPlaylistFile, viewPlaylists } from "./playlists.js";
  import { prefsState, viewPrefs } from "./preferences.js";
  import { checkFolder, folderState, viewFolder } from "./folders.js";
  import { setPlayIn } from "./play.js";
  // ---------- views ----------
  export const VIEWS = {
    recent: viewRecent, albums: viewAlbums, album: viewAlbum, artists: viewArtists, artist: viewArtist,
    songs: viewSongs, genres: viewGenres, genre: viewGenre, get: viewGet, find: viewFind, activity: viewActivity,
    playlists: viewPlaylists, playlist: viewPlaylistFile, prefs: viewPrefs, folder: viewFolder, mbartist: viewMbArtist, mbalbum: viewMbAlbum, builder: viewBuilder, explore: viewExplore,
  };
  // ---------- wiring ----------
  window.addEventListener("focus", () => { if (folderState) checkFolder(); });
  $("lcd").addEventListener("click", () => go("activity"));
  $("menuBtn").addEventListener("click", () => $("app").classList.toggle("open"));
  view.addEventListener("click", e => { if (e.target === view) $("app").classList.remove("open"); });
  $("sideSearch").addEventListener("submit", e => { e.preventDefault(); sideSearch($("sideQ").value); });
  window.addEventListener("hashchange", route);
  setStartPage(startPage);
  route();
  checkFolder();   // the first-start screen, or the banner when the music folder isn't there
  // marks for dev/cover-art/start_perf.mjs: how long each step of the start took
  if (apiReady) apiReady.then(() => performance.mark("phx-api"));
  Promise.all([load("data"), fetchJSON("demo.json")]).then(([d, demo]) => {
    performance.mark("phx-data");
    setDemo(demo); setLibrary(d);
    Object.assign(prefsState, Object.fromEntries(Object.entries(d.settings || {}).filter(([k]) => k in prefsState)));
    useSavedRules();
    refresh();
    performance.mark("phx-drawn");
    checkMissed("start");   // songs without a YouTube match from an earlier session (once the add-on switches are known)
    // a re-file started before the page reloaded keeps running in Python: show its progress again
    if (IN_APP) window.pywebview.api.refile_status().then(st => { if (st.running) watchRefile(); }, () => {});
    // the same for a download started before a reload
    if (IN_APP) window.pywebview.api.download_status().then(st => { if (st.running) { setDl(st); watchDownload();
      if ((location.hash || "").startsWith("#activity")) route();   // already on Activity: show the run, not the last summary
    } }, () => {});
    // The theme is kept in Python too (app-prefs.json): WebView2 can lose a just-saved localStorage value
    if (IN_APP) window.pywebview.api.get_settings().then(r => {
      // Python's start page wins too; if the window is still on it (no page picked yet), go there
      if (r.start in START_PAGES && r.start !== startPage) { setStartPage(r.start); if (!location.hash) route(); }
      if (r.wall_show in WALL_SHOW_CHOICES && r.wall_show !== wallShowMin) setWallShow(r.wall_show);
      if (r.wall_across in WALL_ACROSS_CHOICES) setWallAcross(r.wall_across);
      if (r.wall_speed in WALL_SPEED_CHOICES) setWallSpeed(r.wall_speed);
      setPlayIn(r.play_in, r.player_key);   // the built-in player or the usual one (Preferences > Playing)
      if (!r.theme) return window.pywebview.api.set_theme(theme);   // first start: keep the one the page remembered
      if (r.theme !== theme) setTheme(r.theme);
    }).catch(() => {});
  }).catch(err => { setLoadError(errText(err)); route(); });
