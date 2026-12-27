// @ts-check

/** Name tags over the heads. HTML keeps them sharp at any zoom; the team list beside the office carries the same words for screen readers. */

import { setTrustedHTML } from '../../app/trusted-types.js';
import { DOINGS, words } from './doing.js';

/** How long somebody's words stay over their head. */
const SPOKEN_MS = 9000;
const GAP = 4;
/** How close a tag comes to the edge of the office, and its point to the tag's own corner. */
const EDGE = 6, CORNER = 14;
/** How far a tag goes around a name on the wall, in pixels. A lead sits right below one. */
const WAY = Object.freeze({ lead: 90, others: 24 });

/**
 * @typedef {{id:string,name:string,seat:number,doing:import('./actor.js').Doing,about?:string}} Tagged
 * @typedef {{x:number,y:number,wide:number,high:number}} Box something on the page: the middle of its lower edge, and its size
 * @typedef {{box:HTMLElement,icon:HTMLElement,name:HTMLElement,line:HTMLElement,said:HTMLElement,doing:string,wide:number,high:number,way:number,aside:number,lift:number,tail:number,shown:boolean,quiet:ReturnType<typeof setTimeout>|undefined}} Tag
 */

/**
 * @param {HTMLElement} container
 * @param {{onPick:(id:string) => void}} options
 */
export function createTags(container, { onPick }) {
  const layer = document.createElement('div');
  layer.className = 'office-tags'; layer.setAttribute('aria-hidden', 'true');
  container.append(layer);
  /** @type {Map<string, Tag>} */
  const tags = new Map();
  const span = (/** @type {string} */ name) => { const element = document.createElement('span'); element.className = name; return element; };
  // the size is read only when the words change, never while the tag follows its person
  const sizes = new ResizeObserver(entries => {
    for (const { target } of entries) for (const tag of tags.values()) if (tag.box === target) { tag.wide = tag.box.offsetWidth; tag.high = tag.box.offsetHeight; }
  });

  /** @param {string} id @returns {Tag} */
  function make(id) {
    const box = document.createElement('div');
    box.className = 'office-tag'; box.hidden = true;
    const icon = span('office-tag-icon'), name = span('office-tag-name'), line = span('office-tag-line'), said = span('office-tag-said');
    said.hidden = true;
    box.append(icon, name, line, said); layer.append(box); sizes.observe(box);
    box.addEventListener('click', () => onPick(id));
    return { box, icon, name, line, said, doing: '', wide: 0, high: 0, way: 0, aside: 0, lift: 0, tail: 0, shown: false, quiet: undefined };
  }

  return {
    layer,
    /** @param {Tagged[]} people */
    set(people) {
      const stay = new Set(people.map(person => person.id));
      for (const [id, tag] of tags) if (!stay.has(id)) { clearTimeout(tag.quiet); sizes.unobserve(tag.box); tag.box.remove(); tags.delete(id); }
      for (const person of people) {
        const tag = tags.get(person.id) ?? make(person.id);
        tags.set(person.id, tag);
        tag.way = person.seat === 0 ? WAY.lead : WAY.others; tag.name.textContent = person.name; tag.line.textContent = words(person.doing, person.about);
        if (tag.doing !== person.doing) { tag.doing = person.doing; tag.box.dataset.tone = DOINGS[person.doing].tone; setTrustedHTML(tag.icon, DOINGS[person.doing].icon); }
      }
    },
    /** Shows somebody's words for a while. @param {string} id @param {string} text */
    say(id, text) {
      const tag = tags.get(id);
      if (!tag) return;
      clearTimeout(tag.quiet);
      tag.said.textContent = text; tag.said.hidden = !text; tag.box.classList.toggle('speaking', text !== '');
      if (text) tag.quiet = setTimeout(() => { tag.said.hidden = true; tag.box.classList.remove('speaking'); }, SPOKEN_MS);
    },
    /** Marks the person whose details are open. @param {string|null} id */
    pick(id) { for (const [own, tag] of tags) tag.box.classList.toggle('picked', own === id); },
    /** How much a tag says: only the icon, the name too, or also what the work is about. @param {'icon'|'name'|'all'} size */
    setSize(size) { layer.dataset.size = size; },
    /**
     * Follows the heads. The person closest to the viewer keeps their place; the
     * tags behind move aside or up, slowly, so they never cover each other or a
     * name on the wall. A tag stays inside the office, and its point stays over
     * the head.
     * @param {{id:string,x:number,y:number,visible:boolean}[]} heads
     * @param {number} width of the office on the page
     * @param {number} [pace] how much of the way a tag moves in this frame
     * @param {Box[]} [signs] the names on the walls
     */
    follow(heads, width, pace = 0.16, signs = []) {
      /** @type {Box[]} */
      const placed = [];
      for (const head of heads.sort((a, b) => b.y - a.y)) {
        const tag = tags.get(head.id);
        if (!tag) continue;
        if (tag.shown !== head.visible) { tag.shown = head.visible; tag.box.hidden = !head.visible; if (head.visible) tag.aside = tag.lift = 0; }
        if (!head.visible) continue;
        const half = tag.wide / 2, slide = Math.max(0, half - CORNER), highest = tag.high + EDGE, low = Math.max(head.y, highest);
        const within = (/** @type {number} */ x) => Math.max(head.x - slide, Math.min(head.x + slide, Math.max(half + EDGE, Math.min(width - half - EDGE, x))));
        const near = (/** @type {Box} */ item) => Math.abs(item.x - head.x) < (item.wide + tag.wide) / 2 + GAP + slide && item.y - item.high - GAP < low;
        // words said aloud are gone in a moment, so they may cover a name
        const straight = within(head.x), place = findPlace(tag, straight, low, within, placed.filter(near), tag.said.hidden ? signs.filter(near) : []);
        // where the office ends a tag rather covers another one than leave
        const y = Math.max(place.y, highest);
        tag.aside += (place.x - straight - tag.aside) * pace; tag.lift += (low - y - tag.lift) * pace;
        // the percentages are of the tag's own size, so new words are in place at once
        const middle = within(straight + tag.aside);
        tag.box.style.transform = `translate(${middle.toFixed(1)}px, ${(low - tag.lift).toFixed(1)}px) translate(-50%, -100%)`;
        const tail = Math.round(head.x - middle);
        if (tail !== tag.tail) { tag.tail = tail; tag.box.style.setProperty('--tail', `${tail}px`); }
        placed.push({ x: place.x, y, wide: tag.wide, high: tag.high });
      }
    },
    dispose() { for (const tag of tags.values()) clearTimeout(tag.quiet); sizes.disconnect(); layer.remove(); },
  };
}

/**
 * A free place for a tag: right over the head, or else aside or up, whichever is
 * the shorter way. It covers a name on the wall when the way around that is too long.
 * @param {Tag} tag
 * @param {number} straight its middle over the head
 * @param {number} low the lowest it can be
 * @param {(x:number) => number} within brings its middle to where it still points at the head
 * @param {Box[]} others the tags that are there @param {Box[]} names
 */
function findPlace(tag, straight, low, within, others, names) {
  const apart = (/** @type {Box} */ item) => (item.wide + tag.wide) / 2 + GAP;
  const touching = (/** @type {Box[]} */ items, /** @type {number} */ x, /** @type {number} */ y) => items.find(item => Math.abs(item.x - x) < apart(item) && y > item.y - item.high - GAP && y - tag.high < item.y + GAP);
  const lowest = (/** @type {Box[]} */ items, /** @type {number} */ x) => {
    let y = low;
    for (let turn = 0; turn < items.length; turn++) { const item = touching(items, x, y); if (!item) break; y = item.y - item.high - GAP - 0.5; }
    return y;
  };
  const all = [...others, ...names], best = { x: straight, y: low, way: Infinity };
  const consider = (/** @type {number} */ x) => {
    const over = lowest(others, x), aside = Math.abs(x - straight) * 0.4;
    for (const [y, more] of [[over, touching(names, x, over) ? tag.way : 0], [lowest(all, x), 0]]) if (low - y + aside + more < best.way) Object.assign(best, { x, y, way: low - y + aside + more });
  };
  consider(straight);
  if (best.way > 0) for (const item of all) for (const side of [-1, 1]) consider(within(item.x + side * (apart(item) + 0.5)));
  return best;
}
