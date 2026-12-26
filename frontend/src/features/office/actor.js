// @ts-check

/**
 * One person in the office. `live()` is the whole day of a person as a generator
 * that runs a little every frame: jobs first, then the work the agent is really
 * doing, then free time. What an agent does comes from outside and may change at
 * any moment; the body follows as soon as its current movement ends.
 */

import { LoopOnce, LoopRepeat, Mesh } from './three.js';
import { freeTime } from './breaks.js';
import { smoothWay } from './paths.js';
import { createPerson } from './people.js';

/** Metres a second at the clips' own pace; tools/office3d/motion.py prints them. */
export const PACE = Object.freeze({ walk: 0.946, jog: 2.43 });
const TAU = Math.PI * 2;
export const ease = (/** @type {number} */ k) => k * k * (3 - 2 * k);
export const around = (/** @type {number} */ a) => ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;

/**
 * @typedef {'idle'|'write'|'run'|'test'|'read'|'search'|'browse'|'think'|'plan'|'design'|'talk'|'wait'|'ask'|'fail'} Doing
 * @typedef {{clip:string,screen:string|null,scroll:number}} Manner
 * @typedef {() => Generator<void, void, void>} Job
 * @typedef {import('./layout.js').Spot} Spot
 * @typedef {import('./layout.js').Place} Place
 * @typedef {ReturnType<typeof createActor>} Actor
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

const PROPS = Object.freeze({ mug: 'hand_mug', card: 'hand_card', cardUp: 'hand_card_up', phone: 'hand_phone', paddle: 'hand_paddle', gamepad: 'hand_gamepad' });
/** Clips that play once and then hold their last moment. */
const ONCE = new Set(['pin', 'wave', 'cheer', 'stretch']);
/** How far a head turns to look at somebody. */
const GLANCE = 1.05;
/** Metres to the right of the straight way, so that two who meet pass each other. */
const KEEP = 0.2;

/** The place in front of a seat where a person stands before sitting down. */
export const before = (/** @type {{x:number,z:number,out:number,reach:number}} */ place) => ({ x: place.x + Math.sin(place.out) * place.reach, z: place.z + Math.cos(place.out) * place.reach, turn: place.out });

/**
 * @param {{people:import('./glb.js').Model,propGeometry:(name:string) => import('./three.js').BufferGeometry,propMaterial:any,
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
  const hand = /** @type {import('./three.js').Bone} */ (bones.get('handR'));
  const toHand = /** @type {any} */ (people.nodes.get('handR')).matrixWorld.clone().invert();
  /** What this person claimed for a break. @type {Set<Spot & {free:() => void}>} */
  const claims = new Set();

  const me = {
    person, group, index, seat,
    /** `rest` is any seat or bed that is not their own desk. @type {'away'|'floor'|'seat'|'rest'} */ place: /** @type {any} */ ('away'),
    /** What the person sits or lies on. @type {Place | null} */ on: null,
    x: seat.x, z: seat.z, turn: seat.rest.turn, dt: 0,
    /** @type {Doing} */ doing: /** @type {any} */ ('idle'),
    here: true,
    /** @type {Job[]} */ jobs: [],
    /** Goes up whenever something new should interrupt a break. */
    news: 0,
    /** 0 is invisible, 1 is all there. */
    solid: 0,
    height: 1.62, talking: 0, age: 0, walking: false,
    /** Somebody or something this person looks at. @type {{x:number,z:number,height?:number}|null} */ gaze: null,
    glance: 0,
    /** Set by a break, for the games it runs. */ playing: '',
  };

  // ---- movements ----

  /** Crosses over to a clip. A held clip stands still until its time is set. */
  function fade(/** @type {string} */ name, seconds = 0.3, { held = false, pace = 1 } = {}) {
    const action = /** @type {import('./three.js').AnimationAction} */ (actions.get(name));
    let own = blend.get(name);
    if (!own || own.weight <= 0) {
      own = { weight: blend.size ? 0 : 1, target: 1, rate: 1 };
      blend.set(name, own);
      const loop = !held && !ONCE.has(name);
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
  /** Runs `run` with a number that goes from 0 to 1. */
  function* over(/** @type {number} */ seconds, /** @type {(k:number) => void} */ run) { for (let t = 0; t < 1; ) { t = Math.min(1, t + me.dt / seconds); run(t); yield; } }

  /** Gives back what was claimed, except the place the person is on the way to. */
  const release = (/** @type {any} */ keep = null) => { for (const spot of claims) if (spot !== keep) { spot.free(); claims.delete(spot); } };

  /**
   * How far to the right of the straight way a person walks: a little where there is room, so that two who meet
   * pass each other, and more, or to the left, for somebody who already comes the other way.
   * @param {ReturnType<typeof smoothWay>} way @param {number} far @param {number} now
   */
  function besideWay(way, far, now) {
    if (way.total - far < 0.7) return 0;
    const meets = cast.meets(me), wish = meets === null ? KEEP : Math.max(-0.45, Math.min(0.45, now + (meets > 0.12 ? -1 : 1) * Math.max(0, 0.6 - Math.abs(meets)) / 2));
    const fits = (/** @type {number} */ part) => [far, far + 0.35].every(place => { const { x, z, turn } = way.at(place); return cast.paths.open(x - Math.cos(turn) * wish * part, z + Math.sin(turn) * wish * part); });
    return wish * ([1, 0.5].find(fits) ?? 0);
  }

  /**
   * Walks somewhere and ends up facing the right way.
   * @param {Spot} spot
   * @param {{clip?:'walk'|'carry',keep?:any,seen?:number|null,hurry?:boolean}} [how] `keep` is the claimed place this leads to, `seen` stops at news
   *   that came after it, `hurry` runs when it is far
   */
  function* walkTo(spot, { clip = 'walk', keep = spot, seen = null, hurry = false } = {}) {
    if (me.place === 'seat' || me.place === 'rest') yield* getUp();
    release(keep); if (clip === 'walk') hold(null);
    let way = smoothWay(cast.paths.find(me, spot, cast.standing(me))), on = true;
    if (way.total > 0.12) {
      me.walking = true;
      const first = way.at(0.05).turn;
      if (Math.abs(around(first - me.turn)) > 1.0) yield* turnTo(first, 6.5);
      let run = hurry && way.total > 3.6, far = 0, speed = 0, stuck = 0, beside = 0, waited = 0, action = fade(run ? 'jog' : clip, 0.22);
      const top = run ? 2.5 : Math.min(1.42, 0.95 + way.total * 0.10);
      while (far < way.total - 0.01) {
        if (seen !== null && me.news !== seen) { on = false; break; }
        const left = way.total - far;
        // somebody stands there: wait behind them, but not for ever
        if (left < 0.9 && waited < 20 && cast.taken(me, spot)) {
          if (me.walking) { me.walking = run = false; speed = 0; fade('stand', 0.25); }
          waited += me.dt; yield; continue;
        }
        if (!me.walking || (run && left < 1.1)) { me.walking = true; run = false; action = fade(clip, 0.25); }
        // somebody stays in the way: look for another one
        const gap = cast.clearance(me);
        stuck = gap < 0.66 ? stuck + me.dt : 0;
        if (stuck > 0.8) { way = smoothWay(cast.paths.find(me, spot, cast.standing(me))); far = beside = 0; stuck = -1.5; continue; }
        const wish = Math.min(run ? top : Math.min(top, 1.5), Math.sqrt(2 * 1.7 * Math.max(0.004, left)), Math.max(0, (gap - 0.42) * 2.4));
        speed += Math.sign(wish - speed) * Math.min(Math.abs(wish - speed), (speed > wish ? 4.5 : 2.8) * me.dt);
        far = Math.min(way.total, far + Math.max(0.05 * me.dt, speed * me.dt));
        const at = way.at(far), ahead = way.at(far + 0.16), shift = besideWay(way, far, beside) - beside;
        beside += Math.sign(shift) * Math.min(Math.abs(shift), 0.9 * me.dt);
        // in a bend the point beside the way swings around faster than feet can follow
        const dx = at.x - Math.cos(me.turn) * beside - me.x, dz = at.z + Math.sin(me.turn) * beside - me.z, pace = Math.min(1, (speed * 1.1 + 0.3) * me.dt / (Math.hypot(dx, dz) || 1));
        me.x += dx * pace; me.z += dz * pace;
        const facing = far + 0.16 < way.total ? Math.atan2(ahead.x - at.x, ahead.z - at.z) : at.turn;
        me.turn += around(facing - me.turn) * Math.min(1, 9 * me.dt);
        action.timeScale = Math.max(0.35, speed / (run ? PACE.jog : PACE.walk));
        yield;
      }
      me.walking = false;
    }
    if (clip === 'walk') fade('stand', 0.26); else /** @type {any} */ (actions.get(clip)).timeScale = 0;
    if (!on) return false;
    me.x = spot.x; me.z = spot.z;
    yield* turnTo(spot.turn);
    return true;
  }

  /** Sits or lies down on something. Answers false when news came on the way there. @param {Place} place @param {{seen?:number|null,hurry?:boolean}} [how] */
  function* sitDown(place, { seen = null, hurry = false } = {}) {
    if (me.on === place) return true;
    const front = before(place);
    if (!(yield* walkTo(front, { keep: place, seen, hurry }))) return false;
    const turnChair = (/** @type {number} */ turn) => { if (place.chair >= 0) cast.room.turnChair(place.chair, turn); };
    turnChair(place.out);
    me.on = place; me.place = place === seat ? 'seat' : 'rest';
    const action = fade('sit', 0.16, { held: true }), length = action.getClip().duration, share = 0.30 / place.reach;
    yield* over(0.95, t => {
      action.time = t * length;
      const settle = weight('sit') * share + (1 - share) * ease(t);
      me.x = front.x + (place.x - front.x) * settle; me.z = front.z + (place.z - front.z) * settle;
    });
    me.x = place.x; me.z = place.z;
    const { rest: end } = place, moves = Math.hypot(end.x - place.x, end.z - place.z), turns = Math.abs(around(end.turn - place.out));
    fade(place.clip, moves > 0.05 ? 0.9 : 0.34);
    if (moves + turns > 0.01) yield* over(moves > 0.05 ? 1.15 : 0.55, t => { const k = ease(t); me.turn = place.out + around(end.turn - place.out) * k; me.x = place.x + (end.x - place.x) * k; me.z = place.z + (end.z - place.z) * k; turnChair(me.turn); });
    return true;
  }

  function* getUp() {
    const place = /** @type {Place} */ (me.on), from = { x: me.x, z: me.z, turn: me.turn }, front = before(place), share = 0.30 / place.reach;
    hold(null); me.playing = '';
    const moves = Math.hypot(from.x - place.x, from.z - place.z);
    if (place.chair >= 0 || moves > 0.05) {
      fade('seated', moves > 0.05 ? 0.8 : 0.25);
      yield* over(moves > 0.05 ? 0.95 : 0.42, t => { const k = ease(t); me.turn = from.turn + around(place.out - from.turn) * k; me.x = from.x + (place.x - from.x) * k; me.z = from.z + (place.z - from.z) * k; if (place.chair >= 0) cast.room.turnChair(place.chair, me.turn); });
    }
    const action = fade('sit', 0.22, { held: true }), length = action.getClip().duration;
    action.time = length;
    yield* over(0.80, t => { action.time = (1 - t) * length; const slide = (1 - share) * ease(t); me.x = place.x + (front.x - place.x) * slide; me.z = place.z + (front.z - place.z) * slide; });
    fade('stand', 0.20);
    while (weight('stand') < 1) { const k = 1 - weight('sit') * share; me.x = place.x + (front.x - place.x) * k; me.z = place.z + (front.z - place.z) * k; yield; }
    me.x = front.x; me.z = front.z; me.turn = place.out; me.place = 'floor'; me.on = null;
  }

  function* toDesk(hurry = false) { yield* sitDown(seat, { hurry }); }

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
  function* appear(/** @type {number} */ from, /** @type {number} */ to) { yield* over(1.25, t => { me.solid = from + (to - from) * t; cast.glow(1 - Math.abs(2 * t - 1) * 0.4); }); cast.glow(0); }

  function* arrive() {
    while (!cast.takePad(me)) yield;
    const { pad } = cast.plan;
    me.x = pad.x; me.z = pad.z; me.turn = pad.turn; me.place = 'floor';
    fade('stand', 0.01);
    yield* appear(0, 1);
    fade('wave', 0.25); yield* wait(1.9); fade('stand', 0.25);
    cast.leavePad(me);
    yield* toDesk();
  }

  function* leave() {
    while (!cast.takePad(me)) yield* wait(0.3);
    yield* walkTo(cast.plan.pad);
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

  function* live() {
    for (;;) {
      const job = me.jobs.shift();
      if (job) yield* job();
      else if (!me.here) { if (me.place !== 'away') yield* leave(); yield; }
      else if (me.place === 'away') yield* arrive();
      else if (me.doing === 'idle') yield* freeTime(actor, cast, roll);
      else { yield* toDesk(true); if (!me.jobs.length) yield* work(); }
      yield;
    }
  }

  /** Takes a card to a column of the wall. `done` runs at the moment it is pinned. */
  const carry = (/** @type {Spot} */ spot, /** @type {() => void} */ done, happy = false) => function* () {
    if (me.place !== 'floor') yield* getUp();
    hold('card');
    yield* walkTo(spot, { clip: 'carry' });
    hold('cardUp');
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
    release(); hold(null); me.playing = ''; me.gaze = null; me.glance = 0;
    me.place = 'seat'; me.on = seat; me.solid = 1; me.x = seat.rest.x; me.z = seat.rest.z; me.turn = seat.rest.turn; me.jobs.length = 0; me.walking = false;
    if (seat.chair >= 0) cast.room.turnChair(seat.chair, seat.rest.turn);
    me.dt = 1; fade(manner.clip, 0.01, { held: cast.calm }); mix();
    screen.kind = manner.screen ?? screen.kind; screen.speed = 0; life = live();
  }

  function update(/** @type {number} */ dt) {
    me.dt = dt; if (!cast.calm) life.next(); mix(); mixer.update(dt);
    group.visible = me.solid > 0.001; person.setSolid(me.solid);
    group.position.set(me.x, 0, me.z); group.rotation.y = me.turn;
    me.age += dt; if (!cast.calm) blink -= dt; if (blink < -0.13) blink = 1.6 + roll() * 4;
    const asleep = weight('nap');
    person.setFace(blink < 0 ? 0 : 1 - asleep, (weight('talk') + weight('discuss') * 0.8 + me.talking) * (0.5 + 0.5 * Math.sin(me.age * 14 + seed)), 0.010 * weight('ask') - 0.007 * weight('fail') - 0.003 * weight('think'));
    const wish = me.gaze && asleep < 0.1 ? around(Math.atan2(me.gaze.x - me.x, me.gaze.z - me.z) - me.turn) : 0;
    me.glance += ((Math.abs(wish) > 2.2 ? 0 : Math.max(-GLANCE, Math.min(GLANCE, wish))) - me.glance) * Math.min(1, dt * 5);
    person.turnHead(me.glance);
    screen.at = (screen.at + screen.speed * dt) % 1;
    if (me.place !== 'away') cast.room.setScreen(index, screen.kind, screen.at, screen.on);
    // the top of the head moves down with the body, so a name tag never jumps
    me.height += ((me.on ? me.on.head : 1.66) - me.height) * Math.min(1, dt * 6);
  }

  const actor = Object.assign(me, {
    screen, claims, update, settle, hold, fade, weight, walkTo, sitDown, toDesk, getUp, carry, wait, rest, turnTo, over, release,
    /** @param {Doing} doing */
    setDoing(doing) { if (doing !== me.doing) { me.doing = doing; me.news++; if (cast.calm) settle(); } },
    /** @param {Job} job */
    give(job) { me.jobs.push(job); me.news++; },
    setHere(/** @type {boolean} */ here) { if (here !== me.here) { me.here = here; me.news++; } },
    head(/** @type {import('./three.js').Vector3} */ out) { return out.set(me.x, me.height, me.z); },
    dispose() { release(); person.dispose(); },
  });
  return actor;
}
