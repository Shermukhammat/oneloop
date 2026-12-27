import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { DOINGS, words } from '../../../../src/features/office/doing.js';

const { JSDOM, importModule } = createRequire(import.meta.url)('../../../support/dom.cjs');

/** Name tags of 90 by 24 pixels over the given people. */
function fixture(/** @type {{id:string,name:string,seat?:number,doing:import('../../../../src/features/office/actor.js').Doing,about?:string}[]} */ people) {
  const dom = new JSDOM('<div id="stage"></div>', { runScripts: 'outside-only' }), w = dom.window, picked = /** @type {string[]} */ ([]), timers = new Map();
  let measure = (/** @type {any} */ _) => {}, number = 0;
  Object.defineProperties(w.HTMLElement.prototype, { offsetWidth: { get: () => 90 }, offsetHeight: { get: () => 24 } });
  w.ResizeObserver = class { constructor(/** @type {any} */ run) { measure = run; } observe(/** @type {any} */ target) { measure([{ target }]); } unobserve() {} disconnect() {} };
  w.setTimeout = (/** @type {() => void} */ run) => { timers.set(++number, run); return number; }; w.clearTimeout = (/** @type {number} */ id) => timers.delete(id);
  const { createTags } = importModule(dom, 'src/features/office/tags.js'), tags = createTags(w.document.getElementById('stage'), { onPick: (/** @type {string} */ id) => picked.push(id) });
  tags.set(people); for (const target of tags.layer.children) measure([{ target }]);
  const box = (/** @type {string} */ name) => [...tags.layer.children].find(item => item.querySelector('.office-tag-name').textContent === name);
  /** Where the middle of a tag's lower edge is. */
  const place = (/** @type {string} */ name) => { const [, x, y] = /^translate\((.+)px, (.+)px\) translate\(-50%, -100%\)$/.exec(box(name).style.transform) ?? []; return { x: Number(x), y: Number(y) }; };
  return { tags, box, place, picked, timers };
}

test('every kind of work has words, with and without what it is about', () => {
  for (const [doing, { alone, about, icon }] of Object.entries(DOINGS)) assert.ok(alone && about && icon.includes('aria-hidden="true"'), doing);
  assert.equal(words('write', 'sign-in.rs'), 'Writing sign-in.rs'); assert.equal(words('write'), 'Writing'); assert.equal(words(/** @type {any} */ ('dance')), 'Free');
});

test('a tag says who it is and what they do, and can be picked', () => {
  const people = [{ id: 'a', name: 'Robin', doing: /** @type {const} */ ('plan') }, { id: 'b', name: 'Mina', doing: /** @type {const} */ ('ask'), about: 'which color' }], { tags, box, picked } = fixture(people);
  assert.equal(box('Mina').querySelector('.office-tag-line').textContent, 'Needs you: which color'); assert.equal(box('Mina').dataset.tone, 'ask');
  assert.equal(tags.layer.getAttribute('aria-hidden'), 'true', 'the list beside the office says the same to screen readers'); assert.equal(box('Mina').tabIndex, -1);
  box('Mina').click(); assert.deepEqual(picked, ['b']);
  tags.pick('b'); assert.ok(box('Mina').classList.contains('picked') && !box('Robin').classList.contains('picked'));
  tags.set([{ id: 'b', name: 'Mina', doing: 'write', about: '<b>.js' }]);
  assert.equal(box('Robin'), undefined); assert.equal(box('Mina').querySelector('.office-tag-line').textContent, 'Writing <b>.js');
});

test('somebody’s words stay over their head for a while', () => {
  const { tags, box, timers } = fixture([{ id: 'a', name: 'Robin', doing: 'talk' }]), said = () => box('Robin').querySelector('.office-tag-said');
  tags.say('a', 'The page is ready.'); tags.say('gone', 'Hello');
  assert.deepEqual([said().hidden, said().textContent], [false, 'The page is ready.']);
  tags.say('a', 'Take a look.'); assert.equal(timers.size, 1, 'the newer words start their time again');
  for (const run of timers.values()) run();
  assert.equal(said().hidden, true);
});

test('tags of people who stand close together never cover each other', () => {
  const { tags, box, place } = fixture(['Robin', 'Mina', 'Theo'].map((name, i) => ({ id: String(i), name, doing: /** @type {const} */ ('write') })));
  const heads = [{ id: '0', x: 200, y: 200, visible: true }, { id: '1', x: 230, y: 195, visible: true }, { id: '2', x: 600, y: 190, visible: true }];
  tags.follow(heads.map(head => ({ ...head })), 800, 1);
  assert.deepEqual(place('Robin'), { x: 200, y: 200 }, 'the closest one keeps their place');
  assert.ok(place('Mina').y <= place('Robin').y - 24, 'the one behind moves up'); assert.deepEqual(place('Theo'), { x: 600, y: 190 });
  tags.follow([{ ...heads[0], visible: false }], 800, 1); assert.equal(box('Robin').hidden, true);
});

test('a tag steps aside when that is shorter than the way up', () => {
  const { tags, box, place } = fixture(['Robin', 'Mina'].map((name, i) => ({ id: String(i), name, doing: /** @type {const} */ ('write') })));
  const follow = (/** @type {number} */ x) => tags.follow([{ id: '0', x: 200, y: 200, visible: true }, { id: '1', x, y: 190, visible: true }], 800, 1);
  follow(274); assert.deepEqual(place('Mina'), { x: 294.5, y: 190 }, 'beside the closer one'); assert.equal(box('Mina').style.getPropertyValue('--tail'), '-20px', 'still pointing at the head');
  follow(125); assert.deepEqual(place('Mina'), { x: 105.5, y: 190 }, 'on the other side too');
  follow(255); assert.deepEqual(place('Mina'), { x: 255, y: 171.5 }, 'too far to the side, so it goes up');
});

test('a name on the wall stays free of its lead’s tag', () => {
  const { tags, place } = fixture([{ id: '0', name: 'Robin', seat: 0, doing: 'plan' }, { id: '1', name: 'Mina', seat: 1, doing: 'write' }]);
  const sign = { x: 200, y: 180, wide: 160, high: 40 }, follow = (/** @type {string} */ id, /** @type {number} */ y, signs = [sign]) => { tags.follow([{ id, x: 200, y, visible: true }], 800, 1, signs); return place(id === '0' ? 'Robin' : 'Mina').y; };
  assert.equal(follow('0', 190), 135.5, 'above the name'); assert.equal(follow('0', 210), 210, 'below it when there is room');
  assert.equal(follow('0', 190, []), 190, 'nothing to keep free');
  assert.equal(follow('1', 190), 190, 'somebody who only passes by stays under their own tag'); assert.equal(follow('1', 150), 135.5, 'unless it is close');
  tags.say('0', 'The page is ready.'); assert.equal(follow('0', 190), 190, 'words said aloud stay with the one who says them');
});

test('a tag at the edge of the office stays inside while its point follows the head', () => {
  const { tags, box, place } = fixture([{ id: 'a', name: 'Robin', seat: 0, doing: 'talk' }]), tail = () => box('Robin').style.getPropertyValue('--tail');
  const at = (/** @type {number} */ x, /** @type {number} */ y) => { tags.follow([{ id: 'a', x, y, visible: true }], 400, 1); return place('Robin'); };
  assert.deepEqual([at(200, 100), tail()], [{ x: 200, y: 100 }, '']);
  assert.deepEqual([at(30, 100), tail()], [{ x: 51, y: 100 }, '-21px']); assert.deepEqual([at(380, 100), tail()], [{ x: 349, y: 100 }, '31px']);
  assert.deepEqual(at(200, 10), { x: 200, y: 30 }, 'also at the top');
  tags.follow([{ id: 'a', x: 200, y: 40, visible: true }], 400, 1, [{ x: 200, y: 60, wide: 160, high: 40 }]); assert.deepEqual(place('Robin'), { x: 200, y: 30 }, 'and when it has to go up');
  assert.deepEqual([at(5, 100), tail()], [{ x: 36, y: 100 }, '-31px'], 'its point never leaves its own edge');
  assert.deepEqual([at(200, 100), tail()], [{ x: 200, y: 100 }, '0px']);
});
