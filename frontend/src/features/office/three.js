/**
 * The parts of three.js that the office uses. The other modules take them from
 * here, so this file alone names the vendored library, and `three.d.ts` beside
 * it gives them types: tsc would otherwise check the whole library.
 */
export {
  AnimationClip, AnimationMixer, Bone, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DirectionalLight, DynamicDrawUsage,
  ExtrudeGeometry, Float32BufferAttribute, Group, HalfFloatType, HemisphereLight, InstancedBufferAttribute, InstancedMesh, LinearFilter,
  LinearMipmapLinearFilter, LoopOnce, LoopRepeat, Matrix3, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NearestFilter, NeutralToneMapping,
  NormalBlending, Object3D, OrthographicCamera, PCFShadowMap, Path, PerspectiveCamera, Plane, PlaneGeometry, PointLight, Quaternion,
  QuaternionKeyframeTrack, RedFormat, RepeatWrapping, SRGBColorSpace, Scene, ShaderMaterial, Shape, ShapeGeometry, Skeleton, SkinnedMesh, Sphere,
  SphereGeometry, Vector2, Vector3, VectorKeyframeTrack, WebGLRenderTarget, WebGLRenderer,
} from '../../../vendor/three/three.module.js';
