// Copyright 2026 Mobile Maia contributors.
 // SPDX-License-Identifier: AGPL-3.0-only
import { MAIA_CONFIG } from './maia-config.js';
import { encodeHistory, sha256, chooseMaiaMoveFromLegalMoves } from './maia-core.js';

let session = null;
let ort = null;
let initialization = null;
let predictionQueue = Promise.resolve();
let reusableFeeds = null;
const downloadProgress = new Map();
const downloadTotal = MAIA_CONFIG.model.bytes + MAIA_CONFIG.runtime.wasm.bytes;

function progress(stage, message, loaded = null, total = null, label = '') {
  self.postMessage({ type: 'progress', stage, message, loaded, total, label });
}

function reportDownload(label, loaded) {
  downloadProgress.set(label, loaded);
  const loadedTotal = [...downloadProgress.values()].reduce((sum, value) => sum + value, 0);
  self.postMessage({
    type: 'progress',
    stage: 'download',
    message: 'Modell und Laufzeit werden geladen …',
    loaded: loadedTotal,
    total: downloadTotal,
    label: 'Maia-3 5M + ONNX Runtime'
  });
}

async function verifiedBytes(asset, label) {
  const cache = 'caches' in self ? await caches.open(MAIA_CONFIG.cacheName).catch(() => null) : null;
  let response = cache ? await cache.match(asset.url) : null;
  let source = response ? 'cache' : 'network';

  if (!response) {
    response = await fetch(asset.url, { credentials: 'omit', cache: 'force-cache' });
  }
  if (!response.ok || response.type === 'opaque') {
    throw new Error(`${label}: Download fehlgeschlagen (HTTP ${response.status}).`);
  }

  let cacheWrite = Promise.resolve();
  if (cache && source === 'network') {
    cacheWrite = cache.put(asset.url, response.clone()).catch(() => {});
  }

  const bytes = new Uint8Array(asset.bytes);
  let offset = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > bytes.length) {
          throw new Error(`${label}: Datei ist größer als die verifizierte Version.`);
        }
        bytes.set(value, offset);
        offset += value.length;
        reportDownload(label, offset);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    }
  } else {
    const buffer = await response.arrayBuffer();
    offset = buffer.byteLength;
    if (offset <= bytes.length) bytes.set(new Uint8Array(buffer));
  }

  await cacheWrite;
  if (offset !== asset.bytes) {
    if (cache) await cache.delete(asset.url);
    throw new Error(`${label}: falsche Dateigröße (${offset} statt ${asset.bytes} Bytes).`);
  }
  reportDownload(label, offset);

  progress('verify', `${label}: Prüfsumme wird kontrolliert …`, null, null, label);
  const hash = await sha256(bytes);
  if (hash !== asset.sha256) {
    if (cache) await cache.delete(asset.url);
    throw new Error(`${label}: SHA-256 stimmt nicht; die Datei wurde verworfen.`);
  }

  return bytes;
}

async function initialize({ threadsPerWorker = 1 } = {}) {
  progress('download', 'Maia-3 5M wird vorbereitet …');
  const [modelBytes, wasmBytes] = await Promise.all([
    verifiedBytes(MAIA_CONFIG.model, 'Maia-Modell'),
    verifiedBytes(MAIA_CONFIG.runtime.wasm, 'ONNX-Laufzeit')
  ]);

  progress('runtime', 'Maia-Modell wird im Browser initialisiert …');
  ort = await import(MAIA_CONFIG.runtime.module);
  if (ort.env.versions.web !== MAIA_CONFIG.runtime.version) {
    throw new Error('Die ONNX-Laufzeitversion stimmt nicht mit der geprüften Version überein.');
  }

  // WASM threads require cross-origin isolation (SharedArrayBuffer).
  // High-performance mobile devices may use up to four workers; cap by the
  // browser-reported core count to avoid creating more workers than CPUs.
  const isolated = self.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined';
  const cores = Math.max(1, Number(navigator.hardwareConcurrency) || 2);
  const threadLimit = Math.max(1, Math.min(4, cores, Number(threadsPerWorker) || 1));
  const wasmThreads = isolated ? threadLimit : 1;
  ort.env.wasm.numThreads = wasmThreads;
  ort.env.wasm.proxy = false;
  const boundedLoader = new URL('./ort-5m-256m.mjs', import.meta.url);
  boundedLoader.search = new URL(import.meta.url).search;
  ort.env.wasm.wasmPaths = { mjs: boundedLoader.href };
  ort.env.wasm.wasmBinary = wasmBytes;

  session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    executionMode: 'sequential',
    enableMemPattern: true
  });

  if (!session.inputNames.includes('tokens') ||
      !session.inputNames.includes('self_elo') ||
      !session.inputNames.includes('opponent_elo') ||
      !session.outputNames.includes('move_logits') ||
      !session.outputNames.includes('value_logits')) {
    throw new Error('Das Maia-Modell hat eine unerwartete Ein-/Ausgabestruktur.');
  }

  // Allocate fixed-shape input tensors once per session and reuse their backing
  // arrays for every inference. Maia-3 uses static [1,64,97] and [1] inputs.
  const tokenBuffer = new Float32Array(64 * 97);
  const selfEloBuffer = new BigInt64Array([1200n]);
  const opponentEloBuffer = new BigInt64Array([1200n]);
  reusableFeeds = {
    tokens: new ort.Tensor('float32', tokenBuffer, [1, 64, 97]),
    self_elo: new ort.Tensor('int64', selfEloBuffer, [1]),
    opponent_elo: new ort.Tensor('int64', opponentEloBuffer, [1])
  };

  // Verify a real forward pass before exposing the engine as ready.
  progress('self-test', 'Maia-3 5M führt einen kurzen Modelltest aus …');
  const probeFeeds = reusableFeeds;
  encodeHistory([
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
  ], false, tokenBuffer);
  let probeOutputs = null;
  try {
    probeOutputs = await session.run(probeFeeds, ['move_logits', 'value_logits']);
    const probePolicy = new Float32Array(await probeOutputs.move_logits.getData());
    const probeValues = new Float32Array(await probeOutputs.value_logits.getData());
    if (probePolicy.length !== 4352 || probeValues.length !== 3 ||
        !probePolicy.every(Number.isFinite) || !probeValues.every(Number.isFinite)) {
      throw new Error('Der Maia-Modelltest lieferte ungültige Ausgabewerte.');
    }
  } finally {
    for (const tensor of Object.values(probeOutputs || {})) tensor.dispose?.();
    // Reusable input tensors remain alive for the lifetime of this session.
  }

  progress('ready', 'Maia-3 5M ist bereit.');
  self.postMessage({ type: 'ready' });
}

async function predict(id, args) {
  if (!session || !ort) throw new Error('Die Maia-Engine ist noch nicht bereit.');
  const elo = Number(args.elo);
  if (!Number.isInteger(elo) || elo < 600 || elo > 2600 || elo % 100 !== 0) {
    throw new Error('Ungültige Maia-Elo-Einstellung.');
  }

  if (!reusableFeeds) throw new Error('Maia-Eingabetensoren sind nicht initialisiert.');
  encodeHistory(args.fenHistory, Boolean(args.useHistory), reusableFeeds.tokens.data);
  reusableFeeds.self_elo.data[0] = BigInt(elo);
  reusableFeeds.opponent_elo.data[0] = BigInt(elo);
  const feeds = reusableFeeds;

  let outputs = null;
  try {
    const started = performance.now();
    outputs = await session.run(feeds, ['move_logits', 'value_logits']);
    const policyData = await outputs.move_logits.getData();
    const valueData = await outputs.value_logits.getData();
    // ORT already returns typed arrays. Reuse them while the output tensors are alive.
    const policy = policyData instanceof Float32Array ? policyData : new Float32Array(policyData);
    const values = valueData instanceof Float32Array ? valueData : new Float32Array(valueData);

    if (policy.length !== 4352 || values.length !== 3 ||
        !policy.every(Number.isFinite) || !values.every(Number.isFinite)) {
      throw new Error('Maia hat ungültige Ausgabewerte geliefert.');
    }

    const response = {
      type: 'prediction',
      id,
      values,
      elapsedMs: performance.now() - started
    };
    if (Array.isArray(args.legalMoves)) {
      const selected = chooseMaiaMoveFromLegalMoves(
        args.legalMoves,
        args.blackToMove === true,
        policy,
        {
          temperature: args.sampling?.temperature,
          topP: args.sampling?.topP,
          random: () => args.randomValue
        }
      );
      response.move = selected ? {
        from: selected.from,
        to: selected.to,
        ...(selected.promotion ? { promotion: selected.promotion } : {})
      } : null;
      self.postMessage(response, [values.buffer]);
    } else {
      response.policy = policy;
      self.postMessage(response, [policy.buffer, values.buffer]);
    }
  } finally {
    for (const tensor of Object.values(outputs || {})) tensor.dispose?.();
  }
}

function enqueuePrediction(id, args) {
  // One shared session and one active inference at a time keep WASM memory stable.
  // Game coroutines may queue requests concurrently; predictions are drained in order.
  const task = predictionQueue.then(() => predict(id, args));
  predictionQueue = task.catch(() => {});
  return task;
}

self.onmessage = ({ data }) => {
  if (data?.type === 'init') {
    if (!initialization) {
      initialization = initialize({ threadsPerWorker: data.threadsPerWorker }).catch(error => {
        self.postMessage({ type: 'error', message: error.message || String(error) });
        throw error;
      });
      initialization.catch(() => {});
    }
    return;
  }

  if (data?.type === 'predict') {
    Promise.resolve(initialization)
      .then(() => enqueuePrediction(data.id, data.args))
      .catch(error => self.postMessage({
        type: 'error',
        id: data.id,
        message: error.message || String(error)
      }));
  }
};
