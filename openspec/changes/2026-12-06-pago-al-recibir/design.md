# Design — Pago al recibir

> Change `2026-12-06-pago-al-recibir`. Fuentes: arquitectura y revision de seguridad
> adversarial del 6-dic-2026 (agentes con Fable 5.2, notas privadas de la sesion), mas el
> codigo de `master` `df021126`. Los hallazgos de esa revision se citan como C1..C7
> (criticos) e I1..I12 (importantes). No es asesoria legal ni fiscal.

## 1. Decision y alternativas

| | A. Apartar en la tarjeta y cobrar al entregar (**elegida**) | B. Cobrar al pagar y bloquear el saldo del vendedor | C. Reparto de comision sin retener |
|---|---|---|---|
| Donde esta el dinero mientras se cumple | Apartado en la tarjeta del comprador; nadie lo cobro | Saldo del vendedor en el proveedor, bloqueado hasta 90 dias | Cuenta del vendedor, disponible cuando el quiera |
| Retiene hasta que ambos cumplen | Si, hasta 4 dias | Si, semanas | No |
| Si la venta se cae | Se anula, cuesta cero | Reembolso; el vendedor pierde la tarifa | Igual que B, si aun hay saldo |
| Reglas CNBV-Banxico 2027 | Compatible: no hay nada cobrado que liquidar | En riesgo: retener toda venta tendria que caber en "controversias" | Compatible |
| Lo que pierde | Servicios agendados a mas de 4 dias; tras cobrar, la proteccion es mediacion | Riesgo regulatorio; exige RFC (fuera casi todos) | La promesa central |

B pierde porque apuesta el producto a una interpretacion no confirmada de una regla que
entra en vigor en 10 meses. C pierde porque no protege a nadie. A tiene un limite honesto:
la proteccion fuerte es **antes** de cobrar; despues, VICINO media y ordena reembolsos
contra el saldo del vendedor, y si este ya retiro queda el contracargo del banco. Por eso
el nombre es **"Pago al recibir"** y el texto dice "Tu banco aparta el monto; se cobra
cuando das tu codigo" (I6), nunca "garantia", "escrow" ni "deposito en garantia".

## 2. Donde corre cada pieza

El codigo que mueve dinero vive en Supabase Edge Functions, como `delete-account`, por minimo
privilegio: las llaves de Stripe y las llamadas al proveedor solo existen ahi. No es porque
Vercel no tenga la llave de servicio: `master` aun llama `createAdminClient()` en
`apps/web/app/admin/users/actions.ts`, `apps/web/app/(auth)/actions.ts` y
`apps/web/app/api/cron/*`, y el change que buscaba sacarla de Vercel se archivo sin completar
(`openspec/changes/archive/2026-07-09-eradicate-vercel-service-role-key/`). `/admin/pagos`
usa ese cliente solo para las RPC de admin, como el panel de roles (seccion 6).

```
Next.js (Vercel)                 Supabase Edge Functions (Deno)          Proveedor (Stripe)
pantallas + Stripe.js  ──JWT──▶  pagos-alta-vendedor  ──service role──▶  cuentas, enlaces de alta
                       ──JWT──▶  pagos-reserva        ──▶ RPC + API ──▶  PaymentIntent manual
                       ──JWT──▶  pagos-entrega        ──▶ RPC + API ──▶  capture
                       ──JWT──▶  pagos-cancelar       ──▶ RPC + API ──▶  cancel
Stripe (Connect) ─firma HMAC──▶  pagos-webhook        ──▶ buzon + RPC
pg_cron + pg_net ─secreto─────▶  pagos-trabajador     ──▶ reintentos, vencimientos, purga
```

- El navegador llama a las funciones con `supabase.functions.invoke` (lleva la sesion). Las
  funciones con usuario usan `verify_jwt = true` y, dentro, un cliente con el JWT del
  usuario para los RPC de cliente (asi `auth.uid()` es quien llama) y un cliente de servicio
  solo para los RPC de servicio.
- `pagos-webhook` y `pagos-trabajador` llevan `verify_jwt = false` en `supabase/config.toml`
  (mismo patron y comentario que `expire-confirmations`): el webhook se autentica con la
  firma de Stripe y el trabajador con su propio secreto (`PAGOS_TRABAJADOR_SECRET`, distinto
  de `CRON_SECRET`, I9), guardado en Vault para pg_net. La URL del trabajador tambien sale de
  Vault (`pagos_trabajador_url`): los cron de hoy llevan escrita la URL de produccion
  (20260826061500:55) (decidido por recomendacion).
- Interruptor (decidido por recomendacion): si `PAGOS_HABILITADO !== 'true'`, contestan 503
  `pagos_apagados` sin tocar nada `pagos-alta-vendedor` y las acciones `crear` y `pagar` de
  `pagos-reserva`. Entregar, cancelar, sincronizar, el webhook y el trabajador siguen, para que
  las ordenes vivas terminen. Las pantallas esconden solo las entradas (alta, boton y
  `/pagar`) con `NEXT_PUBLIC_PAGOS_HABILITADO` y, ademas, con la lista del piloto en la base.

## 3. Flujo de punta a punta (piloto: entrega en persona)

1. **Piloto.** Un admin habilita al vendedor: `pagos_habilitar_vendedor_piloto(user, true)`.
2. **Alta del vendedor.** "Activar Pago al recibir" → `pagos-alta-vendedor`. Si el vendedor
   no tiene cuenta, la funcion la **crea la plataforma** en Stripe (sin `code` que
   inyectar, C4), la guarda con `pagos_registrar_cuenta` y devuelve un Account Link alojado
   por Stripe (KYC y RFC en paginas de Stripe). Al volver, la pantalla pide `accion:
   'estado'` y la funcion lee la cuenta en Stripe; nunca toma el id de la URL. `account.updated`
   tambien actualiza el estado.
3. **Venta acordada.** Como hoy: solicitud de compra en el chat y el vendedor acepta; la
   venta queda en `pending_confirmation`. Es elegible solo si el vendedor ya confirmo y el
   comprador aun no (`seller_confirmed AND NOT buyer_confirmed`): una venta que inicio el
   comprador nace confirmada por el y no es elegible. El chat pregunta
   `pagos_puede_ofrecer(venta)`, que solo devuelve un booleano, para mostrar el boton
   (decidido por recomendacion). Ojo con el nombre: `get_chat_operations` llama `accepted` a
   esa misma venta cuando nacio de "Quiero comprarlo", asi que la pantalla pregunta por
   `accepted` y por `pending_confirmation` (22-dic: con una sola, el boton no salia en la
   compra normal).
4. **Pagar al recibir.** En lugar de "Confirmar venta", el comprador elige "Pagar al
   recibir" → `pagos-reserva` → RPC `crear_orden_protegida(venta)` con su JWT: valida
   elegibilidad y topes, cambia la venta a `modo_cobro = 'protegido'` y crea la orden en
   `pendiente_pago`. Despues la funcion crea **un solo** PaymentIntent por orden (C5) y
   devuelve `client_secret`, llave publicable y cuenta conectada. La pantalla `/pagar/[orden]`
   monta el Payment Element (3D Secure dentro de la misma pagina).
5. **Apartado.** Stripe autoriza (`requires_capture`). El webhook o la propia pantalla
   (`accion: 'sincronizar'`) hacen que la funcion **vuelva a leer** el PaymentIntent en Stripe
   y aplique `reserva.autorizada` solo si el monto coincide y 3D Secure salio bien (I1); si
   no, la orden pasa a `cancelada` en el acto, se anula la autorizacion y cuenta un intento
   fallido del comprador (decidido por recomendacion). La orden pasa a `autorizada`; ambos
   ven en el chat el aviso `pago_apartado` (decidido por recomendacion: `message_type` nuevo
   que solo escribe el RPC, con autor el comprador; `pago_cobrado` al cobrar, con autor el
   vendedor; uno por venta y tipo). Si las partes se bloquearon no hay mensaje, y un aviso que
   falla no frena el pago: nadie lo reintenta y queda la alerta `aviso_fallido` (decidido por
   recomendacion, 21-dic). Con el monto ya apartado, tambien avisan la cancelacion, el plazo
   vencido, el reclamo, la revision y su resultado (`20261223220000`): quien no abria el chat no
   se enteraba. La respuesta del vendedor a un reclamo tambien avisa (`20261227000900`). El push y
   el no leido de un mensaje son de quien no es su autor, asi que el autor es la parte que ya lo
   sabe. Lo que no hizo ninguna de las dos (el plazo, un admin, el banco) le llega por el chat a
   quien mas le sirve. Desde `20261231000300`, a quien no le suena ese mensaje le llega
   `aviso_de_pago` a la campana y al telefono, salvo que el cambio lo haya hecho esa misma persona;
   sin mensaje (se bloquearon, no hay chat o fallo) les llega a las dos, y nadie recibe dos avisos
   por lo mismo (decidido por recomendacion, 26-dic). Una orden que nunca se pago no avisa (decidido
   por recomendacion, 22-dic).
6. **Encuentro.** El comprador toca "Ya estoy con el vendedor" → `revelar_codigo_entrega`:
   genera un codigo nuevo de 6 digitos, valido 60 minutos, y lo muestra con el aviso
   "Nunca lo envies por mensaje. Quien te lo pida por chat te quiere estafar" (C2).
7. **Cobro.** El vendedor teclea el codigo → `pagos-entrega` → `validar_codigo_entrega` (JWT
   del vendedor) pasa la orden a `captura_pendiente` y crea la operacion `capturar`; en la
   **misma peticion** la funcion captura en Stripe con la clave de idempotencia de esa
   operacion (C3) y registra el resultado. La pantalla del vendedor dice "No entregues
   hasta ver Cobrado" y solo muestra "Cobrado" con la respuesta del proveedor.
8. **Venta completa.** `cobrada` marca `buyer_confirmed` por sistema; el disparador de
   siempre completa la venta, da puntos y abre resenas.
9. **Sin entrega.** A las 72 h de autorizada sin codigo verificado, `vencer_ordenes` la
   cancela y el trabajador anula la autorizacion. Nadie paga nada.

## 4. Maquina de estados

`ordenes_pago.estado` es `text` con `CHECK` (no enum: la Fase 2 agrega estados de envio).

| Estado | Entra cuando | Sale a |
|---|---|---|
| `pendiente_pago` | `crear_orden_protegida` | `autorizada`, `expirada`, `cancelada` |
| `autorizada` | `reserva.autorizada` aplicada (monto y 3DS correctos) | `captura_pendiente`, `cancelada`, `en_disputa` |
| `captura_pendiente` | codigo valido | `cobrada`, `captura_fallida` |
| `captura_fallida` | el proveedor rechaza la captura de forma definitiva | `captura_pendiente` (reintento admin), `cancelada` (admin), `en_disputa` (reclamo del comprador; decidido por recomendacion) |
| `cobrada` | el proveedor confirma la captura | `en_disputa`, `reembolsada` |
| `en_disputa` | reclamo, contracargo, evento fuera de banda o una devolucion que el banco rechazo despues | `cobrada`, `captura_pendiente`, `cancelada`, `reembolsada` |
| `reembolsada` | se devolvio todo | `en_disputa`, solo si el banco rechaza la devolucion |
| `cancelada`, `expirada` | terminales | — |

Plazos (columnas de la orden, calculadas en SQL):

- `pagar_antes_de`: creacion + 12 h (`general`) o + 30 min (`comida`). Vence → `expirada`; antes,
  el trabajador vuelve a leer el pago de las que ya tienen uno (seccion 8).
- `entregar_antes_de`: autorizacion + 72 h. Vence sin codigo verificado → `cancelada`.
- `vence_autorizacion_at`: `least(autorizacion + 96 h, capture_before - 6 h)`.
- `reclamo_hasta`: cobro + 2 h (`comida`) o + 24 h (`general`). Ya no existe "comida sin
  reclamo" (I6).
- `captura_pendiente` con mas de 10 minutos: alerta; el trabajador consulta y reintenta.
  `vencer_ordenes` **nunca** anula una orden con codigo verificado: la escala (C3).

Efecto en la venta, solo si sigue `pending_confirmation`: `cobrada` -> `completed`;
`cancelada` -> `cancelled`; `expirada` -> `expired`. Un reembolso o un contracargo perdido
despues de `cobrada` no cambia la venta: sigue `completed` con puntos, contadores y resenas,
y la orden registra `reembolsada` o el monto parcial; revertir la reputacion queda para la
Fase 2 (c1, decidido por recomendacion). Lo que se devolvio lo dicen las pantallas
(`lib/pagos/reembolsos.ts`): entera, no cuenta en "Mes Actual" ni en "Ventas totales" de Mi tienda
ni en las completadas del historial, y las listas dicen "Reembolsada" (en el historial del chat va
con las cerradas); en parte, suma lo que quedo y las listas dicen cuanto se devolvio. El "N ventas"
publico es el contador del perfil y la sigue contando: bajarlo es parte de la Fase 2. Si las ordenes
no se pueden leer, no se afirma un total que podria ser falso, y el chat las vuelve a pedir solo;
con los pagos apagados no se leen (decidido por recomendacion, 26-dic).
Toda transicion: RPC `SECURITY DEFINER`, `SELECT ... FOR UPDATE`
sobre la orden, comparacion del estado esperado y una fila en `ordenes_historial`. Orden de
bloqueo: venta → orden (igual que el resto del repo: chat → venta → producto → orden).

## 5. Modelo de datos

Montos siempre en **centavos enteros** (`int`). `precio_acordado` (MXN) se convierte una
vez, en `crear_orden_protegida`.

| Tabla | Que guarda | Quien la ve |
|---|---|---|
| `pagos_cuentas_vendedor` | `user_id` (unico, FK con `ON DELETE SET NULL`), `proveedor`, `cuenta_externa_id` (nula hasta el alta y unica cuando existe, para habilitar el piloto antes de la cuenta; decidido por recomendacion), `estado` (`pendiente`, `activa`, `restringida`, `suspendida`, `desconectada`), `puede_cobrar`, `habilitado_piloto`, `ventas_protegidas_ok`, fechas | El vendedor su fila (sin escribir); admin todas |
| `ordenes_pago` | venta (unica, nula, FK con `ON DELETE SET NULL`), comprador, vendedor y chat (copias sin FK, para RLS y para que la orden sobreviva a una baja), proveedor, cuenta y pago externos, estado, `clase_plazo`, `tipo_entrega` (`pickup`: el repo no tiene `persona`; decidido por recomendacion), montos (`monto_producto`, `monto_envio`=0, `comision_vicino`=0, `monto_autorizado`, `monto_capturado`, `monto_reembolsado`), plazos, `intentos_pago_fallidos`, `terminos_version`, cuando se comparo con el proveedor (`comparada_at` y `comparacion_tomada_at`, `20261231000900`) | Comprador, vendedor y admin, **sin** las columnas del proveedor ni las de la comparacion (GRANT por columna) |
| `ordenes_codigo_entrega` | HMAC del codigo vigente, `vence_at`, intentos, `bloqueado_hasta`, `congelado`, revelaciones, `verificado_at` | Nadie del cliente |
| `ordenes_historial` | bitacora solo de insercion: `de`, `a`, `evento`, actor (sin FK), `datos` (sin texto del usuario) | Partes y admin (sin `datos` ni actor) |
| `pagos_operaciones` | lo que VICINO pide al proveedor: `id` (= clave de idempotencia), `tipo`, `monto`, `estado` (`pendiente`, `ok`, `fallo`), intentos, siguiente intento, respuesta minima | Nadie del cliente |
| `pagos_eventos` | buzon de webhooks: proveedor, id externo (unico), tipo, cuenta, objeto, `livemode`, procesado, intentos, error | Nadie del cliente |
| `ordenes_reclamos` | reclamos de la orden: motivo, descripcion, rutas de evidencia (bucket privado), marca `codigo_en_chat`, respuesta, plazos, resultado, monto de reembolso, admin y nota | Partes (sin la marca, el admin ni la nota) y admin; escritura por RPC |
| `pagos_contracargos` | contracargos del proveedor: id externo (unico), monto, motivo, estado, fecha limite | Admin |
| `pagos_categorias` | `slug`, `permitida`, `clase_plazo`; semilla con los slugs de producto, `comida` para `comida`, `postres` y `alimentos-mayoreo`, `vehiculos` no permitida; Pedro la edita en el SQL Editor (decidido por recomendacion) | Nadie del cliente |
| `pagos_alertas` | alertas para `/admin/pagos` (tipo, orden o cuenta, detalle sin datos personales, atendida); sin duplicados abiertos (decidido por recomendacion) | Admin |
| `pagos_latido` | una fila con el ultimo latido del trabajador | Nadie del cliente |
| `sale_confirmations.modo_cobro` | `directo` (default) o `protegido`; inmutable una vez `protegido` | Partes, con `GRANT SELECT (modo_cobro)` (el SELECT de la venta va por columna, 20260925010000:275); sin UPDATE de cliente |

Restricciones (C5): `monto_capturado <= monto_autorizado`; `monto_reembolsado <=
coalesce(monto_capturado, 0)`; indice unico parcial "una captura `ok` por orden"; indice unico
parcial "una operacion `pendiente` por tipo y orden"; `unique (proveedor, pago_externo_id)`.

RLS activo en todas. Sin INSERT/UPDATE/DELETE para `authenticated` ni `anon` (`REVOKE ALL`;
todo por RPC). `ordenes_historial` con disparador que impide UPDATE y DELETE. `ordenes_pago`
**fuera** de la publicacion de Realtime. Si alguna columna nueva de `products_services`
hiciera falta, lleva su `GRANT` por columna en la misma migracion (regla de `CLAUDE.md`).

Retencion (c2, decidido por recomendacion): la orden, su bitacora, sus reclamos y sus
contracargos se conservan 5 anios, como `audit_log`; tras una baja quedan anonimos (copias de
usuario y chat en NULL, textos de reclamos borrados). La purga a los 5 anios no entra aqui.

### Cambios minimos a lo existente (decidido por recomendacion)

| Pieza | Cambio |
|---|---|
| `confirmar_venta` (20260925010000:164) y guard del UPDATE de cliente (:224-256) | **No se reescriben.** Un disparador nuevo, `pagos_guardia_venta_protegida`, rechaza confirmar o completar una venta `protegido` (`usa_codigo_entrega`), cancelarla o vencerla con orden viva (`usa_cancelar_orden`, I10) y cambiar `modo_cobro` salvo de `directo` a `protegido` (`modo_cobro_inmutable`), excepto dentro del camino de pagos (bandera de transaccion `vicino.pagos_sistema`). Asi cubre tambien `confirm_sale` y `cancel_sale`, que existen en la base fuera del repo (las retira el PR 138). El cliente no tiene UPDATE sobre `modo_cobro`. |
| `expire_stale_confirmations` (20260320000007:96) | No toca una venta `protegido` con orden viva: la orden tiene sus propios plazos. Si la orden termino sin cobrarse, la venta vence como las demas (decidido por recomendacion, 21-dic). |
| `delete_user_data` (20260912230000:2064) | Rechaza la baja con una orden viva o terminada hace menos de 120 dias (C6, `cuenta_con_ordenes`); pasado ese plazo la baja sigue y la orden queda anonima (c2). Las ventas no se conservan. |
| `sale_confirmations` | `BEFORE DELETE` que rechaza borrar una venta con orden viva (`venta_con_orden_viva`): borrar un producto borra sus ventas en cascada (20260505000001:86-88). |
| `messages` | `message_type` `pago_apartado` y `pago_cobrado`, solo por RPC, con indice unico por venta y tipo; diez mas que pueden repetirse: `pago_cancelado_comprador`, `pago_cancelado_vendedor`, `pago_vencido`, `pago_cancelado`, `pago_reclamo`, `pago_reclamo_respondido`, `pago_contracargo_abierto`, `pago_contracargo`, `pago_en_revision` y `pago_resuelto`; y el filtro del codigo (seccion 9). |
| `notifications` | Tipos nuevos `aviso_de_pago` (abre el chat de la venta) y `alerta_de_pago` (a cada admin, una por alerta; abre `/admin/pagos`). Solo los escribe `pagos_avisar_a`, que tambien hace sonar el telefono con el interruptor de ventas (`20261231000300`, `20261231000500`). |
| `ruta_de_chat_referenciada` | Cuenta tambien las fotos de los reclamos (`20261231000500`). |

`expire_stale_confirmations` y `delete_user_data` se reescriben a partir de su **ultima**
version en `supabase/migrations/` (PASO 0, leccion 3).

## 6. RPC

Todas `SECURITY DEFINER`, `SET search_path = ''` (nombres calificados), `REVOKE ALL FROM
PUBLIC, anon`. Errores con `SQLSTATE` propios (`PT4xx`) y `HINT` en snake_case que la
pantalla traduce; nunca el texto de Postgres al usuario.

**Cliente (`authenticated`):**

- `crear_orden_protegida(p_sale_id)` — solo el comprador; venta `pending_confirmation` con
  `seller_confirmed` y sin `buyer_confirmed`, vendedor del piloto con cuenta `activa` y
  `puede_cobrar`, entrega en persona (`tipo_entrega` NULL o `pickup`), producto de una
  categoria permitida en `pagos_categorias`, monto entre $10 y el tope; topes con
  `pg_advisory_xact_lock` por vendedor y por comprador (I5), sobre 7 dias moviles y ordenes que
  no esten `cancelada` ni `expirada`; los fallos de autorizacion del comprador se cuentan
  aparte, en 24 h moviles (decidido por recomendacion). Idempotente: si la orden ya existe, la
  devuelve.
- `pagos_puede_ofrecer(p_sale_id)` - booleano para el chat: la venta pasaria los chequeos de
  `crear_orden_protegida` salvo los topes (decidido por recomendacion).
- `revelar_codigo_entrega(p_orden_id)` — solo el comprador, orden `autorizada`; maximo 10
  revelaciones; genera, guarda el HMAC y devuelve `(codigo, vence_at)`. Una revelacion nueva
  reemplaza el codigo, quita `congelado`, reinicia los intentos de ese codigo y deja
  `bloqueado_hasta` como estaba (decidido por recomendacion: asi lo pide la spec). Cada
  revelacion va a la bitacora (I2).
- `validar_codigo_entrega(p_orden_id, p_codigo)` — solo el vendedor de la orden, con la
  misma cuenta que la orden (C4) y sin suspension. 5 fallos bloquean 15 minutos; 10 fallos
  congelan el codigo hasta otra revelacion; 20 fallos en 30 dias suspenden el cobro del
  vendedor, contando hasta 5 por comprador (Pedro, 14-dic-2026: un solo comprador no puede
  dejarlo sin cobros) y solo los posteriores a su ultima reactivacion. Exito: `verificado_at`,
  orden a `captura_pendiente`, operacion `capturar`; devuelve solo el id de la operacion. Un
  codigo incorrecto devuelve `{ok: false, ...}` en vez de lanzar, para que el rollback no
  deshaga el contador de intentos.
- `cancelar_orden(p_orden_id, p_motivo)` — comprador o vendedor mientras no haya codigo
  verificado; crea la operacion `anular` si ya hay pago externo.
- `abrir_reclamo_orden(p_orden_id, p_motivo, p_descripcion, p_evidencia)` — solo el
  comprador; en `autorizada`, `captura_fallida` o `cobrada` (hasta `reclamo_hasta`), nunca en
  `pendiente_pago` ni `captura_pendiente`; un reclamo abierto por orden; evidencia solo rutas
  del bucket privado (C7.4). La orden pasa a `en_disputa`, lo que congela el cobro si aun no
  se cobro (decidido por recomendacion).
- `responder_reclamo_orden(p_reclamo_id, p_respuesta)` — solo el vendedor, dentro de plazo. El
  comprador recibe el aviso `pago_reclamo_respondido` en el chat.

**Admin** (rol de admin del repo, nunca parte de la venta, nota obligatoria, `audit_log`):
`pagos_habilitar_vendedor_piloto`, `resolver_reclamo_orden` (anular, capturar con codigo
verificado, reembolso total o parcial, sin efecto), `pagos_desvincular_cuenta` (C4: volver a
vincular exige admin; no levanta una suspension), `pagos_reactivar_cuenta` (la unica salida de una
suspension), `pagos_resolver_captura_fallida`, `pagos_atender_alerta`, `pagos_pausar_todos` y
`pagos_reanudar_todos` (la pausa general, seccion 13). Decidido por
recomendacion: solo `service_role` las ejecuta, con `p_actor_id` explicito; las llaman Server
Actions de `/admin/pagos` que piden la clave del panel (patron de 20261118120000 y
20261118130000). Admin es una fila en `user_roles` con `role = 'admin'`, porque `has_role`
falla por el canal de servicio. Todo efecto de dinero es una operacion que ejecuta el
trabajador. Ninguna resolucion contradice al proveedor (decidido por recomendacion, 21-dic): espera
a que cierre el contracargo y a que termine la operacion en curso, y si la orden ya termino por otro
camino solo cierra el reclamo con lo que ya paso.

**Servicio (`service_role`):** `pagos_registrar_cuenta`, `pagos_actualizar_cuenta`,
`pagos_iniciar_reserva` (antes `pagos_iniciar_operacion`), `pagos_registrar_reserva`,
`aplicar_evento_pago`, `registrar_resultado_operacion`, `pagos_tomar_operaciones` (`FOR UPDATE
SKIP LOCKED`), `vencer_ordenes`, `pagos_tomar_comparaciones` y `pagos_anotar_comparacion` (la
comparacion de cada dia, seccion 8), mas las de lectura, buzon, latido y purga. La lista completa,
con firmas y hints, esta en el contrato de `tasks.md`.

`aplicar_evento_pago` es el unico camino de los hechos del proveedor a la orden. Recibe un
evento **normalizado** (`reserva.autorizada`, `reserva.fallida`, `pago.capturado`,
`pago.anulado`, `reembolso.creado`, `reembolso.fallido`, `contracargo.abierto`, `contracargo.cerrado`,
`cuenta.actualizada`) y la orden se busca por `pago_externo_id` **y** cuenta. Un capturado,
anulado o reembolso que no nace de una operacion de VICINO es **fuera de banda** (C1.3):
orden a `en_disputa`, vendedor `suspendida`, alerta y, si no habia codigo verificado, operacion
de reembolso por lo que falte devolver. El estado del pago releido manda sobre el tipo del evento. Una
anulacion por vencimiento de la autorizacion (`cancellation_reason = 'automatic'`) no es fuera
de banda: la orden pasa a `cancelada` sin suspender a nadie, con alerta si habia codigo
verificado (decidido por recomendacion).

Cada fila del buzon se aplica **una sola vez**: viaja su id (`eventoId`) y la base la bloquea,
la aplica y la marca procesada en la misma transaccion. Una relectura (`sincronizar`) no trae id
y por eso solo cuenta lo que la orden aun no tiene anotado: una captura, una anulacion o un
reembolso que ya estan no vuelven a contar como fuera de banda. Con un reclamo o un contracargo
abierto, la orden no vuelve de `en_disputa` a `cobrada` (decidido por recomendacion, 21-dic). Un
contracargo que llega antes de anotar la captura da el mismo resultado que si llegara despues: abierto,
la orden queda `en_disputa`; perdido, su monto se anota con la captura.
`monto_reembolsado` incluye lo perdido en contracargos y la cifra del proveedor no: antes de
compararlas, se le suma. Un reembolso pendiente pide al proveedor a lo mas lo que falta por devolver, y
con eso queda hecho: el vendedor o el banco pudieron devolver una parte despues de pedirlo.
`pagos_operaciones.monto` termina con lo que de verdad salio, y `respuesta.monto_pedido` guarda lo que se
habia pedido si fue mas. Cuando una disputa ya regreso todo, la devolucion que esperaba se cierra en 0, sin
pedirla (`20261231003000`).

El banco puede rechazar una devolucion dias despues de aceptarla (`refund.failed` -> `reembolso.fallido`,
`20261231003000`, decidido por recomendacion, 28-dic). Entonces baja `monto_reembolsado`, la orden vuelve a
`en_disputa` y se abre `reembolso_fallido`, una vez: un admin la devuelve otra vez o la cierra con «Sin
efecto» cuando el dinero regreso de otra forma. Ningun otro aviso ni relectura baja lo devuelto: pueden ser de
antes. Si el aviso se pierde, la comparacion de cada dia abre `otro_devuelto`. Lo devuelto se lee sumando los
reembolsos del cargo que no fallaron ni se cancelaron; con mas de los que Stripe da en una lectura, vale
`amount_refunded`. Si una disputa ya regreso todo, el rechazo no cambia la orden ni avisa.

## 7. Proveedor

```ts
interface ProveedorPagos {
  id: 'stripe' | 'falso';
  crearCuentaVendedor(i: { userId: string; email?: string }): Promise<{ cuentaId: string }>;
  enlaceAlta(i: { cuentaId: string; volverA: string; reintentarEn: string }): Promise<{ url: string }>;
  estadoCuenta(cuentaId: string): Promise<{ estado: EstadoCuenta; puedeCobrar: boolean }>;
  crearReserva(i: { ordenId: string; cuentaId: string; monto: number; clave: string }): Promise<{ pagoId: string; clientSecret: string }>;
  capturar(i: { pagoId: string; cuentaId: string; monto: number; clave: string }): Promise<ResultadoOperacion>;
  anular(i: { pagoId: string; cuentaId: string; clave: string }): Promise<ResultadoOperacion>;
  reembolsar(i: { pagoId: string; cuentaId: string; monto: number; clave: string }): Promise<ResultadoOperacion>;
  consultarPago(i: { pagoId: string; cuentaId: string }): Promise<PagoNormalizado>;
  consultarContracargo(i: { contracargoId: string; cuentaId: string }): Promise<ContracargoNormalizado>;
  listarContracargos(i: { pagoId: string; cuentaId: string }): Promise<ContracargoNormalizado[]>;
  verificarWebhook(cuerpo: string, cabeceras: Headers): Promise<EventoProveedor>; // lanza si la firma falla
}
```

`consultarContracargo` relee el contracargo antes de aplicarlo, como `consultarPago` con el
pago. `listarContracargos` trae todas las disputas de un pago, que `consultarPago` no incluye, para la
comparacion de cada dia (seccion 8): del mas viejo al mas nuevo, y lanza si la lista llega incompleta o
trae la de otro pago. Las firmas exactas de cada metodo estan en el contrato de `tasks.md` (por ejemplo,
`crearReserva` lleva la comision y `verificarWebhook` recibe la cabecera `Stripe-Signature`).

`ResultadoOperacion` distingue `ok`, `rechazo` (definitivo) y `desconocido` (red, 5xx,
tiempo agotado): con `desconocido` la operacion queda `pendiente` y el trabajador **consulta
antes de reintentar** (C5.3), cada vez mas tarde (hasta 30 min); lo mismo si el pago releido no
refleja un `ok`. La clave de idempotencia es el `id` de la fila de
`pagos_operaciones`, estable entre reintentos (C5.2). Las claves de Stripe caducan a las
24 h: una operacion con mas de 20 h solo se reintenta despues de `consultarPago`.

**Adaptador Stripe** (`npm:stripe` con version fijada; Deno con
`Stripe.createSubtleCryptoProvider()` y `constructEventAsync`):

- Cuenta: `v2.core.accounts.create` con `dashboard: 'express'`, `fees_collector: 'stripe'` (la
  tarifa la paga el vendedor), `losses_collector: 'stripe'`, pais `MX` y la configuracion
  `merchant` con `card_payments`. Es la combinacion de C1; Stripe la anuncio para cuentas Express
  el 18-nov-2026 y sus paginas se contradicen: **se confirma en sandbox y por escrito antes del
  piloto** (seccion 11). Queda en una constante unica. Hasta el 22-dic-2026 era `accounts.create`
  (v1) con `controller`, pero Stripe la rechaza con 400 en una plataforma nueva. No se pide
  `transfers`: solo hace falta para recibir transferencias de la plataforma, y aqui no hay.
- Enlace de alta: `v2.core.accountLinks.create`; dura unos minutos y sirve una vez. El estado se
  sigue leyendo con `accounts.retrieve` (v1), que acepta las cuentas v2 y trae `charges_enabled`.
- Cada llamada que falla deja una linea en el registro de la funcion (`pagos.proveedor`:
  operacion, tipo, HTTP, codigo, parametro e id de la peticion), nunca el texto del error.
- Reserva: `paymentIntents.create` en la cuenta conectada (`stripeAccount`), `currency:
  'mxn'`, `capture_method: 'manual'`, `payment_method_types: ['card']`,
  `payment_method_options.card.request_three_d_secure: 'any'`, `metadata.orden_id` (solo
  informativo: nunca se asocia por metadata, I4).
- Captura, anulacion y reembolso con `idempotencyKey` = id de la operacion.
- `consultarPago` expande `latest_charge` para leer `amount_capturable`, `capture_before` y
  `payment_method_details.card.three_d_secure.result`. Se acepta `authenticated` o
  `attempt_acknowledged`; cualquier otro resultado anula (I1).
- Webhook de **Connect** (eventos de cuentas conectadas): se valida `event.account` contra la
  cuenta de la orden y `livemode` contra `PAGOS_MODO` (I4).
- Llave **restringida** de Stripe, nunca la secreta completa (I11).

**Proveedor falso** (`falso`): mismo contrato, en memoria, con fallos programables
(rechazo, desconocido, retraso, evento repetido o fuera de orden). Lo usan las pruebas.

## 8. Webhooks, trabajador y conciliacion

- `pagos-webhook`: cuerpo crudo → firma → inserta en `pagos_eventos` con `ON CONFLICT DO
  NOTHING` y **solo** campos minimos (id, tipo, cuenta, id del objeto, `livemode`), nunca el
  objeto con correo, nombre o tarjeta (I4) → responde 200 → procesa con
  `EdgeRuntime.waitUntil`: vuelve a leer el objeto en Stripe, normaliza y llama a
  `aplicar_evento_pago`. Si la orden aun no existe, el evento queda sin procesar para el
  trabajador (no se descarta).
- `pagos-trabajador` (cada minuto): eventos pendientes con espera creciente, relectura de los
  pagos por vencer (`pagos_por_vencer`), `vencer_ordenes()`, operaciones `pendiente` (consulta
  antes de reintentar), purga de eventos de mas de 90 dias, latido en una fila (`pagos_latido`) y, al
  final, unas cuantas ordenes de la comparacion de cada dia.
  Un job de pg_cron aparte revisa el latido cada 5 minutos y abre una alerta si falta (decidido por
  recomendacion).
- La relectura existe porque el aviso del proveedor se puede perder y la persona puede cerrar la
  pantalla despues de pagar: sin ella, la orden venceria con el monto apartado. Toca a las que vencen
  en los proximos dos minutos o ya vencieron, hasta 100 por pasada y empezando por la de plazo mas
  viejo, porque esas vencen en esa pasada. Se aplica igual que `sincronizar`. Una orden vence sin esa
  lectura, y `anular` suelta el monto, si en esos intentos falla la lista, el proveedor o aplicar lo
  leido, si la pasada agota antes sus 20 s o si hay mas de 100 a la vez (decidido por recomendacion,
  22-dic).
- Las que ya fallaron al vencer se preguntan al final y por turno al azar, como en `vencer_ordenes()`
  (`20261231003100`): asi no gastan los 20 s antes que las demas.
- `vencer_ordenes()` mueve hasta 20 ordenes en una transaccion, asi que no espera los candados
  de nadie: la orden en uso queda para la siguiente pasada y la que falla no detiene a las demas.
  Mira 60 por pasada: las que ya fallaron van al final y por turno al azar, para que no les quiten
  el lugar. Atender la alerta de una que sigue fallando no la calla: vuelve a las 24 horas.
  La base corta la llamada a los 8 s: a los 5 deja de vencer y a los 6 de abrir alertas, guarda lo hecho
  y lo demas sigue en la siguiente vuelta (`20261231003100`, 28-dic).
  Si la llamada entera falla, las operaciones y la purga siguen y esa pasada no deja latido
  (decidido por recomendacion, 21-dic).
- Alertas (decidido por recomendacion): filas en `pagos_alertas`, visibles en `/admin/pagos`,
  y un evento de Sentry desde las funciones con `npm:@sentry/deno` y el secreto `SENTRY_DSN`,
  solo con el tipo de alerta e ids internos.
- Comparacion de cada dia (`20261231000900`, decidido por recomendacion, 26-dic). La relectura de
  arriba solo mira los pagos por vencer. Si se pierde el aviso de una devolucion hecha desde Stripe, de
  una disputa o de su resultado, nadie se entera. Por eso `pagos-trabajador` toma unas cuantas ordenes
  por pasada (`pagos_tomar_comparaciones`), relee en Stripe su pago y sus disputas, aplica lo leido con
  `aplicar_evento_pago`, como cualquier aviso, y lo anota (`pagos_anotar_comparacion`). Es una
  relectura: lo que la orden ya tiene anotado no vuelve a avisar, ni si el aviso perdido llega tarde.
  - **Cuales.** Las cobradas y las devueltas, hasta 120 dias despues del cobro: es el plazo que por lo
    general da un banco para disputar. Las que se cerraron con algo devuelto, ademas, 80 dias desde ese
    cierre, aunque el cobro sea viejo: un reembolso sin saldo falla a los 45 dias, y el banco puede
    regresarlo hasta 30 dias mas tarde. Ahi entra lo que se pierde en una disputa, que a veces cambia
    a ganada semanas o meses despues. Las que estan en revision o tienen una disputa sin resultado,
    hasta que termine. Las `cancelada` y `expirada` con pago externo, 7 dias, por si el monto siguiera
    apartado. A cada una le toca una vez al dia, desde el dia siguiente del cobro o del cierre, y va
    primero la que lleva mas tiempo sin compararse. Los plazos, con su fuente en la documentacion de
    Stripe, estan solo en `pagos_por_comparar`. Las `autorizada` y `captura_*` no entran: terminan en
    un cobro o en una anulacion, que ya le preguntan a Stripe.
  - **Si no cuadra.** Lo que no se arregla al aplicar abre una `inconsistencia` con su
    `detalle.motivo`: `otro_cobrado`, `otro_devuelto` (por ejemplo, el banco rechazo un reembolso dias
    despues), `sigue_apartado` u `otra_disputa` (una perdida que luego se gana). De lo mismo no sale
    otra, aunque la atiendan, mientras siga igual: si cuadra o cambia y luego regresa, es otra vez y si
    sale. Pasa con el reembolso que se rehace y el banco vuelve a rechazar. La orden que se movio hace
    menos de 10 minutos, o que tiene una operacion en camino, se juzga al dia siguiente: lo leido puede
    ser de antes.
  - **No estorba.** Va despues del latido, con 8 s propios: con los 20 s de la pasada caben en los 30
    que espera pg_net. Son 20 ordenes por pasada, 4 a la vez. La que falla no detiene a las demas, deja
    una linea en el registro de la funcion (`pagos.comparacion`, con la orden y el codigo) y se intenta
    otra vez a las 6 horas. Si la pasada fallo, ese minuto no compara.
  - **Si deja de comparar, se nota.** Con alguna orden a mas de dos dias de su ultima comparacion,
    `pagos_revisar_latido` abre una sola `inconsistencia` por todas (`sin_comparar`, sin orden y con
    cuantas son), haya o no vendedores en el piloto. Atendida, sale otra a las 24 horas si siguen. La
    orden que acaba de moverse o de recibir una disputa cuenta sus dos dias desde ahi: un reclamo puede
    meter a la lista una apartada hace 50 horas, y eso no es un atraso. Mientras la alerta siga abierta,
    cada 5 minutos dice cuantas faltan en ese momento, tambien si son mas o ya ninguna, pero al telefono
    solo suena al salir. Cuales son se ve en la base: `SELECT * FROM public.pagos_por_comparar() ORDER BY
    desde`. Por que fallo cada una, en el registro.
  - **Si la cuenta de quien vende ya no da acceso** (`20261231007500`, 29-dic). Stripe contesta 403
    `account_invalid`. Esas ordenes no cuentan en `sin_comparar`: sale una sola `inconsistencia` por vendedor
    (`cuenta_sin_acceso`, con su `cuenta_id` y cuantas son; si ya no queda ni cuenta ni vendedor, con una de sus
    ordenes). Atendida, solo sale otra si quedan mas compras sin acceso que las que decia, o si la cuenta volvio y
    dejo de contestar otra vez. Siguen en la lista, aunque pase su plazo, y se intentan cada 6 horas; si la cuenta
    vuelve, se comparan. La que ya paso su plazo y sigue sin leerse por otra cosa cuenta en `sin_comparar` hasta 7
    dias despues de que volvio la cuenta. Una llave de otra plataforma contesta lo mismo por todas, asi que solo se
    cree si otra cuenta si contesto en la misma pasada, o en la ultima media hora y despues de la ultima negativa
    de esta. Eso tambien pasa si la negativa de esa orden es vieja (de hace dias) y la llave falla una vez justo
    despues de que otra tienda contesto: sale `cuenta_sin_acceso` aunque la tienda no haya cerrado su cuenta, y se
    corrige sola cuando la cuenta vuelve a contestar. Si ninguna otra cuenta contesta no hay como saberlo: porque
    hay una sola tienda por comparar, o porque las demas tambien cerraron la suya. Entonces sale `sin_comparar`,
    como con cualquier otro error (red, 401, 429, 5xx u otro 403), aunque la tienda si haya cerrado su cuenta.
  - **Que no busca.** Pagos que esten en Stripe y VICINO no conozca. No puede haber uno con dinero: la
    pantalla recibe con que pagar (`clientSecret`) solo despues de que el pago quedo anotado en la
    orden. Buscarlos seria una consulta mas por vendedor y dia, y listar los pagos de la cuenta traeria
    las otras ventas de quien vende, que no se miran ni se guardan.
  - **Llamadas a Stripe.** Dos lecturas por orden y dia, el pago y sus disputas; una si no se cobro
    nada. No hay llamadas por vendedor: solo cuenta cuantas ordenes siguen en la lista, casi todas de
    los ultimos 120 dias.

    | Caso | Ordenes por comparar | Lecturas al dia | Lecturas en 30 dias | Lo que da Stripe en 30 dias |
    |---|---|---|---|---|
    | 5 vendedores, 100 ventas en los ultimos 120 dias | 100 | 200 | 6,000 | 12,500 |
    | 5 vendedores, 100 ventas al mes | 400 | 800 | 24,000 | 50,000 |
    | 200 vendedores, 5,000 ventas en los ultimos 120 dias | 5,000 | 10,000 | 300,000 | 625,000 |
    | 200 vendedores, 5,000 ventas al mes | 20,000 | 40,000 | 1,200,000 | 2,500,000 |

    Stripe da 500 lecturas por cobro en promedio de 30 dias, y nunca menos de 10,000
    (docs.stripe.com/rate-limits). Una venta gasta a lo mas 240 en sus 120 dias; la que se devuelve al
    final de ese plazo, otras 160 en sus 80 dias. Las tandas aguantan 28,800 ordenes al dia; a 0.4 s por
    lectura, las 20 de una pasada tardan unos 6 s. Con 4 a la vez no se acerca a las 25 por segundo de
    cada punto de conexion. Lo que hay que vigilar: si las ventas caen de golpe, lo que da Stripe baja
    con ellas y las viejas se siguen leyendo.

## 9. Codigo de entrega (C2, I2, I3)

- No existe hasta que el comprador toca "Ya estoy con el vendedor". Cada revelacion genera
  uno nuevo (el anterior deja de servir) y dura 60 minutos.
- Se guarda como HMAC-SHA256 con una llave que crea la propia migracion en Vault
  (`pagos_codigo_llave`, 32 bytes aleatorios: nadie la ve ni la teclea).
- Nunca viaja por push, correo, Realtime ni Sentry.
- **Filtro del chat:** un disparador `BEFORE INSERT` en `messages` toma los digitos del texto
  y, si alguna ventana de 6 digitos coincide con el codigo vigente de una orden entre esas
  dos personas, reemplaza el texto por "Codigo oculto: nunca compartas tu codigo de Pago al
  recibir", congela el codigo y anota `codigo_en_chat` en la bitacora. Reemplazar en vez de
  rechazar deja la evidencia (con `RAISE` la anotacion se perderia con el rollback). Si el
  codigo paso por el chat, el reclamo lleva la marca `codigo_en_chat` como evidencia para el
  admin; no lo gana solo (c3, decidido por recomendacion). El disparador se llama
  `zz_pagos_codigo_en_chat` para correr despues de los `BEFORE INSERT` de hoy; el push de
  produccion es `AFTER INSERT` y manda la fila completa, asi que ya ve el texto tapado. Tapa
  antes de congelar y de anotar: si eso falla, el mensaje sale tapado igual. Si no puede
  comprobar el codigo, deja pasar el mensaje con un WARNING para no romper el chat.
- "Sesion reciente" (I3) no existe en el repo y no se promete. Queda como mejora: OTP o
  biometria nativa antes de revelar.

## 10. Seguridad, privacidad y pantallas

- **Pantalla de pago** `/pagar/[orden]`: Stripe Payment Element de la cuenta conectada
  (`loadStripe(pk, { stripeAccount })`), sin Sentry Replay ni scripts de terceros,
  `frame-ancestors 'none'`. Decidido por recomendacion: Replay no se carga en `/pagar` y se
  detiene al montar la pagina. Desde diciembre de 2026 la CSP del sitio bloquea en todas las
  rutas, con `frame-ancestors 'none'` y los dominios de Stripe dentro; `/pagar` ya no lleva
  una propia (`docs/CSP-BLOQUEO-2026-12-21.md`). La estricta con nonce (I8) sigue siendo una
  tarea aparte. La tarjeta solo toca los marcos de Stripe (SAQ A). Apple y
  Google piden no usar su compra integrada para bienes fisicos: Stripe es lo correcto.
- **Capacitor:** el Payment Element y su 3D Secure viven en marcos dentro de la pagina, asi
  que no hace falta ampliar `allowNavigation`. Hay que probarlo en Android e iOS antes del
  piloto (falta un dispositivo). El alta del vendedor, en paginas de Stripe, se abre con
  `@capacitor/browser` y, al cerrarse el navegador, la pantalla pide `accion: 'estado'`
  (decidido por recomendacion).
- **Baja de cuenta (C6):** ver la tabla de cambios minimos. Con la baja bloqueada,
  `delete-account` responde 409 `cuenta_con_ordenes` con un mensaje claro (hoy responderia 500
  con el texto de Postgres) y `/api/account/delete` no lo manda a Sentry.
- **Datos personales nuevos:** ninguno en el piloto mas alla del id de la cuenta del
  proveedor. El aviso de privacidad debe decir que KYC y tarjeta los trata el proveedor.
- **Sentry:** solo codigos de error y ids internos; nunca montos con nombre, codigos ni
  mensajes del proveedor.
- **Sin conexion:** la web separa tres casos: el servidor contesto que no, no contesto en 20 s y
  la conexion se corto. Del corte se dice que es la conexion y que hacer. Si la llamada cambiaba
  algo, ni al vencer el plazo (`sin_respuesta`) ni al cortarse (`sin_conexion_en_duda`) se afirma
  que no se hizo, y la pantalla vuelve a leer en que quedo. El corte se reconoce por el tipo del
  error y no por su texto, que cada telefono traduce (`lib/pagos/cliente.ts`). Si las fotos de un
  reclamo no suben, solo se culpa a las fotos cuando una no se pudo abrir o pesa de mas (decidido
  por recomendacion, 26-dic).
- **La pantalla abierta sigue el pago:** al chat le llega el aviso de un cobro que sale bien, pero ni
  el de que empezo ni el de que fallo, y las tablas de pagos no estan en Realtime. Por eso la tarjeta
  vuelve a leer sola con la orden en `captura_pendiente` y, a quien compra, desde que pide su codigo
  hasta que vence: antes nadie le puede cobrar. Cada 5 s los primeros 10 min, cada 30 s despues, hasta
  1 h, nunca con la pantalla tapada, y sin preguntar nada si no hay una orden asi
  (`apps/web/hooks/use-volver-a-leer.ts`). Si quien compra recarga despues de pedir su codigo, la
  pantalla ya no sabe que lo pidio: se entera al volver a la app o con el siguiente aviso. Un reclamo a
  medio escribir se queda como estaba mientras se cobra, sin poder mandarse. Y a quien cancela, cobra o
  reclama cuando la otra parte llego antes se le dice que paso hasta que haga otra cosa, o hasta que
  deje de ser cierto (`apps/web/lib/pagos/llego-tarde.ts`). Si cancelar fallo o nadie contesto, y
  despues se lee que se cobra o que esta en revision, se le dice que no se cancelo: de `cancelada` no se
  sale. No se afirma cuando empezo el cobro. De un cobro o un reclamo sin respuesta no se puede saber asi,
  y no se dice (decidido por recomendacion, 27-dic).
- **Pantallas del piloto:** alta del vendedor en `/vender/pagos`; "Pagar al recibir" en la
  tarjeta de la venta del chat; `/pagar/[orden]`; "Ya estoy con el vendedor" y "Teclear
  codigo" en la tarjeta de la orden; panel minimo `/admin/pagos` para habilitar vendedores y
  resolver reclamos. Copy: "el procesador cobra su tarifa por cada pago con tarjeta"; nunca
  "gratis" ni "comision 0 %".

## 11. Puerta de sandbox (antes del piloto; falta Pedro)

Con la cuenta de Stripe en modo prueba y las llaves como secretos de las funciones:

1. Crear una cuenta de vendedor con la configuracion de la seccion 7 y comprobar que el
   vendedor **no** puede capturar, cancelar ni reembolsar desde su panel (C1). Si puede, no
   hay piloto con esa configuracion.

   **Decision pendiente de Pedro (22-dic-2026).** La parte de «reembolsar» no se puede cumplir
   asi: segun la documentacion de Stripe, si Stripe cubre los saldos negativos, el panel Express
   siempre deja al vendedor reembolsar y contestar contracargos. Sobre capturar o cancelar un
   apartado no dice nada: se mira en la prueba.
   - *Recomendacion:* aceptar que pueda reembolsar. Sale de su saldo y le devuelve el dinero al
     comprador. La base ya lo trata como fuera de banda: orden en disputa, cuenta suspendida y
     alerta; un admin la reactiva desde `/admin/pagos`.
   - *Si no se acepta:* `dashboard: 'none'` con los componentes de Stripe dentro de VICINO
     (avisos, cuenta, contracargos y agregar fondos). Es una pantalla nueva.
2. Confirmar por escrito con Stripe que en Mexico esa cuenta deja los saldos negativos a
   Stripe y la tarifa al vendedor.
3. Autorizar, capturar, capturar parcial, anular y reembolsar; webhook firmado; evento
   repetido y fuera de orden; captura fuera de banda.
4. 3D Secure dentro de la app en Android e iOS.

## 12. Pruebas

- **SQL en PGlite** (`scripts/test-pago-al-recibir-sql.ts`, mismo patron que
  `scripts/test-venta-chat-sql.ts`, que corre en CI en `security.yml:207`): aplica las migraciones reales; RLS con `SET LOCAL
  ROLE`; un tercero no lee orden, codigo ni operaciones; topes; doble orden; transiciones
  validas e invalidas; codigo (intentos, bloqueo, congelado, revelaciones); filtro del chat;
  evento fuera de banda; captura duplicada; baja de cuenta con orden viva.
- **Logica pura con `tsx`** (`scripts/test-pagos-logica.ts`, en CI, que no tiene Deno;
  decidido por recomendacion): montos, transiciones, normalizacion de eventos, proveedor falso
  y operaciones (reintento sin doble apartado, captura `desconocido` y luego consulta, evento
  antes que la orden).
- **Deno** (`deno test supabase/functions`, en local): manejadores, firma del webhook y
  adaptador de Stripe.
- **Ensayo en staging** con `BEGIN ... ROLLBACK` (`scripts/staging/ensayar-pago-al-recibir.sql`).
  La concurrencia de los topes se prueba en staging con dos pestanas del SQL Editor
  (`scripts/staging/concurrencia-topes-pago-al-recibir.sql`), porque PGlite tiene una sola
  conexion (decidido por recomendacion).
- `pnpm build` y `pnpm type-check` antes de subir.

## 13. Despliegue y reversa

1. Migraciones en staging (ensayo con ROLLBACK primero) y despues en produccion, con su
   archivo de reversa en `docs/rollback/`.
2. Secretos de las funciones: `PAGOS_HABILITADO`, `PAGOS_PROVEEDOR`, `PAGOS_MODO`,
   `STRIPE_SECRET_KEY` (restringida), `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY`,
   `PAGOS_TRABAJADOR_SECRET`, `SENTRY_DSN`, `PAGOS_SITIO_URL`; en Vault, `pagos_trabajador_url`
   y `pagos_trabajador_secret`. Desplegar las funciones; registrar el webhook de Connect.
3. Cron del trabajador (migracion aparte, se aplica al final).
4. Encender `PAGOS_HABILITADO` y `NEXT_PUBLIC_PAGOS_HABILITADO`; habilitar 3 a 5 vendedores.

Apagar en segundos es "Pausar todos los cobros" en `/admin/pagos` (`pagos_pausar_todos`,
`20261231000400`): suspende con el motivo `pausa_general` a quien puede cobrar o va a medio alta, y
eso corta ordenes, reservas y codigos nuevos (ensayado a mano en staging el 22-dic). A quien ya
tenia el formulario de la tarjeta el banco todavia le puede apartar el monto, sin que se le cobre.
Mientras dura, nadie se habilita ni se reactiva; cancelar, reclamar, devolver y vencer siguen igual.
A quien teclea un codigo se le dice que sus cobros estan pausados o, si la pausa es la de todos, que lo
estan en VICINO, y que pasa con lo apartado. Si son los suyos puede ser que Stripe le pida datos, y se le
manda a "Cobros con tarjeta", en Configuracion; ahi tambien se distingue la pausa de todos. Nunca se le
dice por que se detuvo su cuenta: `pagos-entrega` y `pagos-alta-vendedor` solo contestan si es la general.
"Volver a permitirlos" (`pagos_reanudar_todos`) regresa solo a quien detuvo la pausa y no tiene una
alerta abierta; los demas quedan como `pausa_con_alerta` y se reactivan de uno en uno.
`PAGOS_HABILITADO=false` corta las mismas entradas, pero las funciones leen su configuracion al
arrancar y una instancia encendida tarda en enterarse. En los dos casos las ordenes vivas siguen a
cargo del trabajador (anulaciones por plazo).

## 13b. Lo que espera de otros cambios

- PR 121 (disputas): este change no usa `disputes`; los
  reclamos de dinero van en `ordenes_reclamos` para que ningun efecto sobre dinero lea
  `disputes.status` (C7.3).
- Terminos, aviso de privacidad y fichas de las tiendas: aparte, con asesoria.

## 14. Riesgos

| Riesgo | Mitigacion |
|---|---|
| No hay demanda (0 ventas reales entre independientes) | Todo apagado; piloto chico con criterios de salida |
| La configuracion de cuenta de C1 no existe en Mexico | Puerta de sandbox; si falla, Pedro decide por escrito cuanto saldo negativo acepta y los topes bajan |
| Contracargo con vendedor insolvente | Cargos directos, 3DS, topes, primer pago de Stripe a 7 dias, VICINO no reembolsa con su dinero |
| La autorizacion vence con reclamo abierto | Regla de respaldo del admin antes de `vence_autorizacion_at - 6 h` |
| Fiscal (ISR "por conducto de") y PROFECO | Asesoria antes del piloto; sin comision; mismo precio con tarjeta |
| Debito: el banco muestra el apartado como cargo | Texto claro antes de pagar |
