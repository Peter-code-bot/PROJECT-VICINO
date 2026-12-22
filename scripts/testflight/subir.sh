#!/usr/bin/env bash
# Firma la app con la cuenta de Apple, la revisa y la sube a TestFlight.
# La llave llega en variables de entorno y se borra al terminar. La bitácora de GitHub es pública:
# de lo que contesta Apple solo se imprime el motivo.
# uso: subir.sh <VICINO.xcarchive> <número de compilación>
set -euo pipefail

ARCHIVO="$1"
NUMERO="$2"
AQUI="$(cd "$(dirname "$0")" && pwd)"
GUIA="Ver docs/TESTFLIGHT-DESDE-GITHUB.md"
umask 077
TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT

falla() {
  echo "::error::$1"
  exit 1
}
# Los renglones que explican un rechazo, sin la hora y sin repetir.
motivo() {
  echo "Lo que contestó Apple:"
  grep -rhiE '(^|[^a-z])(error:|"?(code|title|detail)"? *[=:] *")' "$@" |
    sed -E 's/^[-0-9:. ]+//; s/^ +//' | cut -c1-400 | sort -u | head -25 || true
}

for secreto in APP_STORE_CONNECT_KEY_ID APP_STORE_CONNECT_ISSUER_ID APP_STORE_CONNECT_KEY_P8; do
  [ -n "${!secreto:-}" ] || falla "Falta el secreto $secreto en el entorno app-store. $GUIA"
done
LLAVE_ID="$(tr -d '[:space:]' <<< "$APP_STORE_CONNECT_KEY_ID")"
EMISOR_ID="$(tr -d '[:space:]' <<< "$APP_STORE_CONNECT_ISSUER_ID")"
# GitHub tapa en la bitácora el secreto tal como se pegó; sin sus espacios es otro texto.
echo "::add-mask::$LLAVE_ID"
echo "::add-mask::$EMISOR_ID"
LLAVE="$TRABAJO/AuthKey_$LLAVE_ID.p8"
tr -d '\r' <<< "$APP_STORE_CONNECT_KEY_P8" > "$LLAVE"
unset APP_STORE_CONNECT_KEY_P8
openssl pkey -in "$LLAVE" -noout 2>/dev/null ||
  falla "APP_STORE_CONNECT_KEY_P8 no es el contenido completo del archivo .p8, con sus líneas BEGIN y END."

cat > "$TRABAJO/opciones.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>teamID</key><string>HPTJ743Q64</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST

echo "Firmando con la cuenta de Apple…"
if ! xcodebuild -exportArchive -archivePath "$ARCHIVO" -exportPath "$TRABAJO/ipa" \
  -exportOptionsPlist "$TRABAJO/opciones.plist" -allowProvisioningUpdates \
  -authenticationKeyPath "$LLAVE" -authenticationKeyID "$LLAVE_ID" -authenticationKeyIssuerID "$EMISOR_ID" \
  > "$TRABAJO/firma.log" 2>&1; then
  # Xcode dice «No profiles found» casi siempre; el motivo lo deja en una carpeta aparte.
  registros="$(sed -nE 's/.*"(\/[^"]+\.xcdistributionlogs)".*/\1/p' "$TRABAJO/firma.log" | tail -1)"
  dice() { grep -rqiE "$1" "$TRABAJO/firma.log" ${registros:+"$registros"}; }
  if dice "unable to authenticate"; then
    falla "Apple no reconoció la llave: los tres secretos tienen que ser de la misma llave, y la llave seguir activa. $GUIA"
  fi
  motivo "$TRABAJO/firma.log" ${registros:+"$registros"}
  if dice "cloud signing permission|cloud-managed distribution"; then
    falla "Esa llave no puede firmar: tiene que ser de equipo y con acceso Admin. $GUIA"
  fi
  falla "Apple no dejó firmar. $GUIA"
fi

IPA="$TRABAJO/ipa/App.ipa"
bash "$AQUI/revisar.sh" "$IPA" "$NUMERO"

echo "Subiendo a App Store Connect…"
# altool ha llegado a salir con 0 sin haber subido nada: además tiene que decir que subió.
if ! API_PRIVATE_KEYS_DIR="$TRABAJO" xcrun altool --upload-app --type ios --file "$IPA" \
  --api-key "$LLAVE_ID" --api-issuer "$EMISOR_ID" > "$TRABAJO/subida.log" 2>&1 ||
  ! grep -qiE "upload.* succeeded|no errors uploading" "$TRABAJO/subida.log"; then
  motivo "$TRABAJO/subida.log"
  falla "Apple no confirmó la subida. $GUIA"
fi

echo "La compilación $NUMERO ya está en App Store Connect. Apple tarda unos minutos en procesarla y después aparece en TestFlight." |
  tee -a "$GITHUB_STEP_SUMMARY"
