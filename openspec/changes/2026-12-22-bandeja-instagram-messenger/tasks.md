# Tasks — Instagram y Messenger en la bandeja

## 1. Base

- [x] 1.1 Migración `20261222235500_bandeja_meta.sql` y su reversión.
- [x] 1.2 Arnés `scripts/sql/arnes-bandeja-meta/` con mensajes inventados, y su paso en la CI.
- [x] 1.3 Tipos de las tablas y los RPC; declararlos en `lib/observability/saneo-supabase*`.

## 2. Servidor

- [x] 2.1 `lib/redes/`: bandera, llaves, textos, cliente de Graph y nombres.
- [x] 2.2 Webhook `/api/webhooks/meta`.
- [x] 2.3 Contestar y marcar leída (`chat/redes/actions.ts`).

## 3. Pantallas

- [x] 3.1 Conversación `/chat/redes/<id>` sobre la de WhatsApp.
- [x] 3.2 Lista de chats, contador de no leídos y bandeja unificada.
- [x] 3.3 `/admin/redes`, con una sola entrada en el menú para las dos bandejas.

## 4. Documentación y prueba sin Meta

- [x] 4.1 Guía con la lista de clics y simulador `scripts/meta-simular-webhook.mjs`.

## 5. Para encenderla (Pedro; pasos en la guía)

- [x] 5.1 Aplicar en producción las dos migraciones, en orden: `20261222235500` y `20261223235800`.
- [ ] 5.2 Meta: casos de uso, app publicada, token propio de estas redes y webhooks.
- [ ] 5.3 Vercel: `META_ACCESS_TOKEN` (el de WhatsApp no se toca) y `NEXT_PUBLIC_VICINO_BANDEJA_META=1`.
- [ ] 5.4 Conectar una página propia y probar el paso 15 de la guía (que nada salga repetido).
- [ ] 5.5 Aviso de privacidad y dirección de eliminación de datos.
- [ ] 5.6 Verificación del negocio y App Review.

## 6. Después

- [ ] 6.1 Que `/api/cron/whatsapp-latido` mire también estas cuentas. No las mira; la revisión diaria de
      estas cuentas es otra, `/api/cron/redes-revision`. Decidir si con esa basta.
- [ ] 6.2 Que cada negocio conecte su cuenta sin pasar por el equipo (Facebook Login for Business). Escrito:
      es «Mis redes» (`/vender/redes`), apagado. Falta encenderlo y probarlo con una cuenta de verdad.

Antes de abrirla a negocios de verdad:

- [x] 6.3 Borrar la conversación de una persona sin desconectar al negocio: la borra él, o el equipo con una sola
      llamada (`20261231001100_borrar_en_las_redes.sql`).
- [x] 6.4 Al darse de baja un negocio, quitar la suscripción de su página en Meta (`lib/redes/avisos.ts`).
- [x] 6.5 Guardar una edición que llega antes que su mensaje (`20261223235800_redes_edicion_y_visto.sql`).
- [x] 6.6 Que una cuenta suspendida no mande el «visto» (la misma migración).
