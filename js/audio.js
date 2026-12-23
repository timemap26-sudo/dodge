// 全部音效即時合成，不需要音檔
let ac, out, noiseBuf;
export const audio = { on: true };
export function unlock() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    const comp = ac.createDynamicsCompressor();
    out = ac.createGain(); out.gain.value = 0.8;
    out.connect(comp); comp.connect(ac.destination);
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ac.state !== 'running') ac.resume();
}
const ok = () => audio.on && ac && ac.state === 'running';
function env(g, vol, dur, attack = 0.005) {
  const t = ac.currentTime;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}
function tone(f0, f1, dur, vol, type = 'sine', attack) {
  if (!ok()) return;
  const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  env(g, vol, dur, attack); o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.05);
}
function noise(f0, f1, dur, vol, type = 'lowpass', q = 1, attack) {
  if (!ok()) return;
  const t = ac.currentTime, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  s.buffer = noiseBuf; f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  env(g, vol, dur, attack); s.connect(f); f.connect(g); g.connect(out);
  s.start(t, Math.random()); s.stop(t + dur + 0.05);
}
export const sfx = {
  tick: () => tone(660, 640, 0.12, 0.3, 'square'),
  go: () => tone(990, 1320, 0.35, 0.3, 'square'),
  warn: () => tone(1250, 1250, 0.07, 0.12, 'square'),
  lock: () => { tone(880, 880, 0.09, 0.14, 'sawtooth'); setTimeout(() => tone(880, 880, 0.09, 0.14, 'sawtooth'), 130); },
  shot: () => { noise(5000, 500, 0.18, 0.5); tone(320, 60, 0.12, 0.35, 'triangle'); },
  bow: () => { tone(420, 130, 0.16, 0.35, 'triangle'); noise(3000, 6000, 0.3, 0.25, 'bandpass', 3); },
  whoosh: () => { noise(500, 1800, 0.22, 0.45, 'bandpass', 2, 0.06); setTimeout(() => noise(500, 1500, 0.22, 0.3, 'bandpass', 2, 0.06), 220); },
  cannon: () => { noise(900, 60, 0.5, 0.8); tone(120, 35, 0.4, 0.7); },
  launch: () => noise(400, 2400, 0.9, 0.3, 'bandpass', 1.5, 0.15),
  boom: () => { noise(1800, 40, 0.9, 1); tone(95, 25, 0.7, 0.9); },
  hit: () => { tone(200, 50, 0.3, 0.6, 'sawtooth'); noise(2500, 200, 0.2, 0.5); },
  near: () => { noise(700, 4200, 0.28, 0.4, 'bandpass', 4, 0.1); tone(1050, 1580, 0.2, 0.14); },
  slow: () => { tone(260, 45, 0.9, 0.5, 'sine', 0.03); noise(1600, 120, 0.9, 0.2, 'bandpass', 2); },
  pill: () => { tone(523, 784, 0.15, 0.3); setTimeout(() => tone(784, 1568, 0.25, 0.3), 100); },
  level: () => { tone(440, 440, 0.12, 0.2, 'square'); setTimeout(() => tone(660, 660, 0.2, 0.2, 'square'), 120); },
  over: () => { tone(330, 55, 1.3, 0.5, 'sawtooth'); noise(800, 50, 1.2, 0.4); },
};
