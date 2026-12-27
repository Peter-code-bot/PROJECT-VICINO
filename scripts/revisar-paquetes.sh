#!/usr/bin/env bash
# Busca fallas de seguridad conocidas (altas y criticas) en los paquetes del lockfile. La corren
# security.yml con cada cambio y paquetes.yml una vez al dia. Lo que se deja pasar, y por que, esta
# en un solo sitio: auditConfig de pnpm-workspace.yaml.
#
# pnpm 9 sigue fijado para install/build. Su endpoint de audit fue retirado por npm; usar el cliente
# oficial 11 solo para esta lectura. "with current" impide volver automaticamente al packageManager 9.
set -euo pipefail
cd "$(dirname "$0")/.."

npx --yes --package=pnpm@11.0.0 pnpm with current --version
npx --yes --package=pnpm@11.0.0 pnpm with current audit --audit-level=high
git diff --exit-code -- pnpm-lock.yaml package.json pnpm-workspace.yaml
