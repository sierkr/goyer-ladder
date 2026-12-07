// ============================================================
//  app.js — Entry point v3.0.0
// ============================================================
import { initApp, uitloggen, loginSubmit, loginMetGoogle, autoAdvance,
  openWachtwoordVergeten, sluitResetWrap, stuurResetEmail,
  openWachtwoordWijzigen, wijzigWachtwoord, toonLoginFout,
  genereerInviteLink, kopieerInviteLink, registreerSpeler,
  laadInviteStatus, registreerNotificatieToken,
  wisselLadder, toonLaadOverlay, checkInviteLink,
  slaEersteLoginOp, herlaadNaResume, controleerVerbinding,
  zetKijkAlsSpeler, toast, markeerOpstartNaUpdate } from './auth.js';

import { showPage } from './nav.js';
import { renderLadder, toggleLadderKaart } from './ladder.js';
import { initPartijForm, addPlayerSlot, voegGastSpelerToeAanPartij, removeSlot, onBaanSelect, onSpeltypeChange,
  startPartij, zoekPartijSpeler, selecteerPartijSpelerEl,
  sluitSpelerLijst, slaAangepasteBaanOp, verwijderAangepasteBaan,
  refreshPlayerSlotOptions, slaPartijFormulierOp, scanScorekaartFoto,
  onHcpOptieChange, bewerkPartijInstellingen, annuleerPartijBewerken } from './partij.js';
import { renderRonde, renderScorecard, updateScore, toggleScorecard,
  openUitslagModal, bevestigUitslag, setWinnaar, skipMatchup,
  editPartijHcp, sluitUitslagEnGaNaarLadder, showLadderChanges,
  zetAmerikaaanjePositie, zetHighlowWinnaar, toonEindstandKeuze,
  annuleerEigenPartij, verwijderActievePartij , vraagWatchPin } from './ronde.js';
import { renderUitslagen, openScorekaartDetail, bevestigBeheerUitslag , draaiUitslagTerug } from './uitslagen.js';
import { renderAdmin, renderAdminSpelersEnAccounts, openAddPlayer,
  toggleHandmatigToevoegen, voegAccountToeAlsSpeler, saveNewPlayer,
  openEditPlayer, saveEditPlayer, removePlayer, renderProfiel,
  slaProfielHcpOp, kiesWeergave, renderAdminUsers, openEditUser, saveEditUser,
  openAddUser, saveNewUser, removeUser, verschuifRank, resetData,
  closeModal, kopieerCredentials,
  vraagResetWachtwoord,
  toggleWachtwoordBeheer, slaInitieelWachtwoordOp,
  renderUiStijlKaart, kiesUiStijl } from './admin.js';
import { renderArchief, openArchiefDetail, openNieuwSeizoenModal,
  bevestigNieuwSeizoen, tekenSeizoenVoorbeeld, tekenSeizoenGevolg, stuurUitdaging, reageerUitdaging,
  verwijderUitdaging, openToernooiDetail, toonUitdagingBadge,
  verwijderOudeUitslagen, verwijderArchiefSeizoen } from './archief.js';
import { renderToernooi, herlaadToernooien, selecteerToernooi, gaNaarToernooiOverzicht,
  initToernooiSetup, zoekToernooiSpeler, selecteerToernooiSpeler,
  sluitToernooiSpelerLijst, verwijderToernooiSpelerSelectie,
  voegGastspelerToe, toggleTSpeler, toggleHolesCustom,
  openFlightIndeling, openFlightIndelingDag, slaFlightIndelingDagOp,
  voegFlightToe, wijzigFlightStarttijd,
  wijzigFlightStarthole, verwijderFlight, wijzigFlightNaam,
  wijzigFlightHcp, verplaatsSpelerFlight, startToernooi,
  toggleToernooiMatrix, openToernooiSpelersBeheer,
  zoekToernooiSpelerModal, selecteerToernooiSpelerModal,
  sluitToernooiSpelerModal, voegBestaandeSpelerToeAanToernooi,
  voegGastspelerToeAanToernooi, verwijderToernooiSpelerNieuw,
  openVerwijderToernooiSpeler,
  refreshToernooiScorekaart, selecteerFlightTab,
  updateTScoreAndAdvance, updateTScore, editToernooiHcp,
  toggleTScorecard, openToernooiAfsluiten, bevestigToernooiAfsluiten,
  annuleerToernooi, kiesTRankingLadder,
  selecteerDag, selecteerSpelersTab, openNieuweDagModal, voegDagToe, sluitDagAf, renderDagBlokken,
  voegTeamToe, hernoemTeam, verwijderTeam, zetSpelerTeam, zetTeamTelling, zetTeamBesteN } from './toernooi.js';
import { openLadderInstellingen, slaLadderInstellingenOp, bevestigInstellingen, instellingenTerug,
  openNieuweLadderModal, maakNieuweLadder, verschuifLadder,
  verwijderLadder, openLadderSpelersModal, slaLadderSpelersOp, openLadderBeheren,
  renderAdminLadders, openSnapshotsModal, slaSnapshotOp,
  herstelSnapshot , draaiActiviteitNu, maakSnapshotNu, bevestigSnapshotHerstel, snapshotTerugNaarLijst } from './beheer.js';
import { renderKnockoutLadderKaart, openKnockoutIndeling,
  renderKnockoutIndelingModal, bevestigKnockoutIndeling,
  verwerkKnockoutVoortgang, verwerkKnockoutUitslag,
  slaKnockoutWinnaarOp, nieuwKnockoutSeizoen,
  toggleAdminKaart, koDragStart, koDragOver, koDrop, koDragEnd,
  koTouchStart, koTouchMove, koTouchEnd, verschuifKoSpeler } from './knockout.js';

// ─── Window exports ───────────────────────────────────────────
window.showPage = showPage;
window.autoAdvance = autoAdvance;
window.wisselLadder = wisselLadder;
window.uitloggen = uitloggen;
window.loginSubmit = loginSubmit;
window.loginMetGoogle = loginMetGoogle;
window.openWachtwoordVergeten = openWachtwoordVergeten;
window.sluitResetWrap = sluitResetWrap;
window.stuurResetEmail = stuurResetEmail;
window.openWachtwoordWijzigen = openWachtwoordWijzigen;
window.wijzigWachtwoord = wijzigWachtwoord;
window.registreerSpeler = registreerSpeler;
window.genereerInviteLink = genereerInviteLink;
window.kopieerInviteLink = kopieerInviteLink;
window.laadInviteStatus = laadInviteStatus;
window.toggleLadderKaart = toggleLadderKaart;
window.addPlayerSlot = addPlayerSlot;
window.voegGastSpelerToeAanPartij = voegGastSpelerToeAanPartij;
window.removeSlot = removeSlot;
window.onBaanSelect = onBaanSelect;
window.onSpeltypeChange = onSpeltypeChange;
// v5.8.0: handicapkeuzes en het aanpassen van een lopende partij
window.onHcpOptieChange = onHcpOptieChange;
window.bewerkPartijInstellingen = bewerkPartijInstellingen;
window.annuleerPartijBewerken = annuleerPartijBewerken;
window.startPartij = startPartij;
window.zoekPartijSpeler = zoekPartijSpeler;
window.selecteerPartijSpelerEl = selecteerPartijSpelerEl;
window.sluitSpelerLijst = sluitSpelerLijst;
window.slaAangepasteBaanOp = slaAangepasteBaanOp;
window.scanScorekaartFoto = scanScorekaartFoto;
window.verwijderAangepasteBaan = verwijderAangepasteBaan;
window.refreshPlayerSlotOptions = refreshPlayerSlotOptions;

// ⚠ v5.44.0 — WAT ER MIS WAS. Hier stond de knop "Nu updaten" uit de updatebalk
// met de hele handeling in het `onclick` zelf:
//   onclick="(function(){try{slaPartijFormulierOp()}catch(e){}…reload()…})()"
// Een `onclick` draait in de GLOBALE ruimte, niet in die van deze module. En
// `slaPartijFormulierOp` stond — als enige van de namen die uit HTML worden
// aangeroepen — niet op `window`. Dat is dus een fout op een niet-bestaande
// naam, en de lege `catch` slikte hem op: de pagina herlaadde gewoon en een open
// partijformulier was weg. Gemeten op 25 september 2026 in de browser:
// `typeof window.slaPartijFormulierOp` was `undefined`, terwijl `startPartij`
// en `scanScorekaartFoto` er wél stonden.
//
// Twee dingen daartegen: de handeling heeft nu één naam die op window staat, en
// er wordt gemeld als het bewaren mislukt. Een lege `catch` maakt van een fout
// een stilte, en dan vindt niemand hem ooit.
// (`slaPartijFormulierOp` vangt zijn eigen fouten al af en meldt ze zelf; deze
// opvang is er voor het onverwachte.)
window.updateNuEnHerlaad = function updateNuEnHerlaad() {
  try { slaPartijFormulierOp(); }
  catch (e) { console.error('[update] partijformulier bewaren mislukt:', e); }
  setTimeout(() => location.reload(), 200);
};

// v5.47.0: "Bekijk als gewone speler" aan of uit (knop in Beheer, en "Terug
// naar beheerder" in de gele balk). Uitleg bij KIJK_SLEUTEL in js/auth.js.
// Omschakelen gaat via opnieuw laden: dan bouwt de app elk scherm op zoals bij
// een speler die inlogt, in plaats van dat tientallen plekken los bijgewerkt
// moeten worden. Herladen loopt via "Nu updaten", zodat een half ingevuld
// partijformulier bewaard blijft.
window.kijkAlsSpeler = function kijkAlsSpeler(aan) {
  if (!zetKijkAlsSpeler(aan)) {
    toast('Omschakelen lukt niet op dit toestel — de stand kan hier niet bewaard worden.', 9000);
    return;
  }
  window.updateNuEnHerlaad();
};
window.updateScore = updateScore;
window.toggleScorecard = toggleScorecard;
window.openUitslagModal = openUitslagModal;
window.bevestigUitslag = bevestigUitslag;
window.setWinnaar = setWinnaar;
window.skipMatchup = skipMatchup;
window.editPartijHcp = editPartijHcp;
window.sluitUitslagEnGaNaarLadder = sluitUitslagEnGaNaarLadder;
window.showLadderChanges = showLadderChanges;
window.zetAmerikaaanjePositie = zetAmerikaaanjePositie; // v5.7.0
window.zetHighlowWinnaar = zetHighlowWinnaar;             // v5.7.0
window.toonEindstandKeuze = toonEindstandKeuze;           // v5.7.2
window.openAddPlayer = openAddPlayer;
window.toggleHandmatigToevoegen = toggleHandmatigToevoegen;
window.voegAccountToeAlsSpeler = voegAccountToeAlsSpeler;
window.saveNewPlayer = saveNewPlayer;
window.kopieerCredentials = kopieerCredentials;
window.vraagResetWachtwoord = vraagResetWachtwoord;
window.toggleWachtwoordBeheer = toggleWachtwoordBeheer;
window.slaInitieelWachtwoordOp = slaInitieelWachtwoordOp;
window.kiesUiStijl = kiesUiStijl;
// v5.18.0: de vijf bulk-import functies stonden hier. Weg; zie js/admin.js.
window.slaEersteLoginOp = slaEersteLoginOp;
window.openEditPlayer = openEditPlayer;
window.saveEditPlayer = saveEditPlayer;
window.removePlayer = removePlayer;
window.slaProfielHcpOp = slaProfielHcpOp;
window.kiesWeergave = kiesWeergave; // v5.6.0
window.openEditUser = openEditUser;
window.saveEditUser = saveEditUser;
window.openAddUser = openAddUser;
window.saveNewUser = saveNewUser;
window.removeUser = removeUser;
window.verschuifRank = verschuifRank;
window.resetData = resetData;
window.closeModal = closeModal;
window.openNieuwSeizoenModal = openNieuwSeizoenModal;
window.bevestigNieuwSeizoen = bevestigNieuwSeizoen;
window.tekenSeizoenVoorbeeld = tekenSeizoenVoorbeeld;   // v6.5.0
window.tekenSeizoenGevolg = tekenSeizoenGevolg;         // v6.5.0
window.verwijderArchiefSeizoen = verwijderArchiefSeizoen;
window.openArchiefDetail = openArchiefDetail;
window.openToernooiDetail = openToernooiDetail;
window.stuurUitdaging = stuurUitdaging;
window.reageerUitdaging = reageerUitdaging;
window.verwijderUitdaging = verwijderUitdaging;
window.selecteerToernooi = selecteerToernooi;
window.zoekToernooiSpeler = zoekToernooiSpeler;
window.selecteerToernooiSpeler = selecteerToernooiSpeler;
window.sluitToernooiSpelerLijst = sluitToernooiSpelerLijst;
window.verwijderToernooiSpelerSelectie = verwijderToernooiSpelerSelectie;
window.voegGastspelerToe = voegGastspelerToe;
window.toggleTSpeler = toggleTSpeler;
window.toggleHolesCustom = toggleHolesCustom;
window.openFlightIndeling = openFlightIndeling;
window.voegFlightToe = voegFlightToe;
window.wijzigFlightStarttijd = wijzigFlightStarttijd;
window.wijzigFlightStarthole = wijzigFlightStarthole;
window.verwijderFlight = verwijderFlight;
window.wijzigFlightNaam = wijzigFlightNaam;
window.wijzigFlightHcp = wijzigFlightHcp;
window.verplaatsSpelerFlight = verplaatsSpelerFlight;
window.startToernooi = startToernooi;
window.toggleToernooiMatrix = toggleToernooiMatrix;
window.openToernooiSpelersBeheer = openToernooiSpelersBeheer;
window.zoekToernooiSpelerModal = zoekToernooiSpelerModal;
window.selecteerToernooiSpelerModal = selecteerToernooiSpelerModal;
window.sluitToernooiSpelerModal = sluitToernooiSpelerModal;
window.voegBestaandeSpelerToeAanToernooi = voegBestaandeSpelerToeAanToernooi;
window.voegGastspelerToeAanToernooi = voegGastspelerToeAanToernooi;
window.verwijderToernooiSpelerNieuw = verwijderToernooiSpelerNieuw;
window.openVerwijderToernooiSpeler = openVerwijderToernooiSpeler;
window.refreshToernooiScorekaart = refreshToernooiScorekaart;
window.selecteerFlightTab = selecteerFlightTab;
window.updateTScoreAndAdvance = updateTScoreAndAdvance;
window.updateTScore = updateTScore;
window.editToernooiHcp = editToernooiHcp;
window.toggleTScorecard = toggleTScorecard;
window.openToernooiAfsluiten = openToernooiAfsluiten;
window.bevestigToernooiAfsluiten = bevestigToernooiAfsluiten;
window.annuleerToernooi = annuleerToernooi;
window.gaNaarToernooiOverzicht = gaNaarToernooiOverzicht;
window.selecteerDag = selecteerDag;
// v5.42.0 — teams in een toernooi
window.voegTeamToe = voegTeamToe;
window.hernoemTeam = hernoemTeam;
window.verwijderTeam = verwijderTeam;
window.zetSpelerTeam = zetSpelerTeam;
window.zetTeamTelling = zetTeamTelling;
window.zetTeamBesteN = zetTeamBesteN;
window.selecteerSpelersTab = selecteerSpelersTab;   // v5.17.0: tabblad Spelers
window.openNieuweDagModal = openNieuweDagModal;
window.voegDagToe = voegDagToe;
window.sluitDagAf = sluitDagAf;
window.renderDagBlokken = renderDagBlokken;
window.openFlightIndelingDag = openFlightIndelingDag;
window.slaFlightIndelingDagOp = slaFlightIndelingDagOp;
window.openLadderInstellingen = openLadderInstellingen;
window.slaLadderInstellingenOp = slaLadderInstellingenOp;
window.bevestigInstellingen = bevestigInstellingen;   // v6.6.0
window.instellingenTerug = instellingenTerug;         // v6.6.0
window.openNieuweLadderModal = openNieuweLadderModal;
window.maakNieuweLadder = maakNieuweLadder;
window.verschuifLadder = verschuifLadder;
window.verwijderLadder = verwijderLadder;
window.openLadderSpelersModal = openLadderSpelersModal;
window.openLadderBeheren = openLadderBeheren;   // v6.5.1
window.slaLadderSpelersOp = slaLadderSpelersOp;
window.renderAdminLadders = renderAdminLadders;
window.openSnapshotsModal = openSnapshotsModal;
window.slaSnapshotOp = slaSnapshotOp;
window.herstelSnapshot = herstelSnapshot;
window.bevestigSnapshotHerstel = bevestigSnapshotHerstel;   // v6.5.7
window.snapshotTerugNaarLijst = snapshotTerugNaarLijst;     // v6.5.7
// v5.1.0: activiteitscorrectie handmatig draaien (coordinator/beheerder).
window.draaiActiviteitNu = draaiActiviteitNu;
// v5.2.0: handmatig een snapshot maken (coordinator/beheerder).
window.maakSnapshotNu = maakSnapshotNu;
window.renderKnockoutLadderKaart = renderKnockoutLadderKaart;
window.koDragStart = koDragStart;
window.koDragOver = koDragOver;
window.koDrop = koDrop;
window.koDragEnd = koDragEnd;
window.koTouchStart = koTouchStart;
window.koTouchMove = koTouchMove;
window.koTouchEnd = koTouchEnd;
window.verschuifKoSpeler = verschuifKoSpeler;
window.openKnockoutIndeling = openKnockoutIndeling;
window.bevestigKnockoutIndeling = bevestigKnockoutIndeling;
window.verwerkKnockoutVoortgang = verwerkKnockoutVoortgang;
window.verwerkKnockoutUitslag = verwerkKnockoutUitslag;
window.slaKnockoutWinnaarOp = slaKnockoutWinnaarOp;
window.nieuwKnockoutSeizoen = nieuwKnockoutSeizoen;
window.toggleAdminKaart = toggleAdminKaart;

// ─── Versienummer — direct zetten zodat zichtbaar is dat app.js laadt ────────
// v3.0.0-11.3: TEST-suffix als app draait onder /test/ (maakt productie vs test zichtbaar)
document.addEventListener('DOMContentLoaded', () => {
  const VERSION = 'v6.11.0';
  const IS_TEST = location.pathname.includes('/test/');
  const label = VERSION + (IS_TEST ? ' TEST' : '');
  const badge = document.getElementById('versie-badge');
  if (badge) {
    badge.textContent = label;
    badge.style.display = '';
    if (IS_TEST) {
      // Maak badge opvallend in test (rood-oranje achtergrond)
      badge.style.background = '#ff6b35';
      badge.style.color = 'white';
      badge.style.padding = '2px 6px';
      badge.style.borderRadius = '4px';
      badge.style.fontWeight = '600';
    }
  }
  document.querySelectorAll('.login-versie').forEach(el => {
    el.textContent = label;
    if (IS_TEST) {
      el.style.color = '#c2410c'; // v5.28.0: was #ff6b35 — 2,84 : 1 op wit
      el.style.fontWeight = '600';
    }
  });
});

window.openScorekaartDetail = openScorekaartDetail;
// v5.0.0 (punt 2): coordinator kan een uitslag terugdraaien.
window.draaiUitslagTerug = draaiUitslagTerug;
// v5.0.0 (punt 1): watch-PIN wordt op verzoek server-side gemaakt.
window.vraagWatchPin = vraagWatchPin;
window.bevestigBeheerUitslag = bevestigBeheerUitslag;

window.annuleerEigenPartij = annuleerEigenPartij;
window.verwijderActievePartij = verwijderActievePartij;


window.kiesTRankingLadder = kiesTRankingLadder;

// ─── Versie-check & auto-update ──────────────────────────────
// v3.0.0-11.33: Vergelijk periodiek de ingebakken versie met version.json op de server.
// v3.0.0-11.107: GEEN hard reload meer bij versie-mismatch.
// In plaats daarvan een niet-storende banner met "Update beschikbaar" knop.
// Zo wordt scoring nooit onderbroken door een automatische reload.
(function initVersieCheck() {
  const LOKALE_VERSIE = 'v6.11.0';
  let _versieCheckBezig = false;
  let _updateBannerZichtbaar = false;

  function toonUpdateBanner(nieuweVersie) {
    if (_updateBannerZichtbaar) return;
    _updateBannerZichtbaar = true;

    const banner = document.createElement('div');
    banner.id = 'update-banner';
    banner.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:9999;' +
      'background:#2d6a4f;color:white;padding:10px 16px;display:flex;' +
      'align-items:center;justify-content:space-between;gap:10px;' +
      'font-family:"DM Sans",sans-serif;font-size:13px;box-shadow:0 -2px 8px rgba(0,0,0,0.15)';

    banner.innerHTML = `
      <span>🔄 Update beschikbaar: ${LOKALE_VERSIE} → ${nieuweVersie}</span>
      <div style="display:flex;gap:6px">
        <button onclick="document.getElementById('update-banner').remove();window._updateBannerGesloten=true"
          style="padding:6px 12px;border-radius:6px;border:1.5px solid rgba(255,255,255,0.5);background:transparent;color:white;cursor:pointer;font-family:inherit;font-size:12px">
          Later
        </button>
        <button onclick="updateNuEnHerlaad()"
          style="padding:6px 12px;border-radius:6px;border:none;background:white;color:#2d6a4f;cursor:pointer;font-weight:700;font-family:inherit;font-size:12px">
          Nu updaten
        </button>
      </div>`;

    document.body.appendChild(banner);
  }

  async function checkVersie() {
    if (_versieCheckBezig || _updateBannerZichtbaar) return;
    // Als gebruiker banner heeft weggeklikt, niet opnieuw tonen in deze sessie
    if (window._updateBannerGesloten) return;
    _versieCheckBezig = true;
    try {
      const resp = await fetch('./version.json', { cache: 'no-store' });
      if (!resp.ok) return;
      const data = await resp.json();
      const serverVersie = data && data.version ? String(data.version).trim() : null;
      if (!serverVersie || serverVersie === LOKALE_VERSIE) return;

      console.log(`[versieCheck] update gevonden: ${LOKALE_VERSIE} → ${serverVersie}`);
      toonUpdateBanner(serverVersie);
    } catch(e) {
      // Offline of netwerk fout — stil falen
    } finally {
      _versieCheckBezig = false;
    }
  }

  // a) Check 10s na app-start (geeft Firestore tijd om te laden)
  setTimeout(checkVersie, 10000);

  // b) Check elke 5 minuten
  setInterval(checkVersie, 5 * 60 * 1000);

  // c) Check zodra app vanuit achtergrond terugkomt (tab focus / PWA resume)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      // v5.41.3: eerst kijken of de databaseverbinding nog leeft. Is hij dicht,
      // dan mislukt alles wat hierna komt tóch, en herstelt controleerVerbinding
      // de app zelf — dan hoeft de speler niet eerst ergens op te drukken om
      // erachter te komen dat het stuk is. Dit kost geen enkele leesactie.
      Promise.resolve(controleerVerbinding('terugkomen uit de achtergrond'))
        .then(levend => { if (!levend) return; })
        .catch(() => {});
      checkVersie();
      // v3.0.6: forceer een verse read + her-render van de actieve pagina zodat
      // scores die via de watch zijn ingevuld terwijl de telefoon in de
      // achtergrond stond, meteen zichtbaar zijn (niet wachten op de trage
      // herverbinding van de Firestore-listener op iOS).
      Promise.resolve(herlaadNaResume()).catch(e =>
        console.warn('resume-refresh mislukt:', e));
    }
  });

  // d) Check na SW_ACTIVATED bericht van nieuwe service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data && event.data.type === 'SW_ACTIVATED') {
        console.log('[versieCheck] SW_ACTIVATED ontvangen, check versie...');
        // v5.48.0: er werd net een nieuwe versie actief — deze start is dus de
        // eerste na een update (of na de installatie). Die opstarttijd blijft
        // apart bewaard voor de regel onderaan Beheer.
        try { markeerOpstartNaUpdate(); } catch (_) { /* meten mag nooit storen */ }
        checkVersie();
      }
    });
  }
})();

// ─── Start ────────────────────────────────────────────────────
try {
  initApp();
} catch(e) {
  console.error('initApp mislukt:', e);
}

// ============================================================
//  v6.0.1 — DE LINK ONDER EEN QR-CODE DOORSTUREN
// ------------------------------------------------------------
//  Sierk, 14 oktober 2026: "De QR codes zouden kopieerbaar worden om met
//  whatsapp te versturen … Graag toevoegen." Twee vensters hebben een link
//  onder de code: de flight-QR van een ronde en de QR van een toernooi.
//
//  ⚠ In de link van een ronde zit de sleutel van die ronde. Wie het bericht
//  heeft, kan de ronde in tot de partij verwerkt is — net als wie de QR ziet.
//  Op Sierks eigen verzoek (OPENSTAAND, wensenlijst 13 oktober 2026).
// ============================================================
const QR_LINK = {
  ronde:    { vak: 'ronde-qr-adres', tekst: 'Doe mee in onze ronde: open deze link en kies je naam.' },
  toernooi: { vak: 'qr-code-adres',  tekst: 'Doe mee aan het toernooi: open deze link, kies je naam en tik de pincode.' },
};
function _qrLink(soort) {
  const def = QR_LINK[soort];
  const url = (document.getElementById(def?.vak)?.textContent || '').trim();
  if (!/^https?:\/\//.test(url)) { toast('Er is nog geen link — wacht tot de code er staat'); return null; }
  return { url, tekst: def.tekst };
}
window.kopieerQrLink = async function (soort) {
  const l = _qrLink(soort); if (!l) return;
  try {
    await navigator.clipboard.writeText(l.url);
    toast('Link gekopieerd — plak hem in WhatsApp ✓');
  } catch (_) {
    // Geen klembord (oudere browser, of geen toestemming): de link laten zien,
    // zodat hij met de hand te kopiëren is.
    prompt('Kopieer deze link:', l.url);
  }
};
window.deelQrLink = async function (soort) {
  const l = _qrLink(soort); if (!l) return;
  try { await navigator.share({ text: l.tekst, url: l.url }); }
  catch (e) { if (e?.name !== 'AbortError') window.whatsappQrLink(soort); }
};
window.whatsappQrLink = function (soort) {
  const l = _qrLink(soort); if (!l) return;
  window.open('https://wa.me/?text=' + encodeURIComponent(`${l.tekst}\n${l.url}`), '_blank', 'noopener');
};
// "Delen" alleen tonen waar de telefoon een deelmenu heeft.
if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
  document.querySelectorAll('.qr-deel-knop').forEach(k => { k.style.display = ''; });
}

// v5.35.0: de HELP-tab heeft twee handleidingen — Partij & Ronde en Toernooi.
// Eén venster dat van bron wisselt, zodat er geen tweede scherm bijkomt.
window.kiesHandleiding = function (welke) {
  const frame = document.getElementById('help-frame');
  if (!frame) return;
  frame.src = welke === 'toernooi' ? 'handleiding-toernooi.html' : 'handleiding-partij-ronde.html';
  const aan = document.getElementById('help-knop-' + welke);
  const uit = document.getElementById('help-knop-' + (welke === 'toernooi' ? 'partij' : 'toernooi'));
  if (aan) { aan.classList.remove('btn-ghost'); }
  if (uit) { uit.classList.add('btn-ghost'); }
};
