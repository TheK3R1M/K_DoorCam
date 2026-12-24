'use strict';
const chime = new Audio('../assets/chime.wav');
chime.preload = 'auto';
window.KEEP_MS = 0;                                           // at the door an old picture would be wrong
let S = null, cams = [], camKey = '', end = 0, wasOpen = false;

function build(list) {
  for (const x of cams) x.stop();
  $('#cams').replaceChildren(); $('#cams').dataset.n = list.length;
  cams = list.map((c, i) => {
    const b = document.createElement('button');
    b.addEventListener('click', () => (S.card.big === i ? kamera.act('largeCard', !S.card.large) : kamera.act('bigCam', i)));
    $('#cams').append(b);
    return new Cam(b, c);
  });
}

function render(s) {
  S = s;
  localize(s.lang);
  const list = s.card.cam ? s.cams.filter((c) => c.id === s.card.cam) : s.cams.filter((c) => c.card), key = list.map(connKey).join();
  if (key !== camKey) { camKey = key; build(list); if (s.card.open) for (const x of cams) x.start(s.base); }
  cams.forEach((x, i) => x.adopt(list[i]));
  doorButtons($('#doors'), s.doors, s.ready);
  const c = s.card, el = $('#card');
  el.style.setProperty('--from', s.settings.corner[1] === 'l' ? '-24px' : '24px');
  if (c.open && !wasOpen) for (const x of cams) x.start(s.base);
  if (!c.open && wasOpen) setTimeout(() => { if (!S.card.open) for (const x of cams) x.stop(); }, 200);
  wasOpen = c.open;
  el.classList.toggle('in', c.open);
  if (!c.open) return;                                        // keep the old text while it fades out
  cams.forEach((x, i) => {
    const big = i === c.big;
    x.el.classList.toggle('big', big); x.el.classList.toggle('small', !big);
    x.el.style.order = big ? 0 : 1 + ((i - c.big + cams.length) % cams.length);
    x.el.setAttribute('aria-label', x.cam.name + (big ? '' : ', ' + t('enlarge')));
  });
  $('#title').textContent = c.kind === 'motion' ? t('motionAt', t('person'), cams[0]?.cam.name) : c.kind === 'test' ? t('testRing') : c.count > 1 ? t('times', c.count) : t('ring');
  swap($('#large'), icon(c.large ? 'shrink' : 'grow'));
  for (const [id, k] of [['#large', c.large ? 'smaller' : 'larger'], ['#hold', c.hold ? 'resume' : 'keep']]) { $(id).title = t(k); $(id).setAttribute('aria-label', t(k)); }
  $('#hold').classList.toggle('on', c.hold);
  end = performance.now() + (c.left ?? 0);
  tick();
}

function tick() {
  if (!S || !S.card.open) return;
  const c = S.card, at = new Date(c.ringAt).toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit' });
  const left = Math.max(0, Math.ceil((end - performance.now()) / 1000 - 0.05));
  const txt = c.hold ? t('noLimit', at) : t('closesIn', at, `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
  if ($('#sub').textContent !== txt) $('#sub').textContent = txt;
  $('#sub').classList.add('num');
  $('#track i').style.transform = `scaleX(${c.hold ? 0 : Math.max(0, Math.min(1, (end - performance.now()) / c.total))})`;
}
setInterval(tick, 100);

$('#hold').addEventListener('click', () => kamera.act('holdCard', !S.card.hold));
$('#large').addEventListener('click', () => kamera.act('largeCard', !S.card.large));
$('#close').addEventListener('click', () => kamera.act('closeCard'));
window.chimePlays = 0;
chime.addEventListener('playing', () => { window.chimePlays++; });
kamera.onState(render);
kamera.onEvent((n) => {
  if (n === 'chime') { chime.currentTime = 0; chime.play().catch(() => {}); }
  if (n === 'wake') cams.forEach((c) => c.restart());
});
kamera.state().then(render);
