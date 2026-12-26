// @ts-check

/**
 * One person in the office. `live()` is the whole day of a person as a generator
 * that runs a little every frame: jobs first, then the work the agent is really
 * doing, then breaks. What an agent does comes from outside and may change at any
 * moment; the body follows as soon as its current movement ends.
 */

import { LoopOnce, LoopRepeat, Mesh, Vector3 } from '../../../vendor/three/three.module.js';
import { smoothWay } from './paths.js';
import { createPerson } from './people.js';

/** Metres a second at the walk clip's own pace; tools/office3d/motion.py prints it. */
const PACE = 0.946;
const TAU = Math.PI * 2;
const ease = (/** @type {number} */ k) => k * k * (3 - 2 * k);
const around = (/** @type {number} */ a) => ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;

/**
 * @typedef {'idle'|'write'|'run'|'test'|'read'|'search'|'browse'|'think'|'plan'|'design'|'talk'|'wait'|'ask'|'fail'} Doing
 * @typedef {{clip:string,screen:string|null,scroll:number}} Manner
 * @typedef {() => Generator<void, void, void>} Job
 * @typedef {import('./layout.js').Spot} Spot
 */

/** How each kind of work looks: the movement, the screen and how fast the screen runs. */
export const MANNERS = Object.freeze(/** @type {Record<Doing, Manner>} */ ({
  idle: { clip: 'seated', screen: 'idle', scroll: 0 },
  write: { clip: 'type', screen: 'code', scroll: 0.030 },
  run: { clip: 'watch', screen: 'terminal', scroll: 0.16 },
  test: { clip: 'watch', screen: 'checks', scroll: 0.07 },
  read: { clip: 'think', screen: 'reading', scroll: 0.035 },
  search: { clip: 'think', screen: 'code', scroll: 0.12 },
  browse: { clip: 'think', screen: 'browser', scroll: 0.02 },
  think: { clip: 'think', screen: null, scroll: 0 },
  plan: { clip: 'type', screen: 'board', scroll: 0 },
  design: { clip: 'type', screen: 'design', scroll: 0 },
  talk: { clip: 'type', screen: 'chat', scroll: 0.03 },
  wait: { clip: 'seated', screen: 'board', scroll: 0 },
  ask: { clip: 'ask', screen: null, scroll: 0 },
  fail: { clip: 'fail', screen: null, scroll: 0 },
}));

const PROPS = Object.freeze({ mug: 'hand_mug', card: 'hand_card', cardUp: 'hand_card_up', marker: 'hand_marker', phone: 'hand_phone' });

/**
 * @param {{people:import('./glb.js').Model,propGeometry:(name:string) => import('../../../vendor/three/three.module.js').BufferGeometry,propMaterial:any,
 *   look:import('./people.js').Look,seat:import('./layout.js').Seat,index:number,cast:import('./cast.js').Stage,seed:number}} options
 */
export function createActor({ people, propGeometry, propMaterial, look, seat, index, cast, seed }) {
  const person = createPerson(people, look), { group, bones, mixer, actions } = person;
  let dice = seed * 7919 + 13;
  const roll = () => { dice = (dice * 16807) % 2147483647; return dice / 2147483647; };

  /** @type {Map<string, {weight:number,target:number,rate:number}>} */
  const blend = new Map();
  /** @type {Partial<Record<keyof typeof PROPS, Mesh>>} */
  const props = {};
  const hand = /** @type {import('../../../vendor/three/three.module.js').Bone} */ (bones.get('handR'));
  const toHand = /** @type {any} */ (people.nodes.get('handR')).matrixWorld.clone().invert();

  const me = {
    person, group, index, seat,
    /** @type {'away'|'floor'|'seat'|'sofa'} */ place: /** @type {any} */ ('away'),
    x: seat.x, z: seat.z, turn: seat.turn, dt: 0,
    /** @type {Doing} */ doing: /** @type {any} */ ('idle'),
    here: true,
    /** @type {Job[]} */ jobs: [],
    /** Goes up whenever something new should interrupt a break. */
    news: 0,
    /** 0 is invisible, 1 is all there. */
    solid: 0,
    height: 1.62, talking: 0, age: 0, walking: false,
    get resting() { return me.place !== 'seat' || me.doing === 'idle'; },
  };

  // ---- movements ----

  /** Crosses over to a clip. A held clip stands still until its time is set. */
  function fade(/** @type {string} */ name, seconds = 0.3, { held = false, pace = 1 } = {}) {
    const action = /** @type {import('../../../vendor/three/three.module.js').AnimationAction} */ (actions.get(name));
    let own = blend.get(name);
    if (!own || own.weight <= 0) {
      own = { weight: blend.size ? 0 : 1, target: 1, rate: 1 };
      blend.set(name, own);
      const loop = !held && !['pin', 'wave', 'cheer', 'stretch'].includes(name);
      action.reset().setLoop(loop ? LoopRepeat : LoopOnce, Infinity).play();
      action.clampWhenFinished = true;
      action.time = loop ? roll() * action.getClip().duration : 0;
    }
    action.paused = held; action.timeScale = pace;
    for (const [other, item] of blend) { item.target = other === name ? 1 : 0; item.rate = 1 / Math.max(0.001, seconds); }
    return action;
  }
  const weight = (/** @type {string} */ name) => blend.get(name)?.weight ?? 0;

  function mix() {
    let total = 0;
    for (const [name, item] of blend) {
      item.weight += Math.sign(item.target - item.weight) * Math.min(Math.abs(item.target - item.weight), item.rate * me.dt);
      if (item.weight <= 0 && item.target === 0) { actions.get(name)?.stop(); blend.delete(name); } else total += item.weight;
    }
    for (const [name, item] of blend) actions.get(name)?.setEffectiveWeight(item.weight / (total || 1));
  }

  function* wait(/** @type {number} */ seconds) { for (let t = 0; t < seconds; t += me.dt) yield; }
  /** Waits, but not past the next piece of news. */
  function* rest(/** @type {number} */ seconds) { const seen = me.news; for (let t = 0; t < seconds && me.news === seen; t += me.dt) yield; return me.news === seen; }

  function* turnTo(/** @type {number} */ turn, speed = 5.2) {
    for (;;) {
      const left = around(turn - me.turn), step = speed * me.dt;
      if (Math.abs(left) <= step) { me.turn = turn; return; }
      me.turn += Math.sign(left) * step * Math.min(1, 0.25 + Math.abs(left) * 1.4);
      yield;
    }
  }

  /** Walks somewhere and ends up facing the right way. */
  function* walkTo(/** @type {Spot} */ spot, clip = 'walk') {
    if (me.place === 'seat' || me.place === 'sofa') yield* getUp();
    const way = smoothWay(cast.paths.find(me, spot, cast.standing(me)));
    if (way.total > 0.12) {
      me.walking = true;
      const first = way.at(0.05).turn;
      if (Math.abs(around(first - me.turn)) > 1.0) yield* turnTo(first, 6.5);
      const action = fade(clip, 0.22);
      let far = 0, speed = 0;
      const top = Math.min(1.42, 0.95 + way.total * 0.10);
      while (far < way.total - 0.01) {
        const left = way.total - far, gap = cast.clearance(me);
        const wish = Math.min(top, Math.sqrt(2 * 1.7 * Math.max(0.004, left)), Math.max(0, (gap - 0.42) * 2.4));
        speed += Math.sign(wish - speed) * Math.min(Math.abs(wish - speed), 2.6 * me.dt);
        far = Math.min(way.total, far + Math.max(0.05 * me.dt, speed * me.dt));
        const at = way.at(far), ahead = way.at(far + 0.16);
        me.x = at.x; me.z = at.z;
        const facing = far + 0.16 < way.total ? Math.atan2(ahead.x - at.x, ahead.z - at.z) : at.turn;
        me.turn += around(facing - me.turn) * Math.min(1, 9 * me.dt);
        action.timeScale = Math.max(0.35, speed / PACE);
        yield;
      }
      me.walking = false;
    }
    if (clip === 'walk') fade('stand', 0.26); else /** @type {any} */ (actions.get(clip)).timeScale = 0;
    me.x = spot.x; me.z = spot.z;
    yield* turnTo(spot.turn);
  }

  /** The seat below a sitting person and the place in front of it to stand up on. */
  const bench = () => (me.place === 'sofa' && sofa ? { x: sofa.x, z: sofa.z, out: sofa.turn, reach: 0.52 } : { x: seat.x, z: seat.z, out: seat.stand.turn, reach: 0.30 });
  /** @type {(Spot & {free:() => void}) | null} */
  let sofa = null;

  function* sitOn(/** @type {{x:number,z:number,out:number,reach:number}} */ base) {
    const front = { x: base.x + Math.sin(base.out) * base.reach, z: base.z + Math.cos(base.out) * base.reach };
    const action = fade('sit', 0.16, { held: true }), length = action.getClip().duration;
    for (let t = 0; t < 1; ) {
      t = Math.min(1, t + me.dt / 0.95); action.time = t * length;
      const settle = weight('sit') * (0.30 / base.reach) + (1 - 0.30 / base.reach) * ease(t);
      me.x = front.x + (base.x - front.x) * settle; me.z = front.z + (base.z - front.z) * settle;
      yield;
    }
    me.x = base.x; me.z = base.z;
  }

  function* getUp() {
    const base = bench(), from = me.turn;
    if (me.place === 'seat') {
      fade('seated', 0.25);
      for (let t = 0; t < 1; ) { t = Math.min(1, t + me.dt / 0.42); me.turn = from + around(base.out - from) * ease(t); cast.room.turnChair(index, me.turn); yield; }
    }
    hold(null);
    const front = { x: base.x + Math.sin(base.out) * base.reach, z: base.z + Math.cos(base.out) * base.reach };
    const action = fade('sit', 0.22, { held: true }), length = action.getClip().duration;
    action.time = length;
    for (let t = 0; t < 1; ) {
      t = Math.min(1, t + me.dt / 0.80); action.time = (1 - t) * length;
      const slide = (1 - 0.30 / base.reach) * ease(t);
      me.x = base.x + (front.x - base.x) * slide; me.z = base.z + (front.z - base.z) * slide;
      yield;
    }
    fade('stand', 0.20);
    while (weight('stand') < 1) { const w = 1 - weight('sit') * 0.30 / base.reach; me.x = base.x + (front.x - base.x) * w; me.z = base.z + (front.z - base.z) * w; yield; }
    me.x = front.x; me.z = front.z; me.place = 'floor';
    if (sofa) { sofa.free(); sofa = null; }
  }

  function* toDesk() {
    if (me.place === 'seat') return;
    yield* walkTo(seat.stand);
    cast.room.turnChair(index, seat.stand.turn);
    yield* sitOn({ x: seat.x, z: seat.z, out: seat.stand.turn, reach: 0.30 });
    fade('seated', 0.30);
    for (let t = 0; t < 1; ) { t = Math.min(1, t + me.dt / 0.55); me.turn = seat.stand.turn + around(seat.turn - seat.stand.turn) * ease(t); cast.room.turnChair(index, me.turn); yield; }
    me.turn = seat.turn; me.place = 'seat';
  }

  /** Puts a thing in the right hand, or empties it. */
  function hold(/** @type {keyof typeof PROPS | null} */ what) {
    for (const prop of Object.values(props)) prop.visible = false;
    if (!what) return;
    let prop = props[what];
    if (!prop) {
      prop = new Mesh(propGeometry(PROPS[what]), propMaterial);
      prop.matrixAutoUpdate = false; prop.matrix.copy(toHand); prop.castShadow = true;
      hand.add(prop); props[what] = prop;
    }
    prop.visible = true;
  }

  // ---- a day ----

  /** Appears on the pad, or leaves from it. */
  function* appear(/** @type {number} */ from, /** @type {number} */ to) {
    for (let t = 0; t < 1; ) { t = Math.min(1, t + me.dt / 1.25); me.solid = from + (to - from) * t; cast.glow(1 - Math.abs(2 * t - 1) * 0.4); yield; }
    cast.glow(0);
  }

  function* arrive() {
    while (!cast.takePad(me)) yield;
    me.x = cast.plan.pad.x; me.z = cast.plan.pad.z; me.turn = 0.5; me.place = 'floor';
    fade('stand', 0.01);
    yield* appear(0, 1);
    fade('wave', 0.25); yield* wait(1.9); fade('stand', 0.25);
    cast.leavePad(me);
    yield* toDesk();
  }

  function* leave() {
    while (!cast.takePad(me)) yield* wait(0.3);
    yield* walkTo({ ...cast.plan.pad, turn: 0.5 });
    fade('wave', 0.25); yield* wait(1.7); fade('stand', 0.2);
    yield* appear(1, 0);
    me.place = 'away'; cast.leavePad(me);
  }

  function* work() {
    const seen = me.news, manner = MANNERS[me.doing];
    fade(manner.clip, 0.35);
    if (manner.screen) screen.kind = manner.screen;
    screen.speed = manner.scroll; screen.on = 1;
    while (me.news === seen) yield;
  }

  /** Free time: a while at the desk, then perhaps a coffee, the sofa or a stretch. */
  function* idle() {
    const seen = me.news;
    if (me.place === 'seat') {
      fade('seated', 0.5); screen.speed = 0;
      if (!(yield* rest(6 + roll() * 9))) return;
      screen.kind = 'idle';
      if (!(yield* rest(5 + roll() * 16))) return;
      if (roll() < 0.35) { fade('stretch', 0.35); yield* rest(3.0); fade('seated', 0.35); return; }
    }
    const spot = roll() < 0.55 ? cast.claim('coffee') : cast.claim('lounge');
    if (!spot) { yield* toDesk(); return; }
    if (spot.kind === 'coffee') {
      yield* walkTo(spot);
      if (me.news === seen) { yield* rest(1.6); hold('mug'); fade('coffee', 0.4); yield* turnTo(spot.turn + (roll() < 0.5 ? 2.3 : -2.3), 2.4); yield* rest(9 + roll() * 9); hold(null); fade('stand', 0.3); }
      spot.free();
    } else {
      yield* walkTo({ x: spot.x + Math.sin(spot.turn) * 0.52, z: spot.z + Math.cos(spot.turn) * 0.52, turn: spot.turn });
      sofa = spot; me.place = 'sofa';
      yield* sitOn({ x: spot.x, z: spot.z, out: spot.turn, reach: 0.52 });
      hold('phone'); fade('relax', 0.45);
      yield* rest(18 + roll() * 22);
    }
    yield* toDesk();
  }

  function* live() {
    for (;;) {
      const job = me.jobs.shift();
      if (job) yield* job();
      else if (!me.here) { if (me.place !== 'away') yield* leave(); yield; }
      else if (me.place === 'away') yield* arrive();
      else if (me.doing === 'idle') yield* idle();
      else { yield* toDesk(); if (!me.jobs.length) yield* work(); }
      yield;
    }
  }

  /** Takes a card to a column of the wall. `done` runs at the moment it is pinned. */
  const carry = (/** @type {Spot} */ spot, /** @type {() => void} */ done, happy = false, take = false) => function* () {
    if (me.place === 'seat') { yield* getUp(); }
    if (!take) hold('card');
    yield* walkTo(spot, take ? 'walk' : 'carry');
    if (!take) hold('cardUp');
    fade('pin', 0.22); yield* wait(0.92);
    hold(null); done();
    yield* wait(0.80);
    if (happy) { fade('cheer', 0.18); yield* turnTo(around(spot.turn + 2.5), 7); yield* wait(1.75); }
    fade('stand', 0.22); yield* wait(0.12);
  };

  // ---- every frame ----

  const screen = { kind: 'idle', at: roll(), speed: 0, on: 1 };
  let blink = 1 + roll() * 3, life = live();

  /** At the desk and at work at once: when the page opens on a running office, and always while everybody is calm. */
  function settle() {
    const manner = MANNERS[me.doing];
    me.place = 'seat'; me.solid = 1; me.x = seat.x; me.z = seat.z; me.turn = seat.turn; me.jobs.length = 0; me.walking = false; sofa = null;
    hold(null); cast.room.turnChair(index, seat.turn);
    me.dt = 1; fade(manner.clip, 0.01, { held: cast.calm }); mix();
    screen.kind = manner.screen ?? screen.kind; screen.speed = 0; life = live();
  }

  function update(/** @type {number} */ dt) {
    me.dt = dt; if (!cast.calm) life.next(); mix(); mixer.update(dt);
    group.visible = me.solid > 0.001; person.setSolid(me.solid);
    group.position.set(me.x, 0, me.z); group.rotation.y = me.turn;
    me.age += dt; if (!cast.calm) blink -= dt; if (blink < -0.13) blink = 1.6 + roll() * 4;
    person.setFace(blink < 0 ? 0 : 1, (weight('talk') + me.talking) * (0.5 + 0.5 * Math.sin(me.age * 14 + seed)), 0.010 * weight('ask') - 0.007 * weight('fail') - 0.003 * weight('think'));
    screen.at = (screen.at + screen.speed * dt) % 1;
    if (me.place !== 'away') cast.room.setScreen(index, screen.kind, screen.at, screen.on);
    me.height = (me.place === 'seat' ? 1.33 : me.place === 'sofa' ? 1.24 : 1.66 - 0.33 * weight('sit'));
  }

  return Object.assign(me, {
    update, settle, hold, fade, walkTo, toDesk, carry, wait, turnTo,
    /** @param {Doing} doing */
    setDoing(doing) { if (doing !== me.doing) { me.doing = doing; me.news++; if (cast.calm) settle(); } },
    /** @param {Job} job */
    give(job) { me.jobs.push(job); me.news++; },
    setHere(/** @type {boolean} */ here) { if (here !== me.here) { me.here = here; me.news++; } },
    head(/** @type {Vector3} */ out) { return out.set(me.x, me.height, me.z); },
    dispose() { person.dispose(); },
  });
}
