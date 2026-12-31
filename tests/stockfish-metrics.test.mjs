import test from 'node:test';
import assert from 'node:assert/strict';
import { accuracyFromCentipawnLoss, classifyCentipawnLoss, centipawnLossFromSideToMoveScores } from '../src/js/engine/stockfish-client.js';

test('Stockfish accuracy decreases smoothly with centipawn loss', () => {
  assert.equal(accuracyFromCentipawnLoss(0), 100);
  assert.ok(accuracyFromCentipawnLoss(100) < accuracyFromCentipawnLoss(50));
  assert.ok(accuracyFromCentipawnLoss(500) < accuracyFromCentipawnLoss(100));
  assert.equal(accuracyFromCentipawnLoss(-10), 100);
  assert.ok(accuracyFromCentipawnLoss(100000) >= 0);
});

test('Stockfish move classification uses stable documented thresholds', () => {
  assert.equal(classifyCentipawnLoss(0), 'Sehr gut');
  assert.equal(classifyCentipawnLoss(19.9), 'Sehr gut');
  assert.equal(classifyCentipawnLoss(20), 'Gut');
  assert.equal(classifyCentipawnLoss(60), 'Ungenauigkeit');
  assert.equal(classifyCentipawnLoss(120), 'Fehler');
  assert.equal(classifyCentipawnLoss(250), 'Patzer');
});

test('Stockfish metrics reject non-finite values', () => {
  assert.throws(() => accuracyFromCentipawnLoss(Number.NaN), TypeError);
  assert.throws(() => classifyCentipawnLoss(Number.POSITIVE_INFINITY), TypeError);
});

test('centipawn loss correctly converts alternating side-to-move perspectives', () => {
  // White is +1.00 before its move; after the move Black sees -0.50.
  assert.equal(centipawnLossFromSideToMoveScores(100, -50), 50);
  // A move that turns +1.00 for White into +2.00 for Black loses 3 pawns.
  assert.equal(centipawnLossFromSideToMoveScores(100, 200), 300);
  // An improvement over the static evaluation is not negative loss.
  assert.equal(centipawnLossFromSideToMoveScores(100, -150), 0);
  assert.throws(() => centipawnLossFromSideToMoveScores(Number.NaN, 0), TypeError);
});

test('worker errors reject pending Stockfish analysis promptly', async () => {
  const previousWorker = globalThis.Worker;
  class FakeWorker {
    listeners = {};
    addEventListener(type, callback) { this.listeners[type] = callback; }
    postMessage() {}
    terminate() {}
  }
  globalThis.Worker = FakeWorker;
  try {
    const { StockfishClient } = await import('../src/js/engine/stockfish-client.js?worker-error-test');
    const client = new StockfishClient();
    const pending = client.analyseFen('startpos');
    await Promise.resolve();
    client.worker.listeners.error({ message: 'simulated worker failure' });
    await assert.rejects(pending, /simulated worker failure/);
    client.destroy();
  } finally {
    if (previousWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = previousWorker;
  }
});
