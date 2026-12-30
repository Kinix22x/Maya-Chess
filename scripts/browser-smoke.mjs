import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const baseUrl = process.env.MAIA_TEST_BASE_URL || 'http://127.0.0.1:8000';
const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });

try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1
  });
  await context.addInitScript(() => {
    localStorage.setItem('maiaChess.setup.v1', JSON.stringify({
      side: 'white',
      elo: 1200,
      opening: 'standard',
      openingName: 'Standard',
      openingMoves: '',
      time: 'unlimited'
    }));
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

  assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);
  console.log('PASS: mobile Chromium loaded Maia, played a legal reply, saved/reloaded the game, and undid the turn.');
} finally {
  await browser.close();
}
