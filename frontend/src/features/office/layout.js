// @ts-check

/**
 * Where everything stands in an office, from the size of its team. Pure numbers:
 * metres, X to the right, Z towards the viewer, `turn` in radians with 0 facing
 * the viewer. The room's middle is at 0, 0.
 */

/**
 * @typedef {{x:number,z:number,turn:number}} Spot
 * @typedef {{x:number,z:number,w:number,d:number,turn?:number}} Block
 * @typedef {Spot & {lead:boolean,stand:Spot}} Seat
 * @typedef {{width:number,depth:number,height:number,seats:Seat[],pieces:{name:string,x:number,y?:number,z:number,turn:number}[],
 *   windows:number[],board:{x:number,z:number,width:number},sign:{x:number,z:number,width:number},pad:Spot,
 *   lounge:Spot[],coffee:Spot[],visit:Spot,blocks:Block[]}} Plan
 */

const HALF = Math.PI / 2;
const DESK_GAP = 1.95, ROW_GAP = 3.4, REACH = 0.87;
export const WALL_HEIGHT = 2.7;
export const WINDOW = Object.freeze({ width: 1.30, height: 1.62, middle: 1.36 });
export const SLAT = 0.48;

/**
 * Seat 0 is the lead's. Workers fill the desks that face the viewer first.
 * @param {number} workers
 * @returns {Plan}
 */
export function planOffice(workers) {
  const desks = Math.max(4, workers + (workers % 2));
  const rows = desks <= 8 ? 1 : Math.ceil(desks / 10), columns = Math.ceil(desks / 2 / rows);
  const width = Math.max(9.3, 3.45 + columns * DESK_GAP), depth = 6.9 + (rows - 1) * ROW_GAP, height = WALL_HEIGHT;
  const left = -width / 2, right = width / 2, back = -depth / 2, front = depth / 2;

  /** @type {Plan['pieces']} */
  const pieces = [];
  /** @type {Block[]} */
  const blocks = [];
  const put = (/** @type {string} */ name, /** @type {number} */ x, /** @type {number} */ z, turn = 0, /** @type {number[] | null} */ size = null, y = 0) => {
    pieces.push(y ? { name, x, y, z, turn } : { name, x, z, turn });
    if (size) blocks.push({ x, z, w: size[0], d: size[1], turn });
  };

  /** @type {Seat[]} */
  const seats = [];
  const leadX = left + 2.72, leadZ = back + 1.02;
  seats.push({ x: leadX, z: leadZ, turn: 0, lead: true, stand: { x: leadX - 0.30, z: leadZ, turn: -HALF } });
  blocks.push({ x: leadX, z: leadZ + 0.56, w: 1.66, d: 0.72 });
  // nobody squeezes past behind the lead
  blocks.push({ x: leadX + 0.40, z: back + 0.5, w: 1.1, d: 1.0 });

  const firstColumn = left + 4.05 + (width - 3.45 - columns * DESK_GAP) / 2;
  for (const facing of [1, -1]) {
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        if (seats.length > desks) break;
        const x = firstColumn + column * DESK_GAP, middle = back + 4.55 + row * ROW_GAP;
        const z = middle - facing * REACH;
        seats.push({ x, z, turn: facing > 0 ? 0 : Math.PI, lead: false, stand: { x: x + 0.30, z, turn: HALF } });
        blocks.push({ x, z: z + facing * 0.54, w: 1.34, d: 0.66 }, { x, z: z - facing * 0.06, w: 0.36, d: 0.40 });
      }
    }
  }

  // along the back wall
  const sign = { x: leadX, z: back, width: 6 * SLAT };
  put('shelf', left + 0.66, back + 0.20, 0, [1.04, 0.34]);
  const boardFrom = leadX + sign.width / 2 + 0.25, boardWidth = 3.5;
  const board = { x: boardFrom + boardWidth / 2 + Math.max(0, (right - 0.25 - boardFrom - boardWidth) / 2), z: back, width: 3.38 };
  put('task_wall', board.x, back + 0.03);

  // along the window wall
  put('coffee_bar', left + 0.31, back + 1.62, HALF, [1.70, 0.62]);
  put('bar_shelf', left + 0.01, back + 1.62, HALF, null, 1.42);
  const windows = [back + 3.42, back + 4.92, back + 6.42].filter(z => z < front - 0.6);
  put('sofa', left + 0.56, back + 5.10, HALF, [2.0, 0.92]);
  put('rug', left + 1.42, back + 5.10);
  put('coffee_table', left + 1.62, back + 5.10, 0.4, [0.62, 0.62]);
  put('floor_lamp', left + 0.36, back + 3.78, 0.5, [0.3, 0.3]);
  put('plant_big', left + 0.42, front - 0.42, 0.8, [0.4, 0.4]);
  put('plant_snake', left + 0.34, back + 2.86, 0, [0.3, 0.3]);
  put('plant_big', right - 0.42, back + 0.42, 2.2, [0.42, 0.42]);
  put('water_cooler', right - 0.28, back + 1.10, -HALF, [0.34, 0.34]);
  put('bin', left + 0.30, back + 0.66 - 0.02, 0, [0.24, 0.24]);

  const pad = { x: left + 3.02, z: front - 0.66, turn: 0 };
  put('pad', pad.x, pad.z);

  return {
    width, depth, height, seats, pieces, windows, board, sign, pad, blocks,
    lounge: [{ x: left + 0.56, z: back + 5.50, turn: HALF }, { x: left + 0.56, z: back + 4.70, turn: HALF }],
    coffee: [{ x: left + 0.98, z: back + 1.95, turn: -HALF }, { x: left + 1.05, z: back + 1.30, turn: -1.1 }],
    visit: { x: leadX + 0.55, z: leadZ + 1.42, turn: Math.PI + 0.35 },
  };
}

/**
 * Where a person stands to reach a column of the task wall.
 * @param {Plan} plan
 * @param {number} column
 * @param {number} columns
 * @returns {Spot}
 */
export function boardSpot(plan, column, columns = 4) {
  const width = plan.board.width;
  return { x: plan.board.x - width / 2 + (column + 0.5) * width / columns, z: plan.board.z + 0.53, turn: Math.PI };
}
