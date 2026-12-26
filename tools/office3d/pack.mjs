// Makes a Blender export small: whole numbers instead of floats, and only the animation keys that matter.
// node pack.mjs in.glb out.glb
import { statSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { KHRONOS_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, quantize } from '@gltf-transform/functions';

const [source, target] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(KHRONOS_EXTENSIONS);
const document = await io.read(source);
const root = document.getRoot();
const still = new Set(['root', 'eyes', 'brows', 'mouth', 'Person']);

/** Largest turn, in radians, lost by drawing straight lines between every `step`-th key. */
function lostTurn(values, count, step) {
  let worst = 0;
  for (let i = 0; i < count; i++) {
    const a = i - (i % step), b = Math.min(count - 1, a + step), k = b === a ? 0 : (i - a) / (b - a);
    let dot = 0, length = 0;
    for (let c = 0; c < 4; c++) {
      const v = values[a * 4 + c] * (1 - k) + values[b * 4 + c] * k;
      dot += v * values[i * 4 + c]; length += v * v;
    }
    worst = Math.max(worst, 2 * Math.acos(Math.min(1, Math.abs(dot) / Math.sqrt(length))));
  }
  return worst;
}

for (const animation of root.listAnimations()) {
  const channels = animation.listChannels();
  for (const channel of channels) {
    const path = channel.getTargetPath(), name = channel.getTargetNode()?.getName();
    if (path === 'scale' || still.has(name) || (path === 'translation' && name !== 'hips')) {
      channel.getSampler()?.dispose(); channel.dispose();
    }
  }
  const samplers = animation.listSamplers();
  const count = Math.max(...samplers.map(s => s.getInput().getCount()));
  const turns = samplers.filter(s => s.getOutput().getType() === 'VEC4' && s.getInput().getCount() === count);
  let step = 1;
  for (const next of [2, 3, 4]) {
    if ((count - 1) % next === 0 && turns.every(s => lostTurn(s.getOutput().getArray(), count, next) < 0.012)) step = next;
  }
  for (const sampler of samplers) {
    const input = sampler.getInput(), output = sampler.getOutput(), size = output.getElementSize();
    const n = input.getCount(), pace = n === count ? step : 1;
    const kept = [...Array(n).keys()].filter(i => i % pace === 0);
    const times = new Float32Array(kept.map(i => input.getArray()[i]));
    let values = new Float32Array(kept.flatMap(i => [...output.getArray().slice(i * size, (i + 1) * size)]));
    const accessor = output.clone();
    if (size === 4) {
      values = Int16Array.from(values, v => Math.round(Math.max(-1, Math.min(1, v)) * 32767));
      accessor.setNormalized(true);
    }
    sampler.setInput(input.clone().setArray(times)).setOutput(accessor.setArray(values));
  }
  console.log(`${animation.getName().padEnd(9)} ${count} frames, every ${step}`);
}

await document.transform(
  prune({ keepAttributes: true, keepLeaves: true }),
  dedup(),
  quantize({ quantizationVolume: 'scene', quantizePosition: 14, quantizeNormal: 8, quantizeColor: 8, quantizeWeight: 8, quantizeTexcoord: 12 }),
);
await io.write(target, document);
console.log(`${target}: ${Math.round(statSync(target).size / 1024)} KB`);
