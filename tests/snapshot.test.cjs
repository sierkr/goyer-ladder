// ============================================================
//  Eén plek om te corrigeren — automatische tests (v6.16.0, route stap 3b)
// ============================================================
//  WAAROM DEZE SUITE BESTAAT
//
//  Sierk, 9 december 2026: "Inmiddels heb ik in de goyer ladder app 3 plekken
//  om de ladder te herstellen … Hoeveel is dubbel en/of onnodig en/of gevolg
//  van ontwerpfouten". Ladder herstellen (snapshots), Terugdraaien en
//  Ladder-integriteit zijn weg; corrigeren gaat alleen via Seizoen
//  doorrekenen, de controle zit in het narekenen.
//
//  Tot 6.15.3 testte dit bestand "Snapshot vóór activiteit" (v6.2.1). Die
//  snapshot is weg: een activiteitsrun zet je terug met het vinkje "telt mee"
//  in Seizoen doorrekenen.
//
//  Deze suite legt vast:
//   - "Activiteit nu verwerken": eerst de vraag, dan de correctie — geen
//     snapshot meer (draaiActiviteitNu ECHT uit js/beheer.js geknipt);
//   - de toernooiregel op de server (pasToernooiToe, ECHT uit
//     functions/index.js) rekent precies zoals de app van 6.15.3 deed — de
//     oude regel staat hieronder LETTERLIJK als referentie;
//   - de ledencontrole van het narekenen (ledenEnPlekken);
//   - de schermen en de server: de oude herstelplekken zijn weg.
// ============================================================
const fs = require('fs');
const path = require('path');
const { laadSnapshotKern, knip, maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();
const wortel = path.join(__dirname, '..');
const lees = (f) => fs.readFileSync(path.join(wortel, f), 'utf8');

// De server-kern: pasToernooiToe, _toernooiDeelnemers en ledenEnPlekken.
function laadServerKern() {
  const bron = `
    ${knip('functions/index.js', ['pasToernooiToe', '_toernooiDeelnemers', 'ledenEnPlekken'])}
    return { pasToernooiToe, _toernooiDeelnemers, ledenEnPlekken };
  `;
  return new Function(bron)();
}

// ── De regel van de app tot en met 6.15.3 (js/toernooi.js,
//    bevestigToernooiAfsluiten), letterlijk, als referentie. ──────────────
//  standenMap: { uid: { uid, rank, partijen, gewonnen } } in documentvolgorde
//  volgorde:   [{ s: { uid, gast }, pt, w }] in de volgorde van de uitslag
function oudeAppRegel(standenMap, volgorde, spelerIdsLijst) {
  const spelerIds = new Set(spelerIdsLijst);
  const deelnemers = volgorde.filter(e =>
    !e.s.gast && e.s.uid && spelerIds.has(e.s.uid) && standenMap[e.s.uid]
  );
  if (deelnemers.length > 0) {
    Object.values(standenMap).forEach(s => { s.prevRank = s.rank; });
    const gesorteerd = deelnemers;
    gesorteerd.forEach(e => {
      const sp = standenMap[e.s.uid];
      if (!sp) return;
      const pt = e.pt || 0;
      if (pt === 0) return;
      const oudeRank  = sp.rank;
      const maxRank   = Object.keys(standenMap).length;
      const nieuweRank = Math.max(1, Math.min(maxRank, oudeRank - pt));
      if (nieuweRank === oudeRank) return;
      if (nieuweRank < oudeRank) {
        Object.values(standenMap).forEach(s => {
          if (s.uid !== sp.uid && s.rank >= nieuweRank && s.rank < oudeRank) s.rank++;
        });
      } else {
        Object.values(standenMap).forEach(s => {
          if (s.uid !== sp.uid && s.rank > oudeRank && s.rank <= nieuweRank) s.rank--;
        });
      }
      sp.rank = nieuweRank;
    });
    deelnemers.forEach(e => {
      const sp = standenMap[e.s.uid];
      if (sp) {
        sp.partijen = (sp.partijen || 0) + (deelnemers.length - 1);
        sp.gewonnen = (sp.gewonnen || 0) + (e.w || 0);
      }
    });
    Object.values(standenMap).sort((a, b) => a.rank - b.rank).forEach((s, i) => { s.rank = i + 1; });
  }
  return Object.values(standenMap).sort((a, b) => a.rank - b.rank);
}

// Een vaste "random" zodat een rode proef te herhalen is.
function maakRandom(zaad) {
  let x = zaad >>> 0;
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; };
}

module.exports = (async () => {
  console.log('\n══ ACTIVITEIT NU VERWERKEN: GEEN SNAPSHOT MEER ══\n');
  {
    const K = laadSnapshotKern();
    await K.draaiActiviteitNu();
    check('eerst de vraag, dan de correctie, dan tekenen — geen snapshot',
      K._log, ['vraag', 'activiteit:mp', 'tekenen']);
    check('de melding zegt dat het klaar is', K._meldingen, ['Klaar — geen enkele speler verschoof']);
    const K2 = laadSnapshotKern();
    K2._zetAntwoord(false);
    await K2.draaiActiviteitNu();
    check('na Annuleren gebeurt er niets', K2._log, ['vraag']);
    check('de vraag noemt de weg terug (Seizoen doorrekenen)',
      /Terugzetten kan later in Seizoen doorrekenen/.test(lees('js/beheer.js')), true);
  }

  const S = laadServerKern();

  console.log('\n══ TOERNOOI: SERVER REKENT ZOALS DE APP VAN 6.15.3 ══\n');
  {
    // Vast voorbeeld: 6 leden, drie deelnemers en een gast.
    const leden = ['u_a', 'u_b', 'u_c', 'u_d', 'u_e', 'u_f'];
    const map = () => Object.fromEntries(leden.map((u, i) => [u, { uid: u, rank: i + 1, partijen: i, gewonnen: 0 }]));
    const uitslag = [{ s: { uid: 'u_e' }, pt: 3, w: 2 }, { s: { uid: 'u_b' }, pt: 1, w: 1 }, { s: { uid: 'u_f' }, pt: -1, w: 0 },
                     { s: { uid: 'gast_x', gast: true }, pt: 5, w: 3 }];
    const oud = oudeAppRegel(map(), uitslag, leden);
    const tellers = {}; leden.forEach((u, i) => { tellers[u] = { partijen: i, gewonnen: 0 }; });
    const nieuw = S.pasToernooiToe(leden, tellers, uitslag.filter(e => !e.s.gast).map(e => ({ uid: e.s.uid, pt: e.pt, w: e.w })));
    check('vast voorbeeld: zelfde volgorde', nieuw.volgorde, oud.map(x => x.uid));
    check('vast voorbeeld: zelfde gespeeld en gewonnen',
      nieuw.volgorde.map(u => [nieuw.tellers[u].partijen, nieuw.tellers[u].gewonnen]),
      oud.map(x => [x.partijen, x.gewonnen]));
    // Met de hand: e 5→2 (b, c, d schuiven één omlaag), dan b 3→2 (e naar 3);
    // f −1 op de laatste plek blijft staan.
    check('vast voorbeeld: e stijgt 3 (5 naar 2), dan b 1 (3 naar 2)', nieuw.volgorde, ['u_a', 'u_b', 'u_e', 'u_c', 'u_d', 'u_f']);

    // Veel willekeurige gevallen: alleen leden met plekken 1..N (zoals de
    // server sinds 6.8.0 de stand bijhoudt), gebroken en negatieve punten.
    const rnd = maakRandom(20261209);
    const ptKeuze = [-3, -2, -1.5, -1, -0.5, 0, 0, 0.5, 1, 1, 1.5, 2, 2, 3, 4, 7, 20];
    let gelijk = 0, verschil = null;
    const RONDES = 3000;
    for (let r = 0; r < RONDES; r++) {
      const n = 2 + Math.floor(rnd() * 40);
      const ids = Array.from({ length: n }, (_, i) => 'uid_' + String(i).padStart(3, '0'));
      const plek = ids.map((_, i) => i + 1).sort(() => rnd() - 0.5);
      const m = {};
      ids.forEach((u, i) => { m[u] = { uid: u, rank: plek[i], partijen: Math.floor(rnd() * 9), gewonnen: Math.floor(rnd() * 5) }; });
      const k = 1 + Math.floor(rnd() * Math.min(n, 16));
      const mee = [...ids].sort(() => rnd() - 0.5).slice(0, k);
      const uit = mee.map(u => ({ s: { uid: u }, pt: ptKeuze[Math.floor(rnd() * ptKeuze.length)], w: Math.floor(rnd() * 4) }));
      const volg = [...ids].sort((a, b) => m[a].rank - m[b].rank);
      const t = {}; ids.forEach(u => { t[u] = { partijen: m[u].partijen, gewonnen: m[u].gewonnen }; });
      const oudR = oudeAppRegel(JSON.parse(JSON.stringify(m)), uit, ids);
      const nieuwR = S.pasToernooiToe(volg, t, uit.map(e => ({ uid: e.s.uid, pt: e.pt, w: e.w })));
      const a = JSON.stringify(oudR.map(x => [x.uid, x.partijen, x.gewonnen]));
      const b = JSON.stringify(nieuwR.volgorde.map(u => [u, nieuwR.tellers[u].partijen, nieuwR.tellers[u].gewonnen]));
      if (a === b) gelijk++; else if (!verschil) verschil = { ronde: r, oud: a, nieuw: b };
    }
    check(`${RONDES} willekeurige toernooien: server gelijk aan de app van 6.15.3`, gelijk, RONDES);
    if (verschil) console.log('  eerste verschil:', JSON.stringify(verschil).slice(0, 400));

    // Wat de server anders doet, met opzet: alleen leden. De app telde een
    // stand van een niet-lid mee (maxRank, opschuiven) en hield hem.
    const r2 = S.pasToernooiToe(['u_a', 'u_b'], {}, [{ uid: 'u_b', pt: 5, w: 1 }, { uid: 'niet_lid', pt: 9, w: 1 }]);
    check('niet-lid telt niet mee: b stijgt naar 1, partijen 0 (één deelnemer)', [r2.volgorde, r2.tellers.u_b], [['u_b', 'u_a'], { partijen: 0, gewonnen: 1 }]);
    check('niet-lid komt niet in de stand', r2.volgorde.includes('niet_lid'), false);
    check('een speler twee keer in de uitslag telt één keer',
      S.pasToernooiToe(['u_a', 'u_b', 'u_c'], {}, [{ uid: 'u_c', pt: 1, w: 1 }, { uid: 'u_c', pt: 1, w: 1 }, { uid: 'u_a', pt: 0, w: 0 }]).volgorde,
      ['u_a', 'u_c', 'u_b']);

    check('invoer: ongeldige regels eruit, dubbele één keer',
      S._toernooiDeelnemers([{ uid: 'uid_1', pt: 2, w: 1 }, { uid: 'uid_1', pt: 3, w: 1 }, { uid: 'x', pt: 1, w: 0 },
        { uid: 'uid_2', pt: 'a', w: 0 }, { uid: 'uid_3', pt: 1, w: -1 }, null, { uid: 'uid_4', pt: -2, w: 0 }]),
      [{ uid: 'uid_1', pt: 2, w: 1 }, { uid: 'uid_4', pt: -2, w: 0 }]);
    check('invoer: geen lijst → null', S._toernooiDeelnemers('x'), null);
  }

  console.log('\n══ NAREKENEN: HEEFT ELK LID PRECIES ÉÉN PLEK ══\n');
  {
    const goed = S.ledenEnPlekken({ a: { rank: 1 }, b: { rank: 2 }, c: { rank: 3 } }, ['a', 'b', 'c']);
    check('alles goed: geen bevinding, 3 leden', [goed.verschillen, goed.leden], [[], 3]);
    const wees = S.ledenEnPlekken({ a: { rank: 1 }, b: { rank: 2 }, x: { rank: 3 } }, ['a', 'b']);
    check('plek zonder lid', wees.verschillen, [{ waar: 'nu', soort: 'plekZonderLid', uid: 'x' }]);
    const zonder = S.ledenEnPlekken({ a: { rank: 1 } }, ['a', 'b']);
    check('lid zonder plek (en geen dubbele melding over een gat)', zonder.verschillen, [{ waar: 'nu', soort: 'lidZonderPlek', uid: 'b' }]);
    const dubbel = S.ledenEnPlekken({ a: { rank: 1 }, b: { rank: 1 }, c: { rank: 3 } }, ['a', 'b', 'c']);
    check('dubbele plek en dus een gat', dubbel.verschillen.map(x => x.soort), ['dubbelePlek', 'gatInPlekken']);
    const gat = S.ledenEnPlekken({ a: { rank: 1 }, b: { rank: 3 } }, ['a', 'b']);
    check('gat in de plekken', gat.verschillen, [{ waar: 'nu', soort: 'gatInPlekken', plek: 2 }]);
    const nul = S.ledenEnPlekken({ a: { rank: 0 }, b: { rank: 1 } }, ['a', 'b']);
    check('plek 0 telt als gat', nul.verschillen.map(x => x.soort), ['gatInPlekken']);
  }

  console.log('\n══ NAREKENEN: DE MELDING IN BEHEER ══\n');
  {
    // _verslagRegel ECHT uit js/admin.js. Bij "nu" is `verwacht` de
    // nagerekende stand en `nagerekend` de echte (zo vergelijkt de server).
    const V = new Function(`
      const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const _naamVanUid = (u) => ({ a: 'Anna', b: 'Bram' })[u] || u;
      ${knip('js/admin.js', ['_verslagRegel'])}
      return _verslagRegel;`)();
    const regel = (verschillen, extra = {}) => V({ naam: 'MP' }, { op: Date.now(), begonnen: true, nagerekend: 2, aantalVerschillen: verschillen.length, verschillen, ...extra });
    const r1 = regel([{ waar: 'nu', uid: 'b', verwacht: { rank: 3, partijen: 1, gewonnen: 0 }, nagerekend: { rank: 5, partijen: 1, gewonnen: 0 } }]);
    check('"nu": staat op = de echte stand, nagerekend = uit het logboek (tot 6.15.3 omgedraaid)', /Bram — staat op 5, nagerekend 3/.test(r1), true);
    const r2 = regel([{ waar: 'nu', uid: 'a', verwacht: { rank: 1, partijen: 0, gewonnen: 2 }, nagerekend: { rank: 1, partijen: 0, gewonnen: 0 } }]);
    check('alleen de tellers verschillen: die worden genoemd', /staat op 1 \(0 gespeeld, 0 gewonnen\), nagerekend 1 \(0 gespeeld, 2 gewonnen\)/.test(r2), true);
    const r3 = regel([{ waar: 'partij p1 (nr 4)', uid: 'a', verwacht: { rank: 2 }, nagerekend: { rank: 4 } }]);
    check('bij een partij: staat op = wat toen is opgeschreven', /partij p1 \(nr 4\): Anna — staat op 2, nagerekend 4/.test(r3), true);
    check('lid zonder plek in gewone woorden', /Bram is lid maar heeft geen plek/.test(regel([{ waar: 'nu', soort: 'lidZonderPlek', uid: 'b' }])), true);
    check('geen verschil: met het aantal leden', /67 leden met elk één plek/.test(regel([], { leden: 67 })), true);
  }

  console.log('\n══ DE OUDE HERSTELPLEKKEN ZIJN WEG ══\n');
  {
    const html = lees('index.html');
    check('Beheer: geen kaart "Ladder herstellen"', /<h2>Ladder herstellen<\/h2>/.test(html), false);
    check('Beheer: geen kaart "Ladder-integriteit"', /admin-sectie-integriteit/.test(html), false);
    check('geen snapshotvenster', /id="modal-snapshots"/.test(html), false);
    check('Narekenen verwijst naar Seizoen doorrekenen', /herstel het dan met\s+Ladders › Beheren › Seizoen doorrekenen/.test(html), true);

    const uit = lees('js/uitslagen.js');
    check('Uitslag: geen Terugdraaien-knop meer', /Terugdraaien<\/button>/.test(uit), false);
    check('Uitslag: Corrigeren opent Seizoen doorrekenen met de partij',
      /onclick="corrigeerUitslag\(/.test(uit) && /window\.openSeizoenDoorrekenen\(ladderId, partijId\)/.test(uit), true);

    const beh = lees('js/beheer.js');
    const begin = beh.indexOf('function openLadderBeheren(');
    const knoppen = beh.slice(begin, beh.indexOf('if (isBeheerder) {', begin));
    check('Beheren: Seizoen doorrekenen staat vóór de beheerder-knoppen (ook voor de coördinator)', /openSeizoenDoorrekenen/.test(knoppen), true);
    check('Seizoen doorrekenen stuurt de uitgevinkte gebeurtenissen mee', /uitGebeurtenissen: _sdUitGebeurtenissen\(\)/.test(beh), true);

    const adm = lees('js/admin.js');
    check('Data backup alleen voor de beheerder', /'admin-sectie-uistijl','admin-sectie-backup'\]/.test(adm), true);

    // Geen aanroep meer van de oude functies vanuit de app.
    const app = fs.readdirSync(path.join(wortel, 'js')).filter(f => f.endsWith('.js') && f !== 'toernooi2.js' && f !== 'knockout.js')
      .map(f => lees('js/' + f)).join('\n') + html;
    for (const naam of ['draaiPartijTerug', 'herstelLadderSnapshot', 'herstelLadderStand', 'verschuifLadderPlek', 'resetLadderSeizoen', 'maakLadderSnapshot']) {
      check(`de app roept ${naam} niet meer aan`, new RegExp(`httpsCallable\\(functions, '${naam}'\\)`).test(app), false);
    }

    const srv = lees('functions/index.js');
    for (const naam of ['draaiPartijTerug', 'herstelLadderSnapshot', 'herstelLadderStand', 'verschuifLadderPlek', 'resetLadderSeizoen']) {
      check(`server: ${naam} weigert (bestaat nog als naam)`,
        new RegExp(`exports\\.${naam} = onCall\\(\\{ region: 'europe-west1' \\}, async \\(\\) => _vervangenDoorDoorrekenen\\(\\)\\);`).test(srv), true);
    }
    check('server: maakLadderSnapshot werkt nog (oude app-versies stoppen anders)', /exports\.maakLadderSnapshot = onCall\(\n/.test(srv), true);
    check('server: geen snapshot "Vóór partij" meer bij elke partij', /label: 'Vóór partij: '/.test(srv), false);

    const tn = lees('js/toernooi.js');
    check('toernooi: de app stuurt de uitslag (deelnemers), niet meer de stand',
      /_verwerkToernooiStandenFn\(\{[^}]*deelnemers \}\)/.test(tn) && !/standen: standenPayload/.test(tn), true);
    check('toernooi: geen snapshot meer vóór of na', /slaSnapshotOp\(/.test(tn), false);
  }

  return staat;
})();
