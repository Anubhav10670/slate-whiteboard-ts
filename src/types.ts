export type ToolType = 'pen' | 'eraser' | 'select' | 'hand' | 'text' | 'sticky' | 'rect' | 'circle' | 'arrow';
export type PenStyle = 'pen' | 'calligraphy' | 'highlighter' | 'dashed' | 'laser';
export type BgStyle = 'plain' | 'dot' | 'grid' | 'lines';
export type OCRMode = 'all' | 'math' | 'letters';
export type EraserMode = 'split' | 'stroke';

export interface Point {
  x: number;
  y: number;
  p?: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BaseItem {
  id: number;
  groupId: string | null;
  color: string;
  opacity: number;
  bbox: BBox;
}

export interface StrokeItem extends BaseItem {
  tool: 'pen';
  penStyle: PenStyle;
  size: number;
  points: Point[];
  path?: Path2D;
  tailPath?: Path2D | null;
  liveIndex?: number;
  snapped?: boolean;
}

export interface TextItem extends BaseItem {
  tool: 'text';
  text: string;
  x: number;
  y: number;
  fontSize: number;
}

export interface StickyItem extends BaseItem {
  tool: 'sticky';
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
}

export interface ShapeItem extends BaseItem {
  tool: 'shape';
  shape: 'rect' | 'circle' | 'arrow' | 'line';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  size: number;
}

export type BoardItem = StrokeItem | TextItem | StickyItem | ShapeItem;

export type SerializedItem =
  | { tool: 'pen'; penStyle: PenStyle; color: string; size: number; opacity: number; points: Point[]; groupId: string | null }
  | { tool: 'text'; text: string; x: number; y: number; fontSize: number; color: string; opacity: number; groupId: string | null }
  | { tool: 'sticky'; text: string; x: number; y: number; w: number; h: number; fill: string; color: string; opacity: number; groupId: string | null }
  | { tool: 'shape'; shape: ShapeItem['shape']; x0: number; y0: number; x1: number; y1: number; size: number; color: string; opacity: number; groupId: string | null };

export interface FrameRecord {
  id: string;
  name: string;
  folder: string;
  updatedAt: number;
  bgStyle: BgStyle;
  bgColor: string | null;
  lineColor: string | null;
  pan: { x: number; y: number };
  zoom: number;
  items: SerializedItem[];
  thumbnail: string;
}

export interface OCRCandidate {
  text: string;
  score: number;
  d?: number;
}

export type HistoryAction =
  | { type: 'add'; item: BoardItem }
  | { type: 'multiAdd'; items: BoardItem[] }
  | { type: 'delete'; removed: { item: BoardItem; index: number }[] }
  | { type: 'replace'; removed: { item: BoardItem; index: number }[]; created: BoardItem[] }
  | { type: 'move'; items: BoardItem[]; dx: number; dy: number }
  | { type: 'group'; entries: { item: BoardItem; prevGroupId: string | null }[]; groupId: string }
  | { type: 'ungroup'; entries: { item: BoardItem; prevGroupId: string | null }[] }
  | { type: 'zorder'; before: BoardItem[]; after: BoardItem[] };

export interface AppState {
  tool: ToolType;
  penStyle: PenStyle;
  eraserMode: EraserMode;
  shapeSnap: boolean;
  rulerEnabled: boolean;
  rulerY: number;
  pan: { x: number; y: number };
  zoom: number;
  penColor: string;
  penSize: number;
  penOpacity: number;
  eraserSize: number;
  bgStyle: BgStyle;
  bgColor: string | null;
  lineColor: string | null;
  panLockX: boolean;
  ocrEnabled: boolean;
  ocrMode: OCRMode;
  ocrDelay: number;
  items: BoardItem[];
  selection: BoardItem[];
  clipboard: SerializedItem[];
  undoStack: HistoryAction[];
  redoStack: HistoryAction[];
}

export interface LaserPoint {
  x: number;
  y: number;
  t: number;
}

export function unionBBox(list: { bbox: BBox }[]): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of list) {
    if (s.bbox.minX < minX) minX = s.bbox.minX;
    if (s.bbox.maxX > maxX) maxX = s.bbox.maxX;
    if (s.bbox.minY < minY) minY = s.bbox.minY;
    if (s.bbox.maxY > maxY) maxY = s.bbox.maxY;
  }
  return { minX, minY, maxX, maxY };
}

export function clamp(v: number, a: number, b: number): number {
  return Math.min(b, Math.max(a, v));
}

export function bboxPoints(points: Point[], pad: number): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}
