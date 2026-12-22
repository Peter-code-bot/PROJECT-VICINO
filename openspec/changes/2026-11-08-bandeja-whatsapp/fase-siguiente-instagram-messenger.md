# Fase siguiente — Instagram y Messenger en la misma bandeja (solo diseño)

Estado: **propuesta, sin código**. Escrito el 16-dic-2026 sobre la bandeja de WhatsApp
(PR #98, migración `20261217100000_bandeja_whatsapp.sql`). Nada de esto se construye hasta
que la app de Meta tenga App Review aprobado (ver abajo). Los nombres de permisos, campos y
formatos de Meta cambian seguido: confirmarlos en la documentación oficial al implementar.

## Objetivo

Que los mensajes directos que un negocio recibe en su cuenta de Instagram profesional y en
su página de Facebook (Messenger) lleguen a la misma `/seller/bandeja`, junto a WhatsApp,
para que el negocio atienda a sus interesados desde VICINO. Mismo modelo: lo escribe un
webhook firmado por Meta; el negocio solo lee lo suyo (RLS) y responde por RPC.

## 1. Tablas: un canal con columna `plataforma`

Hoy las tablas son específicas de WhatsApp (`canales_whatsapp`, `conversaciones_whatsapp`,
`mensajes_whatsapp`, ...). Dos caminos:

- **A (recomendado): generalizar con una columna `plataforma`.** Una migración nueva
  renombra a `canales_mensajeria`, `conversaciones_mensajeria`, `mensajes_mensajeria`,
  `estados_huerfanos_mensajeria`, `eventos_webhook_meta`, y agrega
  `plataforma TEXT NOT NULL DEFAULT 'whatsapp' CHECK (plataforma IN ('whatsapp','instagram','messenger'))`
  en canales (y repetida en conversaciones para la RLS y el índice del panel, atada con la
  FK compuesta como hoy `negocio_id`). Deja vistas con los nombres viejos mientras haga
  falta, para no romper el código de WhatsApp en el mismo paso.
- **B: tablas paralelas** (`canales_instagram`, ...). Más simple de escribir, pero duplica
  RLS, purgas, RPC y pantallas. Se descarta.

Cambios de columnas con A:

| Hoy (WhatsApp) | General | Instagram | Messenger |
| --- | --- | --- | --- |
| `phone_number_id` | `id_cuenta_meta` | id de la cuenta de Instagram (IGSID del negocio) | id de la página (Page ID) |
| `waba_id` | `id_contenedor` | id de la página de Facebook vinculada | NULL |
| `wa_id` (cliente) | `id_cliente` | IGSID del cliente (no es teléfono) | PSID del cliente (no es teléfono) |
| `wamid` | `id_mensaje` | `mid` | `mid` |
| `numero_mostrado` | `nombre_mostrado` | `@usuario` del negocio | nombre de la página |

- UNIQUE pasa a `(plataforma, id_cuenta_meta)` y `(canal_id, id_cliente)`.
- Un negocio puede tener **un canal por plataforma** (hoy es uno en total):
  UNIQUE `(negocio_id, plataforma)`.
- `tipo` suma `story_mention`, `story_reply`, `share` (Instagram) y `postback` (Messenger).
- Los CHECK de formato (`^[1-9][0-9]{6,15}$` para el número) se vuelven condicionales por
  plataforma: los IGSID/PSID son numéricos pero sin la forma de un teléfono.
- Borrado de cuenta: igual que hoy, todo cuelga de `profiles` con `ON DELETE CASCADE`, y
  `delete_user_data` borra el perfil al final. No hace falta tocar esa función.
- Purgas: las mismas cuatro, sobre las tablas generales.

## 2. Webhooks y rutas

- Rutas nuevas, una por producto, para que cada una valide su propio `object`:
  - `POST/GET /api/webhooks/instagram` → `object = "instagram"`
  - `POST/GET /api/webhooks/messenger` → `object = "page"`
  (o una sola `/api/webhooks/meta` que despache por `object`; se prefiere separadas para
  aislar fallos y frenos de ritmo).
- Las tres usan **el mismo App Secret** si viven en la misma app de Meta: la firma
  `X-Hub-Signature-256` es igual. El RPC de ingesta se generaliza a
  `ingerir_webhook_meta(p_firma, p_cuerpo)` que lee `object` y llama a un ayudante por
  plataforma; el HMAC y la idempotencia por huella se quedan como están.
- Forma del aviso: Instagram y Messenger mandan `entry[].messaging[]` (no
  `changes[].value`): `sender.id`, `recipient.id`, `timestamp` en **milisegundos**,
  `message.mid`, `message.text`, `message.attachments[]`, `message.is_echo` (los ecos de lo
  que el negocio contestó desde la app de Instagram/Messenger: se guardan como salientes o
  se ignoran; decidir en el spec), `read`, `delivery` (solo Messenger) y `reactions`.
- El nombre del cliente **no viene en el aviso**: hay que pedirlo a Graph
  (`GET /{IGSID}?fields=name,username` o `/{PSID}?fields=first_name,last_name`) desde el
  servidor, en segundo plano, y guardarlo recortado; si falla, la bandeja muestra "Cliente
  de Instagram".
- Enviar: `POST /{id-de-la-página}/messages` (Messenger) o `POST /{ig-user-id}/messages`
  (Instagram) con el token de la página. Misma regla de **ventana de 24 h** que WhatsApp
  (fuera de ella solo con la etiqueta `HUMAN_AGENT`, que extiende a 7 días y requiere su
  propio permiso en App Review). `preparar_envio` / `cerrar_envio` se generalizan con la
  plataforma.

## 3. Tokens

- WhatsApp hoy usa un token de sistema en `WHATSAPP_ACCESS_TOKEN` (un número piloto).
- Instagram y Messenger necesitan un **Page Access Token por negocio** (cada negocio conecta
  su propia página/cuenta). No cabe en una variable de entorno: se obtiene con
  **Facebook Login for Business** (el negocio autoriza a VICINO) y se guarda cifrado en el
  Vault de Supabase (un secreto por canal, referenciado por id desde `canales_mensajeria`,
  nunca legible por `anon` ni `authenticated`). El servidor lo lee por un RPC
  `SECURITY DEFINER` que solo devuelve el token del canal del negocio con sesión.
- Para esto la regla del repo (sin service_role en Vercel) se mantiene: el RPC hace de
  frontera, como con el App Secret.
  > Nota del 22-dic-2026: «sin service_role en Vercel» ya no es regla del repo (la vigente
  > está en `openspec/project.md`, sección 2). Lo que propone este punto no cambia: el
  > token se lee por un RPC que hace de frontera.

## 4. Permisos de Meta que hacen falta

| Producto | Permisos | Nivel |
| --- | --- | --- |
| Messenger | `pages_messaging`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement` | Advanced Access |
| Instagram (API con inicio de sesión de Facebook) | `instagram_basic`, `instagram_manage_messages`, `pages_manage_metadata`, `pages_show_list` | Advanced Access |
| Opcional | `human_agent` (responder hasta 7 días) | Advanced Access |
| Embedded login | `business_management` (si se listan negocios) | Advanced Access |

Con **Standard Access** solo funciona con cuentas que tengan un rol en la app (desarrollador o
tester): sirve para el piloto interno, no para negocios reales.

## 5. App Review y requisitos

Para pasar a Advanced Access Meta pide:

1. **Business Verification** de la empresa dueña de la app (documentos legales de SORV o de
   la razón social de VICINO, dominio verificado).
2. **App Review** por permiso: descripción de uso, **video (screencast)** mostrando el flujo
   completo (el negocio conecta su página, recibe un DM en la bandeja de VICINO y responde),
   y una cuenta de prueba que el revisor pueda usar.
3. Política de privacidad pública que mencione los datos de Instagram/Messenger, y una URL
   o callback de **eliminación de datos** (Data Deletion Request) — VICINO ya borra la
   bandeja al borrar la cuenta; falta exponer el callback de Meta.
4. La app en modo **Live**, con el ícono, la categoría y el correo de contacto completos.
5. Para Instagram: la cuenta del negocio debe ser **profesional** (Business o Creator),
   vinculada a una página de Facebook, y con "Permitir acceso a mensajes" activado en la
   configuración de privacidad de Instagram.

Tiempos habituales: Business Verification de días a semanas; App Review de 1 a 2 semanas por
ronda, a menudo con un rechazo y reenvío.

## 6. Lo que tendría que hacer Pedro

1. Terminar primero el setup de WhatsApp (PR #98): app de Meta, token, webhook y el secreto
   `whatsapp_app_secret` en el Vault; aplicar la migración en producción y encender la
   bandera cuando esté probado.
2. Iniciar la **Business Verification** en el Business Manager de Meta con los documentos de
   la empresa (es lo más lento; puede ir en paralelo).
3. En la misma app de Meta: agregar los productos **Messenger** e **Instagram**, configurar
   sus webhooks (las rutas de la sección 2, con el mismo verify token o uno propio) y
   suscribir los campos `messages`, `messaging_postbacks`, `message_reads`,
   `message_reactions` (y `message_echoes` si se decide guardar ecos).
4. Publicar la página de eliminación de datos y actualizar el aviso de privacidad.
5. Con una página y una cuenta de Instagram propias en modo desarrollador, probar el piloto
   (Standard Access) y grabar el screencast.
6. Enviar App Review por cada permiso de la tabla 4.
7. Decidir: ¿guardar o ignorar los ecos? ¿pedir `human_agent`? ¿Instagram con inicio de
   sesión de Facebook o con "Instagram Login" (API más nueva, permisos
   `instagram_business_basic` / `instagram_business_manage_messages`, no requiere página)?
   Recomendación: Instagram Login si el negocio no tiene página; Facebook Login si ya la
   tiene, porque cubre Messenger con el mismo token.

## 7. Orden sugerido de implementación (cuando haya App Review)

1. Migración de generalización (A) con vistas de compatibilidad; arnés PGlite actualizado.
2. `ingerir_webhook_meta` + rutas `/api/webhooks/instagram` y `/messenger`, con sus pruebas
   y su línea en `COLUMNAS_REDACTADAS` (el cuerpo lleva mensajes de clientes).
3. Conexión de página por el negocio (Facebook Login for Business) y tokens en el Vault.
4. Bandeja: un ícono por plataforma en la lista y en el hilo; filtros por plataforma.
5. Envío con la ventana de 24 h por plataforma.
6. Bandera propia (`NEXT_PUBLIC_VICINO_BANDEJA_META` o una por plataforma), apagada por
   omisión, como la de WhatsApp.
