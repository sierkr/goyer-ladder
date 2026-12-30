// ============================================================
//  config.js — Firebase setup, Firestore refs, constanten
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, onSnapshot, setDoc, getDoc, getDocFromServer, updateDoc, deleteDoc, getDocs, addDoc,
  query, where, orderBy, connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  signOut, GoogleAuthProvider, signInWithPopup,
  sendPasswordResetEmail, updatePassword, EmailAuthProvider,
  reauthenticateWithCredential, createUserWithEmailAndPassword,
  setPersistence, indexedDBLocalPersistence, browserLocalPersistence,
  connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFunctions, httpsCallable, connectFunctionsEmulator } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js";
import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app-check.js";

// v5.4.0: draait de app lokaal (browsertests tegen de emulator)? Dan geen
// App Check en geen emulator-verbindingen in productie. De app wordt in
// productie en test altijd vanaf sierkr.github.io geserveerd, dus deze
// voorwaarde is nooit waar voor een echte gebruiker.
// v5.4.4: deze regel staat nu bovenaan, omdat de projectnaam hieronder hem
// nodig heeft. initializeApp() krijgt zijn instellingen maar één keer mee.
export const IS_EMULATOR =
  typeof location !== 'undefined' &&
  (location.hostname === 'localhost' || location.hostname === '127.0.0.1');

// v5.4.4: de projectnaam in de testopstelling.
//
// WAT ER MIS WAS: de emulator draait onder de naam `demo-goyer` en de testdata
// wordt daar weggeschreven, maar de app vroeg altijd naar
// `goyer-golf-mp-ladder`. Twee verschillende laden van dezelfde kast: inloggen
// lukte wel (de inlog-emulator bedient maar één project en let niet op de
// naam), maar de database was leeg. Vandaar "ladder/config ontbreekt" en een
// app zonder ladder in de browsertests.
//
// De `demo-`naam blijft bewust staan: die is de veiligheidsgrendel waardoor de
// emulator nooit per ongeluk bij de échte Firebase-diensten kan. Op
// sierkr.github.io is IS_EMULATOR altijd onwaar, dus voor de spelers verandert
// hier niets.
export const PROJECT_ID = IS_EMULATOR ? 'demo-goyer' : 'goyer-golf-mp-ladder';

export const firebaseConfig = {
  apiKey: "AIzaSyC6V0NOSgAtX_bDWezca-_F7gb3RANSens",
  authDomain: "goyer-golf-mp-ladder.firebaseapp.com",
  projectId: PROJECT_ID,
  storageBucket: "goyer-golf-mp-ladder.firebasestorage.app",
  messagingSenderId: "124116031878",
  appId: "1:124116031878:web:10d9b113b1afcd1dc73407"
};

// ============================================================
//  v6.0.0 — HET TOERNOOI OP EEN EIGEN ADRES: …/toernooi
// ------------------------------------------------------------
//  Sierk, 13 oktober 2026: "De toernooi mode apart. … de werking exact
//  hetzelfde … de scheiding zit in inloggen, niet hoeven te kiezen en de
//  mogelijkheid om meerdere toernooien gelijktijdig ook helemaal buiten de
//  ladder om te organiseren." Ontwerp: ONTWERP-TOERNOOI-APART.md.
//
//  Eén app, twee ingangen. `toernooi/index.html` is een kopie van index.html
//  met `<base href="../">` (gemaakt door tests/maak-toernooi-pagina.cjs; de
//  rekentest bewaakt dat de kopie gelijk loopt). Hier wordt alleen bepaald
//  langs welke ingang de app binnenkwam.
//
//  ⚠ EEN EIGEN INLOG. Ladder en toernooi staan op hetzelfde adres
//  (sierkr.github.io), en de browser bewaart een Firebase-inlog per adres +
//  app-naam. Met dezelfde naam zou wie met de toernooi-pincode binnen is, in de
//  ladder-app ook als die pincode-sessie binnenkomen. Een eigen app-naam
//  ('toernooi') geeft een eigen bewaarde inlog: twee losse inlogs op één
//  telefoon. Database, project en regels zijn dezelfde.
// ============================================================
export const IS_TOERNOOI_APP = typeof location !== 'undefined'
  && /\/toernooi\/?(index\.html)?$/.test(location.pathname);

// Het adres van de toernooipagina, eventueel van één toernooi. Werkt vanuit
// beide ingangen: in de toernooipagina is document.baseURI de hoofdmap (door
// <base href="../">), in de ladder-app ook. Op test komt er vanzelf /test/ in.
export function toernooiAdres(toernooiId) {
  const u = new URL('toernooi/', typeof document !== 'undefined' ? document.baseURI : location.href);
  if (toernooiId) u.searchParams.set('t', toernooiId);
  return u.href;
}

// v6.4.1: het adres van de ladder-app, vanuit beide ingangen (zie hierboven:
// document.baseURI is in allebei de hoofdmap). Op test komt er vanzelf /test/ in.
export function ladderAdres() {
  return new URL('./', typeof document !== 'undefined' ? document.baseURI : location.href).href;
}

export const app = IS_TOERNOOI_APP
  ? initializeApp(firebaseConfig, 'toernooi')
  : initializeApp(firebaseConfig);

// v3.0.0-11.100: App Check — reCAPTCHA v3. Beschermt Firestore/Auth tegen
// requests van buiten de echte app. Moet vóór getFirestore/getAuth gebeuren.
// Overgeslagen op localhost: reCAPTCHA kan daar geen token ophalen en zou de
// geautomatiseerde tests laten vastlopen.
export const appCheck = IS_EMULATOR ? null : initializeAppCheck(app, {
  provider: new ReCaptchaV3Provider('6LfOyhAtAAAAACKwXb70iOl_Pdrez2QQ_ktGhFSj'),
  isTokenAutoRefreshEnabled: true
});

// v3.0.0-11.103: testomgeving — als de app onder /test/ draait, gebruik de
// named Firestore database 'test' (los van productie). Auth en App Check zijn
// gedeeld (zelfde project + zelfde sierkr.github.io-domein).
export const IS_TEST = typeof location !== 'undefined' && location.pathname.includes('/test/');

// v5.0.0: Firestore offline-cache aanzetten.
//
// WAAROM DIT NODIG IS: op de baan is het bereik vaak slecht. Zonder offline-
// cache houdt de SDK schrijfacties alleen in het geheugen vast; sluit de app
// (of iOS de PWA) af, dan is de score weg. Met de persistente cache overleven
// wachtende schrijfacties het afsluiten en worden ze bij verbinding alsnog
// verstuurd.
//
// Dit kon pas veilig aan ná de omzetting naar scores-per-speler (punt 4). In
// de oude opzet schreef elke wijziging de complete actievePartijen-array van
// de hele ladder; een schrijfactie die tien minuten later alsnog binnenkwam,
// overschreef dan alles wat er intussen was gebeurd. Nu raakt zo'n uitgestelde
// schrijfactie alleen het document van één speler.
//
// persistentMultipleTabManager: nodig omdat de app in meerdere tabs of naast
// de PWA open kan staan. Valt stil terug op de geheugencache als IndexedDB
// niet beschikbaar is (privémodus, oudere browsers) — dan werkt de app als
// voorheen, alleen zonder offline-bescherming.

// ============================================================
//  v6.15.1 — FIRESTORE ZET ZICHZELF STIL OP DE IPHONE (gemeten 8 dec 2026)
// ------------------------------------------------------------
//  Sierk, op de baan, 8 dec 09:36: "Wacht op bereik — 3 scores nog niet
//  verzonden" terwijl hij 5G had; na het opnieuw openen waren ze weg.
//
//  Gemeten in de bundel van Firebase 10.12.0 (en dezelfde code in 10.14.1,
//  11.10.0, 12.19.0 en 13.4.0): bij `pagehide` zet Firestore zichzelf op
//  "Safari 14–16" voorgoed stil (enterRestrictedMode). De controle daarvoor,
//  /(?:Version|Mobile)\/1[456]/, treft ook elke huidige iPhone, want die
//  meldt altijd "Mobile/15E148". Daarna geeft elke handeling "The client has
//  already been terminated" (de melding van 21 sep 2026, zie hieronder), of
//  een schrijfactie die nooit afloopt en nergens bewaard wordt. Nagebootst in
//  de emulator met een iPhone-Safari-browser: score geweigerd en na opnieuw
//  openen weg, of "Wacht op bereik" die blijft staan.
//
//  Daarom vangt de app `pagehide` zelf op, vóór Firestore (capture, en
//  geregistreerd vóór _maakDb), en geeft hem niet door — alleen in precies het
//  geval waarin Firestore zichzelf zou stilzetten. Gaat de app echt dicht, dan
//  is de pagina toch weg; Firestore deed op de iPhone bij afsluiten al niets
//  anders dan stilzetten. Elders (Chrome, Android, Mac) verandert er niets.
//
//  Niet gemeten: wanneer iOS `pagehide` geeft terwijl de app open blijft.
//  Daarom blijft er een spoor op het toestel (onderaan Beheer).
// ============================================================
const _FIRESTORE_SAFARI_RE = /(?:Version|Mobile)\/1[456]/;
export function firestoreStoptBijPagehide(ua, appVersion) {
  const u = String(ua || ''), a = String(appVersion || '');
  const safari = u.includes('Safari') && !u.includes('Chrome');
  return safari && (_FIRESTORE_SAFARI_RE.test(a) || _FIRESTORE_SAFARI_RE.test(u));
}
export const PAGEHIDE_SLEUTEL = 'goyer_pagehide';
// v6.15.2: de reservekopie van 6.15.1 is weg (besluit Sierk 8 dec 2026, één
// bron). Wat 6.15.1 op het toestel achterliet, ruimt de app hier één keer op;
// niets leest het nog. Deze twee regels mogen weg als iedereen 6.15.2 heeft.
try { localStorage.removeItem('goyer_scorereserve'); localStorage.removeItem('goyer_scorereserve_spoor'); } catch (_) {}
try {
  if (typeof window !== 'undefined' && typeof navigator !== 'undefined' &&
      firestoreStoptBijPagehide(navigator.userAgent, navigator.appVersion)) {
    window.addEventListener('pagehide', (e) => {
      e.stopImmediatePropagation();
      try {
        const oud = JSON.parse(localStorage.getItem(PAGEHIDE_SLEUTEL) || 'null');
        localStorage.setItem(PAGEHIDE_SLEUTEL, JSON.stringify({
          ts: Date.now(), aantal: ((oud && oud.aantal) || 0) + 1, persisted: !!e.persisted,
        }));
      } catch (_) { /* privémodus: dan zonder spoor */ }
    }, true);
  }
} catch (_) { /* zonder deze bescherming werkt de app zoals tot 6.15.0 */ }

function _maakDb() {
  const instellingen = {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  };
  try {
    return IS_TEST
      ? initializeFirestore(app, instellingen, 'test')
      : initializeFirestore(app, instellingen);
  } catch (e) {
    console.warn('Firestore offline-cache niet beschikbaar, val terug op standaard:', e);
    return IS_TEST ? getFirestore(app, 'test') : getFirestore(app);
  }
}

export const db = _maakDb();
export const auth = getAuth(app);

// v5.4.0: verbind met de lokale Firebase-emulator (zie IS_EMULATOR hierboven).
if (IS_EMULATOR) {
  try {
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    console.info('[test] verbonden met de lokale Firebase-emulator');
  } catch (e) {
    console.error('[test] verbinden met de emulator mislukt:', e);
  }
}

// v3.0.6: pin de auth-persistentie expliciet op IndexedDB (robuust op iOS,
// ook als PWA op het beginscherm). Valt terug op localStorage als IndexedDB
// niet beschikbaar is (bv. privémodus). Fouten zijn niet fataal — Firebase
// gebruikt dan zijn eigen standaard-hiërarchie. Dit garandeert dat de sessie
// bewaard blijft tot de gebruiker zelf uitlogt.
setPersistence(auth, indexedDBLocalPersistence).catch(() =>
  setPersistence(auth, browserLocalPersistence).catch(() => {})
);

// ============================================================
//  v5.41.3 — DE DATABASEVERBINDING IS GESLOTEN
// ------------------------------------------------------------
//  Sierk, 21 september 2026, met een schermafdruk: "FOUT: THE CLIENT HAS
//  ALREADY BEEN TERMINATED." bij het resetten van een speler. Het lag niet aan
//  resetten — élke handeling zou die melding hebben gegeven.
//
//  ⚠ ONZE EIGEN CODE SLUIT DIE VERBINDING NERGENS. Het hele project is
//  doorzocht op `terminate` en `clearIndexedDbPersistence`: geen enkele regel.
//  Firebase sluit hem dus zelf af. In de bundel van 10.12.0 staat een
//  afsluiter op `pagehide`, met een extra harde variant voor Safari op een
//  telefoon — maar Sierk was op dat moment onafgebroken in de app bezig, dus
//  DE AANLEIDING IS NIET VASTGESTELD. Schrijf hier geen verklaring op die niet
//  gemeten is; er staan er al twee foute in de geschiedenis van deze avond.
//
//  Daarom herkent de app de TOESTAND in plaats van de oorzaak: waar deze fout
//  ook opduikt, hij leidt tot hetzelfde herstel. Zie herstelVerbinding() in
//  js/auth.js.
//
//  v6.15.1 (8 dec 2026): de oorzaak is gevonden en gemeten — de `pagehide`-
//  afsluiter voor Safari 14–16 gaat ook op elke huidige iPhone af. Zie het
//  blok vóór _maakDb(). Dit is de enige weg naar deze melding naast
//  terminate(), en die roept de app nergens aan (gelezen in 6.15.0).
// ============================================================
export function isVerbindingGesloten(e) {
  if (!e) return false;
  const tekst = typeof e === 'string' ? e : String(e.message || '');
  // v6.19.2: ook de crash van Firestore zelf. Gemeten 22 dec 2026: komt het
  // bereik terug, dan valt hij soms om met "INTERNAL ASSERTION FAILED:
  // Unexpected state" (10.12.0 t/m 13.5.1) en verstuurt daarna niets meer.
  return /already been terminated|INTERNAL ASSERTION FAILED/i.test(tekst);
}

export const googleProvider = new GoogleAuthProvider();

// v3.0.0-11.2: Cloud Functions in europe-west1 voor reset-wachtwoord
export const functions = getFunctions(app, 'europe-west1');
if (IS_EMULATOR) {
  try { connectFunctionsEmulator(functions, '127.0.0.1', 5001); }
  catch (e) { console.error('[test] functions-emulator koppelen mislukt:', e); }
}
export { httpsCallable };
// Firestore refs
export const STATE_DOC = doc(db, 'ladder', 'state'); // legacy — voor migratie
export const USERS_DOC = doc(db, 'ladder', 'users');

// ⚠ v5.44.0: hier stonden een `getUsers()` en een `saveUsers()` die
// `_usersCache` gebruikten — een naam die in dit bestand niet bestaat. Ze werden
// nergens aangeroepen en niet geëxporteerd (js/auth.js heeft zijn eigen versies,
// en die worden overal gebruikt), dus er ging vandaag niets mis. Maar wie ze ooit
// zou gaan gebruiken kreeg meteen een fout. Weggehaald in plaats van
// gerepareerd: twee versies van hetzelfde naast elkaar is de echte valstrik.
// Gevonden met een linter op 25 september 2026.
export const SPELERS_DOC = null; // v3.0.0-9c: legacy ladder/spelers is verwijderd, export behouden als null voor compat
export const BANEN_DOC = doc(db, 'ladder', 'banen');
export const ARCHIEF_DOC = doc(db, 'ladder', 'archief');
export const UITDAGINGEN_DOC = doc(db, 'ladder', 'uitdagingen');
export const TOERNOOI_DOC = doc(db, 'ladder', 'toernooi'); // legacy
export const TOERNOOIEN_COL = collection(db, 'toernooien');
export const UITSLAGEN_COL = collection(db, 'uitslagen');
export const INVITE_DOC = doc(db, 'ladder', 'invite');
export const SNAPSHOTS_COL = collection(db, 'snapshots');
export const LADDERS_COL = collection(db, 'ladders');

// Ingelogde gebruiker (alleen in geheugen, niet in Firestore)
export let huidigeBruiker = null; // { gebruikersnaam, rol }

// ============================================================
//  DATA
// ============================================================

// v3.0.0-11.34: BANEN_DB verwijderd — alle banen komen uit Firestore (ladder/banen).
// v6.13.0 (route stap 4c): BANEN_DB_MIGRATIE (de vijf vaste banen voor de
// eenmalige omzetting) is weg; ze staan op live in ladder/banen (reservekopie
// 6 dec 2026).

export const DEFAULT_STATE = {
  spelers: [],
  actievePartijen: [],
  uitslagen: []
};

// ============================================================
//  MP LADDER ACCOUNT CONSTANTS — v3.0.0-11
// ============================================================
// Alle nieuwe spelers krijgen auto-gegenereerd email en wachtwoord.
// Bij eerste login worden ze verplicht om hcp en wachtwoord te kiezen.
export const EMAIL_SUFFIX = '@MPladder.stb';
export const DEFAULT_HCP  = 10;

// v3.0.0-11.62: ladder/config — bron van waarheid voor het initiële wachtwoord.
// Geen fallback — als het document of veld ontbreekt gooit de functie een fout.
export const CONFIG_DOC = doc(db, 'ladder', 'config');

/**
 * Laad het initiële wachtwoord uit Firestore (ladder/config).
 * Schrijft het resultaat naar store.initieelWachtwoord.
 * Gooit een Error als het document ontbreekt, het veld leeg is, of de read mislukt.
 */
export async function laadInitieelWachtwoord(storeRef) {
  const snap = await getDoc(CONFIG_DOC);
  if (!snap.exists()) {
    throw new Error('ladder/config ontbreekt in Firestore — stel initieelWachtwoord in via het beheerscherm');
  }
  const w = snap.data().initieelWachtwoord;
  if (typeof w !== 'string' || w.length === 0) {
    throw new Error('initieelWachtwoord is leeg in ladder/config — stel het in via het beheerscherm');
  }
  storeRef.initieelWachtwoord = w;
}

// v4.1.0: ladder/config — veld uiStijl bepaalt de globale weergavestijl.
// Anders dan laadInitieelWachtwoord() gooit dit GEEN fout als het veld of
// document ontbreekt: valt dan gewoon stil terug op 'club' (huidige stijl).
// Zo blijft de app werken ook als deze functionaliteit nooit is ingesteld.
export async function laadUiStijl(storeRef) {
  try {
    const snap = await getDoc(CONFIG_DOC);
    const waarde = snap.exists() ? snap.data().uiStijl : null;
    // v5.6.0: de standaard voor de club is nu Helder (matchcheck). Alleen een
    // uitdrukkelijke 'club' in ladder/config levert nog de klassieke stijl.
    // v5.27.0: 'papier' is er als derde stijl bijgekomen.
    storeRef.uiStijl = normaliseerClubStijl(waarde);
  } catch(e) {
    console.warn('laadUiStijl mislukt, val terug op de standaardstijl:', e);
    storeRef.uiStijl = 'matchcheck';
  }
}

// ============================================================
//  v5.4.5 — BANEN LADEN, met onderscheid server / eigen kopie
// ============================================================
//  HET PROBLEEM DAT DIT OPLOST
//
//  Sinds v5.0.0 houdt de app een kopie van de database op het toestel bij,
//  zodat scores bij slecht bereik op de baan niet verloren gaan. Daar zit een
//  valkuil in: vraagt de app een document op dat niet in die kopie zit terwijl
//  de server onbereikbaar is, dan komt er GEEN foutmelding terug maar het
//  antwoord "dit document bestaat niet".
//
//  De app geloofde dat. Eén hapering bij het opstarten was genoeg om de
//  banenlijst leeg te laten, en omdat de lijst maar één keer werd opgehaald
//  bleef dat zo tot de app volledig opnieuw startte. Dat is precies de klacht
//  uit de praktijk: een leeg uitklapmenu bij het aanmaken van een partij,
//  terwijl alle banen gewoon in Firestore stonden.
//
//  Firestore vertelt zelf of een antwoord van de server komt of uit de eigen
//  kopie (snap.metadata.fromCache). Daar keek de app nooit naar. Nu wel: een
//  lege lijst uit de eigen kopie wordt niet geloofd.
//
//  Geeft terug: { gelukt, uitEigenKopie, lijst }
//   - gelukt=false betekent "ik weet het niet", niet "er zijn geen banen".
//     De aanroeper laat de bestaande lijst dan met rust en probeert later weer.
// ============================================================
export async function laadBanen(storeRef, { vanServer = false } = {}) {
  let snap;
  try {
    snap = vanServer ? await getDocFromServer(BANEN_DOC) : await getDoc(BANEN_DOC);
  } catch(e) {
    console.warn('[banen] ophalen mislukt:', e.code || e.message);
    return { gelukt: false, uitEigenKopie: false, lijst: null };
  }

  const uitEigenKopie = snap.metadata?.fromCache === true;
  const lijst = snap.exists() ? (snap.data().lijst || []) : [];

  if (lijst.length === 0 && uitEigenKopie) {
    console.warn('[banen] lege lijst uit de eigen kopie — niet vertrouwd, ' +
      'de server is kennelijk niet bereikbaar');
    return { gelukt: false, uitEigenKopie: true, lijst: null };
  }

  storeRef.aangepasteBanen = lijst;
  return { gelukt: true, uitEigenKopie, lijst };
}

// ============================================================
//  v5.6.0 — WEERGAVE PER SPELER
// ============================================================
//  De stijl was tot nu toe één instelling voor de hele club, door de beheerder
//  gezet. Nu kiest elke speler zelf, op zijn eigen apparaat.
//
//  Bewust in de opslag van het toestel en niet in Firestore: een speler mag
//  volgens de beveiligingsregels alleen zijn handicap op zijn eigen document
//  wijzigen. Dit in de database zetten zou een regelwijziging plus een deploy
//  vragen voor iets wat in de praktijk toch per apparaat is — je kiest op je
//  telefoon iets anders dan op een groot scherm.
//
//  Drie standen:
//    'standaard'  -> volg wat de beheerder voor de club heeft ingesteld
//    'matchcheck' -> Helder
//    'club'       -> Klassiek
//
//  Die eerste stand is er met opzet. Zonder hem kon een speler die eenmaal had
//  gekozen nooit meer terug, en bereikte een latere wijziging van de club hem
//  nooit meer.
// ============================================================
//  v5.27.0: 'papier' erbij — de derde stand. Eén lijst, zodat een vierde stijl
//  later op één plek wordt toegevoegd in plaats van op vier.
const STIJLEN = ['club', 'matchcheck', 'papier'];

// ============================================================
//  WELKE CLUBSTIJL IS DIT?  (v5.34.1)
// ------------------------------------------------------------
//  Zet een opgeslagen waarde om naar een geldige clubstijl, met terugval op
//  Helder als er onzin of niets staat.
//
//  ⚠ WAT ER MIS WAS. Deze regel stond op TWEE plekken. In laadUiStijl()
//  hieronder klopte hij, maar de meeluisteraar op ladder/config in js/auth.js
//  had zijn eigen versie uit v5.6.0:
//
//      const nieuweStijl = (snap.data().uiStijl === 'club') ? 'club' : 'matchcheck';
//
//  Die kende maar twee stijlen. Toen Papier er in v5.27.0 bij kwam werd deze
//  lijst bijgewerkt en die regel niet. Gevolg: je koos Papier in Beheer, het
//  werd opgeslagen, de meeluisteraar zag de wijziging, vertaalde 'papier' naar
//  'matchcheck' en zette het scherm terug op Helder. Elke keer opnieuw — en ook
//  bij het opstarten, want een meeluisteraar vuurt meteen met de huidige
//  inhoud. Sierk, 16 september 2026: "in beheer springt het UI continu terug
//  naar helder."
//
//  Nu één bron. Komt er ooit een vierde stijl, dan werkt hij overal tegelijk.
export function normaliseerClubStijl(waarde) {
  return STIJLEN.includes(waarde) ? waarde : 'matchcheck';
}

const WEERGAVE_SLEUTEL = 'goyer-weergave';

export function leesEigenWeergave() {
  try {
    const w = localStorage.getItem(WEERGAVE_SLEUTEL);
    return STIJLEN.includes(w) ? w : 'standaard';
  } catch (e) { return 'standaard'; }
}

export function bewaarEigenWeergave(waarde) {
  try {
    if (STIJLEN.includes(waarde)) {
      localStorage.setItem(WEERGAVE_SLEUTEL, waarde);
    } else {
      localStorage.removeItem(WEERGAVE_SLEUTEL);
    }
  } catch (e) { /* opslag niet beschikbaar — dan geldt deze sessie de clubstijl */ }
}

/**
 * De stijl die nu getoond moet worden: de eigen keuze als die er is, anders
 * die van de club.
 */
export function effectieveStijl(clubStijl) {
  const eigen = leesEigenWeergave();
  if (eigen !== 'standaard') return eigen;
  return STIJLEN.includes(clubStijl) ? clubStijl : 'matchcheck';
}

// ============================================================
//  v5.33.0 — UITKLAPMENU'S IN HOOFDLETTERS
// ------------------------------------------------------------
//  De stijlregel `text-transform: uppercase` werkt hier niet overal. Op de
//  Mint-browser klopt het, maar zodra een iPhone de keuzelijst openklapt
//  tekent het toestel die zelf en negeert het de opmaak. Sierk zag dat: "niet
//  alle dropdowns zijn aangepast op hoofdletters".
//
//  Daarom zetten we de tekst van elke optie zelf om. Het origineel gaat in
//  data-goyer-origineel, zodat Helder en Klassiek hun gewone tekst terugkrijgen.
//
//  ⚠ Dit raakt alleen wat je ZIET. De waarde (`option.value`) blijft
//  ongemoeid, dus er verandert niets aan wat er opgeslagen of vergeleken wordt.
// ============================================================
function zetOptiesOm(hoofdletters) {
  let aantal = 0;
  document.querySelectorAll('option').forEach(o => {
    if (hoofdletters) {
      if (o.dataset.goyerOrigineel === undefined) o.dataset.goyerOrigineel = o.textContent;
      const om = o.dataset.goyerOrigineel.toUpperCase();
      if (o.textContent !== om) { o.textContent = om; aantal++; }
    } else if (o.dataset.goyerOrigineel !== undefined) {
      if (o.textContent !== o.dataset.goyerOrigineel) o.textContent = o.dataset.goyerOrigineel;
      delete o.dataset.goyerOrigineel;
      aantal++;
    }
  });
  return aantal;
}

//  Lijsten worden onderweg opnieuw opgebouwd (spelers, ladders, banen). Zonder
//  waarnemer staat zo'n verse lijst weer in gewone letters.
//
//  ⚠ Twee valkuilen die hier met opzet zijn afgedekt:
//   1. Het omzetten verandert zelf de DOM en zou de waarnemer opnieuw kunnen
//      wekken. Daarom schrijven we alleen als de tekst écht anders is; de
//      tweede ronde verandert niets en daar stopt het.
//   2. Bij elke wijziging alles nalopen is duur. Daarom wachten we tot het
//      volgende tekenmoment en doen we het één keer.
let _optieWaarnemer = null;
let _omzettingGepland = false;

function houdOptiesBij(aan) {
  if (aan) {
    if (_optieWaarnemer || !document.body) return;
    _optieWaarnemer = new MutationObserver(lijst => {
      const raaktOpties = lijst.some(m =>
        [...m.addedNodes].some(n => n.nodeType === 1 &&
          (n.tagName === 'OPTION' || n.tagName === 'SELECT' || n.querySelector?.('option'))));
      if (!raaktOpties || _omzettingGepland) return;
      _omzettingGepland = true;
      requestAnimationFrame(() => { _omzettingGepland = false; zetOptiesOm(true); });
    });
    _optieWaarnemer.observe(document.body, { childList: true, subtree: true });
  } else if (_optieWaarnemer) {
    _optieWaarnemer.disconnect();
    _optieWaarnemer = null;
  }
}

/**
 * Past de gegeven UI-stijl toe op de pagina door het data-theme attribuut op
 * <html> te zetten. De bijbehorende CSS (in index.html, [data-theme="matchcheck"])
 * verandert alleen kleuren/typografie/randen — nooit de HTML-structuur.
 */
export function pasUiStijlToe(waarde) {
  const stijl = STIJLEN.includes(waarde) ? waarde : 'club';
  if (stijl === 'club') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', stijl);
  }
  // v5.33.0: de uitklapmenu's kunnen niet met opmaak alleen — zie hierboven.
  const hoofdletters = (stijl === 'papier');
  zetOptiesOm(hoofdletters);
  houdOptiesBij(hoofdletters);
}

/**
 * Genereer emailadres uit voornaam + achternaam.
 * Spaties weg, lowercase, gescheiden door punt.
 * "Jan" + "de Vries" → "jan.devries@MPladder.stb"
 * "Jean-Pierre" + "van der Berg" → "jean-pierre.vanderberg@MPladder.stb"
 */
export function genereerEmail(voornaam, achternaam) {
  const clean = (s) => (s || '').toLowerCase().replace(/\s+/g, '');
  return `${clean(voornaam)}.${clean(achternaam)}${EMAIL_SUFFIX}`;
}

/**
 * Extract het 'login'-deel uit een email (voor @), alleen voor @MPladder.stb emails.
 * Voor weergave in admin-UI: "jan.devries" i.p.v. volledige email.
 * Bij externe emails (legacy accounts) returnt hij gewoon het volledige adres.
 */
export function loginNaamVan(email) {
  if (!email) return '';
  if (email.toLowerCase().endsWith(EMAIL_SUFFIX.toLowerCase())) {
    return email.slice(0, -EMAIL_SUFFIX.length);
  }
  return email;
}

// ============================================================
//  SECURITY HELPERS — v3.0.0-10 fase 10
// ============================================================

/**
 * Escape HTML special characters voor veilige injectie in innerHTML.
 * Gebruik rond ELKE user-input (spelersnamen, email, baan-namen, notities).
 * Voorbeeld: `<div>${esc(s.naam)}</div>`
 */
// ============================================================
//  v6.5.4 — VASTE NAMENRIJ: WAAR DE BALK EINDIGT, EN WEL OF GEEN SCHUIFVAK
// ------------------------------------------------------------
//  Zie de opmaak bij `.vaste-kop` in index.html. Twee dingen die alleen met
//  code kunnen:
//   - --vast-boven: de onderkant van de vaste balk + tabbladen, zodat de
//     namenrij er precies onder blijft staan (ook met de inkeping van een
//     iPhone, en op de toernooipagina met minder tabbladen);
//   - het zijwaarts schuiven rond de tabel alleen aan als de tabel breder is
//     dan het vak. Een schuifvak houdt het vastzetten tegen; past de tabel,
//     dan is het niet nodig. Is hij te breed, dan blijft het schuiven zoals
//     het was en staat de rij níet vast (uitzondering D in het plan).
//  Opnieuw bekeken als de tabel of het scherm van maat verandert
//  (ResizeObserver), want een ingeklapte kaart heeft bij het tekenen nog
//  geen breedte.
// ============================================================
//
//  v6.23.0 — MET HET TOETSENBORD OPEN (Sierk, 30 dec 2026, foto's van zijn
//  iPhone). iOS maakt de pagina dan niet kleiner maar schuift het beeld erover
//  omhoog: de balk, de tabbladen en de namenrij, alles wat vaststaat, verdween
//  boven de rand. `visualViewport.offsetTop` zegt hoeveel. De namenrij gaat mee
//  naar de bovenkant van wat je nog ziet; balk en tabbladen blijven weg, zodat
//  er zo veel mogelijk holes te zien zijn. Niet bij vergroten met twee vingers.
// ============================================================
export function vasteKopTop(navOnder, verschoven, inkeping, schaal) {
  if (!(verschoven > 0) || schaal > 1.01) return navOnder;
  return Math.max(navOnder, verschoven + inkeping);
}

let _volgtBeeld = false;
function _volgBeeld() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (_volgtBeeld || !vv) return;
  _volgtBeeld = true;
  let wacht = false;
  const bij = () => {
    if (wacht) return;
    wacht = true;
    requestAnimationFrame(() => { wacht = false; _zetVastBoven(); });
  };
  vv.addEventListener('scroll', bij);
  vv.addEventListener('resize', bij);
}

function _zetVastBoven() {
  if (typeof document === 'undefined') return;
  const nav = document.querySelector('nav');
  const kop = document.querySelector('header');
  let px = kop ? kop.offsetHeight : 0;
  if (nav && nav.offsetHeight > 0) {
    const top = parseFloat(getComputedStyle(nav).top);
    px = (Number.isFinite(top) ? top : px) + nav.offsetHeight;
  }
  const vv = window.visualViewport;
  if (vv) px = vasteKopTop(px, vv.offsetTop, kop ? parseFloat(getComputedStyle(kop).paddingTop) || 0 : 0, vv.scale);
  document.documentElement.style.setProperty('--vast-boven', Math.round(px) + 'px');
}

function _werkSchuifvakBij(tabel) {
  const kaart = tabel.closest('.card');
  if (!kaart) return;
  for (let el = tabel.parentElement; el && el !== kaart; el = el.parentElement) {
    // Eenmalig onthouden welke vakken een schuifvak WAREN (overflow-x:auto in
    // de opmaak); daarna staat het misschien al op visible.
    if (el.dataset.vasteKopSchuif === undefined) {
      el.dataset.vasteKopSchuif = getComputedStyle(el).overflowX === 'auto' ? '1' : '0';
    }
    if (el.dataset.vasteKopSchuif !== '1') continue;
    el.style.overflowX = tabel.scrollWidth <= el.clientWidth + 1 ? 'visible' : 'auto';
  }
}

// Eén maatwachter voor alles. ⚠ De toernooikaart wordt bij elke ingevulde
// score opnieuw getekend (nieuwe tabel); een wachter per tabel zou er over een
// ronde honderden laten meelopen. Daarom volgt deze ene wachter alleen
// tabellen die nog in beeld zijn, en laat hij losgemaakte tabellen los.
let _maatwachter = null;
const _gevolgd = new Set();
function _volgMaat(el) {
  if (typeof ResizeObserver !== 'function' || !el) return;
  if (!_maatwachter) {
    _maatwachter = new ResizeObserver(regels => {
      _zetVastBoven();
      for (const r of regels) {
        if (r.target.tagName === 'TABLE' && r.target.isConnected) _werkSchuifvakBij(r.target);
      }
    });
  }
  for (const oud of [..._gevolgd]) {
    if (!oud.isConnected) { _maatwachter.unobserve(oud); _gevolgd.delete(oud); }
  }
  if (!_gevolgd.has(el)) { _maatwachter.observe(el); _gevolgd.add(el); }
}

// ============================================================
//  v6.14.0 (evaluatie 7 dec 2026, A) — WAT TE DOEN NA HET INTIKKEN
// ------------------------------------------------------------
//  Gemeten op 6.13.3: "10" intikken gaf 1 in het eigen vakje en 0 in dat van
//  de tegenstander, want na elk eerste cijfer sprong de app door. Nu:
//   - 'niets'  het vakje is leeg;
//   - 'leeg'   geen geldige score (0, iets anders dan cijfers, meer dan twee
//              cijfers): vakje leegmaken, niets opslaan;
//   - 'wacht'  een 1: misschien komt er een tweede cijfer (10–19); een 1 kan
//              ook (hole-in-one), dus na een korte pauze toch door;
//   - 'door'   2–9 of twee cijfers: opslaan en naar het volgende vakje.
//  Puur, zodat de rekentest hem kan nalopen; het rondescherm en de
//  toernooikaart gebruiken allebei deze ene.
// ============================================================
export function scoreInvoerStap(tekst) {
  const t = String(tekst ?? '').trim();
  if (t === '') return 'niets';
  if (!/^[0-9]{1,2}$/.test(t) || t.startsWith('0')) return 'leeg';
  if (t === '1') return 'wacht';
  return 'door';
}
export const SCORE_WACHT_MS = 1000;

// v6.13.1: het in- en uitklappen van de kaarten in Beheer en het toernooi.
// Stond tot nu (toevallig) in js/knockout.js; dat bestand is weg (route
// stap 4c, besluit Sierk 7 dec 2026). Ongewijzigd verhuisd.
export function toggleAdminKaart(header) {
  header.classList.toggle('ingeklapt');
  const collapse = header.nextElementSibling;
  if (collapse) collapse.classList.toggle('ingeklapt');
}

export function zetVasteKop(tabel) {
  if (!tabel || typeof document === 'undefined') return;
  _zetVastBoven();
  _volgBeeld();
  _werkSchuifvakBij(tabel);
  _volgMaat(document.querySelector('header'));
  _volgMaat(document.querySelector('nav'));
  _volgMaat(tabel);
}

export function esc(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escape voor gebruik binnen een JS-string-literal in een inline HTML attribute,
 * bijv. onclick="foo('${escAttr(naam)}')". Dekt zowel HTML- als JS-escapes.
 */
export function escAttr(str) {
  return esc(String(str ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}
