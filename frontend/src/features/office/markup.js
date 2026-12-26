// @ts-check

/** The office page's markup. What an agent does right now has a place in it that the controller fills in, so a step of an agent never draws the list again. */

import { ICONS as SHARED } from '../../app/icons.js';
import { taskAddress } from '../../app/address.js';
import { escapeHtml as esc } from '../../app/markup.js';
import { toLegacyStatus } from '../../data/wire.js';
import { initials, onColor } from './looks.js';
import { MODELS, agentById, plainText, speakers, taskOf, tokenText } from './model.js';

const icon = (/** @type {string} */ body, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const ICONS = Object.freeze({
  walk: icon('<circle cx="8.6" cy="2.8" r="1.5"/><path d="M8.4 6 6 7.4v2.4M8.4 6l1.8 2.5 2.1.7M8.4 6 7.7 9.7l2 1.6.7 3M7.6 10.4l-.9 2.2-1.7 1.6"/>'),
  closer: icon('<path d="M8 3.2v9.6M3.2 8h9.6"/>'), farther: icon('<path d="M3.2 8h9.6"/>'),
  whole: icon('<path d="M2.6 6V3.6a1 1 0 0 1 1-1H6M10 2.6h2.4a1 1 0 0 1 1 1V6M13.4 10v2.4a1 1 0 0 1-1 1H10M6 13.4H3.6a1 1 0 0 1-1-1V10"/>'),
  send: icon('<path d="M8 13V3.4M3.8 7.4 8 3.2l4.2 4.2"/>'), chevron: icon('<path d="m4.5 6.3 3.5 3.5 3.5-3.5"/>', 12), more: '<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3.5" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="8" cy="12.5" r="1.2"/></svg>',
  plus: icon('<path d="M8 3v10M3 8h10"/>', 12), edit: icon('<path d="m10.7 2.7 2.6 2.6-7.7 7.7-3.1.5.5-3.1zM9.1 4.3l2.6 2.6"/>'), remove: icon('<path d="M2.8 4.4h10.4M6.2 4.2V2.8h3.6v1.4M4.2 4.6l.6 8.6h6.4l.6-8.6M6.8 7v3.8M9.2 7v3.8"/>'),
  plug: icon('<path d="M5.6 2.2v3M10.4 2.2v3M3.8 5.2h8.4v2.2a4.2 4.2 0 0 1-8.4 0zM8 11.6v2.2"/>'), team: icon('<circle cx="6" cy="5" r="2.5"/><path d="M1.5 13.5c.5-2.5 2-4 4.5-4s4 1.5 4.5 4M12.5 5v4M10.5 7h4"/>'),
  person: icon('<circle cx="8" cy="5.2" r="2.6"/><path d="M3 13.6c.5-2.7 2.3-4.2 5-4.2s4.5 1.5 5 4.2"/>'),
  settings: icon('<path d="M2 4.5h2.2M7.8 4.5H14M2 11.5h6.2M11.8 11.5H14"/><circle cx="6" cy="4.5" r="1.8"/><circle cx="10" cy="11.5" r="1.8"/>'), copy: icon('<rect x="5.4" y="5.4" width="8" height="8" rx="1.6"/><path d="M10.6 5.2V4a1.4 1.4 0 0 0-1.4-1.4H4A1.4 1.4 0 0 0 2.6 4v5.2A1.4 1.4 0 0 0 4 10.6h1.2"/>'),
  previous: icon('<path d="M9.8 4.2 6 8l3.8 3.8"/>'), next: icon('<path d="M6.2 4.2 10 8l-3.8 3.8"/>'), shuffle: icon('<path d="M2.2 4.6h2.2c3.6 0 3.6 6.8 7.2 6.8h2M2.2 11.4h2.2c1.3 0 2.1-.9 2.7-2M9 6.6c.6-1.1 1.4-2 2.7-2h1.9M11.6 2.6l2 2-2 2M11.6 9.4l2 2-2 2"/>'),
  close: icon('<path d="m4 4 8 8M12 4l-8 8"/>', 14),
});

/** A coloured mark with an agent's letters. @param {{name:string,color:string}} agent */
export const faceHtml = ({ name, color }, size = '') => `<span class="office-face${size ? ` is-${size}` : ''}" style="background:${esc(color)};color:${onColor(color)}" aria-hidden="true">${esc(initials(name))}</span>`;
export const MODEL_NAMES = Object.freeze(Object.fromEntries(MODELS.map(({ value, name }) => [value, name])));

/** The button that goes inside the office, or out of it again. @param {boolean} inside */
export const bossHtml = inside => (inside
  ? `<button type="button" class="office-boss is-on" data-office-action="walk" aria-keyshortcuts="Escape">${ICONS.walk}Leave</button>`
  : `<button type="button" class="office-boss" data-office-action="walk" aria-keyshortcuts="B" data-tip="Walk inside · B">${ICONS.walk}Boss mode</button>`);
/** The page's lasting frame: the 3D office with its controls, and the place of the list. @param {{canOrder:boolean}} options */
export const frameHtml = ({ canOrder }) => `
  <section class="office-stage" aria-label="Office">
    <div class="office-view" data-office-view></div>
    <div class="office-opening" data-office-opening role="status">Opening the office…</div>
    <div class="office-tools">
      <span data-office-boss>${bossHtml(false)}</span>
      <div class="office-zoom" role="toolbar" aria-label="View">
        <button type="button" data-office-action="closer" aria-label="Closer" data-tip="Closer">${ICONS.closer}</button>
        <button type="button" data-office-action="farther" aria-label="Farther" data-tip="Farther">${ICONS.farther}</button>
        <button type="button" data-office-action="whole" aria-label="Whole office" data-tip="Whole office">${ICONS.whole}</button>
      </div>
    </div>
    <p class="office-keys" data-office-keys hidden><span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd>walk</span><span><kbd>Shift</kbd>run</span><span>Drag to look</span><span><kbd>E</kbd>talk</span><span><kbd>Esc</kbd>leave</span></p>
    <div class="office-stick" data-office-stick hidden aria-hidden="true"><span></span></div>
    <button type="button" class="office-meet" data-office-action="meet" data-office-meet hidden><kbd>E</kbd><span></span></button>
    ${canOrder ? `<form class="office-order" data-office-order novalidate>
      <p class="office-note" data-office-note hidden></p>
      <div class="office-order-row">
        <button type="button" class="office-to" data-office-action="to" aria-haspopup="menu"><span>To</span> <b data-office-to></b>${ICONS.chevron}</button>
        <textarea name="text" rows="1" maxlength="4000" enterkeyhint="send" autocomplete="off"></textarea>
        <button type="submit" class="office-send" aria-label="Send the order" data-tip="Send · Enter">${ICONS.send}</button>
      </div>
    </form>` : ''}
  </section>
  <aside class="office-side" data-office-side aria-label="Agents" tabindex="-1"></aside>`;

/** @param {{title:string,text:string,control?:string}} options */
export const emptyHtml = ({ title, text, control = '' }) => `<div class="office-empty">${SHARED.office}<h2>${esc(title)}</h2><p>${esc(text)}</p>${control}</div>`;

/** @param {import('./model.js').OfficePage} page */
export function closedHtml({ canManage, canOpen }) {
  const text = 'A team of agents works here on the project’s tasks. You see what each of them does, and their lead turns your orders into tasks.';
  if (canOpen) return emptyHtml({ title: 'Open an office for this project', text, control: '<button type="button" class="btn primary" data-office-action="open">Open office</button>' });
  return emptyHtml({ title: 'This project has no office yet', text: canManage ? 'The project needs a track first. Someone who manages its Roadmap can add one.' : 'Someone who manages the project’s Board can open one.' });
}

/**
 * The teams with their agents, and what was said last.
 * @param {{office:import('./model.js').Office,live:import('./model.js').Live,me:string,picked:string|null,canManage:boolean,open:Set<string>}} options
 *   `picked` is the agent whose details show, `open` holds the messages that show in full
 */
export function sideHtml({ office, live, me, picked, canManage, open }) {
  const teams = office.teams.map(team => {
    const agents = office.agents.filter(agent => agent.teamId === team.id);
    return `<section class="office-team" aria-label="${esc(team.name)}">
      <div class="office-team-head">
        <button type="button" class="office-team-name" data-office-action="team" data-id="${esc(team.id)}" data-tip="Show the room"><span>${esc(team.name)}</span></button>
        <span class="office-chat" data-office-chat="${esc(team.id)}"></span>
        ${canManage ? `<button type="button" class="btn icon" id="office-team-${esc(team.id)}" data-office-action="team-menu" data-id="${esc(team.id)}" aria-haspopup="menu" aria-label="${esc(team.name)}: actions">${ICONS.more}</button>` : ''}
      </div>
      <ul>${agents.map(agent => `<li>${agentHtml(agent, agent.id === picked)}${agent.id === picked ? detailsHtml(office, live, agent, canManage) : ''}</li>`).join('')}</ul>
    </section>`;
  });
  const said = office.messages.slice().reverse().map(message => messageHtml(office, message, me, open));
  return `${teams.join('')}${said.length ? `<section class="office-latest" aria-label="Latest"><h2>Latest</h2><ol>${said.join('')}</ol></section>` : ''}`;
}

/** @param {import('./model.js').Agent} agent @param {boolean} picked */
const agentHtml = (agent, picked) => `<button type="button" class="office-agent" data-office-action="agent" data-id="${esc(agent.id)}" aria-expanded="${picked}">
  ${faceHtml(agent)}<span class="office-who"><b>${esc(agent.name)}</b><small>${esc(agent.role)}</small></span>
  <span class="office-does" data-office-does="${esc(agent.id)}"><i></i><span></span></span><span class="office-on" data-office-on="${esc(agent.id)}"></span></button>`;

/** @param {import('./model.js').Office} office @param {import('./model.js').Live} live @param {import('./model.js').Agent} agent @param {boolean} canManage */
function detailsHtml(office, live, agent, canManage) {
  const now = taskOf(office, live, agent), own = office.tasks.filter(task => task.status !== 'done' && task.assigneeIds.includes(agent.id) || task === now).slice(0, 6);
  const facts = [
    ['Now', `<span data-office-since="${esc(agent.id)}"></span>`],
    ['Model', esc(MODEL_NAMES[agent.model ?? ''] ?? agent.model)],
    ...(agent.runsToday ? [['Today', `${agent.runsToday} ${agent.runsToday === 1 ? 'job' : 'jobs'}${agent.tokensToday ? `, ${tokenText(agent.tokensToday)} tokens` : ''}`]] : []),
  ];
  return `<div class="office-details"><dl>${facts.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>
    ${own.length ? `<ul class="office-tasks" aria-label="Tasks">${own.map(task => `<li><a href="${esc(taskAddress(task.key))}">${SHARED[/** @type {keyof typeof SHARED} */ (`st_${toLegacyStatus(task.status)}`)] ?? ''}<span class="mono">${esc(task.key)}</span><span class="office-task-title">${esc(task.title)}</span></a></li>`).join('')}</ul>` : ''}
    ${canManage ? `<div class="office-details-actions"><button type="button" class="btn" data-office-action="address" data-id="${esc(agent.id)}">Give an order</button><button type="button" class="btn quiet" data-office-action="edit" data-id="${esc(agent.id)}">Edit</button></div>` : ''}</div>`;
}

/** @param {import('./model.js').Office} office @param {import('./model.js').Message} message @param {string} me @param {Set<string>} open */
function messageHtml(office, message, me, open) {
  const { from, to } = speakers(office, message, me), agent = agentById(office, message.authorId), text = plainText(message.body);
  const long = text.length > 190 || text.split('\n').length > 4, shown = open.has(message.id), waits = message.takenAt === null;
  return `<li class="office-message" data-kind="${esc(message.kind)}">${agent ? faceHtml(agent, 'small') : `<span class="office-face is-small is-person" aria-hidden="true">${esc(initials(message.author).slice(0, 1))}</span>`}
    <div><p class="office-message-head"><b>${esc(from)}</b>${to ? `<span>to ${esc(to)}</span>` : ''}<time data-office-ago="${esc(message.createdAt)}"></time></p>
    <p class="office-message-text${long && !shown ? ' is-short' : ''}">${esc(text)}</p>
    ${long || waits ? `<p class="office-message-foot">${waits ? '<span class="office-waits">Waits</span>' : ''}${long ? `<button type="button" data-office-action="message" data-id="${esc(message.id)}" aria-expanded="${shown}">${shown ? 'Show less' : 'Show more'}</button>` : ''}${waits && message.kind === 'order' && message.authorId === me ? `<button type="button" data-office-action="cancel" data-id="${esc(message.id)}">Cancel</button>` : ''}</p>` : ''}</div></li>`;
}

/**
 * The page's header.
 * @param {{office:import('./model.js').Office|null,canManage:boolean,connected:boolean,count:string}} options
 */
export function topbarHtml({ office, canManage, connected, count }) {
  if (!office) return '<h1>Office</h1>';
  const controls = canManage ? `<button type="button" class="btn${connected ? '' : ' primary'}" data-office-action="connect">${ICONS.plug}<span class="office-wide">${connected ? 'Claude Code' : 'Connect Claude Code'}</span></button>
    <button type="button" class="btn" data-office-action="add" data-id="${esc(office.teams[0]?.id)}" aria-label="Add an agent">${ICONS.plus} Agent</button>
    <button type="button" class="btn icon" data-office-action="menu" aria-haspopup="menu" aria-label="Office: actions">${ICONS.more}</button>` : '<span class="read-only-pill">read only</span>';
  return `<h1>Office</h1><span class="meta" data-office-count>${esc(count)}</span><div class="right office-bar">${controls}</div>`;
}
