# Pendientes técnicos — jornada 26-sep-2026

> **Registro histórico, cerrado el 28-dic-2026.** Ya no es la lista de trabajo: lo vigente está en
> `PROGRESS.md` y en Notion. Las casillas sin marcar quedaron como estaban y no prueban que algo siga
> pendiente. Los números de línea que citan los planes de `docs/planes-2026-09-26` son de aquella fecha.

Fuente: plan técnico PT00–PT10 que Javier dejó en Notion
(`3de98e8a0cfa81cc812ef86a0ca65263`, exportado sin conexión) + lo encontrado en
la investigación del 26-sep. La conexión de Notion de Pedro no llega a esa
página: los resultados se registran aquí y en el informe para que Javier los
sincronice (D01/D02/A01–A05). No se afirma haber actualizado Notion.

**Reglas que manda el plan:**
- Todo el diseño queda bajo revisión de Javier (onboarding, layouts, márgenes,
  botones, brand book, Liquid Glass). Al corregir errores se conserva la
  apariencia aprobada.
- La retención de Vercel (`ignoreCommand` + `hold-production-for-s04.mjs`) se
  mantiene hasta validar S04 y los recorridos críticos.
- Nada de cuentas reales como fixtures ni del seed excluido de la entrega.
- Por bloque: diagnóstico → cambio acotado → pruebas → SHA/entorno → informe.
  Distinguir código / desplegado / probado en dispositivo.

**Orden:** PT00 → PT01 + preparación PT02 → PT03 → PT04/PT05/PT06 → PT07 → PT08.
PT09 es conciliación de antecedentes; PT10 no bloquea.

---

## Hecho antes de la lista (26-sep)

- [x] Play Store: la prueba cerrada no llegaba a los verificadores porque las listas
      estaban en el segmento «Alpha» (sin versión) y el AAB 7 en «VICINO» (sin
      verificadores). AAB 8 / 1.7 enviado a revisión en «VICINO» con el Grupo de
      Google `vicino-verificadores@googlegroups.com` (miembros: conteo en Notion).
- [x] `4352bba` versionCode 8 / 1.7 (solo `build.gradle`).
- [~] `9d03f7a` `assetlinks.json` con la huella de la clave de firma de Play.
      En código; llega a producción cuando se levante la retención.

## PT00 — Conciliar avances y preparar entorno
- [x] Estado inicial (26-sep): producción sirve `4b6be86` (16-sep); master
      `84e1dde` retenido por `ignoreCommand`. Ledger de prod = 175 versiones; la
      única migración del repo sin aplicar es `20260925010000` (S04).
      `20260912300000` y `20260912310000` sí están aplicadas.
- [x] Rama de la Mac `feat/bb03-piloto-regreso` (3 commits del 26-sep): piloto
      Liquid Glass nativo + familia Regreso (14 archivos web de diseño + Swift),
      token FCM fuera del log de AppDelegate, versión iOS 1.1 (6) subida a
      TestFlight. **No integrada a master**: es diseño bajo revisión de Javier.
- [x] Acceso de administración a Supabase: la Management API responde desde
      esta máquina (`scripts/db-query.mjs`, token del `.env`, sin imprimirlo).
      El 401 del plan fue de otra máquina.
- [x] Staging `vicino-staging` (ref `fautpkprtlspugbqhnfy`, micro, us-west-2),
      aprobado por Pedro. Herramientas en `scripts/staging/` (estado en
      `.staging/`, fuera de git):
      - `crear.mjs` / `borrar.mjs --si`
      - `replicar-esquema.mjs`: 175 migraciones de prod; pre-hooks para la
        deriva conocida (3 policies de `media_assets`, DROP de
        `search_nearby_products_v4`, `products_services.estado`) y
        desprograma los cron que llaman a producción.
      - `igualar-con-prod.mjs`: copia de prod 10 funciones que solo existen
        allí y 20 con otra versión; iguala policies, permisos de tabla/columna
        y publicación de Realtime; no copia lo que llama a producción por red.
      - `dev-contra-staging.mjs`: web local en :3100 contra staging, sin
        Sentry, correo ni IA.
- [x] Hallazgo: el repo concede muchos más permisos que prod (staging salió
      con 34 de tabla y 369 de columna de más): prod los revocó a mano.
      Reconstruir prod solo desde el repo abriría esos permisos.
- [x] Incidente contenido: al reproducir el esquema, 2 cron del staging
      llamaron a funciones de producción (26-sep 23:00 UTC) y prod respondió
      401 (sin credencial): sin efecto en datos. El replicador ya los
      desprograma al crearlos.

## PT01 — CI rojo de Favoritos
- [x] `96f3c21`: cliente tipado con `Awaited<ReturnType<typeof createClient>>`
      (import solo de tipo). eslint 0 errores (149 avisos previos), tsc 0,
      Favoritos 17/17, check-no-todo y check-rutas 0, `pnpm build` 0 (56/56).
- [x] Security Audit verde en `96f3c21` (run 36277229185): type check + lint,
      secretos, npm audit, deriva de tipos. Vercel: cancelado por la retención.

## PT02 — Fixtures sintéticos (mínimo para PT03)
- [x] `scripts/staging/fixtures.mjs`: usuarios `@staging.vicino.test` por
      GoTrue admin, productos `[FIXTURE]` disponible/pausado/eliminado/oculto,
      bloqueo, suspensión y onboarding completo. `limpiar()` retira todo por
      esas marcas (cada corrida termina con 0 restantes). Nunca cuentas reales
      ni el seed. Nota: `contadores_nacen_en_cero` fuerza `is_hidden=false`
      al INSERT; el oculto se aplica después.
- [x] Favoritos activo/inactivo en fixtures (pendiente para PT06/S03).
      **Cerrado el 27-sep-2026:** los crea `scripts/staging/e2e-favoritos.mjs` (`29ba6ac`).
- [ ] (Después) Rankings, Mis Ventas, Mis Reseñas, Estadísticas.

## PT03 — Migración S04 y chat/ventas
- [x] Revalidado (26-sep): faltan `chats.producto_revision`,
      `sale_confirmations.{clave_idempotencia,producto_revision}` y las
      funciones `seleccionar_producto_chat`, `iniciar_confirmacion_venta` y
      `confirmar_venta`.
- [x] Dependencias vivas (paso 0, solo lectura contra prod):
      - Las columnas, enums (`listing_status`, `sale_status`) y guardas
        (`vicino_guard.bloqueados_conmigo`, `cuenta_suspendida`) que usan las
        funciones existen.
      - `messages_unique_sale_confirmed` existe (lo necesita el `ON CONFLICT`
        de `confirmar_venta`); 0 duplicados que rompan el índice único nuevo.
      - Los triggers INVOKER que actualizan `chats` al llegar un mensaje
        (`increment_unread_count`, `unhide_chat_on_new_message`) solo tocan
        `no_leidos_*`, `oculto_para_*` y `updated_at`: S04 las vuelve a
        conceder, así que el envío de mensajes no se rompe.
      - Volumen de chats, ventas y pendientes: corte de datos de producción en Notion.
- [x] Compatibilidad: el cliente nuevo solo escribe directo `status/cancelled_*`
      (cancelar) y `oculto_para_*/deleted_at_*` (ocultar chat), que S04 conserva.
      El cliente viejo de producción inserta en `sale_confirmations` y
      actualiza `*_confirmed` directo: tras aplicar S04, iniciar/confirmar
      venta falla en el cliente viejo hasta desplegar el nuevo. Ventana =
      duración del despliegue.
- [x] Staging: S04 aplica limpia sobre copia fiel de prod y pasa su DO $verify$.
- [x] `scripts/staging/probar-s04.mjs`: **35/35** por HTTP real con
      peticiones concurrentes. Cubre CAS de revisión A→B→A, formulario
      obsoleto, idempotencia, doble envío simultáneo, pérdida de respuesta,
      conflicto de clave, venta pendiente, datos inválidos, tercero sin
      permisos, pausado/eliminado/oculto/ajeno, escrituras directas cerradas
      (42501), confirmación doble simultánea (una sola vez: puntos +10/+3,
      ventas +cantidad, 1 aviso), cancelación y guarda, roles invertidos,
      bloqueo, suspensión (confirma tratos previos) y el chat que sigue
      funcionando.
- [x] **P0 "Sincronización pendiente" — causa raíz encontrada.** Prod no
      publica `sale_confirmations` en Realtime (se retiró fuera de banda; la
      migración 20260517000001 la agrega). El canal `chat:<id>` de
      chat-window la escucha junto con messages/chats; Realtime rechaza el
      canal ENTERO ("Unable to subscribe ... table: sale_confirmations") y
      no llega ni un mensaje en vivo. Afecta también al cliente actual de
      prod (4b6be86). Arreglo: `20260926100000_realtime_vuelve_a_publicar_sale_confirmations.sql`.
- [x] `scripts/staging/e2e-chat-venta.mjs`: **9/9** con dos sesiones de
      navegador reales, web local + Realtime de staging. Cubre login, mensaje
      en vivo (1-2 s), cambio de producto visto por el otro, venta iniciada
      por el comprador y confirmada por el vendedor (completada una vez),
      pérdida y recuperación de red sin duplicados, respuesta tras
      reconectar y ningún aviso de sincronización pegado. Sin el arreglo de
      Realtime fallaban 3, 4 y 8.
- [x] Reversión sin pérdida de datos:
      `docs/rollback/20260925010000_chat_producto_y_venta_atomica_rollback.sql`
      (guarda + permisos del cliente viejo; conserva columnas, índices y
      RPC). Probada en staging: el cliente viejo vuelve a crear y confirmar
      ventas. Se usa junto con Instant Rollback de Vercel a 4b6be86.
- [x] **Aplicado en producción (26-sep ~23:45 UTC, autorizado por Pedro).**
      Motivo de la urgencia: a las 23:26 UTC Alejandro retiró la retención
      (`6ee06be`) y Vercel desplegó el cliente S04 sin la migración;
      `chat/[id]/page.tsx` pide `chats.producto_revision` (42703) y no abría
      ningún chat. Se aplicaron con `apply-migration.mjs`: primero
      `20260926100000` (Realtime) y después `20260925010000` (S04).
      Verificado en prod:
      - 3 columnas, 4 funciones y el trigger existen.
      - Escritura directa cerrada; no leídos y cancelación abiertos.
      - Realtime publica `chats`, `messages`, `notifications` y `sale_confirmations`.
      - El ledger tiene las 2 versiones.
      - `chats?select=producto_revision` responde 200 (antes 400); las RPC dan 401 sin sesión.
- [ ] Probar en producción con una cuenta de prueba dedicada (no real) el
      recorrido de chat y venta en la app.
- [x] Los dos puntos que faltaba decidir: (1) con un bloqueo entre las dos
      personas una venta pendiente ya solo se puede cancelar, en la app y en
      `confirmar_venta` (`20261231001000`); (2) confirmar no revisa si el
      producto se pausó o eliminó después de iniciar, y se queda así: cuando se
      inicia la venta las dos personas ya se pusieron de acuerdo, y pausar o
      borrar la publicación no deshace ese trato. Mientras siga pendiente,
      cualquiera de las dos la puede cancelar.

## PT04 — Auth y correo
- [ ] Cuenta nueva/existente, OTP incorrecto/vencido, reenvío, recuperación, sesión activa.
- [ ] Correo propio (Resend) y límites de Auth. El detalle de la configuración, en el registro privado del equipo.
- [x] Matriz de acceso S02-B (solo lo funcional).
      **Cerrado el 27-sep-2026:** `scripts/staging/e2e-s02b-acceso.mjs` (`3d6adbd`).

## PT05 — Ubicación fuera de Puebla (Villahermosa)
- [x] Reproducido y separado (26-sep, inicio ~20:15 en otra sesión, cierre
      ~21:45 aquí). Causa: el buscador recortaba con
      `NEXT_PUBLIC_COVERAGE_RADIUS_KM` (200 km desde Puebla) y la base opera
      en todo México (`vicino_cobertura` 'operacion' = `pais`, leído en prod).
- [x] `cdc6f96`: los tres buscadores siguen la regla de la base
      (`lib/geo/cobertura-regla.ts` + `cobertura.ts`); en `radio` miden contra
      el centro de cobertura, como `dentro_de_cobertura()`.
- [x] `5e14267`: la primera búsqueda de la sesión volvía vacía y sin aviso
      (input usable a 46 ms, MapKit listo a ~820 ms): ahora espera a MapKit.
- [x] Producción: `e2e-villahermosa.mjs` **3/3** (Villahermosa 17.988,-92.920;
      Mérida; Monterrey), aparecen, se aplican y la cookie guarda el punto.
- [ ] Dispositivo: MapKit/GPS/tap/arrastre/pinch en iPhone/iPad (Javier/Pedro).

## Header móvil fijo (reporte de Pedro, 26-sep)
- [x] Inicio ~20:45, cierre ~21:50. Causa: `sticky` dentro de un
      `<div className="md:hidden">` de su misma altura; en iOS la cápsula
      nativa (CromoNativo) se desalineaba. `209caf7`.
- [x] Producción: `e2e-header-fijo.mjs` **3/3** (Home scroll 1200, ficha 700,
      listado de Solicitudes: header en top 0 con sus acciones). El detalle de
      una solicitud no se probó: hacía falta una solicitud abierta visible para el visitante.
- [x] Detalle de una solicitud probado en staging (27-sep 13:25,
      `scripts/staging/e2e-solicitudes.mjs` **9/9**): con visitante y con sesión, tras
      bajar 600 px el header queda en top 0 (56 px) y la barra de la solicitud en 56 px,
      visible. `e2e-header-fijo.mjs` ya no da OK sin datos: en prod dice «SIN DATOS»
      mientras no haya solicitudes abiertas en Puebla (2/3 el 27-sep, Home y ficha OK).
- [ ] iPhone: cápsula nativa, banners y safe areas en el build del candidato.

## S09-A — Modo campus exclusivo (definición de Javier)
- [x] `c337ef7`. Tres fallos: (1) Universidad + otra categoría mezclaba la
      fila GENERAL de esa categoría → ahora intersección dentro de la
      universidad; (2) la RLS de `seller_verification` solo deja leer la fila
      propia, así que para un no-admin los compañeros nunca llegaban (campus
      vacío) → se resuelven con el cliente de servicio en el módulo
      server-only, universidad siempre de la credencial propia, solo ids;
      (3) un fallo se veía como "sin publicaciones" → estado de error con
      Reintentar y aviso de vacío, nunca el catálogo general.
- [x] `e2e-campus-home.mjs` **11/11** contra staging (dos universidades,
      vendedor general, estudiante sin compañeros, visitante). Fixtures 0.
- [x] Producción (visitante): `/`, `/?cats=universidad`,
      `/buscar?category=universidad` 200; aviso "universidad verificada".
- [ ] 🟡 Capturas: en prod hay credenciales universitarias aprobadas
      (conteo y desglose por universidad en Notion). Faltan datos dedicados aptos para difusión — decisión de
      Pedro/Javier (sin cuentas reales ni el seed excluido).
- [x] Más de 20 en Home: el carrusel enlaza "Ver todo" a
      `/buscar?category=universidad`, que pagina con el mismo ámbito.
      **Cerrado el 27-sep-2026:** trae hasta 150 y «Ver todo» conserva la categoría (`dee3fea`).

## Reporte de Javier — chips de Home (26-sep)
- [x] Alejandro lo corrigió en `532143f` con estado local, pero dejó
      `setState` dentro de un `useEffect`: lint 1 error
      (`react-hooks/set-state-in-effect`) y **Security Audit rojo** otra vez.
- [x] Corregido sin cambiar comportamiento ni apariencia: la selección se
      re-sincroniza con `?cats=` durante el render. La doc de Next confirma
      que `replaceState` se integra con `useSearchParams`.
- [x] `scripts/staging/e2e-chips-home.mjs` 6/6 contra staging: tocar,
      destocar, ir a Buscar y volver (el reporte) y restaurar con atrás.

## PT06 — Regresiones S01/S03/S06/S07 (sin rediseñar)
- [ ] Matriz de recorridos reales con roles dedicados.
- [x] S01 «Volver» de /vender: `e2e-retorno-vender.mjs` **8/8** (27-sep, `29ba6ac`);
      arreglado que desde Mis publicaciones mandaba a la última pantalla del marketplace.
- [x] S01 paso 7 (filtro de categoría en Solicitudes): `e2e-solicitudes.mjs` **9/9**,
      con el RPC `feed_nearby_requests` contando la segunda categoría.
- [x] S03 Favoritos con roles reales: `e2e-favoritos.mjs` **7/7** (27-sep, `29ba6ac`).
      Hallazgo (decisión Pedro/Javier): la RLS oculta la pausada al comprador, así que
      sale «Publicación no disponible» sin título ni foto; «Pausado por el vendedor»
      nunca se ve. Mostrarlo exige exponer título/foto de la pausada a quien la guardó
      (RPC de solo lectura). La ficha pausada da 404 «suave» (200 con la pantalla 404).

## PT07 — iOS y notificaciones
- [x] `feat/bb03-piloto-regreso` integrada en master por `f2a3f04` (traspaso de Javier).
- [x] `cc385bc`: bucle de recargas al arrancar en frío desde un enlace
      (§3.5) y prefijos del token FCM en el log (§3.6/A1). Build 56/56.
      Falta dispositivo: app cerrada → enlace universal y toque de push.
- [x] Desplegada `send-push` **v21** el 27-sep (con autorización expresa de
      Pedro en el chat): código de `0a52205` (globo real + limpieza de tokens) y
      `verify_jwt=false` ya declarado en `config.toml`. Humo: sin credencial → 401
      `{"error":"unauthorized"}`. Texto original del bloqueo, como registro:
      Desplegar `send-push` (v20 del 28-ago → repo `9f1ab8d`, único cambio:
      consulta `acepta_notificacion`, falla abierto). Verificado en prod:
      `acepta_notificacion(uuid,text)` existe y service_role la ejecuta; v20
      tiene `verify_jwt=false` y `config.toml` NO declara send-push, así que
      hay que desplegar con `--no-verify-jwt`. **Bloqueado**: el clasificador
      de permisos de Claude rechazó el despliegue (26-sep ~22:10). Lo hace
      Pedro: `supabase functions deploy send-push --project-ref oxxdkwywprkfghhbnoto --no-verify-jwt`.
- [x] Con firma de Pedro: DROP de `notify_push` y sus 2 triggers (§3.1).
      **Cerrado el 28-sep-2026:** migración `20260927150000`, aplicada en prod.
- [ ] Entitlements del `.ipa` (`aps-environment=production`), badge fijo y tokens UNREGISTERED.
      El globo y los tokens ya están (`0a52205`, `send-push` v21); falta comprobar el `.ipa`.

## PT00 — Inventario Git del equipo de Pedro (26-sep ~22:15)
- [x] `master` = `origin/master` = `4f5577b` (26-sep 22:15); sin cambios locales ni commits de hoy por subir.
- [x] 5 stashes históricos (1-may a 4-jul) y `security/eradicate-vercel-service-role-key`
      con 2 commits del 9-jul sin subir: respaldo histórico, se conservan, no son de hoy.
- [ ] Mac y worktrees de Javier: fuera de esta máquina (Javier).

## PT08 — Publicación web y App Store
- [x] Retención retirada por Alejandro (`6ee06be`, 23:26 UTC) antes de
      aplicar S04; producción alineada tras aplicar las migraciones. La
      reversión conjunta está en `docs/rollback/` + Instant Rollback a 4b6be86.
- [ ] Verificar `assetlinks.json` y AASA servidos (Digital Asset Links API).
      El clasificador de permisos bloqueó también esta lectura el 26-sep: Pedro.

## PT09 — Seguridad/backend heredado (conciliar, no reabrir por antigüedad)
- [x] Rate limiting: Vercel sin `UPSTASH_*` (todos los limitadores son no-op).
      **Cerrado el 4-oct-2026:** producción frena desde el PR #52 (la petición 21 a
      `/auth/callback-server` se rechazó), y desde `6eb060c` el build de producción falla sin ellas.
- [x] Retiro de las claves antiguas de la base. Decisión del titular.
      **Cerrado el 22-nov-2026:** claves legacy apagadas y secreto HS256 revocado.
- [x] `delete-account` desplegada **v14** el 27-sep (`5874496`, verify_jwt=true; humo 401
      sin sesión). Además la migración `20260927100000` (sin FK de `audit_log.actor_id`)
      aplicada en prod: borrar una cuenta que dejó filas en `audit_log` fallaba a medias.
- [x] Los 401 de pg_net del 26-sep 04:19 UTC: **no se reproducen** (27-sep 13:33, solo lectura).
      Los 6 jobs de pg_cron `succeeded` en las últimas 24 h (expire-confirmations 4,
      purge-verification 24, appointment-reminders 48, restore-spatial-ref-sys 24,
      expire-purchase-requests 96, purga_community_post_quota 1) y `net._http_response`
      todas en 200. La causa ya estaba en `docs/AUDITORIA-push-2026-09-26.md` §3.1:
      `notify_push()` (redefinida en Studio) llama a `send-push` SIN autorización, así
      que cada venta o cita nueva deja un 401 de ruido. Solo aparece si en esas 6 h
      hubo alguna. Arreglado el 28-sep-2026 (arriba, PT07): la migración `20260927150000`
      quitó sus 2 triggers y la función.
- [ ] PT09-deriva-permisos-rest: el plan exige RECREAR el staging (costo por hora y se
      pierde su estado sintético). Necesita el OK de Pedro antes de empezar.
- [ ] `ADMIN_SECURITY_PASSWORD` sin definir en Vercel.

## PT10 — Posterior (no bloquea)
- [ ] S09 Estudiantes: solo contrato, sin implementar.
- [x] S10 Negocios en mapa: solo contrato, sin implementar.
      **Cerrado el 30-sep-2026:** migración `20260930220000` y `23a7bcb`, en producción
      (`docs/S10-ENTREGA-WEB-2026-09-30.md`).

## Tanda 1 de la revisión del 26-sep (Claude, inicio 26-sep ~23:45, cierre 27-sep ~01:30)
Revisión completa de pendientes y 26 planes: `docs/planes-2026-09-26/` y en Notion,
"Revisión de pendientes". DevLog: 01_DevLogs → `2026-09-26-noche-header-villahermosa-campus-y-pendientes`.
- [x] **FIX-cromo-modales (P0 iOS)**: el formulario + de Solicitudes, el agendador de
      citas, el lightbox de la galería y los dos recortadores se declaran modales
      (`data-modal-open`, `role=dialog`, `aria-modal`) y fijan el scroll con
      `useBodyScrollLock`. `e2e-cromo-modales.mjs` **5/5** en staging. Falta iPhone.
- [x] **FIX-S09A-mas-de-20**: pool de 150 (`lib/university-rows.ts`), filas por
      categoría desde el pool, «Ver todo» con `subcategory` y `/buscar` que solo
      estrecha dentro de la universidad. Unitarias 6/6; `e2e-campus-home.mjs`
      **14/14** (con 22 viejas + 22 nuevas); chips 6/6.
- [x] **PT07-badge-unregistered** (solo código; despliega Pedro): `send-push/avisos.ts`
      con globo real, limpieza compare-and-set de tokens UNREGISTERED y `deno check`
      en verde. Unitarias 7/7. Paso 0 en prod: service_role puede UPDATE `fcm_token`.
- [x] **FIX-request-card-cero**, **H50-constantes-topes**.
- [x] **LIMPIEZA-docs-retencion**: script de retención borrado; AGENTS.md y PROGRESS.md
      al día; `.gitignore` bloquea `supabase/seed-*.sql` nuevos (seed con cuentas en el
      equipo Windows de Javier); `config.toml` declara `send-push` (verify_jwt=false) y
      `delete-account` (true).
- [x] Ramas de la Mac (`feat/bb03-piloto-regreso`, `feat/ios-design-handoff-20260926`):
      0 commits fuera de master; `feat/frontend-fases-f1-f5-vicino` y
      `feat/comunidades-hiperlocales` con parche equivalente en master (`git cherry`).
- [x] **D02 reversión de Realtime** (tanda 2, 27-sep ~01:35): faltaba
      `docs/rollback/20260926100000_realtime_vuelve_a_publicar_sale_confirmations_rollback.sql`.
      Probada SOLO en staging: publicada 1 → 0, repetida 0 (idempotente),
      migración reaplicada → 1. Revertirla vuelve a romper el chat en vivo (ver cabecera).
- Verificación: tsc 0, lint 0 errores, build 56/56.

## Tanda 2 — reportes de Pedro del 27-sep (madrugada y mediodía)
Registro vivo en Notion (jornada 3de98e8a…) y DevLog `2026-09-26-noche-header-villahermosa-campus-y-pendientes`.
- [x] **Tarea 8 — «Cambiar ubicación»** (`6111f49`): la X de arriba pasa a palomita
      cuando hay cambios y aplica; fuera el botón «Aplicar ubicación» del fondo.
      Header fijo dentro de la hoja. `e2e-cambiar-ubicacion-palomita.mjs` en verde.
- [x] **Configuración** (`e8e02c9`): «Cerrar sesión» y «Eliminar cuenta» juntas en el
      grupo «Sesión».
- [x] **BUG-DEL-CUENTA** (`5874496` + migración `20260927100000` en prod): borrar una
      cuenta que dejó filas en `audit_log` fallaba a medias (FK con SET NULL contra una
      tabla inmutable). `delete-account` v14 desplegada.
      - [ ] Cuenta rota que quedó a medias: terminar de borrarla desde el Dashboard o reintentando
            en la app, más sus archivos (Pedro).
- [x] **Onboarding «Activa las notificaciones»** (`6b5fa5e`) con el diseño aprobado.
- [x] **BUG-VERIF-IA** (inicio 27-sep ~01:35, cierre 27-sep 12:47; `0aeb2a5` + `962e358`):
      la nota de la IA ya no se presenta como si fuera de las fotos nuevas y nadie
      aprueba ni rechaza su propia solicitud (VC403). Migración `20260927110000`
      aplicada en prod antes del push; tipos regenerados (`gen-types --check` en verde).
      Staging por la API real 15/15, unitarias 13/13, build 56/56, dos rondas de
      revisión adversarial (la segunda sin críticos).
      - [ ] Probar en el panel real con una cuenta de prueba (Pedro).

## S05 cuenta sintética y S08 auditoría (27-sep)
- [x] **S05-cuenta-sintetica**: `scripts/staging/e2e-ubicacion-publicar.mjs` **13/13** con
      MapKit falso (`mapkit-falso.mjs`), en staging y por la UI real:
      - publicar en Villahermosa guarda el punto dentro de cobertura, y la ficha no filtra coordenadas;
      - editar moviendo el pin sustituye el punto (1 fila, nombre por geocodificación inversa);
      - solicitud en Mérida con su categoría;
      - negativos en Guatemala: aviso en la UI sin fila nueva, y REST 400 `22023`.
      Regresión de chips 6/6. NO acredita MapKit real ni gestos en iPhone/iPad
      (DISP-S05-mapas). Nota: el selector del mapa usa una caja aproximada de México que
      incluye Guatemala; la regla real es la base y avisa al publicar.
- [x] **S08 H1 (bug, arreglado)**: en Mis Ventas, «Evaluar» nunca abría la reseña del
      comprador. El `select` no traía el id del producto, el enlace salía con `product=`
      vacío y `/historial/review` redirigía a `/historial`. Ahora usa `product_id` de la
      venta (`apps/web/app/seller/ventas/page.tsx`).
- [x] **S08 H2 (bug, arreglo listo SIN APLICAR)**: los Rankings filtran por
      `products_services.categoria_id`, que la app nunca escribe. En prod, publicaciones
      de la app (13-20 ago) están en NULL (conteo y ventas en Notion); cada venta futura de algo
      publicado en la app quedaría fuera del ranking. Migración `20260927140000`
      (trigger que deriva `categoria_id` del slug, más backfill) en la rama
      `fix/ranking-categoria-id`; staging 4/4 con ROLLBACK. **Aplicarla en prod necesita
      el OK de Pedro.**
      **Cerrado el 28-sep-2026:** aplicada en prod con su OK (abajo, «cinco migraciones»).
- [ ] S08 completo (dataset de ventas y reseñas, oráculo del ranking, e2e de pantallas):
      sigue pendiente; plan en `docs/planes-2026-09-26/S08-dataset-auditoria.md`.

## Noche del 27 al 28-sep — revisión adversarial completa y arreglos (Claude)
Workflow de 21 agentes: 3 lentes sobre el código cambiado desde el 26-sep, S08 H3-H5
y PT09 (service_role), cada hallazgo con un verificador escéptico. Después, 3 iteraciones
del loop CODEX sobre los arreglos.
- [x] **CRÍTICO**: `/admin/verifications` firmaba INE y selfie con service_role
      confiando solo en el guard del layout, que una navegación RSC parcial no ejecuta.
      Ahora `requireAdminPage()` (404 si no eres admin o si falla la consulta) va antes
      del cliente de servicio.
- [x] El panel firmaba rutas ajenas: una solicitud podía apuntar a la INE de otra
      persona. Lista blanca `<user_id>/<archivo>`.
- [x] Nota de la IA: historial de veredictos negativos **por vendedor**. Se funde al
      escribir y también al pintar el panel, leyendo todas sus filas con el cliente de
      servicio. Guarda la decisión del servidor y las alarmas (`aprobable`, `grave`), con
      cupos separados para rechazos, alarmas graves y dudas. La cola incluye `status`
      NULL, se ven las revisiones humanas previas (también de la misma fila) y un fallo
      de lectura se avisa en vez de mostrar «sin pendientes».
- [x] Reseña del comprador: la página toma `product_id` de la venta (antes
      `product=undefined` → 22P02 cuando el producto ya no era visible).
- [x] Búsqueda: el botón «Cerca» vuelve a filtrar por `lat/lng/radio`, se mantiene al
      paginar y avisa si falla el GPS. El precio espera 500 ms, acumula mínimo y máximo
      y parte de la URL pedida (no se pierden filtros). «Filtros» tiene nombre accesible.
- [x] Rankings H4: los días 1 y 2 (hora de CDMX) el cron recalcula también el mes
      anterior, con timeout y avisos a Sentry.
- [x] **Base: cinco migraciones APLICADAS en prod** (28-sep 01:03-01:06, autorización de Pedro):
      `categoria_id` derivado del slug, fuera `notify_push`, reseñas sin columnas forjables,
      `seller_rankings` sin ingresos públicos y mes del ranking en hora de CDMX. Ledger 184,
      tipos en verde, humo anon correcto. Detalle en `docs/MIGRACIONES-PENDIENTES-2026-09-27.md`.
- [ ] Sin staging ni servidor (el clasificador bloqueó `preview_start`), no se repitieron
      las e2e en navegador de este lote: pruebas unitarias, tsc, lint y build 56/56.

## VERIF-fase7 — corrida unificada sobre master (27-sep, 14:01-14:47)
SHA `dfb5bda` (+ el arreglo de paginación de Búsqueda); web local :3100 contra staging,
móvil 390x844. Build 56/56.
- Staging: verificación IA 15/15 · S04 35/35 · chips 6/6 · campus 14/14 · chat-venta 9/9 ·
  cromo de modales 5/5 · palomita 7/7 · retorno de /vender 8/8 · favoritos 7/7 ·
  solicitudes 9/9 · S02-A 10/10 · S05 13/13 · filtros de Búsqueda 6/6.
- Prod (solo lectura): header 2/3 (el 3.º es «SIN DATOS»: el caso necesita una solicitud abierta) ·
  Villahermosa 3/3.
- Unitarias: vigencia de la nota de IA 13/13 · filas de campus 6/6.
- Ojo: `next dev` en Windows se reinició 3 veces por el umbral de memoria. Campus,
  retorno y S05 fallaron en la primera pasada por conexiones cortadas y pasaron al
  repetirlos con el servidor limpio. Correr las suites largas con el servidor recién
  arrancado.
- Falta: el recorrido en iPhone/iPad (Javier y Pedro).

## S07, S02-B y chat por lotes (27-sep, tarde)
- [x] **S07 Comunidades funcional**: `scripts/staging/e2e-comunidades.mjs` **21/21**
      (conteos por SQL antes y después de cada paso):
      - límites de nombre y descripción; cerrar con X o Escape no crea nada;
      - fundar crea exactamente una, con el fundador como único miembro (dueño);
      - tope de 3 («Sin cupo»), regla de 1 km y nombre repetido con error claro;
      - cuenta suspendida no funda y los intentos fallidos no gastan cupo;
      - un no-dueño no administra: sin enlace, `/administrar` lo saca y 12 intentos REST/RPC rechazados.
      Frente al 16-sep: ya no hay espera de 24 h y «Archivar» ya no está.
      `limpiar()` borra también las comunidades de fixtures (su FK queda en SET NULL).
- [x] **S02-B matriz de acceso**: `scripts/staging/e2e-s02b-acceso.mjs` 108/109 tras el arreglo
      (el que falla es la compilación en frío de dev; el enlace se comprobó aparte: 1,5 s). Casos: visitante
      / sin onboarding / con onboarding / vendedor × rutas, GPS denegado con camino
      manual, `?siguiente=` externo y preferencias de notificación que persisten).
- [x] **Bug arreglado (S02-B)**: con el onboarding a medias, `/terminos`, `/privacidad` y
      `/eliminar-cuenta` rebotaban a `/bienvenida`, aunque el alta de vendedor pide
      aceptar esos textos con enlaces a ellos. El proxy pasa la ruta real en `x-vicino-ruta`
      (siempre la sobrescribe) y el layout de `(marketplace)` exime solo esas tres
      (`lib/navigation/rutas-legales.ts`, unitarias 2/2).
- [x] **Menor arreglado**: «Ya fundaste N comunidades (limite maximo alcanzado).» salía sin
      tildes (`lib/comunidades/errores.ts`).
- [ ] Menores sin arreglar (rediseño S07 / Javier):
      - el error «Elige el centro…» de `fundar-drawer.tsx:108` nunca se ve: sin centro, el botón solo queda deshabilitado y no dice por qué;
      - `nombrar_moderador_comunidad` responde «Quien manda ya modera.» a un no-dueño que se nombra a sí mismo (sí lo rechaza, pero con el motivo equivocado).
- [x] **E2E-chat-lotes**: `scripts/staging/e2e-chat-lotes.mjs` **5/5**. Sin red, 1150
      mensajes nuevos; al volver sale «Hay mensajes pendientes de recuperar» (1050 en
      pantalla, 10 páginas de 100); «Cargar mensajes pendientes» completa 1150/1150 sin huecos.

## S06 funcional — Búsqueda (27-sep)
- [x] **Bug arreglado**: cambiar precio, orden o ubicación NO volvía a la página 1. En la
      página 3, un precio que deja una sola página mostraba «Página 3 de 1» con la lista
      vacía. `updateParams` (`buscar/search-filters.tsx`) borra `page` en todo cambio de
      filtro. Prueba: `scripts/staging/e2e-busqueda-filtros.mjs` (25 publicaciones
      sintéticas: paginación, precio, orden y reinicio de página).
- [x] **Hallazgo (decisión de Javier en el rediseño S06)**: el botón «Cerca» de Búsqueda
      pide el GPS y escribe `lat`/`lng`/`radio` en la URL, pero la página no lee esos
      parámetros (usa la cookie de ubicación). No tiene efecto: conectarlo o quitarlo.
      **Cerrado el 28-sep-2026:** la página filtra por esos parámetros (`a64ce96`).
- [x] Los campos de precio empujan una URL por cada tecla (historial y renders de más).
      Debounce o botón Aplicar: decisión del rediseño S06.
      **Cerrado el 30-sep-2026:** el precio se manda con el botón de los filtros (`19c7903`).

## PREVIEW-mapa — «Mapa no disponible» en la ficha (27-sep, solo lectura en prod)
- [x] Prod sirve el código S05 de la ruta: `GET /api/products/<uuid inexistente>/location-map`
      → 404 `{"code":"not_available"}` con `private, no-store` y `nosniff`.
- [x] Proveedor real en prod: una publicación pública da 200 `image/png` (firma PNG) con
      `theme=light` y `theme=dark`, `Cache-Control: private, max-age=86400`, `nosniff`, y el
      cuerpo no contiene `apple-mapkit`, `signature` ni `teamId`. Id basura y pausada → 404
      `not_available`.
- [x] Datos: todas las publicaciones `disponible` y visibles tienen `ubicacion_geo` (conteo en Notion); ninguna
      tiene texto de zona sin punto. Hoy no hay ficha que caiga en `location_missing`.
- Conclusión: el reporte original es compatible con el cliente viejo (antes de S05 pintaba
  «Mapa no disponible» ante cualquier fallo) o con un fallo pasajero. No hay bug activo.
- [ ] Enlace y captura del caso reportado (Javier), para cerrarlo del todo.
- [ ] Matriz en staging (dueño/ajeno/visitante, pausada, bloqueo, suspendido, ráfaga 429).

## Fuera de código, en manos de Pedro
- [ ] Verificación de desarrolladores de Android antes del 30-sep (confirmar `com.vicino.mx`).
- [ ] Reclutar 15-20 verificadores reales; 14 días seguidos.
