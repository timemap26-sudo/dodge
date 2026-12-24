import { sfx } from './audio.js';
const TAU = Math.PI * 2, rnd = (a, b) => a + Math.random() * (b - a), pick = a => a[Math.random() * a.length | 0];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const DIFFS = {
  easy:   { hp: 8, cd: 1.2, gap: 2.3, limbs: false, warn: 1.35, burst: 0,   turn: .8,  slowCd: 2.5, max: 3, hint: '只算頭和身體，手腳被擦到沒關係' },
  normal: { hp: 6, cd: 0.9, gap: 1.6, limbs: true,  warn: 1.1,  burst: .12, turn: 1.2, slowCd: 4,   max: 5, hint: '全身都會中彈，波數越高越密集' },
  hard:   { hp: 5, cd: 0.7, gap: 1.15, limbs: true, warn: .9,   burst: .3,  turn: 1.6, slowCd: 6,   max: 7, hint: '會連發，火箭追得更緊' },
  hacker: { hp: 3, cd: 0.5, gap: .85, limbs: true,  warn: .75,  burst: .5,  turn: 2.1, slowCd: 9,   max: 10, hint: '最密集，幾乎沒有喘息' },
};
export const COLORS = ['#2fe6ff', '#ff6fb5'];
// 每種武器一個顏色，看瞄準線就知道來的是什麼
const TINT = { bullet: '#ffe14a', arrow: '#2fe6ff', knife: '#ff6fb5', axe: '#7dff6a', shell: '#b57bff', rocket: '#ff5a3c' };
const PARTY = ['255,225,74', '47,230,255', '255,111,181', '125,255,106', '181,123,255', '255,138,60'];
export const TYPES = ['bullet', 'arrow', 'knife', 'axe', 'shell', 'rocket'];
const WAVE = 14, NAMES = { bullet: '子彈', arrow: '弓箭', knife: '菜刀', axe: '斧頭', shell: '砲彈', rocket: '火箭' };
const DMG = { bullet: 1, arrow: 1, knife: 1, axe: 2, shell: 2, rocket: 2 }, PTS = { bullet: 10, arrow: 10, knife: 15, axe: 20, shell: 20, rocket: 30 };
const SIZE = { bullet: .085, arrow: .06, knife: .17, axe: .2, shell: .3, rocket: .15 };
const FLY = { bullet: .6, arrow: .75, knife: .95, axe: 1.15, shell: 1.3, rocket: 1.4 }; // 互丟時的飛行秒數
const HALF = 40, BREAK = 4; // 一丟一躲：每人丟 40 秒，中間換邊 4 秒
export const TOTAL = { duel: 60, brawl: 60, turns: HALF * 2 + BREAK };

export class Game {
  constructor(canvas) { this.cv = canvas; this.g = canvas.getContext('2d'); this.resize(); this.clear(); }
  resize() {
    const d = Math.min(devicePixelRatio || 1, 1.5);
    this.W = innerWidth; this.H = innerHeight;
    this.cv.width = this.W * d; this.cv.height = this.H * d; this.d = d;
  }
  clear() { this.shots = []; this.parts = []; this.texts = []; this.pills = []; this.shake = 0; this.flash = 0; this.slow = 0; this.ts = 1; this.ghosts = []; }
  // party：多人一起躲，不分人，全隊共用分數和血量。{ total: 開始時的總人數, remotes: Map(裝置 → 那台的狀態), online }
  start(opt, bodies, net, party) {
    this.clear();
    this.opt = opt; this.D = DIFFS[opt.diff]; this.bodies = bodies;
    this.shared = opt.mode === 'coop';
    this.timed = TOTAL[opt.mode] || 0; this.throwing = opt.mode === 'turns' || opt.mode === 'brawl';
    this.all = TYPES.filter(w => opt.weapons.includes(w));
    this.party = party || null; this.dmg = 0; this.heal = 0;
    const hp = this.timed ? 1 : this.D.hp + (this.shared ? 2 * ((party?.total ?? 2) - 1) : 0);
    // net 時本機只有一位玩家，seat 0 是房主、1 是加入者
    this.players = bodies.map((b, i) => { const seat = net ? net.seat : party ? 0 : i; return { i, seat, color: COLORS[seat], b, hp, max: hp, inv: 0, score: 0, dodged: 0, near: 0, hits: 0, cd: .5, next: pick(this.all) }; });
    this.team = party ? { hp, max: hp, score: 0, near: 0, dodged: 0 } : null;
    this.net = net || null; this.remote = net ? { score: 0, near: 0, hits: 0, caps: null, asp: 1 } : null;
    this.t = 0; this.wave = 1; this.next = .6; this.slowCd = 2; this.turnOf = 0; this.pillAt = 16;
    this.over = false; this.clock = 0; this.phase = 0; this.resting = false;
  }
  begin1() { this.t0 = performance.now(); if (this.opt.mode === 'turns') this.text(this.W / 2, this.H * .3, this.roleText(), '#fff', 2); }
  roleText() {
    if (this.net) return this.players[0].seat === this.phase ? '你來丟' : '你來躲';
    return this.phase ? 'P2 丟，P1 躲' : 'P1 丟，P2 躲';
  }
  canThrow(p) { return !this.over && !this.resting && (this.opt.mode === 'brawl' || (this.opt.mode === 'turns' && p.seat === this.phase)); }
  isTarget(p) { return this.opt.mode !== 'turns' || p.seat !== this.phase; }
  hpOf(p) { return this.team || (this.shared ? this.players[0] : p); }
  get alive() { return this.players.filter(p => this.hpOf(p).hp > 0 && this.isTarget(p)); }
  // ---------- 多人 ----------
  end() { if (this.over) return; this.over = true; this.slow = 0; sfx.over(); }
  total(k) { let v = this.team[k]; for (const R of this.party.remotes.values()) v += R[k]; return v; }
  sync() { // 全隊血量 = 上限 - 各台受傷總和 + 各台補血總和
    if (!this.party || this.over) return;
    let v = this.team.max - this.dmg + this.heal; for (const R of this.party.remotes.values()) v += R.heal - R.dmg;
    this.team.hp = clamp(v, 0, this.team.max); if (v <= 0) this.end();
  }
  setBodies(bodies) { // 隨時有人進出、換位子都可以，畫面上有誰就算誰
    this.bodies = bodies;
    this.players = bodies.map((b, i) => Object.assign(this.players.find(p => p.b === b) || { seat: 0, color: COLORS[0], b, inv: .6, score: 0, dodged: 0, near: 0, hits: 0, cd: 0 }, { i }));
  }
  crowded(p, s) { // 這一側前面還有別人擋著
    return this.players.length > 2 && this.alive.some(q => q !== p && (q.b.c.x - p.b.c.x) * s > 0);
  }
  get speed() { return this.opt.speed * (1 + .035 * Math.min(this.wave - 1, 12)); }

  // ---------- 出招 ----------
  spawn() {
    const pl = this.alive; if (!pl.length) return;
    const p = pl[this.turnOf++ % pl.length];
    // 一開始兩種武器，之後每波加入一種
    const open = this.all.slice(0, this.wave + 1);
    const type = this.newWeapon ? open[open.length - 1] : pick(open);
    this.newWeapon = false;
    if (type === 'bullet') {
      this.bullet(p, 0);
      if (Math.random() < this.D.burst) { this.bullet(p, .28); if (this.opt.diff === 'hacker' && Math.random() < .5) this.bullet(p, .56); }
    } else this.make(type, p);
  }
  make(type, p, thrown) {
    const n = this.shots.length;
    if (type === 'arrow' || type === 'knife') this.blade(p, type); else this[type](p, 0);
    if (thrown) for (const s of this.shots.slice(n)) s.thrown = true;
  }
  // ---------- 揮手丟 ----------
  throwBy(p, hand) {
    if (!this.canThrow(p) || p.cd > 0) return;
    const type = p.next; p.next = pick(this.all); p.cd = this.D.cd / Math.sqrt(this.opt.speed);
    if (this.net) { // 連線：東西會出現在對方的畫面，由對方判定有沒有中
      this.ghosts.push({ type, x: hand.x, y: hand.y, t: 0, U: p.b.U }); sfx.launch(); this.net.send({ t: 'throw', type }); return;
    }
    const q = this.players[1 - p.i], b = q.b, S = this.speed, U = b.U, F = FLY[type] / S, warn = .3 / Math.sqrt(S);
    // 手舉得高就丟頭，低就丟身體
    const t = hand.y < p.b.sh.y ? b.head : b.c, dx = t.x - hand.x, dy = t.y - hand.y, L = Math.hypot(dx, dy) || 1, v = Math.max(L, this.W * .25) / F;
    const s = { type, p: q, owner: p, thrown: true, r: U * SIZE[type], U, wait: warn, warn, min: 1e9, x: hand.x, y: hand.y, tx: t.x, ty: t.y, vx: dx / L * v, vy: dy / L * v, rot: 0 };
    if (type === 'axe' || type === 'shell') this.arc(s, F, .9);
    if (type === 'rocket') Object.assign(s, { a: Math.atan2(dy, dx), v, homing: true, smoke: 0 });
    this.shots.push(s); sfx.warn();
  }
  incoming(type) { // 對手從另一台裝置丟過來
    if (this.over || this.resting || !this.net || !this.alive.length || this.shots.length > 12) return;
    this.make(type, this.players[0], true);
  }
  arc(s, F, g) { // 改成拋物線，剛好在 F 秒後通過目標
    s.arc = true; s.F = F; s.g = g * this.H / (F * F); s.x0 = s.x; s.y0 = s.y;
    s.vx = s.vx0 = (s.tx - s.x) / F; s.vy = s.vy0 = (s.ty - s.y) / F - s.g * F / 2;
    s.floor = Math.min(this.H * .97, s.p.b.hp.y + s.U * 1.9);
  }
  side(p) {
    if (this.players.length > 2) return p.b.c.x < this.W / 2 ? -1 : 1;
    // 雙人時從自己那側來，不會先穿過隊友
    return this.players.length === 2 ? (p.b.c.x < this.players[1 - p.i].b.c.x ? -1 : 1) : pick([-1, 1]);
  }
  bullet(p, delay) {
    const b = p.b, U = b.U, S = this.speed, warn = this.D.warn / Math.sqrt(S) + delay;
    const base = { type: 'bullet', p, r: U * .085, U, wait: warn, warn, min: 1e9 };
    if (Math.random() < (this.players.length > 2 ? .55 : .4)) { // 正面狙擊：從鏡頭這一側飛向身體
      const a = pick([b.head, b.sh, b.c, b.hp]);
      const x = a.x + rnd(-.12, .12) * U, y = a.y + rnd(-.1, .1) * U;
      this.shots.push({ ...base, front: true, x, y, tx: x, ty: y, sx: x + rnd(-.5, .5) * this.W, sy: this.H * 1.25, T: .55 / S, k: 0 });
    } else {
      const s = this.side(p), a = Math.random();
      // 水平彈只瞄頭（可以蹲下），斜的瞄身體（可以側身）
      const mid = this.crowded(p, s), flat = !mid && a < .45, t = flat ? b.head : pick([b.sh, b.c]);
      const ang = flat ? rnd(-.05, .12) : mid ? rnd(1, 1.4) : rnd(.5, 1.15); // 站中間的人從上方來，不會先穿過旁邊的人
      const dx = -s * Math.cos(ang), dy = Math.sin(ang);
      const back = Math.min((s < 0 ? t.x : this.W - t.x) / Math.abs(dx) + 40, dy > .05 ? t.y / dy + 40 : 1e9);
      const v = Math.max(back, this.W * .3) / (.62 / S);
      this.shots.push({ ...base, x: t.x - dx * back, y: t.y - dy * back, tx: t.x, ty: t.y, vx: dx * v, vy: dy * v });
    }
    sfx.warn();
  }
  blade(p, type) { // 弓箭、菜刀：從側面飛來
    const b = p.b, U = b.U, S = this.speed, s = this.side(p), warn = this.D.warn / Math.sqrt(S), n = type === 'arrow' && Math.random() < this.D.burst ? 3 : 1;
    const t = Math.random() < .5 ? b.head : pick([b.sh, b.c]), ang = this.crowded(p, s) ? rnd(1, 1.35) : t === b.head ? rnd(0, .3) : rnd(.45, 1);
    for (let i = 0; i < n; i++) { // 困難以上會有三連箭
      const dx = -s * Math.cos(ang), dy = Math.sin(ang);
      const back = Math.min((s < 0 ? t.x : this.W - t.x) / Math.abs(dx) + 60, dy > .05 ? t.y / dy + 60 : 1e9), v = Math.max(back, this.W * .3) / ((type === 'arrow' ? .8 : 1.05) / S);
      this.shots.push({ type, p, r: U * SIZE[type], U, wait: warn + i * .18, warn: warn + i * .18, min: 1e9, x: t.x - dx * back, y: t.y - dy * back, tx: t.x, ty: t.y, vx: dx * v, vy: dy * v, rot: 0 });
    }
    sfx.warn();
  }
  lob(p, type, F, g) { // 砲彈、斧頭：拋物線
    const b = p.b, U = b.U, S = this.speed, s = this.side(p), warn = this.D.warn * .8 / Math.sqrt(S);
    const shot = { type, p, r: U * SIZE[type], U, wait: warn, warn, min: 1e9, x: s < 0 ? -U * .4 : this.W + U * .4, y: this.H * rnd(.3, .5), tx: b.c.x, ty: b.sh.y, rot: 0 };
    this.arc(shot, F / S, g); this.shots.push(shot); sfx.warn();
  }
  shell(p) { this.lob(p, 'shell', 1.5, 1.5); }
  axe(p) { this.lob(p, 'axe', 1.3, 1.1); }
  rocket(p) {
    const b = p.b, U = b.U, S = this.speed, s = this.side(p), warn = this.D.warn / Math.sqrt(S);
    const top = this.crowded(p, s) || Math.random() < .35;
    const x = top ? clamp(b.c.x + s * this.W * .25, 0, this.W) : s < 0 ? -U * .5 : this.W + U * .5, y = top ? -U * .5 : this.H * rnd(.12, .4);
    const a = Math.atan2(b.c.y - y, b.c.x - x), v = Math.max(this.W * .3, Math.hypot(b.c.x - x, b.c.y - y)) / (1.55 / S);
    this.shots.push({ type: 'rocket', p, r: U * .15, U, wait: warn, warn, min: 1e9, x, y, a, v, homing: true, smoke: 0 });
    sfx.lock();
  }

  // ---------- 更新 ----------
  update(rdt) {
    if (this.over) { this.fx(rdt * .5); return; }
    this.slow = Math.max(0, this.slow - rdt); this.slowCd -= rdt;
    this.ts += ((this.slow > 0 ? .28 : 1) - this.ts) * Math.min(1, rdt * 14);
    const dt = rdt * this.ts;
    this.t += dt; this.next -= dt;
    for (const p of this.players) { p.inv -= rdt; p.cd -= rdt; }
    for (const q of this.ghosts) q.t += rdt;
    this.ghosts = this.ghosts.filter(q => q.t < .7);
    if (this.party) {
      this.clock = this.party.online ? (performance.now() - this.t0) / 1000 : this.clock + rdt;
    }
    if (this.timed) { // 計時賽用真實時間，慢動作不會拉長比賽；連線時兩邊各自對錶
      this.clock = this.net ? (performance.now() - this.t0) / 1000 : this.clock + rdt;
      if (this.opt.mode === 'turns') {
        const rest = this.clock >= HALF && this.clock < HALF + BREAK, ph = this.clock >= HALF ? 1 : 0;
        if (ph !== this.phase) { this.phase = ph; this.shots = []; this.pills = []; this.pillAt = this.t + 16; this.text(this.W / 2, this.H * .3, '換邊：' + this.roleText(), '#fff', 3); sfx.level(); }
        this.resting = rest;
      }
      if (this.clock >= this.timed) { this.over = true; this.shots = []; this.slow = 0; sfx.go(); this.text(this.W / 2, this.H * .3, '時間到', '#fff', 1.7); return; }
    }
    const w = 1 + Math.floor((this.party ? this.clock : this.t) / WAVE);
    if (w > this.wave && !this.throwing) {
      this.wave = w; sfx.level();
      this.newWeapon = w + 1 <= this.all.length;
      this.text(this.W / 2, this.H * .3, this.newWeapon ? `${NAMES[this.all[w]]}來了` : `第 ${w} 波`, '#fff', 1.7);
    }
    if (this.next <= 0 && !this.throwing) {
      if (this.shots.length < this.D.max * (this.players.length === 2 ? 1.5 : 1 + .35 * (this.alive.length - 1))) this.spawn();
      this.next = this.D.gap * Math.max(.45, .95 ** (this.wave - 1)) * Math.max(1, this.alive.length) ** -.62 / Math.sqrt(this.opt.speed) * rnd(.8, 1.2);
    }
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    for (let i = 0; i < n && !this.over; i++) this.step(dt / n);
    this.shots = this.shots.filter(s => !s.dead);
    this.updatePills(dt);
    this.fx(dt);
  }
  step(dt) {
    for (const s of this.shots) {
      if (s.dead) continue;
      if (s.wait > 0) {
        s.wait -= dt;
        if (s.wait <= 0) sfx[{ bullet: 'shot', arrow: 'bow', knife: 'whoosh', axe: 'whoosh', shell: 'cannon', rocket: 'launch' }[s.type]]();
        continue;
      }
      if (s.front) {
        s.k += dt / s.T;
        if (s.k > .6) this.trySlow();
        if (s.k >= 1) {
          let m = 1e9;
          for (const p of this.alive) { const d = p.b.dist(s.tx, s.ty) - s.r; if (d < 0 && this.hit(p, s)) break; m = Math.min(m, d); }
          if (!s.dead) { s.min = m; s.dead = true; this.ring(s.tx, s.ty, s.U * .5, '#d8ffe4'); this.dodged(s); }
        }
        continue;
      }
      if (s.type === 'rocket') {
        const b = s.p.b, dx = b.c.x - s.x, dy = b.c.y - s.y;
        if (s.homing && this.hpOf(s.p).hp > 0) {
          let da = Math.atan2(dy, dx) - s.a; da = Math.atan2(Math.sin(da), Math.cos(da));
          const m = this.D.turn * this.speed * dt; s.a += clamp(da, -m, m);
          if (Math.hypot(dx, dy) < b.U * 2) s.homing = false; // 近距離脫鎖，最後一刻可以閃開
        }
        s.vx = Math.cos(s.a) * s.v; s.vy = Math.sin(s.a) * s.v;
        if ((s.smoke -= dt) < 0) { s.smoke = .022; this.parts.push({ x: s.x - s.vx * .03, y: s.y - s.vy * .03, vx: rnd(-20, 20), vy: rnd(-20, 20), r: s.r * rnd(.5, .9), gr: s.r * 1.6, t: 0, T: rnd(.5, .9), c: pick(PARTY), a: .4 }); }
      }
      if (s.arc) s.vy += s.g * dt;
      if (s.rot !== undefined) s.rot += Math.sign(s.vx || 1) * dt * 13 * Math.sqrt(this.speed);
      s.x += s.vx * dt; s.y += s.vy * dt;
      for (const p of this.alive) {
        if (p === s.owner) continue;
        const d = p.b.dist(s.x, s.y) - s.r;
        if (d < 0) { if (this.hit(p, s)) break; } // 無敵時間內直接穿過
        else if (p.inv <= 0) {
          s.min = Math.min(s.min, d);
          if (d < p.b.U * .7 && (p.b.c.x - s.x) * s.vx + (p.b.c.y - s.y) * s.vy > 0) this.trySlow();
        }
      }
      if (s.dead) continue;
      if (s.arc && s.y > s.floor) { if (s.type === 'shell') { this.boom(s.x, s.y, s.U * .8); this.shake = Math.max(this.shake, 8); } else this.sparks(s.x, s.y, 10); s.dead = true; this.dodged(s); continue; }
      const m = s.U + 60;
      if ((s.x < -m && s.vx < 0) || (s.x > this.W + m && s.vx > 0) || s.y > this.H + m || (s.y < -m && s.vy < 0)) { s.dead = true; this.dodged(s); }
    }
  }
  trySlow() {
    if (this.slowCd > 0) return;
    this.slow = .75; this.slowCd = this.D.slowCd; sfx.slow();
  }
  hit(p, s) {
    if (this.over) return false;
    if (p.inv > 0) { s.touched = true; return false; }
    const h = this.hpOf(p), dmg = DMG[s.type], x = s.front ? s.tx : s.x, y = s.front ? s.ty : s.y, blast = s.type === 'shell' || s.type === 'rocket';
    p.inv = 1.3; s.dead = true; let label = `-${dmg}`;
    if (this.party) { this.dmg += dmg; this.sync(); }
    else if (!this.timed) h.hp = Math.max(0, h.hp - dmg);
    else if (s.thrown) { // 丟中加分
      label = '中';
      if (s.owner) { s.owner.hits++; s.owner.score += 50 * dmg; this.text(s.owner.b.head.x, s.owner.b.head.y - s.U * .6, `命中 +${50 * dmg}`, s.owner.color, 1.1); }
      else this.net?.send({ t: 'hit', dmg });
    } else { p.score = Math.max(0, p.score - 30 * dmg); label = `-${30 * dmg}`; }
    this.flash = this.players.length > 2 ? .5 : 1; this.slow = 0; this.shake = blast ? 28 : 14;
    if (blast) { sfx.boom(); this.boom(x, y, s.U * 1.3); } else { sfx.hit(); this.sparks(x, y, 22); }
    this.text(x, y - s.U * .4, label, '#ff4338', 1);
    if (!this.party && h.hp <= 0) this.end();
    return true;
  }
  scored(dmg) { // 連線：對手回報被我丟中
    const p = this.players[0]; p.hits++; p.score += 50 * dmg; sfx.pill();
    this.text(p.b.head.x, p.b.head.y - p.b.U * .6, `命中 +${50 * dmg}`, p.color, 1.1);
  }
  dodged(s) {
    let p = s.p; if (s.touched || this.over || !this.players.includes(p) || this.hpOf(p).hp <= 0) return;
    if (this.team) p = Object.assign(this.team, { b: p.b, color: p.color });
    p.dodged++;
    const base = PTS[s.type];
    if (s.min < s.U * .3) {
      p.near++; p.score += base * 3; sfx.near();
      this.text(p.b.head.x, p.b.head.y - s.U * .6, `極限閃避 +${base * 3}`, p.color, 1.1);
    } else p.score += base;
  }
  // 紅藥丸補血、藍藥丸進入長時間慢動作，用手去碰
  updatePills(dt) {
    if (this.t > this.pillAt) {
      this.pillAt = this.t + rnd(15, 22);
      if (!this.alive.length) return;
      const p = pick(this.alive), s = pick([-1, 1]);
      this.pills.push({ red: this.timed ? Math.random() < .5 : this.hpOf(p).hp < this.hpOf(p).max && Math.random() < .7, t: 0, r: p.b.U * .2,
        x: clamp(p.b.sh.x + s * p.b.U * 1.25, 60, this.W - 60), y: Math.max(this.H * .2, p.b.sh.y - p.b.U * rnd(.1, .5)) });
    }
    for (const q of this.pills) {
      q.t += dt; if (q.t > 6) q.dead = true;
      for (const p of this.alive) if (!q.dead && p.b.hands.some(h => Math.hypot(h.x - q.x, h.y - q.y) < q.r + p.b.U * .22)) {
        q.dead = true; sfx.pill(); this.ring(q.x, q.y, q.r * 4, q.red ? '#ff4338' : '#4aa8ff');
        const h = this.hpOf(p);
        if (q.red && this.timed) { p.score += 50; this.text(q.x, q.y, '+50', '#ff7a70', 1.2); }
        else if (q.red) { if (this.party) { if (h.hp < h.max) this.heal++; this.sync(); } else h.hp = Math.min(h.max, h.hp + 1); this.text(q.x, q.y, '+1 血', '#ff7a70', 1.2); }
        else { this.slow = 4; this.slowCd = this.D.slowCd + 4; sfx.slow(); this.text(q.x, q.y, '子彈時間', '#7cc4ff', 1.4); }
      }
    }
    this.pills = this.pills.filter(q => !q.dead);
  }

  // ---------- 特效 ----------
  text(x, y, s, c, T) { this.texts.push({ x, y, s, c, t: 0, T }); }
  ring(x, y, r, c) { this.parts.push({ ring: true, x, y, r: 4, gr: r, vx: 0, vy: 0, t: 0, T: .45, c }); }
  sparks(x, y, n) { for (let i = 0; i < n; i++) { const a = rnd(0, TAU), v = rnd(80, 620); this.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: rnd(3, 8), gr: -3, t: 0, T: rnd(.25, .8), c: pick(PARTY), a: 1 }); } }
  boom(x, y, R) {
    this.ring(x, y, R * 1.5, '#fff2c8');
    for (let i = 0; i < 16; i++) { const a = rnd(0, TAU), v = rnd(.2, 1.4) * R; this.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: R * rnd(.12, .3), gr: R * .3, t: 0, T: rnd(.35, .8), c: pick(PARTY), a: .85 }); }
    this.sparks(x, y, 18);
  }
  fx(dt) {
    for (const p of this.parts) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r = Math.max(0, p.r + p.gr * dt * (p.ring ? 1 / p.T : 1)); }
    for (const p of this.texts) { p.t += dt; p.y -= 45 * dt; }
    this.parts = this.parts.filter(p => p.t < p.T).slice(-350); this.texts = this.texts.filter(p => p.t < p.T);
    this.shake *= Math.exp(-7 * dt); this.flash = Math.max(0, this.flash - dt * 3);
  }

  // ---------- 繪圖 ----------
  begin() { const g = this.g; g.setTransform(this.d, 0, 0, this.d, 0, 0); g.clearRect(0, 0, this.W, this.H); }
  drawBody(b, color, alpha = .5, blink) {
    if (!b.caps) return;
    const g = this.g; g.save(); g.lineCap = 'round';
    if (blink) color = Math.sin(performance.now() / 45) > 0 ? '#ff4338' : '#fff';
    for (const { a, b: e, r } of b.caps) { // 骨架光帶 = 實際碰撞範圍
      g.globalAlpha = alpha * .3; g.strokeStyle = color; g.lineWidth = r * 2;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(e.x + .01, e.y); g.stroke();
      g.globalAlpha = alpha; g.lineWidth = 2.5;
      const n = Math.atan2(e.y - a.y, e.x - a.x) + Math.PI / 2;
      g.beginPath(); g.arc(a.x, a.y, r, n, n + Math.PI); g.arc(e.x, e.y, r, n + Math.PI, n + TAU); g.closePath(); g.stroke();
    }
    g.restore();
  }
  draw(bodies, showBodies = true) {
    const g = this.g, { W, H } = this;
    this.begin(); g.save();
    if (this.shake > .5) g.translate(rnd(-1, 1) * this.shake, rnd(-1, 1) * this.shake);
    const sl = clamp((1 - this.ts) / .72, 0, 1);
    if (sl > .02) { g.fillStyle = `rgba(52,16,120,${sl * .5})`; g.fillRect(-40, -40, W + 80, H + 80); }
    if (showBodies) bodies.forEach((b, i) => {
      const p = this.players?.find(p => p.b === b);
      this.drawBody(b, p?.color || COLORS[i] || COLORS[0], .5 + sl * .4, p?.inv > 0);
    });
    for (const s of this.shots) if (s.wait > 0) this.drawWarn(s);
    for (const p of this.parts) {
      const k = 1 - p.t / p.T;
      if (p.ring) { g.globalAlpha = k; g.strokeStyle = p.c; g.lineWidth = 7 * k; } else g.fillStyle = `rgba(${p.c},${p.a * k})`;
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, TAU); p.ring ? g.stroke() : g.fill(); g.globalAlpha = 1;
    }
    for (const q of this.pills) this.drawPill(q);
    for (const s of this.shots) if (s.wait <= 0) this.drawShot(s);
    if (this.throwing && this.players) for (const p of this.players) if (this.canThrow(p) && p.cd <= 0 && p.b.hands.length) { // 手上拿著下一個要丟的東西
      const h = p.b.hands.reduce((a, b) => b.y < a.y ? b : a); g.save(); g.translate(h.x, h.y - p.b.U * .12); g.rotate(-.7); this.item(p.next, p.b.U * SIZE[p.next]); g.restore();
    }
    if (this.remote) this.drawRemote();
    if (this.party?.online && this.players) this.drawOthers();
    g.textAlign = 'center'; g.lineJoin = 'round';
    for (const t of this.texts) {
      g.globalAlpha = Math.min(1, (1 - t.t / t.T) * 2.5);
      const big = t.y < H * .32 && t.T > 1.5;
      g.font = `900 ${Math.round(Math.min(W, H) * (big ? .12 : .055) * (1 + .4 * Math.max(0, .15 - t.t) / .15))}px "PingFang TC","Noto Sans TC",sans-serif`;
      const hw = g.measureText(t.s).width / 2 + 12, x = clamp(t.x, hw, Math.max(hw, W - hw));
      g.strokeStyle = 'rgba(0,0,0,.75)'; g.lineWidth = 8; g.strokeText(t.s, x, t.y); g.fillStyle = t.c; g.fillText(t.s, x, t.y);
    }
    g.globalAlpha = 1; g.restore();
    if (this.flash > 0) { g.fillStyle = `rgba(255,30,20,${this.flash * .4})`; g.fillRect(0, 0, W, H); }
  }
  drawWarn(s) {
    const g = this.g, k = 1 - s.wait / s.warn, U = s.U, blink = .55 + .45 * Math.sin(k * 30);
    g.save(); g.strokeStyle = g.fillStyle = TINT[s.type]; g.lineCap = 'round';
    if (s.front) {
      const r = U * (.85 - .6 * k);
      g.lineWidth = 4; g.globalAlpha = .9;
      g.beginPath(); g.arc(s.tx, s.ty, r, 0, TAU); g.stroke();
      for (let i = 0; i < 4; i++) { const a = i * TAU / 4 + k * 1.5; g.beginPath(); g.moveTo(s.tx + Math.cos(a) * r * .75, s.ty + Math.sin(a) * r * .75); g.lineTo(s.tx + Math.cos(a) * r * 1.3, s.ty + Math.sin(a) * r * 1.3); g.stroke(); }
      g.beginPath(); g.arc(s.tx, s.ty, 7, 0, TAU); g.fill();
    } else if (['bullet', 'arrow', 'knife'].includes(s.type)) {
      const L = this.W + this.H, m = Math.hypot(s.vx, s.vy), dx = s.vx / m, dy = s.vy / m;
      g.globalAlpha = .25 + .2 * k; g.lineWidth = s.r * 2; g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(s.x + dx * L, s.y + dy * L); g.stroke();
      g.globalAlpha = blink; g.lineWidth = 3; g.stroke();
    } else if (s.arc) {
      g.globalAlpha = blink; g.setLineDash([4, 18]); g.lineWidth = 7; g.beginPath();
      for (let t = 0; t < s.F * 1.6; t += s.F / 20) { const x = s.x0 + s.vx0 * t, y = s.y0 + s.vy0 * t + s.g * t * t / 2; if (y > s.floor) break; t ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke(); g.setLineDash([]); g.lineWidth = 4; g.beginPath(); g.arc(s.tx, s.ty, s.r, 0, TAU); g.stroke();
    } else {
      const c = s.p.b.c, r = U * (.75 - .2 * k); g.globalAlpha = blink; g.lineWidth = 5;
      for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { g.beginPath(); g.moveTo(c.x + i * r, c.y + j * r * .5); g.lineTo(c.x + i * r, c.y + j * r); g.lineTo(c.x + i * r * .5, c.y + j * r); g.stroke(); }
    }
    if (!s.front && !s.owner) { // 畫面邊緣的來襲箭頭
      const e = U * .3, x = clamp(s.x, e + 8, this.W - e - 8), y = clamp(s.y, e + 8, this.H - e - 8), a = s.type === 'rocket' ? s.a : Math.atan2(s.vy, s.vx);
      g.globalAlpha = blink; g.translate(x, y); g.rotate(a); g.beginPath(); g.moveTo(e, 0); g.lineTo(-e * .6, -e * .8); g.lineTo(-e * .2, 0); g.lineTo(-e * .6, e * .8); g.fill();
    }
    g.restore();
  }
  slug(r) { // 銅色彈頭，朝 +x
    const g = this.g, gr = g.createLinearGradient(0, -r, 0, r);
    gr.addColorStop(0, '#fff3c4'); gr.addColorStop(.45, '#d99a3c'); gr.addColorStop(1, '#5e3a10');
    g.fillStyle = gr; g.beginPath(); g.moveTo(-r * 2.4, -r); g.lineTo(r * .2, -r); g.quadraticCurveTo(r * 2, -r * .7, r * 2.6, 0); g.quadraticCurveTo(r * 2, r * .7, r * .2, r); g.lineTo(-r * 2.4, r); g.closePath(); g.fill();
    g.fillStyle = 'rgba(60,30,5,.5)'; g.fillRect(-r * 1.5, -r, r * .3, r * 2);
  }
  drawShot(s) {
    const g = this.g; g.save();
    if (s.front) {
      const at = k => { const e = 1 - (1 - k) ** 1.6; return [s.sx + (s.tx - s.sx) * e, s.sy + (s.ty - s.sy) * e, s.r * (1 + 6 * (1 - k) ** 1.5)]; };
      g.strokeStyle = TINT.bullet;
      for (let i = 1; i < 9; i++) { const k = s.k - i * .055; if (k < 0) break; const [x, y, r] = at(k); g.globalAlpha = .5 * (1 - i / 9); g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, r * (1 + i * .16), 0, TAU); g.stroke(); }
      const [x, y, r] = at(Math.min(1, s.k)); g.globalAlpha = 1; g.translate(x, y); g.rotate(Math.atan2(s.ty - s.sy, s.tx - s.sx)); this.slug(r);
      g.restore(); g.save(); g.strokeStyle = '#ff4338'; g.lineWidth = 4; g.beginPath(); g.arc(s.tx, s.ty, s.U * .25, 0, TAU); g.stroke();
    } else if (s.type === 'bullet') {
      g.translate(s.x, s.y); g.rotate(Math.atan2(s.vy, s.vx));
      g.strokeStyle = TINT.bullet; g.lineWidth = 3; // 電影裡的空氣波紋
      for (let i = 1; i < 11; i++) { g.globalAlpha = .55 * (1 - i / 11); g.beginPath(); g.ellipse(-i * s.r * 2.6, 0, s.r * .7, s.r * (.9 + i * .22), 0, 0, TAU); g.stroke(); }
      g.globalAlpha = 1; this.slug(s.r);
    } else {
      const v = Math.atan2(s.vy, s.vx), spin = s.type === 'axe' || s.type === 'knife';
      if (s.type === 'shell') for (let i = 5; i > 0; i--) { g.globalAlpha = .1; g.fillStyle = TINT.shell; g.beginPath(); g.arc(s.x - Math.cos(v) * i * s.r * .45, s.y - Math.sin(v) * i * s.r * .45, s.r * (1 - i * .1), 0, TAU); g.fill(); }
      if (s.type === 'arrow') { g.strokeStyle = TINT.arrow; g.lineWidth = 5; g.globalAlpha = .7; g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(s.x - Math.cos(v) * s.U * 1.6, s.y - Math.sin(v) * s.U * 1.6); g.stroke(); }
      if (spin) for (let i = 3; i > 0; i--) { g.save(); g.globalAlpha = .13 * (4 - i); g.translate(s.x - s.vx * .022 * i, s.y - s.vy * .022 * i); g.rotate(s.rot - Math.sign(s.vx) * .3 * i); this.item(s.type, s.r); g.restore(); }
      g.globalAlpha = 1; g.translate(s.x, s.y); g.rotate(spin ? s.rot : s.type === 'rocket' ? s.a : v); this.item(s.type, s.r, s);
    }
    g.restore();
  }
  // 在原點畫武器，朝 +x
  item(type, r, s) {
    const g = this.g;
    if (type === 'bullet') return this.slug(r);
    if (type === 'arrow') {
      const L = r * 13;
      g.strokeStyle = '#e2b877'; g.lineCap = 'butt'; g.lineWidth = r * .7; g.beginPath(); g.moveTo(-L, 0); g.lineTo(-r, 0); g.stroke();
      g.fillStyle = '#f4fff8'; g.beginPath(); g.moveTo(r * 1.4, 0); g.lineTo(-r * 1.8, -r * 1.3); g.lineTo(-r, 0); g.lineTo(-r * 1.8, r * 1.3); g.fill();
      g.fillStyle = '#ff5a48'; for (const k of [-1, 1]) { g.beginPath(); g.moveTo(-L + r * 3.4, 0); g.lineTo(-L + r * 2, k * r * 1.7); g.lineTo(-L - r * 1.2, k * r * 1.7); g.lineTo(-L, 0); g.fill(); }
    } else if (type === 'knife') { // 中式菜刀
      const gr = g.createLinearGradient(0, -r, 0, r); gr.addColorStop(0, '#8f9b95'); gr.addColorStop(.75, '#e6efea'); gr.addColorStop(1, '#fff');
      g.fillStyle = gr; g.beginPath(); g.moveTo(-r * .7, -r * .85); g.lineTo(r * 1.5, -r * .85); g.lineTo(r * 1.5, r * .7); g.quadraticCurveTo(r * .4, r * .95, -r * .7, r * .8); g.closePath(); g.fill();
      g.strokeStyle = '#2b332f'; g.lineWidth = Math.max(1.5, r * .06); g.stroke(); g.fillStyle = '#020a05'; g.beginPath(); g.arc(r * 1.2, -r * .55, r * .13, 0, TAU); g.fill();
      g.fillStyle = TINT.knife; g.fillRect(-r * 2, -r * .75, r * 1.3, r * .5); g.strokeRect(-r * 2, -r * .75, r * 1.3, r * .5);
    } else if (type === 'axe') {
      g.fillStyle = '#9a5a2a'; g.strokeStyle = '#2b1a0c'; g.lineWidth = Math.max(1.5, r * .06); g.fillRect(-r * 1.9, -r * .17, r * 3.2, r * .34); g.fillStyle = TINT.axe; g.fillRect(-r * 1.9, -r * .17, r * .9, r * .34); g.strokeRect(-r * 1.9, -r * .17, r * 3.2, r * .34);
      const gr = g.createLinearGradient(0, 0, 0, r * 1.4); gr.addColorStop(0, '#6d7772'); gr.addColorStop(.7, '#c9d4ce'); gr.addColorStop(1, '#fff');
      g.fillStyle = gr; g.beginPath(); g.moveTo(r * .55, -r * .4); g.lineTo(r * 1.15, -r * .4); g.quadraticCurveTo(r * 1.15, r * .6, r * 1.75, r * 1.05); g.quadraticCurveTo(r * .85, r * 1.55, -r * .1, r * 1.05); g.quadraticCurveTo(r * .55, r * .6, r * .55, -r * .4); g.fill(); g.stroke();
    } else if (type === 'shell') {
      const gr = g.createRadialGradient(-r * .35, -r * .4, r * .1, 0, 0, r);
      gr.addColorStop(0, '#efe0ff'); gr.addColorStop(.35, '#8748e0'); gr.addColorStop(1, '#2b0f5e');
      g.fillStyle = gr; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); g.strokeStyle = '#ff7a3a'; g.lineWidth = 3; g.stroke();
    } else {
      if (s) {
        const f = r * rnd(2.6, 4); g.fillStyle = '#ff8a2a'; g.beginPath(); g.moveTo(-r * 3, -r * .8); g.lineTo(-r * 3 - f, 0); g.lineTo(-r * 3, r * .8); g.fill();
        g.fillStyle = '#fff2b0'; g.beginPath(); g.moveTo(-r * 3, -r * .4); g.lineTo(-r * 3 - f * .5, 0); g.lineTo(-r * 3, r * .4); g.fill();
      }
      g.fillStyle = '#c62c22'; g.beginPath(); g.moveTo(-r * 1.8, 0); g.lineTo(-r * 3.4, -r * 2); g.lineTo(-r * 3, 0); g.lineTo(-r * 3.4, r * 2); g.fill();
      const gr = g.createLinearGradient(0, -r, 0, r); gr.addColorStop(0, '#fff'); gr.addColorStop(1, '#7c8a83');
      g.fillStyle = gr; g.fillRect(-r * 3, -r, r * 3.6, r * 2);
      g.fillStyle = '#e8372b'; g.beginPath(); g.moveTo(r * .6, -r); g.quadraticCurveTo(r * 2, -r * .7, r * 2.5, 0); g.quadraticCurveTo(r * 2, r * .7, r * .6, r); g.fill();
      if (s?.homing) { g.fillStyle = Math.sin(performance.now() / 40) > 0 ? '#ff4338' : '#fff'; g.beginPath(); g.arc(-r, 0, r * .4, 0, TAU); g.fill(); }
    }
  }
  drawOthers() { // 下方：其他台 iPad 的骨架
    const g = this.g, h = this.H * .16, w = h * 1.25, y = this.H - h - 20; let x = 20;
    for (const R of this.party.remotes.values()) {
      if (R.left) continue;
      g.save(); g.fillStyle = 'rgba(21,11,58,.6)'; g.strokeStyle = '#4b3a94'; g.lineWidth = 2; g.beginPath(); g.rect(x, y, w, h); g.fill(); g.stroke(); g.clip(); g.lineCap = 'round';
      const k = Math.min(h, w / R.asp), ox = x + (w - k * R.asp) / 2, oy = y + (h - k) / 2;
      g.strokeStyle = COLORS[0]; g.globalAlpha = .9;
      for (const l of R.caps) for (const [a, b, d, e, r] of l) { g.lineWidth = r * 2 * k; g.beginPath(); g.moveTo(ox + a * k, oy + b * k); g.lineTo(ox + d * k + .01, oy + e * k); g.stroke(); }
      g.restore(); x += w + 10;
    }
  }
  drawRemote() { // 右上角：對手的骨架
    const g = this.g, R = this.remote, h = this.H * .27, w = Math.min(this.W * .3, h * 1.33), x = this.W - w - 20, y = 100, c = COLORS[1 - this.players[0].seat];
    g.save(); g.fillStyle = 'rgba(21,11,58,.7)'; g.strokeStyle = c; g.lineWidth = 2; g.beginPath(); g.rect(x, y, w, h); g.fill(); g.stroke(); g.save(); g.clip();
    if (R.caps) { const k = Math.min(h, w / R.asp), ox = x + (w - k * R.asp) / 2, oy = y + (h - k) / 2; g.lineCap = 'round'; g.strokeStyle = c; for (const [a, b, d, e, r] of R.caps) { g.lineWidth = r * 2 * k; g.beginPath(); g.moveTo(ox + a * k, oy + b * k); g.lineTo(ox + d * k + .01, oy + e * k); g.stroke(); } }
    g.restore();
    for (const q of this.ghosts) { const k = q.t / .7; g.save(); g.translate(q.x + (x + w / 2 - q.x) * k, q.y + (y + h / 2 - q.y) * k); g.rotate(k * 12); this.item(q.type, q.U * SIZE[q.type] * (1 - .7 * k)); g.restore(); }
    g.restore();
  }
  drawPill(q) {
    if (q.t > 4.5 && Math.sin(q.t * 22) > .3) return;
    const g = this.g, r = q.r, c = q.red ? '#ff3b30' : '#2f8dff'; g.save();
    g.translate(q.x, q.y + Math.sin(q.t * 3) * 8); g.strokeStyle = c; g.globalAlpha = .5; g.lineWidth = 4;
    g.beginPath(); g.arc(0, 0, r * (1.7 + .15 * Math.sin(q.t * 6)), 0, TAU); g.stroke(); g.globalAlpha = 1; g.rotate(-.5); g.lineCap = 'round';
    g.lineWidth = r * 1.1; g.beginPath(); g.moveTo(-r * .55, 0); g.lineTo(r * .55, 0); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = r * .18; g.beginPath(); g.moveTo(-r * .5, -r * .25); g.lineTo(r * .4, -r * .25); g.stroke(); g.restore();
  }
}
