import './style.css';
import { SCENES } from './scenes';
import type {
  DfgControlMode,
  DfgParams,
  RobotParams,
  SceneDescriptor,
  SceneId,
  TelemetrySnapshot,
  TrackId,
  V2Params,
  WorkerInMessage,
  WorkerOutMessage,
} from './types';
import { MujocoViewer, type CameraPreset, type ViewerOverlayFlags } from './viewer/mujocoViewer';
import { TelemetryPlot } from './ui/telemetryPlot';
import { InoCodeEditor } from './ui/inoCodeEditor';
import { buildProceduralTrack } from './tracks/trackGenerator';
import {
  INO_TEMPLATES,
  buildExportableInoFile,
  transpileInoToJsBody,
} from './controllers/inoTranspiler';

interface ParamFieldDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  decimals?: number;
}

const DFG_FIELDS: ParamFieldDef[] = [
  { key: 'baseSpeed', label: 'Base Speed (PWM)', min: 200, max: 950, step: 10 },
  { key: 'maxSpeed', label: 'Max Speed (PWM)', min: 300, max: 1000, step: 10 },
  { key: 'minSpeed', label: 'Min Speed (Reverse)', min: -1000, max: 0, step: 20 },
  { key: 'kp', label: 'Hệ số P (Kp)', min: 0.0, max: 0.2, step: 0.004, decimals: 3 },
  { key: 'kd', label: 'Hệ số D (Kd)', min: 0, max: 2.5, step: 0.05, decimals: 2 },
  { key: 'threshold', label: 'Ngưỡng nhận Line IR', min: 150, max: 800, step: 10 },
  { key: 'fanPct', label: 'Quạt hút EDF (%)', min: 0, max: 100, step: 5 },
  { key: 'glareMultiplier', label: 'Cường độ nhiễu sáng', min: 0, max: 1.5, step: 0.1, decimals: 1 },
];

const V2_FIELDS: ParamFieldDef[] = [
  { key: 'basePwm', label: 'Base PWM', min: 40, max: 220, step: 5 },
  { key: 'maxPwm', label: 'Max PWM', min: 80, max: 255, step: 5 },
  { key: 'slowPwm', label: 'Reverse PWM', min: 20, max: 180, step: 5 },
  { key: 'kp', label: 'Hệ số P (Kp)', min: 0.0, max: 0.1, step: 0.002, decimals: 3 },
  { key: 'kd', label: 'Hệ số D (Kd)', min: 0, max: 1.5, step: 0.02, decimals: 2 },
  { key: 'noiseGate', label: 'Ngưỡng lọc nhiễu', min: 50, max: 500, step: 10 },
  { key: 'glareMultiplier', label: 'Cường độ nhiễu sáng', min: 0, max: 1.5, step: 0.1, decimals: 1 },
];

function decodeTrackGrayscale(
  img: HTMLImageElement,
): { gray: Uint8Array; width: number; height: number } {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không thể tạo 2D context để đọc texture bản đồ');
  ctx.drawImage(img, 0, 0);
  const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const gray = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < gray.length; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return { gray, width: canvas.width, height: canvas.height };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Không tải được ảnh bản đồ: ${url}`));
    img.src = url;
  });
}

class LineSimApp {
  private worker: Worker;
  private viewer: MujocoViewer;
  private plot: TelemetryPlot;
  private codeEditor: InoCodeEditor;

  private currentSceneId: SceneId = 'dfg';
  private currentTrackId: TrackId = 'official';
  private paramsByScene: Record<SceneId, RobotParams> = {
    dfg: { ...SCENES.dfg.defaultParams },
    v2: { ...SCENES.v2.defaultParams },
  };
  private codeByScene: Record<SceneId, string> = {
    dfg: INO_TEMPLATES.dfg[0].code,
    v2: INO_TEMPLATES.v2[0].code,
  };
  private usingCustomCodeByScene: Record<SceneId, boolean> = {
    dfg: false,
    v2: false,
  };

  private isReady = false;
  private isRunning = true;
  private simSpeed = 1.0;
  private awaitingStep = false;
  private lastTickMs = 0;
  private loadSeq = 0;
  private officialTrackImg: HTMLImageElement | null = null;
  private pendingTrackSource: HTMLImageElement | HTMLCanvasElement | null = null;
  private pressedKeys = new Set<string>();
  private manualEnabled = false;
  private irBarEls: HTMLDivElement[] = [];
  private paramControlMap = new Map<
    string,
    { range: HTMLInputElement; num: HTMLInputElement; decimals: number }
  >();

  // DOM refs
  private workspaceGrid = document.getElementById('workspace-grid')!;
  private statusDot = document.getElementById('status-dot')!;
  private statusText = document.getElementById('status-text')!;
  private physicsMsEl = document.getElementById('physics-ms')!;
  private topbarLapPill = document.getElementById('topbar-lap-pill')!;
  private btnRunToggle = document.getElementById('btn-run-toggle') as HTMLButtonElement;
  private topbarSceneLabel = document.getElementById('topbar-scene-label')!;
  private overlayState = document.getElementById('viewport-overlay-state')!;
  private stateTitle = document.getElementById('state-title')!;
  private stateDetail = document.getElementById('state-detail')!;
  private simClockEl = document.getElementById('sim-clock')!;
  private footerPoseEl = document.getElementById('footer-pose')!;
  private sensorMaskBadge = document.getElementById('sensor-mask-badge')!;
  private irBarsWrap = document.getElementById('ir-bars-wrap')!;
  private paramsContainer = document.getElementById('params-container')!;
  private sceneSummaryEl = document.getElementById('scene-summary')!;
  private dfgModeSection = document.getElementById('dfg-mode-section')!;

  private mSpeed = document.getElementById('m-speed')!;
  private mLine = document.getElementById('m-line')!;
  private mClearance = document.getElementById('m-clearance')!;
  private mLap = document.getElementById('m-lap')!;

  private kvPwmPair = document.getElementById('kv-pwm-pair')!;
  private kvRpmPair = document.getElementById('kv-rpm-pair')!;
  private kvError = document.getElementById('kv-error')!;
  private kvEdfGlare = document.getElementById('kv-edf-glare')!;
  private kvContacts = document.getElementById('kv-contacts')!;

  private inoTemplateSelect = document.getElementById('ino-template-select') as HTMLSelectElement;
  private codeErrorBox = document.getElementById('code-error-box')!;
  private codeModeBadge = document.getElementById('code-mode-badge')!;
  private chkManual = document.getElementById('chk-manual') as HTMLInputElement;
  private kitModal = document.getElementById('kit-modal')!;

  constructor() {
    const viewportWrap = document.getElementById('viewport-canvas-wrap')!;
    const plotCanvas = document.getElementById('telemetry-plot') as HTMLCanvasElement;
    const editorHost = document.getElementById('ino-editor-host')!;

    this.viewer = new MujocoViewer(viewportWrap, (drag) => {
      this.sendWorker({ type: 'drag', drag });
    });
    this.plot = new TelemetryPlot(plotCanvas);
    this.codeEditor = new InoCodeEditor(editorHost, this.codeByScene.dfg, {
      onChange: (code) => {
        this.codeByScene[this.currentSceneId] = code;
      },
      onRun: () => this.applyUserCode(),
    });

    this.worker = new Worker(new URL('./worker/mujocoWorker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (ev: MessageEvent<WorkerOutMessage>) => this.onWorkerMessage(ev.data);
    this.worker.onerror = (err) => {
      this.setState('error', 'Lỗi Web Worker', err.message || 'Không thể chạy MuJoCo WASM');
    };

    this.bindUi();
    this.loadScene('dfg');
    this.startLoop();
  }

  private sendWorker(msg: WorkerInMessage, transfer?: Transferable[]): void {
    if (transfer && transfer.length > 0) {
      this.worker.postMessage(msg, transfer);
    } else {
      this.worker.postMessage(msg);
    }
  }

  private setState(state: 'loading' | 'running' | 'paused' | 'error', title: string, detail = ''): void {
    this.statusDot.dataset.state = state;
    if (state === 'loading') {
      this.statusText.textContent = title;
      this.overlayState.classList.remove('is-hidden');
      this.stateTitle.textContent = title;
      this.stateDetail.textContent = detail;
    } else if (state === 'error') {
      this.statusText.textContent = 'Lỗi khởi tạo';
      this.overlayState.classList.remove('is-hidden');
      this.stateTitle.textContent = title;
      this.stateDetail.textContent = detail;
    } else {
      this.overlayState.classList.add('is-hidden');
      this.statusText.textContent = state === 'running' ? 'Đang chạy (Real-Time)' : 'Đang tạm dừng';
    }
  }

  private prepareTrackData(
    trackId: TrackId,
    halfFloor: number,
    officialImg: HTMLImageElement,
  ): { source: HTMLImageElement | HTMLCanvasElement; gray: Uint8Array; width: number; height: number } {
    if (trackId === 'official') {
      const { gray, width, height } = decodeTrackGrayscale(officialImg);
      return { source: officialImg, gray, width, height };
    }
    const gen = buildProceduralTrack(trackId, halfFloor);
    return { source: gen.canvas, gray: gen.gray, width: gen.width, height: gen.height };
  }

  private async loadScene(sceneId: SceneId): Promise<void> {
    const seq = ++this.loadSeq;
    const scene: SceneDescriptor = SCENES[sceneId];
    this.currentSceneId = sceneId;
    this.isReady = false;
    this.awaitingStep = false;

    this.topbarSceneLabel.textContent = scene.shortName;
    document.querySelectorAll<HTMLButtonElement>('.scene-item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.scene === sceneId);
    });

    this.dfgModeSection.style.display = sceneId === 'dfg' ? 'block' : 'none';
    this.syncDfgModeButtons();
    this.sceneSummaryEl.textContent =
      sceneId === 'dfg'
        ? 'Xe DFG 4 bánh silicon Ø24mm, Coreless 1827 (4:1), vòng cung 16 mắt IR và quạt hút EDF tạo lực ép xuống sàn bạt.'
        : 'Xe Dò Line V2 2 bánh TT-200RPM, cảm biến QTR-8A đọc trọng tâm tuyến tính và bộ điều khiển PD qua DRV8833.';

    this.buildSensorBars(scene.sensorCount);
    this.renderParamInspector();
    this.syncCodeEditorForScene();
    this.plot.clear();
    this.resetReadouts();
    this.setState('loading', `Đang nạp ${scene.shortName}...`, 'Đang tải bản đồ đường line và các file STL.');

    try {
      const baseUrl = new URL(import.meta.env.BASE_URL, window.location.href).href;
      const wasmUrl = new URL('wasm/mujoco.wasm', baseUrl).href;
      const texUrl = new URL(`${scene.basePath}/${scene.trackTexture}`, baseUrl).href;

      const img = await loadImage(texUrl);
      if (seq !== this.loadSeq) return;
      this.officialTrackImg = img;

      const track = this.prepareTrackData(this.currentTrackId, scene.halfFloor, img);
      this.pendingTrackSource = track.source;

      this.sendWorker(
        {
          type: 'init',
          scene,
          wasmUrl,
          baseUrl,
          trackGray: track.gray,
          trackWidth: track.width,
          trackHeight: track.height,
          params: this.paramsByScene[sceneId],
        },
        [track.gray.buffer],
      );

      // Re-apply custom code if user already compiled one for this scene
      if (this.usingCustomCodeByScene[sceneId]) {
        try {
          const jsBody = transpileInoToJsBody(this.codeByScene[sceneId]);
          this.sendWorker({ type: 'setUserCode', jsBody });
        } catch {
          this.usingCustomCodeByScene[sceneId] = false;
          this.sendWorker({ type: 'setUserCode', jsBody: null });
        }
      } else {
        this.sendWorker({ type: 'setUserCode', jsBody: null });
      }
      this.syncCodeBadge();
    } catch (err) {
      if (seq !== this.loadSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setState('error', 'Không tải được tài nguyên mô hình', msg);
    }
  }

  private switchTrack(trackId: TrackId): void {
    if (trackId === this.currentTrackId || !this.officialTrackImg || !this.isReady) return;
    this.currentTrackId = trackId;
    document.querySelectorAll<HTMLButtonElement>('.track-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.track === trackId);
    });

    const scene = SCENES[this.currentSceneId];
    const track = this.prepareTrackData(trackId, scene.halfFloor, this.officialTrackImg);
    this.viewer.updateTrackTexture(track.source);
    this.plot.clear();
    this.sendWorker(
      {
        type: 'setTrack',
        trackGray: track.gray,
        trackWidth: track.width,
        trackHeight: track.height,
      },
      [track.gray.buffer],
    );
  }

  private onWorkerMessage(msg: WorkerOutMessage): void {
    switch (msg.type) {
      case 'status':
        this.setState('loading', msg.message, 'Đang biên dịch mô hình trong Emscripten VFS...');
        break;
      case 'error':
        this.awaitingStep = false;
        this.setState('error', 'Lỗi lõi MuJoCo WASM', msg.message);
        break;
      case 'ready': {
        if (!this.pendingTrackSource) return;
        const tmpImg = this.pendingTrackSource;
        // buildScene takes HTMLImageElement; if procedural canvas, update texture right after
        this.viewer.buildScene(msg.payload, this.officialTrackImg!);
        if (tmpImg !== this.officialTrackImg) {
          this.viewer.updateTrackTexture(tmpImg);
        }
        this.isReady = true;
        this.awaitingStep = false;
        this.lastTickMs = performance.now();
        this.setState(this.isRunning ? 'running' : 'paused', '');
        break;
      }
      case 'frame': {
        this.awaitingStep = false;
        this.viewer.applyFrame(msg.payload);
        this.updateTelemetryUI(msg.payload.telemetry);
        break;
      }
    }
  }

  private resetReadouts(): void {
    this.mSpeed.textContent = '-- m/s';
    this.mLine.textContent = '--';
    this.mLine.style.color = 'var(--text-strong)';
    this.mClearance.textContent = '-- mm';
    this.mLap.textContent = '--';
    this.topbarLapPill.textContent = 'Vòng 0 · Best --';
    this.simClockEl.textContent = 't = 0.00 s';
    this.footerPoseEl.textContent = 'x: -- m | y: -- m | yaw: --°';
    this.physicsMsEl.textContent = '-- ms/frame';
    this.sensorMaskBadge.textContent = '--';
    this.kvPwmPair.textContent = '-- / --';
    this.kvRpmPair.textContent = '-- / -- RPM';
    this.kvError.textContent = '--';
    this.kvEdfGlare.textContent = '--';
    this.kvContacts.textContent = '--';
  }

  private updateTelemetryUI(t: TelemetrySnapshot): void {
    this.simClockEl.textContent = `t = ${t.simTime.toFixed(2)} s`;
    this.physicsMsEl.textContent = `${t.physicsMs.toFixed(1)} ms/frame`;
    this.footerPoseEl.textContent = `x: ${t.posX >= 0 ? '+' : ''}${t.posX.toFixed(2)} m | y: ${t.posY >= 0 ? '+' : ''}${t.posY.toFixed(2)} m | yaw: ${t.yawDeg.toFixed(0)}°`;

    this.mSpeed.textContent = `${t.speedMs.toFixed(2)} m/s`;
    if (t.dnf) {
      this.mLine.textContent = 'RỚT LINE (DNF)';
      this.mLine.style.color = 'var(--danger)';
    } else if (t.lost) {
      this.mLine.textContent = 'MẤT LINE';
      this.mLine.style.color = 'var(--warn)';
    } else {
      this.mLine.textContent = 'BÁM LINE';
      this.mLine.style.color = 'var(--success)';
    }

    this.mClearance.textContent = `${t.clearanceMm.toFixed(1)} mm`;
    const bestStr = t.bestLapTime !== null ? `${t.bestLapTime.toFixed(2)}s` : '--';
    this.mLap.textContent = `${t.currentLapTime.toFixed(2)}s / ${bestStr}`;
    this.topbarLapPill.textContent = `Vòng ${t.lapCount} · Best ${bestStr}`;

    if (this.currentSceneId === 'dfg') {
      this.sensorMaskBadge.textContent = `MASK ${t.maskHex} · ERR ${Math.round(t.linePos - 7500)}`;
      this.kvEdfGlare.textContent = `${t.edfForceN.toFixed(2)} N · ${t.glarePct}%`;
    } else {
      this.sensorMaskBadge.textContent = `POS ${Math.round(t.linePos)} (${t.maskHex})`;
      this.kvEdfGlare.textContent = `0.00 N · ${t.glarePct}%`;
    }

    this.kvPwmPair.textContent = `${t.pwmL} / ${t.pwmR}`;
    this.kvRpmPair.textContent = `${Math.round(t.rpmL)} / ${Math.round(t.rpmR)} RPM`;
    const center = this.currentSceneId === 'dfg' ? 7500 : 3500;
    const rawErr = Math.round(t.linePos - center);
    this.kvError.textContent = `${rawErr >= 0 ? '+' : ''}${rawErr}`;
    this.kvContacts.textContent = `${t.contactCount} (${this.currentSceneId === 'dfg' ? '4 bánh+bi' : '2 bánh+bi'})`;

    if (t.customCodeError) {
      this.usingCustomCodeByScene[this.currentSceneId] = false;
      this.syncCodeBadge();
      this.codeErrorBox.textContent = `Lỗi thực thi: ${t.customCodeError}`;
      this.codeErrorBox.classList.remove('is-hidden');
    }

    const n = t.sensors.length;
    for (let slot = 0; slot < this.irBarEls.length; slot++) {
      // Both DFG (s15..s0) and V2 (qtr_7..qtr_0) have highest index on LEFT (+Y), lowest on RIGHT (-Y)
      const idx = n - 1 - slot;
      const val = t.sensors[idx] ?? 0;
      const bar = this.irBarEls[slot];
      bar.style.height = `${Math.min(100, Math.max(0, (val / 1000) * 100)).toFixed(1)}%`;
      bar.classList.toggle('is-hit', val >= t.threshold);
    }

    const pwmScale = this.currentSceneId === 'dfg' ? 1000 : 255;
    this.plot.push({
      t: t.simTime,
      pwmLNorm: t.pwmL / pwmScale,
      pwmRNorm: t.pwmR / pwmScale,
      speedMs: t.speedMs,
      errorNorm: t.lineErrorNorm,
    });
  }

  private buildSensorBars(count: number): void {
    this.irBarsWrap.innerHTML = '';
    this.irBarEls = [];
    for (let slot = 0; slot < count; slot++) {
      const idx = count - 1 - slot;
      const col = document.createElement('div');
      col.className = 'ir-col';

      const track = document.createElement('div');
      track.className = 'ir-track';

      const fill = document.createElement('div');
      fill.className = 'ir-fill';
      track.appendChild(fill);

      const label = document.createElement('span');
      label.className = 'ir-idx';
      label.textContent = `${idx}`;

      col.appendChild(track);
      col.appendChild(label);
      this.irBarsWrap.appendChild(col);
      this.irBarEls.push(fill);
    }
  }

  private syncDfgModeButtons(): void {
    if (this.currentSceneId !== 'dfg') return;
    const mode = (this.paramsByScene.dfg as DfgParams).controlMode;
    document.getElementById('dfg-mode-pd')?.classList.toggle('is-active', mode === 'pd');
    document.getElementById('dfg-mode-mask')?.classList.toggle('is-active', mode === 'mask');
  }

  private updateParamInputValue(key: string, val: number): void {
    const entry = this.paramControlMap.get(key);
    if (!entry) return;
    entry.range.value = String(val);
    entry.num.value = val.toFixed(entry.decimals);
  }

  private renderParamInspector(): void {
    const fields = this.currentSceneId === 'dfg' ? DFG_FIELDS : V2_FIELDS;
    const params = this.paramsByScene[this.currentSceneId] as unknown as Record<string, number | boolean | string>;
    this.paramsContainer.innerHTML = '';
    this.paramControlMap.clear();

    for (const f of fields) {
      const wrap = document.createElement('div');
      wrap.className = 'param-item';

      const head = document.createElement('div');
      head.className = 'param-head';

      const lbl = document.createElement('label');
      const inputId = `param-${f.key}`;
      lbl.htmlFor = inputId;
      lbl.textContent = f.label;

      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'param-num';
      num.min = String(f.min);
      num.max = String(f.max);
      num.step = String(f.step);
      num.value = Number(params[f.key]).toFixed(f.decimals ?? 0);
      num.setAttribute('aria-label', `${f.label} giá trị số`);

      const range = document.createElement('input');
      range.type = 'range';
      range.id = inputId;
      range.min = String(f.min);
      range.max = String(f.max);
      range.step = String(f.step);
      range.value = String(params[f.key]);

      this.paramControlMap.set(f.key, { range, num, decimals: f.decimals ?? 0 });

      const syncVal = (raw: number) => {
        const clamped = Math.max(f.min, Math.min(f.max, raw));
        params[f.key] = clamped;
        range.value = String(clamped);
        num.value = clamped.toFixed(f.decimals ?? 0);
        if (f.key === 'glareMultiplier') {
          params.glareEnabled = clamped > 0;
        }
        // Keep baseSpeed <= maxSpeed (and basePwm <= maxPwm) in-place without destroying DOM focus/drag
        if (this.currentSceneId === 'dfg') {
          if (f.key === 'baseSpeed' && Number(params.maxSpeed) < clamped) {
            params.maxSpeed = clamped;
            this.updateParamInputValue('maxSpeed', clamped);
          } else if (f.key === 'maxSpeed' && Number(params.baseSpeed) > clamped) {
            params.baseSpeed = clamped;
            this.updateParamInputValue('baseSpeed', clamped);
          }
        } else {
          if (f.key === 'basePwm' && Number(params.maxPwm) < clamped) {
            params.maxPwm = clamped;
            this.updateParamInputValue('maxPwm', clamped);
          } else if (f.key === 'maxPwm' && Number(params.basePwm) > clamped) {
            params.basePwm = clamped;
            this.updateParamInputValue('basePwm', clamped);
          }
        }
        this.sendWorker({ type: 'updateParams', params: { ...this.paramsByScene[this.currentSceneId] } });
      };

      range.addEventListener('input', () => syncVal(parseFloat(range.value)));
      num.addEventListener('change', () => {
        const v = parseFloat(num.value);
        if (!Number.isNaN(v)) syncVal(v);
      });

      head.appendChild(lbl);
      head.appendChild(num);
      wrap.appendChild(head);
      wrap.appendChild(range);
      this.paramsContainer.appendChild(wrap);
    }
  }

  private syncCodeEditorForScene(): void {
    const templates = INO_TEMPLATES[this.currentSceneId];
    this.inoTemplateSelect.innerHTML = '';
    templates.forEach((tpl, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = tpl.label;
      this.inoTemplateSelect.appendChild(opt);
    });
    this.codeEditor.setValue(this.codeByScene[this.currentSceneId]);
    this.codeErrorBox.classList.add('is-hidden');
    this.syncCodeBadge();
  }

  private syncCodeBadge(): void {
    const active = this.usingCustomCodeByScene[this.currentSceneId];
    this.codeModeBadge.textContent = active ? 'Đang chạy: Code người dùng' : 'Firmware tích hợp';
    this.codeModeBadge.classList.toggle('is-custom', active);
  }

  private applyUserCode(): void {
    const src = this.codeEditor.getValue();
    this.codeByScene[this.currentSceneId] = src;
    try {
      const jsBody = transpileInoToJsBody(src);
      this.codeErrorBox.classList.add('is-hidden');
      this.usingCustomCodeByScene[this.currentSceneId] = true;
      this.syncCodeBadge();

      // Auto-disable manual WASD drive so user code takes over cleanly
      if (this.manualEnabled || this.chkManual.checked) {
        this.manualEnabled = false;
        this.chkManual.checked = false;
        this.pressedKeys.clear();
        this.sendWorker({ type: 'manual', manual: { enabled: false, throttle: 0, steer: 0 } });
      }

      // Send compiled user code, reset car to start gate, and ensure simulation is running
      this.sendWorker({ type: 'setUserCode', jsBody });
      this.plot.clear();
      this.sendWorker({ type: 'reset' });
      if (!this.isRunning) {
        this.isRunning = true;
        this.btnRunToggle.textContent = 'Tạm dừng';
        this.lastTickMs = performance.now();
        if (this.isReady) this.setState('running', '');
      }
    } catch (err) {
      this.codeErrorBox.textContent = err instanceof Error ? err.message : String(err);
      this.codeErrorBox.classList.remove('is-hidden');
    }
  }

  private exportInoFile(): void {
    const code = this.codeEditor.getValue();
    let exportContent: string;
    if (this.currentSceneId === 'dfg') {
      const p = this.paramsByScene.dfg as DfgParams;
      exportContent = buildExportableInoFile('dfg', code, {
        baseSpeed: p.baseSpeed,
        maxSpeed: p.maxSpeed,
        minSpeed: p.minSpeed,
        kp: p.kp,
        kd: p.kd,
        threshold: p.threshold,
        fanPct: p.fanPct,
      });
    } else {
      const p = this.paramsByScene.v2 as V2Params;
      exportContent = buildExportableInoFile('v2', code, {
        baseSpeed: p.basePwm,
        maxSpeed: p.maxPwm,
        minSpeed: -p.slowPwm,
        kp: p.kp,
        kd: p.kd,
        threshold: p.noiseGate,
      });
    }

    const blob = new Blob([exportContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = this.currentSceneId === 'dfg' ? 'xe_dfg_edf_16ir.ino' : 'xe_v2_qtr8a.ino';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  private bindUi(): void {
    // Scene switching
    document.querySelectorAll<HTMLButtonElement>('.scene-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.scene as SceneId;
        if (id && id !== this.currentSceneId) {
          this.loadScene(id);
        }
      });
    });

    // Track switching
    document.querySelectorAll<HTMLButtonElement>('.track-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.track as TrackId;
        if (id) this.switchTrack(id);
      });
    });

    // DFG control mode toggle (PD Analog vs Mask)
    const setDfgMode = (mode: DfgControlMode) => {
      const p = this.paramsByScene.dfg as DfgParams;
      p.controlMode = mode;
      this.usingCustomCodeByScene.dfg = false;
      this.syncCodeBadge();
      this.syncDfgModeButtons();
      this.sendWorker({ type: 'setUserCode', jsBody: null });
      this.sendWorker({ type: 'updateParams', params: { ...p } });
    };
    document.getElementById('dfg-mode-pd')?.addEventListener('click', () => setDfgMode('pd'));
    document.getElementById('dfg-mode-mask')?.addEventListener('click', () => setDfgMode('mask'));

    // Right pane tabs (Params vs Code .ino)
    const rtabParams = document.getElementById('rtab-params')!;
    const rtabCode = document.getElementById('rtab-code')!;
    const panelParams = document.getElementById('rtab-panel-params')!;
    const panelCode = document.getElementById('rtab-panel-code')!;

    rtabParams.addEventListener('click', () => {
      rtabParams.classList.add('is-active');
      rtabCode.classList.remove('is-active');
      rtabParams.setAttribute('aria-selected', 'true');
      rtabCode.setAttribute('aria-selected', 'false');
      panelParams.classList.remove('is-hidden');
      panelCode.classList.add('is-hidden');
      this.workspaceGrid.classList.remove('code-wide');
    });

    rtabCode.addEventListener('click', () => {
      rtabCode.classList.add('is-active');
      rtabParams.classList.remove('is-active');
      rtabCode.setAttribute('aria-selected', 'true');
      rtabParams.setAttribute('aria-selected', 'false');
      panelCode.classList.remove('is-hidden');
      panelParams.classList.add('is-hidden');
      this.workspaceGrid.classList.add('code-wide');
    });

    // Code editor interactions
    this.inoTemplateSelect.addEventListener('change', () => {
      const idx = parseInt(this.inoTemplateSelect.value, 10) || 0;
      const tpl = INO_TEMPLATES[this.currentSceneId][idx];
      if (tpl) {
        this.codeEditor.setValue(tpl.code);
        this.codeByScene[this.currentSceneId] = tpl.code;
      }
    });

    document.getElementById('btn-run-code')?.addEventListener('click', () => this.applyUserCode());
    document.getElementById('btn-export-ino')?.addEventListener('click', () => this.exportInoFile());
    document.getElementById('btn-revert-builtin')?.addEventListener('click', () => {
      this.usingCustomCodeByScene[this.currentSceneId] = false;
      this.codeErrorBox.classList.add('is-hidden');
      this.syncCodeBadge();
      this.sendWorker({ type: 'setUserCode', jsBody: null });
    });

    // Kit Lô 0 Modal
    const preorderForm = document.getElementById('kit-preorder-form') as HTMLFormElement | null;
    const kitFeedback = document.getElementById('kit-form-feedback');
    document.getElementById('btn-kit-cta')?.addEventListener('click', () => {
      const modelSelect = document.getElementById('kit-model') as HTMLSelectElement | null;
      if (modelSelect) modelSelect.value = this.currentSceneId;
      kitFeedback?.classList.add('is-hidden');
      this.kitModal.classList.remove('is-hidden');
    });
    const closeKit = () => this.kitModal.classList.add('is-hidden');
    document.getElementById('btn-close-kit')?.addEventListener('click', closeKit);
    document.getElementById('btn-export-from-modal')?.addEventListener('click', () => {
      this.exportInoFile();
    });
    preorderForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = (document.getElementById('kit-name') as HTMLInputElement).value.trim();
      const contact = (document.getElementById('kit-contact') as HTMLInputElement).value.trim();
      const kitModel = (document.getElementById('kit-model') as HTMLSelectElement).value;
      if (!name || !contact) return;
      try {
        const list = JSON.parse(localStorage.getItem('mujoco_linesim_preorders') || '[]');
        list.push({ name, contact, kitModel, createdAt: new Date().toISOString() });
        localStorage.setItem('mujoco_linesim_preorders', JSON.stringify(list));
      } catch {
        // ignore storage restrictions
      }
      if (kitFeedback) {
        kitFeedback.textContent = `Đã ghi nhận đăng ký Lô 0 (ưu đãi 20%) cho ${name} (${contact}).`;
        kitFeedback.classList.remove('is-hidden');
      }
      preorderForm.reset();
    });
    this.kitModal.addEventListener('click', (e) => {
      if (e.target === this.kitModal) closeKit();
    });

    // Run / Pause
    this.btnRunToggle.addEventListener('click', () => {
      this.isRunning = !this.isRunning;
      this.btnRunToggle.textContent = this.isRunning ? 'Tạm dừng' : 'Chạy tiếp';
      this.lastTickMs = performance.now();
      if (this.isReady) {
        this.setState(this.isRunning ? 'running' : 'paused', '');
      }
    });

    // Reset
    document.getElementById('btn-reset')?.addEventListener('click', () => {
      this.plot.clear();
      this.sendWorker({ type: 'reset' });
    });

    // Defaults
    document.getElementById('btn-defaults')?.addEventListener('click', () => {
      this.paramsByScene[this.currentSceneId] = { ...SCENES[this.currentSceneId].defaultParams };
      this.syncDfgModeButtons();
      this.renderParamInspector();
      this.sendWorker({ type: 'updateParams', params: { ...this.paramsByScene[this.currentSceneId] } });
    });

    // Pane toggles
    const bindPaneToggle = (btnId: string, cls: string) => {
      const btn = document.getElementById(btnId);
      btn?.addEventListener('click', () => {
        const hidden = this.workspaceGrid.classList.toggle(cls);
        btn.classList.toggle('is-active', !hidden);
      });
    };
    bindPaneToggle('toggle-left', 'hide-left');
    bindPaneToggle('toggle-bottom', 'hide-bottom');
    bindPaneToggle('toggle-right', 'hide-right');

    // Pointer tool (Orbit vs Push)
    const toolOrbit = document.getElementById('tool-orbit')!;
    const toolPush = document.getElementById('tool-push')!;
    toolOrbit.addEventListener('click', () => {
      toolOrbit.classList.add('is-active');
      toolPush.classList.remove('is-active');
      this.viewer.setPointerTool('orbit');
    });
    toolPush.addEventListener('click', () => {
      toolPush.classList.add('is-active');
      toolOrbit.classList.remove('is-active');
      this.viewer.setPointerTool('push');
    });

    // Camera presets
    const camBtns = document.querySelectorAll<HTMLButtonElement>('[data-cam]');
    camBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        camBtns.forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        this.viewer.setCameraPreset(btn.dataset.cam as CameraPreset);
      });
    });

    // Sim speed
    const speedBtns = document.querySelectorAll<HTMLButtonElement>('[data-speed]');
    speedBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        speedBtns.forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        this.simSpeed = parseFloat(btn.dataset.speed || '1');
      });
    });

    // Visual overlays
    const readOverlays = (): ViewerOverlayFlags => ({
      xray: (document.getElementById('chk-xray') as HTMLInputElement).checked,
      collisions: (document.getElementById('chk-collisions') as HTMLInputElement).checked,
      contacts: (document.getElementById('chk-contacts') as HTMLInputElement).checked,
      joints: (document.getElementById('chk-joints') as HTMLInputElement).checked,
      sensors: (document.getElementById('chk-sensors') as HTMLInputElement).checked,
    });
    ['chk-xray', 'chk-collisions', 'chk-contacts', 'chk-joints', 'chk-sensors'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => {
        this.viewer.setOverlays(readOverlays());
      });
    });

    // Nudges
    document.getElementById('btn-nudge-left')?.addEventListener('click', () => {
      this.sendWorker({ type: 'nudge', bodyId: 1, impulse: [0, 0.35, 0.08] });
    });
    document.getElementById('btn-nudge-right')?.addEventListener('click', () => {
      this.sendWorker({ type: 'nudge', bodyId: 1, impulse: [0, -0.35, 0.08] });
    });

    // Manual WASD drive
    const syncManual = () => {
      let throttle = 0;
      let steer = 0;
      if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) throttle += 1;
      if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) throttle -= 1;
      if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) steer -= 1;
      if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) steer += 1;
      this.sendWorker({
        type: 'manual',
        manual: { enabled: this.manualEnabled, throttle, steer },
      });
    };

    this.chkManual.addEventListener('change', () => {
      this.manualEnabled = this.chkManual.checked;
      syncManual();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.kitModal.classList.contains('is-hidden')) {
        this.kitModal.classList.add('is-hidden');
        return;
      }
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.closest('.cm-editor')) return;
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        this.pressedKeys.add(e.code);
        if (this.manualEnabled) syncManual();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.pressedKeys.delete(e.code);
      if (this.manualEnabled) syncManual();
    });
  }

  private startLoop(): void {
    this.lastTickMs = performance.now();
    const tick = (now: number) => {
      requestAnimationFrame(tick);
      const dtReal = Math.min(0.05, Math.max(0.001, (now - this.lastTickMs) / 1000));
      this.lastTickMs = now;

      if (this.isReady && this.isRunning && !this.awaitingStep) {
        this.awaitingStep = true;
        this.sendWorker({ type: 'step', simSecondsToAdvance: dtReal * this.simSpeed });
      }
    };
    requestAnimationFrame(tick);
  }
}

new LineSimApp();
