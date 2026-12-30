// Pinned browser inference assets for Maia-3 5M.
// Model and runtime are fetched only after a game is opened; verified before use.
export const MAIA_CONFIG = Object.freeze({
  model: Object.freeze({
    id: 'maia3-5m',
    name: 'Maia-3 5M',
    bytes: 21346652,
    sha256: 'ddae2aa893b5ca7ec94d24178871f1c337d09fd72ff38abe8d76b8ecf08cb942',
    url: 'https://raw.githubusercontent.com/Dash1971/maia-chess-android/4e80de9402f6d1944d6582d7a6ab09b8b33fe223/assets/models/maia3-5m.onnx'
  }),
  runtime: Object.freeze({
    version: '1.31.1',
    module: './vendor/ort.wasm.min.mjs',
    wasm: Object.freeze({
      bytes: 14848852,
      sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
      url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm'
    })
  }),
  cacheName: 'maia-chess-engine-v1',
  // Approximate cross-platform mapping: Chess.com Rapid display rating -> Maia model rating.
  // The conversion is provisional and based on a small linked-player comparison sample.
  elo: Object.freeze({ min: 600, max: 2200, step: 200 }),
  chessComRapidToMaia: Object.freeze({
    600: 1000, 800: 1200, 1000: 1300, 1200: 1500, 1400: 1600,
    1600: 1800, 1800: 1900, 2000: 2100, 2200: 2200
  }),
  sampling: Object.freeze({ temperature: 1.0, topP: 1.0 })
});

export function toMaiaElo(chessComRapidElo) {
  const mapped = MAIA_CONFIG.chessComRapidToMaia[chessComRapidElo];
  if (!Number.isInteger(mapped)) throw new Error('Für diese Chess.com-Rapid-Elo gibt es keine Maia-Zuordnung.');
  return mapped;
}
