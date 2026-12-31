# En qué va VICINO

> **Cifras de producción: van en Notion, nunca en este repo (es público).** Aquí se anota qué se comprobó y dónde está la evidencia, sin conteos reales de usuarios, perfiles, publicaciones, mensajes, ventas, reseñas ni similares. Tampoco van nombres, tiendas ni IDs de usuarios reales.

Corte del **28-dic-2026**. Aquí va solo lo vigente. Lo anterior, completo, está en
[docs/PROGRESS-HISTORIAL-2026.md](docs/PROGRESS-HISTORIAL-2026.md). Al cerrar algo se cambia aquí; no se
apila otro corte encima.

## Lo que está en vivo

- **Web:** `master` es producción. El 28-dic empezó con el PR
  [#520](https://github.com/Peter-code-bot/PROJECT-VICINO/pull/520), que deja borrar mensajes, conversaciones
  y cuentas conectadas en «Mis redes» (esa función sigue apagada). Le siguió la tanda de esa noche: las
  pantallas dicen cuándo fallan y dejan reintentar, se puede reportar una comunidad o una solicitud,
  Estadísticas dice por dónde llegan las visitas y qué mejorar, un mensaje que se reintenta no se repite, y el
  mapa de Inicio pesa menos.
- **Base:** al cierre del 28-dic está aplicado todo lo que hay en `supabase/migrations`, hasta
  `20261231007200`. Ese día entraron 51. Después de esa fecha, que un archivo esté ahí no dice que ya se
  aplicó: se mira en la base.
- **Perfil:** cada dato se guarda por separado, sin pisar lo que cambió en otra pestaña
  (`20261230006000`, aplicada el 27-dic).
- **Categorías:** 71 en el catálogo y 60 a la vista al publicar. Buscar entiende sinónimos y errores de dedo
  (`20261230005000`).
- **Apps:** el repositorio compila Android 1.10 (código 11). Qué versión tiene cada tienda se anota en Notion.

Qué puede hacer la gente y qué está apagado a propósito: [README.md](README.md).

## Lo que sigue abierto

| Tema | Qué falta |
|---|---|
| Perfil por partes (`PERF-EDIT-20261130`) | Probarlo en un Android y un iPhone reales, y que un enlace de Facebook se resuelva desde el servidor publicado |
| Mapa con el punto exacto de los locales (`GEO-PRECISION-01`) | Probarlo en teléfonos y cotejarlo con Apple Maps. Reglas: [UBICACION-EXACTA](docs/UBICACION-EXACTA-2026-11-08.md) |
| Categoría «Cuidado de Personas» | Sigue oculta al publicar hasta tener textos legales, verificación obligatoria y tiempo de respuesta de moderación |
| Orden de categorías por título (`SEARCH-06`) | En revisión ([PR #524](https://github.com/Peter-code-bot/PROJECT-VICINO/pull/524)); falta aceptación con cuenta autenticada y en Android/iPhone físicos (R7) |
| WhatsApp, Instagram y Messenger | Apagados. Faltan pasos en Meta y en Vercel: [WhatsApp](docs/BANDEJA-WHATSAPP-2026-11-08.md) · [Instagram y Messenger](docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md) |
| Pagos con tarjeta | Apagados. Condiciones y pasos: [pago-al-recibir](openspec/changes/2026-12-06-pago-al-recibir/tasks.md) |
| Correo propio | [Pasos, en orden](docs/PENDIENTES-PEDRO-2026-09-12.md) |
| Presencia en el panel desde iPhone (`NAT-IOS-PANEL-01`) | Aceptación en un teléfono real |

El resto del trabajo en curso está en [openspec/changes](openspec/changes) y en Notion.

## Lo que el historial da por pendiente y ya está

El historial no se corrigió por dentro. Esto es lo que hoy ya no es cierto:

| Corte del historial | Decía | Hoy |
|---|---|---|
| 24 y 22-dic, catálogo de categorías | Sin publicar en producción | En vivo: `20261230001000` aplicada y las categorías a la vista |
| 24-dic, búsqueda `SEARCH-20261222` | Pendiente | En vivo: `20261230005000` |
| 24-dic, Estadísticas fase 3 | Sin aplicar en ninguna base | Aplicada: `20261229002000` |
| 26 y 25-dic, editor de perfil | Falta aplicar la migración antes de publicar | Aplicada y publicada el 27-dic |
| 21-dic, activación a 7 días | Sin aplicar en ninguna base | Aplicada: `20261221210000` |
| 20-dic, publicaciones guardadas en comunidades | Falta aplicar y publicar | En vivo: `20261220140000` |
| 17-dic, Estadísticas fase 2 | Falta aplicar su corrección en producción | Aplicada: `20261221220000` |
| 15-dic, estadísticas del panel y recorrido de compra | Dos migraciones pendientes | Aplicadas: `20261215120000` y `20261215130000` |
| 14-dic, `updated_at` de las publicaciones | No aplicada en producción | Aplicada: `20261214130000` |
| 8 y 7-dic, punto exacto de los locales | Falta publicar la aplicación y `20261208200000`; el PR #101, abierto | Todo en vivo, con el PR #101 unido |
| Octubre, claves antiguas de la base | Retiro pendiente | Retiradas el 22-nov-2026 |
