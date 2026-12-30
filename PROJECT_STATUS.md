[object Object]

## Performance optimization update

- [x] Use cross-origin-isolation-aware WASM threading: one thread when SharedArrayBuffer is unavailable; otherwise a conservative cap of up to two threads on mobile and four on desktop, based on reported logical cores.
- [x] Turbo+ skips per-ply WDL conversion because that value is only used for the live evaluation display; model move policy and sampling are unchanged.
- [x] Avoid JSON serialization when cloning the run record after each game.
- [x] Rebuild the full archive UI periodically (every 10 games and at opening completion) instead of after every game, avoiding repeated full-list DOM work on larger runs.
- [ ] Benchmark games/minute, CPU temperature, memory use, and long-run stability on the user's physical Android device.
- [ ] Benchmark desktop throughput and compare one-thread vs multi-thread WASM under cross-origin isolation.

These are code-level optimizations, not measured speed-up claims. Multi-threaded WASM only activates when the hosting site provides cross-origin isolation headers; a Netlify `_headers` file was added for this purpose. GitHub Pages may not apply those headers, so it safely falls back to one thread there.
