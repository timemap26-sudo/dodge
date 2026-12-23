import { audio, unlock, sfx } from './audio.js';
import { Game, DIFFS, COLORS, TYPES } from './game.js';
import { net, host, join, send, close as closeNet } from './net.js';
import * as pose from './pose.js';

const $ = id => document.getElementById(id), DEMO = new URLSearchParams(location.search).has('demo');
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('dodge.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('dodge.' + k, JSON.stringify(v)); } catch {} } };
let opt = { who: 'solo', rule: 'coop', mode: 'solo', diff: 'easy', speed: 1, weapons: [...TYPES], ...store.get('opt', {}) };
const SPEEDS = [.65, 1, 1.35, 1.7], RULES = ['coop', 'duel', 'turns', 'brawl'];
function clean(o) { // 存檔與連線傳來的設定都先檢查
  const w = TYPES.filter(t => Array.isArray(o.weapons) && o.weapons.includes(t));
  const r = { who: ['solo', 'duo', 'net'].includes(o.who) ? o.who : 'solo', rule: RULES.includes(o.rule) ? o.rule : 'coop',
    diff: Object.hasOwn(DIFFS, o.diff) ? o.diff : 'easy', speed: SPEEDS.includes(+o.speed) ? +o.speed : 1, weapons: w.length ? w : [...TYPES] };
  if (r.who === 'net' && r.rule === 'coop') r.rule = 'brawl';
  r.mode = r.who === 'solo' ? 'solo' : r.rule; return r;
}
opt = clean(opt); let play = opt; // play = 這一局實際使用的設定（連線時以房主為準）
audio.on = store.get('sound', true);

const video = $('cam'), game = new Game($('game'));
let state = 'menu', bodies = [], hold = 0, count = 0, raise = 0, last = performance.now(), run = 0, wake, waiting = false;
const N = () => play.who === 'duo' ? 2 : 1, NET = () => play.who === 'net';
let meReady = false, peerReady = false, sentAt = 0;

// ---------- 選單 ----------
const bestKey = () => `best.${opt.mode}.${opt.diff}.${opt.speed}.${[...opt.weapons].sort().join('')}`;
function renderMenu() {
  for (const seg of document.querySelectorAll('.seg')) for (const b of seg.children) {
    const v = opt[seg.dataset.key], on = Array.isArray(v) ? v.includes(b.dataset.v) : String(v) === b.dataset.v;
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
  }
  $('ruleRow').hidden = opt.who === 'solo'; $('ruleRow').querySelector('[data-v=coop]').hidden = opt.who === 'net'; $('ruleRow').classList.toggle('no-coop', opt.who === 'net');
  $('hint').textContent = { solo: '', coop: '共用血量，一起撐下去。', duel: '60 秒比誰躲得多，被打中扣分。', turns: '揮手就丟，40 秒後換邊，看誰分數高。', brawl: '揮手就丟，邊丟邊躲，60 秒看誰分數高。' }[opt.mode]
    + (opt.mode === 'turns' || opt.mode === 'brawl' ? '空手揮，別拿真的東西。' : DIFFS[opt.diff].hint);
  $('sound').textContent = audio.on ? '音效：開' : '音效：關';
  const b = store.get(bestKey(), 0); $('best').textContent = b ? `這組設定的最高分 ${b}` : '';
}
$('opts').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const k = b.parentElement.dataset.key, v = b.dataset.v;
  if (k === 'weapons') { const w = opt.weapons.includes(v) ? opt.weapons.filter(x => x !== v) : [...opt.weapons, v]; if (w.length) opt.weapons = w; }
  else opt[k] = k === 'speed' ? +v : v;
  opt = clean(opt); store.set('opt', opt); renderMenu();
});
$('sound').onclick = () => { audio.on = !audio.on; store.set('sound', audio.on); unlock(); renderMenu(); };

// ---------- 畫面切換 ----------
function show(s) {
  state = s;
  for (const [id, st] of [['menu', 'menu'], ['over', 'over'], ['pause', 'pause'], ['err', 'err'], ['lobby', 'lobby']]) $(id).hidden = s !== st;
  $('hud').hidden = !['play', 'pause', 'count'].includes(s);
  $('pauseBtn').hidden = !['play', 'calib', 'count'].includes(s);
  $('rain').classList.toggle('off', !['menu', 'load', 'err', 'lobby'].includes(s));
  if (s !== 'load') msg();
  waiting = false;
}
function msg(big = '', small = '', bar = -1) {
  $('msg').classList.toggle('on', !!(big || small));
  if ($('msgBig').textContent !== big) $('msgBig').textContent = big;
  if ($('msgSmall').textContent !== small) $('msgSmall').textContent = small;
  $('msgBar').style.visibility = bar < 0 ? 'hidden' : 'visible'; $('msgBar').firstChild.style.width = bar * 100 + '%';
}
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch {} }

const ERR = {
  NotAllowedError: '沒有鏡頭權限。請到「設定 → Safari → 相機」選擇「允許」，或點網址列左側的選單開啟相機，再重新整理。',
  NotFoundError: '這台裝置找不到鏡頭。', NotReadableError: '鏡頭正被其他 App 使用，請關掉它再試一次。',
  Insecure: '這個瀏覽器無法使用鏡頭，請用 Safari 開啟 https 網址。',
};
async function begin() {
  unlock(); keepAwake();
  const id = ++run; show('load'); msg('準備中', '載入動作偵測', 0);
  try {
    if (!DEMO) {
      const cam = pose.openCamera(video), mod = pose.loadModel();
      const tick = setInterval(() => run === id && state === 'load' && msg('準備中', pose.progress.v < 1 ? '載入動作偵測' : '啟動鏡頭', pose.progress.v), 100);
      try { await Promise.all([cam, mod]); } finally { clearInterval(tick); }
      if (run !== id) return;
      await pose.setPoses(N());
      video.classList.add('on');
    }
    if (run !== id) return;
    calibrate();
  } catch (e) {
    if (run !== id) return;
    console.error(e); $('errText').textContent = ERR[e.name] || '載入失敗，請檢查網路後再試一次。'; show('err');
  }
}
function calibrate() { bodies = Array.from({ length: N() }, () => new pose.Body()); hold = 0; meReady = false; game.clear(); game.players = null; game.remote = null; show('calib'); }
function toMenu() { run++; closeNet(); meReady = peerReady = false; show('menu'); video.classList.remove('on'); pose.closeCamera(video); game.clear(); game.begin(); renderMenu(); wake?.release?.().catch(() => {}); }
function pause() { if (['play', 'count', 'calib'].includes(state)) { paused = state; show('pause'); } }
let paused = 'play';
function resume() { unlock(); if (NET() && paused !== 'calib') return show(paused); if (paused === 'calib') return calibrate(); startCount(); }
function startCount() { count = 3; show('count'); sfx.tick(); }

$('start').onclick = () => { unlock(); if (opt.who === 'net') lobby(); else { play = opt; begin(); } }; $('again').onclick = () => { unlock(); calibrate(); };
$('toMenu').onclick = $('quit').onclick = $('errBack').onclick = toMenu;
$('pauseBtn').onclick = pause; $('resume').onclick = resume;
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); else if (state !== 'menu') { keepAwake(); if (video.srcObject) video.play().catch(() => {}); } });
addEventListener('resize', () => { game.resize(); sizeRain(); });

// ---------- 連線 ----------
const NETERR = { 'peer-unavailable': '找不到這個房號，請確認對方的房間還開著。', timeout: '連不上，兩台用同一個 Wi-Fi 比較容易成功。' };
let lobbyRun = 0;
function lobby(text = '') { lobbyRun++; closeNet(); meReady = peerReady = false; $('lobbyPick').hidden = false; $('lobbyWait').hidden = true; $('lobbyMsg').textContent = text; show('lobby'); }
const netFail = (id, e) => { if (id !== lobbyRun || state !== 'lobby') return; console.error(e); lobby(NETERR[e.type] || '連線服務暫時無法使用，請檢查網路後再試。'); };
$('hostBtn').onclick = async () => {
  unlock(); const id = ++lobbyRun; $('lobbyPick').hidden = true; $('lobbyMsg').textContent = '正在開房間';
  try {
    const code = await host(); if (!code || id !== lobbyRun) return;
    $('roomCode').textContent = code; $('lobbyWait').hidden = false; $('lobbyMsg').textContent = '等對方輸入這個房號';
  } catch (e) { netFail(id, e); }
};
$('joinForm').onsubmit = async e => {
  e.preventDefault(); unlock(); const code = $('code').value.trim();
  if (!/^\d{5}$/.test(code)) { $('lobbyMsg').textContent = '房號是 5 位數字'; return; }
  $('code').blur(); const id = ++lobbyRun; $('lobbyPick').hidden = true; $('lobbyMsg').textContent = '連線中';
  try { await join(code); } catch (err) { netFail(id, err); }
};
$('shareBtn').onclick = async () => {
  const url = `${location.origin}${location.pathname}?room=${$('roomCode').textContent}`;
  try { if (navigator.share) await navigator.share({ title: '子彈時間', url }); else { await navigator.clipboard.writeText(url); $('lobbyMsg').textContent = '連結已複製，等對方加入'; } } catch {}
};
$('lobbyBack').onclick = () => { lobbyRun++; toMenu(); };
const num = (v, lo, hi) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;
net.on = m => {
  const R = game.remote;
  if (m.t === 'peer') { if (net.host) { play = opt; send({ t: 'cfg', opt }); begin(); } }
  else if (m.t === 'cfg' && !net.host && state === 'lobby') { play = clean({ ...m.opt, who: 'net' }); begin(); }
  else if (m.t === 'ready') { peerReady = true; tryStart(); }
  else if (m.t === 'throw' && TYPES.includes(m.type) && ['play', 'pause'].includes(state)) game.incoming(m.type);
  else if (m.t === 'hit' && R && game.players) { game.scored(num(m.dmg, 1, 2)); if (state === 'over') results(); }
  else if (m.t === 's' && R) {
    R.score = Math.round(num(m.score, 0, 1e6)); R.near = Math.round(num(m.near, 0, 1e5)); R.hits = Math.round(num(m.hits, 0, 1e5)); R.asp = num(m.asp, .3, 4) || 1;
    if (Array.isArray(m.caps)) R.caps = m.caps.slice(0, 20).filter(Array.isArray).map(c => [0, 1, 2, 3, 4].map(i => num(c[i], -2, 5)));
    if (state === 'over') results();
  } else if (m.t === 'bye' && state !== 'menu') { run++; closeNet(); meReady = peerReady = false; $('errText').textContent = '對手離線了。'; show('err'); }
};
function tryStart() { // 兩邊都站好才一起倒數
  if (!meReady || !peerReady || state !== 'calib') return;
  meReady = peerReady = false; game.start(play, bodies, { seat: net.host ? 0 : 1, send }); updateHud(true); startCount();
}
function sendState(now) {
  if (!NET() || !game.players || now - sentAt < 66) return; sentAt = now;
  const p = game.players[0], r = v => Math.round(v * 1000) / 1000, H = game.H;
  send({ t: 's', score: p.score, near: p.near, hits: p.hits, asp: r(game.W / H), caps: p.b.caps?.map(c => [c.a.x, c.a.y, c.b.x, c.b.y, c.r].map(v => r(v / H))) });
}

// ---------- 姿勢 → 玩家 ----------
function readPose(now) {
  const raw = DEMO ? pose.demoPoses(window.__demoCount ?? N(), now) : pose.detect(video, now);
  if (!raw) return null;
  const vw = DEMO ? innerWidth : video.videoWidth, vh = DEMO ? innerHeight : video.videoHeight;
  const list = pose.dedupe(raw.map(l => pose.toScreen(l, vw, vh, game.W, game.H))
    .filter(l => l[11].v > .5 && l[12].v > .5 && pose.torsoLen(l) > game.H * .06));
  const limbs = DIFFS[play.diff].limbs, up = (b, l) => b.update(l, now, limbs);
  if (bodies.length === 1) { if (list[0]) up(bodies[0], list[0]); return list; }
  if (state === 'calib' || !bodies[0].l || !bodies[1].l) { // 左邊是 P1，右邊是 P2
    list.sort((a, b) => pose.center(a).x - pose.center(b).x);
    if (list.length === 2) list.forEach((l, i) => up(bodies[i], l));
    else if (list[0]) up(bodies[pose.center(list[0]).x < game.W / 2 ? 0 : 1], list[0]);
    return list;
  }
  const d = (b, l) => Math.hypot(b.c.x - pose.center(l).x, b.c.y - pose.center(l).y), [A, B] = bodies, [a, b] = list;
  if (a && b) { if (d(A, a) + d(B, b) <= d(A, b) + d(B, a)) { up(A, a); up(B, b); } else { up(A, b); up(B, a); } }
  else if (a) up(d(A, a) < d(B, a) ? A : B, a);
  return list;
}

function calibStep(dt, now) {
  if (meReady) { msg('準備好了', '等對手就定位'); return tryStart(); }
  const fresh = bodies.map(b => now - b.seen < 350), n = fresh.filter(Boolean).length;
  let tip = '';
  if (n < N()) tip = n === 0 ? (N() === 2 ? '兩個人一起站到鏡頭前' : '站到鏡頭前，讓我看到你') : `P1 站左邊，P2 站右邊，還差 P${fresh[0] ? 2 : 1}`;
  else if (bodies.some(b => b.l[23].v < .5 || b.l[24].v < .5 || b.hp.y > game.H * .92 || b.U > game.H * .42)) tip = '退後一點，讓腰部以下也入鏡';
  else if (bodies.some(b => b.head.y < b.U * .3)) tip = '頭快出鏡了，退後一點';
  hold = tip ? Math.max(0, hold - dt * 2) : hold + dt;
  msg(tip ? '就定位' : '很好，別動', tip || '準備開始', Math.min(1, hold / 1.5));
  if (hold >= 1.5) {
    if (NET()) { meReady = true; send({ t: 'ready' }); return tryStart(); }
    game.start(play, bodies); updateHud(true); startCount();
  }
}

// ---------- HUD ----------
let hudKey = '';
function updateHud(force) {
  const P = game.players, R = game.remote; if (!P) return;
  $('time').textContent = game.timed ? Math.ceil(Math.max(0, game.timed - game.clock)) : game.t.toFixed(1);
  $('lvl').textContent = play.mode === 'turns' ? (game.resting ? '換邊' : game.roleText()) : play.mode === 'brawl' ? '互丟' : `第 ${game.wave} 波`;
  const key = P.map(p => `${p.hp}/${p.max}/${p.score}`).join() + R?.score;
  if (key === hudKey && !force) return; hudKey = key;
  const two = P.length === 2 || R, me = P[0].seat, h = $('hud');
  h.classList.toggle('shared', !two || game.shared); h.classList.toggle('score', !!game.timed); h.classList.toggle('net', !!R);
  document.querySelector('.p1 b').textContent = !two ? '' : game.shared ? '隊伍' : R ? '你' : 'P1';
  document.querySelector('.p2 b').textContent = R ? '對手' : 'P2';
  document.querySelector('.p1').style.color = COLORS[me]; document.querySelector('.p2').style.color = COLORS[1 - me];
  P.forEach((p, i) => {
    $('hp' + i).innerHTML = Array.from({ length: p.max }, (_, k) => `<i${k < p.hp ? '' : ' class="x"'}></i>`).join('');
    $('sc' + i).textContent = game.shared ? P[0].score + P[1].score : p.score;
  });
  if (R) $('sc1').textContent = R.score;
}
function results() {
  const P = game.players, R = game.remote, versus = !!game.timed, A = P[0], B = R || P[1];
  if (versus) { // 分數高的贏
    const w = A.score === B.score ? -1 : A.score > B.score ? 0 : 1;
    $('ovTitle').textContent = w < 0 ? '平手' : R ? (w ? '你輸了' : '你贏了') : `P${w + 1} 獲勝`;
    $('ovTitle').style.color = w < 0 ? '' : COLORS[w ? 1 - A.seat : A.seat];
    $('ovScore').innerHTML = `<span style="color:${COLORS[A.seat]}">${A.score}</span> : <span style="color:${COLORS[1 - A.seat]}">${B.score}</span>`;
    const n = R ? ['你', '對手'] : ['P1', 'P2'];
    stats([A, B].flatMap((p, i) => [...(game.throwing ? [[n[i] + '丟中', p.hits + ' 次']] : []), [n[i] + '極限閃避', p.near + ' 次']]));
    return;
  }
  const total = P.reduce((a, p) => a + p.score, 0), old = store.get(bestKey(), 0); if (total > old) store.set(bestKey(), total);
  $('ovTitle').textContent = total > old && old ? '新紀錄' : '任務結束'; $('ovTitle').style.color = '';
  $('ovScore').innerHTML = `${total}<small>最高分 ${Math.max(total, old)}</small>`;
  const st = [['撐了', game.t.toFixed(1) + ' 秒'], ['到達', `第 ${game.wave} 波`]];
  if (P.length === 1) st.push(['閃過', A.dodged + ' 發'], ['極限閃避', A.near + ' 次']);
  else P.forEach((p, i) => st.push([`P${i + 1} 得分`, p.score]));
  stats(st);
}
const stats = a => { $('ovStats').innerHTML = a.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join(''); };
function finish() { results(); raise = 0; show('over'); }

// ---------- 主迴圈 ----------
let overT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(.05, (now - last) / 1000); last = now;
  if (['menu', 'load', 'err', 'lobby'].includes(state)) { drawRain(now); return; }
  if (NET() && ['play', 'pause', 'over'].includes(state)) sendState(now);
  if (state === 'pause' && !(NET() && paused === 'play')) return; // 連線時對手還在玩，不能真的暫停
  try { readPose(now); } catch (e) { console.error(e); }
  if (!['play', 'pause'].includes(state)) for (const b of bodies) b.swing = null;
  if (state === 'calib') { calibStep(dt, now); if (state === 'calib') game.draw(bodies.filter(b => now - b.seen < 350)); }
  else if (state === 'count') {
    const c = Math.ceil(count); count -= dt;
    if (count <= 0) { sfx.go(); overT = 0; show('play'); if (!game.t) game.begin1(); }
    else { if (Math.ceil(count) < c) sfx.tick(); msg(String(Math.ceil(count)), { turns: game.roleText(), brawl: '揮手丟，同時要躲' }[play.mode] || '看到彩色線就閃開'); }
    game.draw(bodies);
  } else if (state === 'play' || state === 'pause') {
    for (const p of game.players) if (p.b.swing && state === 'play') game.throwBy(p, p.b.swing);
    // 有人離開畫面就停住時間，回來再繼續
    // （連線時不停，留在原地的骨架仍會被打中）
    const lost = game.over || NET() ? -1 : bodies.findIndex(b => now - b.seen > 900);
    if (lost >= 0) { waiting = true; msg('回到畫面中', bodies.length > 1 ? `找不到 P${lost + 1}` : '找不到你'); }
    else {
      if (waiting) { waiting = false; msg(); }
      game.update(dt); updateHud();
      if (game.over && (overT += dt) > 1.4) { game.draw(bodies); return finish(); }
    }
    for (const b of bodies) b.swing = null;
    game.draw(bodies);
  } else if (state === 'over') {
    game.fx(dt); game.draw(bodies.filter(b => now - b.seen < 350));
    const up = bodies.some(b => now - b.seen < 350 && b.raised);
    raise = up ? raise + dt : Math.max(0, raise - dt * 2);
    $('raiseBar').style.width = Math.min(100, raise * 50) + '%';
    if (raise >= 2) { sfx.pill(); calibrate(); }
  }
}

// ---------- 選單背景：英文字落下，每一行直著拼出一個單字 ----------
const rc = $('rain'), rg = rc.getContext('2d'); let drops = [], rainT = 0;
const WORDS = ['DODGE', 'BULLET', 'ARROW', 'KNIFE', 'AXE', 'CANNON', 'ROCKET', 'MATRIX', 'JUMP', 'DUCK', 'THROW', 'SLOW MOTION', 'READY', 'GO', 'PLAYER ONE', 'PLAYER TWO'];
const RAIN = ['#ffe14a', '#2fe6ff', '#ff6fb5', '#7dff6a', '#c79bff', '#ff8a5c'], word = () => WORDS[Math.random() * WORDS.length | 0] + ' ';
function sizeRain() { rc.width = innerWidth; rc.height = innerHeight; drops = Array.from({ length: Math.ceil(innerWidth / 28) }, () => ({ y: Math.random() * -40 | 0, w: word() })); }
function drawRain(now) {
  if (now - rainT < 75) return; rainT = now;
  rg.fillStyle = 'rgba(21,11,58,.09)'; rg.fillRect(0, 0, rc.width, rc.height); rg.font = '700 22px ui-monospace,Menlo,monospace'; rg.textAlign = 'center';
  drops.forEach((d, i) => {
    rg.fillStyle = RAIN[i % 6];
    if (d.y >= 0) rg.fillText(d.w[d.y % d.w.length], i * 28 + 14, d.y * 25 + 22);
    if (++d.y * 25 > rc.height && Math.random() > .95) { d.y = Math.random() * -12 | 0; d.w = word(); }
  });
}

if (DEMO) window.__dodge = { game, net, get bodies() { return bodies; }, get state() { return state; } };
sizeRain(); renderMenu(); show('menu');
const room = new URLSearchParams(location.search).get('room');
if (/^\d{5}$/.test(room || '')) { history.replaceState(null, '', location.pathname); lobby('按「加入」就會連到對方的房間'); $('code').value = room; } requestAnimationFrame(frame);
if (!DEMO) pose.loadModel().catch(() => {}); // 先在背景下載，按開始時會重試
if ('serviceWorker' in navigator && !DEMO) navigator.serviceWorker.register('sw.js').catch(() => {});
