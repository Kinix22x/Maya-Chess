import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js';
import { BUILTIN_OPENINGS } from '../opening-data.js';
import { getCustomOpenings, saveCustomOpenings } from '../storage.js';

const $ = selector => document.querySelector(selector);
const list = $('#opening-list');
let customs = getCustomOpenings();

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function render() {
  const rows = [...BUILTIN_OPENINGS, ...customs];
  $('#opening-count').textContent = `${rows.length} ERÖFFNUNGEN`;
  list.innerHTML = rows.map(opening => `
    <div class="opening-entry">
      <div><b>${escapeHTML(opening.name)}</b><small>${escapeHTML(opening.moves || 'Standard-Startposition')}</small></div>
      ${opening.custom
        ? `<button type="button" data-delete="${escapeHTML(opening.id)}" aria-label="${escapeHTML(opening.name)} löschen">Löschen</button>`
        : '<span class="state-chip">VORLAGE</span>'}
    </div>
  `).join('');
}

$('#add-opening-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = $('#opening-name').value.trim();
  const moves = $('#opening-pgn').value.trim();
  if (!name || !moves) return;

  try {
    const chess = new Chess();
    chess.loadPgn(`${moves} *`);
    if (chess.history().length === 0) throw new Error('Die Zugfolge enthält keine Züge.');
  } catch (error) {
    $('#form-message').textContent = `Zugfolge nicht gültig: ${error.message}`;
    return;
  }

  const id = `custom-${Date.now()}`;
  customs.push({ id, name, moves, description: 'Eigene, geprüfte Eröffnung', custom: true });
  if (saveCustomOpenings(customs)) {
    event.target.reset();
    $('#form-message').textContent = 'Eröffnung gespeichert. Die Zugfolge wurde auf Legalität geprüft.';
    render();
  } else {
    $('#form-message').textContent = 'Speichern nicht möglich.';
  }
});

list.addEventListener('click', event => {
  const button = event.target.closest('[data-delete]');
  if (!button) return;
  customs = customs.filter(opening => opening.id !== button.dataset.delete);
  saveCustomOpenings(customs);
  render();
});

render();
