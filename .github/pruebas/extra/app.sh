#!/usr/bin/env bash
# Compila la app sin base ni cuentas y con un Sentry que no existe, la abre y mira direcciones y lo que mandaria a Sentry.
set -u
raiz=$PWD
export NEXT_PUBLIC_SUPABASE_URL=https://supabase-falso.invalid NEXT_PUBLIC_SUPABASE_ANON_KEY=falsa NEXT_TELEMETRY_DISABLED=1 NEXT_DEPLOYMENT_ID=dpl_uno
export NEXT_PUBLIC_SENTRY_DSN=https://publica@sintetico.invalid/1
cd apps/web
pnpm exec next build --webpack > /tmp/compila.log 2>&1 || { tail -60 /tmp/compila.log; exit 1; }
SUPABASE_SERVICE_ROLE_KEY=falsa pnpm exec next start -p 4555 > /tmp/app.log 2>&1 &
for _ in $(seq 60); do curl -s -o /dev/null http://localhost:4555/offline.html && break; sleep 1; done
echo "== direcciones"
while IFS= read -r r; do
  [ -n "$r" ] || continue
  echo "$(curl -s --path-as-is -o /tmp/cuerpo -w '%{http_code} | %{content_type} | %{redirect_url}' "http://localhost:4555$r") | $r | $(head -c 60 /tmp/cuerpo | tr '\n' ' ')"
done <<'RUTAS'
/terminos
/termino%73
/privacidad
/privacida%64
/comunidades
/comunidade%73
/termino%73?x=1%2F2&y=%73
/perfi%6C
/logi%6E
/%2e%2e/terminos
//termino%73
/%5Fnext/static/x.js
/%61pi/health
/ayud%61
/comida/pan%2Ddulce
/comida/pan%2Fdulce
/comida/pan-dulce
/.well-known/security.txt
/.well-known/assetlinks.json
/.well-known/otra
/security.txt
RUTAS
echo "== registro de la app"
grep -vE '^\s*$' /tmp/app.log | cut -c1-260 | head -60
echo "== sentry"
cd "$raiz" && node .github/pruebas/extra/medir-sentry.mjs
