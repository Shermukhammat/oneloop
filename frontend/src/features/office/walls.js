// @ts-check

/**
 * The walls of an office. The four outer ones sink into the floor when they stand
 * between the viewer and the rooms, so the office can be seen from every side; the
 * rooms are parted by glass with doors that slide open for whoever comes.
 */

import {
  BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, ExtrudeGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, Path, Plane, PlaneGeometry, Quaternion, Shape, ShapeGeometry, Vector3,
} from '../../../vendor/three/three.module.js';
import { DOOR, WINDOW } from './layout.js';
import { glassSheen, panels, signs, sky, texture, tint } from './paint.js';

const UP = new Vector3(0, 1, 0), HALF = Math.PI / 2;
export const THICK = 0.14;
/** What stays of a wall that sank, in metres. */
const STUB = 0.10;
/** A little larger than its wall, so the soft shadows run off its edges. */
const MARGIN = 0.15;
/** Light that the walls throw back, so those in the shade stay friendly. */
const GLOW = Object.freeze({ day: 0.13, night: 0.05 });
const FRAME = '#454b54', POST = 0.036;
/** How high the glass between the rooms is while the office is seen from outside. */
const LOW = 1.10;

/** @typedef {import('./layout.js').Side} Side */
/** @typedef {{side:Side,group:Group,length:number,normal:Vector3,origin:Vector3,face:Mesh,sunk:number}} Outer */

/** A place in the office for a piece of the kit. */
export const place = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z, turn = 0, size = new Vector3(1, 1, 1)) => new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, turn), size);
/** A straight bar of any size, for frames. */
const bar = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ d, turn = 0, own = FRAME) => ({ name: 'bar', at: place(x, y, z, turn, new Vector3(w, h, d)), own });

/** How close to the camera things begin to give way, in metres; 0 while the office is seen from outside. */
export const NEAR = { value: 0 };
/** Lets a material thin out right in front of the camera, so a door frame or a plant never fills the page. @template T @param {T} material @returns {T} */
export function giveWay(material) {
  const own = /** @type {any} */ (material);
  own.onBeforeCompile = (/** @type {any} */ shader) => {
    shader.uniforms.near = NEAR;
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      uniform float near;
      float grid(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
      if (near > 0.0 && smoothstep(near * 0.55, near, length(vViewPosition)) <= grid(gl_FragCoord.xy * 0.5) * 0.25 + grid(gl_FragCoord.xy)) discard;`);
  };
  return material;
}

/** Where a wall starts and which way it runs: along its own X, with the room in front of its Z. */
export function wallFrame(/** @type {import('./layout.js').Plan} */ plan, /** @type {Side} */ side) {
  const { width, depth } = plan, x = width / 2, z = depth / 2;
  return {
    north: { origin: new Vector3(-x, 0, -z), turn: 0, length: width }, east: { origin: new Vector3(x, 0, -z), turn: -HALF, length: depth },
    south: { origin: new Vector3(x, 0, z), turn: Math.PI, length: width }, west: { origin: new Vector3(-x, 0, z), turn: HALF, length: depth },
  }[side];
}

/** The frames of the glass walls: what stands, and the rail along the top. */
function glassFrames(/** @type {import('./layout.js').Plan} */ plan) {
  const bars = [], rails = [], high = plan.height;
  for (const wall of plan.glass) {
    const long = Math.hypot(wall.x1 - wall.x0, wall.z1 - wall.z0), turn = Math.atan2(-(wall.z1 - wall.z0), wall.x1 - wall.x0), dx = Math.cos(turn), dz = -Math.sin(turn);
    const on = (/** @type {number} */ far) => /** @type {[number, number]} */ ([wall.x0 + dx * far, wall.z0 + dz * far]);
    const run = (/** @type {number} */ from, /** @type {number} */ to, /** @type {number} */ y, /** @type {number} */ h, d = POST) => { const [x, z] = on((from + to) / 2); bars.push(bar(x, y, z, to - from, h, d, turn)); };
    const post = (/** @type {number} */ far, y0 = 0, y1 = high) => { const [x, z] = on(far); bars.push(bar(x, (y0 + y1) / 2, z, POST, y1 - y0, POST, turn)); };
    { const [x, z] = on(long / 2); rails.push(bar(x, -POST / 2, z, long, POST, POST + 0.004, turn)); }
    let from = 0;
    for (const door of [...wall.doors, Infinity]) {
      const to = Math.min(long, door - DOOR.width / 2);
      if (to - from > 0.03) {
        run(from, to, 0.035, 0.07);
        const parts = Math.max(1, Math.round((to - from) / 1.35));
        for (let k = 0; k <= parts; k++) post(Math.min(to - POST / 2, Math.max(from + POST / 2, from + (to - from) * k / parts)));
      }
      if (door < long) { run(to, door + DOOR.width / 2, DOOR.height + 0.03, 0.06, POST + 0.01); from = door + DOOR.width / 2; }
    }
  }
  return { bars, rails };
}

/**
 * @param {{kit:import('./glb.js').Model,plan:import('./layout.js').Plan,accent:string,gather:typeof import('./room.js').gather,keep:<T>(thing:T) => T,labels:string[]}} options
 *   `labels` are the names on the glass, one for each room of the plan
 */
export function createWalls({ kit, plan, accent, gather, keep, labels }) {
  const group = new Group(), { height } = plan, cut = new Plane(UP, STUB - 0.01);
  const clipped = (/** @type {any} */ material) => { material.clippingPlanes = [cut]; return keep(material); };
  const shell = clipped(new MeshLambertMaterial({ color: '#e9e4da' })), solid = clipped(new MeshLambertMaterial({ vertexColors: true }));
  const skies = { day: keep(sky(false)), night: keep(sky(true)) }, view = clipped(new MeshBasicMaterial({ map: skies.day }));
  const blind = keep(new MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
  const pane = /** @type {import('./glb.js').ModelMesh} */ (kit.meshes.get('window_screen'));

  /** @type {Outer[]} */
  const outer = [];
  /** @type {import('./room.js').Piece[]} */
  const curbs = [];
  for (const side of /** @type {Side[]} */ (['north', 'east', 'south', 'west'])) {
    const { origin, turn, length } = wallFrame(plan, side), own = new Group(), across = side === 'north' || side === 'south';
    own.position.copy(origin); own.rotation.y = turn;
    const along = (/** @type {{x:number,z:number}} */ p) => ({ x: (p.x - origin.x) * Math.cos(turn) - (p.z - origin.z) * Math.sin(turn), z: (p.x - origin.x) * Math.sin(turn) + (p.z - origin.z) * Math.cos(turn) });
    const windows = plan.windows[side].map(at => along(across ? { x: at, z: origin.z } : { x: origin.x, z: at }).x);
    const sheet = (/** @type {number} */ from, /** @type {number} */ to) => {
      const shape = new Shape(); shape.moveTo(from, 0); shape.lineTo(to, 0); shape.lineTo(to, height); shape.lineTo(from, height); shape.lineTo(from, 0);
      for (const at of windows) {
        const a = at - WINDOW.width / 2 + 0.012, b = a + WINDOW.width - 0.024, c = WINDOW.middle - WINDOW.height / 2 + 0.012, d = c + WINDOW.height - 0.024, hole = new Path();
        hole.moveTo(a, c); hole.lineTo(a, d); hole.lineTo(b, d); hole.lineTo(b, c); hole.lineTo(a, c); shape.holes.push(hole);
      }
      return shape;
    };
    // the two side walls take a breath of the office's own colour
    const paint = across ? '#faf7f1' : tint(accent, 0.93, 0.26), more = across ? THICK : 0, body = keep(new ExtrudeGeometry(sheet(-more, length + more), { depth: THICK - 0.002, bevelEnabled: false }).translate(0, 0, -THICK));
    const thick = new Mesh(body, shell);
    const face = new Mesh(keep(uvOnWall(new ShapeGeometry(sheet(0, length)), length, height)), clipped(new MeshLambertMaterial({ color: paint, emissive: paint, emissiveIntensity: GLOW.day })));
    face.receiveShadow = true;
    const pieces = [bar(length / 2, 0.0375, 0.008, length, 0.075, 0.016, 0, '#fbf8f2'), ...windows.map(at => ({ name: 'window', at: place(at, 0, 0.02) }))];
    for (const piece of plan.pieces) if (piece.wall === side) { const at = along(piece); pieces.push({ name: piece.name, at: place(at.x, piece.y ?? 0, at.z, piece.turn - turn) }); }
    for (const { sign, board } of plan.teams) {
      if (sign.wall !== side) continue;
      for (let k = 0; k < 6; k++) pieces.push({ name: 'sign_wall', at: place(along(sign).x + (k - 2.5) * sign.width / 6, 0, 0.04) });
      pieces.push({ name: 'task_wall', at: place(along(board).x, 0, 0.03) });
    }
    if (side === 'west') pieces.push({ name: 'clock', at: place(along({ x: origin.x, z: plan.clock.z }).x, plan.clock.y, 0.005) });
    const fixtures = new Mesh(keep(gather(kit, pieces, accent)), solid);
    fixtures.castShadow = fixtures.receiveShadow = true;
    own.add(thick, face, fixtures);
    if (windows.length) {
      const glass = keep(joined(windows.map((at, k) => {
        const geometry = pane.geometry.clone().applyMatrix4(pane.matrix).applyMatrix4(place(at, 0, 0.02)), uv = geometry.attributes.uv, from = ((k * 0.17 + outer.length * 0.31) % 0.84);
        for (let i = 0; i < uv.count; i++) uv.setXY(i, from + uv.getX(i) * 0.16, 0.06 + uv.getY(i) * 0.90);
        return geometry;
      })));
      own.add(new Mesh(glass, view));
    }
    // the sun comes through the windows of these two, also while they are out of sight
    if (side === 'west' || side === 'north') { const shade = new Mesh(body, blind); shade.position.copy(own.position); shade.rotation.copy(own.rotation); shade.castShadow = true; group.add(shade); fixtures.castShadow = side !== 'west'; }
    const middle = new Vector3(length / 2, 0, -THICK / 2 - 0.001).applyAxisAngle(UP, turn).add(origin);
    curbs.push(bar(middle.x, STUB / 2, middle.z, length + 2 * more, STUB, THICK - 0.004, turn, '#e9e4da'));
    group.add(own);
    outer.push({ side, group: own, length, normal: new Vector3(0, 0, 1).applyAxisAngle(UP, turn), origin, face, sunk: 0 });
  }
  const base = new Mesh(keep(gather(kit, [...curbs, bar(0, -0.0825, 0, plan.width + 2 * THICK, 0.16, plan.depth + 2 * THICK, 0, '#b79f7d')], accent)), keep(new MeshLambertMaterial({ vertexColors: true })));
  base.receiveShadow = true; group.add(base);

  // from below there is a ceiling with lights, from above there is none
  const lights = { day: keep(panels(false)), night: keep(panels(true)) };
  for (const map of Object.values(lights)) map.repeat.set(plan.width / 2.4, plan.depth / 2.4);
  const ceiling = new Mesh(keep(new PlaneGeometry(plan.width, plan.depth)), keep(new MeshBasicMaterial({ map: lights.day })));
  ceiling.rotation.x = HALF; ceiling.position.y = height - 0.002; group.add(ceiling);

  // ---- glass ----

  /** @type {BufferGeometry[]} */
  const sheets = [];
  /** @type {{x:number,z:number,turn:number,open:number,side:number}[]} */
  const doors = [];
  for (const wall of plan.glass) {
    const long = Math.hypot(wall.x1 - wall.x0, wall.z1 - wall.z0), turn = Math.atan2(-(wall.z1 - wall.z0), wall.x1 - wall.x0), dx = Math.cos(turn), dz = -Math.sin(turn);
    const add = (/** @type {number} */ from, /** @type {number} */ to, /** @type {number} */ low, /** @type {number} */ high) => {
      const geometry = new PlaneGeometry(to - from, high - low), uv = geometry.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (from + uv.getX(i) * (to - from)) / 2.7, (low + uv.getY(i) * (high - low)) / 2.7);
      sheets.push(geometry.applyMatrix4(place(wall.x0 + dx * (from + to) / 2, (low + high) / 2, wall.z0 + dz * (from + to) / 2, turn)));
    };
    let from = 0;
    for (const door of [...wall.doors, Infinity]) {
      const to = Math.min(long, door - DOOR.width / 2);
      if (to - from > 0.05) add(from, to, 0.07, height - POST);
      if (door < long) {
        add(to, door + DOOR.width / 2, DOOR.height + 0.06, height - POST); from = door + DOOR.width / 2;
        doors.push({ x: wall.x0 + dx * door, z: wall.z0 + dz * door, turn, open: 0, side: door < long / 2 ? 1 : -1 });
      }
    }
  }
  // the glass is cut off low, with its rail on top, until somebody walks inside
  const top = new Plane(new Vector3(0, -1, 0), LOW), upTo = (/** @type {any} */ material) => { material.clippingPlanes = [top]; return keep(material); };
  const { bars, rails } = glassFrames(plan), standing = new Mesh(keep(gather(kit, bars, accent)), upTo(giveWay(new MeshLambertMaterial({ vertexColors: true })))), rail = new Mesh(keep(gather(kit, rails, accent)), keep(new MeshLambertMaterial({ vertexColors: true })));
  rail.position.y = LOW; group.add(standing, rail);
  const sheen = keep(glassSheen()), glassy = upTo(new MeshBasicMaterial({ map: sheen, transparent: true, depthWrite: false, side: 2 }));
  const panes = new Mesh(keep(joined(sheets)), glassy); panes.renderOrder = 3; group.add(panes);

  const wide = DOOR.width + 0.05, tall = DOOR.height - 0.01;
  const leaf = keep(gather(kit, [
    bar(0, tall - 0.03, 0, wide, 0.05, 0.034), bar(0, 0.045, 0, wide, 0.07, 0.034), bar(-wide / 2 + 0.022, tall / 2, 0, 0.044, tall, 0.034), bar(wide / 2 - 0.022, tall / 2, 0, 0.044, tall, 0.034),
    bar(-wide / 2 + 0.085, 1.02, 0.030, 0.022, 0.34, 0.022, 0, '#c9ced6'), bar(-wide / 2 + 0.085, 1.02, -0.030, 0.022, 0.34, 0.022, 0, '#c9ced6'),
  ], accent));
  const count = Math.max(1, doors.length), frames = new InstancedMesh(leaf, upTo(giveWay(new MeshLambertMaterial({ vertexColors: true }))), count), leaves = new InstancedMesh(keep(new PlaneGeometry(wide - 0.08, tall - 0.12).translate(0, tall / 2, 0)), glassy, count);
  for (const mesh of [frames, leaves]) { mesh.instanceMatrix.setUsage(DynamicDrawUsage); mesh.frustumCulled = false; mesh.count = doors.length; }
  leaves.renderOrder = 3; group.add(frames, leaves);
  const slide = (/** @type {typeof doors[number]} */ door, /** @type {number} */ k) => {
    const far = door.side * door.open * (DOOR.width - 0.03), x = door.x + Math.cos(door.turn) * far + Math.sin(door.turn) * 0.050, z = door.z - Math.sin(door.turn) * far + Math.cos(door.turn) * 0.050, at = place(x, 0, z, door.turn);
    frames.setMatrixAt(k, at); leaves.setMatrixAt(k, at); frames.instanceMatrix.needsUpdate = leaves.instanceMatrix.needsUpdate = true;
  };
  doors.forEach(slide);

  // the names of the rooms beside their doors
  const named = plan.rooms.map((room, i) => ({ room, text: labels[i] })).filter(item => item.room.label && item.text);
  if (named.length) {
    const { canvas, sizes } = signs(named.map(item => item.text)), map = keep(texture(canvas, 8));
    const plates = keep(joined(named.map(({ room }, i) => {
      const at = /** @type {import('./layout.js').Spot} */ (room.label), geometry = new PlaneGeometry(sizes[i] * 0.21, 0.21), uv = geometry.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * sizes[i] / 8, 1 - (i + 1 - uv.getY(k)) / named.length);
      return geometry.translate(-0.55 + sizes[i] * 0.105, 1.52, 0.032).applyMatrix4(place(at.x, 0, at.z, at.turn));
    })));
    group.add(new Mesh(plates, upTo(new MeshLambertMaterial({ map, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: 0.25, transparent: true, alphaTest: 0.4 }))));
  }

  const eye = new Vector3();
  return {
    group, outer, cut,
    /** Puts something on a wall, so it sinks with it. @param {Side} side @param {import('../../../vendor/three/three.module.js').Object3D} thing at the wall's own metres */
    hang(side, thing) { outer.find(wall => wall.side === side)?.group.add(thing); },
    /** @param {'day'|'night'} time */
    setTime(time) { for (const wall of outer) /** @type {any} */ (wall.face.material).emissiveIntensity = GLOW[time]; view.map = skies[time]; view.color.setScalar(time === 'day' ? 1 : 0.95); glassy.color = new Color(time === 'day' ? '#ffffff' : '#7f8fb5'); glassy.opacity = time === 'day' ? 1 : 0.7; ceiling.material.map = lights[time]; },
    /**
     * Sinks the walls that are in the viewer's way and opens doors for people.
     * @param {Vector3} camera @param {number} dt @param {boolean} inside keeps every wall up @param {{x:number,z:number}[]} people on their feet
     * @returns {boolean} whether anything moved
     */
    update(camera, dt, inside, people) {
      let moved = false;
      const rise = (inside ? height : LOW) - top.constant;
      if (Math.abs(rise) > 1e-4) { top.constant += Math.sign(rise) * Math.min(Math.abs(rise), dt * 2.2); rail.position.y = top.constant; }
      for (const wall of outer) {
        const ahead = eye.copy(camera).sub(wall.origin).dot(wall.normal), want = inside ? 0 : ahead > (wall.sunk > 0.5 ? 0.4 : 0) ? 0 : 1;
        if (wall.sunk !== want) {
          wall.sunk += Math.sign(want - wall.sunk) * Math.min(Math.abs(want - wall.sunk), dt * 3.2); moved = true;
          const k = wall.sunk * wall.sunk * (3 - 2 * wall.sunk);
          wall.group.position.y = -k * height; wall.group.visible = wall.sunk < 1;
        }
      }
      doors.forEach((door, k) => {
        const want = people.some(person => Math.abs(person.x - door.x) < 1.15 && Math.abs(person.z - door.z) < 1.15) ? 1 : 0;
        if (door.open === want) return;
        door.open += Math.sign(want - door.open) * Math.min(Math.abs(want - door.open), dt * 2.4); slide(door, k); moved = true;
      });
      return moved;
    },
    dispose() { frames.dispose(); leaves.dispose(); },
  };
}

/** Joins plain geometries that have places and texture coordinates. */
export function joined(/** @type {BufferGeometry[]} */ list) {
  let vertices = 0, indices = 0;
  for (const item of list) { vertices += item.attributes.position.count; indices += item.index ? item.index.count : item.attributes.position.count; }
  const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3), uv = new Float32Array(vertices * 2), index = new Uint32Array(indices);
  let v = 0, i = 0;
  for (const item of list) {
    const { position: p, normal: n, uv: t } = item.attributes, count = p.count;
    for (let k = 0; k < count; k++) { position.set([p.getX(k), p.getY(k), p.getZ(k)], (v + k) * 3); if (n) normal.set([n.getX(k), n.getY(k), n.getZ(k)], (v + k) * 3); uv.set([t.getX(k), t.getY(k)], (v + k) * 2); }
    const own = item.index;
    if (own) for (let k = 0; k < own.count; k++) index[i + k] = own.getX(k) + v; else for (let k = 0; k < count; k++) index[i + k] = v + k;
    v += count; i += own ? own.count : count; item.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(position, 3)); out.setAttribute('normal', new BufferAttribute(normal, 3)); out.setAttribute('uv', new BufferAttribute(uv, 2)); out.setIndex(new BufferAttribute(index, 1));
  return out;
}

/** Puts a wall's points into the picture of its soft shadows. */
function uvOnWall(/** @type {BufferGeometry} */ geometry, /** @type {number} */ length, /** @type {number} */ height) {
  const a = geometry.attributes.position, uv = new Float32Array(a.count * 2);
  for (let k = 0; k < a.count; k++) { uv[k * 2] = (a.getX(k) + MARGIN) / (length + 2 * MARGIN); uv[k * 2 + 1] = (a.getY(k) + MARGIN) / (height + 2 * MARGIN); }
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  return geometry;
}

/** The surface of a wall for the baker. */
export function wallSurface(/** @type {Outer} */ wall, /** @type {number} */ height) {
  const right = new Vector3(1, 0, 0).applyAxisAngle(UP, wall.group.rotation.y);
  return { corner: wall.origin.clone().addScaledVector(right, -MARGIN).addScaledVector(UP, -MARGIN), right, up: UP.clone(), width: wall.length + 2 * MARGIN, height: height + 2 * MARGIN };
}
