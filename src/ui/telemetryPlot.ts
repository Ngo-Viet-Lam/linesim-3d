export interface PlotSample {
  t: number;
  pwmLNorm: number; // -1..1
  pwmRNorm: number; // -1..1
  speedMs: number;  // 0..1.5
  errorNorm: number; // -1..1
}

export class TelemetryPlot {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private samples: PlotSample[] = [];
  private maxSamples = 240;
  private resizeObserver: ResizeObserver;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D không khả dụng');
    this.ctx = ctx;

    this.resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => this.draw());
    });
    this.resizeObserver.observe(canvas);
    this.draw();
  }

  public clear(): void {
    this.samples = [];
    this.draw();
  }

  public push(sample: PlotSample): void {
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
    this.draw();
  }

  public draw(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(10, Math.floor(rect.width));
    const h = Math.max(10, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) {
      this.canvas.width = w * dpr;
      this.canvas.height = h * dpr;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = '#080808';
    ctx.fillRect(0, 0, w, h);

    const padL = 36;
    const padR = 10;
    const padT = 10;
    const padB = 18;
    const plotW = Math.max(10, w - padL - padR);
    const plotH = Math.max(10, h - padT - padB);

    ctx.strokeStyle = '#1b1d22';
    ctx.lineWidth = 1;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#8f8f8f';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const levels = [
      { v: 1, label: '+1.0' },
      { v: 0.5, label: '+0.5' },
      { v: 0, label: '0.0' },
      { v: -0.5, label: '-0.5' },
      { v: -1, label: '-1.0' },
    ];
    for (const lv of levels) {
      const y = padT + (1 - lv.v) * 0.5 * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(lv.label, padL - 5, y);
    }

    if (this.samples.length < 2) {
      const msg = 'Đang chờ dữ liệu mô phỏng...';
      ctx.font = '11.5px "Be Vietnam Pro", sans-serif';
      const tw = ctx.measureText(msg).width;
      const bw = tw + 20;
      const bh = 24;
      const bx = padL + (plotW - bw) / 2;
      const by = padT + (plotH - bh) / 2;
      ctx.fillStyle = '#0d0d0d';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = '#262626';
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = '#b0b0b0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg, padL + plotW / 2, padT + plotH / 2);
      return;
    }

    const drawSeries = (color: string, getter: (s: PlotSample) => number, width = 1.35) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      const n = this.samples.length;
      for (let i = 0; i < n; i++) {
        const x = padL + (i / (this.maxSamples - 1)) * plotW;
        const val = Math.max(-1, Math.min(1, getter(this.samples[i])));
        const y = padT + (1 - val) * 0.5 * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries('#68a0e8', (s) => s.errorNorm, 1.45);
    drawSeries('#b94b58', (s) => s.pwmLNorm, 1.25);
    drawSeries('#479d83', (s) => s.pwmRNorm, 1.25);
    drawSeries('#d99b4e', (s) => Math.min(1, Math.max(0, s.speedMs / 1.5)), 1.25);
  }

  public dispose(): void {
    this.resizeObserver.disconnect();
  }
}
