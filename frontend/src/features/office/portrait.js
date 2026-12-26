// @ts-check

/** One person on a small stage, so that somebody who dresses an agent sees them. A drag turns them around. */

import { DirectionalLight, HemisphereLight, LoopOnce, LoopRepeat, NeutralToneMapping, PerspectiveCamera, Scene, WebGLRenderer } from './three.js';
import { loadModel } from './glb.js';
import { createPerson } from './people.js';

const FRAME = 1 / 30;

/**
 * @param {HTMLElement} container
 * @param {{models:string,look:import('./looks.js').Look,calm?:boolean}} options `calm` holds the person still
 */
export async function createPortrait(container, { models, look, calm = false }) {
  const people = await loadModel(`${models}/people.glb`);
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' }), canvas = renderer.domElement;
  renderer.toneMapping = NeutralToneMapping; renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new Scene(), camera = new PerspectiveCamera(20, 1, 0.5, 12), air = new HemisphereLight('#f7f9ff', '#c9b8a4', 2.1), sun = new DirectionalLight('#fff1de', 2.3);
  sun.position.set(1.6, 3.2, 2.6); scene.add(air, sun);
  /** @type {ReturnType<typeof createPerson>} */
  let person;
  let turn = 0.32, running = 0, last = 0, owed = 0, blink = 2.5, waved = false;

  /** Shows the person with this look. They wave when they first come. @param {import('./looks.js').Look} next */
  function set(next) {
    const old = person;
    person = createPerson(people, next);
    person.mesh.frustumCulled = false; person.setSolid(1); scene.add(person.group);
    /** @type {any} */ (person.actions.get('stand')).setLoop(LoopRepeat, Infinity).play();
    if (!calm && !waved) {
      const stand = /** @type {any} */ (person.actions.get('stand')), wave = /** @type {any} */ (person.actions.get('wave'));
      wave.setLoop(LoopOnce, 1).play(); wave.clampWhenFinished = true; stand.setEffectiveWeight(0);
      person.mixer.addEventListener('finished', () => { stand.setEffectiveWeight(1); wave.crossFadeTo(stand, 0.35, false); });
      waved = true;
    }
    if (old) { scene.remove(old.group); old.dispose(); }
    draw(0);
  }
  function draw(/** @type {number} */ dt) {
    person.group.rotation.y = turn; person.mixer.update(dt);
    blink -= dt; if (blink < -0.12) blink = 2 + Math.random() * 3;
    person.setFace(blink < 0 ? 0 : 1, 0, 0);
    renderer.render(scene, camera);
  }
  function tick(/** @type {number} */ now) {
    running = requestAnimationFrame(tick);
    owed += Math.min(0.2, (now - last) / 1000); last = now;
    if (owed >= FRAME * 0.9) { draw(owed); owed = 0; }
  }
  function resize() {
    const width = container.clientWidth, height = container.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height); camera.aspect = width / height;
    // the whole person, and a little air above the head
    camera.position.set(0, 1.06, 5.1 * Math.max(1, 0.62 / camera.aspect)); camera.lookAt(0, 0.86, 0); camera.updateProjectionMatrix();
    if (person) draw(0);
  }

  const listeners = new AbortController(), { signal } = listeners;
  let at = /** @type {number|null} */ (null);
  canvas.addEventListener('pointerdown', event => { at = event.clientX; canvas.setPointerCapture(event.pointerId); }, { signal });
  canvas.addEventListener('pointermove', event => { if (at === null) return; turn += (event.clientX - at) * 0.011; at = event.clientX; if (calm) draw(0); }, { signal });
  for (const type of /** @type {const} */ (['pointerup', 'pointercancel'])) canvas.addEventListener(type, () => { at = null; }, { signal });
  const watcher = new ResizeObserver(resize);
  watcher.observe(container); container.append(canvas); resize(); set(look);
  if (!calm) { last = performance.now(); running = requestAnimationFrame(tick); }

  return {
    set,
    dispose() { cancelAnimationFrame(running); listeners.abort(); watcher.disconnect(); person.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); },
  };
}
