# Design — Chat multicuentas

> Escrito el 6-dic-2026 tras leer el código de `master` en `df021126`. Las
> referencias `archivo:línea` son de ese commit; el GATE 0 de `tasks.md` las
> vuelve a confirmar antes de tocar nada.

## El modelo en una frase

**Cada chat se lee y se contesta con la sesión de la cuenta dueña.** La cookie
sigue siendo solo de la cuenta activa, como desde octubre. Las demás cuentas
guardadas en el teléfono se usan con su propio token, a través de un cliente de
Supabase por cuenta. Sus tokens los renueva un solo dueño: el llavero.

    WebView / navegador
    ┌────────────────────────────────────────────────────────────────┐
    │ cookie sb-*-auth-token ──► cuenta ACTIVA (A): SSR, acciones de  │
    │                            servidor y cliente principal, igual  │
    │                            que hoy                              │
    │                                                                │
    │ bóveda vicino_cuentas_v1 ──► llavero ──► token vigente de B, C… │
    │                                 │                              │
    │                 cliente de B ◄──┘  (supabase-js, accessToken)  │
    │                    │   PostgREST, Storage y Realtime como B    │
    │                    └─► POST /api/chat/como (Bearer B)           │
    └────────────────────────────────────────────────────────────────┘
                                 │
                 Supabase: las mismas tablas, RLS y RPC de hoy

## Context

- **Hoy cada cuenta solo ve sus chats.**
  - `chats` y `messages` se autorizan con `auth.uid()`. Las políticas son
    `chats` SELECT, `block_aware_messages_select`
    (`20260912100000:136-150`) y el INSERT de `messages`
    (`20261023010000:48-53`).
  - Las RPC del chat son `SECURITY DEFINER` y leen `auth.uid()`.
  - El bucket privado `chat-media` exige la carpeta `<chat>/<auth.uid()>/`.
- **El teléfono ya guarda hasta 5 sesiones** (CUENTAS, en producción desde el
  14-oct).
  - La bóveda está en `localStorage` (`lib/cuentas/boveda.ts`, Zod al leer).
  - El cliente aislado (`lib/cuentas/sesion-aislada.ts`) prueba y revoca
    sesiones dormidas dentro de una cola `enSerie`, con un tope de 35 s.
  - El cambio de cuenta está en `lib/cuentas/cambio.ts`.
  - La rotación de refresh tokens está activa con 10 s de reuso. Usar un
    token gastado fuera de esa ventana revoca toda la familia ("Already
    Used").
- **El servidor solo conoce la cookie.**
  - Las acciones de `app/(marketplace)/chat/actions.ts` (764 líneas) y las
    rutas `/api/chat/read` y `/api/session/chats` sacan la identidad de
    `auth.getUser()` con la cookie.
  - No existe ningún camino que acepte un `Authorization: Bearer` de usuario.
  - El proxy (`proxy.ts`) no corre en `/api`.
- **Varias piezas ya reciben el cliente como parámetro y sirven tal cual:**
  - `getChatList(ctx)` (`lib/chat-list-data.ts:17-43`, en un módulo
    `server-only`).
  - `subirAdjuntos(supabase, …)` y `firmarAdjuntos` (`lib/chat/attachments.ts`).
  - `useFirmasAdjuntos(supabase, …)`.
  - `reconciliarChat` y `recuperarVentasChat` (`lib/realtime/reconciliar-chat.ts`).
  - `loadChatCatalog(supabase, …)` y `canalesGestionados(supabase)`.
- **Lo que hoy depende del cliente global del navegador:**
  - `chat-window.tsx` (1120 líneas) lo usa para Realtime (`chat:<id>`, en la
    línea 522), adjuntos y reconciliación.
- **El chat no tiene «Bloquear».** Bloquear vive en el perfil del otro
  (`perfil/profile-header.tsx:259`, con `useBlockUser`). Desde el chat, el
  avatar y el nombre del encabezado llevan a `/vendedor/<id>`
  (`chat-window.tsx:777`), y en el chat solo está «Reportar mensaje»
  (`chat-window.tsx:1024`).
- **`@supabase/supabase-js` 2.99.3** trae la opción `accessToken`.
  - Con ella, PostgREST, Storage y Functions piden el token en cada petición.
  - Realtime lo pide al conectar y en cada latido (25 s).
  - El espacio `auth` del cliente queda deshabilitado.
  - Comprobado en el código instalado:
    - `supabase-js/dist/index.cjs:108-111,379-395`.
    - `realtime-js/dist/main/RealtimeClient.js:128,398,721-744`.
- **Las pruebas del CI** viven en `.github/workflows/security.yml`.
  - Corre `type-check`, `test-s04b-server.ts` (acciones de servidor reales
    en una VM con dobles), `test-venta-chat-sql.ts` (PGlite) y varias suites
    de `node --test`.
  - **No** corre `lib/cuentas/*.test.ts` ni Playwright.

## Goals / Non-Goals

**Goals:**

- Con 2 o más cuentas en el teléfono, `/chat` junta los chats de todas. Cada
  fila dice a qué cuenta le escribieron.
- Leer, mandar texto y fotos, marcar leído y ocultar como la cuenta dueña, sin
  cambiar de cuenta.
- No leídos por cuenta: en los filtros, en la hoja «Cuentas» y en el globo de
  Chat, que suma todas.
- Mensajes en vivo de todas las cuentas mientras la app está visible.
- Cero cambios en SQL. La seguridad sigue siendo la RLS de hoy.
- Ningún cambio de comportamiento para quien tiene una sola cuenta o con el
  interruptor apagado.

**Non-Goals:**

- Las acciones de venta (elegir producto, iniciar, confirmar o cancelar una
  venta, responder una intención), reportar y bloquear desde el chat de otra
  cuenta. En esta fase piden cambiar de cuenta; van en la fase 1b. Bloquear
  entra aquí porque vive en el perfil del otro, que se abre como la cuenta
  activa (D10).
- Los avisos push de las cuentas no activas. Van en la fase 2, en el change
  `avisos-todas-las-cuentas`, con esbozo al final de este documento.
- Iniciar una conversación nueva como otra cuenta, desde un producto o un
  perfil.
- La bandeja omnicanal (b): Instagram, Messenger y el WhatsApp de una cuenta
  dormida. El de la cuenta activa ya sale en la misma lista (#98, #170 y D17).
- Los huecos de seguridad del chat que ya existían. Se listan en «Seguridad»
  como seguimiento aparte.
- Escritorio: la misma bandeja funciona a 1280 px. No hay diseño de dos
  columnas nuevo.

## Decisions

### D1. La forma: cada cuenta con su propia sesión (Pedro, 6-dic)

**Elegida:** cada lectura y escritura de un chat de B usa un token de B.

**Alternativas:**

- **Forma 2, plan B.** El servidor liga las cuentas del teléfono, y la cuenta
  activa lee y contesta por las otras con funciones `SECURITY DEFINER`.
  - Abre permisos nuevos justo en el chat.
  - Realtime no entregaría los cambios de B a la sesión de A sin tocar la RLS.
  - Storage exige `auth.uid()` en la ruta.
  - Un token robado abriría todas las cuentas ligadas.
  - Contradice D2 de CUENTAS.
- **Cambiar de cuenta en automático al abrir.** Descartada: (a) es contestar
  sin cambiar de cuenta.
- **Varias tiendas por cuenta.** Descartada: toca productos, chats y reseñas de
  todo el sistema.

### D2. Un cliente de Supabase por cuenta, con la opción `accessToken`

`clienteDeCuenta(userId)` (`lib/cuentas/cliente-de-cuenta.ts`) se crea así:

```ts
createClient(URL, ANON, { accessToken: () => llavero.token(userId) })
```

- Se memoriza por `userId`.
- `soltarClienteDeCuenta(userId)` cierra sus canales y lo olvida cuando la
  cuenta sale de la bóveda o pasa a ser la activa.

**Por qué no `setSession` en clientes aislados con su propio auth:**

- Un cliente con auth propio refresca por su cuenta. Eso daría dos dueños del
  mismo refresh token, y esa es la receta de "Already Used".
- Con `accessToken` el cliente no puede refrescar. El único que toca los tokens
  de B es el llavero.

**El callback nunca devuelve `null`.** supabase-js cae a la anon key si
recibe `null` (`index.cjs:108`). Por eso el callback lanza
`SesionDeCuentaNoDisponible` con el estado (`vencida`, `sin_red`, `activa`,
`fuera`, `en_cambio`), y una petición de B nunca sale como anónima.

### D3. El llavero renueva por demanda, sin temporizador

`llavero.token(userId)` (`lib/cuentas/llavero.ts`):

1. Lee la entrada. Si al access token le quedan más de 5 min (el mismo umbral
   que `UMBRAL_REFRESCO_MS` de `cambio.ts:81`), lo devuelve sin red ni
   candado.
2. Si le quedan 5 min o menos, hace un solo vuelo por pestaña (una promesa
   memorizada por `userId`). Toma el candado de la cuenta (D4) y, dentro:
   1. Si hay un cambio de cuenta en curso en cualquier pestaña, sale con
      `en_cambio` y reintenta después. La marca ya existe:
      `hayCambioEnCursoEnAlgunaPestana()` (`cambio-en-curso.ts:116`). El
      cambio la pone desde su primer paso (`cambio.ts:280`) y caduca sola a
      los 60 s (`VIGENCIA_CAMBIO_MS`).
   2. Pregunta al cliente principal de quién es la cookie (`getSession()`,
      que relee la cookie compartida entre pestañas). Si es de esta misma
      cuenta, sale con `activa` y no refresca nunca.
   3. Relee la entrada de la bóveda. Si otra pestaña ya la refrescó, la usa.
   4. Si sigue por vencer, llama a `refrescarSesion(tokens)`, una función
      nueva de `sesion-aislada.ts` (D5), y guarda con `actualizarTokens`. Esa
      función ya rechaza escribir si cambió el `session_id`
      (`boveda.ts:162-169`).
   5. Con un veredicto 4xx de `/token`, quita la cuenta y emite `vencida`.
      Con red, 5xx, 429 o tope, conserva la cuenta y emite `sin_red`, con
      reintento a los 30 s, 1, 2 y 5 min.
3. Si no pudo refrescar (`en_cambio` o `sin_red`) pero al access token aún le
   queda vida, lo devuelve: B sigue funcionando hasta que venza. Solo lanza
   si ya venció. Mientras corre la espera de un reintento no vuelve a llamar
   a la red: devuelve el token vigente o lanza `sin_red`.

**Por qué no hay temporizador ni líder entre pestañas.** Realtime llama al
callback en cada latido de 25 s, así que mientras haya canales abiertos el
llavero renueva unos 5 min antes del vencimiento sin un reloj propio. Con la
app en segundo plano, el WebView de Capacitor no corre temporizadores. Al
volver, la primera petición renueva. El candado por cuenta, junto con releer
dentro del candado, hace innecesario elegir un líder entre pestañas.

**`exp` sale del JWT:** `expDeJwt(token)` se agrega a `lib/cuentas/jwt.ts`, que
hoy solo tiene `sessionIdDeJwt`. **La bóveda no cambia de esquema.** El estado
del llavero vive en memoria, porque el Zod de la bóveda descarta campos
desconocidos (`boveda.ts:84-86`).

### D4. Un candado por cuenta, compartido con el cambio, quitar y salir

`conCandadoDeCuenta(userId, tarea)` (`lib/cuentas/candado.ts`):

```ts
navigator.locks.request(`vicino-cuenta:${userId}`, { mode: "exclusive" }, tarea)
```

**Lo toman:**

- El llavero, al refrescar.
- **El cambio de cuenta, del paso 3 al 6.** `cambiarACuenta` y `aplicarCuenta`
  toman el candado de B antes de `probarYGuardar` (`cambio.ts:194-209`),
  releen la entrada de B **dentro** del candado antes de probarla y lo sueltan
  cuando termina el `setSession(B)` del paso 6 o cuando el cambio falla.
- **Quitar cuenta** (`cuentas-guardadas-section.tsx:30-57`).
- **Salir de todas** (`cierre.ts:80-95`), por cada cuenta dormida que revoca,
  una a la vez.

**Orden de los candados.** Primero el de la cuenta y después el de auth-js
(el que toma el cliente principal en `getSession` y `setSession`), nunca al
revés, y nunca dos candados de cuenta a la vez. El espejo de tokens
(`espejo-de-tokens.tsx`) escucha `onAuthStateChange` y escribe solo la
entrada de la cuenta activa, que el llavero nunca toca, así que no pide
candado de cuenta. Si lo pidiera dentro de un aviso de auth-js, el orden
quedaría al revés.

**Sin `navigator.locks`** (iOS 15.0 a 15.3; el proyecto apunta a iOS 15.0 y
Android `minSdk` 24, cuyo WebView Chromium sí lo trae), se usa un mutex por
pestaña: un `Map` de promesas. Se reporta a Sentry como `warning` y sin
tokens. En la app de Capacitor solo hay una pestaña, así que el mutex basta.

**Por qué el cambio lo toma del paso 3 al 6.** Si el llavero rotara B entre
el paso 3 y el `setSession(B)` del paso 6, el cliente principal recibiría un
refresh token ya gastado. Al usarlo, pasada la ventana de 10 s, Supabase
revocaría la sesión de B. Con el candado y la relectura, el cambio siempre
prueba y aplica los tokens vigentes. La marca de cambio en curso (paso 2.1 de
D3) cubre lo mismo, pero caduca a los 60 s; el candado no. Después del
cambio, la cookie es de B y el llavero lo ve en el paso 2.2 de D3.

### D5. `refrescarSesion`: refresco forzado en el cliente aislado

- `probarSesion` usa `setSession`, y auth-js no refresca un access token que
  aún no vence.
- `refrescarSesion(tokens)` llama directo a `refreshSession({ refresh_token })`
  dentro de la misma cola `enSerie`, con el mismo tope de 35 s y el mismo
  `olvidar()` final.
- Devuelve `{ ok: true, sesion }` o `{ ok: false, clase: "credencial" | "red" }`,
  igual que `probarSesion`.
- **El tope de 35 s se queda a propósito.** Es mayor que los 30 s en que
  auth-js reintenta por dentro un `/token` caído por transporte, así que un
  abort nuestro nunca provoca un reenvío fuera de la ventana de reuso de 10 s
  (`sesion-aislada.ts:29-37`). Los fallos rápidos de red ya los reintenta
  auth-js dentro de esa ventana.
- **Los reintentos propios del llavero (D3)** solo reenvían el refresh token
  después de un fallo sin veredicto, y eso no empeora nada:
  - si aquella petición nunca llegó a GoTrue, el token sigue valiendo y el
    reintento salva a B;
  - si llegó y se perdió la respuesta, los tokens nuevos nunca llegaron al
    teléfono y la sesión de B ya no tiene arreglo; el 4xx del reintento solo
    lo hace visible con «venció».
- **La exposición es la que ya tiene la cuenta activa** con el refresco
  automático del cliente principal: más o menos un refresco por hora de uso
  por cuenta, y otro al volver de segundo plano si el token ya venció.

### D6. Lecturas directas con el cliente de la cuenta; escrituras por una ruta Bearer

- **Lecturas, en el navegador con `clienteDeCuenta(B)`:**
  - La lista.
  - Los no leídos.
  - El chat y sus 50 mensajes.
  - Los mensajes anteriores.
  - Las ventas para pintar.
  - El catálogo para pintar.
  - Las firmas de fotos.
  - Realtime.
  - También una escritura que hoy ya va directa: subir fotos.
  - RLS es la guarda, igual que hoy.
- **Escrituras con lógica de servidor, por `POST /api/chat/como`:**
  - `enviar`: saneo de HTML, 2000 caracteres, prefijo de adjuntos, métricas y
    `writeRateLimit`.
  - `leer`: `chatReadRateLimit` y la RPC `mark_messages_as_read`.
  - `ocultar`: `writeRateLimit`.
- **Alternativas descartadas:**
  - Todo directo desde el navegador. Se saltaría el saneo, el límite, el rate
    limit y las métricas, y las dos cuentas acabarían con reglas distintas.
  - El token como argumento de la acción de servidor. Viaja en el cuerpo, y
    la acción pasa por el proxy con la cookie de A: dos identidades en una
    petición.

### D7. Los núcleos se comparten; las envolturas ponen la identidad

- **Núcleos isomorfos** en `lib/chat/nucleos/`:
  - `enviarMensaje`.
  - `marcarLeido`.
  - `ocultarChat`.
  - `mensajesAnteriores`.
  - `contarNoLeidos`.
- **Firma de los núcleos:** `(ctx: { supabase, userId }, entrada) => Resultado`.
- **Lo que no llevan los núcleos:**
  - Imports de servidor.
  - Rate limit.
  - `revalidatePath`.
- **Movidos a módulos isomorfos**, porque ambas pantallas los necesitan:
  - La consulta de `getChatList` → `lib/chat/lista-core.ts`.
    `lib/chat-list-data.ts` queda `server-only` y la reexporta junto a
    `resolverSesion`.
  - La carga de `chat/[id]/page.tsx` → `lib/chat/cargar-chat.ts` (chat, ventas,
    50 mensajes, sonda de catálogo y consulta).
- **Las envolturas:**
  - **Acción de servidor (cuenta activa):** cookie, rate limit, núcleo y
    `revalidatePath`, igual que hoy. `test-s04b-server.ts` sigue en verde sin
    cambios en lo que comprueba.
  - **`/api/chat/como`:** primero verifica la identidad Bearer, luego aplica el
    rate limit con la misma llave (`write:<uid>`, `chat-read:<uid>`) y después
    llama al núcleo.
    - No llama a `revalidatePath` ni toca la cookie `vicino_data_revision`
      (`lib/revalidate-session.ts:19`), que es de la cuenta activa.

### D8. La ruta `POST /api/chat/como`

```
Authorization: Bearer <access token de B>
{ accion: "enviar", chatId, texto, adjuntos? }
{ accion: "leer", chatId }
{ accion: "ocultar", chatId }
→ 200 { ok: true, datos }        (la misma forma que devuelve la acción de hoy)
  400 { error: "datos" }         401 { error: "sesion" }   403 { error: "origen" }
  429 { error: "limite" }        503 { error: "auth" }
  422 { error: <texto> }         503 { error: "servicio" }
```

Los estados del código, además de los de arriba:

- **422 `{ error }`:** el texto no pasa la prevalidación (`route.ts`, antes de
  Auth) o el núcleo rechaza `enviar` u `ocultar`.
- **503 `{ error: "servicio" }`:** una excepción dentro de la ruta; llega a
  Sentry con etiquetas fijas y sin extra.
- **`leer`:** responde `{ ok }` con el estado que devuelve `marcarLeido`
  (200, 400, 404 o 503). Nunca da 422.
- **404 sin cuerpo:** con el interruptor apagado, la ruta no existe.

El lado del navegador ya maneja todos estos estados.

- **Identidad:** `lib/chat/identidad-bearer.ts`.
  - Exige `Authorization: Bearer <jwt>` y **nunca** lee cookies.
  - Verifica con `auth.getUser(jwt)` en un cliente sin estado. Eso rechaza
    tokens vencidos y de sesiones revocadas.
  - Arma el cliente con `global.headers.Authorization`.
- **Origen:** comprueba `Origin`, igual que `/api/chat/read`.
- **Cuerpo:** Zod con una unión discriminada por `accion`.
- **Llamada desde el cliente:** `fetch` con `credentials: "omit"`, para que la
  cookie de A no viaje junto al token de B.
- **Sentry:**
  - `sanearEvento` ya borra cuerpo, cookies y encabezados que coinciden con
    `authorization` (`lib/observability/saneo-ubicacion.ts:104`). Una prueba
    lo fija.
  - Nada de tokens ni `userId` en `extra`.
  - Con el interruptor encendido salen además los ids de lo que se lee y se
    escribe como la otra cuenta: los filtros, el cuerpo del mensaje y de
    `mark_messages_as_read`, y la dirección del chat y de sus fotos
    (`podriaUnirCuentas`, en `lib/observability/saneo-coordenadas.ts`). Apagado
    se quedan: sirven para diagnosticar y no unen nada.
  - El llavero avisa cada motivo una vez por racha de fallos, no en cada
    reintento.

### D9. El chat de otra cuenta vive en la misma URL `/chat/<id>`

- **Un toque en una fila de B:**
  - Guarda en `sessionStorage` la pista `vicino_chat_cuenta:<chatId> = B` y
    navega a `/chat/<chatId>`.
  - **La URL nunca lleva un id de cuenta.** Si lo llevara, quedaría en los
    registros de Vercel junto a la cookie de A, y el servidor sabría que A y B
    comparten teléfono.
- **En `chat/[id]/page.tsx`,** con el interruptor encendido, si la cuenta
  activa no es participante, en lugar de `notFound()` pinta
  `<ChatDeOtraCuenta chatId>` (cliente) sin consultar nada más.
  - **El cascarón usa la pista** si B sigue en la bóveda.
  - **Si no hay pista,** lee la fila de `chats` con el cliente de cada cuenta
    guardada; la RLS solo se la deja ver a quien participa.
  - **Si nadie participa,** muestra la misma pantalla de no encontrado de hoy.
    El cascarón es cliente y no llama a `notFound()` (la guía de Next 16 solo
    lo documenta en Server Components, funciones de servidor y Route
    Handlers): pinta el componente de `app/not-found.tsx`, que no usa hooks.
    El desvío va en `page.tsx:73` y `:77`.
  - **La forma de la respuesta no cambia según exista el chat o no,** así que
    no se filtra nada que hoy no se filtre. Lo que sí cambia con el
    interruptor encendido: cualquier id que A no puede leer, exista o no,
    responde 200 con el cascarón en lugar de 404.
- **Con el interruptor apagado,** `notFound()` queda igual que hoy.

### D10. `ChatWindow` recibe la cuenta por contexto

- **`CuentaDelChatProvider`** (`components/chat/cuenta-del-chat.tsx`) da:
  - `userId`.
  - `supabase`.
  - `esOtraCuenta`.
  - `nombre` y `foto`.
  - `acciones`.
- **Su valor por defecto es el comportamiento de hoy:** el cliente principal y
  las acciones de servidor.
- **Lo que cambia dentro de `chat-window.tsx`:** cada `createClient()` interno
  pasa a `useCuentaDelChat().supabase`, y cada acción importada pasa a
  `acciones.*`.
- **Para B:** `clienteDeCuenta(B)` y un adaptador que llama a
  `/api/chat/como`.
- **Mensajes de intención y de venta en el chat de B.** `useChatOperations`
  llama a `getChatOperations`, una acción de servidor con la cookie de A, y
  con `enabled = false` deja `«Consultando operación…»` para siempre
  (`chat-window.tsx:978-979`). Para B, el mensaje se pinta como lectura: su
  texto, sin tarjeta de operación y sin pedir operaciones al servidor.
  `getChatOperations` se suma a lo que no corre como B.
- **Acciones que piden cambiar de cuenta:**
  - `acciones.venta*`, `acciones.intencion*`, `acciones.producto*` y
    `acciones.reportar` devuelven `{ requiereCambio: true }` para B.
  - La interfaz abre la hoja «Cambia a <B> para hacer esto», que llama a
    `cambiarACuenta(B)` y vuelve al mismo chat.
- **El perfil del otro también pide cambiar.** En el chat de B, el avatar y
  el nombre del encabezado (`chat-window.tsx:777`) no llevan a
  `/vendedor/<id>`: abren la misma hoja. Ese perfil se abriría como la cuenta
  activa, y ahí «Bloquear» bloquearía como A mientras B sigue expuesta a
  quien quería bloquear. En el chat de A no cambia nada.

### D11. La bandeja une, ordena y deduplica en una función pura

`unirBandeja(listasPorCuenta, activa, cuentas, whatsappDeActiva)`

- Ordena por `updated_at`, de más nuevo a más viejo.
- Etiqueta cada fila con su cuenta.
- Usa la llave `<cuenta>:<chatId>`.
- Deduplica un chat entre dos cuentas del teléfono (D12).
- Suma los no leídos por cuenta y el total.
- Intercala las conversaciones de WhatsApp de la activa (D17).

Se prueba sin red.

### D12. Un chat entre dos cuentas del mismo teléfono sale una vez

Va con la cuenta activa si participa; si no, con la de `ultimoUso` más
reciente. Dos filas del mismo chat confundirían, y la URL única de D9 no puede
abrir el mismo chat como dos cuentas sin pista. Para hablar como el otro lado,
se cambia de cuenta.

### D13. Realtime: canales por cuenta solo con la app visible

- **Cada cuenta dormida** abre `chat-unread-buyer:<B>` y
  `chat-unread-seller:<B>` con su cliente, a través de
  `canalesGestionados(clienteDeCuenta(B))`. Ese controlador ya es uno por
  cliente (`canales-gestionados.ts:156-166`).
- **Nunca un canal anónimo.** Los canales de B se registran solo después de
  que `llavero.token(B)` respondió una vez, para que la suscripción lleve el
  token de B. Sin token no se abre ningún canal de B.
- **Un cambio** relee la lista y los no leídos de B, con 300 ms de rebote y
  `refrescoCoalescido`, que ya existe.
- **El chat abierto como B** usa `chat:<chatId>` en el cliente de B: un socket
  aparte, sin choque de nombres.
- **Segundo plano.** En la app nativa, cada controlador de una dormida se
  engancha a `iniciarPausaNativa(controller)`, igual que el de la cuenta
  activa; sin eso, el controlador nativo apaga su pausa a los 2 s
  (`canales-gestionados.ts:25-29`). En el navegador, un `visibilitychange`
  llama a `controller.confirmarEstado(visible)`, solo en los controladores de
  las dormidas. Al volver se recrean los canales (Realtime pide el token al
  conectar) y se releen la lista y los no leídos. Así se cubre que Realtime
  cierra un canal cuando vence su token y no lo vuelve a suscribir solo.
- **Con la app visible,** un canal de B que se cae se recupera igual que hoy
  los de la cuenta activa (`recuperacion-conexion.ts` y `reintentar`).
- **Costo:** hasta 4 sockets extra, solo mientras la app está visible.

### D14. No leídos y globo

- **`useNoLeidosCuentas()`** da el conteo de cada cuenta dormida con
  `contarNoLeidos(ctx)`, el núcleo de `getTotalUnreadChats`.
- **El globo de Chat** (`ChatUnreadProvider`) muestra activa + dormidas.
- **La hoja «Cuentas»** muestra el conteo de cada dormida (T-30).
- **La barra de pestañas nativa de iOS** copia el globo de Chat: busca
  `span[aria-label$="sin leer"]` dentro del enlace de Chat
  (`ios/App/App/CromoNativo.swift:891` y `bottom-nav.tsx:178`). Como el globo
  pasa a sumar todas las cuentas, la barra nativa también. Las etiquetas
  nuevas (filtros, filas, hoja) viven fuera de ese enlace y además dicen «no
  leídos», nunca «sin leer», para no depender del alcance de ese selector.
- **El número del ícono de la app** lo pone el `badge` de cada push, que
  `send-push` calcula para la cuenta que recibe el aviso. No cambia en esta
  fase; va con la fase 2.

### D15. Métricas: el chat de otra cuenta no se mide como visita de la activa

- **El problema:** las métricas de navegación y comportamiento (commit
  `51639e53`) registran visitas con la cuenta activa. Si A abre el chat de B
  y se mide como visita de A a `/chat/<chatId de B>`, las métricas ligarían A
  con B.
- **La regla:** el cascarón de otra cuenta no emite métricas de visita.
- **Las métricas de `enviar`** (`crear_contexto_consulta_metricas`) corren
  como B, dentro del núcleo, igual que hoy.
- **El GATE 0** confirma qué registran esas métricas en `/chat/[id]`.

### D16. Interruptor

- **`NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA = "1"`** enciende todo. Sin él no se
  crea ningún cliente por cuenta, el llavero no corre y `notFound()` queda
  igual.
- **Dónde va encendido:** en Preview de Vercel (lo configura Pedro en el
  panel).
- **En producción** se queda apagado hasta que Pedro lo pruebe. La APK carga
  la URL de producción, así que la prueba en la APK llega cuando se enciende
  en producción (paso 3 del orden de entrega, en «Migration Plan»).
- **Encenderlo y apagarlo** requiere un redeploy.

### D17. WhatsApp en la bandeja: solo el de la cuenta activa (21-dic)

Al fusionar `master`, `/chat` ya mezclaba los chats de VICINO con las
conversaciones de WhatsApp del negocio (#98 y #170, tras
`NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP`). La bandeja unificada las conserva: si
no, desaparecerían de `/chat` para quien tiene varias cuentas.

- **Qué entra.** Las conversaciones del número conectado de la cuenta activa
  son filas suyas: van por fecha entre los chats de todas las cuentas, salen
  bajo «Todas» y bajo su filtro, y suman a sus no leídos. La llave es
  `<cuenta>:wa:<id>`, para no chocar con un chat.
- **Cómo se ve.** Con su etiqueta «WhatsApp», la línea «Para <cuenta> ·
  <último mensaje>» y sin menú, porque estas conversaciones no se ocultan.
  `filaDeWhatsApp` arma la fila para la bandeja y para la lista de una cuenta.
- **Qué no entra.** Las de una cuenta dormida, ni en la lista ni en los
  contadores. El hilo `/chat/whatsapp/<id>` y sus acciones usan la sesión de la
  cookie, así que esa fila abriría un 404. Para verlas se cambia de cuenta,
  como hoy. Abrirlas como la otra cuenta pide su propio cascarón y su ruta
  Bearer (como D8 y D9), y va en (b).
- **A 375 px** la etiqueta, la hora y el globo dejan pocas letras para el
  nombre. Es la cabecera de #170 más el globo de la bandeja; queda para la
  revisión visual.

Decidida por recomendación el 21-dic; la revisan Pedro y Alejandro.

## Risks / Trade-offs

- **[Riesgo] Un refresh token se gasta dos veces → se revoca la familia y la
  cuenta sale del teléfono.**
  → Mitigación:
  - Candado por cuenta compartido (D4) y relectura dentro del candado.
  - El llavero nunca toca la activa y espera a un cambio en curso.
  - El cambio espera al llavero.
  - Pruebas de concurrencia con dobles de reloj, bóveda y auth.
- **[Riesgo] Una petición de B sale como anónima y la bandeja dice «sin
  chats».**
  → Mitigación: el callback lanza en lugar de devolver `null` (D2), y una
  prueba lo fija.
- **[Riesgo] Canales cerrados tras dormir la app más de una hora.**
  → Mitigación: se cierran al ocultarse y se recrean al volver (D13).
- **[Riesgo] Refactorizar `chat-window.tsx` y `actions.ts` rompe el chat de la
  cuenta activa, que es el camino de todos.**
  → Mitigación:
  - El valor por defecto del contexto es el comportamiento de hoy.
  - Los núcleos se extraen sin cambiar lógica.
  - `test-s04b-server.ts`, `test-frontend-*` y las suites del CI siguen en
    verde.
  - E2E de la cuenta activa antes y después.
  - El interruptor apagado no crea nada nuevo.
- **[Riesgo] Contestar o bloquear como la cuenta equivocada.**
  → Mitigación:
  - «Respondes como <cuenta>» en el encabezado y en la caja.
  - El autor lo pone el servidor a partir del token verificado, nunca el
    cliente.
  - En el chat de B, el perfil del otro no se abre como la cuenta activa: pide
    cambiar a B (D10).
- **[Riesgo] Tokens en registros.**
  → Mitigación:
  - Solo en el encabezado `Authorization`, que Sentry sanea.
  - Nunca en la URL ni en el cuerpo.
  - `credentials: "omit"`.
  - Una prueba del saneo.
- **[Riesgo] XSS se llevaría todos los tokens del teléfono.**
  → Mitigación: es la misma exposición que tiene la bóveda desde octubre. La
  CSP en bloqueo (T-34 de CUENTAS) sigue como seguimiento prioritario.
- **[Riesgo] Hasta 5 sockets de Realtime.**
  → Mitigación: solo con la app visible. Las cuentas multicuenta son pocas;
  hay que medir las conexiones en el panel de Supabase tras encender el
  interruptor.
- **[Trade-off] Lecturas con un token de una sesión ya revocada siguen
  funcionando hasta que vence el access token (≤ 1 h).**
  Es igual que hoy para cualquier sesión. Las escrituras por la ruta Bearer sí
  se cortan al instante (`getUser`).
- **[Trade-off] La infraestructura ve la misma IP para todas las cuentas del
  teléfono.**
  Ya pasa hoy con el cambio de cuenta. Lo que este change evita es **guardar**
  la relación: no hay tabla, no viaja en las URLs y las peticiones de B no
  llevan la cookie de A.

## Seguridad

- **Invariante.**
  - Toda lectura y escritura de un chat de X lleva un token emitido para X.
  - El servidor nunca toma un `userId` del cliente como identidad.
  - La pista de `sessionStorage` solo elige qué token usar en el teléfono y
    nunca viaja.
- **Sin escalada.** La ruta `/api/chat/como` no da nada que el mismo token no
  pudiera hacer ya contra PostgREST. Solo agrega las reglas de servidor (saneo
  y límites) que hoy tiene la acción.
- **Sin CSRF.**
  - La ruta no lee cookies.
  - Un sitio ajeno no puede poner el encabezado `Authorization` sin pasar
    CORS.
  - Además se comprueba `Origin`.
- **Límites.** Son los mismos buckets por usuario verificado, así que usar los
  dos caminos no duplica el límite.
- **Teléfono compartido.**
  - Cada fila y cada chat dicen de qué cuenta son.
  - «Salir de todas» y el correo de cada cuenta en la hoja ya existen.
- **Huecos que ya existían en el chat** (no los causa ni los empeora este
  change; se proponen como trabajo aparte, a confirmar contra producción):
  1. Un bloqueo no impide insertar mensajes en un chat existente. *(Cerrado por
     #124: el trigger `aa_guard_message_block_insert` responde PT404 entre
     cuentas bloqueadas.)*
  2. `authenticated` conserva el INSERT a nivel de tabla en `chats`. *(Cerrado
     por #124: `chats` solo da UPDATE por columna y los chats se crean por RPC.)*
  3. `messages` conserva sus privilegios por defecto. *(Cerrado por #124:
     `messages` solo da INSERT por columna, sin UPDATE ni DELETE.)*
  4. `chats.updated_at` no lo cubre la guarda.
  5. `send-push` falla abierto, muestra el texto completo en la pantalla
     bloqueada e ignora los bloqueos.

## Tabla de fallos

| Momento | Fallo | Qué ve la persona | Estado que queda |
|---|---|---|---|
| Bandeja, cargar B | 4xx al refrescar B | «La sesión de <B> venció. Vuelve a entrar.» | B fuera de la bóveda; A intacta |
| Bandeja, cargar B | Red, 5xx, 429 o tope | «No pudimos cargar los chats de <B>. Reintentando.» | B en la bóveda; reintento con espera creciente |
| Bandeja, cargar B | Error de PostgREST (no de auth) | El mismo aviso de reintento | Sentry `warning` sin tokens |
| Chat como B, enviar | 401 de `/api/chat/como` | Se deshace el mensaje optimista, igual que hoy con la cuenta activa; el texto escrito se pierde, salvo que el envío llevara fotos. El llavero la marca `vencida` y la quita de la bóveda, y el chat muestra «Esa cuenta ya no está en este teléfono.» | B fuera de la bóveda; conservar el texto escrito queda fuera de la fase 1 |
| Chat como B, enviar | 429 | El mismo aviso de límite que da hoy la acción | Nada cambió |
| Chat como B, enviar | Red | La misma falla optimista de hoy (se deshace el mensaje; el texto se pierde salvo con fotos) | Nada cambió |
| Chat como B, fotos | Falla la subida | El mismo aviso de hoy | Se borran las rutas subidas (`chat-window.tsx:373`) |
| Chat como B | B sale de la bóveda | «Esa cuenta ya no está en este teléfono.» | Cliente de B soltado |
| Cascarón | Ninguna cuenta guardada participa | La pantalla de no encontrado de hoy | Nada |
| Llavero | Cambio en curso | Nada | Usa el token vigente si aún vive; reintenta al terminar el cambio |
| Llavero | Sin red al refrescar, con el token aún vigente | Nada | Usa el token vigente; reintento a los 30 s, 1, 2 y 5 min |
| Llavero | Sin `navigator.locks` | Nada | Mutex por pestaña; Sentry `warning` |
| Realtime de B | Canal cerrado al vencer el token con la app dormida | Nada | Se recrea al volver a primer plano |
| Cambio a B | El llavero está refrescando B | Una espera de segundos dentro de la hoja | El cambio usa los tokens releídos |

## La interfaz a 375 px

**Bandeja, con 2 o más cuentas:**

    ┌───────────────────────────── 375 ┐
    │ Mensajes                         │
    │ (Todas 5) (Pedro 2) (Tacos 3) →  │  filtros, deslizan en horizontal
    ├──────────────────────────────────┤
    │ ◯A  Ana López           10:42  ③ │
    │   ↳T Para Tacos Lupe · ¿Sigue d… │
    ├──────────────────────────────────┤
    │ ◯J  Juan Pérez           ayer    │
    │   ↳P Para Pedro · Te paso la ub… │
    └──────────────────────────────────┘

- ◯A es el avatar del otro participante (48 px). ↳T es el mini avatar de la
  cuenta que recibe (20 px, con borde), encimado abajo a la derecha.
- Los filtros miden 36 px de alto y el área de toque 44 px. Son botones con
  `aria-pressed`, y el número es de no leídos de esa cuenta.
- La fila conserva la altura de hoy. La segunda línea empieza con «Para
  <cuenta> ·» y se trunca.
- Los `aria-label` de las filas terminan en «no leídos», nunca en «sin leer»
  (D14).

**Chat abierto como otra cuenta:**

    ┌───────────────────────────── 375 ┐
    │ ←  ◯A Ana López                  │
    │       Respondes como Tacos Lupe  │
    ├──────────────────────────────────┤
    │               … mensajes …       │
    ├──────────────────────────────────┤
    │ [📷] Escribe como Tacos Lupe…  ➤ │
    └──────────────────────────────────┘

- Una acción de venta, «Reportar» o tocar el avatar de Ana abre una hoja con el
  texto «Cambia a Tacos Lupe para hacer esto» y los botones [Cambiar a Tacos
  Lupe] y [Cancelar].
- La hoja «Cuentas» pone un globo con los no leídos junto a cada cuenta
  dormida.
- A 1280 px es la misma lista, más ancha. Se revisan los dos anchos antes del
  push, como pide `openspec/project.md`.
- Se usan los primitivos de shadcn que ya están en `components/ui/` (Avatar,
  Badge, Sheet).

## Migration Plan

- **Sin migraciones ni tipos nuevos.** El job `database-types` no corre en el
  PR.
- **Orden de entrega:**
  1. PR a `master` con el interruptor apagado en producción y encendido en
     Preview.
  2. Pedro prueba el preview en el navegador de su teléfono con 2 o 3 cuentas.
     Lo que toca a la base ya se ensayó en staging, sin dejar nada escrito:
     `scripts/staging/ensayar-bandeja-unificada.sql`. La renovación real de las
     sesiones solo se ve entrando de verdad con dos cuentas.
  3. Pedro enciende el interruptor en producción.
  4. Se prueba en la APK de Android y en iOS.
  5. Se observa Sentry 24 h.
- **Para volver atrás:** se apaga el interruptor y se redespliega. No hay datos
  que regresar.

## Mapa de archivos

**Nuevos** (`apps/web`):

- `lib/cuentas/candado.ts`, `llavero.ts` y `cliente-de-cuenta.ts`, cada uno
  con su `.test.ts`.
- `lib/chat/lista-core.ts`, `cargar-chat.ts`, `bandeja.ts`,
  `fila-de-whatsapp.ts`,
  `identidad-bearer.ts` y `nucleos/{enviar,marcar-leido,ocultar,anteriores,no-leidos}.ts`,
  con sus pruebas.
- `app/api/chat/como/route.ts`. Su prueba de servidor va en
  `scripts/test-chat-como-server.ts`, al estilo de `test-s04b-server.ts`.
- `components/chat/bandeja-unificada.tsx`, `filtros-cuentas.tsx`,
  `etiqueta-cuenta.tsx`, `cuenta-del-chat.tsx` y
  `hoja-cambiar-para-actuar.tsx`.
- `app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx`.
- `hooks/use-no-leidos-cuentas.ts`.
- `tests/bandeja-unificada.spec.ts` (Playwright, proyecto `mobile`, local).

**Modificados:**

- `lib/cuentas/jwt.ts`, para agregar `expDeJwt`.
- `lib/cuentas/sesion-aislada.ts`, para agregar `refrescarSesion`.
- `lib/cuentas/cambio.ts`, para el candado de B del paso 3 al 6 y la
  relectura.
- `lib/cuentas/cierre.ts` y `components/cuentas/cuentas-guardadas-section.tsx`,
  para el candado al revocar.
- `components/cuentas/hoja-cuentas.tsx`, para los no leídos.
- `lib/chat-list-data.ts`, que pasa a usar `lista-core`.
- `app/(marketplace)/chat/page.tsx`, para la bandeja.
- `app/(marketplace)/chat/[id]/page.tsx`, que usa `cargar-chat` y pinta el
  cascarón.
- `app/(marketplace)/chat/actions.ts`, cuyas acciones quedan como envolturas
  de los núcleos.
- `app/(marketplace)/chat/[id]/chat-window.tsx`, que toma la cuenta del
  contexto.
- `hooks/use-visible-chat-read.ts`, que manda `leer` por la ruta Bearer cuando
  es otra cuenta.
- `components/layout/chat-unread-provider.tsx` y
  `hooks/use-chat-unread-count.ts`, para el total del teléfono.
- `.github/workflows/security.yml`, para las pruebas nuevas y las de
  `lib/cuentas/`.

## Qué NO se toca

- SQL, RLS, grants, funciones, triggers y Storage.
- Las Edge Functions, `send-push` incluida.
- El registro de push. `fcm_token` sigue a la cuenta activa (D6 de CUENTAS)
  hasta la fase 2.
- El esquema de la bóveda.
- El proxy.
- `iniciarConversacion` y `getOrCreateChat`.
- Las RPC de venta.
- El aviso de privacidad. Este change no guarda ni manda datos nuevos al
  servidor.

## Esbozo de la fase 2 — `avisos-todas-las-cuentas` (T-33, change propio)

- **Tabla `dispositivos_push`:**
  - Columnas: `id`, `user_id → profiles` (`on delete cascade`), `token`,
    `plataforma` (`android` | `ios`), `session_id`, `creado_en` y
    `actualizado_en`.
  - `unique (user_id, token)`.
  - RLS para dueño solo (`user_id = auth.uid()`) y GRANT por columna, con el
    mismo patrón de `products_services` que exige `CLAUDE.md`.
- **Registro.** El teléfono registra su token FCM con el cliente de cada cuenta
  de la bóveda, y lo borra con ese mismo cliente antes de quitar la cuenta o
  salir de todas.
- **`send-push`:**
  - Manda a todos los tokens del receptor.
  - Agrega `cuenta` al `data`, como pista para el toque; la URL sigue siendo
    `/chat/<id>` y el cascarón de D9 resuelve la cuenta.
  - Salta las filas cuya sesión ya no existe (`session_id` contra
    `auth.sessions`, con una función solo para `service_role`).
  - Limpia tokens muertos por fila.
- **Lo que decide Pedro en esa fase:**
  - Si el aviso deja de mostrar el texto completo en la pantalla bloqueada
    (hueco 5).
  - El cambio del aviso de privacidad. Su cláusula de cambios pide 30 días
    naturales de anticipación (`components/legal/aviso-privacidad-cuerpo.tsx:377`).
- **Transición.** `profiles.fcm_token` se conserva mientras dura la transición
  y luego se retira.
- **CI de tipos:**
  - Esa migración no se aplica en producción antes del PR, así que no se
    suben tipos generados; se usan envolturas tipadas.
  - Antes de abrir ese PR hay que confirmar que `20261202120000` (métricas)
    está aplicada en producción. Si no, el job `database-types` sale en rojo
    en cualquier PR con migraciones.
- **Pruebas:**
  - PGlite con `SET LOCAL ROLE authenticated`: dueño sí, otra cuenta no,
    anónimo no y grants por columna.
  - Pruebas unitarias de `send-push`.

## Open Questions

- **¿Va antes la fase 1b o la fase 2?** La 1b son las acciones de venta como
  la otra cuenta; la 2, los avisos de todas las cuentas.
- **Ajustes de Auth en producción** (T-03 de CUENTAS, todavía pendiente):
  rotación activa, reuso de 10 s y sin límite de vida ni de inactividad. Si
  difieren, el llavero sigue siendo correcto, pero «venció» aparecería antes.
- **Para el E2E con dos cuentas hacen falta dos cuentas de prueba.** Las crea
  Pedro, y sus credenciales van en `.env.local`, nunca en el chat.

## Hallazgos de GATE 0 (6-dic-2026)

Leído en `df021126` (igual a `origin/master`; no hubo nada que rebasar). Cada
punto dice qué hace el código y qué decisión toca.

- **`chat/[id]/layout.tsx`** (todo el archivo, 13 líneas) solo envuelve en un
  `div`. No llama a `notFound()`. **Confirma D9.**
- **`chat/[id]/page.tsx:12`**, `generateMetadata()`: devuelve `{ title: "Chat" }`
  fijo, sin consultas ni `notFound()`. **Confirma D9.**
- **`chat/[id]/page.tsx:73` y `:77`:** son los dos únicos `notFound()` de la
  ruta. El 73 es el chat que la RLS no deja ver (`!chat`); el 77 es el chat
  visible donde A no es comprador ni vendedor. Antes ya corrieron `getUser()`
  (`:35`) y el `redirect("/login?next=/chat")` (`:37`). **Confirma D9;** el desvío al
  cascarón va en esos dos sitios.
- **Guía de Next 16** (`node_modules/next/dist/docs/01-app/03-api-reference/04-functions/not-found.md`):
  documenta `notFound()` solo en Server Components, funciones de servidor y
  Route Handlers, y avisa que se llama en la ruta de render. No lo documenta
  en Client Components. **Ajusta D9** (corregido arriba): el cascarón cliente
  no llama a `notFound()`; pinta el componente de `app/not-found.tsx`, que no
  tiene hooks.
- **Route Handlers** (`.../03-file-conventions/route.md`): reciben un
  `Request` estándar; el encabezado `Authorization` se lee con
  `request.headers.get`. Nada exige cookies. **Confirma D8.** Igual que
  `/api/chat/read` (`app/api/chat/read/route.ts:7`), el `Origin` se compara con
  `new URL(request.url).origin`.
- **`lib/cuentas/use-cuentas.ts:19-22`** (no `hooks/use-cuentas.ts`, el plan
  tenía la ruta mal): `useCuentas(): Cuenta[]` lee la bóveda con
  `useSyncExternalStore`, ordenada por `ultimoUso` descendente
  (`boveda.ts:88`). **Incluye la cuenta activa** si está guardada, y no la
  marca: quien llama la separa con `userId`. **Confirma D11 y D12** (la
  de `ultimoUso` más reciente es la activa o la última que lo fue).
- **`HojaCuentas`, nombre de la activa** (`components/cuentas/hoja-cuentas.tsx:63`):
  `cuentas.find(c => c.userId === userId)` con `userId` por prop (la cuenta del
  servidor, `header.tsx:139` → `account-menu-drawer.tsx:217`), y el texto sale de
  `nombreVisible` (`lib/cuentas/cambio.ts:85-87`: nombre, o `@usuario`, o
  correo). **Confirma D10 y D14** (tarea 14 puede reusar ambos).
- **`HojaCuentas`, navegación tras cambiar** (`hoja-cuentas.tsx:90-112`):
  `cambiarACuenta(cuenta, puertoCambioReal())`, `onNavegar()`,
  `router.refresh()` y 50 ms después `router.replace(DESTINO_TRAS_AGREGAR)`,
  que es `"/perfil"` (`agregando-cuenta.ts:25`). Hay que copiar el patrón con
  `/chat/<chatId>` como destino, no reusar la constante. **Confirma D10.**
- **`HojaCuentas` dentro de `ChatUnreadProvider`:** el `header.tsx:139` pinta
  `AccountMenuDrawer`; la hoja sale de `account-menu-drawer.tsx:217` con
  `createPortal(..., document.body)`. El `Header` va en `layout.tsx:234`,
  dentro de `ChatUnreadProvider` (`layout.tsx:195-264`). Un portal conserva el
  contexto de React, así que la hoja lo ve. **Confirma D14.**
- **`hooks/use-visible-chat-read.ts:27-30`:** `fetch("/api/chat/read")` con
  `credentials: "same-origin"` y solo `{ chatId }`; no recibe cliente ni
  cuenta. Para B hay que mandar `leer` por `/api/chat/como` con Bearer.
  **Confirma D6 y D8.**
- **`lib/realtime/recuperacion-conexion.ts:1-67`:** función pura, sin cliente;
  recibe `reconectar`, `recuperar`, `pendiente` y `disponible`. Sirve tal cual
  por cuenta. **Confirma D13.**
- **`iniciarPausaNativa`:** un solo llamador, `components/capacitor-init.tsx:56`,
  con `canalesGestionados(createClient())`, o sea solo el cliente principal.
  Las cuentas dormidas hay que engancharlas aparte. **Confirma D13.**
- **Métricas de `51639e53` en `/chat/[id]`:**
  - `NavigationMetrics` (`components/layout/navigation-metrics.tsx`) corre en
    el navegador, guarda muestras en memoria y solo con categorías fijas
    (`chat_detail`, `chat_list`…), tiempos y fuente; sin URL, ids ni cuenta
    (`lib/observability/navigation-metrics.ts:1-9,13-21`). No sale por la red.
  - `page.tsx` lee `?consultaProducto` y consulta el producto con el cliente
    de cookie, solo con `VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true"`. La
    fila de B navega sin esa query, así que el cascarón no la usa.
  - `chat-window.tsx` manda `inquiryProduct` y `replyMessageId` a
    `sendMessage`, y el botón «Responder a este mensaje» sale con
    `attributionCaptureEnabled()`.
  - Ninguna captura registra una visita de `/chat/<id>` con la cuenta activa.
  - **Confirma D15.** El cascarón no necesita apagar nada propio; el núcleo de
    `enviar` debe aceptar `inquiryProduct` y `replyMessageId` y usar el
    cliente de B para `crear_contexto_consulta_metricas`.
- **`sendMessage` y sus métricas** (`chat/actions.ts:293-371`): el cliente que
  inserta es el de cookie (`:306`); el mismo cliente llama
  `crear_contexto_consulta_metricas` (`:340`), con el flag
  `VICINO_BEHAVIOR_ATTRIBUTION_ENABLED`. El `rate` es `writeRateLimit` con
  `write:${user.id}` (`:313`). **Confirma D7 y D8.**
- **`sendMessage` cuando la RLS rechaza el insert** (hoy en `lib/chat/nucleos/enviar.ts:109-116`; la acción delega ahí): el
  INSERT falla con error de Postgres (no es una respuesta de cero filas) y
  devuelve `{ error: error.message }`, el texto crudo
  (`new row violates row-level security policy…`). Solo el `23514` se traduce
  a «El mensaje o sus fotos no son válidos». La tarea 8 fija en la prueba que
  el núcleo conserva esa forma. **Confirma D7.**
- **Mensajes de intención con `useChatOperations(…, enabled = false)`**
  (`hooks/use-chat-operations.ts:96-101,152-153`; `chat-window.tsx:176-179,
  975-979`): con `enabled = false` la lista queda vacía y `error` en `null`, y
  cada mensaje `purchase_intent` o `sale_proposed` pinta
  `<p role="status">Consultando operación…</p>` **para siempre**.
  `getChatOperations` es una acción de servidor con la cookie de A, así que
  para B no sirve. **Contradice D10** (no decía qué pintar). Corregido arriba:
  para B esos mensajes se pintan sin consultar operaciones.
- **Botones que mueven una venta:**
  - `chat-operation-card.tsx:79` «Confirmar venta», `:87` «Enviar propuesta»,
    `:90` confirmar y `:91` «Rechazar venta» / «Cancelar confirmación». Todos
    van por `onAction` → `useChatOperations.mutate`, que llama
    `respondPurchaseIntent`, `confirmSale` y `cancelSale`
    (`use-chat-operations.ts:3-4`). `:80` «Ajustar condiciones» solo abre el
    formulario.
  - `chat-sales-history-drawer.tsx:41-44` solo reusa `ChatOperationCard`; su
    «Cargar más» (`:45`) es lectura (`getChatOperations`).
  - `sale-confirmation-card.tsx` (33 líneas) tiene solo tipos; no tiene botones.
  - `chat-window.tsx`: el «Confirmar venta» del encabezado (`:804-812`), el
    selector de producto (`:862`, `:882`) y `SaleConfirmationForm` (`:845`).
  - **Confirma D10** (`acciones.venta*`, `acciones.intencion*` y
    `acciones.producto*`). Se suma `getChatOperations` a la lista de lecturas
    que no corren como B.
- **`navigator.locks` (D4):** `android/variables.gradle:2` tiene
  `minSdkVersion = 24`. iOS: `IPHONEOS_DEPLOYMENT_TARGET = 15.0` en las 4
  configuraciones de `ios/App/App.xcodeproj/project.pbxproj` (`:254,305,324,
  348`) y `platforms: [.iOS(.v15)]` en `CapApp-SPM/Package.swift:7`. **Confirma
  D4:** iOS 15.0 a 15.3 puede no traer `navigator.locks`, y el respaldo con
  `Map` de promesas hace falta.
- **`setAuth()` sin argumentos (premisa de D3):** que Realtime pida el token a
  la opción `accessToken` «al conectar y en cada latido» solo vale si se llama
  `realtime.setAuth()` **sin argumentos**. Con un token como argumento,
  Realtime lo fija como valor manual y deja de pedirlo, de modo que el canal
  cerraría al vencer ese token. Quien registre canales de otra cuenta tiene
  que llamar `setAuth()` a secas.
