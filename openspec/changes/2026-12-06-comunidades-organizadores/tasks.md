# Tasks - Comunidades para organizadores (fase 1)

> Rama `claude/comunidades-organizadores-4ed4af`, base `master` `df021126`. Pedro firmo
> `proposal.md` y `design.md` el 6-dic. El detalle de cada tarea (archivos, firmas y
> pruebas) esta en `plan.md`. Lo que necesita produccion, un telefono o una decision
> queda marcado **Pedro**.
>
> Las fases 0 a 4 entraron a master con el #156 y la 6 tambien esta en vivo.
>
> **Estado al 28-dic-2026.** Las fases 1, 2 y 3 estan marcadas porque lo que nombran existe en el
> codigo de `master`; hoy no se volvieron a correr sus pruebas. T-00 a T-03 y T-40 a T-42 eran pasos previos a unir el #156: ya no se hacen, y se
> quedan sin marcar porque no dejaron constancia. Lo que de verdad falta es T-53 y T-54. Las
> pruebas de T-10 quedaron repartidas en `scripts/test-comunidades-*-sql.ts`. Las casillas de
> `plan.md` son los pasos de cada tarea y no se llevan al dia: manda este archivo.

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

- [x] T-10 Prueba primero: `scripts/test-comunidades-organizadores-sql.ts` con PGlite,
      con los shims de `scripts/test-community-identity-sql.ts` y roles reales
      (`SET ROLE authenticated` + `request.jwt.claims`). Debe fallar antes de T-11.
      Cubre todos los escenarios de `specs/communities/spec.md`. Los dos casos "a la
      vez" van en secuencia mas una lectura de `pg_get_functiondef` que exige el
      `FOR UPDATE` (PGlite tiene una sola conexion).
- [x] T-11 Migracion `supabase/migrations/20261214120000_comunidades_organizadores.sql`
      (ASCII, idempotente, `lock_timeout`, `DO $verify$` al final): tablas (con
      `community_post_pins`), columnas de organizador, RLS sin grants de cliente,
      triggers del veto, RPC de
      invitaciones, eventos, asistencias, fijadas, organizador, expulsion, vetos y
      numeros, topes en `comunidades_limite`, grants por funcion (`authenticated` o
      `service_role`) y `notify pgrst, 'reload schema'`.
- [x] T-12 Reversion `docs/rollback/20261214120000_comunidades_organizadores_rollback.sql`
      y prueba en PGlite de que aplicar + revertir deja el esquema como estaba.
- [x] T-13 `apps/web/types/database.types.ts` editado a mano (tablas nuevas no expuestas
      no hacen falta; si las columnas nuevas y las RPC).
- [x] T-14 Sumar a `.github/workflows/security.yml` las pruebas SQL de comunidades (las
      que pasan en T-03 y la nueva). Si alguna vieja falla en master, arreglarla o
      documentarla aparte antes de sumarla.

## FASE 2 - Compartido

- [x] T-20 Validadores Zod en `packages/shared` (invitacion, evento, expulsion) con los
      mismos limites que la base.
- [x] T-21 Utilidades con prueba: hora de Puebla (DD/MM/YYYY y 12 h), archivo `.ics`
      (escapes, `UID`, `DTSTAMP`, zona), enlace de Google Calendar y enlace de "Como
      llegar".
- [x] T-22 Limpieza del token para Sentry en `lib/observability` (URL, breadcrumbs y
      nombre de transaccion), con prueba.

## FASE 3 - App (375 px primero)

- [x] T-30 `/comunidades/unirse/[token]`: vista previa del servidor, `noindex`,
      `Referrer-Policy: no-referrer`, flujo con y sin sesion (`?next=`), mensajes de
      enlace caducado, revocado, agotado y no disponible.
- [x] T-31 Administrar > Invitar: crear, copiar, WhatsApp, QR (PNG en la web; en la app,
      grande en pantalla y "Abrir imagen" con `@capacitor/browser`), lista con usos y
      caducidad, revocar.
- [x] T-32 Eventos: crear y editar en hoja inferior (fecha, hora, lugar con
      `LocationPicker`, foto, cupo), cancelar, lista `/comunidades/[id]/eventos`, pagina
      del evento, "Asistire", asistentes para el mando, calendario (`.ics` y Google en la
      web; solo Google en la app) y "Como llegar".
- [x] T-33 Muro: tarjeta del proximo evento arriba, tarjeta del evento dentro de su
      publicacion (`eventos_de_publicaciones`), fijadas arriba, "Fijar" y "Quitar de
      fijadas" en el menu.
- [x] T-34 Administrar > Miembros: sacar, vetar, lista de vetados, quitar veto y padron
      paginado mas alla de 200.
- [x] T-35 Administrar > Numeros.
- [x] T-36 Cabecera: insignia y "Organiza" para verificadas; nombre largo sin desbordar.
- [x] T-37 `/admin/comunidades`: buscar y verificar o quitar, solo admin.
- [x] T-38 Avisos `comunidad_evento` en `notificaciones/notification-list.tsx`.
- [x] T-39 Arreglos: texto de "1 km" en `fundar-drawer.tsx` y en `errores.ts`.

## FASE 4 - Revision y PR

- [ ] T-40 `codex-review-loop` hasta 3 iteraciones, con reporte final.
- [ ] T-41 `pnpm lint`, `pnpm type-check`, pruebas y `pnpm build` locales en verde.
- [ ] T-42 Revision a 375 x 812 y 1280 x 800 con datos de prueba locales.
- [x] T-43 Commit (ASCII), push y PR sin merge. Esperar la CI; "Production database
      types" queda en rojo hasta T-50.

## FASE 5 - Produccion

- [x] T-50 **Pedro**: `node scripts/apply-migration.mjs
      supabase/migrations/20261214120000_comunidades_organizadores.sql --dry-run`, luego
      aplicar fuera de las 09:00 UTC. Hecho: la version esta en el historial de produccion.
- [x] T-51 Bajar el artefacto `database-types-production` de la CI y subirlo tal cual si
      difiere del archivo editado a mano. Hecho en el #167 (17-dic).
- [x] T-52 **Pedro**: merge cuando la CI este en verde. Hecho: #156 (15-dic).
- [ ] T-53 Revision en produccion a 375 px con una comunidad de prueba del equipo y
      Sentry durante 24 h.
- [ ] T-54 **Pedro** (o un admin): verificar la comunidad del primer organizador.

> La reversion de `20261214120000` ya no se corre sola: devuelve `delete_user_data` a como
> estaba antes de `20261215200000` y `20261217090500`, y quita funciones por su firma
> anterior. Si algo falla se revierte la web, no la base; para revertir la base hay que
> rehacer antes ese archivo a partir de los cuerpos vivos.

## FASE 6 - Cierre sobre master (21-dic)

> Lo aprobado el 14-dic que no alcanzo a entrar en el #156. Rama
> `claude/comunidades-cierre-20261221`, base `master` `e287fff7`.

- [x] T-60 Migracion `20261221234500_comunidades_indices_y_cursores.sql`, con su reversion
      en `docs/rollback` y `scripts/test-comunidades-indices-cursores-sql.ts`: un indice
      que empieza por cada llave foranea de una columna, asistentes y vetados por paginas
      (fecha, persona) y el sello de la rechazada al sacar a alguien.
- [x] T-61 Web: asistentes y vetados piden la pagina siguiente con el par (fecha,
      persona); limite propio y saneo de rutas de `/comunidades/unirse`; los botones de
      Miembros e Invitar se recuperan de una llamada que no llega, e Invitar lleva
      Reintentar; la direccion del evento sigue al punto del mapa, y lo que se escribe
      despues de moverlo se queda.
- [x] T-62 Ensayo en staging (Postgres 17.6): revertir, aplicar, prueba de humo, revertir y
      volver a aplicar. Hecho el 21-dic: 56 comprobaciones, 0 fallos. Despues solo cambio
      el numero del archivo, para que sea mayor que el de la ultima aplicada en produccion.
- [x] T-63 PR en borrador con la CI en verde, salvo los tipos.
- [x] T-64 **Pedro**: aplicar `20261221234500` en produccion ANTES del merge. La web nueva
      manda argumentos que la base anterior no recibe; las llamadas de la web anterior
      siguen valiendo con la base nueva.
- [x] T-65 **Pedro**: volver a correr "Production database types" y hacer el merge poco
      despues de aplicar.

## Despues

- La simulacion con las cuentas de Tabasco va en su propio change, cuando Pedro decida
  donde correrla.
- `/opsx:archive` cuando la fase 1 lleve una semana en produccion sin incidentes.
