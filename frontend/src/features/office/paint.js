// @ts-check

/** Everything in the office that is drawn rather than modelled: the floor, the sky, the name sign, the task wall and the screens. */

import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace } from '../../../vendor/three/three.module.js';

export const FACE = 'Onest, "Segoe UI", system-ui, sans-serif';

/** @param {number} seed */
function dice(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * @param {number} width
 * @param {number} height
 * @returns {[HTMLCanvasElement, CanvasRenderingContext2D]}
 */
export function sheet(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return [canvas, /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'))];
}

/** @param {HTMLCanvasElement} canvas */
export function texture(canvas, sharp = 8) {
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace; map.anisotropy = sharp; map.minFilter = LinearMipmapLinearFilter; map.magFilter = LinearFilter;
  return map;
}

const rgb = (/** @type {string} */ hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
export const blend = (/** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ k) => {
  const x = rgb(a), y = rgb(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
};
/** A quiet tint of a colour for a large surface: its hue, with a set lightness and at most the given strength. */
export function tint(/** @type {string} */ hex, /** @type {number} */ light, /** @type {number} */ strength) {
  const [r, g, b] = rgb(hex).map(v => v / 255), high = Math.max(r, g, b), low = Math.min(r, g, b), span = high - low;
  const hue = span === 0 ? 0 : (high === r ? ((g - b) / span + 6) % 6 : high === g ? (b - r) / span + 2 : (r - g) / span + 4) * 60;
  const own = span === 0 ? 0 : span / (1 - Math.abs(high + low - 1)), reach = Math.min(own, strength) * Math.min(light, 1 - light);
  const part = (/** @type {number} */ n) => { const k = (n + hue / 30) % 12; return Math.round((light - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, '0'); };
  return `#${part(0)}${part(8)}${part(4)}`;
}
/** Light text on dark colours and dark on light ones. */
export const onColor = (/** @type {string} */ hex) => { const [r, g, b] = rgb(hex); return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1f2329' : '#ffffff'; };

/** Oak boards, 2.4 m square, that repeat without a seam. */
export function planks() {
  const size = 1024, rows = 16, [canvas, g] = sheet(size, size), roll = dice(4), high = size / rows;
  for (let row = 0; row < rows; row++) {
    const shift = [0, 0.37, 0.71, 0.18][row % 4] * size;
    for (let k = 0; k < 2; k++) {
      const x = (shift + k * size / 2) % size, tone = roll();
      for (const at of [x, x - size]) {
        g.save(); g.beginPath(); g.rect(at, row * high, size / 2, high); g.clip();
        g.fillStyle = blend('#dfccb0', '#cfb795', tone); g.fillRect(at, row * high, size / 2, high);
        const grain = dice(row * 7 + k);
        for (let line = 0; line < 15; line++) {
          const y = (row + grain()) * high, bend = (grain() - 0.5) * 10;
          g.strokeStyle = `rgba(${grain() > 0.45 ? '120,84,48' : '255,240,214'},${0.05 + grain() * 0.09})`; g.lineWidth = 0.6 + grain() * 1.8;
          g.beginPath(); g.moveTo(at, y); g.bezierCurveTo(at + 170, y + bend, at + 340, y - bend, at + 512, y + bend * 0.4); g.stroke();
        }
        g.fillStyle = 'rgba(84,56,30,0.34)'; g.fillRect(at, row * high, 1.6, high); g.fillRect(at, row * high, size / 2, 1.4);
        g.fillStyle = 'rgba(255,246,228,0.16)'; g.fillRect(at + 1.6, row * high + 1.4, size / 2, 1.2);
        g.restore();
      }
    }
  }
  const map = texture(canvas);
  map.wrapS = map.wrapT = RepeatWrapping;
  return map;
}

/** Kitchen tiles, 1.2 m square, in two quiet tones. */
export function tiles() {
  const size = 512, n = 4, [canvas, g] = sheet(size, size), roll = dice(9), step = size / n;
  g.fillStyle = '#c9c4ba'; g.fillRect(0, 0, size, size);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    g.fillStyle = blend((i + j) % 2 ? '#f1ede4' : '#d5dcd8', '#ffffff', roll() * 0.18); g.beginPath(); g.roundRect(i * step + 1.5, j * step + 1.5, step - 3, step - 3, 5); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(i * step + 6, j * step + 3, step - 12, 2);
  }
  const map = texture(canvas); map.wrapS = map.wrapT = RepeatWrapping;
  return map;
}

/** The short threads of a carpet, 0.8 m square, for a colour to be laid over. */
export function weave() {
  const size = 256, [canvas, g] = sheet(size, size), roll = dice(21);
  g.fillStyle = '#f2f2f2'; g.fillRect(0, 0, size, size);
  for (let i = 0; i < 5200; i++) { const x = roll() * size, y = roll() * size, tone = Math.round(214 + roll() * 41); g.fillStyle = `rgba(${tone},${tone},${tone},0.75)`; g.fillRect(x, y, 1 + roll() * 2.4, 1 + roll()); }
  const map = texture(canvas, 4); map.wrapS = map.wrapT = RepeatWrapping;
  return map;
}

/** The ceiling from below, 2.4 m square: plates and one flat light. */
export function panels(/** @type {boolean} */ night) {
  const size = 512, [canvas, g] = sheet(size, size), half = size / 2;
  g.fillStyle = night ? '#5b5a63' : '#e9e6df'; g.fillRect(0, 0, size, size); g.strokeStyle = night ? '#484750' : '#cdc9c0'; g.lineWidth = 4;
  for (const [x, y] of [[0, 0], [half, 0], [0, half], [half, half]]) g.strokeRect(x, y, half, half);
  g.save(); g.shadowColor = night ? '#ffdca6' : '#ffffff'; g.shadowBlur = night ? 70 : 26; g.fillStyle = night ? '#fff0d6' : '#ffffff'; g.beginPath(); g.roundRect(half * 0.12, half * 0.30, half * 0.76, half * 0.40, 10); g.fill(); g.restore();
  const map = texture(canvas, 4); map.wrapS = map.wrapT = RepeatWrapping;
  return map;
}

/** Glass: hardly there, with a few slanted bands of light. */
export function glassSheen() {
  const size = 512, [canvas, g] = sheet(size, size);
  g.fillStyle = 'rgba(226,240,244,0.13)'; g.fillRect(0, 0, size, size);
  for (const [at, wide, light] of [[0.10, 0.16, 0.13], [0.31, 0.05, 0.10], [0.62, 0.22, 0.10], [0.90, 0.04, 0.12]]) {
    for (const x of [at, at - 1, at + 1]) {
      g.fillStyle = `rgba(255,255,255,${light})`; g.beginPath(); g.moveTo(x * size, size); g.lineTo((x + wide) * size, size); g.lineTo((x + wide + 0.42) * size, 0); g.lineTo((x + 0.42) * size, 0); g.fill();
    }
  }
  const map = texture(canvas, 2); map.wrapS = map.wrapT = RepeatWrapping;
  return map;
}

/** Small dark plates with the names of rooms, one under the other. `sizes` tells how many times wider than high each one is. */
export function signs(/** @type {string[]} */ names) {
  const high = 128, wide = high * 8, [canvas, g] = sheet(wide, high * names.length), size = 58;
  g.font = `600 ${size}px ${FACE}`; g.textBaseline = 'middle';
  const sizes = names.map((name, i) => {
    const text = lines(g, name, wide - 110, 1)[0], long = Math.min(wide, Math.ceil(g.measureText(text).width) + 92);
    g.fillStyle = '#2a2f38'; g.beginPath(); g.roundRect(2, i * high + 14, long - 4, high - 28, 26); g.fill();
    g.fillStyle = '#ffffff'; g.fillText(text, 46, i * high + high / 2 + 3);
    return long / high;
  });
  return { canvas, sizes };
}

/** What the windows look out on. One picture covers all of them, so the view runs on from one to the next. */
export function sky(/** @type {boolean} */ night) {
  const w = 1024, h = 512, [canvas, g] = sheet(w, h), roll = dice(12);
  const air = g.createLinearGradient(0, 0, 0, h);
  for (const [at, color] of /** @type {[number,string][]} */ (night ? [[0, '#0e1730'], [0.55, '#22335c'], [1, '#4a5580']] : [[0, '#8fc3ee'], [0.6, '#cfe7f8'], [1, '#fdf3e2']])) air.addColorStop(at, color);
  g.fillStyle = air; g.fillRect(0, 0, w, h);
  if (night) {
    for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(255,255,255,${0.2 + roll() * 0.6})`; g.beginPath(); g.arc(roll() * w, roll() * h * 0.6, 0.6 + roll() * 1.2, 0, 7); g.fill(); }
    g.fillStyle = '#f7efd8'; g.beginPath(); g.arc(w * 0.72, h * 0.22, 26, 0, 7); g.fill();
    g.fillStyle = '#14203f'; g.beginPath(); g.arc(w * 0.72 + 11, h * 0.22 - 7, 23, 0, 7); g.fill();
  } else {
    for (const [x, y, s] of [[150, 120, 1.1], [470, 70, 0.8], [760, 150, 1.25], [930, 90, 0.7]]) {
      g.fillStyle = 'rgba(255,255,255,0.88)';
      for (const [dx, dy, r] of [[-44, 8, 22], [-16, -8, 32], [22, -4, 27], [50, 10, 19]]) { g.beginPath(); g.arc(x + dx * s, y + dy * s, r * s, 0, 7); g.fill(); }
      g.fillRect(x - 60 * s, y + 8 * s, 122 * s, 21 * s);
    }
  }
  const hills = (/** @type {number} */ base, /** @type {number} */ rise, /** @type {string} */ color, /** @type {number} */ phase) => {
    g.fillStyle = color; g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x += 8) g.lineTo(x, base - rise * (0.5 + 0.5 * Math.sin(x / 118 + phase)) - rise * 0.4 * Math.sin(x / 47 + phase * 2));
    g.lineTo(w, h); g.fill();
  };
  hills(h * 0.80, 70, night ? '#1b2a50' : '#b9d6d8', 0.6);
  for (let i = 0; i < 22; i++) {
    const x = i * 48 + roll() * 20, tall = 46 + roll() * 96, wide = 26 + roll() * 22;
    g.fillStyle = night ? '#111b38' : blend('#c7d3dc', '#e6dccd', roll()); g.fillRect(x, h * 0.90 - tall, wide, tall + 60);
    for (let a = 0; a < 3; a++) for (let b = 0; b < tall / 15; b++) {
      if (roll() < (night ? 0.5 : 0.8)) { g.fillStyle = night ? 'rgba(255,205,120,0.85)' : 'rgba(120,150,176,0.42)'; g.fillRect(x + 5 + a * wide / 3.3, h * 0.90 - tall + 8 + b * 14, 4, 6); }
    }
  }
  hills(h * 0.96, 40, night ? '#0c1530' : '#8fbf95', 2.1);
  return texture(canvas, 2);
}

/** Cuts words into at most `most` lines that fit. */
export function lines(/** @type {CanvasRenderingContext2D} */ g, /** @type {string} */ words, /** @type {number} */ width, /** @type {number} */ most) {
  /** @type {string[]} */
  const out = [];
  let line = '';
  for (const word of words.trim().split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (g.measureText(next).width <= width || !line) line = next; else { out.push(line); line = word; }
  }
  out.push(line);
  const short = (/** @type {string} */ text) => { let cut = text; while (cut.length > 1 && g.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1).trimEnd(); return `${cut}…`; };
  if (out.length > most) { const rest = out.slice(most - 1).join(' '); out.length = most - 1; out.push(short(rest)); }
  return out.map(text => (g.measureText(text).width > width ? short(text) : text));
}

/**
 * The office's name for the wall: the logo and raised letters, and the light behind them.
 * @param {{name:string,logo:CanvasImageSource|null,accent:string,width:number,height:number}} sign size in metres
 */
export function nameSign({ name, logo, accent, width, height }) {
  const scale = 560, w = Math.round(width * scale), h = Math.round(height * scale);
  const [face, g] = sheet(w, h), side = 0.22 * scale;
  const tile = 0.64 * scale, gap = 0.19 * scale, room = w - side * 2 - tile - gap;
  const font = (/** @type {number} */ size) => { g.font = `650 ${size}px ${FACE}`; g.letterSpacing = `${(-0.012 * size).toFixed(2)}px`; };
  let size = 0.47 * scale, rows = [name];
  font(size);
  const one = g.measureText(name).width;
  if (one > room) {
    size = Math.max(0.30 * scale, size * room / one); font(size);
    if (g.measureText(name).width > room) { size = 0.27 * scale; font(size); rows = lines(g, name, room, 2); }
  }
  const wide = Math.max(...rows.map(row => g.measureText(row).width)), x = (w - tile - gap - wide) / 2, middle = h / 2;
  mark(g, logo, name, accent, x, middle - tile / 2, tile);
  font(size); g.fillStyle = '#fffaf0'; g.textBaseline = 'alphabetic';
  const drop = size * 1.12;
  rows.forEach((row, i) => g.fillText(row, x + tile + gap, middle + size * 0.355 + (i - (rows.length - 1) / 2) * drop));

  const [glow, l] = sheet(Math.round(w / 2), Math.round(h / 2));
  l.filter = `blur(${Math.round(0.030 * scale)}px)`; l.drawImage(face, 0, 0, glow.width, glow.height);
  l.filter = `blur(${Math.round(0.075 * scale)}px)`; l.globalAlpha = 0.8; l.drawImage(face, 0, 0, glow.width, glow.height);
  l.filter = 'none'; l.globalAlpha = 1; l.globalCompositeOperation = 'source-in'; l.fillStyle = '#ffd9a0'; l.fillRect(0, 0, glow.width, glow.height);
  return { face, glow };
}

/** A project's logo on a rounded tile, or its first letter when it has none. */
export function mark(/** @type {CanvasRenderingContext2D} */ g, /** @type {CanvasImageSource|null} */ logo, /** @type {string} */ name, /** @type {string} */ accent, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ size) {
  g.save();
  g.beginPath(); g.roundRect(x, y, size, size, size * 0.235); g.clip();
  if (logo) {
    const w = /** @type {any} */ (logo).naturalWidth || /** @type {any} */ (logo).width, h = /** @type {any} */ (logo).naturalHeight || /** @type {any} */ (logo).height, k = Math.max(size / w, size / h);
    g.fillStyle = '#ffffff'; g.fillRect(x, y, size, size);
    g.drawImage(logo, x + (size - w * k) / 2, y + (size - h * k) / 2, w * k, h * k);
  } else {
    const shade = g.createLinearGradient(x, y, x, y + size);
    shade.addColorStop(0, blend(accent, '#ffffff', 0.12)); shade.addColorStop(1, blend(accent, '#000000', 0.10));
    g.fillStyle = shade; g.fillRect(x, y, size, size);
    g.fillStyle = onColor(accent); g.font = `700 ${size * 0.58}px ${FACE}`; g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.letterSpacing = '0px';
    g.fillText(([...name.trim()][0] ?? '').toUpperCase(), x + size / 2, y + size * 0.708);
  }
  g.restore();
}

/**
 * @typedef {{id:string,ref:string,title:string,color:string,initials:string}} WallCard
 * @typedef {{title:string,color:string,count:number,cards:WallCard[]}} WallColumn
 */

/** Draws the task wall again; the canvas stays the same one. */
export function taskWall(/** @type {CanvasRenderingContext2D} */ g, /** @type {WallColumn[]} */ columns) {
  const { width: w, height: h } = g.canvas, wide = w / columns.length, pad = 18;
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#f7f4ed'; g.fillRect(0, 0, w, h);
  g.letterSpacing = '0px'; g.textBaseline = 'middle';
  columns.forEach((column, c) => {
    const x = c * wide;
    g.fillStyle = blend(column.color, '#f7f4ed', 0.90); g.beginPath(); g.roundRect(x + pad * 0.6, 14, wide - pad * 1.2, h - 28, 26); g.fill();
    g.fillStyle = column.color; g.beginPath(); g.arc(x + pad + 30, 62, 11, 0, 7); g.fill();
    g.fillStyle = '#2b2f36'; g.font = `650 38px ${FACE}`; g.textAlign = 'left'; g.fillText(column.title, x + pad + 54, 64);
    g.fillStyle = '#80858d'; g.font = `600 34px ${FACE}`; g.textAlign = 'right'; g.fillText(String(column.count), x + wide - pad - 26, 64);
    const most = Math.floor((h - 128) / 158);
    column.cards.slice(0, most).forEach((card, i) => {
      const y = 108 + i * 158, high = 142, left = x + pad * 0.6 + 14, across = wide - pad * 1.2 - 28;
      g.save(); g.shadowColor = 'rgba(52,44,30,0.20)'; g.shadowBlur = 14; g.shadowOffsetY = 5; g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(left, y, across, high, 16); g.fill(); g.restore();
      g.fillStyle = card.color; g.beginPath(); g.roundRect(left, y, 12, high, [16, 0, 0, 16]); g.fill();
      g.fillStyle = '#23272e'; g.font = `600 37px ${FACE}`; g.textAlign = 'left';
      const rows = lines(g, card.title, across - 118, 2);
      rows.forEach((row, k) => g.fillText(row, left + 32, y + high / 2 + (k - (rows.length - 1) / 2) * 46 + 2));
      if (card.initials) {
        g.fillStyle = card.color; g.beginPath(); g.arc(left + across - 46, y + high / 2, 29, 0, 7); g.fill();
        g.fillStyle = onColor(card.color); g.font = `700 26px ${FACE}`; g.textAlign = 'center'; g.fillText(card.initials, left + across - 46, y + high / 2 + 2);
      }
    });
    if (column.cards.length > most) { g.fillStyle = '#80858d'; g.font = `600 30px ${FACE}`; g.textAlign = 'center'; g.fillText(`+${column.cards.length - most}`, x + wide / 2, h - 36); }
  });
}

/** What a screen can show, in the order of the sheet's tiles. */
export const SCREENS = Object.freeze(['idle', 'code', 'terminal', 'browser', 'reading', 'design', 'checks', 'chat', 'board', 'race', 'space', 'graph']);
export const SCREEN_GRID = 4;

/** All screens on one sheet; every tile runs on from its bottom to its top, so it can scroll. */
export function screens(/** @type {string} */ accent, /** @type {CanvasImageSource|null} */ logo, /** @type {string} */ name) {
  const tw = 512, th = 288, [canvas, g] = sheet(tw * SCREEN_GRID, th * SCREEN_GRID);
  /** @type {Record<string, (roll:() => number) => void>} */
  const draw = {
    idle() {
      const back = g.createLinearGradient(0, 0, tw, th); back.addColorStop(0, blend(accent, '#0f1420', 0.35)); back.addColorStop(1, blend(accent, '#0f1420', 0.72));
      g.fillStyle = back; g.fillRect(0, 0, tw, th); mark(g, logo, name, accent, tw / 2 - 46, th / 2 - 46, 92);
    },
    code(roll) {
      g.fillStyle = '#1d2330'; g.fillRect(0, 0, tw, th); g.fillStyle = '#171c27'; g.fillRect(0, 0, 92, th);
      for (let i = 0; i < 12; i++) { g.fillStyle = i === 3 ? '#39445c' : '#2a3245'; g.beginPath(); g.roundRect(14 + (i % 3 ? 12 : 0), 10 + i * 24, 36 + roll() * 26, 9, 4); g.fill(); }
      const colors = ['#7fb4ff', '#f2b36a', '#9bd68c', '#d5a0f0', '#c9d3e6', '#7f8aa3'];
      let deep = 0;
      for (let i = 0; i < 12; i++) {
        let x = 116 + deep * 22; const n = 1 + Math.floor(roll() * 4);
        for (let k = 0; k < n; k++) { const long = 26 + roll() * 78; if (x + long > tw - 20) break; g.fillStyle = colors[Math.floor(roll() * colors.length)]; g.beginPath(); g.roundRect(x, 8 + i * 24, long, 10, 5); g.fill(); x += long + 10; }
        deep = Math.max(0, Math.min(4, deep + (roll() > 0.5 ? 1 : -1)));
      }
    },
    terminal(roll) {
      g.fillStyle = '#12161d'; g.fillRect(0, 0, tw, th);
      for (let i = 0; i < 12; i++) {
        const ask = i % 5 === 0; g.fillStyle = ask ? '#6fd38a' : '#3f4b5e'; g.beginPath(); g.roundRect(20, 8 + i * 24, ask ? 12 : 8, 10, 4); g.fill();
        g.fillStyle = ask ? '#e8edf5' : roll() > 0.8 ? '#f2c14b' : '#8b97aa'; g.beginPath(); g.roundRect(44, 8 + i * 24, 90 + roll() * (ask ? 160 : 320), 10, 5); g.fill();
      }
    },
    browser(roll) {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, tw, th); g.fillStyle = '#e8ebf0'; g.fillRect(0, 0, tw, 30);
      ['#ee6a5f', '#f5bd4f', '#61c454'].forEach((c, i) => { g.fillStyle = c; g.beginPath(); g.arc(18 + i * 17, 15, 5, 0, 7); g.fill(); });
      g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(84, 7, 330, 16, 8); g.fill();
      g.fillStyle = blend(accent, '#ffffff', 0.80); g.beginPath(); g.roundRect(22, 48, tw - 44, 98, 12); g.fill();
      g.fillStyle = accent; g.beginPath(); g.roundRect(44, 68, 190, 15, 7); g.fill(); g.fillStyle = '#9aa3b0'; g.beginPath(); g.roundRect(44, 94, 150, 9, 4); g.fill(); g.fillStyle = accent; g.beginPath(); g.roundRect(44, 116, 74, 17, 8); g.fill();
      for (let i = 0; i < 3; i++) { g.fillStyle = '#f1f3f6'; g.beginPath(); g.roundRect(22 + i * 160, 164, 148, 104, 12); g.fill(); g.fillStyle = ['#f2b36a', '#7fc29b', '#8fb0ef'][i]; g.beginPath(); g.roundRect(34 + i * 160, 176, 124, 42, 8); g.fill(); g.fillStyle = '#b3bac5'; g.beginPath(); g.roundRect(34 + i * 160, 230, 60 + roll() * 60, 9, 4); g.fill(); }
    },
    reading(roll) {
      g.fillStyle = '#eceff3'; g.fillRect(0, 0, tw, th); g.fillStyle = '#ffffff'; g.fillRect(96, 0, 320, th);
      for (let i = 0; i < 12; i++) { const top = i % 6 === 0; g.fillStyle = top ? '#3c4452' : '#b4bcc8'; g.beginPath(); g.roundRect(124, 8 + i * 24, top ? 130 : 180 + roll() * 84, top ? 13 : 8, 4); g.fill(); }
      g.fillStyle = 'rgba(242,193,75,0.45)'; g.fillRect(120, 76, 210, 18);
    },
    design() {
      g.fillStyle = '#f3f1fa'; g.fillRect(0, 0, tw, th); g.fillStyle = '#ffffff'; g.fillRect(0, 0, 70, th); g.fillRect(tw - 104, 0, 104, th);
      for (let i = 0; i < 6; i++) { g.fillStyle = i === 1 ? '#8f7be0' : '#d6d2e6'; g.beginPath(); g.roundRect(22, 22 + i * 40, 26, 26, 7); g.fill(); }
      g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(112, 40, 118, 208, 16); g.fill(); g.beginPath(); g.roundRect(256, 40, 118, 208, 16); g.fill();
      g.fillStyle = '#8f7be0'; g.beginPath(); g.roundRect(126, 58, 90, 62, 10); g.fill(); g.fillStyle = '#f2a65a'; g.beginPath(); g.arc(315, 92, 32, 0, 7); g.fill();
      g.fillStyle = '#d6d2e6'; for (const [x, y, l] of [[126, 138, 90], [126, 156, 62], [270, 146, 90], [270, 164, 70]]) { g.beginPath(); g.roundRect(x, y, l, 9, 4); g.fill(); }
      g.strokeStyle = '#4f7fe0'; g.lineWidth = 3; g.strokeRect(250, 34, 130, 220);
      ['#8f7be0', '#f2a65a', '#6fb38a', '#4f7fe0'].forEach((c, i) => { g.fillStyle = c; g.beginPath(); g.arc(tw - 80 + (i % 2) * 40, 46 + Math.floor(i / 2) * 40, 13, 0, 7); g.fill(); });
    },
    checks(roll) {
      g.fillStyle = '#f7faf8'; g.fillRect(0, 0, tw, th);
      for (let i = 0; i < 8; i++) {
        const ok = i !== 5; g.fillStyle = ok ? '#4fae76' : '#e2a33b'; g.beginPath(); g.arc(44, 18 + i * 36, 11, 0, 7); g.fill();
        g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.beginPath(); if (ok) { g.moveTo(39, 18 + i * 36); g.lineTo(43, 22 + i * 36); g.lineTo(50, 13 + i * 36); } else { g.moveTo(44, 12 + i * 36); g.lineTo(44, 19 + i * 36); g.moveTo(44, 23 + i * 36); g.lineTo(44, 24 + i * 36); } g.stroke();
        g.fillStyle = '#b9c4be'; g.beginPath(); g.roundRect(76, 13 + i * 36, 150 + roll() * 190, 10, 5); g.fill(); g.fillStyle = '#dfe7e2'; g.beginPath(); g.roundRect(tw - 74, 13 + i * 36, 44, 10, 5); g.fill();
      }
    },
    chat(roll) {
      g.fillStyle = '#f4f6f9'; g.fillRect(0, 0, tw, th);
      for (let i = 0; i < 6; i++) { const mine = i % 2 === 1, long = 150 + roll() * 150, x = mine ? tw - 28 - long : 28; g.fillStyle = mine ? accent : '#ffffff'; g.beginPath(); g.roundRect(x, 9 + i * 48, long, 34, 14); g.fill(); g.fillStyle = mine ? 'rgba(255,255,255,0.75)' : '#c2c9d3'; g.beginPath(); g.roundRect(x + 16, 22 + i * 48, long - 50, 8, 4); g.fill(); }
    },
    board(roll) {
      g.fillStyle = '#f4f2ec'; g.fillRect(0, 0, tw, th);
      ['#9aa3b0', '#4f7fc4', '#8f7be0', '#4fae76'].forEach((c, i) => {
        g.fillStyle = '#e9e6de'; g.beginPath(); g.roundRect(14 + i * 123, 12, 114, th - 24, 10); g.fill(); g.fillStyle = c; g.beginPath(); g.roundRect(26 + i * 123, 24, 56, 9, 4); g.fill();
        for (let k = 0; k < [4, 2, 2, 3][i]; k++) { g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(22 + i * 123, 46 + k * 52, 98, 44, 7); g.fill(); g.fillStyle = c; g.fillRect(22 + i * 123, 52 + k * 52, 4, 32); g.fillStyle = '#c4c9d1'; g.beginPath(); g.roundRect(34 + i * 123, 60 + k * 52, 40 + roll() * 36, 7, 3); g.fill(); }
      });
    },
  };
  Object.assign(draw, {
    race(/** @type {() => number} */ roll) {
      // a road from above that runs on without an end
      g.fillStyle = '#6fbf73'; g.fillRect(0, 0, tw, th); g.fillStyle = '#4b505c'; g.fillRect(150, 0, 212, th);
      for (let i = 0; i < 6; i++) { g.fillStyle = i % 2 ? '#f6f4ef' : '#d8574f'; g.fillRect(140, i * 48, 10, 48); g.fillRect(362, i * 48, 10, 48); g.fillStyle = '#f2f3f5'; g.fillRect(252, i * 48 + 8, 8, 26); }
      for (let i = 0; i < 10; i++) { const x = i % 2 ? 26 + roll() * 84 : 402 + roll() * 84, y = 24 + i * 25; g.fillStyle = '#3f8f52'; g.beginPath(); g.arc(x, y, 15, 0, 7); g.fill(); g.fillStyle = '#56a866'; g.beginPath(); g.arc(x - 4, y - 4, 9, 0, 7); g.fill(); }
      for (const [x, y, c] of /** @type {[number, number, string][]} */ ([[196, 60, '#f2c14b'], [304, 148, '#4f7fc4'], [212, 214, '#e8edf5']])) { g.fillStyle = c; g.beginPath(); g.roundRect(x - 15, y - 26, 30, 52, 9); g.fill(); g.fillStyle = '#23272f'; g.fillRect(x - 10, y - 12, 20, 11); }
    },
    space(/** @type {() => number} */ roll) {
      g.fillStyle = '#0d1026'; g.fillRect(0, 0, tw, th);
      for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(255,255,255,${0.3 + roll() * 0.6})`; g.fillRect(roll() * tw, roll() * th, 3, 3); }
      for (let i = 0; i < 9; i++) { const x = 60 + (i % 3) * 170 + roll() * 60, y = 24 + Math.floor(i / 3) * 96 + roll() * 30; g.fillStyle = ['#ff6b8a', '#6fe0c8', '#ffd166'][i % 3]; for (const [a, b] of [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [3, 1], [1, 1], [2, 1], [-1, 2], [4, 2], [1, 2], [2, 2]]) g.fillRect(x + a * 9, y + b * 9, 8, 8); }
    },
    graph() {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, tw, th); mark(g, logo, name, accent, 26, 22, 44);
      g.fillStyle = '#2b2f36'; g.beginPath(); g.roundRect(86, 30, 170, 13, 6); g.fill(); g.fillStyle = '#b6bcc6'; g.beginPath(); g.roundRect(86, 52, 110, 9, 4); g.fill();
      g.strokeStyle = '#e6e8ec'; g.lineWidth = 2; for (let i = 0; i < 4; i++) { g.beginPath(); g.moveTo(30, 112 + i * 44); g.lineTo(tw - 30, 112 + i * 44); g.stroke(); }
      const high = [38, 54, 47, 76, 90, 84, 118, 136];
      high.forEach((h, i) => { g.fillStyle = i === 7 ? accent : blend(accent, '#ffffff', 0.62); g.beginPath(); g.roundRect(48 + i * 55, 246 - h, 32, h, [7, 7, 0, 0]); g.fill(); });
    },
  });
  SCREENS.forEach((kind, i) => {
    g.save(); g.translate((i % SCREEN_GRID) * tw, Math.floor(i / SCREEN_GRID) * th); g.beginPath(); g.rect(0, 0, tw, th); g.clip(); draw[kind](dice(i + 3)); g.restore();
  });
  const map = texture(canvas, 4);
  map.generateMipmaps = true;
  return map;
}
