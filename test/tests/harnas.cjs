// ============================================================
//  Testharnas — laadt de ECHTE functies uit de app
// ============================================================
//  De tests draaien niet op een namaakversie van de logica: dit harnas knipt
//  de functies rechtstreeks uit js/toernooi.js, js/knockout.js en
//  functions/index.js en voert ze uit met gestubde module-afhankelijkheden.
//  Wijzigt de app, dan wijzigen de tests mee — en breekt er iets, dan valt
//  een test om in plaats van een toernooi.
// ============================================================
const fs = require('fs');
const path = require('path');
const wortel = path.join(__dirname, '..');

// v5.8.5: `voorvoegsel` maakt het mogelijk ook uit een ES-module te knippen,
// waar de functies met `export function` beginnen. Het voorvoegsel wordt uit
// het geknipte stuk gehaald, zodat het als gewone functie uitvoerbaar blijft.
function knip(bestand, namen, voorvoegsel = '') {
  const src = fs.readFileSync(path.join(wortel, bestand), 'utf8');
  const stukken = [];
  for (const n of namen) {
    const re = new RegExp('^' + voorvoegsel + 'function ' + n.replace(/[$]/g, '\\$') + '\\([\\s\\S]*?\\n\\}', 'm');
    const m = src.match(re);
    if (!m) throw new Error(`Functie '${n}' niet gevonden in ${bestand} — is hij hernoemd of verwijderd?`);
    stukken.push((m.group ? m.group(0) : m[0]).replace(/^export /, ''));
  }
  return stukken.join('\n');
}

// Knipt een `export const NAAM = Object.freeze({ ... });` uit een module, zodat
// de test met de ECHTE standaardwaarden rekent en niet met een kopie die
// stilletjes achterloopt.
function knipConstante(bestand, naam) {
  const src = fs.readFileSync(path.join(wortel, bestand), 'utf8');
  const re = new RegExp('^export const ' + naam + '[\\s\\S]*?\\n\\}\\);', 'm');
  const m = src.match(re);
  if (!m) throw new Error(`Constante '${naam}' niet gevonden in ${bestand}.`);
  return m[0].replace(/^export /, '');
}

function laadToernooiKern() {
  const t = knip('js/toernooi.js', [
    // v5.13.0: dagInstelling() is de terugval per dag -> toernooi -> standaard.
    // berekenTPuntenVoorDag() roept hem aan; staat hij hier niet, dan knipt het
    // harnas alleen de aanroeper eruit en valt de hele toernooisuite om met
    // 'dagInstelling is not defined'. Zie dezelfde waarschuwing bij
    // laadLadderKern() hieronder.
    'dagInstelling',
    // v5.14.0: de toestand van een dag (concept / gestart / afgesloten).
    'dagIsGestart',
    // v5.15.0: dagPuntenUitSleutels() leunt nu op deze twee. Derde keer dat dit
    // misging — knip een nieuwe hulpfunctie ALTIJD mee, anders valt de hele
    // toernooisuite om op 'x is not defined'.
    'plaatsPuntenUitTekst', 'puntenVoorPlaats',
    // v5.16.0: de vijf indelingen. Pure functies, dus prima te knippen.
    'flightGroottes', 'knipInBanden', 'verdeelOmBeurten', 'verdeelWillekeurig',
    'verdeelOpStand', 'verdeelOpHandicapBanden', 'verdeelOpFlightHandicap',
    'verdeelNieuweTegenstanders',
    'getTHcpSlagen', 'berekenTPuntenVoorDag', 'berekenStrokeplayRanglijstVoorDag',
    'berekenStrokeplayTotaal', 'countback', 'getDag', 'actieveDag',
    // v6.1.2: actieveDag() valt zonder eigen keuze terug op de dag die loopt.
    'standaardDagNr',
    'heeftGeenScores', 'alleScoresIngevuld', 'berekenFlightTijd',
    'berekenTPunten', '_liveScoresVanDag',
    // v5.11.0: _liveScoresVanDag lost nu de drie scorelagen op en heeft deze
    // drie nodig. Ze worden ECHT uit de app geknipt, net als de rest.
    '_laagVanDag', 'lagenVanDag', 'scoreOordeel',
    // v6.0.2: de eigen kaart per invuller. _laagVanDag leest via _rijVanLaag en
    // _laagPad; _liveScoresVanDag en alleScoresIngevuld beoordelen een hole via
    // holeOordeel; heeftGeenScores kijkt via _liveHeeftScores in álle lagen.
    '_laagPad', '_rijVanLaag', 'medespelerWaarden', 'holeOordeel', 'lagenLengte',
    '_liveHeeftScores',
    // v6.1.0: exact en playing handicap. De berekeningen per dag rekenen via
    // spelersVoorDag() met de playing handicap; de indeling op handicap via
    // exactHcpVan() met de exact handicap die nu geldt.
    '_hcpGetal', 'hcpTekst', '_laatsteHcpBevestiging', 'spelerExactHcp', 'hcpWaarschuwing',
    'spelerPlayingHcp', 'hcpWijzigbaar', 'exactHcpVan', 'spelersVoorDag',
    // v5.36.0: celWaarde bepaalt WELK getal ieder in zijn vakje ziet. De
    // wedstrijdleiding hoort het getal te zien dat meetelt, ook als alleen de
    // marker heeft ingevuld — anders tikt zij een leeg vakje over.
    'celWaarde',
    // v5.11.8: de volgorde bij een gelijke stand in matchplay.
    'matchplayVolgorde', 'hcpVan',
    // v5.12.0: speelwijze per dag en de dagpunten die twee speelwijzen
    // vergelijkbaar maken.
    'dagModus', 'heeftStrokeplayDag', 'gemengdeSpeelwijzen',
    'dagPuntenUitSleutels', 'dagPunten', 'dagPuntenTotaal',
    // v5.12.1: de toernooibrede keuze Matchplay/Strokeplay is uit het
    // aanmaakformulier verdwenen. Deze twee nemen die beslissing nu over uit
    // de dagblokken.
    'toernooiModusVanSpeelwijzen', 'zichtbaarheidVanSpeelwijzen',
    // v5.22.0: wacht dit toernooi nog, of loopt het? Die twee bepalen welk
    // toernooi een speler te zien krijgt.
    'toernooiIsConcept', 'toernooiLoopt',
    // v5.39.0: de balk onderaan het aanmaakscherm en de handmatige prijzen.
    'setupVolgendeStap',
    'prijsRegels', 'prijsRegelToe', 'prijsRegelWeg', 'prijsRegelWijzig', 'prijsSpelers',
    // v5.42.0: teams. teamScoresPerDag leunt op dagPunten en
    // berekenStrokeplayRanglijstVoorDag, die hierboven al meegeknipt worden —
    // ⚠ knip een nieuwe hulpfunctie ALTIJD mee, anders valt de hele
    // toernooisuite om op "x is not defined". Dat is nu vijf keer gebeurd.
    'teamStand', 'teamsVan', 'teamTellingVan', 'heeftAlleenStrokeplay',
    'teamHoogWint', 'teamScoresPerDag',
  ]);
  const k = knip('js/knockout.js', ['rondesNaarObj', 'objNaarRondes', 'verwerkKnockoutVoortgang']);
  const bron = `
    let toernooiData = null;
    let _liveScores = {};
    const window = { _bekijkDagNr: undefined, _ranglijstDagNr: undefined };
    ${t}
    ${k}
    return {
      dagInstelling, dagIsGestart, plaatsPuntenUitTekst, puntenVoorPlaats,
      flightGroottes, knipInBanden, verdeelOmBeurten, verdeelWillekeurig,
      verdeelOpStand, verdeelOpHandicapBanden, verdeelOpFlightHandicap,
      verdeelNieuweTegenstanders, getTHcpSlagen, berekenTPuntenVoorDag, berekenStrokeplayRanglijstVoorDag,
      berekenStrokeplayTotaal, countback, getDag, actieveDag, heeftGeenScores,
      alleScoresIngevuld, berekenFlightTijd, berekenTPunten, _liveScoresVanDag,
      matchplayVolgorde, hcpVan, celWaarde, scoreOordeel,
      teamStand, teamsVan, teamTellingVan, heeftAlleenStrokeplay,
      teamHoogWint, teamScoresPerDag,
      dagModus, heeftStrokeplayDag, gemengdeSpeelwijzen,
      dagPuntenUitSleutels, dagPunten, dagPuntenTotaal,
      toernooiModusVanSpeelwijzen, zichtbaarheidVanSpeelwijzen,
      toernooiIsConcept, toernooiLoopt,
      setupVolgendeStap,
      prijsRegels, prijsRegelToe, prijsRegelWeg, prijsRegelWijzig, prijsSpelers,
      rondesNaarObj, objNaarRondes, verwerkKnockoutVoortgang,
      _hcpGetal, hcpTekst, spelerExactHcp, hcpWaarschuwing, spelerPlayingHcp,
      hcpWijzigbaar, exactHcpVan, spelersVoorDag, standaardDagNr,
      _zetToernooi: (v) => { toernooiData = v; },
      _zetLive:     (v) => { _liveScores = v || {}; },
      _zetWindow:   (k, v) => { window[k] = v; },
    };
  `;
  return new Function(bron)();
}

function laadLadderKern() {
  const f = knip('functions/index.js', [
    // v5.8.3: _slagenPerHole en _hcpPlaatsingVan zijn in v5.8.0 toegevoegd als
    // hulpfuncties van _hcpSlagenOpHole en _berekenStand. Stonden ze hier niet
    // bij, dan knipte het harnas alleen de aanroepers eruit en viel de hele
    // suite om met "_slagenPerHole is not defined" — precies wat er in CI
    // gebeurde. Voegt iemand later opnieuw een hulpfunctie toe, dan moet die
    // hier ook bij.
    '_slagenPerHole', '_hcpPlaatsingVan',
    '_hcpSlagenOpHole', '_berekenStand', 'berekenActiviteitsStats', 'bouwNaamNaarUid',
    'doelVerschuivingVoorSpeler', '_straf', 'scoreVoorPositie', '_uitslagTs', 'hashPin',
    'zonderPartijenOnderaan',   // v6.2.0
    'toernooiTeltVoorLadder', 'seizoenStartVan', 'cfgMetSeizoen',   // v6.6.2
  ]);
  const bron = `
    const crypto = require('crypto');
    const PUNTEN_BASE = 1000000, PUNTEN_STAP = 100, FORS_STRAF = 50000000;
    const WEEK_MS = 7 * 24 * 3600 * 1000;
    ${f}
    return { _slagenPerHole, _hcpPlaatsingVan,
             _hcpSlagenOpHole, _berekenStand, berekenActiviteitsStats, bouwNaamNaarUid,
             doelVerschuivingVoorSpeler, _straf, scoreVoorPositie, _uitslagTs, hashPin,
             zonderPartijenOnderaan, toernooiTeltVoorLadder, seizoenStartVan, cfgMetSeizoen };
  `;
  return new Function('require', bron)(require);
}

// ============================================================
//  v5.8.5 — HANDICAPVERREKENING
// ------------------------------------------------------------
//  De regel die bepaalt hoeveel slagen iemand krijgt en op welke hole, staat
//  op DRIE plekken die noodgedwongen los van elkaar leven:
//    - js/hcp.js            de app (ES-module)
//    - functions/index.js   de server, die de winnaar natelt (Node)
//    - watch.html           de volgpagina, die zonder modules draait
//  Lopen ze uit de pas, dan weigert de server een winnaar die de app wel als
//  winnaar toont. Daarom laadt dit harnas ze alle drie apart, elk in een eigen
//  scope zodat de gelijknamige functies elkaar niet overschrijven.
// ============================================================
function laadHcpKern() {
  const namen = ['hcpInstellingen', 'hcpOmschrijving', 'slagenPerHole',
                 'slagenOpHole', 'slagHoleLijst', 'partijHcpVan',
                 'koppelSlagen', 'spelerSlagen'];
  const app = new Function(`
    ${knipConstante('js/hcp.js', 'HCP_STANDAARD')}
    ${knip('js/hcp.js', namen, 'export ')}
    return { ${namen.join(', ')} };
  `)();
  const server = new Function(`
    ${knip('functions/index.js', ['_slagenPerHole', '_hcpPlaatsingVan'])}
    return { slagenPerHole: _slagenPerHole, hcpPlaatsingVan: _hcpPlaatsingVan };
  `)();
  const watch = new Function(`
    ${knip('watch.html', ['slagenPerHole'])}
    return { slagenPerHole };
  `)();
  return { app, server, watch };
}

// ============================================================
//  v5.12.6 — DE SCORE IN HET KNOCKOUTSCHEMA
// ------------------------------------------------------------
//  knockoutMatchScore() was tot v5.12.5 geen functie maar een blok midden in
//  verwerkKnockoutUitslag(), en daardoor het enige stuk standberekening zonder
//  test — het harnas knipt losse functies uit. Hij had bovendien zijn eigen,
//  ingetikte slagentoekenning die alleen 'laagste SI' kende.
//
//  Nu leent hij slagenPerHole() en hcpInstellingen() van js/hcp.js, net als de
//  rest van de app. Ze worden hier ingespoten in plaats van meegeknipt, zodat
//  de test aantoont dat het ECHT dezelfde bron is en niet een tweede kopie.
// ============================================================
function laadKnockoutScoreKern() {
  const hcp = laadHcpKern().app;
  const bron = `
    ${knip('js/knockout.js', ['knockoutMatchScore'])}
    return { knockoutMatchScore };
  `;
  return new Function('slagenPerHole', 'hcpInstellingen', bron)(
    hcp.slagenPerHole, hcp.hcpInstellingen);
}

// ============================================================
//  v5.8.9 — DE MATCHPLAY-SCORE ('4&3')
// ------------------------------------------------------------
//  berekenMatchStand() bevriest de stand op het moment dat een partij beslist
//  is, matchScoreTekst() zet dat om in tekst. Alle schermen (rondescherm, live
//  scorebord, beheerscherm) gebruiken sinds v5.8.9 deze twee. Ze worden hier
//  ECHT uit js/ronde.js geknipt; wijzigt iemand ze, dan wijzigen de tests mee.
//  De handicapfuncties komen uit js/hcp.js, dus het is dezelfde verdeling van
//  slagen als in de app.
// ============================================================
function laadScoreKern() {
  const hcp = laadHcpKern().app;
  const bron = `
    const mijnPartij = () => null;
    ${knip('js/ronde.js', ['getHcpSlagenOpHole', 'berekenMatchStand',
                           'matchScoreTekst', 'matchWinnaarUitScores'])}
    return { berekenMatchStand, matchScoreTekst, matchWinnaarUitScores };
  `;
  return new Function('slagenOpHole', 'hcpInstellingen', bron)(hcp.slagenOpHole, hcp.hcpInstellingen);
}

// ============================================================
//  v5.11.0 — KORTE, UNIEKE NAMEN
// ------------------------------------------------------------
//  kortNaam() maakt van "Arjan van Venrooij" een "Arjan V" zodra er meer
//  Arjans meedoen. Het wordt gebruikt in de scorekaart, de onderlinge stand,
//  het archief en de groene pill van het uitslagenscherm. De functies worden
//  ECHT uit js/partij.js geknipt.
// ============================================================
function laadNaamKern() {
  const app = new Function(`
    ${knip('js/partij.js', ['splitsNaam', 'kortNaam', 'kortNaamMap'])}
    return { splitsNaam, kortNaam, kortNaamMap };
  `)();
  // v5.11.9: de meekijkpagina staat los van de app en heeft een eigen kopie.
  // Die wordt hier ook geknipt, zodat de test kan bewijzen dat beide kanten
  // hetzelfde doen. Lopen ze uit de pas, dan staan er twee namen voor dezelfde
  // speler op twee schermen.
  const meekijk = new Function(`
    ${knip('toernooi-live.html', ['splitsNaam', 'kortNaam', 'kortNaamMap'])}
    return { splitsNaam, kortNaam, kortNaamMap };
  `)();
  return { ...app, app, meekijk };
}

// ============================================================
//  v5.11.0 / v5.43.0 — TWEE PAAR OGEN: wie mag waar typen, en welke kleur
//  hoort erbij
// ------------------------------------------------------------
//  zelfdeFlight() bepaalt in wiens kolom je mag invullen, scoreOordeel() bepaalt
//  per hole welke score telt en welke kleur hij krijgt. Uit js/toernooi.js
//  geknipt, zodat de tests met de app meebewegen.
//
//  v5.43.0: markerKring() en herschikMarkers() zijn vervallen — de vaste marker
//  bestaat niet meer. In hun plaats staan hier de drie functies die samen
//  voorkomen dat twee mensen in dezelfde kolom elkaars holes wissen.
// ============================================================
//
//  v6.0.2: hier wordt ook de ECHTE invoer geknipt — updateTScore(), met
//  rolVoorKolom(), celOordeel() en celWaarde() — zodat de test kan naspelen wat
//  Sierk op 14 oktober 2026 zag: Roy vult de kaart voor de hele flight in, en
//  Sierk en Ton zien dat. Alles wat updateTScore() verder aanroept om het scherm
//  bij te werken staat hieronder als lege stub; de test kijkt naar wat er in de
//  lagen staat en wat ieder in zijn vakje te zien krijgt.
function laadMarkerKern() {
  const bron = `
    let _liveScores = {};
    const window = { _tEigenInvoer: {}, _tSpelerSaveTimers: {} };
    // v5.43.1: slaSpelerScoreOp praat met Firestore. Hier staat een schrijver
    // die de test zelf bestuurt — inclusief het ophouden van de bevestiging,
    // want juist in die tussentijd ging het mis.
    const actieveToernooiId = 't1';
    const db = {};
    const doc = (_db, _c, _id, _sub, uid) => ({ uid });
    let _schrijf = async () => {};
    const setDoc = (ref, velden) => _schrijf(velden, ref.uid);
    // v6.0.2: wie is er ingelogd, en is dat de wedstrijdleiding?
    let huidigeBruiker = null;
    let _isLeiding = false;
    const magToernooiLeidenRol = () => _isLeiding;
    // De meldingen die de app op het scherm zou zetten.
    const _meldingen = [];
    const toast = (tekst) => { _meldingen.push(tekst); };
    // Wat updateTScore() verder nodig heeft. Het scherm bestaat hier niet.
    let toernooiData = null;
    let _dag = null;
    const actieveDag = () => _dag;
    const alleToernooien = [];
    const store = { get _liveScores() { return _liveScores; }, set _liveScores(v) { _liveScores = v; } };
    const updateTTotaalRijInline = () => {};
    const verversScoreKleuren = () => {};
    const renderTMatrix = () => {};
    const renderTRanglijst = () => {};
    const verversUitslagKnop = () => {};
    const verversMijnHcpBlok = () => {};   // v6.1.0
    ${knip('js/toernooi.js', ['zelfdeFlight', 'scoreOordeel', 'kaartOordeel',
      '_eigenInvoerSleutel', '_onthoudEigenInvoer', '_vergeetVerstuurdeInvoer',
      '_metEigenInvoer', '_rijVoorOpslag',
      '_laagPad', '_rijVanLaag', '_metRijInLaag', '_laagVoorInvoer',
      'medespelerWaarden', 'holeOordeel', 'lagenLengte',
      'rolVoorKolom', 'celOordeel', 'celWaarde', 'updateTScore'])}
    ${knip('js/toernooi.js', ['slaSpelerScoreOp'], 'async ')}
    ${knip('js/toernooi.js', ['lagenVanDag', '_laagVanDag', '_liveScoresVanDag'])}
    return {
      lagenVanDag, _liveScoresVanDag,
      zelfdeFlight, scoreOordeel, kaartOordeel,
      _onthoudEigenInvoer, _rijVoorOpslag, _vergeetVerstuurdeInvoer,
      _metEigenInvoer, slaSpelerScoreOp,
      rolVoorKolom, celOordeel, celWaarde, updateTScore,
      _zetLive:      (v) => { _liveScores = v || {}; },
      _leesLive:     ()  => _liveScores,
      _leegEigen:    ()  => { window._tEigenInvoer = {}; },
      _leesEigen:    ()  => window._tEigenInvoer,
      _zetSchrijver: (f) => { _schrijf = f; },
      _zetMij:       (uid, leiding = false) => { huidigeBruiker = uid ? { uid } : null; _isLeiding = leiding; },
      _zetDag:       (dag) => { _dag = dag; toernooiData = { id: 't1', dagen: [dag] }; },
      _meldingen,
    };
  `;
  const app = new Function(bron)();

  // ⚠ v5.44.0 — DE MEEKIJKPAGINA, DE ANDERE KANT.
  //  `toernooi-live.html` staat bewust los van de app en heeft zijn eigen kopie
  //  van "welk getal telt". Tot v5.43.1 las die pagina maar ÉÉN van de drie
  //  lagen; dat viel bijna twee weken niemand op, omdat er geen enkele proef is
  //  die deze pagina met scores erin bekijkt — hij praat altijd met de
  //  live-database en draait dus niet in de emulator.
  //  Dit is wat er wél te meten valt: de twee kanten uit de bron knippen en
  //  naast elkaar leggen. Lopen ze uit de pas, dan valt de test om.
  const meekijk = new Function(`
    ${knip('toernooi-live.html', ['tellendGetal', 'laagVanDagLive', 'kaartenVanDagLive', 'getLiveScoresVoorDag',
      'hcpGetalLive', 'exactHcpLive', 'playingHcpLive', 'lopendeDagNrLive'])}
    let _liveScoresMap = {};
    return {
      tellendGetal, laagVanDagLive, kaartenVanDagLive, getLiveScoresVoorDag,
      hcpGetalLive, exactHcpLive, playingHcpLive, lopendeDagNrLive,
      _zetLiveMap: (v) => { _liveScoresMap = v || {}; },
    };
  `)();
  return { ...app, meekijk };
}

// ============================================================
//  v5.11.7 / v5.44.0 — DE GASTLOGIN
// ------------------------------------------------------------
//  js/toernooi.js maakt het gastaccount aan: gastLoginVan() bepaalt de
//  inlognaam, gastloginTekst() maakt het briefje, hashPinTekst() de pincode.
//
//  ⚠ v5.44.0: hier stond óók de andere kant — gastKernVan() uit js/auth.js, dat
//  herkende wat een gast INTIKTE. Die hele weg is weg (Sierk, 25 september
//  2026): een gast kiest nu zijn naam uit een lijst en tikt vier cijfers, dus
//  er valt niets meer te herkennen. De vergelijking tussen de twee kanten is
//  daarmee vervallen, niet stukgegaan.
// ============================================================
function laadGastloginKern() {
  const maak = new Function(`
    ${knip('js/toernooi.js', ['splitsNaam', 'gastLoginVan', 'toernooiCodeVan',
      // v5.12.3: de gastcode moet uniek zijn, en het briefje dat de spelers
      // krijgen wordt hier opgemaakt.
      'uniekeGastCode', 'gastloginTekst',
      // v5.18.0: het uitlezen van een geplakte gastenlijst.
      'gastenUitTekst'])}
    // v5.38.0: hashPinTekst is async. Het voorvoegsel moet dus mee, anders
    // vindt knip() hem niet.
    // LET OP: geen accolade-aanhalingstekens in dit commentaar — het staat
    // binnen een sjabloontekst en breekt die af.
    ${knip('js/toernooi.js', ['hashPinTekst'], 'async ')}
    return { splitsNaam, gastLoginVan, toernooiCodeVan, uniekeGastCode, gastloginTekst,
             gastenUitTekst, hashPinTekst };
  `)();
  return maak;
}

// ============================================================
//  v5.37.0 — DE QR-CODE
// ------------------------------------------------------------
//  Het patroon van zwarte vakjes staat uitgeschreven in js/toernooi.js. Een
//  telefoon die hem niet leest is hier niet na te meten — daar is geen QR-lezer
//  op de machine, en de browser van de tests heeft er ook geen. Wat wél na te
//  meten is: of het patroon de vorm HEEFT van een geldige QR-code (vierkant,
//  drie zoekblokken) en of het tekenwerk eromheen klopt. Gaat daar iets stuk,
//  dan is er ook niets meer te scannen.
// ============================================================
function laadQrKern() {
  const src = fs.readFileSync(path.join(wortel, 'js/toernooi.js'), 'utf8');
  const patroon = (naam) => {
    const m = src.match(new RegExp('^const ' + naam + ' = `([\\s\\S]*?)`;', 'm'));
    if (!m) throw new Error(`Patroon '${naam}' niet gevonden in js/toernooi.js.`);
    return m[1];
  };
  const url = (naam) => {
    const m = src.match(new RegExp("^const " + naam + " = '([^']*)';", 'm'));
    if (!m) throw new Error(`Adres '${naam}' niet gevonden in js/toernooi.js.`);
    return m[1];
  };
  const f = new Function(`${knip('js/toernooi.js', ['qrSvg'])}\nreturn { qrSvg };`)();
  return { ...f, QR_LIVE: patroon('QR_LIVE'), QR_TEST: patroon('QR_TEST'),
           QR_LIVE_URL: url('QR_LIVE_URL'), QR_TEST_URL: url('QR_TEST_URL') };
}

// ─── Kleine assertie-helper ──────────────────────────────────
function maakChecker() {
  const staat = { ok: 0, fout: 0, bevindingen: [] };
  const check = (naam, werkelijk, verwacht) => {
    const a = JSON.stringify(werkelijk), b = JSON.stringify(verwacht);
    if (a === b) staat.ok++;
    else { staat.fout++; staat.bevindingen.push(`${naam}\n     kreeg:    ${a}\n     verwacht: ${b}`); }
  };
  return { staat, check };
}

// ============================================================
//  v5.34.1 — WELKE CLUBSTIJL IS DIT?
// ------------------------------------------------------------
//  Deze regel stond op twee plekken en liep uit de pas: de meeluisteraar op
//  ladder/config kende Papier niet en zette het scherm terug op Helder. Nu één
//  bron, en die wordt hier uit de ECHTE code geknipt — samen met de lijst
//  stijlen, zodat een vierde stijl de test meteen meeneemt.
function laadStijlKern() {
  const bron = `
    ${knipConstanteRegel('js/config.js', 'STIJLEN')}
    ${knip('js/config.js', ['normaliseerClubStijl'], 'export ')}
    return { STIJLEN, normaliseerClubStijl };
  `;
  return new Function(bron)();
}

// ============================================================
//  v6.1.3 — DAG AFSLUITEN, MET EEN DATABASE DIE DE TEST BESTUURT
// ------------------------------------------------------------
//  sluitDagAf() wacht twee keer: op de vraag "Dag x afsluiten?" en op het
//  ophalen van de live-scores. In die tussentijd kan de meeluisteraar
//  `toernooiData` vervangen door een verse serverkopie. Tot v6.1.3 schreef de
//  functie dan `afgerond` in het weggegooide object en sloeg de nieuwe kopie op
//  zonder afgerond — de afsluiting verdween stil.
//  Een browserproef kon dat toeval niet betrouwbaar opwekken. Hier bestuurt de
//  test het precies: `_tijdensVraag` en `_tijdensLezen` draaien op die twee
//  momenten en kunnen `toernooiData` vervangen, net als de meeluisteraar.
//  De ECHTE sluitDagAf() en slaToernooiOp() worden uit de app geknipt.
// ============================================================
function laadAfsluitKern() {
  const bron = `
    let toernooiData = null;
    let _liveScores = {};
    const window = { _bekijkDagNr: undefined, _tSaveTimer: null };
    const actieveToernooiId = 't1';
    const db = {};
    const collection = (...pad) => ({ pad });
    const doc = (...pad) => ({ pad });
    // Wat de app naar de server stuurt.
    const _opgeslagen = [];
    const setDoc = async (_ref, obj) => { _opgeslagen.push(JSON.parse(JSON.stringify(obj))); };
    // De live-documenten op de server, en de twee momenten waarop de test
    // de meeluisteraar laat toeslaan.
    let _serverLive = {};
    let _leesFout = false;
    let _tijdensVraag = () => {};
    let _tijdensLezen = () => {};
    let _antwoord = true;
    const confirm = () => { _tijdensVraag(); return _antwoord; };
    const getDocs = async () => {
      await Promise.resolve();
      _tijdensLezen();
      if (_leesFout) throw new Error('offline');
      return { docs: Object.keys(_serverLive).map(id => ({ id, data: () => _serverLive[id] })) };
    };
    const _meldingen = [];
    const _fouten = [];
    const toast = (tekst) => { _meldingen.push(tekst); };
    const toernooiFout = (wat, e) => { _fouten.push(wat + ': ' + (e && e.message)); };
    const renderToernooiActief = () => {};
    const console = { warn: () => {}, error: () => {}, log: () => {} };
    ${knip('js/toernooi.js', ['actieveDag', 'standaardDagNr',
      '_laagPad', '_rijVanLaag', '_laagVanDag', 'lagenVanDag', 'scoreOordeel',
      'medespelerWaarden', 'holeOordeel', 'lagenLengte', '_liveScoresVanDag',
      '_hcpGetal', '_laatsteHcpBevestiging', 'spelerExactHcp', 'spelerPlayingHcp'])}
    ${knip('js/toernooi.js', ['slaToernooiOp', 'sluitDagAf'], 'async ')}
    return {
      sluitDagAf,
      _zetToernooi:  (v) => { toernooiData = v; },
      _leesToernooi: ()  => toernooiData,
      _zetLive:      (v) => { _liveScores = v || {}; },
      _zetServer:    (v) => { _serverLive = v || {}; },
      _zetLeesFout:  (v) => { _leesFout = v; },
      _zetAntwoord:  (v) => { _antwoord = v; },
      _zetTijdensVraag: (f) => { _tijdensVraag = f || (() => {}); },
      _zetTijdensLezen: (f) => { _tijdensLezen = f || (() => {}); },
      _opgeslagen, _meldingen, _fouten,
    };
  `;
  return new Function(bron)();
}

// ============================================================
//  v6.2.1 — SNAPSHOT VÓÓR "ACTIVITEIT NU VERWERKEN"
// ------------------------------------------------------------
//  draaiActiviteitNu(), slaSnapshotOp() en _slaSnapshotClientOp() ECHT uit
//  js/beheer.js geknipt. De server en de database zijn nagebootst; `_log`
//  houdt bij in welke volgorde er iets gebeurde, zodat de test kan zien dat
//  de snapshot vóór de activiteitscorrectie kwam.
function laadSnapshotKern() {
  const bron = `
    const _log = [];
    const _meldingen = [];
    let _antwoord = true;
    let _serverSnapshotFout = false;
    let _clientSnapshotFout = false;
    let _instellingenLadderId = 'mp';
    let activeLadderId = 'mp';
    const IS_TEST = true;
    const db = {};
    const store = { _usersCache: [] };
    const alleLadders = [{ id: 'mp', naam: 'MP Ladder' }];
    const SNAPSHOTS_COL = { pad: ['snapshots'] };
    const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const confirm = () => { _log.push('vraag'); return _antwoord; };
    const toast = (t) => { _meldingen.push(t); };
    const renderLadder = () => { _log.push('tekenen'); };
    const console = { warn: () => {}, error: () => {}, log: () => {}, table: () => {} };
    const _maakSnapshotFn = async (data) => {
      if (_serverSnapshotFout) throw new Error('server niet bereikbaar');
      _log.push('snapshot-server:' + data.label + ':' + data.ladderId);
      return { data: { aantal: 3 } };
    };
    const _verwerkActiviteitNuFn = async (data) => {
      _log.push('activiteit:' + data.ladderId);
      return { data: { verschoven: [] } };
    };
    const collection = (...pad) => ({ pad });
    const query = (...delen) => ({ delen });
    const where = () => ({});
    const deleteDoc = async () => {};
    const getDocs = async () => ({ docs: [] });
    const addDoc = async (_ref, obj) => {
      if (_clientSnapshotFout) throw new Error('database weigert');
      _log.push('snapshot-client:' + obj.label + ':' + obj.ladderId);
      return { id: 'x' };
    };
    ${knip('js/beheer.js', ['slaSnapshotOp', 'draaiActiviteitNu'], 'async ')}   // v6.10.0: geen terugval meer
    let _standAanpassenLadderId = null;
    ${knip('js/beheer.js', ['snapshotNaam', 'snapshotVerschil', 'snapshotBevestigHtml', 'snapshotLadderId', 'ongedaanPartijen'])}
    return {
      draaiActiviteitNu, slaSnapshotOp, snapshotNaam, snapshotVerschil, snapshotBevestigHtml, snapshotLadderId, ongedaanPartijen,
      _zetAlleLadders: (lijst) => { alleLadders.length = 0; alleLadders.push(...lijst); },
      _log, _meldingen,
      _zetAntwoord:            (v) => { _antwoord = v; },
      _zetServerSnapshotFout:  (v) => { _serverSnapshotFout = v; },
      _zetClientSnapshotFout:  (v) => { _clientSnapshotFout = v; },
      _zetLadders:             (instellingen, actief) => { _instellingenLadderId = instellingen; activeLadderId = actief; },
    };
  `;
  return new Function(bron)();
}

// v6.5.0: de beginstand van een nieuw seizoen. seizoenBeginstand() is een pure
// functie en wordt ECHT uit js/archief.js geknipt.
function laadSeizoenKern() {
  const bron = `
    ${knip('js/archief.js', ['seizoenBeginstand', 'seizoenWaarschuwing'])}
    return { seizoenBeginstand, seizoenWaarschuwing };
  `;
  return new Function(bron)();
}

// Knipt een eenregelige `const NAAM = ...;` uit een module.
function knipConstanteRegel(bestand, naam) {
  const src = fs.readFileSync(path.join(wortel, bestand), 'utf8');
  const re = new RegExp('^(?:export )?const ' + naam + ' = .*;$', 'm');
  const m = src.match(re);
  if (!m) throw new Error(`Constante '${naam}' niet gevonden in ${bestand}.`);
  return m[0].replace(/^export /, '');
}

// v6.6.0: het instellingenvenster (js/beheer.js) en de controle op de server
// (functions/index.js) — echt uit de bronbestanden geknipt.
function laadInstellingenKern() {
  const sv = fs.readFileSync(path.join(wortel, 'js/spelvormen.js'), 'utf8');
  const volgorde = sv.match(/^export const SPELVORM_VOLGORDE = [\s\S]*?\);/m)[0].replace(/^export /, '');
  const beheer = fs.readFileSync(path.join(wortel, 'js/beheer.js'), 'utf8');
  const namen = beheer.match(/^const INSTELLING_NAMEN = \{[\s\S]*?\n\};/m)[0];
  const server = fs.readFileSync(path.join(wortel, 'functions/index.js'), 'utf8');
  const types = server.match(/^const INSTELLING_TYPES = \{[\s\S]*?\n\};/m)[0];
  const sleutels = server.match(/^const SPELVORM_SLEUTELS = .*;$/m)[0];
  const formulier = beheer.match(/^function leesInstellingenFormulier\(\) \{[\s\S]*?\n\}/m)[0];
  const bron = `
    ${knipConstante('js/spelvormen.js', 'SPELVORMEN')}
    ${volgorde}
    ${namen}
    ${types}
    ${sleutels}
    ${knip('js/beheer.js', ['instellingGelijk', 'instellingWaardeTekst', 'beschrijfInstellingWijziging', 'instellingenWijzigingen'])}
    ${knip('functions/index.js', ['_instellingGeldig', '_gelijkeInstelling'])}
    return { instellingGelijk, instellingWaardeTekst, beschrijfInstellingWijziging, instellingenWijzigingen,
             _instellingGeldig, _gelijkeInstelling, INSTELLING_NAMEN, INSTELLING_TYPES, SPELVORM_SLEUTELS, SPELVORM_VOLGORDE };
  `;
  const kern = new Function(bron)();
  kern.formulierVelden = [...formulier.matchAll(/^\s{4}(\w+)(?::|,)/gm)].map(m => m[1]);
  return kern;
}

// v6.6.2: de activiteitsicoontjes in de app (js/ladder.js) — echt geknipt,
// om naast de server te leggen.
function laadAppActiviteitKern() {
  const bron = `
    const _WEEK_MS = 7 * 24 * 3600 * 1000;
    const archiefData = [];
    ${knip('js/ladder.js', ['toernooiTeltVoorLadder', 'seizoenStartVan', 'bepaalActiviteitsIconen', '_uitslagTs'])}
    return { toernooiTeltVoorLadder, seizoenStartVan, bepaalActiviteitsIconen };
  `;
  return new Function(bron)();
}

module.exports = { laadAppActiviteitKern, laadInstellingenKern, laadStijlKern, laadToernooiKern, laadLadderKern, laadHcpKern, laadScoreKern,
                   laadKnockoutScoreKern,
                   laadNaamKern, laadMarkerKern, laadGastloginKern, laadQrKern, laadAfsluitKern,
                   laadSnapshotKern,
                   laadSeizoenKern,
                   maakChecker };
