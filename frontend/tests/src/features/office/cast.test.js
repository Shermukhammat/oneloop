import assert from 'node:assert/strict';
import test from 'node:test';
import { MANNERS } from '../../../../src/features/office/actor.js';
import { boardSpot, roomAt } from '../../../../src/features/office/layout.js';
import { FRAME, apart, model, openFloor, within } from './floor.js';

const task = (/** @type {Partial<import('../../../../src/features/office/cast.js').WallTask>} */ changes = {}) => ({ id: 'k1', team: 't1', title: 'Pricing page', status: /** @type {const} */ ('in_progress'), agent: '1/1', by: '1/1', ...changes });
const atDesk = (/** @type {any} */ actor) => actor.place === 'seat' && actor.on === actor.seat;

test('the model has every movement that a person can make', () => {
  const clips = new Set(model('people').clips.map(clip => clip.name));
  for (const { clip } of Object.values(MANNERS)) assert.ok(clips.has(clip), clip);
  for (const clip of ['stand', 'walk', 'jog', 'sit', 'carry', 'pin', 'wave', 'cheer', 'stretch', 'coffee', 'talk', 'listen', 'discuss', 'arcade', 'rally', 'relax', 'play', 'nap']) assert.ok(clips.has(clip), clip);
});

test('a long day: nobody walks through furniture, shares a seat or gets stuck', () => {
  const { plan, cast, members, pass } = openFloor([3, 2, 4, 1], { doing: 'idle' });
  let dice = 5, tasks = /** @type {ReturnType<typeof task>[]} */ ([]), number = 0;
  const roll = () => (dice = (dice * 16807) % 2147483647) / 2147483647, pick = (/** @type {readonly any[]} */ list) => list[Math.floor(roll() * list.length)];
  const doings = /** @type {import('../../../../src/features/office/actor.js').Doing[]} */ (Object.keys(MANNERS)), seen = new Set();
  pass(600, undefined, () => {
    if (roll() < FRAME / 4) cast.actors.get(pick(members).id)?.setDoing(roll() < 0.6 ? 'idle' : pick(doings));
    if (roll() < FRAME / 15) cast.visit(pick(members).id, pick(members).id);
    if (roll() < FRAME / 60) cast.meet([pick(members).id, pick(members).id, pick(members).id]);
    if (roll() < FRAME / 8) {
      const own = pick(members), old = pick(tasks);
      tasks = old && roll() < 0.6 ? tasks.map(item => (item === old ? { ...item, status: pick(['planning', 'in_progress', 'in_review', 'done']) } : item)) : [...tasks.slice(-9), task({ id: `k${number++}`, team: own.team, by: own.id, status: pick(['planning', 'done']) })];
      cast.setBoard(tasks);
    }
    const all = [...cast.actors.values()];
    for (const [i, one] of all.entries()) {
      seen.add(one.playing || one.place);
      if (one.place === 'floor') assert.equal(plan.blocks.find(block => within(one, block)), undefined, `${one.member.id} at ${one.x}, ${one.z}`);
      for (const other of all.slice(i + 1)) assert.ok(!one.on || !other.on || apart(one.on, other.on) > 0.3, `${one.member.id} and ${other.member.id} on one seat`);
    }
  });
  for (const place of ['seat', 'floor', 'rest', 'tv', 'arcade0', 'arcade1']) assert.ok(seen.has(place), `somebody was at: ${place}`);
  // everybody gets work: the breaks end and every place is free again
  for (const actor of cast.actors.values()) actor.setDoing('write');
  pass(150, () => [...cast.actors.values()].every(actor => atDesk(actor) && !actor.jobs.length));
  for (const actor of cast.actors.values()) assert.ok(atDesk(actor), `${actor.member.id} is back at the desk`);
  for (const [kind, list] of Object.entries(plan.breaks)) for (const spot of list) assert.ok(cast.stage.claim(/** @type {any} */ (kind)), `${kind} at ${spot.x} is free`);
});

test('work calls people back to their desks', () => {
  const { cast, pass } = openFloor([3], { doing: 'idle' });
  pass(300, () => [...cast.actors.values()].every(actor => actor.place !== 'seat'));
  assert.ok([...cast.actors.values()].every(actor => actor.place !== 'seat'), 'all of them are on a break');
  for (const actor of cast.actors.values()) actor.setDoing('run');
  assert.ok(pass(40, () => [...cast.actors.values()].every(atDesk)) < 25);
  pass(2);
  for (const actor of cast.actors.values()) assert.deepEqual([actor.screen.kind, actor.weight(MANNERS.run.clip)], ['terminal', 1], 'and the screen and the body show what they do');
});

test('two who come from both ends of the corridor pass each other', () => {
  const { plan, person, pass } = openFloor([3, 3]), [hall] = plan.corridors, z = (hall.z0 + hall.z1) / 2, a = person('1/1'), b = person('2/1');
  let there = 0, least = Infinity;
  const walk = (/** @type {typeof a} */ who, /** @type {number} */ from) => who.give(function* () {
    yield* who.walkTo({ x: from, z, turn: from < 0 ? Math.PI / 2 : -Math.PI / 2 }); there++;
    while (there < 2) yield;
    yield* who.walkTo({ x: -from, z, turn: 0 }); there++;
  });
  walk(a, -4); walk(b, 4);
  pass(60, () => there >= 2);
  const seconds = pass(60, () => there >= 4, () => { least = Math.min(least, apart(a, b)); });
  assert.ok(least > 0.42, `they came as close as ${least.toFixed(2)} m`);
  assert.ok(seconds < 14, 'and nobody waited for the other');
});

test('a card moves on the wall when the person who moved it has pinned it', () => {
  const { plan, cast, walls, person, pass } = openFloor([3]);
  cast.setBoard([task()], true);
  assert.equal(walls[0][0].status, 'in_progress');
  cast.setBoard([task({ status: 'in_review' })]);
  assert.equal(walls[0][0].status, 'in_progress', 'not before');
  const spot = boardSpot(plan, 0, 2);
  assert.ok(pass(30, () => walls[0][0].status === 'in_review') < 25);
  assert.ok(apart(person('1/1'), spot) < 0.01, 'at the column of its new state');
  pass(30, () => atDesk(person('1/1')));
  assert.ok(atDesk(person('1/1')), 'and then goes on working');
});

test('cards that need no walk move at once', () => {
  const { cast, walls, person } = openFloor([3, 1]);
  cast.setBoard([task({ status: 'planning' }), task({ id: 'k2', by: null }), task({ id: 'k3', team: 't2', by: '2/1' })], true);
  cast.setBoard([task({ status: 'in_progress' }), task({ id: 'k2', by: null, status: 'done' }), task({ id: 'k3', team: 't2', by: 'gone', status: 'done' })]);
  assert.deepEqual(walls.map(wall => wall.map(item => [item.id, item.status])), [[['k1', 'in_progress'], ['k2', 'done']], [['k3', 'done']]], 'a start, a person’s own change and one by an agent who left');
  cast.setBoard([]);
  assert.deepEqual(walls, [[], []]);
  assert.equal(person('1/1').jobs.length, 0);
});

test('a wall is never more than half a minute late', () => {
  const { cast, walls, person, pass } = openFloor([3]);
  cast.setBoard([task()], true);
  person('1/1').give(function* () { yield* person('1/1').wait(200); });
  pass(1); cast.setBoard([task({ status: 'done' })]);
  pass(29); assert.equal(walls[0][0].status, 'in_progress');
  pass(2); assert.equal(walls[0][0].status, 'done', 'although its carrier is busy');
});

test('two people with cards for the same column stand there one after the other', () => {
  const { cast, walls, person, pass } = openFloor([3]), one = person('1/1'), two = person('1/2');
  cast.setBoard([task(), task({ id: 'k2', by: '1/2' })], true);
  cast.setBoard([task({ status: 'in_review' }), task({ id: 'k2', by: '1/2', status: 'in_review' })]);
  let least = Infinity;
  pass(60, () => walls[0].every(item => item.status === 'in_review'), () => { if (one.place === 'floor' && two.place === 'floor') least = Math.min(least, apart(one, two)); });
  assert.ok(walls[0].every(item => item.status === 'in_review'));
  assert.ok(least > 0.4, `they came as close as ${least.toFixed(2)} m`);
});

test('a visitor walks over to a desk, they talk there, and both go on working', () => {
  const { cast, person, pass } = openFloor([2, 2]), from = person('1/0'), to = person('2/0');
  let begun = false;
  assert.ok(cast.visit('1/0', '2/0', { onStart: () => { begun = true; } }));
  assert.equal(cast.visit('1/0', '1/0'), false, 'not to themselves'); assert.equal(cast.visit('1/0', 'gone'), false);
  assert.ok(pass(60, () => begun) < 40);
  assert.ok(apart(from, to.seat.visit) < 0.01 && atDesk(to), 'one stands beside the desk of the other');
  pass(1); assert.deepEqual([from.gaze, to.gaze], [to, from], 'they look at each other');
  pass(60, () => atDesk(from) && !to.jobs.length); pass(2);
  assert.ok(atDesk(from) && from.weight('type') === 1 && to.weight('type') === 1);
});

test('when the talk goes on, the two sit down in the meeting room', () => {
  const { plan, cast, person, pass } = openFloor([2, 2]), pair = [person('1/0'), person('2/0')], room = (/** @type {{x:number,z:number}} */ at) => roomAt(plan, at.x, at.z)?.kind;
  let begun = 0;
  cast.visit('1/0', '2/0', { onStart: () => { begun++; } });
  pass(60, () => begun === 1 && pair.every(atDesk) && pair.every(one => !one.gaze));
  cast.visit('2/0', '1/0', { onStart: () => { begun++; } });
  pass(60, () => begun === 2);
  assert.deepEqual(pair.map(one => [one.place, room(one)]), [['rest', 'meeting'], ['rest', 'meeting']]);
  assert.ok(apart(pair[0], pair[1]) > 0.6, 'each on their own chair');
  pass(60, () => pair.every(atDesk));
  assert.ok(pair.every(atDesk));
  pass(200); cast.visit('1/0', '2/0');
  pass(60, () => pair[0].place === 'floor'); pass(4);
  assert.notEqual(room(pair[1]), 'meeting', 'much later it is a new talk');
});

test('a meeting starts without somebody who never comes', () => {
  const { cast, person, pass } = openFloor([3]), all = ['1/0', '1/1', '1/2'].map(person);
  assert.equal(cast.meet(['1/0', '1/0']), false, 'nobody meets themselves');
  assert.ok(cast.meet(['1/0', '1/1', '1/2']));
  all[2].jobs.unshift(function* () { yield* all[2].wait(500); });
  pass(100, () => all.slice(0, 2).every(atDesk) && all[0].age > 40);
  assert.ok(all.slice(0, 2).every(atDesk), 'the others go back to work');
});

test('new people come in at the door and take their desk; those who are gone leave', () => {
  const { plan, cast, members, person, pass } = openFloor([3]), [lead, one, two] = members;
  cast.setTeam([lead, one]);
  assert.equal(cast.actors.size, 4, 'they are still on their way');
  pass(60, () => cast.actors.size === 2);
  assert.deepEqual([...cast.actors.keys()], ['1/0', '1/1']);
  cast.setTeam([lead, one, two]); pass(FRAME);
  const actor = person('1/2');
  assert.ok(apart(actor, plan.pad) < 0.01 && actor.solid < 0.1);
  pass(60, () => atDesk(actor));
  assert.ok(atDesk(actor) && actor.solid === 1);
  cast.setTeam([lead, one, { ...two, color: '#d8574f', look: { hair: 'bun' } }]);
  assert.ok(person('1/2') !== actor && atDesk(person('1/2')), 'a change of clothes shows at once');
});

test('for people who want less motion everybody stays seated and boards change at once', () => {
  const { cast, walls, person, members, pass } = openFloor([3], { calm: true, doing: 'idle' }), places = () => [...cast.actors.values()].map(actor => [actor.x, actor.z, actor.turn]), before = places();
  cast.setBoard([task()]); cast.setBoard([task({ status: 'done' })]);
  assert.equal(walls[0][0].status, 'done');
  assert.equal(cast.visit('1/0', '1/1'), false); assert.equal(cast.meet(['1/0', '1/1']), false);
  person('1/1').setDoing('write'); pass(30);
  assert.deepEqual(places(), before); assert.equal(person('1/1').weight('type'), 1); assert.equal(cast.moving, false);
  cast.setTeam(members.slice(0, 2)); assert.equal(cast.actors.size, 2, 'nobody walks out');
});

test('turning motion off in the middle of the day brings everybody to their desk', () => {
  const { plan, cast, pass } = openFloor([3], { doing: 'idle' });
  pass(200, () => cast.actors.size === 4 && [...cast.actors.values()].filter(actor => actor.place !== 'seat').length > 2);
  cast.setCalm(true);
  assert.ok([...cast.actors.values()].every(atDesk));
  cast.setCalm(false);
  for (const spot of plan.breaks.sofa) assert.ok(cast.stage.claim('sofa'), `the sofa at ${spot.x} is free`);
});

test('somebody who is spoken to turns to the guest and listens until they go', () => {
  const { cast, person, pass } = openFloor([3], { doing: 'idle' }), host = person('1/1'), guest = { x: host.x + 0.9, z: host.z, turn: 0, walking: false, height: 1.5 };
  const facing = () => Math.cos(host.turn - Math.atan2(guest.x - host.x, guest.z - host.z));
  const before = facing();
  cast.setGuest(guest); cast.attend('1/1'); pass(3);
  assert.ok(facing() > Math.max(0.4, before) && host.gaze === guest);
  guest.x += 4; pass(3);
  assert.equal(host.gaze, null); assert.ok(Math.abs(host.turn - host.seat.rest.turn) < 0.01 || host.place !== 'seat', 'and turns back');
  person('1/2').setDoing('write'); cast.attend('1/2'); pass(1);
  assert.ok(atDesk(person('1/2')), 'who is at work only looks up');
});
