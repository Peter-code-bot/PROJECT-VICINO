#!/usr/bin/env bash
# TEMPORAL: se borra antes de dejar listo el PR.
# Archiva la app de iPhone sin firma y corre scripts/subir-simbolos-iphone.sh contra un Sentry
# de mentira: que elija el archivo correcto y que suba los simbolos de ese mismo binario.
set -euo pipefail
RAIZ="$(git rev-parse --show-toplevel)"; AQUI="$RAIZ/.github/prueba-simbolos"
F="$RUNNER_TEMP/simbolos"; mkdir -p "$F"
SUBIR="$RAIZ/scripts/subir-simbolos-iphone.sh"
export SENTRY_URL=http://127.0.0.1:8787

echo "== 1. sin ningun archivo de Xcode tiene que decirlo y salir con error"
if bash "$SUBIR"; then echo "OJO: no fallo"; exit 1; fi

echo "== 2. archivar"
cd "$RAIZ/apps/web"
npx cap sync ios > "$F/sync.log" 2>&1 || { tail -20 "$F/sync.log"; exit 1; }
DIA="$HOME/Library/Developer/Xcode/Archives/2026-12-22"; mkdir -p "$DIA"
ARCHIVO="$DIA/App 22-12-26, 8.00.xcarchive"
t=$SECONDS
if ! xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVO" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO archive > "$F/xcode.log" 2>&1; then
  grep -nE "error:|FAILED" "$F/xcode.log" | head -30; tail -20 "$F/xcode.log"; exit 1
fi
echo "archivado en $((SECONDS - t)) s"; ls "$ARCHIVO/dSYMs"
BINARIO="$(dwarfdump --uuid "$ARCHIVO/Products/Applications/App.app/App")"; echo "$BINARIO"

echo "== 3. un archivo mas nuevo de otra app no se sube"
OTRA="$DIA/Otra app.xcarchive"; mkdir -p "$OTRA/dSYMs"
plutil -create xml1 "$OTRA/Info.plist"
plutil -insert ApplicationProperties -dictionary "$OTRA/Info.plist"
plutil -insert ApplicationProperties.CFBundleIdentifier -string com.otra.app "$OTRA/Info.plist"
if bash "$SUBIR" "$OTRA"; then echo "OJO: acepto otra app"; exit 1; fi

echo "== 4. con el token pegado a mano"
node "$AQUI/sentry-falso.mjs" "$F/recibido.jsonl" & FALSO=$!; sleep 1
printf 'token-de-mentira\n' | bash "$SUBIR" | tee "$F/salida.txt"
kill "$FALSO"; cat "$F/recibido.jsonl"
if grep -q "token-de-mentira" "$F/salida.txt"; then echo "OJO: el token sale en pantalla"; exit 1; fi
grep -q "Bearer token-de-mentira" "$F/recibido.jsonl"
grep -q "/projects/vicino-5r/capacitor/" "$F/recibido.jsonl"
UUID="$(awk '{print tolower($2)}' <<< "$BINARIO" | head -1)"
grep -qi "$UUID" "$F/recibido.jsonl" && echo "subio los simbolos de ese binario: $UUID"

echo "== 5. si Sentry lo rechaza tiene que salir con error"
node "$AQUI/sentry-falso.mjs" "$F/rechazado.jsonl" rechaza & FALSO=$!; sleep 1
if SENTRY_TOKEN_APPS=token-de-mentira bash "$SUBIR" "$ARCHIVO"; then echo "OJO: dijo que si"; kill "$FALSO"; exit 1; fi
kill "$FALSO"
