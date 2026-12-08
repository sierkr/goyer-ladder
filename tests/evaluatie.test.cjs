// ============================================================
//  v6.14.0 — de evaluatie van 7 dec 2026 (A, B, C, J) — automatische tests
// ============================================================
//  A: wat er na het intikken van een score gebeurt (scoreInvoerStap).
//     Gemeten op 6.13.3: "10" werd 1 in het eigen vakje en 0 bij de
//     tegenstander.
//  B: niet afsluiten zolang scores niet bij de server zijn; "wacht op bereik".
//  C: geen bereik in gewone woorden (gemeten: tot nu "…: internal").
//  J: de uitnodigingslink via de server.
//  Het gedrag in de browser zit in de proeven SCORE-INVOER en WACHT-OP-BEREIK.
// ============================================================
const fs = require('fs');
const path = require('path');
const { maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();
const wortel = path.join(__dirname, '..');
const lees = (f) => fs.readFileSync(path.join(wortel, f), 'utf8');
const knip = (bron, naam) => {
  const m = bron.match(new RegExp(`^(?:export )?function ${naam}\\([\\s\\S]*?\\n\\}`, 'm'));
  return m ? m[0].replace(/^export /, '') : null;
};
const zonderCommentaar = (t) => t.split('\n').filter(r => !r.trim().startsWith('//')).join('\n');

module.exports = (async () => {
  console.log('\n══ A: NA HET INTIKKEN VAN EEN SCORE ══\n');
  const stapBron = knip(lees('js/config.js'), 'scoreInvoerStap');
  check('scoreInvoerStap staat in config.js', !!stapBron, true);
  const stap = stapBron ? new Function(stapBron + '\nreturn scoreInvoerStap;')() : () => 'ONTBREEKT';
  const gevallen = [['', 'niets'], [null, 'niets'], ['1', 'wacht'], ['2', 'door'], ['9', 'door'], ['10', 'door'],
    ['12', 'door'], ['19', 'door'], [' 7 ', 'door'], ['0', 'leeg'], ['00', 'leeg'], ['05', 'leeg'],
    ['x', 'leeg'], ['1.5', 'leeg'], ['123', 'leeg'], ['-3', 'leeg']];
  for (const [invoer, verwacht] of gevallen) check(`"${invoer}" → ${verwacht}`, stap(invoer), verwacht);
  const ronde = lees('js/ronde.js');
  check('het rondescherm gebruikt scoreVakInvoer bij het intikken', /oninput="scoreVakInvoer\(this,/.test(ronde), true);
  check('en springt niet meer na elk eerste cijfer door', /if\(this\.value\.length>0\)autoAdvance\(this\)/.test(ronde), false);
  const tAdv = knip(lees('js/toernooi.js'), 'updateTScoreAndAdvance') || '';
  check('de toernooikaart gebruikt dezelfde regel', /scoreInvoerStap\(val\)/.test(tAdv), true);
  check('de toernooikaart springt niet meer bij elke lengte door', /if \(val\.length > 0\)/.test(tAdv), false);

  console.log('\n══ B: NIET AFSLUITEN ZOLANG SCORES NIET BIJ DE SERVER ZIJN ══\n');
  const wacht = knip(ronde, 'wachtOpScoreOpslag') || (ronde.match(/^async function wachtOpScoreOpslag\([\s\S]*?\n\}/m) || [''])[0];
  check('wachtOpScoreOpslag wacht ook op Firestore (waitForPendingWrites)', /waitForPendingWrites\(db\)/.test(wacht), true);
  check('en heeft geen grens van 1 seconde meer', /i < 20 && _scoreInVlucht\.size > 0/.test(wacht), false);
  check('en zegt of het gelukt is', /return gelukt;/.test(wacht), true);
  const aanroepen = (zonderCommentaar(ronde) + zonderCommentaar(lees('js/uitslagen.js'))).match(/^.*wachtOpScoreOpslag\(\).*$/gm) || [];
  check('alle afsluitplekken stoppen als niet alles verzonden is',
    aanroepen.map(r => r.trim()).filter(r => !/^if \(!\(await wachtOpScoreOpslag\(\)\)\) return/.test(r)), []);
  check('het aantal afsluitplekken', aanroepen.length, 4);
  check('de scoreluisteraar luistert ook naar de wachtrij', /includeMetadataChanges: true/.test(lees('js/scores.js')), true);
  check('de melding "wacht op bereik" staat in de pagina', /id="score-verzendstatus"/.test(lees('index.html')), true);

  console.log('\n══ C: GEEN BEREIK IN GEWONE WOORDEN ══\n');
  const auth = lees('js/auth.js');
  const tekstRegel = (auth.match(/^export const GEEN_BEREIK_TEKST = .*$/m) || [''])[0].replace(/^export /, '');
  const cBron = [knip(auth, 'isGeenBereik'), knip(auth, 'serverFoutTekst')];
  check('isGeenBereik en serverFoutTekst staan in auth.js', cBron.every(Boolean) && !!tekstRegel, true);
  const C = cBron.every(Boolean) && tekstRegel
    ? new Function(tekstRegel + '\n' + cBron.join('\n') + '\nreturn { isGeenBereik, serverFoutTekst, GEEN_BEREIK_TEKST };')()
    : { isGeenBereik: () => 'ONTBREEKT', serverFoutTekst: () => 'ONTBREEKT', GEEN_BEREIK_TEKST: 'x' };
  check('mislukte verbinding (gemeten: functions/internal, "internal") = geen bereik',
    C.isGeenBereik({ code: 'functions/internal', message: 'internal' }), true);
  check('een echte serverfout (INTERNAL) is geen "geen bereik"', C.isGeenBereik({ code: 'functions/internal', message: 'INTERNAL' }), false);
  check('unavailable = geen bereik', C.isGeenBereik({ code: 'functions/unavailable', message: 'x' }), true);
  check('een weigering van de server is geen "geen bereik"', C.isGeenBereik({ code: 'functions/permission-denied', message: 'Alleen de beheerder' }), false);
  check('tekst bij geen bereik', C.serverFoutTekst({ code: 'functions/internal', message: 'internal' }, 'X'), C.GEEN_BEREIK_TEKST);
  check('tekst bij een reden van de server', C.serverFoutTekst({ code: 'functions/failed-precondition', message: 'Je kunt jezelf niet verwijderen.' }, 'X'), 'Je kunt jezelf niet verwijderen.');
  check('tekst bij een echte serverfout', C.serverFoutTekst({ code: 'functions/internal', message: 'INTERNAL' }, 'Probeer opnieuw.'), 'Probeer opnieuw.');
  const appCode = ['js/ronde.js', 'js/uitslagen.js', 'js/partij.js'].map(f => zonderCommentaar(lees(f))).join('\n');
  check("nergens meer de vergelijking met alleen 'internal'", /e\.code !== 'internal'/.test(appCode), false);

  console.log('\n══ J: DE UITNODIGINGSLINK VIA DE SERVER ══\n');
  const inviteCheck = (auth.match(/^async function checkInviteLink\([\s\S]*?\n\}/m) || [''])[0];
  check('checkInviteLink vraagt het de server', /_controleerUitnodigingFn\(/.test(inviteCheck), true);
  check('en leest de uitnodiging niet meer zelf', /getDoc\(|INVITE_DOC/.test(zonderCommentaar(inviteCheck)), false);
  check('de server heeft controleerUitnodiging', /exports\.controleerUitnodiging = onCall/.test(lees('functions/index.js')), true);


  console.log('\n══ v6.15.0: DE KAARTCONTROLE VAN HET TOERNOOI, OOK IN DE LADDER ══\n');
  // Sierk, 8 dec 2026: "Ga nu niet iets anders bedenken?" en "1b": alleen rood.
  const kc = (() => { try { return lees('js/kaartcontrole.js'); } catch (_) { return ''; } })();
  const kcBron = ['scoreOordeel', 'ladderVerschillen'].map(n => knip(kc, n));
  check('scoreOordeel en ladderVerschillen staan in kaartcontrole.js', kcBron.every(Boolean), true);
  const LV = kcBron.every(Boolean) ? new Function(kcBron.join('\n') + '\nreturn ladderVerschillen;')() : () => 'ONTBREEKT';
  const C1 = 'cees', C2 = 'coen';
  check('alleen de speler zelf: geen verschil', LV({ cees: { cees: [4] } }, { cees: [4] }, [C1], 1), []);
  check('speler 4, ander 4: geen verschil', LV({ cees: { cees: [4], coen: [4] } }, { cees: [4] }, [C1], 1), []);
  check('speler 4, ander 5: verschil', LV({ cees: { cees: [4], coen: [5] } }, { cees: [5] }, [C1], 1), [{ uid: C1, holeIdx: 0 }]);
  check('alleen een ander ingevuld (1b: geen stippellijn, geen verschil)', LV({ cees: { coen: [4] } }, { cees: [4] }, [C1], 1), []);
  check('twee anderen 4 en 5, speler niets: verschil', LV({ cees: { coen: [4], anna: [5] } }, { cees: [5] }, [C1], 1), [{ uid: C1, holeIdx: 0 }]);
  check('oude app-versie schreef alleen het getal dat telt (5), speler 4: verschil', LV({ cees: { cees: [4] } }, { cees: [5] }, [C1], 1), [{ uid: C1, holeIdx: 0 }]);
  check('alleen bij die speler en die hole', LV({ cees: { cees: [4, 3], coen: [4, 6] }, coen: { coen: [5, 5] } }, { cees: [4, 6], coen: [5, 5] }, [C1, C2], 2),
    [{ uid: C1, holeIdx: 1 }]);
  const sc = lees('js/scores.js');
  const toon = knip(sc, 'toonWaarden');
  const TW = toon ? new Function(toon + '\nreturn toonWaarden;')() : () => 'ONTBREEKT';
  check('ieder ziet zijn eigen getal, anders het getal dat telt', TW([5, 4, null], { coen: [6, null, null] }, 'coen'), [6, 4, null]);
  check('schrijfScore zet ook de eigen kaart', /payload\.kaarten = \{ \[mij\]:/.test(knip(sc, 'schrijfScore') || (sc.match(/^export async function schrijfScore\([\s\S]*?\n\}/m) || [''])[0]), true);
  const tn = lees('js/toernooi.js');
  check('het toernooi heeft geen eigen kopie meer', /^function (scoreOordeel|kaartOordeel|waarschuwingStijl)\(/m.test(tn), false);
  check('het toernooi importeert ze uit kaartcontrole.js', /import \{ scoreOordeel, kaartOordeel, waarschuwingStijl \} from '\.\/kaartcontrole\.js'/.test(tn), true);
  check('het rondescherm gebruikt dezelfde regel', /import \{ ladderVerschillen, kaartOordeel, waarschuwingStijl \} from '\.\/kaartcontrole\.js'/.test(ronde), true);
  check('dezelfde rode rand als op de toernooikaart', /classList\.add\('t-cel', 't-cel-rood'\)/.test(ronde), true);
  const bevestig = (ronde.match(/^async function bevestigUitslag\([\s\S]*?\n\}/m) || [''])[0];
  check('afsluiten stopt bij een verschil', /open\.verschillen\.length > 0[\s\S]{0,300}return;/.test(bevestig), true);
  check('kaartcontrole.js zit in de offline-kopie', /'\.\/js\/kaartcontrole\.js'/.test(lees('sw.js')), true);
  check('de regel boven de kaart en in het afsluitvenster staan in de pagina',
    [/id="score-verschil-melding"/.test(lees('index.html')), /id="modal-verschil"/.test(lees('index.html'))], [true, true]);

  console.log('\n══ v6.15.1: FIRESTORE ZET ZICHZELF STIL OP DE IPHONE ══\n');
  // Sierk, 8 dec 2026, op de baan: "Wacht op bereik — 3 scores nog niet
  // verzonden" met 5G, en na opnieuw openen waren ze weg. Gemeten: Firestore
  // stopt bij pagehide op alles wat zijn Safari-14–16-controle treft, en die
  // treft elke iPhone ("Mobile/15E148"). Het gedrag in de browser zit in de
  // proeven IPHONE-PAGEHIDE en SCORERESERVE.
  const cfg = lees('js/config.js');
  const reRegel = (cfg.match(/^const _FIRESTORE_SAFARI_RE = .*$/m) || [''])[0];
  const phBron = knip(cfg, 'firestoreStoptBijPagehide');
  check('firestoreStoptBijPagehide staat in config.js, met de controle van Firebase 10.12.0',
    [!!phBron, reRegel.includes('/(?:Version|Mobile)\\/1[456]/')], [true, true]);
  const PH = phBron && reRegel ? new Function(reRegel + '\n' + phBron + '\nreturn firestoreStoptBijPagehide;')() : () => 'ONTBREEKT';
  const UA = {
    'iPhone Safari (iOS 26)': ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', true],
    'Chrome op de iPhone (zelfde WebKit, zelfde controle)': ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1', true],
    'iPhone zonder "Safari" in de naam (Firebase stopt dan niet)': ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', false],
    'Mac Safari 26': ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', false],
    'Mac Safari 16 (waar Firebase het voor bedoelde)': ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15', true],
    'Chrome op Android': ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', false],
    'Chrome op de pc': ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', false],
  };
  for (const [naam, [ua, verwacht]] of Object.entries(UA)) check(`pagehide tegenhouden: ${naam}`, PH(ua, ''), verwacht);
  const phPlek = cfg.indexOf("window.addEventListener('pagehide'");
  check('de app vangt pagehide op vóórdat Firestore start', phPlek > 0 && phPlek < cfg.indexOf('export const db = _maakDb()'), true);
  const phBlok = cfg.slice(phPlek, phPlek + 600);
  check('… in de capture-fase, en geeft hem niet door', [/\}, true\);/.test(phBlok), /e\.stopImmediatePropagation\(\)/.test(phBlok)], [true, true]);

  console.log('\n══ v6.15.1: DE RESERVEKOPIE, VASTLOPEN HERKENNEN, DE MELDING ══\n');
  const rbBron = knip(ronde, 'reserveBesluit');
  const maxRegel = (ronde.match(/^const RESERVE_MAX_MS = .*$/m) || [''])[0];
  check('reserveBesluit staat in ronde.js', !!rbBron && !!maxRegel, true);
  const RB = rbBron && maxRegel ? new Function(maxRegel + '\n' + rbBron + '\nreturn reserveBesluit;')() : () => 'ONTBREEKT';
  const nu = Date.now();
  check('mijn getal staat al op de server: weg', RB({ waarde: 5, ts: nu }, 5, nu), 'weg');
  check('niets op de server: opnieuw', RB({ waarde: 5, ts: nu }, undefined, nu), 'opnieuw');
  check('een ander getal op mijn kaart: opnieuw (het mijne is nieuwer)', RB({ waarde: 5, ts: nu }, 4, nu), 'opnieuw');
  check('leegmaken en de server is leeg: weg', RB({ waarde: null, ts: nu }, undefined, nu), 'weg');
  check('leegmaken en de server heeft nog 4: opnieuw', RB({ waarde: null, ts: nu }, 4, nu), 'opnieuw');
  check('ouder dan 2 dagen: weg', RB({ waarde: 5, ts: nu - 3 * 24 * 3600 * 1000 }, undefined, nu), 'weg');
  const upd = (ronde.match(/^async function updateScore\([\s\S]*?\n\}/m) || [''])[0];
  check('elke score gaat eerst in de reservekopie, vóór het versturen',
    /reserveZet\(sleutel,/.test(upd) && upd.indexOf('reserveZet(') < upd.indexOf('setTimeout('), true);
  const flush = (ronde.match(/^async function _flushScore\([\s\S]*?\n\}/m) || [''])[0];
  check('pas na de bevestiging van de server gaat hij eruit', /await schrijfScore\([^)]*\);\s*\n\s*if \(n !== undefined\) reserveWeg\(sleutel, n\)/.test(flush), true);
  check('een dichte verbinding bij het opslaan laadt de app opnieuw', /if \(isVerbindingGesloten\(e\)\) \{ herstelVerbinding\(/.test(flush), true);
  check('wachtOpScoreOpslag geeft het volgnummer mee', /_flushScore\(info\.ladderId, info\.partijId, info\.uid, info\.holeIdx, info\.waarde, info\.n\)/.test(wacht), true);
  const rr = (ronde.match(/^function renderRonde\([\s\S]*?\n\}/m) || [''])[0];
  check('het tonen van de ronde stuurt de reservekopie', /koppelScoreListener\(p\);\s*\n\s*verstuurScoreReserve\(\)/.test(rr), true);
  const tvs = (ronde.match(/^function tekenVerzendStatus\([\s\S]*?\n\}/m) || [''])[0];
  check('na 10 s wachten met netwerk wordt de verbinding gecontroleerd', /controleerVerbinding\(/.test(tvs) && /const VASTGELOPEN_MS = 10000;/.test(ronde), true);
  const vtBron = knip(ronde, 'verzendTekst');
  const VT = vtBron ? new Function(vtBron + '\nreturn verzendTekst;')() : () => 'ONTBREEKT';
  check('met netwerk: geen "wacht op bereik"', [VT(3, false), VT(1, false), VT(0, false)],
    ['3 scores nog niet verzonden', '1 score nog niet verzonden', 'Scores nog niet verzonden']);
  check('zonder netwerk: wél', [VT(3, true), VT(1, true), VT(0, true)],
    ['Wacht op bereik — 3 scores nog niet verzonden', 'Wacht op bereik — 1 score nog niet verzonden', 'Wacht op bereik — scores nog niet verzonden']);
  check('de oude vaste tekst staat er niet meer', /`Wacht op bereik — \$\{lang\.size/.test(ronde), false);
  return staat;
})();
