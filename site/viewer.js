// Scene viewer: plays one solved scene.glb and draws its skeletons and relations over it.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// one hue per relation, in this order (checked for colour-blind separation and contrast in light and dark)
export const RELATION_COLORS = { contact: '#2b6cdf', connect: '#e2642a', attach: '#2a9a60', orient: '#8757c4', distance: '#0098b8', avoid: '#b57a00' };
const DASHED = new Set(['orient', 'avoid']);          // relations that do not touch: a gaze, a gap kept
const PLAN_COLOR = '#8b919c';          // the path a root had in the plan, before distance / avoid moved it
// the backdrop of every stage, live or recorded; style.css names the same colour as --stage
export const STAGE_COLOR = '#e8eaef';
const ENTITY_COLORS = ['#2b6cdf', '#e2642a', '#2a9a60', '#8757c4', '#c9971c', '#259aa5'];
const UP = new THREE.Vector3(0, 1, 0);
const DASHES = 28;          // most dashes a gaze line is cut into

const loader = new GLTFLoader();

function originalName(object) {
  return object.userData && object.userData.name ? object.userData.name : object.name;
}

// weight of a relation at time t: 1 inside its window, ramps over its lead times
export function relationWeight(relation, t) {
  if (t < relation.start) {
    return relation.lead_in > 0 ? Math.max(0, 1 - (relation.start - t) / relation.lead_in) : 0;
  }
  if (t > relation.end) {
    return relation.lead_out > 0 ? Math.max(0, 1 - (t - relation.end) / relation.lead_out) : 0;
  }
  return 1;
}

function sampleTrack(track, t, fps, out) {
  const x = Math.min(Math.max(t * fps, 0), track.length - 1);
  const i = Math.floor(x);
  const j = Math.min(i + 1, track.length - 1);
  const f = x - i;
  return out.set(
    track[i][0] + (track[j][0] - track[i][0]) * f,
    track[i][1] + (track[j][1] - track[i][1]) * f,
    track[i][2] + (track[j][2] - track[i][2]) * f);
}

function bytes(base64) {
  const text = atob(base64.trim());
  const out = new Uint8Array(text.length);
  for (let k = 0; k < text.length; k++) out[k] = text.charCodeAt(k);
  return out;
}

// the bytes of a packed model: base64 text, of the gzipped GLB when its name ends in .gz.txt
async function unpack(name, text) {
  const data = bytes(text);
  if (!name.endsWith('.gz.txt')) return data.buffer;
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// a small photo studio to light the surfaces from: grey walls, a wide soft box overhead, a warm key and a cool fill
function studio() {
  const scene = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(12, 8, 12), new THREE.MeshBasicMaterial({ color: 0x8f939c, side: THREE.BackSide }));
  room.position.y = 3;
  scene.add(room);
  const panel = (color, strength, width, height, position) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
                                new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength), side: THREE.DoubleSide }));
    mesh.position.set(...position);
    mesh.lookAt(0, 1, 0);
    scene.add(mesh);
  };
  panel(0xffffff, 9, 7, 7, [0, 6.9, 0]);
  panel(0xfff1dd, 14, 4, 4, [-5.5, 4, 3.5]);
  panel(0xdde8ff, 6, 4, 5, [5.5, 3, -2]);
  panel(0xffffff, 3, 5, 3, [0, 2, 5.9]);
  return scene;
}

// the floor: a pool of light under the cast and a faint grid, both fading into the backdrop
function ground() {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { centre: { value: new THREE.Vector3() }, radius: { value: 4 }, cell: { value: 0.5 },
                glow: { value: new THREE.Color(0xffffff) }, line: { value: new THREE.Color(0x9aa0ad) } },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: `
      uniform vec3 centre; uniform float radius; uniform float cell; uniform vec3 glow; uniform vec3 line;
      varying vec3 vWorld;
      void main() {
        float d = distance(vWorld.xz, centre.xz) / radius;
        vec2 c = vWorld.xz / cell;
        vec2 w = fwidth(c);
        vec2 g = abs(fract(c - 0.5) - 0.5) / max(w, vec2(1e-5));
        float lines = (1.0 - min(min(g.x, g.y), 1.0)) * (1.0 - smoothstep(0.15, 0.5, max(w.x, w.y)));
        float mark = lines * 0.3 * (1.0 - smoothstep(0.25, 0.95, d));
        float pool = 0.5 * (1.0 - smoothstep(0.0, 1.0, d));
        float alpha = pool + mark * (1.0 - pool);
        gl_FragColor = vec4(mix(glow, line, mark / max(alpha, 1e-4)), alpha);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = -2;
  mesh.frustumCulled = false;
  return mesh;
}

// drawn over the surfaces, in the colours of the legend whatever the tone mapping does
const flat = (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, toneMapped: false });

export class SceneViewer extends EventTarget {
  constructor(host, options = {}) {
    super();
    this.host = host;
    this.options = { controls: true, autoplay: true, ...options };
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance',
                                              preserveDrawingBuffer: !!options.capture });
    this.renderer.setPixelRatio(options.pixelRatio || Math.min(window.devicePixelRatio || 1, 2));
    // sRGB out and a linear tone map at exposure 1: no curve that bends hues or washes out a saturated texture. The
    // lights below add up to about 1 on a surface that faces the key light, so a model shows the colours it was
    // painted in. Nothing here tints a material: only the side that is drawn and the share of the studio it mirrors
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.LinearToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setClearColor(STAGE_COLOR);
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this._environment = pmrem.fromScene(studio(), 0.03);
    this.scene.environment = this._environment.texture;
    pmrem.dispose();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 200);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xd4d7de, 0.75));
    this.sun = new THREE.DirectionalLight(0xfffaf2, 1.75);          // the key light, and the only one that casts a shadow
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 3.5;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.fill = new THREE.DirectionalLight(0xeef2ff, 0.35);
    this.scene.add(this.sun, this.sun.target, this.fill, this.fill.target);

    this.ground = ground();
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.26, color: 0x232a3a, depthWrite: false }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.floor.renderOrder = -1;
    this.floor.frustumCulled = false;
    this.scene.add(this.ground, this.floor);

    this.controls = null;
    if (this.options.controls) {
      this.controls = new OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.maxPolarAngle = Math.PI * 0.495;
      this.controls.enableZoom = false;                       // the wheel is ours: see _wheel
      this._wheel = this._wheel.bind(this);
      this.renderer.domElement.addEventListener('wheel', this._wheel, { passive: false });
    }

    this.content = null;          // what the current scene added
    this.meta = null;
    this.mixer = null;
    this.time = 0;
    this.speed = 1;
    this.playing = false;
    this.visible = true;
    this.shown = { mesh: true, skeleton: false, relations: true };
    this._last = performance.now();
    this._tick = this._tick.bind(this);
    this._observer = new ResizeObserver(() => this.resize());
    this._observer.observe(host);
    this._watch = new IntersectionObserver((entries) => { this.visible = entries.at(-1).isIntersecting; });          // the latest of several
    this._watch.observe(host);
    this.resize();
    this._frame = requestAnimationFrame(this._tick);
  }

  resize() {
    const width = Math.max(this.host.clientWidth, 2);
    const height = Math.max(this.host.clientHeight, 2);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  async load(base, name) {
    const token = (this._token = (this._token || 0) + 1);
    const read = async (file) => {
      // a request that the network drops is asked once more; an answer that is not the file is final
      const response = await fetch(`${base}/${file}`).catch(() => fetch(`${base}/${file}`));
      if (!response.ok) throw new Error(`scene ${name}: ${file} ${response.status}`);
      return response;
    };
    const meta = await (await read(`${name}.json`)).json();
    // a host that serves no model files gets the same GLB as base64 text, gzipped (scripts/pack_site.py); meta.packed
    // names it
    const model = meta.packed
      ? await unpack(meta.packed, await (await read(meta.packed)).text())
      : await (await read(`${name}.glb`)).arrayBuffer();
    if (token !== this._token) return null;
    const gltf = await loader.parseAsync(model, `${base}/`);
    if (token !== this._token) return null;          // a newer load, or clear(), replaced this one
    this._install(meta, gltf);
    return meta;
  }

  // empty the stage (and drop a load that is still on its way)
  clear() {
    this._token = (this._token || 0) + 1;
    this._clear();
    this.meta = null;
    this.playing = false;
    this.render();
  }

  _clear() {
    if (!this.content) return;
    this.scene.remove(this.content.root, this.content.overlay);
    this.content.root.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
      for (const material of materials) {
        for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
          if (material[key]) material[key].dispose();
        }
        material.dispose();
      }
    });
    this.content.overlay.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) object.material.dispose();
      if (object.isInstancedMesh) object.dispose();
    });
    if (this.mixer) this.mixer.stopAllAction();
    this.content = null;
    this.mixer = null;
  }

  _install(meta, gltf) {
    this._clear();
    const root = gltf.scene;
    const overlay = new THREE.Group();
    const entities = new Map();          // entity id -> { bones, meshes }
    const anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    for (const child of root.children) {
      const id = originalName(child).split('/')[0];
      if (!entities.has(id)) entities.set(id, { bones: [], meshes: [] });
      const entry = entities.get(id);
      child.traverse((object) => {
        if (object.isBone) entry.bones.push(object);
        if (object.isMesh) {
          entry.meshes.push(object);
          object.castShadow = true;
          object.receiveShadow = !object.isSkinnedMesh;
          object.frustumCulled = false;          // the bind bounds do not follow the root motion
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) {
            if (material.map) material.map.anisotropy = anisotropy;
            material.side = THREE.DoubleSide;
            material.shadowSide = THREE.DoubleSide;
            if ('envMapIntensity' in material) material.envMapIntensity = 0.45;
          }
        }
      });
    }
    this.mixer = new THREE.AnimationMixer(root);
    if (gltf.animations.length) this.mixer.clipAction(gltf.animations[0]).play();

    // skeleton overlay: a stick for every bone and a ball for every joint, drawn over the surfaces
    const skeletons = [];
    let color = 0;
    for (const [id, entry] of entities) {
      if (!entry.bones.length) continue;
      const pairs = entry.bones.filter((bone) => bone.parent && bone.parent.isBone);
      const tint = new THREE.Color(ENTITY_COLORS[color++ % ENTITY_COLORS.length]);
      const sticks = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0), flat(tint), Math.max(pairs.length, 1));
      const balls = new THREE.InstancedMesh(
        new THREE.SphereGeometry(1, 12, 8), flat(tint.clone().lerp(new THREE.Color(0xffffff), 0.82)), entry.bones.length);
      const rims = new THREE.InstancedMesh(balls.geometry, flat(tint.clone().multiplyScalar(0.55)), entry.bones.length);
      sticks.count = pairs.length;
      sticks.renderOrder = 10;
      rims.renderOrder = 11;
      balls.renderOrder = 12;
      sticks.frustumCulled = rims.frustumCulled = balls.frustumCulled = false;
      overlay.add(sticks, rims, balls);
      skeletons.push({ id, bones: entry.bones, pairs, sticks, rims, balls });
    }

    // relation overlay: a line from every coupled point to its target (dashed for a gaze and a kept gap), and a
    // marker where they touch. The lines are thin rods, so that they keep their width in a recording
    const relations = [];
    const paths = [];
    for (const relation of meta.relations) {
      const tint = new THREE.Color(RELATION_COLORS[relation.type]);
      const dashed = DASHED.has(relation.type);
      // distance and avoid move roots: the path each moved root had in the plan (dashed) and the one it took, on the floor
      for (const plan of relation.plans || []) {
        const taken = relation.ends[0].entity === plan.entity ? relation.ends[0].track : relation.target.track;
        for (const [track, colour, gaps] of [[plan.track, PLAN_COLOR, true], [taken, RELATION_COLORS[relation.type], false]]) {
          const rods = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0),
                                               flat(new THREE.Color(colour)), track.length);
          rods.renderOrder = 9;
          rods.frustumCulled = false;
          overlay.add(rods);
          paths.push({ rods, track, gaps, size: 0 });
        }
      }
      const lines = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0), flat(tint), relation.ends.length * (dashed ? DASHES : 1));
      lines.renderOrder = 13;
      lines.frustumCulled = false;
      const markers = relation.ends.map(() => {
        const marker = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), flat(tint));
        const core = new THREE.Mesh(marker.geometry, flat(0xffffff));
        core.scale.setScalar(0.5);
        marker.renderOrder = 14;
        core.renderOrder = 15;
        marker.add(core);
        return marker;
      });
      overlay.add(lines, ...markers);
      relations.push({ relation, lines, markers, dashed });
    }

    this.scene.add(root, overlay);
    this.content = { root, overlay, entities, skeletons, relations, paths };
    this.meta = meta;
    this._frameScene();
    this._applyShown();
    this.setTime(0);
    this.playing = this.options.autoplay;
    this.dispatchEvent(new CustomEvent('load', { detail: meta }));
  }

  // bounds of everything over the whole clip, then camera, lights and floor to match
  _frameScene() {
    const { root } = this.content;
    const box = new THREE.Box3();
    const part = new THREE.Box3();
    const extent = [];          // corners of the box of every surface at every sample: what the camera has to hold
    const surfaces = [];
    const scenery = (object) => {               // decor around the action: it must not push the camera back
      for (let node = object; node && node !== root; node = node.parent) {
        if (String((node.userData && node.userData.name) || node.name).startsWith('scenery')) return true;
      }
      return false;
    };
    root.traverse((object) => { if (object.isMesh && !scenery(object)) surfaces.push(object); });
    const samples = 16;
    for (let k = 0; k <= samples; k++) {
      this.mixer.setTime(this.meta.duration * k / samples);
      root.updateMatrixWorld(true);
      for (const surface of surfaces) {
        if (surface.isSkinnedMesh) {
          surface.computeBoundingBox();          // of the posed vertices
          part.copy(surface.boundingBox).applyMatrix4(surface.matrixWorld);
        } else {
          part.setFromObject(surface);
        }
        if (part.isEmpty()) continue;
        for (let c = 0; c < 8; c++) {
          extent.push(new THREE.Vector3(c & 1 ? part.max.x : part.min.x, c & 2 ? part.max.y : part.min.y, c & 4 ? part.max.z : part.min.z));
        }
        box.union(part);
      }
    }
    const level = this.meta.ground || 0;
    box.min.y = Math.min(box.min.y, level);
    const centre = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2;
    this.bounds = { box, centre, radius, extent };
    this.resetCamera();
    this.sun.target.position.copy(centre);
    this.sun.position.copy(centre).add(new THREE.Vector3(-0.55, 1.25, 0.75).multiplyScalar(radius * 2.2));
    this.fill.target.position.copy(centre);
    this.fill.position.copy(centre).add(new THREE.Vector3(0.9, 0.5, -0.6).multiplyScalar(radius * 2));
    const shadow = this.sun.shadow.camera;
    shadow.left = shadow.bottom = -radius * 1.35;
    shadow.right = shadow.top = radius * 1.35;
    shadow.near = 0.1;
    shadow.far = radius * 8;
    shadow.updateProjectionMatrix();
    // the floor reaches as far as the pool of light does, around the middle of the cast
    const reach = Math.max(radius * 2.6, 3);
    for (const plane of [this.ground, this.floor]) {
      plane.position.set(centre.x, level, centre.z);
      plane.scale.setScalar(reach * 2);
    }
    this.floor.position.y += 0.001;
    const uniforms = this.ground.material.uniforms;
    uniforms.centre.value.set(centre.x, level, centre.z);
    uniforms.radius.value = reach;
    uniforms.cell.value = radius > 7 ? 1 : 0.5;
  }

  resetCamera(view = {}) {
    if (!this.bounds) return;
    const { centre, radius } = this.bounds;
    const camera = this.meta.camera || {};
    const azim = THREE.MathUtils.degToRad(view.azim ?? camera.azim ?? 30);
    const elev = THREE.MathUtils.degToRad(view.elev ?? camera.elev ?? 14);
    const direction = new THREE.Vector3(Math.cos(elev) * Math.cos(azim), Math.sin(elev), -Math.cos(elev) * Math.sin(azim));
    // the closest distance from which everything the clip shows is inside the view
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction, right);
    const tanY = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const tanX = tanY * this.camera.aspect;
    const offset = new THREE.Vector3();
    let fit = 0;
    for (const point of this.bounds.extent) {
      offset.subVectors(point, centre);
      fit = Math.max(fit, offset.dot(direction) + Math.max(Math.abs(offset.dot(right)) / tanX, Math.abs(offset.dot(up)) / tanY));
    }
    const distance = (view.zoom || 1) * fit * 1.12;
    this.camera.position.copy(centre).addScaledVector(direction, distance);
    this.camera.near = Math.max(distance / 100, 0.02);
    this.camera.far = distance * 20;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(centre);
    if (this.controls) {
      this.controls.target.copy(centre);
      this.controls.minDistance = radius * 0.3;
      this.controls.maxDistance = distance * 3.5;
      this.controls.update();
    }
    this.render();
  }

  show(changes) {
    Object.assign(this.shown, changes);
    this._applyShown();
    if (this.content) this._updateOverlay();
    this.render();
  }

  _applyShown() {
    if (!this.content) return;
    const { entities, skeletons, relations, paths } = this.content;
    for (const path of paths) path.rods.visible = this.shown.relations;
    for (const entry of entities.values()) {
      if (!entry.bones.length) continue;
      for (const mesh of entry.meshes) mesh.visible = this.shown.mesh;
    }
    for (const skeleton of skeletons) {
      skeleton.sticks.visible = skeleton.rims.visible = skeleton.balls.visible = this.shown.skeleton || !this.shown.mesh;
    }
    for (const item of relations) {
      item.lines.visible = this.shown.relations;
      for (const marker of item.markers) marker.visible = this.shown.relations;
    }
  }

  setTime(t) {
    if (!this.content) return;
    const duration = this.meta.duration;
    this.time = Math.min(Math.max(t, 0), duration);
    this.mixer.setTime(Math.min(this.time, duration - 1e-4));
    this._updateOverlay();
    this.render();
    this.dispatchEvent(new CustomEvent('time', { detail: this.time }));
  }

  play() { this.playing = true; this._last = performance.now(); this.dispatchEvent(new Event('state')); }

  pause() { this.playing = false; this.dispatchEvent(new Event('state')); }

  _updateOverlay() {
    const { root, skeletons, relations, paths } = this.content;
    root.updateMatrixWorld(true);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const along = new THREE.Vector3();
    const from = new THREE.Vector3();
    // as thick as the scene is wide, within what still reads on a small character and on a large cast
    const span = this.bounds ? this.bounds.radius : 1;
    const thick = Math.min(Math.max(span * 0.006, 0.007), 0.016);
    const matrix = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (const skeleton of skeletons) {
      if (!skeleton.sticks.visible) continue;
      skeleton.pairs.forEach((bone, i) => {
        a.setFromMatrixPosition(bone.parent.matrixWorld);
        b.setFromMatrixPosition(bone.matrixWorld).sub(a);
        const length = b.length();
        turn.setFromUnitVectors(UP, length > 1e-9 ? b.divideScalar(length) : UP);
        skeleton.sticks.setMatrixAt(i, matrix.compose(a, turn, scale.set(thick, length, thick)));
      });
      skeleton.sticks.instanceMatrix.needsUpdate = true;
      turn.identity();
      skeleton.bones.forEach((bone, i) => {
        a.setFromMatrixPosition(bone.matrixWorld);
        skeleton.rims.setMatrixAt(i, matrix.compose(a, turn, scale.setScalar(thick * 2.3)));
        skeleton.balls.setMatrixAt(i, matrix.compose(a, turn, scale.setScalar(thick * 1.5)));
      });
      skeleton.rims.instanceMatrix.needsUpdate = skeleton.balls.instanceMatrix.needsUpdate = true;
    }
    if (!this.shown.relations) return;
    const size = span * 0.017;
    const rod = thick * 0.62;
    const floor = (this.meta.ground || 0) + 0.004;
    for (const path of paths) {          // still lines, laid once for the width the scene asks: a flyer's in the air, the others' on the floor
      if (path.size === rod) continue;
      path.size = rod;
      const aloft = Math.min(...path.track.map((point) => point[1])) - floor > 0.9;
      let used = 0;
      const step = 2;          // frames per piece; a plan is cut into dashes, every other piece left out
      for (let k = 0, n = 0; k + step < path.track.length; k += step, n++) {
        if (path.gaps && n % 2) continue;
        a.set(path.track[k][0], aloft ? path.track[k][1] : floor, path.track[k][2]);
        b.set(path.track[k + step][0], aloft ? path.track[k + step][1] : floor, path.track[k + step][2]);
        along.subVectors(b, a);
        const length = along.length();
        if (length < 1e-5) continue;
        turn.setFromUnitVectors(UP, along.divideScalar(length));
        path.rods.setMatrixAt(used++, matrix.compose(a, turn, scale.set(rod * 1.2, length, rod * 1.2)));
      }
      path.rods.count = used;
      path.rods.instanceMatrix.needsUpdate = true;
    }
    const dash = Math.min(Math.max(span * 0.022, 0.03), 0.09);
    for (const item of relations) {
      const { relation, lines, markers, dashed } = item;
      const weight = relationWeight(relation, this.time);
      const on = weight > 0.01;
      lines.visible = on;
      lines.material.opacity = weight * 0.95;
      let used = 0;
      sampleTrack(relation.target.track, this.time, this.meta.fps, b);
      relation.ends.forEach((end, i) => {
        sampleTrack(end.track, this.time, this.meta.fps, a);
        const marker = markers[i];
        marker.visible = on;
        marker.material.opacity = marker.children[0].material.opacity = weight;
        // a gaze is marked where it lands, a contact where the limb is
        marker.position.copy(relation.type === 'orient' ? b : a);
        marker.scale.setScalar(size * (0.6 + 0.4 * weight));
        if (!on) return;
        along.subVectors(b, a);
        const length = along.length();
        if (length < 1e-6) return;
        turn.setFromUnitVectors(UP, along.divideScalar(length));
        if (!dashed) {
          lines.setMatrixAt(used++, matrix.compose(a, turn, scale.set(rod, length, rod)));
          return;
        }
        const period = Math.max(dash * 1.9, length / DASHES);
        for (let k = 0; k < DASHES && k * period < length; k++) {
          from.copy(a).addScaledVector(along, k * period);
          lines.setMatrixAt(used++, matrix.compose(from, turn, scale.set(rod, Math.min(period * 0.55, length - k * period), rod)));
        }
      });
      lines.count = used;
      lines.instanceMatrix.needsUpdate = true;
    }
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }


  // Zoom by the wheel, toward what is under the cursor. One notch of a mouse wheel changes the distance by 3.5 %,
  // whatever the device reports for it and however the display is scaled; a touchpad zooms as smoothly as it scrolls.
  _wheel(event) {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 100 : 1;        // lines, pages or pixels
    const notches = Math.max(-1, Math.min(1, event.deltaY * unit / 100));
    if (!notches) return;
    const camera = this.camera, target = this.controls.target;
    const reach = camera.position.distanceTo(target);
    const wanted = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, reach * Math.pow(1.035, notches)));
    const scale = wanted / reach;
    if (Math.abs(scale - 1) < 1e-6) return;
    const box = this.renderer.domElement.getBoundingClientRect();
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const ray = new THREE.Vector3((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2, 0.5)
      .unproject(camera).sub(camera.position).normalize();
    const point = ray.multiplyScalar(reach / Math.max(ray.dot(forward), 0.2)).add(camera.position);
    camera.position.sub(point).multiplyScalar(scale).add(point);        // the point under the cursor stays where it is
    target.sub(point).multiplyScalar(scale).add(point);
    this.controls.update();
  }

  _tick(now) {
    this._frame = requestAnimationFrame(this._tick);
    const dt = Math.min((now - this._last) / 1000, 0.1);
    this._last = now;
    if (!this.content || !this.visible) return;
    if (this.controls) this.controls.update();
    if (this.playing) {
      let t = this.time + dt * this.speed;
      if (t >= this.meta.duration) t -= this.meta.duration;
      this.setTime(t);
    } else {
      this.render();
    }
  }

  // free everything, the WebGL context included: a page may hold only a few of those
  dispose() {
    cancelAnimationFrame(this._frame);
    this._token = (this._token || 0) + 1;
    this._observer.disconnect();
    this._watch.disconnect();
    this._clear();
    if (this.controls) {
      this.renderer.domElement.removeEventListener('wheel', this._wheel);
      this.controls.dispose();
    }
    for (const plane of [this.ground, this.floor]) {
      plane.geometry.dispose();
      plane.material.dispose();
    }
    this._environment.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
