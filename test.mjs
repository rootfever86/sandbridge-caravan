// node game/test.mjs — rule checks, including the design's ordinary and boundary examples.
import assert from 'node:assert/strict';
import * as R from './rules.js';

const sr = 48000;
const sine = (hz, n = 2048, amp = 0.3) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin(2 * Math.PI * hz * i / sr));

// detector accuracy within 5 cents across a vocal range
for (const hz of [110, 196, 261.63, 392, 659.25]) {
  const got = R.yin(sine(hz), sr);
  assert.ok(Math.abs(1200 * Math.log2(got / hz)) < 5, `yin ${hz} -> ${got}`);
}
assert.equal(R.yin(sine(220, 2048, 0.001), sr), -1, 'quiet input is unvoiced');

// smoother drops a single-frame octave jump
const sm = R.makeSmoother();
for (let i = 0; i < 5; i++) sm(220);
assert.equal(sm(440), 220);

const lv1 = R.LEVELS[0], lv5 = R.LEVELS[4];
const sing = (seg, f, fps = 30) => {   // f(t, tile) -> signed cents or null
  const tiles = R.segmentTiles(seg), dur = R.segmentDuration(seg), samples = [];
  for (let t = 0; t < dur; t += 1 / fps) { const tile = tiles.find(x => t >= x.t0 && t < x.t1); samples.push({ t, c: f(t, tile) }); }
  const results = tiles.map(tile => R.judgeTile(samples, tile, lv1));
  return { tiles, results };
};

// ordinary: G held 1.5 s at +10 c -> every block shines, segment passes
{
  const { results } = sing([[0, 1.5]], () => 10);
  assert.ok(results.every(r => r.q === 'shine'));
  assert.ok(R.segmentOutcome(results).pass);
}
// boundary (K2 scoop): starts at E (-300 c) and arrives 0.4 s late -> front block breaks, diagnosis = scoop, still passes
{
  const { tiles, results } = sing([[0, 1.5]], t => (t < 0.4 ? -300 * (1 - t / 0.4) : 5));
  assert.ok(R.isBad(results[0]), `first block ${results[0].q}`);
  assert.ok(results.slice(2).every(r => !R.isBad(r)));
  assert.deepEqual(R.diagnose(tiles, results, lv1).map(d => d.kind), ['scoop']);
  assert.ok(R.segmentOutcome(results).pass);
}
// K4 droop at the end of a long note
{
  const { tiles, results } = sing([[0, 2]], t => (t > 1.6 ? -90 : 0));
  assert.deepEqual(R.diagnose(tiles, results, lv1).map(d => d.kind), ['droop']);
}
// K5 octave below is a different height (game rule) and is named
{
  const { tiles, results } = sing([[0, 1.5]], () => -1200);
  assert.ok(results.every(r => r.q === 'fall'));
  assert.equal(R.diagnose(tiles, results, lv1)[0].kind, 'octave');
  assert.equal(R.segmentOutcome(results).pass, false);
}
// silence fails the segment
assert.equal(R.segmentOutcome(sing([[0, 2]], () => null).results).pass, false);
// level 5 tighter tolerance: 40 c is a pass on level 1 but a crack on level 5
assert.equal(R.judgeTile([{ t: 0.2, c: 40 }], R.segmentTiles([[0, 1]])[0], lv1).q, 'solid');
assert.equal(R.judgeTile([{ t: 0.2, c: 40 }], R.segmentTiles([[0, 1]])[0], lv5).q, 'crack');
// root keeps the octave level centred on the comfortable note
assert.equal(R.rootFor(lv5, 57), 51);
assert.equal(R.noteName(67), '솔4');

// every level: 8 levels, note lengths fit whole blocks, span fits one octave, accurate singing passes every segment
assert.equal(R.LEVELS.length, 8);
for (const lv of R.LEVELS) {
  const offs = lv.segs.flat().map(([o]) => o);
  assert.ok(Math.max(...offs) - Math.min(...offs) <= 12, `level ${lv.id} span`);
  for (const seg of lv.segs) {
    for (const [, d] of seg) assert.ok(Math.abs(d / R.TILE - Math.round(d / R.TILE)) < 1e-9, `level ${lv.id} note length ${d}`);
    const tiles = R.segmentTiles(seg), samples = [];
    for (let t = 0; t < R.segmentDuration(seg); t += 1 / 30) samples.push({ t, c: 8 });
    const results = tiles.map(tile => R.judgeTile(samples, tile, lv));
    assert.ok(R.segmentOutcome(results).pass && results.every(r => r.q === 'shine'), `level ${lv.id} accurate pass`);
  }
}

console.log('rules: all checks passed');
