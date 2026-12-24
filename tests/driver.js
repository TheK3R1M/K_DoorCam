'use strict';
// Starts the real Electron app against the fake home and drives it through the Node inspector of its main process.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');   // or an installed copy: launch({ exe })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function win(...args) {
  return new Promise((ok, bad) => execFile('python', [path.join(__dirname, 'win.py'), ...args.map(String)], { windowsHide: true }, (e, out, err) => {
    if (e) return bad(new Error('win.py ' + args[0] + ': ' + err.slice(-300)));
    try { ok(out.trim() ? JSON.parse(out) : null); } catch (x) { bad(x); }
  }));
}
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });

async function until(what, f, ms = 8000, gap = 60) {
  const t0 = Date.now(); let last;
  for (;;) {
    try { last = await f(); if (last) return Date.now() - t0; } catch (e) { last = e.message; }
    if (Date.now() - t0 > ms) throw new Error(`timeout (${ms} ms): ${what}; last value: ${JSON.stringify(last)}`);
    await sleep(gap);
  }
}

class App {
  static async launch({ house, env = {}, exe, args = ['--demo'], userData, signedIn = true } = {}) {
    const a = new App();
    a.userData = userData || fs.mkdtempSync(path.join(os.tmpdir(), 'doorcam-test-'));
    const port = await freePort();
    const e = { ...process.env, DOORCAM_TEST: '1', DOORCAM_USERDATA: a.userData, DOORCAM_QUIET: process.argv.includes('--quiet') ? '1' : '', ...env };
    if (house) Object.assign(e, { DOORCAM_DEMO_HA: house.ha.url, DOORCAM_DEMO_TOKEN: signedIn ? house.token : '' });
    delete e.ELECTRON_RUN_AS_NODE; e.DOORCAM_LANG = e.DOORCAM_LANG || 'en';
    a.p = spawn(exe || EXE, [`--inspect=127.0.0.1:${port}`, ...(exe ? [] : [ROOT]), ...args], { env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    a.pid = a.p.pid; a.out = '';
    a.p.stdout.on('data', (d) => { a.out += d; }); a.p.stderr.on('data', (d) => { a.out += d; });
    a.exited = new Promise((r) => a.p.on('exit', r));
    let url;
    await until('inspector', async () => { url = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())[0].webSocketDebuggerUrl; return url; }, 15000);
    a.ws = new WebSocket(url); a.id = 0; a.wait = new Map();
    await new Promise((ok, bad) => { a.ws.onopen = ok; a.ws.onerror = bad; });
    a.ws.onmessage = (m) => { const d = JSON.parse(m.data); const w = a.wait.get(d.id); if (w) { a.wait.delete(d.id); w(d); } };
    await until('app ready', () => a.main('!!global.__doorcam'), 15000);
    return a;
  }
  async main(expression) {
    const id = ++this.id;
    const d = await new Promise((ok) => { this.wait.set(id, ok); this.ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); });
    const x = d.result && d.result.exceptionDetails;
    if (x) throw new Error(((x.exception && x.exception.description) || x.text).split('\n')[0]);
    return d.result.result.value;
  }
  k(expr) { return this.main(`(async()=>{const K=global.__doorcam;return ${expr}})()`); }
  page(which, js) { return this.k(`await K.${which}().webContents.executeJavaScript(${JSON.stringify(js)}, true)`); }
  /** Real input events at the centre of the element; fails when something else covers it. */
  async click(which, sel) {
    const p = await this.page(which, `(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);const h=document.elementFromPoint(x,y);return {x,y,hit:!!h&&(e===h||e.contains(h))}})()`);
    if (!p || !p.hit) throw new Error('cannot click: ' + sel + ' ' + JSON.stringify(p));
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) await this.k(`K.${which}().webContents.sendInputEvent({type:'${type}',x:${p.x},y:${p.y},button:'left',clickCount:1})`);
    await sleep(60);
  }
  async drag(which, from, to) {
    const at = (s) => this.page(which, `(()=>{const r=document.querySelector(${JSON.stringify(s)}).getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`), a = await at(from), b = await at(to);
    const send = (type, p) => this.k(`K.${which}().webContents.sendInputEvent({type:'${type}',x:${p.x},y:${p.y},button:'left',clickCount:1,modifiers:['leftButtonDown']})`);
    await send('mouseMove', a); await send('mouseDown', a);
    for (let i = 1; i <= 8; i++) { await send('mouseMove', { x: Math.round(a.x + (b.x - a.x) * i / 8), y: Math.round(a.y + (b.y - a.y) * i / 8) }); await sleep(20); }
    await send('mouseUp', b); await sleep(300);
  }
  async key(which, code) { for (const type of ['keyDown', 'keyUp']) await this.k(`K.${which}().webContents.sendInputEvent({type:'${type}',keyCode:'${code}'})`); await sleep(60); }
  async shot(which, file) {
    const b = await this.k(`(await K.${which}().webContents.capturePage()).toPNG().toString('base64')`);
    fs.writeFileSync(file, Buffer.from(b, 'base64'));
  }
  async quit() {
    try { this.k('setTimeout(() => K.app.quit(), 150)').catch(() => {}); await sleep(80); this.ws.close(); } catch { /* closing */ }   // a connected inspector would keep the process alive
    await Promise.race([this.exited, sleep(5000)]);
    if (this.p.exitCode === null) { this.p.kill(); await Promise.race([this.exited, sleep(2000)]); this.forced = true; }
  }
}

module.exports = { App, win, until, sleep, freePort, ROOT, EXE };
