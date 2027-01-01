// ============================================================
//  Goyer Golf MP Ladder — Cloud Functions
//  v5.1.1 — watch leest juiste database, PIN blijft geldig bij storing,
//  runtime Node.js 22
// ============================================================
//  Deployen vanuit de root folder van je project:
//    firebase deploy --only functions
//
//  Anthropic API key instellen (eenmalig):
//    firebase functions:secrets:set ANTHROPIC_API_KEY
// ============================================================

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
// v6.4.0: firebase-admin 14 kent de oude schrijfwijze (admin.auth(),
// admin.app()) niet meer; alles gaat via de losse ingangen. En een fout
// heeft geen e.errorInfo meer: de foutcode staat in e.code (dat werkte ook
// al in 12 en 13). Met e.errorInfo.code gaf "account al weg" in
// verwijderWeesAccount een interne fout (gemeten in de emulator).
const { initializeApp, getApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const crypto = require('crypto');
// v5.40.0: de QR-code van een ronde wordt HIER getekend, niet in de app. Zo
// komt er geen code van buiten in de browser terecht, en hoeft de app niets te
// kunnen wat ze nu niet al kan.
const QRCode = require('qrcode');

initializeApp();

const anthropicKey = defineSecret('ANTHROPIC_API_KEY');
// v6.19.0: 'bottoken|chatnummer' van de bot van het avondbericht; sinds v6.21.0
// een eigen bot (goyer-ladder/telegram-bot-instellen.sh)
// (telegram-instellen.sh in de app-map zet hem).
const telegramSleutel = defineSecret('LADDER_TELEGRAM');

// ============================================================
//  WATCH-LOGIN — v5.0.0  (vervangt de onveilige PIN-opzet)
// ------------------------------------------------------------
//  WAT ER MIS WAS (t/m v4.2.0):
//  ladder/watchPins stond in firestore.rules op `allow read: if true` en
//  bevatte per PIN een Firebase *refreshToken*. Een refreshToken is geen
//  tijdelijk sleuteltje maar een permanente loper: daarmee maak je onbeperkt
//  nieuwe idTokens aan. Omdat het project-ID gewoon in de broncode staat, kon
//  iedereen ter wereld dat document met één ongeauthenticeerde HTTP-request
//  ophalen en inloggen als elke speler die ooit het rondescherm had geopend.
//
//  HOE HET NU WERKT:
//   1. De app roept `maakWatchPin` aan (ingelogd). De server genereert een
//      6-cijferige PIN, slaat alleen een SHA-256 hash daarvan op, en geeft de
//      PIN één keer terug voor weergave in de gele badge.
//   2. Het horloge roept `wisselWatchPin` aan met die PIN. De server
//      controleert hash, geldigheid en eenmalig gebruik, markeert de PIN als
//      verbruikt en geeft een *custom token* terug.
//   3. Het horloge wisselt dat custom token zelf om bij Google voor een
//      idToken + refreshToken. Die tokens staan dus alleen op het horloge,
//      nooit in Firestore.
//
//  ladder/watchPins is in firestore.rules volledig dichtgezet (read én write
//  op false) — alleen deze functies komen er nog bij via de Admin SDK.
// ============================================================

const WATCH_PIN_TTL_MS   = 15 * 60 * 1000; // PIN 15 minuten geldig
const WATCH_MAX_FOUT     = 20;             // max mislukte pogingen per venster
const WATCH_FOUT_VENSTER = 10 * 60 * 1000; // venster voor de foutteller

function hashPin(pin) {
  return crypto.createHash('sha256').update(String(pin), 'utf8').digest('hex');
}

// ============================================================
//  v5.38.0 — EEN PINCODE-SESSIE MAG GEEN SERVERFUNCTIE AANROEPEN
// ------------------------------------------------------------
//  Wie via de toernooi-pincode binnenkwam draagt de stempel `viaPin`. Zo
//  iemand heeft zijn eigen wachtwoord niet gebruikt en hoort dus alleen aan
//  het toernooi te komen. firestore.rules houdt hem weg bij de ladder; deze
//  wacht doet hetzelfde voor de serverfuncties, want die werken met de Admin
//  SDK en gaan dwars door die regels heen.
//
//  Nagemeten op 19 september 2026: het toernooi roept zelf geen enkele van
//  deze functies aan (alle scores gaan rechtstreeks naar Firestore). De wacht
//  kan dus overal staan zonder iets in de weg te zitten. `wisselToernooiPin`
//  en `wisselWatchPin` zijn de uitzonderingen — dat ZIJN de inlogfuncties.
// ============================================================
// v5.40.0: hetzelfde voor wie met een ronde-QR binnenkwam. Zo'n sessie hoort
// alleen scores in zijn eigen partij te schrijven — niet de uitslag indienen,
// niet de ladder aanraken. Nagemeten: de ronde zelf roept geen enkele
// serverfunctie aan, dus deze wacht zit niemand in de weg.
function weigerRondeSessie(request) {
  if (request?.auth?.token?.viaRonde) {
    throw new HttpsError('permission-denied',
      'Je bent met de QR-code van een ronde binnengekomen. Daarmee kun je alleen '
      + 'de scores van die ronde bijhouden.');
  }
}

function weigerPinSessie(request) {
  if (request?.auth?.token?.viaPin === true) {
    throw new HttpsError('permission-denied',
      'Je bent ingelogd met de toernooi-pincode. Daarmee kun je alleen het '
      + 'toernooi bijhouden. Log in met je eigen wachtwoord voor de rest.');
  }
}

// Cryptografisch veilige 6-cijferige PIN (100000..999999).
function genereerPin() {
  return String(100000 + (crypto.randomInt(0, 900000)));
}

/**
 * Genereer een nieuwe watch-PIN voor de ingelogde speler.
 * Oude/verlopen PIN's van dezelfde speler worden opgeruimd.
 *
 * Input:  { isTest?: boolean }
 * Output: { pin: "123456", verlooptOver: 900 }  (seconden)
 */
exports.maakWatchPin = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');

    const isTest = data?.isTest === true;
    const fs = fsVoor(isTest);
    const ref = fs.collection('ladder').doc('watchPins');

    const pin = genereerPin();
    const hash = hashPin(pin);
    const nu = Date.now();

    await fs.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const bestaand = snap.exists ? (snap.data() || {}) : {};
      const schoon = {};
      // Behoud alleen nog-geldige PIN's van ANDERE spelers. Verlopen PIN's en
      // eerdere PIN's van deze speler vallen af (één actieve PIN per speler).
      for (const [k, v] of Object.entries(bestaand)) {
        if (!v || typeof v !== 'object') continue;
        if (v.uid === auth.uid) continue;
        if (!(v.expires > nu)) continue;
        schoon[k] = v;
      }
      schoon[hash] = { uid: auth.uid, expires: nu + WATCH_PIN_TTL_MS, gebruikt: false, gemaakt: nu };
      tx.set(ref, schoon);
    });

    return { pin, verlooptOver: Math.floor(WATCH_PIN_TTL_MS / 1000) };
  }
);

/**
 * Wissel een watch-PIN om voor een custom token. Bewust NIET
 * authenticatie-plichtig: dit ís de login van het horloge.
 *
 * Beveiliging: 1.000.000 mogelijke PIN's, 15 minuten geldig, eenmalig
 * bruikbaar, plus een globale foutteller die na WATCH_MAX_FOUT mislukte
 * pogingen binnen WATCH_FOUT_VENSTER alles tijdelijk blokkeert.
 *
 * Input:  { pin: "123456", isTest?: boolean }
 * Output: { customToken, uid, naam }
 */
exports.wisselWatchPin = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const data = request.data || {};
    const pin = String(data.pin ?? '').trim();
    const isTest = data.isTest === true;

    if (!/^\d{6}$/.test(pin)) {
      throw new HttpsError('invalid-argument', 'PIN moet uit 6 cijfers bestaan.');
    }

    const fs = fsVoor(isTest);
    const pinRef  = fs.collection('ladder').doc('watchPins');
    const foutRef = fs.collection('ladder').doc('watchPinPogingen');
    const hash = hashPin(pin);
    const nu = Date.now();

    // Transactie: foutteller checken/bijwerken én PIN verbruiken in één keer,
    // zodat twee gelijktijdige pogingen dezelfde PIN niet allebei kunnen gebruiken.
    // v6.19.2: de fout komt ná de transactie; erin gegooid draaide hij ook de
    // teller terug, en telde die dus nooit.
    const uitkomst = await fs.runTransaction(async (tx) => {
      const [foutSnap, pinSnap] = await Promise.all([tx.get(foutRef), tx.get(pinRef)]);

      const fout = foutSnap.exists ? (foutSnap.data() || {}) : {};
      const vensterStart = typeof fout.venster === 'number' ? fout.venster : 0;
      const binnenVenster = (nu - vensterStart) < WATCH_FOUT_VENSTER;
      const fouten = binnenVenster ? (fout.fouten || 0) : 0;
      if (fouten >= WATCH_MAX_FOUT) return { dicht: true };

      const pins = pinSnap.exists ? (pinSnap.data() || {}) : {};
      const sessie = pins[hash];
      const geldig = sessie && sessie.gebruikt !== true && sessie.expires > nu;

      if (!geldig) {
        tx.set(foutRef, {
          fouten: fouten + 1,
          venster: binnenVenster ? vensterStart : nu,
        });
        return {};
      }

      // v5.1.1: de PIN wordt hier NIET meer verbruikt. Alleen de foutteller
      // resetten. Zie de toelichting onder deze transactie.
      tx.set(foutRef, { fouten: 0, venster: nu });
      return { uid: sessie.uid };
    });
    if (uitkomst.dicht) throw new HttpsError('resource-exhausted', 'Te veel mislukte pogingen. Probeer het over 10 minuten opnieuw.');
    if (!uitkomst.uid) throw new HttpsError('permission-denied', 'Ongeldige of verlopen PIN.');
    const uid = uitkomst.uid;

    // ────────────────────────────────────────────────────────
    //  v5.1.1: eerst het token maken, dan pas de PIN verbruiken.
    //
    //  In v5.0.0 gebeurde dat andersom: de PIN werd in de transactie
    //  afgeschreven en pas daarna werd het token aangemaakt. Ging dat mis —
    //  bijvoorbeeld omdat het serviceaccount het recht
    //  'iam.serviceAccounts.signBlob' miste — dan was de PIN weg terwijl de
    //  gebruiker niets had. Elke storing kostte dus een PIN, en die moest
    //  handmatig opnieuw worden aangevraagd.
    //
    //  Nu: mislukt het token, dan blijft de PIN geldig en kan hij het gewoon
    //  nog een keer proberen. Pas als er echt een token is, wordt de PIN
    //  onbruikbaar gemaakt.
    // ────────────────────────────────────────────────────────
    let customToken;
    try {
      // De claim `watch:true` maakt in de toekomst een beperkter rechtenmodel
      // mogelijk zonder dat de watch-login opnieuw op de schop hoeft.
      customToken = await getAuth().createCustomToken(uid, { watch: true });
    } catch (e) {
      console.error('createCustomToken mislukt:', e);
      if (String(e?.code || '').includes('insufficient-permission')
          || String(e?.message || '').includes('signBlob')) {
        throw new HttpsError('failed-precondition',
          'De server mag nog geen inlogtokens maken. Geef het serviceaccount de rol ' +
          '"Service Account Token Creator" in Google Cloud IAM. Je PIN blijft geldig.');
      }
      throw new HttpsError('internal', 'Inloggen mislukt. Je PIN blijft geldig, probeer het opnieuw.');
    }

    // Token staat — nu pas de PIN verbruiken (eenmalig gebruik).
    try {
      await fs.runTransaction(async (tx) => {
        const snap = await tx.get(pinRef);
        const pins2 = snap.exists ? (snap.data() || {}) : {};
        const nieuw = { ...pins2 };
        delete nieuw[hash];
        // Verlopen PIN's van anderen meteen opruimen.
        const nu2 = Date.now();
        for (const [k, v] of Object.entries(nieuw)) {
          if (!v || typeof v !== 'object' || !(v.expires > nu2)) delete nieuw[k];
        }
        tx.set(pinRef, nieuw);
      });
    } catch (e) {
      // Niet fataal: de gebruiker is ingelogd. De PIN verloopt vanzelf.
      console.warn('PIN opruimen mislukt (niet fataal):', e);
    }

    const spelerSnap = await fs.collection('spelers').doc(uid).get();
    const naam = spelerSnap.exists ? (spelerSnap.data().naam || '') : '';

    return { customToken, uid, naam };
  }
);

// ============================================================
//  PUNTENSYSTEEM — v4.2.0
//  Vervangt het client-side rang-herverdeel-algoritme door een server-side
//  score per speler. Zie puntensysteem-plan.md voor de volledige achtergrond.
//
//  Kern: elke speler heeft een `score` (getal) per ladder, opgeslagen in de
//  NIEUWE, afgeschermde subcollectie ladders/{id}/punten/{uid}. De publieke
//  positie (1..N, zichtbaar voor iedereen zoals altijd) wordt hieruit afgeleid
//  en blijft gewoon in ladders/{id}/standen/{uid}.rank staan — daar verandert
//  voor spelers niets aan.
//
//  score = basisScore + activiteitDelta
//   - basisScore: puur bepaald door partij-uitslagen. Bij elke partij wordt
//     eerst — EXACT dezelfde formules als het oude systeem (laagStijg,
//     hoogStijg, laagZak, hoogZak, drempel, verliezerNaarWinnaar) — de nieuwe
//     integer-positie van winnaar/verliezer bepaald, en de rest van de ladder
//     verschuift mee (identieke uitkomst als vroeger). Daarna krijgt IEDEREEN
//     een schone score volgens die positie (scoreVoorPositie) — dit vervangt
//     het kwetsbare "herverdeel de rest"-stapje volledig door een simpele,
//     altijd-correcte volledige hersortering.
//   - activiteitDelta: directe Node-port van verrijkMetActiviteit() uit
//     js/ladder.js — zelfde wiskunde (inactiviteitsstraf, frequentiebonus,
//     diversiteitsbonus), maar nu BLIJVEND verwerkt in de echte score i.p.v.
//     tijdelijk bij het weergeven. Wordt herberekend bij elke partij én
//     dagelijks via een scheduled function, zodat de positie ook zonder
//     nieuwe partijen actueel blijft (zoals voorheen bij elke pagina-load).
//
//  Beveiliging: ladders/{id}/punten/{uid} is in firestore.rules alleen
//  leesbaar voor het account met puntenBeheerder:true op spelers/{uid}, en
//  helemaal niet rechtstreeks schrijfbaar door clients — alle schrijfacties
//  lopen via deze Cloud Functions (Admin SDK, omzeilt de rules bewust).
// ============================================================

const PUNTEN_BASE = 1000000;
const PUNTEN_STAP = 100;
const FORS_STRAF  = 50000000; // ruim boven het bereik van basisScore -> altijd onderaan bij 'fors' + inactief
const WEEK_MS = 7 * 24 * 3600 * 1000;

const DEFAULT_LADDER_CONFIG = {
  laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1,
  verliezerNaarWinnaar: false, drempel: 4,
  inactiviteitAan: true,
  inactiviteitReferentiedatum: '2026-04-01',
  inactiviteitDrempelWeken: 4,
  inactiviteitModel: 'zacht',
  frequentieBonusAan: true,
  frequentieBonusPartijen: 3,
  frequentieBonusPlekken: 1,
  diversiteitsBonusAan: true,
  diversiteitsBonusDrempel: 6,
  diversiteitsBonusPlekken: 2,
  icoonAan: true,
  // v5.1.0: hoe vaak de activiteitscorrectie wordt verwerkt (maandag 04:00).
  // 'maand' = eerste maandag van de maand · 'week' = elke maandag.
  activiteitPeriode: 'maand',
  // v6.2.0: spelers zonder partijen altijd onder wie wel gespeeld heeft.
  zonderPartijenOnderaan: false,
};

// Kiest de juiste Firestore-database — (default) voor productie, named
// database 'test' voor de testomgeving. De client stuurt `isTest` mee, dezelfde
// vlag als IS_TEST in js/config.js.
//
// ⚠ v5.12.7 — WAT HIER STOND EN NIET KLOPTE. De opmerking beloofde dat een
// aanroep vanuit /test/ "nooit per ongeluk productiedata raakt". Dat is de
// bedoeling, niet wat de code afdwingt: de vlag komt van de browser en wordt
// hier niet gecontroleerd. Wie hem omzet, kiest de andere database.
//
// Wat de schade wél beperkt: elke functie leest zijn rollen en zijn
// deelnemerslijst uit DEZELFDE database. Iemand die niet in de live-ladder
// staat, krijgt daar dus permission-denied. Let op de uitzondering: een
// coordinator of beheerder is van de deelnemerscontrole vrijgesteld, dus voor
// die twee rollen is de vlag het enige dat de omgevingen scheidt.
//
// Dit is bewust niet gerepareerd: een echte scheiding vraagt twee Firebase-
// projecten, en dat raakt ook de inlogaccounts. Zie OPENSTAAND.md.
// ============================================================
//  DE TOERNOOI-PINCODE — v5.38.0
// ------------------------------------------------------------
//  Sierk, 19 september 2026: "Je kunt alleen maar meedoen met een toernooi als
//  je naam voorkomt en het toernooi gestart is. Om die reden wil ik het
//  inloggen vereenvoudigen." Een uitklaplijst met namen en vier cijfers.
//
//  WAAROM DIT NIET GEWOON EEN WACHTWOORD IS. Firebase eist minstens zes tekens
//  voor een wachtwoord, en een wachtwoord van vier cijfers zou bovendien
//  rechtstreeks bij Google te proberen zijn — buiten deze app om, zonder enige
//  rem. Daarom werkt het als de horloge-PIN die hier al jaren draait: de app
//  stuurt de pincode hierheen, de server kijkt hem na en geeft bij goedkeuring
//  een custom token terug. Alleen hier zit de rem, en de rem kan niet omzeild
//  worden omdat de pincode nergens anders geldig is.
//
//  DRIE GRENDELS, en ze zijn geen van drieën optioneel:
//
//   1. De pincode staat NERGENS. Alleen een SHA-256-afdruk, in
//      toernooien/{id}/beheer/gastlogin — een map waar alleen de coordinator
//      bij kan (firestore.rules).
//   2. Een COORDINATOR of BEHEERDER komt hier NOOIT doorheen. Anders is dat
//      ene getal, dat op de eerste tee wordt rondverteld, de sleutel tot het
//      hele beheerscherm. Zij gebruiken hun eigen wachtwoord.
//   3. Het token draagt de stempel `viaPin`. firestore.rules laat zo'n sessie
//      alleen aan het toernooi komen en nergens anders aan. Knoppen verbergen
//      in de app is géén vervanging daarvan.
//
//  ⚠ DE FOUTTELLER IS EEN AFWEGING, GEEN GRATIS BEVEILIGING. Vier cijfers zijn
//  10.000 mogelijkheden. Met TOERNOOI_PIN_MAX_FOUT pogingen per venster duurt
//  raden bij elkaar opgeteld dagen, en een toernooi duurt een dag.
//  v6.19.2: de teller telde niet (hij stond in de transactie die daarna een
//  fout gaf, en die draait alles terug); 40 foute codes konden zo achter
//  elkaar. Nu geeft de transactie een uitkomst terug en komt de fout erna. Ook
//  nieuw: eerst een grens per naam, zodat één vergissing niet iedereen raakt.
//  De prijs van de grens voor het hele toernooi:
//  wie moedwillig fout tikt, zet de pincode voor iedereen even op slot. Dat is
//  bewust zo gekozen — een dichte deur is beter dan een deur die opengaat voor
//  wie lang genoeg rammelt. De coordinator kan altijd zelf inloggen en een
//  nieuwe pincode instellen.
// ============================================================

const TOERNOOI_PIN_MAX_NAAM     = 5;              // mislukte pogingen op één naam, per venster
const TOERNOOI_PIN_MAX_FOUT     = 30;             // en in het hele toernooi
const TOERNOOI_PIN_FOUT_VENSTER = 10 * 60 * 1000; // en dat venster is 10 minuten

/**
 * Wissel de pincode van een lopend toernooi om voor een inlog.
 * Bewust NIET authenticatie-plichtig: dit ÍS de login.
 *
 * Input:  { toernooiId, spelerUid, pin: "1234", isTest?: boolean }
 * Output: { customToken, uid, naam }
 */
exports.wisselToernooiPin = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const data       = request.data || {};
    const pin        = String(data.pin ?? '').trim();
    const toernooiId = String(data.toernooiId ?? '').trim();
    const spelerUid  = String(data.spelerUid ?? '').trim();
    const isTest     = data.isTest === true;

    if (!/^\d{4}$/.test(pin)) {
      throw new HttpsError('invalid-argument', 'De pincode bestaat uit 4 cijfers.');
    }
    if (!toernooiId || !spelerUid) {
      throw new HttpsError('invalid-argument', 'Kies eerst je naam uit de lijst.');
    }

    const fs    = fsVoor(isTest);
    const tRef  = fs.collection('toernooien').doc(toernooiId);
    const tSnap = await tRef.get();
    if (!tSnap.exists) {
      throw new HttpsError('not-found', 'Dit toernooi bestaat niet meer.');
    }
    const toernooi = tSnap.data() || {};

    // Alleen een LOPEND toernooi. Is het afgesloten of geannuleerd, dan is de
    // pincode niets meer waard — precies wat Sierk bedoelde met "en het
    // toernooi gestart is".
    if (toernooi.status !== 'actief') {
      throw new HttpsError('failed-precondition', 'Dit toernooi loopt op dit moment niet.');
    }

    const speler = (toernooi.spelers || []).find(sp => sp && sp.uid === spelerUid);
    if (!speler) {
      throw new HttpsError('permission-denied', 'Deze naam doet niet mee aan dit toernooi.');
    }

    // Grendel 2. Let op de volgorde: dit gebeurt VÓÓR de foutteller, zodat een
    // poging op een coordinator niet de pincode voor de hele flight op slot zet.
    const spelerSnap = await fs.collection('spelers').doc(spelerUid).get();
    const rol = spelerSnap.exists ? (spelerSnap.data() || {}).rol : null;
    // v6.0.0: de toernooileider hoort bij de wedstrijdleiding — ook hij komt
    // niet met de gedeelde pincode binnen.
    if (rol === 'coordinator' || rol === 'beheerder' || rol === 'toernooileider') {
      throw new HttpsError('permission-denied',
        'Wedstrijdleiding logt in met het eigen wachtwoord, niet met de pincode.');
    }

    const pinRef  = tRef.collection('beheer').doc('gastlogin');
    const foutRef = tRef.collection('beheer').doc('pinPogingen');
    const hash    = hashPin(pin);
    const nu      = Date.now();

    // Foutteller nakijken en de afdruk vergelijken in één transactie, zodat
    // twintig pogingen tegelijk de teller niet kunnen omzeilen.
    const uitkomst = await fs.runTransaction(async (tx) => {
      const [foutSnap, pinSnap] = await Promise.all([tx.get(foutRef), tx.get(pinRef)]);

      const fout          = foutSnap.exists ? (foutSnap.data() || {}) : {};
      const vensterStart  = typeof fout.venster === 'number' ? fout.venster : 0;
      const binnenVenster = (nu - vensterStart) < TOERNOOI_PIN_FOUT_VENSTER;
      const fouten        = binnenVenster ? (fout.fouten || 0) : 0;
      const perNaam       = binnenVenster ? { ...(fout.perNaam || {}) } : {};
      const opNaam        = perNaam[spelerUid] || 0;
      if (fouten >= TOERNOOI_PIN_MAX_FOUT) return 'dicht';
      if (opNaam >= TOERNOOI_PIN_MAX_NAAM) return 'naam-dicht';

      const opgeslagen = pinSnap.exists ? (pinSnap.data() || {}).pinHash : null;
      if (!opgeslagen) {
        throw new HttpsError('failed-precondition',
          'Voor dit toernooi is nog geen pincode ingesteld. Vraag de wedstrijdleiding.');
      }
      if (opgeslagen !== hash) {
        tx.set(foutRef, { fouten: fouten + 1, venster: binnenVenster ? vensterStart : nu,
                          perNaam: { ...perNaam, [spelerUid]: opNaam + 1 } });
        return 'fout';
      }

      if (opNaam) { delete perNaam[spelerUid]; tx.set(foutRef, { fouten, venster: vensterStart, perNaam }); }
      return 'goed';
    });
    if (uitkomst === 'dicht') throw new HttpsError('resource-exhausted', 'Te veel mislukte pogingen. Probeer het over 10 minuten opnieuw.');
    if (uitkomst === 'naam-dicht') throw new HttpsError('resource-exhausted', 'Te veel mislukte pogingen op deze naam. Probeer het over 10 minuten opnieuw.');
    if (uitkomst !== 'goed') throw new HttpsError('permission-denied', 'Die pincode klopt niet.');

    // Grendel 3. `viaPin` is waar firestore.rules op kijkt; `toernooiId` staat
    // erbij zodat een volgende versie de sessie ook aan DIT toernooi kan binden
    // zonder dat de inlog opnieuw op de schop hoeft.
    let customToken;
    try {
      customToken = await getAuth().createCustomToken(spelerUid, { viaPin: true, toernooiId });
    } catch (e) {
      console.error('createCustomToken mislukt:', e);
      if (String(e?.code || '').includes('insufficient-permission')
          || String(e?.message || '').includes('signBlob')) {
        throw new HttpsError('failed-precondition',
          'De server mag nog geen inlogtokens maken. Geef het serviceaccount de rol ' +
          '"Service Account Token Creator" in Google Cloud IAM.');
      }
      throw new HttpsError('internal', 'Inloggen mislukt, probeer het opnieuw.');
    }

    return { customToken, uid: spelerUid, naam: speler.naam || '' };
  }
);

// ============================================================
//  DE QR-CODE VAN EEN RONDE — v5.40.0
// ------------------------------------------------------------
//  Sierk, 20 september 2026: "Het maakt volgens mij niet uit wie je bent,
//  iedereen in de ronde kan de score van iedereen invullen. Dus een unieke QR
//  per ronde en scan je die dan zit je in die ronde."
//
//  Nagemeten en hij heeft gelijk: firestore.rules staat elke speler in de
//  ladder toe om ELK scoredocument van een partij te schrijven, en de
//  scorekaart tekent alle kolommen zonder slot. Er valt dus niets te kiezen na
//  het scannen — je bent gewoon "iemand in deze ronde".
//
//  ⚠ DE SLEUTEL WORDT NERGENS BEWAARD, OOK NIET ALS AFDRUK.
//  Hij wordt elke keer opnieuw UITGEREKEND uit één serverlijk geheim plus het
//  partijnummer:  sleutel = HMAC(geheim, partijId).
//
//  Waarom niet gewoon opslaan? Omdat de lopende partijen in het LADDERDOCUMENT
//  staan (`ladders/{id}.actievePartijen`), en dat document mag elke ingelogde
//  speler lezen — ook een gast die net met een QR is binnengekomen. Sla je de
//  sleutel daar op, dan kan die gast de sleutel van een ANDERE partij lezen en
//  zich daar ook naar binnen scannen. Door hem uit te rekenen bestaat hij
//  nergens: niet in de database, alleen in de QR-code zelf.
//
//  Het geheim staat in ladder/qrGeheim, een document dat in firestore.rules
//  volledig dicht staat (read én write op false) — net als ladder/watchPins.
//  Alleen deze functies komen er via de Admin SDK bij.
// ============================================================

const QR_SLEUTEL_LENGTE = 22;

// Het serverlijke geheim. Wordt bij het eerste gebruik aangemaakt en daarna
// nooit meer gewijzigd: een nieuw geheim zou elke QR die al is uitgedeeld in
// één klap ongeldig maken, midden in een ronde.
async function _qrGeheim(fs) {
  const ref = fs.collection('ladder').doc('qrGeheim');
  const snap = await ref.get();
  const bestaand = snap.exists ? (snap.data() || {}).geheim : null;
  if (typeof bestaand === 'string' && bestaand.length >= 32) return bestaand;
  const nieuw = crypto.randomBytes(32).toString('hex');
  await ref.set({ geheim: nieuw, gemaakt: Date.now() }, { merge: true });
  return nieuw;
}

// v5.49.0: twee soorten code per ronde, elk met een EIGEN sleutel. De
// gastencode blijft precies wat hij was (HMAC over alleen het partijnummer),
// zodat een gastencode die al op tafel ligt blijft werken. De spelerscode
// rekent over "speler:" + partijnummer. Zo kan iemand met de gastencode niet
// door alleen `&s=1` aan het adres te plakken een naam gaan kiezen.
function _qrSleutel(geheim, partijId, soort = 'gast') {
  const invoer = soort === 'speler' ? 'speler:' + String(partijId) : String(partijId);
  return crypto.createHmac('sha256', geheim)
    .update(invoer, 'utf8')
    .digest('base64url')
    .slice(0, QR_SLEUTEL_LENGTE);
}

// Loopt deze partij nog? Een afgeronde of verdwenen partij geeft geen toegang.
function _lopendePartij(ladderDoc, partijId) {
  const partijen = (ladderDoc || {}).actievePartijen || [];
  return partijen.find(p => p && p.partijId === partijId) || null;
}

/**
 * De QR-code van een ronde. Alleen voor wie al is ingelogd — je moet de ronde
 * kunnen zien om hem te kunnen laten zien.
 *
 * v5.49.0: `soort` is 'gast' (standaard, zoals altijd) of 'speler'. De
 * spelerscode krijgt `&s=1` in het adres en een eigen sleutel.
 *
 * Input:  { ladderId, partijId, basis, soort?, isTest? }
 * Output: { url, svg }
 */
exports.maakRondeQr = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');

    const ladderId = String(data?.ladderId ?? '').trim();
    const partijId = String(data?.partijId ?? '').trim();
    const basis    = String(data?.basis ?? '').trim();
    if (!ladderId || !partijId) {
      throw new HttpsError('invalid-argument', 'Onbekende ronde.');
    }
    // Alleen een http(s)-adres van de app zelf. Zonder deze toets zou iemand
    // een QR laten maken die ergens anders heen wijst.
    if (!/^https?:\/\/[^\s"']+$/.test(basis)) {
      throw new HttpsError('invalid-argument', 'Ongeldig webadres.');
    }

    const fs = fsVoor(data?.isTest === true);
    const ladderSnap = await fs.collection('ladders').doc(ladderId).get();
    if (!ladderSnap.exists) throw new HttpsError('not-found', 'Deze ladder bestaat niet.');
    if (!_lopendePartij(ladderSnap.data(), partijId)) {
      throw new HttpsError('failed-precondition', 'Deze ronde loopt niet meer.');
    }

    const soort = data?.soort === 'speler' ? 'speler' : 'gast';
    const sleutel = _qrSleutel(await _qrGeheim(fs), partijId, soort);
    const scheiding = basis.includes('?') ? '&' : '?';
    const url = `${basis}${scheiding}r=${encodeURIComponent(partijId)}`
              + `&l=${encodeURIComponent(ladderId)}&k=${encodeURIComponent(sleutel)}`
              + (soort === 'speler' ? '&s=1' : '');

    // Foutcorrectie M en een rustrand van 4 vakjes: dezelfde keuzes als bij de
    // vaste QR uit v5.37.0, en om dezelfde reden.
    const svg = await QRCode.toString(url, {
      type: 'svg', errorCorrectionLevel: 'M', margin: 4,
      color: { dark: '#000000', light: '#ffffff' },
    });
    return { url, svg };
  }
);

/**
 * v6.0.0 — de QR-code naar één toernooi (…/toernooi/?t=<id>).
 * Wie hem scant komt meteen bij de namen van dat toernooi en het vakje voor
 * de pincode. Er zit GEEN geheim in: alleen de link. Toch alleen voor wie
 * toernooien leidt — het is de knop van de wedstrijdleiding.
 *
 * Input:  { toernooiId, basis, isTest? }   basis = …/toernooi/ van de app zelf
 * Output: { url, svg }
 */
exports.maakToernooiQr = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const fs = fsVoor(data?.isTest === true);
    const ik = await fs.collection('spelers').doc(auth.uid).get();
    const rol = ik.exists ? (ik.data() || {}).rol : null;
    if (rol !== 'coordinator' && rol !== 'beheerder' && rol !== 'toernooileider') {
      throw new HttpsError('permission-denied', 'Alleen de wedstrijdleiding maakt deze code.');
    }
    const toernooiId = String(data?.toernooiId ?? '').trim();
    const basis = String(data?.basis ?? '').trim();
    if (!toernooiId) throw new HttpsError('invalid-argument', 'Onbekend toernooi.');
    // Alleen een http(s)-adres. Zonder deze toets kon iemand een code laten
    // maken die ergens anders heen wijst.
    if (!/^https?:\/\/[^\s"']+$/.test(basis)) {
      throw new HttpsError('invalid-argument', 'Ongeldig webadres.');
    }
    const tSnap = await fs.collection('toernooien').doc(toernooiId).get();
    if (!tSnap.exists) throw new HttpsError('not-found', 'Dit toernooi bestaat niet.');
    const scheiding = basis.includes('?') ? '&' : '?';
    const url = `${basis}${scheiding}t=${encodeURIComponent(toernooiId)}`;
    const svg = await QRCode.toString(url, {
      type: 'svg', errorCorrectionLevel: 'M', margin: 4,
      color: { dark: '#000000', light: '#ffffff' },
    });
    return { url, svg };
  }
);

/**
 * Wissel een gescande sleutel om voor een inlog in die ronde.
 * Bewust NIET authenticatie-plichtig: dit ÍS de login.
 *
 * v5.49.0 — DE SPELERSCODE (`soort: 'speler'`). Sierk, 12 oktober 2026: een
 * speler die op de ladder staat maar nog nooit had ingelogd, kwam met de QR
 * niet als zichzelf de ronde in. "De speler kiest zijn naam als daar om
 * gevraagd wordt." Twee stappen, met dezelfde sleutel:
 *   1. zonder `spelerUid` → de namen van DEZE flight, verder niets;
 *   2. met `spelerUid`    → een inlog, als die speler in deze flight zit.
 *
 * ⚠ OOK DE SPELER KRIJGT EEN TIJDELIJK ACCOUNT, NIET ZIJN ECHTE.
 *  De echte uid zou zijn rol meenemen. firestore.rules heeft negen
 *  schrijfregels die alleen naar coördinator/beheerder kijken en niet naar de
 *  stempel `viaRonde` (gemeten 12 oktober 2026: archief, state, users,
 *  toernooi, config, ...). Staat de coördinator in de flight, dan zou iedereen
 *  die de code ziet zijn naam kunnen aantikken en die rechten krijgen. Met een
 *  eigen account `rondespeler_<partij>_<uid>` is hij gewoon een gast met een
 *  naam: hij kan precies wat een gast kan — de scores van deze ronde — en de
 *  regels hoeven niet te veranderen. De scorekaart zelf hangt niet af van wie
 *  er ingelogd is (sinds v5.43.0 mag iedereen in de flight elke kolom vullen).
 *
 * Input:  { ladderId, partijId, sleutel, soort?, spelerUid?, isTest? }
 * Output: { customToken, partijId }  of  { kies: [{ uid, naam }] }
 */
exports.wisselRondeSleutel = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const data     = request.data || {};
    const ladderId = String(data.ladderId ?? '').trim();
    const partijId = String(data.partijId ?? '').trim();
    const sleutel  = String(data.sleutel ?? '').trim();
    if (!ladderId || !partijId || !sleutel) {
      throw new HttpsError('invalid-argument', 'Deze link is niet compleet.');
    }

    const fs = fsVoor(data.isTest === true);
    const ladderSnap = await fs.collection('ladders').doc(ladderId).get();
    if (!ladderSnap.exists) throw new HttpsError('not-found', 'Deze ronde bestaat niet meer.');
    const partij = _lopendePartij(ladderSnap.data(), partijId);
    if (!partij) {
      throw new HttpsError('failed-precondition',
        'Deze ronde is afgelopen. De code werkt niet meer.');
    }

    // Geen foutteller nodig: de sleutel is 22 tekens uit een HMAC. Raden kost
    // meer tijd dan er ronden gespeeld worden. Wel in vaste tijd vergelijken,
    // zodat de duur van het antwoord niets verraadt.
    const soort = data.soort === 'speler' ? 'speler' : 'gast';
    const verwacht = _qrSleutel(await _qrGeheim(fs), partijId, soort);
    const a = Buffer.from(sleutel);
    const b = Buffer.from(verwacht);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new HttpsError('permission-denied', 'Deze code hoort niet bij deze ronde.');
    }

    if (soort === 'speler') {
      const flight = (partij.spelers || []).filter(sp => sp && sp.uid);
      const spelerUid = String(data.spelerUid ?? '').trim();
      if (!spelerUid) {
        // Stap 1: alleen naam en nummer — geen handicap, geen e-mail.
        return { kies: flight.map(sp => ({ uid: String(sp.uid), naam: String(sp.naam || 'Speler') })) };
      }
      const speler = flight.find(sp => String(sp.uid) === spelerUid);
      if (!speler) {
        throw new HttpsError('permission-denied', 'Deze naam hoort niet bij deze ronde.');
      }
      const uid = ('rondespeler_' + partijId + '_' + spelerUid).slice(0, 128);
      await fs.collection('spelers').doc(uid).set({
        uid,
        naam: String(speler.naam || 'Speler'),
        rol: 'speler',
        hcp: 0,
        eersteLogin: false,
        rondeGast: true,      // zelfde opruiming en zelfde plek in Beheer als de gast
        rondeSpeler: spelerUid,
        partijId,
        ladderId,
        gemaakt: Date.now(),
      }, { merge: true });
      let customToken;
      try {
        customToken = await getAuth().createCustomToken(uid, { viaRonde: partijId, ladderId });
      } catch (e) {
        console.error('createCustomToken mislukt:', e);
        throw new HttpsError('internal', 'Inloggen mislukt, probeer het opnieuw.');
      }
      return { customToken, partijId };
    }

    // ⚠ EÉN TIJDELIJK PROFIEL PER RONDE, niet per gast.
    // Zonder profiel gooit de app je meteen weer uit ("Je hebt geen toegang") —
    // dat zit in setIngelogd() en geldt voor iedereen. Het profiel draagt
    // `rondeGast: true` zodat het opruimen het herkent, en het staat NIET in
    // een ladder, dus het duikt nergens in een spelerslijst op.
    const uid = 'rondegast_' + partijId;
    await fs.collection('spelers').doc(uid).set({
      uid,
      naam: 'Gast',
      rol: 'speler',
      hcp: 0,
      eersteLogin: false,
      rondeGast: true,
      partijId,
      ladderId,
      gemaakt: Date.now(),
    }, { merge: true });

    let customToken;
    try {
      customToken = await getAuth().createCustomToken(uid, { viaRonde: partijId, ladderId });
    } catch (e) {
      console.error('createCustomToken mislukt:', e);
      throw new HttpsError('internal', 'Inloggen mislukt, probeer het opnieuw.');
    }
    return { customToken, partijId };
  }
);

function fsVoor(isTest) {
  return getFirestore(getApp(), isTest ? 'test' : '(default)');
}

// ============================================================
//  v5.7.0 — VERSCHUIVINGEN BIJ AMERIKAANTJE EN HIGH-LOW
// ============================================================
//  Anders dan matchplay staat de verschuiving hier LOS van de ladderpositie.
//  Wie het Amerikaantje wint stijgt twee plekken, of hij nu eerste of vijftigste
//  stond. Dat is een bewuste keuze: het zijn groepsspelvormen, geen duel tussen
//  twee mensen met een ranglijstverschil.
//
//  De client stuurt alleen de eindstand — wie eerste, tweede en derde werd.
//  De tabel staat hier, op de server, zodat een gemanipuleerde app geen eigen
//  aantallen plekken kan opgeven.
// ============================================================

// Posities zijn 1-gebaseerd met gedeelde plekken volgens sportgebruik:
//   [1,2,3] alle verschillend · [1,1,3] gedeeld eerste · [1,2,2] gedeeld tweede
//   [1,1,1] alle drie gelijk
function verschuivingAmerikaantje(posities) {
  const p = Array.isArray(posities) ? posities.map(Number) : [];
  if (p.length !== 3 || p.some(x => !Number.isInteger(x))) return null;
  const sleutel = p.slice().sort((a, b) => a - b).join(',');
  const tabel = {
    '1,2,3': { 1: 2, 2: 0, 3: -2 },   // eerste +2, tweede 0, derde -2
    '1,1,3': { 1: 1, 3: -2 },         // gedeeld eerste: beiden +1, derde -2
    '1,2,2': { 1: 2, 2: -1 },         // gedeeld tweede: eerste +2, beiden -1
    '1,1,1': { 1: 0 },                // alle drie gelijk: niemand beweegt
  };
  const map = tabel[sleutel];
  if (!map) return null;              // ongeldige eindstand -> weigeren
  return p.map(x => map[x]);
}

// Wie op de eerste plek eindigt (ook gedeeld) boekt een winst.
function winstAmerikaantje(posities) {
  const p = Array.isArray(posities) ? posities.map(Number) : [];
  return p.map(x => x === 1);
}

// ============================================================
//  v5.51.0 — DE NIEUWE SPELVORMEN (Skins, Stableford, Nassau, Sixes, Wolf,
//  Bingo Bango Bongo)
// ------------------------------------------------------------
//  Allemaal een eindstand in plekken, net als het Amerikaantje. Goedgekeurd
//  door Sierk op 13 oktober 2026:
//    2 spelers  +1 / −1
//    3 spelers  +2 / 0 / −2      (gelijk aan het Amerikaantje)
//    4 spelers  +2 / +1 / −1 / −2
//  Gedeelde plek: het gemiddelde van de gedeelde plekken, afgerond naar 0.
//
//  ⚠ KOPIE: js/spelvormen.js heeft dezelfde regel voor de tekst op het
//  scherm. tests/spelvormen.test.cjs vergelijkt de twee.
// ============================================================
const NIEUWE_SPELVORMEN = ['skins', 'stableford', 'nassau', 'sixes', 'wolf', 'bbb'];
const SPELERS_PER_SPELVORM = {
  skins: [2, 4], stableford: [2, 4], nassau: [2, 2],
  sixes: [4, 4], wolf: [4, 4], bbb: [2, 4],
};
const BASIS_VERSCHUIVING = { 2: [1, -1], 3: [2, 0, -2], 4: [2, 1, -1, -2] };

function geldigePosities(posities, n) {
  if (!Array.isArray(posities) || posities.length !== n || n < 2) return false;
  const p = posities.map(Number);
  if (p.some(x => !Number.isInteger(x) || x < 1 || x > n)) return false;
  const s = p.slice().sort((a, b) => a - b);
  if (s[0] !== 1) return false;
  for (let k = 1; k < n; k++) {
    if (s[k] !== s[k - 1] && s[k] !== k + 1) return false;
  }
  return true;
}

function verschuivingPosities(posities) {
  const p = Array.isArray(posities) ? posities.map(Number) : [];
  const basis = BASIS_VERSCHUIVING[p.length];
  if (!basis || !geldigePosities(p, p.length)) return null;
  return p.map(pos => {
    const k = p.filter(x => x === pos).length;
    let som = 0;
    for (let r = pos; r < pos + k; r++) som += basis[r - 1];
    return Math.trunc(som / k) + 0;
  });
}

// teams: 0 of 1 per speler. winnend: 0, 1, of null bij gelijkspel.
function verschuivingHighlow(teams, winnend) {
  const t = Array.isArray(teams) ? teams.map(Number) : [];
  if (t.length !== 4 || t.some(x => x !== 0 && x !== 1)) return null;
  if (t.filter(x => x === 0).length !== 2) return null;
  if (winnend !== 0 && winnend !== 1 && winnend !== null) return null;
  if (winnend === null) return t.map(() => 0);
  return t.map(x => (x === winnend ? 1 : -1));
}

// ------------------------------------------------------------
//  Alle verschuivers TEGELIJK plaatsen.
//
//  WAAROM NIET EEN VOOR EEN. Bij een gedeelde eerste plaats krijgen twee
//  spelers dezelfde verschuiving, en dan bestaat er geen "eerste om te
//  verwerken". Nagerekend op een ladder waarin A tiende en B elfde staat en
//  beiden +1 krijgen:
//      A eerst verwerkt -> 9=A  10=B  11=p9    beiden stijgen
//      B eerst verwerkt -> 9=p9 10=A  11=B     er gebeurt niets
//  Dezelfde uitslag, twee verschillende ladders, puur door de volgorde waarin
//  de code de spelers toevallig aflooopt. Twee winnaars kregen dan zonder
//  enige melding allebei niets.
//
//  Nu krijgt iedereen zijn doelplek in één keer toegewezen. Botsingen worden
//  opgelost met een vaste regel (grootste verschuiving eerst, dan wie al hoger
//  stond) en de rest van de ladder schuift op met behoud van onderlinge
//  volgorde. Uitkomst is daarmee onafhankelijk van de verwerkingsvolgorde.
// ------------------------------------------------------------
function verschuifAllemaal(werklijst, zetten) {
  const n = werklijst.length;
  if (!n) return werklijst;
  const doelen = (zetten || [])
    .map(z => {
      const s = werklijst.find(x => x.uid === z.uid);
      if (!s) return null;                       // geen ladderlid (meer) -> overslaan
      return { uid: z.uid, delta: z.delta, oud: s.rank,
               doel: Math.min(n, Math.max(1, s.rank - z.delta)) };
    })
    .filter(Boolean)
    .sort((a, b) => (b.delta - a.delta) || (a.oud - b.oud));

  const bezet = new Set(); const plaats = {};
  for (const d of doelen) {
    let r = d.doel;
    while (bezet.has(r) && r < n) r++;
    while (bezet.has(r) && r > 1) r--;
    bezet.add(r); plaats[d.uid] = r;
  }
  const vrij = []; for (let r = 1; r <= n; r++) if (!bezet.has(r)) vrij.push(r);
  werklijst.filter(s => plaats[s.uid] === undefined)
    .sort((a, b) => a.rank - b.rank)
    .forEach((s, i) => { s.rank = vrij[i]; });
  werklijst.forEach(s => { if (plaats[s.uid] !== undefined) s.rank = plaats[s.uid]; });
  return werklijst;
}

// v5.7.1: Firestore accepteert geen lijst binnen een lijst. Zo'n document
// wordt geweigerd met een melding die niets zegt over de oorzaak — bij High-Low
// leverde dat "controleer je verbinding of rechten" op terwijl er niets mis was
// met de verbinding. Deze controle wijst het veld aan.
function zoekGenesteLijsten(waarde, pad) {
  pad = pad || '';
  const uit = [];
  if (Array.isArray(waarde)) {
    waarde.forEach((x, i) => {
      if (Array.isArray(x)) uit.push(pad + '[' + i + ']');
      else uit.push(...zoekGenesteLijsten(x, pad + '[' + i + ']'));
    });
  } else if (waarde && typeof waarde === 'object') {
    for (const k of Object.keys(waarde)) {
      uit.push(...zoekGenesteLijsten(waarde[k], pad ? pad + '.' + k : k));
    }
  }
  return uit;
}

// Score die bij een schone integer-positie hoort (1 = hoogste score).
function scoreVoorPositie(positie) {
  return PUNTEN_BASE - (Math.max(1, positie) - 1) * PUNTEN_STAP;
}

// ============================================================
//  v6.17.0 — DE VOLGORDE BINNEN EEN FLIGHT
// ------------------------------------------------------------
//  Sierk, 22 dec 2026: "De volgorde van de gewonnen partijen in de wedstrijd
//  zelf is ook bepalend." De partijtjes van een flight worden na elkaar
//  verwerkt; tot 6.16.2 in de volgorde waarin de spelers gekozen waren
//  (A-B, A-C, B-C). Nu in de volgorde waarin ze beslist zijn: 5&4 (vier holes
//  te gaan) voor 3&2, en 2 up op de laatste hole.
//    scores: per partijtje de scoretekst ("3&2", "2 up") of null
//    alles:  true = ontbreekt er één, laat dan de volgorde zoals hij is
//            (ingevulde uitslag); false = zonder tekst is pas op het eind beslist
//  Geeft de nieuwe volgorde als lijst met plaatsnummers. ⚠ LETTERLIJK gelijk
//  aan de functie in js/uitslag-invullen.js (rekentest "Uitslag invullen").
// ============================================================
function volgordeVanBeslissen(scores, alles) {
  const teGaan = (scores || []).map(t => {
    const m = /^\d{1,2}&(\d{1,2})$/.exec(String(t || '').trim());
    if (m) return Number(m[1]);
    return /^\d{1,2} ?up$/i.test(String(t || '').trim()) ? 0 : null;
  });
  const plaatsen = teGaan.map((_, i) => i);
  if (alles && teGaan.some(g => g === null)) return plaatsen;
  return plaatsen.sort((a, b) => ((teGaan[b] || 0) - (teGaan[a] || 0)) || (a - b));
}

function _uitslagTs(u) {
  if (u && u.scoreTs) return u.scoreTs;
  if (u && u.datum) {
    const p = String(u.datum).split('-').map(Number);
    if (p.length === 3 && p.every(n => !isNaN(n))) {
      return new Date(p[2], p[1] - 1, p[0]).getTime();
    }
  }
  return null;
}

// v5.0.0 (punt 6): activiteit wordt op UID bijgehouden in plaats van op naam.
//
// WAAROM: tot v4.2.0 was de spelersnaam de sleutel. Twee spelers met dezelfde
// naam smolten daardoor samen tot één statistiek, en een naamswijziging wiste
// iemands historie — terwijl die statistiek wél meebepaalt waar je op de
// ladder staat. De rest van de app werkt consequent op uid; dit was de enige
// plek waar dat werd losgelaten.
//
// TERUGVAL VOOR OUDE DATA: uitslagen die vóór v5.0.0 zijn weggeschreven
// bevatten alleen namen (`spelers: [naam]`, `matchups: [{a,b,winnaar}]`).
// Voor die records vertalen we naam -> uid via `naamNaarUid`. Is een naam niet
// of niet uniek te herleiden, dan valt die entry terug op de naam als sleutel
// (zoals vroeger) — dan is de uitkomst hooguit gelijk aan het oude gedrag,
// nooit slechter. Nieuwe uitslagen bevatten `spelerUids` + `matchupUids` en
// hebben die vertaalslag niet nodig.
function bouwNaamNaarUid(spelersDocs) {
  const perNaam = {};
  for (const [uid, naam] of Object.entries(spelersDocs || {})) {
    const sleutel = String(naam || '').trim().toLowerCase();
    if (!sleutel) continue;
    (perNaam[sleutel] || (perNaam[sleutel] = [])).push(uid);
  }
  const map = {};
  // Alleen éénduidige namen vertalen. Bij dubbele namen laten we de vertaling
  // bewust achterwege — dan is terugvallen op de naam eerlijker dan gokken.
  for (const [naam, uids] of Object.entries(perNaam)) {
    if (uids.length === 1) map[naam] = uids[0];
  }
  return map;
}

// v6.6.2 (stap 1a van de route): telt dit toernooi mee voor deze ladder? Net
// als bij het bijwerken van de stand na een toernooi: de gekozen ladders
// (rankingLadderIds), anders de oude enkele ladderId. Sierk, 6 dec 2026: "Bij
// een toernooi kies je toch voor welke ladder deze meetelt?" ⚠ Een kopie staat
// in js/ladder.js; de rekentest "Seizoen en activiteit" legt ze naast elkaar.
function toernooiTeltVoorLadder(t, ladderId) {
  if (!t || !ladderId) return false;
  const ids = Array.isArray(t.rankingLadderIds) && t.rankingLadderIds.length
    ? t.rankingLadderIds : (t.ladderId ? [t.ladderId] : []);
  return ids.includes(ladderId);
}

// v6.6.2: wanneer begon het seizoen van deze ladder? Sinds 6.6.2 staat het op
// het ladderblad (`seizoen.start`); voor een seizoen dat daarvóór begon de
// laatste regel van deze ladder in het archief. Onbekend: 0.
function seizoenStartVan(ladderData, archiefSeizoenen, ladderId) {
  const start = Number(ladderData && ladderData.seizoen && ladderData.seizoen.start) || 0;
  if (start) return start;
  return (Array.isArray(archiefSeizoenen) ? archiefSeizoenen : [])
    .filter(s => s && s.ladderId === ladderId && Number(s.timestamp) > 0)
    .reduce((m, s) => Math.max(m, Number(s.timestamp)), 0);
}

// v6.6.2: inactiviteit telt vanaf de referentiedatum of de seizoensstart,
// wat het laatst is. Vóór 6.6.2 bleef de referentiedatum bij een nieuw seizoen
// staan (MP: 1 april), en dan zou op 7 dec 2026 bijna iedereen als 35 weken
// inactief zijn gezien (nagespeeld: 26 spelers verschoven).
function cfgMetSeizoen(cfg, seizoenStart) {
  const ref = new Date(cfg.inactiviteitReferentiedatum || '2026-04-01').getTime();
  if (!seizoenStart || !(seizoenStart > ref)) return cfg;
  return { ...cfg, inactiviteitReferentiedatum: new Date(seizoenStart).toISOString() };
}

function berekenActiviteitsStats(uitslagen, toernooien, cfg, nu, naamNaarUid = {}, opties = {}) {
  // v6.6.2: alleen dit seizoen, en toernooien alleen voor deze ladder.
  const vanaf = Number(opties.seizoenStart) || 0;
  const ladderId = opties.ladderId || null;
  const refTs = new Date(cfg.inactiviteitReferentiedatum || '2026-04-01').getTime();
  const nuD = new Date(nu);
  const huidigeMaand = nuD.getFullYear() * 12 + nuD.getMonth();
  const stat = {};
  const ensure = k => (stat[k] || (stat[k] = { laatst: null, maand: 0, opp: new Set() }));
  // Sleutel bepalen: uid als we die hebben, anders de naam (legacy-terugval).
  const sleutel = (uid, naam) => {
    if (uid) return uid;
    const n = String(naam || '').trim();
    if (!n) return null;
    return naamNaarUid[n.toLowerCase()] || n;
  };

  for (const u of (uitslagen || [])) {
    // v5.41.0: een spelvorm die voor deze ladder niet meetelt, telt ook niet
    // mee voor de frequentie- en diversiteitsbonus. Anders verschuift zo'n
    // partij de speler alsnog — langs de achterdeur van de activiteitscorrectie.
    // Ontbreekt het veld (alles van vóór v5.41.0), dan telt de uitslag gewoon.
    if (u && u.teltMee === false) continue;
    const ts = _uitslagTs(u);
    if (ts == null) continue;
    if (ts < vanaf) continue;   // v6.6.2: van vóór dit seizoen
    const d = new Date(ts);
    const maandKey = d.getFullYear() * 12 + d.getMonth();

    // v5.0.0 schrijft spelerUids mee; oudere records hebben alleen namen.
    const uids  = Array.isArray(u.spelerUids) ? u.spelerUids : null;
    const namen = Array.isArray(u.spelers) ? u.spelers : [];
    const deelnemers = uids
      ? uids.map(uid => sleutel(uid, null))
      : namen.map(n => sleutel(null, n));

    for (const k of deelnemers) {
      if (!k) continue;
      const s = ensure(k);
      if (s.laatst == null || ts > s.laatst) s.laatst = ts;
      if (maandKey === huidigeMaand) s.maand++;
    }

    // v5.1.0: de diversiteitsbonus telt unieke tegenstanders van DEZE MAAND,
    // niet meer sinds de referentiedatum. Zo meet hij hetzelfde tijdvak als de
    // frequentiebonus, en telt hij niet een heel seizoen door.
    if (maandKey === huidigeMaand) {
      const mus = Array.isArray(u.matchupUids) && u.matchupUids.length
        ? u.matchupUids.map(m => ({ a: sleutel(m.a, null), b: sleutel(m.b, null) }))
        : (u.matchups || []).map(m => ({ a: sleutel(null, m.a), b: sleutel(null, m.b) }));
      for (const m of mus) {
        if (m.a && m.b && m.a !== m.b) { ensure(m.a).opp.add(m.b); ensure(m.b).opp.add(m.a); }
      }
    }
  }

  for (const t of (toernooien || [])) {
    if (ladderId && !toernooiTeltVoorLadder(t, ladderId)) continue;   // v6.6.2
    for (const dag of (t.dagen || [])) {
      const gespeeld = dag.afgerond === true || (dag.datum && new Date(dag.datum).getTime() <= nu);
      if (!gespeeld || !dag.datum) continue;
      const ts = new Date(dag.datum).getTime();
      if (isNaN(ts)) continue;
      if (ts < vanaf) continue;   // v6.6.2: van vóór dit seizoen
      const dd = new Date(ts);
      const maandKey = dd.getFullYear() * 12 + dd.getMonth();
      const flights = Array.isArray(dag.flights) ? dag.flights : [];
      // Toernooispelers hebben altijd een uid (gasten krijgen een gast_-id).
      const dagDeelnemers = flights.length
        ? flights.flatMap(f => (f.spelers || []).map(s => sleutel(s.uid, s.naam)))
        : (t.spelers || []).map(s => sleutel(s.uid, s.naam));
      for (const k of dagDeelnemers) {
        if (!k) continue;
        const s = ensure(k);
        if (s.laatst == null || ts > s.laatst) s.laatst = ts;
        if (maandKey === huidigeMaand) s.maand++;
      }
      // v5.1.0: ook hier alleen deze maand — zie hierboven.
      if (maandKey === huidigeMaand) {
        for (const f of flights) {
          const inFlight = (f.spelers || []).map(s => sleutel(s.uid, s.naam)).filter(Boolean);
          for (const a of inFlight) for (const b of inFlight) {
            if (a !== b) ensure(a).opp.add(b);
          }
        }
      }
    }
  }
  return stat; // uid (of naam als terugval) -> { laatst, maand, opp:Set (deze maand) }
}

function _straf(weken, cfg) {
  const drempel = cfg.inactiviteitDrempelWeken ?? 4;
  const model = cfg.inactiviteitModel || 'zacht';
  if (cfg.inactiviteitAan === false || weken < drempel) return 0;
  const over = weken - drempel + 1;
  if (model === 'zacht') return Math.min(6, over);
  if (model === 'middel') return Math.min(14, over * 2);
  return 9999; // 'fors' -> aparte behandeling in doelVerschuivingVoorSpeler
}

// ============================================================
//  DOELVERSCHUIVING — v5.1.0
// ------------------------------------------------------------
//  WAT ER MIS WAS (v4.2.0 t/m v5.0.1): de activiteitscorrectie werd bij ELKE
//  partij opnieuw op de score toegepast, terwijl de score waarop hij werd
//  toegepast die correctie al bevatte. Daardoor stapelde hij op: een actieve
//  speler steeg elke partij een paar plekken extra — ook als hij verloor — en
//  een inactieve speler zakte bij elke partij in de ladder verder weg, ook bij
//  partijen waar hij niets mee te maken had.
//
//  HOE HET NU WERKT:
//   - Een partij verschuift alleen volgens de win/verlies-regels. Geen
//     activiteit. Zie verwerkPartijUitslag.
//   - De activiteitscorrectie draait apart, periodiek (maandag 04:00; per
//     ladder maandelijks of wekelijks). Zie verwerkActiviteitPeriodiek.
//   - Deze functie geeft de DOELverschuiving in PLEKKEN: waar de speler hoort
//     te staan ten opzichte van zijn competitiepositie. Bij elke run wordt
//     alleen het VERSCHIL met de al toegepaste verschuiving doorgevoerd
//     (opgeslagen in punten/{uid}.activiteitVerschuiving). Daarmee blijven
//     alle bestaande instellingen — inclusief de maxima van 6 en 14 — precies
//     werken zoals ze bedoeld zijn, zonder ooit op te stapelen.
//
//  Positief = omhoog (bonus), negatief = omlaag (straf).
//
//  `sleutel` is de uid (v5.0.0); `terugvalNaam` dekt spelers wier historie
//  volledig uit uitslagen van vóór v5.0.0 bestaat.
//  `positie` en `aantalSpelers` zijn alleen nodig voor het model 'fors': daar
//  is het doel "onderaan", en dat is een verschuiving die van de huidige
//  positie afhangt. Door het zo uit te rekenen kan de speler bij terugkeer
//  exact even ver terugklimmen.
// ============================================================
function doelVerschuivingVoorSpeler(sleutel, stat, cfg, terugvalNaam = null, positie = 1, aantalSpelers = 1, nu = Date.now()) {
  const refTs = new Date(cfg.inactiviteitReferentiedatum || '2026-04-01').getTime();
  const st = stat[sleutel]
    || (terugvalNaam ? stat[terugvalNaam] : null)
    || { laatst: null, maand: 0, opp: new Set() };

  const model    = cfg.inactiviteitModel || 'zacht';
  const inactAan = cfg.inactiviteitAan !== false;
  const freqAan  = cfg.frequentieBonusAan !== false;
  const divAan   = cfg.diversiteitsBonusAan !== false;
  const freqMin  = cfg.frequentieBonusPartijen ?? 3;
  const freqPlek = cfg.frequentieBonusPlekken ?? 1;
  const divMin   = cfg.diversiteitsBonusDrempel ?? 6;
  const divPlek  = cfg.diversiteitsBonusPlekken ?? 2;

  const fb = (freqAan && st.maand > freqMin) ? freqPlek : 0;
  const db = (divAan && st.opp.size > divMin) ? divPlek : 0;

  if (model === 'fors' && inactAan) {
    const actief = st.laatst != null && st.laatst >= refTs;
    // Inactief bij 'fors' = onderaan. De verschuiving is dus precies het
    // aantal plekken tot de laatste plaats; staat hij er al, dan is het 0.
    if (!actief) return -(Math.max(0, aantalSpelers - positie));
    return fb + db;
  }

  const inactiefSinds = st.laatst ? Math.max(st.laatst, refTs) : refTs;
  const weken = refTs ? Math.max(0, Math.floor((nu - inactiefSinds) / WEEK_MS)) : 0;
  const strafPlekken = _straf(weken, cfg);
  return fb + db - strafPlekken;
}

// ============================================================
//  ZONDER PARTIJEN ONDERAAN — v6.2.0
// ------------------------------------------------------------
//  Sierk, 30 oktober 2026: "iedereen met 0 partijen onder de groep die wel
//  gespeeld heeft". Per ladder aan te zetten (config.zonderPartijenOnderaan).
//
//  `lijst` staat al in de gewenste volgorde (plek 1 eerst). Wie 1 of meer
//  partijen heeft (ladderpartijen + toernooi, de teller in standen) komt
//  bovenaan, wie 0 heeft eronder; binnen beide groepen blijft de volgorde
//  precies zoals hij was. Staat de schakelaar uit, dan verandert er niets.
//  Draait als LAATSTE stap op alle vier de plekken die posities wegschrijven:
//  verwerkPartijUitslag, _verwerkActiviteitEenLadder, verwerkToernooiStanden
//  en pasPuntenAan. draaiPartijTerug en herstelLadderSnapshot zetten bewust
//  de oude stand ongewijzigd terug.
// ============================================================
function zonderPartijenOnderaan(lijst, aan) {
  if (!aan) return lijst.slice();
  const wel = [], niet = [];
  for (const s of lijst) ((Number(s && s.partijen) || 0) > 0 ? wel : niet).push(s);
  return wel.concat(niet);
}

// ============================================================
//  v6.7.0 (route stap 1b) — HET LOGBOEK VAN DE STAND
// ------------------------------------------------------------
//  ladders/{id}/gebeurtenissen/{nr}: elke serverfunctie die de stand verandert
//  schrijft hier één regel bij, in dezelfde transactie als de verandering zelf.
//  Het volgnummer is de standVersie ná de verandering (6.6.3), dus het logboek
//  heeft geen gaten en geen dubbele nummers: alle standwijzigingen gaan via een
//  transactie op het ladderblad, één tegelijk. Stap 2 van de route gaat de stand
//  hieruit narekenen; nu hangt er nog niets van af.
//  `ladderDataT` is het ladderblad zoals de transactie het las.
//  Geeft het volgnummer terug; de aanroeper verhoogt standVersie zelf (in zijn
//  ene schrijfactie op het ladderblad).
// ============================================================
//  ⚠ De documentnaam is een willekeurige, NIET het volgnummer: een reservekopie
//  terugzetten (Beheer) schreef het ladderblad met een oud standVersie terug,
//  en dan zou een volgend nummer al bestaan — elke partij zou daarna weigeren.
//  Nu kan dat niet mislukken; in het ergste geval komt een nummer twee keer
//  voor, en dan geeft `op` (servertijd) de volgorde.
function _logGebeurtenis(tx, ladderRef, ladderDataT, gebeurtenis) {
  const nr = (Number((ladderDataT || {}).standVersie) || 0) + 1;
  tx.set(ladderRef.collection('gebeurtenissen').doc(), {
    nr, op: Date.now(), ...gebeurtenis,
  });
  return nr;
}

// v6.7.0: dezelfde regel als spelvormTeltMee() in js/store.js — LETTERLIJK
// overgenomen. Matchplay telt altijd; de nieuwe spelvormen standaard niet,
// tenzij de ladder ze aanzet; Amerikaantje en High-Low standaard wel.
function spelvormTeltMee(cfg, speltype) {
  const NIEUW = ['skins', 'stableford', 'nassau', 'sixes', 'wolf', 'bbb'];
  const t = String(speltype || 'matchplay');
  if (t === 'matchplay') return true;
  const mee = cfg && cfg.spelvormenMee;
  if (!mee || typeof mee !== 'object' || !(t in mee)) return !NIEUW.includes(t);
  return mee[t] !== false;
}

// v6.7.0: een partij is "lopend" als het blad geen eindstatus heeft. Bladen van
// vóór 6.7.0 die de app maakte hebben `status: 'actief'`; nog oudere geen.
const PARTIJ_EINDSTATUS = ['afgerond', 'geannuleerd', 'teruggedraaid'];
function partijLoopt(p) {
  return !!p && !PARTIJ_EINDSTATUS.includes(p.status);
}

// v3.0.0-11.63: wachtwoord wordt geladen uit Firestore (ladder/config).
// Geen fallback — gooit een HttpsError als het document of veld ontbreekt.
// v5.5.0: leest uit de database die bij de omgeving hoort. Stond op
// admin.firestore(), en dat is altijd (default) — dus productie, ook als de
// aanroep uit /test/ kwam.
async function getInitieelWachtwoord(isTest) {
  const snap = await fsVoor(isTest).doc('ladder/config').get();
  if (!snap.exists) {
    throw new HttpsError('failed-precondition', 'ladder/config ontbreekt in Firestore — stel initieelWachtwoord in via het beheerscherm');
  }
  const w = snap.data().initieelWachtwoord;
  if (typeof w !== 'string' || w.length === 0) {
    throw new HttpsError('failed-precondition', 'initieelWachtwoord is leeg in ladder/config — stel het in via het beheerscherm');
  }
  return w;
}

/**
 * Reset een speler-wachtwoord naar het initiële wachtwoord.
 * Alleen aanroepbaar door een beheerder.
 *
 * Input:  { targetUid: "<uid_van_te_resetten_speler>" }
 * Output: { success: true } of throws HttpsError
 */
// ============================================================
//  v6.18.0 — INLOGGEN MET NAAM EN PINCODE (Sierk, 22 dec 2026)
// ------------------------------------------------------------
//  Zes zelfgekozen cijfers naast het wachtwoord. Een inlogaccount is gedeeld
//  tussen test en live, dus de pincode ook: hij staat altijd in de
//  live-database, `pincodes/{uid}` (dicht voor de app), met een eigen zout en
//  een trage afdruk (scrypt): een miljoen codes is anders zo doorgerekend.
//  Op het profiel staat alleen `pincode: true/false`, voor de schermen.
//
//  Sinds v6.19.1 voor iedereen (Sierk: "Iedereen een pincode aub"), met een
//  strenger slot voor de coördinator, de beheerder en de toernooileider: na
//  vijf foute codes vervalt hun pincode, zonder kwartier. Anders kan iemand dag
//  na dag blijven proberen op een account dat alles mag. De rol wordt bij elke
//  inlog gekeken, in beide databases.
//
//  De sessie die hieruit komt is een GEWONE sessie, zonder `viaPin`: die
//  stempel hoort bij de gedeelde toernooi-pincode en sluit de ladder af.
// ============================================================
const PINCODE_MAX_FOUT = 5;
const PINCODE_SLOT_MS  = 15 * 60 * 1000;
const _pincodeRef = (uid) => fsVoor(false).collection('pincodes').doc(uid);

function _pincodeAfdruk(pin, zout) {
  return new Promise((ok, mis) => crypto.scrypt(String(pin), zout, 32, (e, k) => (e ? mis(e) : ok(k.toString('hex')))));
}

// Codes die iemand als eerste probeert: allemaal gelijk, een rijtje op of af,
// of een herhaald stukje (121212, 123123), of paren op rij (112233).
function _teMakkelijkePincode(pin) {
  const c = String(pin).split('').map(Number);
  const stap = (d) => c.every((x, i) => i === 0 || (x - c[i - 1] + 10) % 10 === (d + 10) % 10);
  return stap(0) || stap(1) || stap(-1) || /^(\d\d)\1\1$/.test(pin) || /^(\d\d\d)\1$/.test(pin) || /^(\d)\1(\d)\2(\d)\3$/.test(pin);
}

function _eisPincode(pin) {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) throw new HttpsError('invalid-argument', 'De pincode bestaat uit zes cijfers.');
  if (_teMakkelijkePincode(pin)) throw new HttpsError('invalid-argument', 'Deze pincode is te makkelijk te raden. Kies een andere.');
}

const _isLeiding = (rol) => rol === 'coordinator' || rol === 'beheerder' || rol === 'toernooileider';
async function _profielenVan(uid) {
  return Promise.all([false, true].map(t => fsVoor(t).collection('spelers').doc(uid).get().catch(e => {
    // De testdatabase mag ontbreken; de echte niet.
    if (t) return { exists: false };
    throw e;
  })));
}
/** null zonder profiel; anders of het strenge slot geldt. */
async function _pincodeSlot(uid) {
  const profielen = (await _profielenVan(uid)).filter(p => p.exists);
  return profielen.length ? { streng: profielen.some(p => _isLeiding((p.data() || {}).rol)) } : null;
}
async function _bewaarPincode(uid, pin) {
  const zout = crypto.randomBytes(16).toString('hex');
  const afdruk = await _pincodeAfdruk(pin, zout);
  await _pincodeRef(uid).set({ zout, afdruk, fouten: 0, laatsteFout: 0, gezetOp: Date.now() });
  await _merkPincode(uid, true);
}
async function _wisPincode(uid) {
  await _pincodeRef(uid).delete();
  await _merkPincode(uid, false);
}
async function _merkPincode(uid, aan) {
  await Promise.all((await _profielenVan(uid)).filter(p => p.exists).map(p => p.ref.update({ pincode: aan })));
}

/** zetPincode — kies of wijzig je eigen pincode. Input: { pin } */
exports.zetPincode = onCall({ region: 'europe-west1' }, async (request) => {
  weigerPinSessie(request);
  weigerRondeSessie(request);
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
  _eisPincode(request.data?.pin);
  if (!(await _pincodeSlot(uid))) throw new HttpsError('permission-denied', 'Dit account heeft geen profiel. Vraag de beheerder.');
  await _bewaarPincode(uid, request.data.pin);
  return { success: true };
});

/** wisselPincode — inloggen. Input: { login, pin }. Output: { customToken } */
exports.wisselPincode = onCall({ region: 'europe-west1' }, async (request) => {
  const login = String(request.data?.login ?? '').trim().toLowerCase().slice(0, 120);
  const pin   = String(request.data?.pin ?? '').trim();
  if (!login) throw new HttpsError('invalid-argument', 'Vul je login in.');
  if (!/^\d{6}$/.test(pin)) throw new HttpsError('invalid-argument', 'De pincode bestaat uit zes cijfers.');
  // Eén antwoord voor "bestaat niet", "geen pincode" en "verkeerd": zo is niet
  // te raden wie er een account heeft.
  const klopNiet = () => new HttpsError('permission-denied', 'Login of pincode klopt niet. Heb je nog geen pincode, log dan in met je wachtwoord.');
  let uid;
  try { uid = (await getAuth().getUserByEmail(login.includes('@') ? login : login + EMAIL_SUFFIX)).uid; }
  catch (e) {
    if (e?.code === 'auth/user-not-found' || e?.code === 'auth/invalid-email') { await _pincodeAfdruk(pin, 'niemand'); throw klopNiet(); }
    throw e;
  }
  // De poging telt vóór het vergelijken, in een eigen transactie: zo glippen
  // er bij veel pogingen tegelijk niet meer dan vijf doorheen. (Een fout die
  // je IN een transactie gooit, draait ook de teller terug.)
  const nu = Date.now();
  const ref = _pincodeRef(uid);
  const slot = await _pincodeSlot(uid);
  if (!slot) { await _pincodeAfdruk(pin, 'niemand'); throw klopNiet(); }
  const vervallen = async () => {
    await _wisPincode(uid);
    return new HttpsError('resource-exhausted', 'Te vaak een verkeerde pincode: hij is vervallen. Log in met je wachtwoord en kies een nieuwe.');
  };
  const st = await fsVoor(false).runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const d = snap.data() || {};
    const fouten = slot.streng || nu - (d.laatsteFout || 0) < PINCODE_SLOT_MS ? (d.fouten || 0) : 0;
    if (fouten >= PINCODE_MAX_FOUT) return { slot: true };
    tx.update(ref, { fouten: fouten + 1, laatsteFout: nu });
    return { ...d, poging: fouten + 1 };
  });
  if (st?.slot && slot.streng) throw await vervallen();
  if (st?.slot) throw new HttpsError('resource-exhausted', 'Te vaak een verkeerde pincode. Probeer het over 15 minuten opnieuw, of log in met je wachtwoord.');
  const afdruk = await _pincodeAfdruk(pin, st ? st.zout : 'niemand');
  if (!st || !crypto.timingSafeEqual(Buffer.from(afdruk), Buffer.from(st.afdruk))) {
    if (st && slot.streng && st.poging >= PINCODE_MAX_FOUT) throw await vervallen();
    throw klopNiet();
  }
  await ref.update({ fouten: 0, laatsteFout: 0 });
  try { return { customToken: await getAuth().createCustomToken(uid) }; }
  catch (e) {
    console.error('wisselPincode: createCustomToken mislukt:', e);
    throw new HttpsError('internal', 'Inloggen mislukt, probeer het opnieuw.');
  }
});

exports.resetSpelerWachtwoord = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;

    // Stap 1: ingelogd?
    if (!auth?.uid) {
      throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    }

    // Stap 2: target-uid meegestuurd?
    const targetUid = data?.targetUid;
    if (!targetUid || typeof targetUid !== 'string') {
      throw new HttpsError('invalid-argument', 'targetUid ontbreekt of ongeldig.');
    }

    // v5.5.0 — WAT HIER MIS WAS. Deze functie las en schreef via
    // admin.firestore(), en dat is altijd de (default)-database. Een reset
    // vanuit het testbeheerscherm zette dus eersteLogin:true op het ECHTE
    // spelersdocument, waarna die speler bij zijn volgende bezoek aan de
    // gewone app ongevraagd het verplichte profielscherm kreeg. Testen
    // beschadigde zo productiedata. De helper fsVoor() bestond al en werd door
    // zestien andere functies gewoon gebruikt; hier was hij overgeslagen.
    const isTest = data?.isTest === true;
    const fs = fsVoor(isTest);

    // Stap 3: aanroeper is beheerder?
    const caller = await fs.doc(`spelers/${auth.uid}`).get();
    if (!caller.exists || caller.data().rol !== 'beheerder') {
      throw new HttpsError('permission-denied', 'Alleen een beheerder mag wachtwoorden resetten.');
    }

    // Stap 4: target-account bestaat?
    const target = await fs.doc(`spelers/${targetUid}`).get();
    if (!target.exists) {
      throw new HttpsError('not-found', 'Speler niet gevonden in database.');
    }

    // Stap 5: wachtwoord ophalen — gooit HttpsError('failed-precondition') als config ontbreekt.
    // Staat buiten de inner try/catch zodat die specifieke fout ongehinderd omhoog bubbelt.
    const initieelWachtwoord = await getInitieelWachtwoord(isTest);

    try {
      // Stap 6: Auth wachtwoord overschrijven
      await getAuth().updateUser(targetUid, { password: initieelWachtwoord });

      // Stap 7: eersteLogin:true zodat speler verplicht profielflow krijgt
      await fs.doc(`spelers/${targetUid}`).update({
        eersteLogin: true
      });
      // v6.18.0: de pincode gaat mee; de speler kiest een nieuwe bij het inloggen.
      await _wisPincode(targetUid);

      return {
        success: true,
        nieuwWachtwoord: initieelWachtwoord,
        message: `Wachtwoord van ${target.data().naam} gereset`
      };
    } catch (err) {
      console.error('resetSpelerWachtwoord fout:', err);
      throw new HttpsError('internal', 'Reset mislukt: ' + err.message);
    }
  }
);

/**
 * Voltooi de eerste-login. Zet het door de speler zelf gekozen wachtwoord en
 * handicap en markeert eersteLogin:false. Server-side via de Admin SDK, zodat er
 * GEEN auth/requires-recent-login kan optreden en er geen client-side reauth of
 * store.initieelWachtwoord nodig is (v3.0.4).
 *
 * Input:  { nieuwWachtwoord: string (>=6), hcp: number }
 * Output: { success: true } of throws HttpsError
 */
exports.voltooiEersteLogin = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;

    // Stap 1: ingelogd?
    if (!auth?.uid) {
      throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    }

    // Stap 2: invoer valideren
    const nieuwWachtwoord = data?.nieuwWachtwoord;
    if (typeof nieuwWachtwoord !== 'string' || nieuwWachtwoord.length < 6) {
      throw new HttpsError('invalid-argument', 'Wachtwoord moet minimaal 6 tekens zijn.');
    }
    const hcp = Math.round(Number(data?.hcp));
    if (!Number.isFinite(hcp) || hcp < -10 || hcp > 54) {
      throw new HttpsError('invalid-argument', 'Ongeldige handicap.');
    }

    // v6.18.0: vooraf keuren, zodat er bij een te makkelijke code niets half
    // gebeurt. Oude app-versies sturen geen pincode.
    const pincode = data?.pincode ?? null;
    if (pincode !== null) _eisPincode(pincode);

    // v5.5.0 — WAT HIER MIS WAS. Ook deze functie schreef via
    // admin.firestore() en dus altijd naar productie. Een speler die in /test/
    // het eerste-loginscherm invulde, kreeg eersteLogin:false én zijn nieuwe
    // handicap weggeschreven naar de ECHTE database. De testdatabase bleef op
    // eersteLogin:true staan, dus het scherm kwam elke keer terug — precies
    // het gedrag dat in de testomgeving werd gezien en in productie niet.
    const isTest = data?.isTest === true;

    // Stap 3: profiel bestaat en is daadwerkelijk een eerste-login?
    const spelerRef  = fsVoor(isTest).doc(`spelers/${auth.uid}`);
    const spelerSnap = await spelerRef.get();
    if (!spelerSnap.exists) {
      throw new HttpsError('not-found', 'Speler niet gevonden in database.');
    }
    if (spelerSnap.data().eersteLogin !== true) {
      // Idempotent: al voltooid. Geen fout — voorkomt vastlopen bij dubbele tik
      // of een herhaalde aanroep na een netwerk-hapering.
      return { success: true, alVoltooid: true };
    }

    try {
      // Stap 4: Auth-wachtwoord zetten (Admin SDK — geen recentheidseis)
      await getAuth().updateUser(auth.uid, { password: nieuwWachtwoord });

      if (pincode !== null && await _pincodeSlot(auth.uid)) await _bewaarPincode(auth.uid, pincode);   // v6.18.0

      // Stap 5: profiel bijwerken — hcp + eersteLogin:false
      await spelerRef.update({ hcp, eersteLogin: false });

      return { success: true };
    } catch (err) {
      console.error('voltooiEersteLogin fout:', err);
      throw new HttpsError('internal', 'Voltooien mislukt: ' + err.message);
    }
  }
);

// ============================================================
//  v6.9.0 (route stap 2b) — DE REKENREGELS VAN ÉÉN PARTIJ
// ------------------------------------------------------------
//  Letterlijk uit verwerkPartijUitslag gehaald, zodat het verwerken van een
//  partij en het narekenen uit het logboek (narekenenLadder) dezelfde regels
//  gebruiken en nooit uit elkaar kunnen lopen. Rekent alleen; schrijft niets.
//  Geeft de werklijst ná de partij (plek, partijen, gewonnen per lid), de
//  plekken ervoor, de eindstandregels, de verwerkte partijtjes, en of er
//  niets te verschuiven was (leeg).
// ============================================================
function rekenPartijDoor({ leden, standen, cfg, partijSpelers, matchups, eindstand, naamVanUid = {} }) {
  // Werklijst: huidige (publieke, dus al activiteits-gecorrigeerde) positie
  // per speler, schoongetrokken naar 1..N.
  let werklijst = leden.map(uid => {
    const st = standen[uid] || {};
    return { uid, rank: st.rank || 0, partijen: st.partijen || 0, gewonnen: st.gewonnen || 0 };
  });
  werklijst.sort((a, b) => {
    const ra = a.rank > 0 ? a.rank : Infinity;
    const rb = b.rank > 0 ? b.rank : Infinity;
    return ra - rb || (a.uid < b.uid ? -1 : 1);
  });
  werklijst.forEach((s, i) => { s.rank = i + 1; });
  const voorRankMap = {}; werklijst.forEach(s => { voorRankMap[s.uid] = s.rank; });

  // ────────────────────────────────────────────────────────
  //  v5.7.0 — TAK 2: eindstand (Amerikaantje / High-Low)
  // ────────────────────────────────────────────────────────
  const eindstandRegels = [];
  if (eindstand) {
    // v5.7.1: bij High-Low leidt de SERVER de teams af uit de spelersvolgorde
    // in het partij-document (slot 1+2 tegen 3+4). De client stuurt alleen
    // nog wie er won. Voorheen kwam de teamindeling van de client en werd die
    // voor waar aangenomen — een gemanipuleerde app kon zichzelf dan in het
    // winnende team zetten.
    let deelnemers;
    if (eindstand.speltype === 'highlow') {
      const uids = (partijSpelers || []).map(sp => sp && sp.uid).filter(Boolean);
      if (uids.length !== 4) {
        throw new HttpsError('failed-precondition', 'High-Low vereist precies vier spelers.');
      }
      deelnemers = uids.map((uid, i) => ({ uid, team: i < 2 ? 0 : 1 }));
    } else {
      deelnemers = Array.isArray(eindstand.posities) ? eindstand.posities : [];
    }

    // Gasten tellen niet mee voor de ladder; ze houden wel hun plek in de
    // uitslag, zodat de verschuiving van de anderen klopt.
    const isGast = u => typeof u === 'string' && u.startsWith('gast_');

    let deltas;
    if (eindstand.speltype === 'amerikaantje') {
      deltas = verschuivingAmerikaantje(deelnemers.map(d => d.positie));
    } else if (eindstand.speltype === 'highlow') {
      const w = (eindstand.winnendTeam === 0 || eindstand.winnendTeam === 1)
        ? eindstand.winnendTeam : null;
      deltas = verschuivingHighlow(deelnemers.map(d => d.team), w);
    } else if (NIEUWE_SPELVORMEN.includes(eindstand.speltype)) {
      // v5.51.0: iedereen uit de partij moet in de eindstand staan, precies
      // één keer, en het aantal moet bij de spelvorm passen.
      const [min, max] = SPELERS_PER_SPELVORM[eindstand.speltype];
      const inPartij = (partijSpelers || []).map(sp => sp && sp.uid).filter(Boolean);
      const uniek = new Set(deelnemers.map(d => d && d.uid));
      if (inPartij.length < min || inPartij.length > max
          || deelnemers.length !== inPartij.length || uniek.size !== inPartij.length) {
        throw new HttpsError('invalid-argument', 'Eindstand past niet bij deze partij.');
      }
      deltas = verschuivingPosities(deelnemers.map(d => d.positie));
    } else {
      throw new HttpsError('invalid-argument', 'Onbekend speltype.');
    }
    if (!deltas) {
      throw new HttpsError('invalid-argument', 'Ongeldige eindstand voor dit speltype.');
    }

    // De opgegeven spelers moeten overeenkomen met het partij-document.
    const uitPartij = new Set((partijSpelers || []).map(sp => sp.uid));
    for (const d of deelnemers) {
      if (!d?.uid || !uitPartij.has(d.uid)) {
        throw new HttpsError('invalid-argument', 'Eindstand hoort niet bij deze partij.');
      }
    }

    const zetten = [];
    deelnemers.forEach((d, i) => {
      if (isGast(d.uid)) return;
      const s = werklijst.find(x => x.uid === d.uid);
      if (!s) return;                       // geen ladderlid (meer) -> overslaan
      s.partijen++;
      if (eindstand.speltype === 'amerikaantje' || NIEUWE_SPELVORMEN.includes(eindstand.speltype)) {
        // v5.51.0: ook bij de nieuwe spelvormen is "gewonnen" = op plek 1.
        if (winstAmerikaantje(deelnemers.map(x => x.positie))[i]) s.gewonnen++;
      } else if (deltas[i] > 0) {
        s.gewonnen++;
      }
      if (deltas[i] !== 0) zetten.push({ uid: d.uid, delta: deltas[i] });
      eindstandRegels.push({
        uid: d.uid,
        naam: naamVanUid[d.uid] || d.uid,
        positie: d.positie ?? null,
        team: d.team ?? null,
        delta: deltas[i],
      });
    });

    verschuifAllemaal(werklijst, zetten);
  }

  // Verwerk elke matchup — EXACT dezelfde formules als het oude systeem.
  const verwerkt = [];
  for (const mu of matchups) {
    const { spelerAUid, spelerBUid, winnaarUid } = mu || {};
    if (!spelerAUid || !spelerBUid || !winnaarUid) continue;
    const verliezerUid = winnaarUid === spelerAUid ? spelerBUid : spelerAUid;
    const isGast = u => typeof u === 'string' && u.startsWith('gast_');
    if (isGast(spelerAUid) || isGast(spelerBUid)) continue;
    const sw = werklijst.find(s => s.uid === winnaarUid);
    const sv = werklijst.find(s => s.uid === verliezerUid);
    if (!sw || !sv) continue;

    sw.partijen++; sv.partijen++; sw.gewonnen++;
    const swRank = sw.rank, svRank = sv.rank;
    const n = werklijst.length;
    let newWrank, newVrank;
    if (swRank > svRank) {
      newWrank = Math.max(1, swRank - cfg.laagStijg);
      const verschil = swRank - svRank;
      newVrank = (cfg.verliezerNaarWinnaar && verschil <= cfg.drempel) ? swRank : svRank + cfg.laagZak;
    } else {
      newWrank = Math.max(1, swRank - cfg.hoogStijg);
      newVrank = svRank + cfg.hoogZak;
    }

    // v5.1.0: begrenzen op de ladderlengte. De verliezer kon tot nu toe op
    // positie N+1 belanden als hij al onderaan stond (svRank + zak > N).
    // Dat viel niet op zolang er daarna toch op score werd hersorteerd en
    // hernummerd; nu een partij alleen nog de posities verschuift, zou er
    // een spookplek ontstaan en zou een speler zonder positie achterblijven.
    newWrank = Math.min(n, Math.max(1, newWrank));
    newVrank = Math.min(n, Math.max(1, newVrank));
    // Botsen ze na het begrenzen (mogelijk bij een ladder van 2 spelers of
    // een stijging van 0), dan wijkt de verliezer een plek: de winnaar mag
    // nooit onder de verliezer eindigen.
    if (newWrank === newVrank) {
      if (newVrank < n) newVrank += 1;
      else if (newWrank > 1) newWrank -= 1;
    }
    const gereserveerd = new Set([newWrank, newVrank]);
    const beschikbaar = [];
    for (let r = 1; r <= n; r++) if (!gereserveerd.has(r)) beschikbaar.push(r);
    werklijst.filter(s => s.uid !== sw.uid && s.uid !== sv.uid)
      .sort((a, b) => a.rank - b.rank)
      .forEach((s, i) => { s.rank = beschikbaar[i]; });
    sw.rank = newWrank; sv.rank = newVrank;

    verwerkt.push({ winnaarUid, verliezerUid, spelerAUid, spelerBUid });
  }
  const leeg = verwerkt.length === 0 && eindstandRegels.length === 0;
  // De positie na de matchups IS de nieuwe positie. Geen hersortering op
  // score meer nodig, want er komt niets meer bovenop.
  // v6.2.0: behalve "zonder partijen onderaan", als die voor deze ladder aan staat.
  if (!leeg) {
    zonderPartijenOnderaan([...werklijst].sort((a, b) => a.rank - b.rank), cfg.zonderPartijenOnderaan === true)
      .forEach((s, i) => { s.rank = i + 1; });
  }
  return { werklijst, voorRankMap, eindstandRegels, verwerkt, leeg };
}

// ============================================================
//  UITSLAGVALIDATIE — v5.0.0 (punt 2)
// ------------------------------------------------------------
//  WAT ER MIS WAS (v4.2.0): verwerkPartijUitslag controleerde alleen "zit je
//  in deze ladder" en geloofde daarna klakkeloos welke winnaar de client
//  meestuurde. Er werd geen partij opgezocht, niet gecontroleerd of de
//  aanroeper meespeelde, en niets tegen dubbel verwerken gedaan. Iemand met de
//  browserconsole kon zichzelf daarmee in een paar aanroepen op plek 1 zetten.
//
//  WAT ER BEWUST NIET VERANDERT: scores invullen blijft optioneel. Je kunt nog
//  steeds een partij starten en meteen naar het uitslagscherm om de winnaar
//  aan te wijzen. De server rekent de uitslag dus NIET dwingend na.
//
//  WAT ER WEL WORDT GECONTROLEERD:
//   a. De partij bestaat (op partijId, in de nieuwe partijen-subcollectie of
//      in de oude actievePartijen-array). Verzinnen kan niet meer.
//   b. De doorgegeven matchups komen overeen met de matchups zoals ze bij het
//      starten zijn vastgelegd. Een andere tegenstander opgeven kan niet meer.
//   c. De aanroeper speelde zelf mee (of is coordinator/beheerder). Andermans
//      partij afsluiten kan niet meer.
//   d. De partij is nog niet eerder verwerkt (ladders/{id}/verwerkt/{partijId}).
//      Een netwerkhapering + retry telt de partij niet meer dubbel.
//   e. Staan er scores die de match onmiskenbaar beslissen, dan moet de
//      opgegeven winnaar daarmee overeenkomen. Zijn er geen scores, of is het
//      gelijkspel, dan telt gewoon de keuze van de speler — precies zoals nu.
//
//  Wat overblijft is een speler die een écht gespeelde partij verkeerd
//  rapporteert. Dat is geen technisch probleem meer maar een sociaal, en
//  hoort bij de bewuste keuze dat scores optioneel zijn. Daarom leggen we
//  vast wie de uitslag indiende (`gerapporteerdDoor`) en kan de coordinator
//  hem terugdraaien met `draaiPartijTerug`.
// ============================================================

// Haal de partij op: eerst uit de nieuwe subcollectie (v5.0.0), anders uit de
// oude actievePartijen-array in het ladderdocument. Tijdens de dubbel-schrijven
// -periode bestaan beide; daarna alleen nog de subcollectie.
async function _zoekPartij(fs, ladderRef, ladderData, partijId) {
  try {
    const snap = await ladderRef.collection('partijen').doc(partijId).get();
    if (snap.exists) return { partij: snap.data(), bron: 'subcollectie' };
  } catch (e) { /* val terug op de array */ }
  const arr = Array.isArray(ladderData.actievePartijen) ? ladderData.actievePartijen : [];
  const p = arr.find(x => x && x.partijId === partijId);
  return p ? { partij: p, bron: 'array' } : { partij: null, bron: null };
}

// Scores van een partij ophalen als { uid: [hole0, hole1, ...] }.
// v5.0.0 schrijft per speler een document met een holes-map; oudere partijen
// hebben de scores nog als array in het partij-object zelf.
async function _leesPartijScores(ladderRef, partijId, partij) {
  const uit = {};
  try {
    const snap = await ladderRef.collection('partijen').doc(partijId).collection('scores').get();
    snap.forEach(d => {
      const holes = (d.data() || {}).holes || {};
      const arr = [];
      for (const [k, v] of Object.entries(holes)) {
        const i = parseInt(k, 10);
        if (Number.isInteger(i) && i >= 0) arr[i] = (v === undefined ? null : v);
      }
      uit[d.id] = arr;
    });
  } catch (e) { /* val terug op de oude structuur */ }
  if (Object.keys(uit).length === 0 && partij && partij.scores) {
    for (const [uid, arr] of Object.entries(partij.scores)) {
      if (Array.isArray(arr)) uit[uid] = arr;
    }
  }
  return uit;
}

// ────────────────────────────────────────────────────────────
//  v5.8.0 — Node-port van slagenPerHole() uit js/hcp.js.
//  LET OP: deze functie MOET gelijk blijven aan die in js/hcp.js. Wijkt hij
//  af, dan weigert de server een winnaar die de app wel als winnaar toont.
//  Sinds v5.8.0 kan een partij afspreken dat de slagen niet op de laagste
//  stroke-indexen vallen maar daar net achter (hcpPlaatsing = 'vanaf').
//  De slagen horen bij stroke-indexnummers, niet bij "de zwaarste gespeelde
//  holes": speel je negen holes, dan liggen niet alle stroke-indexen op de
//  kaart en vang je maar een deel van de slagen op.
// ────────────────────────────────────────────────────────────
function _slagenPerHole(totaalSlagen, holes, plaatsing) {
  const lijst = Array.isArray(holes) ? holes : [];
  const H = lijst.length;
  const uit = new Array(H).fill(0);
  const n = Math.max(0, Math.round(Number(totaalSlagen) || 0));
  if (H === 0 || n === 0) return uit;
  if (plaatsing === 'vanaf') {
    const perSi = new Array(H + 1).fill(0);
    for (let k = 0; k < n; k++) perSi[((n + k) % H) + 1]++;
    for (let i = 0; i < H; i++) {
      const si = Number(lijst[i] && lijst[i].si);
      if (Number.isFinite(si) && si >= 1 && si <= H) uit[i] = perSi[si];
    }
    return uit;
  }
  const eerste = Math.min(n, H);
  const tweede = Math.max(0, n - H);
  for (let i = 0; i < H; i++) {
    const si = Number(lijst[i] && lijst[i].si);
    if (!Number.isFinite(si)) continue;
    uit[i] = (si <= eerste ? 1 : 0) + (si <= tweede ? 1 : 0);
  }
  return uit;
}

function _hcpPlaatsingVan(partij) {
  return partij && partij.hcpPlaatsing === 'vanaf' ? 'vanaf' : 'laag';
}

// Node-port van getHcpSlagenOpHole() uit js/ronde.js — identieke formule.
function _hcpSlagenOpHole(matchup, holes, holeIdx, plaatsing) {
  if (!holes[holeIdx]) return 0;
  return _slagenPerHole(matchup.hcpSlagen || 0, holes, plaatsing)[holeIdx] || 0;
}

// Node-port van berekenMatchStand() uit js/ronde.js — identieke formule,
// inclusief het "bevriezen" van de stand zodra de match beslist is.
// Retourneert { standA, gespeeld }: standA > 0 = speler A staat voor.
function _berekenStand(matchup, holes, scoresA, scoresB, plaatsing) {
  let standA = 0, gespeeld = 0, beslissingsStand = null;
  const aUid = matchup.spelerA?.uid, bUid = matchup.spelerB?.uid;
  // Eenmalig uitrekenen: de verdeling is voor alle holes dezelfde.
  const slagenLijst = _slagenPerHole(matchup.hcpSlagen || 0, holes, plaatsing);
  for (let i = 0; i < holes.length; i++) {
    const sA = scoresA?.[i], sB = scoresB?.[i];
    if (sA === null || sA === undefined || sB === null || sB === undefined) continue;
    gespeeld++;
    const slagA = matchup.hcpOntvanger === aUid ? (slagenLijst[i] || 0) : 0;
    const slagB = matchup.hcpOntvanger === bUid ? (slagenLijst[i] || 0) : 0;
    const nettoA = sA - slagA, nettoB = sB - slagB;
    if (nettoA < nettoB) standA++;
    else if (nettoB < nettoA) standA--;
    const resterendNa = holes.length - gespeeld;
    if (beslissingsStand === null && Math.abs(standA) > resterendNa) beslissingsStand = standA;
  }
  return { standA: beslissingsStand !== null ? beslissingsStand : standA, gespeeld };
}

//  Input:  { ladderId, partijId, isTest, matchups: [{ spelerAUid, spelerBUid, winnaarUid }] }
//  Output: { success: true, changes: [...], alVerwerkt?: true }
exports.verwerkPartijUitslag = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');

    const ladderId  = data?.ladderId;
    const partijId  = data?.partijId;
    // v6.17.0: in de volgorde waarin ze beslist zijn; de scoreteksten van de app
    // (weergave.scores) schuiven mee, want die horen per plaats bij een partijtje.
    const _muIn   = Array.isArray(data?.matchups) ? data.matchups : [];
    const _teksten = Array.isArray(data?.weergave?.scores) ? data.weergave.scores : [];
    const _volgorde = volgordeVanBeslissen(_muIn.map((_, i) => _teksten[i]), false);
    const matchups  = _volgorde.map(i => _muIn[i]);
    // v5.7.0: tweede invoervorm. Amerikaantje/High-Low leveren geen onderlinge
    // partijen op maar een eindstand. Bewust in DEZELFDE functie: alles
    // eromheen — deelnemer-controle, één keer verwerken, prevRank, de
    // momentopname voor terugdraaien, het hernummeren — is dan gedeeld en
    // hoeft niet nagebouwd te worden.
    //   { speltype: 'amerikaantje', posities: [{uid, positie}] }
    //   { speltype: 'highlow', teams: [{uid, team}], winnendTeam: 0|1|null }
    const eindstand = data?.eindstand && typeof data.eindstand === 'object'
      ? data.eindstand : null;
    const isTest    = data?.isTest === true;
    if (!ladderId || typeof ladderId !== 'string') {
      throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');
    }
    if (!partijId || typeof partijId !== 'string') {
      throw new HttpsError('invalid-argument', 'partijId ontbreekt.');
    }
    // v6.7.0 (stap 1b): ook zonder partijtjes (alles overgeslagen) gaat de
    // aanroep door — de server sluit de partij dan af zonder standwijziging.
    // Tot nu deed de app dat zelf. Alleen WEERGAVE komt nog van de app: de
    // scoretekst per partijtje ("4&3") en de punten op de scorekaart.
    const weergave = data?.weergave && typeof data.weergave === 'object'
      ? { ...data.weergave, scores: _volgorde.map(i => _teksten[i] ?? null) } : null;

    const fs = fsVoor(isTest);
    const ladderRef = fs.collection('ladders').doc(ladderId);
    const verwerktRef = ladderRef.collection('verwerkt').doc(partijId);

    const [ladderSnap, callerSnap, verwerktSnap] = await Promise.all([
      ladderRef.get(),
      fs.collection('spelers').doc(auth.uid).get(),
      verwerktRef.get(),
    ]);
    if (!ladderSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');

    // (d) Idempotent — al verwerkt? Geef hetzelfde antwoord terug in plaats van
    // de partij nog een keer te laten meetellen.
    if (verwerktSnap.exists) {
      return { success: true, alVerwerkt: true,
               changes: verwerktSnap.data().changes || [],
               spelerRegels: verwerktSnap.data().spelerRegels || [] };
    }

    const ladderData = ladderSnap.data() || {};
    const callerRol  = callerSnap.exists ? callerSnap.data().rol : null;
    const isCoord    = callerRol === 'coordinator' || callerRol === 'beheerder';
    const spelerIds  = (ladderData.spelerIds || []).filter(id => typeof id === 'string' && id.length > 10);
    if (!spelerIds.includes(auth.uid) && !isCoord) {
      throw new HttpsError('permission-denied', 'Je zit niet in deze ladder.');
    }
    if (spelerIds.length === 0) throw new HttpsError('failed-precondition', 'Ladder heeft geen spelers.');

    // (a) Bestaat de partij?
    const { partij } = await _zoekPartij(fs, ladderRef, ladderData, partijId);
    if (!partij) {
      throw new HttpsError('not-found', 'Partij niet gevonden — mogelijk al afgesloten.');
    }

    // (c) Speelde de aanroeper zelf mee?
    const deelnemerUids = (partij.spelers || []).map(s => s && s.uid).filter(Boolean);
    if (!deelnemerUids.includes(auth.uid) && !isCoord) {
      throw new HttpsError('permission-denied', 'Alleen deelnemers kunnen deze partij afsluiten.');
    }

    // (b) Komen de doorgegeven matchups overeen met de vastgelegde matchups?
    const partijMatchups = Array.isArray(partij.matchups) ? partij.matchups : [];
    const paarSleutel = (x, y) => [x, y].sort().join('|');
    const bekendeParen = new Map();
    partijMatchups.forEach(m => {
      const a = m.spelerA?.uid, b = m.spelerB?.uid;
      if (a && b) bekendeParen.set(paarSleutel(a, b), m);
    });
    const holes = Array.isArray(partij.holes) ? partij.holes : [];
    const partijScores = await _leesPartijScores(ladderRef, partijId, partij);

    for (const mu of matchups) {
      const { spelerAUid, spelerBUid, winnaarUid } = mu || {};
      if (!spelerAUid || !spelerBUid || !winnaarUid) {
        throw new HttpsError('invalid-argument', 'Onvolledige matchup meegestuurd.');
      }
      const bron = bekendeParen.get(paarSleutel(spelerAUid, spelerBUid));
      if (!bron) {
        throw new HttpsError('failed-precondition', 'Deze matchup hoort niet bij deze partij.');
      }
      if (winnaarUid !== spelerAUid && winnaarUid !== spelerBUid) {
        throw new HttpsError('invalid-argument', 'De winnaar speelde niet in deze matchup.');
      }
      // (e) Alleen controleren als de scores de match onmiskenbaar beslissen.
      // Geen scores of gelijkspel -> de keuze van de speler telt, zoals bedoeld.
      const { standA, gespeeld } = _berekenStand(
        bron, holes,
        partijScores[bron.spelerA?.uid], partijScores[bron.spelerB?.uid],
        // v5.8.0: de partij bepaalt zelf waar de slagen vallen.
        _hcpPlaatsingVan(partij)
      );
      if (gespeeld > 0 && standA !== 0) {
        const uitScores = standA > 0 ? bron.spelerA?.uid : bron.spelerB?.uid;
        if (uitScores && uitScores !== winnaarUid) {
          throw new HttpsError(
            'failed-precondition',
            'De opgegeven winnaar klopt niet met de ingevulde scores. Pas de scorekaart aan of verwijder de scores.'
          );
        }
      }
    }

    // v6.6.3: de instellingen worden in de transactie hieronder vers gelezen.
    const standenCol = ladderRef.collection('standen');
    const puntenCol  = ladderRef.collection('punten');

    // Namen (alleen voor meldingen) mogen buiten de transactie.
    const spelersSnap = await Promise.all(spelerIds.map(uid => fs.collection('spelers').doc(uid).get()));

    // ════════════════════════════════════════════════════════
    // v6.6.3 — LEZEN, REKENEN EN SCHRIJVEN IN ÉÉN TRANSACTIE.
    // Gemeten 6 dec 2026 (emulator, code van 6.6.2 = live): twee partijen
    // tegelijk verwerkt → in 8 van 8 rondes wiste de laatste schrijver het
    // effect van de andere (beide spelers weer op 0 gespeeld, terwijl beide
    // partijen als verwerkt stonden). Hier lezen we stempel, ladderblad,
    // standen en punten IN de transactie en verhogen we `standVersie` op het
    // ladderblad. Twee gelijktijdige standwijzigingen botsen dan; Firestore
    // doet de tweede opnieuw, op de stand ná de eerste. Alle functies die de
    // stand schrijven doen dit sinds 6.6.3 zo (route, tussenstap).
    // ════════════════════════════════════════════════════════
    let _uitkomst;
    try {
      _uitkomst = await fs.runTransaction(async (tx) => {
    const partijRef = ladderRef.collection('partijen').doc(partijId);   // v6.7.0
    const [_vSnapT, _lSnapT, standenSnap, puntenVoorSnap, _pSnapT, _sSnapT] = await Promise.all([
      tx.get(verwerktRef), tx.get(ladderRef), tx.get(standenCol), tx.get(puntenCol),
      tx.get(partijRef), tx.get(partijRef.collection('scores')),
    ]);
    if (_vSnapT.exists) {
      const d = _vSnapT.data() || {};
      return { alVerwerkt: true, changes: d.changes || [], spelerRegels: d.spelerRegels || [] };
    }
    const cfg = { ...DEFAULT_LADDER_CONFIG, ...((_lSnapT.data() || {}).config || {}) };
    const standenMap = {}; standenSnap.forEach(d => { standenMap[d.id] = d.data(); });
    const naamVanUid = {};
    spelersSnap.forEach((s, i) => { naamVanUid[spelerIds[i]] = s.exists ? (s.data().naam || spelerIds[i]) : spelerIds[i]; });

    // ════════════════════════════════════════════════════════
    // v6.7.0 (route stap 1b) — DE SERVER SLUIT DE PARTIJ AF, IN ÉÉN KEER.
    // Tot nu verwerkte de server alleen de stand; daarna zette de app de
    // uitslag in de lijst, bewaarde een scorekaart, haalde de partij uit de
    // lopende lijst en gooide het partijblad weg — vier losse stappen. Viel het
    // toestel daartussen weg, dan was de stand verwerkt maar ontbrak de uitslag
    // (die telt voor de activiteit), of bleef de partij "lopend" (kaart L5).
    // Nu gebeurt alles in deze transactie; het partijblad blijft bewaard met
    // de uitslag erop. Telt de spelvorm niet mee, of zijn er geen partijtjes,
    // dan alleen het afsluiten, zonder standwijziging en zonder stempel.
    // ════════════════════════════════════════════════════════
    const partijT = _pSnapT.exists ? (_pSnapT.data() || {}) : partij;
    if (_pSnapT.exists && !partijLoopt(partijT)) {
      if (partijT.status === 'afgerond') return { alVerwerkt: true, changes: [], spelerRegels: [] };
      throw new HttpsError('failed-precondition', partijT.status === 'geannuleerd'
        ? 'Deze partij is geannuleerd.' : 'Deze partij is teruggedraaid.');
    }
    // De controles hierboven (buiten de transactie) keken naar dit blad. Is het
    // intussen gewijzigd (andere spelers, partijtjes of slagen), opnieuw laten doen.
    const _sleutelVan = (pp) => JSON.stringify({
      s: (pp.spelers || []).map(x => x && x.uid),
      m: (pp.matchups || []).map(m => [m?.spelerA?.uid ?? null, m?.spelerB?.uid ?? null, m?.hcpSlagen ?? null, m?.hcpOntvanger ?? null]),
      h: (pp.holes || []).length,
    });
    if (_sleutelVan(partijT) !== _sleutelVan(partij)) {
      throw new HttpsError('failed-precondition', 'De partij is net gewijzigd — probeer het opnieuw.');
    }
    const ladderT  = _lSnapT.data() || {};
    const speltype = eindstand ? String(partijT.speltype || eindstand.speltype || '') : 'matchplay';
    const telt     = spelvormTeltMee(cfg, speltype);

    const _tekst = (v, max = 40) => (typeof v === 'string' && v.length <= max) ? v : null;
    const _getal = (v) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 100000) ? v : null;
    const _scoreTeksten = Array.isArray(weergave?.scores) ? weergave.scores : [];
    const _scoreTekst = (i) => {
      const t = _scoreTeksten[i];
      return (typeof t === 'string' && t.length <= 12 && /^[0-9A-Za-z& ]+$/.test(t)) ? t : null;
    };
    const _paar = (x, y) => [x, y].sort().join('|');

    function sluitAf({ teltMee, standGewijzigd, stand = null }) {
      const nu = Date.now();
      const datum = new Date(nu).toLocaleDateString('nl-NL', { timeZone: 'Europe/Amsterdam' });
      const spelersP = (partijT.spelers || []).filter(sp => sp && sp.uid);
      const naam = (uid) => (spelersP.find(sp => sp.uid === uid) || {}).naam || naamVanUid[uid] || uid;
      const holesP = Array.isArray(partijT.holes) ? partijT.holes : [];

      // De uitslag in de lijst — dezelfde vorm als de app tot nu schreef.
      let uitslag;
      if (!eindstand) {
        uitslag = {
          datum, scoreTs: nu, baan: partijT.baan ?? null,
          spelers: spelersP.map(sp => sp.naam || naam(sp.uid)),
          spelerUids: spelersP.map(sp => sp.uid),
          partijId,
          matchups: matchups.map((mu, i) => ({
            a: naam(mu.spelerAUid), b: naam(mu.spelerBUid), winnaar: naam(mu.winnaarUid),
            ...(_scoreTekst(i) ? { score: _scoreTekst(i) } : {}),
          })),
          matchupUids: matchups.map(mu => ({ a: mu.spelerAUid, b: mu.spelerBUid, winnaar: mu.winnaarUid })),
          ...(teltMee ? {} : { teltMee: false }),
        };
      } else {
        // Gasten blijven uit de ontmoetingen (zie _schrijfSpelvormUitslag in de app).
        const echte = spelersP.map(sp => sp.uid).filter(u => !String(u).startsWith('gast_'));
        const paren = [];
        for (let i = 0; i < echte.length; i++)
          for (let j = i + 1; j < echte.length; j++) paren.push({ a: echte[i], b: echte[j] });
        const regels = speltype === 'highlow'
          ? spelersP.map((sp, i) => ({ uid: sp.uid, team: i < 2 ? 0 : 1 }))
          : (Array.isArray(eindstand.posities) ? eindstand.posities : [])
              .filter(d => d && spelersP.some(sp => sp.uid === d.uid))
              .map(d => ({ uid: d.uid, positie: Number.isInteger(d.positie) ? d.positie : null }));
        uitslag = {
          datum, scoreTs: nu, baan: partijT.baan ?? null, ladderId, partijId, speltype,
          spelers: spelersP.map(sp => sp.naam || naam(sp.uid)),
          spelerUids: echte, matchups: [], matchupUids: paren, eindstand: regels,
          ...(teltMee ? {} : { teltMee: false }),
        };
      }

      // De scorekaart (collectie `uitslagen`, 30 dagen) — de scores leest de
      // server zelf uit de scorebladen; van de app alleen de punten.
      const kaartScores = {};
      _sSnapT.forEach(d => {
        const h = (d.data() || {}).holes || {};
        const arr = new Array(holesP.length).fill(null);
        for (const [k, v] of Object.entries(h)) {
          const i = parseInt(k, 10);
          if (Number.isInteger(i) && i >= 0 && i < holesP.length) arr[i] = (v === undefined ? null : v);
        }
        kaartScores[d.id] = arr;
      });
      if (!Object.keys(kaartScores).length && partijT.scores && typeof partijT.scores === 'object') {
        for (const [u, arr] of Object.entries(partijT.scores)) if (Array.isArray(arr)) kaartScores[u] = arr.map(v => v ?? null);
      }
      const kaart = {
        type: eindstand ? speltype : 'partij', ladderId, partijId,
        datum: new Date(nu).toISOString(), timestamp: nu, baan: partijT.baan ?? null,
        holes: holesP, spelerIds: spelersP.map(sp => sp.uid), scores: kaartScores,
      };
      const punten = (weergave && typeof weergave.punten === 'object' && weergave.punten) || {};
      const bonus  = (weergave && typeof weergave.bonus === 'object' && weergave.bonus) || null;
      if (!eindstand) {
        kaart.spelers = spelersP.map(sp => ({ naam: sp.naam || naam(sp.uid), hcp: sp.partijHcp ?? null }));
        const uitslagVan = {};
        matchups.forEach((mu, i) => { uitslagVan[_paar(mu.spelerAUid, mu.spelerBUid)] = { w: mu.winnaarUid, t: _scoreTekst(i) }; });
        kaart.matchups = (partijT.matchups || []).map(m => {
          const x = uitslagVan[_paar(m?.spelerA?.uid, m?.spelerB?.uid)];
          return {
            a: m?.spelerA?.naam ?? null, b: m?.spelerB?.naam ?? null,
            hcpSlagen: m?.hcpSlagen ?? null, hcpOntvanger: m?.hcpOntvanger ?? null,
            winnaar: x ? naam(x.w) : null, ...(x && x.t ? { score: x.t } : {}),
          };
        });
      } else if (speltype === 'highlow') {
        kaart.spelers = spelersP.map(sp => ({ naam: sp.naam || naam(sp.uid), hcp: sp.partijHcp ?? null }));
        const tp = Array.isArray(weergave?.teamPunten) ? weergave.teamPunten : [];
        const tn = Array.isArray(weergave?.teamNamen) ? weergave.teamNamen : [];
        kaart.teams = [0, 1].map(ti => {
          const ids = spelersP.slice(ti * 2, ti * 2 + 2).map(sp => sp.uid);
          return { team: ti + 1, spelerIds: ids,
            namen: ids.map((u, k) => _tekst(Array.isArray(tn[ti]) ? tn[ti][k] : null) || naam(u)),
            punten: _getal(tp[ti]) ?? 0 };
        });
      } else {
        kaart.spelers = spelersP.map(sp => ({
          naam: sp.naam || naam(sp.uid), hcp: sp.partijHcp ?? null, punten: _getal(punten[sp.uid]) ?? 0,
          ...(bonus ? { bonus: _getal(bonus[sp.uid]) ?? 0 } : {}),
        }));
      }

      // Het partijblad: afgerond, met de uitslag erop. Een partij van vóór
      // v5.0.0 (alleen in de lopende lijst) krijgt hier alsnog een blad.
      const { scores: _zonderScores, ...metaT } = partijT;
      tx.set(partijRef, {
        ...(_pSnapT.exists ? {} : { ...metaT, ladderId }),
        status: 'afgerond', afgerondOp: nu, afgerondDoor: auth.uid, uitslag,
        ...(teltMee ? {} : { teltMee: false }),
      }, { merge: true });
      tx.set(fs.collection('uitslagen').doc(partijId), kaart);

      // De uitslag in de lijst en de partij uit de lopende lijst, in één
      // schrijfactie op het ladderblad (met standVersie, zie 6.6.3).
      const uitslagenT = Array.isArray(ladderT.uitslagen) ? ladderT.uitslagen : [];
      const lopendT    = Array.isArray(ladderT.actievePartijen) ? ladderT.actievePartijen : [];
      const upd = { standVersie: FieldValue.increment(1) };
      if (!uitslagenT.some(u => u && u.partijId === partijId)) upd.uitslagen = [uitslag, ...uitslagenT];
      if (lopendT.some(x => x && x.partijId === partijId)) {
        upd.actievePartijen = lopendT.filter(x => !(x && x.partijId === partijId));
      }
      _logGebeurtenis(tx, ladderRef, ladderT, {
        soort: 'partij', door: auth.uid, partijId, speltype, teltMee, standGewijzigd,
        matchupUids: uitslag.matchupUids, ...(eindstand ? { eindstand: uitslag.eindstand } : {}),
        // v6.8.0: alles om deze partij later na te rekenen — de regels en de
        // leden van dit moment, en de stand erna (als controlepunt).
        regels: {
          laagStijg: cfg.laagStijg, laagZak: cfg.laagZak, hoogStijg: cfg.hoogStijg, hoogZak: cfg.hoogZak,
          verliezerNaarWinnaar: cfg.verliezerNaarWinnaar === true, drempel: cfg.drempel ?? null,
          zonderPartijenOnderaan: !!cfg.zonderPartijenOnderaan,   // (een schakelaar: altijd true of false)
        },
        leden: (ladderT.spelerIds || []).filter(id => typeof id === 'string'),
        ...(stand ? { stand } : {}),
        // v6.9.0: de invoer zelf, in de volgorde waarin de server hem verwerkte —
        // zo kan het narekenen deze partij precies zo opnieuw uitrekenen.
        invoer: {
          matchups: matchups.map(mu => ({ spelerAUid: mu.spelerAUid, spelerBUid: mu.spelerBUid, winnaarUid: mu.winnaarUid })),
          eindstand: eindstand ? {
            speltype: eindstand.speltype ?? null,
            ...(Array.isArray(eindstand.posities) ? { posities: eindstand.posities.map(d => ({ uid: d?.uid ?? null, positie: d?.positie ?? null })) } : {}),
            ...(eindstand.winnendTeam !== undefined ? { winnendTeam: eindstand.winnendTeam } : {}),
          } : null,
          spelers: (partijT.spelers || []).map(sp => sp && sp.uid).filter(Boolean),
        },
      });
      tx.update(ladderRef, upd);
      return uitslag;
    }

    if (!telt) {
      sluitAf({ teltMee: false, standGewijzigd: false });
      return { nietMeegeteld: true };
    }

    // v6.9.0: de rekenregels staan in rekenPartijDoor() — dezelfde als het
    // narekenen uit het logboek gebruikt.
    const { werklijst, voorRankMap, eindstandRegels, verwerkt, leeg } = rekenPartijDoor({
      leden: spelerIds, standen: standenMap, cfg, partijSpelers: partij.spelers || [],
      matchups, eindstand, naamVanUid,
    });
    if (leeg) {
      // v6.7.0: niets te verschuiven (alles overgeslagen, of alleen gasten) —
      // de partij wordt wel afgesloten.
      sluitAf({ teltMee: true, standGewijzigd: false });
      return { leeg: true };
    }

    // ────────────────────────────────────────────────────────
    //  v5.1.0: HIER GEBEURT GEEN ACTIVITEITSBEREKENING MEER.
    //
    //  Tot v5.0.1 werd na elke partij de activiteitscorrectie opnieuw op de
    //  score toegepast — terwijl de score waarop dat gebeurde die correctie al
    //  bevatte. Daardoor stapelde hij op: een actieve speler steeg elke partij
    //  een paar plekken extra, ook als hij verloor, en een inactieve speler
    //  zakte weg bij partijen waar hij niet eens aan meedeed.
    //
    //  Een partij verschuift nu uitsluitend volgens de win/verlies-regels.
    //  De activiteitscorrectie draait apart en periodiek — zie
    //  verwerkActiviteitPeriodiek. Zo staan de twee volledig los van elkaar.
    // ────────────────────────────────────────────────────────

    // Huidige punten inlezen — nodig om de partij later te kunnen terugdraaien
    // en om activiteitVerschuiving ongemoeid door te kunnen zetten.
    // v6.6.3: puntenVoorSnap is hierboven in de transactie gelezen.
    const puntenVoor = {}; puntenVoorSnap.forEach(d => { puntenVoor[d.id] = d.data(); });

    // (v6.9.0: "zonder partijen onderaan" past rekenPartijDoor() al toe.)
    const scores = werklijst.map(s => ({
      uid: s.uid,
      score: scoreVoorPositie(s.rank),
      partijen: s.partijen,
      gewonnen: s.gewonnen,
      // Boekhouding van de activiteitscorrectie blijft staan zoals hij was;
      // alleen verwerkActiviteitPeriodiek wijzigt die.
      verschuiving: puntenVoor[s.uid]?.activiteitVerschuiving ?? 0,
    }));
    const naRankMap = {}; werklijst.forEach(s => { naRankMap[s.uid] = s.rank; });

    const changes = verwerkt.map(m => ({
      winnaar: naamVanUid[m.winnaarUid], verliezer: naamVanUid[m.verliezerUid],
      wOud: voorRankMap[m.winnaarUid], wNieuw: naRankMap[m.winnaarUid],
      vOud: voorRankMap[m.verliezerUid], vNieuw: naRankMap[m.verliezerUid],
    }));

    // v5.7.0: bij een eindstand zijn er geen winnaar/verliezer-paren. Het
    // scherm krijgt dan één regel per speler met wat er werkelijk veranderde.
    const spelerRegels = eindstandRegels.map(r => ({
      naam: r.naam,
      positie: r.positie,
      team: r.team,
      oud: voorRankMap[r.uid] ?? null,
      nieuw: naRankMap[r.uid] ?? null,
    }));

    const batch = tx;   // v6.6.3: alle schrijfacties gaan via de transactie
    scores.forEach(s => {
      const publiekeRank = naRankMap[s.uid];
      batch.set(standenCol.doc(s.uid), {
        rank: publiekeRank, partijen: s.partijen, gewonnen: s.gewonnen,
        prevRank: voorRankMap[s.uid] ?? publiekeRank,
      }, { merge: true });
      batch.set(puntenCol.doc(s.uid), {
        score: s.score,
        basisScore: s.score,
        // v5.1.0: activiteitDelta bestaat niet meer als los getal in de score.
        // activiteitVerschuiving houdt bij hoeveel PLEKKEN de periodieke
        // verwerking al heeft toegepast, zodat die nooit opstapelt.
        activiteitVerschuiving: s.verschuiving,
        bijgewerkt: Date.now(),
      }, { merge: true });
    });

    // (d) Verwerkings-stempel. Dit document is tegelijk de idempotency-sleutel
    // (een tweede aanroep met hetzelfde partijId doet niets meer) én de
    // momentopname waarmee de coordinator de partij kan terugdraaien.
    //
    // ⚠ v5.12.7 — WAAROM `create` EN NIET `set`.
    // De controle bovenaan (d) leest het stempel aan het BEGIN, en dit schrijft
    // het pas honderden regels later weg. Daartussen zit al het echte werk:
    // partij zoeken, scores lezen, standen en punten lezen. Dat duurt.
    // Bevestigen twee spelers uit dezelfde flight in diezelfde seconde, dan zien
    // beide aanroepen "nog niet verwerkt" en verschoof de ladder TWEE keer —
    // `set` overschrijft het stempel immers zonder klagen. Het geval "na elkaar"
    // was in v5.7.0 al afgevangen; "tegelijk" niet.
    //
    // `create` weigert als het document er al is, en dan mislukt de HELE batch
    // — dus ook de standen- en puntenschrijfacties hierboven. Dat is precies de
    // bedoeling: de tweede aanroep schrijft niets. De opvang bij commit() zet
    // die weigering om in hetzelfde "al verwerkt"-antwoord als de tak bovenaan.
    // v6.5.7 maakte hier in dezelfde schrijfactie een snapshot "Vóór partij".
    // v6.16.0 (route stap 3b): weg. Snapshots zijn niet meer terug te zetten;
    // de stand vóór deze partij staat in het logboek (de regel ervóór) en in
    // dit stempel (voorStanden).
    batch.create(verwerktRef, {
      partijId,
      verwerktOp: Date.now(),
      gerapporteerdDoor: auth.uid,
      gerapporteerdDoorNaam: naamVanUid[auth.uid] || (callerSnap.exists ? callerSnap.data().naam : '') || auth.uid,
      matchups: verwerkt,
      changes,
      spelerRegels,
      // Momentopname vóór verwerking — voor draaiPartijTerug()
      voorStanden: Object.fromEntries(werklijst.map(s => [s.uid, {
        rank: voorRankMap[s.uid] ?? null,
        partijen: (standenMap[s.uid] || {}).partijen ?? 0,
        gewonnen: (standenMap[s.uid] || {}).gewonnen ?? 0,
        prevRank: (standenMap[s.uid] || {}).prevRank ?? null,
      }])),
      voorPunten: Object.fromEntries(Object.entries(puntenVoor).map(([uid, p]) => [uid, {
        score: p.score ?? null, basisScore: p.basisScore ?? null,
        activiteitVerschuiving: p.activiteitVerschuiving ?? null,
      }])),
      teruggedraaid: false,
    });

    // v6.7.0: afsluiten (uitslag, scorekaart, partijblad, lopende lijst,
    // logboek) en standVersie (6.6.3) — in dezelfde transactie.
    sluitAf({ teltMee: true, standGewijzigd: true,
      stand: [...werklijst].sort((a, b) => a.rank - b.rank)
        .map(x => ({ uid: x.uid, rank: x.rank, partijen: x.partijen, gewonnen: x.gewonnen })) });
    return { changes, spelerRegels };
      });
    } catch (e) {
      // Firestore geeft ALREADY_EXISTS (grpc-code 6) als create() een bestaand
      // document tegenkomt. Dan was een gelijktijdige aanroep ons voor; die
      // heeft de ladder al verschoven en zijn antwoord staat in het stempel.
      // Geef hetzelfde terug als de controle bovenaan zou hebben gedaan.
      const alBezet = e && (e.code === 6 || e.code === 'already-exists'
                        || /ALREADY_EXISTS/i.test(String(e.message || '')));
      if (!alBezet) throw e;
      const bestaand = await verwerktRef.get();
      // v6.7.0: alleen als het stempel er echt is. Anders was het een ander
      // document dat al bestond — dan de fout gewoon doorgeven in plaats van
      // stil "al verwerkt" te melden.
      if (!bestaand.exists) throw e;
      const d = bestaand.data() || {};
      return { success: true, alVerwerkt: true,
               changes: d.changes || [], spelerRegels: d.spelerRegels || [] };
    }
    if (_uitkomst.alVerwerkt) {
      return { success: true, alVerwerkt: true, changes: _uitkomst.changes, spelerRegels: _uitkomst.spelerRegels };
    }
    const { changes = [], spelerRegels = [] } = _uitkomst;

    // v5.40.0: het tijdelijke gastprofiel van deze ronde opruimen. De partij is
    // verwerkt, dus de QR-code hoort niets meer te openen — en een profiel dat
    // blijft slingeren is precies hoe die dingen zich opstapelen.
    // Mislukt het, dan is dat geen reden om de uitslag te laten mislukken: de
    // QR werkt sowieso niet meer, want wisselRondeSleutel kijkt of de partij
    // nog LOOPT.
    try { await fs.collection('spelers').doc('rondegast_' + partijId).delete(); }
    catch (e) { console.warn('gastprofiel opruimen mislukt:', e?.message); }
    // v5.49.0: en de tijdelijke profielen van de spelerscode (één per gekozen
    // naam). Zelfde regel: mislukt dit, dan gaat de uitslag gewoon door.
    try {
      const rest = await fs.collection('spelers').where('partijId', '==', partijId).get();
      await Promise.all(rest.docs
        .filter(d => d.id.startsWith('rondespeler_') && d.data()?.rondeGast === true)
        .map(d => d.ref.delete()));
    } catch (e) { console.warn('spelersprofielen opruimen mislukt:', e?.message); }
    // v6.7.0: de gastprofielen hierboven ook bij een partij die niet meetelt of
    // zonder partijtjes — die keerde tot nu eerder terug.
    if (_uitkomst.leeg) return { success: true, changes: [] };
    if (_uitkomst.nietMeegeteld) return { success: true, changes: [], nietMeegeteld: true };

    // v6.5.6 maakte hier na de commit een snapshot "Na partij: …", v6.5.7 tot
    // en met 6.15.3 een "Vóór partij: …" in de schrijfactie; sinds 6.16.0 geen
    // (het logboek heeft die stand). snapshotGemaakt blijft in het antwoord:
    // de app van v6.5.6 maakt dan zelf geen snapshot.
    return { success: true, changes, spelerRegels, snapshotGemaakt: true };
  }
);

// ============================================================
//  v6.7.0 (route stap 1b) — DE PARTIJ VIA DE SERVER: STARTEN, WIJZIGEN,
//  ANNULEREN
// ------------------------------------------------------------
//  Tot nu schreef de app het partijblad, de scorebladen en de regel in de
//  lopende lijst zelf, en de controle "zit iemand al in een partij" gebeurde
//  op de kopie van het toestel (kaart L1, L3, L4, L6). Nu stelt de app de
//  partij samen (dat is invoer: spelers, partijtjes, holes, handicapafspraak)
//  en controleert en schrijft de server, alles in één transactie op het
//  ladderblad. De scores blijven invoer van de spelers (scorebladen).
// ============================================================
const PARTIJ_ID_VORM = /^[A-Za-z0-9_-]{3,80}$/;

// Controleert de vorm van een partij die de app stuurt en geeft een schone
// kopie terug (zonder scores en zonder velden die met _ beginnen: dat zijn
// tijdelijke schermgegevens).
function _schonePartij(invoer, ladderId, spelerIds) {
  const fout = (m) => { throw new HttpsError('invalid-argument', m); };
  if (!invoer || typeof invoer !== 'object' || Array.isArray(invoer)) fout('Partij ontbreekt.');
  if (JSON.stringify(invoer).length > 60000) fout('Partij is te groot.');
  const partijId = invoer.partijId;
  if (typeof partijId !== 'string' || !PARTIJ_ID_VORM.test(partijId)) fout('Ongeldig partijnummer.');
  const spelers = Array.isArray(invoer.spelers) ? invoer.spelers : [];
  if (spelers.length < 1 || spelers.length > 8) fout('Een partij heeft 1 tot 8 spelers.');
  const uids = spelers.map(sp => sp && sp.uid);
  if (uids.some(u => typeof u !== 'string' || !u)) fout('Een speler zonder nummer.');
  if (new Set(uids).size !== uids.length) fout('Een speler staat twee keer in de partij.');
  const leden = new Set(spelerIds);
  const buiten = spelers.find(sp => !leden.has(sp.uid) && !String(sp.uid).startsWith('gast_'));
  if (buiten) fout(`${buiten.naam || 'Een speler'} zit niet in deze ladder.`);
  const holes = Array.isArray(invoer.holes) ? invoer.holes : [];
  if (holes.length < 1 || holes.length > 18) fout('Een partij heeft 1 tot 18 holes.');
  const matchups = Array.isArray(invoer.matchups) ? invoer.matchups : [];
  for (const m of matchups) {
    if (!m || !uids.includes(m?.spelerA?.uid) || !uids.includes(m?.spelerB?.uid)) {
      fout('Een partijtje met een speler die niet in de partij zit.');
    }
  }
  const schoon = {};
  for (const [k, v] of Object.entries(invoer)) {
    if (k === 'scores' || k.startsWith('_') || v === undefined) continue;
    schoon[k] = v;
  }
  schoon.ladderId = ladderId;
  const genest = zoekGenesteLijsten(schoon);
  if (genest.length) fout('Partij bevat een lijst binnen een lijst (' + genest.join(', ') + ').');
  return schoon;
}

const _legeHoles = (n) => { const m = {}; for (let i = 0; i < n; i++) m[String(i)] = null; return m; };

// "Zit iemand al in een lopende partij?" — over alle ladders, behalve de partij
// zelf. De ladder van deze partij komt uit de transactie (vers), de andere van
// net daarvoor.
function _alInPartij(spelers, eigenId, lijsten) {
  for (const sp of spelers) {
    if (!sp || String(sp.uid).startsWith('gast_')) continue;
    for (const lijst of lijsten) {
      const hit = (lijst || []).find(x => x && x.partijId !== eigenId
        && (x.spelers || []).some(y => y && y.uid === sp.uid));
      if (hit) return sp;
    }
  }
  return null;
}

async function _partijContext(request) {
  weigerPinSessie(request);
  weigerRondeSessie(request);
  const { auth, data } = request;
  if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
  const ladderId = data?.ladderId;
  if (!ladderId || typeof ladderId !== 'string') throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');
  const fs = fsVoor(data?.isTest === true);
  const callerSnap = await fs.collection('spelers').doc(auth.uid).get();
  const rol = callerSnap.exists ? callerSnap.data().rol : null;
  const isCoord = rol === 'coordinator' || rol === 'beheerder';
  return { auth, data, ladderId, fs, isCoord, ladderRef: fs.collection('ladders').doc(ladderId) };
}

/**
 * startLadderPartij — v6.7.0. Input: { ladderId, isTest, partij }.
 * Maakt het partijblad (status actief), een leeg scoreblad per speler en de
 * regel in de lopende lijst, in één keer. Een tweede aanroep met hetzelfde
 * partijnummer (dubbele tik) doet niets.
 */
exports.startLadderPartij = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, ladderId, fs, isCoord, ladderRef } = await _partijContext(request);
    const andereLadders = await fs.collection('ladders').get();
    const res = await fs.runTransaction(async (tx) => {
      const lSnap = await tx.get(ladderRef);
      if (!lSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
      const ladderT = lSnap.data() || {};
      const spelerIds = (ladderT.spelerIds || []).filter(id => typeof id === 'string');
      if (!isCoord && !spelerIds.includes(auth.uid)) throw new HttpsError('permission-denied', 'Je zit niet in deze ladder.');
      const partij = _schonePartij(data?.partij, ladderId, spelerIds);
      const partijRef = ladderRef.collection('partijen').doc(partij.partijId);
      const pSnap = await tx.get(partijRef);
      const lopend = Array.isArray(ladderT.actievePartijen) ? ladderT.actievePartijen : [];
      if (pSnap.exists) {
        if (lopend.some(x => x && x.partijId === partij.partijId) && partijLoopt(pSnap.data())) return { alGestart: true };
        throw new HttpsError('already-exists', 'Deze partij bestaat al.');
      }
      const lijsten = [lopend, ...andereLadders.docs.filter(d => d.id !== ladderId).map(d => (d.data() || {}).actievePartijen)];
      const bezet = _alInPartij(partij.spelers, partij.partijId, lijsten);
      if (bezet) throw new HttpsError('failed-precondition', `${bezet.naam || 'Een speler'} zit al in een actieve partij.`);

      const nu = Date.now();
      const n = partij.holes.length;
      tx.set(partijRef, { ...partij, status: 'actief', aangemaakt: nu, gestartDoor: auth.uid,
        spelerUids: partij.spelers.map(sp => sp.uid) });
      partij.spelers.forEach(sp => {
        tx.set(partijRef.collection('scores').doc(sp.uid), { uid: sp.uid, naam: sp.naam || '', holes: _legeHoles(n), bijgewerkt: nu });
      });
      // De regel in de lopende lijst: het blad, met lege kaarten (de echte
      // scores staan op de scorebladen; zo heeft hij dezelfde vorm als altijd).
      const scores = {}; partij.spelers.forEach(sp => { scores[sp.uid] = new Array(n).fill(null); });
      tx.update(ladderRef, { actievePartijen: [...lopend, { ...partij, scores, timestamp: partij.timestamp || nu }] });
      return { gestart: true };
    });
    return { success: true, ...res };
  }
);

/**
 * wijzigLadderPartij — v6.7.0. Input: { ladderId, isTest, partij }.
 * Partij-instellingen of een handicap aanpassen tijdens de partij. Alleen een
 * speler van de partij of de coördinator, en alleen zolang hij loopt. De scores
 * van wie blijft, blijven staan (tot nu schreef de app ze opnieuw vanuit zijn
 * eigen kopie — een score die een flightgenoot net intikte kon verdwijnen);
 * vertrekkers' scorebladen gaan weg, nieuwkomers krijgen een lege kaart.
 */
exports.wijzigLadderPartij = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, ladderId, fs, isCoord, ladderRef } = await _partijContext(request);
    const andereLadders = await fs.collection('ladders').get();
    await fs.runTransaction(async (tx) => {
      const lSnap = await tx.get(ladderRef);
      if (!lSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
      const ladderT = lSnap.data() || {};
      const spelerIds = (ladderT.spelerIds || []).filter(id => typeof id === 'string');
      const partij = _schonePartij(data?.partij, ladderId, spelerIds);
      const partijRef = ladderRef.collection('partijen').doc(partij.partijId);
      const [pSnap, sSnap] = await Promise.all([tx.get(partijRef), tx.get(partijRef.collection('scores'))]);
      const lopend = Array.isArray(ladderT.actievePartijen) ? ladderT.actievePartijen : [];
      const regel = lopend.find(x => x && x.partijId === partij.partijId);
      const huidig = pSnap.exists ? (pSnap.data() || {}) : regel;
      if (!huidig || !regel || !partijLoopt(huidig)) {
        throw new HttpsError('failed-precondition', 'Deze partij loopt niet meer.');
      }
      const speeltMee = (huidig.spelers || []).some(sp => sp && sp.uid === auth.uid);
      if (!isCoord && !speeltMee) throw new HttpsError('permission-denied', 'Alleen een speler van deze partij of de coördinator.');
      const lijsten = [lopend, ...andereLadders.docs.filter(d => d.id !== ladderId).map(d => (d.data() || {}).actievePartijen)];
      const bezet = _alInPartij(partij.spelers, partij.partijId, lijsten);
      if (bezet) throw new HttpsError('failed-precondition', `${bezet.naam || 'Een speler'} zit al in een actieve partij.`);

      // v6.26.0: een tweetal waarvan de uitslag al is ingevuld komt niet terug
      // (de app bouwt de partijtjes opnieuw op); anders telt het twee keer.
      delete partij.ingevuldeParen;
      if (Array.isArray(huidig.ingevuldeParen) && huidig.ingevuldeParen.length) {
        partij.ingevuldeParen = huidig.ingevuldeParen;
        partij.matchups = (Array.isArray(partij.matchups) ? partij.matchups : [])
          .filter(m => !huidig.ingevuldeParen.includes([m.spelerA.uid, m.spelerB.uid].sort().join('|')));
      }

      const nu = Date.now();
      const n = partij.holes.length;
      const nieuw = new Set(partij.spelers.map(sp => sp.uid));
      const bestaand = new Set();
      sSnap.forEach(d => {
        bestaand.add(d.id);
        // Scorebladen die met _ beginnen (Wolf, Bingo Bango Bongo) horen bij de
        // partij, niet bij een speler: die blijven.
        if (!d.id.startsWith('_') && !nieuw.has(d.id)) { tx.delete(d.ref); return; }
        // Minder holes dan eerst: wat erachter stond eraf.
        const weg = {};
        Object.keys((d.data() || {}).holes || {}).forEach(k => {
          const i = parseInt(k, 10);
          if (!(Number.isInteger(i) && i >= 0 && i < n)) weg[`holes.${k}`] = FieldValue.delete();
        });
        if (Object.keys(weg).length) tx.update(d.ref, weg);
      });
      partij.spelers.forEach(sp => {
        if (!bestaand.has(sp.uid)) {
          tx.set(partijRef.collection('scores').doc(sp.uid), { uid: sp.uid, naam: sp.naam || '', holes: _legeHoles(n), bijgewerkt: nu });
        }
      });
      tx.set(partijRef, {
        ...partij, status: 'actief',
        aangemaakt: huidig.aangemaakt ?? nu, gestartDoor: huidig.gestartDoor ?? null,
        spelerUids: partij.spelers.map(sp => sp.uid), gewijzigdOp: nu, gewijzigdDoor: auth.uid,
      });
      const scores = {}; partij.spelers.forEach(sp => { scores[sp.uid] = new Array(n).fill(null); });
      tx.update(ladderRef, { actievePartijen: lopend.map(x =>
        (x && x.partijId === partij.partijId) ? { ...partij, scores, timestamp: regel.timestamp ?? nu } : x) });
    });
    return { success: true };
  }
);

// De tijdelijke gastprofielen van de QR-codes, net als bij afsluiten. Ook na
// Uitslag invullen (v6.26.0), als dat een lopende partij sluit.
async function _ruimRondeProfielenOp(fs, partijId) {
  try { await fs.collection('spelers').doc('rondegast_' + partijId).delete(); }
  catch (e) { console.warn('gastprofiel opruimen mislukt:', e?.message); }
  try {
    const rest = await fs.collection('spelers').where('partijId', '==', partijId).get();
    await Promise.all(rest.docs
      .filter(d => d.id.startsWith('rondespeler_') && d.data()?.rondeGast === true)
      .map(d => d.ref.delete()));
  } catch (e) { console.warn('spelersprofielen opruimen mislukt:', e?.message); }
}

/**
 * annuleerLadderPartij — v6.7.0. Input: { ladderId, isTest, partijId }.
 * Annuleren door een speler van de partij, of verwijderen in Beheer door de
 * coördinator. Het blad blijft bewaard met status "geannuleerd"; de regel gaat
 * uit de lopende lijst. Tot nu haalde annuleren alleen de regel weg en bleven
 * blad en scorebladen rondslingeren (kaart L6).
 */
exports.annuleerLadderPartij = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs, isCoord, ladderRef } = await _partijContext(request);
    const partijId = data?.partijId;
    if (typeof partijId !== 'string' || !PARTIJ_ID_VORM.test(partijId)) throw new HttpsError('invalid-argument', 'partijId ontbreekt.');
    const partijRef = ladderRef.collection('partijen').doc(partijId);
    const res = await fs.runTransaction(async (tx) => {
      const [lSnap, pSnap] = await Promise.all([tx.get(ladderRef), tx.get(partijRef)]);
      if (!lSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
      const ladderT = lSnap.data() || {};
      const lopend = Array.isArray(ladderT.actievePartijen) ? ladderT.actievePartijen : [];
      const regel = lopend.find(x => x && x.partijId === partijId);
      const blad = pSnap.exists ? (pSnap.data() || {}) : null;
      const bron = blad || regel;
      if (!bron) return { alWeg: true };
      if (blad && blad.status === 'geannuleerd' && !regel) return { alGeannuleerd: true };
      if (blad && (blad.status === 'afgerond' || blad.status === 'teruggedraaid')) {
        throw new HttpsError('failed-precondition', 'Deze partij is al afgesloten.');
      }
      const speeltMee = (bron.spelers || []).some(sp => sp && sp.uid === auth.uid);
      if (!isCoord && !speeltMee) throw new HttpsError('permission-denied', 'Alleen een speler van deze partij of de coördinator.');
      const nu = Date.now();
      const { scores: _weg, ...meta } = bron;
      tx.set(partijRef, { ...(blad ? {} : { ...meta, ladderId: ladderRef.id }),
        status: 'geannuleerd', geannuleerdOp: nu, geannuleerdDoor: auth.uid }, { merge: true });
      if (regel) tx.update(ladderRef, { actievePartijen: lopend.filter(x => !(x && x.partijId === partijId)) });
      return { geannuleerd: true };
    });
    await _ruimRondeProfielenOp(fs, partijId);
    return { success: true, ...res };
  }
);

// ============================================================
//  v6.8.0 (route stap 2a) — LEDEN, PLEK EN INTEGRITEIT VIA DE SERVER
// ------------------------------------------------------------
//  Tot nu wijzigden acht handelingen in de app zelf de stand (speler
//  registreren, toevoegen, verwijderen, Beheer › spelers van een ladder, plek
//  verschuiven, integriteit herstellen, rangen hernummeren). Buiten het
//  logboek om — dan kan stap 2 de stand niet narekenen. Nu gaan ze hierlangs,
//  elk in één transactie op het ladderblad (standVersie) met een logboekregel.
//
//  Nummering: alleen LEDEN (spelerIds) krijgen een plek 1..N, op volgorde van
//  hun huidige plek; zonder plek achteraan, op uid. Tot nu telde het
//  hernummeren in de app ook de standen van oud-leden mee.
// ============================================================
function _sorteerOpRang(uids, standen) {
  return [...uids].sort((a, b) => {
    const ra = (standen[a] && standen[a].rank > 0) ? standen[a].rank : Infinity;
    const rb = (standen[b] && standen[b].rank > 0) ? standen[b].rank : Infinity;
    return ra - rb || (a < b ? -1 : 1);
  });
}
// De stand na een handeling, zoals hij in het logboek komt: per lid plek en
// tellers. Wie in `nul` staat, begint met tellers op 0.
function _standRegels(volgorde, standen, nul = []) {
  return volgorde.map((uid, i) => ({
    uid, rank: i + 1,
    partijen: nul.includes(uid) ? 0 : ((standen[uid] || {}).partijen || 0),
    gewonnen: nul.includes(uid) ? 0 : ((standen[uid] || {}).gewonnen || 0),
  }));
}
function _uidLijst(v) {
  return Array.isArray(v)
    ? [...new Set(v.filter(u => typeof u === 'string' && u.length >= 3 && u.length <= 200))]
    : [];
}

// v6.12.0 (route stap 4b): het lid-worden en vertrekken als bouwsteen, zodat
// het aan- en uitvinken in Beheer, een nieuwe speler, een speler verwijderen en
// registreren met een uitnodiging precies dezelfde weg gaan (één transactie,
// met logboek). Letterlijk uit wijzigLadderLeden gehaald.
function _uitnodigingGeldig(snap, token) {
  const d = snap && snap.exists ? (snap.data() || {}) : null;
  if (!d) return false;
  if (token !== undefined && (typeof token !== 'string' || !token || d.token !== token)) return false;
  return Number(d.verloopt) > Date.now() && (d.maxGebruik == null || (Number(d.gebruik) || 0) < Number(d.maxGebruik));
}
async function _wijzigLeden(fs, ladderRef, ladderId, door, erbij, eraf, { uitnodiging = null } = {}) {
  return fs.runTransaction(async (tx) => {
      const [lSnap, sSnap, iSnap] = await Promise.all([tx.get(ladderRef), tx.get(ladderRef.collection('standen')),
        uitnodiging ? tx.get(uitnodiging.ref) : Promise.resolve(null)]);
      if (!lSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
      // v6.12.0: bij registreren de uitnodiging in dezelfde transactie
      // controleren en de teller ophogen, zodat twee tegelijk er niet samen
      // één te veel doorheen komen.
      if (uitnodiging && !_uitnodigingGeldig(iSnap, uitnodiging.token)) {
        throw new HttpsError('permission-denied', 'De uitnodiging is verlopen of opgebruikt.');
      }
      const ladderT = lSnap.data() || {};
      const oud = (ladderT.spelerIds || []).filter(id => typeof id === 'string');
      const echtErbij = erbij.filter(u => !oud.includes(u));
      const echtEraf  = eraf.filter(u => oud.includes(u));
      const standen = {}; sSnap.forEach(d => { standen[d.id] = d.data() || {}; });
      const lopend = Array.isArray(ladderT.actievePartijen) ? ladderT.actievePartijen : [];
      const teAnnuleren = lopend.filter(x => x && x.partijId && (x.spelers || []).some(sp => sp && eraf.includes(sp.uid)));
      const bladen = await Promise.all(teAnnuleren.map(x => tx.get(ladderRef.collection('partijen').doc(x.partijId))));
      if (!echtErbij.length && !echtEraf.length && !teAnnuleren.length) return { erbij: 0, eraf: 0, geannuleerd: 0 };

      const blijvers = oud.filter(u => !eraf.includes(u));
      const volgorde = _sorteerOpRang(blijvers, standen).concat(echtErbij);
      const nu = Date.now();
      // Vertrekkers: stand weg (ook een oude stand van een niet-lid).
      eraf.forEach(u => { if (standen[u]) tx.delete(ladderRef.collection('standen').doc(u)); });
      volgorde.forEach((u, i) => {
        const ref = ladderRef.collection('standen').doc(u);
        if (echtErbij.includes(u)) tx.set(ref, { rank: i + 1, partijen: 0, gewonnen: 0, prevRank: null }, { merge: true });
        else if ((standen[u] || {}).rank !== i + 1) tx.set(ref, { rank: i + 1 }, { merge: true });
        // v6.22.3: de punten nummeren mee. Bleven ze staan, dan had de rest de
        // punten van zijn oude plek en schoof een nieuwe speler bij de eerste
        // puntenaanpassing boven de onderste leden (Sierk, 23 dec 2026).
        const score = scoreVoorPositie(i + 1);
        tx.set(ladderRef.collection('punten').doc(u), { score, basisScore: score, bijgewerkt: nu,
          ...(echtErbij.includes(u) ? { activiteitVerschuiving: 0 } : {}) }, { merge: true });
      });
      teAnnuleren.forEach((x, i) => {
        const b = bladen[i];
        if (b.exists && !partijLoopt(b.data())) return;
        const { scores: _w, ...meta } = x;
        tx.set(ladderRef.collection('partijen').doc(x.partijId), {
          ...(b.exists ? {} : { ...meta, ladderId }),
          status: 'geannuleerd', geannuleerdOp: nu, geannuleerdDoor: door, reden: 'speler uit de ladder',
        }, { merge: true });
      });
      _logGebeurtenis(tx, ladderRef, ladderT, {
        soort: 'leden', door, erbij: echtErbij, eraf: echtEraf,
        geannuleerd: teAnnuleren.map(x => x.partijId), stand: _standRegels(volgorde, standen, echtErbij),
      });
      if (uitnodiging) tx.update(uitnodiging.ref, { gebruik: FieldValue.increment(1) });
      tx.update(ladderRef, {
        spelerIds: [...blijvers, ...echtErbij],
        ...(teAnnuleren.length ? { actievePartijen: lopend.filter(x => !teAnnuleren.includes(x)) } : {}),
        standVersie: FieldValue.increment(1),
      });
      return { erbij: echtErbij.length, eraf: echtEraf.length, geannuleerd: teAnnuleren.length };
    });
}

/**
 * wijzigLadderLeden — v6.8.0. Input: { ladderId, isTest, erbij: [uid], eraf: [uid], viaUitnodiging }
 * Nieuwe leden onderaan met tellers op 0; van vertrekkers de stand weg en hun
 * lopende partijen geannuleerd (blad bewaard); de leden opnieuw 1..N.
 * Mag: de coördinator, of een nieuw lid dat ZICHZELF toevoegt met een geldige
 * uitnodiging (registreren).
 */
exports.wijzigLadderLeden = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, ladderId, fs, isCoord, ladderRef } = await _partijContext(request);
    const erbij = _uidLijst(data?.erbij), eraf = _uidLijst(data?.eraf);
    if (!erbij.length && !eraf.length) return { success: true, erbij: 0, eraf: 0 };
    if (erbij.some(u => eraf.includes(u))) throw new HttpsError('invalid-argument', 'Een speler kan niet tegelijk erbij en eraf.');
    if (!isCoord) {
      const zelf = data?.viaUitnodiging === true && eraf.length === 0 && erbij.length === 1 && erbij[0] === auth.uid;
      if (!zelf) throw new HttpsError('permission-denied', 'Alleen een coördinator of beheerder mag dit doen.');
      const inv = await fs.collection('ladder').doc('invite_' + ladderId).get();
      if (!_uitnodigingGeldig(inv)) throw new HttpsError('permission-denied', 'De uitnodiging is verlopen of opgebruikt.');
    }
    // Alleen bestaande spelers (een profiel) kunnen erbij.
    const profielen = await Promise.all(erbij.map(u => fs.collection('spelers').doc(u).get()));
    if (profielen.some(x => !x.exists)) throw new HttpsError('failed-precondition', 'Onbekende speler: er is geen profiel.');

    const res = await _wijzigLeden(fs, ladderRef, ladderId, auth.uid, erbij, eraf);
    return { success: true, ...res };
  }
);

// ============================================================
//  v6.16.0 (route stap 3b) — VIJF OUDE HERSTELWEGEN WEIGEREN
// ------------------------------------------------------------
//  Terugdraaien (draaiPartijTerug), snapshot terugzetten
//  (herstelLadderSnapshot), integriteit herstellen (herstelLadderStand),
//  plek verschuiven (verschuifLadderPlek) en de oude seizoensreset
//  (resetLadderSeizoen) zijn vervangen door Seizoen doorrekenen: één plek om
//  de stand te corrigeren, die ook alles erna opnieuw doorrekent. Ze bleven
//  dubbel, of maakten zelf de fouten die integriteit herstellen dan weer
//  repareerde (Sierk, 9 dec 2026: "Hoeveel is dubbel en/of onnodig en/of
//  gevolg van ontwerpfouten").
//  De namen blijven bestaan: een functie weghalen laat `firebase deploy`
//  zonder scherm vastlopen ("Aborting because deletion cannot proceed in
//  non-interactive mode", gemeten in firebase-tools 15). Een oude app-versie
//  krijgt zo een leesbare melding in plaats van "niet gevonden".
// ============================================================
function _vervangenDoorDoorrekenen() {
  throw new HttpsError('failed-precondition',
    'Dit kan niet meer: corrigeren gaat via Beheer › Ladders › Beheren › Seizoen doorrekenen. Zie je deze knop nog, werk dan de app bij.');
}
// verschuifLadderPlek — v6.16.0 (route stap 3b): vervangen door Seizoen doorrekenen;
// weigert altijd. Zie _vervangenDoorDoorrekenen.
exports.verschuifLadderPlek = onCall({ region: 'europe-west1' }, async () => _vervangenDoorDoorrekenen());

// herstelLadderStand — v6.16.0 (route stap 3b): vervangen door Seizoen doorrekenen;
// weigert altijd. Zie _vervangenDoorDoorrekenen.
exports.herstelLadderStand = onCall({ region: 'europe-west1' }, async () => _vervangenDoorDoorrekenen());

// ============================================================
//  v6.11.0 (route stap 3a) — HET SEIZOEN OPNIEUW DOORREKENEN
// ------------------------------------------------------------
//  Wens Sierk, 7 dec 2026: een uitslag aanpassen en alles daarna opnieuw
//  doorrekenen "zodat de stand helemaal klopt". Hier: het hele seizoen vanaf
//  de beginstand, met per uitslag de keuze van de coördinator (telt mee, of
//  niet; winnaar omgedraaid) en eventueel een vergeten partij. Activiteitsruns
//  worden opnieuw toegepast met het doel per speler; speler erbij/eraf, plek
//  verschuiven en punten met de hand op hun moment. Teruggezette snapshots en
//  reservekopieën worden overgeslagen (dat waren reparaties). Een toernooi in
//  het seizoen: weigeren (pas mogelijk na route stap 5).
//  v6.16.0 (route stap 3b): een toernooi met zijn uitslag in het logboek wordt
//  wél doorgerekend (pasToernooiToe), en elke logboekregel (activiteit,
//  toernooi, spelers erbij/eraf, plek, punten) kan op "telt niet mee". Dit is
//  sindsdien de enige plek om de stand te corrigeren: snapshot terugzetten,
//  terugdraaien en integriteit herstellen zijn weg.
// ============================================================

// Rekent een reeks stappen door vanaf een beginstand. Puur: schrijft niets.
//   begin:   [{ uid, partijen, gewonnen }] in volgorde (plek 1 eerst)
//   stappen: [{ soort: 'partij', matchups, eindstand, spelers }
//            | { soort: 'activiteit', doelen }
//            | { soort: 'erbij', uids } | { soort: 'eraf', uids }
//            | { soort: 'plek', uid, delta } | { soort: 'puntenplek', uid, plek }
//            | { soort: 'toernooi', deelnemers }]   (v6.16.0)
//   cfg:     de ladderregels
// Geeft { volgorde: [{uid, rank, partijen, gewonnen}], verschuiving: {uid: n} }.
// (De toernooiregel en zijn invoer staan hieronder, vóór rekenSeizoenDoor.)
// ============================================================
//  v6.16.0 (route stap 3b) — EEN TOERNOOI NAAR DE LADDER, OP DE SERVER
// ------------------------------------------------------------
//  Tot 6.15.3 rekende de app dit uit (bevestigToernooiAfsluiten in
//  js/toernooi.js) en stuurde hij de hele stand; de server schreef hem weg.
//  Dan kon niemand het later narekenen of opnieuw doorrekenen, en telden
//  standen van niet-leden mee (gaten, dubbele plekken: Ladder-integriteit).
//  Hier dezelfde regel, LETTERLIJK overgenomen, maar alleen over leden:
//  elke deelnemer schuift, in de volgorde van de toernooi-uitslag, `pt`
//  plekken omhoog (negatief: omlaag), begrensd op 1..aantal leden; daarna
//  krijgt elke deelnemer (aantal deelnemers − 1) gespeeld en `w` gewonnen.
//  De enige plek van deze regel: verwerkToernooiStanden, het doorrekenen
//  (rekenSeizoenDoor) en het narekenen gebruiken hem allemaal.
//    volgorde:   [uid] van de leden, plek 1 eerst
//    tellers:    { uid: { partijen, gewonnen } }
//    deelnemers: [{ uid, pt, w }] in de volgorde van de uitslag
//  Geeft { volgorde: [uid], tellers: { uid: { partijen, gewonnen } } }.
// ============================================================
function pasToernooiToe(volgorde, tellers, deelnemers) {
  const kaart = {};
  volgorde.forEach((uid, i) => {
    const t = (tellers || {})[uid] || {};
    kaart[uid] = { uid, rank: i + 1, partijen: t.partijen || 0, gewonnen: t.gewonnen || 0 };
  });
  const gezien = new Set();
  const mee = (Array.isArray(deelnemers) ? deelnemers : [])
    .filter(e => e && kaart[e.uid] && !gezien.has(e.uid) && gezien.add(e.uid));
  const maxRank = volgorde.length;
  const alle = Object.values(kaart);
  for (const e of mee) {
    const sp = kaart[e.uid];
    const pt = Number(e.pt) || 0;
    if (pt === 0) continue;
    const oudeRank = sp.rank;
    const nieuweRank = Math.max(1, Math.min(maxRank, oudeRank - pt));
    if (nieuweRank === oudeRank) continue;
    if (nieuweRank < oudeRank) {
      alle.forEach(s => { if (s.uid !== sp.uid && s.rank >= nieuweRank && s.rank < oudeRank) s.rank++; });
    } else {
      alle.forEach(s => { if (s.uid !== sp.uid && s.rank > oudeRank && s.rank <= nieuweRank) s.rank--; });
    }
    sp.rank = nieuweRank;
  }
  mee.forEach(e => {
    const sp = kaart[e.uid];
    sp.partijen += mee.length - 1;
    sp.gewonnen += Number(e.w) || 0;
  });
  // Gelijke plek (kan alleen bij gebroken punten): zoals de app deed, op
  // documentnaam (de volgorde waarin Firestore de standen teruggaf).
  const nieuw = [...alle].sort((a, b) => (a.rank - b.rank) || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  const uitTellers = {};
  nieuw.forEach(s => { uitTellers[s.uid] = { partijen: s.partijen, gewonnen: s.gewonnen }; });
  return { volgorde: nieuw.map(s => s.uid), tellers: uitTellers };
}

// De invoer van een toernooi zoals de app hem stuurt: alleen geldige regels,
// elke speler één keer, in de volgorde van de uitslag.
function _toernooiDeelnemers(lijst) {
  if (!Array.isArray(lijst) || lijst.length > 500) return null;
  const uit = [], gezien = new Set();
  for (const e of lijst) {
    if (!e || typeof e.uid !== 'string' || e.uid.length < 3 || e.uid.length > 200 || gezien.has(e.uid)) continue;
    const pt = Number(e.pt), w = Number(e.w);
    if (!Number.isFinite(pt) || Math.abs(pt) > 1000 || !Number.isFinite(w) || w < 0 || w > 1000) continue;
    gezien.add(e.uid);
    uit.push({ uid: e.uid, pt, w });
  }
  return uit;
}

function rekenSeizoenDoor(begin, stappen, cfg) {
  let volgorde = begin.map(r => r.uid);
  const tellers = {};
  begin.forEach(r => { tellers[r.uid] = { partijen: r.partijen || 0, gewonnen: r.gewonnen || 0 }; });
  const verschuiving = {};
  const onderaan = !!cfg.zonderPartijenOnderaan;   // (een schakelaar: altijd true of false)
  for (const st of stappen) {
    if (st.soort === 'partij') {
      const standen = {};
      volgorde.forEach((uid, i) => { standen[uid] = { rank: i + 1, ...(tellers[uid] || { partijen: 0, gewonnen: 0 }) }; });
      const uit = rekenPartijDoor({
        leden: volgorde, standen, cfg, partijSpelers: (st.spelers || []).map(uid => ({ uid })),
        matchups: st.matchups || [], eindstand: st.eindstand || null,
      });
      if (uit.leeg) continue;
      volgorde = [...uit.werklijst].sort((a, b) => a.rank - b.rank).map(x => x.uid);
      uit.werklijst.forEach(x => { tellers[x.uid] = { partijen: x.partijen, gewonnen: x.gewonnen }; });
    } else if (st.soort === 'activiteit') {
      const rijen = volgorde.map((uid, i) => ({ uid, positie: i + 1, verschuiving: verschuiving[uid] || 0,
        partijen: (tellers[uid] || {}).partijen || 0 }));
      const doelen = st.doelen || {};
      const na = pasActiviteitToe(rijen, r => (doelen[r.uid] !== undefined ? doelen[r.uid] : r.verschuiving), onderaan);
      na.forEach(r => { verschuiving[r.uid] = r.doel; });
      volgorde = na.map(r => r.uid);
    } else if (st.soort === 'toernooi') {
      // v6.16.0: zelfde regel als bij het afsluiten, daarna eventueel
      // "zonder partijen onderaan" (zoals verwerkToernooiStanden).
      const uit = pasToernooiToe(volgorde, tellers, st.deelnemers || []);
      Object.assign(tellers, uit.tellers);
      volgorde = zonderPartijenOnderaan(uit.volgorde.map(uid => ({ uid, partijen: (tellers[uid] || {}).partijen || 0 })), onderaan).map(x => x.uid);
    } else if (st.soort === 'erbij') {
      for (const u of st.uids || []) {
        if (!volgorde.includes(u)) { volgorde.push(u); tellers[u] = { partijen: 0, gewonnen: 0 }; verschuiving[u] = 0; }
      }
    } else if (st.soort === 'eraf') {
      volgorde = volgorde.filter(u => !(st.uids || []).includes(u));
    } else if (st.soort === 'plek') {
      const i = volgorde.indexOf(st.uid), j = i + (st.delta === 1 ? 1 : -1);
      if (i >= 0 && j >= 0 && j < volgorde.length) [volgorde[i], volgorde[j]] = [volgorde[j], volgorde[i]];
    } else if (st.soort === 'puntenplek') {
      const i = volgorde.indexOf(st.uid);
      if (i >= 0) {
        volgorde.splice(i, 1);
        const plek = Math.max(1, Math.min(volgorde.length + 1, Number(st.plek) || 1));
        volgorde.splice(plek - 1, 0, st.uid);
        verschuiving[st.uid] = 0;   // zoals pasPuntenAan
        if (onderaan) volgorde = zonderPartijenOnderaan(volgorde.map(uid => ({ uid, partijen: (tellers[uid] || {}).partijen || 0 })), true).map(x => x.uid);
      }
    }
  }
  return {
    volgorde: volgorde.map((uid, i) => ({ uid, rank: i + 1, ...(tellers[uid] || { partijen: 0, gewonnen: 0 }) })),
    verschuiving,
  };
}

// v6.22.3: tot 6.22.2 schreef Opslaan in het venster Spelers voor ELKE speler
// een regel "punten", ook als er niets gewijzigd was. Bij het doorrekenen zette
// zo'n regel de speler vast op zijn plek van dat moment, zodat een later
// ingevulde oudere uitslag niets meer verschoof. Een regel telt daarom alleen
// als de speler zelf van plek veranderde ten opzichte van de regel ervóór.
// `log` staat op volgorde. Is de plek van ervóór onbekend, dan telt de regel.
function _puntenZonderVerschil(log) {
  const uit = new Set(), plek = {};
  (log || []).forEach(g => {
    if (g.soort === 'punten' && Array.isArray(g.volgorde) && plek[g.uid] > 0 && plek[g.uid] === g.volgorde.indexOf(g.uid) + 1) uit.add(g._id);
    (Array.isArray(g.stand) ? g.stand : []).forEach(r => { if (r && r.uid) plek[r.uid] = r.rank; });
  });
  return uit;
}

// Leest alles wat er voor het doorrekenen nodig is en zet het in volgorde.
// `keuzes`: { [partijId]: { telt: bool, omdraaien: [index van het partijtje] } }
// `toegevoegd`: [{ scoreTs, a, b, winnaar }]
// `uitGebeurtenissen` (v6.16.0): de logboekregels (documentnaam) die NIET
// meetellen: een activiteitsrun, toernooi, speler erbij/eraf, plek of punten
// met de hand. null = zoals bij de vorige doorrekening (of alles telt).
async function _seizoenGegevens(fs, ladderRef, keuzes = {}, toegevoegd = [], uitGebeurtenissen = null) {
  const ladderId = ladderRef.id;
  const [lSnap, sSnap, archSnap, gSnap, vSnap, tSnap, snapsSnap] = await Promise.all([
    ladderRef.get(), ladderRef.collection('standen').get(), fs.collection('ladder').doc('archief').get(),
    ladderRef.collection('gebeurtenissen').get(), ladderRef.collection('verwerkt').get(),
    ladderRef.collection('teruggedraaid').get(), fs.collection('snapshots').where('ladderId', '==', ladderId).get(),
  ]);
  if (!lSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
  const ladder = lSnap.data() || {};
  // v6.16.0: een ladder zonder seizoen (nooit een nieuw seizoen gestart, niets
  // in het archief) kan niet worden doorgerekend; dan zet het doorrekenen
  // alleen de huidige stand recht (alleen leden, 1..N) — wat tot 6.15.3
  // Ladder-integriteit deed. Gemeten in de kopie van 6 dec 2026: Heren
  // zaterdag had geen seizoen, 3 standen van niet-leden en gaten.
  const gevondenStart = seizoenStartVan(ladder, archSnap.exists ? (archSnap.data() || {}).seizoenen : [], ladderId);
  const zonderSeizoen = !gevondenStart;
  const start = gevondenStart || Date.now();
  const leden = (ladder.spelerIds || []).filter(id => typeof id === 'string');
  const standenNu = {}; sSnap.forEach(d => { standenNu[d.id] = d.data() || {}; });
  const log = zonderSeizoen ? [] : gSnap.docs.map(d => ({ ...(d.data() || {}), _id: d.id })).filter(g => (g.op || 0) >= start - 60000)
    .sort((a, b) => (a.nr - b.nr) || ((a.op || 0) - (b.op || 0)));

  // De beginstand: logboek "seizoen", snapshot "Beginstand …", of de stand
  // vlak vóór de eerste partij van het seizoen (stempel van die partij).
  let begin = null, bron = null;
  const seizoenRegel = log.find(g => g.soort === 'seizoen' && Array.isArray(g.stand));
  if (seizoenRegel) {
    begin = seizoenRegel.stand.map(r => ({ uid: r.uid, partijen: r.partijen || 0, gewonnen: r.gewonnen || 0 })); bron = 'logboek (nieuw seizoen)';
  }
  if (!begin) {
    const bs = snapsSnap.docs.map(d => d.data() || {}).filter(x => String(x.label || '').startsWith('Beginstand') && (x.timestamp || 0) >= start - 60000)
      .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))[0];
    if (bs) {
      begin = [...(bs.spelers || [])].sort((a, b) => (a.rank || 999) - (b.rank || 999)).map(r => ({ uid: r.uid, partijen: r.partijen || 0, gewonnen: r.gewonnen || 0 }));
      bron = `snapshot "${bs.label}"`;
    }
  }
  if (!begin) {
    const stempels = [...vSnap.docs, ...tSnap.docs].map(d => ({ id: d.id, ...(d.data() || {}) }))
      .filter(x => (Number(x.verwerktOp) || 0) >= start && x.voorStanden).sort((a, b) => a.verwerktOp - b.verwerktOp);
    if (stempels.length) {
      const vs = stempels[0].voorStanden;
      begin = Object.entries(vs).map(([uid, st]) => ({ uid, rank: st.rank || 0, partijen: st.partijen || 0, gewonnen: st.gewonnen || 0 }))
        .sort((a, b) => ((a.rank > 0 ? a.rank : Infinity) - (b.rank > 0 ? b.rank : Infinity)) || (a.uid < b.uid ? -1 : 1))
        .map(r => ({ uid: r.uid, partijen: r.partijen, gewonnen: r.gewonnen }));
      bron = 'de stand vlak vóór de eerste partij van het seizoen';
    }
  }
  if (!begin && zonderSeizoen) {
    begin = _sorteerOpRang(leden, standenNu).map(uid => ({ uid, partijen: (standenNu[uid] || {}).partijen || 0, gewonnen: (standenNu[uid] || {}).gewonnen || 0 }));
    bron = 'de huidige stand (deze ladder heeft nog geen seizoen)';
  }
  if (!begin) throw new HttpsError('failed-precondition', 'Geen beginstand van dit seizoen gevonden.');

  // Een toernooi in het seizoen. v6.16.0: met de uitslag in de logboekregel
  // wordt hij opnieuw doorgerekend (pasToernooiToe). Alleen een toernooi dat
  // er alleen als snapshot staat (van vóór het logboek), kan dat niet: dan
  // niet doorrekenen. Een logboekregel zonder uitslag (oude app) kan alleen
  // op "telt niet mee" (zie hieronder).
  const toernooiInSeizoen = snapsSnap.docs.some(d => {
    const x = d.data() || {};
    if (!((x.timestamp || 0) >= start && /^(🏅 )?(Vóór|Na) toernooi/.test(String(x.label || '')))) return false;
    return !log.some(g => g.soort === 'toernooi' && Math.abs((g.op || 0) - (x.timestamp || 0)) < 15 * 60000);
  });

  // v6.16.0: welke logboekregels tellen niet mee? Zonder keuze: zoals bij de
  // laatste doorrekening van dit seizoen.
  const vorige = [...log].reverse().find(g => g.soort === 'doorgerekend');
  const uitSet = new Set(Array.isArray(uitGebeurtenissen) ? uitGebeurtenissen
    : (vorige && Array.isArray(vorige.uitGebeurtenissen) ? vorige.uitGebeurtenissen : []));
  const uitStandaard = new Set(vorige && Array.isArray(vorige.uitGebeurtenissen) ? vorige.uitGebeurtenissen : []);

  // De uitslagen van het seizoen, met de keuzes.
  const uitslagen = (zonderSeizoen ? [] : (Array.isArray(ladder.uitslagen) ? ladder.uitslagen : []))
    .filter(u => u && (u.scoreTs || 0) >= start).sort((a, b) => (a.scoreTs || 0) - (b.scoreTs || 0));
  const stappen = [], overzicht = [], nietTeRekenen = [];
  const tijdlijn = [];
  uitslagen.forEach(u => {
    const k = keuzes[u.partijId];
    const standaard = u.teltMee !== false && u.teruggedraaid !== true;
    const telt = k && typeof k.telt === 'boolean' ? k.telt : standaard;
    const omdraaien = new Set(Array.isArray(k?.omdraaien) ? k.omdraaien : []);
    const mu = (u.matchupUids || []).map((m, i) => omdraaien.has(i) ? { ...m, winnaar: m.winnaar === m.a ? m.b : m.a } : m);
    let eindstand = null;
    if (Array.isArray(u.eindstand) && u.eindstand.length && u.eindstand.every(r => r.positie !== undefined)) {
      eindstand = { speltype: u.speltype, posities: u.eindstand.map(r => ({ uid: r.uid, positie: r.positie })) };
    }
    const tellenKan = !(Array.isArray(u.eindstand) && u.eindstand.length && !eindstand);   // High-Low zonder winnaar
    if (telt && !tellenKan) nietTeRekenen.push(`${u.datum || ''} ${(u.spelers || []).join(', ')}`.trim() + ' (wie won staat er niet in)');
    overzicht.push({ partijId: u.partijId || null, scoreTs: u.scoreTs, datum: u.datum || null, spelers: u.spelers || [],
      matchups: (u.matchups || []).map((m, i) => ({ a: m.a, b: m.b, winnaar: omdraaien.has(i) ? (m.winnaar === m.a ? m.b : m.a) : m.winnaar, omgedraaid: omdraaien.has(i) })),
      speltype: u.speltype || 'matchplay', telt: telt && tellenKan, standaard, tellenKan });
    if (telt && tellenKan) tijdlijn.push({ t: u.scoreTs || 0, stap: { soort: 'partij', matchups: mu.map(m => ({ spelerAUid: m.a, spelerBUid: m.b, winnaarUid: m.winnaar })),
      eindstand, spelers: eindstand ? eindstand.posities.map(p => p.uid) : [...new Set(mu.flatMap(m => [m.a, m.b]))] } });
  });
  (Array.isArray(toegevoegd) ? toegevoegd : []).forEach(x => {
    // v6.17.0: een ingevulde uitslag kan meer partijtjes hebben (`matchups`).
    const mu = Array.isArray(x.matchups) ? x.matchups : [{ spelerAUid: x.a, spelerBUid: x.b, winnaarUid: x.winnaar }];
    tijdlijn.push({ t: Number(x.scoreTs) || 0, stap: { soort: 'partij', matchups: mu, eindstand: null,
      spelers: [...new Set(mu.flatMap(m => [m.spelerAUid, m.spelerBUid]))] } });
  });
  // Logboekregels die de stand veranderden (behalve partijen: die komen uit de uitslagen).
  // v6.16.0: elk krijgt een regel in `gebeurtenissen` (voor het venster, met
  // "telt mee") en telt alleen mee als hij niet in uitSet staat.
  const overgeslagen = [], gebeurtenissen = [];
  const losseOpslag = _puntenZonderVerschil(log);   // v6.22.3
  log.forEach(g => {
    if (losseOpslag.has(g._id)) return;
    const t = g.op || 0;
    const id = g._id;
    const telt = !uitSet.has(id);
    const regel = (soort, extra, kan = true) => {
      gebeurtenissen.push({ id, op: t, soort, telt, standaard: !uitStandaard.has(id), kan, ...extra });
      if (!kan && telt) nietTeRekenen.push(`${soort} van ${new Date(t).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam' })} (de uitslag staat niet in het logboek)`);
      return kan && telt;
    };
    if (g.soort === 'activiteit' && g.doelen) {
      if (regel('activiteit', { aantal: Array.isArray(g.verschoven) ? g.verschoven.length : null })) tijdlijn.push({ t, stap: { soort: 'activiteit', doelen: g.doelen } });
    } else if (g.soort === 'leden') {
      if (regel('leden', { erbij: g.erbij || [], eraf: g.eraf || [] })) {
        if ((g.erbij || []).length) tijdlijn.push({ t, stap: { soort: 'erbij', uids: g.erbij } });
        if ((g.eraf || []).length) tijdlijn.push({ t, stap: { soort: 'eraf', uids: g.eraf } });
      }
    } else if (g.soort === 'plek') {
      if (regel('plek', { uid: g.uid, delta: g.delta })) tijdlijn.push({ t, stap: { soort: 'plek', uid: g.uid, delta: g.delta } });
    } else if (g.soort === 'punten' && Array.isArray(g.volgorde)) {
      if (regel('punten', { uid: g.uid })) tijdlijn.push({ t, stap: { soort: 'puntenplek', uid: g.uid, plek: g.volgorde.indexOf(g.uid) + 1 } });
    } else if (g.soort === 'toernooi') {
      const deelnemers = _toernooiDeelnemers(g.deelnemers);
      const kan = Array.isArray(g.deelnemers) && !!deelnemers;
      if (regel('toernooi', { naam: g.toernooiNaam || null, aantal: kan ? deelnemers.length : null }, kan)) {
        tijdlijn.push({ t, stap: { soort: 'toernooi', deelnemers } });
      }
    }
    else if (['snapshot', 'reservekopie', 'herstel', 'terugdraaien'].includes(g.soort)) overgeslagen.push({ soort: g.soort, op: t });
    else if (g.soort === 'activiteit') overgeslagen.push({ soort: 'activiteit zonder doelen', op: t });
  });
  tijdlijn.sort((a, b) => a.t - b.t);
  tijdlijn.forEach(x => stappen.push(x.stap));

  // Leden: wie nu lid is maar niet in de beginstand staat en niet via het
  // logboek is toegevoegd, komt meteen onderaan; wie geen lid meer is en niet
  // via het logboek vertrok, gaat er meteen uit.
  const viaLogErbij = new Set(log.filter(g => g.soort === 'leden').flatMap(g => g.erbij || []));
  const viaLogEraf  = new Set(log.filter(g => g.soort === 'leden').flatMap(g => g.eraf || []));
  const beginUids = new Set(begin.map(r => r.uid));
  const nieuwOnderaan = leden.filter(u => !beginUids.has(u) && !viaLogErbij.has(u));
  const vertrokken = begin.map(r => r.uid).filter(u => !leden.includes(u) && !viaLogEraf.has(u));
  const beginAangepast = begin.filter(r => !vertrokken.includes(r.uid)).concat(nieuwOnderaan.map(uid => ({ uid, partijen: 0, gewonnen: 0 })));

  // Snapshots die in dit seizoen zijn teruggezet (van vóór het logboek): ook overgeslagen.
  snapsSnap.docs.forEach(d => { const x = d.data() || {}; if ((x.timestamp || 0) >= start && String(x.label || '').startsWith('Voor herstel')) overgeslagen.push({ soort: 'snapshot teruggezet', op: x.timestamp }); });

  return { ladder, leden, standenNu, start, zonderSeizoen, begin, bron, beginAangepast, nieuwOnderaan, vertrokken, stappen, overzicht, overgeslagen, toernooiInSeizoen, nietTeRekenen,
    gebeurtenissen, uitGebeurtenissen: [...uitSet].filter(id => gebeurtenissen.some(x => x.id === id)) };
}

async function _profielNamen(fs, uids) {
  const uit = {};
  await Promise.all([...new Set(uids)].map(async u => { const d = await fs.collection('spelers').doc(u).get(); uit[u] = d.exists ? (d.data().naam || u) : u; }));
  return uit;
}

/**
 * seizoenOverzicht — v6.11.0. Input: { ladderId, isTest }. Coördinator.
 * De beginstand (met de bron), de uitslagen van het seizoen, wat er wordt
 * overgeslagen, en de standVersie (voor de controle bij Bevestigen).
 */
exports.seizoenOverzicht = onCall(
  { region: 'europe-west1', timeoutSeconds: 120 },
  async (request) => {
    const { auth, fs, ladderRef } = await _partijContext(request);
    await _eisCoordinator(fs, auth.uid);
    const g = await _seizoenGegevens(fs, ladderRef);
    const namen = await _profielNamen(fs, [...g.begin.map(r => r.uid), ...g.leden,
      ...g.gebeurtenissen.flatMap(x => [...(x.erbij || []), ...(x.eraf || []), ...(x.uid ? [x.uid] : [])])]);
    // v6.16.0: elke gebeurtenis met een leesbare tekst voor het venster.
    const naam = (u) => namen[u] || u;
    const tekstVan = (x) => {
      if (x.soort === 'activiteit') return 'Activiteit verwerkt' + (x.aantal != null ? ` (${x.aantal} ${x.aantal === 1 ? 'speler' : 'spelers'} verschoven)` : '');
      if (x.soort === 'toernooi') return `Toernooi${x.naam ? ' ' + x.naam : ''}` + (x.kan ? '' : ' (uitslag staat niet in het logboek; kan alleen op "telt niet mee")');
      if (x.soort === 'leden') {
        const d = [];
        if ((x.erbij || []).length) d.push('erbij: ' + x.erbij.map(naam).join(', '));
        if ((x.eraf || []).length) d.push('eraf: ' + x.eraf.map(naam).join(', '));
        return 'Spelers ' + d.join('; ');
      }
      if (x.soort === 'plek') return `Plek verschoven: ${naam(x.uid)} ${x.delta === 1 ? 'omlaag' : 'omhoog'}`;
      if (x.soort === 'punten') return `Punten met de hand: ${naam(x.uid)}`;
      return x.soort;
    };
    return {
      success: true, start: g.start, zonderSeizoen: g.zonderSeizoen, bron: g.bron, standVersie: g.ladder.standVersie ?? null, toernooiInSeizoen: g.toernooiInSeizoen,
      zonderPartijenOnderaan: (g.ladder.config || {}).zonderPartijenOnderaan === true, nietTeRekenen: g.nietTeRekenen,
      begin: g.begin.map((r, i) => ({ uid: r.uid, naam: namen[r.uid] || r.uid, plek: i + 1, partijen: r.partijen, gewonnen: r.gewonnen })),
      nieuwOnderaan: g.nieuwOnderaan.map(u => ({ uid: u, naam: namen[u] || u })),
      vertrokken: g.vertrokken.map(u => ({ uid: u, naam: namen[u] || u })),
      uitslagen: g.overzicht, overgeslagen: g.overgeslagen,
      leden: g.leden.map(u => ({ uid: u, naam: namen[u] || u })),
      gebeurtenissen: g.gebeurtenissen.map(x => ({ id: x.id, op: x.op, soort: x.soort, telt: x.telt, standaard: x.standaard, kan: x.kan, tekst: tekstVan(x) })),
    };
  }
);

// v6.17.0: twee bouwstenen van het doorrekenen, gedeeld met vulUitslagIn.
// De uitkomst als stand van de leden, 1..N; wie nergens in voorkomt (zou niet
// moeten) onderaan.
function _standVanLeden(uit, leden) {
  const stand = uit.volgorde.filter(r => leden.includes(r.uid));
  leden.filter(u => !stand.some(r => r.uid === u)).forEach(u => stand.push({ uid: u, rank: 0, partijen: 0, gewonnen: 0 }));
  stand.forEach((r, i) => { r.rank = i + 1; });
  return stand;
}
// Schrijft de herrekende stand en punten, in de transactie van de aanroeper.
function _schrijfHerrekendeStand(tx, ladderRef, ladderT, standenSnapT, nieuweStand, verschuiving, nu) {
  const oudT = {}; standenSnapT.forEach(d => { oudT[d.id] = d.data() || {}; });
  // v6.16.0: standen van wie geen lid is weg (dat deed Ladder-integriteit).
  const ledenT = (ladderT.spelerIds || []).filter(id => typeof id === 'string');
  Object.keys(oudT).filter(u => !ledenT.includes(u)).forEach(u => tx.delete(ladderRef.collection('standen').doc(u)));
  nieuweStand.forEach(r => {
    tx.set(ladderRef.collection('standen').doc(r.uid), { rank: r.rank, partijen: r.partijen, gewonnen: r.gewonnen,
      prevRank: (oudT[r.uid] || {}).rank ?? null }, { merge: true });
    tx.set(ladderRef.collection('punten').doc(r.uid), { score: scoreVoorPositie(r.rank), basisScore: scoreVoorPositie(r.rank),
      activiteitVerschuiving: verschuiving[r.uid] || 0, bijgewerkt: nu }, { merge: true });
  });
}

/**
 * seizoenDoorrekenen — v6.11.0. Input: { ladderId, isTest, keuzes, toegevoegd, bevestig, standVersie,
 *   uitGebeurtenissen (v6.16.0: logboekregels die niet meetellen) }
 * Zonder `bevestig`: alleen uitrekenen en tonen (oude plek → nieuwe plek).
 * Met `bevestig`: snapshot "Vóór doorrekenen", dan in één transactie de nieuwe
 * stand, de punten, de uitslagenlijst volgens de keuzes, en een logboekregel.
 * Is `standVersie` intussen anders, dan gebeurt er niets.
 */
exports.seizoenDoorrekenen = onCall(
  { region: 'europe-west1', timeoutSeconds: 300 },
  async (request) => {
    const { auth, data, ladderId, fs, ladderRef } = await _partijContext(request);
    await _eisCoordinator(fs, auth.uid);
    const keuzes = (data?.keuzes && typeof data.keuzes === 'object') ? data.keuzes : {};
    const g0 = await _seizoenGegevens(fs, ladderRef);
    const leden = g0.leden;
    // Vergeten partijen: twee leden, een winnaar uit die twee, een tijd binnen het seizoen.
    const toegevoegd = (Array.isArray(data?.toegevoegd) ? data.toegevoegd : []).map(x => ({
      scoreTs: Number(x?.scoreTs), a: x?.a, b: x?.b, winnaar: x?.winnaar,
    }));
    for (const x of toegevoegd) {
      if (!leden.includes(x.a) || !leden.includes(x.b) || x.a === x.b || ![x.a, x.b].includes(x.winnaar)
          || !(x.scoreTs >= g0.start && x.scoreTs <= Date.now())) {
        throw new HttpsError('invalid-argument', 'Een toegevoegde partij klopt niet (spelers, winnaar of datum).');
      }
    }
    if (g0.toernooiInSeizoen) {
      throw new HttpsError('failed-precondition', 'In dit seizoen telde een toernooi mee van vóór het logboek. Dat kan niet opnieuw worden doorgerekend.');
    }
    // v6.16.0: welke logboekregels niet meetellen (het venster stuurt ze
    // altijd mee; zonder: zoals bij de vorige doorrekening).
    const uitGebeurtenissen = Array.isArray(data?.uitGebeurtenissen)
      ? data.uitGebeurtenissen.filter(id => typeof id === 'string' && id.length <= 100) : null;
    const g = await _seizoenGegevens(fs, ladderRef, keuzes, toegevoegd, uitGebeurtenissen);
    if (g.nietTeRekenen.length) {
      throw new HttpsError('failed-precondition', 'Dit telt mee maar kan niet worden doorgerekend: '
        + g.nietTeRekenen.join('; ') + '. Zet het op "telt niet mee", of laat het seizoen zoals het is.');
    }
    // "Spelers zonder partijen onderaan": de keuze uit het venster (vooraf
    // ingevuld met hoe hij nu staat); zonder keuze de instelling van nu.
    const cfg = { ...DEFAULT_LADDER_CONFIG, ...(g.ladder.config || {}),
      ...(typeof data?.zonderPartijenOnderaan === 'boolean' ? { zonderPartijenOnderaan: data.zonderPartijenOnderaan } : {}) };
    const uit = rekenSeizoenDoor(g.beginAangepast, g.stappen, cfg);
    const nieuweStand = _standVanLeden(uit, leden);   // v6.17.0: gedeeld met vulUitslagIn
    const namen = await _profielNamen(fs, leden.concat(toegevoegd.flatMap(x => [x.a, x.b])));
    const verschuivingen = nieuweStand.map(r => ({
      uid: r.uid, naam: namen[r.uid] || r.uid, oud: (g.standenNu[r.uid] || {}).rank ?? null, nieuw: r.rank,
      partijenOud: (g.standenNu[r.uid] || {}).partijen || 0, partijen: r.partijen,
      gewonnenOud: (g.standenNu[r.uid] || {}).gewonnen || 0, gewonnen: r.gewonnen,
    }));
    const antwoord = { success: true, standVersie: g.ladder.standVersie ?? null, overgeslagen: g.overgeslagen,
      stand: verschuivingen, gewijzigd: verschuivingen.filter(v => v.oud !== v.nieuw || v.partijenOud !== v.partijen || v.gewonnenOud !== v.gewonnen).length };
    if (data?.bevestig !== true) return antwoord;

    // Bevestigd: eerst controleren (geen terugzetpunt bij een geweigerde
    // poging), dan een terugzetpunt, dan alles in één transactie (die nog een
    // keer controleert).
    if ((g.ladder.standVersie ?? null) !== (data?.standVersie ?? null)) {
      throw new HttpsError('failed-precondition', 'De stand is intussen veranderd — er is niets veranderd. Reken opnieuw door.');
    }
    await _maakSnapshotIntern(fs, ladderId, 'Vóór doorrekenen seizoen', auth.uid);
    const nu = Date.now();
    await fs.runTransaction(async (tx) => {
      const [lT, sT] = await Promise.all([tx.get(ladderRef), tx.get(ladderRef.collection('standen'))]);
      const ladderT = lT.data() || {};
      if ((ladderT.standVersie ?? null) !== (data?.standVersie ?? null)) {
        throw new HttpsError('failed-precondition', 'De stand is intussen veranderd — er is niets veranderd. Reken opnieuw door.');
      }
      _schrijfHerrekendeStand(tx, ladderRef, ladderT, sT, nieuweStand, uit.verschuiving, nu);
      // De uitslagenlijst volgens de keuzes.
      const lijst = (Array.isArray(ladderT.uitslagen) ? ladderT.uitslagen : []).map(u => {
        if (!u || !u.partijId || !keuzes[u.partijId]) return u;
        const k = keuzes[u.partijId];
        const omdraaien = new Set(Array.isArray(k.omdraaien) ? k.omdraaien : []);
        const n = { ...u };
        if (k.telt === true) { delete n.teltMee; n.teruggedraaid = false; }
        else if (k.telt === false) { n.teltMee = false; }
        if (omdraaien.size) {
          n.matchups = (u.matchups || []).map((m, i) => {
            if (!omdraaien.has(i)) return m;
            const { score: _weg, ...rest } = m;   // de scoretekst hoorde bij de andere winnaar
            return { ...rest, winnaar: m.winnaar === m.a ? m.b : m.a };
          });
          n.matchupUids = (u.matchupUids || []).map((m, i) => omdraaien.has(i) ? { ...m, winnaar: m.winnaar === m.a ? m.b : m.a } : m);
        }
        n.doorgerekend = nu;
        return n;
      });
      toegevoegd.forEach((x, i) => {
        lijst.push({ datum: new Date(x.scoreTs).toLocaleDateString('nl-NL', { timeZone: 'Europe/Amsterdam' }), scoreTs: x.scoreTs, baan: null,
          spelers: [namen[x.a] || x.a, namen[x.b] || x.b], spelerUids: [x.a, x.b], partijId: `toegevoegd_${nu}_${i}`,
          matchups: [{ a: namen[x.a] || x.a, b: namen[x.b] || x.b, winnaar: namen[x.winnaar] || x.winnaar }],
          matchupUids: [{ a: x.a, b: x.b, winnaar: x.winnaar }], toegevoegd: true, toegevoegdDoor: auth.uid });
      });
      lijst.sort((a, b) => ((b && b.scoreTs) || 0) - ((a && a.scoreTs) || 0));
      _logGebeurtenis(tx, ladderRef, ladderT, {
        soort: 'doorgerekend', door: auth.uid, bron: g.bron, keuzes, toegevoegd, zonderPartijenOnderaan: !!cfg.zonderPartijenOnderaan,
        uitGebeurtenissen: g.uitGebeurtenissen,   // v6.16.0: blijft de keuze bij een volgende doorrekening
        overgeslagen: g.overgeslagen, stand: nieuweStand.map(r => ({ uid: r.uid, rank: r.rank, partijen: r.partijen, gewonnen: r.gewonnen })),
      });
      tx.update(ladderRef, { uitslagen: lijst, standVersie: FieldValue.increment(1), laatsteDoorrekening: nu });
    });
    return { ...antwoord, bevestigd: true };
  }
);

// ============================================================
//  v6.17.0 — EEN UITSLAG INVULLEN ZONDER PARTIJ TE STARTEN
// ------------------------------------------------------------
//  Wens Sierk, 22 dec 2026: partijen die niet in de app gespeeld zijn alsnog
//  invullen, met datum en tijd, door iedereen ("dan hoeft er geen aparte
//  beheer optie"). Vervangt "Vergeten partij toevoegen" in Seizoen doorrekenen.
//
//  Twee wegen, dezelfde rekenregel (rekenPartijDoor):
//   - gebeurde er na de tijd van deze partij niets meer op de ladder, dan komt
//     hij er gewoon bij, als een net afgesloten partij (stempel + logboekregel
//     "partij", zodat het narekenen hem volgt);
//   - anders wordt het seizoen doorgerekend met deze partij op zijn plek. SLOT:
//     eerst moet het seizoen ZONDER deze partij precies de huidige stand geven.
//     Zo niet, dan zou de invoer ook iets anders verschuiven; dan gebeurt er
//     niets en moet de coördinator eerst Seizoen doorrekenen gebruiken.
// ============================================================
const INVUL_DAGEN = 14;   // zo ver terug mag een speler; de coördinator het hele seizoen
const _amsDag = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
const _paarVan = (x, y) => [x, y].sort().join('|');

// Een geldige matchplay-uitslag: "1 up", "2 up", of a&b met a één of twee meer dan b.
function _geldigeUitslagtekst(t) {
  if (t === '1 up' || t === '2 up') return true;
  const m = /^(\d{1,2})&(\d)$/.exec(String(t || ''));
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return b >= 1 && (a === b + 1 || a === b + 2);
}

/**
 * leesUitslagBericht — v6.20.0. Input: { ladderId, isTest, bericht }.
 * Leest een geplakt WhatsApp-bericht (functions/bericht.js) en geeft de velden
 * voor Uitslag invullen terug. Alleen coördinator en beheerder. Slaat niets op;
 * de tekst van het bericht komt ook niet in het logboek.
 */
exports.leesUitslagBericht = onCall(
  { region: 'europe-west1', secrets: [anthropicKey], timeoutSeconds: 90 },
  async (request) => {
    const { data, fs, isCoord, ladderRef } = await _partijContext(request);
    if (!isCoord) throw new HttpsError('permission-denied', 'Alleen de coördinator kan een bericht laten lezen.');
    const { leesBericht, BERICHT_MAX } = require('./bericht.js');
    const bericht = typeof data?.bericht === 'string' ? data.bericht.trim() : '';
    if (!bericht) throw new HttpsError('invalid-argument', 'Plak eerst een bericht.');
    if (bericht.length > BERICHT_MAX) throw new HttpsError('invalid-argument', 'Dit bericht is te lang. Plak alleen het stuk met de uitslag.');
    const lSnap = await ladderRef.get();
    if (!lSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
    const ids = ((lSnap.data() || {}).spelerIds || []).filter(id => typeof id === 'string');
    const namen = await _profielNamen(fs, ids);
    const leden = ids.filter(u => namen[u]).map(u => ({ uid: u, naam: namen[u] }));
    let uit;
    try {
      const sleutel = anthropicKey.value();
      if (!sleutel) throw new Error('geen sleutel');
      const { claudeMet } = require('./avondbericht.js');
      uit = await leesBericht({ bericht, leden, vraagClaude: claudeMet(sleutel), geldigeUitslag: _geldigeUitslagtekst });
    } catch (e) {
      console.error('leesUitslagBericht mislukt:', e instanceof SyntaxError ? 'geen geldige JSON' : e?.message);
      // Niet 'unavailable': dat leest de app als "Geen bereik".
      throw new HttpsError('failed-precondition', 'Het bericht lezen lukt nu niet. Vul de uitslag met de hand in.');
    }
    if (uit.meer) throw new HttpsError('failed-precondition', 'Er staan meer partijen in dit bericht. Plak ze één voor één.');
    if (!uit.uitslagen.length) throw new HttpsError('not-found', uit.gelijk
      ? 'Een gelijke partij kan hier niet ingevuld worden.' : 'In dit bericht staat geen uitslag. Vul hem met de hand in.');
    return { uitslagen: uit.uitslagen, gelijk: uit.gelijk };
  }
);

// ⚠ LETTERLIJK gelijk in js/uitslag-invullen.js en functions/index.js
// (rekentest "Uitslag invullen"). v6.26.0: wat gebeurt er met een lopende partij
// als deze tweetallen (sleutels "uid|uid", gesorteerd) een uitslag krijgen?
//   null       niets: een andere partij, of eentje die later begon
//   { sluit }  er blijft geen tweetal van ladderspelers over: sluiten
//   { over }   de partijtjes die overblijven: de anderen spelen door
function naUitslagInvullen(p, paren, scoreTs) {
  const sleutel = (x, y) => [x, y].sort().join('|');
  const uids = ((p && p.spelers) || []).map(s => s && s.uid).filter(Boolean);
  const alle = [];
  uids.forEach((x, i) => uids.slice(i + 1).forEach(y => alle.push(sleutel(x, y))));
  if (!alle.some(k => paren.includes(k))) return null;
  // Op de minuut: "Klaar om" kent geen seconden.
  if (scoreTs < Math.floor((Number(p.timestamp) || 0) / 60000) * 60000) return null;
  const partijtjes = (Array.isArray(p.matchups) ? p.matchups : []).filter(m => m && m.spelerA && m.spelerB);
  const sleutelVan = (m) => sleutel(m.spelerA.uid, m.spelerB.uid);
  const open = (partijtjes.length ? partijtjes.map(sleutelVan) : alle)
    .filter(k => !paren.includes(k) && !k.split('|').some(u => u.startsWith('gast_')));
  if (!open.length) return { sluit: true };
  const over = partijtjes.filter(m => !paren.includes(sleutelVan(m)));
  return over.length < partijtjes.length ? { over } : null;
}

// v6.26.0: in de transactie van vulUitslagIn. Leest de bladen van de lopende
// partijen die deze uitslag raakt; `schrijf` (pas na alle leesacties) sluit ze
// of haalt het partijtje eruit, en geeft de nieuwe lopende lijst terug.
async function _lopendNaInvullen(tx, ladderRef, ladderT, paren, scoreTs) {
  const lopend = Array.isArray(ladderT.actievePartijen) ? ladderT.actievePartijen : [];
  const geraakt = lopend.filter(p => p && typeof p.partijId === 'string')
    .map(p => ({ p, na: naUitslagInvullen(p, paren, scoreTs), ref: ladderRef.collection('partijen').doc(p.partijId) })).filter(x => x.na);
  const bladen = await Promise.all(geraakt.map(x => tx.get(x.ref)));
  const gesloten = geraakt.filter(x => x.na.sluit).map(x => x.p.partijId);
  return { gesloten, schrijf: (door, ingevuldAls) => {
    const nu = Date.now();
    const nieuw = new Map();
    geraakt.forEach(({ p, na, ref }, i) => {
      const { scores: _weg, ...meta } = p;
      const basis = bladen[i].exists ? {} : { ...meta, ladderId: ladderRef.id };
      if (na.sluit) {
        tx.set(ref, { ...basis, status: 'geannuleerd', geannuleerdOp: nu, geannuleerdDoor: door, ingevuldAls }, { merge: true });
        return;
      }
      // Onthouden welke tweetallen al een uitslag hebben: "Partij-instellingen
      // aanpassen" bouwt de partijtjes opnieuw op (wijzigLadderPartij).
      const ingevuldeParen = [...new Set([...(Array.isArray(p.ingevuldeParen) ? p.ingevuldeParen : []), ...paren])];
      tx.set(ref, { ...basis, matchups: na.over, ingevuldeParen, gewijzigdOp: nu, gewijzigdDoor: door }, { merge: true });
      nieuw.set(p.partijId, { ...p, matchups: na.over, ingevuldeParen });
    });
    return lopend.filter(p => !(p && gesloten.includes(p.partijId))).map(p => (p && nieuw.get(p.partijId)) || p);
  } };
}

/**
 * vulUitslagIn — v6.17.0.
 * Input: { ladderId, isTest, partijId, scoreTs, uitslagen: [{ winnaar, verliezer, score|null }] }
 * Mag: een lid dat zelf meespeelde (tot 14 dagen terug), of de coördinator.
 * v6.26.0: staat een tweetal nog in een lopende partij, dan gaat het daaruit;
 * blijft er niets over, dan sluit die partij (gesloten: [partijId]).
 * Output: { success, alVerwerkt?, spelers: [{uid,naam,oud,nieuw}], ook: [...], gesloten: [...] }
 */
exports.vulUitslagIn = onCall(
  { region: 'europe-west1', timeoutSeconds: 120 },
  async (request) => {
    const { auth, data, ladderId, fs, isCoord, ladderRef } = await _partijContext(request);
    const fout = (m, code = 'invalid-argument') => { throw new HttpsError(code, m); };
    const partijId = data?.partijId;
    if (typeof partijId !== 'string' || !/^gemeld_[A-Za-z0-9_-]{3,60}$/.test(partijId)) fout('Ongeldig partijnummer.');
    const invoer = Array.isArray(data?.uitslagen) ? data.uitslagen : [];
    if (invoer.length < 1 || invoer.length > 6) fout('Vul één tot zes uitslagen in.');
    const regelsIn = invoer.map(x => ({ winnaar: x?.winnaar, verliezer: x?.verliezer, score: x?.score || null }));
    for (const x of regelsIn) {
      if (typeof x.winnaar !== 'string' || typeof x.verliezer !== 'string' || x.winnaar === x.verliezer) fout('Kies bij elke uitslag twee verschillende spelers.');
      if (x.score !== null && !_geldigeUitslagtekst(x.score)) fout('Deze uitslag bestaat niet in matchplay.');
    }
    if (new Set(regelsIn.map(x => _paarVan(x.winnaar, x.verliezer))).size !== regelsIn.length) fout('Hetzelfde tweetal staat er twee keer in.');
    const spelers = [...new Set(regelsIn.flatMap(x => [x.winnaar, x.verliezer]))];
    if (spelers.length > 4) fout('Een partij heeft hoogstens vier spelers.');
    const nuBegin = Date.now();
    let scoreTs = Number(data?.scoreTs);
    // Vijf minuten speling: de klok van een telefoon kan voorlopen.
    if (!Number.isFinite(scoreTs) || scoreTs > nuBegin + 5 * 60000) fout('De datum of tijd ligt in de toekomst.');
    scoreTs = Math.min(scoreTs, nuBegin);
    if (!isCoord) {
      if (!spelers.includes(auth.uid)) fout('Je kunt alleen een partij invullen waar je zelf in speelde.', 'permission-denied');
      if (scoreTs < nuBegin - INVUL_DAGEN * 86400000) fout(`Je kunt tot ${INVUL_DAGEN} dagen terug invullen. Vraag de coördinator.`);
    }
    // In de volgorde waarin ze beslist zijn. v6.20.0: uit een geplakt bericht
    // geldt de volgorde van het bericht (Sierk); alleen voor de coördinator.
    const regels = isCoord && data?.volgorde === 'bericht' ? regelsIn
      : volgordeVanBeslissen(regelsIn.map(x => x.score), true).map(i => regelsIn[i]);
    const matchups = regels.map(x => ({ spelerAUid: x.winnaar, spelerBUid: x.verliezer, winnaarUid: x.winnaar }));
    const parenLijst = regels.map(x => _paarVan(x.winnaar, x.verliezer));

    // De controles op het ladderblad; ook in de transactie nog een keer.
    const controleer = (ladderT) => {
      const leden = (ladderT.spelerIds || []).filter(id => typeof id === 'string');
      if (!isCoord && !leden.includes(auth.uid)) fout('Je zit niet in deze ladder.', 'permission-denied');
      if (spelers.some(u => !leden.includes(u))) fout('Een van de spelers zit niet in deze ladder.');
      const paren = new Set(parenLijst);
      if (!isCoord) {
        const dag = _amsDag(scoreTs);
        const dubbel = (Array.isArray(ladderT.uitslagen) ? ladderT.uitslagen : []).some(u => u && u.scoreTs && _amsDag(u.scoreTs) === dag
          && (u.matchupUids || []).some(m => paren.has(_paarVan(m.a, m.b))));
        if (dubbel) fout('Deze partij staat er al. Speelden jullie die dag twee keer, vraag dan de coördinator.', 'already-exists');
      }
      return leden;
    };
    const alBekend = (ladderT) => (Array.isArray(ladderT.uitslagen) ? ladderT.uitslagen : []).some(u => u && u.partijId === partijId);

    const antwoordVan = (namen, voor, stand) => {
      const rij = (r) => ({ uid: r.uid, naam: namen[r.uid] || r.uid, oud: (voor[r.uid] || {}).rank ?? null, nieuw: r.rank });
      return { success: true,
        spelers: stand.filter(r => spelers.includes(r.uid)).map(rij),
        ook: stand.filter(r => !spelers.includes(r.uid)).map(rij).filter(r => r.oud !== r.nieuw) };
    };
    const maakUitslag = (namen) => ({
      datum: new Date(scoreTs).toLocaleDateString('nl-NL', { timeZone: 'Europe/Amsterdam' }), scoreTs, baan: null,
      spelers: spelers.map(u => namen[u] || u), spelerUids: spelers, partijId,
      matchups: regels.map(x => ({ a: namen[x.winnaar] || x.winnaar, b: namen[x.verliezer] || x.verliezer, winnaar: namen[x.winnaar] || x.winnaar,
        ...(x.score ? { score: x.score } : {}) })),
      matchupUids: regels.map(x => ({ a: x.winnaar, b: x.verliezer, winnaar: x.winnaar })),
      toegevoegd: true, toegevoegdDoor: auth.uid, toegevoegdOp: Date.now(),
    });
    const metUitslag = (lijst, uitslag) => [...(Array.isArray(lijst) ? lijst : []), uitslag]
      .sort((a, b) => ((b && b.scoreTs) || 0) - ((a && a.scoreTs) || 0));

    const lVooraf = await ladderRef.get();
    if (!lVooraf.exists) fout('Ladder niet gevonden.', 'not-found');
    if (alBekend(lVooraf.data() || {})) return { success: true, alVerwerkt: true, spelers: [], ook: [] };
    const ledenVooraf = controleer(lVooraf.data() || {});
    const namen = await _profielNamen(fs, ledenVooraf);

    // ── Weg 1: er gebeurde na deze partij niets meer ─────────────────────────
    const erbij = await fs.runTransaction(async (tx) => {
      const [lT, sT, pT, laatsteT] = await Promise.all([
        tx.get(ladderRef), tx.get(ladderRef.collection('standen')), tx.get(ladderRef.collection('punten')),
        tx.get(ladderRef.collection('gebeurtenissen').orderBy('op', 'desc').limit(1)),
      ]);
      const ladderT = lT.data() || {};
      if (alBekend(ladderT)) return { success: true, alVerwerkt: true, spelers: [], ook: [] };
      const leden = controleer(ladderT);
      const laatsteLog = laatsteT.empty ? 0 : (Number((laatsteT.docs[0].data() || {}).op) || 0);
      const laatsteUitslag = (Array.isArray(ladderT.uitslagen) ? ladderT.uitslagen : []).reduce((m, u) => Math.max(m, Number(u && u.scoreTs) || 0), 0);
      if (scoreTs <= Math.max(laatsteLog, laatsteUitslag)) return null;   // weg 2
      const lopend = await _lopendNaInvullen(tx, ladderRef, ladderT, parenLijst, scoreTs);   // v6.26.0
      const standenT = {}; sT.forEach(d => { standenT[d.id] = d.data() || {}; });
      const puntenT = {}; pT.forEach(d => { puntenT[d.id] = d.data() || {}; });
      const cfg = { ...DEFAULT_LADDER_CONFIG, ...(ladderT.config || {}) };
      const uit = rekenPartijDoor({ leden, standen: standenT, cfg, partijSpelers: spelers.map(uid => ({ uid })), matchups, eindstand: null, naamVanUid: namen });
      const stand = [...uit.werklijst].sort((a, b) => a.rank - b.rank).map(x => ({ uid: x.uid, rank: x.rank, partijen: x.partijen, gewonnen: x.gewonnen }));
      const nu = Date.now();
      const verschuiving = Object.fromEntries(leden.map(u => [u, (puntenT[u] || {}).activiteitVerschuiving ?? 0]));
      _schrijfHerrekendeStand(tx, ladderRef, ladderT, sT, stand, verschuiving, nu);
      const uitslag = maakUitslag(namen);
      // Het stempel, zoals bij een afgesloten partij: de stand van ervóór.
      tx.create(ladderRef.collection('verwerkt').doc(partijId), {
        partijId, verwerktOp: nu, gerapporteerdDoor: auth.uid, gerapporteerdDoorNaam: namen[auth.uid] || auth.uid,
        matchups: uit.verwerkt, changes: [], spelerRegels: [], ingevuld: true, teruggedraaid: false,
        voorStanden: Object.fromEntries(leden.map(u => [u, { rank: uit.voorRankMap[u] ?? null,
          partijen: (standenT[u] || {}).partijen ?? 0, gewonnen: (standenT[u] || {}).gewonnen ?? 0, prevRank: (standenT[u] || {}).prevRank ?? null }])),
        voorPunten: Object.fromEntries(Object.entries(puntenT).map(([u, p]) => [u, { score: p.score ?? null, basisScore: p.basisScore ?? null,
          activiteitVerschuiving: p.activiteitVerschuiving ?? null }])),
      });
      _logGebeurtenis(tx, ladderRef, ladderT, {
        soort: 'partij', door: auth.uid, partijId, ingevuld: true, scoreTs, speltype: 'matchplay', teltMee: true, standGewijzigd: true,
        matchupUids: uitslag.matchupUids,
        regels: { laagStijg: cfg.laagStijg, laagZak: cfg.laagZak, hoogStijg: cfg.hoogStijg, hoogZak: cfg.hoogZak,
          verliezerNaarWinnaar: cfg.verliezerNaarWinnaar === true, drempel: cfg.drempel ?? null, zonderPartijenOnderaan: !!cfg.zonderPartijenOnderaan },
        leden, stand, invoer: { matchups, eindstand: null, spelers },
      });
      tx.update(ladderRef, { uitslagen: metUitslag(ladderT.uitslagen, uitslag), standVersie: FieldValue.increment(1),
        actievePartijen: lopend.schrijf(auth.uid, partijId) });
      return { ...antwoordVan(namen, Object.fromEntries(leden.map(u => [u, { rank: uit.voorRankMap[u] }])), stand), gesloten: lopend.gesloten };
    });
    const klaar = async (antw) => { for (const id of antw.gesloten || []) await _ruimRondeProfielenOp(fs, id); return antw; };
    if (erbij) return klaar(erbij);

    // ── Weg 2: tussenvoegen, alles erna opnieuw ──────────────────────────────
    const naarCoord = isCoord
      ? 'Open eerst Beheer › Ladders › Beheren › Seizoen doorrekenen, controleer en bevestig daar, en vul de uitslag daarna in.'
      : 'Vraag de coördinator ernaar te kijken.';
    const g0 = await _seizoenGegevens(fs, ladderRef);
    if (g0.zonderSeizoen || scoreTs < g0.start) fout(g0.zonderSeizoen
      ? 'Deze ladder heeft nog geen seizoen; een oudere partij kan er niet tussen.' : 'Deze partij is van vóór het begin van dit seizoen.', 'failed-precondition');
    if (g0.toernooiInSeizoen || g0.nietTeRekenen.length) fout('Dit seizoen kan niet opnieuw worden doorgerekend. Er is niets veranderd. ' + naarCoord, 'failed-precondition');
    const { leden } = g0;
    const basis = { ...DEFAULT_LADDER_CONFIG, ...(g0.ladder.config || {}) };
    // Het slot. "Zonder partijen onderaan" is bij een doorrekening een eigen
    // keuze, dus die mag ook op de andere stand kloppen.
    const cfg = [!!basis.zonderPartijenOnderaan, !basis.zonderPartijenOnderaan]
      .map(o => ({ ...basis, zonderPartijenOnderaan: o }))
      .find(c => _standVanLeden(rekenSeizoenDoor(g0.beginAangepast, g0.stappen, c), leden).every(r => {
        const n = g0.standenNu[r.uid] || {};
        return n.rank === r.rank && (n.partijen || 0) === r.partijen && (n.gewonnen || 0) === r.gewonnen;
      }));
    if (!cfg) fout('De stand van nu volgt niet precies uit de uitslagen. Er is niets veranderd. ' + naarCoord, 'failed-precondition');
    const g = await _seizoenGegevens(fs, ladderRef, {}, [{ scoreTs, matchups }]);
    if ((g.ladder.standVersie ?? null) !== (g0.ladder.standVersie ?? null)) fout('De stand is net veranderd. Probeer het opnieuw.', 'aborted');
    const uit = rekenSeizoenDoor(g.beginAangepast, g.stappen, cfg);
    const stand = _standVanLeden(uit, leden);
    await _maakSnapshotIntern(fs, ladderId, 'Vóór ingevulde uitslag', auth.uid);
    return klaar(await fs.runTransaction(async (tx) => {
      const [lT, sT] = await Promise.all([tx.get(ladderRef), tx.get(ladderRef.collection('standen'))]);
      const ladderT = lT.data() || {};
      if (alBekend(ladderT)) return { success: true, alVerwerkt: true, spelers: [], ook: [] };
      controleer(ladderT);
      if ((ladderT.standVersie ?? null) !== (g.ladder.standVersie ?? null)) fout('De stand is net veranderd. Er is niets opgeslagen; probeer het opnieuw.', 'aborted');
      const lopend = await _lopendNaInvullen(tx, ladderRef, ladderT, parenLijst, scoreTs);   // v6.26.0
      const nu = Date.now();
      _schrijfHerrekendeStand(tx, ladderRef, ladderT, sT, stand, uit.verschuiving, nu);
      _logGebeurtenis(tx, ladderRef, ladderT, {
        soort: 'doorgerekend', door: auth.uid, bron: g.bron, keuzes: {}, ingevuld: { partijId, scoreTs, matchups },
        zonderPartijenOnderaan: !!cfg.zonderPartijenOnderaan, uitGebeurtenissen: g.uitGebeurtenissen, overgeslagen: g.overgeslagen,
        stand: stand.map(r => ({ uid: r.uid, rank: r.rank, partijen: r.partijen, gewonnen: r.gewonnen })),
      });
      tx.update(ladderRef, { uitslagen: metUitslag(ladderT.uitslagen, maakUitslag(namen)), standVersie: FieldValue.increment(1), laatsteDoorrekening: nu,
        actievePartijen: lopend.schrijf(auth.uid, partijId) });
      return { ...antwoordVan(namen, g0.standenNu, stand), gesloten: lopend.gesloten };
    }));
  }
);

// ============================================================
//  draaiPartijTerug — v5.0.0 (punt 2)
//  Zet standen en punten terug naar de momentopname van vóór het verwerken
//  van een partij. Alleen voor coordinator/beheerder.
//
//  Nodig omdat scores optioneel blijven: de server kan een verkeerd
//  gerapporteerde uitslag niet tegenhouden, dus moet hij herstelbaar zijn.
//  Wie de uitslag indiende staat in het verwerkt-document
//  (`gerapporteerdDoor`), zodat het ook navolgbaar is.
//
//  Input:  { ladderId, partijId, isTest }
//  Output: { success: true }
// draaiPartijTerug — v6.16.0 (route stap 3b): vervangen door Seizoen doorrekenen;
// weigert altijd. Zie _vervangenDoorDoorrekenen.
exports.draaiPartijTerug = onCall({ region: 'europe-west1' }, async () => _vervangenDoorDoorrekenen());

// ============================================================
//  pasPuntenAan — v4.2.0
//  Handmatige puntenaanpassing door de puntenbeheerder (potloodje in de
//  "Spelers"-modal, js/beheer.js). Alleen aanroepbaar door het account met
//  puntenBeheerder:true op spelers/{uid} — zie firestore.rules.
//
//  Input:  { ladderId, isTest, uid, score }
//  Output: { success: true, nieuwePositie }
// ============================================================
exports.pasPuntenAan = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');

    const ladderId    = data?.ladderId;
    const targetUid   = data?.uid;
    const nieuweScore = Number(data?.score);
    const isTest      = data?.isTest === true;
    if (!ladderId || !targetUid || !Number.isFinite(nieuweScore)) {
      throw new HttpsError('invalid-argument', 'ladderId, uid en score zijn verplicht.');
    }

    const fs = fsVoor(isTest);
    const callerSnap = await fs.collection('spelers').doc(auth.uid).get();
    if (!callerSnap.exists || callerSnap.data().puntenBeheerder !== true) {
      throw new HttpsError('permission-denied', 'Alleen de puntenbeheerder mag dit aanpassen.');
    }

    const ladderRef  = fs.collection('ladders').doc(ladderId);
    const ladderSnap = await ladderRef.get();
    if (!ladderSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
    const spelerIds = (ladderSnap.data().spelerIds || []).filter(id => typeof id === 'string' && id.length > 10);
    if (!spelerIds.includes(targetUid)) {
      throw new HttpsError('failed-precondition', 'Speler zit niet in deze ladder.');
    }

    const standenCol = ladderRef.collection('standen');
    const puntenCol  = ladderRef.collection('punten');
    // v6.6.3: lezen, rekenen en schrijven in één transactie (zie verwerkPartijUitslag).
    const volgorde = await fs.runTransaction(async (tx) => {
    const [ladderSnapT, standenSnap, puntenSnap] = await Promise.all([tx.get(ladderRef), tx.get(standenCol), tx.get(puntenCol)]);
    const rankMap  = {}; standenSnap.forEach(d => { rankMap[d.id]  = d.data().rank || 0; });
    const partijenMap = {}; standenSnap.forEach(d => { partijenMap[d.id] = d.data().partijen || 0; });
    const cfg = { ...DEFAULT_LADDER_CONFIG, ...((ladderSnapT.data() || {}).config || {}) };
    const scoreMap = {}; puntenSnap.forEach(d => { scoreMap[d.id] = d.data().score; });

    // Leden zonder punten-document bootstrappen uit hun huidige rang, zodat
    // de hersortering meteen klopt (eerste keer dat dit voor deze ladder gebeurt).
    spelerIds.forEach(uid => {
      if (scoreMap[uid] == null) scoreMap[uid] = scoreVoorPositie(rankMap[uid] || spelerIds.length);
    });
    const oudeScore = scoreMap[targetUid];
    scoreMap[targetUid] = nieuweScore;

    // v6.2.0: daarna eventueel "zonder partijen onderaan".
    const volg = zonderPartijenOnderaan(
      spelerIds.slice()
        .sort((a, b) => (scoreMap[b] ?? -Infinity) - (scoreMap[a] ?? -Infinity))
        .map(uid => ({ uid, partijen: partijenMap[uid] || 0 })),
      cfg.zonderPartijenOnderaan === true).map(r => r.uid);

    // v6.22.3: dezelfde punten en niemand verschuift = geen aanpassing. Niets
    // schrijven en geen logboekregel: die zou de speler bij het doorrekenen
    // vastzetten op deze plek.
    if (oudeScore === nieuweScore && volg.every((uid, i) => rankMap[uid] === i + 1)) return volg;

    volg.forEach((uid, i) => {
      tx.set(standenCol.doc(uid), { rank: i + 1 }, { merge: true });
      const payload = { score: scoreMap[uid] };
      if (uid === targetUid) {
        payload.basisScore = nieuweScore;
        // v5.1.0: handmatig ingrijpen zet de activiteitsboekhouding op nul —
        // de nieuwe positie is dan een bewuste keuze van de beheerder, geen
        // gevolg van (in)activiteit.
        payload.activiteitVerschuiving = 0;
        payload.bijgewerkt = Date.now();
      }
      tx.set(puntenCol.doc(uid), payload, { merge: true });
    });
    // v6.7.0: logboek.
    const _stP = {}; standenSnap.forEach(d => { _stP[d.id] = d.data() || {}; });
    _logGebeurtenis(tx, ladderRef, ladderSnapT.data(), {
      soort: 'punten', door: auth.uid, uid: targetUid, score: nieuweScore, volgorde: volg,
      stand: _standRegels(volg, _stP),   // v6.8.0
    });
    // v6.6.3: standVersie (één tegelijk) en het tijdstip, zodat Terugdraaien
    // weet dat er na een partij nog met de hand aan de punten is gezeten.
    tx.update(ladderRef, { standVersie: FieldValue.increment(1), laatstePuntenAanpassing: Date.now() });
    return volg;
    });

    return { success: true, nieuwePositie: volgorde.indexOf(targetUid) + 1 };
  }
);

// ============================================================
//  v6.9.0 (route stap 2b) — DE STAND NAREKENEN UIT HET LOGBOEK
// ------------------------------------------------------------
//  Begint bij de eerste logboekregel die de hele stand draagt (sinds 6.8.0
//  doet elke regel dat) en loopt daarna alle regels in volgorde langs:
//   - een partij die de stand veranderde: opnieuw uitrekenen met dezelfde
//     rekenregels (rekenPartijDoor), de ladderregels en leden van dat moment,
//     en vergelijken met de stand die de server toen opschreef;
//   - elke andere regel met een stand (activiteit, toernooi, snapshot,
//     seizoen, leden, plek, herstel, reservekopie, punten, terugdraaien):
//     die stand overnemen;
//   - aan het eind: de nagerekende stand tegen de echte standen.
//  Een verschil betekent: iets veranderde buiten het logboek om, of een partij
//  rekent nu anders dan toen. Nog niets hangt hiervan af (stap 2b).
// ============================================================
function _standNaarKaart(stand) {
  const k = {};
  (stand || []).forEach(r => { if (r && r.uid) k[r.uid] = { rank: r.rank ?? null, partijen: r.partijen || 0, gewonnen: r.gewonnen || 0 }; });
  return k;
}
function _vergelijkStand(waar, verwacht, kreeg, leden, uit) {
  const uids = leden ? leden : [...new Set([...Object.keys(verwacht), ...Object.keys(kreeg)])];
  for (const uid of uids) {
    const a = verwacht[uid] || null, b = kreeg[uid] || null;
    const zelfde = a && b && a.rank === b.rank && a.partijen === b.partijen && a.gewonnen === b.gewonnen;
    if (!zelfde) uit.push({ waar, uid, verwacht: a, nagerekend: b });
  }
}
// De invoer van een partijregel; voor regels van vóór 6.9.0 afgeleid uit de
// uitslag (matchplay en plekken-eindstanden). Kan het niet, dan null.
function _invoerVan(g) {
  if (g.invoer) return g.invoer;
  if (Array.isArray(g.eindstand) && g.eindstand.length) {
    if (g.eindstand.some(r => r.team !== undefined)) return null;   // High-Low: wie won staat er niet in
    return { matchups: [], eindstand: { speltype: g.speltype, posities: g.eindstand.map(r => ({ uid: r.uid, positie: r.positie })) },
             spelers: g.eindstand.map(r => r.uid) };
  }
  if (Array.isArray(g.matchupUids)) {
    return { matchups: g.matchupUids.map(m => ({ spelerAUid: m.a, spelerBUid: m.b, winnaarUid: m.winnaar })), eindstand: null,
             spelers: [...new Set(g.matchupUids.flatMap(m => [m.a, m.b]))] };
  }
  return null;
}
function narekenenUitLogboek(gebeurtenissen, standenNu, ledenNu) {
  const regels = [...gebeurtenissen].sort((a, b) => (a.nr - b.nr) || ((a.op || 0) - (b.op || 0)));
  const verschillen = [];
  let staat = null, beginNr = null, nagerekend = 0, overgenomen = 0;
  for (const g of regels) {
    if (staat === null) {
      if (Array.isArray(g.stand)) { staat = _standNaarKaart(g.stand); beginNr = g.nr; }
      continue;
    }
    if (g.soort === 'partij') {
      if (!g.standGewijzigd || g.teltMee === false) continue;
      const inv = _invoerVan(g);
      if (!inv || !g.regels || !Array.isArray(g.leden)) {
        if (Array.isArray(g.stand)) { staat = { ...staat, ..._standNaarKaart(g.stand) }; overgenomen++; }
        continue;
      }
      let uitkomst;
      try {
        uitkomst = rekenPartijDoor({
          leden: g.leden, standen: staat, cfg: { ...DEFAULT_LADDER_CONFIG, ...g.regels },
          partijSpelers: (inv.spelers || []).map(uid => ({ uid })),
          matchups: inv.matchups || [], eindstand: inv.eindstand || null,
        });
      } catch (e) {
        verschillen.push({ waar: `partij ${g.partijId || '?'} (nr ${g.nr})`, fout: String(e?.message || e) });
        if (Array.isArray(g.stand)) staat = { ...staat, ..._standNaarKaart(g.stand) };
        continue;
      }
      const na = {};
      uitkomst.werklijst.forEach(x => { na[x.uid] = { rank: x.rank, partijen: x.partijen, gewonnen: x.gewonnen }; });
      if (Array.isArray(g.stand)) _vergelijkStand(`partij ${g.partijId || '?'} (nr ${g.nr})`, _standNaarKaart(g.stand), na, null, verschillen);
      staat = na;
      nagerekend++;
    } else if (g.soort === 'toernooi' && Array.isArray(g.deelnemers) && Array.isArray(g.leden)) {
      // v6.16.0: een toernooi met zijn uitslag opnieuw uitrekenen, met dezelfde
      // regel (pasToernooiToe) en de leden en regel van dat moment.
      const voor = g.leden.filter(u => typeof u === 'string')
        .sort((a, b) => (((staat[a] || {}).rank > 0 ? staat[a].rank : Infinity) - ((staat[b] || {}).rank > 0 ? staat[b].rank : Infinity)) || (a < b ? -1 : 1));
      const tellers = {};
      voor.forEach(u => { tellers[u] = { partijen: (staat[u] || {}).partijen || 0, gewonnen: (staat[u] || {}).gewonnen || 0 }; });
      const uit = pasToernooiToe(voor, tellers, _toernooiDeelnemers(g.deelnemers) || []);
      const volg = zonderPartijenOnderaan(uit.volgorde.map(uid => ({ uid, partijen: uit.tellers[uid].partijen })),
        !!(g.regels && g.regels.zonderPartijenOnderaan)).map(x => x.uid);
      const na = {};
      volg.forEach((uid, i) => { na[uid] = { rank: i + 1, partijen: uit.tellers[uid].partijen, gewonnen: uit.tellers[uid].gewonnen }; });
      if (Array.isArray(g.stand)) _vergelijkStand(`toernooi ${g.toernooiNaam || g.toernooiId || '?'} (nr ${g.nr})`, _standNaarKaart(g.stand), na, null, verschillen);
      staat = na;
      nagerekend++;
    } else if (Array.isArray(g.stand)) {
      // Aanvullen, niet vervangen: een toernooiregel kan een deel van de leden
      // bevatten (zoals de server dan ook alleen die standen schrijft).
      staat = { ...staat, ..._standNaarKaart(g.stand) };
      overgenomen++;
    }
  }
  if (staat !== null) {
    const echt = {};
    Object.entries(standenNu || {}).forEach(([uid, d]) => {
      echt[uid] = { rank: d?.rank ?? null, partijen: d?.partijen || 0, gewonnen: d?.gewonnen || 0 };
    });
    _vergelijkStand('nu', staat, echt, ledenNu, verschillen);
  }
  // v6.16.0: heeft elk lid precies één plek? Wat Ladder-integriteit tot
  // 6.15.3 met de hand controleerde: geen plek zonder lidmaatschap, geen lid
  // zonder plek, de plekken precies 1..N. Los van het logboek, dus ook als
  // het logboek nog niet begonnen is.
  const lp = ledenEnPlekken(standenNu, ledenNu);
  verschillen.push(...lp.verschillen);
  return { begonnen: staat !== null, beginNr, regels: regels.length, nagerekend, overgenomen, verschillen,
    leden: lp.leden, ledenEnPlekkenGoed: lp.verschillen.length === 0 };
}

// v6.16.0: de controle van Ladder-integriteit, nu als deel van het narekenen.
// Geeft { leden, verschillen: [{ waar: 'nu', soort, uid?, plek? }] }.
function ledenEnPlekken(standenNu, ledenNu) {
  const leden = (Array.isArray(ledenNu) ? ledenNu : []).filter(u => typeof u === 'string');
  const standen = standenNu || {};
  const uit = [];
  Object.keys(standen).filter(u => !leden.includes(u)).forEach(uid => uit.push({ waar: 'nu', soort: 'plekZonderLid', uid }));
  leden.filter(u => !standen[u]).forEach(uid => uit.push({ waar: 'nu', soort: 'lidZonderPlek', uid }));
  const plekken = leden.filter(u => standen[u]).map(u => Number(standen[u].rank) || 0);
  const tel = {};
  plekken.forEach(r => { tel[r] = (tel[r] || 0) + 1; });
  Object.keys(tel).map(Number).filter(r => tel[r] > 1).sort((a, b) => a - b)
    .forEach(plek => uit.push({ waar: 'nu', soort: 'dubbelePlek', plek }));
  const buiten = plekken.filter(r => !(r >= 1 && r <= leden.length)).length;
  const ontbreekt = [];
  for (let i = 1; i <= leden.length; i++) if (!tel[i]) ontbreekt.push(i);
  if (buiten || (ontbreekt.length && leden.every(u => standen[u]))) uit.push({ waar: 'nu', soort: 'gatInPlekken', plek: ontbreekt[0] || null });
  return { leden: leden.length, verschillen: uit };
}

async function _narekenenLadder(fs, ladderId, door) {
  const ladderRef = fs.collection('ladders').doc(ladderId);
  const [lSnap, gSnap, sSnap] = await Promise.all([
    ladderRef.get(), ladderRef.collection('gebeurtenissen').get(), ladderRef.collection('standen').get(),
  ]);
  if (!lSnap.exists) return null;
  const standen = {}; sSnap.forEach(d => { standen[d.id] = d.data() || {}; });
  const leden = ((lSnap.data() || {}).spelerIds || []).filter(id => typeof id === 'string');
  const uitkomst = narekenenUitLogboek(gSnap.docs.map(d => d.data() || {}), standen, leden);
  const nu = Date.now();
  const datum = new Date(nu).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });   // 2026-12-07
  const verslag = {
    ladderId, op: nu, datum, door, standVersie: (lSnap.data() || {}).standVersie ?? null,
    ...uitkomst, verschillen: uitkomst.verschillen.slice(0, 200), aantalVerschillen: uitkomst.verschillen.length,
  };
  await ladderRef.collection('narekenen').doc(datum).set(verslag);
  return verslag;
}

// Elke nacht om 03:30, voor elke ladder (live en test).
exports.narekenenNachtelijk = onSchedule(
  { region: 'europe-west1', schedule: 'every day 03:30', timeZone: 'Europe/Amsterdam', timeoutSeconds: 300 },
  async () => {
    for (const isTest of [false, true]) {
      const fs = fsVoor(isTest);
      let laddersSnap;
      try { laddersSnap = await fs.collection('ladders').get(); }
      catch (e) { console.error('narekenenNachtelijk: ladders ophalen mislukt', isTest ? '(test)' : '', e); continue; }
      for (const d of laddersSnap.docs) {
        try {
          const v = await _narekenenLadder(fs, d.id, 'nacht');
          console.log('narekenen', isTest ? '(test)' : '', d.id, v ? `${v.aantalVerschillen} verschil(len), ${v.nagerekend} partijen nagerekend` : 'geen ladder');
        } catch (e) { console.error('narekenen mislukt voor', d.id, e); }
      }
    }
  }
);

// Op verzoek (Beheer › Narekenen, en de proeven). Alleen de coördinator.
exports.narekenenNu = onCall(
  { region: 'europe-west1', timeoutSeconds: 120 },
  async (request) => {
    const { auth, ladderId, fs, isCoord } = await _partijContext(request);
    if (!isCoord) throw new HttpsError('permission-denied', 'Alleen een coördinator of beheerder mag dit doen.');
    const v = await _narekenenLadder(fs, ladderId, auth.uid);
    if (!v) throw new HttpsError('not-found', 'Ladder niet gevonden.');
    return { success: true, verslag: v };
  }
);

// ============================================================
//  verwerkActiviteitPeriodiek — v5.1.0
//  (vervangt herbereikenActiviteitDagelijks)
// ------------------------------------------------------------
//  Draait elke maandag 04:00. Per ladder bepaalt `activiteitPeriode` of hij
//  die dag daadwerkelijk verwerkt wordt:
//    'maand' (standaard) -> alleen op de EERSTE maandag van de maand
//    'week'              -> elke maandag
//
//  WAAROM APART VAN DE PARTIJEN: tot v5.0.1 werd de activiteitscorrectie bij
//  elke partij opnieuw toegepast op een score die hem al bevatte, waardoor hij
//  opstapelde (een verliezer kon daardoor stijgen). Nu verschuift een partij
//  alleen volgens de win/verlies-regels, en verzorgt deze functie als enige de
//  activiteitscorrectie.
//
//  HOE HET OPSTAPELEN WORDT VOORKOMEN: per speler staat in
//  punten/{uid}.activiteitVerschuiving hoeveel PLEKKEN de activiteitscorrectie
//  al heeft toegepast. Elke run wordt het DOEL berekend volgens de
//  ladderinstellingen (ongewijzigd, inclusief de maxima van 6 en 14), en
//  alleen het VERSCHIL met wat er al staat wordt doorgevoerd. Een stilzitter
//  zakt daardoor netjes tot zijn ingestelde maximum en niet verder; speelt hij
//  weer, dan klimt hij in één keer terug.
// ============================================================
// v6.19.0: het avondbericht (functions/avondbericht.js). Alleen de echte
// ladders: de testomgeving stuurt niets.
// v6.22.0: elk kwartier kijken welke ladder aan de beurt is. Het GEPLANDE
// tijdstip telt, dus een start die wat later komt mist zijn kwartier niet.
exports.avondbericht = onSchedule(
  { region: 'europe-west1', schedule: '*/15 7-23 * * *', timeZone: 'Europe/Amsterdam', timeoutSeconds: 300, memory: '512MiB',
    secrets: [anthropicKey, telegramSleutel] },
  async (event) => {
    const gepland = Date.parse(event?.scheduleTime || '') || Date.now();
    const { avondberichtVoorLadder, avondberichtAan, aanDeBeurt, telegramMet, claudeMet } = require('./avondbericht.js');
    const fs = fsVoor(false);
    const stuurTelegram = telegramMet(telegramSleutel.value()), vraagClaude = claudeMet(anthropicKey.value());
    for (const d of (await fs.collection('ladders').get()).docs) {
      const cfg = (d.data() || {}).config;
      if (!avondberichtAan(d.id, cfg) || !aanDeBeurt(cfg, gepland)) continue;
      try {
        const r = await avondberichtVoorLadder({ fs, ladderId: d.id, nu: Date.now(), vraagClaude, stuurTelegram });
        console.log('avondbericht', d.id, r ? `${r.uitslagen} uitslag(en), tekst: ${r.bron}` : 'niets te melden');
      } catch (e) { console.error('avondbericht mislukt voor', d.id, e?.message); }
    }
  }
);

/**
 * stuurLadderbericht — v6.21.0. Input: { ladderId, isTest }. Alleen de
 * beheerder: het avondbericht van deze ladder nu naar Telegram. Wat hier gemeld
 * is, komt op de ingestelde tijd niet nog eens.
 */
exports.stuurLadderbericht = onCall(
  { region: 'europe-west1', timeoutSeconds: 180, memory: '512MiB', secrets: [anthropicKey, telegramSleutel] },
  async (request) => {
    if (request.data?.isTest === true) throw new HttpsError('failed-precondition', 'Vanaf de testomgeving wordt niets verstuurd.');
    const { ladderId, fs, ladderRef } = await _partijContext(request);
    const rol = (await fs.collection('spelers').doc(request.auth.uid).get()).data()?.rol;
    if (rol !== 'beheerder') throw new HttpsError('permission-denied', 'Alleen de beheerder kan dit bericht versturen.');
    if (!(await ladderRef.get()).exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
    const { avondberichtVoorLadder, telegramMet, claudeMet } = require('./avondbericht.js');
    let r;
    try {
      r = await avondberichtVoorLadder({ fs, ladderId, nu: Date.now(), nuSturen: true,
        vraagClaude: claudeMet(anthropicKey.value()), stuurTelegram: telegramMet(telegramSleutel.value()) });
    } catch (e) {
      console.error('stuurLadderbericht mislukt voor', ladderId, e?.message);
      throw new HttpsError('failed-precondition', 'Versturen naar Telegram is niet gelukt. Probeer het zo opnieuw.');
    }
    if (!r) throw new HttpsError('failed-precondition', 'Er staan nog geen uitslagen in deze ladder.');
    console.log('stuurLadderbericht', ladderId, `${r.uitslagen} uitslag(en), tekst: ${r.bron}${r.opnieuw ? ', opnieuw' : ''}`);
    return { uitslagen: r.uitslagen, opnieuw: !!r.opnieuw };
  }
);

exports.verwerkActiviteitPeriodiek = onSchedule(
  { region: 'europe-west1', schedule: 'every monday 04:00', timeZone: 'Europe/Amsterdam' },
  async () => {
    const nu = new Date();
    // Eerste maandag van de maand = een maandag met een datum van 1 t/m 7.
    const eersteMaandagVanMaand = nu.getDate() <= 7;

    for (const isTest of [false, true]) {
      const fs = fsVoor(isTest);
      let laddersSnap;
      try { laddersSnap = await fs.collection('ladders').get(); }
      catch (e) { console.error('verwerkActiviteitPeriodiek: ladders ophalen mislukt', isTest ? '(test)' : '', e); continue; }
      for (const ladderDoc of laddersSnap.docs) {
        try {
          const cfg = { ...DEFAULT_LADDER_CONFIG, ...((ladderDoc.data() || {}).config || {}) };
          const periode = cfg.activiteitPeriode === 'week' ? 'week' : 'maand';
          if (periode === 'maand' && !eersteMaandagVanMaand) continue;
          await _verwerkActiviteitEenLadder(fs, ladderDoc, Date.now());
        } catch (e) {
          console.error('verwerkActiviteitPeriodiek mislukt voor', ladderDoc.id, isTest ? '(test)' : '', e);
        }
      }
    }
  }
);

/**
 * Handmatig de activiteitsverwerking draaien voor één ladder.
 * Alleen coordinator/beheerder. Handig om te testen zonder tot maandag te
 * wachten, en om na een instellingswijziging meteen het effect te zien.
 *
 * Input:  { ladderId, isTest }
 * Output: { success: true, verschoven: [{ uid, van, naar }] }
 */
exports.verwerkActiviteitNu = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const ladderId = data?.ladderId;
    const isTest   = data?.isTest === true;
    if (!ladderId) throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');

    const fs = fsVoor(isTest);
    const callerSnap = await fs.collection('spelers').doc(auth.uid).get();
    const rol = callerSnap.exists ? callerSnap.data().rol : null;
    if (rol !== 'coordinator' && rol !== 'beheerder') {
      throw new HttpsError('permission-denied', 'Alleen een coordinator of beheerder mag dit draaien.');
    }
    const ladderDoc = await fs.collection('ladders').doc(ladderId).get();
    if (!ladderDoc.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');

    const resultaat = await _verwerkActiviteitEenLadder(fs, ladderDoc, Date.now(), auth.uid);
    return { success: true, ...resultaat };
  }
);

// v6.11.0 — DE ACTIVITEITSREGELS TOEPASSEN (pure functie). Letterlijk uit
// _verwerkActiviteitEenLadder gehaald, zodat de run en het doorrekenen van een
// seizoen dezelfde regels gebruiken. `rijen`: [{ uid, positie (1..N),
// verschuiving (wat al is toegepast), partijen }]; `doelVan(r)` geeft het doel
// per speler. Zet r.doel, r.stap, r.sorteer en geeft de nieuwe volgorde.
function pasActiviteitToe(rijen, doelVan, onderaanAan) {
  for (const r of rijen) {
    const doel = doelVan(r);
    r.doel = doel;
    r.stap = doel - r.verschuiving;          // positief = omhoog
    r.sorteer = r.positie - r.stap;          // nieuwe gewenste plek
  }
  // Hernummeren: gewenste plek bepaalt de volgorde, bij gelijkspel wint wie
  // er al hoger stond. Zo blijft de onderlinge volgorde stabiel.
  // v6.2.0: daarna eventueel "zonder partijen onderaan".
  return zonderPartijenOnderaan(
    [...rijen].sort((a, b) => (a.sorteer - b.sorteer) || (a.positie - b.positie)),
    onderaanAan);
}

async function _verwerkActiviteitEenLadder(fs, ladderDoc, nu, door = 'systeem') {
  const ladderData = ladderDoc.data() || {};
  const cfg = { ...DEFAULT_LADDER_CONFIG, ...(ladderData.config || {}) };
  const spelerIds = (ladderData.spelerIds || []).filter(id => typeof id === 'string' && id.length > 10);
  if (spelerIds.length === 0) return { verschoven: [] };

  const ladderRef  = ladderDoc.ref;
  const standenCol = ladderRef.collection('standen');
  const puntenCol  = ladderRef.collection('punten');

  const [spelersSnap, toernooienSnap, archiefSnap] = await Promise.all([
    Promise.all(spelerIds.map(uid => fs.collection('spelers').doc(uid).get())),
    fs.collection('toernooien').get(),
    fs.collection('ladder').doc('archief').get(),   // v6.6.2: seizoensstart van vóór 6.6.2
  ]);
  // v6.6.3: de stand lezen, rekenen en schrijven in één transactie op het
  // ladderblad (zie verwerkPartijUitslag) — zo gaat een activiteitsrun nooit
  // tegelijk met een partij door elkaar heen.
  return fs.runTransaction(async (tx) => {
  const [_lT, standenSnap, puntenSnap] = await Promise.all([tx.get(ladderRef), tx.get(standenCol), tx.get(puntenCol)]);
  const standenMap = {}; standenSnap.forEach(d => { standenMap[d.id] = d.data(); });
  const puntenMap  = {}; puntenSnap.forEach(d => { puntenMap[d.id] = d.data(); });
  const naamVanUid = {};
  spelersSnap.forEach((s, i) => { naamVanUid[spelerIds[i]] = s.exists ? (s.data().naam || spelerIds[i]) : spelerIds[i]; });

  const uitslagen  = (_lT.data() || ladderData).uitslagen || [];   // v6.6.3: vers
  const toernooien = toernooienSnap.docs.map(d => d.data());
  const naamNaarUid = bouwNaamNaarUid(naamVanUid);
  // v6.6.2 (stap 1a): alleen dit seizoen en alleen toernooien voor deze ladder;
  // inactiviteit vanaf de seizoensstart als die later is dan de referentiedatum.
  const seizoenStart = seizoenStartVan(ladderData,
    archiefSnap && archiefSnap.exists ? (archiefSnap.data() || {}).seizoenen : [], ladderDoc.id);
  const cfgSeizoen = cfgMetSeizoen(cfg, seizoenStart);
  const stat = berekenActiviteitsStats(uitslagen, toernooien, cfgSeizoen, nu, naamNaarUid,
    { seizoenStart, ladderId: ladderDoc.id });

  // Huidige volgorde, schoongetrokken naar 1..N.
  const rijen = spelerIds.map(uid => ({
    uid,
    positie: standenMap[uid]?.rank || 0,
    verschuiving: puntenMap[uid]?.activiteitVerschuiving ?? 0,
    partijen: standenMap[uid]?.partijen || 0,
  }));
  rijen.sort((a, b) => {
    const ra = a.positie > 0 ? a.positie : Infinity;
    const rb = b.positie > 0 ? b.positie : Infinity;
    return ra - rb || (a.uid < b.uid ? -1 : 1);
  });
  rijen.forEach((r, i) => { r.positie = i + 1; });
  const N = rijen.length;

  // Doel bepalen en ALLEEN het verschil toepassen.
  // v6.11.0: het toepassen staat in pasActiviteitToe() — dezelfde regels als
  // het doorrekenen van een seizoen gebruikt.
  const nieuweVolgorde = pasActiviteitToe(rijen,
    (r) => doelVerschuivingVoorSpeler(r.uid, stat, cfgSeizoen, naamVanUid[r.uid] || r.uid, r.positie, N, nu),   // v6.6.2
    cfg.zonderPartijenOnderaan === true);

  const batch = tx;   // v6.6.3
  const verschoven = [];
  nieuweVolgorde.forEach((r, i) => {
    const nieuwePositie = i + 1;
    if (nieuwePositie !== r.positie) {
      verschoven.push({ uid: r.uid, naam: naamVanUid[r.uid] || r.uid, van: r.positie, naar: nieuwePositie });
      batch.set(standenCol.doc(r.uid), { rank: nieuwePositie, prevRank: r.positie }, { merge: true });
    }
    const nieuweScore = scoreVoorPositie(nieuwePositie);
    batch.set(puntenCol.doc(r.uid), {
      score: nieuweScore,
      basisScore: nieuweScore,
      activiteitVerschuiving: r.doel,
      bijgewerkt: nu,
    }, { merge: true });
  });
  // v6.7.0: logboek — ook als niemand verschoof (de boekhouding is bijgewerkt).
  _logGebeurtenis(tx, ladderRef, _lT.data(), {
    soort: 'activiteit', door,
    verschoven: verschoven.map(v => ({ uid: v.uid, van: v.van, naar: v.naar })),
    // v6.8.0: de stand erna, en per speler het doel van de activiteitsboekhouding.
    stand: _standRegels(nieuweVolgorde.map(r => r.uid), standenMap),
    doelen: Object.fromEntries(nieuweVolgorde.map(r => [r.uid, r.doel])),
  });
  batch.set(ladderRef, { laatsteActiviteitRun: nu, standVersie: FieldValue.increment(1) }, { merge: true });   // v6.6.3

  return { verschoven };
  });
}

// ============================================================
//  SNAPSHOTS EN BACKUP — v5.2.0
// ------------------------------------------------------------
//  WAAROM SERVER-SIDE: sinds v4.2.0 is ladders/{id}/punten/{uid} alleen
//  leesbaar voor het puntenBeheerder-account en voor niemand schrijfbaar
//  (firestore.rules). Sinds v5.0.0 geldt hetzelfde voor
//  ladders/{id}/verwerkt/{partijId}. Een snapshot of backup die vanuit de
//  browser wordt gemaakt kan die dus niet meenemen, en een herstel kan ze niet
//  terugzetten.
//
//  WAT ER MIS WAS: de bestaande snapshot bewaarde alleen `standen`, en de
//  backup alleen ladders/spelers/toernooien/uitslagen/snapshots plus de
//  ladder-documenten. Alles wat er sinds v4.2.0 bij is gekomen ontbrak:
//   - punten          -> na een herstel kloppen de posities wel, maar denkt
//                        het systeem nog dat de activiteitscorrectie al is
//                        toegepast. De eerstvolgende periodieke run rekent
//                        dan met een verkeerd verschil.
//   - partijen/scores -> een lopende ronde overleefde een herstel niet.
//   - verwerkt        -> de stempels tegen dubbel verwerken verdwenen, dus
//                        een al verwerkte partij kon nogmaals meetellen.
//
//  Deze vier functies draaien met de Admin SDK en omzeilen de rules bewust,
//  precies zoals verwerkPartijUitslag dat doet. Ze zijn beperkt tot
//  coordinator/beheerder.
// ============================================================

// Gedeelde rechtencontrole voor alle beheerfuncties hieronder.
async function _eisCoordinator(fs, uid) {
  const snap = await fs.collection('spelers').doc(uid).get();
  const rol = snap.exists ? snap.data().rol : null;
  if (rol !== 'coordinator' && rol !== 'beheerder') {
    throw new HttpsError('permission-denied', 'Alleen een coordinator of beheerder mag dit doen.');
  }
  return rol;
}

// v6.5.7: één vorm voor de spelers in een snapshot, zodat de snapshot die
// verwerkPartijUitslag maakt ("Vóór partij") precies zo is opgebouwd als die
// van maakLadderSnapshot en herstelLadderSnapshot. Alle standen-documenten
// gaan mee, ook van wie niet (meer) in spelerIds staat — zoals altijd.
function _snapshotSpelers(standenMap, puntenMap, profielen) {
  return Object.keys(standenMap).map(uid => {
    const data = standenMap[uid] || {};
    const prof = profielen[uid] || {};
    const p = puntenMap[uid] || {};
    return {
      uid,
      naam: prof.naam || uid,
      hcp: prof.hcp ?? 0,
      rank: data.rank || 0,
      partijen: data.partijen || 0,
      gewonnen: data.gewonnen || 0,
      // v5.2.0: punten horen bij de stand. Zonder deze twee is een herstel
      // onvolledig — zie de toelichting bovenaan dit blok.
      score: p.score ?? null,
      activiteitVerschuiving: p.activiteitVerschuiving ?? 0,
    };
  });
}

// Leest standen + punten van één ladder. Gebruikt door snapshot en backup.
async function _leesLadderStaat(fs, ladderId) {
  const ladderRef = fs.collection('ladders').doc(ladderId);
  const [standenSnap, puntenSnap, spelersSnap] = await Promise.all([
    ladderRef.collection('standen').get(),
    ladderRef.collection('punten').get(),
    fs.collection('spelers').get(),
  ]);
  const profielen = {};
  spelersSnap.forEach(d => { profielen[d.id] = d.data(); });
  const punten = {};
  puntenSnap.forEach(d => { punten[d.id] = d.data() || {}; });
  const standen = {};
  standenSnap.docs.forEach(d => { standen[d.id] = d.data() || {}; });
  return { spelers: _snapshotSpelers(standen, punten, profielen) };
}

/**
 * Maak een snapshot van één ladder — standen én punten.
 * Input:  { ladderId, isTest, label }
 * Output: { success: true, snapshotId, aantal }
 */
exports.maakLadderSnapshot = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const ladderId = data?.ladderId;
    const isTest   = data?.isTest === true;
    const label    = String(data?.label || '').trim() || 'Handmatige snapshot';
    if (!ladderId) throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');

    const fs = fsVoor(isTest);
    await _eisCoordinator(fs, auth.uid);

    const r = await _maakSnapshotIntern(fs, ladderId, label, auth.uid);   // v6.10.0
    return { success: true, snapshotId: r.snapshotId, aantal: r.aantal };
  }
);

// v6.10.0: de snapshot zelf, ook gebruikt door startNieuwSeizoen.
async function _maakSnapshotIntern(fs, ladderId, label, door) {
  const ladderSnap = await fs.collection('ladders').doc(ladderId).get();
  if (!ladderSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
  const { spelers } = await _leesLadderStaat(fs, ladderId);
  const doc = await fs.collection('snapshots').add({
    label,
    ladderId,
    ladderNaam: (ladderSnap.data() || {}).naam || ladderId,
    timestamp: Date.now(),
    datum: new Date().toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam' }),
    spelers,
    // Vlag zodat het herstel weet dat er punten in zitten. Snapshots van
    // vóór v5.2.0 hebben die niet en worden anders behandeld.
    bevatPunten: true,
    gemaaktDoor: door,
  });
  return { snapshotId: doc.id, aantal: spelers.length };
}

// herstelLadderSnapshot — v6.16.0 (route stap 3b): vervangen door Seizoen doorrekenen;
// weigert altijd. Zie _vervangenDoorDoorrekenen.
exports.herstelLadderSnapshot = onCall({ region: 'europe-west1' }, async () => _vervangenDoorDoorrekenen());

// ============================================================
//  wijzigLadderInstellingen — v6.6.0
// ------------------------------------------------------------
//  Sierk, 5 december 2026: "Spelers zonder partijen onderaan" uitgezet, later
//  stond hij toch weer aan — "Dit moet echt nog robuuster". Gemeten in de
//  emulator (met regels): een app die al openstond kende de oude instellingen
//  nog (de luisteraar werkte `config` niet bij) en schreef bij Opslaan ALLE
//  instellingen terug, ook die je niet aanraakte. De database liet bovendien
//  elk ladderlid `config` schrijven, dus ook een oude app-versie.
//
//  Nu is dit de enige weg (firestore.rules: `config` is voor de app op slot):
//   - alleen de velden die je echt veranderde, elk met de waarde die jouw
//     venster liet zien (`van`) en de nieuwe (`naar`);
//   - in één transactie: staat een veld in de database niet meer op `van`,
//     dan wordt er NIETS opgeslagen; het antwoord zegt welk veld en wie het
//     het laatst veranderde;
//   - elke wijziging komt in ladders/{id}/instellingenLog (wie, wanneer, van,
//     naar) — bouwnorm F7.
//  Alleen de beheerder, net als het venster in de app.
// ============================================================
const INSTELLING_TYPES = {
  laagStijg: 'getal', laagZak: 'getal', hoogStijg: 'getal', hoogZak: 'getal',
  verliezerNaarWinnaar: 'janee', drempel: 'getal',
  inactiviteitAan: 'janee', inactiviteitReferentiedatum: 'datum',
  inactiviteitDrempelWeken: 'getal', inactiviteitModel: ['zacht', 'middel', 'fors'],
  frequentieBonusAan: 'janee', frequentieBonusPartijen: 'getal', frequentieBonusPlekken: 'getal',
  diversiteitsBonusAan: 'janee', diversiteitsBonusDrempel: 'getal', diversiteitsBonusPlekken: 'getal',
  icoonAan: 'janee', zonderPartijenOnderaan: 'janee',
  avondbericht: 'janee',   // v6.19.0
  avondberichtTijd: 'kwartier',   // v6.22.0
  activiteitPeriode: ['maand', 'week'],
  spelvormenZichtbaar: 'spelvormen', spelvormenMee: 'spelvormen',
};
const SPELVORM_SLEUTELS = ['matchplay', 'amerikaantje', 'highlow', 'skins', 'stableford', 'nassau', 'sixes', 'wolf', 'bbb'];

function _instellingGeldig(veld, waarde) {
  const t = INSTELLING_TYPES[veld];
  if (!t) return false;
  if (t === 'getal') return Number.isInteger(waarde) && waarde >= 0 && waarde <= 100;
  if (t === 'janee') return typeof waarde === 'boolean';
  if (t === 'datum') return typeof waarde === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(waarde);
  if (t === 'kwartier') return typeof waarde === 'string' && /^(0[7-9]|1\d|2[0-3]):(00|15|30|45)$/.test(waarde);
  if (Array.isArray(t)) return t.includes(waarde);
  if (t === 'spelvormen') {
    return !!waarde && typeof waarde === 'object' && !Array.isArray(waarde)
      && Object.entries(waarde).every(([k, v]) => SPELVORM_SLEUTELS.includes(k) && typeof v === 'boolean');
  }
  return false;
}

// Twee instellingwaarden gelijk? Ontbreekt = null; volgorde van sleutels telt niet.
function _gelijkeInstelling(a, b) {
  const norm = (v) => {
    if (v === undefined) return null;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.keys(v).sort().reduce((o, k) => { o[k] = norm(v[k]); return o; }, {});
    }
    return v;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/**
 * Input:  { ladderId, isTest, wijzigingen: [{ veld, van, naar }] }
 * Output: { success: true, opgeslagen: [veld], config }
 * Fout:   failed-precondition met details { conflicten: [veld], door, datum }
 */
exports.wijzigLadderInstellingen = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const ladderId = data?.ladderId;
    const isTest = data?.isTest === true;
    const wijzigingen = Array.isArray(data?.wijzigingen) ? data.wijzigingen : [];
    if (!ladderId || typeof ladderId !== 'string') throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');
    if (wijzigingen.length === 0) throw new HttpsError('invalid-argument', 'Er is niets veranderd.');
    const gezien = new Set();
    for (const w of wijzigingen) {
      if (!w || typeof w.veld !== 'string' || !INSTELLING_TYPES[w.veld]) {
        throw new HttpsError('invalid-argument', `Onbekende instelling: ${w && w.veld}.`);
      }
      if (gezien.has(w.veld)) throw new HttpsError('invalid-argument', `Instelling twee keer: ${w.veld}.`);
      gezien.add(w.veld);
      if (!_instellingGeldig(w.veld, w.naar)) throw new HttpsError('invalid-argument', `Ongeldige waarde voor ${w.veld}.`);
    }

    const fs = fsVoor(isTest);
    const callerSnap = await fs.collection('spelers').doc(auth.uid).get();
    const caller = callerSnap.exists ? (callerSnap.data() || {}) : {};
    if (caller.rol !== 'beheerder') {
      throw new HttpsError('permission-denied', 'Alleen de beheerder mag de ladderinstellingen wijzigen.');
    }

    const ladderRef = fs.collection('ladders').doc(ladderId);
    const logCol = ladderRef.collection('instellingenLog');
    const nu = Date.now();
    const datum = new Date(nu).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam' });

    const conflicten = await fs.runTransaction(async (tx) => {
      const snap = await tx.get(ladderRef);
      if (!snap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
      const cfg = (snap.data() || {}).config || {};
      const mis = wijzigingen
        .filter(w => !_gelijkeInstelling(cfg[w.veld] ?? null, w.van ?? null))
        .map(w => w.veld);
      if (mis.length) return mis;
      const update = {};
      wijzigingen.forEach(w => { update['config.' + w.veld] = w.naar; });
      tx.update(ladderRef, update);
      wijzigingen.forEach(w => {
        tx.set(logCol.doc(), {
          veld: w.veld, van: w.van ?? null, naar: w.naar,
          door: auth.uid, doorNaam: caller.naam || auth.uid, op: nu, datum,
        });
      });
      return [];
    });

    if (conflicten.length) {
      // Wie veranderde het laatst? Zonder samengestelde index: de laatste 50
      // regels op tijd, en daarin zoeken.
      let door = null, wanneer = null;
      try {
        const laatste = await logCol.orderBy('op', 'desc').limit(50).get();
        const hit = laatste.docs.map(d => d.data())
          .find(r => conflicten.includes(r.veld) || r.veld === 'alles');
        if (hit) { door = hit.doorNaam || null; wanneer = hit.datum || null; }
      } catch (e) { console.warn('instellingenLog lezen mislukt:', e?.message); }
      throw new HttpsError('failed-precondition',
        'Niet opgeslagen: een instelling is intussen gewijzigd. Open het venster opnieuw.',
        { conflicten, door, datum: wanneer });
    }

    const na = ((await ladderRef.get()).data() || {}).config || {};
    return { success: true, opgeslagen: wijzigingen.map(w => w.veld), config: na };
  }
);

/**
 * Leest de afgeschermde delen van de database voor de backup:
 * per ladder de punten, partijen (incl. scores), verwerkt en teruggedraaid.
 * De rest haalt de app zelf op — die is gewoon leesbaar.
 *
 * Input:  { isTest }
 * Output: { success: true, ladders: { [ladderId]: {...} } }
 */
exports.exporteerBackupExtra = onCall(
  { region: 'europe-west1', timeoutSeconds: 300 },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const isTest = data?.isTest === true;
    const fs = fsVoor(isTest);
    await _eisCoordinator(fs, auth.uid);

    const laddersSnap = await fs.collection('ladders').get();
    const uit = {};
    for (const ladderDoc of laddersSnap.docs) {
      const ref = ladderDoc.ref;
      const [puntenSnap, partijenSnap, verwerktSnap, teruggedraaidSnap] = await Promise.all([
        ref.collection('punten').get(),
        ref.collection('partijen').get(),
        ref.collection('verwerkt').get(),
        ref.collection('teruggedraaid').get(),
      ]);

      const punten = {};        puntenSnap.forEach(d => { punten[d.id] = d.data(); });
      const verwerkt = {};      verwerktSnap.forEach(d => { verwerkt[d.id] = d.data(); });
      const teruggedraaid = {}; teruggedraaidSnap.forEach(d => { teruggedraaid[d.id] = d.data(); });

      // Partijen inclusief de scores-subcollectie, anders is een lopende
      // ronde na een herstel alsnog weg.
      const partijen = {};
      for (const p of partijenSnap.docs) {
        const scoresSnap = await p.ref.collection('scores').get();
        const scores = {};
        scoresSnap.forEach(sc => { scores[sc.id] = sc.data(); });
        partijen[p.id] = { ...p.data(), _scores: scores };
      }

      uit[ladderDoc.id] = { punten, partijen, verwerkt, teruggedraaid };
    }
    return { success: true, ladders: uit };
  }
);

/**
 * Schrijft de afgeschermde delen terug bij een backup-herstel.
 *
 * Input:  { isTest, ladders: { [ladderId]: { punten, partijen, verwerkt, teruggedraaid } } }
 * Output: { success: true, geschreven }
 */
exports.importeerBackupExtra = onCall(
  { region: 'europe-west1', timeoutSeconds: 300 },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const isTest = data?.isTest === true;
    const fs = fsVoor(isTest);
    await _eisCoordinator(fs, auth.uid);

    const ladders = data?.ladders || {};
    // v6.6.0: de instellingen (`config`) van een ladder mag de app niet meer
    // zelf schrijven (firestore.rules). Bij het terugzetten van een
    // reservekopie stuurt de app ze daarom hierheen; ze komen er in zijn
    // geheel terug, met één regel in het logboek ("alles").
    const configs = (data?.configs && typeof data.configs === 'object') ? data.configs : {};
    const callerSnapCfg = await fs.collection('spelers').doc(auth.uid).get();
    const callerNaam = callerSnapCfg.exists ? (callerSnapCfg.data().naam || auth.uid) : auth.uid;
    let geschreven = 0;
    for (const [ladderId, cfg] of Object.entries(configs)) {
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
      const ref = fs.collection('ladders').doc(ladderId);
      const bestaand = await ref.get();
      if (!bestaand.exists) continue;
      const nu = Date.now();
      await ref.update({ config: cfg });
      await ref.collection('instellingenLog').add({
        veld: 'alles', van: (bestaand.data() || {}).config ?? null, naar: cfg,
        door: auth.uid, doorNaam: callerNaam, op: nu,
        datum: new Date(nu).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam' }),
        reden: 'reservekopie teruggezet',
      });
      geschreven++;
    }
    let batch = fs.batch();
    let inBatch = 0;
    const commitAlsNodig = async (force = false) => {
      // Firestore staat maximaal 500 schrijfacties per batch toe.
      if (force || inBatch >= 400) { await batch.commit(); batch = fs.batch(); inBatch = 0; }
    };

    for (const [ladderId, blok] of Object.entries(ladders)) {
      const ref = fs.collection('ladders').doc(ladderId);

      for (const [uid, d] of Object.entries(blok.punten || {})) {
        batch.set(ref.collection('punten').doc(uid), d); inBatch++; geschreven++;
        await commitAlsNodig();
      }
      for (const [pid, d] of Object.entries(blok.verwerkt || {})) {
        batch.set(ref.collection('verwerkt').doc(pid), d); inBatch++; geschreven++;
        await commitAlsNodig();
      }
      for (const [pid, d] of Object.entries(blok.teruggedraaid || {})) {
        batch.set(ref.collection('teruggedraaid').doc(pid), d); inBatch++; geschreven++;
        await commitAlsNodig();
      }
      for (const [pid, d] of Object.entries(blok.partijen || {})) {
        const { _scores, ...meta } = d || {};
        batch.set(ref.collection('partijen').doc(pid), meta); inBatch++; geschreven++;
        await commitAlsNodig();
        for (const [uid, sc] of Object.entries(_scores || {})) {
          batch.set(ref.collection('partijen').doc(pid).collection('scores').doc(uid), sc);
          inBatch++; geschreven++;
          await commitAlsNodig();
        }
      }
    }
    await commitAlsNodig(true);

    // v6.8.0 (route stap 2a): de standen uit de reservekopie. Tot nu schreef de
    // app ze zelf, buiten het logboek. Nu per ladder in één transactie op het
    // ladderblad (standVersie), met een regel "reservekopie" in het logboek.
    // Input: standen: { ladderId: { uid: { rank, partijen, gewonnen, ... } } }
    const standenKopie = (data?.standen && typeof data.standen === 'object') ? data.standen : {};
    for (const [ladderId, rijen] of Object.entries(standenKopie)) {
      if (!rijen || typeof rijen !== 'object' || Array.isArray(rijen)) continue;
      const ref = fs.collection('ladders').doc(ladderId);
      const uids = Object.keys(rijen).filter(u => rijen[u] && typeof rijen[u] === 'object');
      if (!uids.length) continue;
      // v6.16.0 (route stap 3b): alleen de leden (de ledenlijst is net met het
      // ladderblad teruggezet), opnieuw 1..N; leden zonder regel in de kopie
      // onderaan, standen van niet-leden weg. Tot nu zette dit de kopie
      // precies terug, ook met gaten en plekken zonder lid — en daarna was
      // Ladder-integriteit nodig.
      const n = await fs.runTransaction(async (tx) => {
        const [lSnap, sSnap] = await Promise.all([tx.get(ref), tx.get(ref.collection('standen'))]);
        if (!lSnap.exists) return 0;
        const leden = ((lSnap.data() || {}).spelerIds || []).filter(id => typeof id === 'string');
        const huidig = {}; sSnap.forEach(d => { huidig[d.id] = d.data() || {}; });
        const metRij = leden.filter(u => uids.includes(u));
        const volgorde = _sorteerOpRang(metRij, rijen).concat(_sorteerOpRang(leden.filter(u => !metRij.includes(u)), huidig));
        Object.keys(huidig).filter(u => !leden.includes(u)).forEach(u => tx.delete(ref.collection('standen').doc(u)));
        const stand = volgorde.map((u, i) => {
          const r = rijen[u] || huidig[u] || {};
          const regel = { ...(rijen[u] || {}), rank: i + 1, partijen: r.partijen || 0, gewonnen: r.gewonnen || 0 };
          if (rijen[u]) tx.set(ref.collection('standen').doc(u), regel);
          else tx.set(ref.collection('standen').doc(u), regel, { merge: true });
          return { uid: u, rank: i + 1, partijen: r.partijen || 0, gewonnen: r.gewonnen || 0 };
        });
        _logGebeurtenis(tx, ref, lSnap.data(), { soort: 'reservekopie', door: auth.uid, stand });
        tx.update(ref, { standVersie: FieldValue.increment(1) });
        return volgorde.length;
      });
      geschreven += n;
    }
    return { success: true, geschreven };
  }
);

// ============================================================
//  ONDERHOUDSFUNCTIES — v5.2.1
// ------------------------------------------------------------
//  Uit de audit kwam dat drie beheerhandelingen wél `standen` bijwerkten maar
//  niet de collecties die er sinds v4.2.0 bij horen. Dat liet telkens een
//  half-consistente ladder achter:
//   - toernooi-uitslag  -> standen kregen nieuwe rangen, punten bleven op de
//                          oude waarde staan. De volgorde klopte (die komt uit
//                          standen), maar pasPuntenAan sorteert op punten en
//                          kon de ladder daarna verkeerd herschikken.
//   - nieuw seizoen     -> standen werden gereset, maar punten (en daarmee
//                          activiteitVerschuiving), partijen, verwerkt en
//                          teruggedraaid bleven staan. Het nieuwe seizoen
//                          begon dus met de activiteitsboekhouding van het
//                          vorige.
//   - ladder verwijderen-> alleen het ladderdocument ging weg; Firestore
//                          verwijdert subcollecties niet mee.
//
//  Alle drie lopen nu via de Admin SDK, zodat de afgeschermde collecties
//  meegenomen kunnen worden. Coordinator/beheerder-only.
// ============================================================

// Verwijdert een (sub)collectie in blokken. Firestore kent geen cascade-delete
// en een batch mag maximaal 500 schrijfacties bevatten.
async function _wisCollectie(colRef, perKeer = 300) {
  let totaal = 0;
  for (;;) {
    const snap = await colRef.limit(perKeer).get();
    if (snap.empty) break;
    const batch = colRef.firestore.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    totaal += snap.size;
    if (snap.size < perKeer) break;
  }
  return totaal;
}

// Verwijdert alle partijen van een ladder, inclusief hun scores-subcollectie.
async function _wisPartijen(ladderRef) {
  const partijen = await ladderRef.collection('partijen').get();
  let totaal = 0;
  for (const p of partijen.docs) {
    totaal += await _wisCollectie(p.ref.collection('scores'));
    await p.ref.delete();
    totaal++;
  }
  return totaal;
}

/**
 * v5.2.1 — Schrijf de standen na een toernooi weg, mét punten.
 *
 * v6.16.0 (route stap 3b): de app stuurt de toernooi-UITSLAG
 *   { ladderId, isTest, toernooiId, toernooiNaam, deelnemers: [{ uid, pt, w }] }
 * (in de volgorde van de uitslag) en de server rekent de stand uit met
 * pasToernooiToe — alleen over leden, opnieuw 1..N, standen van niet-leden
 * weg. De logboekregel draagt de uitslag, zodat narekenen en doorrekenen hem
 * kunnen volgen.
 * Een oude app-versie stuurt nog de hele stand
 *   { ladderId, isTest, standen: [{ uid, rank, partijen, gewonnen }] }:
 * die wordt overgenomen, maar alleen voor leden (leden die er niet in staan
 * onderaan, op hun huidige volgorde). Zo'n toernooi kan later niet worden
 * doorgerekend, alleen op "telt niet mee".
 * Output: { success: true, aantal }
 */
exports.verwerkToernooiStanden = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const ladderId = data?.ladderId;
    const isTest   = data?.isTest === true;
    if (!ladderId) throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');
    const metUitslag = data?.deelnemers !== undefined && data?.deelnemers !== null;
    const deelnemers = metUitslag ? _toernooiDeelnemers(data.deelnemers) : null;
    if (metUitslag && !deelnemers) throw new HttpsError('invalid-argument', 'De toernooi-uitslag klopt niet.');
    const rijen    = Array.isArray(data?.standen) ? data.standen : [];
    if (metUitslag ? deelnemers.length === 0 : rijen.length === 0) return { success: true, aantal: 0 };

    const fs = fsVoor(isTest);
    await _eisCoordinator(fs, auth.uid);

    const ladderRef  = fs.collection('ladders').doc(ladderId);
    const standenCol = ladderRef.collection('standen');
    const puntenCol  = ladderRef.collection('punten');
    // v6.6.3: in één transactie op het ladderblad (standVersie), zodat een
    // partij die tegelijk binnenkomt niet door de toernooistand heen schrijft.
    const aantal = await fs.runTransaction(async (tx) => {
      const [puntenSnap, ladderSnap, standenSnap] = await Promise.all([tx.get(puntenCol), tx.get(ladderRef), tx.get(standenCol)]);
      if (!ladderSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
      const ladderT = ladderSnap.data() || {};
      const bestaand = {}; puntenSnap.forEach(d => { bestaand[d.id] = d.data() || {}; });
      const standen = {}; standenSnap.forEach(d => { standen[d.id] = d.data() || {}; });
      const cfg = { ...DEFAULT_LADDER_CONFIG, ...(ladderT.config || {}) };
      const onderaan = cfg.zonderPartijenOnderaan === true;
      const leden = (ladderT.spelerIds || []).filter(id => typeof id === 'string');

      let volgorde, tellers = {};
      if (metUitslag) {
        const voor = _sorteerOpRang(leden, standen);
        voor.forEach(u => { tellers[u] = { partijen: (standen[u] || {}).partijen || 0, gewonnen: (standen[u] || {}).gewonnen || 0 }; });
        const uit = pasToernooiToe(voor, tellers, deelnemers);
        tellers = uit.tellers;
        volgorde = uit.volgorde;
      } else {
        // Oude app: zijn volgorde voor de leden die hij noemt; de rest onderaan.
        const opgegeven = {};
        rijen.filter(r => r && typeof r.uid === 'string').forEach(r => { opgegeven[r.uid] = r; });
        const genoemd = leden.filter(u => opgegeven[u])
          .sort((a, b) => ((opgegeven[a].rank || 9999) - (opgegeven[b].rank || 9999)) || (a < b ? -1 : 1));
        volgorde = genoemd.concat(_sorteerOpRang(leden.filter(u => !opgegeven[u]), standen));
        volgorde.forEach(u => {
          const r = opgegeven[u] || standen[u] || {};
          tellers[u] = { partijen: r.partijen ?? 0, gewonnen: r.gewonnen ?? 0 };
        });
      }
      // v6.2.0: daarna eventueel "zonder partijen onderaan".
      volgorde = zonderPartijenOnderaan(volgorde.map(uid => ({ uid, partijen: tellers[uid].partijen })), onderaan).map(x => x.uid);

      Object.keys(standen).filter(u => !leden.includes(u)).forEach(u => tx.delete(standenCol.doc(u)));
      volgorde.forEach((uid, i) => {
        const rank = i + 1;
        tx.set(standenCol.doc(uid), {
          rank, partijen: tellers[uid].partijen, gewonnen: tellers[uid].gewonnen,
          prevRank: (standen[uid] || {}).rank ?? null,
        }, { merge: true });
        tx.set(puntenCol.doc(uid), {
          score: scoreVoorPositie(rank),
          basisScore: scoreVoorPositie(rank),
          // De activiteitsboekhouding blijft ongemoeid: een toernooi is een
          // sportieve verschuiving, geen activiteitscorrectie.
          activiteitVerschuiving: bestaand[uid]?.activiteitVerschuiving ?? 0,
          bijgewerkt: Date.now(),
        }, { merge: true });
      });
      const stand = volgorde.map((uid, i) => ({ uid, rank: i + 1, partijen: tellers[uid].partijen, gewonnen: tellers[uid].gewonnen }));
      // v6.7.0: logboek. v6.16.0: met de uitslag, de leden en de regel.
      _logGebeurtenis(tx, ladderRef, ladderT, {
        soort: 'toernooi', door: auth.uid, toernooiId: typeof data?.toernooiId === 'string' ? data.toernooiId : null,
        toernooiNaam: typeof data?.toernooiNaam === 'string' ? data.toernooiNaam.slice(0, 100) : null,
        ...(metUitslag ? { deelnemers, leden, regels: { zonderPartijenOnderaan: onderaan } } : {}),
        volgorde: stand, stand,
      });
      tx.update(ladderRef, { standVersie: FieldValue.increment(1) });   // v6.6.3
      return volgorde.length;
    });
    return { success: true, aantal };
  }
);

// ============================================================
//  v6.10.0 (route stap 4a) — LADDERBEHEER VIA DE SERVER
// ------------------------------------------------------------
//  Tot nu deed de app dit zelf: nieuw seizoen in zeven losse stappen (met de
//  hele archieflijst terugschrijven), een seizoen uit het archief halen, een
//  ladder maken, de volgorde van de ladders, het betaald-vinkje en een
//  reservekopie terugzetten. Nu elk één opdracht; alles controleert de server.
// ============================================================
async function _eisBeheerder(fs, uid) {
  const snap = await fs.collection('spelers').doc(uid).get();
  if (!snap.exists || snap.data().rol !== 'beheerder') {
    throw new HttpsError('permission-denied', 'Alleen de beheerder mag dit doen.');
  }
}
const _sleutelVanStand = (lijst) => JSON.stringify((lijst || []).map(r => [r.uid, r.rank || 0, r.partijen || 0, r.gewonnen || 0]));

/**
 * startNieuwSeizoen — v6.10.0. Input: { ladderId, isTest, naam, volgorde: [uid], stand: [{uid, rank, partijen, gewonnen}] }
 * `stand` is de stand die het venster liet zien; is die intussen veranderd,
 * dan gebeurt er niets. Volgorde: (1) controle, (2) snapshot "Eindstand",
 * (3) de eindstand vooraan in het archief, (4) de nieuwe beginstand,
 * (5) scorekaarten en snapshots van de ladder opruimen (behalve Eindstand),
 * (6) snapshot "Beginstand". Mislukt 1–3, dan is er niets veranderd.
 */
exports.startNieuwSeizoen = onCall(
  { region: 'europe-west1', timeoutSeconds: 300 },
  async (request) => {
    const { auth, data, ladderId, fs, ladderRef } = await _partijContext(request);
    await _eisCoordinator(fs, auth.uid);
    const naam = String(data?.naam || '').trim().slice(0, 100);
    if (!naam) throw new HttpsError('invalid-argument', 'Geef het seizoen een naam.');
    const volgorde = _uidLijst(data?.volgorde);
    if (!volgorde.length) throw new HttpsError('invalid-argument', 'De nieuwe beginstand is leeg.');

    // 1) Is de stand nog wat het venster liet zien?
    const [lSnap, sSnap] = await Promise.all([ladderRef.get(), ladderRef.collection('standen').get()]);
    if (!lSnap.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
    const ladder = lSnap.data() || {};
    const leden = (ladder.spelerIds || []).filter(id => typeof id === 'string');
    if (volgorde.some(u => !leden.includes(u))) throw new HttpsError('invalid-argument', 'De beginstand bevat iemand die niet in de ladder zit.');
    const profielen = {};
    await Promise.all(leden.map(async u => { const d = await fs.collection('spelers').doc(u).get(); if (d.exists) profielen[u] = d.data() || {}; }));
    const huidig = sSnap.docs.filter(d => leden.includes(d.id)).map(d => {
      const st = d.data() || {}, pr = profielen[d.id] || {};
      return { uid: d.id, naam: pr.naam || d.id, hcp: (typeof pr.hcp === 'number' && Number.isFinite(pr.hcp)) ? pr.hcp : null,
        rank: st.rank || 0, partijen: st.partijen || 0, gewonnen: st.gewonnen || 0 };
    }).sort((a, b) => (a.rank || 999) - (b.rank || 999));
    if (Array.isArray(data?.stand) && _sleutelVanStand(data.stand) !== _sleutelVanStand(huidig)) {
      throw new HttpsError('failed-precondition', 'De stand is intussen veranderd — er is niets veranderd. Open het venster opnieuw.');
    }

    // 2) Terugzetpunt.
    const eindLabel = `Eindstand ${naam}`;
    await _maakSnapshotIntern(fs, ladderId, eindLabel, auth.uid);

    // 3) De eindstand vooraan in het archief — alleen die ene regel erbij.
    const nu = Date.now();
    const archiefRef = fs.collection('ladder').doc('archief');
    await fs.runTransaction(async (tx) => {
      const a = await tx.get(archiefRef);
      const lijst = a.exists && Array.isArray((a.data() || {}).seizoenen) ? a.data().seizoenen : [];
      tx.set(archiefRef, { seizoenen: [{
        naam, ladderId, ladderNaam: ladder.naam || ladderId,
        datum: new Date(nu).toLocaleDateString('nl-NL', { timeZone: 'Europe/Amsterdam' }),
        timestamp: nu,
        eindstand: huidig.map(x => ({ rank: x.rank, naam: x.naam, partijen: x.partijen, gewonnen: x.gewonnen, hcp: Math.round(x.hcp ?? 0) })),
      }, ...lijst] }, { merge: true });
    });

    // 4) De nieuwe beginstand.
    const r = await _resetSeizoenIntern(fs, ladderRef, volgorde, naam, auth.uid);

    // 5) Scorekaarten en snapshots van deze ladder opruimen (behalve het
    //    terugzetpunt), en de oude zonder ladder.
    let opgeruimd = 0;
    const weg = async (q, houd = () => false) => {
      const snap = await q.get();
      for (const d of snap.docs) { if (!houd(d.data() || {})) { await d.ref.delete(); opgeruimd++; } }
    };
    await weg(fs.collection('uitslagen').where('ladderId', '==', ladderId));
    await weg(fs.collection('snapshots').where('ladderId', '==', ladderId), x => x.label === eindLabel);
    try {
      for (const c of ['uitslagen', 'snapshots']) {
        const snap = await fs.collection(c).get();
        for (const d of snap.docs) { if (!(d.data() || {}).ladderId) { await d.ref.delete(); opgeruimd++; } }
      }
    } catch (e) { console.warn('oude documenten zonder ladder opruimen mislukt:', e?.message); }

    // 6) Snapshot van de nieuwe beginstand. Lukt die niet, dan is het seizoen
    //    toch gestart; dat staat in het antwoord.
    let beginGelukt = true;
    try { await _maakSnapshotIntern(fs, ladderId, `Beginstand ${naam}`, auth.uid); }
    catch (e) { beginGelukt = false; console.warn('snapshot Beginstand mislukt:', e?.message); }

    return { success: true, spelers: r.spelers, opgeruimd: r.opgeruimd + opgeruimd, beginGelukt };
  }
);

/**
 * verwijderArchiefSeizoen — v6.10.0. Input: { isTest, ladderId, timestamp, naam }
 * Haalt alleen die ene regel uit het archief (beheerder). Tot nu schreef de
 * app de hele lijst terug zoals het toestel hem kende.
 */
exports.verwijderArchiefSeizoen = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request); weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const fs = fsVoor(data?.isTest === true);
    await _eisBeheerder(fs, auth.uid);
    const archiefRef = fs.collection('ladder').doc('archief');
    const res = await fs.runTransaction(async (tx) => {
      const a = await tx.get(archiefRef);
      const lijst = a.exists && Array.isArray((a.data() || {}).seizoenen) ? a.data().seizoenen : [];
      const rest = lijst.filter(x => !(x && x.timestamp === data?.timestamp && (x.ladderId || null) === (data?.ladderId || null) && x.naam === data?.naam));
      if (rest.length === lijst.length) return { gevonden: false };
      tx.set(archiefRef, { seizoenen: rest }, { merge: true });
      return { gevonden: true };
    });
    return { success: true, ...res };
  }
);

/**
 * maakLadder — v6.10.0. Input: { isTest, id, naam, type }
 * Een nieuwe ladder met de standaardinstellingen (coördinator).
 */
exports.maakLadder = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request); weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const fs = fsVoor(data?.isTest === true);
    await _eisCoordinator(fs, auth.uid);
    const id = String(data?.id || '');
    const naam = String(data?.naam || '').trim().slice(0, 100);
    // v6.13.1: de knock-out is weg (besluit Sierk 7 dec 2026); altijd ranking.
    const type = 'ranking';
    if (!/^[a-z0-9_]{3,140}$/.test(id)) throw new HttpsError('invalid-argument', 'Ongeldige ladder-naam.');
    if (!naam) throw new HttpsError('invalid-argument', 'Geef de ladder een naam.');
    const ref = fs.collection('ladders').doc(id);
    await fs.runTransaction(async (tx) => {
      const b = await tx.get(ref);
      if (b.exists) throw new HttpsError('already-exists', 'Er bestaat al een ladder met die naam.');
      tx.set(ref, { naam, type, spelerIds: [], config: { ...DEFAULT_LADDER_CONFIG }, actievePartijen: [], uitslagen: [] });
    });
    return { success: true, id };
  }
);

/**
 * zetLadderVolgorde — v6.10.0. Input: { isTest, volgorde: [ladderId] } (coördinator)
 */
exports.zetLadderVolgorde = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request); weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const fs = fsVoor(data?.isTest === true);
    await _eisCoordinator(fs, auth.uid);
    // Ladder-namen kunnen kort zijn ('mp'); daarom niet _uidLijst (die is voor speler-nummers).
    const volgorde = Array.isArray(data?.volgorde)
      ? [...new Set(data.volgorde.filter(x => typeof x === 'string' && x.length >= 1 && x.length <= 200))] : [];
    const bestaand = (await fs.collection('ladders').get()).docs.map(d => d.id);
    if (volgorde.some(id => !bestaand.includes(id))) throw new HttpsError('invalid-argument', 'Onbekende ladder in de volgorde.');
    await fs.collection('ladder').doc('ladderVolgorde').set({ volgorde });
    return { success: true };
  }
);

/**
 * zetBetaald — v6.10.0. Input: { isTest, ladderId, uid, aan } (coördinator)
 * Alleen het ene vinkje.
 */
exports.zetBetaald = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs, ladderRef } = await _partijContext(request);
    await _eisCoordinator(fs, auth.uid);
    const uid = data?.uid;
    if (typeof uid !== 'string' || uid.length < 3 || uid.length > 200 || uid.includes('.')) throw new HttpsError('invalid-argument', 'Ongeldige speler.');
    if (!(await ladderRef.get()).exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
    await ladderRef.update({ ['betaald.' + uid]: data?.aan === true ? true : FieldValue.delete() });
    return { success: true };
  }
);

/**
 * zetReservekopieTerug — v6.10.0. Input: { isTest, collectie, docs: { id: data } }
 *   of { isTest, documenten: { id: data } } voor ladder/{id}.
 * Beheerder. Per stuk aangeroepen door de app (Beheer › reservekopie
 * terugzetten). Bij ladderbladen blijven de instellingen, het volgnummer van
 * de stand en het tijdstip van de laatste puntenaanpassing zoals ze nu zijn
 * (de instellingen gaan apart, met logboek, via importeerBackupExtra); de
 * standen gaan apart via importeerBackupExtra (met logboek).
 */
const RESERVEKOPIE_COLLECTIES = ['ladders', 'spelers', 'toernooien', 'uitslagen', 'snapshots'];
exports.zetReservekopieTerug = onCall(
  { region: 'europe-west1', timeoutSeconds: 300 },
  async (request) => {
    weigerPinSessie(request); weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const fs = fsVoor(data?.isTest === true);
    await _eisBeheerder(fs, auth.uid);
    const naamGoed = (id) => typeof id === 'string' && /^[A-Za-z0-9_.-]{1,200}$/.test(id) && id !== '.' && id !== '..';
    let geschreven = 0;
    if (data?.documenten && typeof data.documenten === 'object') {
      for (const [id, d] of Object.entries(data.documenten)) {
        if (!naamGoed(id) || !d || typeof d !== 'object') continue;
        await fs.collection('ladder').doc(id).set(d); geschreven++;
      }
      return { success: true, geschreven };
    }
    const c = data?.collectie;
    if (!RESERVEKOPIE_COLLECTIES.includes(c)) throw new HttpsError('invalid-argument', 'Onbekende collectie.');
    for (const [id, d] of Object.entries(data?.docs || {})) {
      if (!naamGoed(id) || !d || typeof d !== 'object') continue;
      const kopie = { ...d };
      delete kopie._standen;
      if (c === 'ladders') {
        const nu = await fs.collection('ladders').doc(id).get();
        delete kopie.config;
        for (const veld of ['config', 'standVersie', 'laatstePuntenAanpassing']) {
          if (nu.exists && nu.data()[veld] !== undefined) kopie[veld] = nu.data()[veld];
          else delete kopie[veld];
        }
      }
      await fs.collection(c).doc(id).set(kopie); geschreven++;
    }
    return { success: true, geschreven };
  }
);

// resetLadderSeizoen — v6.16.0 (route stap 3b): vervangen door Seizoen doorrekenen;
// weigert altijd. Zie _vervangenDoorDoorrekenen.
exports.resetLadderSeizoen = onCall({ region: 'europe-west1' }, async () => _vervangenDoorDoorrekenen());

// v6.10.0: de beginstand van een nieuw seizoen zetten, ook gebruikt door
// startNieuwSeizoen. Geeft { spelers, opgeruimd }.
async function _resetSeizoenIntern(fs, ladderRef, volgorde, naam, door) {
    // v6.6.2: sinds de standen van wie niet in de volgorde staat worden
    // opgeruimd, zou een lege volgorde álle standen wissen. De app stuurt dat
    // nooit; de server weigert het ook.
    if (volgorde.length === 0) throw new HttpsError('invalid-argument', 'De nieuwe beginstand is leeg.');

    let opgeruimd = 0;
    opgeruimd += await _wisCollectie(ladderRef.collection('punten'));
    opgeruimd += await _wisPartijen(ladderRef);
    opgeruimd += await _wisCollectie(ladderRef.collection('verwerkt'));
    opgeruimd += await _wisCollectie(ladderRef.collection('teruggedraaid'));

    // Standen resetten op de nieuwe volgorde, tellers op nul.
    // v6.6.2 (stap 1a): en de standen van wie NIET in de nieuwe volgorde staat
    // (oud-leden) weg — die bleven tot nu met hun oude plek op de achtergrond
    // staan (kaart L11/G).
    // v6.6.3: dit deel in één transactie op het ladderblad (standVersie).
    const oudLeden = await fs.runTransaction(async (tx) => {
    const [bestaandeStanden, _lT] = await Promise.all([
      tx.get(ladderRef.collection('standen')), tx.get(ladderRef)]);   // v6.7.0: ladderblad voor het logboek
    const inVolgorde = new Set(volgorde);
    const batch = tx;
    let oudLeden = 0;
    bestaandeStanden.forEach(d => { if (!inVolgorde.has(d.id)) { batch.delete(d.ref); oudLeden++; } });
    volgorde.forEach((uid, i) => {
      batch.set(ladderRef.collection('standen').doc(uid), {
        rank: i + 1, partijen: 0, gewonnen: 0, prevRank: null,
      });
    });
    // v6.6.2: het seizoen wordt een vast begrip op het ladderblad. Alles wat
    // per seizoen telt (activiteit, toernooien) telt vanaf deze start.
    // v6.7.0: logboek.
    _logGebeurtenis(tx, ladderRef, _lT.data(), { soort: 'seizoen', door, naam, volgorde,
      stand: _standRegels(volgorde, {}, volgorde) });   // v6.8.0
    // v6.7.0 (route stap 1b): ook de uitslagenlijst, de lopende partijen en
    // de betaald-vinkjes leeg — dat deed de app tot nu zelf, vlak hiervoor.
    batch.set(ladderRef, { seizoen: { naam, start: Date.now() },
      uitslagen: [], actievePartijen: [], betaald: FieldValue.delete(),
      standVersie: FieldValue.increment(1) }, { merge: true });   // v6.6.3
    return oudLeden;
    });

    return { spelers: volgorde.length, opgeruimd: opgeruimd + oudLeden };
}

/**
 * v5.2.1 — Verwijder een ladder inclusief al zijn subcollecties.
 * Firestore verwijdert subcollecties niet mee met het bovenliggende document;
 * zonder dit bleven standen, punten, partijen en verwerkt onzichtbaar achter.
 *
 * Input:  { ladderId, isTest }
 * Output: { success: true, opgeruimd }
 */
exports.verwijderLadderVolledig = onCall(
  { region: 'europe-west1', timeoutSeconds: 300 },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const ladderId = data?.ladderId;
    const isTest   = data?.isTest === true;
    if (!ladderId) throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');

    const fs = fsVoor(isTest);
    await _eisCoordinator(fs, auth.uid);

    const ladderRef = fs.collection('ladders').doc(ladderId);
    let opgeruimd = 0;
    opgeruimd += await _wisCollectie(ladderRef.collection('standen'));
    opgeruimd += await _wisCollectie(ladderRef.collection('punten'));
    opgeruimd += await _wisPartijen(ladderRef);
    opgeruimd += await _wisCollectie(ladderRef.collection('verwerkt'));
    opgeruimd += await _wisCollectie(ladderRef.collection('teruggedraaid'));
    opgeruimd += await _wisCollectie(ladderRef.collection('gebeurtenissen'));   // v6.7.0
    opgeruimd += await _wisCollectie(ladderRef.collection('narekenen'));        // v6.10.0
    await ladderRef.delete();

    return { success: true, opgeruimd };
  }
);

/**
 * v5.2.1 — Ruim een Auth-account op waarvan het profiel niet kon worden
 * aangemaakt tijdens de bulk-import.
 *
 * Bleef zo'n account staan, dan kon iemand wel inloggen maar had de app geen
 * profiel: een half account dat alleen handmatig in de Firebase console op te
 * ruimen was. De functie weigert bewust als er wél een profiel bestaat.
 *
 * Input:  { targetUid, isTest }
 * Output: { success: true }
 */
exports.verwijderWeesAccount = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    // v5.12.3 — TWEE WIJZIGINGEN, allebei omdat het opruimen half bleef steken.
    //
    // 1. Ook een COORDINATOR mag dit. Gemeten op 13 september 2026: de
    //    coordinator ruimt de gastlogins op, het PROFIEL verdwijnt (dat doet de
    //    app zelf), maar deze functie weigerde en het Auth-account bleef staan.
    //    Daarmee bleef de inlognaam bezet, en kreeg dezelfde speler bij het
    //    volgende toernooi `sierk2`. Een coordinator maakt die gastaccounts ook
    //    zelf aan; ze weer kunnen weghalen hoort daarbij.
    //
    // 2. `targetEmail` mag in plaats van `targetUid`. Een account waarvan het
    //    profiel al weg is, is vanaf de app niet meer te vinden — je kent zijn
    //    uid niet. Via het e-mailadres wel. Zo zijn ook de wezen op te ruimen
    //    die er al stonden.
    //
    // ⚠ De veiligheidsklep blijft ongewijzigd en is de echte grendel: alleen
    // accounts ZONDER profiel mogen weg. Een clublid heeft altijd een profiel.
    const { auth, data } = request;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    const targetEmail = typeof data?.targetEmail === 'string' ? data.targetEmail.trim() : '';
    let targetUid = data?.targetUid;
    const isTest    = data?.isTest === true;
    if ((!targetUid || typeof targetUid !== 'string') && !targetEmail) {
      throw new HttpsError('invalid-argument', 'targetUid of targetEmail ontbreekt.');
    }

    const fs = fsVoor(isTest);
    const callerSnap = await fs.collection('spelers').doc(auth.uid).get();
    const rol = callerSnap.exists ? callerSnap.data().rol : null;
    // v6.0.0: ook de toernooileider — hij maakt en ruimt de gastaccounts van
    // zijn toernooien op. De veiligheidsklep hieronder (alleen accounts ZONDER
    // profiel) blijft voor iedereen gelden.
    if (rol !== 'beheerder' && rol !== 'coordinator' && rol !== 'toernooileider') {
      throw new HttpsError('permission-denied', 'Alleen een beheerder, coordinator of toernooileider mag dit.');
    }

    if (!targetUid) {
      try {
        const viaMail = await getAuth().getUserByEmail(targetEmail);
        targetUid = viaMail.uid;
      } catch (e) {
        if (e?.code === 'auth/user-not-found') return { success: true, alWeg: true };
        throw new HttpsError('internal', 'Opzoeken mislukt: ' + e.message);
      }
    }

    // Veiligheidsklep: alleen accounts zonder profiel mogen weg.
    const target = await fs.collection('spelers').doc(targetUid).get();
    if (target.exists) {
      throw new HttpsError('failed-precondition',
        'Dit account heeft een profiel — verwijder de speler via het spelersbeheer.');
    }

    try { await getAuth().deleteUser(targetUid); }
    catch (e) {
      if (e?.code === 'auth/user-not-found') return { success: true, alWeg: true };
      throw new HttpsError('internal', 'Verwijderen mislukt: ' + e.message);
    }
    return { success: true, uid: targetUid };
  }
);

// ============================================================
//  Scorekaart scannen — v3.0.0-11.108
//  Analyseert een foto van een golfscorekaart en extraheert
//  par en stroke index (SI) per hole via Claude Vision.
//
//  Setup (eenmalig):
//    firebase functions:secrets:set ANTHROPIC_API_KEY
//    → plak je Anthropic API key
//
//  Input:  { imageBase64: "...", mediaType: "image/jpeg" }
//  Output: { holes: [{ hole: 1, par: 4, si: 10 }, ...] }
// ============================================================
exports.scanScorekaart = onCall(
  { region: 'europe-west1', secrets: [anthropicKey], timeoutSeconds: 30 },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { auth, data } = request;

    if (!auth?.uid) {
      throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
    }

    const { imageBase64, mediaType } = data || {};
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      throw new HttpsError('invalid-argument', 'imageBase64 ontbreekt.');
    }

    const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
    const mType = validTypes.includes(mediaType) ? mediaType : 'image/jpeg';

    // Max 4MB base64 (~3MB afbeelding)
    if (imageBase64.length > 4 * 1024 * 1024) {
      throw new HttpsError('invalid-argument', 'Afbeelding te groot (max ~3MB).');
    }

    const apiKey = anthropicKey.value();
    if (!apiKey) {
      throw new HttpsError('failed-precondition',
        'ANTHROPIC_API_KEY is niet ingesteld. Draai: firebase functions:secrets:set ANTHROPIC_API_KEY');
    }

    const prompt = `Analyseer deze foto van een golf-scorekaart. Lees de PAR en Stroke Index (SI) voor elke hole.

Belangrijke instructies:
- Zoek de rij met "PAR" en de rij met "SI" of "HCP" of "Stroke Index"
- Geef het resultaat als een JSON array
- Gebruik ALLEEN de getallen die je op de kaart ziet, verzin niets
- Als je 9 holes ziet, geef 9 objecten. Als je 18 holes ziet, geef 18 objecten.
- Als je een waarde niet kunt lezen, gebruik null

Antwoord ALLEEN met de JSON array, geen uitleg, geen markdown:
[{"hole":1,"par":4,"si":10},{"hole":2,"par":3,"si":18}]`;

    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 1024,
          messages: [{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mType, data: imageBase64 } },
              { type: 'text', text: prompt }
            ]
          }]
        })
      });

      if (!response.ok) {
        const errBody = await response.text();
        console.error('Anthropic API fout:', response.status, errBody);
        throw new HttpsError('internal', `API fout (${response.status})`);
      }

      const result = await response.json();
      const text = result.content?.[0]?.text || '';

      // Parse JSON uit het antwoord
      let holes;
      try {
        // Strip eventuele markdown code fences
        const clean = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
        holes = JSON.parse(clean);
      } catch(e) {
        console.error('JSON parse mislukt:', text);
        throw new HttpsError('internal', 'Kon de scorekaart niet lezen. Probeer een duidelijkere foto.');
      }

      // Validatie
      if (!Array.isArray(holes) || holes.length === 0) {
        throw new HttpsError('internal', 'Geen holes herkend. Probeer een duidelijkere foto.');
      }

      return { holes };
    } catch(e) {
      if (e instanceof HttpsError) throw e;
      console.error('scanScorekaart fout:', e);
      throw new HttpsError('internal', 'Scan mislukt: ' + e.message);
    }
  }
);

// ============================================================
//  v6.12.0 (route stap 4b) — SPELERS, ACCOUNTS EN REGISTREREN
// ------------------------------------------------------------
//  Tot nu schreef de app profielen, de clubinstellingen en de uitnodiging
//  zelf, en maakte hij inlogaccounts via een tweede Firebase-verbinding in de
//  app. Nu doet de server dat. Wie wat mag blijft zoals de regels het
//  toelaten: profielen de beheerder; een toernooigast opruimen ook de
//  coördinator en de toernooileider; een uitnodiging de coördinator.
//
//  Gemeten op 6.11.0 met de regels aan: registreren via een uitnodigingslink
//  mislukte ("password must be string"). Een nieuwkomer mag het
//  beginwachtwoord (ladder/config) niet lezen. Hier leest de server het zelf.
// ============================================================
const EMAIL_SUFFIX = '@MPladder.stb';
const DEFAULT_HCP  = 10;
const ROLLEN  = ['speler', 'coordinator', 'toernooileider', 'beheerder'];
const STIJLEN = ['club', 'matchcheck', 'papier'];

// Letterlijk gelijk aan genereerEmail in js/config.js (rekentest).
function genereerEmail(voornaam, achternaam) {
  const clean = (s) => (s || '').toLowerCase().replace(/\s+/g, '');
  return `${clean(voornaam)}.${clean(achternaam)}${EMAIL_SUFFIX}`;
}

const _tekst = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const _isDocId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200 && !v.includes('/');
function _hcpOfFout(v) {
  const hcp = Math.round(Number(v));
  if (v === null || v === '' || !Number.isFinite(hcp) || hcp < -10 || hcp > 54) {
    throw new HttpsError('invalid-argument', 'Ongeldige handicap.');
  }
  return hcp;
}
function _ladderIdLijst(v) {
  return Array.isArray(v) ? [...new Set(v.filter(x => _isDocId(x) && x.length <= 140))] : [];
}
async function _ingelogdContext(request) {
  weigerPinSessie(request);
  weigerRondeSessie(request);
  const { auth, data } = request;
  if (!auth?.uid) throw new HttpsError('unauthenticated', 'Je moet ingelogd zijn.');
  const isTest = data?.isTest === true;
  return { auth, data, isTest, fs: fsVoor(isTest) };
}
// Een speler in de gekozen ladders: dezelfde bouwsteen als Beheer › Spelers.
async function _zetInLadders(fs, ladderIds, uid, door) {
  let ladders = 0; const mislukt = [];
  for (const id of ladderIds) {
    try {
      const r = await _wijzigLeden(fs, fs.collection('ladders').doc(id), id, door, [uid], []);
      ladders += r.erbij || 0;
    } catch (e) { mislukt.push(id); console.error('in de ladder zetten mislukt:', id, e.message); }
  }
  return { ladders, mislukt };
}
async function _maakInlog(email, wachtwoord, bezetTekst) {
  try { return (await getAuth().createUser({ email, password: wachtwoord })).uid; }
  catch (e) {
    if (e?.code === 'auth/email-already-exists') throw new HttpsError('already-exists', bezetTekst);
    if (e?.code === 'auth/invalid-email') throw new HttpsError('invalid-argument', 'Ongeldig e-mailadres: ' + email);
    if (e?.code === 'auth/invalid-password') throw new HttpsError('invalid-argument', 'Het wachtwoord moet minimaal 6 tekens zijn.');
    throw new HttpsError('internal', 'Account aanmaken mislukt: ' + e.message);
  }
}

/**
 * maakSpeler — v6.12.0. Beheerder. Eén opdracht voor de twee vensters in Beheer:
 *  - vorm 'speler' (Speler toevoegen): { voornaam, achternaam, hcp, ladderIds }.
 *    Inlognaam uit de naam, het beginwachtwoord uit ladder/config, eersteLogin.
 *  - vorm 'account' (Account toevoegen): { email, wachtwoord, rol, ladderIds }.
 * Volgorde: inlogaccount, profiel, dan de ladders (met logboek).
 * Niet in de testomgeving: het inlogaccount is gedeeld met live.
 */
exports.maakSpeler = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, isTest, fs } = await _ingelogdContext(request);
    if (isTest) {
      throw new HttpsError('failed-precondition',
        'Spelers aanmaken kan niet in de testomgeving: het inlogaccount is gedeeld met live.');
    }
    await _eisBeheerder(fs, auth.uid);
    const ladderIds = _ladderIdLijst(data?.ladderIds);
    const alsAccount = data?.vorm === 'account';
    let email, wachtwoord, profiel;
    if (alsAccount) {
      email = _tekst(data?.email, 200).toLowerCase();
      wachtwoord = typeof data?.wachtwoord === 'string' ? data.wachtwoord : '';
      if (!email.includes('@')) throw new HttpsError('invalid-argument', 'Voer een geldig e-mailadres in.');
      if (wachtwoord.length < 6) throw new HttpsError('invalid-argument', 'Wachtwoord minimaal 6 tekens.');
      if (!ROLLEN.includes(data?.rol)) throw new HttpsError('invalid-argument', 'Onbekende rol.');
      profiel = { naam: email.split('@')[0].replace(/[^a-z0-9 ]/g, ''), email, rol: data.rol, hcp: 0 };
    } else {
      const voornaam = _tekst(data?.voornaam), achternaam = _tekst(data?.achternaam);
      if (!voornaam) throw new HttpsError('invalid-argument', 'Voer een voornaam in.');
      if (!achternaam) throw new HttpsError('invalid-argument', 'Voer een achternaam in.');
      const hcp = (data?.hcp === undefined || data?.hcp === null) ? DEFAULT_HCP : _hcpOfFout(data.hcp);
      email = genereerEmail(voornaam, achternaam);
      wachtwoord = await getInitieelWachtwoord(isTest);
      profiel = { naam: `${voornaam} ${achternaam}`, email, rol: 'speler', hcp, eersteLogin: true };
    }
    const bestaand = await fs.collection('spelers').where('email', '==', email).limit(1).get();
    if (!bestaand.empty) throw new HttpsError('already-exists', 'Deze naam (e-mail) is al in gebruik.');
    const uid = await _maakInlog(email, wachtwoord, alsAccount
      ? 'Dit e-mailadres is al in gebruik.'
      : 'Er bestaat al een inlogaccount met deze naam. Verwijder het eerst in Firebase Console → Authentication.');
    await fs.collection('spelers').doc(uid).set({ uid, ...profiel });
    const r = await _zetInLadders(fs, ladderIds, uid, auth.uid);
    return { success: true, uid, email, naam: profiel.naam, ...(alsAccount ? {} : { wachtwoord }), ...r };
  }
);

/**
 * wijzigSpeler — v6.12.0. Beheerder. Input: { uid, naam?, rol?, hcp?, isTest }.
 * Alleen de meegegeven velden. De handicap gaat ook naar de standregels van
 * de ladders waar de speler in staat (alleen het veld hcp), zoals de app deed.
 */
exports.wijzigSpeler = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs } = await _ingelogdContext(request);
    await _eisBeheerder(fs, auth.uid);
    const uid = data?.uid;
    if (!_isDocId(uid)) throw new HttpsError('invalid-argument', 'uid ontbreekt.');
    const ref = fs.collection('spelers').doc(uid);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError('not-found', 'Speler niet gevonden.');
    const velden = {};
    if (data?.naam !== undefined) {
      const naam = _tekst(data.naam);
      if (!naam) throw new HttpsError('invalid-argument', 'Voer een naam in.');
      velden.naam = naam;
    }
    if (data?.rol !== undefined) {
      if (!ROLLEN.includes(data.rol)) throw new HttpsError('invalid-argument', 'Onbekende rol.');
      velden.rol = data.rol;
    }
    if (data?.hcp !== undefined) velden.hcp = _hcpOfFout(data.hcp);
    if (!Object.keys(velden).length) return { success: true, gewijzigd: 0 };
    // v6.13.0: profiel en standregels in één schrijfactie. In 6.12.0 waren
    // het twee stappen, en wie er tussendoor las zag de nieuwe handicap in het
    // profiel en de oude in de stand (gevonden door de browserproef
    // SPELERSBEHEER, 7 dec 2026).
    const batch = fs.batch();
    batch.update(ref, velden);
    if ('hcp' in velden) {
      const ladders = await fs.collection('ladders').where('spelerIds', 'array-contains', uid).get();
      for (const l of ladders.docs) {
        const sRef = l.ref.collection('standen').doc(uid);
        if ((await sRef.get()).exists) batch.set(sRef, { hcp: velden.hcp }, { merge: true });
      }
    }
    await batch.commit();
    return { success: true, gewijzigd: Object.keys(velden).length };
  }
);

/**
 * verwijderSpeler — v6.12.0. Beheerder. Input: { uid, isTest }.
 * Eerst uit alle ladders (zelfde bouwsteen als Beheer: stand weg, lopende
 * partijen geannuleerd, logboek), dan het profiel. Het inlogaccount blijft;
 * dat haalt Sierk zelf weg. Jezelf verwijderen kan niet.
 */
exports.verwijderSpeler = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs } = await _ingelogdContext(request);
    await _eisBeheerder(fs, auth.uid);
    const uid = data?.uid;
    if (!_isDocId(uid)) throw new HttpsError('invalid-argument', 'uid ontbreekt.');
    if (uid === auth.uid) throw new HttpsError('failed-precondition', 'Je kunt jezelf niet verwijderen.');
    const ref = fs.collection('spelers').doc(uid);
    const snap = await ref.get();
    const ladders = await fs.collection('ladders').where('spelerIds', 'array-contains', uid).get();
    let uit = 0;
    for (const l of ladders.docs) {
      const r = await _wijzigLeden(fs, l.ref, l.id, auth.uid, [], [uid]);
      uit += r.eraf || 0;
    }
    if (snap.exists) await ref.delete();
    if (data?.isTest !== true) await _pincodeRef(uid).delete();   // v6.18.0
    return { success: true, ladders: uit, naam: snap.exists ? (snap.data() || {}).naam || null : null };
  }
);

/**
 * ruimGastProfielOp — v6.12.0. Input: { uid, isTest }.
 * Dezelfde drie grendels als in de app (v5.40.3): het profiel draagt zelf de
 * gastvlag, de uid staat in geen enkele ladder, en de app vraagt het eerst.
 * Mag: de beheerder; een toernooigast ook de coördinator en toernooileider.
 * Daarna het profiel weg en, bij een toernooigast met e-mail, de inlog. Die
 * inlog blijft staan als de andere database (test of live) nog een profiel
 * met deze uid heeft: het inlogaccount is gedeeld.
 */
exports.ruimGastProfielOp = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, isTest, fs } = await _ingelogdContext(request);
    const uid = data?.uid;
    if (!_isDocId(uid)) throw new HttpsError('invalid-argument', 'uid ontbreekt.');
    const caller = await fs.collection('spelers').doc(auth.uid).get();
    const rol = caller.exists ? caller.data().rol : null;
    const ref = fs.collection('spelers').doc(uid);
    const snap = await ref.get();
    if (!snap.exists) return { success: true, alWeg: true };
    const d = snap.data() || {};
    if (d.toernooiGast !== true && d.rondeGast !== true) {
      throw new HttpsError('failed-precondition', 'Dit is geen gastaccount — er gebeurt niets.');
    }
    const mag = rol === 'beheerder'
      || (d.toernooiGast === true && (rol === 'coordinator' || rol === 'toernooileider'));
    if (!mag) throw new HttpsError('permission-denied', 'Alleen de beheerder mag dit gastaccount opruimen.');
    const inLadder = await fs.collection('ladders').where('spelerIds', 'array-contains', uid).limit(1).get();
    if (!inLadder.empty) throw new HttpsError('failed-precondition', 'Deze speler staat in een ladder — er gebeurt niets.');
    await ref.delete();
    let inlogWeg = false;
    if (d.email) {
      const elders = await fsVoor(!isTest).collection('spelers').doc(uid).get();
      if (!elders.exists) {
        try { await getAuth().deleteUser(uid); inlogWeg = true; }
        catch (e) {
          if (e?.code === 'auth/user-not-found') inlogWeg = true;
          else console.warn('inlogaccount opruimen mislukt:', e?.code || e?.message);
        }
      }
    }
    return { success: true, inlogWeg };
  }
);

/**
 * zetClubInstelling — v6.12.0. Beheerder. Input: { initieelWachtwoord?, uiStijl?, isTest }.
 * Alleen die velden in ladder/config.
 */
exports.zetClubInstelling = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs } = await _ingelogdContext(request);
    await _eisBeheerder(fs, auth.uid);
    const velden = {};
    if (data?.initieelWachtwoord !== undefined) {
      const w = typeof data.initieelWachtwoord === 'string' ? data.initieelWachtwoord.trim() : '';
      // v5.12.5: Firebase weigert wachtwoorden onder de 6 tekens.
      if (w.length < 6) throw new HttpsError('invalid-argument', 'Wachtwoord moet minimaal 6 tekens zijn.');
      velden.initieelWachtwoord = w;
    }
    if (data?.uiStijl !== undefined) {
      if (!STIJLEN.includes(data.uiStijl)) throw new HttpsError('invalid-argument', 'Onbekende stijl.');
      velden.uiStijl = data.uiStijl;
    }
    if (!Object.keys(velden).length) throw new HttpsError('invalid-argument', 'Niets om op te slaan.');
    await fs.collection('ladder').doc('config').set(velden, { merge: true });
    return { success: true };
  }
);

/**
 * maakUitnodiging — v6.12.0. Coördinator. Input: { ladderId, isTest }.
 * Een nieuwe uitnodiging voor de ladder (vervangt de vorige): 14 dagen
 * geldig, hoogstens 10 registraties. De app maakt de link uit de code.
 */
exports.maakUitnodiging = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs } = await _ingelogdContext(request);
    await _eisCoordinator(fs, auth.uid);
    const ladderId = data?.ladderId;
    if (!_isDocId(ladderId)) throw new HttpsError('invalid-argument', 'ladderId ontbreekt.');
    const l = await fs.collection('ladders').doc(ladderId).get();
    if (!l.exists) throw new HttpsError('not-found', 'Ladder niet gevonden.');
    const token = crypto.randomBytes(12).toString('hex');
    const verloopt = Date.now() + 14 * 24 * 60 * 60 * 1000;
    const maxGebruik = 10;
    const ladderNaam = (l.data() || {}).naam || ladderId;
    await fs.collection('ladder').doc('invite_' + ladderId).set({
      token, verloopt, ladderId, ladderNaam, aangemaakt: Date.now(), gebruik: 0, maxGebruik,
    });
    return { success: true, token, verloopt, maxGebruik, ladderNaam };
  }
);

/**
 * registreerViaUitnodiging — v6.12.0. ZONDER inlog. Input:
 * { ladderId, token, voornaam, achternaam, akkoord: true, isTest }.
 *  1. de uitnodiging controleren (code, datum, teller);
 *  2. het inlogaccount (beginwachtwoord uit ladder/config) en het profiel
 *     (eersteLogin, zodat hij bij de eerste inlog een eigen wachtwoord en
 *     handicap kiest);
 *  3. in één transactie: de uitnodiging opnieuw controleren, de teller op,
 *     lid van de ladder (onderaan), een regel in het logboek.
 * Geeft de inlognaam en het beginwachtwoord terug voor het welkomstscherm,
 * zoals dat scherm altijd al deed.
 */
exports.registreerViaUitnodiging = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { data } = request;
    const isTest = data?.isTest === true;
    const fs = fsVoor(isTest);
    const ladderId = data?.ladderId, token = data?.token;
    if (!_isDocId(ladderId) || typeof token !== 'string' || !token) {
      throw new HttpsError('invalid-argument', 'De uitnodigingslink is onvolledig.');
    }
    const voornaam = _tekst(data?.voornaam), achternaam = _tekst(data?.achternaam);
    if (!voornaam) throw new HttpsError('invalid-argument', 'Vul je voornaam in.');
    if (!achternaam) throw new HttpsError('invalid-argument', 'Vul je achternaam in.');
    if (data?.akkoord !== true) throw new HttpsError('invalid-argument', 'Ga akkoord met de voorwaarden om verder te gaan.');

    const invRef = fs.collection('ladder').doc('invite_' + ladderId);
    if (!_uitnodigingGeldig(await invRef.get(), token)) {
      throw new HttpsError('permission-denied',
        'Deze uitnodigingslink is verlopen, opgebruikt of ongeldig. Vraag de beheerder om een nieuwe link.');
    }
    const ladderRef = fs.collection('ladders').doc(ladderId);
    const lSnap = await ladderRef.get();
    if (!lSnap.exists) throw new HttpsError('not-found', 'Deze ladder bestaat niet meer.');

    const email = genereerEmail(voornaam, achternaam);
    const wachtwoord = await getInitieelWachtwoord(isTest);
    const uid = await _maakInlog(email, wachtwoord,
      'Er is al een account met deze naam. Neem contact op met de beheerder.');
    await fs.collection('spelers').doc(uid).set({
      uid, naam: `${voornaam} ${achternaam}`, email, rol: 'speler', hcp: DEFAULT_HCP, eersteLogin: true,
    });
    let inLadder = true;
    try {
      await _wijzigLeden(fs, ladderRef, ladderId, uid, [uid], [], { uitnodiging: { ref: invRef, token } });
    } catch (e) {
      inLadder = false;
      console.warn('registreren: lid worden mislukt, account is aangemaakt:', ladderId, e.message);
    }
    return { success: true, email, wachtwoord, ladderNaam: (lSnap.data() || {}).naam || ladderId, inLadder };
  }
);

// ============================================================
//  v6.13.0 (route stap 4c) — BANEN EN OUDE SCOREKAARTEN
// ------------------------------------------------------------
//  Tot nu schreef de app de banenlijst zelf (sinds v5.4.5 wel eerst vers van
//  de server gelezen) en ruimde een coördinator die het Archief opende zelf
//  de oude scorekaarten op. Nu doet de server dat, met dezelfde rechten: een
//  baan toevoegen mag iedereen die ingelogd is (geen pincode- of
//  ronde-sessie), verwijderen en opruimen de coördinator.
// ============================================================
const BANEN_PAD = 'ladder/banen';
function _holesOfFout(v) {
  if (!Array.isArray(v) || v.length < 1 || v.length > 18) {
    throw new HttpsError('invalid-argument', 'Vul de par en SI in voor 1 tot 18 holes.');
  }
  return v.map((h) => {
    const par = Math.round(Number(h?.par)), si = Math.round(Number(h?.si));
    if (!Number.isFinite(par) || par < 2 || par > 7 || !Number.isFinite(si) || si < 1 || si > 18) {
      throw new HttpsError('invalid-argument', 'Een hole heeft een ongeldige par of SI.');
    }
    return { par, si };
  });
}

/**
 * voegBaanToe — v6.13.0. Input: { naam, holes: [{ par, si }], isTest }.
 * Alleen deze ene baan erbij, in een transactie; een bestaande naam
 * (hoofdletters tellen niet) wordt geweigerd. Geeft de lijst terug.
 */
exports.voegBaanToe = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs } = await _ingelogdContext(request);
    const naam = _tekst(data?.naam);
    if (!naam) throw new HttpsError('invalid-argument', 'Geef de baan eerst een naam.');
    const holes = _holesOfFout(data?.holes);
    const profiel = await fs.collection('spelers').doc(auth.uid).get();
    const door = (profiel.exists && (profiel.data() || {}).naam) || auth.token?.email || auth.uid;
    const ref = fs.doc(BANEN_PAD);
    const lijst = await fs.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const oud = snap.exists ? ((snap.data() || {}).lijst || []) : [];
      if (oud.some(b => String(b?.naam || '').toLowerCase() === naam.toLowerCase())) {
        throw new HttpsError('already-exists', 'Er bestaat al een baan met deze naam.');
      }
      const nieuw = [...oud, { naam, holes, aangemaakt_door: door }];
      tx.set(ref, { lijst: nieuw }, { merge: true });
      return nieuw;
    });
    return { success: true, lijst };
  }
);

/**
 * verwijderBaan — v6.13.0. Coördinator. Input: { naam, isTest }.
 * Alleen die ene baan eruit, in een transactie. Geeft de lijst terug.
 */
exports.verwijderBaan = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, data, fs } = await _ingelogdContext(request);
    await _eisCoordinator(fs, auth.uid);
    const naam = typeof data?.naam === 'string' ? data.naam : '';
    if (!naam) throw new HttpsError('invalid-argument', 'Welke baan?');
    const ref = fs.doc(BANEN_PAD);
    return fs.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const oud = snap.exists ? ((snap.data() || {}).lijst || []) : [];
      const nieuw = oud.filter(b => b?.naam !== naam);
      if (nieuw.length === oud.length) return { success: true, gevonden: false, lijst: oud };
      tx.set(ref, { lijst: nieuw }, { merge: true });
      return { success: true, gevonden: true, lijst: nieuw };
    });
  }
);

/**
 * ruimOudeScorekaartenOp — v6.13.0. Coördinator. Input: { isTest }.
 * Scorekaarten (`uitslagen/`) ouder dan 30 dagen weg — wat de app deed als
 * een coördinator het Archief opende. Het moment blijft hetzelfde.
 */
exports.ruimOudeScorekaartenOp = onCall(
  { region: 'europe-west1' },
  async (request) => {
    const { auth, fs } = await _ingelogdContext(request);
    await _eisCoordinator(fs, auth.uid);
    const grens = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const snap = await fs.collection('uitslagen').where('timestamp', '<', grens).get();
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = fs.batch();
      snap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
    return { success: true, verwijderd: snap.size };
  }
);

// ============================================================
//  v6.14.0 (evaluatie 7 dec 2026, J) — DE UITNODIGINGSLINK CONTROLEREN
// ------------------------------------------------------------
//  Tot nu las de app de uitnodiging zelf, en dus was `ladder/invite_*` (mét de
//  code) te lezen zonder inlog: wie het adres van de app en de naam van de
//  ladder kende, kon zo zelf registreren. Nu controleert de server de link en
//  geeft hij alleen terug of hij geldig of opgebruikt is (en de laddernaam bij
//  een geldige link), nooit de code. De regels laten de uitnodiging daarna
//  alleen nog lezen door de coördinator (Beheer › Uitnodiging).
// ============================================================
exports.controleerUitnodiging = onCall(
  { region: 'europe-west1' },
  async (request) => {
    weigerPinSessie(request);
    weigerRondeSessie(request);
    const { data } = request;
    const fs = fsVoor(data?.isTest === true);
    const ladderId = data?.ladderId, token = data?.token;
    if (!_isDocId(ladderId) || typeof token !== 'string' || !token) return { geldig: false, opgebruikt: false };
    const snap = await fs.collection('ladder').doc('invite_' + ladderId).get();
    const d = snap.exists ? (snap.data() || {}) : null;
    if (!d || d.token !== token || !(Number(d.verloopt) > Date.now())) return { geldig: false, opgebruikt: false };
    const opgebruikt = d.maxGebruik != null && (Number(d.gebruik) || 0) >= Number(d.maxGebruik);
    return { geldig: !opgebruikt, opgebruikt, ladderNaam: opgebruikt ? null : (d.ladderNaam || ladderId) };
  }
);
