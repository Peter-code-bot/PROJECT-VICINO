# Bandeja de Instagram y Messenger

> Estado al 28-dic-2026: el código está en producción, **apagado por bandera**, y todos sus cambios de base
> están aplicados hasta `20261231001300`. De esa lista ya no falta nada en la base: lo que queda se hace en Meta y en
> Vercel, y está en la lista de clics.

Lo que le escriben a un negocio en su Instagram profesional o en su página de Facebook llega a su
lista de chats de VICINO, junto a los de WhatsApp, y lo contesta desde ahí.

## Qué hace

- Una conversación por persona y por cuenta, en `/chat`, con la etiqueta de su red. Suma al
  contador de no leídos y se actualiza sola.
- Contesta con texto dentro de las **24 horas** siguientes al último mensaje de la persona. Es la
  regla de Meta: fuera de ese plazo la pantalla lo dice antes de escribir y la base lo rechaza.
- Lo que el negocio contesta desde su teléfono, en Instagram o en Facebook, también aparece, y deja
  leída la conversación. Lo que sale en los primeros 15 segundos puede ser un saludo automático: se ve, pero
  la conversación sigue sin leer (migración `20261231004500`).
- Muestra entregado y leído (Instagram solo avisa de leído), las ediciones y los borrados: si la
  persona borra un mensaje, su texto se borra aquí también. Las ediciones de un Instagram que conectó
  su tienda desde «Mis redes» no llegan: con esa forma de entrar Meta no las avisa.
- El negocio borra un mensaje o la conversación entera, solo en VICINO: en la app de la persona siguen.

## Qué no hace

- No descarga fotos, audios ni videos. Se ven como `[Imagen]`, `[Audio]`, `[Video]`; el negocio
  los abre en su teléfono, como siempre.
- No manda adjuntos ni mensajes fuera de las 24 horas. La etiqueta `HUMAN_AGENT`, que da 7 días,
  pide otra aprobación de Meta.
- No muestra reacciones ni comentarios de publicaciones.
- No trae lo que se platicó antes de conectar la cuenta.

## Dónde está cada cosa

| Pieza | Sitio |
| --- | --- |
| Migración y cómo se revierte | `supabase/migrations/20261222235500_bandeja_meta.sql`, `docs/rollback/20261222235500_bandeja_meta_rollback.sql` |
| La segunda, que corrige dos funciones de la primera | `supabase/migrations/20261223235800_redes_edicion_y_visto.sql`, `docs/rollback/20261223235800_redes_edicion_y_visto_rollback.sql` |
| La de borrar, que es la misma para WhatsApp | `supabase/migrations/20261231001100_borrar_en_las_redes.sql`, `docs/rollback/20261231001100_borrar_en_las_redes_rollback.sql` |
| Prueba de la migración, en un Postgres embebido | `node scripts/sql/arnes-bandeja-meta/arnes.mjs` |
| Por donde entran los mensajes | `/api/webhooks/meta`, una sola dirección para las dos redes |
| Lista y conversación | `/chat` y `/chat/redes/<id>` |
| Conectar, pausar y desconectar cuentas | `/admin/redes` |
| Lo que se le pide a Meta | `apps/web/lib/redes/graph.ts` |
| Qué quiere decir cada error de Meta | `apps/web/lib/redes/clasificar.ts`; en corto, más abajo |
| Mandar un mensaje inventado, firmado | `scripts/meta-simular-webhook.mjs` |
| Decisiones y su porqué | `openspec/changes/2026-12-22-bandeja-instagram-messenger/design.md` |

## Lista de clics de Pedro

Supone que la bandeja de WhatsApp ya está configurada (`docs/BANDEJA-WHATSAPP-2026-11-08.md`): es
la misma app de Meta, con el mismo App Secret, el mismo Verify token y el mismo usuario del
sistema. Los tokens se copian directo de Meta a Vercel; nunca pasan por un chat ni por el repo.

**A. La cuenta del negocio**

1. La página de Facebook tiene que ser del portafolio de VICINO, o estar compartida con él.
2. El Instagram tiene que ser **profesional** y estar vinculado a esa página.
3. En la app de Instagram: Configuración → Mensajes → Herramientas conectadas → **Permitir acceso
   a los mensajes**. Sin esto Meta no manda nada.

**B. La app de Meta** (`https://developers.facebook.com/apps`)

4. Agregar a la app los casos de uso de mensajes de **Messenger** y de **Instagram**.
5. **Publicar la app** (modo Live). Instagram no manda avisos a una app sin publicar, tenga o no
   la revisión aprobada. Para publicarla Meta pide dos direcciones, y las dos existen: el aviso de
   privacidad, `https://vicinomarket.com/privacidad`, y la eliminación de datos,
   `https://vicinomarket.com/eliminar-cuenta`.

   Hay otras dos, y las dos se pueden poner desde ahora: sus cambios de base (`20261229000300` y
   `20261231001100`) ya están aplicados y la web que los usa, publicada. Por ellas Meta le avisa a VICINO que
   quien conectó una cuenta desde «Mis redes» se arrepintió. Solo aceptan lo que Meta firma con el App Secret,
   y contestan aunque la bandeja esté apagada:
   - Quitó el permiso: **Facebook Login for Business → Settings → Deauthorize callback URL**,
     `https://vicinomarket.com/api/redes/meta/desautorizar`.
   - Pidió que se borre lo suyo. Cambia la de eliminación: **Settings → Basic → User Data Deletion**, como
     **Data Deletion Request URL** y no como dirección de instrucciones,
     `https://vicinomarket.com/api/redes/meta/borrado`.

**C. El token** (`https://business.facebook.com/latest/settings` → Usuarios → Usuarios del sistema
→ `vicino-bandeja`)

6. Asignar activos: la página de Facebook y la cuenta de Instagram.
7. Generar un token **nuevo**, aparte del de WhatsApp, con todos estos permisos:
   `business_management`, `pages_show_list`, `pages_manage_metadata`, `pages_messaging`,
   `instagram_basic`, `instagram_manage_messages` y `ads_read` (o `ads_management`). El último no es
   para anuncios: Meta lo pide para enseñar el Instagram vinculado cuando el acceso a la página viene
   del portafolio. Sin él, al conectar la página solo se conecta Messenger. Generar otro token no
   anula el de WhatsApp. No uses el botón de revocar: ese sí puede anularlo.

**D. Supabase y Vercel**

8. **Hecho.** Las migraciones de la bandeja ya están aplicadas en producción (`20261222235500` y
   `20261223235800`, y las que vinieron después). Aquí no hay que hacer nada.
9. En Vercel: `META_ACCESS_TOKEN` con el token nuevo y `NEXT_PUBLIC_VICINO_BANDEJA_META` = `1`.
   `WHATSAPP_ACCESS_TOKEN` **no se reemplaza**: es el que usan los negocios que contestan por
   WhatsApp. Después, **Redeploy**.
10. Abrir `https://vicinomarket.com/api/webhooks/meta`. Tiene que responder `Forbidden` (403). Si
    responde 404, la bandera no entró en ese despliegue; si 503, falta el Verify token.

**E. Los avisos, en la app de Meta**

11. En la configuración de webhooks de **Messenger** y en la de **Instagram**, la misma dirección
    `https://vicinomarket.com/api/webhooks/meta` y el mismo Verify token de WhatsApp.
12. Campos que hay que marcar:
    - Messenger: `messages`, `message_echoes`, `message_deliveries`, `message_reads`,
      `message_edits`, `messaging_postbacks`.
    - Instagram: `messages` (ya trae lo que se contesta desde el teléfono), `messaging_seen` y
      `messaging_postbacks`. `message_edit` (aquí en singular) solo si sale en la lista: Meta no lo
      ofrece con la forma de entrar que usa «Mis redes».

**F. Conectar y probar**

13. En `https://vicinomarket.com/admin/redes`: el usuario del negocio en VICINO y el identificador
    de su página. VICINO encuentra solo el Instagram vinculado y activa los avisos de la página.
14. Desde **otra** cuenta, escribirle a la página y al Instagram. Mientras Meta no apruebe la app
    solo llegan los mensajes de quien tenga un rol en ella (administrador, desarrollador o tester).
15. Contestar desde VICINO y comprobar tres cosas: que llega al teléfono, que en VICINO sale una
    sola vez (no repetido) y que lo que se conteste desde el teléfono también aparece.

**G. Para negocios de verdad**

16. **Verificación del negocio**: Configuración del negocio → Centro de seguridad.
17. **App Review**, un permiso a la vez, con un video del recorrido completo: el negocio conecta su
    cuenta, recibe un mensaje en VICINO y lo contesta.

## Probar sin Meta

Con el App Secret en el entorno de la terminal, nunca escrito en el comando:

```bash
node scripts/meta-simular-webhook.mjs --url https://vicinomarket.com/api/webhooks/meta --red instagram
```

Lo esperado es `HTTP 200` con `"sin_canal":1`: el aviso llegó firmado y no había una cuenta
conectada con ese identificador. Con `--cuenta <id de una conectada>` el mensaje sí aparece en la
lista de ese negocio.

| Respuesta | Causa |
| --- | --- |
| 404 | la bandera está apagada en ese despliegue |
| 401 | el secreto de la terminal no es el de Vercel. Si además hay aviso en Sentry, el de Vercel y el del Vault son distintos |
| 503 | falta el App Secret en Vercel o en el Vault |
| 500 | falló la base; Meta lo repite solo |
| 200 con `"ignorado"` | el aviso es de otro producto de Meta (WhatsApp, por ejemplo): se pegó ahí esta dirección y hay que cambiarla, porque esos mensajes no se guardan |
| 200 con `"fallidos"` mayor que 0 | un mensaje no se pudo guardar y Meta no lo repite; el aviso de Sentry trae el código |
| 200 con `"en_espera"` mayor que 0 | otra herramienta conectada a la cuenta atiende sus conversaciones: hay que quitarla en la configuración de la página |

## Para detenerla

- **Un negocio**: «Pausar» en `/admin/redes`. No puede contestar y lo que le llegue se guarda.
- **Todo**: quitar `NEXT_PUBLIC_VICINO_BANDEJA_META` y volver a desplegar. Con cuentas conectadas
  hay una consecuencia: el webhook responde 404 y, tras una hora de fallos, Meta deja de avisar de
  la página. Al encenderla otra vez hay que volver a conectar cada página (no se pierde nada de lo
  guardado).

## Las cuentas que conecta cada tienda

En «Mis redes» (`/vender/redes`) cada tienda conecta su Instagram y su Messenger con su propia llave.
Está **apagado**: se enciende con `NEXT_PUBLIC_VICINO_CONECTAR_REDES` = `1`. Instagram y Messenger
piden además esta bandeja encendida y su configuración de entrada de Meta; a la que le falte algo,
«Mis redes» dice que todavía no se puede.

- **Quién lo ve**: las tiendas que el equipo habilita en `/admin/redes`, y las que ya conectaron alguna.
- **La lista de quién puede** sale en `/admin/redes` con esta bandeja encendida, o con la de WhatsApp. Agregar o
  quitar una tienda pide la clave de seguridad del panel, y cada cambio queda en `audit_log` como
  `redes.habilitar`, con quien lo hizo; quién está hoy lo dice la lista, no `audit_log`. La lee y la cambia solo
  el servidor, desde la migración `20261231001300_lista_de_tiendas_con_clave.sql`, que va después de
  `20261228000000`: sin ella la lista no carga, y agregar y quitar contestan que no se pudo.
- **La clave del panel se puede usar 10 veces cada 15 minutos** por persona, esté bien o mal escrita: al agregar
  tiendas seguidas, de la 11 en adelante hay que esperar. Todo lo que la pide cuenta junto: esta lista, abrir a
  todas, suspender cuentas, cambiar roles y los pagos. Agregar un usuario que no existe también gasta una; uno
  con espacios o acentos, que no puede existir, no.
- **Abrirlo a todas**: con «Abrir a todas las tiendas», en el mismo lugar y con la misma clave. Puede conectar
  entonces cualquier cuenta con modo vendedor que no esté suspendida, esté o no en la
  lista. Nace cerrado. Al cerrarlo vuelve a contar solo la lista, y lo que ya se conectó sigue conectado. Cada
  cambio queda en `audit_log` como `redes.abrir_a_todos`. El botón sale con la migración
  `20261231000700_redes_abrir_a_todos.sql`, que va después de `20261228000000`.
- **Lo que puede hacer el equipo**: pausarlas. Quitarlas, solo las que su tienda ya desconectó y cuando
  ella lo pide, porque se borran sus conversaciones.
- **La pausa dura hasta que el equipo la quita.** Aunque su tienda desconecte la cuenta y lo suyo ya se haya
  borrado, al volver a conectarla sigue en pausa. Solo se pierde si el equipo quita la cuenta de
  `/admin/redes`, y ahí lo dice, o si la tienda borra su cuenta de VICINO.
- **Para conectar otra**, primero hay que quitar la que está, también si ya la desconectó. La quita ella con
  «Quitar y borrar», en «Mis redes»; si está en pausa no puede, y nos escribe.
- **Su llave** se comprueba cada día (`/api/cron/redes-revision`). La que Meta rechaza se tira: en
  Mensajes la tienda lee que esa red dejó de funcionar, y en «Mis redes», qué hacer.
- **Si Meta rechaza muchas el mismo día**, no se tira ninguna: Sentry avisa y se repite al otro. Son
  muchas si pasan de dos, son de varias tiendas y son más que las que aceptó, entre todas o en una sola
  red. Mientras, la de una tienda sí se tira si ella toca «Comprobar de nuevo» o contesta un mensaje.

## Qué se guarda y por cuánto tiempo

El identificador que Meta da a la persona para esa cuenta, su nombre y su usuario, el texto, el
tipo y la hora de cada mensaje. No se guardan archivos ni sus direcciones, ni el aviso crudo de
Meta: solo su huella, para no contarlo dos veces. Lo lee únicamente el negocio dueño de la cuenta;
un administrador ve qué cuenta es de qué negocio, no los mensajes.

Se borra solo: los avisos a los 7 días; los mensajes a los 180; las conversaciones, a los 180 sin
actividad. También al darse de baja el negocio, o cuando el equipo quita la cuenta en `/admin/redes`.

El negocio también borra, sin pedírselo a nadie (`20261231001100_borrar_en_las_redes.sql`, ya aplicada):

- **Un mensaje.** Queda su hueco, que dice que se eliminó.
- **Una conversación.** Se van sus mensajes y el nombre de la persona. La fila vacía dura 8 días, para que
  un aviso repetido de Meta no la llene otra vez. Si la persona vuelve a escribir, se abre de nuevo.
- **La cuenta que conectó él**, desde «Mis redes». «Desconectar» la aparta hasta 30 días con sus
  conversaciones, y después se borra. «Quitar y borrar» se lleva todo en ese momento y la deja libre. Borra
  solo la que se ve en la pantalla: si mientras tanto se conectó otra, no quita nada y lo dice.

Lo que espera 8 o 30 días lo quita la tarea `limpiar-mis-redes` de pg_cron, de 3:00 a 3:55 en Puebla.
También borra lo de quien lo pidió desde Facebook, si se encontró algo suyo, sin esperar a los 30 días. Las
cuentas que conectó el equipo no las quita. La que está en pausa la vacía igual, pero la deja, sin su nombre
y con su identificador de Meta: con él se sabe que es la misma si se vuelve a conectar.

Si esa tarea falla, si lleva más de dos días sin correr, o si deja abierta más de dos días la solicitud de
alguien de quien sí se encontró algo, lo avisa el flujo «Fallos silenciosos» de GitHub, con
`scripts/check-limpieza-de-redes.mjs`. No dice por qué, porque su registro es público: eso se lee en Supabase,
con las consultas de más abajo.

Al quitar o desconectar una cuenta, o al darse de baja el negocio, se le pide a Meta que deje de avisar de la
página. Si Meta no lo hace, la cuenta se borra o se desconecta igual, y Sentry recibe el identificador de la
página, para quitar los avisos a mano. También lo recibe si una baja se corta sin saberse si terminó. Lo que
siga llegando no se guarda.

## Qué quiere decir el número de un error de Meta

Sale en el aviso de Sentry y en `error_codigo` de cada mensaje que no salió. La lista es una sola para
Instagram, Messenger y WhatsApp, `apps/web/lib/redes/clasificar.ts`: de ahí sale lo que hace VICINO y lo que
lee la tienda. En corto:

| Número | Qué pasó | Qué hacer |
| --- | --- | --- |
| 1, 2, 1200, 131000, 131016, 133004 | Meta falló por dentro | nada: se pasa solo. Si se repite, leer `detalle`: el 1 también sale si la petición va mal armada |
| 4, 17, 32, 341, 613, 80001, 80002, 80006, 80007, 80008, 130429, 2534040 | Meta frenó: vamos muy rápido | nada: se pasa solo |
| 131057 | la cuenta de WhatsApp está en mantenimiento, por ejemplo mientras Meta la prepara para mandar más rápido | nada: se pasa solo. Si es por eso, tarda hasta un minuto |
| 131056 | muchos mensajes seguidos a la misma persona | esperar unos segundos |
| 0, 102, 190 | la llave ya no sirve | la de una tienda: que vuelva a conectar en «Mis redes». La del equipo: otro token, con el paso 7 o, si es de WhatsApp, el 8 de su guía |
| 3, 10, 131005 y de 200 a 299 (menos el 230) | a la llave le falta un permiso | la de una tienda: que vuelva a conectar y lo deje prendido. La del equipo: los mismos pasos, con todos sus permisos |
| 2534041 | ese Instagram tiene apagado el acceso a mensajes. A veces llega solo el 200, y lo dice `detalle` | prenderlo en su app: paso 3 |
| 2018028 | Meta todavía no aprueba la app: solo deja escribirle a quien tenga un rol en ella | **App Review**: paso 17 |
| 2018065, 2018278, 2534022, 131047 | pasaron las 24 horas para contestar | esperar a que la persona vuelva a escribir |
| 230, 551, 1545041, 2018001, 2018108, 2534014 | a esa persona no se le puede escribir: bloqueó la cuenta, cerró la suya o no dio permiso | nada |
| 130497 | WhatsApp no deja que esa cuenta le escriba, ni le conteste, a personas de ese país | nada desde VICINO. Si parece un error, reclamarlo a Meta |
| 2018336 | las reglas de privacidad de Europa y Japón no dejaron salir el mensaje | que la tienda conteste desde la app de esa red |
| 131026 | ese número no tiene WhatsApp, o su versión es muy vieja | nada |
| 131062 | el cliente no enseña su número | nada |
| 131021 | es el propio número de la tienda | nada |
| 131030 | el número de prueba de Meta solo escribe a los autorizados | autorizarlo: paso 4 de la guía de WhatsApp |
| 131048, 131049 | WhatsApp frenó por la calidad de los mensajes | esperar, y ver la calidad del número en WhatsApp Manager |
| 368, 131031, 1893063, 2534029 | Meta sancionó la cuenta | leer los avisos de Meta en esa cuenta |
| 131042 | Meta no pudo cobrar | revisar el pago en WhatsApp Manager |
| 33 | Meta no encuentra lo que se le pidió, o esa llave no lo puede ver | ver que la cuenta siga existiendo. Si es del equipo, que su token la tenga asignada: paso 6 |
| 133010 | ese número no está registrado con Meta | el de una tienda: que toque «Comprobar de nuevo» en «Mis redes». El del equipo: registrarlo otra vez en Meta |
| 131037 | es un número de los que da Meta (555), y el nombre que muestra no está aprobado | cambiar ese nombre en WhatsApp Manager |
| 2534077 | Meta no pudo comprobar que ese Instagram y su página estén vinculados | que lo estén, y que quien los administra tenga la verificación en dos pasos |
| 2018300, 2534037 | otra herramienta conectada a la cuenta atiende esa conversación | quitarla en la configuración de la página |
| 100 | un dato no vale. Al conectar, es que el código ya se usó o venció | al conectar, empezar de nuevo. En lo demás, leer `detalle` en el aviso |
| 36008 | la dirección de regreso no es la que tiene la app de Meta | que ahí esté `https://conectar.vicinomarket.com/api/redes/vuelta` |
| otro | no está en la lista | leer `detalle`. Si se repite, sumarlo a la lista con lo que diga la documentación de Meta |

- **Si salen dos**, como `100/36008`, el segundo dice más, pero solo si está en la lista. El 33, solo junto al 100;
  en WhatsApp también llega sin otro, y es que ese número ya no existe.
- **De los números de Meta, solo el 190 tira la llave de una tienda**, y solo si Meta lo repite al momento. Lo
  que no está en la lista no tira ninguna ni le pide a nadie que vuelva a conectar.
- **También se tira sin un 190**: si su Instagram resulta personal (-6), si la tienda quita a VICINO desde su
  WhatsApp Business, y si quien la conectó le quita el permiso en Meta.
- **Los negativos son de VICINO**: -1, falta el token en el servidor; -2, un error interno; -3, la tienda tiene
  que volver a conectar; -4, Meta no reconoció su llave, pero no basta para tirarla; -5, su Instagram tiene
  apagado el acceso a mensajes; -6, su Instagram es personal.
- **La ventana donde se conecta un WhatsApp** da otros números: `apps/web/lib/redes/pagina-de-whatsapp.ts`.

## Si Sentry avisa «Alguien pidió en Meta que se borre lo suyo»

No es un fallo: es una solicitud, y hay que ver que se termine. Si se encontró algo suyo la termina la
tarea `limpiar-mis-redes`, en la madrugada; si no, alguien del equipo. Mientras siga abierta, la página que
Meta le dio a esa persona lo dice.

**Desde el panel.** En `/admin/redes`, «Quien pide que se borre lo suyo» trae las abiertas, de la más vieja a
la más nueva, con sus redes, su fecha, los días que lleva, qué le falta y su código. Solo las ve un
administrador, y no dice de quién son. Según lo que diga:

- «Lo que se guardó de ellas se borra solo, de madrugada»: no hay que hacer nada.
- «Ya debió borrarse»: revisar la tarea, como se explica abajo en «Con `encontrada`».
- «No queda nada que borrar»: «Cerrar», con la clave de seguridad del panel. Queda en la bitácora.
- «Hay cuentas conectadas sin anotar de quién son»: ver cuáles y si alguna es suya, como se explica abajo en
  «Sin `encontrada`». Mientras haya una, no se deja cerrar.
- «Repite la solicitud»: ya se anotó una cuenta a su nombre, y falta la segunda consulta de ese mismo paso.

Lo que sigue es para esos casos, y para cuando el panel no se pueda usar. En Supabase, las abiertas:

```sql
SELECT codigo, encontrada, recibida_at, cortada_at
  FROM redes_privadas.solicitudes_de_borrado WHERE terminada_at IS NULL ORDER BY recibida_at;
```

**Con `encontrada`**, el acceso ya se quitó y sus cuentas quedaron desconectadas. Una con miles de
conversaciones puede llevarse más de una noche. Si otra sigue abierta al otro día, la tarea está fallando, y
aquí dice por qué:

```sql
SELECT start_time, status, return_message FROM cron.job_run_details
 WHERE command LIKE '%limpiar_mis_redes%' ORDER BY start_time DESC LIMIT 12;
```

Las cuentas que conectó esa persona, y lo que la tarea borra de cada una:

```sql
SELECT DISTINCT c.id, c.plataforma, c.nombre_mostrado, c.conexion, l.retirada_por
  FROM redes_privadas.solicitudes_de_borrado s
  JOIN redes_privadas.llaves l USING (usuario_meta_id)
  JOIN public.canales_meta c ON c.id = l.canal_meta_id
 WHERE s.codigo = '<código>';
```

- `conexion` dice `desconectada`: se borra la cuenta, y con ella sus conversaciones y sus mensajes. Si está
  en pausa se borra lo mismo, pero la cuenta se queda, sin su nombre.
- La volvió a conectar alguien: solo lo que se guardó hasta `cortada_at`, o hasta que la conectó otra
  persona, si fue antes.
- Solo sale como `reemplazada`: ya la tenía otra persona, y se queda como está.
- Pudo conectar también un número de WhatsApp, que aquí no sale: se ve con la consulta de
  `docs/BANDEJA-WHATSAPP-2026-11-08.md`. La tarea también lo borra.

**Sin `encontrada`** no se quitó nada, porque ninguna llave dice ser de esa persona. Puede que no
terminara de conectar. O que ya hubiera quitado su cuenta: con ella se borró todo lo suyo, también su llave.
O que su cuenta se guardara sin anotar de quién es, y esa sigue conectada: al conectarla, Sentry avisó con el
paso `de_quien`. Las que están así:

```sql
SELECT id, red, negocio_id, created_at
  FROM redes_privadas.llaves WHERE estado = 'activa' AND usuario_meta_id IS NULL;
```

Si no sale ninguna, no queda nada que borrar: la solicitud se cierra desde el panel, o a mano, como dice abajo.

Si la persona escribe con su código y se comprueba que una es suya, se anota y se repite la solicitud.
Con eso se desconecta y ya sale como `encontrada`: de ahí la termina la tarea.

```sql
SELECT public.anotar_usuario_de_llave('<id de la llave>', usuario_meta_id)
  FROM redes_privadas.solicitudes_de_borrado WHERE codigo = '<código>';
SELECT public.pedir_borrado_de_meta(usuario_meta_id, now())
  FROM redes_privadas.solicitudes_de_borrado WHERE codigo = '<código>';
```

**Si no se puede desde el panel**, se termina a mano. Su página lo dice, y la base quita de quién era, también
de las llaves que se le tiraron:

```sql
UPDATE redes_privadas.solicitudes_de_borrado SET terminada_at = now(), usuario_meta_id = NULL
 WHERE codigo = '<código>';
```

## Si alguien pide que se borre lo que le escribió a una tienda

La borra la tienda, en el menú de esa conversación: «Borrar conversación». `/eliminar-cuenta` y la página de
cada solicitud dicen que se le puede pedir a ella, o escribirnos a nosotros, aunque la persona no tenga cuenta
de VICINO. Si nos escribe, la borra el equipo, igual para las tres redes.

**Desde el panel**, en `/admin/redes`, «Quien pide que se borre lo suyo». Solo un administrador, y cada paso pide
la clave de seguridad del panel:

1. Se le pide que, desde su cuenta, le mande a esa tienda una palabra que se inventa en ese momento, de 8 a
   40 letras y sin espacios. Una de todos los días saldría en conversaciones de otras personas.
2. «Buscar su conversación», con esa palabra. Sale su nombre, la red, la tienda y, en WhatsApp, cómo termina su
   número. Lo que escribió no se enseña. Se busca en lo que llegó en los últimos 7 días.
3. «Vaciar», y confirmar. Se borran su nombre y todos sus mensajes con esa tienda. No se puede deshacer.
4. Contestarle, como en el paso 3 de abajo.

En la bitácora queda quién buscó y cuántas salieron, y quién vació cuál. La palabra no se guarda ahí.

**A mano**, en Supabase, si el panel no se puede usar o si con la palabra no sale:

**1. Comprobar que la cuenta es suya.** Se le pide que desde ella le mande a esa tienda una palabra que
se inventa en ese momento. Con la palabra sale su conversación:

```sql
SELECT v.id, p.nombre_negocio, v.plataforma AS red, v.nombre_perfil, v.usuario_perfil AS usuario
  FROM public.mensajes_meta m
  JOIN public.conversaciones_meta v ON v.id = m.conversacion_id
  JOIN public.profiles p ON p.id = v.negocio_id
 WHERE m.direccion = 'entrante' AND m.texto ILIKE '%<palabra>%' AND m.created_at > now() - interval '7 days'
UNION ALL
SELECT v.id, p.nombre_negocio, 'whatsapp', v.nombre_perfil, coalesce(v.wa_id, v.usuario_perfil)
  FROM public.mensajes_whatsapp m
  JOIN public.conversaciones_whatsapp v ON v.id = m.conversacion_id
  JOIN public.profiles p ON p.id = v.negocio_id
 WHERE m.direccion = 'entrante' AND m.texto ILIKE '%<palabra>%' AND m.created_at > now() - interval '7 days';
```

Si no sale, la tienda pudo desconectar esa red, y lo que llega ya no se guarda. Entonces se busca por
`usuario_perfil` en `conversaciones_meta`, o por los últimos diez dígitos de `wa_id` en
`conversaciones_whatsapp`, y se le pide una captura de esa conversación en su app.

**2. Borrarla**, con la `red` y el `id` que salieron. Es una sola llamada, la misma que por dentro usa la tienda:

```sql
SELECT redes_privadas.vaciar_conversacion('<red>', '<id>');
```

Se van sus mensajes y su nombre, y en WhatsApp también lo que traían de ella los avisos de Meta, que se guardan
7 días. Con otra red u otro `id` contesta que no hay una así, y no borra nada. La fila se queda vacía para que un
aviso que Meta repita no la llene otra vez, y la quita la tarea `limpiar-mis-redes`.

**3. Contestarle** que ya está, y que en su app sigue. Si le vuelve a escribir a esa tienda, se guarda.

## Antes de abrirla a negocios de verdad

- El aviso de privacidad tiene que nombrar los datos que llegan de WhatsApp, Instagram y Messenger, y
  que se guardan 180 días. Va en el aviso nuevo que se está redactando.
- `/eliminar-cuenta` y la página de cada solicitud ya dicen cómo se borra lo de las redes. La primera,
  con cualquiera de los tres interruptores prendido. Los pasos del panel y los de a mano se ensayan en cada
  cambio con datos inventados (`scripts/test-panel-de-redes.ts`). Falta hacerlo una vez con alguien de verdad
  que no tiene cuenta de VICINO y solo escribió por Instagram o Messenger.
- Meta no documenta cómo avisa de una respuesta automática (de Instagram, de la página o de WhatsApp
  Business), ni dice si contestó una persona. Por eso se decide por la hora: lo de los primeros 15 segundos
  no la deja leída. Una automática que tarde más sí la dejaría: al probar con una cuenta de verdad, ver a los
  cuántos segundos llega el saludo.
- `/api/cron/whatsapp-latido` avisa a Sentry si Meta deja de mandar, o si una cuenta deja de recibir
  mientras las demás reciben. Mira Instagram y Messenger solo con «Mis redes» encendida.
- `/api/cron/redes-revision` comprueba que Meta siga mandando los mensajes de las cuentas que conectó
  cada tienda desde «Mis redes» y de las de Instagram y Messenger que conectó el equipo. De las del
  equipo solo avisa a Sentry: se arreglan con «Conectar» en `/admin/redes`, con la misma página.
- El paso 15 es también la prueba de algo que no se pudo confirmar sin Meta: que en Instagram el
  identificador del envío sea el mismo que trae su copia. Si no lo fuera, lo enviado desde VICINO
  saldría repetido.
