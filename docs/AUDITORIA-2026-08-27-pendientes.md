# Auditoría del 27 de agosto de 2026: en qué quedó

> **Registro cerrado.** Este documento guardaba lo que la auditoría dejó abierto. Lo que se resolvió está
> abajo, con su prueba. El texto original, con el detalle de cada hallazgo, está en el registro privado del
> equipo: este repositorio es público.

## Resuelto

| Tema | Cómo quedó |
|---|---|
| Claves antiguas de la base | Apagadas y revocadas el 22-nov-2026. Procedimiento general: [RUNBOOK-claves-filtradas.md](RUNBOOK-claves-filtradas.md) |
| Límite de peticiones | Funciona en producción desde el 4-oct-2026, y el build de producción se detiene si le faltan sus variables (`apps/web/scripts/check-rate-limit-env.mjs`) |
| Avisos al teléfono duplicados | Los disparadores viejos y `notify_push` se quitaron con `20260927150000`, aplicada el 28-sep-2026 |
| Despliegue de `send-push` | Hecho el 27-sep-2026 (versión 21), y se ha vuelto a publicar desde entonces |
| Sentry en la app de iPhone | `@sentry/capacitor` está en `includePlugins` de `apps/web/capacitor.config.ts` |
| Enlaces con `www` | Diagnóstico y orden de operaciones en [APP-LINKS-WWW-2026-11-07.md](APP-LINKS-WWW-2026-11-07.md) |
| Política de contenido (CSP) | Pasó de avisar a bloquear el 21-dic-2026: [CSP-BLOQUEO-2026-12-21.md](CSP-BLOQUEO-2026-12-21.md) |

## Lo demás

Lo que no aparece en la tabla no se da por resuelto aquí. Se revisa contra la base y el código de hoy en el
registro privado, no contra lo que se midió en agosto.
