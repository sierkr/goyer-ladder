// ============================================================
//  uitslag-invullen.js — v6.17.0
// ------------------------------------------------------------
//  Uitslag › "Uitslag invullen": een partij die niet in de app gespeeld is
//  alsnog invullen. Eén knop voor iedereen (Sierk, 22 dec 2026). Een speler
//  alleen partijen waar hij zelf in zat; een coördinator alles van het seizoen.
//  Drie stappen in één venster: invullen, "Klopt dit?", en na Bevestigen het
//  bestaande venster Ladderwijzigingen. De server (vulUitslagIn) controleert,
//  zet de partij op zijn plek en rekent alles erna opnieuw. De app schrijft niets.
//  v6.20.0: een coördinator kan een WhatsApp-bericht plakken; de server
//  (leesUitslagBericht) vult dan de velden in, in de volgorde van het bericht.
//  v6.26.0: staat een tweetal nog in een lopende partij, dan sluit de server die
//  mee; "Klopt dit?" zegt het erbij.
// ============================================================
import { functions, httpsCallable, IS_TEST, esc, escAttr } from './config.js';
import { store, alleLadders } from './store.js';
import { isCoordinatorRol, toast, serverFoutTekst } from './auth.js';
import { closeModal } from './admin.js';
import { getLadderSpelers } from './ladder-view.js';
import { showLadderChanges, ruimPartijLokaalOp } from './ronde.js';

const _vulUitslagInFn = httpsCallable(functions, 'vulUitslagIn');
const _leesBerichtFn = httpsCallable(functions, 'leesUitslagBericht');   // v6.20.0

// Alle uitslagen die bij matchplay over 18 holes kunnen.
const MATCHUITSLAGEN = ['1 up', '2 up', '2&1', '3&1', '3&2', '4&2', '4&3', '5&3', '5&4', '6&4', '6&5',
  '7&5', '7&6', '8&6', '8&7', '9&7', '9&8', '10&8'];

// ⚠ LETTERLIJK gelijk aan de functie in functions/index.js (rekentest
// "Uitslag invullen"): de volgorde waarin de partijtjes beslist zijn.
function volgordeVanBeslissen(scores, alles) {
  const teGaan = (scores || []).map(t => {
    const m = /^\d{1,2}&(\d{1,2})$/.exec(String(t || '').trim());
    if (m) return Number(m[1]);
    return /^\d{1,2} ?up$/i.test(String(t || '').trim()) ? 0 : null;
  });
  const plaatsen = teGaan.map((_, i) => i);
  if (alles && teGaan.some(g => g === null)) return plaatsen;
  return plaatsen.sort((a, b) => ((teGaan[b] || 0) - (teGaan[a] || 0)) || (a - b));
}

// ⚠ LETTERLIJK gelijk in js/uitslag-invullen.js en functions/index.js
// (rekentest "Uitslag invullen"). v6.26.0: wat gebeurt er met een lopende partij
// als deze tweetallen (sleutels "uid|uid", gesorteerd) een uitslag krijgen?
//   null       niets: een andere partij, of eentje die later begon
//   { sluit }  er blijft geen tweetal van ladderspelers over: sluiten
//   { over }   de partijtjes die overblijven: de anderen spelen door
function naUitslagInvullen(p, paren, scoreTs) {
  const sleutel = (x, y) => [x, y].sort().join('|');
  const uids = ((p && p.spelers) || []).map(s => s && s.uid).filter(Boolean);
  const alle = [];
  uids.forEach((x, i) => uids.slice(i + 1).forEach(y => alle.push(sleutel(x, y))));
  if (!alle.some(k => paren.includes(k))) return null;
  // Op de minuut: "Klaar om" kent geen seconden.
  if (scoreTs < Math.floor((Number(p.timestamp) || 0) / 60000) * 60000) return null;
  const partijtjes = (Array.isArray(p.matchups) ? p.matchups : []).filter(m => m && m.spelerA && m.spelerB);
  const sleutelVan = (m) => sleutel(m.spelerA.uid, m.spelerB.uid);
  const open = (partijtjes.length ? partijtjes.map(sleutelVan) : alle)
    .filter(k => !paren.includes(k) && !k.split('|').some(u => u.startsWith('gast_')));
  if (!open.length) return { sluit: true };
  const over = partijtjes.filter(m => !paren.includes(sleutelVan(m)));
  return over.length < partijtjes.length ? { over } : null;
}

// bericht: wat er geplakt is; uitBericht: de regels komen daaruit (dan geldt die volgorde)
let _ui = null;   // { ladderId, datum, tijd, regels: [{ winnaar, verliezer, score }], partijId, bericht, uitBericht }

const _mijnUid = () => store.huidigeBruiker?.uid || null;
const _ledenVan = (ladderId) => (alleLadders.find(l => l.id === ladderId)?.spelerIds || []);
// De ladders waar deze gebruiker een uitslag voor mag invullen.
function _invulLadders() {
  if (isCoordinatorRol()) return alleLadders;
  const uid = _mijnUid();
  return alleLadders.filter(l => uid && (l.spelerIds || []).includes(uid));
}

function tekenUitslagKnop() {
  const wrap = document.getElementById('uitslag-invullen-wrap');
  if (wrap) wrap.style.display = _invulLadders().length ? '' : 'none';
}

const _twee = (n) => String(n).padStart(2, '0');
const _datumVeld = (d) => `${d.getFullYear()}-${_twee(d.getMonth() + 1)}-${_twee(d.getDate())}`;
const _tijdVeld = (d) => `${_twee(d.getHours())}:${_twee(d.getMinutes())}`;
const _legeRegel = () => ({ winnaar: '', verliezer: '', score: '' });

function openUitslagInvullen() {
  const ladders = _invulLadders();
  if (!ladders.length) { toast('Je zit nog niet in een ladder'); return; }
  const nu = new Date();
  const eigen = ladders.find(l => (l.spelerIds || []).includes(_mijnUid())) || ladders[0];
  _ui = { ladderId: eigen.id, datum: _datumVeld(nu), tijd: _tijdVeld(nu), regels: [_legeRegel()],
    partijId: `gemeld_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` };
  if (!isCoordinatorRol()) _ui.regels[0].winnaar = _mijnUid();
  tekenUitslagInvullen();
  document.getElementById('modal-uitslag-invullen').classList.add('open');
}

function _spelersVan(ladderId) {
  return getLadderSpelers(ladderId).filter(s => _ledenVan(ladderId).includes(s.uid))
    .map(s => ({ uid: s.uid, naam: s.naam || '' })).sort((a, b) => a.naam.localeCompare(b.naam));
}
const _naam = (uid) => _spelersVan(_ui.ladderId).find(s => s.uid === uid)?.naam || '';

function tekenUitslagInvullen() {
  const spelers = _spelersVan(_ui.ladderId);
  const ladders = _invulLadders();
  const kies = (veld, i) => `<select data-ui-veld="${veld}" data-ui-regel="${i}" aria-label="${veld === 'winnaar' ? 'Wie won' : 'Van wie'}" onchange="uitslagRegelGewijzigd(${i},'${veld}',this.value)" style="flex:1;min-width:0;padding:10px 6px;-webkit-appearance:none;appearance:none;background-image:none;text-overflow:ellipsis">
    <option value="">Kies speler</option>${spelers.map(s => `<option value="${escAttr(s.uid)}" ${_ui.regels[i][veld] === s.uid ? 'selected' : ''}>${esc(s.naam)}</option>`).join('')}</select>`;
  const regels = _ui.regels.map((r, i) => `
    <div data-ui-blok="${i}" style="border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:10px">
      <div style="display:flex;align-items:center;gap:6px">${kies('winnaar', i)}<span style="font-size:13px;white-space:nowrap">won van</span>${kies('verliezer', i)}</div>
      <div style="display:flex;align-items:center;gap:8px;margin-top:8px"><span style="font-size:14px">met</span>
        <select data-ui-veld="score" data-ui-regel="${i}" aria-label="Uitslag" onchange="uitslagRegelGewijzigd(${i},'score',this.value)" style="flex:1;min-width:0;padding:10px 8px">
          <option value="">Uitslag onbekend</option>${MATCHUITSLAGEN.map(t => `<option value="${escAttr(t)}" ${r.score === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        ${_ui.regels.length > 1 ? `<button class="btn btn-sm btn-ghost" onclick="uitslagRegelWeg(${i})">Weg</button>` : ''}</div>
      ${_nietHerkend(r)}
    </div>`).join('');
  document.getElementById('uitslag-invullen-inhoud').innerHTML = `
    <h3>Uitslag invullen</h3>
    ${ladders.length > 1 ? `<div class="form-group"><label>Ladder</label><select id="ui-ladder" onchange="uitslagLadderGekozen(this.value)">
      ${ladders.map(l => `<option value="${escAttr(l.id)}" ${l.id === _ui.ladderId ? 'selected' : ''}>${esc(l.naam || l.id)}</option>`).join('')}</select></div>` : ''}
    ${isCoordinatorRol() ? `<div class="form-group"><label for="ui-bericht">Plak hier een bericht</label>
      <textarea id="ui-bericht" rows="3" maxlength="2000" oninput="uitslagBerichtGewijzigd(this.value)" style="width:100%;box-sizing:border-box;font-family:'DM Sans',sans-serif;font-size:16px;color:var(--dark);background:var(--card-bg);border:1.5px solid var(--border);border-radius:10px;padding:12px 14px;resize:vertical">${esc(_ui.bericht || '')}</textarea>
      <button class="btn btn-ghost btn-block" id="ui-lees" onclick="uitslagBerichtLezen()" style="margin-top:8px">Lees bericht</button></div>` : ''}
    <div style="display:flex;gap:10px">
      <div class="form-group" style="flex:1.2;min-width:0"><label for="ui-datum">Datum</label><input type="date" id="ui-datum" value="${escAttr(_ui.datum)}" onchange="uitslagTijdGewijzigd()" style="min-width:0"></div>
      <div class="form-group" style="flex:1;min-width:0"><label for="ui-tijd">Klaar om</label><input type="time" id="ui-tijd" value="${escAttr(_ui.tijd)}" onchange="uitslagTijdGewijzigd()" style="min-width:0"></div>
    </div>
    ${regels}
    ${_ui.regels.length < 6 ? '<button class="btn btn-ghost btn-block" id="ui-erbij" onclick="uitslagRegelErbij()">+ Nog een uitslag</button>' : ''}
    <div class="modal-actions">
      <button class="btn btn-ghost" style="flex:1" onclick="closeModal('modal-uitslag-invullen')">Annuleren</button>
      <button class="btn btn-primary" style="flex:2;justify-content:center" id="ui-verder" onclick="uitslagControleren()">Verder</button>
    </div>`;
}

// v6.20.0: welke namen uit het bericht zijn niet zeker? Die kies je zelf.
function _nietHerkend(r) {
  const weg = [!r.winnaar && r.winnaarTekst, !r.verliezer && r.verliezerTekst].filter(Boolean);
  return weg.length ? `<p data-ui-niet style="font-size:14px;color:var(--alert-text);margin:8px 0 0">Kies zelf: ${weg.map(esc).join(' en ')}</p>` : '';
}
function uitslagBerichtGewijzigd(tekst) { _ui.bericht = tekst; }

async function uitslagBerichtLezen() {
  const knop = document.getElementById('ui-lees');
  const bericht = (_ui.bericht || '').trim();
  if (!bericht) { toast('Plak eerst een bericht'); return; }
  if (!knop || knop.disabled) return;
  knop.disabled = true; knop.textContent = 'Bezig met lezen…';
  const ui = _ui, ladderId = _ui.ladderId;
  try {
    const d = (await _leesBerichtFn({ ladderId, isTest: IS_TEST, bericht }))?.data || {};
    if (_ui !== ui || ui.ladderId !== ladderId) return;   // intussen gesloten of een andere ladder
    const nu = new Date();
    ui.regels = d.uitslagen.map(u => ({ winnaar: u.winnaar, verliezer: u.verliezer, score: u.score || '', winnaarTekst: u.winnaarTekst, verliezerTekst: u.verliezerTekst }));
    ui.datum = _datumVeld(nu); ui.tijd = _tijdVeld(nu);
    ui.uitBericht = true;
    document.getElementById('toast')?.classList.remove('show');   // een melding van een vorige poging
    tekenUitslagInvullen();
    if (d.gelijk) toast('Een gelijke partij is overgeslagen; die kan hier niet ingevuld worden.', 9000);
  } catch (e) {
    if (_ui !== ui) return;
    toast(serverFoutTekst(e, 'Het bericht lezen lukt nu niet. Vul de uitslag met de hand in.'), 9000);
    const k = document.getElementById('ui-lees');
    if (k) { k.disabled = false; k.textContent = 'Lees bericht'; }
  }
}

function uitslagTijdGewijzigd() {
  _ui.datum = document.getElementById('ui-datum').value;
  _ui.tijd = document.getElementById('ui-tijd').value;
}
function uitslagLadderGekozen(id) {
  _ui.ladderId = id;
  _ui.regels = [_legeRegel()];
  _ui.uitBericht = false;
  if (!isCoordinatorRol()) _ui.regels[0].winnaar = _mijnUid();
  tekenUitslagInvullen();
}
function uitslagRegelGewijzigd(i, veld, waarde) {
  const r = _ui.regels[i];
  const vorige = r[veld];
  r[veld] = waarde;
  if (veld === 'score') return;
  const ander = veld === 'winnaar' ? 'verliezer' : 'winnaar';
  // Kies je dezelfde speler aan de andere kant, dan wisselen de twee van plek;
  // en kiest een speler een ander als winnaar, dan verloor hij zelf.
  if (waarde && r[ander] === waarde) r[ander] = vorige;
  else if (veld === 'winnaar' && waarde && !r.verliezer && vorige === _mijnUid()) r.verliezer = vorige;
  tekenUitslagInvullen();
}
function uitslagRegelErbij() { _ui.regels.push(_legeRegel()); tekenUitslagInvullen(); }
function uitslagRegelWeg(i) { _ui.regels.splice(i, 1); tekenUitslagInvullen(); }

// Wat er mist, of null. De server controleert alles nog een keer.
function _uitslagFout() {
  if (!_ui.datum || !_ui.tijd) return 'Vul de datum en de tijd in';
  if (_ui.regels.some(r => !r.winnaar || !r.verliezer)) return 'Kies bij elke uitslag twee spelers';
  const paren = _ui.regels.map(r => [r.winnaar, r.verliezer].sort().join('|'));
  if (new Set(paren).size !== paren.length) return 'Hetzelfde tweetal staat er twee keer in';
  const spelers = new Set(_ui.regels.flatMap(r => [r.winnaar, r.verliezer]));
  if (spelers.size > 4) return 'Een partij heeft hoogstens vier spelers';
  if (!isCoordinatorRol() && !spelers.has(_mijnUid())) return 'Je kunt alleen een partij invullen waar je zelf in speelde';
  if (_uitslagTijdstip() > Date.now() + 60000) return 'De datum of tijd ligt in de toekomst';
  return null;
}
const _uitslagTijdstip = () => new Date(`${_ui.datum}T${_ui.tijd}`).getTime();

// Staat een van deze tweetallen er die dag al? Voor de coördinator een regel
// bij "Klopt dit?"; een speler wordt door de server tegengehouden.
function _alIngevuld() {
  const dag = new Date(_uitslagTijdstip()).toDateString();
  const paren = new Set(_ui.regels.map(r => [r.winnaar, r.verliezer].sort().join('|')));
  const lijst = alleLadders.find(l => l.id === _ui.ladderId)?.data?.uitslagen || [];
  return lijst.some(u => u.scoreTs && new Date(u.scoreTs).toDateString() === dag
    && (u.matchupUids || []).some(m => paren.has([m.a, m.b].sort().join('|'))));
}

// v6.26.0: wat er met een lopende partij van dit tweetal gebeurt, in één zin.
function _lopendZinnen() {
  const paren = _ui.regels.map(r => [r.winnaar, r.verliezer].sort().join('|'));
  return (alleLadders.find(l => l.id === _ui.ladderId)?.actievePartijen || []).map(p => {
    const na = naUitslagInvullen(p, paren, _uitslagTijdstip());
    if (!na) return null;
    const d = new Date(p.timestamp || Date.now());
    const dag = d.toDateString() === new Date().toDateString() ? '' : d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' }) + ', ';
    const van = `de lopende partij van ${dag}${_tijdVeld(d)}`;
    return na.sluit ? `${van.charAt(0).toUpperCase() + van.slice(1)} wordt hiermee afgesloten.`
      : `Deze uitslag gaat uit ${van}; de anderen spelen door.`;
  }).filter(Boolean);
}

function uitslagControleren() {
  uitslagTijdGewijzigd();
  const fout = _uitslagFout();
  if (fout) { toast(fout); return; }
  const volg = _ui.uitBericht ? _ui.regels : volgordeVanBeslissen(_ui.regels.map(r => r.score), true).map(i => _ui.regels[i]);
  const wanneer = new Date(_uitslagTijdstip()).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
  const dubbel = _alIngevuld();
  if (dubbel && !isCoordinatorRol()) { toast('Deze partij staat er al. Speelden jullie die dag twee keer, vraag dan de coördinator.', 9000); return; }
  document.getElementById('uitslag-invullen-inhoud').innerHTML = `
    <h3>Klopt dit?</h3>
    <p style="font-size:15px;line-height:1.7;margin:0 0 12px" id="ui-klopt">${esc(wanneer.charAt(0).toUpperCase() + wanneer.slice(1))}, klaar om ${esc(_ui.tijd)}
      ${volg.map((r, i) => `<br>${volg.length > 1 ? `${i + 1}. ` : ''}${esc(_naam(r.winnaar))} won van ${esc(_naam(r.verliezer))}${r.score ? ` met ${esc(r.score)}` : ''}`).join('')}</p>
    ${dubbel ? '<p id="ui-dubbel" style="font-size:14px;color:var(--alert-text);margin:0 0 8px">Let op: dit tweetal staat er op deze dag al.</p>' : ''}
    <p style="font-size:14px;color:var(--mid);margin:0">Bij bevestigen telt deze partij mee voor de ladder.${_lopendZinnen().map(z => ` <span data-ui-lopend>${esc(z)}</span>`).join('')}</p>
    <div class="modal-actions">
      <button class="btn btn-ghost" style="flex:1" id="ui-terug" onclick="tekenUitslagInvullen()">Terug</button>
      <button class="btn btn-primary" style="flex:2;justify-content:center" id="ui-bevestig" onclick="uitslagBevestigen()">Bevestigen</button>
    </div>`;
}

async function uitslagBevestigen() {
  const knop = document.getElementById('ui-bevestig'), terug = document.getElementById('ui-terug');
  if (!knop || knop.disabled) return;
  knop.disabled = true; terug.disabled = true; knop.textContent = 'Bezig…';
  try {
    const res = await _vulUitslagInFn({
      ladderId: _ui.ladderId, isTest: IS_TEST, partijId: _ui.partijId, scoreTs: _uitslagTijdstip(),
      ...(_ui.uitBericht ? { volgorde: 'bericht' } : {}),
      uitslagen: _ui.regels.map(r => ({ winnaar: r.winnaar, verliezer: r.verliezer, score: r.score || null })),
    });
    const d = res?.data || {};
    (d.gesloten || []).forEach(id => ruimPartijLokaalOp(_ui.ladderId, id));   // v6.26.0
    closeModal('modal-uitslag-invullen');
    if (d.alVerwerkt) { toast('Deze uitslag was al verwerkt'); return; }
    showLadderChanges([], d.spelers, null, d.ook);
  } catch (e) {
    // Het partijnummer blijft gelijk: kwam de vraag toch aan, dan telt een
    // tweede poging niet dubbel.
    toast(serverFoutTekst(e, 'Opslaan mislukt. Probeer het opnieuw.'), 9000);
    knop.disabled = false; terug.disabled = false; knop.textContent = 'Bevestigen';
  }
}

Object.assign(window, { openUitslagInvullen, tekenUitslagInvullen, uitslagTijdGewijzigd, uitslagLadderGekozen,
  uitslagBerichtGewijzigd, uitslagBerichtLezen, uitslagRegelGewijzigd, uitslagRegelErbij, uitslagRegelWeg, uitslagControleren, uitslagBevestigen });

export { tekenUitslagKnop, volgordeVanBeslissen, MATCHUITSLAGEN };
