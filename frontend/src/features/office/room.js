// @ts-check

/** The still part of an office: floor, walls, furniture, the name sign and the lights. Few draw calls, so it stays light on a laptop. */

import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DirectionalLight, DoubleSide, DynamicDrawUsage, ExtrudeGeometry, Group, HemisphereLight, InstancedBufferAttribute, InstancedMesh,
  Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NormalBlending, Object3D, Path, PlaneGeometry, PointLight, Quaternion, Scene, ShaderMaterial, Shape, ShapeGeometry, Vector3,
} from '../../../vendor/three/three.module.js';
import { createBaker } from './bake.js';
import { SLAT, WINDOW } from './layout.js';
import { nameSign, planks, SCREEN_GRID, SCREENS, screens, sheet, sky, taskWall, texture, tint } from './paint.js';

const UP = new Vector3(0, 1, 0), ONE = new Vector3(1, 1, 1), THICK = 0.14;

/** What stands on a desk besides the screen, by the kind of work done there. */
const DESK_THINGS = Object.freeze({
  lead: ['desk_lamp', 'desk_books', 'desk_mug'],
  design: ['desk_tablet', 'desk_plant'],
  frontend: ['desk_mug', 'desk_plant', 'desk_lamp'],
  backend: ['desk_duck', 'desk_books', 'desk_lamp'],
  mobile: ['desk_phones', 'desk_plant'],
  testing: ['desk_checklist', 'desk_lamp', 'desk_plant'],
  writing: ['desk_books', 'desk_mug', 'desk_lamp'],
  other: ['desk_mug', 'desk_lamp'],
});

/**
 * @typedef {{name:string,at:Matrix4,own?:string}} Piece
 * @typedef {{name:string,logo:CanvasImageSource|null,accent:string}} Brand
 * @typedef {{kind:keyof typeof DESK_THINGS,color:string}|null} Owner
 */

const place = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z, turn = 0) => new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, turn), ONE);

/**
 * Joins pieces of the kit into one geometry and paints the parts that take a colour.
 * @param {import('./glb.js').Model} kit
 * @param {Piece[]} pieces
 * @param {string} office
 */
export function gather(kit, pieces, office) {
  const found = pieces.map(piece => ({ piece, mesh: kit.meshes.get(piece.name) })).filter(item => item.mesh !== undefined);
  let vertices = 0, indices = 0;
  for (const { mesh } of found) { const g = /** @type {any} */ (mesh).geometry; vertices += g.attributes.position.count; indices += g.index.count; }
  const position = new Float32Array(vertices * 3), normal = new Int8Array(vertices * 4), color = new Uint8Array(vertices * 4), index = new Uint32Array(indices);
  const p = new Vector3(), n = new Vector3(), matrix = new Matrix4(), paint = { own: new Color(), office: new Color(office) };
  let v = 0, i = 0;
  for (const { piece, mesh } of found) {
    const { geometry, matrix: rest } = /** @type {import('./glb.js').ModelMesh} */ (mesh), a = geometry.attributes, count = a.position.count;
    matrix.multiplyMatrices(piece.at, rest); paint.own.set(piece.own ?? '#8d97a6');
    for (let k = 0; k < count; k++) {
      p.fromBufferAttribute(/** @type {any} */ (a.position), k).applyMatrix4(matrix); n.fromBufferAttribute(/** @type {any} */ (a.normal), k).transformDirection(matrix);
      position.set([p.x, p.y, p.z], (v + k) * 3); normal.set([n.x * 127, n.y * 127, n.z * 127, 0], (v + k) * 4);
      const mark = a.color.getW(k), tone = mark > 0.9 ? null : mark > 0.4 ? paint.own : paint.office;
      const r = a.color.getX(k), g = a.color.getY(k), b = a.color.getZ(k);
      color.set([(tone ? r * tone.r : r) * 255 + 0.5, (tone ? g * tone.g : g) * 255 + 0.5, (tone ? b * tone.b : b) * 255 + 0.5, 255], (v + k) * 4);
    }
    const source = /** @type {BufferAttribute} */ (geometry.index).array;
    for (let k = 0; k < source.length; k++) index[i + k] = source[k] + v;
    v += count; i += source.length;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 4, true));
  geometry.setAttribute('color', new BufferAttribute(color, 4, true));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

/** The light of a theme. */
const LIGHT = Object.freeze({
  day: { sky: '#f3f7ff', ground: '#e6d6bf', ambient: 2.55, sun: '#ffe9c8', power: 2.35, from: [-0.66, 0.66, 0.46], lamps: 0, glow: 0.42, screens: 0.92, board: 0.10, window: 1.0, exposure: 1.0 },
  night: { sky: '#8494cf', ground: '#5a4a4c', ambient: 0.95, sun: '#a9bfff', power: 0.60, from: [-0.60, 0.72, 0.30], lamps: 1, glow: 1.0, screens: 1.15, board: 0.14, window: 0.95, exposure: 1.05 },
});

/**
 * @param {{renderer:import('../../../vendor/three/three.module.js').WebGLRenderer,kit:import('./glb.js').Model,plan:import('./layout.js').Plan,owners:Owner[],brand:Brand}} options
 */
export function createRoom({ renderer, kit, plan, owners, brand }) {
  const group = new Group(), { width, depth, height } = plan, left = -width / 2, back = -depth / 2;
  /** @type {{dispose:() => void}[]} */
  const owned = [];
  const keep = (/** @type {any} */ thing) => { owned.push(thing); return thing; };

  // furniture
  /** @type {Piece[]} */
  const still = plan.pieces.filter(piece => !['rug', 'pad'].includes(piece.name)).map(piece => ({ name: piece.name, at: place(piece.x, piece.y ?? 0, piece.z, piece.turn) }));
  for (let k = 0; k < 6; k++) still.push({ name: 'sign_wall', at: place(plan.sign.x + (k - 2.5) * SLAT, 0, plan.sign.z + 0.04) });
  for (const z of plan.windows) still.push({ name: 'window', at: place(left - 0.02, 0, z, Math.PI / 2) });
  still.push({ name: 'clock', at: place(left + 0.005, 2.06, back + 2.62, Math.PI / 2) });
  plan.seats.forEach((seat, k) => {
    const owner = owners[k] ?? null, at = place(seat.x, 0, seat.z, seat.turn), own = owner?.color ?? '#8d97a6';
    for (const name of [seat.lead ? 'pm_desk' : 'desk', 'monitor', 'keyboard', 'mouse', ...(owner ? DESK_THINGS[seat.lead ? 'lead' : owner.kind] ?? DESK_THINGS.other : [])]) still.push({ name, at, own });
    if (!seat.lead && seat.turn === 0) still.push({ name: 'divider', at, own: '#a9b1bb' });
  });
  const solid = keep(new MeshLambertMaterial({ vertexColors: true }));
  const furniture = new Mesh(keep(gather(kit, still, brand.accent)), solid);
  furniture.castShadow = furniture.receiveShadow = true;
  group.add(furniture);

  const chairs = new InstancedMesh(keep(gather(kit, [{ name: 'chair', at: new Matrix4(), own: '#7d8796' }], brand.accent)), solid, plan.seats.length);
  chairs.castShadow = chairs.receiveShadow = true; chairs.instanceMatrix.setUsage(DynamicDrawUsage); chairs.frustumCulled = false;
  const turnChair = (/** @type {number} */ k, /** @type {number} */ turn) => { chairs.setMatrixAt(k, place(plan.seats[k].x, 0, plan.seats[k].z, turn)); chairs.instanceMatrix.needsUpdate = true; };
  plan.seats.forEach((seat, k) => turnChair(k, seat.turn));
  group.add(chairs);

  // walls: the inner faces take the soft shadows, the shell behind them gives the thickness
  const shell = keep(new MeshLambertMaterial({ color: '#e9e4da' }));
  const cut = new Shape([[0, 0], [depth, 0], [depth, height], [0, height]].map(([x, y]) => /** @type {any} */ ({ x, y })));
  for (const z of plan.windows) {
    const a = z - back - WINDOW.width / 2 + 0.012, b = a + WINDOW.width - 0.024, c = WINDOW.middle - WINDOW.height / 2 + 0.012, d = c + WINDOW.height - 0.024;
    const hole = new Path(); hole.moveTo(a, c); hole.lineTo(a, d); hole.lineTo(b, d); hole.lineTo(b, c); hole.lineTo(a, c); cut.holes.push(hole);
  }
  const side = new Mesh(keep(new ExtrudeGeometry(cut, { depth: THICK - 0.002, bevelEnabled: false })), shell);
  side.rotation.y = -Math.PI / 2; side.position.set(left - 0.002, 0, back);
  const end = new Mesh(keep(new BoxGeometry(width + THICK, height, THICK)), shell); end.position.set(-THICK / 2, height / 2, back - THICK / 2 - 0.002);
  const slab = new Mesh(keep(new BoxGeometry(width + THICK, 0.16, depth + THICK)), keep(new MeshLambertMaterial({ color: '#b79f7d' }))); slab.position.set(-THICK / 2, -0.0825, -THICK / 2);
  const trim = keep(new MeshLambertMaterial({ color: '#fbf8f2' }));
  const skirtBack = new Mesh(keep(new BoxGeometry(width, 0.075, 0.016)), trim); skirtBack.position.set(0, 0.0375, back + 0.008);
  const skirtSide = new Mesh(keep(new BoxGeometry(0.016, 0.075, depth)), trim); skirtSide.position.set(left + 0.008, 0.0375, 0);
  for (const mesh of [side, end]) mesh.castShadow = true;
  for (const mesh of [slab, skirtBack, skirtSide]) mesh.receiveShadow = true;
  group.add(side, end, slab, skirtBack, skirtSide);

  // soft shadows
  const baker = createBaker(renderer), M = 0.15;
  const scene = (/** @type {Object3D[]} */ ...things) => { const s = new Scene(); s.add(...things.map(thing => { const copy = thing.clone(); if (copy instanceof InstancedMesh) copy.instanceMatrix = chairs.instanceMatrix; return copy; })); s.updateMatrixWorld(true); return s; };
  const block = (/** @type {number[]} */ size, /** @type {number[]} */ at) => { const mesh = new Mesh(keep(new BoxGeometry(size[0], size[1], size[2])), solid); mesh.position.set(at[0], at[1], at[2]); return mesh; };
  const near = 2.4;
  const floorShade = keep(baker.bake(scene(furniture, chairs, side, end), { corner: new Vector3(left - M, 0, depth / 2 + M), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1), width: width + 2 * M, height: depth + 2 * M }));
  const backShade = keep(baker.bake(scene(furniture, chairs, block([width + 1, 0.1, near], [0, -0.05, back + near / 2]), block([THICK, height, near], [left - THICK / 2, height / 2, back + near / 2])), { corner: new Vector3(left - M, -M, back), right: new Vector3(1, 0, 0), up: UP, width: width + 2 * M, height: height + 2 * M }));
  const sideShade = keep(baker.bake(scene(furniture, chairs, block([near, 0.1, depth + 1], [left + near / 2, -0.05, 0]), block([near, height, THICK], [left + near / 2, height / 2, back - THICK / 2])), { corner: new Vector3(left, -M, depth / 2 + M), right: new Vector3(0, 0, -1), up: UP, width: depth + 2 * M, height: height + 2 * M }));
  baker.dispose();
  /** Puts a flat piece's points into the shadow picture of the floor. */
  const onFloor = (/** @type {BufferGeometry} */ geometry, /** @type {Matrix4} */ at) => {
    const p = new Vector3(), a = geometry.attributes.position, uv = new Float32Array(a.count * 2);
    for (let k = 0; k < a.count; k++) { p.fromBufferAttribute(/** @type {any} */ (a), k).applyMatrix4(at); uv[k * 2] = (p.x - left + M) / (width + 2 * M); uv[k * 2 + 1] = (depth / 2 + M - p.z) / (depth + 2 * M); }
    geometry.setAttribute('uv', new BufferAttribute(uv, 2)); return geometry;
  };

  const boards = keep(planks()); boards.repeat.set((width + 2 * M) / 2.4, (depth + 2 * M) / 2.4);
  const flat = new Matrix4().makeRotationX(-Math.PI / 2);
  const ground = new Mesh(keep(onFloor(new PlaneGeometry(width, depth), flat)), keep(new MeshLambertMaterial({ map: boards, aoMap: floorShade.texture, aoMapIntensity: 1 })));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
  const pods = plan.seats.filter(seat => !seat.lead), xs = pods.map(seat => seat.x), zs = pods.map(seat => seat.z);
  const carpetSize = [Math.max(...xs) - Math.min(...xs) + 1.92, Math.max(...zs) - Math.min(...zs) + 1.30];
  const carpet = new Mesh(keep(onFloor(rounded(carpetSize[0], carpetSize[1], 0.22), new Matrix4().makeTranslation((Math.max(...xs) + Math.min(...xs)) / 2, 0, (Math.max(...zs) + Math.min(...zs)) / 2).multiply(flat))), keep(new MeshLambertMaterial({ color: tint(brand.accent, 0.78, 0.26), aoMap: floorShade.texture })));
  carpet.rotation.x = -Math.PI / 2; carpet.position.set((Math.max(...xs) + Math.min(...xs)) / 2, 0.006, (Math.max(...zs) + Math.min(...zs)) / 2); carpet.receiveShadow = true;
  const covers = plan.pieces.filter(piece => ['rug', 'pad'].includes(piece.name)).map(piece => ({ name: piece.name, at: place(piece.x, 0, piece.z, piece.turn) }));
  const covering = new Mesh(keep(onFloor(gather(kit, covers, brand.accent), new Matrix4())), keep(new MeshLambertMaterial({ vertexColors: true, aoMap: floorShade.texture })));
  covering.receiveShadow = true;
  group.add(ground, carpet, covering);

  const paint = keep(new MeshLambertMaterial({ color: '#faf7f1', aoMap: backShade.texture }));
  const backFace = new Mesh(keep(wallUv(new PlaneGeometry(width, height), width, height, M, width / 2, height / 2)), paint);
  backFace.position.set(0, height / 2, back); backFace.receiveShadow = true;
  const wallPaint = keep(new MeshLambertMaterial({ color: tint(brand.accent, 0.86, 0.30), aoMap: sideShade.texture, side: DoubleSide }));
  const sideFace = new Mesh(keep(wallUv(new ShapeGeometry(cut), depth, height, M, 0, 0, true)), wallPaint);
  sideFace.rotation.y = -Math.PI / 2; sideFace.position.set(left, 0, back); sideFace.receiveShadow = true;
  sideFace.scale.z = -1; // its front looks into the room
  group.add(backFace, sideFace);

  // windows
  const skies = { day: keep(sky(false)), night: keep(sky(true)) };
  const view = keep(new MeshBasicMaterial({ map: skies.day, side: DoubleSide }));
  const pane = /** @type {import('./glb.js').ModelMesh} */ (kit.meshes.get('window_screen'));
  plan.windows.forEach((z, k) => {
    const geometry = keep(pane.geometry.clone().applyMatrix4(pane.matrix)), uv = geometry.attributes.uv, share = 1 / plan.windows.length;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (k + uv.getX(i) * 0.86) * share, 0.06 + uv.getY(i) * 0.90);
    const mesh = new Mesh(geometry, view); mesh.applyMatrix4(place(left - 0.02, 0, z, Math.PI / 2)); group.add(mesh);
  });

  // screens
  const glass = /** @type {import('./glb.js').ModelMesh} */ (kit.meshes.get('monitor_screen'));
  const atlas = { value: keep(screens(brand.accent, brand.logo, brand.name)) }, power = { value: 1 };
  const lit = keep(new ShaderMaterial({
    uniforms: { atlas, power }, toneMapped: false,
    vertexShader: `attribute vec3 show; varying vec2 at; varying vec3 what;
      void main() { at = uv; what = show; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D atlas; uniform float power; varying vec2 at; varying vec3 what;
      void main() {
        float tile = floor(what.x + 0.5), row = floor(tile / ${SCREEN_GRID}.0), column = tile - row * ${SCREEN_GRID}.0;
        vec2 inside = clamp(vec2(at.x, fract(at.y - what.y)), 0.004, 0.996);
        vec2 uv = vec2((column + inside.x) / ${SCREEN_GRID}.0, 1.0 - (row + 1.0 - inside.y) / ${SCREEN_GRID}.0);
        vec3 color = textureGrad(atlas, uv, dFdx(at) / ${SCREEN_GRID}.0, dFdy(at) / ${SCREEN_GRID}.0).rgb;
        gl_FragColor = vec4(mix(vec3(0.012, 0.015, 0.022), color * power, what.z), 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  const show = new InstancedBufferAttribute(new Float32Array(plan.seats.length * 3), 3); show.setUsage(DynamicDrawUsage);
  const monitors = new InstancedMesh(keep(glass.geometry.clone().applyMatrix4(glass.matrix)), lit, plan.seats.length);
  monitors.geometry.setAttribute('show', show); monitors.frustumCulled = false;
  plan.seats.forEach((seat, k) => { monitors.setMatrixAt(k, place(seat.x, 0, seat.z, seat.turn)); show.setXYZ(k, 0, 0, owners[k] ? 1 : 0); });
  group.add(monitors);

  // the task wall
  const wall = /** @type {import('./glb.js').ModelMesh} */ (kit.meshes.get('task_wall_screen'));
  const [canvas, ink] = sheet(2048, 920);
  const cards = keep(texture(canvas));
  const board = new Mesh(keep(wall.geometry.clone().applyMatrix4(wall.matrix)), keep(new MeshLambertMaterial({ map: cards, emissive: '#ffffff', emissiveMap: cards, emissiveIntensity: 0.1 })));
  board.position.set(plan.board.x, 0, plan.board.z + 0.03); board.receiveShadow = true;
  group.add(board);

  // the name
  const signHeight = 0.90, sign = new Group(); sign.position.set(plan.sign.x, 2.12, plan.sign.z + 0.066);
  const plate = keep(new PlaneGeometry(plan.sign.width, signHeight));
  const letters = keep(new MeshLambertMaterial({ alphaTest: 0.5, alphaToCoverage: true, emissive: '#ffffff', emissiveIntensity: 0.25 }));
  const layers = 9, raised = new InstancedMesh(plate, letters, layers), tone = new Color();
  for (let k = 0; k < layers; k++) { raised.setMatrixAt(k, new Matrix4().makeTranslation(0, 0, 0.012 + k * 0.0036)); raised.setColorAt(k, tone.setScalar(k === layers - 1 ? 1 : 0.42 + 0.022 * k)); }
  const haze = keep(new MeshBasicMaterial({ transparent: true, depthWrite: false, blending: NormalBlending, opacity: 0.5 }));
  const halo = new Mesh(plate, haze); halo.position.z = 0.004; halo.renderOrder = 1;
  sign.add(raised, halo); group.add(sign);
  /** @type {CanvasTexture[]} */
  let signMaps = [];
  function setBrand(/** @type {Brand} */ next) {
    for (const map of signMaps) map.dispose();
    const { face, glow } = nameSign({ ...next, width: plan.sign.width, height: signHeight });
    signMaps = [texture(face), texture(glow, 2)];
    letters.map = signMaps[0]; letters.emissiveMap = signMaps[0]; haze.map = signMaps[1]; letters.needsUpdate = haze.needsUpdate = true;
  }
  setBrand(brand);

  // the pad lights up while somebody appears on it
  const beam = keep(new MeshBasicMaterial({ color: '#8fdcff', transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
  const ring = new Mesh(keep(gather(kit, [{ name: 'pad_ring', at: place(plan.pad.x, 0.001, plan.pad.z) }], '#ffffff')), beam);
  group.add(ring);
  const rest = { day: 0.55, night: 0.75 };

  // the clock tells the real time
  const hands = ['clock_hour', 'clock_minute'].map(name => {
    const hand = new Mesh(keep(gather(kit, [{ name, at: new Matrix4() }], brand.accent)), solid), arm = new Group();
    arm.add(hand); arm.rotation.y = Math.PI / 2; arm.position.set(left + 0.005, 2.06, back + 2.62); group.add(arm); return hand;
  });

  // lights
  const air = new HemisphereLight(), sun = new DirectionalLight();
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 2.2; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.018;
  const reach = Math.hypot(width, depth) / 2 + 0.4;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 26 });
  group.add(air, sun, sun.target);
  const lamps = [
    { x: left + 0.36 + 0.20, y: 1.45, z: back + 3.78 + 0.12, power: 5.5, color: '#ffc27a' },
    { x: plan.sign.x, y: 2.45, z: back + 0.95, power: 5.0, color: '#ffd29a' },
    { x: plan.board.x, y: 2.45, z: back + 1.15, power: 3.6, color: '#ffe0b8' },
    { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: 2.5, z: (Math.max(...zs) + Math.min(...zs)) / 2, power: 9.0, color: '#ffdcae' },
  ].map(lamp => { const light = new PointLight(lamp.color, 0, 7, 1.7); light.position.set(lamp.x, lamp.y, lamp.z); light.userData.power = lamp.power; return light; });

  /** @type {'day'|'night'} */
  let time = 'day';
  function setTime(/** @type {'day'|'night'} */ next) {
    time = next;
    const light = LIGHT[time];
    air.color.set(light.sky); air.groundColor.set(light.ground); air.intensity = light.ambient;
    sun.color.set(light.sun); sun.intensity = light.power; sun.position.set(light.from[0], light.from[1], light.from[2]).multiplyScalar(13);
    for (const lamp of lamps) { lamp.intensity = lamp.userData.power * light.lamps; if (light.lamps) group.add(lamp); else group.remove(lamp); }
    view.map = skies[time]; view.color.setScalar(light.window); power.value = light.screens;
    haze.opacity = light.glow; letters.emissiveIntensity = 0.12 + light.glow * 0.5; board.material.emissiveIntensity = light.board;
    renderer.toneMappingExposure = light.exposure; renderer.shadowMap.needsUpdate = true;
  }
  setTime('day');

  return {
    group, chairs, turnChair, setBrand, setTime,
    get time() { return time; },
    /** @param {number} seat @param {string} kind @param {number} scroll */
    setScreen(seat, kind, scroll, on = 1) { show.setXYZ(seat, Math.max(0, SCREENS.indexOf(/** @type {any} */ (kind))), scroll % 1, on); show.needsUpdate = true; },
    /** @param {number} light 0 at rest, 1 while somebody appears */
    setPad(light) { beam.opacity = rest[time] * (0.45 + 0.55 * light) + 0.25 * light; },
    /** @param {import('./paint.js').WallColumn[]} columns */
    setBoard(columns) { taskWall(ink, columns); cards.needsUpdate = true; },
    setClock(/** @type {Date} */ now) { const minutes = now.getMinutes() + now.getSeconds() / 60; hands[1].rotation.z = -minutes / 60 * Math.PI * 2; hands[0].rotation.z = -((now.getHours() % 12) + minutes / 60) / 12 * Math.PI * 2; },
    dispose() { for (const map of signMaps) map.dispose(); for (const thing of owned) thing.dispose(); chairs.dispose(); monitors.dispose(); raised.dispose(); sun.dispose(); },
  };
}

/** @param {number} w @param {number} d @param {number} r */
function rounded(w, d, r) {
  const shape = new Shape(), x = w / 2, y = d / 2;
  shape.moveTo(-x + r, -y); shape.lineTo(x - r, -y); shape.quadraticCurveTo(x, -y, x, -y + r); shape.lineTo(x, y - r); shape.quadraticCurveTo(x, y, x - r, y);
  shape.lineTo(-x + r, y); shape.quadraticCurveTo(-x, y, -x, y - r); shape.lineTo(-x, -y + r); shape.quadraticCurveTo(-x, -y, -x + r, -y);
  return new ShapeGeometry(shape, 8);
}

/** Puts a wall's points into its shadow picture, which is a little larger than the wall. */
function wallUv(/** @type {BufferGeometry} */ geometry, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ margin, /** @type {number} */ dx, /** @type {number} */ dy, mirrored = false) {
  const a = geometry.attributes.position, uv = new Float32Array(a.count * 2);
  for (let k = 0; k < a.count; k++) {
    const x = a.getX(k) + dx;
    uv[k * 2] = ((mirrored ? w - x : x) + margin) / (w + 2 * margin); uv[k * 2 + 1] = (a.getY(k) + dy + margin) / (h + 2 * margin);
  }
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  return geometry;
}
