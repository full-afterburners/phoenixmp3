// The test handle: window.__phx.NAME is any page module's NAME (live: __phx.PL is the current playlist). The test
// scripts run code in the page through the browser's debug port, and module names aren't global. Not used by the
// page itself; ui/tests/bundle.mjs gives the one-file copy the same handle.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import * as core from "./core.js";
  import * as router from "./router.js";
  import * as soundmap from "./soundmap.js";
  import * as playlist_menu from "./playlist-menu.js";
  import * as albums from "./albums.js";
  import * as record_boxes from "./record-boxes.js";
  import * as editor from "./editor.js";
  import * as artists from "./artists.js";
  import * as songs from "./songs.js";
  import * as genres from "./genres.js";
  import * as get_music from "./get-music.js";
  import * as library_search from "./library-search.js";
  import * as downloads from "./downloads.js";
  import * as activity from "./activity.js";
  import * as builder_map from "./builder-map.js";
  import * as new_playlist from "./new-playlist.js";
  import * as builder from "./builder.js";
  import * as explore_map from "./explore-map.js";
  import * as explore from "./explore.js";
  import * as playlists from "./playlists.js";
  import * as preferences from "./preferences.js";
  import * as folders from "./folders.js";
  import * as main from "./main.js";
  const MODULES = [core, router, soundmap, playlist_menu, albums, record_boxes, editor, artists, songs, genres, get_music, library_search, downloads, activity, builder_map, new_playlist, builder, explore_map, explore, playlists, preferences, folders, main];
  window.__phx = new Proxy({}, { get: (_, k) => MODULES.find(m => k in m)?.[k], has: (_, k) => MODULES.some(m => k in m) });
