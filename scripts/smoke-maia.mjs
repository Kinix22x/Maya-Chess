import { createHash } from 'node:crypto';
import { MAIA_CONFIG } from '../src/js/engine/maia-config.js';
import { encodeHistory } from '../src/js/engine/maia-core.js';

async function downloadVerified(asset, label) {
  console.log(`Downloading ${label} (${(asset.bytes / 1e6).toFixed(1)} MB)…`);
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== asset.bytes) {
    throw new Error(`${label}: expected ${asset.bytes} bytes, got ${bytes.byteLength}`);
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== asset.sha256) throw new Error(`${label}: SHA-256 mismatch (${hash})`);
  console.log(`${label}: verified SHA-256`);
  return bytes;
}

const [model, wasm] = await Promise.all([
  downloadVerified(MAIA_CONFIG.model, 'Maia-3 5M model'),
  downloadVerified(MAIA_CONFIG.runtime.wasm, 'ONNX Runtime WASM')
]);

console.log('Loading ONNX Runtime Web 1.31.1…');
const ort = await import('../src/js/engine/vendor/ort.wasm.min.mjs');
if (ort.env.versions.web !== MAIA_CONFIG.runtime.version) {
  throw new Error(`Unexpected ONNX Runtime version: ${ort.env.versions.web}`);
}
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
const loader = new URL('../src/js/engine/ort-5m-256m.mjs', import.meta.url);
ort.env.wasm.wasmPaths = { mjs: loader.href };
ort.env.wasm.wasmBinary = wasm;

console.log('Creating Maia ONNX session…');
const session = await ort.InferenceSession.create(model, {
  executionProviders: ['wasm'],
  graphOptimizationLevel: 'all',
  executionMode: 'sequential',
  enableMemPattern: false
});

let outputs;
const feeds = {
  tokens: new ort.Tensor('float32', encodeHistory([
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
  ]), [1, 64, 97]),
  self_elo: new ort.Tensor('int64', new BigInt64Array([1200n]), [1]),
  opponent_elo: new ort.Tensor('int64', new BigInt64Array([1200n]), [1])
};

try {
  console.log('Running a real Maia-3 5M forward pass…');
  const started = performance.now();
  outputs = await session.run(feeds, ['move_logits', 'value_logits']);
  const policy = new Float32Array(await outputs.move_logits.getData());
  const values = new Float32Array(await outputs.value_logits.getData());
  if (policy.length !== 4352 || values.length !== 3 ||
      !policy.every(Number.isFinite) || !values.every(Number.isFinite)) {
    throw new Error('Model returned invalid outputs.');
  }
  console.log(`PASS: real Maia inference completed in ${(performance.now() - started).toFixed(0)} ms.`);
  console.log(`Output shapes: move_logits=${policy.length}, value_logits=${values.length}.`);
} finally {
  for (const tensor of Object.values(outputs || {})) tensor.dispose?.();
  for (const tensor of Object.values(feeds)) tensor.dispose?.();
  await session.release?.();
}
