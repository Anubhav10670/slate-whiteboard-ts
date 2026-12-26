import { buildPath, splitStrokesByEraser } from './eraser';
import { OCRClient, strokeMetrics } from './ocr';
import { NeuralOCR } from './ocr-neural';
import { PaddleOCR } from './ocr-paddle';
import { ScreenRecorder } from './recorder';
import { CanvasRenderer } from './renderer';
import { SpatialIndex } from './spatial';
import { FrameStorage } from './storage';
import {
  bboxPoints, clamp, unionBBox,
  type AppState, type BoardItem, type FrameRecord, type HistoryAction,
  type LaserPoint, type OCRCandidate, type Point, type SerializedItem,
  type ShapeItem, type StickyItem, type StrokeItem, type TextItem, type ToolType,
} from './types';

const gridCanvas = document.getElementById('grid') as HTMLCanvasElement;
const drawCanvas = document.getElementById('draw') as HTMLCanvasElement;
const liveCanvas = document.getElementById('live') as HTMLCanvasElement;
const stage = document.getElementById('stage')!;
const hintEl = document.getElementById('hint')!;
const selBar = document.getElementById('sel-bar')!;
const ctxMenu = document.getElementById('ctx-menu')!;
const ocrChips = document.getElementById('ocr-chips')!;

const renderer = new CanvasRenderer(gridCanvas, drawCanvas, liveCanvas);
const spatial = new SpatialIndex(256);
const ocr = new OCRClient();
const neuralOcr = new NeuralOCR();
const paddleOcr = new PaddleOCR();
let ocrEngine: 'paddle' | 'fast' | 'neural' = 'paddle';
const storage = new FrameStorage();

let idCounter = 1;
let groupCounter = 1;
const nextId = () => idCounter++;

const state: AppState = {
  tool: 'pen',
  penStyle: 'pen',
  eraserMode: 'split',
  shapeSnap: true,
  rulerEnabled: false,
  rulerY: innerHeight * 0.5,
  pan: { x: 0, y: 0 },
  zoom: 1,
  penColor: '#e0413b',
  penSize: 3,
  penOpacity: 100,
  eraserSize: 22,
  bgStyle: 'dot',
  bgColor: null,
  lineColor: null,
  panLockX: false,
  ocrEnabled: false,
  ocrMode: 'all',
  ocrDelay: 650,
  items: [],
  selection: [],
  clipboard: [],
  undoStack: [],
  redoStack: [],
};

let staticDirty = true;
let liveDirty = true;
let recDirty = true;
let staticRev = 0;

const laserTrail: LaserPoint[] = [];
let liveStroke: StrokeItem | null = null;
let liveShape: ShapeItem | null = null;
let marquee: { x0: number; y0: number; x1: number; y1: number } | null = null;
let panStart: { x: number; y: number } | null = null;
let panOrigin = { x: 0, y: 0 };
let dragSelect: { last: Point; dx: number; dy: number } | null = null;
let longPress: { x: number; y: number; timer: number } | null = null;
let ctxJustOpenedAt = 0;
let spaceHeld = false;

let ocrPending: StrokeItem[] = [];
let ocrTimer = 0;
let frames: FrameRecord[] = [];
let currentFrameId: string | null = null;
let saveTimer = 0;

function requestRender(): void {
  staticDirty = true;
  liveDirty = true;
  recDirty = true;
  staticRev++;
  spatial.rebuild(state.items);
}
function requestLive(): void {
  liveDirty = true;
  recDirty = true;
}

let hintTimer = 0;
function showHint(msg: string, ms = 2200): void {
  hintEl.textContent = msg;
  hintEl.classList.add('show');
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => hintEl.classList.remove('show'), ms);
}

const recorder = new ScreenRecorder(
  renderer,
  () => state,
  () => liveStroke || liveShape,
  () => laserTrail,
  () => staticRev,
  () => { const d = recDirty; recDirty = false; return d; },
  (on, label) => {
    document.getElementById('btn-record')!.classList.toggle('recording', on);
    document.getElementById('rec-timer')!.classList.toggle('show', on);
    if (label) document.getElementById('rec-time')!.textContent = label;
  },
  msg => showHint(msg, 2400)
);

function screenToWorld(x: number, y: number): Point {
  return { x: (x - state.pan.x) / state.zoom, y: (y - state.pan.y) / state.zoom };
}
function worldToScreen(x: number, y: number): Point {
  return { x: x * state.zoom + state.pan.x, y: y * state.zoom + state.pan.y };
}

function resize(): void {
  renderer.resize(innerWidth, innerHeight);
  renderer.drawGrid(state);
  requestRender();
}

function loop(): void {
  if (staticDirty) {
    const viewBox = {
      minX: -state.pan.x / state.zoom - 64,
      minY: -state.pan.y / state.zoom - 64,
      maxX: (innerWidth - state.pan.x) / state.zoom + 64,
      maxY: (innerHeight - state.pan.y) / state.zoom + 64,
    };
    const visible = state.items.length > 200 ? spatial.query(viewBox) : state.items;
    renderer.renderStatic(state, visible, liveStroke);
    staticDirty = false;
  }
  if (liveDirty || laserTrail.length > 0) {
    const keepLaser = renderer.renderLive(state, liveStroke || liveShape, marquee, laserTrail);
    liveDirty = keepLaser;
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------- History ----------
function pushAction(a: HistoryAction): void {
  state.undoStack.push(a);
  if (state.undoStack.length > 150) state.undoStack.shift();
  state.redoStack.length = 0;
  scheduleSave();
}
function undo(): void {
  const a = state.undoStack.pop();
  if (!a) return;
  if (a.type === 'add') state.items = state.items.filter(x => x.id !== a.item.id);
  else if (a.type === 'multiAdd') {
    const ids = new Set(a.items.map(i => i.id));
    state.items = state.items.filter(x => !ids.has(x.id));
  } else if (a.type === 'delete') {
    for (const r of a.removed) state.items.splice(r.index, 0, r.item);
  } else if (a.type === 'replace') {
    const cids = new Set(a.created.map(i => i.id));
    state.items = state.items.filter(x => !cids.has(x.id));
    for (const r of a.removed) state.items.splice(r.index, 0, r.item);
  } else if (a.type === 'move') {
    for (const it of a.items) translateItem(it, -a.dx, -a.dy);
  } else if (a.type === 'group' || a.type === 'ungroup') {
    for (const e of a.entries) e.item.groupId = e.prevGroupId;
  } else if (a.type === 'zorder') {
    state.items = a.before.slice();
  }
  state.redoStack.push(a);
  state.selection = [];
  updateSelBar();
  requestRender();
  scheduleSave();
}
function redo(): void {
  const a = state.redoStack.pop();
  if (!a) return;
  if (a.type === 'add') state.items.push(a.item);
  else if (a.type === 'multiAdd') state.items.push(...a.items);
  else if (a.type === 'delete') {
    const ids = new Set(a.removed.map(r => r.item.id));
    state.items = state.items.filter(x => !ids.has(x.id));
  } else if (a.type === 'replace') {
    const rids = new Set(a.removed.map(r => r.item.id));
    state.items = state.items.filter(x => !rids.has(x.id));
    state.items.push(...a.created);
  } else if (a.type === 'move') {
    for (const it of a.items) translateItem(it, a.dx, a.dy);
  } else if (a.type === 'group') {
    for (const e of a.entries) e.item.groupId = a.groupId;
  } else if (a.type === 'ungroup') {
    for (const e of a.entries) e.item.groupId = null;
  } else if (a.type === 'zorder') {
    state.items = a.after.slice();
  }
  state.undoStack.push(a);
  state.selection = [];
  updateSelBar();
  requestRender();
  scheduleSave();
}

function translateItem(it: BoardItem, dx: number, dy: number): void {
  if (it.tool === 'pen') {
    for (const p of it.points) { p.x += dx; p.y += dy; }
    it.path = buildPath(it.points);
  } else if (it.tool === 'text' || it.tool === 'sticky') {
    it.x += dx; it.y += dy;
  } else if (it.tool === 'shape') {
    it.x0 += dx; it.y0 += dy; it.x1 += dx; it.y1 += dy;
  }
  it.bbox = { minX: it.bbox.minX + dx, minY: it.bbox.minY + dy, maxX: it.bbox.maxX + dx, maxY: it.bbox.maxY + dy };
}

// ---------- Serialization ----------
function serializeItem(it: BoardItem): SerializedItem {
  if (it.tool === 'pen') {
    return {
      tool: 'pen', penStyle: it.penStyle, color: it.color, size: it.size, opacity: it.opacity, groupId: it.groupId,
      points: it.points.map(p => ({ x: +p.x.toFixed(1), y: +p.y.toFixed(1), ...(p.p != null ? { p: +p.p.toFixed(2) } : {}) })),
    };
  }
  if (it.tool === 'text') {
    return { tool: 'text', text: it.text, x: it.x, y: it.y, fontSize: it.fontSize, color: it.color, opacity: it.opacity, groupId: it.groupId };
  }
  if (it.tool === 'sticky') {
    return { tool: 'sticky', text: it.text, x: it.x, y: it.y, w: it.w, h: it.h, fill: it.fill, color: it.color, opacity: it.opacity, groupId: it.groupId };
  }
  return { tool: 'shape', shape: it.shape, x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1, size: it.size, color: it.color, opacity: it.opacity, groupId: it.groupId };
}

function hydrateItem(c: SerializedItem, off = 0): BoardItem {
  if (c.tool === 'text') {
    return makeText(c.text, c.x + off, c.y + off, c.fontSize, c.color, c.opacity, c.groupId);
  }
  if (c.tool === 'sticky') {
    const it: StickyItem = {
      id: nextId(), tool: 'sticky', text: c.text, x: c.x + off, y: c.y + off, w: c.w, h: c.h,
      fill: c.fill, color: c.color, opacity: c.opacity, groupId: c.groupId,
      bbox: { minX: c.x + off, minY: c.y + off, maxX: c.x + off + c.w, maxY: c.y + off + c.h },
    };
    return it;
  }
  if (c.tool === 'shape') {
    return makeShape(c.shape, c.x0 + off, c.y0 + off, c.x1 + off, c.y1 + off, c.size, c.color, c.opacity, c.groupId);
  }
  const pts = c.points.map(p => ({ x: p.x + off, y: p.y + off, ...(p.p != null ? { p: p.p } : {}) }));
  const pad = (c.penStyle === 'highlighter' ? c.size * 1.6 : c.size / 2) + 3;
  return {
    id: nextId(), tool: 'pen', penStyle: c.penStyle, color: c.color, size: c.size, opacity: c.opacity,
    groupId: c.groupId, points: pts, path: buildPath(pts), bbox: bboxPoints(pts, pad),
  };
}

function makeText(text: string, x: number, y: number, fontSize: number, color: string, opacity = 1, groupId: string | null = null): TextItem {
  const c = liveCanvas.getContext('2d')!;
  c.save();
  c.font = `600 ${fontSize}px -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif`;
  const lines = text.split('\n');
  let maxW = fontSize * 0.5;
  for (const l of lines) maxW = Math.max(maxW, c.measureText(l).width);
  c.restore();
  const h = lines.length * fontSize * 1.18;
  return {
    id: nextId(), tool: 'text', text, x, y, fontSize, color, opacity, groupId,
    bbox: { minX: x - maxW / 2 - 8, maxX: x + maxW / 2 + 8, minY: y - h / 2 - 6, maxY: y + h / 2 + 6 },
  };
}

function makeShape(shape: ShapeItem['shape'], x0: number, y0: number, x1: number, y1: number, size: number, color: string, opacity = 1, groupId: string | null = null): ShapeItem {
  const pad = size + 6;
  return {
    id: nextId(), tool: 'shape', shape, x0, y0, x1, y1, size, color, opacity, groupId,
    bbox: { minX: Math.min(x0, x1) - pad, minY: Math.min(y0, y1) - pad, maxX: Math.max(x0, x1) + pad, maxY: Math.max(y0, y1) + pad },
  };
}

// ---------- Selection, Context Menu, Z-Order ----------
function expandToGroups(list: BoardItem[]): BoardItem[] {
  const gids = new Set<string>();
  const ids = new Set<number>();
  for (const s of list) { ids.add(s.id); if (s.groupId) gids.add(s.groupId); }
  if (gids.size) for (const s of state.items) if (s.groupId && gids.has(s.groupId)) ids.add(s.id);
  return state.items.filter(s => ids.has(s.id));
}

function hitTest(world: Point): BoardItem | null {
  const pad = 8 / state.zoom;
  const near = spatial.query({ minX: world.x - pad, minY: world.y - pad, maxX: world.x + pad, maxY: world.y + pad });
  for (let i = near.length - 1; i >= 0; i--) {
    const it = near[i];
    if (world.x >= it.bbox.minX - pad && world.x <= it.bbox.maxX + pad &&
        world.y >= it.bbox.minY - pad && world.y <= it.bbox.maxY + pad) {
      return it;
    }
  }
  return null;
}

function updateSelBar(): void {
  if (!state.selection.length || state.tool !== 'select') { selBar.classList.remove('show'); return; }
  const ub = unionBBox(state.selection);
  const tl = worldToScreen(ub.minX, ub.minY);
  const br = worldToScreen(ub.maxX, ub.maxY);
  selBar.classList.add('show');
  const bw = selBar.offsetWidth || 320, bh = selBar.offsetHeight || 38;
  selBar.style.left = clamp((tl.x + br.x) / 2 - bw / 2, 8, innerWidth - bw - 8) + 'px';
  selBar.style.top = clamp(tl.y - bh - 12 < 12 ? br.y + 12 : tl.y - bh - 12, 12, innerHeight - bh - 76) + 'px';
}

function openCtx(cx: number, cy: number, world: Point): void {
  const hit = hitTest(world);
  if (hit && !state.selection.includes(hit)) state.selection = expandToGroups([hit]);
  if (!state.selection.length && !state.clipboard.length) return;
  updateSelBar();
  requestLive();
  ctxMenu.classList.add('open');
  ctxJustOpenedAt = performance.now();
  const r = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = Math.min(innerWidth - r.width - 8, Math.max(8, cx)) + 'px';
  ctxMenu.style.top = Math.min(innerHeight - r.height - 8, Math.max(8, cy)) + 'px';
}
function closeCtx(): void { ctxMenu.classList.remove('open'); }

function cutSel(): void { copySel(); deleteSel(); showHint('Cut'); }
function copySel(): void {
  if (!state.selection.length) return;
  state.clipboard = state.selection.map(serializeItem);
  closeCtx(); showHint(`Copied ${state.clipboard.length}`);
}
function pasteClip(): void {
  if (!state.clipboard.length) return;
  const created = state.clipboard.map(c => hydrateItem(c, 24));
  state.items.push(...created);
  state.selection = created;
  pushAction({ type: 'multiAdd', items: created });
  updateSelBar(); closeCtx(); requestRender();
}
function deleteSel(): void {
  if (!state.selection.length) return;
  const ids = new Set(state.selection.map(i => i.id));
  const removed = state.items.map((item, index) => ({ item, index })).filter(r => ids.has(r.item.id));
  state.items = state.items.filter(x => !ids.has(x.id));
  pushAction({ type: 'delete', removed });
  state.selection = []; updateSelBar(); closeCtx(); requestRender();
}
function groupSel(): void {
  if (state.selection.length < 2) return;
  const gid = 'g' + groupCounter++;
  const entries = state.selection.map(item => ({ item, prevGroupId: item.groupId }));
  for (const e of entries) e.item.groupId = gid;
  pushAction({ type: 'group', entries, groupId: gid });
  closeCtx(); requestLive(); showHint('Grouped');
}
function ungroupSel(): void {
  const g = state.selection.filter(i => i.groupId);
  if (!g.length) return;
  const entries = g.map(item => ({ item, prevGroupId: item.groupId }));
  for (const e of entries) e.item.groupId = null;
  pushAction({ type: 'ungroup', entries });
  closeCtx(); requestLive(); showHint('Ungrouped');
}
function reorderSel(toFront: boolean): void {
  if (!state.selection.length) return;
  const before = state.items.slice();
  const ids = new Set(state.selection.map(i => i.id));
  const rest = state.items.filter(i => !ids.has(i.id));
  const sel = state.items.filter(i => ids.has(i.id));
  state.items = toFront ? [...rest, ...sel] : [...sel, ...rest];
  pushAction({ type: 'zorder', before, after: state.items.slice() });
  closeCtx(); requestRender();
}

// ---------- OCR (Web Worker + Alternate Chips) ----------
function showOcrChips(item: TextItem, cands: OCRCandidate[]): void {
  ocrChips.innerHTML = '';
  for (const c of cands.slice(0, 3)) {
    const b = document.createElement('button');
    b.textContent = c.text;
    if (c.text === item.text) b.classList.add('sel');
    b.addEventListener('click', () => {
      const updated = makeText(c.text, item.x, item.y, item.fontSize, item.color, item.opacity, item.groupId);
      item.text = updated.text; item.bbox = updated.bbox;
      ocrChips.classList.remove('show');
      requestRender(); scheduleSave();
    });
    ocrChips.appendChild(b);
  }
  const bu = document.createElement('button');
  bu.textContent = 'Undo';
  bu.addEventListener('click', () => { undo(); ocrChips.classList.remove('show'); });
  ocrChips.appendChild(bu);
  const sc = worldToScreen((item.bbox.minX + item.bbox.maxX) / 2, item.bbox.minY);
  ocrChips.classList.add('show');
  ocrChips.style.left = clamp(sc.x - 80, 8, innerWidth - 180) + 'px';
  ocrChips.style.top = clamp(sc.y - 44, 12, innerHeight - 100) + 'px';
  window.setTimeout(() => ocrChips.classList.remove('show'), 4200);
}

async function runOcrOnStrokes(strokes: StrokeItem[], manual = false): Promise<void> {
  const alive = strokes.filter(s => state.items.includes(s));
  if (!alive.length) return;
  let cands: OCRCandidate[];
  if (ocrEngine === 'paddle') {
    showHint(paddleOcr.loading ? 'Loading PaddleOCR ONNX model…' : 'Running PaddleOCR (PP-OCRv4)…', 1800);
    try {
      cands = await paddleOcr.recognize(alive);
    } catch (err) {
      console.error('PaddleOCR error:', err);
      showHint('PaddleOCR failed — falling back to Fast OCR', 2000);
      cands = await ocr.recognize(alive, state.ocrMode);
    }
  } else if (ocrEngine === 'neural') {
    showHint(neuralOcr.loading ? 'Loading Neural OCR model…' : 'Running Neural OCR…', 1500);
    cands = await neuralOcr.recognize(alive);
  } else {
    cands = await ocr.recognize(alive, state.ocrMode);
  }
  if (!cands.length) {
    if (manual) showHint('No match found — try drawing clearly');
    return;
  }
  const ub = unionBBox(alive);
  const h = Math.max(24, ub.maxY - ub.minY, (ub.maxX - ub.minX) * 0.72);
  const created = makeText(cands[0].text, (ub.minX + ub.maxX) / 2, (ub.minY + ub.maxY) / 2, clamp(h * 1.18, 22, 160), alive[alive.length - 1].color);
  const ids = new Set(alive.map(s => s.id));
  const removed = state.items.map((item, index) => ({ item, index })).filter(r => ids.has(r.item.id));
  state.items = state.items.filter(x => !ids.has(x.id));
  state.items.push(created);
  pushAction({ type: 'replace', removed, created: [created] });
  requestRender();
  showOcrChips(created, cands);
}

function queueOcr(stroke: StrokeItem): void {
  if (!state.ocrEnabled || stroke.penStyle === 'highlighter' || stroke.penStyle === 'laser') return;
  if (ocrPending.length) {
    const pb = unionBBox(ocrPending);
    const gap = Math.max(40, pb.maxX - pb.minX, pb.maxY - pb.minY) * 0.75 + 26 / state.zoom;
    const sb = stroke.bbox;
    if (sb.minX > pb.maxX + gap || sb.maxX < pb.minX - gap || sb.minY > pb.maxY + gap || sb.maxY < pb.minY - gap) {
      const prev = ocrPending.slice(); ocrPending = []; clearTimeout(ocrTimer);
      void runOcrOnStrokes(prev, false);
    }
  }
  ocrPending.push(stroke);
  clearTimeout(ocrTimer);
  let wait = state.ocrDelay;
  if (ocrPending.length === 1) {
    const m = strokeMetrics(ocrPending[0].points);
    if (m.isStraight || m.isHoriz || m.isVert || m.isDot) wait = Math.max(state.ocrDelay * 1.55, 1050);
  }
  ocrTimer = window.setTimeout(() => {
    const batch = ocrPending.slice(); ocrPending = [];
    if (batch.length) void runOcrOnStrokes(batch, false);
  }, wait);
}

// ---------- Pointer Events ----------
function setTool(t: ToolType): void {
  state.tool = t;
  state.selection = [];
  updateSelBar();
  requestLive();
  document.querySelectorAll('.tbtn[data-tool]').forEach(b => b.classList.toggle('active', (b as HTMLElement).dataset.tool === t));
}

stage.addEventListener('contextmenu', e => {
  e.preventDefault();
  openCtx(e.clientX, e.clientY, screenToWorld(e.clientX, e.clientY));
});

stage.addEventListener('dblclick', e => {
  const hit = hitTest(screenToWorld(e.clientX, e.clientY));
  if (hit && (hit.tool === 'text' || hit.tool === 'sticky')) {
    const next = prompt(hit.tool === 'sticky' ? 'Edit sticky note:' : 'Edit text:', hit.text);
    if (next !== null) {
      hit.text = next;
      if (hit.tool === 'text') hit.bbox = makeText(next, hit.x, hit.y, hit.fontSize, hit.color).bbox;
      requestRender(); scheduleSave();
    }
  }
});

stage.addEventListener('pointerdown', e => {
  if (e.button === 2) return;
  let world = screenToWorld(e.clientX, e.clientY);
  if (state.rulerEnabled && Math.abs(e.clientY - state.rulerY) < 24 && state.tool === 'pen') {
    world = { x: world.x, y: (state.rulerY - state.pan.y) / state.zoom };
  }
  if (state.tool === 'hand' || e.button === 1 || spaceHeld) {
    panStart = { x: e.clientX, y: e.clientY }; panOrigin = { ...state.pan }; return;
  }
  if (state.tool === 'text') {
    const txt = prompt('Enter text:');
    if (txt && txt.trim()) {
      const it = makeText(txt.trim(), world.x, world.y, 28, state.penColor);
      state.items.push(it); pushAction({ type: 'add', item: it }); requestRender();
    }
    return;
  }
  if (state.tool === 'sticky') {
    const txt = prompt('Sticky note text:', 'To-do:\n• ');
    if (txt !== null) {
      const it: StickyItem = {
        id: nextId(), tool: 'sticky', text: txt, x: world.x, y: world.y, w: 210, h: 150,
        fill: '#fff3a1', color: '#1c1c1a', opacity: 1, groupId: null,
        bbox: { minX: world.x, minY: world.y, maxX: world.x + 210, maxY: world.y + 150 },
      };
      state.items.push(it); pushAction({ type: 'add', item: it }); requestRender();
    }
    return;
  }
  if (state.tool === 'rect' || state.tool === 'circle' || state.tool === 'arrow') {
    liveShape = makeShape(state.tool, world.x, world.y, world.x, world.y, state.penSize, state.penColor);
    requestLive(); return;
  }
  if (state.tool === 'eraser') {
    const res = splitStrokesByEraser(state.items, world.x, world.y, state.eraserSize / state.zoom, state.eraserMode, nextId);
    if (res.changed) { state.items = res.nextItems; requestRender(); scheduleSave(); }
    return;
  }
  if (state.tool === 'pen') {
    if (state.penStyle === 'laser') {
      laserTrail.length = 0; laserTrail.push({ x: world.x, y: world.y, t: performance.now() });
      requestLive(); return;
    }
    const s: StrokeItem = {
      id: nextId(), tool: 'pen', penStyle: state.penStyle, color: state.penColor, size: state.penSize,
      opacity: state.penOpacity / 100, groupId: null,
      points: [{ x: world.x, y: world.y, p: e.pressure > 0 ? e.pressure : 0.5 }],
      bbox: bboxPoints([world], state.penSize + 3),
    };
    s.path = buildPath(s.points);
    liveStroke = s;
    requestLive(); return;
  }
  if (state.tool === 'select') {
    const hit = hitTest(world);
    if (hit && state.selection.includes(hit)) {
      dragSelect = { last: world, dx: 0, dy: 0 };
    } else if (hit) {
      state.selection = expandToGroups([hit]); updateSelBar(); requestLive();
      dragSelect = { last: world, dx: 0, dy: 0 };
    } else {
      state.selection = []; updateSelBar();
      marquee = { x0: world.x, y0: world.y, x1: world.x, y1: world.y };
      requestLive();
    }
    const lx = e.clientX, ly = e.clientY;
    longPress = {
      x: lx, y: ly,
      timer: window.setTimeout(() => { longPress = null; marquee = null; dragSelect = null; openCtx(lx, ly, world); }, 450),
    };
  }
});

stage.addEventListener('pointermove', e => {
  if (longPress && Math.hypot(e.clientX - longPress.x, e.clientY - longPress.y) > 8) {
    clearTimeout(longPress.timer); longPress = null;
  }
  if (panStart) {
    if (!state.panLockX) state.pan.x = panOrigin.x + (e.clientX - panStart.x);
    state.pan.y = panOrigin.y + (e.clientY - panStart.y);
    renderer.drawGrid(state); updateSelBar(); requestRender(); return;
  }
  const world = screenToWorld(e.clientX, e.clientY);
  if (state.tool === 'pen' && state.penStyle === 'laser' && e.buttons !== 0) {
    laserTrail.push({ x: world.x, y: world.y, t: performance.now() });
    requestLive(); return;
  }
  if (state.tool === 'eraser' && e.buttons !== 0) {
    const res = splitStrokesByEraser(state.items, world.x, world.y, state.eraserSize / state.zoom, state.eraserMode, nextId);
    if (res.changed) { state.items = res.nextItems; requestRender(); scheduleSave(); }
    return;
  }
  if (liveShape) {
    liveShape = makeShape(liveShape.shape, liveShape.x0, liveShape.y0, world.x, world.y, liveShape.size, liveShape.color);
    requestLive(); return;
  }
  if (liveStroke) {
    const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    for (const s of samples) {
      let w = screenToWorld(s.clientX, s.clientY);
      if (state.rulerEnabled && Math.abs(s.clientY - state.rulerY) < 24) {
        w = { x: w.x, y: (state.rulerY - state.pan.y) / state.zoom };
      }
      liveStroke.points.push({ x: w.x, y: w.y, p: s.pressure > 0 ? s.pressure : 0.5 });
    }
    liveStroke.path = buildPath(liveStroke.points);
    requestLive(); return;
  }
  if (marquee) { marquee.x1 = world.x; marquee.y1 = world.y; requestLive(); return; }
  if (dragSelect) {
    const dx = world.x - dragSelect.last.x, dy = world.y - dragSelect.last.y;
    for (const it of state.selection) translateItem(it, dx, dy);
    dragSelect.last = world; dragSelect.dx += dx; dragSelect.dy += dy;
    updateSelBar(); requestRender();
  }
});

window.addEventListener('pointerup', () => {
  if (longPress) { clearTimeout(longPress.timer); longPress = null; }
  panStart = null;
  if (liveShape) {
    state.items.push(liveShape); pushAction({ type: 'add', item: liveShape });
    liveShape = null; requestRender();
  }
  if (liveStroke) {
    const s = liveStroke;
    s.bbox = bboxPoints(s.points, (s.penStyle === 'highlighter' ? s.size * 1.6 : s.size / 2) + 3);
    liveStroke = null;
    state.items.push(s); pushAction({ type: 'add', item: s });
    requestRender();
    if (state.ocrEnabled) queueOcr(s);
  }
  if (marquee) {
    const x0 = Math.min(marquee.x0, marquee.x1), x1 = Math.max(marquee.x0, marquee.x1);
    const y0 = Math.min(marquee.y0, marquee.y1), y1 = Math.max(marquee.y0, marquee.y1);
    if (x1 - x0 > 3 || y1 - y0 > 3) {
      state.selection = expandToGroups(state.items.filter(it => it.bbox.maxX >= x0 && it.bbox.minX <= x1 && it.bbox.maxY >= y0 && it.bbox.minY <= y1));
    }
    marquee = null; updateSelBar(); requestLive();
  }
  if (dragSelect) {
    if (dragSelect.dx || dragSelect.dy) pushAction({ type: 'move', items: state.selection.slice(), dx: dragSelect.dx, dy: dragSelect.dy });
    dragSelect = null;
  }
});

// ---------- File Manager & Persistence ----------
function makeThumbnail(): string {
  const c = document.createElement('canvas'); c.width = 240; c.height = 150;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = state.bgColor || renderer.theme.bg; ctx.fillRect(0, 0, 240, 150);
  if (state.items.length) {
    const ub = unionBBox(state.items);
    const bw = Math.max(80, ub.maxX - ub.minX + 40), bh = Math.max(50, ub.maxY - ub.minY + 40);
    const s = Math.min(220 / bw, 130 / bh, 2);
    ctx.setTransform(s, 0, 0, s, (240 - bw * s) / 2 - (ub.minX - 20) * s, (150 - bh * s) / 2 - (ub.minY - 20) * s);
    renderer.drawItems(ctx, state.items, null);
  }
  return c.toDataURL('image/jpeg', 0.72);
}

function scheduleSave(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveCurrentFrame(), 1000);
}

async function saveCurrentFrame(): Promise<void> {
  if (!currentFrameId) return;
  const ex = frames.find(f => f.id === currentFrameId);
  const snap: FrameRecord = {
    id: currentFrameId, name: ex?.name || `Board ${frames.length + 1}`, folder: ex?.folder || 'General',
    updatedAt: Date.now(), bgStyle: state.bgStyle, bgColor: state.bgColor, lineColor: state.lineColor,
    pan: { ...state.pan }, zoom: state.zoom, items: state.items.map(serializeItem), thumbnail: makeThumbnail(),
  };
  const idx = frames.findIndex(f => f.id === currentFrameId);
  if (idx > -1) frames[idx] = snap; else frames.unshift(snap);
  await storage.put(snap, frames);
}

function loadFrame(id: string): void {
  const f = frames.find(x => x.id === id); if (!f) return;
  currentFrameId = f.id; state.bgStyle = f.bgStyle; state.bgColor = f.bgColor; state.lineColor = f.lineColor;
  state.pan = { ...f.pan }; state.zoom = f.zoom; state.items = f.items.map(c => hydrateItem(c));
  state.selection = []; state.undoStack = []; state.redoStack = [];
  renderer.drawGrid(state); updateSelBar(); requestRender();
  document.getElementById('zoomval')!.textContent = Math.round(state.zoom * 100) + '%';
}

function renderFM(): void {
  const q = (document.getElementById('fm-search') as HTMLInputElement).value.trim().toLowerCase();
  const list = frames.filter(f => !q || f.name.toLowerCase().includes(q) || f.folder.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const body = document.getElementById('fm-list')!;
  body.innerHTML = '';
  for (const f of list) {
    const card = document.createElement('div');
    card.className = 'fm-card' + (f.id === currentFrameId ? ' active' : '');
    const img = document.createElement('img'); if (f.thumbnail) img.src = f.thumbnail;
    const meta = document.createElement('div'); meta.className = 'meta';
    meta.innerHTML = `<strong>${f.name}</strong><span>${f.items.length}</span>`;
    const acts = document.createElement('div'); acts.className = 'acts';
    const bRen = document.createElement('button'); bRen.textContent = 'Rename';
    const bExp = document.createElement('button'); bExp.textContent = 'JSON';
    const bDel = document.createElement('button'); bDel.textContent = 'Del';
    bRen.onclick = async e => { e.stopPropagation(); const n = prompt('Name:', f.name); if (n?.trim()) { f.name = n.trim(); await storage.put(f, frames); renderFM(); } };
    bExp.onclick = e => {
      e.stopPropagation();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(f, null, 2)], { type: 'application/json' }));
      a.download = `${f.name.replace(/\W+/g, '-')}.slate.json`; a.click();
    };
    bDel.onclick = async e => {
      e.stopPropagation();
      if (frames.length <= 1) return;
      frames = frames.filter(x => x.id !== f.id); await storage.delete(f.id, frames);
      if (currentFrameId === f.id) loadFrame(frames[0].id);
      renderFM();
    };
    acts.append(bRen, bExp, bDel);
    card.append(img, meta, acts);
    card.onclick = async () => { await saveCurrentFrame(); loadFrame(f.id); document.getElementById('fm-backdrop')!.classList.remove('open'); };
    body.appendChild(card);
  }
  const bytes = frames.reduce((s, f) => s + JSON.stringify(f).length, 0);
  document.getElementById('fm-stats')!.textContent = `${list.length} / ${frames.length} boards`;
  document.getElementById('fm-storage')!.textContent = `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ---------- UI Wiring ----------
document.querySelectorAll('.tbtn[data-tool]').forEach(b => {
  b.addEventListener('click', () => setTool((b as HTMLElement).dataset.tool as ToolType));
});
document.getElementById('btn-ruler')!.addEventListener('click', e => {
  state.rulerEnabled = !state.rulerEnabled;
  (e.currentTarget as HTMLElement).classList.toggle('active', state.rulerEnabled);
  requestLive(); showHint(state.rulerEnabled ? 'Ruler guide ON' : 'Ruler guide OFF');
});
document.getElementById('btn-ocr')!.addEventListener('click', () => {
  state.ocrEnabled = !state.ocrEnabled;
  document.getElementById('btn-ocr')!.classList.toggle('active', state.ocrEnabled);
  document.getElementById('ocr-pill')!.classList.toggle('show', state.ocrEnabled);
  showHint(state.ocrEnabled ? 'Web-Worker OCR ON (=, ≤, ⊕, 0–9, A–Z)' : 'OCR OFF');
});
document.getElementById('btn-undo')!.addEventListener('click', undo);
document.getElementById('btn-redo')!.addEventListener('click', redo);
document.getElementById('btn-record')!.addEventListener('click', () => void recorder.toggle());
document.getElementById('btn-settings')!.addEventListener('click', () => document.getElementById('pop-settings')!.classList.toggle('open'));
document.getElementById('btn-fm')!.addEventListener('click', async () => { await saveCurrentFrame(); renderFM(); document.getElementById('fm-backdrop')!.classList.add('open'); });
document.getElementById('fm-close')!.addEventListener('click', () => document.getElementById('fm-backdrop')!.classList.remove('open'));
document.getElementById('fm-search')!.addEventListener('input', renderFM);
document.getElementById('fm-new')!.addEventListener('click', async () => {
  await saveCurrentFrame();
  const f: FrameRecord = { id: 'fr_' + Date.now(), name: `Board ${frames.length + 1}`, folder: 'General', updatedAt: Date.now(), bgStyle: state.bgStyle, bgColor: null, lineColor: null, pan: { x: 0, y: 0 }, zoom: 1, items: [], thumbnail: '' };
  frames.unshift(f); await storage.put(f, frames); loadFrame(f.id);
  document.getElementById('fm-backdrop')!.classList.remove('open');
});
document.getElementById('fm-backup')!.addEventListener('click', async () => {
  await saveCurrentFrame();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ type: 'slate-backup', frames }, null, 2)], { type: 'application/json' }));
  a.download = `slate-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
});
document.getElementById('fm-import')!.addEventListener('click', () => document.getElementById('fm-import-input')!.click());
document.getElementById('fm-import-input')!.addEventListener('change', async e => {
  const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const arr = Array.isArray(data.frames) ? data.frames : [data];
    for (const raw of arr) {
      if (!Array.isArray(raw.items)) continue;
      const f: FrameRecord = { ...raw, id: 'fr_' + Date.now() + Math.random(), updatedAt: Date.now() };
      frames.unshift(f); await storage.put(f, frames);
    }
    renderFM(); showHint('Imported!');
  } catch { showHint('Invalid JSON file'); }
});

function zoomAt(cx: number, cy: number, newZoom: number): void {
  const z = clamp(newZoom, 0.1, 8);
  const wx = (cx - state.pan.x) / state.zoom;
  const wy = (cy - state.pan.y) / state.zoom;
  state.zoom = z;
  state.pan.x = cx - wx * z;
  state.pan.y = cy - wy * z;
  document.getElementById('zoomval')!.textContent = Math.round(z * 100) + '%';
  renderer.drawGrid(state);
  updateSelBar();
  requestRender();
}

function resetZoom(): void {
  state.zoom = 1;
  state.pan = { x: 0, y: 0 };
  document.getElementById('zoomval')!.textContent = '100%';
  renderer.drawGrid(state);
  updateSelBar();
  requestRender();
}

stage.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const factor = Math.exp(-e.deltaY * 0.008);
    zoomAt(e.clientX, e.clientY, state.zoom * factor);
  } else {
    if (!state.panLockX) state.pan.x -= e.deltaX;
    state.pan.y -= e.deltaY;
    renderer.drawGrid(state);
    updateSelBar();
    requestRender();
  }
}, { passive: false });

document.getElementById('btn-zoomin')!.addEventListener('click', () => zoomAt(innerWidth / 2, innerHeight / 2, state.zoom * 1.2));
document.getElementById('btn-zoomout')!.addEventListener('click', () => zoomAt(innerWidth / 2, innerHeight / 2, state.zoom / 1.2));
document.getElementById('btn-zoomlabel')!.addEventListener('click', resetZoom);

document.getElementById('sel-pen-style')!.addEventListener('change', e => { state.penStyle = (e.target as HTMLSelectElement).value as AppState['penStyle']; });
document.getElementById('inp-color')!.addEventListener('input', e => { state.penColor = (e.target as HTMLInputElement).value; });
document.getElementById('inp-size')!.addEventListener('input', e => { state.penSize = +(e.target as HTMLInputElement).value; });
document.getElementById('sel-eraser-mode')!.addEventListener('change', e => { state.eraserMode = (e.target as HTMLSelectElement).value as AppState['eraserMode']; });
document.getElementById('sel-ocr-engine')!.addEventListener('change', e => {
  ocrEngine = (e.target as HTMLSelectElement).value as 'paddle' | 'fast' | 'neural';
  const lbl = ocrEngine === 'paddle' ? 'PaddleOCR (PP-OCRv4 ONNX)' : ocrEngine === 'neural' ? 'Tesseract.js (WASM)' : 'Fast Math + A–Z';
  showHint(`OCR Engine: ${lbl}`);
});
document.getElementById('sel-ocr-mode')!.addEventListener('change', e => { state.ocrMode = (e.target as HTMLSelectElement).value as AppState['ocrMode']; });
document.getElementById('sel-rec-fps')!.addEventListener('change', e => { recorder.targetFps = +(e.target as HTMLSelectElement).value; });
document.getElementById('sel-bg-style')!.addEventListener('change', e => { state.bgStyle = (e.target as HTMLSelectElement).value as AppState['bgStyle']; renderer.drawGrid(state); scheduleSave(); });
document.getElementById('btn-theme')!.addEventListener('click', () => {
  const root = document.documentElement;
  root.setAttribute('data-theme', root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  renderer.refreshTheme(); renderer.drawGrid(state); requestRender();
});
document.getElementById('btn-clear')!.addEventListener('click', () => {
  if (!state.items.length) return;
  pushAction({ type: 'delete', removed: state.items.map((item, index) => ({ item, index })) });
  state.items = []; state.selection = []; updateSelBar(); requestRender();
});
document.getElementById('btn-export-png')!.addEventListener('click', () => {
  const out = document.createElement('canvas'); out.width = gridCanvas.width; out.height = gridCanvas.height;
  const c = out.getContext('2d')!; c.drawImage(gridCanvas, 0, 0); c.drawImage(drawCanvas, 0, 0);
  const a = document.createElement('a'); a.href = out.toDataURL('image/png'); a.download = 'slate-export.png'; a.click();
});

// Selection bar + context menu actions
document.getElementById('sb-cut')!.addEventListener('click', cutSel);
document.getElementById('sb-copy')!.addEventListener('click', copySel);
document.getElementById('sb-group')!.addEventListener('click', groupSel);
document.getElementById('sb-ungroup')!.addEventListener('click', ungroupSel);
document.getElementById('sb-front')!.addEventListener('click', () => reorderSel(true));
document.getElementById('sb-back')!.addEventListener('click', () => reorderSel(false));
document.getElementById('sb-ocr')!.addEventListener('click', () => void runOcrOnStrokes(state.selection.filter((i): i is StrokeItem => i.tool === 'pen'), true));
document.getElementById('sb-delete')!.addEventListener('click', deleteSel);

document.getElementById('ctx-cut')!.addEventListener('click', cutSel);
document.getElementById('ctx-copy')!.addEventListener('click', copySel);
document.getElementById('ctx-paste')!.addEventListener('click', pasteClip);
document.getElementById('ctx-group')!.addEventListener('click', groupSel);
document.getElementById('ctx-ungroup')!.addEventListener('click', ungroupSel);
document.getElementById('ctx-front')!.addEventListener('click', () => reorderSel(true));
document.getElementById('ctx-back')!.addEventListener('click', () => reorderSel(false));
document.getElementById('ctx-ocr')!.addEventListener('click', () => { closeCtx(); void runOcrOnStrokes(state.selection.filter((i): i is StrokeItem => i.tool === 'pen'), true); });
document.getElementById('ctx-delete')!.addEventListener('click', deleteSel);

document.addEventListener('pointerdown', e => {
  if (!(e.target as HTMLElement).closest('#ctx-menu') && performance.now() - ctxJustOpenedAt > 250) closeCtx();
});

window.addEventListener('keydown', e => {
  if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (e.code === 'Space') spaceHeld = true;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'x') { e.preventDefault(); cutSel(); return; }
  if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); copySel(); return; }
  if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteClip(); return; }
  if (mod && e.key.toLowerCase() === 'g') { e.preventDefault(); e.shiftKey ? ungroupSel() : groupSel(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { deleteSel(); return; }
  if (e.key.toLowerCase() === 'o') document.getElementById('btn-ocr')!.click();
  if (e.key.toLowerCase() === 'm') document.getElementById('btn-fm')!.click();
  if (e.key.toLowerCase() === 'r') void recorder.toggle();
  if (e.key.toLowerCase() === 'p') setTool('pen');
  if (e.key.toLowerCase() === 'e') setTool('eraser');
  if (e.key.toLowerCase() === 'v') setTool('select');
  if (e.key.toLowerCase() === 'h') setTool('hand');
  if (e.key === '+' || e.key === '=') zoomAt(innerWidth / 2, innerHeight / 2, state.zoom * 1.2);
  if (e.key === '-' || e.key === '_') zoomAt(innerWidth / 2, innerHeight / 2, state.zoom / 1.2);
  if (e.key === '0') resetZoom();
});
window.addEventListener('keyup', e => { if (e.code === 'Space') spaceHeld = false; });

window.addEventListener('resize', resize);
resize();
void (async () => {
  await storage.init();
  frames = await storage.getAll();
  if (!frames.length) {
    const first: FrameRecord = {
      id: 'fr_' + Date.now(), name: 'Board 1', folder: 'General', updatedAt: Date.now(),
      bgStyle: 'dot', bgColor: null, lineColor: null, pan: { x: 0, y: 0 }, zoom: 1, items: [], thumbnail: '',
    };
    frames.push(first);
    await storage.put(first, frames);
  }
  loadFrame(frames[0].id);
  showHint('Slate TypeScript ready · O for OCR · M for File Manager', 3000);
})();
