import assert from 'node:assert/strict';
import test from 'node:test';
import { roomAt } from '../../../../src/features/office/layout.js';
import { PerspectiveCamera } from '../../../../src/features/office/three.js';
import { createView } from '../../../../src/features/office/view.js';
import { createWalk } from '../../../../src/features/office/walk.js';
import { FRAME, apart, model, openFloor, within } from './floor.js';

/** An office with somebody from outside in its corridor. */
function enter(/** @type {number[]} */ sizes = [3, 3]) {
  const floor = openFloor(sizes), camera = new PerspectiveCamera(), near = /** @type {(string|null)[]} */ ([]);
  const walk = createWalk({ people: model('people'), look: {}, camera, onNear: id => near.push(id) });
  walk.setPlace(floor.plan, floor.cast); walk.go(true);
  return {
    ...floor, walk, camera, near,
    /** @param {number} seconds @param {() => void} [each] */
    go(seconds, each = () => {}) { for (let time = 0; time < seconds; time += FRAME) { walk.step(FRAME); each(); } },
  };
}

test('the walk starts in the corridor and the keys move along with the view', () => {
  const { plan, walk, go } = enter(), { guest, eye } = walk;
  assert.equal(roomAt(plan, guest.x, guest.z), null, 'a corridor belongs to no room');
  const x = guest.x;
  assert.equal(walk.key('KeyW', true), true); go(2);
  assert.ok(guest.x < x - 1.5 && guest.walking, 'forwards is where the view looks');
  walk.key('ShiftLeft', true); const slow = guest.x; go(1);
  assert.ok(slow - guest.x > 2, 'Shift runs');
  walk.key('KeyW', false); walk.key('ShiftLeft', false); go(1);
  assert.equal(guest.walking, false);
  const turn = eye.turn; walk.key('ArrowLeft', true); go(0.5); walk.key('ArrowLeft', false);
  assert.ok(eye.turn > turn + 0.5, 'the arrows look around');
  assert.equal(walk.key('KeyE', true), false); assert.equal(walk.key('Digit1', true), false, 'other keys mean nothing here');
});

test('walls and furniture stop the walk, whatever way it goes', () => {
  const { plan, walk, go } = enter(), { guest, eye } = walk;
  walk.key('KeyW', true); walk.key('ShiftLeft', true);
  const rooms = new Set();
  for (let leg = 0; leg < 40; leg++) {
    eye.turn = leg * 2.4;
    go(1.5, () => {
      assert.equal(plan.blocks.find(block => within(guest, block)), undefined, `at ${guest.x}, ${guest.z}`);
      assert.ok(Math.abs(guest.x) < plan.width / 2 && Math.abs(guest.z) < plan.depth / 2);
      rooms.add(roomAt(plan, guest.x, guest.z)?.kind ?? 'corridor');
    });
  }
  assert.ok(rooms.size > 1, `it comes through a door: ${[...rooms]}`);
});

test('a tap on the floor walks there by itself, through the doors', () => {
  const { plan, walk, go } = enter(), { guest } = walk, room = plan.rooms.find(item => item.kind === 'games');
  assert.ok(room);
  const spot = plan.breaks.arcade[0];
  walk.walkTo(spot); go(20);
  assert.ok(apart(guest, spot) < 0.3 && roomAt(plan, guest.x, guest.z) === room);
});

test('whoever stands close by can be spoken to', () => {
  const { walk, near, person, go } = enter(), host = person('1/0');
  walk.walkTo(host.seat.visit); go(20);
  walk.eye.turn = Math.atan2(host.x - walk.guest.x, host.z - walk.guest.z); go(0.2);
  assert.equal(walk.near, '1/0'); assert.equal(near.at(-1), '1/0');
  walk.go(false);
  assert.equal(near.at(-1), null); assert.equal(walk.on, false);
});

test('the camera flies in and out again and never leaves the building', () => {
  const { plan, walk, camera, go } = enter(), view = createView(camera);
  view.setSize(plan); view.setPage(1200, 700, { top: 0, right: 0, bottom: 0, left: 0 });
  const flown = (/** @type {number} */ seconds) => { for (let time = 0; time < seconds; time += FRAME) { view.step(FRAME); walk.step(FRAME); } return camera.position; };
  assert.ok(flown(0.2).y > plan.height, 'it starts high above the office');
  flown(1.5); walk.key('KeyW', true);
  for (let leg = 0; leg < 12; leg++) { walk.eye.turn = leg; const { x, y, z } = flown(1); assert.ok(Math.abs(x) < plan.width / 2 && Math.abs(z) < plan.depth / 2 && y > 0 && y < plan.height, `${x}, ${y}, ${z}`); }
  walk.go(false); go(0);
  assert.ok(flown(2).y > plan.height);
  assert.equal(walk.step(FRAME), false, 'and nothing is left to do');
});
