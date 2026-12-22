# Deployen — Goyer Golf MP Ladder

## Met één commando (de gewone weg, vanaf v5.8.8)

Vanuit de map met de zips (`~/OneDrive/Apps/goyer-ladder`):

```
bash uitrollen.sh test
```

en als het daar goed is:

```
bash uitrollen.sh live
```

Het script pakt de nieuwste `goyer-ladder-v*.zip`, controleert of het
versienummer op alle vier de plekken gelijk staat, draait de tests, zet de
bestanden in je werkkopie van de repo (`~/goyer-ladder-repo`), pusht naar
GitHub Pages, deployt de Firestore-regels en de Cloud Functions alleen als
daar echt iets in wijzigde, en meet daarna na welke versie de site serveert.
Bij `live` vraagt het script één keer om bevestiging: typ dan LIVE.

Eenmalig nodig: een ssh-sleutel bij GitHub, `git clone` van de repo naar
`~/goyer-ladder-repo` (bewust buiten OneDrive) en één keer `firebase login`.
Ontbreekt er iets, dan zegt het script precies welk ene commando je moet
geven.

Twee dingen die het script bewust **niet** doet:

- Het verwijdert nooit iets uit de repo. Wil je een bestand online weghalen,
  doe dat zelf op github.com.
- Het deployt Cloud Functions alleen bij `live`. Functies zijn gedeeld tussen
  test en live — er is maar één Firebase-project — dus een functiewijziging
  raakt sowieso allebei de omgevingen.

---

## Met de hand (terugval, en als achtergrond)

Wat waar draait:

- **De app zelf** (index.html, js/, watch.html) staat op GitHub Pages
  (`sierkr.github.io/goyer-ladder/`). Die zet je daar neer zoals je gewend
  bent — Firebase doet daar niets mee.
- **De Cloud Functions en de Firestore-regels** gaan naar Firebase. Dat is
  waar dit bestand over gaat.

---

## Eenmalig

```
npm install -g firebase-tools
firebase login
```

`firebase login` opent je browser. Log in met het Google-account waaronder het
project `goyer-golf-mp-ladder` valt.

---

## Elke keer dat je deployt

Ga naar de map waar je de zip hebt uitgepakt (de map met `firebase.json` erin).

### 1. Dependencies — ALTIJD doen

```
cd functions
npm install
cd ..
```

Dit is niet optioneel. De Firebase CLI laadt je `index.js` eerst op je eigen
computer om te ontdekken welke functies erin zitten, en daarvoor moet
`firebase-functions` lokaal geinstalleerd zijn. Ontbreekt het, dan krijg je
"Couldn't find firebase-functions package in your source code".

### 2. De API-sleutel — VÓÓR de eerste deploy

De functie `scanScorekaart` (foto van een scorekaart uitlezen) verwacht een
Anthropic API-sleutel. Staat die er niet, dan mislukt de hele deploy — ook de
functies die er niets mee te maken hebben.

```
firebase functions:secrets:set ANTHROPIC_API_KEY
```

Hij vraagt om de waarde; plakken en enter. Zie `README-API-SLEUTEL` hieronder.

Gebruik je de scorekaart-scan niet? Zet dan gewoon een willekeurige tekst als
waarde. De andere functies werken dan normaal; alleen de scanknop geeft een
foutmelding.

### 3. Functies deployen

```
firebase deploy --only functions
```

Duurt een paar minuten. De eerste keer vraagt Google mogelijk om een paar
API's aan te zetten (Cloud Build, Artifact Registry) — bevestigen.

### 4. Firestore-regels deployen

Je hebt twee databases en een named database heeft zijn **eigen** regels. Dus
twee keer:

```
firebase deploy --only firestore:rules --database "(default)"
firebase deploy --only firestore:rules --database test
```

Of allebei in één keer (`firebase.json` heeft ze allebei staan):

```
firebase deploy --only firestore:rules
```

### 5. Controleren

```
firebase functions:list
```

Je hoort veertien functies te zien:

| Functie | Waarvoor |
|---|---|
| `maakWatchPin` | v5.0.0 — PIN aanmaken voor het horloge |
| `wisselWatchPin` | v5.0.0 — PIN omruilen voor een inlogtoken |
| `verwerkPartijUitslag` | Partij-uitslag verwerken + controleren |
| `draaiPartijTerug` | v5.0.0 — uitslag terugdraaien (coördinator) |
| `pasPuntenAan` | Handmatige puntenaanpassing |
| `verwerkActiviteitPeriodiek` | Activiteitscorrectie, maandag 04:00 |
| `verwerkActiviteitNu` | Activiteitscorrectie handmatig draaien |
| `draaiPartijTerug` | Uitslag terugdraaien (coordinator) |
| `resetSpelerWachtwoord` | Wachtwoord resetten (beheerder) |
| `voltooiEersteLogin` | Eerste login afronden |
| `scanScorekaart` | Scorekaart uitlezen uit een foto |
| `maakLadderSnapshot` | v5.2.0 - snapshot maken (incl. punten) |
| `herstelLadderSnapshot` | v5.2.0 - snapshot terugzetten (incl. punten) |
| `exporteerBackupExtra` | v5.2.0 - afgeschermde delen voor de backup |
| `importeerBackupExtra` | v5.2.0 - afgeschermde delen terugzetten |

---

## Tests

### Snel, lokaal, zonder installatie

```
node tests/run.cjs
```

164 tests over puntensysteem, activiteit, partijverwerking, toernooi en
knockout. Twee seconden. Ze draaien op de echte code uit `js/` en `functions/`,
dus een wijziging die iets breekt laat hier een test omvallen.

### Compleet, automatisch, op GitHub

Bij elke push draait GitHub alle vier de lagen: de rekenkern, de
Firestore-regels, de Cloud Functions tegen een echte emulator, en de
browsertests. Je hoeft daar niets voor te installeren.

Waar je het ziet: ga op github.com naar je repository, tabblad **Actions**.
Bij elke commit staat een groen vinkje of een rood kruis. Bij rood krijg je
ook een mail. Klik erop om te zien welke test omviel.

**Rood = niet uploaden naar productie.**

### De zware tests ook lokaal (optioneel)

Alleen als je wilt. Eenmalig:

```
cd tests
npm install
npx playwright install chromium
cd ..
```

Daarna:

```
npx --prefix tests firebase-tools emulators:exec --project demo-goyer --only firestore "node tests/emulator/rules.test.cjs"
```

De eerste keer downloadt Firebase de emulator; dat duurt even. Java moet
geinstalleerd zijn.

---

## Als de deploy vastloopt

**"Couldn't find firebase-functions package"** -> `npm install` in `functions/`
(stap 1 hierboven).

**"Timeout after 10000"** -> de CLI krijgt je code niet binnen 10 seconden
ingelezen. Zet de limiet hoger en probeer opnieuw:

```powershell
$env:FUNCTIONS_DISCOVERY_TIMEOUT=120
firebase deploy --only functions
```

Blijft het misgaan, dan is de meest voorkomende oorzaak dat het project in een
OneDrive-map staat: rechtsklik op `functions` -> "Altijd behouden op dit
apparaat", of zet het project buiten OneDrive.

---

## Drie dingen die alleen in de console kunnen

Deze staan bewust niet in de app, om te voorkomen dat iemand ze voor zichzelf
kan aanzetten.

1. **`ladder/config` → veld `initieelWachtwoord`** (tekst). Zonder dit kan er
   geen nieuwe speler worden aangemaakt.
2. **`spelers/{jouw-uid}` → veld `puntenBeheerder: true`** als je de ruwe
   punten wilt kunnen inzien. Op precies één account.

---

## README-API-SLEUTEL

1. Ga naar `console.anthropic.com` en log in (of maak een account aan).
2. Linksonder in de zijbalk: **Settings** → **API keys**.
   Rechtstreeks: `console.anthropic.com/settings/keys`
3. Klik **Create Key**, geef hem een naam (bijvoorbeeld `goyer-ladder`).
4. **Kopieer de sleutel meteen** — hij wordt maar één keer getoond en Anthropic
   bewaart hem niet. Kwijt? Dan maak je een nieuwe aan en zet je die opnieuw
   met het commando hierboven.

De sleutel begint met `sk-ant-`. Je hebt een account met tegoed nodig; dit is
een aparte betaalde dienst, los van een Claude-abonnement.

De sleutel wordt alleen server-side gebruikt (in de Cloud Function) en staat
niet in de app-code. Zet hem nooit in `js/config.js` of een ander bestand dat
naar GitHub Pages gaat — dan is hij voor iedereen leesbaar.

---

## Volgorde bij een nieuwe versie

1. App-bestanden naar GitHub Pages
2. `firebase deploy --only functions` (als er iets in `functions/` wijzigde)
3. `firebase deploy --only firestore:rules` (als `firestore.rules` wijzigde)

Bij v5.0.0/v5.0.1 zijn alle drie nodig — vooral de regels, want zonder die
stap blijft het watch-PIN-lek open staan.
