#!/usr/bin/env bash
# Comprueba que la app firmada es la que se quiere subir. Apple acepta una app sin permisos, y
# entonces nadie recibe avisos ni puede entrar con Apple; aquí se detiene antes. También mira qué
# sitio abre: la compiló una máquina donde corre código de las dependencias.
# uso: revisar.sh <App.ipa> <número de compilación>
set -euo pipefail

IPA="$1"
NUMERO="$2"
TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT
fallas=0

exige() {
  if [ "$2" = "$3" ]; then echo "bien   $1: $2"; else echo "::error::$1: se esperaba «$3» y dice «$2»"; fallas=1; fi
}
# Un permiso de la app firmada; vacío si no lo tiene.
permiso() { plutil -extract "$1" raw -o - "$TRABAJO/permisos.plist" 2>/dev/null || true; }

unzip -q "$IPA" -d "$TRABAJO"
APP="$TRABAJO/Payload/App.app"
codesign --verify --deep --strict "$APP"
codesign -d --entitlements - --xml "$APP" > "$TRABAJO/permisos.plist" 2>/dev/null

exige "aplicación" "$(plutil -extract CFBundleIdentifier raw "$APP/Info.plist")" "com.vicino.mx"
exige "compilación" "$(plutil -extract CFBundleVersion raw "$APP/Info.plist")" "$NUMERO"
exige "sitio que abre" "$(plutil -extract server.url raw -o - "$APP/capacitor.config.json" 2>/dev/null || true)" "https://vicinomarket.com"
exige "avisos" "$(permiso 'aps-environment')" "production"
exige "Continuar con Apple" "$(permiso 'com\.apple\.developer\.applesignin.0')" "Default"
exige "enlaces de vicinomarket.com" "$(permiso 'com\.apple\.developer\.associated-domains.0')" "applinks:vicinomarket.com"
exige "sin depuración" "$(permiso 'get-task-allow')" "false"
exit "$fallas"
