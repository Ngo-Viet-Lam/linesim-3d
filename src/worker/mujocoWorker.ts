import loadMujoco from '@mujoco/mujoco';
import { DfgController, type CustomControlFn } from '../controllers/dfgController';
import { V2Controller } from '../controllers/v2Controller';
import type {
  DfgParams,
  DragCommand,
  GeomInitData,
  HfieldInitData,
  JointInitData,
  ManualDriveCommand,
  MeshInitData,
  RobotParams,
  SceneDescriptor,
  SceneInitPayload,
  V2Params,
  WorkerInMessage,
  WorkerOutMessage,
} from '../types';

type MujocoModule = Awaited<ReturnType<typeof loadMujoco>>;
type MjModel = ReturnType<MujocoModule['MjModel']['mj_loadXML']>;
type MjData = InstanceType<MujocoModule['MjData']>;

let mujoco: MujocoModule | null = null;
let loadedWasmUrl = '';
let model: MjModel | null = null;
let data: MjData | null = null;

let currentScene: SceneDescriptor | null = null;
let dfgCtrl: DfgController | null = null;
let v2Ctrl: V2Controller | null = null;
let customFn: CustomControlFn | null = null;
let customCodeError: string | null = null;

let chassisBodyId = 1;
let wheelDofL = 0;
let wheelDofR = 0;

// Lap timer & DNF state
let lapCount = 0;
let lapStartTime = 0;
let bestLapTime: number | null = null;
let lastLapTime: number | null = null;
let halfwayPassed = false;
let prevChassisX = 0;
let lostAccumTime = 0;
let dnf = false;

let dragState: DragCommand = {
  active: false,
  bodyId: 1,
  localPoint: [0, 0, 0],
  targetWorldMj: [0, 0, 0],
};

let manualDrive: ManualDriveCommand = {
  enabled: false,
  throttle: 0,
  steer: 0,
};

const decoder = new TextDecoder();

function post(msg: WorkerOutMessage, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    self.postMessage(msg, transfer);
  } else {
    self.postMessage(msg);
  }
}

function readCString(names: Uint8Array, adr: number): string {
  if (adr < 0 || adr >= names.length) return '';
  let end = adr;
  while (end < names.length && names[end] !== 0) end++;
  return decoder.decode(names.subarray(adr, end));
}

function quatToYawDeg(w: number, x: number, y: number, z: number): number {
  const siny = 2.0 * (w * z + x * y);
  const cosy = 1.0 - 2.0 * (y * y + z * z);
  return (Math.atan2(siny, cosy) * 180.0) / Math.PI;
}

function rotateVecByQuat(
  w: number,
  x: number,
  y: number,
  z: number,
  vx: number,
  vy: number,
  vz: number,
): [number, number, number] {
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

function ensureDirTree(fs: MujocoModule['FS'], dir: string): void {
  try {
    fs.mkdirTree(dir, 0o777);
  } catch {
    // ignore if already exists
  }
}

async function fetchBinary(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Không tải được asset: ${url} (HTTP ${res.status})`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

function resetLapState(keepBest = false): void {
  lapCount = 0;
  lapStartTime = 0;
  lastLapTime = null;
  if (!keepBest) bestLapTime = null;
  halfwayPassed = false;
  prevChassisX = 0;
  lostAccumTime = 0;
  dnf = false;
}

function extractScenePayload(m: MjModel, scene: SceneDescriptor): SceneInitPayload {
  const names = m.names as Uint8Array;

  const bodyNames: string[] = [];
  for (let b = 0; b < m.nbody; b++) {
    bodyNames.push(readCString(names, m.name_bodyadr[b]));
  }

  const trackMatId = mujoco!.mj_name2id(m, mujoco!.mjtObj.mjOBJ_MATERIAL.value, 'track_mat');

  const geoms: GeomInitData[] = [];
  for (let g = 0; g < m.ngeom; g++) {
    const matId = m.geom_matid[g] as number;
    let rgba: [number, number, number, number] = [
      m.geom_rgba[g * 4],
      m.geom_rgba[g * 4 + 1],
      m.geom_rgba[g * 4 + 2],
      m.geom_rgba[g * 4 + 3],
    ];
    let emission = 0;
    let roughness = 0.55;
    let metallic = 0.08;

    if (matId >= 0) {
      rgba = [
        m.mat_rgba[matId * 4],
        m.mat_rgba[matId * 4 + 1],
        m.mat_rgba[matId * 4 + 2],
        m.mat_rgba[matId * 4 + 3],
      ];
      emission = m.mat_emission[matId] ?? 0;
      const spec = m.mat_specular[matId] ?? 0.3;
      const shin = m.mat_shininess[matId] ?? 0.4;
      roughness = Math.max(0.15, Math.min(0.92, 1.0 - shin * 0.65));
      metallic = spec > 0.65 ? 0.65 : spec > 0.45 ? 0.25 : 0.05;
    }

    geoms.push({
      id: g,
      name: readCString(names, m.name_geomadr[g]),
      type: m.geom_type[g],
      bodyId: m.geom_bodyid[g],
      group: m.geom_group[g],
      dataId: m.geom_dataid[g],
      matId,
      pos: [m.geom_pos[g * 3], m.geom_pos[g * 3 + 1], m.geom_pos[g * 3 + 2]],
      quat: [m.geom_quat[g * 4], m.geom_quat[g * 4 + 1], m.geom_quat[g * 4 + 2], m.geom_quat[g * 4 + 3]],
      size: [m.geom_size[g * 3], m.geom_size[g * 3 + 1], m.geom_size[g * 3 + 2]],
      rgba,
      emission,
      roughness,
      metallic,
      isTrackMat: matId === trackMatId && trackMatId >= 0,
    });
  }

  const meshes: MeshInitData[] = [];
  for (let i = 0; i < m.nmesh; i++) {
    const vAdr = m.mesh_vertadr[i] as number;
    const vNum = m.mesh_vertnum[i] as number;
    const fAdr = m.mesh_faceadr[i] as number;
    const fNum = m.mesh_facenum[i] as number;

    const verts = new Float32Array(vNum * 3);
    for (let k = 0; k < vNum * 3; k++) {
      verts[k] = m.mesh_vert[vAdr * 3 + k];
    }
    const faces = new Uint32Array(fNum * 3);
    for (let k = 0; k < fNum * 3; k++) {
      faces[k] = m.mesh_face[fAdr * 3 + k];
    }
    meshes.push({ verts, faces });
  }

  const hfields: HfieldInitData[] = [];
  for (let i = 0; i < m.nhfield; i++) {
    const nrow = m.hfield_nrow[i] as number;
    const ncol = m.hfield_ncol[i] as number;
    const adr = m.hfield_adr[i] as number;
    const hdata = new Float32Array(nrow * ncol);
    for (let k = 0; k < nrow * ncol; k++) {
      hdata[k] = m.hfield_data[adr + k];
    }
    hfields.push({
      nrow,
      ncol,
      size: [
        m.hfield_size[i * 4],
        m.hfield_size[i * 4 + 1],
        m.hfield_size[i * 4 + 2],
        m.hfield_size[i * 4 + 3],
      ],
      data: hdata,
    });
  }

  const joints: JointInitData[] = [];
  for (let j = 0; j < m.njnt; j++) {
    joints.push({
      id: j,
      name: readCString(names, m.name_jntadr[j]),
      bodyId: m.jnt_bodyid[j],
      type: m.jnt_type[j],
      pos: [m.jnt_pos[j * 3], m.jnt_pos[j * 3 + 1], m.jnt_pos[j * 3 + 2]],
      axis: [m.jnt_axis[j * 3], m.jnt_axis[j * 3 + 1], m.jnt_axis[j * 3 + 2]],
    });
  }

  return {
    sceneId: scene.id,
    nbody: m.nbody,
    nsite: m.nsite,
    chassisBodyId,
    bodyNames,
    geoms,
    meshes,
    hfields,
    joints,
    timestep: m.opt.timestep,
  };
}

function applyDragForce(m: MjModel, d: MjData): void {
  if (!dragState.active) return;
  const b = dragState.bodyId;
  if (b <= 0 || b >= m.nbody) return;

  const bx = d.xpos[b * 3];
  const by = d.xpos[b * 3 + 1];
  const bz = d.xpos[b * 3 + 2];
  const qw = d.xquat[b * 4];
  const qx = d.xquat[b * 4 + 1];
  const qy = d.xquat[b * 4 + 2];
  const qz = d.xquat[b * 4 + 3];

  const [rxLocal, ryLocal, rzLocal] = rotateVecByQuat(
    qw,
    qx,
    qy,
    qz,
    dragState.localPoint[0],
    dragState.localPoint[1],
    dragState.localPoint[2],
  );
  const ax = bx + rxLocal;
  const ay = by + ryLocal;
  const az = bz + rzLocal;

  const [tx, ty, tz] = dragState.targetWorldMj;
  const dx = tx - ax;
  const dy = ty - ay;
  const dz = tz - az;

  const vx = d.cvel[b * 6 + 3];
  const vy = d.cvel[b * 6 + 4];
  const vz = d.cvel[b * 6 + 5];

  const stiffness = 65.0;
  const damping = 5.5;
  let fx = stiffness * dx - damping * vx;
  let fy = stiffness * dy - damping * vy;
  let fz = stiffness * dz - damping * vz;

  const fMag = Math.hypot(fx, fy, fz);
  const maxForce = 18.0;
  if (fMag > maxForce) {
    const s = maxForce / fMag;
    fx *= s;
    fy *= s;
    fz *= s;
  }

  const cx = d.xipos[b * 3];
  const cy = d.xipos[b * 3 + 1];
  const cz = d.xipos[b * 3 + 2];
  const rx = ax - cx;
  const ry = ay - cy;
  const rz = az - cz;

  const taux = ry * fz - rz * fy;
  const tauy = rz * fx - rx * fz;
  const tauz = rx * fy - ry * fx;

  d.xfrc_applied[b * 6] += fx;
  d.xfrc_applied[b * 6 + 1] += fy;
  d.xfrc_applied[b * 6 + 2] += fz;
  d.xfrc_applied[b * 6 + 3] += taux;
  d.xfrc_applied[b * 6 + 4] += tauy;
  d.xfrc_applied[b * 6 + 5] += tauz;
}

function updateLapAndDnf(px: number, py: number, simTime: number, dt: number, isLost: boolean): void {
  if (py > 0.42 || (py > 0.25 && px < -0.45)) {
    halfwayPassed = true;
  }
  if (halfwayPassed && prevChassisX < 0 && px >= 0 && Math.abs(py) < 0.28) {
    const dur = simTime - lapStartTime;
    if (dur > 2.0) {
      lapCount++;
      lastLapTime = dur;
      if (bestLapTime === null || dur < bestLapTime) {
        bestLapTime = dur;
      }
      lapStartTime = simTime;
      halfwayPassed = false;
    }
  }
  prevChassisX = px;

  if (isLost) {
    lostAccumTime += dt;
    if (lostAccumTime >= 2.5) {
      dnf = true;
    }
  } else {
    lostAccumTime = 0;
  }
}

function buildAndSendFrame(physicsMs: number): void {
  if (!model || !data || !currentScene) return;

  const nbody = model.nbody;
  const nsite = model.nsite;

  const bodyPos = new Float32Array(nbody * 3);
  for (let i = 0; i < nbody * 3; i++) bodyPos[i] = data.xpos[i];

  const bodyQuat = new Float32Array(nbody * 4);
  for (let i = 0; i < nbody * 4; i++) bodyQuat[i] = data.xquat[i];

  const sitePos = new Float32Array(nsite * 3);
  for (let i = 0; i < nsite * 3; i++) sitePos[i] = data.site_xpos[i];

  const cons = data.contact;
  const ncon = cons.size();
  const contacts = new Float32Array(ncon * 4);
  for (let i = 0; i < ncon; i++) {
    const c = cons.get(i);
    if (c) {
      contacts[i * 4] = c.pos[0];
      contacts[i * 4 + 1] = c.pos[1];
      contacts[i * 4 + 2] = c.pos[2];
      contacts[i * 4 + 3] = c.dist;
      c.delete?.();
    }
  }
  cons.delete();

  const b = chassisBodyId;
  const px = data.xpos[b * 3];
  const py = data.xpos[b * 3 + 1];
  const pz = data.xpos[b * 3 + 2];
  const yawDeg = quatToYawDeg(
    data.xquat[b * 4],
    data.xquat[b * 4 + 1],
    data.xquat[b * 4 + 2],
    data.xquat[b * 4 + 3],
  );
  const speedMs = Math.hypot(data.qvel[0], data.qvel[1]);
  const rpmL = (Math.abs(data.qvel[wheelDofL]) * 60.0) / (2.0 * Math.PI);
  const rpmR = (Math.abs(data.qvel[wheelDofR]) * 60.0) / (2.0 * Math.PI);

  let telemetry;
  if (currentScene.id === 'dfg' && dfgCtrl) {
    telemetry = {
      simTime: data.time,
      speedMs,
      posX: px,
      posY: py,
      posZ: pz,
      yawDeg,
      pwmL: dfgCtrl.pwmL,
      pwmR: dfgCtrl.pwmR,
      rpmL,
      rpmR,
      sensors: [...dfgCtrl.lastVals],
      threshold: dfgCtrl.params.threshold,
      maskHex: `0x${dfgCtrl.mask.toString(16).toUpperCase().padStart(4, '0')}`,
      linePos: dfgCtrl.linePos,
      lineErrorNorm: dfgCtrl.lineErrorNorm,
      lastDir: dfgCtrl.lastDir,
      lost: dfgCtrl.lost,
      dnf,
      lapCount,
      currentLapTime: data.time - lapStartTime,
      bestLapTime,
      lastLapTime,
      clearanceMm: dfgCtrl.avgClearanceMm,
      glarePct: Math.round(dfgCtrl.avgGlare * 100),
      edfForceN: dfgCtrl.getEdfForceN(),
      contactCount: ncon,
      physicsMs,
      usingCustomCode: customFn !== null,
      customCodeError,
    };
  } else if (v2Ctrl) {
    telemetry = {
      simTime: data.time,
      speedMs,
      posX: px,
      posY: py,
      posZ: pz,
      yawDeg,
      pwmL: v2Ctrl.lastPwmL,
      pwmR: v2Ctrl.lastPwmR,
      rpmL,
      rpmR,
      sensors: [...v2Ctrl.lastVals],
      threshold: v2Ctrl.params.noiseGate,
      maskHex: `0x${v2Ctrl.mask.toString(16).toUpperCase().padStart(2, '0')}`,
      linePos: v2Ctrl.lastPos,
      lineErrorNorm: v2Ctrl.lineErrorNorm,
      lastDir: v2Ctrl.lastDir,
      lost: v2Ctrl.lastLost,
      dnf,
      lapCount,
      currentLapTime: data.time - lapStartTime,
      bestLapTime,
      lastLapTime,
      clearanceMm: v2Ctrl.avgClearanceMm,
      glarePct: Math.round(v2Ctrl.avgGlare * 100),
      edfForceN: 0,
      contactCount: ncon,
      physicsMs,
      usingCustomCode: customFn !== null,
      customCodeError,
    };
  } else {
    return;
  }

  post(
    {
      type: 'frame',
      payload: { bodyPos, bodyQuat, sitePos, contacts, telemetry },
    },
    [bodyPos.buffer, bodyQuat.buffer, sitePos.buffer, contacts.buffer],
  );
}

async function handleInit(msg: Extract<WorkerInMessage, { type: 'init' }>): Promise<void> {
  const { scene, wasmUrl, baseUrl, trackGray, trackWidth, trackHeight, params } = msg;
  post({ type: 'status', message: `Đang khởi tạo MuJoCo WASM (${scene.shortName})...` });

  if (!mujoco || loadedWasmUrl !== wasmUrl) {
    mujoco = await loadMujoco({
      locateFile: (file: string) => (file.endsWith('.wasm') ? wasmUrl : file),
    });
    loadedWasmUrl = wasmUrl;
  }

  if (data) {
    data.delete();
    data = null;
  }
  if (model) {
    model.delete();
    model = null;
  }

  const workDir = `/working/${scene.id}`;
  ensureDirTree(mujoco.FS, `${workDir}/meshes`);

  post({
    type: 'status',
    message: `Đang nạp ${scene.meshFiles.length} file STL & texture vào VFS...`,
  });

  const rootUrl = new URL(scene.basePath.replace(/\/$/, '') + '/', baseUrl).href;

  const [xmlBytes, trackBytes, hfieldBytes, ...meshBytesList] = await Promise.all([
    fetchBinary(`${rootUrl}${scene.xmlFile}`),
    fetchBinary(`${rootUrl}${scene.trackTexture}`),
    fetchBinary(`${rootUrl}${scene.hfieldFile}`),
    ...scene.meshFiles.map((f) => fetchBinary(`${rootUrl}meshes/${f}`)),
  ]);

  mujoco.FS.writeFile(`${workDir}/${scene.xmlFile}`, xmlBytes);
  mujoco.FS.writeFile(`${workDir}/${scene.trackTexture}`, trackBytes);
  mujoco.FS.writeFile(`${workDir}/${scene.hfieldFile}`, hfieldBytes);
  scene.meshFiles.forEach((f, idx) => {
    mujoco!.FS.writeFile(`${workDir}/meshes/${f}`, meshBytesList[idx]);
  });

  post({ type: 'status', message: 'Đang biên dịch mô hình MuJoCo (mj_loadXML)...' });
  model = mujoco.MjModel.mj_loadXML(`${workDir}/${scene.xmlFile}`);
  data = new mujoco.MjData(model);
  mujoco.mj_forward(model, data);

  currentScene = scene;
  resetLapState(false);
  chassisBodyId = mujoco.mj_name2id(
    model,
    mujoco.mjtObj.mjOBJ_BODY.value,
    scene.chassisBodyName,
  );
  if (chassisBodyId < 0) chassisBodyId = 1;

  if (scene.id === 'dfg') {
    const jfl = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT.value, 'j_fl');
    const jfr = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT.value, 'j_fr');
    wheelDofL = model.jnt_dofadr[jfl];
    wheelDofR = model.jnt_dofadr[jfr];
    dfgCtrl = new DfgController(trackGray, trackWidth, trackHeight, params as DfgParams);
    v2Ctrl = null;
  } else {
    const jl = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT.value, 'left_wheel_joint');
    const jr = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT.value, 'right_wheel_joint');
    wheelDofL = model.jnt_dofadr[jl];
    wheelDofR = model.jnt_dofadr[jr];
    v2Ctrl = new V2Controller(trackGray, trackWidth, trackHeight, params as V2Params);
    dfgCtrl = null;
  }

  const initPayload = extractScenePayload(model, scene);
  const transfer: Transferable[] = [];
  for (const m of initPayload.meshes) {
    transfer.push(m.verts.buffer, m.faces.buffer);
  }
  for (const h of initPayload.hfields) {
    transfer.push(h.data.buffer);
  }

  post({ type: 'ready', payload: initPayload }, transfer);
  buildAndSendFrame(0);
}

function handleStep(simSecondsToAdvance: number): void {
  if (!mujoco || !model || !data || !currentScene) return;

  const t0 = performance.now();
  const dt = model.opt.timestep;
  const substeps = Math.max(1, Math.min(120, Math.round(simSecondsToAdvance / dt)));

  for (let s = 0; s < substeps; s++) {
    for (let k = 0; k < model.nbody * 6; k++) {
      data.xfrc_applied[k] = 0;
    }

    let isLost = false;
    if (currentScene.id === 'dfg' && dfgCtrl) {
      const res = dfgCtrl.step(data.site_xpos, data.time, dt, manualDrive, customFn);
      if (res.customError) {
        customCodeError = res.customError;
        customFn = null;
      }
      data.ctrl[0] = res.wl;
      data.ctrl[1] = res.wl;
      data.ctrl[2] = res.wr;
      data.ctrl[3] = res.wr;
      data.xfrc_applied[chassisBodyId * 6 + 2] = dfgCtrl.getEdfForceN();
      isLost = dfgCtrl.lost;
    } else if (v2Ctrl) {
      const res = v2Ctrl.step(data.site_xpos, data.time, dt, manualDrive, customFn);
      if (res.customError) {
        customCodeError = res.customError;
        customFn = null;
      }
      data.ctrl[0] = res.wl;
      data.ctrl[1] = res.wr;
      isLost = v2Ctrl.lastLost;
    }

    applyDragForce(model, data);
    mujoco.mj_step(model, data);

    const px = data.xpos[chassisBodyId * 3];
    const py = data.xpos[chassisBodyId * 3 + 1];
    updateLapAndDnf(px, py, data.time, dt, isLost);
  }

  const physicsMs = performance.now() - t0;
  buildAndSendFrame(physicsMs);
}

function handleReset(keepBest = true): void {
  if (!mujoco || !model || !data) return;
  mujoco.mj_resetData(model, data);
  mujoco.mj_forward(model, data);
  dfgCtrl?.reset();
  v2Ctrl?.reset();
  resetLapState(keepBest);
  dragState.active = false;
  buildAndSendFrame(0);
}

self.onmessage = async (ev: MessageEvent<WorkerInMessage>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'init':
        await handleInit(msg);
        break;
      case 'setTrack':
        dfgCtrl?.setTrackGray(msg.trackGray, msg.trackWidth, msg.trackHeight);
        v2Ctrl?.setTrackGray(msg.trackGray, msg.trackWidth, msg.trackHeight);
        handleReset(false);
        break;
      case 'step':
        handleStep(msg.simSecondsToAdvance);
        break;
      case 'reset':
        handleReset(true);
        break;
      case 'updateParams':
        if (dfgCtrl) dfgCtrl.params = { ...(msg.params as DfgParams) };
        if (v2Ctrl) v2Ctrl.params = { ...(msg.params as V2Params) };
        break;
      case 'setUserCode':
        if (msg.jsBody === null) {
          customFn = null;
          customCodeError = null;
        } else {
          try {
            customFn = new Function('sensors', 'n', 'dt', 'state', msg.jsBody) as CustomControlFn;
            customCodeError = null;
          } catch (err) {
            customFn = null;
            customCodeError = err instanceof Error ? err.message : String(err);
          }
        }
        break;
      case 'drag':
        dragState = msg.drag;
        break;
      case 'manual':
        manualDrive = msg.manual;
        break;
      case 'nudge':
        if (model && data) {
          data.qvel[0] += msg.impulse[0];
          data.qvel[1] += msg.impulse[1];
          data.qvel[2] += msg.impulse[2];
        }
        break;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({ type: 'error', message });
  }
};
