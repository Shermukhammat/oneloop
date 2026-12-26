// @ts-check

/**
 * The people on their stage: gives everybody a desk in their team's room, shares
 * the places for free time, lets teams visit and meet each other, and turns
 * changes on the task boards into walks to the wall. A wall shows a move at the
 * moment the card is pinned, and after half a minute in any case.
 */

import { Group, Mesh, MeshBasicMaterial, SphereGeometry, Vector3 } from './three.js';
import { around, createActor } from './actor.js';
import { createCircle, createTable, talkIn } from './breaks.js';
import { boardSpot } from './layout.js';
import { createPaths } from './paths.js';

/**
 * @typedef {'planning'|'in_progress'|'in_review'|'done'} Status
 * @typedef {{id:string,name:string,team:string,lead:boolean,seat:number,color:string,look:import('./people.js').Look,doing:import('./actor.js').Doing}} Member `seat` 0 is the desk of a team's lead
 * @typedef {{id:string,team:string,title:string,status:Status,agent:string|null,by:string|null}} WallTask
 * @typedef {{x:number,z:number,turn:number,walking:boolean,height:number}} Guest the person who walks through the office themselves
 * @typedef {{plan:import('./layout.js').Plan,paths:ReturnType<typeof createPaths>,claim:(kind:keyof import('./layout.js').Breaks) => any,takePad:(actor:any) => boolean,leavePad:(actor:any) => void,glow:(light:number) => void,
 *   clearance:(actor:any) => number,meets:(actor:any) => number|null,taken:(actor:any, spot:{x:number,z:number}) => boolean,standing:(actor:any) => {x:number,z:number}[],circle:ReturnType<typeof createCircle>,table:ReturnType<typeof createTable>,readonly eager:boolean,readonly room:any,readonly calm:boolean}} Stage
 */

export const STATUSES = Object.freeze(/** @type {Status[]} */ (['planning', 'in_progress', 'in_review', 'done']));
const AT_TABLE = Object.freeze({ alone: 'seated', speak: 'discuss', hear: 'seated' }), ON_FEET = Object.freeze({ alone: 'stand', speak: 'talk', hear: 'listen' });

/**
 * @param {{plan:import('./layout.js').Plan,teams:string[],room:any,people:import('./glb.js').Model,propGeometry:(name:string, color:string) => any,propMaterial:any,
 *   drawBoard:(team:number, tasks:WallTask[]) => void,onGlow:(light:number) => void,calm:boolean,eager?:boolean}} options
 *   `teams` are the ids in the order of the plan's rooms, `calm` keeps everybody seated and still, `eager` shortens the time at an idle desk
 */
export function createCast({ plan, teams, room, people, propGeometry, propMaterial, drawBoard, onGlow, calm, eager = false }) {
  const group = new Group();
  /** @type {Map<string, import('./actor.js').Actor & {member:Member}>} */
  const actors = new Map();
  let dice = 4711;
  const roll = () => { dice = (dice * 16807) % 2147483647; return dice / 2147483647; };
  /** @type {any} */
  let onPad = null;
  /** @type {Guest | null} */
  let guest = null;
  /** Seconds since the office opened. */
  let clock = 0;
  const spots = Object.entries(plan.breaks).flatMap(([kind, list]) => list.map((/** @type {any} */ spot) => ({ spot, kind, taken: false })));
  const ball = new Mesh(new SphereGeometry(0.030, 12, 8), new MeshBasicMaterial({ color: '#fffbea' }));
  group.add(ball);
  const seatOf = (/** @type {Member} */ member) => { const place = plan.teams[teams.indexOf(member.team)]; return place && member.seat < place.count ? place.first + member.seat : -1; };

  /** Everybody on their feet within `reach` metres of a person: how far away, how much ahead of them and how much the same way they go, both from -1 to 1. @param {any} actor @param {number} reach */
  const beside = (actor, reach) => {
    const x = Math.sin(actor.turn), z = Math.cos(actor.turn), found = [];
    for (const other of guest ? [...actors.values(), guest] : actors.values()) {
      if (other === actor || ('place' in other && other.place !== 'floor')) continue;
      const dx = other.x - actor.x, dz = other.z - actor.z, away = Math.hypot(dx, dz);
      if (away < reach) found.push({ other: /** @type {any} */ (other), away, ahead: (dx * x + dz * z) / (away || 1), along: Math.sin(other.turn) * x + Math.cos(other.turn) * z });
    }
    return found;
  };

  /** @type {Stage} */
  const stage = {
    plan, paths: createPaths(plan), circle: createCircle(roll), table: createTable(plan, ball, roll),
    get room() { return room; }, get calm() { return calm; }, get eager() { return eager; },
    claim(kind) {
      const free = spots.filter(item => item.kind === kind && !item.taken), own = free[Math.floor(roll() * free.length)];
      if (!own) return null;
      own.taken = true;
      return { ...own.spot, free() { own.taken = false; } };
    },
    takePad(actor) { if (onPad && onPad !== actor) return false; onPad = actor; return true; },
    leavePad(actor) { if (onPad === actor) onPad = null; },
    glow: onGlow,
    /** Everybody else who stands somewhere for a while. */
    standing(actor) { return [...[...actors.values()].filter(other => other !== actor && other.place === 'floor' && !other.walking), ...(guest && !guest.walking ? [guest] : [])]; },
    /** Room ahead of a walking person. Of two who cross, the one later in the list lets the other pass; whoever walks behind somebody stays behind. */
    clearance(actor) {
      let gap = Infinity;
      for (const { other, away, ahead, along } of beside(actor, 1.3)) {
        if (ahead < 0.5) continue;
        const yields = other.walking && (other.index ?? -1) < actor.index;
        if (yields) gap = Math.min(gap, away); else if (!other.walking || along > 0.5) gap = Math.min(gap, Math.max(0.62, away));
      }
      return gap;
    },
    /** How far to the right of a person the closest one passes who comes the other way, or null. */
    meets(actor) {
      const [one] = beside(actor, 2.6).filter(({ other, away, ahead, along }) => other.walking && along < -0.2 && ahead > (away < 0.8 ? -0.2 : 0.7)).sort((a, b) => a.away - b.away);
      return one ? (one.other.z - actor.z) * Math.sin(actor.turn) - (one.other.x - actor.x) * Math.cos(actor.turn) : null;
    },
    /** Somebody stands where this person wants to stand. */
    taken(actor, spot) { return stage.standing(actor).some(other => Math.hypot(other.x - spot.x, other.z - spot.z) < 0.42); },
  };

  // ---- the walls ----

  /** @type {Map<string, WallTask>} */
  const shown = new Map();
  /** @type {WallTask[]} */
  let wanted = [];
  /** Cards on their way to a wall. @type {Map<string, {tasks:Map<string, WallTask>,until:number,pin:() => void}>} */
  const trips = new Map();
  /** What every wall shows now, to draw only the ones that changed. @type {string[]} */
  const drawn = [];
  const draw = () => {
    const order = new Map(wanted.map((task, i) => [task.id, i])), all = [...shown.values()].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    teams.forEach((team, i) => {
      const own = all.filter(task => task.team === team), key = JSON.stringify(own.map(task => [task.id, task.title, task.status, task.agent]));
      if (key !== drawn[i]) { drawn[i] = key; drawBoard(i, own); }
    });
  };

  /** @param {WallTask[]} tasks @param {boolean} [now] shows everything at once */
  function setBoard(tasks, now = false) {
    wanted = tasks;
    const ids = new Set(tasks.map(task => task.id));
    for (const id of shown.keys()) if (!ids.has(id)) shown.delete(id);
    for (const task of tasks) {
      const before = shown.get(task.id);
      if (before?.status === task.status || (!before && now)) { shown.set(task.id, task); continue; }
      const actor = now || calm ? undefined : actors.get(task.by ?? ''), wall = teams.indexOf(task.team);
      // starting a task needs no walk: whoever takes it is already on the way to work
      if (!actor || !actor.here || wall < 0 || task.status === 'in_progress') { shown.set(task.id, task); continue; }
      const key = `${actor.member.id}/${task.team}/${task.status}`, trip = trips.get(key);
      for (const other of trips.values()) other.tasks.delete(task.id);
      if (trip) { trip.tasks.set(task.id, task); continue; }
      if (actor.jobs.length > 1) { shown.set(task.id, task); continue; }
      const next = {
        tasks: new Map([[task.id, task]]), until: clock + 30,
        pin() {
          if (trips.get(key) !== next) return;
          trips.delete(key);
          for (const [id, moved] of next.tasks) if (wanted.some(item => item.id === id)) shown.set(id, moved);
          draw();
        },
      };
      trips.set(key, next);
      const carry = actor.carry(boardSpot(plan, wall, STATUSES.indexOf(task.status), STATUSES.length), next.pin, task.status === 'in_review' || task.status === 'done');
      actor.give(function* () { if (trips.get(key) === next) yield* carry(); });
    }
    draw();
  }

  // ---- the people ----

  const remove = (/** @type {string} */ id) => { const actor = actors.get(id); if (actor) { group.remove(actor.group); actor.dispose(); actors.delete(id); } };
  const outfit = (/** @type {Member} */ member) => JSON.stringify([member.team, member.seat, member.color, member.look]);

  /**
   * New people come in through the pad, those who are gone walk back to it, and
   * a change of clothes or desk shows at once.
   * @param {Member[]} members @param {boolean} [now] everybody is at their desk already
   */
  function setTeam(members, now = false) {
    const stay = new Set(members.map(member => member.id));
    for (const [id, actor] of actors) if (!stay.has(id)) { if (calm) remove(id); else actor.setHere(false); }
    for (const member of members) {
      const index = seatOf(member);
      if (index < 0) continue;
      let actor = actors.get(member.id);
      const changed = actor !== undefined && outfit(actor.member) !== outfit(member);
      if (changed) { remove(member.id); actor = undefined; }
      if (!actor) {
        actor = Object.assign(createActor({ people, propGeometry: name => propGeometry(name, member.color), propMaterial, look: member.look, seat: plan.seats[index], index, cast: stage, seed: index + 3 }), { member });
        actors.set(member.id, actor); group.add(actor.group);
        actor.doing = member.doing;
        if (now || calm || changed) actor.settle();
      }
      actor.member = member; actor.setHere(true); actor.setDoing(member.doing);
    }
  }

  /** The same people in a building that was made again. */
  function setRoom(/** @type {any} */ next) {
    room = next; drawn.length = 0; draw();
    for (const actor of actors.values()) if (actor.on && actor.on.chair >= 0) room.turnChair(actor.on.chair, actor.turn);
  }

  /** @param {boolean} next */
  function setCalm(next) {
    if (next === calm) return;
    calm = next;
    if (!calm) return;
    for (const [id, actor] of actors) if (actor.here) actor.settle(); else remove(id);
    for (const card of flying) { group.remove(card.mesh); card.mesh.geometry.dispose(); }
    flying.length = 0; trips.clear(); circles.clear(); onPad = null; onGlow(0); for (const spot of spots) spot.taken = false;
    stage.table.clear(); stage.circle.clear();
    setBoard(wanted, true);
  }

  // ---- talking to each other ----

  /** Conversations that somebody started, besides the one at the high table. @type {Set<ReturnType<typeof createCircle>>} */
  const circles = new Set();
  const able = (/** @type {string} */ id) => { const actor = actors.get(id); return actor && actor.here && actor.place !== 'away' && !calm ? actor : null; };

  /** Stays at the desk, turns to a visitor and talks, or only listens without a `circle`, until `over`. @param {import('./actor.js').Actor} actor @param {{x:number,z:number}} visitor @param {ReturnType<typeof createCircle> | null} circle @param {() => boolean} over */
  const receive = (actor, visitor, circle, over) => function* () {
    yield* actor.toDesk(true);
    const { seat } = actor, far = around(Math.atan2(visitor.x - actor.x, visitor.z - actor.z) - seat.rest.turn), to = seat.rest.turn + (Math.abs(far) > 0.7 ? far * 0.82 : 0);
    const swing = function* (/** @type {number} */ from, /** @type {number} */ end) { if (from !== end) yield* actor.over(0.6, k => { actor.turn = from + (end - from) * k * k * (3 - 2 * k); room.turnChair(seat.chair, actor.turn); }); };
    actor.fade('seated', 0.3); yield* swing(seat.rest.turn, to);
    if (circle) yield* talkIn(circle, actor, 60, AT_TABLE, over); else for (let t = 0; t < 60 && !over(); t += actor.dt) yield;
    actor.fade('seated', 0.3); yield* swing(to, seat.rest.turn);
  };

  /** When two people last talked. @type {Map<string, number>} */
  const talks = new Map();

  /**
   * Somebody walks to another person's desk and they talk for a while. When the talk goes on within a few minutes,
   * the two sit down in the meeting room.
   * @param {string} from @param {string} to @param {{seconds?:number,onStart?:() => void}} [options] `onStart` runs when both are there
   */
  function visit(from, to, { seconds = 7, onStart } = {}) {
    const a = able(from), b = able(to);
    if (!a || !b || a === b || a.jobs.length || b.jobs.length) return false;
    const pair = [from, to].sort().join(), last = talks.get(pair);
    talks.set(pair, clock);
    if (last !== undefined && clock - last < 180 && meet([from, to], { seconds: seconds * 2, onStart })) return true;
    a.give(function* () {
      const circle = createCircle(roll);
      let over = false;
      yield* a.walkTo(b.seat.visit);
      b.give(receive(b, a, circle, () => over)); circles.add(circle);
      a.gaze = b;
      for (let t = 0; t < 9 && circle.size === 0; t += a.dt) yield;
      onStart?.();
      yield* talkIn(circle, a, seconds, ON_FEET, () => false);
      over = true; circles.delete(circle); a.fade('stand', 0.3);
    });
    return true;
  }

  /**
   * People sit down together in the meeting room. It begins when the last one sits; the others don't wait for ever.
   * @param {string[]} ids @param {{seconds?:number,onStart?:() => void}} [options]
   */
  function meet(ids, { seconds = 14, onStart } = {}) {
    const all = [...new Set(ids)].map(able).filter(actor => actor !== null && !actor.jobs.length);
    if (all.length < 2 || spots.filter(item => item.kind === 'meeting' && !item.taken).length < all.length) return false;
    const circle = createCircle(roll);
    let ends = 0, begun = false;
    for (const actor of all) {
      actor?.give(function* () {
        const chair = stage.claim('meeting');
        if (!chair) return;
        actor.claims.add(chair);
        yield* actor.sitDown(chair);
        circles.add(circle); ends ||= clock + 40;
        yield* talkIn(circle, actor, Infinity, AT_TABLE, () => {
          if (!begun && circle.size === all.length) { begun = true; ends = clock + seconds; onStart?.(); }
          return clock > ends;
        });
        if (!circle.size) circles.delete(circle);
      });
    }
    return true;
  }

  /** Somebody turns to the guest and listens until they walk on. Those at work only look up. @param {string} id */
  function attend(id) {
    const actor = able(id), who = guest;
    if (!actor || !who || actor.jobs.length || (actor.place !== 'floor' && actor.doing !== 'idle')) return;
    const gone = () => guest !== who || Math.hypot(who.x - actor.x, who.z - actor.z) > 2.6;
    if (actor.place === 'seat') actor.give(receive(actor, who, null, gone));
    else if (actor.place === 'floor' && !actor.playing) {
      actor.give(function* () {
        actor.fade('stand', 0.25); yield* actor.turnTo(Math.atan2(who.x - actor.x, who.z - actor.z), 5);
        actor.fade('wave', 0.25); yield* actor.wait(1.5); actor.fade('listen', 0.35);
        for (let t = 0; t < 40 && !gone(); t += actor.dt) yield;
        actor.fade('stand', 0.3);
      });
    }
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
    clock += dt;
    for (const trip of trips.values()) if (clock > trip.until) trip.pin();
    stage.circle.update(dt); stage.table.update(dt); for (const circle of circles) circle.update(dt);
    const arcade = plan.breaks.arcade.map(() => false);
    let tv = false;
    for (const [id, actor] of actors) {
      if (guest && Math.hypot(guest.x - actor.x, guest.z - actor.z) < 3 && (!actor.gaze || actor.gaze === guest)) actor.gaze = guest; else if (actor.gaze === guest) actor.gaze = null;
      actor.update(dt);
      if (actor.playing === 'tv') tv = true; else if (actor.playing) arcade[Number(actor.playing.slice(6))] = true;
      if (!actor.here && actor.place === 'away') remove(id);
    }
    if (!calm) room.play(dt, arcade, tv);
    for (let i = flying.length - 1; i >= 0; i--) {
      const card = flying[i], far = card.from.distanceTo(card.to), k = Math.min(1, (card.age += dt) / (0.55 + far * 0.10)), e = k * k * (3 - 2 * k);
      card.mesh.position.lerpVectors(card.from, card.to, e); card.mesh.position.y += Math.sin(Math.PI * k) * (0.35 + far * 0.13);
      card.mesh.rotation.set(-0.5 + k * Math.PI * 2, e * 1.2, 0); card.mesh.scale.setScalar(k < 0.12 ? k / 0.12 : k > 0.86 ? (1 - k) / 0.14 : 1);
      if (k >= 1) { group.remove(card.mesh); card.mesh.geometry.dispose(); flying.splice(i, 1); }
    }
  }

  return {
    group, actors, stage, setTeam, setBoard, setRoom, setCalm, toss, visit, meet, attend, update,
    /** Somebody from outside walks through the office, or nobody. @param {Guest | null} next */
    setGuest(next) { if (guest && !next) for (const actor of actors.values()) if (actor.gaze === guest) actor.gaze = null; guest = next; },
    /** Everybody on their feet, for the doors. */
    feet() { return [...[...actors.values()].filter(actor => actor.place === 'floor'), ...(guest ? [guest] : [])]; },
    /** Whether somebody is on their feet, so shadows have to move. */
    get moving() { return guest !== null || flying.length > 0 || [...actors.values()].some(actor => actor.place !== 'seat'); },
    dispose() { for (const actor of actors.values()) actor.dispose(); for (const card of flying) card.mesh.geometry.dispose(); ball.geometry.dispose(); /** @type {any} */ (ball.material).dispose(); },
  };
}
