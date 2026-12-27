export type SceneId = 'dfg' | 'v2';
export type TrackId = 'official' | 'beginner' | 'technical';
export type DfgControlMode = 'pd' | 'mask';

export interface DfgParams {
  controlMode: DfgControlMode;
  baseSpeed: number;
  maxSpeed: number;
  minSpeed: number;
  kp: number;
  kd: number;
  threshold: number;
  fanPct: number;
  glareEnabled: boolean;
  glareMultiplier: number;
}

export interface V2Params {
  basePwm: number;
  slowPwm: number;
  maxPwm: number;
  kp: number;
  kd: number;
  noiseGate: number;
  glareEnabled: boolean;
  glareMultiplier: number;
}

export type RobotParams = DfgParams | V2Params;

export interface SceneDescriptor {
  id: SceneId;
  name: string;
  shortName: string;
  subtitle: string;
  xmlFile: string;
  basePath: string;
  trackTexture: string;
  hfieldFile: string;
  halfFloor: number;
  meshFiles: string[];
  chassisBodyName: string;
  sensorCount: number;
  defaultParams: RobotParams;
}

export interface GeomInitData {
  id: number;
  name: string;
  type: number;
  bodyId: number;
  group: number;
  dataId: number;
  matId: number;
  pos: [number, number, number];
  quat: [number, number, number, number];
  size: [number, number, number];
  rgba: [number, number, number, number];
  emission: number;
  roughness: number;
  metallic: number;
  isTrackMat: boolean;
}

export interface MeshInitData {
  verts: Float32Array;
  faces: Uint32Array;
}

export interface HfieldInitData {
  nrow: number;
  ncol: number;
  size: [number, number, number, number];
  data: Float32Array;
}

export interface JointInitData {
  id: number;
  name: string;
  bodyId: number;
  type: number;
  pos: [number, number, number];
  axis: [number, number, number];
}

export interface SceneInitPayload {
  sceneId: SceneId;
  nbody: number;
  nsite: number;
  chassisBodyId: number;
  bodyNames: string[];
  geoms: GeomInitData[];
  meshes: MeshInitData[];
  hfields: HfieldInitData[];
  joints: JointInitData[];
  timestep: number;
}

export interface TelemetrySnapshot {
  simTime: number;
  speedMs: number;
  posX: number;
  posY: number;
  posZ: number;
  yawDeg: number;
  pwmL: number;
  pwmR: number;
  rpmL: number;
  rpmR: number;
  sensors: number[];
  threshold: number;
  maskHex: string;
  linePos: number;
  lineErrorNorm: number; // -1..+1 centered line deviation
  lastDir: number;
  lost: boolean;
  dnf: boolean;
  lapCount: number;
  currentLapTime: number;
  bestLapTime: number | null;
  lastLapTime: number | null;
  clearanceMm: number;
  glarePct: number;
  edfForceN: number;
  contactCount: number;
  physicsMs: number;
  usingCustomCode: boolean;
  customCodeError: string | null;
}

export interface FramePayload {
  bodyPos: Float32Array;
  bodyQuat: Float32Array;
  sitePos: Float32Array;
  contacts: Float32Array;
  telemetry: TelemetrySnapshot;
}

export interface DragCommand {
  active: boolean;
  bodyId: number;
  localPoint: [number, number, number];
  targetWorldMj: [number, number, number];
}

export interface ManualDriveCommand {
  enabled: boolean;
  throttle: number;
  steer: number;
}

export type WorkerInMessage =
  | {
      type: 'init';
      scene: SceneDescriptor;
      wasmUrl: string;
      baseUrl: string;
      trackGray: Uint8Array;
      trackWidth: number;
      trackHeight: number;
      params: RobotParams;
    }
  | {
      type: 'setTrack';
      trackGray: Uint8Array;
      trackWidth: number;
      trackHeight: number;
    }
  | { type: 'step'; simSecondsToAdvance: number }
  | { type: 'reset' }
  | { type: 'updateParams'; params: RobotParams }
  | { type: 'setUserCode'; jsBody: string | null }
  | { type: 'drag'; drag: DragCommand }
  | { type: 'manual'; manual: ManualDriveCommand }
  | { type: 'nudge'; bodyId: number; impulse: [number, number, number] };

export type WorkerOutMessage =
  | { type: 'ready'; payload: SceneInitPayload }
  | { type: 'frame'; payload: FramePayload }
  | { type: 'status'; message: string }
  | { type: 'error'; message: string };
