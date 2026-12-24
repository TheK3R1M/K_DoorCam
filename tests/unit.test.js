'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { catalog, suggest, isRing, openCall } = require('../src/main/catalog');
const { parse, SERVICE } = require('../src/main/discover');
const { CardClock } = require('../src/main/card-clock');
const { TEXT } = require('../src/strings');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s = (x, attributes = {}) => (x == null ? null : { state: x, attributes });

test('a ring of a binary sensor is only off -> on', () => {
  assert.equal(isRing('binary_sensor.a', s('off'), s('on')), true);
  for (const [a, b] of [['unavailable', 'on'], ['unknown', 'on'], ['on', 'on'], [null, 'on'], ['on', 'off'], ['off', 'unavailable'], ['off', null]]) assert.equal(isRing('binary_sensor.a', s(a), s(b)), false, `${a}->${b}`);
});
test('a ring of an event entity is a new time stamp', () => {
  const bell = (e) => ({ device_class: 'doorbell', event_type: e });
  assert.equal(isRing('event.bell', s('unknown'), s('2026-01-01T10:00:00', bell('ring'))), true);
  assert.equal(isRing('event.bell', s('2026-01-01T09:00:00'), s('2026-01-01T10:00:00', bell('ring'))), true);
  assert.equal(isRing('event.bell', s('2026-01-01T09:00:00'), s('2026-01-01T10:00:00', bell('motion'))), false);
  assert.equal(isRing('event.bell', s('unavailable'), s('2026-01-01T09:00:00', bell('ring'))), false, 'coming back online is no ring');
  assert.equal(isRing('event.bell', s('2026-01-01T09:00:00'), s('2026-01-01T09:00:00', bell('ring'))), false);
});
test('finds cameras, doorbell and doors; never switches a door on by itself', () => {
  const E = (entity_id, a = {}) => ({ entity_id, state: 'off', attributes: a });
  const c = catalog([E('camera.front_door', { client_id: 'frigate', camera_name: 'front_door' }), E('camera.printer'), E('camera.pool', { supported_features: 2 }), E('binary_sensor.bell_battery', { device_class: 'battery' }),
    E('event.front', { device_class: 'doorbell' }), E('binary_sensor.kitchen_window'), E('lock.main'), E('switch.garden_gate'), E('switch.front_door_detect'), E('light.x')]);
  assert.deepEqual(c.cameras.map((x) => x.id), ['camera.front_door', 'camera.pool', 'camera.printer']);
  assert.equal(c.bells[0].id, 'event.front'); assert.ok(!c.bells.some((x) => /battery/.test(x.id)));
  assert.deepEqual(c.doors.map((x) => x.id), ['lock.main', 'switch.garden_gate']);
  const g = suggest(c); assert.equal(g.bell, 'event.front'); assert.deepEqual(g.doors, []); assert.deepEqual(g.cameras, ['camera.front_door', 'camera.pool']); assert.equal(g.cardCams[0], 'camera.front_door');
  assert.equal(suggest(catalog([E('binary_sensor.kitchen_window')])).bell, '', 'a random sensor is no doorbell');
});
test('every kind of door gets the right service', () => {
  const f = (id) => { const m = openCall(id); return m && `${m.domain}.${m.service}`; };
  assert.deepEqual(['lock.a', 'switch.a', 'cover.a', 'button.a', 'script.a', 'light.a'].map(f), ['lock.unlock', 'switch.turn_on', 'cover.open_cover', 'button.press', 'script.turn_on', null]);
});
test('reads the network announcement of Home Assistant', () => {
  const name = (n) => Buffer.concat([...n.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
  const rec = (n, type, data) => { const h = Buffer.alloc(10); h.writeUInt16BE(type, 0); h.writeUInt16BE(1, 2); h.writeUInt16BE(data.length, 8); return Buffer.concat([name(n), h, data]); };
  const pkt = (...r) => { const h = Buffer.alloc(12); h.writeUInt16BE(r.length, 6); return Buffer.concat([h, ...r]); };
  const txt = (...l) => Buffer.concat(l.map((x) => Buffer.concat([Buffer.from([Buffer.byteLength(x)]), Buffer.from(x)])));
  const srv = Buffer.concat([Buffer.from([0, 0, 0, 0, 0x1f, 0xbb]), name('ha.local')]);
  assert.deepEqual(parse(pkt(rec('Home.' + SERVICE, 16, txt('location_name=My home', 'internal_url=http://10.0.0.5:8123/')))), [{ name: 'My home', url: 'http://10.0.0.5:8123' }]);
  assert.deepEqual(parse(pkt(rec('Home.' + SERVICE, 33, srv), rec('ha.local', 1, Buffer.from([10, 0, 0, 7])))), [{ name: 'Home', url: 'http://10.0.0.7:8123' }]);
});
test('card clock: time limit, second ring, keep open', async () => {
  const c = new CardClock({ showMs: 200, lookMs: 100 }); let closed = 0; c.on('close', () => closed++);
  assert.equal(c.ring(), 'shown'); await sleep(120); assert.equal(c.ring(), 'extended'); await sleep(130); assert.equal(c.open, true);
  await sleep(130); assert.equal(c.open, false); assert.equal(closed, 1);
  c.ring(); c.setHold(true); await sleep(260); assert.equal(c.open, true); c.close();
  const d = new CardClock(); d.ring(); assert.equal(d.total, 120000); d.close();
});
test('both languages have the same texts', () => assert.deepEqual(Object.keys(TEXT.tr).sort(), Object.keys(TEXT.en).sort()));

test('codec names of Home Assistant are repaired, correct ones stay', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/ui/player.js'), 'utf8');
  const fix = new Function(/const fixCodecs = .*;/.exec(src)[0] + 'return fixCodecs')();
  assert.equal(fix('CODECS="avc1.42e0a"'), 'CODECS="avc1.42e00a"');
  assert.equal(fix('CODECS="avc1.42e0a,mp4a.40.2"'), 'CODECS="avc1.42e00a,mp4a.40.2"');
  for (const s of ['CODECS="avc1.42e01e"', 'CODECS="avc1.640029,mp4a.40.2"', 'CODECS="hvc1.1.6.L153.B0"']) assert.equal(fix(s), s);
});

test('door names: a clear own name wins over device name + own name', () => {
  const { shortName } = require('../src/main/catalog');
  assert.equal(shortName('Gate box Side door', 'Side door'), 'Side door');
  assert.equal(shortName('Front Door Lock', 'Lock'), 'Front Door Lock');
  assert.equal(shortName('Garage', null), 'Garage');
});
