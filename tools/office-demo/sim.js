// @ts-check

/**
 * Teams that work through their tasks by themselves and talk to each other, as
 * the reports of real agents would show it. No agent and no token stands
 * behind them.
 */

/** @typedef {import('../../frontend/src/features/office/model.js').Agent} Agent */
/** @typedef {import('../../frontend/src/features/office/model.js').Team} Team */
/** @typedef {import('../../frontend/src/features/office/stream.js').Moment} Moment */
/** @typedef {[import('../../frontend/src/features/office/actor.js').Doing, string][]} Steps */
/**
 * @typedef {{
 *   id:string,number:number,key:string,title:string,details:string,status:'planning'|'in_progress'|'in_review'|'done',agentId:string|null,position:number,revision:number,
 *   createdAt:number,updatedAt:number,startedAt:number|null,completedAt:number|null,
 *   reports:{id:string,agentId:string,text:string,at:number}[],past:{by:string,from:string|null,to:string,at:number,revision:number}[],
 * }} Task
 * @typedef {{id:string,agentId:string,taskId:string,startedAt:number,endedAt:number|null,outcome:'done'|null,tokens:number|null}} Run
 * @typedef {{id:string,kind:'order'|'answer'|'talk',authorId:string,author:string,personId:string,teamId:string,agentId:string|null,body:string,createdAt:number,takenAt:number|null}} Message
 */

const STEPS = Object.freeze(/** @type {Record<string, Steps>} */ ({
  design: [['read', 'the task'], ['browse', 'other shops'], ['think', ''], ['design', 'the page'], ['design', 'the icons'], ['write', 'colors.css'], ['design', 'the phone page']],
  frontend: [['read', 'routes.js'], ['think', ''], ['write', 'page.jsx'], ['run', 'npm run build'], ['write', 'page.css'], ['test', 'npm test'], ['write', 'page.jsx']],
  backend: [['read', 'models.py'], ['search', 'where prices are read'], ['write', 'orders.py'], ['run', 'the migration'], ['write', 'orders.py'], ['test', 'pytest'], ['read', 'server.log']],
  mobile: [['browse', 'the docs'], ['write', 'home_screen.dart'], ['run', 'flutter build'], ['think', ''], ['write', 'camera.dart'], ['test', 'on a phone']],
  testing: [['read', 'the task'], ['test', 'the first page'], ['run', 'the browser tests'], ['write', 'a bug report'], ['test', 'on a slow line'], ['read', 'the results']],
  writing: [['read', 'the notes'], ['think', ''], ['write', 'draft.md'], ['browse', 'examples'], ['write', 'draft.md']],
  other: [['read', 'the task'], ['search', 'the numbers'], ['think', ''], ['write', 'answer.md'], ['read', 'answer.md']],
}));
const REPORTS = Object.freeze(/** @type {Record<string, string[]>} */ ({
  design: ['Ready, in light and dark. The phone page is there too.', 'Three versions are ready. I would take the second one.'],
  frontend: ['It works, also on small screens. All 48 tests pass.', 'Done. The page opens twice as fast now.'],
  backend: ['Done, with a migration and 14 new tests.', 'It works. Old orders keep their prices.'],
  mobile: ['It runs on Android and iPhone.', 'Done. It also works without a network.'],
  testing: ['Tried it on four phones. One small fault, it is written down.', 'All 32 checks pass.'],
  writing: ['The text is ready, 180 words. A short version is below it.', 'Done. The title has three choices.'],
  other: ['Done, the answer is in answer.md.', 'Most people leave at the delivery page. The numbers are in answer.md.'],
}));
/** What a lead thinks of when the list runs short. */
const IDEAS = Object.freeze(/** @type {Record<string, string[]>} */ ({
  design: ['Icons for the menu', 'A calmer page for sign-in', 'Cover for the video'],
  frontend: ['Sorting by date', 'A faster first page', 'Filters that stay after a reload'],
  backend: ['Monthly report', 'Limits for uploads', 'Faster search'],
  mobile: ['Reminder in the evening', 'Bigger buttons with gloves on', 'Dark mode in the app'],
  testing: ['Check payments again', 'Try it on old phones', 'Sign in on a slow line'],
  writing: ['Release notes', 'Guide for new customers', 'Shorter texts on the buttons'],
  other: ['Collect feedback', 'Count the visits of this week', 'Tidy the shared folder'],
}));
/** Short talks between the leads of two teams: what one says and what the other answers. */
const TALKS = Object.freeze([
  ['The new version is ready. You can write about it.', 'Good, the post goes out today.'],
  ['Customers ask for dark mode. When will it come?', 'It is in the plan for this week.'],
  ['Can your team try the sign-in page?', 'Yes, two of us are free now.'],
  ['We need three pictures of the app.', 'You get them before the evening.'],
]);
/** What each kind of work makes of an order, in the order that it is done. */
const PARTS = Object.freeze([['design', 'Design'], ['frontend', 'Build'], ['backend', 'Build'], ['mobile', 'Build'], ['testing', 'Test'], ['writing', 'Write about'], ['other', 'Prepare']]);
const MESSAGES = 40, RUNS = 60, DONE = 12;
/** How long the teams have worked already when somebody looks in, in seconds. */
const EARLIER = 60;

/**
 * @param {{
 *   id:string,prefix:string,agents:Agent[],teams:Team[],tasks:{title:string,details?:string,to:string,status?:Task['status']}[],person:{id:string,name:string},seed?:number,
 *   onMoment:(moment:Moment) => void,onTask:(task:Task) => void,onReport:(task:Task, report:Task['reports'][number]) => void,
 * }} options
 */
export function createSim({ id, prefix, agents, teams, tasks: start, person, seed = 7, onMoment, onTask, onReport }) {
  let dice = seed * 7919 + 1, clock = 0, last = 0, talk = 30, live = false, ago = EARLIER;
  const roll = () => { dice = (dice * 16807) % 2147483647; return dice / 2147483647; };
  const between = (/** @type {number} */ low, /** @type {number} */ high) => low + roll() * (high - low);
  const oneOf = (/** @type {readonly any[]} */ list) => list[Math.floor(roll() * list.length)];
  const now = () => Math.floor(Date.now() / 1000 - ago), next = (/** @type {string} */ kind) => `${id}-${kind}${++last}`;
  /** @type {Task[]} */
  const tasks = [];
  /** @type {Run[]} */
  const runs = [];
  /** @type {Message[]} */
  const messages = [];
  /** What everybody does now; those who are not in it are free. @type {Record<string, {doing:string,about:string,taskId:string|null,since:number}>} */
  const people = {};
  const leads = teams.map(team => /** @type {Agent} */ (agents.find(agent => agent.lead && agent.teamId === team.id)));
  const crew = (/** @type {Agent} */ lead) => agents.filter(agent => agent.teamId === lead.teamId && !agent.lead);
  /** `step` is how far somebody is with their task, `left` when they do the next thing, and `free` when they take another task. @type {Map<string, {step:number,left:number,free:number}>} */
  const minds = new Map(agents.map(agent => [agent.id, { step: Math.floor(roll() * 9), left: between(1, 8), free: 0 }]));
  const mind = (/** @type {Agent} */ agent) => /** @type {{step:number,left:number,free:number}} */ (minds.get(agent.id));
  /** Orders and words from other teams that a lead has not read yet. @type {Map<string, {message:Message,run:() => void}[]>} */
  const mail = new Map(leads.map(lead => [lead.id, []]));
  /** @type {{at:number,run:() => void}[]} */
  const later = [];
  const wait = (/** @type {number} */ seconds, /** @type {() => void} */ run) => { later.push({ at: clock + seconds, run }); };

  const act = (/** @type {Agent} */ agent, /** @type {string} */ doing, about = '', /** @type {Task|null} */ task = null) => {
    if (doing === 'idle') delete people[agent.id]; else people[agent.id] = { doing, about, taskId: task?.id ?? null, since: now() };
    live = true;
  };
  const news = () => onMoment({ kind: 'news' });
  const taskOf = (/** @type {Agent} */ agent) => tasks.find(task => task.agentId === agent.id && task.status === 'in_progress') ?? null;

  /** @param {Agent|{id:string}} by @param {string} title @param {{details?:string,agent?:Agent|null,at?:number}} [more] */
  function create(by, title, { details = '', agent = null, at = now() } = {}) {
    const number = tasks.reduce((most, task) => Math.max(most, task.number), 0) + 1;
    /** @type {Task} */
    const task = { id: next('t'), number, key: `${prefix}-${String(number).padStart(3, '0')}`, title, details, status: 'planning', agentId: agent?.id ?? null, position: -number * 1024, revision: 1, createdAt: at, updatedAt: at, startedAt: null, completedAt: null, reports: [], past: [{ by: by.id, from: null, to: 'planning', at, revision: 1 }] };
    tasks.unshift(task); onTask(task);
    return task;
  }
  /** @param {Task} task @param {Task['status']} status @param {{id:string}} by */
  function move(task, status, by, at = now()) {
    if (task.status === status) return;
    task.past.push({ by: by.id, from: task.status, to: status, at, revision: ++task.revision });
    task.status = status; task.updatedAt = at; task.position = Math.min(0, ...tasks.filter(item => item !== task && item.status === status).map(item => item.position)) - 1024;
    if (status === 'in_progress') task.startedAt ??= at;
    task.completedAt = status === 'done' ? at : null;
    onTask(task);
  }
  /** @param {Task} task @param {{title?:string,details?:string,agentId?:string|null}} changes */
  function change(task, changes) { Object.assign(task, changes, { revision: task.revision + 1, updatedAt: now() }); onTask(task); }
  function begin(/** @type {Agent} */ agent, /** @type {Task} */ task, at = now()) { runs.unshift({ id: next('r'), agentId: agent.id, taskId: task.id, startedAt: at, endedAt: null, outcome: null, tokens: null }); runs.length = Math.min(runs.length, RUNS); agent.runsToday++; }
  function finish(/** @type {Agent} */ agent, /** @type {Task} */ task, at = now()) {
    const run = runs.find(item => item.taskId === task.id && item.endedAt === null), tokens = Math.round(between(9, 64)) * 1000, report = { id: next('c'), agentId: agent.id, text: oneOf(REPORTS[agent.kind] ?? REPORTS.other), at };
    if (run) Object.assign(run, { endedAt: at, outcome: 'done', tokens });
    agent.tokensToday += tokens; task.reports.push(report); move(task, 'in_review', agent, at); onReport(task, report);
    return report;
  }
  /** @param {Message['kind']} kind @param {{id:string,name:string}} author @param {string} teamId @param {string} body @param {string|null} [agentId] */
  function write(kind, author, teamId, body, agentId = null) {
    /** @type {Message} */
    const message = { id: next('m'), kind, authorId: author.id, author: author.name, personId: person.id, teamId, agentId, body, createdAt: now(), takenAt: kind === 'answer' ? now() : null };
    messages.push(message); if (messages.length > MESSAGES) messages.shift();
    return message;
  }

  // ---- the first morning ----

  for (const [i, { title, details, to, status = 'planning' }] of start.entries()) {
    const agent = /** @type {Agent} */ (agents.find(item => item.name === to)), lead = /** @type {Agent} */ (leads.find(item => item.teamId === agent.teamId)), at = now() - 5400 + i * 240;
    const task = create(lead, title, { details, agent, at });
    if (status === 'planning') continue;
    move(task, 'in_progress', agent, at + 60); begin(agent, task, at + 60);
    if (status !== 'in_progress') finish(agent, task, at + 720);
    if (status === 'done') move(task, 'done', lead, at + 900);
  }

  // ---- work ----

  function work(/** @type {Agent} */ agent) {
    const own = mind(agent), task = taskOf(agent), steps = STEPS[agent.kind] ?? STEPS.other;
    if (!task) { if (people[agent.id]) act(agent, 'idle'); own.left = 3; return; }
    if (own.step >= steps.length * 2) {
      const { text } = finish(agent, task);
      act(agent, 'idle'); onMoment({ kind: 'say', who: agent.id, text: `#${task.number}: ${text}` }); news();
      Object.assign(own, { step: 0, left: 4, free: clock + between(40, 110) });
      return;
    }
    if (people[agent.id]?.doing !== 'ask' && own.step > 2 && roll() < 0.05) { act(agent, 'ask', 'git push', task); own.left = 9; return; }
    const [doing, about] = steps[own.step++ % steps.length];
    act(agent, doing, about, task); own.left = between(6, 12);
  }

  /** Makes tasks from an order, and tells the other teams about it. @param {Agent} lead @param {Message} order */
  function plan(lead, order) {
    const team = crew(lead), chosen = agents.find(agent => agent.id === order.agentId && !agent.lead), text = order.body.replace(/\s+/g, ' ').replace(/[.!]+$/, ''), short = text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text;
    const parts = chosen ? [{ agent: chosen, title: short }] : PARTS.map(([kind, verb]) => ({ agent: /** @type {Agent} */ (team.find(item => item.kind === kind)), title: `${verb}: ${short}` })).filter(part => part.agent);
    const picked = parts.length > 3 ? [parts[0], parts[1], parts[parts.length - 1]] : parts.length ? parts : [{ agent: team[0] ?? lead, title: short }];
    const made = picked.map(({ agent, title }) => { mind(agent).free = 0; return { agent, task: create(lead, title, { details: order.body, agent }) }; });
    const list = made.map(({ agent, task }) => `#${task.number} for ${agent.name}`), words = made.length === 1 ? `One task: ${list[0]}.` : `${made.length} tasks: ${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}.`;
    write('answer', lead, lead.teamId, words); onMoment({ kind: 'say', who: lead.id, text: words }); news();
    act(lead, 'plan', 'your order'); mind(lead).left = 5;
    const ends = () => { if (!made.every(({ task }) => task.status === 'done')) { wait(6, ends); return; } const done = `Your order is done: ${short}.`; write('answer', lead, lead.teamId, done); onMoment({ kind: 'say', who: lead.id, text: done }); news(); };
    wait(20, ends);
    if (chosen) return;
    for (const other of leads) if (other !== lead) wait(9, () => tell(lead, other, `We have a new order: ${short}. Can your team help?`, 'Yes, we start with it now.', () => { const member = oneOf(crew(other)); if (member) { mind(member).free = 0; create(other, `${member.kind === 'writing' ? 'Write about' : 'Prepare'}: ${short}`, { agent: member }); news(); } }));
  }

  /** One lead tells another something, who answers when they have read it. @param {Agent} from @param {Agent} to @param {string} text @param {string} [answer] @param {() => void} [then] */
  function tell(from, to, text, answer = '', then = () => {}) {
    const message = write('talk', from, to.teamId, text);
    onMoment({ kind: 'visit', from: from.id, to: to.id, text }); news();
    mail.get(to.id)?.push({ message, run() { then(); if (answer) wait(26, () => tell(to, from, answer)); } });
    talk = Math.max(talk, clock + 90);
  }

  /** A lead reads what came in, looks at finished work, finds somebody for tasks that nobody has, hands out tasks, and then plans new ones. @param {Agent} lead */
  function manage(lead) {
    const own = mind(lead), letter = mail.get(lead.id)?.[0], team = crew(lead), wall = tasks.filter(task => team.some(agent => agent.id === task.agentId));
    if (letter && clock > 1) { mail.get(lead.id)?.shift(); letter.message.takenAt = now(); act(lead, 'read', letter.message.kind === 'order' ? 'your order' : `a message from ${letter.message.author}`); own.left = 4; letter.run(); news(); return; }
    const ready = wall.find(task => task.status === 'in_review');
    if (ready && people[lead.id]?.doing !== 'read') { act(lead, 'read', `#${ready.number}`); own.left = 5; return; }
    if (ready) { move(ready, 'done', lead); act(lead, 'plan', 'the next steps'); own.left = 6; news(); return; }
    const loose = lead === leads[0] && tasks.find(task => !task.agentId && task.status !== 'done');
    if (loose) {
      const load = (/** @type {Agent} */ agent) => wall.filter(task => task.agentId === agent.id && task.status !== 'done').length, agent = team.reduce((least, one) => (load(one) < load(least) ? one : least), team[0] ?? lead);
      change(loose, { agentId: agent.id }); mind(agent).free = 0; act(lead, 'plan', `#${loose.number}`); own.left = 5; news();
      return;
    }
    const free = team.find(agent => mind(agent).free <= clock && !taskOf(agent) && wall.some(task => task.agentId === agent.id && task.status === 'planning'));
    if (free) {
      const task = /** @type {Task} */ (wall.find(item => item.agentId === free.id && item.status === 'planning'));
      onMoment({ kind: 'hand', from: lead.id, to: free.id, taskId: task.id }); act(lead, 'talk', free.name);
      move(task, 'in_progress', free); begin(free, task); news();
      Object.assign(mind(free), { step: 0, left: 1.6 }); own.left = 4;
      return;
    }
    const poor = team.find(agent => !wall.some(task => task.agentId === agent.id && task.status !== 'done'));
    if (poor && roll() < 0.35) { create(lead, oneOf((IDEAS[poor.kind] ?? IDEAS.other).filter(title => !tasks.some(task => task.title === title)).concat('Tidy up after the release')), { agent: poor }); act(lead, 'plan', 'new work'); own.left = 6; news(); return; }
    if (people[lead.id]) act(lead, 'idle');
    own.left = between(5, 12);
  }

  /** Now and then the leads of two teams talk. */
  function mingle() {
    if (leads.length < 2 || clock < talk) return;
    const from = oneOf(leads), to = leads[(leads.indexOf(from) + 1) % leads.length], [text, answer] = oneOf(TALKS);
    tell(from, to, text, answer); talk = clock + between(110, 190);
  }

  /** Lets time pass. Answers whether anybody does something else now. @param {number} seconds */
  function step(seconds) {
    live = false; clock += seconds;
    for (let i = later.length - 1; i >= 0; i--) if (later[i].at <= clock) later.splice(i, 1)[0].run();
    for (const agent of agents) { const own = mind(agent); own.left -= seconds; if (own.left <= 0) { if (agent.lead) manage(agent); else work(agent); } }
    for (const task of tasks.filter(item => item.status === 'done').sort((a, b) => Number(b.completedAt) - Number(a.completedAt)).slice(DONE)) tasks.splice(tasks.indexOf(task), 1);
    mingle();
    return live;
  }
  for (; ago > 0; ago--) step(1);

  return {
    tasks, runs, messages, people, create, change, move, step,
    /** Whether a lead works on something, and whether their chat waits for orders. */
    teams: () => Object.fromEntries(leads.map(lead => [lead.teamId, { busy: !!people[lead.id], listening: !people[lead.id] }])),
    /** An order for a team, or for one agent, whom the lead passes it on to. @param {string} teamId @param {string|null} agentId @param {string} text */
    order(teamId, agentId, text) {
      const lead = /** @type {Agent} */ (leads.find(item => item.teamId === teamId)), message = write('order', person, teamId, text, agentId);
      mail.get(lead.id)?.unshift({ message, run: () => wait(4, () => plan(lead, message)) }); mind(lead).left = Math.min(mind(lead).left, 1.4);
      news();
      return message;
    },
    /** Takes back an order that nobody has read. @param {string} messageId */
    cancel(messageId) {
      const box = [...mail.values()].find(list => list.some(item => item.message.id === messageId));
      if (!box) return false;
      box.splice(box.findIndex(item => item.message.id === messageId), 1); messages.splice(messages.findIndex(item => item.id === messageId), 1); news();
      return true;
    },
  };
}
