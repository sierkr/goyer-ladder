// ============================================================
//  Seizoen en activiteit — automatische tests (v6.6.2, stap 1a van de route)
// ============================================================
//  Sierk, 6 dec 2026: "Bij een nieuw seizoen moeten al die tellers ook opnieuw
//  ingesteld worden" en "Bij een toernooi kies je toch voor welke ladder deze
//  meetelt?". Nagespeeld: op 7 dec zouden 26 spelers verschuiven omdat de
//  inactiviteit vanaf 1 april telde.
//
//  Legt vast: alleen dit seizoen telt; toernooien alleen bij hun eigen ladder;
//  "telt niet mee" telt niet; en de app (icoontjes) telt precies zoals de
//  server. Beide kanten ECHT geknipt (harnas.cjs).
// ============================================================
const { laadLadderKern, laadAppActiviteitKern, maakChecker } = require('./harnas.cjs');
const S = laadLadderKern();
const A = laadAppActiviteitKern();
const { staat, check } = maakChecker();

const d = (j, m, dag, u = 12, mi = 0) => new Date(j, m - 1, dag, u, mi).getTime();
const dstr = (j, m, dag) => `${j}-${String(m).padStart(2, '0')}-${String(dag).padStart(2, '0')}`;

module.exports = (async () => {
  console.log('\n══ TELT HET TOERNOOI VOOR DEZE LADDER? ══\n');
  const gevallen = [
    [{ rankingLadderIds: ['mp'] }, 'mp', true], [{ rankingLadderIds: ['mp'] }, 'heren', false],
    [{ ladderId: 'mp' }, 'mp', true], [{ rankingLadderIds: [], ladderId: 'mp' }, 'mp', true],
    [{}, 'mp', false], [{ rankingLadderIds: ['heren', 'mp'] }, 'mp', true],
  ];
  for (const [t, l, verwacht] of gevallen) {
    check(`server ${JSON.stringify(t)} voor ${l}`, S.toernooiTeltVoorLadder(t, l), verwacht);
    check(`app    ${JSON.stringify(t)} voor ${l}`, A.toernooiTeltVoorLadder(t, l), verwacht);
  }

  console.log('\n══ WANNEER BEGON HET SEIZOEN? ══\n');
  const archief = [{ ladderId: 'mp', timestamp: d(2025, 12, 1) }, { ladderId: 'mp', timestamp: d(2026, 11, 30, 18, 20) },
                   { ladderId: 'heren', timestamp: d(2026, 12, 3) }];
  const sg = [
    [{ seizoen: { start: d(2026, 11, 30, 18, 20) } }, [], d(2026, 11, 30, 18, 20)],
    [{}, archief, d(2026, 11, 30, 18, 20)],
    [{}, [], 0],
  ];
  for (const [ld, ar, verwacht] of sg) {
    check(`server seizoensstart (${ld.seizoen ? 'op het blad' : ar.length ? 'uit het archief' : 'onbekend'})`, S.seizoenStartVan(ld, ar, 'mp'), verwacht);
    check(`app    seizoensstart (${ld.seizoen ? 'op het blad' : ar.length ? 'uit het archief' : 'onbekend'})`, A.seizoenStartVan(ld, ar, 'mp'), verwacht);
  }

  console.log('\n══ INACTIVITEIT VANAF DE SEIZOENSSTART ══\n');
  const cfg = { inactiviteitReferentiedatum: '2026-04-01', inactiviteitDrempelWeken: 3, inactiviteitModel: 'zacht',
    inactiviteitAan: true, frequentieBonusAan: true, frequentieBonusPartijen: 3, frequentieBonusPlekken: 1,
    diversiteitsBonusAan: true, diversiteitsBonusDrempel: 6, diversiteitsBonusPlekken: 2 };
  const start = d(2026, 11, 30, 18, 20);
  check('seizoen later dan de referentiedatum: vanaf het seizoen',
    new Date(S.cfgMetSeizoen(cfg, start).inactiviteitReferentiedatum).getTime(), start);
  check('referentiedatum later: die blijft', S.cfgMetSeizoen({ ...cfg, inactiviteitReferentiedatum: '2026-12-10' }, start).inactiviteitReferentiedatum, '2026-12-10');
  check('geen seizoen: niets verandert', S.cfgMetSeizoen(cfg, 0), cfg);

  console.log('\n══ ALLEEN DIT SEIZOEN, ALLEEN DEZE LADDER — SERVER EN APP GELIJK ══\n');
  const nu = d(2026, 12, 7, 4, 0);
  const uitslagen = [
    { scoreTs: d(2026, 12, 5), spelerUids: ['A', 'B'], matchupUids: [{ a: 'A', b: 'B' }] },             // telt
    { scoreTs: d(2026, 11, 20), spelerUids: ['C', 'D'], matchupUids: [{ a: 'C', b: 'D' }] },            // vóór het seizoen
    { scoreTs: d(2026, 12, 6), spelerUids: ['A', 'C'], matchupUids: [{ a: 'A', b: 'C' }], teltMee: false }, // telt niet mee
  ];
  const vlucht = (...uids) => ({ spelers: uids.map(u => ({ uid: u, naam: u })) });
  const toernooien = [
    { rankingLadderIds: ['mp'], dagen: [{ datum: dstr(2026, 11, 28), afgerond: true, flights: [vlucht('C', 'A')] }] },  // vóór het seizoen
    { rankingLadderIds: ['heren'], dagen: [{ datum: dstr(2026, 12, 3), afgerond: true, flights: [vlucht('D', 'C')] }] }, // andere ladder
    { rankingLadderIds: ['mp'], dagen: [{ datum: dstr(2026, 12, 2), afgerond: true, flights: [vlucht('B', 'D')] }] },   // telt
  ];
  const stat = S.berekenActiviteitsStats(uitslagen, toernooien, S.cfgMetSeizoen(cfg, start), nu, {}, { seizoenStart: start, ladderId: 'mp' });
  const kort = u => stat[u] ? { laatst: stat[u].laatst, maand: stat[u].maand, opp: [...stat[u].opp].sort() } : null;
  check('server A: alleen A–B van 5 dec', kort('A'), { laatst: d(2026, 12, 5), maand: 1, opp: ['B'] });
  check('server B: A–B en het MP-toernooi van 2 dec', kort('B'), { laatst: d(2026, 12, 5), maand: 2, opp: ['A', 'D'] });
  check('server C: niets (uitslag en toernooi vóór het seizoen, andere ladder, telt niet mee)', kort('C'), null);
  check('server D: alleen het MP-toernooi van 2 dec', kort('D'), { laatst: new Date(dstr(2026, 12, 2)).getTime(), maand: 1, opp: ['B'] });

  const spelers = ['A', 'B', 'C', 'D'].map(u => ({ uid: u, naam: u }));
  const ladder = { id: 'mp', data: { uitslagen, seizoen: { start } } };
  const app = A.bepaalActiviteitsIconen(spelers, ladder, cfg, nu, toernooien, []);
  const WEEK = 7 * 24 * 3600 * 1000;
  for (const sp of app) {
    const st = stat[sp.uid] || { laatst: null, maand: 0, opp: new Set() };
    const ref = Math.max(new Date(cfg.inactiviteitReferentiedatum).getTime(), start);
    const weken = Math.max(0, Math.floor((nu - (st.laatst ? Math.max(st.laatst, ref) : ref)) / WEEK));
    check(`app ${sp.uid} telt zoals de server (maand, tegenstanders, weken)`,
      [sp._act.maand, sp._act.uniek, sp._act.weken], [st.maand, st.opp.size, weken]);
  }
  check('C is pas 0 weken inactief (sinds de seizoensstart, niet sinds 1 april)', app.find(x => x.uid === 'C')._act.weken, 0);

  return staat;
})();
