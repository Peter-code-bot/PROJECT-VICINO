#!/usr/bin/env bash
# Las llaves de la base desechable, tapadas en el registro. La publica queda dentro de la app al compilar.
set -eu
supabase status -o env 2> /dev/null > "$RUNNER_TEMP/llaves"
anon=$(sed -n 's/^ANON_KEY="\(.*\)"$/\1/p' "$RUNNER_TEMP/llaves")
servicio=$(sed -n 's/^SERVICE_ROLE_KEY="\(.*\)"$/\1/p' "$RUNNER_TEMP/llaves")
rm "$RUNNER_TEMP/llaves"
[ -n "$anon" ] && [ -n "$servicio" ] || { echo "::error::faltan las llaves locales"; exit 1; }
echo "::add-mask::$anon"
echo "::add-mask::$servicio"
{
  echo "NEXT_PUBLIC_SUPABASE_ANON_KEY=$anon"
  echo "SUPABASE_SERVICE_ROLE_KEY=$servicio"
  echo "HUELLA_ANON=$(printf %s "$anon" | sha256sum | cut -c1-12)"
} >> "$GITHUB_ENV"
