import type { V2Params } from '../types';
import type { CustomControlFn } from './dfgController';

const HALF_FLOOR = 1.6;
const MAX_WRINKLE_M = 0.0024;
const TT_200RPM_RAD_S = (200.0 * 2.0 * Math.PI) / 60.0; // 20.944 rad/s

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function gaussianRandom(): number {
  const u1 = Math.max(1e-7, Math.random());
  const u2 = Math.random();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function wrinkleHeightM(x: number, y: number): number {
  const c1 = 0.002 * Math.exp(-Math.pow((0.72 * (x - 0.52) + 0.69 * (y - 0.04)) / 0.035, 2));
  const c2 = 0.0018 * Math.exp(-Math.pow((-0.55 * (x - 0.88) + 0.83 * (y - 0.6)) / 0.04, 2));
  const c3 = 0.0022 * Math.exp(-Math.pow((0.6 * (x - 0.02) - 0.8 * (y - 0.55)) / 0.038, 2));
  const c4 = 0.0019 * Math.exp(-Math.pow((0.85 * (x + 0.78) + 0.52 * (y - 0.6)) / 0.042, 2));
  const c5 = 0.0017 * Math.exp(-Math.pow((-0.3 * (x + 0.72) + 0.95 * (y - 0.08)) / 0.035, 2));
  const wave = 0.00035 * (1.0 + Math.sin(x * 5.2 + y * 3.1) * Math.cos(y * 4.7 - 0.8)) * 0.5;
  const h = Math.min(MAX_WRINKLE_M, Math.max(0.0, c1 + c2 + c3 + c4 + c5 + wave));
  const spawnD = Math.hypot(x / 0.24, y / 0.16);
  const spawnMask = Math.min(1.0, Math.max(0.0, (spawnD - 0.7) / 0.6));
  return h * spawnMask;
}

function glareIntensity(x: number, y: number): number {
  const g1 = 0.85 * Math.exp(-(Math.pow((x - 0.94) / 0.24, 2) + Math.pow((y - 0.36) / 0.22, 2)));
  const g2 = 0.95 * Math.exp(-(Math.pow((x + 0.28) / 0.3, 2) + Math.pow((y - 0.73) / 0.2, 2)));
  return Math.min(1.0, g1 + g2);
}

function pwmToTargetOmega(pwm: number): number {
  const ap = Math.abs(pwm);
  if (ap < 28.0) return 0.0;
  const frac = Math.min(1.0, (ap - 24.0) / (255.0 - 24.0));
  return Math.sign(pwm) * frac * TT_200RPM_RAD_S;
}

export class V2Controller {
  private gray: Uint8Array;
  private w: number;
  private h: number;
  public params: V2Params;

  public lastError = 0;
  public lastDir = 1;
  public omegaL = 0;
  public omegaR = 0;
  public lastPwmL = 0;
  public lastPwmR = 0;
  public lastVals: number[] = new Array(8).fill(0);
  public lastPos = 3500.0;
  public lineErrorNorm = 0;
  public lastLost = false;
  public avgClearanceMm = 4.0;
  public avgGlare = 0.0;
  public mask = 0;

  constructor(gray: Uint8Array, w: number, h: number, params: V2Params) {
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
    this.lastError = 0;
    this.lastDir = 1;
    this.omegaL = 0;
    this.omegaR = 0;
    this.lastPwmL = 0;
    this.lastPwmR = 0;
    this.lastVals.fill(0);
    this.lastPos = 3500.0;
    this.lineErrorNorm = 0;
    this.lastLost = false;
    this.avgClearanceMm = 4.0;
    this.avgGlare = 0.0;
    this.mask = 0;
  }

  private sampleQtr(wx: number, wy: number, wz: number, simTime: number): [number, number, number] {
    const px = Math.round(((wx + HALF_FLOOR) / (2.0 * HALF_FLOOR)) * this.w);
    const py = Math.round(((HALF_FLOOR - wy) / (2.0 * HALF_FLOOR)) * this.h);
    const b = px >= 0 && px < this.w && py >= 0 && py < this.h ? this.gray[py * this.w + px] : 240.0;

    let raw = clamp(((235.0 - b) / 210.0) * 1000.0, 0.0, 1000.0);

    const zFloor = wrinkleHeightM(wx, wy);
    const clearanceMm = (wz - zFloor) * 1000.0;
    const heightGain = Math.exp(-Math.max(0.0, Math.abs(clearanceMm - 4.0) - 0.35) * 0.16);
    raw *= heightGain;

    const glare = this.params.glareEnabled ? glareIntensity(wx, wy) * this.params.glareMultiplier : 0.0;
    const flicker = 40.0 * glare * Math.sin(2.0 * Math.PI * 100.0 * simTime);
    const adcNoise = gaussianRandom() * (14.0 + 22.0 * glare);
    const noisy = clamp(raw + 150.0 * glare + flicker + adcNoise, 0.0, 1000.0);
    const filtered = noisy < this.params.noiseGate ? 0.0 : noisy;
    return [filtered, clearanceMm, glare];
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
    let s = 0;
    let weighted = 0;
    let mask = 0;

    for (let i = 0; i < 8; i++) {
      const wx = siteXpos[i * 3];
      const wy = siteXpos[i * 3 + 1];
      const wz = siteXpos[i * 3 + 2];
      const [v, c, g] = this.sampleQtr(wx, wy, wz, simTime);
      this.lastVals[i] = v;
      sumClear += c;
      sumGlare += g;
      s += v;
      weighted += v * (i * 1000.0);
      if (v >= this.params.noiseGate) {
        mask |= 1 << i;
      }
    }

    this.avgClearanceMm = sumClear / 8.0;
    this.avgGlare = sumGlare / 8.0;
    this.mask = mask;
    this.lastLost = s < 800.0;

    if (!this.lastLost) {
      this.lastPos = weighted / s;
      this.lineErrorNorm = clamp((this.lastPos - 3500.0) / 3500.0, -1, 1);
    } else {
      this.lineErrorNorm = this.lastDir >= 0 ? 1 : -1;
    }

    let pwmL: number;
    let pwmR: number;
    let customError: string | null = null;

    if (manual?.enabled) {
      const fwd = manual.throttle * this.params.maxPwm;
      const turn = manual.steer * 120;
      pwmL = clamp(fwd + turn, -255, 255);
      pwmR = clamp(fwd - turn, -255, 255);
    } else if (customFn) {
      try {
        const res = customFn(this.lastVals, 8, dt, {
          lastError: this.lastError,
          lastDir: this.lastDir,
          kp: this.params.kp,
          kd: this.params.kd,
          baseSpeed: this.params.basePwm,
          maxSpeed: this.params.maxPwm,
          minSpeed: -this.params.slowPwm,
          threshold: this.params.noiseGate,
        });
        this.lastError = res.lastError;
        this.lastDir = res.lastDir;
        pwmL = clamp(res.pwmL, -255, 255);
        pwmR = clamp(res.pwmR, -255, 255);
      } catch (err) {
        customError = err instanceof Error ? err.message : String(err);
        pwmL = 0;
        pwmR = 0;
      }
    } else if (this.lastLost) {
      pwmL = this.lastDir >= 0 ? -this.params.slowPwm : this.params.slowPwm;
      pwmR = this.lastDir >= 0 ? this.params.slowPwm : -this.params.slowPwm;
    } else {
      const error = this.lastPos - 3500.0;
      if (error > 100.0) this.lastDir = 1;
      else if (error < -100.0) this.lastDir = -1;

      const deriv = error - this.lastError;
      const corr = this.params.kp * error + this.params.kd * deriv;
      this.lastError = error;

      pwmL = clamp(this.params.basePwm - corr, -this.params.slowPwm, this.params.maxPwm);
      pwmR = clamp(this.params.basePwm + corr, -this.params.slowPwm, this.params.maxPwm);
    }

    this.lastPwmL = Math.round(pwmL);
    this.lastPwmR = Math.round(pwmR);

    const targetWl = pwmToTargetOmega(pwmL);
    const targetWr = pwmToTargetOmega(pwmR);
    const alpha = Math.min(1.0, dt / 0.045);
    this.omegaL += alpha * (targetWl - this.omegaL);
    this.omegaR += alpha * (targetWr - this.omegaR);
    return { wl: this.omegaL, wr: this.omegaR, customError };
  }
}
