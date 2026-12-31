import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeHistory, mirrorUciMove, maiaMoveIndex, chooseMaiaMove, chooseMaiaMoveFromLegalMoves } from '../src/js/engine/maia-core.js';
import { nextWhiteOpeningMove, advanceOpeningLine } from '../src/js/features/opening-line.js';
import { chooseEnginePoolConfig, selectLeastQueuedWorker } from '../src/js/engine/maia-client.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BLACK_TO_MOVE = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1';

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

function tensorHash(tokens) {
  return createHash('sha256')
    .update(Buffer.from(tokens.buffer, tokens.byteOffset, tokens.byteLength))
    .digest('hex');
}

test('opening script stops when Maia Black deviates from the prescribed line', () => {
  const line = [
    { color: 'w', san: 'e4' },
    { color: 'b', san: 'e5' },
    { color: 'w', san: 'Nf3' },
    { color: 'b', san: 'Nc6' },
    { color: 'w', san: 'Bc4' }
  ];
  assert.deepEqual(nextWhiteOpeningMove(line, 0), line[0]);
  const afterWhite = advanceOpeningLine(line, 0, line[0]);
  assert.equal(afterWhite, 1);
  assert.equal(advanceOpeningLine(line, afterWhite, { color: 'b', san: 'd5' }), line.length);
  assert.equal(nextWhiteOpeningMove(line, line.length), null);
});

test('opening script continues only after the expected Black reply', () => {
  const line = [
    { color: 'w', san: 'e4' },
    { color: 'b', san: 'e5' },
    { color: 'w', san: 'Nf3' }
  ];
  const afterWhite = advanceOpeningLine(line, 0, line[0]);
  const afterBlack = advanceOpeningLine(line, afterWhite, line[1]);
  assert.equal(afterBlack, 2);
  assert.deepEqual(nextWhiteOpeningMove(line, afterBlack), line[2]);
});

test('Maia encoder returns the expected 64 x 97 float tensor', () => {
  const tokens = encodeHistory([START]);
  assert.equal(tokens.length, 64 * 97);
  assert.equal(tokens[3], 1); // White rook on a1.
  assert.equal(tokens[56 * 97 + 9], 1); // Black rook on a8.
  assert.equal(tokens[96], 0); // Reserved channel stays zero.
});

test('history-disabled fast path is byte-identical to eight repeated history frames', () => {
  assert.deepEqual(encodeHistory([START], false), encodeHistory([START], true));
});

test('reusable Maia encoder output is overwritten in place without changing bytes', () => {
  const output = new Float32Array(64 * 97).fill(7);
  const returned = encodeHistory([START], false, output);
  assert.equal(returned, output);
  assert.deepEqual(returned, encodeHistory([START], false));
  output.fill(9);
  encodeHistory([BLACK_TO_MOVE], false, output);
  assert.deepEqual(output, encodeHistory([BLACK_TO_MOVE], false));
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

test('worker-side legal-move sampling matches main-thread sampling exactly', () => {
  const chess = {
    turn: () => 'w',
    moves: () => [
      { from: 'e2', to: 'e4', san: 'e4' },
      { from: 'd2', to: 'd4', san: 'd4' },
      { from: 'g1', to: 'f3', san: 'Nf3' }
    ]
  };
  const logits = new Float32Array(4352).fill(-100);
  logits[maiaMoveIndex('e2e4')] = 2.5;
  logits[maiaMoveIndex('d2d4')] = 1.5;
  logits[maiaMoveIndex('g1f3')] = 0.5;
  const options = { temperature: 1, topP: 1, random: () => 0.42 };
  const expected = chooseMaiaMove(chess, logits, options);
  const actual = chooseMaiaMoveFromLegalMoves(
    chess.moves({ verbose: true }),
    chess.turn() === 'b',
    logits,
    options
  );
  assert.deepEqual(actual, expected);
});

test('worker-side legal-move sampling preserves black move mirroring', () => {
  const legalMoves = [
    { from: 'e7', to: 'e5', san: 'e5' },
    { from: 'd7', to: 'd5', san: 'd5' }
  ];
  const logits = new Float32Array(4352).fill(-100);
  logits[maiaMoveIndex('e7e5', true)] = 20;
  logits[maiaMoveIndex('d7d5', true)] = -2;
  const move = chooseMaiaMoveFromLegalMoves(legalMoves, true, logits, { temperature: 0 });
  assert.equal(move.from, 'e7');
  assert.equal(move.to, 'e5');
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

test('Maia FEN encoder matches upstream 5M history golden fixture SHA-256', () => {
  const tokens = encodeHistory(GOLDEN_HISTORY, true);
  assert.equal(tensorHash(tokens), 'c4ff440a8d0a1324d12017b307bf0f22485e79ae68f03da61b4880884ddf5a9e');
});

test('Maia FEN encoder matches upstream 5M current-position golden fixture SHA-256', () => {
  const tokens = encodeHistory(GOLDEN_HISTORY, false);
  assert.equal(tensorHash(tokens), 'bb8e6645cead270e850b15b36847bb772970426d6cae36c4c26e2befcf3346db');
});


test('Maia WDL logits are converted from side-to-move to White perspective', async () => {
  const { maiaWdlForWhite } = await import('../src/js/engine/maia-core.js');
  const whiteToMove = maiaWdlForWhite([0, 0, 4], 'w');
  assert.ok(whiteToMove.win > 0.96);
  assert.ok(whiteToMove.whiteScore > 0.96);
  const blackToMove = maiaWdlForWhite([0, 0, 4], 'b');
  assert.ok(blackToMove.loss > 0.96);
  assert.ok(blackToMove.whiteScore < 0.04);
});

test('Maia WDL conversion rejects invalid values and turns', async () => {
  const { maiaWdlForWhite } = await import('../src/js/engine/maia-core.js');
  assert.throws(() => maiaWdlForWhite([1, 2], 'w'));
  assert.throws(() => maiaWdlForWhite([1, NaN, 2], 'w'));
  assert.throws(() => maiaWdlForWhite([1, 2, 3], 'x'));
});


test('Android Maia pool scales to four sessions on high-memory high-core devices', () => {
  const android = 'Mozilla/5.0 (Linux; Android 17) Gecko/162.0 Firefox/162.0';
  assert.deepEqual(
    chooseEnginePoolConfig({
      parallelGames: 8,
      hardwareConcurrency: 8,
      deviceMemory: 8,
      userAgent: android,
      crossOriginIsolated: false,
      sharedArrayBufferAvailable: false
    }),
    { workerCount: 4, threadsPerWorker: 1, isolated: false }
  );
  assert.deepEqual(
    chooseEnginePoolConfig({
      parallelGames: 8,
      hardwareConcurrency: 8,
      deviceMemory: 0,
      userAgent: android,
      crossOriginIsolated: false,
      sharedArrayBufferAvailable: false
    }),
    { workerCount: 3, threadsPerWorker: 1, isolated: false }
  );
  assert.deepEqual(
    chooseEnginePoolConfig({
      parallelGames: 8,
      hardwareConcurrency: 6,
      deviceMemory: 4,
      userAgent: android,
      crossOriginIsolated: false,
      sharedArrayBufferAvailable: false
    }),
    { workerCount: 2, threadsPerWorker: 1, isolated: false }
  );
  assert.deepEqual(
    chooseEnginePoolConfig({
      parallelGames: 8,
      hardwareConcurrency: 4,
      deviceMemory: 4,
      userAgent: android,
      crossOriginIsolated: true,
      sharedArrayBufferAvailable: true
    }),
    { workerCount: 1, threadsPerWorker: 4, isolated: true }
  );
});

test('desktop Maia pool respects the four-thread budget across sessions', () => {
  assert.deepEqual(
    chooseEnginePoolConfig({
      parallelGames: 16,
      hardwareConcurrency: 16,
      deviceMemory: 16,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0',
      crossOriginIsolated: true,
      sharedArrayBufferAvailable: true
    }),
    { workerCount: 4, threadsPerWorker: 1, isolated: true }
  );
  assert.deepEqual(
    chooseEnginePoolConfig({
      parallelGames: 8,
      hardwareConcurrency: 8,
      deviceMemory: 16,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0',
      crossOriginIsolated: true,
      sharedArrayBufferAvailable: true
    }),
    { workerCount: 2, threadsPerWorker: 2, isolated: true }
  );
});

test('Maia worker scheduling selects the least queued session and round-robins ties', () => {
  assert.equal(selectLeastQueuedWorker([0, 0], 0), 0);
  assert.equal(selectLeastQueuedWorker([1, 0], 0), 1);
  assert.equal(selectLeastQueuedWorker([2, 1, 1], 2), 2);
  assert.equal(selectLeastQueuedWorker([1, 1, 1], 1), 1);
  assert.throws(() => selectLeastQueuedWorker([], 0));
});
