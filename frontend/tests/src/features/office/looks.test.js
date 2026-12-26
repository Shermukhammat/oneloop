import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ACCENTS, COLORS, HAIRS, HAIR_COLORS, HAIR_COLOR_NAMES, SKINS, TOPS, anyLook, initials, letter, lookOf, newLook, onColor } from '../../../../src/features/office/looks.js';
import { KINDS, LIMITS, MODELS } from '../../../../src/features/office/model.js';

const server = name => readFileSync(new URL(`../../../../../src/office/${name}.rs`, import.meta.url), 'utf8');

test('the page and the server agree on the choices and the limits', () => {
  const team = server('team'), number = name => Number(new RegExp(`const ${name}: usize = ([\\d_]+);`).exec(team)?.[1].replaceAll('_', ''));
  assert.deepEqual({ teams: number('TEAMS_MAX'), agents: number('AGENTS_MAX'), name: number('AGENT_NAME_MAX'), role: number('ROLE_MAX'), brief: number('BRIEF_MAX') }, { teams: LIMITS.teams, agents: LIMITS.agents, name: LIMITS.name, role: LIMITS.role, brief: LIMITS.brief });
  assert.match(server('orders'), /const MESSAGE_MAX: usize = 4_000;/); assert.equal(LIMITS.message, 4000);
  assert.deepEqual([.../const COLORS: \[&str; 8\] = \[([^\]]*)\]/.exec(team)[1].matchAll(/"(#[0-9a-f]{6})"/g)].map(match => match[1]), COLORS.slice(0, 8).map(({ value }) => value));
});

test('new agents get looks of their own, and a look by chance is always one the editor can show', () => {
  const looks = Array.from({ length: 12 }, (_, count) => newLook(count));
  assert.equal(new Set(looks.map(({ look }) => JSON.stringify(look))).size, 12);
  assert.equal(new Set(looks.slice(0, 8).map(({ color }) => color)).size, 8);
  let seed = 7;
  const random = () => (seed = seed * 16_807 % 2_147_483_647) / 2_147_483_647, has = (list, value) => list.some(item => item.value === value);
  for (let i = 0; i < 300; i++) {
    const look = anyLook(random);
    assert.ok(has(HAIRS, look.hair) && has(TOPS, look.top) && SKINS.includes(look.skin) && HAIR_COLORS.includes(look.hairColor), JSON.stringify(look));
    assert.ok(!look.beard || !['bob', 'long', 'bun', 'pony', 'scarf'].includes(look.hair));
  }
});

test('an agent without a look always gets the same one, in their colour', () => {
  const agent = { id: '01a2', color: '#c2608f', look: {} };
  assert.deepEqual(lookOf(agent), lookOf({ ...agent }));
  assert.equal(lookOf(agent).topColor, '#c2608f');
  assert.deepEqual(lookOf({ ...agent, look: { hair: 'bun', topColor: '#111111' } }), { topColor: '#111111', hair: 'bun' });
});

test('names have letters and choices have names', () => {
  assert.deepEqual(['Robin', 'mary ann lee', '  Ōnuki  ', '', '👩‍🚀 crew'].map(initials), ['R', 'ML', 'Ō', '', '👩C']);
  assert.equal(letter('aurora shop'), 'A');
  assert.equal(HAIR_COLOR_NAMES.length, HAIR_COLORS.length);
  for (const list of [HAIRS, TOPS, COLORS, ACCENTS, KINDS, MODELS]) assert.equal(new Set(list.map(({ value }) => value)).size, list.length);
  for (const { value } of [...COLORS, ...ACCENTS]) assert.match(value, /^#[0-9a-f]{6}$/);
  assert.deepEqual(['#ffffff', '#000000', '#e2a33b', '#4f8fe0'].map(onColor), ['#1f2329', '#ffffff', '#1f2329', '#ffffff']);
});
