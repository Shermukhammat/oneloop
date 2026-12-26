// @ts-check

/** The live 3D office: one canvas and a camera to look around with. It shows the state it is given and never asks the server for anything. */

import { Color, Matrix4, MeshLambertMaterial, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from '../../../vendor/three/three.module.js';
import { createCast, STATUSES } from './cast.js';
import { loadModel } from './glb.js';
import { planOffice } from './layout.js';
import { FACE } from './paint.js';
import { BUILD_LIGHT } from './people.js';
import { createRoom, gather } from './room.js';
import { createTags } from './tags.js';

const FRAME = 1 / 30;
const VIEW = Object.freeze({ turn: 0.62, rise: 0.47, zoom: 1 });

/**
 * @typedef {import('./cast.js').Member & {about?:string,kind:'lead'|'design'|'frontend'|'backend'|'mobile'|'testing'|'writing'|'other'}} TeamMember
 * @typedef {{brand:import('./room.js').Brand,team:TeamMember[],tasks:import('./cast.js').WallTask[],columns:{title:string,color:string}[]}} OfficeState `seat` 0 is the lead's desk
 */

/**
 * @param {HTMLElement} container
 * @param {{models:string,theme:'day'|'night',calm?:boolean,onPick?:(id:string|null) => void,still?:boolean}} options
 *   `calm` holds every movement for people who ask for less motion; `still` waits for `advance`
 */
export async function createScene(container, { models, theme, calm = false, onPick, still = false }) {
  const [people, kit] = await Promise.all([loadModel(`${models}/people.glb`), loadModel(`${models}/office.glb`),
    document.fonts.load(`650 40px ${FACE}`), document.fonts.load(`700 40px ${FACE}`), document.fonts.load(`600 40px ${FACE}`)]);
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power', preserveDrawingBuffer: still });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = NeutralToneMapping; renderer.setClearColor(0x000000, 0);
  container.append(canvas);
  const scene = new Scene(), camera = new PerspectiveCamera(24, 1, 1, 90);
  const propMaterial = new MeshLambertMaterial({ vertexColors: true });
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
  let desks = 0, built = '', time = theme, light = 0, late = false, minute = 0;
  const tags = createTags(container, { onPick(id) { onPick?.(id); } });

  function drawBoard(/** @type {import('./cast.js').WallTask[]} */ tasks) {
    const { team, columns } = /** @type {OfficeState} */ (state);
    room?.setBoard(STATUSES.map((status, i) => {
      const own = tasks.filter(task => task.status === status);
      return { ...columns[i], count: own.length, cards: own.map(task => {
        const who = team.find(member => member.id === task.agent);
        return { id: task.id, ref: '', title: task.title, color: who?.color ?? '#a7adb7', initials: who ? initials(who.name) : '' };
      }) };
    }));
  }

  /** Shows a new state. Only what changed is built again: the plan when it is out of desks, the room when its things or its name change. */
  function setState(/** @type {OfficeState} */ next) {
    const first = state === null;
    state = next;
    tags.set(next.team);
    if (cast && [...cast.actors.keys()].some(id => !next.team.some(member => member.id === id)) && !calm) {
      // whoever leaves walks out of the room they know; the rest follows after that
      const known = cast.actors;
      late = true;
      cast.setTeam(next.team.filter(member => known.has(member.id))); cast.setBoard(next.tasks);
      wake();
      return;
    }
    late = false;
    const wants = Math.max(desks, ...next.team.map(member => member.seat)), planned = planOffice(wants);
    const look = JSON.stringify([next.brand.name, next.brand.accent, next.brand.logo ? /** @type {any} */ (next.brand.logo).src ?? 'logo' : '', next.team.map(member => [member.seat, member.color, member.kind])]);
    const wider = !plan || planned.seats.length !== plan.seats.length;
    desks = wants;
    if (wider || look !== built) {
      const old = room;
      if (wider) plan = planned;
      const owners = plan.seats.map((_, seat) => { const owner = next.team.find(member => member.seat === seat); return owner ? { kind: owner.kind, color: owner.color } : null; });
      room = createRoom({ renderer, kit, plan, brand: next.brand, owners });
      room.setTime(time); room.setClock(new Date()); scene.add(room.group); built = look;
      if (wider) {
        const known = new Set(cast?.actors.keys());
        if (cast) { scene.remove(cast.group); cast.dispose(); }
        cast = createCast({ plan, room, people, propGeometry, propMaterial, drawBoard, onGlow(value) { light = value; }, calm });
        scene.add(cast.group);
        cast.setTeam(next.team.filter(member => first || known.has(member.id)), true); cast.setBoard(next.tasks, true);
        frameRoom();
      } else cast?.setRoom(room);
      if (old) { scene.remove(old.group); old.dispose(); }
    }
    cast?.setTeam(next.team); cast?.setBoard(next.tasks);
    renderer.shadowMap.needsUpdate = true; roomy(); wake();
  }

  // ---- camera ----

  const eye = { ...VIEW, x: 0, z: 0 }, goal = { ...VIEW, x: 0, z: 0 };
  let distance = 20, width = 1, height = 1;
  const middle = new Vector3();
  /** Moves back until the whole room fits. */
  function frameRoom() {
    if (!plan) return;
    camera.aspect = width / height;
    const corners = [-1, 1].flatMap(a => [-1, 1].flatMap(b => [0, 1].map(c => new Vector3(a * plan.width / 2, c * plan.height * (a > 0 && b > 0 ? 0 : 1), b * plan.depth / 2))));
    distance = 10;
    const tan = Math.tan(camera.fov * Math.PI / 360);
    for (let step = 0; step < 24; step++) {
      aim({ ...VIEW, x: 0, z: 0 }, distance);
      let over = 0;
      for (const corner of corners) { const p = corner.clone().applyMatrix4(camera.matrixWorldInverse); over = Math.max(over, Math.abs(p.x) / (-p.z * tan * camera.aspect), Math.abs(p.y) / (-p.z * tan)); }
      distance *= 1 + (over / 0.965 - 1) * 0.8;
    }
  }
  function aim(/** @type {typeof eye} */ from, /** @type {number} */ base) {
    const far = base / from.zoom, low = 0.52 + 0.45 * Math.min(1, from.zoom - 1);
    middle.set(from.x, Math.max(0.52, low), from.z);
    camera.position.set(middle.x + far * Math.sin(from.turn) * Math.cos(from.rise), middle.y + far * Math.sin(from.rise), middle.z + far * Math.cos(from.turn) * Math.cos(from.rise));
    camera.lookAt(middle); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  }
  const hold = (/** @type {number} */ v, /** @type {number} */ low, /** @type {number} */ high) => Math.min(high, Math.max(low, v));
  function limit() {
    goal.turn = hold(goal.turn, -0.10, 1.45); goal.rise = hold(goal.rise, 0.16, 1.25); goal.zoom = hold(goal.zoom, 0.8, 5);
    if (plan) { goal.x = hold(goal.x, -plan.width / 2, plan.width / 2); goal.z = hold(goal.z, -plan.depth / 2, plan.depth / 2); }
  }

  /** @type {Map<number, {x:number,y:number}>} */
  const fingers = new Map();
  let moved = 0, spread = 0;
  const pan = (/** @type {number} */ dx, /** @type {number} */ dy) => {
    const unit = 2 * distance / goal.zoom * Math.tan(camera.fov * Math.PI / 360) / height, c = Math.cos(goal.turn), s = Math.sin(goal.turn), deep = dy / Math.max(0.3, Math.sin(goal.rise));
    goal.x -= (dx * c + deep * s) * unit; goal.z -= (-dx * s + deep * c) * unit;
  };
  const listeners = new AbortController(), on = (/** @type {any} */ target, /** @type {string} */ type, /** @type {any} */ run, options = {}) => target.addEventListener(type, run, { signal: listeners.signal, ...options });
  on(canvas, 'pointerdown', (/** @type {PointerEvent} */ e) => { canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; spread = 0; });
  on(canvas, 'pointermove', (/** @type {PointerEvent} */ e) => {
    const last = fingers.get(e.pointerId);
    if (!last) { hover(e); return; }
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    moved += Math.abs(dx) + Math.abs(dy); last.x = e.clientX; last.y = e.clientY;
    if (fingers.size === 2) {
      const [a, b] = [...fingers.values()], now = Math.hypot(a.x - b.x, a.y - b.y);
      if (spread) goal.zoom *= now / spread;
      spread = now; pan(dx / 2, dy / 2);
    } else if (e.shiftKey || e.buttons === 2 || e.buttons === 4) pan(dx, dy);
    else { goal.turn -= dx * 0.0052; goal.rise += dy * 0.0044; }
    limit(); wake();
  });
  const lift = (/** @type {PointerEvent} */ e) => { if (fingers.delete(e.pointerId) && moved < 6 && e.type === 'pointerup') onPick?.(find(e)); spread = 0; };
  on(canvas, 'pointerup', lift); on(canvas, 'pointercancel', lift);
  on(canvas, 'contextmenu', (/** @type {Event} */ e) => e.preventDefault());
  on(canvas, 'wheel', (/** @type {WheelEvent} */ e) => { e.preventDefault(); goal.zoom *= Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0012)); limit(); wake(); }, { passive: false });
  on(canvas, 'keydown', (/** @type {KeyboardEvent} */ e) => {
    /** @type {Record<string, () => void>} */
    const keys = { ArrowLeft() { goal.turn += 0.12; }, ArrowRight() { goal.turn -= 0.12; }, ArrowUp() { goal.rise += 0.09; }, ArrowDown() { goal.rise -= 0.09; }, '+'() { goal.zoom *= 1.2; }, '='() { goal.zoom *= 1.2; }, '-'() { goal.zoom /= 1.2; }, 0() { reset(); } };
    if (e.metaKey || e.ctrlKey || e.altKey || !keys[e.key]) return;
    e.preventDefault(); keys[e.key](); limit(); wake();
  });
  function reset() { Object.assign(goal, VIEW, { x: 0, z: 0 }); wake(); }

  // ---- people on the screen ----

  const p = new Vector3(), q = new Vector3();
  /** The person under the pointer: whoever's body line passes closest to it. */
  function find(/** @type {PointerEvent} */ e) {
    const box = canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    let best = null, least = Infinity;
    for (const [id, actor] of cast?.actors ?? []) {
      if (actor.solid < 0.5) continue;
      project(actor.head(p)); project(q.set(actor.x, actor.place === 'seat' ? 0.55 : 0.1, actor.z));
      const dy = q.y - p.y || 1, k = hold((y - p.y) / dy, 0, 1), away = Math.hypot(x - (p.x + (q.x - p.x) * k), y - (p.y + dy * k)), size = Math.max(13, Math.abs(dy) * 0.42);
      if (away < size && away < least) { least = away; best = id; }
    }
    return best;
  }
  /** @type {string|null} */
  let over = null;
  function hover(/** @type {PointerEvent} */ e) {
    const id = find(e);
    if (id !== over) { over = id; canvas.style.cursor = id ? 'pointer' : 'grab'; }
  }
  function project(/** @type {Vector3} */ v) { v.project(camera); v.x = (v.x + 1) / 2 * width; v.y = (1 - v.y) / 2 * height; return v; }

  /** Tags say more when there is room for it: on a wide page or close up. */
  function roomy() { tags.setRoomy(width / Math.sqrt(Math.max(4, cast?.actors.size ?? 0)) * Math.min(2.5, eye.zoom) > 330); }

  // ---- time ----

  let last = 0, owed = 0, running = 0, shade = 0, slow = 0, ratio = Math.min(2, devicePixelRatio);
  function step(/** @type {number} */ dt) {
    if (late && ![...(cast?.actors.keys() ?? [])].some(id => !state?.team.some(member => member.id === id))) setState(/** @type {OfficeState} */ (state));
    cast?.update(dt);
    for (const key of /** @type {(keyof typeof eye)[]} */ (['turn', 'rise', 'zoom', 'x', 'z'])) eye[key] += (goal[key] - eye[key]) * (calm ? 1 : Math.min(1, dt * 9));
    aim(eye, distance);
    // a seated team barely changes its shadows, so they are drawn a few times a second
    shade += dt; minute += dt;
    if (cast?.moving || shade > 0.2) { renderer.shadowMap.needsUpdate = true; shade = 0; }
    if (minute > 20) { minute = 0; room?.setClock(new Date()); }
    room?.setPad(light);
  }
  function draw(pace = 0.16) {
    renderer.render(scene, camera);
    roomy();
    tags.follow([...(cast?.actors ?? [])].map(([id, actor]) => { project(actor.head(p)); return { id, x: p.x, y: p.y, visible: actor.solid > 0.6 && p.z < 1 && p.x > 0 && p.x < width && p.y > 0 && p.y < height + 40 }; }), pace);
  }
  function tick(/** @type {number} */ now) {
    running = requestAnimationFrame(tick);
    const dt = Math.min(0.25, (now - last) / 1000); last = now; owed += dt;
    if (owed < FRAME * 0.9) return;
    const before = performance.now();
    step(Math.min(0.1, owed)); owed = 0; draw();
    // a slow machine gets fewer pixels rather than fewer movements
    slow = slow * 0.95 + (performance.now() - before + Math.max(0, dt * 1000 - 40)) * 0.05;
    if (slow > 30 && ratio > 1) { ratio = Math.max(1, ratio - 0.25); slow = 10; resize(); }
    // nothing moves by itself while everybody is calm
    if (calm) sleep();
  }
  const wake = () => { if (!running && !still && !document.hidden) { last = performance.now(); running = requestAnimationFrame(tick); } };
  const sleep = () => { cancelAnimationFrame(running); running = 0; };
  on(document, 'visibilitychange', () => (document.hidden ? sleep() : wake()));

  function resize() {
    width = Math.max(1, container.clientWidth); height = Math.max(1, container.clientHeight);
    renderer.setPixelRatio(ratio); renderer.setSize(width, height); frameRoom();
    if (cast) { aim(eye, distance); renderer.shadowMap.needsUpdate = true; draw(1); }
  }
  const watcher = new ResizeObserver(resize); watcher.observe(container);
  const seen = new IntersectionObserver(entries => (entries[entries.length - 1].isIntersecting ? wake() : sleep())); seen.observe(container);
  resize();

  return {
    canvas, renderer, setState, reset, resize,
    get cast() { return cast; }, get room() { return room; }, get plan() { return plan; }, view: goal,
    toss(/** @type {string} */ from, /** @type {string} */ to) { cast?.toss(from, to); },
    /** @param {'day'|'night'} next */
    setTime(next) { time = next; room?.setTime(next); wake(); },
    /** @param {boolean} next */
    setCalm(next) { if (next !== calm) { calm = next; cast?.setCalm(next); if (late && state) setState(state); wake(); } },
    say: tags.say, pick: tags.pick,
    /** @param {number} factor */
    zoom(factor) { goal.zoom *= factor; limit(); wake(); },
    /** Looks closely at one person. @param {string} id */
    focus(id) { const actor = cast?.actors.get(id); if (actor) { goal.x = actor.x; goal.z = actor.z; goal.zoom = 2.5; limit(); wake(); } },
    /** Runs the office by hand, for pictures and tests. @param {number} seconds @param {number} [pace] how fast name tags make room for each other */
    advance(seconds, pace = 1) { for (let t = 0; t < seconds - 1e-6; t += FRAME) step(FRAME); Object.assign(eye, goal); aim(eye, distance); renderer.shadowMap.needsUpdate = true; draw(pace); },
    dispose() { sleep(); listeners.abort(); watcher.disconnect(); seen.disconnect(); tags.dispose(); cast?.dispose(); room?.dispose(); for (const geometry of held.values()) geometry.dispose(); propMaterial.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); },
  };
}

/** @param {string} name */
export function initials(name) {
  const words = name.trim().split(/\s+/);
  return ([...(words[0] ?? '')][0] ?? '').toUpperCase() + (words.length > 1 ? ([...words[words.length - 1]][0] ?? '').toUpperCase() : '');
}
