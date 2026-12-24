'use strict';
// What of the user's Home Assistant is a camera, a doorbell or a door. No Electron in here.
const BELL = /door_?bell|\bding\b|_ding\b|\bzil|_zil\b|klingel|sonnette|timbre|campanello/i;
const DOOR = /door|gate|garage|lock|kap[iı]|kilit|tür|tor\b|porte|puerta/i;
const NOT_DOOR = /_(detect|motion|recordings|snapshots|audio|review_alerts|review_detections|improve_contrast|identify|tanimlama|restart)$/i;
const STAMP = ['event', 'button', 'input_button'];            // their state is the time of the last press
const domain = (id) => String(id).split('.')[0];
const nameOf = (s) => (s.attributes && s.attributes.friendly_name) || s.entity_id;
const byName = (a, b) => a.name.localeCompare(b.name);

/** Home Assistant puts the device name in front ("Outer door Outer door"). An own name like "Outer door" says enough, "Lock" does not. */
const shortName = (name, own) => (own && /\S\s+\S/.test(own) && DOOR.test(own) ? own : name);

function catalog(states, own = new Map()) {
  const cameras = [], bells = [], doors = [];
  for (const s of states) {
    const d = domain(s.entity_id), a = s.attributes || {}, name = nameOf(s), text = s.entity_id + ' ' + name;
    if (d === 'camera') {
      const frigate = a.client_id && a.camera_name ? { client: a.client_id, name: a.camera_name } : null;   // set by the Frigate integration
      cameras.push({ id: s.entity_id, name, frigate, stream: !!(a.supported_features & 2) });
    }
    if (d === 'binary_sensor' || STAMP.includes(d)) {
      const score = a.device_class === 'doorbell' ? 3 : BELL.test(text) && !/battery|connectivity/.test(a.device_class || '') ? 2 : 0;
      if (score || !['battery', 'connectivity', 'problem', 'update', 'running'].includes(a.device_class)) bells.push({ id: s.entity_id, name, score });
    }
    if (['lock', 'cover', 'switch', 'button', 'input_button', 'script'].includes(d) && !NOT_DOOR.test(s.entity_id)) {
      doors.push({ id: s.entity_id, name: shortName(name, own.get(s.entity_id)), score: d === 'lock' ? 2 : DOOR.test(text) ? 1 : 0 });
    }
  }
  bells.sort((a, b) => b.score - a.score || byName(a, b)); doors.sort((a, b) => b.score - a.score || byName(a, b)); cameras.sort(byName);
  return { cameras, bells, doors };
}

/** First sign-in: a sensible start. Doors are never switched on without the user. */
function suggest(cat) {
  const real = cat.cameras.filter((c) => c.frigate || c.stream), use = (real.length ? real : cat.cameras).slice(0, 9);
  const atDoor = use.filter((c) => DOOR.test(c.id + ' ' + c.name));
  return {
    bell: cat.bells[0] && cat.bells[0].score > 1 ? cat.bells[0].id : '',
    cameras: use.map((c) => c.id),
    cardCams: [...atDoor, ...use.filter((c) => !atDoor.includes(c))].slice(0, 3).map((c) => c.id),
    doors: [],
  };
}

/** Is this state change somebody at the door? */
function isRing(id, o, n) {
  const dead = (s) => !s || s.state === 'unavailable';
  if (dead(o) || dead(n)) return false;
  if (!STAMP.includes(domain(id))) return o.state === 'off' && n.state === 'on';
  if (n.state === 'unknown' || n.state === o.state) return false;
  const a = n.attributes || {};
  return a.device_class !== 'doorbell' || !a.event_type || a.event_type === 'ring';
}

/** The Home Assistant service that opens this door. */
function openCall(id) {
  const [dom, service] = { lock: ['lock', 'unlock'], cover: ['cover', 'open_cover'], switch: ['switch', 'turn_on'], button: ['button', 'press'],
    input_button: ['input_button', 'press'], script: ['script', 'turn_on'] }[domain(id)] || [];
  return dom ? { type: 'call_service', domain: dom, service, target: { entity_id: id } } : null;
}

module.exports = { shortName, catalog, suggest, isRing, openCall };
