// ============================================================
//  kaartcontrole.js — v6.15.0
// ------------------------------------------------------------
//  Het oordeel over een vakje als meer mensen dezelfde score invullen, en de
//  regel boven de kaart. Letterlijk verhuisd uit js/toernooi.js (waar het
//  sinds v5.11.0 / v6.0.2 de toernooikaart beoordeelt), zodat de ladder
//  dezelfde regel gebruikt. Sierk, 8 dec 2026: "Die functionaliteit zit toch
//  ook al in de toernooi module. Ga nu niet iets anders bedenken?"
//  Wijzig je hier iets, dan wijzig je het voor toernooi én ladder.
// ============================================================

// Het oordeel over ÉÉN hole. Dit is de enige plek waar wordt bepaald welke
// score telt en welke kleur erbij hoort; scorekaart, onderlinge stand,
// ranglijst, dag afsluiten en de meekijkpagina leunen er allemaal op.
//
//   zwart   vastgesteld door de wedstrijdleiding, OF minstens twee getallen
//           en die zijn allemaal gelijk
//   oranje  er staat nog maar één getal
//   rood    er staan verschillende getallen
//   leeg    nog niemand
//
// `markerWaarde` is één getal (zo rekenen de oudere tests) of een LIJST: de
// kaarten van de medespelers (v6.0.2). Twee medespelers die hetzelfde getal
// hebben staan tellen ook als gecontroleerd — twee paar ogen, dezelfde score.
//
// ⚠ v5.36.0: 'oranje' is alleen nog een NAAM. Op het scherm is dat vakje zwart
// met een stippellijn — zie index.html. Die score telt gewoon mee; de
// stippellijn zegt niet meer dan "de ander moet dit nog bevestigen".
//
// `vast` betekent: de wedstrijdleiding heeft het laatste woord gesproken.
// Speler en medespeler kunnen die hole dan niet meer wijzigen — anders kan een
// gecontroleerde score weer opengetrokken worden.
export function scoreOordeel(spelerWaarde, markerWaarde, beheerWaarde) {
  const leeg = (v) => v === null || v === undefined || v === '';
  const sp = leeg(spelerWaarde) ? null : Number(spelerWaarde);
  const flight = (Array.isArray(markerWaarde) ? markerWaarde : [markerWaarde])
    .filter(v => !leeg(v)).map(Number);
  const mk = flight.length > 0 ? flight[0] : null;
  const bh = leeg(beheerWaarde) ? null : Number(beheerWaarde);

  if (bh !== null) {
    return { kleur: 'zwart', vast: true, tel: bh, speler: bh, marker: bh, beheer: bh };
  }
  // Wat meetelt zolang er niets is vastgesteld: het getal van de speler zelf.
  // Heeft alleen de flight ingevuld, dan het eerste getal van de flight.
  const tel = sp !== null ? sp : mk;
  const alle = (sp !== null ? [sp] : []).concat(flight);
  let kleur = 'leeg';
  if (alle.length >= 2) kleur = alle.every(v => v === alle[0]) ? 'zwart' : 'rood';
  else if (alle.length === 1) kleur = 'oranje';

  return { kleur, vast: false, tel, speler: sp, marker: mk, beheer: null };
}

// Vat een scorekaart samen voor de waarschuwingsregel erboven. `kleuren` is
// een lijst van { holeNr, kleur }. Die regel staat bij speler, medespeler EN
// wedstrijdleiding — een rood vakje halverwege een kaart van 18 holes zie je
// op een telefoon anders niet.
export function kaartOordeel(kleuren) {
  const rood        = (kleuren || []).filter(k => k.kleur === 'rood');
  const verschillen = rood.map(k => k.holeNr);
  const wachtend    = (kleuren || []).filter(k => k.kleur === 'oranje').map(k => k.holeNr);
  const delen = [];
  // ⚠ v5.43.1 — BIJ WIE. Sierk, 25 september 2026: "er is nog een hole met alle
  // scores hetzelfde en toch rood." De regel noemde alleen het HOLENUMMER, en
  // sinds v5.43.0 kijkt hij naar ÉLKE kolom van de flight in plaats van naar
  // twee. "Hole 7" kon dus over de kaart van een medespeler gaan, terwijl op je
  // eigen regel bij hole 7 niets aan de hand was — een waarschuwing die je niet
  // kunt terugvinden is een vals alarm, en dan is de hele controle waardeloos.
  // Nu staat de naam erbij. Zonder naam (oudere aanroepen, en de tests die de
  // rekenregel los nameten) blijft de tekst zoals hij was.
  const noem = (k) => k.wie ? `hole ${k.holeNr} bij ${k.wie}` : `hole ${k.holeNr}`;
  if (rood.length === 1) {
    delen.push(`1 verschil (${noem(rood[0])})`);
  } else if (rood.length > 1) {
    delen.push(rood.some(k => k.wie)
      ? `${rood.length} verschillen (${rood.map(noem).join(', ')})`
      : `${rood.length} verschillen (holes ${verschillen.join(', ')})`);
  }
  if (wachtend.length > 0) {
    delen.push(wachtend.length === 1
      ? '1 hole wacht op bevestiging'
      : `${wachtend.length} holes wachten op bevestiging`);
  }
  return { verschillen, wachtend, tekst: delen.join(' · ') };
}

// De regel boven de kaart. Is er niets aan de hand, dan valt hij weg.
export function waarschuwingStijl(oordeel) {
  if (!oordeel.tekst) return 'display:none';
  const rood = oordeel.verschillen.length > 0;
  return 'display:block;margin:6px 12px;padding:8px 10px;border-radius:8px;font-size:12px;'
       + (rood ? 'background:#fdecea;color:#c0392b;font-weight:600;'
               : 'background:var(--gold-pale);color:var(--gold);');
}

// ============================================================
//  v6.15.0 — DE LADDERPARTIJ GEBRUIKT DEZELFDE KAARTCONTROLE
// ------------------------------------------------------------
//  Elke invuller heeft in de ladder zijn eigen kaart (`kaarten[invuller]`,
//  per speler). Per vakje gaat het oordeel via scoreOordeel(), net als op de
//  toernooikaart: wat de speler zelf intikte, tegen wat de anderen intikten.
//  Besluit Sierk (8 dec 2026, "1b"): in de ladder alleen rood bij een
//  verschil; geen stippellijn als er nog maar één getal staat.
//  `kaarten` = { spelerUid: { invullerUid: [per hole] } }.
//  `telt`    = { spelerUid: [per hole] } — het getal dat telt (`holes`, wie
//  het laatst intikte). Dat gaat als extra getal mee in de vergelijking: een
//  telefoon met een oude app-versie schrijft alleen dat, zonder eigen kaart,
//  en ook dan moet een afwijkend getal rood worden. Bij nieuwe versies is het
//  altijd gelijk aan een van de kaarten, dus het geeft geen vals alarm.
//  Geeft de vakjes met een verschil: [{ uid, holeIdx }].
// ============================================================
export function ladderVerschillen(kaarten, telt, spelerUids, aantalHoles) {
  const uit = [];
  for (const uid of spelerUids || []) {
    const perInvuller = (kaarten || {})[uid] || {};
    const anderen = Object.keys(perInvuller).filter(w => w !== uid).sort();
    for (let h = 0; h < aantalHoles; h++) {
      const eigen = (perInvuller[uid] || [])[h];
      const flight = anderen.map(w => (perInvuller[w] || [])[h]);
      flight.push(((telt || {})[uid] || [])[h]);
      if (scoreOordeel(eigen, flight, null).kleur === 'rood') uit.push({ uid, holeIdx: h });
    }
  }
  return uit;
}
