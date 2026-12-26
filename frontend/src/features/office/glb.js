// @ts-check

/**
 * Reads the office's own GLB models: meshes, one skeleton and its clips. It
 * covers what `tools/office3d` writes, not all of glTF: no textures, no
 * external buffers, no sparse accessors.
 */

import {
  AnimationClip, Bone, BufferAttribute, BufferGeometry, Matrix4, Object3D, QuaternionKeyframeTrack, VectorKeyframeTrack,
} from '../../../vendor/three/three.module.js';

const ARRAYS = Object.freeze({ 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array });
const SCALE = Object.freeze({ 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 });
const SIZE = Object.freeze({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 });
const NAMES = Object.freeze({ POSITION: 'position', NORMAL: 'normal', COLOR_0: 'color', TEXCOORD_0: 'uv', JOINTS_0: 'skinIndex', WEIGHTS_0: 'skinWeight' });

/**
 * @typedef {{name:string,geometry:BufferGeometry,matrix:Matrix4,extras:any}} ModelMesh
 * @typedef {{meshes:Map<string,ModelMesh>,nodes:Map<string,Object3D>,bones:Bone[],inverses:Matrix4[],root:Object3D|null,clips:AnimationClip[]}} Model
 */

/**
 * @param {ArrayBuffer} buffer
 * @returns {Model}
 */
export function readModel(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('Not a GLB file');
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)));
  const start = 20 + jsonLength + 8;

  /** Numbers of an accessor, tightly packed; `whole` keeps integers as they are. */
  const read = (/** @type {number} */ index, whole = false) => {
    const accessor = json.accessors[index], size = SIZE[accessor.type], TypedArray = ARRAYS[accessor.componentType];
    const source = json.bufferViews[accessor.bufferView], stride = source.byteStride ?? size * TypedArray.BYTES_PER_ELEMENT;
    const at = start + (source.byteOffset ?? 0) + (accessor.byteOffset ?? 0), count = accessor.count;
    const divide = accessor.normalized && !whole ? SCALE[accessor.componentType] : 1;
    const Out = whole ? TypedArray : Float32Array, out = new Out(count * size);
    const input = new TypedArray(buffer.slice(at, at + (count - 1) * stride + size * TypedArray.BYTES_PER_ELEMENT));
    const step = stride / TypedArray.BYTES_PER_ELEMENT;
    for (let i = 0; i < count; i++) for (let c = 0; c < size; c++) out[i * size + c] = input[i * step + c] / divide;
    return out;
  };

  const skin = json.skins?.[0], joints = new Set(skin?.joints ?? []);
  const objects = (json.nodes ?? []).map((/** @type {any} */ node, /** @type {number} */ i) => {
    const object = joints.has(i) ? new Bone() : new Object3D();
    object.name = (node.name ?? `node${i}`).replaceAll('.', '');
    if (node.matrix) object.applyMatrix4(new Matrix4().fromArray(node.matrix));
    if (node.translation) object.position.fromArray(node.translation);
    if (node.rotation) object.quaternion.fromArray(node.rotation);
    if (node.scale) object.scale.fromArray(node.scale);
    object.userData = node.extras ?? {};
    return object;
  });
  (json.nodes ?? []).forEach((/** @type {any} */ node, /** @type {number} */ i) => node.children?.forEach((/** @type {number} */ child) => objects[i].add(objects[child])));
  for (const object of objects) if (!object.parent) object.updateMatrixWorld(true);

  /** @type {Map<string, ModelMesh>} */
  const meshes = new Map();
  (json.nodes ?? []).forEach((/** @type {any} */ node, /** @type {number} */ i) => {
    if (node.mesh === undefined) return;
    json.meshes[node.mesh].primitives.forEach((/** @type {any} */ primitive, /** @type {number} */ p) => {
      const geometry = new BufferGeometry();
      for (const [name, index] of Object.entries(primitive.attributes)) {
        const own = NAMES[name];
        if (!own) continue;
        const values = read(/** @type {number} */ (index), own === 'skinIndex');
        // glTF counts pictures from their top, three.js from their bottom
        if (own === 'uv') for (let k = 1; k < values.length; k += 2) values[k] = 1 - values[k];
        geometry.setAttribute(own, new BufferAttribute(values, SIZE[json.accessors[/** @type {number} */ (index)].type]));
      }
      if (primitive.indices !== undefined) geometry.setIndex(new BufferAttribute(read(primitive.indices, true), 1));
      const name = p ? `${node.name}.${p}` : node.name;
      meshes.set(name, { name, geometry, matrix: objects[i].matrixWorld.clone(), extras: node.extras ?? {} });
    });
  });

  const bones = /** @type {Bone[]} */ ((skin?.joints ?? []).map((/** @type {number} */ i) => objects[i]));
  const flat = skin ? read(skin.inverseBindMatrices) : new Float32Array();
  const inverses = bones.map((_, i) => new Matrix4().fromArray(flat, i * 16));
  const clips = (json.animations ?? []).map((/** @type {any} */ animation) => new AnimationClip(animation.name, -1, animation.channels.map((/** @type {any} */ channel) => {
    const sampler = animation.samplers[channel.sampler], name = objects[channel.target.node].name;
    const times = read(sampler.input), values = read(sampler.output);
    return channel.target.path === 'rotation'
      ? new QuaternionKeyframeTrack(`${name}.quaternion`, times, values)
      : new VectorKeyframeTrack(`${name}.${channel.target.path === 'scale' ? 'scale' : 'position'}`, times, values);
  })));
  const nodes = new Map(objects.map((/** @type {Object3D} */ object) => [object.name, object]));
  return { meshes, nodes, bones, inverses, root: bones[0] ?? null, clips };
}

/**
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 */
export async function loadModel(url, fetchImpl = (...args) => fetch(...args)) {
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`Couldn’t load the office model (${response.status})`);
  return readModel(await response.arrayBuffer());
}
