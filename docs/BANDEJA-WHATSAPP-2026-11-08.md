# Bandeja de WhatsApp (fase 2 de INT-CRM-20261104)

> Estado al 8-nov-2026: rama `feat/bandeja-whatsapp-20261108` sobre `master` `4c8e56b`.
> PR #98. Codigo completo con pruebas y una revision adversarial aplicada (53 hallazgos
> sostenidos: 48 corregidos del todo y 5 en parte, ver abajo); build de produccion en
> verde en el preview de Vercel; **nada aplicado en produccion** (migracion pendiente de Pedro) y
> **sin app en Meta todavia** (la crea Pedro con la cuenta de administracion de VICINO; ver
> la lista de clics). La pantalla esta detras de una bandera de build y apagada.

## Que es (y que no es) en el piloto

Un negocio conecta su numero de WhatsApp Business (Cloud API de Meta) a VICINO. Lo que
sus clientes le escriben a ese numero aparece en `/seller/bandeja`, con contador de
no leidos, y el negocio responde desde ahi. La respuesta sale por la API de Meta como si
la mandara desde su WhatsApp. Los estados (enviado, entregado, leido) vuelven solos.

Lo que el piloto **no** hace, a proposito:

- No conecta Instagram, Messenger ni resenas de Google. Cada uno exige su propia
  aprobacion de Meta/Google y se evaluara con lo que el piloto ensene.
- No envia plantillas: fuera de la **ventana de 24 horas** de WhatsApp (desde el ultimo
  mensaje del cliente) no se puede responder. La pantalla lo dice antes de escribir.
- No descarga adjuntos: una foto o un audio aparece como `[Imagen]` o `[Audio]` (y su
  pie de foto, si trae). El negocio los ve en su telefono, como siempre.
- No edita ni elimina desde VICINO algo ya enviado: lo que el negocio borra aqui, en el telefono
  del cliente sigue. Si lo hace en su telefono, o el cliente en el suyo, aqui se ve.
- Un numero por negocio, y en el piloto lo conecta el equipo de VICINO desde
  `/admin/whatsapp`. El numero es el **de prueba que regala Meta**: solo escribe a
  hasta 5 numeros autorizados y no cobra. Para numeros reales hace falta la fase
  siguiente (Embedded Signup), ver al final. Mientras la bandera este encendida, los
  demas vendedores ven la pantalla con un aviso honesto de que es un piloto con un solo
  numero.

## Como funciona

```
Cliente escribe al numero del negocio
  └─ Meta → POST https://vicinomarket.com/api/webhooks/whatsapp
       (cuerpo JSON + cabecera X-Hub-Signature-256 = sha256=HMAC(cuerpo, App Secret))
       └─ route.ts: freno por IP (resumida), WHATSAPP_APP_SECRET obligatorio, tope 3 MB,
          FIRMA verificada aqui (lo forjado muere en Vercel), forma minima del JSON
            └─ rpc ingerir_webhook_whatsapp(firma, cuerpo CRUDO)   [llave anon, sin sesion]
                 1. recalcula el HMAC con el App Secret del Vault ('whatsapp_app_secret');
                    si no coincide → P0401 (la ruta lo reporta: los dos secretos divergen)
                 2. huella sha256 del cuerpo → eventos_webhook_whatsapp (idempotente)
                 3. por cada messages[]: busca el canal por phone_number_id (pausado o no),
                    upsert conversaciones_whatsapp (canal, cliente: wa_id, bsuid o los dos),
                    insert mensajes_whatsapp
                    (unico por wamid), no_leidos+1, ultimo_entrante_at = ventana de 24 h.
                    message_echoes[] (campo smb_message_echoes: lo que el negocio contesta en
                    su telefono) entra igual, como saliente, sin tocar la ventana. Si es de
                    mas de 15 s despues de lo ultimo que escribio el cliente, no_leidos queda
                    en 0; antes puede ser un saludo automatico, y no cuenta.
                    type edit / revoke cambian el mensaje de original_message_id
                 4. por cada statuses[]: avanza el estado del mensaje saliente (nunca
                    retrocede); si nadie tiene ese wamid, busca el envio pendiente por el id
                    que mandamos con el; si tampoco, lo guarda como huerfano
                 5. si el aviso no dejo nada (numero sin conectar, ruido) recorta el evento
                 Cada evento va por separado: el que no se conoce cuenta en ignorados y el que
                 la base no admite en fallidos (la ruta avisa a Sentry); los demas entran
            └─ 200 {ok, nuevos, ecos, editados, eliminados, estados, estados_sin_mensaje,
                    sin_canal, ignorados, fallidos, duplicado}

Negocio abre /seller/bandeja
  └─ SELECT conversaciones_whatsapp (RLS: negocio_id = auth.uid()) + realtime → router.refresh()
  └─ /seller/bandeja/[id]: los ULTIMOS 300 mensajes + <HiloWhatsApp>
       ├─ marcarLeidaWhatsApp → rpc marcar_leida_conversacion_whatsapp (+ palomitas azules via Graph)
       └─ responderWhatsApp(texto)
            1. rpc preparar_envio_whatsapp: dueno, canal activo, ventana de 24 h, 1-4096
               caracteres, ritmo por negocio → mensaje 'pendiente'
            2. Graph API: POST /{version}/{phone_number_id}/messages (token del servidor),
               con el id del mensaje en biz_opaque_callback_data
            3. rpc cerrar_envio_whatsapp: 'enviado' + wamid (y aplica el estado huerfano si
               Meta se adelanto), o 'fallido' + codigo de Meta. Si NO se pudo confirmar
               (sin red, tiempo agotado, 2xx sin id, 5xx por una falla de Meta) se queda
               'pendiente' y se avisa: no se invita a reenviar algo que quiza ya llego.
               Si llego, el primer estado que mande Meta lo confirma
```

## Donde esta cada cosa

| Pieza | Archivo |
| --- | --- |
| Migracion (5 tablas, RLS, 7 RPC, realtime, 4 purgas) | `supabase/migrations/20261217100000_bandeja_whatsapp.sql` |
| Arnes que la ejecuta en un Postgres embebido, con las que la cambian despues (185 comprobaciones) | `scripts/sql/arnes-bandeja-whatsapp/` |
| Pruebas de base de lo que vino despues | `scripts/test-whatsapp-sin-numero-sql.ts`, `scripts/test-whatsapp-telefono-sql.ts`, `scripts/test-borrar-avisos-de-whatsapp-sql.ts` |
| Webhook (GET verificacion, POST avisos) | `apps/web/app/api/webhooks/whatsapp/route.ts` |
| Revision diaria: avisa si Meta, o un numero, deja de mandar durante 24 h | `apps/web/app/api/cron/whatsapp-latido/route.ts` (Vercel Cron, `apps/web/vercel.json`) |
| Cliente de Graph (enviar texto, marcar leido; `server-only`) | `apps/web/lib/whatsapp/graph.ts` |
| Frases para la persona, etiquetas y constantes compartidas | `apps/web/lib/whatsapp/presentacion.ts` |
| Que quiere decir cada error de Meta | `apps/web/lib/redes/clasificar.ts`, tambien para Instagram y Messenger |
| Firma HMAC y comparacion en tiempo constante | `apps/web/lib/whatsapp/firma.ts` |
| Ventana de 24 h (calculo y etiquetas) | `apps/web/lib/whatsapp/ventana.ts` |
| Configuracion del servidor (token, version, verify token, app secret) | `apps/web/lib/whatsapp/config.ts` |
| Forma minima del webhook y del resumen (zod) | `apps/web/lib/whatsapp/webhook-schema.ts` |
| Bandera de build | `apps/web/lib/whatsapp/bandera.ts` (`NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP=1`) |
| Cliente Supabase sin sesion (llave anon) | `apps/web/lib/supabase/sin-sesion.ts` |
| Cubeta de freno por IP sin IP (HMAC con `VICINO_SAL_CUBETAS`) | `apps/web/lib/cubeta-ip.ts`; limitadores en `lib/rate-limit.ts` |
| Bandeja del vendedor | `apps/web/app/seller/bandeja/{page.tsx,[id]/page.tsx,hilo-whatsapp.tsx,refresco-bandeja.tsx,actions.ts}` |
| Admin: conectar, pausar/reactivar, desconectar | `apps/web/app/admin/whatsapp/{page.tsx,actions.ts,conectar-form.tsx}` |
| Menus | `components/layout/seller-sidebar.tsx`, `components/layout/admin-sidebar.tsx` |
| Tipos | `apps/web/types/database.types.ts` (editados a mano; regenerar tras aplicar la migracion) |
| Simular un aviso firmado contra la ruta | `scripts/whatsapp-simular-webhook.mjs` |
| Pruebas (61 casos nuevos) | `lib/whatsapp/*.test.ts`, `lib/cubeta-ip.test.ts`, `app/api/webhooks/whatsapp/route.test.ts`, `app/seller/bandeja/actions.test.ts`, `app/admin/whatsapp/actions.test.ts` |
| CI | job `unitarias` en `.github/workflows/security.yml` (`pnpm test` en apps/web) |

## Modelo de confianza y privacidad

- **La firma se verifica dos veces, a proposito.** Primero en la ruta, con
  `WHATSAPP_APP_SECRET` (obligatorio en Vercel): lo forjado muere ahi sin gastar un HMAC
  de hasta 3 MB ni una lectura del Vault. Despues en el RPC `ingerir_webhook_whatsapp`,
  con el App Secret del **Vault de Supabase** (`whatsapp_app_secret`): es la que manda,
  porque el RPC es ejecutable con la llave anon (publica) y cualquiera podria llamarlo sin
  pasar por la ruta. Si pasa la primera y falla la segunda (P0401), los dos secretos
  divergen: la ruta responde 401 y lo reporta a Sentry en el acto, porque si no Meta
  reintentaria 7 dias y luego descartaria los mensajes sin que nadie lo viera. Asi
  **el webhook no necesita la service_role key** (la tarea diaria si la usa).
- **Idempotencia**: huella sha256 del cuerpo (Meta reintenta hasta 7 dias lo que no ve con
  200) y unicidad por `wamid`. Un reintento responde 200 `duplicado: true` sin escribir.
- **Estados que se adelantan**: Meta puede mandar `sent`/`delivered` antes de que el
  servidor termine de registrar el envio. Cada estado trae el id del mensaje que mandamos
  con el envio, y el webhook lo confirma con el. Un estado sin ese id se guarda en
  `estados_huerfanos_whatsapp` y `cerrar_envio_whatsapp` lo aplica al cerrar.
- **Quien ve que**: conversaciones y mensajes, **solo el negocio dueno** (RLS por
  `negocio_id`, atado al canal con FK compuestas para que no pueda divergir). El admin ve
  que numero esta conectado a que negocio, no los mensajes. `eventos_webhook_whatsapp` y
  `estados_huerfanos_whatsapp` no los lee ningun rol de cliente.
- **Lo que se guarda del cliente**: su numero (`wa_id`) y, si Meta los da, el identificador
  que tiene con ese negocio (`bsuid`) y su nombre de usuario; el nombre de perfil que tiene en
  WhatsApp, el texto del mensaje (o el pie de una foto/video, el nombre de archivo de un
  documento, el nombre/direccion de una ubicacion compartida), el tipo, el momento y los
  estados. Del negocio: que usuario de VICINO respondio cada mensaje y quien conecto el
  numero. **No** se descargan adjuntos. El evento crudo de Meta se conserva 7 dias para
  depurar **solo si dejo algo en la bandeja**; el que no (numero sin conectar, ruido) se
  recorta a su resumen y a los `phone_number_id` que traia. Tambien se recorta el que trajo
  un mensaje que despues se edito, se elimino o se borro, y todos los de un numero al quitarlo
  o al darse de baja su tienda. Ese evento crudo incluye los
  campos `conversation`/`pricing` que Meta adjunta a los estados; no se usan para nada y se
  van con la purga.
- **Retencion**: eventos y estados huerfanos 7 dias; mensajes 180 dias; conversaciones 180
  dias sin actividad y ya sin mensajes (asi el numero, el nombre y el extracto del ultimo
  mensaje del cliente no quedan para siempre). Jobs de pg_cron
  `purgar-eventos-webhook-whatsapp` 04:41 UTC, `purgar-estados-huerfanos-whatsapp` 04:43,
  `purgar-mensajes-whatsapp` 04:47 y `purgar-conversaciones-whatsapp` 04:53. Se cambian en
  una migracion, sin tocar codigo. `limpiar-mis-redes`, de 3:00 a 3:55 en Puebla, es de las tres
  redes: quita las conversaciones que se vaciaron hace mas de 8 dias, los numeros que su tienda
  desconecto hace mas de 30 y lo de quien lo pidio en Meta. El que esta en pausa lo vacia igual,
  pero lo deja, sin su nombre.
- **Pausar** (solo el equipo, desde `/admin/whatsapp`): el negocio no puede responder y la
  bandeja se lo dice; lo que le escriban **se sigue guardando** (una pausa no puede costar
  mensajes: Meta no los volveria a mandar). La pausa dura hasta que el equipo la quita: aunque su
  tienda desconecte el numero y lo suyo ya se haya borrado, al volver a conectarlo sigue en pausa.
  Solo se pierde si el equipo quita el numero de `/admin/whatsapp`, y ahi lo dice, o si la tienda
  borra su cuenta de VICINO.
- **Desconectar** lo hace quien conecto el numero. El que conecto el equipo se desconecta en
  `/admin/whatsapp`, y se borra con sus conversaciones y mensajes. El que conecto su tienda lo
  desconecta solo ella, desde «Mis redes»: el numero y sus conversaciones se quedan hasta 30 dias
  (ver «Los números que conecta cada tienda»). Quitarlo es lo unico que permite
  conectar ese numero a otro negocio. Reasignar a mano no hace falta y, si alguien lo hiciera por
  SQL, las FK compuestas arrastran conversaciones y mensajes al nuevo negocio.
- **Frenos**: webhook 600/min por IP resumida (un HMAC con `VICINO_SAL_CUBETAS`; sin la
  sal, sha256 pelado); respuestas 30/min por usuario y 30/min por negocio en el RPC; Meta
  limita ademas a un mensaje cada ~6 s por cliente (error 131056, se traduce). El RPC del
  webhook lleva `statement_timeout = 8s`.
- **El token de Meta** de los numeros que conecta el equipo vive solo en Vercel
  (`WHATSAPP_ACCESS_TOKEN`), lo lee `lib/whatsapp/config.ts` (`server-only`) y nunca llega al
  navegador ni a la base. Solo necesita `whatsapp_business_messaging` (enviar y marcar leido).
  Cada numero que conecta su tienda tiene el suyo, cifrado en la base: solo lo abre el servidor
  (`lib/redes/cofre.ts`).
- **Lo que llega al navegador de un envio fallido** es solo el codigo (`error_codigo`),
  traducido por `mensajeParaUsuario`; el detalle crudo de Meta (ingles, `fbtrace`) se
  queda en la base y en Sentry.
- **Quien no ensena su numero** (escribe con nombre de usuario): Meta manda en su lugar un
  identificador, y la conversacion funciona con el. Ver «Cambio 23-dic-2026».

## Los números que conecta cada tienda

En «Mis redes» (`/vender/redes`), quien vende conecta el número que ya usa en la app WhatsApp
Business, y lo sigue usando en su teléfono. El código está desde el 24-dic-2026, **apagado** hasta
poner `META_LOGIN_CONFIG_WHATSAPP`; lo que hace falta antes está en `apps/web/.env.example`. Al
quitar esa variable nadie conecta otro, y los que ya están siguen funcionando.

- **Qué tiendas pueden** se decide en `/admin/redes`, con la clave de seguridad del panel. Si la bandeja de
  Instagram y Messenger está apagada, esa página enseña solo la lista. Lo demás, en
  `docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md`, en «Las cuentas que conecta cada tienda».
- **Son de su tienda.** `/admin/whatsapp` dice quién conectó cada número y cómo está. El equipo lo
  puede pausar; conectarlo y desconectarlo, solo ella.
- **El enlace para conectarlo** dura 15 minutos desde que se toca «Conectar», y en la ventana de Meta
  se van hasta cinco. La página cuenta lo que le queda y, con menos de seis, pide empezar de nuevo antes
  de abrirla.
- **Al desconectarlo**, sus conversaciones se quedan en Mensajes hasta 30 días y ya no se contestan desde
  VICINO. Después se borran, con el número. Se van antes si quien lo conectó pide en Meta que se borre lo
  suyo. Lo que llegue no se guarda. En el teléfono puede seguir conectado: se quita en la app WhatsApp
  Business, en Ajustes > Cuenta > Plataforma de negocio > Desconectar.
- **Si lo quita desde su teléfono**, o Meta corta la conexión porque dejó de abrir la app, Meta lo avisa
  por el campo `account_update` (paso 18). Se tira su llave: en Mensajes la tienda lee que su WhatsApp dejó
  de funcionar, y en «Mis redes», qué hacer. Un aviso repetido o atrasado no toca lo que se conectó
  después, y a los números que conectó el equipo no les hace nada.
- **Para conectar otro**, primero hay que quitar el que está, y ahí se borran sus conversaciones. Lo quita
  ella con «Quitar y borrar», en «Mis redes», menos si está en pausa. El que ya desconectó lo quita también
  el equipo, en `/admin/whatsapp`, si ella lo pide.
- **Su llave** se comprueba cada día (`/api/cron/redes-revision`). Si Meta ya no la acepta, la tienda
  lee que hay que volver a conectarlo. Si rechaza muchas el mismo día no se tira ninguna: cuántas son
  muchas está en `docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md`, en «Las cuentas que conecta cada tienda».
- **Si Meta dice que el número no está conectado con ella**, su llave se queda, porque al cambiar de
  teléfono puede volver solo. A Sentry llega el código `fuera_de_la_nube`, y la base guarda la primera y la
  última vez que lo dijo (`canales_whatsapp.fuera_de_la_nube_desde` y `fuera_de_la_nube_hasta`). Cuando lo
  repite otro día, la tienda lee que ya no está conectado y puede volver a conectarlo. Si vuelve solo, se
  quita en la siguiente revisión, o al tocar «Comprobar de nuevo».
- **Migración `20261231000600_redes_whatsapp_al_dia.sql`:** va después de `20261227000800` y de
  `20261228000000`. Con esta puesta, esas dos ya no se pueden repetir: se detienen solas y no cambian nada.
  La segunda ya se detenía desde `20261229000300`, y dice que «alguna tabla quedo sin RLS» aunque todas la
  tienen: es que hay más tablas de las que espera. Con la web da igual el orden. Para regresar, primero
  la `20261231001100`, si está puesta, y después esta (`docs/rollback/`). Prueba:
  `scripts/test-redes-whatsapp-al-dia-sql.ts`.

### Si alguien pide en Meta que se borre lo suyo

Sus cuentas quedan desconectadas, y la solicitud, abierta hasta que se borra lo que se guardó. Lo borra la
tarea `limpiar-mis-redes`, en la madrugada, también lo de su WhatsApp. Cómo se le da seguimiento, y qué hacer
si no se encontró nada suyo, está en `docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md`. Los números que conectó
esa persona, en Supabase:

```sql
SELECT DISTINCT c.id, c.numero_mostrado, c.conexion, l.retirada_por
  FROM redes_privadas.solicitudes_de_borrado s
  JOIN redes_privadas.llaves l USING (usuario_meta_id)
  JOIN public.canales_whatsapp c ON c.id = l.canal_whatsapp_id
 WHERE s.codigo = '<código>';
```

- Solo sale como `reemplazada`: ya lo tenía otra persona, y se queda.
- `conexion` dice `desconectada`: se borra el número, con sus conversaciones, sus mensajes y lo que traían los
  avisos de Meta que se guardaron de él. Quitarlo antes en `/admin/whatsapp` hace lo mismo.
- Alguien lo volvió a conectar: se borra nada más lo que se guardó hasta `cortada_at`, o hasta que lo conectó
  otra persona, si fue antes. También en sus avisos.

Se consulta mientras la solicitud siga abierta: al terminarla se pierde de quién era.

Lo de quien solo le escribió a una tienda lo borra ella, desde la app. Si nos lo piden a nosotros, el equipo lo
borra con una sola llamada, `redes_privadas.vaciar_conversacion`: los pasos, para las tres redes, están en
`docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md`.

## Lista de clics de Pedro (todo esto es humano: cuentas, terminos, documentos, tarjeta)

Orden recomendado. Nada de esto pasa por el chat: tokens y secretos se copian directo de
Meta a Vercel/Supabase. Fuentes: developers.facebook.com/documentation/business-messaging/
whatsapp (Get started, Webhooks, Access tokens), consultadas el 8-nov-2026.

**A. Cuenta y app en Meta for Developers (una vez)**

1. Con la cuenta de Facebook de administracion de VICINO, registrarse como desarrollador
   en developers.facebook.com (acepta Platform Terms y Developer Policies; codigo al
   telefono y al correo). Hace falta un **business portfolio** de VICINO en Meta Business
   Suite; si no existe, lo pide ahi mismo.
2. developers.facebook.com/apps → **Create app** → nombre (p. ej. "VICINO Marketplace"),
   correo de contacto, caso de uso **"Connect with customers through WhatsApp"**, elegir el
   business portfolio de VICINO → Create app.
3. En la app: **WhatsApp → API Setup**. Meta crea solos una cuenta de prueba y un **numero
   de prueba** (+1 555 ...). Anotar (se pegan despues en `/admin/whatsapp`):
   - **Phone number ID** (del numero de prueba, campo "From").
   - **WhatsApp Business Account ID** (tambien llamado Messaging account ID).
4. En API Setup, campo **To → Manage phone number list → Add phone number**: agregar tu
   celular. WhatsApp te manda un codigo; se confirma ahi. Son **hasta 5 numeros**; solo esos
   pueden recibir del numero de prueba.
5. **App settings → Basic → App Secret → Show**: es el secreto con el que Meta firma los
   webhooks. Se copia a **dos** sitios: el Vault (paso 10) y Vercel (paso 14), con el
   MISMO valor. Si alguna vez se filtra, en esa misma pantalla se reinicia y se actualiza en
   los dos (si solo se cambia uno, la ruta responde 401 y Sentry avisa).

**B. Token permanente (System User), para que VICINO pueda RESPONDER**

El token de "Generate access token" de API Setup caduca en horas; no sirve para el piloto.

6. business.facebook.com/latest/settings → **Users → System users → Add**: nombre
   `vicino-bandeja`, rol **Employee** (no hace falta Admin).
7. En ese system user → **Assign assets**: la **app** (control total / Manage app) y la
   **cuenta de WhatsApp** de prueba (control total).
8. **Generate token** → elegir la app → caducidad **Never** (si Meta lo ofrece; si no, la
   mas larga, y anotar la fecha) → permiso **`whatsapp_business_messaging`** (es el unico que
   usa el piloto; `whatsapp_business_management` se agregara cuando llegue Embedded Signup)
   → Generate. Copiarlo directo a Vercel (paso 13). Meta no lo vuelve a mostrar.

**C. Supabase (desde el clon principal, que tiene el `.env`)**

9. Aplicar la migracion y regenerar tipos:

   ```bash
   node scripts/apply-migration.mjs supabase/migrations/20261217100000_bandeja_whatsapp.sql --dry-run
   ```

   ```bash
   node scripts/apply-migration.mjs supabase/migrations/20261217100000_bandeja_whatsapp.sql
   ```

   ```bash
   node scripts/gen-types.mjs
   ```

10. Crear el secreto en el **Vault**: Supabase Dashboard → **SQL Editor** (no en el chat,
    no en un archivo del repo) y ejecutar, pegando el App Secret del paso 5:

    ```sql
    select vault.create_secret('<APP SECRET DE META>', 'whatsapp_app_secret', 'App Secret de Meta para verificar los webhooks de WhatsApp');
    ```

    Comprobar con `select name, created_at from vault.secrets where name = 'whatsapp_app_secret';`
    (debe haber UNA fila; si hay varias, el RPC usa la mas reciente).

**D. Vercel (Production y Preview) → Settings → Environment Variables**

11. `NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP` = `1` (enciende la pantalla y las entradas del menu).
12. `WHATSAPP_VERIFY_TOKEN` = una cadena larga de **solo letras y digitos** que tu inventes
    (un `+` o `/` se perderia en la URL). En PowerShell:
    `-join ((1..32) | % { '{0:x2}' -f (Get-Random -Maximum 256) })` da 64 caracteres hex.
    La misma se pega en Meta en el paso E.
13. `WHATSAPP_ACCESS_TOKEN` = el token del paso 8.
14. `WHATSAPP_APP_SECRET` = el App Secret del paso 5 (mismo valor que el Vault). **Es
    obligatorio**: sin el, el webhook responde 503.
15. Recomendado: `VICINO_SAL_CUBETAS` = otra cadena larga al azar (para que las cubetas de
    los frenos por IP no sean reversibles). Opcional: `WHATSAPP_GRAPH_VERSION` (vacio = v27.0).
16. **Redeploy** (las variables se hornean en el build). Comprobar
    `https://vicinomarket.com/api/webhooks/whatsapp` → debe responder 403 "Forbidden"
    (sin parametros de Meta); si responde 503, falta `WHATSAPP_VERIFY_TOKEN`.

**E. Webhook en Meta**

17. En la app: **WhatsApp → Configuration → Webhook → Edit**: Callback URL
    `https://vicinomarket.com/api/webhooks/whatsapp`, Verify token = el del paso 12 →
    **Verify and save**. Si Meta dice que no pudo verificar, revisar el paso 16.
18. En **Webhook fields**, suscribir **`messages`** (es el que trae mensajes entrantes y
    estados). El boton **Test** manda un aviso con un numero ficticio: en VICINO cuenta
    como `sin_canal` y responde 200. Es lo esperado. Para los numeros que conecta cada tienda
    hacen falta tambien **`smb_message_echoes`** y **`account_update`**.
19. Comprobar que la app esta suscrita a la cuenta de WhatsApp (el boton Test no lo prueba):
    en el Graph API Explorer o con `curl`,
    `GET https://graph.facebook.com/v27.0/<WABA_ID>/subscribed_apps` con el token del paso
    8 debe listar tu app. Si no la lista,
    `POST https://graph.facebook.com/v27.0/<WABA_ID>/subscribed_apps` con el mismo token
    (respuesta `{"success": true}`). Sin esto, los pasos 17-18 salen bien y el 21 no llega
    nunca.

**F. Conectar el numero en VICINO**

20. Entrar a `https://vicinomarket.com/admin/whatsapp` con la cuenta admin → formulario:
    usuario de VICINO del negocio de prueba (tu cuenta vendedora, con o sin @, da igual la
    caja), Phone number ID y WhatsApp Business Account ID del paso 3, numero mostrado
    `+1 555 ...` → Conectar.

**G. Probar de verdad**

21. Desde el celular autorizado del paso 4, escribir al numero de prueba. En segundos
    aparece en `/seller/bandeja` (si la pestana estaba abierta, sola; si no, al entrar). Si
    en un minuto no llega nada, revisar el paso 19 antes que el codigo.
22. Abrir la conversacion, responder. Debe llegar al celular; en la bandeja la palomita
    pasa de una a dos y a azul cuando lo lees en el telefono (si el cliente esta en linea
    WhatsApp puede mandar `read` directo y la segunda palomita se ve ya azul).
23. Esperar mas de 24 h sin escribir desde el celular e intentar responder: la pantalla lo
    impide y, si se fuerza, el RPC lo rechaza (55000). Escribir desde el celular reabre.

Si algo no cuadra: `scripts/whatsapp-simular-webhook.mjs` (abajo) manda un aviso firmado sin
pasar por Meta y aisla si el problema esta en Meta o en VICINO.

### Si Sentry avisa «WhatsApp rechazo la confirmacion de lectura (codigo)»

Meta no acepta el token o sus permisos: se arregla en Meta, no en el codigo. Los mensajes
siguen entrando (el webhook no usa el token), pero el cliente no ve las palomitas azules. Lo
mas probable es que **responder tambien falle**, porque usa el mismo token y el mismo
endpoint. En `detalle` viene lo que contesto Meta.

Si el aviso es «WhatsApp rechazo un envio (codigo)» puede ser cualquier otro numero: estan todos en
`docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md`, en «Qué quiere decir el número de un error de Meta».

| Codigo | Que significa segun Meta | Que hacer |
| --- | --- | --- |
| 3, 10, 200 a 299 (menos 230), 131005 | el token no tiene el permiso, o se lo quitaron | abrir el token en el [depurador de Meta](https://developers.facebook.com/tools/debug/accesstoken): tiene que listar `whatsapp_business_messaging`. Si falta, repetir el paso 8 con ese permiso marcado |
| 0, 102, 190 | el token caduco o se invalido | repetir el paso 8 con caducidad **Never** (el token de «API Setup» dura horas) |

Si ya no tienes el token a la mano no lo busques, porque Meta no lo vuelve a mostrar: genera
otro con el paso 8. Va solo al depurador de Meta y a Vercel, nunca a un chat ni al repo.

Despues, pasos 13 y 16: pegar el token en Vercel y **Redeploy**. Se comprueba abriendo una
conversacion en la bandeja y respondiendo desde ahi. Si el permiso esta y sigue fallando,
revisar en el paso 7 que el system user tenga asignada la cuenta de WhatsApp, y en el paso 20
que el Phone number ID sea el de esa cuenta.

### Si Sentry avisa que WhatsApp lleva 24 horas sin recibir nada

Lo revisa una tarea diaria de Vercel (09:30 en Puebla), asi que llega uno o dos dias despues
de lo ultimo que se recibio (tres si Vercel se salta una corrida). Solo avisa de lo que se
acaba de callar: lo que venia recibiendo y lleva entre uno y tres dias sin recibir nada. Un
numero que nunca ha recibido nada, o que lleva mas de tres dias asi, no avisa. Hay dos avisos:

| Aviso | Que significa |
| --- | --- |
| Error «Meta lleva 24 horas sin mandar nada» | ningun numero recibio nada, ni mensajes ni palomitas: lo mas probable es una caida. Con un solo numero conectado puede ser un dia sin clientes; con el de prueba de Meta sale despues de cada dia de pruebas |
| Advertencia «un numero activo lleva 24 horas sin recibir mensajes» | los demas si reciben: casi siempre es un negocio al que nadie le escribio ese dia. En `canal` viene el id del numero, nunca el telefono |

1. Escribirle a ese numero desde un celular (con el de prueba de Meta, uno de los autorizados
   en el paso 4). Si el aviso es el error, a cada numero activo. Si el mensaje sale en la
   bandeja, no hay falla. Hacerlo tambien al conectar o reactivar un numero: esta tarea no
   nota uno que nunca ha recibido nada.
2. Si no sale, mandar un aviso con `scripts/whatsapp-simular-webhook.mjs` (abajo). Si ese si
   entra, el problema esta en Meta: pasos 18 y 19. Si tampoco entra, esta en VICINO: la
   respuesta del script dice la causa.
3. Un numero que no se va a usar se pausa en `/admin/whatsapp`: los pausados no avisan. Los que
   su tienda desconecto, tampoco.

Cada caida abre su propio problema en Sentry y sale ahi unos dos dias seguidos. Despues no
se repite aunque siga caida: el problema abierto es lo que recuerda que falta arreglarla.
Las advertencias se juntan en un problema por numero: al revisarlo hay que marcarlo como
resuelto, o la siguiente de ese numero no avisa.

### Si Sentry avisa «la base no pudo guardar un evento» (codigo)

Lo demas del aviso entro; ese evento no, y Meta no lo repite. `codigo` es el SQLSTATE de la
base. El aviso se conserva 7 dias, para ver que traia y corregirlo:

```sql
SELECT recibido_at, resultado, cuerpo FROM public.eventos_webhook_whatsapp
 WHERE (resultado->>'fallidos')::int > 0 ORDER BY recibido_at DESC LIMIT 5;
```

## Como probar sin Meta

Con el App Secret en el entorno de la terminal (no en el repo):

```bash
node scripts/whatsapp-simular-webhook.mjs --url https://vicinomarket.com/api/webhooks/whatsapp
```

Esperado: `HTTP 200` con `"ok":true`, `"duplicado":false`, `"sin_canal":1` y las demas cuentas en 0.
Con `--phone-number-id <el conectado>` el mensaje aparece en la bandeja de ese negocio
(es un mensaje de prueba real para el). Con `--estado <wamid>:delivered` se simula un
estado de un mensaje enviado; con `--desde-telefono`, una respuesta desde el celular del negocio; y con
`--editar <wamid> --texto "como quedo"`, un mensaje editado (el id lo imprime el guion al mandarlo).

Respuestas y su causa: 401 firma invalida (el secreto del entorno no es el de Vercel; o, si
Sentry recibio "secretos distintos", Vercel y el Vault no coinciden), 503 falta
`WHATSAPP_APP_SECRET` o el secreto en el Vault (o `WHATSAPP_VERIFY_TOKEN` en el GET), 400
cuerpo invalido (va a Sentry: la ruta ya lo habia validado), 429 freno, 500 fallo de la
base (va a Sentry y Meta reintenta).

### Como se verifico el SQL antes de produccion

`scripts/db-probe.mjs` no acepta PL/pgSQL (rechaza la palabra END) y el `--dry-run` de
`apply-migration.mjs` solo imprime. Por eso existe `scripts/sql/arnes-bandeja-whatsapp/`:
ejecuta la migracion completa, y las que la cambian despues, en un **PostgreSQL embebido** (PGlite,
`@electric-sql/pglite` con pgcrypto, devDependency de la raiz; hasta el 16-dic-2026 era
`embedded-postgres`) imitando lo minimo de Supabase (roles
anon/authenticated, `auth.uid()`, `vault.decrypted_secrets`, `has_role`, `profiles`,
`user_roles`, `audit_log`, `cron.job`, publicacion realtime) y ejercita los RPC bajo roles reales. Hoy (27-dic-2026) son 185
comprobaciones en verde, y CI las corre en el job de pruebas unitarias: privilegios y RLS, firma valida/invalida/mal formada (P0401),
cuerpo no JSON, con U+0000 y con medio emoji, duplicados por cuerpo y por wamid, contactos que no son array,
timestamps del futuro, avisos fuera de orden, numero no conectado (evento recortado),
aislamiento entre dos negocios y el admin, preparar/cerrar envio, estados que no retroceden
y estados huerfanos (carrera con cerrar_envio), envios que se confirman por nuestro id, ventana de 24 h, ritmo, marcar leida,
pausa (solo admin; sigue recibiendo), desconectar un canal (cascada), FK compuestas, las
cuatro purgas y que borrar el perfil del negocio no deja nada de su bandeja.

```bash
pnpm install && node scripts/sql/arnes-bandeja-whatsapp/arnes.mjs
```

El bloque VERIFY de la migracion reproduce lo esencial contra produccion.

## Decisiones tomadas en esta rama (se pueden revertir)

- **D1** La firma de Meta se verifica en Postgres con el secreto del Vault; la ruta usa la
  llave anon. Alternativa descartada: service_role en Vercel (regla del repo) o un
  segundo secreto compartido ruta→RPC. Tras la revision, la misma firma se verifica ANTES
  en la ruta con `WHATSAPP_APP_SECRET` (obligatorio): el Vault sigue siendo el que manda,
  Vercel solo evita que lo forjado llegue a la base; si discrepan, 401 + Sentry.
- **D2** El token de Meta de los numeros que conecta el equipo es uno, del servidor, en Vercel, y
  solo con `whatsapp_business_messaging`. Cada numero que conecta su tienda (Embedded Signup)
  tiene el suyo, cifrado en la base con una clave que solo esta en el servidor.
- **D3** La ventana de 24 h se calcula con `ultimo_entrante_at` propio, no con
  `expiration_timestamp` de Meta (que desde Graph v24.0 ya no viene salvo en entradas
  gratuitas). Un timestamp del futuro se acota a ahora + 5 minutos.
- **D4** Un numero por negocio. Lo conecta el equipo o su tienda, y el que conecto una tienda el
  equipo no lo cambia. Reasignar un numero a otro negocio esta bloqueado en el RPC: quien lo
  conecto lo quita (borra en cascada) y se vuelve a conectar. Las FK compuestas (canal, negocio) y
  (conversacion, negocio) impiden que la RLS diverja.
- **D5** Los estados solo avanzan (pendiente < enviado < entregado < leido; fallido
  siempre). Si llega `read` sin `delivered`, se acepta el salto, como documenta Meta. Un
  estado que llega antes de que el envio tenga wamid lo confirma por el id que mandamos; sin
  ese id, se guarda huerfano y se aplica al cerrar.
- **D6** Texto hasta 4096 caracteres (limite de WhatsApp); se manda `to` con `+`, como
  recomienda Meta para que no anteponga la lada del negocio.
- **D7** Lo que no es texto se registra por tipo con su pie; un mensaje sin numero ni
  identificador del cliente se ignora. `edit` cambia el texto y `revoke` lo quita, tambien de
  los avisos guardados.
- **D8** Retencion 7 dias (eventos y estados huerfanos), 180 dias (mensajes) y 180 dias sin
  actividad y sin mensajes (conversaciones). El evento que no dejo nada se recorta en el acto.
- **D9** Version de Graph por defecto v27.0 (4-nov-2026), explicita en cada llamada y
  configurable por entorno.
- **D10** Pausar = no responder; sigue recibiendo. Solo el equipo pausa y reactiva (un control
  que el propio negocio pudiera deshacer no seria un control: por eso la pausa sigue aunque lo
  desconecte y se borre lo suyo). Desconecta quien conecto: el equipo o su tienda. El boton de
  pausa para el negocio es una decision aparte (T-53).
- **D11** Un envio que no se pudo confirmar (sin red, tiempo agotado, falla interna de Meta con
  un 5xx, 2xx sin id) se queda 'pendiente' y la pantalla dice que pudo haber llegado y que
  repetirlo puede duplicarlo; nunca se marca 'fallido' ni se invita a reenviar. Si llego, el
  primer estado de Meta lo confirma. No se promete la palomita: ese aviso puede no llegar.
- **D12** Al navegador solo viaja el codigo de un envio fallido, traducido por
  `mensajeParaUsuario`; el detalle crudo de Meta se queda en la base y en Sentry.
- **D13** Un fallo de firma es `P0401` (codigo propio) y no `42501`, para que un fallo de
  privilegios de verdad (perder el Vault) se vea como 500 en Sentry y no como "firmas malas".
- **D14** Las pruebas unitarias corren en CI (job `unitarias`); antes solo se corrian a mano.

## Revision adversarial (8-nov-2026)

Cinco revisores (seguridad, SQL, TypeScript/Next, privacidad y contrato, cobertura) y tres
jueces independientes por hallazgo (refutar, reproducir, impacto): **53 hallazgos
sostenidos, 1 refutado; 0 criticos** (por mayoria de jueces: 5 altos, 21 medios, 27
bajos). **48 quedaron corregidos del todo en esta rama y 5 en parte.**

Los de mas peso, corregidos: el hilo cargaba los 300 mensajes MAS VIEJOS; la hora de cada
mensaje producia un error de hidratacion; la burbuja de un envio fallido mostraba el
detalle crudo de Meta; la retencion no cubria `conversaciones_whatsapp`; un fallo del
Vault se veia como "firmas malas" sin Sentry; el usuario del negocio se buscaba
distinguiendo mayusculas; un estado de Meta que llegaba antes de cerrar el envio se
perdia; un tiempo de espera cerraba como 'fallido' un mensaje que quiza salio; la pausa
descartaba mensajes sin posibilidad de recuperarlos; el propio negocio podia deshacer una
pausa del admin; sin `WHATSAPP_APP_SECRET` en Vercel cualquier POST forjado costaba un
HMAC y una lectura del Vault; `negocio_id` podia divergir entre canal y conversaciones; el
evento crudo guardaba 7 dias mensajes de numeros sin conectar; el arnes SQL vivia fuera
del repo y las pruebas no corrian en CI. El resto (robustez, textos y documentacion),
tambien.

Los 5 que quedaron en parte (el 2, el 3 y el 4 se cerraron el 21-dic-2026; lo que falta esta en
Pendientes):

1. La llamada DIRECTA al RPC del webhook con la llave anon (sin pasar por la ruta) sigue
   siendo posible, como la de cualquier RPC publico del proyecto: lo forjado ya muere en la
   ruta y el RPC tiene `statement_timeout` de 8 s, pero a quien llame a PostgREST directo la
   base todavia le calcula un HMAC por peticion.
2. (Cerrado.) La cubeta del freno por IP del webhook y la de los clics de la fase 1
   (`lib/perfil/cubeta-clic.ts`) son el mismo HMAC con sal (`VICINO_SAL_CUBETAS`).
3. (Cerrado.) Se quito el refresco redundante tras responder, y marcar como leida solo llama al
   servidor, y revalida la lista, cuando hay mensajes sin leer.
4. (Cerrado.) Un cambio del secreto en un solo lado avisa en Sentry al instante, y 24 h sin
   recibir nada de Meta, en la revision diaria.
5. Hay prueba unitaria de las etiquetas del hilo, pero no E2E de Playwright de la bandeja:
   en la laptop no se corren navegadores (regla tras los pantallazos del 8-nov) y hace
   falta un entorno con la migracion aplicada.

## Pendientes y fase siguiente

Del piloto (Pedro / Alejandro):

- Pasos A-G de arriba; despues, revision visual de la bandeja (Alejandro) y probar en el
  Android con la app instalada (es WebView: deberia verse igual que en la web).
- Decidir si el negocio puede pausar su propio numero desde la bandeja (hoy solo el
  equipo; exigiria distinguir quien pauso).
- Metodo de pago en la cuenta de WhatsApp Business: no hace falta con el numero de
  prueba, si con numeros reales (Meta lo exige desde el 30-sep-2026; hay 1,000 mensajes
  de servicio gratis al mes por numero).
- E2E de Playwright de `/seller/bandeja` en un entorno con la migracion y la bandera encendida.

Siguiente fase, cuando el piloto lo justifique (todo investigado el 8-nov-2026):

- **Numeros reales de cada negocio con Embedded Signup** (el codigo ya esta, apagado: ver «Los
  números que conecta cada tienda»; faltan los tramites): VICINO como Tech Provider →
  Business Verification de VICINO + App Review con acceso avanzado a
  `whatsapp_business_messaging` y `whatsapp_business_management` (video + descripcion
  por permiso, ~24 h) + Facebook Login for Business (configuracion v5). El negocio hace
  clic, Meta devuelve `code` → se canjea por un token por cliente (BISU, sin caducidad) →
  `POST /<WABA_ID>/subscribed_apps` → registrar el numero con PIN. Limite inicial: 10
  negocios nuevos por 7 dias (200 con verificacion). Hay sandbox de 30 dias para probar.
- Plantillas aprobadas para responder fuera de las 24 h (tienen costo por mensaje).
- Adjuntos: descargar con el token desde Graph a un bucket privado.
- Instagram (Messaging API: acceso avanzado + App Review) y Messenger; resenas de Google
  (Business Profile API: formulario de acceso, perfil verificado).

## Cambio 18-dic-2026: WhatsApp dentro del chat principal

A pedido de Pedro, las conversaciones de WhatsApp ya no tienen una sección propia en el panel del vendedor:

- Salen en `/chat`, en la misma lista que los chats de VICINO, ordenadas por fecha y con una etiqueta verde de "WhatsApp".
- El hilo se abre en `/chat/whatsapp/[id]` (antes `/seller/bandeja/[id]`). Las rutas viejas redirigen a las nuevas.
- Se quitó la entrada "WhatsApp" del menú del vendedor.
- Los no leídos de WhatsApp cuentan en el mismo globo del chat.
- No hubo migración: la RLS y la publicación de Realtime de `conversaciones_whatsapp` ya cubrían la lectura.

## Cambio 21-dic-2026: avisos, mensajes anteriores y envíos sin confirmar

- **Aviso de 24 horas:** ver «Si Sentry avisa» arriba.
- **Mensajes anteriores:** el hilo muestra los últimos 300 y un enlace para ver los que siguen hacia atrás, con su día. Viéndolos no se responde ni se marca nada como leído.
- **Leído solo si se ve:** las palomitas azules salen cuando hay mensajes sin leer y la página está a la vista, también si el último mensaje del hilo es una respuesta del negocio. Con la pestaña oculta esperan a que la persona vuelva.
- **Globo del chat:** se actualiza solo con los mensajes de WhatsApp.
- **Al abrir el hilo** el último mensaje queda a la vista; antes el formulario lo tapaba.
- **Envío sin confirmar:** si se corta la red al enviar, o Meta contesta con una falla suya (5xx), el texto sigue en la caja y se dice que pudo haber llegado. Si fue la red y después la respuesta aparece con palomita en la conversación, el aviso y el texto se quitan solos. En la burbuja sale solo si pasan 30 segundos sin respuesta de Meta. Si falla el registro del envío, se intenta una vez más.
- **Migración `20261222003000_whatsapp_envio_y_cierre.sql`:** `preparar_envio_whatsapp` aplica la misma regla de cuenta que el chat y `cerrar_envio_whatsapp` toma el mismo candado que el webhook, para que un estado que llega durante el cierre no se pierda.

## Cambio 22-dic-2026: un envío «Sin confirmar» se confirma solo

- **Qué cambia:** cada respuesta lleva a Meta el id del mensaje en nuestra base (`biz_opaque_callback_data`). Meta [lo repite en cada estado](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status), y el webhook confirma con él un mensaje al que Meta no contestó a tiempo. En el hilo, el aviso y el texto que se quedó en la caja se quitan solos.
- **Texto roto:** un mensaje con medio emoji, o con dos nulos seguidos, entra sin esos caracteres. Antes se rechazaba el aviso entero.
- **Otro producto de Meta:** si alguien pega aquí la dirección del webhook de Instagram o Messenger, se contesta 200 como antes y ahora avisa a Sentry, porque esos mensajes se pierden.
- **Migración `20261223235500_whatsapp_estado_por_id_propio.sql`:** solo reemplaza `ingerir_webhook_whatsapp`. Da igual si entra antes o después del código; hacen falta los dos.
- **Cómo comprobarlo:** tras responder un mensaje, los estados guardados deben traer el id. Si sale 0, Meta no lo está repitiendo:

  ```sql
  SELECT count(*) FROM public.eventos_webhook_whatsapp WHERE cuerpo::text LIKE '%biz_opaque_callback_data%';
  ```

## Cambio 23-dic-2026: clientes que no enseñan su número

Quien usa un nombre de usuario de WhatsApp puede escribir sin enseñar su número. Meta manda en su lugar un identificador propio de cada negocio (BSUID, `US.1349…`) y, si lo hay, el nombre de usuario. Con el número a la vista llegan los dos.

- **Se guarda y se contesta:** la conversación tiene número, identificador o los dos, siempre al menos uno. Se contesta al número si lo hay y, si no, al identificador (`recipient` en lugar de `to`). Las 24 horas cuentan igual.
- **En pantalla:** su nombre y debajo `@usuario`, o «Sin número visible». El identificador nunca se enseña y no va a Sentry.
- **Una conversación por persona y número del negocio.** Si alguien que escribía sin número aparece con él, sigue en la misma. Si el orden de los avisos dejó dos, se juntan en la del número en cuanto Meta dice que son la misma persona: pasan los mensajes, lo que falta por leer y las fechas. La otra fila no se borra: queda vacía, `unida_a` dice cuál quedó y se va con la limpieza de 180 días. Quien la tenía abierta pasa a la que quedó; lo que estuviera escribiendo sin mandar no pasa.
- **Lo que no se junta:** dos conversaciones con identificadores distintos, aunque compartan número. Un número puede cambiar de dueño y juntar no tiene vuelta: el número pasa a quien lo usa ahora.
- **Si cambia de número o de identificador**, Meta lo avisa y su conversación sigue, con «Cambió de número.» o «Actualizó su cuenta de WhatsApp.» anotado. Eso no abre las 24 horas ni cuenta como mensaje sin leer.
- **Migración `20261227000700_whatsapp_sin_numero.sql`:** va **después** del código. El código nuevo funciona con la base de antes; el de antes no sabe enseñar ni contestar una conversación sin número. Para regresar, primero la base (`docs/rollback/`) y el código se queda.
- **Pruebas:** `scripts/test-whatsapp-sin-numero-sql.ts` y el arnés.

## Cambio 23-dic-2026: lo que se contesta desde el teléfono, lo editado y lo eliminado

Quien conserva la app WhatsApp Business en su teléfono contesta también desde ahí. Meta lo avisa aparte, y la conversación queda completa en los dos lados.

- **Lo contestado desde el teléfono** sale como propio, una sola vez: se reconoce por su id de WhatsApp, aunque el aviso se repita o VICINO también lo haya mandado. Dos respuestas con el mismo texto son dos mensajes. Un celular de México es la misma persona con el 1 o sin él (`521…` o `52…`). No abre las 24 horas, no deja nada sin leer y no cuenta para el límite de 30 respuestas por minuto.
- **Si el negocio escribe primero** desde su teléfono, la conversación aparece; desde VICINO se puede contestar cuando el cliente escriba, y el hilo lo dice.
- **Lo editado** cambia el texto y dice «Editado» junto a la hora. **Lo eliminado** deja «Se eliminó este mensaje». Vale para los dos lados, y cada quien cambia solo lo suyo. El texto anterior no se guarda en ningún lado, tampoco en los avisos.
- **El orden de llegada no importa:** si la edición llega antes que su mensaje, entra ella y cuenta como el mensaje; si llega antes que se eliminó, queda el hueco. Cuando llega el original, solo pone su hora.
- **Lo que no se conoce no estorba:** un campo nuevo de Meta se cuenta en `ignorados`, y un evento que la base no admite, en `fallidos` y avisa a Sentry con su código. Los demás del mismo aviso entran. Si la base se cae, Meta repite el aviso entero.
- **Migración `20261227000800_whatsapp_telefono_y_ediciones.sql`:** va después de `20261227000700`. Con el código da igual el orden: cada uno funciona sin el otro. Para regresar las dos, primero esta.
- **Para recibirlo**, la app de Meta tiene que estar suscrita al campo `smb_message_echoes`, junto a `messages` (paso de Pedro; este cambio no lo activa). Lo que edita o elimina el cliente llega por `messages`.
- **Pruebas:** `scripts/test-whatsapp-telefono-sql.ts` y el arnés.

## Cambio 24-dic-2026: borrar un mensaje o una conversación

- **Un mensaje:** el botón está junto a su burbuja. Queda «Se eliminó este mensaje», como cuando lo elimina el cliente. El que todavía se está enviando no se borra.
- **La conversación:** en el menú, junto al nombre. Se van sus mensajes y el nombre, y deja de salir en la lista.
- **Solo en VICINO:** en la app de la otra persona sigue. Lo que decía no se queda en ninguna tabla, tampoco en el aviso crudo de Meta.
- **No regresa:** Meta repite un aviso hasta 7 días. La fila vacía dura 8, solo con el número y la hora hasta la que se borró, y nada de antes vuelve a entrar. Lo que el cliente escriba después sí abre la conversación.
- **Lo contestado desde el teléfono** la deja leída, si fue más de 15 segundos después de lo último que escribió el cliente: así el siguiente mensaje vuelve a sonar. Lo de antes puede ser un mensaje de bienvenida o de ausencia: se ve, pero la conversación sigue sin leer (migración `20261231004500_redes_respuestas_automaticas.sql`).
- **Si quien lo pide es la persona que escribió**, la borra la tienda, o el equipo con una sola llamada: `SELECT redes_privadas.vaciar_conversacion('whatsapp', '<id>');`. Cómo se comprueba que es suya y de dónde sale el `id`, en `docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md`.
- **El número entero:** «Quitar y borrar», en «Mis redes», se lo lleva en ese momento con sus conversaciones. El que solo se desconecta se borra a los 30 días.
- **Los avisos guardados de un número** se vacían solos al quitarlo: lo quite su tienda, el equipo, la tarea de la madrugada o la baja de la cuenta. Los de otra tienda no se tocan. Si un aviso trae también el número de otra, se vacía entero, y lo que ella ya guardó sigue.
- **Migración `20261231001100_borrar_en_las_redes.sql`:** va después de `20261231000600`. Con la web da igual el orden: sin ella no salen las opciones de borrar. Pero `/eliminar-cuenta`, la página de cada solicitud y esta guía cuentan lo que pasa con ella puesta, así que conviene aplicarla antes. Con ella puesta, las anteriores que definen alguna de las once funciones que cambia ya no se pueden repetir. Para regresar, primero una web que no ofrezca borrar, y después la base (`docs/rollback/`).
- **Pruebas:** `scripts/test-borrar-en-las-redes-sql.ts` y `scripts/test-borrar-avisos-de-whatsapp-sql.ts`; el hilo en Chrome, `scripts/test-borrar-en-el-hilo-ui.mjs`.

## Para detenerla

- **Un negocio:** «Pausar» en `/admin/whatsapp`.
- **Todo**, en este orden:
  1. Que los teléfonos dejen de sonar: `ALTER TABLE public.conversaciones_whatsapp DISABLE TRIGGER push_on_unread_whatsapp_pgnet;`. Sin esto, cada mensaje nuevo sigue sonando y al tocarlo abre una página que ya no existe.
  2. Quitar `NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP` en Vercel y volver a desplegar.

Lo que llegue se sigue guardando. Para encenderla otra vez, al revés: la variable, el despliegue y `ENABLE TRIGGER`.
