// @ts-check

/**
 * The team on its stage: gives everybody a seat, shares the sofa, the coffee
 * corner and the pad, and turns changes on the task board into walks to the wall.
 * The wall shows a move at the moment the card is pinned, never later than the
 * walk takes.
 */

import { Group, Mesh, Vector3 } from '../../../vendor/three/three.module.js';
import { createActor } from './actor.js';
import { boardSpot } from './layout.js';
import { createPaths } from './paths.js';

/**
 * @typedef {'planning'|'in_progress'|'in_review'|'done'} Status
 * @typedef {{id:string,name:string,lead:boolean,seat:number,color:string,look:import('./people.js').Look,doing:import('./actor.js').Doing}} Member
 * @typedef {{id:string,title:string,status:Status,agent:string|null,by:string|null}} WallTask
 * @typedef {{plan:import('./layout.js').Plan,paths:ReturnType<typeof createPaths>,claim:(kind:'coffee'|'lounge') => any,takePad:(actor:any) => boolean,leavePad:(actor:any) => void,glow:(light:number) => void,clearance:(actor:any) => number,standing:(actor:any) => {x:number,z:number}[],readonly room:any,readonly calm:boolean}} Stage
 */

export const STATUSES = Object.freeze(/** @type {Status[]} */ (['planning', 'in_progress', 'in_review', 'done']));

/**
 * @param {{plan:import('./layout.js').Plan,room:any,people:import('./glb.js').Model,propGeometry:(name:string, color:string) => any,propMaterial:any,drawBoard:(tasks:WallTask[]) => void,onGlow:(light:number) => void,calm:boolean}} options `calm` keeps everybody seated and still
 */
export function createCast({ plan, room, people, propGeometry, propMaterial, drawBoard, onGlow, calm }) {
  const group = new Group();
  /** @type {Map<string, ReturnType<typeof createActor> & {member:Member}>} */
  const actors = new Map();
  /** @type {any} */
  let onPad = null;
  const spots = [...plan.coffee.map(spot => ({ ...spot, kind: 'coffee', taken: false })), ...plan.lounge.map(spot => ({ ...spot, kind: 'lounge', taken: false }))];

  /** @type {Stage} */
  const stage = {
    plan, paths: createPaths(plan),
    get room() { return room; }, get calm() { return calm; },
    claim(kind) {
      const spot = spots.find(item => item.kind === kind && !item.taken);
      if (!spot) return null;
      spot.taken = true;
      return { ...spot, free() { spot.taken = false; } };
    },
    takePad(actor) { if (onPad && onPad !== actor) return false; onPad = actor; return true; },
    leavePad(actor) { if (onPad === actor) onPad = null; },
    glow: onGlow,
    /** Everybody else who stands somewhere for a while. */
    standing(actor) { return [...actors.values()].filter(other => other !== actor && other.place === 'floor' && !other.walking); },
    /** Room ahead of a walking person; the one who came later in the list gives way. */
    clearance(actor) {
      let gap = Infinity;
      for (const other of actors.values()) {
        if (other === actor || other.place !== 'floor' || (other.walking && other.index > actor.index)) continue;
        const dx = other.x - actor.x, dz = other.z - actor.z, away = Math.hypot(dx, dz);
        if (away < 1.3 && (dx * Math.sin(actor.turn) + dz * Math.cos(actor.turn)) / away > 0.5) gap = Math.min(gap, away);
      }
      return Math.max(0.62, gap);
    },
  };

  // ---- the wall ----

  /** @type {Map<string, WallTask>} */
  const shown = new Map();
  /** @type {WallTask[]} */
  let wanted = [];
  /** @type {Map<string, {tasks:Map<string, WallTask>}>} */
  const trips = new Map();
  const draw = () => {
    const order = new Map(wanted.map((task, i) => [task.id, i]));
    drawBoard([...shown.values()].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)));
  };

  /** @param {WallTask[]} tasks @param {boolean} [now] shows everything at once */
  function setBoard(tasks, now = false) {
    wanted = tasks;
    const ids = new Set(tasks.map(task => task.id));
    for (const id of shown.keys()) if (!ids.has(id)) shown.delete(id);
    for (const task of tasks) {
      const before = shown.get(task.id);
      if (before?.status === task.status || (!before && now)) { shown.set(task.id, task); continue; }
      const actor = now || calm ? undefined : actors.get(task.by ?? '');
      // starting a task needs no walk: whoever takes it is already on the way to work
      if (!actor || !actor.here || task.status === 'in_progress') { shown.set(task.id, task); continue; }
      const key = `${actor.member.id}/${task.status}`, trip = trips.get(key);
      for (const other of trips.values()) other.tasks.delete(task.id);
      if (trip) { trip.tasks.set(task.id, task); continue; }
      if (actor.jobs.length > 1) { shown.set(task.id, task); continue; }
      const next = { tasks: new Map([[task.id, task]]) };
      trips.set(key, next);
      const spot = boardSpot(plan, STATUSES.indexOf(task.status), STATUSES.length);
      actor.give(actor.carry(spot, () => {
        trips.delete(key);
        for (const [id, moved] of next.tasks) if (wanted.some(item => item.id === id)) shown.set(id, moved);
        draw();
      }, task.status === 'in_review' || task.status === 'done'));
    }
    draw();
  }

  // ---- the team ----

  const remove = (/** @type {string} */ id) => { const actor = actors.get(id); if (actor) { group.remove(actor.group); actor.dispose(); actors.delete(id); } };
  const outfit = (/** @type {Member} */ member) => JSON.stringify([member.seat, member.color, member.look]);

  /**
   * New people come in through the pad, those who are gone walk back to it, and
   * a change of clothes or desk shows at once.
   * @param {Member[]} members @param {boolean} [now] everybody is at their desk already
   */
  function setTeam(members, now = false) {
    const stay = new Set(members.map(member => member.id));
    for (const [id, actor] of actors) if (!stay.has(id)) { if (calm) remove(id); else actor.setHere(false); }
    for (const member of members) {
      if (!plan.seats[member.seat]) continue;
      let actor = actors.get(member.id);
      const changed = actor !== undefined && outfit(actor.member) !== outfit(member);
      if (changed) { remove(member.id); actor = undefined; }
      if (!actor) {
        actor = Object.assign(createActor({ people, propGeometry: name => propGeometry(name, member.color), propMaterial, look: member.look, seat: plan.seats[member.seat], index: member.seat, cast: stage, seed: member.seat + 3 }), { member });
        actors.set(member.id, actor); group.add(actor.group);
        actor.doing = member.doing;
        if (now || calm || changed) actor.settle();
      }
      actor.member = member; actor.setHere(true); actor.setDoing(member.doing);
    }
  }

  /** The same people in a room that was built again. */
  function setRoom(/** @type {any} */ next) {
    room = next; draw();
    for (const actor of actors.values()) if (actor.place === 'seat') room.turnChair(actor.index, actor.turn);
  }

  /** @param {boolean} next */
  function setCalm(next) {
    if (next === calm) return;
    calm = next;
    if (!calm) return;
    for (const [id, actor] of actors) if (actor.here) actor.settle(); else remove(id);
    for (const card of flying) { group.remove(card.mesh); card.mesh.geometry.dispose(); }
    flying.length = 0; trips.clear(); onPad = null; onGlow(0); for (const spot of spots) spot.taken = false;
    setBoard(wanted, true);
  }

  // ---- cards that fly from desk to desk ----

  /** @type {{mesh:Mesh,from:Vector3,to:Vector3,age:number}[]} */
  const flying = [];
  function toss(/** @type {string} */ from, /** @type {string} */ to) {
    const a = actors.get(from), b = actors.get(to);
    if (!a || !b || a === b || calm) return;
    const mesh = new Mesh(propGeometry('hand_card', b.member.color), propMaterial);
    mesh.geometry = mesh.geometry.clone().center(); mesh.castShadow = true; group.add(mesh);
    const over = (/** @type {typeof a} */ actor) => new Vector3(actor.x + Math.sin(actor.turn) * 0.42, actor.place === 'seat' ? 0.95 : 1.15, actor.z + Math.cos(actor.turn) * 0.42);
    flying.push({ mesh, from: over(a), to: over(b), age: 0 });
  }

  function update(/** @type {number} */ dt) {
    for (const [id, actor] of actors) {
      actor.update(dt);
      if (!actor.here && actor.place === 'away') remove(id);
    }
    for (let i = flying.length - 1; i >= 0; i--) {
      const card = flying[i], far = card.from.distanceTo(card.to), k = Math.min(1, (card.age += dt) / (0.55 + far * 0.10)), e = k * k * (3 - 2 * k);
      card.mesh.position.lerpVectors(card.from, card.to, e); card.mesh.position.y += Math.sin(Math.PI * k) * (0.35 + far * 0.13);
      card.mesh.rotation.set(-0.5 + k * Math.PI * 2, e * 1.2, 0); card.mesh.scale.setScalar(k < 0.12 ? k / 0.12 : k > 0.86 ? (1 - k) / 0.14 : 1);
      if (k >= 1) { group.remove(card.mesh); card.mesh.geometry.dispose(); flying.splice(i, 1); }
    }
  }

  return {
    group, actors, setTeam, setBoard, setRoom, setCalm, toss, update,
    /** Whether somebody is on their feet, so shadows have to move. */
    get moving() { return flying.length > 0 || [...actors.values()].some(actor => actor.place !== 'seat'); },
    dispose() { for (const actor of actors.values()) actor.dispose(); for (const card of flying) card.mesh.geometry.dispose(); },
  };
}
