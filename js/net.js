// 裝置點對點連線；多台時以房主為中心，由房主轉送。PeerJS 公開伺服器只負責配對，之後資料直接在裝置之間傳
const PREFIX = 'bullet-time-dodge-v1-';
export const net = { conns: new Map(), host: false, on: () => {}, onVoice: () => {} };
let peer, gen = 0;
const loadPeer = () => window.Peer ? Promise.resolve() : new Promise((ok, no) => {
  const s = document.createElement('script'); s.src = new URL('../vendor/peerjs/peerjs.min.js', import.meta.url);
  s.onload = ok; s.onerror = () => no(new Error('peerjs')); document.head.append(s);
});
const q = new URLSearchParams(location.search);
const cfg = q.has('demo') && q.has('peerport') ? { host: 'localhost', port: +q.get('peerport'), path: '/' } : {};

function open(id) {
  return new Promise((ok, no) => {
    const p = new window.Peer(id, cfg), t = setTimeout(() => { p.destroy(); no({ type: 'timeout' }); }, 12000);
    p.on('open', () => { clearTimeout(t); ok(p); }); p.on('error', e => { clearTimeout(t); no(e); });
  });
}
// 語音名單：告訴每一台自己的編號，以及房間裡還有誰
function roster() {
  if (!net.host) return;
  const all = [0, ...net.conns.keys()], but = id => all.filter(x => x !== id);
  for (const id of net.conns.keys()) send({ t: 'voice', you: id, ids: but(id) }, { to: id });
  net.onVoice({ t: 'voice', you: 0, ids: but(0) });
}
function voiceIn(d, id) {
  if (!net.host) return net.onVoice(d);
  if (d.t !== 'rtc') return;
  d.from = id; if (d.to === 0) net.onVoice(d); else if (d.to !== id) send(d, { to: d.to });
}
function attach(conn, my, id = 0) {
  net.conns.set(id, conn); let gone = false, last = performance.now();
  const bye = () => { if (gone) return; gone = true; clearInterval(beat); if (my === gen) { net.conns.delete(id); net.host ? roster() : net.onVoice({ t: 'end' }); net.on({ t: 'bye' }, id); } };
  const beat = setInterval(() => { if (my !== gen || gone) return clearInterval(beat); if (conn.open) conn.send({ t: 'hb' }); if (performance.now() - last > 12000) bye(); }, 2000);
  conn.on('data', d => { last = performance.now(); if (my === gen && d && typeof d === 'object' && d.t !== 'hb') d.t === 'rtc' || d.t === 'voice' ? voiceIn(d, id) : net.on(d, id); });
  conn.on('close', bye); conn.on('error', bye); net.ice = peer.options?.config; roster();
}
// 建立房間：回傳 5 位數房號；對方連上時觸發 { t:'peer' }。
// 不給 admit 時只收一位對手；多人房由 admit() 回傳拒絕原因，空字串代表可以加入
export async function host(admit) {
  const my = close(); await loadPeer(); net.host = true;
  for (let i = 0; ; i++) {
    const code = String(10000 + crypto.getRandomValues(new Uint32Array(1))[0] % 90000);
    try {
      const p = await open(PREFIX + code);
      if (my !== gen) { p.destroy(); return null; }
      peer = p; let taken = false, ids = 0;
      p.on('disconnected', () => { if (my === gen && !taken && !p.destroyed) p.reconnect(); });
      p.on('connection', c => {
        if (admit) return c.on('open', () => {
          if (my !== gen) return;
          const why = admit(); if (why) { c.send({ t: 'no', why }); setTimeout(() => c.close(), 800); return; }
          const id = ++ids; attach(c, my, id); net.on({ t: 'peer' }, id);
        });
        if (taken) return c.on('open', () => c.close()); // 房間只收一位對手
        taken = true;
        c.on('open', () => { if (my === gen) { attach(c, my, 1); net.on({ t: 'peer' }); } });
      });
      return code;
    } catch (e) { if (e.type !== 'unavailable-id' || i > 4) throw e; }
  }
}
export async function join(code) {
  const my = close(); await loadPeer(); net.host = false;
  const p = await open(undefined);
  if (my !== gen) { p.destroy(); return; }
  peer = p;
  await new Promise((ok, no) => {
    const t = setTimeout(() => no({ type: 'timeout' }), 15000), c = p.connect(PREFIX + code, { reliable: true, serialization: 'json' });
    p.on('error', e => { clearTimeout(t); no(e); });
    c.on('open', () => { clearTimeout(t); if (my === gen) { attach(c, my); net.on({ t: 'peer' }); } ok(); });
  }).catch(e => { p.destroy(); throw e; });
}
// 房主會送給所有人；except 用在轉送時略過來源，to 用在只送給一台
export function send(m, { to, except } = {}) { for (const [id, c] of net.conns) if (c.open && id !== except && (to === undefined || id === to)) c.send(m); }
export function close() { net.conns.clear(); net.onVoice({ t: 'end' }); peer?.destroy(); peer = null; return ++gen; }
