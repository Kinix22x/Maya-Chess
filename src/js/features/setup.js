import { BUILTIN_OPENINGS } from '../opening-data.js';
import { MAIA_CONFIG } from '../engine/maia-config.js';
import { getCustomOpenings, saveSetup, getSetup } from '../storage.js';
const $ = s => document.querySelector(s);
const slider = $('#elo-slider'), eloText = $('#elo-value'), select = $('#opening-select');
const custom = getCustomOpenings();
const allOpenings = [...BUILTIN_OPENINGS, ...custom];
select.replaceChildren();
for (const opening of allOpenings) {
  const opt = document.createElement('option');
  opt.value = opening.id;
  opt.textContent = opening.name;
  select.append(opt);
}
const old = getSetup();
if (old) {
  slider.value = old.elo ?? 1200;
  const sideInput = document.querySelector(`input[name="side"][value="${old.side}"]`); if (sideInput) sideInput.checked = true;
  const openingExists = allOpenings.some(x=>x.id===old.openingId); if (openingExists) select.value=old.openingId;
  const timeInput = document.querySelector(`input[name="time"][value="${old.time}"]`); if (timeInput) timeInput.checked=true;
}
function getSelected(name){ return document.querySelector(`input[name="${name}"]:checked`)?.value ?? ''; }
function selectedOpening(){ return allOpenings.find(x=>x.id===select.value) ?? BUILTIN_OPENINGS[0]; }
function update(){
  eloText.textContent=slider.value; $('#preview-elo').textContent=slider.value; $('#preview-maia-elo').textContent=MAIA_CONFIG.chessComRapidToMaia[slider.value] ?? '—';
  const side=getSelected('side'); $('#preview-side').textContent=side==='black'?'Schwarz':side==='random'?'Zufällig':'Weiß';
  const op=selectedOpening(); $('#preview-opening').textContent=op.name; $('#opening-description').textContent=op.description || 'Eigene Eröffnung.';
  const time=getSelected('time'); $('#preview-time').textContent=time==='unlimited'?'Ohne Zeitlimit':time;
  document.querySelectorAll('.choice-card').forEach(card=>card.classList.toggle('selected',card.querySelector('input').checked));
}
slider.addEventListener('input',update); select.addEventListener('change',update);
document.querySelectorAll('input[name="side"],input[name="time"]').forEach(x=>x.addEventListener('change',update));
$('#setup-form').addEventListener('submit',e=>{ e.preventDefault(); const op=selectedOpening(); const setup={side:getSelected('side'),elo:Number(slider.value),openingId:op.id,openingName:op.name,openingMoves:op.moves,time:getSelected('time'),savedAt:new Date().toISOString()}; if(saveSetup(setup)) location.href='game.html'; else alert('Speichern war nicht möglich. Bitte prüfe den Speicher deines Browsers.'); });
update();