'use strict';
// A real update: installs an older copy under another name, updates it from a folder on this computer, removes it again.
// node tests/update.js   (about 3 minutes, no window on the screen, your installed DoorCam is not touched)
const assert = require('assert');
const fs = require('fs'), os = require('os'), http = require('http'), path = require('path');
const { spawnSync } = require('child_process');
const { startHouse } = require('./fake-house');
const { App, until, sleep, ROOT } = require('./driver');

const NAME = 'DoorCamUpTest', PKG = 'k-doorcam-uptest', OLD = '0.0.1', NEW = '0.0.2';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doorcam-update-')), dir = path.join(process.env.LOCALAPPDATA, 'Programs', PKG), exe = path.join(dir, NAME + '.exe');
const run = (file, args) => { const r = spawnSync(file, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(path.basename(file) + ' ' + r.status + ' ' + (r.stdout + r.stderr).slice(-600)); };
function build(version) {
  const out = path.join(tmp, version);
  run(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'nsis', '--publish', 'never', '-c.appId=TheK3R1M.DoorCam.UpTest', '-c.productName=' + NAME, '-c.extraMetadata.name=' + PKG,
    '-c.extraMetadata.version=' + version, '-c.directories.output=' + out, '-c.nsis.createDesktopShortcut=false', '-c.nsis.createStartMenuShortcut=false']);
  return out;
}
const versionOf = (app) => app.k('K.app.getVersion()');

(async () => {
  let house, app, srv, code = 0;
  try {
    const a = build(OLD), b = build(NEW), hits = [];
    srv = http.createServer((q, r) => { const f = path.join(b, path.basename(new URL(q.url, 'http://x').pathname)); hits.push(path.basename(f)); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Length': fs.statSync(f).size }); fs.createReadStream(f).pipe(r); });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    run(path.join(a, `DoorCam-Setup-${OLD}.exe`), ['/S']); await until('installed', () => fs.existsSync(exe), 60000);
    house = await startHouse(); const feed = `http://127.0.0.1:${srv.address().port}/`, st = () => app.k('K.updates.state'), start = (more = {}) => App.launch({ house, exe, userData: path.join(tmp, 'data'), env: { DOORCAM_UPDATE_URL: feed, DOORCAM_QUIET: '1', ...more } });
    app = await start(); assert.equal(await versionOf(app), OLD);
    await app.k('K.ACTIONS.autoUpdate(false)'); await app.k('K.updates.tick()'); await sleep(500); assert.deepEqual(hits, []); console.log('  ok   switched off: nobody is asked');
    await app.k('K.ACTIONS.update()'); await until('available', async () => (await st()).status === 'available', 15000); await sleep(1500); assert.ok(!hits.some((h) => /exe$/.test(h))); console.log('  ok   check by hand: tells the version, loads nothing');
    await app.k('K.ACTIONS.autoUpdate(true)'); await until('ready', async () => (await st()).status === 'ready', 90000); assert.equal((await st()).next, NEW); console.log('  ok   switched on: loaded in the background, the app still runs');
    await sleep(1000); assert.equal(await versionOf(app), OLD); await app.quit();
    await until('replaced', () => { const f = path.join(dir, 'resources', 'app.asar'); return fs.existsSync(f) && fs.existsSync(exe) && fs.readFileSync(f).includes(`"version": "${NEW}"`); }, 90000, 500); await sleep(3000);
    app = await start(); assert.equal(await versionOf(app), NEW); assert.equal(await app.k('K.settings.data.autoUpdate'), true); console.log('  ok   closing the app installed it, the settings are still there');
    await app.k('K.ACTIONS.update()'); await until('current', async () => (await st()).status === 'current', 15000); console.log('  ok   the new version finds nothing newer');
    srv.close(); srv.closeAllConnections(); await app.k('K.ACTIONS.update()'); await until('error', async () => (await st()).status === 'error', 30000); console.log('  ok   no answer: a message, the app goes on');
    console.log('OK');
  } catch (e) { console.log('FAIL', e.message, app ? app.out.slice(-600) : ''); code = 1; } finally {
    try { if (app) await app.quit(); } catch { /* closed */ }
    if (house) house.stop(); if (srv) srv.close();
    const un = path.join(dir, `Uninstall ${NAME}.exe`); if (fs.existsSync(un)) { spawnSync(un, ['/S'], { windowsHide: true }); await until('removed', () => !fs.existsSync(exe), 60000).catch((e) => console.log(e.message)); }
    await sleep(2000); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); fs.rmSync(path.join(process.env.LOCALAPPDATA, PKG + '-updater'), { recursive: true, force: true });
    console.log('left:', fs.existsSync(dir) ? fs.readdirSync(dir).join() || 'empty folder' : 'nothing'); process.exit(code);
  }
})();
