const WORKER_URL = new URL('./stockfish-worker.js', import.meta.url);

export function accuracyFromCentipawnLoss(loss) {
  const value = Number(loss);
  if (!Number.isFinite(value)) throw new TypeError('Centipawn loss must be a finite number.');
  return Math.max(0, Math.min(100, 100 * Math.exp(-Math.max(0, value) / 180)));
}

export function classifyCentipawnLoss(loss) {
  const value = Number(loss);
  if (!Number.isFinite(value)) throw new TypeError('Centipawn loss must be a finite number.');
  return value < 20 ? 'Sehr gut' : value < 60 ? 'Gut' :
    value < 120 ? 'Ungenauigkeit' : value < 250 ? 'Fehler' : 'Patzer';
}

export function centipawnLossFromSideToMoveScores(beforeCp, afterCp) {
  const before = Number(beforeCp);
  const after = Number(afterCp);
  if (!Number.isFinite(before) || !Number.isFinite(after)) {
    throw new TypeError('Stockfish scores must be finite numbers.');
  }
  // UCI scores are from the side-to-move perspective. After a move,
  // the opponent is to move, so add the two side-to-move scores.
  return Math.max(0, before + after);
}

export class StockfishClient {
  constructor({ onInfo = () => {}, onReady = () => {}, onError = () => {} } = {}) {
    this.onInfo = onInfo;
    this.onReady = onReady;
    this.onError = onError;
    this.worker = new Worker(WORKER_URL);
    this.ready = false;
    this.pending = null;
    this.failure = null;
    this.queue = Promise.resolve();
    this.worker.addEventListener('message', event => this.handleLine(String(event.data)));
    const failWorker = error => {
      if (this.failure) return;
      this.failure = error;
      if (this.pending) {
        clearTimeout(this.pending.timer);
        this.pending.reject(error);
        this.pending = null;
      }
      this.onError(error);
    };
    this.worker.addEventListener('error', event => {
      failWorker(new Error(event.message || 'Stockfish konnte nicht gestartet werden.'));
    });
    this.worker.addEventListener('messageerror', () => {
      failWorker(new Error('Stockfish-Antwort konnte nicht gelesen werden.'));
    });
    this.worker.postMessage('uci');
  }

  handleLine(line) {
    if (line === 'uciok') {
      this.worker.postMessage('setoption name Threads value 1');
      this.worker.postMessage('setoption name Hash value 32');
      this.worker.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
      this.ready = true;
      this.onReady();
      return;
    }
    const task = this.pending;
    if (!task) return;
    const score = line.match(/\bscore (cp|mate) (-?\d+)/);
    if (score) {
      const value = Number(score[2]);
      task.score = score[1] === 'mate'
        ? Math.sign(value || 1) * (10000 - Math.min(999, Math.abs(value)))
        : value;
      task.depth = Number(line.match(/\bdepth (\d+)/)?.[1] || task.depth || 0);
      this.onInfo({ depth: task.depth, scoreCp: task.score });
    }
    if (line.startsWith('bestmove ')) {
      this.pending = null;
      clearTimeout(task.timer);
      task.resolve({ scoreCp: task.score ?? 0, depth: task.depth ?? 0, bestMove: line.split(/\s+/)[1] });
    }
  }

  send(command) { this.worker.postMessage(command); }

  analyseFen(fen, depth = 10) {
    const run = async () => {
      if (this.failure) throw this.failure;
      if (!this.ready) await new Promise((resolve, reject) => {
        const started = Date.now();
        const check = () => {
          if (this.failure) reject(this.failure);
          else if (this.ready) resolve();
          else if (Date.now() - started > 20000) reject(new Error('Zeitüberschreitung beim Start von Stockfish.'));
          else setTimeout(check, 50);
        };
        check();
      });
      if (this.failure) throw this.failure;
      return new Promise((resolve, reject) => {
        const task = { resolve, reject, score: null, depth: 0, timer: null };
        this.pending = task;
        task.timer = setTimeout(() => {
          if (this.pending !== task) return;
          this.pending = null;
          try { this.send('stop'); } catch {}
          reject(new Error('Stockfish hat die Stellungsanalyse nicht rechtzeitig beendet.'));
        }, 60000);
        try {
          this.send('stop');
          this.send('position fen ' + fen);
          this.send('go depth ' + depth);
        } catch (error) {
          clearTimeout(task.timer);
          if (this.pending === task) this.pending = null;
          reject(error);
        }
      });
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }

  async analysePgn(pgn, { depth = 10, onProgress = () => {} } = {}) {
    const { Chess } = await import('https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js');
    const game = new Chess();
    game.loadPgn(pgn);
    const moves = game.history({ verbose: true });
    const replay = new Chess();
    const positions = [replay.fen()];
    for (const move of moves) {
      replay.move({ from: move.from, to: move.to, promotion: move.promotion });
      positions.push(replay.fen());
    }
    const evaluations = [];
    for (let index = 0; index < positions.length; index++) {
      const result = await this.analyseFen(positions[index], depth);
      evaluations.push(result.scoreCp);
      onProgress({ completed: index + 1, total: positions.length, depth: result.depth });
    }
    const moveResults = moves.map((move, index) => {
      const centipawnLoss = centipawnLossFromSideToMoveScores(
        evaluations[index], evaluations[index + 1]
      );
      const accuracy = accuracyFromCentipawnLoss(centipawnLoss);
      const classification = classifyCentipawnLoss(centipawnLoss);
      return { ply: index + 1, san: move.san, color: move.color, centipawnLoss, accuracy, classification };
    });
    const byColor = color => {
      const own = moveResults.filter(item => item.color === color);
      return {
        accuracy: own.length ? own.reduce((sum, item) => sum + item.accuracy, 0) / own.length : 0,
        mistakes: own.filter(item => item.classification === 'Fehler').length,
        blunders: own.filter(item => item.classification === 'Patzer').length,
        inaccuracies: own.filter(item => item.classification === 'Ungenauigkeit').length
      };
    };
    const finalWhiteCp = game.turn() === 'w' ? evaluations.at(-1) : -evaluations.at(-1);
    return { moves: moveResults, white: byColor('w'), black: byColor('b'), finalCp: finalWhiteCp, evaluations };
  }

  destroy() {
    const error = new Error('Stockfish-Analyse wurde beendet.');
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = null;
    }
    this.failure = error;
    this.worker.terminate();
  }
}
