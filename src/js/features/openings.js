import { BUILTIN_OPENINGS } from '../opening-data.js';
import { getCustomOpenings, saveCustomOpenings } from '../storage.js';
const $=s=>document.querySelector(s); const list=$('#opening-list');
let customs=getCustomOpenings();
function escapeHTML(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function render(){
  const rows=[...BUILTIN_OPENINGS,...customs]; $('#opening-count').textContent=`${rows.length} ERÖFFNUNGEN`;
  list.innerHTML=rows.map(o=>`<div class="opening-entry"><div><b>${escapeHTML(o.name)}</b><small>${escapeHTML(o.moves||'Standard-Startposition')}</small></div>${o.custom?`<button type="button" data-delete="${escapeHTML(o.id)}" aria-label="${escapeHTML(o.name)} löschen">Löschen</button>`:'<span class="state-chip">VORLAGE</span>'}</div>`).join('');
}
$('#add-opening-form').addEventListener('submit',e=>{e.preventDefault();const name=$('#opening-name').value.trim(),moves=$('#opening-pgn').value.trim();if(!name||!moves)return;const id=`custom-${Date.now()}`;customs.push({id,name,moves,description:'Eigene Eröffnung',custom:true});if(saveCustomOpenings(customs)){e.target.reset();$('#form-message').textContent='Eröffnung lokal gespeichert.';render();}else{$('#form-message').textContent='Speichern nicht möglich.';}});
list.addEventListener('click',e=>{const btn=e.target.closest('[data-delete]');if(!btn)return;customs=customs.filter(o=>o.id!==btn.dataset.delete);saveCustomOpenings(customs);render();});
render();