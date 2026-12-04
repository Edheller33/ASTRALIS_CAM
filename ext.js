// ASTRALIS CAM · Capa de extensiones v1 (aditiva, desacoplada: solo usa IDs del DOM existente)
const $ = id => document.getElementById(id), LS = 'astralis.ext.v1';
let S = { guide: 0, timer: 0, burst: 1, level: false, night: false, haptic: true, wake: true };
try { Object.assign(S, JSON.parse(localStorage.getItem(LS) || '{}')); } catch {}
const save = () => { try { localStorage.setItem(LS, JSON.stringify(S)); } catch {} };

// ── Registro de errores (últimos 40) ──
const errs = [];
const logErr = m => { errs.push(new Date().toISOString().slice(11, 19) + ' ' + String(m).slice(0, 200)); if (errs.length > 40) errs.shift(); };
addEventListener('error', e => logErr(e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
addEventListener('unhandledrejection', e => logErr('Promise: ' + ((e.reason && e.reason.message) || e.reason)));

// ── Utilidades ──
let tt;
const toast = (m, act) => {
  const t = $('extToast'); t.textContent = m;
  if (act) { const b = document.createElement('button'); b.type = 'button'; b.textContent = act[0]; b.onclick = act[1]; t.append(b); }
  t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, act ? 8000 : 2500);
};
const buzz = p => { if (S.haptic && navigator.vibrate) navigator.vibrate(p); };
const wait = ms => new Promise(r => setTimeout(r, ms));

// ── Guías de composición (solo visuales; no recortan la captura) ──
const GN = ['Guías: off', 'Tercios', 'Áurea', 'Centro', 'Marco 1:1', 'Marco 16:9', 'Marco 4:5'];
const gc = $('guideCanvas'), gx = gc.getContext('2d');
function drawGuides() {
  const dpr = Math.min(devicePixelRatio || 1, 2), w = innerWidth, h = innerHeight, g = S.guide;
  gc.width = w * dpr; gc.height = h * dpr; gx.setTransform(dpr, 0, 0, dpr, 0, 0); gx.clearRect(0, 0, w, h);
  if (!g) return;
  gx.strokeStyle = 'rgba(255,255,255,.55)'; gx.lineWidth = 1; gx.shadowColor = 'rgba(0,0,0,.8)'; gx.shadowBlur = 2;
  const L = (a, b, c, d) => { gx.beginPath(); gx.moveTo(a, b); gx.lineTo(c, d); gx.stroke(); };
  if (g <= 2) (g === 1 ? [1 / 3, 2 / 3] : [.382, .618]).forEach(k => { L(w * k, 0, w * k, h); L(0, h * k, w, h * k); });
  else if (g === 3) { L(w / 2, 0, w / 2, h); L(0, h / 2, w, h / 2); gx.beginPath(); gx.arc(w / 2, h / 2, Math.min(w, h) * .12, 0, 7); gx.stroke(); }
  else {
    const r = g === 4 ? 1 : g === 5 ? (w > h ? 16 / 9 : 9 / 16) : (w > h ? 5 / 4 : 4 / 5);
    let fw = w, fh = w / r; if (fh > h) { fh = h; fw = h * r; }
    const x = (w - fw) / 2, y = (h - fh) / 2;
    gx.shadowBlur = 0; gx.fillStyle = 'rgba(0,0,0,.45)';
    gx.fillRect(0, 0, w, y); gx.fillRect(0, y + fh, w, h - y - fh); gx.fillRect(0, y, x, fh); gx.fillRect(x + fw, y, w - x - fw, fh);
    gx.strokeRect(x, y, fw, fh);
  }
}

// ── Nivel electrónico + inclinación (acelerómetro filtrado) ──
let ax = 0, ay = 9.8, az = 0;
addEventListener('devicemotion', e => {
  const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
  ax += (a.x - ax) * .2; ay += (a.y - ay) * .2; az += (a.z - az) * .2;
});
function tickLevel() {
  if (!S.level) return;
  const o = (screen.orientation && screen.orientation.angle) || 0;
  const [sx, sy] = o === 90 ? [-ay, ax] : o === 180 ? [-ax, -ay] : o === 270 ? [ay, -ax] : [ax, ay];
  const g = Math.hypot(ax, ay, az) || 1, flat = Math.abs(az) / g > .85;
  const roll = Math.atan2(sx, sy) * 180 / Math.PI, el = Math.asin(Math.max(-1, Math.min(1, -az / g))) * 180 / Math.PI;
  $('extLevelBar').style.transform = 'rotate(' + (flat ? 0 : roll).toFixed(1) + 'deg)';
  $('extLevel').classList.toggle('ok', !flat && Math.abs(roll) < 1);
  $('extLevelTxt').textContent = flat ? 'plano' : 'R ' + roll.toFixed(1) + '° · EL ' + el.toFixed(0) + '°';
  requestAnimationFrame(tickLevel);
}

// ── Temporizador y ráfaga (reutiliza el obturador existente) ──
let seq = null, bypass = false;
const sh = $('btnShutter'), cd = $('extCountdown');
async function run() {
  const id = seq = { c: false };
  try {
    for (let s = S.timer; s > 0; s--) { if (id.c) return; cd.textContent = s; cd.hidden = false; buzz(30); await wait(1000); }
    const lx = $('longExpSelect').value !== '0', n = lx ? 1 : S.burst;
    if (lx && S.burst > 1) toast('Ráfaga desactivada con larga exposición');
    for (let i = 1; i <= n; i++) {
      if (id.c) return;
      cd.textContent = n > 1 ? i + '/' + n : '●'; cd.hidden = false;
      bypass = true; try { sh.click(); } finally { bypass = false; }
      buzz(60); await wait(n > 1 ? 1300 : 200);
    }
  } catch (e) { logErr('shutter-seq ' + e.message); }
  finally { cd.hidden = true; if (seq === id) seq = null; }
}
document.addEventListener('click', e => {
  if (bypass || !(e.target.closest && e.target.closest('#btnShutter'))) return;
  if (seq) { seq.c = true; seq = null; cd.hidden = true; e.stopImmediatePropagation(); e.preventDefault(); toast('Cancelado'); return; }
  if (S.timer || S.burst > 1) { e.stopImmediatePropagation(); e.preventDefault(); run(); } else buzz(40);
}, true);

// ── Pantalla activa (Wake Lock) ──
let wl = null;
async function wake() {
  try {
    if (!S.wake) { if (wl) { await wl.release(); wl = null; } return; }
    if (navigator.wakeLock && document.visibilityState === 'visible' && !wl) { wl = await navigator.wakeLock.request('screen'); wl.onrelease = () => { wl = null; }; }
  } catch (e) { logErr('wakeLock ' + e.message); }
}
document.addEventListener('visibilitychange', wake);
$('cameraVideo').addEventListener('playing', wake);

// ── Pellizco para zoom (delegado en el slider existente) ──
const shell = document.querySelector('.camera-shell'), pt = new Map(); let d0 = 1, z0 = 1;
const dist = () => { const [a, b] = [...pt.values()]; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };
shell.addEventListener('pointerdown', e => {
  if (e.target.closest('button,select,input,label,.controls-dock,.top-bar')) return;
  pt.set(e.pointerId, e); if (pt.size === 2) { d0 = dist() || 1; z0 = +$('zoomRange').value; }
});
shell.addEventListener('pointermove', e => {
  if (!pt.has(e.pointerId)) return; pt.set(e.pointerId, e);
  const r = $('zoomRange'); if (pt.size !== 2 || r.disabled) return;
  r.value = Math.min(+r.max, Math.max(+r.min, z0 * dist() / d0)); r.dispatchEvent(new Event('input', { bubbles: true }));
});
['pointerup', 'pointercancel'].forEach(t => shell.addEventListener(t, e => pt.delete(e.pointerId)));

// ── Diagnóstico ──
let fps = 0, fpsOn = false;
function fpsLoop() { let n = 0, t0 = performance.now(); const f = t => { n++; if (t - t0 >= 1000) { fps = n; n = 0; t0 = t; } if (fpsOn) requestAnimationFrame(f); }; requestAnimationFrame(f); }
async function diag() {
  const v = $('cameraVideo'), tr = v.srcObject && v.srcObject.getVideoTracks && v.srcObject.getVideoTracks()[0], st = tr ? tr.getSettings() : {};
  let est = {}, ks = [], reg = null;
  try { est = await navigator.storage.estimate(); } catch {}
  try { ks = await caches.keys(); } catch {}
  try { reg = await navigator.serviceWorker.getRegistration(); } catch {}
  let per = null; try { per = await navigator.storage.persisted(); } catch {}
  return {
    ua: navigator.userAgent, seguro: isSecureContext, online: navigator.onLine,
    instalada: matchMedia('(display-mode: standalone)').matches,
    soporte: { getUserMedia: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia), ImageCapture: 'ImageCapture' in window, wakeLock: !!navigator.wakeLock, movimiento: 'DeviceMotionEvent' in window, vibracion: !!navigator.vibrate, subtle: !!(self.crypto && crypto.subtle) },
    camara: { w: st.width, h: st.height, fps: st.frameRate, cara: st.facingMode, zoom: st.zoom },
    sw: reg ? { scope: reg.scope, activo: !!reg.active, controla: !!navigator.serviceWorker.controller } : null,
    caches: ks, almacenamientoMB: { uso: +((est.usage || 0) / 1048576).toFixed(1), cuota: Math.round((est.quota || 0) / 1048576) },
    persistente: per, fpsUI: fps, errores: errs
  };
}
const panel = $('extPanel'); let last = '';
async function openPanel() { panel.showModal(); fpsOn = true; fpsLoop(); await wait(1100); refresh(); }
async function refresh() { last = JSON.stringify(await diag(), null, 1); $('extDiag').textContent = last; }
panel.addEventListener('close', () => { fpsOn = false; });
$('extPanelClose').onclick = () => panel.close();
$('extRefresh').onclick = refresh;
$('extCopy').onclick = async () => { try { await navigator.clipboard.writeText(last); toast('Diagnóstico copiado'); } catch { toast('No se pudo copiar'); } };
$('extExport').onclick = () => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([last], { type: 'application/json' }));
  a.download = 'astralis-diagnostico.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
};
$('extPersist').onclick = async () => { try { toast((await navigator.storage.persist()) ? 'Almacenamiento persistente concedido' : 'El navegador no lo concedió'); refresh(); } catch { toast('No disponible'); } };

// ── Instalación y actualización ──
let dip;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); dip = e; $('extInstall').hidden = false; });
$('extInstall').onclick = async () => { if (dip) { dip.prompt(); await dip.userChoice; dip = null; $('extInstall').hidden = true; } };
if (navigator.serviceWorker) navigator.serviceWorker.getRegistration().then(r => {
  if (!r) return;
  const chk = () => { const w = r.waiting; if (w && navigator.serviceWorker.controller) toast('Nueva versión disponible', ['Actualizar', () => { w.postMessage({ type: 'SKIP_WAITING' }); setTimeout(() => location.reload(), 600); }]); };
  chk(); r.addEventListener('updatefound', () => { const n = r.installing; if (n) n.addEventListener('statechange', () => n.state === 'installed' && chk()); });
}).catch(e => logErr('sw ' + e.message));

// ── Interfaz ──
function ui() {
  $('extBtnGuide').textContent = GN[S.guide]; $('extBtnGuide').setAttribute('aria-pressed', S.guide > 0);
  $('extBtnLevel').setAttribute('aria-pressed', S.level); $('extLevel').hidden = !S.level;
  $('extBtnTimer').textContent = S.timer ? '⏱ ' + S.timer + 's' : '⏱ Off'; $('extBtnTimer').setAttribute('aria-pressed', S.timer > 0);
  $('extVeil').hidden = !S.night; $('extNight').checked = S.night; document.body.classList.toggle('ext-night', S.night);
  $('extHaptic').checked = S.haptic; $('extWake').checked = S.wake; $('extBurst').value = String(S.burst);
  drawGuides(); save();
}
$('extBtnGuide').onclick = () => { S.guide = (S.guide + 1) % GN.length; ui(); };
$('extBtnLevel').onclick = () => { S.level = !S.level; ui(); if (S.level) requestAnimationFrame(tickLevel); };
$('extBtnTimer').onclick = () => { S.timer = S.timer === 0 ? 3 : S.timer === 3 ? 10 : 0; ui(); };
$('extBtnPanel').onclick = openPanel;
$('extNight').onchange = e => { S.night = e.target.checked; ui(); };
$('extHaptic').onchange = e => { S.haptic = e.target.checked; ui(); };
$('extWake').onchange = e => { S.wake = e.target.checked; ui(); wake(); };
$('extBurst').onchange = e => { S.burst = +e.target.value; ui(); };
addEventListener('resize', drawGuides); addEventListener('orientationchange', () => setTimeout(drawGuides, 250));
ui(); if (S.level) requestAnimationFrame(tickLevel); wake();
$('extRail').hidden = false;
