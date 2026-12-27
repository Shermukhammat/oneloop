import assert from 'node:assert/strict';
import test from 'node:test';
import { before } from '../../../../src/features/office/actor.js';
import { boardSpot, planOffice, roomAt } from '../../../../src/features/office/layout.js';
import { createPaths, smoothWay } from '../../../../src/features/office/paths.js';
import { apart, model, within } from './floor.js';

/** People besides the lead in each team: one person alone, small and full teams, one row of rooms and two. */
const OFFICES = [[0], [3], [11], [3, 1], [11, 2, 7], [3, 1, 2, 4], [2, 5, 8, 11, 1, 3, 7], [11, 11, 11, 11, 11, 11, 11, 11]];
const each = (/** @type {(plan:ReturnType<typeof planOffice>, teams:number[], name:string) => void} */ check) => { for (const teams of OFFICES) check(planOffice(teams), teams, `teams of ${teams.map(workers => workers + 1).join(', ')}`); };

test('rooms and corridors fill the floor and never overlap', () => {
  each((plan, _, name) => {
    const parts = [...plan.rooms.map(room => room.rect), ...plan.corridors];
    assert.ok(Math.abs(parts.reduce((sum, part) => sum + (part.x1 - part.x0) * (part.z1 - part.z0), 0) - plan.width * plan.depth) < 0.01, name);
    parts.forEach((a, i) => parts.slice(i + 1).forEach(b => assert.ok(Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) < 0.01 || Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) < 0.01, name)));
    for (const kind of ['meeting', 'kitchen', 'lounge', 'games']) assert.equal(plan.rooms.filter(room => room.kind === kind).length, 1, `${name}: ${kind}`);
  });
});

test('every team has a room with a desk for each of its people, the lead’s first', () => {
  each((plan, teams, name) => teams.forEach((workers, team) => {
    const { first, count, sign, board } = plan.teams[team], own = plan.seats.slice(first, first + count), rect = plan.rooms.find(room => room.team === team)?.rect;
    assert.ok(rect && own.length > workers, `${name}: enough desks`);
    assert.deepEqual(own.map(seat => seat.lead), own.map((_, i) => i === 0), name);
    for (const seat of own) for (const spot of [seat, seat.visit]) assert.equal(roomAt(plan, spot.x, spot.z)?.team, team, `${name}: a desk in its own room`);
    assert.ok(Math.abs(sign.x - board.x) >= (sign.width + board.width) / 2, `${name}: the name and the task wall hang beside each other`);
    for (const hung of [sign, board]) assert.ok(hung.x - hung.width / 2 >= rect.x0 && hung.x + hung.width / 2 <= rect.x1, `${name}: they fit on the wall`);
  }));
});

test('people reach every desk, wall and break place without walking through anything', () => {
  each((plan, teams, name) => {
    const paths = createPaths(plan), places = [
      ...plan.seats.flatMap(seat => [before(seat), seat.visit]), ...Object.values(plan.breaks).flat().map(spot => ('reach' in spot ? before(spot) : spot)),
      ...teams.flatMap((_, team) => [0, 1, 2, 3].map(column => boardSpot(plan, team, column))),
    ];
    for (const spot of places) {
      const way = smoothWay(paths.find(plan.pad, spot));
      for (let far = 0; far <= way.total; far += 0.12) {
        const at = way.at(far), wall = plan.blocks.find(block => within(at, block, 0.04));
        assert.equal(wall, undefined, `${name}: the way to ${spot.x.toFixed(1)}, ${spot.z.toFixed(1)}`);
      }
      assert.ok(apart(way.at(way.total), spot) < 1e-6, `${name}: it ends there`);
    }
  });
});

test('every piece of furniture on the plan is in the model', () => {
  const { meshes } = model('office'), names = [...meshes.keys()];
  each((plan, _, name) => { for (const piece of plan.pieces) assert.ok(names.some(mesh => mesh === piece.name || mesh.startsWith(`${piece.name}.`)), `${name}: ${piece.name}`); });
});
