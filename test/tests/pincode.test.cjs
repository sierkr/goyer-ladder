// ============================================================
//  Inloggen met een pincode — v6.18.0 (Sierk, 22 dec 2026)
// ============================================================
//  Wat zonder emulator te meten is: welke codes te makkelijk zijn, dat de
//  database dicht is en dat de sessie geen toernooistempel krijgt. Kiezen,
//  inloggen, het slot en de reset: tests/emulator/functions.test.cjs.
// ============================================================
const fs = require('fs');
const path = require('path');
const { maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();
const lees = (f) => { try { return fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); } catch (_) { return ''; } };

console.log('\n══ PINCODE (v6.18.0) ══\n');
const srv = lees('functions/index.js'), app = lees('js/pincode.js');
const f = (srv.match(/^function _teMakkelijkePincode\([\s\S]*?\n\}/m) || [])[0];
check('de keuring staat op de server', !!f, true);
if (f) {
  const M = new Function(f + '\nreturn _teMakkelijkePincode;')();
  const makkelijk = ['000000', '111111', '123456', '234567', '654321', '987654', '890123', '121212', '123123', '112233'];
  const goed = ['482913', '270651', '100200', '194712', '123465', '735190'];
  check('te makkelijk: gelijk, rijtje, herhaling, paren', makkelijk.filter(x => !M(x)), []);
  check('gewone codes mogen', goed.filter(M), []);
}
const inlog = (srv.match(/^exports\.wisselPincode = [\s\S]*?\n\}\);/m) || [''])[0];
check('de pincode-inlog krijgt geen toernooistempel (dan was de ladder dicht)', [!!inlog, /viaPin|viaRonde/.test(inlog)], [true, false]);
check('de code wordt met zout en scrypt bewaard, niet als gewone afdruk', [/crypto\.scrypt\(/.test(srv), /hashPin\(/.test(inlog)], [true, false]);
check('de regels noemen pincodes nergens: dan geldt "overige paden: dicht"',
  [/pincodes/.test(lees('firestore.rules')), /match \/\{document=\*\*\} \{\s*allow read, write: if false;/.test(lees('firestore.rules'))], [false, true]);
check('de app bewaart de code nooit op het toestel', /_onthoud\(\{ login, voornaam: [^}]*, pin: magPincode\(\) && g\.heeftPincode \}\)/.test(app) && (app.match(/localStorage\.setItem/g) || []).length === 1, true);
check('de app schrijft niets naar de database', /setDoc|updateDoc|firebase-firestore/.test(app), false);
check('het bestand zit in de offline-kopie', /'\.\/js\/pincode\.js'/.test(lees('sw.js')), true);
// v6.23.0: weet het toestel van geen pincode, dan het wachtwoord.
const teken = (app.match(/^function tekenInlogscherm\([\s\S]*?\n\}/m) || [])[0] || '';
const stand = (onthouden, toernooi) => { let s = null;
  try { new Function('_leesOnthouden', 'IS_TOERNOOI_APP', 'zetInlogStand', `let _getekend = false;${teken}; tekenInlogscherm();`)(() => onthouden, toernooi, x => { s = x; }); } catch (e) { s = e.message; }
  return s; };
check('v6.23.0 inlogscherm: nieuw toestel, geen pincode, pincode, toernooi',
  [stand(null, false), stand({ login: 'cees', pin: false }, false), stand({ login: 'cees', pin: true }, false), stand({ login: 'cees', pin: true }, true)], ['ww', 'ww', 'dag', 'ww']);
// v6.24.0: intikken of in één keer ingevuld?
const teller = (app.match(/^function tekensErbij\([\s\S]*?\n\}/m) || [])[0];
const erbij = teller ? new Function(teller + '\nreturn tekensErbij;')() : () => 'ONTBREEKT';
check('v6.24.0 intikken en wissen: hooguit één teken erbij',
  [['', '4'], ['48', '482'], ['482', '48'], ['1111', '11111'], ['abcd', 'abXcd'], ['abcd', 'x'], ['abc', 'abc'], ['abc', '']].map(([a, b]) => erbij(a, b)), [1, 1, 0, 1, 1, 1, 0, 0]);
check('v6.24.0 invullen: meer tegelijk, ook over een oude inhoud van dezelfde lengte',
  [['', 'geheim12'], ['fout1234', 'goed5678'], ['g', 'geheim12'], ['', '482913']].map(([a, b]) => erbij(a, b) > 1), [true, true, true, true]);
check('v6.24.0 het pincodeveld kapt een wachtwoord niet af', /id="login-pin"[^>]*maxlength/.test(lees('index.html')), false);
module.exports = staat;
