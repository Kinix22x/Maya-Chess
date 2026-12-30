const KEYS = {
  setup: 'maiaChess.setup.v1',
  openings: 'maiaChess.openings.v1',
  games: 'maiaChess.games.v1'
};

export function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    console.warn(`Could not read ${key}`, error);
    return fallback;
  }
}

export function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.error(`Could not save ${key}`, error);
    return false;
  }
}

export const getSetup = () => {
  const value = readJSON(KEYS.setup, null);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
};
export const saveSetup = value => writeJSON(KEYS.setup, value);
export const getCustomOpenings = () => {
  const value = readJSON(KEYS.openings, []);
  return Array.isArray(value)
    ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item) && typeof item.id === 'string' && typeof item.name === 'string')
    : [];
};
export const saveCustomOpenings = value => writeJSON(KEYS.openings, value);
export const getSavedGames = () => {
  const value = readJSON(KEYS.games, []);
  return Array.isArray(value)
    ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item) && typeof item.id === 'string' && typeof item.pgn === 'string')
    : [];
};

export function saveSavedGame(game) {
  const current = getSavedGames();
  const next = [game, ...current.filter(item => item.id !== game.id)].slice(0, 30);
  return writeJSON(KEYS.games, next);
}

export function deleteSavedGame(id) {
  return writeJSON(KEYS.games, getSavedGames().filter(game => game.id !== id));
}
