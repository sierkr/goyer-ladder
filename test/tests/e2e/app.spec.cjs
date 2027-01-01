// ============================================================
//  Laag 4 — Browsertests met een echte browser en echte database
// ============================================================
//  Deze tests dekken wat de rekentests per definitie niet kunnen zien: de
//  opstartvolgorde van listeners, de renderlaag, en twee gebruikers die
//  tegelijk werken. De eerste test is letterlijk de fout van v5.3.0 — een
//  speler die voor het eerst inlogde zag alle spelers op rang 0.
// ============================================================
const { test, expect } = require('./hulp-browser.cjs');

// v5.40.3: een directe ingang naast de app, om gastprofielen klaar te zetten
// zonder er eerst een heel toernooi of een hele ronde voor te spelen.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
// v6.4.0: losse ingangen; firebase-admin 14 kent admin.firestore() e.d. niet meer.
const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
if (!getApps().length) initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-goyer' });
const beheerDb = getFirestore();

const WACHTWOORD = 'test1234';
// v5.4.3: de inlogknop op EEN plek. Niet op tekst zoeken: in #login-scherm
// staan twee knoppen met het woord Inloggen erin ('Inloggen met Google',
// verborgen, en 'Inloggen ->'). Playwright werkt in strict mode en weigert
// dan te klikken ('resolved to 2 elements'), waardoor elke test die inlogt
// omvalt nog voordat er iets getest is. btn-primary komt precies een keer
// voor in het loginscherm.
const klikInloggen = (page) => page.click('#login-knop');   // v5.38.0: eigen id
// v6.18.0: het inlogscherm opent op naam + pincode; het wachtwoord zit achter een link.
const wachtwoordVak = async (page) => {
  const link = page.locator('#login-naar-wachtwoord');
  if (await link.isVisible()) await link.click();
};

const inloggen = async (page, login) => {
  await page.goto('/index.html');
  await page.waitForSelector('#login-scherm', { state: 'visible' });
  await page.fill('#login-email', login);
  await wachtwoordVak(page);
  await page.fill('#login-pass', WACHTWOORD);
  await klikInloggen(page);
};

// v6.6.0: Opslaan in Ladderinstellingen laat eerst zien wat er verandert;
// pas Bevestigen stuurt het naar de server. Met echte klikken.
const instellingenOpslaan = async (page) => {
  await page.click('#instellingen-acties button:has-text("Opslaan")');
  await expect(page.locator('#instellingen-bevestig'), 'eerst "Bij bevestigen"').toBeVisible({ timeout: 10000 });
  await expect(page.locator('#instellingen-bevestig-tekst')).toContainText('Bij bevestigen');
  await page.click('#instellingen-bevestig-knop');
  await expect(page.locator('#modal-ladder-instellingen'), 'het venster gaat dicht').not.toHaveClass(/open/, { timeout: 20000 });
};
const alsBeheerder = async (fn) => {
  const id = (await beheerDb.collection('spelers').where('naam', '==', 'Coen Coordinator').get()).docs[0].id;
  await beheerDb.doc(`spelers/${id}`).update({ rol: 'beheerder' });
  try { return await fn(); } finally { await beheerDb.doc(`spelers/${id}`).update({ rol: 'coordinator' }); }
};

// v5.4.7/v5.4.9: gereedschap om te zien wat er werkelijk op het scherm staat.
// De aanroepen zijn eruit nu de ladder-tests groen zijn; de functies blijven
// staan zodat ze bij een volgend raadsel meteen inzetbaar zijn — zet een
// toonSchermstatus(page, 'label') vlak vóór de assertie die faalt.
//
// De ladder-tests vielen om met "element(s) not found" op #ladder-list-mp,
// maar dat zegt niet WAAROM. renderLadder() in ladder.js kent vier uitkomsten
// en elk daarvan wijst een andere kant op:
//
//   "Laden…"                              -> alleLadders nog leeg, hij probeert het
//   "Je bent nog niet toegevoegd aan een  -> mijnLadders leeg: isInLadder() zegt nee
//    ladder."                                (uid staat niet in spelerIds, of
//                                             huidigeBruiker.uid ontbreekt)
//   "Ladderstand wordt opgehaald…"        -> kaart bestaat wel, standen-listener
//                                            levert niets
//   rijen met namen                       -> alles goed
//
// Deze dump drukt af welke van de vier het is, plus alles wat de app naar de
// console schreef. Zo is één testrun genoeg om de oorzaak vast te stellen.
async function toonSchermstatus(page, label) {
  const uit = await page.evaluate(() => {
    const kaarten = document.getElementById('ladder-kaarten');
    const lijsten = [...document.querySelectorAll('[id^="ladder-list-"]')].map(e => e.id);
    const pagina  = document.querySelector('.page.active')?.id || '(geen)';
    return {
      pagina,
      kaartenAanwezig: !!kaarten,
      lijstElementen: lijsten,
      tekst: (kaarten?.innerText || '(geen #ladder-kaarten)').slice(0, 400),
    };
  }).catch(e => ({ fout: e.message }));

  console.log(`\n──── schermstatus: ${label} ────`);
  console.log('  actieve pagina    :', uit.pagina);
  console.log('  #ladder-kaarten   :', uit.kaartenAanwezig);
  console.log('  gevonden lijsten  :', uit.lijstElementen?.length ? uit.lijstElementen.join(', ') : '(geen)');
  console.log('  tekst op het scherm:');
  console.log((uit.tekst || '').split('\n').map(l => '    | ' + l).join('\n'));
  console.log('────────────────────────────────\n');
}

// Vangt alles op wat de app naar de console schrijft en drukt het af.
function volgConsole(page, label) {
  const regels = [];
  page.on('console', m => regels.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', e => regels.push(`[pageerror] ${e.message}`));
  return () => {
    console.log(`\n──── console: ${label} (${regels.length} regels) ────`);
    regels.slice(-40).forEach(l => console.log('    ' + l));
    console.log('────────────────────────────────\n');
  };
}

// Wacht tot de ladderlijst gevuld is met echte rangen.
const ladderRijen = (page) => page.locator('#ladder-list-mp .ladder-rij, #ladder-list-mp > div');

test.describe('Inloggen en ladderstand', () => {

  test('bestaande speler ziet de echte ladderstand', async ({ page }) => {
    await inloggen(page, 'anna');
    await expect(page.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });


    const lijst = page.locator('#ladder-list-mp');
    await expect(lijst).toBeVisible();
    // De stand mag niet blijven hangen op "wordt geladen".
    await expect(lijst).not.toContainText('wordt opgehaald', { timeout: 20000 });
    // En zeker niet iedereen op rang 0.
    await expect(lijst).toContainText('Coen Coordinator');
    const tekst = await lijst.innerText();
    expect(tekst).not.toMatch(/^0\s/m);
  });

  test('EERSTE LOGIN toont de ladderstand (regressie v5.3.1)', async ({ page }) => {
    // Nina heeft eersteLogin:true. In v5.3.0 startte de standen-listener bij
    // dit scenario niet, waardoor iedereen op rang 0 verscheen.
    await inloggen(page, 'nieuw');

    // De verplichte profielflow: handicap en nieuw wachtwoord kiezen.
    // v6.18.0: ook zijn eigen pincode. Tot dan vulde deze proef in een
    // vangnet-lus "wat er zichtbaar is"; dat slaagde ook als het venster bleef staan.
    const venster = page.locator('#modal-eerste-login');
    await expect(venster).toBeVisible({ timeout: 25000 });
    await page.fill('#el-hcp', '18');
    await page.fill('#el-pass-1', 'nieuw12345'); await page.fill('#el-pass-2', 'nieuw12345');
    await venster.locator('.btn-primary').click();
    await expect(page.locator('#el-fout'), 'zonder pincode niet verder').toContainText('zes cijfers');
    await page.fill('#el-pin-1', '735190'); await page.fill('#el-pin-2', '735190');
    await venster.locator('.btn-primary').click();
    await expect(venster, 'het venster gaat dicht').toHaveCount(0, { timeout: 20000 });

    await expect(page.locator('#page-ladder')).toHaveClass(/active/, { timeout: 25000 });
    const lijst = page.locator('#ladder-list-mp');
    await expect(lijst).not.toContainText('wordt opgehaald', { timeout: 25000 });
    await expect(lijst).toContainText('Coen Coordinator', { timeout: 25000 });

    // Kern van de regressie: er moet een rang groter dan 0 staan.
    const tekst = await lijst.innerText();
    const rangen = [...tekst.matchAll(/(?:^|\n)\s*(\d+)\s/g)].map(m => Number(m[1]));
    expect(rangen.length).toBeGreaterThan(0);
    expect(Math.max(...rangen)).toBeGreaterThan(0);
    expect(rangen.every(r => r === 0)).toBe(false);
  });

  test('lege ladderstand biedt een werkende knop, geen "ververs de pagina"', async ({ page }) => {
    // In de app op het beginscherm van een telefoon is er geen adresbalk en
    // dus geen verversknop. De app moet het zelf kunnen oplossen.
    await inloggen(page, 'anna');
    await expect(page.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });
    const body = await page.locator('body').innerText();
    expect(body.toLowerCase()).not.toContain('ververs de pagina');
    expect(body.toLowerCase()).not.toContain('herlaad de pagina');
  });

  test('verkeerd wachtwoord geeft een foutmelding', async ({ page }) => {
    await page.goto('/index.html');
    await page.waitForSelector('#login-scherm', { state: 'visible' });
    await page.fill('#login-email', 'anna');
    await wachtwoordVak(page);
    await page.fill('#login-pass', 'fout-wachtwoord');
    await klikInloggen(page);
    await expect(page.locator('#login-fout')).not.toBeEmpty({ timeout: 15000 });
    await expect(page.locator('#login-scherm')).toBeVisible();
  });

  test('geen JavaScript-fouten tijdens het laden', async ({ page }) => {
    const fouten = [];
    page.on('pageerror', e => fouten.push(e.message));
    page.on('console', m => { if (m.type() === 'error') fouten.push(m.text()); });
    await inloggen(page, 'anna');
    await expect(page.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });
    await page.waitForTimeout(3000);
    // reCAPTCHA/App Check meldingen horen er niet te zijn op localhost.
    const echt = fouten.filter(f => !/favicon|net::ERR_/i.test(f));
    expect(echt, `Fouten in de console:\n${echt.join('\n')}`).toHaveLength(0);
  });
});

// ⚠ v5.11.9: SERIE. De tweede test hier scoort in de partij die de EERSTE
// start; ze delen één database. Los draaien van de tweede test kan dus niet, en
// `.serial` zegt dat hardop — bovendien slaat Playwright de rest over zodra de
// eerste omvalt, in plaats van een tweede, verwarrende fout te tonen.
test.describe.serial('Partij en scores', () => {

  test('partij starten en scores invoeren blijft bewaard na herladen', async ({ page }, info) => {
    // Valt er een proef in deze serie om, dan begint de hele serie opnieuw: eerst de partij van de vorige poging weg.
    if (info.retry) {
      for (const d of (await beheerDb.collection('ladders/mp/partijen').get()).docs) await beheerDb.recursiveDelete(d.ref);
      await beheerDb.doc('ladders/mp').update({ actievePartijen: [] });
    }
    await inloggen(page, 'anna');
    await expect(page.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });
    // v5.4.9: wacht tot de namen er echt zijn. startPartij() weigert met
    // "Spelersdata nog niet geladen" zolang de spelerslijst leeg is.
    await expect(page.locator('#ladder-list-mp'))
      .toContainText('Bram Speler', { timeout: 25000 });

    await page.click('#nav-partij-btn');
    await expect(page.locator('#page-partij')).toHaveClass(/active/);

    await page.selectOption('#partij-ladder-select', 'mp').catch(() => {});
    await page.selectOption('#baan-select', 'De Goyer');

    // ── Tegenstander kiezen ──────────────────────────────────
    // v5.4.9 — WAT HIER MIS WAS. Er stond:
    //   await page.locator('text=Bram Speler').first().click().catch(() => {});
    // "Bram Speler" staat óók in de ladderlijst, en die pagina zit nog gewoon in
    // de DOM (alleen zonder de klasse 'active', dus onzichtbaar). Playwright
    // pakte met .first() die verborgen regel, wachtte tot hij klikbaar werd, en
    // liep na 15 seconden dood. Dat mislukken werd door .catch(() => {})
    // stilletjes opgeslikt, waarna slot 2 leeg bleef en startPartij() afketste
    // op "Selecteer minimaal 2 spelers". De test faalde daarna op een heel
    // andere regel, wat het spoor volledig uitwiste.
    //
    // Nu: zoeken binnen de zoeklijst van slot 2 zelf, en daarna hard
    // controleren dat de speler ook echt gekozen is. Geen stille mislukking.
    await page.fill('#player-2', 'Bram');
    await page.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Bram Speler' })
      .first().click();
    await expect(page.locator('#slot-2')).toHaveAttribute('data-speler-id', /\S/);

    await page.locator('#page-partij button:has-text("Partij starten")').first().click();
    await expect(page.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });

    // Score voor hole 1 invullen.
    const eersteScore = page.locator('#scorecard-body input[type=number]').first();
    await eersteScore.fill('4');
    await eersteScore.blur();
    await page.waitForTimeout(2000);

    await page.reload();
    // v5.4.9: wacht tot de app na het herladen echt klaar is met opstarten
    // voordat we op een tabblad klikken. Eerder werd meteen op de ronde-tab
    // geklikt, waarna die getekend werd met data die er nog niet was — en niets
    // tekende hem daarna opnieuw. Een gevulde ladderlijst is het bewijs dat de
    // standen én de namen binnen zijn.
    await expect(page.locator('#ladder-list-mp'))
      .toContainText('Anna Speler', { timeout: 25000 });
    await page.click('#nav-ronde-btn');
    const naHerladen = page.locator('#scorecard-body input[type=number]').first();
    await expect(naHerladen).toHaveValue('4', { timeout: 20000 });
  });

  // ============================================================
  //  v5.40.0 — DE QR-CODE VAN EEN RONDE, VAN BEGIN TOT EIND
  // ------------------------------------------------------------
  //  Sierk: "een unieke QR per ronde en scan je die dan zit je in die ronde."
  //  Deze proef loopt precies dat: een speler start een partij en opent de QR,
  //  een tweede venster gaat naar het adres uit die code (dat is wat scannen
  //  doet) en komt zonder inloggen in dezelfde ronde uit — en kan scoren.
  //
  //  ⚠ De rekentests en de regeltests kunnen dit niet zien: dit is bedrading
  //  tussen de app, een serverfunctie, het inlogtoken en de databaseregels.
  // ============================================================
  // v5.50.0: er is nog maar ÉÉN code, en die vraagt om je naam. Deze proef is
  // daarom omgebouwd: een GASTSPELER uit de flight scant en kiest zijn naam.
  // Sierk: "je hebt maar 1 QR code nodig waarmee ook gastspelers hun naam kiezen."
  test('RONDE-QR: een gastspeler uit de flight scant, kiest zijn naam en staat in de ronde', async ({ browser }) => {
    test.setTimeout(240000);
    // v6.0.1: met klembord, voor de knop "Kopieer link".
    const ctxLid = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const lid = await ctxLid.newPage();
    try {
      // ⚠ Cees en Nina, niet Anna en Bram. Die twee zitten in de volle reeks al
      // in een partij van een eerdere proef, en dan weigert "Partij starten"
      // met "zit al in een actieve partij" — de proef viel daar eerst op om.
      await inloggen(lid, 'cees');
      await expect(lid.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });

      await lid.click('#nav-partij-btn');
      await lid.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      await lid.selectOption('#baan-select', 'De Goyer');
      await lid.fill('#player-2', 'Nina');
      await lid.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' })
        .first().click();
      await expect(lid.locator('#slot-2')).toHaveAttribute('data-speler-id', /\S/);
      // Een gastspeler erbij, zoals op de baan: "+ Gastspeler", naam, handicap.
      const antwoorden = ['Gerrit Gast', '20'];
      const opDialoog = d => d.accept(antwoorden.shift());
      lid.on('dialog', opDialoog);
      await lid.click('#add-guest-btn');
      await expect(lid.locator('[id^="slot-"][data-speler-id^="gast_"]'),
        'de gastspeler staat in de flight').toHaveCount(1, { timeout: 10000 });
      lid.off('dialog', opDialoog);
      await lid.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(lid.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });

      // ── De QR opvragen en het adres eruit lezen ──────────────
      await expect(lid.locator('#ronde-spelers-qr-btn'), 'er is nog maar één QR-knop')
        .toHaveCount(0);
      await lid.click('#ronde-qr-btn');
      await expect(lid.locator('#modal-ronde-qr')).toHaveClass(/open/, { timeout: 15000 });
      await expect(lid.locator('#ronde-qr-titel')).toHaveText('QR-code voor de flight');
      await expect(lid.locator('#ronde-qr-vak svg'), 'er staat een getekende code')
        .toBeVisible({ timeout: 25000 });
      const adres = (await lid.locator('#ronde-qr-adres').textContent() || '').trim();
      expect(adres, 'het adres wijst naar deze ronde').toMatch(/[?&]r=/);
      expect(adres, 'en draagt een sleutel').toMatch(/[?&]k=.{10,}/);
      expect(adres, 'het is de code waarmee je je naam kiest').toMatch(/[?&]s=1/);

      // ── v6.0.1: de link doorsturen ───────────────────────────
      await lid.click('#modal-ronde-qr button:has-text("Kopieer link")');
      expect(await lid.evaluate(() => navigator.clipboard.readText()), 'Kopieer link zet het adres op het klembord')
        .toBe(adres);
      await lid.evaluate(() => { window.__geopend = []; window.open = (u) => { window.__geopend.push(u); }; });
      await lid.click('#modal-ronde-qr button:has-text("WhatsApp")');
      const wa = (await lid.evaluate(() => window.__geopend))[0] || '';
      expect(wa, 'WhatsApp opent met een bericht').toMatch(/^https:\/\/wa\.me\/\?text=/);
      expect(decodeURIComponent(wa.split('text=')[1] || ''), 'waarin de link staat').toContain(adres);

      // ── Het tweede venster doet wat scannen doet ─────────────
      const ctxGast = await browser.newContext();
      const gast = await ctxGast.newPage();
      await gast.goto(adres);

      // ⚠ v5.40.1 — DE ANDERE TABBLADEN MOGEN GEEN MOMENT IN BEELD KOMEN.
      //  Sierk zag ze eerst een seconde of tien staan. Gemeten voor de
      //  reparatie: het laddertabblad stond van 971 ms tot 4321 ms in beeld.
      //  Hieronder wordt dat vier seconden lang tien keer per seconde
      //  nagekeken, dwars door het inloggen heen. Eén waarneming is genoeg om
      //  deze proef te laten vallen.
      const gezien = [];
      for (let i = 0; i < 40; i++) {
        if (await gast.locator('#nav-ladder-btn').isVisible().catch(() => false)) {
          gezien.push(i * 100);
        }
        await gast.waitForTimeout(100);
      }
      expect(gezien, `het laddertabblad was zichtbaar op ${gezien.join(', ')} ms na het scannen`)
        .toEqual([]);

      // Hij kiest zijn naam — ook een gast staat in de lijst.
      await expect(gast.locator('#modal-ronde-naam'), 'de app vraagt wie je bent')
        .toHaveClass(/open/, { timeout: 30000 });
      const namen = (await gast.locator('#ronde-naam-lijst button').allTextContents()).sort();
      expect(namen, 'de hele flight, de gastspeler incluis')
        .toEqual(['Cees Speler', 'Gerrit Gast', 'Nina Nieuw']);
      await gast.waitForTimeout(3000);   // een mens leest eerst
      await gast.locator('#ronde-naam-lijst button', { hasText: 'Gerrit Gast' }).click();

      // Geen inlogscherm: hij hoort meteen in de ronde te staan.
      await expect(gast.locator('#page-ronde'), 'de gast staat in de ronde')
        .toHaveClass(/active/, { timeout: 30000 });
      await expect(gast.locator('#login-scherm'), 'en heeft niets hoeven intikken')
        .not.toHaveClass(/actief/);
      await expect(gast.locator('#scorecard-body input[type=number]').first(),
        'de scorekaart staat er binnen 8 seconden na het kiezen')
        .toBeVisible({ timeout: 8000 });
      await expect(gast.locator('#logout-btn'), 'onder zijn eigen naam').toHaveText(/^Gerrit/);

      // ⚠ De sleutel hoort uit de adresbalk te zijn gepoetst. Anders staat hij
      // in de geschiedenis van de telefoon en op elke schermafdruk.
      expect(gast.url(), 'de sleutel staat niet meer in de adresbalk').not.toMatch(/[?&]k=/);

      // Alleen de ronde: de rest van de app is niet van hem.
      await expect(gast.locator('#nav-ladder-btn')).toBeHidden();
      await expect(gast.locator('#nav-partij-btn')).toBeHidden();
      await expect(gast.locator('#nav-toernooi-btn')).toBeHidden();
      await expect(gast.locator('#nav-ronde-btn')).toBeVisible();
      // ⚠ v5.40.2 — WAT EEN GAST NIET HOORT TE ZIEN.
      //  Deze drie waren voor hem doodlopend: de server weigert zijn sessie bij
      //  het verwerken van een uitslag en bij de horloge-pincode, en de regels
      //  laten hem de partij niet wijzigen. Een knop die alleen een foutmelding
      //  kan geven hoort er niet te staan.
      await expect(gast.locator('#ronde-qr-btn'), 'de QR hoeft hij niet door te geven')
        .toBeHidden();
      await expect(gast.locator('#ronde-instellingen-btn'), 'geen partij-instellingen')
        .toBeHidden();
      await expect(gast.locator('#ronde-afsluiten-btn'), 'hij sluit de partij niet af')
        .toBeHidden();
      await expect(gast.locator('#ronde-watch-pin'), 'en koppelt geen horloge')
        .toBeHidden();

      // ⚠ En de andere kant, in hetzelfde venster: bij het CLUBLID staan ze er
      // wél. Zonder deze regel zou ik ze voor iedereen kunnen verbergen en zou
      // niemand het merken tot de eerste partij niet meer af te sluiten is.
      await expect(lid.locator('#ronde-instellingen-btn'), 'het lid houdt zijn instellingen')
        .toBeVisible();
      await expect(lid.locator('#ronde-afsluiten-btn'), 'en kan de partij afsluiten')
        .toBeVisible();
      await expect(lid.locator('#ronde-qr-btn'), 'en de QR-knop')
        .toBeVisible();

      // ── En hij kan scoren; dat komt bij de ander binnen ──────
      const vak = gast.locator('#scorecard-body input[type=number]').first();
      await vak.fill('6');
      await vak.blur();
      await expect(lid.locator('#scorecard-body input[type=number]').first(),
        'de score van de gast komt bij het clublid binnen').toHaveValue('6', { timeout: 25000 });

      // ⚠ HET TIJDELIJKE GASTPROFIEL MAG NERGENS OPDUIKEN.
      //  Daar gaat zoiets mis: een profiel dat in de spelerslijst belandt en
      //  daarna in het klassement staat. Het lid kijkt nu naar de ladder en
      //  naar de spelerskeuzelijst van het partijformulier.
      // Eerst het QR-venster dicht: zolang dat openstaat vangt het elke klik op.
      await lid.click('#modal-ronde-qr button:has-text("Sluiten")');
      await expect(lid.locator('#modal-ronde-qr')).not.toHaveClass(/open/, { timeout: 10000 });
      await lid.click('#nav-ladder-btn');
      await expect(lid.locator('#ladder-list-mp')).toContainText('Cees Speler', { timeout: 20000 });
      await expect(lid.locator('#ladder-list-mp'), 'geen gastprofiel in de ladderstand')
        .not.toContainText('Gast');
      await lid.click('#nav-partij-btn');
      await lid.fill('#player-2', 'Gast');
      await expect(lid.locator('#speler-lijst-2'), 'en niet in de spelerskeuzelijst')
        .not.toContainText('Gast');

      await ctxGast.close();
    } finally {
      await ctxLid.close();
    }
  });

  // ══ v5.49.0 — DE SPELERSCODE ══════════════════════════════════
  //  Sierk, 12 oktober 2026: een speler die op de ladder staat maar nog nooit
  //  had ingelogd kwam met de QR niet als zichzelf in de ronde. Nina is precies
  //  zo iemand (eersteLogin: true in de seed).
  test('SPELERS-QR: een speler die nooit inlogde kiest zijn naam en zit in de ronde', async ({ browser }) => {
    test.setTimeout(240000);
    const ctxLid = await browser.newContext();
    const lid = await ctxLid.newPage();
    try {
      await inloggen(lid, 'cees');
      await expect(lid.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });
      // Loopt de partij van de vorige proef nog, dan die gebruiken; anders starten.
      await lid.click('#nav-ronde-btn');
      const loopt = await lid.locator('#ronde-content').isVisible({ timeout: 5000 }).catch(() => false);
      if (!loopt) {
        await lid.click('#nav-partij-btn');
        await lid.selectOption('#partij-ladder-select', 'mp').catch(() => {});
        await lid.selectOption('#baan-select', 'De Goyer');
        await lid.fill('#player-2', 'Nina');
        await lid.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' })
          .first().click();
        await lid.locator('#page-partij button:has-text("Partij starten")').first().click();
        await expect(lid.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
      }

      await lid.click('#ronde-qr-btn');   // v5.50.0: de enige QR-knop
      await expect(lid.locator('#modal-ronde-qr')).toHaveClass(/open/, { timeout: 15000 });
      await expect(lid.locator('#ronde-qr-titel')).toHaveText('QR-code voor de flight');
      await expect(lid.locator('#ronde-qr-vak svg')).toBeVisible({ timeout: 25000 });
      const adres = (await lid.locator('#ronde-qr-adres').textContent() || '').trim();
      expect(adres, 'het is de spelerscode').toMatch(/[?&]s=1/);

      // ── Nina's telefoon: nooit ingelogd, scant ───────────────
      const ctxNina = await browser.newContext();
      const nina = await ctxNina.newPage();
      await nina.goto(adres);
      await expect(nina.locator('#modal-ronde-naam'), 'de app vraagt wie je bent')
        .toHaveClass(/open/, { timeout: 30000 });
      const namen = await nina.locator('#ronde-naam-lijst button').allTextContents();
      // In de volle reeks loopt hier nog de partij van de vorige proef, mét
      // gastspeler; los gedraaid start deze proef er een zonder.
      expect(namen, 'Cees en Nina staan erin').toEqual(expect.arrayContaining(['Cees Speler', 'Nina Nieuw']));
      expect(namen, 'maar niemand van buiten de flight')
        .not.toEqual(expect.arrayContaining(['Anna Speler']));
      expect(namen.filter(n => n !== 'Gerrit Gast').sort(), 'en verder niemand')
        .toEqual(['Cees Speler', 'Nina Nieuw']);
      // ⚠ v5.49.1 — EEN MENS KIEST NIET IN EEN MILLISECONDE. Zo snel als een
      //  proef klikt, was ze soms al ingelogd vóór de app de ladders ophaalde,
      //  en dan ging het toevallig goed. Met wat bedenktijd gaat de opstartvraag
      //  naar de ladders zeker zonder inlog de deur uit — precies wat er op de
      //  baan gebeurt. Zie laadRondeVanSessie() in js/auth.js.
      await nina.waitForTimeout(8000);
      await nina.locator('#ronde-naam-lijst button', { hasText: 'Nina Nieuw' }).click();
      const gekozen = Date.now();

      await expect(nina.locator('#page-ronde'), 'ze staat in de ronde')
        .toHaveClass(/active/, { timeout: 30000 });
      // Sierk: "moet er alles op gericht zijn om meteen in de ronde te komen."
      // Gemeten onder v5.49.0 met de regels aan: nooit — na 30 s stond er
      // "Geen actieve partij". De grens hier is ruim voor een trage testmachine.
      await expect(nina.locator('#scorecard-body input[type=number]').first(),
        'de scorekaart staat er binnen 8 seconden na het kiezen')
        .toBeVisible({ timeout: 8000 });
      console.log(`[SPELERS-QR] scorekaart ${((Date.now() - gekozen) / 1000).toFixed(1)} s na het kiezen`);
      await expect(nina.locator('#ronde-empty')).toBeHidden();
      await expect(nina.locator('#logout-btn'), 'onder haar eigen naam').toHaveText(/^Nina/);
      await expect(nina.locator('#login-scherm')).not.toHaveClass(/actief/);
      expect(nina.url(), 'de sleutel is uit de adresbalk').not.toMatch(/[?&]k=/);
      // Alleen deze ronde — en dus ook niet het "maak je profiel af"-scherm.
      await expect(nina.locator('#nav-ladder-btn')).toBeHidden();
      await expect(nina.locator('#nav-partij-btn')).toBeHidden();
      await expect(nina.locator('#ronde-qr-btn')).toBeHidden();
      await expect(nina.locator('#ronde-afsluiten-btn')).toBeHidden();

      // Ze kan scoren; dat komt bij Cees binnen.
      const vak = nina.locator('#scorecard-body input[type=number]').nth(1);
      await vak.fill('5');
      await vak.blur();
      await expect(lid.locator('#scorecard-body input[type=number]').nth(1),
        'haar score komt bij Cees binnen').toHaveValue('5', { timeout: 25000 });

      // ── De ronde verdwijnt zonder te worden verwerkt ─────────
      //  (geannuleerd of verwijderd: dan blijft het tijdelijke profiel staan).
      //  Opent ze de app daarna, dan hoort ze NIET vast te zitten op "Geen
      //  actieve partij", maar netjes uitgelogd te zijn met een uitleg.
      const ladder = (await beheerDb.doc('ladders/mp').get()).data() || {};
      const partijId = new URL(adres).searchParams.get('r');
      await beheerDb.doc('ladders/mp').update({
        actievePartijen: (ladder.actievePartijen || []).filter(x => x.partijId !== partijId),
      });
      await nina.goto('/index.html');
      await expect(nina.locator('#login-scherm'), 'na afloop staat ze bij het inlogscherm')
        .toHaveClass(/actief/, { timeout: 30000 });
      await expect(nina.locator('#login-fout')).toContainText('Deze ronde is afgelopen');
      await ctxNina.close();
    } finally {
      await ctxLid.close();
    }
  });

  test('twee spelers scoren tegelijk zonder elkaar te overschrijven', async ({ browser }) => {
    // Dit is de kern van de omzetting in v5.0.0: scores staan per speler in
    // een eigen document, dus gelijktijdig invoeren mag niets wissen.
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const paginaA = await ctxA.newPage();
    const paginaB = await ctxB.newPage();

    await inloggen(paginaA, 'anna');
    await inloggen(paginaB, 'bram');
    await expect(paginaA.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });
    await expect(paginaB.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });

    await paginaA.click('#nav-ronde-btn');
    await paginaB.click('#nav-ronde-btn');

    const invoerA = paginaA.locator('#scorecard-body input[type=number]');
    const invoerB = paginaB.locator('#scorecard-body input[type=number]');

    // v5.11.9 — ⚠ TWEE DINGEN DIE DEZE TEST WISSELVALLIG MAAKTEN.
    //
    // 1. Hier stond `if (await invoerA.count() > 0 && ...)`. Stond de
    //    scorekaart nog niet op het scherm, dan deed de test NIETS en werd hij
    //    toch groen. Een test die stiekem niets meet is erger dan geen test.
    //    Nu wacht hij tot de kaart er echt is en valt hij om als dat niet zo is.
    //
    // 2. Er werd 2500 ms gewacht en daarna hard herladen. De app wacht 800 ms
    //    voordat hij een score wegschrijft, plus de tijd van het netwerk — bij
    //    een trage ronde was dat niet genoeg en verscheen er een lege kaart.
    //    Nu wordt er gewacht tot het resultaat er IS, met een paar pogingen.
    //
    // En het is bovendien realistischer geworden: speler en medespeler tikken niet
    // in dezelfde milliseconde in maar vlak na elkaar, zoals op de baan.
    await expect(invoerA.first(),
      'de partij uit de vorige test in deze serie moet lopen').toBeVisible({ timeout: 20000 });
    await expect(invoerB.first()).toBeVisible({ timeout: 20000 });
    expect(await invoerA.count(), 'de scorekaart staat er echt').toBeGreaterThan(1);

    await invoerA.nth(0).fill('4');
    await paginaA.waitForTimeout(400);      // vlak na elkaar, niet tegelijk
    await invoerB.nth(1).fill('5');

    await expect.poll(async () => {
      await paginaA.waitForTimeout(1500);   // de opslag wacht zelf 800 ms
      await paginaA.reload();
      await paginaA.click('#nav-ronde-btn');
      const n = paginaA.locator('#scorecard-body input[type=number]');
      await expect(n.first()).toBeVisible({ timeout: 20000 });
      // v6.22.2: de kaart staat er een tel eerder dan de scores (gemeten: leeg op 0 ms,
      // gevuld binnen 100 ms). Meteen lezen gaf op GitHub steeds een lege kaart (run 261).
      await expect(n.nth(0)).toHaveValue('4', { timeout: 5000 }).catch(() => {});
      await expect(n.nth(1)).toHaveValue('5', { timeout: 5000 }).catch(() => {});
      return [await n.nth(0).inputValue(), await n.nth(1).inputValue()];
    }, { timeout: 60000, message: 'beide scores staan er na herladen nog' })
      .toEqual(['4', '5']);

    await ctxA.close();
    await ctxB.close();
  });
});

test.describe('Informatiebalk', () => {
  // ============================================================
  //  v5.11.2 — EEN MELDING DIE JE NIET KUNT LEZEN IS GEEN MELDING
  // ------------------------------------------------------------
  //  De balk stond op `white-space: nowrap` zonder maximale breedte. Korte
  //  bevestigingen pasten, maar sinds v5.9.0 noemen foutmeldingen de echte
  //  oorzaak — en die lopen dan aan beide kanten het scherm uit. Sierk zag een
  //  toernooi niet starten en kon de reden niet lezen.
  //
  //  Deze test meet het op telefoonformaat: de melding moet HOGER zijn dan één
  //  regel en helemaal BINNEN het scherm vallen.
  // ============================================================
  test('een lange foutmelding loopt door en blijft binnen het scherm', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });   // iPhone-formaat
    await inloggen(page, 'coord@MPladder.stb');

    const LANG = 'Er is iets misgegaan bij het starten van het toernooi: '
               + 'de database weigerde de schrijfactie omdat je geen coordinator bent (permission-denied).';
    await page.evaluate((m) => window.toast(m, 9000), LANG);

    const balk = page.locator('#toast');
    await expect(balk).toBeVisible();
    await expect(balk).toContainText('permission-denied');

    const maat = await balk.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { links: r.left, rechts: r.right, hoogte: r.height, breedte: window.innerWidth };
    });
    expect(maat.links, 'linkerkant valt binnen het scherm').toBeGreaterThanOrEqual(0);
    expect(maat.rechts, 'rechterkant valt binnen het scherm').toBeLessThanOrEqual(maat.breedte);
    expect(maat.hoogte, 'de tekst loopt door over meerdere regels').toBeGreaterThan(40);

    // En je hoeft de negen seconden niet uit te zitten.
    // Let op: de balk blijft in de pagina staan en wordt alleen doorzichtig
    // (klasse `show` eraf). `toBeVisible` kijkt niet naar doorzichtigheid, dus
    // dat zou hier altijd slagen — meet de klasse, en dat hij geen klikken meer
    // onderschept.
    await balk.click();
    await expect(balk).not.toHaveClass(/show/, { timeout: 5000 });
    const klikbaar = await balk.evaluate(el => getComputedStyle(el).pointerEvents);
    expect(klikbaar, 'een weggetikte balk vangt geen klikken meer af').toBe('none');
  });

  test('een korte bevestiging blijft één regel', async ({ page }) => {
    await inloggen(page, 'coord@MPladder.stb');
    await page.evaluate(() => window.toast('Opgeslagen ✓'));
    const hoogte = await page.locator('#toast').evaluate(el => el.getBoundingClientRect().height);
    expect(hoogte, 'korte meldingen zien er hetzelfde uit als altijd').toBeLessThan(45);
  });
});

test.describe('Beheer', () => {

  test('coordinator ziet de beheertabbladen, speler niet', async ({ browser }) => {
    // v5.4.4: twee gescheiden browsersessies in plaats van uitloggen halverwege.
    //
    // WAT ER MIS WAS: de test logde in als Anna, laadde de pagina opnieuw en
    // wiste localStorage. Maar de app bewaart de inlogsessie bewust in
    // IndexedDB (zie setPersistence in config.js, zodat de PWA op een telefoon
    // ingelogd blijft). localStorage wissen raakt die dus niet: Anna bleef
    // ingelogd, het inlogscherm verscheen nooit meer en de test wachtte zich
    // dood op een scherm dat niet meer kwam — vandaar de 32 seconden.
    //
    // Een verse context heeft een eigen, lege opslag. Dat is meteen eerlijker:
    // zo test dit ook echt twee verschillende gebruikers.
    const ctxSpeler = await browser.newContext();
    const ctxCoord  = await browser.newContext();
    try {
      const speler = await ctxSpeler.newPage();
      await inloggen(speler, 'anna');
      await expect(speler.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });
      await expect(speler.locator('#nav-admin-btn')).toBeHidden();
      // v6.1.4: een gewone speler ziet in de ladder-app niets van het toernooi.
      await expect(speler.locator('#nav-toernooi-btn'), 'geen tabblad Toernooi').toBeHidden();
      await expect(speler.locator('#help-knop-toernooi'), 'geen toernooihandleiding').toHaveCSS('display', 'none');

      const coord = await ctxCoord.newPage();
      await inloggen(coord, 'coord');
      await expect(coord.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });
      await expect(coord.locator('#nav-toernooi-btn')).toBeVisible({ timeout: 20000 });
      await expect(coord.locator('#help-knop-toernooi')).not.toHaveCSS('display', 'none');
    } finally {
      await ctxSpeler.close();
      await ctxCoord.close();
    }
  });

  // ============================================================
  //  v5.40.3 — GASTEN HOREN NIET IN DE LEDENLIJST
  // ------------------------------------------------------------
  //  Sierk: "Spelers die zijn aangemaakt zijn te zien in beheer, spelers. Dat
  //  is niet de bedoeling." De lijst toonde elk document uit `spelers/`.
  //
  //  ⚠ Deze proef toetst BEIDE kanten. Alleen "de gast is weg" zou ook slagen
  //  met een filter die per ongeluk halve ledenlijst opslokt, en dat merkt
  //  niemand tot er iemand gezocht wordt.
  // ============================================================
  test('BEHEER: gastaccounts staan apart en zijn op te ruimen', async ({ page }) => {
    test.setTimeout(180000);
    page.on('dialog', d => d.accept());

    // ⚠ De kaart "Spelers" in Beheer is alleen voor een BEHEERDER, en de
    // proefdatabase heeft er geen. Coen wordt hier tijdelijk verhoogd en aan
    // het eind weer teruggezet — anders erven de volgende proeven een
    // coordinator met te veel rechten.
    const coordRef = beheerDb.collection('spelers')
      .where('naam', '==', 'Coen Coordinator');
    const coordDocs = await coordRef.get();
    const coordId = coordDocs.docs[0]?.id;
    expect(coordId, 'Coen staat in de proefdatabase').toBeTruthy();
    await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'beheerder' });

    try {
    await beheerDb.doc('spelers/gast_test_beheer').set({
      uid: 'gast_test_beheer', naam: 'Gerrit Gast', rol: 'speler', hcp: 0,
      email: 'gerrit.gast.proef@MPladder.stb', eersteLogin: false,
      toernooiSpeler: true, toernooiGast: true, toernooiNaam: 'Proeftoernooi',
    });
    await beheerDb.doc('spelers/rondegast_proef').set({
      uid: 'rondegast_proef', naam: 'Gast', rol: 'speler', hcp: 0,
      eersteLogin: false, rondeGast: true, partijId: 'proefpartij', ladderId: 'mp',
    });

    await inloggen(page, 'coord');
    await page.click('#nav-admin-btn');
    const kop = page.locator('#admin-sectie-spelers .card-header').first();
    await kop.click();
    const lijst = page.locator('#admin-player-list');
    await expect(lijst).toContainText('Coen Coordinator', { timeout: 25000 });

    // ── De ledenlijst zelf ───────────────────────────────────
    const ledenLijst = lijst.locator('> .admin-row');
    await expect(ledenLijst.filter({ hasText: 'Gerrit Gast' }),
      'de toernooigast staat niet tussen de leden').toHaveCount(0);
    await expect(ledenLijst.filter({ hasText: 'Anna Speler' }),
      'en een gewoon clublid staat er nog gewoon in').toHaveCount(1);

    // ── Maar ze zijn wél te vinden ───────────────────────────
    const blok = page.locator('#admin-gasten-blok');
    await expect(blok, 'er is een regel met de tijdelijke gastaccounts').toBeVisible();
    // ⚠ Niet op een exact aantal toetsen. In de volle reeks laten eerdere
    // proeven ook gastprofielen achter; dan staat er (5) in plaats van (2) en
    // valt deze proef om op iets dat niets met het beheerscherm te maken heeft.
    await expect(blok).toContainText(/Tijdelijke gastaccounts \(\d+\)/);
    await blok.locator('.card-header').click();
    await expect(blok).toContainText('Gerrit Gast');
    await expect(blok).toContainText('Proeftoernooi');
    await expect(blok.locator('button[data-gast-weg="rondegast_proef"]'),
      'de rondegast staat er ook in').toHaveCount(1);

    // ── En op te ruimen ──────────────────────────────────────
    await blok.locator('button[data-gast-weg="gast_test_beheer"]').click();
    await expect.poll(async () =>
      (await beheerDb.doc('spelers/gast_test_beheer').get()).exists,
      { timeout: 25000, message: 'het gastprofiel is opgeruimd' }).toBe(false);
    await expect.poll(async () =>
      (await beheerDb.doc('spelers/uid_speler_a_00000000000').get()).exists ||
      (await beheerDb.collection('spelers').get()).size > 3,
      { timeout: 10000, message: 'de clubleden staan er nog' }).toBe(true);

    // De rij van die ene gast is weg; de rondegast staat er nog.
    await expect(blok.locator('button[data-gast-weg="gast_test_beheer"]'),
      'de opgeruimde gast staat niet meer in de lijst').toHaveCount(0, { timeout: 25000 });
    await expect(blok.locator('button[data-gast-weg="rondegast_proef"]'),
      'en de andere gast is niet meegegaan').toHaveCount(1);
    } finally {
      await beheerDb.doc('spelers/rondegast_proef').delete().catch(() => {});
      await beheerDb.doc('spelers/gast_test_beheer').delete().catch(() => {});
      await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'coordinator' });
    }
  });

  // ============================================================
  //  v6.3.0 — BETAALD-VINKJE (het tikkie) in plaats van het zwaardje
  // ------------------------------------------------------------
  //  Sierk, 5 november 2026: "De uitdagen knop wordt nooit gebruikt ... In
  //  plaats daarvan wil ik een vink box die door de coordinator en beheerder
  //  aangevinkt kan worden." Alleen coördinator en beheerder zien het; in
  //  Beheer › Spelers kleurt de laddernaam groen (betaald) of rood (niet).
  //  Toetst beide kanten: de speler ziet géén vinkje en géén zwaardje.
  // ============================================================
  test('BETAALD: vinkje voor de coordinator, niets voor de speler, kleur in Beheer', async ({ browser }) => {
    test.setTimeout(180000);
    const uidVan = async (naam) =>
      (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0]?.id;
    const coordId = await uidVan('Coen Coordinator');
    const annaId  = await uidVan('Anna Speler');
    expect(coordId && annaId, 'Coen en Anna staan in de proefdatabase').toBeTruthy();
    await beheerDb.doc('ladders/mp').update({ betaald: FieldValue.delete() });
    // De kaart Spelers in Beheer is alleen voor een beheerder (zie hierboven).
    await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'beheerder' });

    const ctxSpeler = await browser.newContext();
    const ctxCoord  = await browser.newContext();
    try {
      // ── De speler: geen vinkje, geen zwaardje ────────────────
      const speler = await ctxSpeler.newPage();
      await inloggen(speler, 'anna');
      const lijstS = speler.locator('#ladder-list-mp');
      await expect(lijstS).toContainText('Coen Coordinator', { timeout: 25000 });
      await expect(lijstS.locator('.betaald-vink'), 'speler ziet geen vinkje').toHaveCount(0);
      await expect(lijstS.locator('.betaald-telling'), 'speler ziet geen telling').toHaveCount(0);
      await expect(lijstS, 'het zwaardje is weg').not.toContainText('⚔');

      // ── De coördinator/beheerder: vinkje per speler ─────────
      const coord = await ctxCoord.newPage();
      await inloggen(coord, 'coord');
      const lijst = coord.locator('#ladder-list-mp');
      await expect(lijst).toContainText('Anna Speler', { timeout: 25000 });
      await expect(lijst, 'ook hier geen zwaardje').not.toContainText('⚔');
      const aantal = await lijst.locator('.ladder-item').count();
      await expect(lijst.locator('.betaald-vink'), 'een vinkje bij elke speler').toHaveCount(aantal);
      await expect(lijst.locator('.betaald-telling')).toContainText(`Betaald: 0 van ${aantal}`);

      const annaVink = lijst.locator('.ladder-item', { hasText: 'Anna Speler' }).locator('.betaald-vink');
      await annaVink.check();
      await expect.poll(async () =>
        ((await beheerDb.doc('ladders/mp').get()).data().betaald || {})[annaId],
        { timeout: 15000, message: 'het vinkje staat in de database' }).toBe(true);
      await expect(lijst.locator('.betaald-telling')).toContainText(`Betaald: 1 van ${aantal}`, { timeout: 10000 });
      await expect(lijst.locator('.ladder-item', { hasText: 'Anna Speler' }).locator('.betaald-vink')).toBeChecked();

      // ── Beheer › Spelers: groen voor Anna, rood voor Bram ───
      await coord.click('#nav-admin-btn');
      await coord.locator('#admin-sectie-spelers .card-header').first().click();
      const leden = coord.locator('#admin-player-list > .admin-row');
      await expect(leden.filter({ hasText: 'Anna Speler' }).locator('.badge-green', { hasText: 'MP' }),
        'Anna: laddernaam groen').toHaveCount(1, { timeout: 25000 });
      await expect(leden.filter({ hasText: 'Bram Speler' }).locator('.badge-red', { hasText: 'MP' }),
        'Bram: laddernaam rood').toHaveCount(1);

      // ── Uitvinken haalt het weer weg ─────────────────────────
      // v6.5.5: maar pas na bevestigen. Een tik opent een venster; het vinkje
      // en de database blijven onveranderd tot de knop "Niet betaald zetten".
      await coord.click('#nav-ladder-btn');
      const annaVink2 = coord.locator('#ladder-list-mp .ladder-item', { hasText: 'Anna Speler' }).locator('.betaald-vink');
      const venster = coord.locator('#modal-betaald-uit');
      await annaVink2.click();
      await expect(venster, 'uitzetten opent eerst een venster').toHaveClass(/open/);
      await expect(coord.locator('#betaald-uit-tekst')).toContainText('Bij bevestigen');
      await expect(coord.locator('#betaald-uit-tekst')).toContainText('Anna Speler');
      await expect(annaVink2, 'het vinkje staat nog aan').toBeChecked();
      // Annuleren: niets veranderd.
      await coord.click('#modal-betaald-uit button:has-text("Annuleren")');
      await expect(venster).not.toHaveClass(/open/);
      await coord.waitForTimeout(1500);
      expect(((await beheerDb.doc('ladders/mp').get()).data().betaald || {})[annaId], 'na Annuleren nog betaald').toBe(true);
      await expect(annaVink2).toBeChecked();
      // Nu echt: tikken en bevestigen.
      await annaVink2.click();
      await expect(venster).toHaveClass(/open/);
      await coord.click('#betaald-uit-knop');
      await expect(venster).not.toHaveClass(/open/);
      await expect.poll(async () =>
        ((await beheerDb.doc('ladders/mp').get()).data().betaald || {})[annaId],
        { timeout: 15000, message: 'het vinkje is weer weg' }).toBeUndefined();
      await expect(coord.locator('#ladder-list-mp .ladder-item', { hasText: 'Anna Speler' }).locator('.betaald-vink')).not.toBeChecked();
    } finally {
      await beheerDb.doc('ladders/mp').update({ betaald: FieldValue.delete() }).catch(() => {});
      await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'coordinator' });
      await ctxSpeler.close();
      await ctxCoord.close();
    }
  });

  // ============================================================
  //  v5.47.0 — BEKIJK ALS GEWONE SPELER
  // ------------------------------------------------------------
  //  Sierk: "ik wil als beheerder een knop zoals bij matchcheck zodat ik kan
  //  zien wat een gewone speler ziet en kan."
  //
  //  ⚠ Deze proef toetst ook dat de stand het opnieuw laden OVERLEEFT.
  //  Omschakelen gaat via herladen, en bij het opstarten mag de tak "niet
  //  ingelogd" de stand niet wissen voordat Firebase de bewaarde inlog heeft
  //  teruggezet. Viel die volgorde anders uit, dan deed de knop niets — en dat
  //  zie je aan geen enkele rekentest.
  // ============================================================
  test('BEHEER: bekijk als gewone speler, en weer terug', async ({ page }) => {
    test.setTimeout(180000);
    const balk  = page.locator('#kijk-balk');
    const beheer = page.locator('#nav-admin-btn');
    const blok  = page.locator('#admin-sectie-kijkalsspeler');
    const knopAan = blok.locator('button', { hasText: 'Bekijk als gewone speler' });

    const coordDocs = await beheerDb.collection('spelers')
      .where('naam', '==', 'Coen Coordinator').get();
    const coordId = coordDocs.docs[0]?.id;
    expect(coordId, 'Coen staat in de proefdatabase').toBeTruthy();

    try {
      // ── Een coordinator heeft de knop niet ─────────────────
      await inloggen(page, 'coord');
      await expect(beheer).toBeVisible({ timeout: 25000 });
      await beheer.click();
      await expect(page.locator('#page-admin')).toHaveClass(/active/);
      await expect(blok, 'een coordinator ziet het blok niet').toBeHidden();

      // ── Coen wordt beheerder (zelfde opzet als de gastenproef hierboven) ──
      await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'beheerder' });
      await page.reload();
      await expect(beheer).toBeVisible({ timeout: 25000 });
      await expect(page.locator('#versie-badge'), 'de beheerder ziet het versienummer').toBeVisible();
      await expect(balk, 'als beheerder geen gele balk').toBeHidden();

      // ── Aanzetten ──────────────────────────────────────────
      await beheer.click();
      await expect(blok, 'de beheerder ziet het blok').toBeVisible();
      await blok.locator('.card-header').click();
      await knopAan.click();

      // De app laadt opnieuw en komt terug als gewone speler.
      await expect(balk, 'de gele balk staat er').toBeVisible({ timeout: 25000 });
      await expect(balk).toContainText('gewone speler');
      await expect(page.locator('#nav-ladder-btn'), 'gewoon ingelogd, met de gewone tabbladen').toBeVisible();
      await expect(page.locator('#nav-profiel-btn')).toBeVisible();
      await expect(beheer, 'geen Beheer').toBeHidden();
      await expect(page.locator('#nav-archief-btn'), 'geen Archief').toBeHidden();
      await expect(page.locator('#versie-badge'), 'geen versienummer').toBeHidden();

      // Nog een keer herladen: de stand blijft staan.
      await page.reload();
      await expect(balk, 'na herladen nog steeds als speler').toBeVisible({ timeout: 25000 });
      await expect(beheer).toBeHidden();

      // ── Terug ──────────────────────────────────────────────
      await balk.locator('button', { hasText: 'Terug naar beheerder' }).click();
      await expect(beheer, 'Beheer is terug').toBeVisible({ timeout: 25000 });
      await expect(balk).toBeHidden();
      await expect(page.locator('#nav-archief-btn')).toBeVisible();

      // ── Uitloggen zet het uit ──────────────────────────────
      await beheer.click();
      await blok.locator('.card-header').click();
      await knopAan.click();
      await expect(balk).toBeVisible({ timeout: 25000 });
      await page.click('#logout-btn');
      await page.waitForSelector('#login-scherm', { state: 'visible' });
      await expect(balk, 'na uitloggen geen gele balk').toBeHidden();

      // Opnieuw inloggen in hetzelfde scherm: weer gewoon beheerder.
      await page.fill('#login-email', 'coord');
      await wachtwoordVak(page);
      await page.fill('#login-pass', WACHTWOORD);
      await klikInloggen(page);
      await expect(beheer, 'opnieuw inloggen = weer beheerder').toBeVisible({ timeout: 25000 });
      await expect(balk).toBeHidden();
    } finally {
      await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'coordinator' });
    }
  });

  test('watch-scherm vraagt om een zescijferige PIN', async ({ page }) => {
    await page.goto('/watch.html');
    await expect(page.locator('#scherm-pin')).toBeVisible();
    await expect(page.locator('.pin-dot')).toHaveCount(6);
    await expect(page.locator('body')).toContainText('6-cijferige');
  });
});

test.describe('Opstarten blijft overeind', () => {

  // v5.4.4 — regressietest voor de fout die de browsertests zelf blootlegden.
  //
  // Het opstarten laadde een reeks documenten achter elkaar in één blok. Ging er
  // één mis, dan werd alles daarna overgeslagen: de UI-stijl, het archief, de
  // uitdagingen, DE BANEN en de ladders. `ladder/config` was daarbij de meest
  // waarschijnlijke struikelaar, want dat document mag volgens de
  // beveiligingsregels alleen een beheerder lezen.
  //
  // Deze test haalt dat document expliciet weg en controleert dat de app het
  // gewoon uitzingt. Het document wordt daarna altijd teruggezet.
  test('ontbrekende ladder/config sloopt ladder en banen niet', async ({ page }) => {
    process.env.FIRESTORE_EMULATOR_HOST =
      process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
    if (!getApps().length) initializeApp({ projectId: 'demo-goyer' });
    const ref = getFirestore().doc('ladder/config');
    const origineel = (await ref.get()).data();

    await ref.delete();
    try {
      await inloggen(page, 'anna');
      await expect(page.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });

      // De ladder moet er staan, ook zonder ladder/config.
      await expect(page.locator('#ladder-list-mp'))
        .toContainText('Coen Coordinator', { timeout: 25000 });

      // En de banenlijst moet gevuld zijn — dit is de klacht uit de praktijk:
      // een leeg uitklapmenu bij het aanmaken van een nieuwe partij.
      await page.click('#nav-partij-btn');
      await expect(page.locator('#page-partij')).toHaveClass(/active/);
      await expect(page.locator('#baan-select'))
        .toContainText('De Goyer', { timeout: 20000 });
    } finally {
      await ref.set(origineel || { initieelWachtwoord: WACHTWOORD });
    }
  });
});


test.describe('Zelfherstel', () => {

  // v5.5.0 — de belofte van v5.4.1 beproeven.
  //
  // EERLIJK OVER WAT DIT WEL EN NIET TEST. De wachthond zelf zit niet aan het
  // venster gekoppeld en is van buitenaf niet rechtstreeks aan te spreken. Wat
  // hier getest wordt is de belofte die de speler merkt: vallen de standen weg,
  // dan zegt de app niet "ververs de pagina" — een onuitvoerbare instructie in
  // de app op het beginscherm van een telefoon — maar biedt hij een knop, en
  // hij vult zichzelf weer zodra de gegevens er zijn, zónder herladen.
  test('lege standen geven een knop, en de ladder vult zichzelf weer', async ({ page }) => {
    process.env.FIRESTORE_EMULATOR_HOST =
      process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
    if (!getApps().length) initializeApp({ projectId: 'demo-goyer' });
    const db = getFirestore();
    const col = db.collection('ladders/mp/standen');

    const bewaard = (await col.get()).docs.map(d => ({ id: d.id, data: d.data() }));
    expect(bewaard.length, 'testdata moet standen bevatten').toBeGreaterThan(0);

    try {
      // 1. Standen weghalen — dit is de storing die v5.3.0 in het echt had.
      await Promise.all(bewaard.map(d => col.doc(d.id).delete()));

      await inloggen(page, 'anna');
      await expect(page.locator('#page-ladder')).toHaveClass(/active/, { timeout: 20000 });

      // 2. De app moet het eerlijk melden én een werkende uitweg bieden.
      const lijst = page.locator('#ladder-list-mp');
      await expect(lijst).toContainText('wordt opgehaald', { timeout: 20000 });
      await expect(page.locator('#ladder-list-mp button:has-text("Opnieuw proberen")'))
        .toBeVisible({ timeout: 20000 });
      const body = (await page.locator('body').innerText()).toLowerCase();
      expect(body, 'de app mag nooit om een verversing vragen').not.toContain('ververs de pagina');

      // 3. Gegevens terugzetten — de app moet zichzelf vullen zonder herladen.
      await Promise.all(bewaard.map(d => col.doc(d.id).set(d.data)));
      await expect(lijst).toContainText('Coen Coordinator', { timeout: 30000 });
    } finally {
      // Altijd terugzetten, ook als de test onderweg struikelt.
      await Promise.all(bewaard.map(d => col.doc(d.id).set(d.data)));
    }
  });
});

// ============================================================
//  v5.48.0 — TRAGE START
// ------------------------------------------------------------
//  Sierk, 7 oktober 2026, met een schermafdruk: bij een trage verbinding "zie
//  je alleen maar de vier tabs en een leeg scherm", en daarna stond er "Nog
//  geen spelers." Nagebootst met een afgeknepen verbinding en een gewiste
//  databasekopie op het toestel (de inlog blijft bewaard). Onder v5.47.0 gaf
//  dat 2,4 s een leeg scherm en daarna 4,6 s een ladder met één naam.
//
//  Deze proef kijkt elke 150 ms naar het scherm en toetst wat ALTIJD moet
//  gelden — niet hoe lang het duurt, want dat hangt van de machine af:
//   1. het logo zegt welke stap bezig is (stap 2 en 3 moeten langskomen);
//   2. is het logo weg, dan is het ladderscherm nooit leeg;
//   3. een ladder met namen heeft ze allemaal: nooit één naam, nooit
//      "Nog geen spelers.";
//   4. de meetregel heeft de tijd tot je gegevens en tot de ladder.
//
//  ⚠ Het afknijpen (Chromium) geldt alleen voor het verkeer van de pagina,
//  niet voor dat van de service worker. De trage eerste start ná een update
//  wordt hier dus NIET nagebootst — daar is de meetregel voor.
// ============================================================
test.describe('Trage start', () => {
  test('TRAGE START: logo met stappen, nooit leeg, nooit een halve ladder', async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width: 390, height: 844 });
    await inloggen(page, 'coord');
    await expect(page.locator('#ladder-list-mp')).toContainText('Anna Speler', { timeout: 30000 });

    // De databasekopie op het toestel wissen; de inlog staat in een eigen opslag.
    await page.goto('/version.json');
    const gewist = await page.evaluate(async () => {
      const namen = (await indexedDB.databases()).map(d => d.name).filter(n => /^firestore/.test(n || ''));
      for (const n of namen) {
        await new Promise(r => { const q = indexedDB.deleteDatabase(n); q.onsuccess = q.onerror = q.onblocked = () => r(); });
      }
      return namen.length;
    });
    expect(gewist, 'er was een databasekopie om te wissen').toBeGreaterThan(0);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions',
      { offline: false, latency: 2000, downloadThroughput: 40 * 1024, uploadThroughput: 20 * 1024 });
    const stappen = new Set();
    const fouten = [];
    let klaar = false;
    try {
      const start = Date.now();
      await page.goto('/index.html', { waitUntil: 'commit' });
      while (Date.now() - start < 120000) {
        const s = await page.evaluate(() => {
          const zichtbaar = (el) => !!el && getComputedStyle(el).display !== 'none';
          return {
            logo:  zichtbaar(document.getElementById('laad-overlay')),
            stap:  document.getElementById('laad-stap')?.textContent || '',
            tekst: (document.getElementById('ladder-kaarten')?.innerText || '').replace(/\s+/g, ' ').trim(),
          };
        }).catch(() => null);
        if (s) {
          const t = ((Date.now() - start) / 1000).toFixed(1);
          if (s.logo) {
            const m = s.stap.match(/^Stap (\d) van 3/);
            if (m) stappen.add(Number(m[1]));
          } else {
            if (!s.tekst) fouten.push(`${t} s: leeg scherm na het logo`);
            if (/Nog geen spelers/.test(s.tekst)) fouten.push(`${t} s: "Nog geen spelers."`);
            if (/Coen Coordinator/.test(s.tekst) && !/Anna Speler/.test(s.tekst)) {
              fouten.push(`${t} s: een halve ladder — ${s.tekst.slice(0, 80)}`);
            }
            if (/Coen Coordinator/.test(s.tekst) && /Anna Speler/.test(s.tekst)) { klaar = true; break; }
          }
        }
        await page.waitForTimeout(150);
      }
    } finally {
      await cdp.send('Network.emulateNetworkConditions',
        { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
    }
    expect([...new Set(fouten)], 'wat er nooit op het scherm mag staan').toEqual([]);
    expect(stappen.has(2) && stappen.has(3), `het logo liet stap 2 en 3 zien (gezien: ${[...stappen].join(', ')})`).toBe(true);
    expect(klaar, 'de ladder staat er uiteindelijk met alle namen').toBe(true);

    // De meetregel: geopend met een bewaarde inlog, dus met gegevens- en laddertijd.
    const spoor = await page.evaluate(() => JSON.parse(localStorage.getItem('goyer_opstarttijd') || 'null'));
    expect(typeof spoor?.profiel, 'tijd tot je gegevens gemeten').toBe('number');
    expect(typeof spoor?.ladder, 'tijd tot de ladder met namen gemeten').toBe('number');
  });
});

// Voorkomt dat de hulpfuncties als ongebruikt worden gezien.
module.exports = { toonSchermstatus, volgConsole };

// ============================================================
//  v5.35.0 — TWEE HANDLEIDINGEN EN EEN ? OP DE SCOREKAART
// ------------------------------------------------------------
//  Sierk, 16 september 2026: "help file voor beheerders en coordinatoren en
//  beknopt voor deelnemers toernooi. Dat laatste mag met een ? Op de
//  scorekaart."
//
//  Deze test controleert dat het WERKT — dat de handleidingen laden en het
//  venster opengaat. Of de TEKST klopt kan geen test; dat leest Sierk.
// ============================================================
test.describe('Handleidingen', () => {

  test('de HELP-tab heeft twee handleidingen en ze laden allebei', async ({ page }) => {
    await inloggen(page, 'coord@MPladder.stb');
    await page.click('nav button:has-text("Help")');

    const frame = page.locator('#help-frame');
    await expect(frame, 'het handleidingvenster staat er').toBeVisible({ timeout: 15000 });
    await expect(frame).toHaveAttribute('src', /handleiding-partij-ronde\.html/);
    await expect(page.frameLocator('#help-frame').locator('h1'),
      'de partijhandleiding laadt').toContainText('Partij', { timeout: 15000 });

    await page.click('#help-knop-toernooi');
    await expect(frame).toHaveAttribute('src', /handleiding-toernooi\.html/);
    await expect(page.frameLocator('#help-frame').locator('h1'),
      'de toernooihandleiding laadt').toContainText('Toernooi', { timeout: 15000 });

    // En weer terug.
    await page.click('#help-knop-partij');
    await expect(frame).toHaveAttribute('src', /handleiding-partij-ronde\.html/);
  });

});

// ============================================================
//  v5.51.0 — SPELVORMEN: BEHEER EN EEN WOLF-RONDE
// ------------------------------------------------------------
//  Sierk, 13 oktober 2026: zes spelvormen erbij, en per ladder in Beheer
//  "zichtbaar" en "telt mee". Deze twee proeven draaien ook in de ronde MET
//  databaseregels (browser-regels), want de keuzes van de wolf worden in de
//  scoredocumenten geschreven.
// ============================================================
test.describe.serial('Spelvormen', () => {

  test('SPELVORM-BEHEER: zichtbaar en telt mee per ladder, matchplay vast', async ({ page }) => alsBeheerder(async () => {
    await beheerDb.doc('ladders/mp').set({ config: { spelvormenZichtbaar: {}, spelvormenMee: {} } }, { merge: true });
    await inloggen(page, 'coord@MPladder.stb');
    await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });

    // Het formulier van een ladder zonder instellingen: de drie oude, geen nieuwe.
    await page.click('#nav-partij-btn');
    await page.selectOption('#partij-ladder-select', 'mp').catch(() => {});
    await expect(page.locator('#speltype-amerikaantje-label')).toBeVisible();
    await expect(page.locator('#speltype-wolf-label'), 'nieuwe spelvormen staan eerst uit').toBeHidden();

    await page.evaluate(() => window.openLadderInstellingen('mp'));
    const tabel = page.locator('#cfg-spelvormen-tabel');
    await expect(tabel).toContainText('Bingo Bango Bongo', { timeout: 10000 });
    await expect(page.locator('#cfg-zicht-matchplay'), 'matchplay heeft geen vinkje').toHaveCount(0);
    await expect(page.locator('#cfg-mee-matchplay')).toHaveCount(0);
    await expect(page.locator('#cfg-zicht-amerikaantje')).toBeChecked();
    await expect(page.locator('#cfg-zicht-wolf')).not.toBeChecked();
    await expect(page.locator('#cfg-mee-wolf')).not.toBeChecked();

    await page.check('#cfg-zicht-wolf');
    await page.check('#cfg-mee-wolf');
    await page.check('#cfg-zicht-skins');
    await page.uncheck('#cfg-zicht-highlow');
    await instellingenOpslaan(page);
    await expect.poll(async () => {
      const c = (await beheerDb.doc('ladders/mp').get()).data()?.config || {};
      return JSON.stringify([c.spelvormenZichtbaar?.wolf, c.spelvormenMee?.wolf, c.spelvormenZichtbaar?.skins,
        c.spelvormenZichtbaar?.highlow, c.spelvormenMee?.matchplay]);
    }, { timeout: 15000, message: 'de keuzes staan in de database' }).toBe('[true,true,true,false,true]');

    await page.reload();
    await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
    await page.click('#nav-partij-btn');
    await page.selectOption('#partij-ladder-select', 'mp').catch(() => {});
    await expect(page.locator('#speltype-wolf-label'), 'Wolf staat er nu').toBeVisible();
    await expect(page.locator('#speltype-skins-label'), 'Skins ook').toBeVisible();
    await expect(page.locator('#speltype-stableford-label'), 'Stableford niet').toBeHidden();
    await expect(page.locator('#speltype-highlow-label'), 'High-Low uitgezet').toBeHidden();
    await expect(page.locator('#speltype-matchplay-label'), 'matchplay altijd').toBeVisible();
  }));

  // v6.2.0: Sierk, 30 okt 2026 — "iedereen met 0 partijen onder de groep die
  // wel gespeeld heeft". Alleen de schakelaar; de server-kant zit in laag 3.
  // Zet hem aan het eind weer uit, zodat de proeven hierna dezelfde ladder zien.
  test('ZONDER-PARTIJEN-ONDERAAN: schakelaar in Beheer wordt bewaard', async ({ page }) => alsBeheerder(async () => {
    await inloggen(page, 'coord@MPladder.stb');
    await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
    await page.evaluate(() => window.openLadderInstellingen('mp'));
    const vink = page.locator('#cfg-zonder-partijen-onderaan');
    await expect(vink, 'staat eerst uit').not.toBeChecked();
    await vink.check();
    await instellingenOpslaan(page);
    await expect.poll(async () => (await beheerDb.doc('ladders/mp').get()).data()?.config?.zonderPartijenOnderaan,
      { timeout: 15000, message: 'aan staat in de database' }).toBe(true);
    await page.evaluate(() => window.openLadderInstellingen('mp'));
    await expect(vink, 'opnieuw geopend: aan').toBeChecked();
    await vink.uncheck();
    await instellingenOpslaan(page);
    await expect.poll(async () => (await beheerDb.doc('ladders/mp').get()).data()?.config?.zonderPartijenOnderaan,
      { timeout: 15000, message: 'weer uit in de database' }).toBe(false);
  }));

  // v6.23.0 (Sierk, 30 dec 2026): in het balkje klein en grijs "telt mee voor
  // ladder"; de uitlegregel belooft geen plekken als de spelvorm niet meetelt.
  test('SPELVORM-LABEL: "telt mee voor ladder" in de balkjes, en geen plekken als hij niet meetelt', async ({ page }) => {
    test.setTimeout(120000);
    const ref = beheerDb.doc('ladders/mp'), oud = (await ref.get()).data().config || {};
    const mee = { amerikaantje: true, highlow: false, skins: false, stableford: true, nassau: false, sixes: true, wolf: false, bbb: true };
    const alles = Object.fromEntries(Object.keys(mee).map(k => [k, true]));
    try {
      await ref.update({ 'config.spelvormenZichtbaar': alles, 'config.spelvormenMee': mee });
      await inloggen(page, 'cees@MPladder.stb');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-partij-btn');
      await page.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      for (const [t, aan] of Object.entries({ matchplay: true, ...mee })) {
        const label = page.locator(`#speltype-${t}-label`);
        await expect(label).toBeVisible();
        const tekst = label.getByText('telt mee voor ladder', { exact: true });
        if (aan) await expect(tekst, `${t} telt mee`).toBeVisible(); else await expect(tekst, `${t} telt niet mee`).toBeHidden();
        await page.locator(`#speltype-${t}`).check();
        const hint = page.locator('#speltype-hint');
        if (t === 'matchplay') { await expect(hint).toBeHidden(); continue; }
        if (aan) { await expect(hint).toContainText(/plek|Winnaar \+/); await expect(hint).not.toContainText('telt niet mee'); }
        else { await expect(hint).toContainText('telt niet mee voor ladder'); await expect(hint).not.toContainText(/plek|Winnaar \+|\+1|−1/); }
      }
      // Past het op elke telefoon, in elke weergave? En is de tekst te lezen?
      for (const b of [320, 375, 390, 430]) for (const stijl of ['papier', 'matchcheck', 'club']) {
        await page.setViewportSize({ width: b, height: 850 });
        await page.locator('#speltype-stableford').check();
        const m = await page.evaluate((s) => {
          document.documentElement.setAttribute('data-theme', s);
          return [...document.querySelectorAll('#speltype-wrap label[id^="speltype-"]')].map(l => {
            const r = l.getBoundingClientRect(), k = [];
            const loop = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
            for (let n; (n = loop.nextNode());) { if (!n.data.trim()) continue; const g = document.createRange(); g.selectNodeContents(n); k.push(...g.getClientRects()); }
            const rondje = l.querySelector('input').getBoundingClientRect(); if (rondje.width) k.push(rondje);
            const over = k.some((a, i) => k.some((c, j) => j > i && a.right > c.left + 0.5 && c.right > a.left + 0.5 && a.bottom > c.top + 0.5 && c.bottom > a.top + 0.5));
            return { id: l.id, uit: k.some(a => a.right > r.right || a.left < r.left || a.bottom > r.bottom + 0.5 || a.top < r.top - 0.5), over };
          }).filter(x => x.uit || x.over);
        }, stijl);
        expect(m, `${b} ${stijl}: niets buiten het balkje of over elkaar`).toEqual([]);
        if (process.env.FOTOMAP) { await page.locator('#speltype-wrap').screenshot({ path: `${process.env.FOTOMAP}/speltype-${stijl}-${b}.png` }); }
      }
    } finally { await ref.update({ config: oud }); }
  });

  test('SPELVORM-SKINS: bonussen aanvinken, aantikken, en "aanpassen" onthoudt ze', async ({ browser }) => {
    test.setTimeout(240000);
    await beheerDb.doc('ladders/mp').set({ config: { spelvormenZichtbaar: { skins: true }, spelvormenMee: { skins: true } } }, { merge: true });
    const ctx = await browser.newContext();
    const cees = await ctx.newPage();
    let partijId = null;
    try {
      await inloggen(cees, 'cees');
      await expect(cees.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });
      await cees.click('#nav-partij-btn');
      await cees.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      await cees.selectOption('#baan-select', 'De Goyer');
      await cees.fill('#player-2', 'Nina');
      await cees.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' }).first().click();
      const antwoorden = ['Gijs Gast', '20'];
      const opDialoog = d => d.accept(antwoorden.shift());
      cees.on('dialog', opDialoog);
      await cees.click('#add-guest-btn');
      await expect(cees.locator('[id^="slot-"][data-speler-id^="gast_"]')).toHaveCount(1, { timeout: 10000 });
      cees.off('dialog', opDialoog);

      await expect(cees.locator('#bonus-wrap'), 'bonussen alleen bij Skins').toBeHidden();
      await cees.check('#speltype-skins');
      await expect(cees.locator('#bonus-wrap')).toBeVisible();
      await cees.check('#bonus-wrap input.bonus-aan[value="sandy"]');
      await cees.check('#bonus-wrap input.bonus-aan[value="birdie"]');
      await cees.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(cees.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });

      const partij = ((await beheerDb.doc('ladders/mp').get()).data()?.actievePartijen || []).find(p => p.speltype === 'skins');
      partijId = partij.partijId;
      expect(partij.bonussen, 'de keuze staat bij de partij').toEqual({ aan: ['sandy', 'birdie'], waarde: 'skin', doorschuiven: true });

      // Hole 1 (par 4): Cees 4 (par), Nina 3 (echte birdie), Gijs 5.
      const vakken = cees.locator('#scorecard-body tr:not(.spelvorm-extra)').nth(0).locator('input[type=number]');
      for (const [i, v] of [[0, 4], [1, 3], [2, 5]]) { await vakken.nth(i).fill(String(v)); await vakken.nth(i).blur(); }
      // Sandy voor Cees (par: telt) en Gijs (bogey: telt niet).
      await cees.locator('button[data-bonus="sandy"][data-hole="0"]', { hasText: 'Cees' }).click();
      await cees.locator('button[data-bonus="sandy"][data-hole="0"]', { hasText: 'Gijs' }).click();
      const cel = cees.locator('#scorecard-body tr:not(.spelvorm-extra)').nth(0).locator('td').last();
      await expect(cel, 'sandy Cees + birdie Nina, Gijs niets').toContainText('+1-1-0', { timeout: 10000 });
      const uids = partij.spelers.map(s => s.uid);
      await expect.poll(async () =>
        (await beheerDb.doc(`ladders/mp/partijen/${partijId}/scores/_b_sandy`).get()).data()?.holes?.['0'],
        { timeout: 15000, message: 'de sandy is opgeslagen' }).toBe(`${uids[0]},${uids[2]}`);

      // "Aanpassen" onthoudt Skins en de bonussen.
      await cees.click('#ronde-instellingen-btn');
      await expect(cees.locator('#page-partij')).toHaveClass(/active/, { timeout: 10000 });
      await expect(cees.locator('#speltype-skins')).toBeChecked();
      await expect(cees.locator('#bonus-wrap input.bonus-aan[value="sandy"]')).toBeChecked();
      await expect(cees.locator('#bonus-wrap input.bonus-aan[value="birdie"]')).toBeChecked();
      await expect(cees.locator('#bonus-wrap input.bonus-aan[value="chippie"]')).not.toBeChecked();
    } finally {
      // De partij weer weg, zodat Cees en Nina vrij zijn voor de volgende proef.
      if (partijId) {
        const lad = (await beheerDb.doc('ladders/mp').get()).data() || {};
        await beheerDb.doc('ladders/mp').update({
          actievePartijen: (lad.actievePartijen || []).filter(p => p.partijId !== partijId) });
      }
      await ctx.close();
    }
  });

  test('SPELVORM-WOLF: de wolf kiest per hole, punten tellen, de ladder schuift', async ({ browser }) => {
    test.setTimeout(240000);
    // Los te draaien: Wolf zichtbaar en meetellend, wat de vorige proef ook doet.
    await beheerDb.doc('ladders/mp').set({ config: { spelvormenZichtbaar: { wolf: true }, spelvormenMee: { wolf: true } } }, { merge: true });
    const ctx = await browser.newContext();
    const cees = await ctx.newPage();
    try {
      await inloggen(cees, 'cees');
      await expect(cees.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });
      await cees.click('#nav-partij-btn');
      await cees.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      await cees.selectOption('#baan-select', 'De Goyer');
      await cees.fill('#player-2', 'Nina');
      await cees.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' }).first().click();
      const antwoorden = ['Gijs Gast', '20', 'Gert Gast', '24'];
      const opDialoog = d => d.accept(antwoorden.shift());
      cees.on('dialog', opDialoog);
      await cees.click('#add-guest-btn');
      await expect(cees.locator('[id^="slot-"][data-speler-id^="gast_"]')).toHaveCount(1, { timeout: 10000 });
      await cees.click('#add-guest-btn');
      await expect(cees.locator('[id^="slot-"][data-speler-id^="gast_"]')).toHaveCount(2, { timeout: 10000 });
      cees.off('dialog', opDialoog);
      await cees.check('#speltype-wolf');
      await expect(cees.locator('#speltype-hint')).toContainText('Exact 4 spelers');
      await cees.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(cees.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });

      const invullen = async (hole, waarden) => {
        const vakken = cees.locator('#scorecard-body tr:not(.spelvorm-extra)').nth(hole).locator('input[type=number]');
        for (let i = 0; i < waarden.length; i++) { await vakken.nth(i).fill(String(waarden[i])); await vakken.nth(i).blur(); }
      };
      const kies = async (hole, tekst) => {
        const sel = cees.locator(`select[data-extra="_wolf"][data-hole="${hole}"]`);
        const waarde = await sel.evaluate((el, t) =>
          [...el.options].find(o => o.textContent.includes(t))?.value, tekst);
        await sel.selectOption(waarde);
      };
      const punten = hole => cees.locator('#scorecard-body tr:not(.spelvorm-extra)').nth(hole).locator('td').last();

      // Hole 1: Cees is wolf, kiest Nina. Beste bal 4 tegen 5 → 2 punten elk.
      await expect(cees.locator('#scorecard-body tr.spelvorm-extra').first(), 'de wolf van hole 1 is Cees')
        .toContainText('Cees');
      await invullen(0, [4, 5, 5, 6]);
      await expect(punten(0), 'zonder keuze nog geen punten').toHaveText('kies');
      await kies(0, 'Nina');
      await expect(punten(0)).toHaveText('2-2-0-0', { timeout: 10000 });
      // v5.51.1: het menu is breed genoeg voor "met Nina" (was 110 px).
      // v6.15.3: wachten tot het menu er staat. Na de keuze tekent de kaart
      // zich opnieuw; één meting pakte soms het menu dat net vervangen werd
      // (breedte 0). Gemeten 8 dec 2026: zo 3 van 3 groen, eerst 0 van 3.
      await expect.poll(() => cees.locator('select[data-extra="_wolf"][data-hole="0"]').evaluate(el => el.offsetWidth),
        { timeout: 10000, message: 'het wolf-menu vult de regel' }).toBeGreaterThan(150);
      // v5.51.1: hole 3 (wolf Gijs) heeft nog geen keuze, maar wel scores — dan
      // hoort er "kies" te staan, geen punten (was: telde als partner Cees).
      await invullen(2, [3, 4, 4, 3]);
      await expect(punten(2), 'niets gekozen telt niet').toHaveText('kies', { timeout: 10000 });
      // Hole 2: Nina is wolf en speelt alleen: 3 tegen 4 → 4 punten.
      await invullen(1, [5, 3, 4, 4]);
      await kies(1, 'alleen');
      await expect(punten(1)).toHaveText('0-4-0-0', { timeout: 10000 });

      // De keuze staat in de database, bij de scores van deze partij.
      const partij = ((await beheerDb.doc('ladders/mp').get()).data()?.actievePartijen || [])
        .find(p => p.speltype === 'wolf');
      expect(partij, 'de partij loopt').toBeTruthy();
      const nina = partij.spelers.find(s => s.naam === 'Nina Nieuw');
      await expect.poll(async () =>
        (await beheerDb.doc(`ladders/mp/partijen/${partij.partijId}/scores/_wolf`).get()).data()?.holes,
        { timeout: 15000, message: 'de keuzes van de wolf zijn opgeslagen' })
        .toEqual(expect.objectContaining({ 0: nina.uid, 1: 'alleen' }));

      // Afsluiten: Nina 6, Cees 2, gasten 0 → Nina 1e, Cees 2e.
      await cees.click('#ronde-afsluiten-btn');
      await expect(cees.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await expect(cees.locator('#spelvorm-keuze')).toContainText('Winnaar +2');
      // v6.1.5: op uid, niet op naam. De proef SPELERS-QR laat een tweede
      // spelersdocument "Nina Nieuw" achter (rondespeler_…, zonder stand).
      // Zoeken op naam pakte docs[0], en welke dat is hangt af van de
      // willekeurige uid: begon die met een letter ná de 'r', dan kwam de
      // QR-kopie eerst en faalde deze proef (GitHub, 15 oktober 2026).
      const voor = async uid =>
        (await beheerDb.doc(`ladders/mp/standen/${uid}`).get()).data() || {};
      const ninaVoor = await voor(nina.uid);
      await cees.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect.poll(async () => ((await beheerDb.doc('ladders/mp').get()).data()?.actievePartijen || [])
        .some(p => p.partijId === partij.partijId), { timeout: 20000, message: 'de partij is afgerond' }).toBe(false);
      const ninaNa = await voor(nina.uid);
      expect(ninaNa.gewonnen, 'Nina boekt een winst').toBe((ninaVoor.gewonnen || 0) + 1);
      expect(ninaNa.rank, 'en staat hoger dan voorheen').toBeLessThan(ninaVoor.rank);
      // v6.5.7 kreeg een spelvorm een snapshot "Vóór partij"; v6.16.0 niet
      // meer (de stand ervóór staat in het stempel en het logboek).
      expect((await beheerDb.collection('snapshots').where('partijId', '==', partij.partijId).get()).size,
        'v6.16.0: geen snapshot bij de Wolf-partij').toBe(0);
    } finally {
      await ctx.close();
    }
  });

  // ============================================================
  //  v6.5.6/v6.5.7 — SNAPSHOT BIJ EEN PARTIJ, OOK BIJ EEN GEWONE SPELER
  // ------------------------------------------------------------
  //  In de reservekopie van 29 nov 2026 had ongeveer 35 van de 87 MP-partijen
  //  geen snapshot: bevestigde een gewone speler, dan weigerde de server
  //  (maakLadderSnapshot, alleen coördinator) en struikelde de terugvalweg in
  //  de app. Sinds v6.5.7 legt verwerkPartijUitslag de stand VÓÓR de partij
  //  vast; de app maakt er geen bij. Cees is een gewone speler.
  // ============================================================
  test('STEMPEL BIJ PARTIJ: gewone speler sluit matchplay af, geen snapshot, de stand ervóór in het stempel', async ({ browser }) => {
    test.setTimeout(180000);
    const ctx = await browser.newContext();
    const cees = await ctx.newPage();
    const begin = Date.now();
    try {
      await inloggen(cees, 'cees');
      await expect(cees.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });
      await cees.click('#nav-partij-btn');
      await cees.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      await cees.selectOption('#baan-select', 'De Goyer');
      await cees.fill('#player-2', 'Nina');
      await cees.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' }).first().click();
      await expect(cees.locator('#slot-2')).toHaveAttribute('data-speler-id', /\S/);
      await cees.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(cees.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });

      const partij = ((await beheerDb.doc('ladders/mp').get()).data()?.actievePartijen || [])
        .find(p => (p.spelers || []).some(x => x.naam === 'Cees Speler') && (p.spelers || []).some(x => x.naam === 'Nina Nieuw')
          && (p.speltype || 'matchplay') === 'matchplay');
      expect(partij, 'de matchplay-partij loopt').toBeTruthy();

      const standVoor = async () => Object.fromEntries((await beheerDb.collection('ladders/mp/standen').get())
        .docs.map(d => [d.id, `${d.data().rank}:${d.data().partijen || 0}`]));
      const voorDePartij = await standVoor();
      await cees.click('#ronde-afsluiten-btn');
      await expect(cees.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await cees.click('#win-0-A');
      await cees.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect.poll(async () => ((await beheerDb.doc('ladders/mp').get()).data()?.actievePartijen || [])
        .some(p => p.partijId === partij.partijId), { timeout: 20000, message: 'de partij is afgerond' }).toBe(false);

      // v6.16.0 (route stap 3b): geen snapshot meer. De stand van VÓÓR de
      // partij staat in het stempel (voorStanden) — daar haalt Seizoen
      // doorrekenen hem vandaan.
      await expect.poll(async () => (await beheerDb.doc(`ladders/mp/verwerkt/${partij.partijId}`).get()).exists,
        { timeout: 15000, message: 'het stempel van de partij' }).toBe(true);
      const st = (await beheerDb.doc(`ladders/mp/verwerkt/${partij.partijId}`).get()).data() || {};
      const inStempel = Object.fromEntries(Object.entries(st.voorStanden || {}).map(([uid, x]) => [uid, `${x.rank}:${x.partijen || 0}`]));
      for (const [uid, waarde] of Object.entries(inStempel)) {
        expect(waarde, 'het stempel draagt de stand van vlak vóór de partij').toBe(voorDePartij[uid]);
      }
      await cees.waitForTimeout(3000);
      const sindsBegin = (await beheerDb.collection('snapshots').where('ladderId', '==', 'mp').get()).docs
        .map(d => d.data()).filter(d => (d.timestamp || 0) >= begin);
      expect(sindsBegin.map(d => d.label), 'v6.16.0: geen snapshot sinds het begin van deze proef').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  // ============================================================
  //  v6.7.0 (route stap 1b) — DE PARTIJ ALS ÉÉN BLAD, VIA DE SERVER
  // ------------------------------------------------------------
  //  Met echte klikken: een speler start, annuleert, start opnieuw en sluit
  //  af; de coördinator draait terug. Na elke stap: het partijblad (bewaard,
  //  met status), de lopende lijst, de uitslagenlijst, de scorekaart en het
  //  logboek — allemaal door de server geschreven.
  // ============================================================
  test('PARTIJBLAD: starten, annuleren, afsluiten en Corrigeren — blad, lijsten en logboek', async ({ browser }) => {
    test.setTimeout(240000);
    const ctx = await browser.newContext();
    const cees = await ctx.newPage();
    cees.on('dialog', d => d.accept());
    const ctxC = await browser.newContext();
    const coord = await ctxC.newPage();
    coord.on('dialog', d => d.accept());
    const blad = async id => (await beheerDb.doc(`ladders/mp/partijen/${id}`).get()).data() || null;
    const ladder = async () => (await beheerDb.doc('ladders/mp').get()).data() || {};
    const log = async id => (await beheerDb.collection('ladders/mp/gebeurtenissen').where('partijId', '==', id).get())
      .docs.map(d => d.data()).sort((a, b) => a.nr - b.nr).map(x => x.soort);
    const start = async () => {
      await cees.click('#nav-partij-btn');
      await cees.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      await cees.selectOption('#baan-select', 'De Goyer');
      await cees.fill('#player-2', 'Nina');
      await cees.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' }).first().click();
      await expect(cees.locator('#slot-2')).toHaveAttribute('data-speler-id', /\S/);
      await cees.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(cees.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
      let id = null;
      await expect.poll(async () => {
        const p = ((await ladder()).actievePartijen || []).find(x => (x.spelers || []).some(y => y.naam === 'Cees Speler')
          && (x.spelers || []).some(y => y.naam === 'Nina Nieuw'));
        id = p?.partijId || null;
        return !!id;
      }, { timeout: 20000, message: 'de partij staat in de lopende lijst' }).toBe(true);
      return id;
    };
    try {
      await inloggen(cees, 'cees');
      await expect(cees.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });

      // ── 1. Starten: het blad loopt, door de server gemaakt ──
      const p1 = await start();
      const b1 = await blad(p1);
      expect([b1?.status, (b1?.spelerUids || []).length, !!b1?.gestartDoor], 'blad actief, met spelers en wie startte')
        .toEqual(['actief', 2, true]);

      // ── 2. Annuleren: blad bewaard als geannuleerd, uit de lopende lijst ──
      await cees.click('#ronde-afsluiten-btn');
      await expect(cees.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await cees.click('#modal-uitslag button:has-text("Partij annuleren")');
      await expect.poll(async () => (await blad(p1))?.status, { timeout: 20000, message: 'geannuleerd' }).toBe('geannuleerd');
      expect(((await ladder()).actievePartijen || []).some(x => x.partijId === p1), 'uit de lopende lijst').toBe(false);
      expect(await log(p1), 'annuleren verandert de stand niet: geen regel in het logboek').toEqual([]);

      // ── 3. Opnieuw starten, één score, en afsluiten: alles in één keer ──
      const p2 = await start();
      const eersteScore = cees.locator('#scorecard-body input[type=number]').first();
      await eersteScore.fill('4');
      await eersteScore.blur();
      await expect.poll(async () => (await beheerDb.collection(`ladders/mp/partijen/${p2}/scores`).get()).docs
        .some(d => Object.values(d.data().holes || {}).includes(4)), { timeout: 15000, message: 'de score staat op het scoreblad' }).toBe(true);
      expect(((await ladder()).actievePartijen || []).find(x => x.partijId === p2)?.scores?.[b1?.spelerUids?.[0]]?.[0] ?? null,
        'de lopende lijst krijgt geen scores meer van de app').toBe(null);
      // De coördinator ziet de voortgang toch (de app leest de scorebladen).
      await inloggen(coord, 'coord');
      await expect(coord.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });
      await coord.click('#nav-uitslagen-btn');
      await expect(coord.locator('#actieve-partijen-list'), 'voortgang op het tabblad Uitslag').toContainText('hole 1/', { timeout: 20000 });
      await cees.click('#ronde-afsluiten-btn');
      await expect(cees.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await cees.click('#win-0-A');
      await cees.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect.poll(async () => (await blad(p2))?.status, { timeout: 20000, message: 'afgerond' }).toBe('afgerond');
      const b2 = await blad(p2);
      expect((b2?.uitslag?.matchupUids || []).length, 'de uitslag staat op het blad').toBe(1);
      const l2 = await ladder();
      expect((l2.uitslagen || []).filter(u => u.partijId === p2).length, 'één uitslag in de lijst').toBe(1);
      expect((l2.actievePartijen || []).some(x => x.partijId === p2), 'uit de lopende lijst').toBe(false);
      expect((await beheerDb.doc(`uitslagen/${p2}`).get()).data()?.type, 'de scorekaart (door de server)').toBe('partij');
      expect(await log(p2), 'één regel in het logboek').toEqual(['partij']);

      // ── 4. v6.16.0: de coördinator ziet "Corrigeren" (geen Terugdraaien);
      //    dat opent Seizoen doorrekenen. Het hele corrigeren: proef CORRIGEREN. ──
      await coord.click('#nav-ladder-btn').catch(() => {});
      await coord.click('#nav-uitslagen-btn');
      await expect(coord.locator(`button[onclick*="${p2}"]:has-text("Corrigeren")`)).toBeVisible({ timeout: 20000 });
      await expect(coord.locator('#uitslagen-list button:has-text("Terugdraaien")'), 'geen Terugdraaien meer').toHaveCount(0);
      await coord.locator(`button[onclick*="${p2}"]:has-text("Corrigeren")`).click();
      await expect(coord.locator('#modal-seizoen-doorrekenen')).toHaveClass(/open/, { timeout: 15000 });
      expect(await log(p2), 'Corrigeren openen verandert niets').toEqual(['partij']);
    } finally {
      await ctx.close();
      await ctxC.close();
    }
  });

  // ============================================================
  //  v6.8.0 (route stap 2a) — BEHEER: LEDEN EN INTEGRITEIT VIA DE SERVER
  // ------------------------------------------------------------
  //  Met echte klikken, op een eigen proefladder: de coördinator vinkt in
  //  Beheer › Spelers iemand aan en iemand uit, en herstelt daarna de
  //  integriteit. Na elke stap: de ledenlijst, de standen en het logboek.
  // ============================================================
  test('BEHEER-LEDEN: aanvinken, uitvinken, en narekenen meldt een plek zonder lid — via de server, met logboek', async ({ page }) => {
    test.setTimeout(180000);
    page.on('dialog', d => d.accept());
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const anna = await uidVan('Anna Speler'), bram = await uidVan('Bram Speler'), cees = await uidVan('Cees Speler');
    const L = 'ledenproef';
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Ledenproef', spelerIds: [anna, bram], uitslagen: [], actievePartijen: [],
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    await beheerDb.doc(`ladders/${L}/standen/${anna}`).set({ rank: 1, partijen: 3, gewonnen: 2 });
    await beheerDb.doc(`ladders/${L}/standen/${bram}`).set({ rank: 2, partijen: 3, gewonnen: 1 });
    const blad = async () => (await beheerDb.doc(`ladders/${L}`).get()).data() || {};
    const stand = async () => Object.fromEntries((await beheerDb.collection(`ladders/${L}/standen`).get()).docs.map(d => [d.id, d.data().rank]));
    const log = async () => (await beheerDb.collection(`ladders/${L}/gebeurtenissen`).get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr).map(x => x.soort);
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-admin-btn');
      await page.click('#admin-sectie-ladders .card-header');
      const rij = page.locator('#admin-ladders-list .admin-row', { hasText: 'Ledenproef' });
      await expect(rij).toBeVisible({ timeout: 20000 });
      await rij.locator('button:has-text("Beheren")').click();
      await page.click('#ladder-beheren-knoppen button:has-text("Spelers")');
      await expect(page.locator('#modal-ladder-spelers')).toHaveClass(/open/, { timeout: 15000 });
      await page.locator(`#ladder-spelers-lijst input[type=checkbox][value="${cees}"]`).check();
      await page.locator(`#ladder-spelers-lijst input[type=checkbox][value="${bram}"]`).uncheck();
      await page.click('#modal-ladder-spelers button:has-text("Opslaan")');
      await expect.poll(async () => (await blad()).spelerIds?.slice().sort(), { timeout: 20000, message: 'leden: Anna en Cees' })
        .toEqual([anna, cees].sort());
      expect(await stand(), 'Bram weg, Cees onderaan, 1..2').toEqual({ [anna]: 1, [cees]: 2 });
      expect(await log(), 'één regel "leden" in het logboek').toEqual(['leden']);

      // v6.16.0: de kaart Ladder-integriteit is weg; het narekenen meldt een
      // plek zonder lid en een lid zonder plek.
      await expect(page.locator('#admin-sectie-integriteit'), 'geen kaart Ladder-integriteit').toHaveCount(0);
      await beheerDb.doc(`ladders/${L}/standen/${bram}`).set({ rank: 1, partijen: 0, gewonnen: 0 });
      await beheerDb.doc(`ladders/${L}/standen/${cees}`).delete();
      await page.click('#admin-sectie-narekenen .card-header');
      await page.click('#admin-sectie-narekenen button:has-text("Nu narekenen")');
      const regel = page.locator('#narekenen-resultaat div', { hasText: 'Ledenproef' });
      await expect(regel).toContainText('Bram Speler heeft een plek maar is geen lid', { timeout: 30000 });
      await expect(regel).toContainText('Cees Speler is lid maar heeft geen plek');
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });

  // v6.22.3: Opslaan stuurde tot 6.22.2 de punten van ALLE spelers opnieuw.
  test('BEHEER-LEDEN PUNTEN: alleen gewijzigde punten worden opgeslagen, een nieuwe speler staat onderaan', async ({ page }) => alsBeheerder(async () => {
    test.setTimeout(180000);
    page.on('dialog', d => d.accept());
    const doc = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0];
    const anna = (await doc('Anna Speler')).id, bram = (await doc('Bram Speler')).id, cees = (await doc('Cees Speler')).id;
    const beheerders = (await beheerDb.collection('spelers').where('rol', '==', 'beheerder').get()).docs;
    const L = 'puntenproef';
    for (const b of beheerders) await b.ref.update({ puntenBeheerder: true });
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Puntenproef', spelerIds: [anna, bram], uitslagen: [], actievePartijen: [], standVersie: 0,
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    for (const [i, u] of [anna, bram].entries()) {
      await beheerDb.doc(`ladders/${L}/standen/${u}`).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
      // Punten van een oude, lagere plek (zoals na het verwijderen van spelers).
      await beheerDb.doc(`ladders/${L}/punten/${u}`).set({ score: 999000 - i * 100, basisScore: 999000 - i * 100, activiteitVerschuiving: 0 });
    }
    const stand = async () => Object.fromEntries((await beheerDb.collection(`ladders/${L}/standen`).get()).docs.map(d => [d.id, d.data().rank]));
    const log = async () => (await beheerDb.collection(`ladders/${L}/gebeurtenissen`).get()).docs.map(d => d.data()).sort((a, b) => a.nr - b.nr).map(x => x.soort);
    const open = async () => {
      await page.locator('#admin-ladders-list .admin-row', { hasText: 'Puntenproef' }).locator('button:has-text("Beheren")').click();
      await page.click('#ladder-beheren-knoppen button:has-text("Spelers")');
      await expect(page.locator('#modal-ladder-spelers')).toHaveClass(/open/, { timeout: 15000 });
    };
    const opslaan = async () => {
      await page.click('#modal-ladder-spelers button:has-text("Opslaan")');
      await expect(page.locator('#modal-ladder-spelers')).not.toHaveClass(/open/, { timeout: 20000 });
    };
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-admin-btn');
      await page.click('#admin-sectie-ladders .card-header');
      await expect(page.locator('#admin-ladders-list .admin-row', { hasText: 'Puntenproef' })).toBeVisible({ timeout: 20000 });
      await open();
      await expect(page.locator(`input[data-punten-uid="${anna}"]`), 'de punten staan in beeld').toHaveValue('999000');
      await page.locator(`#ladder-spelers-lijst input[type=checkbox][value="${cees}"]`).check();
      await opslaan();
      expect(await log(), 'alleen een regel "leden", geen punten').toEqual(['leden']);
      expect(await stand(), 'Cees onderaan').toEqual({ [anna]: 1, [bram]: 2, [cees]: 3 });
      await open();
      await expect(page.locator(`input[data-punten-uid="${anna}"]`), 'de punten zijn opnieuw genummerd').toHaveValue('1000000');
      await page.fill(`input[data-punten-uid="${cees}"]`, '1000100');
      await expect(page.locator(`#punten-positie-${cees}`)).toHaveText('#1');
      await opslaan();
      expect(await log(), 'precies één puntenregel, van Cees').toEqual(['leden', 'punten']);
      expect(await stand()).toEqual({ [cees]: 1, [anna]: 2, [bram]: 3 });
    } finally {
      for (const b of beheerders) await b.ref.set(b.data());
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  }));

  // ============================================================
  //  v6.9.0 (route stap 2b) — NAREKENEN IN BEHEER
  // ------------------------------------------------------------
  //  Op een eigen proefladder: de coördinator vinkt iemand aan (dat geeft een
  //  logboekregel met de stand), tikt op "Nu narekenen" en ziet "geen
  //  verschil". Daarna verandert de stand buiten het logboek om: dan "1
  //  verschil" en een melding bovenaan Beheer.
  // ============================================================
  test('NAREKENEN: Beheer toont "geen verschil", en een verschil als de stand buiten het logboek verandert', async ({ page }) => {
    test.setTimeout(180000);
    page.on('dialog', d => d.accept());
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const anna = await uidVan('Anna Speler'), bram = await uidVan('Bram Speler'), cees = await uidVan('Cees Speler');
    const L = 'narekenproef';
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Narekenproef', spelerIds: [anna, bram], uitslagen: [], actievePartijen: [],
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    await beheerDb.doc(`ladders/${L}/standen/${anna}`).set({ rank: 1, partijen: 0, gewonnen: 0 });
    await beheerDb.doc(`ladders/${L}/standen/${bram}`).set({ rank: 2, partijen: 0, gewonnen: 0 });
    const regel = page.locator('#narekenen-resultaat div', { hasText: 'Narekenproef' });
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-admin-btn');
      await page.click('#admin-sectie-ladders .card-header');
      const rij = page.locator('#admin-ladders-list .admin-row', { hasText: 'Narekenproef' });
      await expect(rij).toBeVisible({ timeout: 20000 });
      await rij.locator('button:has-text("Beheren")').click();
      await page.click('#ladder-beheren-knoppen button:has-text("Spelers")');
      await expect(page.locator('#modal-ladder-spelers')).toHaveClass(/open/, { timeout: 15000 });
      await page.locator(`#ladder-spelers-lijst input[type=checkbox][value="${cees}"]`).check();
      await page.click('#modal-ladder-spelers button:has-text("Opslaan")');
      await expect.poll(async () => ((await beheerDb.doc(`ladders/${L}`).get()).data()?.spelerIds || []).length, { timeout: 20000 }).toBe(3);

      await page.click('#admin-sectie-narekenen .card-header');
      await page.click('#admin-sectie-narekenen button:has-text("Nu narekenen")');
      await expect(regel, 'de proefladder: geen verschil').toContainText('geen verschil', { timeout: 30000 });
      await expect(page.locator('#narekenen-melding')).toBeHidden();

      // Buiten het logboek om: Bram op plek 1.
      await beheerDb.doc(`ladders/${L}/standen/${bram}`).update({ rank: 1 });
      await beheerDb.doc(`ladders/${L}/standen/${anna}`).update({ rank: 2 });
      await page.click('#admin-sectie-narekenen button:has-text("Nu narekenen")');
      await expect(regel, 'nu wel een verschil').toContainText('2 verschillen', { timeout: 30000 });
      await expect(regel).toContainText('Bram Speler');
      await expect(page.locator('#narekenen-melding'), 'en een melding bovenaan Beheer').toContainText('Narekenproef');
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });

  // ============================================================
  //  v6.11.0 (route stap 3a) — SEIZOEN DOORREKENEN, MET ECHTE KLIKKEN
  // ------------------------------------------------------------
  //  Een eigen proefladder met een beginstand in het logboek en twee
  //  uitslagen. De beheerder laat de tweede niet meetellen, ziet eerst "Bij
  //  bevestigen" en pas na Bevestigen verandert de stand.
  // ============================================================
  test('SEIZOEN DOORREKENEN: beginstand goedkeuren, een uitslag niet laten meetellen, eerst Bij bevestigen', async ({ page }) => alsBeheerder(async () => {
    test.setTimeout(180000);
    page.on('dialog', d => d.accept());
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const anna = await uidVan('Anna Speler'), bram = await uidVan('Bram Speler'), cees = await uidVan('Cees Speler');
    const L = 'doorrekenproef';
    const start = Date.now() - 3600000;
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Doorrekenproef', spelerIds: [anna, bram, cees], actievePartijen: [], standVersie: 1,
      seizoen: { naam: 'Proef', start },
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, inactiviteitAan: false, frequentieBonusAan: false, diversiteitsBonusAan: false, zonderPartijenOnderaan: false },
      uitslagen: [
        { partijId: 'pb', scoreTs: start + 2000, datum: '7-12-2026', spelers: ['Cees Speler', 'Anna Speler'], spelerUids: [cees, anna],
          matchups: [{ a: 'Cees Speler', b: 'Anna Speler', winnaar: 'Cees Speler' }], matchupUids: [{ a: cees, b: anna, winnaar: cees }] },
        { partijId: 'pa', scoreTs: start + 1000, datum: '7-12-2026', spelers: ['Bram Speler', 'Anna Speler'], spelerUids: [bram, anna],
          matchups: [{ a: 'Bram Speler', b: 'Anna Speler', winnaar: 'Bram Speler' }], matchupUids: [{ a: bram, b: anna, winnaar: bram }] },
      ] });
    await beheerDb.doc(`ladders/${L}/gebeurtenissen/g1`).set({ nr: 1, op: start, soort: 'seizoen',
      stand: [{ uid: anna, rank: 1, partijen: 0, gewonnen: 0 }, { uid: bram, rank: 2, partijen: 0, gewonnen: 0 }, { uid: cees, rank: 3, partijen: 0, gewonnen: 0 }] });
    for (const [uid, r] of [[anna, 1], [bram, 2], [cees, 3]]) await beheerDb.doc(`ladders/${L}/standen/${uid}`).set({ rank: r, partijen: 0, gewonnen: 0 });
    const stand = async () => Object.fromEntries((await beheerDb.collection(`ladders/${L}/standen`).get()).docs.map(d => [d.id, d.data().rank]));
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-admin-btn');
      await page.click('#admin-sectie-ladders .card-header');
      const rij = page.locator('#admin-ladders-list .admin-row', { hasText: 'Doorrekenproef' });
      await expect(rij).toBeVisible({ timeout: 20000 });
      await rij.locator('button:has-text("Beheren")').click();
      await page.click('#ladder-beheren-knoppen button:has-text("Seizoen doorrekenen")');
      await expect(page.locator('#modal-seizoen-doorrekenen')).toHaveClass(/open/, { timeout: 15000 });
      await expect(page.locator('#sd-inhoud')).toContainText('Gevonden in: logboek (nieuw seizoen)', { timeout: 20000 });
      await expect(page.locator('#sd-knop'), 'zonder "beginstand klopt" kan het niet').toBeDisabled();
      await page.check('#sd-begin-klopt');
      await page.locator('[data-sd-telt="1"]').uncheck();   // de tweede (Cees–Anna) telt niet mee
      await page.click('#sd-knop');
      await expect(page.locator('#sd-gevolg')).toContainText('Bij bevestigen', { timeout: 20000 });
      expect(await stand(), 'het voorbeeld verandert niets').toEqual({ [anna]: 1, [bram]: 2, [cees]: 3 });
      await expect(page.locator('#sd-knop')).toHaveText('Bevestigen');
      await page.click('#sd-knop');
      await expect(page.locator('#modal-seizoen-doorrekenen')).not.toHaveClass(/open/, { timeout: 20000 });
      expect(await stand(), 'alleen Bram–Anna telt: Bram 1, Cees 2, Anna 3').toEqual({ [bram]: 1, [cees]: 2, [anna]: 3 });
      const lijst = (await beheerDb.doc(`ladders/${L}`).get()).data()?.uitslagen || [];
      expect(lijst.find(u => u.partijId === 'pb')?.teltMee, 'Cees–Anna staat op "telt niet mee"').toBe(false);
      expect((await beheerDb.collection(`ladders/${L}/gebeurtenissen`).where('soort', '==', 'doorgerekend').get()).size).toBe(1);
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
      const sn = await beheerDb.collection('snapshots').where('ladderId', '==', L).get();
      for (const d of sn.docs) await d.ref.delete();
    }
  }));

  // ============================================================
  //  v6.16.0 (route stap 3b) — ÉÉN PLEK OM TE CORRIGEREN
  // ------------------------------------------------------------
  //  Sierk, 9 dec 2026: "3 plekken om de ladder te herstellen … Hoeveel is
  //  dubbel". Ladder herstellen (snapshots) en Ladder-integriteit zijn weg uit
  //  Beheer; Data backup alleen voor de beheerder; Seizoen doorrekenen ook
  //  voor de coördinator.
  // ============================================================
  test('HERSTELPLEKKEN: Beheer zonder snapshots en integriteit, Seizoen doorrekenen ook voor de coördinator', async ({ page }) => {
    test.setTimeout(120000);
    await inloggen(page, 'coord');
    await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
    await page.click('#nav-admin-btn');
    await expect(page.locator('#page-admin h2:has-text("Ladder herstellen")'), 'geen kaart Ladder herstellen').toHaveCount(0);
    await expect(page.locator('#admin-sectie-integriteit'), 'geen kaart Ladder-integriteit').toHaveCount(0);
    await expect(page.locator('#modal-snapshots'), 'geen snapshotvenster').toHaveCount(0);
    await expect(page.locator('#admin-sectie-backup'), 'Data backup niet voor de coördinator').toBeHidden();
    await expect(page.locator('#admin-sectie-narekenen')).toBeVisible();
    await page.click('#admin-sectie-ladders .card-header');
    const rij = page.locator('#admin-ladders-list .admin-row').first();
    await expect(rij).toBeVisible({ timeout: 20000 });
    await rij.locator('button:has-text("Beheren")').click();
    await expect(page.locator('#ladder-beheren-knoppen button'), 'coördinator: Spelers en Seizoen doorrekenen')
      .toHaveText(['Spelers', 'Seizoen doorrekenen']);
    await page.click('#modal-ladder-beheren .btn-ghost:has-text("Sluiten")').catch(() => {});
  });

  test('HERSTELPLEKKEN: de beheerder ziet Data backup en de volle Beheren-knoppen', async ({ page }) => alsBeheerder(async () => {
    test.setTimeout(120000);
    await inloggen(page, 'coord');
    await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
    await page.click('#nav-admin-btn');
    await expect(page.locator('#admin-sectie-backup'), 'Data backup voor de beheerder').toBeVisible();
    await page.click('#admin-sectie-ladders .card-header');
    const rij = page.locator('#admin-ladders-list .admin-row', { hasText: 'MP' }).first();
    await expect(rij).toBeVisible({ timeout: 20000 });
    await rij.locator('button:has-text("Beheren")').click();
    await expect(page.locator('#ladder-beheren-knoppen button')).toHaveText(['Spelers', 'Instellingen', 'Nieuw seizoen', 'Seizoen doorrekenen']);
  }));

  // ============================================================
  //  v6.16.0 — CORRIGEREN VANUIT DE UITSLAG, MET ECHTE KLIKKEN
  // ------------------------------------------------------------
  //  Een coördinator (géén beheerder) tikt bij een uitslag op Corrigeren. Het
  //  venster Seizoen doorrekenen gaat open met die partij gemarkeerd; het
  //  toernooi in het seizoen staat erin met "telt mee". Hij vinkt het toernooi
  //  uit, ziet eerst "Bij bevestigen", en pas Bevestigen verandert de stand.
  // ============================================================
  test('CORRIGEREN: bij de uitslag, partij gemarkeerd, toernooi uitvinken, eerst Bij bevestigen', async ({ page }) => {
    test.setTimeout(180000);
    page.on('dialog', d => d.accept());
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const anna = await uidVan('Anna Speler'), bram = await uidVan('Bram Speler'), cees = await uidVan('Cees Speler');
    const L = 'corrigeerproef';
    const start = Date.now() - 3600000;
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Corrigeerproef', spelerIds: [anna, bram, cees], actievePartijen: [], standVersie: 2,
      seizoen: { naam: 'Proef', start },
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, inactiviteitAan: false, frequentieBonusAan: false, diversiteitsBonusAan: false, zonderPartijenOnderaan: false },
      uitslagen: [
        { partijId: 'pc_b', scoreTs: start + 3000, datum: '9-12-2026', baan: 'Proefbaan', spelers: ['Cees Speler', 'Bram Speler'], spelerUids: [cees, bram],
          matchups: [{ a: 'Cees Speler', b: 'Bram Speler', winnaar: 'Cees Speler' }], matchupUids: [{ a: cees, b: bram, winnaar: cees }] },
        { partijId: 'pc_a', scoreTs: start + 1000, datum: '9-12-2026', baan: 'Proefbaan', spelers: ['Bram Speler', 'Anna Speler'], spelerUids: [bram, anna],
          matchups: [{ a: 'Bram Speler', b: 'Anna Speler', winnaar: 'Bram Speler' }], matchupUids: [{ a: bram, b: anna, winnaar: bram }] },
      ] });
    await beheerDb.doc(`ladders/${L}/gebeurtenissen/g1`).set({ nr: 1, op: start, soort: 'seizoen',
      stand: [{ uid: anna, rank: 1, partijen: 0, gewonnen: 0 }, { uid: bram, rank: 2, partijen: 0, gewonnen: 0 }, { uid: cees, rank: 3, partijen: 0, gewonnen: 0 }] });
    await beheerDb.doc(`ladders/${L}/gebeurtenissen/g2`).set({ nr: 2, op: start + 2000, soort: 'toernooi', toernooiNaam: 'Proefcup',
      deelnemers: [{ uid: anna, pt: 2, w: 2 }], leden: [anna, bram, cees], regels: { zonderPartijenOnderaan: false } });
    for (const [uid, r] of [[anna, 1], [bram, 2], [cees, 3]]) await beheerDb.doc(`ladders/${L}/standen/${uid}`).set({ rank: r, partijen: 0, gewonnen: 0 });
    const stand = async () => Object.fromEntries((await beheerDb.collection(`ladders/${L}/standen`).get()).docs.map(d => [d.id, d.data().rank]));
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-uitslagen-btn');
      const knop = page.locator('button[onclick*="pc_b"]:has-text("Corrigeren")');
      await expect(knop).toBeVisible({ timeout: 20000 });
      await knop.click();
      await expect(page.locator('#modal-seizoen-doorrekenen')).toHaveClass(/open/, { timeout: 15000 });
      await expect(page.locator('#sd-titel')).toContainText('Corrigeerproef');
      const blok = page.locator('[data-sd-partij="pc_b"]');
      await expect(blok.locator('#sd-focus'), 'de gekozen partij is gemarkeerd').toContainText('DEZE PARTIJ KOOS JE BIJ DE UITSLAG', { timeout: 20000 });
      await expect(page.locator('[data-sd-partij="pc_a"] #sd-focus'), 'de andere niet').toHaveCount(0);
      const toernooi = page.locator('[data-sd-gebeurtenis="g2"]');
      await expect(page.locator('[data-sd-gebeurtenis-rij="g2"]')).toContainText('Toernooi Proefcup');
      await expect(toernooi, 'het toernooi telt mee').toBeChecked();
      await page.check('#sd-begin-klopt');
      await toernooi.uncheck();
      await page.click('#sd-knop');
      await expect(page.locator('#sd-gevolg')).toContainText('Bij bevestigen', { timeout: 20000 });
      expect(await stand(), 'het voorbeeld verandert niets').toEqual({ [anna]: 1, [bram]: 2, [cees]: 3 });
      await page.click('#sd-knop');
      await expect(page.locator('#modal-seizoen-doorrekenen')).not.toHaveClass(/open/, { timeout: 20000 });
      const dg = (await beheerDb.collection(`ladders/${L}/gebeurtenissen`).where('soort', '==', 'doorgerekend').get()).docs.map(d => d.data())[0] || {};
      expect(dg.uitGebeurtenissen, 'het toernooi staat op "telt niet mee"').toEqual(['g2']);
      const echt = await stand();
      expect(Object.fromEntries((dg.stand || []).map(r => [r.uid, r.rank])), 'de stand = wat er werd doorgerekend').toEqual(echt);
      expect(Object.values(echt).sort().join(','), 'plekken 1..3').toBe('1,2,3');
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
      const sn = await beheerDb.collection('snapshots').where('ladderId', '==', L).get();
      for (const d of sn.docs) await d.ref.delete();
    }
  });
});

// ============================================================
//  v6.5.0 — NIEUW SEIZOEN PER LADDER
// ------------------------------------------------------------
//  Sierk, 27 november 2026: "Dit moet per ladder kunnen en ik wil een aantal
//  opties om de beginstand vast te stellen". Deze proef draait op een EIGEN
//  proefladder, zodat de standen van 'mp' (waar de andere proeven op leunen)
//  niet op 0 gaan — en meteen bewijst dat een andere ladder ongemoeid blijft.
// ============================================================
test.describe('Nieuw seizoen', () => {
  test('NIEUW SEIZOEN: per ladder, beginstand op gewonnen, terugzetpunt blijft', async ({ page }) => {
    test.setTimeout(180000);
    const idVan = async (naam) => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0]?.id;
    const coordId = await idVan('Coen Coordinator');
    const anna = await idVan('Anna Speler'), bram = await idVan('Bram Speler'), cees = await idVan('Cees Speler');
    expect(coordId && anna && bram && cees, 'de proefspelers bestaan').toBeTruthy();
    const LADDER = 'proefseizoen';
    const mpVoor = (await beheerDb.collection('ladders/mp/standen').get()).docs.map(d => [d.id, d.data().partijen]).sort();

    await beheerDb.doc(`ladders/${LADDER}`).set({
      naam: 'Proefseizoen', spelerIds: [anna, bram, cees], uitslagen: [], actievePartijen: [],
      betaald: { [anna]: true },
      // v6.5.6 (punt D): de regel staat aan, dus het venster moet waarschuwen.
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, drempel: 4, activiteitPeriode: 'maand',
                zonderPartijenOnderaan: true },
    });
    // Anna staat bovenaan maar won niets; Bram won alles.
    await beheerDb.doc(`ladders/${LADDER}/standen/${anna}`).set({ rank: 1, partijen: 2, gewonnen: 0 });
    await beheerDb.doc(`ladders/${LADDER}/standen/${bram}`).set({ rank: 2, partijen: 4, gewonnen: 4 });
    await beheerDb.doc(`ladders/${LADDER}/standen/${cees}`).set({ rank: 3, partijen: 6, gewonnen: 3 });
    const oudProef = await beheerDb.collection('snapshots').add({ label: 'Oud proef', ladderId: LADDER, timestamp: Date.now() - 5000, spelers: [] });
    const oudMp    = await beheerDb.collection('snapshots').add({ label: 'Oud mp', ladderId: 'mp', timestamp: Date.now() - 5000, spelers: [] });
    await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'beheerder' });

    try {
      await inloggen(page, 'coord@MPladder.stb');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-admin-btn');
      await expect(page.locator('#admin-sectie-seizoen'), 'de losse kaart Seizoen is weg').toHaveCount(0);
      await page.click('#admin-sectie-ladders .card-header');
      const rij = page.locator('#admin-ladders-list .admin-row', { hasText: 'Proefseizoen' });
      await expect(rij).toBeVisible({ timeout: 20000 });
      // v6.5.1: via "Beheren" (één knop per ladder, de keuzes in een venster).
      await rij.locator('button:has-text("Beheren")').click();
      await page.click('#ladder-beheren-knoppen button:has-text("Nieuw seizoen")');
      await expect(page.locator('#modal-ladder-beheren'), 'het Beheren-venster gaat dicht').not.toHaveClass(/open/);

      const venster = page.locator('#modal-nieuw-seizoen');
      await expect(venster).toHaveClass(/open/);
      await expect(page.locator('#seizoen-titel')).toContainText('Proefseizoen');
      const rijen = page.locator('#seizoen-voorbeeld-tabel tr[data-uid]');
      await expect(rijen).toHaveCount(3, { timeout: 15000 });
      const volgorde = () => rijen.evaluateAll(trs => trs.map(tr => tr.dataset.uid));
      expect(await volgorde(), 'eerst de huidige stand').toEqual([anna, bram, cees]);

      // Winstpercentage toont het minimum; terug naar gewonnen.
      await page.selectOption('#seizoen-methode', 'winstpercentage');
      await expect(page.locator('#seizoen-min-wrap')).toBeVisible();
      await page.selectOption('#seizoen-methode', 'gewonnen');
      await expect(page.locator('#seizoen-min-wrap')).toBeHidden();
      expect(await volgorde(), 'op gewonnen: Bram 4, Cees 3, Anna 0').toEqual([bram, cees, anna]);

      await page.fill('#seizoen-naam', 'Proefseizoen 2027');
      await expect(page.locator('#seizoen-gevolg')).toContainText('Bij bevestigen');
      await expect(page.locator('#seizoen-gevolg')).toContainText('Eindstand Proefseizoen 2027');
      // v6.5.6 (punt B en D)
      await expect(page.locator('#seizoen-gevolg')).toContainText('Beginstand Proefseizoen 2027');
      await expect(page.locator('#seizoen-waarschuwing'), 'waarschuwing: zonder partijen onderaan staat aan').toBeVisible();
      await expect(page.locator('#seizoen-waarschuwing')).toContainText('komt bovenaan, ook bij verlies');

      // Eén tik, geen tussenvraag.
      let vragen = 0;
      page.on('dialog', d => { vragen++; d.accept(); });
      await page.click('#seizoen-start-knop');
      await expect(venster, 'het venster gaat dicht').not.toHaveClass(/open/, { timeout: 45000 });
      expect(vragen, 'geen extra vraag na de knop').toBe(0);

      // ── De nieuwe stand is precies wat het venster liet zien ──
      await expect.poll(async () => {
        const st = (await beheerDb.collection(`ladders/${LADDER}/standen`).get()).docs.map(d => ({ uid: d.id, ...d.data() }));
        return st.sort((a, b) => a.rank - b.rank).map(s => `${s.uid}:${s.rank}:${s.partijen}:${s.gewonnen}`);
      }, { timeout: 20000, message: 'nieuwe stand, tellers op 0' })
        .toEqual([`${bram}:1:0:0`, `${cees}:2:0:0`, `${anna}:3:0:0`]);
      const ladderNa = (await beheerDb.doc(`ladders/${LADDER}`).get()).data();
      expect(ladderNa.betaald, 'betaald-vinkjes uit').toBeUndefined();

      // ── Terugzetpunt staat er, het oude snapshot van deze ladder niet ──
      // v6.5.6 (punt B): plus een snapshot van de nieuwe beginstand.
      const snaps = (await beheerDb.collection('snapshots').where('ladderId', '==', LADDER).get()).docs.map(d => d.data());
      expect(snaps.map(s => s.label).sort(), 'terugzetpunt en beginstand')
        .toEqual(['Beginstand Proefseizoen 2027', 'Eindstand Proefseizoen 2027']);
      const eind = snaps.find(s => s.label.startsWith('Eindstand'));
      const annaInSnap = (eind.spelers || []).find(s => s.uid === anna);
      expect(annaInSnap && [annaInSnap.rank, annaInSnap.partijen], 'het terugzetpunt heeft de oude stand').toEqual([1, 2]);
      const begin = snaps.find(s => s.label.startsWith('Beginstand'));
      const plekBegin = Object.fromEntries((begin.spelers || []).map(s => [s.uid, `${s.rank}:${s.partijen}`]));
      expect([plekBegin[bram], plekBegin[cees], plekBegin[anna]], 'de beginstand is de nieuwe stand, tellers op 0')
        .toEqual(['1:0', '2:0', '3:0']);
      expect((await oudProef.get()).exists, 'het oude snapshot van deze ladder is weg').toBe(false);

      // ── De andere ladder is ongemoeid ──
      expect((await oudMp.get()).exists, 'het snapshot van MP staat er nog').toBe(true);
      const mpNa = (await beheerDb.collection('ladders/mp/standen').get()).docs.map(d => [d.id, d.data().partijen]).sort();
      expect(mpNa, 'de standen van MP zijn niet veranderd').toEqual(mpVoor);

      // ── Het archief heeft de eindstand ──
      const archief = (await beheerDb.doc('ladder/archief').get()).data()?.seizoenen || [];
      const ditSeizoen = archief.find(s => s.ladderId === LADDER && s.naam === 'Proefseizoen 2027');
      expect(ditSeizoen?.eindstand?.map(e => e.rank), 'eindstand in het archief').toEqual([1, 2, 3]);
    } finally {
      await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'coordinator' });
      for (const d of (await beheerDb.collection(`ladders/${LADDER}/standen`).get()).docs) await d.ref.delete();
      await beheerDb.doc(`ladders/${LADDER}`).delete();
      for (const d of (await beheerDb.collection('snapshots').where('ladderId', '==', LADDER).get()).docs) await d.ref.delete();
      await oudMp.delete().catch(() => {});
      const ar = beheerDb.doc('ladder/archief');
      const seiz = ((await ar.get()).data()?.seizoenen || []).filter(s => s.ladderId !== LADDER);
      await ar.set({ seizoenen: seiz }, { merge: true });
    }
  });
});

// ============================================================
//  v6.5.1 — LADDERS: ÉÉN KNOP "BEHEREN" PER LADDER
// ------------------------------------------------------------
//  Sierk, 27 november 2026: keuze 3 ("Eén knop Beheren per ladder") en de
//  kaart heet "Ladders". Elke knop in het venster moet precies openen wat de
//  losse knop in de rij tot v6.5.0 opende; wie wat ziet is gelijk gebleven.
// ============================================================
test.describe('Ladders beheren', () => {
  test('LADDERS: Beheren opent een venster met de juiste knoppen', async ({ page }) => {
    test.setTimeout(150000);
    const coordId = (await beheerDb.collection('spelers').where('naam', '==', 'Coen Coordinator').get()).docs[0]?.id;
    expect(coordId, 'Coen staat in de proefdatabase').toBeTruthy();
    const LADDER = 'proefbeheren';
    await beheerDb.doc(`ladders/${LADDER}`).set({ naam: 'Heren zaterdag met een lange naam', spelerIds: [], uitslagen: [], actievePartijen: [], config: {} });
    await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'beheerder' });
    let vragen = [];
    page.on('dialog', d => { vragen.push(d.message()); d.dismiss(); });   // verwijderen: Annuleren
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await inloggen(page, 'coord@MPladder.stb');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-admin-btn');
      await expect(page.locator('#admin-sectie-ladders h2'), 'de kaart heet Ladders').toHaveText('Ladders');
      await page.click('#admin-sectie-ladders .card-header');
      const rij = (naam) => page.locator('#admin-ladders-list .admin-row', { hasText: naam });
      await expect(rij('lange naam')).toBeVisible({ timeout: 20000 });
      // In de rij alleen nog Beheren (en de pijltjes), geen losse knoppen.
      for (const tekst of ['Spelers', 'Nieuw seizoen', '⚙️', '✕']) {
        await expect(rij('lange naam').locator(`button:has-text("${tekst}")`), `geen losse knop ${tekst}`).toHaveCount(0);
      }
      const knopBeheren = rij('lange naam').locator('button:has-text("Beheren")');
      await expect(knopBeheren).toBeVisible();
      const vak = await knopBeheren.boundingBox();
      expect(vak.x + vak.width, 'Beheren past binnen het scherm').toBeLessThanOrEqual(390);

      const venster = page.locator('#modal-ladder-beheren');
      const knop = (tekst) => page.locator('#ladder-beheren-knoppen button', { hasText: tekst });
      const open = async (id) => { await page.click(`#admin-ladders-list button[onclick="openLadderBeheren('${id}')"]`); await expect(venster).toHaveClass(/open/); };

      // MP: geen Verwijderen (zoals voorheen: MP kan niet weg).
      await open('mp');
      await expect(page.locator('#ladder-beheren-titel')).toHaveText('MP');
      expect(await page.locator('#ladder-beheren-knoppen button').allTextContents(), 'MP: geen verwijderen')
        .toEqual(['Spelers', 'Instellingen', 'Nieuw seizoen', 'Seizoen doorrekenen']);   // v6.11.0
      await page.click('#modal-ladder-beheren button:has-text("Sluiten")');
      await expect(venster).not.toHaveClass(/open/);

      // Een andere ladder: alle vijf (v6.11.0: Seizoen doorrekenen erbij), en
      // elke knop opent het juiste venster.
      await open(LADDER);
      expect(await page.locator('#ladder-beheren-knoppen button').allTextContents())
        .toEqual(['Spelers', 'Instellingen', 'Nieuw seizoen', 'Seizoen doorrekenen', 'Ladder verwijderen']);
      await knop('Spelers').click();
      await expect(venster).not.toHaveClass(/open/);
      await expect(page.locator('#modal-ladder-spelers'), 'Spelers opent de spelerslijst').toHaveClass(/open/);
      await page.evaluate(() => window.closeModal('modal-ladder-spelers'));

      await open(LADDER);
      await knop('Instellingen').click();
      await expect(page.locator('#modal-ladder-instellingen'), 'Instellingen opent de instellingen').toHaveClass(/open/);
      await page.evaluate(() => window.closeModal('modal-ladder-instellingen'));

      await open(LADDER);
      await knop('Nieuw seizoen').click();
      await expect(page.locator('#modal-nieuw-seizoen'), 'Nieuw seizoen opent het seizoensvenster').toHaveClass(/open/);
      await expect(page.locator('#seizoen-titel')).toContainText('lange naam');
      await page.evaluate(() => window.closeModal('modal-nieuw-seizoen'));

      await open(LADDER);
      await knop('Ladder verwijderen').click();
      await expect.poll(() => vragen.length, { message: 'verwijderen vraagt het eerst' }).toBe(1);
      expect(vragen[0]).toContain('verwijderen');
      expect((await beheerDb.doc(`ladders/${LADDER}`).get()).exists, 'na Annuleren staat de ladder er nog').toBe(true);
    } finally {
      await beheerDb.doc(`spelers/${coordId}`).update({ rol: 'coordinator' });
      await beheerDb.doc(`ladders/${LADDER}`).delete();
    }
  });

  // v6.16.0 (route stap 3b): sindsdien ook Seizoen doorrekenen.
  test('LADDERS: een coördinator ziet in Beheren Spelers en Seizoen doorrekenen', async ({ page }) => {
    await inloggen(page, 'coord@MPladder.stb');
    await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
    await page.click('#nav-admin-btn');
    await page.click('#admin-sectie-ladders .card-header');
    const knopMp = page.locator(`#admin-ladders-list button[onclick="openLadderBeheren('mp')"]`);
    await expect(knopMp).toBeVisible({ timeout: 20000 });
    await knopMp.click();
    expect(await page.locator('#ladder-beheren-knoppen button').allTextContents()).toEqual(['Spelers', 'Seizoen doorrekenen']);
  });
});

// ============================================================
//  v6.5.4 — DE NAMENRIJ VAN DE SCOREKAART BLIJFT STAAN
// ------------------------------------------------------------
//  Gevraagd voor ladder én toernooi: verder in de ronde moet je nog zien welk
//  vakje bij welke naam hoort. Gemeten wordt het "viertal" (KRUISBESTUIVING
//  E7): de rij staat precies onder balk + tabbladen, de tabel is separate
//  (anders blijft de lijn onder de namen achter), de kop is dicht — in alle
//  drie de stijlen — en een vakje onderin is nog gewoon in te vullen.
// ============================================================
async function meetVasteKop(page, tabelSel, rijNr) {
  // Vers opzoeken in één evaluate: de kaart kan intussen opnieuw getekend zijn.
  await page.evaluate(({ sel, rij }) => {
    const r = document.querySelector(sel).tBodies[0].rows[rij - 1];
    window.scrollBy(0, r.getBoundingClientRect().top - window.innerHeight / 2);
  }, { sel: tabelSel, rij: rijNr });
  await page.waitForTimeout(300);
  return page.evaluate(({ sel, rij }) => {
    const t = document.querySelector(sel);
    const th = t.tHead.rows[0].cells[1];
    const nav = document.querySelector('nav');
    const navOnder = parseFloat(getComputedStyle(nav).top) + nav.offsetHeight;
    const invoer = t.tBodies[0].rows[rij - 1].querySelector('input');
    const r = invoer.getBoundingClientRect();
    const raak = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      kopTop: Math.round(th.getBoundingClientRect().top), navOnder: Math.round(navOnder),
      collapse: getComputedStyle(t).borderCollapse, achtergrond: getComputedStyle(th).backgroundColor,
      invoerZichtbaar: raak === invoer, invoerOnderKop: r.top >= th.getBoundingClientRect().bottom - 1,
    };
  }, { sel: tabelSel, rij: rijNr });
}

test.describe('Vaste namenrij', () => {
  // v6.23.0 — met het toetsenbord open schuift iOS het hele beeld omhoog: balk,
  // tabbladen en namen weg (foto's van Sierk, 30 dec 2026). Een browser op de pc
  // heeft geen toetsenbord; de verschuiving (visualViewport) is hier nagebootst.
  test('VASTE KOP: toetsenbord — de namenrij gaat mee naar wat je nog ziet', async ({ page }) => {
    test.setTimeout(180000);
    let partijId = null;
    await page.addInitScript(() => {
      const vv = new EventTarget(); vv.offsetTop = 0; vv.scale = 1; vv.height = 500; vv.width = 430;
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
      window.__schuif = (px, scale = 1) => { vv.offsetTop = px; vv.scale = scale; vv.dispatchEvent(new Event('scroll')); };
    });
    try {
      await page.setViewportSize({ width: 430, height: 873 });
      await inloggen(page, 'cees@MPladder.stb');
      await expect(page.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });
      await page.click('#nav-partij-btn');
      await page.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      await page.selectOption('#baan-select', 'De Goyer');
      await page.fill('#player-2', 'Nina');
      await page.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' }).first().click();
      await page.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(page.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
      partijId = ((await beheerDb.doc('ladders/mp').get()).data()?.actievePartijen || [])
        .find(p => (p.spelers || []).some(s => s.naam === 'Cees Speler'))?.partijId || null;
      await expect(page.locator('#scorecard-body tr')).toHaveCount(19, { timeout: 15000 });
      for (const stijl of ['papier', 'matchcheck', 'club']) {
        await page.evaluate((s) => { document.documentElement.setAttribute('data-theme', s); window.scrollTo(0, 0); }, stijl);
        await page.waitForTimeout(250);
        const rust = await meetVasteKop(page, '#scorecard-table', 11);
        const kopTop = async (px, scale) => { await page.evaluate(([p, s]) => window.__schuif(p, s), [px, scale]); await page.waitForTimeout(120);
          return page.evaluate(() => { const th = document.querySelector('#scorecard-head th:nth-child(2)'); const r = th.getBoundingClientRect();
            const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { top: Math.round(r.top), bovenop: el === th || th.contains(el) }; }); };
        const open = await kopTop(320);
        expect(Math.abs(open.top - 320), `${stijl}: 320 omhoog geschoven, de namen staan bovenaan het zichtbare deel (${open.top})`).toBeLessThanOrEqual(1);
        expect(open.bovenop, `${stijl}: en niet achter een invulvakje`).toBe(true);
        expect((await kopTop(40)).top, `${stijl}: een klein beetje: niet achter de tabbladen`).toBe(rust.kopTop);
        expect((await kopTop(320, 2)).top, `${stijl}: met twee vingers vergroot: zoals het was`).toBe(rust.kopTop);
        expect((await kopTop(0)).top, `${stijl}: toetsenbord dicht: weer onder de tabbladen`).toBe(rust.kopTop);
        if (process.env.FOTOMAP) { await kopTop(320); await page.screenshot({ path: `${process.env.FOTOMAP}/kop-${stijl}.png` }); await kopTop(0); }
      }
    } finally {
      if (partijId) {
        const lad = (await beheerDb.doc('ladders/mp').get()).data() || {};
        await beheerDb.doc('ladders/mp').update({ actievePartijen: (lad.actievePartijen || []).filter(p => p.partijId !== partijId) });
      }
    }
  });

  test('VASTE KOP: ronde — de namenrij blijft staan, in alle drie de stijlen', async ({ page }) => {
    test.setTimeout(180000);
    let partijId = null;
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await inloggen(page, 'cees@MPladder.stb');
      await expect(page.locator('#ladder-list-mp')).toContainText('Nina Nieuw', { timeout: 25000 });
      await page.click('#nav-partij-btn');
      await page.selectOption('#partij-ladder-select', 'mp').catch(() => {});
      await page.selectOption('#baan-select', 'De Goyer');
      await page.fill('#player-2', 'Nina');
      await page.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Nina Nieuw' }).first().click();
      await page.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(page.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
      partijId = ((await beheerDb.doc('ladders/mp').get()).data()?.actievePartijen || [])
        .find(p => (p.spelers || []).some(s => s.naam === 'Cees Speler'))?.partijId || null;
      await expect(page.locator('#scorecard-body tr')).toHaveCount(19, { timeout: 15000 });

      for (const stijl of ['club', 'matchcheck', 'papier']) {
        await page.evaluate((s) => { document.documentElement.setAttribute('data-theme', s); window.scrollTo(0, 0); }, stijl);
        await page.waitForTimeout(250);
        const m = await meetVasteKop(page, '#scorecard-table', 15);
        expect(Math.abs(m.kopTop - m.navOnder), `${stijl}: namenrij precies onder de tabbladen (${m.kopTop} vs ${m.navOnder})`).toBeLessThanOrEqual(1);
        expect(m.collapse, `${stijl}: separate, zodat de lijn meeschuift`).toBe('separate');
        expect(m.achtergrond, `${stijl}: dichte achtergrond`).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
        expect(m.invoerZichtbaar && m.invoerOnderKop, `${stijl}: hole 15 is zichtbaar en niet bedekt`).toBe(true);
      }
      const vak = page.locator('#scorecard-body tr').nth(14).locator('input').first();
      await vak.fill('5');
      await vak.blur();
      await expect(vak, 'hole 15 laat zich invullen').toHaveValue('5');
    } finally {
      if (partijId) {
        const lad = (await beheerDb.doc('ladders/mp').get()).data() || {};
        await beheerDb.doc('ladders/mp').update({ actievePartijen: (lad.actievePartijen || []).filter(p => p.partijId !== partijId) });
      }
    }
  });
});

// ============================================================
//  v6.6.0 — ROBUUST: GEEN KOPIE VAN DIT TOESTEL OVERSCHRIJFT MEER HET WERK VAN EEN ANDER
// ------------------------------------------------------------
//  Gemeten op 5 december 2026 (emulator, echte regels, de code van v6.5.7):
//  twee spelers die tegelijk bevestigen → de server verwerkte 2 partijen,
//  maar 1 uitslag bleef over; in een tweede ronde bleef een afgesloten partij
//  "lopend", waarna niemand van die twee meer kon beginnen. En: een app die al
//  openstond schreef bij Opslaan de oude ladderinstellingen terug ("zonder
//  partijen onderaan" weer aan).
// ============================================================
test.describe('Robuust (v6.6.0)', () => {
  const tot = async (pg, login, tegenNaam) => {
    await inloggen(pg, login);
    await expect(pg.locator('#ladder-list-mp')).toContainText(tegenNaam, { timeout: 25000 });
    await pg.click('#nav-partij-btn');
    await pg.selectOption('#partij-ladder-select', 'mp').catch(() => {});
    await pg.selectOption('#baan-select', 'De Goyer');
    await pg.fill('#player-2', tegenNaam.split(' ')[0]);
    await pg.locator('#speler-lijst-2 .speler-zoek-item', { hasText: tegenNaam }).first().click();
    await expect(pg.locator('#slot-2')).toHaveAttribute('data-speler-id', /\S/);
  };
  const lopend = async () => ((await beheerDb.doc('ladders/mp').get()).data().actievePartijen || []);

  test('TWEE TEGELIJK: tegelijk beginnen en bevestigen, alle uitslagen blijven, niets blijft hangen', async ({ browser }) => {
    test.setTimeout(300000);
    // Schone lei: eerdere proeven laten partijen lopen.
    await beheerDb.doc('ladders/mp').update({ actievePartijen: [] });
    for (const d of (await beheerDb.collection('ladders/mp/partijen').get()).docs) await beheerDb.recursiveDelete(d.ref);
    for (const ronde of [1, 2]) {
      const ca = await browser.newContext(); const a = await ca.newPage();
      const cb = await browser.newContext(); const b = await cb.newPage();
      try {
        await tot(a, 'anna', 'Bram Speler');
        await tot(b, 'cees', 'Nina Nieuw');
        // Ronde 2: ook TEGELIJK beginnen.
        const start = pg => pg.locator('#page-partij button:has-text("Partij starten")').first().click();
        if (ronde === 2) await Promise.all([start(a), start(b)]);
        else { await start(a); await start(b); }
        for (const pg of [a, b]) await expect(pg.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
        const ids = (await lopend()).map(p => p.partijId);
        expect(ids.length, `ronde ${ronde}: beide partijen staan in de lijst`).toBe(2);

        for (const pg of [a, b]) {
          await pg.click('#ronde-afsluiten-btn');
          await expect(pg.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
          await pg.click('#win-0-A');
        }
        await Promise.all([a, b].map(pg => pg.click('#modal-uitslag button:has-text("Uitslag verwerken")')));

        await expect.poll(async () => (await lopend()).filter(p => ids.includes(p.partijId)).length,
          { timeout: 30000, message: `ronde ${ronde}: geen afgesloten partij blijft "lopend"` }).toBe(0);
        await expect.poll(async () => {
          const lijst = (await beheerDb.doc('ladders/mp').get()).data().uitslagen || [];
          return ids.filter(id => lijst.filter(u => u.partijId === id).length === 1).length;
        }, { timeout: 20000, message: `ronde ${ronde}: beide uitslagen staan er, elk één keer` }).toBe(2);
      } finally { await ca.close(); await cb.close(); }
    }
  });

  // v6.21.0: Telegram en Claude zitten hier niet in; het antwoord is nagemaakt.
  test('STUUR NU: één tik is één bericht, storing in gewone woorden, alleen voor de beheerder', async ({ page, browser }) => {
    test.setTimeout(150000);
    const vragen = []; let goed = true;
    await page.route(/stuurLadderbericht/, async r => {
      if (r.request().method() === 'OPTIONS') return r.continue();
      vragen.push(r.request().postDataJSON()?.data);
      await new Promise(k => setTimeout(k, 1500));
      await r.fulfill({ status: goed ? 200 : 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(goed ? { result: { uitslagen: 2, opnieuw: vragen.length > 1 } } : { error: { status: 'FAILED_PRECONDITION', message: 'Versturen naar Telegram is niet gelukt. Probeer het zo opnieuw.' } }) });
    });
    const knop = page.locator('#cfg-stuur-nu');
    await alsBeheerder(async () => {
      await inloggen(page, 'coord@MPladder.stb');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.evaluate(() => window.openLadderInstellingen('mp'));
      await knop.dblclick();
      await expect(knop).toHaveText('Bezig…');
      await expect(page.locator('#toast')).toHaveText('Verstuurd', { timeout: 10000 });
      await expect(knop).toHaveText('Stuur nu naar Telegram');
      expect(vragen.map(v => v.ladderId), 'dubbel tikken is één bericht').toEqual(['mp']);
      if (process.env.FOTOMAP) { await knop.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.FOTOMAP}/stuur-nu.png` }); }
      await knop.click();
      await expect(page.locator('#toast')).toContainText('Er was niets nieuws', { timeout: 10000 });
      goed = false;
      await knop.click();
      await expect(page.locator('#toast')).toContainText('Versturen naar Telegram is niet gelukt', { timeout: 10000 });
      await expect(knop).toBeEnabled();
    });
    const ctx = await browser.newContext(); const p2 = await ctx.newPage();
    try {   // weer gewoon coördinator
      await inloggen(p2, 'coord@MPladder.stb');
      await expect(p2.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await p2.evaluate(() => window.openLadderInstellingen('mp'));
      await expect(p2.locator('#cfg-avondbericht')).toBeVisible();
      await expect(p2.locator('#cfg-stuur-nu'), 'een coördinator ziet de knop niet').toBeHidden();
    } finally { await ctx.close(); }
  });

  test('TIJD BERICHT: per ladder te kiezen, eerst "Bij bevestigen", en hij staat er daarna nog', async ({ page }) => alsBeheerder(async () => {
    test.setTimeout(120000);
    const tijd = page.locator('#cfg-avondbericht-tijd');
    try {
      await inloggen(page, 'coord@MPladder.stb');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.evaluate(() => window.openLadderInstellingen('mp'));
      await expect(tijd, 'niets ingesteld is 21:30').toHaveValue('21:30');
      await tijd.selectOption('08:15');
      if (process.env.FOTOMAP) { await tijd.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.FOTOMAP}/tijd.png` }); }
      await page.click('#instellingen-acties button:has-text("Opslaan")');
      await expect(page.locator('#instellingen-wijzigingen')).toHaveText('Dagelijks bericht versturen om: 21:30 naar 08:15');
      await page.click('#instellingen-bevestig-knop');
      await expect.poll(async () => (await beheerDb.doc('ladders/mp').get()).data()?.config?.avondberichtTijd, { timeout: 15000 }).toBe('08:15');
      // Pas opnieuw openen als het venster dicht is. Meteen openen las soms nog de oude waarde (23 dec 2026).
      await expect(page.locator('#modal-ladder-instellingen')).not.toHaveClass(/open/, { timeout: 15000 });
      await page.evaluate(() => window.openLadderInstellingen('mp'));
      await expect(tijd).toHaveValue('08:15');
    } finally {
      const { FieldValue } = require('firebase-admin/firestore');
      await beheerDb.doc('ladders/mp').update({ 'config.avondberichtTijd': FieldValue.delete() });
    }
  }));

  test('INSTELLINGEN TWEE TOESTELLEN: een al open app zet niets terug, oud venster geweigerd, logboek', async ({ browser }) => alsBeheerder(async () => {
    test.setTimeout(240000);
    await beheerDb.doc('ladders/mp').set({ config: { zonderPartijenOnderaan: true } }, { merge: true });
    for (const d of (await beheerDb.collection('ladders/mp/instellingenLog').get()).docs) await d.ref.delete();
    const waarde = async () => (await beheerDb.doc('ladders/mp').get()).data()?.config?.zonderPartijenOnderaan;
    const ca = await browser.newContext(); const a = await ca.newPage();
    const cb = await browser.newContext(); const b = await cb.newPage();
    try {
      await inloggen(a, 'coord@MPladder.stb');
      await expect(a.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await inloggen(b, 'coord@MPladder.stb');
      await expect(b.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });

      // A opent het venster (aan) en laat het open staan.
      await a.evaluate(() => window.openLadderInstellingen('mp'));
      await expect(a.locator('#cfg-zonder-partijen-onderaan')).toBeChecked();

      // B zet hem uit: eerst zien wat er verandert, dan bevestigen.
      await b.evaluate(() => window.openLadderInstellingen('mp'));
      await b.uncheck('#cfg-zonder-partijen-onderaan');
      await b.click('#instellingen-acties button:has-text("Opslaan")');
      await expect(b.locator('#instellingen-wijzigingen')).toHaveText('Spelers zonder partijen onderaan: aan naar uit');
      expect(await waarde(), 'na alleen Opslaan is er nog niets veranderd').toBe(true);
      await b.click('#instellingen-bevestig-knop');
      await expect.poll(waarde, { timeout: 15000 }).toBe(false);

      // A krijgt een melding; Opslaan zonder iets te veranderen zet NIETS terug.
      await expect(a.locator('#instellingen-intussen'), 'A ziet: intussen gewijzigd').toBeVisible({ timeout: 15000 });
      await a.click('#instellingen-acties button:has-text("Opslaan")');
      await expect(a.locator('#modal-ladder-instellingen')).not.toHaveClass(/open/, { timeout: 10000 });
      await a.waitForTimeout(1500);
      expect(await waarde(), 'de oude instelling van A is NIET teruggezet').toBe(false);

      // A opent opnieuw: ziet wat er echt staat.
      await a.evaluate(() => window.openLadderInstellingen('mp'));
      await expect(a.locator('#cfg-zonder-partijen-onderaan'), 'vers uit de database: uit').not.toBeChecked();

      // Oud venster dat WEL iets verandert: B zet hem weer aan, A (venster van
      // daarvoor, uit) zet hem ook aan → geweigerd, met wie het deed.
      await b.evaluate(() => window.openLadderInstellingen('mp'));
      await b.check('#cfg-zonder-partijen-onderaan');
      await instellingenOpslaan(b);
      await expect.poll(waarde, { timeout: 15000 }).toBe(true);
      await a.check('#cfg-zonder-partijen-onderaan');
      await a.click('#instellingen-acties button:has-text("Opslaan")');
      await a.click('#instellingen-bevestig-knop');
      await expect(a.locator('#instellingen-bevestig-tekst')).toContainText('intussen gewijzigd', { timeout: 15000 });
      await expect(a.locator('#instellingen-bevestig-tekst')).toContainText('Coen Coordinator');
      await expect(a.locator('#instellingen-bevestig-knop')).toHaveText('Opnieuw openen');
      const logVoor = (await beheerDb.collection('ladders/mp/instellingenLog').get()).size;
      expect(logVoor, 'twee wijzigingen in het logboek, de geweigerde niet').toBe(2);

      // Opnieuw openen: actuele stand en het logboek.
      await a.click('#instellingen-bevestig-knop');
      await expect(a.locator('#cfg-zonder-partijen-onderaan')).toBeChecked({ timeout: 15000 });
      await expect(a.locator('#instellingen-logboek')).toContainText('Spelers zonder partijen onderaan: uit naar aan');
      await expect(a.locator('#instellingen-logboek')).toContainText('Spelers zonder partijen onderaan: aan naar uit');
      await expect(a.locator('#instellingen-logboek')).toContainText('Coen Coordinator');
    } finally {
      await beheerDb.doc('ladders/mp').set({ config: { zonderPartijenOnderaan: false } }, { merge: true });
      await ca.close(); await cb.close();
    }
  }));
});

// ============================================================
//  v6.12.0 (route stap 4b) — SPELERS, ACCOUNTS EN REGISTREREN
// ------------------------------------------------------------
//  Met echte klikken. REGISTREREN draait ook met de regels aan: een
//  nieuwkomer is nog niet ingelogd en mag het beginwachtwoord
//  (ladder/config) niet lezen.
// ============================================================
test.describe('Spelers en accounts (v6.12.0)', () => {
  const { getAuth } = require('firebase-admin/auth');
  const ruimAccountOp = async (email) => {
    try {
      const u = await getAuth().getUserByEmail(email);
      await beheerDb.doc(`spelers/${u.uid}`).delete();
      await getAuth().deleteUser(u.uid);
    } catch (_) { /* bestond niet */ }
  };

  test('REGISTREREN: via een uitnodigingslink — account, profiel, lid van de ladder, teller +1', async ({ page }) => {
    test.setTimeout(120000);
    const L = 'regproef';
    const email = 'rita.registreer@mpladder.stb';
    await ruimAccountOp(email);
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Registratieproef', spelerIds: [], uitslagen: [], actievePartijen: [],
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    await beheerDb.doc(`ladder/invite_${L}`).set({ token: 'proeftoken123', verloopt: Date.now() + 3600000, ladderId: L,
      ladderNaam: 'Registratieproef', aangemaakt: Date.now(), gebruik: 0, maxGebruik: 5 });
    try {
      await page.goto(`/index.html?invite=proeftoken123&ladder=${L}`);
      await expect(page.locator('#reg-voornaam')).toBeVisible({ timeout: 20000 });
      await page.fill('#reg-voornaam', 'Rita');
      await page.fill('#reg-achternaam', 'Registreer');
      await page.check('#reg-akkoord');
      await page.click('#registratie-scherm button:has-text("Registreren")');
      await expect(page.locator('#reg-succes, #reg-fout').filter({ visible: true }), 'een antwoord op het scherm')
        .toBeVisible({ timeout: 30000 });
      await expect(page.locator('#reg-fout'), 'geen foutmelding').toBeHidden();
      await expect(page.locator('#reg-succes')).toContainText('Registratieproef');
      await expect(page.locator('#reg-succes')).toContainText('wachtwoord: ' + WACHTWOORD);
      const uid = (await getAuth().getUserByEmail(email)).uid;
      const profiel = (await beheerDb.doc(`spelers/${uid}`).get()).data() || {};
      expect({ naam: profiel.naam, rol: profiel.rol, eersteLogin: profiel.eersteLogin, email: profiel.email },
        'het profiel').toEqual({ naam: 'Rita Registreer', rol: 'speler', eersteLogin: true, email: 'rita.registreer@MPladder.stb' });
      expect((await beheerDb.doc(`ladders/${L}`).get()).data().spelerIds, 'lid van de ladder').toEqual([uid]);
      expect((await beheerDb.doc(`ladders/${L}/standen/${uid}`).get()).data()?.rank, 'onderaan (plek 1 van 1)').toBe(1);
      await expect.poll(async () => (await beheerDb.doc(`ladder/invite_${L}`).get()).data().gebruik,
        { timeout: 10000, message: 'de teller van de uitnodiging' }).toBe(1);
    } finally {
      await ruimAccountOp(email);
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
      await beheerDb.doc(`ladder/invite_${L}`).delete();
    }
  });

  test('SPELERSBEHEER: speler toevoegen, bewerken en verwijderen, beginwachtwoord en clubstijl — via de server', async ({ page }) => alsBeheerder(async () => {
    test.setTimeout(180000);
    page.on('dialog', d => d.accept());
    const email = 'kees.proefnieuw@mpladder.stb';
    await ruimAccountOp(email);
    const mp = async () => (await beheerDb.doc('ladders/mp').get()).data() || {};
    const configVoor = (await beheerDb.doc('ladder/config').get()).data() || {};
    let uid = null;
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-admin-btn');

      // ── Toevoegen (venster "+ Speler", handmatig), in MP ──
      await page.click('#admin-sectie-spelers button:has-text("+ Speler")');
      await expect(page.locator('#modal-add-player')).toHaveClass(/open/, { timeout: 15000 });
      await page.click('#modal-add-player button:has-text("Handmatig toevoegen")');
      await page.fill('#new-player-voornaam', 'Kees');
      await page.fill('#new-player-achternaam', 'Proefnieuw');
      await page.fill('#new-player-hcp', '17');
      await page.locator('#new-player-ladders input[type=checkbox][value="mp"]').check();
      await page.click('#add-player-save-btn');
      await expect(page.locator('#modal-credentials'), 'de inloggegevens om door te geven').toBeVisible({ timeout: 30000 });
      await expect(page.locator('#modal-credentials')).toContainText('kees.proefnieuw');
      await expect(page.locator('#modal-credentials')).toContainText(WACHTWOORD);
      uid = (await getAuth().getUserByEmail(email)).uid;
      const profiel = (await beheerDb.doc(`spelers/${uid}`).get()).data() || {};
      expect([profiel.naam, profiel.hcp, profiel.rol, profiel.eersteLogin], 'het profiel').toEqual(['Kees Proefnieuw', 17, 'speler', true]);
      const leden = (await mp()).spelerIds || [];
      expect(leden.at(-1), 'onderaan in MP').toBe(uid);
      expect((await beheerDb.doc(`ladders/mp/standen/${uid}`).get()).data()?.rank, 'plek = aantal leden').toBe(leden.length);
      await page.click('#modal-credentials button:has-text("Sluiten")');
      await page.click('#admin-sectie-spelers .card-header h2');

      // ── Bewerken ──
      const rij = page.locator('#admin-player-list > .admin-row', { hasText: 'Kees Proefnieuw' });
      await expect(rij).toBeVisible({ timeout: 20000 });
      await rij.locator('button[title="Bewerken"]').click();
      await expect(page.locator('#modal-edit-player')).toHaveClass(/open/, { timeout: 15000 });
      await page.fill('#edit-player-name', 'Kees Proef');
      await page.fill('#edit-player-hcp', '12');
      await page.click('#modal-edit-player button:has-text("Opslaan")');
      await expect.poll(async () => { const d = (await beheerDb.doc(`spelers/${uid}`).get()).data() || {}; return [d.naam, d.hcp]; },
        { timeout: 20000, message: 'naam en handicap bewaard' }).toEqual(['Kees Proef', 12]);
      expect((await beheerDb.doc(`ladders/mp/standen/${uid}`).get()).data()?.hcp, 'handicap ook in de standregel').toBe(12);

      // ── Verwijderen ──
      const rij2 = page.locator('#admin-player-list > .admin-row', { hasText: 'Kees Proef' });
      await expect(rij2).toBeVisible({ timeout: 20000 });
      await rij2.locator('button[title="Verwijderen"]').click();
      await expect.poll(async () => (await beheerDb.doc(`spelers/${uid}`).get()).exists,
        { timeout: 20000, message: 'het profiel is weg' }).toBe(false);
      expect((await mp()).spelerIds.includes(uid), 'niet meer in MP').toBe(false);
      expect((await beheerDb.doc(`ladders/mp/standen/${uid}`).get()).exists, 'stand weg').toBe(false);

      // ── Beginwachtwoord en clubstijl ──
      await page.click('#admin-sectie-wachtwoord .card-header');
      await page.click('#admin-sectie-wachtwoord button:has-text("Wachtwoord wijzigen")');
      await page.fill('#admin-nieuw-wachtwoord', 'proef789');
      await page.click('#admin-sectie-wachtwoord button:has-text("Opslaan")');
      await expect.poll(async () => (await beheerDb.doc('ladder/config').get()).data()?.initieelWachtwoord,
        { timeout: 20000, message: 'het beginwachtwoord' }).toBe('proef789');
      await page.click('#admin-sectie-uistijl .card-header');
      await page.click('#admin-sectie-uistijl button[data-stijl="papier"]');
      await expect.poll(async () => (await beheerDb.doc('ladder/config').get()).data()?.uiStijl,
        { timeout: 20000, message: 'de clubstijl' }).toBe('papier');
    } finally {
      await ruimAccountOp(email);
      if (uid) {
        await beheerDb.doc('ladders/mp').update({ spelerIds: FieldValue.arrayRemove(uid) }).catch(() => {});
        await beheerDb.doc(`ladders/mp/standen/${uid}`).delete().catch(() => {});
      }
      await beheerDb.doc('ladder/config').set(configVoor);
    }
  }));
});

// ============================================================
//  v6.13.0 (route stap 4c) — BANEN VIA DE SERVER
// ------------------------------------------------------------
//  Met echte klikken: een gewone speler slaat een baan op "voor iedereen",
//  de coördinator verwijdert hem weer. De lijst wordt nooit meer vanaf het
//  toestel teruggeschreven; andere banen blijven staan.
// ============================================================
test.describe('Banen (v6.13.0)', () => {
  test('BANEN: een speler voegt een baan toe, de coördinator verwijdert hem — via de server', async ({ browser }) => {
    test.setTimeout(180000);
    const NAAM = 'Proefbaan Vier';
    const lijst = async () => ((await beheerDb.doc('ladder/banen').get()).data()?.lijst || []).map(b => b.naam);
    const voor = await lijst();
    const ca = await browser.newContext(), cb = await browser.newContext();
    const speler = await ca.newPage(), coord = await cb.newPage();
    speler.on('dialog', d => d.accept()); coord.on('dialog', d => d.accept());
    try {
      await inloggen(speler, 'anna');
      await expect(speler.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await speler.click('#nav-partij-btn');
      await speler.selectOption('#baan-select', 'Handmatig invoeren');
      await expect(speler.locator('#baan-naam-nieuw')).toBeVisible({ timeout: 10000 });
      // Eerst wachten tot de app de cursor op hole 1 heeft gezet (na 0,1 s): begint
      // het intikken eerder, dan springt de cursor er tussendoor weg.
      await expect(speler.locator('#mpar-1'), 'de app zet zelf de cursor klaar').toBeFocused();
      await speler.fill('#baan-naam-nieuw', NAAM);
      for (let i = 1; i <= 9; i++) { await speler.fill(`#mpar-${i}`, '4'); await speler.fill(`#msi-${i}`, String(i)); }
      await speler.click('#baan-handmatig button:has-text("Baan opslaan voor iedereen")');
      await expect.poll(lijst, { timeout: 20000, message: 'de baan staat in de lijst, de andere ook' }).toEqual([...voor, NAAM]);
      const baan = ((await beheerDb.doc('ladder/banen').get()).data().lijst || []).find(b => b.naam === NAAM);
      expect([baan.holes.length, baan.holes[0], baan.aangemaakt_door], 'negen holes, door Anna').toEqual([9, { par: 4, si: 1 }, 'Anna Speler']);
      await expect(speler.locator('#baan-select'), 'en hij is meteen gekozen').toHaveValue(NAAM);

      await inloggen(coord, 'coord');
      await expect(coord.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await coord.click('#nav-partij-btn');
      await expect(coord.locator(`#baan-select option[value="${NAAM}"]`)).toHaveCount(1, { timeout: 20000 });
      await coord.selectOption('#baan-select', NAAM);
      await coord.click('#baan-beheer-wrap button:has-text("Baan verwijderen")');
      await expect.poll(lijst, { timeout: 20000, message: 'weer zoals ervoor' }).toEqual(voor);
    } finally {
      const rest = ((await beheerDb.doc('ladder/banen').get()).data()?.lijst || []).filter(b => b.naam !== NAAM);
      await beheerDb.doc('ladder/banen').set({ lijst: rest }, { merge: true });
      await ca.close(); await cb.close();
    }
  });
});

// ============================================================
//  v6.25.0 (route stap 4d) — DE EIGEN HANDICAP MET DE DATABASE OP SLOT
// ------------------------------------------------------------
//  Een gewone speler mag buiten zijn scores nog maar één ding zelf schrijven:
//  zijn handicap, in zijn profiel en in de stand. De rest van beide bladen
//  blijft precies zoals het was.
// ============================================================
test.describe('Eigen handicap (v6.25.0)', () => {
  test('EIGEN HANDICAP: opslaan wijzigt alleen dat veld, in profiel en stand', async ({ page }) => {
    const prof = (await beheerDb.collection('spelers').where('naam', '==', 'Anna Speler').get()).docs[0].ref;
    const stand = beheerDb.doc(`ladders/mp/standen/${prof.id}`);
    const [p0, s0] = [(await prof.get()).data(), (await stand.get()).data()];
    try {
      await inloggen(page, 'anna');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-profiel-btn');
      await page.fill('#profiel-hcp-input', '23');
      await page.click('button[onclick="slaProfielHcpOp()"]');
      await expect.poll(async () => (await stand.get()).data().hcp, { timeout: 15000, message: 'in de stand' }).toBe(23);
      expect((await prof.get()).data(), 'profiel: alleen hcp').toEqual({ ...p0, hcp: 23 });
      expect((await stand.get()).data(), 'stand: alleen hcp').toEqual({ ...s0, hcp: 23 });
    } finally { await prof.set(p0); await stand.set(s0); }
  });
});

// ============================================================
//  v6.13.2 — DE TOTAALRIJ TELT EIGEN INVOER MEETEN MEE
// ------------------------------------------------------------
//  Sierk, 7 dec 2026: "Ook de score tijdens de ronde wordt niet meteen goed
//  opgeteld weergegeven. Je moet de tab verlaten en weer terug voordat deze
//  klopt." Op 6.13.1 gemeten: na een korte pauze ingetikt, werd de kaart nooit
//  opnieuw getekend en bleef de totaalrij "—". Deze proef tikt in zonder van
//  tabblad te wisselen, en kijkt ook dat het doorspringen naar het volgende
//  vakje blijft werken.
//
//  De proeven staan als laatste in de reeks. Ze maken hun spelers eerst vrij
//  (een speler kan maar in één ronde tegelijk), op eigen proefladders.
// ============================================================
test.describe('Rondescherm (v6.13.2)', () => {
  const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
  const maakVrij = async (uids) => {
    for (const d of (await beheerDb.collection('ladders').get()).docs) {
      const lopend = d.data().actievePartijen || [];
      const blijft = lopend.filter(x => !(x.spelers || []).some(sp => uids.includes(sp?.uid)));
      if (blijft.length !== lopend.length) await d.ref.update({ actievePartijen: blijft });
    }
  };
  const proefLadder = async (L, uids) => {
    await beheerDb.doc(`ladders/${L}`).set({ naam: L, spelerIds: uids, uitslagen: [], actievePartijen: [],
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    for (const [i, u] of uids.entries()) await beheerDb.doc(`ladders/${L}/standen/${u}`).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
  };
  const startRonde = async (page, L, tegen, speltype) => {
    await page.click('#nav-partij-btn');
    await page.selectOption('#partij-ladder-select', L);
    await page.selectOption('#baan-select', 'De Goyer');
    if (speltype) await page.check(`#speltype-${speltype}`);
    for (const [i, naam] of tegen.entries()) {
      const n = i + 2;
      if (n > 2) await page.click('#add-player-btn');
      await page.fill(`#player-${n}`, naam.split(' ')[0]);
      await page.locator(`#speler-lijst-${n} .speler-zoek-item`, { hasText: naam }).first().click();
      await expect(page.locator(`#slot-${n}`)).toHaveAttribute('data-speler-id', /\S/);
    }
    await page.locator('#page-partij button:has-text("Partij starten")').first().click();
    await expect(page.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
    await expect(page.locator('#scorecard-body input[type=number]').first()).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(3000);   // zoals op de baan: eerst even niets
  };
  // Selectors die ook op 6.13.1 bestaan, zodat de tegenproef het gedrag meet.
  const totaalrij = (page) => page.locator('#scorecard-body tr:last-child td');
  const puntenHole1 = (page) => page.locator('#scorecard-body tr:first-child td:last-child');

  test('RONDE-TOTAAL: matchplay — eigen invoer telt meteen mee, zonder tabwissel', async ({ page }) => {
    test.setTimeout(150000);
    const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'totaalproef';
    await maakVrij([cees, coen]);
    await proefLadder(L, [cees, coen]);
    try {
      await inloggen(page, 'cees');
      await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
      await startRonde(page, L, ['Coen Coordinator']);
      const invoer = page.locator('#scorecard-body input[type=number]');
      await invoer.nth(0).fill('5');
      await expect(totaalrij(page).nth(1), 'mijn totaal meteen 5').toHaveText('5', { timeout: 2000 });
      await expect(totaalrij(page).nth(2), 'die van Coen nog leeg').toHaveText('—');
      expect(await page.evaluate(() => document.activeElement?.id), 'het volgende vakje heeft de focus')
        .toBe(await invoer.nth(1).getAttribute('id'));
      await invoer.nth(1).fill('4');
      await expect(totaalrij(page).nth(2), 'Coen meteen 4').toHaveText('4', { timeout: 2000 });
      await page.waitForTimeout(2000);
      await invoer.nth(2).fill('6');
      await expect(totaalrij(page).nth(1), 'na hole 2 meteen 11').toHaveText('11', { timeout: 2000 });
      await invoer.nth(2).fill('');
      await expect(totaalrij(page).nth(1), 'score weggehaald: weer 5').toHaveText('5', { timeout: 2000 });
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });

  test('RONDE-TOTAAL: Amerikaantje — punten per hole en het puntentotaal meteen, zonder tabwissel', async ({ page }) => {
    test.setTimeout(150000);
    const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator'), anna = await uidVan('Anna Speler');
    const L = 'totaalproef2';
    await maakVrij([cees, coen, anna]);
    await proefLadder(L, [cees, coen, anna]);
    try {
      await inloggen(page, 'cees');
      await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
      await startRonde(page, L, ['Coen Coordinator', 'Anna Speler'], 'amerikaantje');
      const invoer = page.locator('#scorecard-body input[type=number]');
      await expect(puntenHole1(page), 'nog geen punten').toHaveText('—');
      await invoer.nth(0).fill('4');
      await invoer.nth(1).fill('5');
      await invoer.nth(2).fill('7');
      await expect(puntenHole1(page), 'punten van hole 1 meteen').toHaveText(/^\d+(\.\d+)?-\d+(\.\d+)?-\d+(\.\d+)?$/, { timeout: 2000 });
      const hole1 = await puntenHole1(page).innerText();
      await expect(totaalrij(page).nth(4), 'het puntentotaal = hole 1').toHaveText(hole1, { timeout: 2000 });
      await expect(totaalrij(page).nth(1), 'en de slagen').toHaveText('4');
      // Hole 2 na een pauze: hier bleef het op 6.13.1 staan.
      await page.waitForTimeout(3000);
      await invoer.nth(3).fill('6');
      await invoer.nth(4).fill('4');
      await invoer.nth(5).fill('5');
      const puntenHole2 = page.locator('#scorecard-body tr:nth-child(2) td:last-child');
      await expect(puntenHole2, 'punten van hole 2 meteen').toHaveText(/^\d+(\.\d+)?-\d+(\.\d+)?-\d+(\.\d+)?$/, { timeout: 2000 });
      const som = (a, b) => a.split('-').map((x, i) => Number(x) + Number(b.split('-')[i])).join('-');
      await expect(totaalrij(page).nth(4), 'het puntentotaal = hole 1 + hole 2')
        .toHaveText(som(hole1, await puntenHole2.innerText()), { timeout: 2000 });
      await expect(totaalrij(page).nth(1), 'en de slagen: 4 + 6').toHaveText('10', { timeout: 2000 });
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });
});

// ============================================================
//  v6.14.0 (evaluatie 7 dec 2026) — SCORE-INVOER, WACHT OP BEREIK, GEEN BEREIK
// ------------------------------------------------------------
//  A: "10" werd op 6.13.3 een 1 in het eigen vakje en een 0 bij de
//     tegenstander (gemeten). B: zonder bereik toont de app nu welke scores
//     nog niet verzonden zijn, en sluit hij niet af voordat alles bij de
//     server is. C: zonder bereik een gewone zin in plaats van "internal".
//  Eigen proefladders; de spelers worden eerst vrijgemaakt (een speler kan
//  maar in één ronde tegelijk), net als bij RONDE-TOTAAL.
// ============================================================
test.describe('Evaluatie (v6.14.0)', () => {
  const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
  const maakVrij = async (uids) => {
    for (const d of (await beheerDb.collection('ladders').get()).docs) {
      const lopend = d.data().actievePartijen || [];
      const blijft = lopend.filter(x => !(x.spelers || []).some(sp => uids.includes(sp?.uid)));
      if (blijft.length !== lopend.length) await d.ref.update({ actievePartijen: blijft });
    }
  };
  const proefLadder = async (L, uids) => {
    await beheerDb.doc(`ladders/${L}`).set({ naam: L, spelerIds: uids, uitslagen: [], actievePartijen: [],
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    for (const [i, u] of uids.entries()) await beheerDb.doc(`ladders/${L}/standen/${u}`).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
  };
  const kiesTegenstander = async (page, L, naam) => {
    await page.click('#nav-partij-btn');
    await page.selectOption('#partij-ladder-select', L);
    await page.selectOption('#baan-select', 'De Goyer');
    await page.fill('#player-2', naam.split(' ')[0]);
    await page.locator('#speler-lijst-2 .speler-zoek-item', { hasText: naam }).first().click();
    await expect(page.locator('#slot-2')).toHaveAttribute('data-speler-id', /\S/);
  };
  const startRonde = async (page, L, naam) => {
    await kiesTegenstander(page, L, naam);
    await page.locator('#page-partij button:has-text("Partij starten")').first().click();
    await expect(page.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
    await expect(page.locator('#scorecard-body input[type=number]').first()).toBeVisible({ timeout: 20000 });
  };
  const scoresOpServer = async (L) => {
    const p = (await beheerDb.collection(`ladders/${L}/partijen`).get()).docs[0];
    const uit = {};
    if (p) for (const d of (await p.ref.collection('scores').get()).docs) uit[d.id] = d.data().holes || {};
    return { partijId: p?.id, uit };
  };

  test('SCORE-INVOER: "10" blijft 10, een 1 wacht even, een 0 wordt niet opgeslagen', async ({ page }) => {
    test.setTimeout(150000);
    const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'invoerproef';
    await maakVrij([cees, coen]); await proefLadder(L, [cees, coen]);
    try {
      await inloggen(page, 'cees');
      await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
      await startRonde(page, L, 'Coen Coordinator');
      const v = page.locator('#scorecard-body input[type=number]');
      await v.nth(0).click();
      await page.keyboard.type('10');
      await expect(v.nth(0), 'mijn vakje houdt 10').toHaveValue('10');
      await expect(v.nth(1), 'het vakje van Coen blijft leeg').toHaveValue('');
      expect(await page.evaluate(() => document.activeElement?.id), 'de cursor staat bij Coen').toBe(await v.nth(1).getAttribute('id'));
      await page.keyboard.type('1');
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => document.activeElement?.id), 'na een 1 wacht de cursor nog').toBe(await v.nth(1).getAttribute('id'));
      await page.waitForTimeout(1300);
      expect(await page.evaluate(() => document.activeElement?.id), 'na de pauze springt hij door').toBe(await v.nth(2).getAttribute('id'));
      await page.keyboard.type('0');
      await expect(v.nth(2), 'een 0 wordt leeggemaakt').toHaveValue('');
      await page.keyboard.type('12');
      await expect(v.nth(2), 'en 12 kan').toHaveValue('12');
      await expect.poll(async () => { const u = (await scoresOpServer(L)).uit; return [u[cees]?.['0'], u[coen]?.['0'], u[cees]?.['1']]; },
        { timeout: 15000, message: 'op de server: 10, 1 en 12' }).toEqual([10, 1, 12]);
      await expect(page.locator('#scorecard-body tr:last-child td').nth(1), 'totaal Cees 22').toHaveText('22');
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });

  test('WACHT-OP-BEREIK: zonder bereik zichtbaar, niet afsluiten, daarna wel en met alle scores', async ({ browser }) => {
    test.setTimeout(200000);
    const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'bereikproef';
    await maakVrij([cees, coen]); await proefLadder(L, [cees, coen]);
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    page.on('dialog', d => d.accept());
    try {
      await inloggen(page, 'cees');
      await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
      await startRonde(page, L, 'Coen Coordinator');
      const v = page.locator('#scorecard-body input[type=number]');
      await v.nth(0).fill('4'); await v.nth(1).fill('5');
      await page.waitForTimeout(4500);
      await expect(page.locator('#score-verzendstatus'), 'met bereik geen melding').toBeHidden();
      await ctx.setOffline(true);
      await v.nth(2).fill('3');
      await page.waitForTimeout(1500);
      await expect(page.locator('#score-verzendstatus'), 'niet meteen (geen vals alarm)').toBeHidden();
      await expect(page.locator('#score-verzendstatus'), 'na 3 s: wacht op bereik').toContainText('Wacht op bereik', { timeout: 8000 });
      await expect(v.nth(2), 'dat vakje heeft de wachtrand').toHaveClass(/score-wacht/);
      // Afsluiten zonder bereik: niet doen, en dat zeggen.
      await page.click('#ronde-afsluiten-btn');
      await expect(page.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await page.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect(page.locator('#toast'), 'de melding').toContainText('Geen bereik — je scores staan veilig', { timeout: 30000 });
      const { partijId } = await scoresOpServer(L);
      expect((await beheerDb.doc(`ladders/${L}/partijen/${partijId}`).get()).data()?.status ?? 'actief', 'de partij loopt nog').not.toBe('afgerond');
      // Bereik terug: de melding gaat weg en afsluiten lukt, met de score van zonder bereik.
      await ctx.setOffline(false);
      await expect(page.locator('#toast'), 'v6.19.2: Geen bereik verdwijnt meteen').not.toHaveClass(/show/, { timeout: 3000 });
      await expect(page.locator('#score-verzendstatus'), 'bereik terug: melding weg').toBeHidden({ timeout: 20000 });
      await expect(v.nth(2)).not.toHaveClass(/score-wacht/);
      await page.click('#ronde-afsluiten-btn').catch(() => {});
      if (!(await page.locator('#modal-uitslag.open').count())) await page.click('#ronde-afsluiten-btn');
      await expect(page.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await page.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect.poll(async () => (await beheerDb.doc(`ladders/${L}/partijen/${partijId}`).get()).data()?.status,
        { timeout: 30000, message: 'nu afgerond' }).toBe('afgerond');
      const kaart = (await beheerDb.doc(`uitslagen/${partijId}`).get()).data() || {};
      expect(kaart.scores?.[cees]?.slice(0, 2), 'de score van zonder bereik staat op de scorekaart').toEqual([4, 3]);
    } finally {
      await ctx.close();
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });

  // ============================================================
  //  v6.15.1 (8 dec 2026) — FIRESTORE ZET ZICHZELF STIL OP DE IPHONE
  // ------------------------------------------------------------
  //  Sierk, op de baan: "Wacht op bereik — 3 scores nog niet verzonden" met
  //  5G; na opnieuw openen waren ze weg. Firestore stopt bij `pagehide` op
  //  alles wat zich als iPhone-Safari meldt (zie js/config.js). De browser
  //  doet zich hier voor als iPhone-Safari; dezelfde stappen gaven op 6.15.0
  //  een geweigerde score die na herladen weg was, of een melding die bleef
  //  staan (gemeten 8 dec, ~/meting-pagehide-6.15.0).
  // ============================================================
  const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
  const naarRonde = async (page) => {
    await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
    await page.click('#nav-ronde-btn');
  };
  for (const moment of ['vóór het versturen', 'net na het versturen', 'na het versturen, dan een nieuwe score']) {
    test(`IPHONE-PAGEHIDE: ${moment} — niets blijft hangen, niets gaat verloren`, async ({ browser }) => {
      test.setTimeout(200000);
      const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
      const L = 'iphoneproef';
      await maakVrij([cees, coen]); await proefLadder(L, [cees, coen]);
      const ctx = await browser.newContext({ userAgent: IPHONE_UA }); const page = await ctx.newPage();
      page.on('dialog', d => d.accept());
      const pagehide = (d) => page.evaluate((d) => new Promise(r => setTimeout(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); r();
      }, d)), d);
      try {
        await inloggen(page, 'cees');
        await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
        await startRonde(page, L, 'Coen Coordinator');
        const v = page.locator('#scorecard-body input[type=number]');
        await v.nth(0).fill('4');
        await expect.poll(async () => (await scoresOpServer(L)).uit[cees]?.['0'], { timeout: 15000 }).toBe(4);
        if (moment.startsWith('na het versturen')) { await pagehide(0); await page.waitForTimeout(500); }
        // Drie scores snel achter elkaar, zoals bij Sierk op hole 1.
        await page.evaluate((d) => {
          const vak = i => document.querySelectorAll('#scorecard-body input[type=number]')[i];
          const tik = (i, w) => { const el = vak(i); el.value = w; el.dispatchEvent(new Event('input', { bubbles: true })); };
          tik(2, '5'); setTimeout(() => tik(3, '3'), 150); setTimeout(() => tik(2, '6'), 300);
          if (d !== null) setTimeout(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          }, 300 + d);
        }, moment === 'vóór het versturen' ? 380 : moment === 'net na het versturen' ? 401 : null);
        await expect.poll(async () => { const u = (await scoresOpServer(L)).uit; return [u[cees]?.['1'], u[coen]?.['1']]; },
          { timeout: 15000, message: 'beide scores op de server' }).toEqual([6, 3]);
        await page.waitForTimeout(4000);
        await expect(page.locator('#score-verzendstatus'), 'geen melding die blijft staan').toBeHidden();
        await expect(page.locator('#toast'), 'geen "kon niet worden opgeslagen"').not.toContainText('kon niet worden opgeslagen');
        const spoor = await page.evaluate(() => JSON.parse(localStorage.getItem('goyer_pagehide') || 'null'));
        expect(spoor?.aantal, 'het signaal is tegengehouden en dat staat in het spoor').toBeGreaterThanOrEqual(1);
        await page.reload();
        await naarRonde(page);
        await expect(v.nth(2), 'na opnieuw openen staat hij er nog').toHaveValue('6', { timeout: 20000 });
        await expect(v.nth(3)).toHaveValue('3');
      } finally {
        await ctx.close();
        await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
      }
    });
  }

  // v6.15.2: de proef SCORERESERVE is weg, met de reservekopie (besluit
  // Sierk 8 dec 2026: één bron, BESLUITEN.md).

  for (const wanneer of ['vóór het intikken', 'net na het intikken']) {
    test(`VASTGELOPEN: verbinding dicht ${wanneer} — de app laadt zichzelf opnieuw en daarna komt een score gewoon aan`, async ({ browser }) => {
      test.setTimeout(200000);
      const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
      const L = 'vastgelopenproef';
      await maakVrij([cees, coen]); await proefLadder(L, [cees, coen]);
      const ctx = await browser.newContext(); const page = await ctx.newPage();
      page.on('dialog', d => d.accept());
      try {
        await inloggen(page, 'cees');
        await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
        await startRonde(page, L, 'Coen Coordinator');
        const v = page.locator('#scorecard-body input[type=number]');
        await v.nth(0).fill('4');
        await expect.poll(async () => (await scoresOpServer(L)).uit[cees]?.['0'], { timeout: 15000 }).toBe(4);
        // De verbinding van de app met de database dichtzetten, zoals Firestore
        // dat op de iPhone zelf deed (dezelfde toestand: "already terminated").
        await page.evaluate(async (d) => {
          const { db } = await import(new URL('js/config.js', location.href).href);
          const { terminate } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js');
          window.__merk = 'zelfde pagina';
          const vak = document.querySelectorAll('#scorecard-body input[type=number]')[2];
          if (d === null) { await terminate(db); vak.value = '6'; vak.dispatchEvent(new Event('input', { bubbles: true })); }
          else { vak.value = '6'; vak.dispatchEvent(new Event('input', { bubbles: true })); setTimeout(() => terminate(db), d); }
        }, wanneer === 'vóór het intikken' ? null : 401);
        await expect.poll(() => page.evaluate(() => window.__merk || 'herladen').catch(() => 'herladen'),
          { timeout: 30000, message: 'de app laadt zichzelf opnieuw' }).toBe('herladen');
        // v6.19.2: de app staat na het herstel vanzelf weer op Ronde; de ladder
        // wordt getekend zodra je dat tabblad opent.
        await expect(page.locator('#toast')).toContainText('Kijk of je laatste score er staat', { timeout: 30000 });
        await expect(page.locator('#page-ronde'), 'vanzelf terug op Ronde').toHaveClass(/active/);
        await page.click(`nav button[onclick*="showPage('ladder'"]`);
        await naarRonde(page);
        // v6.15.2: geen eigen reservekopie meer. Wat na het herladen niet in
        // beeld staat, tik je opnieuw in; dat moet dan gewoon aankomen.
        await expect(v.nth(0), 'wat al op de server stond, staat er weer').toHaveValue('4', { timeout: 20000 });
        await v.nth(2).fill('7');
        await expect.poll(async () => (await scoresOpServer(L)).uit[cees]?.['1'], { timeout: 30000, message: 'de nieuwe score komt aan' }).toBe(7);
        await page.waitForTimeout(4000);
        await expect(page.locator('#score-verzendstatus'), 'geen melding die blijft staan').toBeHidden();
        expect(await page.evaluate(() => [localStorage.getItem('goyer_scorereserve'), localStorage.getItem('goyer_scorereserve_spoor')]),
          'geen reservekopie op het toestel').toEqual([null, null]);
      } finally {
        await ctx.close();
        await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
      }
    });
  }

  // v6.19.2: Firestore valt soms om als het bereik terugkomt. De crash zelf is
  // niet op bestelling te maken; hier het herstel dat erop volgt.
  test('HERSTEL-NA-CRASH: opnieuw laden, terug op Ronde, melding, en de score van zonder bereik komt aan', async ({ browser }) => {
    test.setTimeout(150000);
    const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'herstelproef';
    await maakVrij([cees, coen]); await proefLadder(L, [cees, coen]);
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    try {
      await inloggen(page, 'cees');
      await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
      await startRonde(page, L, 'Coen Coordinator');
      await ctx.setOffline(true);
      await page.locator('#scorecard-body input[type=number]').nth(0).fill('4');
      await page.waitForTimeout(3000);
      // Zo komt een echte crash binnen (gemeten): als losse fout op de pagina.
      await page.evaluate(() => { setTimeout(() => { throw new Error('FIRESTORE (10.12.0) INTERNAL ASSERTION FAILED: Unexpected state'); }); });
      // Zonder bereik herladen gaf een leeg scherm: dus wachten, en dat zeggen.
      await expect(page.locator('#toast')).toContainText('laadt opnieuw zodra het er is');
      await page.waitForTimeout(4000);
      await expect(page.locator('#scorecard-body input[type=number]').nth(0), 'nog hetzelfde scherm').toHaveValue('4');
      await ctx.setOffline(false);
      await expect(page.locator('#toast'), 'zegt wat er gebeurde').toContainText('Kijk of je laatste score er staat', { timeout: 30000 });
      await expect(page.locator('#page-ronde'), 'terug op Ronde').toHaveClass(/active/);
      await expect(page.locator('#scorecard-body input[type=number]').nth(0), 'de score staat er').toHaveValue('4', { timeout: 20000 });
      await expect.poll(async () => (await scoresOpServer(L)).uit[cees]?.[0], { timeout: 30000, message: 'en is bij de server' }).toBe(4);
    } finally { await ctx.close(); await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`)); }
  });

  test('GEEN-BEREIK: een partij starten zonder bereik zegt dat in gewone woorden', async ({ browser }) => {
    test.setTimeout(120000);
    const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'geenbereikproef';
    await maakVrij([cees, coen]); await proefLadder(L, [cees, coen]);
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    try {
      await inloggen(page, 'cees');
      await expect(page.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
      await kiesTegenstander(page, L, 'Coen Coordinator');
      await ctx.setOffline(true);
      await page.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(page.locator('#toast.show'), 'een gewone zin').toContainText('Geen bereik — probeer het zo opnieuw', { timeout: 20000 });
      await expect(page.locator('#toast')).not.toContainText('internal');
    } finally {
      await ctx.close();
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });
});

// ============================================================
//  v6.15.0 — DE KAARTCONTROLE VAN HET TOERNOOI, OOK IN DE LADDER
// ------------------------------------------------------------
//  Sierk, 8 dec 2026: een verschil tussen twee invullers moet duidelijk
//  zichtbaar zijn; "Ga nu niet iets anders bedenken" (de toernooikaart doet
//  het al), en "1b": alleen rood bij een verschil. Twee toestellen, echte
//  invoer, met de regels aan.
// ============================================================
test.describe('Kaartcontrole (v6.15.0)', () => {
  test('VERSCHIL: twee invullers, ander getal = rood bij beiden, afsluiten dicht tot het klopt', async ({ browser }) => {
    test.setTimeout(200000);
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'verschilproef';
    for (const d of (await beheerDb.collection('ladders').get()).docs) {
      const lopend = d.data().actievePartijen || [];
      const blijft = lopend.filter(x => !(x.spelers || []).some(sp => [cees, coen].includes(sp?.uid)));
      if (blijft.length !== lopend.length) await d.ref.update({ actievePartijen: blijft });
    }
    await beheerDb.doc(`ladders/${L}`).set({ naam: L, spelerIds: [cees, coen], uitslagen: [], actievePartijen: [],
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1 } });
    for (const [i, u] of [cees, coen].entries()) await beheerDb.doc(`ladders/${L}/standen/${u}`).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
    const ca = await browser.newContext(), cb = await browser.newContext();
    const a = await ca.newPage(), b = await cb.newPage();
    a.on('dialog', d => d.accept()); b.on('dialog', d => d.accept());
    try {
      await inloggen(a, 'cees');
      await expect(a.locator('#ladder-list-mp')).toContainText('Bram Speler', { timeout: 25000 });
      await a.click('#nav-partij-btn');
      await a.selectOption('#partij-ladder-select', L);
      await a.selectOption('#baan-select', 'De Goyer');
      await a.fill('#player-2', 'Coen');
      await a.locator('#speler-lijst-2 .speler-zoek-item', { hasText: 'Coen Coordinator' }).first().click();
      await expect(a.locator('#slot-2')).toHaveAttribute('data-speler-id', /\S/);
      await a.locator('#page-partij button:has-text("Partij starten")').first().click();
      await expect(a.locator('#page-ronde')).toHaveClass(/active/, { timeout: 20000 });
      await inloggen(b, 'coord');
      await expect(b.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await b.click('#nav-ronde-btn');
      await expect(b.locator(`#score-${cees}-0`)).toBeVisible({ timeout: 20000 });
      await a.waitForTimeout(2000);
      const vak = (p, h) => p.locator(`#score-${cees}-${h}`);

      // Hole 1: allebei 4 — geen verschil.
      await vak(a, 0).fill('4'); await vak(b, 0).fill('4');
      await a.waitForTimeout(4000);
      for (const p of [a, b]) {
        await expect(vak(p, 0), 'hetzelfde getal: geen rood').not.toHaveClass(/t-cel-rood/);
        await expect(p.locator('#score-verschil-melding'), 'geen regel').toBeHidden();
      }
      // Hole 2: Cees 5, Coen 6 — verschil, bij allebei zichtbaar.
      await vak(a, 1).fill('5'); await vak(b, 1).fill('6');
      for (const p of [a, b]) {
        await expect(vak(p, 1), 'ander getal: rood').toHaveClass(/t-cel-rood/, { timeout: 15000 });
        await expect(p.locator('#score-verschil-melding')).toContainText(/1 verschil \(hole 2 bij Cees/, { timeout: 15000 });
      }
      await expect(vak(a, 1), 'Cees ziet zijn eigen getal').toHaveValue('5');
      await expect(vak(b, 1), 'Coen ziet zijn eigen getal').toHaveValue('6');
      // Afsluiten kan niet zolang het verschil er staat.
      await a.click('#ronde-afsluiten-btn');
      await expect(a.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await expect(a.locator('#modal-verschil'), 'ook in het afsluitvenster').toContainText('1 verschil');
      await a.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect(a.locator('#toast.show')).toContainText('Eerst het verschil oplossen', { timeout: 10000 });
      const pid = (await beheerDb.collection(`ladders/${L}/partijen`).get()).docs[0].id;
      expect((await beheerDb.doc(`ladders/${L}/partijen/${pid}`).get()).data()?.status ?? 'actief', 'de partij loopt nog').not.toBe('afgerond');
      await a.click('#modal-uitslag button:has-text("Terug")');
      // Opgelost: Cees tikt ook 6 — bij allebei weg.
      await vak(a, 1).fill('6');
      for (const p of [a, b]) {
        await expect(vak(p, 1), 'opgelost: geen rood').not.toHaveClass(/t-cel-rood/, { timeout: 15000 });
        await expect(p.locator('#score-verschil-melding')).toBeHidden({ timeout: 15000 });
      }
      // Nu lukt afsluiten. (Coen heeft zelf geen scores: gelijke stand, dus
      // het venster vraagt eerst om de winnaar.)
      await a.click('#ronde-afsluiten-btn');
      await expect(a.locator('#modal-uitslag')).toHaveClass(/open/, { timeout: 10000 });
      await expect(a.locator('#modal-verschil'), 'geen verschil meer in het venster').toBeHidden();
      if (await a.locator('#win-0-A').count()) await a.click('#win-0-A');
      await a.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect.poll(async () => (await beheerDb.doc(`ladders/${L}/partijen/${pid}`).get()).data()?.status,
        { timeout: 30000, message: 'nu afgerond' }).toBe('afgerond');
    } finally {
      await ca.close(); await cb.close();
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });

  // ============================================================
  //  v6.17.0 — UITSLAG INVULLEN, MET ECHTE KLIKKEN
  // ------------------------------------------------------------
  //  Een gewone speler vult op zijn telefoon een partij met twee tegenstanders
  //  in: "Klopt dit?" toont ze in de volgorde waarin ze beslist zijn, pas na
  //  Bevestigen verandert de stand, en daarna komt Ladderwijzigingen.
  // ============================================================
  test('UITSLAG INVULLEN: speler, twee tegenstanders, Klopt dit?, daarna Ladderwijzigingen', async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width: 390, height: 844 });
    const foto = async (n) => { if (process.env.FOTOMAP) await page.screenshot({ path: `${process.env.FOTOMAP}/${n}.png` }); };
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const anna = await uidVan('Anna Speler'), bram = await uidVan('Bram Speler'), cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'invulproef';
    const start = Date.now() - 3600000;
    const volgorde = [coen, bram, cees, anna];
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Invulproef', spelerIds: volgorde, actievePartijen: [], uitslagen: [], standVersie: 1,
      seizoen: { naam: 'Proef', start },
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, inactiviteitAan: false, frequentieBonusAan: false, diversiteitsBonusAan: false, zonderPartijenOnderaan: false } });
    await beheerDb.doc(`ladders/${L}/gebeurtenissen/g1`).set({ nr: 1, op: start, soort: 'seizoen', stand: volgorde.map((uid, i) => ({ uid, rank: i + 1, partijen: 0, gewonnen: 0 })) });
    for (const [i, uid] of volgorde.entries()) await beheerDb.doc(`ladders/${L}/standen/${uid}`).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
    const stand = async () => (await beheerDb.collection(`ladders/${L}/standen`).get()).docs.map(d => [d.id, d.data().rank]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
    try {
      await inloggen(page, 'anna');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-uitslagen-btn');
      await page.click('#uitslag-invullen-knop');
      await expect(page.locator('#modal-uitslag-invullen')).toHaveClass(/open/);
      await page.selectOption('#ui-ladder', L);
      await expect(page.locator('[data-ui-veld="winnaar"][data-ui-regel="0"]'), 'de speler staat zelf al ingevuld').toHaveValue(anna);
      await page.click('#ui-verder');
      await expect(page.locator('#ui-bevestig'), 'zonder tegenstander niet verder').toHaveCount(0);
      await page.selectOption('[data-ui-veld="verliezer"][data-ui-regel="0"]', bram);
      await page.selectOption('[data-ui-veld="score"][data-ui-regel="0"]', '1 up');
      await page.click('#ui-erbij');
      await page.selectOption('[data-ui-veld="winnaar"][data-ui-regel="1"]', cees);
      await page.selectOption('[data-ui-veld="verliezer"][data-ui-regel="1"]', anna);
      await page.selectOption('[data-ui-veld="score"][data-ui-regel="1"]', '5&4');
      await foto('1-invullen');
      const breed = await page.evaluate(() => { const m = document.querySelector('#uitslag-invullen-inhoud'); return m.scrollWidth - m.clientWidth; });
      expect(breed, 'niets valt buiten het venster').toBeLessThanOrEqual(0);
      await page.click('#ui-verder');
      const klopt = page.locator('#ui-klopt');
      await expect(klopt).toContainText('1. Cees Speler won van Anna Speler met 5&4');
      await expect(klopt, '1 up valt op de laatste hole').toContainText('2. Anna Speler won van Bram Speler met 1 up');
      await expect(page.locator('#uitslag-invullen-inhoud')).toContainText('Bij bevestigen telt deze partij mee voor de ladder.');
      await foto('2-klopt-dit');
      expect(await stand(), 'vóór Bevestigen verandert er niets').toEqual(volgorde);
      await page.click('#ui-terug');
      await expect(page.locator('[data-ui-veld="score"][data-ui-regel="0"]'), 'Terug bewaart de invoer').toHaveValue('1 up');
      await page.click('#ui-verder');
      await page.click('#ui-bevestig');
      await expect(page.locator('#modal-ladder-result')).toHaveClass(/open/, { timeout: 25000 });
      await expect(page.locator('#modal-uitslag-invullen')).not.toHaveClass(/open/);
      await expect(page.locator('#ladder-changes')).toContainText('Anna Speler');
      await foto('3-ladderwijzigingen');
      const na = await stand();
      expect(na, 'de stand is veranderd').not.toEqual(volgorde);
      const logb = (await beheerDb.collection(`ladders/${L}/gebeurtenissen`).where('soort', '==', 'partij').get()).docs.map(d => d.data());
      expect(logb.map(x => [x.door, x.ingevuld]), 'in het logboek staat wie het invulde').toEqual([[anna, true]]);
      await page.click('#modal-ladder-result .btn-primary');
      await page.click('#nav-uitslagen-btn');
      const rij = page.locator('#uitslagen-list > div', { hasText: 'Uitslag ingevuld' }).first();
      await expect(rij).toContainText('5&4', { timeout: 20000 });
      await expect(rij.locator('button:has-text("Scorekaart")'), 'geen knop naar een kaart die er niet is').toHaveCount(0);
      await foto('4-uitslagen');
      // Nog een keer hetzelfde tweetal: tegengehouden vóór er iets verstuurd is.
      await page.click('#uitslag-invullen-knop');
      await page.selectOption('#ui-ladder', L);
      await page.selectOption('[data-ui-veld="verliezer"][data-ui-regel="0"]', bram);
      await page.click('#ui-verder');
      await expect(page.locator('#ui-bevestig'), 'staat er al').toHaveCount(0);
      expect(await stand()).toEqual(na);
    } finally {
      await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`));
    }
  });

  // ============================================================
  //  v6.26.0 — UITSLAG INVULLEN TERWIJL DE PARTIJ NOG LOOPT
  // ------------------------------------------------------------
  //  Wens Sierk, 1 jan 2027. Anna vult de uitslag in; Bram heeft de app open op
  //  Ronde. Bij hem hoort de partij vanzelf te verdwijnen (tot 6.25.0 negeerde
  //  een open app het ladderblad als de laatste lopende partij verdween).
  // ============================================================
  test('LOPENDE PARTIJ: uitslag invullen sluit hem, ook op de open telefoon van de ander', async ({ browser }) => {
    test.setTimeout(240000);
    const foto = async (p, n) => { if (process.env.FOTOMAP) await p.screenshot({ path: `${process.env.FOTOMAP}/${n}.png` }); };
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const anna = await uidVan('Anna Speler'), bram = await uidVan('Bram Speler'), cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    for (const d of (await beheerDb.collection('ladders').get()).docs) {
      const lopend = d.data().actievePartijen || [];
      const blijft = lopend.filter(p => !(p.spelers || []).some(s => [anna, bram, cees].includes(s.uid)));
      if (blijft.length !== lopend.length) await d.ref.update({ actievePartijen: blijft });
    }
    const L = 'lopendproef', start = Date.now() - 3600000, volgorde = [coen, bram, cees, anna];
    const ref = beheerDb.doc(`ladders/${L}`);
    const namen = { [anna]: 'Anna Speler', [bram]: 'Bram Speler', [cees]: 'Cees Speler' };
    const begin = Date.now() - 1800000;
    const partij = (id, ids) => {
      const spelers = ids.map(uid => ({ uid, naam: namen[uid], hcp: 10, partijHcp: 10 }));
      return { partijId: id, ladderId: L, baan: 'De Goyer', startHole: 1, speltype: 'matchplay', hcpPct: 75, timestamp: begin,
        holes: Array.from({ length: 18 }, (_, i) => ({ par: 4, si: i + 1 })), spelers,
        matchups: spelers.flatMap((a, i) => spelers.slice(i + 1).map(b => ({ id: `${a.uid}-${b.uid}`, spelerA: a, spelerB: b, hcpOntvanger: b.uid, hcpSlagen: 0 }))) };
    };
    const zetLopend = async (p) => {
      await ref.collection('partijen').doc(p.partijId).set({ ...p, status: 'actief', spelerUids: p.spelers.map(s => s.uid) });
      for (const s of p.spelers) await ref.collection('partijen').doc(p.partijId).collection('scores').doc(s.uid).set({ uid: s.uid, naam: s.naam, holes: {} });
      await ref.update({ actievePartijen: [{ ...p, scores: Object.fromEntries(p.spelers.map(s => [s.uid, Array(18).fill(null)])) }] });
    };
    await ref.set({ naam: 'Lopendproef', spelerIds: volgorde, actievePartijen: [], uitslagen: [], standVersie: 1, seizoen: { naam: 'Proef', start },
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, inactiviteitAan: false, frequentieBonusAan: false, diversiteitsBonusAan: false, zonderPartijenOnderaan: false } });
    await ref.collection('gebeurtenissen').doc('g1').set({ nr: 1, op: start, soort: 'seizoen', stand: volgorde.map((uid, i) => ({ uid, rank: i + 1, partijen: 0, gewonnen: 0 })) });
    for (const [i, uid] of volgorde.entries()) await ref.collection('standen').doc(uid).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
    await zetLopend(partij('p_lopend1', [anna, bram]));
    const ca = await browser.newContext({ viewport: { width: 390, height: 844 } }), cb = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const a = await ca.newPage(), b = await cb.newPage();
    try {
      await inloggen(a, 'anna'); await inloggen(b, 'bram');
      await expect(a.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await expect(b.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await b.click('#nav-ronde-btn');
      await expect(b.locator(`#score-${bram}-0`), 'Bram ziet de partij').toBeVisible({ timeout: 20000 });
      await a.click('#nav-uitslagen-btn');
      const vulIn = async (tegen, uitslag) => {
        await a.click('#uitslag-invullen-knop');
        await a.selectOption('#ui-ladder', L);
        await a.selectOption('[data-ui-veld="verliezer"][data-ui-regel="0"]', tegen);
        await a.selectOption('[data-ui-veld="score"][data-ui-regel="0"]', uitslag);
        await a.click('#ui-verder');
      };
      await vulIn(bram, '5&3');
      const tijd = await a.evaluate(t => { const d = new Date(t); return [d.getHours(), d.getMinutes()].map(x => String(x).padStart(2, '0')).join(':'); }, begin);
      await expect(a.locator('[data-ui-lopend]')).toHaveText(new RegExp(`^De lopende partij van (.*, )?${tijd} wordt hiermee afgesloten\\.$`));
      await foto(a, 'lopend-1');
      await a.click('#ui-terug');
      await a.fill('#ui-datum', await a.evaluate(() => { const d = new Date(Date.now() - 86400000); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-'); }));
      await a.click('#ui-verder');
      await expect(a.locator('#ui-bevestig')).toBeVisible();
      await expect(a.locator('[data-ui-lopend]'), 'een partij van gisteren raakt de lopende niet').toHaveCount(0);
      await a.click('#modal-uitslag-invullen #ui-terug');
      await a.click('#modal-uitslag-invullen button:has-text("Annuleren")');
      await vulIn(bram, '5&3');
      await a.click('#ui-bevestig');
      await expect(a.locator('#modal-ladder-result')).toHaveClass(/open/, { timeout: 25000 });
      await a.click('#modal-ladder-result .btn-primary');
      await expect(b.locator(`#score-${bram}-0`), 'bij Bram verdwijnt de partij zonder de app te heropenen').toBeHidden({ timeout: 15000 });
      await b.click('#nav-uitslagen-btn');
      await expect(b.locator('#uitslagen-list'), 'en hij ziet de uitslag').toContainText('5&3', { timeout: 15000 });
      await foto(b, 'lopend-2');
      await a.click('#nav-uitslagen-btn');
      await expect(a.locator('#actieve-partijen-list')).not.toContainText('Anna Speler');

      // Flight van drie: Bram heeft het afsluitvenster open; Anna vult haar
      // partij tegen Cees in. Zijn keuzes mogen niet bij een ander tweetal komen.
      await zetLopend(partij('p_lopend2', [anna, cees, bram]));
      await b.click('#nav-ronde-btn');
      await expect(b.locator(`#score-${bram}-0`)).toBeVisible({ timeout: 20000 });
      await b.click('#ronde-afsluiten-btn');
      await expect(b.locator('#modal-uitslag')).toHaveClass(/open/);
      for (const i of [0, 1, 2]) await b.click(`#win-${i}-A`);
      await vulIn(cees, '2&1');
      await expect(a.locator('[data-ui-lopend]')).toContainText('de anderen spelen door');
      await foto(a, 'lopend-3');
      await a.click('#ui-bevestig');
      await expect(a.locator('#modal-ladder-result')).toHaveClass(/open/, { timeout: 25000 });
      await expect.poll(async () => ((await ref.get()).data().actievePartijen || [])[0]?.matchups?.length).toBe(2);
      await b.waitForTimeout(2000);
      await b.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect(b.locator('#toast')).toContainText('De partij is net bijgewerkt', { timeout: 10000 });
      await expect(b.locator('#modal-matches > div'), 'twee partijtjes over').toHaveCount(2);
      await foto(b, 'lopend-4');
      expect((await ref.collection('partijen').doc('p_lopend2').get()).data().status, 'nog niets verstuurd').toBe('actief');
      await b.click('#win-0-B'); await b.click('#win-1-B');
      await b.click('#modal-uitslag button:has-text("Uitslag verwerken")');
      await expect.poll(async () => (await ref.collection('partijen').doc('p_lopend2').get()).data().status, { timeout: 30000 }).toBe('afgerond');
      const u = (await ref.get()).data().uitslagen.find(x => x.partijId === 'p_lopend2');
      expect(u.matchupUids.map(m => [m.a, m.b, m.winnaar]), 'Bram won van allebei').toEqual([[anna, bram, bram], [cees, bram, bram]]);
    } finally {
      await ca.close(); await cb.close();
      await beheerDb.recursiveDelete(ref);
    }
  });

  // v6.20.0: Claude zelf staat hier niet in; zijn antwoord is nagemaakt. De
  // rest (velden, volgorde, server, stand) is echt.
  test('BERICHT PLAKKEN: velden ingevuld, twijfel zelf kiezen, volgorde van het bericht, alleen de coördinator', async ({ page, browser }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width: 390, height: 844 });
    const foto = async (n) => { if (process.env.FOTOMAP) await page.screenshot({ path: `${process.env.FOTOMAP}/${n}.png` }); };
    const uidVan = async naam => (await beheerDb.collection('spelers').where('naam', '==', naam).get()).docs[0].id;
    const anna = await uidVan('Anna Speler'), bram = await uidVan('Bram Speler'), cees = await uidVan('Cees Speler'), coen = await uidVan('Coen Coordinator');
    const L = 'plakproef', start = Date.now() - 3600000, volgorde = [coen, bram, cees, anna];
    await beheerDb.doc(`ladders/${L}`).set({ naam: 'Plakproef', spelerIds: volgorde, actievePartijen: [], uitslagen: [], standVersie: 1, seizoen: { naam: 'Proef', start },
      config: { laagStijg: 4, laagZak: 2, hoogStijg: 1, hoogZak: 1, inactiviteitAan: false, frequentieBonusAan: false, diversiteitsBonusAan: false, zonderPartijenOnderaan: false } });
    await beheerDb.doc(`ladders/${L}/gebeurtenissen/g1`).set({ nr: 1, op: start, soort: 'seizoen', stand: volgorde.map((uid, i) => ({ uid, rank: i + 1, partijen: 0, gewonnen: 0 })) });
    for (const [i, uid] of volgorde.entries()) await beheerDb.doc(`ladders/${L}/standen/${uid}`).set({ rank: i + 1, partijen: 0, gewonnen: 0 });
    let gevraagd = null, antwoord = null;
    await page.route(/leesUitslagBericht/, async r => {
      if (r.request().method() === 'OPTIONS') return r.continue();
      gevraagd = r.request().postDataJSON()?.data;
      await r.fulfill({ status: antwoord ? 200 : 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(antwoord ? { result: antwoord } : { error: { status: 'FAILED_PRECONDITION', message: 'Het bericht lezen lukt nu niet. Vul de uitslag met de hand in.' } }) });
    });
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-uitslagen-btn');
      await page.click('#uitslag-invullen-knop');
      await page.selectOption('#ui-ladder', L);
      await page.click('#ui-lees');
      await expect(page.locator('#toast')).toContainText('Plak eerst een bericht');
      await page.fill('#ui-bericht', 'Anna wint van Bram met 1 up en van Cees met 5&4');
      await page.click('#ui-lees');
      await expect(page.locator('#toast'), 'lukt het niet, dan met de hand').toContainText('met de hand in', { timeout: 10000 });
      await expect(page.locator('#ui-lees')).toBeEnabled();
      await page.fill('#ui-datum', '2026-01-05');
      antwoord = { gelijk: false, uitslagen: [
        { winnaar: anna, verliezer: bram, score: '1 up', winnaarTekst: 'Anna', verliezerTekst: 'Bram' },
        { winnaar: anna, verliezer: '', score: '5&4', winnaarTekst: 'Anna', verliezerTekst: 'Cees' }] };
      await page.click('#ui-lees');
      await expect(page.locator('[data-ui-niet]')).toHaveText('Kies zelf: Cees', { timeout: 10000 });
      expect([gevraagd.ladderId, gevraagd.bericht]).toEqual([L, 'Anna wint van Bram met 1 up en van Cees met 5&4']);
      const vandaag = await page.evaluate(() => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-'); });
      await expect(page.locator('#ui-datum'), 'het moment van plakken').toHaveValue(vandaag);
      await foto('plak-1');
      const breed = await page.evaluate(() => { const m = document.querySelector('#uitslag-invullen-inhoud'); return m.scrollWidth - m.clientWidth; });
      expect(breed, 'niets valt buiten het venster').toBeLessThanOrEqual(0);
      await page.click('#ui-verder');
      await expect(page.locator('#ui-bevestig'), 'met een lege naam niet verder').toHaveCount(0);
      await page.selectOption('[data-ui-veld="verliezer"][data-ui-regel="1"]', cees);
      await expect(page.locator('[data-ui-niet]')).toHaveCount(0);
      await page.click('#ui-verder');
      await expect(page.locator('#ui-klopt'), 'de volgorde van het bericht, niet 5&4 eerst').toContainText(/1\. Anna Speler won van Bram Speler met 1 up\s*2\. Anna Speler won van Cees Speler met 5&4/);
      await foto('plak-2');
      await page.click('#ui-bevestig');
      await expect(page.locator('#modal-ladder-result')).toHaveClass(/open/, { timeout: 25000 });
      const u = (await beheerDb.doc(`ladders/${L}`).get()).data().uitslagen[0];
      expect(u.matchupUids.map(m => m.b), 'ook op de server').toEqual([bram, cees]);
      const ctx = await browser.newContext(); const p2 = await ctx.newPage();
      try {
        await inloggen(p2, 'anna');
        await expect(p2.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
        await p2.click('#nav-uitslagen-btn'); await p2.click('#uitslag-invullen-knop');
        await expect(p2.locator('#ui-datum')).toBeVisible();
        await expect(p2.locator('#ui-bericht'), 'een speler ziet het plakvak niet').toHaveCount(0);
      } finally { await ctx.close(); }
    } finally { await beheerDb.recursiveDelete(beheerDb.doc(`ladders/${L}`)); }
  });

  // ============================================================
  //  v6.18.0 — INLOGGEN MET EEN PINCODE, MET ECHTE KLIKKEN
  // ============================================================
  test('PINCODE: kiezen na wachtwoord, daarna Dag Cees met alleen cijfers, en terug naar het wachtwoord', async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width: 390, height: 844 });
    const foto = async (n) => { if (process.env.FOTOMAP) await page.screenshot({ path: `${process.env.FOTOMAP}/${n}.png` }); };
    const cees = (await beheerDb.collection('spelers').where('naam', '==', 'Cees Speler').get()).docs[0].ref;
    await cees.update({ pincode: false });
    // Ook het inlogscherm moet weg zijn: na uitloggen staat de ladder er nog achter.
    const binnen = async () => {
      await expect(page.locator('#login-scherm')).toBeHidden({ timeout: 25000 });
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
    };
    const uit = async () => { await page.click('#logout-btn'); await expect(page.locator('#login-scherm')).toBeVisible({ timeout: 15000 }); };
    try {
      await page.goto('/index.html');
      await page.waitForSelector('#login-scherm', { state: 'visible' });
      // v6.23.0 (Sierk): weet het toestel van geen pincode, dan het wachtwoord.
      await expect(page.locator('#login-pass'), 'nieuw toestel: naam en wachtwoord').toBeVisible();
      await expect(page.locator('#login-email')).toBeVisible();
      await expect(page.locator('#login-pin')).toBeHidden();
      await page.click('#login-naar-pin');
      await expect(page.locator('#login-pin'), 'wie er een heeft kan er met één tik bij').toBeVisible();
      await page.click('#login-naar-wachtwoord');
      await foto('5-nieuw-toestel');
      await inloggen(page, 'cees');
      await expect(page.locator('#modal-pincode'), 'na het wachtwoord: kies een pincode').toHaveClass(/open/, { timeout: 25000 });
      await expect(page.locator('#pincode-later')).toHaveText('Later');
      // v6.23.0: "Later" en uitloggen: dit toestel kent Cees, maar geen pincode.
      await page.click('#pincode-later');
      await uit();
      await expect(page.locator('#login-email')).toHaveValue('cees');
      await expect(page.locator('#login-pass'), 'geen pincode gekozen: wachtwoord').toBeVisible();
      await expect(page.locator('#login-pin')).toBeHidden();
      await inloggen(page, 'cees');
      await expect(page.locator('#modal-pincode')).toHaveClass(/open/, { timeout: 25000 });
      await page.fill('#pincode-1', '482913'); await page.fill('#pincode-2', '482914');
      await page.click('#pincode-opslaan');
      await expect(page.locator('#pincode-fout')).toContainText('niet gelijk');
      await page.fill('#pincode-1', '123456'); await page.fill('#pincode-2', '123456');
      await page.click('#pincode-opslaan');
      await expect(page.locator('#pincode-fout'), 'de server weigert een makkelijke code').toContainText('te makkelijk', { timeout: 15000 });
      await page.fill('#pincode-1', '482913'); await page.fill('#pincode-2', '482913');
      await foto('6-kiezen');
      await page.click('#pincode-opslaan');
      await expect(page.locator('#modal-pincode')).not.toHaveClass(/open/, { timeout: 15000 });
      await uit();
      await expect(page.locator('#login-dag'), 'het toestel onthoudt de naam').toHaveText('Dag Cees');
      await expect(page.locator('#login-email')).toBeHidden();
      await foto('7-dag-cees');
      // v6.18.1: nog eens tekenen (Firebase meldt het uitloggen later) wist niets
      await page.fill('#login-pin', '48');
      await page.evaluate(async () => { const m = await import('./js/pincode.js'); m.tekenInlogscherm(); });
      await expect(page.locator('#login-pin'), 'wat al ingetikt was blijft staan').toHaveValue('48');
      await page.fill('#login-pin', '482919'); await klikInloggen(page);
      await expect(page.locator('#login-fout')).toContainText('klopt niet', { timeout: 15000 });
      await page.fill('#login-pin', '482913'); await klikInloggen(page);
      await binnen();
      await expect(page.locator('#modal-pincode'), 'geen tweede vraag').not.toHaveClass(/open/);
      await page.click('#nav-uitslagen-btn');
      await page.click('#uitslag-invullen-knop');
      await expect(page.locator('#modal-uitslag-invullen'), 'een pincodesessie kan alles wat een speler kan').toHaveClass(/open/);
      await page.click('#modal-uitslag-invullen .btn-ghost:has-text("Annuleren")');
      await page.reload();
      await binnen();
      await uit();
      await page.click('#login-naar-wachtwoord');
      await expect(page.locator('#login-email'), 'de naam staat er al').toHaveValue('cees');
      await expect(page.locator('#login-pass')).toBeVisible();
      await page.click('#login-naar-pin');
      await page.click('#login-niet-ik');
      await expect(page.locator('#login-email'), 'iemand anders: lege naam').toHaveValue('');
      await expect(page.locator('#login-pass'), 'v6.23.0: en het wachtwoord').toBeVisible();
      await page.click('#login-naar-pin');
      await page.fill('#login-email', 'cees'); await page.fill('#login-pin', '482913'); await klikInloggen(page);
      await binnen();
    } finally {
      await beheerDb.doc(`pincodes/${cees.id}`).delete();
      await cees.update({ pincode: true });
    }
  });

  // v6.24.0 (Sierk, 30 dec 2026): kies je op de iPhone je opgeslagen wachtwoord,
  // dan komt het in het juiste veld en gaat de app open. Het invullen zelf is
  // hier nagebootst: de hele tekst in één keer (insertText).
  test('PINCODE INVULLEN: een opgeslagen wachtwoord opent de app, op het pincodescherm en op het wachtwoordscherm', async ({ page }) => {
    test.setTimeout(180000);
    const cees = (await beheerDb.collection('spelers').where('naam', '==', 'Cees Speler').get()).docs[0].ref;
    const binnen = () => expect(page.locator('#login-scherm')).toBeHidden({ timeout: 25000 });
    const uit = async () => { await page.click('#logout-btn'); await expect(page.locator('#login-scherm')).toBeVisible({ timeout: 15000 }); };
    let pogingen = 0;
    page.on('request', r => { if (/signInWithPassword|wisselPincode/.test(r.url()) && r.method() === 'POST') pogingen++; });
    try {
      await inloggen(page, 'cees'); await binnen();
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.evaluate(() => document.getElementById('modal-pincode').classList.remove('open'));
      await page.click('#nav-profiel-btn'); await page.click('#profiel-pincode-knop');
      await page.fill('#pincode-1', '482913'); await page.fill('#pincode-2', '482913'); await page.click('#pincode-opslaan');
      await expect(page.locator('#modal-pincode')).not.toHaveClass(/open/, { timeout: 15000 });
      await uit();
      await expect(page.locator('#login-dag')).toHaveText('Dag Cees');

      // Niet aangetikt, wel ingevuld (een browser die uit zichzelf invult): niet inloggen.
      pogingen = 0;
      await page.evaluate(() => { const e = document.getElementById('login-pin'); e.value = 'test1234'; e.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForTimeout(900);
      expect(pogingen, 'na uitloggen niet vanzelf weer binnen').toBe(0);
      await expect(page.locator('#login-dag')).toBeVisible();

      // Een verkeerd wachtwoord: één poging, melding, op het wachtwoordscherm, geen foute pincode.
      await page.click('#login-pin'); await page.keyboard.insertText('verkeerd-wachtwoord');
      await expect(page.locator('#login-fout')).toContainText(/onjuist/i, { timeout: 15000 });
      await expect(page.locator('#login-pass')).toBeVisible();
      await expect(page.locator('#login-email')).toHaveValue('cees');
      await page.waitForTimeout(600);
      expect(pogingen, 'één poging').toBe(1);
      expect((await beheerDb.doc(`pincodes/${cees.id}`).get()).data().fouten || 0, 'telt niet als foute pincode').toBe(0);

      // Het goede, op het pincodescherm: de app gaat open zonder op Inloggen te tikken.
      await page.click('#login-naar-pin'); await page.click('#login-pin'); await page.keyboard.insertText('test1234');
      await binnen();
      await expect(page.locator('#modal-pincode'), 'geen vraag om een nieuwe pincode').not.toHaveClass(/open/);
      await uit();
      await expect(page.locator('#login-dag'), 'daarna weer de pincode').toHaveText('Dag Cees');

      // Intikken blijft zoals het was: zes cijfers, niet meer, en zelf op Inloggen.
      pogingen = 0;
      await page.click('#login-pin'); await page.keyboard.type('48291377');
      await expect(page.locator('#login-pin')).toHaveValue('482913');
      await page.waitForTimeout(600); expect(pogingen, 'intikken logt niet vanzelf in').toBe(0);
      await klikInloggen(page); await binnen(); await uit();

      // Zes cijfers in één keer: de pincode.
      await page.click('#login-pin'); await page.keyboard.insertText('482913');
      await binnen(); await uit();

      // Het wachtwoordscherm: naam en wachtwoord ingevuld is binnen; intikken niet.
      await page.click('#login-niet-ik');
      await page.click('#login-pass'); pogingen = 0;
      await page.keyboard.insertText('test1234'); await page.waitForTimeout(600);
      expect(pogingen, 'zonder naam gebeurt er niets').toBe(0);
      await expect(page.locator('#login-fout')).toBeHidden();
      await page.fill('#login-pass', ''); await page.click('#login-email'); await page.keyboard.type('cees');
      await page.click('#login-pass'); await page.keyboard.type('test1234'); await page.waitForTimeout(600);
      expect(pogingen, 'intikken logt niet vanzelf in').toBe(0);
      await page.fill('#login-pass', ''); await page.fill('#login-email', '');
      // iOS vult beide velden vlak na elkaar; hier het wachtwoord eerst.
      await page.evaluate(() => { const zet = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
        zet('login-pass', 'test1234'); zet('login-email', 'cees'); });
      await binnen();
      expect(pogingen, 'één poging').toBe(1);
    } finally {
      await beheerDb.doc(`pincodes/${cees.id}`).delete();
      await cees.update({ pincode: true });
    }
  });

  test('PINCODE: ook voor de coördinator — kiezen in Profiel en ermee in Beheer', async ({ page }) => {
    test.setTimeout(120000);
    const coen = (await beheerDb.collection('spelers').where('naam', '==', 'Coen Coordinator').get()).docs[0].ref;
    try {
      await inloggen(page, 'coord');
      await expect(page.locator('#ladder-list-mp')).toBeVisible({ timeout: 25000 });
      await page.click('#nav-profiel-btn');
      await page.click('#profiel-pincode-knop');
      await page.fill('#pincode-1', '482913'); await page.fill('#pincode-2', '482913');
      await page.click('#pincode-opslaan');
      await expect(page.locator('#modal-pincode')).not.toHaveClass(/open/, { timeout: 15000 });
      await page.click('#logout-btn');
      await expect(page.locator('#login-dag')).toHaveText('Dag Coen');
      await page.fill('#login-pin', '482913'); await klikInloggen(page);
      await expect(page.locator('#login-scherm')).toBeHidden({ timeout: 25000 });
      await page.click('#nav-admin-btn');
      await expect(page.locator('#page-admin')).toHaveClass(/active/);
    } finally {
      await beheerDb.doc(`pincodes/${coen.id}`).delete();
      await coen.update({ pincode: true });
    }
  });
});

