# Design - Comunidades para organizadores (fase 1)

> Change `2026-12-06-comunidades-organizadores`. Lo que esta marcado **[builder]** es una
> decision menor que tomo quien implementa; todo lo demas lo decide este documento.

## Restricciones que no se negocian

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

## Enfoques considerados

- **A. El evento como publicacion especial del muro.** Lo mas rapido, pero mete fecha,
  cupo y asistencias en una tabla con topes y reglas pensadas para publicaciones.
- **B. Tablas propias de eventos y asistencias; cada evento abre su hilo en el muro.**
  Elegido por Pedro el 6-dic. Queda limpio para recordatorios, pagina publica y numeros
  (fase 2) sin tocar las reglas del muro.
- **C. Una "Organizacion" por encima de las comunidades.** Demasiado para 3 organizadores.

## D1. Modelo de datos

Tablas nuevas (todas con RLS, sin grants de cliente):

- `community_invites`: `id`, `community_id` (FK, cascade), `token` (text unico, 64
  caracteres hex: dos `gen_random_uuid()` sin guiones, 244 bits de azar; no hace falta
  pgcrypto, que el repo no usa y PGlite no trae cargado), `creada_por` (FK profiles, set null),
  `created_at`, `expira_at`, `max_usos` (null = sin tope, 1 a 5000), `usos` (int >= 0),
  `entra_directo` (bool), `revocada_at`.
- `community_invite_redemptions`: `invite_id` (FK, cascade), `user_id` (FK, cascade),
  `resultado` (`miembro` | `solicitud`), `created_at`. PK (`invite_id`, `user_id`).
- `community_events`: `id`, `community_id` (FK, cascade), `creado_por` (FK, set null),
  `post_id` (FK a `community_posts`, set null), `titulo` (3-120), `descripcion` (0-2000),
  `inicia_at`, `termina_at` (null o > inicia y <= inicia + 14 dias), `lugar_nombre`
  (3-120), `lugar_direccion` (0-200), `lugar_lat` y `lugar_lng` (double precision, los
  dos o ninguno, en rango; sin PostGIS porque la fase 1 no busca eventos por distancia y
  el arnes de PGlite simula `geography`), `foto_path`,
  `cupo` (null o 1-100000), `asistentes_count`, `cancelado_at`, `created_at`,
  `updated_at`, `ultimo_aviso_cambio_at`.
- `community_event_rsvps`: `event_id` (FK, cascade), `user_id` (FK, cascade),
  `created_at`. PK (`event_id`, `user_id`).
- `community_bans`: `community_id` (FK, cascade), `user_id` (FK, cascade), `vetado_por`
  (FK, set null), `created_at`. PK (`community_id`, `user_id`).
- `community_post_pins`: `post_id` (PK, FK a `community_posts`, cascade), `community_id`
  (FK, cascade), `fijada_por` (FK, set null), `created_at`. **Tabla aparte, no columnas en
  `community_posts`** (decision tomada tras la revision del 6-dic): `community_posts`
  tiene GRANT SELECT de TABLA a `authenticated` (seccion 5.3 de `20260912200000`), asi
  que una columna nueva ahi se leeria por REST, y `fijada_por` delataria quien es dueno o
  moderador (rompe la decision 11 y el padron privado).

Columnas nuevas: `communities.organizador_id` (FK, set null),
`communities.organizador_verificado_at`, `communities.organizador_verificado_por`.
`communities` si tiene grants por columna, asi que una columna nueva nace sin lectura de
cliente, igual que `centro_fundacion`; ninguna recibe grant: se leen por RPC.

## D2. Invitaciones

- **Quien:** el mando (owner o moderador) crea, lista y revoca.
- **Opciones:** caducidad de 7, 30 (por defecto), 90 o 365 dias; tope de usos opcional;
  `entra_directo` solo cuenta en una comunidad privada (en una publica siempre entra).
  Con `entra_directo = false`, canjear crea una solicitud normal de union.
- **El token se guarda en claro** en una tabla que ningun cliente lee; solo el mando lo
  recupera por RPC. Cambio frente a la pagina de Notion ("solo la huella"): los QR
  impresos y los grupos de WhatsApp viven meses y el organizador tiene que poder volver a
  copiar su enlace. Con 244 bits de azar no hace falta freno de intentos. El token viaja
  en la ruta, asi que puede quedar en los registros de Vercel (solo el equipo los ve);
  revocar el enlace es la defensa si se filtra.
- **Canjear** (`canjear_invitacion_comunidad`) aplica las mismas reglas que entrar hoy:
  sesion, cuenta no oculta, sin bloqueo con quien manda, sin veto (D6), comunidad viva,
  tope de 20 comunidades vivas y 10 altas por 24 h. Toma la fila de la invitacion con
  `FOR UPDATE`, cuenta el uso una sola vez por persona y registra el canje. Si la persona
  ya es miembro devuelve `ya_eras_miembro` sin gastar uso.
- **El pase de una privada.** Hoy entrar a una privada exige "pase":
  `solicitud_aceptada_vigente` = la ULTIMA solicitud resuelta fue aceptada (salir y volver
  no lo pierde; un rechazo posterior si). Canjear un enlace con `entra_directo` en una
  privada deja registrada una solicitud ya resuelta como `aceptada` (el enlace es una
  aprobacion por adelantado del mando), asi quien entro por enlace sale y vuelve igual
  que quien entro por solicitud. **[builder]** PASO 0: leer los CHECK e indices de
  `community_join_requests` antes de insertar filas ya resueltas.
- **Pagina** `/comunidades/unirse/[token]`: valida la forma del token antes de tocar la
  base, pide la vista previa a `vista_invitacion_comunidad` (solo `service_role`, desde el
  servidor) y muestra nombre, foto, categoria, miembros, organizador verificado y, solo
  si la comunidad es publica, el proximo evento (en una privada los eventos son de los
  miembros, y un enlace que crea solicitud no garantiza entrar). Sin sesion: "Crear
  cuenta" y "Ya tengo cuenta" con `?next=` de vuelta. Con sesion: "Unirme", que canjea y
  lleva a la comunidad. Caducada, revocada, agotada o no disponible: mensaje claro, sin
  decir mas.
- La pagina lleva `noindex` y `Referrer-Policy: no-referrer`. El token NO debe llegar a
  Sentry: la ruta se reporta como `/comunidades/unirse/[token]` y se limpia de URLs y
  breadcrumbs con el modulo de `lib/observability` (con prueba).
- Comparte: copiar enlace, WhatsApp (`https://wa.me/?text=`) y QR con `qrcode` (ya es
  dependencia). En la web el QR se descarga como PNG. En la app nativa una descarga no
  hace nada (el WebView de Android no tiene manejador de descargas y no hay plugin de
  archivos), asi que la app pinta el QR grande en pantalla y "Abrir imagen" abre con
  `@capacitor/browser` una ruta que devuelve el PNG a partir del token solo (sin sesion:
  ese navegador no comparte la sesion de la app). La ruta valida la forma del token y no
  toca la base: el PNG no dice nada que el enlace no diga ya.
- RPC: `crear_invitacion_comunidad`, `revocar_invitacion_comunidad`,
  `invitaciones_de_comunidad` (mando), `canjear_invitacion_comunidad` (`authenticated`) y
  `vista_invitacion_comunidad` (solo `service_role`).

## D3. Eventos

- **Quien crea, edita y cancela:** el mando.
- **El evento es de la comunidad, no de quien lo creo** (decision tomada tras la revision
  del 6-dic). Lo ve quien puede ver la comunidad hoy (publica = toda sesion; privada =
  miembros activos), con la comunidad viva y el evento no oculto por moderacion. NO se
  usa `puedo_ver_publicacion` del hilo para decidirlo: esa funcion esconde todo lo que
  publico una cuenta suspendida o bloqueada, y suspender a un moderador no puede apagar
  los eventos de toda la comunidad (el criterio que ya documenta `hay_bloqueo_con` en
  `20260912200000`: "la suspension de UNA cuenta no puede apagarla para todos"). El punto
  exacto del lugar se ve igual: el formulario avisa que debe ser un lugar publico.
- **Asistir:** solo miembros activos. `alternar_asistencia_evento` toma la fila del evento
  con `FOR UPDATE` y respeta el cupo; no se puede en un evento cancelado o terminado
  (`coalesce(termina_at, inicia_at + 4 h) < now()`).
- **Quien va:** los nombres solo los ve el mando (`asistentes_de_evento`); los demas ven
  el conteo y si ellos mismos van.
- **RPC:** `crear_evento_comunidad`, `editar_evento_comunidad`,
  `cancelar_evento_comunidad`, `alternar_asistencia_evento`, `eventos_de_comunidad`
  (proximos primero), `detalle_evento`, `eventos_de_publicaciones` y
  `asistentes_de_evento`.
- **Hilo en el muro:** crear el evento inserta una publicacion de quien lo crea en la
  comunidad, con el titulo como unico texto y sin imagenes, y guarda su id en `post_id`.
  Fecha, lugar, foto y cupo NO se copian a la publicacion: los pinta la tarjeta del
  evento, que siempre lee el dato vivo. Editar el titulo reescribe ese texto. Sin
  imagenes en la publicacion se evita el CHECK `community_posts_imagenes_validas`, que
  ata cada ruta al autor de la fila y fallaria cuando otro moderador cambie la foto. La
  insercion la hace la RPC del evento directo en la tabla, asi que no pasa por el ledger
  `community_post_quota`: los eventos tienen su propio tope (D9). Los comentarios del
  evento son los de esa publicacion.
- **Foto del evento:** va al bucket `community-media` con la misma ruta que las fotos del
  muro (`<community_id>/<quien la sube>/<archivo>`) y la RPC la valida con la misma regla
  que `publicar_en_comunidad`; asi la lee quien puede leer la comunidad.
- **La publicacion es solo el hilo.** Si la moderacion la oculta (`is_hidden`), el evento
  deja de verse: los reportes van por el flujo que ya existe. Si se borra, el evento NO
  se cancela: se queda sin hilo (`post_id` en null por la FK) y la siguiente edicion del
  mando abre un hilo nuevo. Sin trigger de borrado, por tres casos que lo harian dano:
  `delete_user_data` borra en duro las publicaciones de quien borra su cuenta;
  `eliminar_publicacion_comunidad` deja al autor borrar lo suyo aunque ya no sea mando
  (un exmoderador cancelaria eventos), y una cancelacion por borrado avisaria a los
  asistentes de algo que nadie decidio. Cancelar es solo `cancelar_evento_comunidad`: el
  mando, o un admin o moderador global de VICINO (los mismos roles que ya pueden borrar
  publicaciones).
- **El evento se modera tambien por su id** (21-dic). Es un tipo de contenido reportable
  (`reports.target_type = 'community_event'`): boton en su pagina para quien tiene sesion,
  cola propia en `/admin/moderation/community-events` y las mismas acciones que el resto
  (ocultar, restaurar, resolver, desestimar), con hilo o sin el. Ocultarlo o restaurarlo
  por su id mueve tambien su hilo, y al reves, para que las dos marcas no se contradigan;
  si el hilo se borra, sus reportes abiertos pasan al evento. Se reporta solo lo que
  `detalle_evento` le ensena a quien reporta. Migraciones `20261221203500` y
  `20261221203600`.
- **Sin sesion, un evento cancelado** conserva su pagina (quien tenga el enlace ve que ya
  no se hace), pero sin direccion ni punto del mapa, tampoco en el `.ics`.
- **El muro** pide `eventos_de_publicaciones(post_ids[])` para pintar la tarjeta del evento
  dentro de su publicacion, sin cambiar `feed_muro_comunidad`. Arriba del muro va la
  tarjeta del proximo evento, y hay una lista `/comunidades/[id]/eventos` y una pagina
  `/comunidades/[id]/eventos/[eventId]`.
- **Calendario:** en la web, archivo `.ics` desde una ruta con sesion y enlace de Google
  Calendar. En la app nativa, solo Google Calendar, abierto con `@capacitor/browser` como
  los enlaces del negocio: el `.ics` no sirve ahi, porque ese navegador no comparte la
  sesion de la app (la ruta recibiria una peticion sin sesion) y el WebView no maneja
  descargas. El calendario del iPhone desde la app queda para la fase 2 (pide un plugin
  nativo y una version nueva en las tiendas). Firmado por Pedro con el resto del diseno
  el 6-dic.
- **Mapa:** se elige con `components/map/location-picker` y se muestra con un mapa chico y
  "Como llegar" a Google Maps.

## D4. Anuncios fijados

Hasta 3 por comunidad, solo publicaciones raiz no ocultas, solo el mando
(`fijar_publicacion_comunidad`). Viven en `community_post_pins` (D1).
`publicaciones_fijadas_de_comunidad` devuelve las mismas columnas que el muro mas
`fijada_at`, con los mismos filtros de visibilidad, y nunca dice quien fijo; una
publicacion oculta deja de contar y una borrada se lleva su fila por la FK.

## D5. Organizador verificado

- Solo un admin de VICINO (`has_role(auth.uid(), 'admin')`) verifica o quita, desde una
  pagina nueva `/admin/comunidades` (buscar por nombre y un boton).
- Verificar guarda como organizador al dueno de ese momento. La insignia vale mientras
  `organizador_id = owner_id` y su perfil no este oculto: si el mando cambia de manos, se
  apaga sola y el admin decide de nuevo.
- La cabecera de una comunidad verificada muestra la insignia y "Organiza: <nombre del
  negocio o nombre>" con enlace a su tienda o perfil. **Esto levanta la decision 11 de
  2026-09-05 solo para comunidades verificadas**: el organizador pidio aparecer al pedir
  la verificacion. Las demas siguen sin decir quien las fundo.
- RPC: `verificar_comunidad_organizador(p_community_id, p_verificar)` (solo admin) e
  `identidad_organizador(p_community_id)` (quien puede ver la comunidad).

## D6. Expulsar y vetar

- El dueno saca a cualquiera menos a si mismo; un moderador solo a miembros.
- Sacar pone `left_at`, deja el rol en `member`, borra sus asistencias a eventos futuros
  de esa comunidad y cancela sus solicitudes pendientes. Vetar (por defecto si) agrega la
  fila en `community_bans`. No se le avisa a la persona.
- **En una privada, sacar tambien quita el pase** (decision tomada tras la revision del
  6-dic): registra una solicitud ya resuelta como `rechazada`, que es la forma que ya
  existe de revocarlo (`solicitud_aceptada_vigente` mira la ultima resuelta). Sin eso,
  sacar sin vetar no serviria de nada en una privada: la persona volveria con un toque
  por `alternar_membresia_comunidad`. Para volver tendra que pedirlo y que el mando lo
  acepte, o usar un enlace que entre directo.
- **El veto lo garantiza la base, no cada RPC.** Dos triggers `BEFORE`: uno en
  `community_members` que rechaza que la fila de un vetado quede activa (INSERT con
  `left_at` nulo, o UPDATE que pasa `left_at` de algo a nulo, que es lo que hace el
  `ON CONFLICT` de `alternar_membresia_comunidad`), y otro en `community_join_requests`
  que rechaza que la solicitud de un vetado quede `pendiente` o `aceptada` (la
  `rechazada` que deja la expulsion si pasa). Mismo mensaje y codigo que el bloqueo:
  `'No puedes unirte a esa comunidad.'`, `42501`. Asi las cuatro puertas (`alternar_membresia_comunidad`,
  `solicitar_union_comunidad`, `resolver_solicitud_union` y `canjear_invitacion_comunidad`)
  quedan cubiertas sin reescribir el cuerpo de las tres que ya existen, y tambien
  cualquier puerta futura. Es el mismo patron que `bloqueo_cancela_solicitudes_union`.
  `canjear_invitacion_comunidad` ademas lo comprueba antes, para no gastar un uso.
- Publicar y comentar ya exigen ser miembro (`publicar_en_comunidad`), asi que un vetado
  tampoco escribe. En una comunidad publica puede seguir leyendo, como cualquiera con
  sesion.
- El mando ve la lista de vetados y puede quitar un veto.
- Nombres: `community_bans`, `expulsar_miembro_comunidad(p_community_id, p_user_id,
  p_vetar default true)`, `quitar_veto_comunidad` y `vetados_de_comunidad`. Ojo: el
  `autor_vetado_para_mi` que ya existe habla de bloqueo o cuenta suspendida, no de este
  veto; los comentarios de la migracion lo dicen para que nadie los confunda.
- Para avisar sin molestar a quien tiene bloqueo con quien hizo la accion basta
  `hay_bloqueo_con(destinatario)`: dentro de la RPC `auth.uid()` es quien actua y el
  bloqueo es bidireccional.

## D7. Numeros para el organizador

`numeros_de_mi_comunidad` (solo mando) devuelve conteos: miembros activos, altas en 7 y
30 dias, altas por enlace, eventos proximos y asistentes de los ultimos 5 eventos. Nada
por persona. Las visitas a tiendas quedan para la fase 2.

## D8. Avisos dentro de la app

- Tipo `comunidad_evento` con `data.accion` = `nuevo`, `cambio` o `cancelado`, y
  `community_id` y `event_id`. Lo pinta `notificaciones/notification-list.tsx` con
  enlace a la pagina del evento.
- `nuevo` va a los miembros activos; `cambio` y `cancelado`, a quien marco "Asistire".
  Nunca a quien hizo la accion, a perfiles ocultos ni a quien tenga bloqueo con quien
  hizo la accion. Se escriben con `comunidad_notifica`, como los demas avisos de
  comunidades. No se mira `acepta_notificacion`: hoy esa preferencia solo gobierna el
  push (la lee `send-push`) y ningun aviso de comunidades dentro de la app la consulta.
  Quien no quiera los avisos de una comunidad puede salirse; el tope de 5 eventos al
  dia por comunidad acota el ruido.
- `cambio` solo sale si cambio la fecha, la hora o el lugar, y a lo mas una vez por hora
  por evento (`ultimo_aviso_cambio_at`).
- Sin push en esta fase.

## D9. Topes

| Que | Tope |
|---|---|
| Invitaciones vigentes por comunidad | 10 |
| Invitaciones creadas por comunidad cada 24 h | 20 |
| Eventos creados por comunidad cada 24 h | 5 |
| Eventos proximos por comunidad | 30 |
| Fijadas por comunidad | 3 |
| Aviso de cambio por evento | 1 por hora |

Los topes nuevos se suman a `comunidades_limite`, que es donde viven los demas.
**[builder]** el `CREATE OR REPLACE` conserva todas las claves y valores que ya tiene, y
el bloque `DO $verify$` lo comprueba clave por clave.

## D10. Borrado de cuenta

Las FK nuevas son `cascade` (asistencias, canjes, vetos de la persona) o `set null`
(autor de evento, de invitacion, de veto, de fijada y organizador). `delete_user_data`
borra en duro las publicaciones de la persona: los eventos que abrio siguen, sin hilo y
con `creado_por` en null (D3), y sus fijadas se van con sus publicaciones. **[builder]**
PASO 0: leer la ultima version de `delete_user_data` y comprobar en la prueba SQL que
borrar una cuenta con eventos, invitaciones, asistencias, fijadas y vetos no falla.

## D11. Interfaz a 375 px

- Cabecera: insignia y "Organiza" (solo verificadas); el nombre largo no desborda.
- Detalle: tarjeta del proximo evento, fijadas, muro con la tarjeta del evento en su
  publicacion, enlace a "Eventos".
- Evento: foto, fecha y hora, lugar con mapa y "Como llegar", cupo, "Asistire",
  "Agregar a mi calendario" y comentarios.
- Administrar, secciones nuevas: Invitar (crear, copiar, WhatsApp, QR, lista con usos y
  caducidad, revocar), Eventos (crear, editar, cancelar, ver asistentes), Miembros
  (sacar y vetados; padron paginado mas alla de 200) y Numeros.
- Menu de la publicacion: "Fijar" y "Quitar de fijadas" para el mando.
- Formularios en hojas inferiores, componentes de `components/ui` y de glisse como el
  resto de comunidades. Revisar a 375 x 812 y a 1280 x 800.

## D12. Pruebas y CI

- SQL con PGlite, en un script nuevo con el patron de `scripts/test-community-identity-sql.ts`
  (roles reales con `SET ROLE authenticated`): cada RPC, cada tope, cada puerta del veto,
  cupo, avisos, moderacion por la publicacion, borrado de cuenta y que `anon` y
  `authenticated` no lean las tablas nuevas.
- Concurrencia: PGlite tiene una sola conexion, asi que los dos casos "a la vez" (ultimo
  uso de un enlace, ultimo lugar de un evento) se prueban en secuencia y, ademas, la
  prueba lee `pg_get_functiondef` y exige que esas RPC tomen la fila con `FOR UPDATE`.
  Un job de Postgres real en la CI no entra en esta fase (hoy no hay ninguno).
- Node: validadores Zod en `@vicino/shared`, el `.ics`, el enlace de Google Calendar, la
  conversion a hora de Puebla y la limpieza del token para Sentry.
- La CI (`security.yml`) corre las pruebas SQL de comunidades que ya existen y las
  nuevas. **[builder]** si alguna de las viejas ya fallaba en master, arreglarla o
  dejarla documentada antes de sumarla.

## D13. Tipos, migraciones y puesta en produccion

- Una sola migracion, `20261214120000_comunidades_organizadores.sql`: una transaccion,
  todo o nada, un solo `--dry-run` y un solo comando para Pedro. Su reversion va en
  `docs/rollback/20261214120000_comunidades_organizadores_rollback.sql`, como las demas.
  No reescribe el cuerpo de ninguna funcion existente salvo `comunidades_limite` (D9) y,
  si hace falta para el borrado de cuenta, `delete_user_data` (D10).
- Cierre del 21-dic, `20261221190000_comunidades_indices_y_cursores.sql`: indices que
  empiezan por cada llave foranea de una columna, `asistentes_de_evento` y
  `vetados_de_comunidad` por paginas (fecha, persona) y el sello de la rechazada en
  `expulsar_miembro_comunidad`. No cambia tablas, policies ni filas. Comprueba antes que
  los tres cuerpos vivos son los de `20261214120000` y, si no, se detiene sin aplicar nada.
  Va antes que la web que manda los argumentos nuevos.
- Desde el 15-dic hay migraciones posteriores que tambien definen `delete_user_data`, asi
  que la reversion de `20261214120000` ya no se corre sola: habria que rehacerla antes a
  partir de los cuerpos vivos, y correr primero la de `20261221190000`.
- `apps/web/types/database.types.ts` se edita a mano. El check "Production database
  types" queda en rojo hasta que Pedro aplique la migracion; despues se baja el
  artefacto `database-types-production` de la CI y se sube tal cual.
- Orden: PR con CI verde (salvo tipos) -> Pedro aplica con `scripts/apply-migration.mjs`
  (`--dry-run` primero, fuera de las 09:00 UTC) -> tipos en verde -> merge (decide
  Pedro) -> revision en produccion a 375 px -> Sentry 24 h.

## Fuera de este change

La simulacion con las cuentas de Tabasco. Desde el 18-nov esas 30 cuentas estan ocultas
en produccion (`20261102120000_cuentas_internas`) y las `@demo` no pueden entrar
(`20261118140000`). Donde y como correrla lo decide Pedro; va en su propio change.
