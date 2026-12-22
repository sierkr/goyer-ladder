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
module.exports = staat;
