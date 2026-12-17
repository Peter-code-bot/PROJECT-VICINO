# Ubicación exacta por publicación (GEO-PUB-EXACT-20261104 / GEO-PRECISION-01)

> Estado verificado el 8-dic-2026 en **VICINO / main** desde el Dashboard de Supabase.
> La proyección aproximada (`20261020150000`), la base de ubicación por publicación
> (`20261108210000`), el cierre de acceso directo a v3/v4 (`20261206234000`) y
> `search_map_publications_v5` (`20261207010000`) están registrados. Se verificó que
> v5 coincide con la migración y solo el servidor puede ejecutarla. La aplicación
> pública todavía muestra ubicaciones aproximadas. El PR #101 sigue abierto.
>
> Al 14-dic-2026: #101 ya está fusionado y producción sirve `7f6c0c82` desde el 8-dic.
> La barrera `20261208200000` está aplicada y registrada.

## Qué pidió el encargo y dónde quedó

| Punto del encargo | Cómo quedó |
| --- | --- |
| Precisión del punto en el formulario | El interruptor «Ubicación exacta» solo se muestra al editar un punto que ya fue aprobado. El vendedor puede conservarlo o cambiar a aproximada. |
| Nueva publicación: aproximada, mapa visible sin pin | `PRECISION_POR_DEFECTO_AL_CREAR = "aproximada"`. El mapa abre sin selección y el servidor rechaza solicitudes de alta en modo exacto. |
| Activación de la exacta para un local existente | Una revisión administrativa identifica el anuncio y el punto público de recogida. El Dashboard habilita solo ese anuncio. |
| Centro inicial y GPS fuera del dato público | La selección solo llega por toque, arrastre o búsqueda. El formulario no activa el GPS (`allowGeolocation` sigue apagado) y el centro nunca es selección. |
| Apagado: cuadrícula aproximada | La vista previa dibuja la celda (círculo) en su centro redondeado; el punto del vendedor no se publica. La etiqueta pública pasa a ser **colonia y ciudad** (`zonaPublica`), nunca calle ni número. Desde el 14-dic el servidor también la comprueba por su forma (`etiquetaPublicaAproximada`). |
| Al editar: carga el modo guardado y permite revocarlo | `ubicacion_de_mi_publicacion` trae punto, modo y revisión. Mover un punto exacto desde la edición normal devuelve el anuncio a aproximada. |
| Publicaciones existentes: conservan ubicación y visibilidad, sin avisos | `ubicacion_precision` nace `'aproximada'` por DEFAULT constante (sin reescribir la tabla ni tocar `updated_at`). Con la variable de Vercel como hoy, se ven **exactamente igual** (~1 km). |
| Editar precio o fotos no cambia la precisión | Acción `conservar`: el servidor no escribe ni punto, ni etiqueta, ni radio, ni modo (antes reescribía `ubicacion_geo` en cada edición y disparaba el trigger de cobertura). |
| Separar centro, selección y vista previa; al quitar, mapa visible sin pin; cambiar de modo conserva la selección | Centro (`view`) y selección (`position`) ya estaban separados; la vista previa es derivada (pin o celda). Cambiar de modo solo cambia la etiqueta y la vista previa. |
| Guardar juntos modo, punto público y revisión; separar el punto de `ubicacion_geo` | Una sola escritura (`ubicacion_geo` + `ubicacion_precision`); el trigger `zz_ubicacion_publica_derivada` deriva `ubicacion_exacta` (columna propia, sin SELECT para clientes) y sube `ubicacion_revision`. |
| Ficha, minimapa y mapa leen el mismo dato autorizado | `public.ubicacion_publica_punto(...)` es la única proyección. La usan `search_map_publications_v5` (mapa, desde `20261207010000`; antes v4) y `ubicacion_publica_de_publicacion` (ficha y minimapa). |
| La caché deja de servir el punto anterior | El minimapa responde `private, no-cache` con `ETag` de la revisión: cada vista revalida (304 sin otra imagen de Apple) y una revisión nueva trae la imagen nueva. La revisión del mapa incluye modo y revisión de la ubicación. |
| La variable de Vercel controla la cuadrícula; la elección por publicación conectada | `VICINO_MAPA_RPC` decide la rejilla APROXIMADA de todo (mapa, ficha, minimapa): sin variable ~1 km; `v3` ~110 m. Las exactas funcionan desde el despliegue, con o sin variable. |

## Cómo funciona

```
Formulario (vender)                      Base (products_services)
  ubicacion_lat/lng  ─┐                    ubicacion_geo (privada)
  ubicacion_precision ├─ una escritura ──▶ ubicacion_precision ('exacta' | 'aproximada')
  ubicacion_accion   ─┘                    ubicacion_exacta  ◀─ trigger: = ubicacion_geo solo si exacta
                                            ubicacion_revision ◀─ trigger: +1 si cambian modo o punto

P = ubicacion_publica_punto(precision, exacta, geo, decimales)
  exacta     → el punto comercial revisado (solo locales revisados)
  aproximada → geo redondeado a 2 decimales (~1 km) o 3 (~110 m)

Mapa:      /api/publications/map/coverage → search_map_publications_v5(p_request + rejilla, p_viewer)
             cells[].punto {lat,lng} solo si la celda es de UNA ubicación exacta
             features[].precision = 'exacta' en la vista general
Ficha:     page.tsx (RLS) → ubicacion_publica_de_publicacion (service_role) → disponible, modo, revisión
Minimapa:  /api/products/[id]/location-map (RLS) → misma función → snapshot centrado en P
```

- **Revisión del minimapa.** Para el punto exacto publicado se usa su revisión. En modo aproximado la caché depende de la celda actualmente visible, sin propagar la revisión interna ni revelar cambios dentro de esa celda.
- **Revalidación del acceso al minimapa.** Antes de responder con una imagen o permitir al navegador reutilizarla, se verifica otra vez con la sesión que la publicación permanezca visible y que su versión coincida con la autorizada al inicio de la solicitud. Si perdió visibilidad se devuelve `404`. Si cambió de versión se devuelve `409` y el botón de reintento permite volver a consultar.
- **Fallo cerrado.** El servidor mantiene los formularios anteriores. Al publicar queda aproximada. Al editar, mover el pin vuelve a aproximada y conservarlo mantiene el modo guardado.
- **Escrituras directas.** La barrera de `20261208200000` limita la activación a la sesión administrativa sin identidad de cliente y a un anuncio visible, con recogida local y perfil de negocio. La barrera deja intactos los cambios normales y permite quitar una ubicación exacta aprobada. Está aplicada y registrada en producción (comprobado el 14-dic-2026). Su reversión es `docs/rollback/20261208200000_mapa_exacta_solo_locales_revisados_rollback.sql`.
- **Celdas compartidas.** Si una exacta comparte su celda de 110 m con otra publicación, el mapa muestra el número de la celda (no el pin individual) y el detalle lista las dos; no se suelta el punto de la otra. Con la rejilla de 1 km (la de hoy) casi no pasa.
- **Caída.** Si v5 no está disponible en la caché de esquema, la ruta del mapa usa v2 con la sesión del visitante y la rejilla de 1 km. La ficha y el minimapa conservan la lectura ya autorizada por el servidor.

## Activación

1. Validar la rama integrada en local con datos sintéticos y comprobar que la ficha conserva la protección de acceso de `master`. Usar la matriz GEO-SW01–12 de Notion para la aceptación funcional. La entrega no depende de abrir otro entorno en Vercel.
2. La base de producción ya tiene v5 y la barrera `20261208200000`, aplicada y registrada (comprobado el 14-dic-2026). Verificar que una sesión normal pueda mantener o revocar un punto exacto sin poder activarlo ni moverlo en modo exacto. Para verificar o cambiar la base remota, usar el **Dashboard de Supabase en el navegador integrado** y confirmar proyecto, entorno y rama.
3. Comparar los tipos con el esquema vigente, revisar CI y confirmar la reversión antes de integrar a `master`, que despliega en producción. Luego comprobar formulario, ficha, minimapa y mapa en web, Android e iPhone.
4. **Publicaciones existentes.** Mantener la proyección vigente para el resto y evaluar el punto exacto por publicación, solo cuando corresponde a un negocio establecido. El interruptor global `VICINO_MAPA_RPC=v3` no distingue a esos negocios. La prueba de cartografía y del minimapa usa Apple Maps mediante MapKit.

### Ubicación exacta para un local establecido

- Revisar que la publicación efectivamente indique recogida en ese local y que la sucursal atienda al público. Usar una ficha comercial vigente o una confirmación del negocio que identifique esa sucursal. El tipo de cuenta «Negocio», una identidad verificada y un nombre comercial sirven para buscar candidatos, pero no acreditan el punto de recogida.
- Confirmar que el vendedor autorizó mostrar el punto exacto de esa sucursal en el mapa de VICINO antes de cambiar la publicación.
- Cotejar el anuncio con el pin público de esa sucursal. Si hay varias sucursales, las referencias discrepan o el punto guardado difiere, confirmar el punto público específico antes de cambiar la publicación. Una actualización administrativa individual guarda juntos el punto comercial revisado y el modo exacto. Conservar el modo aproximado mientras falte esa comprobación.
- Antes de actualizar ese anuncio en el Dashboard, bloquear su perfil con `SELECT … FOR SHARE` dentro de la misma transacción. El orden de bloqueo es perfil y luego anuncio. Cambiar el titular o la modalidad de entrega del anuncio, o dejar de cumplir la condición de negocio visible en el perfil, devuelve el pin a aproximado.
- Simular la celda con el pin público de Apple Maps y la configuración aproximada vigente. Si el local comparte la celda base de v5 con otro punto, seguirá agrupado al máximo acercamiento. En ese caso la ficha y el minimapa mostrarán el punto comercial revisado y el mapa general seguirá mostrando el grupo. Para el piloto, elegir un anuncio cuyo punto comercial quede en una celda propia con la configuración vigente.
- Empezar con una publicación confirmada tras desplegar la barrera y la aplicación. Verificar el mismo punto comercial en el mapa y el minimapa y comprobar que el pin propio abra esa publicación en los dispositivos de prueba. Una sucursal ambigua y un vendedor sin local público conservan su precisión. Comparar al mismo zoom y con las mismas publicaciones.
- Si el piloto muestra una ubicación incorrecta, revocar la exactitud. Cuando haga falta recuperar también el punto anterior, usar la reversión preparada para ese anuncio en el Dashboard. Al recargar, el punto exacto debe desaparecer del mapa y del minimapa.

## Reversión

- Quitar `VICINO_MAPA_RPC` (si se activó) y redeploy: las aproximadas vuelven a ~1 km.
- Para revertir la aplicación, verificar que el primer padre del commit de integración sea el SHA de producción anterior. Revertir ese merge con `git revert -m 1` y comprobar que el nuevo despliegue quede activo. Si `master` avanzó, revisar primero el diff para preservar las entregas posteriores. Las columnas de ubicación siguen disponibles para una nueva publicación de la aplicación.
- Conservar la restricción de `20261208200000` si solamente se revierte la aplicación. Si la restricción provoca una incidencia, revocar primero los puntos exactos del piloto y evaluar su reversión con `docs/rollback/20261208200000_mapa_exacta_solo_locales_revisados_rollback.sql`, que quita los dos triggers, sus funciones y su registro.
- Si hace falta deshacer el cambio de base, retirar primero la barrera y v5 con sus reversiones en el Dashboard integrado: la de `20261208200000` y `docs/rollback/20261207010000_mapa_v5_desde_el_servidor_rollback.sql`. La reversión de `20261108210000` va al final y aparte, porque borra la elección de precisión y exige preservar sus datos antes. Si la barrera o v5 siguen aplicadas, aborta sin cambiar nada: con la barrera viva, borrar la columna haría fallar todo INSERT y UPDATE en `products_services` y los cambios de perfil que disparan la revocación. Este orden y cada rama del freno se ensayaron en `vicino-staging` el 14-dic-2026 dentro de transacciones revertidas.

## Pruebas reportadas en el corte del 8-nov

| Dónde | Qué | Resultado |
| --- | --- | --- |
| Staging (PostGIS 3.3, PostgREST, RLS reales) | 23 casos de permisos, edición y revocación, rejillas, celdas compartidas, bloqueos e históricos | 23/23 |
| CI (`security.yml`) | `escritura-ubicacion`, `ubicacion-publica`, `map-coverage.exacta`, rutas del minimapa y del mapa con `cargarReal` | 32/32 |
| CI (`security.yml`) | `scripts/test-product-optional-actions.cjs` con 9 casos de ubicación | 29/29 |
| CI (`database-types.yml`) | `ubicacion_exacta` no escribible en los tipos | en verde |

Queda pendiente la aceptación con MapKit real, gestos del pin, imagen de Apple y teléfonos físicos.

## Revisión (8-nov-2026)

Tres revisores independientes (seguridad y privacidad, base de datos, TypeScript y React) sobre `0135ab5b`, solo lectura.

| Hallazgo | Severidad | Qué se hizo |
| --- | --- | --- |
| El prefiltro geography de v4 perdía publicaciones pegadas al borde sur en vistas de más de ~3 grados de ancho (el lado sur es un arco que se curva al norte) | Alto | `ST_Segmentize(..., 0.25)` antes del cast; caso nuevo en el staging (vista de 23 grados, igual que v3) |
| La revisión delataba que el vendedor movía su pin privado dentro de la celda | Bajo | La revisión sigue solo a lo público; fuera del md5 del mapa; caso nuevo en el staging |
| `GRANT INSERT (ubicacion_precision)` y comprobaciones de `service_role` y `anon` en el DO | Medio | Hecho (el INSERT de producción es de tabla: comprobado en solo lectura) |
| La proyección se evaluaba ~14 veces por fila en v4 | Bajo | `OFFSET 0` en el LATERAL |
| La reversión no era una sola transacción | Bajo | `BEGIN..COMMIT` |
| «Guardando…» se quedaba puesto si un campo obligatorio fallaba al confirmar la exacta | Medio | `reportValidity()` antes de enviar |
| Teclear en el buscador cancelaba la zona pedida y la etiqueta quedaba genérica | Bajo | Solo se cancela al moverse |
| Tocar y dejar igual reescribía la ubicación | Bajo | Ahora es «conservar» |
| `createProduct` mandaba a Sentry los `details` de Postgres (la fila, con el punto) | Bajo | Ya no |

Quedan, con su motivo:

- **Alto, anterior a este PR:** `search_nearby_products_v4` (feed «Cerca de ti») es SECURITY DEFINER, ejecutable por `anon` y calcula la distancia desde `ubicacion_geo` (redondeada hacia arriba a 100 m). Con tres orígenes elegidos a mano se puede triangular el punto privado de cualquier publicación, también de las aproximadas. Arreglo propuesto, en un PR aparte porque cambia el feed: medir la distancia y el radio sobre `ubicacion_publica_punto`, o llamar la RPC solo desde el servidor.
- **Consentimiento:** la revisión individual confirma el punto comercial y la autorización del vendedor. Las publicaciones nuevas empiezan en aproximada y los vendedores pueden retirar un punto exacto aprobado.
- **Bajo, acotado el 14-dic:** el servidor no validaba la etiqueta según la precisión. Ahora en una aproximada la comprueba por su forma (ver «Cambios del 14-dic-2026»). La que arma la app ya sale como colonia y ciudad; una escrita de otra manera puede pasar si tiene la forma de una colonia y una ciudad. Solo la escribe el dueño de la publicación y el punto del mapa sigue en la celda. Las etiquetas históricas se conservan.
- **Bajo:** la comprobación inicial, la lectura con `service_role` y la comprobación final usan consultas separadas. La comprobación final descarta una versión que haya cambiado durante la lectura del punto.

## Cambios del 14-dic-2026

Pedro confirmó el cambio de producto: aproximada por defecto y exacta solo en locales revisados por la vía administrativa de `20261208200000`. Con esa decisión:

- **Etiqueta.** En una aproximada el servidor comprueba la etiqueta por su forma (`etiquetaPublicaAproximada`): quita el código postal y guarda la genérica (`PUBLIC_LOCATION_FALLBACK`) si quedan más de dos partes, una parte que es solo un número, cinco cifras seguidas o coordenadas. La que arma la app ya sale como colonia y ciudad; la regla no reconoce todos los formatos de una dirección. Vale al publicar y al editar con un punto nuevo. Las etiquetas guardadas no cambian.
- **Sin el camino anterior a la migración.** La ficha y el minimapa dependen solo de `ubicacion_publica_de_publicacion`. Si esa función falta, el minimapa responde `503` y la ficha oculta el minimapa y avisa a Sentry, en lugar de dibujar la celda de ~1 km desde `ubicacion_geo`. Se retiró `product-map-zone.ts`.
- **Contadores.** Con `20261214130000`, una vista, una venta o un favorito ya no mueven el `updated_at` de la publicación, así que una vista no puede provocar el `409` del minimapa. Una edición lo sigue moviendo y un `updated_at` puesto a mano no se queda. Un mismo `UPDATE` que cambie un contador y otra columna tampoco lo mueve: hoy cada contador se suma solo, y la prueba fija ese caso para que no pase inadvertido. Se ensayó en `vicino-staging` dentro de una transacción revertida y **no está aplicada en producción**: se aplica solo con el OK de Pedro. Reversión: `docs/rollback/20261214130000_contadores_no_mueven_updated_at_rollback.sql`. Prueba: `scripts/test-contadores-updated-at-sql.ts`, en `security.yml`.

## Decisiones abiertas (no son de código)

- **Aviso de privacidad (Pedro).** §4.1 prevé ubicación aproximada y exige autorización expresa para la dirección exacta. Confirmar esa autorización para cada anuncio del piloto.
- **Copy y diseño (Alejandro).** Ayuda del interruptor, vista previa, texto de la ficha para exactas y etiqueta de los pines («ubicación exacta»). El pin exacto usa el mismo marcador que una zona; un estilo propio es decisión de diseño.
- **Etiquetas históricas.** Las publicaciones anteriores pueden tener calle y número en su texto público (`ubicacion`); se conservan tal cual («sin cambios»). Las nuevas aproximadas pasan por la comprobación de forma. Limpiar las guardadas es un cambio de datos aparte y espera la decisión de Pedro.
- **110 m para todas.** Activar `v3` sigue siendo el hallazgo ALTO de la auditoría del #75 (110 m + nombre del vendedor).
