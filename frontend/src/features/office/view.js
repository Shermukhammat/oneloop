// @ts-check

/** Looking at the office from outside: all the way around it, closer, along it, or at one room. */

import { Vector3 } from './three.js';

/** Where the page opens: from the front right, a little from above. @type {Readonly<{turn:number,rise:number,zoom:number,x:number,z:number}>} */
const START = Object.freeze({ turn: 0.62, rise: 0.60, zoom: 1, x: 0, z: 0 });
const FOV = 24, FARTHEST = 0.75, CLOSEST = 7;
/** The part of the free page that the office fills. */
const EDGE = 0.955;
const between = (/** @type {number} */ v, /** @type {number} */ low, /** @type {number} */ high) => Math.min(high, Math.max(low, v));

/** @typedef {{top:number,right:number,bottom:number,left:number}} Padding pixels at the edges that other things cover */
/** @typedef {{x0:number,z0:number,x1:number,z1:number}} Rect */

/** @param {import('./three.js').PerspectiveCamera} camera */
export function createView(camera) {
  const eye = { ...START }, goal = { ...START };
  let width = 1, height = 1, size = { width: 10, depth: 8, height: 2.7 }, base = 30;
  /** @type {Padding} */
  let padding = { top: 0, right: 0, bottom: 0, left: 0 };
  /** How far the camera is and how its picture is shifted, following the turn. */
  const now = { far: 0, x: 0, y: 0 };
  const right = new Vector3(), up = new Vector3(), ahead = new Vector3(), middle = new Vector3();

  /** Sets the axes of the picture for a turn around the office and a height above it. */
  function axes(/** @type {number} */ turn, /** @type {number} */ rise) {
    const s = Math.sin(turn), c = Math.cos(turn), h = Math.cos(rise), v = Math.sin(rise);
    ahead.set(-s * h, -v, -c * h); right.set(c, 0, -s); up.set(-s * v, h, -c * v);
  }

  /**
   * The shortest distance at which corners fit into the free part of the page,
   * and the shift that puts them in the middle of it.
   * @param {[number, number, number][]} corners from the point the camera looks at
   */
  function fit(corners, turn = eye.turn, rise = eye.rise) {
    axes(turn, rise);
    const tan = Math.tan(FOV * Math.PI / 360), tanX = tan * width / height, wide = EDGE * Math.max(0.2, 1 - (padding.left + padding.right) / width), tall = EDGE * Math.max(0.2, 1 - (padding.top + padding.bottom) / height);
    const flat = corners.map(([x, y, z]) => [x * right.x + y * right.y + z * right.z, x * up.x + y * up.y + z * up.z, x * ahead.x + y * ahead.y + z * ahead.z]);
    let low = 2, high = 400, x = 0, y = 0;
    for (let step = 0; step < 26; step++) {
      const far = (low + high) / 2;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [a, b, deep] of flat) { const d = Math.max(0.1, far + deep); x0 = Math.min(x0, a / d / tanX); x1 = Math.max(x1, a / d / tanX); y0 = Math.min(y0, b / d / tan); y1 = Math.max(y1, b / d / tan); }
      if (x1 - x0 > 2 * wide || y1 - y0 > 2 * tall) low = far; else high = far;
      x = (x0 + x1) / 2; y = (y0 + y1) / 2;
    }
    return { far: high, x: -x + (padding.left - padding.right) / width, y: -y + (padding.bottom - padding.top) / height };
  }
  const box = (/** @type {number} */ w, /** @type {number} */ d, /** @type {(a:number, b:number) => number} */ tall) => /** @type {[number, number, number][]} */ ([-1, 1].flatMap(a => [-1, 1].flatMap(b => { const h = tall(a, b); return [[a * w / 2, -0.52, b * d / 2], [a * w / 2, h - 0.52, b * d / 2]]; })));
  /** The whole office as it stands from here: a corner is as high as its walls, and those in front have sunk. */
  const whole = (/** @type {number} */ turn, /** @type {number} */ rise) => {
    const s = Math.sin(turn) * Math.cos(rise) * base, c = Math.cos(turn) * Math.cos(rise) * base, w = size.width / 2, d = size.depth / 2;
    return fit(box(size.width + 0.3, size.depth + 0.3, (a, b) => (s * a < w || c * b < d ? size.height : 0.1)), turn, rise);
  };

  /** Moves the camera to where the eye is now. @param {number} dt @param {boolean} atOnce without a movement */
  function aim(dt, atOnce) {
    const all = whole(eye.turn, eye.rise), near = between((eye.zoom - 1) / 0.7, 0, 1), k = near * near * (3 - 2 * near), blend = atOnce ? 1 : Math.min(1, dt * 7);
    const want = { far: eye.zoom <= 1 ? all.far / eye.zoom : all.far * (1 - k) / eye.zoom + base / eye.zoom * k, x: all.x * (1 - k) + (padding.left - padding.right) / width * k, y: all.y * (1 - k) + (padding.bottom - padding.top) / height * k };
    for (const key of /** @type {(keyof typeof now)[]} */ (['far', 'x', 'y'])) now[key] += (want[key] - now[key]) * (now.far ? blend : 1);
    axes(eye.turn, eye.rise);
    middle.set(eye.x, 0.52 + 0.40 * k, eye.z);
    camera.fov = FOV; camera.aspect = width / height; camera.near = Math.max(0.2, now.far - 40); camera.far = now.far + 60;
    camera.position.copy(middle).addScaledVector(ahead, -now.far); camera.lookAt(middle);
    camera.setViewOffset(width, height, -now.x * width / 2, now.y * height / 2, width, height);
    camera.updateMatrixWorld();
  }

  function limit() {
    goal.rise = between(goal.rise, 0.05, 1.50); goal.zoom = between(goal.zoom, FARTHEST, CLOSEST);
    goal.x = between(goal.x, -size.width / 2, size.width / 2); goal.z = between(goal.z, -size.depth / 2, size.depth / 2);
  }
  /** Moves along the floor by as much as the pointer moved on the page. */
  function pan(/** @type {number} */ dx, /** @type {number} */ dy) {
    const unit = 2 * now.far * Math.tan(FOV * Math.PI / 360) / height, c = Math.cos(goal.turn), s = Math.sin(goal.turn), deep = dy / Math.max(0.3, Math.sin(goal.rise));
    goal.x -= (dx * c + deep * s) * unit; goal.z -= (-dx * s + deep * c) * unit;
  }

  return {
    eye, goal,
    /** @param {number} w @param {number} h @param {Padding} next */
    setPage(w, h, next) { width = w; height = h; padding = next; base = whole(START.turn, START.rise).far; now.far = 0; },
    /** @param {{width:number,depth:number,height:number}} next */
    setSize(next) { size = next; base = whole(START.turn, START.rise).far; limit(); },
    /** @param {number} dt @param {boolean} [atOnce] */
    step(dt, atOnce = false) {
      const k = atOnce ? 1 : Math.min(1, dt * 7);
      for (const key of /** @type {(keyof typeof eye)[]} */ (['turn', 'rise', 'zoom', 'x', 'z'])) eye[key] += (goal[key] - eye[key]) * k;
      aim(dt, atOnce);
    },
    /** @param {number} dx @param {number} dy @param {boolean} along moves along the floor instead of turning */
    drag(dx, dy, along) { if (along) pan(dx, dy); else { goal.turn -= dx * 0.0052; goal.rise += dy * 0.0044; } limit(); },
    /** @param {number} factor */
    zoom(factor) { goal.zoom *= factor; limit(); },
    /** @param {string} key @returns {boolean} whether the key means something here */
    key(key) {
      /** @type {Record<string, () => void>} */
      const keys = { ArrowLeft() { goal.turn += 0.16; }, ArrowRight() { goal.turn -= 0.16; }, ArrowUp() { goal.rise += 0.09; }, ArrowDown() { goal.rise -= 0.09; }, '+'() { goal.zoom *= 1.2; }, '='() { goal.zoom *= 1.2; }, '-'() { goal.zoom /= 1.2; }, 0() { reset(); } };
      if (!keys[key]) return false;
      keys[key](); limit(); return true;
    },
    /** Looks at one part of the floor. @param {Rect} rect */
    look(rect) {
      const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
      goal.x = (rect.x0 + rect.x1) / 2; goal.z = (rect.z0 + rect.z1) / 2; goal.rise = Math.max(goal.rise, 0.62);
      goal.zoom = Math.max(1.75, base / fit(box(w, d, () => 1.9), goal.turn, goal.rise).far); limit();
    },
    /** Looks at one place from close by. */
    near(/** @type {{x:number,z:number}} */ at) { goal.x = at.x; goal.z = at.z; goal.zoom = Math.max(goal.zoom, base / 13); limit(); },
    reset,
  };
  function reset() {
    // the short way back, however often the office went around
    const rounds = Math.round((goal.turn - START.turn) / (2 * Math.PI)) * 2 * Math.PI;
    Object.assign(goal, START, { turn: START.turn + rounds });
  }
}
