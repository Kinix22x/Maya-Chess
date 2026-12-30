# Status

## Implemented in `integration/maia5m-browser`

- [x] Independent responsive website and mobile navigation
- [x] Setup flow with side selection, Maia Elo (600–2600), and opening selection
- [x] Custom openings are checked with a real chess rules library before saving
- [x] Interactive 8×8 board with legal moves, checkmate/draw detection, move list, and undo
- [x] Maia-3 5M FEN/history encoder and 4,352-entry move-policy mapping
- [x] Encoder verified against upstream 5M golden tensor SHA-256 fixtures (history on/off)
- [x] Legal-only policy sampling using the Maia move scores
- [x] Web Worker + ONNX Runtime Web/WASM inference adapter
- [x] Startup smoke test runs a real ONNX forward pass before the engine reports ready
- [x] CI downloads the pinned Maia model and WASM, verifies SHA-256, then compares real ONNX outputs against upstream 5M golden logits
- [x] Mobile Chromium end-to-end test: first-load engine init, human move, real Maia reply, save/load, undo, and verified CacheStorage reuse on reload
- [x] Expanded the simulation/opening library to 30 prepared opening lines plus the standard start position
- [x] Added Maia-3 WDL evaluation bar using the model's own [loss, draw, win] output, converted to White perspective (not Stockfish centipawns)
- [x] Improved live-board styling and last-move highlighting
- [x] Added select-all/default opening controls, Live/Turbo modes, and configurable game count up to 1,000,000 per opening
- [x] Browser smoke test updated to validate all 31 built-in entries and the evaluation bar
- [x] Custom PGN saving, invalid PGN rejection, and starting a game from a stored custom opening as Black
- [x] Pinned model/runtime assets with SHA-256 verification and browser cache
- [x] Local save/load/delete of games in the browser
- [x] Attribution and third-party license notices
- [x] Node test definitions and CI workflow added (13 adapter tests + syntax checks)

## Still to verify / improve

- [x] Run automated adapter tests in GitHub Actions (11 tests passing)
- [x] Verify the actual model makes a real Maia move in desktop Chromium (Android device/browser test remains open)
- [x] Verify first download and CacheStorage reuse in mobile-sized Chromium
- [ ] Measure memory use and stability on a physical Android device
- [x] Test custom opening creation, invalid-line rejection, and launch from stored custom PGN in mobile-sized Chromium
- [x] Verify save/load and undo in mobile-sized Chromium viewport (physical Android browser test remains open)
- [x] Promotion choice UI (queen, rook, bishop, knight)
- [ ] Add an optional move clock (not implemented yet)
- [ ] Merge/deploy the development branch after browser testing
- [ ] Measure actual Maia games/minute and long-run IndexedDB capacity on the user's Android device

**Important:** The engine adapter and game flow are now implemented in source, but this branch has not yet been run in the user's Android browser. A successful real-world Maia inference is not claimed until that test passes.


## Simulation speed and archive viewer

- Turbo+ mode suppresses all intermediate board and move-list DOM updates during a game; the final position is still rendered after each game. This reduces UI overhead without changing Maia inference, Elo, or sampling. It does not accelerate the neural network itself.
- The archive viewer lists all completed games in the currently selected run, grouped by opening, and allows move-by-move playback.
- The representative "average game" is a conditional majority line: at each position, it chooses the most frequent next move among games that share the already-selected move prefix. It is not a literal arithmetic average of games.
- Archived PGNs are stored in IndexedDB and remain local to the browser.


## Chess.com Rapid rating mapping

The game and simulation UI now labels the selected target as Chess.com Rapid (600–2200, 200-point steps). Before Maia inference it maps the target through a provisional table to Maia input ratings 1000–2200. Both values are stored separately. This conversion is approximate and must be calibrated against a larger sample before claiming precise equivalence.
