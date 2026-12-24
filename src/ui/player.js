'use strict';
/* One live camera, always through Home Assistant.
   Routes, best first: Frigate HD stream -> Frigate standard stream -> Home Assistant HLS -> one still per second.
   A picture counts as "live" only while the decoder really delivers new frames. */

const T = { first: 12000, soft: 3500, hard: 9000, backoff: [1, 2, 4, 8, 15], still: 1000 };
const CODECS = ['avc1.640029', 'avc1.64002A', 'avc1.640033', 'hvc1.1.6.L153.B0'];   // what go2rtc's own player asks for, without audio
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Recorders drop frames. The stream then holds one picture for the length of the hole, and that looks like a freeze.
 *  go2rtc sends one frame per fragment, so the hole can be cut out: the frame gets a normal length and later ones move up. */
class Retimer {
  constructor() { this.scale = 0; this.next = -1; this.norm = 0; this.cut = 0; }
  box(b, type, from = 0, to = b.length) {
    const v = new DataView(b.buffer, b.byteOffset);
    for (let o = from; o + 8 <= to;) {
      const n = v.getUint32(o); if (n < 8) return null;
      if (String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]) === type) return [o + 8, o + n];
      o += n;
    }
    return null;
  }
  path(b, ...types) { let r = [0, b.length]; for (const t of types) { r = this.box(b, t, r[0], r[1]); if (!r) return null; } return r; }
  push(b) {
    const v = new DataView(b.buffer, b.byteOffset);
    const mdhd = this.path(b, 'moov', 'trak', 'mdia', 'mdhd');
    if (mdhd) { this.scale = v.getUint32(mdhd[0] + (b[mdhd[0]] === 1 ? 20 : 12)); return; }
    if (!this.scale) return;
    for (let o = 0; o + 8 <= b.length;) {
      const n = v.getUint32(o); if (n < 8) return;
      if (b[o + 5] === 111 && b[o + 6] === 111 && b[o + 7] === 102) this.frag(b, v, o + 8, o + n);   // 'moof'
      o += n;
    }
  }
  frag(b, v, from, to) {
    const traf = this.box(b, 'traf', from, to);
    if (!traf) return;
    const h = this.box(b, 'tfhd', ...traf), d = this.box(b, 'tfdt', ...traf), r = this.box(b, 'trun', ...traf);
    if (!h || !d || !r) return;
    const hf = v.getUint32(h[0]) & 0xffffff;
    if (!(hf & 8) || v.getUint32(r[0]) & 0x100 || v.getUint32(r[0] + 4) !== 1) return;   // not one frame with a default length: leave it alone
    const at = h[0] + 8 + (hf & 1 ? 8 : 0) + (hf & 2 ? 4 : 0), dur = v.getUint32(at) / this.scale, big = b[d[0]] === 1;
    const time = big ? Number(v.getBigUint64(d[0] + 4)) : v.getUint32(d[0] + 4);
    if (this.next < 0) this.next = time;
    let use = dur;
    if (this.norm && dur > Math.max(.2, this.norm * 3)) { use = this.norm; this.cut += dur - use; } else if (dur > .005) this.norm = this.norm ? this.norm * .9 + dur * .1 : dur;
    const ticks = Math.max(1, Math.round(use * this.scale));
    v.setUint32(at, ticks);
    big ? v.setBigUint64(d[0] + 4, BigInt(this.next)) : v.setUint32(d[0] + 4, this.next);
    this.next += ticks;
  }
}

/** What needs a new connection when it changes. Name, order and sharpening do not. */
const connKey = (c) => JSON.stringify([c.id, c.frigate, c.stream, c.src, c.hd]);

class Cam {
  constructor(el, cam) {
    this.el = el; this.base = ''; this.on = false; this.gen = 0; this.tries = 0;
    el.classList.add('cam');
    el.innerHTML = '<span class="pic"><img alt=""><video muted playsinline disablepictureinpicture></video></span><span class="tag"></span>'
      + '<span class="msg"><span class="spin"></span><span class="t"></span></span><span class="name"></span>';
    this.img = el.querySelector('img'); this.video = el.querySelector('video');
    this.tag = el.querySelector('.tag'); this.msg = el.querySelector('.msg .t');
    this.video.addEventListener('loadedmetadata', () => this.shape(this.video.videoWidth, this.video.videoHeight));
    this.use(cam);
    this.set('wait', '');
  }
  use(cam) {
    this.cam = cam; this.el.dataset.cam = cam.id; this.el.querySelector('.name').textContent = cam.name;
    const f = cam.frigate, r = [];
    if (f) {
      const names = cam.hd ? [`${f.name}_hd`, `${f.name}_main`, `${f.name}_high`, f.name] : [f.name];
      for (const n of cam.src ? [cam.src] : names) r.push({ kind: 'mse', src: n });
    }
    if (cam.stream) r.push({ kind: 'hls' });
    this.routes = r; this.r = 0; this.misses = 0;
  }
  /** Same connection, other settings. */
  adopt(cam) {
    if (cam.sharp !== this.cam.sharp) { this.softAt = 0; this.el.dataset.sharp = 0; }
    this.cam = cam; this.el.querySelector('.name').textContent = cam.name;
  }
  shape(w, h) {
    if (!w || !h) return;
    const pal = w / h > 1.1 && w / h < 1.42;
    this.ratio = pal ? 4 / 3 : w / h;
    this.el.toggleAttribute('data-pal', pal);
    this.onshape?.(this);
  }
  set(state, pic = this.el.dataset.pic) {
    if (this.el.dataset.state === state && this.el.dataset.pic === pic) return;
    this.el.dataset.state = state; this.el.dataset.pic = pic;
    this.tag.textContent = { live: t('live'), still: t('preview'), slow: t('slow') }[state] || '';
    this.msg.textContent = state === 'lost' ? t('reconnecting') : state === 'wait' ? t('loading') : '';
    if (state === 'lost') {
      const s = document.createElement('small');
      s.textContent = this.liveAt ? t('lastPicture', new Date(this.liveAt).toLocaleTimeString(LANG)) : t('noPicture');
      this.msg.append(s);
    }
    this.onset?.();
  }
  start(base) {
    if (this.on && base === this.base) return;
    this.stop();
    if (!base) return;
    this.base = base; this.on = true; this.tries = 0; this.liveAt = 0;
    // coming back within two minutes: the last sharp picture stays until live runs, not a small preview
    if (this.frame && Date.now() - this.frameAt < (window.KEEP_MS ?? 120000)) { this.img.src = this.frame; this.img.dataset.hd = ''; this.set('still', 'still'); }
    else this.still(() => { if (this.el.dataset.state === 'wait') this.set('still', 'still'); });
    this.connect();
  }
  stop() {
    if (this.on && this.el.dataset.state === 'live') { this.frame = frameOf(this.video); this.frameAt = Date.now(); }
    this.on = false; this.close(); clearTimeout(this.retryT); clearTimeout(this.stillT); this.set('wait', ''); this.img.removeAttribute('src');
  }
  restart() { if (this.on) { this.on = false; this.start(this.base); } }

  /** Loads one fresh still; `ok` runs after it is decoded and only if this camera still runs. */
  async still(ok, bad) {
    const g = this.on && this.base, id = this.cam.id;
    let path; try { path = await kamera.act('sign', `/api/camera_proxy/${id}`); } catch { /* not connected */ }
    if (!path) return bad?.();
    const im = new Image();
    const tm = setTimeout(() => { im.src = ''; bad?.(); bad = null; }, 8000);
    im.onload = () => {
      clearTimeout(tm);
      if (!this.on || g !== this.base || id !== this.cam.id) return;
      this.img.src = im.src; delete this.img.dataset.hd;
      if (!this.video.videoWidth) this.shape(im.naturalWidth, im.naturalHeight);
      ok?.();
    };
    im.onerror = () => { clearTimeout(tm); bad?.(); };
    im.src = this.base + path;
  }

  /** A picture at the limit must not change its look every 3 s: only three equal measurements change it, the first one counts at once. */
  level(k) {
    const now = this.el.dataset.sharp;
    this.same = k === this.lastK ? (this.same || 1) + 1 : 1; this.lastK = k;
    if (String(k) !== now && (!this.cam.sharp || !this.measured || this.same >= 3)) this.el.dataset.sharp = k;
    this.measured = this.cam.sharp;
  }

  close() {
    this.gen++;
    clearInterval(this.watch); clearTimeout(this.firstT);
    const ws = this.ws; this.ws = null;
    if (ws) { ws.onmessage = ws.onclose = ws.onerror = ws.onopen = null; try { ws.close(); } catch { /* gone */ } }
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    this.steer = null;
    this.video.onerror = null;
    if (this.video.src) { this.video.removeAttribute('src'); this.video.load(); }
  }

  connect() {
    this.close();
    if (!this.on) return;
    const gen = this.gen, alive = () => this.on && gen === this.gen, v = this.video, route = this.routes[this.r];
    if (!route) return this.lost();                           // a camera that only has pictures
    const fail = (gone) => {
      if (!alive()) return;
      if (gone === true) { this.routes.splice(this.r, 1); if (this.r >= this.routes.length) this.r = 0; return this.connect(); }   // no such stream: next one now
      if (!this.wasLive && ++this.misses >= 2) { this.misses = 0; this.r = (this.r + 1) % this.routes.length; }
      this.lost();
    };
    this.wasLive = false;
    this.firstT = setTimeout(fail, T.first);
    v.playbackRate = 1;
    (route.kind === 'mse' ? this.mse(route.src, alive, fail) : this.viaHls(alive, fail)).catch(() => fail());
    v.onerror = () => { if (v.error) fail(); };
    let frames = v.getVideoPlaybackQuality().totalVideoFrames, at = performance.now();
    this.watch = setInterval(() => {                          // the only place that may say "live"
      this.steer?.();
      const n = v.getVideoPlaybackQuality().totalVideoFrames, now = performance.now();
      if (n < frames) frames = n;
      if (n > frames && v.readyState >= 2) {
        frames = n; at = now; this.liveAt = Date.now(); this.tries = this.misses = 0; this.wasLive = true;
        clearTimeout(this.firstT); clearTimeout(this.stillT);
        this.set('live', 'video');
        if (now - (this.softAt || 0) > 3000) { this.softAt = now; let k = 0; if (this.cam.sharp && v.videoWidth >= 160 && v.videoHeight >= 120) try { k = softness(v); } catch { /* no picture yet */ } this.level(k); }
      } else if (this.wasLive && now - at > T.hard) fail();
      else if (this.wasLive && now - at > T.soft) this.set('wait', 'video');
    }, 250);
  }

  async viaHls(alive, fail) {
    const url = await kamera.act('hls', this.cam.id);
    if (!alive()) return;
    if (!url || !window.Hls) return fail();
    const h = this.hls = new Hls({ pLoader: codecLoader(), enableWorker: false, backBufferLength: 10, maxLiveSyncPlaybackRate: 1.1 });
    h.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) fail(); });
    h.on(Hls.Events.MANIFEST_PARSED, () => this.video.play().catch(() => {}));
    h.loadSource(this.base + url); h.attachMedia(this.video);
  }

  async mse(src, alive, fail) {
    const f = this.cam.frigate, v = this.video;
    const path = await kamera.act('sign', `/api/frigate/${encodeURIComponent(f.client)}/mse/api/ws?src=${encodeURIComponent(src)}`);
    if (!alive()) return;
    if (!path) return fail();
    const ms = new MediaSource(), q = [], fix = this.fix = new Retimer();
    let sb = null, total = 0, last = 0;
    v.src = URL.createObjectURL(ms);
    const ws = this.ws = new WebSocket(this.base.replace(/^http/, 'ws') + path);
    ws.binaryType = 'arraybuffer';
    ws.onerror = ws.onclose = () => fail();
    const open = new Promise((ok) => ms.addEventListener('sourceopen', () => { URL.revokeObjectURL(v.src); ok(); }, { once: true }));
    ws.onopen = async () => {
      await open;
      if (alive()) ws.send(JSON.stringify({ type: 'mse', value: CODECS.filter((c) => MediaSource.isTypeSupported(`video/mp4; codecs="${c}"`)).join() }));
    };
    const pump = () => {
      if (!alive() || !sb || sb.updating || ms.readyState !== 'open') return;
      try {
        if (sb.buffered.length && v.currentTime - sb.buffered.start(0) > 20) { sb.remove(0, v.currentTime - 6); return; }
        if (!q.length) return;
        const all = new Uint8Array(total); let o = 0;
        for (const x of q) { all.set(x, o); o += x.length; }
        q.length = 0; total = 0;
        sb.appendBuffer(all);
      } catch { fail(); }
    };
    // Stay a little behind the camera, so that a pause in the network is not seen. The distance follows the pauses that
    // really happen (this.lag), and it is kept with a small change of speed instead of jumps.
    this.lag = 1.2;
    this.steer = () => {
      const b = sb && v.buffered; if (!b || !b.length) return;
      const end = b.end(b.length - 1), from = b.start(b.length - 1), have = end - v.currentTime;
      if (v.currentTime < from || have > this.lag + 5) v.currentTime = Math.max(from, end - this.lag);
      const rate = clamp(1 + (have - this.lag) * .25, .75, 1.15);
      if (Math.abs(rate - v.playbackRate) > .03) v.playbackRate = rate;
      if (v.paused) v.play().catch(() => {});
      this.lag = Math.max(1.2, this.lag * .9995);
    };
    ws.onmessage = (e) => {
      if (!alive()) return;
      if (typeof e.data === 'string') {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'error') return fail(/not found/i.test(m.value));
        if (m.type === 'mse' && !sb) try { sb = ms.addSourceBuffer(m.value); sb.mode = 'segments'; sb.onupdateend = pump; sb.onerror = () => fail(); } catch { fail(); }
        return;
      }
      const now = performance.now(), b = new Uint8Array(e.data);
      if (last) this.lag = clamp(Math.max(this.lag, (now - last) / 1000 + .4), 1.2, 3);
      last = now;
      try { fix.push(b); } catch { /* unusual file: play it as it is */ }
      q.push(b); total += b.length;
      if (total > 16 << 20) return fail();
      pump();
    };
  }

  /** Live is gone: keep the last picture dark, try stills once per second, and try live again with a growing pause. */
  lost() {
    const v = this.video;
    if (v.videoWidth && this.liveAt) { const f = frameOf(v); if (f) { this.img.src = f; this.img.dataset.hd = ''; } }
    this.close();
    const has = !!this.img.getAttribute('src');
    if (this.el.dataset.state !== 'slow') this.set('lost', has ? 'still' : '');
    const s = T.backoff[Math.min(this.tries++, T.backoff.length - 1)];
    clearTimeout(this.retryT); clearTimeout(this.stillT);
    if (this.routes.length) this.retryT = setTimeout(() => this.connect(), s * 1000 * (.85 + Math.random() * .3));
    const id = this.loopId = (this.loopId || 0) + 1, mine = () => this.on && id === this.loopId && this.el.dataset.state !== 'live';
    const loop = () => this.still(
      () => { if (mine()) { this.set('slow', 'still'); this.stillT = setTimeout(loop, T.still); } },
      () => { if (mine()) { this.set('lost', this.img.getAttribute('src') ? 'still' : ''); this.stillT = setTimeout(loop, 3000); } });
    loop();
  }
}

/** Home Assistant writes the H.264 level without its leading zero (avc1.42e0a instead of avc1.42e00a), and hls.js then refuses small streams. */
const fixCodecs = (s) => s.replace(/\b(avc1\.[0-9a-f]{4})([0-9a-f])(?![0-9a-f])/gi, '$10$2');
function codecLoader() {
  return class extends Hls.DefaultConfig.loader {
    load(ctx, conf, cb) {
      const ok = cb.onSuccess;
      super.load(ctx, conf, { ...cb, onSuccess: (r, ...x) => { if (typeof r.data === 'string') r.data = fixCodecs(r.data); ok(r, ...x); } });
    }
  };
}

function frameOf(v) {
  try {
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0); return c.toDataURL('image/jpeg', .95);
  } catch { return ''; }
}
