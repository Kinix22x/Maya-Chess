import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const baseUrl = process.env.MAIA_TEST_BASE_URL || 'http://127.0.0.1:8000';
const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });

try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1
  });
  // Run the real pinned Stockfish 19 Lite single-threaded JS + WASM files.
  // The app still requests its production jsDelivr URLs; CI rewrites only
  // those two requests to the exact npm package files installed for this run.
  await context.route('https://cdn.jsdelivr.net/npm/stockfish@19.0.2/bin/stockfish-19-lite-single.js', route =>
    route.continue({ url: `${baseUrl}/node_modules/stockfish/bin/stockfish-19-lite-single.js` })
  );
  await context.route('https://cdn.jsdelivr.net/npm/stockfish@19.0.2/bin/stockfish-19-lite-single.wasm', route =>
    route.continue({ url: `${baseUrl}/node_modules/stockfish/bin/stockfish-19-lite-single.wasm` })
  );
  await context.addInitScript(() => {
    if (!localStorage.getItem('maiaChess.setup.v1')) {
      localStorage.setItem('maiaChess.setup.v1', JSON.stringify({
        side: 'white',
        elo: 1200,
        openingId: 'standard',
        openingName: 'Standard',
        openingMoves: '',
        time: 'unlimited'
      }));
    }
  });

  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  console.log('Opening the mobile game screen…');
  await page.goto(`${baseUrl}/game.html`, { waitUntil: 'domcontentloaded' });

  console.log('Waiting for the browser Worker to download, verify, initialize and self-test Maia…');
  await page.waitForFunction(
    () => document.querySelector('#engine-state')?.textContent.trim() === 'BEREIT',
    undefined,
    { timeout: 240000 }
  );
  const cachedAssets = await page.evaluate(async () => {
    const cache = await caches.open('maia-chess-engine-v1');
    return (await cache.keys()).map(request => request.url);
  });
  assert.ok(cachedAssets.some(url => url.includes('maia3-5m.onnx')), 'The Maia model should be present in CacheStorage');
  assert.ok(cachedAssets.some(url => url.includes('ort-wasm-simd-threaded.wasm')), 'The ONNX WASM should be present in CacheStorage');

  const boardSquares = await page.locator('#chess-board [data-square]').count();
  assert.equal(boardSquares, 64, 'The game board must render 64 interactive squares');

  console.log('Playing 1. e4 against the actual Maia model…');
  await page.locator('#chess-board [data-square="e2"]').click();
  await page.locator('#chess-board [data-square="e4"]').click();

  await page.waitForFunction(
    () => document.querySelector('#move-count')?.textContent.trim() === '2 HALBZÜGE',
    undefined,
    { timeout: 60000 }
  );
  const moves = await page.locator('#move-list').innerText();
  assert.match(moves, /e4/, 'The human e4 move should be in the move list');
  const boardAfterMaia = await page.locator('#chess-board').innerText();
  assert.ok(boardAfterMaia.trim().length > 0, 'The board should remain rendered after Maia replies');

  // Exercise the Stockfish game-analysis UI with a deterministic UCI test worker.
  // This validates PGN replay, queued analysis, progress and report rendering,
  // but does not benchmark or validate the real Stockfish engine strength.
  await page.waitForFunction(
    () => document.querySelector('[data-sf-score]')?.textContent.trim() !== '—',
    undefined,
    { timeout: 30000 }
  );
  assert.match(await page.locator('[data-sf-status]').innerText(), /Stockfish bereit|Live-Bewertung/,
    'The real Stockfish worker should complete its UCI handshake');
  assert.match(await page.locator('[data-sf-score]').innerText(), /[+-]?\\d+\\.\\d+/,
    'The real Stockfish engine should return a numeric evaluation');
  await page.evaluate(() => {
    document.dispatchEvent(new CustomEvent('maya:live-position', {
      detail: {
        fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        pgn: '1. e4 e5 2. Nf3 Nc6',
        gameOver: true
      }
    }));
  });
  await page.waitForFunction(
    () => document.querySelector('[data-sf-status]')?.textContent.includes('Analyse abgeschlossen'),
    undefined,
    { timeout: 30000 }
  );
  assert.match(await page.locator('[data-sf-report]').innerText(), /Weiß:.*Schwarz:/s,
    'The Stockfish report should include both players');
  assert.equal(await page.locator('.sf-move-row').count(), 4,
    'The Stockfish report should include one row for each PGN move');
  assert.match(await page.locator('[data-sf-progress]').innerText(), /5 \/ 5 Stellungen/,
    'Stockfish analysis progress should reach all replayed positions');

  console.log('Saving and restoring the browser game…');
  await page.locator('#save-game').click();
  const savedCount = await page.evaluate(() => JSON.parse(localStorage.getItem('maiaChess.games.v1') || '[]').length);
  assert.equal(savedCount, 1, 'The game should be saved in local storage');
  const savedId = await page.locator('#saved-game-select').inputValue();
  assert.ok(savedId, 'The saved game should appear in the selector');
  await page.locator('#load-game').click();
  await page.waitForFunction(
    () => document.querySelector('#move-count')?.textContent.trim() === '2 HALBZÜGE',
    undefined,
    { timeout: 10000 }
  );

  console.log('Checking undo after the full human/AI turn…');
  await page.locator('#undo-move').click();
  await page.waitForFunction(
    () => document.querySelector('#move-count')?.textContent.trim() === '0 HALBZÜGE',
    undefined,
    { timeout: 10000 }
  );

  console.log('Reloading with binary network requests blocked to verify CacheStorage reuse…');
  const blockedAssetRequests = [];
  await context.route(/maia3-5m\\.onnx|ort-wasm-simd-threaded\\.wasm/, async route => {
    blockedAssetRequests.push(route.request().url());
    await route.abort();
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelector('#engine-state')?.textContent.trim() === 'BEREIT',
    undefined,
    { timeout: 60000 }
  );
  assert.deepEqual(blockedAssetRequests, [], 'Cached model and WASM should avoid network requests on reload');

  console.log('Checking built-in and custom opening workflows…');
  await page.goto(`${baseUrl}/openings.html`, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator('.opening-entry').count(), 31, 'Thirty opening lines plus the standard start position should be listed');
  const openingValidation = await page.evaluate(async () => {
    const [{ Chess }, { BUILTIN_OPENINGS }] = await Promise.all([
      import('https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js'),
      import('/src/js/opening-data.js')
    ]);
    return BUILTIN_OPENINGS.map(opening => {
      try {
        const chess = new Chess();
        if (opening.moves) chess.loadPgn(opening.moves + ' *');
        return { id: opening.id, valid: true };
      } catch (error) {
        return { id: opening.id, valid: false, error: error.message };
      }
    });
  });
  assert.equal(openingValidation.length, 31, 'Thirty opening lines plus standard position should be available');
  assert.ok(openingValidation.every(item => item.valid), 'Every built-in opening PGN must be legal: ' + JSON.stringify(openingValidation.filter(item => !item.valid)));

  await page.locator('#opening-name').fill('Browser test opening');
  await page.locator('#opening-pgn').fill('1. d4 d5 2. Bf4 Nf6 3. e3');
  await page.locator('#add-opening-form button[type="submit"]').click();
  assert.equal(await page.locator('.opening-entry').count(), 32, 'A valid custom opening should be added');

  await page.locator('#opening-name').fill('Invalid opening');
  await page.locator('#opening-pgn').fill('1. e4 e5 2. Kxh1');
  await page.locator('#add-opening-form button[type="submit"]').click();
  assert.match(await page.locator('#form-message').innerText(), /nicht gültig/i);
  assert.equal(await page.locator('.opening-entry').count(), 32, 'An illegal opening must not be stored');

  const customOpening = await page.evaluate(() => {
    const items = JSON.parse(localStorage.getItem('maiaChess.openings.v1') || '[]');
    return items.find(item => item.name === 'Browser test opening');
  });
  assert.ok(customOpening, 'The valid custom opening should persist locally');

  console.log('Starting a new game from the saved custom opening as Black…');
  await page.goto(`${baseUrl}/setup.html`, { waitUntil: 'domcontentloaded' });
  const openingValues = await page.locator('#opening-select option').evaluateAll(options => options.map(option => option.value));
  assert.equal(openingValues.length, 32, 'Setup should show thirty opening lines, standard start, plus the custom opening');
  assert.equal(new Set(openingValues).size, openingValues.length, 'Opening option values should be unique');
  await page.locator('input[name="side"][value="black"]').check();
  await page.locator('#opening-select').selectOption(customOpening.id);
  await page.locator('#setup-form button[type="submit"]').click();
  await page.waitForURL('**/game.html');
  const persistedSetup = await page.evaluate(() => JSON.parse(localStorage.getItem('maiaChess.setup.v1') || '{}'));
  console.log('Persisted custom-opening setup: ' + JSON.stringify(persistedSetup));
  assert.equal(persistedSetup.openingMoves, customOpening.moves, 'Setup must persist the selected custom move line');

  await page.waitForFunction(
    () => document.querySelector('#engine-state')?.textContent.trim() === 'BEREIT',
    undefined,
    { timeout: 60000 }
  );
  const customGameState = await page.evaluate(() => ({
    moveCount: document.querySelector('#move-count')?.textContent,
    turnStatus: document.querySelector('#turn-status')?.textContent,
    boardHint: document.querySelector('#board-hint')?.textContent,
    openingName: document.querySelector('#opening-name')?.textContent
  }));
  console.log('Custom-opening game state: ' + JSON.stringify(customGameState));
  assert.equal(await page.locator('#move-count').innerText(), '5 HALBZÜGE');
  assert.equal(await page.locator('#turn-status').innerText(), 'Du bist am Zug.');
  assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);

  console.log('Running a one-game real Maia opening-simulation smoke test…');
  await page.goto(`${baseUrl}/simulation.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#opening-picker input').length === 32);
  await page.waitForFunction(() => document.querySelector('#simulation-status')?.textContent.trim() === 'Bereit');
  await page.locator('#opening-picker input').evaluateAll(inputs => {
    inputs.forEach(input => { input.checked = input.value === 'italian'; });
  });
  await page.locator('#simulation-elo').selectOption('1200');
  await page.locator('#parallel-games').selectOption('1');
  await page.locator('#games-per-opening').fill('1');
  await page.locator('#start-simulation').click();
  await page.waitForFunction(
    () => document.querySelector('#simulation-status')?.textContent.trim() === 'Simulation abgeschlossen',
    undefined,
    { timeout: 240000 }
  );
  assert.equal(await page.locator('#completed-count').innerText(), '1', 'One real Maia pilot game should be committed');
  assert.equal(await page.locator('#target-count').innerText(), '1', 'Simulation target should be one game');
  assert.equal(await page.locator('#opening-results tr').count(), 1, 'The pilot opening should appear in live results');
  assert.equal(await page.locator('#export-pgn').isDisabled(), false, 'Completed pilot PGN export should be enabled');
  assert.notEqual(await page.locator('#eval-white-score').innerText(), '—', 'The Maia WDL evaluation bar should receive a model evaluation');
  assert.match(await page.locator('#current-turn').innerText(), /Partie beendet/, 'The live board should show the final position after the simulation game');
  assert.ok(await page.locator('#eval-white').evaluate(el => Number.parseFloat(el.style.height) >= 0), 'The White evaluation segment should render');
  assert.equal(await page.locator('#archive-game-list [data-game-id]').count(), 1, 'The archived opening should list its saved game');
  assert.equal(await page.locator('#archive-opening').inputValue(), 'italian', 'The archive should select the opening with saved games');
  await page.locator('#average-game').click();
  assert.match(await page.locator('#archive-title').innerText(), /Durchschnittspartie/, 'The representative average game should be generated');
  assert.ok(await page.locator('#archive-board .simulation-square').count() === 64, 'The archive board should render 64 squares');
  await page.locator('#archive-end').click();
  assert.match(await page.locator('#archive-position').innerText(), /Zug/, 'Archive move navigation should work');
  await page.locator('#archive-game-list [data-game-id]').first().click();
  assert.match(await page.locator('#archive-title').innerText(), /Partie 1/, 'An individual archived game should be playable');
  assert.deepEqual(pageErrors, [], `Simulation browser runtime errors: ${pageErrors.join('; ')}`);

  console.log('Running a four-game Maia worker-pool smoke test…');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: 8 });
    Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 8 });
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 17) Gecko/162.0 Firefox/162.0'
    });
  });
  await page.goto(baseUrl + '/simulation.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#opening-picker input').length === 32);
  await page.waitForFunction(() => document.querySelector('#run-meta')?.textContent !== 'Noch kein Lauf');
  await page.locator('#opening-picker input').evaluateAll(inputs => {
    inputs.forEach(input => { input.checked = input.value === 'italian'; });
  });
  await page.locator('#simulation-elo').selectOption('1200');
  await page.locator('#parallel-games').selectOption('4');
  await page.locator('#games-per-opening').fill('4');
  await page.locator('#start-simulation').click();
  await page.waitForFunction(
    () => document.querySelector('#simulation-status')?.textContent.trim() === 'Simulation abgeschlossen',
    undefined,
    { timeout: 240000 }
  );
  assert.equal(await page.locator('#completed-count').innerText(), '4', 'All concurrent Maia games should be committed');
  assert.equal(await page.locator('#target-count').innerText(), '4', 'Parallel smoke target should be four games');
  assert.match(await page.locator('#run-meta').innerText(), /4 Maia-Worker/, 'The adaptive engine should use four independent sessions on the simulated high-spec test device');
  assert.deepEqual(pageErrors, [], `Parallel simulation browser errors: ${pageErrors.join('; ')}`);
  console.log('PASS: Chromium verified the adaptive four-session Maia worker pool with real concurrent Maia-vs-Maia games.');
} finally {
  await browser.close();
}
