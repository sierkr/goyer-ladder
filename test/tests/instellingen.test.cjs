// ============================================================
//  Ladderinstellingen — automatische tests (v6.6.0)
// ============================================================
//  Sierk, 5 december 2026: "Spelers zonder partijen onderaan" uitgezet, later
//  stond hij weer aan. Gemeten: een app die al openstond schreef bij Opslaan
//  ALLE instellingen terug, ook de oude. "Dit moet echt nog robuuster."
//
//  Nu stuurt het venster alleen wat JIJ veranderde (met de waarde die het
//  liet zien), en controleert de server dat. Deze suite legt vast:
//   - alleen echt veranderde velden gaan mee, met `van` uit de database;
//   - de tekst in het venster en het logboek;
//   - app en server vergelijken op dezelfde manier;
//   - elk veld in het formulier kent de server, en heeft een naam.
//  Alles ECHT uit js/beheer.js en functions/index.js geknipt (harnas.cjs).
// ============================================================
const { laadInstellingenKern, maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();
const K = laadInstellingenKern();

module.exports = (async () => {
  console.log('\n══ ÉÉN BRON: FORMULIER, NAMEN EN SERVER ══\n');
  const velden = K.formulierVelden.slice().sort();
  check('het formulier heeft 23 instellingen', velden.length, 23);
  check('elk veld uit het formulier kent de server', velden.filter(v => !K.INSTELLING_TYPES[v]), []);
  check('de server kent geen veld dat het formulier niet heeft', Object.keys(K.INSTELLING_TYPES).filter(v => !velden.includes(v)), []);
  check('elk veld heeft een naam in het venster', velden.filter(v => !K.INSTELLING_NAMEN[v]), []);
  check('de server kent alle spelvormen', K.SPELVORM_VOLGORDE.filter(t => !K.SPELVORM_SLEUTELS.includes(t)), []);

  console.log('\n══ ALLEEN WAT JIJ VERANDERDE ══\n');
  const basisCfg = { zonderPartijenOnderaan: true, laagStijg: 4 };          // zo staat het in de database
  const basisForm = { zonderPartijenOnderaan: true, laagStijg: 4, icoonAan: true,
                      spelvormenZichtbaar: { wolf: true, skins: false } };  // zo liet het venster het zien
  const nuForm = { zonderPartijenOnderaan: false, laagStijg: 4, icoonAan: true,
                   spelvormenZichtbaar: { skins: false, wolf: true } };     // volgorde anders, inhoud gelijk
  const w = K.instellingenWijzigingen(basisForm, nuForm, basisCfg);
  check('alleen "zonder partijen onderaan" gaat mee', w.map(x => x.veld), ['zonderPartijenOnderaan']);
  check('met van uit de database en naar uit het formulier', [w[0].van, w[0].naar], [true, false]);
  check('niets veranderd: niets mee', K.instellingenWijzigingen(basisForm, { ...basisForm }, basisCfg), []);
  const ontbrak = K.instellingenWijzigingen({ icoonAan: true }, { icoonAan: false }, {});
  check('stond niet in de database: van = null (niet de getoonde standaard)', [ontbrak[0].van, ontbrak[0].getoond], [null, true]);
  const sv = K.instellingenWijzigingen(basisForm, { ...basisForm, spelvormenZichtbaar: { wolf: false, skins: false } }, basisCfg);
  check('spelvormen: het hele blok gaat mee', sv.map(x => [x.veld, x.naar]), [['spelvormenZichtbaar', { wolf: false, skins: false }]]);

  console.log('\n══ VERGELIJKEN: APP EN SERVER HETZELFDE ══\n');
  const paren = [
    [null, undefined, true], [false, null, false], [true, true, true], [4, 4, true], [4, '4', false],
    [{ a: true, b: false }, { b: false, a: true }, true], [{ a: true }, { a: true, b: false }, false],
    ['week', 'maand', false], [undefined, undefined, true],
  ];
  for (const [a, b, gelijk] of paren) {
    check(`app ${JSON.stringify(a)} ~ ${JSON.stringify(b)}`, K.instellingGelijk(a, b), gelijk);
    check(`server ${JSON.stringify(a)} ~ ${JSON.stringify(b)}`, K._gelijkeInstelling(a, b), gelijk);
  }

  console.log('\n══ DE SERVER WEIGERT RARE WAARDEN ══\n');
  check('aan/uit: true mag', K._instellingGeldig('zonderPartijenOnderaan', false), true);
  check('aan/uit: "false" als tekst niet', K._instellingGeldig('zonderPartijenOnderaan', 'false'), false);
  check('getal: 4 mag', K._instellingGeldig('laagStijg', 4), true);
  check('getal: 4.5 niet', K._instellingGeldig('laagStijg', 4.5), false);
  check('getal: -1 niet', K._instellingGeldig('laagStijg', -1), false);
  check('keuze: week mag', K._instellingGeldig('activiteitPeriode', 'week'), true);
  check('keuze: dagelijks niet', K._instellingGeldig('activiteitPeriode', 'dag'), false);
  check('datum: 2026-04-01 mag', K._instellingGeldig('inactiviteitReferentiedatum', '2026-04-01'), true);
  check('datum: 1 april niet', K._instellingGeldig('inactiviteitReferentiedatum', '1 april'), false);
  check('v6.22.0 tijd: alleen kwartieren van 07:00 tot 23:45', ['07:00', '21:30', '23:45', '06:45', '21:20', '24:00', '9:00', null].map(t => K._instellingGeldig('avondberichtTijd', t)), [true, true, true, false, false, false, false, false]);
  check('spelvormen: bekende, aan/uit', K._instellingGeldig('spelvormenMee', { matchplay: true, wolf: false }), true);
  check('spelvormen: onbekende niet', K._instellingGeldig('spelvormenMee', { voetbal: true }), false);
  check('onbekend veld niet', K._instellingGeldig('betaald', true), false);

  console.log('\n══ TEKST IN HET VENSTER EN HET LOGBOEK ══\n');
  check('aan naar uit', K.beschrijfInstellingWijziging('zonderPartijenOnderaan', true, false),
    'Spelers zonder partijen onderaan: aan naar uit');
  check('getal', K.beschrijfInstellingWijziging('laagStijg', 4, 5), 'Lager gerankte wint: winnaar stijgt: 4 naar 5');
  check('niet ingesteld', K.beschrijfInstellingWijziging('icoonAan', null, false), 'Activiteitsicoontjes: niet ingesteld naar uit');
  check('v6.22.0 tijd: niets ingesteld heet 21:30', K.beschrijfInstellingWijziging('avondberichtTijd', null, '08:15'), 'Dagelijks bericht versturen om: 21:30 naar 08:15');
  check('periode in woorden', K.beschrijfInstellingWijziging('activiteitPeriode', 'maand', 'week'), 'Activiteit verwerken: maandelijks naar wekelijks');
  check('datum zoals in Nederland', K.beschrijfInstellingWijziging('inactiviteitReferentiedatum', '2026-04-01', '2026-12-01'),
    'Referentiedatum activiteit: 1-4-2026 naar 1-12-2026');
  check('spelvormen: alleen wat veranderde, met naam', K.beschrijfInstellingWijziging('spelvormenZichtbaar',
    { wolf: true, skins: false, bbb: true }, { wolf: false, skins: true, bbb: true }), 'Spelvormen zichtbaar: Skins aan, Wolf uit');
  check('reservekopie', K.beschrijfInstellingWijziging('alles', {}, {}), 'Alle instellingen teruggezet uit een reservekopie');

  return staat;
})();
