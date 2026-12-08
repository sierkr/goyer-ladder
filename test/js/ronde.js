// ============================================================
//  ronde.js
// ============================================================
import { db, auth, functions, httpsCallable, IS_TEST, LADDERS_COL, TOERNOOIEN_COL, UITSLAGEN_COL, SNAPSHOTS_COL, ARCHIEF_DOC, UITDAGINGEN_DOC, USERS_DOC, INVITE_DOC, BANEN_DOC, DEFAULT_STATE, esc, escAttr, zetVasteKop } from './config.js';
import { store, alleLadders, activeLadderId, _usersCache, _verwijderdePartijIds, spelvormTeltMee } from './store.js';
import { getLadderData, getLadderConfig, getUsers, saveUsers, isBeheerderRol, isCoordinatorRol, toast, laadUitdagingen } from './auth.js';
import { closeModal } from './admin.js';
import { kortNaamMap, mijnPartij, renderHcpBlok } from './partij.js';
// v5.8.0: alle slagentoekenning komt uit een module, niet meer uit losse
// kopieen per scherm.
import { hcpInstellingen, slagenOpHole, spelerSlagen, koppelSlagen } from './hcp.js';
// v5.51.0: de rekenregels van alle nieuwe spelvormen (en Taliban) staan los.
import { SPELVORMEN, isNieuweSpelvorm, berekenSpelvorm, amerikaantjeHole, geldigePosities,
  uitlegVerschuiving, spelvormNaam, wolfVan, SIXES_KOPPELS, sixesStuk, besliste,
  BONUSSEN, BONUS_VOLGORDE, bonusInstellingen } from './spelvormen.js';
import { getLadderSpelers, ladderStandenGeladen } from './ladder-view.js';
import { renderLadder, berekenWeergaveRangen } from './ladder.js';

// v4.2.0: puntensysteem — de partij-uitslag wordt niet meer client-side
// verwerkt maar via een Cloud Function (verwerkPartijUitslag), zodat de
// afgeschermde punten (ladders/{id}/punten/{uid}) correct berekend kunnen
// worden zonder dat een gewone speler ze hoeft te kunnen lezen. isTest gaat
// mee zodat de functie gegarandeerd in dezelfde database schrijft als waar
// de speler op dat moment zit (productie of test — nooit de verkeerde).
const _verwerkPartijUitslagFn = httpsCallable(functions, 'verwerkPartijUitslag');
// v5.0.0 (punt 1): watch-PIN wordt server-side gemaakt; er staan geen
// refreshTokens meer in Firestore.
const _maakWatchPinFn = httpsCallable(functions, 'maakWatchPin');
// v5.0.0 (punt 4): scores per speler in een eigen document.
import {
  schrijfScore, luisterOpScores, leesScores, arrayNaarHolesMap,
  wijzigPartijOpServer, annuleerPartijOpServer,   // v6.7.0: partij via de server
  leesScoreBladenVanServer   // v6.15.1 (B): de reservekopie
} from './scores.js';
import { getFirestore, doc, collection, onSnapshot, setDoc, getDoc, updateDoc, deleteDoc, getDocs, addDoc, query, where, orderBy } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { autoAdvance, rondeVanSessie, serverFoutTekst } from './auth.js';
import { herstelVerbinding, controleerVerbinding } from './auth.js';   // v6.15.1 (C)
import { isVerbindingGesloten, RESERVE_SLEUTEL, RESERVE_SPOOR_SLEUTEL } from './config.js';   // v6.15.1 (B, C)
import { scoreInvoerStap, SCORE_WACHT_MS } from './config.js';   // v6.14.0 (A)
import { ladderVerschillen, kaartOordeel, waarschuwingStijl } from './kaartcontrole.js';   // v6.15.0
import { waitForPendingWrites } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";   // v6.14.0 (B)
import { renderUitslagen } from './uitslagen.js';


//  RONDE (live scorekaart)
// ============================================================

//  RONDE (live scorekaart)
// ============================================================
// ============================================================
//  v5.7.1 — TEAMINDELING BIJ HIGH-LOW
// ============================================================
//  Eén plek waar bepaald wordt wie met wie speelt: slot 1+2 tegen 3+4. De
//  indeling wordt afgeleid uit de spelersvolgorde en niet opgeslagen — zie de
//  toelichting in js/partij.js. Verandert die regel ooit, dan verandert hij
//  hier, en nergens anders.
function teamsVan(p) {
  const uids = (p?.spelers || []).map(s => s.uid);
  if (p?.speltype !== 'highlow' || uids.length !== 4) return null;
  return [[uids[0], uids[1]], [uids[2], uids[3]]];
}

// ─── Live scores van de eigen partij ─────────────────────────
// v5.0.0 (punt 4): we luisteren op de scoredocumenten van de partij waar de
// speler zelf in zit — een handvol kleine documenten in plaats van het
// complete ladderdocument bij elke toetsaanslag van elke speler. Scheelt
// merkbaar dataverbruik en accu op de baan.
let _scoreUnsub = null;
let _scoreUnsubPartijId = null;
// v5.5.4: ook onthouden op WELK object we luisteren, niet alleen welk partijId.
let _scoreUnsubObj = null;

function koppelScoreListener(p) {
  if (!p || !p.ladderId || !p.partijId) return;

  // ────────────────────────────────────────────────────────────
  // v5.5.4 — WAT ER MIS WAS, EN WAAROM ALLEEN OP DE TELEFOON.
  //
  // Hier stond alleen een vergelijking op partijId:
  //     if (_scoreUnsubPartijId === p.partijId && _scoreUnsub) return;
  //
  // De listener schrijft binnenkomende scores rechtstreeks in het partij-object
  // dat hij bij het koppelen meekreeg. Maar dat object wordt op twee plekken
  // VERVANGEN terwijl het partijId hetzelfde blijft:
  //   - herlaadNaResume() in auth.js, zodra de app terugkomt uit de achtergrond
  //   - de onSnapshot op het ladderdocument
  // Beide zetten alleLadders[idx].actievePartijen op de verse kopie uit het
  // ladderdocument — een oude kopie van de scores, want de echte scores staan
  // sinds v5.0.0 in de subcollectie.
  //
  // Omdat het partijId niet veranderde, dacht deze functie "ik luister al" en
  // bleef hij hangen aan het weggegooide object. Het nieuwe object, dat op het
  // scherm stond, kreeg nooit meer een score binnen.
  //
  // Op een PC valt dat niet op: het tabblad blijft zichtbaar, dus die
  // resume-functie gaat nooit af. Op een telefoon gaat de app voortdurend naar
  // de achtergrond en terug — vandaar dat het uitsluitend daar misging.
  // ────────────────────────────────────────────────────────────
  if (_scoreUnsubPartijId === p.partijId && _scoreUnsub && _scoreUnsubObj === p) {
    return; // al gekoppeld aan precies dit object
  }
  ontkoppelScoreListener();
  _scoreUnsubPartijId = p.partijId;
  _scoreUnsubObj = p;
  _scoreUnsub = luisterOpScores(p.ladderId, p.partijId, p, () => {
    // Scores van (bijvoorbeeld) een flightgenoot binnengekomen: kaart en
    // matchstand verversen. renderScorecard() alleen aanroepen als het
    // scherm daadwerkelijk zichtbaar is, om typen niet te onderbreken.
    try {
      const zichtbaar = document.getElementById('page-ronde')?.classList.contains('active');
      if (zichtbaar) renderScorecard();
      renderMatchOverview();
      tekenVerschillen();   // v6.15.0: ook de regel in het afsluitvenster
    } catch (e) { console.warn('score-update renderen mislukt:', e); }
  }, zetWachtrij);   // v6.14.0 (B): Firestore meldt of er nog iets in de wachtrij staat
}

function ontkoppelScoreListener() {
  if (_scoreUnsub) { try { _scoreUnsub(); } catch(_) {} }
  _scoreUnsub = null;
  _scoreUnsubPartijId = null;
  _scoreUnsubObj = null;
}

// ============================================================
//  DE QR-CODE VAN DEZE RONDE — v5.40.0
// ------------------------------------------------------------
//  Sierk: "een unieke QR per ronde en scan je die dan zit je in die ronde."
//
//  De code wordt op de SERVER getekend (maakRondeQr). Twee redenen: de sleutel
//  hoort niet in de app te worden bedacht, en zo komt er geen code van buiten
//  in de browser. De app toont alleen wat ze terugkrijgt.
//
//  ⚠ Het adres gaat mee vanuit de app (`basis`), want alleen de browser weet of
//  hij op de test- of de live-omgeving draait. De server controleert dat het
//  een http(s)-adres is; hij bouwt er de rest zelf omheen.
// ============================================================
const _maakRondeQrFn = httpsCallable(functions, 'maakRondeQr');

// v5.49.0: `soort` is 'gast' (de knop van altijd) of 'speler' (de tweede
// knop). Dezelfde modal; alleen de titel, de uitleg en de sleutel verschillen.
const RONDE_QR_TEKST = {
  gast: {
    titel: 'QR-code voor gasten',
    uitleg: 'Laat dit scherm zien aan je gast. Wie hem scant komt meteen in deze ronde '
          + 'en kan scores invullen — ook die van jou. Zodra de partij is verwerkt '
          + 'werkt de code niet meer.',
  },
  // v5.50.0: dit is nu de enige knop ("QR-code voor de flight"). De gasttekst
  // hierboven blijft staan voor wie toonRondeQr() zonder soort aanroept.
  speler: {
    titel: 'QR-code voor de flight',
    uitleg: 'Laat dit zien aan je medespelers, ook gasten. Wie scant tikt zijn eigen '
          + 'naam aan en komt in deze ronde. Zodra de partij is verwerkt werkt de code '
          + 'niet meer.',
  },
};

async function toonRondeQr(soort = 'gast') {
  if (soort !== 'speler') soort = 'gast';
  const p = mijnPartij();
  if (!p) { toast('Er loopt geen ronde'); return; }
  const vak   = document.getElementById('ronde-qr-vak');
  const adres = document.getElementById('ronde-qr-adres');
  if (!vak || !adres) return;
  const titel  = document.getElementById('ronde-qr-titel');
  const uitleg = document.getElementById('ronde-qr-uitleg');
  if (titel)  titel.textContent  = RONDE_QR_TEKST[soort].titel;
  if (uitleg) uitleg.textContent = RONDE_QR_TEKST[soort].uitleg;

  vak.innerHTML = '<div style="padding:18px;text-align:center;color:var(--mid);font-size:13px">Code maken…</div>';
  adres.textContent = '';
  document.getElementById('modal-ronde-qr').classList.add('open');

  try {
    const uit = await _maakRondeQrFn({
      ladderId: p.ladderId,
      partijId: p.partijId,
      basis: `${window.location.origin}${window.location.pathname}`,
      soort,
      isTest: IS_TEST,
    });
    const svg = uit?.data?.svg;
    if (!svg) throw new Error('geen code ontvangen');
    // De server stuurt een volledige <svg>. Die krijgt hier een vaste breedte
    // mee; zonder dat komt hij op sommige telefoons als postzegel binnen.
    vak.innerHTML = svg.replace('<svg', '<svg style="width:100%;height:auto;display:block"');
    adres.textContent = uit.data.url || '';
  } catch (e) {
    vak.innerHTML = '<div style="padding:18px;text-align:center;color:var(--alert-text);font-size:13px">'
      + 'De code kon niet gemaakt worden.</div>';
    console.warn('ronde-QR mislukt:', e?.code || e?.message);
  }
}
window.toonRondeQr = toonRondeQr;

function renderRonde() {
  const p = mijnPartij();
  if (!p) {
    ontkoppelScoreListener();
    // v5.49.1: wie met een QR-code binnenkwam, heeft hier een ronde. Staat hij
    // er (nog) niet, dan wordt hij opgehaald (auth.js, laadRondeVanSessie) — dus
    // geen "Geen actieve partij" en geen verwijzing naar een Partij-tabblad dat
    // zo iemand niet heeft. Is de ronde echt voorbij, dan wordt hij uitgelogd.
    const tekst = document.querySelector('#ronde-empty p');
    if (tekst) {
      if (tekst.dataset.standaard === undefined) tekst.dataset.standaard = tekst.innerHTML;
      tekst.innerHTML = rondeVanSessie() ? 'Ronde ophalen…' : tekst.dataset.standaard;
    }
    document.getElementById('ronde-empty').style.display = 'block';
    document.getElementById('ronde-content').style.display = 'none';
    return;
  }
  koppelScoreListener(p);
  verstuurScoreReserve();   // v6.15.1 (B): wat de vorige keer niet aankwam
  // v5.40.0 / v5.40.2: wat een gast met een ronde-QR niet hoort te zien.
  //
  //  De QR zelf hoeft hij niet door te geven. De andere drie waren voor hem
  //  doodlopend: de server weigert een ronde-sessie bij het verwerken van een
  //  uitslag en bij de horloge-pincode, en de databaseregels laten hem de
  //  partij niet wijzigen. Hij kreeg dus een knop die alleen een foutmelding
  //  kon geven. Sierk, 20 september 2026, na de eerste echte ronde.
  //
  //  ⚠ Dit is opruimen, geen beveiliging. Die staat in firestore.rules en in
  //  de serverfuncties, en blijft daar staan.
  const isGast = !!rondeVanSessie();
  ['ronde-qr-btn', 'ronde-instellingen-btn', 'ronde-afsluiten-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = isGast ? 'none' : '';
  });
  document.getElementById('ronde-empty').style.display = 'none';
  document.getElementById('ronde-content').style.display = 'block';
  document.getElementById('ronde-baan-naam').textContent = p.baan;
  const ladderNaam = alleLadders.find(l => l.id === p.ladderId)?.naam || '';
  document.getElementById('ronde-holes-badge').textContent = p.holes.length + ' holes' + (ladderNaam ? ' · ' + ladderNaam : '');
  renderScorecard();
  renderMatchOverview();
  renderWatchPin(); // v3.0.0-11.79: auto PIN in gele badge
  // HCP slagen blok — v5.8.0: volgt de spelvorm en de instellingen van deze
  // partij in plaats van altijd koppels met een vaste 75% te tonen.
  if (p.spelers && p.holes) {
    renderHcpBlok(p.spelers, p.holes, p, 'ronde-hcp-blok', p.speltype);
  }
}

// ============================================================
//  v6.13.2 — DE TOTALEN EN PUNTEN OP ÉÉN PLEK
// ------------------------------------------------------------
//  Sierk, 7 dec 2026: "Ook de score tijdens de ronde wordt niet meteen goed
//  opgeteld weergegeven. Je moet de tab verlaten en weer terug voordat deze
//  klopt." Gemeten op de pc: drie holes ingetikt, de kaart werd nooit opnieuw
//  getekend en de totaalrij bleef "—" (op 6.6.3 wel, binnen ongeveer 5 s).
//
//  Waarom: bij eigen invoer tekende updateScore() alleen het matchoverzicht.
//  De totaalrij en de puntenkolom kwamen pas bij als de scoreluisteraar iets
//  nieuws zag. Maar de eigen score stond dan al in het geheugen ("niets
//  nieuws"). Tot 6.7.0 tekende de vijf-secondenkopie naar het ladderblad de
//  kaart steeds opnieuw; die is in 6.7.0 weggehaald (route stap 1b).
//
//  Nu maken deze twee functies de puntencel per hole en de totaalrij. Zowel
//  renderScorecard() als werkScorecardTotalenBij() gebruiken ze. Het
//  bijtekenen vervangt alleen deze cellen, nooit de invoervakjes, zodat het
//  toetsenbord open blijft en autoAdvance() gewoon doorspringt.
// ============================================================
function _puntenCelHtml(p, holeIdx, _sv) {
  const id = `id="sc-punten-${holeIdx}"`;
  // v3.0.0-11.97: Amerikaantje punten-kolom
  if (p.speltype === 'amerikaantje') {
    const punten = berekenAmerikaaanjeHole(holeIdx);
    return punten
      ? `<td ${id} style="text-align:center;font-family:'DM Mono',monospace;font-size:12px;color:var(--mid);white-space:nowrap">${esc(punten.join('-'))}</td>`
      : `<td ${id} style="text-align:center;color:var(--light);font-size:11px">—</td>`;
  }
  if (p.speltype === 'highlow') {
    // v3.0.3: team-punten deze hole (T1–T2)
    const hl = berekenHighlowHole(holeIdx);
    return hl
      ? `<td ${id} style="text-align:center;font-family:'DM Mono',monospace;font-size:12px;color:var(--mid);white-space:nowrap">${hl.teamPunten[0]}–${hl.teamPunten[1]}</td>`
      : `<td ${id} style="text-align:center;color:var(--light);font-size:11px">—</td>`;
  }
  if (_sv) {
    // v5.51.0: punten van de nieuwe spelvormen. "kies" bij Wolf als de wolf
    // nog niet heeft gekozen; "→ 3" bij Skins als de hole doorschuift.
    const h = _sv.perHole[holeIdx];
    // v5.52.0: bonussen bij Skins als tweede regel, bijv. "+0-1-0".
    const bon = _sv.info?.bonus?.perHole?.[holeIdx];
    const bonTekst = bon ? `<div style="font-size:10px;color:var(--gold)">+${esc(bon.join('-'))}</div>` : '';
    return h
      ? `<td ${id} style="text-align:center;font-family:'DM Mono',monospace;font-size:12px;color:${h.open ? 'var(--red)' : 'var(--mid)'};white-space:nowrap">${esc(h.tekst)}${bonTekst}</td>`
      : `<td ${id} style="text-align:center;color:var(--light);font-size:11px">—${bonTekst}</td>`;
  }
  return '';
}

function _totaalRijInhoud(p, _sv) {
  let html = `<td style="padding:6px 8px;font-size:12px;font-weight:600;color:var(--mid)">Totaal</td>`;
  p.spelers.forEach(s => {
    const scoreArr = Array.isArray(p.scores?.[s.uid]) ? p.scores[s.uid] : [];
    let totaal = 0;
    p.holes.forEach((_, holeIdx) => { const val = scoreArr[holeIdx] ?? null; if (val !== null) totaal += val; });
    const filled = scoreArr.filter(v => v !== null).length;
    html += `<td style="text-align:center;font-family:'DM Mono',monospace;font-weight:700;font-size:14px">${filled > 0 ? totaal : '—'}</td>`;
  });
  // v3.0.0-11.97: totaal punten kolom
  if (p.speltype === 'amerikaantje') {
    const totaalPunten = p.spelers.map((s, si) => {
      let som = 0;
      p.holes.forEach((_, hi) => {
        const pt = berekenAmerikaaanjeHole(hi);
        if (pt) som += pt[si];
      });
      return som;
    });
    html += `<td style="text-align:center;font-family:'DM Mono',monospace;font-weight:700;font-size:13px;color:var(--green)">${esc(totaalPunten.join('-'))}</td>`;
  } else if (p.speltype === 'highlow') {
    // v3.0.3: team-totalen
    let tA = 0, tB = 0;
    p.holes.forEach((_, hi) => {
      const hl = berekenHighlowHole(hi);
      if (hl) { tA += hl.teamPunten[0]; tB += hl.teamPunten[1]; }
    });
    html += `<td style="text-align:center;font-family:'DM Mono',monospace;font-weight:700;font-size:13px;color:var(--green)">${tA}–${tB}</td>`;
  } else if (_sv) {
    // v5.52.0: bij bonussen de skins en de bonussen apart, plus wat telt.
    const bi = _sv.info?.bonus;
    const tot = bi ? _sv.info.skinsTotalen : _sv.totalen;
    const extra = bi ? `<div style="font-size:10px;font-weight:400;color:var(--gold)">+${esc(bi.totalen.join('-'))} bonus</div>` : '';
    html += `<td style="text-align:center;font-family:'DM Mono',monospace;font-weight:700;font-size:13px;color:var(--green)">${esc(tot.map(_puntTekst).join('-'))}${extra}</td>`;
  }
  return html;
}

// Na eigen invoer: alleen de puntencellen en de totaalrij opnieuw, met wat er
// nu in het geheugen staat. Raakt geen invoervakje aan.
function werkScorecardTotalenBij() {
  const p = mijnPartij();
  if (!p || !Array.isArray(p.holes)) return;
  const rij = document.getElementById('sc-totaalrij');
  if (!rij) return;
  const _sv = spelvormUitkomst(p);
  p.holes.forEach((_, holeIdx) => {
    const cel = document.getElementById(`sc-punten-${holeIdx}`);
    if (cel) cel.outerHTML = _puntenCelHtml(p, holeIdx, _sv);
  });
  rij.innerHTML = _totaalRijInhoud(p, _sv);
}

function renderScorecard() {
  const p = mijnPartij();
  if (!p) return;

  const naamMap = kortNaamMap(p.spelers);

  // v3.0.3: team-labels voor High-Low (uid → team-index)
  const teamLabel = {};
  const _teams133 = teamsVan(p);
  if (_teams133) {
    _teams133.forEach((team, ti) => team.forEach(uid => { teamLabel[uid] = ti; }));
  }

  // HEAD
  let headHtml = '<tr><th class="player-col" style="text-align:left">Hole</th>';
  p.spelers.forEach(s => {
    headHtml += `<th style="text-align:center;font-family:'DM Sans',sans-serif;font-size:12px">
      ${p.speltype === 'highlow' && teamLabel[s.uid] !== undefined ? `<span style="display:inline-block;font-size:9px;font-weight:700;padding:1px 5px;border-radius:6px;margin-bottom:2px;background:rgba(255,255,255,0.22);color:#fff">T${teamLabel[s.uid] + 1}</span><br>` : ''}<span onclick="editPartijHcp('${escAttr(s.uid)}')" style="cursor:pointer;border-bottom:1px dashed rgba(255,255,255,0.45)" title="Tik op de naam om de handicap aan te passen">${esc(naamMap[s.uid])}</span>
    </th>`;
  });
  // v3.0.0-11.97: extra kolom voor Amerikaantje punten
  if (p.speltype === 'amerikaantje') {
    headHtml += `<th style="text-align:center;font-family:'DM Sans',sans-serif;font-size:12px;color:rgba(255,255,255,0.8)">Punten</th>`;
  } else if (p.speltype === 'highlow') {
    // v3.0.3: team-punten kolom
    headHtml += `<th style="text-align:center;font-family:'DM Sans',sans-serif;font-size:12px;color:rgba(255,255,255,0.8)">T1–T2</th>`;
  } else if (isNieuweSpelvorm(p.speltype)) {
    // v5.51.0
    headHtml += `<th style="text-align:center;font-family:'DM Sans',sans-serif;font-size:12px;color:rgba(255,255,255,0.8)">Punten</th>`;
  }
  headHtml += '</tr>';
  const _sv = spelvormUitkomst(p);   // v5.51.0: één keer per tekening
  document.getElementById('scorecard-head').innerHTML = headHtml;

  // BODY — rijen = holes, kolommen = spelers
  // DOM-volgorde: hole1/speler1, hole1/speler2, hole2/speler1 ...
  // Zodat iOS pijltjes per hole langs alle spelers gaan
  let bodyHtml = '';

  p.holes.forEach((h, holeIdx) => {
    bodyHtml += `<tr>
      <td style="padding:4px 8px 4px 8px;font-family:'DM Mono',monospace;white-space:nowrap;min-width:44px">
        <div style="display:flex;align-items:center;gap:3px">
          <span style="font-weight:700;font-size:15px;line-height:1">${((p.startHole - 1 + holeIdx) % 18) + 1}</span>
          <div style="display:flex;flex-direction:column;line-height:1.2">
            <span class="hole-par">p${h.par}</span>
            <span class="hole-si">SI ${h.si}</span>
          </div>
        </div>
      </td>`;
    p.spelers.forEach((s, si) => {
      const scoreArr = Array.isArray(p.scores?.[s.uid]) ? p.scores[s.uid] : [];
      const val = scoreArr[holeIdx] ?? null;
      const inputId = `score-${s.uid}-${holeIdx}`;
      const tabIdx = holeIdx * p.spelers.length + si + 1;
      bodyHtml += `<td style="text-align:center"><input
        id="${escAttr(inputId)}"
        type="number"
        inputmode="numeric"
        pattern="[0-9]*"
        min="1" max="12"
        tabindex="${tabIdx}"
        value="${val !== null ? val : ''}"
        onfocus="this.select();setTimeout(()=>this.scrollIntoView({behavior:'smooth',block:'center'}),300)" oninput="scoreVakInvoer(this,'${escAttr(s.uid)}',${holeIdx})"
        style="width:38px;padding:3px;text-align:center;font-size:13px;font-family:'DM Mono',monospace;border:1.5px solid #e0ddd4;border-radius:5px"
      ></td>`;
    });
    bodyHtml += _puntenCelHtml(p, holeIdx, _sv);   // v6.13.2: één bron, ook voor het bijtekenen
    bodyHtml += '</tr>';
    bodyHtml += _extraRijHtml(p, holeIdx, naamMap);   // v5.51.0: Wolf / Bingo Bango Bongo
  });

  // Totaalrij — v6.13.2: met een id, zodat updateScore() hem kan bijtekenen.
  bodyHtml += `<tr id="sc-totaalrij" style="border-top:2px solid #e0ddd4">${_totaalRijInhoud(p, _sv)}`;
  bodyHtml += '</tr>';

  // v3.0.0-11.21: onthoud waar focus stond vóór innerHTML vervanging,
  // zodat na re-render (bv. door Firestore listener) het toetsenbord open blijft.
  const focusedId = document.activeElement?.id || null;
  const scorecardBody = document.getElementById('scorecard-body');
  const focusIsBinnenScorecard = focusedId && scorecardBody.contains(document.activeElement);

  scorecardBody.innerHTML = bodyHtml;
  zetVasteKop(document.getElementById('scorecard-table'));   // v6.5.4
  tekenVerzendStatus();   // v6.14.0 (B): de randen opnieuw na het tekenen
  tekenVerschillen();     // v6.15.0: de rode randen bij een verschil

  // Herstel focus als die binnen de scorecard stond
  if (focusIsBinnenScorecard && focusedId) {
    const herstel = document.getElementById(focusedId);
    if (herstel) {
      herstel.focus({ preventScroll: true });
    }
  }
}

// ============================================================
//  SCORE OPSLAAN — v5.0.0 (punt 4)
// ------------------------------------------------------------
//  Tot v4.2.0 schreef elke toetsaanslag via slaActievePartijenOp() de
//  COMPLETE actievePartijen-array van de hele ladder terug. Twee flights op
//  dezelfde ladder wisten daarmee elkaars holes, en het horloge deed hetzelfde
//  op datzelfde veld. Zie js/scores.js voor de volledige uitleg.
//
//  Nu: één veld van één speler (`holes.7` in
//  ladders/{id}/partijen/{partijId}/scores/{uid}). Botsen kan niet meer.
//
//  Sinds v6.7.0 wordt de oude array (de lopende lijst) niet meer vanuit de
//  app bijgewerkt; alleen de server schrijft hem, zonder scores.
// ============================================================

// Verzamelt schrijfacties per (partij, speler, hole) en stuurt ze na een korte
// stilte weg. Voorkomt drie schrijfacties als iemand een score twee keer
// corrigeert, zonder dat een score ooit langer dan een halve seconde blijft
// hangen. Bij het afsluiten van de partij wordt de buffer eerst geleegd.
const _scoreDebounce = new Map(); // sleutel -> timeoutId
// v6.14.0 (B): per sleutel sinds wanneer hij openstaat en hoeveel
// schrijfacties onderweg zijn; een sleutel gaat pas weg als alles bevestigd is
// en er geen nieuwe score voor hetzelfde vakje meer wacht.
const _scoreInVlucht = new Map(); // sleutel -> { sinds, open }
const SCORE_DEBOUNCE_MS = 400;

function _scoreSleutel(ladderId, partijId, uid, holeIdx) {
  return `${ladderId}|${partijId}|${uid}|${holeIdx}`;
}

// ============================================================
//  v6.15.1 (B) — DE RESERVEKOPIE VAN SCORES
// ------------------------------------------------------------
//  Sierk, 8 dec 2026, op de baan: na het opnieuw openen waren de ingevulde
//  scores weg. Ze stonden niet op de server én niet in de opslag van
//  Firestore op de telefoon (oorzaak: zie js/config.js, v6.15.1). Daarom
//  bewaart de app elke score eerst zelf (localStorage, los van Firestore) en
//  haalt hem pas weg als de server hem bevestigd heeft. Bij het tonen van de
//  ronde stuurt hij wat er nog in staat alsnog — maar alleen als mijn eigen
//  kaart op de server dat getal nog niet heeft (dan kan hij niets van een
//  ander overschrijven dat al goed stond). Alleen voor de eigen lopende partij;
//  na 2 dagen gaat een achtergebleven score weg.
// ============================================================
const RESERVE_MAX_MS = 2 * 24 * 3600 * 1000;
let _reserveTeller = Date.now();
function _leesReserve() {
  try { const r = JSON.parse(localStorage.getItem(RESERVE_SLEUTEL) || '{}'); return (r && typeof r === 'object') ? r : {}; }
  catch (_) { return {}; }
}
function _schrijfReserve(r) {
  try {
    if (Object.keys(r).length) localStorage.setItem(RESERVE_SLEUTEL, JSON.stringify(r));
    else localStorage.removeItem(RESERVE_SLEUTEL);
  } catch (_) { /* privémodus of vol: dan zonder reservekopie, zoals tot 6.15.0 */ }
}
function reserveZet(sleutel, item) { const r = _leesReserve(); r[sleutel] = item; _schrijfReserve(r); }
function reserveWeg(sleutel, n) {
  const r = _leesReserve();
  if (r[sleutel] && r[sleutel].n === n) { delete r[sleutel]; _schrijfReserve(r); }
}
// Puur: wat er met een score uit de reservekopie moet gebeuren, gegeven wat
// er op mijn eigen kaart op de server staat (undefined = niets).
function reserveBesluit(item, opServer, nu) {
  if (!item || typeof item.ts !== 'number' || nu - item.ts > RESERVE_MAX_MS) return 'weg';
  const s = (opServer === undefined ? null : opServer);
  return s === item.waarde ? 'weg' : 'opnieuw';
}
let _reserveBezig = false;
let _reserveLaatst = 0;
const RESERVE_PAUZE_MS = 30000;   // hooguit eens per halve minuut naar de server kijken
async function verstuurScoreReserve({ forceer = false } = {}) {
  if (_reserveBezig) return;
  const nu = Date.now();
  const r = _leesReserve();
  let opgeruimd = false;
  for (const [k, it] of Object.entries(r)) {
    if (!it || typeof it.ts !== 'number' || nu - it.ts > RESERVE_MAX_MS) { delete r[k]; opgeruimd = true; }
  }
  if (opgeruimd) _schrijfReserve(r);
  const p = mijnPartij();
  const mij = auth.currentUser?.uid || null;
  if (!p || !mij) return;
  const items = Object.entries(r).filter(([k, it]) => it.ladderId === p.ladderId && it.partijId === p.partijId
    && it.mij === mij && !_scoreDebounce.has(k) && !_scoreInVlucht.has(k));
  if (!items.length) return;
  if (!forceer && nu - _reserveLaatst < RESERVE_PAUZE_MS) return;
  _reserveLaatst = nu;
  _reserveBezig = true;
  try {
    let bladen;
    try { bladen = await leesScoreBladenVanServer(p.ladderId, p.partijId); }
    catch (e) {
      if (isVerbindingGesloten(e)) herstelVerbinding('reservekopie versturen');
      return;   // geen bereik: bij de volgende keer tonen of bij 'online' opnieuw
    }
    if (mijnPartij() !== p) return;
    let opnieuw = 0;
    for (const [k, it] of items) {
      if (_scoreDebounce.has(k) || _scoreInVlucht.has(k)) continue;   // intussen opnieuw ingetikt
      const eigen = bladen[it.uid]?.kaarten?.[mij]?.[String(it.holeIdx)];
      if (reserveBesluit(it, eigen, nu) === 'weg') { reserveWeg(k, it.n); continue; }
      opnieuw++;
      await updateScore(it.uid, it.holeIdx, it.waarde === null ? '' : String(it.waarde));
    }
    if (!opnieuw) return;
    try {
      const oud = JSON.parse(localStorage.getItem(RESERVE_SPOOR_SLEUTEL) || 'null');
      localStorage.setItem(RESERVE_SPOOR_SLEUTEL, JSON.stringify({ ts: Date.now(), aantal: ((oud && oud.aantal) || 0) + 1, scores: opnieuw }));
    } catch (_) {}
    toast(`${opnieuw === 1 ? '1 score' : opnieuw + ' scores'} van eerder alsnog verstuurd`, 6000);
    const pagina = document.getElementById('page-ronde');
    const typtNu = document.activeElement && document.activeElement.closest && document.activeElement.closest('#scorecard-body');
    if (pagina?.classList.contains('active') && !typtNu) renderScorecard();
  } catch (e) {
    console.warn('reservekopie versturen mislukt:', e?.code || e?.message || e);
  } finally {
    _reserveBezig = false;
  }
}
if (typeof window !== 'undefined') window.addEventListener('online', () => { verstuurScoreReserve({ forceer: true }); });

async function _flushScore(ladderId, partijId, uid, holeIdx, waarde, n) {
  const sleutel = _scoreSleutel(ladderId, partijId, uid, holeIdx);
  const info = _scoreInVlucht.get(sleutel) || { sinds: Date.now(), open: 0 };
  info.open++;
  _scoreInVlucht.set(sleutel, info);
  try {
    await schrijfScore(ladderId, partijId, uid, holeIdx, waarde);
    if (n !== undefined) reserveWeg(sleutel, n);   // v6.15.1 (B): de server heeft hem
  } catch (e) {
    // Niet stil laten mislukken: de speler denkt anders dat de score staat.
    console.error('[updateScore] opslaan mislukt:', e?.code || e);
    // v6.15.1 (C): is de verbinding met de database dicht, dan helpt alleen
    // opnieuw laden; de score staat in de reservekopie en gaat daarna alsnog.
    if (isVerbindingGesloten(e)) { herstelVerbinding('score opslaan'); return; }
    toast('Score kon niet worden opgeslagen — controleer je verbinding');
  } finally {
    info.open--;
    if (info.open <= 0 && !_scoreDebounce.has(sleutel)) _scoreInVlucht.delete(sleutel);
    tekenVerzendStatus();
  }
}

/**
 * Wacht tot alle openstaande scores bij de server zijn. Wordt aangeroepen vóór
 * het afsluiten van een partij, zodat de laatste hole gegarandeerd meetelt in
 * de uitslagcontrole en op de scorekaart van de server.
 *
 * v6.14.0 (evaluatie 7 dec 2026, B): tot nu wachtte dit op scores die al
 * onderweg waren hoogstens 1 seconde, en op een score die nog moest vertrekken
 * eindeloos (zonder bereik bleef "Uitslag verwerken" dan hangen). Nu: alles
 * meteen versturen, dan wachten tot de server alles heeft (ook wat Firestore
 * na een herstart nog in de wachtrij heeft), hoogstens `maxMs`. Lukt dat niet,
 * dan NIET afsluiten (false) en dat zeggen; na het afsluiten weigert de
 * database scores die later binnenkomen (regel sinds 6.7.0).
 */
const GEEN_BEREIK_AFSLUITEN = 'Geen bereik — je scores staan veilig op je telefoon; afsluiten lukt zodra je bereik hebt.';
async function wachtOpScoreOpslag({ maxMs = 20000 } = {}) {
  for (const [sleutel, info] of Array.from(_scoreDebounce.entries())) {
    clearTimeout(info.timeoutId);
    _scoreDebounce.delete(sleutel);
    _flushScore(info.ladderId, info.partijId, info.uid, info.holeIdx, info.waarde, info.n);
  }
  let gestopt = false;
  const eigenScores = (async () => {
    while (!gestopt && _scoreInVlucht.size > 0) await new Promise(r => setTimeout(r, 100));
  })();
  const klaar = Promise.all([eigenScores, waitForPendingWrites(db)]).then(() => true, () => true);
  const melder = setTimeout(() => { try { toast('Je laatste scores worden nog verzonden…', maxMs); } catch (_) {} }, 1000);
  const gelukt = await Promise.race([klaar, new Promise(r => setTimeout(() => r(false), maxMs))]);
  gestopt = true;
  clearTimeout(melder);
  if (!gelukt) { try { toast(GEEN_BEREIK_AFSLUITEN, 12000); } catch (_) {} }
  return gelukt;
}

// ============================================================
//  v6.14.0 (evaluatie 7 dec 2026, B) — WACHT OP BEREIK
// ------------------------------------------------------------
//  Tot nu zag het scherm er zonder bereik precies zo uit als met. Nu krijgt
//  een vakje waarvan de score na 3 seconden nog niet bij de server is een
//  andere rand, en staat er boven de kaart "Wacht op bereik". Pas na 3 s, zodat
//  het bij gewoon bereik niet bij elke toets even opflitst (een vals alarm
//  maakt de melding waardeloos).
//  Bron 1: wat deze app zelf nog onderweg heeft (_scoreInVlucht, per vakje).
//  Bron 2: Firestore zelf (hasPendingWrites op de scorebladen), ook na een
//  herstart van de app — dan weten we niet welk vakje, alleen dát er iets wacht.
// ============================================================
const VERZEND_DREMPEL_MS = 3000;
const VASTGELOPEN_MS = 10000;          // v6.15.1 (C)
let _laatsteVerbindingscontrole = 0;   // v6.15.1 (C)
// v6.15.1 (D): de tekst boven de kaart. Puur, zodat de rekentest hem natelt.
function verzendTekst(aantal, geenNetwerk) {
  const wat = aantal === 1 ? '1 score' : aantal > 1 ? aantal + ' scores' : 'scores';
  return geenNetwerk ? `Wacht op bereik — ${wat} nog niet verzonden`
    : `${wat.charAt(0).toUpperCase() + wat.slice(1)} nog niet verzonden`;
}
let _verzendTimer = null;
let _wachtrijSinds = null;
function zetWachtrij(bezig) {
  if (bezig) { if (_wachtrijSinds === null) _wachtrijSinds = Date.now(); }
  else _wachtrijSinds = null;
  tekenVerzendStatus();
}
function tekenVerzendStatus() {
  try {
    const nu = Date.now();
    const p = mijnPartij();
    const lang = new Set();
    for (const [sleutel, info] of _scoreInVlucht) {
      const delen = sleutel.split('|');
      if (p && delen[1] === p.partijId && nu - info.sinds >= VERZEND_DREMPEL_MS) lang.add(`score-${delen[2]}-${delen[3]}`);
    }
    document.querySelectorAll('#scorecard-body input.score-wacht').forEach(inp => {
      if (!lang.has(inp.id)) inp.classList.remove('score-wacht');
    });
    lang.forEach(id => document.getElementById(id)?.classList.add('score-wacht'));
    const el = document.getElementById('score-verzendstatus');
    // v6.15.1 (D): "Wacht op bereik" alleen als de telefoon zelf geen netwerk
    // meldt. Sierk, 8 dec 2026: "Ik heb gewoon bereik".
    const geenNetwerk = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (el) {
      const wachtrijLang = _wachtrijSinds !== null && nu - _wachtrijSinds >= VERZEND_DREMPEL_MS;
      if (lang.size > 0) {
        el.textContent = verzendTekst(lang.size, geenNetwerk);
        el.style.display = '';
      } else if (wachtrijLang) {
        el.textContent = verzendTekst(0, geenNetwerk);
        el.style.display = '';
      } else {
        el.style.display = 'none';
      }
    }
    // v6.15.1 (C): wacht een score al 10 s terwijl de telefoon netwerk meldt,
    // kijk dan of de verbinding met de database nog leeft. Is hij dicht, dan
    // laadt controleerVerbinding de app opnieuw; de reservekopie stuurt daarna.
    let langsteWacht = 0;
    for (const info of _scoreInVlucht.values()) langsteWacht = Math.max(langsteWacht, nu - info.sinds);
    if (!geenNetwerk && langsteWacht >= VASTGELOPEN_MS && nu - _laatsteVerbindingscontrole >= VASTGELOPEN_MS) {
      _laatsteVerbindingscontrole = nu;
      Promise.resolve(controleerVerbinding('score wacht op de server')).catch(() => {});
    }
    clearTimeout(_verzendTimer);
    _verzendTimer = (_scoreInVlucht.size > 0 || _wachtrijSinds !== null) ? setTimeout(tekenVerzendStatus, 1000) : null;
  } catch (e) { console.warn('verzendstatus tekenen mislukt:', e); }
}

// ============================================================
//  v6.15.0 — DE KAARTCONTROLE VAN HET TOERNOOI, OOK IN DE LADDER
// ------------------------------------------------------------
//  Sierk, 8 dec 2026: "Die functionaliteit zit toch ook al in de toernooi
//  module. Ga nu niet iets anders bedenken?" — en "1b": alleen rood bij een
//  verschil. Ieder heeft een eigen kaart (p.kaarten); het oordeel per vakje
//  komt uit scoreOordeel() (js/kaartcontrole.js), de regel boven de kaart uit
//  kaartOordeel() en waarschuwingStijl(), de rode rand is dezelfde klasse als
//  op de toernooikaart (t-cel t-cel-rood). Afsluiten kan niet zolang er een
//  verschil staat, zoals de uitslag van het toernooi dan dicht is.
// ============================================================
function verschillenVan(p) {
  if (!p) return [];
  return ladderVerschillen(p.kaarten || {}, p.telt || {}, (p.spelers || []).map(sp => sp.uid), (p.holes || []).length);
}
function verschilTekst(p) {
  const naamMap = kortNaamMap(p.spelers || []);
  const kleuren = verschillenVan(p).map(v => ({
    holeNr: ((p.startHole - 1 + v.holeIdx) % 18) + 1, kleur: 'rood', wie: naamMap[v.uid] || null,
  }));
  return kaartOordeel(kleuren);
}
function tekenVerschillen() {
  try {
    const p = mijnPartij();
    const lijst = verschillenVan(p);
    const rood = new Set(lijst.map(v => `score-${v.uid}-${v.holeIdx}`));
    document.querySelectorAll('#scorecard-body input.t-cel-rood').forEach(inp => {
      if (!rood.has(inp.id)) inp.classList.remove('t-cel', 't-cel-rood');
    });
    rood.forEach(id => document.getElementById(id)?.classList.add('t-cel', 't-cel-rood'));
    const oordeel = p ? verschilTekst(p) : { verschillen: [], wachtend: [], tekst: '' };
    for (const id of ['score-verschil-melding', 'modal-verschil']) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.textContent = oordeel.tekst;
      el.setAttribute('style', waarschuwingStijl(oordeel));
    }
  } catch (e) { console.warn('verschillen tekenen mislukt:', e); }
}

// v6.14.0 (A): wat er na het intikken gebeurt — zie scoreInvoerStap() in
// config.js. Na een 1 wacht de app even op een tweede cijfer.
const _scoreWachtTimers = new Map();   // vakje-id -> timeoutId
function scoreVakInvoer(input, uid, holeIdx) {
  const stap = scoreInvoerStap(input.value);
  clearTimeout(_scoreWachtTimers.get(input.id));
  _scoreWachtTimers.delete(input.id);
  if (stap === 'leeg') { input.value = ''; updateScore(uid, holeIdx, ''); return; }
  updateScore(uid, holeIdx, input.value);
  if (stap === 'door') { autoAdvance(input); return; }
  if (stap === 'wacht') {
    const id = input.id;
    _scoreWachtTimers.set(id, setTimeout(() => {
      _scoreWachtTimers.delete(id);
      const nu = document.getElementById(id);
      if (nu && document.activeElement === nu) autoAdvance(nu);
    }, SCORE_WACHT_MS));
  }
}

async function updateScore(spelerId, holeIdx, val) {
  try {
    const p = mijnPartij();
    if (!p) return;

    const waarde = (val === '' || val === null || val === undefined) ? null : parseInt(val);
    if (waarde !== null && !Number.isFinite(waarde)) return;

    // Lokaal meteen bijwerken zodat het scherm direct reageert; de listener
    // in luisterOpScores() bevestigt dit zo meteen vanuit Firestore.
    if (!p.scores) p.scores = {};
    if (!Array.isArray(p.scores[spelerId])) {
      p.scores[spelerId] = new Array(p.holes.length).fill(null);
    }
    p.scores[spelerId][holeIdx] = waarde;
    // v6.15.0: ook op mijn eigen kaart, en het getal dat telt (dat zet mijn
    // schrijfactie ook), zodat een verschil meteen zichtbaar wordt.
    const mij = auth.currentUser?.uid || null;
    if (mij && !String(spelerId).startsWith('_')) {
      if (!p.kaarten) p.kaarten = {};
      if (!p.kaarten[spelerId]) p.kaarten[spelerId] = {};
      if (!Array.isArray(p.kaarten[spelerId][mij])) p.kaarten[spelerId][mij] = new Array(p.holes.length).fill(null);
      p.kaarten[spelerId][mij][holeIdx] = waarde;
      if (!p.telt) p.telt = {};
      if (!Array.isArray(p.telt[spelerId])) p.telt[spelerId] = new Array(p.holes.length).fill(null);
      p.telt[spelerId][holeIdx] = waarde;
    }
    renderMatchOverview();
    // v6.13.2: de totaalrij en de punten meteen bijtekenen. Tot nu wachtte dat
    // op de scoreluisteraar, en die zag bij eigen invoer "niets nieuws".
    werkScorecardTotalenBij();
    tekenVerschillen();   // v6.15.0

    const sleutel = _scoreSleutel(p.ladderId, p.partijId, spelerId, holeIdx);
    const bestaand = _scoreDebounce.get(sleutel);
    if (bestaand) clearTimeout(bestaand.timeoutId);
    if (!_scoreInVlucht.has(sleutel)) _scoreInVlucht.set(sleutel, { sinds: Date.now(), open: 0 });
    // v6.15.1 (B): eerst in de eigen reservekopie, los van Firestore.
    const n = ++_reserveTeller;
    reserveZet(sleutel, { ladderId: p.ladderId, partijId: p.partijId, uid: spelerId, holeIdx, waarde, mij, n, ts: Date.now() });
    const info = {
      ladderId: p.ladderId, partijId: p.partijId, uid: spelerId, holeIdx, waarde, n,
      timeoutId: setTimeout(() => {
        _scoreDebounce.delete(sleutel);
        _flushScore(p.ladderId, p.partijId, spelerId, holeIdx, waarde, n);
      }, SCORE_DEBOUNCE_MS),
    };
    _scoreDebounce.set(sleutel, info);
    tekenVerzendStatus();
  } catch(e) { console.error('updateScore mislukt:', e); }
}

// v6.7.0 (route stap 1b): hier stond de "overgangskopie" — elke 5 seconden
// schreef de app de scores van zijn partij ook in de lopende lijst op het
// ladderblad. Die lijst schrijft alleen de server nog; de scores staan op de
// scorebladen (en de app houdt ze vast als de lijst ververst, zie auth.js).

// v5.4.0: dit verwees naar '#scorecard-wrap', een element dat nergens in
// index.html bestaat. De functie stond wel op window en zou bij aanroep
// meteen een TypeError gooien op `w.style`. Gevonden bij het schrijven van de
// browsertests. Nu wijst hij naar de echte scorekaart en is hij null-veilig.
function toggleScorecard() {
  const w = document.getElementById('scorecard-table')?.closest('.card-collapse')
         || document.getElementById('scorecard-table');
  if (!w) { console.warn('toggleScorecard: scorekaart niet gevonden'); return; }
  w.style.display = w.style.display === 'none' ? '' : 'none';
}

// v5.8.9: `partij` is optioneel. Zonder dat argument blijft dit precies doen
// wat het altijd deed — rekenen aan je eigen lopende partij. Mét dat argument
// kunnen het live scorebord en het beheerscherm dezelfde berekening gebruiken
// voor een partij van iemand anders, in plaats van elk hun eigen kopie.
function getHcpSlagenOpHole(matchup, holeIdx, partij) {
  const p = partij || mijnPartij();
  if (!p || !Array.isArray(p.holes)) return 0;
  return slagenOpHole(matchup.hcpSlagen, p.holes, holeIdx, hcpInstellingen(p).plaatsing);
}

function berekenMatchStand(matchup, partij) {
  const p = partij || mijnPartij();
  if (!p || !p.holes || !p.scores) return { standA: 0, gespeeld: 0, resterend: 0, resultatenPerHole: [], status: 'lopend', beslissingsGespeeld: null };
  let standA = 0;
  let gespeeld = 0;
  let resultatenPerHole = [];
  let beslissingsStand = null;
  let beslissingsGespeeld = null;

  for (let i = 0; i < p.holes.length; i++) {
    const sA = p.scores?.[matchup.spelerA.uid]?.[i] ?? null;
    const sB = p.scores?.[matchup.spelerB.uid]?.[i] ?? null;
    if (sA === null || sB === null) { resultatenPerHole.push(null); continue; }
    gespeeld++;
    const slagA = matchup.hcpOntvanger === matchup.spelerA.uid ? getHcpSlagenOpHole(matchup, i, p) : 0;
    const slagB = matchup.hcpOntvanger === matchup.spelerB.uid ? getHcpSlagenOpHole(matchup, i, p) : 0;
    const nettoA = sA - slagA;
    const nettoB = sB - slagB;
    if (nettoA < nettoB) { standA++; resultatenPerHole.push('A'); }
    else if (nettoB < nettoA) { standA--; resultatenPerHole.push('B'); }
    else { resultatenPerHole.push('T'); }

    // Controleer of matchup op dit moment beslist is
    const resterendNa = p.holes.length - gespeeld;
    if (beslissingsStand === null && Math.abs(standA) > resterendNa) {
      beslissingsStand = standA;
      beslissingsGespeeld = gespeeld;
    }
  }

  const resterend = p.holes.length - gespeeld;
  const klaar = gespeeld === p.holes.length;
  const beslist = beslissingsStand !== null;

  // Als beslist: gebruik de stand op moment van beslissing (bevroren)
  const effectieveStand = beslist ? beslissingsStand : standA;
  const resterendOpBeslissing = beslist ? (p.holes.length - beslissingsGespeeld) : resterend;

  return { standA: effectieveStand, gespeeld, resterend: resterendOpBeslissing, resultatenPerHole, status: klaar && !beslist ? 'klaar' : beslist ? 'beslist' : 'lopend', beslissingsGespeeld };
}

// ============================================================
//  DE SCORE WAARMEE IEMAND WINT  (v5.8.9)
// ============================================================
//  Geeft 'Rich 4&3'-notatie terug, of null als er geen score te melden is.
//  Null is hier een volwaardig antwoord: bij een gelijkspel waarbij de winnaar
//  met de hand is aangewezen, of bij een partij die niet is uitgespeeld, ís er
//  geen matchplay-score. Dan liever niets tonen dan een verzonnen getal.
//
//  WAT HIER MIS GING (t/m v5.8.8, zichtbaar op het live scorebord)
//  Wie beslist is op hole 15 met 4 voor en 3 te gaan, wint 4&3 — ook als het
//  gezelschap daarna gezellig doortelt tot hole 18. Het live scorebord rekende
//  pas aan het eind en maakte er '7&0' van. berekenMatchStand() bevriest de
//  stand op het moment van beslissen; deze functie zet dat om in tekst, zodat
//  alle schermen hetzelfde zeggen.
//
//  '&0' bestaat niet in golftaal. Wie op de laatste hole beslist, wint '2 up'.
function matchScoreTekst(stand) {
  if (!stand) return null;
  const { standA, resterend, status, gespeeld } = stand;
  if (!gespeeld || standA === 0) return null;      // geen scores, of gelijk
  if (status === 'lopend') return null;            // nog niet uit, geen einduitslag
  const up = Math.abs(standA);
  return resterend > 0 ? `${up}&${resterend}` : `${up} up`;
}

// Wie de scores als winnaar aanwijzen: 'A', 'B', of null bij gelijk/geen scores.
function matchWinnaarUitScores(stand) {
  if (!stand || !stand.gespeeld || stand.standA === 0) return null;
  return stand.standA > 0 ? 'A' : 'B';
}

// ============================================================
//  AMERIKAANTJE — puntberekening per hole (v3.0.0-11.97)
// ============================================================
// Geeft per speler het aantal punten op een hole terug.
// Volgorde: zelfde als p.spelers. Netto scores na HCP slagen.
// Punten: 4 voor laagste, 2 voor tweede, 0 voor hoogste.
// Gelijke scores delen de punten:
//   4-2-0 (alle verschillend)
//   3-3-0 (twee gelijk laagst)
//   4-1-1 (twee gelijk hoogst)
//   2-2-2 (alle gelijk)
function berekenAmerikaaanjeHole(holeIdx) {
  const p = mijnPartij();
  if (!p || p.speltype !== 'amerikaantje') return null;
  // v5.8.0: het aantal slagen volgt uit de instellingen van de partij
  // (percentage + volledig of relatief), de plaatsing uit de SI-keuze.
  // Voorheen kreeg iedereen hier zijn VOLLEDIGE handicap als slagen, zonder
  // percentage — terwijl aan de eerste tee vrijwel altijd 75% wordt afgesproken.
  const netto = _nettoRij(p, holeIdx);
  if (netto.some(v => v === null)) return null;
  // v5.51.0: de telling staat nu in js/spelvormen.js (letterlijk dezelfde
  // regel), met de Taliban-regel erbovenop als die bij deze partij aan staat.
  const bruto = p.spelers.map(s => {
    const arr = Array.isArray(p.scores?.[s.uid]) ? p.scores[s.uid] : [];
    return arr[holeIdx] ?? null;
  });
  return amerikaantjeHole(netto, {
    taliban: p.taliban === true,
    basis: p.talibanBasis === 'bruto' ? bruto : netto,
    par: p.holes?.[holeIdx]?.par,
  });
}

// Netto score per speler op één hole (null als nog niet ingevuld).
function _nettoRij(p, holeIdx) {
  const inst = hcpInstellingen(p);
  const slagenMap = spelerSlagen(p.spelers, inst);
  return p.spelers.map(s => {
    const scoreArr = Array.isArray(p.scores?.[s.uid]) ? p.scores[s.uid] : [];
    const raw = scoreArr[holeIdx];
    if (raw === null || raw === undefined || raw === '') return null;
    return raw - slagenOpHole(slagenMap[s.uid] ?? 0, p.holes, holeIdx, inst.plaatsing);
  });
}

// ============================================================
//  v5.51.0 — DE NIEUWE SPELVORMEN OP DE SCOREKAART
// ------------------------------------------------------------
//  De uitkomst komt uit js/spelvormen.js. Hier alleen de vertaling van de
//  partij naar wat die module verwacht: netto slagen per hole en per speler,
//  en de extra invoer van Wolf en Bingo Bango Bongo.
//
//  ⚠ Die extra invoer staat in de scoredocumenten van de partij, onder een
//  naam die met _ begint (`_wolf`, `_bingo`, `_bango`, `_bongo`). Waarom daar:
//  in die documenten mag iedereen uit de flight schrijven — ook wie met de
//  QR-code binnenkwam — en de live-meeluisteraar brengt ze vanzelf bij de
//  anderen. Zo hoefden de databaseregels niet te veranderen. Per hole staat
//  er een uid (of 'alleen' bij Wolf).
// ============================================================
const EXTRA_SLEUTELS = { wolf: ['_wolf'], bbb: ['_bingo', '_bango', '_bongo'],
  // v5.52.0: de bonussen bij Skins die je aantikt. Per hole een tekst met de
  // uids, gescheiden door komma's — GEEN lijst: een lijst in de scorelijst zou
  // een lijst binnen een lijst worden, en die weigert Firestore.
  skins: BONUS_VOLGORDE.filter(k => BONUSSEN[k].invoer).map(k => '_b_' + k) };

function spelvormUitkomst(p) {
  if (!p || !isNieuweSpelvorm(p.speltype)) return null;
  const netto = (p.holes || []).map((_, h) => _nettoRij(p, h));
  const idxVan = {};
  (p.spelers || []).forEach((s, i) => { idxVan[s.uid] = i; });
  const naarIdx = v => (v === 'alleen' ? 'alleen' : (v != null && v in idxVan ? idxVan[v] : null));
  const lijst = k => (Array.isArray(p.scores?.[k]) ? p.scores[k] : []).map(naarIdx);
  // v5.52.0: bonussen — per hole "uid,uid" → plekken.
  const bonusLijst = k => (Array.isArray(p.scores?.['_b_' + k]) ? p.scores['_b_' + k] : [])
    .map(v => (v ? String(v).split(',').map(u => idxVan[u]).filter(i => i !== undefined) : []));
  const bonus = {};
  BONUS_VOLGORDE.filter(k => BONUSSEN[k].invoer).forEach(k => { bonus[k] = bonusLijst(k); });
  const bruto = (p.holes || []).map((_, h) => (p.spelers || []).map(s => {
    const arr = Array.isArray(p.scores?.[s.uid]) ? p.scores[s.uid] : [];
    const v = arr[h];
    return v === null || v === undefined || v === '' ? null : v;
  }));
  return berekenSpelvorm(p.speltype, {
    n: (p.spelers || []).length,
    holes: p.holes || [],
    netto,
    bruto,
    bonus: p.speltype === 'skins' ? p.bonussen : null,
    extra: { wolf: lijst('_wolf'), bingo: lijst('_bingo'), bango: lijst('_bango'), bongo: lijst('_bongo'), bonus },
  });
}

// Tekst voor een puntentotaal: halve punten (Nassau) als ½.
function _puntTekst(v) {
  const heel = Math.floor(v), half = v - heel === 0.5;
  return half ? (heel ? `${heel}½` : '½') : String(v);
}

// v5.52.0: onder een hole bij Skins: per aangevinkte bonus de namen om aan te
// tikken. Knoppen, geen invoervelden: een iPhone zoomt dan niet in.
function _bonusRijHtml(p, holeIdx, naamMap) {
  const b = bonusInstellingen(p.bonussen);
  const par = Number(p.holes?.[holeIdx]?.par) || 4;
  const hier = b.aan.filter(k => BONUSSEN[k].invoer && !(BONUSSEN[k].alleenPar3 && par !== 3));
  if (!hier.length) return '';
  const kolommen = (p.spelers || []).length + 2;
  const regels = hier.map(k => {
    const gekozen = String((p.scores?.['_b_' + k] || [])[holeIdx] || '').split(',').filter(Boolean);
    const knoppen = p.spelers.map(s => {
      const aan = gekozen.includes(s.uid);
      return `<button type="button" tabindex="-1" data-bonus="${k}" data-hole="${holeIdx}" data-uid="${escAttr(s.uid)}"
        onclick="tikBonus('${k}',${holeIdx},'${escAttr(s.uid)}')"
        style="font-size:12px;padding:3px 7px;border-radius:12px;cursor:pointer;border:1px solid ${aan ? 'var(--green)' : '#e0ddd4'};background:${aan ? 'var(--green)' : '#fff'};color:${aan ? '#fff' : 'var(--mid)'}">${esc(naamMap[s.uid])}</button>`;
    }).join('');
    return `<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin:2px 0">
      <span style="font-size:11px;color:var(--light);min-width:52px">${esc(BONUSSEN[k].naam)}</span>${knoppen}</div>`;
  }).join('');
  return `<tr class="spelvorm-extra"><td colspan="${kolommen}" style="padding:2px 8px 6px;border-top:none">${regels}</td></tr>`;
}

// Een bonus aan- of uittikken. Bij de greenie kan er maar één zijn.
async function tikBonus(k, holeIdx, uid) {
  const p = mijnPartij();
  if (!p || !BONUSSEN[k]?.invoer) return;
  const sleutel = '_b_' + k;
  const nu = String((p.scores?.[sleutel] || [])[holeIdx] || '').split(',').filter(Boolean);
  let nieuw = nu.includes(uid) ? nu.filter(u => u !== uid) : (BONUSSEN[k].eenSpeler ? [uid] : [...nu, uid]);
  await zetSpelvormExtra(sleutel, holeIdx, nieuw.join(','));
}
window.tikBonus = tikBonus;

// De keuzes onder een hole voor Wolf en Bingo Bango Bongo.
function _extraRijHtml(p, holeIdx, naamMap) {
  if (p.speltype === 'skins') return _bonusRijHtml(p, holeIdx, naamMap);   // v5.52.0
  const vorm = SPELVORMEN[p.speltype]?.extra;
  if (!vorm) return '';
  const kolommen = (p.spelers || []).length + 2;
  const opt = (waarde, tekst, gekozen) =>
    `<option value="${escAttr(waarde)}"${gekozen === waarde ? ' selected' : ''}>${esc(tekst)}</option>`;
  const stijl = 'font-size:12px;padding:2px 4px;border:1px solid #e0ddd4;border-radius:5px;max-width:110px';
  let inhoud = '';
  if (vorm === 'wolf') {
    const w = p.spelers[wolfVan(holeIdx)];
    const gekozen = (p.scores?._wolf || [])[holeIdx] ?? '';
    const keuzes = opt('', 'kies…', gekozen)
      + p.spelers.filter(s => s.uid !== w?.uid).map(s => opt(s.uid, 'met ' + naamMap[s.uid], gekozen)).join('')
      + opt('alleen', 'alleen', gekozen);
    // v5.51.1: het menu vult de rest van de regel. Met de vaste breedte van
    // 110 px stond er na het kiezen "MET PAS" en "MET SIEF" (iPhone van Sierk,
    // 13 oktober 2026).
    inhoud = `<div style="display:flex;align-items:center;gap:8px">
      <span style="color:var(--mid);white-space:nowrap">🐺 ${esc(naamMap[w?.uid] || '?')}</span>
      <select tabindex="-1" data-extra="_wolf" data-hole="${holeIdx}" aria-label="Partner van de wolf"
        style="${stijl};flex:1 1 auto;min-width:0;max-width:none"
        onchange="zetSpelvormExtra('_wolf',${holeIdx},this.value)">${keuzes}</select></div>`;
  } else {
    // Drie kolommen: een klein kopje boven elk menu, en in het menu alleen de
    // naam. Eerst stond het woord ervoor (twee regels per hole op een
    // telefoon), daarna erin ("Bango: Cee", afgekapt) — beide gezien op
    // schermafdrukken van 13 oktober 2026.
    inhoud = `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px">` + [['_bingo', 'Bingo'], ['_bango', 'Bango'], ['_bongo', 'Bongo']].map(([k, label]) => {
      const gekozen = (p.scores?.[k] || [])[holeIdx] ?? '';
      const keuzes = opt('', '—', gekozen) + p.spelers.map(s => opt(s.uid, naamMap[s.uid], gekozen)).join('');
      return `<label style="display:flex;flex-direction:column;gap:1px;margin:0;text-transform:none;font-weight:500;font-size:10px;color:var(--light);min-width:0">${label}
        <select tabindex="-1" data-extra="${k}" data-hole="${holeIdx}" aria-label="${label}"
          style="${stijl};width:100%;max-width:none"
          onchange="zetSpelvormExtra('${k}',${holeIdx},this.value)">${keuzes}</select></label>`;
    }).join('') + `</div>`;
  }
  return `<tr class="spelvorm-extra"><td colspan="${kolommen}" style="padding:2px 8px 6px;border-top:none">${inhoud}</td></tr>`;
}

// Een keuze onder een hole opslaan. Gaat via dezelfde weg als een score.
async function zetSpelvormExtra(sleutel, holeIdx, waarde) {
  const p = mijnPartij();
  if (!p) return;
  const toegestaan = Object.values(EXTRA_SLEUTELS).flat();   // incl. bonussen (v5.52.0)
  if (!toegestaan.includes(sleutel)) return;
  const w = waarde === '' ? null : String(waarde);
  if (!p.scores) p.scores = {};
  if (!Array.isArray(p.scores[sleutel])) p.scores[sleutel] = new Array(p.holes.length).fill(null);
  p.scores[sleutel][holeIdx] = w;
  renderScorecard();
  renderMatchOverview();
  await _flushScore(p.ladderId, p.partijId, sleutel, holeIdx, w);
}
window.zetSpelvormExtra = zetSpelvormExtra;

// ============================================================
//  HIGH-LOW (v3.0.3)
//  2 teams van 2. Per hole: laagste net-bal per team (low) en
//  hoogste net-bal per team (high). Team met de lagere low krijgt
//  het low-punt; team met de lagere high krijgt het high-punt.
//  Gelijk = push (geen punt). Netto-slagen identiek aan Amerikaantje
//  (SI-allocatie op partijHcp).
//  v5.8.3: hier stond "Geen ladder-effect". Dat klopte tot v5.6.x, maar sinds
//  v5.7.0 telt High-Low wel degelijk mee: het winnende team stijgt een plek,
//  het verliezende zakt er een. Zie verschuivingHighlow() in functions/index.js.
// ============================================================
function netScoreHighlow(p, s, holeIdx) {
  const scoreArr = Array.isArray(p.scores?.[s.uid]) ? p.scores[s.uid] : [];
  const raw = scoreArr[holeIdx];
  if (raw === null || raw === undefined) return null;
  // v5.8.0: zelfde regel als Amerikaantje, uit dezelfde module.
  const inst = hcpInstellingen(p);
  const slagenMap = spelerSlagen(p.spelers, inst);
  return raw - slagenOpHole(slagenMap[s.uid] ?? 0, p.holes, holeIdx, inst.plaatsing);
}

function berekenHighlowHole(holeIdx) {
  const p = mijnPartij();
  const _teams502 = teamsVan(p);
  if (!_teams502) return null;
  const teamNet = _teams502.map(team =>
    team.map(uid => {
      const s = p.spelers.find(sp => sp.uid === uid);
      if (!s) return null;
      return netScoreHighlow(p, s, holeIdx);
    })
  );
  // Alle 4 spelers moeten een score hebben op deze hole
  if (teamNet.some(t => t.some(v => v === null || v === undefined))) return null;
  const low  = teamNet.map(t => Math.min(...t));
  const high = teamNet.map(t => Math.max(...t));
  const punten = [0, 0];
  // Low-punt: laagste low wint; gelijk = push
  if (low[0] < low[1]) punten[0] += 1;
  else if (low[1] < low[0]) punten[1] += 1;
  // High-punt: laagste high wint; gelijk = push
  if (high[0] < high[1]) punten[0] += 1;
  else if (high[1] < high[0]) punten[1] += 1;
  return { teamPunten: punten, low, high };
}

function renderHighlowOverview() {
  const p = mijnPartij();
  const _t = teamsVan(p);
  if (!_t) return;
  const naamMap = kortNaamMap(p.spelers);
  let tA = 0, tB = 0;
  p.holes.forEach((_, hi) => {
    const hl = berekenHighlowHole(hi);
    if (hl) { tA += hl.teamPunten[0]; tB += hl.teamPunten[1]; }
  });
  const totals = [tA, tB];
  const maxPunten = p.holes.length * 2;
  const teamNamen = _t.map(team => team.map(uid => naamMap[uid] || '?').join(' & '));
  let html = '<div style="padding:12px 12px 4px">';
  [0, 1].forEach(ti => {
    const pts = totals[ti];
    const leidt = totals[0] !== totals[1] && totals[ti] > totals[1 - ti];
    const breedte = maxPunten > 0 ? Math.round((pts / maxPunten) * 100) : 0;
    const kleur = leidt ? 'var(--green)' : 'var(--mid)';
    html += `<div style="margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px">
        <span style="font-weight:${leidt ? '700' : '400'};color:${leidt ? 'var(--green)' : 'inherit'}">Team ${ti + 1} · ${esc(teamNamen[ti])}</span>
        <span style="font-family:'DM Mono',monospace;font-weight:700;font-size:16px;color:${kleur}">${pts} <span style="font-size:11px;font-weight:400;color:var(--light)">pt</span></span>
      </div>
      <div style="height:6px;background:var(--border);border-radius:3px">
        <div style="height:6px;background:${kleur};border-radius:3px;width:${breedte}%;transition:width 0.4s"></div>
      </div>
    </div>`;
  });
  html += '</div>';
  document.getElementById('match-overview').innerHTML = html;
}

function renderAmerikaaanjeOverview() {
  const p = mijnPartij();
  if (!p) return;
  const naamMap = kortNaamMap(p.spelers);
  // Bereken totalen per speler
  const totalen = {};
  p.spelers.forEach(s => { totalen[s.uid] = 0; });
  p.holes.forEach((_, holeIdx) => {
    const punten = berekenAmerikaaanjeHole(holeIdx);
    if (!punten) return;
    p.spelers.forEach((s, si) => { totalen[s.uid] += punten[si]; });
  });

  // Sorteer op punten aflopend
  const gesorteerd = [...p.spelers].sort((a, b) => totalen[b.uid] - totalen[a.uid]);

  const maxPunten = p.holes.length * 6;
  let html = '<div style="padding:12px 12px 4px">';
  gesorteerd.forEach((s, pos) => {
    const pts = totalen[s.uid];
    const breedte = maxPunten > 0 ? Math.round((pts / maxPunten) * 100) : 0;
    const kleur = pos === 0 ? 'var(--green)' : pos === 1 ? 'var(--gold)' : 'var(--mid)';
    html += `<div style="margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px">
        <span style="font-weight:${pos === 0 ? '700' : '400'};color:${pos === 0 ? 'var(--green)' : 'inherit'}">${esc(naamMap[s.uid])}</span>
        <span style="font-family:'DM Mono',monospace;font-weight:700;font-size:16px;color:${kleur}">${pts} <span style="font-size:11px;font-weight:400;color:var(--light)">pt</span></span>
      </div>
      <div style="height:6px;background:var(--border);border-radius:3px">
        <div style="height:6px;background:${kleur};border-radius:3px;width:${breedte}%;transition:width 0.4s"></div>
      </div>
    </div>`;
  });
  html += '</div>';
  document.getElementById('match-overview').innerHTML = html;
}

// v5.51.0: tussenstand van de nieuwe spelvormen — zelfde opbouw als die van
// het Amerikaantje, plus wat per spelvorm nodig is om hem te volgen.
function renderSpelvormOverview() {
  const p = mijnPartij();
  if (!p) return;
  const uit = spelvormUitkomst(p);
  if (!uit) return;
  const naamMap = kortNaamMap(p.spelers);
  const volgorde = [...p.spelers.keys()].sort((a, b) => uit.totalen[b] - uit.totalen[a]);
  const max = Math.max(1, ...uit.totalen);
  let html = `<div style="padding:12px 12px 4px">
    <div style="font-size:11px;color:var(--light);margin-bottom:8px;text-transform:uppercase;letter-spacing:.5px">${esc(spelvormNaam(p.speltype))}</div>`;
  volgorde.forEach((i, pos) => {
    const s = p.spelers[i];
    const pts = uit.totalen[i];
    const kleur = uit.posities[i] === 1 ? 'var(--green)' : pos === 1 ? 'var(--gold)' : 'var(--mid)';
    html += `<div style="margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px">
        <span style="font-weight:${uit.posities[i] === 1 ? '700' : '400'};color:${uit.posities[i] === 1 ? 'var(--green)' : 'inherit'}">${esc(naamMap[s.uid])}</span>
        <span style="font-family:'DM Mono',monospace;font-weight:700;font-size:16px;color:${kleur}">${esc(_puntTekst(pts))} <span style="font-size:11px;font-weight:400;color:var(--light)">pt</span></span>
      </div>
      <div style="height:6px;background:var(--border);border-radius:3px">
        <div style="height:6px;background:${kleur};border-radius:3px;width:${Math.round((pts / max) * 100)}%;transition:width 0.4s"></div>
      </div>
    </div>`;
  });
  const regel = t => `<div style="font-size:12px;color:var(--mid);margin:2px 0">${t}</div>`;
  if (p.speltype === 'nassau' && uit.info.wedstrijden) {
    const [a, b] = p.spelers.map(s => naamMap[s.uid]);
    uit.info.wedstrijden.forEach(w => {
      const stand = !w.gespeeld ? 'nog niet begonnen'
        : w.verschil === 0 ? 'gelijk'
        : `${esc(w.verschil > 0 ? a : b)} ${Math.abs(w.verschil)} up`;
      html += regel(`${esc(w.naam)} (${w.gespeeld}/${w.holes}): ${stand}`);
    });
  } else if (p.speltype === 'skins') {
    if (uit.info.blijftLiggen > 0) {
      html += regel(`${uit.info.blijftLiggen} skin${uit.info.blijftLiggen === 1 ? '' : 's'} schuift door naar de volgende hole`);
    }
    // v5.52.0: bonussen
    const bi = uit.info.bonus;
    if (bi) {
      const per = p.spelers.map((s, i) => `${esc(naamMap[s.uid])} ${uit.info.skinsTotalen[i]}+${bi.totalen[i]}`).join(' · ');
      html += regel(bi.instellingen.waarde === 'skin'
        ? `Skins + bonus (telt mee): ${per}`
        : `Skins + bonuspunten (bonus telt niet mee voor de uitslag): ${per}`);
    }
  } else if (p.speltype === 'sixes' && p.spelers.length === 4) {
    SIXES_KOPPELS.forEach((koppels, k) => {
      const tekst = koppels.map(kp => kp.map(i => esc(naamMap[p.spelers[i].uid])).join(' + ')).join(' tegen ');
      html += regel(`Deel ${k + 1}: ${tekst}`);
    });
  }
  html += '</div>';
  document.getElementById('match-overview').innerHTML = html;
}

function renderMatchOverview() {
  const p = mijnPartij();
  if (!p) return;
  // v3.0.0-11.97: Amerikaantje heeft eigen overzicht
  if (p.speltype === 'amerikaantje') { renderAmerikaaanjeOverview(); return; }
  // v3.0.3: High-Low eigen team-overzicht
  if (p.speltype === 'highlow') { renderHighlowOverview(); return; }
  // v5.51.0: de nieuwe spelvormen
  if (isNieuweSpelvorm(p.speltype)) { renderSpelvormOverview(); return; }
  const naamMap = kortNaamMap(p.spelers);
  let html = '';
  p.matchups.forEach(m => {
    const { standA, resterend, status } = berekenMatchStand(m);
    const nA = naamMap[m.spelerA.uid];
    const nB = naamMap[m.spelerB.uid];

    let scoreText, scoreLeadA, scoreLeadB;
    if (status === 'beslist' || status === 'klaar') {
      // v5.8.9: één bron voor de scoretekst — zie matchScoreTekst().
      scoreText = matchScoreTekst({ standA, resterend, status, gespeeld: 1 }) || 'TIED';
      scoreLeadA = standA > 0;
      scoreLeadB = standA < 0;
    } else if (standA === 0) {
      scoreText = 'TIED'; scoreLeadA = false; scoreLeadB = false;
    } else if (standA > 0) {
      scoreText = `${standA} UP`; scoreLeadA = true; scoreLeadB = false;
    } else {
      scoreText = `${Math.abs(standA)} DOWN`; scoreLeadA = false; scoreLeadB = true;
    }

    // Statusregel
    let statusLabel;
    if (status === 'klaar' && standA === 0) statusLabel = 'Gelijkspel';
    else if (status === 'klaar') statusLabel = `${standA > 0 ? nA : nB} wint`;
    else if (status === 'beslist') {
      statusLabel = `${standA > 0 ? nA : nB} wint`;
    } else {
      statusLabel = resterend + ' te gaan';
    }

    const naamA_style = scoreLeadA ? 'font-weight:700;color:var(--green)' : '';
    const naamB_style = scoreLeadB ? 'font-weight:700;color:var(--green)' : '';
    const scoreStyle = scoreLeadA ? 'background:var(--green-pale);color:var(--green)' : scoreLeadB ? 'background:var(--green-pale);color:var(--green)' : '';
    // v5.31.0: de slagenregel stond hier alleen onder de LINKER naam en nergens
    // onder de rechter. Met align-items:center zakte de rechternaam daardoor
    // omlaag — de namen stonden niet op gelijke hoogte. De informatie stond
    // bovendien al volledig in het blok "Handicap & slagen". Weggehaald.

    html += `<div class="match-card">
      <div style="flex:1;min-width:0">
        <div class="match-player" style="${naamA_style};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(nA)}</div>
      </div>
      <div style="text-align:center;flex:0 0 90px">
        <div class="match-score" style="${scoreStyle};font-size:13px;padding:4px 6px">${esc(scoreText)}</div>
        <div style="font-size:10px;color:${status === 'beslist' ? 'var(--green)' : 'var(--light)'};margin-top:2px;font-weight:${status === 'beslist' ? '600' : '400'};white-space:nowrap">${esc(statusLabel)}</div>
      </div>
      <div class="match-player right" style="${naamB_style};flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right">${esc(nB)}</div>
    </div>`;
  });
  document.getElementById('match-overview').innerHTML = html || '<div class="empty"><p>Voer scores in om de stand te zien.</p></div>';
}

// ============================================================
//  v5.8.0 — SPELER TOEVOEGEN / VERWIJDEREN TIJDENS DE RONDE
// ------------------------------------------------------------
//  openToevoegenModal(), bevestigToevoegenRonde(), verwijderSpelerUitRonde()
//  en editMatchupSlagen() zijn hier weggehaald. Ze deden ieder hun eigen
//  versie van hetzelfde werk — spelers bijwerken, matchups opnieuw uitrekenen,
//  het partij-document synchroniseren — met elk een eigen kopie van de
//  handicapregel. Dat is precies waar het handicapblok uit de pas ging lopen
//  met de rest van de app.
//
//  Alles wat zij deden gebeurt nu via "Partij-instellingen aanpassen" op het
//  rondescherm: dat opent het partijformulier met de lopende partij erin, met
//  behoud van de scores. Zie slaPartijInstellingenOp() in js/partij.js.
//
//  Het aantikken van een handicap boven een kolom in de scorekaart is blijven
//  staan — dat is het tikje dat het vaakst nodig is, en daarvoor een heel
//  scherm openen zou te zwaar zijn.
// ============================================================

async function editPartijHcp(spelerId) {

  try {
  const p = mijnPartij();
  if (!p) return;
  const speler = p.spelers.find(s => s.uid === spelerId);
  if (!speler) return;
  const nieuw = prompt(`Playing handicap voor ${speler.naam}:`, Math.round(speler.partijHcp));
  if (nieuw === null) return;
  const val = parseFloat(nieuw);
  if (isNaN(val)) { toast('Ongeldige handicap'); return; }
  speler.partijHcp = val;
  speler.hcp = val;
  // Herbereken matchup slagen — v5.8.0 met het percentage van deze partij in
  // plaats van een vaste 0,75, en met dezelfde functie als het partijformulier.
  const pct = hcpInstellingen(p).pct;
  p.matchups.forEach(m => {
    const a = p.spelers.find(s => s.uid === m.spelerA.uid);
    const b = p.spelers.find(s => s.uid === m.spelerB.uid);
    if (!a || !b) return;
    const { slagen, ontvangerUid } = koppelSlagen(a, b, pct);
    // De matchup bewaart een kopie van de spelers; die moet mee, anders blijft
    // de oude handicap in het partij-document staan.
    m.spelerA = { ...m.spelerA, hcp: a.hcp, partijHcp: a.partijHcp };
    m.spelerB = { ...m.spelerB, hcp: b.hcp, partijHcp: b.partijHcp };
    m.hcpOntvanger = ontvangerUid;
    m.hcpSlagen = slagen;
  });
  // v5.0.0: de server controleert de uitslag tegen de matchups in het
  // partij-document, dus die moet mee als de slagen wijzigen.
  // v6.7.0 (route stap 1b): via de server (blad en lopende lijst in één keer).
  try { await wijzigPartijOpServer(p.ladderId, p); }
  catch (e) {
    console.error('editPartijHcp: opslaan mislukt:', e);
    toast('Handicap niet opgeslagen: ' + serverFoutTekst(e, 'controleer je verbinding'), 7000);   // v6.14.0 (C)
    renderRonde();
    return;
  }
  renderRonde();
  toast(`Handicap ${speler.naam.split(' ')[0]} bijgewerkt ✓`);
  } catch(e) { console.error('editPartijHcp mislukt:', e); }
}


// ============================================================
//  UITSLAG MODAL
// ============================================================
// ============================================================
//  AMERIKAANTJE — uitslag (v3.0.0-11.97)
//  Toon eindstand, werk de ladder bij en sla het archief op.
//  v5.8.3: hier stond "Geen ranking-effect". Achterhaald sinds v5.7.0 —
//  de eerste stijgt twee plekken, de derde zakt er twee, en de rest van de
//  ladder schuift mee. Zie verschuivingAmerikaantje() in functions/index.js.
// ============================================================
// v5.7.0: de eindstand die bevestigd gaat worden. Wordt voorgevuld uit de
// punten als er volledig ingevulde holes zijn, en anders bewust LEEG gelaten —
// zonder scorekaart moet iemand de uitslag aanwijzen. Zou hij "alle drie
// gelijk" voorinvullen, dan levert één tik op bevestigen drie overwinningen op
// zonder dat er iets gespeeld is.
let _eindstandKeuze = null;

function _volledigeHoles(p) {
  if (!p || !Array.isArray(p.holes)) return 0;
  const uids = (p.spelers || []).map(s => s.uid);
  let n = 0;
  p.holes.forEach((_, hi) => {
    const vol = uids.every(u => {
      const a = p.scores?.[u];
      return Array.isArray(a) && a[hi] !== null && a[hi] !== undefined && a[hi] !== '';
    });
    if (vol) n++;
  });
  return n;
}

// Punten -> posities met gedeelde plekken volgens sportgebruik (1,1,3 / 1,2,2).
function _positiesUitPunten(uids, punten) {
  const gesorteerd = [...uids].sort((a, b) => punten[b] - punten[a]);
  const pos = {};
  gesorteerd.forEach((u, i) => {
    const gelijkAanVorige = i > 0 && punten[u] === punten[gesorteerd[i - 1]];
    pos[u] = gelijkAanVorige ? pos[gesorteerd[i - 1]] : i + 1;
  });
  return pos;
}

function zetAmerikaaanjePositie(uid, positie) {
  if (!_eindstandKeuze) _eindstandKeuze = {};
  _eindstandKeuze[uid] = positie;
  renderAmerikaaanjeKeuze();
}

// v5.7.2: staat de eindstand al vast uit de scorekaart, dan zijn de knoppen
// alleen ruis — je bevestigt dan, je vult niets in. Ze zitten daarom verstopt
// achter "Eindstand aanpassen". Zonder scorekaart staan ze meteen open, want
// dan MOET er iemand aanwijzen.
let _keuzeOpen = false;

function toonEindstandKeuze() {
  _keuzeOpen = true;
  renderAmerikaaanjeKeuze();
  renderHighlowKeuze();
  renderSpelvormKeuze();   // v5.51.0
}

function renderAmerikaaanjeKeuze() {
  const p = mijnPartij();
  if (!p) return;
  const el0 = document.getElementById('amerikaantje-keuze');
  if (!el0) return;
  const naamMap = kortNaamMap(p.spelers);
  const keuze = _eindstandKeuze || {};
  if (!_keuzeOpen && _amerikaaantjeStandGeldig()) {
    el0.innerHTML = `
      <p style="font-size:12px;color:var(--light);margin:0 0 4px">
        Eindstand volgens de scorekaart. Winnaar +2 · tweede 0 · derde −2.</p>
      <button type="button" class="aanpas-link" onclick="toonEindstandKeuze()">Eindstand aanpassen</button>`;
    return;
  }
  let html = '<div style="font-size:12px;color:var(--light);margin-bottom:8px">Eindstand — tik de plek aan. Gedeelde plekken mogen.</div>';
  p.spelers.forEach(s => {
    html += `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #f0ede4">
      <span style="font-weight:600">${esc(naamMap[s.uid])}</span>
      <span style="display:flex;gap:6px">
        ${[1,2,3].map(n => `<button type="button" class="btn btn-sm keuze-knop${keuze[s.uid]===n ? ' keuze-actief' : ''}"
            style="min-width:36px"
            onclick="zetAmerikaaanjePositie('${escAttr(s.uid)}',${n})">${n}e</button>`).join('')}
      </span>
    </div>`;
  });
  const geldig = _amerikaaantjeStandGeldig();
  html += `<p style="font-size:12px;margin-top:10px;color:${geldig ? 'var(--light)' : 'var(--red)'}">
    ${geldig ? 'Winnaar +2 · tweede 0 · derde −2. Gedeelde plekken hebben eigen waarden — zie Help.'
             : 'Kies een geldige eindstand: 1-2-3, of een gedeelde plek (1-1-3, 1-2-2, 1-1-1).'}</p>`;
  el0.innerHTML = html;
}

function _amerikaaantjeStandGeldig() {
  const p = mijnPartij();
  if (!p || !_eindstandKeuze) return false;
  const rij = p.spelers.map(s => _eindstandKeuze[s.uid]);
  if (rij.some(x => !x)) return false;
  const sleutel = rij.slice().sort((a, b) => a - b).join(',');
  return ['1,2,3', '1,1,3', '1,2,2', '1,1,1'].includes(sleutel);
}

function openAmerikaaanjeUitslagModal() {
  const p = mijnPartij();
  if (!p) return;
  const naamMap = kortNaamMap(p.spelers);

  // Bereken eindpunten
  const totaalPunten = {};
  p.spelers.forEach(s => { totaalPunten[s.uid] = 0; });
  p.holes.forEach((_, hi) => {
    const pt = berekenAmerikaaanjeHole(hi);
    if (!pt) return;
    p.spelers.forEach((s, si) => { totaalPunten[s.uid] += pt[si]; });
  });

  const metScores = _volledigeHoles(p) > 0;
  _eindstandKeuze = metScores
    ? _positiesUitPunten(p.spelers.map(s => s.uid), totaalPunten)
    : null;

  const gesorteerd = [...p.spelers].sort((a, b) => totaalPunten[b.uid] - totaalPunten[a.uid]);

  let html = '<div style="margin-bottom:16px">';
  gesorteerd.forEach((s) => {
    const pos = _eindstandKeuze ? _eindstandKeuze[s.uid] : null;
    const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : '·';
    html += `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #f0ede4">
      <span style="font-weight:${pos===1?'700':'400'}">${medal} ${esc(naamMap[s.uid])}</span>
      <span style="font-family:'DM Mono',monospace;font-weight:700;font-size:18px">${totaalPunten[s.uid]} <span style="font-size:12px;font-weight:400;color:var(--light)">pt</span></span>
    </div>`;
  });
  html += '</div>';
  if (!metScores) {
    html += `<p style="font-size:12px;color:var(--red);margin-bottom:8px">
      Geen volledig ingevulde holes — wijs de eindstand zelf aan.</p>`;
  }
  html += '<div id="amerikaantje-keuze"></div>';

  document.getElementById('modal-matches').innerHTML = html;
  document.getElementById('modal-uitslag').classList.add('open');
  _keuzeOpen = !metScores;   // v5.7.2: zonder kaart meteen open
  renderAmerikaaanjeKeuze();
  p._isAmerikaaantje = true;
}

// ============================================================
//  HIGH-LOW — uitslag (v3.0.3)
//  Toon team-eindstand, werk de ladder bij en sla het archief op.
//  v5.8.3: hier stond "Geen ranking-effect". Achterhaald sinds v5.7.0 —
//  winnaars +1 plek, verliezers -1, gelijkspel laat iedereen staan.
// ============================================================
function openHighlowUitslagModal() {
  const p = mijnPartij();
  const _t2 = teamsVan(p);
  if (!_t2) return;
  const naamMap = kortNaamMap(p.spelers);
  let tA = 0, tB = 0;
  p.holes.forEach((_, hi) => {
    const hl = berekenHighlowHole(hi);
    if (hl) { tA += hl.teamPunten[0]; tB += hl.teamPunten[1]; }
  });
  const totals = [tA, tB];
  const teamNamen = _t2.map(team => team.map(uid => naamMap[uid] || '?').join(' & '));
  const volgorde = totals[0] >= totals[1] ? [0, 1] : [1, 0];
  const gelijk = totals[0] === totals[1];

  let html = '<div style="margin-bottom:16px">';
  volgorde.forEach((ti, pos) => {
    const medal = gelijk ? '🤝' : (pos === 0 ? '🥇' : '🥈');
    const winnend = !gelijk && pos === 0;
    html += `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #f0ede4">
      <span style="font-weight:${winnend ? '700' : '400'}">${medal} Team ${ti + 1} · ${esc(teamNamen[ti])}</span>
      <span style="font-family:'DM Mono',monospace;font-weight:700;font-size:18px">${totals[ti]} <span style="font-size:12px;font-weight:400;color:var(--light)">pt</span></span>
    </div>`;
  });
  html += '</div>';
  // v5.7.0: aanwijsstap, net als bij matchplay. Met een ingevulde kaart staat
  // het winnende team al goed; zonder kaart moet je het zelf aanwijzen.
  const metScores = _volledigeHoles(p) > 0;
  _eindstandKeuze = metScores ? { winnendTeam: gelijk ? null : volgorde[0] } : null;
  if (!metScores) {
    html += `<p style="font-size:12px;color:var(--red);margin-bottom:8px">
      Geen volledig ingevulde holes — wijs zelf aan wie er won.</p>`;
  }
  html += '<div id="highlow-keuze"></div>';

  document.getElementById('modal-matches').innerHTML = html;
  document.getElementById('modal-uitslag').classList.add('open');
  _keuzeOpen = !metScores;   // v5.7.2: zonder kaart meteen open
  renderHighlowKeuze();
}

function zetHighlowWinnaar(waarde) {
  _eindstandKeuze = { winnendTeam: waarde };
  renderHighlowKeuze();
}

function renderHighlowKeuze() {
  const el = document.getElementById('highlow-keuze');
  if (!el) return;
  const p = mijnPartij();
  const teams = teamsVan(p);
  if (!teams) { el.innerHTML = ''; return; }

  const gekozen = _eindstandKeuze ? _eindstandKeuze.winnendTeam : undefined;
  const gekend = gekozen === 0 || gekozen === 1 || gekozen === null;

  // v5.7.2: de teams bij naam, in dezelfde volgorde als de standenlijst
  // erboven. Stond daar "Team 2" bovenaan en op de knoppen "Team 1" eerst,
  // dan moest je zelf omrekenen wie ook alweer welk team was.
  const naamMap = kortNaamMap(p.spelers);
  const teamNaam = ti => teams[ti].map(uid => naamMap[uid] || '?').join(' & ');

  if (!_keuzeOpen && gekend) {
    const tekst = gekozen === null
      ? 'Gelijkspel volgens de scorekaart. Er verandert niets aan de ladder.'
      : `${esc(teamNaam(gekozen))} wint volgens de scorekaart. Winnaars +1 plek, verliezers −1.`;
    el.innerHTML = `
      <p style="font-size:12px;color:var(--light);margin:0 0 4px">${tekst}</p>
      <button type="button" class="aanpas-link" onclick="toonEindstandKeuze()">Uitslag aanpassen</button>`;
    return;
  }

  const knop = (waarde, tekst) => `<button type="button" class="btn btn-sm keuze-knop${gekozen === waarde ? ' keuze-actief' : ''}"
      onclick="zetHighlowWinnaar(${waarde === null ? 'null' : waarde})">${tekst}</button>`;
  // Winnend team eerst, net als in de lijst erboven.
  const eerst = (gekozen === 0 || gekozen === 1) ? gekozen : 0;
  const tweede = eerst === 0 ? 1 : 0;
  el.innerHTML = `
    <div style="font-size:12px;color:var(--light);margin-bottom:8px">Wie won?</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      ${knop(eerst, esc(teamNaam(eerst)))}${knop(tweede, esc(teamNaam(tweede)))}${knop(null, 'Gelijkspel')}
    </div>
    <p style="font-size:12px;color:var(--light);margin-top:10px">
      Winnaars +1 plek, verliezers −1. Bij gelijkspel verandert er niets.</p>`;
}

// ============================================================
//  v5.51.0 — AFRONDEN VAN DE NIEUWE SPELVORMEN
// ------------------------------------------------------------
//  Zelfde opzet als het Amerikaantje: de eindstand volgt uit de punten; met
//  "Eindstand aanpassen" kun je hem met de hand zetten (gedeelde plekken
//  mogen). Zonder beslist hole staat de keuze meteen open.
// ============================================================
function openSpelvormUitslagModal() {
  const p = mijnPartij();
  if (!p) return;
  const uit = spelvormUitkomst(p);
  if (!uit) return;
  const naamMap = kortNaamMap(p.spelers);
  const metScores = besliste(uit.perHole) > 0;
  _eindstandKeuze = metScores ? Object.fromEntries(p.spelers.map((s, i) => [s.uid, uit.posities[i]])) : null;
  const volgorde = [...p.spelers.keys()].sort((a, b) => uit.totalen[b] - uit.totalen[a]);
  let html = '<div style="margin-bottom:16px">';
  volgorde.forEach(i => {
    const s = p.spelers[i];
    const pos = metScores ? uit.posities[i] : null;
    const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : '·';
    html += `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #f0ede4">
      <span style="font-weight:${pos === 1 ? '700' : '400'}">${medal} ${esc(naamMap[s.uid])}</span>
      <span style="font-family:'DM Mono',monospace;font-weight:700;font-size:18px">${esc(_puntTekst(uit.totalen[i]))} <span style="font-size:12px;font-weight:400;color:var(--light)">pt</span></span>
    </div>`;
  });
  html += '</div>';
  // v5.52.0: bonussen bij Skins — zeggen hoe ze in deze stand zitten.
  const bi = uit.info?.bonus;
  if (bi) {
    const per = p.spelers.map((s, i) => `${esc(naamMap[s.uid])} ${bi.totalen[i]}`).join(' · ');
    html += `<p style="font-size:12px;color:var(--mid);margin:0 0 8px">Bonussen: ${per}. ${bi.instellingen.waarde === 'skin'
      ? 'Ze tellen mee in deze stand.' : 'Aparte stand — ze tellen niet mee voor de uitslag.'}</p>`;
  }
  if (!metScores) {
    html += `<p style="font-size:12px;color:var(--red);margin-bottom:8px">
      Nog geen enkele hole beslist — wijs de eindstand zelf aan.</p>`;
  }
  html += '<div id="spelvorm-keuze"></div>';
  document.getElementById('modal-matches').innerHTML = html;
  document.getElementById('modal-uitslag').classList.add('open');
  _keuzeOpen = !metScores;
  renderSpelvormKeuze();
}

function zetSpelvormPositie(uid, positie) {
  if (!_eindstandKeuze) _eindstandKeuze = {};
  _eindstandKeuze[uid] = positie;
  renderSpelvormKeuze();
}
window.zetSpelvormPositie = zetSpelvormPositie;

function _spelvormStandGeldig() {
  const p = mijnPartij();
  if (!p || !_eindstandKeuze) return false;
  return geldigePosities(p.spelers.map(s => _eindstandKeuze[s.uid]), p.spelers.length);
}

function renderSpelvormKeuze() {
  const el = document.getElementById('spelvorm-keuze');
  if (!el) return;
  const p = mijnPartij();
  if (!p) return;
  const n = p.spelers.length;
  const naamMap = kortNaamMap(p.spelers);
  const keuze = _eindstandKeuze || {};
  const regel = uitlegVerschuiving(n);
  if (!_keuzeOpen && _spelvormStandGeldig()) {
    el.innerHTML = `
      <p style="font-size:12px;color:var(--light);margin:0 0 4px">Eindstand volgens de scorekaart. ${esc(regel)}.</p>
      <button type="button" class="aanpas-link" onclick="toonEindstandKeuze()">Eindstand aanpassen</button>`;
    return;
  }
  let html = '<div style="font-size:12px;color:var(--light);margin-bottom:8px">Eindstand — tik de plek aan. Gedeelde plekken mogen.</div>';
  p.spelers.forEach(s => {
    html += `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #f0ede4">
      <span style="font-weight:600">${esc(naamMap[s.uid])}</span>
      <span style="display:flex;gap:6px">
        ${[...Array(n).keys()].map(k => k + 1).map(m => `<button type="button" class="btn btn-sm keuze-knop${keuze[s.uid] === m ? ' keuze-actief' : ''}"
            style="min-width:36px" onclick="zetSpelvormPositie('${escAttr(s.uid)}',${m})">${m}e</button>`).join('')}
      </span>
    </div>`;
  });
  const geldig = _spelvormStandGeldig();
  html += `<p style="font-size:12px;margin-top:10px;color:${geldig ? 'var(--light)' : 'var(--red)'}">
    ${geldig ? esc(regel) + '. Gedeelde plek: het gemiddelde.' : 'Kies een geldige eindstand (gedeelde plekken mogen, bijv. 1-1-3).'}</p>`;
  el.innerHTML = html;
}

function openUitslagModal() {
  const p = mijnPartij();
  if (!p) return;
  // v3.0.0-11.97: Amerikaantje heeft vereenvoudigde afsluit-modal
  if (p.speltype === 'amerikaantje') { openAmerikaaanjeUitslagModal(); return; }
  // v3.0.3: High-Low eigen afsluit-modal
  if (p.speltype === 'highlow') { openHighlowUitslagModal(); return; }
  // v5.51.0: de nieuwe spelvormen
  if (isNieuweSpelvorm(p.speltype)) { openSpelvormUitslagModal(); return; }
  const naamMap = kortNaamMap(p.spelers);
  let html = '';
  p.matchups.forEach((m, idx) => {
    const stand = berekenMatchStand(m);
    const { standA, gespeeld } = stand;
    const nA = naamMap[m.spelerA.uid];
    const nB = naamMap[m.spelerB.uid];
    let winnaar = standA > 0 ? 'A' : standA < 0 ? 'B' : null;

    const heeftGast = m.spelerA.uid?.startsWith('gast_') || m.spelerB.uid?.startsWith('gast_');
    html += `<div id="matchup-row-${idx}" style="padding:12px 0;border-bottom:1px solid #f0ede4">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <span style="font-weight:600">${esc(m.spelerA.naam)} vs ${esc(m.spelerB.naam)}</span>
        <button onclick="skipMatchup(${idx})" id="skip-${idx}" class="btn btn-sm btn-ghost" style="color:var(--red);border-color:#f5c6cb;font-size:11px;padding:4px 8px" title="Matchup overslaan">✕ overslaan</button>
      </div>
      ${heeftGast ? `<p style="font-size:11px;color:var(--light);font-style:italic;margin-bottom:6px">⚠️ Gastspeler — telt niet mee voor ladderstand</p>` : ''}`;

    if (gespeeld === 0 || standA === 0) {
      const label = gespeeld === 0 ? 'Geen scores — kies de winnaar of sla over' : `⚡ Gelijkspel (${gespeeld} holes) — kies de winnaar`;
      html += `<p style="font-size:12px;color:var(--gold);margin-bottom:6px">${label}</p>
        <div style="display:flex;gap:8px">
          <button class="btn btn-sm ${winnaar === 'A' ? 'btn-primary' : 'btn-ghost'}"
            onclick="setWinnaar(${idx},'A')" id="win-${idx}-A">${esc(nA)} wint</button>
          <button class="btn btn-sm ${winnaar === 'B' ? 'btn-primary' : 'btn-ghost'}"
            onclick="setWinnaar(${idx},'B')" id="win-${idx}-B">${esc(nB)} wint</button>
        </div>`;
    } else {
      const winnaarNaam = standA > 0 ? m.spelerA.naam : m.spelerB.naam;
      // v5.8.9: de score waarmee hij wint, niet de eindmarge na doortellen.
      const score = matchScoreTekst(stand);
      html += `<span class="badge badge-green">✓ ${esc(winnaarNaam)} wint${score ? ' ' + esc(score) : ''} <span style="font-weight:400">(${gespeeld} holes)</span></span>`;
    }
    html += `</div>`;
  });

  document.getElementById('modal-matches').innerHTML = html;
  document.getElementById('modal-uitslag').classList.add('open');

  // Bepaal winnaars en timestamps — automatisch bepaalde winnaars krijgen
  // timestamp op basis van wanneer de beslissende hole gespeeld werd
  p._modalWinnaars = p.matchups.map(m => {
    const { standA } = berekenMatchStand(m);
    if (standA > 0) return 'A';
    if (standA < 0) return 'B';
    return null;
  });
  // Timestamp per matchup — bepaalt verwerkingsvolgorde
  p._modalTimestamps = p.matchups.map((m, idx) => {
    const winnaar = p._modalWinnaars[idx];
    if (!winnaar) return Infinity; // handmatig, nog niet bepaald
    // Zoek de laatste ingevulde hole van de winnaar of verliezer
    const spelerA = m.spelerA, spelerB = m.spelerB;
    const scoresA = p.scores[spelerA.uid] || [];
    const scoresB = p.scores[spelerB.uid] || [];
    // Gebruik het aantal ingevulde holes als proxy voor tijdvolgorde
    const ingevuld = scoresA.filter(v => v !== null).length + scoresB.filter(v => v !== null).length;
    return ingevuld > 0 ? -ingevuld : Infinity; // meer holes = eerder klaar
  });
  p._modalSkipped = new Array(p.matchups.length).fill(false);
}

function setWinnaar(idx, kant) {
  const p = mijnPartij();
  p._modalWinnaars[idx] = kant;
  // Sla tijdstip op voor verwerkingsvolgorde
  if (!p._modalTimestamps) p._modalTimestamps = new Array(p.matchups.length).fill(Infinity);
  p._modalTimestamps[idx] = Date.now();
  const naamMap = kortNaamMap(p.spelers);
  const nA = naamMap[p.matchups[idx].spelerA.uid];
  const nB = naamMap[p.matchups[idx].spelerB.uid];
  document.getElementById('win-'+idx+'-A').textContent = nA + ' wint';
  document.getElementById('win-'+idx+'-B').textContent = nB + ' wint';
  document.getElementById('win-'+idx+'-A').className = `btn btn-sm ${kant === 'A' ? 'btn-primary' : 'btn-ghost'}`;
  document.getElementById('win-'+idx+'-B').className = `btn btn-sm ${kant === 'B' ? 'btn-primary' : 'btn-ghost'}`;
}

function skipMatchup(idx) {
  const p = mijnPartij();
  if (!p) return;
  p._modalSkipped[idx] = !p._modalSkipped[idx];
  const row = document.getElementById(`matchup-row-${idx}`);
  const btn = document.getElementById(`skip-${idx}`);
  if (p._modalSkipped[idx]) {
    row.style.opacity = '0.4';
    row.style.textDecoration = 'line-through';
    btn.textContent = '↩ herstellen';
    btn.style.color = 'var(--green)';
    btn.style.borderColor = 'var(--green-pale)';
  } else {
    row.style.opacity = '';
    row.style.textDecoration = '';
    btn.textContent = '✕ overslaan';
    btn.style.color = 'var(--red)';
    btn.style.borderColor = '#f5c6cb';
  }
}

// ============================================================
//  v5.7.0 — AFRONDEN VAN AMERIKAANTJE EN HIGH-LOW
// ============================================================
//  Volgorde is hier wezenlijk: EERST de ladder laten verwerken, pas daarna de
//  partij opruimen. Tot v5.6.x werd de partij eerst verwijderd; ging het
//  verwerken dan mis, dan was zowel de partij als de uitslag weg.
// ============================================================
async function _rondSpelvormAf(p, eindstand, archief, meldingKlaar) {
  let spelerRegels = [];

  // v5.41.0: telt deze spelvorm mee voor DEZE ladder? Alleen nog voor de
  // melding: sinds v6.7.0 beslist de server dat zelf, met dezelfde regel.
  const telt = spelvormTeltMee(
    alleLadders.find(l => l.id === p.ladderId)?.config, p.speltype);

  // v6.7.0 (route stap 1b): altijd naar de server, ook als de spelvorm niet
  // meetelt. Die sluit de partij in één keer af: stand (als hij meetelt),
  // uitslag in de lijst, scorekaart, partijblad, lopende lijst. Tot nu deed de
  // app de laatste vier zelf, na de server (kaart L5). Van de app alleen de
  // eindstand (invoer) en de punten op de scorekaart (weergave).
  const kaart = archief?.scorekaart || {};
  const weergave = {};
  if (Array.isArray(kaart.teams)) {
    weergave.teamPunten = kaart.teams.map(t => t.punten ?? 0);
    weergave.teamNamen  = kaart.teams.map(t => t.namen || []);
  } else if (Array.isArray(kaart.spelers)) {
    weergave.punten = {};
    (p.spelers || []).forEach((s2, i) => { weergave.punten[s2.uid] = kaart.spelers[i]?.punten ?? 0; });
    if (kaart.spelers.some(x => x && x.bonus !== undefined)) {
      weergave.bonus = {};
      (p.spelers || []).forEach((s2, i) => { weergave.bonus[s2.uid] = kaart.spelers[i]?.bonus ?? 0; });
    }
  }
  // de server leest de scorekaart van de scorebladen; v6.14.0 (B): niet
  // afsluiten zolang niet alles verzonden is.
  if (!(await wachtOpScoreOpslag())) return false;
  try {
    const res = await _verwerkPartijUitslagFn({
      ladderId: p.ladderId,
      partijId: p.partijId,
      isTest: IS_TEST,
      eindstand,
      weergave,
    });
    spelerRegels = res?.data?.spelerRegels || [];
  } catch (e) {
    console.error('verwerkPartijUitslag (spelvorm) mislukt:', e);
    toast(serverFoutTekst(e, 'Afsluiten mislukt — de partij blijft staan. Probeer opnieuw.'));   // v6.14.0 (C)
    return false;
  }

  ruimPartijLokaalOp(p.ladderId, p.partijId);

  closeModal('modal-uitslag');
  renderRonde();
  if (!telt) {
    showLadderChanges([], [], 'Deze spelvorm telt niet mee voor deze ladder — de stand blijft zoals hij was.');
  } else if (spelerRegels.length) {
    showLadderChanges([], spelerRegels);
  } else {
    document.querySelectorAll('.page').forEach(pg => pg.classList.remove('active'));
    document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
    document.getElementById('page-ladder').classList.add('active');
    document.querySelector('nav button').classList.add('active');
    renderLadder();
  }
  toast(telt ? meldingKlaar : 'Afgerond — telt niet mee voor deze ladder');
  return true;
}

// v6.7.0: hier stond _schrijfSpelvormUitslag — de app zette de uitslag zelf in
// de lijst op het ladderblad. Dat doet nu de server (verwerkPartijUitslag),
// met dezelfde velden (spelerUids zonder gasten, ontmoetingen, eindstand).


// v5.8.9: de scoretekst van één matchup, maar alleen als de scorekaart
// dezelfde winnaar aanwijst als die is bevestigd. Wijkt dat af (iemand heeft
// de winnaar met de hand omgezet), dan geeft dit null en wordt er geen score
// bewaard — een uitslag met een score die de andere kant op wijst is erger
// dan een uitslag zonder score.
function _scoreVanMatchup(matchup, kant) {
  if (kant !== 'A' && kant !== 'B') return null;
  const stand = berekenMatchStand(matchup);
  if (matchWinnaarUitScores(stand) !== kant) return null;
  return matchScoreTekst(stand);
}

async function bevestigUitslag() {
  console.log('[bevestig] bevestigUitslag gestart');
  const p = mijnPartij();
  if (!p) { console.warn('[bevestig] geen mijnPartij — abort'); return; }
  // v6.15.0: niet afsluiten zolang er een verschil staat (zoals de uitslag
  // van het toernooi dan dicht is).
  const open = verschilTekst(p);
  if (open.verschillen.length > 0) {
    toast(`Eerst het verschil oplossen: ${open.tekst}. Spreek samen af wat het is en tik dat opnieuw in.`, 9000);
    tekenVerschillen();
    return;
  }

  // v5.7.0: Amerikaantje telt nu mee voor de ladder.
  if (p.speltype === 'amerikaantje') {
    if (!_amerikaaantjeStandGeldig()) {
      toast('Wijs eerst de eindstand aan (1-2-3, of een gedeelde plek)');
      return;
    }
    const totaalPunten = {};
    p.spelers.forEach(s2 => { totaalPunten[s2.uid] = 0; });
    p.holes.forEach((_, hi) => {
      const pt = berekenAmerikaaanjeHole(hi);
      if (!pt) return;
      p.spelers.forEach((s2, si) => { totaalPunten[s2.uid] += pt[si]; });
    });
    const posities = p.spelers.map(s2 => ({ uid: s2.uid, positie: _eindstandKeuze[s2.uid] }));
    await _rondSpelvormAf(p,
      { speltype: 'amerikaantje', posities },
      {
        eindstandRegels: posities.map(x => ({ uid: x.uid, positie: x.positie })),
        scorekaart: {
          type: 'amerikaantje',
          ladderId: p.ladderId,
          datum: new Date().toISOString(),
          timestamp: Date.now(),
          baan: p.baan,
          holes: p.holes,
          spelers: p.spelers.map(s2 => ({ naam: s2.naam, hcp: s2.partijHcp, punten: totaalPunten[s2.uid] })),
          spelerIds: p.spelers.map(s2 => s2.uid),
          scores: p.scores,
        },
      },
      'Amerikaantje afgerond! 🏌️');
    return;
  }

  // v5.51.0: de nieuwe spelvormen — een eindstand in plekken, net als het
  // Amerikaantje. Telt de spelvorm niet mee, dan beslist _rondSpelvormAf dat.
  if (isNieuweSpelvorm(p.speltype)) {
    if (!_spelvormStandGeldig()) {
      toast('Wijs eerst een geldige eindstand aan (gedeelde plekken mogen)');
      return;
    }
    const uit = spelvormUitkomst(p) || { totalen: [] };
    const posities = p.spelers.map(s2 => ({ uid: s2.uid, positie: _eindstandKeuze[s2.uid] }));
    await _rondSpelvormAf(p,
      { speltype: p.speltype, posities },
      {
        eindstandRegels: posities.map(x => ({ uid: x.uid, positie: x.positie })),
        scorekaart: {
          type: p.speltype,
          ladderId: p.ladderId,
          datum: new Date().toISOString(),
          timestamp: Date.now(),
          baan: p.baan,
          holes: p.holes,
          spelers: p.spelers.map((s2, i) => ({ naam: s2.naam, hcp: s2.partijHcp, punten: uit.totalen[i] ?? 0,
            ...(uit.info?.bonus ? { bonus: uit.info.bonus.totalen[i] } : {}) })),   // v5.52.0
          spelerIds: p.spelers.map(s2 => s2.uid),
          scores: p.scores,
        },
      },
      `${spelvormNaam(p.speltype)} afgerond! 🏌️`);
    return;
  }

  // v5.7.0: High-Low telt nu mee voor de ladder.
  if (p.speltype === 'highlow') {
    if (!_eindstandKeuze || _eindstandKeuze.winnendTeam === undefined) {
      toast('Wijs eerst aan wie er won, of kies gelijkspel');
      return;
    }
    let tA = 0, tB = 0;
    p.holes.forEach((_, hi) => {
      const hl = berekenHighlowHole(hi);
      if (hl) { tA += hl.teamPunten[0]; tB += hl.teamPunten[1]; }
    });
    const naamMap = kortNaamMap(p.spelers);
    const _teams = teamsVan(p) || [[], []];
    const teamVan = {};
    _teams.forEach((team, ti) => team.forEach(uid => { teamVan[uid] = ti; }));

    // v5.7.1: alleen WIE er won gaat naar de server. De teamindeling leidt hij
    // zelf af uit de spelersvolgorde in het partij-document, zodat een
    // gemanipuleerde app zichzelf niet in het winnende team kan zetten.
    await _rondSpelvormAf(p,
      { speltype: 'highlow', winnendTeam: _eindstandKeuze.winnendTeam },
      {
        eindstandRegels: p.spelers.map(s2 => ({ uid: s2.uid, team: teamVan[s2.uid] ?? 0 })),
        scorekaart: {
          type: 'highlow',
          ladderId: p.ladderId,
          datum: new Date().toISOString(),
          timestamp: Date.now(),
          baan: p.baan,
          holes: p.holes,
          teams: _teams.map((team, ti) => ({
            team: ti + 1,
            spelerIds: team,
            namen: team.map(uid => naamMap[uid] || '?'),
            punten: [tA, tB][ti],
          })),
          spelers: p.spelers.map(s2 => ({ naam: s2.naam, hcp: s2.partijHcp })),
          spelerIds: p.spelers.map(s2 => s2.uid),
          scores: p.scores,
        },
      },
      'High-Low afgerond! 🏌️');
    return;
  }


  // p.ladderId is de bron van waarheid — geen ladder-wissel nodig

  // Check: niet-overgeslagen matchups zonder winnaar bij gelijkspel
  const probleem = p.matchups.find((m, idx) => {
    if (p._modalSkipped?.[idx]) return false;
    return p._modalWinnaars[idx] === null;
  });
  if (probleem) { toast('Kies bij gelijkspel een winnaar of sla de matchup over'); return; }

  // v3.0.5: guard — nooit rangen herschrijven op basis van een nog niet geladen
  // standen-cache. Zonder deze check levert getLadderSpelers() rang 0 voor iedereen
  // en hernummert de bevestiging de hele ladder alfabetisch (spelerIds-volgorde).
  if (!ladderStandenGeladen(p.ladderId)) {
    toast('Ladder is nog aan het laden — probeer over een paar seconden opnieuw');
    return;
  }

  closeModal('modal-uitslag');

  // Sorteer matchups op volgorde van afronding (timestamp) — bepaalt alleen de
  // verwerkingsvolgorde bij meerdere matchups in dezelfde partij.
  const timestamps = p._modalTimestamps || p.matchups.map(() => 0);
  const volgorde = p.matchups
    .map((m, idx) => ({ m, idx, ts: timestamps[idx] ?? Infinity }))
    .sort((a, b) => a.ts - b.ts);

  // v4.2.0: geen lokale rang/puntenberekening meer — dat gebeurt server-side
  // in de Cloud Function verwerkPartijUitslag, zodat de afgeschermde punten
  // (ladders/{id}/punten/{uid}) nooit door een gewone speler gelezen hoeven
  // te worden om zijn eigen nieuwe positie te kunnen bepalen.
  const matchupsPayload = volgorde
    .filter(({ idx }) => !p._modalSkipped?.[idx])
    .map(({ m, idx }) => ({
      spelerAUid: m.spelerA.uid,
      spelerBUid: m.spelerB.uid,
      winnaarUid: p._modalWinnaars[idx] === 'A' ? m.spelerA.uid : m.spelerB.uid,
    }));

  // v5.41.0: matchplay telt altijd mee (spelvormTeltMee); alleen voor de melding.
  const telt = spelvormTeltMee(
    alleLadders.find(l => l.id === p.ladderId)?.config, 'matchplay');

  // v6.7.0 (route stap 1b): ALTIJD naar de server, ook als alle partijtjes zijn
  // overgeslagen. De server sluit de partij in één keer af: stand, uitslag in de
  // lijst, scorekaart, partijblad (bewaard, met de uitslag erop), lopende lijst
  // en logboek. Tot nu deed de app die laatste stappen zelf, ná de server — viel
  // het toestel daartussen weg, dan ontbrak de uitslag of bleef de partij lopend
  // (kaart L5). Van de app alleen de uitslag (invoer) en de scoretekst ("4&3",
  // weergave), in dezelfde volgorde als de partijtjes.
  const scoreTeksten = volgorde
    .filter(({ idx }) => !p._modalSkipped?.[idx])
    .map(({ m, idx }) => _scoreVanMatchup(m, p._modalWinnaars[idx]) || null);

  let changes = [];
  // v5.0.0 (punt 4): eerst zeker weten dat elke ingevulde hole is
  // weggeschreven. Anders zou de server de laatste hole nog niet zien bij
  // de uitslagcontrole hieronder (en niet op de scorekaart).
  // v6.14.0 (B): lukt dat niet, dan niet afsluiten (de melding staat er al).
  if (!(await wachtOpScoreOpslag())) return;
  try {
    // v5.0.0 (punt 2): partijId gaat mee. De server controleert daarmee dat
    // de partij bestaat, dat deze matchups erbij horen, dat jij meespeelde,
    // en dat de partij niet al eerder is verwerkt. Scores blijven optioneel:
    // alleen als ze de match onmiskenbaar beslissen wordt de winnaar getoetst.
    const resultaat = await _verwerkPartijUitslagFn({
      ladderId: p.ladderId,
      partijId: p.partijId,
      isTest: IS_TEST,
      matchups: matchupsPayload,
      weergave: { scores: scoreTeksten },
    });
    changes = resultaat?.data?.changes || [];
    if (resultaat?.data?.alVerwerkt) {
      // Een flightgenoot was ons voor: de server deed niets nog een keer.
      console.info('[bevestig] partij was al verwerkt — geen dubbeltelling');
    }
  } catch(e) {
    console.error('verwerkPartijUitslag mislukt:', e);
    // De server geeft begrijpelijke redenen terug (verkeerde winnaar bij
    // ingevulde scores, geen deelnemer, partij niet gevonden). Die tonen we
    // letterlijk, want ze zijn voor de speler oplosbaar.
    const melding = serverFoutTekst(e, 'Ladderstand bijwerken mislukt — scores zijn niet verwerkt. Probeer opnieuw.');   // v6.14.0 (C)
    toast(melding);
    return;
  }

  // Alleen nog op dit toestel opruimen: de lopende lijst en de uitslagenlijst
  // komen via de luisteraar op het ladderblad binnen zoals de server ze schreef.
  ruimPartijLokaalOp(p.ladderId, p.partijId);
  // v4.2.0: standen/{uid} (rank/partijen/gewonnen) is al bijgewerkt door de
  // Cloud Function hierboven — syncStandenNaBevestigUitslag() is hier niet
  // meer nodig (en zou anders de server-berekening overschrijven met stale
  // client-data, aangezien rankSpelers niet meer lokaal wordt bijgehouden).
  // v6.5.7: hier maakte de app een snapshot NÁ de partij ("Partij: …", in
  // v6.5.6 "Na partij: …"). Daar had Sierk niets aan om een partij ongedaan te
  // maken (5 dec 2026). Nu legt verwerkPartijUitslag de stand van VÓÓR de
  // partij vast, in dezelfde schrijfactie als de verschuiving.

  // v6.13.1: hier werkte de app het knock-outschema bij; de knock-out is weg.

  showLadderChanges(changes, null, telt
    ? undefined
    : 'Matchplay telt niet mee voor deze ladder — de stand blijft zoals hij was.');
}

// v6.7.0 (route stap 1b): de partij alleen nog op DIT toestel opruimen. Het
// partijblad, de scorebladen en de lopende lijst doet de server (afsluiten of
// annuleren); tot nu verwijderde de app hier zelf het blad en de regel.
// Eerst de score-luisteraar los, dan de partij uit de lokale lijst; het
// nummer onthouden zodat een verlate levering van de luisteraar hem niet
// terugzet (zie de bewaking in auth.js).
function ruimPartijLokaalOp(ladderId, partijId) {
  if (!ladderId || !partijId) return;
  if (_scoreUnsubPartijId === partijId) ontkoppelScoreListener();
  _verwijderdePartijIds.add(partijId);
  const lIdx = alleLadders.findIndex(l => l.id === ladderId);
  if (lIdx >= 0) {
    alleLadders[lIdx].actievePartijen = (alleLadders[lIdx].actievePartijen || [])
      .filter(ap => ap.partijId !== partijId);
  }
}

function sluitUitslagEnGaNaarLadder() {
  closeModal('modal-ladder-result');
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
  document.getElementById('page-ladder').classList.add('active');
  document.querySelector('nav button').classList.add('active');
  renderLadder();
  // Na 4 seconden highlight weer wissen
  setTimeout(() => {
    
    renderLadder();
  }, 4000);
}

// v3.0.2: posities zijn nu WEERGAVERANG (zelfde nummers als de ladderlijst).
// Een lager nummer = hoger op de ladder. De pijlrichting wordt afgeleid uit het
// verschil i.p.v. hardgecodeerd, omdat de weergaverang van een winnaar door het
// activiteitssysteem soms gelijk kan blijven (of zelfs zakken) — dan mag er geen
// misleidende ↑ getoond worden.
function _deltaBadge(oud, nieuw) {
  const d = (oud ?? 0) - (nieuw ?? 0); // positief = omhoog
  if (d > 0)  return `<span class="delta-up">↑${d} (${oud} → ${nieuw})</span>`;
  if (d < 0)  return `<span class="delta-down">↓${Math.abs(d)} (${oud} → ${nieuw})</span>`;
  return `<span style="color:var(--mid)">— (${oud})</span>`;
}

function showLadderChanges(changes, spelerRegels, melding) {
  // ────────────────────────────────────────────────────────────
  // v5.6.1 — WAT ER MIS WAS AAN DIT SCHERM.
  //
  // Er werd één blok per match getekend, met daarin de verandering van de
  // winnaar en de verliezer. Maar die getallen komen uit `voorRankMap` en
  // `naRankMap` van de Cloud Function, en dat zijn de posities VOOR en NA alle
  // matches samen — niet het effect van die ene match.
  //
  // Bij een flight van drie leverde dat dit op: Sierk verslaat Qruun én Pieter,
  // Pieter verslaat Qruun. Op het scherm stond twee keer "Sierk ↑2 (24 → 22)",
  // wat leest als vier plekken. En Pieter kreeg "— (35)" bij allebei zijn
  // partijen, alsof winnen en verliezen niets deden. Het rekenwerk klopte
  // steeds; de weergave vertelde een ander verhaal.
  //
  // Nu: bovenaan één regel per speler met wat er werkelijk veranderd is, en
  // daaronder de uitslagen zonder cijfers. Dan zie je dat Pieter er één won en
  // één verloor, en waarom hij per saldo blijft staan.
  //
  // De tussenstappen (24 → 23 → 22) tonen we bewust niet. Ze zijn niet onjuist,
  // maar het is procesinformatie; een speler wil weten wat deze partij met zijn
  // positie deed.
  // ────────────────────────────────────────────────────────────
  const lijst = Array.isArray(changes) ? changes : [];

  // v5.7.0: bij Amerikaantje en High-Low zijn er geen winnaar/verliezer-paren.
  // De server levert dan één regel per speler; die tonen we rechtstreeks.
  if (Array.isArray(spelerRegels) && spelerRegels.length) {
    const gesorteerd = [...spelerRegels].sort((a, b) => {
      const da = (a.oud ?? 0) - (a.nieuw ?? 0);
      const db = (b.oud ?? 0) - (b.nieuw ?? 0);
      return db - da || (a.nieuw ?? 0) - (b.nieuw ?? 0);
    });
    let h = '<div style="margin-bottom:14px;padding:12px;background:var(--green-pale);border-radius:10px">';
    gesorteerd.forEach((r, i) => {
      const label = r.positie ? `${r.positie}e` : (r.team != null ? `Team ${r.team + 1}` : '');
      h += `
        <div style="display:flex;justify-content:space-between;align-items:center${i ? ';margin-top:6px' : ''}">
          <span style="font-weight:600">${esc(r.naam)}${label ? ` <span style="font-weight:400;color:var(--light);font-size:12px">${label}</span>` : ''}</span>
          ${_deltaBadge(r.oud, r.nieuw)}
        </div>`;
    });
    h += '</div>';
    document.getElementById('ladder-changes').innerHTML = h;
    document.getElementById('modal-ladder-result').classList.add('open');
    return;
  }

  // Elke speler één keer, in de volgorde waarin hij voorkomt.
  const perSpeler = new Map();
  const onthoud = (naam, oud, nieuw) => {
    if (!naam || perSpeler.has(naam)) return;
    perSpeler.set(naam, { naam, oud, nieuw });
  };
  lijst.forEach(c => {
    onthoud(c.winnaar,   c.wOud, c.wNieuw);
    onthoud(c.verliezer, c.vOud, c.vNieuw);
  });

  // Grootste stijger eerst, dan de rest op nieuwe positie.
  const spelers = [...perSpeler.values()].sort((a, b) => {
    const da = (a.oud ?? 0) - (a.nieuw ?? 0);
    const db = (b.oud ?? 0) - (b.nieuw ?? 0);
    return db - da || (a.nieuw ?? 0) - (b.nieuw ?? 0);
  });

  let html = '';
  if (spelers.length) {
    html += '<div style="margin-bottom:14px;padding:12px;background:var(--green-pale);border-radius:10px">';
    spelers.forEach((s2, i) => {
      html += `
        <div style="display:flex;justify-content:space-between;align-items:center${i ? ';margin-top:6px' : ''}">
          <span style="font-weight:600">${esc(s2.naam)}</span>
          ${_deltaBadge(s2.oud, s2.nieuw)}
        </div>`;
    });
    html += '</div>';
  }

  if (lijst.length) {
    html += '<div style="font-size:12px;color:var(--light);margin-bottom:4px">Uitslagen</div>';
    lijst.forEach(c => {
      html += `
        <div style="font-size:13px;padding:6px 0;border-top:1px solid var(--border)">
          🏆 <strong>${esc(c.winnaar)}</strong> won van ${esc(c.verliezer)}
        </div>`;
    });
  }

  // v5.41.0: er was één geval waarin dit scherm leeg opende — geen enkele
  // matchup verwerkt. Sinds een spelvorm ook níet mee kan tellen komt dat vaker
  // voor, en een leeg scherm laat de speler raden of er iets misging.
  if (!html) {
    html = `<div style="padding:12px;background:var(--green-pale);border-radius:10px;font-size:13px;color:var(--dark)">`
         + esc(melding || 'Deze partij veranderde niets aan de ladderstand.')
         + `</div>`;
  }

  document.getElementById('ladder-changes').innerHTML = html;
  document.getElementById('modal-ladder-result').classList.add('open');
}

// ============================================================

async function annuleerEigenPartij() {

  try {
  if (!confirm('Partij annuleren? De scores worden niet opgeslagen en de ladder wordt niet aangepast.')) return;
  const p = mijnPartij();
  if (!p) return;

  // v6.7.0 (route stap 1b): via de server — het blad blijft bewaard als
  // "geannuleerd", de regel gaat uit de lopende lijst. Lukt dat niet, dan
  // blijft de partij hier ook staan (anders verdwijnt hij alleen op dit toestel).
  try { await annuleerPartijOpServer(p.ladderId, p.partijId); }
  catch (e) {
    console.error('annuleren mislukt:', e);
    toast('Annuleren mislukt: ' + serverFoutTekst(e, 'controleer je verbinding'), 7000);   // v6.14.0 (C)
    return;
  }
  ruimPartijLokaalOp(p.ladderId, p.partijId);

  closeModal('modal-uitslag');
  renderRonde();
  // Ga terug naar ladder tab
  document.querySelectorAll('.page').forEach(pg => pg.classList.remove('active'));
  document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
  document.getElementById('page-ladder').classList.add('active');
  document.querySelector('nav button').classList.add('active');
  renderLadder();
  toast('Partij geannuleerd');
  } catch(e) { console.error('annuleerEigenPartij mislukt:', e); }
}

async function verwijderActievePartij() {

  try {
  if (!confirm('Partij verwijderen? Dit kan niet ongedaan worden.')) return;
  const partijId = store._beheerPartijId;
  if (!partijId) return;
  // Zoek welke ladder deze partij heeft
  const ladderMetPartij = alleLadders.find(l =>
    (l.actievePartijen || []).some(ap => ap.partijId === partijId)
  );
  const ladderId = ladderMetPartij?.id;
  if (ladderId) {
    // v6.7.0: via de server (zelfde opdracht als annuleren door een speler).
    try { await annuleerPartijOpServer(ladderId, partijId); }
    catch (e) {
      console.error('verwijderen mislukt:', e);
      toast('Verwijderen mislukt: ' + serverFoutTekst(e, 'controleer je verbinding'), 7000);   // v6.14.0 (C)
      return;
    }
    ruimPartijLokaalOp(ladderId, partijId);
  }
  closeModal('modal-beheer-partij');
  renderUitslagen();
  toast('Partij verwijderd');
  } catch(e) { console.error('verwijderActievePartij mislukt:', e); }
}


// ============================================================
//  syncStandenNaBevestigUitslag — VERWIJDERD in v5.0.0 (punt 3)
// ------------------------------------------------------------
//  Deze functie schreef standen/{uid} rechtstreeks vanuit de client. Sinds
//  v4.2.0 werd hij al niet meer aangeroepen (de Cloud Function
//  verwerkPartijUitslag doet dit werk), maar hij stond nog wel geexporteerd —
//  en zolang die schrijfroute bestond, moest firestore.rules elk ladderlid
//  schrijfrechten op de stand van elke speler geven.
//
//  Nu de functie weg is, kunnen die rechten dicht: standen is read-only voor
//  clients, op de eigen handicap na. Zie firestore.rules.
// ============================================================


// ============================================================
//  WATCH PIN — v5.0.0 (punt 1)
// ------------------------------------------------------------
//  WAT ER MIS WAS: deze functie schreef de Firebase *refreshToken* van de
//  ingelogde speler naar ladder/watchPins, een document dat in firestore.rules
//  op `allow read: if true` stond. Een refreshToken is geen tijdelijk
//  sleuteltje maar een permanente loper: daarmee maak je onbeperkt nieuwe
//  inlogtokens. Omdat het project-ID gewoon in de broncode staat, kon iedereen
//  ter wereld dat document met één ongeauthenticeerde request ophalen en
//  inloggen als élke speler die ooit dit scherm had geopend. De 4-cijferige
//  PIN was daarbij niet eens een drempel — je had hem niet nodig.
//
//  HOE HET NU WERKT: de PIN wordt server-side gemaakt (Cloud Function
//  maakWatchPin). Firestore bewaart alleen een hash, 15 minuten geldig en
//  eenmalig bruikbaar. Het horloge wisselt de PIN via wisselWatchPin om voor
//  een custom token en regelt zijn eigen sessie. Er staan geen tokens meer in
//  Firestore, en de client leest dat document niet meer.
//
//  Gevolg voor de gebruiker: de PIN is 6 cijfers en 15 minuten geldig (was
//  4 cijfers en 24 uur). Hij wordt gemaakt op het moment dat je hem nodig
//  hebt, via de knop bij de gele badge.
// ============================================================
let _watchPinBezig = false;
let _watchPinVerlooptOp = 0;

async function renderWatchPin() {
  // De PIN wordt niet meer automatisch aangemaakt: hij is kortlevend en
  // eenmalig, dus alleen zinvol op het moment dat je het horloge koppelt.
  // Deze functie zet nu alleen de badge klaar als knop.
  const badge = document.getElementById('ronde-watch-pin');
  if (!badge) return;
  if (!store.huidigeBruiker?.uid) { badge.style.display = 'none'; return; }
  // v5.40.2: een gast met een ronde-QR koppelt geen horloge — de serverfunctie
  // weigert zijn sessie, dus die badge kan alleen teleurstellen.
  if (rondeVanSessie()) { badge.style.display = 'none'; return; }

  const nu = Date.now();
  if (_watchPinVerlooptOp > nu && badge.dataset.pin) {
    const resterend = Math.max(0, Math.ceil((_watchPinVerlooptOp - nu) / 60000));
    badge.textContent = `⌚ ${badge.dataset.pin} (${resterend} min)`;
  } else {
    badge.dataset.pin = '';
    badge.textContent = '⌚ Koppel horloge';
  }
  badge.style.display = '';
  badge.style.cursor = 'pointer';
  badge.onclick = vraagWatchPin;
}

/**
 * Vraag een nieuwe watch-PIN op bij de server en toon hem in de badge.
 * Aangeroepen door op de gele badge te tikken.
 */
async function vraagWatchPin() {
  if (_watchPinBezig) return;
  const badge = document.getElementById('ronde-watch-pin');
  if (!badge || !store.huidigeBruiker?.uid) return;

  _watchPinBezig = true;
  const vorigeTekst = badge.textContent;
  badge.textContent = '⌚ …';
  try {
    const res = await _maakWatchPinFn({ isTest: IS_TEST });
    const pin = res?.data?.pin;
    const geldig = (res?.data?.verlooptOver || 900) * 1000;
    if (!pin) throw new Error('geen PIN ontvangen');

    _watchPinVerlooptOp = Date.now() + geldig;
    badge.dataset.pin = pin;
    renderWatchPin();
    // v5.5.1: erbij zetten voor welke omgeving deze code geldt. De codes worden
    // per database bewaard, dus een code uit de testomgeving werkt niet op de
    // gewone watch-pagina en andersom. Dat verschil was nergens zichtbaar.
    const waar = IS_TEST ? ' — LET OP: alleen voor de test-watch' : '';
    toast(`PIN ${pin} — ${Math.round(geldig / 60000)} minuten geldig, eenmalig bruikbaar${waar}`);
  } catch (e) {
    console.error('watch-PIN aanvragen mislukt:', e);
    badge.textContent = vorigeTekst;
    // v5.5.1: de reden meesturen. "Probeer het opnieuw" hielp niemand verder
    // als de oorzaak was dat de server geen inlogtokens mag maken of dat je
    // niet meer ingelogd bent — dan helpt opnieuw proberen namelijk niets.
    const reden = e?.message || e?.code || '';
    toast(reden ? `PIN aanvragen mislukt: ${reden}` : 'PIN aanvragen mislukt — probeer het opnieuw');
  } finally {
    _watchPinBezig = false;
  }
}

export { scoreVakInvoer, matchScoreTekst, matchWinnaarUitScores, zetAmerikaaanjePositie, zetHighlowWinnaar, toonEindstandKeuze, renderRonde, renderScorecard, updateScore, toggleScorecard, getHcpSlagenOpHole, berekenMatchStand, renderMatchOverview, editPartijHcp, openUitslagModal, setWinnaar, skipMatchup, bevestigUitslag, sluitUitslagEnGaNaarLadder, showLadderChanges, annuleerEigenPartij, verwijderActievePartij, ruimPartijLokaalOp, wachtOpScoreOpslag, vraagWatchPin };
// v3.0.2
