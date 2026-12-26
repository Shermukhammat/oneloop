// @ts-check

/** What the office page knows: the server's office and its live stream, as the 3D office and the list beside it show them. */

import { statusLabel } from '../../data/wire.js';
import { DOINGS, words } from './doing.js';
import { lookOf } from './looks.js';

/**
 * @typedef {'lead'|'design'|'frontend'|'backend'|'mobile'|'testing'|'writing'|'other'} Kind
 * @typedef {{id:string,teamId:string,lead:boolean,name:string,handle:string,role:string,kind:Kind,brief:string,color:string,look:import('./looks.js').Look,model:string|null,revision:number,runsToday:number,tokensToday:number}} Agent
 * @typedef {{personId:string,person:string,connectionId:string,lastSeenAt:number}} Chat the Claude Code chat that leads a team now
 * @typedef {{id:string,name:string,revision:number,chat:Chat|null}} Team
 * @typedef {{id:string,key:string,number:number,title:string,status:'planning'|'in_progress'|'in_review'|'done',blocked:boolean,assigneeIds:string[]}} Task
 * @typedef {{id:string,agentId:string,taskId:string|null,startedAt:number,endedAt:number|null,outcome:string|null,tokens:number|null}} Run
 * @typedef {{id:string,name:string,personId:string,person:string,createdAt:number,lastUsedAt:number|null,setupExpiresAt:number|null}} Connection a folder, or a setup command that nobody has run yet
 * @typedef {{id:string,kind:'order'|'answer'|'talk',authorId:string,author:string,personId:string,teamId:string,agentId:string|null,body:string,createdAt:number,takenAt:number|null}} Message
 * @typedef {{projectId:string,accent:string,logoUrl:string|null,revision:number,teams:Team[],agents:Agent[],tasks:Task[],runs:Run[],connections:Connection[],messages:Message[]}} Office
 * @typedef {{canManage:boolean,canOpen:boolean,office:Office|null}} OfficePage
 * @typedef {{doing:import('./doing.js').Doing,about:string,taskId:string|null,since:number}} Act
 * @typedef {{people:Record<string, Act>,teams:Record<string, {busy:boolean,listening:boolean}>}} Live whoever it leaves out is free, and a team it leaves out has no chat
 */

/** @type {Live} */
export const QUIET = Object.freeze({ people: Object.freeze({}), teams: Object.freeze({}) });
const FREE = Object.freeze({ doing: /** @type {const} */ ('idle'), about: '', taskId: null, since: 0 });

export const LIMITS = Object.freeze({ teams: 8, agents: 12, name: 40, role: 60, brief: 1000, message: 4000 });

/** The task wall's columns, as the Board calls them. */
const COLUMNS = Object.freeze([['planning', '#8b93a1'], ['in_progress', '#4f8fe0'], ['in_review', '#8f7be0'], ['done', '#4fae76']].map(([status, color]) => Object.freeze({ title: statusLabel(status), color })));

/** The kinds of work, which decide what lies on an agent's desk. @type {readonly {value:Kind,name:string}[]} */
export const KINDS = Object.freeze([
  { value: 'lead', name: 'Lead' }, { value: 'design', name: 'Design' }, { value: 'frontend', name: 'Web' }, { value: 'backend', name: 'Server' },
  { value: 'mobile', name: 'Mobile' }, { value: 'testing', name: 'Testing' }, { value: 'writing', name: 'Writing' }, { value: 'other', name: 'Other' },
]);
/** The models an agent can work with. An empty one follows the chat's. */
export const MODELS = Object.freeze([
  { value: '', name: 'Same as the chat' }, { value: 'fable', name: 'Fable' }, { value: 'opus', name: 'Opus' }, { value: 'sonnet', name: 'Sonnet' }, { value: 'haiku', name: 'Haiku' },
]);

/** @type {readonly [Kind, RegExp][]} */
const ROLE_WORDS = Object.freeze([
  ['testing', /\b(qa|test\w*|quality)\b/i], ['design', /\b(design\w*|ui|ux|illustrat\w*)\b/i], ['mobile', /\b(mobile|android|ios|flutter|kotlin|swift)\b/i],
  ['backend', /\b(back-?end|server|api|database|data|devops|infra\w*|security)\b/i], ['frontend', /\b(front-?end|web|website|react|browser)\b/i],
  ['writing', /\b(writ\w*|content|copy\w*|editor|translat\w*|seo|market\w*|sales|support|social)\b/i],
]);
/** The kind of work that a role's words name. @param {string} role @param {boolean} [lead] @returns {Kind} */
export function kindOf(role, lead = false) {
  if (lead || /\b(lead|manager|pm|head|director|boss|coordinator)\b/i.test(role)) return 'lead';
  return ROLE_WORDS.find(([, words]) => words.test(role))?.[0] ?? 'other';
}

/** @param {Office} office @param {string|null|undefined} id */
export const agentById = (office, id) => office.agents.find(agent => agent.id === id);
/** @param {Office} office @param {string|null|undefined} id */
export const teamById = (office, id) => office.teams.find(team => team.id === id);
/** @param {Office} office @param {string} teamId */
export const leadOf = (office, teamId) => office.agents.find(agent => agent.teamId === teamId && agent.lead);
/** @param {Live} live @param {string} id @returns {Act} */
export const actOf = (live, id) => live.people[id] ?? FREE;

/**
 * A desk for everybody: a lead has the first one of their room, whoever has a
 * desk keeps it, and somebody new gets the first free one.
 * @param {Agent[]} agents @param {Map<string, number>} [before]
 */
export function seatAgents(agents, before = new Map()) {
  /** @type {Map<string, number>} */
  const seats = new Map();
  for (const team of new Set(agents.map(agent => agent.teamId))) {
    const own = agents.filter(agent => agent.teamId === team), taken = new Set([0]);
    for (const agent of own) if (agent.lead) seats.set(agent.id, 0);
    for (const agent of own) {
      const seat = before.get(agent.id);
      if (!agent.lead && seat && !taken.has(seat)) { seats.set(agent.id, seat); taken.add(seat); }
    }
    for (const agent of own) if (!seats.has(agent.id)) { let seat = 1; while (taken.has(seat)) seat++; seats.set(agent.id, seat); taken.add(seat); }
  }
  return seats;
}

/**
 * The task an agent works on: the one their step belongs to, else one of
 * theirs that is in progress.
 * @param {Office} office @param {Live} live @param {Agent} agent
 */
export function taskOf(office, live, agent) {
  const { taskId } = actOf(live, agent.id);
  return office.tasks.find(task => task.id === taskId) ?? (agent.lead ? undefined : office.tasks.find(task => task.status === 'in_progress' && task.assigneeIds.includes(agent.id)));
}

/**
 * The state of the 3D office. A team's wall has the tasks of its agents, the
 * first team's also those of nobody; people's own tasks stay on the Board.
 * Cards move by themselves while no chat leads the team.
 * @param {{name:string,office:Office,live:Live,seats:Map<string, number>,logo:any}} options
 * @returns {import('./scene.js').OfficeState}
 */
export function officeState({ name, office, live, seats, logo }) {
  const people = office.agents.map(agent => {
    const { doing, about } = actOf(live, agent.id);
    return { id: agent.id, team: agent.teamId, seat: seats.get(agent.id) ?? 0, lead: agent.lead, name: agent.name, role: agent.role, kind: agent.kind, color: agent.color, look: lookOf(agent), doing, about };
  });
  /** @type {import('./cast.js').WallTask[]} */
  const tasks = [];
  for (const task of office.tasks) {
    const agent = office.agents.find(item => task.assigneeIds.includes(item.id));
    if (!agent && task.assigneeIds.length) continue;
    const team = agent?.teamId ?? office.teams[0]?.id ?? '', lead = leadOf(office, team);
    const by = !live.teams[team] || task.status === 'in_progress' ? null : task.status === 'in_review' ? agent?.id ?? null : lead?.id ?? null;
    tasks.push({ id: task.id, team, title: task.title, status: task.status, agent: agent?.id ?? null, by });
  }
  return {
    brand: { name, accent: office.accent, logo },
    // the first room has the office's own colour, every other one its lead's
    teams: office.teams.map(({ id, name: title }, i) => ({ id, name: title, ...(i ? { accent: leadOf(office, id)?.color } : {}) })),
    people, tasks, columns: COLUMNS.map(column => ({ ...column })),
  };
}

/** How many agents there are and how many of them work now. @param {Office} office @param {Live} live */
export function headcount(office, live) {
  const busy = office.agents.filter(agent => DOINGS[actOf(live, agent.id).doing]?.tone === 'work').length;
  return `${office.agents.length} ${office.agents.length === 1 ? 'agent' : 'agents'}${busy ? `, ${busy} working` : ''}`;
}

/** What an agent does now, in words. @param {Act} act */
export const actWords = (act) => words(act.doing, act.about);

/** What an agent answers to someone who walks up to them. @param {Agent} agent @param {Act} act @param {Task|undefined} task */
export function greeting(agent, act, task) {
  if (act.doing === 'idle') return agent.lead ? 'I am free. What do you need?' : 'I am free. Do you have something for me?';
  if (act.doing === 'ask') return 'I need your answer in Claude Code.';
  return `${actWords(act)}${task ? ` for “${task.title}”` : ''}.${agent.lead ? ' What do you need?' : ''}`;
}

/**
 * How the Claude Code that leads a team is doing.
 * @param {Live} live @param {Team} team @param {string} me
 * @returns {{state:'work'|'ready'|'asleep'|'off',word:string,tip:string}}
 */
export function chatState(live, team, me) {
  const now = live.teams[team.id], whose = !team.chat ? 'Claude Code' : team.chat.personId === me ? 'Your Claude Code' : `${team.chat.person}’s Claude Code`;
  if (!now && !team.chat) return { state: 'off', word: 'Off', tip: 'No Claude Code leads this team now' };
  if (now?.busy) return { state: 'work', word: 'Working', tip: `${whose} leads this team` };
  if (now?.listening) return { state: 'ready', word: 'Ready', tip: `${whose} waits for orders` };
  return { state: 'asleep', word: 'Asleep', tip: `${whose} led this team last. It is closed or asleep.` };
}

/** @typedef {{text:string,connect?:boolean}} Note */
/**
 * What keeps an order from reaching a team at once, or null when nothing does.
 * Orders of one person never reach another person's chat.
 * @param {{office:Office,live:Live,me:string,teamId:string,agent?:Agent|null}} options `agent` is whom the order is for
 * @returns {Note|null}
 */
export function orderNote({ office, live, me, teamId, agent = null }) {
  const chat = teamById(office, teamId)?.chat, now = live.teams[teamId], lead = leadOf(office, teamId)?.name ?? 'The lead';
  if (!office.connections.some(item => item.personId === me && item.setupExpiresAt === null)) return { text: 'Orders wait until your Claude Code is connected.', connect: true };
  if (!chat) return { text: 'Type /office in Claude Code to start the team. Orders wait until then.' };
  if (chat.personId !== me) return { text: `${chat.person}’s Claude Code leads this team now. Your orders wait until you type /office in yours.` };
  if (!now || !now.busy && !now.listening) return { text: 'Claude Code is closed or asleep. Orders wait until it is back.' };
  return agent && !agent.lead ? { text: `${lead} passes it on to ${agent.name}.` } : null;
}

/** A person's or an agent's words as plain text, without Markdown's marks. @param {string} text */
export function plainText(text) {
  return text.replace(/\r/g, '').replace(/^```.*$/gm, '').replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/^[ \t]*(?:#{1,6}|>|[-*+])[ \t]+/gm, '')
    .replace(/(\*\*|__|`)(?=\S)([^\n]*?\S)\1/g, '$2').replace(/^\|?[ \t:|-]{3,}\|?$/gm, '').replace(/\n{2,}/g, '\n').trim();
}

/** @param {number} count tokens */
export function tokenText(count) {
  const short = (/** @type {number} */ value) => value.toFixed(value < 99.95 ? 1 : 0).replace(/\.0$/, '');
  return count < 1000 ? String(count) : count < 999_500 ? `${short(count / 1000)}k` : `${short(count / 1e6)}M`;
}

/** How long something has lasted. @param {number} seconds */
export function lasting(seconds) {
  const minutes = Math.floor(seconds / 60);
  return minutes < 1 ? 'less than a minute' : minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h${minutes < 600 && minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${Math.floor(minutes / 1440)} days`;
}
/** How long ago something was. @param {number} seconds */
export const ago = (seconds) => seconds < 60 ? 'just now' : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : seconds < 48 * 3600 ? `${Math.floor(seconds / 3600)}h ago` : `${Math.floor(seconds / 86_400)}d ago`;

/**
 * Who said something to whom.
 * @param {Office} office @param {Message} message @param {string} me
 * @returns {{from:string,to:string}} `to` is empty for an answer
 */
export function speakers(office, message, me) {
  const lead = leadOf(office, message.teamId)?.name ?? teamById(office, message.teamId)?.name ?? '';
  return {
    from: message.authorId === me ? 'You' : message.author,
    to: message.kind === 'answer' ? '' : message.kind === 'order' ? agentById(office, message.agentId)?.name ?? lead : lead,
  };
}
