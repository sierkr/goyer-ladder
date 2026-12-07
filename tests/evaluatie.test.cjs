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

  return staat;
})();
