# Third-party notices

## Maia-3 5M model

This site uses **Maia-3 5M**, the historical 5-million-parameter Maia-3 export. It is not the newer 79M mobile model.

- Model project: https://github.com/CSSLab/maia3
- Published checkpoint: https://huggingface.co/UofTCSSLab/Maia3-5M
- Model licence: GNU Affero General Public License v3.0 (AGPL-3.0), as stated by the model distributor's [third-party notice](https://github.com/Dash1971/maia-chess-android/blob/4e80de9402f6d1944d6582d7a6ab09b8b33fe223/THIRD_PARTY_NOTICES.md).
- Runtime ONNX export source: https://github.com/Dash1971/maia-chess-android
- Pinned source commit: `4e80de9402f6d1944d6582d7a6ab09b8b33fe223`
- Model path: `assets/models/maia3-5m.onnx`
- Model SHA-256: `ddae2aa893b5ca7ec94d24178871f1c337d09fd72ff38abe8d76b8ecf08cb942`

The model is attributed to the University of Toronto Computational Social Science Lab (CSSLab). The binary is fetched from the pinned source commit at runtime; it is not copied into this repository.

## Maia browser inference and encoder adaptations

The Maia FEN encoder, move-vocabulary mapping, and sampling implementation are adapted from the following reference projects:

- Mobile Maia browser: https://github.com/Dash1971/mobilemaia.org — AGPL-3.0.
- Maia Chess for Android: https://github.com/Dash1971/maia-chess-android — original application code MIT, with Maia-3 separately licensed AGPL-3.0.

Copyright notices and source licences are retained. The complete AGPL-3.0 text is in this repository's `LICENSE`; the Android reference implementation's MIT notice is in `src/js/third-party/maia-chess-android-MIT-LICENSE.txt`.

## ONNX Runtime Web 1.31.1

The browser inference runtime is ONNX Runtime Web 1.31.1. The runtime JavaScript module and memory-bounded WebAssembly loader are included under `src/js/engine/`. ONNX Runtime is distributed under the MIT license. The MIT license and complete upstream third-party notices are included in:
- `src/js/engine/vendor/ONNX-LICENSE`
- `src/js/engine/vendor/ONNX-ThirdPartyNotices.txt`

Runtime source: https://github.com/microsoft/onnxruntime

The runtime WebAssembly binary is downloaded from the version-pinned jsDelivr URL and checked against the SHA-256 recorded in `src/js/engine/maia-config.js`.

## chess.js 1.4.0

The chess rules and legal-move generator are provided by [chess.js](https://github.com/jhlywa/chess.js), version 1.4.0, imported from jsDelivr. Copyright Jeff Hlywa and contributors; BSD-2-Clause. A copy of the license is included at `src/js/third-party/chess.js-BSD-2-Clause.txt`.

## Stockfish.js 19.0.2 Lite single-threaded\n\nThe optional game-analysis engine is Stockfish 19 Lite single-threaded, provided by [Stockfish.js](https://github.com/nmrugg/stockfish.js) and loaded from the version-pinned npm distribution via jsDelivr. The JavaScript engine and WebAssembly binary are licensed under GNU General Public License v3.0 (GPL-3.0). The engine is not bundled in this repository.\n\n## Fonts

The site references DM Sans, DM Mono, and Space Grotesk from Google Fonts. Fonts are not bundled in this repository.
