# Bandeja de Instagram y Messenger

> Estado al 22-dic-2026: código, migración y pruebas listos, **apagado por bandera**. Lo que
> falta para usarlo se hace en Meta, en Vercel y en Supabase, y está en la lista de clics.

Lo que le escriben a un negocio en su Instagram profesional o en su página de Facebook llega a su
lista de chats de VICINO, junto a los de WhatsApp, y lo contesta desde ahí.

## Qué hace

- Una conversación por persona y por cuenta, en `/chat`, con la etiqueta de su red. Suma al
  contador de no leídos y se actualiza sola.
- Contesta con texto dentro de las **24 horas** siguientes al último mensaje de la persona. Es la
  regla de Meta: fuera de ese plazo la pantalla lo dice antes de escribir y la base lo rechaza.
- Lo que el negocio contesta desde su teléfono, en Instagram o en Facebook, también aparece.
- Muestra entregado y leído (Instagram solo avisa de leído), las ediciones y los borrados: si la
  persona borra un mensaje, su texto se borra aquí también.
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
| La de borrar, que es la misma para WhatsApp | `supabase/migrations/20261229000400_borrar_en_las_redes.sql`, `docs/rollback/20261229000400_borrar_en_las_redes_rollback.sql` |
| Prueba de la migración, en un Postgres embebido | `node scripts/sql/arnes-bandeja-meta/arnes.mjs` |
| Por donde entran los mensajes | `/api/webhooks/meta`, una sola dirección para las dos redes |
| Lista y conversación | `/chat` y `/chat/redes/<id>` |
| Conectar, pausar y desconectar cuentas | `/admin/redes` |
| Lo que se le pide a Meta | `apps/web/lib/redes/graph.ts` |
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

   Cuando `20261229000300_avisos_de_meta.sql` esté aplicada y la web que la usa, publicada, hay otras
   dos. Por ellas Meta le avisa a VICINO que quien conectó una cuenta desde «Mis redes» se arrepintió.
   Solo aceptan lo que Meta firma con el App Secret:
   - Quitó el permiso. Se agrega en ese momento: **Facebook Login for Business → Settings →
     Deauthorize callback URL**, `https://vicinomarket.com/api/redes/meta/desautorizar`.
   - Pidió que se borre lo suyo. Esta espera a que también esté aplicada
     `20261229000400_borrar_en_las_redes.sql`: sin ella se desconectan sus cuentas, pero nada borra lo que
     se guardó. Cambia la de eliminación: **Settings → Basic → User Data Deletion**, como **Data Deletion
     Request URL** y no como dirección de instrucciones, `https://vicinomarket.com/api/redes/meta/borrado`.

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

8. Aplicar las migraciones `20261222235500_bandeja_meta.sql` y
   `20261223235800_redes_edicion_y_visto.sql`, en ese orden. Van **antes** de encender la bandera.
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
    - Instagram: `messages` (ya trae lo que se contesta desde el teléfono), `message_edit` (aquí en
      singular), `messaging_seen`, `messaging_postbacks`.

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

## Qué se guarda y por cuánto tiempo

El identificador que Meta da a la persona para esa cuenta, su nombre y su usuario, el texto, el
tipo y la hora de cada mensaje. No se guardan archivos ni sus direcciones, ni el aviso crudo de
Meta: solo su huella, para no contarlo dos veces. Lo lee únicamente el negocio dueño de la cuenta;
un administrador ve qué cuenta es de qué negocio, no los mensajes.

Se borra solo: los avisos a los 7 días; los mensajes a los 180; las conversaciones, a los 180 sin
actividad. También al desconectar la cuenta desde el panel o al darse de baja el negocio.

Con `20261229000400_borrar_en_las_redes.sql` y la web que la usa, el negocio también borra:

- **Un mensaje.** Queda su hueco, que dice que se borró.
- **Una conversación.** Se van sus mensajes y el nombre de la persona. La fila vacía dura 8 días, para que
  un aviso repetido de Meta no la llene otra vez. Si la persona vuelve a escribir, se abre de nuevo.
- **La cuenta que conectó él**, desde «Mis redes». «Desconectar» la aparta 30 días con sus conversaciones,
  y después se borra. «Quitar y borrar» se lleva todo en ese momento y la deja libre.

Lo que espera 8 o 30 días lo quita la tarea `limpiar-mis-redes` de pg_cron, de 3:00 a 3:55 en Puebla.
También borra lo de quien lo pidió desde Facebook, si se encontró algo suyo. Las cuentas que conectó el
equipo no las quita.

Al quitar una cuenta o darse de baja el negocio se le pide a Meta que deje de avisar de la página. Si Meta
no lo hace, la cuenta se borra igual y Sentry recibe el identificador de la página, para quitar los avisos
a mano. También lo recibe si una baja se corta sin saberse si terminó. Lo que siga llegando no se guarda.

## Si Sentry avisa «Alguien pidió en Meta que se borre lo suyo»

No es un fallo: es una solicitud, y hay que ver que se termine. Si se encontró algo suyo la termina la
tarea `limpiar-mis-redes`, en la madrugada siguiente; si no, alguien del equipo. Mientras siga abierta, la
página que Meta le dio a esa persona lo dice. En Supabase, las abiertas:

```sql
SELECT codigo, encontrada, recibida_at, cortada_at
  FROM redes_privadas.solicitudes_de_borrado WHERE terminada_at IS NULL ORDER BY recibida_at;
```

**Con `encontrada`**, el acceso ya se quitó y sus cuentas quedaron desconectadas. Si al otro día sigue
abierta, la tarea está fallando, y aquí dice por qué:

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

- `conexion` dice `desconectada`: se borra la cuenta, y con ella sus conversaciones y sus mensajes.
- La volvió a conectar alguien: solo lo que se guardó hasta `cortada_at`, o hasta que la conectó otra
  persona, si fue antes.
- Solo sale como `reemplazada`: ya la tenía otra persona, y se queda como está.

**Sin `encontrada`** no se quitó nada, porque ninguna llave dice ser de esa persona. Puede que no
terminara de conectar. O que su cuenta se guardara sin anotar de quién es, y esa sigue conectada: al
conectarla, Sentry avisó con el paso `de_quien`. Las que están así:

```sql
SELECT id, red, negocio_id, created_at
  FROM redes_privadas.llaves WHERE estado = 'activa' AND usuario_meta_id IS NULL;
```

Si la persona escribe con su código y se comprueba que una es suya, se anota y se repite la solicitud.
Con eso se desconecta, y ya sale como `encontrada`:

```sql
SELECT public.anotar_usuario_de_llave('<id de la llave>', usuario_meta_id)
  FROM redes_privadas.solicitudes_de_borrado WHERE codigo = '<código>';
SELECT public.pedir_borrado_de_meta(usuario_meta_id, now())
  FROM redes_privadas.solicitudes_de_borrado WHERE codigo = '<código>';
```

**Si se acabó a mano**, se termina la solicitud. Su página lo dice, y la base quita de quién era, también
de las llaves que se le tiraron:

```sql
UPDATE redes_privadas.solicitudes_de_borrado SET terminada_at = now(), usuario_meta_id = NULL
 WHERE codigo = '<código>';
```

## Si Sentry avisa «Alguien pidió en Meta que se borre lo suyo»

No es un fallo: es una solicitud que alguien tiene que terminar. Mientras siga abierta, la página que
Meta le dio a esa persona dice que falta borrar lo que se guardó. En Supabase, las abiertas:

```sql
SELECT codigo, encontrada, recibida_at, cortada_at
  FROM redes_privadas.solicitudes_de_borrado WHERE terminada_at IS NULL ORDER BY recibida_at;
```

**Con `encontrada`**, el acceso ya se quitó y sus cuentas quedaron desconectadas. Las que conectó:

```sql
SELECT DISTINCT c.id, c.plataforma, c.nombre_mostrado, c.conexion, l.retirada_por
  FROM redes_privadas.solicitudes_de_borrado s
  JOIN redes_privadas.llaves l USING (usuario_meta_id)
  JOIN public.canales_meta c ON c.id = l.canal_meta_id
 WHERE s.codigo = '<código>';
```

- `conexion` dice `desconectada`: se borra la cuenta, y con ella sus conversaciones y sus mensajes.
- La volvió a conectar alguien: solo lo que se guardó hasta `cortada_at`.
- Solo sale como `reemplazada`: ya la tenía otra persona, y se queda como está.
- Pudo conectar también un número de WhatsApp: se busca con la consulta de
  `docs/BANDEJA-WHATSAPP-2026-11-08.md`, antes de terminar la solicitud.

**Sin `encontrada`** no se quitó nada, porque ninguna llave dice ser de esa persona. Puede que no
terminara de conectar. O que su cuenta se guardara sin anotar de quién es, y esa sigue conectada: al
conectarla, Sentry avisó con el paso `de_quien`. Las que están así:

```sql
SELECT id, red, negocio_id, created_at
  FROM redes_privadas.llaves WHERE estado = 'activa' AND usuario_meta_id IS NULL;
```

Si la persona escribe con su código y se comprueba que una es suya, se anota y se repite la solicitud.
Con eso se desconecta, y ya sale como `encontrada`:

```sql
SELECT public.anotar_usuario_de_llave('<id de la llave>', usuario_meta_id)
  FROM redes_privadas.solicitudes_de_borrado WHERE codigo = '<código>';
SELECT public.pedir_borrado_de_meta(usuario_meta_id, now())
  FROM redes_privadas.solicitudes_de_borrado WHERE codigo = '<código>';
```

**Al acabar** se termina la solicitud. Su página lo dice, y la base quita de quién era, también de las
llaves que se le tiraron:

```sql
UPDATE redes_privadas.solicitudes_de_borrado SET terminada_at = now(), usuario_meta_id = NULL
 WHERE codigo = '<código>';
```

## Antes de abrirla a negocios de verdad

- El aviso de privacidad tiene que nombrar los datos que llegan de WhatsApp, Instagram y Messenger, y
  que se guardan 180 días. Va en el aviso nuevo que se está redactando.
- `/eliminar-cuenta` explica cómo borrar una cuenta de VICINO. Le falta decir qué hace quien no la
  tiene y solo escribió por Instagram o Messenger.
- La conversación de **una** persona la borra el negocio, no el equipo de VICINO: quien quiera que se borre
  la suya se lo pide a él.
- `/api/cron/whatsapp-latido`, que avisa si una cuenta deja de recibir, solo mira WhatsApp, y
  `/api/cron/redes-revision`, que comprueba que Meta siga mandando los mensajes, solo mira las cuentas
  que conectó cada tienda desde «Mis redes». Las que conecta el equipo no las revisa nadie todavía.
- Quien pide en Meta que se borre lo suyo pudo conectar también su WhatsApp. Ese número está en
  `canales_whatsapp` y no sale en una consulta que solo mire `canales_meta`: la que lo trae está en
  `docs/BANDEJA-WHATSAPP-2026-11-08.md`, en «Si alguien pide en Meta que se borre lo suyo».
- El paso 15 es también la prueba de algo que no se pudo confirmar sin Meta: que en Instagram el
  identificador del envío sea el mismo que trae su copia. Si no lo fuera, lo enviado desde VICINO
  saldría repetido.
