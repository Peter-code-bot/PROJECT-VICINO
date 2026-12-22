#!/usr/bin/env bash
# Revisa en segundos lo que haría fallar la subida después de media hora de compilar, y decide el
# número de compilación. Lo corre .github/workflows/testflight.yml.
set -euo pipefail

GUIA="docs/TESTFLIGHT-DESDE-GITHUB.md"
ENTORNO="${ENTORNO:-app-store}"
PROYECTO="$(dirname "$0")/../../apps/web/ios/App/App.xcodeproj/project.pbxproj"

# Por la salida de errores: «ajuste» se llama dentro de $(…) y ahí la normal se la queda la variable.
falla() {
  echo "::error::$1" >&2
  exit 1
}

# El único valor de un ajuste del proyecto. Con dos valores distintos no se sabría cuál se sube.
ajuste() {
  local valores
  valores="$(sed -nE "s/^[[:space:]]*$1 = \"?([0-9.]+)\"?;.*/\1/p" "$PROYECTO" | sort -u)"
  [ "$(printf '%s\n' "$valores" | grep -c .)" = 1 ] || falla "$1 no tiene un solo valor en project.pbxproj."
  printf '%s' "$valores"
}

[ "$GITHUB_REF" = "refs/heads/master" ] || falla "Solo se sube lo que está en master. Elige la rama master al darle a «Run workflow»."

# El repositorio es público: sin estas reglas, la llave de Apple quedaría al alcance de cualquier rama.
[ "${SECRETOS_SUELTOS:-}" = false ] ||
  falla "Hay secretos de Apple en «Repository secrets», donde los puede leer cualquier rama. Revoca esa llave, bórralos de ahí y guarda los de una llave nueva en el entorno «${ENTORNO}». Pasos: $GUIA"
reglas="$(gh api "repos/$GITHUB_REPOSITORY/environments/$ENTORNO" --jq '[.protection_rules[].type, "administradores=\(.can_admins_bypass)"] | join(" ")' 2>/dev/null)" ||
  falla "No se pudo leer el entorno «${ENTORNO}»: no existe, o GitHub no contestó. Pasos: $GUIA"
[[ " $reglas " == *" required_reviewers "* ]] || falla "El entorno «${ENTORNO}» no pide aprobación. Pasos: $GUIA"
[[ " $reglas " == *" administradores=false "* ]] ||
  falla "El entorno «${ENTORNO}» deja que un administrador se salte la aprobación. Quita la marca de «Allow administrators to bypass configured protection rules». Pasos: $GUIA"
ramas="$(gh api "repos/$GITHUB_REPOSITORY/environments/$ENTORNO/deployment-branch-policies" --jq '[.branch_policies[] | if .type == "tag" then "etiqueta \(.name)" else .name end] | join(", ")' 2>/dev/null || true)"
[ "$ramas" = "master" ] || falla "El entorno «${ENTORNO}» tiene que aceptar solo la rama master (hoy: ${ramas:-cualquiera}). Pasos: $GUIA"

version="$(ajuste MARKETING_VERSION)"
numero="$(ajuste CURRENT_PROJECT_VERSION).$GITHUB_RUN_NUMBER"

# Apple rechaza una versión igual o menor que la publicada, pero lo dice hasta el final.
publicada="$(curl -fsS --max-time 20 "https://itunes.apple.com/lookup?bundleId=com.vicino.mx&country=mx" | jq -r '.results[0].version // empty' || true)"
if [ -z "$publicada" ]; then
  echo "::warning::No se pudo leer la versión publicada en la App Store; se sigue con la $version."
elif [ "$version" = "$publicada" ] || [ "$(printf '%s\n%s\n' "$version" "$publicada" | sort -V | tail -1)" != "$version" ]; then
  falla "La $publicada ya está en la App Store y el proyecto dice $version. Sube MARKETING_VERSION en project.pbxproj."
fi

echo "VICINO $version ($numero), desde el commit ${GITHUB_SHA:0:8}; en la App Store está la ${publicada:-?}." |
  tee -a "$GITHUB_STEP_SUMMARY"
echo "numero=$numero" >> "$GITHUB_OUTPUT"
