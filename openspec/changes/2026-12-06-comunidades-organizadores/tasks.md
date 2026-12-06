# Tasks - Comunidades para organizadores (fase 1)

> Rama `claude/comunidades-organizadores-4ed4af`, base `master` `df021126`. Pedro firmo
> `proposal.md` y `design.md` el 6-dic. El detalle de cada tarea (archivos, firmas y
> pruebas) esta en `plan.md`. Lo que necesita produccion, un telefono o una decision
> queda marcado **Pedro**.

## FASE 0 - GATE 0

- [ ] T-00 `git fetch origin master` y rebase si master avanzo; anotar el nuevo base.
- [ ] T-01 PASO 0: leer el DDL vigente de `communities`, `community_members`,
      `community_posts`, `community_join_requests`, `community_post_quota`, `profiles`,
      `notifications`, `user_blocks` y la ultima definicion de `comunidades_limite`,
      `es_miembro_de_comunidad`, `es_moderador_de_comunidad`, `hay_bloqueo_con` (y
      `vicino_guard.bloqueados_conmigo`, que es donde vive el bloqueo),
      `puedo_ver_publicacion`, `comunidad_notifica`, `delete_user_data`, `has_role`,
      `eliminar_publicacion_comunidad`, `solicitud_aceptada_vigente` y los CHECK e
      indices de `community_join_requests` (la expulsion y el canje insertan filas ya
      resueltas).
- [ ] T-02 Leer en produccion, solo lectura, `pg_get_functiondef` de las funciones de
      T-01 y compararlas con el repo. Si alguna difiere, parar y avisar a Pedro.
- [ ] T-03 Correr las pruebas SQL de comunidades que ya existen
      (`scripts/test-community-*.ts`) y anotar cuales pasan hoy.

## FASE 1 - Base de datos (TDD)

- [ ] T-10 Prueba primero: `scripts/test-comunidades-organizadores-sql.ts` con PGlite,
      con los shims de `scripts/test-community-identity-sql.ts` y roles reales
      (`SET ROLE authenticated` + `request.jwt.claims`). Debe fallar antes de T-11.
      Cubre todos los escenarios de `specs/communities/spec.md`. Los dos casos "a la
      vez" van en secuencia mas una lectura de `pg_get_functiondef` que exige el
      `FOR UPDATE` (PGlite tiene una sola conexion).
- [ ] T-11 Migracion `supabase/migrations/20261207100000_comunidades_organizadores.sql`
      (ASCII, idempotente, `lock_timeout`, `DO $verify$` al final): tablas (con
      `community_post_pins`), columnas de organizador, RLS sin grants de cliente,
      triggers del veto, RPC de
      invitaciones, eventos, asistencias, fijadas, organizador, expulsion, vetos y
      numeros, topes en `comunidades_limite`, grants por funcion (`authenticated` o
      `service_role`) y `notify pgrst, 'reload schema'`.
- [ ] T-12 Reversion `docs/rollback/20261207100000_comunidades_organizadores_rollback.sql`
      y prueba en PGlite de que aplicar + revertir deja el esquema como estaba.
- [ ] T-13 `apps/web/types/database.types.ts` editado a mano (tablas nuevas no expuestas
      no hacen falta; si las columnas nuevas y las RPC).
- [ ] T-14 Sumar a `.github/workflows/security.yml` las pruebas SQL de comunidades (las
      que pasan en T-03 y la nueva). Si alguna vieja falla en master, arreglarla o
      documentarla aparte antes de sumarla.

## FASE 2 - Compartido

- [ ] T-20 Validadores Zod en `packages/shared` (invitacion, evento, expulsion) con los
      mismos limites que la base.
- [ ] T-21 Utilidades con prueba: hora de Puebla (DD/MM/YYYY y 12 h), archivo `.ics`
      (escapes, `UID`, `DTSTAMP`, zona), enlace de Google Calendar y enlace de "Como
      llegar".
- [ ] T-22 Limpieza del token para Sentry en `lib/observability` (URL, breadcrumbs y
      nombre de transaccion), con prueba.

## FASE 3 - App (375 px primero)

- [ ] T-30 `/comunidades/unirse/[token]`: vista previa del servidor, `noindex`,
      `Referrer-Policy: no-referrer`, flujo con y sin sesion (`?next=`), mensajes de
      enlace caducado, revocado, agotado y no disponible.
- [ ] T-31 Administrar > Invitar: crear, copiar, WhatsApp, QR (PNG en la web; en la app,
      grande en pantalla y "Abrir imagen" con `@capacitor/browser`), lista con usos y
      caducidad, revocar.
- [ ] T-32 Eventos: crear y editar en hoja inferior (fecha, hora, lugar con
      `LocationPicker`, foto, cupo), cancelar, lista `/comunidades/[id]/eventos`, pagina
      del evento, "Asistire", asistentes para el mando, calendario (`.ics` y Google en la
      web; solo Google en la app) y "Como llegar".
- [ ] T-33 Muro: tarjeta del proximo evento arriba, tarjeta del evento dentro de su
      publicacion (`eventos_de_publicaciones`), fijadas arriba, "Fijar" y "Quitar de
      fijadas" en el menu.
- [ ] T-34 Administrar > Miembros: sacar, vetar, lista de vetados, quitar veto y padron
      paginado mas alla de 200.
- [ ] T-35 Administrar > Numeros.
- [ ] T-36 Cabecera: insignia y "Organiza" para verificadas; nombre largo sin desbordar.
- [ ] T-37 `/admin/comunidades`: buscar y verificar o quitar, solo admin.
- [ ] T-38 Avisos `comunidad_evento` en `notificaciones/notification-list.tsx`.
- [ ] T-39 Arreglos: texto de "1 km" en `fundar-drawer.tsx` y en `errores.ts`.

## FASE 4 - Revision y PR

- [ ] T-40 `codex-review-loop` hasta 3 iteraciones, con reporte final.
- [ ] T-41 `pnpm lint`, `pnpm type-check`, pruebas y `pnpm build` locales en verde.
- [ ] T-42 Revision a 375 x 812 y 1280 x 800 con datos de prueba locales.
- [ ] T-43 Commit (ASCII), push y PR sin merge. Esperar la CI; "Production database
      types" queda en rojo hasta T-50.

## FASE 5 - Produccion

- [ ] T-50 **Pedro**: `node scripts/apply-migration.mjs
      supabase/migrations/20261207100000_comunidades_organizadores.sql --dry-run`, luego
      aplicar fuera de las 09:00 UTC.
- [ ] T-51 Bajar el artefacto `database-types-production` de la CI y subirlo tal cual si
      difiere del archivo editado a mano.
- [ ] T-52 **Pedro**: merge cuando la CI este en verde.
- [ ] T-53 Revision en produccion a 375 px con una comunidad de prueba del equipo y
      Sentry durante 24 h.
- [ ] T-54 **Pedro** (o un admin): verificar la comunidad del primer organizador.

## Despues

- La simulacion con las cuentas de Tabasco va en su propio change, cuando Pedro decida
  donde correrla.
- `/opsx:archive` cuando la fase 1 lleve una semana en produccion sin incidentes.
