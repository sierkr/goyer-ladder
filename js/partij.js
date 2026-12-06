// ============================================================
//  partij.js — Partij aanmaken, banen, naam helpers
// ============================================================
import { db, BANEN_DOC, LADDERS_COL, DEFAULT_STATE, esc, escAttr, functions, httpsCallable, laadBanen } from './config.js';
import { store, alleLadders, activeLadderId, alleToernooien, huidigeBruiker, playerSlotCount, aangepasteBanen } from './store.js';
import { getLadderData, isBeheerderRol, isCoordinatorRol, toast, meldFout, rondeVanSessie,
  voegActievePartijToe, werkActievePartijBij } from './auth.js';   // v6.6.0
import { objNaarRondes } from './knockout.js';
import { getLadderSpelers, isInLadder } from './ladder-view.js';
// v5.0.0 (punt 4): partijen krijgen een eigen document met scores per speler.
import { maakPartijDocument, verwijderPartijDocument, voegSpelerToeAanPartij, verwijderSpelerUitPartijDoc } from './scores.js';
import { SPELVORMEN, SPELVORM_VOLGORDE, spelvormZichtbaar, isNieuweSpelvorm, uitlegVerschuiving, bonusInstellingen } from './spelvormen.js';
// v5.8.0: alle handicaprekenwerk staat op een plek.
import { HCP_STANDAARD, hcpInstellingen, hcpOmschrijving, koppelSlagen, spelerSlagen,
         slagHoleLijst, partijHcpVan } from './hcp.js';
import { getFirestore, doc, collection, onSnapshot, setDoc, getDoc, getDocFromServer, updateDoc, deleteDoc, getDocs, addDoc, query, where, orderBy } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

//  PARTIJ SETUP
// ============================================================

// ============================================================
//  FORMULIER STATE — bewaren voor hard reload (update-detectie)
// ============================================================
// v3.0.0-11.33: sla het ingevulde partijformulier op in sessionStorage
// zodat na een automatische versie-reload de invoer hersteld wordt.
const PARTIJ_FORM_KEY = 'partijFormulierState';

function slaPartijFormulierOp() {
  try {
    const ladderId  = document.getElementById('partij-ladder-select')?.value || '';
    const baanNaam  = document.getElementById('baan-select')?.value || '';
    const startHole = document.getElementById('start-hole')?.value || '1';
    const aantalH   = document.getElementById('aantal-holes')?.value || '18';

    const slots = [];
    for (let i = 1; i <= 4; i++) {
      const slot  = document.getElementById('slot-' + i);
      const input = document.getElementById('player-' + i);
      const hcpEl = document.getElementById('hcp-' + i);
      if (!slot || !slot.dataset.spelerId) continue;
      slots.push({
        spelerId: slot.dataset.spelerId,
        naam:     input?.value || '',
        hcp:      hcpEl?.value || ''
      });
    }

    const state = {
      ladderId, baanNaam, startHole, aantalH, slots,
      speltype: document.querySelector('input[name="speltype"]:checked')?.value || 'matchplay',
      // v5.8.0: de handicapkeuzes horen net zo goed bij het formulier
      hcpPctVeld:   document.getElementById('hcp-pct')?.value || '75',
      hcpVerdeling: document.querySelector('input[name="hcp-verdeling"]:checked')?.value || 'volledig',
      hcpPlaatsing: document.querySelector('input[name="hcp-plaatsing"]:checked')?.value || 'laag',
      // v5.51.0
      taliban:      !!document.getElementById('taliban-aan')?.checked,
      talibanBasis: document.querySelector('input[name="taliban-basis"]:checked')?.value || 'netto',
      bonussen:     leesBonusFormulier(),   // v5.52.0
    };
    sessionStorage.setItem(PARTIJ_FORM_KEY, JSON.stringify(state));
  } catch(e) {
    console.warn('[partij] slaPartijFormulierOp mislukt:', e);
  }
}

function herstelPartijFormulier() {
  try {
    const raw = sessionStorage.getItem(PARTIJ_FORM_KEY);
    if (!raw) return;
    sessionStorage.removeItem(PARTIJ_FORM_KEY);
    const state = JSON.parse(raw);
    if (!state) return;

    // Baan herstellen
    if (state.baanNaam) {
      const baanSel = document.getElementById('baan-select');
      if (baanSel) { baanSel.value = state.baanNaam; onBaanSelect(); }
    }
    // Start-hole / aantal holes
    const shEl = document.getElementById('start-hole');
    const ahEl = document.getElementById('aantal-holes');
    if (shEl && state.startHole) shEl.value = state.startHole;
    if (ahEl && state.aantalH)   ahEl.value = state.aantalH;

    // Ladder
    if (state.ladderId) {
      const ladderSel = document.getElementById('partij-ladder-select');
      if (ladderSel) ladderSel.value = state.ladderId;
    }

    // Speltype
    if (state.speltype) {
      const radio = document.querySelector(`input[name="speltype"][value="${state.speltype}"]`);
      if (radio) { radio.checked = true; }
    }
    // v5.8.0: handicapkeuzes terugzetten
    const pctEl = document.getElementById('hcp-pct');
    if (pctEl && state.hcpPctVeld) pctEl.value = state.hcpPctVeld;
    zetRadio('hcp-verdeling', state.hcpVerdeling || 'volledig');
    zetRadio('hcp-plaatsing', state.hcpPlaatsing || 'laag');
    zetTaliban(state.taliban === true, state.talibanBasis);
    zetBonussen(state.bonussen);
    pasSpelvormZichtbaarToe(state.speltype);
    onSpeltypeChange();

    // Spelerslots herstellen — wacht tot spelerslijst beschikbaar is
    const probeerSlots = (pogingen) => {
      const spelers = getPartijLadderSpelers();
      if (spelers.length === 0 && pogingen > 0) {
        setTimeout(() => probeerSlots(pogingen - 1), 500);
        return;
      }
      (state.slots || []).forEach((s, i) => {
        const n = i + 1;
        // Voeg slot toe als het er nog niet is
        while (store.playerSlotCount < n) addPlayerSlot();
        selecteerPartijSpeler(n, s.spelerId, s.naam, parseFloat(s.hcp) || 0);
      });
    };
    probeerSlots(10);
  } catch(e) {
    console.warn('[partij] herstelPartijFormulier mislukt:', e);
    sessionStorage.removeItem(PARTIJ_FORM_KEY);
  }
}

// v3.0.0-11.34: alle banen komen uit Firestore (store.aangepasteBanen).
// Geen hardcoded BANEN_DB meer. alleBANEN() is de centrale lookup-functie
// voor zowel partij als toernooi.
function alleBANEN() {
  const result = {};
  aangepasteBanen.forEach(b => {
    result[b.naam] = { holes: b.holes, aangemaakt_door: b.aangemaakt_door };
  });
  result['Handmatig invoeren'] = { holes: null };
  return result;
}

// ============================================================
//  v5.8.0 — HANDICAPINSTELLINGEN IN HET FORMULIER
// ============================================================
function zetRadio(naam, waarde) {
  const radio = document.querySelector(`input[name="${naam}"][value="${waarde}"]`);
  if (radio) radio.checked = true;
}

// Leest de drie handicapkeuzes uit het formulier.
function leesHcpInstellingen() {
  const pctVeld = parseFloat(document.getElementById('hcp-pct')?.value);
  const pct = Number.isFinite(pctVeld)
    ? Math.min(100, Math.max(0, pctVeld)) / 100
    : HCP_STANDAARD.hcpPct;
  return {
    hcpPct: Math.round(pct * 1000) / 1000,
    hcpVerdeling: document.querySelector('input[name="hcp-verdeling"]:checked')?.value === 'relatief' ? 'relatief' : 'volledig',
    hcpPlaatsing: document.querySelector('input[name="hcp-plaatsing"]:checked')?.value === 'vanaf' ? 'vanaf' : 'laag',
  };
}

// Zet de drie keuzes in het formulier vanuit een partij(-achtig) object.
function vulHcpInstellingen(bron) {
  const i = hcpInstellingen(bron);
  const pctEl = document.getElementById('hcp-pct');
  if (pctEl) pctEl.value = Math.round(i.pct * 100);
  zetRadio('hcp-verdeling', i.verdeling);
  zetRadio('hcp-plaatsing', i.plaatsing);
}

// Groene rand om de gekozen optie, net als bij het speltype.
function onHcpOptieChange() {
  const verdeling = document.querySelector('input[name="hcp-verdeling"]:checked')?.value || 'volledig';
  const plaatsing = document.querySelector('input[name="hcp-plaatsing"]:checked')?.value || 'laag';

  // v5.8.2: het percentage in de toelichting meelaten lopen met wat er
  // ingevuld staat. "Volledig" las alsof het percentage dan niet meetelde,
  // terwijl het in beide gevallen wordt toegepast — het verschil zit alleen
  // in de handicap waarover gerekend wordt.
  const pct = Math.round(leesHcpInstellingen().hcpPct * 100);
  const volledigUitleg = document.getElementById('hcp-verdeling-volledig-uitleg');
  const relatiefUitleg = document.getElementById('hcp-verdeling-relatief-uitleg');
  if (volledigUitleg) volledigUitleg.textContent = `— ieder zijn eigen handicap × ${pct}%`;
  if (relatiefUitleg) relatiefUitleg.textContent = `— laagste krijgt niets, de rest het verschil × ${pct}%`;

  const zet = (id, actief) => {
    const el = document.getElementById(id);
    if (el) el.style.borderColor = actief ? 'var(--green)' : 'var(--border)';
  };
  zet('hcp-verdeling-volledig-label', verdeling === 'volledig');
  zet('hcp-verdeling-relatief-label', verdeling === 'relatief');
  zet('hcp-plaatsing-laag-label',  plaatsing === 'laag');
  zet('hcp-plaatsing-vanaf-label', plaatsing === 'vanaf');
}

function onSpeltypeChange() {
  const val = document.querySelector('input[name="speltype"]:checked')?.value || 'matchplay';
  // v5.8.0: "volledig of relatief" heeft geen betekenis bij matchplay: daar
  // wordt altijd het onderlinge verschil verrekend. v5.51.0: bij alle andere
  // spelvormen rekent ieder met zijn eigen nettoscore, dus daar wel.
  const verdelingWrap = document.getElementById('hcp-verdeling-wrap');
  if (verdelingWrap) {
    verdelingWrap.style.display = val !== 'matchplay' ? 'block' : 'none';
  }
  onHcpOptieChange();
  // v5.51.0: Taliban hoort alleen bij het Amerikaantje.
  const talibanWrap = document.getElementById('taliban-wrap');
  const talibanAan  = !!document.getElementById('taliban-aan')?.checked;
  if (talibanWrap) talibanWrap.style.display = val === 'amerikaantje' ? 'block' : 'none';
  const basisWrap = document.getElementById('taliban-basis-wrap');
  if (basisWrap) basisWrap.style.display = (val === 'amerikaantje' && talibanAan) ? 'block' : 'none';
  // v5.52.0: bonussen horen alleen bij Skins.
  const bonusWrap = document.getElementById('bonus-wrap');
  if (bonusWrap) bonusWrap.style.display = val === 'skins' ? 'block' : 'none';

  const hint = document.getElementById('speltype-hint');
  // v3.0.3: hint-tekst per speltype
  if (hint) {
    let tekst = '';
    if (val === 'amerikaantje') {
      tekst = 'Exact 3 spelers · 6 punten per hole · winnaar +2 plekken, verliezer −2';
    } else if (val === 'highlow') {
      tekst = 'Exact 4 spelers · 2 teams van 2 (slot 1+2 vs 3+4) · low/high-punt per hole · winnaars +1 plek, verliezers −1';
    } else if (isNieuweSpelvorm(val)) {
      // v5.51.0: uit het register, zodat de tekst niet kan afwijken van de regel.
      const sv = SPELVORMEN[val];
      const aantal = sv.min === sv.max ? `Exact ${sv.min} spelers` : `${sv.min}–${sv.max} spelers`;
      const ladder = sv.min === sv.max ? uitlegVerschuiving(sv.min)
        : `ladder: ${uitlegVerschuiving(2)} (bij 2) · ${uitlegVerschuiving(4)} (bij 4)`;
      tekst = `${aantal} · ${sv.uitleg} · ${ladder}`;
    }
    hint.textContent = tekst;
    hint.style.display = tekst ? 'block' : 'none';
  }
  SPELVORM_VOLGORDE.forEach(t => {
    const lab = document.getElementById(`speltype-${t}-label`);
    if (lab) lab.style.borderColor = val === t ? 'var(--green)' : 'var(--border)';
  });
}

// ============================================================
//  v5.51.0 — WELKE SPELVORMEN STAAN ER VOOR DEZE LADDER?
// ------------------------------------------------------------
//  Beheer → ladder → Instellingen bepaalt per spelvorm "zichtbaar". Matchplay
//  staat er altijd. `behoud` is de spelvorm van een lopende partij die wordt
//  aangepast: die blijft te kiezen, ook als hij intussen is uitgezet — anders
//  zou "Partij-instellingen aanpassen" ongemerkt de spelvorm omgooien.
// ============================================================
function pasSpelvormZichtbaarToe(behoud) {
  const ladderId = document.getElementById('partij-ladder-select')?.value || activeLadderId;
  const cfg = alleLadders.find(l => l.id === ladderId)?.config || null;
  let gekozenWeg = false;
  SPELVORM_VOLGORDE.forEach(t => {
    const lab = document.getElementById(`speltype-${t}-label`);
    if (!lab) return;
    const zien = spelvormZichtbaar(cfg, t) || t === behoud;
    lab.style.display = zien ? 'flex' : 'none';
    const radio = document.getElementById(`speltype-${t}`);
    if (!zien && radio?.checked) gekozenWeg = true;
  });
  if (gekozenWeg) {
    const mp = document.getElementById('speltype-matchplay');
    if (mp) mp.checked = true;
  }
  onSpeltypeChange();
}

function zetTaliban(aan, basis) {
  const box = document.getElementById('taliban-aan');
  if (box) box.checked = !!aan;
  zetRadio('taliban-basis', basis === 'bruto' ? 'bruto' : 'netto');
}

// ============================================================
//  v5.52.0 — BONUSSEN BIJ SKINS IN HET FORMULIER
// ============================================================
function leesBonusFormulier() {
  return bonusInstellingen({
    aan: [...document.querySelectorAll('#bonus-wrap input.bonus-aan:checked')].map(el => el.value),
    waarde: document.querySelector('input[name="bonus-waarde"]:checked')?.value,
    doorschuiven: document.querySelector('input[name="bonus-door"]:checked')?.value !== 'nee',
  });
}

function zetBonussen(b) {
  const inst = bonusInstellingen(b);
  document.querySelectorAll('#bonus-wrap input.bonus-aan').forEach(el => { el.checked = inst.aan.includes(el.value); });
  zetRadio('bonus-waarde', inst.waarde);
  zetRadio('bonus-door', inst.doorschuiven ? 'ja' : 'nee');
}

// Bonusvelden voor een partij: alleen bij Skins, en alleen als er iets aan staat.
function leesBonussen(speltype) {
  if (speltype !== 'skins') return null;
  const b = leesBonusFormulier();
  return b.aan.length ? { bonussen: b } : null;
}

// Taliban-velden voor een partij: alleen bij een Amerikaantje met vinkje.
function leesTaliban(speltype) {
  if (speltype !== 'amerikaantje' || !document.getElementById('taliban-aan')?.checked) return null;
  const basis = document.querySelector('input[name="taliban-basis"]:checked')?.value === 'bruto' ? 'bruto' : 'netto';
  return { taliban: true, talibanBasis: basis };
}

// v5.4.5: het baanmenu vullen uit de lijst in het geheugen.
function vulBaanSelect(sel, heeftOpgeslagen) {
  if (!sel) return;
  sel.innerHTML = '<option value="">— Selecteer baan —</option>';
  // v3.0.0-11.34: alle banen komen uit Firestore — één vlakke lijst, geen onderscheid
  aangepasteBanen.forEach(b => {
    sel.innerHTML += `<option value="${escAttr(b.naam)}">${esc(b.naam)}</option>`;
  });
  sel.innerHTML += `<option value="Handmatig invoeren">+ Handmatig invoeren / nieuwe baan</option>`;

  // Selecteer De Goyer als default, anders eerste beschikbare baan
  if (!heeftOpgeslagen && aangepasteBanen.length > 0) {
    const deGoyer = aangepasteBanen.find(b => b.naam === 'De Goyer');
    sel.value = deGoyer ? deGoyer.naam : aangepasteBanen[0].naam;
  }
}

// v5.4.5: melding onder het baanmenu, met eventueel een knop die het opnieuw
// probeert. Bewust een knop en niet de tekst "ververs de pagina": in de app op
// het beginscherm van een telefoon is er geen adresbalk en geen verversknop.
function toonBaanMelding(sel, tekst, opnieuw) {
  let el = document.getElementById('baan-melding');
  if (!el) {
    el = document.createElement('div');
    el.id = 'baan-melding';
    el.style.cssText = 'font-size:12px;margin-top:6px;color:var(--light)';
    sel.parentNode.insertBefore(el, sel.nextSibling);
  }
  el.innerHTML = '';
  if (!tekst) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  el.appendChild(document.createTextNode(tekst));
  if (opnieuw) {
    const knop = document.createElement('button');
    knop.type = 'button';
    knop.className = 'btn btn-sm btn-ghost';
    knop.style.cssText = 'margin-left:8px';
    knop.textContent = '↻ Opnieuw proberen';
    knop.onclick = () => { knop.disabled = true; opnieuw(); };
    el.appendChild(knop);
  }
}

// v5.4.5: banenlijst alsnog van de server halen als hij leeg is.
async function herstelBanen(sel, heeftOpgeslagen) {
  toonBaanMelding(sel, 'Banen worden opgehaald…');
  const r = await laadBanen(store, { vanServer: true });
  if (r.gelukt && (r.lijst || []).length > 0) {
    vulBaanSelect(sel, heeftOpgeslagen);
    toonBaanMelding(sel, '');
    return;
  }
  toonBaanMelding(sel,
    'De banen konden niet worden opgehaald. Controleer je verbinding.',
    () => herstelBanen(sel, heeftOpgeslagen));
}

function initPartijForm() {
  // v5.8.0: staat er een lopende partij open om aangepast te worden, dan vult
  // dit formulier zich met die partij in plaats van leeg te beginnen.
  if (_bewerkPartijId) { vulFormulierMetLopendePartij(); return; }
  zetFormulierModus(false);

  // v3.0.0-11.33: herstel eventueel opgeslagen formulierstate na versie-reload
  const heeftOpgeslagen = !!sessionStorage.getItem(PARTIJ_FORM_KEY);

  // Vul ladder selector — alleen ladders waar de huidige speler in zit
  const ladderSel = document.getElementById('partij-ladder-select');
  const isBeheerder = isCoordinatorRol();

  const uid = huidigeBruiker?.uid;
  const mijnLadders = isBeheerder
    ? alleLadders
    : alleLadders.filter(l => uid && isInLadder(l.id, uid));

  ladderSel.innerHTML = mijnLadders.map(l =>
    `<option value="${escAttr(l.id)}" ${l.id === activeLadderId ? 'selected' : ''}>${esc(l.naam)}</option>`
  ).join('');

  // Verberg selector als er maar één ladder beschikbaar is
  document.getElementById('partij-ladder-wrap').style.display = mijnLadders.length <= 1 ? 'none' : 'block';
  ladderSel.onchange = () => { herlaadPartijSpelers(); pasSpelvormZichtbaarToe(); };

  // v5.6.0: speltype-keuze voor iedereen. Stond sinds v3.0.0-11.97 alleen open
  // voor beheerder en coordinator; Amerikaantje en High-Low zijn gewone
  // spelvormen die elke speler moet kunnen kiezen.
  const speltypeWrap = document.getElementById('speltype-wrap');
  if (speltypeWrap) speltypeWrap.style.display = 'block';
  // Reset speltype naar matchplay bij (her)laden formulier
  const speltypeMatchplay = document.getElementById('speltype-matchplay');
  if (speltypeMatchplay) { speltypeMatchplay.checked = true; }
  // v5.8.0: handicapkeuzes terug naar de standaard (75% · volledig · laagste SI)
  if (!heeftOpgeslagen) vulHcpInstellingen(null);
  zetTaliban(false, 'netto');
  zetBonussen(null);
  pasSpelvormZichtbaarToe();

  const sel = document.getElementById('baan-select');
  vulBaanSelect(sel, heeftOpgeslagen);

  // v5.4.5: is de lijst leeg, dan is dat vrijwel nooit de waarheid — er staan
  // altijd minstens vijf vaste banen in Firestore. Het betekent dat het ophalen
  // bij het opstarten is misgegaan. Vroeger bleef het menu dan gewoon leeg,
  // zonder uitleg, tot de app volledig opnieuw startte. Nu haalt hij ze alsnog
  // op en zegt hij wat er aan de hand is.
  if (aangepasteBanen.length === 0) herstelBanen(sel, heeftOpgeslagen);

  // Player slots
  store.playerSlotCount = 0;
  document.getElementById('player-slots').innerHTML = '';
  addPlayerSlot();
  addPlayerSlot();

  // v3.0.0-11.33: herstel formulier na versie-reload (heeft eigen slot-logica)
  if (heeftOpgeslagen) {
    herstelPartijFormulier();
    return;
  }

  // Auto-selecteer ingelogde speler in slot 1
  // v3.0.0-11.33: als spelerslijst nog leeg is (race condition), retry tot 5s
  const probeerAutoSelect = (pogingen) => {
    const ladderSpelers = getPartijLadderSpelers();
    if (ladderSpelers.length === 0 && pogingen > 0) {
      setTimeout(() => probeerAutoSelect(pogingen - 1), 500);
      return;
    }
    if (huidigeBruiker) {
      const uidLocal = huidigeBruiker.uid;
      const gekoppeld = uidLocal ? ladderSpelers.find(s => s.uid === uidLocal) : null;
      if (gekoppeld) {
        selecteerPartijSpeler(1, gekoppeld.id, gekoppeld.naam, gekoppeld.hcp);
        vulKnockoutTegenstander(gekoppeld.naam);
      }
    }
  };
  probeerAutoSelect(10);

  // v11.19: starthole + aantal-holes inputs zijn direct zichtbaar, geen selector meer
}

function vulKnockoutTegenstander(spelersNaam) {
  const ladderId = document.getElementById('partij-ladder-select')?.value || activeLadderId;
  getDoc(doc(db, 'ladders', ladderId)).then(snap => {
    if (!snap.exists()) return;
    const data = snap.data();
    if ((data.type || '') !== 'knockout') return;
    const rondes = objNaarRondes(data.rondes);
    const huidigeRonde = rondes[rondes.length - 1] || [];
    const mijnPartij = huidigeRonde.find(p =>
      (p.a === spelersNaam || p.b === spelersNaam) && !p.winnaar
    );
    if (mijnPartij) {
      const tegenstander = mijnPartij.a === spelersNaam ? mijnPartij.b : mijnPartij.a;
      if (tegenstander) {
        const tegenspeler = getPartijLadderSpelers().find(s => s.naam === tegenstander);
        if (tegenspeler) selecteerPartijSpeler(2, tegenspeler.uid, tegenspeler.naam, tegenspeler.hcp);
      }
    }
  }).catch(e => console.error('vulKnockoutTegenstander mislukt:', e));
}

function getPartijLadderSpelers() {
  const ladderId = document.getElementById('partij-ladder-select')?.value || activeLadderId;
  return getLadderSpelers(ladderId).sort((a, b) => (a.rank || 999) - (b.rank || 999));
}

function herlaadPartijSpelers() {
  // Reset zoekbalk
  const zoek = document.getElementById('partij-speler-zoek');
  if (zoek) zoek.value = '';
  // Herlaad spelerslots bij wisselen van ladder
  store.playerSlotCount = 0;
  document.getElementById('player-slots').innerHTML = '';
  document.getElementById('add-player-btn').style.display = ''; const gb = document.getElementById('add-guest-btn'); if(gb) gb.style.display = '';
  addPlayerSlot();
  addPlayerSlot();
  // Pre-select eigen naam in slot 1
  if (huidigeBruiker) {
    const spelers = getPartijLadderSpelers();
    const uid     = huidigeBruiker.uid;
    // v3.0.0-9c: alleen uid-match
    const zelf = uid ? spelers.find(s => s.uid === uid) : null;
    if (zelf) {
      selecteerPartijSpeler(1, zelf.id, zelf.naam, zelf.hcp);
      vulKnockoutTegenstander(zelf.naam);
    }
  }
}

function filterPartijSpelers(zoek) {
  // Filter alle speler dropdowns op zoekterm
  const term = zoek.toLowerCase().trim();
  document.querySelectorAll('.player-select').forEach(sel => {
    const huidigeWaarde = sel.value;
    const reedsSel = Array.from(document.querySelectorAll('.player-select'))
      .filter(s => s !== sel).map(s => s.value).filter(v => v !== '');
    const spelers = getPartijLadderSpelers();
    sel.innerHTML = '<option value="">— Kies speler —</option>' +
      spelers.filter(s => !reedsSel.includes(String(s.uid)))
        .filter(s => !term || s.naam.toLowerCase().includes(term))
        .map(s => `<option value="${escAttr(s.uid)}" ${s.uid === huidigeWaarde ? 'selected' : ''}>${esc(s.naam)} (hcp ${Math.round(s.hcp)})</option>`)
        .join('');
  });
}

function voegGastSpelerToeAanPartij() {
  if (store.playerSlotCount >= 4) { toast('Maximaal 4 spelers'); return; }
  const naam = prompt('Naam gastspeler:');
  if (!naam?.trim()) return;
  const hcpStr = prompt(`Handicap voor ${naam.trim()}:`, '10');
  if (hcpStr === null) return;
  const hcp = parseFloat(hcpStr) || 0;
  const gastId = 'gast_' + Math.random().toString(36).slice(2, 10);

  // Zoek eerst een leeg slot op
  let leegSlot = null;
  for (let i = 1; i <= store.playerSlotCount; i++) {
    const slot = document.getElementById('slot-' + i);
    if (slot && !slot.dataset.spelerId) { leegSlot = i; break; }
  }

  if (leegSlot) {
    selecteerPartijSpeler(leegSlot, gastId, naam.trim(), hcp);
  } else {
    addPlayerSlot();
    selecteerPartijSpeler(store.playerSlotCount, gastId, naam.trim(), hcp);
  }
}

function addPlayerSlot() {
  if (playerSlotCount >= 4) return;
  store.playerSlotCount = store.playerSlotCount + 1;
  const n = playerSlotCount;

  const div = document.createElement('div');
  div.className = 'player-slot';
  div.id = 'slot-' + n;
  div.dataset.spelerId = '';
  div.innerHTML = `
    <div class="speler-zoek-wrap">
      <input type="text" class="speler-zoek-input player-select" id="player-${n}" placeholder="Zoek speler..." autocomplete="off"
        oninput="zoekPartijSpeler(${n}, this.value)"
        onfocus="zoekPartijSpeler(${n}, this.value)"
        onblur="setTimeout(() => sluitSpelerLijst(${n}), 150)">
      <div class="speler-zoek-lijst" id="speler-lijst-${n}"></div>
    </div>
    <input type="number" class="hcp-input" id="hcp-${n}" placeholder="hcp 18 holes" step="1" min="-10" max="54">
    ${n > 2 ? `<button class="btn btn-sm" style="background:#fde8e8;color:var(--red);border:none;padding:8px;border-radius:6px;cursor:pointer" onclick="removeSlot(${n})">✕</button>` : ''}
  `;
  document.getElementById('player-slots').appendChild(div);
  if (store.playerSlotCount >= 4) { document.getElementById('add-player-btn').style.display = 'none'; const gb = document.getElementById('add-guest-btn'); if(gb) gb.style.display = 'none'; }
}

function zoekPartijSpeler(n, zoek) {
  const lijst = document.getElementById('speler-lijst-' + n);
  const input = document.querySelector(`#slot-${n}`)?.closest('.player-slot-row')?.querySelector('input[type="text"]');
  if (!lijst) return;
  const spelers = getPartijLadderSpelers();
  const reedsSel = Array.from(document.querySelectorAll('.player-slot'))
    .filter(s => s.id !== 'slot-' + n)
    .map(s => s.dataset.spelerId).filter(v => v);
  const term = zoek.toLowerCase().trim();
  const gefilterd = spelers
    .filter(s => !reedsSel.includes(String(s.uid)))
    .filter(s => !term || s.naam.toLowerCase().includes(term));

  if (gefilterd.length === 0) {
    lijst.innerHTML = '<div class="speler-zoek-item geselecteerd">Geen spelers gevonden</div>';
  } else {
    lijst.innerHTML = gefilterd.map(s => `
      <div class="speler-zoek-item"
        data-id="${escAttr(s.uid)}"
        data-naam="${esc(s.naam)}"
        data-hcp="${escAttr(s.hcp)}"
        onpointerdown="event.preventDefault()"
        onclick="selecteerPartijSpelerEl(${n}, this)">
        ${esc(s.naam)} <span style="color:var(--light);font-size:12px">hcp ${Math.round(s.hcp)}</span>
      </div>
    `).join('');
  }

  // v11.16: geen JS-positioning meer — CSS regelt position:absolute; top:100% op de wrap.
  // Hiermee blijft de dropdown aan de input gekoppeld ook als iOS keyboard opent.
  lijst.style.display = 'block';
}

function selecteerPartijSpelerEl(n, el) {
  // v3.0.0-9c: id is nu een uid (string) — niet meer parseInt'en.
  // Gastspelers (numeric >= 90000) worden als string opgeslagen en bij startPartij
  // terug naar int geparsed.
  const id = el.dataset.id;
  const naam = el.dataset.naam;
  const hcp = parseFloat(el.dataset.hcp);
  selecteerPartijSpeler(n, id, naam, hcp);
}

function selecteerPartijSpeler(n, id, naam, hcp) {
  const slot = document.getElementById('slot-' + n);
  const input = document.getElementById('player-' + n);
  const hcpEl = document.getElementById('hcp-' + n);
  if (slot) slot.dataset.spelerId = String(id);
  if (input) input.value = naam;
  if (hcpEl) hcpEl.value = Math.round(hcp);
  sluitSpelerLijst(n);
}

function sluitSpelerLijst(n) {
  const lijst = document.getElementById('speler-lijst-' + n);
  if (lijst) lijst.style.display = 'none';
}

function refreshPlayerSlotOptions() {
  // Niet meer nodig met zoekbare inputs — lege functie voor compatibiliteit
}

function removeSlot(n) {
  document.getElementById('slot-' + n).remove();
  store.playerSlotCount = store.playerSlotCount - 1;
  document.getElementById('add-player-btn').style.display = ''; const gb = document.getElementById('add-guest-btn'); if(gb) gb.style.display = '';
}

function onBaanSelect() {
  const val = document.getElementById('baan-select').value;
  const hw = document.getElementById('baan-handmatig');
  const beheerWrap = document.getElementById('baan-beheer-wrap');
  beheerWrap.style.display = 'none';
  if (val === 'Handmatig invoeren') {
    hw.style.display = 'block';
    renderHandmatigHoles('partij');
  } else {
    hw.style.display = 'none';
    // Alleen beheerder/coordinator mag banen verwijderen
    if (isCoordinatorRol()) beheerWrap.style.display = 'block';
  }
}

// context: 'partij' (default) of 'toernooi'
function renderHandmatigHoles(context) {
  context = context || 'partij';
  const isTDag = context.startsWith('toernooi-');
  const dagNr  = isTDag ? context.split('-')[1] : null;
  const containerId  = isTDag ? `t-holes-handmatig-${dagNr}` : (context === 'toernooi' ? 't-holes-handmatig' : 'holes-handmatig');
  const naamInputId  = isTDag ? `t-baan-naam-nieuw-${dagNr}` : (context === 'toernooi' ? 't-baan-naam-nieuw' : 'baan-naam-nieuw');
  let html = `<div class="form-group" style="margin-bottom:10px">
    <label>Naam van de baan</label>
    <input type="text" id="${naamInputId}" placeholder="bijv. Golfbaan de Poel" style="font-size:16px">
  </div>`;

  // v3.0.0-11.108: scan-knop voor scorekaart-foto
  // v3.0.1: capture="environment" verwijderd — dwong op iOS (PWA) direct de camera af
  // en verborg de optie om een bestaande foto uit de bibliotheek te kiezen.
  html += `<div style="margin-bottom:12px">
    <input type="file" id="scorekaart-foto-input" accept="image/*"
      style="display:none" onchange="scanScorekaartFoto(this)">
    <button class="btn btn-ghost btn-block" onclick="document.getElementById('scorekaart-foto-input').click()"
      style="color:var(--green);border-color:var(--green-pale)">
      📸 Scan scorekaart (foto)
    </button>
    <div id="scan-status" style="font-size:12px;color:var(--mid);margin-top:4px;text-align:center"></div>
  </div>`;

  // v3.0.0-11.108: velden zijn leeg (geen defaults die toch nooit kloppen)
  html += '<div style="overflow-x:auto"><table style="border-collapse:collapse;font-size:13px;width:100%">';
  html += '<tr><th style="padding:6px 4px;text-align:left">Hole</th><th style="padding:6px 4px">PAR</th><th style="padding:6px 4px">SI</th></tr>';
  for (let i = 1; i <= 18; i++) {
    html += `<tr>
      <td style="padding:4px;font-weight:600">${i}</td>
      <td><input type="number" id="mpar-${i}" min="3" max="6" placeholder="—" inputmode="numeric" style="width:54px;padding:6px;border:1.5px solid #ddd;border-radius:6px;text-align:center;font-size:15px"></td>
      <td><input type="number" id="msi-${i}" min="1" max="18" placeholder="—" inputmode="numeric" style="width:54px;padding:6px;border:1.5px solid #ddd;border-radius:6px;text-align:center;font-size:15px"></td>
    </tr>`;
  }
  html += '</table></div>';
  html += `<button class="btn btn-ghost btn-block" onclick="slaAangepasteBaanOp('${context}')" style="margin-top:12px;color:var(--green);border-color:var(--green-pale)">
    Baan opslaan voor iedereen
  </button>`;
  document.getElementById(containerId).innerHTML = html;

  // Focus op par hole 1
  setTimeout(() => {
    const parH1 = document.getElementById('mpar-1');
    if (parH1) parH1.focus();
  }, 100);
}

// context: 'partij' (default), 'toernooi', of 'toernooi-{dagNr}'
async function slaAangepasteBaanOp(context) {
  context = context || 'partij';
  const isTDag = context.startsWith('toernooi-');
  const dagNr  = isTDag ? context.split('-')[1] : null;
  const naamInputId = isTDag ? `t-baan-naam-nieuw-${dagNr}` : (context === 'toernooi' ? 't-baan-naam-nieuw' : 'baan-naam-nieuw');
  const naam = document.getElementById(naamInputId)?.value?.trim();
  if (!naam) { toast('Geef de baan eerst een naam'); return; }

  if (!huidigeBruiker?.uid) { toast('Je bent niet ingelogd'); return; }

  // Lees holes — IDs zijn altijd mpar-N / msi-N ongeacht context
  const holes = [];
  let legeVelden = false;
  for (let i = 1; i <= 18; i++) {
    const parVal = document.getElementById('mpar-'+i)?.value;
    const siVal  = document.getElementById('msi-'+i)?.value;
    if (!parVal || !siVal) { legeVelden = true; continue; }
    const par = parseInt(parVal);
    const si  = parseInt(siVal);
    if (isNaN(par) || isNaN(si)) { legeVelden = true; continue; }
    holes.push({ par, si });
  }

  if (holes.length === 0) { toast('Vul eerst de par en SI in voor de holes'); return; }
  if (holes.length !== 9 && holes.length !== 18) {
    if (!confirm(`${holes.length} holes ingevuld (verwacht 9 of 18). Doorgaan?`)) return;
  }

  // Check dubbele naam
  if (aangepasteBanen.find(b => b.naam.toLowerCase() === naam.toLowerCase())) {
    toast('Er bestaat al een baan met deze naam'); return;
  }

  const nieuweBaan = {
    naam,
    holes,
    aangemaakt_door: huidigeBruiker.gebruikersnaam || huidigeBruiker.email || huidigeBruiker.uid || 'onbekend'
  };
  try {
    // v5.4.5 — WAT HIER MIS WAS, EN WAAROM HET ERNSTIG WAS.
    //
    // Tot nu toe stond hier: setDoc(BANEN_DOC, { lijst: aangepasteBanen }).
    // Dat schrijft de VOLLEDIGE lijst uit het geheugen van deze telefoon over
    // het document heen. Was die lijst leeg of onvolledig — bijvoorbeeld omdat
    // het ophalen bij het opstarten was misgegaan — dan wiste één klik op
    // "opslaan" alle banen van alle spelers, permanent. Er was geen enkele
    // controle die dat tegenhield.
    //
    // Nu halen we eerst de actuele lijst van de server (nadrukkelijk niet uit
    // de eigen kopie op het toestel) en zetten daar alleen de nieuwe baan bij.
    // Lukt dat ophalen niet, dan schrijven we niets. Liever niets opgeslagen
    // dan andermans banen gewist.
    const serverSnap  = await getDocFromServer(BANEN_DOC);
    const serverLijst = serverSnap.exists() ? (serverSnap.data().lijst || []) : [];
    if (serverLijst.some(b => (b.naam || '').toLowerCase() === naam.toLowerCase())) {
      toast('Er bestaat al een baan met deze naam'); return;
    }
    const nieuweLijst = [...serverLijst, nieuweBaan];
    await setDoc(BANEN_DOC, { lijst: nieuweLijst });
    store.aangepasteBanen = nieuweLijst;
    toast(`${naam} opgeslagen`);
    if (isTDag || context === 'toernooi') {
      // Verberg de handmatig-container voor dit dag-blok
      if (dagNr) {
        const hw = document.getElementById(`t-baan-handmatig-${dagNr}`);
        if (hw) hw.style.display = 'none';
      }
      window.dispatchEvent(new CustomEvent('baanToegevoegd', { detail: { naam } }));
    } else {
      initPartijForm();
      document.getElementById('baan-select').value = naam;
      document.getElementById('baan-handmatig').style.display = 'none';
    }
  } catch(e) {
    console.error('slaAangepasteBaanOp mislukt:', e);
    // v5.4.5: geen terugdraaien meer nodig — er is niets aan het geheugen
    // toegevoegd voordat de server het bevestigde.
    toast(e.code === 'unavailable'
      ? 'Geen verbinding met de server — de baan is niet opgeslagen.'
      : 'Fout bij opslaan: ' + (e.code || e.message || 'onbekend'));
  }
}

// ── v5.7.3: foto verkleinen vóór verzending ─────────────────
// Een schermafdruk (PNG) of moderne telefoonfoto is al snel 5-10 MB.
// De Cloud Function weigert alles boven ~3 MB, en Claude verkleint
// afbeeldingen boven 1568 px tóch zelf. Groot versturen heeft dus geen
// enkel nut: het kost alleen tijd, data en geld.
const SCAN_MAX_ZIJDE  = 1600;                // langste zijde in pixels
const SCAN_MAX_BASE64 = 3.5 * 1024 * 1024;   // marge onder de 4 MB-grens van de functie

// Geeft base64 (zonder 'data:'-voorvoegsel) terug, of null als het
// zelfs op de laagste kwaliteit niet onder de limiet komt.
async function verkleinScorekaartFoto(file) {
  const bitmap = await createImageBitmap(file);

  // Nooit vergroten: schaal is maximaal 1.
  const schaal  = Math.min(1, SCAN_MAX_ZIJDE / Math.max(bitmap.width, bitmap.height));
  const breedte = Math.max(1, Math.round(bitmap.width  * schaal));
  const hoogte  = Math.max(1, Math.round(bitmap.height * schaal));

  const canvas = document.createElement('canvas');
  canvas.width  = breedte;
  canvas.height = hoogte;

  const ctx = canvas.getContext('2d');
  // Witte ondergrond: JPEG kent geen transparantie. Zonder deze stap
  // worden doorzichtige delen van een PNG-schermafdruk zwart.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, breedte, hoogte);
  ctx.drawImage(bitmap, 0, 0, breedte, hoogte);
  if (bitmap.close) bitmap.close();

  // Kwaliteit stapsgewijs omlaag tot het past.
  for (const kwaliteit of [0.85, 0.7, 0.55, 0.4]) {
    const base64 = canvas.toDataURL('image/jpeg', kwaliteit).split(',')[1];
    if (base64.length <= SCAN_MAX_BASE64) return base64;
  }
  return null;
}

// v3.0.0-11.108: scorekaart-foto scannen via Cloud Function + Claude Vision
async function scanScorekaartFoto(fileInput) {
  const file = fileInput?.files?.[0];
  if (!file) return;

  const statusEl = document.getElementById('scan-status');
  if (statusEl) statusEl.textContent = '⏳ Foto wordt verkleind...';

  try {
    let base64    = null;
    let mediaType = 'image/jpeg';

    // Eerst verkleinen. Mislukt dat (bijvoorbeeld een HEIC-bestand dat de
    // browser niet kan tekenen), dan proberen we het origineel.
    try {
      base64 = await verkleinScorekaartFoto(file);
    } catch (verkleinFout) {
      console.warn('Verkleinen mislukt, origineel wordt geprobeerd:', verkleinFout);
    }

    if (!base64) {
      base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]); // strip data:...;base64,
        reader.onerror = () => reject(new Error('Foto lezen mislukt'));
        reader.readAsDataURL(file);
      });
      mediaType = file.type || 'image/jpeg';

      if (base64.length > 4 * 1024 * 1024) {
        if (statusEl) statusEl.textContent =
          '❌ Foto te groot en verkleinen lukte niet. Maak een gewone foto (JPEG) in plaats van een schermafdruk.';
        return;
      }
    }

    if (statusEl) statusEl.textContent = '⏳ Foto wordt geanalyseerd...';

    // Roep Cloud Function aan
    const scanFn = httpsCallable(functions, 'scanScorekaart');
    const result = await scanFn({ imageBase64: base64, mediaType });
    const holes = result.data?.holes;

    if (!holes || !Array.isArray(holes) || holes.length === 0) {
      if (statusEl) statusEl.textContent = '❌ Geen holes herkend. Probeer een duidelijkere foto.';
      return;
    }

    // Vul de velden in
    holes.forEach(h => {
      const parEl = document.getElementById(`mpar-${h.hole}`);
      const siEl  = document.getElementById(`msi-${h.hole}`);
      if (parEl && h.par != null) parEl.value = h.par;
      if (siEl && h.si != null)   siEl.value = h.si;
    });

    if (statusEl) statusEl.textContent = `✅ ${holes.length} holes herkend. Controleer de waarden en pas aan indien nodig.`;

    // Flash de ingevulde velden even groen
    holes.forEach(h => {
      ['mpar-', 'msi-'].forEach(prefix => {
        const el = document.getElementById(prefix + h.hole);
        if (el) {
          el.style.borderColor = '#2d6a4f';
          el.style.background = '#d8f3dc';
          setTimeout(() => { el.style.borderColor = '#ddd'; el.style.background = ''; }, 2000);
        }
      });
    });

  } catch(e) {
    console.error('scanScorekaartFoto mislukt:', e);
    const msg = e.code === 'functions/unauthenticated' ? 'Je moet ingelogd zijn'
      : e.code === 'functions/failed-precondition' ? 'API key niet ingesteld (neem contact op met beheerder)'
      : e.message || 'Scan mislukt';
    if (statusEl) statusEl.textContent = `❌ ${msg}`;
  } finally {
    // Reset file input zodat dezelfde foto opnieuw geselecteerd kan worden.
    // In 'finally', want de returns hierboven sloegen deze regel over.
    fileInput.value = '';
  }
}

async function verwijderAangepasteBaan() {
  const baanNaam = document.getElementById('baan-select').value;
  const baan = aangepasteBanen.find(b => b.naam === baanNaam);
  if (!baan) return;
  if (!confirm(`"${baanNaam}" verwijderen?`)) return;

  try {
    // v5.4.5: zelfde reden als bij opslaan — eerst de actuele lijst van de
    // server, daar deze ene baan uit halen, en die terugschrijven. Nooit de
    // lijst uit het geheugen over het document heen zetten.
    const serverSnap  = await getDocFromServer(BANEN_DOC);
    const serverLijst = serverSnap.exists() ? (serverSnap.data().lijst || []) : [];
    const nieuweLijst = serverLijst.filter(b => b.naam !== baanNaam);
    if (nieuweLijst.length === serverLijst.length) {
      store.aangepasteBanen = serverLijst;
      toast('Die baan staat er niet (meer) in'); initPartijForm(); return;
    }
    await setDoc(BANEN_DOC, { lijst: nieuweLijst });
    store.aangepasteBanen = nieuweLijst;
    toast('Baan verwijderd');
    initPartijForm();
  } catch(e) {
    console.error('verwijderAangepasteBaan mislukt:', e);
    toast(e.code === 'unavailable'
      ? 'Geen verbinding met de server — er is niets verwijderd.'
      : 'Fout bij verwijderen: ' + (e.code || e.message || 'onbekend'));
  }
}

// Geeft de actieve partij terug waar de ingelogde speler in zit
function mijnPartij() {
  if (!huidigeBruiker?.uid) return null;

  // ⚠ v5.40.0 — EEN GAST MET EEN RONDE-QR STAAT NIET IN DE SPELERSLIJST.
  //  Hieronder wordt de partij gezocht waar JIJ in speelt. Een gast die de
  //  QR van een ronde scant, staat daar niet in — die zou dus tegen een leeg
  //  ronde-scherm aankijken. Zijn sessie draagt het partijnummer; dat is waar
  //  hij hoort te zijn, en het komt uit het INLOGTOKEN, niet uit iets dat de
  //  app zelf kan verzinnen.
  const rondeUitQr = rondeVanSessie();
  if (rondeUitQr) {
    for (const l of alleLadders) {
      const p = (l.actievePartijen || []).find(x => x.partijId === rondeUitQr);
      if (p) return p;
    }
    return null;
  }

  const uid = huidigeBruiker.uid;

  // v3.0.0-9c: match alleen op uid. Entries uit de view-laag hebben een uid veld.
  // Legacy state.spelers[] zonder uid worden niet meer gematched.
  const zoekInPartijen = (partijen) => (partijen || []).find(p =>
    p.spelers.some(s => s.uid === uid)
  ) || null;

  // Zoek in alle ladders — geen activeLadderId onderscheid meer
  for (const l of alleLadders) {
    const gevonden = zoekInPartijen(l.actievePartijen);
    if (gevonden) return gevonden;
  }
  return null;
}

// ============================================================
//  v5.8.0 — EEN LOPENDE PARTIJ AANPASSEN
// ============================================================
//  Tot v5.7.3 kon je tijdens de ronde van alles wijzigen via losse knopjes op
//  de scorekaart: een handicap aantikken, een speler met een kruisje eruit
//  gooien, een potloodje bij de matchup, een aparte modal om iemand toe te
//  voegen. Vier plekken, vier keer dezelfde rekenregel opnieuw opgeschreven —
//  en daardoor vier plekken waar hij uit de pas kon lopen.
//
//  Nu is er een knop op het rondescherm die dit formulier opent met de
//  lopende partij erin. Alles is aanpasbaar; de scores blijven staan. De
//  partij houdt zijn eigen partijId, zodat de PIN van de volgpagina blijft
//  werken en meekijkers de ronde niet kwijtraken.
// ============================================================
let _bewerkPartijId = null;
let _bewerkLadderId = null;

function zoekBewerkPartij() {
  if (!_bewerkPartijId) return null;
  for (const l of alleLadders) {
    const gevonden = (l.actievePartijen || []).find(p => p.partijId === _bewerkPartijId);
    if (gevonden) return gevonden;
  }
  return null;
}

// Staat er ook maar een score op de kaart? Dan liggen baan en starthole vast:
// de scores worden bewaard als "hole 1 van de ronde, hole 2 van de ronde", dus
// een andere starthole zou de hele kaart een plek opschuiven.
function heeftScores(p) {
  const s = p?.scores || {};
  return Object.values(s).some(arr =>
    Array.isArray(arr) && arr.some(v => v !== null && v !== undefined && v !== ''));
}

function zetFormulierModus(bewerken) {
  const titel = document.getElementById('partij-card-titel');
  const startBtn = document.getElementById('partij-start-btn');
  const annuleerBtn = document.getElementById('partij-annuleer-btn');
  if (titel) titel.textContent = bewerken ? 'Partij aanpassen' : 'Nieuwe Partij';
  if (startBtn) startBtn.textContent = bewerken ? 'Wijzigingen opslaan' : 'Partij starten →';
  if (annuleerBtn) annuleerBtn.style.display = bewerken ? 'block' : 'none';
  if (!bewerken) {
    const baanSel = document.getElementById('baan-select');
    const shEl = document.getElementById('start-hole');
    if (baanSel) baanSel.disabled = false;
    if (shEl) shEl.disabled = false;
    const hint = document.getElementById('partij-vergrendeld-hint');
    if (hint) hint.style.display = 'none';
  }
}

// Vanaf het rondescherm: open dit formulier met de lopende partij erin.
function bewerkPartijInstellingen() {
  const p = mijnPartij();
  if (!p) { toast('Geen actieve partij'); return; }
  _bewerkPartijId = p.partijId;
  _bewerkLadderId = p.ladderId;
  const btn = document.getElementById('nav-partij-btn');
  if (btn) btn.click(); else initPartijForm();
}

function annuleerPartijBewerken() {
  _bewerkPartijId = null;
  _bewerkLadderId = null;
  zetFormulierModus(false);
  const btn = document.getElementById('nav-ronde-btn');
  if (btn) btn.click();
}

function vulFormulierMetLopendePartij() {
  const p = zoekBewerkPartij();
  if (!p) {
    // Partij is inmiddels afgesloten of verwijderd — val terug op een leeg
    // formulier in plaats van een half gevuld scherm te tonen.
    _bewerkPartijId = null;
    _bewerkLadderId = null;
    initPartijForm();
    return;
  }
  zetFormulierModus(true);
  const vergrendeld = heeftScores(p);

  // Ladder ligt vast bij een lopende partij.
  const ladderSel = document.getElementById('partij-ladder-select');
  if (ladderSel) {
    const ladder = alleLadders.find(l => l.id === p.ladderId);
    ladderSel.innerHTML = `<option value="${escAttr(p.ladderId)}">${esc(ladder?.naam || p.ladderId)}</option>`;
    ladderSel.value = p.ladderId;
    ladderSel.onchange = null;
  }
  const ladderWrap = document.getElementById('partij-ladder-wrap');
  if (ladderWrap) ladderWrap.style.display = 'none';

  // Baan: het menu vullen en de baan van de partij kiezen. Staat hij er niet
  // tussen (bijvoorbeeld een handmatig ingevoerde baan), dan wordt hij als
  // extra keuze toegevoegd zodat het menu niet leeg blijft.
  const sel = document.getElementById('baan-select');
  vulBaanSelect(sel, true);
  if (sel && p.baan && !Array.from(sel.options).some(o => o.value === p.baan)) {
    const opt = document.createElement('option');
    opt.value = p.baan; opt.textContent = p.baan;
    sel.appendChild(opt);
  }
  if (sel) { sel.value = p.baan || ''; onBaanSelect(); sel.disabled = vergrendeld; }

  const shEl = document.getElementById('start-hole');
  const ahEl = document.getElementById('aantal-holes');
  if (shEl) { shEl.value = p.startHole || 1; shEl.disabled = vergrendeld; }
  if (ahEl) ahEl.value = (p.holes || []).length || 18;
  const hint = document.getElementById('partij-vergrendeld-hint');
  if (hint) hint.style.display = vergrendeld ? 'block' : 'none';

  // Speltype en handicapkeuzes
  zetRadio('speltype', p.speltype || 'matchplay');
  vulHcpInstellingen(p);
  zetTaliban(p.taliban === true, p.talibanBasis);
  zetBonussen(p.bonussen);
  const speltypeWrap = document.getElementById('speltype-wrap');
  if (speltypeWrap) speltypeWrap.style.display = 'block';
  pasSpelvormZichtbaarToe(p.speltype || 'matchplay');

  // Spelers in de slots, in dezelfde volgorde als de partij — bij High-Low
  // bepaalt die volgorde de teams (slot 1+2 tegen 3+4).
  store.playerSlotCount = 0;
  document.getElementById('player-slots').innerHTML = '';
  const addBtn = document.getElementById('add-player-btn');
  const gastBtn = document.getElementById('add-guest-btn');
  if (addBtn) addBtn.style.display = '';
  if (gastBtn) gastBtn.style.display = '';
  const lijst = (p.spelers || []).slice(0, 4);
  const aantalSlots = Math.max(2, lijst.length);
  for (let i = 0; i < aantalSlots; i++) addPlayerSlot();
  lijst.forEach((s, i) => selecteerPartijSpeler(i + 1, s.uid, s.naam, partijHcpVan(s)));
}

// ─── Gedeelde bouwstenen voor starten en aanpassen ──────────
// Leest de spelerslots. `extraBekend` vangt spelers op die wel in de partij
// zitten maar niet (meer) in de ladderlijst staan, zoals gastspelers.
function leesSpelersUitFormulier(partijLadderSpelers, extraBekend = []) {
  const spelers = [];
  const nietHerkend = [];
  for (let i = 1; i <= 4; i++) {
    const slot  = document.getElementById('slot-' + i);
    const hcpEl = document.getElementById('hcp-' + i);
    if (!slot) continue;
    const spelerId = slot.dataset.spelerId;
    if (!spelerId) continue;

    const isGast = String(spelerId).startsWith('gast_');
    const speler = partijLadderSpelers.find(s => s.uid === spelerId)
      || extraBekend.find(s => s.uid === spelerId)
      || (isGast
          ? { uid: spelerId, naam: document.getElementById('player-' + i)?.value || 'Gast', hcp: parseFloat(hcpEl?.value) || 0, gast: true }
          : null);

    if (!speler) {
      nietHerkend.push(document.getElementById('player-' + i)?.value || `slot ${i}`);
      continue;
    }

    const ingevuld = Math.round(parseFloat(hcpEl?.value));
    const hcp = isNaN(ingevuld) ? (speler.partijHcp ?? speler.hcp ?? 0) : ingevuld;
    // Alleen de voor een partij benodigde velden — geen ranking-velden die
    // undefined kunnen zijn (prevRank etc.) en Firestore laten crashen.
    spelers.push({
      uid:  speler.uid,
      naam: speler.naam ?? '',
      hcp:  hcp,
      partijHcp: hcp,
      ...(speler.gast ? { gast: true } : {}),
    });
  }
  return { spelers, nietHerkend };
}

// Bouwt de onderlinge matchups. Amerikaantje en High-Low kennen ze niet.
function bouwMatchups(spelers, speltype, pct) {
  const matchups = [];
  // v5.51.0: alleen matchplay kent onderlinge partijen.
  if ((speltype || 'matchplay') !== 'matchplay') return matchups;
  for (let i = 0; i < spelers.length; i++) {
    for (let j = i + 1; j < spelers.length; j++) {
      const a = spelers[i], b = spelers[j];
      const { slagen, ontvangerUid } = koppelSlagen(a, b, pct);
      matchups.push({
        id: `${a.uid}-${b.uid}`,
        spelerA: a, spelerB: b,
        hcpOntvanger: ontvangerUid,
        hcpSlagen: slagen,
      });
    }
  }
  return matchups;
}

// Controleert de spelersaantallen die bij het speltype horen.
function speltypeKlopt(speltype, aantal) {
  if (speltype === 'amerikaantje' && aantal !== 3) { toast('Selecteer 3 spelers voor Amerikaantje'); return false; }
  if (speltype === 'highlow' && aantal !== 4) { toast('Selecteer 4 spelers voor High-Low'); return false; }
  // v5.51.0: de nieuwe spelvormen, uit het register.
  if (isNieuweSpelvorm(speltype)) {
    const sv = SPELVORMEN[speltype];
    if (aantal < sv.min || aantal > sv.max) {
      toast(sv.min === sv.max
        ? `Selecteer ${sv.min} spelers voor ${sv.naam}`
        : `Selecteer ${sv.min} tot ${sv.max} spelers voor ${sv.naam}`);
      return false;
    }
  }
  return true;
}

// ─── Wijzigingen op een lopende partij opslaan ──────────────
async function slaPartijInstellingenOp() {
  const p = zoekBewerkPartij();
  if (!p) { toast('Partij niet meer gevonden'); annuleerPartijBewerken(); return; }

  const vergrendeld = heeftScores(p);
  const partijLadderSpelers = getLadderSpelers(p.ladderId);
  const { spelers, nietHerkend } = leesSpelersUitFormulier(partijLadderSpelers, p.spelers || []);
  if (nietHerkend.length > 0) { toast(`Speler niet herkend, kies opnieuw: ${nietHerkend.join(', ')}`); return; }
  if (spelers.length < 2) { toast('Selecteer minimaal 2 spelers'); return; }

  const speltype = document.querySelector('input[name="speltype"]:checked')?.value || 'matchplay';
  if (!speltypeKlopt(speltype, spelers.length)) return;

  const inst = leesHcpInstellingen();

  // ── Holes bepalen ────────────────────────────────────────
  const oudeHoles = Array.isArray(p.holes) ? p.holes : [];
  const gevraagd = Math.max(1, Math.min(18, parseInt(document.getElementById('aantal-holes')?.value) || oudeHoles.length || 18));
  let nieuweHoles = oudeHoles;
  let startHole = p.startHole || 1;

  if (!vergrendeld) {
    // Nog geen enkele score: baan en starthole mogen gewoon opnieuw gekozen
    // worden, precies zoals bij een nieuwe partij.
    const baanNaam = document.getElementById('baan-select')?.value || p.baan;
    const banen = alleBANEN();
    let basis = [];
    if (baanNaam === 'Handmatig invoeren') {
      for (let i = 1; i <= 18; i++) {
        basis.push({ par: parseInt(document.getElementById('mpar-'+i)?.value || 4), si: parseInt(document.getElementById('msi-'+i)?.value || i) });
      }
    } else if (banen[baanNaam]?.holes) {
      basis = banen[baanNaam].holes;
    }
    if (basis.length === 0) { toast('Selecteer eerst een baan'); return; }
    const startH = Math.max(0, Math.min(17, (parseInt(document.getElementById('start-hole')?.value) || 1) - 1));
    startHole = startH + 1;
    nieuweHoles = Array.from({ length: gevraagd }, (_, i) => basis[(startH + i) % basis.length]);
    p.baan = baanNaam;
  } else if (gevraagd < oudeHoles.length) {
    // Ronde inkorten: de holes die wegvallen verdwijnen inclusief hun scores.
    const kwijt = oudeHoles.length - gevraagd;
    if (!confirm(`De ronde wordt ${kwijt} hole${kwijt !== 1 ? 's' : ''} korter. Ingevulde scores op die holes gaan verloren. Doorgaan?`)) return;
    nieuweHoles = oudeHoles.slice(0, gevraagd);
  } else if (gevraagd > oudeHoles.length) {
    // Ronde verlengen: dat kan alleen als de baan nog opgezocht kan worden.
    const basis = alleBANEN()[p.baan]?.holes;
    if (!Array.isArray(basis) || basis.length === 0) {
      toast('Deze baan kan niet meer worden opgezocht — de ronde kan niet langer worden gemaakt');
      return;
    }
    const startH = Math.max(0, (p.startHole || 1) - 1);
    nieuweHoles = Array.from({ length: gevraagd }, (_, i) => basis[(startH + i) % basis.length]);
  }

  // ── Wie komt erbij, wie gaat eruit ───────────────────────
  const oudeUids = (p.spelers || []).map(s => s.uid);
  const nieuweUids = spelers.map(s => s.uid);
  const verwijderd = oudeUids.filter(u => !nieuweUids.includes(u));
  const toegevoegd = nieuweUids.filter(u => !oudeUids.includes(u));

  if (verwijderd.length > 0) {
    const namen = verwijderd.map(u => (p.spelers.find(s => s.uid === u)?.naam || u).split(' ')[0]);
    const heeftIngevuld = verwijderd.some(u => (p.scores?.[u] || []).some(v => v !== null && v !== undefined && v !== ''));
    const vraag = heeftIngevuld
      ? `${namen.join(', ')} verlaat de partij. De al ingevulde scores van ${namen.length > 1 ? 'die spelers' : 'die speler'} gaan verloren. Doorgaan?`
      : `${namen.join(', ')} verwijderen uit de partij?`;
    if (!confirm(vraag)) return;
  }

  // ── Scores meenemen ──────────────────────────────────────
  const lengte = nieuweHoles.length;
  const nieuweScores = {};
  spelers.forEach(s => {
    const oud = Array.isArray(p.scores?.[s.uid]) ? p.scores[s.uid] : [];
    nieuweScores[s.uid] = Array.from({ length: lengte }, (_, i) => (oud[i] === undefined ? null : oud[i]));
  });

  // ── Partij bijwerken ─────────────────────────────────────
  // v5.51.0: de extra invoer van Wolf en Bingo Bango Bongo (scoredocumenten
  // waarvan de naam met _ begint) hoort niet bij een speler, maar mag bij het
  // aanpassen niet verdwijnen.
  Object.keys(p.scores || {}).filter(k => k.startsWith('_')).forEach(k => {
    const oud = Array.isArray(p.scores[k]) ? p.scores[k] : [];
    nieuweScores[k] = Array.from({ length: lengte }, (_, i) => (oud[i] === undefined ? null : oud[i]));
  });
  const vorigeStaat = JSON.stringify({ spelers: p.spelers, matchups: p.matchups, holes: p.holes, speltype: p.speltype, scores: p.scores,
    taliban: p.taliban, talibanBasis: p.talibanBasis, bonussen: p.bonussen });
  p.spelers = spelers;
  p.holes = nieuweHoles;
  p.startHole = startHole;
  p.speltype = speltype;
  p.scores = nieuweScores;
  p.hcpPct = inst.hcpPct;
  p.hcpVerdeling = inst.hcpVerdeling;
  p.hcpPlaatsing = inst.hcpPlaatsing;
  // v5.51.0: Taliban aan of uit, ook tijdens de partij.
  const tal = leesTaliban(speltype);
  if (tal) { p.taliban = true; p.talibanBasis = tal.talibanBasis; }
  else { delete p.taliban; delete p.talibanBasis; }
  // v5.52.0: bonussen aan of uit, ook tijdens de partij.
  const bon = leesBonussen(speltype);
  if (bon) p.bonussen = bon.bonussen; else delete p.bonussen;
  p.matchups = bouwMatchups(spelers, speltype, inst.hcpPct);

  try {
    // Scoredocumenten van vertrekkers opruimen, nieuwkomers een lege kaart.
    for (const uid of verwijderd) {
      await verwijderSpelerUitPartijDoc(p.ladderId, p.partijId, uid);
    }
    for (const uid of toegevoegd) {
      const s = spelers.find(x => x.uid === uid);
      await voegSpelerToeAanPartij(p.ladderId, p.partijId, s, lengte);
    }
    // De server controleert de uitslag tegen de matchups in het
    // partij-document, dus dat moet mee.
    await maakPartijDocument(p.ladderId, p);
    await werkActievePartijBij(p.ladderId, p.partijId);   // v6.6.0: alleen deze partij
  } catch (e) {
    console.error('[slaPartijInstellingenOp] opslaan mislukt:', e);
    // Draai de lokale wijziging terug, anders staat het scherm iets anders te
    // tonen dan er in de database staat.
    try {
      const terug = JSON.parse(vorigeStaat);
      p.spelers = terug.spelers; p.matchups = terug.matchups;
      p.holes = terug.holes; p.speltype = terug.speltype; p.scores = terug.scores;
      if (terug.taliban) { p.taliban = true; p.talibanBasis = terug.talibanBasis; }
      else { delete p.taliban; delete p.talibanBasis; }
      if (terug.bonussen) p.bonussen = terug.bonussen; else delete p.bonussen;
    } catch (_) {}
    toast('Wijzigingen konden niet worden opgeslagen: ' + (e?.message || e?.code || 'onbekende fout'));
    return;
  }

  _bewerkPartijId = null;
  _bewerkLadderId = null;
  zetFormulierModus(false);
  toast('Partij bijgewerkt ✓');
  const btn = document.getElementById('nav-ronde-btn');
  if (btn) btn.click();
}

async function startPartij() {
  // v5.8.0: dezelfde knop slaat wijzigingen op als er een lopende partij
  // wordt aangepast.
  if (_bewerkPartijId) {
    try { await slaPartijInstellingenOp(); }
    catch (e) { meldFout('Partijinstellingen opslaan', e); }
    return;
  }

  try {
  // ── Validatie 1: baan geselecteerd? ───────────────────────
  const baanNaam = document.getElementById('baan-select').value;
  if (!baanNaam) { toast('Selecteer eerst een baan'); return; }

  // ── Validatie 2: handmatige baan zonder naam? ─────────────
  if (baanNaam === 'Handmatig invoeren') {
    const handmatigNaam = document.getElementById('baan-naam-nieuw')?.value?.trim();
    if (!handmatigNaam) { toast('Geef de handmatige baan een naam'); return; }
  }

  // Bepaal ladder voor deze partij
  const partijLadderId = document.getElementById('partij-ladder-select')?.value || activeLadderId;
  const partijLadderSpelers = getPartijLadderSpelers();

  // ── Validatie 3: spelerslijst nog niet geladen (race condition)? ──
  // spelerIds zijn gevuld maar _usersCache nog leeg → partijLadderSpelers is []
  const ladder = alleLadders.find(l => l.id === partijLadderId);
  const heeftSpelerIds = (ladder?.spelerIds || ladder?.data?.spelerIds || []).length > 0;
  if (heeftSpelerIds && partijLadderSpelers.length === 0) {
    toast('Spelersdata nog niet geladen, probeer opnieuw');
    return;
  }

  // ── Collect players ───────────────────────────────────────
  // v5.8.0: het uitlezen van de slots is gedeeld met het aanpassen van een
  // lopende partij, zodat beide wegen dezelfde spelers opleveren.
  const { spelers, nietHerkend } = leesSpelersUitFormulier(partijLadderSpelers);

  if (nietHerkend.length > 0) {
    toast(`Speler niet herkend, kies opnieuw: ${nietHerkend.join(', ')}`);
    return;
  }

  // ── Validatie 4: minimaal 2 spelers geselecteerd? ─────────
  if (spelers.length < 2) { toast('Selecteer minimaal 2 spelers'); return; }

  // v3.0.0-11.97: Amerikaantje vereist exact 3 spelers, High-Low exact 4
  const speltype = document.querySelector('input[name="speltype"]:checked')?.value || 'matchplay';
  if (!speltypeKlopt(speltype, spelers.length)) return;

  // v5.8.0: handicappercentage, verdeling en plaatsing van de slagen
  const hcpInst = leesHcpInstellingen();

  // v3.0.0-11.24: zit een van deze spelers al in een actieve partij?
  // Check ALLE ladders, niet alleen de actieve. String-vergelijking voor id-types.
  // Gastspelers (id >= 90000) worden overgeslagen — die zijn per partij uniek.
  const alleActieve = [];
  for (const l of alleLadders) {
    (l.actievePartijen || []).forEach(p => alleActieve.push({ ...p, _ladderNaam: l.naam || l.id }));
  }
  // alleLadders bevat alle actieve partijen — geen extra state-check nodig
  const bezet = spelers.find(s => {
    if (s.uid?.startsWith('gast_')) return false; // gastspeler
    return alleActieve.some(p =>
      (p.spelers || []).some(ps => ps.uid === s.uid)
    );
  });
  if (bezet) {
    const inWelke = alleActieve.find(p =>
      (p.spelers || []).some(ps => ps.uid === bezet.uid)
    );
    toast(`${bezet.naam} zit al in een actieve partij (${inWelke?._ladderNaam || ''})`);
    return;
  }

  // v3.0.0-11.64: zit een van deze spelers live in een toernooi vandaag?
  // Een speler is "live" als: toernooi status='actief', dag.datum===vandaag,
  // dag.afgerond===false, en de speler in een flight van die dag zit.
  // Puur ingeschreven zijn voor een toekomstige dag blokkeert NIET.
  const vandaag = new Date().toISOString().split('T')[0];
  const toernooiBezet = spelers.find(s => {
    if (s.uid?.startsWith('gast_')) return false;
    return alleToernooien.some(t => {
      if (t.status !== 'actief') return false;
      return (t.dagen || []).some(dag => {
        if (dag.datum !== vandaag) return false;
        if (dag.afgerond) return false;
        // Speler zit in een flight van deze dag
        return (dag.flights || []).some(f =>
          (f.spelerIds || []).includes(s.uid)
        );
      });
    });
  });
  if (toernooiBezet) {
    const toernooi = alleToernooien.find(t =>
      t.status === 'actief' &&
      (t.dagen || []).some(dag =>
        dag.datum === vandaag && !dag.afgerond &&
        (dag.flights || []).some(f => (f.spelerIds || []).includes(toernooiBezet.uid))
      )
    );
    toast(`${toernooiBezet.naam} speelt vandaag live in toernooi "${toernooi?.naam || ''}"`);
    return;
  }

  // Baan holes
  let holes = [];
  const banen = alleBANEN();
  if (baanNaam === 'Handmatig invoeren') {
    for (let i = 1; i <= 18; i++) {
      holes.push({ par: parseInt(document.getElementById('mpar-'+i)?.value||4), si: parseInt(document.getElementById('msi-'+i)?.value||i) });
    }
  } else {
    holes = banen[baanNaam].holes;
  }

  // v11.19: starthole + aantal-holes direct uit de twee inputs
  const startH = Math.max(0, Math.min(17, (parseInt(document.getElementById('start-hole').value) || 1) - 1));
  const aantalHoles = Math.max(1, Math.min(18, parseInt(document.getElementById('aantal-holes').value) || 18));
  // Wrap-around: na hole 18 door naar hole 1
  const activeHoles = Array.from({ length: aantalHoles }, (_, i) => holes[(startH + i) % holes.length]);

  // Generate matchups — niet voor Amerikaantje of High-Low
  const matchups = bouwMatchups(spelers, speltype, hcpInst.hcpPct);

  const nieuwePartij = {
    // v5.0.0: partijId wordt vanaf nu een documentnaam in
    // ladders/{id}/partijen/{partijId}, dus hij moet echt uniek zijn.
    // `p_${Date.now()}` alleen kon botsen als twee spelers in dezelfde
    // milliseconde startten; daarom een willekeurig achtervoegsel.
    partijId: `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ladderId: partijLadderId,
    baan: baanNaam,
    holes: activeHoles,
    startHole: startH + 1,
    spelers,
    matchups,
    speltype,   // v3.0.0-11.97
    // v5.51.0: alleen aanwezig bij een Amerikaantje met de Taliban-regel.
    ...(leesTaliban(speltype) || {}),
    // v5.52.0: alleen aanwezig bij Skins met minstens één bonus aangevinkt.
    ...(leesBonussen(speltype) || {}),
    // v5.8.0: de handicapafspraak hoort bij de partij, niet bij de app. Zo
    // blijft een lopende ronde rekenen zoals hij begonnen is, ook als iemand
    // anders later andere standaarden kiest.
    hcpPct:       hcpInst.hcpPct,
    hcpVerdeling: hcpInst.hcpVerdeling,
    hcpPlaatsing: hcpInst.hcpPlaatsing,
    // v5.7.1: teams worden NIET meer opgeslagen.
    //
    // Hier stond `teams: [[a,b],[c,d]]` — een lijst met daarin twee lijsten.
    // Firestore accepteert dat niet (een array mag geen array als element
    // bevatten), dus het wegschrijven van het partij-document mislukte en de
    // app meldde "controleer je verbinding of rechten". Dat wees de verkeerde
    // kant op: het was geen verbinding en geen rechten, maar een vorm die de
    // database weigert. High-Low kon daardoor nooit gestart worden — het viel
    // pas op toen de spelvorm in v5.6.0 voor iedereen open ging.
    //
    // De teams waren bovendien dubbele informatie: ze volgen per definitie uit
    // de spelersvolgorde (slot 1+2 tegen 3+4). Die duplicatie was de eigenlijke
    // oorzaak. Nu worden ze overal afgeleid met teamsVan() — ook op de server,
    // die daardoor niet meer hoeft te geloven wat de app over de teamindeling
    // beweert.
    scores: {},
    timestamp: Date.now()
  };

  spelers.forEach(s => { nieuwePartij.scores[s.uid] = Array(activeHoles.length).fill(null); });

  // Voeg toe aan alleLadders en schrijf naar Firestore — altijd op partijLadderId
  const ladderIdx = alleLadders.findIndex(l => l.id === partijLadderId);
  if (ladderIdx >= 0) {
    alleLadders[ladderIdx].actievePartijen = [...(alleLadders[ladderIdx].actievePartijen || []), nieuwePartij];
  }

  // v3.0.0-11.75: vang write-fouten op (bijv. Firestore-rechten). Als de write
  // mislukt, verwijder de lokaal toegevoegde partij weer zodat de staat
  // consistent blijft, en toon een foutmelding in plaats van naar een lege ronde te navigeren.
  try {
    // v5.0.0 (punt 4): de partij krijgt een eigen document met een
    // scoredocument per speler. Dit is vanaf nu de bron van waarheid voor
    // scores. De schrijfactie naar actievePartijen[] blijft er tijdens de
    // overgang naast staan, zodat clients die nog niet zijn bijgewerkt de
    // partij blijven zien.
    await maakPartijDocument(partijLadderId, nieuwePartij);
    await voegActievePartijToe(partijLadderId, nieuwePartij);   // v6.6.0: alleen deze partij erbij
  } catch(e) {
    // Draai lokale toevoeging terug
    if (ladderIdx >= 0) {
      alleLadders[ladderIdx].actievePartijen = (alleLadders[ladderIdx].actievePartijen || [])
        .filter(p => p.partijId !== nieuwePartij.partijId);
    }
    // Ruim een half aangemaakt partij-document op, zodat er geen partij
    // achterblijft die nergens meer in beeld komt.
    try { await verwijderPartijDocument(partijLadderId, nieuwePartij.partijId); } catch(_) {}
    console.error('[startPartij] opslaan partij mislukt:', e);
    // v5.7.1: de echte reden erbij. "Controleer je verbinding of rechten" was
    // bij een geweigerde documentvorm volstrekt misleidend.
    const reden = e?.message || e?.code || '';
    toast(reden
      ? 'Partij kon niet worden opgeslagen: ' + reden
      : 'Partij kon niet worden opgeslagen — controleer je verbinding of rechten');
    return;
  }

  toast('Partij gestart! ⛳');
  document.querySelectorAll('nav button')[2].click();
  } catch(e) { meldFout('Partij starten', e); }
}

// ============================================================
//  NAAM HELPER — unieke korte namen binnen een groep spelers
// ============================================================
// Geeft de voornaam terug, en plakt er letters van de ACHTERNAAM achter tot
// alle namen binnen de gegeven lijst uniek zijn.
//
// v5.11.0 — WAT ER MIS WAS: het tussenvoegsel telde mee. "Arjan van Venrooij"
// werd dan onderscheiden met de v van "van", terwijl het de V van "Venrooij"
// moet zijn. Sierk, 12 september 2026: "Arjan van Venrooij moet worden
// Arjan V, de V van Venrooij en niet Arjan v, de v van van." Het
// tussenvoegsel wordt nu overgeslagen; er komt alleen een letter bij zolang
// het nog niet uniek is.
//
// Voorbeeld: ["Arjan van Venrooij", "Arjan Ribbe", "Arjan Paulussen"]
//            → ["Arjan V", "Arjan R", "Arjan P"]
// En bij twee achternamen die op elkaar lijken groeit het vanzelf mee:
//            ["Arjan van Venrooij", "Arjan van der Veen"]
//            → ["Arjan Ven", "Arjan Vee"]
//
// Splitst een volledige naam in voornaam en achternaam, met het tussenvoegsel
// eruit. "Bart Jan van Genderen" → { voornaam: 'Bart', achternaam: 'Genderen' }.
// Het laatste woord wordt nooit als tussenvoegsel gezien: iemand die "Jan de"
// heet houdt "de" als achternaam en valt niet terug op niets.
function splitsNaam(volleNaam) {
  const voorvoegsels = new Set(
    ['van','de','den','der','het','te','ter','ten','op','in','aan','bij']);
  const delen = String(volleNaam || '').trim().split(/\s+/);
  const voornaam = delen[0] || '';
  let i = 1;
  while (i < delen.length - 1 && voorvoegsels.has(delen[i].toLowerCase())) i++;
  return { voornaam, achternaam: delen.slice(i).join(' ') };
}

function kortNaam(speler, alleSpelers) {
  const { voornaam, achternaam } = splitsNaam(speler.naam);

  const gelijkeVoornaam = (alleSpelers || []).filter(s =>
    s.uid !== speler.uid &&
    splitsNaam(s.naam).voornaam.toLowerCase() === voornaam.toLowerCase());
  if (gelijkeVoornaam.length === 0) return voornaam;

  const anderen = gelijkeVoornaam.map(s => splitsNaam(s.naam).achternaam);
  for (let i = 1; i <= achternaam.length; i++) {
    const stuk = achternaam.slice(0, i);
    if (!anderen.some(a => a.slice(0, i) === stuk)) return voornaam + ' ' + stuk;
  }
  // Twee keer precies dezelfde naam: dan maar de hele naam, die is tenminste eerlijk.
  return speler.naam;
}

// Bouw een map van uid → korte unieke naam voor een lijst spelers
function kortNaamMap(spelers) {
  const map = {};
  spelers.forEach(s => { map[s.uid] = kortNaam(s, spelers); });
  return map;
}

// ============================================================
//  HANDICAPBLOK (v5.8.0 herschreven)
// ============================================================
//  WAT ER MIS WAS: dit blok toonde altijd koppels met 75% van het onderlinge
//  verschil, ook bij Amerikaantje en High-Low. Die spelvormen kennen helemaal
//  geen koppels en rekenen met slagen per speler. Op het scherm stonden dus
//  slagen die de app zelf nergens gebruikte.
//
//  Nu volgt het blok de spelvorm en de instellingen van de partij, en toont
//  het bovenaan waarmee gerekend wordt.
//
//  `bron` is de partij (of een toernooidag) met de instellingen erin;
//  `spelers` bevat objecten met .hcp of .partijHcp.
// ============================================================
function _slagRegel(lijst) {
  if (lijst.length === 0) return '';
  const nrs = lijst.map(h => h.slagen > 1 ? `${h.nr} (2×)` : String(h.nr));
  return `<div style="font-size:11px;color:var(--light);margin-top:2px">holes ${nrs.join(', ')}</div>`;
}

function renderHcpBlok(spelers, holes, bron, containerId, speltype) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const lijst = Array.isArray(spelers) ? spelers : [];
  const holeLijst = Array.isArray(holes) ? holes : [];
  const inst = hcpInstellingen(bron);
  const naamMap = kortNaamMap(lijst);
  const vorm = speltype || bron?.speltype || 'matchplay';

  const kop = `<div style="padding:8px 0 10px;border-bottom:1px solid var(--border);font-size:11px;color:var(--mid);font-family:'DM Mono',monospace;text-transform:uppercase;letter-spacing:.5px">
    ${esc(hcpOmschrijving(bron, vorm))}
  </div>`;

  let html = '';

  if (vorm !== 'matchplay') {
    // Per speler, want er zijn geen onderlinge partijen (v5.51.0: geldt voor
    // elke spelvorm behalve matchplay).
    const slagenMap = spelerSlagen(lijst, inst);
    // Bij High-Low volgen de teams uit de spelersvolgorde: slot 1+2 tegen 3+4.
    const teamVan = uid => {
      if (vorm !== 'highlow' || lijst.length !== 4) return null;
      const i = lijst.findIndex(s => s.uid === uid);
      return i < 0 ? null : (i < 2 ? 1 : 2);
    };
    html = lijst.map(s => {
      const n = slagenMap[s.uid] ?? 0;
      const team = teamVan(s.uid);
      const badge = team
        ? `<span style="display:inline-block;font-size:9px;font-weight:700;padding:1px 5px;border-radius:6px;margin-right:5px;background:var(--border);color:var(--dark)">T${team}</span>`
        : '';
      return `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
          <span style="font-weight:600;font-size:14px">${badge}${esc(naamMap[s.uid])} <span style="font-weight:400;font-size:12px;color:var(--light)">hcp ${Math.round(partijHcpVan(s))}</span></span>
          <span style="font-size:12px;color:var(--mid);font-family:'DM Mono',monospace;white-space:nowrap">${n} slag${n !== 1 ? 'en' : ''}</span>
        </div>
        ${_slagRegel(slagHoleLijst(n, holeLijst, inst.plaatsing))}
      </div>`;
    }).join('');
    el.innerHTML = kop + (html || '<p style="font-size:13px;color:var(--light)">Geen spelers</p>');
    return;
  }

  // Matchplay: per koppel het onderlinge verschil.
  for (let i = 0; i < lijst.length; i++) {
    for (let j = i + 1; j < lijst.length; j++) {
      const a = lijst[i], b = lijst[j];
      const { slagen, ontvangerUid } = koppelSlagen(a, b, inst.pct);
      html += `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
          <span style="font-weight:600;font-size:14px">${esc(naamMap[a.uid])} vs ${esc(naamMap[b.uid])}</span>
          <span style="font-size:12px;color:var(--mid);font-family:'DM Mono',monospace;white-space:nowrap">${slagen === 0 ? 'Gelijke handicap' : `${esc(naamMap[ontvangerUid])} +${slagen} slag${slagen !== 1 ? 'en' : ''}`}</span>
        </div>
        ${slagen > 0 ? _slagRegel(slagHoleLijst(slagen, holeLijst, inst.plaatsing)) : ''}
      </div>`;
    }
  }
  el.innerHTML = kop + (html || '<p style="font-size:13px;color:var(--light)">Geen koppels</p>');
}

// ============================================================

export { addPlayerSlot, alleBANEN, annuleerPartijBewerken, bewerkPartijInstellingen, filterPartijSpelers, getPartijLadderSpelers, herlaadPartijSpelers, initPartijForm, kortNaam, kortNaamMap, mijnPartij, onBaanSelect, onHcpOptieChange, onSpeltypeChange, refreshPlayerSlotOptions, removeSlot, renderHandmatigHoles, renderHcpBlok, scanScorekaartFoto, selecteerPartijSpeler, selecteerPartijSpelerEl, slaAangepasteBaanOp, slaPartijFormulierOp, sluitSpelerLijst, startPartij, verwijderAangepasteBaan, voegGastSpelerToeAanPartij, vulKnockoutTegenstander, zoekPartijSpeler };
