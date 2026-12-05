// Abre cada formato y lo convierte en uno de dos tipos de libro:
//  - 'flow'  : texto que se pagina (EPUB, MOBI, AZW3, FB2, TXT)
//  - 'fixed' : páginas ya maquetadas (PDF, CBZ)
import { configure, ZipReader, BlobReader, TextWriter, BlobWriter } from '../vendor/foliate/vendor/zip.js';

configure({ useWebWorkers: false });

export class BookError extends Error {}

const DRM_MSG = 'Este libro está protegido con DRM (protección anticopia), así que no se puede abrir. Solo funcionan libros sin DRM.';
const IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp|avif)$/i;

const ascii = (bytes, from, len) => String.fromCharCode(...bytes.slice(from, from + len));

async function openZip(blob) {
  const reader = new ZipReader(new BlobReader(blob));
  const entries = (await reader.getEntries()).filter(e => !e.directory);
  const map = new Map(entries.map(e => [e.filename, e]));
  const loadText = name => map.has(name) ? map.get(name).getData(new TextWriter()) : null;
  const loadBlob = (name, type) => map.has(name) ? map.get(name).getData(new BlobWriter(type)) : null;
  const getSize = name => map.get(name)?.uncompressedSize ?? 0;
  return { entries, loadText, loadBlob, getSize };
}

/* Mira el contenido (no solo el nombre) para saber qué es el archivo. */
export async function detectType(buf, name) {
  const b = new Uint8Array(buf, 0, Math.min(buf.byteLength, 1024));
  const ext = (name.split('.').pop() || '').toLowerCase();
  const head = ascii(b, 0, 8);
  if (!buf.byteLength) throw new BookError('El archivo está vacío.');
  if (ascii(b, 0, 1024).includes('%PDF-')) return 'pdf';
  if (head.startsWith('PK')) {
    let zip;
    try { zip = await openZip(new Blob([buf])); } catch { throw new BookError('El archivo está dañado o incompleto. Prueba a descargarlo otra vez.'); }
    const names = zip.entries.map(e => e.filename);
    if (names.includes('META-INF/container.xml')) return 'epub';
    if (names.some(n => /\.fb2$/i.test(n))) return 'fbz';
    if (ext === 'docx' || names.includes('word/document.xml')) throw new BookError('Los documentos de Word no se pueden abrir. Guárdalo como PDF.');
    if (names.some(n => IMAGE_RE.test(n))) return 'cbz';
    throw new BookError('Es un archivo ZIP que no contiene un libro. Si el libro va comprimido dentro, descomprímelo antes en Archivos (tócalo una vez).');
  }
  if (ascii(b, 60, 8) === 'BOOKMOBI') {
    // La cabecera del primer registro indica si va cifrado.
    const view = new DataView(buf);
    const first = view.getUint32(78);
    if (first + 14 <= buf.byteLength && view.getUint16(first + 12) !== 0) throw new BookError(DRM_MSG);
    return ext === 'azw3' ? 'azw3' : 'mobi';
  }
  if (head.startsWith('Rar!')) throw new BookError('Los cómics CBR (RAR) no se pueden abrir. Conviértelo a CBZ.');
  if (head.startsWith('7z')) throw new BookError('Los archivos 7Z / CB7 no se pueden abrir. Conviértelo a CBZ.');
  if (head.includes('DRMION')) throw new BookError(DRM_MSG);
  if (head.startsWith('CONT') || ext === 'kfx') throw new BookError('El formato KFX de Amazon no se puede abrir. Busca el libro en EPUB o AZW3 sin DRM.');
  if (head.startsWith('AT&TFORM')) throw new BookError('El formato DjVu no se puede abrir. Conviértelo a PDF.');
  if (ascii(b, 0, 1024).includes('<FictionBook') || ext === 'fb2') return 'fb2';
  if (ext === 'txt') return 'txt';
  throw new BookError('Formato no admitido. Se pueden abrir EPUB, PDF, MOBI, AZW3, FB2, TXT y CBZ.');
}

/* ---------- Metadatos ---------- */
const text = v => {
  if (!v) return '';
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(', ');
  if (v.name !== undefined) return text(v.name);
  return text(Object.values(v)[0]);
};

/* ---------- EPUB, MOBI, AZW3, FB2 (con las piezas de foliate-js) ---------- */
async function openFoliate(type, buf, name) {
  const file = new File([buf], name);
  let book;
  if (type === 'epub') {
    const zip = await openZip(file);
    if (zip.entries.some(e => e.filename === 'META-INF/encryption.xml')) {
      const enc = await zip.loadText('META-INF/encryption.xml');
      const algorithms = [...enc.matchAll(/EncryptionMethod[^>]*Algorithm=["']([^"']+)["']/g)].map(m => m[1]);
      // Ofuscar las tipografías no es DRM; cualquier otro cifrado sí.
      if (algorithms.some(a => !/idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc/.test(a))) throw new BookError(DRM_MSG);
    }
    const { EPUB } = await import('../vendor/foliate/epub.js');
    book = await new EPUB(zip).init();
  } else if (type === 'fb2' || type === 'fbz') {
    const { makeFB2 } = await import('../vendor/foliate/fb2.js');
    let blob = file;
    if (type === 'fbz') {
      const zip = await openZip(file);
      blob = await zip.loadBlob(zip.entries.find(e => /\.fb2$/i.test(e.filename)).filename);
    }
    book = await makeFB2(blob);
  } else {
    const { MOBI } = await import('../vendor/foliate/mobi.js');
    const fflate = await import('../vendor/foliate/vendor/fflate.js');
    book = await new MOBI({ unzlib: fflate.unzlibSync }).open(file);
  }
  return book;
}

async function flowFromFoliate(type, buf, name) {
  const book = await openFoliate(type, buf, name);
  let sections = book.sections.filter(s => s.linear !== 'no');
  if (!sections.length) sections = book.sections;
  if (!sections.length) throw new BookError('El libro no tiene contenido.');
  const indexOf = original => sections.indexOf(book.sections[original]);

  const toc = [];
  (function walk(list, depth) {
    for (const item of list || []) {
      if (item.href != null) toc.push({
        label: (item.label || '').trim() || 'Sin título', depth,
        target: async () => {
          const r = await book.resolveHref(item.href);
          if (!r) return null;
          const s = indexOf(r.index);
          return s < 0 ? null : { s, anchor: r.anchor };
        },
      });
      walk(item.subitems, depth + 1);
    }
  })(book.toc, 0);

  const md = book.metadata || {};
  return {
    kind: 'flow',
    title: text(md.title), author: text(md.author),
    lang: text(Array.isArray(md.language) ? md.language[0] : md.language),
    rtl: book.dir === 'rtl',
    sizes: sections.map(s => Math.max(1, s.size || 1)),
    async load(i) {
      const url = await sections[i].load();
      const markup = await (await fetch(url)).text();
      let doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
      if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(markup, 'text/html');
      return doc;
    },
    toc,
    async cover() { try { return await book.getCover?.() || null; } catch { return null; } },
    destroy() { try { book.destroy?.(); } catch {} },
  };
}

/* ---------- TXT ---------- */
function decodeText(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}

const escapeHtml = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function flowFromText(buf) {
  const raw = decodeText(buf).replace(/\r\n?/g, '\n').trim();
  if (!raw) throw new BookError('El archivo de texto está vacío.');
  // Párrafos separados por líneas en blanco; si casi no las hay, cada línea es un párrafo.
  let paragraphs = raw.split(/\n\s*\n/);
  if (raw.length / paragraphs.length > 2000) paragraphs = raw.split('\n');
  else paragraphs = paragraphs.map(p => p.replace(/\n/g, ' '));
  const heading = /^\s*(cap[ií]tulo|parte|libro|chapter|pr[oó]logo|ep[ií]logo)\b.{0,60}$/i;
  const parts = [[]];
  const titles = [];
  let size = 0;
  for (const p of paragraphs) {
    if (!p.trim()) continue;
    const isHeading = heading.test(p);
    if (parts.at(-1).length && (isHeading || size > 25000)) { parts.push([]); size = 0; }
    if (isHeading) titles.push({ label: p.trim(), s: parts.length - 1 });
    parts.at(-1).push(isHeading ? `<h2>${escapeHtml(p.trim())}</h2>` : `<p>${escapeHtml(p.trim())}</p>`);
    size += p.length;
  }
  const html = parts.map(p => p.join('\n'));
  return {
    kind: 'flow', title: '', author: '', lang: 'es',
    sizes: html.map(h => Math.max(1, h.length)),
    load: async i => new DOMParser().parseFromString(`<!doctype html><body>${html[i]}</body>`, 'text/html'),
    toc: titles.map(t => ({ label: t.label, depth: 0, target: async () => ({ s: t.s }) })),
    cover: async () => null,
    destroy() {},
  };
}

/* ---------- PDF ---------- */
let pdfjsPromise;
function loadPdfjs() {
  pdfjsPromise ||= import('../vendor/pdfjs/pdf.min.mjs').then(lib => {
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    return lib;
  });
  return pdfjsPromise;
}

async function openPdf(buf) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf.slice(0)),
    isEvalSupported: false,
    standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
  });
  let pdf;
  try { pdf = await task.promise; }
  catch (e) {
    if (e?.name === 'PasswordException') throw new BookError('Este PDF está protegido con contraseña y no se puede abrir.');
    throw new BookError('El PDF está dañado o incompleto.');
  }
  let info = {};
  try { info = (await pdf.getMetadata()).info || {}; } catch {}

  const toc = [];
  try {
    (function walk(list, depth) {
      for (const item of list || []) {
        toc.push({
          label: item.title?.trim() || 'Sin título', depth,
          target: async () => {
            const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
            if (!dest) return null;
            const s = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
            return { s };
          },
        });
        walk(item.items, depth + 1);
      }
    })(await pdf.getOutline(), 0);
  } catch {}

  async function draw(i, maxW, maxH, dpr) {
    const page = await pdf.getPage(i + 1);
    const base = page.getViewport({ scale: 1 });
    const fit = Math.min(maxW / base.width, maxH / base.height);
    // Límite de píxeles: Safari en iPad falla con lienzos enormes.
    const ratio = Math.min(dpr, Math.sqrt(12e6 / (base.width * base.height * fit * fit)));
    const viewport = page.getViewport({ scale: fit * ratio });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = Math.floor(viewport.width / ratio) + 'px';
    canvas.style.height = Math.floor(viewport.height / ratio) + 'px';
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' }).promise;
    return canvas;
  }

  return {
    kind: 'fixed', count: pdf.numPages,
    title: (info.Title || '').trim(), author: (info.Author || '').trim(),
    render: (i, w, h) => draw(i, w, h, Math.min(window.devicePixelRatio || 1, 2.5)),
    toc,
    async cover() { const c = await draw(0, 320, 480, 1); return new Promise(r => c.toBlob(r, 'image/jpeg', .85)); },
    destroy() { task.destroy(); },
  };
}

/* ---------- CBZ ---------- */
async function openCbz(buf) {
  const zip = await openZip(new Blob([buf]));
  const names = zip.entries.map(e => e.filename)
    .filter(n => IMAGE_RE.test(n) && !n.startsWith('__MACOSX'))
    .sort(new Intl.Collator([], { numeric: true }).compare);
  if (!names.length) throw new BookError('El cómic no contiene imágenes.');
  const urls = new Set();
  return {
    kind: 'fixed', count: names.length, title: '', author: '',
    async render(i) {
      const img = new Image();
      const url = URL.createObjectURL(await zip.loadBlob(names[i]));
      urls.add(url);
      img.src = url;
      await img.decode().catch(() => {});
      return img;
    },
    toc: [],
    cover: () => zip.loadBlob(names[0]),
    destroy() { urls.forEach(u => URL.revokeObjectURL(u)); },
  };
}

export async function openDocument(type, buf, name) {
  try {
    if (type === 'pdf') return await openPdf(buf);
    if (type === 'cbz') return await openCbz(buf);
    if (type === 'txt') return flowFromText(buf);
    return await flowFromFoliate(type, buf, name);
  } catch (e) {
    if (e instanceof BookError) throw e;
    console.error(e);
    throw new BookError('El archivo está dañado o usa un formato que no se reconoce.');
  }
}
