// @ts-check

/** What an agent can be doing: the words, the icon and the state colour. The name tags and the team list share them. */

/** @typedef {import('./actor.js').Doing} Doing */
/** @typedef {'work'|'rest'|'wait'|'ask'|'fail'} Tone */

const icon = (/** @type {string} */ body) => `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** `alone` stands by itself; `about` goes before what the work is about. */
export const DOINGS = Object.freeze(/** @type {Record<Doing, {tone:Tone,alone:string,about:string,icon:string}>} */ ({
  idle: { tone: 'rest', alone: 'Free', about: 'Free', icon: icon('<path d="M3 6.2h7.6v3.9A2.9 2.9 0 0 1 7.7 13H5.9A2.9 2.9 0 0 1 3 10.1zM10.6 7.2h1a1.7 1.7 0 0 1 0 3.4h-1M5.4 2.4v1.4M8.2 2.4v1.4"/>') },
  write: { tone: 'work', alone: 'Writing', about: 'Writing', icon: icon('<path d="m10.7 2.7 2.6 2.6-7.7 7.7-3.1.5.5-3.1zM9.1 4.3l2.6 2.6"/>') },
  run: { tone: 'work', alone: 'Running a command', about: 'Running', icon: icon('<rect x="1.9" y="2.9" width="12.2" height="10.2" rx="1.8"/><path d="m4.7 6 2 2-2 2M8.5 10.1h2.9"/>') },
  test: { tone: 'work', alone: 'Running tests', about: 'Testing', icon: icon('<path d="M6.1 2.3h3.8M7 2.3v4l-3.7 5.6a1.2 1.2 0 0 0 1 1.9h7.4a1.2 1.2 0 0 0 1-1.9L9 6.3v-4M5.2 9.8h5.6"/>') },
  read: { tone: 'work', alone: 'Reading', about: 'Reading', icon: icon('<path d="M3.8 2.2h5.4l3 3v8.6H3.8zM9 2.3v3.1h3.1M6.1 8.4h3.8M6.1 11h3.8"/>') },
  search: { tone: 'work', alone: 'Searching', about: 'Looking for', icon: icon('<circle cx="7" cy="7" r="4.6"/><path d="m10.5 10.5 3.2 3.2"/>') },
  browse: { tone: 'work', alone: 'On the web', about: 'On', icon: icon('<circle cx="8" cy="8" r="5.8"/><path d="M2.2 8h11.6M8 2.2c1.7 1.6 2.6 3.6 2.6 5.8S9.7 12.2 8 13.8C6.3 12.2 5.4 10.2 5.4 8S6.3 3.8 8 2.2z"/>') },
  think: { tone: 'work', alone: 'Thinking', about: 'Thinking about', icon: icon('<path d="M3.6 8h.01M8 8h.01M12.4 8h.01" stroke-width="2.6"/>') },
  plan: { tone: 'work', alone: 'Planning', about: 'Planning', icon: icon('<path d="M2.4 3h3v10h-3zM6.5 3h3v6.2h-3zM10.6 3h3v8.2h-3z"/>') },
  design: { tone: 'work', alone: 'Designing', about: 'Designing', icon: icon('<path d="M8 2.3 11.6 8l-2.5 4.2H6.9L4.4 8zM8 2.3v4.9M5.7 14h4.6"/><circle cx="8" cy="8.2" r="1"/>') },
  talk: { tone: 'work', alone: 'Reporting', about: 'Talking to', icon: icon('<path d="M2.3 3.3h11.4v7.6H7.4l-3 2.5v-2.5H2.3z"/>') },
  wait: { tone: 'wait', alone: 'Waiting', about: 'Waiting for', icon: icon('<circle cx="8" cy="8" r="5.8"/><path d="M8 4.9V8l2.1 1.5"/>') },
  ask: { tone: 'ask', alone: 'Needs you', about: 'Needs you:', icon: icon('<circle cx="8" cy="8" r="5.8"/><path d="M6.4 6.5a1.65 1.65 0 1 1 2.4 1.5c-.5.3-.8.6-.8 1.1M8 11.1h.01"/>') },
  fail: { tone: 'fail', alone: 'Hit an error', about: 'Failed:', icon: icon('<path d="M8 2.7 14 13H2zM8 6.7v2.8M8 11.2h.01"/>') },
}));

/**
 * One line about the work, such as "Writing sign-in.rs".
 * @param {Doing} doing
 * @param {string} [about] a file, a command, a name
 */
export function words(doing, about = '') {
  const own = DOINGS[doing] ?? DOINGS.idle;
  return about ? `${own.about} ${about}` : own.alone;
}
