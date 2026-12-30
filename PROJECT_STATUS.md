[object Object]

## Performance optimization update

- [x] Use cross-origin-isolation-aware WASM threading: one thread when SharedArrayBuffer is unavailable; otherwise up to four threads, capped by reported logical cores.
- [x] Turbo+ skips per-ply WDL conversion because that value is only used for the live evaluation display; model move policy and sampling are unchanged.
- [x] Avoid JSON serialization when cloning the run record after each game.
- [x] Rebuild the full archive UI periodically (every 10 games and at opening completion) instead of after every game, avoiding repeated full-list DOM work on larger runs.
- [x] Add selectable multi-game scheduling (1, 4, 8, or 16 active games) with one shared model session and a serialized inference queue to avoid duplicate model memory.
- [ ] Benchmark games/minute, CPU temperature, memory use, and long-run stability on the user's physical Android device.
- [ ] Benchmark desktop throughput and compare one-thread vs multi-thread WASM under cross-origin isolation.

These are code-level optimizations, not measured speed-up claims. Multi-game scheduling overlaps up to sixteen independent game states while retaining one model/session and one inference request at a time; it does not imply a fourfold inference speed-up. Multi-threaded WASM only activates when the hosting site provides cross-origin isolation headers; a Netlify `_headers` file was added for this purpose. GitHub Pages may not apply those headers, so it safely falls back to one thread there.
