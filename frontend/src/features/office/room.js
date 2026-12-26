// @ts-check

/** The still part of an office: floors, furniture, name signs, task walls, screens and the lights. Few draw calls, so it stays light on a laptop. */

import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, DirectionalLight, DynamicDrawUsage, Group, HemisphereLight, InstancedBufferAttribute, InstancedMesh,
  Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NormalBlending, PointLight, Scene, ShaderMaterial, Shape, ShapeGeometry, PlaneGeometry, Vector3,
} from './three.js';
import { createBaker } from './bake.js';
import { nameSign, planks, SCREEN_GRID, SCREENS, screens, sheet, taskWall, texture, tiles, tint, weave } from './paint.js';
import { createWalls, giveWay, place, THICK, wallFrame, wallSurface } from './walls.js';

const M = 0.15;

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
 * @typedef {import('./three.js').Object3D} Object3D
 * @typedef {import('./three.js').CanvasTexture} CanvasTexture
 * @typedef {{name:string,at:Matrix4,own?:string}} Piece
 * @typedef {{name:string,logo:CanvasImageSource|null,accent:string}} Brand
 * @typedef {{name:string,accent?:string}} TeamName
 * @typedef {{kind:keyof typeof DESK_THINGS,color:string}|null} Owner
 */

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
  day: { sky: '#f3f7ff', ground: '#e6d6bf', ambient: 2.55, sun: '#ffe9c8', power: 2.35, from: [-0.66, 0.66, 0.46], lamps: 0, glow: 0.42, screens: 0.92, board: 0.10, exposure: 1.0 },
  night: { sky: '#8494cf', ground: '#5a4a4c', ambient: 0.95, sun: '#a9bfff', power: 0.60, from: [-0.60, 0.72, 0.30], lamps: 1, glow: 1.0, screens: 1.15, board: 0.14, exposure: 1.05 },
});

/** The bare cube that frames are made of. */
function cube() {
  const geometry = new BoxGeometry(1, 1, 1), count = geometry.attributes.position.count, color = new Float32Array(count * 4).fill(1);
  for (let k = 0; k < count; k++) color[k * 4 + 3] = 0.5;
  geometry.setAttribute('color', new BufferAttribute(color, 4));
  return { geometry, matrix: new Matrix4() };
}

/**
 * @param {{renderer:import('./three.js').WebGLRenderer,kit:import('./glb.js').Model,plan:import('./layout.js').Plan,
 *   owners:Owner[],brand:Brand,teams:TeamName[],labels:string[]}} options `owners` has one entry for each desk, `labels` one for each room of the plan
 */
export function createRoom({ renderer, kit, plan, owners, brand, teams, labels }) {
  const group = new Group(), { width, depth, height } = plan, left = -width / 2;
  /** @type {{dispose:() => void}[]} */
  const owned = [];
  const keep = (/** @type {any} */ thing) => { owned.push(thing); return thing; };
  if (!kit.meshes.has('bar')) kit.meshes.set('bar', /** @type {any} */ (cube()));

  // furniture
  /** @type {Piece[]} */
  const still = plan.pieces.filter(piece => !piece.wall && !['rug', 'pad'].includes(piece.name)).map(piece => ({ name: piece.name, at: place(piece.x, piece.y ?? 0, piece.z, piece.turn), own: piece.own }));
  plan.seats.forEach((seat, k) => {
    const owner = owners[k] ?? null, at = place(seat.x, 0, seat.z, seat.rest.turn), own = owner?.color ?? '#8d97a6';
    for (const name of [seat.lead ? 'pm_desk' : 'desk', 'monitor', 'keyboard', 'mouse', ...(owner ? DESK_THINGS[seat.lead ? 'lead' : owner.kind] ?? DESK_THINGS.other : [])]) still.push({ name, at, own });
    if (!seat.lead && Math.cos(seat.rest.turn) > 0) still.push({ name: 'divider', at, own: '#a9b1bb' });
  });
  const solid = giveWay(keep(new MeshLambertMaterial({ vertexColors: true })));
  const furniture = new Mesh(keep(gather(kit, still, brand.accent)), solid);
  furniture.castShadow = furniture.receiveShadow = true;
  group.add(furniture);

  const chairs = new InstancedMesh(keep(gather(kit, [{ name: 'chair', at: new Matrix4(), own: '#7d8796' }], brand.accent)), solid, plan.chairs.length);
  chairs.castShadow = chairs.receiveShadow = true; chairs.instanceMatrix.setUsage(DynamicDrawUsage); chairs.frustumCulled = false;
  const turnChair = (/** @type {number} */ k, /** @type {number} */ turn) => { chairs.setMatrixAt(k, place(plan.chairs[k].x, 0, plan.chairs[k].z, turn)); chairs.instanceMatrix.needsUpdate = true; };
  plan.chairs.forEach((chair, k) => turnChair(k, chair.turn));
  group.add(chairs);

  const walls = createWalls({ kit, plan, accent: brand.accent, gather, keep, labels });
  group.add(walls.group);

  // soft shadows
  group.updateMatrixWorld(true);
  const baker = createBaker(renderer), pixels = Math.min(56, Math.sqrt(720000 / (width * depth)));
  const scene = (/** @type {Object3D[]} */ ...things) => { const s = new Scene(); for (const thing of things) { const copy = thing.clone(); if (copy instanceof InstancedMesh) copy.instanceMatrix = chairs.instanceMatrix; thing.updateWorldMatrix(true, false); copy.matrixAutoUpdate = false; copy.matrix.copy(thing.matrixWorld); s.add(copy); } s.updateMatrixWorld(true); return s; };
  const block = (/** @type {number[]} */ size, /** @type {number[]} */ at) => { const mesh = new Mesh(keep(new BoxGeometry(size[0], size[1], size[2])), solid); mesh.position.set(at[0], at[1], at[2]); return mesh; };
  const shells = walls.outer.map(wall => { const across = wall.side === 'north' || wall.side === 'south', at = wall.origin.clone().addScaledVector(wall.normal, -THICK / 2); return block(across ? [width + 2, height, THICK] : [THICK, height, depth + 2], across ? [0, height / 2, at.z] : [at.x, height / 2, 0]); });
  const floorShade = keep(baker.bake(scene(furniture, chairs, ...shells), { corner: new Vector3(left - M, 0, depth / 2 + M), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1), width: width + 2 * M, height: depth + 2 * M }, pixels));
  const under = block([width + 1, 0.1, depth + 1], [0, -0.05, 0]);
  walls.outer.forEach((wall, k) => {
    const fixtures = /** @type {Mesh} */ (wall.group.children[2]);
    const shade = keep(baker.bake(scene(furniture, chairs, fixtures, under, ...shells.filter((_, i) => i !== k)), wallSurface(wall, height), Math.min(48, pixels)));
    /** @type {any} */ (wall.face.material).aoMap = shade.texture;
  });
  baker.dispose();

  // floors: every room has its own, and the carpets lie on top
  const flat = new Matrix4().makeRotationX(-Math.PI / 2), white = new Color();
  /** Points on the floor with their place in its shadow picture. @param {{rect:import('./layout.js').Rect,color?:string,round?:number,y?:number}[]} list */
  const floor = list => {
    const parts = list.map(({ rect, color = '#ffffff', round = 0, y = 0 }) => {
      const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0, shape = round ? rounded(w, d, round) : new PlaneGeometry(w, d);
      return { geometry: shape.applyMatrix4(new Matrix4().makeTranslation((rect.x0 + rect.x1) / 2, y, (rect.z0 + rect.z1) / 2).multiply(flat)), color: white.set(color).clone() };
    });
    let vertices = 0, indices = 0;
    for (const { geometry } of parts) { vertices += geometry.attributes.position.count; indices += /** @type {any} */ (geometry.index).count; }
    const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3), tone = new Float32Array(vertices * 3), index = new Uint32Array(indices);
    let v = 0, i = 0;
    for (const { geometry, color } of parts) {
      const a = geometry.attributes.position, own = /** @type {BufferAttribute} */ (geometry.index);
      for (let k = 0; k < a.count; k++) { position.set([a.getX(k), a.getY(k), a.getZ(k)], (v + k) * 3); normal.set([0, 1, 0], (v + k) * 3); tone.set([color.r, color.g, color.b], (v + k) * 3); }
      for (let k = 0; k < own.count; k++) index[i + k] = own.getX(k) + v;
      v += a.count; i += own.count; geometry.dispose();
    }
    const out = new BufferGeometry();
    out.setAttribute('position', new BufferAttribute(position, 3)); out.setAttribute('normal', new BufferAttribute(normal, 3)); out.setAttribute('color', new BufferAttribute(tone, 3)); out.setIndex(new BufferAttribute(index, 1));
    return onFloor(out);
  };
  const onFloor = (/** @type {BufferGeometry} */ geometry) => {
    const a = geometry.attributes.position, uv = new Float32Array(a.count * 2);
    for (let k = 0; k < a.count; k++) { uv[k * 2] = (a.getX(k) - left + M) / (width + 2 * M); uv[k * 2 + 1] = (depth / 2 + M - a.getZ(k)) / (depth + 2 * M); }
    geometry.setAttribute('uv', new BufferAttribute(uv, 2)); return geometry;
  };
  const lay = (/** @type {BufferGeometry} */ geometry, /** @type {CanvasTexture | null} */ map, /** @type {number} */ size) => {
    if (map) map.repeat.set((width + 2 * M) / size, (depth + 2 * M) / size);
    const mesh = new Mesh(keep(geometry), keep(new MeshLambertMaterial({ map, vertexColors: true, aoMap: floorShade.texture }))); mesh.receiveShadow = true; group.add(mesh);
  };
  const of = (/** @type {string[]} */ ...kinds) => plan.rooms.filter(room => kinds.includes(room.kind));
  const carpets = { meeting: tint(brand.accent, 0.74, 0.20), lounge: '#dfc7a2', games: '#a9b8cc' };
  lay(floor(of('team').map(({ rect }) => ({ rect }))), keep(planks()), 2.4);
  lay(floor(of('kitchen').map(({ rect }) => ({ rect }))), keep(tiles()), 1.2);
  lay(floor([
    ...plan.corridors.map(rect => ({ rect, color: '#dedad1' })),
    ...of('meeting', 'lounge', 'games').map(({ kind, rect }) => ({ rect, color: carpets[/** @type {keyof typeof carpets} */ (kind)] })),
    ...plan.corridors.slice(0, front(plan)).map(rect => ({ rect: { x0: rect.x0 + 0.9, x1: rect.x1 - 0.4, z0: (rect.z0 + rect.z1) / 2 - 0.55, z1: (rect.z0 + rect.z1) / 2 + 0.55 }, color: tint(brand.accent, 0.66, 0.24), round: 0.12, y: 0.005 })),
    ...plan.teams.map(({ pods }, i) => ({ rect: pods, color: tint(teams[i]?.accent ?? brand.accent, 0.78, 0.26), round: 0.22, y: 0.006 })),
  ]), keep(weave()), 0.8);
  const covers = plan.pieces.filter(piece => ['rug', 'pad'].includes(piece.name)).map(piece => ({ name: piece.name, at: place(piece.x, 0.004, piece.z, piece.turn) }));
  lay(onFloor(gather(kit, covers, brand.accent)), null, 1);

  // screens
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
  /** @type {InstancedMesh[]} */
  const displays = [];
  /** The lit faces of one kind of screen. @param {string} name @param {Matrix4[]} places */
  const display = (name, places) => {
    const face = /** @type {import('./glb.js').ModelMesh} */ (kit.meshes.get(name)), show = new InstancedBufferAttribute(new Float32Array(Math.max(1, places.length) * 3), 3); show.setUsage(DynamicDrawUsage);
    const mesh = new InstancedMesh(keep(face.geometry.clone().applyMatrix4(face.matrix)), lit, Math.max(1, places.length));
    mesh.geometry.setAttribute('show', show); mesh.frustumCulled = false; mesh.count = places.length; places.forEach((at, k) => mesh.setMatrixAt(k, at)); group.add(mesh); displays.push(mesh);
    return (/** @type {number} */ k, /** @type {string} */ kind, scroll = 0, on = 1) => { show.setXYZ(k, Math.max(0, SCREENS.indexOf(/** @type {any} */ (kind))), scroll % 1, on); show.needsUpdate = true; };
  };
  const setMonitor = display('monitor_screen', plan.seats.map(seat => place(seat.x, 0, seat.z, seat.rest.turn)));
  plan.seats.forEach((_, k) => setMonitor(k, 'idle', 0, owners[k] ? 1 : 0));
  const placesOf = (/** @type {string} */ name) => plan.pieces.filter(piece => piece.name === name);
  const tvs = placesOf('tv_stand'), machines = placesOf('arcade');
  const setTv = display('tv_stand_screen', tvs.map(piece => place(piece.x, 0, piece.z, piece.turn))), setArcade = display('arcade_screen', machines.map(piece => place(piece.x, 0, piece.z, piece.turn)));
  const inMeeting = (/** @type {{x:number,z:number}} */ piece) => of('meeting').some(({ rect }) => piece.x > rect.x0 && piece.x < rect.x1 && piece.z > rect.z0 && piece.z < rect.z1);
  tvs.forEach((piece, k) => setTv(k, inMeeting(piece) ? 'graph' : 'race')); machines.forEach((_, k) => setArcade(k, 'space', k * 0.37));

  // what hangs in every team's room: its name and its task wall
  const along = (/** @type {import('./layout.js').Hung} */ hung) => { const { origin, turn } = wallFrame(plan, hung.wall); return (hung.x - origin.x) * Math.cos(turn) - (hung.z - origin.z) * Math.sin(turn); };
  const clip = (/** @type {any} */ material) => { material.clippingPlanes = [walls.cut]; return keep(material); };
  const wall = /** @type {import('./glb.js').ModelMesh} */ (kit.meshes.get('task_wall_screen')), wallFace = keep(wall.geometry.clone().applyMatrix4(wall.matrix));
  const wide = plan.teams.length > 2 ? 1536 : 2048;
  const boards = plan.teams.map(({ board }) => {
    const [canvas, ink] = sheet(wide, Math.round(wide * 0.449)), map = keep(texture(canvas));
    const mesh = new Mesh(wallFace, clip(new MeshLambertMaterial({ map, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: 0.1 })));
    mesh.position.set(along(board), 0, 0.03); mesh.receiveShadow = true; walls.hang(board.wall, mesh);
    return { ink, map, mesh };
  });
  const signHeight = 0.90, layers = 9;
  /** @type {CanvasTexture[]} */
  let signMaps = [];
  const plates = plan.teams.map(({ sign }) => {
    const hung = new Group(), plate = keep(new PlaneGeometry(sign.width, signHeight)); hung.position.set(along(sign), 2.12, 0.066);
    const letters = clip(new MeshLambertMaterial({ alphaTest: 0.5, alphaToCoverage: true, emissive: '#ffffff', emissiveIntensity: 0.25 })), raised = new InstancedMesh(plate, letters, layers), tone = new Color();
    for (let k = 0; k < layers; k++) { raised.setMatrixAt(k, new Matrix4().makeTranslation(0, 0, 0.012 + k * 0.0036)); raised.setColorAt(k, tone.setScalar(k === layers - 1 ? 1 : 0.42 + 0.022 * k)); }
    const haze = clip(new MeshBasicMaterial({ transparent: true, depthWrite: false, blending: NormalBlending, opacity: 0.5 })), halo = new Mesh(plate, haze); halo.position.z = 0.004; halo.renderOrder = 1;
    hung.add(raised, halo); walls.hang(sign.wall, hung); owned.push(raised);
    return { letters, haze, width: sign.width };
  });
  function setBrand(/** @type {Brand} */ next, /** @type {TeamName[]} */ names) {
    for (const map of signMaps) map.dispose();
    signMaps = [];
    plates.forEach((plate, i) => {
      // the first room carries the office's own name; the others say whose room it is
      const own = names[i], { face, glow } = nameSign({ name: i === 0 || !own ? next.name : own.name, logo: i === 0 ? next.logo : null, accent: i === 0 ? next.accent : own?.accent ?? next.accent, width: plate.width, height: signHeight });
      const front = texture(face), behind = texture(glow, 2);
      signMaps.push(front, behind); plate.letters.map = plate.letters.emissiveMap = front; plate.haze.map = behind; plate.letters.needsUpdate = plate.haze.needsUpdate = true;
    });
  }
  setBrand(brand, teams);

  // the pad lights up while somebody appears on it
  const beam = keep(new MeshBasicMaterial({ color: '#8fdcff', transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
  const ring = new Mesh(keep(gather(kit, [{ name: 'pad_ring', at: place(plan.pad.x, 0.005, plan.pad.z) }], '#ffffff')), beam);
  group.add(ring);
  const rest = { day: 0.55, night: 0.75 };

  // the clock tells the real time
  const clockAt = along({ wall: 'west', x: left, z: plan.clock.z, turn: 0, width: 0 }), clockSolid = clip(new MeshLambertMaterial({ vertexColors: true }));
  const hands = ['clock_hour', 'clock_minute'].map(name => {
    const hand = new Mesh(keep(gather(kit, [{ name, at: new Matrix4() }], brand.accent)), clockSolid), arm = new Group();
    arm.add(hand); arm.position.set(clockAt, plan.clock.y, 0.005); walls.hang('west', arm); return hand;
  });

  // lights
  const air = new HemisphereLight(), sun = new DirectionalLight(), reach = Math.hypot(width, depth) / 2 + 0.4;
  sun.castShadow = true; sun.shadow.mapSize.setScalar(reach > 9 ? 3072 : 2048); sun.shadow.radius = 2.2; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.018;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 2 * reach + 8 });
  group.add(air, sun, sun.target);
  const lamps = [
    ...plan.teams.slice(0, 4).flatMap(({ sign, pods }) => { const out = Math.cos(sign.turn); return [
      { x: sign.x + (sign.width * 0.5) * out, y: 2.45, z: sign.z + 1.0 * out, power: 7.0, color: '#ffd8a4' },
      { x: (pods.x0 + pods.x1) / 2, y: 2.5, z: (pods.z0 + pods.z1) / 2, power: 9.0, color: '#ffdcae' }]; }),
    ...of('kitchen', 'lounge', 'meeting', 'games').map(({ kind, rect }) => ({ x: (rect.x0 + rect.x1) / 2, y: 2.4, z: (rect.z0 + rect.z1) / 2, power: 8.0, color: { kitchen: '#ffe2b8', lounge: '#ffbf7d', meeting: '#ffe6c4', games: '#c9b6ff' }[/** @type {'kitchen'|'lounge'|'meeting'|'games'} */ (kind)] })),
  ].map(lamp => { const light = new PointLight(lamp.color, 0, 6.5, 1.7); light.position.set(lamp.x, lamp.y, lamp.z); light.userData.power = lamp.power; return light; });

  /** @type {'day'|'night'} */
  let time = 'day';
  function setTime(/** @type {'day'|'night'} */ next) {
    time = next;
    const light = LIGHT[time];
    air.color.set(light.sky); air.groundColor.set(light.ground); air.intensity = light.ambient;
    sun.color.set(light.sun); sun.intensity = light.power; sun.position.set(light.from[0], light.from[1], light.from[2]).multiplyScalar(reach + 5);
    for (const lamp of lamps) { lamp.intensity = lamp.userData.power * light.lamps; if (light.lamps) group.add(lamp); else group.remove(lamp); }
    walls.setTime(time); power.value = light.screens;
    for (const plate of plates) { plate.haze.opacity = light.glow; plate.letters.emissiveIntensity = 0.12 + light.glow * 0.5; }
    for (const board of boards) /** @type {any} */ (board.mesh.material).emissiveIntensity = light.board;
    renderer.toneMappingExposure = light.exposure; renderer.shadowMap.needsUpdate = true;
  }
  setTime('day');

  let played = 0;
  return {
    group, chairs, turnChair, setBrand, setTime, walls,
    get time() { return time; },
    /** @param {number} seat @param {string} kind @param {number} scroll */
    setScreen(seat, kind, scroll, on = 1) { setMonitor(seat, kind, scroll, on); },
    /** Lets the games run while somebody plays them. @param {number} dt @param {boolean[]} arcade @param {boolean} tv */
    play(dt, arcade, tv) {
      played += dt;
      machines.forEach((_, k) => setArcade(k, 'space', k * 0.37 + (arcade[k] ? 1 - (played * 0.22) % 1 : 0)));
      tvs.forEach((piece, k) => { if (!inMeeting(piece)) setTv(k, tv ? 'race' : 'idle', tv ? 1 - (played * 0.9) % 1 : 0); });
    },
    /** @param {number} light 0 at rest, 1 while somebody appears */
    setPad(light) { beam.opacity = rest[time] * (0.45 + 0.55 * light) + 0.25 * light; },
    /** @param {number} team @param {import('./paint.js').WallColumn[]} columns */
    setBoard(team, columns) { const board = boards[team]; if (board) { taskWall(board.ink, columns); board.map.needsUpdate = true; } },
    setClock(/** @type {Date} */ now) { const minutes = now.getMinutes() + now.getSeconds() / 60; hands[1].rotation.z = -minutes / 60 * Math.PI * 2; hands[0].rotation.z = -((now.getHours() % 12) + minutes / 60) / 12 * Math.PI * 2; },
    dispose() { for (const map of signMaps) map.dispose(); for (const thing of owned) thing.dispose(); chairs.dispose(); for (const mesh of displays) mesh.dispose(); walls.dispose(); sun.dispose(); },
  };
}

/** How many of the corridors get a carpet: all but the way around. */
const front = (/** @type {import('./layout.js').Plan} */ plan) => (plan.corridors.length > 2 ? 2 : 1);

/** @param {number} w @param {number} d @param {number} r */
function rounded(w, d, r) {
  const shape = new Shape(), x = w / 2, y = d / 2;
  shape.moveTo(-x + r, -y); shape.lineTo(x - r, -y); shape.quadraticCurveTo(x, -y, x, -y + r); shape.lineTo(x, y - r); shape.quadraticCurveTo(x, y, x - r, y);
  shape.lineTo(-x + r, y); shape.quadraticCurveTo(-x, y, -x, y - r); shape.lineTo(-x, -y + r); shape.quadraticCurveTo(-x, -y, -x + r, -y);
  return new ShapeGeometry(shape, 8);
}
