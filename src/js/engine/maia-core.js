// Copyright 2026 Mobile Maia contributors.
// SPDX-License-Identifier: AGPL-3.0-only
// Maia-3 FEN/history encoding and move-policy mapping, adapted from:
// https://github.com/Dash1971/mobilemaia.org
// https://github.com/Dash1971/maia-chess-android

/**
 * Encodes the eight board frames expected by Maia-3.
 * Each frame is oriented for its own side to move. With history disabled,
 * the current board is repeated eight times, matching the released default.
 */
function writeFenFrames(tokens, fen, frames) {
  const fields = String(fen).trim().split(/\s+/);
  const placement = fields[0];
  const side = fields[1];
  if (!placement || (side !== 'w' && side !== 'b')) {
    throw new Error('Invalid FEN passed to Maia.');
  }

  const blackToMove = side === 'b';
  const ranks = placement.split('/');
  if (ranks.length !== 8) throw new Error('Invalid FEN board layout.');

  ranks.forEach((rank, rankIndex) => {
    let file = 0;
    for (const symbol of rank) {
      if (/^[1-8]$/.test(symbol)) {
        file += Number(symbol);
        continue;
      }

      const piece = 'pnbrqk'.indexOf(symbol.toLowerCase());
      if (piece < 0 || file > 7) throw new Error('Invalid FEN piece placement.');

      const square = (blackToMove ? rankIndex : 7 - rankIndex) * 8 + file;
      const isOwnPiece = (symbol === symbol.toUpperCase()) !== blackToMove;
      const channel = piece + (isOwnPiece ? 0 : 6);
      for (const frame of frames) tokens[square * 97 + frame * 12 + channel] = 1;
      file++;
    }
    if (file !== 8) throw new Error('Invalid FEN rank width.');
  });
}

/**
 * Encodes the eight board frames expected by Maia-3.
 * With history disabled, one FEN is parsed once and copied into all eight frames.
 * With history enabled, the most recent eight frames are encoded separately.
 */
export function encodeHistory(positions, useHistory = false, output = null) {
  if (!Array.isArray(positions) || positions.length === 0) {
    throw new Error('Maia needs at least one FEN position.');
  }

  const tokens = output ?? new Float32Array(64 * 97);
  if (!(tokens instanceof Float32Array) || tokens.length !== 64 * 97) {
    throw new Error('Maia encoder output must be a 64 x 97 Float32Array.');
  }
  tokens.fill(0);
  if (!useHistory) {
    writeFenFrames(tokens, positions[positions.length - 1], [0, 1, 2, 3, 4, 5, 6, 7]);
    return tokens;
  }

  const window = positions.slice(-8);
  while (window.length < 8) window.unshift(window[0]);
  window.forEach((fen, frame) => writeFenFrames(tokens, fen, [frame]));
  return tokens;
}

export function mirrorUciMove(uci) {
  if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
    throw new Error(`Invalid UCI move: ${uci}`);
  }
  const mirrorSquare = square => square[0] + String(9 - Number(square[1]));
  return mirrorSquare(uci.slice(0, 2)) + mirrorSquare(uci.slice(2, 4)) + uci.slice(4);
}

/** Returns the exact index in Maia's 4,352-entry move policy vocabulary. */
export function maiaMoveIndex(uci, blackToMove = false) {
  if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
    throw new Error(`Invalid UCI move: ${uci}`);
  }
  const normalized = blackToMove ? mirrorUciMove(uci) : uci;
  if (normalized.length === 5) {
    const fromFile = normalized.charCodeAt(0) - 97;
    const toFile = normalized.charCodeAt(2) - 97;
    const promotion = { q: 0, r: 1, b: 2, n: 3 }[normalized[4]];
    return 4096 + ((fromFile * 8 + toFile) * 4 + promotion);
  }
  const squareIndex = square => (square.charCodeAt(0) - 97) + (Number(square[1]) - 1) * 8;
  return squareIndex(normalized.slice(0, 2)) * 64 + squareIndex(normalized.slice(2, 4));
}

/**
 * Samples only from chess.js legal moves. Temperature and Top-P are applied
 * after mapping each legal UCI move to the Maia policy vector.
 */
export function chooseMaiaMoveFromLegalMoves(legalMoves, blackToMove, logits, {
  temperature = 1.0,
  topP = 0.95,
  random = Math.random
} = {}) {
  if (!logits || logits.length !== 4352) {
    throw new Error('Maia returned an invalid 4,352-value move policy.');
  }
  if (!Array.isArray(legalMoves)) throw new Error('Legal move list is invalid.');
  if (!legalMoves.length) return null;

  const scored = legalMoves.map(move => {
    const uci = move.from + move.to + (move.promotion || '');
    const index = maiaMoveIndex(uci, blackToMove);
    const logit = Number(logits[index]);
    if (!Number.isFinite(logit)) throw new Error('Maia returned a non-finite move value.');
    return { move, uci, logit };
  });

  if (temperature <= 0) {
    scored.sort((a, b) => b.logit - a.logit || a.uci.localeCompare(b.uci));
    return scored[0].move;
  }

  const safeTemperature = Math.min(1, Math.max(0.001, temperature));
  const safeTopP = Math.min(1, Math.max(0, topP));
  const maxLogit = Math.max(...scored.map(item => item.logit));
  const weighted = scored.map(item => ({
    ...item,
    weight: Math.exp(item.logit / safeTemperature - maxLogit / safeTemperature)
  })).sort((a, b) => b.weight - a.weight || a.uci.localeCompare(b.uci));

  const fullTotal = weighted.reduce((sum, item) => sum + item.weight, 0);
  const nucleus = [];
  let cumulative = 0;
  for (const item of weighted) {
    nucleus.push(item);
    cumulative += item.weight / fullTotal;
    if (safeTopP < 1 && cumulative >= safeTopP) break;
  }

  const total = nucleus.reduce((sum, item) => sum + item.weight, 0);
  let target = Math.min(0.999999999999, Math.max(0, random())) * total;
  for (const item of nucleus) {
    target -= item.weight;
    if (target <= 0) return item.move;
  }
  return nucleus[nucleus.length - 1].move;
}

export function chooseMaiaMove(chess, logits, options = {}) {
  return chooseMaiaMoveFromLegalMoves(
    chess.moves({ verbose: true }),
    chess.turn() === 'b',
    logits,
    options
  );
}

export async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}


/**
 * Converts Maia-3 value logits [loss, draw, win] for the side to move
 * into White-perspective W/D/L probabilities. This is a model estimate,
 * not a searched centipawn evaluation.
 */
export function maiaWdlForWhite(values, sideToMove) {
  if (!values || values.length !== 3 || !Array.from(values).every(Number.isFinite)) {
    throw new Error('Maia returned invalid value logits.');
  }
  if (sideToMove !== 'w' && sideToMove !== 'b') {
    throw new Error('Invalid side-to-move for Maia WDL conversion.');
  }
  const max = Math.max(...values);
  const exp = Array.from(values, value => Math.exp(value - max));
  const sum = exp.reduce((total, value) => total + value, 0);
  if (!Number.isFinite(sum) || sum <= 0) throw new Error('Maia returned invalid WDL probabilities.');
  const [loss, draw, win] = exp.map(value => value / sum);
  const white = sideToMove === 'w'
    ? { win, draw, loss }
    : { win: loss, draw, loss: win };
  return { ...white, whiteScore: white.win + white.draw * 0.5 };
}
