import { StockfishClient } from '../engine/stockfish-client.js';

const panel = document.querySelector('[data-stockfish-panel]');
if (panel) {
  const status = panel.querySelector('[data-sf-status]');
  const bar = panel.querySelector('[data-sf-bar]');
  const score = panel.querySelector('[data-sf-score]');
  const progress = panel.querySelector('[data-sf-progress]');
  const report = panel.querySelector('[data-sf-report]');
  const button = panel.querySelector('[data-sf-analyse]');
  let engine;
  let latestPgn = '';
  let liveFen = '';
  let busy = false;

  function ensureEngine() {
    if (engine) return engine;
    engine = new StockfishClient({
      onReady: () => { status.textContent = 'Stockfish bereit'; },
      onError: error => { status.textContent = 'Stockfish-Fehler: ' + error.message; }
    });
    status.textContent = 'Stockfish wird geladen (ca. 2 MB)…';
    return engine;
  }

  function renderScore(cp) {
    const pawns = Math.max(-12, Math.min(12, cp / 100));
    const whiteShare = 1 / (1 + Math.exp(-pawns * 0.55));
    bar.style.setProperty('--white-share', (whiteShare * 100) + '%');
    score.textContent = (cp > 0 ? '+' : '') + (cp / 100).toFixed(2);
  }

  async function refreshLiveEvaluation() {
    if (liveAnalysisBusy || !pendingLiveFen) return;
    liveAnalysisBusy = true;
    try {
      while (pendingLiveFen) {
        const fen = pendingLiveFen;
        pendingLiveFen = '';
        const result = await ensureEngine().analyseFen(fen, 10);
        if (fen === liveFen) renderScore(fen.split(' ')[1] === 'w' ? result.scoreCp : -result.scoreCp);
      }
    } catch (error) {
      status.textContent = 'Live-Bewertung nicht verfügbar: ' + error.message;
    } finally {
      liveAnalysisBusy = false;
      if (pendingLiveFen) refreshLiveEvaluation();
    }
  }

  async function analyse(pgn) {
    if (!pgn || busy) return;
    busy = true;
    button.disabled = true;
    report.replaceChildren();
    status.textContent = 'Partie wird mit Stockfish analysiert…';
    progress.textContent = '0 %';
    try {
      const result = await ensureEngine().analysePgn(pgn, {
        depth: 10,
        onProgress: item => {
          progress.textContent = Math.round(item.completed / item.total * 100) + ' %';
        }
      });
      const heading = document.createElement('p');
      heading.className = 'sf-summary';
      heading.textContent = 'Weiß: ' + result.white.accuracy.toFixed(1) + '% Genauigkeit · ' +
        result.white.inaccuracies + ' Ungenauigkeiten · ' + result.white.mistakes + ' Fehler · ' + result.white.blunders + ' Patzer';
      const black = document.createElement('p');
      black.className = 'sf-summary';
      black.textContent = 'Schwarz: ' + result.black.accuracy.toFixed(1) + '% Genauigkeit · ' +
        result.black.inaccuracies + ' Ungenauigkeiten · ' + result.black.mistakes + ' Fehler · ' + result.black.blunders + ' Patzer';
      report.append(heading, black);
      const table = document.createElement('div');
      table.className = 'sf-move-list';
      for (const move of result.moves) {
        const row = document.createElement('div');
        row.className = 'sf-move-row';
        const side = move.color === 'w' ? 'W' : 'S';
        row.textContent = Math.ceil(move.ply / 2) + (move.color === 'w' ? '.' : '…') + ' ' + side + ' ' +
          move.san + ' — ' + move.classification + ' (' + Math.round(move.centipawnLoss) + ' cp)';
        if (move.classification === 'Patzer') row.classList.add('sf-blunder');
        else if (move.classification === 'Fehler') row.classList.add('sf-mistake');
        table.append(row);
      }
      report.append(table);
      status.textContent = 'Analyse abgeschlossen · Stockfish 19 Lite · Tiefe 10';
      renderScore(result.finalCp);
    } catch (error) {
      status.textContent = 'Analyse fehlgeschlagen: ' + error.message;
    } finally {
      busy = false;
      button.disabled = !latestPgn;
    }
  }

  button?.addEventListener('click', () => analyse(latestPgn));
  document.addEventListener('maya:live-position', event => {
    const detail = event.detail || {};
    liveFen = detail.fen || '';
    if (detail.pgn) latestPgn = detail.pgn;
    button.disabled = !latestPgn || busy;
    if (liveFen && !detail.gameOver && !busy) {
      ensureEngine().analyseFen(liveFen, 10).then(result => renderScore(liveFen.split(' ')[1] === 'w' ? result.scoreCp : -result.scoreCp)).catch(() => {});
      status.textContent = 'Live-Bewertung durch Stockfish…';
    }
    if (detail.gameOver && latestPgn) analyse(latestPgn);
  });
  document.addEventListener('maya:archive-game-selected', event => {
    latestPgn = event.detail?.pgn || '';
    button.disabled = !latestPgn || busy;
    status.textContent = latestPgn ? 'Partie ausgewählt – Analyse starten.' : 'Keine Partie ausgewählt.';
    progress.textContent = '';
    report.replaceChildren();
  });
}
