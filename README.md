# Maia Chess

An independent, mobile-friendly chess website built around a locally running Maia-3 5M browser engine.

## Current features

- Play on an interactive chessboard with legal-move validation and all four promotion choices.
- Choose White, Black, or a random side.
- Select a Maia rating from 600 to 2600 Elo in 100-point steps.
- Start from built-in or custom SAN opening lines.
- Save and reload games locally in the same browser.
- Maia inference runs in isolated Web Workers using ONNX Runtime Web/WASM. The simulation adapts the number of independent sessions to the selected game concurrency and device capacity. Verified model/runtime assets are cached by the browser; each session reuses the cached files but owns its own inference memory.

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

Turbo+ avoids intermediate board rendering, WDL display conversion, and frequent full archive-list rebuilds. Completed games are still committed to IndexedDB individually so progress survives interruption. The simulation can keep 1, 4, 8, or 16 game states active concurrently, with 8 selected by default and 4 as the lower-load option. Maia requests are distributed to the least-queued inference session: high-end Android devices can use up to 4 independent Maia sessions, with lower session counts on devices with less available memory or CPU capacity; suitable desktop devices can use up to 4. Each session owns its ONNX memory, so memory use increases with session count; conservative device checks cap the pool. Each worker serializes its own requests, allowing up to one inference per session to run at a time.

On high-end Android devices, the pool can now use up to 4 independent Maia sessions when at least 8 logical cores and 8 GB of reported device memory are available; it uses 3 sessions on 8-core devices when browser memory reporting is unavailable, and 2 on more modest multi-core devices. Each session owns its ONNX memory, so the pool is deliberately capped to avoid unbounded memory use. If an extra session cannot initialize, the client retains the already-tested sessions and continues with the smaller pool instead of aborting the simulation. The actual ready session count is saved with the run. The pool shares a total budget of up to 4 WASM threads when the page is cross-origin isolated and SharedArrayBuffer is available. Without those headers, each session safely uses one WASM thread. The repository includes a Netlify _headers file requesting cross-origin isolation; GitHub Pages may not apply those headers and will therefore use the single-threaded fallback. The no-history encoder now parses the current FEN once before filling Maia's eight repeated frames; regression tests verify that the generated tensor is byte-identical to the previous encoding. The simulation records average end-to-end prediction time, actual ONNX inference time, and worker/transfer overhead. These measurements help compare devices, but no universal speed-up factor is claimed: the target Android device still needs a physical benchmark. Maia's model, weights, Elo conditioning, legal-move filtering, temperature, Top-P sampling distribution, and policy outputs are unchanged.
