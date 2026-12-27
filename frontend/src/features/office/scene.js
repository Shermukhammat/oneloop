// @ts-check

/** The live 3D office: one canvas, a camera to look around with and a way to walk inside. It shows the state it is given and never asks the server for anything. */

import { Matrix4, MeshLambertMaterial, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from './three.js';
import { createCast, STATUSES } from './cast.js';
import { loadModel } from './glb.js';
import { planOffice, roomAt } from './layout.js';
import { initials } from './looks.js';
import { FACE } from './paint.js';
import { createRoom, gather } from './room.js';
import { createTags } from './tags.js';
import { createView } from './view.js';
import { createWalk } from './walk.js';

const FRAME = 1 / 30;
/** The person who walks: the boss. @type {import('./people.js').Look} */
const BOSS = Object.freeze({ top: 'blazer', topColor: '#b9834a', trimColor: '#f4f1ea', hair: 'side', legsColor: '#30343f' });
/** The words on the glass of the rooms everybody shares. */
const ROOMS = Object.freeze({ meeting: 'Meeting', kitchen: 'Kitchen', lounge: 'Lounge', games: 'Games' });

/**
 * @typedef {import('./cast.js').Member & {about?:string,kind:'lead'|'design'|'frontend'|'backend'|'mobile'|'testing'|'writing'|'other'}} TeamMember
 * @typedef {{id:string,name:string,accent?:string}} Team
 * @typedef {{brand:import('./room.js').Brand,teams:Team[],people:TeamMember[],tasks:import('./cast.js').WallTask[],columns:{title:string,color:string}[]}} OfficeState
 *   every team has a room, and its lead sits at seat 0
 */

/**
 * @param {HTMLElement} container
 * @param {{models:string,theme:'day'|'night',calm?:boolean,onPick:(id:string|null) => void,onNear:(id:string|null) => void,onWalk:(on:boolean) => void}} options
 *   `calm` holds every movement for people who ask for less motion; `onNear` tells who stands close to the person who walks
 */
export async function createScene(container, { models, theme, calm = false, onPick, onNear, onWalk }) {
  const [people, kit] = await Promise.all([loadModel(`${models}/people.glb`), loadModel(`${models}/office.glb`),
    document.fonts.load(`650 40px ${FACE}`), document.fonts.load(`700 40px ${FACE}`), document.fonts.load(`600 40px ${FACE}`)]);
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = NeutralToneMapping; renderer.setClearColor(0x000000, 0); renderer.localClippingEnabled = true;
  container.append(canvas);
  const scene = new Scene(), camera = new PerspectiveCamera(24, 1, 1, 90), view = createView(camera);
  const propMaterial = new MeshLambertMaterial({ vertexColors: true });
  const walk = createWalk({ people, look: BOSS, camera, onNear });
  scene.add(walk.group);
  /** @type {Map<string, any>} */
  const held = new Map();
  const propGeometry = (/** @type {string} */ name, /** @type {string} */ color) => {
    const key = `${name}/${color}`;
    if (!held.has(key)) held.set(key, gather(kit, [{ name, at: new Matrix4(), own: color }], color));
    return held.get(key);
  };

  /** @type {ReturnType<typeof planOffice>} */ let plan;
  /** @type {ReturnType<typeof createRoom> | null} */ let room = null;
  /** @type {ReturnType<typeof createCast> | null} */ let cast = null;
  /** @type {OfficeState | null} */ let state = null;
  /** How many desks every team has had, so a room never shrinks while the page is open. @type {Map<string, number>} */
  const desks = new Map();
  let built = '', planned = '', time = theme, light = 0, late = false, minute = 0;
  // a press on a tag means its person, so the keys stay with the office as after a press on them
  const tags = createTags(container, { onPick(id) { canvas.focus({ preventScroll: true }); onPick(id); } });

  function drawBoard(/** @type {number} */ team, /** @type {import('./cast.js').WallTask[]} */ tasks) {
    const { people: everybody, columns } = /** @type {OfficeState} */ (state);
    room?.setBoard(team, STATUSES.map((status, i) => {
      const own = tasks.filter(task => task.status === status);
      return { ...columns[i], count: own.length, cards: own.map(task => {
        const who = everybody.find(member => member.id === task.agent);
        return { id: task.id, title: task.title, color: who?.color ?? '#a7adb7', initials: who ? initials(who.name) : '' };
      }) };
    }));
  }

  /** Shows a new state. Only what changed is built again: the plan when a team or a desk is added, the building when its things or its names change. */
  function setState(/** @type {OfficeState} */ next) {
    const first = state === null;
    state = next;
    tags.set(next.people);
    if (cast && !calm && [...cast.actors.keys()].some(id => !next.people.some(member => member.id === id))) {
      // whoever leaves walks out of the room they know; the rest follows after that
      const known = cast.actors;
      late = true;
      cast.setTeam(next.people.filter(member => known.has(member.id))); cast.setBoard(next.tasks);
      wake();
      return;
    }
    late = false;
    const workers = next.teams.map(team => { const own = Math.max(desks.get(team.id) ?? 0, ...next.people.filter(member => member.team === team.id).map(member => member.seat)); desks.set(team.id, own); return own; });
    const shape = JSON.stringify([next.teams.map(team => team.id), workers]);
    const looks = JSON.stringify([next.brand.name, next.brand.accent, next.brand.logo ? /** @type {any} */ (next.brand.logo).src ?? 'logo' : '', next.teams, next.people.map(member => [member.team, member.seat, member.color, member.kind])]);
    const again = shape !== planned;
    if (again || looks !== built) {
      const old = room;
      if (again) { plan = planOffice(workers.length ? workers : [4]); planned = shape; }
      const owners = plan.seats.map((_, index) => {
        const team = plan.teams.findIndex(({ first: from, count }) => index >= from && index < from + count), owner = next.people.find(member => member.team === next.teams[team]?.id && member.seat === index - plan.teams[team].first);
        return owner ? { kind: owner.kind, color: owner.color } : null;
      });
      const labels = plan.rooms.map(item => (item.kind === 'team' ? next.teams[item.team]?.name ?? '' : ROOMS[item.kind]));
      room = createRoom({ renderer, kit, plan, brand: next.brand, teams: next.teams, owners, labels });
      room.setTime(time); room.setClock(new Date()); scene.add(room.group); built = looks;
      if (again) {
        const known = new Set(cast?.actors.keys());
        if (cast) { scene.remove(cast.group); cast.dispose(); }
        cast = createCast({ plan, teams: next.teams.map(team => team.id), room, people, propGeometry, propMaterial, drawBoard, onGlow(value) { light = value; }, calm });
        scene.add(cast.group);
        cast.setTeam(next.people.filter(member => first || known.has(member.id)), true); cast.setBoard(next.tasks, true);
        view.setSize(plan); walk.setPlace(plan, cast);
      } else cast?.setRoom(room);
      if (old) { scene.remove(old.group); old.dispose(); }
    }
    cast?.setTeam(next.people); cast?.setBoard(next.tasks);
    renderer.shadowMap.needsUpdate = true; roomy(); wake();
  }

  // ---- hands: a mouse, fingers or keys ----

  let width = 1, height = 1;
  /** @type {Map<number, {x:number,y:number}>} */
  const fingers = new Map();
  let moved = 0, spread = 0, tapped = 0;
  const listeners = new AbortController(), on = (/** @type {any} */ target, /** @type {string} */ type, /** @type {any} */ run, options = {}) => target.addEventListener(type, run, { signal: listeners.signal, ...options });
  on(canvas, 'pointerdown', (/** @type {PointerEvent} */ e) => { canvas.focus({ preventScroll: true }); canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (fingers.size === 1) moved = 0; spread = 0; });
  on(canvas, 'pointermove', (/** @type {PointerEvent} */ e) => {
    const last = fingers.get(e.pointerId);
    if (!last) { hover(e); return; }
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    moved += Math.abs(dx) + Math.abs(dy); last.x = e.clientX; last.y = e.clientY;
    if (fingers.size === 2) {
      const [a, b] = [...fingers.values()], now = Math.hypot(a.x - b.x, a.y - b.y);
      if (spread) (walk.on ? walk : view).zoom(now / spread);
      spread = now; if (!walk.on) view.drag(dx / 2, dy / 2, true);
    } else if (walk.on) walk.drag(dx, dy);
    else view.drag(dx, dy, e.shiftKey || e.buttons === 2 || e.buttons === 4);
    wake();
  });
  const lift = (/** @type {PointerEvent} */ e) => {
    if (!fingers.delete(e.pointerId)) return;
    spread = 0;
    if (moved < 6 && e.type === 'pointerup' && fingers.size === 0) tap(e);
  };
  function tap(/** @type {PointerEvent} */ e) {
    const id = find(e), spot = id ? null : floorAt(e), again = e.timeStamp - tapped < 380;
    tapped = e.timeStamp;
    if (walk.on) { if (id) onPick(id); else if (spot) { walk.walkTo(spot); wake(); } return; }
    if (again && spot) { const found = roomAt(plan, spot.x, spot.z); if (found) { view.look(found.rect); wake(); return; } }
    onPick(id);
  }
  on(canvas, 'pointerup', lift); on(canvas, 'pointercancel', lift);
  on(canvas, 'contextmenu', (/** @type {Event} */ e) => e.preventDefault());
  on(canvas, 'wheel', (/** @type {WheelEvent} */ e) => { e.preventDefault(); (walk.on ? walk : view).zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0012))); wake(); }, { passive: false });
  on(canvas, 'keydown', (/** @type {KeyboardEvent} */ e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (walk.on && e.code === 'KeyE' && walk.near) { e.preventDefault(); if (!e.repeat) onPick(walk.near); return; }
    if (walk.on ? walk.key(e.code, true) : view.key(e.key)) { e.preventDefault(); wake(); }
  });
  on(canvas, 'keyup', (/** @type {KeyboardEvent} */ e) => { walk.key(e.code, false); });
  on(canvas, 'blur', () => walk.letGo());

  // ---- people on the screen ----

  const p = new Vector3(), q = new Vector3();
  /** The person under the pointer: whoever's body line passes closest to it. */
  function find(/** @type {PointerEvent} */ e) {
    const bounds = canvas.getBoundingClientRect(), x = e.clientX - bounds.left, y = e.clientY - bounds.top;
    let best = null, least = Infinity;
    for (const [id, actor] of cast?.actors ?? []) {
      if (actor.solid < 0.5) continue;
      project(actor.head(p)); project(q.set(actor.x, actor.place === 'floor' ? 0.1 : 0.55, actor.z));
      if (p.z > 1 || q.z > 1) continue;
      const dy = q.y - p.y || 1, k = Math.min(1, Math.max(0, (y - p.y) / dy)), away = Math.hypot(x - (p.x + (q.x - p.x) * k), y - (p.y + dy * k)), size = Math.max(13, Math.abs(dy) * 0.42);
      if (away < size && away < least) { least = away; best = id; }
    }
    return best;
  }
  /** The place on the floor under the pointer. */
  function floorAt(/** @type {PointerEvent} */ e) {
    const bounds = canvas.getBoundingClientRect();
    p.set((e.clientX - bounds.left) / width * 2 - 1, 1 - (e.clientY - bounds.top) / height * 2, 0.5).unproject(camera).sub(camera.position);
    const k = -camera.position.y / p.y;
    if (!(k > 0) || !plan) return null;
    const spot = { x: camera.position.x + p.x * k, z: camera.position.z + p.z * k };
    return Math.abs(spot.x) < plan.width / 2 && Math.abs(spot.z) < plan.depth / 2 ? spot : null;
  }
  /** @type {string|null} */
  let over = null;
  function hover(/** @type {PointerEvent} */ e) {
    const id = find(e);
    if (id !== over) { over = id; canvas.style.cursor = id ? 'pointer' : ''; }
  }
  function project(/** @type {Vector3} */ v) { v.project(camera); v.x = (v.x + 1) / 2 * width; v.y = (1 - v.y) / 2 * height; return v; }

  /** The names on the walls as they are on the page, in short pieces because a wall runs aslant. Close up a name is too big for a tag to hide. */
  function signs() {
    /** @type {import('./tags.js').Box[]} */
    const boxes = [];
    if (!walk.on) for (const { wall, x, y, z, turn, wide, high } of room?.names ?? []) {
      if (wall.sunk > 0.5) continue;
      const piece = wide / 4;
      for (let k = -2; k < 2; k++) {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const along of [k * piece, (k + 1) * piece]) for (const up of [-high / 2, high / 2]) {
          project(p.set(x + Math.cos(turn) * along, y + up, z - Math.sin(turn) * along));
          x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        }
        if (y1 - y0 < 70) boxes.push({ x: (x0 + x1) / 2, y: y1, wide: x1 - x0, high: y1 - y0 });
      }
    }
    return boxes;
  }

  /** Tags say more when there is room for it: on a wide page or close up. */
  function roomy() { const each = width / Math.sqrt(Math.max(4, cast?.actors.size ?? 0)) * Math.min(3, view.eye.zoom); tags.setSize(walk.on || each > 540 ? 'all' : each > 200 ? 'name' : 'icon'); }

  // ---- time ----

  let last = 0, owed = 0, running = 0, shade = 0, slow = 0, ratio = Math.min(2, devicePixelRatio), seen = true;
  function step(/** @type {number} */ dt, now = false) {
    if (late && ![...(cast?.actors.keys() ?? [])].some(id => !state?.people.some(member => member.id === id))) setState(/** @type {OfficeState} */ (state));
    cast?.update(dt);
    view.step(dt, calm || now);
    const inside = cast ? walk.step(calm && !walk.on ? 9 : dt) : false;
    const changed = room?.walls.update(camera.position, calm || now ? 9 : dt, walk.on, cast?.feet() ?? []) ?? false;
    // a seated team barely changes its shadows, so they are drawn a few times a second
    shade += dt; minute += dt;
    if (cast?.moving || changed || inside || shade > 0.2) { renderer.shadowMap.needsUpdate = true; shade = 0; }
    if (minute > 20) { minute = 0; room?.setClock(new Date()); }
    room?.setPad(light);
  }
  function draw(pace = 0.16) {
    renderer.render(scene, camera);
    roomy();
    const near = walk.on ? 7.5 : Infinity;
    tags.follow([...(cast?.actors ?? [])].map(([id, actor]) => {
      const away = Math.hypot(actor.x - camera.position.x, actor.z - camera.position.z); project(actor.head(p));
      return { id, x: p.x, y: p.y, visible: actor.solid > 0.6 && away < near && p.z < 1 && p.x > 0 && p.x < width && p.y > 0 && p.y < height + 40 };
    }), width, pace, signs());
  }
  function tick(/** @type {number} */ now) {
    running = requestAnimationFrame(tick);
    const dt = Math.min(0.25, (now - last) / 1000); last = now; owed += dt;
    if (owed < FRAME * (walk.flight > 0 ? 0.45 : 0.9)) return;
    const before = performance.now();
    step(Math.min(0.1, owed)); owed = 0; draw();
    // a slow machine gets fewer pixels rather than fewer movements
    slow = slow * 0.95 + (performance.now() - before + Math.max(0, dt * 1000 - 40)) * 0.05;
    if (slow > 30 && ratio > 1) { ratio = Math.max(1, ratio - 0.25); slow = 10; resize(); }
    // nothing moves by itself while everybody is calm
    if (calm && !walk.on && walk.flight === 0) sleep();
  }
  const wake = () => { if (!running && seen && !document.hidden) { last = performance.now(); running = requestAnimationFrame(tick); } };
  const sleep = () => { cancelAnimationFrame(running); running = 0; };
  on(document, 'visibilitychange', () => (document.hidden ? sleep() : wake()));

  let padding = { top: 0, right: 0, bottom: 0, left: 0 };
  function resize() {
    // a page that is put away for a while has no size, and comes back with the one it had
    if (width > 1 && !container.clientWidth) return;
    width = Math.max(1, container.clientWidth); height = Math.max(1, container.clientHeight);
    renderer.setPixelRatio(ratio); renderer.setSize(width, height); view.setPage(width, height, padding);
    if (cast) { step(0, true); renderer.shadowMap.needsUpdate = true; draw(1); }
  }
  const watcher = new ResizeObserver(resize); watcher.observe(container);
  const onPage = new IntersectionObserver(entries => { seen = entries[entries.length - 1].isIntersecting; if (seen) wake(); else sleep(); }); onPage.observe(container);
  resize();

  return {
    canvas, setState, walk,
    toss(/** @type {string} */ from, /** @type {string} */ to) { cast?.toss(from, to); },
    /** Somebody goes to another person and says something there, or from where they are when one of the two has no time. @param {string} from @param {string} to @param {string} text */
    visit(from, to, text) { if (!cast?.visit(from, to, { onStart() { tags.say(from, text); } })) tags.say(from, text); },
    /** @param {'day'|'night'} next */
    setTime(next) { time = next; room?.setTime(next); wake(); },
    /** @param {boolean} next */
    setCalm(next) { if (next !== calm) { calm = next; cast?.setCalm(next); if (late && state) setState(state); wake(); } },
    /** What covers the edges of the page, so the office stays clear of it. @param {Partial<typeof padding>} next pixels */
    setPadding(next) { padding = { ...padding, ...next }; view.setPage(width, height, padding); wake(); },
    /** Turns to whoever walks here, when they are free to. @param {string} id */
    attend(id) { cast?.attend(id); },
    say: tags.say, pick: tags.pick,
    /** Draws at once, so a page that moved the canvas shows no empty frame. */
    redraw() { if (cast) draw(); },
    /** @param {number} factor */
    zoom(factor) { (walk.on ? walk : view).zoom(factor); wake(); },
    reset() { view.reset(); wake(); },
    /** Looks closely at one person. @param {string} id */
    focus(id) { const actor = cast?.actors.get(id); if (actor && !walk.on) { view.near(actor); wake(); } },
    /** Looks at one team's room. @param {string} id */
    lookAt(id) { const team = state?.teams.findIndex(item => item.id === id) ?? -1, found = plan?.rooms.find(item => item.kind === 'team' && item.team === team); if (found && !walk.on) { view.look(found.rect); wake(); } },
    /** Walks through the office yourself, or leaves it. @param {boolean} next */
    setWalk(next) { if (cast && next !== walk.on) { walk.go(next); onWalk(next); canvas.focus({ preventScroll: true }); wake(); } },
    /** The stick of a touch screen while somebody walks: to the side and back, from -1 to 1. @param {number} x @param {number} y */
    steer(x, y) { walk.stick.x = x; walk.stick.y = y; wake(); },
    dispose() { sleep(); listeners.abort(); watcher.disconnect(); onPage.disconnect(); tags.dispose(); cast?.dispose(); room?.dispose(); walk.dispose(); for (const geometry of held.values()) geometry.dispose(); propMaterial.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); },
  };
}
