import { unionBBox, type OCRCandidate, type OCRMode, type Point, type StrokeItem } from './types';

export interface StrokeMetrics {
  minX: number; minY: number; maxX: number; maxY: number;
  w: number; h: number; cx: number; cy: number;
  len: number; start: Point; end: Point; endDist: number;
  dx: number; dy: number;
  isHoriz: boolean; isVert: boolean; isDiag: boolean;
  isDot: boolean; isClosed: boolean; isStraight: boolean;
}

export function strokeMetrics(pts: Point[]): StrokeMetrics {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, len = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) len += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
  }
  const w = maxX - minX, h = maxY - minY;
  const start = pts[0], end = pts[pts.length - 1];
  const dx = end.x - start.x, dy = end.y - start.y;
  const endDist = Math.hypot(dx, dy);
  const isHoriz = h <= Math.max(12, w * 0.48) && w > 8;
  const isVert = w <= Math.max(12, h * 0.48) && h > 8;
  const isDiag = !isHoriz && !isVert && endDist > 8 && (len / Math.max(1, endDist)) < 1.28;
  const isDot = Math.max(w, h) <= 14 && len < 26;
  const isClosed = endDist <= Math.max(w, h) * 0.42 && len > Math.max(w, h) * 2.1;
  const isStraight = endDist > 0.1 && (len / endDist) < 1.22;
  return {
    minX, minY, maxX, maxY, w, h, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
    len, start, end, endDist, dx, dy, isHoriz, isVert, isDiag, isDot, isClosed, isStraight
  };
}

function classifyChevron(pts: Point[]): string | null {
  if (pts.length < 3) return null;
  const m = strokeMetrics(pts);
  const a = pts[0], b = pts[pts.length - 1];
  const chLen = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  let bestD = 0, bestPt = pts[0];
  for (const p of pts) {
    const d = Math.abs((b.y - a.y) * p.x - (b.x - a.x) * p.y + b.x * a.y - b.y * a.x) / chLen;
    if (d > bestD) { bestD = d; bestPt = p; }
  }
  const ratio = bestD / Math.max(1, chLen);
  if (ratio < 0.22 || ratio > 1.8) return null;
  const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
  const vx = bestPt.x - midX, vy = bestPt.y - midY;
  const idx = pts.indexOf(bestPt);
  const len1 = Math.hypot(bestPt.x - a.x, bestPt.y - a.y) || 1;
  const len2 = Math.hypot(b.x - bestPt.x, b.y - bestPt.y) || 1;
  const avgLegDev = () => {
    let dev = 0;
    for (let i = 1; i < idx; i++) {
      const p = pts[i];
      dev += Math.abs((bestPt.y - a.y) * p.x - (bestPt.x - a.x) * p.y + bestPt.x * a.y - bestPt.y * a.x) / len1;
    }
    for (let i = idx + 1; i < pts.length - 1; i++) {
      const p = pts[i];
      dev += Math.abs((b.y - bestPt.y) * p.x - (b.x - bestPt.x) * p.y + b.x * bestPt.y - b.y * bestPt.x) / len2;
    }
    return dev / Math.max(1, pts.length - 3);
  };
  const isVerticalChord = Math.abs(b.y - a.y) > Math.abs(b.x - a.x) * 1.15;
  const isHorizChord = Math.abs(b.x - a.x) > Math.abs(b.y - a.y) * 1.15;
  if (isVerticalChord) {
    const dev = avgLegDev();
    if (dev > Math.max(m.w, m.h) * 0.2) return null;
    const pointy = dev < Math.max(m.w, m.h) * 0.085;
    if (vx < 0) return pointy ? '<' : '(';
    return pointy ? '>' : ')';
  }
  if (isHorizChord) {
    if (avgLegDev() > Math.max(m.w, m.h) * 0.14) return null;
    return vy < 0 ? '∧' : '∨';
  }
  return null;
}

function classifyByGeometry(strokes: { points: Point[] }[], mode: OCRMode): OCRCandidate | null {
  const n = strokes.length;
  const ms = strokes.map(s => strokeMetrics(s.points));
  const boxes = ms.map(m => ({ bbox: { minX: m.minX, minY: m.minY, maxX: m.maxX, maxY: m.maxY } }));
  const ub = unionBBox(boxes);
  const uw = Math.max(1, ub.maxX - ub.minX), uh = Math.max(1, ub.maxY - ub.minY);
  const diag = Math.hypot(uw, uh);

  if (n === 2) {
    const [a, b] = ms;
    if (a.isHoriz && b.isHoriz) {
      const dy = Math.abs(a.cy - b.cy);
      const lenRatio = Math.min(a.w, b.w) / Math.max(1, Math.max(a.w, b.w));
      const xOverlap = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      if (lenRatio > 0.42 && xOverlap > Math.min(a.w, b.w) * 0.4 && dy > 4 && dy < Math.max(a.w, b.w) * 1.15) {
        return { text: '=', score: 0.96 };
      }
    }
    if ((a.isHoriz && b.isVert) || (a.isVert && b.isHoriz)) {
      const h = a.isHoriz ? a : b, v = a.isVert ? a : b;
      const crossX = v.cx > h.minX + h.w * 0.18 && v.cx < h.maxX - h.w * 0.18;
      const crossY = h.cy > v.minY + v.h * 0.18 && h.cy < v.maxY - v.h * 0.18;
      if (crossX && crossY) return { text: '+', score: 0.95 };
    }
    for (const [ci, bi] of [[0, 1], [1, 0]] as const) {
      const bar = ms[bi], chevM = ms[ci];
      if (bar.isHoriz && bar.cy > chevM.cy - chevM.h * 0.05 && bar.maxY >= chevM.maxY - chevM.h * 0.25) {
        const ch = classifyChevron(strokes[ci].points);
        if (ch === '<' || ch === '(') return { text: '≤', score: 0.94 };
        if (ch === '>' || ch === ')') return { text: '≥', score: 0.94 };
      }
    }
    if (a.isDiag && b.isDiag) {
      const s1 = Math.sign(a.dx * a.dy), s2 = Math.sign(b.dx * b.dy);
      if (s1 !== 0 && s2 !== 0 && s1 !== s2 && Math.hypot(a.cx - b.cx, a.cy - b.cy) < diag * 0.35) {
        return { text: mode === 'letters' ? 'X' : '×', score: 0.93 };
      }
    }
    for (const [ci, pi] of [[0, 1], [1, 0]] as const) {
      if (ms[ci].isClosed && !ms[pi].isClosed) {
        const pm = ms[pi], cm = ms[ci];
        if (pm.cx >= cm.minX - 6 && pm.cx <= cm.maxX + 6 && pm.cy >= cm.minY - 6 && pm.cy <= cm.maxY + 6) {
          if (pm.len > Math.min(cm.w, cm.h) * 1.1) return { text: '⊕', score: 0.85 };
        }
      }
    }
    for (const [hi, vi] of [[0, 1], [1, 0]] as const) {
      const h = ms[hi], v = ms[vi];
      if (h.isHoriz && v.isVert && Math.abs(h.maxX - v.cx) < h.w * 0.35 && Math.abs(h.cy - v.minY) < v.h * 0.4) {
        return { text: '¬', score: 0.88 };
      }
      if (v.isVert && h.isHoriz && h.cy >= v.maxY - v.h * 0.25 && h.minX <= v.cx + v.w * 0.25 && h.maxX > v.cx + h.w * 0.3 && h.w >= v.h * 0.25) {
        return { text: 'L', score: 0.91 };
      }
      if (h.isHoriz && v.isVert && h.cy <= v.minY + v.h * 0.22 && v.cx > h.minX + h.w * 0.22 && v.cx < h.maxX - h.w * 0.22) {
        return { text: 'T', score: 0.93 };
      }
    }
    for (const [vi, di] of [[0, 1], [1, 0]] as const) {
      const v = ms[vi], d = ms[di];
      if (v.isVert && d.isDot && d.cy < v.minY && Math.abs(d.cx - v.cx) < v.h * 0.45) {
        return { text: 'i', score: 0.9 };
      }
    }
    for (const [ci, bi] of [[0, 1], [1, 0]] as const) {
      const bar = ms[bi], chevM = ms[ci];
      if (bar.isHoriz && bar.cy > chevM.minY + chevM.h * 0.25 && bar.cy < chevM.maxY - chevM.h * 0.12) {
        if (classifyChevron(strokes[ci].points) === '∧') return { text: 'A', score: 0.92 };
      }
    }
  }

  if (n === 3) {
    const horiz = ms.filter(m => m.isHoriz);
    const verts = ms.filter(m => m.isVert);
    const diags = ms.filter(m => m.isDiag);
    const dots = ms.filter(m => m.isDot);
    const closed = ms.filter(m => m.isClosed);

    if (closed.length === 1 && horiz.length === 1 && verts.length === 1) {
      const c = closed[0], h = horiz[0], v = verts[0];
      if (Math.hypot(h.cx - c.cx, h.cy - c.cy) < diag * 0.28 && Math.hypot(v.cx - c.cx, v.cy - c.cy) < diag * 0.28) {
        return { text: '⊕', score: 0.97 };
      }
    }
    if (horiz.length === 2 && diags.length === 1) {
      const [h1, h2] = horiz, d = diags[0];
      if (Math.abs(h1.cy - h2.cy) > 4 && Math.abs(d.cx - (h1.cx + h2.cx) / 2) < diag * 0.35) {
        return { text: '≠', score: 0.96 };
      }
    }
    if (horiz.length === 3) {
      const ys = horiz.map(h => h.cy).sort((a, b) => a - b);
      if ((ys[1] - ys[0]) > 4 && (ys[2] - ys[1]) > 4) return { text: '≡', score: 0.95 };
    }
    if (horiz.length === 1 && dots.length === 2) {
      const h = horiz[0];
      if (dots.some(d => d.cy < h.cy - 4) && dots.some(d => d.cy > h.cy + 4)) return { text: '÷', score: 0.95 };
    }
    if (verts.length === 2 && horiz.length === 1) {
      const h = horiz[0];
      const [v1, v2] = verts.slice().sort((a, b) => a.cx - b.cx);
      if (h.cy > Math.min(v1.minY, v2.minY) + diag * 0.1 && h.cy < Math.max(v1.maxY, v2.maxY) - diag * 0.1 && v2.cx - v1.cx > diag * 0.18) {
        return { text: 'H', score: 0.94 };
      }
    }
    if (verts.length === 1 && horiz.length === 2) {
      const v = verts[0];
      const [h1, h2] = horiz.slice().sort((a, b) => a.cy - b.cy);
      if (h1.cy <= v.minY + v.h * 0.25 && h2.cy >= v.maxY - v.h * 0.25 && Math.abs(h1.cx - v.cx) < h1.w * 0.45 && Math.abs(h2.cx - v.cx) < h2.w * 0.45) {
        return { text: 'I', score: 0.94 };
      }
      if (h1.cy <= v.minY + v.h * 0.25 && h2.cy < v.maxY - v.h * 0.22 && h1.maxX > v.cx + h1.w * 0.3) {
        return { text: 'F', score: 0.92 };
      }
      if (h1.cy > v.minY + v.h * 0.18 && h1.cy < v.maxY - v.h * 0.18 && h2.cy >= v.maxY - v.h * 0.25) {
        return { text: '±', score: 0.93 };
      }
    }
    if (diags.length === 2 && horiz.length === 1) {
      const h = horiz[0];
      const s1 = Math.sign(diags[0].dx * diags[0].dy), s2 = Math.sign(diags[1].dx * diags[1].dy);
      if (s1 !== 0 && s2 !== 0 && s1 !== s2 && h.cy > ub.minY + uh * 0.22 && h.cy < ub.maxY - uh * 0.12) {
        return { text: 'A', score: 0.93 };
      }
    }
    if (horiz.length === 1 && diags.length === 2) {
      const h = horiz[0];
      const tipX = (diags[0].cx + diags[1].cx) / 2;
      if (Math.abs(tipX - h.maxX) < h.w * 0.35) return { text: '→', score: 0.86 };
      if (Math.abs(tipX - h.minX) < h.w * 0.35) return { text: '←', score: 0.86 };
    }
  }

  if (n === 4) {
    const horiz = ms.filter(m => m.isHoriz);
    const verts = ms.filter(m => m.isVert);
    if (verts.length === 1 && horiz.length === 3) return { text: 'E', score: 0.95 };
  }

  if (n === 1) {
    const m = ms[0];
    if (m.isClosed) return { text: mode === 'letters' ? 'O' : '0', score: 0.86 };
    if (m.isHoriz && m.isStraight) return { text: '−', score: 0.92 };
    if (m.isVert && m.isStraight) return { text: mode === 'letters' ? 'I' : '1', score: 0.84 };
    const chev = classifyChevron(strokes[0].points);
    if (chev) {
      if (mode === 'letters') {
        if (chev === '∨') return { text: 'V', score: 0.88 };
        if (chev === '∧') return { text: 'A', score: 0.8 };
      }
      return { text: chev, score: 0.88 };
    }
    if (m.isDiag && m.isStraight) return { text: m.dx * m.dy < 0 ? '/' : '\\', score: 0.82 };
  }
  return null;
}

function resample(pts: Point[], N = 32): Point[] {
  const copy = pts.map(p => ({ x: p.x, y: p.y }));
  let I = 0;
  for (let i = 1; i < copy.length; i++) I += Math.hypot(copy[i].x - copy[i - 1].x, copy[i].y - copy[i - 1].y);
  const step = I / Math.max(1, N - 1);
  if (step === 0) return Array.from({ length: N }, () => ({ x: copy[0].x, y: copy[0].y }));
  const out: Point[] = [copy[0]];
  let D = 0;
  for (let i = 1; i < copy.length; i++) {
    const d = Math.hypot(copy[i].x - copy[i - 1].x, copy[i].y - copy[i - 1].y);
    if (D + d >= step) {
      const t = (step - D) / d;
      const q = { x: copy[i - 1].x + t * (copy[i].x - copy[i - 1].x), y: copy[i - 1].y + t * (copy[i].y - copy[i - 1].y) };
      out.push(q);
      copy.splice(i, 0, q);
      D = 0;
    } else D += d;
  }
  while (out.length < N) out.push({ ...copy[copy.length - 1] });
  return out.slice(0, N);
}

function normalizePts(pts: Point[]): Point[] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  const s = Math.max(1, Math.max(maxX - minX, maxY - minY));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return pts.map(p => ({ x: (p.x - cx) / s, y: (p.y - cy) / s }));
}

function pathDist(a: Point[], b: Point[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
  return d / a.length;
}

function resampleCloud(strokeArr: Point[][], N = 32): Point[] {
  const segLens: number[] = [];
  let total = 0;
  for (const st of strokeArr) {
    let sl = 0;
    for (let i = 1; i < st.length; i++) sl += Math.hypot(st[i].x - st[i - 1].x, st[i].y - st[i - 1].y);
    segLens.push(sl); total += sl;
  }
  if (total === 0) {
    const p = strokeArr[0][0];
    return Array.from({ length: N }, () => ({ x: p.x, y: p.y }));
  }
  const pts: Point[] = [];
  for (let k = 0; k < strokeArr.length; k++) {
    const quota = Math.max(2, Math.round((segLens[k] / total) * N));
    pts.push(...resample(strokeArr[k], quota));
  }
  while (pts.length > N) pts.pop();
  while (pts.length < N) pts.push({ ...pts[pts.length - 1] });
  return normalizePts(pts);
}

function cloudDistance(pts1: Point[], pts2: Point[]): number {
  const n = pts1.length;
  const used = new Uint8Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    let best = Infinity, bi = -1;
    for (let j = 0; j < n; j++) {
      if (used[j]) continue;
      const d = Math.hypot(pts1[i].x - pts2[j].x, pts1[i].y - pts2[j].y);
      if (d < best) { best = d; bi = j; }
    }
    if (bi > -1) used[bi] = 1;
    sum += best;
  }
  return sum / n;
}

type RawTemplate = [string, 'math' | 'letter', [number, number][][]];

const RAW_TEMPLATES: RawTemplate[] = [
  ['0', 'math', [[[50,5],[20,18],[12,50],[22,82],[50,95],[78,82],[88,50],[78,18],[50,5]]]],
  ['1', 'math', [[[35,20],[52,5],[52,95]]]],
  ['1', 'math', [[[50,5],[50,95]]]],
  ['2', 'math', [[[18,28],[38,8],[70,10],[82,30],[70,52],[40,74],[18,92],[84,92]]]],
  ['2', 'math', [[[18,24],[42,8],[72,18],[68,46],[22,88],[82,88]]]],
  ['3', 'math', [[[22,18],[55,8],[80,25],[65,48],[42,50],[72,58],[82,78],[58,94],[20,84]]]],
  ['4', 'math', [[[62,92],[62,8],[16,66],[86,66]]]],
  ['4', 'math', [[[24,10],[22,52],[84,52]], [[68,10],[68,94]]]],
  ['5', 'math', [[[80,10],[25,10],[22,48],[58,46],[82,62],[74,86],[42,94],[18,82]]]],
  ['6', 'math', [[[72,12],[42,16],[22,42],[20,76],[44,94],[74,86],[78,62],[52,48],[22,62]]]],
  ['7', 'math', [[[18,12],[84,12],[44,94]]]],
  ['7', 'math', [[[16,12],[84,12],[42,94]], [[30,52],[70,52]]]],
  ['8', 'math', [[[52,10],[24,22],[28,44],[74,60],[78,84],[50,94],[22,82],[28,58],[74,42],[76,20],[52,10]]]],
  ['9', 'math', [[[76,34],[54,10],[24,20],[22,44],[48,54],[76,36],[68,94]]]],
  ['9', 'math', [[[74,30],[50,10],[22,26],[28,50],[56,52],[74,30],[74,94]]]],
  ['<', 'math', [[[78,12],[22,50],[78,88]]]],
  ['>', 'math', [[[22,12],[78,50],[22,88]]]],
  ['∧', 'math', [[[14,84],[50,16],[86,84]]]],
  ['∨', 'math', [[[14,16],[50,84],[86,16]]]],
  ['¬', 'math', [[[14,35],[82,35],[82,82]]]],
  ['~', 'math', [[[10,55],[32,32],[68,68],[90,45]]]],
  ['√', 'math', [[[10,58],[28,88],[52,16],[92,16]]]],
  ['∑', 'math', [[[82,12],[18,12],[54,50],[18,88],[82,88]]]],
  ['A', 'letter', [[[16,92],[50,10],[84,92]], [[28,60],[72,60]]]],
  ['B', 'letter', [[[20,10],[20,92]], [[20,10],[68,12],[78,28],[66,48],[20,50]], [[20,50],[72,52],[84,72],[70,92],[20,92]]]],
  ['B', 'letter', [[[20,92],[20,10],[68,14],[76,30],[60,48],[20,50],[72,54],[82,74],[66,92],[20,92]]]],
  ['C', 'letter', [[[82,22],[52,8],[22,26],[18,50],[24,78],[52,94],[84,78]]]],
  ['D', 'letter', [[[20,10],[20,92]], [[20,10],[60,12],[84,34],[84,68],[60,90],[20,92]]]],
  ['D', 'letter', [[[20,92],[20,10],[62,14],[84,38],[82,70],[58,92],[20,92]]]],
  ['E', 'letter', [[[22,10],[22,92]], [[22,10],[82,10]], [[22,50],[72,50]], [[22,92],[82,92]]]],
  ['F', 'letter', [[[22,10],[22,92]], [[22,10],[82,10]], [[22,50],[70,50]]]],
  ['G', 'letter', [[[82,22],[52,8],[22,26],[18,52],[26,80],[54,94],[82,78],[82,52],[54,52]]]],
  ['H', 'letter', [[[20,10],[20,92]], [[80,10],[80,92]], [[20,50],[80,50]]]],
  ['I', 'letter', [[[50,10],[50,92]], [[28,10],[72,10]], [[28,92],[72,92]]]],
  ['J', 'letter', [[[72,10],[72,72],[58,92],[34,92],[20,76]]]],
  ['K', 'letter', [[[22,10],[22,92]], [[78,12],[22,52],[80,92]]]],
  ['L', 'letter', [[[24,10],[24,92],[82,92]]]],
  ['M', 'letter', [[[14,92],[14,10],[50,56],[86,10],[86,92]]]],
  ['N', 'letter', [[[18,92],[18,10],[82,92],[82,10]]]],
  ['O', 'letter', [[[50,8],[20,24],[14,52],[22,80],[50,94],[78,80],[86,52],[78,24],[50,8]]]],
  ['P', 'letter', [[[22,92],[22,10]], [[22,10],[70,12],[82,30],[68,52],[22,54]]]],
  ['P', 'letter', [[[22,92],[22,10],[68,12],[80,30],[66,50],[22,52]]]],
  ['Q', 'letter', [[[50,8],[20,24],[14,52],[22,80],[50,94],[78,80],[86,52],[78,24],[50,8]], [[58,66],[88,96]]]],
  ['R', 'letter', [[[22,92],[22,10]], [[22,10],[70,12],[82,30],[68,52],[22,54]], [[48,54],[84,92]]]],
  ['R', 'letter', [[[22,92],[22,10],[68,12],[80,30],[64,50],[22,52],[82,92]]]],
  ['S', 'letter', [[[78,20],[52,8],[24,20],[28,42],[72,58],[76,80],[48,94],[20,82]]]],
  ['T', 'letter', [[[14,12],[86,12]], [[50,12],[50,92]]]],
  ['U', 'letter', [[[18,12],[18,72],[40,92],[66,92],[82,72],[82,12]]]],
  ['V', 'letter', [[[14,12],[50,92],[86,12]]]],
  ['W', 'letter', [[[10,12],[28,92],[50,42],[72,92],[90,12]]]],
  ['X', 'letter', [[[16,12],[84,92]], [[84,12],[16,92]]]],
  ['Y', 'letter', [[[16,12],[50,52],[84,12]], [[50,52],[50,92]]]],
  ['Z', 'letter', [[[16,14],[84,14],[16,90],[84,90]]]],
  ['Z', 'letter', [[[16,14],[84,14],[16,90],[84,90]], [[30,52],[70,52]]]],
  ['t', 'letter', [[[50,10],[50,86],[68,92]], [[24,36],[76,36]]]],
  ['a', 'letter', [[[74,40],[48,28],[22,44],[20,76],[46,92],[74,76],[74,30],[74,92]]]],
  ['b', 'letter', [[[22,8],[22,92],[64,90],[80,70],[64,48],[22,50]]]],
  ['d', 'letter', [[[76,8],[76,92],[34,90],[18,70],[34,48],[76,50]]]],
  ['e', 'letter', [[[18,56],[82,56],[74,28],[46,24],[20,44],[22,78],[52,92],[82,80]]]],
  ['g', 'letter', [[[74,36],[44,24],[20,40],[24,68],[54,70],[74,50],[74,92],[52,100],[26,90]]]],
  ['h', 'letter', [[[22,8],[22,92]], [[22,52],[46,38],[72,44],[78,92]]]],
  ['m', 'letter', [[[12,90],[12,38],[34,42],[50,88],[50,40],[72,42],[88,90]]]],
  ['n', 'letter', [[[20,90],[20,38],[46,36],[78,46],[78,90]]]],
  ['r', 'letter', [[[24,90],[24,38],[46,32],[76,34]]]],
  ['y', 'letter', [[[20,30],[44,74],[76,30],[52,96],[28,100]]]],
];

const TEMPLATES = RAW_TEMPLATES.map(([ch, kind, strokes]) => {
  const objStrokes = strokes.map(arr => arr.map(([x, y]) => ({ x, y })));
  const flat = objStrokes.length === 1 ? normalizePts(resample(objStrokes[0], 32)) : null;
  return { ch, kind, strokeCount: objStrokes.length, flat, cloud: resampleCloud(objStrokes, 32) };
});

const EXACT_MATH = new Set(['=', '≠', '≡', '≤', '≥', '⊕', '÷', '±', '→', '←']);

export function recognizeCandidatesFromPoints(strokes: { points: Point[] }[], mode: OCRMode = 'all'): OCRCandidate[] {
  if (!strokes.length || strokes.length > 5) return [];
  const geo = classifyByGeometry(strokes, mode);
  const isLetter = (ch: string) => /^[A-Za-z]$/.test(ch);
  const geoOk = geo && (mode === 'all' || (mode === 'letters' ? isLetter(geo.text) : !isLetter(geo.text)));

  const normCloud = resampleCloud(strokes.map(s => s.points), 32);
  const singleFlat = strokes.length === 1 && strokes[0].points.length >= 4
    ? normalizePts(resample(strokes[0].points, 32)) : null;

  const bestByChar = new Map<string, OCRCandidate>();
  if (geoOk && geo) bestByChar.set(geo.text, geo);

  for (const t of TEMPLATES) {
    if (mode === 'math' && t.kind !== 'math') continue;
    if (mode === 'letters' && t.kind !== 'letter') continue;
    let d: number;
    if (singleFlat && t.flat) {
      const dOrd = pathDist(singleFlat, t.flat);
      const dCld = Math.min(cloudDistance(normCloud, t.cloud), cloudDistance(t.cloud, normCloud));
      d = Math.min(dOrd, dCld * 1.1);
    } else {
      const d1 = cloudDistance(normCloud, t.cloud);
      const d2 = cloudDistance(t.cloud, normCloud);
      d = Math.max(d1, d2) * 0.55 + Math.min(d1, d2) * 0.45;
      if (t.strokeCount === strokes.length) d *= 0.93;
    }
    if (d > 0.36) continue;
    const score = Math.max(0, 1 - d / 0.54);
    const prev = bestByChar.get(t.ch);
    if (!prev || score > prev.score) bestByChar.set(t.ch, { text: t.ch, score, d });
  }

  return [...bestByChar.values()]
    .sort((a, b) => {
      const ds = b.score - a.score;
      if (Math.abs(ds) < 0.03) {
        const am = EXACT_MATH.has(a.text) ? 1 : 0;
        const bm = EXACT_MATH.has(b.text) ? 1 : 0;
        if (am !== bm) return bm - am;
      }
      return ds;
    })
    .slice(0, 4);
}

/**
 * Offloads OCR classification to a dedicated Web Worker so recognition
 * never blocks the main drawing thread.
 */
export class OCRClient {
  private worker: Worker | null = null;
  private seq = 1;
  private pending = new Map<number, (cands: OCRCandidate[]) => void>();

  constructor() {
    try {
      this.worker = new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<{ id: number; candidates: OCRCandidate[] }>) => {
        const cb = this.pending.get(e.data.id);
        if (cb) {
          this.pending.delete(e.data.id);
          cb(e.data.candidates);
        }
      };
    } catch {
      this.worker = null;
    }
  }

  recognize(strokes: StrokeItem[], mode: OCRMode): Promise<OCRCandidate[]> {
    const payload = strokes.map(s => ({ points: s.points.map(p => ({ x: p.x, y: p.y })) }));
    if (!this.worker) {
      return Promise.resolve(recognizeCandidatesFromPoints(payload, mode));
    }
    const id = this.seq++;
    return new Promise(resolve => {
      this.pending.set(id, resolve);
      this.worker!.postMessage({ id, strokes: payload, mode });
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}
