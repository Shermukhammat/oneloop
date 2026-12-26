// @ts-check

/**
 * Free time. Whoever has no work stays at the desk for a while and then finds
 * something to do: coffee, a chat at the high table, the sofa, a console game, the
 * game machines, table tennis or a short nap. News ends it at once.
 */

/** @typedef {import('./actor.js').Actor} Actor */
/** @typedef {import('./cast.js').Stage} Stage */
/** @typedef {import('./layout.js').Spot} Spot */
/** @typedef {'coffee'|'chat'|'sofa'|'bean'|'arcade'|'tennis'|'bed'} Pastime */

/** How likely each pastime is, and how long it takes in seconds. */
const PASTIMES = Object.freeze(/** @type {Record<Pastime, {chance:number,from:number,to:number}>} */ ({
  coffee: { chance: 0.20, from: 9, to: 18 }, chat: { chance: 0.20, from: 16, to: 34 }, sofa: { chance: 0.15, from: 18, to: 40 }, bean: { chance: 0.15, from: 20, to: 45 },
  arcade: { chance: 0.13, from: 16, to: 34 }, tennis: { chance: 0.14, from: 14, to: 18 }, bed: { chance: 0.03, from: 30, to: 70 },
}));

/** One free moment of a person. @param {Actor} me @param {Stage} cast @param {() => number} roll */
export function* freeTime(me, cast, roll) {
  const seen = me.news, wants = roll();
  if (me.place === 'seat') {
    me.fade('seated', 0.5); me.screen.speed = 0;
    if (!(yield* me.rest(cast.eager ? 1.5 + roll() * 4 : 5 + roll() * 9))) return;
    me.screen.kind = 'idle';
    if (wants < 0.18) { me.fade('stretch', 0.35); yield* me.rest(3.0); me.fade('seated', 0.35); return; }
    if (!cast.eager && !(yield* me.rest(4 + roll() * 14))) return;
  }
  const kind = choose(cast, roll), spot = cast.claim(kind);
  if (!spot) { if (me.place === 'seat') yield* me.rest(4 + roll() * 6); else yield* me.toDesk(); return; }
  const { from, to } = PASTIMES[kind], long = from + roll() * (to - from);
  me.claims.add(spot);
  if ('out' in spot) {
    if (yield* me.sitDown(spot, { seen })) {
      if (kind === 'sofa') me.hold('phone');
      if (kind === 'bean') { me.hold('gamepad'); me.playing = 'tv'; }
      yield* me.rest(long); me.playing = '';
    }
  } else if (yield* me.walkTo(spot, { seen })) yield* ({ coffee, chat, arcade, tennis })[/** @type {'coffee'|'chat'|'arcade'|'tennis'} */ (kind)](me, cast, roll, spot, long);
  // a second thing on the way back, or straight to the desk
  if (me.news !== seen || roll() < 0.6) yield* me.toDesk(me.news !== seen && me.doing !== 'idle');
}

/** A waiting player or a lonely coffee drinker is the best reason to go. @param {Stage} cast @param {() => number} roll @returns {Pastime} */
function choose(cast, roll) {
  if (cast.table.waiting && roll() < 0.75) return 'tennis';
  if (cast.circle.size > 0 && cast.circle.size < 3 && roll() < 0.4) return 'chat';
  let left = roll();
  for (const [kind, { chance }] of Object.entries(PASTIMES)) if ((left -= chance) < 0) return /** @type {Pastime} */ (kind);
  return 'coffee';
}

/** @param {Actor} me @param {Stage} cast @param {() => number} roll @param {Spot} spot @param {number} long */
function* coffee(me, cast, roll, spot, long) {
  if (!(yield* me.rest(1.6))) return;
  me.hold('mug'); me.fade('coffee', 0.4);
  yield* me.turnTo(spot.turn + (roll() < 0.5 ? 2.3 : -2.3), 2.4);
  yield* me.rest(long); me.hold(null); me.fade('stand', 0.3);
}

/** Talks with whoever stands around the same table. @param {Actor} me @param {Stage} cast @param {() => number} roll @param {Spot} spot @param {number} long */
function* chat(me, cast, roll, spot, long) {
  yield* talkIn(cast.circle, me, long, { alone: 'coffee', speak: 'talk', hear: 'listen' });
  me.fade('stand', 0.3);
}

/** @param {Actor} me @param {Stage} cast @param {() => number} roll @param {Spot} spot @param {number} long */
function* arcade(me, cast, roll, spot, long) {
  me.fade('arcade', 0.35); me.playing = `arcade${cast.plan.breaks.arcade.findIndex(item => item.x === spot.x && item.z === spot.z)}`;
  const seen = me.news;
  yield* me.rest(long); me.playing = '';
  if (me.news === seen && roll() < 0.5) { me.fade('cheer', 0.2); yield* me.turnTo(spot.turn + 2.4, 6); yield* me.rest(1.7); }
  me.fade('stand', 0.25);
}

/** @param {Actor} me @param {Stage} cast @param {() => number} roll @param {Spot} spot @param {number} long how long to wait for somebody to play with */
function* tennis(me, cast, roll, spot, long) {
  const { table } = cast, seen = me.news, side = table.join(me, spot);
  me.hold('paddle'); me.fade('stand', 0.25);
  for (let t = 0; t < long && !table.full && me.news === seen; t += me.dt) yield;
  if (table.full && me.news === seen) {
    const swing = me.fade('rally', 0.4, { held: true }), length = swing.getClip().duration;
    while (table.full && !table.over && me.news === seen) { swing.time = table.swing(side) * length; yield; }
    me.hold(null);
    if (table.over && table.winner === side && me.news === seen) { me.fade('cheer', 0.2); yield* me.rest(1.9); } else { me.fade('stand', 0.3); yield* me.rest(1.2); }
  }
  table.leave(me); me.hold(null); me.fade('stand', 0.25);
}

/**
 * A conversation: one speaks, the others look at them, and it goes around.
 * @param {ReturnType<typeof createCircle>} circle @param {Actor} me @param {number} long
 * @param {{alone:string,speak:string,hear:string}} clips
 * @param {(() => boolean) | null} [until] ends the talk; with it, news waits until then
 */
export function* talkIn(circle, me, long, { alone, speak, hear }, until = null) {
  const seen = me.news;
  let shows = '';
  circle.join(me);
  for (let t = 0; t < long && !(until ? until() : me.news !== seen); t += me.dt) {
    const speaker = circle.speaker, clip = circle.size < 2 ? alone : speaker === me ? speak : hear;
    if (clip !== shows) { shows = clip; me.hold(clip === 'coffee' ? 'mug' : null); me.fade(clip, 0.4); }
    me.gaze = circle.size < 2 ? null : speaker === me ? circle.other(me) : speaker;
    yield;
  }
  circle.leave(me); me.gaze = null; me.hold(null);
}

/** Who stands or sits together, and whose turn it is to speak. @param {() => number} roll */
export function createCircle(roll) {
  /** @type {Actor[]} */
  const people = [];
  let turn = 0, left = 0;
  return {
    get size() { return people.length; },
    get speaker() { return people[turn % Math.max(1, people.length)] ?? null; },
    /** Whom the speaker looks at. @param {Actor} me */
    other(me) { const k = people.indexOf(me); return people[(k + 1 + Math.floor(left / 1.7)) % people.length] === me ? people[(k + 1) % people.length] : people[(k + 1 + Math.floor(left / 1.7)) % people.length] ?? null; },
    join(/** @type {Actor} */ me) { if (!people.includes(me)) people.push(me); if (people.length === 2) left = 0; },
    leave(/** @type {Actor} */ me) { const k = people.indexOf(me); if (k >= 0) people.splice(k, 1); },
    update(/** @type {number} */ dt) { left -= dt; if (left <= 0 && people.length > 1) { turn = (turn + 1 + (people.length > 2 && roll() < 0.4 ? 1 : 0)) % people.length; left = 2.6 + roll() * 3.6; } },
    clear() { people.length = 0; },
  };
}

/** Seconds of one stroke and the part of it at which the ball is hit; `rally` in tools/office3d/motion.py. */
const STROKE = 1.4, HIT = 0.44;
/** Where the paddle meets the ball, from the player's own feet: to the left, up and ahead. */
const CONTACT = Object.freeze({ x: -0.36, y: 0.86, z: 0.56 });
/** Height of a ball on the table, and the part of its flight at which it bounces. */
const TOP = 0.645, BOUNCE = 0.62;

/**
 * The table tennis table: two players share one clock, half a stroke apart, and
 * the ball flies from paddle to paddle.
 * @param {import('./layout.js').Plan} plan
 * @param {import('../../../vendor/three/three.module.js').Object3D} ball
 * @param {() => number} roll
 */
export function createTable(plan, ball, roll) {
  /** @type {(Actor|null)[]} */
  const players = [null, null];
  let clock = 0, left = 0, winner = -1;
  ball.visible = false;
  const contact = (/** @type {number} */ side) => { const spot = plan.breaks.tennis[side], c = Math.cos(spot.turn), s = Math.sin(spot.turn); return { x: spot.x + c * CONTACT.x + s * CONTACT.z, y: CONTACT.y, z: spot.z - s * CONTACT.x + c * CONTACT.z }; };
  const ends = plan.breaks.tennis.length > 1 ? [contact(0), contact(1)] : [];
  return {
    get full() { return players[0] !== null && players[1] !== null; },
    /** Somebody stands there with a paddle and nobody to play with. */
    get waiting() { return (players[0] === null) !== (players[1] === null); },
    get over() { return left <= 0; },
    get winner() { return winner; },
    /** The part of the stroke a player is in. @param {number} side */
    swing(side) { return (clock / STROKE + HIT + side * 0.5 + 1 - 0.25) % 1; },
    join(/** @type {Actor} */ me, /** @type {Spot} */ spot) {
      const side = plan.breaks.tennis.findIndex(item => item.x === spot.x && item.z === spot.z);
      players[side] = me;
      if (players[1 - side]) { clock = 0; left = 16 + roll() * 18; winner = roll() < 0.5 ? 0 : 1; }
      return side;
    },
    leave(/** @type {Actor} */ me) { const side = players.indexOf(me); if (side >= 0) players[side] = null; },
    update(/** @type {number} */ dt) {
      const on = players[0] !== null && players[1] !== null && left > 0;
      if (on) { clock += dt; left -= dt; }
      // the first stroke comes a quarter of a round after both are ready
      const since = clock / STROKE - 0.25;
      ball.visible = on && since > -0.12;
      if (!ball.visible) return;
      const half = Math.floor(Math.max(0, since) * 2), side = half % 2, k = Math.max(0, since * 2 - half), a = ends[side], b = ends[1 - side];
      // up over the net, down on the other half, and up again to the paddle
      const x = a.x + (b.x - a.x) * k, z = a.z + (b.z - a.z) * k;
      let y;
      if (k < BOUNCE) { const t = k / BOUNCE; y = a.y + (TOP - a.y) * t + 4 * 0.20 * t * (1 - t); } else { const t = (k - BOUNCE) / (1 - BOUNCE); y = TOP + (b.y - TOP) * t + 4 * 0.07 * t * (1 - t); }
      ball.position.set(x, y, z);
    },
    clear() { players[0] = players[1] = null; left = 0; ball.visible = false; },
  };
}
