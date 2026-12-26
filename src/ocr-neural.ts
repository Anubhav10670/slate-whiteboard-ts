import { unionBBox, type OCRCandidate, type StrokeItem } from './types';

/**
 * Heavyweight Neural OCR engine backed by Tesseract.js (LSTM WASM).
 * Lazy-loaded only when the user enables "Neural AI" mode so initial page load
 * stays instant and the worker is reused across all subsequent recognitions.
 */
export class NeuralOCR {
  private worker: unknown | null = null;
  private initPromise: Promise<unknown> | null = null;
  public loading = false;

  private async ensureWorker(): Promise<any> {
    if (this.worker) return this.worker;
    if (this.initPromise) return this.initPromise;
    this.loading = true;
    this.initPromise = (async () => {
      const mod = await import('tesseract.js');
      const w = await mod.createWorker('eng');
      this.worker = w;
      this.loading = false;
      return w;
    })();
    return this.initPromise;
  }

  /** Renders strokes onto a crisp high-contrast padded white canvas for LSTM OCR. */
  private rasterize(strokes: StrokeItem[]): HTMLCanvasElement {
    const ub = unionBBox(strokes);
    const pad = 28;
    const rawW = Math.max(40, ub.maxX - ub.minX);
    const rawH = Math.max(40, ub.maxY - ub.minY);
    const scale = Math.min(3.5, Math.max(1.8, 180 / Math.max(rawW, rawH)));
    const w = Math.round(rawW * scale + pad * 2);
    const h = Math.round(rawH * scale + pad * 2);

    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#000000';
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.setTransform(scale, 0, 0, scale, pad - ub.minX * scale, pad - ub.minY * scale);

    for (const s of strokes) {
      if (s.points.length < 2) continue;
      c.lineWidth = Math.max(3.5, s.size * 1.15);
      c.beginPath();
      c.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length - 1; i++) {
        const mx = (s.points[i].x + s.points[i + 1].x) / 2;
        const my = (s.points[i].y + s.points[i + 1].y) / 2;
        c.quadraticCurveTo(s.points[i].x, s.points[i].y, mx, my);
      }
      const last = s.points[s.points.length - 1];
      c.lineTo(last.x, last.y);
      c.stroke();
    }
    return cv;
  }

  async recognize(strokes: StrokeItem[]): Promise<OCRCandidate[]> {
    if (!strokes.length) return [];
    const worker = await this.ensureWorker();
    const cv = this.rasterize(strokes);
    const res = await worker.recognize(cv);
    const text = (res?.data?.text || '').trim().replace(/\s+/g, ' ');
    const conf = typeof res?.data?.confidence === 'number' ? res.data.confidence / 100 : 0.7;
    if (!text) return [];
    return [{ text, score: conf }];
  }

  async dispose(): Promise<void> {
    if (this.worker && typeof (this.worker as { terminate?: () => Promise<void> }).terminate === 'function') {
      await (this.worker as { terminate: () => Promise<void> }).terminate();
    }
    this.worker = null;
    this.initPromise = null;
  }
}
