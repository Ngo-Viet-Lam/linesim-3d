import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { DragCommand, FramePayload, GeomInitData, SceneInitPayload } from '../types';

export type CameraPreset = 'orbit' | 'chase' | 'top' | 'sensor';

export interface ViewerOverlayFlags {
  xray: boolean;
  collisions: boolean;
  contacts: boolean;
  joints: boolean;
  sensors: boolean;
}

const MJ_GEOM = {
  PLANE: 0,
  HFIELD: 1,
  SPHERE: 2,
  CAPSULE: 3,
  ELLIPSOID: 4,
  CYLINDER: 5,
  BOX: 6,
  MESH: 7,
} as const;

export class MujocoViewer {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;

  private worldRoot: THREE.Group;
  private sceneGroup: THREE.Group;
  private bodyGroups: THREE.Group[] = [];
  private visualMeshes: THREE.Mesh[] = [];
  private collisionMeshes: THREE.Mesh[] = [];
  private jointHelpers: THREE.Object3D[] = [];
  private ledRedMat: THREE.MeshStandardMaterial | null = null;
  private ledGreenMat: THREE.MeshStandardMaterial | null = null;

  private contactInstanced: THREE.InstancedMesh;
  private sensorInstanced: THREE.InstancedMesh | null = null;
  private dragLine: THREE.Line;
  private dragTargetDot: THREE.Mesh;

  private chassisBodyId = 1;
  private nbody = 0;
  private nsite = 0;
  private cameraPreset: CameraPreset = 'chase';
  private overlays: ViewerOverlayFlags = {
    xray: false,
    collisions: false,
    contacts: true,
    joints: false,
    sensors: true,
  };

  private pointerTool: 'orbit' | 'push' = 'orbit';
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private dragState: {
    active: boolean;
    bodyId: number;
    localPoint: THREE.Vector3;
    lastTargetMj: THREE.Vector3;
  } = {
    active: false,
    bodyId: 1,
    localPoint: new THREE.Vector3(),
    lastTargetMj: new THREE.Vector3(),
  };

  private onDragUpdate?: (cmd: DragCommand) => void;
  private trackTexture: THREE.Texture | null = null;
  private trackMesh: THREE.Mesh | null = null;
  private resizeObserver: ResizeObserver;
  private rafId = 0;
  private smoothCamInit = false;
  private lastChassisPosThree = new THREE.Vector3();
  private lastChassisFwdThree = new THREE.Vector3(1, 0, 0);

  constructor(container: HTMLElement, onDragUpdate?: (cmd: DragCommand) => void) {
    this.container = container;
    this.onDragUpdate = onDragUpdate;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0a0d12');
    this.scene.fog = new THREE.Fog('#0a0d12', 4.5, 11.0);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(48, w / h, 0.01, 40);
    this.camera.position.set(-0.35, 0.24, 0.28);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 0.08;
    this.controls.maxDistance = 6.0;

    // Studio & arena lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.95);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
    keyLight.position.set(1.6, 3.2, 1.8);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 0.2;
    keyLight.shadow.camera.far = 10;
    const d = 2.4;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0004;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
    rimLight.position.set(-2.2, 1.5, -1.8);
    this.scene.add(rimLight);

    // Subtle workbench grid outside arena
    const grid = new THREE.GridHelper(10, 40, 0x1f2937, 0x141922);
    grid.position.y = -0.003;
    this.scene.add(grid);

    // MuJoCo Z-up -> Three.js Y-up root transform
    this.worldRoot = new THREE.Group();
    this.worldRoot.rotation.x = -Math.PI / 2;
    this.scene.add(this.worldRoot);

    this.sceneGroup = new THREE.Group();
    this.worldRoot.add(this.sceneGroup);

    // Contact points instanced mesh (rendered in Three.js world or worldRoot)
    const cGeo = new THREE.SphereGeometry(0.0032, 10, 8);
    const cMat = new THREE.MeshBasicMaterial({ color: 0x59b887, depthTest: false, transparent: true, opacity: 0.92 });
    this.contactInstanced = new THREE.InstancedMesh(cGeo, cMat, 64);
    this.contactInstanced.count = 0;
    this.contactInstanced.frustumCulled = false;
    this.contactInstanced.renderOrder = 20;
    this.worldRoot.add(this.contactInstanced);

    // Drag-to-push visual indicator
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xd99b4e, depthTest: false });
    this.dragLine = new THREE.Line(lineGeo, lineMat);
    this.dragLine.visible = false;
    this.dragLine.renderOrder = 30;
    this.worldRoot.add(this.dragLine);

    this.dragTargetDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.006, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xd99b4e, depthTest: false }),
    );
    this.dragTargetDot.visible = false;
    this.dragTargetDot.renderOrder = 31;
    this.worldRoot.add(this.dragTargetDot);

    this.bindPointerEvents();

    this.resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => this.handleResize());
    });
    this.resizeObserver.observe(this.container);
    this.handleResize();
    this.startRenderLoop();
  }

  public setPointerTool(tool: 'orbit' | 'push'): void {
    this.pointerTool = tool;
    this.renderer.domElement.style.cursor = tool === 'push' ? 'grab' : 'default';
  }

  public setCameraPreset(preset: CameraPreset): void {
    this.cameraPreset = preset;
    this.smoothCamInit = false;
  }

  public setOverlays(flags: ViewerOverlayFlags): void {
    this.overlays = { ...flags };
    for (const m of this.collisionMeshes) {
      m.visible = flags.collisions;
    }
    for (const m of this.visualMeshes) {
      const mat = m.material as THREE.MeshStandardMaterial;
      if (flags.xray) {
        mat.transparent = true;
        mat.opacity = 0.28;
        mat.depthWrite = false;
      } else {
        const baseOpacity = m.userData.baseOpacity ?? 1;
        mat.transparent = baseOpacity < 1;
        mat.opacity = baseOpacity;
        mat.depthWrite = baseOpacity >= 1;
      }
      mat.needsUpdate = true;
    }
    for (const j of this.jointHelpers) {
      j.visible = flags.joints;
    }
    this.contactInstanced.visible = flags.contacts;
    if (this.sensorInstanced) {
      this.sensorInstanced.visible = flags.sensors;
    }
  }

  public buildScene(init: SceneInitPayload, trackImage: HTMLImageElement): void {
    this.clearScene();
    this.nbody = init.nbody;
    this.nsite = init.nsite;
    this.chassisBodyId = init.chassisBodyId;
    this.smoothCamInit = false;

    this.trackTexture = new THREE.Texture(trackImage);
    this.trackTexture.colorSpace = THREE.SRGBColorSpace;
    this.trackTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.trackTexture.needsUpdate = true;

    for (let b = 0; b < init.nbody; b++) {
      const g = new THREE.Group();
      g.name = init.bodyNames[b] || `body_${b}`;
      g.userData.bodyId = b;
      this.sceneGroup.add(g);
      this.bodyGroups.push(g);
    }

    const collisionMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.72,
    });

    for (const geom of init.geoms) {
      const mesh = this.createGeomMesh(geom, init, collisionMat);
      if (!mesh) continue;
      mesh.position.set(geom.pos[0], geom.pos[1], geom.pos[2]);
      mesh.quaternion.set(geom.quat[1], geom.quat[2], geom.quat[3], geom.quat[0]);
      mesh.userData.bodyId = geom.bodyId;
      mesh.userData.geomName = geom.name;

      const parent = this.bodyGroups[geom.bodyId] ?? this.sceneGroup;
      parent.add(mesh);

      if (geom.group === 3) {
        mesh.visible = this.overlays.collisions;
        this.collisionMeshes.push(mesh);
      } else if (geom.bodyId > 0) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.visualMeshes.push(mesh);
      } else {
        mesh.receiveShadow = true;
      }

      if (geom.name === 'vis_led_r' && mesh.material instanceof THREE.MeshStandardMaterial) {
        this.ledRedMat = mesh.material;
      }
      if (geom.name === 'vis_led_g' && mesh.material instanceof THREE.MeshStandardMaterial) {
        this.ledGreenMat = mesh.material;
      }
    }

    // Joint axis helpers
    for (const j of init.joints) {
      if (j.type === 0) continue; // skip freejoint
      const dir = new THREE.Vector3(j.axis[0], j.axis[1], j.axis[2]).normalize();
      const origin = new THREE.Vector3(j.pos[0], j.pos[1], j.pos[2]);
      const arrow = new THREE.ArrowHelper(dir, origin, 0.045, 0xf59e0b, 0.011, 0.006);
      arrow.visible = this.overlays.joints;
      const parent = this.bodyGroups[j.bodyId] ?? this.sceneGroup;
      parent.add(arrow);
      this.jointHelpers.push(arrow);
    }

    // IR Sensor site visualization (16 or 8 spheres)
    if (init.nsite > 0) {
      const sGeo = new THREE.SphereGeometry(0.0024, 10, 8);
      const sMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      this.sensorInstanced = new THREE.InstancedMesh(sGeo, sMat, init.nsite);
      this.sensorInstanced.frustumCulled = false;
      this.sensorInstanced.visible = this.overlays.sensors;
      this.sensorInstanced.renderOrder = 15;
      for (let i = 0; i < init.nsite; i++) {
        this.sensorInstanced.setColorAt(i, new THREE.Color(0x38bdf8));
      }
      this.worldRoot.add(this.sensorInstanced);
    }

    this.setOverlays(this.overlays);
  }

  private createGeomMesh(
    geom: GeomInitData,
    init: SceneInitPayload,
    collisionMat: THREE.MeshBasicMaterial,
  ): THREE.Mesh | null {
    let geometry: THREE.BufferGeometry | null = null;

    if (geom.type === MJ_GEOM.MESH && geom.dataId >= 0 && geom.dataId < init.meshes.length) {
      const m = init.meshes[geom.dataId];
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.verts), 3));
      geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(m.faces), 1));
      geometry.computeVertexNormals();
    } else if (geom.type === MJ_GEOM.HFIELD && geom.dataId >= 0 && geom.dataId < init.hfields.length) {
      const hf = init.hfields[geom.dataId];
      const [sx, sy, sz] = hf.size;
      const rows = hf.nrow;
      const cols = hf.ncol;
      const pos = new Float32Array(rows * cols * 3);
      const uvs = new Float32Array(rows * cols * 2);
      const indices: number[] = [];

      for (let r = 0; r < rows; r++) {
        const v = r / (rows - 1);
        const y = -sy + v * 2 * sy;
        for (let c = 0; c < cols; c++) {
          const u = c / (cols - 1);
          const x = -sx + u * 2 * sx;
          const z = hf.data[r * cols + c] * sz;
          const idx = r * cols + c;
          pos[idx * 3] = x;
          pos[idx * 3 + 1] = y;
          pos[idx * 3 + 2] = z;
          uvs[idx * 2] = u;
          uvs[idx * 2 + 1] = v;
        }
      }
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const a = r * cols + c;
          const b = a + 1;
          const d = (r + 1) * cols + c;
          const e = d + 1;
          indices.push(a, b, d, b, e, d);
        }
      }
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
    } else if (geom.type === MJ_GEOM.BOX) {
      geometry = new THREE.BoxGeometry(geom.size[0] * 2, geom.size[1] * 2, geom.size[2] * 2);
    } else if (geom.type === MJ_GEOM.SPHERE) {
      geometry = new THREE.SphereGeometry(geom.size[0], 20, 16);
    } else if (geom.type === MJ_GEOM.CYLINDER) {
      geometry = new THREE.CylinderGeometry(geom.size[0], geom.size[0], geom.size[1] * 2, 24);
      geometry.rotateX(Math.PI / 2); // MuJoCo cylinder axis is Z, Three.js is Y
    } else if (geom.type === MJ_GEOM.PLANE) {
      const sx = geom.size[0] > 0 ? geom.size[0] * 2 : 12;
      const sy = geom.size[1] > 0 ? geom.size[1] * 2 : 12;
      geometry = new THREE.PlaneGeometry(sx, sy);
    }

    if (!geometry) return null;

    if (geom.group === 3) {
      return new THREE.Mesh(geometry, collisionMat);
    }

    let material: THREE.MeshStandardMaterial;
    if (geom.isTrackMat && this.trackTexture) {
      material = new THREE.MeshStandardMaterial({
        map: this.trackTexture,
        roughness: 0.82,
        metalness: 0.02,
      });
    } else {
      const color = new THREE.Color(geom.rgba[0], geom.rgba[1], geom.rgba[2]);
      material = new THREE.MeshStandardMaterial({
        color,
        roughness: geom.roughness,
        metalness: geom.metallic,
        emissive: geom.emission > 0 ? color.clone().multiplyScalar(geom.emission) : new THREE.Color(0x000000),
        transparent: geom.rgba[3] < 1,
        opacity: geom.rgba[3],
      });
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.baseOpacity = geom.rgba[3];
    if (geom.isTrackMat) {
      this.trackMesh = mesh;
    }
    return mesh;
  }

  public updateTrackTexture(source: HTMLImageElement | HTMLCanvasElement): void {
    const newTex = new THREE.Texture(source);
    newTex.colorSpace = THREE.SRGBColorSpace;
    newTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    newTex.needsUpdate = true;

    const oldTex = this.trackTexture;
    this.trackTexture = newTex;

    if (this.trackMesh && this.trackMesh.material instanceof THREE.MeshStandardMaterial) {
      this.trackMesh.material.map = newTex;
      this.trackMesh.material.needsUpdate = true;
    }
    if (oldTex) oldTex.dispose();
  }

  public applyFrame(frame: FramePayload): void {
    const { bodyPos, bodyQuat, sitePos, contacts, telemetry } = frame;

    for (let b = 0; b < this.nbody; b++) {
      const grp = this.bodyGroups[b];
      if (!grp) continue;
      grp.position.set(bodyPos[b * 3], bodyPos[b * 3 + 1], bodyPos[b * 3 + 2]);
      grp.quaternion.set(
        bodyQuat[b * 4 + 1],
        bodyQuat[b * 4 + 2],
        bodyQuat[b * 4 + 3],
        bodyQuat[b * 4],
      );
    }

    // Update contact markers
    const ncon = Math.min(64, Math.floor(contacts.length / 4));
    const mat4 = new THREE.Matrix4();
    for (let i = 0; i < ncon; i++) {
      mat4.makeTranslation(contacts[i * 4], contacts[i * 4 + 1], contacts[i * 4 + 2] + 0.002);
      this.contactInstanced.setMatrixAt(i, mat4);
    }
    this.contactInstanced.count = ncon;
    this.contactInstanced.instanceMatrix.needsUpdate = true;

    // Update IR site markers & colors
    if (this.sensorInstanced && this.nsite > 0) {
      const count = Math.min(this.nsite, telemetry.sensors.length);
      const activeCol = new THREE.Color(0xf97316);
      const idleCol = new THREE.Color(0x38bdf8);
      for (let i = 0; i < count; i++) {
        mat4.makeTranslation(sitePos[i * 3], sitePos[i * 3 + 1], sitePos[i * 3 + 2]);
        this.sensorInstanced.setMatrixAt(i, mat4);
        this.sensorInstanced.setColorAt(i, telemetry.sensors[i] >= telemetry.threshold ? activeCol : idleCol);
      }
      this.sensorInstanced.count = count;
      this.sensorInstanced.instanceMatrix.needsUpdate = true;
      if (this.sensorInstanced.instanceColor) this.sensorInstanced.instanceColor.needsUpdate = true;
    }

    // Update V2 LED status if present
    if (this.ledRedMat && this.ledGreenMat) {
      if (telemetry.lost) {
        this.ledRedMat.emissive.setRGB(0.95, 0.12, 0.12);
        this.ledGreenMat.emissive.setRGB(0.02, 0.1, 0.04);
      } else {
        this.ledRedMat.emissive.setRGB(0.1, 0.02, 0.02);
        this.ledGreenMat.emissive.setRGB(0.1, 0.9, 0.28);
      }
    }

    // Update drag line anchor if active
    if (this.dragState.active) {
      const b = this.dragState.bodyId;
      const grp = this.bodyGroups[b];
      if (grp) {
        const anchorMj = this.dragState.localPoint.clone().applyQuaternion(grp.quaternion).add(grp.position);
        const posAttr = this.dragLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        posAttr.setXYZ(0, anchorMj.x, anchorMj.y, anchorMj.z);
        posAttr.setXYZ(1, this.dragState.lastTargetMj.x, this.dragState.lastTargetMj.y, this.dragState.lastTargetMj.z);
        posAttr.needsUpdate = true;
      }
    }

    // Track chassis world position & forward vector in Three.js Y-up space
    const cGrp = this.bodyGroups[this.chassisBodyId];
    if (cGrp) {
      const cPosMj = cGrp.position.clone();
      const cFwdMj = new THREE.Vector3(1, 0, 0).applyQuaternion(cGrp.quaternion);
      this.lastChassisPosThree.copy(cPosMj);
      this.worldRoot.localToWorld(this.lastChassisPosThree);

      const fwdWorld = cPosMj.clone().add(cFwdMj);
      this.worldRoot.localToWorld(fwdWorld);
      this.lastChassisFwdThree.copy(fwdWorld).sub(this.lastChassisPosThree).normalize();
    }
  }

  private updatePresetCamera(): void {
    if (this.cameraPreset === 'orbit' || this.dragState.active) return;

    const target = this.lastChassisPosThree.clone();
    target.y += 0.022;
    const fwd = this.lastChassisFwdThree.clone();
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(1, 0, 0);
    fwd.normalize();

    const desiredPos = new THREE.Vector3();
    if (this.cameraPreset === 'chase') {
      desiredPos.copy(target).addScaledVector(fwd, -0.36);
      desiredPos.y += 0.21;
    } else if (this.cameraPreset === 'top') {
      desiredPos.copy(target).addScaledVector(fwd, -0.02);
      desiredPos.y += 0.95;
    } else if (this.cameraPreset === 'sensor') {
      const side = new THREE.Vector3(-fwd.z, 0, fwd.x);
      target.addScaledVector(fwd, 0.12);
      desiredPos.copy(target).addScaledVector(fwd, 0.19).addScaledVector(side, 0.14);
      desiredPos.y += 0.075;
    }

    if (!this.smoothCamInit) {
      this.camera.position.copy(desiredPos);
      this.controls.target.copy(target);
      this.smoothCamInit = true;
    } else {
      this.camera.position.lerp(desiredPos, 0.12);
      this.controls.target.lerp(target, 0.18);
    }
  }

  private bindPointerEvents(): void {
    const dom = this.renderer.domElement;

    const setNdc = (e: PointerEvent) => {
      const rect = dom.getBoundingClientRect();
      this.ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    dom.addEventListener('pointerdown', (e: PointerEvent) => {
      const wantPush = this.pointerTool === 'push' || e.shiftKey;
      if (!wantPush || e.button !== 0) return;

      setNdc(e);
      this.raycaster.setFromCamera(this.ndc, this.camera);
      const hits = this.raycaster.intersectObjects(this.visualMeshes, false);
      if (hits.length === 0) return;

      const hit = hits[0];
      const bodyId = (hit.object.userData.bodyId as number) ?? this.chassisBodyId;
      if (bodyId <= 0) return;

      const grp = this.bodyGroups[bodyId];
      if (!grp) return;

      e.stopPropagation();
      this.controls.enabled = false;
      dom.setPointerCapture(e.pointerId);
      dom.style.cursor = 'grabbing';

      const hitWorld = hit.point.clone();
      const hitMj = this.worldRoot.worldToLocal(hitWorld.clone());
      const localPt = hitMj.clone().sub(grp.position).applyQuaternion(grp.quaternion.clone().invert());

      this.dragPlane.set(new THREE.Vector3(0, 1, 0), -hitWorld.y);
      this.dragState = {
        active: true,
        bodyId,
        localPoint: localPt,
        lastTargetMj: hitMj.clone(),
      };
      this.dragLine.visible = true;
      this.dragTargetDot.visible = true;
      this.dragTargetDot.position.copy(hitMj);

      this.onDragUpdate?.({
        active: true,
        bodyId,
        localPoint: [localPt.x, localPt.y, localPt.z],
        targetWorldMj: [hitMj.x, hitMj.y, hitMj.z],
      });
    });

    dom.addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.dragState.active) return;
      setNdc(e);
      this.raycaster.setFromCamera(this.ndc, this.camera);
      const targetThree = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(this.dragPlane, targetThree)) {
        const targetMj = this.worldRoot.worldToLocal(targetThree.clone());
        // Keep subtle lift ceiling so user can slide or nudge realistically
        targetMj.z = Math.max(0.004, Math.min(0.35, targetMj.z));
        this.dragState.lastTargetMj.copy(targetMj);
        this.dragTargetDot.position.copy(targetMj);
        this.onDragUpdate?.({
          active: true,
          bodyId: this.dragState.bodyId,
          localPoint: [
            this.dragState.localPoint.x,
            this.dragState.localPoint.y,
            this.dragState.localPoint.z,
          ],
          targetWorldMj: [targetMj.x, targetMj.y, targetMj.z],
        });
      }
    });

    const endDrag = (e: PointerEvent) => {
      if (!this.dragState.active) return;
      this.dragState.active = false;
      this.controls.enabled = true;
      this.dragLine.visible = false;
      this.dragTargetDot.visible = false;
      dom.style.cursor = this.pointerTool === 'push' ? 'grab' : 'default';
      if (dom.hasPointerCapture(e.pointerId)) {
        dom.releasePointerCapture(e.pointerId);
      }
      this.onDragUpdate?.({
        active: false,
        bodyId: this.dragState.bodyId,
        localPoint: [0, 0, 0],
        targetWorldMj: [0, 0, 0],
      });
    };

    dom.addEventListener('pointerup', endDrag);
    dom.addEventListener('pointercancel', endDrag);
  }

  private handleResize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private startRenderLoop(): void {
    const render = () => {
      this.rafId = requestAnimationFrame(render);
      this.updatePresetCamera();
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(render);
  }

  private clearScene(): void {
    this.sceneGroup.clear();
    for (const m of [...this.visualMeshes, ...this.collisionMeshes]) {
      m.geometry.dispose();
      if (m.material instanceof THREE.Material) m.material.dispose();
    }
    this.visualMeshes = [];
    this.collisionMeshes = [];
    this.bodyGroups = [];
    this.jointHelpers = [];
    this.ledRedMat = null;
    this.ledGreenMat = null;
    this.trackMesh = null;
    if (this.sensorInstanced) {
      this.worldRoot.remove(this.sensorInstanced);
      this.sensorInstanced.geometry.dispose();
      (this.sensorInstanced.material as THREE.Material).dispose();
      this.sensorInstanced = null;
    }
    if (this.trackTexture) {
      this.trackTexture.dispose();
      this.trackTexture = null;
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.clearScene();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
