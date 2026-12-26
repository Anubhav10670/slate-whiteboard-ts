import type { BBox, BoardItem } from './types';

/**
 * Lightweight uniform-grid spatial index for O(1) average viewport culling
 * and hit-testing on large boards (1,000+ strokes).
 */
export class SpatialIndex {
  private readonly cellSize: number;
  private cells = new Map<string, BoardItem[]>();

  constructor(cellSize = 256) {
    this.cellSize = cellSize;
  }

  private key(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  rebuild(items: BoardItem[]): void {
    this.cells.clear();
    for (const item of items) {
      this.insert(item);
    }
  }

  insert(item: BoardItem): void {
    const b = item.bbox;
    const x0 = Math.floor(b.minX / this.cellSize);
    const y0 = Math.floor(b.minY / this.cellSize);
    const x1 = Math.floor(b.maxX / this.cellSize);
    const y1 = Math.floor(b.maxY / this.cellSize);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = this.key(cx, cy);
        let bucket = this.cells.get(k);
        if (!bucket) {
          bucket = [];
          this.cells.set(k, bucket);
        }
        bucket.push(item);
      }
    }
  }

  query(box: BBox): BoardItem[] {
    const x0 = Math.floor(box.minX / this.cellSize);
    const y0 = Math.floor(box.minY / this.cellSize);
    const x1 = Math.floor(box.maxX / this.cellSize);
    const y1 = Math.floor(box.maxY / this.cellSize);
    const seen = new Set<number>();
    const out: BoardItem[] = [];
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const bucket = this.cells.get(this.key(cx, cy));
        if (!bucket) continue;
        for (const item of bucket) {
          if (seen.has(item.id)) continue;
          const b = item.bbox;
          if (b.maxX < box.minX || b.minX > box.maxX || b.maxY < box.minY || b.minY > box.maxY) continue;
          seen.add(item.id);
          out.push(item);
        }
      }
    }
    return out;
  }
}
