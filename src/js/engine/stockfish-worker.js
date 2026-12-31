// Stockfish 19 Lite single-threaded loader.
// Keep the worker same-origin; load the pinned engine script and its WASM from jsDelivr.
const STOCKFISH_BASE = 'https://cdn.jsdelivr.net/npm/stockfish@19.0.2/bin/';
self.Module = {
  locateFile(path) { return new URL(path, STOCKFISH_BASE).href; }
};
importScripts(STOCKFISH_BASE + 'stockfish-19-lite-single.js');
