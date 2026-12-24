'use strict';
// Proof that a screen share does not show the app: node tests/share.js  (fake home, real windows, real screen capture)
const assert = require('assert');
const path = require('path');
const { execFile } = require('child_process');
const { startHouse } = require('./fake-house');
const { App, until, sleep } = require('./driver');

const py = (...a) => new Promise((ok, bad) => execFile('python', [path.join(__dirname, 'share.py'), ...a.map(String)], { windowsHide: true },
  (e, out, err) => (e ? bad(new Error(err.slice(-300))) : ok(JSON.parse(out)))));
const diff = (a, b) => a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / a.length;
let n = 0, bad = 0;
async function step(name, f) {
  try { const r = await f(); n++; console.log(`  ok   ${name}${r ? '  [' + r + ']' : ''}`); }
  catch (e) { bad++; console.log(`  FAIL ${name}: ${e.message.split('\n')[0]}`); }
}

(async () => {
  const house = await startHouse(), app = await App.launch({ house });
  // the way Discord, Teams and browsers get the picture of a monitor
  const share = () => app.k(`await (async()=>{const d=K.pickDisplay(),s=await K.desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:d.size.width,height:d.size.height}});
    const t=s.find(x=>x.display_id===String(d.id)).thumbnail,b=K.card().getBounds();
    const c=t.crop({x:b.x-d.bounds.x+16,y:b.y-d.bounds.y+16,width:b.width-32,height:b.height-32}).resize({width:24,height:14}).toBitmap();
    const o=[];for(let i=0;i<c.length;i+=4)o.push((c[i]+c[i+1]+c[i+2])/3);return o})()`);
  const area = await app.k(`(()=>{const b=K.cardBounds(),r=K.screen.dipToScreenRect(null,{x:b.x+16,y:b.y+16,width:b.width-32,height:b.height-32});return [r.x,r.y,r.width,r.height]})()`);
  const shown = () => until('card', () => app.k('K.card().isVisible()'), 4000);
  const gone = () => until('card closed', async () => !(await app.k('K.card().isVisible()')), 4000);

  await step('without a choice the card and the window open on a side screen', async () => {
    const r = await app.k(`(()=>{const p=K.screen.getPrimaryDisplay(),at=b=>K.screen.getDisplayMatching(b).id;return {n:K.screen.getAllDisplays().length,card:at(K.cardBounds())!==p.id,grid:at(K.grid().getBounds())!==p.id}})()`);
    if (r.n > 1) assert.ok(r.card && r.grid, JSON.stringify(r)); return r.n + ' screens';
  });
  await step('5 rings + window open/close: hidden from capture at every moment', async () => {
    const w = py('watch', app.pid, 14); await sleep(500);
    for (let i = 0; i < 5; i++) { house.ha.ring(); await shown(); await sleep(700); if (i % 2) await app.k('K.ACTIONS.largeCard(true)'); await sleep(300); await app.k('K.clock.close()'); await gone(); }
    await app.k('K.grid().minimize()'); await sleep(200); await app.k('K.openGrid()'); await sleep(300); await app.k('K.grid().close()'); await sleep(300); await app.k('K.openGrid()');
    const r = await w; assert.ok(r.samples > 200, 'few samples ' + r.samples); assert.equal(r.open_samples, 0, JSON.stringify(r)); assert.equal(r.titles.length, 2, r.titles.join()); return r.samples + ' samples, 0 exposed';
  });
  await app.k('K.grid()&&K.grid().close()'); await sleep(1000);
  const empty = { shot: await py('probe', ...area), share: await share() };
  const measure = async () => { house.ha.ring(); await shown(); await sleep(1500); const r = { shot: await py('probe', ...area), share: await share() }; await app.k('K.clock.close()'); await gone(); await sleep(300); return r; };
  const on = await measure(); await app.k('K.ACTIONS.hideShare(false)'); const off = await measure(); await app.k('K.ACTIONS.hideShare(true)');
  for (const [k, name] of [['shot', 'screenshot'], ['share', 'screen share']]) {
    await step(`${name}: card absent when hidden, present when not`, async () => {
      const a = diff(on[k], empty[k]), b = diff(off[k], empty[k]); assert.ok(b > 15 && a < b / 5, `hidden ${a.toFixed(1)}, shown ${b.toFixed(1)}`); return `difference to the empty screen: hidden ${a.toFixed(1)}, not hidden ${b.toFixed(1)}`;
    });
  }
  await app.quit(); house.stop();
  console.log(`${bad ? 'FAILED' : 'OK'}: ${n} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('STOPPED', e); process.exit(2); });
