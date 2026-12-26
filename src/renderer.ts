import { buildPath } from './eraser';
import type {
  AppState,
  BgStyle,
  BoardItem,
  LaserPoint,
  ShapeItem,
  StickyItem,
  StrokeItem,
  TextItem,
} from './types';

export interface ThemeColors {
  bg: string;
  dot: string;
  accent: string;
}

const TILE = 56;

export class CanvasRenderer {
  private gctx: CanvasRenderingContext2D;
  private sctx: CanvasRenderingContext2D;
  private lctx: CanvasRenderingContext2D;
  private tileCv: HTMLCanvasElement;
  private tilePat: CanvasPattern | null = null;
  private tileKey = '';
  public dpr = 1;
  public theme: ThemeColors = { bg: '#f6f5f3', dot: '#d7d4cd', accent: '#3a6ff0' };

  constructor(
    public gridCanvas: HTMLCanvasElement,
    public drawCanvas: HTMLCanvasElement,
    public liveCanvas: HTMLCanvasElement
  ) {
    this.gctx = gridCanvas.getContext('2d')!;
    this.sctx = drawCanvas.getContext('2d')!;
    this.lctx =
      (liveCanvas.getContext('2d', { desynchronized: true } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null) ||
      liveCanvas.getContext('2d')!;
    this.tileCv = document.createElement('canvas');
    this.tileCv.width = this.tileCv.height = TILE;
    this.refreshTheme();
  }

  refreshTheme(): void {
    const cs = getComputedStyle(document.documentElement);
    this.theme.bg = cs.getPropertyValue('--bg').trim() || '#f6f5f3';
    this.theme.dot = cs.getPropertyValue('--bg-dot').trim() || '#d7d4cd';
    this.theme.accent = cs.getPropertyValue('--accent').trim() || '#3a6ff0';
  }

  resize(width: number, height: number): void {
    this.dpr = Math.max(1, Math.min(2.5, window.devicePixelRatio || 1));
    for (const c of [this.gridCanvas, this.drawCanvas, this.liveCanvas]) {
      c.width = Math.round(width * this.dpr);
      c.height = Math.round(height * this.dpr);
    }
  }

  private ensureTile(style: BgStyle, color: string): void {
    const key = `${style}|${color}`;
    if (this.tileKey === key) return;
    this.tileKey = key;
    const c = this.tileCv.getContext('2d')!;
    c.clearRect(0, 0, TILE, TILE);
    c.fillStyle = c.strokeStyle = color;
    c.globalAlpha = 1;
    if (style === 'dot') {
      for (const [x, y] of [[0, 0], [TILE, 0], [0, TILE], [TILE, TILE]]) {
        c.beginPath();
        c.arc(x, y, 2.6, 0, Math.PI * 2);
        c.fill();
      }
    } else {
      c.lineWidth = 2;
      c.globalAlpha = 0.8;
      c.beginPath();
      if (style === 'grid') {
        c.moveTo(0, 0); c.lineTo(0, TILE);
        c.moveTo(TILE, 0); c.lineTo(TILE, TILE);
      }
      c.moveTo(0, 0); c.lineTo(TILE, 0);
      c.moveTo(0, TILE); c.lineTo(TILE, TILE);
      c.stroke();
      c.globalAlpha = 1;
    }
    this.tilePat = this.gctx.createPattern(this.tileCv, 'repeat');
  }

  paintBackground(
    c: CanvasRenderingContext2D,
    x0: number, y0: number, w: number, h: number,
    k: number, offX: number, offY: number, state: AppState
  ): void {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = state.bgColor || this.theme.bg;
    c.fillRect(x0, y0, w, h);
    if (state.bgStyle === 'plain') return;
    const spacing = 28 * state.zoom * k;
    if (spacing < 6) return;
    this.ensureTile(state.bgStyle, state.lineColor || this.theme.dot);
    if (!this.tilePat) return;
    const sc = spacing / TILE;
    const e = offX + state.pan.x * k;
    const f = offY + state.pan.y * k;
    c.setTransform(sc, 0, 0, sc, e, f);
    c.fillStyle = this.tilePat;
    c.fillRect((x0 - e) / sc, (y0 - f) / sc, w / sc, h / sc);
    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  drawGrid(state: AppState): void {
    this.paintBackground(this.gctx, 0, 0, this.gridCanvas.width, this.gridCanvas.height, this.dpr, 0, 0, state);
  }

  drawItems(c: CanvasRenderingContext2D, items: BoardItem[], skip?: BoardItem | null): void {
    let dashOn = false;
    for (const item of items) {
      if (item === skip) continue;
      if (item.tool === 'text') {
        if (dashOn) { c.setLineDash([]); dashOn = false; }
        this.drawText(c, item);
      } else if (item.tool === 'sticky') {
        if (dashOn) { c.setLineDash([]); dashOn = false; }
        this.drawSticky(c, item);
      } else if (item.tool === 'shape') {
        if (dashOn) { c.setLineDash([]); dashOn = false; }
        this.drawShape(c, item);
      } else {
        dashOn = this.drawStroke(c, item, dashOn);
      }
    }
    if (dashOn) c.setLineDash([]);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.lineCap = 'round';
  }

  private drawText(c: CanvasRenderingContext2D, s: TextItem): void {
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = s.opacity ?? 1;
    c.fillStyle = s.color;
    c.font = `600 ${s.fontSize}px -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const lines = s.text.split('\n');
    const lh = s.fontSize * 1.18;
    const y0 = s.y - ((lines.length - 1) * lh) / 2;
    for (let i = 0; i < lines.length; i++) {
      c.fillText(lines[i], s.x, y0 + i * lh);
    }
  }

  private drawSticky(c: CanvasRenderingContext2D, s: StickyItem): void {
    c.save();
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = s.opacity ?? 1;
    c.shadowColor = 'rgba(0,0,0,0.16)';
    c.shadowBlur = 14;
    c.shadowOffsetY = 5;
    c.fillStyle = s.fill;
    this.roundRect(c, s.x, s.y, s.w, s.h, 12);
    c.fill();
    c.shadowColor = 'transparent';
    c.strokeStyle = 'rgba(0,0,0,0.08)';
    c.lineWidth = 1;
    c.stroke();
    c.fillStyle = s.color || '#1c1c1a';
    c.font = `500 15px -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif`;
    c.textAlign = 'left';
    c.textBaseline = 'top';
    const pad = 14;
    const maxW = s.w - pad * 2;
    const rawLines = (s.text || 'Note…').split('\n');
    let y = s.y + pad;
    for (const raw of rawLines) {
      const words = raw.split(' ');
      let line = '';
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (c.measureText(test).width > maxW && line) {
          c.fillText(line, s.x + pad, y);
          line = word;
          y += 20;
        } else {
          line = test;
        }
      }
      if (line) {
        c.fillText(line, s.x + pad, y);
        y += 20;
      }
      if (y > s.y + s.h - pad) break;
    }
    c.restore();
  }

  private drawShape(c: CanvasRenderingContext2D, s: ShapeItem): void {
    c.save();
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = s.opacity ?? 1;
    c.strokeStyle = s.color;
    c.lineWidth = s.size;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const x = Math.min(s.x0, s.x1), y = Math.min(s.y0, s.y1);
    const w = Math.abs(s.x1 - s.x0), h = Math.abs(s.y1 - s.y0);
    c.beginPath();
    if (s.shape === 'rect') {
      this.roundRect(c, x, y, w, h, Math.min(8, w * 0.1, h * 0.1));
    } else if (s.shape === 'circle') {
      c.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    } else if (s.shape === 'line') {
      c.moveTo(s.x0, s.y0);
      c.lineTo(s.x1, s.y1);
    } else if (s.shape === 'arrow') {
      c.moveTo(s.x0, s.y0);
      c.lineTo(s.x1, s.y1);
      const ang = Math.atan2(s.y1 - s.y0, s.x1 - s.x0);
      const head = Math.max(12, s.size * 4);
      c.moveTo(s.x1, s.y1);
      c.lineTo(s.x1 - head * Math.cos(ang - 0.45), s.y1 - head * Math.sin(ang - 0.45));
      c.moveTo(s.x1, s.y1);
      c.lineTo(s.x1 - head * Math.cos(ang + 0.45), s.y1 - head * Math.sin(ang + 0.45));
    }
    c.stroke();
    c.restore();
  }

  private drawStroke(c: CanvasRenderingContext2D, s: StrokeItem, dashOn: boolean): boolean {
    const hi = s.penStyle === 'highlighter';
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = hi ? Math.min(s.opacity, 0.36) : s.opacity;

    if (s.penStyle === 'calligraphy') {
      if (dashOn) { c.setLineDash([]); dashOn = false; }
      const pts = s.points;
      c.strokeStyle = s.color;
      c.fillStyle = s.color;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      if (pts.length === 1) {
        c.beginPath();
        c.arc(pts[0].x, pts[0].y, s.size * 0.5, 0, Math.PI * 2);
        c.fill();
      } else {
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          const p = b.p ?? 0.5;
          c.lineWidth = Math.max(0.8, s.size * (0.45 + p * 1.15));
          c.beginPath();
          c.moveTo(a.x, a.y);
          c.lineTo(b.x, b.y);
          c.stroke();
        }
      }
      return dashOn;
    }

    const wantDash = s.penStyle === 'dashed';
    if (wantDash !== dashOn) {
      c.setLineDash(wantDash ? [s.size * 2.8, s.size * 2.1] : []);
      dashOn = wantDash;
    }
    c.lineCap = hi ? 'butt' : 'round';
    c.lineJoin = 'round';
    c.strokeStyle = s.color;
    c.lineWidth = hi ? s.size * 3.2 : s.size;
    if (!s.path) s.path = buildPath(s.points);
    if (!s.tailPath) {
      c.stroke(s.path);
    } else if (c.globalAlpha >= 1) {
      c.stroke(s.path);
      c.stroke(s.tailPath);
    } else {
      const m = new Path2D(s.path);
      m.addPath(s.tailPath);
      c.stroke(m);
    }
    return dashOn;
  }

  private roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  renderStatic(state: AppState, visibleItems: BoardItem[], skip?: BoardItem | null): void {
    const c = this.sctx;
    c.setTransform(this.dpr * state.zoom, 0, 0, this.dpr * state.zoom, this.dpr * state.pan.x, this.dpr * state.pan.y);
    c.clearRect(
      -state.pan.x / state.zoom,
      -state.pan.y / state.zoom,
      this.drawCanvas.width / (this.dpr * state.zoom),
      this.drawCanvas.height / (this.dpr * state.zoom)
    );
    this.drawItems(c, visibleItems, skip);
  }

  renderLive(
    state: AppState,
    liveItem: BoardItem | null,
    marquee: { x0: number; y0: number; x1: number; y1: number } | null,
    laserTrail: LaserPoint[]
  ): boolean {
    const c = this.lctx;
    c.setTransform(this.dpr * state.zoom, 0, 0, this.dpr * state.zoom, this.dpr * state.pan.x, this.dpr * state.pan.y);
    c.clearRect(
      -state.pan.x / state.zoom,
      -state.pan.y / state.zoom,
      this.liveCanvas.width / (this.dpr * state.zoom),
      this.liveCanvas.height / (this.dpr * state.zoom)
    );

    if (liveItem) {
      this.drawItems(c, [liveItem], null);
    }

    // Apple Notes-style horizontal Ruler / Straightedge guide
    if (state.rulerEnabled) {
      const y = (state.rulerY - state.pan.y) / state.zoom;
      const x0 = -state.pan.x / state.zoom;
      const w = this.liveCanvas.width / (this.dpr * state.zoom);
      c.save();
      c.fillStyle = 'rgba(255,255,255,0.22)';
      c.fillRect(x0, y - 22 / state.zoom, w, 44 / state.zoom);
      c.strokeStyle = this.theme.accent;
      c.lineWidth = 1.6 / state.zoom;
      c.beginPath();
      c.moveTo(x0, y);
      c.lineTo(x0 + w, y);
      c.stroke();
      c.restore();
    }

    let keepLaser = false;
    if (laserTrail.length) {
      const now = performance.now();
      for (let i = laserTrail.length - 1; i >= 0; i--) {
        if (now - laserTrail[i].t > 1050) laserTrail.splice(i, 1);
      }
      if (laserTrail.length > 1) {
        keepLaser = true;
        c.lineCap = 'round';
        c.lineJoin = 'round';
        for (let i = 1; i < laserTrail.length; i++) {
          const a = laserTrail[i - 1], b = laserTrail[i];
          const age = (now - b.t) / 1050;
          const alpha = Math.max(0, 1 - age);
          c.strokeStyle = '#ff3b30';
          c.globalAlpha = alpha * 0.85;
          c.lineWidth = (4 + 4 * (1 - age)) / state.zoom;
          c.beginPath();
          c.moveTo(a.x, a.y);
          c.lineTo(b.x, b.y);
          c.stroke();
        }
        const head = laserTrail[laserTrail.length - 1];
        c.globalAlpha = 1;
        c.fillStyle = '#fff';
        c.beginPath();
        c.arc(head.x, head.y, 4 / state.zoom, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = '#ff3b30';
        c.lineWidth = 3 / state.zoom;
        c.stroke();
      }
    }

    if (state.selection.length) {
      c.setLineDash([6 / state.zoom, 4 / state.zoom]);
      c.strokeStyle = this.theme.accent;
      c.lineWidth = 1.5 / state.zoom;
      for (const s of state.selection) {
        c.strokeRect(s.bbox.minX, s.bbox.minY, s.bbox.maxX - s.bbox.minX, s.bbox.maxY - s.bbox.minY);
      }
      c.setLineDash([]);
    }

    if (marquee) {
      c.setLineDash([5 / state.zoom, 4 / state.zoom]);
      c.strokeStyle = this.theme.accent;
      c.fillStyle = this.theme.accent;
      c.globalAlpha = 0.08;
      c.fillRect(marquee.x0, marquee.y0, marquee.x1 - marquee.x0, marquee.y1 - marquee.y0);
      c.globalAlpha = 1;
      c.lineWidth = 1.2 / state.zoom;
      c.strokeRect(marquee.x0, marquee.y0, marquee.x1 - marquee.x0, marquee.y1 - marquee.y0);
      c.setLineDash([]);
    }

    return keepLaser;
  }
}
