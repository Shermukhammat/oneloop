// @ts-check

/**
 * Soft shadows where things meet the floor and the walls. Worked out once on the
 * graphics card when the furniture is placed, then it is only a picture: every
 * point of a surface looks around and counts how much of the room it can see.
 */

import {
  BufferGeometry, Color, Float32BufferAttribute, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, NearestFilter, OrthographicCamera, RedFormat, Scene, ShaderMaterial,
  Vector2, Vector3, WebGLRenderTarget,
} from '../../../vendor/three/three.module.js';

/** How far a point looks for things, and the tallest thing it knows, in metres. */
const REACH = 1.25, TALLEST = 3.2;

const distance = () => new ShaderMaterial({
  uniforms: { origin: { value: new Vector3() }, normal: { value: new Vector3() } },
  side: 2,
  vertexShader: 'varying vec3 place; void main() { vec4 p = modelMatrix * vec4(position, 1.0); place = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }',
  fragmentShader: 'varying vec3 place; uniform vec3 origin; uniform vec3 normal; void main() { gl_FragColor = vec4(dot(place - origin, normal), 0.0, 0.0, 1.0); }',
});

const look = () => new ShaderMaterial({
  uniforms: { low: { value: null }, high: { value: null }, extent: { value: new Vector2() } },
  depthTest: false, depthWrite: false,
  vertexShader: 'varying vec2 at; void main() { at = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `
    varying vec2 at; uniform sampler2D low; uniform sampler2D high; uniform vec2 extent;
    float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
    void main() {
      float turn = noise(gl_FragCoord.xy), start = noise(gl_FragCoord.yx + 17.0), dark = 0.0;
      for (int d = 0; d < 40; d++) {
        float r = sqrt((float(d) + 0.5) / 40.0), a = 2.39996323 * float(d) + turn * 6.2831853;
        vec3 way = vec3(cos(a) * r, sin(a) * r, sqrt(1.0 - r * r));
        for (int s = 0; s < 9; s++) {
          float t = ${REACH.toFixed(2)} * pow((float(s) + start) / 9.0, 1.7) + 0.004;
          vec3 p = way * t;
          vec2 uv = at + p.xy / extent;
          if (p.z > texture2D(low, uv).r && p.z < texture2D(high, uv).r) { dark += 1.0 - 0.7 * t / ${REACH.toFixed(2)}; break; }
        }
      }
      gl_FragColor = vec4(vec3(1.0 - dark / 40.0), 1.0);
    }`,
});

const soften = () => new ShaderMaterial({
  uniforms: { picture: { value: null }, step: { value: new Vector2() } },
  depthTest: false, depthWrite: false,
  vertexShader: 'varying vec2 at; void main() { at = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `
    varying vec2 at; uniform sampler2D picture; uniform vec2 step;
    void main() {
      vec4 sum = vec4(0.0); float all = 0.0;
      for (int i = -4; i <= 4; i++) { float w = exp(-float(i * i) / 9.0); sum += texture2D(picture, at + step * float(i)) * w; all += w; }
      gl_FragColor = sum / all;
    }`,
});

/**
 * @typedef {{corner:Vector3,right:Vector3,up:Vector3,width:number,height:number}} Surface
 *   `corner` is where the texture's 0, 0 goes; `right` and `up` are unit vectors in the surface.
 */

/** @param {import('../../../vendor/three/three.module.js').WebGLRenderer} renderer */
export function createBaker(renderer) {
  const measure = distance(), looking = look(), softening = soften();
  const sheet = new Mesh(new BufferGeometry().setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)), looking);
  sheet.frustumCulled = false;
  const stage = new Scene(), flat = new OrthographicCamera();
  stage.add(sheet);

  /**
   * @param {Scene} things what stands in the light's way, without the surface itself
   * @param {Surface} surface
   * @param {number} [pixels] per metre
   */
  function bake(things, surface, pixels = 56) {
    const w = Math.round(surface.width * pixels), h = Math.round(surface.height * pixels);
    const depth = { type: HalfFloatType, format: RedFormat, minFilter: NearestFilter, magFilter: NearestFilter };
    const low = new WebGLRenderTarget(w, h, depth), high = new WebGLRenderTarget(w, h, depth);
    const first = new WebGLRenderTarget(w, h, { depthBuffer: false }), last = new WebGLRenderTarget(w, h, { depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
    const normal = new Vector3().crossVectors(surface.right, surface.up);
    const middle = surface.corner.clone().addScaledVector(surface.right, surface.width / 2).addScaledVector(surface.up, surface.height / 2);
    measure.uniforms.origin.value.copy(surface.corner); measure.uniforms.normal.value.copy(normal);

    const before = { target: renderer.getRenderTarget(), color: renderer.getClearColor(new Color()), alpha: renderer.getClearAlpha(), shadow: renderer.shadowMap.enabled };
    renderer.shadowMap.enabled = false;
    things.overrideMaterial = measure;
    // from inside the surface outwards: the nearest thing above each point
    const out = new OrthographicCamera(surface.width / 2, -surface.width / 2, surface.height / 2, -surface.height / 2, 0, REACH);
    out.matrixAutoUpdate = false;
    out.matrix.makeBasis(surface.right.clone().negate(), surface.up, normal.clone().negate()).setPosition(middle.clone().addScaledVector(normal, -0.02));
    out.updateMatrixWorld(true);
    renderer.setClearColor(0x000000, 1);
    clear(low, 9); renderer.autoClear = false; renderer.render(things, out); renderer.autoClear = true;
    // and from the room back: how far that thing reaches
    const back = new OrthographicCamera(-surface.width / 2, surface.width / 2, surface.height / 2, -surface.height / 2, 0, TALLEST);
    back.matrixAutoUpdate = false;
    back.matrix.makeBasis(surface.right, surface.up, normal).setPosition(middle.clone().addScaledVector(normal, TALLEST));
    back.updateMatrixWorld(true);
    clear(high, 0); renderer.autoClear = false; renderer.render(things, back); renderer.autoClear = true;
    things.overrideMaterial = null;

    sheet.material = looking;
    looking.uniforms.low.value = low.texture; looking.uniforms.high.value = high.texture; looking.uniforms.extent.value.set(surface.width, surface.height);
    renderer.setRenderTarget(first); renderer.render(stage, flat);
    sheet.material = softening;
    const between = new WebGLRenderTarget(w, h, { depthBuffer: false });
    softening.uniforms.picture.value = first.texture; softening.uniforms.step.value.set(1 / w, 0);
    renderer.setRenderTarget(between); renderer.render(stage, flat);
    softening.uniforms.picture.value = between.texture; softening.uniforms.step.value.set(0, 1 / h);
    renderer.setRenderTarget(last); renderer.render(stage, flat);

    renderer.setRenderTarget(before.target); renderer.setClearColor(before.color, before.alpha); renderer.shadowMap.enabled = before.shadow;
    for (const target of [low, high, first, between]) target.dispose();
    return last;
  }

  /** Fills a target with one number; the clear colour can't go above 1. */
  function clear(/** @type {WebGLRenderTarget} */ target, /** @type {number} */ value) {
    const gl = /** @type {WebGL2RenderingContext} */ (renderer.getContext());
    renderer.setRenderTarget(target); renderer.clear();
    gl.clearBufferfv(gl.COLOR, 0, [value, 0, 0, 1]);
  }

  return { bake, dispose() { measure.dispose(); looking.dispose(); softening.dispose(); sheet.geometry.dispose(); } };
}
