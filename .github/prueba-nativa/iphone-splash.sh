#!/usr/bin/env bash
# En un simulador, cuanto tarda la pantalla de inicio en dejar ver «Sin conexion».
# La app apunta a un sitio que no existe, asi que no toca produccion. TEMPORAL.
set -euo pipefail
RAIZ="$(git rev-parse --show-toplevel)"
# Que Firebase no registre este simulador en el proyecto real.
for h in firebaseinstallations.googleapis.com fcmtoken.googleapis.com fcmregistrations.googleapis.com \
  device-provisioning.googleapis.com firebaselogging-pa.googleapis.com firebaselogging.googleapis.com \
  app-measurement.com firebase-settings.crashlytics.com; do echo "127.0.0.1 $h"; done | sudo tee -a /etc/hosts > /dev/null
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder || true
UDID="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
d = json.load(sys.stdin)["devices"]
v = [([int(n) for n in k.split("iOS-")[-1].split("-")], x) for k, l in d.items() if "iOS" in k for x in l if x["name"].startswith("iPhone")]
k, x = max(v, key=lambda t: t[0])
print(x["udid"]); print(x["name"], "iOS", k, file=sys.stderr)')"
xcrun simctl boot "$UDID"; xcrun simctl bootstatus "$UDID" -b > /dev/null
sleep 20
medir() { # medir <nombre> <offline.html>
  local app="$RUNNER_TEMP/prueba-$1.app"
  cp -R "$RUNNER_TEMP/App-189.app" "$app"
  cp "$2" "$app/public/offline.html"
  python3 - "$app/capacitor.config.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p))
c["server"]["url"] = "https://sin-red.invalid"
json.dump(c, open(p, "w"))
PY
  xcrun simctl uninstall "$UDID" com.vicino.mx 2>/dev/null || true
  xcrun simctl install "$UDID" "$app"
  local t0; t0=$(python3 -c 'import time; print(time.time())')
  xcrun simctl launch "$UDID" com.vicino.mx > /dev/null
  python3 "$RAIZ/.github/prueba-nativa/mirar-iphone.py" "$UDID" "$t0" "$1" "$RUNNER_TEMP"
  [ "$(xcrun simctl spawn "$UDID" launchctl list | grep -c com.vicino.mx)" -ge 1 ] || { echo "$1: la app se cerro"; return 1; }
}
git -C "$RAIZ" show FETCH_HEAD:apps/web/dist/offline.html > "$RUNNER_TEMP/offline-master.html"
medir calentamiento "$RAIZ/apps/web/dist/offline.html" | grep -v "^IMG"
medir pr189 "$RAIZ/apps/web/dist/offline.html"
medir control-master "$RUNNER_TEMP/offline-master.html"
python3 - "$RUNNER_TEMP" <<'PY'
import sys
pr, control = (float(open(f"{sys.argv[1]}/{n}.segundos").read()) for n in ("pr189", "control-master"))
print(f"PR 189: {pr} s | control con la pagina de master: {control} s")
sys.exit(0 if pr < 12 <= control else 1)
PY
