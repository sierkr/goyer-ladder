// ============================================================
//  scores.js — scores per speler in een eigen document (v5.0.0, punt 4)
// ============================================================
//
//  WAT ER MIS WAS (t/m v4.2.0)
//  Alle scores van alle lopende partijen stonden in één array
//  (`ladders/{id}.actievePartijen[]`) in het ladderdocument. Firestore
//  behandelt een array als één ondeelbare waarde: je kunt er niet met een
//  veldpad in prikken. Elke toetsaanslag in de scorekaart schreef dus de
//  COMPLETE array van de hele ladder terug via slaActievePartijenOp().
//
//  Gevolgen:
//   - Twee flights die tegelijk op dezelfde ladder speelden overschreven
//     elkaars holes: wie het laatst opsloeg, won.
//   - Het horloge deed hetzelfde met een fire-and-forget PATCH op datzelfde
//     veld, dus horloge en telefoon van dezelfde speler konden elkaar wissen.
//   - Iedereen met dat scherm open downloadde het complete ladderdocument
//     opnieuw bij elke toetsaanslag van elke speler.
//
//  HOE HET NU WERKT
//    ladders/{ladderId}/partijen/{partijId}              -> metadata
//    ladders/{ladderId}/partijen/{partijId}/scores/{uid} -> { holes: {"0":4,...} }
//
//  Elke speler heeft een eigen scoredocument en er wordt per hole één veld
//  geschreven (`holes.7`). Twee spelers kunnen elkaar structureel niet meer
//  overschrijven, en als jij op het horloge de kaart van je flightgenoot
//  bijhoudt terwijl hij zelf een andere hole invult, worden die samengevoegd
//  in plaats van dat er één verdwijnt.
//
//  SINDS v6.7.0 (route stap 1b)
//  De app schrijft hier alleen nog scores (schrijfScore). Het partijblad, de
//  scorebladen bij starten en wijzigen, de lopende lijst, de uitslag, de
//  scorekaart en het opruimen doet de server (startLadderPartij,
//  wijzigLadderPartij, annuleerLadderPartij, verwerkPartijUitslag). De lopende
//  lijst in het ladderblad draagt geen bijgewerkte scores meer; die staan hier.
// ============================================================

import { db, auth, functions, httpsCallable, IS_TEST } from './config.js';
import {
  doc, collection, setDoc, getDoc, getDocs, getDocsFromServer, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ─── Refs ────────────────────────────────────────────────────
export function partijRef(ladderId, partijId) {
  return doc(db, 'ladders', ladderId, 'partijen', partijId);
}
export function scoresCol(ladderId, partijId) {
  return collection(db, 'ladders', ladderId, 'partijen', partijId, 'scores');
}
export function scoreRef(ladderId, partijId, uid) {
  return doc(db, 'ladders', ladderId, 'partijen', partijId, 'scores', uid);
}

// ─── Conversie tussen holes-map en de array-vorm die de app gebruikt ────────
// De rest van de app werkt met `p.scores[uid][holeIdx]` (array met null-gaten).
// Dat blijft zo — deze module vertaalt alleen bij lezen en schrijven, zodat
// bestaande code als berekenMatchStand() ongewijzigd blijft werken.
// v6.15.0: de kaarten per invuller als arrays.
export function kaartenNaarArrays(kaarten, lengte) {
  const uit = {};
  for (const [w, map] of Object.entries(kaarten || {})) {
    if (map && typeof map === 'object' && !Array.isArray(map)) uit[w] = holesMapNaarArray(map, lengte);
  }
  return uit;
}
// v6.15.0: wat dit toestel in een vakje laat zien — wat ik zelf intikte, en
// anders het getal dat telt. Zoals op de toernooikaart: ieder ziet zijn eigen
// getal; bij een verschil wordt het vakje rood.
export function toonWaarden(holesArr, kaartenArr, mijnUid) {
  const mijn = mijnUid ? (kaartenArr || {})[mijnUid] : null;
  return (holesArr || []).map((v, i) => {
    const e = mijn ? mijn[i] : null;
    return (e !== null && e !== undefined) ? e : v;
  });
}

export function holesMapNaarArray(map, lengte) {
  const arr = new Array(lengte).fill(null);
  for (const [k, v] of Object.entries(map || {})) {
    const i = parseInt(k, 10);
    if (Number.isInteger(i) && i >= 0 && i < lengte) {
      arr[i] = (v === undefined ? null : v);
    }
  }
  return arr;
}
export function arrayNaarHolesMap(arr) {
  const map = {};
  (arr || []).forEach((v, i) => { map[String(i)] = (v === undefined ? null : v); });
  return map;
}

// ─── Partij aanmaken ─────────────────────────────────────────
/**
 * Schrijft het partij-document plus een leeg scoredocument per speler.
 * Gasten krijgen ook een document — die tellen niet mee voor de ladder,
 * maar hun scores horen wel op de kaart.
 */
// v5.7.1: Firestore accepteert geen lijst binnen een lijst. Gebeurde dat toch,
// dan mislukte het schrijven met een melding die de verkeerde kant op wees —
// bij High-Low las je "controleer je verbinding of rechten" terwijl er niets
// mis was met de verbinding. Deze controle noemt het veld bij naam.
export function zoekGenesteLijsten(waarde, pad = '') {
  const uit = [];
  if (Array.isArray(waarde)) {
    waarde.forEach((x, i) => {
      if (Array.isArray(x)) uit.push(`${pad}[${i}]`);
      else uit.push(...zoekGenesteLijsten(x, `${pad}[${i}]`));
    });
  } else if (waarde && typeof waarde === 'object') {
    for (const k of Object.keys(waarde)) {
      uit.push(...zoekGenesteLijsten(waarde[k], pad ? `${pad}.${k}` : k));
    }
  }
  return uit;
}

// ─── Partij via de server (v6.7.0, route stap 1b) ────────────
// Starten, wijzigen en annuleren: de app stelt de partij samen, de server
// controleert en schrijft blad, scorebladen en lopende lijst in één keer.
const _startPartijFn    = httpsCallable(functions, 'startLadderPartij');
const _wijzigPartijFn   = httpsCallable(functions, 'wijzigLadderPartij');
const _annuleerPartijFn = httpsCallable(functions, 'annuleerLadderPartij');

function _zonderTijdelijk(partij) {
  // Velden die met _ beginnen zijn schermgegevens (keuzes in een venster).
  const uit = {};
  for (const [k, v] of Object.entries(partij || {})) if (!k.startsWith('_') && k !== 'scores') uit[k] = v;
  return uit;
}

export async function startPartijOpServer(ladderId, partij) {
  const genest = zoekGenesteLijsten(_zonderTijdelijk(partij));
  if (genest.length) {
    throw new Error('Partij bevat een lijst binnen een lijst (' + genest.join(', ')
      + '). Firestore accepteert dat niet.');
  }
  const res = await _startPartijFn({ ladderId, isTest: IS_TEST, partij: _zonderTijdelijk(partij) });
  return res?.data || {};
}

export async function wijzigPartijOpServer(ladderId, partij) {
  const res = await _wijzigPartijFn({ ladderId, isTest: IS_TEST, partij: _zonderTijdelijk(partij) });
  return res?.data || {};
}

export async function annuleerPartijOpServer(ladderId, partijId) {
  const res = await _annuleerPartijFn({ ladderId, isTest: IS_TEST, partijId });
  return res?.data || {};
}

// ─── Score schrijven ─────────────────────────────────────────
/**
 * Schrijft één hole van één speler. Dit is de enige plek waar een score
 * naar Firestore gaat.
 *
 * Merge op veldniveau: `holes.7` raakt alleen hole 8 van deze speler. Andere
 * holes en andere spelers blijven ongemoeid, ook als er tegelijk iemand
 * anders schrijft.
 */
export async function schrijfScore(ladderId, partijId, uid, holeIdx, waarde) {
  const w = (waarde === undefined ? null : waarde);
  const payload = {
    holes: { [String(holeIdx)]: w },
    bijgewerkt: Date.now(),
  };
  // v6.15.0: ook op de eigen kaart van wie het intikt (zoals op de
  // toernooikaart), zodat een verschil tussen twee invullers zichtbaar wordt.
  // `holes` blijft het getal dat de server leest (wie het laatst intikte).
  const mij = auth.currentUser?.uid || null;
  if (mij) payload.kaarten = { [mij]: { [String(holeIdx)]: w } };
  await setDoc(scoreRef(ladderId, partijId, uid), payload, { merge: true });
}

// v6.15.1 (B): de scorebladen van een partij zoals ze op de SERVER staan
// (niet uit de kopie op het toestel), met de eigen kaarten erbij. Voor de
// reservekopie: staat mijn getal er al, dan hoeft hij niet opnieuw. Gooit bij
// geen bereik; de aanroeper probeert het later opnieuw.
export async function leesScoreBladenVanServer(ladderId, partijId) {
  const snap = await getDocsFromServer(scoresCol(ladderId, partijId));
  const uit = {};
  snap.forEach(d => { uit[d.id] = d.data() || {}; });
  return uit;
}

// ─── Score lezen ─────────────────────────────────────────────
/**
 * Eenmalig alle scores van een partij ophalen als { uid: [.. per hole ..] }.
 * Geeft null terug als er (nog) geen scoredocumenten zijn — dan moet de
 * aanroeper terugvallen op de oude array-structuur.
 */
export async function leesScores(ladderId, partijId, aantalHoles) {
  try {
    const snap = await getDocs(scoresCol(ladderId, partijId));
    if (snap.empty) return null;
    const uit = {};
    snap.forEach(d => { uit[d.id] = holesMapNaarArray((d.data() || {}).holes, aantalHoles); });
    return uit;
  } catch (e) {
    console.warn('[scores] leesScores mislukt:', e?.code || e);
    return null;
  }
}

export async function leesPartijDocument(ladderId, partijId) {
  try {
    const snap = await getDoc(partijRef(ladderId, partijId));
    return snap.exists() ? snap.data() : null;
  } catch (e) { return null; }
}

/**
 * Live meeluisteren op de scores van één partij.
 *
 * Schrijft binnenkomende scores rechtstreeks in het meegegeven partij-object
 * (`partijObj.scores[uid][holeIdx]`), zodat alle bestaande renderfuncties en
 * berekeningen ongewijzigd blijven werken. Roept daarna `onWijziging()` aan.
 *
 * Retourneert de unsubscribe-functie.
 */
// v6.14.0 (B): `onWachtrij(bezig)` hoort of Firestore voor deze partij nog
// schrijfacties in de wachtrij heeft (hasPendingWrites), ook na een herstart.
// Daarvoor luistert hij ook naar metadata; de vergelijking hieronder zorgt dat
// `onWijziging` alleen bij echte nieuwe scores komt.
export function luisterOpScores(ladderId, partijId, partijObj, onWijziging, onWachtrij) {
  const aantalHoles = (partijObj?.holes || []).length;
  return onSnapshot(
    scoresCol(ladderId, partijId),
    { includeMetadataChanges: true },
    (snap) => {
      if (typeof onWachtrij === 'function') { try { onWachtrij(snap.metadata.hasPendingWrites === true); } catch (_) {} }
      if (!partijObj) return;
      if (!partijObj.scores) partijObj.scores = {};
      if (!partijObj.kaarten) partijObj.kaarten = {};
      if (!partijObj.telt) partijObj.telt = {};
      const mij = auth.currentUser?.uid || null;
      let gewijzigd = false;
      snap.forEach(d => {
        const data = d.data() || {};
        const holesArr = holesMapNaarArray(data.holes, aantalHoles);
        // v6.15.0: de kaarten per invuller (niet voor de extra bladen _…).
        const kaartenArr = d.id.startsWith('_') ? {} : kaartenNaarArrays(data.kaarten, aantalHoles);
        if (JSON.stringify(partijObj.kaarten[d.id] || {}) !== JSON.stringify(kaartenArr)) {
          partijObj.kaarten[d.id] = kaartenArr;
          gewijzigd = true;
        }
        if (JSON.stringify(partijObj.telt[d.id] || []) !== JSON.stringify(holesArr)) {
          partijObj.telt[d.id] = holesArr;
          gewijzigd = true;
        }
        const nieuw = d.id.startsWith('_') ? holesArr : toonWaarden(holesArr, kaartenArr, mij);
        const oud = partijObj.scores[d.id];
        if (!Array.isArray(oud) || oud.length !== nieuw.length ||
            nieuw.some((v, i) => v !== oud[i])) {
          partijObj.scores[d.id] = nieuw;
          gewijzigd = true;
        }
      });
      if (gewijzigd && typeof onWijziging === 'function') onWijziging();
    },
    (err) => console.warn('[scores] listener mislukt:', err?.code || err)
  );
}
