import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MAIA_CONFIG, toMaiaElo } from '../src/js/engine/maia-config.js';
import { encodeHistory } from '../src/js/engine/maia-core.js';

const EXPECTED_RAPID_MAPPING = { 600: 1000, 800: 1200, 1000: 1300, 1200: 1500, 1400: 1600, 1600: 1800, 1800: 1900, 2000: 2100, 2200: 2200 };
assert.deepEqual(MAIA_CONFIG.chessComRapidToMaia, EXPECTED_RAPID_MAPPING, 'Chess.com Rapid mapping changed unexpectedly');
for (const [rapid, maia] of Object.entries(EXPECTED_RAPID_MAPPING)) {
  assert.equal(toMaiaElo(Number(rapid)), maia, `Wrong Maia mapping for Chess.com Rapid ${rapid}`);
}
console.log('PASS: Chess.com Rapid rating mapping 600–2200 -> Maia input 1000–2200.');

const GOLDEN_HISTORY = [
  'r3rk2/1p1n1ppQ/p3p3/4q1N1/7P/8/PP3PP1/3R2K1 b - h3 0 22',
  'r3rk2/1p3ppQ/p3pn2/4q1N1/7P/8/PP3PP1/3R2K1 w - - 1 23',
  'r3rk1Q/1p3pp1/p3pn2/4q1N1/7P/8/PP3PP1/3R2K1 b - - 2 23',
  'r3rknQ/1p3pp1/p3p3/4q1N1/7P/8/PP3PP1/3R2K1 w - - 3 24',
  'r3rknQ/1p1R1pp1/p3p3/4q1N1/7P/8/PP3PP1/6K1 b - - 4 24',
  'r4knQ/1p1Rrpp1/p3p3/4q1N1/7P/8/PP3PP1/6K1 w - - 5 25',
  'r4knQ/1p1RrppN/p3p3/4q3/7P/8/PP3PP1/6K1 b - - 6 25',
  'r3k1nQ/1p1RrppN/p3p3/4q3/7P/8/PP3PP1/6K1 w - - 7 26'
];

async function downloadVerified(asset, label) {
  console.log(`Downloading ${label} (${(asset.bytes / 1e6).toFixed(1)} MB)…`);
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(bytes.byteLength, asset.bytes, `${label}: wrong file size`);
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash, asset.sha256, `${label}: SHA-256 mismatch`);
  console.log(`${label}: verified SHA-256`);
  return bytes;
}

const [model, wasm] = await Promise.all([
  downloadVerified(MAIA_CONFIG.model, 'Maia-3 5M model'),
  downloadVerified(MAIA_CONFIG.runtime.wasm, 'ONNX Runtime WASM')
]);

console.log('Loading ONNX Runtime Web 1.31.1…');
const ort = await import('../src/js/engine/vendor/ort.wasm.min.mjs');
assert.equal(ort.env.versions.web, MAIA_CONFIG.runtime.version, 'Unexpected ONNX Runtime version');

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

async function infer(fens, useHistory, elo, opponentElo = elo) {
  const feeds = {
    tokens: new ort.Tensor('float32', encodeHistory(fens, useHistory), [1, 64, 97]),
    self_elo: new ort.Tensor('int64', new BigInt64Array([BigInt(elo)]), [1]),
    opponent_elo: new ort.Tensor('int64', new BigInt64Array([BigInt(opponentElo)]), [1])
  };
  let outputs;
  try {
    outputs = await session.run(feeds, ['move_logits', 'value_logits']);
    return {
      policy: new Float32Array(await outputs.move_logits.getData()),
      values: new Float32Array(await outputs.value_logits.getData())
    };
  } finally {
    for (const tensor of Object.values(outputs || {})) tensor.dispose?.();
    for (const tensor of Object.values(feeds)) tensor.dispose?.();
  }
}

try {
  console.log('Checking Maia-3 5M against upstream output fixtures…');
  const started = performance.now();
  const golden = await infer(GOLDEN_HISTORY, true, 1600);
  assert.equal(golden.policy.length, 4352, 'Unexpected move policy size');
  assert.equal(golden.values.length, 3, 'Unexpected value policy size');
  assert.ok([...golden.policy, ...golden.values].every(Number.isFinite), 'Model returned non-finite values');

  const expectedValues = [
    0.3539155125617981,
    -1.5121861696243286,
    0.4814790189266205
  ];
  expectedValues.forEach((expected, index) => {
    assert.ok(
      Math.abs(golden.values[index] - expected) <= 0.0005,
      `value_logits[${index}] mismatch: expected ${expected}, got ${golden.values[index]}`
    );
  });

  const expectedPolicy = [
    [0, 7.08199405670166],
    [2176, 9.184613227844238],
    [4216, 22.34074592590332],
    [4351, 9.428118705749512]
  ];
  expectedPolicy.forEach(([index, expected]) => {
    assert.ok(
      Math.abs(golden.policy[index] - expected) <= 0.002,
      `move_logits[${index}] mismatch: expected ${expected}, got ${golden.policy[index]}`
    );
  });

  console.log(`PASS: reference fixture matches (max tolerances 0.0005 value / 0.002 policy) in ${(performance.now() - started).toFixed(0)} ms.`);

  console.log('Checking the startup position used by the browser worker…');
  const start = await infer([
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
  ], false, 1200);
  assert.equal(start.policy.length, 4352);
  assert.equal(start.values.length, 3);
  assert.ok([...start.policy, ...start.values].every(Number.isFinite));
  console.log('PASS: startup-position inference returned 4,352 finite move logits and 3 finite value logits.');

  console.log('Checking that Elo conditioning changes Maia policy outputs…');
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const eloPolicies = new Map();
  for (const rating of [600, 1200, 2400]) {
    const result = await infer([startFen], false, rating);
    eloPolicies.set(rating, result.policy);
  }
  const maxDifference = (a, b) => {
    let maximum = 0;
    for (let i = 0; i < a.length; i++) maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
    return maximum;
  };
  const diff6001200 = maxDifference(eloPolicies.get(600), eloPolicies.get(1200));
  const diff12002400 = maxDifference(eloPolicies.get(1200), eloPolicies.get(2400));
  assert.ok(diff6001200 > 1e-5, `600 and 1200 Elo produced indistinguishable policies (max diff ${diff6001200})`);
  assert.ok(diff12002400 > 1e-5, `1200 and 2400 Elo produced indistinguishable policies (max diff ${diff12002400})`);
  console.log(`PASS: Elo changes Maia policy outputs (max differences: 600↔1200 ${diff6001200.toFixed(5)}, 1200↔2400 ${diff12002400.toFixed(5)}).`);

  console.log('Checking that opponent Elo is also a real model input…');
  const opponentLow = await infer([startFen], false, 1200, 600);
  const opponentHigh = await infer([startFen], false, 1200, 2400);
  const opponentDifference = maxDifference(opponentLow.policy, opponentHigh.policy);
  assert.ok(opponentDifference > 1e-5, `Changing opponent Elo did not change policy (max diff ${opponentDifference})`);
  console.log(`PASS: opponent Elo changes Maia policy outputs (max difference ${opponentDifference.toFixed(5)}).`);
} finally {
  await session.release?.();
}
