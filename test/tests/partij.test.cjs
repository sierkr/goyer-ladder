// ============================================================
//  Partijverwerking (ladder) — automatische tests
// ============================================================
const { maakChecker } = require('./harnas.cjs');
const { staat, check } = maakChecker();

// Partijverwerking exact zoals in verwerkPartijUitslag (v5.1.0), incl. begrenzing.
function maakVerwerker(cfg,N,spelers){
  return function(rank,winnaar,verliezer){
    let werk=spelers.map(u=>({uid:u,rank:rank[u]}));
    werk.sort((a,b)=>a.rank-b.rank); werk.forEach((s,i)=>{s.rank=i+1;});
    const sw=werk.find(s=>s.uid===winnaar), sv=werk.find(s=>s.uid===verliezer);
    const swR=sw.rank, svR=sv.rank; const n=werk.length; let nw,nv;
    if(swR>svR){ nw=Math.max(1,swR-cfg.laagStijg);
      nv=(cfg.verliezerNaarWinnaar && swR-svR<=cfg.drempel)?swR:svR+cfg.laagZak; }
    else { nw=Math.max(1,swR-cfg.hoogStijg); nv=svR+cfg.hoogZak; }
    nw=Math.min(n,Math.max(1,nw)); nv=Math.min(n,Math.max(1,nv));
    if(nw===nv){ if(nv<n) nv+=1; else if(nw>1) nw-=1; }
    const res=new Set([nw,nv]); const besch=[];
    for(let r=1;r<=n;r++) if(!res.has(r)) besch.push(r);
    werk.filter(s=>s!==sw&&s!==sv).sort((a,b)=>a.rank-b.rank).forEach((s,i)=>{s.rank=besch[i];});
    sw.rank=nw; sv.rank=nv;
    const uit={}; werk.forEach(s=>{uit[s.uid]=s.rank;}); return uit;
  };
}

function geldig(rank,N,label){
  const r=Object.values(rank).sort((a,b)=>a-b);
  const verwacht=Array.from({length:N},(_,i)=>i+1);
  check(label+' posities 1..'+N, r, verwacht);
}

const cfg={laagStijg:4,laagZak:2,hoogStijg:1,hoogZak:1,verliezerNaarWinnaar:false,drempel:4};

// ── Scenario van de melding ──────────────────────────────────
const N=50, spelers=Array.from({length:N},(_,i)=>'u'+(i+1));
const verwerk=maakVerwerker(cfg,N,spelers);
let rank={}; spelers.forEach((u,i)=>{rank[u]=i+1;});
console.log('Ewout (1e) wint 6x van Sierk (48e):');
let vorig=rank['u48'];
for(let p=1;p<=6;p++){
  rank=verwerk(rank,'u1','u48');
  const na=rank['u48'];
  check(`partij ${p}: verliezer stijgt niet`, na>=vorig, true);
  console.log(`  partij ${p}: ${vorig} -> ${na}`);
  geldig(rank,N,`partij ${p}`);
  vorig=na;
}
check('verliezer blijft binnen de ladder', rank['u48']<=N, true);

// ── Winnen levert exact laagStijg op ─────────────────────────
let r2={}; spelers.forEach((u,i)=>{r2[u]=i+1;});
const tegen=Object.entries(r2).find(([u,r])=>r===44)[0];
r2=verwerk(r2,'u48',tegen);
check('lager wint van hoger: stijgt laagStijg', 48-r2['u48'], cfg.laagStijg);
check('verliezer zakt laagZak', r2[tegen]-44, cfg.laagZak);

// ── Randgevallen ─────────────────────────────────────────────
const kl=['a','b']; const vk=maakVerwerker(cfg,2,kl);
let r3={a:1,b:2};
r3=vk(r3,'b','a'); check('ladder van 2: b wint', [r3.b,r3.a], [1,2]); geldig(r3,2,'ladder van 2');
r3=vk(r3,'a','b'); check('ladder van 2: a wint terug', [r3.a,r3.b], [1,2]);

const nul={...cfg,hoogStijg:0,hoogZak:0};
const vn=maakVerwerker(nul,3,['x','y','z']);
let r4={x:1,y:2,z:3};
r4=vn(r4,'x','y'); geldig(r4,3,'nul-stijging');
check('nul-stijging: winnaar boven verliezer', r4.x<r4.y, true);

// Laatste speler wint van eerste
let r5={}; spelers.forEach((u,i)=>{r5[u]=i+1;});
r5=verwerk(r5,'u50','u1');
geldig(r5,N,'laatste wint van eerste');
check('laatste stijgt laagStijg', 50-r5['u50'], cfg.laagStijg);

module.exports = staat;

// ============================================================
//  v5.7.0 — AMERIKAANTJE EN HIGH-LOW
// ============================================================
//  De echte functies uit functions/index.js, niet een namaakversie.
const fs_ = require('fs'), path_ = require('path');
const _fnBron = fs_.readFileSync(path_.join(__dirname, '..', 'functions', 'index.js'), 'utf8');
function _knipFn(naam) {
  const re = new RegExp('^function ' + naam + '\\([\\s\\S]*?\\n\\}', 'm');
  const m = _fnBron.match(re);
  if (!m) throw new Error("Functie '" + naam + "' niet gevonden in functions/index.js");
  return m[0];
}
const _kern = new Function(
  _knipFn('verschuivingAmerikaantje') + _knipFn('winstAmerikaantje') +
  _knipFn('verschuivingHighlow') + _knipFn('verschuifAllemaal') +
  'return { verschuivingAmerikaantje, winstAmerikaantje, verschuivingHighlow, verschuifAllemaal };'
)();

console.log('\n══ AMERIKAANTJE — VERSCHUIVING ══');
check('1e/2e/3e',            _kern.verschuivingAmerikaantje([1,2,3]), [2,0,-2]);
check('gedeeld eerste',      _kern.verschuivingAmerikaantje([1,1,3]), [1,1,-2]);
check('gedeeld tweede',      _kern.verschuivingAmerikaantje([1,2,2]), [2,-1,-1]);
check('alle drie gelijk',    _kern.verschuivingAmerikaantje([1,1,1]), [0,0,0]);
check('volgorde maakt niet uit', _kern.verschuivingAmerikaantje([3,1,2]), [-2,2,0]);
check('ongeldige stand geweigerd', _kern.verschuivingAmerikaantje([1,1,2]), null);
check('te weinig spelers geweigerd', _kern.verschuivingAmerikaantje([1,2]), null);
check('elke rij telt op tot nul', [[1,2,3],[1,1,3],[1,2,2],[1,1,1]]
  .map(p => _kern.verschuivingAmerikaantje(p).reduce((a,b)=>a+b,0)), [0,0,0,0]);

console.log('\n══ AMERIKAANTJE — WINST ══');
check('eerste plek is winst',      _kern.winstAmerikaantje([1,2,3]), [true,false,false]);
check('gedeeld eerste: twee winst',_kern.winstAmerikaantje([1,1,3]), [true,true,false]);
check('alle drie gelijk: drie winst', _kern.winstAmerikaantje([1,1,1]), [true,true,true]);

console.log('\n══ HIGH-LOW ══');
check('team 0 wint',   _kern.verschuivingHighlow([0,0,1,1], 0), [1,1,-1,-1]);
check('team 1 wint',   _kern.verschuivingHighlow([0,0,1,1], 1), [-1,-1,1,1]);
check('gelijkspel',    _kern.verschuivingHighlow([0,0,1,1], null), [0,0,0,0]);
check('scheve teams geweigerd', _kern.verschuivingHighlow([0,0,0,1], 0), null);

console.log('\n══ VERSCHUIVEN — VOLGORDE MAG NIET UITMAKEN ══');
const _ladder = () => Array.from({length:12},(_,i)=>({uid:'p'+(i+1), rank:i+1}));
const _stand = l => [...l].sort((a,b)=>a.rank-b.rank).map(s=>s.uid).join(',');
const _a = _kern.verschuifAllemaal(_ladder(), [{uid:'p10',delta:1},{uid:'p11',delta:1}]);
const _b = _kern.verschuifAllemaal(_ladder(), [{uid:'p11',delta:1},{uid:'p10',delta:1}]);
check('gedeeld eerste: zelfde uitkomst ongeacht volgorde', _stand(_a), _stand(_b));
check('beide winnaars stijgen echt een plek',
  [_a.find(s=>s.uid==='p10').rank, _a.find(s=>s.uid==='p11').rank], [9,10]);
const _c = _kern.verschuifAllemaal(_ladder(), [{uid:'p5',delta:2},{uid:'p8',delta:-2}]);
check('winnaar exact +2', _c.find(s=>s.uid==='p5').rank, 3);
check('verliezer exact -2', _c.find(s=>s.uid==='p8').rank, 10);
check('niemand raakt zoek', _c.length, 12);
check('posities blijven 1..12 zonder gaten',
  [...new Set(_c.map(s=>s.rank))].sort((a,b)=>a-b), Array.from({length:12},(_,i)=>i+1));
const _d = _kern.verschuifAllemaal(_ladder(), [{uid:'p1',delta:2},{uid:'p12',delta:-2}]);
check('bovenaan begrensd op 1', _d.find(s=>s.uid==='p1').rank, 1);
check('onderaan begrensd op N', _d.find(s=>s.uid==='p12').rank, 12);
check('onbekende speler wordt overgeslagen',
  _kern.verschuifAllemaal(_ladder(), [{uid:'bestaat_niet',delta:2}]).length, 12);

console.log('\n══ HIGH-LOW — TEAMS EN DOCUMENTVORM (v5.7.1) ══');
const _teamsVan = new Function(
  require('fs').readFileSync(require('path').join(__dirname,'..','js','ronde.js'),'utf8')
    .match(/^function teamsVan[\s\S]*?\n\}/m)[0] + 'return teamsVan;')();
const _vier = { speltype:'highlow', spelers:[{uid:'a'},{uid:'b'},{uid:'c'},{uid:'d'}] };
check('slot 1+2 tegen 3+4', _teamsVan(_vier), [['a','b'],['c','d']]);
check('drie spelers geeft geen teams', _teamsVan({speltype:'highlow',spelers:[{uid:'a'},{uid:'b'},{uid:'c'}]}), null);
check('matchplay geeft geen teams', _teamsVan({speltype:'matchplay',spelers:_vier.spelers}), null);

const _zoek = new Function(
  require('fs').readFileSync(require('path').join(__dirname,'..','js','scores.js'),'utf8')
    .match(/^export function zoekGenesteLijsten[\s\S]*?\n\}/m)[0].replace('export ','') + 'return zoekGenesteLijsten;')();
check('lijst in lijst wordt gevonden', _zoek({teams:[['a','b'],['c','d']]}), ['teams[0]','teams[1]']);
check('lijst van objecten is prima', _zoek({spelers:[{uid:'a'},{uid:'b'}], holes:[{par:4}]}), []);
check('partij zonder teams is schoon',
  _zoek({ partijId:'p1', spelers:[{uid:'a'}], holes:[{par:4,si:1}],
          matchups:[{spelerA:{uid:'a'},spelerB:{uid:'b'}}], scores:{} }), []);


console.log('\n══ SPELVORMEN DIE MEETELLEN (v5.41.0) ══');
// Eén regel beslist of een partij de ladderstand mag bewegen. Hij wordt op drie
// plekken aangeroepen, dus hij wordt hier uit de ECHTE code geknipt.
const _teltMee = new Function(
  require('fs').readFileSync(require('path').join(__dirname,'..','js','store.js'),'utf8')
    .match(/^export function spelvormTeltMee[\s\S]*?\n\}/m)[0].replace('export ','') + 'return spelvormTeltMee;')();
const _uit = { spelvormenMee: { matchplay: true, amerikaantje: false, highlow: true } };
check('ladder van vóór v5.41.0 telt alles mee', _teltMee({}, 'amerikaantje'), true);
check('geen config: telt mee',                  _teltMee(undefined, 'matchplay'), true);
check('uitgezette spelvorm telt niet mee',      _teltMee(_uit, 'amerikaantje'), false);
check('aangezette spelvorm telt wel mee',       _teltMee(_uit, 'matchplay'), true);
check('onbekende spelvorm telt mee',            _teltMee({spelvormenMee:{matchplay:false}}, 'watdanook'), true);
// v5.51.0: Matchplay telt ALTIJD mee (Sierk, 13 oktober 2026) — ook als er
// van vroeger nog `matchplay: false` in de instellingen staat.
check('matchplay telt altijd mee, ook met oud "uit"', _teltMee({spelvormenMee:{matchplay:false}}, 'matchplay'), true);
check('leeg speltype geldt als matchplay',      _teltMee({spelvormenMee:{matchplay:false}}, undefined), true);
// v5.51.0: de nieuwe spelvormen tellen pas mee als de beheerder ze aanzet.
check('nieuwe spelvorm zonder instelling telt niet mee', _teltMee({}, 'skins'), false);
check('nieuwe spelvorm zonder config telt niet mee',     _teltMee(undefined, 'wolf'), false);
check('nieuwe spelvorm aangezet telt mee',      _teltMee({spelvormenMee:{skins:true}}, 'skins'), true);
check('oude spelvorm zonder instelling telt nog steeds mee', _teltMee({spelvormenMee:{skins:true}}, 'highlow'), true);

console.log('\n══ HET STEMPEL OP EEN UITSLAG (v5.41.1) ══');
// Teruggedraaid wint van "telt niet mee": een teruggedraaide uitslag heeft
// altijd ook teltMee:false, en dan hoort er het sterkere woord te staan.
const _stempel = new Function(
  require('fs').readFileSync(require('path').join(__dirname,'..','js','uitslagen.js'),'utf8')
    .match(/^function uitslagStempel[\s\S]*?\n\}/m)[0] + 'return uitslagStempel;')();
check('gewone uitslag krijgt geen stempel',   _stempel({ partijId:'p1' }), '');
check('spelvorm die niet meetelt',            _stempel({ teltMee:false }), 'telt niet mee voor de stand');
check('teruggedraaid wint',                   _stempel({ teltMee:false, teruggedraaid:true }), 'teruggedraaid');
check('lege uitslag valt niet om',            _stempel(null), '');

console.log('\n══ WIE IS EEN GAST (v5.41.2) ══');
// Deze regel stond in v5.40.3 in één scherm ingetypt; een dag later miste het
// scherm "Spelers in <ladder>" hem. Daarom nu één bron, en een test erop.
const _isGast = new Function(
  require('fs').readFileSync(require('path').join(__dirname,'..','js','store.js'),'utf8')
    .match(/^export function isGastProfiel[\s\S]*?\n\}/m)[0].replace('export ','') + 'return isGastProfiel;')();
check('clublid is geen gast',        _isGast({ uid:'u1', naam:'Sierk' }), false);
check('toernooigast is een gast',    _isGast({ uid:'g1', toernooiGast:true }), true);
check('rondegast is een gast',       _isGast({ uid:'g2', rondeGast:true }), true);
check('vlag op false telt niet',     _isGast({ uid:'u2', toernooiGast:false }), false);
check('niets valt niet om',          _isGast(null), false);

// De uitzondering: een gast die tóch in deze ladder zit blijft zichtbaar, anders
// kun je hem er nooit meer uit halen.
const _inLadder = new Set(['g1']);
const _zichtbaar = (users) => users.filter(u => !_isGast(u) || _inLadder.has(u.uid));
const _alle = [{uid:'u1',naam:'Sierk'},{uid:'g1',toernooiGast:true},{uid:'g2',rondeGast:true}];
check('gasten eruit, lid blijft',    _zichtbaar(_alle).map(u=>u.uid), ['u1','g1']);

console.log('\n══ VERBROKEN DATABASEVERBINDING (v5.41.3) ══');
// Sierk zag "FOUT: THE CLIENT HAS ALREADY BEEN TERMINATED." bij het resetten van
// een speler. De app moet de TOESTAND herkennen, niet de handeling.
const _gesloten = new Function(
  require('fs').readFileSync(require('path').join(__dirname,'..','js','config.js'),'utf8')
    .match(/^export function isVerbindingGesloten[\s\S]*?\n\}/m)[0].replace('export ','') + 'return isVerbindingGesloten;')();
check('de echte melding wordt herkend',
  _gesloten({ message: 'The client has already been terminated.' }), true);
check('ook met een code ervoor',
  _gesloten({ code: 'failed-precondition', message: 'FIRESTORE: The client has already been terminated.' }), true);
check('als losse tekst ook',
  _gesloten('The client has already been terminated.'), true);
check('een gewone fout niet',
  _gesloten({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }), false);
check('geen fout valt niet om', _gesloten(null), false);
check('v6.19.2: de crash van Firestore zelf ook',
  _gesloten('Firestore (10.12.0): FIRESTORE (10.12.0) INTERNAL ASSERTION FAILED: Unexpected state'), true);

// De lus-beveiliging: hooguit één keer per halve minuut herladen.
const _mag = new Function(
  'const HERSTEL_PAUZE_MS = 30000;\n' +
  require('fs').readFileSync(require('path').join(__dirname,'..','js','auth.js'),'utf8')
    .match(/^function magHerstellen[\s\S]*?\n\}/m)[0] + 'return magHerstellen;')();
check('eerste keer mag altijd',        _mag(null, 100000), true);
check('meteen daarna niet',            _mag(100000, 100500), false);
check('na precies 30 seconden nog niet', _mag(100000, 130000), false);
check('na 31 seconden weer wel',       _mag(100000, 131000), true);
// v6.19.2: valt hij kort daarna weer om, dan na de pauze nog eens, hooguit drie keer.
const _plan = new Function(
  'const HERSTEL_PAUZE_MS = 30000, HERSTEL_REEKS_MS = 300000, HERSTEL_MAX_REEKS = 3;\n' +
  ['magHerstellen', 'herstelPlan'].map(n => require('fs').readFileSync(require('path').join(__dirname,'..','js','auth.js'),'utf8')
    .match(new RegExp('^function ' + n + '[\\s\\S]*?\\n\\}', 'm'))[0]).join('\n') + 'return herstelPlan;')();
check('herstel: eerste keer nu',              _plan(null, 1000000), { doe: 'nu', aantal: 1 });
check('herstel: 10 s later wachten',          _plan({ ts: 1000000, aantal: 1 }, 1010000), { doe: 'wacht', ms: 20100 });
check('herstel: na de pauze de tweede keer',  _plan({ ts: 1000000, aantal: 1 }, 1031000), { doe: 'nu', aantal: 2 });
check('herstel: na drie keer stoppen',        _plan({ ts: 1000000, aantal: 3 }, 1031000), { doe: 'stop' });
check('herstel: vijf minuten rust begint opnieuw', _plan({ ts: 1000000, aantal: 3 }, 1301000), { doe: 'nu', aantal: 1 });
check('herstel: een spoor van een oude versie (zonder aantal)', _plan({ ts: 1000000 }, 1031000), { doe: 'nu', aantal: 2 });

console.log('\n══ SNELLER OPSTARTEN (v5.46.0) ══');
// Sierk: "het duurt vaak tot wel 30-60 sec voordat de database bereikt is".
const _fs = require('fs'), _pad = require('path');
const _sw = _fs.readFileSync(_pad.join(__dirname,'..','sw.js'),'utf8');
const _authBron = _fs.readFileSync(_pad.join(__dirname,'..','js','auth.js'),'utf8');

// De service worker kiest één bron voor de hele opstart.
const _kies = new Function(_sw.match(/^function kiesBron[\s\S]*?\n\}/m)[0] + 'return kiesBron;')();
check('zelfde versie → uit de kopie',          _kies('v5.46.0', 'v5.46.0'), 'kopie');
check('geen antwoord binnen 3 s → uit de kopie', _kies('v5.46.0', null), 'kopie');
check('nieuwe versie online → van internet',   _kies('v5.46.0', 'v5.47.0'), 'netwerk');

// Het nummer dat de service worker vergelijkt moet het echte versienummer zijn.
// Staat het ernaast, dan haalt elke opstart alles van internet (en is de winst
// weg) — zonder foutmelding.
const _swRegel = _sw.split('\n').find(r => /CACHE_VERSION *=/.test(r)) || '';
const _swApp = (_swRegel.match(/APP_VERSIE *= *'(v[0-9.]+)'/) || [])[1];
const _json = JSON.parse(_fs.readFileSync(_pad.join(__dirname,'..','version.json'),'utf8')).version;
check('APP_VERSIE staat op de CACHE_VERSION-regel', !!_swApp, true);
check('APP_VERSIE in sw.js = version.json', _swApp, _json);
check('de kopie wordt vers gevuld (cache: reload)', /addAll\(STATIC_ASSETS\.map\(u => new Request\(u, \{ cache: 'reload' \}\)\)\)/.test(_sw), true);

// De opstartvragen aan de database gaan tegelijk de deur uit: ze worden
// gestart vóór de eerste keer dat er op de database gewacht wordt.
const _init = _authBron.match(/^async function initFirestore[\s\S]*?\n\}/m)[0];
const _eersteWacht = _init.indexOf('await Promise.all([');
['laadInitieelWachtwoord(store)', 'laadUiStijl(store)', 'getDocs(LADDERS_COL)'].forEach(naam => {
  const plek = _init.indexOf(naam);
  check(`${naam} start vóór het eerste wachten`, plek >= 0 && plek < _eersteWacht, true);
});
// v6.13.0 (route stap 4c): ladder/state werd alleen gelezen voor de oude
// omzetting naar ladders/mp; die is weg, en de vraag ook.
check('ladder/state wordt bij het opstarten niet meer gelezen', _init.includes('getDoc(STATE_DOC)'), false);

// Het regeltje onderaan Beheer.
const _ops = new Function(
  _authBron.match(/^function opstartSeconden[\s\S]*?\n\}/m)[0] +
  _authBron.match(/^function opstartTekst[\s\S]*?\n\}/m)[0] +
  'return { opstartSeconden, opstartTekst };')();
check('onder 10 s met één decimaal',  _ops.opstartSeconden(4230), '4,2 s');
check('boven 10 s afgerond',          _ops.opstartSeconden(37400), '37 s');
check('onzin wordt een vraagteken',   _ops.opstartSeconden(undefined), '?');
check('volledige regel', _ops.opstartTekst({ bestanden: 900, database: 3100, totaal: 4200 }),
  '4,2 s tot beeld (bestanden 0,9 s, database 3,1 s)');
check('logo nog niet weg', _ops.opstartTekst({ bestanden: 900, database: null, totaal: null }),
  'logo nog niet weg (bestanden 0,9 s)');
check('geen spoor → niets', _ops.opstartTekst(null), '');
