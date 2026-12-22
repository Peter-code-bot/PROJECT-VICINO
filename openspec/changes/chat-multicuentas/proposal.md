# Proposal — Chat multicuentas: una sola bandeja para todas las cuentas del teléfono

> Change `chat-multicuentas`, abierto el 6-dic-2026. El nombre no lleva la
> fecha delante porque la CLI de OpenSpec 1.5 exige que empiece con letra; la
> fecha queda en `.openspec.yaml` y el archivo se la pone al archivar.
>
> Forma de construir elegida por Pedro el 6-dic: **cada cuenta habla con su
> propia sesión** (forma 1). Ligar las cuentas en el servidor (forma 2) queda
> como plan B si la 1 no funciona.

## Why

Desde el 14-oct una persona puede tener hasta 5 cuentas de VICINO en el mismo
teléfono, por ejemplo la personal y la de su negocio, y cambiar entre ellas
(change `2026-10-13-cambio-de-cuenta`). El chat, en cambio, sigue siendo de una
cuenta a la vez. Para saber si a su tienda le escribieron, la persona tiene que
cambiar a esa cuenta, y mientras está en otra no ve esos mensajes. Un mensaje
de un comprador que nadie ve es una venta perdida.

Pedro lo anotó el 5-dic como pendiente («Chat multicuentas en una sola»). El
6-dic confirmó que son dos proyectos, en este orden: (a) todas las cuentas de
una persona en una sola bandeja, contestando como la cuenta correcta sin
cambiar de cuenta, y (b) una bandeja omnicanal con WhatsApp, Instagram y
Messenger. Este change es (a). La bandeja que construye es la misma a la que
(b) le sumará WhatsApp.

## What Changes

- **Bandeja unificada en `/chat`.** Cuando el teléfono tiene 2 o más cuentas,
  la lista junta los chats de todas, ordenados por actividad. Cada fila dice a
  qué cuenta le escribieron, y hay filtros por cuenta con sus no leídos. Con
  una sola cuenta, `/chat` se ve igual que hoy.
- **Contestar como la cuenta dueña, sin cambiar de cuenta.** El chat de una
  cuenta que no es la activa se abre en la misma ruta `/chat/<id>`. Se lee, se
  manda texto y fotos, se marca como leído y se oculta con la sesión de esa
  cuenta. La pantalla dice siempre «Respondes como <cuenta>». Las acciones de
  venta, reportar y abrir el perfil del otro (donde se bloquea) piden cambiar
  de cuenta en esta fase.
- **No leídos por cuenta** (T-30 de CUENTAS): en los filtros de la bandeja y en
  la hoja «Cuentas». El globo de la pestaña Chat suma todas las cuentas del
  teléfono.
- **Mensajes en vivo** para todas las cuentas del teléfono mientras la app
  está abierta.
- **Llavero de sesiones.** El teléfono mantiene vigente la sesión de cada
  cuenta guardada. Usa un candado por cuenta que también respetan el cambio de
  cuenta, quitar cuenta y salir de todas, para que nunca se gaste dos veces el
  mismo token.
- **Ruta nueva `POST /api/chat/como`.** Hace las escrituras que hoy hacen las
  acciones del servidor del chat (mandar, marcar leído, ocultar). Solo acepta
  el token de la cuenta en el encabezado `Authorization` y nunca usa la
  cookie. Comparte con las acciones de la cuenta activa el mismo núcleo de
  cada operación.
- **Sin SQL.** Ninguna tabla, política de RLS, grant, función ni trigger
  cambia. Cada lectura y escritura la autoriza la sesión de la cuenta dueña
  con las reglas de hoy.
- **Interruptor `NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA`.** Va apagado en
  producción hasta que Pedro lo pruebe en su teléfono. Apagado, todo se
  comporta como hoy.

Lo que sigue, cada cosa en su propio change:

- **Fase 1b:** las acciones de venta (elegir producto, iniciar, confirmar o
  cancelar una venta, responder una intención de compra), reportar y
  bloquear, también como la otra cuenta. Usan el mismo patrón que este
  change.
- **Fase 2, `avisos-todas-las-cuentas` (T-33):** avisos push de todas las
  cuentas del teléfono. Trae la tabla `dispositivos_push`, el cambio de
  `send-push` y el del aviso de privacidad. Es la única parte con migración;
  su esbozo está en `design.md`.
- **(b):** WhatsApp dentro de la misma bandeja, retomando el PR #98. Después,
  Instagram y Messenger. Desde el 21-dic, al fusionar `master`, las
  conversaciones de WhatsApp de la cuenta activa ya salen en ella (D17 de
  `design.md`); falta abrir y contestar las de otra cuenta sin cambiar.

## Capabilities

### New Capabilities

- `chat-multicuenta`: la bandeja unificada de las cuentas guardadas en el
  teléfono. Cubre leer y contestar como la cuenta dueña con su propia sesión,
  los no leídos por cuenta, los mensajes en vivo de todas las cuentas y la
  ruta `POST /api/chat/como`.

### Modified Capabilities

- `auth-session`: se agrega un requisito: **un solo escritor a la vez por
  cuenta guardada**. El llavero, el cambio de cuenta, quitar cuenta y salir de
  todas toman el mismo candado por cuenta y releen la bóveda dentro de él. El
  llavero nunca refresca la cuenta activa. Ningún requisito existente cambia.

## Impact

- **Código, todo en `apps/web`:**
  - `lib/cuentas/`: piezas nuevas (candado, llavero, cliente por cuenta) y
    ajustes a `jwt.ts`, `sesion-aislada.ts`, `cambio.ts` y `cierre.ts`.
  - `lib/chat/`: núcleos que hoy viven dentro de `chat/actions.ts`,
    `lib/chat-list-data.ts` y `chat/[id]/page.tsx`. Pasan a módulos que reciben
    el cliente de Supabase.
  - `app/(marketplace)/chat/`: la bandeja, el chat de otra cuenta y la
    inyección de la cuenta en `chat-window.tsx`.
  - `app/api/chat/como/route.ts`, nuevo.
  - La hoja «Cuentas» y el globo de no leídos.
- **CI:** `security.yml` suma las pruebas nuevas y las de `lib/cuentas/`, que
  hoy no corre. El job `database-types` no corre, porque no hay migraciones ni
  tipos nuevos.
- **Dependencias:** ninguna nueva. `@supabase/supabase-js` 2.99.3 ya trae la
  opción `accessToken`, y Realtime la usa al conectar y en cada latido.
- **Base de datos, Edge Functions y aviso de privacidad:** sin cambios en este
  change.
- **Riesgo principal:** `chat-window.tsx` (1120 líneas) y `chat/actions.ts`
  (764 líneas) se tocan para inyectar la cuenta. El chat de la cuenta activa
  no debe cambiar de comportamiento, y las pruebas actuales
  (`test-s04b-server.ts` y otras) siguen en verde.
