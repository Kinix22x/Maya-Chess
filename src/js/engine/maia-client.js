// Copyright 2026 Mobile Maia contributors.
// SPDX-License-Identifier: AGPL-3.0-only
// Main-thread lifecycle, adaptive worker pool, and prediction deadlines.

export function chooseEnginePoolConfig({
  parallelGames = 1,
  hardwareConcurrency,
  deviceMemory,
  userAgent,
  crossOriginIsolated,
  sharedArrayBufferAvailable
} = {}) {
  const reportedCores = hardwareConcurrency ?? globalThis.navigator?.hardwareConcurrency;
  const cores = Math.max(1, Math.floor(Number(reportedCores) || 2));
  const reportedMemory = deviceMemory ?? globalThis.navigator?.deviceMemory;
  const memoryGb = Math.max(0, Number(reportedMemory) || 0);
  const agent = String(userAgent ?? globalThis.navigator?.userAgent ?? '');
  const mobile = /Android|iPhone|iPad|iPod/i.test(agent);
  const requestedGames = Math.max(1, Math.floor(Number(parallelGames) || 1));

  let sessionLimit = 1;
  if (mobile) {
    // More independent sessions increase memory use, so reserve four copies
    // for devices that report both a high core count and at least 8 GB RAM.
    if (cores >= 8 && memoryGb >= 8) {
      sessionLimit = 4;
    } else if (cores >= 8 && (memoryGb >= 6 || memoryGb === 0)) {
      // Firefox may not expose deviceMemory; use a conservative three-session
      // tier on 8+ core phones rather than disabling parallel CPU work.
      sessionLimit = 3;
    } else if (cores >= 6 && memoryGb >= 4) {
      sessionLimit = 2;
    }
  } else if (cores >= 12 && (memoryGb === 0 || memoryGb >= 8)) {
    sessionLimit = 4;
  } else if (cores >= 6 && (memoryGb === 0 || memoryGb >= 4)) {
    sessionLimit = 2;
  }

  const workerCount = Math.max(1, Math.min(requestedGames, sessionLimit));
  const sharedMemory = sharedArrayBufferAvailable ?? (typeof SharedArrayBuffer !== 'undefined');
  const isolated = Boolean(crossOriginIsolated ?? globalThis.crossOriginIsolated) && Boolean(sharedMemory);
  const threadBudget = isolated ? Math.max(1, Math.min(4, cores)) : workerCount;
  const threadsPerWorker = isolated
    ? Math.max(1, Math.floor(threadBudget / workerCount))
    : 1;

  return { workerCount, threadsPerWorker, isolated };
}

export function selectLeastQueuedWorker(pendingCounts, cursor = 0) {
  if (!Array.isArray(pendingCounts) || pendingCounts.length === 0) {
    throw new Error('Maia worker pool is empty.');
  }
  const count = pendingCounts.length;
  const start = ((Math.floor(Number(cursor) || 0) % count) + count) % count;
  let selected = start;
  let smallestQueue = Math.max(0, Number(pendingCounts[start]) || 0);
  for (let offset = 1; offset < count; offset++) {
    const index = (start + offset) % count;
    const queueLength = Math.max(0, Number(pendingCounts[index]) || 0);
    if (queueLength < smallestQueue) {
      selected = index;
      smallestQueue = queueLength;
    }
  }
  return selected;
}

export class MaiaClient {
  constructor({ onProgress = () => {}, workerCount, threadsPerWorker } = {}) {
    // Preserve single-game use while allowing simulation to request a larger pool.
    const defaults = chooseEnginePoolConfig({ parallelGames: 1 });
    this.onProgress = onProgress;
    this.workerCount = Math.max(1, Math.min(4, Math.floor(Number(workerCount ?? defaults.workerCount) || 1)));
    this.threadsPerWorker = Math.max(1, Math.min(4, Math.floor(Number(threadsPerWorker ?? defaults.threadsPerWorker) || 1)));
    this.workerStates = [];
    this.readyPromise = null;
    this.sequence = 0;
    this.nextWorker = 0;
    this.ready = false;
  }

  prepare() {
    if (this.ready) return Promise.resolve();
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.initializePool();
    this.readyPromise.catch(() => {});
    return this.readyPromise;
  }

  async initializePool() {
    try {
      // The first worker downloads and verifies assets into CacheStorage. Starting
      // remaining sessions afterwards avoids duplicate first-run downloads.
      for (let index = 0; index < this.workerCount; index++) {
        const state = { index, worker: null, pending: new Map(), ready: false };
        this.workerStates.push(state);
        try {
          await this.startWorker(state);
        } catch (error) {
          state.worker?.terminate();
          this.workerStates.pop();
          // Keep the already validated sessions alive if the device cannot
          // allocate another model copy. A single working session is mandatory.
          if (this.workerStates.length === 0) throw error;
          this.workerCount = this.workerStates.length;
          this.onProgress({
            stage: 'fallback',
            message: 'Geräteressourcen begrenzen den Maia-Pool auf ' +
              this.workerCount + ' Sitzung(en). Die Simulation läuft mit weniger Sitzungen weiter.'
          });
          break;
        }
      }
      this.ready = true;
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  startWorker(state) {
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(new URL('./maia-worker.js', import.meta.url), { type: 'module' });
      } catch (error) {
        reject(error);
        return;
      }

      state.worker = worker;
      state.settled = false;
      state.resolveReady = () => {
        if (state.settled) return;
        state.settled = true;
        state.ready = true;
        clearTimeout(state.bootTimer);
        state.resolveReady = null;
        state.rejectReady = null;
        resolve();
      };
      state.rejectReady = error => {
        if (state.settled) return;
        state.settled = true;
        clearTimeout(state.bootTimer);
        state.resolveReady = null;
        state.rejectReady = null;
        reject(error);
      };
      state.bootTimer = setTimeout(() => {
        state.rejectReady?.(new Error('Maia braucht zu lange zum Laden. Bitte erneut versuchen.'));
      }, 240000);

      worker.onmessage = ({ data }) => this.handleMessage(state, data);
      worker.onerror = event => this.handleWorkerFailure(
        state,
        new Error(event.message || 'Ein Maia-Inferenz-Worker ist abgestürzt.')
      );
      worker.onmessageerror = () => this.handleWorkerFailure(
        state,
        new Error('Die Antwort eines Maia-Inferenz-Workers konnte nicht gelesen werden.')
      );

      try {
        worker.postMessage({ type: 'init', threadsPerWorker: this.threadsPerWorker });
      } catch (error) {
        state.rejectReady?.(error);
      }
    });
  }

  handleWorkerFailure(state, error) {
    if (!state.ready && state.rejectReady) {
      state.rejectReady(error);
      return;
    }
    this.fail(error);
  }

  handleMessage(state, data) {
    if (data.type === 'progress') {
      this.onProgress({ ...data, workerIndex: state.index, workerCount: this.workerCount });
      return;
    }
    if (data.type === 'ready') {
      state.resolveReady?.();
      return;
    }
    if (data.type === 'error') {
      const error = new Error(data.message || 'Unbekannter Maia-Fehler.');
      if (data.id === undefined) {
        if (!state.ready && state.rejectReady) state.rejectReady(error);
        else this.fail(error);
      } else {
        const pending = state.pending.get(data.id);
        if (pending) {
          clearTimeout(pending.timer);
          state.pending.delete(data.id);
          pending.reject(error);
        }
      }
      return;
    }
    if (data.type === 'prediction') {
      const pending = state.pending.get(data.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      state.pending.delete(data.id);
      const roundTripMs = Math.max(0, performance.now() - pending.sentAt);
      data.roundTripMs = roundTripMs;
      data.queueWaitMs = Math.max(0, roundTripMs - (Number(data.elapsedMs) || 0));
      pending.resolve(data);
    }
  }

  predict(args) {
    return this.prepare().then(() => new Promise((resolve, reject) => {
      if (!this.workerStates.length) {
        reject(new Error('Kein Maia-Inferenz-Worker ist verfügbar.'));
        return;
      }
      const id = ++this.sequence;
      const workerIndex = selectLeastQueuedWorker(
        this.workerStates.map(state => state.pending.size),
        this.nextWorker
      );
      const state = this.workerStates[workerIndex];
      this.nextWorker = (workerIndex + 1) % this.workerStates.length;
      const sentAt = performance.now();
      const timer = setTimeout(() => {
        state.pending.delete(id);
        reject(new Error('Maia hat auf diesen Zug nicht rechtzeitig geantwortet.'));
      }, 60000);
      state.pending.set(id, { resolve, reject, timer, sentAt });
      try {
        state.worker.postMessage({ type: 'predict', id, args });
      } catch (error) {
        clearTimeout(timer);
        state.pending.delete(id);
        reject(error);
      }
    }));
  }

  fail(error) {
    this.ready = false;
    const states = this.workerStates.splice(0);
    for (const state of states) {
      clearTimeout(state.bootTimer);
      state.rejectReady?.(error);
      for (const item of state.pending.values()) {
        clearTimeout(item.timer);
        item.reject(error);
      }
      state.pending.clear();
      state.worker?.terminate();
    }
    this.readyPromise = null;
    this.nextWorker = 0;
  }

  release() {
    this.fail(new Error('Maia wurde beendet.'));
  }
}
