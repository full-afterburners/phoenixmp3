// The song's form for the visualizer (2026-12-21), loaded by js/visualizer.js when it opens: where the song rises and
// falls, read from its barcode, so a big moment can be felt coming and Auto can change scene on it. A few ms a song.
  const FORM_SMOOTH = 2;          // slices each side when smoothing the barcode's loudness
  const FORM_GAP = 10;            // slices between two turns of the song
  const FORM_JUMP = 0.12;         // loudness change (0-1) that makes a turn

  // ---------- the song's form ----------
  // From the barcode's loudness (160 slices): "rise" = where the song jumps up (a chorus or a drop), "fall" = where it
  // drops back. Each turn is [time in s, "rise"|"fall", how big].
  export function songForm(strip, len) {
    if (!strip || !len) return null;
    const n = strip.length / 3, raw = Array.from({ length: n }, (_, k) => strip[k * 3 + 2] / 255);
    const lo = raw.map((_, k) => { let t = 0, c = 0; for (let j = k - FORM_SMOOTH; j <= k + FORM_SMOOTH; j++) if (j >= 0 && j < n) { t += raw[j]; c++; } return t / c; });
    const mean = (a, z) => { let t = 0, c = 0; for (let k = Math.max(0, a); k < Math.min(n, z); k++) { t += lo[k]; c++; } return c ? t / c : 0; };
    const jump = lo.map((_, k) => mean(k, k + 5) - mean(k - 6, k));
    const turns = [];
    for (let k = 6; k < n - 3; k++) {
      const j = jump[k];
      if (Math.abs(j) < FORM_JUMP) continue;
      if (Math.abs(j) < Math.abs(jump[k - 1]) || Math.abs(j) < Math.abs(jump[k + 1])) continue;   // the steepest point
      const last = turns[turns.length - 1];
      if (last && k - last.k < FORM_GAP) { if (Math.abs(j) > Math.abs(last.j)) turns.pop(); else continue; }
      turns.push({ k, j });
    }
    return { loud: lo, turns: turns.map(({ k, j }) => [k / n * len, j > 0 ? "rise" : "fall", Math.abs(j)]) };
  }
  // where the song is against its form: coming = 0-1 in the RISE_S before a rise, flash = 1 at a rise fading over 1.5 s
  export function formNow(form, at, aheadS = 4) {
    const out = { coming: 0, flash: 0, part: 0 };
    if (!form) return out;
    for (const [t, kind] of form.turns) {
      if (t <= at) out.part++;
      if (kind !== "rise") continue;
      const until = t - at;
      if (until > 0 && until < aheadS) out.coming = Math.max(out.coming, Math.pow(1 - until / aheadS, 2));
      if (until <= 0 && until > -1.5) out.flash = Math.max(out.flash, 1 + until / 1.5);
    }
    return out;
  }
  // the form as a strip (its own small canvas, W x H): loudness, the turns, where we are
  export function drawForm(ctx, W, H, form, at, len) {
    const x0 = W * 0.03, w = W * 0.94, y0 = H * 0.68, h = H * 0.55, n = form.loud.length;
    ctx.fillStyle = "rgba(0,0,0,.5)"; ctx.fillRect(0, 0, W, H);
    for (let k = 0; k < n; k++) {
      const v = form.loud[k];
      ctx.fillStyle = `rgba(255,255,255,${0.25 + 0.5 * v})`;
      ctx.fillRect(x0 + k / n * w, y0 - v * h, Math.max(1, w / n - 1), v * h);
    }
    for (const [t, kind] of form.turns) {
      ctx.fillStyle = kind === "rise" ? "#ffcf4a" : "#6cb4ff";
      ctx.fillRect(x0 + t / len * w - 1.5, y0 - h - 2, 3, h + 4);
    }
    ctx.fillStyle = "#ff4d6d"; ctx.fillRect(x0 + at / len * w - 1, 0, 2, y0 + 2);
    ctx.font = `${Math.round(H * 0.18)}px InterApp, sans-serif`; ctx.fillStyle = "rgba(255,255,255,.8)";
    ctx.fillText("the song's form: yellow = it rises, blue = it falls back", x0, H * 0.92);
  }
