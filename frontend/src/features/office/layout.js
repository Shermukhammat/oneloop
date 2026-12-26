// @ts-check

/**
 * Where everything stands in an office: a floor with a corridor, a room for each
 * team and the rooms they share. Pure numbers: metres, X to the right, Z towards
 * the viewer, `turn` in radians with 0 facing the viewer. The floor's middle is
 * at 0, 0.
 */

/**
 * @typedef {{x:number,z:number,turn:number}} Spot
 * @typedef {{x:number,z:number,w:number,d:number,turn?:number}} Block
 * @typedef {{x:number,z:number,out:number,reach:number,rest:Spot,chair:number,head:number,clip:string}} Place
 *   Something to sit or lie on. `out` is where a person faces while getting up, `reach` metres in front of it;
 *   `rest` is how they end up, `chair` the swivel chair that turns with them, or -1.
 * @typedef {Place & {lead:boolean,visit:Spot}} Seat a desk; `visit` is where somebody stands to talk to its owner
 * @typedef {{x0:number,z0:number,x1:number,z1:number}} Rect
 * @typedef {'north'|'east'|'south'|'west'} Side
 * @typedef {{kind:'team'|'meeting'|'kitchen'|'lounge'|'games',team:number,rect:Rect,label:Spot|null}} Room
 * @typedef {{name:string,x:number,y?:number,z:number,turn:number,wall?:Side,own?:string}} Piece
 * @typedef {{wall:Side,x:number,z:number,turn:number,width:number}} Hung
 * @typedef {{first:number,count:number,sign:Hung,board:Hung,pods:Rect}} TeamPlace
 * @typedef {{x0:number,z0:number,x1:number,z1:number,doors:number[]}} Glass a glass wall; `doors` are metres from its start
 * @typedef {{coffee:Spot[],chat:Spot[],arcade:Spot[],tennis:Spot[],sofa:Place[],bean:Place[],bed:Place[],meeting:Place[]}} Breaks
 * @typedef {{width:number,depth:number,height:number,rooms:Room[],teams:TeamPlace[],seats:Seat[],chairs:Spot[],pieces:Piece[],blocks:Block[],
 *   glass:Glass[],windows:Record<Side,number[]>,corridors:Rect[],breaks:Breaks,table:{x:number,z:number},clock:{z:number,y:number},pad:Spot}} Plan
 */

const HALF = Math.PI / 2;
const DESK_GAP = 1.95, ROW_GAP = 3.4, REACH = 0.87, CORRIDOR = 1.9, SHARED_DEPTH = 4.9, TEAM_DEPTH = 6.6, TEAM_WIDTH = 7.3;
export const WALL_HEIGHT = 2.7;
export const WINDOW = Object.freeze({ width: 1.30, height: 1.62, middle: 1.36 });
export const DOOR = Object.freeze({ width: 0.92, height: 2.16 });
export const SLAT = 0.48;
/** The least width of the rooms everybody shares, from left to right. */
const SHARED = Object.freeze({ kitchen: 3.9, lounge: 4.3, meeting: 3.7, games: 4.2 });

const desksOf = (/** @type {number} */ workers) => {
  const desks = Math.max(4, workers + (workers % 2)), rows = Math.ceil(desks / 8), columns = Math.ceil(desks / 2 / rows);
  return { desks, rows, columns, width: Math.max(TEAM_WIDTH, (columns - 1) * DESK_GAP + 1.34 + 2.06), depth: TEAM_DEPTH + (rows - 1) * ROW_GAP };
};

/**
 * One room for each team. The first team's lead is the head of the office; seat 0
 * of every team is its lead's.
 * @param {number[]} teams how many people work in each team besides its lead
 * @returns {Plan}
 */
export function planOffice(teams) {
  const sizes = teams.map(desksOf), north = teams.length > 3 ? Math.ceil(teams.length / 2) : teams.length;
  const front = sizes.slice(north), alone = teams.length === 1;
  const sum = (/** @type {number[]} */ list) => list.reduce((all, one) => all + one, 0);
  /** @type {(keyof typeof SHARED)[]} */
  const shared = alone ? ['kitchen', 'lounge', 'games'] : ['kitchen', 'lounge', 'meeting', 'games'];
  // a second row of teams needs a way around the shared rooms
  const passage = front.length ? 1.7 : 0;
  const rowA = sum(sizes.slice(0, north).map(size => size.width)) + (alone ? SHARED.meeting : 0), rowB = sum(shared.map(kind => SHARED[kind])) + passage, rowC = sum(front.map(size => size.width));
  const width = Math.max(rowA, rowB, rowC), depthA = Math.max(...sizes.slice(0, north).map(size => size.depth)), depthC = front.length ? Math.max(...front.map(size => size.depth)) : 0;
  const depth = depthA + CORRIDOR + SHARED_DEPTH + (front.length ? CORRIDOR + depthC : 0);
  const left = -width / 2, right = width / 2, back = -depth / 2, end = depth / 2, hall = back + depthA, inner = hall + CORRIDOR, outer = inner + SHARED_DEPTH;

  /** @type {Plan} */
  const plan = {
    width, depth, height: WALL_HEIGHT, rooms: [], teams: [], seats: [], chairs: [], pieces: [], blocks: [], glass: [],
    windows: { north: [], east: [], south: [], west: [] }, corridors: [{ x0: left, z0: hall, x1: right, z1: inner }],
    breaks: { coffee: [], chat: [], arcade: [], tennis: [], sofa: [], bean: [], bed: [], meeting: [] },
    table: { x: 0, z: 0 }, clock: { z: inner + 1.02, y: 2.14 }, pad: { x: right - 1.25, z: hall + CORRIDOR / 2, turn: -HALF },
  };
  if (front.length) plan.corridors.push({ x0: left, z0: outer, x1: right, z1: outer + CORRIDOR }, { x0: right - passage, z0: inner, x1: right, z1: outer });

  // the row at the back
  let x = left;
  const spare = (width - rowA) / (north + (alone ? 1 : 0));
  sizes.slice(0, north).forEach((size, i) => { const wide = size.width + spare; teamRoom(plan, i, teams[i], { x0: x, z0: back, x1: x + wide, z1: hall }, false); x += wide; if (x < right - 0.01) plan.glass.push({ x0: x, z0: back, x1: x, z1: hall, doors: [] }); });
  if (alone) meetingRoom(plan, { x0: x, z0: back, x1: right, z1: hall }, 'front');

  // the shared rooms
  x = left;
  const grow = (width - passage) / (rowB - passage), middles = [];
  for (const kind of shared) {
    const wide = SHARED[kind] * grow, rect = { x0: x, z0: inner, x1: x + wide, z1: outer };
    ({ kitchen, lounge, meeting: meetingRoom, games: gameRoom })[kind](plan, rect, 'back');
    x += wide; middles.push((rect.x0 + rect.x1) / 2);
    if (x < right - 0.01) plan.glass.push({ x0: x, z0: inner, x1: x, z1: outer, doors: [] });
    if (front.length) plan.glass.push({ x0: rect.x0, z0: outer, x1: rect.x1, z1: outer, doors: kind === 'kitchen' ? [wide - 0.75] : [] });
  }

  // the row at the front looks the other way
  if (front.length) {
    x = right;
    const more = (width - rowC) / front.length;
    front.forEach((size, i) => { const wide = size.width + more; teamRoom(plan, north + i, teams[north + i], { x0: x - wide, z0: outer + CORRIDOR, x1: x, z1: end }, true); x -= wide; if (x > left + 0.01) plan.glass.push({ x0: x, z0: outer + CORRIDOR, x1: x, z1: end, doors: [] }); });
  } else for (const middle of middles) plan.windows.south.push(middle - 0.82, middle + 0.82);

  plan.windows.west.push(back + 1.75, back + 3.35, back + 4.95, hall + CORRIDOR / 2, inner + 4.08);
  plan.windows.east.push(back + 1.75, back + 3.35, back + 4.95, hall + CORRIDOR / 2, ...(front.length ? [] : [inner + 1.35, inner + 3.35]));
  if (front.length) for (const side of [plan.windows.west, plan.windows.east]) side.push(outer + CORRIDOR / 2, end - 1.75, end - 3.35, end - 4.95);
  put(plan, 'plant_big', left + 0.44, inner - 0.40, 0.6, [0.4, 0.4]);
  put(plan, 'plant_snake', right - 0.34, hall + 0.36, 0, [0.3, 0.3]);
  put(plan, 'pad', plan.pad.x, plan.pad.z);

  // glass keeps people in their rooms, except at the doors
  for (const wall of plan.glass) {
    const long = Math.hypot(wall.x1 - wall.x0, wall.z1 - wall.z0), dx = (wall.x1 - wall.x0) / long, dz = (wall.z1 - wall.z0) / long;
    let from = 0;
    for (const door of [...wall.doors, Infinity]) {
      const to = Math.min(long, door - DOOR.width / 2);
      if (to - from > 0.02) plan.blocks.push({ x: wall.x0 + dx * (from + to) / 2, z: wall.z0 + dz * (from + to) / 2, w: Math.abs(dx) * (to - from) + 0.07, d: Math.abs(dz) * (to - from) + 0.07 });
      from = door + DOOR.width / 2;
    }
  }
  return plan;
}

/** @param {Plan} plan @param {string} name @param {number} x @param {number} z @param {number} turn @param {number[] | null} size the floor it takes, or null when people may walk over or under it @param {Partial<Piece>} more */
function put(plan, name, x, z, turn = 0, size = null, more = {}) {
  plan.pieces.push({ name, x, z, turn, ...more });
  if (size) plan.blocks.push({ x, z, w: size[0], d: size[1], turn });
}

/** A place at a swivel chair: the person sits down sideways and turns to the table. */
function swivel(/** @type {Plan} */ plan, /** @type {Spot} */ at, /** @type {number} */ out) {
  plan.chairs.push(at);
  return { x: at.x, z: at.z, out, reach: 0.30, rest: at, chair: plan.chairs.length - 1, head: 1.33, clip: 'seated' };
}
const soft = (/** @type {number} */ x, /** @type {number} */ z, /** @type {number} */ out, /** @type {string} */ clip, /** @type {number} */ reach, /** @type {number} */ head, /** @type {Spot} */ rest = { x, z, turn: out }) => ({ x, z, out, reach, rest, chair: -1, head, clip });

/**
 * @param {Plan} plan @param {number} team @param {number} workers @param {Rect} rect
 * @param {boolean} turned the room's back wall is the building's front
 */
function teamRoom(plan, team, workers, rect, turned) {
  const width = rect.x1 - rect.x0, depth = rect.z1 - rect.z0, { desks, rows, columns } = desksOf(workers), face = turned ? Math.PI : 0;
  /** From the room's own corner, at the left end of its back wall, to the floor. */
  const at = (/** @type {number} */ x, /** @type {number} */ z, turn = 0) => (turned ? { x: rect.x1 - x, z: rect.z1 - z, turn: turn + face } : { x: rect.x0 + x, z: rect.z0 + z, turn });
  const stand = (/** @type {string} */ name, /** @type {number} */ x, /** @type {number} */ z, turn = 0, /** @type {number[] | null} */ size = null, more = {}) => { const spot = at(x, z, turn); put(plan, name, spot.x, spot.z, spot.turn, size, more); };
  const wall = /** @type {Side} */ (turned ? 'south' : 'north'), first = plan.seats.length;
  const block = (/** @type {number} */ x, /** @type {number} */ z, /** @type {number} */ w, /** @type {number} */ d) => { const spot = at(x, z); plan.blocks.push({ x: spot.x, z: spot.z, w, d }); };

  const shelf = width > 8.6, signWidth = 6 * SLAT, leadZ = 1.02;
  // the lead sits beside the name on the wall, so they never cover it
  const signX = shelf ? 2.70 : 1.56 + (width - TEAM_WIDTH) * 0.3, leadX = signX + 0.86;
  plan.seats.push({ ...swivel(plan, at(leadX, leadZ), -HALF + face), lead: true, visit: at(leadX + 0.52, leadZ + 1.36, Math.PI + 0.36) });
  block(leadX, leadZ + 0.56, 1.66, 0.72);
  // nobody squeezes past behind the lead
  block(leadX + 0.40, 0.5, 1.1, 1.0);
  const column = (width - (columns - 1) * DESK_GAP) / 2;
  for (const facing of [1, -1]) {
    for (let row = 0; row < rows; row++) {
      for (let c = 0; c < columns; c++) {
        if (plan.seats.length - first > desks) break;
        const x = column + c * DESK_GAP, z = 4.55 + row * ROW_GAP - facing * REACH;
        plan.seats.push({ ...swivel(plan, at(x, z, facing > 0 ? 0 : Math.PI), HALF + face), lead: false, visit: at(x - 0.78, z - facing * 0.12, facing > 0 ? 1.42 : 1.72) });
        block(x, z + facing * 0.54, 1.34, 0.66); block(x, z - facing * 0.06, 0.36, 0.40);
      }
    }
  }

  const from = signX + signWidth / 2 + 0.2, board = at(from + (width - 0.2 - from) / 2, 0), sign = at(signX, 0);
  if (shelf) stand('shelf', 0.68, 0.20, 0, [1.04, 0.34]);
  stand('bin', 0.28, shelf ? 0.62 : 0.34, 0, [0.24, 0.24]);
  stand('plant_big', width - 0.46, depth - 0.48, 0.8, [0.42, 0.42]);
  const door = 0.62, front = turned ? rect.z0 : rect.z1;
  plan.glass.push({ x0: rect.x0, z0: front, x1: rect.x1, z1: front, doors: [turned ? width - door : door] });
  const low = at(column - 0.96, 4.55 - REACH - 0.66), high = at(column + (columns - 1) * DESK_GAP + 0.96, 4.55 + (rows - 1) * ROW_GAP + REACH + 0.66);
  plan.teams.push({
    first, count: plan.seats.length - first, sign: { wall, ...sign, width: signWidth }, board: { wall, ...board, width: 3.38 },
    pods: { x0: Math.min(low.x, high.x), z0: Math.min(low.z, high.z), x1: Math.max(low.x, high.x), z1: Math.max(low.z, high.z) },
  });
  plan.rooms.push({ kind: 'team', team, rect, label: { ...at(door + DOOR.width / 2 + 0.66, depth), turn: face } });
}

/** Coffee, a cold drink and a table to stand around. It is open to the corridor. */
function kitchen(/** @type {Plan} */ plan, /** @type {Rect} */ { x0, z0, x1, z1 }) {
  const width = x1 - x0, table = { x: x0 + Math.max(2.35, width * 0.60), z: z0 + 2.75 };
  put(plan, 'fridge', x0 + 0.36, z0 + 1.02, HALF, [0.68, 0.66]);
  put(plan, 'coffee_bar', x0 + 0.31, z0 + 2.26, HALF, [1.70, 0.62]);
  put(plan, 'bar_shelf', x0 + 0.01, z0 + 2.26, HALF, null, { y: 1.42, wall: 'west' });
  put(plan, 'water_cooler', x0 + 0.29, z0 + 3.36, HALF, [0.36, 0.36]);
  put(plan, 'bin', x0 + 0.24, z0 + 0.50, 0, [0.24, 0.24]);
  put(plan, 'plant_big', x0 + 0.46, z1 - 0.46, 0.4, [0.42, 0.42]);
  const boxes = Math.floor((width - 1.35) / 1.18);
  for (let k = 0; k < boxes; k++) put(plan, 'planter', x0 + 0.70 + k * 1.18, z0 + 0.10, 0, [1.16, 0.28]);
  put(plan, 'high_table', table.x, table.z, 0, [0.62, 0.62]);
  for (const [dx, dz] of [[0.42, 0.50], [-0.40, 0.52]]) put(plan, 'stool', table.x + dx, table.z + dz, dx, [0.30, 0.30]);
  plan.breaks.coffee.push({ x: x0 + 0.98, z: z0 + 2.59, turn: -HALF }, { x: x0 + 1.05, z: z0 + 1.94, turn: -1.1 });
  plan.breaks.chat.push({ x: table.x - 0.68, z: table.z - 0.08, turn: HALF }, { x: table.x + 0.64, z: table.z - 0.24, turn: -HALF + 0.34 }, { x: table.x - 0.04, z: table.z - 0.72, turn: 0 });
  plan.rooms.push({ kind: 'kitchen', team: -1, rect: { x0, z0, x1, z1 }, label: null });
}

/** A sofa, a game console with two bean bags, books and a bed for a short rest. */
function lounge(/** @type {Plan} */ plan, /** @type {Rect} */ { x0, z0, x1, z1 }) {
  const width = x1 - x0, middle = z0 + 2.20, bag = Math.min(x0 + 2.18 + (width - SHARED.lounge) * 0.5, x1 - 2.05);
  put(plan, 'sofa', x0 + 0.56, middle, HALF, [2.0, 0.92]);
  put(plan, 'rug', x0 + 1.42, middle);
  put(plan, 'coffee_table', x0 + 1.52, middle, 0.4, [0.58, 0.58]);
  put(plan, 'shelf', x0 + 0.95, z0 + 0.25, 0, [1.04, 0.34]);
  put(plan, 'floor_lamp', x0 + 0.34, z0 + 3.52, 0.5, [0.3, 0.3]);
  put(plan, 'tv_stand', x1 - 0.40, middle, -HALF, [1.36, 0.62]);
  put(plan, 'bean_bag', bag, middle - 0.88, HALF, [0.72, 0.72], { own: '#e98a3a' });
  put(plan, 'bean_bag', bag, middle + 0.88, HALF, [0.72, 0.72], { own: '#4aa3a2' });
  put(plan, 'daybed', x0 + 1.22, z1 - 0.52, 0, [1.96, 0.84]);
  put(plan, 'plant_big', x1 - 0.46, z1 - 0.46, 2.0, [0.42, 0.42]);
  for (const dz of [0.40, -0.40]) plan.breaks.sofa.push(soft(x0 + 0.56, middle + dz, HALF, 'relax', 0.52, 1.24));
  for (const dz of [-0.88, 0.88]) plan.breaks.bean.push(soft(bag, middle + dz, HALF, 'play', 0.62, 1.12));
  plan.breaks.bed.push(soft(x0 + 1.30, z1 - 0.72, Math.PI, 'nap', 0.56, 0.74, { x: x0 + 1.16, z: z1 - 0.52, turn: HALF }));
  plan.glass.push({ x0, z0, x1, z1: z0, doors: [width - 1.05] });
  plan.rooms.push({ kind: 'lounge', team: -1, rect: { x0, z0, x1, z1 }, label: { x: x1 - 1.05 - DOOR.width / 2 - 0.66, z: z0, turn: Math.PI } });
}

/** @param {Plan} plan @param {Rect} rect @param {'front'|'back'} door which end of the room looks at the corridor */
function meetingRoom(plan, { x0, z0, x1, z1 }, door) {
  const width = x1 - x0, x = (x0 + x1) / 2, start = door === 'back' ? z0 : z1 - SHARED_DEPTH, table = start + 2.72;
  put(plan, 'meeting_table', x, table, 0, [1.06, 2.36]);
  put(plan, 'tv_stand', x, door === 'back' ? z0 + 0.42 : z0 + 0.36, 0, [1.36, 0.62]);
  put(plan, 'plant_snake', x1 - 0.36, z1 - 0.38, 0, [0.3, 0.3]);
  for (const side of [1, -1]) {
    for (const dz of [-0.76, 0, 0.76]) {
      const at = { x: x + side * 0.88, z: table + dz, turn: -side * HALF };
      plan.breaks.meeting.push(swivel(plan, at, side * (HALF + 0.9)));
      plan.blocks.push({ x: at.x, z: at.z, w: 0.38, d: 0.38 });
    }
  }
  const line = door === 'back' ? z0 : z1;
  plan.glass.push({ x0, z0: line, x1, z1: line, doors: [0.62] });
  plan.rooms.push({ kind: 'meeting', team: -1, rect: { x0, z0, x1, z1 }, label: door === 'back' ? { x: x0 + 0.62 + DOOR.width / 2 + 0.66, z: line, turn: Math.PI } : { x: x0 + 0.62 + DOOR.width / 2 + 0.66, z: line, turn: 0 } });
  return width;
}

/** Table tennis and two game machines. */
function gameRoom(/** @type {Plan} */ plan, /** @type {Rect} */ { x0, z0, x1, z1 }) {
  const table = { x: Math.min(x1 - 1.42, x0 + 2.72 + (x1 - x0 - SHARED.games) * 0.5), z: z0 + 2.45 };
  put(plan, 'table_tennis', table.x, table.z, 0, [1.30, 2.34]);
  for (const dz of [1.75, 2.62]) {
    put(plan, 'arcade', x0 + 0.42, z0 + dz, HALF, [0.68, 0.74]);
    plan.breaks.arcade.push({ x: x0 + 1.16, z: z0 + dz, turn: -HALF });
  }
  put(plan, 'plant_snake', x0 + 0.36, z1 - 0.40, 0, [0.3, 0.3]);
  plan.breaks.tennis.push({ x: table.x, z: table.z - 1.60, turn: 0 }, { x: table.x, z: table.z + 1.60, turn: Math.PI });
  plan.table = table;
  plan.glass.push({ x0, z0, x1, z1: z0, doors: [0.66] });
  plan.rooms.push({ kind: 'games', team: -1, rect: { x0, z0, x1, z1 }, label: { x: x0 + 0.66 + DOOR.width / 2 + 0.66, z: z0, turn: Math.PI } });
}

/**
 * Where a person stands to reach a column of a team's task wall.
 * @param {Plan} plan
 * @param {number} team
 * @param {number} column
 * @param {number} columns
 * @returns {Spot}
 */
export function boardSpot(plan, team, column, columns = 4) {
  const { board } = plan.teams[team], along = -board.width / 2 + (column + 0.5) * board.width / columns, c = Math.cos(board.turn), s = Math.sin(board.turn);
  return { x: board.x + c * along + s * 0.53, z: board.z - s * along + c * 0.53, turn: board.turn + Math.PI };
}

/** The room a point is in, or null in a corridor. @param {Plan} plan @param {number} x @param {number} z */
export function roomAt(plan, x, z) {
  return plan.rooms.find(({ rect }) => x >= rect.x0 && x <= rect.x1 && z >= rect.z0 && z <= rect.z1) ?? null;
}
