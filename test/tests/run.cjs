#!/usr/bin/env node
// ============================================================
//  Alle tests draaien:  node tests/run.cjs
// ============================================================
const suites = [
  ['Puntensysteem & matchstand', './punten.test.cjs'],
  ['Handicapverrekening',        './hcp.test.cjs'],
  ['Activiteitssysteem',         './activiteit.test.cjs'],
  ['Partijverwerking (ladder)',  './partij.test.cjs'],
  ['Toernooi',                   './toernooi.test.cjs'],
  ['Weergavestijl',               './stijl.test.cjs'],
  ['Evaluatie 7 dec (v6.14.0)',   './evaluatie.test.cjs'],
  ['Korte unieke namen',         './namen.test.cjs'],
  ['Twee paar ogen & scorelagen', './marker.test.cjs'],
  ['Gastlogins',                 './gastlogin.test.cjs'],
  ['QR-code',                    './qr.test.cjs'],
  ['Bekijk als gewone speler',   './kijkalsspeler.test.cjs'],   // v5.47.0
  ['Trage start',                './trage-start.test.cjs'],     // v5.48.0
  ['Spelvormen',                 './spelvormen.test.cjs'],      // v5.51.0
  ['Toernooipagina',             './toernooipagina.test.cjs'],  // v6.0.0
  ['Exact & playing handicap',   './toernooihcp.test.cjs'],     // v6.1.0
  ['Dag afsluiten',              './afsluiten.test.cjs'],       // v6.1.3
  ['Eén plek om te corrigeren',  './snapshot.test.cjs'],        // v6.2.1; v6.16.0 vervangen
  ['Nieuw seizoen: beginstand',  './seizoen.test.cjs'],         // v6.5.0
  ['Ladderinstellingen',         './instellingen.test.cjs'],    // v6.6.0
  ['Seizoen en activiteit',      './seizoen-activiteit.test.cjs'], // v6.6.2
  ['Partij via de server',       './partij-server.test.cjs'],   // v6.7.0
  ['Uitslag invullen',           './uitslag-invullen.test.cjs'], // v6.17.0
  ['Inloggen met pincode',       './pincode.test.cjs'],          // v6.18.0
  ['Avondbericht',               './avondbericht.test.cjs'],      // v6.19.0
];

let totOk = 0, totFout = 0;
const stil = process.argv.includes('--stil');
const echteLog = console.log;
const resultaten = [];

// v5.38.0: een suite mag ook een BELOFTE teruggeven. Nodig sinds er een test
// is die crypto.subtle gebruikt — die is per se asynchroon.
//
// ⚠ WAT ER MIS WAS. De afdruk-tests van de toernooi-pincode werden maar half
// meegeteld: require() kwam terug voordat ze klaar waren, en de teller stond
// dan op een willekeurig getal. Een test die soms telt is erger dan geen test,
// want hij wekt vertrouwen zonder iets vast te houden.
async function draaiAlles() {
for (const [naam, pad] of suites) {
  if (stil) console.log = () => {};
  let staat;
  try {
    staat = require(pad);
    if (staat && typeof staat.then === 'function') staat = await staat;
  } catch (e) {
    console.log = echteLog;
    console.log(`\n✗ ${naam}: suite kon niet draaien\n  ${e.message}`);
    totFout++;
    resultaten.push({ naam, ok: 0, fout: 1, crash: e.message });
    continue;
  }
  console.log = echteLog;
  totOk += staat.ok; totFout += staat.fout;
  resultaten.push({ naam, ...staat });
}

console.log('\n' + '─'.repeat(58));
console.log(' RESULTAAT');
console.log('─'.repeat(58));
for (const r of resultaten) {
  const merk = r.fout === 0 ? '✓' : '✗';
  console.log(` ${merk} ${r.naam.padEnd(30)} ${String(r.ok).padStart(3)} ok  ${String(r.fout).padStart(2)} fout`);
  (r.bevindingen || []).forEach((b, i) => console.log(`     ${i + 1}. ${b}`));
}
console.log('─'.repeat(58));
console.log(` TOTAAL: ${totOk} geslaagd, ${totFout} mislukt`);
console.log('─'.repeat(58) + '\n');
process.exit(totFout ? 1 : 0);
}

draaiAlles();
