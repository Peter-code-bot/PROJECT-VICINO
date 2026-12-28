# Quién puede ver y hacer qué

Verificaciones, bloqueos, reportes y comunidades. Cada celda dice la regla y la clave de la prueba que la cubre; la lista de pruebas está al final. Si cambias una regla, cambia aquí su celda.

**Papeles.** *Dueño* es de quien es la cosa: quien mandó la verificación, puso el bloqueo, publicó lo reportado o administra la comunidad. *Moderador* y *admin* son del equipo de VICINO. No existe un «super admin»: el papel más alto es admin, y un admin da y quita papeles desde el panel, con la clave de seguridad y, si está prendido, el segundo factor (`moderation-setup.md`, 2.9).

**Dos cierres.** La página o la acción pregunta quién eres, y la base vuelve a preguntarlo. Las pruebas `scripts/…-sql.ts` son de la base.

## Verificaciones

| | Sin sesión | Con sesión, otra persona | Dueño | Moderador | Admin |
|---|---|---|---|---|---|
| Leer la solicitud | No · V1 | No · V1 | Sí · V1 | No · V1 | Sí · V1 |
| Mandarla | No · V2 | No, a nombre de otra persona · V2 | Sí, siempre por decidir · V2 | No, a nombre de otra persona · V2 | La suya, como cualquiera · V2 |
| Ver las fotos de los documentos | No · V3 | No · V3 | Sí, y cambiarlas · V3 | No · V3 | Solo en el panel · V3, V4 |
| Abrir las verificaciones en el panel | No · P1 | No · P1 | No · P1 | No · P2 | Sí · V4 |
| Aprobar o rechazar | No · V5 | No · V5 | No, tampoco si es admin · V2, V6 | No · V5, V7 | Sí, si no es la suya · V2, V8 |

## Bloqueos

Dueño es quien bloqueó.

| | Sin sesión | Con sesión, otra persona | Dueño | Moderador | Admin |
|---|---|---|---|---|---|
| Ver que existe | No · B1 | No, tampoco la bloqueada · B1 | Sí · B1 | No · B1 | No · B1 |
| Ponerlo o quitarlo | No · B2 | No · B2 | Sí · B2 | No · B2 | No · B2 |
| Abrir «Personas bloqueadas» | No, manda a entrar · B3 | Solo ve la suya · B4 | Sí · B5 | Solo ve la suya · B4 | Solo ve la suya · B4 |

Con un bloqueo de por medio, ninguna de las dos personas escribe en el chat que ya tenían · B6, B7.

## Reportes

Dueño es quien publicó lo reportado.

| | Sin sesión | Con sesión, otra persona | Dueño | Moderador | Admin |
|---|---|---|---|---|---|
| Reportar | No · R1 | Sí, a su nombre · R1 | Lo propio, no · R1, R2 | Sí, como cualquiera · R1 | Sí, como cualquiera · R1 |
| Reportar un mensaje | No · R1 | Solo si está en esa conversación · R3 | Lo propio, no · R2 | Solo si está en esa conversación · R3 | Solo si está en esa conversación · R3 |
| Leer un reporte | No · R4 | Solo los que hizo · R4 | No · R4 | Sí · R4 | Sí · R4 |
| Ocultar, restaurar o cerrar | No · R5 | No · R5 | No, tampoco si es del equipo · R5, R6 | Sí, si no es suyo · R5, R6 | Sí, si no es suyo · R5, R6 |
| Cerrar o restaurar lo oculto por seguridad infantil | No · R5 | No · R5 | No, tampoco si es admin · R5, R7 | No · R5 | Sí, si no es suyo · R5, R7 |
| Leer el expediente de seguridad infantil y la bitácora | No · R8 | No · R8 | No · R8 | No · R8 | Sí · R8 |
| Suspender una cuenta | No · R5 | No · R5 | No · R5, R9 | No · R5, R10 | Sí, con la clave y, si está prendido, el segundo factor; no la suya · R5, R9, R10, R11 |
| Dar o quitar papeles | No · A1 | No · A1 | No · A1 | No · A1, A2 | Sí, desde el panel, con la clave y, si está prendido, el segundo factor · A3, A4, A5 |

## Comunidades

Aquí *Modera* es quien modera esa comunidad, y *Administra*, quien la fundó o la recibió. Quien es del equipo de VICINO y además es parte de la comunidad puede también lo que le toca por ser parte.

| | Sin sesión | No es parte | Miembro | Modera | Administra | Moderador de VICINO | Admin de VICINO |
|---|---|---|---|---|---|---|---|
| Ver su ficha | No · C1 | Sí · C1 | Sí · C1 | Sí · C1 | Sí · C1 | Sí · C1 | Sí · C1 |
| Ver su ficha si está oculta o archivada | No · C1 | No · C1 | No · C1 | No · C1 | Sí · C1 | Sí · C1 | Sí · C1 |
| Leer el muro de una pública | No · C2 | Sí · C2 | Sí · C2 | Sí · C2 | Sí · C2 | Sí · C2 | Sí · C2 |
| Leer el muro de una privada | No · C2 | No · C2 | Sí · C2 | Sí · C2 | Sí · C2 | Sí · C2 | Sí · C2 |
| Ver quién es parte | No · C3 | No · C3 | Solo su lugar · C3 | Sí · C3 | Sí · C3 | No · C3 | Sí · C3 |
| Leer una solicitud para entrar | No · C4 | Solo la suya · C4 | No · C5 | En su cola · C5 | En su cola · C5 | No · C4 | Sí · C4 |
| Publicar | No · C6 | No · C6 | Sí · C6 | Sí · C6 | Sí · C6 | No · C6 | No · C6 |
| Aceptar solicitudes, sacar a un miembro, crear enlaces y eventos, fijar, ver los números | No · C6 | No · C6 | No · C6 | Sí · C6 | Sí · C6 | No · C6 | No · C6 |
| Sacar, nombrar o quitar a quien modera | No · C6 | No · C6 | No · C6 | No · C6 | Sí · C6 | No · C6 | No · C6 |
| Hacerla pública o privada, pasársela a otra persona | No · C6 | No · C6 | No · C6 | No · C6 | Sí · C6 | No · C6 | No · C6 |
| Eliminar una publicación | No · C6 | No · C6 | Solo la suya · C6 | Sí · C6 | Sí · C6 | Sí · C6 | Sí · C6 |
| Cancelar un evento | No · C6 | No · C6 | No · C6 | Sí · C6 | Sí · C6 | Sí · C6 | Sí · C6 |
| Eliminar la comunidad | No · C6 | No · C6 | No · C6 | No · C6 | Sí · C6 | No · C6 | Sí · C6 |
| Verificar a quien organiza | No · C6 | No · C6 | No · C6 | No · C6 | No · C6 | No · C6 | Sí · C6 |
| Escribir directo en las tablas | No · C7 | No · C7 | No · C7 | No · C7 | No · C7 | No · C7 | No · C7 |

Lo reportado por seguridad infantil no lo lee un moderador de VICINO por serlo; un admin sí · C8. Lo que se eliminó mientras se revisaba solo lo lee un admin · C9.

## Las pruebas

| Clave | Archivo | Prueba |
|---|---|---|
| V1 | `scripts/test-quien-ve-que-sql.ts` | «una solicitud de verificacion la leen su duena y un admin; un moderador no» |
| V2 | `scripts/test-quien-ve-que-sql.ts` | «cada quien manda la suya, siempre por decidir, y nadie se la aprueba» |
| V3 | `scripts/test-quien-ve-que-sql.ts` | «las fotos de los documentos solo las lee y las cambia su duena con su sesion» |
| V4 | `apps/web/app/admin/verifications/page.test.ts` | «la tarjeta recibe las imagenes que se pudieron firmar, y nombra la que no» |
| V5 | `scripts/test-moderacion-permisos-del-equipo-sql.ts` | «solo un admin decide una verificacion» |
| V6 | `apps/web/app/admin/verifications/page.test.ts` | «en la solicitud propia se ven las imagenes, sin botones para decidir» |
| V7 | `apps/web/app/admin/verifications/actions.test.ts` | «quien no es admin no llega a la base» |
| V8 | `scripts/test-moderacion-permisos-del-equipo-sql.ts` | «aprobar da insignia, nivel y 30 puntos una sola vez, y lo anota a nombre de quien aprobo» |
| P1 | `apps/web/app/admin/pages-rsc-guards.test.ts` | «invitados y cuentas sin rol reciben notFound en todas las rutas admin sin tocar service_role» |
| P2 | `apps/web/app/admin/pages-rsc-guards.test.ts` | «moderator recibe 404 en todas las paginas admin-only y redirect a /admin/moderation desde /admin» |
| B1 | `scripts/test-quien-ve-que-sql.ts` | «un bloqueo solo lo ve quien lo puso: ni la otra persona ni el equipo» |
| B2 | `scripts/test-quien-ve-que-sql.ts` | «cada quien pone y quita los suyos, y nadie los de otra persona» |
| B3 | `apps/web/app/(marketplace)/configuracion/bloqueados/page.test.ts` | «sin sesión manda a entrar y vuelve aquí, sin leer nada» |
| B4 | `apps/web/lib/moderation/personas-bloqueadas.test.ts` | «los bloqueos se leen con la sesión, solo los propios y primero los recientes» |
| B5 | `apps/web/app/(marketplace)/configuracion/bloqueados/page.test.ts` | «enseña a quién bloqueaste» |
| B6 | `scripts/test-chat-bloqueo-y-permisos-sql.ts` | «con bloqueo, el bloqueado no puede escribir en el chat que ya existia» |
| B7 | `scripts/test-chat-bloqueo-y-permisos-sql.ts` | «con bloqueo, quien bloqueo tampoco puede escribir» |
| R1 | `scripts/test-quien-ve-que-sql.ts` | «reporta cualquiera con sesion, tambien el equipo, y a su nombre; lo propio no» |
| R2 | `scripts/test-reportes-comprobados-sql.ts` | «se reporta lo que existe y es de otra persona, sea lo que sea» |
| R3 | `scripts/test-moderacion-permisos-del-equipo-sql.ts` | «un mensaje lo reporta quien esta en esa conversacion, y quien modera lo lee mientras siga abierto» |
| R4 | `scripts/test-quien-ve-que-sql.ts` | «un reporte lo leen quien lo hizo y el equipo; la persona reportada no» |
| R5 | `scripts/test-quien-ve-que-sql.ts` | «ocultar, restaurar y cerrar es del equipo; suspender una cuenta y lo de seguridad infantil, de un admin» |
| R6 | `scripts/test-moderacion-permisos-del-equipo-sql.ts` | «nadie del equipo modera ${que}; otra persona del equipo si» |
| R7 | `scripts/test-seguridad-infantil-lo-decide-un-admin-sql.ts` | «lo propio se sigue rechazando antes, tambien a un admin» |
| R8 | `scripts/test-quien-ve-que-sql.ts` | «el expediente de seguridad infantil y la bitacora los lee un admin» |
| R9 | `scripts/test-moderacion-permisos-del-equipo-sql.ts` | «nadie del equipo cierra un reporte contra su propia cuenta, ni se suspende o reactiva» |
| R10 | `apps/web/app/admin/moderation/actions.test.ts` | «suspendUser, unsuspendUser y markAuthorityNotified rechazan moderadores sin lanzar excepcion y exigen clave a admins» |
| R11 | `scripts/test-segundo-factor-acciones-sql.ts` | «suspender y restaurar una cuenta piden aal2, tambien llamando a la funcion» |
| A1 | `scripts/test-admin-role-security.ts` | «${role} no puede invocar RPC nuevo ni histórico» |
| A2 | `scripts/test-roles-sin-atajos.ts` | «un actor que no es admin no reparte roles» |
| A3 | `scripts/test-admin-role-security.ts` | «${method}: clave ${mode} no llega al RPC» |
| A4 | `scripts/test-roles-sin-atajos.ts` | «con el arreglo, el canal concede y quita Admin a otra cuenta» |
| A5 | `scripts/test-admin-role-security.ts` | «${method}: sin segundo factor no llega al RPC (clave ${mode})» |
| C1 | `scripts/test-quien-ve-que-sql.ts` | «el directorio pide sesion; una comunidad oculta solo la ven quien la administra y el equipo» |
| C2 | `scripts/test-quien-ve-que-sql.ts` | «el muro de una publica se lee con sesion; el de una privada, siendo parte o del equipo» |
| C3 | `scripts/test-quien-ve-que-sql.ts` | «quien esta en una comunidad lo leen esa persona, quien la modera y un admin de VICINO» |
| C4 | `scripts/test-quien-ve-que-sql.ts` | «una solicitud para entrar la leen quien la hizo y un admin; quien modera usa su cola» |
| C5 | `scripts/test-quien-ve-que-sql.ts` | «la cola de solicitudes la ve quien administra o modera esa comunidad» |
| C6 | `scripts/test-quien-ve-que-sql.ts` | «en una comunidad manda quien la administra o la modera; el equipo de VICINO solo quita, cancela, elimina y verifica» |
| C7 | `scripts/test-quien-ve-que-sql.ts` | «nadie escribe directo en las tablas de comunidades, tampoco un admin» |
| C8 | `scripts/test-publicacion-de-comunidad-al-eliminar-sql.ts` | «lo reportado por seguridad infantil lo lee un admin; lo demas, todo el equipo» |
| C9 | `scripts/test-publicacion-de-comunidad-al-eliminar-sql.ts` | «lo que se conserva solo lo lee un admin» |
