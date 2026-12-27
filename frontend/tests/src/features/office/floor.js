// The 3D office without a screen, for the tests: a floor plan with people who walk, sit and talk on it.

import { readFileSync } from 'node:fs';
import { createCast } from '../../../../src/features/office/cast.js';
import { readModel } from '../../../../src/features/office/glb.js';
import { planOffice } from '../../../../src/features/office/layout.js';
import { BoxGeometry, MeshBasicMaterial } from '../../../../src/features/office/three.js';

/** @param {string} name */
export function model(name) {
  const file = readFileSync(new URL(`../../../../models/${name}.glb`, import.meta.url));
  return readModel(/** @type {ArrayBuffer} */ (file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)));
}

/** Whether a point is inside a piece of furniture or a wall, or closer to it than `margin`. */
export function within(/** @type {{x:number,z:number}} */ point, /** @type {import('../../../../src/features/office/layout.js').Block} */ block, margin = -0.01) {
  const c = Math.cos(block.turn ?? 0), s = Math.sin(block.turn ?? 0), dx = point.x - block.x, dz = point.z - block.z;
  return Math.abs(c * dx - s * dz) < block.w / 2 + margin && Math.abs(s * dx + c * dz) < block.d / 2 + margin;
}

export const apart = (/** @type {{x:number,z:number}} */ a, /** @type {{x:number,z:number}} */ b) => Math.hypot(a.x - b.x, a.z - b.z);
export const FRAME = 1 / 20;

/**
 * An office where everybody sits at their desk: team `t1` with people `1/0`, `1/1` and so on, `1/0` being its lead.
 * @param {number[]} sizes how many people work in each team besides its lead
 * @param {{doing?:import('../../../../src/features/office/actor.js').Doing,calm?:boolean}} [options]
 */
export function openFloor(sizes, { doing = 'write', calm = false } = {}) {
  const plan = planOffice(sizes), teams = sizes.map((_, i) => `t${i + 1}`);
  /** What every wall shows. @type {import('../../../../src/features/office/cast.js').WallTask[][]} */
  const walls = teams.map(() => []);
  const chairs = new Map();
  const cast = createCast({
    plan, teams, people: model('people'), calm, eager: true, propMaterial: new MeshBasicMaterial(), propGeometry: () => new BoxGeometry(0.1, 0.1, 0.1),
    room: { turnChair: (/** @type {number} */ chair, /** @type {number} */ turn) => chairs.set(chair, turn), setScreen() {}, play() {} }, onGlow() {}, drawBoard(team, tasks) { walls[team] = tasks; },
  });
  /** @type {import('../../../../src/features/office/cast.js').Member[]} */
  const members = sizes.flatMap((workers, team) => Array.from({ length: workers + 1 }, (_, seat) => ({ id: `${team + 1}/${seat}`, name: `Agent ${team + 1}/${seat}`, team: teams[team], seat, lead: seat === 0, color: '#4f8fe0', look: { hair: 'bob' }, doing })));
  cast.setTeam(members, true);
  return {
    plan, cast, walls, chairs, members,
    person(/** @type {string} */ id) { const actor = cast.actors.get(id); if (!actor) throw new Error(`Nobody is called ${id}`); return actor; },
    /** Lets `seconds` pass, or fewer when `until` says so. Answers how many. @param {number} seconds @param {() => unknown} [until] @param {() => void} [each] looks after every frame */
    pass(seconds, until = () => false, each = () => {}) {
      let time = 0;
      for (; time < seconds && !until(); time += FRAME) { cast.update(FRAME); each(); }
      return time;
    },
  };
}
