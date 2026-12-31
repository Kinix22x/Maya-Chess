import test from 'node:test';
import assert from 'node:assert/strict';
import { accuracyFromCentipawnLoss, classifyCentipawnLoss } from '../src/js/engine/stockfish-client.js';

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
