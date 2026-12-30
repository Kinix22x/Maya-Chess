const KEYS = { setup: 'maiaChess.setup.v1', openings: 'maiaChess.openings.v1' };
export function readJSON(key, fallback) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch (error) { console.warn(`Could not read ${key}`, error); return fallback; }
}
export function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (error) { console.error(`Could not save ${key}`, error); return false; }
}
export const getSetup = () => readJSON(KEYS.setup, null);
export const saveSetup = value => writeJSON(KEYS.setup, value);
export const getCustomOpenings = () => readJSON(KEYS.openings, []);
export const saveCustomOpenings = value => writeJSON(KEYS.openings, value);