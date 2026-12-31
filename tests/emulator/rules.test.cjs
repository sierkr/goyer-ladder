// ============================================================
//  Laag 2 — Firestore-beveiligingsregels
// ============================================================
//  Elke regel uit firestore.rules wordt hier van twee kanten getoetst: wie het
//  wél mag, en wie het níét mag. Zo kan een beveiligingsgat als het
//  watchPins-lek of de vrij schrijfbare standen niet stilzwijgend terugkomen.
//
//  Draaien:  firebase emulators:exec --only firestore "node tests/emulator/rules.test.cjs"
// ============================================================
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { maakRapport, toonRapport, wachtOpPoort } = require('./helpers.cjs');

const WORTEL = path.join(__dirname, '..', '..');
const R = maakRapport('Firestore-regels');

// Vaste uid's voor de verschillende rollen
const BEHEERDER   = 'uid_beheerder_0000000000';
const COORDINATOR = 'uid_coordinator_00000000';
const SPELER      = 'uid_speler_aaaaaaaaaaaaa';
const SPELER2     = 'uid_speler_bbbbbbbbbbbbb';
const BUITEN      = 'uid_buitenstaander_00000';
const PUNTENBAAS  = 'uid_puntenbeheerder_0000';
const TLEIDER     = 'uid_toernooileider_00000';   // v6.0.0

async function main() {
  await wachtOpPoort(8080);

  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-goyer-regels',
    firestore: {
      rules: fs.readFileSync(path.join(WORTEL, 'firestore.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });

  await testEnv.clearFirestore();

  // ── Testdata klaarzetten (regels tijdelijk uit) ────────────
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc(`spelers/${BEHEERDER}`).set({ naam: 'Bea Beheerder', rol: 'beheerder', hcp: 10 });
    await db.doc(`spelers/${COORDINATOR}`).set({ naam: 'Coen Coordinator', rol: 'coordinator', hcp: 12 });
    await db.doc(`spelers/${SPELER}`).set({ naam: 'Sam Speler', rol: 'speler', hcp: 18 });
    await db.doc(`spelers/${SPELER2}`).set({ naam: 'Sil Speler', rol: 'speler', hcp: 20 });
    await db.doc(`spelers/${BUITEN}`).set({ naam: 'Bas Buiten', rol: 'speler', hcp: 24 });
    await db.doc(`spelers/${PUNTENBAAS}`).set({ naam: 'Piet Punten', rol: 'speler', hcp: 8, puntenBeheerder: true });
    await db.doc(`spelers/${TLEIDER}`).set({ naam: 'Toos Toernooi', rol: 'toernooileider', hcp: 0 });   // v6.0.0
    // v6.0.0: een bestaande toernooigast, om het opruimen te toetsen, en een
    // tweede lopend toernooi (twee tegelijk).
    await db.doc('spelers/gast_oud').set({ naam: 'Gerda Gast', rol: 'speler', toernooiGast: true });
    await db.doc('toernooien/t2').set({ naam: 'Najaar', status: 'actief' });

    await db.doc('ladders/mp').set({ naam: 'MP', spelerIds: [SPELER, SPELER2, COORDINATOR, PUNTENBAAS],
      config: { zonderPartijenOnderaan: false, laagStijg: 4 } });   // v6.6.0
    await db.doc('ladders/mp/instellingenLog/l1').set({ veld: 'laagStijg', van: 3, naar: 4, door: BEHEERDER, op: 1 });
    // v6.6.1 (stap 0): een eigen proefladder met twee lopende partijen, twee
    // uitslagen en een geldige uitnodiging; plus een banenlijst.
    const p1 = { partijId: 'pa', spelers: [{ uid: SPELER, naam: 'Speler' }] };
    const p2 = { partijId: 'pb', spelers: [{ uid: SPELER2, naam: 'Speler2' }] };
    await db.doc('ladders/stap0').set({ naam: 'Stap0', spelerIds: [SPELER, SPELER2],
      actievePartijen: [p1, p2], uitslagen: [{ partijId: 'u1' }, { partijId: 'u2' }] });
    await db.doc('ladders/stap0_weg').set({ naam: 'Weg', spelerIds: [SPELER] });
    await db.doc('ladders/stap0/partijen/pa').set(p1);
    await db.doc('ladders/stap0/partijen/pb').set(p2);
    await db.doc('ladder/invite_stap0').set({ verloopt: Date.now() + 86400000 });
    await db.doc(`ladders/mp/standen/${SPELER}`).set({ rank: 1, partijen: 3, gewonnen: 2, hcp: 18 });
    await db.doc(`ladders/mp/standen/${SPELER2}`).set({ rank: 2, partijen: 3, gewonnen: 1, hcp: 20 });
    await db.doc(`ladders/mp/punten/${SPELER}`).set({ score: 1000000, basisScore: 1000000, activiteitVerschuiving: 0 });
    await db.doc('ladders/mp/partijen/p_test').set({ partijId: 'p_test', spelers: [{ uid: SPELER }] });
    // v5.40.0: een TWEEDE partij, om te toetsen dat een ronde-gast daar niet bij kan.
    await db.doc('ladders/mp/partijen/p_ander').set({ partijId: 'p_ander', spelers: [{ uid: SPELER2 }] });
    await db.doc('ladder/qrGeheim').set({ geheim: 'x'.repeat(64), gemaakt: Date.now() });
    await db.doc(`ladders/mp/partijen/p_test/scores/${SPELER}`).set({ holes: { '0': 4 } });
    await db.doc('ladders/mp/verwerkt/p_test').set({ partijId: 'p_test' });
    await db.doc('ladders/mp/teruggedraaid/p_oud').set({ partijId: 'p_oud' });

    await db.doc('ladder/config').set({ initieelWachtwoord: 'geheim123' });
    await db.doc('ladder/watchPins').set({ abc123hash: { uid: SPELER, expires: Date.now() + 60000 } });
    await db.doc('ladder/watchPinPogingen').set({ fouten: 0, venster: Date.now() });
    await db.doc('ladder/banen').set({ lijst: [] });
    await db.doc('ladder/archief').set({ lijst: [] });
    await db.doc('snapshots/s1').set({ ladderId: 'mp', spelers: [] });
    await db.doc('toernooien/t1').set({ naam: 'Zomer', status: 'actief' });
    // v5.10.0: twee afgeronde toernooien — een met de uitslag nog openbaar,
    // een waarvan de coordinator de link heeft dichtgezet.
    await db.doc('toernooien/t_open').set({ naam: 'Open', status: 'afgerond' });
    await db.doc('toernooien/t_dicht').set({ naam: 'Dicht', status: 'afgerond', publiek: false });
    await db.doc('toernooien/t1/beheer/gastlogin').set({ wachtwoord: 'geheim123' });
    await db.doc('toernooien/t1/live/' + SPELER).set({ dagNr: 1, scores: [4] });
    await db.doc('uitslagen/u1').set({ ladderId: 'mp', datum: '2026-08-01' });
    // v6.7.0 (stap 1b): een afgerond, een geannuleerd en een lopend blad, met
    // scorebladen; en een regel in het logboek.
    await db.doc('ladders/mp/partijen/p_af').set({ partijId: 'p_af', status: 'afgerond', spelers: [{ uid: SPELER }] });
    await db.doc(`ladders/mp/partijen/p_af/scores/${SPELER}`).set({ holes: { '0': 4 } });
    await db.doc('ladders/mp/partijen/p_ann').set({ partijId: 'p_ann', status: 'geannuleerd', spelers: [{ uid: SPELER }] });
    await db.doc('ladders/mp/partijen/p_loopt').set({ partijId: 'p_loopt', status: 'actief', spelers: [{ uid: SPELER }] });
    await db.doc(`ladders/mp/partijen/p_loopt/scores/${SPELER}`).set({ holes: { '0': 4 } });
    await db.doc('ladders/mp/gebeurtenissen/g1').set({ nr: 1, soort: 'partij', op: 1 });
    await db.doc('ladders/mp/narekenen/2026-12-07').set({ aantalVerschillen: 0, op: 1 });   // v6.9.0
  });

  const anon    = testEnv.unauthenticatedContext().firestore();
  const speler  = testEnv.authenticatedContext(SPELER).firestore();
  const speler2 = testEnv.authenticatedContext(SPELER2).firestore();
  const buiten  = testEnv.authenticatedContext(BUITEN).firestore();
  const coord   = testEnv.authenticatedContext(COORDINATOR).firestore();
  const beheer  = testEnv.authenticatedContext(BEHEERDER).firestore();
  const punten  = testEnv.authenticatedContext(PUNTENBAAS).firestore();
  // v5.38.0: dezelfde speler, maar binnengekomen met de toernooi-pincode. De
  // stempel `viaPin` komt van de server (createCustomToken) en zit in het
  // inlogtoken — een client kan hem niet zelf zetten.
  // v6.0.0: met het toernooi erin, zoals wisselToernooiPin het token maakt
  // (createCustomToken(spelerUid, { viaPin: true, toernooiId })).
  const pinSessie = testEnv.authenticatedContext(SPELER, { viaPin: true, toernooiId: 't1' }).firestore();
  const tleider   = testEnv.authenticatedContext(TLEIDER).firestore();   // v6.0.0
  // v5.40.0: een gast die de QR van ronde p_test scande. Uid is het tijdelijke
  // profiel dat de serverfunctie aanmaakt; de stempel draagt het partijnummer.
  const rondeGast = testEnv.authenticatedContext('rondegast_p_test',
    { viaRonde: 'p_test', ladderId: 'mp' }).firestore();

  // ══ watchPins — het lek van v5.0.0 ═════════════════════════
  await R.magNiet('anoniem kan watchPins NIET lezen',
    () => anon.doc('ladder/watchPins').get());
  await R.magNiet('ingelogde speler kan watchPins NIET lezen',
    () => speler.doc('ladder/watchPins').get());
  await R.magNiet('beheerder kan watchPins NIET lezen',
    () => beheer.doc('ladder/watchPins').get());
  await R.magNiet('niemand kan naar watchPins schrijven',
    () => speler.doc('ladder/watchPins').set({ hack: true }));
  await R.magNiet('watchPinPogingen is niet leesbaar',
    () => speler.doc('ladder/watchPinPogingen').get());

  // ══ config — bevat het initiële wachtwoord ═════════════════
  await R.magNiet('speler kan config NIET lezen',
    () => speler.doc('ladder/config').get());
  await R.magNiet('coordinator kan config NIET lezen',
    () => coord.doc('ladder/config').get());
  await R.magWel('beheerder kan config wel lezen',
    () => beheer.doc('ladder/config').get());
  await R.magNiet('speler kan config niet wijzigen',
    () => speler.doc('ladder/config').set({ initieelWachtwoord: 'gehackt' }));
  await R.magNiet('v6.25.0: beheerder wijzigt config via de server (zetClubInstelling)',
    () => beheer.doc('ladder/config').set({ initieelWachtwoord: 'nieuw123' }));

  // ══ standen — de zichtbare ladderpositie ═══════════════════
  await R.magWel('speler kan standen lezen',
    () => speler.doc(`ladders/mp/standen/${SPELER}`).get());
  await R.magWel('speler kan de standen-collectie uitlezen (listener)',
    () => speler.collection('ladders/mp/standen').get());
  await R.magNiet('anoniem kan standen NIET lezen',
    () => anon.doc(`ladders/mp/standen/${SPELER}`).get());
  // LET OP: hier moet een ANDERE waarde staan dan de huidige. Een update die
  // niets verandert levert een lege `affectedKeys()` op, en `hasOnly(['hcp'])`
  // is dan waar — de regel zou de schrijfactie dus toestaan en de test zou
  // ten onrechte slagen. Rang is 1, dus we proberen 5.
  await R.magNiet('speler kan zijn EIGEN rang niet wijzigen',
    () => speler.doc(`ladders/mp/standen/${SPELER}`).update({ rank: 5 }));
  await R.magNiet('speler kan andermans rang niet wijzigen',
    () => speler.doc(`ladders/mp/standen/${SPELER2}`).update({ rank: 99 }));
  await R.magNiet('speler kan geen partijen/gewonnen ophogen',
    () => speler.doc(`ladders/mp/standen/${SPELER}`).update({ gewonnen: 99 }));
  await R.magWel('speler mag wel zijn eigen handicap bijwerken',
    () => speler.doc(`ladders/mp/standen/${SPELER}`).update({ hcp: 17 }));
  await R.magNiet('speler mag niet de handicap van een ander bijwerken',
    () => speler.doc(`ladders/mp/standen/${SPELER2}`).update({ hcp: 5 }));
  await R.magNiet('v6.25.0: coordinator wijzigt standen niet rechtstreeks (wijzigLadderLeden)',
    () => coord.doc(`ladders/mp/standen/${SPELER}`).update({ rank: 1 }));
  await R.magNiet('speler kan geen stand verwijderen',
    () => speler.doc(`ladders/mp/standen/${SPELER2}`).delete());

  // ══ v6.3.0: betaald-vinkje (het tikkie) op het ladderblad ═══
  // Sinds v6.25.0 zet alleen de server het (zetBetaald). Tot dan mocht een
  // gewoon ladderlid het blad wel
  // beschrijven (partij starten), maar niet aan `betaald` komen.
  await R.magNiet('v6.25.0: coordinator zet betaald niet rechtstreeks (zetBetaald)',
    () => coord.doc('ladders/mp').update({ [`betaald.${SPELER2}`]: true }));
  await R.magNiet('speler kan zichzelf NIET op betaald zetten',
    () => speler.doc('ladders/mp').update({ [`betaald.${SPELER}`]: true }));
  await R.magNiet('speler kan het vinkje van een ander NIET weghalen',
    () => speler.doc('ladders/mp').update({ betaald: {} }));
  await R.magNiet('speler kan betaald NIET via set+merge zetten',
    () => speler.doc('ladders/mp').set({ betaald: { [SPELER]: true } }, { merge: true }));
  await R.magNiet('v6.25.0: speler schrijft het ladderblad niet meer (startLadderPartij)',
    () => speler.doc('ladders/mp').update({ actievePartijen: [] }));
  await R.magNiet('v6.25.0: coordinator wist de vinkjes niet rechtstreeks (startNieuwSeizoen)',
    () => coord.doc('ladders/mp').update({ betaald: {} }));

  // ══ v6.6.0: instellingen (`config`) alleen via de server ═══
  // Sierk, 5 dec 2026: een app die al openstond schreef de oude instellingen
  // terug. Nu weigert de database elke instellingswijziging vanuit de app —
  // ook van een oude versie, en ook van coördinator en beheerder. De server
  // (wijzigLadderInstellingen) schrijft met beheerrechten.
  await R.magNiet('v6.6.0: speler kan een instelling NIET wijzigen',
    () => speler.doc('ladders/mp').update({ 'config.zonderPartijenOnderaan': true }));
  await R.magNiet('v6.6.0: speler kan de instellingen NIET overschrijven (set+merge)',
    () => speler.doc('ladders/mp').set({ config: { zonderPartijenOnderaan: true, laagStijg: 4 } }, { merge: true }));
  await R.magNiet('v6.6.0: coordinator kan een instelling NIET rechtstreeks wijzigen',
    () => coord.doc('ladders/mp').update({ 'config.zonderPartijenOnderaan': true }));
  await R.magNiet('v6.6.0: beheerder kan een instelling NIET rechtstreeks wijzigen (alleen via de server)',
    () => beheer.doc('ladders/mp').update({ 'config.laagStijg': 5 }));
  await R.magNiet('v6.6.0: beheerder kan de instellingen NIET wissen',
    () => beheer.doc('ladders/mp').update({ config: {} }));
  await R.magNiet('v6.25.0: ook dezelfde instellingen terugschrijven mag niet meer',
    () => coord.doc('ladders/mp').set({ config: { zonderPartijenOnderaan: false, laagStijg: 4 } }, { merge: true }));
  await R.magNiet('v6.25.0: speler schrijft het blad ook zonder instellingen niet meer',
    () => speler.doc('ladders/mp').update({ actievePartijen: [] }));
  await R.magNiet('v6.25.0: coordinator maakt een nieuwe ladder via de server (maakLadder)',
    () => coord.doc('ladders/nieuw_v660').set({ naam: 'Nieuw', spelerIds: [], config: { laagStijg: 4 } }));
  await R.magWel('v6.6.0: coordinator mag het logboek lezen',
    () => coord.doc('ladders/mp/instellingenLog/l1').get());
  await R.magNiet('v6.6.0: speler mag het logboek NIET lezen',
    () => speler.doc('ladders/mp/instellingenLog/l1').get());
  await R.magNiet('v6.6.0: niemand schrijft in het logboek, ook de beheerder niet',
    () => beheer.doc('ladders/mp/instellingenLog/l2').set({ veld: 'laagStijg', van: 4, naar: 9 }));
  await R.magNiet('v6.6.0: niemand verandert een logregel',
    () => beheer.doc('ladders/mp/instellingenLog/l1').update({ door: 'iemand anders' }));

  // ══ v6.6.1 (stap 0): de gemeten gaten dicht ═══════════════
  // Gemeten 6 dec 2026 met de regels van 6.6.0: een gewone speler mocht het
  // ladderblad verwijderen, anderen uit de ladder halen, de lijsten leegmaken,
  // de partij van een ander verwijderen en de banenlijst wissen.
  {
    const p1 = { partijId: 'pa', spelers: [{ uid: SPELER, naam: 'Speler' }] };
    const p2 = { partijId: 'pb', spelers: [{ uid: SPELER2, naam: 'Speler2' }] };
    const p3 = { partijId: 'pc', spelers: [{ uid: SPELER, naam: 'Speler' }] };
    // Vóór ELKE controle de proefladder, de partijen en de banenlijst opnieuw
    // klaarzetten — anders maskeert een geslaagde vernieling (op de oude
    // regels) de controles erna.
    const herzaai = () => testEnv.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await d.doc('ladders/stap0').set({ naam: 'Stap0', spelerIds: [SPELER, SPELER2],
        actievePartijen: [p1, p2], uitslagen: [{ partijId: 'u1' }, { partijId: 'u2' }] });
      await d.doc('ladders/stap0_weg').set({ naam: 'Weg', spelerIds: [SPELER] });
      await d.doc('ladders/stap0/partijen/pa').set(p1);
      await d.doc('ladders/stap0/partijen/pb').set(p2);
      await d.doc('ladder/banen').set({ lijst: [{ naam: 'De Goyer' }, { naam: 'Loenen' }] });
    });
    const niet = async (naam, fn) => { await herzaai(); await R.magNiet(naam, fn); };
    const wel  = async (naam, fn) => { await herzaai(); await R.magWel(naam, fn); };
    await niet('v6.6.1: speler verwijdert het ladderblad NIET',
      () => speler.doc('ladders/stap0').delete());
    await niet('v6.6.1: speler haalt een ander NIET uit de ladder',
      () => speler.doc('ladders/stap0').update({ spelerIds: [SPELER] }));
    await niet('v6.6.1: speler maakt de uitslagenlijst NIET leeg',
      () => speler.doc('ladders/stap0').update({ uitslagen: [] }));
    await niet('v6.6.1: speler maakt de lopende partijen NIET leeg',
      () => speler.doc('ladders/stap0').update({ actievePartijen: [] }));
    await niet('v6.6.1: speler verwijdert de partij van een ander NIET',
      () => speler.doc('ladders/stap0/partijen/pb').delete());
    await niet('v6.6.1: speler wist de banenlijst NIET',
      () => speler.doc('ladder/banen').set({ lijst: [] }));
    await niet('v6.6.1: speler haalt een uitslag NIET weg',
      () => speler.doc('ladders/stap0').update({ uitslagen: [{ partijId: 'u1' }] }));
    await niet('v6.6.1: speler zet NIET twee uitslagen tegelijk erbij',
      () => speler.doc('ladders/stap0').update({ uitslagen: [{ partijId: 'u4' }, { partijId: 'u3' }, { partijId: 'u1' }, { partijId: 'u2' }] }));
    await niet('v6.6.1: speler wijzigt de naam van de ladder NIET',
      () => speler.doc('ladders/stap0').update({ naam: 'Anders' }));
    await niet('v6.6.1: speler schrijft NIET meer in de uitdagingen',
      () => speler.doc('ladder/uitdagingen').set({ lijst: [] }));
    // v6.25.0 (route stap 4d): de overgang is voorbij. Wat een oude app hier nog
    // zelf schreef, doet nu alleen de server — ook voor de leiding.
    await niet('v6.25.0: speler zet zelf geen partij in de lopende lijst',
      () => speler.doc('ladders/stap0').update({ actievePartijen: [p1, p2, p3] }));
    await niet('v6.25.0: speler werkt de lopende lijst niet bij',
      () => speler.doc('ladders/stap0').update({ actievePartijen: [{ ...p1, baan: 'Loenen' }, p2] }));
    await niet('v6.25.0: speler zet zelf geen uitslag op het ladderblad',
      () => speler.doc('ladders/stap0').update({ uitslagen: [{ partijId: 'u3' }, { partijId: 'u1' }, { partijId: 'u2' }] }));
    await niet('v6.25.0: speler wijzigt zijn eigen partijblad niet',
      () => speler.doc('ladders/stap0/partijen/pa').update({ baan: 'Loenen' }));
    await niet('v6.25.0: speler verwijdert zijn eigen partijblad niet',
      () => speler.doc('ladders/stap0/partijen/pa').delete());
    await niet('v6.25.0: speler maakt geen partijblad',
      () => speler.doc('ladders/stap0/partijen/pc').set(p3));
    await niet('v6.25.0: speler voegt geen baan toe',
      () => speler.doc('ladder/banen').set({ lijst: [{ naam: 'De Goyer' }, { naam: 'Loenen' }, { naam: 'Hilversum' }] }));
    await niet('v6.25.0: met een uitnodiging zet je jezelf niet rechtstreeks in de ladder',
      () => buiten.doc('ladders/stap0').update({ spelerIds: [SPELER, SPELER2, BUITEN] }));
    for (const [wie, wieDb] of [['coördinator', coord], ['beheerder', beheer]]) {
      await niet(`v6.25.0: ${wie} wijzigt het ladderblad niet rechtstreeks`,
        () => wieDb.doc('ladders/stap0').update({ uitslagen: [], actievePartijen: [] }));
      await niet(`v6.25.0: ${wie} maakt geen ladder rechtstreeks`,
        () => wieDb.doc('ladders/stap0_nieuw_' + wie.length).set({ naam: 'Nieuw', spelerIds: [] }));
      await niet(`v6.25.0: ${wie} verwijdert geen ladderblad rechtstreeks`,
        () => wieDb.doc('ladders/stap0_weg').delete());
      await niet(`v6.25.0: ${wie} verwijdert geen partijblad rechtstreeks`,
        () => wieDb.doc('ladders/stap0/partijen/pb').delete());
      await niet(`v6.25.0: ${wie} wijzigt geen stand rechtstreeks`,
        () => wieDb.doc(`ladders/mp/standen/${SPELER}`).update({ rank: 9 }));
      await niet(`v6.25.0: ${wie} maakt geen standregel`,
        () => wieDb.doc(`ladders/mp/standen/nieuw_${wie.length}`).set({ rank: 9, hcp: 10 }));
      await niet(`v6.25.0: ${wie} verwijdert geen standregel`,
        () => wieDb.doc(`ladders/mp/standen/${SPELER2}`).delete());
      for (const d of ['banen', 'ladderVolgorde', 'state', 'users', 'toernooi', 'config', 'invite_nieuw'])
        await niet(`v6.25.0: ${wie} schrijft ladder/${d} niet rechtstreeks`,
          () => wieDb.doc('ladder/' + d).set({ lijst: [], naam: wie }));
      await niet(`v6.25.0: ${wie} verwijdert de uitnodiging niet rechtstreeks`,
        () => wieDb.doc('ladder/invite_stap0').delete());
      await niet(`v6.25.0: ${wie} maakt geen uitslag rechtstreeks`,
        () => wieDb.collection('uitslagen').add({ ladderId: 'mp' }));
      await niet(`v6.25.0: ${wie} maakt geen momentopname rechtstreeks`,
        () => wieDb.collection('snapshots').add({ ladderId: 'mp' }));
      await niet(`v6.25.0: ${wie} verwijdert geen momentopname rechtstreeks`,
        () => wieDb.doc('snapshots/s1').delete());
    }
    await niet('v6.25.0: speler maakt zelf geen standregel',
      () => buiten.doc(`ladders/mp/standen/${BUITEN}`).set({ hcp: 24 }));
    await R.magWel('v6.25.0: speler zet zijn eigen handicap in de stand (merge, alleen hcp)',
      () => speler.doc(`ladders/mp/standen/${SPELER}`).set({ hcp: 17 }, { merge: true }));

    // Het archief: het toernooi zet er één regel bij, meer niet.
    const S = [{ naam: 'Seizoen 2026', ladderId: 'mp' }], T1 = { naam: 'Voorjaar', timestamp: 1 }, T2 = { naam: 'Najaar', timestamp: 2 };
    const archief = (d) => testEnv.withSecurityRulesDisabled(async (ctx) => { await ctx.firestore().doc('ladder/archief').set(d); });
    const zet = (dbx, d, m = { merge: true }) => dbx.doc('ladder/archief').set(d, m);
    const arch = async (soort, naam, fn) => { await archief({ seizoenen: S, toernooien: [T1] }); await R[soort](naam, fn); };
    await arch('magWel', 'v6.25.0 archief: coördinator zet één toernooi erbij', () => zet(coord, { toernooien: [T2, T1] }));
    await arch('magWel', 'v6.25.0 archief: oude app die de seizoenen gelijk meestuurt', () => zet(coord, { seizoenen: S, toernooien: [T2, T1] }, {}));
    await arch('magNiet', 'v6.25.0 archief: een verouderde kopie wist geen seizoen', () => zet(coord, { seizoenen: [], toernooien: [T2, T1] }, {}));
    await arch('magNiet', 'v6.25.0 archief: geen toernooi weghalen', () => zet(coord, { toernooien: [] }));
    await arch('magNiet', 'v6.25.0 archief: geen toernooi vervangen', () => zet(coord, { toernooien: [T2] }));
    await arch('magNiet', 'v6.25.0 archief: geen twee tegelijk', () => zet(coord, { toernooien: [T2, { naam: 'x' }, T1] }));
    await arch('magNiet', 'v6.25.0 archief: verwijderen niet, ook de beheerder niet', () => beheer.doc('ladder/archief').delete());
    await arch('magNiet', 'v6.25.0 archief: een speler niet', () => zet(speler, { toernooien: [T2, T1] }));
    await arch('magNiet', 'v6.25.0 archief: de toernooileider niet', () => zet(tleider, { toernooien: [T2, T1] }));
    await archief({ seizoenen: S });
    await R.magWel('v6.25.0 archief: het eerste toernooi (nog geen lijst)', () => zet(coord, { toernooien: [T1] }));

    // Profielen.
    const gast = { uid: 'gast_vol', naam: 'Karel Gast', email: 'karel.x@y.z', rol: 'speler', hcp: 0, eersteLogin: false,
      toernooiSpeler: true, toernooiNaam: 'Zomer', toernooiGast: true, toernooiCode: 'zomer' };
    await R.magWel('v6.25.0 profiel: het gastprofiel zoals de app het maakt', () => tleider.doc('spelers/gast_vol').set(gast));
    await R.magNiet('v6.25.0 profiel: een gast met puntenBeheerder niet',
      () => tleider.doc('spelers/gast_pb').set({ ...gast, puntenBeheerder: true }));
    await R.magWel('v6.25.0 profiel: beheerder zet na het toernooi de vlag uit',
      () => beheer.doc('spelers/gast_vol').set({ ...gast, toernooiSpeler: false, toernooiNaam: null }));
    await R.magNiet('v6.25.0 profiel: beheerder wijzigt geen rol rechtstreeks', () => beheer.doc(`spelers/${BUITEN}`).update({ rol: 'coordinator' }));
    await R.magNiet('v6.25.0 profiel: beheerder verwijdert geen clublid rechtstreeks', () => beheer.doc(`spelers/${BUITEN}`).delete());
    await R.magNiet('v6.25.0 profiel: eersteLogin zet alleen de server',
      () => buiten.doc(`spelers/${BUITEN}`).update({ hcp: 20, eersteLogin: false }));
  }

  // ══ punten — afgeschermd ═══════════════════════════════════
  await R.magNiet('speler kan punten NIET lezen',
    () => speler.doc(`ladders/mp/punten/${SPELER}`).get());
  await R.magNiet('coordinator kan punten NIET lezen',
    () => coord.doc(`ladders/mp/punten/${SPELER}`).get());
  await R.magWel('puntenbeheerder kan punten wel lezen',
    () => punten.doc(`ladders/mp/punten/${SPELER}`).get());
  await R.magNiet('zelfs de puntenbeheerder kan punten niet schrijven',
    () => punten.doc(`ladders/mp/punten/${SPELER}`).set({ score: 9999999 }));
  await R.magNiet('beheerder kan punten niet schrijven',
    () => beheer.doc(`ladders/mp/punten/${SPELER}`).set({ score: 9999999 }));

  // ══ partijen en scores — het nieuwe datamodel ══════════════
  await R.magWel('ladderlid kan een partij lezen',
    () => speler.doc('ladders/mp/partijen/p_test').get());
  await R.magWel('ladderlid kan scores schrijven (ook van een flightgenoot)',
    () => speler.doc(`ladders/mp/partijen/p_test/scores/${SPELER2}`).set({ holes: { '0': 5 } }));
  await R.magNiet('v6.25.0: ladderlid maakt geen partijblad (startLadderPartij)',
    () => speler.doc('ladders/mp/partijen/p_nieuw').set({ partijId: 'p_nieuw', spelers: [] }));
  await R.magNiet('buitenstaander kan geen scores schrijven',
    () => buiten.doc(`ladders/mp/partijen/p_test/scores/${SPELER}`).set({ holes: { '0': 9 } }));
  await R.magNiet('anoniem kan geen scores lezen',
    () => anon.doc(`ladders/mp/partijen/p_test/scores/${SPELER}`).get());

  // ══ verwerkt / teruggedraaid — alleen de server ════════════
  await R.magWel('speler kan het verwerkt-stempel lezen',
    () => speler.doc('ladders/mp/verwerkt/p_test').get());
  await R.magNiet('niemand kan het verwerkt-stempel schrijven',
    () => coord.doc('ladders/mp/verwerkt/p_test').set({ vervalst: true }));
  await R.magNiet('niemand kan het verwerkt-stempel verwijderen',
    () => beheer.doc('ladders/mp/verwerkt/p_test').delete());
  await R.magWel('coordinator kan teruggedraaide uitslagen inzien',
    () => coord.doc('ladders/mp/teruggedraaid/p_oud').get());
  await R.magNiet('speler kan teruggedraaide uitslagen niet inzien',
    () => speler.doc('ladders/mp/teruggedraaid/p_oud').get());

  // ══ spelers — profielen ════════════════════════════════════
  await R.magWel('ingelogde speler kan profielen lezen',
    () => speler.doc(`spelers/${SPELER2}`).get());
  await R.magNiet('anoniem kan profielen niet lezen',
    () => anon.doc(`spelers/${SPELER}`).get());
  await R.magWel('speler kan zijn eigen handicap aanpassen',
    () => speler.doc(`spelers/${SPELER}`).update({ hcp: 16 }));
  await R.magNiet('speler kan zijn eigen rol niet veranderen',
    () => speler.doc(`spelers/${SPELER}`).update({ rol: 'beheerder' }));
  await R.magNiet('speler kan zichzelf niet tot puntenbeheerder maken',
    () => speler.doc(`spelers/${SPELER}`).update({ puntenBeheerder: true }));
  await R.magNiet('speler kan andermans profiel niet wijzigen',
    () => speler.doc(`spelers/${SPELER2}`).update({ hcp: 1 }));
  await R.magNiet('v6.25.0: beheerder wijzigt de handicap van een ander via de server, niet rechtstreeks',
    () => beheer.doc(`spelers/${SPELER2}`).update({ hcp: 19 }));
  // v6.23.0: tot 6.22.3 mocht een account zonder profiel zijn eigen profiel
  // aanmaken met elke rol — ook beheerder. Profielen maakt de server.
  const nieuw = testEnv.authenticatedContext('uid_nieuw').firestore();
  await R.magNiet('v6.23.0 een nieuw account kan zichzelf GEEN beheerder maken',
    () => nieuw.doc('spelers/uid_nieuw').set({ naam: 'Nep', rol: 'beheerder', hcp: 10 }));
  await R.magNiet('v6.23.0 een nieuw account kan ook geen gewoon profiel aanmaken',
    () => nieuw.doc('spelers/uid_nieuw').set({ naam: 'Nep', rol: 'speler', hcp: 10 }));
  await R.magNiet('v6.23.0 en ook niet als toernooigast',
    () => nieuw.doc('spelers/uid_nieuw').set({ naam: 'Nep', rol: 'speler', hcp: 10, toernooiGast: true }));
  await R.magNiet('v6.25.0: ook de beheerder maakt geen gewoon profiel rechtstreeks (maakSpeler)',
    () => beheer.doc('spelers/uid_door_beheer').set({ naam: 'Bert', rol: 'speler', hcp: 10 }));
  await R.magNiet('speler kan een profiel niet verwijderen',
    () => speler.doc(`spelers/${SPELER2}`).delete());

  // ══ snapshots ══════════════════════════════════════════════
  await R.magNiet('speler kan snapshots NIET lezen (bevat alle spelersdata)',
    () => speler.doc('snapshots/s1').get());
  await R.magWel('coordinator kan snapshots lezen',
    () => coord.doc('snapshots/s1').get());
  await R.magNiet('v6.25.0: speler kan geen snapshot aanmaken',
    () => speler.collection('snapshots').add({ ladderId: 'mp', spelers: [] }));
  await R.magNiet('speler kan een bestaande snapshot niet wijzigen',
    () => speler.doc('snapshots/s1').update({ spelers: [] }));

  // ══ toernooien ═════════════════════════════════════════════
  await R.magWel('toernooi is publiek leesbaar (live meekijken)',
    () => anon.doc('toernooien/t1').get());

  // ── v5.10.0: de uitslaglink dichtzetten ──────────────────
  // De link moet ECHT dicht kunnen, niet alleen in het scherm. Wie hem
  // rechtstreeks opvraagt hoort ook nul te krijgen.
  await R.magWel('afgerond toernooi blijft openbaar zolang het niet is dichtgezet',
    () => anon.doc('toernooien/t_open').get());
  await R.magNiet('dichtgezet toernooi is NIET meer openbaar leesbaar',
    () => anon.doc('toernooien/t_dicht').get());
  await R.magWel('een ingelogd clublid ziet een dichtgezet toernooi wel',
    () => speler.doc('toernooien/t_dicht').get());
  await R.magWel('de coordinator ziet een dichtgezet toernooi ook',
    () => coord.doc('toernooien/t_dicht').get());

  // ── v5.10.0: het gastwachtwoord blijft geheim ────────────
  // Het toernooi zelf is openbaar leesbaar; de onderliggende map mag dat
  // uitdrukkelijk NIET zijn, anders staat het wachtwoord op straat.
  await R.magNiet('gastwachtwoord is niet openbaar leesbaar',
    () => anon.doc('toernooien/t1/beheer/gastlogin').get());
  await R.magNiet('een gewone speler mag het gastwachtwoord niet lezen',
    () => speler.doc('toernooien/t1/beheer/gastlogin').get());
  await R.magWel('de coordinator mag het gastwachtwoord lezen',
    () => coord.doc('toernooien/t1/beheer/gastlogin').get());
  await R.magNiet('een gewone speler mag geen gastwachtwoord zetten',
    () => speler.doc('toernooien/t1/beheer/gastlogin').set({ wachtwoord: 'kaping' }));
  await R.magWel('de coordinator mag het gastwachtwoord zetten',
    () => coord.doc('toernooien/t1/beheer/gastlogin').set({ wachtwoord: 'nieuw123' }));
  await R.magNiet('speler kan een toernooi niet wijzigen',
    () => speler.doc('toernooien/t1').update({ naam: 'gehackt' }));
  await R.magWel('coordinator kan een toernooi wijzigen',
    () => coord.doc('toernooien/t1').update({ naam: 'Zomer 2026' }));
  await R.magWel('speler kan live-scores schrijven (ook voor flightgenoten)',
    () => speler.doc(`toernooien/t1/live/${SPELER2}`).set({ dagNr: 1, scores: [5] }));
  await R.magNiet('anoniem kan geen live-scores schrijven',
    () => anon.doc(`toernooien/t1/live/${SPELER}`).set({ dagNr: 1, scores: [9] }));

  // ══ v5.11.0: de drie scorelagen ════════════════════════════
  // De laag `beheerDagen` zet een hole definitief op slot voor de speler en
  // zijn flight. Wie hem kan schrijven kan dus een uitslag bepalen — daarom is
  // alleen die laag afgeschermd, en de andere twee niet.
  //
  // v5.43.0: de vaste marker is vervallen; elke speler uit de flight mag deze
  // laag schrijven. Deze regels hoefden daarvoor niet te veranderen — ze lieten
  // elke ingelogde speler hem al schrijven, en dat is hier het bewijs.
  await R.magWel('een speler kan de bevestigingslaag van een ander schrijven',
    () => speler.doc(`toernooien/t1/live/${SPELER2}`).set({ markerDagen: { '1': [5] } }, { merge: true }));
  await R.magNiet('speler kan de vastgestelde laag NIET schrijven',
    () => speler.doc(`toernooien/t1/live/${SPELER2}`).set({ beheerDagen: { '1': [3] } }, { merge: true }));
  await R.magNiet('speler kan de vastgestelde laag ook niet in een nieuw document zetten',
    () => speler.doc('toernooien/t1/live/uid_nieuw_cccccccccccc').set({ beheerDagen: { '1': [3] } }));
  await R.magWel('coordinator kan de vastgestelde laag wel schrijven',
    () => coord.doc(`toernooien/t1/live/${SPELER2}`).set({ beheerDagen: { '1': [4] } }, { merge: true }));
  await R.magNiet('speler kan een live-document niet verwijderen',
    () => speler.doc(`toernooien/t1/live/${SPELER2}`).delete());

  // ══ v6.1.0: de handicap die een speler zelf bevestigt ═════════
  // Een flightgenoot mag zijn scores bijhouden, maar NIET zijn handicap zetten.
  const hcp = (playing) => ({ hcpDagen: { '1': { exact: 18.4, playing, op: 1 } } });
  await R.magWel('een speler mag zijn EIGEN handicap van de dag bevestigen',
    () => speler.doc(`toernooien/t1/live/${SPELER}`).set(hcp(21), { merge: true }));
  await R.magNiet('een speler mag de handicap van een flightgenoot NIET zetten',
    () => speler.doc(`toernooien/t1/live/${SPELER2}`).set(hcp(30), { merge: true }));
  await R.magNiet('ook niet in een nieuw document',
    () => speler.doc('toernooien/t1/live/uid_nieuw_dddddddddddd').set(hcp(30)));
  await R.magWel('de wedstrijdleiding mag het wel',
    () => coord.doc(`toernooien/t1/live/${SPELER2}`).set(hcp(20), { merge: true }));
  await R.magWel('scores bijhouden bij een flightgenoot mag nog steeds, ook nu er een handicap in zijn document staat',
    () => speler.doc(`toernooien/t1/live/${SPELER2}`).set({ kaartDagen: { '1': { [SPELER]: [5] } } }, { merge: true }));

  // ══ v5.38.0 — DE TOERNOOI-PINCODE ══════════════════════════
  //  Wie met de pincode binnenkwam heeft zijn EIGEN wachtwoord niet gebruikt:
  //  één getal van vier cijfers, gedeeld met de hele flight, was genoeg. Zo
  //  iemand mag daarom precies één ding — het toernooi bijhouden.
  //
  //  ⚠ Dit is de grendel die dat gedeelde getal draaglijk maakt. In de app
  //  worden de andere tabbladen ook verborgen, maar dat is geen slot: het
  //  houdt niemand tegen die de database rechtstreeks aanroept. Deze proeven
  //  doen dat wél rechtstreeks.
  await R.magWel('pincode-sessie mag het toernooi lezen',
    () => pinSessie.doc('toernooien/t1').get());
  await R.magWel('pincode-sessie mag scores in het toernooi schrijven',
    () => pinSessie.doc(`toernooien/t1/live/${SPELER}`).set({ dagen: { '1': [4] } }, { merge: true }));
  await R.magWel('pincode-sessie mag ook de kaart van zijn flightgenoot bijhouden',
    () => pinSessie.doc(`toernooien/t1/live/${SPELER2}`).set({ markerDagen: { '1': [5] } }, { merge: true }));
  await R.magNiet('pincode-sessie kan de wedstrijdleidingslaag niet schrijven',
    () => pinSessie.doc(`toernooien/t1/live/${SPELER2}`).set({ beheerDagen: { '1': [3] } }, { merge: true }));

  //  En nu de andere kant: alles buiten het toernooi is dicht.
  await R.magNiet('pincode-sessie kan NIET aan de ladder schrijven',
    () => pinSessie.doc('ladders/mp').set({ naam: 'gehackt' }, { merge: true }));
  await R.magNiet('pincode-sessie kan GEEN partij starten of wijzigen',
    () => pinSessie.doc('ladders/mp/partijen/p_test').set({ spelers: [] }, { merge: true }));
  await R.magNiet('pincode-sessie kan GEEN partijscores schrijven',
    () => pinSessie.doc(`ladders/mp/partijen/p_test/scores/${SPELER}`).set({ holes: { '0': 2 } }));
  await R.magNiet('pincode-sessie kan zijn EIGEN handicap niet wijzigen',
    () => pinSessie.doc(`spelers/${SPELER}`).update({ hcp: 1 }));
  await R.magNiet('pincode-sessie kan zijn stand in de ladder niet aanraken',
    () => pinSessie.doc(`ladders/mp/standen/${SPELER}`).update({ hcp: 1 }));
  await R.magNiet('pincode-sessie kan GEEN uitslag aanmaken',
    () => pinSessie.collection('uitslagen').add({ ladderId: 'mp', datum: '2026-09-19' }));
  await R.magNiet('pincode-sessie kan GEEN momentopname maken',
    () => pinSessie.collection('snapshots').add({ ladderId: 'mp', spelers: [] }));
  await R.magNiet('pincode-sessie komt niet bij het geheim van het toernooi',
    () => pinSessie.doc('toernooien/t1/beheer/gastlogin').get());

  //  De gewone speler mag dit allemaal nog steeds — anders is de grendel te
  //  ruim afgesteld en breekt hij de app voor iedereen.
  await R.magNiet('v6.25.0: een gewone speler schrijft niet aan de ladder',
    () => speler.doc('ladders/mp').set({ naam: 'MP' }, { merge: true }));
  await R.magWel('een gewone speler kan nog wel zijn handicap wijzigen',
    () => speler.doc(`spelers/${SPELER}`).update({ hcp: 17 }));

  // ══ v5.40.0 — DE QR-CODE VAN EEN RONDE ═════════════════════
  //  Een gast die een ronde-QR scande mag precies één ding: de scores van díé
  //  ronde bijhouden, van álle spelers — zo wordt er op de baan geteld. Al het
  //  andere is dicht. Zonder deze proeven is die code een sleutel tot de hele
  //  app in plaats van tot één partij.
  await R.magWel('ronde-gast mag de scores van ZIJN partij schrijven',
    () => rondeGast.doc(`ladders/mp/partijen/p_test/scores/${SPELER}`).set({ holes: { '0': 5 } }));
  await R.magWel('ook die van een medespeler in dezelfde partij',
    () => rondeGast.doc(`ladders/mp/partijen/p_test/scores/${SPELER2}`).set({ holes: { '0': 4 } }));
  await R.magWel('en hij mag de partij lezen',
    () => rondeGast.doc('ladders/mp/partijen/p_test').get());
  await R.magWel('en het ladderdocument, anders vindt hij zijn eigen ronde niet',
    () => rondeGast.doc('ladders/mp').get());

  //  En nu alles wat NIET mag.
  await R.magNiet('ronde-gast kan GEEN scores in een andere partij schrijven',
    () => rondeGast.doc(`ladders/mp/partijen/p_ander/scores/${SPELER}`).set({ holes: { '0': 9 } }));
  await R.magNiet('ronde-gast kan de partij zelf niet wijzigen',
    () => rondeGast.doc('ladders/mp/partijen/p_test').set({ status: 'klaar' }, { merge: true }));
  await R.magNiet('ronde-gast kan NIET aan de ladder schrijven',
    () => rondeGast.doc('ladders/mp').set({ naam: 'gehackt' }, { merge: true }));
  await R.magNiet('ronde-gast kan geen stand wijzigen',
    () => rondeGast.doc(`ladders/mp/standen/${SPELER}`).update({ rank: 1 }));
  await R.magNiet('ronde-gast kan geen profiel wijzigen',
    () => rondeGast.doc(`spelers/${SPELER}`).update({ hcp: 1 }));
  await R.magNiet('ronde-gast kan GEEN uitslag aanmaken',
    () => rondeGast.collection('uitslagen').add({ ladderId: 'mp', datum: '2026-09-20' }));
  await R.magNiet('ronde-gast kan geen uitdaging wegschrijven',
    () => rondeGast.doc('ladder/uitdagingen').set({ lijst: [] }));
  await R.magNiet('ronde-gast kan geen baan toevoegen',
    () => rondeGast.doc('ladder/banen').set({ lijst: ['gehackt'] }));

  //  ⚠ En hij hoort niet bij een TOERNOOI te kunnen. Hij is wel "ingelogd", en
  //  die regel stond daar tot v5.40.0 alleen op.
  await R.magNiet('ronde-gast kan GEEN toernooiscores schrijven',
    () => rondeGast.doc(`toernooien/t1/live/${SPELER}`).set({ dagen: { '1': [3] } }, { merge: true }));

  //  Het geheim waaruit alle ronde-sleutels worden uitgerekend is voor niemand.
  await R.magNiet('niemand kan het QR-geheim lezen',
    () => speler.doc('ladder/qrGeheim').get());
  await R.magNiet('ook de beheerder niet',
    () => beheer.doc('ladder/qrGeheim').get());
  await R.magNiet('en niemand kan het overschrijven',
    () => coord.doc('ladder/qrGeheim').set({ geheim: 'van mij' }));

  //  De gewone speler mag dit allemaal nog steeds.
  await R.magWel('een gewone speler kan nog scores in een partij schrijven',
    () => speler.doc(`ladders/mp/partijen/p_test/scores/${SPELER}`).set({ holes: { '0': 4 } }));
  // v6.6.1: deze proef schreef een LEGE lijst weg; dat is nu terecht
  // verboden (het wist banen). Nu echt: één baan erbij.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc('ladder/banen').set({ lijst: [{ naam: 'De Goyer' }] });
  });
  await R.magNiet('v6.25.0: maar geen baan toevoegen (dat doet de server)',
    () => speler.doc('ladder/banen').set({ lijst: [{ naam: 'De Goyer' }, { naam: 'Nieuw' }] }));

  // ══ uitslagen ══════════════════════════════════════════════
  await R.magWel('speler kan uitslagen lezen',
    () => speler.doc('uitslagen/u1').get());
  await R.magNiet('v6.25.0: speler kan geen uitslag aanmaken',
    () => speler.collection('uitslagen').add({ ladderId: 'mp', datum: '2026-08-08' }));
  await R.magNiet('speler kan andermans uitslag niet overschrijven',
    () => speler.doc('uitslagen/u1').update({ datum: 'vervalst' }));
  await R.magNiet('v6.25.0: coordinator corrigeert een uitslag via de server, niet rechtstreeks',
    () => coord.doc('uitslagen/u1').update({ datum: '2026-08-02' }));

  // ══ alles wat niet expliciet is toegestaan ═════════════════
  // ══ v6.0.0 — TOERNOOILEIDER, GASTPROFIELEN, TWEE TOERNOOIEN ══
  //  Ontwerp: ONTWERP-TOERNOOI-APART.md. De toernooileider mag alles met
  //  toernooien en NIETS met de ladder.
  await R.magWel('toernooileider kan een toernooi aanmaken',
    () => tleider.doc('toernooien/t_tl').set({ naam: 'Clubkampioenschap', status: 'actief' }));
  await R.magWel('toernooileider kan een toernooi wijzigen',
    () => tleider.doc('toernooien/t1').set({ naam: 'Zomer!' }, { merge: true }));
  await R.magWel('toernooileider kan de gastlogin lezen en zetten',
    () => tleider.doc('toernooien/t1/beheer/gastlogin').set({ pin: '1234' }, { merge: true }));
  await R.magWel('toernooileider mag als wedstrijdleiding vaststellen (beheerDagen)',
    () => tleider.doc(`toernooien/t1/live/${SPELER}`).set({ beheerDagen: { '1': [4] } }, { merge: true }));
  await R.magNiet('toernooileider kan de ladder NIET wijzigen',
    () => tleider.doc('ladders/mp').set({ naam: 'gehackt' }, { merge: true }));
  await R.magNiet('toernooileider kan standen NIET wijzigen',
    () => tleider.doc(`ladders/mp/standen/${SPELER}`).update({ rank: 9 }));
  await R.magNiet('toernooileider kan het ladder-archief NIET schrijven',
    () => tleider.doc('ladder/archief').set({ lijst: ['x'] }));
  await R.magNiet('toernooileider kan de config NIET lezen',
    () => tleider.doc('ladder/config').get());
  await R.magNiet('toernooileider kan een rol NIET wijzigen',
    () => tleider.doc(`spelers/${SPELER}`).update({ rol: 'beheerder' }));
  await R.magNiet('een gewone speler kan GEEN toernooi aanmaken',
    () => speler.doc('toernooien/t_sp').set({ naam: 'Eigen', status: 'actief' }));

  // Gastprofielen: alleen voor een toernooigast met rol speler.
  await R.magWel('coördinator kan een gastprofiel aanmaken (was de fout van stap 0)',
    () => coord.doc('spelers/gast_c').set({ naam: 'Karel Gast', rol: 'speler', toernooiGast: true }));
  await R.magWel('toernooileider kan een gastprofiel aanmaken',
    () => tleider.doc('spelers/gast_t').set({ naam: 'Bep Gast', rol: 'speler', toernooiGast: true }));
  await R.magNiet('maar GEEN profiel dat geen toernooigast is',
    () => tleider.doc('spelers/nep_lid').set({ naam: 'Nep', rol: 'speler' }));
  await R.magNiet('en GEEN toernooigast met een andere rol',
    () => tleider.doc('spelers/nep_baas').set({ naam: 'Nep', rol: 'beheerder', toernooiGast: true }));
  await R.magNiet('een gewone speler kan GEEN gastprofiel aanmaken',
    () => speler.doc('spelers/gast_s').set({ naam: 'X', rol: 'speler', toernooiGast: true }));
  await R.magWel('toernooileider kan een gastprofiel opruimen',
    () => tleider.doc('spelers/gast_oud').delete());
  await R.magNiet('maar GEEN clublid verwijderen',
    () => tleider.doc(`spelers/${SPELER2}`).delete());

  // Twee toernooien tegelijk: de pincode van t1 werkt niet in t2.
  await R.magWel('pincode van t1 schrijft in t1',
    () => pinSessie.doc(`toernooien/t1/live/${SPELER}`).set({ dagen: { '1': [5] } }, { merge: true }));
  await R.magNiet('pincode van t1 schrijft NIET in t2',
    () => pinSessie.doc(`toernooien/t2/live/${SPELER}`).set({ dagen: { '1': [5] } }, { merge: true }));
  await R.magNiet('een pincode zonder toernooi schrijft nergens',
    () => testEnv.authenticatedContext(SPELER, { viaPin: true }).firestore()
      .doc(`toernooien/t1/live/${SPELER}`).set({ dagen: { '1': [6] } }, { merge: true }));
  await R.magWel('een gewone inlog schrijft in beide (geen pincode)',
    () => speler.doc(`toernooien/t2/live/${SPELER}`).set({ dagen: { '1': [5] } }, { merge: true }));

  // ══ v6.7.0 (route stap 1b): afgesloten partijen staan vast ══
  await R.magWel('v6.7.0: scores in een lopende partij mogen',
    () => speler.doc(`ladders/mp/partijen/p_loopt/scores/${SPELER}`).set({ holes: { '1': 5 } }, { merge: true }));
  await R.magNiet('v6.7.0: scores in een afgeronde partij NIET',
    () => speler.doc(`ladders/mp/partijen/p_af/scores/${SPELER}`).set({ holes: { '1': 5 } }, { merge: true }));
  await R.magNiet('v6.7.0: ook de coördinator niet',
    () => coord.doc(`ladders/mp/partijen/p_af/scores/${SPELER}`).set({ holes: { '1': 5 } }, { merge: true }));
  await R.magNiet('v6.7.0: scores in een geannuleerde partij NIET',
    () => speler.doc(`ladders/mp/partijen/p_ann/scores/${SPELER}`).set({ holes: { '0': 5 } }, { merge: true }));
  await R.magNiet('v6.7.0: een afgerond blad wijzigen NIET (speler van de partij)',
    () => speler.doc('ladders/mp/partijen/p_af').update({ baan: 'x' }));
  await R.magNiet('v6.7.0: een afgerond blad weer op actief zetten NIET',
    () => speler.doc('ladders/mp/partijen/p_af').update({ status: 'actief' }));
  await R.magNiet('v6.7.0: een afgerond blad verwijderen NIET, ook de coördinator niet',
    () => coord.doc('ladders/mp/partijen/p_af').delete());
  await R.magNiet('v6.7.0: een lopend blad op afgerond zetten vanuit de app NIET (dat doet de server)',
    () => speler.doc('ladders/mp/partijen/p_loopt').update({ status: 'afgerond' }));
  await R.magNiet('v6.25.0: een lopend blad bijwerken mag niet meer (overgang voorbij)',
    () => speler.doc('ladders/mp/partijen/p_loopt').update({ baan: 'y' }));
  await R.magNiet('v6.7.0: een nieuw blad dat al afgerond is NIET',
    () => speler.doc('ladders/mp/partijen/p_nep').set({ partijId: 'p_nep', status: 'afgerond', spelers: [{ uid: SPELER }] }));
  await R.magWel('v6.7.0: logboek lezen: de coördinator',
    () => coord.doc('ladders/mp/gebeurtenissen/g1').get());
  await R.magNiet('v6.7.0: logboek lezen: een speler NIET',
    () => speler.doc('ladders/mp/gebeurtenissen/g1').get());
  await R.magNiet('v6.7.0: logboek schrijven: niemand, ook de beheerder niet',
    () => beheer.doc('ladders/mp/gebeurtenissen/g2').set({ nr: 2 }));

  // ══ v6.9.0: verslagen van het narekenen ══
  await R.magWel('v6.9.0: narekenen lezen: de coördinator',
    () => coord.doc('ladders/mp/narekenen/2026-12-07').get());
  await R.magNiet('v6.9.0: narekenen lezen: een speler NIET',
    () => speler.doc('ladders/mp/narekenen/2026-12-07').get());
  await R.magNiet('v6.9.0: narekenen schrijven: niemand, ook de beheerder niet',
    () => beheer.doc('ladders/mp/narekenen/2026-12-08').set({ aantalVerschillen: 0 }));

  await R.magNiet('onbekende collectie is dicht',
    () => speler.doc('geheimen/x').get());
  await R.magNiet('onbekende collectie is niet schrijfbaar',
    () => beheer.doc('geheimen/x').set({ a: 1 }));

  // ══ v6.14.0 (evaluatie 7 dec 2026) ══════════════════════════
  // D: een scoreblad laat alleen 1..20 of leeg toe (gemeten op 6.13.3: "10"
  // intikken zette een 0 bij de tegenstander). J: een uitnodiging leest alleen
  // nog de coördinator; de app controleert de link via de server.
  const scoreRef = `ladders/mp/partijen/p_test/scores/${SPELER}`;
  await R.magWel('v6.14.0 D: score 12 mag', () => speler.doc(scoreRef).set({ holes: { '1': 12 } }, { merge: true }));
  await R.magWel('v6.14.0 D: 20 mag', () => speler.doc(scoreRef).set({ holes: { '2': 20 } }, { merge: true }));
  await R.magWel('v6.14.0 D: een score leegmaken mag', () => speler.doc(scoreRef).set({ holes: { '1': null } }, { merge: true }));
  await R.magNiet('v6.14.0 D: een 0 mag niet', () => speler.doc(scoreRef).set({ holes: { '3': 0 } }, { merge: true }));
  await R.magNiet('v6.14.0 D: 21 mag niet', () => speler.doc(scoreRef).set({ holes: { '3': 21 } }, { merge: true }));
  await R.magNiet('v6.14.0 D: tekst mag niet', () => speler.doc(scoreRef).set({ holes: { '3': 'x' } }, { merge: true }));
  await R.magNiet('v6.14.0 D: een halve slag mag niet', () => speler.doc(scoreRef).set({ holes: { '3': 4.5 } }, { merge: true }));
  await R.magNiet('v6.14.0 D: holes moet een kaart per hole zijn', () => speler.doc(scoreRef).set({ holes: [4, 5] }));
  // Een blad met een oude 0 (van vóór 6.14.0) blijft te gebruiken.
  await testEnv.withSecurityRulesDisabled(async (c) => c.firestore().doc(`ladders/mp/partijen/p_test/scores/${SPELER2}`).set({ holes: { '0': 0 } }));
  await R.magWel('v6.14.0 D: een blad met een oude 0 blijft te gebruiken',
    () => speler.doc(`ladders/mp/partijen/p_test/scores/${SPELER2}`).set({ holes: { '1': 5 } }, { merge: true }));
  await R.magNiet('v6.14.0 D: maar een nieuwe 21 in dat blad niet',
    () => speler.doc(`ladders/mp/partijen/p_test/scores/${SPELER2}`).set({ holes: { '2': 21 } }, { merge: true }));
  await R.magWel('v6.14.0 D: een extra blad (Skins-bonus) houdt tekst',
    () => speler.doc('ladders/mp/partijen/p_test/scores/_b_sandy').set({ holes: { '0': `${SPELER},${SPELER2}` } }, { merge: true }));
  await R.magWel('v6.14.0 D: een extra blad (Wolf) houdt tekst',
    () => speler.doc('ladders/mp/partijen/p_test/scores/_wolf').set({ holes: { '0': 'alleen' } }, { merge: true }));
  // ══ v6.15.0: de kaartcontrole — ieder schrijft alleen zijn eigen kaart ══
  const kaartRef = `ladders/mp/partijen/p_test/scores/${SPELER}`;
  await testEnv.withSecurityRulesDisabled(async (c) => c.firestore().doc(kaartRef).set({ kaarten: { [SPELER2]: { '5': 4 } } }, { merge: true }));
  await R.magWel('v6.15.0: score met de eigen kaart erbij',
    () => speler.doc(kaartRef).set({ holes: { '5': 5 }, kaarten: { [SPELER]: { '5': 5 } } }, { merge: true }));
  await R.magNiet('v6.15.0: de kaart van een ander schrijven mag niet',
    () => speler.doc(kaartRef).set({ holes: { '5': 6 }, kaarten: { [SPELER2]: { '5': 6 } } }, { merge: true }));
  await R.magNiet('v6.15.0: een 0 op de eigen kaart mag niet',
    () => speler.doc(kaartRef).set({ holes: { '6': 4 }, kaarten: { [SPELER]: { '6': 0 } } }, { merge: true }));
  await R.magWel('v6.15.0: een score leegmaken op de eigen kaart mag',
    () => speler.doc(kaartRef).set({ holes: { '5': null }, kaarten: { [SPELER]: { '5': null } } }, { merge: true }));
  await R.magWel('v6.15.0: een extra blad met een kaart (tekst) mag',
    () => speler.doc('ladders/mp/partijen/p_test/scores/_b_sandy').set({ holes: { '1': SPELER }, kaarten: { [SPELER]: { '1': SPELER } } }, { merge: true }));
  await R.magNiet('v6.14.0 J: anoniem leest geen uitnodiging', () => anon.doc('ladder/invite_stap0').get());
  await R.magNiet('v6.14.0 J: een speler leest geen uitnodiging', () => speler.doc('ladder/invite_stap0').get());
  await R.magWel('v6.14.0 J: de coördinator leest de uitnodiging (Beheer)', () => coord.doc('ladder/invite_stap0').get());
  await R.magWel('v6.14.0 J: een speler leest de rest van ladder/ nog', () => speler.doc('ladder/banen').get());

  await testEnv.cleanup();
  return toonRapport(R);
}

main()
  .then(fouten => process.exit(fouten ? 1 : 0))
  .catch(e => { console.error('\n Regelstests konden niet draaien:\n', e); process.exit(1); });
