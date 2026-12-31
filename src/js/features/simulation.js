import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js';
import { BUILTIN_OPENINGS } from '../opening-data.js';
import { getCustomOpenings } from '../storage.js';
import { MAIA_CONFIG, toMaiaElo } from '../engine/maia-config.js';
import { MaiaClient, chooseEnginePoolConfig } from '../engine/maia-client.js';
import { maiaWdlForWhite } from '../engine/maia-core.js';
import { nextWhiteOpeningMove, advanceOpeningLine } from './opening-line.js';

const $ = selector => document.querySelector(selector);
const DB_NAME = 'maya-opening-research';
const DB_VERSION = 1;
const MAX_PLIES = 500;
const DEFAULT_OPENINGS = new Set(['italian', 'ruy-lopez', 'scotch']);
const PIECES = {
  w: { k: '♔', q: '♕', r: '♖', b: '♗', n: '♘', p: '♙' },
  b: { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
};

let db;
let engine;
let enginePoolKey = null;
let currentRun = null;
let running = false;
let pauseRequested = false;
let wakeLock = null;
let currentGames = [];
let archiveOpeningId = '';
let archiveView = null;
let activeGameCount = 0;
let completionQueue = Promise.resolve();

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('Dieser Browser unterstützt IndexedDB nicht. Die Simulation benötigt lokalen Speicher.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('runs')) {
        database.createObjectStore('runs', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('games')) {
        const games = database.createObjectStore('games', { keyPath: 'id' });
        games.createIndex('byRun', 'runId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Datenbank konnte nicht geöffnet werden.'));
  });
}

function getAll(storeName) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly');
    const request = transaction.objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function getGamesForRun(runId) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('games', 'readonly');
    const request = transaction.objectStore('games').index('byRun').getAll(runId);
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function saveRun(run) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('runs', 'readwrite');
    transaction.objectStore('runs').put(run);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Speichern abgebrochen.'));
  });
}

function commitCompletedGame(run, game) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['runs', 'games'], 'readwrite');
    transaction.objectStore('games').add(game);
    transaction.objectStore('runs').put(run);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Die Partie konnte nicht dauerhaft gespeichert werden.'));
  });
}

function randomSeed() {
  const values = new Uint32Array(1);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(values);
  else values[0] = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  return values[0] >>> 0;
}

function seedFromText(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function openingLineMoves(opening) {
  const parsed = new Chess();
  if (opening.moves?.trim()) parsed.loadPgn(opening.moves.trim() + ' *');
  return parsed.history({ verbose: true }).map(move => ({
    color: move.color,
    san: move.san
  }));
}

function makeEmptyStats(total) {
  return { total, completed: 0, whiteWins: 0, draws: 0, blackWins: 0, capped: 0 };
}

function makeRun(openings, chessComRapidElo, gamesPerOpening, speedMode, parallelGames) {
  const elo = toMaiaElo(chessComRapidElo);
  const now = new Date().toISOString();
  return {
    id: 'run-' + Date.now() + '-' + randomSeed().toString(16),
    seed: randomSeed(),
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    status: 'ready',
    elo,
    chessComRapidElo,
    gamesPerOpening,
    speedMode,
    parallelGames,
    model: MAIA_CONFIG.model.id,
    modelSha256: MAIA_CONFIG.model.sha256,
    sampling: { ...MAIA_CONFIG.sampling },
    useHistory: false,
    totalDurationMs: 0,
    averageGameDurationMs: null,
    inferenceCount: 0,
    totalInferenceMs: 0,
    totalModelInferenceMs: 0,
    totalInferenceQueueWaitMs: 0,
    openings: openings.map(opening => ({
      id: opening.id,
      name: opening.name,
      moves: opening.moves || '',
      ...makeEmptyStats(gamesPerOpening)
    }))
  };
}

function totalCompleted(run) {
  return run.openings.reduce((sum, opening) => sum + opening.completed, 0);
}

function totalTarget(run) {
  return run.openings.reduce((sum, opening) => sum + opening.total, 0);
}

function settledCount(stats) {
  return stats.whiteWins + stats.draws + stats.blackWins;
}

function scorePercent(stats) {
  const settled = settledCount(stats);
  return settled ? ((stats.whiteWins + stats.draws * 0.5) / settled) * 100 : null;
}

function formatMilliseconds(milliseconds) {
  const value = Math.max(0, Number(milliseconds) || 0);
  return value >= 1000 ? (value / 1000).toFixed(2) + ' s' : Math.round(value) + ' ms';
}

function formatDuration(milliseconds) {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return hours + ' Std. ' + minutes + ' Min.';
  if (minutes) return minutes + ' Min. ' + seconds + ' Sek.';
  return seconds + ' Sek.';
}

function setStatus(title, detail, tone = 'neutral') {
  $('#simulation-status').textContent = title;
  $('#simulation-detail').textContent = detail;
  $('#simulation-status').dataset.tone = tone;
}

function renderOpeningsPicker() {
  const container = $('#opening-picker');
  const openings = [...BUILTIN_OPENINGS, ...getCustomOpenings()];
  container.replaceChildren();
  openings.forEach(opening => {
    const label = document.createElement('label');
    label.className = 'opening-check';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = opening.id;
    checkbox.checked = DEFAULT_OPENINGS.has(opening.id);
    const copy = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = opening.name;
    const moves = document.createElement('small');
    moves.textContent = opening.moves || 'Normale Startposition';
    copy.append(name, moves);
    label.append(checkbox, copy);
    container.append(label);
  });

  const elo = $('#simulation-elo');
  for (let value = 600; value <= 2200; value += 200) {
    const option = document.createElement('option');
    option.value = String(value);
    option.textContent = value + ' Chess.com Rapid';
    if (value === 1200) option.selected = true;
    elo.append(option);
  }
  $('#select-all-openings').addEventListener('click', () => {
    container.querySelectorAll('input[type="checkbox"]').forEach(input => { input.checked = true; });
  });
  $('#select-default-openings').addEventListener('click', () => {
    container.querySelectorAll('input[type="checkbox"]').forEach(input => { input.checked = DEFAULT_OPENINGS.has(input.value); });
  });
}

function renderRunButtons() {
  const active = currentRun && ['ready', 'running', 'paused', 'error'].includes(currentRun.status);
  const completed = currentRun?.status === 'completed';
  $('#start-simulation').hidden = Boolean(active && !completed);
  $('#resume-simulation').hidden = !(currentRun && ['ready', 'paused', 'error'].includes(currentRun.status));
  $('#pause-simulation').hidden = !(currentRun && currentRun.status === 'running');
  $('#export-csv').disabled = !currentRun || totalCompleted(currentRun) === 0;
  $('#export-pgn').disabled = !currentRun || totalCompleted(currentRun) === 0;
}

function renderOpeningStats() {
  const body = $('#opening-results');
  body.replaceChildren();
  if (!currentRun) return;
  currentRun.openings.forEach(opening => {
    const row = document.createElement('tr');
    if (currentRun.currentOpeningId === opening.id && running) row.classList.add('is-current');
    const name = document.createElement('th');
    name.scope = 'row';
    name.textContent = opening.name;
    const completed = document.createElement('td');
    completed.textContent = opening.completed + ' / ' + opening.total;
    const score = document.createElement('td');
    const pct = scorePercent(opening);
    score.textContent = pct === null ? '—' : pct.toFixed(1) + ' %';
    const record = document.createElement('td');
    record.textContent = opening.whiteWins + ' / ' + opening.draws + ' / ' + opening.blackWins;
    const capped = document.createElement('td');
    capped.textContent = opening.capped ? String(opening.capped) : '—';
    row.append(name, completed, score, record, capped);
    body.append(row);
  });
}

function renderRun() {
  if (!currentRun) {
    $('#completed-count').textContent = '0';
    $('#target-count').textContent = '0';
    $('#white-score').textContent = '—';
    $('#record-count').textContent = '0 / 0 / 0';
    $('#progress-fill').style.width = '0%';
    $('#progress-label').textContent = 'Noch keine Simulation gestartet';
    $('#opening-results').replaceChildren();
    renderRunButtons();
    return;
  }

  const completed = totalCompleted(currentRun);
  const target = totalTarget(currentRun);
  const allStats = currentRun.openings.reduce((sum, item) => ({
    whiteWins: sum.whiteWins + item.whiteWins,
    draws: sum.draws + item.draws,
    blackWins: sum.blackWins + item.blackWins,
    capped: sum.capped + item.capped
  }), { whiteWins: 0, draws: 0, blackWins: 0, capped: 0 });
  const pct = target ? completed / target * 100 : 0;
  const score = scorePercent(allStats);
  const remaining = Math.max(0, target - completed);
  const eta = currentRun.averageGameDurationMs && remaining > 0
    ? 'Geschätzte Restzeit: ' + formatDuration(currentRun.averageGameDurationMs * remaining / Math.max(1, currentRun.parallelGames || 1))
    : completed === target && target > 0 ? 'Alle geplanten Partien beendet' : 'Restzeit wird nach der ersten Partie geschätzt';
  const inferenceSummary = currentRun.inferenceCount
    ? 'Ø Zugberechnung ' + formatMilliseconds(currentRun.totalInferenceMs / currentRun.inferenceCount) +
      ' · Modell ' + formatMilliseconds(currentRun.totalModelInferenceMs / currentRun.inferenceCount) +
      ' · Wartezeit/Transfer ' + formatMilliseconds(currentRun.totalInferenceQueueWaitMs / currentRun.inferenceCount)
    : '';

  $('#completed-count').textContent = completed.toLocaleString('de-DE');
  $('#target-count').textContent = target.toLocaleString('de-DE');
  $('#white-score').textContent = score === null ? '—' : score.toFixed(1) + ' %';
  $('#record-count').textContent = allStats.whiteWins + ' / ' + allStats.draws + ' / ' + allStats.blackWins;
  $('#progress-fill').style.width = pct + '%';
  $('#progress-label').textContent = pct.toFixed(1) + ' % abgeschlossen · Chess.com Rapid ' + (currentRun.chessComRapidElo ?? 'unbekannt');
  $('#eta-label').textContent = inferenceSummary ? eta + ' · ' + inferenceSummary : eta;
  $('#run-meta').textContent = currentRun.openings.length + ' Eröffnungen · ' + currentRun.gamesPerOpening +
    ' Partien je Eröffnung · ' + (currentRun.parallelGames || 1) + ' parallele Partien · ' +
    (currentRun.engineWorkerCount ? currentRun.engineWorkerCount + ' Maia-Worker · ' : 'Engine adaptiv · ') +
    (currentRun.threadsPerWorker || 1) + ' WASM-Thread(s) je Worker · Chess.com Rapid ' +
    (currentRun.chessComRapidElo ?? 'unbekannt') + ' · Maia-Eingabe ' + currentRun.elo;
  if (allStats.capped) {
    $('#capped-note').hidden = false;
    $('#capped-note').textContent = allStats.capped + ' Partie(n) erreichten das Sicherheitslimit von ' + MAX_PLIES +
      ' Halbzügen. Diese werden nicht in die Gewinn-/Remis-/Verlustquote eingerechnet.';
  } else {
    $('#capped-note').hidden = true;
  }
  renderOpeningStats();
  renderRunButtons();
}

function renderLiveBoard(chess, selector = '#live-board') {
  const board = $(selector);
  const rows = chess.board();
  const history = chess.history({ verbose: true });
  const lastMove = history.at(-1);
  board.replaceChildren();
  rows.forEach((row, rowIndex) => row.forEach((piece, columnIndex) => {
    const squareName = 'abcdefgh'[columnIndex] + String(8 - rowIndex);
    const square = document.createElement('div');
    square.className = 'simulation-square ' + ((rowIndex + columnIndex) % 2 ? 'dark' : 'light');
    if (lastMove?.from === squareName) square.classList.add('last-from');
    if (lastMove?.to === squareName) square.classList.add('last-to');
    if (piece) {
      const glyph = document.createElement('span');
      glyph.className = piece.color === 'w' ? 'white-piece' : 'black-piece';
      glyph.textContent = PIECES[piece.color][piece.type];
      square.append(glyph);
    }
    if (columnIndex === 0) {
      const rank = document.createElement('small');
      rank.textContent = String(8 - rowIndex);
      square.append(rank);
    }
    if (rowIndex === 7) {
      const file = document.createElement('small');
      file.textContent = 'abcdefgh'[columnIndex];
      file.className = 'file-label';
      square.append(file);
    }
    board.append(square);
  }));
}

function renderEvaluation(evaluation) {
  const blackBar = $('#eval-black');
  const whiteBar = $('#eval-white');
  const score = $('#eval-white-score');
  const caption = $('#evaluation-caption');
  if (!evaluation) {
    blackBar.style.height = '50%';
    whiteBar.style.height = '50%';
    score.textContent = '—';
    caption.textContent = 'Maia-WDL wird nach der ersten Modellbewertung angezeigt. Kein Stockfish-Centpawnwert.';
    return;
  }
  const whitePct = Math.max(0, Math.min(100, evaluation.whiteScore * 100));
  blackBar.style.height = (100 - whitePct) + '%';
  whiteBar.style.height = whitePct + '%';
  score.textContent = Math.round(whitePct) + ' %';
  caption.textContent = 'Letzte Maia-3-WDL-Einschätzung vor ihrem Zug · Weiß: ' +
    Math.round(evaluation.win * 100) + ' % Sieg / ' +
    Math.round(evaluation.draw * 100) + ' % Remis / ' +
    Math.round(evaluation.loss * 100) + ' % Niederlage. Modellwert, keine Stockfish-Suche.';
}

function renderLiveMoves(chess, selector = '#live-moves') {
  const container = $(selector);
  const history = chess.history();
  container.replaceChildren();
  if (!history.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'Die Partie beginnt gleich …';
    container.append(empty);
    return;
  }
  for (let index = 0; index < history.length; index += 2) {
    const row = document.createElement('div');
    row.className = 'live-move-row';
    const number = document.createElement('span');
    number.textContent = (Math.floor(index / 2) + 1) + '.';
    const white = document.createElement('span');
    white.textContent = history[index] || '';
    const black = document.createElement('span');
    black.textContent = history[index + 1] || '';
    row.append(number, white, black);
    container.append(row);
  }
  container.scrollTop = container.scrollHeight;
}

function renderCurrentGame(chess, openingName, gameNumber, message, evaluation = null) {
  $('#current-opening').textContent = openingName || 'Noch keine Partie';
  $('#current-game-number').textContent = gameNumber ? 'Partie ' + gameNumber : '—';
  $('#current-turn').textContent = message || 'Wartet auf die nächste Partie';
  $('#current-ply').textContent = chess ? chess.history().length + ' Halbzüge' : '0 Halbzüge';
  if (chess) {
    renderLiveBoard(chess);
    renderLiveMoves(chess);
    renderEvaluation(evaluation);
  } else {
    $('#live-board').replaceChildren();
    $('#live-moves').replaceChildren();
    renderEvaluation(null);
  }
}

function makeFenHistory(chess) {
  return [chess.fen()];
}

function resultForGame(chess, wasCapped) {
  if (wasCapped) return { result: '*', outcome: 'capped', termination: 'Halbzuglimit' };
  if (chess.isCheckmate()) {
    return chess.turn() === 'b'
      ? { result: '1-0', outcome: 'whiteWins', termination: 'Schachmatt' }
      : { result: '0-1', outcome: 'blackWins', termination: 'Schachmatt' };
  }
  return { result: '1/2-1/2', outcome: 'draws', termination: 'Remis oder regelbedingtes Partieende' };
}

async function playGame(opening, gameNumber, elo, seed, speedMode = 'live') {
  const startedAt = performance.now();
  const chess = new Chess();
  const script = openingLineMoves(opening);
  let scriptIndex = 0;
  let capped = false;
  let latestEvaluation = null;
  let inferenceCount = 0;
  let inferenceDurationMs = 0;
  let modelInferenceDurationMs = 0;
  let inferenceQueueWaitMs = 0;
  const random = mulberry32(seed);
  if (speedMode !== 'max') renderCurrentGame(chess, opening.name, gameNumber, 'Startposition wird vorbereitet');
  if (speedMode === 'live') await new Promise(resolve => setTimeout(resolve, 30));

  while (!chess.isGameOver()) {
    if (chess.history().length >= MAX_PLIES) {
      capped = true;
      break;
    }

    let forcedWhiteMove = false;
    if (chess.turn() === 'w' && scriptIndex < script.length) {
      const expectedWhiteMove = nextWhiteOpeningMove(script, scriptIndex);
      if (!expectedWhiteMove) {
        // Black deviated from the supplied opening line. From this point,
        // both sides play freely instead of forcing an unrelated White move.
        scriptIndex = script.length;
      } else {
        try {
          chess.move(expectedWhiteMove.san);
          scriptIndex = advanceOpeningLine(script, scriptIndex, expectedWhiteMove);
          forcedWhiteMove = true;
        } catch {
          // The planned White move is no longer legal; end the opening script.
          scriptIndex = script.length;
        }
      }
    }

    if (!forcedWhiteMove) {
      const side = chess.turn() === 'w' ? 'Weiß' : 'Schwarz';
      if (speedMode === 'live') renderCurrentGame(chess, opening.name, gameNumber, 'Maia berechnet ' + side + ' …');
      const predictionStartedAt = performance.now();
      const prediction = await engine.predict({
        fenHistory: makeFenHistory(chess),
        elo,
        useHistory: false,
        legalMoves: chess.moves({ verbose: true }).map(({ from, to, promotion }) => ({ from, to, promotion })),
        blackToMove: chess.turn() === 'b',
        sampling: MAIA_CONFIG.sampling,
        randomValue: random()
      });
      inferenceCount += 1;
      inferenceDurationMs += Number.isFinite(prediction.roundTripMs)
        ? prediction.roundTripMs : performance.now() - predictionStartedAt;
      modelInferenceDurationMs += Number(prediction.elapsedMs) || 0;
      inferenceQueueWaitMs += Number(prediction.queueWaitMs) || 0;
      // Turbo+ is a throughput mode: skip UI-only WDL conversion on every ply.
      // The model's move policy and sampling remain exactly unchanged.
      const nextPly = chess.history().length + 1;
      if (speedMode === 'live' || (speedMode === 'turbo' && nextPly % 8 === 0)) {
        latestEvaluation = maiaWdlForWhite(prediction.values, chess.turn());
      }
      const move = prediction.move;
      if (!move) break;
      const request = { from: move.from, to: move.to };
      if (move.promotion) request.promotion = move.promotion;
      chess.move(request);
      if (chess.turn() === 'w' && scriptIndex < script.length) {
        const playedBlackMove = chess.history({ verbose: true }).at(-1);
        scriptIndex = advanceOpeningLine(script, scriptIndex, playedBlackMove);
      }
    }

    const lastMove = chess.history().at(-1);
    const isScripted = forcedWhiteMove;
    if (speedMode === 'live' || (speedMode === 'turbo' && chess.history().length % 8 === 0)) {
      renderCurrentGame(
        chess,
        opening.name,
        gameNumber,
        isScripted ? 'Weiß: vorgegebener Eröffnungszug' : 'Maia: ' + (lastMove ? lastMove.san : 'Zug'),
        latestEvaluation
      );
    }
    if (speedMode === 'live') await new Promise(resolve => setTimeout(resolve, 25));
  }

  const outcome = resultForGame(chess, capped);
  // Turbo+ is optimized for throughput: do not touch the live board for every
  // completed game. Live/Turbo still show the final position.
  if (speedMode !== 'max') {
    renderCurrentGame(chess, opening.name, gameNumber, 'Partie beendet · ' + outcome.result, latestEvaluation);
  }
  chess.header(
    'Event', 'Maya Chess Opening Pilot',
    'Site', 'Maya Chess',
    'White', 'Maia-3 5M',
    'Black', 'Maia-3 5M',
    'WhiteElo', String(MAIA_CONFIG.chessComRapidToMaia && Object.entries(MAIA_CONFIG.chessComRapidToMaia).find(([, mapped]) => mapped === elo)?.[0] || '?'),
    'BlackElo', String(MAIA_CONFIG.chessComRapidToMaia && Object.entries(MAIA_CONFIG.chessComRapidToMaia).find(([, mapped]) => mapped === elo)?.[0] || '?'),
    'MaiaInputElo', String(elo),
    'Opening', opening.name,
    'Result', outcome.result,
    'Termination', outcome.termination
  );
  return {
    pgn: chess.pgn(),
    result: outcome.result,
    outcome: outcome.outcome,
    termination: outcome.termination,
    plies: chess.history().length,
    seed,
    inferenceCount,
    inferenceDurationMs,
    modelInferenceDurationMs,
    inferenceQueueWaitMs,
    finishedAt: new Date().toISOString(),
    durationMs: performance.now() - startedAt
  };
}

function cloneRun(run) {
  // Runs contain only plain data; a shallow copy plus copied opening rows avoids
  // serializing the full run after every completed game.
  return { ...run, openings: run.openings.map(opening => ({ ...opening })) };
}

function persistCompletedGame(opening, gameNumber, gameResult) {
  // Completions are committed in one queue so concurrent games cannot overwrite
  // each other's counters or produce stale IndexedDB run snapshots.
  const task = completionQueue.then(async () => {
    const nextRun = cloneRun(currentRun);
    const nextOpening = nextRun.openings.find(item => item.id === opening.id);
    nextOpening.completed += 1;
    if (gameResult.outcome === 'whiteWins') nextOpening.whiteWins += 1;
    else if (gameResult.outcome === 'blackWins') nextOpening.blackWins += 1;
    else if (gameResult.outcome === 'draws') nextOpening.draws += 1;
    else nextOpening.capped += 1;
    nextRun.currentOpeningId = opening.id;
    nextRun.totalDurationMs = (nextRun.totalDurationMs || 0) + gameResult.durationMs;
    nextRun.averageGameDurationMs = nextRun.totalDurationMs / totalCompleted(nextRun);
    nextRun.inferenceCount = (nextRun.inferenceCount || 0) + (gameResult.inferenceCount || 0);
    nextRun.totalInferenceMs = (nextRun.totalInferenceMs || 0) + (gameResult.inferenceDurationMs || 0);
    nextRun.totalModelInferenceMs = (nextRun.totalModelInferenceMs || 0) + (gameResult.modelInferenceDurationMs || 0);
    nextRun.totalInferenceQueueWaitMs = (nextRun.totalInferenceQueueWaitMs || 0) + (gameResult.inferenceQueueWaitMs || 0);
    nextRun.updatedAt = new Date().toISOString();

    const game = {
      id: nextRun.id + ':' + opening.id + ':' + gameNumber,
      runId: nextRun.id,
      openingId: opening.id,
      openingName: opening.name,
      gameNumber,
      elo: nextRun.elo,
      chessComRapidElo: nextRun.chessComRapidElo,
      maiaElo: nextRun.elo,
      model: nextRun.model,
      modelSha256: nextRun.modelSha256,
      sampling: nextRun.sampling,
      useHistory: nextRun.useHistory,
      ...gameResult
    };

    await commitCompletedGame(nextRun, game);
    currentGames.push(game);
    currentRun = nextRun;
    // Keep durable per-game commits, but batch expensive dashboard updates.
    const fastMode = (currentRun.parallelGames || 1) > 1 || currentRun.speedMode === 'max' || currentRun.speedMode === 'turbo';
    const refreshUi = !fastMode || gameNumber === 1 || gameNumber % 10 === 0 ||
      nextOpening.completed === nextOpening.total;
    if (refreshUi) renderRun();
    if (refreshUi) renderArchiveViewer();
  });
  completionQueue = task.catch(() => {});
  return task;
}

async function obtainEngine(poolConfig) {
  const poolKey = poolConfig.workerCount + ':' + poolConfig.threadsPerWorker;
  if (engine && enginePoolKey !== poolKey) {
    engine.release();
    engine = null;
    enginePoolKey = null;
  }
  if (!engine) {
    engine = new MaiaClient({
      workerCount: poolConfig.workerCount,
      threadsPerWorker: poolConfig.threadsPerWorker,
      onProgress: info => {
        if (info.workerIndex > 0 && info.stage === 'download') return;
        const workerLabel = info.workerCount > 1
          ? ' · Maia-Sitzung ' + (info.workerIndex + 1) + '/' + info.workerCount
          : '';
        if (info.total) {
          const loaded = (info.loaded / 1e6).toFixed(1);
          const total = (info.total / 1e6).toFixed(1);
          setStatus('Maia wird geladen', loaded + ' von ' + total + ' MB · ' + (info.label || 'Engine-Dateien') + workerLabel, 'working');
        } else {
          setStatus('Maia wird vorbereitet', (info.message || 'Engine wird initialisiert') + workerLabel, 'working');
        }
      }
    });
    enginePoolKey = poolKey;
  }
  await engine.prepare();
  if (currentRun && engine.workerStates?.length) {
    // Pool startup can fall back if the device cannot allocate every requested
    // model copy; record the number of sessions that actually became ready.
    currentRun.engineWorkerCount = engine.workerStates.length;
    await saveRun(currentRun);
    renderRun();
  }
  return engine;
}

async function acquireWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {
    // Wake Lock is optional. The simulation still runs without it.
  }
}

async function releaseWakeLock() {
  if (!wakeLock) return;
  try { await wakeLock.release(); } catch {}
  wakeLock = null;
}

async function executeRun() {
  if (!currentRun || running) return;
  running = true;
  pauseRequested = false;
  activeGameCount = 0;
  currentRun.status = 'running';
  currentRun.updatedAt = new Date().toISOString();
  currentRun.startedAt ||= currentRun.updatedAt;
  currentRun.parallelGames = [1, 4, 8, 16].includes(Number(currentRun.parallelGames)) ? Number(currentRun.parallelGames) : 8;
  const parallelGames = currentRun.parallelGames;
  const enginePoolConfig = chooseEnginePoolConfig({ parallelGames });
  currentRun.engineWorkerCount = enginePoolConfig.workerCount;
  currentRun.threadsPerWorker = enginePoolConfig.threadsPerWorker;
  completionQueue = Promise.resolve();
  await saveRun(currentRun);
  renderRunButtons();
  await acquireWakeLock();

  try {
    setStatus(
      'Maia wird vorbereitet',
      parallelGames + ' Spielverläufe · ' + enginePoolConfig.workerCount + ' Maia-Sitzung(en) · ' +
        enginePoolConfig.threadsPerWorker + ' WASM-Thread(s) je Sitzung',
      'working'
    );
    await obtainEngine(enginePoolConfig);
    if (parallelGames > 1) {
      $('#current-opening').textContent = 'Parallele Simulation';
      $('#current-game-number').textContent = parallelGames + ' gleichzeitig';
      $('#current-turn').textContent = 'Mehrere Partien laufen ohne gemeinsame Live-Brettanzeige';
      $('#current-ply').textContent = '0 aktive Partien';
      $('#live-board').replaceChildren();
      $('#live-moves').replaceChildren();
      renderEvaluation(null);
    }

    for (const openingId of currentRun.openings.map(item => item.id)) {
      const opening = currentRun.openings.find(item => item.id === openingId);
      if (!opening || pauseRequested || opening.completed >= opening.total) {
        if (pauseRequested) break;
        continue;
      }

      // Use persisted game numbers, not only the count: after an interrupted run,
      // parallel games may have finished out of order.
      const completedNumbers = new Set(
        currentGames.filter(game => game.openingId === openingId).map(game => game.gameNumber)
      );
      let nextCandidate = 1;
      const inFlightNumbers = new Set();
      let poolError = null;
      const reserveGameNumber = () => {
        while (nextCandidate <= opening.total) {
          const candidate = nextCandidate++;
          if (completedNumbers.has(candidate) || inFlightNumbers.has(candidate)) continue;
          inFlightNumbers.add(candidate);
          return candidate;
        }
        return null;
      };

      const workerLoop = async () => {
        while (!pauseRequested && !poolError) {
          const gameNumber = reserveGameNumber();
          if (gameNumber === null) return;
          activeGameCount += 1;
          if (parallelGames > 1) $('#current-ply').textContent = activeGameCount + ' aktive Partien';
          setStatus(
            'Simulation läuft',
            opening.name + ' · ' + activeGameCount + ' von ' + parallelGames + ' parallele Partien aktiv',
            'working'
          );

          try {
            const seed = seedFromText(currentRun.seed + '|' + opening.id + '|' + gameNumber);
            // Parallel mode suppresses the shared live board and artificial UI delays.
            // Every finished game is still stored and available in the archive.
            const gameSpeed = parallelGames > 1 ? 'max' : (currentRun.speedMode || 'live');
            const gameResult = await playGame(opening, gameNumber, currentRun.elo, seed, gameSpeed);
            await persistCompletedGame(opening, gameNumber, gameResult);
            completedNumbers.add(gameNumber);
          } catch (error) {
            poolError ||= error;
            pauseRequested = true;
          } finally {
            inFlightNumbers.delete(gameNumber);
            activeGameCount = Math.max(0, activeGameCount - 1);
            if (parallelGames > 1) $('#current-ply').textContent = activeGameCount + ' aktive Partien';
          }
        }
      };

      const remaining = opening.total - completedNumbers.size;
      const laneCount = Math.min(parallelGames, Math.max(0, remaining));
      await Promise.all(Array.from({ length: laneCount }, () => workerLoop()));
      if (poolError) throw poolError;
      if (pauseRequested) break;
    }

    currentRun.status = totalCompleted(currentRun) >= totalTarget(currentRun) ? 'completed' : 'paused';
    currentRun.finishedAt = currentRun.status === 'completed' ? new Date().toISOString() : null;
    currentRun.updatedAt = new Date().toISOString();
    await saveRun(currentRun);
    if (currentRun.status === 'completed') {
      setStatus('Simulation abgeschlossen', totalCompleted(currentRun) + ' von ' + totalTarget(currentRun) + ' Partien wurden gespeichert.', 'success');
    } else {
      setStatus('Pause', 'Alle bereits gestarteten Partien wurden beendet und gespeichert. Du kannst später fortsetzen.', 'neutral');
    }
  } catch (error) {
    currentRun.status = 'error';
    currentRun.updatedAt = new Date().toISOString();
    await saveRun(currentRun).catch(() => {});
    setStatus('Simulationsfehler', error.message || 'Die Simulation wurde angehalten. Bereits gespeicherte Partien bleiben erhalten.', 'error');
  } finally {
    running = false;
    pauseRequested = false;
    activeGameCount = 0;
    await releaseWakeLock();
    renderRun();
  }
}
async function loadLatestRun() {
  const runs = await getAll('runs');
  runs.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  currentRun = runs[0] || null;
  if (!currentRun) {
    setStatus('Bereit', 'Wähle Eröffnungen und starte den Pilotlauf.', 'neutral');
    renderRun();
    renderArchiveViewer();
    return;
  }
  if (currentRun.status === 'running' || currentRun.status === 'ready') {
    currentRun.status = 'paused';
    currentRun.updatedAt = new Date().toISOString();
    await saveRun(currentRun);
  }
  currentGames = await getGamesForRun(currentRun.id);
  currentGames.sort((a, b) => a.openingId.localeCompare(b.openingId) || a.gameNumber - b.gameNumber);
  currentRun.parallelGames = [1, 4, 8, 16].includes(Number(currentRun.parallelGames)) ? Number(currentRun.parallelGames) : 8;
  const selectedIds = new Set(currentRun.openings.map(item => item.id));
  $('#opening-picker').querySelectorAll('input[type="checkbox"]').forEach(input => {
    input.checked = selectedIds.has(input.value);
  });
  $('#simulation-elo').value = String(currentRun.chessComRapidElo ?? 1200);
  $('#games-per-opening').value = String(currentRun.gamesPerOpening);
  $('#simulation-speed').value = currentRun.speedMode || 'live';
  $('#parallel-games').value = String(currentRun.parallelGames);
  if (currentRun.status === 'completed') {
    setStatus('Letzter Lauf abgeschlossen', totalCompleted(currentRun) + ' Partien sind auf diesem Gerät gespeichert.', 'success');
  } else {
    setStatus('Gespeicherter Lauf gefunden', 'Du kannst mit der nächsten noch offenen Partie fortsetzen.', 'neutral');
  }
  renderRun();
  renderArchiveViewer();
}

function selectedOpenings() {
  const selectedIds = new Set([...$('#opening-picker').querySelectorAll('input:checked')].map(input => input.value));
  return [...BUILTIN_OPENINGS, ...getCustomOpenings()].filter(opening => selectedIds.has(opening.id));
}

function averageGameFromGames(games, openingName) {
  const sequences = games.map(game => {
    try {
      const parsed = new Chess();
      parsed.loadPgn(game.pgn);
      return parsed.history({ verbose: true }).map(move => ({
        san: move.san, from: move.from, to: move.to, promotion: move.promotion
      }));
    } catch {
      return [];
    }
  }).filter(moves => moves.length > 0);
  const representative = new Chess();
  let active = sequences;
  const support = [];
  for (let ply = 0; ply < MAX_PLIES; ply++) {
    const counts = new Map();
    for (const moves of active) {
      const san = moves[ply]?.san;
      if (san) counts.set(san, (counts.get(san) || 0) + 1);
    }
    if (!counts.size) break;
    const [san, count] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    try {
      representative.move(san);
    } catch {
      break;
    }
    support.push({ san, count, total: active.length });
    active = active.filter(moves => moves[ply]?.san === san);
  }
  representative.header(
    'Event', 'Maya Chess · Häufigste gemeinsame Zugfolge',
    'Opening', openingName,
    'Games', String(games.length),
    'Method', 'At each position choose the most frequent next move among games sharing the selected prefix',
    'Result', '*'
  );
  return { pgn: representative.pgn(), support, plies: representative.history().length };
}

function selectedArchiveGames() {
  return currentGames
    .filter(game => game.openingId === archiveOpeningId)
    .sort((a, b) => a.gameNumber - b.gameNumber);
}

function renderArchiveViewer() {
  const select = $('#archive-opening');
  const list = $('#archive-game-list');
  if (!select || !list) return;
  const previous = archiveOpeningId || select.value;
  const openingsWithGames = currentRun?.openings.filter(opening =>
    currentGames.some(game => game.openingId === opening.id)
  ) || [];
  select.replaceChildren();
  openingsWithGames.forEach(opening => {
    const option = document.createElement('option');
    option.value = opening.id;
    option.textContent = opening.name + ' (' + currentGames.filter(game => game.openingId === opening.id).length + ')';
    select.append(option);
  });
  if (!openingsWithGames.length) {
    archiveOpeningId = '';
    list.replaceChildren();
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'Nach der ersten gespeicherten Partie erscheinen hier alle Partien je Eröffnung.';
    list.append(empty);
    $('#average-game').disabled = true;
    $('#archive-title').textContent = 'Noch keine gespeicherten Partien';
    $('#archive-board').replaceChildren();
    $('#archive-moves').replaceChildren();
    $('#archive-position').textContent = '—';
    $('#archive-prev').disabled = true;
    $('#archive-next').disabled = true;
    return;
  }
  archiveOpeningId = openingsWithGames.some(item => item.id === previous) ? previous : openingsWithGames[0].id;
  select.value = archiveOpeningId;
  const opening = openingsWithGames.find(item => item.id === archiveOpeningId);
  const games = selectedArchiveGames();
  list.replaceChildren();
  games.forEach(game => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'archive-game-item' + (archiveView?.gameId === game.id ? ' active' : '');
    button.dataset.gameId = game.id;
    const label = document.createElement('strong');
    label.textContent = 'Partie ' + game.gameNumber;
    const meta = document.createElement('small');
    meta.textContent = game.result + ' · ' + game.plies + ' Halbzüge · ' + formatDuration(game.durationMs);
    button.append(label, meta);
    list.append(button);
  });
  $('#average-game').disabled = games.length === 0;
  if (!archiveView || (archiveView.gameId && !games.some(game => game.id === archiveView.gameId)) ||
      (archiveView.openingId && archiveView.openingId !== archiveOpeningId)) {
    if (games.length) showArchivedGame(games[0]);
    else showAverageGame();
  } else {
    renderArchivePosition();
  }
  $('#archive-title').textContent = opening.name + ' · ' + games.length + ' gespeicherte Partien';
}

function renderArchivePosition() {
  if (!archiveView) return;
  const chess = new Chess();
  const moves = archiveView.moves || [];
  for (const move of moves.slice(0, archiveView.index)) {
    chess.move({ from: move.from, to: move.to, promotion: move.promotion });
  }
  renderLiveBoard(chess, '#archive-board');
  renderLiveMoves(chess, '#archive-moves');
  $('#archive-position').textContent = archiveView.label + ' · Zug ' + archiveView.index + ' / ' + moves.length;
  $('#archive-prev').disabled = archiveView.index <= 0;
  $('#archive-start').disabled = archiveView.index <= 0;
  $('#archive-next').disabled = archiveView.index >= moves.length;
  $('#archive-end').disabled = archiveView.index >= moves.length;
}

function showArchivedGame(game) {
  try {
    const parsed = new Chess();
    parsed.loadPgn(game.pgn);
    document.dispatchEvent(new CustomEvent('maya:archive-game-selected', { detail: { pgn: game.pgn } }));
    archiveView = {
      openingId: game.openingId,
      gameId: game.id,
      label: 'Partie ' + game.gameNumber + ' (' + game.result + ')',
      moves: parsed.history({ verbose: true }).map(move => ({
        san: move.san, from: move.from, to: move.to, promotion: move.promotion
      })),
      index: 0
    };
    $('#archive-title').textContent = 'Partie ' + game.gameNumber + ' · ' + game.result;
    renderArchiveViewerListActive();
    renderArchivePosition();
  } catch (error) {
    setStatus('Partie kann nicht geöffnet werden', error.message, 'error');
  }
}

function renderArchiveViewerListActive() {
  $('#archive-game-list').querySelectorAll('[data-game-id]').forEach(button => {
    button.classList.toggle('active', button.dataset.gameId === archiveView?.gameId);
  });
}

function showAverageGame() {
  const games = selectedArchiveGames();
  if (!games.length) return;
  const opening = currentRun.openings.find(item => item.id === archiveOpeningId);
  const average = averageGameFromGames(games, opening?.name || 'Eröffnung');
  const parsed = new Chess();
  parsed.loadPgn(average.pgn);
  archiveView = {
    openingId: archiveOpeningId,
    gameId: null,
    label: 'Häufigste gemeinsame Zugfolge · ' + games.length + ' Partien',
    moves: parsed.history({ verbose: true }).map(move => ({
      san: move.san, from: move.from, to: move.to, promotion: move.promotion
    })),
    index: 0,
    support: average.support
  };
  $('#archive-title').textContent = 'Durchschnittspartie · ' + opening.name + ' · ' + average.plies + ' Halbzüge';
  renderArchiveViewerListActive();
  renderArchivePosition();
  const caption = $('#archive-caption');
  caption.textContent = 'Jeder Zug ist der häufigste nächste Zug unter den Partien, die bis dahin denselben Zugverlauf hatten. Das ist eine repräsentative Mehrheitslinie, kein mathematischer Mittelwert. ' +
    (average.support.length ? 'Der letzte Zug kommt bei ' + average.support.at(-1).count + ' von ' + average.support.at(-1).total + ' passenden Partien vor.' : '');
}

function exportCsv() {
  if (!currentRun) return;
  getGamesForRun(currentRun.id).then(games => {
    const header = ['runId','openingId','openingName','gameNumber','elo','result','outcome','termination','plies','seed','finishedAt'];
    const rows = games.map(game => header.map(key => {
      const value = game[key] ?? '';
      return '"' + String(value).replaceAll('"', '""') + '"';
    }).join(','));
    download('maya-simulation-' + currentRun.id + '.csv', [header.join(','), ...rows].join('\r\n'), 'text/csv;charset=utf-8');
  }).catch(error => setStatus('Export fehlgeschlagen', error.message, 'error'));
}

function exportPgn() {
  if (!currentRun) return;
  getGamesForRun(currentRun.id).then(games => {
    const pgn = games.sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).map(game => game.pgn).join('\n\n');
    download('maya-simulation-' + currentRun.id + '.pgn', pgn, 'application/x-chess-pgn;charset=utf-8');
  }).catch(error => setStatus('Export fehlgeschlagen', error.message, 'error'));
}

function download(filename, content, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

$('#start-simulation').addEventListener('click', async () => {
  const openings = selectedOpenings();
  const elo = Number($('#simulation-elo').value);
  const gamesPerOpening = Number($('#games-per-opening').value);
  const parallelGames = Number($('#parallel-games').value);
  if (!openings.length) {
    setStatus('Keine Eröffnung ausgewählt', 'Wähle mindestens eine Eröffnung aus.', 'error');
    return;
  }
  if (!Number.isInteger(elo) || !Object.hasOwn(MAIA_CONFIG.chessComRapidToMaia, elo)) {
    setStatus('Ungültige Elo', 'Wähle eine Chess.com-Rapid-Stufe zwischen 600 und 2200 in 200er-Schritten.', 'error');
    return;
  }
  if (![1, 4, 8, 16].includes(parallelGames)) {
    setStatus('Ungültige Parallelität', 'Wähle 1, 4, 8 oder 16 parallele Partien.', 'error');
    return;
  }
  if (!Number.isSafeInteger(gamesPerOpening) || gamesPerOpening < 1 || gamesPerOpening > 1000000) {
    setStatus('Ungültige Partienzahl', 'Gib eine ganze Zahl zwischen 1 und 1.000.000 Partien pro Eröffnung ein.', 'error');
    return;
  }
  currentRun = makeRun(openings, elo, gamesPerOpening, $('#simulation-speed').value, parallelGames);
  currentGames = [];
  archiveView = null;
  archiveOpeningId = '';
  renderArchiveViewer();
  await saveRun(currentRun);
  renderRun();
  await executeRun();
});

$('#resume-simulation').addEventListener('click', executeRun);
$('#pause-simulation').addEventListener('click', () => {
  if (!running) return;
  pauseRequested = true;
  setStatus('Pause vorgemerkt', 'Alle bereits laufenden Partien werden beendet und anschließend gespeichert.', 'working');
});
$('#archive-opening').addEventListener('change', event => {
  archiveOpeningId = event.target.value;
  archiveView = null;
  renderArchiveViewer();
});
$('#archive-game-list').addEventListener('click', event => {
  const button = event.target.closest('[data-game-id]');
  if (!button) return;
  const game = selectedArchiveGames().find(item => item.id === button.dataset.gameId);
  if (game) showArchivedGame(game);
});
$('#average-game').addEventListener('click', showAverageGame);
$('#archive-prev').addEventListener('click', () => {
  if (archiveView && archiveView.index > 0) { archiveView.index--; renderArchivePosition(); }
});
$('#archive-next').addEventListener('click', () => {
  if (archiveView && archiveView.index < archiveView.moves.length) { archiveView.index++; renderArchivePosition(); }
});
$('#archive-start').addEventListener('click', () => {
  if (archiveView) { archiveView.index = 0; renderArchivePosition(); }
});
$('#archive-end').addEventListener('click', () => {
  if (archiveView) { archiveView.index = archiveView.moves.length; renderArchivePosition(); }
});
$('#export-csv').addEventListener('click', exportCsv);
$('#export-pgn').addEventListener('click', exportPgn);

document.addEventListener('visibilitychange', () => {
  if (running && document.visibilityState === 'visible') acquireWakeLock();
});
window.addEventListener('beforeunload', event => {
  if (running) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function initialize() {
  try {
    renderOpeningsPicker();
    const recommendedPool = chooseEnginePoolConfig({ parallelGames: 8 });
    $('#parallel-info').textContent = 'Standard sind 8 aktive Partien. Auf diesem Gerät werden bis zu ' + recommendedPool.workerCount +
      ' Maia-Worker mit jeweils ' + recommendedPool.threadsPerWorker + ' WASM-Thread(s) genutzt. Die Zahl passt sich an CPU, RAM und Browser-Isolation an.';
    db = await openDatabase();
    await loadLatestRun();
  } catch (error) {
    setStatus('Speicher nicht verfügbar', error.message || 'Die Simulation kann nicht gestartet werden.', 'error');
    $('#start-simulation').disabled = true;
  }
}

initialize();
