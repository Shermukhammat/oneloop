// @ts-check

/**
 * The office's dialogs: opening an office, its teams, an agent and how they
 * look, the office's sign, and connecting Claude Code. `App.openModal('office',
 * id)` opens one: `open`, `team-new`, `team:<id>`, `agent-new:<team>`,
 * `agent:<id>`, `settings` or `connect`.
 */

import { completeForm, presentFormError } from '../../app/form-feedback.js';
import { onWindows } from '../../app/keys.js';
import { UIAction, escapeHtml as esc } from '../../app/markup.js';
import { setTrustedHTML } from '../../app/trusted-types.js';
import { formatInstant } from '../../data/time.js';
import { ACCENTS, COLORS, HAIRS, HAIR_COLORS, HAIR_COLOR_NAMES, SKINS, TOPS, anyLook, initials, letter, lookOf, newLook, onColor } from './looks.js';
import { ICONS, faceHtml } from './markup.js';
import { KINDS, LIMITS, MODELS, agentById, ago, kindOf, leadOf, teamById } from './model.js';

/** @typedef {import('./looks.js').Look} Look */
/** @typedef {{name:string,role:string,look:Look,color:string}} Recruit */
/**
 * What a dialog holds until it is saved, so a redraw of the page keeps it.
 * @typedef {{
 *   id:string,values:Record<string, string>,recruits:Recruit[],look:Look,color:string,kindPicked:boolean,
 *   setup:{id:string,command:string,expiresAt:number,used:boolean}|null,failure:string,asked:boolean,known:Set<string>,windows:boolean,
 * }} Draft
 */

/** Agents that an empty team suggests: names that anybody can have. */
const SUGGESTED = Object.freeze([
  { name: 'Robin', role: 'Project manager' }, { name: 'Sam', role: 'Designer' }, { name: 'Alex', role: 'Web developer' }, { name: 'Kim', role: 'Tester' },
  { name: 'Noor', role: 'Server developer' }, { name: 'Jo', role: 'Writer' }, { name: 'Max', role: 'Mobile developer' }, { name: 'Lou', role: 'Designer' },
  { name: 'Ari', role: 'Web developer' }, { name: 'Dani', role: 'Tester' }, { name: 'Remi', role: 'Server developer' }, { name: 'Sasha', role: 'Writer' },
]);
const LOGO_BYTES = 5 * 1024 * 1024, NEW = '';

const field = (/** @type {string} */ id, /** @type {string} */ label, /** @type {string} */ control, { optional = false, hint = '' } = {}) => `<div class="field"><label for="${id}">${label}${optional ? '<span class="optional-mark">Optional</span>' : ''}</label>${control}${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
const actions = (/** @type {string} */ save, lead = '') => `<div class="modal-actions">${lead}<button type="button" class="btn quiet" ${UIAction('closeOverlays')}>Cancel</button><button type="submit" class="btn primary">${save}</button></div>`;
const group = (/** @type {string} */ legend, /** @type {string} */ body, attributes = '') => `<fieldset class="office-choice"${attributes}><legend>${legend}</legend>${body}</fieldset>`;
const chips = (/** @type {string} */ name, /** @type {readonly {value:string,name:string}[]} */ options, /** @type {string} */ value) => `<div class="office-chips">${options.map(option => `<label><input type="radio" name="${name}" value="${esc(option.value)}"${option.value === value ? ' checked' : ''}><span>${esc(option.name)}</span></label>`).join('')}</div>`;
const swatches = (/** @type {string} */ name, /** @type {readonly {value:string,name:string}[]} */ options, /** @type {string} */ value, { label = '', more = '' } = {}) => `<div class="office-swatches"${label ? ` role="radiogroup" aria-label="${label}"` : ''}>${options.map(option => `<label data-tip="${esc(option.name)}"><input type="radio" name="${name}" value="${esc(option.value)}" aria-label="${esc(option.name)}"${option.value === value ? ' checked' : ''}><span style="background:${esc(option.value)}"></span></label>`).join('')}${more}</div>`;
const stepper = (/** @type {'hair'|'top'} */ name, /** @type {string} */ label, /** @type {string} */ shown) => `<div class="office-stepper" role="group" aria-label="${label}"><button type="button" class="btn icon" data-office-do="step" data-name="${esc(name)}" data-by="-1" aria-label="Previous ${label.toLowerCase()}">${ICONS.previous}</button><output data-office-shows="${esc(name)}">${esc(shown)}</output><button type="button" class="btn icon" data-office-do="step" data-name="${esc(name)}" data-by="1" aria-label="Next ${label.toLowerCase()}">${ICONS.next}</button></div>`;
const nameOf = (/** @type {readonly {value:string,name:string}[]} */ options, /** @type {string|undefined} */ value) => (options.find(option => option.value === value) ?? options[0]).name;
const HAIR_CHOICES = HAIR_COLORS.map((value, i) => ({ value, name: HAIR_COLOR_NAMES[i] })), SKIN_CHOICES = SKINS.map((value, i) => ({ value, name: `Skin ${i + 1}` }));
const EXTRAS = Object.freeze([{ value: 'beard', name: 'Beard' }, { value: 'glasses', name: 'Glasses' }, { value: 'headphones', name: 'Headphones' }]);

/**
 * @param {{
 *   runtime:any,recovery:any,app:() => any,place:() => import('./controller.js').Place|null,load:(options?:{background?:boolean}) => Promise<void>,
 *   report:(error:unknown) => void,toast:(text:string, kind?:string) => void,projectName:() => string,models:string,loadPortrait:() => Promise<any>,
 *   documentObject:Document,windowObject:any,setTimer:(run:() => void, delay:number) => any,clearTimer:(timer:any) => void,
 * }} context
 */
export function createOfficeDialogs({ runtime, recovery, app, place, load, report, toast, projectName, models, loadPortrait, documentObject, windowObject, setTimer, clearTimer }) {
  const { api, commands, data } = runtime;
  const me = () => data.session?.userId ?? '', office = () => place()?.page?.office ?? null;
  /** @type {Draft|null} */
  let draft = null;
  /** The open dialog's form, once it is on the page. @type {HTMLFormElement|null} */
  let form = null;
  /** @type {{set:(look:Look) => void,dispose:() => void}|null} */
  let portrait = null;
  let turn = 0, expiry = /** @type {any} */ (null);

  /** The teams whose room has a free desk. */
  const roomy = () => { const own = office(); return own?.teams.filter(team => own.agents.filter(agent => agent.teamId === team.id).length < LIMITS.agents) ?? []; };
  /** @param {string} id @returns {Draft} */
  function newDraft(id) {
    const own = office(), [kind, about = NEW] = id.split(':'), agent = own && kind === 'agent' ? agentById(own, about) : null, fresh = newLook(own?.agents.length ?? 0);
    /** @type {Record<string, string>} */
    const values = agent ? { name: agent.name, role: agent.role, kind: agent.kind, brief: agent.brief, model: agent.model ?? '' }
      : kind === 'agent-new' ? { name: '', role: '', kind: 'other', brief: '', model: '', team: (roomy().find(team => team.id === about) ?? roomy()[0])?.id ?? about }
        : kind === 'team' ? { name: (own && teamById(own, about)?.name) ?? '' } : kind === 'settings' ? { accent: own?.accent ?? ACCENTS[0].value } : { name: kind === 'open' ? 'Product' : '' };
    const start = own?.agents.length ?? 0, recruits = (kind === 'open' ? SUGGESTED.slice(0, 4) : kind === 'team-new' ? [{ name: '', role: 'Team lead' }, { name: '', role: '' }] : []).map((item, i) => ({ ...item, ...newLook(start + i) }));
    return {
      id, values, recruits, look: agent ? { ...lookOf(agent), ...(agent.look.topColor ? {} : { topColor: undefined }) } : fresh.look, color: agent?.color ?? fresh.color, kindPicked: !!agent,
      setup: null, failure: '', asked: false, known: new Set(own?.connections.filter(item => item.setupExpiresAt === null).map(item => item.id)), windows: onWindows,
    };
  }

  // ---------- markup ----------

  /** @param {string} id */
  function html(id) {
    if (draft?.id !== id) draft = newDraft(id);
    const [kind, about = NEW] = id.split(':');
    const body = kind === 'open' || kind === 'team-new' ? teamHtml(kind === 'open') : kind === 'team' ? renameHtml() : kind === 'agent' || kind === 'agent-new' ? agentHtml(about, kind === 'agent-new') : kind === 'settings' ? settingsHtml() : connectHtml();
    return `${body[0]}<form novalidate class="office-form" data-office-form="${esc(kind)}" data-save-shortcut>${body[1]}</form>`;
  }

  /** @param {boolean} first whether the team opens the office @returns {[string, string]} */
  function teamHtml(first) {
    const { values } = /** @type {Draft} */ (draft);
    return [first ? '<h2>Open an office</h2><p class="sub">The first agent is the lead: they take your orders and give the others their tasks. You can change everything later.</p>' : '<h2>New team</h2><p class="sub">It gets a room of its own. The first agent is the lead, who takes your orders.</p>',
      `${field('office-team', 'Team', `<input class="ctl" id="office-team" name="team" maxlength="${LIMITS.name}" required autocomplete="off" value="${esc(values.name)}" placeholder="${first ? 'Product' : 'Marketing'}"${first ? '' : ' autofocus'}>`)}
      ${group('Agents', `<ol class="office-recruits" data-office-recruits>${recruitsHtml()}</ol><button type="button" class="btn quiet" data-office-do="recruit">${ICONS.plus} Add another</button>`)}
      ${actions(first ? 'Open office' : 'Add team')}`];
  }
  const recruitsHtml = () => /** @type {Draft} */ (draft).recruits.map(({ name, role, color }, i) => `<li>${faceHtml({ name: name || '?', color })}
    <input class="ctl" name="name" maxlength="${LIMITS.name}" autocomplete="off" aria-label="Name" placeholder="Name" value="${esc(name)}"><input class="ctl" name="role" maxlength="${LIMITS.role}" autocomplete="off" aria-label="Role" placeholder="${i ? 'Role, such as Designer' : 'Team lead'}" value="${esc(role)}">
    ${i ? `<button type="button" class="row-x icon-button" data-office-do="dismiss" data-id="${esc(i)}" aria-label="Remove ${esc(name || 'this agent')}">${ICONS.close}</button>` : '<span class="office-lead">Lead</span>'}</li>`).join('');

  /** @returns {[string, string]} */
  const renameHtml = () => ['<h2>Rename team</h2>', `${field('office-name', 'Name', `<input class="ctl" id="office-name" name="name" maxlength="${LIMITS.name}" required autocomplete="off" value="${esc(draft?.values.name)}" autofocus>`)}${actions('Save')}`];

  /** @param {string} about @param {boolean} fresh @returns {[string, string]} */
  function agentHtml(about, fresh) {
    const own = office(), { values, look, color } = /** @type {Draft} */ (draft), agent = own && !fresh ? agentById(own, about) : null;
    if (!own || !fresh && !agent) return ['<h2>Agent</h2>', `<p class="sub">This agent is no longer in the office.</p><div class="modal-actions"><button type="button" class="btn quiet" ${UIAction('closeOverlays')}>Close</button></div>`];
    const teams = roomy().map(team => ({ value: team.id, name: team.name }));
    return [`<h2>${fresh ? 'New agent' : esc(agent?.name)}</h2>`, `<div class="office-agent-form">
      <div class="office-about">
        ${fresh && teams.length > 1 ? group('Team', chips('team', teams, values.team)) : ''}
        <div class="field-row">${field('office-name', 'Name', `<input class="ctl" id="office-name" name="name" maxlength="${LIMITS.name}" required autocomplete="off" value="${esc(values.name)}" placeholder="Sam"${fresh ? ' autofocus' : ''}>`)}
        ${field('office-role', 'Role', `<input class="ctl" id="office-role" name="role" maxlength="${LIMITS.role}" required autocomplete="off" value="${esc(values.role)}" placeholder="Web developer">`)}</div>
        ${agent?.lead ? '<p class="hint office-lead-note">The lead is the Claude Code chat itself, with the model you pick there.</p>' : `${group('Work', chips('kind', KINDS.filter(({ value }) => value !== 'lead'), values.kind === 'lead' ? 'other' : values.kind))}${group('Model', chips('model', MODELS, values.model))}`}
        ${field('office-brief', 'Instructions', `<textarea class="ctl" id="office-brief" name="brief" maxlength="${LIMITS.brief}" rows="3" placeholder="What ${agent?.lead ? 'the team' : 'this agent'} should always keep in mind">${esc(values.brief)}</textarea>`, { optional: true })}
        ${group('Color', swatches('color', COLORS, color))}
      </div>
      <div class="office-dress">
        <div class="office-portrait" data-office-portrait aria-hidden="true"></div>
        ${stepper('hair', 'Hair', nameOf(HAIRS, look.hair))}${swatches('hairColor', HAIR_CHOICES, look.hairColor ?? HAIR_COLORS[0], { label: 'Hair color' })}
        ${stepper('top', 'Clothes', nameOf(TOPS, look.top))}${swatches('skin', SKIN_CHOICES, look.skin ?? SKINS[1], { label: 'Skin' })}
        <div class="office-chips" role="group" aria-label="More">${EXTRAS.map(({ value, name }) => `<label><input type="checkbox" name="${value}"${look[/** @type {'beard'|'glasses'|'headphones'} */ (value)] ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div>
        <button type="button" class="btn quiet" data-office-do="shuffle">${ICONS.shuffle} Shuffle</button>
      </div></div>
      ${actions(fresh ? 'Add agent' : 'Save', agent && !agent.lead ? '<button type="button" class="btn danger lead" data-office-do="remove">Remove</button>' : '')}`];
  }

  /** @returns {[string, string]} */
  function settingsHtml() {
    const accent = draft?.values.accent ?? ACCENTS[0].value, custom = !ACCENTS.some(({ value }) => value === accent);
    return ['<h2>Office settings</h2>', `<div class="office-sign" data-office-sign>${signHtml()}</div>
      <div class="office-logo-actions" data-office-logo>${logoHtml()}</div>
      ${group('Color', swatches('accent', ACCENTS, accent, { more: `<label data-tip="Your own"><input type="radio" name="accent" value="${esc(accent)}" aria-label="Your own color"${custom ? ' checked' : ''}><span class="office-own-color"${custom ? ` style="background:${esc(accent)}"` : ''}><input type="color" name="own" value="${esc(accent)}" aria-label="Pick a color"></span></label>` }))}
      ${actions('Save')}`];
  }
  const logoHtml = () => `<label class="btn">${office()?.logoUrl ? 'Change logo' : 'Upload logo'}<input class="sr-only" type="file" name="logo" accept="image/png,image/jpeg,image/webp"></label>${office()?.logoUrl ? '<button type="button" class="btn quiet" data-office-do="remove-logo">Remove logo</button>' : ''}`;
  /** The sign on the office's wall, small. */
  function signHtml() {
    const own = office(), accent = draft?.values.accent ?? ACCENTS[0].value;
    return `<span class="office-sign-mark"${own?.logoUrl ? '' : ` style="background:${esc(accent)};color:${onColor(accent)}"`}>${own?.logoUrl ? `<img src="${esc(own.logoUrl)}" alt="">` : esc(letter(projectName()))}</span><span class="office-sign-name">${esc(projectName())}</span><i style="background:${esc(accent)}"></i>`;
  }

  /** @returns {[string, string]} */
  const connectHtml = () => ['<h2>Connect Claude Code</h2>', `<div class="office-connect" data-office-connect>${connectBody()}</div><div class="modal-actions"><button type="button" class="btn" ${UIAction('closeOverlays')}>Done</button></div>`];
  /** The folder that the command of this dialog connected. */
  const connected = () => office()?.connections.find(item => item.setupExpiresAt === null && item.personId === me() && !draft?.known.has(item.id));
  /** The command for the chosen terminal. PowerShell gets the shell of Git for Windows, which Claude Code uses there too. */
  const commandText = () => { const command = draft?.setup?.command ?? ''; return draft?.windows ? `& "$env:ProgramFiles\\Git\\bin\\sh.exe" -c '${command}'` : command; };
  function connectBody() {
    const own = office(), { setup, failure, windows } = /** @type {Draft} */ (draft), now = (api.serverNow?.() ?? Date.now()) / 1000;
    if (!own) return '';
    const folders = own.connections.filter(item => item.setupExpiresAt === null), fresh = connected(), over = !!setup && (setup.used || setup.expiresAt <= now);
    const time = setup ? formatInstant(setup.expiresAt * 1000, data.timeZone || 'UTC', () => {}).slice(11, 16) : '';
    const system = (/** @type {string} */ name, /** @type {string} */ label, /** @type {boolean} */ on) => `<button type="button" class="${on ? 'on' : ''}" aria-pressed="${on}" data-office-do="system" data-name="${esc(name)}">${label}</button>`;
    const command = fresh ? `<p class="office-connect-state" data-state="done" role="status">${esc(fresh.name)} is connected</p><button type="button" class="btn quiet" data-office-do="setup">Connect another folder</button>`
      : failure ? `<p class="office-connect-state" data-state="fail">${esc(failure)}</p><button type="button" class="btn" data-office-do="setup">Try again</button>`
        : over ? '<p class="office-connect-state">This command no longer works.</p><button type="button" class="btn" data-office-do="setup">New command</button>'
          : !setup ? '<p class="office-connect-state" role="status" tabindex="-1">Making a command…</p>'
            : `<div class="seg office-systems" role="group" aria-label="Your terminal">${system('unix', 'macOS, Linux, WSL', !windows)}${system('windows', 'Windows', windows)}</div><div class="pw-box office-command"><code class="mono" role="textbox" aria-readonly="true" tabindex="0" aria-label="Command">${esc(commandText())}</code><button type="button" class="btn" data-office-do="copy">${ICONS.copy} Copy</button></div><span class="hint">${windows ? 'In PowerShell, with Git for Windows installed. ' : ''}The command works until ${esc(time)}.</span><p class="office-connect-state" data-state="wait" role="status">Waiting for the folder…</p>`;
    return `<ol class="office-steps">
        <li><b>In a terminal, go to the project’s folder and run this once</b>${command}</li>
        <li><b>Open the folder in Claude Code and type <kbd>/office</kbd> with what you want done</b><span class="hint">In the desktop app or a terminal. That chat becomes the team’s lead.</span></li>
      </ol>
      <p class="hint">Everybody in this project sees what is said in that chat, and which files and programs the agents work with. The office doesn’t keep what is in the files.</p>
      ${folders.length ? `<section class="office-folders" aria-label="Connected folders"><h3>Connected folders</h3><ul>${folders.map(item => `<li>${ICONS.plug}<span><b>${esc(item.name)}</b><small>${esc(item.personId === me() ? 'You' : item.person)}, ${item.lastUsedAt ? `used ${ago(Math.max(0, now - item.lastUsedAt))}` : 'not used yet'}</small></span><button type="button" class="btn quiet" data-office-do="disconnect" data-id="${esc(item.id)}">Disconnect</button></li>`).join('')}</ul></section>` : ''}`;
  }

  // ---------- what the open dialog does ----------

  /** Whether saving goes on: only while there is a connection, and one save at a time. */
  function busy(/** @type {boolean} */ on) { for (const button of form?.querySelectorAll('button[type="submit"]') ?? []) /** @type {HTMLButtonElement} */ (button).disabled = on; }
  /**
   * Sends one change of the open form. The form closes once it is saved, and stays as it is when it isn't.
   * @param {string} operation @param {any} payload @param {{revision?:number,done?:string}} [options]
   */
  async function save(operation, payload, { revision, done } = {}) {
    const own = form;
    if (!own || recovery?.ensureOnline() === false) return;
    busy(true);
    try {
      await commands.execute(operation, payload, { interactionKey: `office-form:${draft?.id}`, ...(revision === undefined ? {} : { expectedRevision: revision }) });
    } catch (error) {
      if (own === form) busy(false);
      if (/** @type {any} */ (error)?.code === 'revision_conflict') void load({ background: true });
      if (!presentFormError(own, error, app())) report(error);
      return;
    }
    await load({ background: true });
    completeForm(own, () => app()?.closeOverlays());
    if (done) toast(done);
  }
  const missing = (/** @type {string} */ name, /** @type {string} */ message) => { app()?.fieldError?.(form, name, message); };
  /** A look without what follows from the agent's color, as the server keeps it. @param {Look} look */
  const kept = look => Object.fromEntries(Object.entries(look).filter(([, value]) => value !== undefined && value !== false));

  function submit() {
    const own = office(), id = place()?.id;
    if (!form || !draft || !id) return;
    read();
    const [kind, about = NEW] = draft.id.split(':'), { values, recruits, look, color } = draft, text = (/** @type {string} */ name) => (values[name] ?? '').trim();
    if (kind === 'open' || kind === 'team-new') {
      if (!text('name')) return missing('team', 'Give the team a name.');
      const chosen = recruits.filter((item, i) => !i || item.name.trim() || item.role.trim()), gap = chosen.find(item => !item.name.trim() || !item.role.trim());
      if (gap) {
        const at = recruits.indexOf(gap), empty = gap.name.trim() ? 'role' : 'name';
        /** @type {HTMLElement|undefined} */ (form.querySelectorAll(`[data-office-recruits] [name="${empty}"]`)[at])?.focus();
        return toast(empty === 'name' ? 'Give every agent a name.' : `What is ${gap.name.trim()}’s role?`, 'error');
      }
      const team = { name: text('name'), agents: chosen.map((item, i) => ({ name: item.name.trim(), role: item.role.trim(), kind: kindOf(item.role, !i), color: item.color, look: kept(item.look) })) };
      if (kind === 'open') void save('office.open', { projectId: id, teams: [team] }); else void save('office.team.add', { projectId: id, team }, { done: 'Team added' });
      return;
    }
    if (!own) return;
    if (kind === 'team') {
      const team = teamById(own, about);
      if (!text('name')) return missing('name', 'Give the team a name.');
      if (!team || team.name === text('name')) { app()?.closeOverlays(); return; }
      void save('office.team.update', { teamId: about, name: text('name') }, { revision: team.revision });
    } else if (kind === 'settings') {
      if (values.accent === own.accent) { app()?.closeOverlays(); return; }
      void save('office.update', { projectId: id, accent: values.accent }, { revision: own.revision });
    } else if (kind === 'agent' || kind === 'agent-new') {
      if (!text('name')) return missing('name', 'Give the agent a name.');
      if (!text('role')) return missing('role', 'What does this agent do?');
      const before = kind === 'agent' ? agentById(own, about) : null;
      const agent = { name: text('name'), role: text('role'), kind: before?.lead ? 'lead' : values.kind, brief: text('brief'), color, look: kept(look), model: before?.lead ? before.model : values.model || null };
      if (kind === 'agent-new') void save('office.agent.add', { teamId: values.team, agent }, { done: `${agent.name} is in the office` });
      else if (before) void save('office.agent.update', { agentId: about, agent }, { revision: before.revision });
    }
  }

  /** Takes over what the form's fields hold now. */
  function read() {
    if (!form || !draft) return;
    const { values } = draft, get = (/** @type {string} */ name) => /** @type {any} */ (form?.elements.namedItem(name));
    if (form.querySelector('[data-office-recruits]')) {
      values.name = get('team').value;
      draft.recruits.forEach((item, i) => { const row = form?.querySelectorAll('[data-office-recruits] li')[i]; if (row) { item.name = /** @type {any} */ (row.querySelector('[name="name"]')).value; item.role = /** @type {any} */ (row.querySelector('[name="role"]')).value; } });
      return;
    }
    for (const name of ['name', 'role', 'brief', 'kind', 'model', 'team', 'accent']) if (get(name)) values[name] = get(name).value;
    if (!form.querySelector('[data-office-portrait]')) return;
    draft.color = get('color').value || draft.color;
    for (const name of /** @type {const} */ (['skin', 'hairColor'])) if (get(name).value) draft.look[name] = get(name).value;
    for (const { value } of EXTRAS) draft.look[/** @type {'beard'|'glasses'|'headphones'} */ (value)] = get(value).checked;
  }
  function dress() {
    if (!draft || !form) return;
    const colors = /** @type {HTMLElement|null} */ (form.querySelector('[aria-label="Hair color"]'));
    if (colors) colors.inert = draft.look.hair === 'scarf' && !draft.look.beard;
    portrait?.set({ topColor: draft.color, ...kept(draft.look) });
  }

  function changed(/** @type {any} */ input) {
    if (!form || !draft) return;
    if (input.name === 'logo') { if (input.files?.[0]) void upload(input.files[0]); return; }
    // a color of one's own is picked in the browser's window, which belongs to the last swatch
    if (input.name === 'own') { const radio = input.closest('label').querySelector('[type="radio"]'); radio.value = input.value; radio.checked = true; input.parentElement.style.background = input.value; }
    const before = JSON.stringify([draft.look, draft.color]);
    read();
    if (input.name === 'kind') draft.kindPicked = true;
    if (input.name === 'role' && !draft.kindPicked && form.querySelector('[name="kind"]')) {
      const kind = kindOf(draft.values.role), radio = /** @type {any} */ (form.querySelector(`[name="kind"][value="${kind === 'lead' ? 'other' : kind}"]`));
      radio.checked = true; draft.values.kind = radio.value;
    }
    const row = input.closest('[data-office-recruits] li');
    if (row && input.name === 'name') row.querySelector('.office-face').textContent = initials(input.value || '?');
    const sign = form.querySelector('[data-office-sign]');
    if (sign) setTrustedHTML(sign, signHtml());
    if (JSON.stringify([draft.look, draft.color]) !== before) dress();
  }

  /** Names the hair or the clothes between their arrows. @param {'hair'|'top'} part @param {string} name */
  const show = (part, name) => { const place = form?.querySelector(`[data-office-shows=${part}]`); if (place) place.textContent = name; };
  const redrawRecruits = () => { const list = form?.querySelector('[data-office-recruits]'); if (list) setTrustedHTML(list, recruitsHtml()); };
  /** @type {Record<string, (button:HTMLElement) => void>} */
  const ACTIONS = {
    recruit() {
      if (!draft || draft.recruits.length >= LIMITS.agents) { toast(`A team has room for ${LIMITS.agents} agents.`, 'info'); return; }
      read();
      const { recruits } = draft, used = new Set([...recruits, ...(office()?.agents ?? [])].map(item => item.name)), next = SUGGESTED.find(item => !used.has(item.name)) ?? { name: '', role: '' };
      recruits.push({ name: next.name, role: draft.id === 'open' ? next.role : '', ...newLook((office()?.agents.length ?? 0) + recruits.length) });
      redrawRecruits();
      const added = /** @type {HTMLInputElement|null} */ (form?.querySelector('[data-office-recruits] li:last-child [name="name"]') ?? null);
      added?.focus(); added?.select();
    },
    dismiss(button) {
      if (!draft) return;
      read(); draft.recruits.splice(Number(button.dataset.id), 1); redrawRecruits();
      /** @type {HTMLElement|null} */ (form?.querySelector('[data-office-do="recruit"]') ?? null)?.focus();
    },
    step(button) {
      if (!draft || !form) return;
      const name = /** @type {'hair'|'top'} */ (button.dataset.name), list = name === 'hair' ? HAIRS : TOPS, at = Math.max(0, list.findIndex(item => item.value === draft?.look[name])), next = list[(at + Number(button.dataset.by) + list.length) % list.length];
      draft.look[name] = next.value;
      show(name, next.name);
      dress();
    },
    shuffle() {
      if (!draft || !form) return;
      draft.look = anyLook();
      const { look } = draft;
      for (const [name, list] of /** @type {const} */ ([['hair', HAIRS], ['top', TOPS]])) show(name, nameOf(list, look[name]));
      for (const name of /** @type {const} */ (['skin', 'hairColor'])) /** @type {any} */ (form.elements.namedItem(name)).value = look[name];
      for (const { value } of EXTRAS) /** @type {any} */ (form.elements.namedItem(value)).checked = !!look[/** @type {'beard'|'glasses'|'headphones'} */ (value)];
      dress();
    },
    remove() {
      const own = office(), agent = own && draft ? agentById(own, draft.id.split(':')[1]) : null;
      if (!own || !agent) return;
      app()?.confirm({
        title: `Remove ${agent.name}?`, action: 'Remove', text: `They leave the office. Their open tasks go to ${leadOf(own, agent.teamId)?.name ?? 'the lead'}.`,
        confirm: () => save('office.agent.remove', { agentId: agent.id }, { revision: agent.revision }),
      });
    },
    'remove-logo': () => void changeLogo(() => api.removeOfficeLogo(place()?.id)),
    setup: () => void askSetup(),
    system(button) { if (draft) draft.windows = button.dataset.name === 'windows'; paintConnect(); },
    async copy() {
      try { await windowObject.navigator.clipboard.writeText(commandText()); toast('Copied'); } catch { toast('Copy failed. Select the command and copy it.', 'error'); }
    },
    disconnect(button) {
      const id = button.dataset.id ?? '', folder = office()?.connections.find(item => item.id === id);
      if (folder) app()?.confirm({
        title: `Disconnect ${folder.name}?`, action: 'Disconnect', text: 'Claude Code in this folder no longer shows here or takes orders. To take the office’s files out of the folder too, run “sh .claude/office/remove.sh” in it, on Windows with Git Bash.',
        confirm: () => commands.execute('office.disconnect', { connectionId: id }, { interactionKey: `office-disconnect:${id}` }).catch(report).then(() => load({ background: true })),
      });
    },
  };

  async function upload(/** @type {File} */ file) {
    if (file.size > LOGO_BYTES) { toast('Choose a picture up to 5 MB.', 'error'); return; }
    await changeLogo(() => api.uploadOfficeLogo(place()?.id, file));
  }
  async function changeLogo(/** @type {() => Promise<unknown>} */ run) {
    if (recovery?.ensureOnline() === false) return;
    try { await (recovery?.trackWrite?.(run()) ?? run()); } catch (error) { report(error); return; }
    await load({ background: true });
    const sign = form?.querySelector('[data-office-sign]'), choice = form?.querySelector('[data-office-logo]');
    if (!sign || !choice) return;
    const held = choice.contains(documentObject.activeElement);
    setTrustedHTML(sign, signHtml()); setTrustedHTML(choice, logoHtml());
    if (held) choice.querySelector('input')?.focus();
  }

  // ---------- connecting ----------

  /** Asks the server for a command that connects one folder. */
  async function askSetup() {
    const own = draft, id = place()?.id;
    if (!own || !id) return;
    own.known = new Set(office()?.connections.filter(item => item.setupExpiresAt === null).map(item => item.id));
    Object.assign(own, { setup: null, failure: '', asked: true }); paintConnect();
    try { own.setup = { ...await api.request(`/api/projects/${encodeURIComponent(id)}/office/connections`, { method: 'POST' }), used: false }; } catch (error) { own.failure = /** @type {any} */ (error)?.message || 'The command could not be made.'; }
    if (draft !== own) return;
    paintConnect(); clearTimer(expiry);
    if (own.setup) expiry = setTimer(paintConnect, Math.max(0, own.setup.expiresAt * 1000 - (api.serverNow?.() ?? Date.now())) + 500);
  }
  function paintConnect() {
    // a command works once, also when its folder is disconnected again
    if (draft?.setup && connected()) draft.setup.used = true;
    const box = form?.querySelector('[data-office-connect]'), body = draft?.id === 'connect' && box ? connectBody() : '';
    if (!box || !body || body === drawn) return;
    const held = box.contains(documentObject.activeElement) ? /** @type {HTMLElement} */ (documentObject.activeElement).dataset : null;
    drawn = body; setTrustedHTML(box, body);
    if (!held) return;
    // the keyboard stays on what it pressed, or goes to what comes next
    const same = [.../** @type {NodeListOf<HTMLElement>} */ (box.querySelectorAll('[data-office-do]'))].find(item => ['officeDo', 'name', 'id'].every(key => item.dataset[key] === held[key]));
    (same ?? ['[data-office-do="copy"]', '[data-office-do="setup"]', '[tabindex="-1"]'].map(selector => /** @type {HTMLElement|null} */ (box.querySelector(selector))).find(Boolean))?.focus({ preventScroll: true });
  }
  let drawn = '';

  // ---------- coming and going ----------

  function close() { turn++; clearTimer(expiry); portrait?.dispose(); portrait = null; form = null; draft = null; drawn = ''; }
  async function showPortrait(/** @type {HTMLElement} */ stage) {
    const own = ++turn, calm = windowObject.matchMedia('(prefers-reduced-motion: reduce)').matches;
    try {
      const { createPortrait } = await loadPortrait();
      if (own !== turn || !draft) return;
      const made = await createPortrait(stage, { models, look: { topColor: draft.color, ...kept(draft.look) }, calm });
      if (own !== turn) { made.dispose(); return; }
      portrait = made; dress();
    } catch { if (own === turn) stage.hidden = true; }
  }

  documentObject.addEventListener('click', event => {
    const button = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest?.('[data-office-do]'));
    if (button && form?.contains(button) && !button.matches(':disabled')) ACTIONS[button.dataset.officeDo ?? '']?.(button);
  }, true);
  for (const type of ['input', 'change']) documentObject.addEventListener(type, event => {
    const input = /** @type {any} */ (event.target);
    if (form?.contains(input) && (type === 'change') === ['radio', 'checkbox', 'file'].includes(input.type)) changed(input);
  });
  documentObject.addEventListener('submit', event => {
    if (event.target !== form || !form) return;
    event.preventDefault(); submit();
  });

  return {
    html, close,
    /** Forms with two columns or a long line need the room. @param {string} id */
    isWide: id => !/^(?:team:|settings)/.test(id),
    /** Starts the dialog that the app has just put on the page, or ends one that is gone. */
    mount() {
      const shown = /** @type {HTMLFormElement|null} */ (documentObject.querySelector('#overlay-root form[data-office-form]'));
      if (shown === form) return;
      if (!shown) { close(); return; }
      turn++; portrait?.dispose(); portrait = null; drawn = ''; form = shown;
      const stage = /** @type {HTMLElement|null} */ (form.querySelector('[data-office-portrait]'));
      if (stage) { dress(); void showPortrait(stage); }
      if (draft?.id === 'connect' && !draft.asked) void askSetup();
    },
    /** The office was read again: the dialog that waits for a folder shows it. */
    update: paintConnect,
  };
}
