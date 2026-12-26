import { recognizeCandidatesFromPoints } from './ocr';
import type { OCRMode, Point } from './types';

interface OCRRequest {
  id: number;
  strokes: { points: Point[] }[];
  mode: OCRMode;
}

self.onmessage = (e: MessageEvent<OCRRequest>) => {
  const { id, strokes, mode } = e.data;
  const candidates = recognizeCandidatesFromPoints(strokes, mode);
  (self as unknown as Worker).postMessage({ id, candidates });
};
