import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js';
import { getSetup, getSavedGames, saveSavedGame, deleteSavedGame } from '../storage.js';
import { MAIA_CONFIG, toMaiaElo } from '../engine/maia-config.js';
import { MaiaClient } from '../engine/maia-client.js';


const $ = selector => document.querySelector(selector);
const PIECES = {
  w: { k: '♔', q: '♕', r: '♖', b: '♗', n: '♘', p: '♙' },
  b: { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
};

const storedSetup = getSetup() || {};
const storedElo = Number(storedSetup.chessComRapidElo ?? storedSetup.elo);
let setup = {
  ...storedSetup,
  side: ['white', 'black', 'random'].includes(storedSetup.side) ? storedSetup.side : 'white',
  elo: Number.isInteger(storedElo) && Object.hasOwn(MAIA_CONFIG.chessComRapidToMaia, storedElo)
    ? storedElo
    : 1200,
  openingName: typeof storedSetup.openingName === 'string' ? storedSetup.openingName : 'Standard',
  openingMoves: typeof storedSetup.openingMoves === 'string' ? storedSetup.openingMoves : ''
};
let playerColor = setup.side === 'black' ? 'b' : setup.side === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : 'w';
let chessComRapidElo = setup.elo;
let elo = toMaiaElo(chessComRapidElo);
let chess = new Chess();
let openingPlyCount = 0;
let selectedSquare = null;
let selectedMoves = [];
let maiaThinking = false;
let currentGameId = null;
let promotionChoices = [];
let engine = null;

function setEngineStatus(state, message, progress = null, label = '') {
  $('#engine-state').textContent = state;
  $('#engine-message').textContent = message;
  $('#engine-progress-label').textContent = label || (progress === null ? '' : `${Math.round(progress * 100)} %`);
  if (progress === null) {
    $('#engine-progress').removeAttribute('value');
  } else {
    $('#engine-progress').max = 1;
    $('#engine-progress').value = Math.max(0, Math.min(1, progress));
  }
}

function createEngine() {
  $('#retry-engine').hidden = true;
  engine = new MaiaClient({
    onProgress: info => {
      const progress = info.total ? info.loaded / info.total : null;
      const detail = info.total
        ? `${(info.loaded / 1e6).toFixed(1)} / ${(info.total / 1e6).toFixed(1)} MB · ${info.label || 'Engine-Datei'}`
        : info.message;
      setEngineStatus('LÄDT', info.message, progress, detail);
    }
  });

  engine.prepare().then(() => {
    setEngineStatus('BEREIT', 'Maia-3 5M ist geladen und bereit.', 1, 'Modell und Laufzeit geprüft.');
    maybeMaiaMove();
  }).catch(error => {
    setEngineStatus('FEHLER', error.message || 'Maia konnte nicht geladen werden.', 0, 'Bitte Verbindung prüfen und erneut versuchen.');
    $('#retry-engine').hidden = false;
    updateTurnStatus('Engine nicht bereit – bitte Maia erneut laden.');
  });
}

function setupOpening() {
  const game = new Chess();
  if (setup.openingMoves.trim()) {
    game.loadPgn(`${setup.openingMoves.trim()} *`);
  }
  return game;
}

try {
  chess = setupOpening();
} catch (error) {
  chess = new Chess();
  $('#board-hint').textContent = `Die gespeicherte Eröffnung war nicht gültig: ${error.message}. Es wird die Standardstellung verwendet.`;
}
openingPlyCount = chess.history().length;

function fenHistory() {
  const history = chess.history({ verbose: true });
  return history.length ? [history[0].before, ...history.map(move => move.after)] : [chess.fen()];
}

function squareColor(square) {
  const file = 'abcdefgh'.indexOf(square[0]);
  const rank = Number(square[1]);
  return (file + rank) % 2 === 0 ? 'light' : 'dark';
}

function renderBoard() {
  const board = $('#chess-board');
  const rows = chess.board();
  const arranged = playerColor === 'b'
    ? rows.slice().reverse().map(row => row.slice().reverse())
    : rows;
  const lastMove = chess.history({ verbose: true }).at(-1);
  const targets = new Set(selectedMoves.map(move => move.to));
  board.replaceChildren();

  arranged.forEach((row, rowIndex) => row.forEach((cell, columnIndex) => {
    const rank = playerColor === 'b' ? rowIndex + 1 : 8 - rowIndex;
    const file = playerColor === 'b' ? 7 - columnIndex : columnIndex;
    const square = cell?.square || `${'abcdefgh'[file]}${rank}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `chess-square ${squareColor(square)}`;
    button.dataset.square = square;
    button.setAttribute('aria-label', square || 'Leeres Feld');

    if (square === selectedSquare) button.classList.add('selected');
    if (targets.has(square)) {
      button.classList.add('legal-target');
      if (cell) button.classList.add('capture-target');
    }
    if (lastMove && (square === lastMove.from || square === lastMove.to)) button.classList.add('last-move');

    if (cell) {
      const piece = document.createElement('span');
      piece.className = `chess-piece ${cell.color === 'w' ? 'white-piece' : 'black-piece'}`;
      piece.textContent = PIECES[cell.color][cell.type];
      button.append(piece);
    }
    if (columnIndex === 0) {
      const rankLabel = document.createElement('span');
      rankLabel.className = 'square-rank';
      rankLabel.textContent = square[1];
      button.append(rankLabel);
    }
    if (rowIndex === 7) {
      const fileLabel = document.createElement('span');
      fileLabel.className = 'square-file';
      fileLabel.textContent = square[0];
      button.append(fileLabel);
    }
    board.append(button);
  }));

  $('#move-count').textContent = `${chess.history().length} HALBZÜGE`;
  $('#undo-move').disabled = maiaThinking || chess.history().length <= openingPlyCount;
}

function renderMoveList() {
  const list = $('#move-list');
  const moves = chess.history();
  list.replaceChildren();
  if (!moves.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'Noch keine Züge.';
    list.append(empty);
    return;
  }
  for (let index = 0; index < moves.length; index += 2) {
    const row = document.createElement('div');
    row.className = 'move-row';
    const number = document.createElement('span');
    number.className = 'move-number';
    number.textContent = `${Math.floor(index / 2) + 1}.`;
    const white = document.createElement('span');
    white.className = 'move-san';
    white.textContent = moves[index] || '…';
    const black = document.createElement('span');
    black.className = 'move-san';
    black.textContent = moves[index + 1] || '';
    row.append(number, white, black);
    list.append(row);
  }
  list.scrollTop = list.scrollHeight;
}

function updateTurnStatus(message = '') {
  if (message) {
    $('#turn-status').textContent = message;
  } else if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'Schwarz' : 'Weiß';
    $('#turn-status').textContent = `Matt – ${winner} gewinnt.`;
  } else if (chess.isDraw()) {
    $('#turn-status').textContent = 'Remis.';
  } else if (maiaThinking) {
    $('#turn-status').textContent = 'Maia denkt nach …';
  } else if (chess.turn() === playerColor) {
    $('#turn-status').textContent = 'Du bist am Zug.';
  } else {
    $('#turn-status').textContent = 'Maia ist am Zug.';
  }
  $('#turn-dot').classList.toggle('maia-turn', chess.turn() !== playerColor && !chess.isGameOver());
}

function renderAll() {
  renderBoard();
  renderMoveList();
  updateTurnStatus();
  document.dispatchEvent(new CustomEvent('maya:live-position', {
    detail: { fen: chess.fen(), pgn: chess.pgn(), gameOver: chess.isGameOver() }
  }));
}

function makeHeaders() {
  chess.header(
    'Event', 'Maia Chess',
    'White', playerColor === 'w' ? 'Du' : 'Maia',
    'Black', playerColor === 'b' ? 'Du' : 'Maia',
    'WhiteElo', playerColor === 'w' ? '?' : String(chessComRapidElo),
    'BlackElo', playerColor === 'b' ? '?' : String(chessComRapidElo),
    'MaiaInputElo', String(elo),
    'TimeControl', 'Rapid rating mapping (approximate)'
  );
}

function saveCurrentGame() {
  makeHeaders();
  const history = chess.history();
  if (!history.length) {
    $('#board-hint').textContent = 'Mache zuerst mindestens einen Zug, bevor du die Partie speicherst.';
    return;
  }
  const now = new Date().toISOString();
  const existing = getSavedGames().find(item => item.id === currentGameId);
  const saved = {
    id: currentGameId || (globalThis.crypto?.randomUUID?.() || `game-${Date.now()}`),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    pgn: chess.pgn(),
    elo,
    chessComRapidElo,
    maiaElo: elo,
    playerColor,
    openingName: setup.openingName || 'Standard',
    moveCount: history.length
  };
  if (saveSavedGame(saved)) {
    currentGameId = saved.id;
    $('#board-hint').textContent = 'Partie wurde auf diesem Gerät gespeichert.';
    renderSavedGames();
  } else {
    $('#board-hint').textContent = 'Speichern ist fehlgeschlagen. Möglicherweise ist der lokale Speicher voll.';
  }
}

function renderSavedGames() {
  const select = $('#saved-game-select');
  const current = select.value;
  const saved = getSavedGames().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  select.replaceChildren();
  if (!saved.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Keine gespeicherte Partie';
    select.append(option);
    return;
  }
  saved.forEach(item => {
    const option = document.createElement('option');
    option.value = item.id;
    const date = new Date(item.updatedAt || item.createdAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
    option.textContent = `${date} · ${item.openingName || 'Partie'} · ${item.moveCount || 0} Halbzüge`;
    select.append(option);
  });
  if (saved.some(item => item.id === current)) select.value = current;
}

function maybeMaiaMove() {
  if (maiaThinking || chess.isGameOver() || chess.turn() === playerColor) return;
  maiaThinking = true;
  selectedSquare = null;
  selectedMoves = [];
  renderAll();

  engine.predict({
    fenHistory: fenHistory(),
    elo,
    useHistory: false,
    legalMoves: chess.moves({ verbose: true }).map(({ from, to, promotion }) => ({ from, to, promotion })),
    blackToMove: chess.turn() === 'b',
    sampling: MAIA_CONFIG.sampling,
    randomValue: Math.random()
  }).then(result => {
    if (chess.isGameOver() || chess.turn() === playerColor) return;
    const move = result.move;
    if (!move) return;
    const request = { from: move.from, to: move.to };
    if (move.promotion) request.promotion = move.promotion;
    chess.move(request);
    makeHeaders();
    currentGameId = null;
    $('#board-hint').textContent = `Maia hat ${move.san} gespielt.`;
  }).catch(error => {
    setEngineStatus('FEHLER', error.message || 'Maia konnte den Zug nicht berechnen.', 0, 'Die Partie kann gespeichert und später fortgesetzt werden.');
    $('#retry-engine').hidden = false;
  }).finally(() => {
    maiaThinking = false;
    renderAll();
  });
}

function applyHumanMove(move) {
  try {
    const request = { from: move.from, to: move.to };
    if (move.promotion) request.promotion = move.promotion;
    const result = chess.move(request);
    if (!result) return;
    selectedSquare = null;
    selectedMoves = [];
    currentGameId = null;
    const promotionNames = { q: 'Dame', r: 'Turm', b: 'Läufer', n: 'Springer' };
    $('#board-hint').textContent = result.isPromotion()
      ? `Bauernumwandlung: ${promotionNames[result.promotion] || 'Figur'} gewählt.`
      : `Dein Zug: ${result.san}`;
    renderAll();
    if (!chess.isGameOver()) maybeMaiaMove();
  } catch (error) {
    $('#board-hint').textContent = error.message;
  }
}

$('#chess-board').addEventListener('click', event => {
  const squareButton = event.target.closest('[data-square]');
  if (!squareButton || maiaThinking || chess.isGameOver() || chess.turn() !== playerColor) return;
  const square = squareButton.dataset.square;
  if (selectedSquare && selectedMoves.some(move => move.to === square)) {
    const candidates = selectedMoves.filter(move => move.to === square);
    if (candidates.length > 1 && candidates.some(move => move.promotion)) {
      promotionChoices = candidates;
      document.querySelectorAll('[data-promotion]').forEach(button => {
        button.textContent = PIECES[playerColor][button.dataset.promotion];
        button.classList.toggle('black-promotion-piece', playerColor === 'b');
      });
      $('#promotion-dialog').showModal();
    } else {
      applyHumanMove(candidates[0]);
    }
    return;
  }
  const piece = chess.get(square);
  if (piece && piece.color === playerColor) {
    if (selectedSquare === square) {
      selectedSquare = null;
      selectedMoves = [];
    } else {
      selectedSquare = square;
      selectedMoves = chess.moves({ square, verbose: true });
    }
  } else {
    selectedSquare = null;
    selectedMoves = [];
  }
  renderBoard();
});

$('#undo-move').addEventListener('click', () => {
  if (maiaThinking) return;
  const count = chess.turn() === playerColor ? 2 : 1;
  let remaining = Math.min(count, chess.history().length - openingPlyCount);
  while (remaining-- > 0) chess.undo();
  selectedSquare = null;
  selectedMoves = [];
  currentGameId = null;
  renderAll();
  if (!chess.isGameOver() && chess.turn() !== playerColor) maybeMaiaMove();
});

$('#promotion-dialog').addEventListener('click', event => {
  const button = event.target.closest('[data-promotion]');
  if (!button) return;
  const move = promotionChoices.find(candidate => candidate.promotion === button.dataset.promotion);
  promotionChoices = [];
  $('#promotion-dialog').close();
  if (move) applyHumanMove(move);
});

$('#promotion-cancel').addEventListener('click', () => {
  promotionChoices = [];
  $('#promotion-dialog').close();
  selectedSquare = null;
  selectedMoves = [];
  renderBoard();
});

$('#promotion-dialog').addEventListener('cancel', () => {
  promotionChoices = [];
  selectedSquare = null;
  selectedMoves = [];
  renderBoard();
});

$('#save-game').addEventListener('click', saveCurrentGame);
$('#new-game').addEventListener('click', () => {
  if (confirm('Aktuelle Partie wirklich verlassen und ein neues Spiel öffnen? Nicht gespeicherte Züge gehen verloren.')) {
    window.location.href = 'setup.html';
  }
});

$('#load-game').addEventListener('click', () => {
  const saved = getSavedGames().find(item => item.id === $('#saved-game-select').value);
  if (!saved) return;
  try {
    const replacement = new Chess();
    replacement.loadPgn(saved.pgn);
    chess = replacement;
    playerColor = saved.playerColor === 'b' ? 'b' : 'w';
    const savedRapidElo = Number(saved.chessComRapidElo);
    if (Number.isInteger(savedRapidElo) && Object.hasOwn(MAIA_CONFIG.chessComRapidToMaia, savedRapidElo)) {
      chessComRapidElo = savedRapidElo;
      elo = toMaiaElo(savedRapidElo);
    }
    openingPlyCount = 0;
    currentGameId = saved.id;
    setup = { ...setup, openingName: saved.openingName || 'Gespeicherte Partie' };
    $('#opponent-elo').textContent = chessComRapidElo + ' Rapid';
    $('#maia-input-elo').textContent = elo;
    $('#player-side').textContent = playerColor === 'w' ? 'Weiß' : 'Schwarz';
    $('#opening-name').textContent = saved.openingName || 'Gespeicherte Partie';
    selectedSquare = null;
    selectedMoves = [];
    renderAll();
    $('#board-hint').textContent = 'Gespeicherte Partie geladen.';
    maybeMaiaMove();
  } catch (error) {
    $('#board-hint').textContent = `Partie konnte nicht geladen werden: ${error.message}`;
  }
});

$('#delete-game').addEventListener('click', () => {
  const id = $('#saved-game-select').value;
  if (!id) return;
  if (confirm('Gespeicherte Partie wirklich löschen?')) {
    deleteSavedGame(id);
    if (currentGameId === id) currentGameId = null;
    renderSavedGames();
  }
});

$('#retry-engine').addEventListener('click', () => {
  engine?.release();
  createEngine();
  if (chess.turn() !== playerColor) maybeMaiaMove();
});

$('#opponent-elo').textContent = chessComRapidElo + ' Rapid';
$('#maia-input-elo').textContent = elo;
$('#player-side').textContent = playerColor === 'w' ? 'Weiß' : 'Schwarz';
$('#opening-name').textContent = setup.openingName || 'Standard';
renderAll();
renderSavedGames();
createEngine();
if (chess.turn() !== playerColor) maybeMaiaMove();
