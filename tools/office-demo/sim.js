// @ts-check

/** A team that works through its tasks by itself, for the demo page and for tests. No server, no agents and no tokens stand behind it. */

/** @typedef {import('../../frontend/src/features/office/scene.js').TeamMember} TeamMember */
/** @typedef {import('../../frontend/src/features/office/cast.js').WallTask} WallTask */

/** The steps of a task for each kind of work: what somebody does and what it is about. */
const STEPS = Object.freeze(/** @type {Record<string, [import('../../frontend/src/features/office/actor.js').Doing, string][]>} */ ({
  design: [['read', 'the task'], ['browse', 'other shops'], ['think', ''], ['design', 'the page'], ['design', 'the icons'], ['write', 'colors.css'], ['design', 'the phone page']],
  frontend: [['read', 'routes.js'], ['think', ''], ['write', 'page.jsx'], ['run', 'npm run build'], ['write', 'page.css'], ['test', 'the form'], ['write', 'page.jsx']],
  backend: [['read', 'models.py'], ['search', 'where prices are read'], ['write', 'orders.py'], ['run', 'the migration'], ['write', 'orders.py'], ['test', 'orders'], ['read', 'the log']],
  mobile: [['browse', 'the docs'], ['write', 'home_screen.dart'], ['run', 'flutter build'], ['think', ''], ['write', 'player.dart'], ['test', 'on a phone']],
  testing: [['read', 'the task'], ['test', 'sign-in'], ['run', 'the browser tests'], ['write', 'a bug report'], ['test', 'payments'], ['read', 'the results']],
  writing: [['read', 'the notes'], ['think', ''], ['write', 'the guide'], ['browse', 'examples'], ['write', 'the guide']],
  other: [['read', 'the task'], ['think', ''], ['write', 'the result'], ['read', 'the result']],
}));
/** What the lead thinks of when the list runs short. */
const IDEAS = Object.freeze(/** @type {Record<string, string[]>} */ ({
  design: ['Empty states', 'Icons for the menu', 'Page for one course'],
  frontend: ['Search in the list', 'Faster first page', 'Sorting by date'],
  backend: ['Monthly report', 'Limits for uploads', 'Faster search'],
  mobile: ['Offline lessons', 'Dark mode in the app', 'Reminder at nine'],
  testing: ['Check payments again', 'Try it on old phones', 'Sign-in on a slow line'],
  writing: ['Guide for teachers', 'Release notes', 'Answers to questions'],
  other: ['Tidy the project', 'Update the tools', 'Collect feedback'],
}));
const ORDER = Object.freeze([['design', 'Design'], ['frontend', 'Build'], ['backend', 'Build'], ['testing', 'Test']]);

/**
 * @param {{team:TeamMember[],tasks:WallTask[],seed?:number,onToss:(from:string, to:string) => void,onSay:(id:string, text:string) => void,onNews:(id:string, text:string, title?:string) => void}} options
 */
export function createSim({ team, tasks, seed = 7, onToss, onSay, onNews }) {
  let dice = seed * 7919 + 1, last = Math.max(0, ...tasks.map(task => Number(task.id) || 0)), changed = false;
  const roll = () => { dice = (dice * 16807) % 2147483647; return dice / 2147483647; };
  const between = (/** @type {number} */ low, /** @type {number} */ high) => low + roll() * (high - low);
  const people = team.map(member => ({ ...member })), list = tasks.map(task => ({ ...task }));
  const lead = /** @type {TeamMember} */ (people.find(member => member.lead));
  /** @type {Map<string, {step:number,left:number}>} */
  const progress = new Map(people.map(member => [member.id, { step: Math.floor(roll() * 4), left: between(3, 9) }]));
  /** @type {string[]} */
  const orders = [];
  const own = (/** @type {string} */ id) => /** @type {{step:number,left:number}} */ (progress.get(id));
  const does = (/** @type {TeamMember} */ member, /** @type {TeamMember['doing']} */ doing, about = '') => { member.doing = doing; member.about = about; changed = true; };
  const move = (/** @type {WallTask} */ task, /** @type {WallTask['status']} */ status, /** @type {string} */ by) => { task.status = status; task.by = by; changed = true; };
  const add = (/** @type {string} */ title, /** @type {TeamMember} */ member) => { list.push({ id: String(++last), title, status: 'planning', agent: member.id, by: lead.id }); changed = true; };
  const working = (/** @type {string} */ id) => list.find(task => task.agent === id && task.status === 'in_progress');

  /** @param {TeamMember} member */
  function work(member) {
    const mine = own(member.id), task = working(member.id), steps = STEPS[member.kind] ?? STEPS.other;
    if (!task) { if (member.doing !== 'idle') does(member, 'idle'); mine.left = 4; return; }
    if (member.doing !== 'ask' && mine.step < steps.length && roll() < 0.045) { does(member, 'ask', 'a small question'); onNews(member.id, 'has a question about', task.title); mine.left = 8; return; }
    if (mine.step >= steps.length) {
      move(task, 'in_review', member.id); does(member, 'idle'); onNews(member.id, 'finished', task.title); mine.step = 0; mine.left = between(6, 10);
      return;
    }
    does(member, ...steps[mine.step++]); mine.left = between(4, 9);
  }

  /** The lead first looks at finished work, then hands out tasks, then plans new ones. */
  function manage() {
    const mine = own(lead.id), order = orders.shift();
    if (order) {
      const members = ORDER.map(([kind, verb]) => ({ verb, member: people.find(item => item.kind === kind) })).filter(item => item.member);
      const chosen = members.length ? members.slice(0, 1).concat(members.slice(-2)) : [{ verb: 'Do', member: people.find(item => !item.lead) }];
      for (const { verb, member } of new Set(chosen)) add(`${verb}: ${order}`, /** @type {TeamMember} */ (member));
      does(lead, 'plan', 'your order'); onSay(lead.id, `${chosen.length === 1 ? 'One task' : `${chosen.length} tasks`} on the wall. We start now.`); onNews(lead.id, 'made tasks from your order'); mine.left = 5;
      return;
    }
    const ready = list.find(task => task.status === 'in_review');
    if (ready && lead.doing !== 'read') { does(lead, 'read', 'a report'); mine.left = 4; return; }
    if (ready) { move(ready, 'done', lead.id); onNews(lead.id, 'accepted', ready.title); mine.left = 7; does(lead, 'plan', 'the next steps'); prune(); return; }
    const free = people.find(member => !member.lead && !working(member.id) && list.some(task => task.agent === member.id && task.status === 'planning'));
    if (free) {
      const task = /** @type {WallTask} */ (list.findLast(item => item.agent === free.id && item.status === 'planning'));
      move(task, 'in_progress', lead.id); onToss(lead.id, free.id); onNews(lead.id, `gave ${free.name}`, task.title);
      does(lead, 'talk', free.name); own(free.id).step = 0; own(free.id).left = 1.4; mine.left = 3.5;
      return;
    }
    const poor = people.find(member => !member.lead && !list.some(task => task.agent === member.id && task.status !== 'done'));
    if (poor) { const ideas = IDEAS[poor.kind] ?? IDEAS.other; add(ideas[Math.floor(roll() * ideas.length)], poor); does(lead, 'plan', 'new work'); mine.left = 6; return; }
    does(lead, roll() < 0.5 ? 'plan' : 'write', roll() < 0.5 ? 'the week' : 'a note'); mine.left = between(5, 9);
  }
  /** The wall has room for a few finished cards. */
  function prune() { const done = list.filter(task => task.status === 'done'); for (const task of done.slice(0, Math.max(0, done.length - 5))) list.splice(list.indexOf(task), 1); }

  return {
    /** @returns {{team:TeamMember[],tasks:WallTask[]}} */
    state: () => ({ team: people.map(member => ({ ...member })), tasks: list.map(task => ({ ...task })) }),
    task: working,
    /** Lets time pass. Answers whether anything changed. @param {number} seconds */
    step(seconds) {
      changed = false;
      for (const member of people) { const mine = own(member.id); mine.left -= seconds; if (mine.left <= 0) { if (member.lead) manage(); else work(member); } }
      return changed;
    },
    /** @param {string} text */
    order(text) { orders.push(text); own(lead.id).left = Math.min(own(lead.id).left, 1.6); does(lead, 'read', 'your order'); },
  };
}
