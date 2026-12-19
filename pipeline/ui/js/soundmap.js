// Sound map data: playlistmap.py's map of the library joined to L.songs (BX), moods, likeness. Used by
// Albums, Artists, Explore, Preferences and the Playlist Builder.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { IN_APP, L, apiReady, cover } from "./core.js";
  import { FAMILY_HUE } from "./genres.js";
  import { PL } from "./builder.js";
  import { MAP, mapTarget } from "./explore-map.js";
  // ---------- Playlist Builder: circle a vibe on a map of your library, or describe it in Recipe ----------
  // The map comes from playlistmap.py (Python builds it once per library change): areas named after their tags,
  // positions for three layouts, each song's similar songs, and how it sounds (energy, brightness, beat, mood,
  // BPM; ranked within YOUR library). Playlists are saved as .m3u8 files in the music folder's Playlists.
  // e energy, m mood (darker..brighter), t tempo, d beat: ranks 0-1 within this library; heard by sound_measuring/listen.py
  // (listening on): v vocals, r rap/spoken, el electronic (low = acoustic), dn danceable; the song's shape
  // (sound_measuring/shape.py, the barcode): sw loudness swings, bu builds up, io start vs middle (low = quiet start),
  // ou end vs middle (low = fades out)
  export const HEARD_KEYS = ["v", "r", "el", "dn"];
  export const SHAPE_KEYS = ["sw", "bu", "io", "ou"];
  export const MOODS = {
    rainy: { e: [0, .4], m: [0, .5], tags: ["acoustic", "piano", "jazz", "mellow", "sad", "chill", "ambient", "lo-fi"], say: "calm and darker" },
    calm: { e: [0, .35], tags: ["chill", "mellow", "acoustic", "ambient"], say: "calm" },
    chill: { e: [0, .45], tags: ["chill", "lo-fi", "mellow", "chillout"], say: "calm" },
    sad: { m: [0, .35], e: [0, .55], tags: ["sad", "melancholy", "emotional", "ballad"], say: "darker, not loud" },
    happy: { m: [.6, 1], e: [.4, 1], tags: ["happy", "upbeat", "summer", "feel good"], say: "brighter, lively" },
    summer: { m: [.55, 1], e: [.45, 1], tags: ["summer", "upbeat", "latin", "reggae"], say: "brighter, lively" },
    gym: { e: [.7, 1], t: [.55, 1], tags: ["workout", "edm", "hard rock", "metal", "rap", "dance"], say: "loud and fast" },
    workout: { e: [.7, 1], t: [.55, 1], tags: ["workout", "edm", "dance", "rap"], say: "loud and fast" },
    energetic: { e: [.7, 1], tags: ["upbeat", "energetic"], say: "loud" },
    party: { e: [.6, 1], dn: [.6, 1], tags: ["party", "dance", "club", "house"], say: "loud and danceable" },
    dance: { dn: [.65, 1], e: [.4, 1], tags: ["dance", "house", "disco", "club"], say: "danceable" },
    focus: { e: [0, .5], v: [0, .4], tags: ["instrumental", "ambient", "lo-fi", "jazz", "piano"], say: "calm, few or no vocals" },
    study: { e: [0, .5], v: [0, .35], tags: ["instrumental", "lo-fi", "ambient", "classical"], say: "calm, few or no vocals" },
    sleep: { e: [0, .2], t: [0, .45], tags: ["ambient", "piano", "sleep"], say: "very calm and slow" },
    acoustic: { el: [0, .3], e: [0, .65], tags: ["acoustic", "folk", "singer-songwriter", "unplugged"], say: "acoustic instruments, not loud" },
    instrumental: { v: [0, .2], tags: ["instrumental", "classical", "jazz", "post-rock", "soundtrack"], say: "no singing" },
    rap: { r: [.75, 1], tags: ["rap", "hip-hop", "hip hop", "trap"], say: "rapping" },
    electronic: { el: [.75, 1], tags: ["electronic", "edm", "house", "techno", "synthpop"], say: "electronic sounds" },
    steady: { sw: [0, .3], tags: ["chill", "ambient", "lo-fi", "minimal"], say: "steady loudness, no big drops" },
    "builds up": { bu: [.8, 1], tags: ["post-rock", "progressive"], say: "gets louder as it goes" },
    "loud throughout": { e: [.65, 1], sw: [0, .35], tags: ["metal", "hard rock", "punk", "edm"], say: "loud from start to end" },
    "quiet start": { io: [0, .15], tags: [], say: "starts quietly" },
    "fades out": { ou: [0, .15], tags: [], say: "fades out at the end" },
  };
  Object.assign(MOODS, { rain: MOODS.rainy, relax: MOODS.calm, relaxing: MOODS.calm, pump: MOODS.gym, hype: MOODS.energetic, upbeat: MOODS.happy,
    unplugged: MOODS.acoustic, "hip hop": MOODS.rap, edm: MOODS.electronic,
    "slow build": MOODS["builds up"], crescendo: MOODS["builds up"], "fade out": MOODS["fades out"] });
  export const BX = { forL: null, readyFor: null, loading: null, S: [], byId: new Map(), areas: [], tagCount: new Map(), common: new Set(), bpmRank: new Map(), measured: 0, total: 0 };
  export const genreHue = g => { const k = g.toLowerCase(); if (k in FAMILY_HUE) return FAMILY_HUE[k]; let x = 0; for (const c of k) x = (x * 31 + c.charCodeAt(0)) % 360; return x; };
  export function builderData() {
    if (BX.forL !== L) BX.loading = null;   // the library reloaded (a download): the map may have changed
    if (BX.loading) return BX.loading;
    BX.forL = L;
    const get = IN_APP ? apiReady.then(() => window.pywebview.api.playlist_map())
      : fetch("playlistmap.json").then(r => { if (!r.ok) throw new Error("the sample map isn't here"); return r.json(); });
    BX.loading = get.then(d => { prepareMap(d); return d; }, e => { BX.loading = null; throw e; });
    return BX.loading;
  }
  function prepareMap(d) {
    const at = new Map(L.songs.map((s, i) => [s.id, i]));
    const pos = new Int32Array(d.songs.length).fill(-1), S = [];
    d.songs.forEach((m, k) => { const i = at.get(m.id); if (i == null) return; const s = L.songs[i];
      pos[k] = S.length; S.push({ ...m, t: s.t, a: s.a, aid: s.aid, ft: s.ft, al: s.al, alb: s.alb, len: s.len, g: s.g, yr: s.y, add: s.add, tm: new Map(m.tags) }); });
    S.forEach(s => { s.nb = s.nb.map(j => pos[j]).filter(j => j >= 0); });
    BX.S = S; BX.byId = new Map(S.map(s => [s.id, s])); BX.areas = d.areas || []; BX.readyFor = L;   // the library this map is of
    BX.measured = d.measured || 0; BX.heard = d.heard || 0; BX.total = d.total || S.length;
    BX.tagCount = new Map(); S.forEach(s => s.tags.forEach(([t]) => BX.tagCount.set(t, (BX.tagCount.get(t) || 0) + 1)));
    BX.common = new Set([...(d.common || []), ...[...BX.tagCount].filter(([, n]) => n > S.length * 0.6).map(([t]) => t)]);
    BX.bpmRank = new Map(); S.slice().sort((a, b) => a.bpm - b.bpm).forEach((s, i) => BX.bpmRank.set(s.id, i / Math.max(1, S.length - 1)));
    // ranks 0-1 for the Custom layout's axes that aren't ranks already; songs without a value sit in the middle
    const rankBy = f => { const have = S.filter(s => f(s)), m = new Map(); have.slice().sort((a, b) => f(a) - f(b)).forEach((s, i) => m.set(s.id, i / Math.max(1, have.length - 1))); return m; };
    BX.rank = { bpm: BX.bpmRank, len: rankBy(s => s.len), y: rankBy(s => s.yr) };   // (yr: s.y is the map position)
    PL.ids = PL.ids.filter(id => BX.byId.has(id));
    MAP.cur = MAP.from = MAP.to = S.map(s => mapTarget(s, MAP.axes)); MAP.sel = []; MAP.poly = null; MAP.lit = null;
  }

  // similarity: kept Last.fm tags (75%) + measured sound (25%); double-time tempo counts as close
  const tempoGap = (a, b) => { const d = Math.abs(Math.log2(a.bpm || 120) - Math.log2(b.bpm || 120)) % 1; return Math.min(d, 1 - d); };
  function tagSim(a, b) { let s = 0; for (const [t, w] of a.tags) { const v = b.tm.get(t); if (v) s += w * v; } return s; }
  function soundSim(a, b) { const d = (a.e - b.e) ** 2 + (a.b - b.b) ** 2 + (a.d - b.d) ** 2 + (a.m - b.m) ** 2 + (2 * tempoGap(a, b)) ** 2; return Math.exp(-d / 0.25); }
  export const vibeSim = (a, b) => 0.75 * tagSim(a, b) + 0.25 * soundSim(a, b);
  export function vibeTags(songs, n = 5) {
    const w = new Map(); songs.forEach(s => s.tags.forEach(([t, v]) => { if (!BX.common.has(t)) w.set(t, (w.get(t) || 0) + v); }));
    return [...w].sort((a, b) => b[1] - a[1]).slice(0, n).map(([t]) => t);
  }
  export function inMood(s, mood) {
    const v = { e: s.e, m: s.m, d: s.d, t: BX.bpmRank.get(s.id) ?? .5, v: s.v, r: s.r, el: s.el, dn: s.dn, sw: s.sw, bu: s.bu, io: s.io, ou: s.ou };
    let keys = ["e", "m", "d", "t", ...HEARD_KEYS, ...SHAPE_KEYS].filter(k => mood[k]);
    // not heard (or no shape) yet: judged on the rest, or left out if that's all there is
    const missing = [...(s.ls ? [] : HEARD_KEYS), ...(s.sh ? [] : SHAPE_KEYS)];
    if (keys.some(k => missing.includes(k))) {
      keys = keys.filter(k => !missing.includes(k));
      if (!keys.length) return false;
    }
    return keys.every(k => v[k] >= mood[k][0] && v[k] <= mood[k][1]);
  }
  export const songCover = s => cover(L.albums[s.alb], "art");
