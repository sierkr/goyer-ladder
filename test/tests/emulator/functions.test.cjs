// ============================================================
//  Laag 3 — Cloud Functions tegen de emulator
// ============================================================
//  Deze tests draaien tegen een echte Firestore en echte functies. Ze dekken
//  precies de fouten die in v5.0.0 t/m v5.2.1 zijn gevonden: uitslagen die
//  niet werden gecontroleerd, een activiteitscorrectie die opstapelde,
//  snapshots en backups die de punten misten, en beheerhandelingen die
//  collecties lieten slingeren.
//
//  Draaien:
//    firebase emulators:exec --only firestore,auth,functions \
//      "node tests/emulator/functions.test.cjs"
// ============================================================
process.env.FIRESTORE_EMULATOR_HOST      = process.env.FIRESTORE_EMULATOR_HOST      || '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST  = process.env.FIREBASE_AUTH_EMULATOR_HOST  || '127.0.0.1:9099';

// v6.4.0: losse ingangen; firebase-admin 14 kent admin.auth() e.d. niet meer.
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { maakRapport, toonRapport, wachtOpPoort } = require('./helpers.cjs');

const PROJECT  = process.env.GCLOUD_PROJECT || 'demo-goyer';
const REGIO    = 'europe-west1';
const FN_POORT = 5001;
const R = maakRapport('Cloud Functions');

initializeApp({ projectId: PROJECT });
const db = getFirestore();

// ─── Aanroepen van een callable function ─────────────────────
async function roepAan(naam, data, idToken) {
  const url = `http://127.0.0.1:${FN_POORT}/${PROJECT}/${REGIO}/${naam}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    body: JSON.stringify({ data }),
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok || body.error) {
    const e = new Error(body?.error?.message || `status ${resp.status}`);
    e.status = body?.error?.status || resp.status;
    e.details = body?.error?.details;   // v6.6.0: wie/wat bij "intussen gewijzigd"
    throw e;
  }
  return body.result;
}

// ─── Inlogtoken voor een uid (via de auth-emulator) ──────────
async function tokenVoor(uid) {
  const custom = await getAuth().createCustomToken(uid);
  const url = `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  const d = await resp.json();
  if (!d.idToken) throw new Error('Kon geen inlogtoken maken: ' + JSON.stringify(d));
  return d.idToken;
}

const BEHEERDER = 'uid_beheerder_0000000000';
const SPELER_A  = 'uid_speler_a_00000000000';
const SPELER_B  = 'uid_speler_b_00000000000';
const SPELER_C  = 'uid_speler_c_00000000000';
const BUITEN    = 'uid_buiten_000000000000';

const HOLES = Array.from({ length: 18 }, (_, i) => ({ par: 4, si: i + 1 }));

async function wisAlles() {
  for (const pad of ['ladders', 'spelers', 'snapshots', 'toernooien', 'uitslagen', 'ladder']) {
    const snap = await db.collection(pad).get();
    for (const d of snap.docs) await db.recursiveDelete(d.ref);
  }
}

async function zetLadderKlaar({ metScores = false } = {}) {
  await wisAlles();
  await db.doc(`spelers/${BEHEERDER}`).set({ naam: 'Bea', rol: 'beheerder', hcp: 10 });
  await db.doc(`spelers/${SPELER_A}`).set({ naam: 'Anna', rol: 'speler', hcp: 10 });
  await db.doc(`spelers/${SPELER_B}`).set({ naam: 'Bram', rol: 'speler', hcp: 10 });
  await db.doc(`spelers/${SPELER_C}`).set({ naam: 'Cees', rol: 'speler', hcp: 10 });
  await db.doc(`spelers/${BUITEN}`).set({ naam: 'Bas', rol: 'speler', hcp: 10 });

  await db.doc('ladders/mp').set({
    naam: 'MP',
    spelerIds: [SPELER_A, SPELER_B, SPELER_C],
    uitslagen: [],
    config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, inactiviteitAan: false,
              frequentieBonusAan: false, diversiteitsBonusAan: false },
  });
  await db.doc(`ladders/mp/standen/${SPELER_A}`).set({ rank: 1, partijen: 0, gewonnen: 0 });
  await db.doc(`ladders/mp/standen/${SPELER_B}`).set({ rank: 2, partijen: 0, gewonnen: 0 });
  await db.doc(`ladders/mp/standen/${SPELER_C}`).set({ rank: 3, partijen: 0, gewonnen: 0 });

  await db.doc('ladders/mp/partijen/p1').set({
    partijId: 'p1', ladderId: 'mp', holes: HOLES, status: 'actief',
    spelers: [{ uid: SPELER_A, naam: 'Anna', hcp: 10, partijHcp: 10 },
              { uid: SPELER_B, naam: 'Bram', hcp: 10, partijHcp: 10 }],
    matchups: [{ id: 'm1', spelerA: { uid: SPELER_A, naam: 'Anna' },
                 spelerB: { uid: SPELER_B, naam: 'Bram' },
                 hcpOntvanger: SPELER_B, hcpSlagen: 0 }],
  });
  if (metScores) {
    // Anna wint hole 1 overtuigend; verder niets ingevuld.
    await db.doc(`ladders/mp/partijen/p1/scores/${SPELER_A}`).set({ holes: { '0': 3 } });
    await db.doc(`ladders/mp/partijen/p1/scores/${SPELER_B}`).set({ holes: { '0': 5 } });
  }
}

const rang = async (uid) => (await db.doc(`ladders/mp/standen/${uid}`).get()).data()?.rank;
const punt = async (uid) => (await db.doc(`ladders/mp/punten/${uid}`).get()).data();

// ── v6.16.0: oude logboekregels nabootsen ────────────────────
// Terugdraaien, snapshot terugzetten, integriteit herstellen en plek
// verschuiven bestaan niet meer als functie (ze weigeren), maar in echte
// logboeken staan hun regels nog — en narekenen en doorrekenen moeten die
// blijven volgen. Deze helpers schrijven zo'n regel zoals de oude functie
// deed: de standen erna, een regel met de stand, standVersie +1.
async function huidigeStandRijen() {
  return (await db.collection('ladders/mp/standen').get()).docs
    .map(d => ({ uid: d.id, rank: d.data().rank || 0, partijen: d.data().partijen || 0, gewonnen: d.data().gewonnen || 0 }))
    .sort((a, b) => a.rank - b.rank);
}
async function oudeRegel(soort, rijen, alles = {}) {
  const { _blad, ...extra } = alles;
  for (const r of rijen) await db.doc(`ladders/mp/standen/${r.uid}`).set({ rank: r.rank, partijen: r.partijen, gewonnen: r.gewonnen }, { merge: true });
  const l = (await db.doc('ladders/mp').get()).data() || {};
  const nr = (Number(l.standVersie) || 0) + 1;
  await db.collection('ladders/mp/gebeurtenissen').add({ nr, op: Date.now(), soort, door: BEHEERDER,
    stand: rijen.map(r => ({ uid: r.uid, rank: r.rank, partijen: r.partijen, gewonnen: r.gewonnen })), ...extra });
  await db.doc('ladders/mp').update({ standVersie: nr, ...(_blad || {}) });
}
// draaiPartijTerug zoals tot 6.15.3: de stand van vóór de partij terug, het
// stempel naar `teruggedraaid`, de uitslag gemarkeerd.
async function oudTerugdraaien(partijId) {
  const v = (await db.doc(`ladders/mp/verwerkt/${partijId}`).get()).data();
  const nu = Object.fromEntries((await huidigeStandRijen()).map(r => [r.uid, r]));
  Object.entries(v.voorStanden || {}).forEach(([uid, st]) => { nu[uid] = { uid, rank: st.rank, partijen: st.partijen || 0, gewonnen: st.gewonnen || 0 }; });
  const rijen = Object.values(nu).sort((a, b) => a.rank - b.rank);
  await db.doc(`ladders/mp/teruggedraaid/${partijId}`).set({ ...v, teruggedraaidOp: Date.now() });
  await db.doc(`ladders/mp/verwerkt/${partijId}`).delete();
  const l = (await db.doc('ladders/mp').get()).data() || {};
  const uitslagen = (l.uitslagen || []).map(u => u.partijId === partijId ? { ...u, teruggedraaid: true, teltMee: false } : u);
  await oudeRegel('terugdraaien', rijen, { partijId, _blad: { uitslagen } });
}
// herstelLadderSnapshot zoals tot 6.15.3: de spelers van de snapshot 1..N,
// eerst een snapshot "Voor herstel op …".
async function oudSnapshotTerug(snapshotId) {
  const sn = (await db.doc(`snapshots/${snapshotId}`).get()).data();
  await db.collection('snapshots').add({ label: 'Voor herstel op proef', ladderId: 'mp', timestamp: Date.now(), spelers: [] });
  const rijen = [...sn.spelers].sort((a, b) => (a.rank || 9999) - (b.rank || 9999))
    .map((x, i) => ({ uid: x.uid, rank: i + 1, partijen: x.partijen || 0, gewonnen: x.gewonnen || 0 }));
  await oudeRegel('snapshot', rijen, { snapshotId });
}

async function main() {
  await wachtOpPoort(8080);
  await wachtOpPoort(9099);
  await wachtOpPoort(FN_POORT);

  const tokenA   = await tokenVoor(SPELER_A);
  const tokenB   = await tokenVoor(SPELER_B);
  const tokenC   = await tokenVoor(SPELER_C);
  const tokenBui = await tokenVoor(BUITEN);
  const tokenBeh = await tokenVoor(BEHEERDER);

  const matchup = [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_B }];

  // ══ verwerkPartijUitslag — de kern ═════════════════════════
  await zetLadderKlaar();
  await R.magWel('partij afsluiten zonder scores lukt (uitdrukkelijke eis)',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA));
  R.check('winnaar Bram staat nu eerste', await rang(SPELER_B), 1);
  // v5.4.3: verwachting was 2, dat was fout. Met laagZak = 2 zakt de
  // verliezer twee plekken: Anna stond 1e, dus 1 + 2 = 3. Cees schuift
  // daardoor op naar 2. Dit is exact wat de rekenkern voorschrijft (zie
  // tests/partij.test.cjs, 'verliezer zakt laagZak') en wat de Cloud
  // Function ook deed — de test lag ernaast, niet de app.
  R.check('verliezer Anna is twee plekken gezakt', await rang(SPELER_A), 3);
  R.check('Cees is opgeschoven naar de tweede plek', await rang(SPELER_C), 2);

  // v6.5.7 legde de server hier een snapshot "Vóór partij" vast. v6.16.0
  // (route stap 3b): niet meer — de stand vóór de partij staat in het logboek
  // en in het stempel; snapshots zijn niet meer terug te zetten.
  R.check('v6.16.0: geen snapshot meer bij de partij',
    (await db.collection('snapshots').where('ladderId', '==', 'mp').get()).size, 0);

  // Idempotentie: een tweede aanroep (netwerkhapering, dubbele tik) mag de
  // partij niet nog een keer laten meetellen.
  const voorTweede = { b: await rang(SPELER_B), a: await rang(SPELER_A) };
  const tweede = await roepAan('verwerkPartijUitslag',
    { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA);
  R.check('tweede aanroep meldt "al verwerkt"', tweede.alVerwerkt, true);
  R.check('tweede aanroep verschuift de stand niet',
    { b: await rang(SPELER_B), a: await rang(SPELER_A) }, voorTweede);
  R.check('v6.16.0: ook de tweede aanroep maakt geen snapshot',
    (await db.collection('snapshots').where('ladderId', '==', 'mp').get()).size, 0);

  await zetLadderKlaar();
  await R.magNiet('onbekend partijId wordt geweigerd',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'bestaat_niet', matchups: matchup }, tokenA));
  await R.magNiet('partijId ontbreekt wordt geweigerd',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', matchups: matchup }, tokenA));
  await R.magNiet('niet-deelnemer kan de partij niet afsluiten',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenC));
  await R.magNiet('buitenstaander kan de partij niet afsluiten',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenBui));
  await R.magNiet('zonder inloggen kan het niet',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, null));
  await R.magNiet('matchup met een speler die niet meedeed wordt geweigerd',
    () => roepAan('verwerkPartijUitslag',
      { ladderId: 'mp', partijId: 'p1',
        matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_C, winnaarUid: SPELER_A }] }, tokenA));
  await R.magNiet('winnaar die niet in de matchup zat wordt geweigerd',
    () => roepAan('verwerkPartijUitslag',
      { ladderId: 'mp', partijId: 'p1',
        matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_C }] }, tokenA));

  // Scores die de match beslissen moeten kloppen met de opgegeven winnaar
  await zetLadderKlaar({ metScores: true });
  await R.magNiet('winnaar die de scores tegenspreekt wordt geweigerd',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA));
  await R.magWel('winnaar die klopt met de scores wordt geaccepteerd',
    () => roepAan('verwerkPartijUitslag',
      { ladderId: 'mp', partijId: 'p1',
        matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_A }] }, tokenA));

  // ══ v5.12.7 — TWEE SPELERS DIE TEGELIJK BEVESTIGEN ═════════
  //  De controle op "al verwerkt" leest het stempel aan het BEGIN van de
  //  functie en schrijft het pas aan het EIND weg. Daartussen zit al het echte
  //  werk. Bevestigen twee spelers uit dezelfde flight in diezelfde seconde,
  //  dan kwamen ze er allebei doorheen en verschoof de ladder twee keer.
  //  Sinds v5.12.7 gaat het stempel met `create` de deur uit: dat weigert een
  //  bestaand document en laat de hele batch mislukken.
  //
  //  ⚠ GEMETEN OP 13 SEPTEMBER 2026, en het viel anders uit dan gedacht.
  //  Tien rondes tegen de OUDE server, met de responstijden erbij:
  //      ronde 2  VERWERKT@194ms   VERWERKT@160ms
  //      ronde 3  VERWERKT@153ms   VERWERKT@161ms
  //  Beide aanroepen verwerkten de partij dus echt. Tegen de NIEUWE server:
  //      ronde 2  alVerwerkt@255ms VERWERKT@222ms
  //      ronde 3  alVerwerkt@148ms VERWERKT@135ms
  //
  //  Maar de LADDERSTAND was in beide gevallen gelijk: 10 van de 10 rondes
  //  precies een verschuiving. Dat is geen toeval en het betekent niet dat de
  //  fout onschuldig was. De rangen worden als absolute waarde weggeschreven
  //  (`rank: publiekeRank`), niet opgeteld — beide aanroepen lezen dezelfde
  //  begintoestand en schrijven daarna hetzelfde getal. De laatste wint, en dat
  //  is hetzelfde getal.
  //
  //  ⚠ DE SCHADE ZIT DUS NIET IN DE RANG MAAR IN HET ANTWOORD. Kreeg de tweede
  //  speler `alVerwerkt: false`, dan schreef zijn browser er alsnog een
  //  uitslagvermelding bij (js/ronde.js, de v5.7.0-opmerking): een extra
  //  gespeelde partij en een extra ontmoeting, waarmee de frequentie- en
  //  diversiteitsbonus worden opgeblazen.
  //
  //  De controle hieronder die er echt toe doet is daarom "precies een heeft
  //  verwerkt" — die valt op de oude server om. De rangcontroles zijn een
  //  vangnet; die slaagden ook vóór de reparatie.
  await zetLadderKlaar();
  const tegelijk = await Promise.allSettled([
    roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA),
    roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenB),
  ]);
  const gelukt = tegelijk.filter(r => r.status === 'fulfilled');
  R.check('beide gelijktijdige aanroepen geven een net antwoord', gelukt.length, 2);
  // ↓ DIT is de controle met tanden: op de oude server meldden er twee VERWERKT.
  R.check('precies één ervan heeft de partij echt verwerkt',
    gelukt.filter(r => !r.value.alVerwerkt).length, 1);
  R.check('de ander meldt "al verwerkt"',
    gelukt.filter(r => r.value.alVerwerkt === true).length, 1);
  //  Vangnet: de stand hoort te zijn alsof er een keer verschoven is. Bram
  //  stond 2e en wint (hoogStijg 1 -> 1e), Anna stond 1e en zakt twee plekken
  //  (laagZak 2 -> 3e). Zie de uitleg hierboven: dit slaagde ook vóór de
  //  reparatie, want de rangen zijn absolute waarden.
  R.check('winnaar Bram staat eerste, precies één verschuiving', await rang(SPELER_B), 1);
  R.check('verliezer Anna is twee plekken gezakt, niet vier', await rang(SPELER_A), 3);
  R.check('Cees is één plek opgeschoven', await rang(SPELER_C), 2);
  const stempels = await db.collection('ladders/mp/verwerkt').get();
  R.check('er staat precies één verwerkt-stempel', stempels.size, 1);
  R.check('v6.16.0: twee gelijktijdige aanroepen geven geen snapshot',
    (await db.collection('snapshots').where('partijId', '==', 'p1').get()).size, 0);

  // ══ v6.16.0: de vijf oude herstelwegen weigeren ═════════════
  //  Terugdraaien, snapshot terugzetten, integriteit herstellen, plek
  //  verschuiven en de oude seizoensreset zijn vervangen door Seizoen
  //  doorrekenen. Ze bestaan nog als naam (de uitrol loopt anders vast) en
  //  weigeren — ook voor de beheerder — met een leesbare melding.
  {
    await zetLadderKlaar();
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA);
    const voor = [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C)].join(',');
    const sn = await roepAan('maakLadderSnapshot', { ladderId: 'mp', label: 'proef 6.16.0' }, tokenBeh);
    const proeven = [
      ['draaiPartijTerug', { ladderId: 'mp', partijId: 'p1' }],
      ['herstelLadderSnapshot', { ladderId: 'mp', snapshotId: sn.snapshotId }],
      ['herstelLadderStand', { ladderId: 'mp' }],
      ['verschuifLadderPlek', { ladderId: 'mp', uid: SPELER_C, delta: -1 }],
      ['resetLadderSeizoen', { ladderId: 'mp', volgorde: [SPELER_A, SPELER_B, SPELER_C] }],
    ];
    for (const [naam, invoer] of proeven) {
      let fout = null;
      try { await roepAan(naam, invoer, tokenBeh); } catch (e) { fout = e; }
      R.check(`v6.16.0: ${naam} weigert ook de beheerder`, fout?.status, 'FAILED_PRECONDITION');
      R.check(`v6.16.0: ${naam} verwijst naar Seizoen doorrekenen`, /Seizoen doorrekenen/.test(fout?.message || ''), true);
    }
    R.check('v6.16.0: en de stand is niet veranderd',
      [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C)].join(','), voor);
    R.check('v6.16.0: het stempel van de partij staat er nog',
      (await db.doc('ladders/mp/verwerkt/p1').get()).exists, true);
  }

  // ══ Activiteit — mag NIET opstapelen ═══════════════════════
  await zetLadderKlaar();
  await db.doc('ladders/mp').set({
    config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1,
              inactiviteitAan: true, inactiviteitDrempelWeken: 4, inactiviteitModel: 'zacht',
              inactiviteitReferentiedatum: '2020-01-01',
              frequentieBonusAan: false, diversiteitsBonusAan: false },
  }, { merge: true });

  await R.magWel('activiteit handmatig verwerken lukt voor de beheerder',
    () => roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh));
  const naEerste = { a: await rang(SPELER_A), b: await rang(SPELER_B), c: await rang(SPELER_C) };
  const verschuivingA = (await punt(SPELER_A))?.activiteitVerschuiving;

  await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
  const naTweede = { a: await rang(SPELER_A), b: await rang(SPELER_B), c: await rang(SPELER_C) };
  R.check('tweede activiteitsrun verandert niets meer (geen opstapeling)', naTweede, naEerste);
  R.check('de boekhouding blijft gelijk', (await punt(SPELER_A))?.activiteitVerschuiving, verschuivingA);
  await R.magNiet('speler kan de activiteitsrun niet starten',
    () => roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenA));

  // ══ Snapshots — moeten de punten bevatten ══════════════════
  await zetLadderKlaar();
  await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA);
  const snapRes = await roepAan('maakLadderSnapshot', { ladderId: 'mp', label: 'Test' }, tokenBeh);
  R.check('snapshot bevat alle spelers', snapRes.aantal, 3);
  const snapDoc = await db.doc(`snapshots/${snapRes.snapshotId}`).get();
  R.check('snapshot is gemarkeerd als "bevat punten"', snapDoc.data().bevatPunten, true);
  R.check('snapshot bewaart de activiteitsboekhouding',
    typeof snapDoc.data().spelers[0].activiteitVerschuiving, 'number');
  R.check('snapshot bewaart de score', typeof snapDoc.data().spelers[0].score, 'number');

  // v6.16.0: maakLadderSnapshot werkt nog (een oude app-versie stopt anders
  // bij de activiteit en bij een toernooi); terugzetten kan niet meer (zie
  // "de vijf oude herstelwegen weigeren").

  // ══ Backup — moet alles meenemen ═══════════════════════════
  const backup = await roepAan('exporteerBackupExtra', {}, tokenBeh);
  R.check('backup bevat de ladder', Object.keys(backup.ladders).includes('mp'), true);
  R.check('backup bevat punten', Object.keys(backup.ladders.mp.punten).length > 0, true);
  R.check('backup bevat het verwerkt-stempel', Object.keys(backup.ladders.mp.verwerkt).length, 1);
  await R.magNiet('speler kan geen backup maken',
    () => roepAan('exporteerBackupExtra', {}, tokenA));

  await db.recursiveDelete(db.collection('ladders/mp/punten'));
  R.check('punten zijn gewist', (await db.collection('ladders/mp/punten').get()).size, 0);
  await R.magWel('backup terugzetten lukt',
    () => roepAan('importeerBackupExtra', { ladders: backup.ladders }, tokenBeh));
  R.check('punten staan er weer', (await db.collection('ladders/mp/punten').get()).size > 0, true);

  // ══ Seizoensreset — v6.16.0: resetLadderSeizoen weigert (zie hierboven);
  //    een nieuw seizoen gaat via startNieuwSeizoen (verderop getest).

  // ══ Toernooistanden — standen én punten ════════════════════
  await zetLadderKlaar();
  await R.magWel('toernooistanden wegschrijven lukt',
    () => roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: [
      { uid: SPELER_C, rank: 1, partijen: 2, gewonnen: 2 },
      { uid: SPELER_A, rank: 2, partijen: 2, gewonnen: 1 },
      { uid: SPELER_B, rank: 3, partijen: 2, gewonnen: 0 },
    ] }, tokenBeh));
  R.check('toernooiwinnaar staat eerste', await rang(SPELER_C), 1);
  R.check('punten zijn meegeschreven', typeof (await punt(SPELER_C))?.score, 'number');
  R.check('score hoort bij de positie',
    (await punt(SPELER_C)).score > (await punt(SPELER_A)).score, true);

  // ══ Ladder verwijderen ═════════════════════════════════════
  await R.magWel('beheerder kan een ladder volledig verwijderen',
    () => roepAan('verwijderLadderVolledig', { ladderId: 'mp' }, tokenBeh));
  R.check('ladderdocument is weg', (await db.doc('ladders/mp').get()).exists, false);
  R.check('standen zijn mee opgeruimd', (await db.collection('ladders/mp/standen').get()).size, 0);
  R.check('punten zijn mee opgeruimd', (await db.collection('ladders/mp/punten').get()).size, 0);

  // ══ Watch-PIN ══════════════════════════════════════════════
  await zetLadderKlaar();
  const pinRes = await roepAan('maakWatchPin', {}, tokenA);
  R.check('PIN is zes cijfers', /^\d{6}$/.test(pinRes.pin), true);
  const bewaard = (await db.doc('ladder/watchPins').get()).data();
  R.check('de PIN zelf staat NIET in Firestore', JSON.stringify(bewaard).includes(pinRes.pin), false);
  R.check('er staat geen refreshToken in Firestore', JSON.stringify(bewaard).includes('refreshToken'), false);
  await R.magNiet('zonder inloggen kun je geen PIN maken',
    () => roepAan('maakWatchPin', {}, null));

  const wissel = await roepAan('wisselWatchPin', { pin: pinRes.pin }, null);
  R.check('inwisselen geeft een token', typeof wissel.customToken, 'string');
  R.check('inwisselen geeft de juiste speler', wissel.uid, SPELER_A);
  await R.magNiet('dezelfde PIN werkt geen tweede keer',
    () => roepAan('wisselWatchPin', { pin: pinRes.pin }, null));
  await R.magNiet('een verzonnen PIN werkt niet',
    () => roepAan('wisselWatchPin', { pin: '000000' }, null));
  await R.magNiet('een PIN van vier cijfers wordt geweigerd',
    () => roepAan('wisselWatchPin', { pin: '1234' }, null));

  // ══ Wees-account opruimen ══════════════════════════════════
  await R.magNiet('account MET profiel wordt niet verwijderd',
    () => roepAan('verwijderWeesAccount', { targetUid: SPELER_A }, tokenBeh));
  await R.magNiet('speler kan geen accounts opruimen',
    () => roepAan('verwijderWeesAccount', { targetUid: 'uid_zonder_profiel_000' }, tokenA));

  // ══ pasPuntenAan ═══════════════════════════════════════════
  await R.magNiet('gewone speler kan de punten niet aanpassen',
    () => roepAan('pasPuntenAan', { ladderId: 'mp', uid: SPELER_A, score: 9999999 }, tokenA));
  await R.magNiet('zelfs de beheerder niet zonder puntenBeheerder-vlag',
    () => roepAan('pasPuntenAan', { ladderId: 'mp', uid: SPELER_A, score: 9999999 }, tokenBeh));

  // ══ v5.38.0 — DE TOERNOOI-PINCODE ══════════════════════════
  //  Dit IS de inlog van een deelnemer. Gaat hier iets mis, dan staat er
  //  iemand voor een dichte deur op de eerste tee — of staat er juist iemand
  //  binnen die er niet hoort.
  const crypto = require('crypto');
  const afdruk = (pin) => crypto.createHash('sha256').update(String(pin), 'utf8').digest('hex');

  await db.doc('toernooien/t_pin').set({
    naam: 'Pincode Cup', status: 'actief',
    dagen: [{ dagNr: 1, gestart: true, afgerond: false, holes: HOLES, flights: [], scores: {} }],
    spelers: [
      { uid: SPELER_A,  naam: 'Anna', hcp: 10, gast: false },
      { uid: BEHEERDER, naam: 'Bea',  hcp: 10, gast: false },
    ],
  });
  await db.doc('toernooien/t_pin/beheer/gastlogin').set({
    wachtwoord: 'willekeurig-en-lang', code: 'pincodecup', pinHash: afdruk('1234'), pin: '1234',
  });

  await R.magNiet('een pincode van drie cijfers wordt geweigerd',
    () => roepAan('wisselToernooiPin', { toernooiId: 't_pin', spelerUid: SPELER_A, pin: '123' }, null));
  await R.magNiet('zonder naam kom je er niet in',
    () => roepAan('wisselToernooiPin', { toernooiId: 't_pin', spelerUid: '', pin: '1234' }, null));
  await R.magNiet('een naam die niet meedoet komt er niet in',
    () => roepAan('wisselToernooiPin', { toernooiId: 't_pin', spelerUid: BUITEN, pin: '1234' }, null));
  await R.magNiet('een verkeerde pincode komt er niet in',
    () => roepAan('wisselToernooiPin', { toernooiId: 't_pin', spelerUid: SPELER_A, pin: '9999' }, null));

  // ⚠ De belangrijkste van allemaal. Zou dit lukken, dan is dat ene getal dat
  // op de eerste tee wordt rondverteld de sleutel tot het hele beheerscherm.
  await R.magNiet('de WEDSTRIJDLEIDING komt er niet in met de pincode',
    () => roepAan('wisselToernooiPin', { toernooiId: 't_pin', spelerUid: BEHEERDER, pin: '1234' }, null));
  // v6.0.0: ook de toernooileider hoort bij de wedstrijdleiding.
  await db.doc('spelers/uid_tl_pin_000000000000').set({ naam: 'Tim', rol: 'toernooileider', hcp: 0 });
  await db.doc('toernooien/t_pin').set({ spelers: [
    { uid: SPELER_A,  naam: 'Anna', hcp: 10, gast: false },
    { uid: BEHEERDER, naam: 'Bea',  hcp: 10, gast: false },
    { uid: 'uid_tl_pin_000000000000', naam: 'Tim', hcp: 0, gast: false },
  ] }, { merge: true });
  await R.magNiet('ook de TOERNOOILEIDER komt er niet in met de pincode',
    () => roepAan('wisselToernooiPin', { toernooiId: 't_pin', spelerUid: 'uid_tl_pin_000000000000', pin: '1234' }, null));

  // En dan de goede afloop: een deelnemer met de juiste pincode.
  const pinUit = await roepAan('wisselToernooiPin',
    { toernooiId: 't_pin', spelerUid: SPELER_A, pin: '1234' }, null);
  R.check('een deelnemer krijgt een inlogtoken', typeof pinUit?.customToken, 'string');
  R.check('en het gaat om de juiste speler', pinUit?.uid, SPELER_A);
  R.check('met zijn naam erbij', pinUit?.naam, 'Anna');

  // Het token moet de stempel dragen waar firestore.rules op kijkt. Ontbreekt
  // die, dan staat de deelnemer binnen MET alle rechten van een clublid.
  const ontcijferd = JSON.parse(
    Buffer.from(String(pinUit.customToken).split('.')[1], 'base64').toString('utf8'));
  R.check('het token draagt de stempel viaPin', ontcijferd?.claims?.viaPin, true);
  R.check('en weet bij welk toernooi het hoort', ontcijferd?.claims?.toernooiId, 't_pin');

  // Een pincode-sessie mag geen enkele serverfunctie aanroepen.
  const pinCustom = await getAuth().createCustomToken(SPELER_A, { viaPin: true, toernooiId: 't_pin' });
  const pinAanmeld = await fetch(
    'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key',
    { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: pinCustom, returnSecureToken: true }) });
  const pinToken = (await pinAanmeld.json()).idToken;
  await R.magNiet('een pincode-sessie kan GEEN partijuitslag verwerken',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1' }, pinToken));
  await R.magNiet('een pincode-sessie kan GEEN horloge-pincode maken',
    () => roepAan('maakWatchPin', {}, pinToken));
  await R.magNiet('een pincode-sessie kan de eerste login niet voltooien',
    () => roepAan('voltooiEersteLogin', { hcp: 1 }, pinToken));

  // Een toernooi dat niet meer loopt, geeft geen toegang meer.
  await db.doc('toernooien/t_pin').update({ status: 'afgerond' });
  await R.magNiet('een afgesloten toernooi laat niemand meer binnen',
    () => roepAan('wisselToernooiPin', { toernooiId: 't_pin', spelerUid: SPELER_A, pin: '1234' }, null));

  // ══ v5.40.0 — DE QR-CODE VAN EEN RONDE ═════════════════════
  //  Dit is de inlog van een gast op de baan. Gaat het mis, dan staat er
  //  iemand met een telefoon in zijn hand die nergens in komt — of juist
  //  iemand binnen die er niet hoort.
  await zetLadderKlaar();
  await db.doc('ladders/mp').set({
    actievePartijen: [{ partijId: 'p1', ladderId: 'mp', baan: 'De Goyer',
                        spelers: [{ uid: SPELER_A, naam: 'Anna' }] }],
  }, { merge: true });

  const BASIS = 'https://sierkr.github.io/goyer-ladder/';
  await R.magNiet('zonder inlog kun je geen QR laten maken',
    () => roepAan('maakRondeQr', { ladderId: 'mp', partijId: 'p1', basis: BASIS }, null));
  await R.magNiet('een adres dat geen webadres is wordt geweigerd',
    () => roepAan('maakRondeQr', { ladderId: 'mp', partijId: 'p1', basis: 'javascript:alert(1)' }, tokenA));
  await R.magNiet('een partij die niet loopt heeft geen QR',
    () => roepAan('maakRondeQr', { ladderId: 'mp', partijId: 'p_bestaat_niet', basis: BASIS }, tokenA));

  const qr = await roepAan('maakRondeQr', { ladderId: 'mp', partijId: 'p1', basis: BASIS }, tokenA);
  R.check('er komt een tekening terug', (qr?.svg || '').startsWith('<?xml') || (qr?.svg || '').includes('<svg'), true);
  R.check('en een adres dat naar deze ronde wijst', /[?&]r=p1(&|$)/.test(qr?.url || ''), true);
  R.check('met de ladder erbij', /[?&]l=mp(&|$)/.test(qr?.url || ''), true);

  const sleutel = new URL(qr.url).searchParams.get('k');
  R.check('de sleutel is lang genoeg om niet te raden', (sleutel || '').length, 22);

  // ⚠ Twee keer vragen moet DEZELFDE sleutel geven. Anders is de code die je
  // net hebt laten zien ineens niets meer waard zodra iemand anders hem opent.
  const qr2 = await roepAan('maakRondeQr', { ladderId: 'mp', partijId: 'p1', basis: BASIS }, tokenA);
  R.check('twee keer vragen geeft dezelfde sleutel',
    new URL(qr2.url).searchParams.get('k'), sleutel);

  // En de sleutel hoort NERGENS in de database te staan — niet in de partij,
  // niet in het ladderdocument. Daar staan de lopende partijen, en dat
  // document mag elke ingelogde speler lezen.
  const ladderRuw = JSON.stringify((await db.doc('ladders/mp').get()).data() || {});
  R.check('de sleutel staat niet in het ladderdocument', ladderRuw.includes(sleutel), false);

  await R.magNiet('een verzonnen sleutel komt er niet in',
    () => roepAan('wisselRondeSleutel', { ladderId: 'mp', partijId: 'p1', sleutel: 'x'.repeat(22) }, null));
  await R.magNiet('een sleutel van een andere lengte ook niet',
    () => roepAan('wisselRondeSleutel', { ladderId: 'mp', partijId: 'p1', sleutel: 'kort' }, null));
  await R.magNiet('een onvolledige link wordt geweigerd',
    () => roepAan('wisselRondeSleutel', { ladderId: 'mp', partijId: 'p1' }, null));

  const binnen = await roepAan('wisselRondeSleutel',
    { ladderId: 'mp', partijId: 'p1', sleutel }, null);
  R.check('met de juiste sleutel krijg je een inlog', typeof binnen?.customToken, 'string');
  const claims = JSON.parse(
    Buffer.from(String(binnen.customToken).split('.')[1], 'base64').toString('utf8'));
  R.check('het token draagt het partijnummer', claims?.claims?.viaRonde, 'p1');

  // Het tijdelijke profiel moet bestaan (anders gooit de app je er meteen weer
  // uit) én herkenbaar zijn voor het opruimen.
  const gastProfiel = await db.doc('spelers/rondegast_p1').get();
  R.check('er is een tijdelijk gastprofiel', gastProfiel.exists, true);
  R.check('het is herkenbaar als ronde-gast', gastProfiel.data()?.rondeGast, true);
  // ⚠ En het staat in GEEN ENKELE ladder. Daar gaat zoiets mis: een profiel dat
  // in de spelerslijst opduikt en dan in het klassement belandt.
  const ladderNa = (await db.doc('ladders/mp').get()).data() || {};
  R.check('het gastprofiel staat niet in de ladder',
    (ladderNa.spelerIds || []).includes('rondegast_p1'), false);
  const standNa = await db.doc('ladders/mp/standen/rondegast_p1').get();
  R.check('en heeft geen stand', standNa.exists, false);

  // Een ronde-sessie mag geen enkele serverfunctie aanroepen.
  const rondeAanmeld = await fetch(
    'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key',
    { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: binnen.customToken, returnSecureToken: true }) });
  const rondeToken = (await rondeAanmeld.json()).idToken;
  await R.magNiet('een ronde-sessie kan GEEN uitslag indienen',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1' }, rondeToken));
  await R.magNiet('een ronde-sessie kan GEEN nieuwe QR laten maken',
    () => roepAan('maakRondeQr', { ladderId: 'mp', partijId: 'p1', basis: BASIS }, rondeToken));
  await R.magNiet('een ronde-sessie kan GEEN horloge-pincode maken',
    () => roepAan('maakWatchPin', {}, rondeToken));

  // ══ v5.49.0 — DE SPELERSCODE ════════════════════════════════
  //  Sierk: "De speler kiest zijn naam als daar om gevraagd wordt." Alleen
  //  namen uit deze flight, en alleen deze ronde.
  await db.doc('ladders/mp').set({
    actievePartijen: [{ partijId: 'p1', ladderId: 'mp', baan: 'De Goyer',
                        spelers: [{ uid: SPELER_A, naam: 'Anna', hcp: 12 },
                                  { uid: 'flightgenoot', naam: 'Bert', hcp: 20 }] }],
  }, { merge: true });
  const sqr = await roepAan('maakRondeQr',
    { ladderId: 'mp', partijId: 'p1', basis: BASIS, soort: 'speler' }, tokenA);
  R.check('de spelerscode heeft s=1 in het adres', /[?&]s=1(&|$)/.test(sqr?.url || ''), true);
  const spelerSleutel = new URL(sqr.url).searchParams.get('k');
  R.check('de spelerscode heeft een EIGEN sleutel', spelerSleutel !== sleutel, true);
  R.check('even lang als de gastensleutel', (spelerSleutel || '').length, 22);
  R.check('de gastencode heeft geen s=1', /[?&]s=/.test(qr.url), false);

  await R.magNiet('met de GASTENsleutel kun je geen naam kiezen',
    () => roepAan('wisselRondeSleutel',
      { ladderId: 'mp', partijId: 'p1', sleutel, soort: 'speler' }, null));
  await R.magNiet('en met de SPELERSsleutel niet als gast binnen',
    () => roepAan('wisselRondeSleutel',
      { ladderId: 'mp', partijId: 'p1', sleutel: spelerSleutel }, null));

  const keuze = await roepAan('wisselRondeSleutel',
    { ladderId: 'mp', partijId: 'p1', sleutel: spelerSleutel, soort: 'speler' }, null);
  R.check('stap 1 geeft de namen van de flight',
    (keuze?.kies || []).map(k => k.naam).join(','), 'Anna,Bert');
  R.check('en verder niets — geen handicap', JSON.stringify(keuze).includes('hcp'), false);
  R.check('en nog geen inlog', keuze?.customToken, undefined);

  await R.magNiet('een naam van BUITEN de flight wordt geweigerd',
    () => roepAan('wisselRondeSleutel',
      { ladderId: 'mp', partijId: 'p1', sleutel: spelerSleutel, soort: 'speler',
        spelerUid: SPELER_B }, null));

  const alsAnna = await roepAan('wisselRondeSleutel',
    { ladderId: 'mp', partijId: 'p1', sleutel: spelerSleutel, soort: 'speler',
      spelerUid: SPELER_A }, null);
  R.check('met een naam uit de flight krijg je een inlog', typeof alsAnna?.customToken, 'string');
  const annaClaims = JSON.parse(
    Buffer.from(String(alsAnna.customToken).split('.')[1], 'base64').toString('utf8'));
  // ⚠ NIET haar echte account: dat zou haar rol meenemen, en negen
  // schrijfregels kijken alleen naar de rol. Zie wisselRondeSleutel.
  R.check('het is NIET haar echte account', annaClaims?.uid === SPELER_A, false);
  R.check('maar een tijdelijk account van deze ronde',
    annaClaims?.uid, 'rondespeler_p1_' + SPELER_A);
  R.check('met de stempel van deze ronde', annaClaims?.claims?.viaRonde, 'p1');
  const annaProfiel = await db.doc('spelers/rondespeler_p1_' + SPELER_A).get();
  R.check('het tijdelijke profiel draagt haar naam', annaProfiel.data()?.naam, 'Anna');
  R.check('en wordt opgeruimd als gast', annaProfiel.data()?.rondeGast, true);

  const spelerAanmeld = await fetch(
    'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key',
    { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: alsAnna.customToken, returnSecureToken: true }) });
  const spelerToken = (await spelerAanmeld.json()).idToken;
  await R.magNiet('een spelerscode-sessie kan GEEN uitslag indienen',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1' }, spelerToken));
  await R.magNiet('en GEEN nieuwe QR laten maken',
    () => roepAan('maakRondeQr', { ladderId: 'mp', partijId: 'p1', basis: BASIS, soort: 'speler' }, spelerToken));

  // Is de partij niet meer actief, dan is de code niets meer waard.
  await db.doc('ladders/mp').set({ actievePartijen: [] }, { merge: true });
  await R.magNiet('een afgelopen ronde laat niemand meer binnen',
    () => roepAan('wisselRondeSleutel', { ladderId: 'mp', partijId: 'p1', sleutel }, null));
  await R.magNiet('ook niet met de spelerscode',
    () => roepAan('wisselRondeSleutel',
      { ladderId: 'mp', partijId: 'p1', sleutel: spelerSleutel, soort: 'speler',
        spelerUid: SPELER_A }, null));

  // ══ v6.0.0 — TOERNOOI APART: TOERNOOILEIDER EN DE QR PER TOERNOOI ══
  //  Ontwerp: ONTWERP-TOERNOOI-APART.md.
  const TLEIDER = 'uid_toernooileider_00000';
  await db.doc(`spelers/${TLEIDER}`).set({ naam: 'Toos', rol: 'toernooileider', hcp: 0 });
  const tokenTl = await tokenVoor(TLEIDER);
  await db.doc('toernooien/t_qr').set({ naam: 'QR Cup', status: 'actief', spelers: [] });
  const TBASIS = 'https://sierkr.github.io/goyer-ladder/toernooi/';
  await R.magNiet('een speler kan geen toernooi-QR laten maken',
    () => roepAan('maakToernooiQr', { toernooiId: 't_qr', basis: TBASIS }, tokenA));
  await R.magNiet('zonder inlog ook niet',
    () => roepAan('maakToernooiQr', { toernooiId: 't_qr', basis: TBASIS }, null));
  await R.magNiet('een adres dat geen webadres is wordt geweigerd',
    () => roepAan('maakToernooiQr', { toernooiId: 't_qr', basis: 'javascript:alert(1)' }, tokenTl));
  await R.magNiet('een toernooi dat niet bestaat heeft geen QR',
    () => roepAan('maakToernooiQr', { toernooiId: 't_bestaat_niet', basis: TBASIS }, tokenTl));
  const tqr = await roepAan('maakToernooiQr', { toernooiId: 't_qr', basis: TBASIS }, tokenTl);
  R.check('de toernooileider krijgt een QR', (tqr?.svg || '').includes('<svg'), true);
  R.check('die naar dit toernooi wijst', tqr?.url, TBASIS + '?t=t_qr');
  const tqrBeh = await roepAan('maakToernooiQr', { toernooiId: 't_qr', basis: TBASIS }, tokenBeh);
  R.check('de beheerder ook', tqrBeh?.url, TBASIS + '?t=t_qr');
  // Met een echte regel: bij een lege lijst stopt de functie al vóór de
  // rolcontrole (er verandert dan ook niets) — dan zegt "geweigerd" niets.
  await R.magNiet('een toernooileider kan GEEN ladderpunten verwerken',
    () => roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: [{ uid: SPELER_A, rank: 1 }] }, tokenTl));
  await R.magNiet('v6.16.0: een toernooileider kan GEEN toernooi-uitslag naar de ladder sturen',
    () => roepAan('verwerkToernooiStanden', { ladderId: 'mp', deelnemers: [{ uid: SPELER_A, pt: 1, w: 1 }] }, tokenTl));
  await R.magNiet('wees-account: MET profiel ook voor de toernooileider niet',
    () => roepAan('verwijderWeesAccount', { targetUid: SPELER_A }, tokenTl));
  const weesTl = await roepAan('verwijderWeesAccount', { targetUid: 'uid_bestaat_niet_00000' }, tokenTl);
  R.check('de toernooileider mag een wees-account opruimen', weesTl?.success, true);

  // ══ v5.51.0 — DE NIEUWE SPELVORMEN ══════════════════════════
  //  Een Skins-partij met drie spelers: de eindstand gaat in plekken, en de
  //  server verschuift volgens +2 / 0 / −2. Cees (3e op de ladder) wint.
  await zetLadderKlaar();
  // v6.7.0: of een spelvorm meetelt beslist sinds 6.7.0 de server, uit de
  // ladderinstellingen (Skins en Nassau staan standaard uit). Tot nu riep de
  // app de server alleen aan als het meetelde; deze proef zet ze dus aan.
  await db.doc('ladders/mp').update({ 'config.spelvormenMee': { skins: true, nassau: true } });
  await db.doc('ladders/mp/partijen/psk').set({
    partijId: 'psk', ladderId: 'mp', holes: HOLES, status: 'actief', speltype: 'skins',
    spelers: [{ uid: SPELER_A, naam: 'Anna', hcp: 10, partijHcp: 10 },
              { uid: SPELER_B, naam: 'Bram', hcp: 10, partijHcp: 10 },
              { uid: SPELER_C, naam: 'Cees', hcp: 10, partijHcp: 10 }],
    matchups: [],
  });
  await R.magNiet('een eindstand zonder alle spelers wordt geweigerd',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'psk', eindstand: {
      speltype: 'skins', posities: [{ uid: SPELER_C, positie: 1 }, { uid: SPELER_A, positie: 2 }] } }, tokenA));
  await R.magNiet('een ongeldige eindstand (1-1-2) wordt geweigerd',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'psk', eindstand: {
      speltype: 'skins', posities: [{ uid: SPELER_C, positie: 1 }, { uid: SPELER_A, positie: 1 },
        { uid: SPELER_B, positie: 2 }] } }, tokenA));
  await R.magNiet('dezelfde speler twee keer wordt geweigerd',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'psk', eindstand: {
      speltype: 'skins', posities: [{ uid: SPELER_C, positie: 1 }, { uid: SPELER_C, positie: 2 },
        { uid: SPELER_B, positie: 3 }] } }, tokenA));
  await R.magNiet('Nassau met drie spelers wordt geweigerd',
    () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'psk', eindstand: {
      speltype: 'nassau', posities: [{ uid: SPELER_C, positie: 1 }, { uid: SPELER_A, positie: 2 },
        { uid: SPELER_B, positie: 3 }] } }, tokenA));
  const skins = await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'psk', eindstand: {
    speltype: 'skins', posities: [{ uid: SPELER_C, positie: 1 }, { uid: SPELER_A, positie: 2 },
      { uid: SPELER_B, positie: 3 }] } }, tokenA);
  R.check('skins wordt verwerkt', skins?.success, true);
  // Het antwoord geeft per speler de oude en nieuwe plek (op naam).
  const regelVan = naam => (skins?.spelerRegels || []).find(r => r.naam === naam) || {};
  R.check('Cees (winnaar, +2): van 3 naar 1', [regelVan('Cees').oud, regelVan('Cees').nieuw], [3, 1]);
  R.check('Anna (tweede, 0): van 1 naar 2, door Cees erboven', [regelVan('Anna').oud, regelVan('Anna').nieuw], [1, 2]);
  R.check('Bram (derde, −2): van 2 naar 3, onderaan', [regelVan('Bram').oud, regelVan('Bram').nieuw], [2, 3]);
  const rankVan = async uid => (await db.doc(`ladders/mp/standen/${uid}`).get()).data()?.rank;
  R.check('Cees staat nu bovenaan', await rankVan(SPELER_C), 1);
  const cees = (await db.doc(`ladders/mp/standen/${SPELER_C}`).get()).data() || {};
  R.check('en heeft een gewonnen partij', cees.gewonnen, 1);
  // v6.5.7 kreeg ook een spelvorm (eindstand) een snapshot "Vóór partij";
  // v6.16.0 niet meer (het logboek en het stempel hebben die stand).
  R.check('v6.5.7: skins meldt snapshotGemaakt (voor de app van v6.5.6)', skins?.snapshotGemaakt, true);
  R.check('v6.16.0: skins maakt geen snapshot meer', (await db.collection('snapshots').where('partijId', '==', 'psk').get()).size, 0);

  // ══ v6.2.0: spelers zonder partijen onderaan ═══════════════
  // Sierk, 30 okt 2026: "iedereen met 0 partijen onder de groep die wel
  // gespeeld heeft". Cees (0 partijen) staat bovenaan; na de regel onderaan.
  const zetCeesBovenaan = async (aan, partijenAB) => {
    await db.doc('ladders/mp').update({ 'config.zonderPartijenOnderaan': aan });
    await db.doc(`ladders/mp/standen/${SPELER_C}`).set({ rank: 1, partijen: 0 }, { merge: true });
    await db.doc(`ladders/mp/standen/${SPELER_A}`).set({ rank: 2, partijen: partijenAB }, { merge: true });
    await db.doc(`ladders/mp/standen/${SPELER_B}`).set({ rank: 3, partijen: partijenAB }, { merge: true });
  };
  const volgorde = async () => {
    const r = { A: await rang(SPELER_A), B: await rang(SPELER_B), C: await rang(SPELER_C) };
    return Object.keys(r).sort((x, y) => r[x] - r[y]).join('');
  };

  // 1. Partij verwerken
  await zetLadderKlaar();
  await zetCeesBovenaan(true, 0);
  const pOnder = await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA);
  R.check('onderaan: na de partij staat Cees (0 partijen) onderaan', await volgorde(), 'BAC');
  R.check('onderaan: plekken blijven 1..3 zonder dubbelen',
    [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C)].sort().join(','), '1,2,3');
  R.check('onderaan: het uitslagbericht noemt dezelfde nieuwe plek',
    (pOnder?.changes || []).every(c => typeof c.wNieuw === 'number' && c.wNieuw <= 2 && c.vNieuw <= 2), true);
  // v6.5.7 — het geval van Sierk, 5 dec 2026: nieuw seizoen (iedereen 0
  // partijen), regel aan, eerste partij. Tot 6.15.3 zette de snapshot "Vóór
  // partij" de beginstand terug. v6.16.0: geen snapshot meer; de stand vóór
  // de partij staat in het stempel (en in het logboek), en Seizoen
  // doorrekenen met "telt niet mee" zet hem terug (getest bij SEIZOEN).
  R.check('v6.5.7: server meldt snapshotGemaakt (voor de app van v6.5.6)', pOnder?.snapshotGemaakt, true);
  {
    const st = (await db.doc('ladders/mp/verwerkt/p1').get()).data() || {};
    const vs = st.voorStanden || {};
    R.check('v6.16.0: het stempel draagt de beginstand (Cees, Anna, Bram)',
      [vs[SPELER_C]?.rank, vs[SPELER_A]?.rank, vs[SPELER_B]?.rank], [1, 2, 3]);
    R.check('v6.16.0: met de tellers op 0', [vs[SPELER_A]?.partijen, vs[SPELER_B]?.partijen, vs[SPELER_C]?.partijen], [0, 0, 0]);
  }
  await zetLadderKlaar();
  await zetCeesBovenaan(false, 0);
  await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA);
  // Bram (3) wint van Anna (2) en stijgt naar 1; Cees schuift naar 2, Anna zakt.
  R.check('onderaan UIT: gewone verschuiving, Cees niet onderaan', await volgorde(), 'BCA');

  // 2. Activiteit nu verwerken
  await zetLadderKlaar();
  await zetCeesBovenaan(false, 2);
  await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
  R.check('onderaan UIT: activiteitsrun laat de volgorde staan', await volgorde(), 'CAB');
  await zetCeesBovenaan(true, 2);
  await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
  R.check('onderaan: activiteitsrun zet Cees onderaan, rest in volgorde', await volgorde(), 'ABC');
  await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
  R.check('onderaan: tweede activiteitsrun verandert niets', await volgorde(), 'ABC');

  // 3. Toernooistanden
  await zetLadderKlaar();
  await zetCeesBovenaan(true, 0);
  await roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: [
    { uid: SPELER_C, rank: 1, partijen: 0, gewonnen: 0 },
    { uid: SPELER_B, rank: 2, partijen: 1, gewonnen: 1 },
    { uid: SPELER_A, rank: 3, partijen: 1, gewonnen: 0 },
  ] }, tokenBeh);
  R.check('onderaan: toernooistanden zetten Cees onderaan', await volgorde(), 'BAC');
  R.check('onderaan: score hoort bij de nieuwe plek',
    (await punt(SPELER_B)).score > (await punt(SPELER_C)).score, true);

  // 4. Punten met de hand aanpassen
  await zetLadderKlaar();
  await db.doc(`spelers/${BEHEERDER}`).set({ puntenBeheerder: true }, { merge: true });
  await zetCeesBovenaan(true, 1);
  const pa = await roepAan('pasPuntenAan', { ladderId: 'mp', uid: SPELER_C, score: 999999999 }, tokenBeh);
  R.check('onderaan: ook met de hand bovenaan gezet blijft Cees onder de spelers', await rang(SPELER_C), 3);
  R.check('onderaan: pasPuntenAan meldt de echte plek', pa?.nieuwePositie, 3);

  // ══ v6.4.0: verwijderWeesAccount — een account dat al weg is ═══
  // firebase-admin 14 heeft geen e.errorInfo meer; de foutcode staat in
  // e.code. Met e.errorInfo.code gaf "al weg" hier een interne fout in
  // plaats van { alWeg: true }. Rood op de 6.3.0-code met admin 14.
  const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message }; } };
  await zetLadderKlaar();
  const wees = await getAuth().createUser({ email: 'wees@demo.nl', password: 'wees-wachtwoord-1' });
  const weg1 = await probeer(() => roepAan('verwijderWeesAccount', { targetUid: wees.uid }, tokenBeh));
  R.check('weesaccount wordt verwijderd', weg1?.uid, wees.uid);
  const weg2 = await probeer(() => roepAan('verwijderWeesAccount', { targetUid: wees.uid }, tokenBeh));
  R.check('nog een keer (op uid): "al weg", geen fout', weg2?.alWeg ?? weg2?.fout, true);
  const weg3 = await probeer(() => roepAan('verwijderWeesAccount', { targetEmail: 'bestaat-niet@demo.nl' }, tokenBeh));
  R.check('onbekend e-mailadres: "al weg", geen fout', weg3?.alWeg ?? weg3?.fout, true);
  await R.magNiet('een account mét profiel mag niet weg',
    () => roepAan('verwijderWeesAccount', { targetUid: SPELER_A }, tokenBeh));

  // ══ v6.6.0: wijzigLadderInstellingen ═══════════════════════
  // Sierk, 5 dec 2026: "zonder partijen onderaan" uitgezet, later weer aan —
  // een al open app schreef ALLE (oude) instellingen terug. Nu alleen wat
  // veranderde, gecontroleerd tegen wat het venster liet zien, met logboek.
  {
    const probeerD = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, details: e.details }; } };
    await zetLadderKlaar();
    await db.doc('ladders/mp').update({ 'config.zonderPartijenOnderaan': true });
    const cfg = async () => (await db.doc('ladders/mp').get()).data().config || {};
    const log = async () => (await db.collection('ladders/mp/instellingenLog').get()).docs.map(d => d.data());
    const uit = [{ veld: 'zonderPartijenOnderaan', van: true, naar: false }];
    await R.magNiet('v6.6.0: speler mag de instellingen niet wijzigen',
      () => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: uit }, tokenA));
    await db.doc(`spelers/${SPELER_C}`).update({ rol: 'coordinator' });
    await R.magNiet('v6.6.0: coordinator ook niet (het venster is van de beheerder)',
      () => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: uit }, tokenC));
    await db.doc(`spelers/${SPELER_C}`).update({ rol: 'speler' });
    R.check('v6.6.0: na twee weigeringen staat hij nog aan', (await cfg()).zonderPartijenOnderaan, true);

    const res = await roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: uit }, tokenBeh);
    R.check('v6.6.0: beheerder zet hem uit', (await cfg()).zonderPartijenOnderaan, false);
    R.check('v6.6.0: het antwoord noemt wat er is opgeslagen', res?.opgeslagen, ['zonderPartijenOnderaan']);
    R.check('v6.6.0: de rest van de instellingen is niet aangeraakt', (await cfg()).laagStijg, 4);
    const l1 = await log();
    R.check('v6.6.0: één regel in het logboek', l1.length, 1);
    R.check('v6.6.0: met wie, wat, van en naar',
      [l1[0]?.door, l1[0]?.doorNaam, l1[0]?.veld, l1[0]?.van, l1[0]?.naar], [BEHEERDER, 'Bea', 'zonderPartijenOnderaan', true, false]);

    // Het geval van Sierk: een toestel met het venster van vóór de wijziging
    // (dat nog "aan" liet zien) verandert iets — dat wordt geweigerd, en er
    // wordt NIETS opgeslagen, ook niet het andere veld uit dezelfde aanroep.
    const oud = await probeerD(() => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [
      { veld: 'zonderPartijenOnderaan', van: true, naar: false },
      { veld: 'laagStijg', van: 4, naar: 6 }] }, tokenBeh));
    R.check('v6.6.0: oud venster: geweigerd ("intussen gewijzigd")', oud?.fout, 'FAILED_PRECONDITION');
    R.check('v6.6.0: het antwoord noemt het veld', oud?.details?.conflicten, ['zonderPartijenOnderaan']);
    R.check('v6.6.0: en wie het het laatst veranderde', oud?.details?.door, 'Bea');
    R.check('v6.6.0: niets opgeslagen, ook laagStijg niet', [(await cfg()).zonderPartijenOnderaan, (await cfg()).laagStijg], [false, 4]);
    R.check('v6.6.0: geen extra regel in het logboek', (await log()).length, 1);

    // Rare invoer
    await R.magNiet('v6.6.0: onbekend veld (betaald) geweigerd',
      () => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [{ veld: 'betaald', van: null, naar: true }] }, tokenBeh));
    await R.magNiet('v6.6.0: getal als tekst geweigerd',
      () => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [{ veld: 'laagStijg', van: 4, naar: '6' }] }, tokenBeh));
    await R.magNiet('v6.6.0: lege lijst geweigerd',
      () => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [] }, tokenBeh));
    await R.magNiet('v6.6.0: hetzelfde veld twee keer geweigerd',
      () => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [
        { veld: 'laagStijg', van: 4, naar: 5 }, { veld: 'laagStijg', van: 4, naar: 6 }] }, tokenBeh));

    // Veld dat nog niet in de database stond: van = null.
    await R.magWel('v6.6.0: nieuw veld (stond er niet): van null',
      () => roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [{ veld: 'activiteitPeriode', van: null, naar: 'week' }] }, tokenBeh));
    R.check('v6.6.0: en dat staat er nu', (await cfg()).activiteitPeriode, 'week');

    // Twee beheerders (of toestellen) tegelijk, zelfde veld, zelfde beginstand:
    // precies één lukt.
    const tegelijk2 = await Promise.allSettled([
      roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [{ veld: 'laagStijg', van: 4, naar: 5 }] }, tokenBeh),
      roepAan('wijzigLadderInstellingen', { ladderId: 'mp', wijzigingen: [{ veld: 'laagStijg', van: 4, naar: 7 }] }, tokenBeh),
    ]);
    R.check('v6.6.0: tegelijk hetzelfde veld: precies één lukt', tegelijk2.filter(r => r.status === 'fulfilled').length, 1);
    R.check('v6.6.0: en de waarde is die van de winnaar', [5, 7].includes((await cfg()).laagStijg), true);

    // Reservekopie terugzetten: de instellingen gaan via de server, in hun geheel.
    await roepAan('importeerBackupExtra', { ladders: {}, configs: { mp: { laagStijg: 3, zonderPartijenOnderaan: true } } }, tokenBeh);
    R.check('v6.6.0: reservekopie: instellingen in hun geheel terug',
      await cfg(), { laagStijg: 3, zonderPartijenOnderaan: true });
    const alles = (await log()).filter(r => r.veld === 'alles');
    R.check('v6.6.0: reservekopie: één regel "alles" in het logboek', alles.length, 1);
    await R.magNiet('v6.6.0: speler kan geen instellingen terugzetten via de reservekopie',
      () => roepAan('importeerBackupExtra', { ladders: {}, configs: { mp: { laagStijg: 9 } } }, tokenA));
  }

  // ══ v6.6.2 (stap 1a): het seizoen als vast begrip ═══════════
  {
    await zetLadderKlaar();
    // Een oud-lid met nog een stand op de achtergrond.
    await db.doc(`ladders/mp/standen/${BUITEN}`).set({ rank: 2, partijen: 7, gewonnen: 3 });
    await roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [SPELER_B, SPELER_A, SPELER_C], naam: 'Seizoen 2027' }, tokenBeh);
    const blad = (await db.doc('ladders/mp').get()).data() || {};
    R.check('v6.6.2: nieuw seizoen legt naam en start vast', [blad.seizoen?.naam, typeof blad.seizoen?.start], ['Seizoen 2027', 'number']);
    R.check('v6.6.2: de start is van nu', Math.abs(Date.now() - (blad.seizoen?.start || 0)) < 60000, true);
    R.check('v6.6.2: de stand van het oud-lid is opgeruimd', (await db.doc(`ladders/mp/standen/${BUITEN}`).get()).exists, false);
    R.check('v6.6.2: de leden staan op de nieuwe volgorde', [await rang(SPELER_B), await rang(SPELER_A), await rang(SPELER_C)], [1, 2, 3]);
    await R.magNiet('v6.6.2: een lege beginstand wordt geweigerd (zou alle standen wissen)',
      () => roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [], naam: 'Leeg' }, tokenBeh));
    R.check('v6.6.2: en de standen staan er nog', await rang(SPELER_B), 1);

    // Activiteit: iedereen even lang stil sinds de seizoensstart (10 weken).
    // Een toernooi van een ANDERE ladder (1 week geleden, met Cees) en een
    // MP-toernooi van VÓÓR het seizoen (met Bram) mogen niet meetellen; dan
    // krijgt iedereen dezelfde straf en verschuift niemand.
    const WEEK = 7 * 24 * 3600 * 1000;
    const dag = ts => new Date(ts).toISOString().slice(0, 10);
    await zetLadderKlaar();
    await db.doc('ladders/mp').update({
      seizoen: { naam: 'Proef', start: Date.now() - 10 * WEEK },
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, inactiviteitAan: true,
        inactiviteitDrempelWeken: 3, inactiviteitModel: 'zacht', inactiviteitReferentiedatum: '2020-01-01',
        frequentieBonusAan: false, diversiteitsBonusAan: false },
    });
    await db.doc('toernooien/t_heren').set({ naam: 'Heren', status: 'afgerond', rankingLadderIds: ['heren'],
      dagen: [{ datum: dag(Date.now() - WEEK), afgerond: true, flights: [{ spelers: [{ uid: SPELER_C, naam: 'Cees' }] }] }] });
    await db.doc('toernooien/t_oud').set({ naam: 'Oud', status: 'afgerond', rankingLadderIds: ['mp'],
      dagen: [{ datum: dag(Date.now() - 12 * WEEK), afgerond: true, flights: [{ spelers: [{ uid: SPELER_B, naam: 'Bram' }] }] }] });
    const run = await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
    R.check('v6.6.2: toernooi van een andere ladder en van vóór het seizoen tellen niet: niemand verschuift',
      (run?.verschoven || []).map(v => v.naam), []);
    R.check('v6.6.2: de stand is ongewijzigd (Anna, Bram, Cees)', [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C)], [1, 2, 3]);
    await db.doc('toernooien/t_heren').delete(); await db.doc('toernooien/t_oud').delete();
  }

  // ══ v6.6.3: twee partijen tegelijk — geen van beide mag verloren gaan ══
  // Gemeten 6 dec 2026 op 6.6.2: in 8 van 8 rondes wiste de laatste schrijver
  // het effect van de andere partij (beide spelers weer op 0 gespeeld).
  {
    const D = 'uid_speler_d_00000000000';
    let goed = 0;
    for (let ronde = 1; ronde <= 4; ronde++) {
      await zetLadderKlaar();
      await db.doc(`spelers/${D}`).set({ naam: 'Dirk', rol: 'speler', hcp: 10 });
      await db.doc('ladders/mp').update({ spelerIds: [SPELER_A, SPELER_B, SPELER_C, D] });
      await db.doc(`ladders/mp/standen/${D}`).set({ rank: 4, partijen: 0, gewonnen: 0 });
      await db.doc('ladders/mp/partijen/p2').set({ partijId: 'p2', ladderId: 'mp', holes: HOLES, status: 'actief',
        spelers: [{ uid: SPELER_C, naam: 'Cees', hcp: 10, partijHcp: 10 }, { uid: D, naam: 'Dirk', hcp: 10, partijHcp: 10 }],
        matchups: [{ id: 'm1', spelerA: { uid: SPELER_C, naam: 'Cees' }, spelerB: { uid: D, naam: 'Dirk' }, hcpOntvanger: D, hcpSlagen: 0 }] });
      const uit = await Promise.allSettled([
        roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_B }] }, tokenA),
        roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p2', matchups: [{ spelerAUid: SPELER_C, spelerBUid: D, winnaarUid: D }] }, tokenC),
      ]);
      const tel = async u => (await db.doc(`ladders/mp/standen/${u}`).get()).data()?.partijen || 0;
      const t = [await tel(SPELER_A), await tel(SPELER_B), await tel(SPELER_C), await tel(D)];
      const plekken = [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C), await rang(D)].sort().join(',');
      if (uit.every(x => x.status === 'fulfilled') && t.every(x => x === 1) && plekken === '1,2,3,4') goed++;
    }
    R.check('v6.6.3: twee partijen tegelijk — beide geteld, plekken 1..4 (4 rondes)', goed, 4);
  }

  // ══ v6.6.3: elke functie die de stand schrijft, gaat via standVersie ══
  // Alleen dan botsen ze onderling en met partijen (en gaan ze één voor één).
  {
    await zetLadderKlaar();
    await db.doc(`spelers/${BEHEERDER}`).set({ puntenBeheerder: true }, { merge: true });
    const versie = async () => (await db.doc('ladders/mp').get()).data()?.standVersie ?? null;
    const stappen = [];
    const meet = async (naam, fn) => { const v0 = await versie(); await fn(); stappen.push(`${naam}:${(await versie() ?? 0) - (v0 ?? 0)}`); };
    // v6.16.0: terugdraaien, snapshot terugzetten en de oude seizoensreset
    // weigeren; erbij: het toernooi met de uitslag, en doorrekenen.
    await meet('partij', () => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: matchup }, tokenA));
    await meet('punten', () => roepAan('pasPuntenAan', { ladderId: 'mp', uid: SPELER_C, score: 999999999 }, tokenBeh));
    await meet('activiteit', () => roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh));
    await meet('toernooi', () => roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: [
      { uid: SPELER_A, rank: 1, partijen: 0, gewonnen: 0 }, { uid: SPELER_B, rank: 2, partijen: 0, gewonnen: 0 },
      { uid: SPELER_C, rank: 3, partijen: 0, gewonnen: 0 }] }, tokenBeh));
    await meet('toernooi-uitslag', () => roepAan('verwerkToernooiStanden', { ladderId: 'mp', deelnemers: [
      { uid: SPELER_C, pt: 2, w: 2 }, { uid: SPELER_A, pt: 0, w: 1 }] }, tokenBeh));
    await meet('seizoen', () => roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [SPELER_A, SPELER_B, SPELER_C], naam: 'Proef' }, tokenBeh));
    await meet('reservekopie', () => roepAan('importeerBackupExtra', { ladders: {}, standen: { mp: {
      [SPELER_A]: { rank: 2, partijen: 1, gewonnen: 0 }, [SPELER_B]: { rank: 1, partijen: 1, gewonnen: 1 }, [SPELER_C]: { rank: 3, partijen: 0, gewonnen: 0 } } } }, tokenBeh));
    R.check('v6.6.3: elke standwijziging verhoogt standVersie met precies 1', stappen,
      ['partij:1', 'punten:1', 'activiteit:1', 'toernooi:1', 'toernooi-uitslag:1', 'seizoen:1', 'reservekopie:1']);
  }

  // ══ v6.6.3: niet terugdraaien na punten met de hand — v6.16.0: weg,
  //    terugdraaien bestaat niet meer (zie "de vijf oude herstelwegen").

  // ══ v6.7.0 (route stap 1b): de partij via de server ═════════════════
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const blad = async id => (await db.doc(`ladders/mp/partijen/${id}`).get()).data() || null;
    const lijst = async () => (await db.doc('ladders/mp').get()).data() || {};
    const log = async () => (await db.collection('ladders/mp/gebeurtenissen').get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr);
    const nieuwePartij = (id, a, b, extra = {}) => ({
      partijId: id, ladderId: 'mp', baan: 'Proefbaan', holes: HOLES.slice(0, 9), startHole: 1,
      spelers: [{ uid: a.uid, naam: a.naam, hcp: 10, partijHcp: 10 }, { uid: b.uid, naam: b.naam, hcp: 10, partijHcp: 10 }],
      matchups: [{ id: 'm1', spelerA: { uid: a.uid, naam: a.naam }, spelerB: { uid: b.uid, naam: b.naam }, hcpOntvanger: b.uid, hcpSlagen: 0 }],
      speltype: 'matchplay', hcpPct: 75, timestamp: Date.now(), _modalWinnaars: ['A'], ...extra,
    });
    const ANNA = { uid: SPELER_A, naam: 'Anna' }, BRAM = { uid: SPELER_B, naam: 'Bram' }, CEES = { uid: SPELER_C, naam: 'Cees' };

    // ── Starten ──
    await zetLadderKlaar();
    await db.doc('ladders/mp/partijen/p1').delete();
    const st = await roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_start1', ANNA, BRAM) }, tokenA);
    R.check('v6.7.0 start: gelukt', st?.gestart, true);
    const b1 = await blad('p_start1');
    R.check('v6.7.0 start: blad actief, met spelerUids, zonder schermgegevens',
      [b1?.status, b1?.spelerUids, b1?._modalWinnaars, b1?.gestartDoor], ['actief', [SPELER_A, SPELER_B], undefined, SPELER_A]);
    const sc = (await db.collection('ladders/mp/partijen/p_start1/scores').get()).docs.map(d => d.id).sort();
    R.check('v6.7.0 start: een leeg scoreblad per speler', sc, [SPELER_A, SPELER_B].sort());
    R.check('v6.7.0 start: in de lopende lijst', (await lijst()).actievePartijen?.map(x => x.partijId), ['p_start1']);
    R.check('v6.7.0 start: dubbele tik doet niets', (await roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_start1', ANNA, BRAM) }, tokenA))?.alGestart, true);
    R.check('v6.7.0 start: nog steeds één regel', (await lijst()).actievePartijen?.length, 1);
    const bezet = await probeer(() => roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_start2', BRAM, CEES) }, tokenC));
    R.check('v6.7.0 start: Bram zit al in een partij → geweigerd', [bezet?.fout, /Bram zit al in een actieve partij/.test(bezet?.bericht || '')], ['FAILED_PRECONDITION', true]);
    R.check('v6.7.0 start: niet-lid mag niet starten', (await probeer(() => roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_x', CEES, { uid: BUITEN, naam: 'Bas' }) }, tokenBui)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.7.0 start: speler buiten de ladder geweigerd', (await probeer(() => roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_x', CEES, { uid: BUITEN, naam: 'Bas' }) }, tokenC)))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.7.0 start: een gast mag wel', (await roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_gast', CEES, { uid: 'gast_1', naam: 'Gijs' }) }, tokenC))?.gestart, true);

    // ── Wijzigen: scores van wie blijft blijven staan ──
    await db.doc(`ladders/mp/partijen/p_start1/scores/${SPELER_A}`).set({ holes: { '0': 4, '1': 5 } }, { merge: true });
    await db.doc(`ladders/mp/partijen/p_start1/scores/${SPELER_B}`).set({ holes: { '0': 6 } }, { merge: true });
    const r1 = await probeer(() => roepAan('wijzigLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_start1', ANNA, BRAM, { holes: HOLES.slice(0, 1) }) }, tokenC));
    R.check('v6.7.0 wijzigen: wie niet meespeelt mag niet', r1?.fout, 'PERMISSION_DENIED');
    await roepAan('wijzigLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_start1', ANNA, BRAM, { holes: HOLES.slice(0, 1), baan: 'Andere baan' }) }, tokenB);
    const sA = (await db.doc(`ladders/mp/partijen/p_start1/scores/${SPELER_A}`).get()).data()?.holes;
    R.check('v6.7.0 wijzigen: naar 1 hole — hole 1 blijft, hole 2 eraf', sA, { '0': 4 });
    R.check('v6.7.0 wijzigen: blad en lopende lijst bijgewerkt', [(await blad('p_start1'))?.baan, (await lijst()).actievePartijen?.find(x => x.partijId === 'p_start1')?.baan], ['Andere baan', 'Andere baan']);

    // ── Afsluiten: alles in één keer ──
    const versieVoor = (await lijst()).standVersie || 0;
    const af = await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p_start1',
      matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_A }], weergave: { scores: ['1 up'] } }, tokenA);
    R.check('v6.7.0 afsluiten: gelukt', af?.success, true);
    const b2 = await blad('p_start1');
    R.check('v6.7.0 afsluiten: blad bewaard, afgerond, met de uitslag', [b2?.status, b2?.uitslag?.matchupUids], ['afgerond', [{ a: SPELER_A, b: SPELER_B, winnaar: SPELER_A }]]);
    const l2 = await lijst();
    const u2 = (l2.uitslagen || []).find(u => u.partijId === 'p_start1');
    R.check('v6.7.0 afsluiten: uitslag in de lijst, met namen en scoretekst', [u2?.matchups?.[0]?.winnaar, u2?.matchups?.[0]?.score, u2?.spelerUids], ['Anna', '1 up', [SPELER_A, SPELER_B]]);
    R.check('v6.7.0 afsluiten: uit de lopende lijst', (l2.actievePartijen || []).map(x => x.partijId), ['p_gast']);
    const kaart = (await db.doc('uitslagen/p_start1').get()).data();
    R.check('v6.7.0 afsluiten: scorekaart door de server, met de scores van de scorebladen', [kaart?.type, kaart?.ladderId, kaart?.scores?.[SPELER_A]], ['partij', 'mp', [4]]);
    const lg = (await log()).filter(x => x.partijId === 'p_start1');
    R.check('v6.7.0 afsluiten: één regel in het logboek, nummer = standVersie', [lg.length, lg[0]?.soort, lg[0]?.nr, l2.standVersie], [1, 'partij', versieVoor + 1, versieVoor + 1]);
    R.check('v6.7.0 afsluiten: stand verschoven (Anna won)', [await rang(SPELER_A), (await db.doc(`ladders/mp/standen/${SPELER_A}`).get()).data()?.partijen], [1, 1]);
    R.check('v6.7.0 afsluiten: nog een keer → "al verwerkt"', (await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p_start1', matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_A }] }, tokenB))?.alVerwerkt, true);
    R.check('v6.7.0 afsluiten: en de uitslag staat er één keer', ((await lijst()).uitslagen || []).filter(u => u.partijId === 'p_start1').length, 1);
    R.check('v6.7.0 afsluiten: scores op een afgerond blad wijzigen kan niet meer via de server (wijzigen geweigerd)',
      (await probeer(() => roepAan('wijzigLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_start1', ANNA, BRAM) }, tokenA)))?.fout, 'FAILED_PRECONDITION');
    // Een onzinnige scoretekst wordt niet bewaard.
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_tekst', ANNA, BRAM) }, tokenA);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p_tekst', matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_B }], weergave: { scores: ['<script>'] } }, tokenA);
    R.check('v6.7.0 afsluiten: rare scoretekst niet bewaard', ((await lijst()).uitslagen || []).find(u => u.partijId === 'p_tekst')?.matchups?.[0]?.score, undefined);

    // ── Alles overgeslagen: afgesloten zonder standwijziging ──
    const standVoor = [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C)].join(',');
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_leeg', ANNA, BRAM) }, tokenA);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p_leeg', matchups: [] }, tokenA);
    R.check('v6.7.0 leeg: blad afgerond, uit de lopende lijst, stand gelijk',
      [(await blad('p_leeg'))?.status, ((await lijst()).actievePartijen || []).some(x => x.partijId === 'p_leeg'), [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C)].join(',')],
      ['afgerond', false, standVoor]);
    R.check('v6.7.0 leeg: geen stempel', (await db.doc('ladders/mp/verwerkt/p_leeg').get()).exists, false);

    // ── Spelvorm die niet meetelt (Skins, standaard uit) ──
    const skins = nieuwePartij('p_skins', ANNA, BRAM, { speltype: 'skins', matchups: [] });
    skins.spelers.push({ uid: SPELER_C, naam: 'Cees', hcp: 10, partijHcp: 10 });
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p_gast', matchups: [] }, tokenC);   // Cees vrijmaken
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: skins }, tokenA);
    const skAf = await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p_skins',
      eindstand: { speltype: 'skins', posities: [{ uid: SPELER_A, positie: 1 }, { uid: SPELER_B, positie: 2 }, { uid: SPELER_C, positie: 3 }] },
      weergave: { punten: { [SPELER_A]: 5, [SPELER_B]: 3, [SPELER_C]: 1 } } }, tokenA);
    const uSk = ((await lijst()).uitslagen || []).find(u => u.partijId === 'p_skins');
    R.check('v6.7.0 telt niet mee: server beslist, geen standwijziging, geen stempel',
      [skAf?.nietMeegeteld, uSk?.teltMee, uSk?.speltype, (await db.doc('ladders/mp/verwerkt/p_skins').get()).exists, [await rang(SPELER_A), await rang(SPELER_B), await rang(SPELER_C)].join(',')],
      [true, false, 'skins', false, standVoor]);
    R.check('v6.7.0 telt niet mee: scorekaart met de punten', (await db.doc('uitslagen/p_skins').get()).data()?.spelers?.map(x => x.punten), [5, 3, 1]);
    R.check('v6.7.0 telt niet mee: regel in het logboek', (await log()).find(x => x.partijId === 'p_skins')?.teltMee, false);

    // ── Annuleren ──
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_ann', ANNA, BRAM) }, tokenA);
    R.check('v6.7.0 annuleren: wie niet meespeelt mag niet', (await probeer(() => roepAan('annuleerLadderPartij', { ladderId: 'mp', partijId: 'p_ann' }, tokenC)))?.fout, 'PERMISSION_DENIED');
    await roepAan('annuleerLadderPartij', { ladderId: 'mp', partijId: 'p_ann' }, tokenB);
    R.check('v6.7.0 annuleren: blad bewaard als geannuleerd, uit de lopende lijst',
      [(await blad('p_ann'))?.status, ((await lijst()).actievePartijen || []).some(x => x.partijId === 'p_ann')], ['geannuleerd', false]);
    R.check('v6.7.0 annuleren: nog een keer → al geannuleerd', (await roepAan('annuleerLadderPartij', { ladderId: 'mp', partijId: 'p_ann' }, tokenB))?.alGeannuleerd, true);
    R.check('v6.7.0 annuleren: afsluiten daarna geweigerd', (await probeer(() => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p_ann', matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_A }] }, tokenA)))?.fout, 'FAILED_PRECONDITION');
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: nieuwePartij('p_ann2', ANNA, BRAM) }, tokenA);
    await roepAan('annuleerLadderPartij', { ladderId: 'mp', partijId: 'p_ann2' }, tokenBeh);
    R.check('v6.7.0 annuleren: de coördinator mag het ook (Beheer)', (await blad('p_ann2'))?.status, 'geannuleerd');

    // ── Terugdraaien: v6.16.0 weg (corrigeren via Seizoen doorrekenen). ──

    // ── Logboek: elke standwijziging één regel, nummers zonder gaten ──
    const alles = await log();
    R.check('v6.7.0 logboek: nummers 1..n zonder gaten', alles.map(x => x.nr), alles.map((_, i) => i + 1));
    R.check('v6.7.0 logboek: laatste nummer = standVersie', alles[alles.length - 1]?.nr, (await lijst()).standVersie);
  }

  // ══ v6.7.0: het logboek bij de andere standwijzigingen ══
  {
    await zetLadderKlaar();
    await db.doc(`spelers/${BEHEERDER}`).set({ puntenBeheerder: true }, { merge: true });
    await roepAan('pasPuntenAan', { ladderId: 'mp', uid: SPELER_C, score: 999999999 }, tokenBeh);
    await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: [
      { uid: SPELER_A, rank: 1 }, { uid: SPELER_B, rank: 2 }, { uid: SPELER_C, rank: 3 }] }, tokenBeh);
    // v6.16.0: snapshot terugzetten bestaat niet meer; het nieuwe seizoen via startNieuwSeizoen.
    await roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [SPELER_A, SPELER_B, SPELER_C], naam: 'Proef' }, tokenBeh);
    const lg = (await db.collection('ladders/mp/gebeurtenissen').get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr);
    R.check('v6.7.0 logboek: punten, activiteit, toernooi, seizoen — in volgorde',
      lg.map(x => `${x.nr}:${x.soort}`), ['1:punten', '2:activiteit', '3:toernooi', '4:seizoen']);
    R.check('v6.7.0 logboek: wie het deed', lg.map(x => x.door), [BEHEERDER, BEHEERDER, BEHEERDER, BEHEERDER]);
    const blad = (await db.doc('ladders/mp').get()).data() || {};
    R.check('v6.7.0 nieuw seizoen: de server maakt de lijsten leeg', [blad.uitslagen, blad.actievePartijen, blad.betaald], [[], [], undefined]);
  }

  // ══ v6.8.0 (route stap 2a): leden, plek en integriteit via de server ══
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const blad = async () => (await db.doc('ladders/mp').get()).data() || {};
    const stand = async () => Object.fromEntries((await db.collection('ladders/mp/standen').get()).docs.map(d => [d.id, d.data().rank]));
    const log = async () => (await db.collection('ladders/mp/gebeurtenissen').get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr);
    const D = 'uid_speler_d_00000000000';

    await zetLadderKlaar();
    await db.doc(`spelers/${D}`).set({ naam: 'Dirk', rol: 'speler', hcp: 10 });
    // Een oud-lid met nog een stand op de achtergrond (zoals Beheer › uitvinken tot nu deed).
    await db.doc(`ladders/mp/standen/${BUITEN}`).set({ rank: 2, partijen: 5, gewonnen: 1 });

    // ── Erbij (coördinator) ──
    R.check('v6.8.0 leden: speler mag niet', (await probeer(() => roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [D] }, tokenA)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.8.0 leden: onbekende speler (geen profiel) geweigerd',
      (await probeer(() => roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: ['uid_bestaat_niet_000000'] }, tokenBeh)))?.fout, 'FAILED_PRECONDITION');
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [D] }, tokenBeh);
    R.check('v6.8.0 leden: Dirk onderaan (4), de anderen 1..3, oud-lid telt niet mee',
      [await stand().then(x => [x[SPELER_A], x[SPELER_B], x[SPELER_C], x[D]])], [[1, 2, 3, 4]]);
    R.check('v6.8.0 leden: Dirk in de ledenlijst', (await blad()).spelerIds.includes(D), true);
    const l1 = (await log()).slice(-1)[0];
    R.check('v6.8.0 leden: regel in het logboek met de stand erna', [l1?.soort, l1?.erbij, l1?.stand?.map(x => x.rank)], ['leden', [D], [1, 2, 3, 4]]);
    R.check('v6.8.0 leden: nummer = standVersie', l1?.nr, (await blad()).standVersie);

    // ── Eraf: stand weg, lopende partij geannuleerd ──
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: {
      partijId: 'p_dirk', ladderId: 'mp', baan: 'X', holes: HOLES.slice(0, 9), spelers: [{ uid: SPELER_C, naam: 'Cees' }, { uid: D, naam: 'Dirk' }],
      matchups: [{ id: 'm1', spelerA: { uid: SPELER_C, naam: 'Cees' }, spelerB: { uid: D, naam: 'Dirk' }, hcpOntvanger: D, hcpSlagen: 0 }] } }, tokenC);
    const af = await roepAan('wijzigLadderLeden', { ladderId: 'mp', eraf: [SPELER_B, BUITEN] }, tokenBeh);
    R.check('v6.8.0 leden eraf: één eraf (Bas was geen lid), geen partij van Bram', [af?.eraf, af?.geannuleerd], [1, 0]);
    R.check('v6.8.0 leden eraf: stand van Bram én de oude van Bas weg, de rest 1..3',
      await stand(), { [SPELER_A]: 1, [SPELER_C]: 2, [D]: 3 });
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', eraf: [D] }, tokenBeh);
    R.check('v6.8.0 leden eraf: Dirks lopende partij geannuleerd en uit de lopende lijst',
      [(await db.doc('ladders/mp/partijen/p_dirk').get()).data()?.status, ((await blad()).actievePartijen || []).length], ['geannuleerd', 0]);

    // ── Opnieuw aanvinken: onderaan, tellers 0 (zoals de code altijd deed) ──
    await db.doc(`ladders/mp/standen/${SPELER_A}`).set({ partijen: 3, gewonnen: 2 }, { merge: true });
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [SPELER_B] }, tokenBeh);
    const bram = (await db.doc(`ladders/mp/standen/${SPELER_B}`).get()).data();
    R.check('v6.8.0 leden: opnieuw aangevinkt → onderaan, tellers 0', [bram?.rank, bram?.partijen, bram?.gewonnen], [3, 0, 0]);
    R.check('v6.8.0 leden: Anna houdt haar tellers', (await db.doc(`ladders/mp/standen/${SPELER_A}`).get()).data()?.partijen, 3);

    // ── Registreren met een uitnodiging (de nieuwe speler zelf) ──
    const tokenD = await tokenVoor(D);
    R.check('v6.8.0 registreren: zonder uitnodiging geweigerd',
      (await probeer(() => roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [D], viaUitnodiging: true }, tokenD)))?.fout, 'PERMISSION_DENIED');
    await db.doc('ladder/invite_mp').set({ verloopt: Date.now() + 3600000, gebruik: 0, maxGebruik: 5 });
    R.check('v6.8.0 registreren: een ander toevoegen mag ook met uitnodiging niet',
      (await probeer(() => roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [BUITEN], viaUitnodiging: true }, tokenD)))?.fout, 'PERMISSION_DENIED');
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [D], viaUitnodiging: true }, tokenD);
    R.check('v6.8.0 registreren: zichzelf met uitnodiging → lid, onderaan', [(await blad()).spelerIds.includes(D), (await stand())[D]], [true, 4]);
    await db.doc('ladder/invite_mp').set({ verloopt: Date.now() - 1000 });
    R.check('v6.8.0 registreren: verlopen uitnodiging geweigerd',
      (await probeer(() => roepAan('wijzigLadderLeden', { ladderId: 'mp', eraf: [], erbij: [BUITEN], viaUitnodiging: true }, tokenBui)))?.fout, 'PERMISSION_DENIED');

    // ── Plek verschuiven en integriteit herstellen: v6.16.0 weg (zie "de vijf
    //    oude herstelwegen weigeren"). Wat integriteit herstellen repareerde,
    //    meldt het narekenen nu, en de reservekopie hieronder ruimt het zelf op. ──
    await db.doc(`ladders/mp/standen/${BUITEN}`).set({ rank: 1, partijen: 0, gewonnen: 0 });   // plek zonder lid
    await db.doc(`ladders/mp/standen/${SPELER_C}`).delete();                                  // lid zonder plek
    await db.doc(`ladders/mp/standen/${SPELER_A}`).set({ rank: 7 }, { merge: true });          // buiten 1..N
    const nrk = (await roepAan('narekenenNu', { ladderId: 'mp' }, tokenBeh))?.verslag;
    R.check('v6.16.0 narekenen: plek zonder lid en lid zonder plek gemeld (op 6.15.3 niet)',
      (nrk?.verschillen || []).filter(x => x.soort).map(x => `${x.soort}:${x.uid === BUITEN ? 'Bas' : x.uid === SPELER_C ? 'Cees' : (x.uid || '-')}`).sort(),
      ['gatInPlekken:-', 'lidZonderPlek:Cees', 'plekZonderLid:Bas']);   // het gat: Anna op plek 7 van 4
    R.check('v6.16.0 narekenen: telt de leden', nrk?.leden, 4);

    // ── Reservekopie: standen via de server ──
    await roepAan('importeerBackupExtra', { ladders: {}, configs: {}, standen: { mp: {
      [SPELER_A]: { rank: 2, partijen: 9, gewonnen: 4 }, [SPELER_B]: { rank: 1, partijen: 8, gewonnen: 5 },
      [SPELER_C]: { rank: 3, partijen: 0, gewonnen: 0 }, [D]: { rank: 4, partijen: 0, gewonnen: 0 } } } }, tokenBeh);
    const rk = (await log()).slice(-1)[0];
    R.check('v6.8.0 reservekopie: standen teruggezet, regel in het logboek met de stand',
      [(await stand())[SPELER_B], rk?.soort, rk?.stand?.[0]?.uid, rk?.stand?.[0]?.partijen], [1, 'reservekopie', SPELER_B, 8]);
    R.check('v6.16.0 reservekopie: de plek zonder lid is weg (op 6.15.3 bleef hij staan)',
      (await db.doc(`ladders/mp/standen/${BUITEN}`).get()).exists, false);
    // Een kopie met gaten en zonder twee leden: de leden 1..N, de rest onderaan.
    await roepAan('importeerBackupExtra', { ladders: {}, configs: {}, standen: { mp: {
      [SPELER_A]: { rank: 5, partijen: 9, gewonnen: 4 }, [SPELER_B]: { rank: 9, partijen: 8, gewonnen: 5 }, [BUITEN]: { rank: 1, partijen: 3, gewonnen: 3 } } } }, tokenBeh);
    const st2 = await stand();
    R.check('v6.16.0 reservekopie: gaten weg, niet-lid niet teruggezet, ontbrekende leden onderaan (op 6.15.3: 5 en 9)',
      [st2[SPELER_A], st2[SPELER_B], st2[SPELER_C], st2[D], st2[BUITEN]], [1, 2, 3, 4, undefined]);
    R.check('v6.8.0 reservekopie: een speler mag geen standen terugzetten',
      (await probeer(() => roepAan('importeerBackupExtra', { standen: { mp: { [SPELER_A]: { rank: 1 } } } }, tokenA)))?.fout, 'PERMISSION_DENIED');

    // ── Het logboek is compleet om na te rekenen ──
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'p1', matchups: [{ spelerAUid: SPELER_A, spelerBUid: SPELER_B, winnaarUid: SPELER_A }] }, tokenA);
    const lp = (await log()).filter(x => x.soort === 'partij').slice(-1)[0];
    R.check('v6.8.0 logboek: een partijregel draagt de regels, de leden en de stand erna',
      [lp?.regels?.laagStijg, lp?.regels?.zonderPartijenOnderaan, (lp?.leden || []).length, (lp?.stand || []).length,
       JSON.stringify(Object.fromEntries((lp?.stand || []).map(x => [x.uid, x.rank]))) === JSON.stringify(await stand().then(o => Object.fromEntries(Object.entries(o).sort((a, b) => a[1] - b[1]))))],
      [4, false, 4, 4, true]);
    const alles = await log();
    const zonderStand = alles.filter(x => !(x.soort === 'partij' && x.standGewijzigd === false) && !Array.isArray(x.stand)).map(x => x.soort);
    R.check('v6.8.0 logboek: elke regel (behalve een partij zonder standwijziging) draagt de stand erna', zonderStand, []);
    R.check('v6.8.0 logboek: nummers 1..n zonder gaten', alles.map(x => x.nr), alles.map((_, i) => i + 1));
  }

  // ══ v6.8.0: ook activiteit, snapshot, punten, toernooi en seizoen dragen de stand erna ══
  {
    await zetLadderKlaar();
    await db.doc(`spelers/${BEHEERDER}`).set({ puntenBeheerder: true }, { merge: true });
    await roepAan('pasPuntenAan', { ladderId: 'mp', uid: SPELER_C, score: 999999999 }, tokenBeh);
    await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: [
      { uid: SPELER_A, rank: 1, partijen: 2, gewonnen: 1 }, { uid: SPELER_B, rank: 2 }, { uid: SPELER_C, rank: 3 }] }, tokenBeh);
    await roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [SPELER_B, SPELER_A, SPELER_C], naam: 'Proef' }, tokenBeh);
    const lg = (await db.collection('ladders/mp/gebeurtenissen').get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr);
    R.check('v6.8.0 logboek: punten, activiteit, toernooi, seizoen dragen elk de stand erna (3 leden)',
      lg.map(x => `${x.soort}:${(x.stand || []).length}`), ['punten:3', 'activiteit:3', 'toernooi:3', 'seizoen:3']);
    R.check('v6.8.0 logboek: activiteit draagt per speler het doel', Object.keys(lg[1]?.doelen || {}).length, 3);
    R.check('v6.8.0 logboek: toernooi draagt de tellers', lg[2]?.stand?.[0]?.partijen, 2);
    R.check('v6.8.0 logboek: seizoen = Bram, Anna, Cees met tellers 0', lg[3]?.stand?.map(x => `${x.uid === SPELER_B ? 'B' : x.uid === SPELER_A ? 'A' : 'C'}${x.rank}:${x.partijen}`), ['B1:0', 'A2:0', 'C3:0']);
  }

  // ══ v6.9.0 (route stap 2b): de stand narekenen uit het logboek ══
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const D = 'uid_speler_d_00000000000';
    const P = (id, spelers, extra = {}) => ({
      partijId: id, ladderId: 'mp', baan: 'X', holes: HOLES.slice(0, 9),
      spelers: spelers.map(([uid, naam]) => ({ uid, naam, hcp: 10, partijHcp: 10 })),
      matchups: spelers.length === 2 ? [{ id: 'm1', spelerA: { uid: spelers[0][0], naam: spelers[0][1] },
        spelerB: { uid: spelers[1][0], naam: spelers[1][1] }, hcpOntvanger: spelers[1][0], hcpSlagen: 0 }] : [], ...extra });
    const A = [SPELER_A, 'Anna'], B = [SPELER_B, 'Bram'], C = [SPELER_C, 'Cees'], DD = [D, 'Dirk'];
    const reken = async () => (await roepAan('narekenenNu', { ladderId: 'mp' }, tokenBeh))?.verslag;

    await zetLadderKlaar();
    await db.doc('ladders/mp/partijen/p1').delete();
    await db.doc(`spelers/${D}`).set({ naam: 'Dirk', rol: 'speler', hcp: 10 });
    await db.doc(`spelers/${BEHEERDER}`).set({ puntenBeheerder: true }, { merge: true });
    R.check('v6.9.0 narekenen: zonder logboek nog niet begonnen', (await reken())?.begonnen, false);
    // Een beginstand (nieuw seizoen) en dan van alles door elkaar.
    await roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [SPELER_A, SPELER_B, SPELER_C], naam: 'Proef' }, tokenBeh);
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pn1', [C, A]) }, tokenC);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pn1', matchups: [{ spelerAUid: SPELER_C, spelerBUid: SPELER_A, winnaarUid: SPELER_C }] }, tokenC);
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [D] }, tokenBeh);
    await roepAan('pasPuntenAan', { ladderId: 'mp', uid: D, score: 999999999 }, tokenBeh);
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pn2', [B, DD]) }, tokenB);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pn2', matchups: [{ spelerAUid: SPELER_B, spelerBUid: D, winnaarUid: SPELER_B }] }, tokenB);
    {   // plek verschuiven zoals tot 6.15.3 (Cees één omlaag)
      const r = await huidigeStandRijen(); const i = r.findIndex(x => x.uid === SPELER_C);
      if (i >= 0 && i + 1 < r.length) { const t = r[i].rank; r[i].rank = r[i + 1].rank; r[i + 1].rank = t; }
      await oudeRegel('plek', r.sort((a, b) => a.rank - b.rank), { uid: SPELER_C, delta: 1 });
    }
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pn3', [A, B, C], { speltype: 'amerikaantje' }) }, tokenA);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pn3', eindstand: { speltype: 'amerikaantje',
      posities: [{ uid: SPELER_A, positie: 1 }, { uid: SPELER_B, positie: 2 }, { uid: SPELER_C, positie: 3 }] } }, tokenA);
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pn4', [A, B, C, DD], { speltype: 'highlow' }) }, tokenA);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pn4', eindstand: { speltype: 'highlow', winnendTeam: 1 } }, tokenA);
    await roepAan('verwerkActiviteitNu', { ladderId: 'mp' }, tokenBeh);
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pn5', [DD, C]) }, tokenC);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pn5', matchups: [{ spelerAUid: D, spelerBUid: SPELER_C, winnaarUid: D }] }, tokenC);
    await oudTerugdraaien('pn5');
    await oudeRegel('herstel', await huidigeStandRijen());
    // v6.16.0: een toernooi met de uitslag (wordt nagerekend) en een van een
    // oude app (hele stand; wordt overgenomen).
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', toernooiId: 't1', toernooiNaam: 'Wintercup',
      deelnemers: [{ uid: D, pt: 2, w: 2 }, { uid: SPELER_B, pt: -1, w: 0 }, { uid: BUITEN, pt: 5, w: 1 }] }, tokenBeh);
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: (await huidigeStandRijen()).map(r => ({ ...r })) }, tokenBeh);
    const v1 = await reken();
    R.check('v6.9.0 narekenen: na matchplay, amerikaantje, high-low, leden, punten, plek, activiteit, terugdraaien, herstel, toernooi — geen verschil',
      [v1?.begonnen, v1?.aantalVerschillen, v1?.verschillen], [true, 0, []]);
    R.check('v6.9.0 narekenen: alle vijf de partijen en het toernooi met uitslag nagerekend (niet overgenomen)', v1?.nagerekend, 6);
    R.check('v6.16.0 narekenen: vier leden, elk één plek', [v1?.leden, v1?.ledenEnPlekkenGoed], [4, true]);
    const datum = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
    R.check('v6.9.0 narekenen: verslag van vandaag bewaard', (await db.doc(`ladders/mp/narekenen/${datum}`).get()).data()?.aantalVerschillen, 0);

    // Iets buiten het logboek om → verschil "nu".
    const rA = (await db.doc(`ladders/mp/standen/${SPELER_A}`).get()).data()?.rank;
    await db.doc(`ladders/mp/standen/${SPELER_A}`).update({ rank: rA + 10 });
    const v2 = await reken();
    R.check('v6.9.0 narekenen: een stand buiten het logboek om gewijzigd → verschil bij Anna, "nu"',
      (v2?.verschillen || []).filter(d => !d.soort).map(d => [d.waar, d.uid]), [['nu', SPELER_A]]);
    R.check('v6.16.0 narekenen: en de plekken lopen niet meer van 1 tot 4', (v2?.verschillen || []).filter(d => d.soort).map(d => d.soort), ['gatInPlekken']);
    await db.doc(`ladders/mp/standen/${SPELER_A}`).update({ rank: rA });

    // Een partij die nu anders rekent dan toen (hier: wat er toen is opgeschreven klopt niet meer).
    const lg = await db.collection('ladders/mp/gebeurtenissen').where('partijId', '==', 'pn2').get();
    const g = lg.docs.find(d => d.data().soort === 'partij');
    const stand = g.data().stand.map(r => r.uid === SPELER_B ? { ...r, gewonnen: r.gewonnen + 5 } : r);
    await g.ref.update({ stand });
    const v3 = await reken();
    R.check('v6.9.0 narekenen: een partij die anders uitkomt dan opgeschreven → verschil bij die partij',
      (v3?.verschillen || []).map(d => [d.waar.startsWith('partij pn2'), d.uid]), [[true, SPELER_B]]);

    R.check('v6.9.0 narekenen: een speler mag niet', (await probeer(() => roepAan('narekenenNu', { ladderId: 'mp' }, tokenA)))?.fout, 'PERMISSION_DENIED');
  }

  // ══ v6.10.0 (route stap 4a): ladderbeheer via de server ══
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const standRijen = async () => (await db.collection('ladders/mp/standen').get()).docs
      .map(d => ({ uid: d.id, rank: d.data().rank || 0, partijen: d.data().partijen || 0, gewonnen: d.data().gewonnen || 0 }))
      .sort((a, b) => (a.rank || 999) - (b.rank || 999));
    await zetLadderKlaar();
    await db.doc(`ladders/mp/standen/${SPELER_A}`).set({ partijen: 5, gewonnen: 3 }, { merge: true });
    await db.doc('ladder/archief').set({ seizoenen: [{ naam: 'Oud', ladderId: 'mp', timestamp: 1 }], toernooien: [{ naam: 'T' }] });
    await db.doc('uitslagen/kaart_mp').set({ ladderId: 'mp', timestamp: 1 });
    await db.doc('uitslagen/kaart_ander').set({ ladderId: 'heren', timestamp: 1 });
    await db.collection('snapshots').add({ ladderId: 'mp', label: 'Vóór partij: x', timestamp: 1, spelers: [] });

    // ── Nieuw seizoen ──
    const getoond = await standRijen();
    R.check('v6.10.0 seizoen: een speler mag niet', (await probeer(() => roepAan('startNieuwSeizoen', { ladderId: 'mp', naam: 'S', volgorde: [SPELER_A], stand: getoond }, tokenA)))?.fout, 'PERMISSION_DENIED');
    const oudVenster = getoond.map(r => r.uid === SPELER_B ? { ...r, partijen: r.partijen + 1 } : r);
    const stale = await probeer(() => roepAan('startNieuwSeizoen', { ladderId: 'mp', naam: 'Seizoen 2028', volgorde: [SPELER_B, SPELER_A, SPELER_C], stand: oudVenster }, tokenBeh));
    R.check('v6.10.0 seizoen: de stand is intussen veranderd → geweigerd', [stale?.fout, /intussen veranderd/.test(stale?.bericht || '')], ['FAILED_PRECONDITION', true]);
    R.check('v6.10.0 seizoen: en er is niets veranderd (archief, stand)',
      [((await db.doc('ladder/archief').get()).data().seizoenen || []).length, JSON.stringify(await standRijen())], [1, JSON.stringify(getoond)]);
    const sz = await roepAan('startNieuwSeizoen', { ladderId: 'mp', naam: 'Seizoen 2028', volgorde: [SPELER_B, SPELER_A, SPELER_C], stand: getoond }, tokenBeh);
    R.check('v6.10.0 seizoen: gelukt, met snapshot Beginstand', [sz?.success, sz?.beginGelukt], [true, true]);
    const arch = (await db.doc('ladder/archief').get()).data() || {};
    R.check('v6.10.0 seizoen: eindstand vooraan in het archief, de oude erachter, toernooien ongemoeid',
      [arch.seizoenen?.[0]?.naam, arch.seizoenen?.[0]?.eindstand?.[0]?.naam, arch.seizoenen?.[0]?.eindstand?.[0]?.partijen, arch.seizoenen?.[1]?.naam, (arch.toernooien || []).length],
      ['Seizoen 2028', 'Anna', 5, 'Oud', 1]);
    R.check('v6.10.0 seizoen: de nieuwe beginstand (Bram, Anna, Cees; tellers 0)',
      (await standRijen()).map(r => `${r.uid === SPELER_B ? 'B' : r.uid === SPELER_A ? 'A' : 'C'}${r.rank}:${r.partijen}`), ['B1:0', 'A2:0', 'C3:0']);
    const snaps = (await db.collection('snapshots').where('ladderId', '==', 'mp').get()).docs.map(d => d.data().label).sort();
    R.check('v6.10.0 seizoen: van de snapshots alleen Eindstand en Beginstand over', snaps, ['Beginstand Seizoen 2028', 'Eindstand Seizoen 2028']);
    R.check('v6.10.0 seizoen: scorekaarten van deze ladder weg, van een andere niet',
      [(await db.doc('uitslagen/kaart_mp').get()).exists, (await db.doc('uitslagen/kaart_ander').get()).exists], [false, true]);

    // ── Archief: één seizoen weg ──
    const eerste = arch.seizoenen[0];
    R.check('v6.10.0 archief: een speler mag niet', (await probeer(() => roepAan('verwijderArchiefSeizoen', { ladderId: 'mp', timestamp: eerste.timestamp, naam: eerste.naam }, tokenA)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.10.0 archief: de beheerder haalt precies dat seizoen weg',
      (await roepAan('verwijderArchiefSeizoen', { ladderId: 'mp', timestamp: eerste.timestamp, naam: eerste.naam }, tokenBeh))?.gevonden, true);
    R.check('v6.10.0 archief: Oud blijft, toernooien ook',
      [((await db.doc('ladder/archief').get()).data().seizoenen || []).map(x => x.naam), ((await db.doc('ladder/archief').get()).data().toernooien || []).length], [['Oud'], 1]);

    // ── Ladder maken, volgorde, betaald ──
    R.check('v6.10.0 ladder: een speler mag niet', (await probeer(() => roepAan('maakLadder', { id: 'heren_1', naam: 'Heren', type: 'ranking' }, tokenA)))?.fout, 'PERMISSION_DENIED');
    await roepAan('maakLadder', { id: 'heren_1', naam: 'Heren', type: 'ranking' }, tokenBeh);
    const heren = (await db.doc('ladders/heren_1').get()).data() || {};
    R.check('v6.10.0 ladder: met de standaardinstellingen en lege lijsten',
      [heren.naam, heren.type, heren.spelerIds, heren.config?.laagStijg, heren.actievePartijen], ['Heren', 'ranking', [], 4, []]);
    R.check('v6.10.0 ladder: dezelfde naam nog eens geweigerd', (await probeer(() => roepAan('maakLadder', { id: 'heren_1', naam: 'Heren', type: 'ranking' }, tokenBeh)))?.fout, 'ALREADY_EXISTS');
    await roepAan('zetLadderVolgorde', { volgorde: ['heren_1', 'mp'] }, tokenBeh);
    R.check('v6.10.0 volgorde: bewaard', (await db.doc('ladder/ladderVolgorde').get()).data()?.volgorde, ['heren_1', 'mp']);
    R.check('v6.10.0 volgorde: onbekende ladder geweigerd', (await probeer(() => roepAan('zetLadderVolgorde', { volgorde: ['bestaat_niet'] }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');
    await roepAan('zetBetaald', { ladderId: 'mp', uid: SPELER_A, aan: true }, tokenBeh);
    R.check('v6.10.0 betaald: aan', (await db.doc('ladders/mp').get()).data()?.betaald, { [SPELER_A]: true });
    await roepAan('zetBetaald', { ladderId: 'mp', uid: SPELER_A, aan: false }, tokenBeh);
    R.check('v6.10.0 betaald: weer uit', (await db.doc('ladders/mp').get()).data()?.betaald, {});
    R.check('v6.10.0 betaald: een speler mag niet', (await probeer(() => roepAan('zetBetaald', { ladderId: 'mp', uid: SPELER_A, aan: true }, tokenA)))?.fout, 'PERMISSION_DENIED');

    // ── Reservekopie ──
    await db.doc('ladders/mp').update({ standVersie: 42, config: { laagStijg: 4 } });
    await roepAan('zetReservekopieTerug', { collectie: 'ladders', docs: { mp: { naam: 'MP uit kopie', spelerIds: [SPELER_A], standVersie: 3, config: { laagStijg: 9 }, _standen: { x: 1 } } } }, tokenBeh);
    const mpNa = (await db.doc('ladders/mp').get()).data() || {};
    R.check('v6.10.0 reservekopie: ladderblad terug, maar instellingen en volgnummer blijven zoals ze nu zijn',
      [mpNa.naam, mpNa.standVersie, mpNa.config?.laagStijg, mpNa._standen], ['MP uit kopie', 42, 4, undefined]);
    await roepAan('zetReservekopieTerug', { documenten: { banen: { lijst: [{ naam: 'Kopiebaan' }] } } }, tokenBeh);
    R.check('v6.10.0 reservekopie: ladder/-documenten', (await db.doc('ladder/banen').get()).data()?.lijst?.[0]?.naam, 'Kopiebaan');
    R.check('v6.10.0 reservekopie: onbekende collectie geweigerd', (await probeer(() => roepAan('zetReservekopieTerug', { collectie: 'geheimen', docs: { a: {} } }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.10.0 reservekopie: een speler mag niet', (await probeer(() => roepAan('zetReservekopieTerug', { collectie: 'spelers', docs: { x: { rol: 'beheerder' } } }, tokenA)))?.fout, 'PERMISSION_DENIED');

    // ── Ladder verwijderen ruimt ook het narekenen op ──
    await db.doc('ladders/heren_1/narekenen/2026-12-07').set({ aantalVerschillen: 0 });
    await roepAan('verwijderLadderVolledig', { ladderId: 'heren_1' }, tokenBeh);
    R.check('v6.10.0 ladder weg: blad en narekenen', [(await db.doc('ladders/heren_1').get()).exists, (await db.doc('ladders/heren_1/narekenen/2026-12-07').get()).exists], [false, false]);
  }

  // ══ v6.11.0 (route stap 3a): het seizoen opnieuw doorrekenen ══
  // Bootst het seizoen MP van 5 dec 2026 na: de partij van Erik (daarna
  // teruggedraaid), René–Han (door een teruggezette snapshot uit de stand), de
  // correctie Erik–Leo, en Piet Hein. Met Sierks keuzes moet de stand precies
  // uitkomen op een losse hertelling.
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const N = { E: 'Erik', L: 'Leo', S: 'Simone', R: 'René', H: 'Han', P: 'Piet Hein', D: 'Richard', K: 'Kenneth' };
    const U = Object.fromEntries(Object.keys(N).map(k => [k, `uid_seizoen_${k}_000000000000`]));
    const T = Object.fromEntries(Object.keys(N).map(k => [k, null]));
    await wisAlles();
    await db.doc(`spelers/${BEHEERDER}`).set({ naam: 'Bea', rol: 'beheerder', hcp: 10 });
    for (const k of Object.keys(N)) { await db.doc(`spelers/${U[k]}`).set({ naam: N[k], rol: 'speler', hcp: 10 }); T[k] = await tokenVoor(U[k]); }
    const beginVolgorde = ['R', 'H', 'P', 'D', 'K', 'E', 'L', 'S'];
    const start = Date.now() - 3600000;
    await db.doc('ladder/archief').set({ seizoenen: [{ naam: 'Seizoen 2027', ladderId: 'mp', timestamp: start }] });
    await db.doc('ladders/mp').set({ naam: 'MP', spelerIds: beginVolgorde.map(k => U[k]), uitslagen: [], actievePartijen: [],
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, verliezerNaarWinnaar: false, drempel: 4,
                inactiviteitAan: false, frequentieBonusAan: false, diversiteitsBonusAan: false, zonderPartijenOnderaan: true } });
    for (const [i, k] of beginVolgorde.entries()) await db.doc(`ladders/mp/standen/${U[k]}`).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
    const P = (id, ks) => ({ partijId: id, ladderId: 'mp', baan: 'X', holes: HOLES.slice(0, 9),
      spelers: ks.map(k => ({ uid: U[k], naam: N[k], hcp: 10, partijHcp: 10 })),
      matchups: ks.flatMap((a, i) => ks.slice(i + 1).map(b => ({ id: `${a}${b}`, spelerA: { uid: U[a], naam: N[a] }, spelerB: { uid: U[b], naam: N[b] }, hcpOntvanger: U[b], hcpSlagen: 0 }))) });
    const won = (a, b, w) => ({ spelerAUid: U[a], spelerBUid: U[b], winnaarUid: U[w] });
    const wacht = () => new Promise(r => setTimeout(r, 30));
    // 1. Erik–Leo–Simone, daarna teruggedraaid.
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pz_erik', ['E', 'L', 'S']) }, T.E);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pz_erik', matchups: [won('E', 'L', 'L'), won('E', 'S', 'E'), won('L', 'S', 'L')] }, T.E);
    await wacht();
    await oudTerugdraaien('pz_erik');   // v6.16.0: zoals draaiPartijTerug tot 6.15.3 deed
    await wacht();
    // 2. René–Han, en dan een snapshot van daarvóór terugzetten.
    const snapVoor = await roepAan('maakLadderSnapshot', { ladderId: 'mp', label: 'proef vóór René' }, tokenBeh);
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pz_rene', ['R', 'H']) }, T.R);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pz_rene', matchups: [won('R', 'H', 'R')], weergave: { scores: ['2 up'] } }, T.R);
    await wacht();
    await oudSnapshotTerug(snapVoor.snapshotId);   // v6.16.0: zoals herstelLadderSnapshot tot 6.15.3 deed
    await wacht();
    // 3. De correctie Erik–Leo (Erik wint), 4. Piet Hein wint van Richard en Kenneth.
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pz_corr', ['E', 'L']) }, T.E);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pz_corr', matchups: [won('E', 'L', 'E')] }, T.E);
    await wacht();
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: { ...P('pz_piet', ['P', 'D', 'K']), matchups: [
      { id: 'pd', spelerA: { uid: U.P, naam: N.P }, spelerB: { uid: U.D, naam: N.D }, hcpOntvanger: U.D, hcpSlagen: 0 },
      { id: 'pk', spelerA: { uid: U.P, naam: N.P }, spelerB: { uid: U.K, naam: N.K }, hcpOntvanger: U.K, hcpSlagen: 0 }] } }, T.P);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pz_piet', matchups: [won('P', 'D', 'P'), won('P', 'K', 'P')] }, T.P);
    await wacht();

    // Overzicht.
    R.check('v6.11.0 seizoen: een speler mag niet', (await probeer(() => roepAan('seizoenOverzicht', { ladderId: 'mp' }, T.E)))?.fout, 'PERMISSION_DENIED');
    const ov = await roepAan('seizoenOverzicht', { ladderId: 'mp' }, tokenBeh);
    R.check('v6.11.0 seizoen: beginstand gevonden vlak vóór de eerste partij', [ov?.bron, ov?.begin?.map(r => r.naam)],
      ['de stand vlak vóór de eerste partij van het seizoen', beginVolgorde.map(k => N[k])]);
    R.check('v6.11.0 seizoen: de vier uitslagen, Erik standaard niet meetellend (teruggedraaid)',
      (ov?.uitslagen || []).map(u => `${u.partijId}:${u.telt}`), ['pz_erik:false', 'pz_rene:true', 'pz_corr:true', 'pz_piet:true']);
    R.check('v6.11.0 seizoen: de teruggezette snapshot wordt overgeslagen', (ov?.overgeslagen || []).some(x => x.soort === 'snapshot'), true);

    // Een losse hertelling van Sierks keuzes (zonder partijen onderaan uit).
    const herteld = (() => {
      let v = beginVolgorde.slice(); const t = Object.fromEntries(v.map(k => [k, { p: 0, g: 0 }]));
      const zet = (w, l) => {
        const n = v.length, wr = v.indexOf(w) + 1, lr = v.indexOf(l) + 1;
        let nw, nl;
        if (wr > lr) { nw = Math.max(1, wr - 4); nl = lr + 2; } else { nw = Math.max(1, wr - 1); nl = lr + 1; }
        nw = Math.min(n, Math.max(1, nw)); nl = Math.min(n, Math.max(1, nl));
        if (nw === nl) { if (nl < n) nl++; else if (nw > 1) nw--; }
        const rest = v.filter(x => x !== w && x !== l); const uit = new Array(n);
        uit[nw - 1] = w; uit[nl - 1] = l; let j = 0;
        for (let i = 0; i < n; i++) if (!uit[i]) uit[i] = rest[j++];
        v = uit; t[w].p++; t[l].p++; t[w].g++;
      };
      zet('L', 'E'); zet('E', 'S'); zet('L', 'S');   // Erik telt mee
      zet('R', 'H');                                 // René–Han telt mee
      zet('P', 'D'); zet('P', 'K');                  // Piet Hein
      return v.map((k, i) => `${N[k]}:${i + 1}:${t[k].p}:${t[k].g}`);
    })();
    const keuzes = { pz_erik: { telt: true }, pz_rene: { telt: true }, pz_corr: { telt: false }, pz_piet: { telt: true } };
    const vb = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes, zonderPartijenOnderaan: false }, tokenBeh);
    const alsTekst = (stand) => (stand || []).slice().sort((a, b) => a.nieuw - b.nieuw).map(r => `${r.naam}:${r.nieuw}:${r.partijen}:${r.gewonnen}`);
    R.check('v6.11.0 seizoen: voorbeeld = losse hertelling', alsTekst(vb?.stand), herteld);
    const standVoor = JSON.stringify((await db.collection('ladders/mp/standen').get()).docs.map(d => [d.id, d.data().rank]).sort());
    R.check('v6.11.0 seizoen: het voorbeeld verandert niets', JSON.stringify((await db.collection('ladders/mp/standen').get()).docs.map(d => [d.id, d.data().rank]).sort()), standVoor);
    R.check('v6.11.0 seizoen: verkeerde standVersie → geweigerd',
      (await probeer(() => roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes, zonderPartijenOnderaan: false, bevestig: true, standVersie: -1 }, tokenBeh)))?.fout, 'FAILED_PRECONDITION');
    const bev = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes, zonderPartijenOnderaan: false, bevestig: true, standVersie: vb.standVersie }, tokenBeh);
    R.check('v6.11.0 seizoen: bevestigd', bev?.bevestigd, true);
    const echt = (await db.collection('ladders/mp/standen').get()).docs.map(d => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => a.rank - b.rank).map(r => `${N[Object.keys(U).find(k => U[k] === r.uid)]}:${r.rank}:${r.partijen}:${r.gewonnen}`);
    R.check('v6.11.0 seizoen: de echte stand = losse hertelling', echt, herteld);
    const lijst = (await db.doc('ladders/mp').get()).data()?.uitslagen || [];
    const van = id => lijst.find(u => u.partijId === id) || {};
    R.check('v6.11.0 seizoen: uitslagenlijst volgens de keuzes',
      [van('pz_erik').teltMee, van('pz_erik').teruggedraaid, van('pz_rene').teltMee, van('pz_corr').teltMee, van('pz_piet').teltMee],
      [undefined, false, undefined, false, undefined]);
    R.check('v6.11.0 seizoen: regel "doorgerekend" in het logboek',
      (await db.collection('ladders/mp/gebeurtenissen').where('soort', '==', 'doorgerekend').get()).size, 1);
    R.check('v6.11.0 seizoen: snapshot "Vóór doorrekenen seizoen"',
      (await db.collection('snapshots').where('label', '==', 'Vóór doorrekenen seizoen').get()).size, 1);
    R.check('v6.11.0 seizoen: narekenen daarna zonder verschil', (await roepAan('narekenenNu', { ladderId: 'mp' }, tokenBeh))?.verslag?.aantalVerschillen, 0);

    // Omdraaien en een vergeten partij toevoegen.
    const vb2 = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', zonderPartijenOnderaan: false,
      keuzes: { ...keuzes, pz_rene: { telt: true, omdraaien: [0] } },
      toegevoegd: [{ scoreTs: Date.now() - 1000, a: U.S, b: U.K, winnaar: U.S }] }, tokenBeh);
    const plekVan = (st, naam) => (st || []).find(r => r.naam === naam)?.nieuw;
    R.check('v6.11.0 seizoen: René–Han omgedraaid → Han boven René', plekVan(vb2?.stand, 'Han') < plekVan(vb2?.stand, 'René'), true);
    await roepAan('seizoenDoorrekenen', { ladderId: 'mp', zonderPartijenOnderaan: false,
      keuzes: { ...keuzes, pz_rene: { telt: true, omdraaien: [0] } },
      toegevoegd: [{ scoreTs: Date.now() - 1000, a: U.S, b: U.K, winnaar: U.S }], bevestig: true, standVersie: vb2.standVersie }, tokenBeh);
    const lijst2 = (await db.doc('ladders/mp').get()).data()?.uitslagen || [];
    const rene2 = lijst2.find(u => u.partijId === 'pz_rene') || {};
    R.check('v6.11.0 seizoen: omgedraaid in de uitslag, zonder de oude scoretekst',
      [rene2.matchups?.[0]?.winnaar, rene2.matchups?.[0]?.score, rene2.matchupUids?.[0]?.winnaar], ['Han', undefined, U.H]);
    R.check('v6.11.0 seizoen: de vergeten partij staat in de uitslagenlijst', lijst2.some(u => u.toegevoegd && u.matchupUids?.[0]?.winnaar === U.S), true);
    R.check('v6.11.0 seizoen: een toegevoegde partij met een niet-lid geweigerd',
      (await probeer(() => roepAan('seizoenDoorrekenen', { ladderId: 'mp', toegevoegd: [{ scoreTs: Date.now(), a: U.S, b: BUITEN, winnaar: U.S }] }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');

    // Een toernooi in het seizoen: weigeren.
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: beginVolgorde.map((k, i) => ({ uid: U[k], rank: i + 1 })) }, tokenBeh);
    const metT = await probeer(() => roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes }, tokenBeh));
    R.check('v6.11.0 seizoen: met een toernooi in het seizoen geweigerd', [metT?.fout, /toernooi/.test(metT?.bericht || '')], ['FAILED_PRECONDITION', true]);
  }

  // ══ v6.16.0 (route stap 3b): één plek om te corrigeren ══
  //  Het toernooi gaat als uitslag naar de server; Seizoen doorrekenen rekent
  //  het mee, en elke gebeurtenis (toernooi, spelers erbij/eraf, activiteit,
  //  punten) kan op "telt niet mee" — dat vervangt snapshot terugzetten.
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const D = 'uid_speler_d_00000000000';
    const naamVan = { [SPELER_A]: 'A', [SPELER_B]: 'B', [SPELER_C]: 'C', [D]: 'D', [BUITEN]: 'X' };
    const kort = async () => (await huidigeStandRijen()).map(r => `${naamVan[r.uid]}${r.rank}:${r.partijen}:${r.gewonnen}`);
    const alsKort = (stand) => (stand || []).slice().sort((a, b) => a.nieuw - b.nieuw).map(r => `${naamVan[r.uid]}${r.nieuw}:${r.partijen}:${r.gewonnen}`);
    const wacht = () => new Promise(r => setTimeout(r, 30));

    // ── Toernooi via de server ──
    await zetLadderKlaar();
    await db.doc('ladders/mp/partijen/p1').delete();
    await db.doc(`spelers/${D}`).set({ naam: 'Dirk', rol: 'speler', hcp: 10 });
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [D] }, tokenBeh);
    await db.doc(`ladders/mp/standen/${BUITEN}`).set({ rank: 2, partijen: 4, gewonnen: 1 });   // plek zonder lid
    R.check('v6.16.0 toernooi: een speler mag niet',
      (await probeer(() => roepAan('verwerkToernooiStanden', { ladderId: 'mp', deelnemers: [{ uid: D, pt: 1, w: 0 }] }, tokenA)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.16.0 toernooi: een kapotte uitslag geweigerd',
      (await probeer(() => roepAan('verwerkToernooiStanden', { ladderId: 'mp', deelnemers: 'x' }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', toernooiId: 't_w', toernooiNaam: 'Wintercup',
      deelnemers: [{ uid: D, pt: 2, w: 2 }, { uid: SPELER_A, pt: 0, w: 1 }, { uid: BUITEN, pt: 3, w: 1 }, { uid: 'gast_x_000000', pt: 9, w: 3 }] }, tokenBeh);
    // A1 B2 C3 D4: Dirk 2 omhoog (4→2), Anna blijft; elk 1 gespeeld (twee leden deden mee).
    R.check('v6.16.0 toernooi: de server rekent de stand (Dirk 4→2), alleen over leden', await kort(), ['A1:1:1', 'D2:1:2', 'B3:0:0', 'C4:0:0']);
    R.check('v6.16.0 toernooi: de plek zonder lid is opgeruimd (op 6.15.3 telde hij mee)', (await db.doc(`ladders/mp/standen/${BUITEN}`).get()).exists, false);
    const lt = (await db.collection('ladders/mp/gebeurtenissen').where('soort', '==', 'toernooi').get()).docs.map(d => d.data())[0] || {};
    R.check('v6.16.0 toernooi: logboekregel met uitslag, naam, leden en regel',
      [lt.toernooiNaam, (lt.deelnemers || []).map(x => naamVan[x.uid] || 'gast'), (lt.leden || []).length, lt.regels?.zonderPartijenOnderaan],
      ['Wintercup', ['D', 'A', 'X', 'gast'], 4, false]);
    R.check('v6.16.0 toernooi: punten horen bij de plek',
      (await punt(D))?.score > (await punt(SPELER_B))?.score, true);
    // Een oude app-versie stuurt de hele stand, met een niet-lid en zonder Cees.
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: [
      { uid: SPELER_B, rank: 1, partijen: 3, gewonnen: 3 }, { uid: BUITEN, rank: 2, partijen: 0, gewonnen: 0 },
      { uid: SPELER_A, rank: 5, partijen: 1, gewonnen: 1 }, { uid: D, rank: 9, partijen: 1, gewonnen: 2 }] }, tokenBeh);
    R.check('v6.16.0 toernooi (oude app): alleen leden, 1..N, Cees onderaan (op 6.15.3: plekken 1,2,3,4,5,9)',
      await kort(), ['B1:3:3', 'A2:1:1', 'D3:1:2', 'C4:0:0']);

    // ── Doorrekenen over een toernooi heen, en gebeurtenissen uitvinken ──
    await zetLadderKlaar();
    await db.doc('ladders/mp/partijen/p1').delete();
    await db.doc(`spelers/${D}`).set({ naam: 'Dirk', rol: 'speler', hcp: 10 });
    // Dirk direct als lid (zonder logboekregel: die zou vlak vóór de start van
    // het seizoen in de lijst komen).
    await db.doc('ladders/mp').update({ spelerIds: [SPELER_A, SPELER_B, SPELER_C, D] });
    await db.doc(`ladders/mp/standen/${D}`).set({ rank: 4, partijen: 0, gewonnen: 0 });
    await roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [SPELER_A, SPELER_B, SPELER_C, D], naam: 'Proef' }, tokenBeh);
    await wacht();
    const P = (id, a, b) => ({ partijId: id, ladderId: 'mp', baan: 'X', holes: HOLES.slice(0, 9),
      spelers: [{ uid: a, naam: naamVan[a], hcp: 10, partijHcp: 10 }, { uid: b, naam: naamVan[b], hcp: 10, partijHcp: 10 }],
      matchups: [{ id: 'm1', spelerA: { uid: a, naam: naamVan[a] }, spelerB: { uid: b, naam: naamVan[b] }, hcpOntvanger: b, hcpSlagen: 0 }] });
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pd1', SPELER_C, SPELER_A) }, tokenC);
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pd1', matchups: [{ spelerAUid: SPELER_C, spelerBUid: SPELER_A, winnaarUid: SPELER_C }] }, tokenC);
    await wacht();
    const naPartij = await kort();
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', toernooiId: 't_d', toernooiNaam: 'Decembercup',
      deelnemers: [{ uid: D, pt: 3, w: 2 }, { uid: SPELER_B, pt: 1, w: 1 }] }, tokenBeh);
    await wacht();
    const voorEraf = await kort();
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', eraf: [SPELER_B] }, tokenBeh);
    await wacht();
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [SPELER_B] }, tokenBeh);
    await wacht();
    const nu = await kort();
    R.check('v6.16.0 proef: Bram per ongeluk uitgevinkt en weer aangevinkt → onderaan met 0', nu[nu.length - 1], 'B4:0:0');

    const ov = await roepAan('seizoenOverzicht', { ladderId: 'mp' }, tokenBeh);
    R.check('v6.16.0 overzicht: het toernooi telt niet meer als weigering', ov?.toernooiInSeizoen, false);
    const gb = ov?.gebeurtenissen || [];
    R.check('v6.16.0 overzicht: toernooi en spelers eraf/erbij, met tekst en "telt mee"',
      gb.map(x => `${x.soort}:${x.telt}:${x.kan}`), ['toernooi:true:true', 'leden:true:true', 'leden:true:true']);
    R.check('v6.16.0 overzicht: leesbare tekst', [gb[0]?.tekst, gb[1]?.tekst, gb[2]?.tekst], ['Toernooi Decembercup', 'Spelers eraf: Bram', 'Spelers erbij: Bram']);

    const vb0 = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {}, uitGebeurtenissen: [] }, tokenBeh);
    R.check('v6.16.0 doorrekenen zonder iets te veranderen = de echte stand (ook over het toernooi heen)', alsKort(vb0?.stand), nu);
    R.check('v6.16.0 doorrekenen zonder iets te veranderen: niemand verandert', vb0?.gewijzigd, 0);

    const idEraf = gb[1]?.id, idErbij = gb[2]?.id, idToernooi = gb[0]?.id;
    const vb1 = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {}, uitGebeurtenissen: [idEraf, idErbij] }, tokenBeh);
    R.check('v6.16.0 eraf én erbij uitgevinkt → Bram terug op zijn plek, met zijn tellers', alsKort(vb1?.stand), voorEraf);
    const vb2 = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {}, uitGebeurtenissen: [idToernooi, idEraf, idErbij] }, tokenBeh);
    R.check('v6.16.0 ook het toernooi uitgevinkt → de stand na de partij', alsKort(vb2?.stand), naPartij);

    // Bevestigen, met een plek zonder lid erbij: die ruimt het doorrekenen op.
    await db.doc(`ladders/mp/standen/${BUITEN}`).set({ rank: 3, partijen: 1, gewonnen: 0 });
    const vb3 = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {}, uitGebeurtenissen: [idEraf, idErbij] }, tokenBeh);
    await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {}, uitGebeurtenissen: [idEraf, idErbij], bevestig: true, standVersie: vb3.standVersie }, tokenBeh);
    R.check('v6.16.0 bevestigd: de echte stand = het voorbeeld', await kort(), voorEraf);
    R.check('v6.16.0 bevestigd: de plek zonder lid is weg (dat deed Ladder-integriteit)', (await db.doc(`ladders/mp/standen/${BUITEN}`).get()).exists, false);
    const ov2 = await roepAan('seizoenOverzicht', { ladderId: 'mp' }, tokenBeh);
    R.check('v6.16.0 de keuze blijft: eraf en erbij staan nu op "telt niet mee" (standaard)',
      (ov2?.gebeurtenissen || []).filter(x => x.soort === 'leden').map(x => `${x.telt}:${x.standaard}`), ['false:false', 'false:false']);
    const vb4 = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {} }, tokenBeh);
    R.check('v6.16.0 opnieuw doorrekenen zonder keuze: niets verandert (de keuze is onthouden)', vb4?.gewijzigd, 0);
    const nr2 = (await roepAan('narekenenNu', { ladderId: 'mp' }, tokenBeh))?.verslag;
    R.check('v6.16.0 narekenen daarna: geen verschil, toernooi nagerekend', [nr2?.aantalVerschillen, nr2?.nagerekend >= 2], [0, true]);

    // Een toernooi van een oude app (zonder uitslag): alleen "telt niet mee" kan.
    await roepAan('verwerkToernooiStanden', { ladderId: 'mp', standen: (await huidigeStandRijen()).reverse().map((r, i) => ({ ...r, rank: i + 1 })) }, tokenBeh);
    const ov3 = await roepAan('seizoenOverzicht', { ladderId: 'mp' }, tokenBeh);
    const oudT = (ov3?.gebeurtenissen || []).filter(x => x.soort === 'toernooi').slice(-1)[0];
    R.check('v6.16.0 oud toernooi: in de lijst, kan niet worden doorgerekend', [oudT?.kan, /telt niet mee/.test(oudT?.tekst || '')], [false, true]);
    const weiger = await probeer(() => roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {}, uitGebeurtenissen: [idEraf, idErbij] }, tokenBeh));
    R.check('v6.16.0 oud toernooi dat meetelt: doorrekenen geweigerd', [weiger?.fout, /toernooi/.test(weiger?.bericht || '')], ['FAILED_PRECONDITION', true]);
    const mag = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {}, uitGebeurtenissen: [idEraf, idErbij, oudT?.id] }, tokenBeh);
    R.check('v6.16.0 oud toernooi op "telt niet mee": doorrekenen kan, terug naar de stand van daarvóór', alsKort(mag?.stand), voorEraf);

    // Een ladder zonder seizoen (zoals Heren zaterdag in de kopie van 6 dec):
    // doorrekenen zet de huidige stand recht — wat Ladder-integriteit deed.
    {
      await db.doc('ladders/losse').set({ naam: 'Los', spelerIds: [SPELER_A, SPELER_B, SPELER_C], uitslagen: [], actievePartijen: [], standVersie: 5,
        config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
      await db.doc(`ladders/losse/standen/${SPELER_A}`).set({ rank: 2, partijen: 3, gewonnen: 2 });
      await db.doc(`ladders/losse/standen/${SPELER_B}`).set({ rank: 5, partijen: 1, gewonnen: 0 });
      await db.doc(`ladders/losse/standen/${BUITEN}`).set({ rank: 1, partijen: 4, gewonnen: 4 });   // geen lid
      const ovL = await roepAan('seizoenOverzicht', { ladderId: 'losse' }, tokenBeh);
      R.check('v6.16.0 zonder seizoen: overzicht lukt, bron is de huidige stand (op 6.15.3: "Geen start van het seizoen")',
        [ovL?.zonderSeizoen, ovL?.bron], [true, 'de huidige stand (deze ladder heeft nog geen seizoen)']);
      const vbL = await roepAan('seizoenDoorrekenen', { ladderId: 'losse', keuzes: {} }, tokenBeh);
      await roepAan('seizoenDoorrekenen', { ladderId: 'losse', keuzes: {}, bevestig: true, standVersie: vbL.standVersie }, tokenBeh);
      const rijL = (await db.collection('ladders/losse/standen').get()).docs.map(d => [naamVan[d.id], d.data().rank, d.data().partijen]).sort((a, b) => a[1] - b[1]);
      R.check('v6.16.0 zonder seizoen: alleen leden, 1..3, tellers behouden, Cees (geen stand) onderaan', rijL, [['A', 1, 3], ['B', 2, 1], ['C', 3, 0]]);
      await db.recursiveDelete(db.doc('ladders/losse'));
    }

    // Een coördinator mag doorrekenen (de knop is er sinds 6.16.0 ook voor hem).
    await db.doc(`spelers/${SPELER_C}`).set({ rol: 'coordinator' }, { merge: true });
    R.check('v6.16.0 een coördinator mag het overzicht zien', !!(await roepAan('seizoenOverzicht', { ladderId: 'mp' }, tokenC))?.success, true);
    await db.doc(`spelers/${SPELER_C}`).set({ rol: 'speler' }, { merge: true });
  }

  // ══ v6.22.3: punten nummeren mee, loze opslagen zetten niemand vast ══
  {
    const D = 'uid_speler_d_00000000000', E = 'uid_speler_e_00000000000', F = 'uid_speler_f_00000000000';
    const naamVan = { [SPELER_A]: 'A', [SPELER_B]: 'B', [SPELER_C]: 'C', [D]: 'D', [E]: 'E', [F]: 'F' };
    const orde = async () => (await huidigeStandRijen()).map(r => naamVan[r.uid]).join('');
    const blad = async () => (await db.doc('ladders/mp').get()).data() || {};
    const punten = async () => Object.fromEntries((await db.collection('ladders/mp/punten').get()).docs.map(d => [naamVan[d.id], d.data()]));
    const wacht = (ms = 30) => new Promise(r => setTimeout(r, ms));
    const klaar = async (ids) => {
      await zetLadderKlaar();
      await db.doc('ladders/mp/partijen/p1').delete();
      for (const u of [D, E, F]) await db.doc(`spelers/${u}`).set({ naam: naamVan[u], rol: 'speler', hcp: 10 });
      await db.doc(`spelers/${BEHEERDER}`).set({ puntenBeheerder: true }, { merge: true });
      await db.doc('ladders/mp').update({ spelerIds: ids, actievePartijen: [] });
      await db.doc(`ladders/mp/standen/${SPELER_A}`).set({ rank: 1, partijen: 0, gewonnen: 0 });
      await roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: ids, naam: 'Punten' }, tokenBeh);
      for (const [i, u] of ids.entries()) await db.doc(`ladders/mp/punten/${u}`).set({ score: 1000000 - i * 100, basisScore: 1000000 - i * 100, activiteitVerschuiving: 1 });
      await wacht();
    };

    // Wat op 23 dec 2026 op MP gebeurde: spelers eraf, één erbij, en Opslaan
    // stuurde ieders eigen punten nog een keer.
    await klaar([SPELER_A, SPELER_B, SPELER_C, D, E]);
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', eraf: [SPELER_A, SPELER_B] }, tokenBeh);
    await roepAan('wijzigLadderLeden', { ladderId: 'mp', erbij: [F] }, tokenBeh);
    const p1 = await punten();
    R.check('v6.22.3 leden: de punten nummeren mee', ['C', 'D', 'E', 'F'].map(k => p1[k]?.score), [1000000, 999900, 999800, 999700]);
    R.check('v6.22.3 leden: activiteitscorrectie van wie blijft ongemoeid, van de nieuwe 0', [p1.C?.activiteitVerschuiving, p1.F?.activiteitVerschuiving], [1, 0]);
    const versie = (await blad()).standVersie;
    for (const u of [SPELER_C, D, E, F]) await roepAan('pasPuntenAan', { ladderId: 'mp', uid: u, score: p1[naamVan[u]]?.score ?? 999700 }, tokenBeh);
    R.check('v6.22.3 leden: de nieuwe speler blijft onderaan', await orde(), 'CDEF');
    R.check('v6.22.3 punten: zelfde punten = geen logboekregel, correctie blijft', [(await blad()).standVersie, (await punten()).C?.activiteitVerschuiving], [versie, 1]);
    const pa = await roepAan('pasPuntenAan', { ladderId: 'mp', uid: F, score: 999950 }, tokenBeh);
    R.check('v6.22.3 punten: een echte wijziging werkt nog', [pa?.nieuwePositie, await orde(), (await blad()).standVersie], [2, 'CFDE', versie + 1]);

    // De regels die 6.22.2 en ouder al schreven: een oudere uitslag moet
    // er weer doorheen kunnen, een bewuste puntenplek blijft gelden.
    await klaar([SPELER_A, SPELER_B, SPELER_C, D, E]);
    const partijTijd = Date.now();
    await wacht(60);
    const ids = [SPELER_A, SPELER_B, SPELER_C, D, E];
    for (const u of ids) {
      const v = ((await blad()).standVersie ?? 0) + 1;
      await db.collection('ladders/mp/gebeurtenissen').add({ nr: v, op: Date.now(), soort: 'punten', door: BEHEERDER, uid: u, score: 1, volgorde: ids,
        stand: ids.map((x, i) => ({ uid: x, rank: i + 1, partijen: 0, gewonnen: 0 })) });
      await db.doc('ladders/mp').update({ standVersie: v });
      await wacht(5);
    }
    const ov = await roepAan('seizoenOverzicht', { ladderId: 'mp' }, tokenBeh);
    R.check('v6.22.3 doorrekenen: loze puntenregels staan niet in de lijst', (ov?.gebeurtenissen || []).filter(x => x.soort === 'punten').length, 0);
    await roepAan('vulUitslagIn', { ladderId: 'mp', partijId: 'gemeld_oud', scoreTs: partijTijd, uitslagen: [{ winnaar: E, verliezer: SPELER_A, score: '3&2' }] }, tokenBeh);
    R.check('v6.22.3 een oudere uitslag verschuift weer (op 6.22.2 bleef het ABCDE)', (await orde()) !== 'ABCDE' && (await orde()).indexOf('E') < 4, true);
    await roepAan('pasPuntenAan', { ladderId: 'mp', uid: D, score: 9999999 }, tokenBeh);
    await wacht();
    const na = await orde();
    const vb = await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {} }, tokenBeh);
    R.check('v6.22.3 een bewuste puntenplek telt bij het doorrekenen nog mee', [na[0], vb?.gewijzigd], ['D', 0]);
    R.check('v6.22.3 narekenen: geen verschil', (await roepAan('narekenenNu', { ladderId: 'mp' }, tokenBeh))?.verslag?.aantalVerschillen, 0);
  }

  // ══ v6.17.0: een uitslag invullen zonder partij te starten ══
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const D = 'uid_speler_d_00000000000';
    const naamVan = { [SPELER_A]: 'A', [SPELER_B]: 'B', [SPELER_C]: 'C', [D]: 'D' };
    const kort = async () => (await huidigeStandRijen()).map(r => `${naamVan[r.uid]}${r.rank}:${r.partijen}:${r.gewonnen}`);
    const wacht = (ms = 30) => new Promise(r => setTimeout(r, ms));
    const blad = async () => (await db.doc('ladders/mp').get()).data() || {};
    const logs = async () => (await db.collection('ladders/mp/gebeurtenissen').get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr);
    const verschillen = async () => (await roepAan('narekenenNu', { ladderId: 'mp' }, tokenBeh))?.verslag?.aantalVerschillen;
    const klaar = async () => {
      await zetLadderKlaar();
      await db.doc('ladders/mp/partijen/p1').delete();
      await db.doc(`spelers/${D}`).set({ naam: 'Dirk', rol: 'speler', hcp: 10 });
      await db.doc('ladders/mp').update({ spelerIds: [SPELER_A, SPELER_B, SPELER_C, D], actievePartijen: [] });
      await db.doc(`ladders/mp/standen/${D}`).set({ rank: 4, partijen: 0, gewonnen: 0 });
      await roepAan('startNieuwSeizoen', { ladderId: 'mp', volgorde: [SPELER_A, SPELER_B, SPELER_C, D], naam: 'Invullen' }, tokenBeh);
      await wacht();
    };
    let nr = 0;
    const vul = (uitslagen, scoreTs, token, partijId) => roepAan('vulUitslagIn', { ladderId: 'mp', partijId: partijId || `gemeld_test_${++nr}`, scoreTs,
      uitslagen: uitslagen.map(([winnaar, verliezer, score]) => ({ winnaar, verliezer, score: score || null })) }, token);
    const P = (id, ks) => ({ partijId: id, ladderId: 'mp', baan: 'X', holes: HOLES.slice(0, 9),
      spelers: ks.map(u => ({ uid: u, naam: naamVan[u], hcp: 10, partijHcp: 10 })),
      matchups: ks.flatMap((a, i) => ks.slice(i + 1).map(b => ({ id: `${naamVan[a]}${naamVan[b]}`, spelerA: { uid: a, naam: naamVan[a] }, spelerB: { uid: b, naam: naamVan[b] }, hcpOntvanger: b, hcpSlagen: 0 }))) });
    const CwintVanA = async (id) => {
      await roepAan('startLadderPartij', { ladderId: 'mp', partij: P(id, [SPELER_C, SPELER_A]) }, tokenC);
      await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: id, matchups: [{ spelerAUid: SPELER_C, spelerBUid: SPELER_A, winnaarUid: SPELER_C }] }, tokenC);
      await wacht();
    };

    // ── Weg 1: niets erna, komt er gewoon bij ──
    await klaar();
    const v0 = (await blad()).standVersie ?? 0;
    const r1 = await vul([[SPELER_B, SPELER_A, '3&2']], Date.now(), tokenB, 'gemeld_een');
    R.check('v6.17.0 invullen: speler vult eigen partij in, antwoord met oude en nieuwe plek',
      [r1?.success, (r1?.spelers || []).map(x => `${naamVan[x.uid]}:${x.oud}>${x.nieuw}`).sort().map(t => t.slice(0, 4))], [true, ['A:1>', 'B:2>']]);
    const l1 = await blad(), u1 = (l1.uitslagen || []).find(u => u.partijId === 'gemeld_een') || {};
    R.check('v6.17.0 invullen: in de uitslagenlijst met score en wie hem invulde',
      [u1.matchups?.[0]?.score, u1.toegevoegd, u1.toegevoegdDoor, u1.baan], ['3&2', true, SPELER_B, null]);
    R.check('v6.17.0 invullen: standVersie +1 en logboekregel met wie', [(l1.standVersie ?? 0) - v0, (await logs()).at(-1)?.soort, (await logs()).at(-1)?.door], [1, 'partij', SPELER_B]);
    R.check('v6.17.0 invullen: het stempel met de stand van ervóór bestaat', (await db.doc('ladders/mp/verwerkt/gemeld_een').get()).data()?.voorStanden?.[SPELER_B]?.rank, 2);
    R.check('v6.17.0 invullen: narekenen zonder verschil', await verschillen(), 0);
    const st1 = await kort();
    const nog = await vul([[SPELER_B, SPELER_A, '3&2']], Date.now(), tokenB, 'gemeld_een');
    R.check('v6.17.0 invullen: twee keer verstuurd telt één keer', [nog?.alVerwerkt, await kort(), (await blad()).standVersie], [true, st1, l1.standVersie]);
    R.check('v6.17.0 invullen: speler, zelfde tweetal dezelfde dag → staat er al',
      (await probeer(() => vul([[SPELER_A, SPELER_B]], Date.now(), tokenA)))?.fout, 'ALREADY_EXISTS');
    R.check('v6.17.0 invullen: de beheerder mag een echte tweede invullen', (await probeer(() => vul([[SPELER_A, SPELER_B]], Date.now(), tokenBeh)))?.success, true);

    // ── v6.20.0: een geplakt bericht ──
    const lees = (bericht, token) => probeer(() => roepAan('leesUitslagBericht', { ladderId: 'mp', bericht }, token));
    R.check('v6.20.0 bericht: een speler mag het niet', (await lees('A wint van B', tokenA))?.fout, 'PERMISSION_DENIED');
    R.check('v6.20.0 bericht: niet ingelogd', (await lees('A wint van B', null))?.fout, 'UNAUTHENTICATED');
    R.check('v6.20.0 bericht: leeg en te lang', [(await lees('  ', tokenBeh))?.fout, (await lees('x'.repeat(2001), tokenBeh))?.fout], ['INVALID_ARGUMENT', 'INVALID_ARGUMENT']);
    {
      const ORDE = [[SPELER_C, D, '1 up'], [SPELER_C, SPELER_B, '5&4']];
      const vulB = (token, partijId, extra) => roepAan('vulUitslagIn', { ladderId: 'mp', partijId, scoreTs: Date.now(), ...extra, uitslagen: ORDE.map(([winnaar, verliezer, score]) => ({ winnaar, verliezer, score })) }, token);
      const orde = async (id) => ((await blad()).uitslagen || []).find(u => u.partijId === id)?.matchupUids?.map(m => m.b);
      await klaar();
      await vulB(tokenBeh, 'gemeld_bericht1', { volgorde: 'bericht' });
      R.check('v6.20.0 bericht: de volgorde van het bericht telt, ook met scores', [await orde('gemeld_bericht1'), await verschillen()], [[D, SPELER_B], 0]);
      await klaar();
      await vulB(tokenC, 'gemeld_bericht2', { volgorde: 'bericht' });
      R.check('v6.20.0 bericht: een speler kan die volgorde niet afdwingen', await orde('gemeld_bericht2'), [SPELER_B, D]);
      await klaar();
      await vulB(tokenBeh, 'gemeld_bericht3', {});
      R.check('v6.20.0 met de hand: eerst beslist telt eerst, zoals het was', await orde('gemeld_bericht3'), [SPELER_B, D]);
      await klaar();
    }

    // ── Wie en wat mag niet ──
    const voorWeiger = await kort();
    const weiger = async (naam, fn, code) => R.check(`v6.17.0 invullen geweigerd: ${naam}`, (await probeer(fn))?.fout, code);
    await weiger('speler die niet meespeelde', () => vul([[SPELER_B, SPELER_C]], Date.now(), tokenA), 'PERMISSION_DENIED');
    await weiger('speler van buiten de ladder', () => vul([[BUITEN, SPELER_C]], Date.now(), tokenBui), 'PERMISSION_DENIED');
    await weiger('een niet-lid als tegenstander', () => vul([[SPELER_A, BUITEN]], Date.now(), tokenA), 'INVALID_ARGUMENT');
    await weiger('in de toekomst', () => vul([[SPELER_A, D]], Date.now() + 3600000, tokenA), 'INVALID_ARGUMENT');
    await weiger('speler, langer dan 14 dagen terug', () => vul([[SPELER_A, D]], Date.now() - 15 * 86400000, tokenA), 'INVALID_ARGUMENT');
    await weiger('van vóór het seizoen', () => vul([[SPELER_A, D]], Date.now() - 2 * 86400000, tokenBeh), 'FAILED_PRECONDITION');
    await weiger('een uitslag die niet bestaat', () => vul([[SPELER_A, D, '4&1']], Date.now(), tokenA), 'INVALID_ARGUMENT');
    await weiger('tweetal dubbel in de invoer', () => vul([[SPELER_A, D], [D, SPELER_A]], Date.now(), tokenA), 'INVALID_ARGUMENT');
    R.check('v6.17.0 invullen: na alle weigeringen is de stand gelijk', await kort(), voorWeiger);

    // ── v6.26.0: het tweetal staat nog in een lopende partij ──
    {
      const start = (id, ks, token) => roepAan('startLadderPartij', { ladderId: 'mp', partij: { ...P(id, ks), timestamp: Date.now() } }, token);
      const lopend = async () => ((await blad()).actievePartijen || []).map(p => p.partijId);
      const pblad = async (id) => (await db.doc(`ladders/mp/partijen/${id}`).get()).data() || {};
      const paren = (ms) => (ms || []).map(m => naamVan[m.spelerA.uid] + naamVan[m.spelerB.uid]);
      await klaar();
      await start('pl_twee', [SPELER_A, D], tokenA);
      await db.doc('spelers/rondegast_pl_twee').set({ naam: 'Gast', rondeGast: true, partijId: 'pl_twee' });
      const r = await probeer(() => vul([[SPELER_A, D, '5&3']], Date.now(), tokenA, 'gemeld_lopend'));
      R.check('v6.26.0 lopend: invullen lukt en zegt welke partij sluit', [r?.success, r?.gesloten], [true, ['pl_twee']]);
      R.check('v6.26.0 lopend: partij uit de lijst, blad bewaard met waarom', [await lopend(), (await pblad('pl_twee')).status, (await pblad('pl_twee')).ingevuldAls], [[], 'geannuleerd', 'gemeld_lopend']);
      R.check('v6.26.0 lopend: het gastprofiel van de QR is opgeruimd', (await db.doc('spelers/rondegast_pl_twee').get()).exists, false);
      R.check('v6.26.0 lopend: alsnog afsluiten telt niet dubbel', (await probeer(() => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pl_twee', matchups: [{ spelerAUid: SPELER_A, spelerBUid: D, winnaarUid: SPELER_A }] }, tokenA)))?.fout !== undefined, true);
      R.check('v6.26.0 lopend: één gespeelde partij, narekenen klopt', [(await huidigeStandRijen()).find(x => x.uid === D)?.partijen, await verschillen()], [1, 0]);
      R.check('v6.26.0 lopend: daarna kan er weer een nieuwe starten', (await probeer(() => start('pl_weer', [SPELER_A, D], tokenA)))?.success, true);

      // Flight van drie: alleen het ingevulde tweetal eruit.
      await klaar();
      await start('pl_drie', [SPELER_A, SPELER_B, SPELER_C], tokenA);
      const r3 = await probeer(() => vul([[SPELER_A, SPELER_B]], Date.now(), tokenA));
      R.check('v6.26.0 flight: de partij loopt door, zonder dit tweetal (lijst en blad)',
        [r3?.gesloten, await lopend(), paren((await blad()).actievePartijen?.[0]?.matchups), paren((await pblad('pl_drie')).matchups), (await pblad('pl_drie')).status], [[], ['pl_drie'], ['AC', 'BC'], ['AC', 'BC'], 'actief']);
      await roepAan('wijzigLadderPartij', { ladderId: 'mp', partij: P('pl_drie', [SPELER_A, SPELER_B, SPELER_C]) }, tokenB);
      R.check('v6.26.0 flight: instellingen aanpassen brengt het tweetal niet terug', [paren((await pblad('pl_drie')).matchups), paren((await blad()).actievePartijen?.[0]?.matchups)], [['AC', 'BC'], ['AC', 'BC']]);
      const wv = (a, b) => ({ spelerAUid: a, spelerBUid: b, winnaarUid: a });
      R.check('v6.26.0 flight: het tweetal kan niet nog een keer', (await probeer(() => roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pl_drie', matchups: [wv(SPELER_A, SPELER_B)] }, tokenA)))?.fout, 'FAILED_PRECONDITION');
      await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pl_drie', matchups: [wv(SPELER_A, SPELER_C), wv(SPELER_B, SPELER_C)] }, tokenC);
      R.check('v6.26.0 flight: de rest sluit gewoon af, ieder twee partijtjes, narekenen klopt',
        [(await huidigeStandRijen()).filter(x => x.uid !== D).map(x => x.partijen), await lopend(), await verschillen()], [[2, 2, 2], [], 0]);

      // Een partij van vóór de start van de lopende: die blijft staan.
      await klaar();
      const eerder = Date.now(); await wacht();
      await roepAan('startLadderPartij', { ladderId: 'mp', partij: { ...P('pl_later', [SPELER_A, D]), timestamp: Date.now() + 120000 } }, tokenA);
      const r4 = await probeer(() => vul([[D, SPELER_A]], eerder, tokenBeh));
      R.check('v6.26.0 oudere partij: telt mee, de lopende blijft staan', [r4?.success, r4?.gesloten, await lopend()], [true, [], ['pl_later']]);

      // Ook als er intussen iets op de ladder gebeurde (doorrekenen).
      await klaar();
      await start('pl_tussen', [D, SPELER_B], tokenBeh);
      const toen = Date.now(); await wacht();
      await CwintVanA('pv_tussen');
      const r5 = await probeer(() => vul([[D, SPELER_B]], toen, tokenBeh));
      R.check('v6.26.0 te laat ingevuld: ook dan sluit de lopende partij', [r5?.success, r5?.gesloten, await lopend(), (await pblad('pl_tussen')).status, (await logs()).at(-1)?.soort, await verschillen()],
        [true, ['pl_tussen'], [], 'geannuleerd', 'doorgerekend', 0]);
    }

    // ── Weg 2: te laat ingevuld = op tijd ingevuld ──
    await klaar();
    await vul([[D, SPELER_B]], Date.now(), tokenBeh); await wacht();
    await CwintVanA('pv_a');
    const opTijd = await kort();
    await klaar();
    const tussen = Date.now(); await wacht();
    await CwintVanA('pv_b');
    const zonder = await kort();
    const r2 = await vul([[D, SPELER_B]], tussen, tokenBeh);
    R.check('v6.17.0 invullen: te laat ingevuld geeft dezelfde stand als op tijd', await kort(), opTijd);
    R.check('v6.17.0 invullen: en die is anders dan zonder', JSON.stringify(opTijd) !== JSON.stringify(zonder), true);
    R.check('v6.17.0 invullen: antwoord noemt beide spelers', (r2?.spelers || []).map(x => naamVan[x.uid]).sort(), ['B', 'D']);
    R.check('v6.17.0 invullen: tussengevoegd → "doorgerekend" in het logboek en een snapshot',
      [(await logs()).at(-1)?.soort, (await db.collection('snapshots').where('label', '==', 'Vóór ingevulde uitslag').get()).size > 0], ['doorgerekend', true]);
    R.check('v6.17.0 invullen: narekenen daarna zonder verschil', await verschillen(), 0);
    R.check('v6.17.0 invullen: Seizoen doorrekenen verandert daarna niets',
      (await roepAan('seizoenDoorrekenen', { ladderId: 'mp', keuzes: {} }, tokenBeh))?.gewijzigd, 0);

    // ── Het slot ──
    const l3 = await blad();
    const rijen = await huidigeStandRijen();
    await db.doc(`ladders/mp/standen/${rijen[0].uid}`).update({ rank: 2 });
    await db.doc(`ladders/mp/standen/${rijen[1].uid}`).update({ rank: 1 });
    const scheef = await kort();
    await weiger('stand volgt niet uit de uitslagen (slot)', () => vul([[SPELER_A, D]], tussen, tokenA), 'FAILED_PRECONDITION');
    R.check('v6.17.0 slot: er is niets veranderd', [await kort(), (await blad()).standVersie, ((await blad()).uitslagen || []).length], [scheef, l3.standVersie, (l3.uitslagen || []).length]);

    // ── Volgorde binnen de flight ──
    await klaar();
    await vul([[SPELER_A, SPELER_B, '1 up'], [SPELER_A, D, '5&4']], Date.now(), tokenA);
    R.check('v6.17.0 volgorde: 5&4 is eerder beslist dan 1 up', ((await logs()).at(-1)?.invoer?.matchups || []).map(m => naamVan[m.spelerBUid]), ['D', 'B']);
    await klaar();
    await roepAan('startLadderPartij', { ladderId: 'mp', partij: P('pv_kaart', [SPELER_A, SPELER_B, SPELER_C]) }, tokenA);
    const w = (a, b) => ({ spelerAUid: a, spelerBUid: b, winnaarUid: a });
    await roepAan('verwerkPartijUitslag', { ladderId: 'mp', partijId: 'pv_kaart', matchups: [w(SPELER_A, SPELER_B), w(SPELER_A, SPELER_C), w(SPELER_B, SPELER_C)],
      weergave: { scores: ['1 up', '3&2', '5&4'] } }, tokenA);
    const uk = ((await blad()).uitslagen || []).find(u => u.partijId === 'pv_kaart') || {};
    R.check('v6.17.0 volgorde met scorekaart: 5&4, 3&2, 1 up — elke score bij zijn eigen partijtje',
      (uk.matchups || []).map((m, i) => `${naamVan[uk.matchupUids?.[i]?.a]}${naamVan[uk.matchupUids?.[i]?.b]} ${m.score}`), ['BC 5&4', 'AC 3&2', 'AB 1 up']);
    R.check('v6.17.0 volgorde met scorekaart: narekenen zonder verschil', await verschillen(), 0);
  }

  // ══ v6.18.0: inloggen met naam en pincode ══
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    await zetLadderKlaar();
    await db.doc('ladder/config').set({ initieelWachtwoord: 'begin123' }, { merge: true });
    const mail = 'piet.pin@mpladder.stb', PIET = 'uid_piet_pin_00000000000';
    await getAuth().deleteUser(PIET).catch(() => {});
    await getAuth().createUser({ uid: PIET, email: mail, password: 'geheim99' });
    await db.doc(`spelers/${PIET}`).set({ naam: 'Piet Pin', rol: 'speler', hcp: 10, email: mail });
    const tokenPiet = await tokenVoor(PIET);
    const inlog = (pin, login = 'Piet.Pin') => probeer(() => roepAan('wisselPincode', { login, pin }, null));
    const blad = async () => (await db.doc(`pincodes/${PIET}`).get()).data();
    const vlag = async () => (await db.doc(`spelers/${PIET}`).get()).data()?.pincode;

    const geen = await inlog('482913');
    R.check('v6.18.0 pincode: nog geen code gekozen → geweigerd', geen?.fout, 'PERMISSION_DENIED');
    R.check('v6.18.0 pincode: onbekende naam geeft precies hetzelfde antwoord', (await inlog('482913', 'bestaat.niet'))?.bericht, geen?.bericht);
    R.check('v6.18.0 pincode: kiezen zonder inlog mag niet', (await probeer(() => roepAan('zetPincode', { pin: '482913' }, null)))?.fout, 'UNAUTHENTICATED');
    R.check('v6.18.0 pincode: te makkelijk geweigerd', (await probeer(() => roepAan('zetPincode', { pin: '123456' }, tokenPiet)))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.18.0 pincode: vijf cijfers geweigerd', (await probeer(() => roepAan('zetPincode', { pin: '48291' }, tokenPiet)))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.19.1 pincode: ook de beheerder kan er een kiezen', (await probeer(() => roepAan('zetPincode', { pin: '482913' }, tokenBeh)))?.success, true);
    R.check('v6.18.0 pincode: kiezen lukt', (await roepAan('zetPincode', { pin: '482913' }, tokenPiet))?.success, true);
    R.check('v6.18.0 pincode: op het profiel alleen dat hij er is', await vlag(), true);
    R.check('v6.18.0 pincode: de code staat nergens leesbaar', JSON.stringify([await blad(), (await db.doc(`spelers/${PIET}`).get()).data()]).includes('482913'), false);

    const goed = await inlog('482913');
    const claims = JSON.parse(Buffer.from(String(goed?.customToken || '..').split('.')[1] || 'e30', 'base64').toString('utf8'));
    R.check('v6.18.0 pincode: inloggen met naam en code, zonder toernooistempel', [claims.uid, claims.claims?.viaPin], [PIET, undefined]);

    for (let i = 0; i < 4; i++) await inlog('111112');
    R.check('v6.18.0 slot: na vier fouten werkt de goede code nog, en de teller begint opnieuw', [!!(await inlog('482913'))?.customToken, (await blad())?.fouten], [true, 0]);
    const tegelijk = await Promise.all(Array.from({ length: 9 }, () => inlog('111112')));
    R.check('v6.18.0 slot: negen fouten tegelijk → hoogstens vijf pogingen, de rest op slot',
      [tegelijk.filter(x => x.fout === 'PERMISSION_DENIED').length <= 5, tegelijk.some(x => x.fout === 'RESOURCE_EXHAUSTED' || x.fout === 'INTERNAL')], [true, true]);
    for (let i = 0; i < 5; i++) await inlog('111112');   // v6.19.3: vol maken als er pogingen zijn afgewezen
    R.check('v6.18.0 slot: ook de goede code werkt nu niet', (await inlog('482913'))?.fout, 'RESOURCE_EXHAUSTED');
    const ww = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: mail, password: 'geheim99', returnSecureToken: true }) });
    R.check('v6.18.0 slot: het wachtwoord blijft werken', !!(await ww.json()).idToken, true);
    await db.doc(`pincodes/${PIET}`).update({ laatsteFout: Date.now() - 16 * 60000 });
    R.check('v6.18.0 slot: na een kwartier weer open', !!(await inlog('482913'))?.customToken, true);

    await db.doc(`spelers/${PIET}`).update({ rol: 'coordinator' });
    R.check('v6.19.1 pincode: wie coördinator wordt, houdt zijn pincode', !!(await inlog('482913'))?.customToken, true);
    for (const rol of ['coordinator', 'toernooileider', 'beheerder']) {
      await db.doc(`spelers/${PIET}`).update({ rol });
      await roepAan('zetPincode', { pin: '482913' }, tokenPiet);
      for (let i = 0; i < 4; i++) await inlog('111112');
      await db.doc(`pincodes/${PIET}`).update({ laatsteFout: Date.now() - 86400000 });
      const vijfde = await inlog('111112');
      R.check(`v6.19.1 streng slot (${rol}): de vijfde fout, ook een dag later → vervallen`, [vijfde?.fout, /vervallen/.test(vijfde?.bericht || ''), await blad(), await vlag()], ['RESOURCE_EXHAUSTED', true, undefined, false]);
      R.check(`v6.19.1 streng slot (${rol}): de goede code werkt niet meer`, (await inlog('482913'))?.fout, 'PERMISSION_DENIED');
    }
    await roepAan('zetPincode', { pin: '482913' }, tokenPiet);
    await inlog('111112'); await inlog('482913');
    R.check('v6.19.1 streng slot: een goede inlog zet de teller op nul', (await blad())?.fouten, 0);
    const veel = await Promise.all(Array.from({ length: 12 }, () => inlog('111112')));
    // v6.19.3: bij veel pogingen tegelijk wijst de database er soms een af
    // (ABORTED) vóór er naar de code gekeken is; die telt niet en verraadt niets.
    // Wat telt: elke BEANTWOORDE poging is geteld, en bij vijf is het dicht.
    const over = await blad();
    R.check('v6.19.1 streng slot: twaalf tegelijk → geen enkele binnen, elke beantwoorde geteld',
      [veel.some(x => x.customToken), !over || (over.fouten < 5 && veel.filter(x => x.fout === 'PERMISSION_DENIED').length <= over.fouten)], [false, true]);
    for (let i = over?.fouten || 5; i < 5; i++) await inlog('111112');
    R.check('v6.19.1 streng slot: bij de vijfde is hij vervallen', await blad(), undefined);
    await db.doc(`spelers/${PIET}`).update({ rol: 'speler' });

    await roepAan('resetSpelerWachtwoord', { targetUid: PIET }, tokenBeh);
    R.check('v6.18.0 reset: de pincode is gewist', [await blad(), await vlag(), (await inlog('482913'))?.fout], [undefined, false, 'PERMISSION_DENIED']);
    const mis = await probeer(() => roepAan('voltooiEersteLogin', { nieuwWachtwoord: 'nieuw1234', hcp: 9, pincode: '000000' }, tokenPiet));
    R.check('v6.18.0 eerste login: te makkelijke code → niets half gedaan', [mis?.fout, (await db.doc(`spelers/${PIET}`).get()).data()?.eersteLogin], ['INVALID_ARGUMENT', true]);
    await roepAan('voltooiEersteLogin', { nieuwWachtwoord: 'nieuw1234', hcp: 9, pincode: '735190' }, tokenPiet);
    R.check('v6.18.0 eerste login: nieuwe pincode werkt meteen', !!(await inlog('735190'))?.customToken, true);
    await roepAan('verwijderSpeler', { uid: PIET }, tokenBeh);
    R.check('v6.18.0 speler verwijderd: pincode weg', [await blad(), (await inlog('735190'))?.fout], [undefined, 'PERMISSION_DENIED']);
    await getAuth().deleteUser(PIET).catch(() => {});
  }

  // ══ v6.12.0 (route stap 4b): spelers, accounts en registreren via de server ══
  // Wie wat mag blijft zoals de regels het nu toelaten (profielen: de
  // beheerder). Registreren gaat zonder inlog; de server leest zelf het
  // beginwachtwoord (op 6.11.0 mislukte dat met de regels aan).
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    const inloggenMet = async (email, password) => {
      const resp = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
      return !!(await resp.json()).idToken;
    };
    const ladderVan = async (id = 'mp') => (await db.doc(`ladders/${id}`).get()).data() || {};
    const laatsteLog = async (id = 'mp') => (await db.collection(`ladders/${id}/gebeurtenissen`).get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr).at(-1);
    const bestaatInlog = async (uidOfMail) => !!(await (uidOfMail.includes('@') ? getAuth().getUserByEmail(uidOfMail) : getAuth().getUser(uidOfMail)).catch(() => null));
    await zetLadderKlaar();
    await db.doc('ladder/config').set({ initieelWachtwoord: 'begin123', uiStijl: 'club' });
    await db.doc('ladders/heren').set({ naam: 'Heren', spelerIds: [], uitslagen: [], config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    await db.doc(`spelers/${BUITEN}`).update({ rol: 'coordinator' });   // Bas is in dit blok coördinator

    // ── Speler maken (venster "Speler toevoegen") ──
    const kimIn = { voornaam: 'Kim', achternaam: 'van Nieuw', hcp: 14, ladderIds: ['mp', 'heren', 'bestaat_niet'] };
    R.check('v6.12.0 speler maken: een speler mag niet', (await probeer(() => roepAan('maakSpeler', kimIn, tokenA)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.12.0 speler maken: een coördinator mag niet (zoals de regels nu)', (await probeer(() => roepAan('maakSpeler', kimIn, tokenBui)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.12.0 speler maken: niet in de testomgeving', (await probeer(() => roepAan('maakSpeler', { ...kimIn, isTest: true }, tokenBeh)))?.fout, 'FAILED_PRECONDITION');
    R.check('v6.12.0 speler maken: na de weigeringen bestaat er geen inlog', await bestaatInlog('kim.vannieuw@mpladder.stb'), false);
    const sp = await roepAan('maakSpeler', kimIn, tokenBeh);
    R.check('v6.12.0 speler maken: inlognaam uit de naam, beginwachtwoord terug', [sp?.email, sp?.wachtwoord], ['kim.vannieuw@MPladder.stb', 'begin123']);
    R.check('v6.12.0 speler maken: in twee ladders, de onbekende gemeld', [sp?.ladders, sp?.mislukt], [2, ['bestaat_niet']]);
    const kim = (await db.doc(`spelers/${sp.uid}`).get()).data() || {};
    R.check('v6.12.0 speler maken: het profiel', [kim.uid, kim.naam, kim.rol, kim.hcp, kim.eersteLogin], [sp.uid, 'Kim van Nieuw', 'speler', 14, true]);
    R.check('v6.12.0 speler maken: inloggen met het beginwachtwoord lukt', await inloggenMet('kim.vannieuw@MPladder.stb', 'begin123'), true);
    const mpK = await ladderVan();
    R.check('v6.12.0 speler maken: onderaan in MP, met een logboekregel',
      [mpK.spelerIds.at(-1), (await db.doc(`ladders/mp/standen/${sp.uid}`).get()).data()?.rank, (await laatsteLog())?.soort], [sp.uid, 4, 'leden']);
    R.check('v6.12.0 speler maken: dezelfde naam nog eens geweigerd', (await probeer(() => roepAan('maakSpeler', kimIn, tokenBeh)))?.fout, 'ALREADY_EXISTS');
    R.check('v6.12.0 speler maken: ongeldige handicap geweigerd', (await probeer(() => roepAan('maakSpeler', { voornaam: 'Lo', achternaam: 'Raar', hcp: 99 }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');

    // ── Account maken (venster "Account toevoegen") ──
    const ac = await roepAan('maakSpeler', { vorm: 'account', email: ' Toon@Voorbeeld.nl ', wachtwoord: 'eigen99', rol: 'coordinator' }, tokenBeh);
    const toon = (await db.doc(`spelers/${ac.uid}`).get()).data() || {};
    R.check('v6.12.0 account maken: zoals het venster (naam uit het adres, hcp 0, geen eersteLogin, geen wachtwoord terug)',
      [toon.naam, toon.email, toon.rol, toon.hcp, toon.eersteLogin, ac.wachtwoord], ['toon', 'toon@voorbeeld.nl', 'coordinator', 0, undefined, undefined]);
    R.check('v6.12.0 account maken: inloggen met het gekozen wachtwoord', await inloggenMet('toon@voorbeeld.nl', 'eigen99'), true);
    R.check('v6.12.0 account maken: onbekende rol geweigerd',
      (await probeer(() => roepAan('maakSpeler', { vorm: 'account', email: 'x@y.nl', wachtwoord: 'eigen99', rol: 'baas' }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');

    // ── Speler wijzigen ──
    R.check('v6.12.0 wijzigen: een coördinator mag niet', (await probeer(() => roepAan('wijzigSpeler', { uid: SPELER_A, naam: 'X' }, tokenBui)))?.fout, 'PERMISSION_DENIED');
    await db.doc(`ladders/mp/standen/${SPELER_A}`).set({ hcp: 10 }, { merge: true });
    const standA = (await db.doc(`ladders/mp/standen/${SPELER_A}`).get()).data();
    await roepAan('wijzigSpeler', { uid: SPELER_A, naam: 'Anna B', hcp: 7, rol: 'coordinator' }, tokenBeh);
    const anna = (await db.doc(`spelers/${SPELER_A}`).get()).data() || {};
    R.check('v6.12.0 wijzigen: naam, handicap en rol', [anna.naam, anna.hcp, anna.rol], ['Anna B', 7, 'coordinator']);
    R.check('v6.12.0 wijzigen: de handicap ook in de standregel, verder niets', (await db.doc(`ladders/mp/standen/${SPELER_A}`).get()).data(), { ...standA, hcp: 7 });
    await roepAan('wijzigSpeler', { uid: SPELER_A, hcp: 8 }, tokenBeh);
    const anna2 = (await db.doc(`spelers/${SPELER_A}`).get()).data() || {};
    R.check('v6.12.0 wijzigen: alleen het meegegeven veld', [anna2.naam, anna2.hcp, anna2.rol], ['Anna B', 8, 'coordinator']);
    R.check('v6.12.0 wijzigen: onbekende speler', (await probeer(() => roepAan('wijzigSpeler', { uid: 'bestaat_niet_0000', naam: 'X' }, tokenBeh)))?.fout, 'NOT_FOUND');
    await db.doc(`spelers/${SPELER_A}`).update({ rol: 'speler', naam: 'Anna' });

    // ── Speler verwijderen (Kim heeft een lopende partij in MP) ──
    await db.doc('ladders/mp').update({ actievePartijen: [{ partijId: 'p_kim', spelers: [{ uid: sp.uid }, { uid: SPELER_C }] }] });
    await db.doc('ladders/mp/partijen/p_kim').set({ status: 'actief', spelers: [{ uid: sp.uid }, { uid: SPELER_C }] });
    R.check('v6.12.0 verwijderen: een coördinator mag niet', (await probeer(() => roepAan('verwijderSpeler', { uid: sp.uid }, tokenBui)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.12.0 verwijderen: jezelf niet', (await probeer(() => roepAan('verwijderSpeler', { uid: BEHEERDER }, tokenBeh)))?.fout, 'FAILED_PRECONDITION');
    const weg = await roepAan('verwijderSpeler', { uid: sp.uid }, tokenBeh);
    R.check('v6.12.0 verwijderen: uit twee ladders', weg?.ladders, 2);
    const mpW = await ladderVan();
    R.check('v6.12.0 verwijderen: uit MP, stand weg, de rest 1..3, partij geannuleerd, profiel weg',
      [mpW.spelerIds.includes(sp.uid), (await db.doc(`ladders/mp/standen/${sp.uid}`).get()).exists,
        (await db.collection('ladders/mp/standen').get()).docs.map(d => d.data().rank).sort(), (mpW.actievePartijen || []).length,
        (await db.doc('ladders/mp/partijen/p_kim').get()).data()?.status, (await db.doc(`spelers/${sp.uid}`).get()).exists],
      [false, false, [1, 2, 3], 0, 'geannuleerd', false]);
    R.check('v6.12.0 verwijderen: het inlogaccount blijft (dat haalt Sierk zelf weg)', await bestaatInlog(sp.uid), true);

    // ── Gastprofiel opruimen ──
    const GT = 'gast_toernooi_00000000', GR = 'gast_ronde_000000000000';
    await db.doc(`spelers/${GT}`).set({ naam: 'Gast T', rol: 'speler', toernooiGast: true, email: 'gast.t@mpladder.stb' });
    await getAuth().createUser({ uid: GT, email: 'gast.t@mpladder.stb', password: 'gast123' });
    await db.doc(`spelers/${GR}`).set({ naam: 'Gast R', rol: 'speler', rondeGast: true });
    R.check('v6.12.0 gast: een clublid is geen gast → er gebeurt niets', (await probeer(() => roepAan('ruimGastProfielOp', { uid: SPELER_C }, tokenBeh)))?.fout, 'FAILED_PRECONDITION');
    R.check('v6.12.0 gast: een speler mag niet', (await probeer(() => roepAan('ruimGastProfielOp', { uid: GT }, tokenA)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.12.0 gast: een rondegast niet door de coördinator (zoals de regels)', (await probeer(() => roepAan('ruimGastProfielOp', { uid: GR }, tokenBui)))?.fout, 'PERMISSION_DENIED');
    await db.doc('ladders/heren').update({ spelerIds: [GR] });
    R.check('v6.12.0 gast: in een ladder → er gebeurt niets', (await probeer(() => roepAan('ruimGastProfielOp', { uid: GR }, tokenBeh)))?.fout, 'FAILED_PRECONDITION');
    await db.doc('ladders/heren').update({ spelerIds: [] });
    const g1 = await roepAan('ruimGastProfielOp', { uid: GT }, tokenBui);
    R.check('v6.12.0 gast: toernooigast door de coördinator, profiel en inlog weg',
      [g1?.inlogWeg, (await db.doc(`spelers/${GT}`).get()).exists, await bestaatInlog(GT)], [true, false, false]);
    const g2 = await roepAan('ruimGastProfielOp', { uid: GR }, tokenBeh);
    R.check('v6.12.0 gast: rondegast door de beheerder (geen inlog)', [g2?.inlogWeg, (await db.doc(`spelers/${GR}`).get()).exists], [false, false]);

    // ── Clubinstellingen ──
    R.check('v6.12.0 club: een coördinator mag niet', (await probeer(() => roepAan('zetClubInstelling', { uiStijl: 'papier' }, tokenBui)))?.fout, 'PERMISSION_DENIED');
    R.check('v6.12.0 club: te kort wachtwoord geweigerd', (await probeer(() => roepAan('zetClubInstelling', { initieelWachtwoord: 'kort' }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.12.0 club: onbekende stijl geweigerd', (await probeer(() => roepAan('zetClubInstelling', { uiStijl: 'paars' }, tokenBeh)))?.fout, 'INVALID_ARGUMENT');
    await roepAan('zetClubInstelling', { initieelWachtwoord: ' nieuw456 ' }, tokenBeh);
    await roepAan('zetClubInstelling', { uiStijl: 'papier' }, tokenBeh);
    R.check('v6.12.0 club: alleen die velden', (await db.doc('ladder/config').get()).data(), { initieelWachtwoord: 'nieuw456', uiStijl: 'papier' });

    // ── Uitnodiging en registreren ──
    R.check('v6.12.0 uitnodiging: een speler mag niet', (await probeer(() => roepAan('maakUitnodiging', { ladderId: 'mp' }, tokenA)))?.fout, 'PERMISSION_DENIED');
    const inv = await roepAan('maakUitnodiging', { ladderId: 'mp' }, tokenBui);
    const invDoc = (await db.doc('ladder/invite_mp').get()).data() || {};
    R.check('v6.12.0 uitnodiging: 14 dagen, 10 registraties, teller 0, code van 24 tekens',
      [invDoc.token === inv.token, inv.token.length, Math.round((invDoc.verloopt - Date.now()) / 86400000), invDoc.maxGebruik, invDoc.gebruik, invDoc.ladderNaam],
      [true, 24, 14, 10, 0, 'MP']);
    const reg = (extra = {}) => roepAan('registreerViaUitnodiging', { ladderId: 'mp', token: inv.token, voornaam: 'Rita', achternaam: 'Registreer', akkoord: true, ...extra });
    R.check('v6.12.0 registreren: verkeerde code geweigerd', (await probeer(() => reg({ token: 'fout' })))?.fout, 'PERMISSION_DENIED');
    R.check('v6.12.0 registreren: zonder akkoord geweigerd', (await probeer(() => reg({ akkoord: false })))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.12.0 registreren: na de weigeringen bestaat er geen inlog', await bestaatInlog('rita.registreer@mpladder.stb'), false);
    const r1 = await reg();   // zonder inlog
    R.check('v6.12.0 registreren: zonder inlog gelukt, met inlognaam en beginwachtwoord',
      [r1?.email, r1?.wachtwoord, r1?.inLadder, r1?.ladderNaam], ['rita.registreer@MPladder.stb', 'nieuw456', true, 'MP']);
    const rita = (await getAuth().getUserByEmail('rita.registreer@mpladder.stb')).uid;
    const ritaP = (await db.doc(`spelers/${rita}`).get()).data() || {};
    R.check('v6.12.0 registreren: profiel met eersteLogin en hcp 10', [ritaP.naam, ritaP.rol, ritaP.hcp, ritaP.eersteLogin], ['Rita Registreer', 'speler', 10, true]);
    R.check('v6.12.0 registreren: inloggen met het beginwachtwoord lukt', await inloggenMet('rita.registreer@MPladder.stb', 'nieuw456'), true);
    const mpR = await ladderVan();
    const logR = await laatsteLog();
    R.check('v6.12.0 registreren: onderaan in MP, teller 1, logboekregel door de nieuwkomer',
      [mpR.spelerIds.at(-1), (await db.doc(`ladders/mp/standen/${rita}`).get()).data()?.rank, (await db.doc('ladder/invite_mp').get()).data()?.gebruik, logR?.soort, logR?.door, logR?.erbij],
      [rita, mpR.spelerIds.length, 1, 'leden', rita, [rita]]);
    R.check('v6.12.0 registreren: dezelfde naam nog eens geweigerd', (await probeer(() => reg()))?.fout, 'ALREADY_EXISTS');
    await db.doc('ladder/invite_mp').update({ gebruik: 10 });
    R.check('v6.12.0 registreren: opgebruikte uitnodiging geweigerd', (await probeer(() => reg({ voornaam: 'Sem' })))?.fout, 'PERMISSION_DENIED');
    await db.doc('ladder/invite_mp').update({ gebruik: 0, verloopt: Date.now() - 1000 });
    R.check('v6.12.0 registreren: verlopen uitnodiging geweigerd', (await probeer(() => reg({ voornaam: 'Sem' })))?.fout, 'PERMISSION_DENIED');
    R.check('v6.12.0 registreren: na de weigeringen geen account voor Sem', await bestaatInlog('sem.registreer@mpladder.stb'), false);
    await db.doc(`spelers/${BUITEN}`).update({ rol: 'speler' });
  }

  // ══ v6.13.0 (route stap 4c): banen en oude scorekaarten via de server ══
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    await zetLadderKlaar();
    await db.doc(`spelers/${BUITEN}`).update({ rol: 'coordinator' });   // Bas is in dit blok coördinator
    const H18 = Array.from({ length: 18 }, (_, i) => ({ par: 4, si: i + 1 }));
    await db.doc('ladder/banen').set({ lijst: [{ naam: 'De Goyer', holes: H18, aangemaakt_door: 'systeem' }], extra: 'blijft' });
    const banen = async () => ((await db.doc('ladder/banen').get()).data() || {});

    // ── Baan toevoegen: iedere ingelogde speler ──
    R.check('v6.13.0 baan: zonder inlog geweigerd', (await probeer(() => roepAan('voegBaanToe', { naam: 'X', holes: H18 })))?.fout, 'UNAUTHENTICATED');
    const b1 = await roepAan('voegBaanToe', { naam: 'Proefbaan', holes: H18.slice(0, 9) }, tokenA);
    const na1 = await banen();
    R.check('v6.13.0 baan: een speler voegt er één toe, de rest blijft',
      [na1.lijst.map(b => b.naam), na1.lijst[1].holes.length, na1.lijst[1].aangemaakt_door, na1.extra, b1?.lijst?.length], [['De Goyer', 'Proefbaan'], 9, 'Anna', 'blijft', 2]);
    R.check('v6.13.0 baan: dezelfde naam (andere hoofdletters) geweigerd', (await probeer(() => roepAan('voegBaanToe', { naam: 'proefBAAN', holes: H18 }, tokenB)))?.fout, 'ALREADY_EXISTS');
    R.check('v6.13.0 baan: zonder naam geweigerd', (await probeer(() => roepAan('voegBaanToe', { naam: ' ', holes: H18 }, tokenA)))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.13.0 baan: ongeldige par geweigerd', (await probeer(() => roepAan('voegBaanToe', { naam: 'Raar', holes: [{ par: 9, si: 1 }] }, tokenA)))?.fout, 'INVALID_ARGUMENT');
    R.check('v6.13.0 baan: 19 holes geweigerd', (await probeer(() => roepAan('voegBaanToe', { naam: 'Lang', holes: [...H18, { par: 4, si: 1 }] }, tokenA)))?.fout, 'INVALID_ARGUMENT');
    // Twee tegelijk: allebei erbij, niets overschreven.
    await Promise.all([roepAan('voegBaanToe', { naam: 'Tegelijk 1', holes: H18 }, tokenA), roepAan('voegBaanToe', { naam: 'Tegelijk 2', holes: H18 }, tokenB)]);
    R.check('v6.13.0 baan: twee tegelijk toegevoegd, allebei bewaard', (await banen()).lijst.map(b => b.naam).sort(), ['De Goyer', 'Proefbaan', 'Tegelijk 1', 'Tegelijk 2']);

    // ── Baan verwijderen: de coördinator ──
    R.check('v6.13.0 baan weg: een speler mag niet', (await probeer(() => roepAan('verwijderBaan', { naam: 'Proefbaan' }, tokenA)))?.fout, 'PERMISSION_DENIED');
    const w1 = await roepAan('verwijderBaan', { naam: 'Proefbaan' }, tokenBui);
    R.check('v6.13.0 baan weg: alleen die ene', [w1?.gevonden, (await banen()).lijst.map(b => b.naam).sort(), (await banen()).extra], [true, ['De Goyer', 'Tegelijk 1', 'Tegelijk 2'], 'blijft']);
    const w2 = await roepAan('verwijderBaan', { naam: 'Bestaat niet' }, tokenBui);
    R.check('v6.13.0 baan weg: onbekende naam verandert niets', [w2?.gevonden, (await banen()).lijst.length], [false, 3]);

    // ── Oude scorekaarten ──
    const dag = 24 * 60 * 60 * 1000;
    await db.doc('uitslagen/kaart_oud').set({ ladderId: 'mp', timestamp: Date.now() - 31 * dag });
    await db.doc('uitslagen/kaart_nieuw').set({ ladderId: 'mp', timestamp: Date.now() - 29 * dag });
    R.check('v6.13.0 scorekaarten: een speler mag niet', (await probeer(() => roepAan('ruimOudeScorekaartenOp', {}, tokenA)))?.fout, 'PERMISSION_DENIED');
    const r1 = await roepAan('ruimOudeScorekaartenOp', {}, tokenBui);
    R.check('v6.13.0 scorekaarten: ouder dan 30 dagen weg, jonger blijft',
      [r1?.verwijderd, (await db.doc('uitslagen/kaart_oud').get()).exists, (await db.doc('uitslagen/kaart_nieuw').get()).exists], [1, false, true]);
    await db.doc(`spelers/${BUITEN}`).update({ rol: 'speler' });
  }

  // ══ v6.13.1: de knock-out is weg — een nieuwe ladder is altijd ranking ══
  {
    await zetLadderKlaar();
    await roepAan('maakLadder', { id: 'ko_proef_1', naam: 'KO proef', type: 'knockout' }, tokenBeh);
    R.check('v6.13.1 ladder: type knockout gevraagd → ranking gemaakt', (await db.doc('ladders/ko_proef_1').get()).data()?.type, 'ranking');
  }

  // ══ v6.14.0 (evaluatie 7 dec 2026, J): de uitnodigingslink via de server ══
  {
    await zetLadderKlaar();
    const ctl = (extra = {}) => roepAan('controleerUitnodiging', { ladderId: 'mp', token: 'goedecode', ...extra });
    await db.doc('ladder/invite_mp').set({ token: 'goedecode', verloopt: Date.now() + 3600000, gebruik: 2, maxGebruik: 10, ladderNaam: 'MP' });
    const ok = await ctl();
    R.check('v6.14.0 J: geldige link, zonder inlog', [ok?.geldig, ok?.opgebruikt, ok?.ladderNaam], [true, false, 'MP']);
    R.check('v6.14.0 J: de code zelf komt niet terug', JSON.stringify(ok).includes('goedecode'), false);
    R.check('v6.14.0 J: verkeerde code', [(await ctl({ token: 'fout' }))?.geldig, (await ctl({ token: 'fout' }))?.ladderNaam], [false, undefined]);
    R.check('v6.14.0 J: onbekende ladder', (await ctl({ ladderId: 'bestaat_niet' }))?.geldig, false);
    await db.doc('ladder/invite_mp').update({ gebruik: 10 });
    const op = await ctl();
    R.check('v6.14.0 J: opgebruikt', [op?.geldig, op?.opgebruikt, op?.ladderNaam], [false, true, null]);
    await db.doc('ladder/invite_mp').update({ gebruik: 0, verloopt: Date.now() - 1000 });
    R.check('v6.14.0 J: verlopen', (await ctl())?.geldig, false);
    R.check('v6.14.0 J: zonder code', (await roepAan('controleerUitnodiging', { ladderId: 'mp' }))?.geldig, false);
  }

  // ══ v6.19.0: het avondbericht (zonder internet: Claude en Telegram nagespeeld) ══
  {
    const { avondberichtVoorLadder } = require('../../functions/avondbericht.js');
    await zetLadderKlaar();
    const nu = Date.now(), post = [];
    let antwoord = 'Bram won van Anna met 3&2 en klom van plek 2 naar plek 1.', vragen = 0, stuk = false;
    const draai = (t = nu) => avondberichtVoorLadder({ fs: db, ladderId: 'mp', nu: t,
      vraagClaude: async () => { vragen++; if (antwoord === null) throw new Error('weg'); return antwoord; },
      stuurTelegram: async (foto, tekst) => { if (stuk) throw new Error('Telegram niet bereikbaar'); post.push({ foto, tekst }); } });
    const uitslag = (id, ts) => ({ partijId: id, scoreTs: ts, teltMee: true, spelerUids: [SPELER_A, SPELER_B],
      matchups: [{ a: 'Anna', b: 'Bram', winnaar: 'Bram', score: '3&2' }], matchupUids: [{ a: SPELER_A, b: SPELER_B, winnaar: SPELER_B }] });
    R.check('v6.19.0 avond: geen uitslagen → geen bericht', [await draai(), post.length], [null, 0]);
    const lref = db.doc('ladders/mp');
    await lref.collection('gebeurtenissen').add({ nr: 1, op: nu - 7200000, soort: 'x', stand: [{ uid: SPELER_A, rank: 1 }, { uid: SPELER_B, rank: 2 }, { uid: SPELER_C, rank: 3 }] });
    await lref.collection('gebeurtenissen').add({ nr: 2, op: nu - 3600000, soort: 'partij', stand: [{ uid: SPELER_B, rank: 1 }, { uid: SPELER_A, rank: 2 }, { uid: SPELER_C, rank: 3 }] });
    await db.doc(`ladders/mp/standen/${SPELER_A}`).update({ rank: 2 });
    await db.doc(`ladders/mp/standen/${SPELER_B}`).update({ rank: 1 });
    await lref.update({ uitslagen: [uitslag('oud', nu - 5 * 86400000), uitslag('n1', nu - 3600000)] });
    stuk = true;
    await draai().then(() => 0, () => 0);
    R.check('v6.19.0 avond: versturen mislukt → niets onthouden, morgen opnieuw', (await db.doc('avondberichten/mp').get()).exists, false);
    stuk = false;
    R.check('v6.19.0 avond: één bericht met de tekst van Claude', [await draai(), post.length], [{ uitslagen: 1, bron: 'claude' }, 1]);
    R.check('v6.19.0 avond: een echte foto en één kopieerblok', [post[0]?.foto?.subarray(1, 4).toString(), /^<pre>⛳ \*Ladder MP, [^*]+\*\n\nBram won van Anna met 3&amp;2 .*<\/pre>$/s.test(post[0]?.tekst || '')], ['PNG', true]);
    R.check('v6.19.0 avond: dezelfde uitslag komt niet nog eens', [await draai(nu + 86400000), post.length], [null, 1]);
    await lref.update({ uitslagen: [uitslag('oud', nu - 5 * 86400000), uitslag('n1', nu - 3600000), { ...uitslag('laat', nu - 9 * 86400000), toegevoegdOp: nu + 1000 }] });
    antwoord = 'Bram staat nu op plek 7, wie durft?'; vragen = 0;
    R.check('v6.19.0 avond: later ingevuld gaat mee; onjuiste tekst → twee pogingen, dan de lijst',
      [await draai(nu + 86400000), vragen, /\n\nBram won van Anna met 3&amp;2<\/pre>$/.test(post[1]?.tekst || '')], [{ uitslagen: 1, bron: 'lijst' }, 2, true]);
    await lref.update({ uitslagen: [uitslag('n4', nu)], 'config.avondbericht': false });
    R.check('v6.19.0 avond: uitgezet bij Instellingen → niets', [await draai(nu + 86400000), post.length], [null, 2]);
    // ── v6.21.0: de knop "Stuur nu" ──
    const knop = (t = nu) => avondberichtVoorLadder({ fs: db, ladderId: 'mp', nu: t, nuSturen: true,
      vraagClaude: async () => antwoord, stuurTelegram: async (foto, tekst) => { if (stuk) throw new Error('Telegram niet bereikbaar'); post.push({ foto, tekst }); } });
    antwoord = null;
    R.check('v6.21.0 nu: werkt ook als het avondbericht uit staat', [await knop(nu + 1000), post.length], [{ uitslagen: 1, bron: 'lijst' }, 3]);
    R.check('v6.21.0 nu: niets nieuws → de vorige uitslagen nog eens', [await knop(nu + 2000), post.length, post[3]?.tekst === post[2]?.tekst], [{ uitslagen: 1, bron: 'lijst', opnieuw: true }, 4, true]);
    await lref.update({ 'config.avondbericht': true });
    R.check('v6.21.0 nu: om 21:30 komt dat niet nog eens', [await draai(nu + 3000), post.length], [null, 4]);
    await lref.update({ uitslagen: [uitslag('n4', nu), uitslag('n5', nu + 100)] });
    stuk = true; await knop(nu + 4000).then(() => 0, () => 0); stuk = false;
    R.check('v6.21.0 nu: mislukt versturen telt niet als gemeld', [await draai(nu + 5000), post.length], [{ uitslagen: 1, bron: 'lijst' }, 5]);
    const kn = async (data, token) => { try { return await roepAan('stuurLadderbericht', data, token); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    R.check('v6.21.0 nu: speler en niet-ingelogd mogen het niet', [(await kn({ ladderId: 'mp' }, tokenA)).fout, (await kn({ ladderId: 'mp' }, null)).fout], ['PERMISSION_DENIED', 'UNAUTHENTICATED']);
    R.check('v6.21.0 nu: vanaf de testomgeving niets', /testomgeving/.test((await kn({ ladderId: 'mp', isTest: true }, tokenBeh)).bericht), true);
    await lref.update({ uitslagen: [] });
    R.check('v6.21.0 nu: een ladder zonder uitslagen zegt dat', /nog geen uitslagen/.test((await kn({ ladderId: 'mp' }, tokenBeh)).bericht), true);
    const lijstTekst = post.map(x => x.tekst).join('');
    R.check('v6.19.0 avond: blijft kort', post.every(x => x.tekst.length <= 1024) && !lijstTekst.includes('undefined'), true);
  }

  // ══ v6.19.2: de tellers van de toernooi-pincode en de horloge-PIN tellen echt ══
  {
    const probeer = async fn => { try { return await fn(); } catch (e) { return { fout: e.status || e.message, bericht: e.message }; } };
    await zetLadderKlaar();
    const hash = (x) => require('crypto').createHash('sha256').update(String(x)).digest('hex');
    const namen = [SPELER_A, SPELER_B, SPELER_C, BUITEN];
    await db.doc('toernooien/t_slot').set({ naam: 'Slot', status: 'actief', spelers: namen.map(uid => ({ uid, naam: uid })) });
    await roepAan('maakWatchPin', {}, tokenA);
    const watchHash = Object.keys((await db.doc('ladder/watchPins').get()).data())[0];
    const pinHash = watchHash.length === 64 ? hash('4821') : null;
    await db.doc('toernooien/t_slot/beheer/gastlogin').set({ pinHash });
    const wissel = (uid, pin) => probeer(() => roepAan('wisselToernooiPin', { toernooiId: 't_slot', spelerUid: uid, pin }, null));
    const teller = async () => (await db.doc('toernooien/t_slot/beheer/pinPogingen').get()).data();
    R.check('v6.19.2 toernooi: de goede code werkt', !!(await wissel(SPELER_A, '4821'))?.customToken, true);
    for (let i = 0; i < 4; i++) await wissel(SPELER_A, '1111');
    R.check('v6.19.2 toernooi: vier fouten worden geteld', (await teller())?.fouten, 4);
    R.check('v6.19.2 toernooi: goed inloggen zet de naam op nul', [!!(await wissel(SPELER_A, '4821'))?.customToken, (await teller())?.perNaam?.[SPELER_A]], [true, undefined]);
    const veel = await Promise.all(Array.from({ length: 9 }, () => wissel(SPELER_A, '1111')));
    const naVeel = (await teller())?.perNaam?.[SPELER_A] || 0, beantwoord = veel.filter(x => x.fout === 'PERMISSION_DENIED').length;
    R.check('v6.19.2 toernooi: negen tegelijk → nooit meer dan vijf, elke beantwoorde geteld', [naVeel <= 5, beantwoord <= naVeel], [true, true]);
    for (let i = naVeel; i < 5; i++) await wissel(SPELER_A, '1111');
    R.check('v6.19.2 toernooi: bij vijf op deze naam dicht', [(await teller())?.perNaam?.[SPELER_A], (await wissel(SPELER_A, '1111'))?.fout], [5, 'RESOURCE_EXHAUSTED']);
    R.check('v6.19.2 toernooi: ook de goede code werkt nu niet op die naam', /op deze naam/.test((await wissel(SPELER_A, '4821'))?.bericht || ''), true);
    R.check('v6.19.2 toernooi: een andere naam gewoon wel', !!(await wissel(SPELER_B, '4821'))?.customToken, true);
    await db.doc('toernooien/t_slot/beheer/pinPogingen').update({ fouten: 29 });
    await wissel(SPELER_C, '1111');
    R.check('v6.19.2 toernooi: na 30 fouten is het voor iedereen dicht', (await wissel(SPELER_B, '4821'))?.fout, 'RESOURCE_EXHAUSTED');
    await db.doc('toernooien/t_slot/beheer/pinPogingen').update({ venster: Date.now() - 11 * 60000 });
    R.check('v6.19.2 toernooi: na tien minuten weer open', [!!(await wissel(SPELER_B, '4821'))?.customToken, !!(await wissel(SPELER_A, '4821'))?.customToken], [true, true]);

    const watch = (pin) => probeer(() => roepAan('wisselWatchPin', { pin }, null));
    await db.doc('ladder/watchPinPogingen').delete();
    const { pin } = await roepAan('maakWatchPin', {}, tokenA);
    const mis = pin === '000000' ? '000001' : '000000';
    for (let i = 0; i < 20; i++) await watch(mis);
    R.check('v6.19.2 horloge: twintig fouten geteld, dan dicht, ook voor de goede code', [(await db.doc('ladder/watchPinPogingen').get()).data()?.fouten, (await watch(pin))?.fout], [20, 'RESOURCE_EXHAUSTED']);
    await db.doc('ladder/watchPinPogingen').update({ venster: Date.now() - 11 * 60000 });
    R.check('v6.19.2 horloge: na tien minuten weer open', !!(await watch(pin))?.customToken, true);
    await db.doc('ladder/watchPinPogingen').delete();
  }

  return toonRapport(R);
}

main()
  .then(fouten => process.exit(fouten ? 1 : 0))
  .catch(e => { console.error('\n Functietests konden niet draaien:\n', e); process.exit(1); });
