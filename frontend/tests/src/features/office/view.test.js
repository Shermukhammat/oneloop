import assert from 'node:assert/strict';
import test from 'node:test';
import { planOffice } from '../../../../src/features/office/layout.js';
import { PerspectiveCamera, Vector3 } from '../../../../src/features/office/three.js';
import { createView } from '../../../../src/features/office/view.js';

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };

/** The view of an office on a page of the given size, and where its corners are on that page. */
function look(/** @type {number[]} */ teams, width = 1200, height = 700, padding = NONE) {
  const plan = planOffice(teams), camera = new PerspectiveCamera(), view = createView(camera);
  view.setSize(plan); view.setPage(width, height, padding); view.step(0, true);
  const at = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => { const point = new Vector3(x, y, z).project(camera); return { x: (point.x + 1) / 2 * width, y: (1 - point.y) / 2 * height }; };
  const corners = () => [-1, 1].flatMap(a => [-1, 1].map(b => at(a * plan.width / 2, 0, b * plan.depth / 2)));
  return { plan, camera, view, at, corners };
}

test('the whole office fits on the page from every side and beside what covers it', () => {
  for (const [width, height] of [[1400, 700], [390, 640], [800, 1200]]) {
    for (const padding of [NONE, { top: 60, right: 0, bottom: 90, left: 0 }, { top: 0, right: 120, bottom: 0, left: 0 }]) {
      const { view, corners } = look([3, 1], width, height, padding);
      for (let turn = 0; turn < 8; turn++) {
        view.goal.turn = turn * 0.8; view.step(0, true);
        for (const { x, y } of corners()) assert.ok(x > padding.left - 1 && x < width - padding.right + 1 && y > padding.top - 1 && y < height - padding.bottom + 1, `${width}x${height}, turn ${turn}: ${x.toFixed()}, ${y.toFixed()}`);
      }
    }
  }
});

test('dragging and keys turn the office all the way around, within limits above and below', () => {
  const { view } = look([3]), { goal } = view, turn = goal.turn;
  view.drag(-3000, 0, false); assert.ok(goal.turn - turn > 2 * Math.PI);
  view.drag(0, 9000, false); assert.ok(goal.rise <= 1.5); view.drag(0, -9000, false); assert.ok(goal.rise > 0, 'never from under the floor');
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-']) assert.equal(view.key(key), true, key);
  assert.equal(view.key('x'), false);
  view.zoom(99); assert.ok(goal.zoom < 10); view.zoom(0.0001); assert.ok(goal.zoom > 0.5);
});

test('it looks at one room or one person, and back at everything the short way', () => {
  const { plan, view, at } = look([3, 3]), { rect } = plan.rooms[1], middle = { x: (rect.x0 + rect.x1) / 2, z: (rect.z0 + rect.z1) / 2 };
  const wide = () => Math.abs(at(rect.x1, 0, rect.z1).x - at(rect.x0, 0, rect.z1).x), before = wide();
  view.look(rect); view.step(0, true);
  const seen = at(middle.x, 0.9, middle.z);
  assert.ok(Math.abs(seen.x - 600) < 60 && Math.abs(seen.y - 350) < 60, 'the room is in the middle'); assert.ok(wide() > before * 1.4, 'and closer');
  view.near(plan.seats[2]); view.step(0, true);
  assert.ok(Math.abs(at(plan.seats[2].x, 0.9, plan.seats[2].z).x - 600) < 5);
  view.drag(-4000, 0, false); view.step(0, true); const { turn } = view.eye;
  view.reset(); assert.ok(Math.abs(view.goal.turn - turn) <= Math.PI + 0.01);
  view.step(0, true); assert.ok(Math.abs(wide() - before) < 1);
});

test('dragging along the floor keeps the point under the pointer', () => {
  const { view, at } = look([3, 1]);
  view.zoom(2); view.step(0, true);
  const before = at(0, 0, 0);
  view.drag(80, 40, true); view.step(0, true);
  const after = at(0, 0, 0);
  assert.ok(Math.abs(after.x - before.x - 80) < 16 && Math.abs(after.y - before.y - 40) < 12, `${(after.x - before.x).toFixed()}, ${(after.y - before.y).toFixed()}`);
});
