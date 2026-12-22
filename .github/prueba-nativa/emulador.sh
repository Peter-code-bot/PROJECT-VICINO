#!/usr/bin/env bash
# Enciende un telefono Android virtual sin pantalla y espera a que termine de arrancar.
# TEMPORAL: ver android.mjs. uso: emulador.sh [nivel de API]
set -euo pipefail
API="${1:-36}"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
echo "$ANDROID_HOME/platform-tools" >> "$GITHUB_PATH"
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --name-match=kvm
df -h / /home | tail -2
mkdir -p "$ANDROID_AVD_HOME"
H="$ANDROID_HOME/cmdline-tools/latest/bin"
# google_apis (no playstore): permite adb root, que hace falta para cortar la red de la app.
IMAGEN="system-images;android-$API;google_apis;x86_64"
(yes || true) | "$H/sdkmanager" --install emulator platform-tools "$IMAGEN" > "$RUNNER_TEMP/sdk.log" 2>&1 || { tail -20 "$RUNNER_TEMP/sdk.log"; exit 1; }
echo no | "$H/avdmanager" create avd -n "api$API" -k "$IMAGEN" -d pixel_6 --force > /dev/null
INI="$ANDROID_AVD_HOME/api$API.avd/config.ini"
sed -i '/^disk.dataPartition.size/d' "$INI"; echo "disk.dataPartition.size=4G" >> "$INI"
if adb get-state > /dev/null 2>&1; then adb emu kill; sleep 15; fi
nohup "$ANDROID_HOME/emulator/emulator" -avd "api$API" -no-window -no-audio -no-boot-anim -no-snapshot \
  -gpu swiftshader_indirect -camera-back emulated -memory 4096 -cores 4 > "$RUNNER_TEMP/emulador.log" 2>&1 &
termino() { [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; }
for _ in $(seq 1 210); do termino && break; sleep 2; done
termino || { echo "el emulador no arranco"; tail -40 "$RUNNER_TEMP/emulador.log"; exit 1; }
# Recien arrancado, el telefono a veces cierra la conexion: se insiste.
raiz() { [ "$(timeout 20 adb shell id -u 2>/dev/null | tr -d '\r')" = 0 ]; }
for _ in $(seq 1 15); do raiz && break; adb root || true; sleep 5; timeout 60 adb wait-for-device || true; done
raiz || { echo "adb no paso a root"; tail -40 "$RUNNER_TEMP/emulador.log"; exit 1; }
echo "usuario de adb: $(adb shell id -u)"
for a in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global $a 0; done
adb shell input keyevent 82
adb shell svc power stayon true
# Que se asiente: recien encendido, el telefono sigue preparando aplicaciones.
sleep 30
df -h / | tail -1
