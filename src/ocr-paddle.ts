import { unionBBox, type OCRCandidate, type StrokeItem } from './types';

/**
 * In-browser PaddleOCR (PP-OCRv4) powered by @gutenye/ocr-browser + onnxruntime-web.
 * Models are served locally from ./ocr-models/ for 100% offline, zero-CDN inference.
 */
export class PaddleOCR {
  private instance: { detect: (img: string) => Promise<{ texts: { text: string; mean?: number }[] }> } | null = null;
  private initPromise: Promise<void> | null = null;
  public loading = false;

  private async ensureReady(): Promise<void> {
    if (this.instance) return;
    if (this.initPromise) return this.initPromise;
    this.loading = true;
    this.initPromise = (async () => {
      // Use an absolute URL so Vite's pre-bundled module doesn't resolve relative to node_modules/.vite/deps/
      const ort = await import('onnxruntime-web');
      ort.env.wasm.wasmPaths = new URL('ort/', window.location.href).href;
      ort.env.wasm.numThreads = 1;

      const mod = await import('@gutenye/ocr-browser');
      const Ocr = (mod as unknown as { default: { create: (cfg: Record<string, unknown>) => Promise<any> } }).default;
      this.instance = await Ocr.create({
        models: {
          detectionPath: './ocr-models/ch_PP-OCRv4_det_infer.onnx',
          recognitionPath: './ocr-models/ch_PP-OCRv4_rec_infer.onnx',
          dictionaryPath: './ocr-models/ppocr_keys_v1.txt',
        },
      });
      this.loading = false;
    })();
    return this.initPromise;
  }

  private rasterizeToDataURL(strokes: StrokeItem[]): string {
    const ub = unionBBox(strokes);
    const pad = 32;
    const rawW = Math.max(48, ub.maxX - ub.minX);
    const rawH = Math.max(48, ub.maxY - ub.minY);
    const scale = Math.min(3.5, Math.max(1.8, 220 / Math.max(rawW, rawH)));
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
    return cv.toDataURL('image/png');
  }

  async recognize(strokes: StrokeItem[]): Promise<OCRCandidate[]> {
    if (!strokes.length) return [];
    await this.ensureReady();
    if (!this.instance) return [];
    const dataUrl = this.rasterizeToDataURL(strokes);
    const res = await this.instance.detect(dataUrl);
    const lines = res?.texts;
    if (!lines || !lines.length) return [];
    const text = lines.map(l => l.text).join(' ').trim();
    const mean = lines.reduce((s, l) => s + (l.mean ?? 0.8), 0) / lines.length;
    if (!text) return [];
    return [{ text, score: mean }];
  }
}
