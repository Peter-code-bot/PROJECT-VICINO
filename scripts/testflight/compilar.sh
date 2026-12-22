#!/usr/bin/env bash
# Compila la app de iPhone sin firma y la empaqueta para que otra máquina la firme.
# Va después de «cap sync ios». uso: compilar.sh <número de compilación> <salida.tgz>
set -euo pipefail

NUMERO="$1"
SALIDA="$2"
[[ "$NUMERO" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]] || { echo "::error::Número de compilación inválido: $NUMERO"; exit 1; }

cd "$(dirname "$0")/../../apps/web/ios/App"
PERMISOS="App/App.entitlements"
TRABAJO="$(mktemp -d)"
ARCHIVO="$TRABAJO/VICINO.xcarchive"
APP="$ARCHIVO/Products/Applications/App.app"

xcodebuild -version
# Sin firma: firmar aquí pediría la llave de Apple y crearía un certificado nuevo en cada corrida.
if ! xcodebuild archive -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$ARCHIVO" -derivedDataPath "$TRABAJO/derivados" \
  -onlyUsePackageVersionsFromResolvedFile \
  CURRENT_PROJECT_VERSION="$NUMERO" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO \
  > "$TRABAJO/xcode.log" 2>&1; then
  grep -E "error:|FAILED" "$TRABAJO/xcode.log" | head -40 || tail -40 "$TRABAJO/xcode.log"
  exit 1
fi

# Al firmar para la tienda, Xcode conserva los permisos que el archivo ya declara. Sin este paso
# la app saldría sin avisos, sin «Continuar con Apple» y sin abrir enlaces de vicinomarket.com.
if grep -qF '$(' "$PERMISOS"; then
  echo "::error::$PERMISOS usa variables de Xcode y aquí no se sustituyen."; exit 1
fi
if [ -d "$APP/PlugIns" ]; then
  echo "::error::La app ya trae extensiones: hay que firmarlas aquí con sus propios permisos."; exit 1
fi
if [ -d "$APP/Frameworks" ]; then
  find "$APP/Frameworks" -maxdepth 1 \( -name '*.framework' -o -name '*.dylib' \) -exec codesign --force --sign - --timestamp=none {} \;
fi
codesign --force --sign - --timestamp=none --entitlements "$PERMISOS" "$APP"
codesign --verify --deep --strict "$APP"

plutil -extract CFBundleShortVersionString raw "$APP/Info.plist"
plutil -extract CFBundleVersion raw "$APP/Info.plist"
# Un .tgz porque los artefactos de GitHub pierden los enlaces y los permisos de los archivos.
tar -czf "$SALIDA" -C "$TRABAJO" VICINO.xcarchive
ls -lh "$SALIDA"
