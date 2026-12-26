// @ts-check

/** Dresses the office people: picks the parts of a look, paints them and joins them into one skinned mesh. */

import {
  AnimationMixer, Bone, BufferAttribute, BufferGeometry, Color, Group, Matrix3, Matrix4, MeshLambertMaterial, Object3D, Skeleton, SkinnedMesh, Sphere, Vector3,
} from '../../../vendor/three/three.module.js';

/** Region numbers that tools/office3d/people.py writes into the green channel. */
const REGIONS = Object.freeze(['skin', 'hair', 'top', 'trim', 'legs', 'shoe', 'sole', 'ink', 'white', 'lips', 'gear', 'frame']);

export const SKINS = Object.freeze(['#f3cfb3', '#eabd98', '#dba67c', '#c68c5f', '#a06b45', '#74492f']);
export const HAIR_COLORS = Object.freeze(['#211a18', '#3a261d', '#5d3c28', '#8a5a33', '#c89a5b', '#8f8b88']);
export const HAIRS = Object.freeze(['short', 'side', 'crop', 'curly', 'bob', 'long', 'bun', 'pony', 'scarf', 'doppi', 'none']);
export const TOPS = Object.freeze(['tee', 'hoodie', 'shirt', 'blazer']);

/**
 * @typedef {{skin?:string,hair?:string,hairColor?:string,top?:string,topColor?:string,trimColor?:string,legsColor?:string,shoeColor?:string,gearColor?:string,beard?:boolean,glasses?:boolean,headphones?:boolean}} Look
 */

const BASE = ['face', 'legs', 'shoes', 'soles', 'eyes', 'glints', 'brows', 'smile'];
const TOP_PARTS = Object.freeze({ tee: ['arms', 'tee', 'tee_trim'], hoodie: ['hands', 'hoodie', 'hoodie_trim'], shirt: ['hands', 'shirt', 'shirt_trim'], blazer: ['hands', 'blazer', 'blazer_trim', 'lapels'] });
const HAIR_PARTS = Object.freeze({ scarf: ['headscarf'], doppi: ['hair_crop', 'doppi', 'doppi_trim'], none: [] });

const mix = (/** @type {string} */ from, /** @type {string} */ to, /** @type {number} */ k) => new Color(from).lerp(new Color(to), k);

/** @param {Look} look */
function parts(look) {
  const hair = look.hair ?? 'short';
  return [
    ...BASE, ...(TOP_PARTS[look.top ?? 'tee'] ?? TOP_PARTS.tee), ...(HAIR_PARTS[hair] ?? [`hair_${hair}`]),
    ...(look.beard ? ['beard'] : []), ...(look.glasses ? ['glasses'] : []), ...(look.headphones ? ['headphones', 'headphone_pads'] : []),
  ];
}

/** @param {Look} look */
function palette(look) {
  const top = look.topColor ?? '#4f7fc4', blazer = look.top === 'blazer';
  const skin = look.skin ?? SKINS[1];
  return {
    skin: new Color(skin), hair: new Color(look.hairColor ?? HAIR_COLORS[0]), top: new Color(top),
    trim: look.trimColor ? new Color(look.trimColor) : blazer ? new Color('#f2eee6') : mix(top, '#ffffff', look.top === 'shirt' ? 0.42 : 0.16),
    legs: new Color(look.legsColor ?? '#3d4452'), shoe: new Color(look.shoeColor ?? '#e9e6e0'), sole: new Color('#f7f4ee'),
    ink: new Color('#1d1a1d'), white: new Color('#ffffff'), lips: mix(skin, '#7c2f2c', 0.72), gear: new Color(look.gearColor ?? '#f0ede8'), frame: new Color('#25262b'),
  };
}

/**
 * One geometry from several parts, painted with the look's colours.
 * @param {Map<string, import('./glb.js').ModelMesh>} meshes
 * @param {string[]} names
 * @param {Record<string, Color>} colors
 */
function join(meshes, names, colors) {
  const found = names.map(name => meshes.get(name)).filter(mesh => mesh !== undefined);
  let vertices = 0, indices = 0;
  for (const { geometry } of found) { vertices += geometry.attributes.position.count; indices += geometry.index?.count ?? 0; }
  const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3), color = new Float32Array(vertices * 3);
  const skinIndex = new Uint8Array(vertices * 4), skinWeight = new Float32Array(vertices * 4), index = new Uint16Array(indices);
  let v = 0, i = 0;
  for (const { geometry } of found) {
    const a = geometry.attributes, n = a.position.count, paint = a.color.array, size = a.color.itemSize;
    position.set(a.position.array, v * 3); normal.set(a.normal.array, v * 3);
    skinIndex.set(a.skinIndex.array, v * 4); skinWeight.set(a.skinWeight.array, v * 4);
    for (let k = 0; k < n; k++) {
      // shadows between body parts stay a little warmer than grey
      const tone = colors[REGIONS[Math.round(paint[k * size + 1] * 16)]] ?? colors.skin, shade = 0.42 + 0.58 * paint[k * size], warm = 0.50 + 0.50 * paint[k * size];
      color[(v + k) * 3] = tone.r * warm; color[(v + k) * 3 + 1] = tone.g * shade; color[(v + k) * 3 + 2] = tone.b * shade;
    }
    const source = /** @type {BufferAttribute} */ (geometry.index).array;
    for (let k = 0; k < source.length; k++) index[i + k] = source[k] + v;
    v += n; i += source.length;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setAttribute('color', new BufferAttribute(color, 3));
  geometry.setAttribute('skinIndex', new BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new BufferAttribute(skinWeight, 4));
  geometry.setIndex(new BufferAttribute(index, 1));
  geometry.boundingSphere = new Sphere(new Vector3(0, 0.8, 0), 1.6);
  return geometry;
}

/** The colour of the light a person is made of while they appear. */
export const BUILD_LIGHT = { value: new Color('#6fd6ff') };

/**
 * People appear and leave from the feet up, in a thin line of light with loose
 * grains around it.
 * @param {MeshLambertMaterial} material
 */
function buildable(material) {
  const solid = { value: 1 };
  material.onBeforeCompile = shader => {
    shader.uniforms.solid = solid; shader.uniforms.buildLight = BUILD_LIGHT;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
      .replace('#include <skinning_vertex>', '#include <skinning_vertex>\nvPlace = transformed;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vPlace; uniform float solid; uniform vec3 buildLight;
      float grain(vec3 p) { p = fract(floor(p * 74.0) * vec3(0.1031, 0.11369, 0.13787)); p += dot(p, p.yzx + 19.19); return fract((p.x + p.y) * p.z); }`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
      float level = solid * 2.02 - 0.12 - vPlace.y, loose = grain(vPlace);
      if (solid < 1.0 && level < loose * 0.24 - 0.12) discard;`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
      if (solid < 1.0) gl_FragColor.rgb = mix(gl_FragColor.rgb, buildLight * 1.35, (1.0 - smoothstep(0.02, 0.20, level)) * 0.92 + 0.10 * step(0.93, loose));`);
  };
  return solid;
}

/**
 * @param {import('./glb.js').Model} model
 * @param {Look} look
 */
export function createPerson(model, look) {
  const group = new Group();
  /** @type {Map<string, Bone>} */
  const bones = new Map();
  const rig = /** @type {Bone} */ (/** @type {any} */ (model.root).clone(true));
  rig.traverse(object => bones.set(object.name, /** @type {Bone} */ (object)));
  const skeleton = new Skeleton(model.bones.map(bone => /** @type {Bone} */ (bones.get(bone.name))), model.inverses.map(matrix => matrix.clone()));
  const material = new MeshLambertMaterial({ vertexColors: true }), solid = buildable(material);
  const mesh = new SkinnedMesh(join(model.meshes, parts(look), palette(look)), material);
  mesh.castShadow = mesh.receiveShadow = true;
  group.add(rig, mesh);
  mesh.bind(skeleton, new Matrix4());
  /** Which way is up in a bone's own space while the person stands upright. */
  const upIn = (/** @type {string} */ name) => new Vector3(0, 1, 0).applyMatrix3(new Matrix3().setFromMatrix4(model.inverses[model.bones.findIndex(bone => bone.name === name)])).normalize();
  // the head gets a joint of its own for looking around, so that never mixes with what the clips do
  const head = /** @type {Bone} */ (bones.get('head')), neck = /** @type {Bone} */ (head.parent), joint = new Object3D(), pivot = head.position.clone(), axis = upIn(neck.name), offset = new Vector3();
  joint.matrixAutoUpdate = false; neck.add(joint); joint.add(head);
  const mixer = new AnimationMixer(group);
  const actions = new Map(model.clips.map(clip => [clip.name, mixer.clipAction(clip)]));

  const eyes = /** @type {Bone} */ (bones.get('eyes')), mouth = /** @type {Bone} */ (bones.get('mouth')), brows = /** @type {Bone} */ (bones.get('brows'));
  const tall = upIn('eyes'), browsUp = upIn('head'), browsRest = brows.position.clone();
  const stretch = (/** @type {Bone} */ bone, /** @type {number} */ high, /** @type {number} */ wide = 1) => bone.scale.set(
    Math.abs(tall.x) > 0.7 ? high : wide, Math.abs(tall.y) > 0.7 ? high : wide, Math.abs(tall.z) > 0.7 ? high : wide);

  return {
    group, mesh, bones, mixer, actions,
    /** @param {number} open eyes from 0 to 1 @param {number} talk mouth from 0 to 1 @param {number} lift brows in metres */
    setFace(open, talk, lift) {
      stretch(eyes, Math.max(0.1, open)); stretch(mouth, 1 + talk * 2.4, 1 - 0.18 * talk);
      brows.position.copy(browsRest).addScaledVector(browsUp, lift);
    },
    /** Turns the head to the side, in radians. @param {number} angle */
    turnHead(angle) { joint.matrix.makeRotationAxis(axis, angle); joint.matrix.setPosition(offset.copy(pivot).sub(pivot.clone().applyMatrix4(joint.matrix))); joint.matrixWorldNeedsUpdate = true; },
    /** @param {number} amount 0 is gone, 1 is all there */
    setSolid(amount) { solid.value = amount; mesh.castShadow = amount > 0.5; },
    dispose() { mixer.stopAllAction(); mesh.geometry.dispose(); material.dispose(); skeleton.dispose(); },
  };
}
