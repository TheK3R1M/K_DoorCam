'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, desktopCapturer, session, nativeImage, safeStorage, powerMonitor, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Settings, CORNERS } = require('./settings');
const { HaClient } = require('./ha');
const { CardClock } = require('./card-clock');
const guard = require('./loopback-guard');
const { login, cancelLogin, Session } = require('./auth');
const { discover } = require('./discover');
const { Updates } = require('./updates');
const { catalog, suggest, isRing, openCall } = require('./catalog');
const { pickLang, translate } = require('../strings');

const ROOT = path.join(__dirname, '..', '..');
const ASSETS = path.join(ROOT, 'src', 'assets');
const UI = path.join(ROOT, 'src', 'ui');
const env = process.env;
const DEMO = process.argv.includes('--demo') || env.DOORCAM_DEMO === '1';
const TEST = DEMO && env.DOORCAM_TEST === '1';
const AWAY = (TEST || env.DOORCAM_TOKEN) && env.DOORCAM_QUIET === '1' ? -30000 : 0;   // quiet tests: the windows are real, but far outside of every screen
const HIDDEN = process.argv.includes('--hidden');            // started with Windows: tray only

if (env.DOORCAM_USERDATA) app.setPath('userData', path.resolve(env.DOORCAM_USERDATA));
else if (DEMO) app.setPath('userData', path.join(os.tmpdir(), 'doorcam-demo'));
if (DEMO) {
  guard.lockMainProcess();
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1');
}
app.setAppUserModelId(DEMO ? 'TheK3R1M.DoorCam.Demo' : 'TheK3R1M.DoorCam');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');   // the chime plays without a click
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // a covered window keeps its picture moving

let settings, updates, conn = null, ha, clock, tray, cardWin, gridWin, house, quitting = false;
let demoConf = null, lang = 'en', cat = { cameras: [], bells: [], doors: [] }, busy = '', found = null;
const t = (k, ...a) => translate(lang, k, ...a);
const card = { kind: 'ring', ringAt: 0, count: 0, big: 0, large: false };
const rings = [];                                             // this session only; pictures stay in memory
const stats = { chimes: 0, muted: 0 };

function log(...a) {                                          // short technical log; never addresses with secrets, never the token
  try {
    const f = path.join(app.getPath('userData'), 'doorcam.log');
    if (fs.existsSync(f) && fs.statSync(f).size > 256 * 1024) fs.truncateSync(f, 0);
    fs.appendFileSync(f, new Date().toISOString() + ' ' + a.join(' ') + '\n');
  } catch { /* a full disk must not stop the doorbell */ }
}
process.on('uncaughtException', (e) => log('error', e && e.name, String(e && e.message).slice(0, 200)));
process.on('unhandledRejection', (e) => log('error', e && e.name, String(e && e.message).slice(0, 200)));

// ---- the connection
/** 'home.local:8123' -> 'http://home.local:8123'; anything that is no http(s) address -> ''. */
function cleanUrl(v) {
  let s = String(v || '').trim();
  if (!s) return '';
  if (!/^[a-z]+:\/\//i.test(s)) s = 'http://' + s;
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) && u.hostname ? u.origin : ''; } catch { return ''; }
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
const home = () => settings.data.home || { bell: '', cameras: [], cardCams: [], doors: [], streams: {} };
function connect(url, auth) {
  conn = new Session(url, auth);
  ha.configure(url, conn.ready);
}
function onReady() {                                          // connected: what does this home have?
  cat = catalog(ha.states.values());
  ha.call({ type: 'config/entity_registry/list_for_display' }).then((r) => {   // only for shorter names; without it everything still works
    cat = catalog(ha.states.values(), new Map(r.entities.map((e) => [e.ei, e.en]))); push();
  }).catch(() => {});
  if (!settings.data.home) { settings.set({ home: { ...suggest(cat), streams: {} } }); if (gridWin && !gridWin.isDestroyed()) gridWin.webContents.send('event', 'page', 'settings'); }
  push();
}

// ---- state for the windows (no token in here)
function haStatus() {
  const s = ha.status, b = home().bell && ha.states.get(home().bell);
  if (s === 'ok' && !home().bell) return { level: 'warn', text: t('st_noBell') };
  if (s === 'ok' && (!b || b.state === 'unavailable')) return { level: 'warn', text: t('st_bellOffline') };
  return { level: { ok: 'ok', auth: 'bad', missing: 'bad' }[s] || 'wait', text: t('st_' + s) };
}
function hint() {
  if (ha.status === 'missing') return t('h_setup');
  if (ha.status === 'auth') return t('h_auth');
  if (ha.status === 'retry' && ha.tries >= 2) return t('h_retry', hostOf(conn.base));
  if (ha.status === 'ok') { const x = haStatus(); if (x.level === 'warn') return t(home().bell ? 'h_offline' : 'h_noBell'); }
  return '';
}
const nameOf = (id) => { const s = ha.states.get(id); return (s && s.attributes && s.attributes.friendly_name) || id.split('.')[1].replace(/_/g, ' '); };
function camList() {
  const h = home();
  return h.cameras.map((id) => {
    const c = cat.cameras.find((x) => x.id === id) || { id, name: nameOf(id), frigate: null, stream: false };
    return { ...c, src: (h.streams || {})[id] || '', hd: settings.data.hd, card: h.cardCams.includes(id), sharp: !(h.noSharp || []).includes(id) };
  });
}
/** The chosen monitor; without a choice (or when it is unplugged) a side monitor, so a shared main screen stays clean. */
function pickDisplay() {
  const all = screen.getAllDisplays(), prim = screen.getPrimaryDisplay(), by = (id) => all.find((d) => String(d.id) === id);
  return by(settings.data.displayId)
    || all.filter((d) => d.id !== prim.id).sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)[0] || prim;
}
function displays() {
  const prim = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y).map((d, i) => ({
    id: String(d.id), primary: d.id === prim, box: d.bounds,
    name: (!DEMO && d.label) || t('screen', i + 1), size: `${Math.round(d.size.width * d.scaleFactor)} × ${Math.round(d.size.height * d.scaleFactor)}`,
  }));
}
function state() {
  const list = displays();
  return {
    update: { ...updates.state, auto: settings.data.autoUpdate },
    lang, demo: DEMO, ready: ha.status === 'ok', base: cat.cameras.length ? conn.base : '', cams: camList(), doors: home().doors.map((id) => ({ id, name: (cat.doors.find((x) => x.id === id) || { name: nameOf(id) }).name, label: (home().doorNames || {})[id] || '' })),
    ha: haStatus(), hint: hint(), silent: settings.data.silent, cat, home: home(), busy, found, moving,
    card: { ...card, open: clock.open, hold: clock.hold, left: clock.left(), total: clock.total },
    rings: rings.map((r) => ({ at: r.at, img: r.img, kind: r.kind })),
    settings: {
      url: conn.base, signedIn: conn.ready, hd: settings.data.hd, motionCard: settings.data.motionCard, cardSecs: settings.data.cardSecs, motionSecs: settings.data.motionSecs,
      corner: settings.data.corner, displays: list, displayId: String(pickDisplay().id), displayGone: !!settings.data.displayId && !list.some((d) => d.id === settings.data.displayId),
      autostart: settings.data.autostart, hideShare: settings.data.hideShare,
    },
  };
}
let pushT = null;
function push() {                                             // several changes in one tick -> one message
  if (pushT) return;
  pushT = setImmediate(() => {
    pushT = null;
    if (quitting) return;
    const s = state();
    for (const w of [cardWin, gridWin]) if (w && !w.isDestroyed()) w.webContents.send('state', s);
    paintTray();
  });
}

// ---- windows
const web = { preload: path.join(ROOT, 'src', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false };
function harden(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, d) => { log('window stopped', d.reason); if (!quitting && !win.isDestroyed()) win.reload(); });
  if (TEST || AWAY) win.webContents.setAudioMuted(true);              // the chime runs, the room stays quiet
}

// Screen sharing, recordings and screenshots leave these windows out (Windows: WDA_EXCLUDEFROMCAPTURE); the monitor still
// shows them. Set again around every show, because a hidden window can lose it.
function shield(win) { if (win && !win.isDestroyed()) win.setContentProtection(settings.data.hideShare); }
function shielded(win) {
  shield(win);
  // Measured: the first show drops the protection for about 40 ms. So the window starts fully see-through.
  win.setOpacity(0);
  win.once('show', () => { shield(win); setTimeout(() => { if (!win.isDestroyed()) { shield(win); win.setOpacity(1); } }, 60); });
  for (const ev of ['show', 'restore', 'maximize', 'unmaximize']) win.on(ev, () => shield(win));
}

const PAD = 16, BAR = 68;                                     // transparent border for the shadow; info bar under the picture
function cardBounds() {
  const a = pickDisplay().workArea;
  const w = Math.round(Math.min(card.large ? 1160 : 640, a.width - 40, (a.height - 40 - BAR) * 2));
  const W = w + PAD * 2, H = Math.round(w / 2) + BAR + PAD * 2, c = settings.data.corner, gap = 4;
  return { x: AWAY + (c[1] === 'l' ? a.x + gap : a.x + a.width - W - gap), y: c[0] === 't' ? a.y + gap : a.y + a.height - H - gap, width: W, height: H };
}
function makeCard() {
  cardWin = new BrowserWindow({
    ...cardBounds(), show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, alwaysOnTop: true, title: 'DoorCam – Doorbell', webPreferences: web,
  });
  cardWin.setAlwaysOnTop(true, 'screen-saver');
  harden(cardWin);
  shielded(cardWin);
  cardWin.loadFile(path.join(UI, 'card.html'));
  cardWin.on('close', (e) => { if (!quitting) { e.preventDefault(); clock.close('closed'); } });
}
function showCard() {
  placeCard();
  shield(cardWin);
  cardWin.showInactive();                                     // visible, never active: the game keeps the keyboard
  cardWin.setAlwaysOnTop(true, 'screen-saver');
  // Electron 39 on Windows: a non-focusable transparent window that is shown again with the same size gets no
  // mouse-down any more (only mouse-up), so its buttons were dead from the second ring on. A real size change cures it.
  const b = cardWin.getBounds();
  cardWin.setBounds({ ...b, width: b.width + 1 });
  cardWin.setBounds(b);
}
function placeCard() { if (cardWin && !cardWin.isDestroyed()) cardWin.setBounds(cardBounds()); }

/** Only a user action opens this window, so it may come to the front. A test must never take the keyboard. */
function front(w) { if (TEST || AWAY) w.showInactive(); else { w.show(); w.focus(); } }
function openGrid(page = 'grid') {
  if (gridWin && !gridWin.isDestroyed()) {
    shield(gridWin);
    if (gridWin.isMinimized()) gridWin.restore();
    front(gridWin);
    if (page !== 'keep') gridWin.webContents.send('event', 'page', page);
    return;
  }
  const a = pickDisplay().workArea;
  const h = Math.min(860, a.height - 48), w = Math.min(Math.round((h - 60) * 1.6 + 260), a.width - 48);
  let b = { x: a.x + Math.round((a.width - w) / 2), y: a.y + Math.round((a.height - h) / 2), width: w, height: h };
  const old = settings.data.bounds;
  if (old && screen.getAllDisplays().some((d) => old.x < d.workArea.x + d.workArea.width - 80 && old.x + old.width > d.workArea.x + 80 && old.y >= d.workArea.y - 8 && old.y < d.workArea.y + d.workArea.height - 60)) b = old;
  if (AWAY) b = { ...b, x: b.x + AWAY };
  gridWin = new BrowserWindow({
    ...b, minWidth: 720, minHeight: 520, show: false, backgroundColor: '#0E0F11', title: 'DoorCam', icon: path.join(ASSETS, 'icon.ico'),
    skipTaskbar: !!AWAY, titleBarStyle: 'hidden', titleBarOverlay: { color: '#0E0F11', symbolColor: '#B9BCC4', height: 47 }, webPreferences: web,
  });
  gridWin.removeMenu();
  harden(gridWin);
  shielded(gridWin);
  gridWin.loadFile(path.join(UI, 'grid.html'), { query: { page: page === 'keep' ? 'grid' : page } });
  gridWin.once('ready-to-show', () => { if (gridWin) front(gridWin); });
  const vis = (v) => () => gridWin && !gridWin.isDestroyed() && gridWin.webContents.send('event', 'visible', v);
  gridWin.on('minimize', vis(false)); gridWin.on('restore', vis(true));
  gridWin.on('close', () => { if (!gridWin.isMaximized() && !gridWin.isMinimized()) settings.set({ bounds: gridWin.getBounds() }); });
  gridWin.on('closed', () => { gridWin = null; });
}

/** A path that the windows may load for a short time without knowing the token. */
async function sign(p) {
  if (!/^\/api\/(camera_proxy\/camera\.\w+|frigate\/[\w-]+\/(clips\/review\/[\w.-]+\.webp|notifications\/[\w.-]+\/(review_preview\.gif|[\w-]+\/clip\.mp4))|frigate\/[^/?]+\/mse\/api\/ws\?src=[^&]+)$/.test(String(p))) return '';
  return (await ha.call({ type: 'auth/sign_path', path: p, expires: 120 })).path;
}
async function stillOf(id) {
  const x = await fetch(`${conn.base}/api/camera_proxy/${id}`, { headers: { Authorization: 'Bearer ' + await conn.token() }, signal: AbortSignal.timeout(8000) });
  if (!x.ok) throw new Error('http ' + x.status);
  return 'data:image/jpeg;base64,' + Buffer.from(await x.arrayBuffer()).toString('base64');
}
let doorAt = 0;
async function openDoor(id) {                                 // only doors that the user added; the window asked for a second click before
  const msg = home().doors.includes(id) && openCall(id);
  if (!msg || Date.now() - doorAt < 1500) return false;
  doorAt = Date.now();
  try { await ha.call(msg); log('door', 'sent'); return true; } catch (e) { log('door', 'failed', e.message); return false; }
}

// ---- movement and history, both from Frigate
const moving = {};                                            // camera entity -> 'person' | 'motion' ...
const seenAt = {};
function movement(id, o, n) {
  const m = /^binary_sensor\.(.+)_(motion|person_occupancy|car_occupancy|dog_occupancy|cat_occupancy|bicycle_occupancy|motorcycle_occupancy)$/.exec(id);
  const cam = m && camList().find((c) => c.frigate && c.frigate.name === m[1]);
  if (!cam) return;
  const on = ['person', 'car', 'motorcycle', 'bicycle', 'dog', 'cat', 'motion'].filter((k) => (ha.states.get(`binary_sensor.${m[1]}_${k}${k === 'motion' ? '' : '_occupancy'}`) || {}).state === 'on');
  if (moving[cam.id] !== on[0]) { moving[cam.id] = on[0]; push(); }
  if (m[2] === 'person_occupancy' && o && o.state === 'off' && n && n.state === 'on' && settings.data.motionCard && !clock.open && Date.now() - (seenAt[cam.id] || 0) > 60000) {
    seenAt[cam.id] = Date.now();
    clearTimeout(hideT);
    Object.assign(card, { kind: 'motion', cam: cam.id, ringAt: Date.now(), count: 1, big: 0, large: false });
    clock.ring(settings.data.motionSecs * 1000); showCard(); push();
  }
}
async function history(q) {                                   // newest first; `before` goes back in time
  const cams = camList().filter((c) => c.frigate), one = cams.find((c) => c.id === (q && q.cam)), client = (one || cams[0] || { frigate: {} }).frigate.client;
  if (!client) return { none: true, items: [] };
  const use = (one ? [one] : cams).filter((c) => c.frigate.client === client), msg = { type: 'frigate/reviews/get', instance_id: client, cameras: use.map((c) => c.frigate.name), limit: 24 };
  if (q && q.before) msg.before = Math.floor(q.before);
  let r = await ha.call(msg, 20000);
  if (typeof r === 'string') r = JSON.parse(r);
  return { items: r.map((x) => ({
    id: x.id, at: x.start_time, end: x.end_time, name: (use.find((c) => c.frigate.name === x.camera) || {}).name || x.camera, what: ((x.data && x.data.objects) || []).map((y) => y.replace('-verified', '')),
    thumb: x.thumb_path ? `/api/frigate/${client}/clips/review/${String(x.thumb_path).split('/').pop()}` : '', gif: `/api/frigate/${client}/notifications/${x.id}/review_preview.gif`,
    clip: x.data && x.data.detections && x.data.detections[0] ? `/api/frigate/${client}/notifications/${x.data.detections[0]}/${x.camera}/clip.mp4` : '',
  })) };
}

// ---- the ring
let hideT = null;
function ring(kind = 'ring') {
  const now = Date.now();
  if (clock.open && card.kind === 'motion') clock.close('ring');  // somebody at the door is more important
  const res = clock.ring();
  card.ringAt = now; card.kind = kind; card.cam = '';
  if (res === 'shown') {
    clearTimeout(hideT);
    Object.assign(card, { count: 1, big: 0, large: false });
    showCard();
    if (settings.data.silent) stats.muted++;
    else { stats.chimes++; cardWin.webContents.send('event', 'chime'); }
  } else card.count++;                                        // same rule as the TV: more time, no second chime
  const r = { at: now, kind, img: '' };
  rings.unshift(r); rings.length = Math.min(rings.length, 12);
  const first = camList().find((c) => c.card);
  if (first) stillOf(first.id).then((x) => { r.img = x; push(); }).catch(() => {});
  log(kind, res);
  push();
}

function setSilent(on) { settings.set({ silent: !!on }); push(); }
function setAutostart(on) {
  settings.set({ autostart: !!on });
  if (!DEMO) app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args: app.isPackaged ? ['--hidden'] : [`"${ROOT}"`, '--hidden'] });
  push();
}

async function reachable(url) {
  try { const r = await fetch(url + '/manifest.json', { signal: AbortSignal.timeout(6000) }); return /home assistant/i.test((await r.json()).name); } catch { return false; }
}
/** d = { url, token? }. Without a token the browser opens Home Assistant's login page. */
async function signIn(d) {
  const url = cleanUrl(d && d.url), token = String((d && d.token) || '').trim();
  if (!url) return { ok: false, field: 'url', text: t('badAddress') };
  if (!(await reachable(url))) return { ok: false, field: 'url', text: t('unreachable') };
  let auth = { token };
  if (!token) {
    busy = 'login'; push();
    try { auth = await login(url, (u) => (TEST ? fetch(u) : shell.openExternal(u)), t('loginDone')); } catch (e) { return { ok: false, text: e.message === 'cancelled' ? '' : t('denied') }; } finally { busy = ''; push(); }
  }
  if (!settings.setAuth(token ? { token } : { clientId: auth.clientId, refresh: auth.refresh })) return { ok: false, text: t('noCrypt') };
  if (url !== settings.data.url) settings.set({ home: null });
  settings.set({ url });
  connect(url, auth);
  if (gridWin && !gridWin.isDestroyed() && !TEST) { gridWin.show(); gridWin.focus(); }
  push();
  return { ok: true, text: '' };
}
async function signOut() {
  const old = conn;
  settings.setAuth(null); settings.set({ home: null }); cat = { cameras: [], bells: [], doors: [] };
  connect(settings.data.url, null); push();
  await old.revoke();
}
async function search() {
  if (busy) return;
  busy = 'search'; push();
  try { found = DEMO ? (demoConf.ha ? [{ name: 'Demo home', url: demoConf.ha }] : []) : await discover(); } catch { found = []; }
  if (busy === 'search') busy = '';
  push();
}
function saveHome(p) {
  const h = { ...home() }, ids = (v, list, max, had = []) => [...new Set(v)].filter((x) => list.some((y) => y.id === x) || had.includes(x)).slice(0, max);
  if ('bell' in p) h.bell = cat.bells.some((x) => x.id === p.bell) ? p.bell : '';
  if (p.cameras) h.cameras = ids(p.cameras, cat.cameras, 16, h.cameras);
  if (p.cardCams) h.cardCams = ids(p.cardCams, cat.cameras, 3);
  if (p.doors) h.doors = ids(p.doors, cat.doors, 4);
  if (p.stream) h.streams = { ...h.streams, [p.stream.id]: String(p.stream.name || '').trim().slice(0, 80) };
  if (p.sharp) h.noSharp = [...(h.noSharp || []).filter((x) => x !== p.sharp.id), ...(p.sharp.on ? [] : [p.sharp.id])];
  if (p.doorName) h.doorNames = { ...h.doorNames, [p.doorName.id]: String(p.doorName.text || '').trim().slice(0, 30) };
  h.cardCams = h.cardCams.filter((x) => h.cameras.includes(x));
  settings.set({ home: h }); push();
}

const secs = (key, v) => { const n = Math.round(Number(v)); if (n > 0) settings.set({ [key]: Math.min(3600, Math.max(5, n)) }); push(); return settings.data[key]; };

const ACTIONS = {
  closeCard: () => clock.close('X'),
  holdCard: (on) => clock.setHold(!!on),
  largeCard: (on) => { card.large = !!on; clock.look(); placeCard(); push(); },
  bigCam: (i) => { if (i >= 0 && i < home().cardCams.length) { card.big = i | 0; clock.look(); push(); } },
  closeGrid: () => gridWin && gridWin.close(),
  testRing: () => ring('test'),
  silent: (on) => setSilent(on),
  corner: (c) => { if (CORNERS.includes(c)) { settings.set({ corner: c }); placeCard(); push(); } },
  display: (id) => { settings.set({ displayId: String(id || '') }); placeCard(); push(); },
  autostart: (on) => setAutostart(on),
  hideShare: (on) => { settings.set({ hideShare: !!on }); shield(cardWin); shield(gridWin); push(); },
  cardSecs: (v) => { const n = secs('cardSecs', v); clock.setShow(n * 1000); return n; }, motionSecs: (v) => secs('motionSecs', v),
  history, motionCard: (on) => { settings.set({ motionCard: !!on }); push(); },
  signIn, signOut, search, cancelLogin, sign, openDoor,
  home: (p) => saveHome(p || {}),
  autoUpdate: (on) => { settings.set({ autoUpdate: !!on }); updates.setAuto(on); push(); },
  update: () => ({ available: () => updates.download(), ready: () => updates.install() }[updates.state.status] || (() => updates.check()))(),
  hd: (on) => { settings.set({ hd: !!on }); push(); },
  hls: async (id) => (home().cameras.includes(id) ? (await ha.call({ type: 'camera/stream', entity_id: id })).url : ''),
  retryHa: () => ha.kick(),
};
ipcMain.handle('state', () => state());
ipcMain.handle('act', async (e, name, data) => (Object.hasOwn(ACTIONS, name) ? (await ACTIONS[name](data)) ?? null : null));

// ---- tray
let trayKey = '';
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: t('cameras'), click: () => openGrid() },
    { type: 'separator' },
    { label: t('silent'), type: 'checkbox', checked: settings.data.silent, click: (i) => setSilent(i.checked) },
    { label: t('testRing'), click: () => ring('test') },
    { type: 'separator' },
    ...(updates.state.status === 'ready' ? [{ label: t('installUpdate'), click: () => updates.install() }] : []),
    { label: t('settings'), click: () => openGrid('settings') },
    { label: t('quit'), click: () => app.quit() },
  ]);
}
function paintTray() {
  if (!tray) return;
  const s = haStatus(), icon = settings.data.silent ? 'tray-mute' : s.level === 'ok' ? 'tray' : 'tray-off';
  const key = icon + s.text + (updates.state.status === 'ready');
  if (key === trayKey) return;
  trayKey = key;
  tray.setImage(nativeImage.createFromPath(path.join(ASSETS, icon + '.png')));
  tray.setToolTip(`DoorCam${DEMO ? ' (demo)' : ''} · ${t('bellTip')}: ${s.text}${settings.data.silent ? ' · ' + t('silent') : ''}`);
  tray.setContextMenu(trayMenu());
}

// ---- requests of the windows: only this Home Assistant, and only loopback in the demo
function lockRequests() {
  const rq = session.defaultSession.webRequest;
  rq.onBeforeRequest((d, cb) => {
    if (DEMO && !guard.check(d.url)) return cb({ cancel: true });
    let u; try { u = new URL(d.url); } catch { return cb({ cancel: true }); }
    cb({ cancel: !(/^(file|data|blob|devtools):$/.test(u.protocol) || (conn.base && u.host === hostOf(conn.base))) });
  });
  // go2rtc behind Home Assistant refuses a foreign Origin, and a file:// page has one
  rq.onBeforeSendHeaders({ urls: ['ws://*/*', 'wss://*/*'] }, (d, cb) => { delete d.requestHeaders.Origin; cb({ requestHeaders: d.requestHeaders }); });
  // the HLS player reads with fetch: allow our own page to see the answer
  rq.onHeadersReceived({ urls: ['http://*/api/hls/*', 'https://*/api/hls/*'] }, (d, cb) => cb({ responseHeaders: { ...d.responseHeaders, 'Access-Control-Allow-Origin': ['*'] } }));
}

function startHouse() {                                       // the demo: the fake home runs as a child of the app
  if (env.DOORCAM_DEMO_HA) return Promise.resolve({ ha: env.DOORCAM_DEMO_HA.trim(), token: env.DOORCAM_DEMO_TOKEN });
  return new Promise((ok) => {
    house = spawn(process.execPath, [path.join(ROOT, 'tests', 'fake-house.js')], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...env, ELECTRON_RUN_AS_NODE: '1', FAKE_HOUSE_RING_AFTER_S: '6' } });
    house.on('message', (m) => m.ready && ok(m));
    house.on('exit', () => { house = null; ok({}); });
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => app.whenReady().then(() => settings && openGrid('keep')));
  app.on('window-all-closed', () => {});                      // the tray keeps the app alive
  app.on('before-quit', () => { quitting = true; if (updates) updates.stop(); if (ha) ha.stop(); if (house && house.connected) house.send('quit'); });
  app.whenReady().then(async () => {
    settings = new Settings(app.getPath('userData'), safeStorage);
    lang = pickLang(env.DOORCAM_LANG || app.getPreferredSystemLanguages()[0]);
    updates = new Updates({ version: app.getVersion(), enabled: app.isPackaged && (!DEMO || (TEST && !!env.DOORCAM_UPDATE_URL)), auto: settings.data.autoUpdate, feed: TEST ? env.DOORCAM_UPDATE_URL : '', log });
    updates.on('change', push);
    if (DEMO) demoConf = await startHouse();
    clock = new CardClock({ showMs: (TEST && Number(env.DOORCAM_SHOW_MS)) || settings.data.cardSecs * 1000, lookMs: (TEST && Number(env.DOORCAM_LOOK_MS)) || 30000 });
    ha = new HaClient({ getToken: () => conn.token(), ...(TEST ? { pingMs: 1500, pongMs: 1500, backoff: [0.5, 1, 2] } : {}) });
    // developers: DOORCAM_URL + DOORCAM_TOKEN connect without a sign-in; the demo connects to the fake home
    const dev = demoConf && demoConf.token ? { url: demoConf.ha, token: demoConf.token } : env.DOORCAM_TOKEN ? { url: cleanUrl(env.DOORCAM_URL), token: env.DOORCAM_TOKEN } : null;
    conn = new Session(dev ? dev.url : settings.data.url, dev ? { token: dev.token } : settings.auth);
    lockRequests();
    makeCard();
    tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, 'tray-off.png')));
    tray.on('click', () => openGrid('keep'));
    paintTray();
    clock.on('change', push);
    clock.on('close', (why) => {
      log('card closed', why);
      hideT = setTimeout(() => { if (!clock.open && !cardWin.isDestroyed()) cardWin.hide(); }, 190);   // after the fade-out
    });
    let last = '';
    ha.on('status', (s) => { if (s !== last) log('ha', last = s); push(); });
    ha.on('ready', onReady);
    ha.on('state', (id, o, n) => {
      if (id.startsWith('binary_sensor.')) movement(id, o, n);
      if (id !== home().bell) return;
      push();
      if (isRing(id, o, n)) ring();
    });
    ha.configure(conn.base, conn.ready);
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, () => { placeCard(); push(); });
    const wake = () => { ha.kick(); for (const w of [cardWin, gridWin]) if (w && !w.isDestroyed()) w.webContents.send('event', 'wake'); };
    powerMonitor.on('resume', wake); powerMonitor.on('unlock-screen', () => ha.status !== 'ok' && ha.kick());
    if (!HIDDEN) openGrid();
    if (TEST) {
      global.__doorcam = { app, BrowserWindow, screen, desktopCapturer, pickDisplay, state, ring, openGrid, clock, ha, settings, updates, stats, guard, ACTIONS, trayMenu, rings,
        home, conn: () => conn, cat: () => cat, cardBounds, card: () => cardWin, grid: () => gridWin };
    }
  });
}
