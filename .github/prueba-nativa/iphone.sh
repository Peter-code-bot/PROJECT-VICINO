#!/usr/bin/env bash
# Compila la app de iPhone para simulador y sin firma, y comprueba que el archivo de
# privacidad quede dentro. TEMPORAL: se borra antes de dejar listo el PR 189.
set -euo pipefail
RAIZ="$(git rev-parse --show-toplevel)"
cd "$RAIZ/apps/web"
xcodebuild -version
npx cap sync ios
echo "archivos versionados que cambia cap sync: $(git status --porcelain | tee /dev/stderr | wc -l)"
cd ios/App
compilar() {
  if ! xcodebuild -project App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator \
      -destination 'generic/platform=iOS Simulator' -derivedDataPath "$RUNNER_TEMP/dd" \
      ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO build > "$1" 2>&1; then
    grep -nE "error:|fatal|BUILD FAILED|Multiple commands" "$1" | head -40; tail -25 "$1"; return 1
  fi
  tail -1 "$1"; grep -E "BUILD SUCCEEDED" "$1"
}
time compilar "$RUNNER_TEMP/xcode.log"
APP="$RUNNER_TEMP/dd/Build/Products/Release-iphonesimulator/App.app"
echo "avisos sobre privacidad: $(grep -ciE 'warning:.*privacy' "$RUNNER_TEMP/xcode.log" || true)"
{ grep -E "PrivacyInfo.xcprivacy" "$RUNNER_TEMP/xcode.log" | grep "App.app/PrivacyInfo" | sed -E "s#$RUNNER_TEMP#…#g; s#$RAIZ#…#g" | head -4; } || true

echo "== 1. el archivo de privacidad dentro de la app"
ls -l "$APP/PrivacyInfo.xcprivacy"
plutil -lint "$APP/PrivacyInfo.xcprivacy"
diff <(plutil -convert xml1 -o - "$APP/PrivacyInfo.xcprivacy") <(plutil -convert xml1 -o - App/PrivacyInfo.xcprivacy) && echo "igual al del repositorio"
echo "== los demas archivos de privacidad (librerias)"
(cd "$APP" && find . -name PrivacyInfo.xcprivacy | sort)
echo "== en la app: $(plutil -extract CFBundleShortVersionString raw "$APP/Info.plist") ($(plutil -extract CFBundleVersion raw "$APP/Info.plist"))"
cp -R "$APP" "$RUNNER_TEMP/App-189.app"

echo "== 2. control: el mismo codigo con el proyecto de Xcode de master"
git fetch -q --depth=1 origin master
cp App.xcodeproj/project.pbxproj "$RUNNER_TEMP/pbx-189"
git show FETCH_HEAD:apps/web/ios/App/App.xcodeproj/project.pbxproj > App.xcodeproj/project.pbxproj
rm -rf "$APP"
time compilar "$RUNNER_TEMP/xcode-control.log"
if [ -e "$APP/PrivacyInfo.xcprivacy" ]; then echo "OJO: con el proyecto de master tambien esta"; exit 1; fi
echo "con el proyecto de master NO esta: la comprobacion distingue"
cp "$RUNNER_TEMP/pbx-189" App.xcodeproj/project.pbxproj
