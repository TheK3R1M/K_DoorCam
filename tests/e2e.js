'use strict';
// The real app against the fake home: sign-in, live pictures, ring, door, bad moments. node tests/e2e.js [--shots] [--quiet]
// --quiet: no window on the screen and no pretend game, so somebody can use the computer meanwhile
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { startHouse } = require('./fake-house');
const { App, win, until, sleep, ROOT } = require('./driver');

const SHOTS = process.argv.includes('--shots'), out = path.join(ROOT, 'docs', 'shots');
const LIVE = `document.querySelectorAll('#stage .cam:not(#big)[data-state=live]').length`;
let n = 0, bad = 0;
async function step(name, f) {
  try { const r = await f(); n++; console.log(`  ok   ${name}${r ? '  [' + r + ']' : ''}`); } catch (e) { bad++; console.log(`  FAIL ${name}: ${e.message.split('\n').slice(0, 4).join(' ')}`); }
}
const shot = async (app, w, name) => { if (SHOTS) { fs.mkdirSync(out, { recursive: true }); await sleep(500); await app.shot(w, path.join(out, name + '.png')); } };

(async () => {
  const house = await startHouse();
  house.cams.noHd.add('stairs');                              // this camera has no HD stream
  let app = await App.launch({ house, signedIn: false, env: { DOORCAM_SHOW_MS: '9000', DOORCAM_LOOK_MS: '2000' } });
  const text = (w, s) => app.page(w, `document.querySelector(${JSON.stringify(s)}).textContent`);
  const live = (x = 5) => until(x + ' live', async () => (await app.page('grid', LIVE)) === x, 25000);
  await step('first start opens the settings and finds the home', async () => {
    await until('found', () => app.page('grid', `!!document.querySelector('.pick')`), 6000); assert.equal(await app.page('grid', `document.querySelector('#stage').hidden`), true); await shot(app, 'grid', '1-connect');
  });
  await step('wrong address: a clear message', async () => {
    await app.page('grid', `document.querySelector('#conn').url.value='not an address'`); await app.click('grid', '#go'); await until('message', async () => /not a valid/.test(await text('grid', '#saved')), 4000);
  });
  await step('one click signs in; doorbell and cameras are found', async () => {
    await app.click('grid', '.pick'); await until('home', () => app.k('!!K.settings.data.home'), 8000);
    const h = await app.k('K.home()'); assert.equal(h.bell, 'binary_sensor.front_doorbell'); assert.equal(h.cameras.length, 5); assert.deepEqual(h.doors, []); assert.equal(house.ha.logins, 1); return h.cardCams.join();
  });
  await step('the sign-in is not stored as plain text', async () => {
    const f = fs.readFileSync(path.join(app.userData, 'settings.json'), 'utf8'); assert.ok(!/refresh-|fake-home-token/.test(f)); assert.ok(JSON.parse(f).authEnc.length > 50);
  });
  await step('a door is added in the settings', async () => {
    for (const id of ['lock.front_door', 'switch.garden_gate']) { await app.page('grid', `(()=>{const e=document.querySelector('#adddoor');e.value='${id}';e.dispatchEvent(new Event('change'))})()`); await until('added', () => app.k(`K.home().doors.includes('${id}')`), 2000); }
    await shot(app, 'grid', '4-settings');
  });
  await step('5 cameras live through Home Assistant, HD first', async () => {
    await app.click('grid', '#back'); const ms = await live(); const s = house.cams.srcs;
    assert.ok(s.includes('front_door_hd') && !s.includes('front_door')); assert.ok(s.includes('stairs'), 'falls back to the standard stream'); assert.equal(house.cams.badOrigin, 0); await sleep(1500); await shot(app, 'grid', '3-cameras'); return ms + ' ms';
  });
  await step('enlarge with the mouse, next with the arrow key, back with Esc', async () => {
    await app.click('grid', '#stage .cam[data-cam="camera.hallway"]'); await until('big live', () => app.page('grid', `document.querySelector('#big').dataset.state==='live'`), 9000);
    const a = await app.page('grid', `document.querySelector('#big').dataset.cam`); await app.key('grid', 'Right'); assert.notEqual(await app.page('grid', `document.querySelector('#big').dataset.cam`), a);
    await app.key('grid', 'Escape'); assert.equal(await app.page('grid', `document.querySelector('#big').hidden`), true);
  });
  const glog = path.join(app.userData, 'game.json');
  const game = SHOTS || process.argv.includes('--quiet') ? null : spawn('python', [path.join(__dirname, 'win.py'), 'game', glog, '40'], { stdio: 'ignore', windowsHide: true });
  let fg;
  if (game) await until('game in front', async () => { fg = await win('fg'); return fg.title === 'Game (test)'; }, 8000).catch((e) => console.log('  note', e.message));
  await step('a ring shows the card, live, without taking the focus', async () => {
    const at = Date.now(); house.ha.ring(); await until('card', () => app.k('K.card().isVisible()'), 3000); const ms = Date.now() - at; assert.ok(ms < 1500, ms + ' ms');
    assert.equal(await app.k('K.card().isFocused()'), false); if (game && fg.title === 'Game (test)') assert.equal((await win('fg')).hwnd, fg.hwnd);
    await until('3 live', () => app.page('card', `document.querySelectorAll('.cam[data-state=live]').length===3`), 7000); await shot(app, 'card', '2-doorbell-card'); return ms + ' ms';
  });
  await step('a double click does not open the door', async () => {
    await app.click('card', '[data-door="lock.front_door"]'); await app.click('card', '[data-door="lock.front_door"]'); await sleep(200); assert.deepEqual(house.ha.opened, []); assert.match(await text('card', '[data-door="lock.front_door"]'), /Sure/);
  });
  await step('a second, separate click opens exactly this door', async () => {
    await sleep(400); await app.click('card', '[data-door="lock.front_door"]'); await until('sent', () => house.ha.opened.length === 1, 2000); assert.deepEqual(house.ha.opened, ['lock.unlock lock.front_door']); await until('shown', async () => /Sent/.test(await text('card', '[data-door="lock.front_door"]')), 1000);
  });
  await step('the question goes away by itself', async () => {
    await app.k('K.clock.setHold(true)'); await app.click('card', '[data-door="switch.garden_gate"]'); await sleep(4300); assert.match(await text('card', '[data-door="switch.garden_gate"]'), /Open/); assert.equal(house.ha.opened.length, 1);
  });
  await step('a door that the user did not add cannot be opened', async () => { assert.equal(await app.k(`await K.ACTIONS.openDoor('switch.front_door_detect')`), false); assert.equal(house.ha.opened.length, 1); });
  await step('the time limit closes the card', async () => { await app.k('K.clock.setHold(false)'); await until('closed', async () => !(await app.k('K.card().isVisible()')), 11000); });
  if (game) game.kill();
  await step('a short pause of the recorder is not seen', async () => {
    const watch = app.page('grid', `(async()=>{const v=document.querySelector('#stage .cam:not(#big) video');let last=0,max=0,on=true;const f=(n)=>{if(!on)return;if(last)max=Math.max(max,n-last);last=n;v.requestVideoFrameCallback(f)};v.requestVideoFrameCallback(f);await new Promise(r=>setTimeout(r,6000));on=false;return Math.round(max)})()`);
    await sleep(1500); house.cams.hole = true; await sleep(900); house.cams.hole = false; const ms = await watch; assert.ok(ms < 450, 'longest still picture ' + ms + ' ms'); return `900 ms missing, longest still picture ${ms} ms`;
  });
  await step('movement: the tile says who, the card opens only when wanted', async () => {
    const see = (x, y) => house.ha.change(x, y, 'binary_sensor.garden_person_occupancy');
    see('on', 'off'); await until('badge', () => app.page('grid', `document.querySelector('#stage .cam[data-cam="camera.garden"]').dataset.move==='Person'`), 2000); assert.equal(await app.k('K.card().isVisible()'), false); see('off', 'on');
    await app.k('K.ACTIONS.motionCard(true)'); see('on', 'off'); await until('card', () => app.k('K.card().isVisible()'), 2000); await until('title', async () => /Person · Garden/.test(await text('card', '#title')), 1500);
    assert.equal(await app.page('card', `document.querySelectorAll('.cam').length`), 1); house.ha.ring(); await until('ring wins', async () => /Doorbell/.test(await text('card', '#title')), 2000); see('off', 'on'); await app.k('(K.ACTIONS.motionCard(false),K.clock.close())');
  });
  await step('enlarging is sharp at once and needs no new connection', async () => {
    await sleep(1200); const n = house.cams.srcs.length; await app.click('grid', '#stage .cam[data-cam="camera.garden"]');   // the ring card of the step before is closed now
    const r = await app.page('grid', `(async()=>{const o=[];for(let i=0;i<20;i++){const b=document.querySelector('#big');o.push([b.dataset.state,b.dataset.pic,b.querySelector('canvas').width].join());await new Promise(r=>setTimeout(r,50))}return [...new Set(o)]})()`);
    assert.equal(r.length, 1); assert.match(r[0], /^live,video,\d{3}/); assert.deepEqual(house.cams.srcs.slice(n), []); await shot(app, 'grid', '6-enlarged');
    const px = `(()=>{const c=document.querySelector('#big canvas');return c.getContext('2d').getImageData(0,0,c.width,40).data.reduce((a,b)=>(a*31+b)|0,0)})()`; const p = await app.page('grid', px); await sleep(400); assert.notEqual(await app.page('grid', px), p, 'the big picture moves'); return r[0];
  });
  await step('sharpening is a choice for each camera', async () => {
    const lv = (id) => app.page('grid', `document.querySelector('#stage .cam:not(#big)[data-cam="camera.${id}"]').dataset.sharp`), n = house.cams.srcs.length;
    await app.click('grid', '.sharpen'); await until('off', () => app.k(`K.home().noSharp.join()==='camera.garden'`), 2000); await until('level 0', async () => (await lv('garden')) === '0', 2000);
    assert.match(await text('grid', '.sharpen'), /off/); assert.equal(await app.page('grid', `document.querySelector('#big').hidden`), false); assert.equal(house.cams.srcs.length, n); await app.key('grid', 'Escape');
  });
  await step('back from the settings: the last sharp picture, not a small preview', async () => {
    await app.click('grid', '#opts'); await sleep(300); await app.click('grid', '#back');
    assert.equal(await app.page('grid', `[...document.querySelectorAll('#stage .cam:not(#big)')].every(e=>e.dataset.state==='live'||e.querySelector('img').hasAttribute('data-hd'))`), true); await live();
  });
  await step('drag a camera to another place; the order stays, nobody reconnects', async () => {
    const order = () => app.k('K.home().cameras'), a = await order(), n = house.cams.srcs.length, q = (i) => `#stage .cam[data-cam="${a[i]}"]`;
    await app.drag('grid', q(4), q(0)); const b = await order(); assert.deepEqual(b, [a[4], a[0], a[1], a[2], a[3]]); assert.equal(await app.page('grid', `document.querySelector('#big').hidden`), true, 'dragging does not enlarge');
    await app.page('grid', `document.querySelector('${q(4)}').focus()`); await app.k(`(()=>{for(const type of ['keyDown','keyUp'])K.grid().webContents.sendInputEvent({type,keyCode:'Right',modifiers:['shift']})})()`);
    await until('key', async () => (await order())[1] === a[4], 2000); assert.equal(house.cams.srcs.length, n); assert.equal(await app.page('grid', LIVE), 5);
    assert.equal(await app.page('grid', `document.querySelector('#camlist input').dataset.cam`), (await order())[0], 'same order in the settings');
  });
  await step('own text on a door button, own time for the card', async () => {
    const put = (s, v) => app.page('grid', `(()=>{const e=document.querySelector('${s}');e.value='${v}';e.dispatchEvent(new Event('change'))})()`), at = () => app.page('grid', `document.querySelector('#cardSecs').value`);
    await put('.doorname', 'Let them in'); await until('text', async () => /^Let them in$/.test(await text('grid', '#doors .door')), 2000);
    if (SHOTS) { await app.click('grid', '#opts'); await app.page('grid', `document.querySelector('#settings').scrollTop=9999`); await shot(app, 'grid', '_settings-end'); await app.click('grid', '#back'); }
    await put('#cardSecs', '45'); await until('45', async () => (await at()) === '45', 2000); house.ha.ring(); await until('card', () => app.k('K.clock.open'), 2000); const left = await app.k('K.clock.left()'); assert.ok(left > 43000 && left <= 45000, String(left)); await app.k('K.clock.close()');
    await put('#cardSecs', '1'); await until('5', async () => (await at()) === '5', 2000); await put('#cardSecs', ''); await until('kept', async () => (await at()) === '5', 2000); await put('.doorname', ''); await until('back', async () => /^Open Front door$/.test(await text('grid', '#doors .door')), 2000);
  });
  await step('updates: the switch stays, a copy that is not installed asks nobody', async () => {
    await app.k('K.ACTIONS.autoUpdate(false)'); assert.equal(await app.k('K.settings.data.autoUpdate'), false); await until('switch', () => app.page('grid', `document.querySelector('#sw-update').getAttribute('aria-checked')==='false' && document.querySelector('#upgo').disabled`), 2000); await app.k('K.ACTIONS.autoUpdate(true)');
  });
  await step('history: moving pictures, older days, one camera, clip', async () => {
    await app.click('grid', '#hist'); const count = () => app.page('grid', `document.querySelectorAll('.item').length`); await until('24', async () => (await count()) === 24, 5000);
    await until('gif', () => app.page('grid', `document.querySelectorAll('.item img[data-kind=gif]').length>=6`), 15000); await shot(app, 'grid', '5-history');
    await app.page('grid', `document.querySelector('#older').click()`); await until('40', async () => (await count()) === 40, 5000); assert.ok(await app.page('grid', `document.querySelectorAll('#items h2').length>=2`));
    await app.page('grid', `(()=>{const e=document.querySelector('#hcam');e.value='camera.garden';e.dispatchEvent(new Event('change'))})()`); await until('8', async () => (await count()) === 8, 5000);
    await app.click('grid', '.item'); await until('clip plays', () => app.page('grid', `document.querySelector('#clip video').currentTime>.3`), 9000); await app.key('grid', 'Escape'); assert.equal(await app.page('grid', `document.querySelector('#clip').hidden`), true); await app.key('grid', 'Escape'); await live();
  });
  await step('broken camera recovers; no video -> pictures', async () => {
    house.cams.set('garden', 'down'); house.cams.set('stairs', 'nomse');
    await until('honest', async () => (await app.page('grid', `[...document.querySelectorAll('#stage .cam:not(#big)')].filter(e=>/garden|stairs/.test(e.dataset.cam)).map(e=>e.dataset.state).sort().join()`)) === 'lost,slow', 15000).finally(() => { house.cams.set('garden', 'ok'); house.cams.set('stairs', 'ok'); });
    await live();
  });
  await step('Home Assistant restarts: everything comes back', async () => {
    house.ha.refuse = true; house.ha.drop(); for (const c of house.cams.conns) c.kill(); await until('retry', () => app.k(`K.ha.status==='retry'`), 3000); await sleep(1500); house.ha.refuse = false;
    await until('ok', () => app.k(`K.ha.status==='ok'`), 6000); await live();
  });
  const dir = app.userData; await app.quit();
  await step('the next start is signed in; a removed login says so', async () => {
    app = await App.launch({ house, signedIn: false, userData: dir }); await until('ok', () => app.k(`K.ha.status==='ok'`), 8000); await live(); await app.quit();
    house.ha.refreshTokens.clear(); app = await App.launch({ house, signedIn: false, userData: dir }); await until('auth', () => app.k(`K.ha.status==='auth'`), 8000); assert.match(await text('grid', '#hint span'), /Sign in again/);
  });
  await step('only this computer was contacted', async () => assert.deepEqual(await app.k('K.guard.seen.blocked'), []));
  await app.quit(); house.stop();
  console.log(`${bad ? 'FAILED' : 'OK'}: ${n} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('STOPPED', e); process.exit(2); });
