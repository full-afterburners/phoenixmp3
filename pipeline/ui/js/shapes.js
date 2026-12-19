// Song shapes ("barcodes"): each song as a strip read left to right, measured from the audio (sound_measuring/shape.py).
// Colour = the notes playing (placed on the circle of fifths, so related keys get neighbouring colours), saturation =
// how clearly one set of notes leads, brightness = loudness. The album side panels (Albums and Explore) stack an
// album's songs into its flag. Part of the Sound measuring add-on.
// One of the page's modules (js/main.js imports them all); names from other files come in through the imports.
  import { IN_APP, L, apiReady, h } from "./core.js";
  // the measured slices are noisy: the notes are smoothed over a few slices so sections (verse, chorus, bridge)
  // read as blocks, the loudness over its neighbours only (the Visual Gallery prototype's choice)
  const SHAPE_HUE_WINDOW = 4, SHAPE_LOUD_WINDOW = 1;
  const SHAPE_TIP = "Song shape: left to right through the song. Brighter = louder; the colour is the notes playing.";
  const SH = { forL: null, strips: new Map(), asked: new Set() };   // decoded strips by song id, for the library loaded

  function smooth(b64) {
    const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0)), n = raw.length / 3, out = new Uint8Array(raw.length);
    for (let k = 0; k < n; k++) {
      let x = 0, y = 0, cl = 0, cn = 0, ld = 0, ln = 0;
      for (let j = Math.max(0, k - SHAPE_HUE_WINDOW); j <= Math.min(n - 1, k + SHAPE_HUE_WINDOW); j++) {
        const a = raw[j * 3] / 255 * Math.PI * 2, w = raw[j * 3 + 1] / 255 + .05;
        x += Math.cos(a) * w; y += Math.sin(a) * w; cl += raw[j * 3 + 1]; cn++;
        if (Math.abs(j - k) <= SHAPE_LOUD_WINDOW) { ld += raw[j * 3 + 2]; ln++; }
      }
      out[k * 3] = Math.round(((Math.atan2(y, x) / (Math.PI * 2)) + 1) % 1 * 255); out[k * 3 + 1] = cl / cn; out[k * 3 + 2] = ld / ln;
    }
    return out;
  }
  // a strip is painted at its own size (one pixel a slice) and CSS stretches it, which blends neighbouring slices
  function paint(canvas, bytes) {
    const n = bytes.length / 3, ctx = canvas.getContext("2d");
    canvas.width = n; canvas.height = 1;
    for (let k = 0; k < n; k++) {
      ctx.fillStyle = `hsl(${Math.round(bytes[k * 3] / 255 * 360)} ${Math.round(12 + bytes[k * 3 + 1] / 255 * 52)}% ${Math.round(6 + bytes[k * 3 + 2] / 255 * 62)}%)`;
      ctx.fillRect(k, 0, 1, 1);
    }
    canvas.classList.add("on");
  }
  // a song's strip: empty until paintShapes fills it (songs not measured yet stay empty)
  const shapeStrip = s => h("canvas", { class: "shape", "data-shape": s.id, width: 1, height: 1, "aria-hidden": "true" });
  // an album's flag: its songs' strips stacked, hidden when none of them has a shape
  export const shapeFlag = songs => h("div", { class: "shape-flag", "data-addon": "sound", title: SHAPE_TIP, hidden: true },
    songs.map(shapeStrip));
  // fills every strip under root: one request for the songs not asked about yet, then paints
  export function paintShapes(root) {
    if (!IN_APP) return Promise.resolve();   // the mockup has no measured shapes
    if (SH.forL !== L) { SH.forL = L; SH.strips = new Map(); SH.asked = new Set(); }   // the library reloaded: shapes may be new
    const canvases = [...root.querySelectorAll("canvas[data-shape]")];
    const ids = [...new Set(canvases.map(c => +c.dataset.shape))].filter(id => !SH.asked.has(id));
    ids.forEach(id => SH.asked.add(id));
    const got = ids.length ? apiReady.then(() => window.pywebview.api.song_shapes(ids))
      .then(d => Object.entries(d || {}).forEach(([id, b64]) => SH.strips.set(+id, smooth(b64))), () => ids.forEach(id => SH.asked.delete(id)))
      : Promise.resolve();
    return got.then(() => {
      canvases.forEach(c => { const b = SH.strips.get(+c.dataset.shape); if (b) paint(c, b); });
      root.querySelectorAll(".shape-flag").forEach(f => { f.hidden = !f.querySelector("canvas.on"); });
    });
  }
