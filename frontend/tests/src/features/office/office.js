// An office as the server sends it, for the tests: two teams, four tasks, one connected folder.

const agent = (id, teamId, name, more = {}) => ({
  id, teamId, lead: false, name, handle: name.toLowerCase(), role: 'Web developer', kind: 'frontend', brief: '', color: '#4f8fe0', look: { hair: 'bob' }, model: null, revision: 3, runsToday: 0, tokensToday: 0, ...more,
});
const task = (id, title, status, assigneeIds = []) => ({ id, key: `SHOP-${id.slice(1)}`, number: Number(id.slice(1)), title, status, blocked: false, assigneeIds });

/** @param {Partial<import('../../../../src/features/office/model.js').Office>} [changes] */
export const office = (changes = {}) => ({
  projectId: 'p1', accent: '#4c8f7a', logoUrl: null, revision: 7,
  teams: [{ id: 't1', name: 'Product', revision: 2, chat: { personId: 'u1', person: 'Dana', connectionId: 'c1', lastSeenAt: 900 } }, { id: 't2', name: 'Marketing', revision: 5, chat: null }],
  agents: [
    agent('a1', 't1', 'Robin', { lead: true, role: 'Project manager', kind: 'lead' }), agent('a2', 't1', 'Mina', { runsToday: 2, tokensToday: 81_240 }), agent('a3', 't1', 'Theo', { role: 'Server developer', kind: 'backend', color: '#3f9e78', model: 'haiku' }),
    agent('a4', 't2', 'Kim', { lead: true, role: 'Marketing lead', kind: 'lead', color: '#d8574f' }), agent('a5', 't2', 'Lou', { role: 'Writer', kind: 'writing' }),
  ],
  tasks: [task('k1', 'Pricing API', 'in_review', ['a3']), task('k2', 'Build the pricing page', 'in_progress', ['a2']), task('k3', 'Yearly discount', 'planning'), task('k4', 'Dana’s own', 'planning', ['u1'])],
  runs: [], connections: [{ id: 'c1', name: 'shop on laptop', personId: 'u1', person: 'Dana', createdAt: 800, lastUsedAt: 990, setupExpiresAt: null }],
  messages: [
    { id: 'm1', kind: 'order', authorId: 'u1', author: 'Dana', personId: 'u1', teamId: 't1', agentId: null, body: 'Build the pricing page', createdAt: 700, takenAt: 701 },
    { id: 'm2', kind: 'talk', authorId: 'a1', author: 'Robin', personId: 'u1', teamId: 't2', agentId: null, body: 'Please write a launch post.', createdAt: 940, takenAt: null },
  ],
  ...changes,
});

export const live = () => ({
  people: { a1: { doing: 'read', about: 'plan.md', taskId: null, since: 940 }, a2: { doing: 'write', about: 'Page.jsx', taskId: 'k2', since: 980 } },
  teams: { t1: { busy: true, listening: false } },
});
