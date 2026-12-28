# Proposal — Instagram y Messenger en la bandeja

> Change: `2026-12-22-bandeja-instagram-messenger`. Rama `feat/bandeja-instagram-messenger-20261222`.
> **Trae código**: una migración, un webhook, la bandeja, una pantalla de admin y pruebas.
> **Apagado** con `NEXT_PUBLIC_VICINO_BANDEJA_META`.

## Why

La bandeja de WhatsApp dejó escrito el siguiente paso
(`openspec/changes/2026-11-08-bandeja-whatsapp/fase-siguiente-instagram-messenger.md`): que lo que
un negocio recibe por Instagram y por la página de Facebook llegue al mismo sitio. Pedro lo pidió
el 22-dic-2026. Se construye completo y apagado para que lo que falte sea solo de Meta: token,
permisos, publicación de la app y su revisión.

## What changes

1. **Migración `20261222235500_bandeja_meta.sql`**: `canales_meta`, `conversaciones_meta`,
   `mensajes_meta` y `eventos_webhook_meta`; el cliente solo lee lo suyo, por RLS; todo se escribe
   por RPC; purgas a 7 y 180 días. No toca nada de WhatsApp.
2. **Webhook** `/api/webhooks/meta`, uno para las dos redes: firma comprobada en la ruta y en la
   base, como en WhatsApp.
3. **Bandeja**: las conversaciones salen en `/chat` con las demás, con la etiqueta de su red, y
   cuentan en el contador de no leídos. La conversación es la pantalla de WhatsApp con lo que
   cambia en cada red.
4. **Contestar** dentro de la ventana de 24 horas, por la página del negocio.
5. **Admin** `/admin/redes`: conectar una página (con el Instagram que tenga vinculado), pausar y
   desconectar.
6. **Docs** `docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md` con la lista de clics, y
   `scripts/meta-simular-webhook.mjs` para probar sin Meta.

## Impacto

- **Con la bandera apagada** el webhook y las pantallas responden 404, ninguna consulta toca las
  tablas nuevas y los chats de VICINO quedan igual. El código y la migración pueden entrar en
  cualquier orden; lo único con orden es encender la bandera, que va después de la migración.
- **Con la bandera encendida** solo lo ve el negocio al que un admin le conecte una cuenta.
- WhatsApp comparte ahora con las otras redes la pantalla de la conversación, la fila de la lista y
  el cliente de Graph. Le cambian tres detalles, también con la bandera apagada: están en
  `design.md`, en «Lo que se comparte con WhatsApp».

## Fuera de alcance

Adjuntos, plantillas, `HUMAN_AGENT`, comentarios de publicaciones, que cada negocio conecte solo su
cuenta (Facebook Login for Business) y el aviso de cuentas que dejan de recibir
(`/api/cron/whatsapp-latido` mira también estas dos redes desde el 28-dic-2026).

## Riesgos

- **Lo de Meta no se ha probado con Meta.** Los avisos y las respuestas salen de su documentación
  (Graph v27.0, consultada el 22-dic-2026) y se ejercitaron con mensajes inventados. Queda una duda
  concreta, escrita en `design.md` (D7).
- **Si el webhook falla una hora seguida, Meta da de baja la página.** Por eso un mensaje que la
  base no puede guardar se contesta con 200 y se avisa a Sentry, en vez de pedir el reintento.
- **Cada cuenta que atienda un negocio real necesita App Review.** Hasta entonces solo llegan los
  mensajes de quien tenga un rol en la app.
