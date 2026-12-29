# Sistema de Moderación VICINO — Setup y Operación

Implementación completa para Google Play Store Closed Testing. Cubre reportes
de contenido, bloqueo de usuarios, auto-hide automático, panel admin, alertas
por email y flujo CSAM.

> Repo: `Peter-code-bot/startup-marketplace` · Branch: `master`
> Implementado: 2026-04-29

---

## 1. Componentes desplegados

### 1.1 Backend (Supabase)
- `supabase/migrations/20260429120000_moderation_reports.sql`
  Tablas `reports` y `user_blocks`. Enums `report_target_type`, `report_status`,
  `report_reason` (incluye `child_safety`). Columnas `is_hidden` en
  `products_services`, `reviews`, `messages`, `profiles`. View
  `v_active_reports_count`. Trigger `auto_hide_on_threshold` (3+ reports).
- `supabase/migrations/20260429120001_moderation_rls.sql`
  RLS en `reports` y `user_blocks`. Reemplazo de policies SELECT permisivas en
  `profiles`/`reviews`/`products_services`/`messages` con versiones
  block-aware bidireccionales.
- `supabase/migrations/20260429120002_migrate_legacy_review_reports.sql`
  Crea usuario sistema `system@vicinomarket.com` (UUID determinístico
  `00000000-0000-0000-0000-000000000001`). Migra reportes legacy de
  `reviews.reportada=true` a la tabla `reports`.
- `supabase/migrations/20260429120003_csam_critical_reports.sql`
  Tabla `critical_reports` (audit trail legal CSAM). Trigger
  `handle_child_safety_report` para auto-hide inmediato.
- `supabase/migrations/20260429120004_immutable_audit_logs.sql`
  Hardening de compliance MX (5+ años). Reemplaza policy `FOR ALL` de
  `critical_reports` por 3 policies selectivas (SELECT/INSERT/UPDATE) +
  triggers `BEFORE UPDATE/DELETE` con `RAISE EXCEPTION` en
  `critical_reports` y `audit_log` (defense-in-depth contra
  `service_role` BYPASSRLS).
- `supabase/migrations/20261221201500_moderacion_permisos_del_equipo.sql`
  Quien modera no decide sobre su propio contenido, los reportes cambian de
  estado solo por los RPC del panel y cada veredicto de verificación escribe
  su fila de `audit_log` en la misma transacción.
- `supabase/migrations/20261221203500_reports_tipo_evento.sql` y
  `supabase/migrations/20261221203600_moderacion_de_eventos.sql`
  El evento de comunidad como contenido reportable (`community_event`): se
  oculta y se restaura por su id, junto con su hilo si lo tiene.
- `supabase/migrations/20261221204500_baja_conserva_reportes.sql`
  Quien da de baja su cuenta deja los reportes que mandó, sin su nombre
  (`reporter_id` queda en NULL). Al ocultar solo cuentan los de personas con cuenta.
  Cómo se revierte: 2.8.
- `supabase/migrations/20261221220500_reportes_ritmo_y_aviso_anotado.sql`
  Hasta 10 reportes por hora y por cuenta, contados al guardar, y la fila de
  `audit_log` del aviso a la autoridad en la misma transacción que el aviso.
- `supabase/migrations/20261223235930_bitacora_de_verificaciones.sql`
  Cada cambio de estado que una persona del equipo hace en la verificación de otra
  tiene su fila de `audit_log`, una sola y en la misma transacción. Una función nueva
  `SECURITY DEFINER` que cambie ese estado tiene que escribir la suya.
- `supabase/migrations/20261226000200_decidir_verificacion_con_fotos.sql` y
  `supabase/migrations/20261226000300_decidir_verificacion_permisos.sql`
  La decisión sobre una verificación lleva las fotos que se enseñaron: la base las
  compara con las que hay en ese momento y la toma una sola vez. La segunda se
  aplica después de publicar la web que usa las funciones de la primera.
- `supabase/migrations/20261228000600_verificacion_con_lo_que_se_enseno.sql`
  También se comparan el tipo de documento y la universidad, si el panel los manda.
  Una solicitud por decidir guarda hasta 2048 bytes en cada uno de esos textos y en
  cada ruta. Su cabecera dice cómo se retira una insignia ya dada.
- `supabase/migrations/20261222160000_reportes_comprobados.sql`
  Qué se puede reportar lo decide la base al guardar: lo que existe y no es
  propio, lo vea o no en ese momento quien reporta; un mensaje, solo quien está en
  esa conversación. Los de seguridad infantil no entran en el tope de 10 y mandan
  hasta 10 correos por hora y cuenta. Al borrar el hilo de un evento, sus reportes
  pasan al evento y se cuentan otra vez.
- `supabase/migrations/20261222170000_restauracion_y_resenas.sql`
  Lo que se reportó por seguridad infantil lo restaura solo un admin. Quien ya
  reportó algo por otro motivo lo puede reportar también por ese; a los 3 se oculta
  por los demás motivos, y esos no suman. Las reseñas se moderan solo con los RPC
  del panel: con la sesión nadie las borra.
- `supabase/migrations/20261222230000_reportes_ritmo_por_motivo.sql`
  Por hora, una cuenta guarda hasta 10 reportes y, aparte, hasta 60 de seguridad
  infantil.
- `supabase/migrations/20261223140000_publicacion_de_comunidad_al_eliminar.sql`
  Una publicación o un comentario de comunidad que se elimina mientras está en
  revisión por seguridad infantil se conserva oculto, con fecha en `eliminada_at`,
  hasta que se desestima el último de esos reportes; entonces se borra y queda en
  `audit_log` como `delete_community_post`, sin lo que decía. Lo que se reportó por
  seguridad infantil lo lee solo un admin.
- `supabase/migrations/20261223150000_seguridad_infantil_lo_decide_un_admin.sql`
  Cerrar un reporte de algo oculto que se reportó por seguridad infantil es de un
  admin, igual que restaurarlo.
- `supabase/migrations/20261229001100_ocultar_cuenta_desde_la_restauracion.sql` y
  `supabase/migrations/20261229001200_un_reporte_se_decide_una_vez.sql`
  Para ocultar solo cuentan los reportes posteriores a la última restauración. Un
  reporte se decide una sola vez: a quien llega después se le dice que ya se decidió.
- `supabase/migrations/20261231003300_reports_tipos_comunidad_y_solicitud.sql` y
  `supabase/migrations/20261231003400_reportar_comunidad_y_solicitud.sql`
  Se reporta una comunidad entera (`community`: su nombre, su foto o su propósito) y
  una solicitud (`purchase_request`). Ninguna se oculta ni se cierra sola. El equipo
  oculta o restaura la comunidad; la solicitud se cierra, y ya no se vuelve a abrir.
  Quien administra o modera la comunidad, o hizo la solicitud, no decide sobre ella.

### 1.2 API routes
- `apps/web/app/api/reports/route.ts` (POST) — crea reportes con validación zod y
  rate limit en la propia ruta (10/hora por cuenta y 30/hora por IP, en
  `lib/rate-limit.ts`; los de seguridad infantil, solo 30/minuto por cuenta). No
  busca el contenido: contesta 403, 404, 409 o 429 según lo que la base rechace al
  guardar, que repite el tope por cuenta.
- `apps/web/app/api/admin/report-webhook/route.ts` (POST) — lo llama el trigger
  `report-notifier` al guardar un reporte. Verifica la firma
  (`x-webhook-signature`) o el secreto (`x-webhook-secret`), manda
  email vía Resend, dedup de bursts (>5 en 5 min), email URGENTE para CSAM.

### 1.3 Frontend
- Modal: `apps/web/components/moderation/report-modal.tsx`
- Menu button (⋯): `apps/web/components/moderation/report-menu-button.tsx`
- Hook bloqueo: `apps/web/lib/moderation/use-block-user.ts`
- Tipos compartidos: `packages/shared/src/validators/moderation.ts`
- Email helper: `apps/web/lib/email/resend.ts`
- Botones inyectados en:
  - `components/product/gallery-top-bar.tsx` (producto, en el teléfono)
  - `components/product/product-detail-desktop.tsx` (producto, en la computadora)
  - `components/product/product-reviews-drawer.tsx` (reseñas de un producto)
  - `app/(marketplace)/perfil/profile-header.tsx` (perfil público)
  - `app/(marketplace)/perfil/profile-tabs.tsx` (reseñas en perfil)
  - `app/(marketplace)/chat/[id]/chat-window.tsx` (mensajes ajenos)
  - `components/comunidades/post-card.tsx` y `hilo-publicacion.tsx` (publicación y comentario)
  - `components/comunidades/eventos/evento-detalle.tsx` (evento, con sesión)
  - `components/comunidades/detalle-cabecera.tsx` (la comunidad entera, a quien no la dirige)
  - `app/(marketplace)/solicitudes/[id]/page.tsx` (solicitud ajena, con sesión)

### 1.4 Admin panel
- Índice `/admin/moderation` con una card por tipo de contenido + banner CSAM.
- Sub-páginas: `/reviews`, `/listings`, `/users`, `/messages`,
  `/community-posts`, `/community-events`, `/communities`, `/requests`, `/critical`.
- Componente compartido `report-row-actions.tsx` con acciones Resolver,
  Restaurar, Desestimar (o las dos a la vez), Suspender (admin-only). Lo que se
  reportó por seguridad infantil lo decide un admin, y la fila lo dice: un moderador
  solo puede ocultarlo, si sigue a la vista. En `/community-posts` tampoco lo ve.
  Si eso no se pudo comprobar, se trata igual y la fila pide recargar.
- `/critical` dice si el reporte sigue abierto, se resolvió o se desestimó. Solo sale de
  ahí al registrar el folio.
- Una publicación de comunidad que ya se eliminó y se conserva va marcada: no se
  restaura, y desestimar su reporte pide confirmar porque la borra del todo.
- `/hidden` («Contenido oculto»): lo que sigue oculto y ya no tiene un reporte
  abierto, para restaurarlo; un evento y su hilo cuentan como uno. Parte de los
  últimos 100 reportes cerrados de cada tipo. Solo un admin ve los mensajes, las
  cuentas suspendidas y lo reportado por seguridad infantil. Lo de las cuentas
  internas no sale: se ocultó a propósito.
- Form CSAM `critical/critical-report-form.tsx` para registrar denuncia.

### 1.5 Legales
- `/terminos` actualizado: secciones 13 (Reportes y Conducta) y 14
  (Seguridad Infantil). Email de contacto: `admin@vicinomarket.com`.

---

## 2. Setup post-deploy (acción humana)

### 2.1 Crear cuenta Resend
1. Ir a https://resend.com y registrarse.
2. Verificar dominio `vicinomarket.com`. Agregar registros DNS (SPF, DKIM)
   que provee Resend.
3. Crear API key con permiso "Send emails".
4. Confirmar que `admin@vicinomarket.com` y `moderation@vicinomarket.com` y
   `alerts@vicinomarket.com` reciben correos (testear).

### 2.2 Generar webhook secret
```bash
openssl rand -hex 32
```
Guardar el resultado en lugar seguro.

### 2.3 Configurar variables de entorno (Vercel)
Para preview Y producción:
```
RESEND_API_KEY=<api key de Resend>
SUPABASE_WEBHOOK_SECRET=<output de openssl>
ADMIN_EMAIL=admin@vicinomarket.com
RESEND_FROM_NORMAL=VICINO Moderation <moderation@vicinomarket.com>
RESEND_FROM_URGENT=VICINO Alerts <alerts@vicinomarket.com>
```

### 2.4 Aplicar migraciones de DB
```bash
# Desde la raíz del repo
npx supabase db push
```
O desde el Dashboard: Database > Migrations > Apply.

> ⚠️ **Backup primero.** En producción haz `supabase db dump` antes de aplicar.

### 2.5 El aviso por correo de cada reporte
El trigger `report-notifier` lo crean las migraciones
(`20260826070000_report_notifier_prod_url_and_vault_secret.sql`). No hay que
crear un webhook en Database > Webhooks: otro sobre `public.reports` mandaría
cada correo dos veces.

Solo falta el secreto en Vault (Dashboard > Vault): uno llamado
`webhook_secret`, con el mismo valor que `SUPABASE_WEBHOOK_SECRET` en Vercel.
Sin él, el reporte se guarda pero no sale ningún correo.

La ruta manda por hora hasta 30 correos de seguridad infantil y, aparte, hasta 30
de los demás. Lo que pase de ahí está en el panel. El correo no dice quién
reportó: eso también se ve en el panel.

### 2.6 Asignar rol admin
Desde el panel: `/admin/users` → «Hacer Admin» o «Hacer Mod», y la clave de
seguridad del panel (`ADMIN_SECURITY_PASSWORD`, solo en el entorno de Vercel).
Si el segundo factor está prendido (2.9), también lo pide.
Es el único camino para una sesión: desde `20261118120000` ni `make_admin`
ni `manage_user_role` se pueden llamar desde un cliente (ver
`docs/ADMIN-USUARIOS-2026-11-18.md`).

Salida de emergencia, solo si no queda ningún admin, en el SQL Editor del
Dashboard de Supabase (corre como `postgres`):
```sql
INSERT INTO public.user_roles (user_id, role)
SELECT id, 'admin'::public.app_role FROM auth.users WHERE email = '<correo>'
ON CONFLICT DO NOTHING;
```
`make_admin(email)` ya no sirve ahí: exige que `auth.uid()` sea admin, y en
el SQL Editor no hay sesión.

### 2.7 Instalar dependencia
```bash
pnpm install
```
La dep `resend` ya quedó añadida a `apps/web/package.json`.

### 2.8 Revertir una migración de moderación
Cada una tiene su archivo en `docs/rollback/` (las que solo agregan un tipo de
reporte no: Postgres no quita valores de un enum). Se corre entera, a mano, como
`postgres`. Si otra posterior cambió la misma función, se niega sin tocar nada y
dice cuál: se revierten de la más nueva a la más vieja.

`20261221204500` (la baja conserva los reportes), ensayada en local el 28-dic-2026
con todas las de reportes puestas:
1. Sola se niega: `auto_hide_on_threshold` ya es otra.
2. Primero, en este orden: `20261231003400`, `20261229001200`, `20261229001100`,
   `20261223150000`, `20261223140000`, `20261222230000` y `20261222170000`. Con menos
   se sigue negando. Eso quita también lo que hace cada una: conviene más una
   migración nueva que corrija lo que falle.
3. No borra reportes. Si ya hay alguno sin persona, `reporter_id` se queda
   admitiendo NULL y sale un aviso con cuántos son.
4. Quien haya reportado por seguridad infantil deja de poder terminar su baja.
5. Su fila de `supabase_migrations.schema_migrations` se quita aparte.

### 2.9 Segundo factor de los admins
**Nace apagado.** Mientras siga así, de la tabla solo lo piden las métricas de
producto. Se prende y se apaga en el SQL Editor de Supabase, y vale desde la
siguiente acción:

```sql
UPDATE vicino_guard.segundo_factor_panel SET exigir = true WHERE id;   -- prender
UPDATE vicino_guard.segundo_factor_panel SET exigir = false WHERE id;  -- apagar
```

La base no deja prenderlo mientras a un admin le falte configurar el suyo.
Apágalo antes de quitar la pantalla o de volver a una versión sin ella.

Cada admin lo configura una vez en `/admin/segundo-factor` con una app de
autenticación. Prendido, en cada sesión nueva escribe el código una vez y ya
puede hacer lo que lo pide:

| Acción | Además del segundo factor | Dónde se comprueba |
|---|---|---|
| Dar o quitar roles | clave del panel | servidor (la base solo acepta al servidor) |
| Suspender o restaurar una cuenta, también en «Contenido oculto» | clave del panel | servidor y base |
| Registrar una denuncia presentada | clave del panel | servidor y base |
| Resolver una disputa | — | servidor y base |
| Ver las métricas de producto | — | servidor y base |

En el servidor lo exige `apps/web/lib/admin/exigir-segundo-factor.ts`; en la
base, `20261231001500_segundo_factor_acciones_admin.sql`. Una acción nueva de
este tipo se añade en los dos sitios. La página que la use enseña el aviso con
el enlace y se apunta en `VUELTAS_AL_PANEL` (`apps/web/lib/admin/segundo-factor.ts`).
Los agregados de `/admin/estadisticas` piden solo el rol
(`actividad_panel_privada.es_admin_panel()`).

**Sesiones:** al configurarlo se cierran las demás sesiones de esa cuenta.
Desde entonces, cada vez que entra (contraseña, Google o Apple; en la web y en
la app) VICINO le pide el código en `/segundo-factor` y de ahí la lleva a donde
iba. También al pasar a ella desde otra cuenta guardada en el teléfono, si le
falta. Sin el código, esa sesión dura 15 minutos; con él, lo de siempre. El
plazo lo pone Supabase (Authentication → Multi-Factor → «Limit duration of AAL1
sessions») y no depende del interruptor.

**Teléfono nuevo:** con el viejo todavía a la mano, en `/segundo-factor` →
«Quitar el segundo factor», y luego se configura otra vez en
`/admin/segundo-factor`.

**Teléfono perdido:** en el Dashboard de Supabase, Authentication → Users → la
cuenta → Danger zone → «Remove MFA factors». Si fue un robo, que cambie también
su contraseña.

**Si alguien deja de ser admin:** al quitarle el rol en `/admin/users` se borra
también su segundo factor. Si el rol se quitó por SQL, o el borrado falló (queda
en Sentry), se le sigue pidiendo el código al entrar: lo quita esa persona en
`/segundo-factor`, o tú como en el punto anterior.

---

## 3. Procedimiento ante reporte CSAM (acción humana)

Cuando recibas un email con asunto `[VICINO][🚨 CRÍTICO] Reporte de seguridad
infantil`:

1. **No abrir el contenido en presencia de terceros.** Acceder solo desde el
   panel admin en una sesión privada.
2. **Recopilar evidencia:** capturas del contenido, target_id, reporter info.
   Comprobar en el panel si ya está oculto: una cuenta no se oculta sola, y el
   contenido puede no estarlo si esa persona ya reportó tres veces por este motivo
   en 24 horas.
3. **Presentar denuncia:**
   - **Policía Cibernética CDMX:** policia.cibernetica@ssc.cdmx.gob.mx · 55 5242-5100 ext 5086
   - **Policía Cibernética Puebla:** 222 219 8155
   - **FGR Fiscalía Especial:** Avenida Paseo de la Reforma 211-213, CDMX
   - Online: https://www.gob.mx/sspc/acciones-y-programas/ciberseguridad
4. **Obtener folio o expediente** de la autoridad.
5. **Registrar en panel admin:** `/admin/moderation/critical` → marcar el
   reporte con el folio + notas. Pide la clave del panel y, si está prendido,
   el segundo factor (2.9).
6. **Conservar comprobantes ≥ 5 años** (carpeta legal segura).

---

## 4. Testing end-to-end

### 4.1 Flujo normal de reporte
1. Crear 2 cuentas: A (reporter) y B (autor).
2. Como B, publicar un producto.
3. Como A, abrir el producto, click "⋯" → "Reportar este producto" → motivo
   "Spam" → enviar.
4. Verificar:
   - Toast de éxito en UI.
   - Row en `public.reports` con `target_type='listing'`, `status='pending'`.
   - Email en `admin@vicinomarket.com`.

### 4.2 Auto-hide a 3 reportes
1. Como A, B y C, reportar el mismo producto (3 cuentas distintas) con un motivo
   que no sea «Seguridad infantil».
2. Verificar `products_services.is_hidden = TRUE`.
3. Verificar que el producto no aparece en `/buscar` para usuarios autenticados.
4. Restaurarlo desde `/admin/moderation/listings` y reportarlo con una cuenta más: sigue
   a la vista. Cuentan solo los reportes posteriores a la restauración (20261229001100).

### 4.3 Bloqueo bidireccional
1. Como A, ir al perfil de B → "⋯" → "Bloquear usuario".
2. Verificar:
   - A ya no ve productos/reseñas/mensajes de B.
   - **B tampoco ve productos/reseñas/mensajes de A** (RLS bidireccional).

### 4.4 CSAM
1. Como A, reportar un producto con motivo "Seguridad infantil".
2. Verificar:
   - `products_services.is_hidden = TRUE` inmediatamente.
   - Row en `public.critical_reports` con `authority_notified_at IS NULL`.
   - Email URGENTE en `admin@vicinomarket.com`.
   - Banner rojo en `/admin/moderation`.

### 4.5 Rate limit
1. Con una misma cuenta, enviar 11 reportes de contenidos distintos en menos de
   una hora, con un motivo que no sea «Seguridad infantil».
2. El 11º debe responder 429.
3. Uno más, con motivo «Seguridad infantil», se guarda.

### 4.6 Self-report
1. Como B (autor), intentar reportar tu propio producto via el modal.
2. El botón "⋯" debe estar oculto en el UI.
3. Si se intenta el POST manual, responde 403 con mensaje amigable.

### 4.7 Doble reporte
1. Como A, reportar el mismo producto dos veces.
2. El segundo intento responde 409 con toast informativo "Ya reportaste este
   contenido".
3. Uno más, con motivo «Seguridad infantil», se guarda. Ese tampoco se repite.

### 4.8 Reportar a quien se acaba de bloquear
1. Como A, abrir el perfil de B y elegir "⋯" → "Bloquear usuario".
2. En ese mismo menú, "Reportar usuario" → motivo → enviar. Se guarda.

### 4.9 Restaurar lo reportado por seguridad infantil
1. Como moderador, abrir la cola del producto de 4.4: la fila dice que lo decide
   un admin y no deja restaurarlo ni cerrar el reporte.
2. Como admin, en esa misma fila, "Desestimar y restaurar": vuelve a verse y queda
   en `audit_log`.

### 4.10 Restaurar algo cuyo reporte ya se cerró
1. Como moderador, "Resolver y ocultar" en la cola de productos: el reporte sale de
   la cola y el producto deja de verse.
2. En `/admin/moderation` → «Contenido oculto»: ahí está, con su motivo.
   "Restaurar producto": vuelve a verse y sale de esa lista.

### 4.11 Reportar una comunidad y una solicitud
1. Como A, en la comunidad de B: "⋯" → "Reportar comunidad" → motivo → enviar. Con tres
   cuentas o más, la comunidad sigue a la vista.
2. Como moderador, en `/admin/moderation/communities`: "Resolver y ocultar" pregunta antes.
   A partir de ahí ni sus miembros la ven. "Restaurar comunidad" la devuelve.
3. Como A, en una solicitud de B: "⋯" → "Reportar solicitud". En `/admin/moderation/requests`,
   "Resolver y cerrar la solicitud": sale de las listas y B no la puede volver a abrir.

---

## 5. Limitaciones conocidas

### 5.1 Estado in-memory de webhook
El dedup de bursts (>5 emails en 5 min) usa `Map` por isolate de
serverless. Distintos isolates = contadores independientes. Aceptable a
escala MVP/Closed Testing. **Migrar a Vercel KV o Upstash Redis** cuando
volumen lo justifique.

### 5.2 Firma del aviso de cada reporte
Desde `20261231006200` la base firma cada aviso: HMAC SHA-256 de «hora.cuerpo»
con el secreto del Vault, en `x-webhook-timestamp` y `x-webhook-signature`. La
ruta acepta cinco minutos de margen y compara en tiempo constante
(`timingSafeEqual`). Todavía viaja también el secreto, y la ruta acepta
cualquiera de los dos: así no importa qué se publica primero. Falta 6.1.

### 5.3 Auto-hide a los 3 reportes: no en `user`, `message`, `community` ni `purchase_request`
`listing`, `review`, `community_post` y `community_event` se ocultan solos.
Para `user` y `message`, el threshold de 3 reportes NO oculta automáticamente
(riesgo de abuso > beneficio). A un mensaje lo oculta un reporte de seguridad
infantil; una cuenta no se oculta sola con ningún motivo, la suspende un admin.
Una comunidad entera y una solicitud tampoco, ni por seguridad infantil: ese reporte
sale en `/critical` y lo decide una persona.

### 5.4 No suena en el teléfono
El admin se entera por correo y por un aviso en la campana (`20261231006800`),
que tampoco suena en el teléfono: qué tan pronto lo ve depende de que abra el
correo o la app. En el futuro: integrar push o SMS para reportes CSAM.

### 5.5 Reporter de migración legacy
Los reportes históricos de `reviews.reportada=true` quedaron asignados al
usuario sistema (UUID `00000000-...01`) porque la información del reporter
real no se conservaba. El panel admin los muestra como reportados por
"VICINO System".

### 5.6 Capacitor + long-press
En la versión web/PWA, el botón "⋯" en mensajes de chat se ve siempre con
opacidad reducida y se intensifica al hover. Esto evita colisiones con el
long-press nativo de Android (que dispara selección de texto). Si en device
real el UX no encaja, considerar migrar a long-press con bloqueo de selección
nativa via Capacitor plugin de gestos.

### 5.7 CSAM auto-hide unilateral sin threshold (known tradeoff)
A diferencia del auto-hide normal (`auto_hide_on_threshold` requiere 3+
reportes activos), CSAM dispara `handle_child_safety_report` con un solo
reporte (en un evento, `reporte_oculta_evento`). El contenido queda oculto
inmediatamente, sea o no genuino el reporte, salvo que esa cuenta ya lleve tres
por este motivo en 24 horas.

**Riesgo de abuso:** un atacante con 1 cuenta puede reportar a un competidor
o a contenido legítimo con `reason='child_safety'` y ese target queda oculto
hasta intervención manual del admin. Aplica al contenido (`listing`, `review`,
`message`, `community_post` y `community_event`), no a las cuentas.

**Por qué se acepta:** la prioridad legal de Compliance MX (Policía
Cibernética / FGR) supera el costo de no ocultar contenido CSAM real durante
la ventana de respuesta. Un falso positivo afecta a 1 usuario por minutos;
un falso negativo expone contenido CSAM real durante horas.

**Mitigación operacional:**
1. **Email URGENTE inmediato al admin** vía Resend (Fase 3 del MP#04).
   Asunto `[VICINO][🚨 CRÍTICO]`. Latencia esperada: <30s desde el reporte.
2. **Admin revisa en `/admin/moderation/critical`** dentro de la primera
   hora desde la alerta. Si el reporte es abusivo:
   a. **Desestimar** el reporte en `/admin/moderation/users` (o el target
      type correspondiente). Esto cambia `reports.status='dismissed'`.
   b. **Restaurar** el contenido desde la misma fila de su cola: «Desestimar y
      restaurar» hace las dos cosas y queda en `audit_log`. Lo hace un admin, y
      no con algo suyo: eso lo cierra y lo restaura otro admin, y si solo hay uno,
      se cierra por SQL. Una cuenta se restaura con la clave de seguridad del panel,
      y sus reportes los cierra todo el equipo, a propósito. Las colas solo enseñan
      reportes abiertos: si ya se cerró sin restaurar, el contenido sale en
      `/admin/moderation/hidden`, con el mismo botón. Ahí solo caben los últimos 100
      reportes cerrados de cada tipo: lo que ya no salga se restaura con la RPC
      `moderate_set_content_hidden`, con la sesión de un admin.
   c. **Considerar suspender al reporter** si el patrón de abuso es
      reiterado (≥2 falsos positivos child_safety en 30 días).
3. **`critical_reports` row queda registrado** (es inmutable post-Fase 5
   del MP#04). El admin puede agregar `notes` documentando el abuso, pero
   el reporte mismo no se borra. Esto es deseado para auditoría.

**Métricas a monitorear (post-MVP):**
- % de `critical_reports` que terminan con `reports.status='dismissed'`
  (proxy de tasa de abuso). Si > 30% sostenido, evaluar threshold=2 para
  `message`.
- Tiempo medio entre reporte CSAM y resolución admin. Objetivo < 1h.

### 5.8 Corregir un título no cambia lo guardado
Quien guardó una publicación lee el título con el que salió de la venta
(`20261231006500`). Corregirlo después no lo cambia ahí hasta que vuelva a estar
disponible. Si no se debe leer, ocúltala: así tampoco se lee en los guardados.

---

## 6. TODOs documentados (no bloqueantes para Play Store)

### 6.1 Dejar de mandar el secreto en los avisos de reportes
**Cuándo:** cuando hayan llegado varios avisos firmados sin que Sentry diga que
la firma no cuadra.
**Qué:** una migración que quite `x-webhook-secret` del aviso y una ruta que
exija la firma.

### 6.2 Eliminar columnas legacy de reviews
**Cuándo:** 2 releases después de hoy (≥ 2026-06-15).
**Qué:** drop `reviews.visible`, `reviews.reportada`, `reviews.motivo_reporte`.
Eliminar también el trigger `trg_reviews_sync_visibility`. La fuente única
pasa a ser `reviews.is_hidden` y `public.reports`.

### 6.3 Rate limit compartido entre instancias (hecho)
`lib/rate-limit.ts` usa Upstash Redis. Además, la base cuenta los reportes de
cada cuenta al guardarlos (`20261221220500`), así que ese tope vale aunque
Upstash no responda. Los de seguridad infantil llevan el suyo: 60 por hora en la
base (`20261222230000`) y 30 por minuto en la ruta.

### 6.4 Migrar ReportModal a Drawer
**Cuándo:** cuando se ejecute el bloque de a11y estructural (Bloque 7).
**Qué:** reemplazar la implementación inline de `report-modal.tsx` por el
componente `<Drawer>` consolidado + `<FormError>`. Ninguno de los dos existe
todavía; mientras, el modal es propio y su cabecera dice cómo se abre.

### 6.5 Bump Aviso de Privacidad v2.1 → v2.2
**Cuándo:** corrida documental separada.
**Qué:** actualizar `/privacidad` para mencionar (a) Sentry como
destinatario de transferencia internacional, (b) tratamiento de datos
derivado de reportes y bloqueos. Esta corrida NO modifica el aviso.

### 6.6 Coordinación con Bloque 6 (auth security middleware)
**Cuándo:** cuando se ejecute Bloque 6.
**Qué:** el rate limit de `/api/reports` va en la propia ruta, con los límites de
`lib/rate-limit.ts`; `proxy.ts` no lo aplica. Un límite nuevo para auth, login o
registro se define en ese mismo archivo.

### 6.7 Auto-recálculo de ratings cuando admin oculta review
**Cuándo:** mejora menor.
**Qué:** los triggers existentes `update_user_rating_on_review` y
`update_separated_ratings` filtran por `visible=true`. Cuando el admin oculta
una review (is_hidden=true), el rating del usuario reviewed NO se recalcula
automáticamente (se preserva el comportamiento legacy). Considerar agregar
trigger AFTER UPDATE OF is_hidden que dispare el recálculo.

---

## 7. Archivos críticos para grep / debug rápido

| Función | Archivo |
|---|---|
| Schema reports/blocks | `supabase/migrations/20260429120000_moderation_reports.sql` |
| RLS bloqueo bidireccional | `supabase/migrations/20260429120001_moderation_rls.sql` |
| Trigger CSAM | `supabase/migrations/20260429120003_csam_critical_reports.sql` |
| Inmutabilidad audit (compliance MX) | `supabase/migrations/20260429120004_immutable_audit_logs.sql` |
| Endpoint POST /api/reports | `apps/web/app/api/reports/route.ts` |
| Webhook handler | `apps/web/app/api/admin/report-webhook/route.ts` |
| Modal de reporte | `apps/web/components/moderation/report-modal.tsx` |
| Bloqueo de usuario | `apps/web/lib/moderation/use-block-user.ts` |
| Rate limit config | `apps/web/lib/rate-limit.ts` |
| Acciones server admin | `apps/web/app/admin/moderation/actions.ts` |
| Tipos compartidos | `packages/shared/src/validators/moderation.ts` |
| T&C secciones 13–14 | `apps/web/app/(marketplace)/terminos/page.tsx` |
