#!/usr/bin/env bash
# Supabase desechable dentro de la maquina de GitHub, con las migraciones del repo una por una.
# No usa secretos ni toca ningun proyecto real. Las que no entran desde cero se apuntan y se sigue.
# antes/<version>.sql: lo que en produccion se hizo a mano justo antes de esa migracion.
set -u
aqui=$(cd "$(dirname "$0")" && pwd)

# Las migraciones llevan direcciones de produccion en avisos y tareas programadas: ningun
# contenedor sale a internet. Se comprueba mas abajo, y si algo sale se detiene todo.
salida=$(ip -o route show default | awk '{print $5; exit}')
# Y la app, que corre fuera de los contenedores, tampoco encuentra las direcciones reales.
echo "127.0.0.1 oxxdkwywprkfghhbnoto.supabase.co vicinomarket.com www.vicinomarket.com" | sudo tee -a /etc/hosts > /dev/null
sudo iptables -I DOCKER-USER -o "$salida" -m conntrack --ctstate NEW -j REJECT || exit 1

cp -r supabase/migrations "$RUNNER_TEMP/migraciones"
rm -rf supabase/migrations supabase/seed.sql
mkdir supabase/migrations
# Los correos salen como en produccion: con un codigo de seis cifras. Los topes por hora se quitan
# porque aqui todas las personas entran desde la misma maquina.
python3 - <<'PY2'
r = "supabase/config.toml"
t = open(r).read()
assert "enable_confirmations = false" in t
t = t.replace("enable_confirmations = false", 'enable_confirmations = true\nmax_frequency = "1s"\notp_length = 6\notp_expiry = 3600')
t += "\n[auth.rate_limit]\n" + "".join(f"{k} = 5000\n" for k in ("email_sent", "token_refresh", "sign_in_sign_ups", "token_verifications"))
for cual in ("confirmation", "recovery", "magic_link", "email_change", "reauthentication"):
    t += f'\n[auth.email.template.{cual}]\nsubject = "Tu código de VICINO ({cual})"\ncontent_path = "./supabase/templates/codigo.html"\n'
open(r, "w").write(t)
PY2
mkdir -p supabase/templates
echo '<p>Tu código de VICINO es <b>{{ .Token }}</b>. Vence en una hora.</p>' > supabase/templates/codigo.html
# mailpit se queda: ahi llegan los correos con el codigo de acceso.
supabase start -x studio,imgproxy,edge-runtime,logflare,vector,postgres-meta,supavisor || exit 1

base=$(docker ps -qf name=supabase_db)
conecta() { docker exec "$base" timeout 6 bash -c "exec 3<>/dev/tcp/$1/$2" 2> /dev/null; }
# Control: la misma prueba tiene que ver algo que si contesta, o no demuestra nada.
conecta 127.0.0.1 5432 || { echo "::error::la prueba de salida no funciona dentro del contenedor"; exit 1; }
if conecta 1.1.1.1 443 || conecta 8.8.8.8 443; then
  echo "::error::la base desechable sale a internet"
  exit 1
fi
echo "la base no sale a internet"

export PGPASSWORD=postgres
sql() { psql -X -q -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
bien=0
: > "$RUNNER_TEMP/no-entran.txt"
for archivo in "$RUNNER_TEMP"/migraciones/*.sql; do
  nombre=$(basename "$archivo")
  version=${nombre%%_*}
  if [ -f "$aqui/antes/$version.sql" ]; then
    sql -1 -f "$aqui/antes/$version.sql" > /dev/null || echo "::warning::no entro antes/$version.sql"
  fi
  if salida=$(sql -1 -f "$archivo" 2>&1); then bien=$((bien + 1)); continue; fi
  primera=$(echo "$salida" | grep -m1 -E "ERROR|FATAL" | sed "s#$RUNNER_TEMP/migraciones/##")
  # CREATE INDEX CONCURRENTLY y similares no caben en una transaccion.
  if salida=$(sql -f "$archivo" 2>&1); then bien=$((bien + 1)); echo "sin transaccion: $nombre"; continue; fi
  segunda=$(echo "$salida" | grep -m1 -E "ERROR|FATAL" | sed "s#$RUNNER_TEMP/migraciones/##")
  { echo "$nombre"; echo "    $primera"; [ "$primera" = "$segunda" ] || echo "    $segunda"; } >> "$RUNNER_TEMP/no-entran.txt"
done
echo "entraron: $bien de $(ls "$RUNNER_TEMP"/migraciones/*.sql | wc -l)"
cat "$RUNNER_TEMP/no-entran.txt"
for f in "$aqui"/despues/*.sql; do [ -f "$f" ] && { sql -1 -f "$f" > /dev/null || echo "::warning::no entro $(basename "$f")"; }; done
sql -c "notify pgrst, 'reload schema'"
echo "huellas:"; sql -At -f "$aqui/huellas.sql"
sql -At -f "$aqui/detalle.sql"
