import type { TrackId } from '../types';

export interface TrackOption {
  id: TrackId;
  label: string;
  description: string;
}

export const TRACK_OPTIONS: TrackOption[] = [
  {
    id: 'official',
    label: 'Giải đấu (Gốc)',
    description: 'Sa bàn chuẩn có nếp nhăn bạt và vùng lóa đèn',
  },
  {
    id: 'beginner',
    label: 'Sơ cấp (Oval)',
    description: 'Vòng oval mượt, lý tưởng để làm quen tune PD',
  },
  {
    id: 'technical',
    label: 'Cua 90° & Ngã tư',
    description: 'Chữ chi S-bend, giao lộ ngã tư và góc vuông 90°',
  },
];

export interface GeneratedTrack {
  canvas: HTMLCanvasElement;
  gray: Uint8Array;
  width: number;
  height: number;
}

function worldToPx(wx: number, wy: number, halfFloor: number, size: number): [number, number] {
  const px = ((wx + halfFloor) / (2 * halfFloor)) * size;
  const py = ((halfFloor - wy) / (2 * halfFloor)) * size;
  return [px, py];
}

function drawArenaBase(ctx: CanvasRenderingContext2D, size: number, halfFloor: number): void {
  // Matte off-white competition vinyl banner
  ctx.fillStyle = '#eceef2';
  ctx.fillRect(0, 0, size, size);

  // Subtle 20cm grid tiles
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.lineWidth = 2;
  const stepM = 0.25;
  for (let m = -halfFloor; m <= halfFloor + 0.001; m += stepM) {
    const [x0, y0] = worldToPx(m, -halfFloor, halfFloor, size);
    const [x1, y1] = worldToPx(m, halfFloor, halfFloor, size);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    const [hx0, hy0] = worldToPx(-halfFloor, m, halfFloor, size);
    const [hx1, hy1] = worldToPx(halfFloor, m, halfFloor, size);
    ctx.beginPath();
    ctx.moveTo(hx0, hy0);
    ctx.lineTo(hx1, hy1);
    ctx.stroke();
  }

  // Outer safety border
  const margin = size * 0.04;
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 8;
  ctx.strokeRect(margin, margin, size - margin * 2, size - margin * 2);
}

function drawStartGate(ctx: CanvasRenderingContext2D, size: number, halfFloor: number): void {
  // Start/Finish thin red-white marker outside black line edges at x=0, y=0
  const [sx, sy] = worldToPx(0, 0, halfFloor, size);
  const gateH = (0.09 / (2 * halfFloor)) * size;
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(sx - 5, sy - gateH, 10, gateH * 0.42);
  ctx.fillRect(sx - 5, sy + gateH * 0.58, 10, gateH * 0.42);
}

function drawPolyTrack(
  ctx: CanvasRenderingContext2D,
  pts: Array<[number, number]>,
  halfFloor: number,
  size: number,
  lineWidthMm = 20,
  sharpCorners = false,
): void {
  const pxWidth = ((lineWidthMm / 1000) / (2 * halfFloor)) * size;
  ctx.strokeStyle = '#141518';
  ctx.lineWidth = pxWidth;
  ctx.lineJoin = sharpCorners ? 'miter' : 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  pts.forEach(([wx, wy], i) => {
    const [px, py] = worldToPx(wx, wy, halfFloor, size);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.stroke();
}

function drawSampledArc(
  pts: Array<[number, number]>,
  cx: number,
  cy: number,
  r: number,
  a0Deg: number,
  a1Deg: number,
  steps = 28,
): void {
  for (let i = 0; i <= steps; i++) {
    const a = ((a0Deg + ((a1Deg - a0Deg) * i) / steps) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
}

export function buildProceduralTrack(trackId: Exclude<TrackId, 'official'>, halfFloor: number): GeneratedTrack {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không tạo được 2D context cho sa bàn');

  drawArenaBase(ctx, size, halfFloor);

  // Scale track comfortably inside arena (DFG=2.0m, V2=1.6m)
  const s = halfFloor / 2.0;
  const pts: Array<[number, number]> = [];

  if (trackId === 'beginner') {
    // Clean Stadium Oval passing through (0, 0) heading +X
    const rx = 0.88 * s;
    const r = 0.46 * s;
    pts.push([-rx, 0]);
    pts.push([rx, 0]);
    drawSampledArc(pts, rx, r, r, -90, 90, 32);
    pts.push([-rx, 2 * r]);
    drawSampledArc(pts, -rx, r, r, 90, 270, 32);
    drawPolyTrack(ctx, pts, halfFloor, size, 21, false);
  } else {
    // Technical track: Straight through (0,0) -> +X, 90deg corner, S-chicane, Crossroads intersection, 90deg return
    pts.push([-0.95 * s, 0]);
    pts.push([0.95 * s, 0]);
    pts.push([1.15 * s, 0]);
    // 90-degree sharp corner at (+1.15, 0) -> (+1.15, 0.55)
    pts.push([1.15 * s, 0.55 * s]);
    // Smooth curve into S-chicane across top
    drawSampledArc(pts, 0.85 * s, 0.55 * s, 0.30 * s, 0, 90, 20);
    // S-bend chicane
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const wx = (0.85 - t * 1.45) * s;
      const wy = (0.85 + 0.24 * Math.sin(t * Math.PI * 2)) * s;
      pts.push([wx, wy]);
    }
    // Sharp 90-degree return corner at (-0.95, 0.85) -> (-0.95, 0)
    pts.push([-0.95 * s, 0.85 * s]);
    drawPolyTrack(ctx, pts, halfFloor, size, 20, true);

    // Crossroads (Ngã tư) perpendicular branch crossing the straightaway at x = +0.48*s
    const cx = 0.48 * s;
    const [xA, yA] = worldToPx(cx, -0.35 * s, halfFloor, size);
    const [xB, yB] = worldToPx(cx, 0.35 * s, halfFloor, size);
    ctx.strokeStyle = '#141518';
    ctx.lineWidth = ((20 / 1000) / (2 * halfFloor)) * size;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(xA, yA);
    ctx.lineTo(xB, yB);
    ctx.stroke();
  }

  drawStartGate(ctx, size, halfFloor);

  const rgba = ctx.getImageData(0, 0, size, size).data;
  const gray = new Uint8Array(size * size);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
  }
  return { canvas, gray, width: size, height: size };
}
