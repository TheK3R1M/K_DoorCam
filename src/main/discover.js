'use strict';
// Finds Home Assistant in the local network: one mDNS question, answers collected for a moment. No dependency.
const dgram = require('dgram');
const os = require('os');

const SERVICE = '_home-assistant._tcp.local';

function question(name) {
  const labels = name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, 12, 0x80, 1])]);   // PTR, unicast answer please
}
function readName(b, o) {
  const out = []; let end = -1;
  for (let hops = 0; hops < 64; hops++) {
    const n = b[o];
    if (n === undefined) throw new Error('short');
    if (n === 0) { if (end < 0) end = o + 1; break; }
    if ((n & 0xc0) === 0xc0) { if (end < 0) end = o + 2; o = ((n & 0x3f) << 8) | b[o + 1]; continue; }
    out.push(b.toString('utf8', o + 1, o + 1 + n)); o += n + 1;
  }
  return [out.join('.'), end];
}
/** One mDNS packet -> [{ name, url }] */
function parse(b) {
  const srv = {}, txt = {}, a = {};
  let o = 12;
  for (let i = b.readUInt16BE(4); i > 0; i--) o = readName(b, o)[1] + 4;
  for (let i = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10); i > 0 && o < b.length; i--) {
    const [name, p] = readName(b, o), type = b.readUInt16BE(p), len = b.readUInt16BE(p + 8), d = p + 10;
    if (type === 1 && len === 4) a[name] = [...b.subarray(d, d + 4)].join('.');
    if (type === 33) srv[name] = { port: b.readUInt16BE(d + 4), host: readName(b, d + 6)[0] };
    if (type === 16) {
      const t = txt[name] = {};
      for (let q = d; q < d + len;) { const n = b[q], s = b.toString('utf8', q + 1, q + 1 + n), k = s.indexOf('='); if (k > 0) t[s.slice(0, k)] = s.slice(k + 1); q += n + 1; }
    }
    o = d + len;
  }
  return Object.keys({ ...srv, ...txt }).filter((n) => n.endsWith(SERVICE)).map((n) => {
    const t = txt[n] || {}, s = srv[n];
    const url = t.internal_url || t.base_url || (s && a[s.host] ? `http://${a[s.host]}:${s.port}` : '');
    return { name: t.location_name || n.slice(0, -SERVICE.length - 1), url: url.replace(/\/+$/, '') };
  }).filter((x) => /^https?:\/\//.test(x.url));
}

async function discover(ms = 2000) {
  const found = new Map(), socks = [];
  const nets = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal);
  for (const n of nets) {
    const s = dgram.createSocket('udp4');
    socks.push(s);
    s.on('error', () => {});
    s.on('message', (m) => { try { for (const x of parse(m)) found.set(x.url, x); } catch { /* not for us */ } });
    s.bind(0, n.address, () => { try { s.setMulticastInterface(n.address); for (const d of [0, 500]) setTimeout(() => { try { s.send(question(SERVICE), 5353, '224.0.0.251'); } catch { /* closed */ } }, d); } catch { /* no multicast here */ } });
  }
  // a Home Assistant that does not announce itself often still has the default name
  const std = 'http://homeassistant.local:8123';
  const probe = fetch(std + '/manifest.json', { signal: AbortSignal.timeout(ms) }).then((r) => r.json()).then((j) => { if (/home assistant/i.test(j.name)) return std; }).catch(() => {});
  await new Promise((r) => setTimeout(r, ms));
  for (const s of socks) try { s.close(); } catch { /* never opened */ }
  const extra = await probe;
  if (!found.size && extra) found.set(extra, { name: 'Home Assistant', url: extra });
  return [...found.values()];
}

module.exports = { discover, parse, question, SERVICE };
