'use strict';
const GAP = 4, SIDE = 236;
let S = null, cams = [], sel = -1, page = new URLSearchParams(location.search).get('page') || 'grid', visible = true, focusI = 0;

// ---- layout: five 4:3 cameras get two large and three small tiles, every other number an even grid; free width shows the last rings
function even(W, H, n, q) {
  let best = null;
  for (let c = 1; c <= n; c++) {
    const r = Math.ceil(n / c), w = Math.min((W - GAP * (c - 1)) / c, ((H - GAP * (r - 1)) / r) * q);
    if (!best || w > best.w) best = { c, r, w, h: w / q };
  }
  return { ...best, W: best.c * best.w + GAP * (best.c - 1), H: best.r * best.h + GAP * (best.r - 1) };
}
function layout(W, H, n, big, q) {
  const R = [];
  if (big < 0 && !(n === 5 && q < 1.42)) {
    let side = 0, g = even(W, H, n, q);
    const s = Math.max(Math.min(W - g.W - GAP, 340), SIDE), h = even(W - s - GAP, H, n, q);
    if (W - g.W >= SIDE * .62 || h.w > g.w * .84) { side = s; g = h; }
    const x0 = (W - g.W - (side ? side + GAP : 0)) / 2, y0 = (H - g.H) / 2;
    for (let i = 0; i < n; i++) R.push([x0 + (i % g.c) * (g.w + GAP), y0 + Math.floor(i / g.c) * (g.h + GAP), g.w, g.h]);
    return { R, side: side && [x0 + g.W + GAP, y0, side, g.H], cols: g.c };
  }
  if (big < 0) {
    const width = (room) => Math.min(room, (H - GAP * 1.83) * 1.6);
    let side = 0, w = width(W);
    if (W - w >= SIDE * .62) { side = Math.max(Math.min(W - w - GAP, 340), SIDE); w = width(W - side - GAP); }
    const a = (w - GAP) / 2, b = (w - 2 * GAP) / 3, h = (a + b) * .75 + GAP;
    const x0 = (W - w - (side ? side + GAP : 0)) / 2, y0 = Math.max(0, (H - h) / 2);
    for (let i = 0; i < n; i++) R.push(i < 2 ? [x0 + i * (a + GAP), y0, a, a * .75] : [x0 + (i - 2) * (b + GAP), y0 + a * .75 + GAP, b, b * .75]);
    return { R, side: side && [x0 + w + GAP, y0, side, h] };
  }
  const sh = Math.min((H - GAP * (n - 1)) / n, W * .2 / q), sw = sh * q;          // strip on the right
  const bw = Math.min(W - sw - GAP * 2, H * q), bh = bw / q;
  const x0 = (W - bw - sw - GAP * 2) / 2, y0 = (H - bh) / 2, sy = (H - n * sh - (n - 1) * GAP) / 2;
  for (let i = 0; i < n; i++) R.push([x0 + bw + GAP * 2, sy + i * (sh + GAP), sw, sh]);
  return { R, bigR: [x0, y0, bw, bh], side: 0 };
}

let big = null, cols = 0;                                               // the enlarged picture mirrors the selected strip camera
function place() {
  const st = $('#stage'), W = st.clientWidth, H = st.clientHeight;
  if (!cams.length) { $('#side').hidden = $('#prev').hidden = $('#next').hidden = true; return; }
  if (!W) return;
  const known = cams.map((c) => c.ratio).filter(Boolean), q = known.length ? (known.filter((x) => x < 1.42).length * 2 > known.length ? 4 / 3 : 16 / 9) : 16 / 9;
  const L = layout(W, H, cams.length, sel, q); cols = L.cols || 0;
  const put = (el, r) => { el.style.left = r[0] + 'px'; el.style.top = r[1] + 'px'; el.style.width = r[2] + 'px'; el.style.height = r[3] + 'px'; };
  cams.forEach((c, i) => {
    put(c.el, L.R[i]);
    c.el.classList.toggle('small', sel >= 0); c.el.classList.toggle('sel', i === sel);
    c.el.setAttribute('aria-label', c.cam.name + (sel < 0 ? ', ' + t('enlarge') : ''));
  });
  big.el.hidden = sel < 0;
  $('#prev').hidden = $('#next').hidden = sel < 0;
  if (sel >= 0) {
    put(big.el, L.bigR);
    const [x, y, w, h] = L.bigR;
    Object.assign($('#prev').style, { left: x + 14 + 'px', top: y + h / 2 - 20 + 'px' });
    Object.assign($('#next').style, { left: x + w - 54 + 'px', top: y + h / 2 - 20 + 'px' });
  }
  $('#side').hidden = !L.side;
  if (L.side) put($('#side'), L.side);
}

function select(i, from) {
  sel = i;
  if (i >= 0) {
    focusI = i;
    const c = cams[i].cam;
    big.stop(); big.use(c);
    // same picture at once: the running small camera lends its last frame until the big one is live
    const v = cams[i].video;
    big.start(S.base);
    if (v.videoWidth) { big.img.src = frameOf(v); big.shape(v.videoWidth, v.videoHeight); big.set('still', 'still'); }
  } else big.stop();
  place(); head();
  if (from && i >= 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {   // only for the mouse, never for keys
    const r = big.el.getBoundingClientRect();
    big.el.animate([{ transformOrigin: '0 0', transform: `translate(${from.left - r.left}px, ${from.top - r.top}px) scale(${from.width / r.width})` }, { transformOrigin: '0 0', transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(.23, 1, .32, 1)' });
  }
}

let camKey = '', sized = false;
function build(list) {
  for (const c of cams) c.stop();
  big?.stop(); sel = -1;
  document.querySelectorAll('#stage .cam').forEach((e) => e.remove());
  cams = list.map((c, i) => {
    const b = document.createElement('button');
    b.addEventListener('click', () => select(sel === i ? -1 : i, sel < 0 ? b.getBoundingClientRect() : null));
    b.addEventListener('focus', () => { focusI = i; });
    $('#stage').append(b);
    const cam = new Cam(b, c);
    cam.onshape = () => place();
    b.insertAdjacentHTML('beforeend', `<span class="grow">${icon('grow')}</span>`);
    return cam;
  });
  if (!list.length) { big = null; place(); return; }
  const d = document.createElement('div');
  $('#stage').append(d);
  big = new Cam(d, list[0]); d.classList.add('big'); d.hidden = true; d.id = 'big';
  d.addEventListener('dblclick', () => select(-1));
  if (!sized) { sized = true; new ResizeObserver(place).observe($('#stage')); }
}

function run() {
  const on = visible && page === 'grid';
  for (const c of cams) on ? c.start(S.base) : c.stop();
  if (sel >= 0) on ? big.start(S.base) : big.stop();
}

function head() {
  const g = page === 'grid';
  $('#back').hidden = g && sel < 0;
  $('#hist').classList.toggle('on', page === 'history'); $('#title').textContent = page === 'history' ? t('history') : !g ? t('settings') : sel >= 0 ? cams[sel].cam.name : t('cameras');
  $('#opts').classList.toggle('on', page === 'settings');
}
function show(p) {
  if (p === 'settings' && !S.settings.signedIn && !S.found && !S.busy) kamera.act('search');
  if (p !== page) document.activeElement?.blur();
  page = p;
  $('#stage').hidden = p !== 'grid'; $('#settings').hidden = p !== 'settings'; $('#history').hidden = p !== 'history';
  if (p === 'history') openHistory(); else closeClip();
  head(); run(); place();
}

// ---- settings
const opt = (v, text) => { const o = document.createElement('option'); o.value = v; o.textContent = text; return o; };
const once = (el, key, f) => { const k = JSON.stringify([key, LANG]); if (el.dataset.key !== k) { el.dataset.key = k; f(el); } };
let useToken = false;
function connView(s) {
  const o = s.settings, f = $('#conn');
  $('#out').hidden = o.signedIn; $('#in').hidden = !o.signedIn;
  $('#who').textContent = o.url;
  if (!f.url.value && o.url) f.url.value = o.url;
  $('#findtext').textContent = s.busy === 'search' ? t('searching') : !s.found ? '' : t(s.found.length ? 'foundOne' : 'foundNone');
  if (s.found?.length === 1 && !f.url.value) f.url.value = s.found[0].url;
  once($('#found'), s.found, (el) => el.replaceChildren(...(s.found || []).map((x) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'pick'; b.innerHTML = '<b></b><small></small>';
    b.firstChild.textContent = x.name; b.lastChild.textContent = x.url; b.onclick = () => { f.url.value = x.url; f.requestSubmit(); }; return b;
  })));
  const wait = s.busy === 'login';
  $('#go').textContent = wait ? t('waiting') : t(useToken ? 'saveToken' : 'signIn'); $('#go').disabled = wait;
  $('#cancel').hidden = !wait; $('#tokbox').hidden = !useToken; $('#usetoken').hidden = useToken || wait;
  $('#signhint').textContent = useToken ? '' : t('signInHint');
}
function homeView(s) {
  const h = s.home, on = s.cat.cameras.length + s.cat.bells.length + s.cat.doors.length > 0;
  $('#empty').hidden = on; $('#homein').hidden = !on;
  if (!on) return;
  once($('#bell'), [s.cat.bells, h.bell], (el) => { el.replaceChildren(opt('', t('none')), ...s.cat.bells.map((b) => opt(b.id, `${b.name}  ·  ${b.id}`))); el.value = h.bell; });
  once($('#camlist'), [s.cat.cameras, h, s.settings.hd], (el) => {
    if (!s.cat.cameras.length) { el.textContent = t('noCams'); return; }
    el.replaceChildren(...s.cat.cameras.map((c) => {
      const d = document.createElement('div'), use = h.cameras.includes(c.id), card = h.cardCams.includes(c.id);
      d.className = 'camrow';
      d.innerHTML = `<label><input type="checkbox"><span></span></label><input class="src" spellcheck="false"><button type="button" class="icon-btn${card ? ' on' : ''}">${icon('bell')}</button>`;
      const [lab, src, bell] = d.children, box = lab.firstChild;
      lab.lastChild.textContent = c.name; lab.title = c.id; box.checked = use; box.dataset.cam = c.id;
      box.onchange = () => kamera.act('home', { cameras: s.cat.cameras.map((x) => x.id).filter((id) => (id === c.id ? box.checked : h.cameras.includes(id))) });
      src.hidden = !c.frigate || !use; src.placeholder = t('auto'); src.title = t('stream'); src.setAttribute('aria-label', t('stream')); src.value = h.streams?.[c.id] || '';
      src.onchange = () => kamera.act('home', { stream: { id: c.id, name: src.value } });
      bell.title = t('onCard'); bell.setAttribute('aria-label', `${t('onCard')}: ${c.name}`); bell.setAttribute('aria-pressed', String(card));
      bell.disabled = !use || (!card && h.cardCams.length >= 3);
      bell.onclick = () => kamera.act('home', { cardCams: card ? h.cardCams.filter((x) => x !== c.id) : [...h.cardCams, c.id] });
      return d;
    }));
  });
  once($('#doorlist'), s.doors, (el) => el.replaceChildren(...s.doors.map((x) => {
    const d = document.createElement('div'); d.className = 'camrow'; d.innerHTML = `<span></span><button type="button" class="icon-btn">${icon('x')}</button>`;
    d.firstChild.textContent = x.name; d.title = x.id; d.lastChild.title = t('remove', x.name); d.lastChild.setAttribute('aria-label', d.lastChild.title);
    d.lastChild.onclick = () => kamera.act('home', { doors: h.doors.filter((y) => y !== x.id) }); return d;
  })));
  once($('#adddoor'), [s.cat.doors, h.doors], (el) => { el.replaceChildren(opt('', t('addDoor')), ...s.cat.doors.filter((x) => !h.doors.includes(x.id)).map((x) => opt(x.id, `${x.name}  ·  ${x.id}`))); el.disabled = h.doors.length >= 4; });
  $('#sw-hd').setAttribute('aria-checked', String(s.settings.hd));
}
let scrKey = '';
function settingsView(s) {
  const o = s.settings;
  connView(s); homeView(s);
  const list = o.displays, cur = o.displayId || list.find((d) => d.primary)?.id;
  const key = JSON.stringify([list, cur, o.corner, o.displayGone]);
  if (key !== scrKey) {                                       // the real arrangement of the monitors; every corner is a button
    scrKey = key;
    const x0 = Math.min(...list.map((d) => d.box.x)), y0 = Math.min(...list.map((d) => d.box.y));
    const w = Math.max(...list.map((d) => d.box.x + d.box.width)) - x0, h = Math.max(...list.map((d) => d.box.y + d.box.height)) - y0;
    const k = Math.min(352 / w, 150 / h, .105);
    const map = $('#map');
    map.style.width = w * k + 'px'; map.style.height = h * k + 'px';
    map.replaceChildren(...list.map((d) => {
      const m = document.createElement('div');
      m.className = 'mon' + (d.id === cur ? ' on' : '');
      Object.assign(m.style, { left: (d.box.x - x0) * k + 'px', top: (d.box.y - y0) * k + 'px', width: d.box.width * k - 6 + 'px', height: d.box.height * k - 4 + 'px' });
      for (const c of ['tl', 'tr', 'bl', 'br']) {
        const b = document.createElement('button'), on = d.id === cur && c === o.corner;
        b.type = 'button'; b.dataset.c = c; b.dataset.d = d.id; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on));
        b.title = t('corner', d.name, t(c)); b.setAttribute('aria-label', b.title);
        b.onclick = async () => { await kamera.act('display', d.id); kamera.act('corner', c); };
        m.append(b);
      }
      return m;
    }));
    const d = list.find((x) => x.id === cur);
    $('#where').textContent = o.displayGone ? t('gone', d.name) : t('corner', d.name + (d.primary ? t('main') : ''), t(o.corner));
  }
  $('#sw-silent').setAttribute('aria-checked', String(s.silent));
  $('#sw-share').setAttribute('aria-checked', String(o.hideShare));
  $('#sw-auto').setAttribute('aria-checked', String(o.autostart));
}

let ringKey = null;
function ringsView(list) {
  const key = list.map((r) => r.at + (r.img ? 'i' : '')).join();
  if (key === ringKey) return;
  ringKey = key;
  $('#none').hidden = list.length > 0; $('#rings').hidden = !list.length;
  $('#rings').replaceChildren(...list.map((r) => {
    const d = document.createElement('div'), at = new Date(r.at);
    d.className = 'ring';
    d.innerHTML = '<div class="shot"></div><div><b class="num"></b><span></span></div>';
    if (r.img) d.firstChild.style.backgroundImage = `url(${r.img})`;
    d.querySelector('b').textContent = at.toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit' });
    d.querySelector('span').textContent = t(r.kind === 'test' ? 'testRing' : 'ring');
    return d;
  }));
}

function render(s) {
  const first = !S, base = S && S.base, key = JSON.stringify(s.cams);
  S = s;
  localize(s.lang); window.SHARP = s.settings.sharp;
  if (key !== camKey) { camKey = key; build(s.cams); if (!first) { run(); head(); place(); } } else if (base !== s.base) run();
  if (first) show(s.settings.signedIn || s.cams.length ? page : 'settings');
  doorButtons($('#doors'), s.doors, s.ready);
  for (const c of big ? [...cams, big] : cams) { const m = s.moving[c.cam.id]; c.el.dataset.move = m ? t(m) : ''; c.el.classList.toggle('moving', !!m && m !== 'motion'); }
  $('#sw-sharp').setAttribute('aria-checked', String(s.settings.sharp)); $('#sw-motion').setAttribute('aria-checked', String(s.settings.motionCard));
  for (const id of ['#ha', '#ha2']) $(id).dataset.level = s.ha.level;
  $('#hatext').textContent = $('#ha2 span').textContent = s.ha.text;
  $('#demo').hidden = !s.demo;
  $('#hint').hidden = !s.hint; $('#hint span').textContent = s.hint;
  $('#hint .btn').hidden = page === 'settings';
  const m = $('#mute');
  swap(m, icon(s.silent ? 'bell-off' : 'bell')); m.classList.toggle('on', s.silent);
  m.title = t(s.silent ? 'soundOff' : 'soundOn'); m.setAttribute('aria-label', m.title); m.setAttribute('aria-pressed', String(s.silent));
  settingsView(s); ringsView(s.rings);
}

// ---- history: what Frigate recorded, as small moving pictures
let items = [], loading = 0;
const watch = new IntersectionObserver((l) => { for (const e of l) if (e.isIntersecting) { watch.unobserve(e.target); e.target.load(); } }, { root: $('#history'), rootMargin: '200px' });
const dayOf = (s) => { const d = new Date(s * 1000), n = new Date(), k = (x) => x.toDateString(), y = new Date(n); y.setDate(n.getDate() - 1);
  return k(d) === k(n) ? t('today') : k(d) === k(y) ? t('yesterday') : d.toLocaleDateString(LANG, { weekday: 'long', day: 'numeric', month: 'long' }); };
function openHistory() {
  const cs = S.cams.filter((c) => c.frigate), v = $('#hcam').value;
  $('#hcam').replaceChildren(opt('', t('allCams')), ...cs.map((c) => opt(c.id, c.name))); $('#hcam').value = cs.some((c) => c.id === v) ? v : '';
  items = []; $('#items').replaceChildren(); more();
}
async function more() {
  const run = ++loading; $('#older').disabled = true;
  let r; try { r = await kamera.act('history', { cam: $('#hcam').value, before: items.length ? items[items.length - 1].at : 0 }); } catch { r = { items: [] }; }
  if (run !== loading) return;
  const add = r.items.filter((x) => !items.some((y) => y.id === x.id));
  for (const x of add) {
    const day = dayOf(x.at), at = new Date(x.at * 1000).toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit' }), name = `${at} · ${x.name}`;
    if (!items.length || dayOf(items[items.length - 1].at) !== day) { const h = document.createElement('h2'); h.textContent = day; $('#items').append(h); }
    items.push(x);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'item'; b.dataset.id = x.id;
    b.innerHTML = `<span class="shot"><img alt="">${icon('play')}</span><b class="num"></b><span class="what"></span>`;
    b.querySelector('b').textContent = name; b.querySelector('.what').textContent = [...new Set(x.what)].map((w) => t(w)).join(', ') || t('motion');
    b.load = async () => { const im = b.querySelector('img'); for (const p of [x.thumb, x.gif]) { const s = p && await kamera.act('sign', p).catch(() => ''); if (s) { const n = new Image(); n.onload = () => { im.src = n.src; im.dataset.kind = p === x.gif ? 'gif' : 'thumb'; }; n.src = S.base + s; } } };
    b.onclick = () => openClip(x, `${day}, ${name}`);
    $('#items').append(b); watch.observe(b);
  }
  $('#older').disabled = false; $('#older').hidden = r.items.length < 24;
  $('#hnone').hidden = items.length > 0; $('#hnone').textContent = t(r.none ? 'noFrigate' : 'noHistory');
}
async function openClip(x, text) {
  const v = $('#clip video'), p = $('#clip p'); $('#clip').hidden = false; p.textContent = text;
  const s = x.clip && await kamera.act('sign', x.clip).catch(() => '');
  if (!s) { p.textContent = t('clipGone'); return; }
  v.onerror = () => { if (v.src) p.textContent = t('clipGone'); };
  v.src = S.base + s;
}
function closeClip() { const v = $('#clip video'); v.removeAttribute('src'); v.load(); $('#clip').hidden = true; }
$('#hist').onclick = () => { show(page === 'history' ? 'grid' : 'history'); render(S); };
$('#hcam').onchange = () => { items = []; $('#items').replaceChildren(); more(); };
$('#older').onclick = more;
$('#clip button').onclick = closeClip;
$('#clip').onclick = (e) => { if (e.target.id === 'clip') closeClip(); };
$('#sw-sharp').onclick = () => kamera.act('sharp', !S.settings.sharp);
$('#sw-motion').onclick = () => kamera.act('motionCard', !S.settings.motionCard);

$('#mute').onclick = () => kamera.act('silent', !S.silent);
$('#opts').onclick = () => { show(page === 'settings' ? 'grid' : 'settings'); render(S); };
$('#back').onclick = back;
$('#hint .btn').onclick = () => { show('settings'); render(S); };
$('#prev').onclick = () => step(-1); $('#next').onclick = () => step(1);
$('#sw-silent').onclick = () => kamera.act('silent', !S.silent);
$('#sw-share').onclick = () => kamera.act('hideShare', !S.settings.hideShare);
$('#sw-auto').onclick = () => kamera.act('autostart', !S.settings.autostart);
$('#test').onclick = () => kamera.act('testRing');
$('#conn').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  $('#saved').textContent = '';
  const r = await kamera.act('signIn', { url: f.url.value, token: useToken ? f.token.value : '' });
  document.querySelectorAll('.f').forEach((x) => x.classList.toggle('err', !!r.field && x.dataset.f === r.field));
  $('#saved').textContent = r.text; $('#saved').className = r.ok ? '' : 'bad';
  if (r.ok) f.token.value = '';
};
$('#cancel').onclick = () => kamera.act('cancelLogin');
$('#usetoken').onclick = () => { useToken = true; connView(S); $('#conn').token.focus(); };
$('#signout').onclick = () => kamera.act('signOut');
$('#bell').onchange = (e) => kamera.act('home', { bell: e.target.value });
$('#adddoor').onchange = (e) => { if (e.target.value) kamera.act('home', { doors: [...S.home.doors, e.target.value] }); };
$('#sw-hd').onclick = () => kamera.act('hd', !S.settings.hd);

function step(d) { select((sel + d + cams.length) % cams.length); }
function back() {
  if (!$('#clip').hidden) return closeClip();
  if (page !== 'grid') { show('grid'); render(S); } else if (sel >= 0) { const i = sel; select(-1); cams[i].el.focus({ preventScroll: true }); } else kamera.act('closeGrid');
}
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); return back(); }
  if (page !== 'grid' || !cams.length || e.target.closest?.('#top')) return;
  if (sel >= 0) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); step(1); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); back(); }
    return;
  }
  const d = cols ? { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key] : { ArrowRight: 1, ArrowLeft: -1, ArrowDown: focusI < 2 ? 2 : 0, ArrowUp: focusI >= 2 ? (focusI === 2 ? -2 : focusI === 3 ? -2 : -3) : 0 }[e.key];
  if (d === undefined) return;
  e.preventDefault();
  const on = cams.some((c) => c.el === document.activeElement);
  cams[on ? (focusI + d + cams.length * 2) % cams.length : 0].el.focus();
});
kamera.onState(render);
kamera.onEvent((n, v) => {
  if (n === 'page') { if (v === 'grid' && page === 'grid' && sel >= 0) select(-1); show(v); render(S); }
  if (n === 'visible') { visible = v; run(); }
  if (n === 'wake') { cams.forEach((c) => c.restart()); if (sel >= 0) big.restart(); }
});
kamera.state().then(render);
