'use strict';
// A fake home on 127.0.0.1: Home Assistant (login, websocket API, signed paths, camera pictures) with the Frigate proxy.
// It copies the behaviour the app depends on, also the unfriendly parts: auth, go2rtc's Origin check, missing streams.
// Used by the tests (in-process) and by `--demo` (as a child process).
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HOST = '127.0.0.1';
const FIX = path.join(__dirname, 'fixtures');
const ENTITY = 'binary_sensor.front_doorbell';
const TOKEN = 'fake-home-token';
// real sources: PAL 704x576 door cameras, 352x288 garden cameras (non-square pixels, shown as 4:3)
const SIZE = { garden: [352, 288], backyard: [352, 288] };
const CAMS = { front_door: 'Front door', hallway: 'Hallway', stairs: 'Stairs', garden: 'Garden', backyard: 'Backyard' };
const STATES = () => [
  { entity_id: 'sun.sun', state: 'below_horizon', attributes: {} },
  { entity_id: ENTITY, state: 'off', attributes: { friendly_name: 'Front doorbell' } },
  { entity_id: 'binary_sensor.window', state: 'off', attributes: { friendly_name: 'Window', device_class: 'window' } },
  { entity_id: 'binary_sensor.garden_person_occupancy', state: 'off', attributes: { friendly_name: 'Garden Person occupancy', device_class: 'occupancy' } },
  { entity_id: 'lock.front_door', state: 'locked', attributes: { friendly_name: 'Front door' } },
  { entity_id: 'switch.garden_gate', state: 'off', attributes: { friendly_name: 'Garden gate' } },
  { entity_id: 'switch.front_door_detect', state: 'on', attributes: { friendly_name: 'Front door Detect' } },
  ...Object.entries(CAMS).map(([id, n]) => ({ entity_id: 'camera.' + id, state: 'recording', attributes: { friendly_name: n, client_id: 'frigate', camera_name: id, supported_features: 0 } })),
];

function ffmpegPath() {
  const local = path.join(__dirname, '..', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
  return fs.existsSync(local) ? local : 'ffmpeg';
}

// ---- minimal RFC 6455 server side
class Sock {
  constructor(req, socket) {
    this.s = socket; this.buf = Buffer.alloc(0); this.parts = []; this.open = true; this.frozen = false;
    this.onmessage = () => {}; this.onclose = () => {};
    const key = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + key + '\r\n\r\n');
    socket.setNoDelay(true);
    socket.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this.read(); });
    const end = () => { if (this.open) { this.open = false; this.onclose(); } };
    socket.on('close', end); socket.on('error', end);
  }
  read() {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      let n = b[1] & 127, o = 2;
      if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); o = 4; }
      else if (n === 127) { if (b.length < 10) return; n = Number(b.readBigUInt64BE(2)); o = 10; }
      if (b.length < o + 4 + n) return;
      const mask = b.subarray(o, o + 4), data = Buffer.from(b.subarray(o + 4, o + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      const op = b[0] & 15, fin = b[0] & 128;
      this.buf = b.subarray(o + 4 + n);
      if (op === 8) { this.frame(8, Buffer.alloc(0)); this.s.end(); continue; }
      if (op === 9) { this.frame(10, data); continue; }
      if (op === 10) continue;
      this.parts.push(data);
      if (fin) { const m = Buffer.concat(this.parts); this.parts = []; this.onmessage(m.toString('utf8')); }
    }
  }
  frame(op, data) {
    if (!this.open || this.s.destroyed) return;
    const n = data.length;
    let h;
    if (n < 126) h = Buffer.from([128 | op, n]);
    else if (n < 65536) { h = Buffer.alloc(4); h[0] = 128 | op; h[1] = 126; h.writeUInt16BE(n, 2); }
    else { h = Buffer.alloc(10); h[0] = 128 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
    this.s.write(h); this.s.write(data);
  }
  json(o) { this.frame(1, Buffer.from(JSON.stringify(o))); }
  bin(b) { this.frame(2, b); }
  kill() { this.s.destroy(); }
}

const listen = (srv, port) => new Promise((ok, bad) => { srv.once('error', bad); srv.listen(port || 0, HOST, () => ok(srv.address().port)); });

// ---- Home Assistant
class FakeHA {
  constructor(cams) { this.cams = cams; this.clients = new Set(); this.state = 'off'; this.log = []; this.opened = []; this.codes = new Map(); this.refreshTokens = new Set(); this.logins = 0; this.refuse = false; this.mute = false; }
  async start(port) {
    this.srv = http.createServer((q, r) => this.http(q, r));
    this.srv.on('upgrade', (req, socket) => {
      const u = new URL(req.url, 'http://x'), m = /^\/api\/frigate\/frigate\/mse(\/api\/ws)$/.exec(u.pathname);
      if (m && !this.refuse) {
        if (!/^ok-/.test(u.searchParams.get('authSig'))) { this.unsigned = (this.unsigned || 0) + 1; return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); }
        return this.cams.upgrade(req, socket, u.searchParams.get('src'));
      }
      if (this.refuse || req.url !== '/api/websocket') { socket.destroy(); return; }
      const ws = new Sock(req, socket);
      ws.sub = null; ws.auth = false; this.clients.add(ws);
      ws.onclose = () => this.clients.delete(ws);
      ws.onmessage = (t) => this.message(ws, JSON.parse(t));
      ws.json({ type: 'auth_required', ha_version: '2026.12.0' });
    });
    this.port = await listen(this.srv, port);
    this.url = `http://${HOST}:${this.port}`;
    return this;
  }
  http(q, r) {
    const u = new URL(q.url, 'http://x'), json = (c, o) => { r.writeHead(c, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
    if (this.refuse) return q.destroy();
    if (u.pathname === '/manifest.json') return json(200, { name: 'Home Assistant' });
    if (u.pathname === '/auth/authorize') {                   // a user who signs in at once
      const p = u.searchParams, id = p.get('client_id'), code = crypto.randomUUID();
      if (!p.get('redirect_uri').startsWith(id) || p.get('code_challenge_method') !== 'S256') return json(400, {});
      this.codes.set(code, { id, ch: p.get('code_challenge') });
      r.writeHead(302, { Location: `${p.get('redirect_uri')}?code=${code}&state=${p.get('state')}` }); return r.end();
    }
    if (u.pathname === '/auth/token' || u.pathname === '/auth/revoke') {
      let b = ''; q.on('data', (d) => { b += d; });
      return q.on('end', () => {
        const p = new URLSearchParams(b), c = this.codes.get(p.get('code'));
        if (u.pathname === '/auth/revoke') { this.refreshTokens.delete(p.get('token')); return json(200, {}); }
        if (p.get('grant_type') === 'refresh_token') return this.refreshTokens.has(p.get('refresh_token')) ? json(200, { access_token: TOKEN, expires_in: 1800 }) : json(400, { error: 'invalid_grant' });
        if (!c || c.id !== p.get('client_id') || crypto.createHash('sha256').update(p.get('code_verifier')).digest('base64url') !== c.ch) return json(400, { error: 'invalid_request' });
        this.codes.delete(p.get('code')); this.logins++;
        const refresh = 'refresh-' + crypto.randomUUID(); this.refreshTokens.add(refresh);
        json(200, { access_token: TOKEN, refresh_token: refresh, expires_in: 1800 });
      });
    }
    const rec = /^\/api\/frigate\/frigate\/(clips\/review\/thumb-([a-z_]+)-|notifications\/([\d.]+-r(\d+))\/review_preview\.gif|notifications\/[\w.-]+\/([a-z_]+)\/clip\.mp4)/.exec(u.pathname);
    if (rec && /^ok-/.test(u.searchParams.get('authSig'))) return this.cams.media(rec[2] || rec[5] || Object.keys(CAMS)[(rec[4] * 3) % 5], rec[5] ? 'mp4' : rec[4] ? 'gif' : 'jpg', r);
    const cam = /^\/api\/camera_proxy\/camera\.(\w+)$/.exec(u.pathname);
    if (cam && (/^ok-/.test(u.searchParams.get('authSig')) || q.headers.authorization === 'Bearer ' + TOKEN)) return this.cams.frame(cam[1], r);
    r.writeHead(cam ? 401 : 404); r.end();
  }
  message(ws, m) {
    this.log.push(m.type);
    if (this.mute) return;                                    // half-dead link: connected, never answers
    if (!ws.auth) {
      if (m.type === 'auth' && m.access_token === TOKEN) { ws.auth = true; ws.json({ type: 'auth_ok', ha_version: '2026.12.0' }); }
      else { ws.json({ type: 'auth_invalid', message: 'Invalid access token or password' }); ws.s.end(); }
      return;
    }
    if (m.type === 'ping') return ws.json({ id: m.id, type: 'pong' });
    if (m.type === 'subscribe_events') { ws.sub = m.id; return ws.json({ id: m.id, type: 'result', success: true, result: null }); }
    if (m.type === 'get_states') {
      return ws.json({ id: m.id, type: 'result', success: true, result: STATES().map((s) => (s.entity_id === ENTITY ? { ...s, state: this.state } : s)) });
    }
    if (m.type === 'config/entity_registry/list_for_display') return ws.json({ id: m.id, type: 'result', success: true, result: { entity_categories: {}, entities: [{ ei: 'lock.front_door' }, { ei: 'switch.garden_gate', en: 'Garden gate' }] } });
    if (m.type === 'auth/sign_path') return ws.json({ id: m.id, type: 'result', success: true, result: { path: m.path + (m.path.includes('?') ? '&' : '?') + 'authSig=ok-' + (this.signs = (this.signs || 0) + 1) } });   // new every time, like the real one: a browser may show an old picture for an old address
    if (m.type === 'frigate/reviews/get') {                   // 40 recordings, one every 47 minutes, newest first
      const now = Math.floor(Date.now() / 1000), ids = Object.keys(CAMS), kinds = [['person'], ['car'], ['person', 'dog'], []];
      const all = Array.from({ length: 40 }, (_, i) => { const c = ids[(i * 3) % 5], at = now - 600 - i * 2820, id = `${at}.5-r${i}`;
        return { id, camera: c, start_time: at, end_time: at + 12, thumb_path: `/media/frigate/clips/review/thumb-${c}-${id}.webp`, data: { objects: kinds[i % 4], detections: [`${at}.5-d${i}`] } }; });
      return ws.json({ id: m.id, type: 'result', success: true, result: JSON.stringify(all.filter((x) => m.cameras.includes(x.camera) && (!m.before || x.start_time < m.before)).slice(0, m.limit)) });
    }
    if (m.type === 'call_service') { this.opened.push(`${m.domain}.${m.service} ${m.target.entity_id}`); return ws.json({ id: m.id, type: 'result', success: true, result: null }); }
    this.log.push('UNEXPECTED ' + JSON.stringify(m));
    ws.json({ id: m.id, type: 'result', success: false, error: { code: 'unknown_command' } });
  }
  change(to, from = this.state, entity = ENTITY) {
    if (entity === ENTITY) this.state = to;
    for (const ws of this.clients) {
      if (ws.sub == null) continue;
      ws.json({ id: ws.sub, type: 'event', event: { event_type: 'state_changed', data: { entity_id: entity,
        old_state: from == null ? null : { entity_id: entity, state: from }, new_state: { entity_id: entity, state: to } } } });
    }
  }
  ring() { this.change('off'); this.change('on', 'off'); setTimeout(() => this.change('off', 'on'), 400); }
  drop() { for (const c of this.clients) c.kill(); }
  stop() { this.drop(); this.srv.close(); }
}

// ---- go2rtc
class FakeGo2rtc {
  constructor() { this.cams = {}; this.conns = new Set(); this.children = new Set(); this.hits = []; this.srcs = []; this.noHd = new Set(); this.badOrigin = 0; }
  mode(id) { return this.cams[id] || 'ok'; }
  /** ok | down (camera gone) | frozen (connected, no more data) | nomse (only stills work) */
  set(id, mode) {
    this.cams[id] = mode;
    for (const c of this.conns) {
      if (c.cam !== id) continue;
      if (mode === 'down' || mode === 'nomse') c.kill();
      c.frozen = mode === 'frozen';
    }
  }
  vf(id) {
    const [w, h] = SIZE[id] || [704, 576];
    const k = Object.keys(SIZE).includes(id) ? 11 : 17;
    const font = 'C\\:/Windows/Fonts/consola.ttf';
    const speed = 26 + id.length;
    return `[0:v]scale=768:576[b];[b][1:v]overlay=x='mod(t*${speed}+${id.length * 53},1300)-300':y=0,noise=alls=9:allf=t,scale=${w}:${h},setsar=12/11,`
      + `drawtext=fontfile='${font}':text='%{localtime\\:%d.%m.%Y %H\\\\\\:%M\\\\\\:%S}':x=w-tw-10:y=8:fontsize=${k}:fontcolor=white:borderw=1:bordercolor=black@0.7,format=yuv420p[v]`;
  }
  ff(args) {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.children.add(p);
    p.stderr.on('data', (d) => { this.lastErr = String(d); });
    p.on('exit', () => this.children.delete(p));
    p.on('error', () => this.children.delete(p));
    return p;
  }
  inputs(id, re) {
    const f = path.join(FIX, id + '.jpg'), s = path.join(FIX, 'shadow.png');
    return [...(re ? ['-re'] : []), '-loop', '1', '-framerate', '12', '-i', f, '-loop', '1', '-framerate', '12', '-i', s];
  }
  media(id, kind, res) {
    this.cache = this.cache || {};
    const key = id + kind, type = { mp4: 'video/mp4', gif: 'image/gif', jpg: 'image/jpeg' }[kind], send = (b) => { res.writeHead(200, { 'Content-Type': type, 'Content-Length': b.length }); res.end(b); };
    this.cache[key] = this.cache[key] || new Promise((ok, bad) => {   // made once, also when two windows ask together
      const file = path.join(require('os').tmpdir(), `doorcam-fake-${process.pid}-${key}.${kind}`);
      const p = this.ff([...this.inputs(id, false), '-filter_complex', this.vf(id), '-map', '[v]', ...{ mp4: ['-t', '5', '-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', '+faststart'], gif: ['-t', '2', '-r', '6', '-s', '320x240'], jpg: ['-frames:v', '1'] }[kind], '-y', file]);
      p.on('close', () => fs.readFile(file, (e, b) => { fs.unlink(file, () => {}); e ? bad(e) : ok(b); }));
    });
    this.cache[key].then(send, () => { res.writeHead(500); res.end(); });
  }
  frame(id, res) {
    this.hits.push(id);
    if (!fs.existsSync(path.join(FIX, id + '.jpg'))) { res.writeHead(404); return res.end(); }
    if (this.mode(id) === 'down' || this.mode(id) === 'frozen') { res.writeHead(500); return res.end(); }
    const p = this.ff([...this.inputs(id, false), '-filter_complex', this.vf(id), '-map', '[v]', '-frames:v', '1', '-f', 'mjpeg', '-q:v', '4', 'pipe:1']);
    const out = []; p.stdout.on('data', (d) => out.push(d));
    p.on('close', () => { const b = Buffer.concat(out); if (!b.length) { res.writeHead(500); return res.end(); } res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': b.length }); res.end(b); });
  }
  upgrade(req, socket, src) {
    const o = req.headers.origin;                             // go2rtc: an Origin header must match the Host header
    let host = null; try { host = o && new URL(o).host; } catch { host = 'bad'; }
    if (o !== undefined && host !== req.headers.host) { this.badOrigin++; socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const ws = new Sock(req, socket);
    ws.src = src || ''; ws.cam = ws.src.replace(/_hd$/, '');
    this.srcs.push(ws.src); this.conns.add(ws);
    ws.onclose = () => { this.conns.delete(ws); if (ws.p) ws.p.kill(); };
    ws.onmessage = (t) => { const m = JSON.parse(t); if (m.type === 'mse') this.mse(ws, m.value); };
  }
  mse(ws, codecs) {
    const id = ws.cam;
    if (!fs.existsSync(path.join(FIX, id + '.jpg')) || (this.noHd.has(id) && ws.src !== id)) return ws.json({ type: 'error', value: 'mse: stream not found' });
    if (this.mode(id) !== 'ok') return ws.json({ type: 'error', value: 'mse: streams: dial tcp: i/o timeout' });
    if (!/avc1/.test(codecs || '')) return ws.json({ type: 'error', value: 'mse: codecs not matched' });
    const p = ws.p = this.ff([...this.inputs(id, true), '-filter_complex', this.vf(id), '-map', '[v]', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
      '-profile:v', 'baseline', '-level', '3.0', '-crf', '24', '-g', '24', '-threads', '1', '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof+frag_every_frame', 'pipe:1']);
    ws.json({ type: 'mse', value: 'video/mp4; codecs="avc1.42C01E"' });
    let buf = Buffer.alloc(0), hold = [];
    p.stdout.on('data', (d) => {                              // go2rtc sends: init (ftyp+moov), then one moof+mdat per message
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8) {
        const n = buf.readUInt32BE(0); if (buf.length < n) break;
        const type = buf.toString('latin1', 4, 8); hold.push(buf.subarray(0, n)); buf = buf.subarray(n);
        if (type === 'moov' || type === 'mdat') { if (!ws.frozen && !this.hole) ws.bin(Buffer.concat(hold)); hold = []; }
      }
    });
    p.on('exit', () => ws.kill());
  }
  stop() { for (const c of this.conns) c.kill(); for (const p of this.children) p.kill(); }
}

async function startHouse() {
  const cams = new FakeGo2rtc(), ha = await new FakeHA(cams).start();
  return { ha, cams, token: TOKEN, entity: ENTITY, stop() { ha.stop(); cams.stop(); } };
}

module.exports = { startHouse, TOKEN, ENTITY };

// child-process mode for the demo
if (require.main === module) {
  startHouse().then((h) => {
    const say = (o) => (process.send ? process.send(o) : console.log(JSON.stringify(o)));
    say({ ready: true, ha: h.ha.url, token: TOKEN });
    const quit = () => { h.stop(); process.exit(0); };
    process.on('message', (m) => { if (m === 'ring') h.ha.ring(); if (m === 'quit') quit(); });
    process.on('disconnect', quit);
    process.on('SIGTERM', quit);
    process.on('SIGINT', quit);
    const life = Number(process.env.FAKE_HOUSE_LIFE_S || 0);   // a stand-alone run ends by itself
    if (life) setTimeout(quit, life * 1000);
    const every = Number(process.env.FAKE_HOUSE_RING_AFTER_S || 0);
    if (every) setTimeout(() => h.ha.ring(), every * 1000);
  });
}
