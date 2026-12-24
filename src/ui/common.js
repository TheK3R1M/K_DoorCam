'use strict';
const $ = (s) => document.querySelector(s);
let LANG = 'en';
const t = (k, ...a) => translate(LANG, k, ...a);
const ICONS = {
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  'bell-off': '<path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="m2 2 20 20"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  grow: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  shrink: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  pin: '<path d="M12 17v5M9 10.76V5h6v5.76a2 2 0 0 0 1.1 1.8l1.8.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.1-1.78l1.8-.9A2 2 0 0 0 9 10.76ZM8 2h8"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  door: '<path d="M13 4h3a2 2 0 0 1 2 2v14M2 20h3M13 20h9M10 12v.01M13 4.6v16a1 1 0 0 1-1.2 1L5 20V5.6a2 2 0 0 1 1.5-2l4-1A2 2 0 0 1 13 4.6Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  focus: '<circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>',
  play: '<path d="M7 4.5v15l12-7.5Z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  off: '<path d="m2 2 20 20M10.7 6H15a2 2 0 0 1 2 2v2.3l5-3.3v10l-2.4-1.6M17 17a2 2 0 0 1-2 1H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1"/>',
};
const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;
/** New content only when it differs: replacing a button's inside between mouse-down and mouse-up would eat the click. */
const swap = (el, html) => { if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; } };
document.querySelectorAll('[data-i]').forEach((e) => e.insertAdjacentHTML('afterbegin', icon(e.dataset.i)));


/** Texts of the page: data-t = content, data-tl = title + label. */
function localize(lang) {
  if (document.documentElement.dataset.done === lang) return;
  LANG = lang; document.documentElement.lang = lang; document.documentElement.dataset.done = lang;
  document.querySelectorAll('[data-t]').forEach((e) => { e.textContent = t(e.dataset.t); });
  document.querySelectorAll('[data-tl]').forEach((e) => { e.title = t(e.dataset.tl); e.setAttribute('aria-label', e.title); });
}

/** Sharpening: how soft is this picture? 0 = leave it, 1 = a little, 2 = more. Noise counts as detail, so dark noisy pictures stay as they are. */
const probe = document.createElement('canvas'); probe.width = 160; probe.height = 120;
function softness(v) {
  const g = probe.getContext('2d', { willReadFrequently: true });
  g.drawImage(v, (v.videoWidth - 160) / 2, (v.videoHeight - 120) / 2, 160, 120, 0, 0, 160, 120);
  const d = g.getImageData(0, 0, 160, 120).data, y = (i) => d[i * 4 + 1];
  let s = 0, q = 0, n = 0;
  for (let r = 1; r < 119; r++) for (let c = 1; c < 159; c++) { const i = r * 160 + c, l = 4 * y(i) - y(i - 1) - y(i + 1) - y(i - 160) - y(i + 160); s += l; q += l * l; n++; }
  const varL = q / n - (s / n) ** 2;
  return varL < 60 ? 2 : varL < 250 ? 1 : 0;
}
document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${[[1, .35], [2, .8]].map(([n, k]) =>
  `<filter id="sharp${n}" color-interpolation-filters="sRGB" x="0" y="0" width="1" height="1"><feConvolveMatrix order="3" preserveAlpha="true" edgeMode="duplicate" kernelMatrix="0 ${-k} 0 ${-k} ${1 + 4 * k} ${-k} 0 ${-k} 0"/></filter>`).join('')}</svg>`);

/** Door buttons. The first click asks, only a second click within 4 s opens. */
function doorButtons(box, doors, ready) {
  const key = JSON.stringify([doors, ready, LANG]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...doors.map((d) => {
    const b = document.createElement('button');
    let timer, busy = false;
    const name = d.label || t('open', d.name);
    const show = (cls, text, ic) => { b.className = 'btn door ' + cls; swap(b, icon(ic) + '<span></span>'); b.lastChild.textContent = text; };
    const rest = () => { busy = false; delete b.dataset.armed; show('', name, 'door'); };
    b.type = 'button'; b.disabled = !ready; b.dataset.door = d.id; b.title = name;
    b.onclick = async (e) => {
      if (busy || e.detail > 1 && !b.dataset.armed) return;
      clearTimeout(timer);
      if (!b.dataset.armed || performance.now() - b.dataset.armed < 350) {   // a double click is not an answer
        if (!b.dataset.armed) b.dataset.armed = performance.now();
        show('ask', t('sure'), 'door'); timer = setTimeout(rest, 4000); return;
      }
      busy = true; show('', t('opening'), 'door');
      const ok = await kamera.act('openDoor', d.id).catch(() => false);
      show(ok ? 'good' : 'bad', t(ok ? 'opened' : 'failed'), ok ? 'check' : 'x'); timer = setTimeout(rest, 2500);
    };
    rest();
    return b;
  }));
}
