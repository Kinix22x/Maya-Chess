import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js';
import { BUILTIN_OPENINGS } from '../opening-data.js';
import { getCustomOpenings } from '../storage.js';
import { MAIA_CONFIG } from '../engine/maia-config.js';
import { MaiaClient } from '../engine/maia-client.js';
import { chooseMaiaMove } from '../engine/maia-core.js';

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
let currentRun = null;
let running = false;
let pauseRequested = false;
let wakeLock = null;
let currentGames = [];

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

function openingWhiteMoves(opening) {
  const parsed = new Chess();
  if (opening.moves?.trim()) parsed.loadPgn(opening.moves.trim() + ' *');
  return parsed.history({ verbose: true })
    .filter(move => move.color === 'w')
    .map(move => move.san);
}

function makeEmptyStats(total) {
  return { total, completed: 0, whiteWins: 0, draws: 0, blackWins: 0, capped: 0 };
}

function makeRun(openings, elo, gamesPerOpening, speedMode) {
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
    gamesPerOpening,
    speedMode,
    model: MAIA_CONFIG.model.id,
    modelSha256: MAIA_CONFIG.model.sha256,
    sampling: { ...MAIA_CONFIG.sampling },
    useHistory: false,
    totalDurationMs: 0,
    averageGameDurationMs: null,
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
  for (let value = 600; value <= 2600; value += 100) {
    const option = document.createElement('option');
    option.value = String(value);
    option.textContent = value + ' Elo';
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
    ? 'Geschätzte Restzeit: ' + formatDuration(currentRun.averageGameDurationMs * remaining)
    : completed === target && target > 0 ? 'Alle geplanten Partien beendet' : 'Restzeit wird nach der ersten Partie geschätzt';

  $('#completed-count').textContent = completed.toLocaleString('de-DE');
  $('#target-count').textContent = target.toLocaleString('de-DE');
  $('#white-score').textContent = score === null ? '—' : score.toFixed(1) + ' %';
  $('#record-count').textContent = allStats.whiteWins + ' / ' + allStats.draws + ' / ' + allStats.blackWins;
  $('#progress-fill').style.width = pct + '%';
  $('#progress-label').textContent = pct.toFixed(1) + ' % abgeschlossen · Elo ' + currentRun.elo;
  $('#eta-label').textContent = eta;
  $('#run-meta').textContent = currentRun.openings.length + ' Eröffnungen · ' + currentRun.gamesPerOpening +
    ' Partien je Eröffnung · Maia-3 5M · ' + currentRun.elo + ' Elo';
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

function renderLiveBoard(chess) {
  const board = $('#live-board');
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

function softmaxWdl(values) {
  if (!values || values.length !== 3 || !Array.from(values).every(Number.isFinite)) return null;
  const max = Math.max(...values);
  const exp = Array.from(values, value => Math.exp(value - max));
  const sum = exp.reduce((total, value) => total + value, 0);
  if (!Number.isFinite(sum) || sum <= 0) return null;
  const [loss, draw, win] = exp.map(value => value / sum);
  return { loss, draw, win };
}

function evaluationFromPrediction(values, sideToMove) {
  const wdl = softmaxWdl(values);
  if (!wdl) return null;
  const white = sideToMove === 'w'
    ? { win: wdl.win, draw: wdl.draw, loss: wdl.loss }
    : { win: wdl.loss, draw: wdl.draw, loss: wdl.win };
  return {
    ...white,
    whiteScore: white.win + white.draw * 0.5,
    source: 'Maia-3'
  };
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

function renderLiveMoves(chess) {
  const container = $('#live-moves');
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
  const script = openingWhiteMoves(opening);
  let scriptIndex = 0;
  let capped = false;
  let latestEvaluation = null;
  const random = mulberry32(seed);
  renderCurrentGame(chess, opening.name, gameNumber, 'Startposition wird vorbereitet');
  if (speedMode === 'live') await new Promise(resolve => setTimeout(resolve, 30));

  while (!chess.isGameOver()) {
    if (chess.history().length >= MAX_PLIES) {
      capped = true;
      break;
    }

    let forcedWhiteMove = false;
    if (chess.turn() === 'w' && scriptIndex < script.length) {
      try {
        chess.move(script[scriptIndex]);
        scriptIndex += 1;
        forcedWhiteMove = true;
      } catch {
        // The next planned White move is illegal after Black's actual reply.
        // The opening script ends permanently; both colors now use Maia.
        scriptIndex = script.length;
      }
    }

    if (!forcedWhiteMove) {
      const side = chess.turn() === 'w' ? 'Weiß' : 'Schwarz';
      if (speedMode === 'live') renderCurrentGame(chess, opening.name, gameNumber, 'Maia berechnet ' + side + ' …');
      const prediction = await engine.predict({
        fenHistory: makeFenHistory(chess),
        elo,
        useHistory: false
      });
      latestEvaluation = evaluationFromPrediction(prediction.values, chess.turn());
      const move = chooseMaiaMove(chess, prediction.policy, {
        ...MAIA_CONFIG.sampling,
        random
      });
      if (!move) break;
      const request = { from: move.from, to: move.to };
      if (move.promotion) request.promotion = move.promotion;
      chess.move(request);
    }

    const lastMove = chess.history().at(-1);
    const isScripted = forcedWhiteMove;
    if (speedMode === 'live' || chess.history().length % 8 === 0) {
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
  chess.header(
    'Event', 'Maya Chess Opening Pilot',
    'Site', 'Maya Chess',
    'White', 'Maia-3 5M',
    'Black', 'Maia-3 5M',
    'WhiteElo', String(elo),
    'BlackElo', String(elo),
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
    finishedAt: new Date().toISOString(),
    durationMs: performance.now() - startedAt
  };
}

function cloneRun(run) {
  return JSON.parse(JSON.stringify(run));
}

async function obtainEngine() {
  if (engine?.ready) return engine;
  if (!engine) {
    engine = new MaiaClient({
      onProgress: info => {
        if (info.total) {
          const loaded = (info.loaded / 1e6).toFixed(1);
          const total = (info.total / 1e6).toFixed(1);
          setStatus('Maia wird geladen', loaded + ' von ' + total + ' MB · ' + (info.label || 'Engine-Dateien'), 'working');
        } else {
          setStatus('Maia wird vorbereitet', info.message || 'Engine wird initialisiert', 'working');
        }
      }
    });
  }
  await engine.prepare();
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
  currentRun.status = 'running';
  currentRun.updatedAt = new Date().toISOString();
  currentRun.startedAt ||= currentRun.updatedAt;
  await saveRun(currentRun);
  renderRunButtons();
  await acquireWakeLock();

  try {
    setStatus('Maia wird vorbereitet', 'Ein einzelner Modell-Worker wird verwendet, damit der Arbeitsspeicher auf Android nicht durch mehrere Modellkopien belastet wird.', 'working');
    await obtainEngine();

    for (const openingId of currentRun.openings.map(item => item.id)) {
      while (true) {
        const opening = currentRun.openings.find(item => item.id === openingId);
        if (!opening || opening.completed >= opening.total || pauseRequested) break;
        currentRun.currentOpeningId = opening.id;
        const gameNumber = opening.completed + 1;
        const seed = seedFromText(currentRun.seed + '|' + opening.id + '|' + gameNumber);
        setStatus('Simulation läuft', opening.name + ' · Partie ' + gameNumber + ' von ' + opening.total, 'working');

        const gameResult = await playGame(opening, gameNumber, currentRun.elo, seed, currentRun.speedMode || 'live');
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
        nextRun.updatedAt = new Date().toISOString();

        const game = {
          id: nextRun.id + ':' + opening.id + ':' + gameNumber,
          runId: nextRun.id,
          openingId: opening.id,
          openingName: opening.name,
          gameNumber,
          elo: nextRun.elo,
          model: nextRun.model,
          modelSha256: nextRun.modelSha256,
          sampling: nextRun.sampling,
          useHistory: nextRun.useHistory,
          ...gameResult
        };

        await commitCompletedGame(nextRun, game);
        currentRun = nextRun;
        renderRun();
        renderCurrentGame(new Chess(), opening.name, gameNumber, 'Partie beendet: ' + gameResult.result + ' · ' + gameResult.termination);
        if (pauseRequested) break;
      }
      if (pauseRequested) break;
    }

    currentRun.status = totalCompleted(currentRun) >= totalTarget(currentRun) ? 'completed' : 'paused';
    currentRun.finishedAt = currentRun.status === 'completed' ? new Date().toISOString() : null;
    currentRun.updatedAt = new Date().toISOString();
    await saveRun(currentRun);
    if (currentRun.status === 'completed') {
      setStatus('Simulation abgeschlossen', totalCompleted(currentRun) + ' von ' + totalTarget(currentRun) + ' Partien wurden gespeichert.', 'success');
    } else {
      setStatus('Pause', 'Die laufende Partie wurde beendet und gespeichert. Du kannst später fortsetzen.', 'neutral');
    }
  } catch (error) {
    currentRun.status = 'error';
    currentRun.updatedAt = new Date().toISOString();
    await saveRun(currentRun).catch(() => {});
    setStatus('Simulationsfehler', error.message || 'Die Simulation wurde angehalten. Bereits gespeicherte Partien bleiben erhalten.', 'error');
  } finally {
    running = false;
    pauseRequested = false;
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
    return;
  }
  if (currentRun.status === 'running' || currentRun.status === 'ready') {
    currentRun.status = 'paused';
    currentRun.updatedAt = new Date().toISOString();
    await saveRun(currentRun);
  }
  currentGames = await getGamesForRun(currentRun.id);
  const selectedIds = new Set(currentRun.openings.map(item => item.id));
  $('#opening-picker').querySelectorAll('input[type="checkbox"]').forEach(input => {
    input.checked = selectedIds.has(input.value);
  });
  $('#simulation-elo').value = String(currentRun.elo);
  $('#games-per-opening').value = String(currentRun.gamesPerOpening);
  $('#simulation-speed').value = currentRun.speedMode || 'live';
  if (currentRun.status === 'completed') {
    setStatus('Letzter Lauf abgeschlossen', totalCompleted(currentRun) + ' Partien sind auf diesem Gerät gespeichert.', 'success');
  } else {
    setStatus('Gespeicherter Lauf gefunden', 'Du kannst mit der nächsten noch offenen Partie fortsetzen.', 'neutral');
  }
  renderRun();
}

function selectedOpenings() {
  const selectedIds = new Set([...$('#opening-picker').querySelectorAll('input:checked')].map(input => input.value));
  return [...BUILTIN_OPENINGS, ...getCustomOpenings()].filter(opening => selectedIds.has(opening.id));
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
  if (!openings.length) {
    setStatus('Keine Eröffnung ausgewählt', 'Wähle mindestens eine Eröffnung aus.', 'error');
    return;
  }
  if (!Number.isInteger(elo) || elo < 600 || elo > 2600 || elo % 100 !== 0) {
    setStatus('Ungültige Elo', 'Wähle eine Elo-Stufe zwischen 600 und 2600.', 'error');
    return;
  }
  if (!Number.isSafeInteger(gamesPerOpening) || gamesPerOpening < 1 || gamesPerOpening > 1000000) {
    setStatus('Ungültige Partienzahl', 'Gib eine ganze Zahl zwischen 1 und 1.000.000 Partien pro Eröffnung ein.', 'error');
    return;
  }
  currentRun = makeRun(openings, elo, gamesPerOpening, $('#simulation-speed').value);
  currentGames = [];
  await saveRun(currentRun);
  renderRun();
  await executeRun();
});

$('#resume-simulation').addEventListener('click', executeRun);
$('#pause-simulation').addEventListener('click', () => {
  if (!running) return;
  pauseRequested = true;
  setStatus('Pause vorgemerkt', 'Die aktuelle Partie wird noch zu Ende gespielt und anschließend gespeichert.', 'working');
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
    db = await openDatabase();
    await loadLatestRun();
  } catch (error) {
    setStatus('Speicher nicht verfügbar', error.message || 'Die Simulation kann nicht gestartet werden.', 'error');
    $('#start-simulation').disabled = true;
  }
}

initialize();
