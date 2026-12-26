// @ts-check

/** Teams that work through their tasks by themselves, for the demo page and for tests. No server, no agents and no tokens stand behind them. */

/** @typedef {import('../../frontend/src/features/office/scene.js').TeamMember} TeamMember */
/** @typedef {import('../../frontend/src/features/office/scene.js').Team} Team */
/** @typedef {import('../../frontend/src/features/office/cast.js').WallTask} WallTask */
/** @typedef {[import('../../frontend/src/features/office/actor.js').Doing, string][]} Steps */

/** The steps of a task for each kind of work: what somebody does and what it is about. */
const STEPS = Object.freeze(/** @type {Record<string, Steps>} */ ({
  design: [['read', 'the task'], ['browse', 'other shops'], ['think', ''], ['design', 'the page'], ['design', 'the icons'], ['write', 'colors.css'], ['design', 'the phone page']],
  frontend: [['read', 'routes.js'], ['think', ''], ['write', 'page.jsx'], ['run', 'npm run build'], ['write', 'page.css'], ['test', 'the form'], ['write', 'page.jsx']],
  backend: [['read', 'models.py'], ['search', 'where prices are read'], ['write', 'orders.py'], ['run', 'the migration'], ['write', 'orders.py'], ['test', 'orders'], ['read', 'the log']],
  mobile: [['browse', 'the docs'], ['write', 'home_screen.dart'], ['run', 'flutter build'], ['think', ''], ['write', 'player.dart'], ['test', 'on a phone']],
  testing: [['read', 'the task'], ['test', 'sign-in'], ['run', 'the browser tests'], ['write', 'a bug report'], ['test', 'payments'], ['read', 'the results']],
  writing: [['read', 'the notes'], ['think', ''], ['write', 'the text'], ['browse', 'examples'], ['write', 'the text']],
  other: [['read', 'the task'], ['think', ''], ['write', 'the result'], ['read', 'the result']],
}));
/** What a lead thinks of when the list runs short. */
const IDEAS = Object.freeze(/** @type {Record<string, string[]>} */ ({
  design: ['Empty states', 'Icons for the menu', 'Cover for the video'],
  frontend: ['Search in the list', 'Faster first page', 'Sorting by date'],
  backend: ['Monthly report', 'Limits for uploads', 'Faster search'],
  mobile: ['Offline lessons', 'Dark mode in the app', 'Reminder at nine'],
  testing: ['Check payments again', 'Try it on old phones', 'Sign-in on a slow line'],
  writing: ['Guide for teachers', 'Release notes', 'Answers to questions'],
  other: ['Tidy the project', 'Update the tools', 'Collect feedback'],
}));
/** Short talks between the leads of two teams. */
const TALKS = Object.freeze([
  ['The new version is ready. You can write about it.', 'Good, the post goes out today.'],
  ['Teachers ask for dark mode. When will it come?', 'It is in the plan for this week.'],
  ['Can your team try the sign-in page?', 'Yes, two of us are free now.'],
  ['We need three pictures of the app.', 'You get them before the evening.'],
]);
const ORDER = Object.freeze([['design', 'Design'], ['frontend', 'Build'], ['backend', 'Build'], ['testing', 'Test'], ['writing', 'Write about'], ['other', 'Prepare']]);

/**
 * @param {{teams:Team[],people:TeamMember[],tasks:WallTask[],seed?:number,onToss:(from:string, to:string) => void,onSay:(id:string, text:string) => void,
 *   onNews:(id:string, text:string, title?:string) => void,onVisit:(from:string, to:string, how:{seconds:number,onStart:() => void}) => boolean,onMeet:(ids:string[], how:{seconds:number,onStart:() => void}) => boolean}} options
 */
export function createSim({ teams, people: start, tasks, seed = 7, onToss, onSay, onNews, onVisit, onMeet }) {
  let dice = seed * 7919 + 1, last = Math.max(0, ...tasks.map(task => Number(task.id) || 0)), changed = false, clock = 0, talk = 24, table = 95;
  const roll = () => { dice = (dice * 16807) % 2147483647; return dice / 2147483647; };
  const between = (/** @type {number} */ low, /** @type {number} */ high) => low + roll() * (high - low);
  const people = start.map(member => ({ ...member })), list = tasks.map(task => ({ ...task }));
  const leads = teams.map(team => /** @type {TeamMember} */ (people.find(member => member.lead && member.team === team.id)));
  /** `free` is when somebody is ready for the next task. @type {Map<string, {step:number,left:number,free:number}>} */
  const progress = new Map(people.map(member => [member.id, { step: Math.floor(roll() * 4), left: between(3, 9), free: 0 }]));
  /** Orders that wait for a lead. @type {Map<string, {text:string,passed:boolean}[]>} */
  const orders = new Map(leads.map(lead => [lead.id, []]));
  const own = (/** @type {string} */ id) => /** @type {{step:number,left:number,free:number}} */ (progress.get(id));
  const does = (/** @type {TeamMember} */ member, /** @type {TeamMember['doing']} */ doing, about = '') => { member.doing = doing; member.about = about; changed = true; };
  const move = (/** @type {WallTask} */ task, /** @type {WallTask['status']} */ status, /** @type {string} */ by) => { task.status = status; task.by = by; changed = true; };
  const add = (/** @type {string} */ title, /** @type {TeamMember} */ member, /** @type {TeamMember} */ lead) => { list.push({ id: String(++last), team: member.team, title, status: 'planning', agent: member.id, by: lead.id }); own(member.id).free = 0; changed = true; };
  const working = (/** @type {string} */ id) => list.find(task => task.agent === id && task.status === 'in_progress');

  /** @param {TeamMember} member */
  function work(member) {
    const mine = own(member.id), task = working(member.id), steps = STEPS[member.kind] ?? STEPS.other;
    if (!task) { if (member.doing !== 'idle') does(member, 'idle'); mine.left = 4; return; }
    if (member.doing !== 'ask' && mine.step < steps.length && roll() < 0.04) { does(member, 'ask', 'a small question'); onNews(member.id, 'has a question about', task.title); mine.left = 8; return; }
    if (mine.step >= steps.length) {
      move(task, 'in_review', member.id); does(member, 'idle'); onNews(member.id, 'finished', task.title); mine.step = 0; mine.left = 5; mine.free = clock + between(34, 80);
      return;
    }
    does(member, ...steps[mine.step++]); mine.left = between(4, 9);
  }

  /** Makes tasks from an order, and passes it on to the other teams when it came from outside. @param {TeamMember} lead @param {{text:string,passed:boolean}} order */
  function plan(lead, order) {
    const team = people.filter(member => member.team === lead.team && !member.lead);
    const found = ORDER.map(([kind, verb]) => ({ verb, member: /** @type {TeamMember} */ (team.find(item => item.kind === kind)) })).filter(item => item.member);
    const chosen = found.length > 3 ? [found[0], found[1], found[found.length - 1]] : found.length ? found : [{ verb: 'Do', member: team[0] }];
    for (const { verb, member } of chosen) add(`${verb}: ${order.text}`, member, lead);
    does(lead, 'plan', 'your order'); own(lead.id).left = 5;
    onSay(lead.id, `${chosen.length === 1 ? 'One task' : `${chosen.length} tasks`} on our wall. We start now.`); onNews(lead.id, 'made tasks from the order', order.text);
    if (order.passed) return;
    for (const other of leads) if (other !== lead) onVisit(lead.id, other.id, { seconds: 8, onStart() { onSay(lead.id, `We have a new order: ${order.text}. Can your team help?`); setLater(3.4, () => { onSay(other.id, 'Of course. I make the tasks now.'); orders.get(other.id)?.push({ text: order.text, passed: true }); own(other.id).left = 5; }); } });
  }

  /** A lead first looks at finished work, then hands out tasks, then plans new ones. @param {TeamMember} lead */
  function manage(lead) {
    const mine = own(lead.id), order = orders.get(lead.id)?.shift(), team = people.filter(member => member.team === lead.team && !member.lead), wall = list.filter(task => task.team === lead.team);
    if (order) { plan(lead, order); return; }
    const ready = wall.find(task => task.status === 'in_review');
    if (ready && lead.doing !== 'read') { does(lead, 'read', 'a report'); mine.left = 4; return; }
    if (ready) { move(ready, 'done', lead.id); onNews(lead.id, 'accepted', ready.title); mine.left = 7; does(lead, 'plan', 'the next steps'); prune(lead.team); return; }
    const free = team.find(member => own(member.id).free <= clock && !working(member.id) && wall.some(task => task.agent === member.id && task.status === 'planning'));
    if (free) {
      const task = /** @type {WallTask} */ (wall.findLast(item => item.agent === free.id && item.status === 'planning'));
      move(task, 'in_progress', lead.id); onToss(lead.id, free.id); onNews(lead.id, `gave ${free.name}`, task.title);
      does(lead, 'talk', free.name); own(free.id).step = 0; own(free.id).left = 1.4; mine.left = 3.5;
      return;
    }
    const poor = team.find(member => !wall.some(task => task.agent === member.id && task.status !== 'done'));
    if (poor && roll() < 0.6) { const ideas = IDEAS[poor.kind] ?? IDEAS.other, before = own(poor.id).free; add(ideas[Math.floor(roll() * ideas.length)], poor, lead); own(poor.id).free = before; does(lead, 'plan', 'new work'); mine.left = 6; return; }
    if (roll() < 0.3) { does(lead, 'idle'); mine.left = between(16, 30); return; }
    does(lead, roll() < 0.5 ? 'plan' : 'write', roll() < 0.5 ? 'the week' : 'a note'); mine.left = between(6, 10);
  }
  /** A wall has room for a few finished cards. @param {string} team */
  function prune(team) { const done = list.filter(task => task.team === team && task.status === 'done'); for (const task of done.slice(0, Math.max(0, done.length - 5))) list.splice(list.indexOf(task), 1); }

  /** @type {{at:number,run:() => void}[]} */
  const later = [];
  const setLater = (/** @type {number} */ seconds, /** @type {() => void} */ run) => { later.push({ at: clock + seconds, run }); };

  /** The teams talk to each other: two leads at a desk, or several people at the table. */
  function mingle() {
    if (leads.length > 1 && clock > talk) {
      const from = leads[Math.floor(roll() * leads.length)], to = leads[(leads.indexOf(from) + 1) % leads.length], [ask, answer] = TALKS[Math.floor(roll() * TALKS.length)];
      const on = onVisit(from.id, to.id, { seconds: 7.5, onStart() { onSay(from.id, ask); setLater(3.6, () => onSay(to.id, answer)); } });
      talk = clock + (on ? between(45, 80) : 8);
      if (on) onNews(from.id, `went to talk with ${to.name}`);
    }
    if (clock > table) {
      const free = people.filter(member => !member.lead && member.doing === 'idle').slice(0, 4), all = [...leads, ...free];
      const on = free.length > 1 && onMeet(all.map(member => member.id), { seconds: 18, onStart() { onSay(leads[0].id, 'What did we learn this week?'); setLater(6, () => onSay(free[0].id, 'Small tasks go faster. Let us keep them small.')); } });
      table = clock + (on ? between(150, 220) : 12);
      if (on) onNews(leads[0].id, 'called a meeting');
    }
  }

  return {
    /** @returns {{people:TeamMember[],tasks:WallTask[]}} */
    state: () => ({ people: people.map(member => ({ ...member })), tasks: list.map(task => ({ ...task })) }),
    task: working,
    /** Lets time pass. Answers whether anything changed. @param {number} seconds */
    step(seconds) {
      changed = false; clock += seconds;
      for (let i = later.length - 1; i >= 0; i--) if (later[i].at <= clock) later.splice(i, 1)[0].run();
      for (const member of people) { const mine = own(member.id); mine.left -= seconds; if (mine.left <= 0) { if (member.lead) manage(member); else work(member); } }
      mingle();
      return changed;
    },
    /** An order for the head of the office. @param {string} text */
    order(text) { const [head] = leads; orders.get(head.id)?.push({ text, passed: false }); own(head.id).left = Math.min(own(head.id).left, 1.6); talk = Math.max(talk, clock + 40); does(head, 'read', 'your order'); },
  };
}
