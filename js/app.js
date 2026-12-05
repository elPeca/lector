// Biblioteca, ajustes y copia de seguridad.
import * as db from './db.js';
import { detectType, openDocument, BookError } from './formats.js';
import { Reader, FONT_SIZES, percent } from './reader.js';

const $ = s => document.querySelector(s);
const THEME_COLOR = { paper: '#f7f4ec', sepia: '#efe4ca', night: '#151515' };

/* ---------- Ajustes ---------- */
const settings = { theme: 'paper', bright: 100, warm: 0, font: 'iowan', size: 2, leading: 1, margin: 1, anim: 'paper', spread: '2', sort: 'recent' };
try { Object.assign(settings, JSON.parse(localStorage.getItem('lector-ajustes') || '{}')); } catch {}
const saveSettings = () => { try { localStorage.setItem('lector-ajustes', JSON.stringify(settings)); } catch {} };

function applySettings() {
  document.documentElement.dataset.theme = settings.theme;
  $('meta[name=theme-color]').content = THEME_COLOR[settings.theme];
  $('#dim').style.opacity = (100 - settings.bright) / 100 * .75;
  $('#warm').style.opacity = settings.warm / 100 * .5;
  $('#brightR').value = settings.bright;
  $('#warmR').value = settings.warm;
  for (const seg of document.querySelectorAll('.seg')) {
    for (const b of seg.children) b.classList.toggle('on', String(settings[seg.dataset.key]) === b.dataset.val);
  }
  $('#sizeDots').textContent = FONT_SIZES.map((_, i) => i <= settings.size ? '●' : '○').join('');
  saveSettings();
}

// Textura de papel casi imperceptible, generada una sola vez.
(function grain() {
  const c = document.createElement('canvas'); c.width = c.height = 160;
  const ctx = c.getContext('2d'), image = ctx.createImageData(160, 160);
  for (let i = 0; i < image.data.length; i += 4) {
    const v = Math.random() < .5 ? 0 : 255;
    image.data.set([v, v, v, Math.random() * 7], i);
  }
  ctx.putImageData(image, 0, 0);
  document.documentElement.style.setProperty('--grain', `url(${c.toDataURL()})`);
})();

/* ---------- Avisos ---------- */
let toastTimer;
function toast(message, ms = 2200) {
  const t = $('#toast');
  t.textContent = message; t.classList.add('show');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
const hideToast = () => $('#toast').classList.remove('show');
function notice(message) { $('#dialogText').textContent = message; $('#dialog').hidden = false; }
$('#dialogOk').onclick = () => { $('#dialog').hidden = true; };

/* ---------- Añadir libros ---------- */
async function fingerprint(buf) {
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash, 0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function thumbnail(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url;
    await img.decode();
    const w = 320, h = Math.round(img.height * w / img.width) || 480;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/jpeg', .82);
  } catch { return null; }
  finally { URL.revokeObjectURL(url); }
}

async function importFile(file) {
  const buf = await file.arrayBuffer();
  const id = await fingerprint(buf);
  const existing = await db.getBook(id);
  if (existing && await db.getFile(id)) return 'repeated';
  const type = await detectType(buf, file.name);
  const doc = await openDocument(type, buf, file.name);
  try {
    if (doc.kind === 'flow') await doc.load(0);
    const fallback = file.name.replace(/(\.fb2)?\.[^.]+$/i, '').replace(/_/g, ' ');
    let cover = null;
    try { const blob = await doc.cover(); if (blob) cover = await thumbnail(blob); } catch (e) { console.warn(e); }
    const book = existing
      ? { ...existing, type, cover: existing.cover || cover, hasFile: true }
      : { id, type, fileName: file.name, title: doc.title || fallback, author: doc.author || '', cover, progress: 0, pos: null, added: Date.now(), lastOpened: 0, hasFile: true };
    await db.saveBookWithFile(book, buf);
    return 'added';
  } finally { doc.destroy(); }
}

$('#addBtn').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  navigator.storage?.persist?.().catch(() => {});
  const errors = [];
  let added = 0, repeated = 0;
  for (const [i, file] of files.entries()) {
    toast(`Añadiendo ${i + 1} de ${files.length}…`, 0);
    try { (await importFile(file)) === 'added' ? added++ : repeated++; }
    catch (err) {
      console.error(err);
      const why = err instanceof BookError ? err.message
        : err?.name === 'QuotaExceededError' ? 'No queda espacio libre en el dispositivo.' : 'No se ha podido abrir el archivo.';
      errors.push(`«${file.name}»: ${why}`);
    }
    await renderLibrary();
  }
  hideToast();
  if (errors.length) notice(errors.join('\n\n'));
  else toast(added ? (added === 1 ? 'Libro añadido' : `${added} libros añadidos`) : repeated ? 'Ya estaba en la biblioteca' : 'Listo');
};

/* ---------- Biblioteca ---------- */
const status = b => !b.lastOpened ? 'Nuevo' : b.progress >= 1 ? 'Terminado' : `${percent(b.progress)} % leído`;
const make = (tag, className, content) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (content !== undefined) n.textContent = content;
  return n;
};

function coverOf(b) {
  const cover = make('div', 'cover');
  if (b.cover) { const img = make('img'); img.src = b.cover; img.alt = ''; img.draggable = false; cover.append(img); }
  else { const ph = make('div', 'placeholder'); ph.append(make('b', '', b.title), make('i', '', b.author)); cover.append(ph); }
  return cover;
}

function details(b) {
  const bar = make('div', 'bar'), fill = make('span');
  fill.style.width = (b.lastOpened ? percent(b.progress) : 0) + '%';
  bar.append(fill);
  return [make('div', 't', b.title), make('div', 'a', b.author || b.type.toUpperCase()), bar,
    make('div', 'pct', status(b) + (b.hasFile ? '' : ' · sin archivo aquí'))];
}

function pressable(node, book) {
  let timer, long = false, x = 0, y = 0;
  node.addEventListener('pointerdown', e => {
    long = false; x = e.clientX; y = e.clientY;
    timer = setTimeout(async () => {
      long = true;
      if (confirm(`¿Borrar «${book.title}» de la biblioteca?\nSe borran el libro y por dónde ibas.`)) { await db.deleteBook(book.id); renderLibrary(); }
    }, 650);
  });
  node.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) clearTimeout(timer); });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) node.addEventListener(type, () => clearTimeout(timer));
  node.addEventListener('contextmenu', e => e.preventDefault());
  node.addEventListener('click', () => { if (!long) openBook(book.id); });
}

async function renderLibrary() {
  const books = await db.getAllBooks();
  const recent = (a, b) => (b.lastOpened || b.added) - (a.lastOpened || a.added);
  const compare = new Intl.Collator('es', { sensitivity: 'base', numeric: true }).compare;
  const sorters = { recent, title: (a, b) => compare(a.title, b.title), author: (a, b) => compare(a.author || '￿', b.author || '￿') || compare(a.title, b.title) };

  const last = books.filter(b => b.lastOpened).sort(recent)[0];
  const hero = $('#continue');
  hero.textContent = '';
  hero.hidden = !last;
  if (last) {
    const box = make('div', 'hero'), info = make('div', 'info');
    info.append(...details(last), make('span', 'go', 'Continuar leyendo'));
    box.append(coverOf(last), info);
    pressable(box, last);
    hero.append(make('h2', '', 'Seguir leyendo'), box);
  }

  $('#sortBar').hidden = books.length < 2;
  for (const b of $('#sortBar').querySelectorAll('button')) b.classList.toggle('on', b.dataset.sort === settings.sort);
  const grid = $('#grid');
  const cards = books.sort(sorters[settings.sort] || recent).map(b => {
    const card = make('div', 'card' + (b.hasFile ? '' : ' away'));
    card.append(coverOf(b), ...details(b));
    pressable(card, b);
    return card;
  });
  grid.replaceChildren(...cards);
  $('#empty').hidden = books.length > 0;
}
$('#sortBar').addEventListener('click', e => {
  const key = e.target.dataset.sort;
  if (key) { settings.sort = key; saveSettings(); renderLibrary(); }
});

/* ---------- Lectura ---------- */
let open = null; // { meta, doc }
let opening = false;
let saving = Promise.resolve();

const sheetsOpen = () => !!document.querySelector('.sheet:not([hidden])');
const closeSheets = () => document.querySelectorAll('.sheet').forEach(s => { s.hidden = true; });
function setBar(on) { $('#reader').classList.toggle('ui-on', on); if (!on) closeSheets(); }

const reader = new Reader($('#stage'), {
  onPosition(pos, progress, moved) {
    if (!open) return;
    Object.assign(open.meta, { pos, progress });
    if (moved) open.meta.lastOpened = Date.now();
    // Se guarda en cada paso de página.
    const copy = { ...open.meta };
    saving = saving.then(() => db.putBook(copy)).catch(() => toast('No se ha podido guardar la posición'));
  },
  onCenterTap() { setBar(!$('#reader').classList.contains('ui-on')); },
  onTurn() { setBar(false); },
  isBlocked: sheetsOpen,
  onBlockedTap: closeSheets,
});

async function openBook(id) {
  if (open || opening) return;
  opening = true;
  try {
    const meta = await db.getBook(id);
    if (!meta) return;
    const buf = await db.getFile(id);
    if (!buf) {
      notice(`«${meta.title}» está en tu historial (${status(meta).toLowerCase()}), pero el archivo no está en este dispositivo.\n\nAñádelo con «+ Añadir libro» y se abrirá por donde ibas.`);
      return;
    }
    const slow = setTimeout(() => toast('Abriendo…', 0), 300);
    let doc;
    try {
      doc = await openDocument(meta.type, buf, meta.fileName || meta.title);
      meta.lastOpened = Date.now();
      await db.putBook(meta);
      open = { meta, doc };
      $('#bookTitle').textContent = meta.title;
      $('#library').hidden = true;
      $('#reader').hidden = false;
      document.querySelectorAll('.flow-only').forEach(r => { r.hidden = doc.kind !== 'flow'; });
      $('#tocBtn').hidden = !doc.toc.length;
      setBar(false);
      await reader.open(doc, meta.pos, { ...settings });
      buildToc(doc);
      keepAwake();
    } catch (e) {
      console.error(e);
      if (open) await closeBook(); else doc?.destroy();
      notice(e instanceof BookError ? e.message : 'No se ha podido abrir este libro.');
    } finally { clearTimeout(slow); hideToast(); }
  } finally { opening = false; }
}

async function closeBook() {
  if (!open) return;
  const { doc } = open;
  reader.close();
  open = null;
  setBar(false);
  releaseAwake();
  $('#reader').hidden = true;
  $('#library').hidden = false;
  $('#toc').textContent = '';
  await saving;
  await renderLibrary();
  doc.destroy();
}

function buildToc(doc) {
  $('#toc').replaceChildren(...doc.toc.map(entry => {
    const b = make('button', '', entry.label);
    b.style.paddingLeft = 18 + Math.min(entry.depth, 4) * 18 + 'px';
    b.onclick = async () => {
      setBar(false);
      try { if (await reader.jump(entry) === false) notice('No se encuentra ese capítulo en el libro.'); }
      catch (e) { console.error(e); notice('No se ha podido ir a ese capítulo.'); }
    };
    return b;
  }));
}

$('#backBtn').onclick = closeBook;
function toggleSheet(selector) { const s = $(selector), was = !s.hidden; closeSheets(); s.hidden = was; }
$('#setBtn').onclick = () => toggleSheet('#settings');
$('#tocBtn').onclick = () => toggleSheet('#tocSheet');

let relayoutTimer;
function relayoutSoon(delay = 120) {
  clearTimeout(relayoutTimer);
  relayoutTimer = setTimeout(() => { if (open) reader.relayout({ ...settings }); }, delay);
}
function change(key, value) {
  settings[key] = value;
  applySettings();
  if (open) relayoutSoon();
}
for (const seg of document.querySelectorAll('.seg')) {
  seg.addEventListener('click', e => {
    const value = e.target.dataset.val;
    if (value === undefined) return;
    const key = seg.dataset.key;
    change(key, key === 'leading' || key === 'margin' ? Number(value) : value);
  });
}
$('#smaller').onclick = () => change('size', Math.max(0, settings.size - 1));
$('#bigger').onclick = () => change('size', Math.min(FONT_SIZES.length - 1, settings.size + 1));
$('#brightR').oninput = e => { settings.bright = +e.target.value; applySettings(); };
$('#warmR').oninput = e => { settings.warm = +e.target.value; applySettings(); };

let lastSize = '';
window.addEventListener('resize', () => {
  const size = innerWidth + 'x' + innerHeight;
  if (size !== lastSize) { lastSize = size; relayoutSoon(250); }
});

document.addEventListener('keydown', e => {
  if (!open) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); reader.turn(1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); reader.turn(-1); }
  else if (e.key === 'Escape') closeBook();
});
// Safari: sin zoom con dos dedos mientras se lee.
document.addEventListener('gesturestart', e => e.preventDefault());

/* ---------- Pantalla siempre encendida mientras se lee ---------- */
let wakeLock = null;
async function keepAwake() {
  if (!open || document.hidden || wakeLock || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!open) return lock.release();
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
  } catch {}
}
function releaseAwake() { wakeLock?.release().catch(() => {}); wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });
document.addEventListener('pointerup', keepAwake);

/* ---------- Copia de la biblioteca (para pasarla entre el iPad y el móvil) ---------- */
$('#exportBtn').onclick = async () => {
  const books = (await db.getAllBooks()).map(({ hasFile, ...b }) => b);
  if (!books.length) return notice('Todavía no hay ningún libro que guardar.');
  const name = `biblioteca-lector-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([JSON.stringify({ app: 'lector', version: 1, books })], name, { type: 'application/json' });
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = make('a'); a.href = URL.createObjectURL(file); a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};

$('#importBtn').onclick = () => $('#backupInput').click();
$('#backupInput').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch {}
  if (data?.app !== 'lector' || !Array.isArray(data.books)) return notice('Ese archivo no es una copia de la biblioteca de Lector.');
  let added = 0, updated = 0;
  for (const raw of data.books) {
    if (typeof raw?.id !== 'string' || typeof raw.title !== 'string') continue;
    const incoming = {
      id: raw.id, type: String(raw.type || 'epub'), fileName: String(raw.fileName || ''), title: raw.title, author: String(raw.author || ''),
      cover: typeof raw.cover === 'string' && raw.cover.startsWith('data:image/') ? raw.cover : null,
      progress: Math.min(1, Math.max(0, Number(raw.progress) || 0)),
      pos: raw.pos && Number.isFinite(raw.pos.s) ? { s: raw.pos.s, o: Number(raw.pos.o) || 0 } : null,
      added: Number(raw.added) || Date.now(), lastOpened: Number(raw.lastOpened) || 0,
    };
    const mine = await db.getBook(incoming.id);
    if (!mine) { await db.putBook({ ...incoming, hasFile: false }); added++; }
    else if (incoming.lastOpened > mine.lastOpened) {
      await db.putBook({ ...mine, progress: incoming.progress, pos: incoming.pos, lastOpened: incoming.lastOpened });
      updated++;
    }
  }
  await renderLibrary();
  notice(added || updated ? `Copia cargada.\nLibros nuevos en la lista: ${added}\nLibros con la lectura actualizada: ${updated}` : 'Todo estaba ya al día.');
};

/* ---------- Arranque ---------- */
applySettings();
renderLibrary().catch(e => { console.error(e); notice('No se puede acceder al almacenamiento del dispositivo. Si estás en navegación privada, sal de ella.'); });
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
