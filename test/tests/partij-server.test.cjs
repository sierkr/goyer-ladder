// ============================================================
//  De partij via de server — automatische tests (v6.7.0, stap 1b; v6.8.0, stap 2a;
//  v6.10.0, stap 4a; v6.12.0, stap 4b)
// ============================================================
//  Sinds 6.7.0 schrijft alleen de server het partijblad, de lopende lijst en
//  de uitslagenlijst. Dit legt twee dingen vast die zonder emulator te meten
//  zijn:
//   - de regel "telt deze spelvorm mee?" staat op twee plekken (de app voor de
//     melding, de server voor de beslissing) en moet LETTERLIJK gelijk zijn;
//   - in de app staat geen schrijfactie meer op partijbladen, de lopende lijst
//     of de uitslagenlijst (alleen nog scores: dat is invoer).
//  Het echte gedrag (starten, afsluiten, annuleren) zit in de servertests
//  (tests/emulator/functions.test.cjs) en de browserproeven.
// ============================================================
const fs = require('fs');
const path = require('path');
const { maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();
const wortel = path.join(__dirname, '..');
const lees = (f) => fs.readFileSync(path.join(wortel, f), 'utf8');

function knipFunctie(bron, naam) {
  const m = bron.match(new RegExp(`^(?:export )?function ${naam}\\([\\s\\S]*?\\n\\}`, 'm'));
  return m ? m[0].replace(/^export /, '') : null;
}

module.exports = (async () => {
  console.log('\n══ TELT DEZE SPELVORM MEE? — APP EN SERVER GELIJK ══\n');
  const app = knipFunctie(lees('js/store.js'), 'spelvormTeltMee');
  const server = knipFunctie(lees('functions/index.js'), 'spelvormTeltMee');
  check('de functie staat in de app', !!app, true);
  check('de functie staat op de server', !!server, true);
  check('app en server zijn letterlijk gelijk', app, server);
  if (app && server) {
    const A = new Function(app + '\nreturn spelvormTeltMee;')();
    const S = new Function(server + '\nreturn spelvormTeltMee;')();
    const gevallen = [
      [{}, 'matchplay'], [{}, undefined], [{}, 'amerikaantje'], [{}, 'highlow'], [{}, 'skins'],
      [{ spelvormenMee: { skins: true } }, 'skins'], [{ spelvormenMee: { amerikaantje: false } }, 'amerikaantje'],
      [{ spelvormenMee: { matchplay: false } }, 'matchplay'], [null, 'wolf'],
    ];
    for (const [cfg, t] of gevallen) {
      check(`${JSON.stringify(cfg)} / ${t}: app = server`, A(cfg, t), S(cfg, t));
    }
    check('matchplay telt altijd, ook als iemand hem uitzet', S({ spelvormenMee: { matchplay: false } }, 'matchplay'), true);
    check('skins telt standaard niet', S({}, 'skins'), false);
  }

  console.log('\n══ DE APP SCHRIJFT GEEN PARTIJGEGEVENS MEER ══\n');
  // Elke schrijfactie in de app (setDoc, updateDoc, deleteDoc, addDoc, batch,
  // transactie) mag niet over partijbladen, de lopende lijst of de
  // uitslagenlijst gaan. Uitzondering: schrijfScore (invoer).
  const schrijf = /\b(setDoc|updateDoc|deleteDoc|addDoc|runTransaction)\s*\(|\b(batch|b|tx)\.(set|update|delete|create)\s*\(/;
  const verboden = /actievePartijen|'uitslagen'|uitslagen:|partijRef\(|'partijen'|UITSLAGEN_COL/;
  // toernooi2.js wordt nergens geladen (kaart §3: "het ongebruikte
  // toernooi2.js"); weghalen uit de repo kan alleen Sierk (CLAUDE.md §5).
  // v6.13.3: knockout.js net zo. Sinds 6.13.1 niet meer in de zip, maar het
  // uitrolscript haalt niets weg, dus op GitHub staat hij nog in de live map
  // (en GitHub test die map). Daarover vielen in run 219 twee controles om.
  const ongeladen = (f) => f === 'toernooi2.js' || f === 'knockout.js';
  const geladen = (lees('index.html') + fs.readdirSync(path.join(wortel, 'js')).filter(f => f.endsWith('.js') && !ongeladen(f))
    .map(f => lees('js/' + f)).join('\n'));
  check('toernooi2.js wordt nergens geladen', /toernooi2/.test(geladen), false);
  const bestanden = fs.readdirSync(path.join(wortel, 'js')).filter(f => f.endsWith('.js') && !ongeladen(f));
  const gevonden = [];
  for (const f of bestanden) {
    const regels = lees('js/' + f).split('\n');
    regels.forEach((r, i) => {
      if (r.trim().startsWith('//')) return;
      if (!schrijf.test(r)) return;
      // de schrijfactie en de regels eromheen (een object over meerdere regels)
      const stuk = regels.slice(i, i + 6).filter(x => !x.trim().startsWith('//')).join('\n');
      if (verboden.test(stuk)) gevonden.push(`${f}:${i + 1}: ${r.trim().slice(0, 90)}`);
    });
  }
  // Bewust toegestaan (stap 4 van de route): scorekaarten ouder dan 30 dagen
  // opruimen. Dat is opruimen van een bijlage, geen partijgegeven.
  const rest = gevonden.filter(g => !/verwijderOudeUitslagen|snap\.forEach\(async d => await deleteDoc\(d\.ref\)\)/.test(g));
  check('geen schrijfactie op partijbladen, lopende lijst of uitslagenlijst', rest, []);
  check('scores schrijven kan nog (schrijfScore)', /export async function schrijfScore/.test(lees('js/scores.js')), true);

  console.log('\n══ v6.8.0: DE APP SCHRIJFT GEEN STAND MEER (ALLEEN HET EIGEN HCP-VELD) ══\n');
  // Elke schrijfactie in de app die over `standen` gaat, mag alleen het veld
  // hcp zetten, met merge. Plek en tellers schrijft alleen de server.
  const standGevonden = [];
  for (const f of bestanden) {
    const regels = lees('js/' + f).split('\n');
    regels.forEach((r, i) => {
      if (r.trim().startsWith('//')) return;
      if (!schrijf.test(r)) return;
      const stuk = regels.slice(Math.max(0, i - 4), i + 3).filter(x => !x.trim().startsWith('//')).join('\n');
      const overStanden = /'standen'|standenRef/.test(stuk);
      if (!overStanden) return;
      const alleenHcp = /setDoc\(standenRef, \{ hcp(: [a-zA-Z]+)? \}, \{ merge: true \}\)/.test(r);
      if (!alleenHcp) standGevonden.push(`${f}:${i + 1}: ${r.trim().slice(0, 90)}`);
    });
  }
  check('geen schrijfactie op standen behalve het eigen hcp-veld', standGevonden, []);

  console.log('\n══ v6.10.0: LADDERBEHEER SCHRIJFT NIET MEER ZELF ══\n');
  // Deze functies gaan sinds 6.10.0 via de server (route stap 4a); in hun
  // eigen code mag geen schrijfactie meer staan.
  const ladderbeheer = [['js/archief.js', 'bevestigNieuwSeizoen'], ['js/archief.js', 'verwijderArchiefSeizoen'],
    ['js/beheer.js', 'maakNieuweLadder'], ['js/beheer.js', 'verschuifLadder'], ['js/beheer.js', 'verwijderLadder'],
    ['js/beheer.js', 'zetBackupTerug'], ['js/ladder.js', '_slaBetaaldOp'],   // v6.16.0: slaSnapshotOp is weg
    ['js/beheer.js', 'seizoenDoorrekenenStap'], ['js/beheer.js', 'openSeizoenDoorrekenen']];   // v6.11.0
  for (const [f, naam] of ladderbeheer) {
    const m = lees(f).match(new RegExp(`^(?:export )?async function ${naam}\\([\\s\\S]*?\\n\\}`, 'm'));
    const lichaam = m ? m[0].split('\n').filter(r => !r.trim().startsWith('//')).join('\n') : null;
    check(`${naam} bestaat`, !!lichaam, true);
    if (lichaam) check(`${naam} schrijft niet zelf`, schrijf.test(lichaam), false);
  }
  check('de snapshot-terugval in de app is weg', /_slaSnapshotClientOp/.test(lees('js/beheer.js')), false);

  console.log('\n══ v6.12.0: SPELERS, ACCOUNTS EN REGISTREREN SCHRIJVEN NIET MEER ZELF ══\n');
  // Route stap 4b. In hun eigen code mag geen schrijfactie meer staan, en de
  // app maakt geen inlogaccounts meer (geen tweede Firebase-verbinding).
  const spelersbeheer = [['js/admin.js', 'verwijderGastProfiel'], ['js/admin.js', 'voegAccountToeAlsSpeler'],
    ['js/admin.js', 'saveNewPlayer'], ['js/admin.js', 'saveEditPlayer'], ['js/admin.js', 'removePlayer'],
    ['js/admin.js', 'saveEditUser'], ['js/admin.js', 'saveNewUser'], ['js/admin.js', 'removeUser'],
    ['js/admin.js', 'slaInitieelWachtwoordOp'], ['js/admin.js', 'kiesUiStijl'],
    ['js/auth.js', 'genereerInviteLink'], ['js/auth.js', 'registreerSpeler']];
  const maakInlog = /createUser|initializeApp|firebase-app\.js/;
  for (const [f, naam] of spelersbeheer) {
    const m = lees(f).match(new RegExp(`^(?:export )?async function ${naam}\\([\\s\\S]*?\\n\\}`, 'm'));
    const lichaam = m ? m[0].split('\n').filter(r => !r.trim().startsWith('//')).join('\n') : null;
    check(`${naam} bestaat`, !!lichaam, true);
    if (lichaam) {
      check(`${naam} schrijft niet zelf`, schrijf.test(lichaam), false);
      check(`${naam} maakt geen inlogaccount`, maakInlog.test(lichaam), false);
    }
  }
  const codeZonderCommentaar = (f) => lees(f).split('\n').filter(r => !r.trim().startsWith('//')).join('\n');
  check('admin.js maakt nergens meer een inlogaccount', /createUser/.test(codeZonderCommentaar('js/admin.js')), false);
  check('auth.js maakt nergens meer een inlogaccount', /createUserWithEmailAndPassword\s*\(/.test(codeZonderCommentaar('js/auth.js')), false);

  console.log('\n══ v6.12.0: INLOGNAAM, HANDICAP, ROLLEN EN STIJLEN — APP EN SERVER GELIJK ══\n');
  const srv = lees('functions/index.js');
  const appEmail = knipFunctie(lees('js/config.js'), 'genereerEmail');
  const srvEmail = knipFunctie(srv, 'genereerEmail');
  check('genereerEmail staat op de server', !!srvEmail, true);
  check('genereerEmail: app en server letterlijk gelijk', appEmail, srvEmail);
  const waarde = (bron, naam) => (bron.match(new RegExp(`const ${naam}\\s*=\\s*([^;]+);`)) || [])[1]?.trim();
  check('EMAIL_SUFFIX gelijk', waarde(srv, 'EMAIL_SUFFIX'), waarde(lees('js/config.js'), 'EMAIL_SUFFIX'));
  check('DEFAULT_HCP gelijk', waarde(srv, 'DEFAULT_HCP'), waarde(lees('js/config.js'), 'DEFAULT_HCP'));
  const lijst = (t) => JSON.parse((t || '[]').replace(/'/g, '"'));
  const stijlNamen = Object.keys(new Function('return ' + waarde(lees('js/admin.js'), 'STIJLNAAM'))());
  check('de stijlen op de server = de stijlen in Beheer', lijst(waarde(srv, 'STIJLEN')), stijlNamen);
  const html = lees('index.html');
  for (const id of ['new-user-rol', 'edit-user-rol', 'edit-player-rol']) {
    const sel = html.match(new RegExp(`id="${id}"[\\s\\S]*?</select>`));
    const opties = sel ? [...sel[0].matchAll(/value="([a-z]+)"/g)].map(m => m[1]) : null;
    check(`rollen in ${id} = rollen op de server`, opties, lijst(waarde(srv, 'ROLLEN')));
  }


  console.log('\n══ v6.13.0: BUITEN HET TOERNOOI SCHRIJFT DE APP ALLEEN NOG EIGEN INVOER ══\n');
  // Route stap 4c. Elke schrijfactie in de app, met de functie waar hij in
  // staat. Toegestaan: de eigen invoer, en de knock-out zolang Sierk daar
  // niet over besloten heeft (hij werkt niet: gemeten 7 dec 2026). Het
  // toernooi is stap 5.
  const schrijfBreed = /\b(setDoc|updateDoc|deleteDoc|addDoc|runTransaction|writeBatch|createUserWithEmailAndPassword|updatePassword|deleteUser)\s*\(|\b(batch|b|tx|wb)\.(set|update|delete|create)\s*\(/;
  // v6.13.1: de knock-out is weg (besluit Sierk 7 dec 2026), dus geen
  // uitzondering meer.
  const toegestaan = new Set(['slaProfielHcpOp', 'slaEersteLoginOp', 'wijzigWachtwoord', 'schrijfScore']);
  const plekken = [];
  for (const f of bestanden.filter(x => x !== 'toernooi.js')) {
    let fn = '?';
    lees('js/' + f).split('\n').forEach((r, i) => {
      const m = r.match(/^(?:export )?(?:async )?function (\w+)|^\s*(?:window\.)?(\w+)\s*=\s*async\s*(?:function)?\s*\(|^(?:export )?const (\w+)\s*=\s*async/);
      if (m) fn = m[1] || m[2] || m[3];
      if (r.trim().startsWith('//') || /^\s*import /.test(r)) return;
      if (schrijfBreed.test(r)) plekken.push({ f, i: i + 1, fn });
    });
  }
  check('buiten het toernooi alleen eigen invoer',
    plekken.filter(x => !toegestaan.has(x.fn)).map(x => `${x.f}:${x.i} (${x.fn})`), []);
  check('de eigen invoer staat er nog (handicap, eerste login, wachtwoord, scores)',
    ['slaProfielHcpOp', 'slaEersteLoginOp', 'wijzigWachtwoord', 'schrijfScore'].every(n => plekken.some(x => x.fn === n)), true);
  // v6.25.0 (route stap 4d): en het toernooi schrijft buiten zijn eigen map
  // alleen gastprofielen, de vlag toernooiSpeler en één regel in het archief.
  // Meer laten de databaseregels niet toe.
  {
    const regels = lees('js/toernooi.js').split('\n');
    const buiten = [];
    let fn = '?';
    regels.forEach((r, i) => {
      const m = r.match(/^(?:export )?(?:async )?function (\w+)/);
      if (m) fn = m[1];
      if (r.trim().startsWith('//') || !schrijfBreed.test(r) || /^\s*import /.test(r)) return;
      const stuk = regels.slice(i, i + 2).join(' ');
      if (/(setDoc|updateDoc|deleteDoc)\(doc\(db, 'toernooien'|addDoc\(TOERNOOIEN_COL|liveDocs\.docs\.map\(d => deleteDoc/.test(stuk)) return;
      if (/createUser\(/.test(r)) return;
      const doel = /'spelers'/.test(stuk) ? 'spelers' : /ARCHIEF_DOC/.test(stuk) ? 'archief' : r.trim().slice(0, 80);
      buiten.push(`${fn}: ${doel}`);
    });
    check('het toernooi schrijft buiten zijn eigen map alleen dit', [...new Set(buiten)].sort(),
      ['bevestigToernooiAfsluiten: archief', 'bevestigToernooiAfsluiten: spelers', 'maakGastAccount: spelers', 'ruimGastloginsOp: spelers']);
    check('het toernooi stuurt geen seizoenen mee naar het archief', /seizoenen:/.test(regels.filter(r => !r.trim().startsWith('//')).join('\n')), false);
  }
  check('de eigen handicap stuurt alleen het veld hcp', /setDoc\(doc\(db, 'spelers', huidigeBruiker\.uid\), \{ hcp: val \}, \{ merge: true \}\)/.test(lees('js/admin.js')), true);
  const weg = [['js/archief.js', 'stuurUitdaging'], ['js/archief.js', 'reageerUitdaging'], ['js/archief.js', 'verwijderUitdaging'],
    ['js/auth.js', 'migratieVasteBanen'], ['js/uitslagen.js', 'verwijderOudeUitslagen']];
  for (const [f, naam] of weg) check(`${naam} is weg uit ${f}`, new RegExp(`function ${naam}\\(`).test(lees(f)), false);
  check('BANEN_DB_MIGRATIE is weg', /BANEN_DB_MIGRATIE\s*=/.test(lees('js/config.js')), false);
  check('ladders/mp wordt niet meer uit ladder/state gemaakt', /setDoc\(mpRef/.test(lees('js/auth.js')), false);
  // v6.13.1: de knock-out is helemaal weg.
  // v6.13.3: niet "bestaat niet meer" — in de repo staat hij nog (zie boven).
  check('niets laadt nog knockout.js', /knockout\.js['"]/.test(geladen + lees('sw.js')), false);
  check('het venster Nieuwe ladder kent geen type meer', /nieuwe-ladder-type|value="knockout"/.test(lees('index.html')), false);
  check('toggleAdminKaart staat in config.js', /export function toggleAdminKaart\(/.test(lees('js/config.js')), true);
  // v6.13.2: eigen invoer tekent de totaalrij en de punten meteen bij, uit
  // dezelfde functies als de volledige kaart (Sierk, 7 dec 2026).
  const rondeBron = lees('js/ronde.js');
  const updateScoreBron = (rondeBron.match(/^async function updateScore\([\s\S]*?\n\}/m) || [''])[0];
  const renderKaartBron = (rondeBron.match(/^function renderScorecard\([\s\S]*?\n\}/m) || [''])[0];
  check('updateScore tekent de totalen bij', /werkScorecardTotalenBij\(\)/.test(updateScoreBron), true);
  check('de kaart maakt puntencel en totaalrij met dezelfde functies',
    [/_puntenCelHtml\(p, holeIdx, _sv\)/.test(renderKaartBron), /_totaalRijInhoud\(p, _sv\)/.test(renderKaartBron)], [true, true]);
  check('het bijtekenen vervangt geen invoervakjes', /scorecard-body'\)\.innerHTML|<input/.test(
    (rondeBron.match(/^function werkScorecardTotalenBij\([\s\S]*?\n\}/m) || ['<input'])[0]), false);
  const srv13 = lees('functions/index.js');
  for (const naam of ['voegBaanToe', 'verwijderBaan', 'ruimOudeScorekaartenOp']) {
    check(`server: ${naam} bestaat`, new RegExp(`exports\\.${naam} = onCall`).test(srv13), true);
  }
  return staat;
})();
