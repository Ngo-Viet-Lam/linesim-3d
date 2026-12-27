import type { SceneId } from '../types';

export interface InoTemplate {
  id: string;
  label: string;
  code: string;
}

export const INO_TEMPLATES: Record<SceneId, InoTemplate[]> = {
  dfg: [
    {
      id: 'dfg_pd',
      label: 'PD Mượt (16-IR Analog)',
      code: `// Thuật toán PD Analog 16 mắt IR cho xe DFG (chạy 1000 Hz)
// sensors[0..15]: 0 (trắng) -> 1000 (line đen)
// Tham số kp, kd, baseSpeed, maxSpeed, minSpeed, threshold lấy từ thanh trượt

void controlStep(const float sensors[], int n, float dt) {
  float sum = 0, weighted = 0;
  float gate = max(120.0, threshold * 0.65);

  for (int i = 0; i < n; i++) {
    float v = sensors[i] >= gate ? (sensors[i] - gate * 0.5) : 0;
    sum += v;
    weighted += v * (i * 1000.0);
  }

  if (sum < 220) {
    float spin = baseSpeed * 0.72;
    setMotors(lastDir < 0 ? spin : -spin, lastDir < 0 ? -spin : spin);
    return;
  }

  float pos = weighted / sum;
  float error = pos - 7500.0;
  if (error > 220) lastDir = 1;
  else if (error < -220) lastDir = -1;

  float deriv = error - lastError;
  float corr = kp * error + kd * deriv;
  lastError = error;

  float pwmL = constrain(baseSpeed - corr, minSpeed, maxSpeed);
  float pwmR = constrain(baseSpeed + corr, minSpeed, maxSpeed);
  setMotors(pwmL, pwmR);
}`,
    },
    {
      id: 'dfg_cross',
      label: 'Xử lý Ngã tư & Cua gắt 90°',
      code: `// Thuật toán PD + Bắt ngã tư (nhiều mắt cùng đen) & Phanh cua 90°
void controlStep(const float sensors[], int n, float dt) {
  float sum = 0, weighted = 0;
  int activeCount = 0;

  for (int i = 0; i < n; i++) {
    if (sensors[i] >= threshold) activeCount++;
    float v = sensors[i] >= 180 ? sensors[i] : 0;
    sum += v;
    weighted += v * (i * 1000.0);
  }

  // Phát hiện ngã tư (>= 9 mắt đè line): chạy thẳng qua giao lộ
  if (activeCount >= 9) {
    setMotors(baseSpeed, baseSpeed);
    return;
  }

  if (sum < 240) {
    float spin = baseSpeed * 0.78;
    setMotors(lastDir < 0 ? spin : -spin, lastDir < 0 ? -spin : spin);
    return;
  }

  float error = (weighted / sum) - 7500.0;
  if (error > 200) lastDir = 1;
  else if (error < -200) lastDir = -1;

  float corr = kp * error + kd * (error - lastError);
  lastError = error;

  // Giảm tốc nhẹ khi độ lệch góc lớn để bám cua 90°
  float slowDown = abs(error) > 3600 ? 0.78 : 1.0;
  setMotors(
    constrain(baseSpeed * slowDown - corr, minSpeed, maxSpeed),
    constrain(baseSpeed * slowDown + corr, minSpeed, maxSpeed)
  );
}`,
    },
  ],
  v2: [
    {
      id: 'v2_pd',
      label: 'PD Chuẩn QTR-8A',
      code: `// Thuật toán PD cho xe V2 (QTR-8A + DRV8833)
// sensors[0..7]: 0..1000, tâm lý tưởng = 3500

void controlStep(const float sensors[], int n, float dt) {
  float sum = 0, weighted = 0;
  for (int i = 0; i < n; i++) {
    float v = sensors[i] >= threshold ? sensors[i] : 0;
    sum += v;
    weighted += v * (i * 1000.0);
  }

  if (sum < 800) {
    setMotors(lastDir >= 0 ? minSpeed : -minSpeed, lastDir >= 0 ? -minSpeed : minSpeed);
    return;
  }

  float pos = weighted / sum;
  float error = pos - 3500.0;
  if (error > 100) lastDir = 1;
  else if (error < -100) lastDir = -1;

  float corr = kp * error + kd * (error - lastError);
  lastError = error;

  setMotors(
    constrain(baseSpeed - corr, minSpeed, maxSpeed),
    constrain(baseSpeed + corr, minSpeed, maxSpeed)
  );
}`,
    },
    {
      id: 'v2_cross',
      label: 'Xử lý Ngã tư & Mất Line',
      code: `// QTR-8A có xử lý giao lộ ngã tư + giảm tốc khi cua gắt
void controlStep(const float sensors[], int n, float dt) {
  float sum = 0, weighted = 0;
  int hits = 0;
  for (int i = 0; i < n; i++) {
    float v = sensors[i] >= threshold ? sensors[i] : 0;
    if (v > 450) hits++;
    sum += v;
    weighted += v * (i * 1000.0);
  }

  if (hits >= 6) {
    setMotors(baseSpeed, baseSpeed);
    return;
  }

  if (sum < 750) {
    setMotors(lastDir >= 0 ? minSpeed : -minSpeed, lastDir >= 0 ? -minSpeed : minSpeed);
    return;
  }

  float error = (weighted / sum) - 3500.0;
  if (error > 100) lastDir = 1;
  else if (error < -100) lastDir = -1;

  float corr = kp * error + kd * (error - lastError);
  lastError = error;

  float factor = abs(error) > 1800 ? 0.85 : 1.0;
  setMotors(
    constrain(baseSpeed * factor - corr, minSpeed, maxSpeed),
    constrain(baseSpeed * factor + corr, minSpeed, maxSpeed)
  );
}`,
    },
  ],
};

const FORBIDDEN_PATTERN =
  /\b(window|self|globalThis|document|fetch|XMLHttpRequest|WebSocket|Worker|import|require|eval|Function|postMessage|process)\b/;

export function transpileInoToJsBody(inoSource: string): string {
  if (FORBIDDEN_PATTERN.test(inoSource)) {
    throw new Error('Mã nguồn chứa từ khóa không hợp lệ trong sandbox điều khiển.');
  }

  // Strip C comments
  let src = inoSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  // Extract body of void controlStep(...) { ... } if present
  const fnMatch = src.match(/void\s+controlStep\s*\([^)]*\)\s*\{([\s\S]*)\}\s*$/);
  if (fnMatch) {
    src = fnMatch[1];
  } else {
    // Allow top-level statements if user removed function signature
    src = src.replace(/void\s+controlStep\s*\([^)]*\)\s*\{/, '');
  }

  // Replace C/Arduino types in for-loops and declarations
  src = src
    .replace(/\bconst\s+(float|double|int|long|bool|uint16_t|uint8_t)\b/g, 'let')
    .replace(/\bunsigned\s+(int|long|char)\b/g, 'let')
    .replace(/\b(float|double|int|long|bool|uint16_t|uint8_t)\b/g, 'let')
    .replace(/(\d+\.\d+|\d+)f\b/g, '$1');

  // Inject iteration guard into loops to prevent Worker freeze
  src = src
    .replace(/for\s*\(([^)]*)\)\s*\{/g, 'for ($1) { if (++__iter > 2000) throw new Error("Vòng lặp for vượt giới hạn 2000 lần");')
    .replace(/while\s*\(([^)]*)\)\s*\{/g, 'while ($1) { if (++__iter > 2000) throw new Error("Vòng lặp while vượt giới hạn 2000 lần");');

  const jsBody = `
    "use strict";
    let __iter = 0;
    let __pwmL = 0;
    let __pwmR = 0;
    let lastError = state.lastError;
    let lastDir = state.lastDir;
    const kp = state.kp;
    const kd = state.kd;
    const baseSpeed = state.baseSpeed;
    const maxSpeed = state.maxSpeed;
    const minSpeed = state.minSpeed;
    const threshold = state.threshold;
    const abs = Math.abs;
    const min = Math.min;
    const max = Math.max;
    const sqrt = Math.sqrt;
    const sin = Math.sin;
    const cos = Math.cos;
    const constrain = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
    const map = (x, a, b, c, d) => c + ((x - a) * (d - c)) / (b - a);
    const setMotors = (l, r) => { __pwmL = Number(l) || 0; __pwmR = Number(r) || 0; };

    (function() {
      ${src}
    })();

    return { pwmL: __pwmL, pwmR: __pwmR, lastError: Number(lastError) || 0, lastDir: Number(lastDir) || 0 };
  `;

  // Validate syntax eagerly
  new Function('sensors', 'n', 'dt', 'state', jsBody);
  return jsBody;
}

export function buildExportableInoFile(
  sceneId: SceneId,
  controlStepCode: string,
  params: {
    baseSpeed: number;
    maxSpeed: number;
    minSpeed: number;
    kp: number;
    kd: number;
    threshold: number;
    fanPct?: number;
  },
): string {
  if (sceneId === 'dfg') {
    return `/*
 * Firmware Xe Do Line DFG 4WD + 16 Mat IR + Quat hut EDF
 * Xuat tu MuJoCo LineSim Web Workbench
 */
#include <Arduino.h>

// Cau hinh tham so da tinh chinh tren mo phong 3D
float kp = ${params.kp.toFixed(4)}f;
float kd = ${params.kd.toFixed(4)}f;
float baseSpeed = ${Math.round(params.baseSpeed)};
float maxSpeed  = ${Math.round(params.maxSpeed)};
float minSpeed  = ${Math.round(params.minSpeed)};
float threshold = ${Math.round(params.threshold)};
int   edfFanPct = ${Math.round(params.fanPct ?? 40)};

// Chan MUX CD74HC4067 (16 kenh IR) & Driver dong co
const int MUX_SIG = PA0;
const int MUX_S[4] = {PB0, PB1, PB2, PB3};
const int PWM_L_FWD = PA8, PWM_L_REV = PA9;
const int PWM_R_FWD = PA10, PWM_R_REV = PA11;
const int EDF_PIN   = PB6;

float sensors[16];
float lastError = 0.0f;
int lastDir = 0;

void setMotors(float pwmL, float pwmR) {
  int l = constrain((int)pwmL, -1000, 1000);
  int r = constrain((int)pwmR, -1000, 1000);
  analogWrite(PWM_L_FWD, l > 0 ? map(l, 0, 1000, 0, 255) : 0);
  analogWrite(PWM_L_REV, l < 0 ? map(-l, 0, 1000, 0, 255) : 0);
  analogWrite(PWM_R_FWD, r > 0 ? map(r, 0, 1000, 0, 255) : 0);
  analogWrite(PWM_R_REV, r < 0 ? map(-r, 0, 1000, 0, 255) : 0);
}

${controlStepCode.trim()}

void setup() {
  for (int i = 0; i < 4; i++) pinMode(MUX_S[i], OUTPUT);
  pinMode(EDF_PIN, OUTPUT);
  analogWrite(EDF_PIN, map(edfFanPct, 0, 100, 0, 255));
}

void loop() {
  for (int ch = 0; ch < 16; ch++) {
    for (int b = 0; b < 4; b++) digitalWrite(MUX_S[b], (ch >> b) & 1);
    sensors[ch] = analogRead(MUX_SIG);
  }
  controlStep(sensors, 16, 0.001f);
  delay(1);
}
`;
  }

  return `/*
 * Firmware Xe Do Line V2 (Arduino Nano + QTR-8A + DRV8833)
 * Xuat tu MuJoCo LineSim Web Workbench
 */
#include <Arduino.h>

float kp = ${params.kp.toFixed(4)}f;
float kd = ${params.kd.toFixed(4)}f;
float baseSpeed = ${Math.round(params.baseSpeed)};
float maxSpeed  = ${Math.round(params.maxSpeed)};
float minSpeed  = ${Math.round(params.minSpeed)};
float threshold = ${Math.round(params.threshold)};

const int QTR_PINS[8] = {A0, A1, A2, A3, A4, A5, A6, A7};
const int AIN1 = 5, AIN2 = 6;
const int BIN1 = 9, BIN2 = 10;

float sensors[8];
float lastError = 0.0f;
int lastDir = 1;

void setMotors(float pwmL, float pwmR) {
  int l = constrain((int)pwmL, -255, 255);
  int r = constrain((int)pwmR, -255, 255);
  analogWrite(AIN1, l >= 0 ? l : 0);
  analogWrite(AIN2, l < 0 ? -l : 0);
  analogWrite(BIN1, r >= 0 ? r : 0);
  analogWrite(BIN2, r < 0 ? -r : 0);
}

${controlStepCode.trim()}

void setup() {
  pinMode(AIN1, OUTPUT); pinMode(AIN2, OUTPUT);
  pinMode(BIN1, OUTPUT); pinMode(BIN2, OUTPUT);
}

void loop() {
  for (int i = 0; i < 8; i++) {
    sensors[i] = analogRead(QTR_PINS[i]);
  }
  controlStep(sensors, 8, 0.002f);
  delay(2);
}
`;
}
