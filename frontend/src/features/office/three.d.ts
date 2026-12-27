// Types for three.js as the office uses it. The library ships none, and these
// stay loose: they catch a name that isn't there, not a wrong argument.

declare class Loose { constructor(...options: any[]); dispose(): void; [name: string]: any }

export class Object3D extends Loose {}
export class AnimationAction extends Loose {}
export class AnimationClip extends Loose {}
export class AnimationMixer extends Loose {}
export class Bone extends Object3D {}
export class BoxGeometry extends Loose {}
export class BufferAttribute extends Loose {}
export class BufferGeometry extends Loose {}
export class CanvasTexture extends Loose {}
export class Color extends Loose {}
export class DirectionalLight extends Object3D {}
export class ExtrudeGeometry extends Loose {}
export class Float32BufferAttribute extends Loose {}
export class Group extends Object3D {}
export class HemisphereLight extends Object3D {}
export class InstancedBufferAttribute extends Loose {}
export class InstancedMesh extends Object3D {}
export class Matrix3 extends Loose {}
export class Matrix4 extends Loose {}
export class Mesh extends Object3D {}
export class MeshBasicMaterial extends Loose {}
export class MeshLambertMaterial extends Loose {}
export class OrthographicCamera extends Object3D {}
export class Path extends Loose {}
export class PerspectiveCamera extends Object3D {}
export class Plane extends Loose {}
export class PlaneGeometry extends Loose {}
export class PointLight extends Object3D {}
export class Quaternion extends Loose {}
export class QuaternionKeyframeTrack extends Loose {}
export class Scene extends Object3D {}
export class ShaderMaterial extends Loose {}
export class Shape extends Loose {}
export class ShapeGeometry extends Loose {}
export class Skeleton extends Loose {}
export class SkinnedMesh extends Object3D {}
export class Sphere extends Loose {}
export class SphereGeometry extends Loose {}
export class Vector2 extends Loose {}
export class Vector3 extends Loose {}
export class VectorKeyframeTrack extends Loose {}
export class WebGLRenderTarget extends Loose {}
export class WebGLRenderer extends Loose {}

export const DynamicDrawUsage: any;
export const HalfFloatType: any;
export const LinearFilter: any;
export const LinearMipmapLinearFilter: any;
export const LoopOnce: any;
export const LoopRepeat: any;
export const NearestFilter: any;
export const NeutralToneMapping: any;
export const NormalBlending: any;
export const PCFShadowMap: any;
export const RedFormat: any;
export const RepeatWrapping: any;
export const SRGBColorSpace: any;
