// @ts-check

/** Name tags over the heads. HTML keeps them sharp at any zoom; the team list beside the office carries the same words for screen readers. */

import { setTrustedHTML } from '../../app/trusted-types.js';
import { DOINGS, words } from './doing.js';

/** How long somebody's words stay over their head. */
const SPOKEN_MS = 9000;
const GAP = 4;
/** How close a tag comes to the edge of the office, and its point to the tag's own corner. */
const EDGE = 6, CORNER = 14;

/**
 * @typedef {{id:string,name:string,doing:import('./actor.js').Doing,about?:string}} Tagged
 * @typedef {{box:HTMLElement,icon:HTMLElement,name:HTMLElement,line:HTMLElement,said:HTMLElement,doing:string,wide:number,high:number,lift:number,x:number,y:number,tail:number,shown:boolean,quiet:ReturnType<typeof setTimeout>|undefined}} Tag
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
    return { box, icon, name, line, said, doing: '', wide: 0, high: 0, lift: 0, x: 0, y: 0, tail: 0, shown: false, quiet: undefined };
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
        tag.name.textContent = person.name; tag.line.textContent = words(person.doing, person.about);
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
     * Follows the heads. The person closest to the viewer keeps their place and
     * the tags behind move up, slowly, so they never cover each other. At the
     * edge of the office a tag stays inside while its point follows the head.
     * @param {{id:string,x:number,y:number,visible:boolean}[]} heads
     * @param {number} width of the office on the page
     * @param {number} [pace] how much of the way a tag moves up in this frame
     */
    follow(heads, width, pace = 0.16) {
      /** @type {Tag[]} */
      const placed = [];
      for (const head of heads.sort((a, b) => b.y - a.y)) {
        const tag = tags.get(head.id);
        if (!tag) continue;
        if (tag.shown !== head.visible) { tag.shown = head.visible; tag.box.hidden = !head.visible; if (head.visible) tag.lift = 0; }
        if (!head.visible) continue;
        const half = tag.wide / 2, slide = Math.max(0, half - CORNER), inside = Math.max(half + EDGE, Math.min(width - half - EDGE, head.x));
        tag.x = Math.max(head.x - slide, Math.min(head.x + slide, inside)); tag.y = Math.max(head.y, tag.high + EDGE);
        let lift = 0;
        for (let turn = 0; turn < placed.length; turn++) {
          const other = placed.find(item => Math.abs(item.x - tag.x) < (item.wide + tag.wide) / 2 + GAP && tag.y - lift > item.y - item.high - GAP && tag.y - lift - tag.high < item.y + GAP);
          if (!other) break;
          lift = tag.y - (other.y - other.high - GAP - 0.5);
        }
        tag.lift += (lift - tag.lift) * pace;
        // the percentages are of the tag's own size, so new words are in place at once
        tag.box.style.transform = `translate(${tag.x.toFixed(1)}px, ${(tag.y - tag.lift).toFixed(1)}px) translate(-50%, -100%)`;
        const tail = Math.round(head.x - tag.x);
        if (tail !== tag.tail) { tag.tail = tail; tag.box.style.setProperty('--tail', `${tail}px`); }
        tag.y -= lift; placed.push(tag);
      }
    },
    dispose() { for (const tag of tags.values()) clearTimeout(tag.quiet); sizes.disconnect(); layer.remove(); },
  };
}
