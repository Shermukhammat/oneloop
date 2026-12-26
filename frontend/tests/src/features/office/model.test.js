import assert from 'node:assert/strict';
import test from 'node:test';
import {
  QUIET, ago, chatState, greeting, headcount, kindOf, lasting, officeState, orderNote, plainText, seatAgents, speakers, taskOf, tokenText,
} from '../../../../src/features/office/model.js';
import { live, office } from './office.js';

test('a role says what kind of work an agent does, and the first agent leads', () => {
  for (const [role, kind] of [
    ['Project manager', 'lead'], ['Team lead', 'lead'], ['QA engineer', 'testing'], ['UI designer', 'design'], ['Flutter developer', 'mobile'], ['Back-end developer', 'backend'],
    ['API and database', 'backend'], ['React developer', 'frontend'], ['Content writer', 'writing'], ['Accountant', 'other'], ['', 'other'],
  ]) assert.equal(kindOf(role), kind, role);
  assert.equal(kindOf('Designer', true), 'lead');
});

test('everybody keeps their desk when others come and go, and a lead has the first one', () => {
  const { agents } = office(), seats = seatAgents(agents);
  assert.deepEqual([...seats], [['a1', 0], ['a2', 1], ['a3', 2], ['a4', 0], ['a5', 1]]);
  const later = seatAgents([agents[0], agents[2], { ...agents[1], id: 'a9' }, { ...agents[1], id: 'a10' }], seats);
  assert.equal(later.get('a3'), 2, 'who stays keeps the desk');
  assert.deepEqual([later.get('a9'), later.get('a10')], [1, 3], 'who comes takes the first free one');
  assert.equal(seatAgents([{ ...agents[1], lead: true }], seats).get('a2'), 0, 'a new lead moves to the first desk');
});

test('an agent works on the task of their step, else on theirs in progress', () => {
  const own = office(), [robin, mina, theo] = own.agents;
  assert.equal(taskOf(own, live(), mina)?.id, 'k2');
  assert.equal(taskOf(own, QUIET, mina)?.id, 'k2', 'the one in progress');
  assert.equal(taskOf(own, QUIET, theo), undefined, 'a task in review waits for the lead');
  assert.equal(taskOf(office({ tasks: [{ ...own.tasks[1], assigneeIds: ['a1'] }] }), QUIET, robin), undefined, 'a lead’s own step says it');
});

test('the 3D office gets the people, the colours and the tasks of the teams', () => {
  const own = office(), state = officeState({ name: 'Aurora Shop', office: own, live: live(), seats: seatAgents(own.agents), logo: null });
  assert.deepEqual(state.brand, { name: 'Aurora Shop', accent: '#4c8f7a', logo: null });
  assert.deepEqual(state.teams, [{ id: 't1', name: 'Product' }, { id: 't2', name: 'Marketing', accent: '#d8574f' }], 'the first room has the office’s colour, the second its lead’s');
  assert.deepEqual(state.people.map(({ id, seat, doing, about }) => [id, seat, doing, about]), [['a1', 0, 'read', 'plan.md'], ['a2', 1, 'write', 'Page.jsx'], ['a3', 2, 'idle', ''], ['a4', 0, 'idle', ''], ['a5', 1, 'idle', '']]);
  assert.deepEqual(state.people[1].look, { topColor: '#4f8fe0', hair: 'bob' });
  assert.deepEqual(state.tasks.map(({ id, team, agent, by }) => [id, team, agent, by]), [['k1', 't1', 'a3', 'a3'], ['k2', 't1', 'a2', null], ['k3', 't1', null, 'a1']], 'a person’s own task stays on the Board');
  assert.ok(officeState({ name: '', office: own, live: QUIET, seats: new Map(), logo: null }).tasks.every(task => task.by === null), 'without a chat, cards move by themselves');
});

test('the header counts the agents and those who work', () => {
  assert.equal(headcount(office(), live()), '5 agents, 2 working');
  assert.equal(headcount(office({ agents: office().agents.slice(0, 1) }), QUIET), '1 agent');
});

test('a team shows how the Claude Code that leads it is doing', () => {
  const [product, marketing] = office().teams, state = (team, now, me = 'u1') => { const { state: name, tip } = chatState({ people: {}, teams: now ? { [team.id]: now } : {} }, team, me); return [name, tip]; };
  assert.deepEqual(state(marketing), ['off', 'No Claude Code leads this team now']);
  assert.deepEqual(state(product, { busy: true, listening: false }), ['work', 'Your Claude Code leads this team']);
  assert.deepEqual(state(product, { busy: false, listening: true }, 'u2'), ['ready', 'Dana’s Claude Code waits for orders']);
  assert.equal(state(product)[0], 'asleep');
});

test('the order box says what an order waits for', () => {
  const note = (changes = {}, options = {}) => orderNote({ office: office(changes), live: live(), me: 'u1', teamId: 't1', ...options });
  assert.equal(note(), null, 'nothing when the lead takes it at once');
  assert.deepEqual(note({ connections: [] }), { text: 'Orders wait until your Claude Code is connected.', connect: true });
  assert.equal(note({ connections: [{ ...office().connections[0], setupExpiresAt: 2000 }] })?.connect, true, 'a command that nobody ran is not a connection');
  assert.match(note({}, { teamId: 't2' })?.text ?? '', /^Type \/office/);
  assert.match(note({ connections: [{ ...office().connections[0], personId: 'u2' }] }, { me: 'u2' })?.text ?? '', /^Dana’s Claude Code leads this team now/);
  assert.match(note({}, { live: QUIET })?.text ?? '', /closed or asleep/);
  assert.equal(note({}, { agent: office().agents[1] })?.text, 'Robin passes it on to Mina.');
  assert.equal(note({}, { agent: office().agents[0] }), null);
});

test('an agent answers with what they do', () => {
  const [robin, mina] = office().agents, act = doing => ({ doing, about: 'Page.jsx', taskId: null, since: 0 });
  assert.equal(greeting(mina, act('write'), office().tasks[1]), 'Writing Page.jsx for “Build the pricing page”.');
  assert.equal(greeting(robin, act('read'), undefined), 'Reading Page.jsx. What do you need?');
  assert.equal(greeting(mina, act('idle'), undefined), 'I am free. Do you have something for me?');
  assert.equal(greeting(mina, act('ask'), undefined), 'I need your answer in Claude Code.');
});

test('messages show as plain text with who said them to whom', () => {
  assert.equal(plainText('## Done\n\n- **Pricing** page is at `/pricing`\n- see [the docs](https://example.com)\n\n```js\nrun()\n```\n| a | b |\n|---|---|'), 'Done\nPricing page is at /pricing\nsee the docs\nrun()\n| a | b |');
  assert.equal(plainText('2 * 3 * 4 and a_b_c'), '2 * 3 * 4 and a_b_c', 'what only looks like Markdown stays');
  const own = office(), [order, talk] = own.messages;
  assert.deepEqual(speakers(own, order, 'u1'), { from: 'You', to: 'Robin' });
  assert.deepEqual(speakers(own, { ...order, agentId: 'a2' }, 'u2'), { from: 'Dana', to: 'Mina' });
  assert.deepEqual(speakers(own, talk, 'u1'), { from: 'Robin', to: 'Kim' });
  assert.deepEqual(speakers(own, { ...talk, kind: 'answer', teamId: 't1' }, 'u1'), { from: 'Robin', to: '' });
});

test('counts and times read well at every size', () => {
  assert.deepEqual([0, 999, 1000, 81_240, 99_950, 999_499, 999_500, 12_300_000].map(tokenText), ['0', '999', '1k', '81.2k', '100k', '999k', '1M', '12.3M']);
  assert.deepEqual([20, 60, 3540, 3600, 5400, 36_000, 200_000].map(lasting), ['less than a minute', '1 min', '59 min', '1 h', '1 h 30 min', '10 h', '2 days']);
  assert.deepEqual([5, 60, 3599, 3600, 172_800].map(ago), ['just now', '1m ago', '59m ago', '1h ago', '2d ago']);
});
