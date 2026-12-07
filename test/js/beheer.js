// ============================================================
//  beheer.js
// ============================================================
import { db, auth, IS_TEST, functions, httpsCallable, LADDERS_COL, TOERNOOIEN_COL, UITSLAGEN_COL, SNAPSHOTS_COL, ARCHIEF_DOC, UITDAGINGEN_DOC, USERS_DOC, INVITE_DOC, BANEN_DOC, DEFAULT_STATE, esc, escAttr } from './config.js';
import { SPELVORMEN, SPELVORM_VOLGORDE, spelvormZichtbaar } from './spelvormen.js';   // v5.51.0
import { store, alleLadders, activeLadderId, huidigeBruiker, _bezigMetRegistratie, _standAanpassenSpelers, _standAanpassenLadderId, _instellingenLadderId, _ladderSpelersId, DEFAULT_LADDER_CONFIG, isGastProfiel, spelvormTeltMee } from './store.js';

// v4.2.0: puntensysteem — handmatige aanpassing door de puntenbeheerder.
const _pasPuntenAanFn = httpsCallable(functions, 'pasPuntenAan');
// v5.2.0: snapshots en backup lopen via Cloud Functions, omdat punten/ en
// verwerkt/ voor clients afgeschermd zijn (firestore.rules). Zonder deze
// route zou een snapshot of backup die delen missen en een herstel dus een
// half-consistente database opleveren.
const _maakSnapshotFn        = httpsCallable(functions, 'maakLadderSnapshot');
const _herstelSnapshotFn     = httpsCallable(functions, 'herstelLadderSnapshot');
const _exporteerExtraFn      = httpsCallable(functions, 'exporteerBackupExtra');
const _importeerExtraFn      = httpsCallable(functions, 'importeerBackupExtra');
// v5.2.1 — onderhoudsfuncties die ook de afgeschermde collecties opruimen.
const _resetSeizoenFn        = httpsCallable(functions, 'resetLadderSeizoen');
const _verwijderLadderFn     = httpsCallable(functions, 'verwijderLadderVolledig');
// v6.10.0 (route stap 4a): ladderbeheer via de server.
const _maakLadderFn          = httpsCallable(functions, 'maakLadder');
const _zetLadderVolgordeFn   = httpsCallable(functions, 'zetLadderVolgorde');
const _zetReservekopieFn     = httpsCallable(functions, 'zetReservekopieTerug');
// Lokale cache van de zojuist geladen punten voor de open Spelers-modal,
// gebruikt voor de live positie-preview terwijl je typt (geen extra reads).
let _puntenModalScores = {}; // uid -> score
import { getLadderData, getLadderConfig, getUsers, saveUsers, isBeheerderRol, isCoordinatorRol, toast, meldFout, laadUitdagingen, wijzigLadderLedenOpServer, herstelLadderIntegriteit } from './auth.js';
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
// ============================================================
const _verwerkActiviteitNuFn = httpsCallable(functions, 'verwerkActiviteitNu');

async function draaiActiviteitNu() {
  const ladderId = _instellingenLadderId;
  if (!ladderId) return;
  if (!confirm('Activiteitscorrectie nu verwerken? Spelers kunnen hierdoor van plek veranderen.\n\nEr wordt eerst een snapshot gemaakt, zodat je het kunt terugzetten.')) return;
  try {
    const snapshotGelukt = await slaSnapshotOp('Vóór activiteitscorrectie', ladderId);
    if (!snapshotGelukt) {
      toast('Snapshot maken mislukt — er is niets verwerkt');
      return;
    }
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
  const type = document.getElementById('nieuwe-ladder-type')?.value || 'ranking';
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
// (niet bij knock-out) en Verwijderen (niet bij MP). Elke knop sluit eerst dit
// venster, zodat er nooit twee vensters over elkaar staan.
function openLadderBeheren(ladderId) {
  const l = alleLadders.find(x => x.id === ladderId);
  if (!l) return;
  const isBeheerder = isBeheerderRol();
  const knockout = (l.data?.type || l.type) === 'knockout';
  const id = escAttr(l.id);
  document.getElementById('ladder-beheren-titel').textContent = l.naam || l.id;
  document.getElementById('ladder-beheren-sub').textContent =
    `${(l.spelerIds || []).length} spelers${knockout ? ' · knock-out' : ''}`;
  const knoppen = [
    `<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openLadderSpelersModal('${id}')">Spelers</button>`,
  ];
  if (isBeheerder) {
    knoppen.push(`<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openLadderInstellingen('${id}')">Instellingen</button>`);
    if (!knockout) knoppen.push(`<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openNieuwSeizoenModal('${id}')">Nieuw seizoen</button>`);
    // v6.11.0 (route stap 3a): het seizoen opnieuw doorrekenen.
    if (!knockout) knoppen.push(`<button class="btn btn-ghost btn-block" onclick="closeModal('modal-ladder-beheren');openSeizoenDoorrekenen('${id}')">Seizoen doorrekenen</button>`);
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
        <div style="font-size:11px;color:var(--light)">${(l.spelerIds||[]).length} spelers${(l.data?.type || l.type) === 'knockout' ? ' · knock-out' : ''}</div>
      </div>
      <button class="btn btn-sm btn-ghost ladder-beheren-knop" onclick="openLadderBeheren('${escAttr(l.id)}')">Beheren</button>
    </div>
  `).join('');
  } catch(e) { console.error('renderAdminLadders mislukt:', e); }
}

// ============================================================
//  LADDER SNAPSHOTS
// ============================================================
function openSnapshotsModal() {
  document.getElementById('modal-snapshots').classList.add('open');
  snapshotTerugNaarLijst();
  laadSnapshots();
}

// ============================================================
//  slaSnapshotOp — v5.2.1: nu ook mét punten
// ------------------------------------------------------------
//  v5.2.0 zette alleen de HANDMATIGE snapshot om naar de server. Deze functie
//  — die na élke bevestigde partij en na elk toernooi draait, en dus verreweg
//  de meeste snapshots maakt — bleef de client-versie gebruiken en legde
//  alleen `standen` vast. Herstel je zo'n snapshot, dan kloppen de posities
//  wel maar blijft de puntenadministratie staan zoals hij was: precies de
//  half-consistente toestand die v5.2.0 moest voorkomen.
//
//  Nu loopt alles via maakLadderSnapshot. Lukt dat niet (offline, functie nog
//  niet gedeployed), dan valt hij terug op de oude client-versie — een
//  onvolledige snapshot is nog altijd beter dan géén snapshot, en die wordt
//  bij herstel herkend aan het ontbreken van `bevatPunten`.
//
//  v6.2.1: geeft true terug als er een snapshot staat (server of terugval),
//  anders false. draaiActiviteitNu() stopt op false; de andere aanroepers
//  kijken er niet naar en werken zoals voorheen.
// ============================================================
async function slaSnapshotOp(label, ladderId) {
  if (!ladderId) ladderId = activeLadderId;
  if (!ladderId) return false;
  try {
    await _maakSnapshotFn({ ladderId, isTest: IS_TEST, label });
    return true;
  } catch (e) {
    // v6.10.0 (route stap 4a): geen terugval meer waarbij de app zelf een
    // snapshot (zonder punten) schreef. Mislukt het op de server, dan is er
    // geen snapshot; de aanroeper krijgt false en meldt dat.
    console.warn('Snapshot via server mislukt:', e?.message || e);
    return false;
  }
}

// ============================================================
//  Handmatige snapshot — v5.2.0
//  Tot nu toe werd er alleen automatisch een snapshot gemaakt (na een partij,
//  na een toernooi, vóór een herstel). Er was geen manier om er zelf een te
//  maken vlak voordat je iets ingrijpends doet.
// ============================================================
// ============================================================
//  snapshotLadderId — v6.5.7
//  Van welke ladder het snapshotvenster de snapshots toont. Tot nu was dat
//  activeLadderId, en die kan LEEG zijn: na een verse inlog met de echte
//  databaseregels wordt de opstartvraag naar ladders/ vóór het inloggen
//  geweigerd ("Firestore init error ... list"), en dan zet het opstarten de
//  actieve ladder nooit. Het venster zocht dan snapshots van geen enkele ladder
//  en zei "Nog geen snapshots voor deze ladder" (gemeten 5 dec 2026 in de
//  browserproef met regels; past bij Sierk na de uitrol van 6.5.6: "Er zijn nu
//  geen snapshots meer", later "Nu zie ik ze ineens weer" — op zijn telefoon
//  niet gemeten). Leeg → zoals het opstarten zelf kiest: MP, anders de eerste.
//  De opstartfout zelf staat in OPENSTAAND.
// ============================================================
function snapshotLadderId() {
  return _standAanpassenLadderId || activeLadderId
    || (alleLadders.find(l => l.id === 'mp') || alleLadders[0])?.id || null;
}

async function maakSnapshotNu() {
  const ladderId = _instellingenLadderId || snapshotLadderId();
  if (!ladderId) { toast('Kies eerst een ladder'); return; }
  const ladder = alleLadders.find(l => l.id === ladderId);
  const standaard = 'Handmatig — ' + new Date().toLocaleString('nl-NL');
  const label = prompt(`Snapshot maken van "${ladder?.naam || ladderId}".\n\nGeef een omschrijving:`, standaard);
  if (label === null) return;
  try {
    const res = await _maakSnapshotFn({ ladderId, isTest: IS_TEST, label: label.trim() || standaard });
    toast(`Snapshot gemaakt — ${res?.data?.aantal ?? 0} spelers vastgelegd ✓`);
    laadSnapshots();
  } catch (e) {
    console.error('maakSnapshotNu mislukt:', e);
    toast(e?.message || 'Snapshot maken mislukt');
  }
}

// ============================================================
//  snapshotNaam — v6.5.6
//  Tot v6.5.6 heette de snapshot na een partij "Partij: …". Het is de stand
//  NÁ die partij; Sierk zette er op 5 december 2026 een terug om de eerste
//  partij van het seizoen ongedaan te maken, en er veranderde niets. Nieuwe
//  heten "Na partij: …"; de oude worden in het venster ook zo getoond. In de
//  database verandert niets.
// ============================================================
function snapshotNaam(label) {
  const t = String(label ?? '');
  return t.startsWith('Partij: ') ? 'Na partij: ' + t.slice('Partij: '.length) : t;
}

async function laadSnapshots() {
  const wrap = document.getElementById('snapshots-list');
  if (!wrap) return;
  try {
    const snaps = await getDocs(query(SNAPSHOTS_COL, orderBy('timestamp', 'desc')));
    const snapLadderId = snapshotLadderId();
    const relevant = snaps.docs.filter(d => !d.data().ladderId || d.data().ladderId === snapLadderId);
    if (relevant.length === 0) {
      wrap.innerHTML = '<p style="font-size:13px;color:var(--light);padding:12px 16px">Nog geen snapshots voor deze ladder.</p>';
      return;
    }
    wrap.innerHTML = relevant.map(d => {
      const data = d.data();
      return `<div style="display:flex;align-items:center;padding:10px 16px;border-bottom:1px solid var(--border);gap:10px">
        <div style="flex:1">
          <div style="font-weight:500;font-size:13px">${esc(snapshotNaam(data.label))}</div>
          <div style="font-size:11px;color:var(--light)">${esc(data.datum)}${data.ladderNaam ? ' · ' + esc(data.ladderNaam) : ''}</div>
        </div>
        <button class="btn btn-sm btn-ghost" onclick="herstelSnapshot('${escAttr(d.id)}')">↩ Herstel</button>
      </div>`;
    }).join('');
  } catch(e) {
    wrap.innerHTML = '<p style="font-size:13px;color:var(--light);padding:12px 16px">Snapshots laden mislukt.</p>';
  }
}

// ============================================================
//  Snapshot herstellen — v5.2.0 via Cloud Function
//  Was client-side en zette alleen `standen` terug. De punten (score en de
//  activiteitsboekhouding) bleven staan zoals ze waren, waardoor de posities
//  wel klopten maar het systeem dacht dat de activiteitscorrectie al was
//  toegepast — de eerstvolgende periodieke run rekende dan met een verkeerd
//  verschil. De server zet nu beide terug, en maakt eerst automatisch een
//  snapshot van de huidige staat.
//
//  v6.5.7 — EERST ZIEN WAT ER VERANDERT. Sierk, 5 december 2026: "wat heb ik
//  aan snapshots als die niet werken". Hij zette een snapshot terug om de
//  eerste partij van het seizoen ongedaan te maken; die snapshot was de stand
//  NÁ de partij, er veranderde niets, en het venster zei alleen "67 spelers
//  worden teruggezet". Nu toont het venster eerst wie er verschuift (zelfde
//  rekenwijze als herstelLadderSnapshot op de server), en "verandert niets"
//  als de snapshot gelijk is aan de huidige stand. Pas de knop Terugzetten
//  doet iets (BOUWNORMEN: aantikken heeft geen gevolgen).
// ============================================================

// Rekent uit wat terugzetten doet, precies zoals herstelLadderSnapshot:
// de spelers uit de snapshot op volgorde van hun plek (zonder plek achteraan),
// opnieuw genummerd 1..N; wie nu in de ladder staat maar niet in de snapshot,
// verliest zijn stand. Alleen de spelers van de ladder (`leden`) tellen, want
// alleen die staan in beeld.
//   snapSpelers: snapshot.spelers   huidig: { uid: {rank, partijen, gewonnen} }
//   leden: [uid]                    namen: { uid: naam } (voor wie niet in de snapshot staat)
function snapshotVerschil(snapSpelers, huidig, leden, namen) {
  const bewaard = (Array.isArray(snapSpelers) ? snapSpelers : []).filter(x => x && x.uid);
  const volgorde = [...bewaard].sort((a, b) => (a.rank || 9999) - (b.rank || 9999));
  const nieuw = {};
  volgorde.forEach((x, i) => { nieuw[x.uid] = { rank: i + 1, partijen: x.partijen ?? 0, gewonnen: x.gewonnen ?? 0, naam: x.naam }; });
  const nu = huidig || {};
  const verschuivingen = [];
  const zonderPlek = [];
  let tellers = 0;
  for (const uid of (Array.isArray(leden) ? leden : [])) {
    const h = nu[uid] || {};
    const n = nieuw[uid];
    const naam = (n && n.naam) || (namen && namen[uid]) || uid;
    if (!n) { zonderPlek.push(naam); continue; }
    const van = h.rank || 0;
    if (van !== n.rank) verschuivingen.push({ uid, naam, van, naar: n.rank });
    if ((h.partijen || 0) !== (n.partijen || 0) || (h.gewonnen || 0) !== (n.gewonnen || 0)) tellers++;
  }
  verschuivingen.sort((a, b) => a.naar - b.naar);
  return { verschuivingen, tellers, zonderPlek,
           gelijk: verschuivingen.length === 0 && tellers === 0 && zonderPlek.length === 0 };
}

// De tekst in het venster. `max`: zoveel verschuivingen noemen, de rest telt.
function snapshotBevestigHtml(verschil, opties) {
  const o = opties || {};
  const max = o.max || 12;
  if (verschil.gelijk) {
    return `<p style="font-size:13px;margin:0 0 8px">Deze snapshot is gelijk aan de huidige stand.
      Terugzetten verandert niets.</p>`;
  }
  const v = verschil.verschuivingen;
  let html = `<p style="font-size:13px;margin:0 0 8px"><strong>Bij bevestigen:</strong> de stand van
    ${esc(o.ladderNaam || 'deze ladder')} gaat terug naar dit moment. Alles wat daarna kwam gaat ook terug.
    De huidige stand wordt eerst als snapshot bewaard.</p>`;
  if (v.length) {
    html += `<p style="font-size:13px;margin:0 0 4px">Wie verschuift:</p>
      <ul id="snapshot-verschuivingen" style="font-size:13px;margin:0 0 8px;padding-left:18px">` +
      v.slice(0, max).map(x => `<li>${esc(x.naam)}: ${x.van || 'geen plek'} naar ${x.naar}</li>`).join('') +
      (v.length > max ? `<li>en ${v.length - max} anderen</li>` : '') + '</ul>';
  } else {
    html += '<p style="font-size:13px;margin:0 0 8px">Niemand verschuift.</p>';
  }
  if (verschil.tellers) {
    html += `<p style="font-size:13px;margin:0 0 8px">Bij ${verschil.tellers} ${verschil.tellers === 1 ? 'speler gaan' : 'spelers gaan'}
      gespeeld en gewonnen terug naar dat moment.</p>`;
  }
  if (Array.isArray(o.ongedaan) && o.ongedaan.length) {
    html += `<p style="font-size:13px;margin:0 0 4px">Deze partijen worden ongedaan gemaakt (de uitslag blijft in de lijst staan):</p>
      <ul id="snapshot-ongedaan" style="font-size:13px;margin:0 0 8px;padding-left:18px">` +
      o.ongedaan.map(t => `<li>${esc(t)}</li>`).join('') + '</ul>';
  }
  if (verschil.zonderPlek.length) {
    html += `<p style="font-size:13px;margin:0 0 8px">Niet in deze snapshot, en dus zonder plek:
      ${verschil.zonderPlek.map(esc).join(', ')}.</p>`;
  }
  if (o.zonderPunten) {
    html += `<p style="font-size:13px;margin:0 0 8px">Let op: deze snapshot is gemaakt vóór v5.2.0 en bevat
      geen punten. Alleen de plekken worden teruggezet.</p>`;
  }
  return html;
}

// v6.6.1 (stap 0, kaart L8): welke partijen maakt terugzetten ongedaan? Uit
// de verwerkt-stempels ná het moment van de snapshot. René–Han (5 dec 2026)
// verdween zo uit de stand zonder dat iemand het zag.
function ongedaanPartijen(stempels) {
  return (Array.isArray(stempels) ? stempels : [])
    .filter(r => r && Number(r.verwerktOp) > 0)
    .sort((a, b) => Number(a.verwerktOp) - Number(b.verwerktOp))
    .map(r => {
      const c = (r.changes || [])[0];
      const wie = (c && c.winnaar && c.verliezer) ? `${c.winnaar} – ${c.verliezer}`
        : ((r.spelerRegels || []).map(x => x && x.naam).filter(Boolean).join(' – ') || 'een partij');
      const d = new Date(Number(r.verwerktOp));
      const wanneer = `${d.getDate()}-${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return `${wie} (${wanneer})`;
    });
}

let _snapshotKeuze = null;   // { snapId, ladderId, ladderNaam }

function snapshotTerugNaarLijst() {
  _snapshotKeuze = null;
  const lijst = document.getElementById('snapshots-list');
  const bev = document.getElementById('snapshot-bevestig');
  if (lijst) lijst.style.display = '';
  if (bev) bev.style.display = 'none';
}

// Tik op "Herstel": nog niets terugzetten, eerst laten zien wat er verandert.
async function herstelSnapshot(snapId) {
  try {
    const snapDoc = await getDoc(doc(db, 'snapshots', snapId));
    if (!snapDoc.exists()) { toast('Snapshot niet gevonden'); return; }
    const data = snapDoc.data();
    const ladderId = data.ladderId;
    if (!ladderId) { toast('Snapshot heeft geen ladderId'); return; }
    const ladderNaam = data.ladderNaam || ladderId;

    const [ladderSnap, standenSnap] = await Promise.all([
      getDoc(doc(db, 'ladders', ladderId)),
      getDocs(collection(db, 'ladders', ladderId, 'standen')),
    ]);
    const leden = ((ladderSnap.exists() ? ladderSnap.data().spelerIds : null) || [])
      .filter(id => typeof id === 'string' && id.length > 10);
    const huidig = {};
    standenSnap.docs.forEach(d => { huidig[d.id] = d.data(); });
    const namen = {};
    (store._usersCache || []).forEach(u => { if (u && u.uid) namen[u.uid] = u.naam; });

    const verschil = snapshotVerschil(data.spelers, huidig, leden, namen);
    // v6.6.1: welke partijen gaan hierdoor ongedaan?
    let ongedaan = [];
    try {
      const st = await getDocs(query(collection(db, 'ladders', ladderId, 'verwerkt'),
        where('verwerktOp', '>', Number(data.timestamp) || 0)));
      ongedaan = ongedaanPartijen(st.docs.map(d => d.data()));
    } catch (e) { console.warn('verwerkt-stempels lezen mislukt:', e); }
    _snapshotKeuze = { snapId, ladderId, ladderNaam };

    document.getElementById('snapshot-bevestig-titel').textContent =
      `${snapshotNaam(data.label)} (${data.datum || ''})`;
    document.getElementById('snapshot-bevestig-tekst').innerHTML =
      snapshotBevestigHtml(verschil, { ladderNaam, zonderPunten: data.bevatPunten !== true, ongedaan });
    document.getElementById('snapshot-terugzetten-knop').style.display = verschil.gelijk ? 'none' : '';
    document.getElementById('snapshots-list').style.display = 'none';
    document.getElementById('snapshot-bevestig').style.display = '';
  } catch(e) {
    console.error('herstelSnapshot (voorbeeld) mislukt:', e);
    toast(e?.message || 'Snapshot bekijken mislukt');
  }
}

// De knop Terugzetten: nu pas gebeurt het.
async function bevestigSnapshotHerstel() {
  const keuze = _snapshotKeuze;
  if (!keuze) return;
  const knop = document.getElementById('snapshot-terugzetten-knop');
  if (knop) knop.disabled = true;
  try {
    const res = await _herstelSnapshotFn({ ladderId: keuze.ladderId, isTest: IS_TEST, snapshotId: keuze.snapId });
    const n = res?.data?.hersteld ?? 0;
    renderLadder();
    toast(`Ladderstand "${keuze.ladderNaam}" teruggezet — ${n} spelers ✓`);
    snapshotTerugNaarLijst();
    closeModal('modal-snapshots');
  } catch(e) {
    console.error('herstelSnapshot mislukt:', e);
    toast(e?.message || 'Terugzetten mislukt');
  } finally {
    if (knop) knop.disabled = false;
  }
}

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

export { openLadderBeheren, openLadderInstellingen, slaLadderInstellingenOp, bevestigInstellingen, instellingenTerug, openNieuweLadderModal, maakNieuweLadder, verschuifLadder, verwijderLadder, openLadderSpelersModal, slaLadderSpelersOp, puntenVeldGewijzigd, renderAdminLadders, openSnapshotsModal, slaSnapshotOp, laadSnapshots, herstelSnapshot , draaiActiviteitNu , maakSnapshotNu, bevestigSnapshotHerstel, snapshotTerugNaarLijst };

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

async function openSeizoenDoorrekenen(ladderId) {
  const l = alleLadders.find(x => x.id === ladderId);
  _sd = { ladderId, ov: null, toegevoegd: [], voorbeeld: null };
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
}

function tekenSeizoenDoorrekenen() {
  const ov = _sd?.ov;
  if (!ov) return;
  const uit = document.getElementById('sd-inhoud');
  if (ov.toernooiInSeizoen) {
    uit.innerHTML = '<p style="color:#c0392b">In dit seizoen telde een toernooi mee. Doorrekenen over een toernooi heen kan pas later (route stap 5).</p>';
    document.getElementById('sd-knop').disabled = true;
    return;
  }
  const beginRijen = ov.begin.map(r => `<tr><td style="padding:2px 8px 2px 0;text-align:right">${r.plek}</td><td>${esc(r.naam)}</td></tr>`).join('');
  const partijen = (ov.uitslagen || []).map((u, ui) => {
    const regels = (u.matchups || []).map((m, mi) => `
      <div style="margin:2px 0 2px 18px">${esc(m.a)} – ${esc(m.b)}: <strong data-sd-winnaar="${ui}-${mi}">${esc(m.winnaar)}</strong> won
        <label style="margin-left:8px;font-size:12px"><input type="checkbox" data-sd-omdraaien="${ui}-${mi}" onchange="sdGewijzigd()"> winnaar omdraaien</label></div>`).join('');
    return `<div style="padding:8px 0;border-bottom:1px solid var(--border)">
      <label><input type="checkbox" data-sd-telt="${ui}" ${u.telt ? 'checked' : ''} ${u.tellenKan ? '' : 'disabled'} onchange="sdGewijzigd()">
        <strong>${esc(_sdTijd(u.scoreTs))}</strong> — ${esc((u.spelers || []).join(', '))}${u.speltype && u.speltype !== 'matchplay' ? ' (' + esc(u.speltype) + ')' : ''}
        ${u.standaard ? '' : '<span style="color:var(--mid)">(stond op: telt niet mee)</span>'}</label>${regels}
      ${u.tellenKan ? '' : '<div style="margin-left:18px;color:#c0392b">Kan niet worden doorgerekend: wie won staat niet in de uitslag.</div>'}</div>`;
  }).join('') || '<p style="color:var(--mid)">Nog geen uitslagen in dit seizoen.</p>';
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
    <p>Seizoen sinds ${esc(_sdTijd(ov.start))}. De server rekent vanaf de beginstand alle partijen hieronder opnieuw door, in volgorde.</p>
    <h4 style="margin:10px 0 4px">Beginstand</h4>
    <p style="color:var(--mid);margin:0 0 4px">Gevonden in: ${esc(ov.bron)}.</p>
    <details><summary>Toon de beginstand (${ov.begin.length} spelers)</summary><table style="font-size:12px;margin-top:4px">${beginRijen}</table></details>
    ${(ov.nieuwOnderaan || []).length ? `<p>Komen onderaan bij (nu lid, niet in de beginstand): ${(ov.nieuwOnderaan).map(x => esc(x.naam)).join(', ')}.</p>` : ''}
    ${(ov.vertrokken || []).length ? `<p>Gaan eruit (geen lid meer): ${(ov.vertrokken).map(x => esc(x.naam)).join(', ')}.</p>` : ''}
    <label style="display:block;margin:6px 0"><input type="checkbox" id="sd-begin-klopt" onchange="sdGewijzigd()"> De beginstand klopt</label>
    <label style="display:block;margin:6px 0"><input type="checkbox" id="sd-onderaan" ${ov.zonderPartijenOnderaan ? 'checked' : ''} onchange="sdGewijzigd()"> Spelers zonder partijen onderaan</label>
    <h4 style="margin:12px 0 4px">Partijen</h4>
    ${partijen}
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
  const klopt = !!document.getElementById('sd-begin-klopt')?.checked;
  const onderaan = !!document.getElementById('sd-onderaan')?.checked;
  tekenSeizoenDoorrekenen();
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
        Eerst komt er een snapshot "Vóór doorrekenen seizoen".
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

