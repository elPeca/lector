// Paginado, posición, pie de página y gestos.
import { Curl } from './curl.js';

export const FONT_SIZES = [16, 18, 20, 23, 26, 30, 35];
const LEADING = [1.35, 1.55, 1.8];
const MARGINS = [24, 52, 88];
const FONTS = {
  iowan: '"Iowan Old Style", Palatino, "Palatino Linotype", Georgia, serif',
  palatino: 'Palatino, "Palatino Linotype", "Book Antiqua", Georgia, serif',
  georgia: 'Georgia, "Times New Roman", serif',
  sans: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
};
const CHARS_PER_MINUTE = 1100;
const MAX_VIEWS = 9;

export const percent = p => p >= 1 ? 100 : Math.min(99, Math.round((p || 0) * 100));

/* ---------- Contenido de un capítulo ---------- */
const BANNED = new Set(['script', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'base', 'audio', 'video', 'link', 'style', 'noscript']);

// Cada carácter de texto cuenta 1 y cada imagen cuenta 1: así se mide la posición exacta.
function listUnits(root) {
  const units = [];
  let total = 0;
  (function walk(node) {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        if (c.length) { units.push({ node: c, start: total, length: c.length }); total += c.length; }
      } else if (c.nodeType === 1) {
        const tag = c.localName.toLowerCase();
        if (tag === 'img' || tag === 'svg') { units.push({ node: c, start: total, length: 1, box: true }); total += 1; }
        else walk(c);
      }
    }
  })(root);
  return { units, total };
}

function scopeCss(css) {
  return css
    .replace(/@(import|namespace|charset)[^;]*;/g, '')
    .replace(/(^|[\s,}])html\s+(?=body\b)/g, '$1')
    .replace(/(^|[{},>~+\s])(html|body)(?=[\s{,.:#>~+[])/g, '$1.bk-body');
}

async function prepareSection(doc) {
  const body = doc.querySelector('body') || doc.documentElement;
  let css = '';
  for (const node of doc.querySelectorAll('link[rel~="stylesheet"], style')) {
    if (node.localName === 'style') css += node.textContent + '\n';
    else {
      const href = node.getAttribute('href') || '';
      if (href.startsWith('blob:')) { try { css += await (await fetch(href)).text() + '\n'; } catch {} }
    }
  }
  // Los libros pueden venir de cualquier sitio: fuera todo lo que pueda ejecutar algo.
  for (const node of [...doc.getElementsByTagName('*')]) {
    if (BANNED.has(node.localName.toLowerCase())) { node.remove(); continue; }
    for (const { name, value } of [...node.attributes]) {
      if (/^on/i.test(name) || name === 'srcdoc' || /^\s*javascript:/i.test(value)) node.removeAttribute(name);
    }
  }
  const root = document.createElement('div');
  root.className = ('bk-body ' + (body.getAttribute('class') || '')).trim();
  for (const child of body.childNodes) root.append(document.importNode(child, true));
  return { doc, body, root, css: scopeCss(css), length: listUnits(root).total, lang: doc.documentElement.getAttribute('lang') || doc.documentElement.getAttribute('xml:lang') };
}

export class Reader {
  constructor(stage, { onPosition, onCenterTap, onTurn, isBlocked, onBlockedTap }) {
    Object.assign(this, { stage, onPosition, onCenterTap, onTurn, isBlocked, onBlockedTap });
    this.doc = null;
    this.chain = Promise.resolve();
    this.session = 0;
    this.bindGestures();
  }

  // Las operaciones sobre las páginas van de una en una.
  run(fn) {
    const session = this.session;
    const result = this.chain.then(() => session === this.session && this.doc ? fn() : undefined);
    this.chain = result.catch(e => console.error(e));
    return result;
  }

  open(doc, position, settings) {
    this.close();
    this.doc = doc;
    this.settings = settings;
    this.anchor = { s: 0, o: 0, ...position };
    this.sections = new Map();
    return this.run(() => this.layout());
  }

  close() {
    this.session++;
    this.drag = null;
    this.curl?.destroy();
    this.curl = null;
    this.doc = null;
    this.views = [];
    this.current = null;
    this.around = {};
    this.stage.textContent = '';
    this.busy = false;
    this.queued = 0;
  }

  relayout(settings) {
    if (settings) this.settings = settings;
    return this.doc ? this.run(() => this.layout()) : Promise.resolve();
  }

  get total() { return this.doc.kind === 'fixed' ? this.doc.count : this.doc.sizes.length; }

  async layout() {
    this.curl?.destroy(); this.curl = null; this.drag = null; this.busy = false;
    this.stage.textContent = '';
    this.views = []; this.counts = new Map(); this.around = {};
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    this.spread = this.settings.spread === '2' && W > H && W >= 700;
    this.pageW = this.spread ? Math.floor(W / 2) : W;
    this.pageH = H;
    if (this.spread) {
      const gutter = document.createElement('div');
      gutter.className = 'gutter';
      this.stage.append(gutter);
    }
    const s = Math.min(Math.max(0, this.anchor.s | 0), this.total - 1);
    const keep = new Set();
    let p = 0;
    if (this.doc.kind === 'flow') {
      const v = await this.view({ s, p: 0 }, keep);
      p = this.pageOf(v, this.anchor.o);
    }
    const state = await this.build({ s, p }, keep);
    this.show(state);
    this.report(state);
    this.schedulePrepare();
  }

  /* ---------- Vistas (cada una es una hoja) ---------- */
  newView() {
    const leaf = document.createElement('div');
    leaf.className = 'leaf' + (this.doc.kind === 'fixed' ? ' fixed' : '');
    leaf.style.width = this.pageW + 'px';
    const margin = MARGINS[this.settings.margin] * (this.pageW < 560 ? .45 : 1);
    leaf.style.setProperty('--m', Math.round(margin) + 'px');
    const area = document.createElement('div'); area.className = 'area';
    const foot = document.createElement('div'); foot.className = 'foot';
    foot.append(document.createElement('span'), document.createElement('span'));
    leaf.append(area, foot);
    this.stage.append(leaf);
    const v = { leaf, area, foot, margin: Math.round(margin), s: -1, p: 0, used: 0 };
    this.views.push(v);
    return v;
  }

  freeView(keep) {
    const free = this.views.filter(v => !keep.has(v));
    if (this.views.length < MAX_VIEWS || !free.length) return this.newView();
    return free.sort((a, b) => a.used - b.used)[0];
  }

  async view(pos, keep) {
    let v = pos && this.views.find(x => !keep.has(x) && x.s === pos.s && (this.doc.kind === 'flow' || x.p === pos.p));
    if (!v) {
      v = this.freeView(keep);
      keep.add(v);
      v.s = -1;
      v.area.textContent = '';
      if (pos) {
        if (this.doc.kind === 'flow') await this.renderFlow(v, pos.s);
        else v.area.append(await this.doc.render(pos.s, v.area.clientWidth, v.area.clientHeight));
        v.s = pos.s;
      }
    }
    keep.add(v);
    v.used = performance.now();
    v.blank = !pos;
    v.p = pos ? pos.p : 0;
    if (pos && this.doc.kind === 'flow') {
      v.p = Math.min(v.p, v.pages - 1);
      v.cols.style.transform = `translateX(${-v.p * v.step}px)`;
    }
    return v;
  }

  async section(i) {
    if (!this.sections.has(i)) this.sections.set(i, this.doc.load(i).then(prepareSection));
    return this.sections.get(i);
  }

  async renderFlow(v, i) {
    const content = await this.section(i);
    const W = Math.floor(v.area.clientWidth), H = Math.floor(v.area.clientHeight);
    const gap = v.margin * 2;
    const size = FONT_SIZES[this.settings.size], line = LEADING[this.settings.leading];
    const host = document.createElement('div');
    host.style.cssText = `width:${W}px;height:${H}px;overflow:hidden`;
    const shadow = host.attachShadow({ mode: 'open' });
    const base = document.createElement('style');
    base.textContent = `.bk-body p{margin:0;text-indent:1.4em}.bk-body h1,.bk-body h2,.bk-body h3{text-align:center;margin:1.2em 0 1em}.bk-body h1+p,.bk-body h2+p,.bk-body h3+p{text-indent:0}`;
    const publisher = document.createElement('style');
    publisher.textContent = content.css;
    const own = document.createElement('style');
    own.textContent = `
      .bk-cols{position:relative;width:${W}px;height:${H}px;column-width:${W}px;column-gap:${gap}px;column-fill:auto;
        font-size:${size}px;line-height:${line};text-align:justify;-webkit-hyphens:auto;hyphens:auto;overflow-wrap:break-word;orphans:2;widows:2;
        -webkit-text-size-adjust:none;text-size-adjust:none;color:var(--fg)}
      .bk-cols .bk-body{display:block !important;margin:0 !important;padding:0 !important;font-size:1em !important;width:auto !important;height:auto !important;columns:auto !important}
      .bk-cols *{font-family:${FONTS[this.settings.font]} !important;color:var(--fg) !important;background:transparent !important;
        line-height:${line} !important;position:static !important;letter-spacing:normal !important;text-shadow:none !important;max-width:100%;box-sizing:border-box}
      .bk-cols h1,.bk-cols h2,.bk-cols h3,.bk-cols h4{line-height:1.25 !important;-webkit-hyphens:manual;hyphens:manual;break-after:avoid;text-align:center}
      .bk-cols sup,.bk-cols sub{line-height:0 !important}
      .bk-cols a{text-decoration:none !important}
      .bk-cols img,.bk-cols svg{max-width:100% !important;max-height:${H}px !important;object-fit:contain;break-inside:avoid;filter:grayscale(1)}
      .bk-cols img{height:auto}
      .bk-cols pre{white-space:pre-wrap}
      .bk-cols table{width:auto !important;max-width:100%}
      :host-context([data-theme="night"]) img{filter:grayscale(1) brightness(.75)}
      .bk-end{height:0}`;
    const cols = document.createElement('div');
    cols.className = 'bk-cols';
    const lang = content.lang || this.doc.lang || 'es';
    cols.lang = lang;
    if (this.doc.rtl) cols.dir = 'rtl';
    const root = content.root.cloneNode(true);
    const end = document.createElement('div'); end.className = 'bk-end';
    cols.append(root, end);
    shadow.append(base, publisher, own, cols);
    v.area.textContent = '';
    v.area.append(host);
    const images = [...root.querySelectorAll('img')].map(img => img.decode().catch(() => {}));
    if (images.length) await Promise.race([Promise.all(images), new Promise(r => setTimeout(r, 4000))]);
    for (const p of root.querySelectorAll('p')) {
      const align = getComputedStyle(p).textAlign;
      if (align === 'left' || align === 'start') p.style.textAlign = 'justify';
    }
    Object.assign(v, { cols, step: W + gap, starts: new Map(), ...listUnits(root) });
    v.length = v.total;
    let last = this.columnOf(v, end);
    for (let o = v.length - 1; o >= 0 && o > v.length - 400; o--) {
      const c = this.column(v, o);
      if (c !== null) { last = Math.max(last, c); break; }
    }
    v.pages = Math.max(1, last + 1);
    this.counts.set(i, v.pages);
  }

  columnOf(v, target) {
    const rect = target.getClientRects()[0];
    if (!rect) return null;
    const x = rect.left - v.cols.getBoundingClientRect().left;
    return Math.max(0, Math.floor((x + 2) / v.step));
  }

  // Página (columna) en la que cae la unidad número o.
  column(v, o) {
    let lo = 0, hi = v.units.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (v.units[mid].start <= o) lo = mid; else hi = mid - 1; }
    const unit = v.units[lo];
    if (!unit) return null;
    if (unit.box) return this.columnOf(v, unit.node);
    const range = document.createRange();
    const i = Math.min(unit.length - 1, Math.max(0, o - unit.start));
    range.setStart(unit.node, i); range.setEnd(unit.node, i + 1);
    return this.columnOf(v, range);
  }

  pageOf(v, o) {
    for (let m = Math.max(0, o | 0); m < v.length; m++) {
      const c = this.column(v, m);
      if (c !== null) return Math.min(c, v.pages - 1);
    }
    return o > 0 ? v.pages - 1 : 0;
  }

  // Primera unidad que aparece en la página p.
  startOf(v, p) {
    if (p <= 0) return 0;
    if (v.starts.has(p)) return v.starts.get(p);
    let lo = 0, hi = v.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      let m = mid, c = null;
      while (m < hi && (c = this.column(v, m)) === null) m++;
      if (m >= hi) hi = mid;
      else if (c < p) lo = m + 1;
      else hi = mid;
    }
    while (lo < v.length && this.column(v, lo) === null) lo++;
    v.starts.set(p, lo);
    return lo;
  }

  /* ---------- Orden de las páginas ---------- */
  async pageCount(s, keep) {
    if (!this.counts.has(s)) await this.view({ s, p: 0 }, new Set(keep));
    return this.counts.get(s);
  }

  async after(pos, keep) {
    if (!pos) return null;
    if (this.doc.kind === 'flow' && pos.p + 1 < await this.pageCount(pos.s, keep)) return { s: pos.s, p: pos.p + 1 };
    return pos.s + 1 < this.total ? { s: pos.s + 1, p: 0 } : null;
  }

  async before(pos, keep) {
    if (this.doc.kind === 'flow' && pos.p > 0) return { s: pos.s, p: pos.p - 1 };
    if (pos.s === 0) return null;
    return { s: pos.s - 1, p: this.doc.kind === 'flow' ? await this.pageCount(pos.s - 1, keep) - 1 : 0 };
  }

  // Estado en pantalla: una hoja, o dos (izquierda y derecha) a doble página.
  async build(first, keep) {
    const positions = [first];
    if (this.spread) positions.push(await this.after(first, keep));
    const views = [];
    for (const pos of positions) views.push(await this.view(pos, keep));
    return { positions, views };
  }

  async neighbour(direction, keep) {
    const { positions } = this.current;
    if (!this.spread) {
      const pos = direction > 0 ? await this.after(positions[0], keep) : await this.before(positions[0], keep);
      return pos && this.build(pos, keep);
    }
    if (direction > 0) {
      const left = await this.after(positions[1], keep);
      return left && this.build(left, keep);
    }
    const right = await this.before(positions[0], keep);
    if (!right) return null;
    return this.build(await this.before(right, keep) || right, keep);
  }

  schedulePrepare() {
    this.run(async () => {
      const keep = new Set(this.current.views);
      this.around = {};
      const next = await this.neighbour(1, keep);
      const prev = await this.neighbour(-1, keep);
      this.around = { 1: next, [-1]: prev, ready: true };
    });
  }

  /* ---------- Mostrar y guardar ---------- */
  info(state) {
    const { positions, views } = state;
    const pos = positions[0], v = views[0];
    const lastIndex = positions[1] ? 1 : 0;
    const end = positions[lastIndex], endView = views[lastIndex];
    if (this.doc.kind === 'fixed') {
      const progress = (end.s + 1) / this.total;
      const label = x => `Página ${x.s + 1} de ${this.total}`;
      return { progress, o: 0, feet: this.spread
        ? [[label(pos), ''], [positions[1] ? label(positions[1]) : '', percent(progress) + ' %']]
        : [[label(pos), percent(progress) + ' %']] };
    }
    const sizes = this.doc.sizes;
    const o = this.startOf(v, pos.p);
    const before = sizes.slice(0, pos.s).reduce((a, b) => a + b, 0);
    const all = sizes.reduce((a, b) => a + b, 0);
    const atEnd = end.s === sizes.length - 1 && end.p === endView.pages - 1;
    // Si la posición guardada cae en esta página, el porcentaje sale de ella: así es el mismo
    // en la biblioteca, tras girar la pantalla y en otro dispositivo.
    const a = this.anchor;
    const here = a.s === pos.s && a.o > o && a.o < v.length && this.pageOf(v, a.o) === pos.p;
    const fraction = v.length ? (here ? a.o : o) / v.length : pos.p / v.pages;
    const progress = atEnd ? 1 : Math.min(.999, (before + sizes[pos.s] * fraction) / all);
    const minutes = Math.ceil((v.length - o) / CHARS_PER_MINUTE);
    const left = atEnd ? 'Fin del libro' : minutes > 0 ? `Quedan ${minutes} min en el capítulo` : '';
    const right = percent(progress) + ' %';
    return { progress, o, feet: this.spread ? [[left, ''], ['', right]] : [[left, right]] };
  }

  decorate(state) {
    const info = this.info(state);
    state.views.forEach((v, i) => {
      const [a, b] = info.feet[i] || ['', ''];
      v.foot.children[0].textContent = v.blank ? '' : a;
      v.foot.children[1].textContent = b;
    });
    return info;
  }

  place(v, index, z) {
    Object.assign(v.leaf.style, { visibility: 'visible', left: index * this.pageW + 'px', zIndex: z, transform: '', clipPath: '' });
  }

  show(state) {
    for (const v of this.views) Object.assign(v.leaf.style, { visibility: 'hidden', zIndex: 1, transform: '', clipPath: '' });
    this.decorate(state);
    state.views.forEach((v, i) => this.place(v, i, 3));
    this.current = state;
  }

  report(state, moved) {
    const info = this.info(state);
    const s = state.positions[0].s;
    if (moved) this.anchor = { s, o: info.o };
    this.onPosition({ ...this.anchor }, info.progress, !!moved);
  }

  /* ---------- Pasar página ---------- */
  turn(direction) {
    if (!this.doc || this.drag) return;
    if (this.busy) { this.queued = direction; return; }
    this.busy = true;
    this.onTurn();
    this.run(async () => {
      const target = this.around[direction];
      if (!target) { this.busy = false; return; }
      if (this.settings.anim === 'paper') {
        const fold = this.startFold(direction, target, this.pageH);
        await this.animate(fold, fold.from, fold.to, 460, 70);
        this.finishFold(true);
      } else this.commit(target);
    }).catch(e => { console.error(e); this.busy = false; });
  }

  commit(target) {
    this.show(target);
    this.report(target, true);
    this.around = {};
    this.busy = false;
    this.schedulePrepare();
    const next = this.queued;
    this.queued = 0;
    if (next) this.turn(next);
  }

  startFold(direction, target, cornerY) {
    const w = this.pageW, current = this.current;
    this.decorate(target);
    let top, under, back = null, spineX = 0, dir = 1, reversed = false;
    if (!this.spread) {
      reversed = direction < 0;
      top = reversed ? target.views[0] : current.views[0];
      under = reversed ? current.views[0] : target.views[0];
      this.place(under, 0, 3);
      this.place(top, 0, 5);
    } else {
      spineX = w; dir = direction;
      const outer = direction > 0 ? 1 : 0;
      top = current.views[outer];
      under = target.views[outer];
      back = target.views[1 - outer];
      this.place(under, outer, 2);
      this.place(top, outer, 5);
    }
    this.curl = new Curl(this.stage, { top: top.leaf, back: back?.leaf, spineX, width: w, height: this.pageH, dir, theme: this.settings.theme });
    const flat = w, turned = -w;
    const fold = { direction, target, cornerY, reversed, from: reversed ? turned : flat, to: reversed ? flat : turned, x: reversed ? turned : flat, y: cornerY };
    this.fold = fold;
    this.curl.set(fold.x, fold.y, cornerY);
    return fold;
  }

  // Lleva la esquina desde su posición actual hasta x = to, con un leve arco.
  animate(fold, from, to, duration, lift) {
    const startY = fold.y, sign = fold.cornerY > 0 ? -1 : 1, curl = this.curl;
    return new Promise(resolve => {
      const t0 = performance.now();
      const frame = now => {
        if (this.curl !== curl) return resolve();
        const t = Math.min(1, (now - t0) / duration);
        const e = t < .5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
        fold.x = from + (to - from) * e;
        fold.y = startY + (fold.cornerY - startY) * e + sign * Math.sin(Math.PI * e) * lift;
        curl.set(fold.x, fold.y, fold.cornerY);
        if (t < 1) requestAnimationFrame(frame); else resolve();
      };
      requestAnimationFrame(frame);
    });
  }

  finishFold(done) {
    const fold = this.fold;
    if (!this.curl || !fold) { this.busy = false; return; }
    this.curl.destroy();
    this.curl = null;
    this.fold = null;
    if (done) this.commit(fold.target);
    else { this.show(this.current); this.busy = false; }
  }

  /* ---------- Gestos ---------- */
  bindGestures() {
    const stage = this.stage;
    let press = null;
    const local = e => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() }; };

    stage.addEventListener('pointerdown', e => {
      if (!this.doc || !e.isPrimary || press) return;
      const p = local(e);
      press = { id: e.pointerId, start: p, trail: [p], moved: false };
      try { stage.setPointerCapture(e.pointerId); } catch {}
    });

    stage.addEventListener('pointermove', e => {
      if (!press || e.pointerId !== press.id) return;
      const p = local(e), dx = p.x - press.start.x, dy = p.y - press.start.y;
      press.trail.push(p);
      while (press.trail.length > 2 && p.t - press.trail[0].t > 90) press.trail.shift();
      if (Math.hypot(dx, dy) > 10) press.moved = true;
      if (!this.drag && press.moved && Math.abs(dx) > Math.abs(dy) && !this.isBlocked() && this.settings.anim === 'paper' && !this.busy && this.around.ready) {
        const direction = dx < 0 ? 1 : -1;
        const target = this.around[direction];
        if (!target) return;
        this.busy = true;
        this.onTurn();
        const h = this.pageH;
        const cornerY = press.start.y > h * .38 ? h : 0;
        this.startFold(direction, target, cornerY);
        this.drag = { direction };
      }
      if (this.drag) this.follow(press.start, p);
    });

    const release = (e, cancelled) => {
      if (!press || e.pointerId !== press.id) return;
      const { start, trail, moved } = press;
      press = null;
      if (!this.doc) return;
      const p = local(e), dx = p.x - start.x, dy = p.y - start.y;
      const first = trail[0];
      const speed = (p.x - first.x) / Math.max(16, p.t - first.t);
      if (this.drag) {
        const { direction } = this.drag;
        this.drag = null;
        const along = -dx * direction, flick = -speed * direction;
        const done = !cancelled && flick > -.15 && (along > this.pageW * .22 || (flick > .35 && along > 20));
        const fold = this.fold;
        if (!fold) return;
        const end = done ? fold.to : fold.from;
        const duration = 140 + 280 * Math.min(1, Math.abs(end - fold.x) / (2 * this.pageW));
        this.animate(fold, fold.x, end, duration, done ? 20 : 0).then(() => this.finishFold(done));
        return;
      }
      if (cancelled) return;
      if (this.isBlocked()) { this.onBlockedTap(); return; }
      if (moved) {
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) this.turn(dx < 0 ? 1 : -1);
        return;
      }
      if (p.t - start.t > 700) return;
      const fx = p.x / stage.clientWidth, fy = p.y / stage.clientHeight;
      // Centro (o franja superior): barra. Izquierda 30 %: atrás. El resto: adelante.
      if (fy < .09 || (fx > .36 && fx < .64 && fy > .3 && fy < .7)) this.onCenterTap();
      else this.turn(fx < .3 ? -1 : 1);
    };
    stage.addEventListener('pointerup', e => release(e, false));
    stage.addEventListener('pointercancel', e => release(e, true));
    stage.addEventListener('contextmenu', e => e.preventDefault());
  }

  follow(start, p) {
    const fold = this.fold;
    if (!fold) return;
    const w = this.pageW, h = this.pageH;
    const moved = (p.x - start.x) * (this.spread ? fold.direction : 1);
    const travel = fold.reversed ? Math.max(0, moved) : Math.max(0, -moved);
    fold.x = fold.reversed ? Math.min(w, -w + travel * 2) : Math.max(-w, w - travel * 1.8);
    const lift = Math.min(70, travel * .18) * (fold.cornerY > 0 ? -1 : 1) * Math.max(0, 1 - travel / w);
    fold.y = Math.max(0, Math.min(h, fold.cornerY + (p.y - start.y) * .7 + lift));
    this.curl.set(fold.x, fold.y, fold.cornerY);
  }

  /* ---------- Índice ---------- */
  jump(entry) {
    return this.run(async () => {
      const target = await entry.target();
      if (!target) return false;
      let o = 0;
      if (this.doc.kind === 'flow' && target.anchor) {
        const content = await this.section(target.s);
        let node = null;
        try { node = target.anchor(content.doc); } catch {}
        if (node && node.startContainer) node = node.startContainer;
        if (node && node.nodeType && node !== content.body && content.body.contains(node)) {
          // Cuenta todo lo que hay antes del destino.
          const range = content.doc.createRange();
          range.setStart(content.body, 0); range.setEndBefore(node);
          const holder = content.doc.createElement('div');
          holder.append(range.cloneContents());
          o = listUnits(holder).total;
        }
      }
      this.anchor = { s: target.s, o };
      this.around = {};
      await this.layout();
      this.anchor = { ...this.anchor };
      this.report(this.current, false);
      this.onPosition({ ...this.anchor }, this.info(this.current).progress, true);
      return true;
    });
  }
}
