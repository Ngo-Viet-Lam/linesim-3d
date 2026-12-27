import type { DfgParams } from '../types';

const HALF_FLOOR = 2.0;
const MAX_WRINKLE_M = 0.0016;
const ROBOT_PWM_MAX = 1000;
const MAX_WHEEL_RAD_S = (1100.0 * 2.0 * Math.PI) / 60.0; // 115.19 rad/s

const CENTER_MASKS = new Set([0x0180, 0x03c0, 0x07e0, 0x0ff0, 0x1ff8, 0x3ffc, 0x7ffe, 0xffff]);

const LEFT_OFFSET_MASKS: Array<[number, Set<number>]> = [
  [1, new Set([0x0100, 0x0300, 0x0380, 0x0780])],
  [2, new Set([0x0200, 0x0600, 0x0700, 0x0f00])],
  [3, new Set([0x0400, 0x0c00, 0x0e00, 0x1e00])],
  [4, new Set([0x0800, 0x1800, 0x1c00, 0x3c00])],
  [5, new Set([0x1000, 0x3000, 0x3800, 0x7800])],
  [6, new Set([0x2000, 0x6000, 0x7000, 0xf000])],
  [7, new Set([0x4000, 0xc000, 0xe000, 0x8000, 0xf800, 0xfc00, 0xfe00, 0xff00])],
];

const RIGHT_OFFSET_MASKS: Array<[number, Set<number>]> = [
  [1, new Set([0x0080, 0x00c0, 0x01c0, 0x01e0])],
  [2, new Set([0x0040, 0x0060, 0x00e0, 0x00f0])],
  [3, new Set([0x0020, 0x0030, 0x0070, 0x0078])],
  [4, new Set([0x0010, 0x0018, 0x0038, 0x003c])],
  [5, new Set([0x0008, 0x000c, 0x001c, 0x001e])],
  [6, new Set([0x0004, 0x0006, 0x000e, 0x000f])],
  [7, new Set([0x0002, 0x0003, 0x0007, 0x0001, 0x001f, 0x003f, 0x007f, 0x00ff])],
];

const INNER_BASE_PCT = [85, 70, 50, 30, 10, 0, 0];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function gaussianRandom(): number {
  const u1 = Math.max(1e-7, Math.random());
  const u2 = Math.random();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function wrinkleHeightM(x: number, y: number): number {
  const c1 = 0.0014 * Math.exp(-Math.pow((0.72 * (x - 0.75) + 0.69 * (y - 0.08)) / 0.045, 2));
  const c2 = 0.0015 * Math.exp(-Math.pow((-0.55 * (x - 1.25) + 0.83 * (y - 0.85)) / 0.05, 2));
  const c3 = 0.0016 * Math.exp(-Math.pow((0.6 * (x - 0.05) - 0.8 * (y - 0.82)) / 0.048, 2));
  const c4 = 0.0013 * Math.exp(-Math.pow((0.85 * (x + 1.05) + 0.52 * (y - 0.88)) / 0.05, 2));
  const wave = 0.00025 * (1.0 + Math.sin(x * 4.1 + y * 2.9) * Math.cos(y * 3.8 - 0.5)) * 0.5;
  const h = Math.min(MAX_WRINKLE_M, Math.max(0.0, c1 + c2 + c3 + c4 + wave));
  const spawnD = Math.hypot(x / 0.3, y / 0.2);
  return h * Math.min(1.0, Math.max(0.0, (spawnD - 0.7) / 0.6));
}

function glareIntensity(x: number, y: number): number {
  const g1 = 0.75 * Math.exp(-(Math.pow((x - 1.32) / 0.28, 2) + Math.pow((y - 0.6) / 0.25, 2)));
  const g2 = 0.85 * Math.exp(-(Math.pow((x + 0.35) / 0.32, 2) + Math.pow((y - 1.12) / 0.24, 2)));
  return Math.min(1.0, g1 + g2);
}

export function pwmToOmegaDfg(pwm: number): number {
  const ap = Math.abs(pwm);
  if (ap < 35.0) return 0.0;
  const frac = Math.min(1.0, (ap - 30.0) / (ROBOT_PWM_MAX - 30.0));
  return Math.sign(pwm) * frac * MAX_WHEEL_RAD_S;
}

export type CustomControlFn = (
  sensors: number[],
  n: number,
  dt: number,
  state: {
    lastError: number;
    lastDir: number;
    kp: number;
    kd: number;
    baseSpeed: number;
    maxSpeed: number;
    minSpeed: number;
    threshold: number;
  },
) => { pwmL: number; pwmR: number; lastError: number; lastDir: number };

export class DfgController {
  private gray: Uint8Array;
  private w: number;
  private h: number;
  public params: DfgParams;

  public lastDir = 0;
  public lastError = 0;
  public omegaL = 0;
  public omegaR = 0;
  public pwmL = 0;
  public pwmR = 0;
  public mask = 0x0180;
  public lastVals: number[] = new Array(16).fill(0);
  public avgClearanceMm = 6.0;
  public avgGlare = 0.0;
  public linePos = 7500;
  public lineErrorNorm = 0;
  public lost = false;

  constructor(gray: Uint8Array, w: number, h: number, params: DfgParams) {
    this.gray = gray;
    this.w = w;
    this.h = h;
    this.params = { ...params };
  }

  public setTrackGray(gray: Uint8Array, w: number, h: number): void {
    this.gray = gray;
    this.w = w;
    this.h = h;
  }

  public reset(): void {
    this.lastDir = 0;
    this.lastError = 0;
    this.omegaL = 0;
    this.omegaR = 0;
    this.pwmL = 0;
    this.pwmR = 0;
    this.mask = 0x0180;
    this.lastVals.fill(0);
    this.avgClearanceMm = 6.0;
    this.avgGlare = 0.0;
    this.linePos = 7500;
    this.lineErrorNorm = 0;
    this.lost = false;
  }

  private sampleSensor(wx: number, wy: number, wz: number, simTime: number): [number, number, number] {
    const px = Math.round(((wx + HALF_FLOOR) / (2.0 * HALF_FLOOR)) * this.w);
    const py = Math.round(((HALF_FLOOR - wy) / (2.0 * HALF_FLOOR)) * this.h);
    const b = px >= 0 && px < this.w && py >= 0 && py < this.h ? this.gray[py * this.w + px] : 240.0;
    let raw = clamp(((235.0 - b) / 210.0) * 1000.0, 0.0, 1000.0);

    const clearanceMm = (wz - wrinkleHeightM(wx, wy)) * 1000.0;
    const heightGain = Math.exp(-Math.max(0.0, Math.abs(clearanceMm - 6.0) - 0.35) * 0.14);
    raw *= heightGain;

    const glare = this.params.glareEnabled ? glareIntensity(wx, wy) * this.params.glareMultiplier : 0.0;
    const flicker = 35.0 * glare * Math.sin(2.0 * Math.PI * 100.0 * simTime);
    const adcNoise = gaussianRandom() * (12.0 + 18.0 * glare);
    const val = clamp(raw + 135.0 * glare + flicker + adcNoise, 0.0, 1000.0);
    return [val, clearanceMm, glare];
  }

  private applyMaskTurn(
    direction: number,
    level: number,
    base: number,
    minimum: number,
    maximum: number,
  ): [number, number] {
    const idx = clamp(level, 1, 7) - 1;
    let outer = base + Math.trunc(((maximum - base) * level) / 7);
    let inner: number;
    if (level <= 5) {
      inner = Math.trunc((base * INNER_BASE_PCT[idx]) / 100);
    } else if (level === 6) {
      inner = Math.trunc(minimum / 2);
    } else {
      inner = minimum;
    }
    outer = clamp(outer, minimum, maximum);
    inner = clamp(inner, minimum, maximum);
    this.lastDir = direction;
    return direction < 0 ? [outer, inner] : [inner, outer];
  }

  private lineFollowMask(mask: number): [number, number] {
    const maximum = clamp(Math.round(this.params.maxSpeed), 0, ROBOT_PWM_MAX);
    const minimum = clamp(Math.round(this.params.minSpeed), -ROBOT_PWM_MAX, 0);
    const base = clamp(Math.round(this.params.baseSpeed), 0, maximum);

    if (CENTER_MASKS.has(mask)) {
      this.lastDir = 0;
      return [base, base];
    }
    for (const [lvl, mset] of LEFT_OFFSET_MASKS) {
      if (mset.has(mask)) return this.applyMaskTurn(1, lvl, base, minimum, maximum);
    }
    for (const [lvl, mset] of RIGHT_OFFSET_MASKS) {
      if (mset.has(mask)) return this.applyMaskTurn(-1, lvl, base, minimum, maximum);
    }
    if (mask === 0x0000) {
      const spin = clamp(Math.trunc((base * 75) / 100), 0, maximum);
      const negSpin = clamp(-spin, minimum, 0);
      if (this.lastDir < 0) return [spin, negSpin];
      if (this.lastDir > 0) return [negSpin, spin];
      return [base, base];
    }
    const fast = clamp(base + Math.trunc((maximum - base) / 2), minimum, maximum);
    const slow = clamp(Math.trunc((base * 60) / 100), minimum, maximum);
    if (this.lastDir < 0) return [fast, slow];
    if (this.lastDir > 0) return [slow, fast];
    return [base, base];
  }

  private lineFollowPd(weightedSum: number, sumVal: number): [number, number] {
    const maximum = clamp(this.params.maxSpeed, 0, ROBOT_PWM_MAX);
    const minimum = clamp(this.params.minSpeed, -ROBOT_PWM_MAX, 0);
    const base = clamp(this.params.baseSpeed, 0, maximum);

    if (sumVal < 220) {
      const spin = clamp(Math.trunc(base * 0.72), 0, maximum);
      const negSpin = clamp(-spin, minimum, 0);
      if (this.lastDir < 0) return [spin, negSpin];
      if (this.lastDir > 0) return [negSpin, spin];
      return [base, base];
    }

    const pos = weightedSum / sumVal;
    this.linePos = pos;
    const error = pos - 7500.0; // s0 (right -Y) -> 0, s15 (left +Y) -> 15000
    this.lineErrorNorm = clamp(error / 7500.0, -1, 1);
    if (error > 220) this.lastDir = 1;
    else if (error < -220) this.lastDir = -1;

    const deriv = error - this.lastError;
    const corr = this.params.kp * error + this.params.kd * deriv;
    this.lastError = error;

    // s0 is RIGHT (-Y), s15 is LEFT (+Y):
    // When line shifts to +Y (s15 -> pos > 7500 -> error > 0), robot must turn LEFT (pwmL slower, pwmR faster).
    const pwmL = Math.round(clamp(base - corr, minimum, maximum));
    const pwmR = Math.round(clamp(base + corr, minimum, maximum));
    return [pwmL, pwmR];
  }

  public step(
    siteXpos: ArrayLike<number>,
    simTime: number,
    dt: number,
    manual?: { enabled: boolean; throttle: number; steer: number },
    customFn?: CustomControlFn | null,
  ): { wl: number; wr: number; customError: string | null } {
    let sumClear = 0;
    let sumGlare = 0;
    let sumVal = 0;
    let weighted = 0;
    let temp = 0;
    const gate = Math.max(120, this.params.threshold * 0.65);

    for (let i = 0; i < 16; i++) {
      const wx = siteXpos[i * 3];
      const wy = siteXpos[i * 3 + 1];
      const wz = siteXpos[i * 3 + 2];
      const [v, c, g] = this.sampleSensor(wx, wy, wz, simTime);
      this.lastVals[i] = v;
      sumClear += c;
      sumGlare += g;
      if (v >= gate) {
        const wv = v - gate * 0.5;
        sumVal += wv;
        weighted += wv * (i * 1000.0);
      }
      if (v >= this.params.threshold) {
        temp |= 1 << i;
      }
    }

    this.avgClearanceMm = sumClear / 16.0;
    this.avgGlare = sumGlare / 16.0;
    this.mask = temp;
    this.lost = temp === 0 && sumVal < 220;

    if (sumVal > 120) {
      this.linePos = weighted / sumVal;
      this.lineErrorNorm = clamp((this.linePos - 7500.0) / 7500.0, -1, 1);
    } else {
      this.lineErrorNorm = this.lastDir >= 0 ? 1 : -1;
    }

    let pwmL: number;
    let pwmR: number;
    let customError: string | null = null;

    if (manual?.enabled) {
      const fwd = manual.throttle * this.params.maxSpeed;
      const turn = manual.steer * 380;
      pwmL = Math.round(clamp(fwd + turn, -ROBOT_PWM_MAX, ROBOT_PWM_MAX));
      pwmR = Math.round(clamp(fwd - turn, -ROBOT_PWM_MAX, ROBOT_PWM_MAX));
    } else if (customFn) {
      try {
        const res = customFn(this.lastVals, 16, dt, {
          lastError: this.lastError,
          lastDir: this.lastDir,
          kp: this.params.kp,
          kd: this.params.kd,
          baseSpeed: this.params.baseSpeed,
          maxSpeed: this.params.maxSpeed,
          minSpeed: this.params.minSpeed,
          threshold: this.params.threshold,
        });
        this.lastError = res.lastError;
        this.lastDir = res.lastDir;
        pwmL = Math.round(clamp(res.pwmL, -ROBOT_PWM_MAX, ROBOT_PWM_MAX));
        pwmR = Math.round(clamp(res.pwmR, -ROBOT_PWM_MAX, ROBOT_PWM_MAX));
      } catch (err) {
        customError = err instanceof Error ? err.message : String(err);
        pwmL = 0;
        pwmR = 0;
      }
    } else if (this.params.controlMode === 'pd') {
      [pwmL, pwmR] = this.lineFollowPd(weighted, sumVal);
    } else {
      [pwmL, pwmR] = this.lineFollowMask(temp);
    }

    this.pwmL = pwmL;
    this.pwmR = pwmR;

    const alpha = Math.min(1.0, dt / 0.025);
    this.omegaL += alpha * (pwmToOmegaDfg(pwmL) - this.omegaL);
    this.omegaR += alpha * (pwmToOmegaDfg(pwmR) - this.omegaR);
    return { wl: this.omegaL, wr: this.omegaR, customError };
  }

  public getEdfForceN(): number {
    return -2.2 * (this.params.fanPct / 40.0);
  }
}
