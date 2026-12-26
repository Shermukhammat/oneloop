// @ts-check

/** The demo page: the real 3D office with a simulated team in it. */

import { DOINGS, words } from './src/features/office/doing.js';
import { createScene, initials } from './src/features/office/scene.js';
import { setTrustedHTML } from './src/app/trusted-types.js';
import { createSim } from './sim.js';

const office = await (await fetch('office.json')).json();
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
const make = (/** @type {string} */ tag, className = '', text = '') => { const element = document.createElement(tag); element.className = className; element.textContent = text; return element; };
const COLUMNS = [{ title: 'Planning', color: '#8b93a1' }, { title: 'In progress', color: '#4f8fe0' }, { title: 'In review', color: '#8f7be0' }, { title: 'Done', color: '#4fae76' }];

const root = document.documentElement, dark = matchMedia('(prefers-color-scheme: dark)');
const chosen = root.dataset.theme;
let time = /** @type {'day'|'night'} */ (chosen ? (chosen === 'dark' ? 'night' : 'day') : dark.matches ? 'night' : 'day');
root.dataset.theme = time === 'night' ? 'dark' : 'light';

let logo = null;
if (office.logo) { logo = new Image(); logo.src = office.logo; await logo.decode().catch(() => { logo = null; }); }
const brand = { name: office.name, accent: office.accent, logo };
$('name').textContent = office.name;
if (logo) $('mark').append(logo.cloneNode()); else { $('mark').textContent = initials(office.name); $('mark').style.background = office.accent; }

const calm = matchMedia('(prefers-reduced-motion: reduce)');
let picked = /** @type {string|null} */ (null);
const scene = await createScene($('stage'), { models: 'models', theme: time, calm: calm.matches, onPick: pick });
calm.addEventListener('change', () => scene.setCalm(calm.matches));
$('loading').remove();

/** @type {{who:string,text:string,title:string}[]} */
const news = [];
const sim = createSim({
  team: office.team, tasks: office.tasks.map((/** @type {any} */ task, /** @type {number} */ i) => ({ id: String(i + 1), by: null, ...task })),
  onToss: scene.toss, onSay: scene.say,
  onNews(id, text, title = '') { news.unshift({ who: id, text, title }); news.length = Math.min(news.length, 6); },
});
const lead = office.team.find((/** @type {any} */ member) => member.lead);
$('to').textContent = `To ${lead.name}`; $('text').placeholder = 'Give an order, for example: a page for prices';

/** @param {string|null} id */
function pick(id) {
  picked = picked === id ? null : id;
  scene.pick(picked);
  if (picked) scene.focus(picked); else scene.reset();
  show();
}

/** @type {Map<string, any>} */
const rows = new Map();
function row(/** @type {any} */ member) {
  const box = make('button', 'person'), face = make('span', 'face', initials(member.name)), who = make('span', 'who'), does = make('span', 'does'), icon = make('i'), line = make('span'), task = make('span', 'task');
  box.setAttribute('type', 'button'); face.style.background = member.color; icon.style.display = 'grid';
  who.append(member.name, make('small', '', member.role)); does.append(icon, line); box.append(face, who, does, task);
  box.addEventListener('click', () => pick(member.id));
  rows.set(member.id, { box, does, icon, line, task, doing: '' });
  return box;
}
{ const title = make('h2', '', 'Team'); title.append(make('span', '', String(office.team.length))); $('teams').append(title, ...office.team.map(row)); }

function show() {
  const { team, tasks } = sim.state();
  scene.setState({ brand, team, tasks, columns: COLUMNS });
  for (const member of team) {
    const own = rows.get(member.id), doing = DOINGS[member.doing];
    if (own.doing !== member.doing) { own.doing = member.doing; own.does.dataset.tone = doing.tone; setTrustedHTML(own.icon, doing.icon); }
    own.line.textContent = words(member.doing, member.about); own.task.textContent = member.lead ? '' : sim.task(member.id)?.title ?? '';
    own.box.setAttribute('aria-pressed', String(picked === member.id));
  }
  const busy = team.filter(member => DOINGS[member.doing].tone === 'work').length;
  $('count').textContent = `${team.length} people, ${busy} working`;
  $('latest').replaceChildren(...news.map(({ who, text, title }) => { const item = make('li'); item.append(make('b', '', team.find(member => member.id === who)?.name), ` ${text}${title ? ` “${title}”` : ''}`); return item; }));
}
show();
setInterval(() => { if (!document.hidden && sim.step(0.25)) show(); }, 250);

$('order').addEventListener('submit', (/** @type {Event} */ event) => {
  event.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  $('text').value = ''; sim.order(text); news.unshift({ who: lead.id, text: 'got your order:', title: text }); show();
});
$('view').addEventListener('click', (/** @type {MouseEvent} */ event) => {
  const what = /** @type {HTMLElement} */ (event.target).closest('button')?.dataset.view;
  if (what === 'in') scene.zoom(1.35); else if (what === 'out') scene.zoom(1 / 1.35);
  else if (what === 'reset') { picked = null; scene.pick(null); scene.reset(); show(); }
  else if (what === 'time') { time = time === 'day' ? 'night' : 'day'; root.dataset.theme = time === 'night' ? 'dark' : 'light'; scene.setTime(time); }
});
Object.assign(window, { office: { scene, sim, show } });
