// @ts-check

/**
 * The office page: a project's agents at work in 3D, the list of who does
 * what beside them, and the box that gives orders. Its element outlives the
 * app's renders, which would start the 3D office anew: `render` leaves a place
 * for it and `mount` puts it there. The 3D code loads when somebody first
 * opens an office.
 */

import { actionErrorFeedback, errorMessage } from '../../app/action-feedback.js';
import { escapeHtml as esc } from '../../app/markup.js';
import { setTrustedHTML } from '../../app/trusted-types.js';
import { createOfficeDialogs } from './dialogs.js';
import { DOINGS } from './doing.js';
import { ICONS, bossHtml, closedHtml, emptyHtml, frameHtml, sideHtml, topbarHtml } from './markup.js';
import { LIMITS, QUIET, actOf, actWords, agentById, ago, chatState, greeting, headcount, lasting, leadOf, officeState, orderNote, seatAgents, taskOf, teamById } from './model.js';
import { createStream } from './stream.js';

/** @typedef {Awaited<ReturnType<typeof import('./scene.js').createScene>>} OfficeScene */
/**
 * What the page keeps of a project while the tab is open.
 * @typedef {{
 *   id:string,page:import('./model.js').OfficePage|null,json:string,error:unknown,live:import('./model.js').Live,seats:Map<string, number>,
 *   logo:HTMLImageElement|null,logoUrl:string|null,picked:string|null,open:Set<string>,to:{teamId:string,agentId:string|null}|null,draft:string,
 * }} Place `picked` is the agent whose details show, `open` holds the messages that show in full, and `to` is whom an order goes to
 */

/** How soon hints that come together are read, and how long the 3D office stays ready for somebody who comes back. */
const SOON_MS = 120, KEEP_MS = 120_000, CLOCK_MS = 20_000;
/** A second loss of the graphics within this time leaves the page without its 3D office. */
const LOST_AGAIN_MS = 120_000;
/** The people and the furniture, beside this code under the version that the browser may keep. */
const MODELS = new URL('../../../models', import.meta.url).href;
/** What the overlays at the stage's edges cover, in pixels. */
const EDGES = Object.freeze({ top: 40, topNarrow: 64, order: 78, note: 30, bare: 24, narrow: 700 });

/**
 * @param {{
 *   runtime:any, getApp:() => any, recovery?:any, documentObject?:Document, windowObject?:any,
 *   loadScene?:() => Promise<Pick<typeof import('./scene.js'), 'createScene'>>, loadPortrait?:() => Promise<any>,
 *   eventSourceFactory?:(url:string) => EventSource, setTimer?:(run:() => void, delay:number) => any, clearTimer?:(timer:any) => void,
 * }} options
 */
export function createOfficePage({
  runtime, getApp, recovery = null, documentObject = document, windowObject = window, loadScene = () => import('./scene.js'), loadPortrait = () => import('./portrait.js'),
  eventSourceFactory = url => new EventSource(url), setTimer = (run, delay) => setTimeout(run, delay), clearTimer = timer => clearTimeout(timer),
}) {
  const { api, data, commands } = runtime;
  const app = () => getApp?.(), me = () => data.session?.userId ?? '', toast = (/** @type {string} */ text, kind = 'success') => app()?.toast(text, kind);
  const report = (/** @type {unknown} */ error) => { const { silent, message } = actionErrorFeedback(error); if (!silent) toast(message || 'The request could not be completed.', 'error'); };
  const seconds = () => (api.serverNow?.() ?? Date.now()) / 1000;
  const calm = windowObject.matchMedia('(prefers-reduced-motion: reduce)'), coarse = windowObject.matchMedia('(pointer: coarse)');

  const root = documentObject.createElement('div');
  root.className = 'office-page';
  const part = (/** @type {string} */ name) => /** @type {any} */ (root.querySelector(`[data-office-${name}]`));
  const setText = (/** @type {Element|null|undefined} */ element, /** @type {string} */ text) => { if (element && element.textContent !== text) element.textContent = text; };

  /** @type {Map<string, Place>} */
  const places = new Map();
  /** The project whose office shows, and whether the page shows at all. @type {Place|null} */
  let here = null;
  let present = false, owner = '';
  /** What the page's parts were last drawn from. */
  const drawn = { frame: '', side: '', bar: '', note: '' };

  // ---------- data ----------

  /** @type {{place:Place,again:boolean,promise:Promise<void>}|null} */
  let reading = null;
  let hint = /** @type {any} */ (null);

  /** Reads the office. A call while a read is on its way has it read once more. @returns {Promise<void>} */
  function load({ background = false } = {}) {
    const place = here;
    if (!place) return Promise.resolve();
    if (reading?.place === place) { reading.again = true; return reading.promise; }
    const read = { place, again: false, promise: Promise.resolve() };
    reading = read;
    read.promise = (async () => {
      let passive = background;
      do {
        read.again = false;
        try { accept(place, await api.request(`/api/projects/${encodeURIComponent(place.id)}/office`, { background: passive })); }
        catch (error) {
          if (/** @type {any} */ (error)?.code !== 'aborted' && places.get(place.id) === place) { place.error = error; if (here === place && !place.page) paint(); }
        }
        passive = true;
      } while (read.again && here === place && present);
      if (reading === read) reading = null;
    })();
    return read.promise;
  }
  /** Reads it again in a moment: a step of an agent can change several things at once. */
  function soon() { if (present && !hint) hint = setTimer(() => { hint = null; if (present) void load({ background: true }); }, SOON_MS); }

  function accept(/** @type {Place} */ place, /** @type {import('./model.js').OfficePage} */ page) {
    if (places.get(place.id) !== place) return;
    place.error = null;
    const json = JSON.stringify(page), { office } = page;
    if (json === place.json) return;
    place.page = page; place.json = json;
    const project = data.projects.find((/** @type {any} */ item) => item.id === place.id);
    if (project) project.hasOffice = !!office;
    place.seats = office ? seatAgents(office.agents, place.seats) : new Map();
    if (!office || !agentById(office, place.picked)) place.picked = null;
    if (!office || place.to && (!teamById(office, place.to.teamId) || place.to.agentId && !agentById(office, place.to.agentId))) place.to = null;
    showLogo(place, office?.logoUrl ?? null);
    if (here === place) { paint(); dialogs.update(); }
  }

  /** The sign on the wall waits for its picture; without one it has the name's letters. */
  function showLogo(/** @type {Place} */ place, /** @type {string|null} */ url) {
    if (place.logoUrl === url) return;
    place.logoUrl = url;
    if (!url) { place.logo = null; return; }
    const image = documentObject.createElement('img');
    const done = (/** @type {HTMLImageElement|null} */ logo) => { if (place.logoUrl === url) { place.logo = logo; if (here === place) showState(); } };
    image.addEventListener('load', () => done(image)); image.addEventListener('error', () => done(null));
    image.src = url;
  }

  const stream = createStream({
    eventSourceFactory, setTimer, clearTimer, onReturn: soon,
    onState(live) { if (here) { here.live = live; paintLive(); showState(); } },
    onMoment(moment) {
      if (moment.kind === 'hand') scene?.toss(moment.from, moment.to);
      else if (moment.kind === 'say') scene?.say(moment.who, moment.text);
      else if (moment.kind === 'visit') scene?.visit(moment.from, moment.to, moment.text);
      else soon();
    },
  });
  /** The stream runs while somebody looks at an office. */
  function follow() {
    if (present && here?.page?.office && documentObject.visibilityState !== 'hidden') stream.open(`/api/projects/${encodeURIComponent(here.id)}/office/live`);
    else stream.close();
  }

  // ---------- the 3D office ----------

  /** @type {OfficeScene|null} */
  let scene = null;
  let turn = 0, opening = false, flat = false, lostAt = -Infinity, disposal = /** @type {any} */ (null);
  /** Who stands close to somebody that walks inside. @type {string|null} */
  let near = null;
  const time = () => (documentObject.documentElement.dataset.theme === 'dark' ? 'night' : 'day');
  /** Whether this browser draws in 3D. The context goes back at once, because a page has only a few. */
  function draws() {
    const context = documentObject.createElement('canvas').getContext('webgl2');
    context?.getExtension?.('WEBGL_lose_context')?.loseContext();
    return !!context;
  }
  /** Loads something that draws in 3D, unless this browser can't. @template T @param {() => Promise<T>} load3d */
  async function whenDrawn(load3d) {
    if (!draws()) throw new Error('This browser has no 3D graphics.');
    return load3d();
  }

  async function openScene() {
    if (scene || opening || flat || !present) return;
    const own = ++turn, container = part('view');
    opening = true;
    try {
      const { createScene } = await whenDrawn(loadScene);
      if (own !== turn) return;
      const made = await createScene(container, {
        models: MODELS, theme: time(), calm: calm.matches, onWalk: walked, onNear(id) { near = id; paintMeet(); },
        onPick(id) { if (scene?.walk.on) { if (id) meet(id); } else if (id) pick(id, { reveal: true }); else if (here?.picked) pick(here.picked); },
      });
      if (own !== turn) { made.dispose(); return; }
      scene = made; opening = false;
      made.canvas.setAttribute('role', 'application');
      made.canvas.setAttribute('aria-label', 'The office in 3D. The arrow keys turn it, plus and minus go closer and farther.');
      made.canvas.addEventListener('webglcontextlost', () => { if (scene === made) lost(); });
      part('opening').hidden = true;
      setEdges(); showState();
      if (here?.picked) made.pick(here.picked);
    } catch { if (own === turn) { opening = false; stayFlat(); } }
  }
  function closeScene() {
    turn++; opening = false; near = null;
    const old = scene;
    scene = null; root.classList.remove('is-walking');
    old?.dispose();
  }
  /** Ends the 3D office and puts the controls over it back to how they start. */
  function restScene() {
    closeScene();
    if (!part('view')) return;
    flat = false; root.classList.remove('is-flat');
    part('opening').hidden = false; part('opening').textContent = 'Opening the office…';
    walked(false);
  }
  /** The browser took the graphics back, as after the laptop slept. */
  function lost() {
    const again = Date.now() - lostAt < LOST_AGAIN_MS;
    lostAt = Date.now();
    if (again) stayFlat(); else { restScene(); setTimer(() => void openScene(), 1000); }
  }
  /** Goes on with the list alone. */
  function stayFlat() {
    restScene(); flat = true; root.classList.add('is-flat');
    setTrustedHTML(part('opening'), draws()
      ? emptyHtml({ title: 'The 3D office didn’t open', text: 'The list shows what everybody does.', control: '<button type="button" class="btn" data-office-action="again">Try again</button>' })
      : emptyHtml({ title: 'No 3D in this browser', text: 'Its 3D graphics (WebGL) are turned off. The list shows what everybody does.' }));
  }

  const projectName = () => data.projects.find((/** @type {any} */ item) => item.id === here?.id)?.name ?? '';
  function showState() {
    const office = here?.page?.office;
    if (scene && here && office) scene.setState(officeState({ name: projectName(), office, live: here.live, seats: here.seats, logo: here.logo }));
  }
  /** Keeps the office clear of what lies over it. */
  function setEdges() {
    const stage = root.querySelector('.office-stage');
    if (!scene || !stage) return;
    scene.setPadding({ top: stage.clientWidth < EDGES.narrow ? EDGES.topNarrow : EDGES.top, bottom: !part('order') ? EDGES.bare : EDGES.order + (part('note').hidden ? 0 : EDGES.note) });
  }

  // ---------- page ----------

  /** Shows what is known now: the page's frame, the header, the list and the 3D office. */
  function paint() {
    if (!here) return;
    const { page, error } = here, office = page?.office ?? null;
    const frame = page && office ? frameHtml({ canOrder: page.canManage }) : page ? closedHtml(page) : error
      ? emptyHtml({ title: 'The office is unavailable', text: errorMessage(error, 'It could not be loaded.') || 'It could not be loaded.', control: '<button type="button" class="btn" data-office-action="reload">Try again</button>' })
      : '<p class="office-opening" role="status">Opening the office…</p>';
    if (frame !== drawn.frame) {
      keepDraft(); closeScene();
      Object.assign(drawn, { frame, side: '', note: '' }); flat = false;
      root.classList.toggle('is-open', !!office); root.classList.remove('is-flat');
      setTrustedHTML(root, frame);
      const box = orderBox();
      if (box) { box.value = here.draft; fitBox(box); }
      if (office) bindStick();
    }
    if (office) { paintSide(); paintOrder(); showState(); void openScene(); }
    follow(); paintTopbar();
  }

  const connected = (/** @type {import('./model.js').Office} */ office) => office.connections.some(item => item.personId === me() && item.setupExpiresAt === null);
  function barHtml(count = '') {
    const page = here?.page, office = page?.office ?? null;
    return topbarHtml({ office, canManage: !!page?.canManage, connected: !!office && connected(office), count });
  }
  const countText = () => (here?.page?.office ? headcount(here.page.office, here.live) : '');
  /** The app draws the header with the page; between its renders only a change of the office does. */
  function paintTopbar() {
    const bar = documentObject.querySelector('.topbar');
    if (!present || !bar || barHtml() === drawn.bar) return;
    const held = heldIn(bar);
    drawn.bar = barHtml();
    setTrustedHTML(bar, barHtml(countText()).replaceAll('<h1', '<h1 tabindex="-1"'));
    held?.();
  }

  /** What gives focus back to the control inside `box` that has it, once the box is drawn again. @param {Element} box */
  function heldIn(box) {
    const active = /** @type {any} */ (documentObject.activeElement);
    if (!active || !box.contains(active)) return null;
    const { officeAction, id } = active.dataset, href = active.getAttribute('href');
    return () => {
      const same = /** @type {any} */ ([...box.querySelectorAll('button,a[href]')].find((/** @type {any} */ item) => (officeAction ? item.dataset.officeAction === officeAction && item.dataset.id === id : !!href && item.getAttribute('href') === href)));
      (same ?? box.querySelector('h1') ?? box).focus({ preventScroll: true });
    };
  }

  /** A press on the list waits for its click before the list is drawn again. */
  let pressed = false;
  function paintSide() {
    const page = here?.page, office = page?.office, side = part('side');
    if (!here || !page || !office || !side) return;
    const html = sideHtml({ office, live: here.live, me: me(), picked: here.picked, canManage: page.canManage, open: here.open });
    if (html !== drawn.side) {
      if (pressed && app()?.afterPress?.(paintSide)) return;
      const held = heldIn(side), top = side.scrollTop;
      drawn.side = html;
      setTrustedHTML(side, html);
      side.scrollTop = top; held?.();
    }
    paintLive(); paintTimes();
  }

  /** What everybody does now, in the places that the list has for it. */
  function paintLive() {
    const office = here?.page?.office, side = part('side');
    if (!here || !office || !side) return;
    const { live } = here;
    for (const place of side.querySelectorAll('[data-office-does]')) {
      const id = place.dataset.officeDoes, act = actOf(live, id), doing = DOINGS[act.doing] ?? DOINGS.idle;
      if (place.dataset.doing !== act.doing) { place.dataset.doing = act.doing; place.dataset.tone = doing.tone; setTrustedHTML(place.firstElementChild, doing.icon); }
      setText(place.lastElementChild, actWords(act));
    }
    for (const place of side.querySelectorAll('[data-office-on]')) {
      const agent = agentById(office, place.dataset.officeOn);
      setText(place, agent && !agent.lead ? taskOf(office, live, agent)?.title ?? '' : '');
    }
    for (const place of side.querySelectorAll('[data-office-chat]')) {
      const team = teamById(office, place.dataset.officeChat);
      if (!team) continue;
      const { state, word, tip } = chatState(live, team, me());
      place.dataset.state = state; place.dataset.tip = tip; setText(place, word);
    }
    setText(documentObject.querySelector('.topbar [data-office-count]'), countText());
    paintNote();
  }
  function paintTimes() {
    const side = part('side'), now = seconds();
    if (!side || !here) return;
    for (const place of side.querySelectorAll('[data-office-ago]')) setText(place, ago(Math.max(0, now - Number(place.dataset.officeAgo))));
    for (const place of side.querySelectorAll('[data-office-since]')) {
      const act = actOf(here.live, place.dataset.officeSince);
      setText(place, act.since ? `${actWords(act)}, ${lasting(Math.max(0, now - act.since))}` : actWords(act));
    }
  }

  // ---------- orders ----------

  const orderBox = () => /** @type {HTMLTextAreaElement|null} */ (root.querySelector('[data-office-order] textarea'));
  const keepDraft = () => { const box = orderBox(); if (box && here) here.draft = box.value; };
  function fitBox(/** @type {HTMLTextAreaElement} */ box) { box.style.height = ''; if (box.value) box.style.height = `${Math.min(box.scrollHeight, 140)}px`; }
  /** Whom an order goes to: an agent, or a team's lead when `agent` is missing. */
  function addressee() {
    const office = /** @type {import('./model.js').Office} */ (here?.page?.office), teamId = here?.to?.teamId ?? office.teams[0].id;
    return { office, teamId, agent: agentById(office, here?.to?.agentId), lead: leadOf(office, teamId) };
  }
  function paintOrder() {
    const box = orderBox();
    if (!box) return;
    const { agent, lead } = addressee();
    setText(part('to'), agent?.name ?? lead?.name ?? '');
    box.placeholder = agent ? `What should ${agent.name} do?` : 'What should the team do?';
    box.setAttribute('aria-label', `Order to ${agent?.name ?? lead?.name ?? 'the team'}`);
    paintNote();
  }
  function paintNote() {
    const place = part('note');
    if (!here || !place) return;
    const { office, teamId, agent } = addressee(), note = orderNote({ office, live: here.live, me: me(), teamId, agent });
    const html = note ? `${esc(note.text)}${note.connect ? ' <button type="button" data-office-action="connect">Connect</button>' : ''}` : '';
    if (html === drawn.note) return;
    drawn.note = html; place.hidden = !note;
    setTrustedHTML(place, html); setEdges();
  }
  /** Addresses the next order. @param {string} teamId @param {string|null} [agentId] nobody for the team's lead */
  function address(teamId, agentId = null) { if (here) { here.to = { teamId, agentId }; paintOrder(); } }
  const addressAgent = (/** @type {import('./model.js').Agent} */ agent) => address(agent.teamId, agent.lead ? null : agent.id);

  let sending = false;
  async function send() {
    const place = here, box = orderBox(), text = box?.value.trim();
    if (!place || !box || !text || sending || recovery?.ensureOnline() === false) return;
    const { teamId, agent, lead } = addressee(), button = /** @type {HTMLButtonElement} */ (root.querySelector('.office-send'));
    sending = true; button.disabled = true;
    try {
      await commands.execute('office.order', { projectId: place.id, teamId, ...(agent ? { agentId: agent.id } : {}), text }, { interactionKey: `office-order:${place.id}` });
      const now = orderBox();
      if (here === place && now?.value.trim() === text) { now.value = ''; fitBox(now); }
      place.draft = '';
      toast(`Order sent to ${agent?.name ?? lead?.name ?? 'the team'}`);
      if (scene?.walk.on) scene.canvas.focus({ preventScroll: true });
    } catch (error) { report(error); } finally { sending = false; button.disabled = false; }
    await load({ background: true });
  }
  recovery?.trackUnsaved(() => { keepDraft(); return [...places.values()].some(place => !!place.draft.trim()); }, () => { for (const place of places.values()) place.draft = ''; const box = orderBox(); if (box) box.value = ''; });

  /** Makes one change to the office and says what went wrong. @param {string} operation @param {any} payload @param {number} [expectedRevision] */
  async function change(operation, payload, expectedRevision) {
    if (recovery?.ensureOnline() === false) return;
    try { await commands.execute(operation, payload, { interactionKey: `${operation}:${Object.values(payload)[0]}`, ...(expectedRevision === undefined ? {} : { expectedRevision }) }); }
    catch (error) { report(error); }
    await load({ background: true });
  }

  // ---------- people ----------

  /** Shows an agent's details and addresses the order to them. The same agent again lets go of them. @param {string} id */
  function pick(id, { reveal = false } = {}) {
    const office = here?.page?.office, agent = office && agentById(office, id);
    if (!here || !agent) return;
    here.picked = here.picked === id ? null : id;
    scene?.pick(here.picked);
    if (here.picked) scene?.focus(id); else scene?.reset();
    paintSide();
    if (here.picked) addressAgent(agent); else address(agent.teamId);
    if (here.picked && reveal) side(id)?.scrollIntoView?.({ block: 'nearest' });
  }
  const side = (/** @type {string} */ id) => [...root.querySelectorAll('.office-agent')].find((/** @type {any} */ row) => row.dataset.id === id);
  /** Talks to somebody inside the office: they say what they do, and the next order is for them. @param {string} id */
  function meet(id) {
    const office = here?.page?.office, agent = office && agentById(office, id);
    if (!here || !office || !agent || !scene) return;
    here.picked = id;
    scene.pick(id); scene.attend(id); scene.say(id, greeting(agent, actOf(here.live, id), taskOf(office, here.live, agent)));
    paintSide(); addressAgent(agent);
    if (!coarse.matches) orderBox()?.focus({ preventScroll: true });
  }
  function paintMeet() {
    const button = part('meet'), agent = near && here?.page?.office ? agentById(here.page.office, near) : null;
    button.hidden = !agent || !scene?.walk.on;
    if (agent) setText(button.lastElementChild, `Talk to ${agent.name}`);
  }
  /** Somebody went inside, or left. @param {boolean} on */
  function walked(on) {
    root.classList.toggle('is-walking', on);
    setTrustedHTML(part('boss'), bossHtml(on));
    part('keys').hidden = !on || coarse.matches; part('stick').hidden = !on || !coarse.matches;
    if (here) here.picked = null;
    scene?.pick(null); near = null; paintMeet(); paintSide();
  }
  /** The stick for a thumb, which walks on a touch screen. */
  function bindStick() {
    const pad = part('stick'), knob = pad.firstElementChild;
    /** @type {number|null} */
    let finger = null;
    const push = (/** @type {PointerEvent} */ event) => {
      const box = pad.getBoundingClientRect(), r = box.width / 2 || 1, x = (event.clientX - box.left - r) / r, y = (event.clientY - box.top - r) / r, far = Math.max(1, Math.hypot(x, y));
      scene?.steer(x / far, y / far); knob.style.transform = `translate(${x / far * r * 0.6}px, ${y / far * r * 0.6}px)`;
    };
    pad.addEventListener('pointerdown', (/** @type {PointerEvent} */ event) => { finger = event.pointerId; pad.setPointerCapture(finger); push(event); });
    pad.addEventListener('pointermove', (/** @type {PointerEvent} */ event) => { if (event.pointerId === finger) push(event); });
    for (const type of ['pointerup', 'pointercancel']) pad.addEventListener(type, () => { finger = null; scene?.steer(0, 0); knob.style.transform = ''; });
  }

  // ---------- controls ----------

  const openDialog = (/** @type {string} */ id) => app()?.openModal('office', id);
  /** Everybody an order can go to: the leads, and the agents of the team it goes to now. @param {HTMLElement} button */
  function chooseAddressee(button) {
    const { office, teamId } = addressee(), several = office.teams.length > 1;
    const leads = office.teams.map(team => ({ label: `${leadOf(office, team.id)?.name ?? ''}${several ? ` · ${team.name}` : ''}`, icon: ICONS.team, fn: () => address(team.id) }));
    const others = office.agents.filter(agent => agent.teamId === teamId && !agent.lead).map(agent => ({ label: agent.name, icon: ICONS.person, fn: () => address(teamId, agent.id) }));
    app()?.menuAt(button, [...leads, ...(others.length ? [{ sep: true }, ...others] : [])], { above: true });
  }
  function openTeamMenu(/** @type {HTMLElement} */ button, /** @type {string} */ id) {
    const office = here?.page?.office, team = office && teamById(office, id);
    if (!office || !team) return;
    const agents = office.agents.filter(agent => agent.teamId === id), first = office.teams[0];
    const remove = () => app()?.confirm({
      title: `Remove ${team.name}?`, action: 'Remove team',
      text: `${agents.length === 1 ? 'Its agent leaves' : `Its ${agents.length} agents leave`} the office. Their open tasks go to ${leadOf(office, first.id)?.name ?? first.name}.`,
      confirm: () => change('office.team.remove', { teamId: id }, team.revision),
    });
    app()?.menuAt(button, [
      ...(agents.length < LIMITS.agents ? [{ label: 'Add an agent', icon: ICONS.plus, fn: () => openDialog(`agent-new:${id}`) }] : []),
      { label: 'Rename', icon: ICONS.edit, fn: () => openDialog(`team:${id}`) },
      ...(team === first ? [] : [{ sep: true }, { label: 'Remove team', icon: ICONS.remove, danger: true, fn: remove }]),
    ]);
  }
  function openOfficeMenu(/** @type {HTMLElement} */ button) {
    const office = here?.page?.office;
    if (!office) return;
    const close = () => app()?.confirm({
      title: 'Close this office?', action: 'Close office', text: 'Its teams and agents leave, and Claude Code is disconnected. The project’s tasks stay on the Board.',
      confirm: () => change('office.close', { projectId: office.projectId }, office.revision),
    });
    app()?.menuAt(button, [
      ...(office.teams.length < LIMITS.teams ? [{ label: 'Add a team', icon: ICONS.team, fn: () => openDialog('team-new') }] : []),
      { label: 'Office settings', icon: ICONS.settings, fn: () => openDialog('settings') },
      { sep: true }, { label: 'Close office', icon: ICONS.remove, danger: true, fn: close },
    ]);
  }

  /** @type {Record<string, (id:string, button:HTMLElement) => void>} */
  const ACTIONS = {
    walk: () => scene?.setWalk(!scene.walk.on), closer: () => scene?.zoom(1.35), farther: () => scene?.zoom(1 / 1.35),
    whole() { if (here?.picked) pick(here.picked); else scene?.reset(); },
    meet() { if (near) meet(near); }, to: (_, button) => chooseAddressee(button), 'team-menu': (id, button) => openTeamMenu(button, id), menu: (_, button) => openOfficeMenu(button),
    team(id) { scene?.setWalk(false); if (here?.picked) pick(here.picked); scene?.lookAt(id); address(id); },
    agent(id) { scene?.setWalk(false); pick(id); },
    address(id) { const office = here?.page?.office, agent = office && agentById(office, id); if (agent) addressAgent(agent); orderBox()?.focus(); },
    message(id) { if (!here?.open.delete(id)) here?.open.add(id); paintSide(); },
    cancel: id => void change('office.order.cancel', { messageId: id }),
    edit: id => openDialog(`agent:${id}`), add: id => openDialog(`agent-new:${id}`), connect: () => openDialog('connect'), open: () => openDialog('open'),
    again() { restScene(); void openScene(); }, reload() { if (here) here.error = null; paint(); void load(); },
  };
  const dialogs = createOfficeDialogs({ runtime, recovery, app, place: () => here, load, report, toast, projectName, models: MODELS, loadPortrait: () => whenDrawn(loadPortrait), documentObject, windowObject, setTimer, clearTimer });

  /** Whether something lies over the page, which then has the keys. */
  const covered = () => !!documentObject.querySelector('#overlay-root > .menu,#overlay-root > .modal-wrap,.pop,.confirmation-layer,.file-overlay');
  documentObject.addEventListener('click', event => {
    const button = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest?.('[data-office-action]'));
    if (button && present) ACTIONS[button.dataset.officeAction ?? '']?.(button.dataset.id ?? '', button);
  }, true);
  documentObject.addEventListener('pointerdown', event => { pressed = !!part('side')?.contains(/** @type {Node} */ (event.target)); }, true);
  documentObject.addEventListener('keydown', event => {
    if (!present || !scene || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing || covered()) return;
    const typing = /** @type {Element} */ (event.target).matches?.('input,textarea,select,[contenteditable]');
    if (event.key === 'Escape' && (typing ? root.contains(/** @type {Node} */ (event.target)) : scene.walk.on)) {
      event.preventDefault();
      if (typing) scene.canvas.focus({ preventScroll: true }); else scene.setWalk(false);
    } else if (event.code === 'KeyB' && !typing && !event.shiftKey) { event.preventDefault(); scene.setWalk(!scene.walk.on); }
  });
  root.addEventListener('submit', event => { event.preventDefault(); void send(); });
  root.addEventListener('input', event => { if (event.target === orderBox()) fitBox(/** @type {HTMLTextAreaElement} */ (event.target)); });
  root.addEventListener('keydown', event => {
    if (event.target !== orderBox() || event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault(); void send();
  });

  // ---------- coming and going ----------

  let clock = /** @type {any} */ (null);
  const tick = () => { paintTimes(); clock = setTimer(tick, CLOCK_MS); };
  /** Turns to a project: what was known of it shows at once. @param {string} id */
  function turnTo(id) {
    if (here?.id === id) return;
    keepDraft(); stream.close(); closeScene();
    here = places.get(id) ?? { id, page: null, json: '', error: null, live: QUIET, seats: new Map(), logo: null, logoUrl: null, picked: null, open: new Set(), to: null, draft: '' };
    places.set(id, here); owner = me();
    drawn.frame = ''; paint();
    if (present) void load();
  }
  function enter() {
    clearTimer(disposal);
    if (present) return;
    present = true;
    void load(); paint(); tick();
  }
  function leave() {
    if (!present) return;
    present = false; stream.close(); clearTimer(clock); clearTimer(hint); hint = null;
    scene?.setWalk(false); dialogs.close();
    disposal = setTimer(restScene, KEEP_MS);
  }
  /** Focus and scroll of the page while the app draws itself again around it. @type {{focus:HTMLElement|null,top:number}|null} */
  let kept = null;

  runtime.subscribe((/** @type {any} */ change) => {
    if (change?.type === 'auth') {
      // the same person comes back to what they typed; nobody else sees any of it
      stream.close(); restScene(); present = false; clearTimer(clock);
      if (change.session && change.session.userId !== owner) { places.clear(); here = null; drawn.frame = ''; setTrustedHTML(root, ''); }
    } else if (change?.type === 'sse' && (change.kind === 'reconcile' || ['office', 'task', 'membership'].includes(change.entityType) && (!change.projectId || change.projectId === here?.id))) soon();
  });
  documentObject.addEventListener('visibilitychange', () => { if (present) { follow(); if (documentObject.visibilityState !== 'hidden') soon(); } });
  calm.addEventListener('change', () => scene?.setCalm(calm.matches));
  new windowObject.MutationObserver(() => scene?.setTime(time())).observe(documentObject.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  windowObject.addEventListener('resize', setEdges);

  return Object.freeze({
    /** The page's markup: a place for its lasting element. @param {string} projectId */
    render(projectId) { turnTo(projectId); return '<div class="office-host" data-office-host></div>'; },
    beforeRender() {
      const active = /** @type {HTMLElement|null} */ (documentObject.activeElement);
      kept = present && root.isConnected ? { focus: root.contains(active) ? active : null, top: part('side')?.scrollTop ?? 0 } : null;
    },
    mount() {
      const host = documentObject.querySelector('[data-office-host]');
      if (!host) { leave(); return; }
      host.append(root);
      if (kept) { if (part('side')) part('side').scrollTop = kept.top; kept.focus?.focus({ preventScroll: true }); scene?.redraw(); }
      kept = null; enter();
    },
    topbar() { drawn.bar = barHtml(); return barHtml(countText()); },
    /** Whether somebody walks inside, which a render of the page would stop. */
    walking: () => present && !!scene?.walk.on,
    modalHtml: dialogs.html, isWide: dialogs.isWide, mountDialog: dialogs.mount,
  });
}
