import type { CanvasRenderer } from './renderer';
import type { AppState, BoardItem, LaserPoint } from './types';

interface RecConfig {
  mime: string;
  w: number;
  h: number;
  bps: number;
  caps: string;
}

const REC_TIERS = [
  { w: 1920, h: 1080, bps: 7e6 },
  { w: 1280, h: 720, bps: 4.5e6 },
  { w: 960, h: 540, bps: 2.4e6 },
];

const REC_MIMES = [
  'video/mp4;codecs=avc1.640028',
  'video/webm;codecs=h264',
  'video/webm;codecs=vp8',
  'video/webm;codecs=vp9',
  'video/mp4',
  'video/webm',
];

export class ScreenRecorder {
  public targetFps = 60;
  public active = false;
  private mr: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private timer = 0;
  private uiTimer = 0;
  private chunks: Blob[] = [];
  private fps = 60;
  private interval = 1000 / 60;
  private next = 0;
  private slow = 0;
  private t0 = 0;
  private lastFrameAt = 0;
  private manual = false;
  private stopping = false;

  private out: HTMLCanvasElement | null = null;
  private octx: CanvasRenderingContext2D | null = null;
  private base: HTMLCanvasElement | null = null;
  private bctx: CanvasRenderingContext2D | null = null;
  private sRev = -1;
  private sLive = -1;
  private sViewKey = '';

  constructor(
    private renderer: CanvasRenderer,
    private getState: () => AppState,
    private getLiveItem: () => BoardItem | null,
    private getLaser: () => LaserPoint[],
    private getStaticRev: () => number,
    private consumeDirty: () => boolean,
    private onUI: (on: boolean, label?: string) => void,
    private onHint: (msg: string) => void
  ) {}

  private async pickConfig(portrait: boolean): Promise<RecConfig> {
    const sup = REC_MIMES.filter(m => MediaRecorder.isTypeSupported(m));
    let fallback: RecConfig | null = null;
    for (const t of REC_TIERS) {
      const w = portrait ? t.h : t.w;
      const h = portrait ? t.w : t.h;
      let smooth: RecConfig | null = null;
      let ok: RecConfig | null = null;
      for (const mime of sup) {
        let info: MediaCapabilitiesEncodingInfo | null = null;
        try {
          if (navigator.mediaCapabilities?.encodingInfo) {
            info = await navigator.mediaCapabilities.encodingInfo({
              type: 'record',
              video: { contentType: mime, width: w, height: h, bitrate: t.bps, framerate: this.targetFps },
            });
          }
        } catch { /* ignore */ }
        const cfg: RecConfig = { mime, w, h, bps: t.bps, caps: 'unverified' };
        if (!info) { if (!ok) ok = cfg; continue; }
        if (!info.supported) continue;
        if (info.smooth && info.powerEfficient) return { ...cfg, caps: 'smooth+powerEfficient' };
        if (info.smooth && !smooth) smooth = { ...cfg, caps: 'smooth' };
        if (!ok) ok = { ...cfg, caps: 'supported' };
      }
      if (smooth) return smooth;
      if (ok && ok.caps === 'unverified') return ok;
      if (ok && !fallback) fallback = ok;
    }
    const last = REC_TIERS[REC_TIERS.length - 1];
    return fallback || { mime: sup[0] || '', w: portrait ? last.h : last.w, h: portrait ? last.w : last.h, bps: last.bps, caps: 'last-resort' };
  }

  async toggle(): Promise<void> {
    if (this.active) this.stop();
    else await this.start();
  }

  async start(): Promise<void> {
    if (this.active) return;
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
      this.onHint("Recording isn't supported in this browser");
      return;
    }
    try {
      const cfg = await this.pickConfig(innerHeight > innerWidth);
      this.out = document.createElement('canvas');
      this.out.width = cfg.w;
      this.out.height = cfg.h;
      this.octx = this.out.getContext('2d', { alpha: false });

      this.base = document.createElement('canvas');
      this.base.width = cfg.w;
      this.base.height = cfg.h;
      this.bctx = this.base.getContext('2d', { alpha: false });

      this.stream = this.out.captureStream(0);
      this.track = this.stream.getVideoTracks()[0] || null;
      this.manual = !!(this.track && 'requestFrame' in this.track);
      if (!this.manual) {
        this.stream.getTracks().forEach(t => t.stop());
        this.stream = this.out.captureStream(this.targetFps);
        this.track = this.stream.getVideoTracks()[0] || null;
      }

      const opts: MediaRecorderOptions = { videoBitsPerSecond: cfg.bps };
      if (cfg.mime) opts.mimeType = cfg.mime;
      try {
        this.mr = new MediaRecorder(this.stream, opts);
      } catch {
        delete opts.mimeType;
        this.mr = new MediaRecorder(this.stream, opts);
      }

      this.chunks = [];
      this.fps = this.targetFps;
      this.interval = 1000 / this.fps;
      this.slow = 0;
      this.stopping = false;
      this.sRev = -1;
      this.sLive = -1;
      this.sViewKey = '';
      this.t0 = Date.now();
      this.lastFrameAt = 0;
      this.active = true;

      this.mr.ondataavailable = e => { if (e.data && e.data.size) this.chunks.push(e.data); };
      this.mr.onerror = () => { this.onHint('Recording error — saving captured video'); this.stop(); };
      this.mr.onstop = () => this.finish(cfg.mime);
      if (this.track) this.track.onended = () => this.stop();
      this.mr.start(2000);

      this.onUI(true, '0:00');
      this.uiTimer = window.setInterval(() => {
        const s = Math.floor((Date.now() - this.t0) / 1000);
        this.onUI(true, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
      }, 500);
      this.next = performance.now();
      this.renderFrame();
      this.tick();
      this.onHint(`Recording at ${this.fps} fps (${cfg.w}×${cfg.h})`);
    } catch {
      this.cleanup();
      this.onHint('Could not start recording on this device');
    }
  }

  private renderFrame(): void {
    if (!this.out || !this.octx || !this.base || !this.bctx) return;
    const state = this.getState();
    const lv = this.getLiveItem();
    const W = this.out.width, H = this.out.height;
    const k = Math.min(W / innerWidth, H / innerHeight);
    const vw = innerWidth * k, vh = innerHeight * k;
    const ox = (W - vw) / 2, oy = (H - vh) / 2;
    const viewKey = `${state.zoom}|${state.pan.x}|${state.pan.y}|${k}|${state.bgStyle}|${state.bgColor}|${state.lineColor}|${this.renderer.theme.bg}`;
    const rev = this.getStaticRev();
    const lid = lv ? lv.id : 0;

    if (this.sRev !== rev || this.sLive !== lid || this.sViewKey !== viewKey) {
      const b = this.bctx;
      b.setTransform(1, 0, 0, 1, 0, 0);
      b.fillStyle = state.bgColor || this.renderer.theme.bg;
      b.fillRect(0, 0, W, H);
      this.renderer.paintBackground(b, ox, oy, vw, vh, k, ox, oy, state);
      b.save();
      b.beginPath(); b.rect(ox, oy, vw, vh); b.clip();
      b.setTransform(k * state.zoom, 0, 0, k * state.zoom, ox + k * state.pan.x, oy + k * state.pan.y);
      this.renderer.drawItems(b, state.items, lv);
      b.restore();
      this.sRev = rev; this.sLive = lid; this.sViewKey = viewKey;
    }

    const o = this.octx;
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.drawImage(this.base, 0, 0);
    if (lv) {
      o.save();
      o.beginPath(); o.rect(ox, oy, vw, vh); o.clip();
      o.setTransform(k * state.zoom, 0, 0, k * state.zoom, ox + k * state.pan.x, oy + k * state.pan.y);
      this.renderer.drawItems(o, [lv], null);
      o.restore();
    }
    const laser = this.getLaser();
    if (laser.length > 1) {
      const now = performance.now();
      o.save();
      o.beginPath(); o.rect(ox, oy, vw, vh); o.clip();
      o.setTransform(k * state.zoom, 0, 0, k * state.zoom, ox + k * state.pan.x, oy + k * state.pan.y);
      o.lineCap = 'round'; o.lineJoin = 'round';
      for (let i = 1; i < laser.length; i++) {
        const a = laser[i - 1], b = laser[i];
        const age = (now - b.t) / 1050;
        const alpha = Math.max(0, 1 - age);
        if (alpha <= 0) continue;
        o.strokeStyle = '#ff3b30'; o.globalAlpha = alpha * 0.85;
        o.lineWidth = (4 + 4 * (1 - age)) / state.zoom;
        o.beginPath(); o.moveTo(a.x, a.y); o.lineTo(b.x, b.y); o.stroke();
      }
      o.restore();
      o.globalAlpha = 1;
    }
  }

  private tick = (): void => {
    if (!this.active || this.stopping) return;
    const t0 = performance.now();
    const hasLaser = this.getLaser().length > 1;
    const didDraw = this.consumeDirty() || hasLaser;
    if (didDraw) {
      try { this.renderFrame(); } catch { /* ignore */ }
    }
    if (this.manual && this.track && (didDraw || t0 - this.lastFrameAt >= 250)) {
      try {
        (this.track as unknown as { requestFrame: () => void }).requestFrame();
        this.lastFrameAt = t0;
      } catch { /* ignore */ }
    }
    const work = performance.now() - t0;
    if (work > this.interval * 0.85) {
      if (++this.slow >= 30) {
        if (this.fps > 30) { this.fps = 30; this.interval = 1000 / 30; this.slow = 0; }
        else if (this.fps > 24) { this.fps = 24; this.interval = 1000 / 24; this.slow = 0; }
      }
    } else if (this.slow > 0) this.slow--;

    const now = performance.now();
    this.next += this.interval;
    if (this.next < now - this.interval) this.next = now;
    this.timer = window.setTimeout(this.tick, Math.max(0, this.next - now));
  };

  stop(): void {
    if (!this.active || this.stopping) return;
    this.stopping = true;
    clearTimeout(this.timer);
    clearInterval(this.uiTimer);
    this.onUI(false);
    try {
      if (this.mr && this.mr.state !== 'inactive') this.mr.stop();
      else this.finish();
    } catch {
      this.finish();
    }
  }

  private finish(fallbackMime?: string): void {
    const type = this.mr?.mimeType || fallbackMime || 'video/webm';
    const chunks = this.chunks;
    this.cleanup();
    const size = chunks.reduce((s, c) => s + c.size, 0);
    if (!size) { this.onHint('Recording was empty — nothing saved'); return; }
    const url = URL.createObjectURL(new Blob(chunks, { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `slate-ts-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${type.includes('mp4') ? 'mp4' : 'webm'}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    this.onHint('Recording saved to downloads');
  }

  private cleanup(): void {
    clearTimeout(this.timer);
    clearInterval(this.uiTimer);
    this.stream?.getTracks().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
    if (this.out) { this.out.width = this.out.height = 0; }
    if (this.base) { this.base.width = this.base.height = 0; }
    this.mr = null; this.stream = null; this.track = null;
    this.out = null; this.octx = null; this.base = null; this.bctx = null;
    this.active = false; this.stopping = false;
    this.onUI(false);
  }
}
