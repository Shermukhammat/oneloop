// @ts-check

/**
 * Stands in for the server inside the page. It loads before the app, which asks
 * the same questions as always; the answers come from the example projects in
 * offices.json, whose teams work by themselves (sim.js). Orders and tasks can be
 * changed. Nothing is saved, so a reload starts the day again.
 */

import { COLORS } from './src/features/office/looks.js';
import { createSim } from './sim.js';

const network = window.fetch.bind(window);
const PERSON = Object.freeze({ id: 'you', username: 'you', name: 'You' });
const STARTED = Math.floor(Date.now() / 1000), TICK_MS = 250, DAY = 86_400;
const STATUSES = Object.freeze(/** @type {const} */ ({ planning: 'planning', in_progress: 'inProgress', in_review: 'inReview', done: 'done' }));
const PLACES = Object.freeze({ planning: 'queue', in_progress: 'build', in_review: 'review', done: 'done' });

/** @typedef {import('./sim.js').Task} Task */
/** @typedef {ReturnType<typeof openProject>} Project */

/** The page's streams of live updates. @type {Set<Source>} */
const sources = new Set();
/** Takes the place of `EventSource`, whose events come from this page. */
class Source extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  constructor(/** @type {string} */ url) {
    super();
    this.url = url; this.path = new URL(url, location.href).pathname; this.readyState = Source.CONNECTING;
    void ready.then(() => {
      if (this.readyState === Source.CLOSED) return;
      this.readyState = Source.OPEN; sources.add(this); this.dispatchEvent(new Event('open'));
      if (this.path === '/api/events') this.tell('hint', { kind: 'ready', userId: PERSON.id });
      else for (const project of projects) if (this.path === livePath(project)) this.tell('state', live(project));
    });
  }
  close() { this.readyState = Source.CLOSED; sources.delete(this); }
  /** @param {string} type @param {unknown} body */
  tell(type, body) { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(body) })); }
}
const tell = (/** @type {string} */ path, /** @type {string} */ type, /** @type {unknown} */ body) => { for (const source of [...sources]) if (source.path === path) source.tell(type, body); };

// ---- the example projects ----

/** @param {any} office one project of offices.json @param {number} index */
function openProject(office, index) {
  const id = `project-${index + 1}`;
  /** @type {import('./src/features/office/model.js').Agent[]} */
  const agents = [];
  const teams = office.teams.map((/** @type {any} */ team, /** @type {number} */ i) => {
    const own = { id: `${id}-team-${i + 1}`, name: team.name, revision: 1, chat: { personId: PERSON.id, person: PERSON.name, connectionId: `${id}-folder`, lastSeenAt: STARTED } };
    for (const [seat, agent] of team.agents.entries()) {
      const handle = agent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      agents.push({ brief: '', color: COLORS[agents.length % 8].value, look: {}, model: null, ...agent, id: `${id}-agent-${agents.length + 1}`, teamId: own.id, lead: seat === 0, handle, revision: 1, runsToday: 0, tokensToday: 0 });
    }
    return own;
  });
  const project = { id, prefix: office.prefix, name: office.name, accent: office.accent, logoUrl: office.logo ? new URL(office.logo, import.meta.url).href : null, teams, agents, sim: /** @type {ReturnType<typeof createSim>} */ (/** @type {unknown} */ (null)) };
  const changed = (/** @type {Task} */ task, entityType = 'task', entityId = task.id, entityRevision = task.revision) => tell('/api/events', 'hint', { kind: 'activity.changed', projectId: id, taskId: task.id, entityType, entityId, entityRevision });
  project.sim = createSim({
    id, prefix: office.prefix, agents, teams, tasks: office.tasks, person: PERSON, seed: index + 7,
    onMoment: moment => tell(livePath(project), 'moment', moment), onTask: task => changed(task), onReport: (task, report) => changed(task, 'comment', report.id, 1),
  });
  return project;
}
/** @type {Project[]} */
let projects = [];
const ready = network(new URL('offices.json', import.meta.url)).then(answer => answer.json()).then((/** @type {any[]} */ offices) => {
  projects = offices.map(openProject);
  setInterval(() => { if (!document.hidden) for (const project of projects) if (project.sim.step(TICK_MS / 1000)) tell(livePath(project), 'state', live(project)); }, TICK_MS);
});
const livePath = (/** @type {{id:string}} */ project) => `/api/projects/${project.id}/office/live`;
const live = (/** @type {Project} */ project) => ({ people: project.sim.people, teams: project.sim.teams() });

// ---- answers, in the server's own shapes ----

/** Ends a request with an error. */
class Refusal extends Error { constructor(/** @type {number} */ status, /** @type {string} */ code, /** @type {string} */ message) { super(message); this.status = status; this.code = code; } }
const notFound = () => new Refusal(404, 'not_found', 'Resource was not found');
const projectOf = (/** @type {string|null} */ name) => { const found = name === null ? projects[0] : projects.find(project => project.id === name || project.prefix === name); if (!found) throw notFound(); return found; };
const taskOf = (/** @type {string} */ name) => { for (const project of projects) { const task = project.sim.tasks.find(item => item.id === name || item.key === name); if (task) return { project, task }; } throw notFound(); };
const userOf = (/** @type {string} */ id) => (id === PERSON.id ? PERSON : projects.flatMap(project => project.agents).find(agent => agent.id === id));

const card = (/** @type {Project} */ project, /** @type {Task} */ task) => ({
  id: task.id, projectId: project.id, trackId: `${project.id}-track`, epicId: null, taskNumber: task.number, taskKey: task.key, title: task.title, status: task.status, position: task.position, deadline: null,
  createdAt: task.createdAt, updatedAt: task.updatedAt, startedAt: task.startedAt, completedAt: task.completedAt, completionOrder: task.completedAt === null ? null : task.revision, revision: task.revision,
  assigneeIds: task.agentId ? [task.agentId] : [], activeBlock: null, checklistDone: 0, checklistTotal: 0, checklistVersion: 0,
});
const details = (/** @type {Project} */ project, /** @type {Task} */ task) => ({ ...card(project, task), description: task.details, checklist: [] });
const counts = (/** @type {Project} */ project) => ({ ...Object.fromEntries(Object.entries(STATUSES).map(([status, name]) => [name, project.sim.tasks.filter(task => task.status === status).length])), blocked: 0 });
/** One column of the Board, with the filters of a request. @param {Project} project @param {string} status @param {URLSearchParams} query */
function column(project, status, query) {
  const words = query.get('search')?.toLowerCase(), who = query.get('assigneeIds')?.split(',') ?? [], nobody = query.get('noAssignee') === 'true', any = !who.length && !nobody;
  const items = query.get('blocked') === 'true' || query.get('epicIds') ? [] : project.sim.tasks.filter(task => task.status === status && (!words || `${task.key} ${task.title}`.toLowerCase().includes(words)) && (any || (task.agentId ? who.includes(task.agentId) : nobody)));
  items.sort((a, b) => (status === 'done' ? Number(b.completedAt) - Number(a.completedAt) : a.position - b.position));
  return { items: items.map(task => card(project, task)), nextCursor: null, total: items.length };
}
const columns = (/** @type {Project} */ project, /** @type {URLSearchParams} */ query) => Object.fromEntries(Object.entries(STATUSES).map(([status, name]) => [name, column(project, status, query)]));
const lanes = (/** @type {Project} */ project) => {
  const { blocked, ...section } = counts(project), day = (/** @type {number} */ days) => new Date(Date.now() + days * DAY * 1000).toISOString().slice(0, 10);
  return { sections: [{ trackId: `${project.id}-track`, epicId: null, ...section }], overdue: 0, firstDay: null, lastDay: null, open: project.sim.tasks.filter(task => task.status !== 'done').map(task => card(project, task)), late: [], days: { from: day(-120), to: day(165), sections: [] }, limits: { days: 400, marks: 400, changeDays: 3660 } };
};
const track = (/** @type {Project} */ project) => ({ id: `${project.id}-track`, projectId: project.id, name: 'Work', position: 0, revision: 1 });

function bootstrap(/** @type {URLSearchParams} */ query) {
  const view = query.get('view') ?? 'metadata', named = query.get('taskId'), open = named ? taskOf(named) : null, project = open?.project ?? projectOf(query.get('projectId')), board = view === 'board' ? columns(project, query) : null;
  return {
    limits: { maxAttachmentBytes: 26_214_400, maxAttachmentsPerTask: 25, maxAvatarBytes: 5_242_880 }, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    users: [{ ...PERSON, isAdmin: true, isAgent: false, isActive: true, avatarUrl: null, revision: 1 }, ...projects.flatMap(item => item.agents).map(agent => ({ id: agent.id, username: agent.handle, name: agent.name, isAdmin: false, isAgent: true, isActive: true, avatarUrl: null, revision: 1 }))],
    session: { userId: PERSON.id, username: PERSON.username, name: PERSON.name, isAdmin: true },
    projects: projects.map(item => ({ id: item.id, name: item.name, taskPrefix: item.prefix, earlierPrefixes: [], revision: 1, manageRoadmap: true, manageBoard: true, hasOffice: true })),
    memberships: projects.flatMap(item => item.agents.map(agent => ({ projectId: item.id, userId: agent.id, manageRoadmap: false, manageBoard: false, revision: 1 }))),
    tracks: [track(project)], epics: [], milestones: [], tasks: open ? [details(project, open.task)] : board ? Object.values(board).flatMap(item => item.items) : [],
    inboxUnreadCount: 0, selectedProjectId: project.id, view, boardCounts: counts(project), boardPages: board ? Object.fromEntries(Object.entries(STATUSES).map(([status, name]) => [status, { nextCursor: null, total: board[name].total }])) : {},
    ...(board ? { boardFilter: { search: query.get('search'), trackIds: [], epicIds: [], assigneeIds: query.get('assigneeIds')?.split(',') ?? [], noAssignee: query.get('noAssignee') === 'true', blocked: query.get('blocked') === 'true' } } : {}),
    ...(view === 'roadmap' ? { roadmap: lanes(project) } : {}), poolCounts: {}, syncCursor: 'example',
  };
}
const office = (/** @type {Project} */ project) => ({
  canManage: true, canOpen: true,
  office: {
    projectId: project.id, accent: project.accent, logoUrl: project.logoUrl, revision: 1, teams: project.teams, agents: project.agents, runs: project.sim.runs, messages: project.sim.messages,
    tasks: project.sim.tasks.map(task => ({ id: task.id, key: task.key, number: task.number, title: task.title, status: task.status, blocked: false, assigneeIds: task.agentId ? [task.agentId] : [] })),
    connections: [{ id: `${project.id}-folder`, name: project.name.toLowerCase().replaceAll(' ', '-'), personId: PERSON.id, person: PERSON.name, createdAt: STARTED - DAY, lastUsedAt: STARTED, setupExpiresAt: null }],
  },
});
const reports = (/** @type {Project} */ project, /** @type {Task} */ task) => task.reports.map(({ id, agentId, text, at }) => ({ id, projectId: project.id, taskId: task.id, authorId: agentId, authorName: userOf(agentId)?.name ?? '', rootId: id, replyToId: null, content: text, mentions: [], createdAt: at, editedAt: null, deletedAt: null, revision: 1 }));
const activity = (/** @type {Project} */ project, /** @type {Task} */ task) => ({
  visits: task.past.map(({ by, from, to, at, revision }) => ({
    place: PLACES[/** @type {keyof typeof PLACES} */ (to)],
    entries: [{ card: {
      id: `${task.id}-${revision}`, projectId: project.id, entityType: 'task', entityId: task.id, taskId: task.id, actorUserId: by, actorName: userOf(by)?.name ?? '', actorMcpGrantId: null, actorAppName: null, entityRevision: revision, createdAt: at,
      ...(from ? { eventType: 'task.moved', fieldKey: 'status', before: from, after: to, metadata: { position: 0 } } : { eventType: 'task.created', fieldKey: null, before: null, after: { status: to }, metadata: { sourcePoolItemId: null } }),
    } }],
  })),
});

/** What the app reads, by its address. @type {[RegExp, (name:string, query:URLSearchParams) => unknown][]} */
const READS = [
  [/^auth\/me$/, () => ({ user: { id: PERSON.id, username: PERSON.username, displayName: PERSON.name, isAdmin: true, avatarUrl: null }, sessionId: 'example', authenticatedAt: STARTED, mustChangePassword: false })],
  [/^auth\/sessions$/, () => ({ sessions: [{ id: 'example', createdAt: STARTED, lastActivityAt: STARTED, absoluteExpiresAt: STARTED + 30 * DAY, clientName: null, clientIp: '127.0.0.1', userAgent: navigator.userAgent, current: true }] })],
  [/^auth\/apps$/, () => ({ apps: [] })],
  [/^bootstrap$/, (_, query) => bootstrap(query)],
  [/^users$/, () => ({ users: [{ id: PERSON.id, username: PERSON.username, displayName: PERSON.name, isAdmin: true, isActive: true, mustChangePassword: false, revision: 1, avatarUrl: null }], nextCursor: null })],
  [/^inbox$/, () => ({ items: [], nextCursor: null, unreadCount: 0, filteredCount: 0 })],
  [/^event-names$/, () => []],
  [/^projects\/([^/]+)\/office$/, name => office(projectOf(name))],
  [/^projects\/([^/]+)\/board-view$/, (name, query) => { const project = projectOf(name); return { projectId: project.id, ...columns(project, query), counts: counts(project) }; }],
  [/^projects\/([^/]+)\/board$/, (name, query) => column(projectOf(name), query.get('status') ?? '', query)],
  [/^projects\/([^/]+)\/counts$/, name => counts(projectOf(name))],
  [/^projects\/([^/]+)\/roadmap\/lanes$/, name => { const project = projectOf(name); return { projectId: project.id, tracks: [track(project)], epics: [], milestones: [], lanes: lanes(project) }; }],
  [/^projects\/([^/]+)\/knowledge$/, () => ({ state: 'unconnected', syncing: false, folder: null, checkedAt: null, skippedFiles: 0, files: [] })],
  [/^projects\/[^/]+\/pool$/, () => ({ items: [], nextCursor: null, total: 0 })],
  [/^tasks\/([^/]+)$/, name => { const { project, task } = taskOf(name); return details(project, task); }],
  [/^tasks\/([^/]+)\/attachments$/, () => ({ items: [] })],
  [/^tasks\/([^/]+)\/activity$/, name => { const { project, task } = taskOf(name); return activity(project, task); }],
  [/^discussion\/tasks\/([^/]+)\/comments$/, name => { const { project, task } = taskOf(name), items = reports(project, task); return { items, context: [], replyCounts: Object.fromEntries(items.map(item => [item.id, 0])), nextCursor: null }; }],
];
/** What can be changed here. @type {Record<string, (payload:any) => Record<string, unknown>>} */
const CHANGES = {
  'office.order': ({ projectId, teamId, agentId = null, text }) => { const project = projectOf(projectId), message = project.sim.order(teamId ?? project.teams[0].id, agentId, text); return { entityType: 'officeMessage', id: message.id, projectId: project.id }; },
  'office.order.cancel': ({ messageId }) => { const project = projects.find(item => item.sim.cancel(messageId)); if (!project) throw new Refusal(412, 'precondition_failed', 'The team has read this order already'); return { entityType: 'officeMessage', id: messageId, projectId: project.id }; },
  'task.create': ({ projectId, title, description = '', status = 'planning', assigneeIds = [] }) => { const project = projectOf(projectId), task = project.sim.create(PERSON, title, { details: description, agent: project.agents.find(agent => assigneeIds.includes(agent.id)) ?? null }); if (status !== 'planning') project.sim.move(task, status, PERSON); return { entityType: 'task', ...details(project, task) }; },
  'task.move': ({ taskId, status }) => { const { project, task } = taskOf(taskId); project.sim.move(task, status, PERSON); return { entityType: 'task', ...details(project, task) }; },
};

/** @param {URL} url @param {RequestInit} [request] */
async function answer(url, request = {}) {
  await ready;
  const path = url.pathname.slice('/api/'.length), headers = { 'Content-Type': 'application/json', Date: new Date().toUTCString() };
  try {
    /** @type {unknown} */
    let body;
    if ((request.method ?? 'GET') === 'GET') {
      const read = READS.map(([address, run]) => ({ found: address.exec(path), run })).find(item => item.found);
      if (!read?.found) throw notFound();
      body = read.run(decodeURIComponent(read.found[1] ?? ''), url.searchParams);
    } else {
      const { operation, payload } = path === 'commands' ? JSON.parse(String(request.body)) : { operation: '', payload: null };
      if (!Object.hasOwn(CHANGES, operation)) throw new Refusal(412, 'precondition_failed', 'This is an example: only orders and tasks change here');
      body = { entities: [CHANGES[operation](payload)], events: [], replayed: false };
    }
    return new Response(JSON.stringify(body), { headers });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return new Response(JSON.stringify({ error: { code: error.code, message: error.message } }), { status: error.status, headers });
  }
}

window.fetch = (input, request) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.pathname === '/healthz') return Promise.resolve(new Response('{"status":"ok","version":"example"}'));
  return url.pathname.startsWith('/api/') ? answer(url, request) : network(input, request);
};
window.EventSource = /** @type {any} */ (Source);
// Without an address after `#` the app reads one from the path, and a static host may keep the page in a folder.
if (!location.hash) history.replaceState(history.state, '', '#/');
