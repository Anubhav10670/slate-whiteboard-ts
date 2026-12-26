import { bboxPoints, type BoardItem, type Point, type StrokeItem } from './types';

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function buildPath(points: Point[]): Path2D {
  const p = new Path2D();
  if (points.length === 0) return p;
  if (points.length === 1) {
    p.moveTo(points[0].x, points[0].y);
    p.lineTo(points[0].x + 0.01, points[0].y);
    return p;
  }
  p.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const mx = (points[i].x + points[i + 1].x) / 2;
    const my = (points[i].y + points[i + 1].y) / 2;
    p.quadraticCurveTo(points[i].x, points[i].y, mx, my);
  }
  const last = points[points.length - 1];
  p.lineTo(last.x, last.y);
  return p;
}

/**
 * True vector path-splitting eraser (Apple Notes / GoodNotes style).
 * Cuts any stroke intersected by the eraser circle into clean remaining segments,
 * instead of stacking invisible destination-out strokes.
 */
export function splitStrokesByEraser(
  items: BoardItem[],
  ex: number,
  ey: number,
  radius: number,
  mode: 'split' | 'stroke',
  nextId: () => number
): { nextItems: BoardItem[]; changed: boolean } {
  let changed = false;
  const nextItems: BoardItem[] = [];

  for (const item of items) {
    if (item.tool !== 'pen') {
      nextItems.push(item);
      continue;
    }
    const b = item.bbox;
    if (ex + radius < b.minX || ex - radius > b.maxX || ey + radius < b.minY || ey - radius > b.maxY) {
      nextItems.push(item);
      continue;
    }
    const pts = item.points;
    let hitAny = false;
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i].x - ex, pts[i].y - ey) <= radius + item.size * 0.5) {
        hitAny = true;
        break;
      }
      if (i > 0 && distToSegment(ex, ey, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= radius + item.size * 0.5) {
        hitAny = true;
        break;
      }
    }
    if (!hitAny) {
      nextItems.push(item);
      continue;
    }
    changed = true;
    if (mode === 'stroke') {
      // Whole-stroke erase
      continue;
    }
    // Split into contiguous surviving point runs
    const runs: Point[][] = [];
    let cur: Point[] = [];
    for (const p of pts) {
      if (Math.hypot(p.x - ex, p.y - ey) <= radius + item.size * 0.45) {
        if (cur.length >= 2) runs.push(cur);
        cur = [];
      } else {
        cur.push(p);
      }
    }
    if (cur.length >= 2) runs.push(cur);

    for (const run of runs) {
      const pad = (item.penStyle === 'highlighter' ? item.size * 1.6 : item.size / 2) + 3;
      const seg: StrokeItem = {
        id: nextId(),
        tool: 'pen',
        penStyle: item.penStyle,
        color: item.color,
        size: item.size,
        opacity: item.opacity,
        groupId: item.groupId,
        points: run,
        path: buildPath(run),
        bbox: bboxPoints(run, pad),
      };
      nextItems.push(seg);
    }
  }

  return { nextItems, changed };
}
