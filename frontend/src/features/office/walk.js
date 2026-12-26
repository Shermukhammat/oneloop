// @ts-check

/**
 * Walking through the office yourself: a person of your own, seen from behind or
 * through their eyes. Keys, a stick on a touch screen or a tap on the floor move
 * them; walls and furniture are solid, and doors open.
 */

import { LoopRepeat, Quaternion, Vector3 } from '../../../vendor/three/three.module.js';
import { around, ease, PACE } from './actor.js';
import { smoothWay } from './paths.js';
import { createPerson } from './people.js';
import { NEAR } from './walls.js';

const BODY = 0.21, WALK = 1.55, RUN = 3.0, FOV = 58, EYE = 1.50;
/** Seconds of the flight between the view from outside and the walk. */
const FLIGHT = 1.25;
const between = (/** @type {number} */ v, /** @type {number} */ low, /** @type {number} */ high) => Math.min(high, Math.max(low, v));

/**
 * @param {{people:import('./glb.js').Model,look:import('./people.js').Look,camera:import('../../../vendor/three/three.module.js').PerspectiveCamera,onNear:(id:string|null) => void}} options
 */
export function createWalk({ people, look, camera, onNear }) {
  const person = createPerson(people, look), { group, mixer, actions } = person;
  person.mesh.frustumCulled = false; group.visible = false;
  const gaits = Object.fromEntries(['stand', 'walk', 'jog'].map(name => { const action = /** @type {any} */ (actions.get(name)); action.setLoop(LoopRepeat, Infinity).play(); action.setEffectiveWeight(name === 'stand' ? 1 : 0); return [name, action]; }));
  /** @type {import('./cast.js').Guest} */
  const guest = { x: 0, z: 0, turn: 0, walking: false, height: EYE };
  /** The camera's own angles and distance. */
  const eye = { turn: 0, tilt: 0.20, far: 2.7, real: 2.7 };
  /** @type {Set<string>} */
  const keys = new Set();
  const stick = { x: 0, y: 0 };
  /** @type {import('./layout.js').Plan} */ let plan;
  /** @type {ReturnType<typeof import('./cast.js').createCast>} */ let cast;
  /** @type {ReturnType<typeof smoothWay> | null} */ let way = null;
  let far = 0, speed = 0, on = false, flight = 0, idle = 9, blink = 2;
  /** @type {string|null} */ let near = null;

  /** Keeps a point out of the furniture, the glass and the outer walls. */
  function clear(/** @type {{x:number,z:number}} */ at) {
    for (let round = 0; round < 2; round++) {
      for (const block of plan.blocks) {
        const c = Math.cos(block.turn ?? 0), s = Math.sin(block.turn ?? 0), dx = at.x - block.x, dz = at.z - block.z, x = c * dx - s * dz, z = s * dx + c * dz, w = block.w / 2, d = block.d / 2;
        const px = between(x, -w, w), pz = between(z, -d, d), ox = x - px, oz = z - pz, away = Math.hypot(ox, oz);
        if (away >= BODY) continue;
        let nx, nz;
        if (away > 1e-5) { nx = px + ox / away * BODY; nz = pz + oz / away * BODY; } else if (w - Math.abs(x) < d - Math.abs(z)) { nx = Math.sign(x || 1) * (w + BODY); nz = z; } else { nx = x; nz = Math.sign(z || 1) * (d + BODY); }
        at.x = block.x + c * nx + s * nz; at.z = block.z - s * nx + c * nz;
      }
      for (const actor of cast.actors.values()) {
        if (actor.place !== 'floor') continue;
        const dx = at.x - actor.x, dz = at.z - actor.z, away = Math.hypot(dx, dz) || 1e-5;
        if (away < 0.42) { at.x = actor.x + dx / away * 0.42; at.z = actor.z + dz / away * 0.42; }
      }
      at.x = between(at.x, -plan.width / 2 + BODY, plan.width / 2 - BODY); at.z = between(at.z, -plan.depth / 2 + BODY, plan.depth / 2 - BODY);
    }
    return at;
  }

  const target = new Vector3(), place = new Vector3(), from = new Vector3(), was = new Quaternion(), to = new Quaternion();
  /** Where the camera is behind the person, never outside the building. */
  function follow(/** @type {number} */ dt) {
    const s = Math.sin(eye.turn), c = Math.cos(eye.turn), v = Math.sin(eye.tilt), h = Math.cos(eye.tilt);
    target.set(guest.x, EYE, guest.z);
    let free = eye.far;
    const stop = (/** @type {number} */ start, /** @type {number} */ step, /** @type {number} */ low, /** @type {number} */ high) => { if (step > 1e-4) free = Math.min(free, (high - start) / step); else if (step < -1e-4) free = Math.min(free, (low - start) / step); };
    stop(target.x, -s * h, -plan.width / 2 + 0.16, plan.width / 2 - 0.16); stop(target.z, -c * h, -plan.depth / 2 + 0.16, plan.depth / 2 - 0.16); stop(target.y, v, 0.22, plan.height - 0.12);
    eye.real += (Math.max(0, free) - eye.real) * Math.min(1, dt * (free < eye.real ? 24 : 5));
    place.set(target.x - s * h * eye.real, target.y + v * eye.real, target.z - c * h * eye.real);
    // very close to the head it looks through the person's eyes
    group.visible = on && eye.real > 0.55;
  }

  return {
    group, guest, eye, stick,
    get on() { return on; },
    /** From 0, the view from outside, to 1. */
    get flight() { return flight; },
    /** @param {import('./layout.js').Plan} next @param {ReturnType<typeof import('./cast.js').createCast>} stage */
    setPlace(next, stage) { plan = next; cast = stage; if (on) { cast.setGuest(guest); clear(guest); } },
    /** Steps into the office, or out of it. @param {boolean} next */
    go(next) {
      if (next === on) return;
      on = next; keys.clear(); way = null; speed = 0; stick.x = stick.y = 0;
      if (on) {
        Object.assign(guest, { x: plan.pad.x - 0.9, z: plan.pad.z, turn: plan.pad.turn, walking: false }); clear(guest);
        Object.assign(eye, { turn: guest.turn, tilt: 0.20, far: 2.7, real: 2.7 }); cast.setGuest(guest);
      } else { cast.setGuest(null); near = null; onNear(null); }
    },
    /** @param {number} dx @param {number} dy */
    drag(dx, dy) { eye.turn -= dx * 0.0050; eye.tilt = between(eye.tilt + dy * 0.0042, -0.55, 1.15); idle = 0; },
    /** @param {number} factor */
    zoom(factor) { eye.far = between(eye.far / factor, 0.3, 4.6); if (eye.far < 0.75) eye.far = factor > 1 ? 0 : 0.9; },
    /** @param {string} code the key's place on the keyboard @param {boolean} down @returns {boolean} whether it means something here */
    key(code, down) {
      if (!/^(Key[WASDQE]|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(code) || code === 'KeyE' || code === 'KeyQ') return false;
      if (down) { keys.add(code); if (!code.startsWith('Shift')) way = null; } else keys.delete(code);
      return true;
    },
    letGo() { keys.clear(); stick.x = stick.y = 0; },
    /** Walks to a place by itself. @param {{x:number,z:number}} spot */
    walkTo(spot) { const found = smoothWay(cast.stage.paths.find(guest, clear({ ...spot }))); way = found.total > 0.15 ? found : null; far = 0; },
    get near() { return near; },

    /** Moves the person and then the camera. @param {number} dt */
    step(dt) {
      flight = between(flight + (on ? dt : -dt) / FLIGHT, 0, 1);
      if (!on && flight === 0) { group.visible = false; NEAR.value = 0; return false; }
      const held = (/** @type {string[]} */ ...codes) => (codes.some(code => keys.has(code)) ? 1 : 0);
      eye.turn += (held('ArrowLeft') - held('ArrowRight')) * 2.1 * dt; idle += dt;
      const ahead = held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown') - stick.y, side = held('KeyD') - held('KeyA') + stick.x, push = Math.min(1, Math.hypot(ahead, side));
      let wish = 0, turn = guest.turn;
      if (push > 0.08) { way = null; turn = eye.turn - Math.atan2(side, ahead); wish = push * (held('ShiftLeft', 'ShiftRight') || Math.hypot(stick.x, stick.y) > 0.92 ? RUN : WALK); }
      else if (way) {
        const left = way.total - far, next = way.at(far + 0.22);
        if (left < 0.06) way = null; else { wish = Math.min(way.total > 5 ? RUN : WALK, Math.sqrt(2 * 2.4 * left)); turn = Math.atan2(next.x - guest.x, next.z - guest.z); }
      }
      speed += between(wish - speed, -9 * dt, 6 * dt);
      if (wish > 0) guest.turn += around(turn - guest.turn) * Math.min(1, dt * 11);
      guest.walking = speed > 0.12;
      if (guest.walking) {
        const x = guest.x, z = guest.z;
        if (way) { far += speed * dt; const at = way.at(far); guest.x = at.x; guest.z = at.z; } else { guest.x += Math.sin(guest.turn) * speed * dt; guest.z += Math.cos(guest.turn) * speed * dt; }
        clear(guest);
        const real = Math.hypot(guest.x - x, guest.z - z) / Math.max(1e-4, dt);
        if (real < speed * 0.4) { speed = Math.max(0.4, real); if (way && real < 0.05) way = null; }
        // without a hand on the view, it comes around behind the person
        if (idle > 0.9) eye.turn += around(guest.turn - eye.turn) * Math.min(1, dt * 1.5) * (Math.abs(around(guest.turn - eye.turn)) > 2.6 ? 0 : 1);
      }
      const run = between((speed - 1.75) / 0.7, 0, 1), walk = between(speed / 0.45, 0, 1);
      gaits.stand.setEffectiveWeight(1 - walk); gaits.walk.setEffectiveWeight(walk * (1 - run)); gaits.jog.setEffectiveWeight(walk * run);
      gaits.walk.timeScale = Math.max(0.5, speed / PACE.walk); gaits.jog.timeScale = Math.max(0.6, speed / PACE.jog);
      mixer.update(dt); blink -= dt; if (blink < -0.13) blink = 2.2 + (guest.x * 7 % 1 + 1) % 1 * 2;
      person.setFace(blink < 0 ? 0 : 1, 0, 0); person.turnHead(guest.walking ? 0 : between(around(eye.turn - guest.turn), -0.9, 0.9));
      group.position.set(guest.x, 0, guest.z); group.rotation.y = guest.turn;
      follow(dt);
      if (on) {
        let best = null, least = 1.9;
        for (const [id, actor] of cast.actors) { const dx = actor.x - guest.x, dz = actor.z - guest.z, away = Math.hypot(dx, dz); if (away < least && (dx * Math.sin(eye.turn) + dz * Math.cos(eye.turn)) / away > 0.15) { least = away; best = id; } }
        if (best !== near) { near = best; onNear(near); }
      }
      // on the way in or out, the camera flies from one view to the other
      const k = ease(flight);
      from.copy(camera.position); was.copy(camera.quaternion);
      const fov = camera.fov;
      camera.position.copy(place); camera.lookAt(place.x + Math.sin(eye.turn) * Math.cos(eye.tilt), place.y - Math.sin(eye.tilt), place.z + Math.cos(eye.turn) * Math.cos(eye.tilt));
      to.copy(camera.quaternion);
      camera.position.lerpVectors(from, place, k); camera.quaternion.slerpQuaternions(was, to, k);
      camera.fov = fov + (FOV - fov) * k; camera.near = 0.06 + (camera.near - 0.06) * (1 - k);
      if (camera.view) { camera.view.offsetX *= 1 - k; camera.view.offsetY *= 1 - k; }
      camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      NEAR.value = k > 0.99 ? Math.min(1.15, eye.real * 0.42) : 0;
      return true;
    },
    dispose() { person.dispose(); },
  };
}
