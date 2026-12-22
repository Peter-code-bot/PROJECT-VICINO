# Comunidades para organizadores (fase 1) - Plan de implementacion

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Objetivo:** dar a los organizadores de eventos y mercados lo que necesitan dentro de su
comunidad de VICINO: enlaces de invitacion con QR, eventos con asistencia, hasta 3 avisos
fijados, insignia de organizador verificado, sacar y vetar miembros, y numeros basicos.

**Arquitectura:** una sola migracion agrega seis tablas sin grants de cliente, tres
columnas en `communities` y 22 RPC `SECURITY DEFINER`. El veto y el conteo de asistentes
los garantizan triggers en la base, y canjear un enlace reutiliza las puertas de entrada
que ya existen, asi que se aplican las mismas reglas que hoy. La web llama todo desde
Server Actions con el patron de `comunidades/actions.ts`; lo que ve alguien sin sesion
sale del servidor con una RPC solo de `service_role`. Todo se prueba primero: SQL en
PGlite con las funciones reales de comunidades, y utilidades con `node:test`.

**Stack:** Next.js 16 (App Router), React 19, TypeScript, Tailwind v4, Supabase Postgres
(RLS y RPC), PGlite 0.5.8, `node:test` + `tsx`, Zod 4 (`@vicino/shared`), `qrcode` 1.5.4,
Capacitor 8 (`@capacitor/browser`), Sentry.

**Spec:** `openspec/changes/2026-12-06-comunidades-organizadores/`: `proposal.md`,
`design.md`, `specs/communities/spec.md` y `tasks.md`, firmados por Pedro el 6-dic. Este
plan dice como; la spec dice que y por que, y quien ejecuta lee los dos. El plan vive
aqui y no en `docs/superpowers/plans/` para que el change quede junto. Los textos de
interfaz van aqui sin acentos; en el codigo van con sus acentos.

## Restricciones globales

De `design.md`, tal cual:

- `anon` sigue en cero: ninguna tabla ni RPC nueva le da nada. Lo que vea alguien sin
  sesion sale del servidor con una RPC solo de `service_role`, como las vistas previas
  de invitado del home (`20261004041500`).
- Toda escritura va por RPC `SECURITY DEFINER` con `search_path` fijo. Las tablas nuevas
  llevan RLS y ningun grant a `anon` ni a `authenticated`.
- No se cambia el `RETURNS` ni la firma de ninguna RPC existente (evita DROP + CREATE y
  el PGRST203). Lo que haga falta leer de mas sale por RPC nuevas.
- Las cuentas ocultas (`profiles.is_hidden`, incluidas las sinteticas de Tabasco) siguen
  ocultas: no entran, no publican y no aparecen en listas nuevas.
- SQL ASCII, idempotente, con `lock_timeout`, bloque `DO $verify$` al final y comentarios
  en espanol. Llaves `pg_advisory_xact_lock` con el patron `comunidad:<accion>:<id>`.
- Fechas y horas del producto en `America/Mexico_City` (Puebla, UTC-6 todo el ano),
  formato DD/MM/YYYY.

Del repo:

- El repo es publico: nada de nombres de organizadores, correos ni UUID de cuentas reales
  en codigo, pruebas, migraciones ni documentos.
- Produccion es solo lectura. La migracion la aplica Pedro (T-50); el merge lo decide el.
- La migracion no lleva `BEGIN`/`COMMIT`: `scripts/apply-migration.mjs` la envuelve.
- Mensajes de error de la base en ASCII; su version con acentos va en `ACENTUADO` (o
  `ACENTUADO_CON_NUMERO`) de `apps/web/lib/comunidades/errores.ts`.
- Nombres visibles de personas con `profile_public_name(nombre, es_vendedor, seller_type,
  nombre_negocio)` (una sola identidad visible, `20261003213000`).
- Commits en ASCII, `tipo: descripcion`, terminados en
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `pnpm build` local antes de
  cada push.
- Interfaz a 375 px primero; revisar tambien a 1280 px.
- Next 16 no es el de siempre (`apps/web/AGENTS.md`): antes de escribir una pagina, una
  ruta o una Server Action, leer la guia que toque en `apps/web/node_modules/next/dist/docs/`.
- Orden de llaves y filas, para no cruzar bloqueos (40P01). Es un solo orden (membresia,
  fila del enlace, mando, publicacion del hilo, filas de evento, `communities`); cada RPC toma solo los pasos
  que necesita:
  - Enlaces: primero `comunidad:membresia:<usuario>`, luego la fila del enlace
    (`FOR UPDATE`) y al final `comunidad:mando:<comunidad>`. Ninguna RPC nueva toma la
    llave de mando y despues una fila de enlace.
  - Eventos: `comunidad:membresia:<usuario>` -> `comunidad:mando:<comunidad>` (si la RPC
    la toma) -> la fila de la publicacion del hilo, si la RPC la va a escribir
    (`FOR NO KEY UPDATE`) -> filas de evento (`FOR UPDATE`) -> solo entonces lo que bloquea la fila de
    `communities` (alta o baja de miembro; alta, baja u ocultar una publicacion). Ninguna
    RPC nueva toma la llave de mando despues de bloquear una fila de evento. Asi lo hacen
    ya borrar una publicacion (bloquea la publicacion, luego el evento por la FK del hilo y
    al final `communities` por el contador de publicaciones), ocultarla o restaurarla (lo
    mismo, con el evento por el trigger BEFORE `evento_sigue_moderacion_del_hilo`) y salir
    de la comunidad (`asistencias_sueltas_al_salir` corre antes
    que `comunidad_cuenta_miembros`). `delete_user_data` todavia va al reves (escribe
    `communities` antes que publicaciones y eventos); la Tarea 9 la reordena.

## Foco de revision

Lo que la spec implica pero ningun escenario prueba, y que mas le pegaria a una persona.
Cada linea tiene su prueba en la tarea indicada.

1. Alguien sin cuenta abre el enlace, crea su cuenta (codigo por correo y completar
   perfil) y tiene que volver a la invitacion para unirse con un toque, no al inicio.
   Prueba en Tarea 12.
2. Doble toque en "Asistire" o "Unirme" con red lenta: la persona queda asistiendo o
   dentro; nunca se desmarca sola. Pruebas en Tareas 3 y 4.
3. Otro moderador edita un evento cuya foto subio alguien mas, o cuyo creador ya no esta:
   la edicion pasa; la foto solo se valida cuando cambia. Prueba en Tarea 5.
4. Quien iba a un evento sale de la comunidad, lo sacan o borra su cuenta:
   `asistentes_count` sigue igual al numero real y deja de recibir avisos de cambio.
   Pruebas en Tareas 2, 4, 8 y 9.
5. Un telefono en otra zona horaria y un `.ics` con acentos, emoji, comas y una
   descripcion larga: la hora sale en Puebla y el archivo se importa intacto (escapes,
   CRLF y lineas plegadas a 75 bytes sin partir un caracter). Prueba en Tarea 11.

## Decisiones de este plan

Las tome al planear; Pedro puede corregirlas. Lo demas esta en `design.md`.

- Las pruebas SQL cargan en PGlite las definiciones reales de las funciones de
  comunidades, sacadas de las migraciones, sobre tablas escritas a mano con el DDL
  vigente. Van en ocho archivos chicos y no en uno.
- Canjear reutiliza `alternar_membresia_comunidad` y `solicitar_union_comunidad`, y toma
  primero la llave `comunidad:membresia:<usuario>`, la misma que esas puertas.
- `alternar_asistencia_evento` recibe el estado deseado (`p_asistir`), asi un doble toque
  no desmarca.
- Los avisos a muchos miembros salen de una sola sentencia
  (`comunidad_notifica_varios`), con el mismo `INSERT` que `comunidad_notifica`, para no
  abrir una subtransaccion por miembro.
- `asistentes_count` lo mantiene un trigger, y salir de la comunidad (por la puerta que
  sea) suelta las asistencias a eventos futuros.
- La moderacion del hilo se guarda en el evento (`oculto_por_moderacion`, que un trigger
  copia de `is_hidden` del hilo) y no se lee del hilo: asi "la moderacion oculta el hilo,
  alguien lo borra y el evento vuelve" queda cerrado sin trigger de borrado (D3).
- Un evento empieza en el futuro y a lo mas a 365 dias. Sin hora de fin, termina 4 h
  despues de empezar: eso decide "ya paso", el cierre de asistencia y el fin en el
  calendario. No se edita un evento cancelado o que ya paso, y el cupo no baja de los que
  ya van.
- Un miembro que ya esta dentro y abre cualquier enlace (aunque este revocado) recibe
  `ya_eras_miembro` y entra a la comunidad.
- La vista previa del enlace muestra la foto de la comunidad aunque sea privada: quien
  tiene el enlace ya fue invitado.
- `/comunidades/unirse` entra a las rutas publicas de `acceso-invitado.ts`. Sin eso el
  proxy manda a quien no tiene sesion al login antes de ver la invitacion.
- El arreglo del "1 km": desde `20260916140000` mover el centro ya no tiene limite de
  distancia, asi que el cajon de fundar dice "podras mover el centro despues" y sale de
  `errores.ts` la frase del centro que ya no se lanza. Las dos frases de "1 km entre tus
  comunidades" siguen, porque esa regla sigue.
- El padron mas alla de 200 se pagina en la app (lectura REST que ya existe, por
  `joined_at, user_id`); no hace falta SQL.
- En el muro unificado del inicio la publicacion de un evento se ve como texto (su
  titulo); la tarjeta del evento va en el muro de la comunidad.
- La revision a 375 px se hace con la web local contra vicino-staging, con
  `scripts/staging/`. Aplicar alla la migracion necesita el OK de Pedro.

## Mensajes de la base

Texto exacto en SQL (ASCII), con su codigo. Los que ya existen se reutilizan tal cual.

| Mensaje | Codigo |
|---|---|
| `Necesitas iniciar sesion.` (existe) | 42501 |
| `Tu cuenta esta suspendida.` (existe) | 42501 |
| `Esa comunidad no esta disponible.` (existe) | P0002 |
| `No puedes unirte a esa comunidad.` (existe) | 42501 |
| `Ubicacion invalida.` (existe) | 22023 |
| `Esa publicacion ya no esta disponible.` (existe) | P0002 |
| `Solo quien administra la comunidad puede hacer esto.` | 42501 |
| `Este enlace no existe o ya no esta disponible.` | P0002 |
| `Este enlace ya caduco. Pide uno nuevo a quien te lo compartio.` | P0002 |
| `Este enlace ya no esta activo. Pide uno nuevo a quien te lo compartio.` | P0002 |
| `Este enlace ya se uso todas las veces permitidas. Pide uno nuevo a quien te lo compartio.` | P0002 |
| `Caducidad invalida: elige 7, 30, 90 o 365 dias.` | 22023 |
| `El tope de usos va de 1 a 5000.` | 22023 |
| `Ya hay % enlaces activos. Revoca alguno para crear otro.` | 23514 |
| `Ya se crearon % enlaces hoy en esta comunidad. Intentalo manana.` | 23514 |
| `El titulo debe tener entre 3 y 120 caracteres.` | 22023 |
| `La descripcion no puede pasar de 2000 caracteres.` | 22023 |
| `El evento debe empezar en el futuro.` | 22023 |
| `El evento no puede ser dentro de mas de un ano.` | 22023 |
| `El fin debe ser despues del inicio y a lo mas 14 dias despues.` | 22023 |
| `El lugar debe tener entre 3 y 120 caracteres.` | 22023 |
| `La direccion no puede pasar de 200 caracteres.` | 22023 |
| `Foto invalida.` | 22023 |
| `El cupo va de 1 a 100000.` | 22023 |
| `Ya van % personas: el cupo no puede ser menor.` | 22023 |
| `Esta comunidad ya creo % eventos hoy. Intentalo manana.` | 23514 |
| `Ya hay % eventos proximos en esta comunidad.` | 23514 |
| `Ese evento no esta disponible.` | P0002 |
| `Ese evento ya paso.` | 22023 |
| `Ese evento esta cancelado.` | 22023 |
| `Unete a la comunidad para asistir.` | 42501 |
| `Ya no hay lugares para este evento.` | 23514 |
| `Solo se pueden fijar publicaciones, no comentarios.` | 22023 |
| `Ya hay % publicaciones fijadas. Quita una para fijar otra.` | 23514 |
| `Solo un admin de VICINO puede verificar comunidades.` | 42501 |
| `Esa comunidad no tiene dueno.` | 22023 |
| `No puedes sacar tu propia cuenta.` | 22023 |
| `Un moderador solo puede sacar a miembros.` | 42501 |
| `Esa persona no es miembro de la comunidad.` | P0002 |

Avisos (`comunidad_evento`, `data` = `{community_id, event_id, accion}`; la fecha con
`to_char(x AT TIME ZONE INTERVAL '-06:00', 'DD/MM/YYYY, FMHH12:MI a.m.')`, que da
`24/12/2026, 7:30 p.m.`):

| accion | titulo | mensaje |
|---|---|---|
| `nuevo` | `Evento nuevo en <comunidad>` | `<titulo>: <fecha> en <lugar>` |
| `cambio` | `Cambio en un evento de <comunidad>` | `<titulo>: ahora es el <fecha> en <lugar>` |
| `cancelado` | `Evento cancelado en <comunidad>` | `<titulo> (<fecha>) fue cancelado.` |

## Lo que ya existe

Leido el 6-dic. Abreviaturas de `supabase/migrations/`: base = `20260912200000`, vis =
`20260912230000`, corr = `20260912240000`, img = `20260916140000`, cat =
`20261014054500`, tienda = `20261003213000`.

- `comunidades_limite(p_clave text) returns integer`, img:278, plpgsql `immutable`,
  `search_path ''`, grant solo a `authenticated`; clave desconocida -> 22023. Sus 20
  claves: `comunidades_fundadas_vivas` 3, `comunidades_fundadas_24h` 1,
  `separacion_propias_metros` 1000, `membresias_vivas` 20, `membresias_altas_24h` 10,
  `publicaciones_24h` 10, `comentarios_24h` 60, `reacciones_24h` 300,
  `descripciones_24h` 10, `pagina_muro` 30, `pagina_descubrir` 30,
  `radio_descubrir_metros` 5000, `solicitudes_union_24h` 10, `moderadores_por_comunidad`
  5, `centros_24h` 2, `centro_radio_metros` 1000, `pagina_solicitudes` 30,
  `moderadores_24h` 10, `imagenes_por_publicacion` 4, `ruta_imagen_caracteres` 512.
- Ayudantes (sql, stable, definer): `es_miembro_de_comunidad(uuid)` base:748 y
  `es_moderador_de_comunidad(uuid)` base:819 (miran `auth.uid()`; moderador = owner o
  moderator activo); `hay_bloqueo_con(uuid)` base:887 (sin grant: solo desde definer);
  `autor_vetado_para_mi(uuid)` base:902 (suspension o bloqueo: no es el veto nuevo);
  `comunidad_bloqueo_con_mando(uuid, uuid)` corr:219; `solicitud_aceptada_vigente(uuid,
  uuid)` corr:242 (ultima resuelta por `resolved_at desc nulls last, id desc`);
  `puedo_ver_publicacion(uuid)` vis:460; `comunidad_traspasa_mando(uuid, uuid)` base:1199;
  `community_post_imagenes_validas(text[], uuid, uuid)` img:602 (ruta
  `<community_id>/<autor>/...`, <= 512, sin `..`); `profile_public_name(text, boolean,
  text, text)` tienda:4; `has_role(uuid, app_role)` (en produccion con guarda,
  `20261118130000`); `vicino_guard.cuenta_suspendida()` y
  `vicino_guard.bloqueados_conmigo()`.
- `comunidad_notifica(p_user_id uuid, p_tipo text, p_titulo text, p_mensaje text, p_data
  jsonb) returns void`, vis:495: `INSERT INTO public.notifications (user_id, tipo, titulo,
  mensaje, data, leida, created_at) VALUES (..., COALESCE(p_data,'{}'), false, now())`;
  traga errores con `RAISE WARNING`. `notifications.tipo` no tiene CHECK.
- Puertas: `alternar_membresia_comunidad(uuid) returns jsonb` corr:510 (llaves
  `comunidad:membresia:<usuario>` y luego `comunidad:mando:<comunidad>`; devuelve
  `{soy_miembro, miembros_count, archivada}`; en privada sin pase lanza 42501; si ya es
  miembro, SALE). `solicitar_union_comunidad(uuid, text) returns jsonb` corr:637
  (devuelve `{id, status, community_id, created_at, repetida}`; con pase vigente lanza
  22023 "Ya te aceptaron..."). `resolver_solicitud_union(uuid, boolean)` corr:308.
  `publicar_en_comunidad(uuid, text, uuid, text[])` img:703.
  `eliminar_publicacion_comunidad(uuid)` base:3348 (borrado duro; el autor puede aunque
  ya no mande).
- Lecturas: `feed_muro_comunidad` img:882 devuelve `(id, community_id, community_nombre,
  community_es_privada, author_id, author_nombre, author_foto, author_trust_level, cuerpo,
  imagenes, created_at, likes_count, comentarios_count, le_di_like)`.
  `detalle_comunidad` cat:160: ve la comunidad quien es miembro, el dueno, o cualquiera
  con sesion si esta viva y no hay bloqueo con el dueno.
- Tablas (DDL vigente): `community_join_requests` vis:277 (`status` in pendiente,
  aceptada, rechazada, cancelada; sin CHECK que ate `status` con `resolved_*`; unico de
  pendiente por persona y comunidad). `community_posts` base:301 (GRANT SELECT de tabla;
  unico `(id, community_id)`; CHECK de imagenes y de cuerpo <= 1500; ningun trigger
  impide UPDATE). `community_members` base:250 (PK `(user_id, community_id)`; trigger
  `comunidad_cuenta_miembros`). `communities` con grants por columna (base:1696, vis:192).
- `delete_user_data` vis:2064: traspasa el mando, borra likes, publicaciones,
  solicitudes, membresias y cuota, y al final borra `profiles`: las FK `cascade` y
  `set null` nuevas hacen el resto.
- Storage: `community-media` es privado; ruta `<community_id>/<autor>/<archivo>`; lee
  quien puede ver la comunidad (img:1271-1299). `community-photos` para la foto de la
  comunidad (cat:408).
- App: `app/(marketplace)/comunidades/actions.ts` (orden: sesion, rate limit con
  `writeRateLimit`/`readHeavyRateLimit`, validador, RPC, `revalidatePath`; devuelve
  `{ data }` o `{ error }` con `traducirErrorComunidad`); `components/comunidades/admin/
  admin-panel.tsx` (secciones apiladas; hoy un moderador solo ve solicitudes); menu de
  la publicacion en `post-card.tsx:371-415`; tope 200 en `administrar/page.tsx:59` y
  `comunidad-miembros-drawer.tsx:18`; `components/product/bottom-sheet.tsx`;
  `components/map/location-picker.tsx`; enlaces externos como en
  `components/profile/enlaces-negocio.tsx:88`; `qrcode` en `tarjetas/[id]/page.tsx`;
  cabeceras de una ruta de imagen en `app/api/products/[id]/location-map/route.ts`;
  mapa chico con `POST /api/map-preview` (`{ center: { lat, lng }, theme }`);
  `requireAdminPage()`; `components/layout/admin-sidebar.tsx`;
  `notificaciones/notification-list.tsx` (`TIPO_CONFIG` y `getNotificationHref`);
  `lib/observability/saneo-url.ts` (hoy solo limpia la query); `lib/auth/
  acceso-invitado.ts` (`PUBLICAS`); origen publico como en
  `lib/navigation/url-perfil-vendedor.ts`; foto de comunidad firmada con
  `withCommunityPhotos`; fotos del muro con `subirImagenesComunidad` y
  `firmarImagenesComunidad` de `lib/comunidades/media.ts`.

## Mapa de archivos

- Base: `supabase/migrations/20261214120000_comunidades_organizadores.sql`,
  `docs/rollback/20261214120000_comunidades_organizadores_rollback.sql`.
- Pruebas SQL: `scripts/lib/pglite-comunidades.ts` (arnes) y `scripts/test-pglite-
  comunidades.ts`, `scripts/test-comunidades-{base,invitaciones,invitaciones-vista,
  eventos,fijadas,organizador,expulsion,migracion}-sql.ts`.
- Contratos: `packages/shared/src/validators/community-organizadores.ts`,
  `scripts/test-comunidades-organizadores-contratos.ts`,
  `apps/web/types/database.types.ts`, `apps/web/lib/comunidades/tipos.ts`,
  `apps/web/lib/comunidades/errores.ts`.
- Utilidades: `apps/web/lib/comunidades/{invitaciones,copy-invitacion,qr-invitacion,
  miembros}.ts`, `apps/web/lib/comunidades/eventos/{hora-puebla,calendario,como-llegar,
  respuesta-calendario}.ts` y `apps/web/lib/notificaciones/destino.ts`, cada una con su
  `*.test.ts` al lado.
- Server Actions: `apps/web/app/(marketplace)/comunidades/acciones-{invitaciones,
  eventos,muro,miembros}.ts`, `apps/web/app/admin/comunidades/actions.ts`.
- Rutas: `app/(marketplace)/comunidades/unirse/[token]/page.tsx` y `.../qr/route.ts`;
  `app/(marketplace)/comunidades/[id]/eventos/page.tsx`, `.../eventos/[eventId]/
  page.tsx` y `.../eventos/[eventId]/calendario/route.ts`; `app/admin/comunidades/
  page.tsx`.
- Componentes nuevos en `apps/web/components/comunidades/`: `enlace-externo.tsx`,
  `invitacion/`, `eventos/`, `fijadas.tsx`, `proximo-evento.tsx`, `admin/{invitar,
  eventos,miembros,numeros}-seccion.tsx`.
- Se tocan: `detalle-cabecera.tsx`, `muro-comunidad.tsx`, `post-card.tsx`,
  `admin/admin-panel.tsx`, `comunidad-miembros-drawer.tsx`, `fundar-drawer.tsx`,
  `[id]/page.tsx`, `[id]/administrar/page.tsx`, `notification-list.tsx`,
  `admin-sidebar.tsx`, `saneo-url.ts`, `acceso-invitado.ts`, `next.config.ts`,
  `.github/workflows/security.yml`.

---

## Tareas

### Tarea 0: GATE 0 (T-00 a T-03)

**Archivos:** ninguno del repo. Los resultados van a la descripcion del PR y a la nota
de entrega del subchat.

- [ ] **Paso 1:** `git fetch origin master`. Si `FETCH_HEAD` no es `df021126`, hacer
  `git rebase FETCH_HEAD` y anotar la base nueva. Esperado: base anotada (el 6-dic 00:47
  master no se habia movido).
- [ ] **Paso 2 (T-02, produccion solo lectura):** con el MCP de Supabase, `execute_sql`
  solo con `SELECT`:

```sql
select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = any (array['comunidades_limite',
  'alternar_membresia_comunidad','solicitar_union_comunidad','resolver_solicitud_union',
  'comunidad_notifica','solicitud_aceptada_vigente','es_miembro_de_comunidad',
  'es_moderador_de_comunidad','hay_bloqueo_con','puedo_ver_publicacion',
  'eliminar_publicacion_comunidad','delete_user_data','community_post_imagenes_validas',
  'feed_muro_comunidad','detalle_comunidad','comunidad_traspasa_mando','profile_public_name']);
select table_name from information_schema.tables where table_schema = 'public' and table_name in
 ('community_invites','community_invite_redemptions','community_events',
  'community_event_rsvps','community_bans','community_post_pins');
select column_name from information_schema.columns
 where table_schema = 'public' and table_name = 'communities' and column_name like 'organizador%';
select count(*) from public.notifications where tipo = 'comunidad_evento';
```

  Esperado: cada hecho de "Lo que ya existe" se cumple; las 20 claves de
  `comunidades_limite` son las de arriba; cero tablas y columnas con esos nombres; cero
  avisos `comunidad_evento`. Diferencias esperadas: nombres con `profile_public_name`
  (tienda) y la guarda de `has_role`. Cualquier otra diferencia que toque esos hechos:
  parar y avisar a Pedro.
- [ ] **Paso 3 (T-03):** correr y anotar cuales pasan:
  `pnpm exec tsx scripts/test-community-identity-sql.ts`,
  `pnpm exec tsx scripts/test-community-contracts.ts`,
  `pnpm exec tsx --test scripts/test-community-navigation-observer.ts`,
  `pnpm exec tsx scripts/test-home-guest-preview-sql.ts`.
  `scripts/test-community-ui.ts` necesita Chromium de Playwright: correrla solo si esta
  instalado y no sumarla a la CI.

### Tarea 1: Arnes PGlite con las funciones reales de comunidades

**Archivos:**
- Crear: `scripts/lib/pglite-comunidades.ts`
- Prueba: `scripts/test-pglite-comunidades.ts`

**Interfaces:**
- Produce:
  - `extraerFuncion(sql: string, nombre: string): string | null`: la ULTIMA sentencia
    `create [or replace] function <nombre>(` del texto, hasta el cierre de su dollar
    quote y el `;`. Ignora lineas que empiezan con `--`. `nombre` va con esquema
    (`public.x`, `vicino_guard.x`).
  - `extraerTrigger(sql: string, nombre: string): string | null`: la ultima
    `create trigger <nombre>` hasta su `;`.
  - `ARCHIVOS_FUENTE: readonly string[]`: en orden, `20260912100000_bloqueo_bidireccional_
    desde_helper.sql`, `20260912120000_suspension_impide_escribir.sql`, base, `20260912220000`,
    vis, corr, img, tienda, cat. La ultima definicion entre todos gana.
  - `FUNCIONES_REALES: readonly string[]`: punto de partida `vicino_guard.
    bloqueados_conmigo`, `vicino_guard.cuenta_suspendida`, `public.profile_public_name`,
    `es_miembro_de_comunidad`, `mis_comunidades_ids`, `es_moderador_de_comunidad`,
    `hay_bloqueo_con`, `autor_vetado_para_mi`, `comunidad_bloqueo_con_mando`,
    `solicitud_aceptada_vigente`, `comunidad_notifica`, `comunidades_limite`,
    `puedo_ver_publicacion`, `community_post_imagenes_validas`,
    `comunidad_traspasa_mando`, `alternar_membresia_comunidad`,
    `solicitar_union_comunidad`, `resolver_solicitud_union`, `nombrar_moderador_comunidad`,
    `quitar_moderador_comunidad`, `publicar_en_comunidad`,
    `eliminar_publicacion_comunidad`, `feed_muro_comunidad`, `detalle_comunidad`,
    `delete_user_data` y las funciones de los triggers. Se suma lo que las puertas llamen.
  - `TRIGGERS_REALES: readonly string[]`: `comunidad_cuenta_miembros`,
    `comunidad_releva_mando`, `publicacion_nace_limpia`, `publicacion_cuenta`,
    `publicacion_cuenta_likes`, `notificar_comentario_de_comunidad` y
    `bloqueo_cancela_solicitudes_union`. Sin `comunidad_normaliza` (pide PostGIS de verdad)
    ni `publicacion_cierra_sus_reportes` (pide las tablas de reportes).
  - `crearBaseComunidades(): Promise<PGlite>`: roles `anon`, `authenticated`,
    `service_role`; esquemas `auth`, `storage`, `vicino_guard`; `auth.uid()` desde
    `request.jwt.claim.sub`; dominio `geography` como en `test-community-identity-sql.ts`;
    enum `app_role` (`admin`, `moderator`, `user`); tablas con el DDL vigente: `profiles`
    (`id`, `nombre`, `foto`, `trust_level`, `is_hidden`, `es_vendedor`, `seller_type`,
    `nombre_negocio`, `username`), `user_roles`, `user_blocks (blocker_id, blocked_id)`,
    `notifications`, `community_categories`, `communities` (todas sus columnas, sin
    `comunidad_normaliza` ni CHECK de rejilla, con el grant por columna de produccion),
    `community_members`, `community_posts` (con sus CHECK y la FK compuesta),
    `community_post_likes`, `community_post_quota`, `community_join_requests` (CHECK e
    indice unico de pendiente); `has_role` como en el repo; luego, con
    `check_function_bodies = off`, las funciones y triggers de las dos listas.
  - `comoUsuario<T>(db: PGlite, userId: string | null, fn: () => Promise<T>, rol?:
    "authenticated" | "anon" | "service_role"): Promise<T>` (como `asUser`).
  - `esperaError(p: Promise<unknown>, mensaje: RegExp, codigo?: string): Promise<void>`.
  - `nuevoPerfil(db, o?: { oculto?: boolean; nombre?: string }): Promise<string>`;
    `nuevaComunidad(db, ownerId: string, o?: { privada?: boolean; oculta?: boolean;
    archivada?: boolean }): Promise<string>` (con la fila del owner);
    `nuevoMiembro(db, communityId: string, userId: string, rol?: "member" | "moderator"):
    Promise<void>`; `bloquear(db, a: string, b: string)`; `darRol(db, userId: string,
    rol: "admin" | "moderator")`.
  - `MIGRACION_ORGANIZADORES = "supabase/migrations/20261214120000_comunidades_organizadores.sql"`;
    `crearBaseConOrganizadores(): Promise<PGlite>` = base + esa migracion.

- [ ] **Paso 1: escribir la prueba que falla** (`node:test`, una sola PGlite en `before`):

```ts
test("extraerFuncion devuelve la ultima definicion y salta comentarios", ...);
  // texto con dos definiciones de public.f(int) y una tercera comentada -> la segunda; nombre ajeno -> null
test("alternar_membresia_comunidad real: entra a una publica", ...);
  // -> { soy_miembro: true, miembros_count: 2 }
test("publicar_en_comunidad y feed_muro_comunidad reales", ...);
  // un miembro publica "hola" -> el muro devuelve 1 fila con cuerpo "hola"
test("solicitar_union_comunidad real en una privada avisa al dueno", ...);
  // status "pendiente"; 1 aviso comunidad_solicitud para el owner
test("anon no lee community_members", ...); // /permission denied/
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-pglite-comunidades.ts`. Esperado:
  FAIL, no existe `scripts/lib/pglite-comunidades.ts`.
- [ ] **Paso 3:** implementar el arnes. La cabecera del archivo dice que las funciones que
  `20261003213000` reescribio en produccion se cargan aqui en su version previa: solo
  cambia el nombre del autor.
- [ ] **Paso 4:** misma orden. Esperado: PASS 5/5.
- [ ] **Paso 5:** `git commit -m "test: arnes PGlite con las funciones reales de comunidades"`.

### Tarea 2: Migracion, parte 1: tablas, topes y veto en la base

**Archivos:**
- Crear: `supabase/migrations/20261214120000_comunidades_organizadores.sql`
- Prueba: `scripts/test-comunidades-base-sql.ts`

**Interfaces:**
- Consume: Tarea 1 (`crearBaseConOrganizadores`, fixtures, `esperaError`).
- Produce:
  - Cabecera: `SET LOCAL lock_timeout = '5s';` y un `DO $preflight$` que exige con
    `to_regprocedure` las funciones de "Lo que ya existe" que la migracion usa.
  - Tablas de D1 con `create table if not exists`, RLS activada, `revoke all ... from
    public, anon, authenticated` y sin policies. Restricciones:
    - `community_invites`: `token` unico con CHECK `~ '^[0-9a-f]{64}$'`; `max_usos` null
      o 1-5000; `usos >= 0` y `usos <= max_usos` si hay tope; `entra_directo` default
      true; indice `(community_id, created_at desc)`.
    - `community_invite_redemptions`: PK `(invite_id, user_id)`; `resultado` in
      `miembro`, `solicitud`; indice `(user_id)`.
    - `community_events`: los CHECK de D1 (titulo 3-120 tras `btrim`; descripcion
      `not null default ''` <= 2000; fin null o > inicio y <= inicio + 14 dias; lugar
      3-120; direccion <= 200; lat y lng los dos o ninguno, en rango; cupo null o
      1-100000; `asistentes_count >= 0`; `foto_path` <= 512). FK
      `(post_id, community_id)` a `community_posts (id, community_id)` con
      `ON DELETE SET NULL (post_id)`. Indices `(community_id, inicia_at) where
      cancelado_at is null`, `(community_id, created_at desc)` y unico `(post_id) where
      post_id is not null`.
    - `community_event_rsvps`: PK `(event_id, user_id)`; indice `(user_id)`.
    - `community_bans`: PK `(community_id, user_id)`.
    - `community_post_pins`: PK `post_id`; FK `(post_id, community_id)` a
      `community_posts (id, community_id)` `on delete cascade`; indice `(community_id)`.
  - `communities`: `add column if not exists organizador_id`, `organizador_verificado_at`,
    `organizador_verificado_por` (FK `set null`); sin grants.
  - `comunidades_limite`: las 20 claves con sus valores, mas `invitaciones_vigentes` 10,
    `invitaciones_24h` 20, `eventos_24h` 5, `eventos_proximos` 30, `fijadas` 3,
    `aviso_cambio_minutos` 60. Misma firma, `immutable`, `search_path ''`, grant a
    `authenticated`.
  - Triggers (funciones plpgsql `security definer`, `search_path ''`, sin grant):
    - `comunidad_veto_membresia` BEFORE INSERT OR UPDATE OF `left_at` ON
      `community_members` -> `comunidad_veto_bloquea_membresia()`: si `NEW.left_at` es
      nulo, `(TG_OP = 'INSERT' or OLD.left_at is not null)` y hay fila en
      `community_bans` -> `No puedes unirte a esa comunidad.` 42501.
    - `comunidad_veto_solicitud` BEFORE INSERT OR UPDATE OF `status` ON
      `community_join_requests` -> `comunidad_veto_bloquea_solicitud()`: si `NEW.status`
      in (`pendiente`, `aceptada`), cambio de estado o insert, y hay veto -> mismo
      mensaje y codigo.
    - `evento_cuenta_asistentes` AFTER INSERT OR DELETE ON `community_event_rsvps` ->
      `comunidad_evento_cuenta_asistentes()`: +1 / -1 en `asistentes_count` (nunca bajo 0).
    - `asistencias_sueltas_al_salir` AFTER UPDATE OF `left_at` ON `community_members`
      WHEN `OLD.left_at IS NULL AND NEW.left_at IS NOT NULL` ->
      `comunidad_salida_borra_asistencias()`: borra las asistencias de esa persona a
      eventos de esa comunidad que no han terminado. El nombre va antes que
      `comunidad_cuenta_miembros` en orden de bytes, asi corre primero: la salida bloquea
      las filas de evento antes que la de `communities`. La migracion tambien quita, con
      `drop trigger if exists`, el trigger con el nombre que tuvo antes.
  - `comunidad_evento_fin(p_inicia timestamptz, p_termina timestamptz) returns
    timestamptz` (`stable`, porque `timestamptz + interval` lo es; sin grant):
    `coalesce(p_termina, p_inicia + interval '4 hours')`.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("ningun cliente lee ni escribe las tablas nuevas", ...);
  // las 6 tablas, como anon y como authenticated: select/insert -> /permission denied/
test("las columnas de organizador no se leen por REST", ...);
  // has_column_privilege('authenticated','public.communities','organizador_id','SELECT') = false (y las otras dos)
test("comunidades_limite conserva las 20 claves y suma las 6 nuevas", ...);
  // cada clave vieja -> su valor; las nuevas -> 10, 20, 5, 30, 3, 60; 'x' -> 22023
test("veto: alternar_membresia_comunidad no deja entrar", ...);       // /No puedes unirte a esa comunidad/ 42501
test("veto: solicitar_union_comunidad no deja pedir en una privada", ...);
test("veto: resolver_solicitud_union no acepta a un vetado", ...);
  // pendiente creada antes del veto; el owner acepta -> 42501 y la solicitud sigue pendiente
test("veto: insertar directo en community_members tambien falla", ...); // como postgres
test("veto: la rechazada que deja una expulsion si pasa", ...);
test("asistentes_count sigue a las filas", ...); // 2 inserts y 1 delete directos -> 1
test("salir suelta las asistencias futuras y no las pasadas", ...);
  // con alternar_membresia_comunidad: la futura se borra y su conteo baja; la pasada queda
test("salir suelta las asistencias antes de contar miembros", ...);
  // pg_trigger: en los AFTER ROW de UPDATE de community_members, asistencias_sueltas_al_salir
  // va antes que todo trigger que escribe en communities (comunidad_cuenta_miembros incluido)
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-base-sql.ts`. Esperado:
  FAIL, no existe el archivo de la migracion.
- [ ] **Paso 3:** escribir esta parte de la migracion.
- [ ] **Paso 4:** misma orden. Esperado: PASS 11/11. La de la Tarea 1 sigue en verde.
- [ ] **Paso 5:** `git commit -m "feat(db): tablas de organizadores, topes y veto en la base"`.

### Tarea 3: Enlaces de invitacion

**Archivos:**
- Modificar: la migracion (seccion "Invitaciones"; en la seccion 1, la columna
  `community_events.oculto_por_moderacion` y el trigger `evento_sigue_moderacion_del_hilo`)
- Prueba: `scripts/test-comunidades-invitaciones-sql.ts` (enlaces) y
  `scripts/test-comunidades-invitaciones-vista-sql.ts` (vista previa y marca de moderacion
  del evento)

**Interfaces:**
- Consume: Tarea 2 (tablas, topes, veto).
- Produce, en la seccion 1 (D3: si la moderacion oculta el hilo, el evento deja de verse):
  - `community_events.oculto_por_moderacion boolean not null default false`, sin grants
    (la tabla no tiene privilegios de cliente).
  - Trigger `evento_sigue_moderacion_del_hilo`: `BEFORE UPDATE OF is_hidden ON
    community_posts`, `FOR EACH ROW`, `WHEN (old.is_hidden is distinct from
    new.is_hidden)`; funcion del mismo nombre, `security definer`, `search_path` vacio,
    sin grants, que hace `update community_events set oculto_por_moderacion =
    new.is_hidden where post_id = new.id`. Ocultar el hilo baja el evento y restaurarlo lo
    devuelve; borrarlo no toca la marca y sigue sin haber trigger de borrado. Solo la
    moderacion escribe `is_hidden`. Candados: la publicacion, el evento (BEFORE) y al
    final `communities` (el AFTER `publicacion_cuenta`).
- Produce, en la seccion "Invitaciones" (todas plpgsql, `security definer`, `search_path
  'public'`; revoke de `public, anon, authenticated` y grant a `authenticated`, salvo la
  vista):
  - `crear_invitacion_comunidad(p_community_id uuid, p_dias integer default 30,
    p_max_usos integer default null, p_entra_directo boolean default true) returns jsonb`
    -> `{invite_id, token, expira_at}`. Sesion; luego dos llaves, en este orden:
    `comunidad:membresia:<quien crea>` (la que toma sacar a esa persona) y
    `comunidad:invitar:<community_id>`. Con las dos tomadas: cuenta no suspendida; mando;
    comunidad viva. Vigentes = sin revocar, sin caducar y
    sin agotar. El token: dos `gen_random_uuid()` sin guiones. En una comunidad PUBLICA
    guarda `entra_directo = false` diga lo que diga `p_entra_directo`: mientras sea publica
    no cambia nada (canjear entra directo igual), y si despues pasa a privada, cada enlace
    creado mientras era publica crea una solicitud en vez de saltarsela. En una PRIVADA
    guarda `p_entra_directo` tal cual (por omision true). Se decide dentro de la funcion,
    al leer la comunidad, sin tocar el orden de pasos ni de llaves; sin trigger en
    `communities` que voltee los enlaces al cambiar la visibilidad (tomaria la fila de la
    comunidad y despues filas de enlace, al reves que canjear).
  - `revocar_invitacion_comunidad(p_invite_id uuid) returns jsonb` -> `{revocada: true}`;
    mando de esa comunidad; solo actualiza la fila, sin llaves de asesoria; revocar dos
    veces no falla.
  - `invitaciones_de_comunidad(p_community_id uuid) returns table (invite_id uuid, token
    text, created_at timestamptz, expira_at timestamptz, max_usos integer, usos integer,
    entra_directo boolean, revocada_at timestamptz)`: solo mando (42501 si no), las 50 mas
    nuevas.
  - `canjear_invitacion_comunidad(p_token text) returns jsonb` -> `{community_id,
    resultado}` con `resultado` in `miembro`, `solicitud`, `ya_eras_miembro`,
    `ya_habias_solicitado`. En este orden:
    1. sesion; token con otra forma -> `Este enlace no existe...`;
    2. llave `comunidad:membresia:<auth.uid()>`, luego la fila del enlace `FOR UPDATE`
       (no existe -> mismo mensaje);
    3. comunidad oculta o archivada -> `Esa comunidad no esta disponible.`;
    4. ya es miembro -> `ya_eras_miembro` (sin gastar uso, aunque el enlace este revocado);
    5. revocado, caducado -> sus mensajes;
    6. vetado -> `No puedes unirte a esa comunidad.` 42501;
    7. agotado (y sin canje previo de esta persona) -> su mensaje;
    8. publica -> `alternar_membresia_comunidad`; privada con `entra_directo`, pase
       vigente o dueno -> si no tiene pase, su solicitud pendiente pasa a `aceptada` (o se
       inserta una ya aceptada) con `resolved_at = now()` y `resolved_by =
       creada_por`, y luego `alternar_membresia_comunidad`; privada sin entrada directa
       -> `solicitar_union_comunidad(id, null)` (`repetida` -> `ya_habias_solicitado`);
    9. si es su primer canje de ese enlace y el resultado es `miembro` o `solicitud`:
       fila en `community_invite_redemptions` y `usos + 1`.
  - `vista_invitacion_comunidad(p_token text) returns table (estado text, nombre text,
    foto_path text, categoria_id text, es_privada boolean, miembros_count integer,
    organizador_id uuid, organizador_nombre text, evento_titulo text, evento_inicia_at
    timestamptz, evento_lugar text)`: `language sql stable`, revoke de `public, anon,
    authenticated`, grant solo a `service_role`. `estado` in `vigente`, `caducada`,
    `revocada`, `agotada`, `no_disponible` (mismo orden que canjear: no disponible,
    revocada, caducada, agotada). Cero filas si el token no existe o tiene otra forma.
    Organizador solo con la regla de D5. Evento solo si es publica y `vigente`: el
    proximo que no esta cancelado, ni terminado, ni `oculto_por_moderacion`, por los
    datos del propio evento y sin join a su publicacion (un evento cuyo hilo se oculto y
    despues se borro sigue sin salir).

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("el mando crea un enlace y lo vuelve a ver", ...);
  // owner, 30 dias, sin tope -> token /^[0-9a-f]{64}$/, expira_at ~ now()+30d;
  // owner y moderador ven el mismo token; un miembro al crear o listar -> 42501
test("caducidad 7/30/90/365 y tope 1-5000", ...);      // 10 dias, tope 0 y 5001 -> 22023
test("tope de 10 vigentes y de 20 por dia", ...);       // la 11 vigente y la 21 del dia -> 23514
test("canjear en una publica", ...);
  // miembro; usos 1; fila de canje; segunda vez -> ya_eras_miembro y usos sigue en 1
test("privada con entrada directa", ...);
  // miembro sin pendiente; sale y vuelve con alternar_membresia_comunidad
test("privada con solicitud", ...);
  // resultado solicitud; pendiente; no es miembro; aviso comunidad_solicitud al mando
test("quien ya tenia una pendiente y canjea un enlace directo queda aceptado", ...);
  // cero pendientes; su solicitud quedo aceptada; es miembro
test("enlaces que ya no sirven", ...);
  // caducado, revocado, agotado -> sus mensajes; no cambian miembros, solicitudes, canjes ni usos
test("ultimo uso en secuencia y FOR UPDATE", ...);
  // tope 1: el segundo -> mensaje de agotado; pg_get_functiondef contiene 'FOR UPDATE'
test("doble toque en Unirme", ...);                      // dos canjes seguidos -> miembro, ya_eras_miembro; usos 1
test("un vetado no gasta uso", ...);                     // 42501; usos igual
test("canjear aplica las reglas de siempre", ...);
  // cuenta oculta -> suspendida; bloqueo con el dueno -> 42501; 20 vivas -> 23514
// De aqui en adelante, en scripts/test-comunidades-invitaciones-vista-sql.ts:
test("vista previa solo para service_role", ...);
  // anon y authenticated -> /permission denied/; service_role -> estado vigente;
  // token desconocido -> 0 filas; comunidad oculta -> no_disponible
test("la vista previa solo muestra el evento si la comunidad es publica", ...);
  // evento insertado directo: publica -> titulo; privada -> null
test("ocultar el hilo de un evento lo baja de la vista previa", ...);
  // moderate_set_content_hidden -> sale el siguiente evento; oculto_por_moderacion true
test("ocultar el hilo y despues borrarlo no devuelve el evento", ...);
  // eliminar_publicacion_comunidad del hilo oculto -> post_id null, marca true, no sale
test("restaurar el hilo devuelve el evento", ...);
test("la vista previa nunca muestra un evento cancelado ni uno que ya termino", ...);
test("el evento toma la moderacion de su hilo en un trigger BEFORE solo de UPDATE", ...);
  // pg_trigger: ROW, BEFORE, UPDATE OF is_hidden con su WHEN; funcion definer sin grants
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-invitaciones-sql.ts
  scripts/test-comunidades-invitaciones-vista-sql.ts`.
  Esperado: FAIL, `function public.crear_invitacion_comunidad(...) does not exist`.
- [ ] **Paso 3:** escribir la seccion.
- [ ] **Paso 4:** misma orden y las de las Tareas 1 y 2. Esperado: todo PASS.
- [ ] **Paso 5:** `git commit -m "feat(db): enlaces de invitacion de comunidades"`.

### Tarea 4: Eventos: crear, ver y asistir

**Archivos:**
- Modificar: la migracion (seccion "Eventos")
- Prueba: `scripts/test-comunidades-eventos-sql.ts`

**Interfaces:**
- Consume: Tarea 2 (`comunidad_evento_fin`, triggers de asistencia).
- Produce:
  - `comunidad_notifica_varios(p_user_ids uuid[], p_tipo text, p_titulo text, p_mensaje
    text, p_data jsonb) returns integer` (sin grant): un solo `INSERT ... SELECT` sobre
    `unnest(p_user_ids)` sin nulos ni perfiles ocultos, mismas columnas que
    `comunidad_notifica`; un error -> `RAISE WARNING` y 0.
  - `comunidad_ve_eventos(p_community_id uuid) returns boolean` (sin grant): hay sesion,
    la comunidad esta viva, y la persona es miembro activo o la comunidad es publica sin
    bloqueo con el dueno.
  - Filtro de todo evento leido (`eventos_de_comunidad`, `detalle_evento`,
    `eventos_de_publicaciones`, `asistentes_de_evento` y el calendario, que lee
    `detalle_evento`): `comunidad_ve_eventos` y `oculto_por_moderacion = false`, con los
    datos del propio evento y sin join a su publicacion (D3; la marca es de la Tarea 3).
    Sin excepcion para el mando: un evento oculto no lo ve nadie, y cancelarlo sigue
    funcionando (Tarea 5). Los cancelados quedan como dice cada lectura
    (`eventos_de_comunidad` los incluye; `detalle_evento` los devuelve con `cancelado_at`
    para la etiqueta "Cancelado" y el `.ics` cancelado).
  - `crear_evento_comunidad(p_community_id uuid, p_titulo text, p_inicia_at timestamptz,
    p_lugar_nombre text, p_descripcion text default '', p_termina_at timestamptz default
    null, p_lugar_direccion text default null, p_lugar_lat double precision default null,
    p_lugar_lng double precision default null, p_foto_path text default null, p_cupo
    integer default null) returns jsonb` -> `{event_id, post_id}`. Sesion; no suspendida;
    mando; viva; validaciones con los mensajes de la tabla; inicio > `now()` y <=
    `now() + 365 dias`; llave `comunidad:eventos:<community_id>`; topes `eventos_24h`
    (creados en 24 h, cancelados incluidos) y `eventos_proximos` (uno
    `oculto_por_moderacion` cuenta hasta que termina, aunque nadie lo vea); foto con
    `community_post_imagenes_validas(array[p_foto_path], auth.uid(), p_community_id)`;
    inserta la publicacion (autor `auth.uid()`, cuerpo = titulo) y el evento; aviso
    `nuevo` con `comunidad_notifica_varios` a los miembros activos menos quien actua y
    quien tenga bloqueo con quien actua.
  - `alternar_asistencia_evento(p_event_id uuid, p_asistir boolean) returns jsonb` ->
    `{asistire, asistentes_count}`. Llave `comunidad:membresia:<auth.uid()>` y luego la
    fila del evento `FOR UPDATE`: el mismo orden que salir de la comunidad, asi no queda
    la asistencia de alguien que acaba de salir. Un evento `oculto_por_moderacion` ->
    `Ese evento no esta disponible.` (P0002), el mismo error que un evento que la persona
    no puede ver, con `p_asistir` true o false y antes de las demas revisiones. Con
    `p_asistir = true`: cancelado, terminado, no miembro y sin cupo -> sus mensajes; si ya
    asiste, no hace nada. Con `false`: borra si existe, siempre se puede (salvo oculto).
  - Columnas de evento (las comparten las lecturas): `id uuid, community_id uuid, titulo
    text, descripcion text, inicia_at timestamptz, termina_at timestamptz, lugar_nombre
    text, lugar_direccion text, lugar_lat double precision, lugar_lng double precision,
    foto_path text, cupo integer, asistentes_count integer, cancelado_at timestamptz,
    post_id uuid, yo_asisto boolean`.
  - `eventos_de_comunidad(p_community_id uuid, p_pasados boolean default false, p_limite
    integer default 30)`: con `false`, los que no han terminado (cancelados incluidos),
    por inicio ascendente; con `true`, los terminados, descendente; limite 1-50.
  - `detalle_evento(p_event_id uuid)`: columnas de evento mas `community_nombre text,
    es_privada boolean, soy_miembro boolean, soy_mando boolean`; cero filas si no lo ve.
  - `eventos_de_publicaciones(p_post_ids uuid[])`: columnas de evento de las primeras 50.
  - `asistentes_de_evento(p_event_id uuid, p_limite integer default 100, p_desde
    timestamptz default null) returns table (user_id uuid, nombre text, foto text,
    created_at timestamptz)`: solo mando; sin perfiles ocultos; por `created_at`.
    Desde `20261221234500` recibe ademas `p_desde_user uuid default null` y va por
    `(created_at, user_id)`; `p_desde` sin `p_desde_user` pagina por la hora.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("el mando crea un evento y los miembros se enteran", ...);
  // owner, moderador, 2 miembros, 1 miembro oculto, 1 miembro que bloqueo al moderador;
  // crea el moderador -> evento y publicacion; community_post_quota sin cambios;
  // avisos 'nuevo' solo para el owner y los 2 miembros, con community_id y event_id
test("solo el mando crea eventos", ...);           // miembro y no miembro -> 42501, nada escrito
test("validaciones del evento", ...);
  // titulo de 2; inicio pasado; a 366 dias; fin antes del inicio; fin a 15 dias;
  // lat sin lng; cupo 0; foto de otra persona -> su mensaje cada una
test("topes: 5 por dia y 30 proximos", ...);
  // un evento oculto por moderacion cuenta en los 30 hasta que termina
test("asistir respeta el cupo", ...);
  // cupo 1, dos miembros en secuencia -> uno asiste, count 1, el otro "Ya no hay lugares";
  // pg_get_functiondef contiene 'FOR UPDATE'
test("doble toque en Asistire", ...);              // true, true -> count 1; false, false -> 0
test("no miembro, cancelado o pasado no asisten", ...);
test("un evento de una privada no sale de ella", ...);
  // no miembro con sesion: detalle_evento, eventos_de_comunidad y eventos_de_publicaciones -> 0 filas
test("publica: lo ve toda sesion salvo bloqueo con el dueno; anon no", ...);
test("salir de la comunidad suelta la asistencia", ...);   // count baja y ya no esta en asistentes
test("aviso nuevo a 200 miembros en una sola llamada", ...); // 200 avisos
test("asistentes_de_evento solo para el mando", ...);
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-eventos-sql.ts`.
  Esperado: FAIL, `function public.crear_evento_comunidad(...) does not exist`.
- [ ] **Paso 3:** escribir la seccion.
- [ ] **Paso 4:** misma orden y las anteriores. Esperado: todo PASS.
- [ ] **Paso 5:** `git commit -m "feat(db): eventos de comunidad con asistencia, cupo y aviso"`.

### Tarea 5: Eventos: editar, cancelar y moderacion

**Archivos:**
- Modificar: la migracion (seccion "Eventos", segunda parte)
- Prueba: `scripts/test-comunidades-eventos-sql.ts` (bloque nuevo)

**Interfaces:**
- Consume: Tarea 4.
- Produce:
  - `editar_evento_comunidad(p_event_id uuid, p_titulo text, p_inicia_at timestamptz,
    p_lugar_nombre text, p_descripcion text default '', p_termina_at timestamptz default
    null, p_lugar_direccion text default null, p_lugar_lat double precision default null,
    p_lugar_lng double precision default null, p_foto_path text default null, p_cupo
    integer default null) returns jsonb` -> `{aviso_cambio, post_id}`. Reemplaza todo.
    Mando; no suspendida; siempre toma la llave `comunidad:mando:<community_id>` ANTES
    del `FOR UPDATE` de la fila (lee el `community_id` del evento sin bloquear, toma la
    llave y despues bloquea la fila). Siempre, porque la salida del dueno escribe
    `communities` antes de soltar sus asistencias y solo la llave las pone en fila; ni
    cancelado ni terminado; mismas validaciones; el inicio solo tiene que ser futuro si
    cambio; la foto solo se valida si cambio (`IS DISTINCT FROM`); cupo >=
    `asistentes_count`. Si `post_id` es nulo, inserta una publicacion nueva de quien edita
    y la liga, DESPUES de bloquear la fila del evento (el alta de la publicacion bloquea la
    fila de `communities`), salvo que el evento este `oculto_por_moderacion`: oculto no
    abre hilo nuevo (seguiria oculto y su hilo saldria solo en el muro); si cambio el
    titulo, reescribe el cuerpo: lee `post_id` sin
    bloquear, bloquea esa publicacion (`FOR NO KEY UPDATE`) ANTES del `FOR UPDATE` del
    evento y, con el evento ya bloqueado, vuelve a revisar `post_id` (borrar la
    publicacion bloquea primero la publicacion y despues el evento). No reescribe el
    cuerpo si la moderacion tiene oculta esa publicacion (`is_hidden`, leido con ella ya
    bloqueada): `reports` no guarda copia del contenido y la moderacion revisa la
    publicacion viva; si la restaura, el hilo muestra el titulo de cuando se oculto hasta
    el siguiente cambio de titulo. Aviso `cambio` a
    quien asiste (menos quien actua y quien tenga bloqueo con quien actua) si cambio
    inicio, fin o algo del lugar y `ultimo_aviso_cambio_at` es nulo o tiene mas de
    `aviso_cambio_minutos`; entonces lo actualiza. Con el evento `oculto_por_moderacion`
    no hay aviso `cambio` (ni se toca `ultimo_aviso_cambio_at`).
  - `cancelar_evento_comunidad(p_event_id uuid) returns jsonb` -> `{cancelado: true}`.
    Mando, o `has_role(auth.uid(), 'admin')` o `has_role(auth.uid(), 'moderator')`.
    Siempre toma la llave `comunidad:mando:<community_id>` antes del `FOR UPDATE` de la
    fila, igual que editar. Si ya estaba cancelado, no avisa otra vez. Si no, pone `cancelado_at` y
    avisa `cancelado` a quien asiste, salvo con el evento `oculto_por_moderacion`, con la
    comunidad no viva o con el evento ya terminado. Cancela
    tambien un evento oculto, sin aviso: es como se cierra uno cuyo hilo oculto ya se
    borro (la marca ya no se puede quitar). Cancela tambien uno ya terminado, sin aviso:
    corrige el registro (los numeros de la Tarea 8 dejan fuera los cancelados), y las
    asistencias a eventos terminados sobreviven a la salida y al veto, asi que el aviso le
    llevaria el titulo a ex miembros y vetados.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("cambiar la hora avisa a quien va, una vez por hora", ...);
  // 2 asistentes -> 2 avisos 'cambio'; otro cambio de hora dentro de la hora -> 0 nuevos
test("editar solo la descripcion no avisa", ...);
test("cancelar avisa y cierra la asistencia", ...);
  // avisos 'cancelado'; asistir -> "Ese evento esta cancelado."; cancelar otra vez -> 0 avisos nuevos;
  // admin global cancela sin ser miembro; un miembro -> 42501
test("ocultar la publicacion baja el evento; borrarla no lo devuelve", ...);
  // moderate_set_content_hidden(true) -> las tres lecturas dejan de devolverlo, tambien al
  // mando; asistir -> "Ese evento no esta disponible."; restaurarla lo devuelve; ocultarla y
  // borrarla -> sigue sin salir y editar no abre hilo nuevo; cancelarlo funciona;
  // mientras esta oculto, cambiar la hora o cancelarlo -> 0 avisos 'cambio' y 'cancelado'
test("el evento sobrevive a quien lo creo", ...);
  // creo un moderador con asistentes; un miembro que lo bloqueo lo sigue viendo;
  // se le suspende -> los miembros lo siguen viendo;
  // deja de ser moderador y borra su publicacion con eliminar_publicacion_comunidad ->
  // no cancelado, post_id null, cero avisos, asistencias iguales;
  // el owner edita -> post_id nuevo con autor el owner
test("otro moderador edita un evento con foto ajena", ...);
  // A crea con foto <cid>/<A>/x.webp; B cambia el titulo -> ok;
  // B pone <cid>/<A>/y.webp -> "Foto invalida."
test("el cupo no baja de los que ya van", ...);    // 2 asistentes, cupo 1 -> "Ya van 2 personas..."
test("editar el titulo reescribe la publicacion", ...);
test("no se edita un evento cancelado ni uno que ya paso", ...);
test("editar y cancelar toman la llave de mando antes que la fila del evento", ...);
  // pg_get_functiondef de las dos: 'comunidad:mando:' aparece y va antes de 'FOR UPDATE';
  // en editar, el bloqueo de la publicacion del hilo va antes del 'FOR UPDATE' del evento
  // y el INSERT de la publicacion nueva va despues
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-eventos-sql.ts`.
  Esperado: FAIL en el bloque nuevo (`editar_evento_comunidad` no existe).
- [ ] **Paso 3:** escribir la seccion.
- [ ] **Paso 4:** misma orden y las anteriores. Esperado: todo PASS.
- [ ] **Paso 5:** `git commit -m "feat(db): editar y cancelar eventos con aviso a quien va"`.

### Tarea 6: Publicaciones fijadas

**Archivos:**
- Modificar: la migracion (seccion "Fijadas")
- Prueba: `scripts/test-comunidades-fijadas-sql.ts`

**Interfaces:**
- Produce:
  - `fijar_publicacion_comunidad(p_post_id uuid, p_fijar boolean) returns jsonb` ->
    `{fijada}`. Mando de la comunidad de la publicacion; solo raiz; no oculta; llave
    `comunidad:fijar:<community_id>`; tope `fijadas` contando solo fijadas cuya
    publicacion no esta oculta; fijar o quitar dos veces no falla.
  - `publicaciones_fijadas_de_comunidad(p_community_id uuid)`: las mismas columnas que
    `feed_muro_comunidad`, en el mismo orden, mas `fijada_at timestamptz`; filtro
    `puedo_ver_publicacion(id)`; `author_nombre` con `profile_public_name`; por
    `fijada_at` descendente; nunca devuelve quien fijo.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("cuarta fijada", ...);
  // 3 fijadas -> la cuarta "Ya hay 3 publicaciones fijadas..."; un comentario -> 22023; un miembro -> 42501
test("una oculta deja de contar y una borrada se va", ...);
test("mismas columnas que el muro mas fijada_at, sin quien fijo", ...);
  // pg_get_function_result de las dos funciones: el de fijadas = el del muro + fijada_at
test("quien tiene bloqueo con el autor no ve esa fijada", ...);
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-fijadas-sql.ts`. Esperado: FAIL.
- [ ] **Paso 3:** escribir la seccion.
- [ ] **Paso 4:** misma orden y las anteriores. Esperado: todo PASS.
- [ ] **Paso 5:** `git commit -m "feat(db): hasta 3 publicaciones fijadas por comunidad"`.

### Tarea 7: Organizador verificado

**Archivos:**
- Modificar: la migracion (seccion "Organizador")
- Prueba: `scripts/test-comunidades-organizador-sql.ts`

**Interfaces:**
- Produce:
  - `verificar_comunidad_organizador(p_community_id uuid, p_verificar boolean) returns
    jsonb` -> `{verificada}`. Solo `has_role(auth.uid(), 'admin')`. Verificar sin dueno ->
    22023. Verificar guarda `organizador_id = owner_id`, `organizador_verificado_at =
    now()`, `organizador_verificado_por = auth.uid()`; quitar pone las tres en null.
  - `identidad_organizador(p_community_id uuid) returns table (organizador_id uuid,
    nombre text, foto text, verificado_at timestamptz)`: con la regla de visibilidad de
    `detalle_comunidad`; una fila solo si `organizador_id = owner_id` y ese perfil no esta
    oculto; nombre con `profile_public_name`.
  - `buscar_comunidades_admin(p_texto text default '', p_limite integer default 30)
    returns table (id uuid, nombre text, es_privada boolean, miembros_count integer,
    oculta boolean, archivada boolean, dueno_id uuid, dueno_nombre text, verificada
    boolean, verificada_at timestamptz)`: solo admin; `nombre ilike` con `%` y `_`
    escapados; por miembros descendente; limite 1-50. `verificada` con la misma regla de
    D5.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("la insignia sigue al dueno, no a la comunidad", ...);
  // verificada con A -> identidad A; el mando pasa a B -> 0 filas hasta verificar otra vez
test("solo un admin verifica", ...);       // usuario y moderador global -> 42501
test("perfil oculto del organizador apaga la insignia", ...);
test("bloqueo con el dueno: sin identidad", ...);
test("buscar_comunidades_admin solo para admin y escapa comodines", ...);
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-organizador-sql.ts`. Esperado: FAIL.
- [ ] **Paso 3:** escribir la seccion.
- [ ] **Paso 4:** misma orden y las anteriores. Esperado: todo PASS.
- [ ] **Paso 5:** `git commit -m "feat(db): organizador verificado por un admin"`.

### Tarea 8: Sacar, vetar y numeros

**Archivos:**
- Modificar: la migracion (seccion "Miembros")
- Prueba: `scripts/test-comunidades-expulsion-sql.ts`

**Interfaces:**
- Produce:
  - `expulsar_miembro_comunidad(p_community_id uuid, p_user_id uuid, p_vetar boolean
    default true) returns jsonb` -> `{expulsado: true, vetado}`. Mando no suspendido;
    llaves `comunidad:membresia:<p_user_id>` y luego `comunidad:mando:<p_community_id>`;
    no a si mismo; la persona es miembro activo; nadie saca al dueno; un moderador solo a
    `member`. Pone `left_at` y `role = 'member'` (el trigger suelta asistencias futuras),
    cancela sus pendientes (`cancelada`, `resolved_by` = quien actua), en una privada
    inserta una `rechazada` ya resuelta, y con `p_vetar` agrega el veto. Sin aviso.
  - `quitar_veto_comunidad(p_community_id uuid, p_user_id uuid) returns jsonb` ->
    `{veto_quitado}` (false si no habia).
  - `vetados_de_comunidad(p_community_id uuid) returns table (user_id uuid, nombre text,
    foto text, vetado_at timestamptz)`: solo mando.
    Desde `20261221234500` recibe ademas `p_limite integer default 50, p_desde timestamptz
    default null, p_desde_user uuid default null`: de 1 a 50 por pagina, del veto mas nuevo
    al mas viejo, con el cursor completo o sin cursor (`22023` si va a medias).
  - `numeros_de_mi_comunidad(p_community_id uuid) returns table (miembros_activos
    integer, altas_7d integer, altas_30d integer, altas_por_enlace integer,
    eventos_proximos integer, ultimos_eventos jsonb)`: solo mando. Altas = filas con
    `joined_at` en la ventana. `altas_por_enlace` = canjes `miembro` de sus enlaces.
    `ultimos_eventos` = arreglo de `{event_id, titulo, inicia_at, asistentes_count}` de
    los 5 ultimos terminados y no cancelados.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("vetado no vuelve a entrar por ninguna puerta", ...);
  // publica: alternar_membresia_comunidad y un enlace valido -> "No puedes unirte..." 42501;
  // privada: solicitar_union_comunidad igual; insert directo igual
test("un moderador no saca a otro moderador ni al dueno", ...);   // 42501 y nada cambia
test("sacar sin vetar en una privada quita el pase", ...);
  // alternar_membresia_comunidad -> 42501 de privada; solicitar_union_comunidad -> pendiente
test("quitar el veto", ...);                                       // vuelve a entrar a la publica
test("sacar suelta asistencias futuras y cancela pendientes", ...); // asistentes_count = filas reales
test("a quien sacan no le llega aviso", ...);
test("numeros solo para el mando y sin nada por persona", ...);
  // miembro -> 42501; 3 miembros, 1 por enlace, 2 eventos -> valores esperados
test("vetados solo para el mando", ...);
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-expulsion-sql.ts`. Esperado: FAIL.
- [ ] **Paso 3:** escribir la seccion.
- [ ] **Paso 4:** misma orden y las anteriores. Esperado: todo PASS.
- [ ] **Paso 5:** `git commit -m "feat(db): sacar y vetar miembros, y numeros para el mando"`.

### Tarea 9: Cierre de la migracion: borrado de cuenta, verificacion, reversion y CI

**Archivos:**
- Modificar: la migracion (final), `scripts/lib/pglite-comunidades.ts` (tablas minimas
  que toca `delete_user_data`), `.github/workflows/security.yml`
- Crear: `docs/rollback/20261214120000_comunidades_organizadores_rollback.sql`
- Prueba: `scripts/test-comunidades-migracion-sql.ts`

**Interfaces:**
- Produce:
  - `delete_user_data` reescrita (D13 lo permite para el borrado de cuenta, D10) para que,
    ANTES de `comunidad_traspasa_mando` (lo primero que bloquea `communities`), tome lo que
    va a tocar en el orden de la cabecera: `community_invites.creada_por` a NULL con un
    UPDATE explicito; la llave de mando de cada comunidad de la que es duena, por id; las
    filas de publicacion que escribe (las suyas, las que comento y las que le gustaron) y
    despues las de evento (asistencias, `creado_por`, hilos suyos), cada grupo con
    `FOR UPDATE ... ORDER BY id`. Los borrados se quedan donde estan. Quita el ciclo C y el
    del hilo de un evento (residuos y nota para T9 de la cabecera); la prueba fija el orden
    con `pg_get_functiondef`, como la Tarea 5, y la reversion la deja como en
    `20260912230000`.
  - Al final de la migracion: `DO $sin_sobrecargas$` (una sola firma por cada funcion
    nueva); `DO $verify$` que lanza `VERIFY: ...` si una tabla nueva no tiene RLS o tiene
    algun privilegio de `anon` o `authenticated`; si una columna de organizador tiene
    privilegio de cliente; si una RPC nueva no la ejecuta `authenticated` (la vista: solo
    `service_role`); si `anon` ejecuta alguna; si un ayudante interno tiene grant; si una
    clave de `comunidades_limite` no da su valor (las 26); si falta o esta apagado alguno
    de los cinco triggers (`comunidad_veto_membresia`, `comunidad_veto_solicitud`,
    `evento_cuenta_asistentes`, `asistencias_sueltas_al_salir`,
    `evento_sigue_moderacion_del_hilo`); si en
    `community_members` `asistencias_sueltas_al_salir` no ordena antes que
    `comunidad_cuenta_miembros` (consulta a `pg_trigger` en la base real); si
    `evento_sigue_moderacion_del_hilo` no es BEFORE en `community_posts` (`pg_trigger`); si
    `canjear_invitacion_comunidad` o `alternar_asistencia_evento` no tienen `FOR UPDATE`.
    Luego `NOTIFY pgrst, 'reload schema';`.
  - Reversion con `BEGIN`/`COMMIT`: borra los cinco triggers (`comunidad_veto_membresia`,
    `comunidad_veto_solicitud`, `evento_cuenta_asistentes`,
    `asistencias_sueltas_al_salir` y `evento_sigue_moderacion_del_hilo`, que vive en
    `community_posts`, una tabla que se queda, y se borra con su funcion), las funciones
    nuevas, las seis tablas y las tres columnas; restaura `comunidades_limite`
    exactamente como estaba (la de
    produccion leida en la Tarea 0); `NOTIFY pgrst`. No borra avisos ya enviados.
  - Paso de CI, en el job `type-check`, despues de "Roles solo con la clave del panel":

```yaml
      # Comunidades para organizadores (20261214120000): invitaciones, eventos,
      # fijadas, organizador, expulsion y veto, con las funciones reales de
      # comunidades en PGlite, y las pruebas de comunidades que ya pasaban.
      # El glob incluye scripts/test-comunidades-invitaciones-vista-sql.ts
      # (vista previa del enlace y marca de moderacion del evento).
      - name: Comunidades para organizadores
        run: |
          pnpm exec tsx --test --test-concurrency=1 scripts/test-pglite-comunidades.ts scripts/test-comunidades-*-sql.ts
          pnpm exec tsx scripts/test-community-identity-sql.ts
```

    Mas las otras de comunidades que pasaron en la Tarea 0. Si alguna vieja fallaba en
    master, se arregla o se documenta aparte antes de sumarla.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("borrar una cuenta con todo lo nuevo", ...);
  // P creo evento y enlace, asistio, canjeo, veto a alguien y fue vetado en otra;
  // delete_user_data(P) como service_role -> ok; sin sus asistencias, canjes ni vetos contra P;
  // eventos, enlaces y vetos que creo siguen con autor null; el evento lo siguen viendo
  // los miembros, con post_id null; asistentes_count = filas reales
test("la migracion se aplica dos veces sin error", ...);
test("aplicar y revertir deja el esquema como estaba", ...);
  // foto del catalogo (funciones con md5 de su definicion, tablas, columnas, triggers,
  // constraints, indices, policies, privilegios) antes = despues de revertir
test("el verify detecta un grant de mas", ...);
  // GRANT SELECT ON community_invites TO authenticated y repetir el bloque -> /VERIFY/
test("una sola firma por funcion nueva", ...);
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-migracion-sql.ts`.
  Esperado: FAIL (falta la reversion y el verify).
- [ ] **Paso 3:** escribir el final de la migracion, la reversion, las tablas del
  borrado en el arnes y el paso de CI.
- [ ] **Paso 4:** las dos lineas del paso de CI, en local. Esperado: todo PASS.
- [ ] **Paso 5:** `git commit -m "feat(db): cierre de la migracion de organizadores con reversion y CI"`.

### Tarea 10: Contratos: tipos, validadores y mensajes

**Archivos:**
- Modificar: `apps/web/types/database.types.ts`, `apps/web/lib/comunidades/tipos.ts`,
  `apps/web/lib/comunidades/errores.ts`, `packages/shared/src/index.ts`,
  `.github/workflows/security.yml`
- Crear: `packages/shared/src/validators/community-organizadores.ts`
- Prueba: `scripts/test-comunidades-organizadores-contratos.ts`

**Interfaces:**
- Consume: las 22 RPC de las Tareas 3 a 8.
- Produce:
  - `database.types.ts`, editado a mano en orden alfabetico y con el formato del archivo:
    las 22 RPC en `Functions` y las tres columnas en `communities` (Row, Insert, Update,
    Relationships). Las tablas nuevas no se agregan (las baja la CI en T-51).
  - `tipos.ts`: `InvitacionDeComunidad`, `FilaEvento` (fila de `eventos_de_comunidad`),
    `DetalleEvento`, `EventoDePublicacion`, `AsistenteDeEvento`, `PublicacionFijada`,
    `IdentidadOrganizador`, `VetadoDeComunidad`, `NumerosDeComunidad`,
    `ComunidadParaVerificar`, todas como `Database["public"]["Functions"][...]
    ["Returns"][number]`; `type ResultadoCanje = "miembro" | "solicitud" |
    "ya_eras_miembro" | "ya_habias_solicitado"`; `type EstadoVista = "vigente" |
    "caducada" | "revocada" | "agotada" | "no_disponible"`.
  - En `@vicino/shared`: `INVITACION_DIAS = [7, 30, 90, 365] as const`,
    `INVITACION_MAX_USOS = 5000`, `TOKEN_INVITACION_RE = /^[0-9a-f]{64}$/`,
    `EVENTO_TITULO_MIN = 3`, `EVENTO_TITULO_MAX = 120`, `EVENTO_DESCRIPCION_MAX = 2000`,
    `EVENTO_LUGAR_MIN = 3`, `EVENTO_LUGAR_MAX = 120`, `EVENTO_DIRECCION_MAX = 200`,
    `EVENTO_CUPO_MAX = 100000`, `EVENTO_DURACION_MAX_DIAS = 14`; esquemas
    `crearInvitacionSchema` (`communityId`, `dias` default 30, `maxUsos` null o 1-5000,
    `entraDirecto` default true), `revocarInvitacionSchema` (`inviteId`),
    `tokenInvitacionSchema` (`trim`, minusculas, regex), `crearEventoSchema` y
    `editarEventoSchema` (campos del evento en camelCase con `communityId` o `eventId`;
    fin > inicio y <= 14 dias; coordenadas las dos o ninguna), `asistenciaSchema`
    (`eventId`, `asistir`), `fijarPublicacionSchema` (`postId`, `fijar`),
    `expulsarMiembroSchema` (`communityId`, `userId`, `vetar` default true),
    `vetoSchema` (`communityId`, `userId`), `verificarOrganizadorSchema`
    (`communityId`, `verificar`), cada uno con su tipo como en `community.ts`
    (`CrearInvitacionInput = z.infer<typeof crearInvitacionSchema>`, `CrearEventoInput`,
    `EditarEventoInput`, `ExpulsarMiembroInput`, `VetoInput` y los demas). Exportado desde
    `index.ts`.
  - `errores.ts`: cada mensaje nuevo de la tabla con su version acentuada (los que llevan
    numero en `ACENTUADO_CON_NUMERO`).
  - CI: sumar `pnpm exec tsx --test scripts/test-comunidades-organizadores-contratos.ts`
    al paso de la Tarea 9.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("bordes del evento", ...);
  // titulo 3 y 120 pasan, 2 y 121 no; descripcion 2000 pasa, 2001 no; cupo 1 y 100000 pasan,
  // 0 y 100001 no; fin a 14 dias pasa, a 14 dias y 1 minuto no; lat sin lng no
test("bordes de la invitacion", ...);  // dias 7/30/90/365 pasan, 10 no; maxUsos 1 y 5000 pasan, 0 y 5001 no
test("el token se normaliza", ...);    // "  ABC...(64)  " -> minusculas; 63, 65 y no hex -> error
test("traducirErrorComunidad acentua cada mensaje nuevo", ...);
  // p. ej. "Este enlace ya caduco. ..." -> "Este enlace ya caduco" con tilde; los de numero por regex
```

- [ ] **Paso 2:** `pnpm exec tsx --test scripts/test-comunidades-organizadores-contratos.ts`.
  Esperado: FAIL, no existe el modulo de validadores.
- [ ] **Paso 3:** implementar.
- [ ] **Paso 4:** la prueba y `pnpm type-check`. Esperado: PASS y cero errores.
- [ ] **Paso 5:** `git commit -m "feat(shared): contratos de invitaciones, eventos y miembros"`.

### Tarea 11: Hora de Puebla, calendario, como llegar y enlaces de invitacion

**Archivos:**
- Crear: `apps/web/lib/comunidades/eventos/hora-puebla.ts`, `calendario.ts`,
  `como-llegar.ts` y `apps/web/lib/comunidades/invitaciones.ts`, cada uno con su
  `*.test.ts`
- Modificar: `.github/workflows/security.yml`

**Interfaces:**
- Produce:
  - `aUtcDesdePuebla(fecha: string, hora: string): string` ("YYYY-MM-DD", "HH:MM" ->
    ISO UTC); `partesEnPuebla(iso: string): { fecha: string; hora: string }`;
    `formatoFechaPuebla(iso: string): string` ("DD/MM/YYYY");
    `formatoHoraPuebla(iso: string): string` ("h:mm a.m." o "h:mm p.m.");
    `formatoFechaHoraPuebla(iso: string): string` (igual al `to_char` de los avisos);
    `finDelEvento(iniciaAt: string, terminaAt: string | null): string` (+4 h). Solo
    `Date.UTC` y getters UTC con desfase fijo de -6 h: nada de hora local.
  - `interface EventoCalendario { id: string; titulo: string; descripcion: string;
    iniciaAt: string; terminaAt: string | null; lugarNombre: string; lugarDireccion:
    string | null; lat: number | null; lng: number | null; url: string; cancelado:
    boolean }`.
  - `crearIcs(evento: EventoCalendario, ahora: Date): string`: CRLF; `VCALENDAR`
    (`VERSION:2.0`, `PRODID:-//VICINO//Comunidades//ES`, `CALSCALE:GREGORIAN`,
    `METHOD:PUBLISH`); `VEVENT` con `UID:<id>@vicinomarket.com`, `DTSTAMP`, `DTSTART` y
    `DTEND` en UTC (`YYYYMMDDTHHMMSSZ`, fin con `finDelEvento`), `SUMMARY`, `DESCRIPTION`
    (descripcion, linea en blanco, url), `LOCATION` ("nombre, direccion"), `GEO:lat;lng`
    si hay coordenadas, `URL`, `STATUS:CANCELLED` o `CONFIRMED`. Escapa `\`, `;`, `,` y
    saltos de linea; pliega a 75 bytes sin partir un caracter UTF-8.
  - `enlaceGoogleCalendar(evento: EventoCalendario): string`:
    `https://calendar.google.com/calendar/render?action=TEMPLATE&text=..&dates=<inicio>/<fin>&details=..&location=..&ctz=America/Mexico_City`.
  - `enlaceComoLlegar(l: { lat: number | null; lng: number | null; nombre: string;
    direccion: string | null }): string`: con coordenadas
    `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>`; sin ellas, el
    destino es "nombre, direccion" codificado.
  - `normalizarTokenInvitacion(valor: string): string | null`; `enlaceInvitacion(token:
    string): string` (`<origen>/comunidades/unirse/<token>`, origen como
    `url-perfil-vendedor.ts`, sin barra final); `enlaceWhatsApp(texto: string): string`
    (`https://wa.me/?text=<codificado>`); `textoInvitacion(nombre: string, enlace:
    string): string` = `Te invito a la comunidad "<nombre>" en VICINO: <enlace>`;
    `estadoDeInvitacion(i: { expira_at: string; revocada_at: string | null; max_usos:
    number | null; usos: number }, ahora: Date): "vigente" | "caducada" | "revocada" |
    "agotada"` (revocada antes que caducada antes que agotada, como en SQL).
  - CI: sumar `cd apps/web && TZ=Asia/Tokyo node --import tsx --test "lib/comunidades/*.test.ts" "lib/comunidades/eventos/*.test.ts"`.
    Las pruebas de `lib/comunidades` de las Tareas 13, 15 y 18 entran por esos mismos
    patrones.

- [ ] **Paso 1: escribir las pruebas que fallan:**

```ts
test("Puebla a UTC y de vuelta", ...);
  // ("2026-12-24","19:30") -> "2026-12-25T01:30:00.000Z"; partesEnPuebla lo regresa igual
test("formato DD/MM/YYYY y 12 h", ...);
  // "2026-12-25T01:30:00.000Z" -> "24/12/2026, 7:30 p.m."; 00:05 -> "12:05 a.m."; 12:00 -> "12:00 p.m."
test("ics: escapes y CRLF", ...);
  // SUMMARY de 'Bazar: ropa, comida; y mas \ ok' -> 'Bazar: ropa\, comida\; y mas \\ ok'; solo CRLF
test("ics: acentos, emoji y descripcion de 300 caracteres", ...);
  // cada linea <= 75 bytes; cada linea decodifica con TextDecoder fatal;
  // desplegar (quitar CRLF + espacio) devuelve el texto escapado original
test("ics: fin por defecto, cancelado, GEO y UID estable", ...);
test("google calendar", ...);  // dates = "20261225T013000Z/20261225T053000Z"; ctz presente
test("como llegar con y sin coordenadas", ...);
test("token: minusculas y recorte; 63 o 65 caracteres, %20 o punto final -> null", ...);
test("estado de invitacion en el mismo orden que la base", ...);
```

- [ ] **Paso 2:** `cd apps/web && TZ=Asia/Tokyo node --import tsx --test "lib/comunidades/*.test.ts" "lib/comunidades/eventos/*.test.ts"`.
  Esperado: FAIL, no existen los modulos.
- [ ] **Paso 3:** implementar.
- [ ] **Paso 4:** misma orden. Esperado: PASS.
- [ ] **Paso 5:** `git commit -m "feat(web): hora de Puebla, calendario y enlaces de invitacion"`.

### Tarea 12: El token fuera de Sentry y la invitacion sin sesion

**Archivos:**
- Modificar: `apps/web/lib/observability/saneo-url.ts`,
  `apps/web/lib/auth/acceso-invitado.ts`, `apps/web/next.config.ts`
- Pruebas: `apps/web/lib/observability/saneo-url.test.ts`,
  `saneo-sentry-servidor.test.ts`, `saneo-sentry-navegador.test.ts`,
  `scripts/test-registro-policy.ts`

**Interfaces:**
- Produce:
  - `ocultarTokenDeInvitacion(texto: string): string` en `saneo-url.ts`: cambia cada
    `/comunidades/unirse/<tramo>` por `/comunidades/unirse/[token]` (tramo = hasta `/`,
    `?`, `#`, espacio o fin; sin importar mayusculas; tambien la forma
    `%2Fcomunidades%2Funirse%2F`). `sanearUrl` la llama primero, asi la usan URL,
    transaccion, `request_path`, migas y spans.
  - `PUBLICAS` suma `"/comunidades/unirse"`.
  - `next.config.ts`: despues de la entrada global, `{ source:
    "/comunidades/unirse/:path*", headers: [{ key: "Referrer-Policy", value:
    "no-referrer" }, { key: "X-Robots-Tag", value: "noindex, nofollow" }] }`.

- [ ] **Paso 1: escribir las pruebas que fallan:**

```ts
// saneo-url.test.ts
test("el token de invitacion se oculta en toda forma de URL", ...);
  // absoluta, relativa, "GET /comunidades/unirse/<t>", con ?x=1, con /qr al final (se conserva /qr),
  // en mayusculas, codificada dentro de next=; "[token]" no cambia
// saneo-sentry-servidor.test.ts y saneo-sentry-navegador.test.ts
test("el evento enviado no lleva el token", ...);  // request.url, transaction y migas de navegacion
// scripts/test-registro-policy.ts (Foco de revision 1)
// requiereSesion("/comunidades/unirse/<hex>") y ".../qr" -> false; "/comunidades/<uuid>" -> true;
// destinoAutenticadoSeguro("/comunidades/unirse/<hex>") -> igual;
// loginPara("/comunidades/unirse/<hex>") -> "/login?next=%2Fcomunidades%2Funirse%2F<hex>"
```

- [ ] **Paso 2:** `cd apps/web && node --import tsx --test --test-concurrency=1 "lib/observability/*.test.ts"` y
  `pnpm exec tsx scripts/test-registro-policy.ts`. Esperado: FAIL en los casos nuevos.
- [ ] **Paso 3:** implementar. Si `test-registro-policy.ts` no esta en la CI, sumarlo al
  paso de la Tarea 9.
- [ ] **Paso 4:** mismas ordenes. Esperado: PASS.
- [ ] **Paso 5:** `git commit -m "fix(web): token de invitacion fuera de Sentry e invitacion sin sesion"`.

### Tarea 13: Pagina de la invitacion y su QR

**Archivos:**
- Crear: `apps/web/app/(marketplace)/comunidades/unirse/[token]/page.tsx`,
  `.../unirse/[token]/qr/route.ts`, `apps/web/lib/comunidades/qr-invitacion.ts` (con
  `qr-invitacion.test.ts`),
  `apps/web/app/(marketplace)/comunidades/acciones-invitaciones.ts`,
  `apps/web/components/comunidades/invitacion/vista-invitacion.tsx`,
  `.../invitacion/boton-unirme.tsx`, `apps/web/lib/comunidades/copy-invitacion.ts` (con
  `copy-invitacion.test.ts`)

**Interfaces:**
- Consume: `vista_invitacion_comunidad`, `canjear_invitacion_comunidad`,
  `normalizarTokenInvitacion`, `enlaceInvitacion`, `withCommunityPhotos`,
  `createAdminClient`, `loginPara`, `tokenInvitacionSchema`.
- Produce:
  - `canjearInvitacion(token: string): Promise<{ data: { communityId: string; resultado:
    ResultadoCanje } } | { error: string }>` ("use server"; sesion, `writeRateLimit`,
    validador, RPC, `revalidatePath`).
  - `copyDeEstado(estado: EstadoVista | "no_existe"): { titulo: string; texto: string }`
    y `copyDeResultado(r: "solicitud" | "ya_habias_solicitado"): string`. Textos:
    - `no_existe`: "Este enlace no funciona" / "Revisa que este completo o pide uno nuevo
      a quien te lo compartio."
    - `caducada`: "Este enlace ya caduco"; `revocada`: "Este enlace ya no esta activo";
      `agotada`: "Este enlace ya se uso todas las veces"; los tres con "Pide uno nuevo a
      quien te lo compartio."
    - `no_disponible`: "Esta comunidad no esta disponible" / "Puede que la hayan cerrado."
    - `solicitud`: "Listo: enviamos tu solicitud. Te avisaremos cuando te acepten."
    - `ya_habias_solicitado`: "Ya habias pedido unirte. Te avisaremos cuando te acepten."
  - Pagina (servidor, `dynamic = "force-dynamic"`): token mal formado -> `no_existe` sin
    tocar la base; vista con `createAdminClient()`; foto firmada con
    `withCommunityPhotos(admin, ...)`; con sesion, "Unirme" (`BotonUnirme`, deshabilitado
    mientras canjea; `miembro` o `ya_eras_miembro` -> `router.push` a la comunidad); sin
    sesion, "Crear cuenta" (`/register?next=<ruta codificada>`) y "Ya tengo cuenta"
    (`loginPara(ruta)`). El registro ya lleva `next` hasta el final: lo lee
    `register-form.tsx:86` y, al completar el perfil, vuelve por la cookie
    `COOKIE_DESTINO_ONBOARDING` (`lib/supabase/middleware.ts:98-100`). `metadata`:
    `robots: { index: false, follow: false }`, `referrer: "no-referrer"`.
  - `respuestaQrInvitacion(tokenCrudo: string): Promise<Response>` en
    `qr-invitacion.ts`: token normalizado o 404; PNG con
    `QRCode.toBuffer(enlaceInvitacion(token), { margin: 2, width: 720,
    errorCorrectionLevel: "M" })`; cabeceras `Content-Type: image/png`, `Cache-Control:
    private, max-age=86400`, `X-Content-Type-Options: nosniff`, `Referrer-Policy:
    no-referrer`, `X-Robots-Tag: noindex`, `Content-Disposition: inline;
    filename="invitacion-vicino.png"`. No importa nada de Supabase. El `GET` de la ruta
    solo la llama: asi la prueba no pasa por una ruta con corchetes ni necesita mocks.

- [ ] **Paso 1: escribir las pruebas que fallan:**

```ts
test("copy por estado y por resultado", ...);   // cada estado da su titulo; ninguno vacio
test("qr: token valido da un PNG con sus cabeceras", ...);
  // status 200; los 8 primeros bytes son la firma PNG; cabeceras exactas
test("qr: token invalido da 404", ...);
```

- [ ] **Paso 2:** `cd apps/web && node --import tsx --test lib/comunidades/copy-invitacion.test.ts lib/comunidades/qr-invitacion.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3:** implementar pagina, boton, accion, ruta, QR y copy. Las dos pruebas ya
  entran en la CI por la linea de la Tarea 11.
- [ ] **Paso 4:** misma orden y `pnpm type-check`. Esperado: PASS.
- [ ] **Paso 5:** `git commit -m "feat(web): pagina de invitacion a una comunidad con QR"`.

### Tarea 14: Administrar > Invitar

**Archivos:**
- Crear: `apps/web/components/comunidades/admin/invitar-seccion.tsx`,
  `apps/web/components/comunidades/enlace-externo.tsx`
- Modificar: `acciones-invitaciones.ts`, `admin/admin-panel.tsx`,
  `[id]/administrar/page.tsx`

**Interfaces:**
- Produce:
  - Acciones: `crearInvitacion(input: CrearInvitacionInput)`, `revocarInvitacion(inviteId:
    string)`, `cargarInvitaciones(communityId: string)`, con el contrato `{ data } | {
    error }`.
  - `EnlaceExterno({ href, children, className, ariaLabel })`: en la app nativa
    (`Capacitor.isNativePlatform()`) evita la navegacion y abre `Browser.open({ url })`;
    en la web es `<a target="_blank" rel="noopener noreferrer">`.
  - `InvitarSeccion({ communityId, nombreComunidad, esPrivada, iniciales })`: crear
    (caducidad 7/30/90/365, por defecto 30; tope opcional; la opcion "Entran directo" se
    ensena solo si la comunidad es privada, por defecto si: en una publica no se ofrece y la
    base guarda `entra_directo = false`, Tarea 3); lista con estado (`estadoDeInvitacion`),
    "N de M usos" y "Caduca DD/MM/YYYY", y en una publica no ensena si el enlace entra
    directo; Copiar; WhatsApp (`EnlaceExterno` con `enlaceWhatsApp(
    textoInvitacion(...))`); QR: en la web `QRCode.toDataURL(enlace, { margin: 2, width:
    720, errorCorrectionLevel: "M" })` y `<a download="invitacion-vicino.png">`; en la app
    el QR grande y "Abrir imagen" con `EnlaceExterno` a `<enlace>/qr`; Revocar con
    `ConfirmarDialog` ("Revocar enlace" / "Quien tenga este enlace ya no podra usarlo.").
  - `AdminPanel` recibe `invitaciones` y muestra la seccion al mando (owner y moderador).
    La pagina la lee en su `Promise.allSettled`.

- [ ] **Paso 1:** `pnpm type-check`. Esperado: FAIL (props y acciones que no existen),
  una vez escritos los usos en `admin-panel.tsx`.
- [ ] **Paso 2:** implementar.
- [ ] **Paso 3:** `pnpm type-check` y `pnpm lint`. Esperado: sin errores.
- [ ] **Paso 4:** `git commit -m "feat(web): seccion Invitar con enlace, WhatsApp y QR"`.

### Tarea 15: Paginas del evento y calendario

**Archivos:**
- Crear: `app/(marketplace)/comunidades/[id]/eventos/page.tsx`,
  `.../eventos/[eventId]/page.tsx`, `.../eventos/[eventId]/calendario/route.ts`,
  `apps/web/lib/comunidades/eventos/respuesta-calendario.ts` (con
  `respuesta-calendario.test.ts`),
  `apps/web/app/(marketplace)/comunidades/acciones-eventos.ts`,
  `apps/web/components/comunidades/eventos/{evento-tarjeta,evento-detalle,
  boton-asistire,agregar-calendario,evento-mapa}.tsx`

**Interfaces:**
- Consume: `eventos_de_comunidad`, `detalle_evento`, `alternar_asistencia_evento`,
  utilidades de la Tarea 11, `EnlaceExterno`.
- Produce:
  - `marcarAsistencia(eventId: string, asistir: boolean)`, `cargarEventos(communityId:
    string, pasados: boolean)`.
  - `EventoTarjeta({ evento: FilaEvento; communityId: string; compacta?: boolean })`:
    foto, fecha y hora de Puebla, lugar, "Cancelado" si aplica, cupo y asistentes.
  - `BotonAsistire({ eventId, asistire, lleno, puedeAsistir })`: manda el estado deseado
    y se deshabilita mientras espera.
  - `AgregarCalendario({ evento: EventoCalendario })`: en la web, "Descargar .ics" (la
    ruta) y "Google Calendar"; en la app, solo Google con `EnlaceExterno`.
  - `EventoMapa({ lat, lng })`: el `POST /api/map-preview` que ya usa la app; mas "Como
    llegar" con `enlaceComoLlegar`.
  - `respuestaCalendario(evento: EventoCalendario | null, haySesion: boolean, ahora:
    Date): Response` en `respuesta-calendario.ts`: sin sesion 401; sin evento 404; si no,
    `crearIcs` con `Content-Type: text/calendar; charset=utf-8`, `Content-Disposition:
    attachment; filename="evento-vicino.ics"`, `Cache-Control: private, no-store`. La
    ruta lee la sesion y `detalle_evento`, arma el `EventoCalendario` y la llama.
  - Las fotos de los eventos se firman en el servidor con `firmarImagenesComunidad`.
  - Paginas: sin sesion -> `loginPara(ruta)`; lista con proximos y "Eventos pasados";
    detalle con todo lo de D11. El formulario avisa: "El lugar debe ser publico: quien
    vea el evento vera el punto exacto."

- [ ] **Paso 1: escribir la prueba que falla** (`respuesta-calendario.test.ts`): sin
  sesion -> 401; sin evento -> 404; con evento -> 200, `text/calendar` y el `UID` del
  evento.
- [ ] **Paso 2:** `cd apps/web && node --import tsx --test lib/comunidades/eventos/respuesta-calendario.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3:** implementar. La prueba ya entra en la CI por la linea de la Tarea 11.
- [ ] **Paso 4:** la prueba, `pnpm type-check` y `pnpm lint`. Esperado: PASS.
- [ ] **Paso 5:** `git commit -m "feat(web): paginas de eventos con asistencia y calendario"`.

### Tarea 16: Administrar > Eventos (crear, editar, cancelar, asistentes)

**Archivos:**
- Crear: `apps/web/components/comunidades/eventos/evento-form-sheet.tsx`,
  `apps/web/components/comunidades/admin/eventos-seccion.tsx`
- Modificar: `acciones-eventos.ts`, `admin/admin-panel.tsx`, `[id]/administrar/page.tsx`

**Interfaces:**
- Produce:
  - `crearEvento(input: CrearEventoInput)`, `editarEvento(input: EditarEventoInput)`,
    `cancelarEvento(eventId: string)`, `cargarAsistentes(eventId: string, desde?:
    string)`.
  - `EventoFormSheet({ communityId, evento?: FilaEvento, open, onClose })` en
    `BottomSheet`: titulo, descripcion, fecha y hora de inicio, fin opcional, lugar con
    `LocationPicker` (`showRadiusControl={false}`, `showRadiusPreview={false}`,
    `allowGeolocation`, placeholder "Busca el lugar del evento"), nombre del lugar,
    direccion (se llena con la del buscador), foto (con `subirImagenesComunidad`, una
    imagen) y cupo. Convierte con `aUtcDesdePuebla` y valida con `crearEventoSchema`
    antes de llamar.
  - `EventosSeccion({ communityId, iniciales: FilaEvento[] })`: lista de proximos con
    Editar, Cancelar (`ConfirmarDialog`: "Cancelar evento" / "Avisaremos a quienes
    marcaron Asistire.") y Asistentes (hoja con la lista paginada).

- [ ] **Paso 1:** `pnpm type-check` con los usos escritos. Esperado: FAIL.
- [ ] **Paso 2:** implementar.
- [ ] **Paso 3:** `pnpm type-check` y `pnpm lint`. Esperado: sin errores.
- [ ] **Paso 4:** `git commit -m "feat(web): crear, editar y cancelar eventos desde administrar"`.

### Tarea 17: Muro: proximo evento, tarjeta en su publicacion y fijadas

**Archivos:**
- Crear: `apps/web/components/comunidades/proximo-evento.tsx`,
  `apps/web/components/comunidades/fijadas.tsx`,
  `apps/web/app/(marketplace)/comunidades/acciones-muro.ts`
- Modificar: `[id]/page.tsx`, `muro-comunidad.tsx`, `post-card.tsx`

**Interfaces:**
- Produce:
  - `cargarEventosDePublicaciones(postIds: string[])`, `fijarPublicacion(postId: string,
    fijar: boolean)`.
  - La pagina lee en su `Promise.all` el proximo evento (`eventos_de_comunidad`, limite
    1), las fijadas y los eventos de las publicaciones iniciales.
  - `ProximoEvento({ evento, communityId })`: tarjeta arriba del muro con "Ver todos los
    eventos".
  - `Fijadas({ publicaciones: PublicacionFijada[], ... })`: arriba del muro, con la
    etiqueta "Fijada".
  - `MuroComunidad` recibe `initialEventos` y pide los de cada pagina nueva.
  - `PostCard` recibe `evento?: EventoDePublicacion`, `fijada?: boolean`, `puedoFijar?:
    boolean`; con evento pinta `EventoTarjeta` compacta; el menu suma "Fijar" o "Quitar
    de fijadas" cuando `puedoFijar` y es raiz.

- [ ] **Paso 1:** `pnpm type-check` con los usos escritos. Esperado: FAIL.
- [ ] **Paso 2:** implementar.
- [ ] **Paso 3:** `pnpm type-check` y `pnpm lint`. Esperado: sin errores.
- [ ] **Paso 4:** `git commit -m "feat(web): proximo evento y fijadas en el muro"`.

### Tarea 18: Administrar > Miembros y Numeros

**Archivos:**
- Crear: `apps/web/components/comunidades/admin/miembros-seccion.tsx`,
  `apps/web/components/comunidades/admin/numeros-seccion.tsx`,
  `apps/web/app/(marketplace)/comunidades/acciones-miembros.ts`,
  `apps/web/lib/comunidades/miembros.ts` (con `miembros.test.ts`)
- Modificar: `comunidad-miembros-drawer.tsx`, `[id]/administrar/page.tsx`,
  `admin/admin-panel.tsx`

**Interfaces:**
- Produce:
  - `puedoSacar(miRol: RolComunidad, rolDelOtro: RolComunidad, esYo: boolean): boolean`
    (`RolComunidad` ya existe en `tipos.ts:77`);
    `siguienteCursorPadron(filas: { joined_at: string; user_id: string }[], pagina:
    number): { joined_at: string; user_id: string } | null`.
  - Acciones: `expulsarMiembro(input)`, `quitarVeto(input)`, `cargarVetados(communityId)`,
    `cargarNumeros(communityId)`.
  - Padron de 50 en 50 por `(joined_at, user_id)` con "Cargar mas", en el cajon y en
    administrar (cambia el `.limit(200)` y `LIMITE_PADRON`).
  - `MiembrosSeccion`: "Sacar" donde `puedoSacar`; dialogo con "Tambien vetar (no podra
    volver a entrar)" marcado por defecto; lista de vetados con "Quitar veto".
  - `NumerosSeccion`: miembros activos, altas en 7 y 30 dias, altas por enlace, eventos
    proximos y asistentes de los ultimos 5 eventos.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("quien puede sacar a quien", ...);
  // owner saca a member y a moderator, no a si mismo; moderator saca a member, no a moderator ni a owner
test("cursor del padron", ...);   // pagina llena -> ultimo; pagina corta -> null
```

- [ ] **Paso 2:** `cd apps/web && node --import tsx --test lib/comunidades/miembros.test.ts`. Esperado: FAIL.
- [ ] **Paso 3:** implementar.
- [ ] **Paso 4:** la prueba, `pnpm type-check` y `pnpm lint`. Esperado: PASS.
- [ ] **Paso 5:** `git commit -m "feat(web): sacar y vetar miembros, padron paginado y numeros"`.

### Tarea 19: Insignia de organizador y /admin/comunidades

**Archivos:**
- Crear: `apps/web/app/admin/comunidades/page.tsx`, `apps/web/app/admin/comunidades/actions.ts`
- Modificar: `detalle-cabecera.tsx`, `[id]/page.tsx`, `components/layout/admin-sidebar.tsx`

**Interfaces:**
- Produce:
  - `DetalleCabecera` recibe `organizador?: IdentidadOrganizador | null`: insignia
    (`BadgeCheck`) y "Organiza: <nombre>" con enlace a `/vendedor/<organizador_id>`; el
    nombre largo se corta (`min-w-0 truncate`).
  - `/admin/comunidades`: `requireAdminPage()`; buscador `?q=`; lista de
    `buscar_comunidades_admin`; boton "Verificar organizador" o "Quitar verificacion".
  - `verificarComunidad(communityId: string, verificar: boolean)` (`"use server"`, con
    `requireAdminPage`).
  - Las dos RPC se llaman con el cliente de la sesion, no con `createAdminClient()`:
    miran `has_role(auth.uid(), 'admin')`.
  - Barra de admin: `{ href: "/admin/comunidades", label: "Comunidades", icon: Users }`.

- [ ] **Paso 1:** `pnpm type-check` con los usos escritos. Esperado: FAIL.
- [ ] **Paso 2:** implementar.
- [ ] **Paso 3:** `pnpm type-check`, `pnpm lint` y `node scripts/check-rutas.mjs`.
  Esperado: sin errores.
- [ ] **Paso 4:** `git commit -m "feat(web): insignia de organizador y verificacion desde admin"`.

### Tarea 20: Avisos de eventos y arreglos de copy

**Archivos:**
- Crear: `apps/web/lib/notificaciones/destino.ts`
- Modificar: `app/(marketplace)/notificaciones/notification-list.tsx`,
  `components/comunidades/fundar-drawer.tsx`, `lib/comunidades/errores.ts`,
  `.github/workflows/security.yml`
- Prueba: `apps/web/lib/notificaciones/destino.test.ts`

**Interfaces:**
- Produce:
  - `getNotificationHref(tipo, data)` (con la firma que ya tiene) y su `esUuid` pasan
    tal cual de `notification-list.tsx` a `lib/notificaciones/destino.ts`, un modulo
    normal sin React, y la lista lo importa. Ahi se suma `comunidad_evento` ->
    `/comunidades/<community_id>/eventos/<event_id>` si los dos son UUID; si solo la
    comunidad, `/comunidades/<community_id>`; si no, `/?feed=comunidades`.
  - `TIPO_CONFIG.comunidad_evento` (`CalendarDays`, etiqueta "Evento").
  - `fundar-drawer.tsx:277`: "Elige una direccion y ajusta el marcador. Se guarda como zona
    aproximada; podras mover el centro despues."
  - `errores.ts`: fuera la entrada de "El centro solo se puede mover hasta 1 km...".
  - Regla de todo aviso de evento, el de hoy y el que se sume (`nuevo`, `cambio`,
    `cancelado`, recordatorios): no sale para un evento `oculto_por_moderacion`. Hoy lo
    cortan editar y cancelar (Tarea 5); `nuevo` sale al crear, cuando el evento aun no
    puede estar oculto.

- [ ] **Paso 1: escribir la prueba que falla:**

```ts
test("comunidad_evento lleva a la pagina del evento", ...);
  // con los dos UUID -> /comunidades/<c>/eventos/<e>; sin event_id -> /comunidades/<c>; sin nada -> /?feed=comunidades
test("los otros avisos de comunidades no cambian", ...);
```

- [ ] **Paso 2:** `cd apps/web && node --import tsx --test lib/notificaciones/destino.test.ts`.
  Esperado: FAIL, no existe el modulo.
- [ ] **Paso 3:** implementar. Sumar `"lib/notificaciones/*.test.ts"` a la linea de la
  Tarea 11 en la CI.
- [ ] **Paso 4:** la prueba y `pnpm type-check`. Esperado: PASS.
- [ ] **Paso 5:** `git commit -m "feat(web): avisos de eventos y texto correcto al fundar"`.

### Tarea 21: Revision, build y PR sin merge (T-40 a T-43)

- [ ] **Paso 1:** skill `codex-review-loop`, hasta 3 iteraciones, con el reporte final de
  `CLAUDE.md`. Ademas, un solo agente en Fable para la revision adversarial de la
  migracion (RLS, grants, veto, concurrencia, borrado de cuenta y reversion).
- [ ] **Paso 2:** `pnpm lint`, `pnpm type-check` y `pnpm build` en la raiz, mas todas las
  pruebas nuevas. Esperado: todo en verde.
- [ ] **Paso 3 (Pedro):** OK para aplicar la migracion en vicino-staging con
  `node scripts/staging/reaplicar-migracion.mjs 20261214120000
  docs/rollback/20261214120000_comunidades_organizadores_rollback.sql` y sembrar datos de
  prueba. Si falta `VICINO_SUPABASE_PAT` o `.staging/staging.json`, Pedro los pone por la
  ventana `.cmd`; la sesion no abre esos archivos.
- [ ] **Paso 4:** web local en :3100 contra staging; revisar a 375 x 812 y a 1280 x 800:
  invitacion con y sin sesion y cada estado, Invitar, Eventos (crear, editar, cancelar,
  asistir, calendario, como llegar), muro con proximo evento y fijadas, Miembros, Numeros,
  insignia, `/admin/comunidades` y avisos. `curl -I` a `/comunidades/unirse/<token>`
  muestra `Referrer-Policy: no-referrer`.
- [ ] **Paso 5:** commit final si hubo arreglos, `git push -u origin
  claude/comunidades-organizadores-4ed4af` y PR a `master` sin merge, con el reporte de
  GATE 0, el de revision, los pasos de Pedro y los limites conocidos: los residuos 40P01
  de la cabecera de la migracion (los arreglos de A y B quedan por decidir), y que un
  evento `oculto_por_moderacion` no lo ve nadie, tampoco el mando, y solo se cierra
  llamando a `cancelar_evento_comunidad` (ninguna lectura lo devuelve, Tarea 4). Luego
  `get_status` / `bind_pr`. La CI de "Production database types" queda en rojo hasta
  T-50.

## Despues del PR (Pedro)

- T-50: `node scripts/apply-migration.mjs
  supabase/migrations/20261214120000_comunidades_organizadores.sql --dry-run`, y aplicar
  fuera de las 09:00 UTC.
- T-51: bajar el artefacto `database-types-production` de la CI y subirlo tal cual si
  difiere del archivo editado a mano.
- T-52: merge cuando la CI este en verde.
- T-53: revision en produccion a 375 px con una comunidad de prueba del equipo, y Sentry
  durante 24 h. Aqui se prueba de verdad crear una cuenta desde un enlace.
- T-54: verificar la comunidad del primer organizador.
