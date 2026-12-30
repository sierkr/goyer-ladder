// ============================================================
//  pincode.js — v6.18.0 (Sierk, 22 dec 2026)
// ------------------------------------------------------------
//  Inloggen met je naam en zes cijfers die je zelf koos, naast het
//  wachtwoord. Het toestel onthoudt de naam; daarna alleen nog de cijfers.
//  De server bewaart en controleert de code (zetPincode, wisselPincode); de
//  database is voor de app dicht. Sinds v6.19.1 voor iedereen; niet op de
//  toernooipagina (die heeft een eigen pincode).
// ============================================================
import { auth, functions, httpsCallable, IS_TEST, IS_TOERNOOI_APP, loginNaamVan } from './config.js';
import { signInWithCustomToken } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { store } from './store.js';
import { toast, toonLoginFout, serverFoutTekst } from './auth.js';
import { closeModal } from './admin.js';

const ONTHOUD_SLEUTEL = 'goyer_login';   // { login, voornaam, pin }: nooit de code zelf

function _leesOnthouden() {
  try {
    const o = JSON.parse(localStorage.getItem(ONTHOUD_SLEUTEL) || 'null');
    return o && typeof o.login === 'string' && o.login ? o : null;
  } catch (_) { return null; }
}
function _onthoud(o) {
  try { o ? localStorage.setItem(ONTHOUD_SLEUTEL, JSON.stringify(o)) : localStorage.removeItem(ONTHOUD_SLEUTEL); }
  catch (_) { /* privémodus: dan elke keer de naam intikken */ }
}

const magPincode = () => !IS_TOERNOOI_APP && ['speler', 'coordinator', 'toernooileider', 'beheerder'].includes(store.huidigeBruiker?.rol) && !store.huidigeBruiker?.kijktAlsSpeler;

// ─── Het inlogscherm: 'dag' (alleen cijfers), 'pin' (naam + cijfers) of 'ww' ───
let _stand = 'ww';
const inlogStand = () => _stand;

function zetInlogStand(stand) {
  _stand = stand;
  const o = _leesOnthouden();
  const toon = (id, aan) => { const el = document.getElementById(id); if (el) el.style.display = aan ? '' : 'none'; };
  toon('login-dag', stand === 'dag');
  toon('login-naam-groep', stand !== 'dag');
  toon('login-pin-groep', stand !== 'ww');
  toon('login-ww-groep', stand === 'ww');
  toon('login-ww-vergeten', stand === 'ww');
  toon('login-naar-wachtwoord', stand !== 'ww');
  toon('login-naar-pin', stand === 'ww' && !IS_TOERNOOI_APP);
  toon('login-niet-ik', stand === 'dag');
  const voornaam = o?.voornaam || '';
  const dag = document.getElementById('login-dag'); if (dag) dag.textContent = `Dag ${voornaam}`;
  const niet = document.getElementById('login-niet-ik'); if (niet) niet.textContent = `Ik ben niet ${voornaam}`;
  const naam = document.getElementById('login-email'); if (naam && o && !naam.value) naam.value = o.login;
  const pin = document.getElementById('login-pin'); if (pin) pin.value = '';
  const fout = document.getElementById('login-fout'); if (fout) fout.style.display = 'none';
}

// Bij elk openen van het inlogscherm. De pincode alleen als het toestel weet dat
// er een is; anders het wachtwoord (Sierk, 30 dec 2026, v6.23.0 — tot dan vroeg
// een nieuw toestel iedereen om een pincode). Niet vooraf aan de server vragen
// of een naam er een heeft: dan is te raden wie een account heeft.
// v6.18.1: één keer per keer uitgelogd zijn. Na uitloggen komt de vraag twee
// keer (meteen, en als Firebase het meldt); de tweede wiste wat er al ingetikt
// was en zette een gekozen "Inloggen met wachtwoord" terug.
let _getekend = false;
function tekenInlogscherm() {
  if (_getekend) return;
  _getekend = true;
  zetInlogStand(!IS_TOERNOOI_APP && _leesOnthouden()?.pin ? 'dag' : 'ww');
}
function naarWachtwoord() { zetInlogStand('ww'); }
function naarPincode() { zetInlogStand(_leesOnthouden()?.pin ? 'dag' : 'pin'); }
function ikBenHetNiet() {
  _onthoud(null);
  document.getElementById('login-email').value = '';
  zetInlogStand('ww');
}

async function pincodeInloggen() {
  const pinEl = document.getElementById('login-pin'), knop = document.getElementById('login-knop');
  const login = _stand === 'dag' ? _leesOnthouden()?.login : document.getElementById('login-email').value.trim();
  const pin = (pinEl.value || '').trim();
  if (!login) { toonLoginFout('Vul je login in'); return; }
  if (!/^\d{6}$/.test(pin)) { toonLoginFout('De pincode bestaat uit zes cijfers'); return; }
  if (knop.disabled) return;
  knop.disabled = true;
  document.getElementById('login-fout').style.display = 'none';
  try {
    const uit = await httpsCallable(functions, 'wisselPincode')({ login, pin, isTest: IS_TEST });
    await signInWithCustomToken(auth, uit.data.customToken);
  } catch (e) {
    toonLoginFout(serverFoutTekst(e, 'Inloggen mislukt, probeer het opnieuw'));
  } finally {
    pinEl.value = '';
    knop.disabled = false;
  }
}

// ─── Na het inloggen ─────────────────────────────────────────
let _netMetWachtwoord = false;
function meldWachtwoordInlog() { _netMetWachtwoord = true; }

// `gast`: een sessie via de toernooi-pincode of een ronde-QR. Die is niet van
// dit toestel en laat de onthouden naam met rust.
function naInloggen(gast) {
  _getekend = false;
  const g = store.huidigeBruiker;
  const net = _netMetWachtwoord; _netMetWachtwoord = false;
  if (!g || gast || IS_TOERNOOI_APP) return;
  const login = loginNaamVan(g.email || '');
  if (login) _onthoud({ login, voornaam: (g.gebruikersnaam || '').split(' ')[0], pin: magPincode() && g.heeftPincode });
  if (net && magPincode() && !g.heeftPincode && !g.eersteLogin) openPincodeKiezen(true);
}

function tekenPincodeKnop() {
  const knop = document.getElementById('profiel-pincode-knop');
  if (!knop) return;
  knop.style.display = magPincode() ? '' : 'none';
  knop.textContent = store.huidigeBruiker?.heeftPincode ? 'Pincode wijzigen' : 'Pincode kiezen';
}

function openPincodeKiezen(naInlog) {
  document.getElementById('pincode-1').value = '';
  document.getElementById('pincode-2').value = '';
  document.getElementById('pincode-fout').style.display = 'none';
  document.getElementById('pincode-later').textContent = naInlog === true ? 'Later' : 'Annuleren';
  document.getElementById('modal-pincode').classList.add('open');
}

// Wat er aan twee ingetikte codes mankeert, of null. Te makkelijke codes
// weigert de server (_teMakkelijkePincode).
function pincodeFout(een, twee) {
  if (!/^\d{6}$/.test(een)) return 'Kies zes cijfers';
  if (een !== twee) return 'De pincodes zijn niet gelijk';
  return null;
}

// De gekozen code is door de server bewaard: scherm en toestel bijwerken.
function pincodeIsGezet() {
  store.huidigeBruiker.heeftPincode = true;
  naInloggen(false);
  tekenPincodeKnop();
}

async function slaPincodeOp() {
  const een = document.getElementById('pincode-1').value.trim(), twee = document.getElementById('pincode-2').value.trim();
  const foutEl = document.getElementById('pincode-fout'), knop = document.getElementById('pincode-opslaan');
  const meld = (t) => { foutEl.textContent = t; foutEl.style.display = ''; };
  const fout = pincodeFout(een, twee);
  if (fout) { meld(fout); return; }
  if (knop.disabled) return;
  knop.disabled = true;
  try {
    await httpsCallable(functions, 'zetPincode')({ pin: een, isTest: IS_TEST });
    pincodeIsGezet();
    closeModal('modal-pincode');
    toast('Pincode opgeslagen ✓');
  } catch (e) {
    meld(serverFoutTekst(e, 'Opslaan mislukt, probeer het opnieuw'));
  } finally { knop.disabled = false; }
}

Object.assign(window, { naarWachtwoord, naarPincode, ikBenHetNiet, openPincodeKiezen, slaPincodeOp });

export { tekenInlogscherm, inlogStand, pincodeInloggen, meldWachtwoordInlog, naInloggen, tekenPincodeKnop,
  pincodeFout, pincodeIsGezet, magPincode };
