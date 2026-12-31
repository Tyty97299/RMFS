import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { buildAircraftGLB, glbCacheKey } from "./ModelBuilder.js";

/**
 * Interactive 3D hangar preview rendered with Three.js.
 * The same procedural GLB is used in flight by Cesium, so what you see is what flies.
 */
export class HangarPreview {
  constructor(canvas, { onStatus } = {}) {
    this.canvas = canvas;
    this.onStatus = onStatus || (() => {});
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envMap;
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.5, 1500);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 160;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.9;
    this.pivot = new THREE.Group();
    this.scene.add(this.pivot);
    this.root = null;
    this.tokens = 0;
    this.size = { L: 60, H: 17, b: 60 };

    // Lighting rig
    const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x1c1f26, 0.55);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(18, 28, 22);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x8fb6ff, 1.4);
    rim.position.set(-24, 10, -20);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight(0xffe8c8, 0.65);
    fill.position.set(-8, 4, 24);
    this.scene.add(fill);

    // Hangar floor: dark glossy disc with concentric markings.
    const floorTex = makeFloorTexture();
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(130, 64),
      new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.55, metalness: 0.35, transparent: true }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    this.scene.add(floor);
    const glow = new THREE.Mesh(
      new THREE.RingGeometry(18, 19.2, 80),
      new THREE.MeshBasicMaterial({ color: 0x53b8ff, transparent: true, opacity: 0.22, side: THREE.DoubleSide }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.0;
    this.scene.add(glow);

    this.clock = new THREE.Clock();
    this._resize();
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(canvas.parentElement || canvas);
    this._raf = requestAnimationFrame(() => this._animate());
  }

  _resize() {
    const parent = this.canvas.parentElement || this.canvas;
    const w = Math.max(1, parent.clientWidth), h = Math.max(1, parent.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _frame(ac, cgH) {
    this._cgH = cgH;
    const dist = Math.max(ac.lengthM, ac.wingspanM) * 2.15;
    this.controls.minDistance = ac.lengthM * 0.45;
    this.controls.maxDistance = ac.lengthM * 5;
    this.camera.position.set(dist * 0.62, cgH + ac.lengthM * 0.24, dist * 0.62);
    this.controls.target.set(0, cgH * 0.15, 0);
    this.controls.update();
    // floor sits at wheel contact level: model wheels at y = -cgH in local space
    this.root.position.y = cgH;
  }

  async setAircraft(aircraft, livery, customImageUrl = null) {
    const token = ++this.tokens;
    this.onStatus("Building aircraft…");
    let built;
    try {
      built = await buildAircraftGLB({ aircraft, livery, config: { gearDown: true, flaps: 1, spoilers: 0 }, customImageUrl });
    } catch (err) {
      console.error("GLB build failed", err);
      this.onStatus("Aircraft preview failed");
      return;
    }
    if (token !== this.tokens) return;
    const loader = new GLTFLoader();
    let gltf;
    try {
      gltf = await loader.parseAsync(built.glb.buffer, "");
    } catch (err) {
      console.error("GLTF parse failed", err);
      this.onStatus("Aircraft preview failed");
      return;
    }
    if (token !== this.tokens) { disposeObject(gltf.scene); return; }
    if (this.root) { this.pivot.remove(this.root); disposeObject(this.root); }
    this.root = gltf.scene;
    this.root.traverse((o) => {
      if (o.isMesh) {
        o.material.envMapIntensity = 1.0;
        o.castShadow = false; o.receiveShadow = false;
        if (o.material.map) o.material.map.anisotropy = 4;
        o.frustumCulled = false;
      }
    });
    this.pivot.add(this.root);
    this._frame(aircraft, built.cgH);
    this.controls.autoRotate = true;
    this.onStatus(`${built.triangles.toLocaleString("en-US")} triangles · live GLB`);
  }

  _animate() {
    this._raf = requestAnimationFrame(() => this._animate());
    const dt = Math.min(0.05, this.clock.getDelta());
    this.controls.update(dt);
    if (this.root) {
      // Gentle idle pitch bob so the aircraft feels alive in the hangar.
      this.root.position.y = (this._cgH || 0);
    }
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._ro?.disconnect();
    this.controls.dispose();
    if (this.root) disposeObject(this.root);
    this.envMap?.dispose();
    this.renderer.dispose();
  }
}

function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.isMesh) {
      o.geometry?.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) { m?.map?.dispose?.(); m?.dispose?.(); }
    }
  });
}

function makeFloorTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 1024;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(512, 512, 40, 512, 512, 512);
  grad.addColorStop(0, "#323945");
  grad.addColorStop(0.45, "#20252e");
  grad.addColorStop(1, "#0c0e12");
  g.fillStyle = grad; g.fillRect(0, 0, 1024, 1024);
  g.strokeStyle = "rgba(140,170,210,0.12)"; g.lineWidth = 2;
  for (const r of [150, 300, 450]) { g.beginPath(); g.arc(512, 512, r, 0, Math.PI * 2); g.stroke(); }
  g.strokeStyle = "rgba(140,170,210,0.08)";
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    g.beginPath(); g.moveTo(512 + Math.cos(a) * 150, 512 + Math.sin(a) * 150); g.lineTo(512 + Math.cos(a) * 470, 512 + Math.sin(a) * 470); g.stroke();
  }
  g.strokeStyle = "rgba(255,205,80,0.35)"; g.lineWidth = 4;
  g.beginPath(); g.arc(512, 512, 205, 0, Math.PI * 2); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
