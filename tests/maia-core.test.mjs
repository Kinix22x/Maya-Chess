import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeHistory, mirrorUciMove, maiaMoveIndex, chooseMaiaMove } from '../src/js/engine/maia-core.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BLACK_TO_MOVE = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1';

test('Maia encoder returns the expected 64 x 97 float tensor', () => {
  const tokens = encodeHistory([START]);
  assert.equal(tokens.length, 64 * 97);
  assert.equal(tokens[3], 1); // White rook on a1.
  assert.equal(tokens[56 * 97 + 9], 1); // Black rook on a8.
  assert.equal(tokens[96], 0); // Reserved channel stays zero.
});

test('black-to-move encoding rotates ranks and swaps piece ownership channels', () => {
  const tokens = encodeHistory([BLACK_TO_MOVE]);
  assert.equal(tokens[3], 1); // Black rook on a8 becomes own rook at oriented a1.
  assert.equal(tokens[56 * 97 + 9], 1); // White rook on a1 becomes opponent rook.
});

test('history mode pads to eight frames and uses the latest eight', () => {
  const tokens = encodeHistory([START, BLACK_TO_MOVE], true);
  assert.equal(tokens.length, 64 * 97);
  assert.equal(tokens[3], 1); // Oldest frame after left-padding.
  assert.equal(tokens[5 * 12 + 3], 1); // Sixth frame repeats the first position.
  assert.equal(tokens[6 * 12 + 3], 1); // Seventh frame is the first actual history position.
  assert.equal(tokens[56 * 97 + 7 * 12 + 9], 1); // Latest frame is black-to-move; white rook is opponent.
});

test('Maia move vocabulary indexes match upstream reference values', () => {
  assert.equal(maiaMoveIndex('e7e5', true), 796);
  assert.equal(maiaMoveIndex('a7a8q', false), 4096);
  assert.equal(maiaMoveIndex('h7h8n', false), 4351);
  assert.equal(mirrorUciMove('e7e5'), 'e2e4');
});

test('move mapping rejects malformed UCI notation', () => {
  assert.throws(() => maiaMoveIndex('e2e9'));
});

test('Maia sampling can only return a move provided by the legal move generator', () => {
  const chess = {
    turn: () => 'w',
    moves: () => [
      { from: 'e2', to: 'e4', san: 'e4' },
      { from: 'd2', to: 'd4', san: 'd4' }
    ]
  };
  const logits = new Float32Array(4352).fill(-100);
  logits[maiaMoveIndex('a1a8')] = 1000; // Illegal move is deliberately highest.
  logits[maiaMoveIndex('e2e4')] = -5;
  logits[maiaMoveIndex('d2d4')] = -10;
  const move = chooseMaiaMove(chess, logits, { temperature: 0 });
  assert.equal(move.from, 'e2');
  assert.equal(move.to, 'e4');
});

test('Maia sampling returns null when there are no legal moves', () => {
  const chess = { turn: () => 'w', moves: () => [] };
  assert.equal(chooseMaiaMove(chess, new Float32Array(4352)), null);
});

test('Maia sampling rejects malformed policy sizes', () => {
  const chess = { turn: () => 'w', moves: () => [] };
  assert.throws(() => chooseMaiaMove(chess, new Float32Array(100)));
});

test('Maia sampling maps black-to-move legal moves through rank mirroring', () => {
  const chess = {
    turn: () => 'b',
    moves: () => [
      { from: 'e7', to: 'e5', san: 'e5' },
      { from: 'd7', to: 'd5', san: 'd5' }
    ]
  };
  const logits = new Float32Array(4352).fill(-100);
  logits[maiaMoveIndex('e7e5', true)] = 20;
  logits[maiaMoveIndex('d7d5', true)] = -2;
  const move = chooseMaiaMove(chess, logits, { temperature: 0 });
  assert.equal(move.from, 'e7');
  assert.equal(move.to, 'e5');
});
