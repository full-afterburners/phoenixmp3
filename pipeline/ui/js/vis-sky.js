// Flight's colours (loaded with js/visualizer.js, never by main.js): the playing cover's palette for the ridgelines, and
// the sky they fly towards: the Albums page's colour wall (your covers as one rainbow), drifting up behind the horizon.
  import { L } from "./core.js";
  import { coverColours, wallOrder } from "./albums.js";
  const PAL_PX = 40;             // the cover is read at this many pixels across
  const PAL_COLOURS = 6;         // colours looked for; near-twins are joined, so a plain cover gives fewer
  const PAL_ROUNDS = 8;
  const PAL_JOIN = 0.13;         // two colours closer than this (RGB, 0-1 a channel) are one
  const PAL_MIN_SHARE = 0.03;    // a colour covering less of the cover than this is left out
  const PAL_LIGHT = [50, 72];    // lines are never darker or lighter than this (%), or a dark cover couldn't be seen
  const SKY_ROWS = 4;            // rows of covers between the top of the screen and the horizon
  const SKY_GAP = 0.05;          // between covers, of a cover
  const SKY_ALBUMS = 1500;       // a bigger library is sampled evenly along its album list

  // ---------- the cover's palette ----------
  const rgbDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  // [hue, saturation %, lightness %]; near-black pixels are noisy, so their saturation is taken down
  function lineColour([r, g, b]) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn, l = (mx + mn) / 2;
    const s = c ? c / (1 - Math.abs(2 * l - 1)) * Math.min(1, mx / 0.25) : 0;
    const hue = !c ? 0 : mx === r ? (g - b) / c : mx === g ? (b - r) / c + 2 : (r - g) / c + 4;
    return [Math.round((hue * 60 + 360) % 360), Math.round(s * 100), Math.round(PAL_LIGHT[0] + (PAL_LIGHT[1] - PAL_LIGHT[0]) * l)];
  }
  // The main colours of RGBA pixels, most of the cover first: k-means started from the average and then always the pixel
  // farthest from the colours so far, so a small bright accent is found too. {colours: [{hsl, share}]}
  export function paletteFrom(data) {
    const px = [];
    for (let i = 0; i < data.length; i += 4) px.push([data[i] / 255, data[i + 1] / 255, data[i + 2] / 255]);
    const mean = list => [0, 1, 2].map(k => list.reduce((t, p) => t + p[k], 0) / list.length);
    const nearest = (p, mids) => mids.reduce((best, m, k) => rgbDist(p, m) < rgbDist(p, mids[best]) ? k : best, 0);
    let mids = [mean(px)];
    while (mids.length < PAL_COLOURS) {
      const gap = px.map(p => Math.min(...mids.map(m => rgbDist(p, m))));
      mids.push(px[gap.indexOf(Math.max(...gap))]);
    }
    let groups = [];
    for (let round = 0; round < PAL_ROUNDS; round++) {
      groups = mids.map(() => []);
      px.forEach(p => groups[nearest(p, mids)].push(p));
      mids = mids.map((m, k) => groups[k].length ? mean(groups[k]) : m);
    }
    const found = [];
    mids.map((m, k) => ({ m, n: groups[k].length })).sort((a, b) => b.n - a.n).forEach(({ m, n }) => {
      const twin = found.find(f => rgbDist(f.m, m) < PAL_JOIN);
      if (twin) twin.n += n; else found.push({ m, n });
    });
    const kept = found.filter(f => f.n / px.length >= PAL_MIN_SHARE), total = kept.reduce((t, f) => t + f.n, 0);
    const colours = kept.map(f => ({ hsl: lineColour(f.m), share: f.n / total }));
    return { colours };
  }
  export function paletteOf(img) {
    const cv = document.createElement("canvas"); cv.width = cv.height = PAL_PX;
    const c = cv.getContext("2d", { willReadFrequently: true }); c.drawImage(img, 0, 0, PAL_PX, PAL_PX);
    return paletteFrom(c.getImageData(0, 0, PAL_PX, PAL_PX).data);
  }
  // Where each note (the barcode's hue, 0-255) falls among the song's own notes, 0-1: most songs stay on a few notes, and
  // by the hue itself they would only ever reach one or two of the cover's colours. Without a barcode, the hue itself.
  export function noteSpread(strip) {
    const count = new Float64Array(256);
    if (strip) for (let i = 0; i < strip.length; i += 3) count[strip[i]]++; else count.fill(1);
    const total = count.reduce((t, n) => t + n, 0);
    let below = 0;
    return Array.from(count, n => { const at = (below + n / 2) / total; below += n; return at; });
  }
  // The palette's colour for a note's place (0-1): the notes are shared out among the colours, so the lines change
  // colour with the harmony. A bigger colour gets more of them, evened out (square root), and a strong one more than a
  // grey one, or a black and white cover with a red sticker would be all grey.
  const palWeight = c => Math.sqrt(c.share) * (0.35 + c.hsl[1] / 100);
  export function paletteAt(pal, place) {
    let at = place * pal.colours.reduce((t, c) => t + palWeight(c), 0);
    for (const c of pal.colours) { at -= palWeight(c); if (at < 0) return c.hsl; }
    return pal.colours.at(-1).hsl;
  }

  // ---------- the sky: the colour wall ----------
  // Rows are drawn once each into their own small canvas as they come up and slid from then on, so a frame only copies
  // SKY_ROWS + 1 pictures. It starts at the row holding the playing album, and goes round at the end.
  const SKY = { forL: null, albums: null, colours: null, cols: 0, tile: 0, seq: [], first: 0, from: 0, rows: new Map() };
  function readSky() {   // the covers' colours: from the Albums page's own cache when its wall has been open
    SKY.forL = L; SKY.albums = null; SKY.rows.clear(); SKY.cols = 0;
    const mine = L, all = L.albums.filter(al => al.cover), every = Math.max(1, all.length / SKY_ALBUMS);
    const some = Array.from({ length: Math.floor(all.length / every) }, (_, i) => all[Math.floor(i * every)]);
    if (some.length) coverColours(some, () => {}).then(cols => { if (SKY.forL === mine) { SKY.colours = cols; SKY.albums = some; } }, () => {});
  }
  function layOut(W, tile, playing, moved) {
    SKY.from = moved;
    SKY.cols = Math.ceil(W / tile); SKY.tile = tile; SKY.rows.clear();
    SKY.seq = wallOrder(SKY.albums, SKY.colours, SKY.cols);
    const at = playing ? SKY.seq.findIndex(al => al.id === playing.id) : -1;
    SKY.first = at < 0 ? 0 : Math.max(0, Math.floor(at / SKY.cols) - Math.floor(SKY_ROWS / 2));
  }
  function skyRow(r, W) {
    if (SKY.rows.has(r)) return SKY.rows.get(r);
    const { tile, cols, seq } = SKY, cv = document.createElement("canvas"); cv.width = W; cv.height = Math.ceil(tile);
    const ctx = cv.getContext("2d"), gap = tile * SKY_GAP, x0 = (W - cols * tile) / 2;
    const from = r % Math.ceil(seq.length / cols) * cols, row = seq.slice(from, from + cols);
    for (let c = 0; c < cols; c++) {
      const img = new Image();   // the last row of the wall may be short: it repeats
      img.onload = () => { const m = Math.min(img.naturalWidth, img.naturalHeight);
        ctx.drawImage(img, (img.naturalWidth - m) / 2, (img.naturalHeight - m) / 2, m, m, x0 + c * tile + gap / 2, gap / 2, tile - gap, tile - gap); };
      img.src = row[c % row.length].cover;
    }
    SKY.rows.set(r, cv);
    return cv;
  }
  // Draws the wall from the top of the screen to the horizon, `moved` px along, at `dim` brightness (0-1), sinking into
  // the sky's own glow at the horizon. False while there's nothing to show.
  export function drawSky(ctx, W, horizon, moved, dim, playing) {
    if (SKY.forL !== L) readSky();
    if (!SKY.albums) return false;
    const tile = horizon / SKY_ROWS;
    if (SKY.cols !== Math.ceil(W / tile) || SKY.tile !== tile) layOut(W, tile, playing, moved);
    const gone = moved - SKY.from, top = Math.floor(gone / tile), shift = gone - top * tile;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, horizon); ctx.clip();
    ctx.globalAlpha = Math.min(1, dim);
    for (let k = 0; k <= SKY_ROWS; k++) ctx.drawImage(skyRow(SKY.first + top + k, W), 0, k * tile - shift);
    ctx.restore();
    skyRow(SKY.first + top + SKY_ROWS + 1, W);   // the next one loads before it's needed
    for (const r of SKY.rows.keys()) if (r < SKY.first + top) SKY.rows.delete(r);
    const dusk = ctx.createLinearGradient(0, horizon * 0.55, 0, horizon);
    dusk.addColorStop(0, "rgba(0,0,0,0)"); dusk.addColorStop(1, "rgba(0,0,0,0.6)");
    ctx.fillStyle = dusk; ctx.fillRect(0, horizon * 0.55, W, horizon * 0.45 + 1);
    return true;
  }
  export const forgetSky = () => { SKY.cols = 0; SKY.rows.clear(); };   // laid out afresh next time (the colours stay)
  export const skyParts = () => SKY;   // for dev/player/visualizer_test.mjs
