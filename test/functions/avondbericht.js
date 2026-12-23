// ============================================================
//  avondbericht.js — v6.19.0 (Sierk, 22 dec 2026); op het scherm sinds
//  v6.22.0 "Dagelijks bericht", met een tijd per ladder
// ------------------------------------------------------------
//  Elke dag op de ingestelde tijd (standaard 21:30): zijn er nieuwe uitslagen sinds het vorige bericht, dan
//  gaan er twee Telegram-berichten naar Sierk (v6.22.2): de gele ladder als foto,
//  en een kort verhaaltje in een kopieerblok. Hij zet het zelf in de
//  WhatsApp-groep. Geen uitslagen = geen bericht.
//
//  Het verhaaltje schrijft Claude. Alles wat erin staat komt uit de feiten
//  hieronder; de server keurt de tekst (keurTekst) en valt bij twijfel terug op
//  een gewone lijst met uitslagen. Wie zakte staat niet als feit in de vraag,
//  dus dat kan ook niet in de tekst komen.
//
//  Alles van buiten (vraagClaude, stuurTelegram, nu) komt als invoer binnen,
//  zodat de servertests het zonder internet kunnen naspelen.
// ============================================================
const path = require('path');

const DAG = 86400000;
const TEKST_MAX = 900;   // kort houden (tot v6.22.2 ook nodig: 1024 tekens onder een foto)

// Standaard alleen de MP-ladder; per ladder aan of uit in Instellingen.
function avondberichtAan(ladderId, cfg) {
  return typeof cfg?.avondbericht === 'boolean' ? cfg.avondbericht : ladderId === 'mp';
}

// v6.22.0: hoe laat? Per ladder een kwartier van 07:00 tot 23:45; niets of iets
// raars ingesteld = 21:30. De server start elk kwartier; `ms` is het geplande
// tijdstip, en wordt naar beneden op een kwartier afgerond.
const TIJD_STANDAARD = '21:30', TIJD_VORM = /^(0[7-9]|1\d|2[0-3]):(00|15|30|45)$/;
const berichtTijd = (cfg) => (typeof cfg?.avondberichtTijd === 'string' && TIJD_VORM.test(cfg.avondberichtTijd) ? cfg.avondberichtTijd : TIJD_STANDAARD);
function aanDeBeurt(cfg, ms) {
  const kwartier = new Date(Math.floor(ms / 900000) * 900000);
  return kwartier.toLocaleTimeString('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) === berichtTijd(cfg);
}

// ─── Letterlijk gelijk aan js/ladder.js (rekentest) ───
function tekenLadderstand(maakCanvas, naam, datum, spelers) {
  const colW = 190;          // ~2/3 van 280
  const rowH = 20;           // compact
  const headerH = 46;
  const padding = 8;
  const helft = Math.ceil(spelers.length / 2);
  const canvasW = colW * 2 + padding * 3;
  const canvasH = headerH + helft * rowH + padding;
  const canvas = maakCanvas(canvasW * 2, canvasH * 2);   // dubbel: scherp op een telefoon
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);

  // Achtergrond geel
  ctx.fillStyle = '#FFE600';
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Header — titel en datum op gelijke hoogte
  const headerY = headerH - 10;
  ctx.fillStyle = '#000000';
  ctx.font = 'bold 15px Arial';
  ctx.textAlign = 'left';
  ctx.fillText('LADDERSTAND ' + naam.toUpperCase(), padding, headerY);
  ctx.font = 'bold 13px Arial';
  ctx.textAlign = 'right';
  ctx.fillText(datum, canvasW - padding, headerY);

  // Scheidingslijn onder header
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padding, headerH);
  ctx.lineTo(canvasW - padding, headerH);
  ctx.stroke();

  // Verticale scheidingslijn midden
  ctx.beginPath();
  ctx.moveTo(canvasW / 2, headerH);
  ctx.lineTo(canvasW / 2, canvasH - padding);
  ctx.stroke();

  // Spelers renderen
  const renderKolom = (startIdx, xOffset) => {
    for (let i = startIdx; i < startIdx + helft && i < spelers.length; i++) {
      const s = spelers[i];
      const y = headerH + (i - startIdx) * rowH;

      // Zebra achtergrond
      ctx.fillStyle = (i - startIdx) % 2 === 0 ? '#FFE600' : '#FFF176';
      ctx.fillRect(xOffset, y, colW, rowH);

      // Ranknummer
      ctx.fillStyle = '#000';
      ctx.font = 'bold 13px Arial';
      ctx.textAlign = 'right';
      ctx.fillText(String(s.rank), xOffset + 28, y + rowH - 5);

      // Naam
      ctx.font = '13px Arial';
      ctx.textAlign = 'left';
      ctx.fillText(s.naam, xOffset + 34, y + rowH - 5);

      // Horizontale lijn
      ctx.strokeStyle = '#bbb';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(xOffset, y + rowH);
      ctx.lineTo(xOffset + colW, y + rowH);
      ctx.stroke();
    }
  };

  renderKolom(0, padding);
  renderKolom(helft, canvasW / 2 + padding / 2);
  return canvas;
}

// ─── Letterlijk gelijk aan js/partij.js (rekentest) ───
function splitsNaam(volleNaam) {
  const voorvoegsels = new Set(
    ['van','de','den','der','het','te','ter','ten','op','in','aan','bij']);
  const delen = String(volleNaam || '').trim().split(/\s+/);
  const voornaam = delen[0] || '';
  let i = 1;
  while (i < delen.length - 1 && voorvoegsels.has(delen[i].toLowerCase())) i++;
  return { voornaam, achternaam: delen.slice(i).join(' ') };
}

function kortNaam(speler, alleSpelers) {
  const { voornaam, achternaam } = splitsNaam(speler.naam);

  const gelijkeVoornaam = (alleSpelers || []).filter(s =>
    s.uid !== speler.uid &&
    splitsNaam(s.naam).voornaam.toLowerCase() === voornaam.toLowerCase());
  if (gelijkeVoornaam.length === 0) return voornaam;

  const anderen = gelijkeVoornaam.map(s => splitsNaam(s.naam).achternaam);
  for (let i = 1; i <= achternaam.length; i++) {
    const stuk = achternaam.slice(0, i);
    if (!anderen.some(a => a.slice(0, i) === stuk)) return voornaam + ' ' + stuk;
  }
  // Twee keer precies dezelfde naam: dan maar de hele naam, die is tenminste eerlijk.
  return speler.naam;
}

let _lettersKlaar = false;
function maakAfbeelding(naam, datum, spelers) {
  // Pas hier laden: de andere functies starten zonder tekenbibliotheek.
  const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
  if (!_lettersKlaar) {
    // Op de server staat geen Arial; Liberation Sans heeft dezelfde maten.
    for (const f of ['Regular', 'Bold']) GlobalFonts.registerFromPath(path.join(__dirname, 'lettertype', `LiberationSans-${f}.ttf`), 'Arial');
    _lettersKlaar = true;
  }
  return tekenLadderstand(createCanvas, naam, datum, spelers).toBuffer('image/png');
}

const amsDatum = (ms, opties) => new Date(ms).toLocaleDateString('nl-NL', { timeZone: 'Europe/Amsterdam', ...opties });

// Wanneer kwam deze uitslag in de app? Een later ingevulde: het invullen.
const _binnen = (u) => Math.max(Number(u.scoreTs) || 0, Number(u.toegevoegdOp) || 0);

/** De nieuwe, meetellende uitslagen, oudste eerst. Eerste keer: het laatste etmaal. */
function nieuweUitslagen(uitslagen, vorige, nu) {
  const gemeld = new Set(vorige?.gemeld || []);
  return (uitslagen || []).filter(u => u && u.partijId && u.teltMee !== false && !u.teruggedraaid
    && (vorige ? !gemeld.has(u.partijId) : _binnen(u) > nu - DAG))
    .sort((a, b) => (a.scoreTs || 0) - (b.scoreTs || 0));
}

/**
 * v6.21.0: de knop "Stuur nu", en er is niets nieuws. Dan de uitslagen van het
 * vorige bericht nog eens (nieuwe tekst); kent hij die niet, dan het etmaal
 * vóór dat bericht, en anders de laatste uitslag.
 */
function vorigeUitslagen(uitslagen, vorige) {
  const tellen = (uitslagen || []).filter(u => u && u.partijId && u.teltMee !== false && !u.teruggedraaid)
    .sort((a, b) => (a.scoreTs || 0) - (b.scoreTs || 0));
  const ids = new Set(vorige?.laatste || []);
  const zelfde = tellen.filter(u => ids.has(u.partijId));
  if (zelfde.length) return zelfde;
  const etmaal = vorige?.op ? tellen.filter(u => _binnen(u) > vorige.op - DAG && _binnen(u) <= vorige.op) : [];
  return etmaal.length ? etmaal : tellen.slice(-1);
}

/** De feiten voor het verhaal: uitslagen in woorden, wie steeg en waarheen, en wie voor het eerst speelde. */
function maakFeiten(uitslagen, stand, standVoor, namen) {
  const kort = (uid, volle) => {
    const alle = Object.entries(namen).map(([u, naam]) => ({ uid: u, naam }));
    return kortNaam({ uid, naam: namen[uid] || volle || '?' }, alle);
  };
  const regels = [], aantal = {};
  for (const u of uitslagen) {
    const uids = u.matchupUids || [];
    for (const x of new Set(u.spelerUids || uids.flatMap(m => [m.a, m.b]))) aantal[x] = (aantal[x] || 0) + 1;
    (u.matchups || []).forEach((m, i) => {
      const p = uids[i];
      const aWint = p ? p.winnaar === p.a : m.winnaar === m.a;
      const w = kort(p ? p.winnaar : null, m.winnaar);
      const l = p ? kort(aWint ? p.b : p.a) : kort(null, aWint ? m.b : m.a);
      regels.push(`${w} won van ${l}${m.score ? ` met ${m.score}` : ''}`);
    });
    if (!(u.matchups || []).length && Array.isArray(u.eindstand) && u.eindstand.length && u.eindstand.every(r => r.positie)) {
      const volgorde = u.eindstand.map((r, i) => ({ p: r.positie, n: kort((u.spelerUids || [])[i], (u.spelers || [])[i]) })).sort((a, b) => a.p - b.p);
      regels.push(`${u.speltype || 'partij'}: ${volgorde.map(r => `${r.p}. ${r.n}`).join(', ')}`);
    }
  }
  const spelers = Object.keys(aantal);
  const voor = Object.fromEntries((standVoor || []).map(r => [r.uid, r.rank]));
  const gestegen = stand.filter(r => spelers.includes(r.uid) && voor[r.uid] > r.rank)
    .map(r => ({ naam: kort(r.uid), van: voor[r.uid], naar: r.rank }));
  return { regels, gestegen, spelers: spelers.map(u => kort(u)), partijen: uitslagen.length };
}

function maakVraag(feiten) {
  return `Je schrijft een kort, vrolijk berichtje in het Nederlands voor de WhatsApp-groep van een golfladder (matchplay).

De uitslagen:
${feiten.regels.map(r => '- ' + r).join('\n')}

Gestegen op de ladder:
${feiten.gestegen.length ? feiten.gestegen.map(g => `- ${g.naam}: van plek ${g.van} naar plek ${g.naar}`).join('\n') : '- niemand'}

Regels:
- Drie tot vijf korte zinnen, in twee of drie alinea's. Hoogstens 700 tekens. Hooguit twee emoji's.
- Begin meteen met de uitslagen: geen begroeting en geen datum of dag (de datum staat er al boven).
- Alleen feiten uit de lijsten hierboven. Verzin niets over het spel, het weer of de baan.
- Noem elke uitslag, met de score zoals hij er staat.
- Gebruik de namen precies zoals ze er staan.
- Noem geen plek van iemand die niet in "Gestegen" staat, en zeg niet dat iemand zakt.
- Geen grapjes over wie verloor.
- Gebruik nooit hij, zij, hem, haar, heer of dame: noem de naam.
- Eindig niet met een vraag of een uitdaging. Stel nergens een vraag.
- Geen kop, geen opmaak, geen aanhalingstekens. Alleen het berichtje.`;
}

/** Klopt de tekst met de feiten? Geeft de reden waarom niet, of null. */
function keurTekst(tekst, feiten) {
  if (!tekst) return 'leeg';
  if (tekst.length > TEKST_MAX) return 'te lang';
  if (tekst.includes('?')) return 'een vraag';
  if (/\b(hij|zij|hem|haar|heer|heren|dame|dames)\b/i.test(tekst)) return 'hij of zij';
  if (/[*_`<>#]/.test(tekst)) return 'opmaak';
  const scores = new Set(feiten.regels.join(' ').match(/\d+&\d+|\d up/g) || []);
  if ((tekst.match(/\d+&\d+|\d up/g) || []).some(s => !scores.has(s))) return 'een score die niet bestaat';
  if ([...scores].some(s => !tekst.includes(s))) return 'een uitslag ontbreekt';
  if (feiten.spelers.some(n => !tekst.includes(n))) return 'een speler ontbreekt';
  const plekken = new Set(feiten.gestegen.flatMap(g => [g.van, g.naar]));
  if ([...tekst.matchAll(/\b(?:plek|plaats|positie|nummer)\s+(\d+)/gi)].some(m => !plekken.has(Number(m[1])))) return 'een plek die niet klopt';
  return null;
}

/** De terugval: de uitslagen op een rij. */
function gewoneLijst(feiten) {
  let uit = '';
  feiten.regels.forEach((r, i) => {
    const rest = feiten.regels.length - i;
    if (uit.length + r.length < TEKST_MAX - 40) uit += (uit ? '\n' : '') + r;
    else if (!uit.endsWith('…')) uit += `\nen nog ${rest} uitslagen…`;
  });
  return uit;
}

async function maakTekst(feiten, vraagClaude) {
  for (let poging = 1; poging <= 2; poging++) {
    try {
      const tekst = String(await vraagClaude(maakVraag(feiten)) || '').trim();
      const mis = keurTekst(tekst, feiten);
      if (!mis) return { tekst, bron: 'claude' };
      console.warn('avondbericht: tekst afgekeurd:', mis);
    } catch (e) { console.warn('avondbericht: Claude gaf geen tekst:', e?.message); }
  }
  return { tekst: gewoneLijst(feiten), bron: 'lijst' };
}

const _html = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Eén ladder. Geeft null als er niets te melden is.
 * nuSturen (v6.21.0): de knop. Werkt ook als het avondbericht uit staat, en
 * herhaalt het vorige bericht als er niets nieuws is.
 */
async function avondberichtVoorLadder({ fs, ladderId, nu, vraagClaude, stuurTelegram, nuSturen = false }) {
  const ref = fs.collection('ladders').doc(ladderId);
  const staatRef = fs.collection('avondberichten').doc(ladderId);
  const [lSnap, standSnap, staatSnap] = await Promise.all([ref.get(), ref.collection('standen').get(), staatRef.get()]);
  const ladder = lSnap.data() || {};
  if (!nuSturen && !avondberichtAan(ladderId, ladder.config)) return null;
  const vorige = staatSnap.exists ? staatSnap.data() : null;
  const alle = Array.isArray(ladder.uitslagen) ? ladder.uitslagen : [];
  let nieuw = nieuweUitslagen(alle, vorige, nu);
  const opnieuw = nuSturen && !nieuw.length;
  if (opnieuw) nieuw = vorigeUitslagen(alle, vorige);
  if (!nieuw.length) return null;

  const leden = new Set(ladder.spelerIds || []);
  const stand = standSnap.docs.filter(d => leden.has(d.id)).map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => a.rank - b.rank);
  const uids = [...new Set([...leden, ...nieuw.flatMap(u => u.spelerUids || [])])];
  const namen = {};
  if (uids.length) (await fs.getAll(...uids.map(u => fs.collection('spelers').doc(u)))).forEach(d => { if (d.exists) namen[d.id] = (d.data() || {}).naam || ''; });

  // De stand vlak vóór de eerste nieuwe uitslag binnenkwam, uit het logboek
  // (elke regel draagt de stand erna).
  const eersteNieuw = Math.min(...nieuw.map(_binnen));
  const grens = Math.max(opnieuw ? 0 : vorige?.op || 0, eersteNieuw - 5 * 60000);
  const logSnap = await ref.collection('gebeurtenissen').where('op', '<=', grens).orderBy('op', 'desc').limit(20).get();
  const standVoor = logSnap.docs.map(d => d.data()).find(g => Array.isArray(g.stand) && g.stand.length)?.stand || [];

  const naam = ladder.naam || ladderId;
  const dag = amsDatum(nu, { weekday: 'long', day: 'numeric', month: 'long' });
  const feiten = maakFeiten(nieuw, stand, standVoor, namen);
  if (!feiten.regels.length) return null;
  const { tekst, bron } = await maakTekst(feiten, vraagClaude);
  const foto = maakAfbeelding(naam, amsDatum(nu, { day: 'numeric', month: 'short' }), stand.map(r => ({ naam: namen[r.uid] || '?', rank: r.rank })));
  // <pre>: één tik kopieert het hele blok. De sterretjes maken de kop vet in WhatsApp.
  await stuurTelegram(foto, `<pre>${_html(`⛳ *Ladder ${naam}, ${dag}*\n\n${tekst}`)}</pre>`);
  // Pas ná het versturen: mislukt dat, dan komen ze er morgen bij.
  await staatRef.set({ op: nu, bron, gemeld: alle.map(u => u && u.partijId).filter(Boolean), laatste: nieuw.map(u => u.partijId) });
  return { uitslagen: nieuw.length, bron, ...(opnieuw ? { opnieuw } : {}) };
}

/**
 * Telegram en Claude, met de sleutels. Een fout noemt nooit het adres (daar zit de sleutel in).
 * v6.22.2: twee losse berichten, eerst de foto en dan de tekst; als onderschrift
 * nam Telegram bij kopiëren de foto niet mee. Lukt de tekst niet, dan nog twee
 * keer proberen: de foto is dan al weg.
 */
function telegramMet(sleutel, wachtMs = 3000) {
  const [token, chat] = String(sleutel || '').trim().split('|');
  const stuur = async (soort, velden) => {
    const vorm = new FormData();
    vorm.append('chat_id', chat);
    for (const v of velden) vorm.append(...v);
    let antw;
    try { antw = await fetch(`https://api.telegram.org/bot${token}/${soort}`, { method: 'POST', body: vorm, signal: AbortSignal.timeout(soort === 'sendPhoto' ? 20000 : 10000) }); }
    catch (_) { throw new Error('Telegram niet bereikbaar'); }
    if (!antw.ok) throw new Error(`Telegram weigerde (${antw.status})`);
  };
  return async (foto, tekst) => {
    if (!token || !chat) throw new Error('Telegram is niet ingesteld');
    await stuur('sendPhoto', [['photo', new Blob([foto], { type: 'image/png' }), 'ladder.png']]);
    for (let poging = 1; ; poging++) {
      try { return await stuur('sendMessage', [['parse_mode', 'HTML'], ['text', tekst]]); }
      catch (e) { if (poging === 3) throw e; await new Promise(r => setTimeout(r, wachtMs)); }
    }
  };
}
function claudeMet(sleutel) {
  return async (vraag) => {
    const antw = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json', 'x-api-key': sleutel, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 4000, output_config: { effort: 'low' }, messages: [{ role: 'user', content: vraag }] }),
    });
    if (!antw.ok) throw new Error(`Claude weigerde (${antw.status})`);
    const d = await antw.json();
    if (d.stop_reason !== 'end_turn') throw new Error(`Claude stopte (${d.stop_reason})`);
    return (d.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  };
}

module.exports = { avondberichtVoorLadder, avondberichtAan, berichtTijd, aanDeBeurt, maakFeiten, maakVraag, keurTekst, gewoneLijst, maakAfbeelding,
  nieuweUitslagen, vorigeUitslagen, telegramMet, claudeMet };
