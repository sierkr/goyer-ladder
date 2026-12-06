// ============================================================
//  Snapshot vóór "Activiteit nu verwerken" — automatische tests (v6.2.1)
// ============================================================
//  WAAROM DEZE SUITE BESTAAT
//
//  Sierk, 1 november 2026: "bij klikken activiteit nu verwerken moet
//  automatisch een snapshot gemaakt worden". Met "Spelers zonder partijen
//  onderaan" (v6.2.0) kan die knop de halve ladder omgooien, en de schakelaar
//  weer uitzetten zet niemand terug. Er werd geen snapshot gemaakt; de enige
//  weg terug was een oudere snapshot, met alles wat daarna kwam erbij weg.
//
//  Deze suite legt vast:
//   - na OK komt EERST de snapshot, DAN pas de activiteitscorrectie;
//   - bij Annuleren gebeurt er niets;
//   - lukt de server niet, dan telt de terugval-snapshot (zonder punten);
//   - lukt geen van beide, dan wordt er NIETS verwerkt (BOUWNORMEN F5).
//
//  draaiActiviteitNu() en slaSnapshotOp() zijn ECHT
//  uit js/beheer.js geknipt (laadSnapshotKern in harnas.cjs).
// ============================================================
const { laadSnapshotKern, maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();

module.exports = (async () => {
  console.log('\n══ OK GEKLIKT ══\n');
  {
    const K = laadSnapshotKern();
    await K.draaiActiviteitNu();
    check('eerst de vraag, dan de snapshot, dan de correctie, dan tekenen',
      K._log, ['vraag', 'snapshot-server:Vóór activiteitscorrectie:mp', 'activiteit:mp', 'tekenen']);
    check('de melding zegt dat het klaar is',
      K._meldingen, ['Klaar — geen enkele speler verschoof']);
  }

  console.log('\n══ ANNULEREN ══\n');
  {
    const K = laadSnapshotKern();
    K._zetAntwoord(false);
    await K.draaiActiviteitNu();
    check('na Annuleren geen snapshot en geen correctie', K._log, ['vraag']);
  }

  console.log('\n══ SERVER NIET BEREIKBAAR ══\n');
  {
    const K = laadSnapshotKern();
    K._zetServerSnapshotFout(true);
    await K.draaiActiviteitNu();
    // v6.10.0 (route stap 4a): de app maakt geen eigen snapshot meer als de
    // server wegvalt. Dan geen snapshot, en dus ook geen correctie.
    check('geen terugval-snapshot meer: zonder server niets verwerkt', K._log, ['vraag']);
    check('en dat wordt gezegd', K._meldingen, ['Snapshot maken mislukt — er is niets verwerkt']);
  }

  console.log('\n══ GEEN SNAPSHOT MOGELIJK ══\n');
  {
    const K = laadSnapshotKern();
    K._zetServerSnapshotFout(true);
    K._zetClientSnapshotFout(true);
    await K.draaiActiviteitNu();
    //  ⚠ Dit is de kern: zonder snapshot niet verwerken.
    check('zonder snapshot wordt er niets verwerkt', K._log, ['vraag']);
    check('en dat wordt gezegd', K._meldingen, ['Snapshot maken mislukt — er is niets verwerkt']);
  }

  console.log('\n══ WAT slaSnapshotOp TERUGGEEFT ══\n');
  {
    const K = laadSnapshotKern();
    check('server gelukt → true', await K.slaSnapshotOp('x', 'mp'), true);
    K._zetServerSnapshotFout(true);
    check('v6.10.0: server mislukt → false (geen terugval meer)', await K.slaSnapshotOp('x', 'mp'), false);
    const L = laadSnapshotKern();
    L._zetLadders(null, null);
    check('geen ladder → false', await L.slaSnapshotOp('x', null), false);
  }

  // v6.5.6 (punt A): de snapshot na een partij is de stand NÁ die partij.
  // Sierk zette er op 5 dec 2026 een terug om de partij ongedaan te maken en
  // er veranderde niets. Oude snapshots heten "Partij: …"; het venster toont
  // ze als "Na partij: …". De rest blijft zoals hij was.
  console.log('\n══ NAAM IN HET VENSTER (v6.5.6) ══\n');
  {
    const K = laadSnapshotKern();
    check('oude "Partij: …" wordt "Na partij: …"',
      K.snapshotNaam('Partij: Erik Prillevitz vs Leo Lauw vs Simone'), 'Na partij: Erik Prillevitz vs Leo Lauw vs Simone');
    check('nieuwe "Na partij: …" blijft gelijk', K.snapshotNaam('Na partij: Anna vs Bram'), 'Na partij: Anna vs Bram');
    check('Eindstand blijft gelijk', K.snapshotNaam('Eindstand Seizoen 2027'), 'Eindstand Seizoen 2027');
    check('Beginstand blijft gelijk', K.snapshotNaam('Beginstand Seizoen 2027'), 'Beginstand Seizoen 2027');
    check('Vóór toernooi blijft gelijk', K.snapshotNaam('Vóór toernooi: Einde SEIZOEN 2026'), 'Vóór toernooi: Einde SEIZOEN 2026');
    check('"Partij" midden in de naam blijft gelijk', K.snapshotNaam('Handmatig — Partij: x'), 'Handmatig — Partij: x');
    check('geen naam → lege tekst', K.snapshotNaam(undefined), '');
  }

  // v6.5.7 (punt B en C): eerst zien wat terugzetten doet. Sierk, 5 dec 2026:
  // "wat heb ik aan snapshots als die niet werken" — hij zette een snapshot
  // terug die gelijk was aan de stand, en er veranderde niets.
  console.log('\n══ WIE VERSCHUIFT (v6.5.7) ══\n');
  {
    const K = laadSnapshotKern();
    // Nu: Erik 1, Leo 2, Qruun 3, Pieter 4 (na de partij). Vóór de partij:
    // Qruun 1, Pieter 2, Erik 3, Leo 4.
    const nu = { E: { rank: 1, partijen: 1, gewonnen: 0 }, L: { rank: 2, partijen: 1, gewonnen: 1 },
                 Q: { rank: 3, partijen: 0, gewonnen: 0 }, P: { rank: 4, partijen: 0, gewonnen: 0 } };
    const leden = ['E', 'L', 'Q', 'P'];
    const sp = (uid, naam, rank, partijen = 0, gewonnen = 0) => ({ uid, naam, rank, partijen, gewonnen });
    const voor = [sp('E', 'Erik', 3), sp('L', 'Leo', 4), sp('Q', 'Qruun', 1), sp('P', 'Pieter', 2)];
    const v = K.snapshotVerschil(voor, nu, leden, {});
    check('vóór de partij: vier spelers verschuiven, op nieuwe plek',
      v.verschuivingen.map(x => `${x.naam}:${x.van}>${x.naar}`), ['Qruun:3>1', 'Pieter:4>2', 'Erik:1>3', 'Leo:2>4']);
    check('tellers gaan terug bij Erik en Leo', v.tellers, 2);
    check('niet gelijk', v.gelijk, false);

    const na = [sp('E', 'Erik', 1, 1, 0), sp('L', 'Leo', 2, 1, 1), sp('Q', 'Qruun', 3), sp('P', 'Pieter', 4)];
    const g = K.snapshotVerschil(na, nu, leden, {});
    check('snapshot gelijk aan de stand: gelijk', g.gelijk, true);
    check('en niemand verschuift', g.verschuivingen, []);
    const html = K.snapshotBevestigHtml(g, { ladderNaam: 'MP' });
    check('tekst: verandert niets', html.includes('Terugzetten verandert niets'), true);
    check('tekst: geen "Bij bevestigen"', html.includes('Bij bevestigen'), false);

    // Zelfde rekenwijze als de server: gaten en plek 0 worden 1..N, plek 0 achteraan.
    const gaten = [sp('Q', 'Qruun', 5), sp('P', 'Pieter', 0), sp('E', 'Erik', 9), sp('L', 'Leo', 7)];
    // Qruun 5→1, Leo 7→2, Erik 9→3, Pieter 0→4. Leo (nu 2) en Pieter (nu 4)
    // houden dus hun plek; alleen Qruun en Erik verschuiven.
    check('gaten en plek 0 zoals de server hernummert',
      K.snapshotVerschil(gaten, nu, leden, {}).verschuivingen.map(x => `${x.naam}:${x.van}>${x.naar}`),
      ['Qruun:3>1', 'Erik:1>3']);

    // Wie nu in de ladder staat maar niet in de snapshot, verliest zijn plek.
    const zonderPieter = [sp('E', 'Erik', 1, 1, 0), sp('L', 'Leo', 2, 1, 1), sp('Q', 'Qruun', 3)];
    const z = K.snapshotVerschil(zonderPieter, nu, leden, { P: 'Pieter Duijst' });
    check('niet in de snapshot: genoemd, met de naam uit het profiel', z.zonderPlek, ['Pieter Duijst']);
    check('niet in de snapshot: dus niet gelijk', z.gelijk, false);
    // Wie in de snapshot staat maar niet meer in de ladder, telt niet mee.
    const metOudLid = [...na, sp('X', 'Oud lid', 1)];
    check('oud lid niet in beeld, maar schuift de anderen wel op (zoals de server)',
      K.snapshotVerschil(metOudLid, nu, leden, {}).verschuivingen.map(x => x.naam).includes('Oud lid'), false);

    const h = K.snapshotBevestigHtml(v, { ladderNaam: 'MP' });
    check('tekst: Bij bevestigen', h.includes('<strong>Bij bevestigen:</strong>'), true);
    check('tekst: noemt de ladder', h.includes('de stand van\n    MP gaat terug'), true);
    check('tekst: Erik 1 naar 3', h.includes('<li>Erik: 1 naar 3</li>'), true);
    check('tekst: tellers', h.includes('Bij 2 spelers gaan'), true);
    const veel = { verschuivingen: Array.from({ length: 15 }, (_, i) => ({ naam: 'S' + i, van: i + 2, naar: i + 1 })),
                   tellers: 0, zonderPlek: [], gelijk: false };
    const hv = K.snapshotBevestigHtml(veel, { max: 12 });
    check('lange lijst: 12 genoemd', (hv.match(/<li>S/g) || []).length, 12);
    check('lange lijst: en 3 anderen', hv.includes('<li>en 3 anderen</li>'), true);
    check('zonder punten: waarschuwing', K.snapshotBevestigHtml(v, { zonderPunten: true }).includes('bevat\n      geen punten'), true);
    check('naam met teken wordt veilig getoond',
      K.snapshotBevestigHtml({ verschuivingen: [{ naam: '<b>x</b>', van: 1, naar: 2 }], tellers: 0, zonderPlek: [], gelijk: false }, {})
        .includes('&lt;b&gt;x&lt;/b&gt;'), true);
  }

  // v6.5.7: welke ladder het venster toont. Na een verse inlog met de echte
  // databaseregels is activeLadderId leeg; het venster zei dan "Nog geen
  // snapshots voor deze ladder" (gemeten in de browserproef met regels).
  console.log('\n══ WELKE LADDER HET VENSTER TOONT (v6.5.7) ══\n');
  {
    const K = laadSnapshotKern();
    check('actieve ladder gekozen: die', (K._zetLadders(null, 'heren'), K.snapshotLadderId()), 'heren');
    check('geen actieve ladder: MP', (K._zetLadders(null, null), K.snapshotLadderId()), 'mp');
    K._zetAlleLadders([{ id: 'heren' }, { id: 'dames' }]);
    check('geen actieve ladder en geen MP: de eerste', K.snapshotLadderId(), 'heren');
    K._zetAlleLadders([]);
    check('geen ladders: niets', K.snapshotLadderId(), null);
  }

  // v6.6.1 (stap 0): het venster noemt welke partijen ongedaan worden.
  console.log('\n══ WELKE PARTIJEN ONGEDAAN (v6.6.1) ══\n');
  {
    const K = laadSnapshotKern();
    const t = (j, m, d, u, mi) => new Date(j, m - 1, d, u, mi).getTime();
    const lijst = K.ongedaanPartijen([
      { verwerktOp: t(2026, 12, 5, 17, 34), changes: [{ winnaar: 'Erik Prillevitz', verliezer: 'Leo Lauw' }] },
      { verwerktOp: t(2026, 12, 5, 16, 11), changes: [{ winnaar: 'René Imthorn', verliezer: 'Han Siem' }] },
      { verwerktOp: t(2026, 12, 5, 17, 36), spelerRegels: [{ naam: 'Piet Hein Meeter' }, { naam: 'Richard Dirne' }] },
    ]);
    check('op tijd, met wie en wanneer', lijst,
      ['René Imthorn – Han Siem (5-12 16:11)', 'Erik Prillevitz – Leo Lauw (5-12 17:34)', 'Piet Hein Meeter – Richard Dirne (5-12 17:36)']);
    check('geen stempels: lege lijst', K.ongedaanPartijen([]), []);
    const h = K.snapshotBevestigHtml({ verschuivingen: [{ naam: 'René Imthorn', van: 9, naar: 10 }], tellers: 2, zonderPlek: [], gelijk: false },
      { ladderNaam: 'MP', ongedaan: ['René Imthorn – Han Siem (5-12 16:11)'] });
    check('het venster noemt de partij', h.includes('<li>René Imthorn – Han Siem (5-12 16:11)</li>'), true);
    check('en zegt dat de uitslag blijft staan', h.includes('de uitslag blijft in de lijst staan'), true);
    check('zonder ongedaan: geen kopje', K.snapshotBevestigHtml({ verschuivingen: [], tellers: 1, zonderPlek: [], gelijk: false }, {}).includes('ongedaan'), false);
  }

  return staat;
})();
