#!/bin/bash
# ============================================================
#  De browserproeven — v6.22.1
# ------------------------------------------------------------
#  Gebruik, vanuit de hoofdmap van de app:
#    bash tests/browserproeven.sh zonder         alle proeven, zonder databaseregels
#    bash tests/browserproeven.sh met            de proeven die ook mét regels moeten
#    bash tests/browserproeven.sh zonder 2/3     alleen deel 2 van 3
#  GitHub draait de delen tegelijk, elk op een eigen machine met een eigen
#  database (.github/workflows/tests.yml). Eén voor één duurde dat op 23 dec 2026
#  31 minuten. Hier staat de ENIGE lijst van proeven die ook met de regels
#  draaien; alle toernooiproeven horen daar altijd bij.
# ============================================================
set -e
RONDE="$1"; DEEL="${2:+--shard=$2}"
MET_REGELS='RONDE-QR|SPELERS-QR|SPELVORM-|NIEUW SEIZOEN|STEMPEL BIJ PARTIJ|HERSTELPLEKKEN|CORRIGEREN|TWEE TEGELIJK|INSTELLINGEN TWEE|PARTIJBLAD|BEHEER-LEDEN|NAREKENEN|BETAALD:|LADDERS:|SEIZOEN DOORREKENEN|REGISTREREN|SPELERSBEHEER|BANEN:|RONDE-TOTAAL|SCORE-INVOER|WACHT-OP-BEREIK|GEEN-BEREIK|HERSTEL-NA-CRASH|BERICHT PLAKKEN|LOPENDE PARTIJ|STUUR NU|TIJD BERICHT|VERSCHIL:|EIGEN HANDICAP'
BIN=./tests/node_modules/.bin
PW="$BIN/playwright test --config=playwright.config.cjs $DEEL"
case "$RONDE" in
  zonder) CONF="";                               PROEVEN="$PW" ;;
  met)    CONF="--config firebase.regels.json";  PROEVEN="$PW app.spec -g '$MET_REGELS' && $PW toernooi.spec" ;;
  *) echo "Gebruik: bash tests/browserproeven.sh zonder|met [deel/aantal]"; exit 2 ;;
esac
export GCLOUD_PROJECT=demo-goyer
exec $BIN/firebase emulators:exec $CONF --project demo-goyer --only firestore,auth,functions "node tests/e2e/seed.cjs && $PROEVEN"
