// La hoja de papel que se dobla.
// Coordenadas de la hoja: u = distancia desde el lomo hacia el borde que se pasa, v = altura.
// La esquina C se lleva hasta el punto P; el pliegue es la mediatriz entre ambos.
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
};

function clipPolygon(points, side) {
  const out = [];
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    const da = side(a), db = side(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  });
  return out;
}

const cssPolygon = pts => pts.length < 3 ? 'polygon(0 0,0 0,0 0)' : `polygon(${pts.map(p => `${p[0].toFixed(2)}px ${p[1].toFixed(2)}px`).join(',')})`;
const svgPoints = pts => pts.map(p => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(' ');

const PAPER = {
  paper: ['#e4dfd3', '#fdfbf5', '#f1ede3'],
  sepia: ['#d9caa6', '#f6edd6', '#e8dcc0'],
  night: ['#0c0c0c', '#2b2b2a', '#1b1b1b'],
};

export class Curl {
  /**
   * top    : hoja que se está pasando
   * back   : hoja que se ve en su reverso (solo a doble página)
   * spineX : posición del lomo en pantalla; dir = 1 si la hoja se extiende a la derecha, -1 a la izquierda
   */
  constructor(stage, { top, back, spineX, width, height, dir, theme }) {
    Object.assign(this, { top, back, spineX, w: width, h: height, dir });
    const svg = this.svg = el('svg', { id: 'curl' });
    const defs = el('defs');
    const gradient = (id, stops) => {
      const g = el('linearGradient', { id, gradientUnits: 'userSpaceOnUse' });
      for (const [offset, color, opacity] of stops) g.append(el('stop', { offset, 'stop-color': color, 'stop-opacity': opacity }));
      defs.append(g);
      return g;
    };
    const [crease, light, rest] = PAPER[theme] || PAPER.paper;
    // Con reverso impreso (doble página) el papel es transparente y solo se pinta el volumen.
    this.paper = back
      ? gradient('gFlap', [[0, '#000', .16], [.12, '#fff', .14], [.4, '#000', 0], [1, '#000', .05]])
      : gradient('gFlap', [[0, crease, 1], [.14, light, 1], [.55, rest, 1], [1, crease, 1]]);
    this.under = gradient('gUnder', [[0, '#000', .26], [.35, '#000', .09], [1, '#000', 0]]);
    this.onTop = gradient('gTop', [[0, '#000', .10], [1, '#000', 0]]);
    this.underShape = el('polygon', { fill: 'url(#gUnder)' });
    this.shadows = [10, 6, 3].map(width => el('polygon', { fill: 'none', stroke: '#000', 'stroke-opacity': .025, 'stroke-width': width, 'stroke-linejoin': 'round' }));
    this.flap = el('polygon', { fill: 'url(#gFlap)', stroke: theme === 'night' ? '#3a3a38' : '#b9b2a2', 'stroke-width': .6 });
    svg.append(defs, this.underShape, ...this.shadows, this.flap);
    stage.append(svg);
    if (back) {
      // El reverso va entre la sombra y el brillo del pliegue.
      this.shine = el('svg', { id: 'curl' });
      this.shine.style.zIndex = 8;
      this.shine.append(this.flap);
      this.shine.append(defs.cloneNode(false));
      stage.append(this.shine);
      Object.assign(back.style, { visibility: 'visible', zIndex: 7, transformOrigin: '0 0', left: '0px' });
    }
  }

  set(px, py, cornerY) {
    const { w, h, dir, spineX } = this;
    const C = [w, cornerY];
    let P = [px, py];
    // El papel está cosido al lomo: la esquina no puede estirarse más allá de él.
    const limit = (S, r) => {
      const d = Math.hypot(P[0] - S[0], P[1] - S[1]);
      if (d > r) P = [S[0] + (P[0] - S[0]) * r / d, S[1] + (P[1] - S[1]) * r / d];
    };
    limit([0, h - cornerY], Math.hypot(w, h));
    limit([0, cornerY], w);
    let dx = C[0] - P[0], dy = C[1] - P[1];
    let len = Math.hypot(dx, dy);
    if (len < .5) { dx = 1; dy = 0; len = .001; P = [w - len, cornerY]; }
    const n = [dx / Math.hypot(dx, dy), dy / Math.hypot(dx, dy)];
    const M = [(C[0] + P[0]) / 2, (C[1] + P[1]) / 2];
    const side = X => (X[0] - M[0]) * n[0] + (X[1] - M[1]) * n[1];
    const reflect = X => { const d = 2 * side(X); return [X[0] - d * n[0], X[1] - d * n[1]]; };
    const rect = [[0, 0], [w, 0], [w, h], [0, h]];
    const stay = clipPolygon(rect, X => -side(X));
    const folded = clipPolygon(rect, side);
    const flap = folded.map(reflect);
    const screen = X => [spineX + dir * X[0], X[1]];

    // Parte de la hoja que sigue plana (en coordenadas propias de la hoja).
    this.top.style.clipPath = cssPolygon(stay.map(X => [dir === 1 ? X[0] : w - X[0], X[1]]));

    this.underShape.setAttribute('points', svgPoints(folded.map(screen)));
    const flapPts = svgPoints(flap.map(screen));
    this.flap.setAttribute('points', flap.length > 2 ? flapPts : '');
    this.shadows.forEach(s => s.setAttribute('points', flap.length > 2 ? flapPts : ''));

    const spread = Math.max(14, Math.min(90, len / 4));
    const aim = (g, from, vec, size) => {
      const a = screen(from), b = screen([from[0] + vec[0] * size, from[1] + vec[1] * size]);
      g.setAttribute('x1', a[0]); g.setAttribute('y1', a[1]); g.setAttribute('x2', b[0]); g.setAttribute('y2', b[1]);
    };
    aim(this.under, M, n, spread);
    aim(this.paper, M, [-n[0], -n[1]], Math.max(24, len / 2));

    if (this.back) {
      // Punto (a,b) del reverso → posición en pantalla tras doblar la hoja.
      const map = (a, b) => screen(reflect([dir === 1 ? w - a : a, b]));
      // 'a' crece hacia la derecha; para dir = 1 el reverso, ya pasado, empieza a la izquierda del lomo.
      const o = map(0, 0), x = map(1, 0), y = map(0, 1);
      this.back.style.transform = `matrix(${x[0] - o[0]},${x[1] - o[1]},${y[0] - o[0]},${y[1] - o[1]},${o[0]},${o[1]})`;
      this.back.style.clipPath = cssPolygon(folded.map(X => [dir === 1 ? w - X[0] : X[0], X[1]]));
    }
    return P;
  }

  destroy() {
    this.svg.remove();
    this.shine?.remove();
    this.top.style.clipPath = '';
    if (this.back) Object.assign(this.back.style, { transform: '', clipPath: '', transformOrigin: '' });
  }
}
