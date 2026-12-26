// @ts-check

/** What agents can look like: the choices of the look editor, and a varied look for each new one. The page and the 3D office share it, so nothing here loads the 3D library. */

/**
 * @typedef {{skin?:string,hair?:string,hairColor?:string,top?:string,topColor?:string,trimColor?:string,legsColor?:string,shoeColor?:string,gearColor?:string,beard?:boolean,glasses?:boolean,headphones?:boolean}} Look
 * @typedef {{name:string,value:string}} Choice
 */

export const SKINS = Object.freeze(['#f3cfb3', '#eabd98', '#dba67c', '#c68c5f', '#a06b45', '#74492f']);
export const HAIR_COLORS = Object.freeze(['#211a18', '#3a261d', '#5d3c28', '#8a5a33', '#c89a5b', '#8f8b88']);
export const HAIR_COLOR_NAMES = Object.freeze(['Black', 'Dark brown', 'Brown', 'Light brown', 'Blond', 'Grey']);

/** @type {readonly Choice[]} */
export const HAIRS = Object.freeze([
  { value: 'short', name: 'Short' }, { value: 'side', name: 'Side part' }, { value: 'crop', name: 'Cropped' }, { value: 'curly', name: 'Curly' },
  { value: 'bob', name: 'Bob' }, { value: 'long', name: 'Long' }, { value: 'bun', name: 'Bun' }, { value: 'pony', name: 'Ponytail' },
  { value: 'scarf', name: 'Headscarf' }, { value: 'doppi', name: 'Doʻppi' }, { value: 'none', name: 'No hair' },
]);
/** @type {readonly Choice[]} */
export const TOPS = Object.freeze([{ value: 'tee', name: 'T-shirt' }, { value: 'hoodie', name: 'Hoodie' }, { value: 'shirt', name: 'Shirt' }, { value: 'blazer', name: 'Blazer' }]);

/** What agents are told apart by: their clothes, their desk and their mark on the task wall. The server gives new agents the first eight in turn. @type {readonly Choice[]} */
export const COLORS = Object.freeze([
  { value: '#4f8fe0', name: 'Blue' }, { value: '#8f7be0', name: 'Violet' }, { value: '#3f9e78', name: 'Green' }, { value: '#e2a33b', name: 'Amber' }, { value: '#d8574f', name: 'Red' },
  { value: '#c2608f', name: 'Pink' }, { value: '#3f8fae', name: 'Teal' }, { value: '#7f8b3f', name: 'Olive' }, { value: '#a8744a', name: 'Brown' }, { value: '#5f6b7d', name: 'Slate' },
]);
/** What an office's own colour can be, beside any other. @type {readonly Choice[]} */
export const ACCENTS = Object.freeze([
  { value: '#4c8f7a', name: 'Green' }, { value: '#3f7fc4', name: 'Blue' }, { value: '#6a62c9', name: 'Violet' }, { value: '#b9527f', name: 'Pink' }, { value: '#c8553d', name: 'Red' },
  { value: '#c98a2b', name: 'Amber' }, { value: '#2f8f9d', name: 'Teal' }, { value: '#4a5568', name: 'Slate' },
]);

/** Looks for new agents, each unlike the one before. @type {readonly Look[]} */
const LOOKS = Object.freeze([
  { skin: SKINS[1], hair: 'side', hairColor: HAIR_COLORS[1], top: 'shirt' }, { skin: SKINS[2], hair: 'bob', hairColor: HAIR_COLORS[0], top: 'hoodie' },
  { skin: SKINS[4], hair: 'crop', hairColor: HAIR_COLORS[0], top: 'tee', beard: true }, { skin: SKINS[0], hair: 'pony', hairColor: HAIR_COLORS[3], top: 'tee', glasses: true },
  { skin: SKINS[3], hair: 'curly', hairColor: HAIR_COLORS[0], top: 'hoodie' }, { skin: SKINS[1], hair: 'scarf', hairColor: HAIR_COLORS[0], top: 'shirt' },
  { skin: SKINS[0], hair: 'short', hairColor: HAIR_COLORS[4], top: 'hoodie', glasses: true }, { skin: SKINS[5], hair: 'bun', hairColor: HAIR_COLORS[0], top: 'blazer' },
  { skin: SKINS[2], hair: 'doppi', hairColor: HAIR_COLORS[0], top: 'shirt' }, { skin: SKINS[1], hair: 'long', hairColor: HAIR_COLORS[2], top: 'tee' },
  { skin: SKINS[3], hair: 'none', hairColor: HAIR_COLORS[0], top: 'tee', beard: true }, { skin: SKINS[2], hair: 'short', hairColor: HAIR_COLORS[0], top: 'hoodie', headphones: true },
]);
/** Hair that a beard goes with. */
const BEARDED = Object.freeze(['short', 'side', 'crop', 'curly', 'doppi', 'none']);

/** The look and the colour of an agent who comes after `count` others. @param {number} count */
export const newLook = (count) => ({ look: { ...LOOKS[count % LOOKS.length] }, color: COLORS[count % 8].value });

/** Another look, by chance. @param {() => number} [random] @returns {Look} */
export function anyLook(random = Math.random) {
  const one = (/** @type {readonly any[]} */ list) => list[Math.floor(random() * list.length)], hair = one(HAIRS).value;
  return {
    skin: one(SKINS), hair, hairColor: one(HAIR_COLORS), top: one(TOPS).value,
    ...(BEARDED.includes(hair) && random() < 0.35 ? { beard: true } : {}), ...(random() < 0.3 ? { glasses: true } : {}), ...(random() < 0.2 ? { headphones: true } : {}),
  };
}

/** An agent as the office draws them: whoever has no look yet gets one of their own, always the same, and their clothes have their colour. @param {{id:string,color:string,look?:Look|null}} agent @returns {Look} */
export function lookOf({ id, color, look }) {
  const own = look && Object.keys(look).length ? look : LOOKS[[...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % LOOKS.length];
  return { topColor: color, ...own };
}

/** The letter that stands for a project or a team without a logo. @param {string} name */
export const letter = name => ([...name.trim()][0] ?? '').toUpperCase();
/** One or two letters that stand for a person's name. @param {string} name */
export function initials(name) {
  const words = name.trim().split(/\s+/);
  return letter(words[0]) + (words.length > 1 ? letter(words[words.length - 1]) : '');
}

/** Text that reads well on a colour: light on dark ones and dark on light ones. @param {string} hex such as `#4f8fe0` */
export function onColor(hex) {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1f2329' : '#ffffff';
}
