# Maia Chess

An independent, mobile-friendly chess website built around a locally running Maia-3 5M browser engine.

## Current features

- Play on an interactive chessboard with legal-move validation and all four promotion choices.
- Choose White, Black, or a random side.
- Select a Maia rating from 600 to 2600 Elo in 100-point steps.
- Start from built-in or custom SAN opening lines.
- Save and reload games locally in the same browser.
- Maia inference runs in one shared Web Worker/session using ONNX Runtime Web/WASM. The model and runtime are downloaded once, integrity-checked, and cached by the browser. WASM threading is enabled only when the page is cross-origin isolated; the thread count is capped at up to 4 on Android and desktop, further limited by reported logical cores.

## Rating scale

The UI rating is explicitly labelled **Chess.com Rapid**. Before inference, it is mapped to the Maia model's rating input using this provisional table: 600→1000, 800→1200, 1000→1300, 1200→1500, 1400→1600, 1600→1800, 1800→1900, 2000→2100, 2200→2200. This is an approximate cross-platform conversion based on a small linked-player comparison sample, not a validated universal rating formula. Run results store both the selected Chess.com Rapid rating and the Maia input so the distinction remains visible.

## Maia model

The engine uses **Maia-3 5M** (five million parameters), not the separate 79M Android model. On a first game, the page downloads roughly 36 MB (model + WASM runtime). Later visits can reuse the browser cache. The engine is not a Stockfish search engine: it predicts human-like move choices from Maia's learned move policy and selects only from legal moves.

The model and WASM files are downloaded from immutable/version-pinned upstream URLs and verified against SHA-256 hashes before use. Before displaying the engine as ready, the worker performs a real test inference and checks both Maia output heads.

## Run locally

Serve the repository over HTTP or HTTPS (not by opening the HTML file directly). For example:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`.

## Tests

```bash
npm test
npm run test:inference
```

The automated tests cover Maia's 64×97 input tensor, side-to-move orientation, history padding, upstream golden tensor hashes for history enabled/disabled, legal-only move selection, and known move-vocabulary index values. GitHub Actions also downloads the real 5M model and WASM, verifies their SHA-256 hashes, compares ONNX outputs against upstream golden logits, and runs an end-to-end mobile Chromium game test covering gameplay, save/load, undo, cache reuse, built-in opening entries, custom PGN validation, and starting from a saved custom opening.

## Development branch

Current work is being developed on:

https://github.com/Kinix22x/Maya-Chess/tree/integration/maia5m-browser

The GitHub Pages deployment workflow currently publishes `main`; this development branch is not live until it is merged or separately deployed.

## Licenses and attributions

See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The Maia-3 model and adapted browser inference code are subject to AGPL-3.0. The Android reference code and ONNX Runtime Web carry separate MIT notices; chess.js is BSD-2-Clause. See `THIRD_PARTY_NOTICES.md` for the precise attribution.


## Simulation performance

Turbo+ avoids intermediate board rendering, WDL display conversion, and frequent full archive-list rebuilds. Completed games are still committed to IndexedDB individually so progress survives interruption. The simulation can keep up to four game states active concurrently, chosen from browser-reported CPU and memory hints. All games share one Maia model/session; prediction calls are queued one at a time to avoid duplicated model memory and uncontrolled inference contention. The inference worker chooses a WASM thread count based on cross-origin isolation and available logical cores; browsers without the required SharedArrayBuffer isolation remain on one thread. The repository includes a Netlify `_headers` file requesting cross-origin isolation, which can unlock multi-threaded WASM on compatible hosts. GitHub Pages may not apply these headers, so it will safely fall back to one thread there. These changes are intended to reduce overhead, but no universal speed-up factor is claimed: actual games/minute must be measured on the target device. Maia's model, Elo conditioning, legal-move filtering, temperature, and Top-P sampling are unchanged.
