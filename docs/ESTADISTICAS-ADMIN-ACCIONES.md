# Estadísticas de administración por sección

La entrada **Datos** abre **Estadísticas**. Cada enlace lleva a una sección y sus subsecciones. Un detalle muestra controles, personas únicas, pulsaciones y las horas publicables del corte de Ciudad de México. Los resultados guardados se muestran aparte. La consulta por identidad sale de la interfaz.

El catálogo de acciones vive en [estadisticas-catalogo.ts](../apps/web/lib/admin/estadisticas-catalogo.ts). Un **evento** corresponde a una clave estable emitida por la aplicación. Un **resultado** corresponde a un registro confirmado por el servidor. **Medición pendiente** indica que el control figura en el inventario y todavía requiere una clave o conectar su fuente. Un control genérico con identificador estructural carece de rótulo semántico verificable.

| Sección | Controles y recorridos revisados | Fuente y cobertura |
| --- | --- | --- |
| Inicio | Cabecera, categorías, pestañas, menú de cuenta, tarjetas, apertura de ficha y Favoritos | Los códigos de Inicio ya distinguen la tarjeta, Favoritos, la categoría, «Ver todas las categorías» (`inicio:ver_todas_categorias`), quitar un filtro (`inicio:quitar_filtro_categoria`) y los cambios a Siguiendo, Solicitudes y Comunidades. Desde `20261229001000`, `registrar_categoria_inicio_panel` resuelve el UUID activo en servidor para categorías del catálogo (conservando `inicio_categoria` como serie histórica y la opción universitaria solo como control genérico). El menú de cuenta tiene clave estable. |
| Inicio → Mapa | Explorar mapa, buscar y limpiar búsqueda, ver u ocultar zonas, elegir zona, ver área y cambiar a resultados | Los controles DOM señalados ya tienen clave. «Explorar mapa» en Inicio apunta actualmente a `/buscar` y su clic se contabiliza aparte de la vista de `/mapa`. Selección de punto en el mapa, ubicación y aplicación de filtros requieren medición específica. |
| Siguiendo | Tiendas seguidas, ver vendedor, abrir fichas, opciones de publicaciones, Favoritos y vuelta a Para ti | Hay claves para abrir tienda y ficha, Favoritos y vuelta a Para ti. Las opciones de la tarjeta requieren nombres específicos. |
| Ficha y Tienda pública | Abrir ficha o tienda, contactar, Quiero comprarlo, seguir, Favoritos, galería, compartir, citas y enlaces públicos | Se reusan las claves de ficha, compra, contacto, favoritos y tienda. En **Acciones**, **`tienda:abrir_enlace_externo`** mide visitantes externos únicos desde `interacciones_eventos` (solo cuando `!esDueno`, excluyendo internas y oposición, retención 21 días, umbral `<5`/complementos, sin guardar tienda ni canal). En **Resultados registrados**, la fila `enlaces_externos` se muestra como **Tiendas con clics en enlaces externos** (`tiendas únicas` desde `clics_enlaces_negocio`, `con_sesion`; desde `20261223210000` tampoco anota cuentas internas ni oposición). Los controles de galería, citas y reporte requieren su propia clave. |
| Mi tienda | Mis publicaciones, formulario de alta/edición, ventas, reseñas, estadísticas, verificación, lealtad y cupones | La visita al panel, los toques de Publicar y Guardar y el alta de publicación ya cuentan con eventos. El alta se confirma tras guardar. Los controles propios de cada herramienta requieren claves. |
| Solicitudes | Abrir o filtrar solicitudes, crear, publicar, abrir formulario de oferta, enviar oferta y Aceptar y Chatear | Tienen clave los toques de abrir creación, publicar solicitud, abrir oferta, enviar oferta y «Aceptar y Chatear». `purchase_requests.created_at` y `request_responses.created_at` alimentan resultados de servidor en `obtener_estadisticas_dominio_panel`. «Aceptar y Chatear» abre una conversación sin estado comercial dedicado. |
| Comunidades → Muro | Publicar, comentar, Me gusta, abrir post, hilo, foto o perfil, adjuntar, escribir, reportar, borrar y fijar | Se distinguen los toques de publicar un post, comentar y agregar o quitar Me gusta. `community_posts` alimenta resultados guardados de publicaciones y comentarios mediante `parent_post_id`. |
| Comunidades → Membresías y administración | Mis comunidades, Descubrir, entrar, salir, fundar, acceso privado, solicitudes, miembros, roles, expulsión, veto, ajustes | `community_members` alimenta el resultado de altas de miembros del último día civil. La visita de Comunidades ya tiene clave; las acciones de rol requieren claves propias. |
| Comunidades → Invitaciones y eventos | Crear, copiar, compartir por WhatsApp, ver o descargar QR, revocar, canjear, abrir eventos, asistir, retirar asistencia, indicaciones, calendario, crear, editar o cancelar eventos y consultar asistentes | Tienen clave los toques de crear/copiar/WhatsApp/QR/revocar invitación y asistir/quitar asistencia/cómo llegar/calendario/crear/editar/cancelar/asistentes de eventos. `community_invites`, `community_invite_redemptions`, `community_events` y `community_event_rsvps` alimentan los resultados de servidor. |
| Chat → Confirmaciones de venta | Abrir formulario, confirmar propuesta, aceptar o rechazar intención, proponer condiciones, confirmar por lado y cancelar | La instrumentación usa el contexto del control para distinguir ventas pendientes de intenciones de compra. El agregado lee `sale_confirmations` usando `created_at`, `buyer_confirmed_at`, `seller_confirmed_at`, `completed_at` y `cancelled_at`. La confirmación automática del iniciador se excluye de las confirmaciones por lado. Las ventas completadas se deduplican por operación. Cuentan compre quien compre de las dos personas del chat. Cada rechazo de intención guarda su hora en `solicitudes_rechazadas` desde `20261221220000`. |
| Chat → Bandeja y conversación | Abrir conversación, buscar, enviar, adjuntar, abrir ficha o contacto, bloquear, reportar y marcar lectura | Hay clave para pulsar Enviar y `messages` alimenta los envíos guardados sin texto y excluyendo `es_aviso_automatico`. Los controles de bandeja, archivos y menús requieren su propia clave. |
| Otras superficies | Buscar, Perfil, Favoritos, Notificaciones, Citas, Historial, Configuración, Rankings, Tarjetas y Ayuda | En **Buscar**, **`buscar:ejecutar_busqueda`** (envío con texto por Enter o selección de historial/sugerencia, sin guardar el término), **`buscar:aplicar_filtros`** (botón «Aplicar» en `DiscoveryFilters` solo en `/buscar`) y **`buscar:abrir_publicacion`** (`ProductCard` en `buscar`/`categoria`, sin `publicacion_id`). «Limpiar búsqueda» permanece como medición pendiente: no existe botón dedicado de navegación (la `×` nativa del `<input type="search">` solo cambia el borrador local y «Limpiar» del modal solo limpia el borrador). `appointments` y `reviews` alimentan los resultados diarios de citas solicitadas y reseñas enviadas. Los demás controles interactivos usan claves disponibles o siguen pendientes de clave específica. |

La migración local <code>20261216140000</code> incorpora confirmaciones de venta y las primeras claves ampliadas, <code>20261217003000</code> añade **Respuesta a consultas en 24 h** (`obtener_respuesta_consultas_panel`), los **13 resultados de dominio** (`obtener_estadisticas_dominio_panel`) y las **19 claves nuevas** de Inicio, Solicitudes y Comunidades, y <code>20261229001000</code> incorpora **Fase 3** (6 claves estables: `tienda:abrir_enlace_externo`, `inicio:ver_todas_categorias`, `inicio:quitar_filtro_categoria`, `buscar:ejecutar_busqueda`, `buscar:aplicar_filtros`, `buscar:abrir_publicacion`; `registrar_categoria_inicio_panel`; columna `inicio_categorias_desde`; y el 4.º ranking `inicio` en `obtener_estadisticas_categorias`). Todos los agregados usan el mismo rol admin vigente, excluyen cuentas internas o en oposición y aplican el umbral de supresión para muestras pequeñas.

## Activación a 7 días: certificación de los días

La cohorte es una semana civil de altas, de lunes a domingo, y necesita **14 días certificados** desde su lunes. Solo se puede cerrar en la semana siguiente a esos 14 días; si nadie la cierra, se pierde.

Desde `20261221210000` la tarea `vicino-certificar-activacion-panel` corre cada hora: revisa los días terminados que faltan, certifica los que pasan y cierra la cohorte madura. Si un día no pasa, no lo certifica, y la tarjeta dice desde qué día y por qué:

| Motivo | Qué significa | Qué hacer |
| --- | --- | --- |
| `registro_apagado` | El disparador que anota la primera publicación está apagado, cambiado o ya no existe | Restaurarlo. Lo publicado mientras tanto no quedó anotado |
| `altas_sin_perfil` | Hay cuentas creadas ese día sin fila en `profiles` | Suele ser una baja que quedó a medias, porque el alta falla si no puede crear el perfil. Terminarla: borrar esa cuenta en Authentication → Users |
| `publicaciones_sin_registro` | Una cuenta externa publicó en sus primeros siete días y no quedó anotada, aunque después haya pausado o eliminado la publicación | Mirar el caso. También sale si al publicar la cuenta estaba oculta, en la lista de oposición o marcada como interna y ya no lo está, o si alguien creó por la API una publicación que nació pausada |
| `avisos_sin_marca` | El aviso automático de una cita se guardó como si lo hubiera escrito la persona | Marcarlo con `es_aviso_automatico` |
| `tarea_detenida` | Hay días que pasan la revisión y siguen sin certificar | Mirar en `cron.job_run_details` por qué no corre la tarea |

Al corregirlo, la siguiente pasada lo certifica. Si alguien revisa el caso y decide que el día vale, se certifica a mano:

```sql
SELECT actividad_panel_privada.activacion_revisar_dia(DATE 'AAAA-MM-DD');  -- motivos; vacío es que pasa
SELECT actividad_panel_privada.activacion_atestar_dia(DATE 'AAAA-MM-DD');
```

La revisión mira lo que quedó guardado. Eliminar una publicación desde la app solo cambia su `estatus`, así que también se revisa; solo se borra de verdad al dar de baja la cuenta, que entonces no entra en la cohorte. El recorrido de compra se certifica aparte, con `compra_atestar_dia`, y no tiene tarea automática.

### Cuentas de prueba

Un corte cerrado no se recalcula, así que las altas de prueba se marcan en `cuentas_internas` antes de que cierre. Para el primero, el de las altas del 21 al 27 de diciembre de 2026, el límite es **antes del lunes 4 de enero de 2027**.

Con las visitas pasa lo mismo. A los 45 días de su lunes, de cada semana queda solo el total (ver «Cuánto dura cada dato»), y marcar después una cuenta de prueba ya no la descuenta de esas semanas.

Si una se escapa del corte de activación, ese corte se retira. La fila no se borra: sin ella, la tarea lo cerraría otra vez y volvería a publicarlo.

```sql
UPDATE actividad_panel_privada.activacion_cohortes SET invalidada_en = clock_timestamp()
WHERE inicio = DATE '2026-12-21';
```

## Respuesta a consultas en 24 horas

**Datos → Estadísticas → Indicadores generales** muestra qué parte de las consultas de una semana recibió respuesta de quien vende en las 24 horas siguientes, junto con la mediana en minutos cuando hay muestra publicable. Usa semanas civiles cerradas de Ciudad de México con 24 h de margen y respeta `activacion_dia_inicial()` como fecha de inicio de cobertura confiable.

| Qué | Cuenta | No cuenta |
| --- | --- | --- |
| Consulta | La primera vez que una persona externa le pregunta a otra en su chat, con un texto o con una solicitud de compra. Va en la semana de ese primer mensaje | Lo que siga escribiendo en ese chat, aunque sea otra semana. Los avisos automáticos (`es_aviso_automatico`) y los mensajes ocultos |
| Respuesta | Lo primero que haga quien vende en las 24 horas siguientes: escribir, aceptar o rechazar la solicitud, o proponer la venta | Una venta que propone quien compra |

Una pareja comparte un solo chat, aunque después compre quien vendía. Una solicitud de compra (`purchase_intent`) guarda quién compra y quién vende, así que siempre cuenta en su sentido. Un texto no guarda la publicación: cuenta como consulta solo si con él empezó el chat quien figura como comprador.

De ahí salen dos límites. Si empezó a escribir quien vende, la consulta cuenta cuando llega una solicitud de compra. Y si una pareja ya había conversado y después se invierten los papeles solo con texto, esa consulta nueva no se cuenta.

La publicación elegida en el chat no interviene: cualquiera de los dos la puede cambiar después, y movería cifras de semanas ya cerradas.

### Desde cuándo cambia cada cifra

Estas cifras se calculan al abrir el panel y no se guardan. La definición de arriba rige desde que se aplica `20261221220000`.

| Cifra | Antes | Ahora |
| --- | --- | --- |
| Consultas | Un chat que seguía otra semana volvía a contar. Si empezaba a escribir quien vende, la contestación de la otra persona contaba como consulta | Cuenta una vez, y solo lo que pregunta quien compra |
| Respondidas y mediana | Solo contaba escribir. Aceptar o rechazar con el botón quedaba como sin respuesta | También cuentan aceptar, rechazar y proponer la venta |
| Confirmaciones de venta del chat | Se perdían si compraba quien figura como vendedor en el chat | Cuentan compre quien compre de los dos |

La tarjeta de respuesta enseña su primera semana, la del 21 al 27 de diciembre de 2026, a partir del martes 29. Si la migración se aplica antes de ese día, ninguna cifra ya mostrada cambia. La hora de un rechazo se anota desde que se aplica: uno anterior queda como sin respuesta. Las confirmaciones de venta enseñan solo el día anterior, así que cambian desde el día en que se aplique.

## Categorías

**Datos → Estadísticas → Categorías** reúne cuatro rankings de hasta diez filas. Cada uno usa hasta siete días civiles completos de Ciudad de México y presenta las fechas de cobertura. Por categoría se exige el mismo mínimo de personas y complemento que en los demás agregados. Solo el administrador recibe los rankings y la consulta excluye cuentas internas, casos de oposición y cuentas no elegibles.

| Ranking | Qué cuenta | Fuente y cobertura |
| --- | --- | --- |
| Categorías más exploradas en Inicio | Una sesión por categoría tocada desde Inicio durante el corte | Chips del catálogo en `HomeCategoryOrder` mediante `registrar_categoria_inicio_panel`. Resuelve en servidor el UUID activo de `public.categories` sin duplicar `inicio_categoria`. La opción universitaria no se desglosa y queda como control genérico. Requiere activar captura y empieza con el primer día civil completo posterior a `inicio_categorias_desde` (`20261229001000`). |
| Categorías más buscadas | Una sesión por categoría de resultados durante el corte | `/buscar` con una categoría explícita. Guarda el ID validado del catálogo en `actividad_panel_privada.interacciones_eventos`. Los términos escritos, la ubicación, las páginas siguientes y las búsquedas sin categoría quedan fuera. Requiere activar captura y empieza con esta migración. |
| Categorías más solicitadas | Una solicitud creada por categoría asignada, aunque cierre o venza | `purchase_requests.created_at` y `purchase_request_categories`. Incluye solicitudes que siguen guardadas y tienen fecha válida. Una solicitud con varias categorías cuenta una vez en cada una. |
| Categorías con más publicaciones | Altas confirmadas con la categoría principal al registrar el resultado | El evento existente `publicar:publicacion_creada` guarda la categoría principal a partir de esta migración. Pulsar «Publicar», volver a activar una publicación y editarla no generan altas. Los borradores antiguos y las altas sin evento carecen de hora y categoría histórica verificable. |

## Oposición a las estadísticas

Quien pide que no se le mida, por el canal del aviso de privacidad, queda en `actividad_panel_privada.interacciones_exclusiones`. Desde `20261222150000` esa lista vale para todas las estadísticas, con una sola regla: **cada cifra cuenta a una persona**.

| Caso | Qué pasa |
| --- | --- |
| La cifra cuenta a quien se opuso | Sale de presencia, personas activas, visitas, activación, compras, ventas, resultados del día, interacciones y categorías |
| Se opuso la otra persona de la venta, del chat o de la cita | La cifra se queda, porque es de quien no se opuso. No dice con quién fue |
| La cifra mide a las dos a la vez: respuesta a consultas, recorrido de compra y métricas de comportamiento de administración | Queda fuera entera |
| El reporte de quien vende | Conserva todas sus ventas, también las que le hizo a quien se opuso |
| Quien compra toca «Quiero comprarlo» o abre el chat de alguien que se opuso | No se anota. La respuesta que recibe es la misma que con cualquier otra persona |
| Quien se opuso toca un enlace externo de una tienda | No se anota, tampoco en el panel de quien vende. La respuesta es la misma |
| Las cifras para terceros (`metricas_semanales_externas` y `metricas_resumen_externas`) | Sale de personas activas y de visitas. No cambian los totales del negocio: cuentas, vendedores nuevos y con publicación, publicaciones, miembros de comunidades, chats, solicitudes, ventas, volumen y reseñas |
| Cortes cerrados y totales de visitas ya guardados | No se recalculan. No dicen de quién son |

Para atender una oposición, en el SQL Editor y de una sola vez. Mientras la transacción siga abierta, los mensajes de los chats de esa persona esperan:

```sql
BEGIN;
INSERT INTO actividad_panel_privada.interacciones_exclusiones (usuario_id) VALUES ('<uuid>');
SELECT metricas_privadas.purgar();
SELECT actividad_panel_privada.purgar_presencia();
SELECT actividad_panel_privada.activacion_purgar();
SELECT actividad_panel_privada.compra_purgar();
SELECT actividad_panel_privada.interacciones_purgar();
SELECT actividad_panel_privada.visitas_purgar();
COMMIT;
```

Desde ese momento no se guarda ni se cuenta nada nuevo de lo que hace esa persona, y lo que había se borra. Una petición que ya iba en camino puede dejar una última fila: no se cuenta y la borra la purga de esa hora. Con solo el `INSERT`, las tareas de cada hora hacen el resto. Si más adelante la persona quiere volver a contar, se borra su fila de la lista; lo borrado no se recupera.

Se conservan tres cosas:

- La bitácora de qué cuentas consultó cada admin (`interacciones_accesos`), 21 días.
- Los toques de otras personas en sus publicaciones (`interacciones_eventos`), 21 días. Cuentan a quien tocó.
- Los clics a los enlaces de su negocio (`clics_enlaces_negocio`), 90 días. Son para su propio panel, no dicen quién tocó y Estadísticas no los cuenta.

### Cuánto dura cada dato

| Dato por persona | Plazo |
| --- | --- |
| Presencia | 2 horas |
| Primera publicación, toques de compra, interacciones, hora de un rechazo y bitácora de consultas | 21 días |
| Visitas por día (`actividad_diaria`) y métricas de comportamiento | 45 días |

Las visitas se borran por semanas completas, así que cada fila dura entre 39 y 45 días. Antes de borrarlas, `visitas_totales` guarda cuántas personas entraron cada día y cada semana, sin decir quiénes: con eso la gráfica de `/admin` y la serie semanal conservan su historia.
