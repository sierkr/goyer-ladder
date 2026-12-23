// ============================================================
//  Avondbericht — v6.19.0 (Sierk, 22 dec 2026)
// ============================================================
//  De foto wordt op de server getekend en moet dezelfde zijn als "Deel als
//  afbeelding" in de app; het verhaaltje mag alleen feiten bevatten. Het
//  versturen en onthouden: tests/emulator/functions.test.cjs.
// ============================================================
const fs = require('fs');
const path = require('path');
const { maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();
const wortel = path.join(__dirname, '..');
const lees = (f) => fs.readFileSync(path.join(wortel, f), 'utf8');
const knip = (bron, naam) => (bron.match(new RegExp(`^function ${naam}\\([\\s\\S]*?\\n\\}`, 'm')) || [null])[0];

console.log('\n══ AVONDBERICHT (v6.19.0) ══\n');
const srv = lees('functions/avondbericht.js'), ladder = lees('js/ladder.js'), partij = lees('js/partij.js'), idx = lees('functions/index.js');
check('de foto: app en server tekenen letterlijk hetzelfde', [!!knip(srv, 'tekenLadderstand'), knip(srv, 'tekenLadderstand') === knip(ladder, 'tekenLadderstand')], [true, true]);
for (const f of ['splitsNaam', 'kortNaam'])
  check(`korte namen: ${f} is letterlijk gelijk`, [!!knip(srv, f), knip(srv, f) === knip(partij, f)], [true, true]);

const A = require('../functions/avondbericht.js');
check('standaard: alleen de MP-ladder', [A.avondberichtAan('mp', {}), A.avondberichtAan('x', {}), A.avondberichtAan('mp', { avondbericht: false }), A.avondberichtAan('x', { avondbericht: true })], [true, false, false, true]);

const namen = { a: 'Anna Speler', b: 'Bob Visser', c: 'Jan Smit', d: 'Jan Bakker' };
const stand = [{ uid: 'a', rank: 1 }, { uid: 'b', rank: 2 }, { uid: 'c', rank: 3 }, { uid: 'd', rank: 4 }];
const voor = [{ uid: 'b', rank: 1 }, { uid: 'c', rank: 2 }, { uid: 'a', rank: 3 }, { uid: 'd', rank: 4 }];
const P = (id, w, l, score, extra = {}) => ({ partijId: id, scoreTs: 1000, spelerUids: [w, l],
  matchups: [{ a: namen[w], b: namen[l], winnaar: namen[w], score }], matchupUids: [{ a: w, b: l, winnaar: w }], ...extra });
const f = A.maakFeiten([P('1', 'a', 'b', '3&2'), P('2', 'c', 'd', '2 up')], stand, voor, namen);
check('feiten: uitslagen in woorden, twee Jannen met een letter', f.regels, ['Anna won van Bob met 3&2', 'Jan S won van Jan B met 2 up']);
check('feiten: alleen wie steeg krijgt een plek', f.gestegen, [{ naam: 'Anna', van: 3, naar: 1 }]);
const vraag = A.maakVraag(f);
check('de vraag noemt geen achternamen en geen dalers', [/Speler|Visser|Smit|Bakker/.test(vraag), /Bob: van plek/.test(vraag)], [false, false]);
const goed = 'Anna won van Bob met 3&2 en klom van plek 3 naar plek 1. Jan S won van Jan B met 2 up.';
const keur = (t) => A.keurTekst(t, f);
check('keuring: goede tekst', keur(goed), null);
check('keuring: een vraag', keur(goed + ' Wie volgt?'), 'een vraag');
check('keuring: hij of zij', keur(goed + ' Hij speelde sterk.'), 'hij of zij');
check('keuring: verzonnen score', keur(goed + ' Bijna 5&4.'), 'een score die niet bestaat');
check('keuring: verzonnen plek', keur(goed + ' Bob staat op plek 2.'), 'een plek die niet klopt');
check('keuring: uitslag vergeten', keur('Anna won van Bob met 3&2.'), 'een uitslag ontbreekt');
check('keuring: te lang', keur(goed + ' x'.repeat(500)), 'te lang');
check('keuring: opmaak zou het kopieerblok breken', keur(goed + ' <b>'), 'opmaak');
check('terugval: de lijst komt zelf door de lengtegrens', A.gewoneLijst({ regels: Array(60).fill('Anna won van Bob met 3&2') }).length <= 900, true);

const nu = 100 * 86400000, u = (id, ts, x = {}) => ({ partijId: id, scoreTs: ts, ...x });
const ids = (l, v) => A.nieuweUitslagen(l, v, nu).map(x => x.partijId);
const lijst = [u('oud', nu - 3 * 86400000), u('later', nu - 3 * 86400000, { toegevoegdOp: nu - 1000 }), u('nieuw', nu - 5000),
  u('niet', nu - 4000, { teltMee: false }), u('terug', nu - 3000, { teruggedraaid: true })];
check('eerste keer: alleen het laatste etmaal, ook wat later is ingevuld', ids(lijst, null), ['later', 'nieuw']);
check('daarna: alles wat nog niet gemeld is', ids(lijst, { gemeld: ['oud', 'later'] }), ['nieuw']);

const vids = (l, v) => A.vorigeUitslagen(l, v).map(x => x.partijId);
check('v6.21.0 opnieuw: de uitslagen van het vorige bericht', vids(lijst, { op: nu, laatste: ['later', 'terug'] }), ['later']);
check('v6.21.0 opnieuw: een bericht van vóór 6.21.0 → het etmaal ervoor', vids(lijst, { op: nu - 500 }), ['later', 'nieuw']);
check('v6.21.0 opnieuw: nooit een bericht of alles ouder → de laatste uitslag', [vids(lijst, null), vids(lijst, { op: nu - 50 * 86400000 })], [['nieuw'], ['nieuw']]);
check('v6.21.0 opnieuw: geen uitslagen → niets', vids([lijst[3], lijst[4]], null), []);

const blok = idx.slice(idx.indexOf('exports.avondbericht = onSchedule('), idx.indexOf('exports.verwerkActiviteitPeriodiek'));
// v6.22.0: de tijd is instelbaar
const T = (s) => Date.parse(s), beurt = (tijd, s) => A.aanDeBeurt({ avondberichtTijd: tijd }, T(s));
check('v6.22.0 tijd: niets of onzin ingesteld → 21:30', [A.berichtTijd({}), A.berichtTijd(undefined), A.berichtTijd({ avondberichtTijd: '21:20' }), A.berichtTijd({ avondberichtTijd: '08:15' })], ['21:30', '21:30', '21:30', '08:15']);
check('v6.22.0 tijd: wintertijd en zomertijd', [beurt('21:30', '2026-12-23T20:30:00Z'), beurt('21:30', '2027-07-01T19:30:00Z'), beurt('21:30', '2027-07-01T20:30:00Z')], [true, true, false]);
check('v6.22.0 tijd: de dag dat de klok verzet wordt', [beurt('07:00', '2027-03-28T05:00:00Z'), beurt('07:00', '2027-10-31T06:00:00Z')], [true, true]);
check('v6.22.0 tijd: een paar minuten te laat is nog raak, een kwartier ernaast niet', [beurt('08:15', '2026-12-23T07:19:00Z'), beurt('08:15', '2026-12-23T07:30:00Z'), beurt('08:15', '2026-12-23T07:14:59Z')], [true, false, false]);
for (const dag of ['2026-12-23', '2027-03-28', '2027-07-01', '2027-10-31']) {
  const tellen = {};
  for (let i = -8; i < 100; i++) { const ms = T(dag + 'T00:00:00Z') + i * 900000;
    if (new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' }) !== dag) continue;
    for (const [, u, m] of lees('index.html').matchAll(/<option>(\d\d):(\d\d)<\/option>/g)) if (A.aanDeBeurt({ avondberichtTijd: `${u}:${m}` }, ms)) tellen[u + m] = (tellen[u + m] || 0) + 1; }
  check(`v6.22.0 tijd: elke keuze komt op ${dag} precies één keer aan de beurt`, [Object.keys(tellen).length, Object.values(tellen).every(n => n === 1)], [68, true]);
}
check('elk kwartier kijken, Nederlandse tijd, het geplande tijdstip, alleen de echte ladders', [/'\*\/15 7-23 \* \* \*'/.test(blok) && /aanDeBeurt\(cfg, gepland\)/.test(blok) && /event\?\.scheduleTime/.test(blok), /Europe\/Amsterdam/.test(blok), /fsVoor\(false\)/.test(blok)], [true, true, true]);
check('een fout noemt nooit het adres met de sleutel', /catch \(_\) \{ throw new Error\('Telegram niet bereikbaar'\)/.test(srv), true);
check('de letters en hun licentie gaan mee', ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf', 'LICENTIE.txt'].filter(x => !fs.existsSync(path.join(wortel, 'functions/lettertype', x))), []);

// v6.22.2: twee losse berichten. Telegram is nagespeeld; er gaat niets naar buiten.
module.exports = (async () => {
  const echt = globalThis.fetch;
  const proef = async (antwoorden) => {
    const post = []; let i = 0;
    globalThis.fetch = async (url, o) => {
      post.push([url.split('/').pop(), ...[...o.body.keys()]]);
      const a = antwoorden[i++]; if (a === 'weg') throw new Error('https://api.telegram.org/botGEHEIM/x'); return { ok: a === 200, status: a };
    };
    let fout = null;
    try { await A.telegramMet('GEHEIM|12', 1)(Buffer.from('x'), '<pre>t</pre>'); } catch (e) { fout = e.message; }
    return [post.map(p => p[0]), fout, post];
  };
  try {
    const goed = await proef([200, 200]);
    check('v6.22.2 eerst de foto zonder tekst, dan de tekst', goed[2], [['sendPhoto', 'chat_id', 'photo'], ['sendMessage', 'chat_id', 'parse_mode', 'text']]);
    check('v6.22.2 tekst hapert: nog twee keer, de foto niet dubbel', (await proef([200, 'weg', 500, 200])).slice(0, 2), [['sendPhoto', 'sendMessage', 'sendMessage', 'sendMessage'], null]);
    check('v6.22.2 tekst blijft mislukken: een fout, zonder sleutel', (await proef([200, 500, 500, 'weg'])).slice(0, 2), [['sendPhoto', 'sendMessage', 'sendMessage', 'sendMessage'], 'Telegram niet bereikbaar']);
    check('v6.22.2 foto mislukt: geen losse tekst', (await proef([400])).slice(0, 2), [['sendPhoto'], 'Telegram weigerde (400)']);
  } finally { globalThis.fetch = echt; }
  return staat;
})();
