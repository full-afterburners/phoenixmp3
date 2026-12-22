// What the visualizer hears: one frame of the analyser's spectrum in, the signals the pictures move with out. No
// page or audio code here, so dev/visualizer/listen_timeline.mjs runs this same file over a whole song (decoded with
// ffmpeg, through the same frequency analysis) and draws what it reacted to when. Loaded by js/visualizer.js with
// import() (not by main.js).
//
// The rule: a signal moves only for something you can hear. Measured on a dance track, a quiet rap song and a solo
// piano piece (2026-12-20): judging jumps against the last second or two found as many "kicks" in the solo piano as in
// the dance track, since something always stands out. So:
//   kick  = the bass (40-130 Hz) jumping by KICK_DB or more within RISE_FRAMES (a drum hits; the dance track's top 2%
//           of jumps were 16 dB, the piano's 5), scaled by how regular the jumps have been lately (beat): drums repeat
//   snap  = the same for the highs (4-12 kHz) with SNAP_DB (snares, hats; a piano's hammer also clicks up there)
//   voice = how loud the singing range (250 Hz-3.7 kHz: the voice, or the melody in an instrumental) is against the
//           song's own quiet moments, in dB: nothing while it's quiet, no resting value
//   level = how loud the song is now against its loudest lately, in dB (not levelled away)
//   beat  = 0-1, how regular the bass jumps have been over the last BEAT_WINDOW_S (an autocorrelation at tempos of
//           BEAT_BPM): high for a steady beat, low for a piano's free rhythm
  export const LISTEN_BANDS = 64;
  const LOW_HZ = 30, HIGH_HZ = 14000;          // the spectrum for the pictures, in LISTEN_BANDS steps
  const MIN_DB = -90, MAX_DB = -18;            // the analyser's byte range (its minDecibels/maxDecibels)
  const BASS_HZ = [40, 130], HIGH_RANGE_HZ = [4000, 12000], VOICE_HZ = [250, 3700];
  const RISE_FRAMES = 2;                       // a jump is measured over this many frames (~33 ms at 60 a second)
  const KICK_DB = 8, KICK_FULL_DB = 18;        // a bass jump from KICK_DB counts, full strength at KICK_FULL_DB
  const SNAP_DB = 10, SNAP_FULL_DB = 22;
  const HIT_GAP_S = 0.2;                       // two kicks closer than this are one
  const VOICE_RANGE_DB = 22;
  const SILENT_DB = -70;                       // quieter than this is silence: the floor doesn't follow it                   // voice goes from 0 at the song's quiet floor to 1 this many dB above
  const LEVEL_RANGE_DB = 24;                   // level goes from 0 to 1 over this many dB under the loudest lately
  const FLOOR_RISE_DB_S = 1, FLOOR_FALL_DB_S = 6, PEAK_FALL_DB_S = 1.5;   // how fast the quiet floor and the loudest-lately follow
  // (the floor falls at FLOOR_FALL_DB_S, not at once, so the gaps between sung words don't reset it)
  const BEAT_WINDOW_S = 8, BEAT_BPM = [60, 190], BEAT_EVERY = 15;   // regularity: window, tempos, frames between checks
  const BEAT_WEAK = 0.15, BEAT_STRONG = 0.45;  // autocorrelation: below WEAK no beat, from STRONG a full one
  const IRREGULAR = 0.25;                      // a jump without a steady beat moves things this much of a full kick

  export function makeListener(sampleRate, binCount) {
    const L = {
      spec: new Float32Array(LISTEN_BANDS), kick: 0, snap: 0, voice: 0, level: 0, beat: 0, hit: 0,
      bassDb: MIN_DB, highDb: MIN_DB, voiceDb: MIN_DB, allDb: MIN_DB, beats: [],
    };
    const bin = hz => Math.max(0, Math.min(binCount - 1, Math.round(hz / (sampleRate / 2) * binCount)));
    const ranges = [];
    for (let b = 0; b < LISTEN_BANDS; b++) {
      const f0 = LOW_HZ * Math.pow(HIGH_HZ / LOW_HZ, b / LISTEN_BANDS), f1 = LOW_HZ * Math.pow(HIGH_HZ / LOW_HZ, (b + 1) / LISTEN_BANDS);
      const i0 = bin(f0); ranges.push([i0, Math.max(i0 + 1, bin(f1))]);
    }
    const dbOf = byte => MIN_DB + byte / 255 * (MAX_DB - MIN_DB);
    // the power in a frequency range, in dB (bins are dB bytes; summed as power)
    const power = (bins, [lo, hi]) => { let p = 0; for (let i = bin(lo); i <= bin(hi); i++) p += Math.pow(10, dbOf(bins[i]) / 10); return 10 * Math.log10(p + 1e-12); };
    const past = { bass: [], high: [] };        // the last RISE_FRAMES values
    const rises = [];                           // bass jumps (dB) over BEAT_WINDOW_S, for the regularity
    let floor = null, peak = null, frame = 0, lastHit = -1e9;
    const rise = (key, v) => { const h = past[key]; h.push(v); if (h.length > RISE_FRAMES + 1) h.shift(); return Math.max(0, v - h[0]); };
    const strength = (x, from, full) => Math.max(0, Math.min(1, (x - from) / (full - from)));
    function regularity(fps) {
      const n = rises.length, lo = Math.round(fps * 60 / BEAT_BPM[1]), hi = Math.round(fps * 60 / BEAT_BPM[0]);
      if (n < hi * 2) return 0;
      let m = 0; for (const v of rises) m += v; m /= n;
      let a0 = 0; for (const v of rises) a0 += (v - m) * (v - m);
      if (a0 <= 0) return 0;
      let best = 0;
      for (let lag = lo; lag <= hi; lag++) { let a = 0; for (let i = lag; i < n; i++) a += (rises[i] - m) * (rises[i - lag] - m); best = Math.max(best, a / a0); }
      return best;
    }
    // bins: the analyser's bytes (0-255 per bin over MIN_DB..MAX_DB); dt seconds since the last frame; now in ms
    L.step = (bins, dt, now) => {
      L.kick *= Math.exp(-dt * 7); L.snap *= Math.exp(-dt * 9);
      for (let b = 0; b < LISTEN_BANDS; b++) {
        const [i0, i1] = ranges[b]; let m = 0; for (let i = i0; i < i1; i++) m = Math.max(m, bins[i]);
        L.spec[b] = L.spec[b] + (m / 255 - L.spec[b]) * Math.min(1, dt * 20);
      }
      const bass = power(bins, BASS_HZ), high = power(bins, HIGH_RANGE_HZ), voice = power(bins, VOICE_HZ), all = power(bins, [LOW_HZ, HIGH_HZ]);
      L.bassDb = bass; L.highDb = high; L.voiceDb = voice; L.allDb = all;
      // the song's quiet floor (follows drops at once, rises slowly) and its loudest lately (the other way round)
      const silent = all < SILENT_DB;
      if (!silent) floor = floor === null ? voice : voice < floor ? Math.max(voice, floor - FLOOR_FALL_DB_S * dt) : Math.min(voice, floor + FLOOR_RISE_DB_S * dt);
      peak = peak === null ? all : Math.max(all, peak - PEAK_FALL_DB_S * dt);
      const fps = 1 / Math.max(dt, 0.005);
      const br = rise("bass", bass), hr = rise("high", high);
      rises.push(br); while (rises.length > BEAT_WINDOW_S * fps) rises.shift();
      if (++frame % BEAT_EVERY === 0) L.beat = strength(regularity(fps), BEAT_WEAK, BEAT_STRONG);
      const scale = IRREGULAR + (1 - IRREGULAR) * L.beat;
      const k = strength(br, KICK_DB, KICK_FULL_DB) * scale, s = strength(hr, SNAP_DB, SNAP_FULL_DB) * scale;
      L.kick = Math.max(L.kick, k); L.snap = Math.max(L.snap, s);
      const v = silent || floor === null ? 0 : Math.max(0, Math.min(1, (voice - floor) / VOICE_RANGE_DB));
      L.voice += (v - L.voice) * Math.min(1, dt * (v > L.voice ? 14 : 4));   // up quickly, down gently
      L.level += (Math.max(0, 1 - (peak - all) / LEVEL_RANGE_DB) - L.level) * Math.min(1, dt * 8);
      L.hit = 0;
      if (k > 0.15 && now - lastHit > HIT_GAP_S * 1000) { lastHit = now; L.hit = k; L.beats.push(now); if (L.beats.length > 64) L.beats.shift(); }
      return L;
    };
    return L;
  }
