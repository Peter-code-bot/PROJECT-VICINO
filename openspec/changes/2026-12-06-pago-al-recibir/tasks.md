# Tasks - Pago al recibir

> Plan de implementacion del change `2026-12-06-pago-al-recibir`, escrito el 6-dic-2026 en la
> rama `claude/pagos-y-envios-7bdd9a` (worktree `pagos-y-envios-7bdd9a`, base `master`
> `df021126`). Nada aplicado ni desplegado. Lo que necesita staging, produccion, llaves, cuentas
> o un dispositivo queda marcado **Pedro**. Lo que cambia el design dice "decidido por
> recomendacion": lo revisan Pedro y Alejandro antes de fusionar.
>
> **Para agentes:** usar superpowers:subagent-driven-development (recomendado) o
> superpowers:executing-plans, una `T-NN` a la vez. Cada `T-NN` es una unidad de revision y sus
> pasos van numerados dentro. Despues de T-00, los carriles DB (T-01..T-07), Edge (T-10..T-17) y
> UI (T-20..T-24) tocan archivos distintos y pueden ir en paralelo: lo unico que comparten es el
> "Contrato compartido" de abajo. El cierre (T-30..T-33) espera a los tres.

**Goal:** Que un comprador del piloto pague con tarjeta una venta acordada en el chat: el banco
aparta el monto, se cobra cuando el comprador da su codigo al vendedor en persona y, si no hay
entrega, la autorizacion se anula, sin que el dinero pase por VICINO.

**Architecture:** Postgres es la autoridad: tablas con RLS y GRANT por columna, una maquina de
estados en RPC `SECURITY DEFINER` y una bitacora inmutable. Seis Edge Functions de Deno hablan
con Stripe (cargos directos en la cuenta del vendedor, captura manual) y con la base solo por
RPC; un trabajador llamado por pg_cron reintenta y vence. Next.js pinta las pantallas y llama a
las funciones con la sesion del usuario; `/admin/pagos` usa Server Actions con la clave del panel.

**Tech Stack:** Supabase Postgres (pgcrypto en `extensions`, Vault, pg_cron, pg_net); Deno 2.9.8
con `npm:stripe` y `npm:@supabase/supabase-js@2.99.3` en versiones exactas; Stripe Connect
(cuentas v2 con panel Express); Next.js 16.4.6, React 19.2.4, `@stripe/stripe-js` y
`@stripe/react-stripe-js` en versiones exactas; Capacitor 8 con `@capacitor/browser`; PGlite
0.5.8 y `tsx` para SQL y logica; `node --test` para la web.

**Spec:** `openspec/changes/2026-12-06-pago-al-recibir/design.md`, `specs/pagos/spec.md` y
`proposal.md`. Este archivo fija lo que el design deja abierto; si choca con `CLAUDE.md`, gana
`CLAUDE.md`.

## Brechas del design

Cada una ya esta resuelta aqui y, cuando cambia el design, tambien en `design.md` y en la spec.

- **B1. Premisa de sec. 2.** El design decia que Vercel no tiene la llave de servicio. No es cierto:
  master llama `createAdminClient()` en `apps/web/app/admin/users/actions.ts`,
  `apps/web/app/(auth)/actions.ts` y `apps/web/app/api/cron/*`, y el change
  `2026-07-09-eradicate-vercel-service-role-key` se archivo sin completar
  (`openspec/changes/archive/`). Resuelve: las Edge
  Functions se quedan por minimo privilegio (las llaves de Stripe y el codigo que llama al
  proveedor solo existen en Supabase); `/admin/pagos` usa `createAdminClient()` solo para RPC de
  admin, como el panel de roles. `proposal.md:40-41` repite la premisa: se corrige en T-33.
  Queda en design sec. 2.
- **B2. Elegibilidad** (decidido por recomendacion). `crear_orden_protegida` exige
  `seller_confirmed AND NOT buyer_confirmed`; al pasar a `cobrada` el sistema pone
  `buyer_confirmed` y el disparador de siempre (20261102120100:211-236) completa la venta. Una
  venta que inicio el comprador (`auto_confirm_initiator`, 20260320000007:41-57) no es elegible.
  design sec. 3 y sec. 6, spec; T-02, T-03.
- **B3. Entrega en persona** (decidido por recomendacion). No existe el valor `persona`: se acepta
  `tipo_entrega` NULL o `pickup`, se rechaza `envio`; `ordenes_pago.tipo_entrega` lleva
  `CHECK (tipo_entrega = 'pickup')`. design sec. 5 y sec. 6, spec; T-01, T-03.
- **B4. Oferta en el chat** (decidido por recomendacion). RPC nueva
  `pagos_puede_ofrecer(p_sale_id) RETURNS boolean`, que no deja ver nada mas. design sec. 3 y sec. 6,
  spec; T-03, T-22.
- **B5. Piloto antes del alta** (decidido por recomendacion).
  `pagos_cuentas_vendedor.cuenta_externa_id` nula, con `UNIQUE (proveedor, cuenta_externa_id)`.
  design sec. 5, spec; T-01.
- **B6. Avisos del chat** (decidido por recomendacion). `message_type` nuevos `pago_apartado`
  (autor: el comprador) y `pago_cobrado` (autor: el vendedor), solo desde RPC, uno por venta y
  tipo (indice unico parcial); `chat-window.tsx` los pinta como aviso centrado. Entre dos personas
  bloqueadas no hay aviso, y un aviso que falla no frena el pago: abre la alerta `aviso_fallido`
  (21-dic). No hay CHECK de `message_type` (20260501000001:14) y las metricas solo cuentan
  `user_text`/`purchase_intent`. Desde 20261223220000 hay nueve avisos mas, para lo que pasa con
  el monto ya apartado; esos pueden repetirse (22-dic). Desde 20261227000900, tambien
  `pago_reclamo_respondido` (autor: el vendedor), al responder un reclamo (23-dic). Desde
  20261231000300, a quien no le suena el mensaje le llega `aviso_de_pago` a la campana y al telefono,
  tambien si se bloquearon (26-dic).
  design sec. 3 y sec. 5; T-01, T-02, T-22.
- **B7. Categorias** (decidido por recomendacion). Tabla `pagos_categorias(slug, permitida,
  clase_plazo)` que Pedro edita en el SQL Editor; semilla con los 30 slugs de producto de
  `packages/shared/src/constants/categories.ts:16-34,47,53-62`; `comida` para `comida`,
  `postres` y `alimentos-mayoreo` (no existe el slug `dulces`: "Dulces y Postres" es `postres`,
  :17); `vehiculos` no permitida; solo `products_services.tipo = 'producto'`; un slug que no esta
  en la tabla no se permite. design sec. 5, spec; T-01, T-03.
- **B8. Alertas** (decidido por recomendacion). Tabla `pagos_alertas` (sin duplicados abiertos)
  que se ve en `/admin/pagos`; Sentry desde las funciones con `npm:@sentry/deno` y el secreto
  `SENTRY_DSN`; un job de pg_cron aparte revisa el latido. design sec. 8; T-01, T-07, T-13, T-24.
- **B9. URL del trabajador** (decidido por recomendacion). Sale de Vault (`pagos_trabajador_url`,
  `pagos_trabajador_secret`) en `pagos_llamar_trabajador()`; los cron de hoy llevan la URL de
  produccion escrita (20260826061500:55). design sec. 2 y sec. 13; T-07.
- **B10. Admin que mueve dinero** (decidido por recomendacion). RPC solo para `service_role`,
  con `p_actor_id` explicito, llamados desde Server Actions que piden la clave del panel (patron
  de 20261118120000 y 20261118130000); admin = fila en `user_roles` con `role = 'admin'`, porque
  `has_role` falla por el canal de servicio (20261118130000:5-13). Los efectos de dinero son
  operaciones que ejecuta el trabajador. design sec. 6; T-05, T-24.
- **B11. 3DS o monto incorrecto** (decidido por recomendacion). En `pendiente_pago` la orden pasa
  a `cancelada` en el acto, se crea `anular` y cuenta un intento fallido del comprador. design
  sec. 3, spec; T-04.
- **B12. Alta en Capacitor** (decidido por recomendacion). `Browser.open` de `@capacitor/browser`
  y, en `browserFinished`, `accion: 'estado'` (patron de `apps/web/lib/auth/native-oauth.ts`).
  design sec. 10; T-21.
- **B13. Concurrencia de topes** (decidido por recomendacion). PGlite tiene una sola conexion
  (`scripts/test-venta-chat-sql.ts:1-4`): el SQL prueba los topes en serie y el ensayo de staging
  prueba que el candado serializa, con dos pestanas del SQL Editor. design sec. 12; T-07.
- **B14. CI sin Deno** (decidido por recomendacion). La logica pura va en TS sin APIs de Deno y
  corre con `tsx` en CI (`scripts/test-pagos-logica.ts`); `deno test` queda para manejadores y el
  adaptador de Stripe, en local. design sec. 12; T-10..T-17, T-30.
- **B15. `/pagar` y Sentry** (decidido por recomendacion). Replay no se carga en `/pagar` y se
  detiene al montar la pagina; cabecera aplicada `Content-Security-Policy: frame-ancestors
  'none'` solo en `/pagar/:path*`; dominios de Stripe en la CSP de reporte. design sec. 10; T-23.
- **B16. Ventanas de los topes** (decidido por recomendacion). 7 dias moviles sobre ordenes que
  no esten `cancelada` ni `expirada`; los fallos de autorizacion del comprador se cuentan aparte,
  24 h moviles, en `ordenes_historial` (`reserva.fallida`, `reserva.rechazada`). design sec. 6, spec;
  T-03.
- **B17. c1: reembolso tras cobrar** (decidido por recomendacion). Un reembolso o un contracargo
  perdido despues de `cobrada` no cambia la venta: sigue `completed` con puntos, contadores y
  resenas; la orden registra `reembolsada` o el parcial; revertir reputacion es Fase 2. Se quita
  "reembolsada -> cancelled". Las sumas y las listas de ventas si descuentan lo devuelto; el
  "N ventas" publico, no (26-dic). design sec. 4, spec; T-02, T-04.
- **B18. c2: baja de cuenta** (decidido por recomendacion). Se rechaza con una orden viva o
  terminada hace menos de 120 dias; despues la baja sigue y la orden queda anonima:
  `sale_confirmation_id` nula con `ON DELETE SET NULL`; `buyer_id`, `seller_id` y `chat_id` son
  copias sin FK que la baja pone en NULL; `ordenes_historial.actor_id` sin FK; textos de reclamos
  borrados; retencion 5 anios como `audit_log` (la purga no entra aqui). No se intenta conservar
  las ventas. design sec. 5, spec; T-01, T-06.
- **B19. c3: codigo en el chat** (decidido por recomendacion). El reclamo lleva la marca
  `codigo_en_chat` como evidencia para el admin; no gana solo. design sec. 9, spec; T-03, T-06.
- **B20. Reclamo desde `captura_fallida`** (decidido por recomendacion). Transicion nueva
  `captura_fallida -> en_disputa`; reclamos solo en `autorizada`, `captura_fallida` y `cobrada`
  (hasta `reclamo_hasta`), nunca en `pendiente_pago` ni `captura_pendiente`; abrir un reclamo
  pasa la orden a `en_disputa`. design sec. 4 y sec. 6, spec; T-02, T-03.
- **B21. Plantilla de pruebas.** `scripts/test-venta-chat-sql.ts` (corre en CI,
  `.github/workflows/security.yml:207`), no `scripts/test-disputas-sin-insert.ts` (solo existe en
  el PR 121). design sec. 12; T-01.
- **B22. Interruptor** (decidido por recomendacion). sec. 2 apagaba todas las funciones y sec. 13 dejaba
  vivo al trabajador. Con `PAGOS_HABILITADO` apagado responden 503 `pagos_apagados` solo
  `pagos-alta-vendedor` y las acciones `crear` y `pagar` de `pagos-reserva`; entregar, cancelar,
  sincronizar, webhook y trabajador siguen para que las ordenes vivas terminen. La UI esconde
  solo las entradas. design sec. 2; T-14, T-15.
- **B23. Revelar con codigo congelado** (decidido por recomendacion). Design y spec chocaban; gana
  la spec: una revelacion nueva reemplaza el codigo, quita `congelado` y reinicia los intentos
  del codigo; `bloqueado_hasta` se respeta. design sec. 6; T-03.
- **B24. Contador de intentos.** Un `RAISE` desharia el contador: `validar_codigo_entrega`
  devuelve `{ok: false, ...}` con un codigo incorrecto. design sec. 6; T-03.
- **B25. Anulacion automatica del proveedor** (decidido por recomendacion). Un pago anulado por
  vencimiento de la autorizacion (`cancellation_reason = 'automatic'`) no es fuera de banda:
  `cancelada` sin suspender; con codigo verificado, alerta. design sec. 6, spec; T-04.
- **B26. Borrado en cascada** (decidido por recomendacion). Borrar un producto borra sus ventas
  (20260505000001:86-88): un `BEFORE DELETE` en `sale_confirmations` rechaza con orden viva
  (`PT409 venta_con_orden_viva`). Efecto aceptado: no se borra un producto con un pago en curso.
  design sec. 5; T-06.
- **B27. Contracargos.** `ProveedorPagos` gana `consultarContracargo` para releer el contracargo
  antes de aplicarlo. design sec. 7; T-10, T-13.
- **B28. Caminos viejos a la venta** (decidido por recomendacion). `confirm_sale` y `cancel_sale`
  existen en la base fuera del repo y las retira el PR 138 (`fix/retirar-confirm-sale-20261206`). En vez de
  reescribir `confirmar_venta` y el guard, el disparador nuevo `pagos_guardia_venta_protegida`
  rechaza confirmar, completar, cancelar o expirar una venta `protegido` fuera del camino de pagos
  (bandera de transaccion `vicino.pagos_sistema`), venga de donde venga. design sec. 5; T-02.
- **B29. Disparadores de `messages`.** Los `BEFORE INSERT` de hoy no copian `texto` y el push de
  produccion es `AFTER INSERT` con la fila completa: el filtro va `BEFORE INSERT`, se llama
  `zz_pagos_codigo_en_chat` para correr el ultimo y, si no puede comprobar el codigo, deja pasar
  el mensaje con un WARNING; si lo hallo, sale tapado aunque no se pueda anotar. design sec. 9;
  T-06.
- **B30. Mensaje de la baja** (decidido por recomendacion). `delete-account` devolvia 500 con el
  texto de Postgres; con la baja bloqueada devuelve 409 `{code: 'cuenta_con_ordenes', error:
  <mensaje>}` y `/api/account/delete` no lo manda a Sentry. T-17, T-21.
- **B31. Una venta pendiente por chat.** `one_active_sale_per_chat` (20260424000002:3-5) deja una
  sola venta pendiente por chat y `expire_stale_confirmations` no vence una protegida con orden
  viva: mientras la orden viva (reclamo incluido), ese chat no abre otra venta. Aceptado para el
  piloto. Si la orden ya termino sin cobrarse, la venta vence a las 72 h como las demas (desde
  `20261222120000`, decidido por recomendacion). T-06.

## Global Constraints

- Montos en centavos enteros (`integer`), MXN. `monto_autorizado = round(precio_acordado * 100)`;
  `precio_acordado` es el total de la venta. Nunca un monto que mande el cliente.
- Topes: minimo 1000 y maximo 150000 por orden; 50000 mientras `ventas_protegidas_ok < 5`; 500000
  por vendedor en 7 dias; por comprador 2 ordenes vivas y 300000 en 7 dias; 5 autorizaciones
  fallidas por comprador en 24 h; 5 fallos de pago en una orden la cancelan.
- Plazos: `pagar_antes_de` = creacion + 12 h (`general`) o + 30 min (`comida`);
  `entregar_antes_de` = autorizacion + 72 h; `vence_autorizacion_at` =
  `least(autorizacion + 96 h, capture_before - 6 h)`; `reclamo_hasta` y `responder_hasta` = + 24 h
  (`general`) o + 2 h (`comida`); captura pendiente con mas de 10 min = alerta; baja bloqueada
  hasta 120 dias despues de `cerrada_at`; eventos procesados se purgan a los 90 dias; latido
  revisado cada 5 min; cada pago se compara con el proveedor una vez al dia, y a los 2 dias sin
  compararse hay alerta (los plazos, en `pagos_por_comparar`).
- Codigo: 6 digitos, 60 min, HMAC-SHA256 con la llave de Vault `pagos_codigo_llave`; 5 fallos ->
  15 min de bloqueo; 10 -> congelado hasta otra revelacion; 20 en 30 dias sobre las ordenes del
  vendedor -> cuenta `suspendida`; maximo 10 revelaciones por orden.
- Estados vivos: `pendiente_pago`, `autorizada`, `captura_pendiente`, `captura_fallida`,
  `en_disputa`. Terminales: `cancelada`, `expirada`, `reembolsada`. `cobrada` no es viva ni
  terminal.
- SQL: toda funcion `SECURITY DEFINER` con `SET search_path = ''` y nombres calificados;
  `REVOKE ALL ... FROM PUBLIC, anon, authenticated` (y `service_role` en las internas) y luego el
  `GRANT` justo, porque Supabase da ALL por defecto a tablas y funciones nuevas; cada migracion
  termina con un `DO $verify$` que comprueba privilegios con `has_function_privilege`,
  `has_table_privilege` y `has_column_privilege`. Errores con `SQLSTATE` `42501`, `PT404`,
  `PT409` o `PT422` y un `HINT` de la lista del contrato; nunca texto de Postgres al usuario.
- RPC de servicio y de admin empiezan con `IF coalesce((SELECT auth.role()), '') <> 'service_role'
  THEN RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor'; END IF;`.
- Orden de bloqueo, en toda funcion que cambie una orden (de cliente, de servicio o de admin):
  leer sin bloqueo los ids de chat y venta, y bloquear chat (si hay) -> venta (si hay) ->
  `pg_advisory_xact_lock(hashtextextended('pagos:vendedor:' || id, 0))` y lo mismo con
  `'pagos:comprador:'` (solo `crear_orden_protegida`) -> orden; despues volver a comprobar el
  estado. Es el orden de `confirmar_venta` (20260925010000:176-185): el disparador de completar
  toca el producto y el aviso toca el chat. El camino `repetida` de `crear_orden_protegida` lee
  la orden sin `FOR UPDATE`. Toda transicion pasa por `pagos_cambiar_estado`, que supone esos
  bloqueos tomados.
- Migraciones nuevas `20261217090000` a `20261217090600`, cada una con su reversa en
  `docs/rollback/<archivo>_rollback.sql`; la de cron (`120600`) se aplica la ultima.
- Nunca en Sentry, logs, push, correo, Realtime ni en `datos` de la bitacora: codigos, montos con
  nombre, textos del usuario ni mensajes del proveedor. Solo hints e ids internos.
- Edge: la logica pura no usa `Deno` ni `npm:` e importa con rutas relativas `.ts` (corre en `tsx`
  y en Deno); solo `index.ts`, `arranque.ts`, `supabase.ts`, `proveedor-stripe.ts` y `sentry.ts`
  usan `Deno` o `npm:`, con versiones exactas.
- Llave de Stripe restringida: `rk_test_` con `PAGOS_MODO=prueba`, `rk_live_` con `produccion`. El
  proveedor falso nunca corre con `PAGOS_MODO=produccion`.
- Web: antes de escribir rutas, params o cabeceras de Next, leer la guia en
  `apps/web/node_modules/next/dist/docs/` (`apps/web/AGENTS.md`); validar 375x812 y 1280x800
  antes de encender banderas (`apps/web/CLAUDE.md`). Sin `console.log`. Errores al usuario solo
  por `apps/web/lib/pagos/errores.ts`.
- Textos (en la UI con acentos y signos de apertura): nombre "Pago al recibir"; "Tu banco aparta
  el monto; se cobra cuando das tu codigo."; "Si usas tarjeta de debito, tu banco puede
  mostrarlo como cargo; se libera si no hay entrega."; boton "Ya estoy con el vendedor"; aviso
  "Nunca lo envies por mensaje. Quien te lo pida por chat te quiere estafar."; vendedor "No
  entregues hasta ver Cobrado." y "Teclear codigo"; tarifa "El procesador cobra su tarifa por
  cada pago con tarjeta." Prohibido en pantallas y avisos: "garantia", "escrow", "deposito en
  garantia", "gratis", "comision 0", "pago protegido".
- Commits ASCII con `git add` de rutas explicitas; `pnpm build` local antes de cada push
  (leccion 1 de `CLAUDE.md`).

## Review Focus

1. Doble toque o red lenta al crear, pagar o cobrar: una orden, un PaymentIntent y una captura.
   Pruebas: T-03 "crear: solo el comprador y una orden por venta", T-15 "reserva: pagar dos
   veces reusa la clave", T-12 "captura con timeout tras capturar no cobra dos veces".
2. Pago tardio sobre una orden vencida o cancelada: la autorizacion se anula y nunca se cobra.
   Prueba: T-04 "aplicar: autorizacion tardia sobre orden expirada crea anular".
3. Codigo escrito con espacios, guiones, digitos de ancho completo o dentro de otro numero: el
   filtro lo atrapa y un mensaje sin el codigo pasa igual. Prueba: T-06 "filtro del chat".
4. Cuenta del vendedor que cambia a media orden (restringida, suspendida o desvinculada): no se
   cobra con otra cuenta y la orden viva se puede cancelar. Pruebas: T-03 "validar con otra
   cuenta", T-05 "admin: desvincular con orden viva".
5. Borrar la cuenta o el producto con un pago vivo: rechazo claro y nada borrado; pasados 120 dias,
   baja con la orden anonima. Pruebas: T-06 "baja con orden reciente", "baja a los 120 dias" y
   "borrar producto con orden viva".

## PASO 0: definiciones vigentes (master `df021126`)

T-00 vuelve a comprobarlas. Las marcadas (difiere) contradicen al design.

1. `confirmar_venta`: 20260925010000:164-220; rama del comprador :199-205. No se reescribe (B28).
2. `guard_sale_confirmation_client_update`: 20260925010000:224-256, `SECURITY INVOKER`; deja pasar
   todo cuando `auth.uid()` es NULL (:229), o sea por el canal de servicio. No se reescribe.
3. Permisos de `sale_confirmations`: 20260925010000:266-275 (UPDATE de cliente solo `status` y
   `cancel*`, :273-274; SELECT por columna, :275).
4. `expire_stale_confirmations`: 20260320000007:96-108.
5. `check_sale_completion` 20261102120100:211-236 (completa con ambas confirmaciones y da puntos
   salvo `cuentas_internas`, 20261102120000:62); `handle_sale_cancellation` :240-258 (resta
   puntos solo con `cancelled_by` no nulo).
6. `delete_user_data`: 20260912230000:2064 (chequeos :2077-2087, primer DELETE :2090, permisos
   :2358-2359). (difiere: el design pedia conservar las ventas.)
7. FKs de `sale_confirmations`: comprador y vendedor `CASCADE` (20260505000001:29-35), chat
   `SET NULL` (:45-47), producto `CASCADE` (:86-88).
8. `sale_status` 20260320000001:10; `tipo_entrega` default `'pickup'`, valores `pickup` o `envio`
   (20260320000007:2-38) (difiere: no existe `persona`); `precio_acordado` es el total
   (`apps/web/app/admin/page.tsx:65` y `apps/web/app/seller/page.tsx:39` lo suman sin
   `cantidad`); una venta pendiente por chat (20260424000002:3-5).
9. `messages`: `message_type` sin CHECK (20260501000001:14); INSERT de cliente solo `user_text`
   (20261023010000:48-53); sin UPDATE de cliente; indices unicos parciales por tipo
   (20260501000001:41-43, 20260925010000:16-18, 20261023010000:8-9).
10. `BEFORE INSERT` en `messages`: `metricas_validar_contexto` (20261202120000:535),
    `on_new_message` (20260320000009:93), `trg_messages_purchase_intent_status`
    (20261023010000:44); `AFTER INSERT`: `on_new_message_notify` (20260411000002:48),
    `metricas_mensaje` (20261202120000:587) y el push de produccion, que no esta en el repo y
    manda `to_jsonb(NEW)` (20260826090000_push_triggers_timeout_and_vault.sql:36-73).
11. Admin: `user_roles.role = 'admin'` directo; `has_role` falla por el canal de servicio
    (20261118130000:5-13, :51-58); patron `admin_set_user_role_secure` y Server Action con clave
    (`apps/web/app/admin/users/actions.ts`). (difiere: sec. 2 del design.)
12. Edge con JWT: `supabase/functions/delete-account/index.ts:24-53` (`SUPABASE_URL`,
    `SB_PUBLISHABLE_KEY`, `SB_SECRET_KEY`); `supabase/config.toml:43-76`. No existe
    `supabase/functions/_shared`.
13. Cron con pg_net: 20260826061500:32-66 (URL de produccion escrita en :55, secreto `cron_secret`
    en Vault, `timeout_milliseconds := 30000`).
14. Suspension `vicino_guard.cuenta_suspendida()` 20260912120000:40-51; bloqueos
    `bloqueados_conmigo` 20260912100000:60.
15. Categorias de producto: `packages/shared/src/constants/categories.ts:16-34,47,53-62`.
    (difiere: no existe `dulces`.)
16. Pruebas: plantilla `scripts/test-venta-chat-sql.ts` (CI `security.yml:207`) (difiere);
    `auth.role()` de prueba en `scripts/test-roles-sin-atajos.ts:48-49`; pgcrypto de PGlite en
    `@electric-sql/pglite/contrib/pgcrypto`; el saneo de Sentry corre por patron
    `"lib/observability/*.test.ts"` (`security.yml`, paso "Saneo de privacidad de Sentry").
17. Chat: `ChatOperationCard` en `chat-window.tsx:981`; operaciones solo para `purchase_intent` y
    `sale_proposed` (:177, :945); texto plano en :986-988; `sale-confirmation-card.tsx` es solo un
    tipo legado. `ChatOperation` trae `saleId`, `status`, `buyerId`, `sellerId`,
    `buyerConfirmed`, `sellerConfirmed`, `kind` (`apps/web/lib/chat/operations.ts:4-15`).
18. Web: `void cargarReplay()` en `instrumentation-client.ts:87` (funcion :109-121); CSP de
    reporte `next.config.ts:313-341`, `X-Frame-Options: DENY` :348, `headers()` :408-415.
19. Adjuntos: bucket privado `chat-media`, rutas `${chatId}/${userId}/${uuid}.webp`
    (`apps/web/lib/chat/attachments.ts:87`).
20. `audit_log` (20260425000003) inmutable (20260429120004), retencion de 5 anios.
21. Baja: `delete-account-section.tsx` -> `/api/account/delete` (pasa `fnData.error` y el status,
    :93-98, y manda a Sentry todo no-OK, :77) -> funcion `delete-account` (500 con el detalle de
    Postgres, :84-93).
22. Ultima migracion del repo: `20261202120000_metricas_comportamiento_privadas.sql`.

## Contrato compartido

### Estados y transiciones

```
pendiente_pago    -> autorizada | expirada | cancelada
autorizada        -> captura_pendiente | cancelada | en_disputa
captura_pendiente -> cobrada | captura_fallida
captura_fallida   -> captura_pendiente | cancelada | en_disputa
cobrada           -> en_disputa | reembolsada
en_disputa        -> cobrada | captura_pendiente | cancelada | reembolsada
cancelada, expirada, reembolsada -> (ninguna)
```

17 pares validos de 81. `en_disputa -> cobrada` exige `monto_capturado > 0`.

### Tablas y columnas visibles (T-01)

RLS activo en todas; sin INSERT, UPDATE ni DELETE para `anon` ni `authenticated`.

| Tabla | Columnas | `authenticated` ve |
|---|---|---|
| `pagos_categorias` | `slug` PK, `permitida`, `clase_plazo` (`general`, `comida`), `actualizada_at` | nada |
| `pagos_cuentas_vendedor` | `id`, `user_id` (unico, FK `profiles` `ON DELETE SET NULL`), `proveedor` (`stripe`, `falso`), `cuenta_externa_id` (nula), `estado` (`pendiente`, `activa`, `restringida`, `suspendida`, `desconectada`), `puede_cobrar`, `habilitado_piloto`, `ventas_protegidas_ok`, `vinculaciones`, `suspendida_motivo`, `codigos_contados_desde` (21-dic), `creada_at`, `actualizada_at`; `UNIQUE (proveedor, cuenta_externa_id)` | su fila: `id`, `user_id`, `estado`, `puede_cobrar`, `habilitado_piloto`, `ventas_protegidas_ok`, `creada_at`, `actualizada_at` |
| `ordenes_pago` | `id`, `sale_confirmation_id` (unica, nula, FK `ON DELETE SET NULL`), `buyer_id`, `seller_id`, `chat_id` (sin FK), `proveedor`, `cuenta_externa_id` NOT NULL, `pago_externo_id`, `estado`, `clase_plazo`, `tipo_entrega` (`pickup`), `monto_producto` (>0), `monto_envio` (0), `comision_vicino` (0), `monto_autorizado` (= producto + envio), `monto_capturado` (0..autorizado), `monto_reembolsado` (0..capturado), `pagar_antes_de`, `autorizada_at`, `entregar_antes_de`, `vence_autorizacion_at`, `capture_before`, `cobrada_at`, `cerrada_at`, `reclamo_hasta`, `intentos_pago_fallidos`, `terminos_version` (`'piloto-2026-12'`), `creada_at`, `actualizada_at`, `comparada_at` y `comparacion_tomada_at` (desde `20261231000900`), `sin_acceso_at`, `sin_acceso_confirmado_at` y `acceso_volvio_at` (desde `20261231007500`); `UNIQUE (proveedor, pago_externo_id)` | si `auth.uid()` es comprador o vendedor: todas menos `proveedor`, `cuenta_externa_id`, `pago_externo_id`, `capture_before`, `comparada_at`, `comparacion_tomada_at`, `sin_acceso_at`, `sin_acceso_confirmado_at`, `acceso_volvio_at` |
| `ordenes_codigo_entrega` | `orden_id` PK, `codigo_hmac`, `vence_at`, `intentos_fallidos`, `bloqueado_hasta`, `congelado`, `revelaciones` (0..10), `verificado_at` | nada |
| `ordenes_historial` | `id` identity, `orden_id`, `de`, `a`, `evento`, `actor_id` (sin FK), `datos` jsonb, `creado_at` | partes: `id`, `orden_id`, `de`, `a`, `evento`, `creado_at` |
| `pagos_operaciones` | `id` (= clave de idempotencia), `orden_id`, `tipo` (`reservar`, `capturar`, `anular`, `reembolsar`), `monto`, `estado` (`pendiente`, `ok`, `fallo`), `intentos`, `siguiente_intento_at`, `ultimo_intento_at`, `respuesta` jsonb (solo hint y estado del pago), `actor_id`, `creada_at`, `resuelta_at`; unicos parciales: `(orden_id, tipo) WHERE estado='pendiente'`, `(orden_id) WHERE tipo='capturar' AND estado='ok'`, `(orden_id) WHERE tipo='reservar' AND estado='ok'` | nada |
| `pagos_eventos` | `id`, `proveedor`, `evento_externo_id`, `tipo`, `cuenta_externa_id`, `objeto_id`, `contracargo_id`, `livemode`, `recibido_at`, `procesado_at`, `intentos`, `siguiente_intento_at`, `error`; `UNIQUE (proveedor, evento_externo_id)` | nada |
| `ordenes_reclamos` | `id`, `orden_id`, `motivo` (`no_recibido`, `no_coincide`, `danado`, `otro`), `descripcion` (10..1000), `evidencia` text[] (<= 3), `codigo_en_chat`, `respuesta` (10..1000), `respondido_at`, `responder_hasta`, `estado` (`abierto`, `resuelto`), `resultado`, `monto_reembolso`, `resuelto_por` (sin FK), `nota_admin`, `abierto_at`, `resuelto_at`; uno `abierto` por orden | partes: todas menos `codigo_en_chat`, `resuelto_por`, `nota_admin` |
| `pagos_contracargos` | `id`, `orden_id`, `proveedor`, `contracargo_externo_id` (unico con proveedor), `monto`, `motivo`, `estado` (`abierto`, `ganado`, `perdido`), `fecha_limite`, `creado_at`, `actualizado_at` | nada |
| `pagos_alertas` | `id`, `tipo`, `orden_id`, `cuenta_id`, `detalle` jsonb, `creada_at`, `atendida_at`, `atendida_por`, `nota`; unico `(tipo, coalesce(orden_id, <uuid cero>), coalesce(cuenta_id, <uuid cero>)) WHERE atendida_at IS NULL` | nada |
| `pagos_latido` | `id boolean` PK `CHECK (id)`, `ultimo_at`, `detalle` | nada |
| `pagos_pausa_general` | `unica boolean` PK `CHECK (unica)`, `desde` (NULL o sin fila: no hay pausa); desde `20261231000400` | nada |
| `sale_confirmations` | `+ modo_cobro text NOT NULL DEFAULT 'directo' CHECK (modo_cobro IN ('directo','protegido'))` | `GRANT SELECT (modo_cobro)`; sin UPDATE |
| `messages` | indice `messages_unique_pago_aviso` en `(sale_confirmation_id, message_type) WHERE message_type IN ('pago_apartado','pago_cobrado') AND sale_confirmation_id IS NOT NULL` | igual que hoy |

Tipos de alerta: `fuera_de_banda`, `captura_fallida`, `captura_atascada`, `operacion_atascada`,
`anulacion_fallida`, `reembolso_fallido`, `autorizacion_vencida`, `autorizacion_por_vencer`,
`vendedor_suspendido`, `contracargo`, `reclamo_abierto`, `evento_atascado`,
`trabajador_sin_latido`, `inconsistencia` y, desde `20261222140000`, `aviso_fallido`. La
`inconsistencia` cuenta cosas distintas: `detalle.motivo` dice cual.

Codigo: `lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) %
1000000)::text, 6, '0')`. HMAC: `encode(extensions.hmac(orden_id::text || ':' || codigo, llave,
'sha256'), 'hex')`.

### RPC de cliente (T-03; `GRANT EXECUTE ... TO authenticated`)

- `pagos_puede_ofrecer(p_sale_id uuid) RETURNS boolean`, `STABLE`. `true` solo si quien llama es
  el comprador y la venta pasaria todos los chequeos de `crear_orden_protegida` menos los topes, con
  `modo_cobro = 'directo'`. Nunca lanza por datos: devuelve `false`.
- `crear_orden_protegida(p_sale_id uuid) RETURNS jsonb` -> `{orden_id, estado, repetida}`. Bloquea
  y valida en este orden: sesion (`42501 no_autorizado`); comprador oculto (`42501
  cuenta_suspendida`); venta existe, quien llama es el comprador y no hay bloqueo entre ellos
  (`PT404 venta_no_disponible`); si ya hay orden de esa venta la devuelve con `repetida: true` en
  cualquier estado; `pending_confirmation` (`PT409 venta_no_pendiente`); `seller_confirmed` y sin
  `buyer_confirmed` (`venta_no_elegible`); entrega (`entrega_no_permitida`); producto `producto`
  con categoria permitida (`categoria_no_permitida`); vendedor con fila `habilitado_piloto` y no
  oculto (`vendedor_no_habilitado`); cuenta `activa` con `puede_cobrar` (`cobro_suspendido`);
  monto (`PT422 monto_fuera_de_rango`); topes en este orden: `tope_primeras_ventas`,
  `tope_semanal_vendedor`, `tope_ordenes_abiertas`, `tope_semanal_comprador`,
  `demasiados_intentos`. Crea la orden `pendiente_pago` con la cuenta y la clase de plazo del
  momento, pone `modo_cobro = 'protegido'` y anota `orden.creada`.
- `revelar_codigo_entrega(p_orden_id uuid) RETURNS jsonb` -> `{codigo, vence_at,
  revelaciones_restantes}`. Solo el comprador (`PT404 orden_no_disponible`), orden `autorizada`
  (`PT409 orden_no_autorizada`), menos de 10 revelaciones (`limite_revelaciones`). Codigo nuevo,
  `vence_at = now() + 60 min`, `congelado = false`, `intentos_fallidos = 0`, `bloqueado_hasta`
  intacto; anota `codigo.revelado` (sin el codigo).
- `validar_codigo_entrega(p_orden_id uuid, p_codigo text) RETURNS jsonb` -> `{ok: true,
  operacion_id}` o `{ok: false, motivo: 'codigo_incorrecto', intentos_restantes,
  bloqueado_hasta, congelado}`. Quita todo lo que no sea digito. Chequeos en orden: sesion y
  suspension (`42501`); vendedor de la orden (`PT404 orden_no_disponible`); `autorizada`
  (`PT409 orden_no_autorizada`); cuenta del vendedor con la misma `cuenta_externa_id` que la orden
  (`cuenta_no_coincide`) y `activa` con `puede_cobrar` (`cobro_suspendido`); 6 digitos
  (`PT422 codigo_invalido`); hay codigo (`PT409 sin_codigo`); no vencido (`codigo_vencido`);
  no congelado (`codigo_congelado`); `bloqueado_hasta <= now()` (`codigo_bloqueado`). Incorrecto:
  `intentos_fallidos + 1`, anota `codigo.fallido`, al 5o y 10o fallo `bloqueado_hasta = now() +
  15 min`, al 10o `congelado`; 20 `codigo.fallido` en 30 dias sobre ordenes del vendedor, hasta 5
  por comprador (o por orden, si el comprador se dio de baja) y posteriores a
  `codigos_contados_desde` -> cuenta `suspendida` (`suspendida_motivo = 'codigos_fallidos'`) y
  alerta `vendedor_suspendido`;
  `intentos_restantes = 0` si quedo bloqueado o congelado, si no `5 - intentos_fallidos % 5`.
  Correcto: `codigo_hmac = NULL`, `verificado_at = now()`, orden -> `captura_pendiente`, operacion
  `capturar` por `monto_autorizado`.
- `cancelar_orden(p_orden_id uuid, p_motivo text DEFAULT NULL) RETURNS jsonb` -> `{estado:
  'cancelada', operacion_id}`. Comprador o vendedor (`PT404 orden_no_disponible`); `p_motivo`
  NULL o `cambio_de_planes`, `no_se_presento`, `otro` (`PT422 motivo_invalido`); ya `cancelada`
  -> misma respuesta sin efecto; solo desde `pendiente_pago` o `autorizada` sin `verificado_at`
  (`PT409 estado_no_permite`). Venta `cancelled` con `cancelled_by` = quien cancela; `anular` si
  hay `pago_externo_id`.
- `abrir_reclamo_orden(p_orden_id uuid, p_motivo text, p_descripcion text, p_evidencia text[]
  DEFAULT '{}') RETURNS uuid`. Solo el comprador (`PT404 orden_no_disponible`); `PT422`
  `motivo_invalido`, `descripcion_invalida`, `evidencia_invalida` (mas de 3, o ruta distinta de
  `<chat_id de la orden>/<comprador>/<uuid>.webp` o sin fila en `storage.objects` del bucket
  `chat-media`); `PT409 reclamo_ya_abierto`, `estado_no_permite` (fuera de `autorizada`,
  `captura_fallida`, `cobrada`), `reclamo_fuera_de_plazo` (`cobrada` y `now() > reclamo_hasta`).
  Orden -> `en_disputa` (evento `reclamo.abierto`), `responder_hasta` segun `clase_plazo`,
  `codigo_en_chat` = hay `codigo_en_chat` en la bitacora de la orden, alerta `reclamo_abierto`.
- `responder_reclamo_orden(p_reclamo_id uuid, p_respuesta text) RETURNS void`. Solo el vendedor
  (`PT404 reclamo_no_disponible`); `PT409 reclamo_cerrado`, `reclamo_ya_respondido`,
  `respuesta_fuera_de_plazo`; `PT422 respuesta_invalida`. Al guardarla escribe el aviso
  `pago_reclamo_respondido` en el chat (`20261227000900`); si el aviso falla, la respuesta queda.

Las operaciones que crea un RPC de cliente nacen con `siguiente_intento_at = now() + interval '2
minutes'`, para que el trabajador no compita con la peticion que las ejecuta.

### RPC de servicio (T-04; `GRANT EXECUTE ... TO service_role`)

- `pagos_datos_cuenta(p_user_id uuid) RETURNS jsonb` -> `{id, habilitado_piloto, estado,
  puede_cobrar, proveedor, cuenta_externa_id, vinculaciones}` o `null`.
- `pagos_registrar_cuenta(p_user_id uuid, p_proveedor text, p_cuenta_externa_id text) RETURNS
  void`. Sin fila habilitada `PT404 cuenta_no_disponible`; cuenta NULL -> la pone; igual -> nada;
  distinta -> `PT409 cuenta_ya_vinculada`; de otro vendedor -> `PT409 cuenta_en_uso`.
- `pagos_actualizar_cuenta(p_proveedor text, p_cuenta_externa_id text, p_estado text,
  p_puede_cobrar boolean) RETURNS boolean`. `false` si no existe; con `suspendida` o
  `desconectada` solo cambia `puede_cobrar`.
- `pagos_iniciar_reserva(p_orden_id uuid, p_user_id uuid) RETURNS jsonb` -> `{operacion_id, monto,
  comision, cuenta_externa_id, pago_externo_id, estado_orden}`. `p_user_id` debe ser el comprador
  (`PT404 orden_no_disponible`); `pendiente_pago` (`PT409 estado_no_permite`); desde
  `20261223234000`, sin bloqueo entre las partes (`PT404 orden_no_disponible`); cuenta del vendedor
  igual a la de la orden, `activa` y con `puede_cobrar` (`PT409 cobro_suspendido`). Devuelve la
  `reservar` pendiente u `ok`; crea otra solo si no hay o la ultima fue `fallo` sin
  `pago_externo_id`.
- `pagos_registrar_reserva(p_operacion_id uuid, p_pago_externo_id text) RETURNS void`. Pone
  `pago_externo_id` si era NULL (igual -> nada; distinto -> `PT409 pago_ya_registrado`) y la
  operacion `ok`.
- `pagos_datos_orden(p_orden_id uuid, p_user_id uuid) RETURNS jsonb` -> `{estado, proveedor,
  cuenta_externa_id, pago_externo_id, monto_autorizado}`; `PT404 orden_no_disponible` si
  `p_user_id` no es parte.
- `pagos_datos_operacion(p_operacion_id uuid) RETURNS jsonb` -> `DatosOperacion` (tipos TS);
  `PT404 operacion_no_disponible`. Desde `20261222110000`, su `monto_reembolsado` va sin lo
  perdido en contracargos, porque se compara con el del proveedor; y el `monto` de un `reembolsar`
  es a lo mas lo que falta por devolver. Con todo ya devuelto, los dos van enteros.
- `registrar_resultado_operacion(p_operacion_id uuid, p_resultado text, p_pago jsonb DEFAULT NULL,
  p_codigo text DEFAULT NULL) RETURNS jsonb` -> `{estado_orden, estado_operacion, alerta}`.
  `p_resultado` en `ok`, `rechazo`, `desconocido` (`PT422 evento_invalido`); `ok` exige `p_pago`;
  `p_codigo` (el de `ResultadoOperacion`) va a `respuesta`. Sin efecto si la operacion ya no esta
  pendiente. Reglas en "Reconciliacion".
- `pagos_registrar_evento(p_proveedor text, p_evento_externo_id text, p_tipo text,
  p_cuenta_externa_id text, p_objeto_id text, p_contracargo_id text, p_livemode boolean) RETURNS
  uuid`; `NULL` si ya estaba.
- `aplicar_evento_pago(p_evento jsonb) RETURNS jsonb` -> `{aplicado, motivo, orden_id, estado,
  alerta}`. `p_evento` es un `EventoNormalizado`; `motivo` en `repetido`, `orden_no_encontrada`,
  `cuenta_no_encontrada`, `anulada_tarde` o NULL; `PT422 evento_invalido` si falta un campo. Con
  `eventoId` (desde `20261222110000`) la fila de `pagos_eventos` se bloquea, debe ser del mismo
  proveedor, tipo y cuenta (si no, `PT422 evento_invalido`), y queda procesada en la misma
  transaccion; si ya lo estaba, `repetido` sin tocar nada. Con `orden_no_encontrada` o
  `cuenta_no_encontrada` sigue en el buzon.
- `pagos_marcar_evento(p_evento_id uuid, p_procesado boolean, p_error text DEFAULT NULL) RETURNS
  void`. No procesado: `intentos + 1`, `siguiente_intento_at = now() + least(2^intentos, 60)
  min`; al 20o, alerta `evento_atascado` y `siguiente_intento_at = NULL`. `p_error` es un hint.
- `pagos_tomar_eventos(p_limite integer DEFAULT 20) RETURNS jsonb` -> arreglo de
  `EventoPendiente`; `FOR UPDATE SKIP LOCKED`, arriendo de 2 min.
- `pagos_tomar_operaciones(p_limite integer DEFAULT 20) RETURNS jsonb` -> arreglo de
  `{operacion_id, tipo}` pendientes y vencidas, sin `reservar`; arriendo de 2 min.
- `pagos_por_vencer(p_limite integer DEFAULT 20) RETURNS jsonb` (anadida el 22-dic,
  `20261223235600`) -> arreglo de `{orden_id, proveedor, cuenta_externa_id,
  pago_externo_id}`: las `pendiente_pago` con pago externo y `pagar_antes_de < now() + 2 min`; da 100 a
  lo mas. Desde `20261231003100` se quedan las de plazo mas viejo y, si caben, las que ya fallaron al
  vencer; salen en el orden contrario al que se preguntan. El trabajador pide las 100 y, hasta donde alcanzan sus
  20 s, relee cada pago desde el final de la lista y lo aplica como `pago.sincronizado` antes de
  llamar a `vencer_ordenes`.
- `vencer_ordenes() RETURNS jsonb` -> `{expiradas, canceladas, alertas}`, con `alertas` =
  `[{alerta, orden_id}]`, las que abrio (desde `20261222120000`; antes era un conteo):
  `pendiente_pago` vencida -> `expirada` (+ `anular` si hay pago externo); `autorizada` con
  `entregar_antes_de < now()` -> `cancelada` + `anular`; `captura_pendiente` sin cambios hace mas
  de 10 min -> alerta `captura_atascada` (nunca anula); viva sin captura con
  `vence_autorizacion_at - 6 h < now()` -> alerta `autorizacion_por_vencer`; `reservar` pendiente
  de orden terminal -> `fallo`. Hasta 20 ordenes por vuelta de las 60 que mira, primero la de
  plazo mas viejo, y nunca espera un candado: la que esta en uso queda para la siguiente vuelta y
  la que falla deja un WARNING y la alerta `inconsistencia` (`detalle.motivo =
  'vencimiento_fallido'`) sin detener a las demas. Las que ya fallaron (tuvieron una
  `inconsistencia`) van al final y al azar. Cada alerta se abre una vez por episodio: si desde el
  ultimo cambio de la orden ya hubo una igual, abierta o atendida, no se repite; la de
  `vencimiento_fallido` se repite a las 24 horas de atendida. Desde `20261231003100` deja de vencer a los 5 s
  y de abrir alertas a los 6: lo demas sigue en la vuelta siguiente.
- `pagos_registrar_latido(p_detalle jsonb DEFAULT '{}') RETURNS void`.
- `pagos_purgar_eventos() RETURNS integer`: borra procesados de mas de 90 dias.
- `pagos_tomar_comparaciones(p_limite integer DEFAULT 20) RETURNS jsonb` (anadida el 26-dic,
  `20261231000900`) -> arreglo de `{orden_id, proveedor, cuenta_externa_id, pago_externo_id}`: las de
  `pagos_por_comparar`, primero la que lleva mas tiempo; 100 a lo mas; `FOR UPDATE SKIP LOCKED`,
  arriendo de 6 horas (`comparacion_tomada_at`).
- `pagos_anotar_comparacion(p_orden_id uuid, p_pago jsonb, p_contracargos jsonb DEFAULT '[]') RETURNS
  text` (anadida el 26-dic, `20261231000900`): pone `comparada_at` con lo que se acaba de leer y
  aplicar, un `PagoNormalizado` y un arreglo de `ContracargoNormalizado`. No toca `actualizada_at`. Si
  no cuadra abre `inconsistencia` con `detalle` = `{motivo, estado_pago, capturado, reembolsado,
  estado?}` y contesta `'inconsistencia'`; si la ultima que abrio para esa orden dice lo mismo, abierta
  o atendida, contesta NULL. Si cuadra, les pone `ya_cuadro` en `detalle` a las que haya abierto: la
  misma diferencia, si regresa, vuelve a avisar. `motivo`: `otro_cobrado`, `otro_devuelto`,
  `sigue_apartado`, `otra_disputa`. No juzga la orden que se movio en los ultimos 10 min, ni la que
  tiene una operacion pendiente o resuelta en ese rato.
  `PT422 evento_invalido`, `PT404 orden_no_disponible`.
- `pagos_anotar_sin_acceso(p_orden_id uuid, p_llave_sirve boolean DEFAULT false) RETURNS void` (anadida el
  29-dic, `20261231007500`): el proveedor no dejo leer el pago porque la cuenta no da acceso. Pone
  `sin_acceso_at` (la ultima negativa), y `sin_acceso_confirmado_at` si `p_llave_sirve` (otra cuenta contesto en
  esa pasada) o si otra cuenta se comparo en la ultima media hora y despues de la negativa anterior. Si la cuenta
  contesta por otra orden, `pagos_revisar_latido` quita las dos y pone `acceso_volvio_at`.
  `pagos_anotar_comparacion` quita las tres.
  `PT404 orden_no_disponible`.

### RPC de admin (T-05; `GRANT EXECUTE ... TO service_role`)

Todas: `canal_de_servidor`; `p_actor_id` con fila admin en `user_roles` (`42501 no_es_admin`);
`p_nota` de 10 a 1000 (`PT422 nota_requerida`); una fila en `audit_log` con `action =
'pagos.<nombre>'` y `metadata` sin datos personales.

- `pagos_habilitar_vendedor_piloto(p_actor_id uuid, p_user_id uuid, p_habilitar boolean, p_nota
  text) RETURNS jsonb` -> `{habilitado_piloto, estado}`. Crea la fila si falta; `p_actor_id =
  p_user_id` -> `42501 admin_es_parte`.
- `pagos_desvincular_cuenta(p_actor_id uuid, p_user_id uuid, p_nota text) RETURNS void`.
  `PT404 cuenta_no_disponible`; orden viva del vendedor -> `PT409 cuenta_con_ordenes_vivas`;
  cuenta NULL, `estado = 'pendiente'` (una `suspendida` sigue `suspendida`), `puede_cobrar = false`,
  `vinculaciones + 1`; `p_actor_id = p_user_id` -> `42501 admin_es_parte`.
- `pagos_reactivar_cuenta(p_actor_id uuid, p_user_id uuid, p_nota text) RETURNS jsonb` -> `{estado}`
  (anadida el 21-dic, `20261222100000`, que se aplica en la misma ventana que `20261222110000`: sin
  ella, releer un pago ya anotado suspende otra vez). Solo una `suspendida`
  (`PT409 estado_no_permite`); sin fila `PT404 cuenta_no_disponible`; la propia ->
  `42501 admin_es_parte`. Queda `activa` si
  `puede_cobrar`, si no `restringida`, y `pendiente` sin cuenta vinculada; borra
  `suspendida_motivo`, pone `codigos_contados_desde = now()` y atiende su `vendedor_suspendido`.
- `pagos_pausar_todos(p_actor_id uuid, p_nota text) RETURNS jsonb` -> `{vendedores}` y
  `pagos_reanudar_todos(p_actor_id uuid, p_nota text) RETURNS jsonb` -> `{vendedores, siguen}`
  (anadidas el 26-dic, `20261231000400`). La primera deja `suspendida` con motivo `pausa_general` a
  quien puede cobrar o va a medio alta; mientras dura, habilitar o sacar de `suspendida` ->
  `PT409 pausa_general`. La segunda regresa solo a los de ese motivo sin alerta abierta; los demas
  pasan al motivo `pausa_con_alerta`, para que otra pausa no los regrese, y salen con
  `pagos_reactivar_cuenta`. Repetirlas no cambia nada ni deja otra fila en `audit_log`.
- `resolver_reclamo_orden(p_actor_id uuid, p_reclamo_id uuid, p_resultado text, p_nota text,
  p_monto_reembolso integer DEFAULT NULL) RETURNS jsonb` -> `{estado, operacion_id}`.
  `PT404 reclamo_no_disponible`; admin comprador o vendedor -> `42501 admin_es_parte`; resuelto
  -> `PT409 reclamo_cerrado`. `anular` (sin captura) -> `cancelada` + `anular`; `capturar` (sin
  captura, con `verificado_at`) -> `captura_pendiente` + `capturar`; `reembolso_total` (con
  captura) -> `reembolsar` por `capturado - reembolsado`, la orden sigue `en_disputa` hasta que el
  proveedor confirme; `reembolso_parcial` (con captura y `0 < monto < capturado - reembolsado`,
  si no `PT422 monto_invalido`) -> `reembolsar`; `sin_efecto` (con captura) -> `cobrada`. Lo que
  no aplica -> `PT409 resultado_no_aplicable`; otro texto -> `PT422 accion_invalida`. Desde
  `20261222130000`: con un contracargo abierto -> `PT409 contracargo_abierto`; con una operacion
  pendiente -> `PT409 operacion_pendiente`; con todo ya reembolsado solo aplica `reembolso_total`,
  que deja la orden `reembolsada` sin otra operacion; si la orden ya salio de `en_disputa` por otro
  camino, el reclamo se cierra solo con lo que ya paso (`cancelada` -> `anular`, `reembolsada` ->
  `reembolso_total`, `cobrada` -> `sin_efecto`), sin operacion ni cambio de estado.
- `pagos_resolver_disputa(p_actor_id, p_orden_id, p_resultado, p_nota, p_monto_reembolso DEFAULT NULL)`
  (anadida el 17-dic tras la revision T-32): la salida de una orden `en_disputa` SIN reclamo (pago o
  reembolso fuera de banda). Mismos resultados y reglas que `resolver_reclamo_orden`, evento
  `disputa.resuelta`, atiende las alertas `fuera_de_banda`, `inconsistencia` y `reembolso_fallido`
  de la orden. `PT409 reclamo_abierto` (va por su reclamo),
  `contracargo_abierto` (lo cierra el proveedor), `operacion_pendiente` (el trabajador no ha terminado),
  `estado_no_permite` fuera de `en_disputa`. Mensajes: `reclamo_abierto` "Esta orden tiene un reclamo
  abierto: resuelvelo desde el reclamo."; `contracargo_abierto` "Hay un contracargo abierto: lo cierra
  el procesador."; `operacion_pendiente` "Hay un movimiento en curso con el procesador. Espera a que
  termine.".
- `pagos_resolver_captura_fallida(p_actor_id uuid, p_orden_id uuid, p_accion text, p_nota text)
  RETURNS jsonb` -> `{estado, operacion_id}`. Solo `captura_fallida` (`PT409 estado_no_permite`);
  `reintentar` -> `captura_pendiente` + `capturar`; `cancelar` -> `cancelada` + `anular`; otro ->
  `PT422 accion_invalida`; admin parte -> `admin_es_parte`.
- `pagos_atender_alerta(p_actor_id uuid, p_alerta_id uuid, p_nota text) RETURNS void`.
  `PT404 alerta_no_disponible`; de una orden o de una cuenta del admin -> `42501 admin_es_parte`.

### Internas (sin EXECUTE salvo el dueno)

- `pagos_transicion_valida(p_de text, p_a text) RETURNS boolean IMMUTABLE` (T-02).
- `pagos_cambiar_estado(p_orden_id uuid, p_de text, p_a text, p_evento text, p_actor uuid DEFAULT
  NULL, p_datos jsonb DEFAULT '{}') RETURNS public.ordenes_pago` (T-02). Exige `estado = p_de` y
  transicion valida (`PT409 estado_no_permite`). Fechas: `cerrada_at = now()` al entrar a
  `cobrada`, `cancelada`, `expirada` o `reembolsada`; `NULL` al entrar a `en_disputa`;
  `cobrada_at` y `reclamo_hasta` solo la primera vez. Una fila en la bitacora. Efectos en la venta
  (con `set_config('vicino.pagos_sistema', 'on', true)` justo antes del UPDATE y `'off'` justo
  despues), solo si la venta sigue `pending_confirmation`: `cobrada` -> `buyer_confirmed = true,
  buyer_confirmed_at = now()` y `ventas_protegidas_ok + 1` la primera vez; `cancelada` ->
  `cancelled`, `cancelled_by` = `p_actor` si es parte o NULL, `cancel_reason = 'pago_al_recibir'`;
  `expirada` -> `expired`. Avisos: `pago_apartado` al entrar a `autorizada`, `pago_cobrado` al
  entrar a `cobrada`.
- `pagos_hmac_codigo(p_orden_id uuid, p_codigo text, p_llave text DEFAULT NULL) RETURNS text`
  (T-02); lee Vault si `p_llave` es NULL.
- `pagos_alertar(p_tipo text, p_orden_id uuid DEFAULT NULL, p_cuenta_id uuid DEFAULT NULL,
  p_detalle jsonb DEFAULT '{}') RETURNS boolean` (T-02); `false` si ya habia una abierta igual.
- `pagos_aviso_chat(p_orden_id uuid, p_tipo text) RETURNS void` (T-02); sin chat no hace nada;
  `ON CONFLICT ... DO NOTHING`. Desde `20261222140000`: con un bloqueo entre las partes no escribe;
  si el aviso ya existe no lo intenta (los `BEFORE INSERT` sumarian un no leido); un error queda en
  un WARNING y en la alerta `aviso_fallido` (`detalle`: `aviso` y `sqlstate`), nadie lo reintenta y
  el pago sigue; desde `20261223220000`, tambien con un tipo que no conoce. Desde `20261231000300`, a
  quien no le suena el mensaje (o a los dos, si no hay) le escribe `aviso_de_pago` en la campana con
  `pagos_avisar_a`. Textos (ASCII en el SQL; acentos con `chr()`): `'Pago al recibir:
  el banco apart' || chr(243) || ' el monto. Se cobra cuando el comprador da su c' || chr(243) ||
  'digo.'` y `'Pago al recibir: cobrado.'`.
- `pagos_avisar_a(p_user_id uuid, p_tipo text, p_titulo text, p_mensaje text, p_data jsonb, p_abre
  text) RETURNS void` (anadida el 26-dic, `20261231000300`): una fila en `notifications` y la llamada a
  `send-push`. `p_abre` va delante del id del aviso, que es lo unico que el telefono devuelve al tocarlo.
  Dos disparadores la usan: `pagos_avisar_de_disputa` (la disputa del banco llega con la orden ya en
  revision o devuelta) y `pagos_avisar_de_alerta` (`20261231000500`: cada alerta nueva, a cada admin;
  si la `operacion_atascada` o la `inconsistencia` de una orden se abre otra vez, igual, en las 24 horas
  siguientes a atenderla, no vuelve a avisar).
- `pagos_venta_con_orden_viva(p_sale_id uuid) RETURNS boolean` (T-02).
- `pagos_disputa_abierta(p_orden_id uuid) RETURNS boolean` (anadida el 21-dic, `20261222110000`):
  la orden tiene un reclamo o un contracargo `abierto`.
- `pagos_reconciliar_pago(p_orden_id uuid, p_pago jsonb, p_evento text, p_operacion_id uuid
  DEFAULT NULL) RETURNS jsonb` (T-04).
- `pagos_bloquea_baja(p_user_id uuid) RETURNS boolean` y `pagos_anonimizar_usuario(p_user_id uuid)
  RETURNS integer` (T-06).
- `pagos_revisar_latido() RETURNS void` y `pagos_llamar_trabajador() RETURNS bigint` (T-07). Desde
  `20261231000900` la primera abre tambien una sola `inconsistencia` sin orden (`detalle`: `motivo =
  'sin_comparar'` y `ordenes`) si alguna lleva mas de 2 dias sin compararse, con o sin vendedores en el
  piloto; atendida, otra a las 24 horas. Los 2 dias cuentan desde lo mas reciente entre `desde`,
  `actualizada_at` y su ultimo contracargo. Mientras siga abierta, pone al dia `ordenes`, tambien a 0. Desde
  `20261231007500` las ordenes con la cuenta sin acceso confirmada van aparte: una `inconsistencia` por vendedor
  (`cuenta_id`, o `orden_id` si ya no hay cuenta ni vendedor, y `motivo = 'cuenta_sin_acceso'`). Atendida, solo se
  repite si son mas ordenes que las que decia o si la cuenta contesto despues de atenderla.
- `pagos_por_comparar() RETURNS TABLE (orden_id uuid, desde timestamptz)` (anadida el 26-dic,
  `20261231000900`; `STABLE`): las ordenes a las que ya les toca compararse, y desde cuando. Es el
  unico lugar con los plazos: 1 dia entre una comparacion y otra, 120 dias desde el cobro, 80 desde el
  cierre si algo se devolvio, 7 desde la cancelacion o el vencimiento, y sin tope en revision o con un
  contracargo `abierto`. Desde `20261231007500`, tampoco tienen tope con la cuenta sin acceso confirmada, y tienen 7
  dias desde que la cuenta volvio.
- Disparadores: `pagos_historial_inmutable` (T-01), `pagos_guardia_venta_protegida` (T-02),
  `pagos_guardia_borrado_venta` y `zz_pagos_codigo_en_chat` (T-06).

### Reconciliacion de un pago (T-04)

`aplicar_evento_pago` busca la orden por `(proveedor, pago_externo_id)` y exige la misma
`cuenta_externa_id`; si no, `{aplicado: false, motivo: 'orden_no_encontrada'}`. El estado del pago
releido manda sobre el tipo del evento. `pagos_reconciliar_pago`, con la orden `FOR UPDATE`:

1. `reserva.fallida` en `pendiente_pago` con pago `requiere_pago`: `intentos_pago_fallidos + 1` y
   bitacora `reserva.fallida`; al 5o, `cancelada` + `anular`.
2. Pago `requiere_captura`: en `pendiente_pago`, si `capturable = monto_autorizado` y `tresDS` es
   `authenticated` o `attempt_acknowledged` -> `autorizada` (plazos y aviso); si no -> bitacora
   `reserva.rechazada`, `cancelada` + `anular`. En `cancelada`/`expirada` -> `anular` si no hay
   una (motivo `anulada_tarde`). En `cobrada`/`reembolsada` -> alerta `inconsistencia`. Si no,
   `repetido`.
3. Pago `capturado`: con `capturar` pendiente -> operacion `ok`, `monto_capturado =
   pago.capturado`, `cobrada` (y de ahi `en_disputa` si ya hay un contracargo abierto). Con
   `capturar` ok, o con ese monto ya anotado -> `repetido`. Sin operacion -> fuera de banda:
   `monto_capturado = pago.capturado`; `pendiente_pago` -> `autorizada` -> `en_disputa` (dos filas
   en la bitacora); `autorizada`, `captura_fallida`, `cobrada` -> `en_disputa`; terminal: sin
   cambio de estado; cuenta `suspendida` (`suspendida_motivo = 'fuera_de_banda'`), alerta
   `fuera_de_banda`. Despues, paso 5 y, sin `verificado_at` y con algo capturado, `reembolsar` por lo
   que falte (`monto_capturado - monto_reembolsado`); si no falta nada, `en_disputa` -> `reembolsada`.
4. Pago `anulado`: con `anular` pendiente -> `ok`. En `cancelada`/`expirada`, o sin captura y con
   `pago.fuera_de_banda` ya en la bitacora -> `repetido`. Con
   `porVencimiento`: `autorizada`, `captura_fallida` o `en_disputa` sin captura -> `cancelada`
   (alerta `autorizacion_vencida` si habia `verificado_at`); `captura_pendiente` sin cambio (la
   captura fallara). Si no -> fuera de banda: `pendiente_pago` -> `cancelada`, `autorizada` ->
   `en_disputa`, los demas sin cambio (solo su fila en la bitacora), cuenta `suspendida`, alerta
   `fuera_de_banda`.
5. Lo perdido en un contracargo que se cerro antes de anotar la captura se anota aqui, y si es todo
   -> `reembolsada`. Reembolso (`v > monto_reembolsado`, con `v = least(pago.reembolsado + lo
   perdido en contracargos, monto_capturado)`: el proveedor no cuenta un contracargo como
   reembolso): con `reembolsar` pendiente y su monto cubierto (`v >= least(monto_capturado,
   monto_reembolsado + op.monto)`: a lo mas, lo que falta) -> `ok`, `monto_reembolsado = v`; si iguala lo
   capturado y la orden no es terminal -> `reembolsada`; si no, esta `en_disputa` y no tiene nada abierto
   (`pagos_disputa_abierta`) -> `cobrada`. Sin operacion, o menor que la pendiente -> fuera de
   banda: actualiza el monto, `cobrada` -> `en_disputa`, suspende y alerta.
6. `contracargo.abierto`: fila en `pagos_contracargos`, `cobrada` -> `en_disputa`, alerta
   `contracargo`. `contracargo.cerrado`: `ganado` -> `cobrada`; `perdido` ->
   `monto_reembolsado = least(capturado, reembolsado + monto)` (si el cierre no trae monto, el de la
   apertura; sin ninguno, lo capturado), `reembolsada` si iguala, si no `cobrada`; a `cobrada` solo si
   no queda nada abierto (`pagos_disputa_abierta`); alerta en ambos.
7. `cuenta.actualizada`: `pagos_actualizar_cuenta`; desconocida -> `cuenta_no_encontrada`.

La venta nunca cambia por un reembolso o un contracargo (B17). `registrar_resultado_operacion`:
`ok` -> `pagos_reconciliar_pago(..., 'operacion.' || tipo, op)` y, si el pago no refleja el
efecto, alerta `inconsistencia` y la operacion sigue pendiente, con la misma espera que
`desconocido`; `rechazo` -> `fallo` y
`capturar` -> `captura_fallida` + alerta `captura_fallida`, `anular` -> alerta
`anulacion_fallida`, `reembolsar` -> alerta `reembolso_fallido`; `desconocido` -> `intentos + 1`,
`siguiente_intento_at = now() + least(2^intentos, 30) min`, al 10o alerta `operacion_atascada`.
`alerta` solo trae la que se abrio en esa llamada.

### Hints, HTTP y mensajes

La UI muestra estos textos (con acentos). Los marcados (interno) nunca deberian llegar a una
persona: se muestran con el generico.

- `42501` -> 403: `no_autorizado` "Inicia sesion para continuar."; `cuenta_suspendida` "Tu cuenta
  esta suspendida."; `no_es_admin` "Solo un admin puede hacer esto."; `admin_es_parte` "No puedes
  resolver una venta en la que participas."; `canal_de_servidor`, `bitacora_inmutable`
  (interno).
- `PT404` -> 404: `venta_no_disponible` "Esta venta ya no esta disponible.";
  `orden_no_disponible` "Este pago ya no esta disponible."; `reclamo_no_disponible` "Este reclamo
  ya no esta disponible."; `cuenta_no_disponible` "Esta cuenta de cobro no existe.";
  `alerta_no_disponible` "La alerta ya no existe."; `operacion_no_disponible` (interno).
- `PT409` -> 409: `venta_no_pendiente` "La venta ya no esta pendiente."; `venta_no_elegible` "Esta
  venta no puede usar Pago al recibir."; `vendedor_no_habilitado` "Este vendedor aun no recibe
  Pago al recibir."; `cobro_suspendido` "Los cobros con tarjeta de este vendedor estan
  pausados." (a quien vende y teclea un codigo, `mensajeParaQuienVende`, 27-dic: "Tus cobros con
  tarjeta estan pausados. El monto sigue apartado, pero no se cobra mientras sigan asi. Si el plazo
  vence antes, el banco lo libera.", y con la bandera encendida "Si en Configuracion te sale Cobros con
  tarjeta, ahi dice que hacer.": puede ser un dato que le pide Stripe. Con la pausa general, "Los cobros
  con tarjeta estan en pausa en todo VICINO. El monto sigue apartado, pero no se cobra mientras dure la
  pausa. Si el plazo vence antes, el banco lo libera."); `entrega_no_permitida` "Pago al recibir solo
  funciona con entrega en persona.";
  `categoria_no_permitida` "Esta categoria no acepta Pago al recibir."; `estado_no_permite` "Esta
  accion ya no esta disponible para este pago."; `orden_no_autorizada` "Este pago ya cambio. Espera
  a que se actualice."; `sin_codigo` "Pide al comprador que toque Ya estoy con el vendedor.";
  `codigo_bloqueado` "Demasiados intentos. Espera 15 minutos."; `codigo_congelado` "El codigo se
  bloqueo. El comprador debe generar uno nuevo."; `codigo_vencido` "El codigo vencio. El
  comprador debe generar uno nuevo."; `limite_revelaciones` "Ya no se pueden generar mas codigos
  para este pago."; `cuenta_no_coincide` "Este pago se hizo con otra cuenta de cobro.";
  `reclamo_fuera_de_plazo` "El plazo para reclamar ya paso."; `reclamo_ya_abierto` "Ya hay un
  reclamo abierto."; `reclamo_ya_respondido` "Ya respondiste este reclamo.";
  `respuesta_fuera_de_plazo` "El plazo para responder ya paso."; `reclamo_cerrado` "El reclamo ya
  se resolvio."; `resultado_no_aplicable` "Esa resolucion no aplica a este pago.";
  `cuenta_ya_vinculada` "Tu cuenta de cobro ya esta vinculada."; `cuenta_en_uso` "Esa cuenta de
  cobro ya pertenece a otro vendedor."; `cuenta_con_ordenes` "Tienes pagos con tarjeta recientes.
  Podras borrar tu cuenta 120 dias despues del ultimo."; `cuenta_con_ordenes_vivas` "Hay pagos en
  curso con esta cuenta."; `venta_con_orden_viva` "Hay un pago en curso con esta venta.";
  `usa_codigo_entrega` "Esta venta se confirma con el codigo de entrega."; `usa_cancelar_orden`
  "Cancela desde la tarjeta del pago."; `tope_primeras_ventas` "En sus primeras 5 ventas este
  vendedor acepta hasta $500 con tarjeta."; `tope_semanal_vendedor` "Este vendedor llego a su
  limite semanal con tarjeta."; `tope_ordenes_abiertas` "Ya tienes 2 pagos con tarjeta en
  curso."; `tope_semanal_comprador` "Llegaste a tu limite semanal con tarjeta ($3,000).";
  `demasiados_intentos` "Demasiados intentos de pago hoy. Intenta manana."; `pausa_general` (solo
  admin) "Los cobros estan en pausa para todos. Primero vuelve a permitirlos en Pausa general.";
  `modo_cobro_inmutable`, `pago_ya_registrado` (interno).
- `PT422` -> 422: `monto_fuera_de_rango` "Pago al recibir acepta de $10 a $1,500.";
  `codigo_invalido` "El codigo tiene 6 digitos."; `motivo_invalido` "Elige un motivo.";
  `descripcion_invalida` "Describe el problema en 10 a 1000 caracteres."; `evidencia_invalida`
  "Las fotos no son validas (maximo 3)."; `respuesta_invalida` "Escribe tu respuesta en 10 a
  1000 caracteres."; `nota_requerida` "Escribe una nota de 10 a 1000 caracteres.";
  `monto_invalido` "El monto no es valido."; `accion_invalida` "Accion no valida.";
  `evento_invalido` (interno).
- Solo Edge: `pagos_apagados` 503 "Pago al recibir no esta disponible por ahora.";
  `proveedor_no_disponible` 502 "El procesador de pagos no responde. Intenta en un momento.";
  `solicitud_invalida` 400 "Solicitud no valida."; `sesion_invalida` 401 "Tu sesion vencio.
  Inicia sesion de nuevo."; `codigo_incorrecto` 409 "Codigo incorrecto."; `error_interno` 500
  "No se pudo completar. Intenta de nuevo."; `firma_invalida` 400 y `modo_no_coincide` 400 (solo
  webhook).
- Cualquier otro `SQLSTATE` o hint -> `error_interno` 500.

### Tipos de TypeScript del carril Edge (T-10)

```ts
export type EstadoOrden = 'pendiente_pago' | 'autorizada' | 'captura_pendiente' | 'captura_fallida'
  | 'cobrada' | 'en_disputa' | 'cancelada' | 'expirada' | 'reembolsada';
export type EstadoCuenta = 'pendiente' | 'activa' | 'restringida' | 'suspendida' | 'desconectada';
export type TipoOperacion = 'reservar' | 'capturar' | 'anular' | 'reembolsar';
export type TipoEvento = 'reserva.autorizada' | 'reserva.fallida' | 'pago.capturado' | 'pago.anulado'
  | 'reembolso.creado' | 'reembolso.fallido' | 'pago.sincronizado' | 'contracargo.abierto'
  | 'contracargo.cerrado' | 'cuenta.actualizada';
export interface PagoNormalizado { estado: 'requiere_pago' | 'requiere_captura' | 'capturado' | 'anulado';
  capturable: number; capturado: number; reembolsado: number; tresDS: string | null;
  captureBefore: string | null; porVencimiento: boolean }
export interface ContracargoNormalizado { id: string; monto: number; motivo: string;
  estado: 'abierto' | 'ganado' | 'perdido'; fechaLimite: string | null }
export interface CuentaNormalizada { estado: 'pendiente' | 'activa' | 'restringida'; puedeCobrar: boolean }
export interface ResumenEvento { eventoExternoId: string; tipo: TipoEvento; cuentaExternaId: string;
  objetoId: string; contracargoId: string | null; livemode: boolean }
export interface EventoPendiente { id: string; proveedor: 'stripe' | 'falso'; tipo: TipoEvento;
  cuenta_externa_id: string; objeto_id: string; contracargo_id: string | null }
export interface EventoNormalizado { eventoId?: string; tipo: TipoEvento; proveedor: 'stripe' | 'falso';
  cuentaExternaId: string;
  pagoExternoId: string | null; pago: PagoNormalizado | null; contracargo: ContracargoNormalizado | null;
  cuenta: CuentaNormalizada | null }
export type ResultadoOperacion = { resultado: 'ok'; pago: PagoNormalizado }
  | { resultado: 'rechazo' | 'desconocido'; codigo: string };
export interface DatosOperacion { operacion_id: string; tipo: TipoOperacion; estado: 'pendiente' | 'ok' | 'fallo';
  monto: number; intentos: number; creada_at: string; orden_id: string; proveedor: 'stripe' | 'falso';
  cuenta_externa_id: string; pago_externo_id: string | null; monto_capturado: number; monto_reembolsado: number }
export interface ProveedorPagos {
  id: 'stripe' | 'falso';
  crearCuentaVendedor(i: { userId: string; clave: string }): Promise<{ cuentaId: string }>;
  enlaceAlta(i: { cuentaId: string; volverA: string; reintentarEn: string }): Promise<{ url: string }>;
  estadoCuenta(cuentaId: string): Promise<CuentaNormalizada>;
  crearReserva(i: { ordenId: string; cuentaId: string; monto: number; comision: number; clave: string }):
    Promise<{ pagoId: string; clientSecret: string }>; // lanza ErrorPagos proveedor_no_disponible | cobro_suspendido
  capturar(i: { pagoId: string; cuentaId: string; monto: number; clave: string }): Promise<ResultadoOperacion>;
  anular(i: { pagoId: string; cuentaId: string; clave: string }): Promise<ResultadoOperacion>;
  reembolsar(i: { pagoId: string; cuentaId: string; monto: number; clave: string }): Promise<ResultadoOperacion>;
  consultarPago(i: { pagoId: string; cuentaId: string }): Promise<PagoNormalizado>;
  consultarContracargo(i: { contracargoId: string; cuentaId: string }): Promise<ContracargoNormalizado>;
  listarContracargos(i: { pagoId: string; cuentaId: string }): Promise<ContracargoNormalizado[]>; // 26-dic; del mas viejo al mas nuevo
  verificarWebhook(cuerpo: string, firma: string | null): Promise<unknown>; // lanza ErrorPagos firma_invalida
}
export interface ClienteRpc { llamar<T>(funcion: string, args?: Record<string, unknown>): Promise<T> } // lanza ErrorPagos
export class ErrorPagos extends Error { constructor(readonly codigo: string, readonly http: number,
  readonly datos?: Record<string, unknown>) }
```

Cambios respecto a sec. 7 del design: `crearCuentaVendedor` no manda correo (Stripe lo pide en su
alta) y lleva clave de idempotencia `cuenta-<id de la fila>-<vinculaciones>`; `crearReserva`
lleva la comision; `consultarContracargo` es nuevo; `verificarWebhook` recibe el valor de
`Stripe-Signature` y devuelve el evento crudo verificado (la normalizacion es aparte).

### Edge Functions: peticiones y respuestas (T-14..T-17)

POST con JSON. Respuesta `{ok: true, datos}` o `{ok: false, error: <hint>, datos?}` con el HTTP
del hint. Las cuatro primeras van con `verify_jwt = true` y las cabeceras CORS de
`delete-account/index.ts:7-12`.

| Funcion | Cuerpo | `datos` | Apagado |
|---|---|---|---|
| `pagos-alta-vendedor` | `{accion: 'iniciar'}` | `{url}` | 503 |
| | `{accion: 'estado'}` | `{estado, puedeCobrar, habilitado}`, y `pausaGeneral: true` solo si la detuvo la pausa de todos (27-dic) | 503 |
| `pagos-reserva` | `{accion: 'crear', saleId}` | `{ordenId, estado, repetida}` | 503 |
| | `{accion: 'pagar', ordenId}` | `{clientSecret, llavePublicable, cuentaConectada, monto}` | 503 |
| | `{accion: 'sincronizar', ordenId}` | `{estado}` | sigue |
| `pagos-entrega` | `{ordenId, codigo}` | `{estado}` (`cobrada`, `captura_pendiente`, `captura_fallida` o, con un contracargo ya abierto, `en_disputa`); fallo `codigo_incorrecto` 409 con `datos: {intentosRestantes, bloqueadoHasta, congelado}`; `cobro_suspendido` 409, con `datos: {pausaGeneral: true}` solo si la pausa es la de todos (27-dic) | sigue |
| `pagos-cancelar` | `{ordenId, motivo?}` | `{estado: 'cancelada'}` | sigue |
| `pagos-webhook` | cuerpo crudo de Stripe y `Stripe-Signature` | `{}` | sigue |
| `pagos-trabajador` | `{}` y `Authorization: Bearer <PAGOS_TRABAJADOR_SECRET>` | `{eventos, operaciones, vencidas, comparadas}` | sigue |

Secretos de las funciones: `PAGOS_HABILITADO`, `PAGOS_PROVEEDOR` (`stripe` | `falso`),
`PAGOS_MODO` (`prueba` | `produccion`), `PAGOS_SITIO_URL`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY`, `PAGOS_TRABAJADOR_SECRET`, `SENTRY_DSN`, mas
los de hoy `SUPABASE_URL`, `SB_PUBLISHABLE_KEY`, `SB_SECRET_KEY`.

## Mapa de archivos por carril

- **DB:** crear `supabase/migrations/20261217090000_pagos_base.sql`,
  `20261217090100_pagos_estados.sql`, `20261217090200_pagos_rpc_cliente.sql`,
  `20261217090300_pagos_rpc_servicio.sql`, `20261217090400_pagos_rpc_admin.sql`,
  `20261217090500_pagos_cambios_venta_y_chat.sql`, `20261217090600_pagos_cron.sql`; sus siete
  reversas en `docs/rollback/`; `scripts/test-pago-al-recibir-sql.ts`;
  `scripts/staging/ensayar-pago-al-recibir.sql`;
  `scripts/staging/concurrencia-topes-pago-al-recibir.sql`.
- **Edge:** crear en `supabase/functions/_shared/pagos/` los puros `tipos.ts`, `contrato.ts`,
  `montos.ts`, `transiciones.ts`, `config.ts`, `http.ts`, `errores.ts`, `rpc.ts`, `eventos.ts`,
  `stripe-errores.ts`, `proveedor-falso.ts`, `ejecutar-operacion.ts`, `procesar-evento.ts`, y los
  de Deno `proveedor-stripe.ts`, `proveedor-stripe.test.ts`, `sentry.ts`, `supabase.ts`,
  `arranque.ts`; en cada `supabase/functions/pagos-{alta-vendedor,reserva,entrega,cancelar,
  webhook,trabajador}/` los archivos `index.ts`, `handler.ts`, `handler.test.ts`;
  `scripts/test-pagos-logica.ts`. Modificar `supabase/config.toml` y
  `supabase/functions/delete-account/index.ts`.
- **UI:** modificar `apps/web/package.json`, `pnpm-lock.yaml`, `apps/web/types/database.types.ts`,
  `apps/web/app/(marketplace)/chat/[id]/chat-operation-card.tsx`,
  `apps/web/app/(marketplace)/chat/[id]/chat-window.tsx`,
  `apps/web/app/(marketplace)/configuracion/page.tsx`, `apps/web/instrumentation-client.ts`,
  `apps/web/next.config.ts`, `apps/web/components/layout/admin-sidebar.tsx`,
  `apps/web/app/api/account/delete/route.ts`. Crear `apps/web/lib/pagos/{flag,tipos,errores,
  acciones,cliente,stripe,oferta,montos,alta,admin-esquemas}.ts` con sus `.test.ts` (menos `flag`,
  `tipos` y `stripe`), `apps/web/hooks/use-pagos-de-operaciones.ts`,
  `apps/web/components/pagos/{boton-pagar-al-recibir,orden-pago-card,codigo-entrega,
  teclear-codigo,reclamo-orden,aviso-de-pago}.tsx`,
  `apps/web/app/(marketplace)/vender/pagos/{page,alta-pagos}.tsx`,
  `apps/web/app/(marketplace)/pagar/[orden]/{page,pagar-orden}.tsx`,
  `apps/web/lib/observability/rutas-sin-replay.ts` y su prueba,
  `apps/web/app/admin/pagos/{page.tsx,panel-pagos.tsx,actions.ts}`.
- **Cierre:** modificar `.github/workflows/security.yml`, `proposal.md`; crear
  `scripts/test-pagos-contrato.ts`.

## FASE 0 - GATE 0

- [x] T-00 **Base y PASO 0** (todos los carriles, sin commit)
  1. `git fetch origin master && git log --oneline -5 origin/master`. Si hay commits despues de
     `df021126`: `git rebase origin/master` y `git diff --stat df021126 origin/master --
     supabase "apps/web/app/(marketplace)/chat" apps/web/next.config.ts
     apps/web/instrumentation-client.ts`; lo que salga se relee antes de seguir.
  2. Comprobar el PASO 0. Esperado: el archivo y la linea anotados; si cambian, se reescribe desde
     la definicion nueva y se anota aqui.
     ```bash
     grep -n "FUNCTION public.confirmar_venta" supabase/migrations/*.sql | tail -1          # 20260925010000:164
     grep -n "FUNCTION public.guard_sale_confirmation_client_update" supabase/migrations/*.sql | tail -1  # :224
     grep -n "FUNCTION \(public\.\)\?expire_stale_confirmations" supabase/migrations/*.sql | tail -1  # 20260320000007:96
     grep -n "FUNCTION \(public\.\)\?delete_user_data" supabase/migrations/*.sql | tail -1  # 20260912230000:2064
     grep -n "FUNCTION \(public\.\)\?check_sale_completion" supabase/migrations/*.sql | tail -1  # 20261102120100:211
     grep -n "INSERT ON \(public\.\)\?messages" supabase/migrations/*.sql   # las 6 del PASO 0, punto 10
     ls supabase/migrations | tail -1                                       # 20261202120000_metricas_...
     ```
  3. Linea base: `pnpm exec tsx scripts/test-venta-chat-sql.ts` (lineas `PASS`, salida 0);
     `deno --version` (`deno 2.9.8`); `node --version` (22 o mas).
  4. Carril UI: leer en `apps/web/node_modules/next/dist/docs/` params asincronos de rutas
     dinamicas, `headers()` de `next.config.ts` y Server Actions.

## FASE 1 - Base de datos (carril DB)

Cada tarea agrega sus pruebas a `scripts/test-pago-al-recibir-sql.ts` antes del `console.log`
final y su reversa a la lista `REVERSAS` de la ultima prueba. Comando de todas:
`pnpm exec tsx scripts/test-pago-al-recibir-sql.ts`; esperado al final: una linea `PASS` por
prueba, `N pruebas de pagos` y salida 0.

- [x] T-01 **Tablas, permisos, semilla y llave del codigo**

  Archivos: crear `supabase/migrations/20261217090000_pagos_base.sql`,
  `docs/rollback/20261217090000_pagos_base_rollback.sql`, `scripts/test-pago-al-recibir-sql.ts`.

  Interfaces. Usa: nada. Deja: las tablas de "Tablas y columnas visibles", `modo_cobro`, el indice
  de avisos, el secreto `pagos_codigo_llave`, y para las pruebas los ids `A` (comprador), `B`
  (vendedor), `C` (tercero), `D` (admin), `E` (segundo comprador), los productos de `B` `pr`
  (`ropa`), `pf` (`comida`), `pv` (`vehiculos`), `ps` (`servicio`, `eventos`), y estos ayudantes:
  ```ts
  async function asService(sql: string, params?: unknown[]): Promise<any>; // SET LOCAL ROLE service_role + claim.role
  async function asAnon(sql: string, params?: unknown[]): Promise<any>;
  async function rejectsHint(run: () => Promise<unknown>, code: string, hint: string): Promise<void>;
  async function nuevaVenta(o?: { comprador?: string; iniciador?: string; precio?: number;
    tipoEntrega?: string | null; producto?: string; chat?: string | null }): Promise<string>;
    // defecto: A, vendedor B, iniciador B, 150, 'pickup', pr, chat NULL
  async function cuentaPiloto(o?: { user?: string; estado?: string; puedeCobrar?: boolean;
    habilitado?: boolean; ok?: number; cuenta?: string | null }): Promise<void>;
    // upsert como dueno; defecto B, 'activa', true, true, 5, 'acct_falso_B'
  async function ordenFijada(venta: string, estado: string, extra?: Record<string, unknown>): Promise<string>;
    // como dueno, con vicino.pagos_sistema encendida: modo 'protegido' y orden con los montos de la venta
  async function forzarOrden(orden: string, cambios: Record<string, unknown>): Promise<void>; // solo para preparar
  ```

  1. Crear la prueba copiando `scripts/test-venta-chat-sql.ts:1-144` (fixture y migraciones, sin
     sus pruebas) con estos cambios: `new PGlite({ extensions: { pgcrypto } })` con `pgcrypto` de
     `isolatedRequire("@electric-sql/pglite/contrib/pgcrypto")`; en el `exec` inicial
     `CREATE ROLE service_role NOLOGIN BYPASSRLS`, `auth.role()` como en
     `scripts/test-roles-sin-atajos.ts:48-49`, `GRANT USAGE ON SCHEMA public, auth TO
     service_role`, `CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions`,
     un Vault de prueba (`vault.secrets(id, name unique, secret, description)`, vista
     `vault.decrypted_secrets` con `secret AS decrypted_secret`, `vault.create_secret(new_secret
     text, new_name text DEFAULT NULL, new_description text DEFAULT '', new_key_id uuid DEFAULT
     NULL) RETURNS uuid`), `storage.objects(bucket_id text, name text)`, `audit_log` con el DDL de
     20260425000003 sin FK y `cuentas_internas` con el de 20261102120000; despues de la linea 144,
     el tramo de `check_sale_completion` y `handle_sale_cancellation` de 20261102120100 cortado
     por `indexOf` como el de `moderation` (:96-97), los perfiles `D` y `E`, `user_roles (D,
     'admin')`, los productos, y antes de las migraciones de pagos
     `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated,
     service_role` y lo mismo `ON FUNCTIONS` (asi se porta como Supabase).
  2. Pruebas:
     ```ts
     await test("base: tercero y anon no leen ni escriben", async () => {
       const o = await ordenFijada(await nuevaVenta(), "pendiente_pago");
       assert.equal(await asActor(C, "SELECT count(*)::int FROM ordenes_pago"), 0);
       assert.equal(await asActor(A, "SELECT count(*)::int FROM ordenes_pago WHERE id=$1", [o]), 1);
       for (const t of ["ordenes_codigo_entrega","pagos_operaciones","pagos_eventos","pagos_contracargos",
                        "pagos_alertas","pagos_latido","pagos_categorias"])
         await rejects(() => asActor(A, `SELECT count(*) FROM ${t}`), "42501");
       await rejects(() => asAnon("SELECT count(*) FROM ordenes_pago"), "42501");
       await rejects(() => asActor(A, "UPDATE ordenes_pago SET estado='cobrada' WHERE id=$1", [o]), "42501");
     });
     await test("base: las partes no ven columnas del proveedor", async () => {
       for (const c of ["proveedor","cuenta_externa_id","pago_externo_id","capture_before"])
         await rejects(() => asActor(A, `SELECT ${c} FROM ordenes_pago`), "42501");
       await rejects(() => asActor(B, "SELECT cuenta_externa_id FROM pagos_cuentas_vendedor"), "42501");
       assert.equal(await asActor(B, "SELECT habilitado_piloto FROM pagos_cuentas_vendedor"), true);
       assert.equal(await asActor(C, "SELECT count(*)::int FROM pagos_cuentas_vendedor"), 0);
       await rejects(() => asActor(A, "SELECT codigo_en_chat FROM ordenes_reclamos"), "42501");
     });
     await test("base: restricciones de dinero y unicidad", async () => {
       // como dueno: capturado > autorizado -> 23514; reembolsado > capturado -> 23514;
       // tipo_entrega 'envio' -> 23514; dos 'capturar' ok en la misma orden -> 23505;
       // dos 'anular' pendientes -> 23505; pago_externo_id repetido -> 23505; evento repetido -> 23505
     });
     await test("base: bitacora solo de insercion", async () => {
       // UPDATE evento -> 42501 hint bitacora_inmutable; DELETE -> igual;
       // UPDATE que solo pone actor_id en NULL -> pasa
     });
     await test("base: modo_cobro legible y sin UPDATE de cliente", async () => {
       const v = await nuevaVenta();
       assert.equal(await asActor(A, "SELECT modo_cobro FROM sale_confirmations WHERE id=$1", [v]), "directo");
       await rejects(() => asActor(A, "UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [v]), "42501");
     });
     await test("base: semilla de categorias y llave del codigo", async () => {
       assert.equal(await scalar("SELECT count(*)::int FROM pagos_categorias"), 30);
       assert.equal(await scalar("SELECT permitida FROM pagos_categorias WHERE slug='vehiculos'"), false);
       assert.deepEqual((await db.query("SELECT slug FROM pagos_categorias WHERE clase_plazo='comida' ORDER BY 1"))
         .rows.map((r: any) => r.slug), ["alimentos-mayoreo", "comida", "postres"]);
       assert.equal(await scalar("SELECT length(secret) FROM vault.secrets WHERE name='pagos_codigo_llave'"), 64);
     });
     await test("reversas: dejan la base como antes", async () => {
       // BEGIN; aplicar REVERSAS (de la mas nueva a la mas vieja); to_regclass('public.ordenes_pago') IS NULL;
       // ninguna funcion 'pagos\_%'; columna modo_cobro ausente; sale_confirmations conserva sus filas; ROLLBACK
     });
     ```
  3. Correr. Esperado: falla con `ENOENT` de `20261217090000_pagos_base.sql`.
  4. Escribir la migracion: tablas, CHECK e indices del contrato; RLS y GRANT por columna;
     `modo_cobro` con `GRANT SELECT (modo_cobro) ON public.sale_confirmations TO authenticated`;
     disparador `pagos_historial_inmutable`; indice `messages_unique_pago_aviso`; semilla de
     `pagos_categorias` (B7) y fila de `pagos_latido`; la llave con
     `vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'pagos_codigo_llave',
     ...)` solo si no existe; `DO $verify$` que falla si `anon` o `authenticated` tienen INSERT,
     UPDATE o DELETE en una tabla nueva o SELECT en una columna oculta, o si `ordenes_pago` esta en
     `supabase_realtime` (solo si la publicacion existe).
  5. Correr. Esperado: 7 lineas `PASS` (`base: ...` y `reversas: ...`) y salida 0.
  6. Reversa: `DROP` en orden inverso, `DROP INDEX messages_unique_pago_aviso`, `ALTER TABLE
     public.sale_confirmations DROP COLUMN modo_cobro`; la llave de Vault se queda, con un
     comentario (borrarla invalida los codigos vivos).
  7. `git add supabase/migrations/20261217090000_pagos_base.sql
     docs/rollback/20261217090000_pagos_base_rollback.sql scripts/test-pago-al-recibir-sql.ts &&
     git commit -m "feat(pagos): tablas base de Pago al recibir"`

- [x] T-02 **Maquina de estados, avisos y guardia de la venta**

  Archivos: crear `supabase/migrations/20261217090100_pagos_estados.sql` y su reversa; modificar
  la prueba.

  Interfaces. Usa: T-01. Deja: las internas de T-02 del contrato y la bandera
  `vicino.pagos_sistema`.

  1. Pruebas:
     ```ts
     const ESTADOS = ["pendiente_pago","autorizada","captura_pendiente","captura_fallida","cobrada",
       "en_disputa","cancelada","expirada","reembolsada"];
     const VALIDAS = new Set(["pendiente_pago>autorizada","pendiente_pago>expirada","pendiente_pago>cancelada",
       "autorizada>captura_pendiente","autorizada>cancelada","autorizada>en_disputa","captura_pendiente>cobrada",
       "captura_pendiente>captura_fallida","captura_fallida>captura_pendiente","captura_fallida>cancelada",
       "captura_fallida>en_disputa","cobrada>en_disputa","cobrada>reembolsada","en_disputa>cobrada",
       "en_disputa>captura_pendiente","en_disputa>cancelada","en_disputa>reembolsada"]);
     await test("estados: 17 transiciones validas de 81", async () => { /* recorre ESTADOS x ESTADOS */ });
     await test("estados: cambiar exige el estado esperado y anota", async () => {
       // de 'autorizada' sobre una 'pendiente_pago' -> PT409 estado_no_permite;
       // la buena deja 1 fila en ordenes_historial con de, a y evento
     });
     await test("estados: cobrada completa la venta con el disparador de siempre", async () => {
       // captura_pendiente -> cobrada: venta 'completed', buyer_confirmed true,
       // reclamo_hasta = cobrada_at + 24 h, ventas_protegidas_ok + 1, cerrada_at no nulo
     });
     await test("estados: cancelada y expirada cierran la venta sin restar puntos", async () => {
       // cancelada con actor NULL -> 'cancelled', cancelled_by NULL, trust_points de A y B iguales;
       // expirada -> 'expired'
     });
     await test("estados: reembolso tras cobrar no toca la venta", async () => {
       // cobrada -> en_disputa -> reembolsada: venta sigue 'completed' y los puntos no cambian
     });
     await test("estados: avisos uno por venta y tipo", async () => {
       // venta con chat: al entrar a autorizada hay 1 'pago_apartado' con autor A; repetir no duplica;
       // al entrar a cobrada hay 1 'pago_cobrado' con autor B; sin chat no hay aviso ni error
     });
     await test("estados: guardia de la venta protegida", async () => {
       const v = await nuevaVenta(); await ordenFijada(v, "autorizada");
       await rejectsHint(() => asActor(A, "SELECT confirmar_venta($1)", [v]), "PT409", "usa_codigo_entrega");
       await rejectsHint(() => asActor(A, "UPDATE sale_confirmations SET status='cancelled', cancelled_by=$2, cancelled_at=now() WHERE id=$1", [v, A]), "PT409", "usa_cancelar_orden");
       await rejectsHint(() => db.query("UPDATE sale_confirmations SET modo_cobro='directo' WHERE id=$1", [v]), "PT409", "modo_cobro_inmutable");
       const d = await nuevaVenta({ comprador: E });                 // venta directa: sigue igual
       assert.equal((await asActor(E, "SELECT confirmar_venta($1)", [d])).success, true);
     });
     ```
  2. Correr. Esperado: falla con `ENOENT` de la migracion `120100`.
  3. Escribir la migracion: las internas de T-02 y el disparador `BEFORE UPDATE`
     `pagos_guardia_venta_protegida` (`SECURITY DEFINER`, `search_path = ''`). Sin la bandera
     encendida rechaza: cambiar `modo_cobro` salvo `directo -> protegido`
     (`modo_cobro_inmutable`); en una venta `protegido`, `buyer_confirmed` de false a true o
     `status` a `completed` (`usa_codigo_entrega`) y `status` a `cancelled` o `expired` con orden
     viva (`usa_cancelar_orden`). Revisa `buyer_confirmed` y `status`, asi no depende del orden de
     los disparadores.
  4. Correr. Esperado: todas `PASS`.
  5. Reversa (borra el disparador y las funciones) y agregarla a `REVERSAS`; correr de nuevo.
  6. `git add` de los tres archivos; `git commit -m "feat(pagos): maquina de estados y guardia de
     la venta protegida"`

- [x] T-03 **RPC de cliente**

  Archivos: crear `supabase/migrations/20261217090200_pagos_rpc_cliente.sql` y su reversa;
  modificar la prueba.

  Interfaces. Usa: T-01, T-02. Deja: las siete RPC de cliente con las firmas, retornos y hints
  del contrato.

  1. Pruebas (hints exactos del contrato):
     ```ts
     await test("crear: solo el comprador y una orden por venta", async () => {
       const v = await nuevaVenta({ precio: 150 });
       await rejectsHint(() => asActor(C, "SELECT crear_orden_protegida($1)", [v]), "PT404", "venta_no_disponible");
       await rejectsHint(() => asActor(B, "SELECT crear_orden_protegida($1)", [v]), "PT404", "venta_no_disponible");
       const r1 = await asActor(A, "SELECT crear_orden_protegida($1)", [v]);
       const r2 = await asActor(A, "SELECT crear_orden_protegida($1)", [v]);
       assert.equal(r1.estado, "pendiente_pago"); assert.equal(r1.repetida, false);
       assert.equal(r2.orden_id, r1.orden_id); assert.equal(r2.repetida, true);
       assert.equal(await scalar("SELECT monto_autorizado FROM ordenes_pago WHERE id=$1", [r1.orden_id]), 15000);
       assert.equal(await scalar("SELECT modo_cobro FROM sale_confirmations WHERE id=$1", [v]), "protegido");
     });
     await test("crear: elegibilidad", async () => {
       // iniciador A -> venta_no_elegible; 'envio' -> entrega_no_permitida; tipo_entrega NULL -> crea;
       // pv -> categoria_no_permitida; ps -> categoria_no_permitida; pf -> clase_plazo 'comida' y
       // pagar_antes_de = creada_at + 30 min; sin piloto -> vendedor_no_habilitado; cuenta 'restringida'
       // -> cobro_suspendido; 9.99 y 1500.01 -> PT422 monto_fuera_de_rango; bloqueo A-B -> PT404;
       // A oculto -> 42501 cuenta_suspendida
     });
     await test("crear: topes", async () => {
       // ok=0: 600 -> tope_primeras_ventas, 500 -> crea; spec: B con 400000 en 7 dias, dos de 800:
       // la primera crea, la segunda tope_semanal_vendedor; cancelada, expirada o de hace 8 dias no cuentan;
       // A con 2 vivas -> tope_ordenes_abiertas; 300000 en 7 dias -> tope_semanal_comprador;
       // 5 'reserva.fallida' de A en 24 h -> demasiados_intentos
     });
     await test("puede_ofrecer: solo un booleano para el comprador", async () => {
       // true para A en venta elegible; false para B, C, venta no elegible y venta ya protegida
     });
     await test("revelar: solo el comprador, reemplaza el codigo, maximo 10", async () => {
       // C y B -> PT404; pendiente_pago -> orden_no_autorizada; autorizada -> 6 digitos,
       // vence_at = now()+60 min, restantes 9; segunda revelacion cambia codigo_hmac y el codigo viejo falla;
       // con congelado=true e intentos=10 revela: congelado false, intentos 0, bloqueado_hasta intacto;
       // la 11a -> limite_revelaciones
     });
     await test("validar: contador, bloqueo, congelado y suspension", async () => {
       // '000000' incorrecto -> {ok:false, intentos_restantes:4}; al 5o: bloqueado_hasta ~ now()+15 min e
       // intentos_restantes 0; otra llamada -> codigo_bloqueado sin sumar; (forzar bloqueo vencido) al 10o
       // congelado y luego codigo_congelado; 20 fallos en ordenes de B en 30 dias -> cuenta 'suspendida' y
       // alerta 'vendedor_suspendido'; 'abc' -> PT422 codigo_invalido; sin revelar -> sin_codigo;
       // vence_at pasado -> codigo_vencido; A o C -> PT404
     });
     await test("validar: exito crea una sola operacion capturar", async () => {
       // codigo de revelar con espacios '48 29 13' -> {ok:true}; orden captura_pendiente; codigo_hmac NULL;
       // verificado_at; 1 'capturar' pendiente por monto_autorizado con siguiente_intento_at > now();
       // repetir -> orden_no_autorizada
     });
     await test("validar con otra cuenta", async () => {
       // orden con cuenta 'acct_viejo' y cuenta de B 'acct_nuevo' -> cuenta_no_coincide;
       // cuenta 'suspendida' -> cobro_suspendido; cancelar_orden sigue funcionando
     });
     await test("cancelar: partes, estados e idempotencia", async () => {
       // A en pendiente_pago sin pago externo -> {estado:'cancelada', operacion_id:null}, venta 'cancelled' con
       // cancelled_by A; B en autorizada con pago externo -> 1 'anular'; captura_pendiente -> estado_no_permite;
       // repetir -> misma respuesta; C -> PT404; motivo 'x' -> PT422 motivo_invalido
     });
     await test("reclamos: estados, plazos, evidencia y respuesta", async () => {
       // pendiente_pago y captura_pendiente -> estado_no_permite; autorizada -> en_disputa y
       // responder_hasta = +24 h; captura_fallida -> en_disputa; cobrada con reclamo_hasta pasado ->
       // reclamo_fuera_de_plazo; ruta de otro chat, 4 rutas o ruta sin objeto -> evidencia_invalida;
       // descripcion de 9 -> descripcion_invalida; B abre -> PT404; codigo_en_chat true si la bitacora
       // tiene 'codigo_en_chat'; B responde -> ok; otra vez -> reclamo_ya_respondido; vencido ->
       // respuesta_fuera_de_plazo; A responde -> PT404; C ve 0 reclamos
     });
     await test("un tercero no revela, no valida ni lee codigos", async () => {
       // spec: C -> PT404 en revelar y validar; SELECT ordenes_codigo_entrega como C -> 42501
     });
     ```
  2. Correr. Esperado: falla con `ENOENT` de la migracion `120200`.
  3. Escribir las siete RPC del contrato (`GRANT EXECUTE ... TO authenticated`; `pagos_puede_ofrecer`
     `STABLE`) y el `DO $verify$` de privilegios.
  4. Correr. Esperado: todas `PASS`.
  5. Reversa, agregarla a `REVERSAS`, correr.
  6. `git commit -m "feat(pagos): RPC de cliente de Pago al recibir"` con los tres archivos.

- [x] T-04 **RPC de servicio, eventos y vencimientos**

  Archivos: crear `supabase/migrations/20261217090300_pagos_rpc_servicio.sql` y su reversa;
  modificar la prueba.

  Interfaces. Usa: T-01..T-03. Deja: las RPC de servicio, `pagos_reconciliar_pago` y la forma JSON
  de `EventoNormalizado` y `PagoNormalizado` (camelCase, como los tipos TS).

  1. Ayudante de prueba `pago(o: Partial<PagoNormalizado>)` que llena el resto con
     `{estado:'requiere_captura', capturable:15000, capturado:0, reembolsado:0,
     tresDS:'authenticated', captureBefore: <now+7d>, porVencimiento:false}`, y
     `evento(tipo, orden, pagoParcial)` que arma el `EventoNormalizado` con `proveedor 'falso'`,
     `cuentaExternaId 'acct_falso_B'` y el `pago_externo_id` de la orden. Pruebas:
     ```ts
     await test("servicio: solo por el canal de servidor", async () => {
       for (const f of ["aplicar_evento_pago('{}')","vencer_ordenes()","pagos_tomar_operaciones()"])
         await rejects(() => asActor(A, `SELECT ${f}`), "42501");
     });
     await test("cuentas: registrar una vez y no levantar suspensiones", async () => {
       // B sin cuenta -> la pone; igual -> nada; otra -> cuenta_ya_vinculada; E con la de B -> cuenta_en_uso;
       // usuario sin fila -> cuenta_no_disponible; 'suspendida' + actualizar('activa', true) -> sigue suspendida
     });
     await test("reserva: iniciar y registrar son idempotentes", async () => {
       // iniciar(orden, A) dos veces -> misma operacion; con C -> PT404; registrar 'pi_1' -> orden con pago y
       // op 'ok'; repetir 'pi_1' -> nada; 'pi_2' -> pago_ya_registrado; iniciar despues -> misma op, pago 'pi_1'
     });
     await test("aplicar: autorizacion valida", async () => {
       // -> autorizada, entregar_antes_de = +72 h, vence_autorizacion_at = +96 h, aviso 'pago_apartado';
       // repetida -> {aplicado:false, motivo:'repetido'}
     });
     await test("aplicar: monto o 3DS malos cancelan en el acto", async () => {
       // spec: capturable 1000 -> 'cancelada', venta 'cancelled', 1 'anular', bitacora 'reserva.rechazada';
       // tresDS 'failed' -> igual; nunca 'autorizada' en la bitacora
     });
     await test("aplicar: autorizacion tardia sobre orden expirada crea anular", async () => {
       // orden 'expirada' + requiere_captura -> {motivo:'anulada_tarde'}, 1 'anular', estado sigue 'expirada'
     });
     await test("aplicar: otra cuenta o pago desconocido no tocan nada", async () => {
       // cuentaExternaId distinta -> orden_no_encontrada; pago 'pi_x' -> orden_no_encontrada
     });
     await test("aplicar: captura propia, repetida y fuera de banda", async () => {
       // captura_pendiente con 'capturar' pendiente + capturado 15000 -> op ok, cobrada; repetir -> repetido;
       // spec: autorizada sin op + capturado -> en_disputa, cuenta 'suspendida', 'reembolsar' de 15000,
       // alerta 'fuera_de_banda'; desde pendiente_pago la bitacora tiene autorizada y luego en_disputa
     });
     await test("aplicar: anulaciones por vencimiento y fuera de banda", async () => {
       // autorizada + anulado porVencimiento -> cancelada, cuenta sigue 'activa'; con verificado_at ->
       // alerta 'autorizacion_vencida'; autorizada + anulado sin op -> en_disputa y cuenta suspendida
     });
     await test("aplicar: reembolsos y contracargos no cambian la venta", async () => {
       // 'reembolsar' total ok -> reembolsada; parcial ok desde en_disputa -> cobrada con monto_reembolsado;
       // contracargo abierto en cobrada -> en_disputa + fila; cerrado ganado -> cobrada; perdido ->
       // reembolsada; la venta sigue 'completed' en todos
     });
     await test("aplicar: cinco fallos de pago cancelan la orden", async () => { /* 'reserva.fallida' x5 */ });
     await test("resultado de operaciones", async () => {
       // capturar 'rechazo' -> captura_fallida + alerta; 'desconocido' -> intentos 1 y siguiente_intento_at
       // > now(); 10 'desconocido' -> alerta 'operacion_atascada'; resultado ya registrado -> sin efecto
     });
     await test("vencer_ordenes: vence, cancela y nunca anula una verificada", async () => {
       // pendiente vencida -> expirada y venta 'expired'; autorizada vencida -> cancelada + 'anular';
       // spec: captura_pendiente con verificado_at y entregar_antes_de pasado -> sigue igual, sin 'anular',
       // alerta 'captura_atascada'; en_disputa sin captura cerca del vencimiento -> 'autorizacion_por_vencer'
     });
     await test("buzon: eventos, operaciones, latido y purga", async () => {
       // registrar el mismo evento dos veces -> la segunda NULL; tomar_eventos no lo repite dentro del
       // arriendo; marcar no procesado -> intentos 1; al 20o 'evento_atascado'; tomar_operaciones no da
       // 'reservar'; registrar_latido mueve ultimo_at; purgar borra solo procesados de mas de 90 dias
     });
     ```
  2. Correr. Esperado: falla con `ENOENT` de la migracion `120300`.
  3. Escribir las RPC de servicio y `pagos_reconciliar_pago` siguiendo "Reconciliacion", con
     `GRANT EXECUTE ... TO service_role` y su `DO $verify$`.
  4. Correr. Esperado: todas `PASS`.
  5. Reversa, `REVERSAS`, correr.
  6. `git commit -m "feat(pagos): RPC de servicio, eventos y vencimientos"` con los tres archivos.

- [x] T-05 **RPC de admin**

  Archivos: crear `supabase/migrations/20261217090400_pagos_rpc_admin.sql` y su reversa;
  modificar la prueba.

  Interfaces. Usa: T-01..T-04. Deja: las cinco RPC de admin.

  1. Pruebas:
     ```ts
     await test("admin: solo servidor y solo admin", async () => {
       await rejects(() => asActor(D, "SELECT pagos_atender_alerta($1,$2,'nota larga x')", [D, A]), "42501");
       await rejectsHint(() => asService("SELECT pagos_habilitar_vendedor_piloto($1,$2,true,'nota de prueba')", [C, B]), "42501", "no_es_admin");
     });
     await test("admin: habilitar con nota y sin autohabilitarse", async () => {
       // D habilita E -> fila con habilitado_piloto; D a si mismo -> admin_es_parte; nota 'corta' ->
       // nota_requerida; 1 fila en audit_log con action 'pagos.pagos_habilitar_vendedor_piloto'
     });
     await test("admin que es parte no resuelve", async () => {
       // spec: B tambien admin; reclamo en orden de B; resolver con p_actor_id B -> 42501 admin_es_parte
     });
     await test("admin: resolver reclamos", async () => {
       // sin captura: 'anular' -> cancelada + 'anular' y reclamo 'resuelto'; 'capturar' sin verificado_at ->
       // resultado_no_aplicable; con verificado_at -> captura_pendiente + 'capturar'; con captura:
       // 'reembolso_total' -> 'reembolsar' por lo no reembolsado y orden sigue en_disputa; 'reembolso_parcial'
       // con monto >= capturado -> monto_invalido; 'sin_efecto' -> cobrada; resolver otra vez -> reclamo_cerrado
     });
     await test("admin: captura fallida y alertas", async () => {
       // 'reintentar' -> captura_pendiente + 'capturar'; 'cancelar' -> cancelada + 'anular'; 'x' ->
       // accion_invalida; atender alerta -> atendida_at; alerta inexistente -> alerta_no_disponible
     });
     await test("admin: desvincular con orden viva", async () => {
       // B con orden autorizada -> cuenta_con_ordenes_vivas; sin vivas -> cuenta NULL, 'pendiente',
       // vinculaciones + 1
     });
     ```
  2. Correr. Esperado: falla con `ENOENT` de la migracion `120400`.
  3. Escribir las RPC (patron de 20261118130000: chequeo de canal, `user_roles` directo con
     `role::text = 'admin'`, `REVOKE ALL ... FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE ...
     TO service_role`, `DO $verify$`).
  4. Correr. Esperado: todas `PASS`.
  5. Reversa, `REVERSAS`, correr.
  6. `git commit -m "feat(pagos): RPC de admin con actor explicito"` con los tres archivos.

- [x] T-06 **Cambios a la venta, la baja y el chat**

  Archivos: crear `supabase/migrations/20261217090500_pagos_cambios_venta_y_chat.sql` y su
  reversa; modificar la prueba.

  Interfaces. Usa: T-01..T-05. Deja: `expire_stale_confirmations` y `delete_user_data` nuevas,
  `pagos_bloquea_baja`, `pagos_anonimizar_usuario`, los disparadores `pagos_guardia_borrado_venta`
  y `zz_pagos_codigo_en_chat`.

  1. Cargar en la prueba, antes de esta migracion, la `delete_user_data` de 20260912230000 (cortar
     de su `CREATE` a sus `GRANT`, :2064-2359); solo se prueba su camino de rechazo. Pruebas:
     ```ts
     await test("expire_stale_confirmations no toca ventas protegidas", async () => {
       // venta protegida con orden viva y venta directa, ambas con created_at - 73 h: solo la directa
       // queda 'expired' y la funcion no lanza
     });
     await test("baja con orden reciente", async () => {
       // spec: B con orden cobrada hace 10 dias -> asService delete_user_data(B) -> PT409 cuenta_con_ordenes;
       // el perfil de B sigue
     });
     await test("baja a los 120 dias", async () => {
       // cerrada_at hace 130 dias -> pagos_bloquea_baja(A) false; pagos_anonimizar_usuario(A) -> buyer_id y
       // chat_id NULL, descripcion '[eliminado por baja]', evidencia '{}', actor_id NULL en la bitacora;
       // devuelve las ordenes tocadas
     });
     await test("borrar producto con orden viva", async () => {
       // orden autorizada: DELETE del producto como dueno -> PT409 venta_con_orden_viva y nada borrado;
       // orden terminal: el producto se borra y la orden queda con sale_confirmation_id NULL
     });
     await test("filtro del chat", async () => {
       // orden autorizada con chat; codigo = revelar_codigo_entrega(...).codigo, p. ej. '482913':
       // A manda 'te paso el codigo 48 29 13' -> el texto guardado es el aviso, codigo congelado y
       // bitacora 'codigo_en_chat'; tambien con digitos de ancho completo (chr(65296)+n), con guiones y
       // dentro de '55' || codigo || '1'; B tambien queda tapado; un mensaje sin el codigo, uno en otro
       // chat con los mismos digitos y uno con la orden ya cobrada pasan iguales; 500 digitos no fallan
     });
     await test("el filtro nunca rompe el chat", async () => {
       // borrar la llave de Vault como dueno, mandar un mensaje con digitos: se inserta sin cambios y sin
       // error; restaurar la llave
     });
     ```
  2. Correr. Esperado: falla con `ENOENT` de la migracion `120500`.
  3. Escribir la migracion:
     - `expire_stale_confirmations`: el cuerpo de 20260320000007:96-108 con `AND modo_cobro =
       'directo'`.
     - `delete_user_data`: el cuerpo completo de 20260912230000:2064 con, despues de los chequeos
       (:2087), `IF public.pagos_bloquea_baja(target_user_id) THEN RAISE EXCEPTION
       'cuenta_con_ordenes' USING ERRCODE = 'PT409', HINT = 'cuenta_con_ordenes'; END IF; PERFORM
       public.pagos_anonimizar_usuario(target_user_id);` y sus mismos permisos (:2358-2359).
     - `pagos_bloquea_baja`: hay orden viva del usuario o una con `cerrada_at > now() - 120 dias`.
       `pagos_anonimizar_usuario`: `buyer_id`/`seller_id` y `chat_id` a NULL, reclamos con
       `descripcion` y `respuesta` `'[eliminado por baja]'` y `evidencia '{}'`, `actor_id` NULL en
       la bitacora, `pagos_cuentas_vendedor.user_id` NULL.
     - `pagos_guardia_borrado_venta` `BEFORE DELETE ON public.sale_confirmations` (`PT409
       venta_con_orden_viva`).
     - `zz_pagos_codigo_en_chat` `BEFORE INSERT ON public.messages`, solo `user_text`: busca
       ordenes `autorizada` con codigo vigente cuyo comprador y vendedor son los dos del chat; si no
       hay, sale. Pasa los digitos de ancho completo (`chr(65296)` a `chr(65305)`) a ASCII, quita lo
       que no sea digito, toma los primeros 200 y compara cada ventana de 6 con
       `pagos_hmac_codigo` leyendo la llave una vez. Si coincide: `NEW.texto := 'C' || chr(243) ||
       'digo oculto: nunca compartas tu c' || chr(243) || 'digo de Pago al recibir.'`,
       `congelado = true` y bitacora `codigo_en_chat` con `datos = {mensaje: NEW.id}`. Todo dentro
       de `BEGIN ... EXCEPTION WHEN OTHERS THEN RAISE WARNING 'pagos_filtro_codigo_chat %',
       SQLSTATE; RETURN NEW; END`.
  4. Correr. Esperado: todas `PASS`, y tambien `pnpm exec tsx scripts/test-venta-chat-sql.ts`.
  5. Reversa: restaura los cuerpos anteriores de `expire_stale_confirmations` y `delete_user_data`
     y borra lo nuevo; en `REVERSAS`, comprobar que `pg_get_functiondef` de `delete_user_data` ya
     no menciona `pagos_bloquea_baja`.
  6. `git commit -m "feat(pagos): baja, borrado de ventas y filtro del codigo en el chat"` con los
     tres archivos.

- [x] T-07 **Cron del trabajador, latido y ensayos de staging**

  Archivos: crear `supabase/migrations/20261217090600_pagos_cron.sql` y su reversa,
  `scripts/staging/ensayar-pago-al-recibir.sql`,
  `scripts/staging/concurrencia-topes-pago-al-recibir.sql`; modificar la prueba.

  Interfaces. Usa: T-01..T-06. Deja: jobs `pagos-trabajador-1m` (`* * * * *`, `SELECT
  public.pagos_llamar_trabajador()`) y `pagos-revisar-latido-5m` (`*/5 * * * *`, `SELECT
  public.pagos_revisar_latido()`).

  1. En la prueba, antes de esta migracion: esquemas de prueba `cron` (`cron.job`,
     `cron.schedule(job_name, schedule, command)`, `cron.unschedule(job_name)`) y `net`
     (`net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) RETURNS
     bigint` que guarda la llamada en una tabla). Pruebas:
     ```ts
     await test("cron: jobs con nombre y frecuencia", async () => { /* las dos filas en cron.job */ });
     await test("cron: sin secretos no llama; con secretos llama con la URL de Vault", async () => {
       // sin 'pagos_trabajador_url' -> devuelve NULL y 0 llamadas; con url y secreto -> 1 llamada a esa url
       // con Authorization 'Bearer <secreto>' y timeout 30000
     });
     await test("latido: alerta solo con vendedores del piloto", async () => {
       // sin filas habilitadas y latido viejo -> sin alerta; con B habilitado y ultimo_at hace 10 min ->
       // 1 alerta 'trabajador_sin_latido'; otra revision no la duplica
     });
     ```
  2. Correr. Esperado: falla con `ENOENT` de la migracion `120600`.
  3. Escribir la migracion con el patron de 20260826061500:32-66 (`cron.unschedule` en un `DO`
     antes de `cron.schedule`), sin URL escrita: `pagos_llamar_trabajador()` lee
     `pagos_trabajador_url` y `pagos_trabajador_secret` de `vault.decrypted_secrets` y, si falta
     alguno, devuelve NULL con un `RAISE NOTICE`.
  4. Correr. Esperado: todas `PASS`.
  5. Reversa (`cron.unschedule` de los dos jobs y borrar las dos funciones), `REVERSAS`, correr.
  6. `ensayar-pago-al-recibir.sql`, con el formato de
     `scripts/staging/ensayar-mcs-chat-seguridad.sql`: `BEGIN;`, los cuerpos de las migraciones
     `120000` a `120500` pegados en orden y validaciones que lanzan si algo falla (privilegios por
     columna en `information_schema.column_privileges`, `has_function_privilege` de cada RPC para
     `anon`, `authenticated` y `service_role`, y un recorrido crear -> autorizar -> revelar ->
     validar -> cobrar como `authenticated` con `SET LOCAL ROLE` y `request.jwt.claims` (leccion 2
     de `CLAUDE.md`)), terminando en `ROLLBACK;`.
  7. `concurrencia-topes-pago-al-recibir.sql`, para despues de aplicar las migraciones en staging,
     con secciones: PREPARAR (commit: fila del piloto para `<uuid-vendedor>` y dos ventas
     elegibles; los uuid se pegan en el editor, el archivo no lleva ids reales), PESTANA A
     (`BEGIN`, rol `authenticated` como `<uuid-comprador-1>`, `crear_orden_protegida`, `SELECT
     pg_sleep(20)`, `ROLLBACK`), PESTANA B (lo mismo con `<uuid-comprador-2>` y la otra venta,
     lanzada antes de 20 s: debe tardar 15 s o mas), PESTANA C (`SELECT count(*) FROM pg_locks
     WHERE locktype = 'advisory' AND NOT granted` durante la espera: 1) y LIMPIAR.
  8. `git commit -m "feat(pagos): cron del trabajador, latido y ensayos de staging"` con los
     cinco archivos.

## FASE 2 - Edge Functions (carril Edge)

Pruebas puras: `pnpm exec tsx scripts/test-pagos-logica.ts` (mismo estilo que el SQL: `test(nombre,
fn)` que imprime `PASS`, `node:assert/strict`, salida distinta de 0 si algo falla). Pruebas de Deno,
en local: una vez `deno cache --node-modules-dir=none supabase/functions/pagos-*/index.ts
supabase/functions/pagos-*/handler.test.ts supabase/functions/_shared/pagos/*.test.ts`, despues
`deno test --cached-only
--node-modules-dir=none --allow-env --allow-read supabase/functions/`; esperado `ok | N passed |
0 failed`.

- [x] T-10 **Modulos puros: tipos, contrato, montos, transiciones, config, http y errores**

  Archivos: crear `supabase/functions/_shared/pagos/{tipos,contrato,montos,transiciones,config,
  http,errores,rpc}.ts` y `scripts/test-pagos-logica.ts`.

  Interfaces. Usa: el contrato. Deja: los tipos TS del contrato y
  ```ts
  export const HINTS_PAGOS: readonly string[];                      // todos los del contrato, sin repetir
  export const HTTP_DE_SQLSTATE: Readonly<Record<string, number>>;  // 42501:403, PT404:404, PT409:409, PT422:422
  export function esCentavos(n: unknown): n is number;
  export function parametrosDeMonto(i: { monto: number; comision: number }): { amount: number; application_fee_amount?: number };
  export const TRANSICIONES: Readonly<Record<EstadoOrden, readonly EstadoOrden[]>>;
  export const ESTADOS_VIVOS: readonly EstadoOrden[];
  export function transicionValida(de: EstadoOrden, a: EstadoOrden): boolean;
  export interface ConfigPagos { habilitado: boolean; proveedor: 'stripe' | 'falso'; modo: 'prueba' | 'produccion';
    sitioUrl: string; stripeSecreta: string | null; stripeWebhook: string | null; stripePublicable: string | null;
    trabajadorSecreto: string | null; sentryDsn: string | null }
  export function leerConfig(leer: (nombre: string) => string | undefined): ConfigPagos;
  export const cabecerasCors: Readonly<Record<string, string>>;
  export function responder(status: number, cuerpo: { ok: boolean; error?: string; datos?: unknown }): Response;
  export async function leerCuerpo(req: Request): Promise<Record<string, unknown>>; // JSON objeto, max 4 KB, o ErrorPagos solicitud_invalida
  export function igualEnTiempoConstante(a: string, b: string): boolean;
  export function traducirErrorRpc(e: { code?: string; hint?: string | null }): ErrorPagos;
  export function respuestaDeError(e: unknown): Response;           // ErrorPagos -> su HTTP; lo demas -> 500 error_interno
  ```
  1. Pruebas:
     ```ts
     test("transiciones: 17 validas", () => { /* mismas 17 que T-02; ninguna sale de cancelada, expirada, reembolsada */ });
     test("montos", () => {
       assert.equal(esCentavos(15000), true); assert.equal(esCentavos(150.5), false); assert.equal(esCentavos(-1), false);
       assert.deepEqual(parametrosDeMonto({ monto: 15000, comision: 0 }), { amount: 15000 });
       assert.deepEqual(parametrosDeMonto({ monto: 15000, comision: 300 }), { amount: 15000, application_fee_amount: 300 });
       assert.throws(() => parametrosDeMonto({ monto: 0, comision: 0 }), (e: any) => e.codigo === "monto_invalido");
     });
     test("config", () => {
       // sin PAGOS_MODO -> lanza 'config_incompleta:PAGOS_MODO'; falso + produccion -> lanza; 'rk_live_' en prueba
       // -> lanza; 'sk_test_' -> lanza (no restringida); 'pk_live_' en prueba -> lanza; sitio sin https (salvo
       // localhost en prueba) -> lanza; sin PAGOS_HABILITADO -> habilitado false
     });
     test("errores", () => {
       assert.deepEqual([traducirErrorRpc({ code: "PT409", hint: "tope_semanal_vendedor" })].map(e => [e.codigo, e.http]), [["tope_semanal_vendedor", 409]]);
       assert.equal(traducirErrorRpc({ code: "PT409", hint: "inventado" }).codigo, "error_interno");
       assert.equal(traducirErrorRpc({ code: "42501", hint: null }).codigo, "no_autorizado");
       assert.equal(traducirErrorRpc({ code: "23505" }).http, 500);
     });
     test("http", async () => {
       assert.equal(igualEnTiempoConstante("abc", "abc"), true); assert.equal(igualEnTiempoConstante("abc", "abd"), false);
       assert.equal(igualEnTiempoConstante("abc", "abcd"), false);
       // responder(503, ...) trae las cabeceras CORS y JSON; leerCuerpo de 5 KB o de un arreglo -> solicitud_invalida
     });
     ```
  2. Correr. Esperado: falla al importar `transiciones.ts`.
  3. Escribir los modulos; `igualEnTiempoConstante` como el de `supabase/functions/send-push/index.ts`.
  4. Correr. Esperado: 5 `PASS`.
  5. `git commit -m "feat(pagos): modulos puros de las funciones de pagos"` con los archivos.

- [x] T-11 **Normalizacion de Stripe (pura)**

  Archivos: crear `supabase/functions/_shared/pagos/{eventos,stripe-errores}.ts`; modificar
  `scripts/test-pagos-logica.ts`.

  Interfaces. Usa: T-10. Deja:
  ```ts
  export function resumirEventoStripe(evento: unknown): ResumenEvento | null;
  export function normalizarPagoStripe(pi: unknown): PagoNormalizado;       // PaymentIntent con latest_charge expandido
  export function normalizarContracargoStripe(d: unknown): ContracargoNormalizado;
  export function normalizarCuentaStripe(a: unknown): CuentaNormalizada;
  export function clasificarErrorStripe(e: unknown): { resultado: 'rechazo' | 'desconocido'; codigo: string };
  ```
  Mapeos: `payment_intent.amount_capturable_updated` -> `reserva.autorizada`;
  `payment_intent.payment_failed` -> `reserva.fallida`; `payment_intent.succeeded` ->
  `pago.capturado`; `payment_intent.canceled` -> `pago.anulado`; `charge.refunded` ->
  `reembolso.creado` (objeto = `payment_intent` del cargo); `refund.failed` -> `reembolso.fallido`
  (objeto = `payment_intent` del reembolso; desde `20261231003000`); `charge.dispute.created` y
  `charge.dispute.closed` -> `contracargo.*` (objeto = `payment_intent`, contracargo = id);
  `account.updated` -> `cuenta.actualizada`; otro tipo o sin `event.account` -> `null`. Estado del
  pago: `requires_payment_method`, `requires_confirmation`, `requires_action`, `processing` ->
  `requiere_pago`; `requires_capture` -> `requiere_captura`; `succeeded` -> `capturado`; `canceled`
  -> `anulado`; `capturable = amount_capturable`, `capturado = amount_received`, `reembolsado =
  latest_charge.amount_refunded` (sin los que fallaron, si viene la lista `latest_charge.refunds`), `tresDS = latest_charge.payment_method_details.card.three_d_secure
  .result`, `captureBefore` de `card.capture_before` (segundos -> ISO), `porVencimiento =
  cancellation_reason === 'automatic'`. Contracargo: `warning_needs_response`,
  `warning_under_review`, `needs_response`, `under_review` -> `abierto`; `won`, `warning_closed` ->
  `ganado`; `lost` -> `perdido`. Cuenta: `charges_enabled` -> `activa`;
  `requirements.disabled_reason` -> `restringida`, salvo que falte terminar el alta
  (`details_submitted` en `false`) y no sea un rechazo (`rejected.*`); si no `pendiente`. Errores:
  `StripeCardError`, `StripeInvalidRequestError` -> `rechazo`; idempotencia o 409 ->
  `desconocido`/`clave_en_uso`; 401/403 -> `desconocido`/`llave_sin_permiso`; red, 429, 5xx y lo
  demas -> `desconocido`.
  1. Antes de escribir, confirmar con context7 (Stripe API) los campos de PaymentIntent, Charge,
     Dispute y Account usados arriba; las fixtures de prueba se copian de esa referencia.
  2. Pruebas: una por mapeo de evento (incluido `customer.created` -> `null` y uno sin `account` ->
     `null`); `normalizarPagoStripe` de un `requires_capture` con 3DS `authenticated` y
     `capture_before`, de un `canceled` automatico y de un `succeeded` con reembolso parcial; los
     estados de contracargo y de cuenta; los cuatro grupos de errores.
  3. Correr. Esperado: falla al importar `eventos.ts`.
  4. Escribir los dos modulos (solo leen campos; sin SDK).
  5. Correr. Esperado: todas `PASS`.
  6. `git commit -m "feat(pagos): normalizacion de eventos y errores de Stripe"`.

- [x] T-12 **Proveedor falso, ejecutar operaciones y procesar eventos (puros)**

  Archivos: crear `supabase/functions/_shared/pagos/{proveedor-falso,ejecutar-operacion,
  procesar-evento}.ts`; modificar `scripts/test-pagos-logica.ts`.

  Interfaces. Usa: T-10, T-11. Deja:
  ```ts
  export interface ProveedorFalso extends ProveedorPagos {
    programar(metodo: 'capturar' | 'anular' | 'reembolsar' | 'crearReserva' | 'consultarPago',
      ...respuestas: Array<'ok' | 'rechazo' | 'desconocido' | 'desconocido_tras_efecto'>): void;
    readonly llamadas: ReadonlyArray<{ metodo: string; clave?: string; pagoId?: string }>;
    fijarPago(pagoId: string, pago: Partial<PagoNormalizado>): void;
  }
  export function crearProveedorFalso(): ProveedorFalso; // repite por clave; firma valida = 'firma-falsa-valida'
  export function debeConsultar(op: DatosOperacion, ahora: Date): boolean; // intentos > 0 o mas de 20 h
  export type Paso = { hacer: 'llamar' } | { hacer: 'registrar'; resultado: 'ok' | 'rechazo'; pago: PagoNormalizado };
  export function decidirPaso(op: DatosOperacion, pago: PagoNormalizado | null): Paso;
  export async function ejecutarOperacion(deps: { rpc: ClienteRpc; proveedor: ProveedorPagos;
    avisar?: (alerta: string, ids: Record<string, string>) => void; ahora?: () => Date },
    operacionId: string): Promise<{ estado_orden: EstadoOrden; estado_operacion: 'pendiente' | 'ok' | 'fallo'; alerta: string | null }>;
  export async function procesarEvento(deps: { rpc: ClienteRpc; proveedor: ProveedorPagos;
    avisar?: (alerta: string, ids: Record<string, string>) => void }, ev: EventoPendiente): Promise<'procesado' | 'pendiente'>;
  ```
  `decidirPaso` con pago (sin pago: `llamar`): `capturar` + `capturado` -> ok, + `requiere_captura`
  -> llamar, + `anulado`/`requiere_pago` -> rechazo; `anular` + `anulado` -> ok, +
  `requiere_captura`/`requiere_pago` -> llamar, + `capturado` -> rechazo; `reembolsar` +
  `reembolsado >= monto_reembolsado + monto` -> ok, + `capturado` -> llamar, si no rechazo.
  `procesarEvento` relee siempre del proveedor (pago, contracargo o cuenta segun el tipo), arma el
  `EventoNormalizado`, llama `aplicar_evento_pago`; `aplicado` o `repetido` -> `pagos_marcar_evento`
  procesado; `orden_no_encontrada`/`cuenta_no_encontrada` -> no procesado con ese hint; proveedor
  caido -> no procesado `proveedor_no_disponible`.
  1. Pruebas con un `ClienteRpc` falso que guarda llamadas y responde de una tabla:
     ```ts
     test("decidirPaso: tabla completa", () => { /* las 9 filas de arriba y pago null -> llamar */ });
     test("ejecutar: primera vez llama con la clave de la operacion", async () => {
       // op intentos 0 -> proveedor.capturar una vez con clave === operacion_id; registrar 'ok' con el pago
     });
     test("captura con timeout tras capturar no cobra dos veces", async () => {
       // spec: programar capturar 'desconocido_tras_efecto' -> registrar 'desconocido'; segunda corrida con
       // intentos 1 consulta, ve 'capturado' y registra 'ok'; llamadas de 'capturar' === 1
     });
     test("ejecutar: operacion que no esta pendiente no llama", async () => { /* 0 llamadas */ });
     test("procesar: evento antes que la orden queda pendiente", async () => {
       // aplicar responde orden_no_encontrada -> marcar(no procesado, 'orden_no_encontrada') y 'pendiente';
       // luego aplicado -> 'procesado'
     });
     test("procesar: usa el pago releido, no el del evento", async () => {
       // fijarPago con capturable 1000: el EventoNormalizado mandado a aplicar trae capturable 1000
     });
     test("proveedor falso: misma clave, mismo PaymentIntent", async () => {
       // crearReserva dos veces con la misma clave -> mismo pagoId y clientSecret
     });
     ```
  2. Correr. Esperado: falla al importar `proveedor-falso.ts`.
  3. Escribir los tres modulos.
  4. Correr. Esperado: todas `PASS`.
  5. `git commit -m "feat(pagos): proveedor falso, operaciones y eventos"`.

- [x] T-13 **Adaptadores de Deno: Stripe, Sentry, Supabase y arranque**

  Archivos: crear `supabase/functions/_shared/pagos/{proveedor-stripe,proveedor-stripe.test,sentry,
  supabase,arranque}.ts`.

  Interfaces. Usa: T-10..T-12. Deja:
  ```ts
  export function crearProveedorStripe(c: { secreta: string; webhook: string | null;
    fetch?: typeof fetch; registrar?: (linea: string) => void }): ProveedorPagos;
  export function iniciarSentry(dsn: string | null): (alerta: string, ids: Record<string, string>) => void;
  export function clienteServicio(): ClienteRpc;
  export async function usuarioDePeticion(req: Request): Promise<{ id: string; rpc: ClienteRpc } | null>;
  export function depsBase(): { config: ConfigPagos; servicio: ClienteRpc; proveedor: ProveedorPagos;
    usuario: (req: Request) => Promise<{ id: string; rpc: ClienteRpc } | null>;
    avisar: (alerta: string, ids: Record<string, string>) => void;
    esperarAlFondo: (p: Promise<unknown>) => void };
  ```
  1. Consultar con context7 el SDK de Stripe para Deno (`Stripe.createFetchHttpClient`,
     `createSubtleCryptoProvider`, `webhooks.constructEventAsync`,
     `webhooks.generateTestHeaderStringAsync`, cuentas v2) y `@sentry/deno`. Fijar
     las versiones con `npm view stripe version` y `npm view @sentry/deno@10.75.2 version` y
     anotarlas, con la `apiVersion` que trae ese SDK, en la cabecera de cada archivo.
  2. Pruebas de Deno con un `fetch` falso que guarda peticiones:
     ```ts
     Deno.test("capturar manda Idempotency-Key y Stripe-Account", async () => {
       // cabeceras Idempotency-Key === clave y Stripe-Account === cuentaId; cuerpo amount_to_capture=15000
     });
     Deno.test("crearReserva: manual, mxn, solo tarjeta, 3DS any y sin comision si es 0", async () => { });
     Deno.test("verificarWebhook acepta una firma buena y rechaza un cuerpo cambiado", async () => {
       // firma con generateTestHeaderStringAsync; cuerpo alterado -> ErrorPagos 'firma_invalida'
     });
     Deno.test("un error de red en capturar es desconocido", async () => { });
     ```
  3. Correr `deno test ... supabase/functions/_shared/`. Esperado: falla al importar.
  4. Escribir: Stripe con `timeout: 10000`, `maxNetworkRetries: 1`, `httpClient:
     Stripe.createFetchHttpClient(c.fetch)`; la constante `CONFIG_CUENTA_STRIPE` (cuenta v2, pais
     `MX`, `dashboard 'express'`, `fees_collector` y `losses_collector 'stripe'`, `merchant` con
     `card_payments`; hasta el 22-dic-2026 era v1 con `controller`, que Stripe rechaza en una
     plataforma nueva); PaymentIntent con `capture_method 'manual'`, `currency 'mxn'`,
     `payment_method_types ['card']`, `payment_method_options.card.request_three_d_secure 'any'`,
     `metadata.orden_id` solo informativo; `consultarPago` con `expand: ['latest_charge']`; todo
     error pasa por `clasificarErrorStripe`. Sentry sin PII (`sendDefaultPii: false`) y solo
     `captureMessage('pagos.alerta', {tags: {alerta}, extra: ids})`. `supabase.ts` como
     `delete-account/index.ts:24-53` con `npm:@supabase/supabase-js@2.99.3`. `arranque.ts` usa
     `leerConfig(Deno.env.get)`, elige el proveedor (falso solo en prueba) y `EdgeRuntime.waitUntil`.
  5. Correr. Esperado: 4 passed. Correr tambien `deno check
     supabase/functions/_shared/pagos/arranque.ts`.
  6. `git commit -m "feat(pagos): adaptadores de Stripe, Sentry y Supabase"`.

- [x] T-14 **Funcion `pagos-alta-vendedor`**

  Archivos: crear `supabase/functions/pagos-alta-vendedor/{index,handler,handler.test}.ts`.

  Interfaces. Usa: T-13 (`depsBase`), RPC `pagos_datos_cuenta`, `pagos_registrar_cuenta`,
  `pagos_actualizar_cuenta`. Deja: `export function crearManejadorAlta(deps: ReturnType<typeof
  depsBase>): (req: Request) => Promise<Response>` y la fila de la tabla de Edge.
  1. Pruebas con proveedor falso y RPC falso:
     ```ts
     Deno.test("alta: apagado -> 503 pagos_apagados", async () => { });
     Deno.test("alta: sin sesion -> 401 sesion_invalida", async () => { });
     Deno.test("alta: sin piloto -> 409 vendedor_no_habilitado", async () => { });
     Deno.test("alta: iniciar sin cuenta crea una, la registra y da el enlace", async () => {
       // crearCuentaVendedor 1 vez con clave 'cuenta-<id>-<vinculaciones>'; volverA === sitio+'/vender/pagos?volver=1'
     });
     Deno.test("alta: iniciar con cuenta no crea otra", async () => { });
     Deno.test("alta: estado lee al proveedor y actualiza; ignora un cuentaId del cuerpo", async () => { });
     ```
  2. Correr. Esperado: falla al importar `handler.ts`.
  3. Escribir `handler.ts` e `index.ts` (`Deno.serve(crearManejadorAlta(depsBase()))`).
  4. Correr. Esperado: 6 passed.
  5. `git commit -m "feat(pagos): funcion de alta del vendedor"`.

- [x] T-15 **Funcion `pagos-reserva`**

  Archivos: crear `supabase/functions/pagos-reserva/{index,handler,handler.test}.ts`.

  Interfaces. Usa: T-13; RPC `crear_orden_protegida` (con el cliente del usuario),
  `pagos_iniciar_reserva`, `pagos_registrar_reserva`, `pagos_datos_orden`, `aplicar_evento_pago`.
  Deja: `crearManejadorReserva` y las tres acciones de la tabla de Edge.
  1. Pruebas:
     ```ts
     Deno.test("reserva: crear llama al RPC con el JWT y traduce PT409", async () => { });
     Deno.test("reserva: crear y pagar apagados -> 503; sincronizar sigue", async () => { });
     Deno.test("reserva: pagar dos veces reusa la clave", async () => {
       // pagos_iniciar_reserva devuelve la misma op; crearReserva 2 veces con clave === operacion_id ->
       // mismo clientSecret; registrar con el mismo pagoId
     });
     Deno.test("reserva: proveedor caido en pagar -> 502 y nada registrado", async () => { });
     Deno.test("reserva: sincronizar relee y aplica 'pago.sincronizado'", async () => { });
     Deno.test("reserva: sincronizar de un tercero -> 404", async () => { });
     ```
  2. Correr. Esperado: falla al importar.
  3. Escribir. `pagar` devuelve `llavePublicable = config.stripePublicable` y `cuentaConectada`.
  4. Correr. Esperado: 6 passed.
  5. `git commit -m "feat(pagos): funcion de reserva"`.

- [x] T-16 **Funciones `pagos-entrega` y `pagos-cancelar`**

  Archivos: crear `supabase/functions/pagos-entrega/{index,handler,handler.test}.ts` y
  `supabase/functions/pagos-cancelar/{index,handler,handler.test}.ts`.

  Interfaces. Usa: T-12 (`ejecutarOperacion`), T-13; RPC `validar_codigo_entrega` y
  `cancelar_orden` con el cliente del usuario. Deja: `crearManejadorEntrega`,
  `crearManejadorCancelar`.
  1. Pruebas:
     ```ts
     Deno.test("entrega: codigo bueno cobra en la misma peticion", async () => { /* 200 {estado:'cobrada'} */ });
     Deno.test("entrega: codigo incorrecto -> 409 codigo_incorrecto con intentos", async () => { });
     Deno.test("entrega: proveedor sin respuesta -> 200 captura_pendiente", async () => { });
     Deno.test("entrega: funciona apagado", async () => { });
     Deno.test("cancelar: con operacion anula en la misma peticion", async () => { });
     Deno.test("cancelar: sin pago externo no llama al proveedor", async () => { });
     ```
  2. Correr. Esperado: falla al importar.
  3. Escribir ambas funciones.
  4. Correr. Esperado: 6 passed.
  5. `git commit -m "feat(pagos): funciones de entrega y cancelacion"`.

- [x] T-17 **Webhook, trabajador, `config.toml` y `delete-account`**

  Archivos: crear `supabase/functions/pagos-webhook/{index,handler,handler.test}.ts` y
  `supabase/functions/pagos-trabajador/{index,handler,handler.test}.ts`; modificar
  `supabase/config.toml` y `supabase/functions/delete-account/index.ts:84-93`.

  Interfaces. Usa: T-11..T-13; RPC `pagos_registrar_evento`, `pagos_tomar_eventos`,
  `pagos_marcar_evento`, `pagos_por_vencer` (desde el 22-dic), `vencer_ordenes`,
  `pagos_tomar_operaciones`, `pagos_purgar_eventos`, `pagos_registrar_latido`; `sincronizarPago` de
  `_shared/pagos/sincronizar-pago.ts`, la misma que usa `pagos-reserva`. Deja:
  `crearManejadorWebhook`, `crearManejadorTrabajador(deps &
  {ahora: () => number; presupuestoMs: number; presupuestoCompararMs: number})` (presupuesto 20000 ms,
  y 8000 ms aparte para la comparacion de cada dia). Desde el 26-dic, `compararPagos` de
  `_shared/pagos/comparar-pagos.ts`, despues del latido: usa `pagos_tomar_comparaciones` y
  `pagos_anotar_comparacion`, y desde el 29-dic `pagos_anotar_sin_acceso`. Pruebas en la base:
  `scripts/test-pagos-comparacion-diaria-sql.ts` y `scripts/test-pagos-cuenta-sin-acceso-sql.ts`.
  1. Pruebas:
     ```ts
     Deno.test("webhook: firma mala -> 400 firma_invalida y nada registrado", async () => { });
     Deno.test("webhook: livemode distinto de PAGOS_MODO -> 400 modo_no_coincide", async () => { });
     Deno.test("webhook: tipo ignorado -> 200 sin registrar", async () => { });
     Deno.test("webhook: repetido -> 200 sin procesar", async () => { });
     Deno.test("webhook: nuevo -> 200 y procesa al fondo con solo campos minimos", async () => { });
     Deno.test("trabajador: sin secreto o con otro -> 401", async () => { });
     Deno.test("trabajador: eventos, relectura, vencer, operaciones, purga y latido en ese orden", async () => { });
     Deno.test("trabajador: antes de vencer pregunta como va el pago de las que ya tienen uno", async () => { });
     Deno.test("trabajador: deja de tomar trabajo al pasar el presupuesto", async () => { });
     Deno.test("comparar: relee el pago y sus disputas, los aplica como avisos sin fila del buzon y anota lo leido", async () => { });
     Deno.test("comparar: la que falla no detiene a las demas, no queda anotada y no tumba la pasada", async () => { });
     Deno.test("comparar: cada orden que falla deja una linea con su id y el codigo, y nada del pago", async () => { });
     Deno.test("comparar: a lo mas 20 por pasada, de 4 en 4", async () => { });
     Deno.test("comparar: tiene su propio tope de tiempo y nunca le quita el suyo a lo demas", async () => { });
     Deno.test("comparar: con la base de antes no compara, y todo lo demas sale igual", async () => { });
     ```
  2. Correr. Esperado: falla al importar.
  3. Escribir ambas funciones. En `config.toml`, junto a las de :43-76:
     ```toml
     [functions.pagos-alta-vendedor]
     verify_jwt = true
     [functions.pagos-reserva]
     verify_jwt = true
     [functions.pagos-entrega]
     verify_jwt = true
     [functions.pagos-cancelar]
     verify_jwt = true
     # Stripe no manda JWT de Supabase: se autentica con la firma (STRIPE_WEBHOOK_SECRET).
     [functions.pagos-webhook]
     verify_jwt = false
     # Lo llama pg_cron con su propio secreto (PAGOS_TRABAJADOR_SECRET, guardado en Vault).
     [functions.pagos-trabajador]
     verify_jwt = false
     ```
     En `delete-account/index.ts`: si `deleteError.hint === 'cuenta_con_ordenes'`, responder 409
     `{error: 'Tienes pagos con tarjeta recientes. Podras borrar tu cuenta 120 dias despues del
     ultimo.', code: 'cuenta_con_ordenes'}` (con acentos) antes del 500 de siempre.
  4. Correr todo Deno. Esperado: 8 passed en estas y nada roto en el resto; `deno check
     supabase/functions/pagos-*/index.ts supabase/functions/delete-account/index.ts` sin errores.
  5. `git commit -m "feat(pagos): webhook, trabajador y baja con pagos recientes"`.

## FASE 3 - Pantallas (carril UI)

Pruebas: `cd apps/web && node --import tsx --test "lib/pagos/*.test.ts"
"lib/observability/rutas-sin-replay.test.ts"`; esperado `# fail 0`. Todo lo visible se esconde
si `pagosHabilitado()` es falso, salvo la tarjeta de una orden que ya existe. La revision visual
a 375x812 y 1280x800 necesita las migraciones en staging (T-43) y las funciones desplegadas
(T-44): mientras no esten, cada tarea deja `pnpm type-check` y `pnpm lint` limpios y anota la
revision visual como pendiente en el PR; se hace antes de encender la bandera (T-47).

- [x] T-20 **Dependencias, tipos y biblioteca `lib/pagos`**

  Archivos: modificar `apps/web/package.json`, `pnpm-lock.yaml`,
  `apps/web/types/database.types.ts`; crear `apps/web/lib/pagos/{flag,tipos,errores,acciones,
  cliente,stripe,oferta,montos}.ts` y las pruebas de `errores`, `acciones`, `cliente`, `oferta`,
  `montos`.

  Interfaces. Usa: contrato (columnas visibles, RPC de cliente, tabla de Edge, hints). Deja:
  ```ts
  export function pagosHabilitado(): boolean;                 // process.env.NEXT_PUBLIC_PAGOS_HABILITADO === 'true'
  export const ordenPagoVistaSchema; export type OrdenPagoVista; // id, sale_confirmation_id, buyer_id, seller_id, estado,
    // clase_plazo, monto_autorizado, monto_capturado, monto_reembolsado, pagar_antes_de, autorizada_at,
    // entregar_antes_de, cobrada_at, reclamo_hasta, creada_at, actualizada_at
  export const reclamoVistaSchema; export type ReclamoVista;   // columnas visibles de ordenes_reclamos
  export type EstadoOrden; export type HintPagos;
  export const MENSAJES_PAGOS: Readonly<Record<HintPagos, string>>;
  export function mensajePagos(hint: string | undefined): string;
  export type AccionPago = 'pagar' | 'cancelar' | 'revelar_codigo' | 'teclear_codigo' | 'abrir_reclamo' | 'responder_reclamo';
  export function accionesDeOrden(i: { orden: OrdenPagoVista; rol: 'comprador' | 'vendedor';
    reclamo: ReclamoVista | null; ahora: Date }): AccionPago[];
  export function etiquetaDeEstado(e: EstadoOrden): string;
  export type ResultadoPagos<T> = { ok: true; datos: T } | { ok: false; error: string; datos?: Record<string, unknown> };
  export function crearClientePagos(supabase: SupabaseClient): ClientePagos; // crearOrden, prepararPago, sincronizar,
    // entregar, cancelar, iniciarAlta, estadoAlta (functions.invoke) y revelarCodigo, abrirReclamo,
    // responderReclamo, puedeOfrecer (rpc); nunca lanza: todo vuelve como ResultadoPagos
  export function cargarStripeDeCuenta(llave: string, cuenta: string): Promise<Stripe | null>; // loadStripe(pk, {stripeAccount}), uno por cuenta
  export function ventaCandidata(op: ChatOperation, userId: string): boolean;
  export function esAvisoDePago(t: string): t is 'pago_apartado' | 'pago_cobrado';
  export function formatearCentavos(c: number): string;       // 15000 -> "$150.00"
  export function pesosACentavos(s: string): number | null;   // "150.5" -> 15050; "1.234" -> null
  ```
  Tabla de `accionesDeOrden`: comprador `pendiente_pago` -> `pagar`, `cancelar`; `autorizada` ->
  `revelar_codigo`, `cancelar`, `abrir_reclamo`; `captura_fallida` -> `abrir_reclamo`; `cobrada`
  antes de `reclamo_hasta` -> `abrir_reclamo`; vendedor `pendiente_pago` -> `cancelar`;
  `autorizada` -> `teclear_codigo`, `cancelar`; `en_disputa` con reclamo sin respuesta antes de
  `responder_hasta` -> `responder_reclamo`; con reclamo abierto, nunca `abrir_reclamo`; lo demas,
  nada. Etiquetas: "Falta pagar", "Monto apartado", "Cobrando...", "No se pudo cobrar", "Cobrado",
  "En revision", "Cancelado", "Vencido", "Reembolsado".
  1. `pnpm --filter ./apps/web add -E @stripe/stripe-js @stripe/react-stripe-js`; anotar las
     versiones en el PR.
  2. Pruebas (`node:test`):
     ```ts
     test("errores: cada hint del contrato tiene mensaje y lo desconocido da el generico", () => { });
     test("acciones: tabla de comprador y vendedor", () => { /* una asercion por fila de la tabla */ });
     test("cliente: traduce errores de funciones y de rpc", async () => {
       // FunctionsHttpError con cuerpo {ok:false,error:'pagos_apagados'} -> {ok:false,error:'pagos_apagados'};
       // PostgrestError con hint 'tope_semanal_vendedor' -> ese hint; error de red -> 'sin_conexion' o, si cambiaba algo, 'sin_conexion_en_duda';
       // codigo_incorrecto conserva datos.intentosRestantes
     });
     test("oferta: venta candidata solo para el comprador de una venta de producto pendiente", () => { });
     test("montos: formato y conversion exacta", () => { });
     ```
  3. Correr. Esperado: falla al importar.
  4. Escribir los modulos. `database.types.ts` a mano: `ordenes_pago`, `ordenes_reclamos` y
     `pagos_cuentas_vendedor` con sus columnas visibles, `sale_confirmations.modo_cobro` y las RPC
     de cliente y de admin (Pedro corre `node scripts/gen-types.mjs` al aplicar, T-43).
  5. Correr. Esperado: `# fail 0`; `pnpm type-check` limpio.
  6. `git commit -m "feat(pagos): biblioteca de pagos de la web"` con los archivos.

- [x] T-21 **Alta del vendedor, entrada en configuracion y mensaje de la baja**

  Archivos: crear `apps/web/app/(marketplace)/vender/pagos/{page,alta-pagos}.tsx`,
  `apps/web/lib/pagos/alta.ts` y `alta.test.ts`; modificar
  `apps/web/app/(marketplace)/configuracion/page.tsx` y
  `apps/web/app/api/account/delete/route.ts:73-80`.

  Interfaces. Usa: T-20; `pagos-alta-vendedor`. Deja:
  ```ts
  export async function abrirAlta(url: string, d: { esNativo: boolean; abrirNavegador: (u: string) => Promise<void>;
    alCerrarNavegador: (cb: () => void) => Promise<() => void>; irA: (u: string) => void; alVolver: () => void }): Promise<void>;
  ```
  1. Prueba: nativo -> `abrirNavegador(url)` y, al cerrarse, `alVolver` una vez y se quita el
     oyente; web -> `irA(url)` y no registra oyente.
  2. Correr. Esperado: falla al importar.
  3. Escribir. `page.tsx` (servidor): `notFound()` si la bandera esta apagada o el usuario no tiene
     fila con `habilitado_piloto`. `alta-pagos.tsx` (cliente): estado de la cuenta; boton
     "Activar Pago al recibir" -> `iniciarAlta` -> `abrirAlta` con `Browser` de
     `@capacitor/browser` y `Capacitor.isNativePlatform()` (patron de
     `apps/web/lib/auth/native-oauth.ts`); con `?volver=1` o al cerrar el navegador -> `estadoAlta`;
     texto de la tarifa. En configuracion, enlace "Cobros con tarjeta" a `/vender/pagos` solo con
     la bandera y la fila habilitada. En `route.ts`, no mandar a Sentry cuando `fnData.code ===
     'cuenta_con_ordenes'`. Desde el 27-dic, en la pausa de todos la pantalla dice que la pausa es de
     todo VICINO y no le pide que escriba.
  4. Correr. Esperado: `# fail 0`; `pnpm type-check` y `pnpm lint` limpios.
  5. `git commit -m "feat(pagos): alta del vendedor y mensaje de baja con pagos"`.

- [x] T-22 **Chat: oferta, tarjeta de la orden, codigo, reclamos y avisos**

  Archivos: crear `apps/web/hooks/use-pagos-de-operaciones.ts`,
  `apps/web/components/pagos/{boton-pagar-al-recibir,orden-pago-card,codigo-entrega,teclear-codigo,
  reclamo-orden,aviso-de-pago}.tsx`; modificar
  `apps/web/app/(marketplace)/chat/[id]/chat-operation-card.tsx` y `chat-window.tsx`.

  Interfaces. Usa: T-20; `subirAdjuntos` de `apps/web/lib/chat/attachments.ts` para la evidencia.
  Deja:
  ```ts
  export interface PagoDeVenta { orden: OrdenPagoVista | null; reclamo: ReclamoVista | null; puedeOfrecer: boolean }
  export function usePagosDeOperaciones(i: { operaciones: ChatOperation[]; userId: string; habilitado: boolean }):
    { porVenta: ReadonlyMap<string, PagoDeVenta>; refrescar: () => void };
  // ChatOperationCardProps gana: pago?: React.ReactNode; accionesDeVentaOcultas?: boolean
  ```
  1. Las reglas ya tienen prueba en T-20 (`acciones`, `oferta`); aqui no hay logica nueva fuera de
     los componentes.
  2. Escribir: el hook lee `ordenes_pago` y `ordenes_reclamos` de las ventas de la pagina y llama
     `pagos_puede_ofrecer` solo para `ventaCandidata` sin orden (y solo con la bandera);
     `chat-window` lo refresca al llegar `pago_apartado`, `pago_cobrado` o `sale_confirmed` y tras
     cada accion. `chat-operation-card.tsx`: con orden, oculta confirmar y rechazar y muestra
     `<OrdenPagoCard>`; sin orden y con `puedeOfrecer`, `<BotonPagarAlRecibir>` junto a confirmar.
     `codigo-entrega.tsx`: "Ya estoy con el vendedor", codigo grande, cuenta atras y el aviso de no
     enviarlo. `teclear-codigo.tsx`: 6 digitos, "No entregues hasta ver Cobrado", "Cobrado" solo con
     `estado === 'cobrada'` de la respuesta. `reclamo-orden.tsx`: motivo, descripcion y hasta 3
     fotos; respuesta del vendedor. `chat-window.tsx`: `esAvisoDePago` se pinta con
     `<AvisoDePago>` centrado, sin responder. Desde el 27-dic, `hooks/use-volver-a-leer.ts` vuelve a
     leer lo que ningun aviso anuncia, `lib/pagos/llego-tarde.ts` dice que paso a quien llego tarde o no
     pudo cancelar, y el reclamo a medio escribir espera mientras se cobra (`reclamoEnPausa`).
  3. `pnpm type-check` y `pnpm lint` limpios. El recorrido de comprador y vendedor a 375x812 y
     1280x800 queda para T-44 (nota de la FASE 3).
  4. `git commit -m "feat(pagos): Pago al recibir en el chat"`.

- [x] T-23 **Pantalla `/pagar/[orden]`, Replay y cabeceras**

  Archivos: crear `apps/web/app/(marketplace)/pagar/[orden]/{page,pagar-orden}.tsx`,
  `apps/web/lib/observability/rutas-sin-replay.ts` y su prueba; modificar
  `apps/web/instrumentation-client.ts:87` y `apps/web/next.config.ts:313-341,408-415`.

  Interfaces. Usa: T-20; `pagos-reserva` (`pagar`, `sincronizar`). Deja: `export function
  rutaSinReplay(pathname: string): boolean`.
  1. Prueba: `/pagar/abc` y `/pagar` -> true; `/pagarx` y `/chat/1` -> false.
  2. Correr. Esperado: falla al importar.
  3. Escribir. `instrumentation-client.ts:87` -> `if (!rutaSinReplay(window.location.pathname))
     void cargarReplay();`. `pagar-orden.tsx` llama `Sentry.getReplay()?.stop()` al montar,
     `prepararPago` -> `<Elements stripe={cargarStripeDeCuenta(...)} options={{clientSecret}}>` con
     `<PaymentElement>`, el texto del apartado y el de debito; `confirmPayment({elements, redirect:
     'if_required', confirmParams: {return_url: <origen>/pagar/<orden>}})` y despues `sincronizar`.
     Al abrir, siempre `sincronizar` antes de `prepararPago`: el banco pudo apartar el monto y su
     aviso venir en camino. `page.tsx`: `notFound()` sin bandera; si Stripe dejo el secreto del pago
     en la direccion, `redirect` a la misma sin el; si la lectura falla, `error.tsx`; si la orden no
     es del usuario como comprador o no esta `pendiente_pago`, volver al chat.
     `next.config.ts`: en `headers()` una entrada `{ source: "/pagar/:path*", headers: [{ key:
     "Content-Security-Policy", value: "frame-ancestors 'none'" }] }`; en la CSP de reporte,
     `https://js.stripe.com` y `https://*.js.stripe.com` en `script-src`, `frame-src 'self'
     https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com` y
     `https://api.stripe.com` en `connect-src` (confirmar la lista con context7).
  4. Correr pruebas. Esperado: `# fail 0`. `pnpm build && pnpm start` en `apps/web` y `curl -sI
     http://localhost:3000/pagar/x | grep -i "^content-security-policy:"` -> `frame-ancestors
     'none'`.
  5. `git commit -m "feat(pagos): pantalla de pago con Stripe sin Replay"`.

- [x] T-24 **Panel `/admin/pagos`**

  Archivos: crear `apps/web/app/admin/pagos/{page.tsx,panel-pagos.tsx,actions.ts}`,
  `apps/web/lib/pagos/admin-esquemas.ts` y su prueba; modificar
  `apps/web/components/layout/admin-sidebar.tsx:10-12`.

  Interfaces. Usa: T-20; RPC de admin. Deja: Server Actions `habilitarVendedor`,
  `desvincularCuenta`, `resolverReclamo`, `resolverCapturaFallida`, `atenderAlerta`, todas
  `(prev, formData) => Promise<{ error?: string; ok?: true }>`.
  1. Prueba de `admin-esquemas.ts` (zod): nota de 10 a 1000; `reembolso_parcial` exige monto en
     pesos valido (`pesosACentavos`); los otros resultados lo rechazan.
  2. Correr. Esperado: falla al importar.
  3. Escribir. Cada accion: `requireAdmin()` -> `comprobarClaveDeSeguridad(user.id, clave)` ->
     `enforce(writeRateLimit, \`write:${user.id}\`)` -> zod -> `createAdminClient().rpc(...,
     { p_actor_id: user.id, ... })` -> `revalidatePath('/admin/pagos')`, igual que
     `apps/web/app/admin/users/actions.ts`; errores por `mensajePagos`. `page.tsx` con
     `requireAdminPage()` y `createAdminClient()`: vendedores del piloto con su estado, alertas
     abiertas, reclamos abiertos (con `codigo_en_chat`), ordenes `captura_fallida` y las 50 mas
     recientes, montos con `formatearCentavos`. Menu: `{ href: "/admin/pagos", label: "Pagos",
     icon: CreditCard }`.
  4. Correr. Esperado: `# fail 0`; `pnpm type-check` y `pnpm lint` limpios.
  5. `git commit -m "feat(pagos): panel de admin de pagos"`.

## FASE 4 - Cierre

- [x] T-30 **CI y prueba del contrato**

  Archivos: crear `scripts/test-pagos-contrato.ts`; modificar `.github/workflows/security.yml`.
  1. Prueba del contrato: cada `HINT = '...'` de `supabase/migrations/20261206*.sql` esta en
     `HINTS_PAGOS` y en `MENSAJES_PAGOS`, y al reves; `TRANSICIONES` de TS coincide en los 81 pares
     con `pagos_transicion_valida` cargada sola en un PGlite (cortada de la migracion `120100`);
     ningun archivo de `apps/web/components/pagos`, `apps/web/app/(marketplace)/pagar`,
     `apps/web/app/(marketplace)/vender/pagos` ni texto de aviso en las migraciones contiene una
     palabra prohibida (sin acentos ni mayusculas).
  2. Correr `pnpm exec tsx scripts/test-pagos-contrato.ts`. Esperado: `PASS` y salida 0.
  3. En `security.yml`, despues del paso de :203-207, un paso "Pago al recibir" con
     `pnpm exec tsx scripts/test-pago-al-recibir-sql.ts`, `pnpm exec tsx
     scripts/test-pagos-logica.ts`, `pnpm exec tsx scripts/test-pagos-contrato.ts` y `cd apps/web
     && node --import tsx --test "lib/pagos/*.test.ts"`, con un comentario como los vecinos. La
     prueba de `rutas-sin-replay` ya entra por el patron de "Saneo de privacidad de Sentry".
  4. `git commit -m "ci(pagos): pruebas de Pago al recibir en CI"`.

- [x] T-31 **Verificacion completa**
  1. `pnpm build`, `pnpm type-check`, `pnpm lint`: salida 0.
  2. Las cuatro pruebas del paso nuevo de CI, `pnpm exec tsx scripts/test-venta-chat-sql.ts`,
     `pnpm exec tsx scripts/test-roles-sin-atajos.ts` y todo Deno: verdes.
  3. `gitleaks git --redact -v` y `osv-scanner scan source -r .`: sin hallazgos nuevos.
  4. Revisar el diff completo contra "Global Constraints" (sin `console.log`, textos prohibidos,
     ASCII en SQL y commits).

- [x] T-32 **Revision adversarial**
  1. Skill `codex-review-loop` (regla de `CLAUDE.md`); si Codex no lee la worktree, el auditor de
     respaldo. Para dinero, permisos y RLS, un agente con `model: "fable"` sobre las migraciones
     `120000`..`120600`, las funciones `pagos-*` y `apps/web/app/admin/pagos`, con el codigo y no
     con conclusiones.
  2. Arreglar cada critico con su prueba primero; maximo 3 iteraciones.
  3. Reporte final con el formato "CODEX REVIEW COMPLETADO" de `CLAUDE.md`.

- [x] T-33 **PR en borrador**
  1. Corregir `proposal.md:40-41` (B1; solo texto) y marcar las casillas hechas de este archivo.
  2. `pnpm build`, despues `git push -u origin claude/pagos-y-envios-7bdd9a`.
  3. `gh pr create --draft --base master --title "feat(pagos): Pago al recibir (piloto, apagado)"`
     con: resumen, como se enciende, plan de pruebas, versiones fijadas (Stripe, Sentry, paquetes
     web), permisos que necesita la llave restringida, el reporte de T-32 y la lista "Falta Pedro".
     Sin detalles de huecos vivos en produccion (el repo es publico): B28 se describe como defensa,
     no como hueco.
  4. No fusionar.

## FASE 5 - Falta Pedro

Estado al 26-dic-2026. Lo marcado se comprobo en la base o en Stripe, no de memoria; lo del 23-dic, en
staging con el Stripe de prueba y en computadora.

- [ ] T-40 **Pedro**: cuenta de Stripe en modo prueba con Connect para Mexico; llave restringida
      `rk_test_` con los permisos que lista el PR; correr la puerta de sandbox (design sec. 11),
      incluida la confirmacion por escrito con Stripe de la configuracion de cuenta.
      Hecho (23-dic): la cuenta; la llave, a la que le bastan escritura en Accounts v2 (T-14), Payment
      Intents y Charges and Refunds, y lectura en Payment Disputes y Webhook Endpoints; y de la
      puerta de sandbox, el alta con panel Express, con la tarifa cobrada al vendedor y los saldos
      negativos a cargo de Stripe, apartar, cobrar, anular, devolver una parte y el total, y recibir una
      disputa del banco.
      Falta: la respuesta por escrito de Stripe; ver que puede hacer el vendedor desde su panel
      (capturar, cancelar, devolver, contestar una disputa), que es la decision pendiente de design
      sec. 11; ver una disputa que cierra; y 3D Secure en telefonos (T-44).
- [x] T-41 **Pedro**: webhook de Connect a `.../functions/v1/pagos-webhook` con los 8 eventos de
      T-11; su `whsec_` como `STRIPE_WEBHOOK_SECRET`.
      Hecho en staging (23-dic): el destino esta activo con sus 8 eventos, y los avisos llegaron
      firmados y se procesaron sin error. El de produccion es otro y va en T-47.
      Desde el 28-dic son **9**: falta agregar `refund.failed` al destino de staging, despues de aplicar
      `20261231003000` y de desplegar `pagos-webhook`, `pagos-trabajador` y `pagos-reserva`. La lista completa es
      `EVENTOS_STRIPE`, en `supabase/functions/_shared/pagos/eventos.ts`.
- [x] T-42 **Pedro**: secretos de las funciones en staging (`PAGOS_HABILITADO=false`,
      `PAGOS_PROVEEDOR=stripe`, `PAGOS_MODO=prueba`, `PAGOS_SITIO_URL`, las tres de Stripe,
      `PAGOS_TRABAJADOR_SECRET` de 32 bytes o mas, `SENTRY_DSN`) y en Vault
      `pagos_trabajador_url` y `pagos_trabajador_secret` (el mismo valor).
      Hecho en staging, y usados el 23-dic por las funciones y por el trabajador. Sin `SENTRY_DSN`
      (opcional: sin el, las alertas quedan en `/admin/pagos` y en el registro).
- [x] T-43 **Pedro**: staging por el SQL Editor: `scripts/staging/ensayar-pago-al-recibir.sql`
      (termina en ROLLBACK); despues las migraciones `120000`..`120500` en orden, `node
      scripts/gen-types.mjs`, la prueba de concurrencia y al final `120600`.
      Aplicadas todas las de pagos hasta `20261222140000`; en la prueba de concurrencia la segunda
      sesion espero a la primera y no quedo nada escrito.
- [ ] T-44 **Pedro**: desplegar en staging las seis `pagos-*` y `delete-account`; recorrido completo
      con tarjetas de prueba de Stripe, incluido 3DS en Android e iOS (dispositivo), y la revision
      visual pendiente de la FASE 3 a 375x812 y 1280x800.
      Hecho: las seis `pagos-*` en staging; la revision visual del chat, `/pagar/[orden]` y
      `/vender/pagos` en los dos tamanos; y el recorrido en computadora (23-dic): alta, apartado,
      codigo, cobro, reclamo, devolucion en partes y total, cancelacion, tarjeta rechazada, 3D Secure
      aprobado y fallido, y disputa del banco. Falta: 3D Secure en Android e iOS, `/admin/pagos` en
      pantalla, `delete-account` en staging y un pago que venza solo. Desde entonces cambiaron
      `_shared/pagos/eventos.ts`, la respuesta a un reclamo (`20261227000900`) y lo que contestan
      `pagos-entrega` y `pagos-alta-vendedor` con los cobros en pausa: staging se pone al dia con las tres
      antes de repetir el recorrido. Falta tambien la comparacion de cada dia
      (`20261231000900` y `pagos-trabajador`): apagar un rato el destino del webhook, devolver una parte
      desde el panel del vendedor y ver que al dia siguiente la orden queda en revision. Y devolver una
      compra hecha con la tarjeta de prueba cuya devolucion falla despues (docs.stripe.com/testing,
      seccion de reembolsos): al llegar `refund.failed`, la orden tiene que volver a revision con la alerta
      `reembolso_fallido`. Con el destino apagado, al dia siguiente tiene que salir `otro_devuelto`.
- [ ] T-45 **Pedro**: Terminos, aviso de privacidad y asesoria legal y fiscal; visto bueno de
      Alejandro al flujo y a los textos.
- [x] T-46 **Pedro**: `confirm_sale` y `cancel_sale` retiradas en produccion (PR
      `fix/retirar-confirm-sale-20261206`) antes de encender.
- [ ] T-47 **Pedro**: produccion: lo mismo que T-42..T-44 con llaves `rk_live_`/`pk_live_` y
      `PAGOS_MODO=produccion`; el destino del webhook con los 9 eventos de `EVENTOS_STRIPE`; `NEXT_PUBLIC_PAGOS_HABILITADO=true` en Vercel; `PAGOS_HABILITADO=true`;
      habilitar 3 a 5 vendedores desde `/admin/pagos`; regla de alerta en Sentry para
      `pagos.alerta`.
- [ ] T-48 **Pedro**: revisar `/admin/pagos` cada dia del piloto (alertas, reclamos, capturas
      fallidas).
