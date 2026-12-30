# Maya Chess — project status

## Adaptive Maia simulation performance

- [x] Keep the default simulation setting at 8 parallel game states.
- [x] Keep 4, 1, and 16 as selectable alternatives; 4 is the lower-load option.
- [x] Replace the single serialized inference queue with an adaptive worker pool.
- [x] Use up to 2 independent Maia-3 5M sessions on higher-memory, multi-core Android devices and up to 4 on suitable desktops.
- [x] Distribute requests to the least-queued session; each worker serializes its own inference requests.
- [x] Divide the WASM thread budget across sessions, using multi-threading only when cross-origin isolation and SharedArrayBuffer are available.
- [x] Measure end-to-end prediction latency, ONNX model runtime, and worker/transfer overhead per completed game and in the simulation summary.
- [x] Add unit tests for device pool selection and least-queued scheduling.
- [x] Add a real browser smoke test that runs two Maia games through the two-session pool.
- [x] Preserve the Maia-3 5M model, model hashes, Elo mapping, FEN encoding, legal-move filtering, temperature, Top-P, and random sampling path.
- [ ] Benchmark throughput, thermal behavior, memory use, and long-run stability on the user's actual Android device.
- [ ] Compare GitHub Pages single-thread fallback with a cross-origin-isolated deployment.

The pool is a throughput optimization, not a promise that every individual model inference becomes three times faster. Actual latency depends on the CPU, RAM, browser, hosting headers, and thermal state. The new simulation summary reports measured end-to-end prediction time separately from the ONNX session runtime and worker/transfer overhead so the effect can be evaluated on the target device.

## Validation

Automated validation includes JavaScript syntax checks, engine adapter tests, real Maia-3 5M ONNX output fixtures, and mobile Chromium browser tests. Passing CI does not replace a sustained benchmark on the target Android device.
