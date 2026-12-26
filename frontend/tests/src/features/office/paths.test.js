import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaths, smoothWay } from '../../../../src/features/office/paths.js';
import { apart } from './floor.js';

/** A room of 6 by 4 metres with a wall across it; the only door is at its near end. */
const room = { width: 6, depth: 4, blocks: [{ x: 0, z: -0.5, w: 0.1, d: 3 }] };
const length = (/** @type {{x:number,z:number}[]} */ way) => way.slice(1).reduce((sum, point, i) => sum + apart(point, way[i]), 0);

test('a way goes around a wall and keeps its distance to it', () => {
  const from = { x: -2, z: -1 }, to = { x: 2, z: -1 }, way = createPaths(room).find(from, to);
  assert.deepEqual([way[0], way.at(-1)], [from, to]);
  assert.ok(length(way) > 5.5, 'not through the wall');
  assert.ok(Math.max(...way.map(point => point.z)) > 1.15, 'through the door');
  assert.equal(createPaths(room).find(from, { x: -2, z: 1 }).length, 2, 'straight where nothing is in between');
});

test('a way goes around people who stand in it', () => {
  const paths = createPaths({ width: 6, depth: 4, blocks: [] }), from = { x: -2, z: 0 }, to = { x: 2, z: 0 }, standing = { x: 0, z: 0 };
  const least = (/** @type {{x:number,z:number}[]} */ way) => { const smooth = smoothWay(way); let near = Infinity; for (let far = 0; far < smooth.total; far += 0.05) near = Math.min(near, apart(smooth.at(far), standing)); return near; };
  assert.ok(least(paths.find(from, to)) < 0.05);
  assert.ok(least(paths.find(from, to, [standing])) > 0.4);
  assert.ok(least(paths.find(from, to)) < 0.05, 'and no longer when they are gone');
});

test('a place nobody can get to is reached in a straight line rather than never', () => {
  const closed = { width: 6, depth: 4, blocks: [{ x: 0, z: 0, w: 0.1, d: 4 }] };
  assert.deepEqual(createPaths(closed).find({ x: -2, z: 0 }, { x: 2, z: 0 }), [{ x: -2, z: 0 }, { x: 2, z: 0 }]);
});

test('open tells where a person fits', () => {
  const { open } = createPaths(room);
  assert.deepEqual([open(-1, 0), open(0, 0), open(-0.15, 0), open(0, 1.5), open(-2.95, 0)], [true, false, false, true, false]);
});

test('a smooth way starts and ends where it should and looks ahead', () => {
  const way = smoothWay([{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 2 }]);
  assert.ok(way.total > 3.5 && way.total < 4, 'the corner is rounded');
  assert.deepEqual([way.at(-1).x, way.at(-1).z, way.at(99).x, way.at(99).z], [0, 0, 2, 2]);
  assert.equal(way.at(0.5).turn, Math.PI / 2); assert.equal(way.at(way.total - 0.1).turn, 0);
  const middle = way.at(way.total / 2);
  assert.ok(middle.x < 2 && middle.z > 0, 'inside the corner');
});
