// Pure game rules: levels, pitch detection, tile judgement. No DOM, so node tests can import it.

export const TILE = 0.25;   // seconds per bridge block
export const ONSET = 0.15;  // seconds ignored at each note start (consonant / attack)

// segs: list of segments; a segment is a list of [semitone offset, seconds].
export const LEVELS = [
  { id: 1, name: '한 음 유지', pass: 50, star: 20, segs: [[[0, 1.5]], [[0, 2]], [[0, 2.5]]] },
  { id: 2, name: '2도 계단', pass: 50, star: 20, segs: [[[0, 1], [2, 1]], [[2, 1], [0, 1]], [[0, 1], [2, 1], [4, 1.25]]] },
  { id: 3, name: '3도', pass: 50, star: 20, segs: [[[0, 1], [4, 1.25]], [[0, 1], [3, 1.25]], [[4, 1], [0, 1], [4, 1.25]]] },
  { id: 4, name: '5도', pass: 50, star: 20, segs: [[[0, 1], [7, 1.5]], [[7, 1], [0, 1.5]], [[0, 1], [4, 1], [7, 1.5]]] },
  { id: 5, name: '옥타브 절벽', pass: 30, star: 15, segs: [[[0, 1], [7, 1], [12, 1.5]], [[12, 1], [0, 1.5]], [[0, 1.25], [12, 2]]] },
  { id: 6, name: '짧은 선율', pass: 30, star: 15, segs: [
    [[0, 0.75], [2, 0.75], [4, 0.75], [5, 0.75], [7, 1.25]],
    [[7, 0.75], [5, 0.75], [4, 0.75], [2, 0.75], [0, 1.25]],
    [[0, 0.75], [4, 0.75], [7, 0.75], [4, 0.75], [0, 1.25]]] },
  { id: 7, name: '긴 음과 도약', pass: 30, star: 15, segs: [
    [[0, 2.5], [7, 2]],
    [[12, 2], [5, 2.5]],
    [[0, 1.5], [12, 2.5], [7, 1.5]]] },
  // original phrase written for this game (not from an existing song)
  { id: 8, name: '노래 한 구절', pass: 30, star: 15, segs: [
    [[0, 0.5], [0, 0.5], [4, 0.75], [7, 1], [9, 0.5], [7, 1.5]],
    [[5, 0.75], [4, 0.75], [2, 0.75], [0, 0.5], [2, 0.5], [4, 1.5]],
    [[7, 0.75], [9, 0.75], [12, 1.5], [11, 0.5], [9, 0.5], [7, 2]]] },
];

export const midiToHz = m => 440 * 2 ** ((m - 69) / 12);
export const hzToMidi = f => 69 + 12 * Math.log2(f / 440);

const NAMES = ['도', '도#', '레', '레#', '미', '파', '파#', '솔', '솔#', '라', '라#', '시'];
export const noteName = m => { const r = Math.round(m); return NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1); };

export function median(a) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// YIN pitch detector. Returns Hz, or -1 when unvoiced/quiet. Search range 70–1100 Hz.
export function yin(buf, sr, thresh = 0.15) {
  let rms = 0;
  for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
  if (Math.sqrt(rms / buf.length) < 0.01) return -1;
  const half = buf.length >> 1;
  const tMin = Math.floor(sr / 1100), tMax = Math.min(half - 1, Math.ceil(sr / 70));
  const d = new Float32Array(tMax + 1);
  for (let tau = 1; tau <= tMax; tau++) {
    let s = 0;
    for (let i = 0; i < half; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
    d[tau] = s;
  }
  // cumulative mean normalised difference
  let run = 0; d[0] = 1;
  for (let tau = 1; tau <= tMax; tau++) { run += d[tau]; d[tau] = run ? d[tau] * tau / run : 1; }
  let tau = -1;
  for (let t = Math.max(2, tMin); t <= tMax; t++) {
    if (d[t] < thresh) { while (t + 1 <= tMax && d[t + 1] < d[t]) t++; tau = t; break; }
  }
  if (tau < 0) return -1;
  const a = d[tau - 1], b = d[tau], c = tau + 1 <= tMax ? d[tau + 1] : b;
  const den = a - 2 * b + c;
  const shift = den ? (a - c) / (2 * den) : 0;
  return sr / (tau + shift);
}

// Smooths detector output: 5-frame median, ignores single-frame octave jumps, holds through 2 dropouts.
export function makeSmoother() {
  const hist = []; let last = null, misses = 0, octPending = false;
  return hz => {
    if (!(hz > 0)) {
      if (++misses >= 3) { hist.length = 0; last = null; }
      return last;
    }
    misses = 0;
    if (last && !octPending) {
      const r = hz / last;
      if (Math.abs(r - 2) < 0.12 || Math.abs(r - 0.5) < 0.04) { octPending = true; return last; }
    }
    octPending = false;
    hist.push(hz); if (hist.length > 5) hist.shift();
    last = median(hist);
    return last;
  };
}

// Bridge blocks of one segment, in seconds from the segment's start.
export function segmentTiles(seg) {
  const tiles = []; let t = 0;
  seg.forEach(([off, d], ni) => {
    const n = Math.round(d / TILE);
    for (let i = 0; i < n; i++) tiles.push({ ni, off, t0: t + i * TILE, t1: t + (i + 1) * TILE, noteStart: t, first: i === 0, last: i === n - 1 });
    t += n * TILE;
  });
  return tiles;
}
export const segmentDuration = seg => segmentTiles(seg).at(-1).t1;

// samples: [{t, c}] with t latency-corrected seconds and c signed cents from the tile target (null = unvoiced).
export function judgeTile(samples, tile, lv) {
  const from = Math.max(tile.t0, tile.noteStart + ONSET);
  const win = samples.filter(s => s.t >= from && s.t < tile.t1);
  const voiced = win.filter(s => s.c != null);
  if (!win.length || voiced.length < win.length * 0.5) return { q: 'fall', signed: null, silent: true };
  const signed = median(voiced.map(s => s.c)), e = Math.abs(signed);
  const q = e <= lv.star ? 'shine' : e <= lv.pass ? 'solid' : e <= lv.pass * 2 ? 'crack' : 'fall';
  return { q, signed, octave: Math.abs(e - 1200) < 100 };
}

export const isBad = r => r.q === 'crack' || r.q === 'fall';
export const segmentOutcome = results => {
  const falls = results.filter(r => r.q === 'fall').length;
  return { pass: falls < 3, falls };
};

// One diagnosis per note that went wrong: scoop | over | droop | octave | silent | off
export function diagnose(tiles, results, lv) {
  const notes = {};
  tiles.forEach((t, i) => (notes[t.ni] ??= []).push(results[i]));
  const out = [];
  for (const ni of Object.keys(notes)) {
    const rs = notes[ni], bad = rs.filter(isBad).length;
    if (!bad) continue;
    const first = rs[0], last = rs.at(-1), rest = rs.slice(1);
    const restOk = rest.length && rest.filter(r => !isBad(r)).length >= rest.length / 2;
    let kind = 'off';
    if (rs.some(r => r.octave)) kind = 'octave';
    else if (rs.every(r => r.silent)) kind = 'silent';
    else if (isBad(first) && restOk && first.signed != null && first.signed < -lv.pass) kind = 'scoop';
    else if (isBad(first) && restOk && first.signed != null && first.signed > lv.pass) kind = 'over';
    else if (isBad(last) && !isBad(first) && last.signed != null && last.signed < -lv.pass) kind = 'droop';
    out.push({ ni: +ni, kind });
  }
  return out;
}

export function stars(allResults) {
  const shine = allResults.filter(r => r.q === 'shine').length / (allResults.length || 1);
  return shine >= 0.8 ? 3 : shine >= 0.5 ? 2 : 1;
}

// Root midi for a level so its note span is centred on the player's comfortable note.
export function rootFor(lv, base, jitter = 0) {
  const offs = lv.segs.flat().map(([o]) => o);
  return Math.round(base - (Math.min(...offs) + Math.max(...offs)) / 2) + jitter;
}
