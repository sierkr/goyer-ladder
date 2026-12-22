// ============================================================
//  Uitslag invullen — v6.17.0 (Sierk, 22 dec 2026)
// ============================================================
//  Een partij die niet in de app gespeeld is alsnog invullen. Hier wat zonder
//  emulator te meten is: de volgorde van beslissen (app en server letterlijk
//  gelijk), de uitslagen die het scherm aanbiedt, en dat er één ingang is.
//  Het rekenen en de rechten: tests/emulator/functions.test.cjs.
// ============================================================
const fs = require('fs');
const path = require('path');
const { maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();
const wortel = path.join(__dirname, '..');
const lees = (f) => { try { return fs.readFileSync(path.join(wortel, f), 'utf8'); } catch (_) { return ''; } };
const knip = (bron, naam) => (bron.match(new RegExp(`^function ${naam}\\([\\s\\S]*?\\n\\}`, 'm')) || [null])[0];

console.log('\n══ UITSLAG INVULLEN (v6.17.0) ══\n');
const app = lees('js/uitslag-invullen.js'), srv = lees('functions/index.js');
const a = knip(app, 'volgordeVanBeslissen'), s = knip(srv, 'volgordeVanBeslissen');
check('de volgorde staat in de app en op de server', [!!a, !!s], [true, true]);
check('app en server zijn letterlijk gelijk', a, s);
if (s) {
  const V = new Function(s + '\nreturn volgordeVanBeslissen;')();
  check('5&4 vóór 3&2 vóór 2 up', V(['2 up', '3&2', '5&4'], true), [2, 1, 0]);
  check('gelijk (4&3 en 5&3): de volgorde van invoer', V(['4&3', '5&3'], true), [0, 1]);
  check('1 up en 2 up vallen allebei op de laatste hole: volgorde van invoer', V(['1 up', '2 up'], true), [0, 1]);
  check('invullen: ontbreekt er één score, dan de volgorde van invoer', V(['1 up', null, '5&4'], true), [0, 1, 2]);
  check('met scorekaart: zonder score achteraan', V([null, '5&4'], false), [1, 0]);
  check('lege lijst', V([], true), []);
}
const g = knip(srv, '_geldigeUitslagtekst');
const lijst = (app.match(/const MATCHUITSLAGEN = (\[[\s\S]*?\]);/) || [])[1];
check('de lijst met uitslagen en de controle bestaan', [!!g, !!lijst], [true, true]);
if (g && lijst) {
  const G = new Function(g + '\nreturn _geldigeUitslagtekst;')();
  const L = new Function('return ' + lijst)();
  check('elke uitslag in de keuzelijst wordt door de server aangenomen', L.filter(t => !G(t)), []);
  check('onzin wordt geweigerd', ['3 up', '4&1', '2&2', '1&3', '3&0', 'x', '', '5&4 '].filter(G), []);
}
check('beide wegen op de server gebruiken de volgorde', (srv.match(/volgordeVanBeslissen\(/g) || []).length, 3);
check('de app schrijft niets naar de database', /setDoc|updateDoc|addDoc|deleteDoc|firebase-firestore/.test(app), false);
check('geen browservensters (confirm/prompt/alert)', /\b(confirm|prompt|alert)\(/.test(app), false);
check('de knop staat boven aan het tabblad Uitslag',
  /<div id="page-uitslagen" class="page">[\s\S]{0,300}openUitslagInvullen\(\)[\s\S]*?actieve-partijen-card/.test(lees('index.html')), true);
check('één ingang: "Vergeten partij toevoegen" is weg uit Seizoen doorrekenen', /sdVoegToe|sd-nieuw-/.test(lees('js/beheer.js')), false);
check('het bestand zit in de offline-kopie', /'\.\/js\/uitslag-invullen\.js'/.test(lees('sw.js')), true);
module.exports = staat;
