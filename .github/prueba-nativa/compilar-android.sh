#!/usr/bin/env bash
# Arma tres APK de la app: depuracion, tienda (R8, como en el PR) y control (sin las reglas
# nuevas de R8 ni SplashSinRed). Firmados con una llave que nace y muere en este trabajo.
# TEMPORAL: ver android.mjs. uso: compilar-android.sh <carpeta de salida>
set -euo pipefail
SALIDA="$1"; mkdir -p "$SALIDA"
export JAVA_HOME="$JAVA_HOME_21_X64"
RAIZ="$(git rev-parse --show-toplevel)"
cd "$RAIZ/apps/web"
npx cap sync android
echo "archivos versionados que cambia cap sync: $(git status --porcelain | tee /dev/stderr | wc -l)"

# Solo diagnostico: registros de Capacitor y herramientas del WebView en la version de
# tienda. Es un JSON de assets; el codigo que compila y reduce R8 es el mismo.
node -e '
const fs = require("fs"), p = "android/app/src/main/assets/capacitor.config.json";
const c = JSON.parse(fs.readFileSync(p, "utf8"));
c.loggingBehavior = "production";
c.android = { ...c.android, webContentsDebuggingEnabled: true };
fs.writeFileSync(p, JSON.stringify(c, null, 2));'

# SOLO AQUI: VicinoVideo rechaza todo video, porque PluginCall.getLong devuelve null cuando el
# numero cabe en un Integer. Se lee de otra forma en esta copia para probar que R8 no rompe la
# conversion; el arreglo de verdad va aparte.
VIDEO=android/app/src/main/java/com/vicino/mx/VicinoVideoPlugin.java
sed -i -E 's/call\.getLong\("(size|offset)"\)/call.getData().optLong("\1", -1)/' "$VIDEO"
[ "$(grep -c 'optLong(' "$VIDEO")" = 2 ]

CLAVE="$(openssl rand -hex 16)"; echo "::add-mask::$CLAVE"
keytool -genkeypair -keystore "$RUNNER_TEMP/desechable.jks" -storepass "$CLAVE" -keypass "$CLAVE" \
  -alias prueba -dname "CN=prueba desechable" -keyalg RSA -keysize 2048 -validity 2 2>/dev/null
( umask 077; printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=prueba\nkeyPassword=%s\n' \
  "$RUNNER_TEMP/desechable.jks" "$CLAVE" "$CLAVE" > android/keystore.properties )

cd android
# 1 GB (gradle.properties) alcanza en la laptop con el demonio apagado; aqui sobra memoria.
armar() { bash ./gradlew --console=plain -Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g" "$@"; }
APK=app/build/outputs/apk
armar :app:assembleDebug :app:assembleRelease
cp "$APK/debug/app-debug.apk" "$SALIDA/debug.apk"
cp "$APK/release/app-release.apk" "$SALIDA/tienda.apk"
cp app/build/outputs/mapping/release/mapping.txt "$SALIDA/tienda-mapping.txt"

echo "# control: sin reglas propias" > app/proguard-rules.pro
sed -i '/addWebViewListener(new SplashSinRed(bridge));/d' app/src/main/java/com/vicino/mx/MainActivity.java
[ "$(git diff --name-only | grep -cE 'proguard-rules.pro|MainActivity.java')" = 2 ]
armar :app:assembleRelease
cp "$APK/release/app-release.apk" "$SALIDA/control.apk"
cp app/build/outputs/mapping/release/mapping.txt "$SALIDA/control-mapping.txt"
git checkout -- app/proguard-rules.pro app/src/main/java/com/vicino/mx/MainActivity.java

FIRMADOR="$(ls -d "$ANDROID_HOME"/build-tools/36* | sort -V | tail -1)/apksigner"
for v in debug tienda control; do
  "$FIRMADOR" verify "$SALIDA/$v.apk" && echo "$v firmado"
  python3 - "$SALIDA/$v.apk" "$v" <<'PY'
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
d = [i for i in z.infolist() if i.filename.endswith(".dex")]
print(f"{sys.argv[2]}: {len(d)} dex, {sum(i.file_size for i in d) / 1e6:.2f} MB de codigo")
PY
done
