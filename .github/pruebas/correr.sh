#!/usr/bin/env bash
# Corre las lineas de una parte. Cada una deja un renglon PASA o ROJO; si falla, el detalle.
set -u
raiz=$PWD; rojo=0; mkdir -p /tmp/sal
una() {
  local nombre=$1; shift
  local t=$SECONDS s=/tmp/sal/$RANDOM.log
  timeout "${TOPE:-900}" "$@" > "$s" 2>&1 < /dev/null; local c=$?
  local n; n=$(grep -E '^(# |ℹ )(tests|pass|fail|cancelled) |pasaron, ' "$s" | sed -E 's/^(#|ℹ) //' | tr '\n' ' ' | cut -c1-160)
  if [ $c -eq 0 ]; then echo "PASA | $nombre | $n| $((SECONDS - t)) s"; return; fi
  rojo=1
  echo "ROJO | $nombre | $n| salida $c | $((SECONDS - t)) s"
  if grep -qE '^ *not ok' "$s"; then grep -E -A34 '^ *not ok' "$s" | grep -vE 'node:internal|duration_ms|^ +at ' | head -170; else tail -${COLA:-200} "$s"; fi
}
while IFS= read -r linea; do
  cd "$raiz" || exit 1
  case "$linea" in
    "") ;;
    tipos) cd apps/web && una tipos node --max-old-space-size=12000 node_modules/typescript/bin/tsc --noEmit ;;
    tipos-guiones) mapfile -t f < <(grep -E '^scripts/.*\.ts$' .github/pruebas/cambiados.txt)
      if [ ${#f[@]} -gt 0 ]; then
        jq -n --arg r "$raiz" '{extends: "./tsconfig.json", compilerOptions: {noEmit: true, incremental: false, composite: false, skipLibCheck: true, types: ["node"], typeRoots: ["./node_modules/@types"], plugins: [], allowImportingTsExtensions: true, target: "ES2022"}, include: ["next-env.d.ts"], files: ($ARGS.positional | map("../../" + .))}' --args "${f[@]}" > apps/web/tsconfig.guiones.json
        cd apps/web && una tipos-guiones node --max-old-space-size=12000 node_modules/typescript/bin/tsc -p tsconfig.guiones.json
      fi ;;
    estilo) cd apps/web || exit 1
      mapfile -t f < <(grep -E '^apps/web/.*\.(ts|tsx|mjs)$' ../../.github/pruebas/cambiados.txt | grep -v 'database.types.ts' | sed -E 's#^apps/web/##; s/[][]/[&]/g')
      [ ${#f[@]} -gt 0 ] && una "estilo de ${#f[@]} archivos" pnpm exec eslint "${f[@]}"
      una "sin pendientes" node scripts/check-no-todo.mjs
      cd "$raiz" && una "rutas enlazadas" node scripts/check-rutas.mjs ;;
    conexiones) sudo systemctl start postgresql.service; sudo -u postgres createuser --superuser "$(whoami)" 2> /dev/null
      createdb --template=template0 --encoding=UTF8 redes; export PGDATABASE=redes
      una "dos conexiones a la vez" pnpm exec tsx scripts/test-redes-dos-conexiones.ts ;;
    '$ '*) una "$linea" bash -c "${linea#\$ }" ;;
    apps/web/*.test.ts|apps/web/*.test.tsx) cd apps/web && una "$linea" node --import tsx --test --test-reporter=tap "${linea#apps/web/}" ;;
    *.mjs|*.cjs) una "$linea" node "$linea" ;;
    *) una "$linea" pnpm exec tsx "$linea" ;;
  esac
done < <(jq -r --argjson n "$1" '.[$n][]' .github/pruebas/partes.json)
exit $rojo
