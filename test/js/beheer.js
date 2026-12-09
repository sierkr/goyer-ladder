// ============================================================
//  beheer.js
// ============================================================
import { db, auth, IS_TEST, functions, httpsCallable, LADDERS_COL, TOERNOOIEN_COL, UITSLAGEN_COL, ARCHIEF_DOC, UITDAGINGEN_DOC, USERS_DOC, INVITE_DOC, BANEN_DOC, DEFAULT_STATE, esc, escAttr } from './config.js';
import { SPELVORMEN, SPELVORM_VOLGORDE, spelvormZichtbaar } from './spelvormen.js';   // v5.51.0
import { store, alleLadders, activeLadderId, huidigeBruiker, _bezigMetRegistratie, _standAanpassenSpelers, _instellingenLadderId, _ladderSpelersId, DEFAULT_LADDER_CONFIG, isGastProfiel, spelvormTeltMee } from './store.js';

// v4.2.0: puntensysteem — handmatige aanpassing door de puntenbeheerder.
const _pasPuntenAanFn = httpsCallable(functions, 'pasPuntenAan');
// v5.2.0: de backup loopt via Cloud Functions, omdat punten/ en verwerkt/
// voor clients afgeschermd zijn (firestore.rules). Zonder deze route zou een
// backup die delen missen en een herstel dus een half-consistente database
// opleveren. v6.16.0: de snapshots (maken en terugzetten) zijn weg uit de app;
// corrigeren gaat via Seizoen doorrekenen.
const _exporteerExtraFn      = httpsCallable(functions, 'exporteerBackupExtra');
const _importeerExtraFn      = httpsCallable(functions, 'importeerBackupExtra');
// v5.2.1 — onderhoudsfuncties die ook de afgeschermde collecties opruimen.
const _verwijderLadderFn     = httpsCallable(functions, 'verwijderLadderVolledig');
// v6.10.0 (route stap 4a): ladderbeheer via de server.
const _maakLadderFn          = httpsCallable(functions, 'maakLadder');
const _zetLadderVolgordeFn   = httpsCallable(functions, 'zetLadderVolgorde');
const _zetReservekopieFn     = httpsCallable(functions, 'zetReservekopieTerug');
// Lokale cache van de zojuist geladen punten voor de open Spelers-modal,
// gebruikt voor de live positie-preview terwijl je typt (geen extra reads).
let _puntenModalScores = {}; // uid -> score
import { getLadderData, getLadderConfig, getUsers, saveUsers, isBeheerderRol, isCoordinatorRol, toast, meldFout, laadUitdagingen, wijzigLadderLedenOpServer } from './auth.js';
import { laadInviteStatus } from './auth.js';
import { renderLadder } from './ladder.js';
import { getFirestore, doc, collection, onSnapshot, setDoc, getDoc, getDocFromServer, updateDoc, deleteDoc, getDocs, addDoc, query, where, orderBy, limit, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { closeModal } from './admin.js';


//  LADDER INSTELLINGEN
// ============================================================
// v4.2.0: de "Stand aanpassen"-modal met pijltjes-omhoog/omlaag
// (openStandAanpassen/renderStandAanpassenLijst/verschuifStand/slaStandOp)
// is verwijderd. Handmatig een speler verplaatsen bestaat niet meer — in
// plaats daarvan past de puntenbeheerder in de "Spelers"-modal hieronder
// direct het puntenaantal aan (zie openLadderSpelersModal), waaruit de
// positie 1..N wordt afgeleid.

// Vult het formulier. Sinds v6.6.0 met de instellingen zoals ze NU in de
// database staan (zie openLadderInstellingen hieronder).
function _vulInstellingenFormulier(ladder, cfg) {

  document.getElementById('ladder-instellingen-titel').textContent = `Instellingen — ${ladder.naam}`;
  document.getElementById('cfg-laag-stijg').value = cfg.laagStijg ?? 4;
  document.getElementById('cfg-laag-zak').value = cfg.laagZak ?? 2;
  document.getElementById('cfg-hoog-stijg').value = cfg.hoogStijg ?? 1;
  document.getElementById('cfg-hoog-zak').value = cfg.hoogZak ?? 1;
  document.getElementById('cfg-verliezer-naar-winnaar').checked = cfg.verliezerNaarWinnaar ?? false;
  document.getElementById('cfg-drempel').value = cfg.drempel ?? 4;
  document.getElementById('cfg-drempel-wrap').style.display = cfg.verliezerNaarWinnaar ? 'block' : 'none';

  document.getElementById('cfg-verliezer-naar-winnaar').onchange = function() {
    document.getElementById('cfg-drempel-wrap').style.display = this.checked ? 'block' : 'none';
  };

  // Activiteitssysteem
  // v5.1.0: periode waarop de activiteitscorrectie wordt verwerkt.
  document.getElementById('cfg-activiteit-periode').value = cfg.activiteitPeriode ?? 'maand';
  document.getElementById('cfg-inactiviteit-referentiedatum').value = cfg.inactiviteitReferentiedatum ?? '2026-04-01';
  const inactiviteitAan = cfg.inactiviteitAan ?? true;
  document.getElementById('cfg-inactiviteit-aan').checked = inactiviteitAan;
  document.getElementById('cfg-inactiviteit-wrap').style.display = inactiviteitAan ? 'block' : 'none';
  document.getElementById('cfg-inactiviteit-drempel').value = cfg.inactiviteitDrempelWeken ?? 4;
  document.getElementById('cfg-inactiviteit-model').value = cfg.inactiviteitModel ?? 'zacht';
  document.getElementById('cfg-inactiviteit-aan').onchange = function() {
    document.getElementById('cfg-inactiviteit-wrap').style.display = this.checked ? 'block' : 'none';
  };

  const frequentieAan = cfg.frequentieBonusAan ?? true;
  document.getElementById('cfg-frequentie-aan').checked = frequentieAan;
  document.getElementById('cfg-frequentie-wrap').style.display = frequentieAan ? 'block' : 'none';
  document.getElementById('cfg-frequentie-partijen').value = cfg.frequentieBonusPartijen ?? 3;
  document.getElementById('cfg-frequentie-plekken').value = cfg.frequentieBonusPlekken ?? 1;
  document.getElementById('cfg-frequentie-aan').onchange = function() {
    document.getElementById('cfg-frequentie-wrap').style.display = this.checked ? 'block' : 'none';
  };

  const diversiteitAan = cfg.diversiteitsBonusAan ?? true;
  document.getElementById('cfg-diversiteit-aan').checked = diversiteitAan;
  document.getElementById('cfg-diversiteit-wrap').style.display = diversiteitAan ? 'block' : 'none';
  document.getElementById('cfg-diversiteit-drempel').value = cfg.diversiteitsBonusDrempel ?? 6;
  document.getElementById('cfg-diversiteit-plekken').value = cfg.diversiteitsBonusPlekken ?? 2;
  document.getElementById('cfg-diversiteit-aan').onchange = function() {
    document.getElementById('cfg-diversiteit-wrap').style.display = this.checked ? 'block' : 'none';
  };

  document.getElementById('cfg-icoon-aan').checked = cfg.icoonAan ?? true;
  // v6.2.0
  document.getElementById('cfg-zonder-partijen-onderaan').checked = cfg.zonderPartijenOnderaan === true;

  // v5.41.0: welke spelvormen meetellen voor de stand. Ontbreekt het veld
  // (ladder van vóór v5.41.0), dan tellen ze alle drie mee — precies zoals het
  // tot nu toe werkte.
  // v5.51.0: per spelvorm "zichtbaar" en "telt mee". Matchplay vast aan.
  tekenSpelvormenTabel(cfg);
}

// ============================================================
//  v5.51.0 — SPELVORMEN: ZICHTBAAR EN TELT MEE, PER LADDER
// ------------------------------------------------------------
//  De standaard komt uit dezelfde twee functies die de rest van de app
//  gebruikt (spelvormZichtbaar in js/spelvormen.js, spelvormTeltMee in
//  js/store.js). Zo toont dit scherm precies wat er gebeurt, ook voor een
//  ladder die nooit is ingesteld: de drie oude spelvormen aan, de nieuwe uit.
// ============================================================
function tekenSpelvormenTabel(cfg) {
  const el = document.getElementById('cfg-spelvormen-tabel');
  if (!el) return;
  const vak = (id, aan, uit) => uit
    ? `<span style="font-size:11px;color:var(--light)">altijd</span>`
    : `<input type="checkbox" id="${id}" ${aan ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--green)">`;
  const kop = `<div style="display:grid;grid-template-columns:1fr 70px 70px;gap:6px;align-items:center;font-size:11px;color:var(--mid);text-transform:uppercase;letter-spacing:.5px;padding-bottom:4px;border-bottom:1px solid var(--border)">
      <span>Spelvorm</span><span style="text-align:center">Zichtbaar</span><span style="text-align:center">Telt mee</span></div>`;
  const rijen = SPELVORM_VOLGORDE.map(t => {
    const vast = SPELVORMEN[t].vast === true;
    return `<div style="display:grid;grid-template-columns:1fr 70px 70px;gap:6px;align-items:center;padding:6px 0;border-bottom:1px solid #f0ede4">
      <span style="font-size:14px;font-weight:500;color:var(--dark)">${esc(SPELVORMEN[t].naam)}</span>
      <span style="text-align:center">${vak(`cfg-zicht-${t}`, spelvormZichtbaar(cfg, t), vast)}</span>
      <span style="text-align:center">${vak(`cfg-mee-${t}`, spelvormTeltMee(cfg, t), vast)}</span>
    </div>`;
  }).join('');
  el.innerHTML = kop + rijen;
}

function leesSpelvormenTabel() {
  const zicht = {}, mee = { matchplay: true };
  SPELVORM_VOLGORDE.forEach(t => {
    if (SPELVORMEN[t].vast) return;
    const z = document.getElementById(`cfg-zicht-${t}`);
    const m = document.getElementById(`cfg-mee-${t}`);
    if (z) zicht[t] = z.checked;
    if (m) mee[t] = m.checked;
  });
  return { zicht, mee };
}

// ============================================================
//  Activiteit nu verwerken — v5.1.0
//  Draait de periodieke activiteitscorrectie meteen voor deze ladder, in
//  plaats van te wachten tot maandagochtend. Alleen coordinator/beheerder;
//  de Cloud Function controleert dat ook zelf.
//
//  v6.2.1 — EERST EEN SNAPSHOT. Sierk, 1 november 2026: "bij klikken
//  activiteit nu verwerken moet automatisch een snapshot gemaakt worden".
//  Aanleiding: met "Spelers zonder partijen onderaan" (v6.2.0) schuift deze
//  knop soms de halve ladder om, en dat is niet terug te draaien door de
//  schakelaar weer uit te zetten — de app onthoudt niet waar iedereen stond.
//  Alleen een snapshot zet het terug (Beheer → Snapshots).
//  ⚠ Lukt de snapshot niet, dan wordt er NIETS verwerkt (BOUWNORMEN F5:
//  mislukte backup = stoppen). De automatische ronde op maandag
//  (verwerkActiviteitPeriodiek, server) maakt bewust nog géén snapshot —
//  Sierk vroeg het voor deze knop.
//
//  v6.16.0 (route stap 3b) — GEEN SNAPSHOT MEER, WEL EEN WEG TERUG. Snapshots
//  zijn niet meer terug te zetten (één plek om te corrigeren). Elke
//  activiteitsrun staat in het logboek, met het doel per speler; in
//  Ladders › Beheren › Seizoen doorrekenen staat hij met een vinkje "telt
//  mee". Uitvinken en doorrekenen zet hem terug, met alles erna opnieuw
//  doorgerekend. Dat is het doel van Sierks vraag van 1 november, op de
//  plek waar nu alle correcties zitten.
// ============================================================
const _verwerkActiviteitNuFn = httpsCallable(functions, 'verwerkActiviteitNu');

async function draaiActiviteitNu() {
  const ladderId = _instellingenLadderId;
  if (!ladderId) return;
  if (!confirm('Activiteitscorrectie nu verwerken? Spelers kunnen hierdoor van plek veranderen.\n\nTerugzetten kan later in Seizoen doorrekenen (vinkje "telt mee" bij deze activiteit).')) return;
  try {
    const res = await _verwerkActiviteitNuFn({ ladderId, isTest: IS_TEST });
    const verschoven = res?.data?.verschoven || [];
    if (verschoven.length === 0) {
      toast('Klaar — geen enkele speler verschoof');
    } else {
      toast(`Klaar — ${verschoven.length} speler${verschoven.length === 1 ? '' : 's'} verschoven`);
      console.table(verschoven);
    }
    renderLadder();
  } catch (e) {
    console.error('verwerkActiviteitNu mislukt:', e);
    toast(e?.message || 'Verwerken mislukt');
  }
}

// ============================================================
//  LADDERINSTELLINGEN — v6.6.0: de server beslist, de app vraagt
// ------------------------------------------------------------
//  Sierk, 5 december 2026: "Spelers zonder partijen onderaan" uitgezet, later
//  stond hij weer aan. Gemeten in de emulator (twee toestellen, echte regels):
//  een app die al openstond toonde in dit venster nog de oude instelling, en
//  Opslaan — ook zonder iets te veranderen — schreef ALLE instellingen terug,
//  dus ook die oude. "Dit moet echt nog robuuster."
//
//  Nu:
//   - bij openen leest het venster de instellingen vers uit de database;
//   - Opslaan rekent uit wat JIJ veranderde en toont dat eerst ("Bij
//     bevestigen: …"); pas Bevestigen stuurt het naar de server;
//   - de server (wijzigLadderInstellingen) slaat alleen die velden op, en
//     alleen als ze in de database nog staan zoals jouw venster ze liet zien;
//     anders niets, met een melding wie het intussen veranderde;
//   - daarna leest de app terug uit de database en meldt wat er nu staat;
//   - onderaan staat het logboek: wie wat wanneer veranderde.
//  De app mag `config` zelf niet meer schrijven (firestore.rules), dus ook een
//  oude versie op een ander toestel kan niets meer terugzetten.
// ============================================================
const _wijzigInstellingenFn = httpsCallable(functions, 'wijzigLadderInstellingen');

const INSTELLING_NAMEN = {
  laagStijg: 'Lager gerankte wint: winnaar stijgt',
  laagZak: 'Lager gerankte wint: verliezer zakt',
  hoogStijg: 'Hoger gerankte wint: winnaar stijgt',
  hoogZak: 'Hoger gerankte wint: verliezer zakt',
  verliezerNaarWinnaar: 'Verliezer zakt naar plek van winnaar',
  drempel: 'Drempelwaarde (max verschil)',
  zonderPartijenOnderaan: 'Spelers zonder partijen onderaan',
  activiteitPeriode: 'Activiteit verwerken',
  inactiviteitReferentiedatum: 'Referentiedatum activiteit',
  inactiviteitAan: 'Inactiviteitsval',
  inactiviteitDrempelWeken: 'Straf start na (weken)',
  inactiviteitModel: 'Strafmodel',
  frequentieBonusAan: 'Frequentie-bonus',
  frequentieBonusPartijen: 'Frequentie-bonus vanaf (partijen)',
  frequentieBonusPlekken: 'Frequentie-bonus (plekken)',
  diversiteitsBonusAan: 'Diversiteitsbonus',
  diversiteitsBonusDrempel: 'Diversiteitsbonus vanaf (tegenstanders)',
  diversiteitsBonusPlekken: 'Diversiteitsbonus (plekken)',
  icoonAan: 'Activiteitsicoontjes',
  spelvormenZichtbaar: 'Spelvormen zichtbaar',
  spelvormenMee: 'Spelvormen tellen mee',
};

// Zelfde vergelijking als de server (_gelijkeInstelling): ontbreekt = null,
// volgorde van sleutels telt niet.
function instellingGelijk(a, b) {
  const norm = (v) => {
    if (v === undefined) return null;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.keys(v).sort().reduce((o, k) => { o[k] = norm(v[k]); return o; }, {});
    }
    return v;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

function instellingWaardeTekst(veld, w) {
  if (w === null || w === undefined) return 'niet ingesteld';
  if (typeof w === 'boolean') return w ? 'aan' : 'uit';
  if (veld === 'activiteitPeriode') return w === 'week' ? 'wekelijks' : 'maandelijks';
  if (veld === 'inactiviteitModel') return ({ zacht: 'zacht', middel: 'gemiddeld', fors: 'fors' })[w] || String(w);
  if (veld === 'inactiviteitReferentiedatum' && /^\d{4}-\d{2}-\d{2}$/.test(w)) {
    const [j, m, d] = w.split('-'); return `${Number(d)}-${Number(m)}-${j}`;
  }
  return String(w);
}

// Eén regel tekst voor een wijziging, in het venster en in het logboek.
function beschrijfInstellingWijziging(veld, van, naar) {
  if (veld === 'alles') return 'Alle instellingen teruggezet uit een reservekopie';
  const naam = INSTELLING_NAMEN[veld] || veld;
  if (veld === 'spelvormenZichtbaar' || veld === 'spelvormenMee') {
    const a = (van && typeof van === 'object') ? van : {};
    const b = (naar && typeof naar === 'object') ? naar : {};
    const delen = SPELVORM_VOLGORDE
      .filter(t => (a[t] === true) !== (b[t] === true))
      .map(t => `${SPELVORMEN[t]?.naam || t} ${b[t] === true ? 'aan' : 'uit'}`);
    return `${naam}: ${delen.length ? delen.join(', ') : 'gewijzigd'}`;
  }
  return `${naam}: ${instellingWaardeTekst(veld, van)} naar ${instellingWaardeTekst(veld, naar)}`;
}

// Wat veranderde JIJ? `basisFormulier` = het formulier zoals het opende,
// `nuFormulier` = zoals het nu is, `basisConfig` = wat er toen in de database
// stond (dat gaat als `van` naar de server, die het controleert).
function instellingenWijzigingen(basisFormulier, nuFormulier, basisConfig) {
  const cfg = basisConfig || {};
  return Object.keys(nuFormulier || {})
    .filter(veld => !instellingGelijk((basisFormulier || {})[veld], nuFormulier[veld]))
    .map(veld => ({
      veld,
      van: cfg[veld] === undefined ? null : cfg[veld],
      naar: nuFormulier[veld],
      getoond: (basisFormulier || {})[veld],
    }));
}

function leesInstellingenFormulier() {
  const { zicht: spelvormenZichtbaar, mee: spelvormenMee } = leesSpelvormenTabel();
  return {
    laagStijg: parseInt(document.getElementById('cfg-laag-stijg').value) || 4,
    laagZak: parseInt(document.getElementById('cfg-laag-zak').value) || 2,
    hoogStijg: parseInt(document.getElementById('cfg-hoog-stijg').value) || 1,
    hoogZak: parseInt(document.getElementById('cfg-hoog-zak').value) || 1,
    verliezerNaarWinnaar: document.getElementById('cfg-verliezer-naar-winnaar').checked,
    drempel: parseInt(document.getElementById('cfg-drempel').value) || 4,
    inactiviteitAan: document.getElementById('cfg-inactiviteit-aan').checked,
    inactiviteitReferentiedatum: document.getElementById('cfg-inactiviteit-referentiedatum').value || '2026-04-01',
    inactiviteitDrempelWeken: parseInt(document.getElementById('cfg-inactiviteit-drempel').value) || 4,
    inactiviteitModel: document.getElementById('cfg-inactiviteit-model').value || 'zacht',
    frequentieBonusAan: document.getElementById('cfg-frequentie-aan').checked,
    frequentieBonusPartijen: parseInt(document.getElementById('cfg-frequentie-partijen').value) || 3,
    frequentieBonusPlekken: parseInt(document.getElementById('cfg-frequentie-plekken').value) || 1,
    diversiteitsBonusAan: document.getElementById('cfg-diversiteit-aan').checked,
    diversiteitsBonusDrempel: parseInt(document.getElementById('cfg-diversiteit-drempel').value) || 6,
    diversiteitsBonusPlekken: parseInt(document.getElementById('cfg-diversiteit-plekken').value) || 2,
    icoonAan: document.getElementById('cfg-icoon-aan').checked,
    zonderPartijenOnderaan: document.getElementById('cfg-zonder-partijen-onderaan').checked,   // v6.2.0
    spelvormenMee,
    spelvormenZichtbaar,   // v5.51.0
    // v5.1.0: 'maand' = eerste maandag van de maand · 'week' = elke maandag
    activiteitPeriode: document.getElementById('cfg-activiteit-periode').value === 'week' ? 'week' : 'maand',
  };
}

let _instellingenBasis = null;   // { ladderId, config, formulier }
let _instellingenTeBevestigen = null;
let _instellingenBezig = false;

function _instellingenToonActies() {
  document.getElementById('instellingen-bevestig').style.display = 'none';
  document.getElementById('instellingen-acties').style.display = '';
  const knop = document.getElementById('instellingen-bevestig-knop');
  knop.style.display = '';
  knop.disabled = false;
  knop.textContent = 'Bevestigen';
  knop.setAttribute('onclick', 'bevestigInstellingen()');
}

async function openLadderInstellingen(ladderId) {
  const ladder = alleLadders.find(l => l.id === ladderId);
  if (!ladder) return;
  store._instellingenLadderId = ladderId;
  // Vers uit de database, niet uit de kopie op dit toestel.
  let ruw;
  try {
    const snap = await getDocFromServer(doc(db, 'ladders', ladderId));
    ruw = (snap.exists() ? snap.data().config : null) || {};
  } catch (e) {
    console.error('instellingen vers lezen mislukt:', e);
    toast('De instellingen konden niet uit de database worden gelezen. Controleer je verbinding en probeer het opnieuw.', 9000);
    return;
  }
  ladder.config = Object.keys(ruw).length ? ruw : (ladder.config || null);
  _vulInstellingenFormulier(ladder, Object.keys(ruw).length ? ruw : DEFAULT_LADDER_CONFIG);
  _instellingenBasis = { ladderId, config: JSON.parse(JSON.stringify(ruw)), formulier: leesInstellingenFormulier() };
  _instellingenTeBevestigen = null;
  _instellingenBezig = false;
  const intussen = document.getElementById('instellingen-intussen');
  intussen.style.display = 'none';
  intussen.textContent = '';
  _instellingenToonActies();
  laadInstellingenLog(ladderId);
  document.getElementById('modal-ladder-instellingen').classList.add('open');
}

// Wordt aangeroepen door de luisteraar op het ladderblad (js/auth.js).
function meldInstellingenElders(ladderId, cfg) {
  const modal = document.getElementById('modal-ladder-instellingen');
  if (!modal || !modal.classList.contains('open')) return;
  if (!_instellingenBasis || _instellingenBasis.ladderId !== ladderId || _instellingenBezig) return;
  if (instellingGelijk(cfg || {}, _instellingenBasis.config || {})) return;
  const el = document.getElementById('instellingen-intussen');
  el.textContent = 'Let op: de instellingen van deze ladder zijn intussen ergens anders gewijzigd. ' +
    'Sluit het venster en open het opnieuw om te zien wat er nu staat.';
  el.style.display = '';
}
store._opInstellingenGewijzigd = meldInstellingenElders;

async function laadInstellingenLog(ladderId) {
  const el = document.getElementById('instellingen-logboek');
  if (!el) return;
  el.textContent = 'Laden…';
  try {
    const snap = await getDocs(query(collection(db, 'ladders', ladderId, 'instellingenLog'), orderBy('op', 'desc'), limit(10)));
    if (snap.empty) {
      el.textContent = 'Nog geen wijzigingen vastgelegd. Het logboek begint bij versie 6.6.0.';
      return;
    }
    el.innerHTML = snap.docs.map(d => {
      const r = d.data();
      return `<div class="instellingen-logregel">${esc(r.datum || '')} · ${esc(r.doorNaam || '')}: ${esc(beschrijfInstellingWijziging(r.veld, r.van, r.naar))}</div>`;
    }).join('');
  } catch (e) {
    console.warn('instellingenlog laden mislukt:', e);
    el.textContent = 'Het logboek kon niet worden geladen.';
  }
}

// De knop Opslaan: nog niets opslaan, eerst laten zien wat er verandert.
async function slaLadderInstellingenOp() {
  try {
    const basis = _instellingenBasis;
    if (!basis) return;
    const wijzigingen = instellingenWijzigingen(basis.formulier, leesInstellingenFormulier(), basis.config);
    if (wijzigingen.length === 0) {
      toast('Er is niets veranderd');
      closeModal('modal-ladder-instellingen');
      return;
    }
    _instellingenTeBevestigen = wijzigingen;
    document.getElementById('instellingen-bevestig-tekst').innerHTML =
      '<p style="margin:0 0 6px"><strong>Bij bevestigen:</strong></p><ul id="instellingen-wijzigingen" style="margin:0 0 8px;padding-left:18px">' +
      wijzigingen.map(w => `<li>${esc(beschrijfInstellingWijziging(w.veld, w.getoond, w.naar))}</li>`).join('') + '</ul>';
    _instellingenToonActies();
    document.getElementById('instellingen-acties').style.display = 'none';
    const bev = document.getElementById('instellingen-bevestig');
    bev.style.display = '';
    bev.scrollIntoView({ block: 'nearest' });
  } catch (e) { meldFout('Ladderinstellingen opslaan', e); }
}

function instellingenTerug() {
  _instellingenTeBevestigen = null;
  _instellingenToonActies();
}

// De knop Bevestigen: nu pas naar de server.
async function bevestigInstellingen() {
  const basis = _instellingenBasis;
  const wijzigingen = _instellingenTeBevestigen;
  if (!basis || !wijzigingen || !wijzigingen.length) return;
  const knop = document.getElementById('instellingen-bevestig-knop');
  knop.disabled = true;
  _instellingenBezig = true;
  try {
    await _wijzigInstellingenFn({
      ladderId: basis.ladderId, isTest: IS_TEST,
      wijzigingen: wijzigingen.map(w => ({ veld: w.veld, van: w.van, naar: w.naar })),
    });
    // Terugmeten: staat het er nu echt?
    const snap = await getDocFromServer(doc(db, 'ladders', basis.ladderId));
    const cfg = (snap.exists() ? snap.data().config : null) || {};
    const niet = wijzigingen.filter(w => !instellingGelijk(cfg[w.veld], w.naar));
    const idx = alleLadders.findIndex(l => l.id === basis.ladderId);
    if (idx >= 0) alleLadders[idx].config = cfg;
    if (niet.length) {
      document.getElementById('instellingen-bevestig-tekst').innerHTML =
        `<p style="color:var(--alert-text);margin:0 0 8px">De database bevestigt deze wijziging niet: ${esc(niet.map(w => INSTELLING_NAMEN[w.veld] || w.veld).join(', '))}. Open het venster opnieuw en kijk wat er staat.</p>`;
      knop.style.display = 'none';
      _instellingenBezig = false;
      return;
    }
    closeModal('modal-ladder-instellingen');
    _instellingenBasis = null;
    _instellingenTeBevestigen = null;
    _instellingenBezig = false;
    toast('Opgeslagen: ' + wijzigingen.map(w => beschrijfInstellingWijziging(w.veld, w.getoond, w.naar)).join('; '), 9000);
    renderLadder();
  } catch (e) {
    _instellingenBezig = false;
    const d = e?.details || {};
    if (e?.code === 'functions/failed-precondition' && Array.isArray(d.conflicten)) {
      const namen = d.conflicten.map(v => INSTELLING_NAMEN[v] || v).join(', ');
      const wie = d.door ? ` (door ${d.door}${d.datum ? ', ' + d.datum : ''})` : '';
      document.getElementById('instellingen-bevestig-tekst').innerHTML =
        `<p style="color:var(--alert-text);margin:0 0 8px">Niet opgeslagen: ${esc(namen)} is intussen gewijzigd${esc(wie)}. Er is niets veranderd. Open het venster opnieuw.</p>`;
      knop.disabled = false;
      knop.textContent = 'Opnieuw openen';
      knop.setAttribute('onclick', `openLadderInstellingen('${escAttr(basis.ladderId)}')`);
      return;
    }
    knop.disabled = false;
    meldFout('Ladderinstellingen opslaan', e);
  }
}

// Helper: haal ladder data op — gebruik cache als beschikbaar, anders Firestore

// ============================================================
//  LADDERS BEHEREN
// ============================================================
function openNieuweLadderModal() {
  document.getElementById('nieuwe-ladder-naam').value = '';
  document.getElementById('modal-nieuwe-ladder').classList.add('open');
}

async function maakNieuweLadder() {

  try {
  const naam = document.getElementById('nieuwe-ladder-naam').value.trim();
  const type = 'ranking';   // v6.13.1: de knock-out is weg; altijd een ranking-ladder
  if (!naam) { toast('Voer een naam in'); return; }
  if (alleLadders.find(l => l.naam.toLowerCase() === naam.toLowerCase())) {
    toast('Een ladder met deze naam bestaat al'); return;
  }
  const id = naam.toLowerCase().replace(/[^a-z0-9]/g, '_') + '_' + Date.now();
  // v6.10.0 (route stap 4a): via de server (coördinator), met de
  // standaardinstellingen. Tot nu schreef de app het ladderblad zelf.
  await _maakLadderFn({ isTest: IS_TEST, id, naam, type });
  alleLadders.push({ id, naam, spelerIds: [], type });
  closeModal('modal-nieuwe-ladder');
  renderAdminLadders();
  toast(`Ladder "${naam}" aangemaakt ✓`);
  } catch(e) { meldFout('Ladder aanmaken', e); }
}

async function verschuifLadder(idx, delta) {

  try {
  const nieuwIdx = idx + delta;
  if (nieuwIdx < 0 || nieuwIdx >= alleLadders.length) return;
  // Wissel posities
  [alleLadders[idx], alleLadders[nieuwIdx]] = [alleLadders[nieuwIdx], alleLadders[idx]];
  // Sla volgorde op in Firestore
  const volgorde = alleLadders.map(l => l.id);
  await _zetLadderVolgordeFn({ isTest: IS_TEST, volgorde });   // v6.10.0: via de server
  renderAdminLadders();
  laadInviteStatus();
  } catch(e) { console.error('verschuifLadder mislukt:', e); }
}

async function verwijderLadder(ladderId) {

  try {
  const ladder = alleLadders.find(l => l.id === ladderId);
  if (!ladder) return;
  if (ladderId === 'mp') { toast('De MP ladder kan niet verwijderd worden'); return; }
  if (!confirm(`Ladder "${ladder.naam}" verwijderen? Dit kan niet ongedaan worden.`)) return;
  // v5.2.1: via de server, zodat standen/punten/partijen/verwerkt mee worden
  // opgeruimd. Firestore verwijdert subcollecties niet mee met het document,
  // dus die bleven voorheen onzichtbaar achter.
  try {
    const res = await _verwijderLadderFn({ ladderId, isTest: IS_TEST });
    console.info('Ladder verwijderd, opgeruimde documenten:', res?.data?.opgeruimd ?? 0);
  } catch (e) {
    // v6.10.0: geen terugval meer waarbij de app zelf het ladderblad weggooit
    // (dan bleven standen en partijen achter). Mislukt het, dan blijft alles.
    console.error('Ladder verwijderen mislukt:', e);
    toast('Ladder verwijderen mislukt: ' + (e?.message || 'controleer je verbinding'), 9000);
    return;
  }
  store.alleLadders = alleLadders.filter(l => l.id !== ladderId);
  if (ladderId === activeLadderId) {
    store.activeLadderId = alleLadders[0]?.id || null;
  }
  renderAdminLadders();
  toast('Ladder verwijderd');
  } catch(e) { meldFout('Ladder verwijderen', e); }
}


async function openLadderSpelersModal(ladderId) {
  try {
    const ladder = alleLadders.find(l => l.id === ladderId);
    if (!ladder) return;
    store._ladderSpelersId = ladderId;
    document.getElementById('ladder-spelers-titel').textContent = `Spelers in "${ladder.naam}"`;

    // Laad actuele ladder data en spelers/ collectie
    const [ladderResult, users] = await Promise.all([
      getLadderData(ladderId, true),
      getUsers()
    ]);
    const ladderDataVers = ladderResult.data || {};

    // Huidige leden — primary check op uid
    const huidigeUids = new Set(ladderDataVers.spelerIds?.filter(id => typeof id === 'string' && id.length > 10) || []);

    // v4.2.0: puntensysteem — alleen het puntenBeheerder-account leest de
    // afgeschermde punten-subcollectie (firestore.rules staat dat voor
    // niemand anders toe, dus voor ieder ander account blijft dit scherm
    // ongewijzigd: geen puntenkolom).
    const magPunten = huidigeBruiker?.puntenBeheerder === true;
    _puntenModalScores = {};
    if (magPunten) {
      try {
        const puntenSnap = await getDocs(collection(db, 'ladders', ladderId, 'punten'));
        puntenSnap.forEach(d => { _puntenModalScores[d.id] = d.data().score; });
      } catch(e) { console.warn('Punten laden mislukt (mogelijk geen rechten):', e.code || e); }
    }

    // ⚠ v5.41.2 — GASTEN HOREN OOK HIER NIET IN.
    //  Sierk, 21 september 2026: "wanneer ik spelers selecteer voor een ladder
    //  dan zie ik nog steeds gastspelers in die lijst staan."
    //
    //  Dezelfde fout als v5.40.3, één scherm verderop: dit toonde élk document
    //  uit `spelers/`. De regel staat nu in store.js, zodat een volgend scherm
    //  hem niet opnieuw kan missen.
    //
    //  ⚠ De uitzondering is er met opzet. Zit er toch een gast ín deze ladder
    //  (bijvoorbeeld uit een oude toernooironde), dan blijft hij staan, mét
    //  vinkje. Filterden we hem hard weg, dan zat hij erin zonder dat er nog
    //  een scherm bestond om hem eruit te halen.
    const zichtbaar = users.filter(u => !isGastProfiel(u) || huidigeUids.has(u.uid));

    // Toon alle bekende spelers — uit spelers/ collectie (uid-based)
    const gesorteerd = [...zichtbaar].sort((a, b) =>
      (a.naam || '').localeCompare(b.naam || '', 'nl')
    );

    document.getElementById('ladder-spelers-lijst').innerHTML = gesorteerd.length === 0
      ? '<p style="font-size:13px;color:var(--light);padding:12px 0">Geen spelers gevonden. Voeg eerst spelers toe via Spelers beheren.</p>'
      : gesorteerd.map(u => {
          const inLadder = huidigeUids.has(u.uid);
          const hcp = u.hcp != null ? u.hcp : '—';
          const puntenHtml = (magPunten && inLadder) ? `
            <span style="display:flex;align-items:center;gap:6px;margin-left:8px">
              <input type="number" step="1" value="${_puntenModalScores[u.uid] ?? ''}"
                data-punten-uid="${escAttr(u.uid)}"
                oninput="puntenVeldGewijzigd('${escAttr(u.uid)}', this.value)"
                placeholder="punten"
                style="width:82px;padding:3px 6px;font-size:12px;font-family:'DM Mono',monospace;border:1.5px solid #e0ddd4;border-radius:5px">
              <span id="punten-positie-${escAttr(u.uid)}" style="font-size:11px;color:var(--light);min-width:34px">
                ${_puntenModalScores[u.uid] != null ? '#' + _puntenPositieVan(u.uid) : ''}
              </span>
            </span>` : '';
          return `<label style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border);cursor:pointer">
            <input type="checkbox" value="${escAttr(u.uid)}" ${inLadder ? 'checked' : ''}
              data-naam="${esc(u.naam || '')}"
              data-hcp="${escAttr(u.hcp ?? 0)}"
              style="width:18px;height:18px;accent-color:var(--green);cursor:pointer">
            <span style="flex:1">${esc(u.naam || u.email)}</span>
            <span style="font-size:12px;color:var(--light)">hcp ${hcp}</span>
            ${puntenHtml}
          </label>`;
        }).join('');

    document.getElementById('modal-ladder-spelers').classList.add('open');
  } catch(e) { console.error('openLadderSpelersModal mislukt:', e); }
}

// Positie (1-gebaseerd) die uid zou krijgen bij de huidige _puntenModalScores,
// puur lokaal berekend (geen netwerk) — voor de live preview terwijl je typt.
function _puntenPositieVan(uid) {
  const volgorde = Object.entries(_puntenModalScores)
    .filter(([, score]) => score != null)
    .sort((a, b) => b[1] - a[1]);
  const idx = volgorde.findIndex(([u]) => u === uid);
  return idx === -1 ? '?' : idx + 1;
}

// Live preview: bijgewerkt bij elke toetsaanslag in een punten-invoerveld.
// Schrijft niets naar Firestore — dat gebeurt pas bij "Opslaan" in slaLadderSpelersOp().
function puntenVeldGewijzigd(uid, waarde) {
  const getal = waarde === '' ? null : Number(waarde);
  _puntenModalScores[uid] = (getal != null && Number.isFinite(getal)) ? getal : null;
  const label = document.getElementById(`punten-positie-${uid}`);
  if (label) label.textContent = _puntenModalScores[uid] != null ? '#' + _puntenPositieVan(uid) : '';
}
window.puntenVeldGewijzigd = puntenVeldGewijzigd;

async function slaLadderSpelersOp() {
  try {
    const ladderId = _ladderSpelersId;
    if (!ladderId) return;

    const checkboxes = document.querySelectorAll('#ladder-spelers-lijst input[type=checkbox]');
    const geselecteerdeUids = [...checkboxes].filter(c => c.checked).map(c => c.value);

    const { exists: snapExists, data: snapData } = await getLadderData(ladderId, true);
    const ladderData = snapExists ? snapData
      : { ...JSON.parse(JSON.stringify(DEFAULT_STATE)), naam: alleLadders.find(l => l.id === ladderId)?.naam };

    const huidigeUids = new Set(ladderData.spelerIds || []);
    const nieuweUids  = geselecteerdeUids.filter(uid => !huidigeUids.has(uid));

    // v6.8.0 (route stap 2a): via de server, in één keer met een regel in het
    // logboek: nieuwe spelers onderaan met tellers op 0, wie is uitgevinkt eruit
    // (stand weg, lopende partijen geannuleerd), de leden opnieuw 1..N.
    // ⚠ Hier stond (v4.2.0) dat een opnieuw aangevinkte speler "op zijn oude
    // positie" terugkwam. Dat klopte niet: de code zette hem onderaan met de
    // tellers op 0. Dat gedrag blijft.
    const eraf = [...huidigeUids].filter(uid => !geselecteerdeUids.includes(uid));
    await wijzigLadderLedenOpServer(ladderId, { erbij: nieuweUids, eraf });

    // v4.2.0: handmatige puntenaanpassingen opslaan (alleen als dit scherm
    // voor de puntenbeheerder geopend was — anders is _puntenModalScores leeg).
    if (huidigeBruiker?.puntenBeheerder === true) {
      const puntenInputs = document.querySelectorAll('#ladder-spelers-lijst input[data-punten-uid]');
      for (const input of puntenInputs) {
        const uid = input.dataset.puntenUid;
        const nieuw = input.value === '' ? null : Number(input.value);
        if (nieuw == null || !Number.isFinite(nieuw)) continue;
        try {
          await _pasPuntenAanFn({ ladderId, isTest: IS_TEST, uid, score: nieuw });
        } catch(e) { console.error('pasPuntenAan mislukt voor', uid, e); toast('Puntenaanpassing voor één speler mislukt'); }
      }
    }

    const idx = alleLadders.findIndex(l => l.id === ladderId);
    if (idx >= 0) {
      alleLadders[idx].spelerIds = geselecteerdeUids;
      if (alleLadders[idx].data) alleLadders[idx].data.spelerIds = geselecteerdeUids;
    }

    closeModal('modal-ladder-spelers');
    renderAdminLadders();
    toast('Spelers bijgewerkt ✓');
  } catch(e) { meldFout('Spelers van de ladder opslaan', e); }
}

// v6.5.1: het venster achter "Beheren". Elke knop doet precies wat de losse
// knop in de rij tot v6.5.0 deed; wie wat ziet is ook gelijk gebleven: een
// coördinator alleen Spelers, de beheerder ook Instellingen, Nieuw seizoen
// en Verwijderen (niet bij MP). v6.16.0: Seizoen doorrekenen voor beide. v6.13.1: de knock-out is weg. Elke knop sluit eerst dit
// venster, zodat er nooit twee vensters over elkaar staan.
function openLadderBeheren(ladderId) {
  const l = alleLadders.find(x => x.id === ladderId);
  if (!l) return;
  const isBeheerder = isBeheerderRol();
  const id = escAttr(l.id);
  document.getElementById('ladder-beheren-titel').textContent = l.naam || l.id;
  document.getElementById('ladder-beheren-sub').textContent =
    `${(l.spelerIds || []).length} spelers`;
  const knoppen = [
    `<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openLadderSpelersModal('${id}')">Spelers</button>`,
    // v6.11.0 (route stap 3a): het seizoen opnieuw doorrekenen. v6.16.0 (stap
    // 3b): ook voor de coördinator — de server stond dat al toe, en dit is
    // sindsdien de enige plek om de stand te corrigeren.
    `<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openSeizoenDoorrekenen('${id}')">Seizoen doorrekenen</button>`,
  ];
  if (isBeheerder) {
    knoppen.splice(1, 0,
      `<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openLadderInstellingen('${id}')">Instellingen</button>`,
      `<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openNieuwSeizoenModal('${id}')">Nieuw seizoen</button>`);
    if (l.id !== 'mp') knoppen.push(`<button class="btn btn-block" style="background:#fde8e8;color:var(--red);border:none" onclick="closeModal('modal-ladder-beheren');verwijderLadder('${id}')">Ladder verwijderen</button>`);
  }
  document.getElementById('ladder-beheren-knoppen').innerHTML = knoppen.join('');
  document.getElementById('modal-ladder-beheren').classList.add('open');
}

async function renderAdminLadders() {

  try {
  const list = document.getElementById('admin-ladders-list');
  if (!list) return;
  const isBeheerder = isBeheerderRol();
  // Gebruik cache — listeners houden alleLadders al up to date

  // v6.5.1: één knop "Beheren" per ladder (Sierk, 27 november 2026, keuze 3
  // uit ladders-beheren-voorstellen.png). Tot v6.5.0 stonden Spelers, Nieuw
  // seizoen, het tandwiel en het kruisje los in de rij en liepen ze over twee
  // regels. De keuzes staan nu in een venster: openLadderBeheren().
  list.innerHTML = alleLadders.map((l, idx) => `
    <div class="admin-row">
      ${isBeheerder ? `
      <div style="display:flex;flex-direction:column;gap:2px;margin-right:4px">
        <button onclick="verschuifLadder(${idx},-1)" ${idx === 0 ? 'disabled' : ''}
          style="background:${idx===0?'#f0ede4':'var(--green-pale)'};border:none;border-radius:4px;width:22px;height:22px;cursor:${idx===0?'default':'pointer'};font-size:11px;color:${idx===0?'var(--light)':'var(--green)'}">↑</button>
        <button onclick="verschuifLadder(${idx},1)" ${idx === alleLadders.length-1 ? 'disabled' : ''}
          style="background:${idx===alleLadders.length-1?'#f0ede4':'#fde8e8'};border:none;border-radius:4px;width:22px;height:22px;cursor:${idx===alleLadders.length-1?'default':'pointer'};font-size:11px;color:${idx===alleLadders.length-1?'var(--light)':'var(--red)'}">↓</button>
      </div>` : ''}
      <div style="flex:1;min-width:0">
        <div style="font-weight:600">${esc(l.naam)}</div>
        <div style="font-size:11px;color:var(--light)">${(l.spelerIds||[]).length} spelers</div>
      </div>
      <button class="btn btn-sm btn-ghost ladder-beheren-knop" onclick="openLadderBeheren('${escAttr(l.id)}')">Beheren</button>
    </div>
  `).join('');
  } catch(e) { console.error('renderAdminLadders mislukt:', e); }
}

// ============================================================
//  LADDER SNAPSHOTS — weg sinds v6.16.0 (route stap 3b)
//  Hier stonden snapshot maken (maakSnapshotNu, slaSnapshotOp), het venster
//  met terugzetten (herstelSnapshot, snapshotVerschil, ongedaanPartijen,
//  bevestigSnapshotHerstel). Terugzetten haalde partijen uit de stand terwijl
//  de uitslag bleef staan (René–Han, 5 dec 2026), en zette standen terug van
//  wie geen lid meer was. Corrigeren gaat nu alleen via Seizoen doorrekenen
//  (onderaan dit bestand). Verhaal: GESCHIEDENIS.md, v6.16.0.
// ============================================================

// ============================================================
//  UITNODIGINGSLINK
// ============================================================


// ============================================================
//  DATA BACKUP & HERSTEL (volledige database) — v3.0.0-11.103
// ============================================================
// Top-level collecties die meegaan in de backup. 'ladders' krijgt zijn
// standen-subcollectie mee onder de sleutel _standen per ladderdocument.
const _BACKUP_COLLECTIES = ['ladders', 'spelers', 'toernooien', 'uitslagen', 'snapshots'];
const _BACKUP_DOCUMENTEN = ['state', 'users', 'banen', 'archief', 'uitdagingen', 'toernooi', 'config', 'invite', 'ladderVolgorde'];

function _omgevingLabel() { return IS_TEST ? 'TEST' : 'PRODUCTIE (live)'; }

// Zet het omgeving-label in de beheerkaart zodra het DOM klaar is.
if (typeof document !== 'undefined') {
  const _zet = () => { const el = document.getElementById('backup-omgeving-label'); if (el) el.textContent = _omgevingLabel(); };
  if (document.readyState !== 'loading') _zet();
  else document.addEventListener('DOMContentLoaded', _zet);
}

async function maakBackup() {
  const status = document.getElementById('backup-status');
  try {
    if (status) status.textContent = 'Backup wordt gemaakt…';
    const data = {
      _meta: {
        app: 'goyer-golf-mp-ladder',
        omgeving: IS_TEST ? 'test' : 'productie',
        datum: new Date().toISOString(),
        // v5.2.0: vanaf deze versie zitten punten, partijen, verwerkt en
        // teruggedraaid in de backup. Oudere backups missen die.
        formaat: 'v5.2.0',
      },
      collecties: {},
      documenten: {},
    };

    for (const c of _BACKUP_COLLECTIES) {
      const snap = await getDocs(collection(db, c));
      data.collecties[c] = {};
      for (const d of snap.docs) {
        const docData = d.data();
        if (c === 'ladders') {
          const st = await getDocs(collection(db, 'ladders', d.id, 'standen'));
          const standen = {};
          st.docs.forEach(s => { standen[s.id] = s.data(); });
          docData._standen = standen;
        }
        data.collecties[c][d.id] = docData;
      }
    }

    for (const id of _BACKUP_DOCUMENTEN) {
      const snap = await getDoc(doc(db, 'ladder', id));
      if (snap.exists()) data.documenten[id] = snap.data();
    }

    // v5.2.0: de afgeschermde delen erbij. punten/ en verwerkt/ zijn voor
    // clients niet leesbaar (firestore.rules), dus die haalt een Cloud
    // Function op met beheerdersrechten. Zonder dit blok mist de backup:
    //  - punten          -> na herstel klopt de activiteitsboekhouding niet
    //  - partijen+scores -> een lopende ronde is na herstel weg
    //  - verwerkt        -> een al verwerkte partij kan nogmaals meetellen
    if (status) status.textContent = 'Backup wordt gemaakt… (punten en partijen)';
    try {
      const extra = await _exporteerExtraFn({ isTest: IS_TEST });
      data.ladderExtra = extra?.data?.ladders || {};
    } catch (e) {
      console.error('Extra backupdata ophalen mislukt:', e);
      // Bewust hard stoppen: een backup die stilletjes onvolledig is, is
      // gevaarlijker dan geen backup.
      if (status) status.textContent = 'Backup mislukt — punten/partijen konden niet worden opgehaald.';
      toast('Backup mislukt: ' + (e?.message || 'punten niet opgehaald'));
      return;
    }

    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const naam = `goyer-ladder-backup-${IS_TEST ? 'test-' : ''}${stamp}.json`;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = naam; a.click();
    URL.revokeObjectURL(url);

    const nL = Object.values(data.collecties.ladders || {}).length;
    const nS = Object.values(data.collecties.spelers || {}).length;
    const nP = Object.values(data.ladderExtra || {}).reduce((t, l) => t + Object.keys(l.partijen || {}).length, 0);
    if (status) status.textContent = `✓ Backup gedownload (${nL} ladders, ${nS} spelers, ${nP} lopende partijen) — omgeving: ${_omgevingLabel()}`;
  } catch (e) {
    console.error('maakBackup mislukt:', e);
    if (status) status.textContent = 'Backup mislukt — zie console.';
    toast('Backup mislukt');
  }
}

function kiesBackupBestand(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = ''; // reset zodat hetzelfde bestand opnieuw gekozen kan worden
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try { data = JSON.parse(reader.result); }
    catch (e) { toast('Ongeldig backup-bestand (geen JSON)'); return; }
    if (!data || !data.collecties || !data.documenten) {
      toast('Dit lijkt geen Goyer-ladder backup');
      return;
    }
    const herkomst = data._meta?.omgeving || 'onbekend';
    const aantalLadders = Object.keys(data.collecties.ladders || {}).length;
    const waarschuwing =
      `BACKUP TERUGZETTEN\n\n` +
      `Bron: ${herkomst} (${data._meta?.datum || 'onbekende datum'})\n` +
      `Doel: ${_omgevingLabel()}\n\n` +
      `Dit OVERSCHRIJFT de huidige data (${aantalLadders} ladders in de backup).\n` +
      (data._meta?.formaat === 'v5.2.0'
        ? 'Inclusief punten, lopende partijen en verwerkingsstempels.\n'
        : '⚠️ Oude backup: bevat GEEN punten en GEEN lopende partijen.\n') +
      (IS_TEST ? '' : '⚠️ Je staat in PRODUCTIE — dit raakt de live database!\n') +
      `\nDoorgaan?`;
    if (!confirm(waarschuwing)) return;
    zetBackupTerug(data);
  };
  reader.onerror = () => toast('Kon bestand niet lezen');
  reader.readAsText(file);
}

async function zetBackupTerug(data) {
  const status = document.getElementById('backup-status');
  try {
    if (status) status.textContent = 'Backup wordt teruggezet…';
    let geschreven = 0;
    // v6.6.0: de instellingen (`config`) van een ladder mag de app niet meer
    // zelf schrijven (firestore.rules). Het ladderblad gaat terug MET de
    // instellingen zoals ze nu zijn; de instellingen uit de reservekopie gaan
    // daarna via de server (importeerBackupExtra, met een regel in het logboek).
    const configs = {};
    const standenKopie = {};   // v6.8.0
    const perCollectie = {};   // v6.10.0

    for (const [c, docs] of Object.entries(data.collecties || {})) {
      for (const [id, docData] of Object.entries(docs)) {
        const kopie = { ...docData };
        const standen = kopie._standen; delete kopie._standen;
        if (c === 'ladders') {
          if (kopie.config && typeof kopie.config === 'object') configs[id] = kopie.config;
          delete kopie.config;
          const nu = await getDoc(doc(db, 'ladders', id));
          if (nu.exists() && nu.data().config !== undefined) kopie.config = nu.data().config;
          // v6.7.0: het volgnummer van de stand (standVersie, het logboek) en
          // het tijdstip van de laatste handmatige puntenaanpassing lopen door;
          // een oud nummer uit de kopie zou het logboek laten terugspringen.
          for (const veld of ['standVersie', 'laatstePuntenAanpassing']) {
            if (nu.exists() && nu.data()[veld] !== undefined) kopie[veld] = nu.data()[veld];
            else delete kopie[veld];
          }
        }
        // v6.10.0 (route stap 4a): het document zelf gaat hieronder per
        // collectie naar de server (zetReservekopieTerug); de app schrijft
        // niets meer zelf.
        perCollectie[c] = perCollectie[c] || {};
        perCollectie[c][id] = kopie;
        // v6.8.0 (route stap 2a): de standen gaan naar de server
        // (importeerBackupExtra), per ladder in één keer met een regel in het
        // logboek. Tot nu schreef de app ze hier zelf, één voor één.
        if (c === 'ladders' && standen && typeof standen === 'object') standenKopie[id] = standen;
      }
    }

    // v6.10.0: per collectie, in stukken van 50, naar de server (beheerder).
    for (const [c, docs] of Object.entries(perCollectie)) {
      const ids = Object.keys(docs);
      for (let i = 0; i < ids.length; i += 50) {
        const stuk = Object.fromEntries(ids.slice(i, i + 50).map(id => [id, docs[id]]));
        const res = await _zetReservekopieFn({ isTest: IS_TEST, collectie: c, docs: stuk });
        geschreven += res?.data?.geschreven || 0;
      }
    }
    if (data.documenten && Object.keys(data.documenten).length) {
      const res = await _zetReservekopieFn({ isTest: IS_TEST, documenten: data.documenten });
      geschreven += res?.data?.geschreven || 0;
    }

    // v5.2.0: de afgeschermde delen terugschrijven via de Cloud Function.
    // punten/ en verwerkt/ staan in firestore.rules op `allow write: if false`,
    // dus geen enkele client kan daar rechtstreeks in schrijven.
    const metExtra = data.ladderExtra && Object.keys(data.ladderExtra).length;
    if (metExtra || Object.keys(configs).length || Object.keys(standenKopie).length) {   // v6.8.0: ook de standen
      if (status) status.textContent = 'Backup wordt teruggezet… (standen, punten, partijen en instellingen)';
      try {
        const res = await _importeerExtraFn({ isTest: IS_TEST, ladders: data.ladderExtra || {}, configs, standen: standenKopie });
        geschreven += res?.data?.geschreven || 0;
      } catch (e) {
        console.error('Extra backupdata terugzetten mislukt:', e);
        if (status) status.textContent = 'Let op: de ladders zijn teruggezet, maar standen, punten, partijen en instellingen niet — zie console.';
        toast('Standen, punten, partijen en instellingen konden niet worden teruggezet');
        return;
      }
    }
    if (!metExtra) {
      // Backup van vóór v5.2.0: die bevat geen punten. De posities staan goed,
      // maar de puntenadministratie hoort daar dan niet meer bij.
      toast('Let op: deze backup bevat geen punten (gemaakt vóór v5.2.0)');
    }

    if (status) status.textContent = `✓ Backup teruggezet in ${_omgevingLabel()} (${geschreven} documenten). De app haalt de nieuwe data vanzelf op.`;
    toast('Backup teruggezet ✓');
  } catch (e) {
    console.error('zetBackupTerug mislukt:', e);
    if (status) status.textContent = 'Terugzetten mislukt — zie console. Mogelijk ontbreken rechten op deze database.';
    toast('Terugzetten mislukt');
  }
}

window.maakBackup = maakBackup;
window.kiesBackupBestand = kiesBackupBestand;

// ============================================================
//  WINDOW EXPORTS
// ============================================================

// Expose functions to global scope (needed because script is type=module)
// ============================================================

export { openLadderBeheren, openLadderInstellingen, slaLadderInstellingenOp, bevestigInstellingen, instellingenTerug, openNieuweLadderModal, maakNieuweLadder, verschuifLadder, verwijderLadder, openLadderSpelersModal, slaLadderSpelersOp, puntenVeldGewijzigd, renderAdminLadders, draaiActiviteitNu };

// ============================================================
//  v6.11.0 (route stap 3a) — HET SEIZOEN OPNIEUW DOORREKENEN
// ------------------------------------------------------------
//  Wens Sierk, 7 dec 2026: een uitslag aanpassen en alles daarna opnieuw
//  doorrekenen "zodat de stand helemaal klopt". De server zoekt de beginstand
//  op en geeft de uitslagen van het seizoen; hier kies je per uitslag of hij
//  meetelt, draai je een winnaar om of voeg je een vergeten partij toe. Eerst
//  "Doorrekenen" (alleen tonen, "Bij bevestigen"), pas dan "Bevestigen".
//  Alles rekent en schrijft de server (seizoenOverzicht, seizoenDoorrekenen).
// ============================================================
const _seizoenOverzichtFn   = httpsCallable(functions, 'seizoenOverzicht');
const _seizoenDoorrekenenFn = httpsCallable(functions, 'seizoenDoorrekenen');
let _sd = null;   // { ladderId, ov, toegevoegd: [], voorbeeld }

function _sdTijd(ms) {
  return ms ? new Date(ms).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam', weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

// v6.16.0 (route stap 3b): `partijId` = de partij waarop je bij de uitslag
// "Corrigeren" tikte; die staat in het venster gemarkeerd en in beeld.
async function openSeizoenDoorrekenen(ladderId, partijId = null) {
  const l = alleLadders.find(x => x.id === ladderId);
  _sd = { ladderId, ov: null, toegevoegd: [], voorbeeld: null, focusPartij: partijId || null };
  document.getElementById('sd-titel').textContent = `Seizoen doorrekenen — ${l?.naam || ladderId}`;
  document.getElementById('sd-inhoud').innerHTML = '<p style="color:var(--mid)">Seizoen laden…</p>';
  document.getElementById('sd-gevolg').style.display = 'none';
  document.getElementById('sd-knop').textContent = 'Doorrekenen';
  document.getElementById('sd-knop').disabled = true;
  document.getElementById('modal-seizoen-doorrekenen').classList.add('open');
  try {
    const res = await _seizoenOverzichtFn({ ladderId, isTest: IS_TEST });
    _sd.ov = res?.data || null;
  } catch (e) {
    document.getElementById('sd-inhoud').innerHTML = `<p style="color:#c0392b">${esc(e?.message || 'Laden mislukt')}</p>`;
    return;
  }
  tekenSeizoenDoorrekenen();
  _sdToonFocus();
}

// De gekozen partij in beeld brengen (na het tekenen).
function _sdToonFocus() {
  const id = _sd?.focusPartij;
  if (!id) return;
  const el = [...document.querySelectorAll('[data-sd-partij]')].find(x => x.getAttribute('data-sd-partij') === id);
  if (!el) {
    const uit = document.getElementById('sd-inhoud');
    if (uit) uit.insertAdjacentHTML('afterbegin', '<p id="sd-focus-weg" style="color:var(--mid)">De partij die je koos hoort niet bij dit seizoen; hij staat hieronder niet.</p>');
    return;
  }
  try { el.scrollIntoView({ block: 'center' }); } catch (_) { /* oude browser */ }
}

function tekenSeizoenDoorrekenen() {
  const ov = _sd?.ov;
  if (!ov) return;
  const uit = document.getElementById('sd-inhoud');
  if (ov.toernooiInSeizoen) {
    uit.innerHTML = '<p style="color:#c0392b">In dit seizoen telde een toernooi mee van vóór het logboek (6 december 2026). Dat kan niet opnieuw worden doorgerekend.</p>';
    document.getElementById('sd-knop').disabled = true;
    return;
  }
  const beginRijen = ov.begin.map(r => `<tr><td style="padding:2px 8px 2px 0;text-align:right">${r.plek}</td><td>${esc(r.naam)}</td></tr>`).join('');
  // v6.16.0: partijen en de andere gebeurtenissen (activiteit, toernooi,
  // spelers erbij/eraf, plek, punten) in één lijst, op tijd, elk met "telt mee".
  const items = [];
  (ov.uitslagen || []).forEach((u, ui) => {
    const regels = (u.matchups || []).map((m, mi) => `
      <div style="margin:2px 0 2px 18px">${esc(m.a)} – ${esc(m.b)}: <strong data-sd-winnaar="${ui}-${mi}">${esc(m.winnaar)}</strong> won
        <label style="margin-left:8px;font-size:12px"><input type="checkbox" data-sd-omdraaien="${ui}-${mi}" onchange="sdGewijzigd()"> winnaar omdraaien</label></div>`).join('');
    const focus = _sd.focusPartij && u.partijId === _sd.focusPartij;
    items.push({ t: u.scoreTs || 0, html: `<div data-sd-partij="${escAttr(u.partijId || '')}" style="padding:8px ${focus ? '6px' : '0'};border-bottom:1px solid var(--border)${focus ? ';background:var(--gold-pale);outline:2px solid var(--gold);outline-offset:-2px' : ''}">
      ${focus ? '<div id="sd-focus" style="font-size:11px;font-weight:700;margin-bottom:4px">DEZE PARTIJ KOOS JE BIJ DE UITSLAG</div>' : ''}
      <label><input type="checkbox" data-sd-telt="${ui}" ${u.telt ? 'checked' : ''} ${u.tellenKan ? '' : 'disabled'} onchange="sdGewijzigd()">
        <strong>${esc(_sdTijd(u.scoreTs))}</strong> — ${esc((u.spelers || []).join(', '))}${u.speltype && u.speltype !== 'matchplay' ? ' (' + esc(u.speltype) + ')' : ''}
        ${u.standaard ? '' : '<span style="color:var(--mid)">(stond op: telt niet mee)</span>'}</label>${regels}
      ${u.tellenKan ? '' : '<div style="margin-left:18px;color:#c0392b">Kan niet worden doorgerekend: wie won staat niet in de uitslag.</div>'}</div>` });
  });
  (ov.gebeurtenissen || []).forEach(g => {
    items.push({ t: g.op || 0, html: `<div data-sd-gebeurtenis-rij="${escAttr(g.id)}" style="padding:8px 0;border-bottom:1px solid var(--border)">
      <label><input type="checkbox" data-sd-gebeurtenis="${escAttr(g.id)}" ${g.telt ? 'checked' : ''} onchange="sdGewijzigd()">
        <strong>${esc(_sdTijd(g.op))}</strong> — ${esc(g.tekst || g.soort)}
        ${g.standaard ? '' : '<span style="color:var(--mid)">(stond op: telt niet mee)</span>'}</label>
      ${g.kan ? '' : '<div style="margin-left:18px;color:#c0392b">Kan niet worden doorgerekend; alleen "telt niet mee" kan.</div>'}</div>` });
  });
  items.sort((a, b) => a.t - b.t);
  const lijst = items.map(x => x.html).join('') || '<p style="color:var(--mid)">Nog niets gebeurd in dit seizoen.</p>';
  const opties = (ov.leden || []).slice().sort((a, b) => a.naam.localeCompare(b.naam))
    .map(x => `<option value="${escAttr(x.uid)}">${esc(x.naam)}</option>`).join('');
  const toegevoegd = (_sd.toegevoegd || []).map((x, i) => {
    const n = (uid) => (ov.leden || []).find(l => l.uid === uid)?.naam || uid;
    return `<div style="padding:4px 0">${esc(_sdTijd(x.scoreTs))}: ${esc(n(x.a))} – ${esc(n(x.b))}, ${esc(n(x.winnaar))} won
      <button class="btn btn-sm btn-ghost" onclick="sdVerwijderToegevoegd(${i})">weghalen</button></div>`;
  }).join('');
  const overgeslagen = (ov.overgeslagen || []).length
    ? `<p style="color:var(--mid)">Wordt overgeslagen (dat waren reparaties): ${(ov.overgeslagen || []).map(x => esc(x.soort) + ' ' + esc(_sdTijd(x.op))).join('; ')}.</p>` : '';
  uit.innerHTML = `
    ${ov.zonderSeizoen
      ? '<p>Deze ladder heeft nog geen seizoen. Doorrekenen zet de huidige stand recht: alleen leden, plekken 1 tot het aantal leden.</p>'
      : `<p>Seizoen sinds ${esc(_sdTijd(ov.start))}. De server rekent vanaf de beginstand alles hieronder opnieuw door, in volgorde. Wat je uitvinkt, telt niet mee.</p>`}
    <h4 style="margin:10px 0 4px">Beginstand</h4>
    <p style="color:var(--mid);margin:0 0 4px">Gevonden in: ${esc(ov.bron)}.</p>
    <details><summary>Toon de beginstand (${ov.begin.length} spelers)</summary><table style="font-size:12px;margin-top:4px">${beginRijen}</table></details>
    ${(ov.nieuwOnderaan || []).length ? `<p>Komen onderaan bij (nu lid, niet in de beginstand): ${(ov.nieuwOnderaan).map(x => esc(x.naam)).join(', ')}.</p>` : ''}
    ${(ov.vertrokken || []).length ? `<p>Gaan eruit (geen lid meer): ${(ov.vertrokken).map(x => esc(x.naam)).join(', ')}.</p>` : ''}
    <label style="display:block;margin:6px 0"><input type="checkbox" id="sd-begin-klopt" onchange="sdGewijzigd()"> De beginstand klopt</label>
    <label style="display:block;margin:6px 0"><input type="checkbox" id="sd-onderaan" ${ov.zonderPartijenOnderaan ? 'checked' : ''} onchange="sdGewijzigd()"> Spelers zonder partijen onderaan</label>
    <h4 style="margin:12px 0 4px">Partijen en andere gebeurtenissen</h4>
    ${lijst}
    <h4 style="margin:12px 0 4px">Vergeten partij toevoegen</h4>
    ${toegevoegd}
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      <input type="datetime-local" id="sd-nieuw-tijd" style="font-size:13px">
      <select id="sd-nieuw-a" style="font-size:13px">${opties}</select>
      <select id="sd-nieuw-b" style="font-size:13px">${opties}</select>
      <select id="sd-nieuw-winnaar" style="font-size:13px"><option value="a">eerste won</option><option value="b">tweede won</option></select>
      <button class="btn btn-sm btn-ghost" onclick="sdVoegToe()">toevoegen</button>
    </div>
    ${overgeslagen}`;
  sdGewijzigd();
}

// v6.16.0: de logboekregels die je uitvinkte (niet meetellen).
function _sdUitGebeurtenissen() {
  return (_sd?.ov?.gebeurtenissen || []).map(g => g.id)
    .filter(id => { const v = [...document.querySelectorAll('[data-sd-gebeurtenis]')].find(x => x.getAttribute('data-sd-gebeurtenis') === id); return v && !v.checked; });
}

function _sdKeuzes() {
  const keuzes = {};
  (_sd?.ov?.uitslagen || []).forEach((u, ui) => {
    if (!u.partijId) return;
    const telt = !!document.querySelector(`[data-sd-telt="${ui}"]`)?.checked;
    const omdraaien = (u.matchups || []).map((_, mi) => mi).filter(mi => document.querySelector(`[data-sd-omdraaien="${ui}-${mi}"]`)?.checked);
    keuzes[u.partijId] = { telt, omdraaien };
  });
  return keuzes;
}

// Elke wijziging in het venster maakt een eerder voorbeeld ongeldig: eerst
// opnieuw doorrekenen, dan pas Bevestigen.
function sdGewijzigd() {
  if (!_sd) return;
  _sd.voorbeeld = null;
  document.getElementById('sd-gevolg').style.display = 'none';
  const knop = document.getElementById('sd-knop');
  knop.textContent = 'Doorrekenen';
  knop.disabled = !document.getElementById('sd-begin-klopt')?.checked;
}

// Bij opnieuw tekenen (na toevoegen of weghalen) blijven de vinkjes staan.
function _sdHerteken() {
  const keuzes = _sdKeuzes();
  const uitG = _sdUitGebeurtenissen();
  const klopt = !!document.getElementById('sd-begin-klopt')?.checked;
  const onderaan = !!document.getElementById('sd-onderaan')?.checked;
  tekenSeizoenDoorrekenen();
  document.querySelectorAll('[data-sd-gebeurtenis]').forEach(v => { v.checked = !uitG.includes(v.getAttribute('data-sd-gebeurtenis')); });
  (_sd?.ov?.uitslagen || []).forEach((u, ui) => {
    const k = keuzes[u.partijId];
    if (!k) return;
    const vak = document.querySelector(`[data-sd-telt="${ui}"]`);
    if (vak && !vak.disabled) vak.checked = k.telt;
    (k.omdraaien || []).forEach(mi => { const o = document.querySelector(`[data-sd-omdraaien="${ui}-${mi}"]`); if (o) o.checked = true; });
  });
  const kv = document.getElementById('sd-begin-klopt'); if (kv) kv.checked = klopt;
  const ov = document.getElementById('sd-onderaan'); if (ov) ov.checked = onderaan;
  sdGewijzigd();
}

function sdVoegToe() {
  const tijd = document.getElementById('sd-nieuw-tijd')?.value;
  const a = document.getElementById('sd-nieuw-a')?.value, b = document.getElementById('sd-nieuw-b')?.value;
  const w = document.getElementById('sd-nieuw-winnaar')?.value;
  if (!tijd || !a || !b || a === b) { toast('Kies een datum en twee verschillende spelers'); return; }
  _sd.toegevoegd.push({ scoreTs: new Date(tijd).getTime(), a, b, winnaar: w === 'a' ? a : b });
  _sdHerteken();
}
function sdVerwijderToegevoegd(i) { _sd.toegevoegd.splice(i, 1); _sdHerteken(); }

async function seizoenDoorrekenenStap() {
  if (!_sd?.ov) return;
  const knop = document.getElementById('sd-knop');
  const invoer = { ladderId: _sd.ladderId, isTest: IS_TEST, keuzes: _sdKeuzes(), toegevoegd: _sd.toegevoegd,
    uitGebeurtenissen: _sdUitGebeurtenissen(),   // v6.16.0
    zonderPartijenOnderaan: !!document.getElementById('sd-onderaan')?.checked };
  knop.disabled = true;
  try {
    if (!_sd.voorbeeld) {
      const res = await _seizoenDoorrekenenFn(invoer);
      _sd.voorbeeld = res?.data || null;
      const v = _sd.voorbeeld;
      const rijen = (v?.stand || []).filter(r => r.oud !== r.nieuw || r.partijenOud !== r.partijen)
        .sort((a, b) => a.nieuw - b.nieuw)
        .map(r => `<tr><td>${esc(r.naam)}</td><td style="text-align:right">${r.oud ?? '–'}</td><td>naar</td><td>${r.nieuw}</td><td style="color:var(--mid)">${r.partijen} gespeeld</td></tr>`).join('');
      const g = document.getElementById('sd-gevolg');
      g.innerHTML = `<strong>Bij bevestigen</strong> wordt dit de stand: ${v?.gewijzigd || 0} ${v?.gewijzigd === 1 ? 'speler verandert' : 'spelers veranderen'} van plek of tellers.
        Wil je het later anders, zet dan hier de vinkjes anders en reken opnieuw door.
        ${rijen ? `<table style="font-size:12px;margin-top:6px">${rijen}</table>` : '<p>De stand verandert niet.</p>'}`;
      g.style.display = '';
      knop.textContent = 'Bevestigen';
      knop.disabled = false;
      return;
    }
    await _seizoenDoorrekenenFn({ ...invoer, bevestig: true, standVersie: _sd.voorbeeld.standVersie });
    closeModal('modal-seizoen-doorrekenen');
    toast('Seizoen doorgerekend — de stand is bijgewerkt', 7000);
    if (typeof renderLadder === 'function') renderLadder();
  } catch (e) {
    toast(e?.message && e.code !== 'internal' ? e.message : 'Doorrekenen mislukt — er is niets veranderd', 9000);
    sdGewijzigd();
  }
}

window.openSeizoenDoorrekenen = openSeizoenDoorrekenen;
window.seizoenDoorrekenenStap = seizoenDoorrekenenStap;
window.sdGewijzigd = sdGewijzigd;
window.sdVoegToe = sdVoegToe;
window.sdVerwijderToegevoegd = sdVerwijderToegevoegd;

