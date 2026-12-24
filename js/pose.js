// 鏡頭 + MediaPipe 姿勢偵測，把關鍵點轉成遊戲用的「碰撞身體」
const base = new URL('../vendor/mediapipe/', import.meta.url).href;
const FILES = [['vision_wasm_internal.wasm', 13793926, 'application/wasm'], ['pose_landmarker_lite.task', 5777746, 'application/octet-stream']];
let landmarker, loading, lastDetect = -1;
export const progress = { v: 0 };

async function fetchBlob([name, size, type], got, i) {
  const r = await fetch(base + name);
  if (!r.ok) throw new Error(name + ' ' + r.status);
  const parts = [], rd = r.body.getReader();
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(value); got[i] += value.length;
    progress.v = Math.min(1, (got[0] + got[1]) / (FILES[0][1] + FILES[1][1]));
  }
  return URL.createObjectURL(new Blob(parts, { type }));
}
export function loadModel() {
  return loading ||= (async () => {
    const got = [0, 0];
    const [{ PoseLandmarker }, wasm, model] = await Promise.all([
      import(base + 'vision_bundle.mjs'), ...FILES.map((f, i) => fetchBlob(f, got, i))]);
    const fileset = { wasmLoaderPath: base + 'vision_wasm_internal.js', wasmBinaryPath: wasm };
    const make = delegate => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: model, delegate }, runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { landmarker = await make('GPU'); } catch (e) { console.warn('GPU 不可用，改用 CPU', e); landmarker = await make('CPU'); }
  })().catch(e => { loading = null; progress.v = 0; throw e; });
}
export const setPoses = n => landmarker?.setOptions({ numPoses: n });

export async function openCamera(video) {
  if (video.srcObject?.getVideoTracks().some(t => t.readyState === 'live')) { await video.play(); return; }
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera'), { name: 'Insecure' });
  video.srcObject = await navigator.mediaDevices.getUserMedia({ audio: false,
    video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 60, min: 24 } } })
    .catch(e => { if (e.name !== 'OverconstrainedError') throw e; return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }); });
  await video.play();
}
export function closeCamera(video) { video.srcObject?.getTracks().forEach(t => t.stop()); video.srcObject = null; }

// 有新影格才偵測；沒有新結果回傳 null
export function detect(video, now) {
  if (!landmarker || video.readyState < 2 || video.currentTime === lastDetect) return null;
  lastDetect = video.currentTime;
  return landmarker.detectForVideo(video, now).landmarks;
}

// ---- 多人：MediaPipe 會把站得近的人濾掉，改用專門抓多人的 MoveNet MultiPose（最多 6 人）----
const MN = new URL('../vendor/movenet/', import.meta.url).href, SIDE = 256;
const COCO = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]; // 換成 MediaPipe 的關鍵點編號
let tf, multi, loadingMulti, busy = false, ready = null, lastMulti = -1; const mc = document.createElement('canvas');
export function loadMulti() {
  return loadingMulti ||= (async () => {
    progress.v = 0; tf = await import(MN + 'tf.mjs');
    if (!await tf.setBackend('webgl')) throw new Error('webgl');
    await tf.ready();
    multi = await tf.loadGraphModel(MN + 'movenet-multipose.json', { onProgress: v => { progress.v = v; } });
  })().catch(e => { loadingMulti = null; progress.v = 0; throw e; });
}
// 非同步讀回結果，不卡住畫面；還沒有新結果時回傳 null
export function detectMulti(video) {
  if (!multi) return null;
  if (!busy && video.readyState >= 2 && video.currentTime !== lastMulti) {
    busy = true; lastMulti = video.currentTime;
    const vw = video.videoWidth, vh = video.videoHeight, s = SIDE / Math.max(vw, vh), kx = SIDE / (vw * s), ky = SIDE / (vh * s); // 模型固定吃 256×256，等比例縮放後其餘補黑
    mc.width = mc.height = SIDE; // 順便清空
    mc.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, vw * s, vh * s);
    let out;
    try { out = tf.tidy(() => multi.execute(tf.expandDims(tf.cast(tf.browser.fromPixels(mc), 'int32')))); } catch (e) { busy = false; throw e; }
    out.data().then(d => {
      const people = [];
      for (let i = 0; i < 6; i++) {
        const o = i * 56; if (d[o + 55] < .2) continue;
        const l = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
        COCO.forEach((k, j) => { l[k] = { x: d[o + j * 3 + 1] * kx, y: d[o + j * 3] * ky, visibility: Math.min(1, d[o + j * 3 + 2] * 2) }; });
        people.push(l);
      }
      ready = people;
    }).catch(console.error).finally(() => { out.dispose(); busy = false; });
  }
  const r = ready; ready = null; return r;
}

// ---- 關鍵點 → 螢幕座標（鏡像、cover 裁切）----
export function toScreen(lms, vw, vh, W, H) {
  const s = Math.max(W / vw, H / vh), ox = (vw * s - W) / 2, oy = (vh * s - H) / 2;
  return lms.map(p => ({ x: W - (p.x * vw * s - ox), y: p.y * vh * s - oy, v: p.visibility ?? 1 }));
}
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const center = l => mid(mid(l[11], l[12]), mid(l[23], l[24]));
export const torsoLen = l => dist(mid(l[11], l[12]), mid(l[23], l[24]));

// 同一個人偶爾會被偵測兩次，去重
export function dedupe(list) {
  return list.filter((l, i) => !list.slice(0, i).some(k => dist(center(l), center(k)) < 0.45 * Math.max(torsoLen(l), torsoLen(k))));
}

export class Body {
  constructor() { this.l = null; this.seen = -1e9; }
  update(l, now, limbs) {
    this.swingCheck(l, now);
    if (this.l && now - this.seen < 400) {
      // 靜止時平滑、快速移動時幾乎不延遲
      const u = Math.max(20, torsoLen(l));
      this.l = l.map((p, i) => {
        const q = this.l[i], a = Math.min(1, 0.4 + 4 * dist(p, q) / u);
        return { x: q.x + (p.x - q.x) * a, y: q.y + (p.y - q.y) * a, v: p.v };
      });
    } else this.l = l;
    this.seen = now; this.build(limbs);
  }
  // 揮手 = 丟。看手腕相對肩膀的速度（以軀幹長度為單位），手要伸出去才算
  swingCheck(l, now) {
    const p = this.raw, dt = (now - this.rawT) / 1000; this.raw = l; this.rawT = now;
    if (!p || dt <= 0 || dt > .2) return;
    const U = Math.max(20, torsoLen(l), dist(l[11], l[12]) * .9);
    if (dist(center(l), center(p)) > U * .6) return; // 追蹤跳動
    let top = 0;
    for (const [w, s] of [[15, 11], [16, 12]]) {
      if (l[w].v < .35 || p[w].v < .35) continue;
      const x = l[w].x - l[s].x, y = l[w].y - l[s].y, v = Math.hypot(x - p[w].x + p[s].x, y - p[w].y + p[s].y) / U / dt;
      top = Math.max(top, v);
      if (this.armed && v > 4.2 && Math.hypot(x, y) > U * .5) { this.armed = false; this.swing = { x: l[w].x, y: l[w].y }; }
    }
    if (top < 2) this.armed = true;
  }
  build(limbs) {
    const l = this.l, sh = mid(l[11], l[12]), hp = mid(l[23], l[24]);
    const sw = dist(l[11], l[12]), T = Math.max(dist(sh, hp), sw * 0.9, 20);
    this.U = T; this.c = mid(sh, hp); this.sh = sh; this.hp = hp;
    const face = mid(l[7], l[8]);
    const head = { x: (face.x + l[0].x) / 2, y: (face.y + l[0].y) / 2 - T * 0.04 };
    this.head = head;
    const caps = this.caps = [];
    const add = (a, b, r, k) => caps.push({ a, b, r, k });
    add(head, head, T * 0.23, 'head');
    const r = Math.max(sw * 0.36, T * 0.2);
    add({ x: sh.x, y: sh.y + r * 0.55 }, hp, r, 'torso');
    add(l[11], l[12], T * 0.11, 'torso');
    if (limbs) for (const [a, b, w] of [[11, 13, .09], [13, 15, .075], [12, 14, .09], [14, 16, .075], [23, 25, .13], [25, 27, .09], [24, 26, .13], [26, 28, .09]])
      if (l[a].v > .5 && l[b].v > .5) add(l[a], l[b], T * w, 'limb');
    this.hands = [15, 16].filter(i => l[i].v > .4).map(i => l[i]);
    this.raised = this.hands.length === 2 && this.hands.every(h => h.y < head.y - T * 0.15);
  }
  // 到身體表面的距離，負值代表在身體裡
  dist(x, y) {
    let m = 1e9;
    for (const { a, b, r } of this.caps) {
      const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / L)) : 0;
      m = Math.min(m, Math.hypot(x - a.x - dx * t, y - a.y - dy * t) - r);
    }
    return m;
  }
}

// ---- 沒有鏡頭時的示範來源（網址加 ?demo）：滑鼠控制 P1，P2 自己晃 ----
const mouse = { x: .5, y: .3 }; let swingT = -1e9;
addEventListener('pointerdown', () => { swingT = performance.now(); });
addEventListener('pointermove', e => { mouse.x = e.clientX / innerWidth; mouse.y = e.clientY / innerHeight; });
export function demoPoses(n, now) {
  const asp = innerWidth / innerHeight, out = [];
  for (let i = 0; i < n; i++) {
    const cx = n > 2 ? (i + .5) / n + (i ? .02 * Math.sin(now / 900 + i) : (mouse.x - .5) * .15) : i ? .72 + .07 * Math.sin(now / 900) : n === 2 ? .15 + mouse.x * .3 : .15 + mouse.x * .7;
    const duck = i ? .04 + .04 * Math.sin(now / 700) : Math.max(0, Math.min(.3, (mouse.y - .4) * .7));
    const lean = i ? .05 * Math.sin(now / 600) : 0, w = .075;
    const P = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 1 }));
    const set = (k, dx, y) => { P[k].x = 1 - (cx + dx / asp); P[k].y = y; };
    const hy = .62 + duck * .6, sy = .38 + duck;
    for (let k = 0; k < 11; k++) set(k, lean, sy - .11);
    set(11, -w + lean, sy); set(12, w + lean, sy); set(13, -w * 1.7 + lean, sy + .12); set(14, w * 1.7 + lean, sy + .12);
    const up = window.__demoRaise ? -.3 : .22; set(15, -w * 1.8 + lean, sy + up); set(16, w * 1.8 + lean, sy + up);
    // 示範揮手：P1 點畫面，P2（或自動模式）每 1.6 秒一次
    const st = i || window.__demoAuto ? (now + i * 700) % 1600 : now - swingT;
    if (st < 300) { const k = Math.min(1, st / 120), d = n === 2 && i ? -1 : 1, j = d > 0 ? 16 : 15; set(j, d * (w * 1.8 + k * .16) + lean, sy + .22 - k * .3); }
    set(23, -w * .6, hy); set(24, w * .6, hy); set(25, -w * .8, .79 + duck * .2); set(26, w * .8, .79 + duck * .2); set(27, -w * .8, .95); set(28, w * .8, .95);
    out.push(P);
  }
  return out;
}
