#!/usr/bin/env bash
# TEMPORAL: se borra antes de dejar listo el PR.
# Arma la app de tienda con y sin el plugin de Sentry, compara los dos APK y mira que sube
# con un Sentry de mentira. Sin secretos: la llave que firma y el token nacen y mueren aqui.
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
S=app/build/outputs
# Con la memoria del repo (1 GB), que es la de la laptop donde se compila de verdad.
armar() {
  local nombre="$1" t=$SECONDS; shift
  if bash ./gradlew --console=plain "$@" > "$F/$nombre.log" 2>&1; then echo "$nombre: BUILD SUCCESSFUL en $((SECONDS - t)) s"
  else echo "$nombre: BUILD FAILED en $((SECONDS - t)) s"; grep -nE "What went wrong|^\* |error|Error|sentry" "$F/$nombre.log" | head -30; return 1; fi
}
guardar() { cp "$S/apk/release/app-release.apk" "$F/$1.apk"; cp "$S/bundle/release/app-release.aab" "$F/$1.aab"; cp "$S/mapping/release/mapping.txt" "$F/$1.map"; }
dependencias() { bash ./gradlew --console=plain -q :app:dependencies --configuration releaseRuntimeClasspath > "$F/dep-$1.txt" 2>/dev/null; }

echo "== 1. control: como esta hoy en master"
git fetch -q --depth=1 origin master
cp build.gradle "$F/raiz.gradle"; cp app/build.gradle "$F/app.gradle"
git show FETCH_HEAD:apps/web/android/build.gradle > build.gradle
git show FETCH_HEAD:apps/web/android/app/build.gradle > app/build.gradle
armar control :app:bundleRelease :app:assembleRelease; guardar control; dependencias control

echo "== 2. con el cambio, sin token"
cp "$F/raiz.gradle" build.gradle; cp "$F/app.gradle" app/build.gradle
armar sin-token :app:bundleRelease :app:assembleRelease :app:assembleDebug; guardar nuevo; dependencias nuevo
grep -iE "sentry" "$F/sin-token.log" | head -12 || true
diff "$F/dep-control.txt" "$F/dep-nuevo.txt" && echo "dependencias de la app: iguales"
grep -oE "io.sentry:[a-z-]+:[0-9.]+( -> [0-9.]+)?" "$F/dep-nuevo.txt" | sort -u

python3 - "$F" <<'PY'
import hashlib, sys, zipfile
f = sys.argv[1]
def contenido(p):
    z = zipfile.ZipFile(p)
    return {i.filename: hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()}
for tipo in ("apk", "aab"):
    a, b = contenido(f"{f}/control.{tipo}"), contenido(f"{f}/nuevo.{tipo}")
    cambios = [(n, "nuevo" if n not in a else "falta" if n not in b else "cambia") for n in sorted(set(a) | set(b)) if a.get(n) != b.get(n)]
    print(f"{tipo}: {len(a)} archivos antes, {len(b)} ahora; diferencias: {cambios}")
    dex = [n for n in a if n.endswith('.dex')]
    print(f"{tipo}: codigo identico: {all(a[n] == b.get(n) for n in dex)} ({len(dex)} dex)")
mapas = [hashlib.sha256(open(f'{f}/{n}.map', 'rb').read()).hexdigest() for n in ('control', 'nuevo')]
print("mapa de R8 identico:", mapas[0] == mapas[1])
for tipo, ruta in (("apk", "assets/sentry-debug-meta.properties"), ("aab", "base/assets/sentry-debug-meta.properties")):
    print(tipo, zipfile.ZipFile(f"{f}/nuevo.{tipo}").read(ruta).decode().strip().splitlines())
debug = zipfile.ZipFile("app/build/outputs/apk/debug/app-debug.apk").namelist()
print("la version de debug lleva la marca:", "assets/sentry-debug-meta.properties" in debug)
PY

falso() { node "$AQUI/sentry-falso.mjs" "$@" & FALSO=$!; sleep 1; }
export SENTRY_URL=http://127.0.0.1:8787
echo "== 3. con un token de mentira y un Sentry de mentira"
falso "$F/recibido.jsonl"
SENTRY_TOKEN_APPS=token-de-mentira armar con-token :app:bundleRelease
kill "$FALSO"; cat "$F/recibido.jsonl"
if grep -q "token-de-mentira" "$F/con-token.log"; then echo "OJO: el token sale en el registro de Gradle"; exit 1; fi
ID="$(unzip -p "$F/nuevo.aab" base/assets/sentry-debug-meta.properties | sed -n 's/^io.sentry.ProguardUuids=//p')"
grep -q "/projects/vicino-5r/capacitor/" "$F/recibido.jsonl"
grep -q "$ID" "$F/recibido.jsonl" && echo "lo que sube lleva el identificador que va dentro de la app: $ID"

echo "== 4. si Sentry lo rechaza"
rm -f "$S/bundle/release/app-release.aab"
falso "$F/rechazado.jsonl" rechaza
SENTRY_TOKEN_APPS=token-de-mentira armar rechazado :app:bundleRelease || true
kill "$FALSO"; ls -l "$S/bundle/release/" || true
