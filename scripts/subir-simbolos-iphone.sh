#!/usr/bin/env bash
# Sube a Sentry los simbolos (dSYM) de la app de iPhone. Sin ellos, un cierre nativo llega
# sin nombres. Se corre en la Mac despues de Product > Archive:
#
#   bash scripts/subir-simbolos-iphone.sh                      el archivo mas reciente de VICINO
#   bash scripts/subir-simbolos-iphone.sh "ruta/App.xcarchive" uno concreto, aunque ya este publicado
#
# El token sale de SENTRY_TOKEN_APPS; si no existe, se pide aqui y no se ve ni se guarda.
set -euo pipefail

raiz="$(cd "$(dirname "$0")/.." && pwd)"
dato() { plutil -extract "ApplicationProperties.$1" raw "$2/Info.plist" 2>/dev/null || true; }

archivo="${1:-}"
if [ -n "$archivo" ]; then
  if [ "$(dato CFBundleIdentifier "$archivo")" != "com.vicino.mx" ]; then
    echo "Ahi no hay un archivo de VICINO: $archivo" >&2
    echo "Escribe el comando y arrastra el .xcarchive a la Terminal: ella pone la ruta." >&2
    exit 1
  fi
else
  while IFS= read -r candidato; do
    if [ "$(dato CFBundleIdentifier "$candidato")" = "com.vicino.mx" ]; then archivo="$candidato"; break; fi
  done < <(ls -dt "$HOME"/Library/Developer/Xcode/Archives/*/*.xcarchive 2>/dev/null)
fi
if [ -z "$archivo" ]; then
  echo "No encuentro un archivo de VICINO. Hazlo en Xcode con Product > Archive y repite." >&2
  exit 1
fi
if ! ls -d "$archivo"/dSYMs/*.dSYM >/dev/null 2>&1; then
  echo "Ese archivo no trae simbolos (dSYMs): $archivo" >&2
  exit 1
fi

cli="$(ls "$raiz"/node_modules/.pnpm/@sentry+cli-darwin@*/node_modules/@sentry/cli-darwin/bin/sentry-cli 2>/dev/null | tail -1 || true)"
if [ -z "$cli" ]; then
  echo "Faltan dependencias. Corre antes: node scripts/prepare-mac.mjs --install" >&2
  exit 1
fi

echo "Version $(dato CFBundleShortVersionString "$archivo") ($(dato CFBundleVersion "$archivo")): $archivo"
token="${SENTRY_TOKEN_APPS:-}"
if [ -z "$token" ]; then
  read -rsp "Pega el token de Sentry y pulsa Enter (no se ve): " token
  echo
fi

SENTRY_AUTH_TOKEN="$token" "$cli" debug-files upload --org vicino-5r --project capacitor --wait "$archivo/dSYMs"
echo "Listo: los cierres de esa version ya se leen en Sentry."
