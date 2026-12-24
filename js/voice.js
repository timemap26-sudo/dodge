// 連線語音：開麥的裝置各自把聲音直接傳給房間裡的每一台。配對訊號走現有的房間連線，由房主轉送
import { net, send } from './net.js';
export const voice = { on: false, busy: false, error: '', ready: () => others.length > 0, change: () => {} };
let me = 0, others = [], stream = null, run = 0, serial = 0;
const out = new Map(), heard = new Map(); // out：我傳給誰；heard：我正在聽誰
const tell = (to, m) => { m = { t: 'rtc', to, from: me, ...m }; net.host ? send(m, { to }) : send(m); };

function link(id, side, n) {
  const pc = new RTCPeerConnection(net.ice), L = { pc, n, q: Promise.resolve() };
  pc.onicecandidate = e => { if (e.candidate) tell(id, { k: 'ice', side, n, d: e.candidate.toJSON() }); };
  return L;
}
const later = (L, f) => { L.q = L.q.then(f).catch(e => { if (L.pc.signalingState !== 'closed') console.warn('語音', e); }); };
function dial(id) {
  const L = link(id, 'out', ++serial); out.set(id, L);
  for (const t of stream.getTracks()) L.pc.addTrack(t, stream);
  L.pc.onconnectionstatechange = () => { // 斷了就重打
    if (L.pc.connectionState !== 'failed' || out.get(id) !== L) return;
    hangup(id); setTimeout(sync, 2000);
  };
  later(L, async () => { await L.pc.setLocalDescription(await L.pc.createOffer()); tell(id, { k: 'offer', n: L.n, d: L.pc.localDescription.toJSON() }); });
}
function hangup(id) { const L = out.get(id); if (L) { out.delete(id); L.pc.close(); tell(id, { k: 'off', n: L.n }); } }
function mute(id) { const L = heard.get(id); if (L) { heard.delete(id); L.pc.close(); if (L.el) { L.el.pause(); L.el.srcObject = null; } } }
function sync() { // 讓連線符合目前的名單
  for (const id of [...out.keys()]) if (!stream || !others.includes(id)) hangup(id);
  for (const id of [...heard.keys()]) if (!others.includes(id)) mute(id);
  if (stream) for (const id of others) if (!out.has(id)) dial(id);
  voice.change();
}
function listen(id, m) {
  mute(id); const L = link(id, 'in', m.n); heard.set(id, L);
  L.pc.ontrack = e => { L.el = new Audio(); L.el.autoplay = true; L.el.srcObject = e.streams[0] || new MediaStream([e.track]); L.el.play().catch(() => {}); };
  later(L, async () => { await L.pc.setRemoteDescription(m.d); await L.pc.setLocalDescription(await L.pc.createAnswer()); tell(id, { k: 'answer', n: L.n, d: L.pc.localDescription.toJSON() }); });
}
// 瀏覽器擋下自動播放時，下一次點畫面再播
addEventListener('pointerdown', () => { for (const L of heard.values()) if (L.el?.paused) L.el.play().catch(() => {}); });

net.onVoice = m => {
  if (m.t === 'end') { others = []; stop(); sync(); }
  else if (m.t === 'voice') { me = m.you; others = Array.isArray(m.ids) ? m.ids.filter(Number.isInteger).slice(0, 5) : []; sync(); }
  else if (others.includes(m.from)) {
    const id = m.from;
    if (m.k === 'offer') return listen(id, m);
    const L = m.k === 'off' || m.side === 'out' ? heard.get(id) : out.get(id);
    if (!L || L.n !== m.n) return;
    if (m.k === 'off') mute(id);
    else if (m.k === 'answer') later(L, () => L.pc.setRemoteDescription(m.d));
    else if (m.k === 'ice') later(L, () => L.pc.addIceCandidate(m.d));
  }
};
function stop() { run++; stream?.getTracks().forEach(t => t.stop()); stream = null; voice.on = voice.busy = false; voice.error = ''; }
export async function toggleMic() {
  if (voice.on || voice.busy) { stop(); return sync(); }
  const id = ++run; voice.busy = true; voice.error = ''; voice.change();
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (id !== run) return s.getTracks().forEach(t => t.stop()); // 等待時已經關掉或離開房間
    stream = s; voice.on = true; voice.busy = false;
    s.getAudioTracks()[0].onended = () => { if (stream === s) { stop(); sync(); } };
    sync();
  } catch (e) {
    if (id !== run) return;
    voice.busy = false; voice.error = e.name === 'NotAllowedError' ? '沒有麥克風權限' : '麥克風無法使用'; voice.change();
  }
}
