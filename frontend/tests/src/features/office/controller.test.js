import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { settle } from '../../../support/helpers.cjs';
import { live, office } from './office.js';

const { JSDOM, importModule } = createRequire(import.meta.url)('../../../support/dom.cjs');
const own = value => JSON.parse(JSON.stringify(value));

/**
 * The office page in jsdom, with a scripted API, command runner, app shell and
 * live stream. A stand-in for the 3D office notes what it is told.
 */
function fixture({ page = { canManage: true, canOpen: false, office: office() }, scene = true, graphics = true, touch = false, system = 'Linux x86_64' } = {}) {
  const dom = new JSDOM('<header class="topbar"></header><main id="main"></main><div id="overlay-root"></div>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document, main = d.getElementById('main');
  w.matchMedia = query => ({ matches: touch && query.includes('coarse'), addEventListener() {} });
  Object.defineProperty(w.navigator, 'platform', { value: system });
  w.HTMLCanvasElement.prototype.getContext = () => (graphics ? {} : null);
  const state = { page, pages: {}, now: 1_000_000, requests: [], commands: [], toasts: [], menu: null, confirmation: null, fields: [], timers: [], sources: [], loads: 0, scenes: [], portraits: 0, unsaved: null, copied: [] };
  const listeners = new Set();
  const api = {
    serverNow: () => state.now,
    async request(path, options = {}) {
      state.requests.push(options.method ? `${options.method} ${path}` : path);
      if (state.failRequest) throw state.failRequest;
      if (options.method === 'POST') return { id: 'c9', command: 'curl -fsS http://localhost/api/office/setup/abc | sh', expiresAt: state.now / 1000 + 900 };
      return own(state.pages[path] ?? state.page);
    },
    async uploadOfficeLogo(id, file) { state.requests.push(`PUT ${id} ${file.name}`); state.page.office.logoUrl = '/logo.png'; }, async removeOfficeLogo(id) { state.requests.push(`DELETE ${id}`); state.page.office.logoUrl = null; },
  };
  const data = { session: { userId: 'u1' }, timeZone: 'UTC', projects: [{ id: 'p1', name: 'Aurora Shop' }, { id: 'p2', name: 'Mobile App' }] };
  const runtime = {
    api, data, subscribe(listener) { listeners.add(listener); },
    commands: { async execute(operation, payload, options) { state.commands.push(own({ operation, payload, ...options })); if (state.failCommand) throw state.failCommand; await state.answer?.(operation, payload); } },
  };
  const app = {
    toast: (text, kind = 'success') => state.toasts.push(`${kind}: ${text}`), menuAt: (_, items) => { state.menu = [...items]; }, confirm: options => { state.confirmation = options; }, fieldError: (_form, name, message) => state.fields.push([name, message]),
    openModal(type, id) { assert.equal(type, 'office'); state.modal = id; d.getElementById('overlay-root').innerHTML = `<div class="modal-wrap"><div class="modal">${controller.modalHtml(id)}</div></div>`; controller.mountDialog(); },
    closeOverlays() { state.modal = null; d.getElementById('overlay-root').replaceChildren(); controller.mountDialog(); },
  };
  const loadScene = async () => { state.loads++; return { createScene }; };
  async function createScene(container, options) {
    if (!scene) throw new Error('no graphics');
    const canvas = d.createElement('canvas'), told = [], note = name => (...args) => { told.push([name, ...args]); };
    container.append(canvas); canvas.tabIndex = 0;
    const made = { canvas, options, told, gone: false, walk: { on: false }, setWalk(on) { if (on !== made.walk.on) { made.walk.on = on; options.onWalk(on); canvas.focus(); } }, dispose() { made.gone = true; canvas.remove(); } };
    for (const name of ['setState', 'setPadding', 'setTime', 'setCalm', 'toss', 'visit', 'attend', 'say', 'pick', 'zoom', 'reset', 'focus', 'lookAt', 'steer', 'redraw']) made[name] = note(name);
    state.scenes.push(made); return made;
  }
  const { createOfficePage } = importModule(dom, 'src/features/office/controller.js');
  const controller = createOfficePage({
    runtime, getApp: () => app, documentObject: d, windowObject: w, loadScene, recovery: { ensureOnline: () => !state.offline, trackUnsaved: (has, drop) => { state.unsaved = { has, drop }; } },
    loadPortrait: async () => ({ async createPortrait(_, options) { state.portraits++; state.look = options.look; return { set(look) { state.look = own(look); }, dispose() { state.portraits--; } }; } }),
    eventSourceFactory: url => { const on = new Map(), source = { url, readyState: 1, addEventListener: (type, run) => on.set(type, run), close() { this.readyState = 2; }, emit: (type, value) => on.get(type)?.({ data: JSON.stringify(value) }) }; state.sources.push(source); return source; },
    setTimer: (run, delay) => { const timer = { run, delay }; state.timers.push(timer); return timer; }, clearTimer: timer => { state.timers = state.timers.filter(item => item !== timer); },
  });
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async text => { state.copied.push(text); } } });
  const t = {
    dom, w, d, state, controller, main,
    /** Draws the page as the app does, or another page without a project. */
    async show(projectId = 'p1') {
      controller.beforeRender();
      d.querySelector('.topbar').innerHTML = projectId ? controller.topbar() : '<h1>Board</h1>';
      main.innerHTML = projectId ? controller.render(projectId) : '<p>Board</p>'; controller.mount();
      await settle(); await settle();
    },
    /** Runs the timers that wait `delay` milliseconds. */
    async pass(delay) { const due = state.timers.filter(timer => timer.delay === delay); state.timers = state.timers.filter(timer => timer.delay !== delay); for (const timer of due) timer.run(); await settle(); await settle(); },
    async change(changes) { state.page = { ...state.page, ...changes }; for (const listener of listeners) listener({ type: 'sse', kind: 'activity.changed', entityType: 'office', projectId: 'p1' }); await t.pass(120); },
    tell: (type, value) => { for (const source of state.sources) if (source.readyState === 1) source.emit(type, value); },
    publish: change => { for (const listener of listeners) listener(change); },
    $: selector => d.querySelector(selector), $$: selector => [...d.querySelectorAll(selector)],
    text: selector => d.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim(),
    async press(selector, at = 0) { const button = d.querySelectorAll(selector)[at]; assert.ok(button, `${selector} is on the page`); button.focus?.(); button.click(); await settle(); await settle(); },
    async key(key, more = {}, target = d.activeElement) { const event = new w.KeyboardEvent('keydown', { key, code: more.code ?? key, bubbles: true, cancelable: true, ...more }); target.dispatchEvent(event); await settle(); return event; },
    type(selector, value, at = 0) { const field = d.querySelectorAll(selector)[at]; assert.ok(field, `${selector} is on the page`); field.value = value; field.dispatchEvent(new w.Event('input', { bubbles: true })); return field; },
    async pick(selector) { const choice = d.querySelector(selector); choice.checked = choice.type === 'radio' || !choice.checked; choice.dispatchEvent(new w.Event('change', { bubbles: true })); await settle(); },
    async submit() { d.querySelector('form[data-office-form]').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await settle(); await settle(); },
    async order(text) { t.type('[data-office-order] textarea', text); await t.key('Enter', {}, d.querySelector('[data-office-order] textarea')); await settle(); },
    scene: () => state.scenes.at(-1), menu: label => state.menu.find(item => item.label === label),
  };
  return t;
}
async function opened(options) { const t = fixture(options); await t.show(); t.tell('state', live()); return t; }
/** What the list says of each agent: the name, the role, what they do and on which task. */
const rows = t => t.$$('.office-agent').map(row => ['.office-who b', '.office-who small', '.office-does span', '.office-on'].map(part => row.querySelector(part).textContent));

test('the page opens on the 3D office with who does what beside it', async () => {
  const t = await opened();
  assert.deepEqual(t.state.requests, ['/api/projects/p1/office']);
  assert.equal(t.state.sources[0].url, '/api/projects/p1/office/live');
  assert.equal(t.text('.topbar h1'), 'Office');
  assert.equal(t.text('[data-office-count]'), '5 agents, 2 working');
  assert.deepEqual(rows(t).slice(0, 3), [['Robin', 'Project manager', 'Reading plan.md', ''], ['Mina', 'Web developer', 'Writing Page.jsx', 'Build the pricing page'], ['Theo', 'Server developer', 'Free', '']]);
  assert.deepEqual(t.$$('[data-office-chat]').map(place => place.textContent), ['Working', 'Off']);
  assert.deepEqual(t.$$('.office-message').map(row => row.textContent.replace(/\s+/g, ' ').trim()), ['R Robinto Kim1m ago Please write a launch post. Waits', 'D Youto Robin5m ago Build the pricing page']);
  assert.equal(t.$('[data-office-opening]').hidden, true);
  const [, state] = t.scene().told.filter(([name]) => name === 'setState').at(-1);
  assert.deepEqual([state.brand.name, state.people.length, state.people[1].doing], ['Aurora Shop', 5, 'write']);
});

test('a live step changes its words alone, and what the server says again draws nothing', async () => {
  const t = await opened(), row = t.$('.office-agent[data-id="a2"]'), page = t.$('.office-page');
  row.focus();
  t.tell('state', { people: { a2: { doing: 'test', about: 'npm test', taskId: 'k2', since: 990 } }, teams: {} });
  assert.equal(t.$('.office-agent[data-id="a2"]'), row);
  assert.deepEqual(rows(t)[1], ['Mina', 'Web developer', 'Testing npm test', 'Build the pricing page']);
  assert.equal(t.text('[data-office-count]'), '5 agents, 1 working');
  await t.change({});
  await t.show();
  assert.equal(t.$('.office-agent[data-id="a2"]'), row, 'the list stays');
  assert.equal(t.$('.office-page'), page, 'and so does the 3D office');
  assert.equal(t.d.activeElement, row, 'a render of the app keeps focus in it');
  assert.equal(t.state.scenes.length, 1);
});

test('moments play in the 3D office, and news has the office read again', async () => {
  const t = await opened(), last = () => t.scene().told.at(-1);
  t.tell('moment', { kind: 'hand', from: 'a1', to: 'a2', taskId: 'k2' }); assert.deepEqual(last(), ['toss', 'a1', 'a2']);
  t.tell('moment', { kind: 'say', who: 'a1', text: 'Hello' }); assert.deepEqual(last(), ['say', 'a1', 'Hello']);
  t.tell('moment', { kind: 'visit', from: 'a1', to: 'a4', text: 'We open Monday' }); assert.deepEqual(last(), ['visit', 'a1', 'a4', 'We open Monday']);
  t.tell('moment', { kind: 'news' }); t.tell('moment', { kind: 'news' });
  await t.pass(120);
  assert.equal(t.state.requests.length, 2, 'news that comes together is read once');
});

test('an office that cannot be read says so and opens on the next try', async () => {
  const t = fixture();
  t.state.failRequest = Object.assign(new Error('The server is busy.'), { status: 500 });
  await t.show();
  assert.match(t.text('.office-page'), /The office is unavailable/);
  t.state.failRequest = null;
  await t.press('[data-office-action="reload"]');
  assert.equal(rows(t).length, 5);
});

test('a project without an office offers one to whoever may open it', async () => {
  const t = await opened({ page: { canManage: true, canOpen: true, office: null } });
  assert.equal(t.state.sources.length, 0);
  await t.press('[data-office-action="open"]');
  assert.equal(t.state.modal, 'open');
  assert.equal((await opened({ page: { canManage: false, canOpen: false, office: null } })).$('[data-office-action="open"]'), null);
  assert.match((await opened({ page: { canManage: true, canOpen: false, office: null } })).text('.office-page'), /needs a track first/);
});

test('somebody who only reads sees everything and changes nothing', async () => {
  const t = await opened({ page: { canManage: false, canOpen: false, office: office() } });
  assert.equal(t.text('.topbar .right'), 'read only');
  await t.press('.office-agent[data-id="a2"]');
  assert.match(t.text('.office-details'), /Model ?Same as the chat/);
  assert.equal(t.$('[data-office-order],[data-office-action="edit"],[data-office-action="team-menu"]'), null);
});

test('an order goes to the lead, or to the agent somebody picked', async () => {
  const t = await opened();
  assert.equal(t.text('[data-office-to]'), 'Robin');
  await t.order('Add a FAQ');
  assert.deepEqual(t.state.commands[0], { operation: 'office.order', payload: { projectId: 'p1', teamId: 't1', text: 'Add a FAQ' }, interactionKey: 'office-order:p1' });
  assert.equal(t.$('[data-office-order] textarea').value, '');
  assert.deepEqual(t.state.toasts, ['success: Order sent to Robin']);
  await t.press('.office-agent[data-id="a2"]');
  assert.equal(t.$('[data-office-order] textarea').placeholder, 'What should Mina do?');
  assert.equal(t.text('[data-office-note]'), 'Robin passes it on to Mina.');
  await t.order('Use bigger prices');
  assert.equal(t.state.commands[1].payload.agentId, 'a2');
  await t.press('.office-agent[data-id="a2"]');
  assert.equal(t.text('[data-office-to]'), 'Robin', 'letting go of an agent addresses their lead again');
  await t.press('[data-office-action="to"]');
  assert.deepEqual(t.state.menu.map(item => item.label), ['Robin · Product', 'Kim · Marketing', undefined, 'Mina', 'Theo']);
  t.menu('Kim · Marketing').fn();
  assert.equal(t.text('[data-office-to]'), 'Kim');
  assert.match(t.text('[data-office-note]'), /^Type \/office/);
});

test('an order that was not sent stays in its box, and one with a line break is not sent', async () => {
  const t = await opened();
  t.type('[data-office-order] textarea', 'First');
  assert.equal((await t.key('Enter', { shiftKey: true }, t.$('[data-office-order] textarea'))).defaultPrevented, false);
  await t.order('   ');
  t.state.offline = true; await t.order('Offline'); t.state.offline = false;
  assert.equal(t.state.commands.length, 0);
  t.state.failCommand = Object.assign(new Error('Too many orders wait.'), { status: 412, code: 'precondition_failed' });
  await t.order('Too much');
  assert.equal(t.$('[data-office-order] textarea').value, 'Too much');
  assert.deepEqual(t.state.toasts, ['error: Too many orders wait.']);
  assert.equal(t.$('.office-send').disabled, false);
});

test('what somebody typed waits for them on other pages and projects, and never shows to another person', async () => {
  const t = await opened(), box = () => t.$('[data-office-order] textarea');
  t.state.pages['/api/projects/p2/office'] = { canManage: true, canOpen: true, office: null };
  t.type('[data-office-order] textarea', 'Half an order');
  assert.equal(t.state.unsaved.has(), true);
  await t.show(null); await t.show('p2');
  assert.match(t.text('.office-page'), /Open an office for this project/, 'another project is read while the page stays');
  await t.show('p1');
  assert.equal(box().value, 'Half an order');
  t.publish({ type: 'auth', session: null }); t.publish({ type: 'auth', session: { userId: 'u1' } });
  await t.show('p1');
  assert.equal(box().value, 'Half an order', 'the same person signed in again');
  t.publish({ type: 'auth', session: { userId: 'u2' } });
  await t.show('p1');
  assert.equal(box().value, '');
  assert.equal(t.state.unsaved.has(), false);
});

test('messages can be read in full, and an order that waits can be taken back', async () => {
  const t = await opened(), long = { ...office().messages[0], id: 'm3', takenAt: null, body: 'word '.repeat(60) };
  await t.change({ office: office({ messages: [long] }) });
  assert.equal(t.$('.office-message-text').className, 'office-message-text is-short');
  await t.press('[data-office-action="message"]');
  assert.equal(t.$('.office-message-text').className, 'office-message-text');
  assert.equal(t.d.activeElement.textContent, 'Show less', 'focus stays on the button');
  await t.press('[data-office-action="cancel"]');
  assert.deepEqual(t.state.commands[0], { operation: 'office.order.cancel', payload: { messageId: 'm3' }, interactionKey: 'office.order.cancel:m3' });
});

test('teams and the office have menus with what can be done now', async () => {
  const t = await opened(), labels = () => t.state.menu.filter(item => item.label).map(item => item.label);
  await t.press('[data-office-action="team-menu"]');
  assert.deepEqual(labels(), ['Add an agent', 'Rename'], 'the project manager’s team stays');
  await t.press('[data-office-action="team-menu"]', 1);
  assert.deepEqual(labels(), ['Add an agent', 'Rename', 'Remove team']);
  t.menu('Remove team').fn();
  assert.match(t.state.confirmation.text, /^Its 2 agents leave the office\. Their open tasks go to Robin\.$/);
  await t.state.confirmation.confirm();
  assert.deepEqual(t.state.commands[0], { operation: 'office.team.remove', payload: { teamId: 't2' }, interactionKey: 'office.team.remove:t2', expectedRevision: 5 });
  await t.press('[data-office-action="menu"]');
  assert.deepEqual(labels(), ['Add a team', 'Office settings', 'Close office']);
  t.menu('Close office').fn(); await t.state.confirmation.confirm();
  assert.deepEqual([t.state.commands[1].operation, t.state.commands[1].expectedRevision], ['office.close', 7]);
  const full = office(), more = (count, make) => Array.from({ length: count }, (_, i) => make(i));
  await t.change({ office: office({ teams: [...full.teams, ...more(6, i => ({ ...full.teams[1], id: `x${i}` }))], agents: [...full.agents, ...more(9, i => ({ ...full.agents[1], id: `y${i}` }))] }) });
  await t.press('[data-office-action="menu"]'); assert.equal(labels()[0], 'Office settings', 'eight teams fill an office');
  await t.press('[data-office-action="team-menu"]'); assert.equal(labels()[0], 'Rename', 'twelve agents fill a room');
});

test('without 3D graphics the list goes on alone, and they can be tried again', async () => {
  const t = await opened({ scene: false });
  assert.match(t.text('[data-office-opening]'), /The 3D office didn’t open/);
  assert.equal(t.$('.office-page').classList.contains('is-flat'), true);
  assert.equal(rows(t).length, 5);
  await t.press('.office-agent[data-id="a2"]');
  assert.ok(t.$('.office-details'));
  await t.press('[data-office-action="again"]');
  assert.equal(t.state.loads, 2);
});

test('a browser without 3D graphics doesn’t load what draws them', async () => {
  const t = await opened({ graphics: false });
  assert.match(t.text('[data-office-opening]'), /No 3D in this browser/); assert.equal(t.$('[data-office-action="again"]'), null);
  assert.equal(rows(t).length, 5);
  await t.press('[data-office-action="add"]');
  assert.equal(t.$('[data-office-portrait]').hidden, true, 'nor the person in an agent’s dialog'); assert.equal(t.state.loads, 0);
});

test('graphics that the browser takes back come again once', async () => {
  const t = await opened(), lose = () => t.scene().canvas.dispatchEvent(new t.w.Event('webglcontextlost'));
  lose();
  assert.equal(t.state.scenes[0].gone, true);
  assert.equal(t.text('[data-office-opening]'), 'Opening the office…');
  await t.pass(1000);
  assert.equal(t.state.scenes.length, 2);
  lose(); await t.pass(1000);
  assert.equal(t.state.scenes.length, 2);
  assert.match(t.text('[data-office-opening]'), /The 3D office didn’t open/);
});

test('boss mode goes inside with a key or its button, and out again with Escape', async () => {
  const t = await opened(), scene = t.scene();
  assert.equal(t.text('[data-office-boss]'), 'Boss mode');
  await t.press('[data-office-action="walk"]');
  assert.equal(scene.walk.on, true); assert.equal(t.controller.walking(), true);
  assert.equal(t.text('[data-office-boss]'), 'Leave');
  assert.equal(t.$('[data-office-boss] button').hasAttribute('data-tip'), false, 'so no tip lies over the way');
  assert.equal(t.$('[data-office-keys]').hidden, false);
  scene.options.onNear('a2');
  assert.equal(t.text('[data-office-meet] span'), 'Talk to Mina');
  await t.press('[data-office-action="meet"]');
  assert.deepEqual(scene.told.filter(([name]) => name === 'say').at(-1), ['say', 'a2', 'Writing Page.jsx for “Build the pricing page”.']);
  assert.equal(t.text('[data-office-to]'), 'Mina');
  const box = t.$('[data-office-order] textarea');
  assert.equal(t.d.activeElement, box);
  await t.key('b', { code: 'KeyB' }); assert.equal(scene.walk.on, true, 'a letter of an order');
  await t.key('Escape'); assert.equal(t.d.activeElement, scene.canvas, 'Escape leaves the box first');
  await t.key('Escape'); assert.equal(scene.walk.on, false);
  await t.key('b', { code: 'KeyB' }); assert.equal(scene.walk.on, true);
  await t.press('.office-agent[data-id="a3"]');
  assert.equal(scene.walk.on, false, 'the list takes whoever walks outside again');
  assert.equal(t.text('[data-office-to]'), 'Theo');
});

test('the stream runs while somebody looks, and the 3D office waits two minutes for who left', async () => {
  const t = await opened(), show = state => { Object.defineProperty(t.d, 'visibilityState', { configurable: true, value: state }); t.d.dispatchEvent(new t.w.Event('visibilitychange')); };
  show('hidden'); assert.equal(t.state.sources[0].readyState, 2);
  show('visible'); assert.equal(t.state.sources[1].readyState, 1);
  await t.pass(120); assert.equal(t.state.requests.length, 2, 'what changed meanwhile is read');
  await t.show(null);
  assert.equal(t.state.sources[1].readyState, 2);
  await t.show(); assert.equal(t.state.scenes.length, 1);
  await t.show(null); await t.pass(120_000);
  assert.equal(t.scene().gone, true);
  await t.show(); assert.equal(t.state.scenes.length, 2);
});

test('opening an office sends its first team, once every agent has a name and a role', async () => {
  const t = await opened({ page: { canManage: true, canOpen: true, office: null } });
  await t.press('[data-office-action="open"]');
  assert.deepEqual(t.$$('[data-office-recruits] [name="name"]').map(input => input.value), ['Robin', 'Sam', 'Alex', 'Kim']);
  await t.press('[data-office-do="recruit"]');
  assert.equal(t.d.activeElement.value, 'Noor');
  t.type('[data-office-recruits] [name="role"]', '', 4);
  await t.submit();
  assert.deepEqual([t.state.toasts, t.d.activeElement.name, t.state.commands.length], [['error: What is Noor’s role?'], 'role', 0]);
  await t.press('[data-office-do="dismiss"]', 3); await t.press('[data-office-do="dismiss"]', 2);
  t.type('#office-team', ''); await t.submit();
  assert.deepEqual(t.state.fields, [['team', 'Give the team a name.']]);
  t.type('#office-team', ' App team ');
  t.state.answer = () => { t.state.page = { canManage: true, canOpen: false, office: office() }; };
  await t.submit();
  const { operation, payload } = t.state.commands[0];
  assert.equal(operation, 'office.open');
  assert.equal(payload.teams[0].name, 'App team');
  assert.deepEqual(payload.teams[0].agents.map(({ name, role, kind }) => [name, role, kind]), [['Robin', 'Project manager', 'lead'], ['Sam', 'Designer', 'design'], ['Alex', 'Web developer', 'frontend']]);
  assert.equal(t.state.modal, null);
  assert.equal(rows(t).length, 5, 'the office shows at once');
});

test('a new agent’s role picks their work until somebody picks it', async () => {
  const t = await opened();
  await t.press('[data-office-action="add"]');
  assert.equal(t.state.modal, 'agent-new:t1');
  const work = () => t.$$('[name="kind"]').find(choice => choice.checked).value;
  await t.submit(); t.type('#office-name', 'Yuki'); await t.submit();
  assert.deepEqual(t.state.fields, [['name', 'Give the agent a name.'], ['role', 'What does this agent do?']]);
  t.type('#office-role', 'Mobile developer'); assert.equal(work(), 'mobile');
  await t.pick('[name="kind"][value="testing"]');
  t.type('#office-role', 'Web designer'); assert.equal(work(), 'testing');
  await t.pick('[name="team"][value="t2"]'); await t.pick('[name="model"][value="haiku"]'); await t.pick('[name="color"][value="#c2608f"]');
  assert.equal(t.state.look.topColor, '#c2608f', 'the portrait wears it');
  await t.submit();
  const { operation, payload: { teamId, agent } } = t.state.commands[0];
  assert.deepEqual([operation, teamId, agent.name, agent.role, agent.kind, agent.model, agent.color, agent.brief], ['office.agent.add', 't2', 'Yuki', 'Web designer', 'testing', 'haiku', '#c2608f', '']);
  assert.deepEqual([t.state.modal, t.state.portraits, t.state.toasts], [null, 0, ['success: Yuki is in the office']]);
});

test('an agent’s look changes with the arrows and by chance, and saves with what else changed', async () => {
  const t = await opened();
  await t.press('.office-agent[data-id="a2"]'); await t.press('[data-office-action="edit"]');
  assert.deepEqual([t.text('.modal h2'), t.$('#office-name').value, t.text('[data-office-shows=hair]')], ['Mina', 'Mina', 'Bob']);
  for (let i = 0; i < 4; i++) await t.press('[data-office-do="step"][data-name="hair"][data-by="1"]');
  assert.equal(t.text('[data-office-shows=hair]'), 'Headscarf');
  assert.equal(t.$('[aria-label="Hair color"]').inert, true, 'a headscarf covers the hair');
  await t.press('[data-office-do="step"][data-name="hair"][data-by="-1"]');
  assert.equal(t.$('[aria-label="Hair color"]').inert, false);
  await t.pick('[name="glasses"]');
  t.type('#office-brief', 'Keep it short.');
  await t.submit();
  const saved = t.state.commands[0];
  assert.deepEqual([saved.operation, saved.expectedRevision, saved.payload.agentId, saved.payload.agent.brief, saved.payload.agent.model], ['office.agent.update', 3, 'a2', 'Keep it short.', null]);
  assert.deepEqual([saved.payload.agent.look.hair, saved.payload.agent.look.glasses, saved.payload.agent.look.topColor], ['pony', true, undefined]);
  await t.press('[data-office-action="edit"]'); await t.press('[data-office-do="shuffle"]'); await t.press('[data-office-do="remove"]');
  assert.match(t.state.confirmation.text, /Their open tasks go to Robin/);
  await t.state.confirmation.confirm();
  assert.deepEqual([t.state.commands[1].operation, t.state.commands[1].expectedRevision], ['office.agent.remove', 3]);
});

test('a lead can’t be removed and works with the chat’s own model', async () => {
  const t = await opened();
  await t.press('.office-agent[data-id="a1"]'); await t.press('[data-office-action="edit"]');
  assert.equal(t.$('[data-office-do="remove"],[name="kind"],[name="model"]'), null);
  t.type('#office-role', 'Head of product'); await t.submit();
  assert.deepEqual([t.state.commands[0].payload.agent.kind, t.state.commands[0].payload.agent.role], ['lead', 'Head of product']);
});

test('a change that somebody made first keeps the form open and reads the office again', async () => {
  const t = await opened();
  await t.press('[data-office-action="team-menu"]', 1); t.menu('Rename').fn();
  t.type('#office-name', 'Launch');
  t.state.failCommand = Object.assign(new Error('Someone changed this.'), { status: 409, code: 'revision_conflict' });
  await t.submit();
  assert.equal(t.state.modal, 'team:t2');
  assert.equal(t.$('#office-name').value, 'Launch');
  assert.equal(t.$('[type="submit"].primary').disabled, false);
  assert.equal(t.state.requests.length, 2);
  t.state.failCommand = null; await t.submit();
  assert.deepEqual([t.state.commands[1].operation, t.state.commands[1].payload, t.state.modal], ['office.team.update', { teamId: 't2', name: 'Launch' }, null]);
});

test('the office’s logo changes at once and its color with Save', async () => {
  const t = await opened();
  await t.press('[data-office-action="menu"]'); t.menu('Office settings').fn();
  assert.equal(t.text('.office-sign-mark'), 'A');
  await t.pick('[name="accent"][value="#6a62c9"]');
  const input = t.$('[name="logo"]'), choose = async file => { Object.defineProperty(input, 'files', { configurable: true, value: [file] }); input.dispatchEvent(new t.w.Event('change', { bubbles: true })); await settle(); await settle(); };
  await choose({ name: 'big.png', size: 6 * 1024 * 1024 });
  assert.deepEqual(t.state.toasts, ['error: Choose a picture up to 5 MB.']);
  await choose({ name: 'logo.png', size: 2000 });
  assert.equal(t.state.requests.includes('PUT p1 logo.png'), true);
  assert.equal(t.$('.office-sign-mark img').getAttribute('src'), '/logo.png');
  assert.equal(t.$('[name="accent"][value="#6a62c9"]').checked, true, 'the color somebody picked stays');
  await t.press('[data-office-do="remove-logo"]');
  assert.equal(t.$('.office-sign-mark img'), null);
  await t.submit();
  assert.deepEqual(t.state.commands[0], { operation: 'office.update', payload: { projectId: 'p1', accent: '#6a62c9' }, interactionKey: 'office-form:settings', expectedRevision: 7 });
});

test('connecting waits for the folder, shows it, and makes a new command for the next one', async () => {
  const t = await opened(), folder = { id: 'c9', name: 'api on laptop', personId: 'u1', person: 'Dana', createdAt: 999, lastUsedAt: null, setupExpiresAt: null };
  await t.press('[data-office-action="connect"]');
  assert.equal(t.state.requests.at(-1), 'POST /api/projects/p1/office/connections');
  assert.match(t.text('[data-office-connect]'), /curl -fsS http:\/\/localhost\/api\/office\/setup\/abc \| sh Copy.*Waiting for the folder/);
  await t.press('[data-office-do="copy"]');
  assert.deepEqual(t.state.copied, ['curl -fsS http://localhost/api/office/setup/abc | sh']);
  await t.change({ office: office({ connections: [...office().connections, folder] }) });
  assert.match(t.text('[data-office-connect]'), /api on laptop is connected/);
  await t.press('[data-office-do="disconnect"]', 1);
  t.state.page = { ...t.state.page, office: office() };
  await t.state.confirmation.confirm(); await settle();
  assert.deepEqual(t.state.commands[0], { operation: 'office.disconnect', payload: { connectionId: 'c9' }, interactionKey: 'office-disconnect:c9' });
  assert.match(t.text('[data-office-connect]'), /This command no longer works\. ?New command/, 'a command works once');
  await t.press('[data-office-do="setup"]');
  assert.match(t.text('[data-office-connect]'), /Waiting for the folder/);
});

test('on Windows the command is one for PowerShell, and the other is a press away', async () => {
  const t = await opened({ system: 'Win32' }), shown = () => t.text('.office-command code'), chosen = () => t.text('[data-office-do="system"][aria-pressed="true"]');
  const plain = 'curl -fsS http://localhost/api/office/setup/abc | sh', inPowerShell = `& "$env:ProgramFiles\\Git\\bin\\sh.exe" -c '${plain}'`;
  await t.press('[data-office-action="connect"]');
  assert.deepEqual([chosen(), shown()], ['Windows', inPowerShell]);
  await t.press('[data-office-do="copy"]');
  await t.press('[data-office-do="system"]');
  assert.deepEqual([chosen(), shown()], ['macOS, Linux, WSL', plain]);
  assert.equal(t.d.activeElement, t.$('[data-office-do="system"][aria-pressed="true"]'), 'the keyboard stays on the choice');
  await t.press('[data-office-do="copy"]');
  assert.deepEqual(t.state.copied, [inPowerShell, plain]);
  assert.equal(t.d.activeElement, t.$('[data-office-do="copy"]'));
  assert.equal(t.state.requests.filter(request => request.startsWith('POST')).length, 1, 'both run the same command');
});

test('a command that is too old or could not be made says so and offers another', async () => {
  const t = await opened(), said = () => t.text('[data-office-connect]');
  await t.press('[data-office-action="connect"]');
  t.state.now += 900_500; await t.pass(900_500);
  assert.match(said(), /This command no longer works\. ?New command/, 'after its fifteen minutes');
  t.state.failRequest = Object.assign(new Error('Disconnect a folder before you connect another.'), { status: 412 });
  await t.press('[data-office-do="setup"]');
  assert.match(said(), /Disconnect a folder before you connect another\. ?Try again/);
  t.state.failRequest = null;
  await t.press('[data-office-do="setup"]');
  assert.match(said(), /Waiting for the folder/);
  assert.equal(t.d.activeElement, t.$('[data-office-do="copy"]'), 'the keyboard goes on with the new command');
});
