// @ts-check

/** The demo page: the real 3D office with simulated teams in it. */

import { DOINGS, words } from './src/features/office/doing.js';
import { initials } from './src/features/office/looks.js';
import { createScene } from './src/features/office/scene.js';
import { setTrustedHTML } from './src/app/trusted-types.js';
import { createSim } from './sim.js';

const office = await (await fetch('office.json')).json();
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
const make = (/** @type {string} */ tag, className = '', text = '') => { const element = document.createElement(tag); element.className = className; element.textContent = text; return element; };
const COLUMNS = [{ title: 'Planning', color: '#8b93a1' }, { title: 'In progress', color: '#4f8fe0' }, { title: 'In review', color: '#8f7be0' }, { title: 'Done', color: '#4fae76' }];

const root = document.documentElement, dark = matchMedia('(prefers-color-scheme: dark)'), given = root.dataset.theme;
/** @type {'day'|'night'} */
let time = given ? (given === 'dark' ? 'night' : 'day') : dark.matches ? 'night' : 'day';
root.dataset.theme = time === 'night' ? 'dark' : 'light';

let logo = null;
if (office.logo) { logo = new Image(); logo.src = office.logo; await logo.decode().catch(() => { logo = null; }); }
const brand = { name: office.name, accent: office.accent, logo };
$('name').textContent = office.name;
if (logo) $('mark').append(logo.cloneNode()); else { $('mark').textContent = initials(office.name); $('mark').style.background = office.accent; }

const calm = matchMedia('(prefers-reduced-motion: reduce)'), touch = matchMedia('(pointer: coarse)');
let picked = /** @type {string|null} */ (null), near = /** @type {string|null} */ (null);
const scene = await createScene($('stage'), { models: 'models', theme: time, calm: calm.matches, eager: true, onPick: pick, onNear(id) { near = id; prompt(); }, onWalk: walking });
calm.addEventListener('change', () => scene.setCalm(calm.matches));
$('loading').remove();
/** Keeps the office clear of what lies over the page. */
const clear = () => scene.setPadding({ top: innerWidth < 860 ? 64 : 40, bottom: innerWidth < 860 ? 64 : 78 });
clear(); addEventListener('resize', clear);

/** @type {{who:string,text:string,title:string}[]} */
const news = [];
const sim = createSim({
  teams: office.teams, people: office.people, tasks: office.tasks.map((/** @type {any} */ task, /** @type {number} */ i) => ({ id: String(i + 1), by: null, ...task })),
  onToss: scene.toss, onSay: scene.say, onVisit: scene.visit, onMeet: scene.meet,
  onNews(id, text, title = '') { news.unshift({ who: id, text, title }); news.length = Math.min(news.length, 6); },
});
const head = office.people.find((/** @type {any} */ member) => member.lead), person = (/** @type {string|null} */ id) => office.people.find((/** @type {any} */ member) => member.id === id);
$('to').textContent = `To ${head.name}`; $('text').placeholder = 'Give an order, for example: a page for prices';

/** @param {string|null} id */
function pick(id) {
  if (scene.walk.on) { if (id) meet(id); return; }
  picked = picked === id ? null : id;
  scene.pick(picked);
  if (picked) scene.focus(picked); else scene.reset();
  show();
}

// ---- walking through the office yourself ----

/** Somebody tells what they are doing now. @param {string} id */
function meet(id) {
  const { people } = sim.state(), who = /** @type {any} */ (people.find(member => member.id === id)), task = sim.task(id)?.title, does = words(who.doing, who.about);
  picked = id; scene.pick(id); scene.attend(id);
  const answer = who.doing === 'ask' ? `I have a question about “${task ?? 'my task'}”.` : who.doing === 'idle' ? 'I am free. Do you have something for me?' : who.lead ? `${does}. What do you need?` : `${does}${task ? ` for “${task}”` : ''}.`;
  scene.say(id, answer);
  if (who.lead && !touch.matches) $('text').focus();
  show();
}
function prompt() {
  $('meet').hidden = !near || !scene.walk.on;
  if (near) $('meet-name').textContent = `Talk to ${person(near)?.name ?? ''}`;
}
/** @param {boolean} on */
function walking(on) {
  document.body.classList.toggle('walking', on); $('boss').setAttribute('aria-pressed', String(on)); $('boss-name').textContent = on ? 'Leave' : 'Boss mode';
  $('stick').hidden = !on || !touch.matches; $('keys').hidden = !on || touch.matches;
  picked = null; scene.pick(null); prompt(); show();
}
$('boss').addEventListener('click', () => scene.setWalk(!scene.walk.on));
$('meet').addEventListener('click', () => { if (near) meet(near); });
addEventListener('keydown', event => {
  const typing = event.target instanceof HTMLInputElement;
  if (event.key === 'Escape') { if (typing) { event.target.blur(); scene.canvas.focus(); } else if (scene.walk.on) scene.setWalk(false); return; }
  if (!typing && event.code === 'KeyB' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat) scene.setWalk(!scene.walk.on);
});
{
  /** @type {number|null} */
  let finger = null;
  const pad = $('stick'), knob = pad.firstElementChild;
  const push = (/** @type {PointerEvent} */ event) => { const box = pad.getBoundingClientRect(), r = box.width / 2, x = (event.clientX - box.left - r) / r, y = (event.clientY - box.top - r) / r, far = Math.max(1, Math.hypot(x, y)); scene.steer(x / far, y / far); knob.style.transform = `translate(${x / far * r * 0.6}px, ${y / far * r * 0.6}px)`; };
  pad.addEventListener('pointerdown', (/** @type {PointerEvent} */ event) => { finger = event.pointerId; pad.setPointerCapture(finger); push(event); });
  pad.addEventListener('pointermove', (/** @type {PointerEvent} */ event) => { if (event.pointerId === finger) push(event); });
  for (const type of ['pointerup', 'pointercancel']) pad.addEventListener(type, () => { finger = null; scene.steer(0, 0); knob.style.transform = ''; });
}

// ---- who does what ----

/** @type {Map<string, any>} */
const rows = new Map();
function row(/** @type {any} */ member) {
  const box = make('button', 'person'), face = make('span', 'face', initials(member.name)), who = make('span', 'who'), does = make('span', 'does'), icon = make('i'), line = make('span'), task = make('span', 'task');
  box.setAttribute('type', 'button'); face.style.background = member.color; icon.style.display = 'grid';
  who.append(member.name, make('small', '', member.role)); does.append(icon, line); box.append(face, who, does, task);
  box.addEventListener('click', () => { if (scene.walk.on) scene.setWalk(false); pick(member.id); });
  rows.set(member.id, { box, does, icon, line, task, doing: '' });
  return box;
}
$('teams').append(...office.teams.map((/** @type {any} */ team) => {
  const group = make('section'), title = make('button', 'team'), people = office.people.filter((/** @type {any} */ member) => member.team === team.id);
  title.setAttribute('type', 'button'); title.append(make('span', '', team.name), make('small', '', String(people.length))); title.setAttribute('aria-label', `Look at the ${team.name} room`);
  title.addEventListener('click', () => { if (scene.walk.on) scene.setWalk(false); picked = null; scene.pick(null); scene.lookAt(team.id); show(); });
  group.append(title, ...people.map(row));
  return group;
}));

function show() {
  const { people, tasks } = sim.state();
  scene.setState({ brand, teams: office.teams, people, tasks, columns: COLUMNS });
  for (const member of people) {
    const own = rows.get(member.id), doing = DOINGS[member.doing];
    if (own.doing !== member.doing) { own.doing = member.doing; own.does.dataset.tone = doing.tone; setTrustedHTML(own.icon, doing.icon); }
    own.line.textContent = words(member.doing, member.about); own.task.textContent = member.lead ? '' : sim.task(member.id)?.title ?? '';
    own.box.setAttribute('aria-pressed', String(picked === member.id));
  }
  const busy = people.filter(member => DOINGS[member.doing].tone === 'work').length;
  $('count').textContent = `${people.length} people, ${busy} working`;
  $('latest').replaceChildren(...news.map(({ who, text, title }) => { const item = make('li'); item.append(make('b', '', person(who)?.name), ` ${text}${title ? ` “${title}”` : ''}`); return item; }));
}
show();
setInterval(() => { if (!document.hidden && sim.step(0.25)) show(); }, 250);

$('order').addEventListener('submit', (/** @type {Event} */ event) => {
  event.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  $('text').value = ''; $('text').blur(); if (scene.walk.on) scene.canvas.focus();
  sim.order(text); news.unshift({ who: head.id, text: 'got your order:', title: text }); show();
});

/** @param {'day'|'night'} next */
function setTime(next) { if (next === time) return; time = next; scene.setTime(time); }
// the page around this one may change its colours at any time
new MutationObserver(() => setTime(root.dataset.theme === 'dark' ? 'night' : 'day')).observe(root, { attributeFilter: ['data-theme'] });
if (!given) dark.addEventListener('change', () => { root.dataset.theme = dark.matches ? 'dark' : 'light'; });
$('view').addEventListener('click', (/** @type {MouseEvent} */ event) => {
  const what = /** @type {HTMLElement} */ (event.target).closest('button')?.dataset.view;
  if (what === 'in') scene.zoom(1.35); else if (what === 'out') scene.zoom(1 / 1.35);
  else if (what === 'reset') { scene.setWalk(false); picked = null; scene.pick(null); scene.reset(); show(); }
  else if (what === 'time') root.dataset.theme = time === 'day' ? 'dark' : 'light';
});
Object.assign(window, { office: { scene, sim, show } });
