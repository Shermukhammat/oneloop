// @ts-check

/** Ways through the office: A* over a small grid, then the fewest straight legs that stay clear. */

const CELL = 0.12;

/**
 * @param {{width:number,depth:number,blocks:import('./layout.js').Block[]}} plan
 * @param {number} [body] half a person's width
 */
export function createPaths(plan, body = 0.20) {
  const nx = Math.ceil(plan.width / CELL), nz = Math.ceil(plan.depth / CELL);
  const x0 = -plan.width / 2, z0 = -plan.depth / 2;
  const cost = new Float32Array(nx * nz).fill(1);
  const at = (/** @type {number} */ i, /** @type {number} */ j) => j * nx + i;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * CELL, z = z0 + (j + 0.5) * CELL;
      let near = Math.min(x - x0, -x0 - x, z - z0, -z0 - z);
      for (const block of plan.blocks) {
        const c = Math.cos(block.turn ?? 0), s = Math.sin(block.turn ?? 0), dx = x - block.x, dz = z - block.z;
        const ox = Math.abs(c * dx - s * dz) - block.w / 2, oz = Math.abs(s * dx + c * dz) - block.d / 2;
        near = Math.min(near, ox > 0 && oz > 0 ? Math.hypot(ox, oz) : Math.max(ox, oz));
      }
      cost[at(i, j)] = near < body ? Infinity : 1 + 2.2 * Math.max(0, 1 - (near - body) / 0.35);
    }
  }
  const cellOf = (/** @type {{x:number,z:number}} */ p) => [
    Math.min(nx - 1, Math.max(0, Math.floor((p.x - x0) / CELL))), Math.min(nz - 1, Math.max(0, Math.floor((p.z - z0) / CELL))),
  ];
  /** What it costs more to walk where somebody stands. @type {Map<number, number>} */
  const crowd = new Map();
  const free = (/** @type {number} */ x, /** @type {number} */ z) => {
    const [i, j] = cellOf({ x, z });
    return cost[at(i, j)] < 2.4 && !crowd.has(at(i, j));
  };
  const clear = (/** @type {{x:number,z:number}} */ a, /** @type {{x:number,z:number}} */ b) => {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (CELL * 0.5));
    for (let k = 1; k < steps; k++) if (!free(a.x + (b.x - a.x) * k / steps, a.z + (b.z - a.z) * k / steps)) return false;
    return true;
  };

  /**
   * Points from one place to another, both ends included. The ends may be close
   * to furniture; the way between keeps its distance.
   * @param {{x:number,z:number}} from
   * @param {{x:number,z:number}} to
   * @param {{x:number,z:number}[]} [people] who stands in the room now; the way goes around them when it can
   * @returns {{x:number,z:number}[]}
   */
  function find(from, to, people = []) {
    crowd.clear();
    for (const person of people) {
      const [i, j] = cellOf(person), reach = Math.ceil(0.5 / CELL);
      for (let b = Math.max(0, j - reach); b <= Math.min(nz - 1, j + reach); b++) {
        for (let a = Math.max(0, i - reach); a <= Math.min(nx - 1, i + reach); a++) if (Math.hypot(a - i, b - j) * CELL < 0.5) crowd.set(at(a, b), 9);
      }
    }
    // copies, because whoever asks is about to move
    const first = { x: from.x, z: from.z }, last = { x: to.x, z: to.z };
    const start = nearest(cellOf(from)), goal = nearest(cellOf(to));
    if (start < 0 || goal < 0 || start === goal) return [first, last];
    const gi = goal % nx, gj = Math.floor(goal / nx);
    const best = new Float32Array(nx * nz).fill(Infinity), came = new Int32Array(nx * nz).fill(-1), done = new Uint8Array(nx * nz);
    /** @type {{cell:number,f:number}[]} */
    const heap = [];
    const push = (/** @type {number} */ cell, /** @type {number} */ f) => {
      let i = heap.push({ cell, f }) - 1;
      while (i > 0) { const up = (i - 1) >> 1; if (heap[up].f <= f) break; heap[i] = heap[up]; i = up; }
      heap[i] = { cell, f };
    };
    const pop = () => {
      const top = heap[0], last = /** @type {{cell:number,f:number}} */ (heap.pop());
      if (heap.length) {
        let i = 0;
        for (;;) {
          let k = 2 * i + 1;
          if (k >= heap.length) break;
          if (k + 1 < heap.length && heap[k + 1].f < heap[k].f) k++;
          if (heap[k].f >= last.f) break;
          heap[i] = heap[k]; i = k;
        }
        heap[i] = last;
      }
      return top.cell;
    };
    best[start] = 0; push(start, 0);
    while (heap.length) {
      const cell = pop();
      if (cell === goal) break;
      if (done[cell]) continue;
      done[cell] = 1;
      const i = cell % nx, j = Math.floor(cell / nx);
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const a = i + di, b = j + dj;
          if ((!di && !dj) || a < 0 || b < 0 || a >= nx || b >= nz) continue;
          const next = at(a, b), step = di && dj ? Math.SQRT2 : 1;
          if (cost[next] === Infinity || (di && dj && (cost[at(i, b)] === Infinity || cost[at(a, j)] === Infinity))) continue;
          const total = best[cell] + step * (cost[next] + (crowd.get(next) ?? 0));
          if (total < best[next]) { best[next] = total; came[next] = cell; push(next, total + Math.hypot(a - gi, b - gj)); }
        }
      }
    }
    if (came[goal] < 0) return [first, last];
    /** @type {{x:number,z:number}[]} */
    const cells = [];
    for (let cell = goal; cell >= 0; cell = came[cell]) cells.push({ x: x0 + (cell % nx + 0.5) * CELL, z: z0 + (Math.floor(cell / nx) + 0.5) * CELL });
    cells.reverse();
    const way = [first];
    let i = 0;
    while (i < cells.length - 1) {
      let far = i + 1;
      for (let k = cells.length - 1; k > far; k--) if (clear(cells[i], cells[k])) { far = k; break; }
      way.push(cells[far]); i = far;
    }
    way[way.length - 1] = last;
    return way;
  }

  /** The closest cell a person fits in. */
  function nearest(/** @type {number[]} */ [i, j]) {
    for (let ring = 0; ring < 9; ring++) {
      let found = -1, least = Infinity;
      for (let b = Math.max(0, j - ring); b <= Math.min(nz - 1, j + ring); b++) {
        for (let a = Math.max(0, i - ring); a <= Math.min(nx - 1, i + ring); a++) {
          const away = Math.hypot(a - i, b - j);
          if (cost[at(a, b)] !== Infinity && away < least) { least = away; found = at(a, b); }
        }
      }
      if (found >= 0) return found;
    }
    return -1;
  }

  return {
    find,
    /** Whether a person fits there. @param {number} x @param {number} z */
    open(x, z) { const [i, j] = cellOf({ x, z }); return cost[at(i, j)] !== Infinity; },
  };
}

/**
 * Rounds the corners of a way and measures it.
 * @param {{x:number,z:number}[]} way
 * @param {number} [round]
 */
export function smoothWay(way, round = 0.34) {
  /** @type {{x:number,z:number}[]} */
  const points = [way[0]];
  for (let i = 1; i < way.length - 1; i++) {
    const a = way[i - 1], b = way[i], c = way[i + 1];
    const ab = Math.hypot(b.x - a.x, b.z - a.z), bc = Math.hypot(c.x - b.x, c.z - b.z);
    const r = Math.min(round, ab * 0.48, bc * 0.48);
    const p = { x: b.x + (a.x - b.x) / ab * r, z: b.z + (a.z - b.z) / ab * r }, q = { x: b.x + (c.x - b.x) / bc * r, z: b.z + (c.z - b.z) / bc * r };
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, u = 1 - t;
      points.push({ x: u * u * p.x + 2 * u * t * b.x + t * t * q.x, z: u * u * p.z + 2 * u * t * b.z + t * t * q.z });
    }
  }
  points.push(way[way.length - 1]);
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  const total = lengths[lengths.length - 1];
  return {
    total,
    /** Place and heading after walking `far` metres. */
    at(/** @type {number} */ far) {
      const s = Math.min(total, Math.max(0, far));
      let i = 1;
      while (i < lengths.length - 1 && lengths[i] < s) i++;
      const a = points[i - 1], b = points[i], k = (s - lengths[i - 1]) / Math.max(1e-6, lengths[i] - lengths[i - 1]);
      return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, turn: Math.atan2(b.x - a.x, b.z - a.z) };
    },
  };
}
