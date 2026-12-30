// Copyright 2026 Mobile Maia contributors.
// SPDX-License-Identifier: AGPL-3.0-only
// Main-thread lifecycle and deadlines for the Maia inference worker.
export class MaiaClient {
  constructor({ onProgress = () => {} } = {}) {
    this.onProgress = onProgress;
    this.worker = null;
    this.readyPromise = null;
    this.pending = new Map();
    this.sequence = 0;
    this.ready = false;
  }

  prepare() {
    if (this.ready) return Promise.resolve();
    if (this.readyPromise) return this.readyPromise;

    try {
      this.worker = new Worker(new URL('./maia-worker.js', import.meta.url), { type: 'module' });
    } catch (error) {
      this.readyPromise = Promise.reject(error);
      this.readyPromise.catch(() => {});
      return this.readyPromise;
    }
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
      this.bootTimer = setTimeout(() => {
        this.fail(new Error('Maia braucht zu lange zum Laden. Bitte erneut versuchen.'));
      }, 240000);
    });

    this.worker.onmessage = ({ data }) => this.handleMessage(data);
    this.worker.onerror = event => this.fail(new Error(event.message || 'Der Maia-Worker ist abgestürzt.'));
    this.worker.onmessageerror = () => this.fail(new Error('Die Antwort des Maia-Workers konnte nicht gelesen werden.'));
    this.worker.postMessage({ type: 'init' });
    return this.readyPromise;
  }

  handleMessage(data) {
    if (data.type === 'progress') {
      this.onProgress(data);
      return;
    }
    if (data.type === 'ready') {
      clearTimeout(this.bootTimer);
      this.ready = true;
      this.resolveReady?.();
      this.resolveReady = null;
      this.rejectReady = null;
      return;
    }
    if (data.type === 'error') {
      const error = new Error(data.message || 'Unbekannter Maia-Fehler.');
      if (data.id === undefined) {
        this.fail(error);
      } else {
        const pending = this.pending.get(data.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(data.id);
          pending.reject(error);
        }
      }
      return;
    }
    if (data.type === 'prediction') {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(data.id);
      pending.resolve(data);
    }
  }

  predict(args) {
    return this.prepare().then(() => new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Maia hat auf diesen Zug nicht rechtzeitig geantwortet.'));
      }, 60000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.worker.postMessage({ type: 'predict', id, args });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    }));
  }

  fail(error) {
    clearTimeout(this.bootTimer);
    this.ready = false;
    this.rejectReady?.(error);
    this.resolveReady = null;
    this.rejectReady = null;
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.readyPromise = null;
  }

  release() {
    this.fail(new Error('Maia wurde beendet.'));
  }
}
