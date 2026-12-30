# Third-party notices

## Maia-3 5M model and browser inference

This site uses the Maia-3 5M ONNX model, a historical 5-million-parameter Maia-3 export. The pinned model asset is fetched at runtime from:

- Source repository: https://github.com/Dash1971/maia-chess-android
- Pinned source commit: `4e80de9402f6d1944d6582d7a6ab09b8b33fe223`
- Model path: `assets/models/maia3-5m.onnx`
- SHA-256: `ddae2aa893b5ca7ec94d24178871f1c337d09fd72ff38abe8d76b8ecf08cb942`

The model and Maia-3 research are attributed to the University of Toronto Computational Social Science Lab (CSSLab). See the [Maia-3 project](https://github.com/CSSLab/maia3) and the model/source repository for model provenance and applicable terms. The 5M asset is not the newer 79M mobile model.

The Maia FEN encoder, move-vocabulary mapping, and sampling approach in `src/js/engine/maia-core.js` are adapted from Mobile Maia browser and Android implementation code. Copyright 2026 Mobile Maia contributors; SPDX-License-Identifier: AGPL-3.0-only. Source:
- https://github.com/Dash1971/mobilemaia.org
- https://github.com/Dash1971/maia-chess-android

The relevant source license is included in this repository's `LICENSE`.

## ONNX Runtime Web 1.31.1

The browser inference runtime is ONNX Runtime Web 1.31.1. The runtime JavaScript module and memory-bounded WebAssembly loader are included under `src/js/engine/`. ONNX Runtime is distributed under the MIT license. The MIT license and complete upstream third-party notices are included in:
- `src/js/engine/vendor/ONNX-LICENSE`
- `src/js/engine/vendor/ONNX-ThirdPartyNotices.txt`

Runtime source: https://github.com/microsoft/onnxruntime

The runtime WebAssembly binary is downloaded from the version-pinned jsDelivr URL and checked against the SHA-256 recorded in `src/js/engine/maia-config.js`.

## chess.js 1.4.0

The chess rules and legal-move generator are provided by [chess.js](https://github.com/jhlywa/chess.js), version 1.4.0, imported from jsDelivr. Copyright Jeff Hlywa and contributors; BSD-2-Clause. A copy of the license is included at `src/js/third-party/chess.js-BSD-2-Clause.txt`.

## Fonts

The site references DM Sans, DM Mono, and Space Grotesk from Google Fonts. Fonts are not bundled in this repository.
