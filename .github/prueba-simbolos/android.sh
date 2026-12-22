#!/usr/bin/env bash
# TEMPORAL: se borra antes de dejar listo el PR.
# Que pasa si Sentry rechaza la subida: con que mensaje, si el AAB queda hecho y si se puede
# repetir solo la subida. La comparacion con y sin el plugin ya paso en la ejecucion 51076214969.
set -euo pipefail
export JAVA_HOME="$JAVA_HOME_21_X64"
RAIZ="$(git rev-parse --show-toplevel)"; AQUI="$RAIZ/.github/prueba-simbolos"
F="$RUNNER_TEMP/simbolos"; mkdir -p "$F"
cd "$RAIZ/apps/web"
npx cap sync android > "$F/sync.log" 2>&1 || { tail -20 "$F/sync.log"; exit 1; }

CLAVE="$(openssl rand -hex 16)"; echo "::add-mask::$CLAVE"
keytool -genkeypair -keystore "$RUNNER_TEMP/desechable.jks" -storepass "$CLAVE" -keypass "$CLAVE" \
  -alias prueba -dname "CN=prueba desechable" -keyalg RSA -keysize 2048 -validity 2 2>/dev/null
( umask 077; printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=prueba\nkeyPassword=%s\n' \
  "$RUNNER_TEMP/desechable.jks" "$CLAVE" "$CLAVE" > android/keystore.properties )

cd android
AAB=app/build/outputs/bundle/release/app-release.aab
falso() { node "$AQUI/sentry-falso.mjs" "$@" & FALSO=$!; sleep 1; }
export SENTRY_URL=http://127.0.0.1:8787

echo "== 1. Sentry rechaza el token"
falso "$F/rechazado.jsonl" rechaza
codigo=0; SENTRY_TOKEN_APPS=token-caducado bash ./gradlew --console=plain :app:bundleRelease > "$F/rechazado.log" 2>&1 || codigo=$?
kill "$FALSO"
echo "codigo de salida: $codigo"
echo "--- lo que ve quien compila (final del registro)"; tail -32 "$F/rechazado.log"
echo "--- peticiones que llegaron"; cat "$F/rechazado.jsonl"
if grep -q "token-caducado" "$F/rechazado.log"; then echo "OJO: el token sale en el registro"; exit 1; fi
if [ "$codigo" = 0 ]; then echo "MAL: la subida fallo y nadie se entera"; exit 1; fi
if [ -f "$AAB" ]; then ls -l "$AAB"; jarsigner -verify "$AAB" | head -2; else echo "el AAB no quedo hecho"; fi
antes="$(sha256sum "$AAB" 2>/dev/null | cut -c1-64 || true)"

echo "== 2. con un token bueno, repetir SOLO la subida"
falso "$F/repetido.jsonl"
SENTRY_TOKEN_APPS=token-nuevo bash ./gradlew --console=plain :app:uploadSentryProguardMappingsRelease > "$F/repetido.log" 2>&1 || { tail -30 "$F/repetido.log"; exit 1; }
kill "$FALSO"; tail -6 "$F/repetido.log"; cat "$F/repetido.jsonl"
ID="$(unzip -p "$AAB" base/assets/sentry-debug-meta.properties | sed -n 's/^io.sentry.ProguardUuids=//p')"
grep -q "$ID" "$F/repetido.jsonl" && echo "corresponde al AAB que ya estaba hecho: $ID"
[ "$antes" = "$(sha256sum "$AAB" | cut -c1-64)" ] && echo "y el AAB no cambio"

echo "== 3. sin token no se intenta subir nada y compila igual"
falso "$F/sin.jsonl"
bash ./gradlew --console=plain :app:bundleRelease > "$F/sin.log" 2>&1 || { tail -30 "$F/sin.log"; exit 1; }
kill "$FALSO"; tail -3 "$F/sin.log"; [ ! -s "$F/sin.jsonl" ] && echo "ninguna peticion"
