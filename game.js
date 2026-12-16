import * as R from './rules.js?v=6';

// ---------- setup ----------
const Q = new URLSearchParams(location.search);
const BOT = Q.get('bot');          // test players: good | scoop
const SIM = Q.has('sim') || !!BOT; // no microphone
const LAT = 0.1;                   // assumed mic latency (s); shortcut: fixed value, add a tap calibration if players report late judging
const W = 180, H = 320, TPX = 8, SPEED = TPX / R.TILE, PLAT = 26;
const P = { sky0: '#0b1030', sky1: '#121E85', sky2: '#2a3a9e', moon: '#f4e9c1', star: '#ffffff', sand0: '#e0b765', sand1: '#c4934a',
  sand2: '#8a6232', hi: '#fff3b0', crack: '#6b4a2a', sp0: '#9be7ff', sp1: '#4fb3d9', bad: '#e5484d', line: '#7cf2c4', ink: '#05081c', chasm: '#1a1440' };
const $ = id => document.getElementById(id);
const cv = $('c'), g = cv.getContext('2d');
const px = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };

const SAVE_KEY = 'sandbridge-v1';
let save; try { save = JSON.parse(localStorage.getItem(SAVE_KEY)) || {}; } catch { save = {}; }
save.stars ??= {};
const persist = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch {} };

// ---------- audio ----------
let ac, analyser, abuf;
const smooth = R.makeSmoother();
let simMidi = null;

async function initAudio() {
  ac ??= new (window.AudioContext || window.webkitAudioContext)();
  await ac.resume();
  if (SIM || analyser) return;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  analyser = ac.createAnalyser(); analyser.fftSize = 2048;
  ac.createMediaStreamSource(stream).connect(analyser);
  abuf = new Float32Array(analyser.fftSize);
}
function tone(midi, dur, when = 0, type = 'triangle', vol = 0.18) {
  if (!ac) return;
  const t = ac.currentTime + when, o = ac.createOscillator(), v = ac.createGain();
  o.type = type; o.frequency.value = R.midiToHz(midi);
  v.gain.setValueAtTime(0, t); v.gain.linearRampToValueAtTime(vol, t + 0.02); v.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(v).connect(ac.destination); o.start(t); o.stop(t + dur + 0.05);
}
const ting = () => { tone(84, 0.25, 0, 'square', 0.05); tone(91, 0.35, 0.08, 'square', 0.05); };
const thud = () => tone(40, 0.4, 0, 'sawtooth', 0.08);

// Test player: sings the target with the same delay as the assumed mic latency.
function botMidi() {
  const now = S.mode === 'calib' ? null : S.seg;
  if (S.mode === 'calib') return 57 + (Math.random() - 0.5) * 0.1;
  if (S.mode !== 'sing' || !now) return null;
  const t = S.t - LAT;
  const tile = now.tiles.find(x => t >= x.t0 && t < x.t1);
  if (!tile) return null;
  let midi = S.root + tile.off + (Math.random() - 0.5) * 0.12;
  if (BOT === 'scoop' && t - tile.noteStart < 0.4) midi -= 3 * (1 - (t - tile.noteStart) / 0.4);
  return midi;
}
function readMidi() {
  if (BOT) return botMidi();
  if (SIM) return simMidi;
  analyser.getFloatTimeDomainData(abuf);
  const hz = smooth(R.yin(abuf, ac.sampleRate));
  return hz ? R.hzToMidi(hz) : null;
}

// ---------- state ----------
const S = { mode: 'title', lvI: 0, segI: 0, t: 0, root: 57, mid: 0, semi: 8, cam: 0, seg: null, segs: [], spirit: { x: 0, y: 0, vy: 0 }, anim: 0, calib: [], calibT: 0 };
window.__game = S; // for automated checks

function show(id) { for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== id; }
function setMsg(t) { $('msg').textContent = t || ''; }

const offY = off => 186 - (off - S.mid) * S.semi;
const midiY = m => Math.max(30, Math.min(H - 6, offY(m - S.root)));

function startLevel(i) {
  const lv = R.LEVELS[i];
  S.lvI = i; S.lv = lv;
  S.root = R.rootFor(lv, save.base ?? 57, Math.floor(Math.random() * 3) - 1);
  const offs = lv.segs.flat().map(([o]) => o), lo = Math.min(...offs), hi = Math.max(...offs);
  S.mid = (lo + hi) / 2; S.semi = Math.min(9, 120 / Math.max(1, hi - lo));
  let x = 20;
  S.segs = lv.segs.map(notes => {
    const tiles = R.segmentTiles(notes), dur = R.segmentDuration(notes);
    const seg = { notes, tiles, dur, x0: x, edge: x + PLAT, end: x + PLAT + tiles.length * TPX, results: [], samples: [], trail: [], next: 0, passed: false };
    x = seg.end + PLAT + 18;
    return seg;
  });
  S.allResults = [];
  S.spirit.x = S.segs[0].edge - SW + 2; S.spirit.y = offY(S.segs[0].notes[0][0]) - SH;
  S.cam = S.spirit.x - 50;
  $('hud').hidden = false; $('hudName').textContent = `${lv.id} · ${lv.name}`;
  show(null);
  beginSeg(0);
}
function beginSeg(i) {
  S.segI = i; S.seg = S.segs[i];
  Object.assign(S.seg, { results: [], samples: [], trail: [], next: 0 });
  S.spirit.x = S.seg.edge - SW + 2; S.spirit.vy = 0;
  S.spirit.y = offY(S.seg.notes[0][0]) - SH;
  updateHud();
  // preview: play the target notes while the mic is not scoring
  S.mode = 'preview'; S.t = 0;
  const seq = S.seg.notes.map(([o]) => o);
  S.previewLen = seq.length * 0.6 + 0.3;
  seq.forEach((o, k) => tone(S.root + o, 0.5, k * 0.6));
  setMsg('듣기');
}
function updateHud() {
  $('hudSeg').innerHTML = S.segs.map((s, k) => `<i class="${k < S.segI ? 'done' : k === S.segI ? 'now' : ''}"></i>`).join('');
  const names = S.seg.notes.map(([o]) => R.noteName(S.root + o)).join(' → ');
  $('target').textContent = names; $('target').hidden = false;
}

const KIND = {
  scoop: ['끌어올림', '아래에서 끌어올려 늦게 도착했어요. 소리 내기 전에 음을 머릿속에 먼저 그려 보세요.'],
  over: ['넘침', '목표보다 높게 튀었어요. 예고음 높이를 떠올리고 살짝 덜 밀어 보세요.'],
  droop: ['끝 처짐', '음 끝이 낮아졌어요. 끝까지 숨을 받쳐 주세요.'],
  octave: ['옥타브 다름', '한 옥타브 다른 높이로 불렀어요. 예고음과 같은 높이로 맞춰 보세요.'],
  silent: ['소리 끊김', '소리가 들리지 않았어요. 마이크 가까이에서 끊지 말고 이어 주세요.'],
  off: ['음 벗어남', '목표 띠 밖에 오래 있었어요. 띠 안에 머무는 데 집중해 보세요.'],
};
const tipHtml = (diags, seg) => {
  if (!diags.length) return '<div class="good">모든 음을 정확히 지나갔어요!</div>';
  return diags.slice(0, 3).map(d => {
    const [k, tip] = KIND[d.kind];
    const nm = seg ? R.noteName(S.root + seg.notes[d.ni][0]) + ' · ' : '';
    return `<div><b>${nm}${k}</b><br>${tip}</div>`;
  }).join('');
};

function endSeg() {
  const seg = S.seg, out = R.segmentOutcome(seg.results);
  seg.diags = R.diagnose(seg.tiles, seg.results, S.lv);
  if (out.pass) {
    seg.passed = true; S.allResults.push(...seg.results);
    S.mode = 'cross'; S.anim = 0; ting(); setMsg('');
  } else {
    S.mode = 'sink'; S.anim = 0; thud(); setMsg('');
  }
}
function levelDone() {
  const st = R.stars(S.allResults), lv = S.lv;
  save.stars[lv.id] = Math.max(save.stars[lv.id] || 0, st); persist();
  const shine = S.allResults.filter(r => r.q === 'shine').length, ok = S.allResults.filter(r => !R.isBad(r)).length;
  $('resTitle').textContent = `${lv.id} · ${lv.name} 완성!`;
  $('resStars').innerHTML = '★'.repeat(st) + `<i>${'★'.repeat(3 - st)}</i>`;
  $('resPct').textContent = `반짝 블록 ${Math.round(100 * shine / S.allResults.length)}% · 통과 블록 ${Math.round(100 * ok / S.allResults.length)}%`;
  const diags = S.segs.flatMap(s => (s.diags || []).map(d => ({ ...d, s })));
  const byKind = {}; for (const d of diags) byKind[d.kind] = (byKind[d.kind] || 0) + 1;
  const kinds = Object.entries(byKind).sort((a, b) => b[1] - a[1]).map(([kind]) => ({ kind }));
  $('resTips').innerHTML = tipHtml(kinds, null);
  $('bNext').hidden = S.lvI >= R.LEVELS.length - 1;
  S.mode = 'result'; $('target').hidden = true;
  show('pResult');
}

// ---------- per-frame logic ----------
function update(dt) {
  const m = (S.mode === 'sing' || S.mode === 'calib' || S.mode === 'preview' || S.mode === 'ready') && (ac || SIM) ? readMidi() : null;
  S.lastMidi = m;
  S.t += dt;

  if (S.mode === 'calib') {
    if (m != null) { S.calib.push(m); S.calibT += dt; } else S.calibT = Math.max(0, S.calibT - dt * 0.5);
    $('calibBar').style.width = `${Math.min(100, S.calibT / 3 * 100)}%`;
    if (S.t > 10 && S.calibT < 0.5) $('calibNote').textContent = '소리가 잘 안 들려요. 마이크 권한과 볼륨을 확인해 주세요.';
    if (S.calibT >= 3) {
      save.base = Math.max(45, Math.min(72, Math.round(R.median(S.calib.slice(-90))))); persist();
      $('calibText').innerHTML = `내 편한 음: <b>${R.noteName(save.base)}</b>`;
      S.mode = 'idle'; setTimeout(openMap, 900);
    }
    return;
  }
  if (S.mode === 'preview' && S.t >= S.previewLen) { S.mode = 'ready'; S.t = 0; setMsg('숨 들이쉬고…'); }
  if (S.mode === 'ready' && S.t >= 0.9) { S.mode = 'sing'; S.t = 0; setMsg(''); }

  if (S.mode === 'sing') {
    const seg = S.seg, t = S.t - LAT;
    if (t >= 0 && t < seg.dur) {
      const tile = seg.tiles.find(x => t >= x.t0 && t < x.t1);
      const c = m == null ? null : (m - (S.root + tile.off)) * 100;
      seg.samples.push({ t, c });
      if (m != null) seg.trail.push({ x: seg.edge + t * SPEED, y: midiY(m), i: seg.tiles.indexOf(tile) });
    }
    while (seg.next < seg.tiles.length && S.t >= seg.tiles[seg.next].t1 + LAT) {
      const r = R.judgeTile(seg.samples, seg.tiles[seg.next], S.lv);
      r.born = performance.now(); seg.results.push(r); seg.next++;
    }
    S.spirit.x = seg.edge - SW + 2 + Math.max(0, S.t - LAT) * SPEED;
    if (seg.next >= seg.tiles.length) endSeg();
  }
  if (S.mode === 'cross') {
    S.anim += dt;
    const seg = S.seg, target = seg.end + 8;
    if (S.anim > 0.6) S.spirit.x = Math.min(target, S.spirit.x + 70 * dt);
    if (S.anim > 0.6 && S.spirit.x >= target) {
      if (S.segI + 1 < S.segs.length) { S.mode = 'walk'; }
      else { S.mode = 'idle'; setTimeout(levelDone, 500); }
    }
  }
  if (S.mode === 'walk') {
    const nx = S.segs[S.segI + 1].edge - SW + 2;
    S.spirit.x = Math.min(nx, S.spirit.x + 60 * dt);
    if (S.spirit.x >= nx) beginSeg(S.segI + 1);
  }
  if (S.mode === 'sink') {
    S.anim += dt; S.spirit.vy += 140 * dt; S.spirit.y += S.spirit.vy * dt;
    if (S.anim > 1.1) {
      S.mode = 'failpanel';
      $('failTips').innerHTML = tipHtml(S.seg.diags, S.seg);
      show('pFail');
    }
  }
  // spirit height follows the block under it
  if (S.mode !== 'sink' && S.seg) {
    const seg = S.seg, fx = S.spirit.x + SW / 2;
    let gy;
    if (fx < seg.edge) gy = offY(seg.notes[0][0]);
    else if (fx >= seg.end) gy = offY(seg.notes.at(-1)[0]);
    else {
      const i = Math.floor((fx - seg.edge) / TPX), r = seg.results[i];
      gy = r && r.q !== 'fall' ? offY(seg.tiles[i].off) : S.spirit.y + SH + (r ? 3 : 0);
    }
    if (S.mode === 'walk') {
      const ns = S.segs[S.segI + 1];
      gy = fx < seg.end + PLAT ? offY(seg.notes.at(-1)[0]) : offY(ns.notes[0][0]);
    }
    S.spirit.y += (gy - SH - S.spirit.y) * Math.min(1, dt * 12);
  }
  S.cam += (S.spirit.x - 56 - S.cam) * Math.min(1, dt * 4);
}

// ---------- drawing ----------
const sky = document.createElement('canvas'); sky.width = W; sky.height = H;
(() => {
  const k = sky.getContext('2d'); let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const f = (x, y, w, h, c) => { k.fillStyle = c; k.fillRect(x, y, w, h); };
  f(0, 0, W, 60, P.sky0); f(0, 60, W, 50, P.sky1); f(0, 110, W, 210, P.sky2);
  for (const yb of [58, 108]) for (let y = yb - 4; y < yb + 4; y++) for (let x = y % 2; x < W; x += 2) if ((x + y) % 4 < 2) f(x, y, 1, 1, yb === 58 ? P.sky1 : P.sky2);
  for (let i = 0; i < 60; i++) f(rnd() * W | 0, 24 + rnd() * 110 | 0, 1, 1, rnd() < 0.2 ? P.moon : P.star);
  for (let y = -13; y <= 13; y++) for (let x = -13; x <= 13; x++) { const d = x * x + y * y; if (d <= 169) f(140 + x, 52 + y, 1, 1, d > 130 ? '#d9cc9f' : P.moon); }
})();
// Player character: the factory mascot (star on the chimney, sawtooth roof, face), drawn at 2 px per cell.
const SPR = [
  '...y..............',
  '..yyy.............',
  'yyyyyyy...........',
  '.yyyyy............',
  '..yyy.............',
  '.yy.yy............',
  '.y...y............',
  '..bbb...b...b...b.',
  '..bbb..bb..bb..bb.',
  '..bbb.bbb.bbb.bbb.',
  '..bbbbbbbbbbbbbbb.',
  '..bbbbbbbbbbbbbbb.',
  '..bbbwkbbbbbwkbbb.',
  '..bbbwkbbbbbwkbbb.',
  '..bbbbbbbbbbbbbbb.',
  '..bbbbbbbwwwwbbbb.',
  '..bbbbbbbbbbbbbbb.',
  '.bbbbbbbbbbbbbbbbb'];
const SCOL = { y: '#f7bd2e', b: '#1f4aa8', k: P.ink, w: '#ffffff' };
const SW = SPR[0].length * 2, SH = SPR.length * 2, HEAD = 7; // rows above HEAD are the star

function draw(now) {
  g.drawImage(sky, 0, 0);
  const cam = Math.round(S.cam);
  for (const [base, amp, fq, col, ph, par] of [[150, 7, 0.035, '#3a3070', 1, 0.15], [168, 5, 0.05, '#5a4580', 3, 0.3]])
    for (let x = 0; x < W; x++) { const wx = x + cam * par, h = base + Math.sin(wx * fq + ph) * amp + Math.sin(wx * fq * 2.3) * amp * 0.4; px(x, h, 1, H - h, col); }

  if (S.mode === 'title' || S.mode === 'calib' || S.mode === 'map' || !S.segs.length) { drawSpiritAt((W - SW) / 2, S.mode === 'calib' && S.lastMidi != null ? 190 - (S.lastMidi - 57) * 4 : 190 + Math.sin(now / 400) * 2, now); return; }

  for (let k = 0; k < S.segs.length; k++) {
    const seg = S.segs[k], X = v => v - cam;
    if (X(seg.end + PLAT) < -10 || X(seg.x0) > W + 10) continue;
    const y0 = offY(seg.notes[0][0]), y1 = offY(seg.notes.at(-1)[0]);
    // islands and chasm
    px(X(seg.x0), y0, PLAT, H - y0, P.sand1); px(X(seg.x0), y0, PLAT, 2, P.sand0);
    px(X(seg.end), y1, PLAT, H - y1, P.sand1); px(X(seg.end), y1, PLAT, 2, P.sand0);
    px(X(seg.edge), Math.min(y0, y1) + 30, seg.end - seg.edge, H, P.chasm);
    for (let y = y0 + 3; y < H; y += 7) px(X(seg.x0) + ((y * 7) % PLAT), y, 1, 1, P.sand2);
    for (let y = y1 + 3; y < H; y += 7) px(X(seg.end) + ((y * 5) % PLAT), y, 1, 1, P.sand2);
    const active = k === S.segI;
    // target bands (visible from preview on)
    if (active && S.mode !== 'cross') {
      let tPrev = S.mode === 'preview' ? Math.floor(S.t / 0.6) : -1;
      seg.notes.forEach(([o], ni) => {
        const ts = seg.tiles.filter(t => t.ni === ni), xs = X(seg.edge + ts[0].t0 * SPEED), w = ts.length * TPX, y = offY(o);
        const hot = ni === tPrev || (S.mode === 'sing' && ts.some(t => S.t - LAT >= t.t0 && S.t - LAT < t.t1));
        px(xs, y - 1, w, 7, hot ? 'rgba(124,242,196,0.38)' : 'rgba(124,242,196,0.14)');
        px(xs, y - 1, w, 1, 'rgba(124,242,196,0.7)');
      });
    }
    // blocks
    seg.results.forEach((r, i) => {
      const t = seg.tiles[i], x = X(seg.edge + i * TPX), y = offY(t.off), age = (now - r.born) / 1000;
      if (r.q === 'shine' || r.q === 'solid') {
        const pop = age < 0.12 ? 2 : 0;
        px(x, y - pop, TPX, TPX, P.sand0); px(x, y - pop, TPX, 1, P.hi); px(x, y - pop, 1, TPX, P.hi);
        px(x + TPX - 1, y + 1 - pop, 1, TPX - 1, P.sand1); px(x + 1, y + TPX - 1 - pop, TPX - 1, 1, P.sand1);
        if (r.q === 'shine') { px(x + 3, y + 3, 2, 2, P.hi); if (seg.passed && S.mode === 'cross' && Math.abs(S.anim * 60 - i * 2) < 2) spark(x + 4, y - 3); }
        else px(x + 3, y + 3, 2, 2, '#e9c57a');
      } else if (r.q === 'crack') {
        px(x, y, TPX, TPX, P.sand1); px(x + 3, y, 1, 3, P.crack); px(x + 4, y + 3, 1, 3, P.crack); px(x + 1, y + 5, 3, 1, P.crack);
        if (age < 1.2) { px(x + 2, y + 9 + age * 30, 1, 1, P.sand1); px(x + 5, y + 12 + age * 40, 1, 1, P.sand2); }
      } else if (age < 1.2) {
        for (let j = 0; j < 4; j++) px(x + j * 2, y + age * (50 + j * 15), 1, 1, j % 2 ? P.sand1 : P.sand0);
      }
    });
    // voice trail
    for (const p of seg.trail) {
      const r = seg.results[p.i];
      px(X(p.x), p.y, 1, 2, r && R.isBad(r) ? P.bad : P.line);
    }
  }
  // live sand column in front of the spirit while singing
  if (S.mode === 'sing' && S.lastMidi != null) {
    const x = Math.round(S.spirit.x - cam + SW + 2), y = midiY(S.lastMidi);
    for (let yy = y; yy < H; yy += 2) px(x + ((yy >> 1) % 2), yy, 2, 2, yy - y < 4 ? P.hi : P.sand0);
  }
  drawSpiritAt(S.spirit.x - cam, S.spirit.y, now);
}
function spark(x, y) { px(x, y - 3, 1, 7, P.hi); px(x - 3, y, 7, 1, P.hi); px(x, y, 1, 1, '#ffffff'); }
function drawSpiritAt(x, y, now) {
  const bob = S.mode === 'sing' || S.mode === 'cross' || S.mode === 'walk' ? Math.abs(Math.sin(now / 120)) * -2 : Math.sin(now / 400) * 1.5;
  const seg = S.seg, i = seg ? Math.floor((S.spirit.x + SW / 2 - seg.edge) / TPX) : -1, r = seg && seg.results[i];
  const tilt = S.mode === 'sing' && r && R.isBad(r) ? Math.round(Math.sin(now / 60) * 1.5) : 0;
  const cell = (ch, j, k, dx, dy, col) => px(x + k * 2 + (j < HEAD ? tilt : 0) + dx, y + j * 2 + bob + dy, 2, 2, col);
  // pale 1 px outline so the dark-blue body reads against the night sky
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) SPR.forEach((row, j) => [...row].forEach((ch, k) => { if (SCOL[ch]) cell(ch, j, k, dx, dy, '#dfe7ff'); }));
  SPR.forEach((row, j) => [...row].forEach((ch, k) => { const col = SCOL[ch]; if (col) cell(ch, j, k, 0, 0, col); }));
}

// ---------- screens & input ----------
function openMap() {
  S.mode = 'map'; S.segs = []; S.seg = null; $('hud').hidden = true; $('target').hidden = true; setMsg('');
  $('levels').innerHTML = R.LEVELS.map((lv, i) => {
    const st = save.stars[lv.id] || 0, locked = i > 0 && !save.stars[R.LEVELS[i - 1].id] && !Q.has('all');
    const right = locked ? '<span class="lock">잠김</span>' : `<span class="stars">${'★'.repeat(st)}<i>${'★'.repeat(3 - st)}</i></span>`;
    return `<button data-i="${i}" ${locked ? 'disabled' : ''}><span>${lv.id}. ${lv.name}</span>${right}</button>`;
  }).join('') + '<p class="small">앞 레벨을 깨면 다음 레벨이 열려요.</p>';
  show('pMap');
}
function startCalib() {
  S.mode = 'calib'; S.t = 0; S.calib = []; S.calibT = 0;
  $('calibText').innerHTML = '가장 편한 높이로 <b>"아~"</b> 하고 3초 동안 길게 내 주세요.';
  $('calibNote').textContent = '조용한 곳에서 해 주세요.';
  show('pCalib');
}
$('bStart').onclick = async () => {
  try { await initAudio(); }
  catch (e) {
    $('bStart').textContent = '다시 시도';
    $('simNote').hidden = false;
    $('simNote').textContent = '마이크를 쓸 수 없어요. 브라우저 설정에서 마이크를 허용해 주세요. (https 주소에서만 동작해요)';
    return;
  }
  save.base == null ? startCalib() : openMap();
};
$('levels').onclick = e => { const b = e.target.closest('button'); if (b && !b.disabled) startLevel(+b.dataset.i); };
$('bRecal').onclick = startCalib;
$('bRetry').onclick = () => { show(null); beginSeg(S.segI); };
$('bFailMap').onclick = openMap; $('bResMap').onclick = openMap;
$('bAgain').onclick = () => startLevel(S.lvI);
$('bNext').onclick = () => startLevel(S.lvI + 1);
if (SIM && !BOT) $('simNote').hidden = false;

// sim input: pointer height maps to pitch around the comfortable note
const pointerMidi = e => { const r = cv.getBoundingClientRect(), y = (e.clientY - r.top) / r.height * H; return S.root + S.mid + (186 - y) / S.semi; };
cv.addEventListener('pointerdown', e => { if (SIM) simMidi = S.segs.length ? pointerMidi(e) : 57; });
cv.addEventListener('pointermove', e => { if (SIM && simMidi != null && S.segs.length) simMidi = pointerMidi(e); });
addEventListener('pointerup', () => { if (SIM) simMidi = null; });

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  update(dt); draw(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
// automated checks: advance n frames of 1/60 s without depending on the display frame rate
window.__tick = n => { for (let i = 0; i < n; i++) update(1 / 60); draw(performance.now()); return S.mode; };
show('pTitle');
