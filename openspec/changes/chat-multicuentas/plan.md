# Chat multicuentas — Plan de implementación

> **Para agentes:** ejecuta este plan tarea por tarea con
> `superpowers:subagent-driven-development` (recomendado) o
> `superpowers:executing-plans`. Los pasos usan casillas (`- [ ]`).

**Objetivo:** con 2 o más cuentas en el teléfono, `/chat` junta los chats de
todas, y cada chat se lee y se contesta como la cuenta dueña sin cambiar de
cuenta.

**Arquitectura:** cada cuenta dormida usa su propio cliente de supabase-js con
la opción `accessToken`. Sus tokens los renueva un solo dueño, el llavero,
bajo un candado por cuenta que también toman el cambio de cuenta, «Quitar» y
«Salir de todas». Las lecturas van directas con el cliente de la cuenta (la
RLS de hoy es la guarda). Las escrituras que llevan reglas de servidor van por
`POST /api/chat/como` con `Authorization: Bearer`. Todo queda detrás de
`NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA`.

**Stack:** Next.js 16 (App Router), React 19, TypeScript, supabase-js 2.99.3,
`@supabase/ssr`, Zod, `node:test` con tsx, esbuild para las pruebas de
servidor y Playwright para el E2E local.

**Spec:** `openspec/changes/chat-multicuentas/`: `design.md` (D1–D16),
`specs/chat-multicuenta/spec.md`, `specs/auth-session/spec.md` y `tasks.md`.
Este plan parte de ahí: quien ejecute lee la spec y el plan. Las tareas 1–18
cubren los grupos 1–6 de `tasks.md`; el grupo 7 es de Pedro (ver el final).

**Cómo correr las pruebas.** Las de `apps/web` se corren desde `apps/web` con
`node --import tsx --test <archivos>`. Las de `scripts/` se corren desde la
raíz con `pnpm exec tsx --test <archivo>`.

## Restricciones globales

- **Interruptor:** solo `NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA === "1"` enciende
  la función. Con cualquier otro valor todo queda como hoy: no se crea ningún
  cliente por cuenta y el llavero no corre.
- **Cero SQL:** ninguna migración, ni RLS, grant, función, trigger, Storage o
  Edge Function nuevos o cambiados.
- **Nunca anónimo:** ninguna petición de una cuenta dormida sale con la anon
  key sola. El callback `accessToken` lanza `SesionDeCuentaNoDisponible`; nunca
  devuelve `null` ni cadena vacía.
- **Tokens:** en HTTP viajan solo en `Authorization`. Nunca van en la URL, la
  query, el cuerpo, un log ni un `extra` de Sentry. El `fetch` a
  `/api/chat/como` usa `credentials: "omit"`. Realtime manda el token en su
  mensaje de unión, igual que hoy con la cuenta activa.
- **URL:** el chat vive en `/chat/<chatId>`, sin id de cuenta. La pista de
  cuenta es `sessionStorage["vicino_chat_cuenta:<chatId>"] = <userId>`.
- **Candado:** `vicino-cuenta:<userId>` en modo exclusivo. Primero se toma el
  candado de cuenta y después el de auth-js, nunca al revés, y nunca dos
  candados de cuenta a la vez. El espejo de tokens no lo toma. Dentro de un
  callback de `onAuthStateChange`, donde auth-js tiene su candado tomado, nunca
  se pide un token de cuenta ni se llama a `getSession()`.
- **Tiempos:**
  - Refresca con 5 min o menos de vida (`UMBRAL_REFRESCO_MS`).
  - Reintenta a los 30 s, 1, 2 y 5 min.
  - El tope de 35 s (`TOPE_AUTH_AISLADO_MS`) no se cambia.
- **Llavero:** nunca refresca la cuenta activa, ni mientras hay un cambio de
  cuenta en curso en cualquier pestaña.
- **Rate limit compartido con las acciones:**
  - `enviar` y `ocultar` usan `writeRateLimit` con la llave `write:<uid>`.
  - `leer` usa `chatReadRateLimit` con la llave `chat-read:<uid>`.
- **Bóveda:** no cambia de esquema (`vicino_cuentas_v1`, máximo 5 cuentas).
- **Textos exactos:**
  - «Respondes como <cuenta>»
  - «Escribe como <cuenta>…»
  - «Para <cuenta> · »
  - «Cambia a <cuenta> para hacer esto»
  - «La sesión de <cuenta> venció. Vuelve a entrar.»
  - «No pudimos cargar los chats de <cuenta>. Reintentando.»
  - «Esa cuenta ya no está en este teléfono.»
  - Toda etiqueta nueva de conteo termina en «no leídos», nunca en «sin leer».
- **Pantalla:**
  - Se revisa a 375×812 y a 1280×800 antes del PR.
  - Los filtros miden 36 px de alto con 44 px de área de toque.
  - Se usan los primitivos de `components/ui/` y `BottomSheet`.
- **Git:**
  - Commits convencionales en ASCII que terminan con
    `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - `git add` con archivos explícitos.
  - Nunca `git stash` sin etiqueta.
  - `pnpm build` antes de cada push.
- **Secretos:** nunca abrir `.env*` ni volcar el entorno. El E2E lee sus
  credenciales con dotenv, como hoy.
- **Producción en solo lectura:** los casos E2E que escriben (mandar, foto,
  ocultar) corren contra una base de prueba, o contra producción solo con el
  OK de Pedro.
- **Next 16:** antes de escribir la ruta o usar `notFound()` en el cliente, leer
  la guía en `apps/web/node_modules/next/dist/docs/`.
- **No se tocan:** el proxy, `iniciarConversacion`, `getOrCreateChat`, las RPC
  de venta, el registro de push y el aviso de privacidad.

## Foco de revisión

Cinco situaciones que la spec implica y que ninguna prueba por tarea cubriría
sola. Cada una tiene su prueba en la tarea dueña:

1. **Reloj del teléfono desfasado varios minutos.** PostgREST rechaza con 401
   un token que el llavero cree vigente. Se espera un refresco forzado y un
   solo reintento, no un bucle de errores. Pruebas en la tarea 10
   (`rechazado`) y en la tarea 13 (cargar lista).
2. **Volver de segundo plano tras más de una hora.** Los canales de B se
   recrean con un token nuevo y se releen la lista y los no leídos. Nadie se
   queda con «sin chats» falsos. Prueba en la tarea 12 (`alVolver`).
3. **Abrir `/chat/<id>` de B desde un aviso o un enlace, sin pista.** El
   cascarón encuentra la cuenta por sondeo. Prueba en la tarea 15.
4. **«Quitar B» o «Salir de todas» mientras la bandeja carga B.** No aparece un
   aviso falso de «venció» y no sale ninguna petición de B después. Pruebas en
   la tarea 13 (estado `fuera`) y, hoy, en `lib/chat/cargar-lista-de-cuenta.test.ts`
   («fuera sin aviso») y `lib/chat/ciclo-de-carga.test.ts` («vencida o fuera: ni
   reintento ni la recarga marcada»). La prueba de la tarea 6 (`soltarExcepto`) se
   quitó en b4a95428.
5. **Sin red al abrir la app.** Las filas de A se quedan y B dice
   «Reintentando». Pruebas en la tarea 11 (una cuenta sin lista) y en la
   tarea 13 (espera creciente).

## Archivos que agrega el plan

Este plan agrega estos archivos a los del «Mapa de archivos» de `design.md`
(todos en `apps/web`):

- **Nuevos en `lib/chat/`:**
  - `contexto.ts`
  - `fila-de-chat.ts`
  - `pista-de-cuenta.ts`
  - `cargar-lista-de-cuenta.ts`
  - `vivo-de-cuenta.ts`
  - `acciones-de-otra-cuenta.ts`
  - `textos-de-cuenta.ts`
  - `sondear-cuenta.ts`
  - `navegacion-del-chat.ts`
  - `bandeja-unificada.ts` (el interruptor)
- **Nuevas pruebas:**
  - `lib/cuentas/cambio-candado.test.ts`
  - `lib/observability/saneo-chat-como.test.ts`
- **Modificados:**
  - `lib/cuentas/puertos.ts`: aquí quedan los cables reales del candado, del
    llavero y de los clientes por cuenta.
  - `hooks/use-logout.ts`
  - `app/(marketplace)/chat/chat-list.tsx`
  - `app/(marketplace)/chat/chat-item-card.tsx`

---

### Tarea 1: GATE 0

**Archivos:** solo lectura. Se toca `design.md` (y este plan) solo si algo lo
contradice.

- [ ] **Paso 1.** `git fetch origin master` y `git rebase origin/master`.
  Después, `git diff --stat df021126 origin/master -- "apps/web/app/(marketplace)/chat" apps/web/lib/chat-list-data.ts apps/web/lib/cuentas apps/web/lib/realtime`.
  Si algo cambió, actualizar las referencias `archivo:línea` de `design.md` y
  de este plan.
- [ ] **Paso 2.** `pnpm install` desde la raíz. Esperado: sin errores, y existe
  `apps/web/node_modules/next/dist/docs/`.
- [ ] **Paso 3. Línea base.**
  - Desde `apps/web`:
    - `pnpm type-check`
    - `pnpm lint`
    - `node --import tsx --test "lib/cuentas/*.test.ts"`
    - `node --import tsx --test --test-concurrency=1 "lib/observability/*.test.ts"`
    - `node --import tsx --test lib/atribucion/actions.test.ts`
  - Desde la raíz:
    - `pnpm exec tsx --test scripts/test-s04b-server.ts scripts/test-navigation-critical.ts`
    - `scripts/test-s04a-browser.ts` y `scripts/test-s04b-browser.ts`, como
      indique su encabezado.

  Anotar en la nota compartida lo que ya falle o no corra en local. Aquí no se
  arregla.
- [ ] **Paso 4. Leer lo que el diseño da por hecho (1.3).** Anotar en
  `design.md` lo que lo contradiga:
  - `chat/[id]/layout.tsx` y, si existe, el `generateMetadata` de
    `chat/[id]/page.tsx`: nada ahí debe llamar a `notFound()` antes que la
    página.
  - `lib/cuentas/use-cuentas.ts`: qué devuelve y si incluye la cuenta activa.
  - De dónde saca `HojaCuentas` el nombre de la cuenta activa (la tarea 14 lo
    reutiliza) y cómo navega tras un cambio.
  - `hooks/use-visible-chat-read.ts`, `lib/realtime/recuperacion-conexion.ts`
    y quién llama hoy a `iniciarPausaNativa`.
  - Si `HojaCuentas` (`components/profile/account-menu-drawer.tsx:217`, que pinta `header.tsx:139`) queda dentro de
    `ChatUnreadProvider` (`app/(marketplace)/layout.tsx:195`).
  - Qué registran las métricas de `51639e53` en `/chat/[id]`, además de
    `data-navigation-kind="chat_detail"` (`chat-window.tsx:762`), y con qué
    cliente escribe `sendMessage` sus métricas.
  - Qué devuelve hoy `sendMessage` cuando la RLS rechaza el insert. La tarea 8
    lo fija en una prueba.
  - Cómo se pintan los mensajes de intención con `useChatOperations(…, enabled = false)`.
  - Qué botones de `chat-sales-history-drawer.tsx` y
    `sale-confirmation-card.tsx` mueven una venta.
  - En la guía de Next: `notFound()` en un Client Component y los Route
    Handlers.
- [ ] **Paso 5. `navigator.locks` (1.4).** Confirmar con `minSdkVersion` en
  `apps/web/android/variables.gradle` y con el deployment target de iOS en
  `apps/web/ios/App`. Anotar en D4.
- [ ] **Paso 6 (Pedro; no bloquea el código).**
  - 1.5: confirmar los ajustes de Auth en el panel de Supabase, en solo
    lectura.
  - 1.6: confirmar las cuentas de prueba:
    - `VICINO_TEST_EMAIL_2` y `VICINO_TEST_PASSWORD_2`, que ya usa
      `tests/cuentas.spec.ts`.
    - Una tercera, `VICINO_TEST_EMAIL_3` y `VICINO_TEST_PASSWORD_3`, con un
      chat con la segunda en el que la primera no participa.
  - Decir si el E2E puede escribir en la base de `.env.local`.
- [ ] **Paso 7.** Solo si cambió `design.md`:
  `git add openspec/changes/chat-multicuentas/design.md` y
  `git commit -m "docs(spec): chat multicuentas, referencias confirmadas en GATE 0"`.

### Tarea 2: `expDeJwt` y `refrescarSesion`

**Archivos:**

- Modificar: `apps/web/lib/cuentas/jwt.ts` y `apps/web/lib/cuentas/sesion-aislada.ts`.
- Pruebas: `apps/web/lib/cuentas/jwt.test.ts` y `apps/web/lib/cuentas/sesion-aislada.test.ts`.

**Interfaces que produce:**

```ts
export function expDeJwt(token: string): number | null; // claim `exp`, en segundos
export function refrescarSesion(tokens: Tokens, auth: AuthAislado = authAislado()): Promise<ResultadoProbar>;
```

- [ ] **Paso 1. Escribir las pruebas que fallan.** Usa el ayudante que ya arma
  tokens en `jwt.test.ts`, o uno igual.

```ts
test("expDeJwt lee exp de un token valido", () => assert.equal(expDeJwt(jwtCon({ exp: 1_800_000_000 })), 1_800_000_000));
test("expDeJwt sin exp o con exp no numerico da null", () => { assert.equal(expDeJwt(jwtCon({})), null); assert.equal(expDeJwt(jwtCon({ exp: "1" })), null); });
test("expDeJwt malformado da null", () => { for (const t of ["", "a.b", "a.%%%.c", "a.b.c.d"]) assert.equal(expDeJwt(t), null); });
test("refrescar llama solo a refreshSession con el refresh token", async () => { /* … */ assert.deepEqual(llamadas, ["refreshSession:refresh-viejo"]); });
test("refrescar: 4xx es credencial; red, 408, 429, 5xx y tope son red", async () => { /* AuthApiError 400 → "credencial"; AuthRetryableFetchError, AuthApiError 408/429/500 y un rechazo DOMException("VICINO_AUTH_TIMEOUT","TimeoutError") → "red" */ });
test("refrescar sin error y sin sesion es red", async () => { /* … */ assert.equal(r.ok === false && r.clase, "red"); });
test("refrescar va en la misma cola que probar", async () => { /* un refrescar detenido retrasa el setSession de un probar posterior */ });
```

- [ ] **Paso 2. Correr las pruebas.**
  `node --import tsx --test lib/cuentas/jwt.test.ts lib/cuentas/sesion-aislada.test.ts`.
  Esperado: FAIL (`expDeJwt` / `refrescarSesion` no existen).
- [ ] **Paso 3. Implementar.**
  - `expDeJwt` reutiliza la decodificación de `sessionIdDeJwt`, y solo acepta
    un `exp` numérico y finito.
  - `refrescarSesion` va dentro de `enSerie`, llama a
    `auth.refreshSession({ refresh_token })` (nunca a `setSession`), y hace
    `olvidar()` en el `finally`.
  - Una excepción se clasifica con `clasificarErrorAuth`. Una respuesta sin
    error y sin sesión es `{ ok: false, clase: "red" }`, porque una cuenta no se
    quita por una anomalía.
- [ ] **Paso 4. Correr de nuevo.** Esperado: PASS, y todo `lib/cuentas/*.test.ts`
  en verde.
- [ ] **Paso 5. Commit.**
  `git add apps/web/lib/cuentas/jwt.ts apps/web/lib/cuentas/jwt.test.ts apps/web/lib/cuentas/sesion-aislada.ts apps/web/lib/cuentas/sesion-aislada.test.ts`
  y `git commit -m "feat(cuentas): expDeJwt y refrescarSesion para el llavero"`.

### Tarea 3: Candado por cuenta

**Archivos:**

- Crear: `apps/web/lib/cuentas/candado.ts` y `candado.test.ts`.
- Modificar: `apps/web/lib/cuentas/puertos.ts`.

**Interfaces que produce:**

```ts
export type Candado = <T>(userId: string, tarea: () => Promise<T>) => Promise<T>;
export interface GestorDeCandados { request<T>(nombre: string, opciones: { mode: "exclusive" }, tarea: () => Promise<T>): Promise<T> }
export function nombreDeCandado(userId: string): string; // `vicino-cuenta:${userId}`
export function crearCandado(opciones: { locks: () => GestorDeCandados | null; avisarSinLocks: () => void }): Candado;
// puertos.ts
export const conCandadoDeCuenta: Candado;
```

- [ ] **Paso 1. Escribir las pruebas que fallan.**
  - `"dos tareas de la misma cuenta no se solapan"`: el registro queda
    `["A1:entra", "A1:sale", "A2:entra", "A2:sale"]`.
  - `"cuentas distintas no se esperan"`: B termina mientras A sigue detenida.
  - `"sin navigator.locks usa el mutex y avisa una sola vez"`: tras tres
    llamadas, `avisos === 1`.
  - `"si la tarea falla, el candado se suelta y el error llega a quien llama"`:
    `assert.rejects`, y después otra tarea entra.
  - `"con navigator.locks pide vicino-cuenta:<id> en modo exclusivo"`: el gestor
    falso registra `["vicino-cuenta:<id>", "exclusive"]`.
- [ ] **Paso 2. Correr.** `node --import tsx --test lib/cuentas/candado.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar.**
  - `locks()` se evalúa en cada llamada, así que es seguro en SSR.
  - El respaldo es un `Map<string, Promise<unknown>>` por pestaña, encadenado
    por cuenta.
  - En `puertos.ts`, `conCandadoDeCuenta` adapta `navigator.locks` (su callback
    recibe un `lock` que no se usa). `avisarSinLocks` reporta una vez por
    pestaña con
    `reportarCuentas("candado_sin_locks", new Error("navigator.locks no disponible"), "warning")`.
- [ ] **Paso 4. Correr.** Esperado: PASS.
- [ ] **Paso 5. Commit.**
  `git add apps/web/lib/cuentas/candado.ts apps/web/lib/cuentas/candado.test.ts apps/web/lib/cuentas/puertos.ts`
  y `git commit -m "feat(cuentas): candado por cuenta con navigator.locks y respaldo por pestana"`.

### Tarea 4: El llavero

**Archivos:**

- Crear: `apps/web/lib/cuentas/llavero.ts` y `llavero.test.ts`.
- Modificar: `apps/web/lib/cuentas/puertos.ts`.

**Interfaces:**

- Usa: `expDeJwt` y `refrescarSesion` (tarea 2), `Candado` (tarea 3),
  `UMBRAL_REFRESCO_MS` y `nombreVisible` (`cambio.ts`), y `Cuenta`
  (`boveda.ts`).
- Produce:

```ts
export type EstadoNoDisponible = "vencida" | "sin_red" | "activa" | "fuera" | "en_cambio";
export class SesionDeCuentaNoDisponible extends Error { readonly estado: EstadoNoDisponible; constructor(estado: EstadoNoDisponible) } // mensaje sin userId ni tokens
export const RETRASOS_REINTENTO_MS: readonly number[]; // [30_000, 60_000, 120_000, 300_000]
export const MARGEN_VIDA_MS = 10_000; // menos que esto ya cuenta como vencido
export interface PuertoLlavero {
  ahora(): number;
  leer(userId: string): Cuenta | null;                 // buscarCuenta
  guardarTokens(userId: string, tokens: Tokens): boolean; // actualizarTokens
  quitar(userId: string): void;                        // quitarCuenta
  cuentaActiva(): Promise<string | null>;              // getSession() del cliente principal, con tope; lanza si no se pudo saber
  cambioEnCurso(): boolean;                            // hayCambioEnCursoEnAlgunaPestana
  refrescar(tokens: Tokens): Promise<ResultadoProbar>; // refrescarSesion
  candado: Candado;
  reportar(paso: string, error: unknown, nivel?: "warning" | "error"): void;
}
export interface Llavero {
  token(userId: string, rechazado?: string): Promise<string>;
  suscribirVencidas(oyente: (cuenta: { userId: string; nombre: string }) => void): () => void;
}
export function crearLlavero(puerto: PuertoLlavero): Llavero;
// puertos.ts
export function llaveroDelTelefono(): Llavero; // uno por pestaña, con los puertos reales
```

**El algoritmo es el de D3**, con estas decisiones fijadas:

- **`rechazado`.** Si quien llama pasa el token que el servidor rechazó y la
  bóveda aún tiene ese mismo, se refresca aunque no esté por vencer. Si la
  bóveda ya tiene otro, se devuelve ese.
- **Si `cuentaActiva()` lanza,** cuenta como `sin_red`, con la misma espera.
- **Si `guardarTokens` devuelve `false`,** se reporta un `warning` y se lanza
  `fuera`. Los tokens nuevos no se usan.
- **Con `en_cambio` o `sin_red`:** se relee la bóveda y se devuelve su token si
  le quedan más de `MARGEN_VIDA_MS`. Si no, se lanza ese estado.
- **Con `activa`, `vencida` o `fuera`** se lanza siempre.
- **`en_cambio` no activa la espera:** la llamada siguiente vuelve a intentar.
- **Un éxito reinicia la espera.**

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan.** Usan reloj, bóveda, auth y
  candado falsos; el candado es el `crearCandado` real con `locks: () => null`.
  - `"token fresco: lo devuelve sin red ni candado"`: `refrescar` y `candado`
    se llaman 0 veces.
  - `"por vencer: refresca dentro del candado, guarda y devuelve el nuevo"`.
  - `"un solo vuelo por pestaña"`: dos `token(B)` simultáneos hacen una sola
    llamada a `refrescar` y devuelven el mismo token.
  - `"otra pestaña ya refrescó: relee dentro del candado y no refresca"`.
  - `"nunca refresca la cuenta activa y lanza activa"`.
  - `"no refresca con un cambio en curso"`: devuelve el token de la bóveda si
    vive, o lanza `en_cambio`; la llamada siguiente, ya sin cambio, refresca.
  - `"4xx: quita la cuenta, avisa vencida y lanza vencida"`: el oyente recibe
    `{ userId: B, nombre: "Tacos Lupe" }`.
  - `"red, 5xx, 429 y tope conservan la cuenta y esperan 30 s, 1, 2 y 5 min"`:
    no se llama a `refrescar` antes de cada plazo, sí después, y `quitar` nunca
    se llama.
  - `"sin poder refrescar devuelve el token si aún vive y lanza sin_red si ya
    venció"`.
  - `"si la entrada no existe lanza fuera"`.
  - `"si cuentaActiva falla no refresca y espera como sin_red"`.
  - `"rechazado: refresca aunque no venza; si la bóveda ya trae otro, lo usa"`.
  - `"guardarTokens falla: reporta, lanza fuera y no usa los tokens nuevos"`.
  - `"un éxito reinicia la espera"`.
- [ ] **Paso 2. Correr.** `node --import tsx --test lib/cuentas/llavero.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar `crearLlavero`.**
  - Vuelos: un `Map<string, Promise<…>>` por cuenta que se borra al
    terminar.
  - Espera: un `Map<string, { hasta: number; paso: number }>`.
  - Después, `llaveroDelTelefono()` en `puertos.ts` con:
    - `cuentaActiva`: `conTope(createClient().auth.getSession())`.
    - `cambioEnCurso`: `hayCambioEnCursoEnAlgunaPestana()`.
    - `leer`: `buscarCuenta`.
    - `guardarTokens`: `actualizarTokens`.
    - `quitar`: `quitarCuenta`.
    - `refrescar`: `refrescarSesion`.
    - `candado`: `conCandadoDeCuenta`.
    - `reportar`: `reportarCuentas`.
- [ ] **Paso 4. Correr.** Esperado: PASS.
- [ ] **Paso 5. Commit.**
  `git add apps/web/lib/cuentas/llavero.ts apps/web/lib/cuentas/llavero.test.ts apps/web/lib/cuentas/puertos.ts`
  y `git commit -m "feat(cuentas): llavero que renueva los tokens de las cuentas dormidas"`.

### Tarea 5: El cambio, «Quitar» y «Salir de todas» toman el candado

**Archivos:**

- Modificar:
  - `apps/web/lib/cuentas/cambio.ts`: `PuertoCambio`, `aplicarCuenta` y los
    pasos 3 a 6 de `ejecutarCambio`.
  - `apps/web/lib/cuentas/puertos.ts`.
  - `apps/web/lib/cuentas/cambio.test.ts`: solo el doble del puerto.
  - `apps/web/hooks/use-logout.ts:61-65`.
  - `apps/web/components/cuentas/cuentas-guardadas-section.tsx:38-42`.
- Crear: `apps/web/lib/cuentas/cambio-candado.test.ts`.

**Interfaces:**

- Usa: `Candado` y `crearCandado` (tarea 3), y `crearLlavero` (tarea 4).
- Produce: `PuertoCambio.candado: Candado`, que es obligatorio. `puertoCambioReal()`
  lo cablea con `conCandadoDeCuenta`.

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan** (`cambio-candado.test.ts`).
  - `"el cambio toma el candado de B antes de probar y lo suelta tras el paso
    6"`: el registro queda
    `["candado:B:entra", "probar", "setSession", "candado:B:sale"]`.
  - `"el cambio prueba los tokens releídos dentro del candado"`: una tarea con
    el candado de B guarda `refresh-B2`, y `probar` recibe `refresh-B2` aunque
    `destino` traía `refresh-B1`.
  - `"el llavero no refresca B mientras el cambio tiene su candado"`: después
    `cuentaActiva()` devuelve B, y `refrescar` se llama 0 veces.
  - `"si B ya no está dentro del candado, falla como vencida sin tocar la
    cookie"`: `setSession` se llama 0 veces.
  - `"aplicarCuenta también toma el candado"`.
- [ ] **Paso 2. Correr.**
  `node --import tsx --test lib/cuentas/cambio-candado.test.ts lib/cuentas/cambio.test.ts`.
  Esperado: las nuevas FAIL.
- [ ] **Paso 3. Implementar.**
  - **`cambio.ts`.** Del paso 3 al paso 6, y lo que maneja un fallo del paso
    6, todo va dentro de `puerto.candado(destino.userId, …)`. Dentro, se relee
    con `puerto.boveda.buscar`; si no está, se llama a
    `vencida(destino, puerto)`. El paso 1 queda fuera del candado.
  - **`cambio.test.ts`.** El doble agrega `candado: (_id, tarea) => tarea()` y
    no cambia nada más.
  - **`use-logout.ts` y `cuentas-guardadas-section.tsx`.**
    `conCandadoDeCuenta(cuenta.userId, () => revocarSesion(buscarCuenta(cuenta.userId) ?? cuenta, alRotar))`.
    El bucle de `cierre.ts` ya revoca una cuenta a la vez.
- [ ] **Paso 4. Correr** las dos pruebas y `lib/cuentas/*.test.ts`. Esperado:
  PASS, con `cambio.test.ts` y `cierre.test.ts` sin cambios en lo que
  comprueban.
- [ ] **Paso 5. Commit.** `git add` de los seis archivos y
  `git commit -m "feat(cuentas): el cambio, quitar y salir de todas comparten el candado de cada cuenta"`.

### Tarea 6: Cliente por cuenta e interruptor

**Archivos:**

- Crear:
  - `apps/web/lib/chat/bandeja-unificada.ts`
  - `apps/web/lib/cuentas/cliente-de-cuenta.ts`
  - `apps/web/lib/cuentas/cliente-de-cuenta.test.ts`
- Modificar: `apps/web/lib/cuentas/puertos.ts`.

**Interfaces:**

- Usa: `Llavero.token` (tarea 4).
- Produce:

```ts
export function bandejaUnificadaActiva(): boolean; // process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA === "1", con la referencia literal
export interface DepsClienteDeCuenta { url: string; anonKey: string; token(userId: string): Promise<string>; fetch?: typeof fetch }
export function crearClienteDeCuenta(userId: string, deps: DepsClienteDeCuenta): SupabaseClient<Database>; // createClient(url, anonKey, { accessToken: () => deps.token(userId), global: { fetch } })
export interface RegistroDeClientes { cliente(userId: string): SupabaseClient<Database>; soltar(userId: string): void; soltarExcepto(vigentes: ReadonlySet<string>): void /* quitada en b4a95428 */ }
export function crearRegistroDeClientes(fabrica: (userId: string) => SupabaseClient<Database>, activo: () => boolean): RegistroDeClientes;
// puertos.ts (cables reales: llaveroDelTelefono, fetchConLimite, NEXT_PUBLIC_SUPABASE_*)
export function clienteDeCuenta(userId: string): SupabaseClient<Database>;
export function soltarClienteDeCuenta(userId: string): void;
export function soltarClientesExcepto(vigentes: ReadonlySet<string>): void;
```

> **Quitada después (commit b4a95428, Tarea 18b1):** `soltarClientesExcepto`
> no tenía ninguna llamada, así que se borró. En ese mismo commit se quitaron
> también `RegistroDeClientes.soltarExcepto` y su prueba («soltarExcepto suelta
> solo las que ya no están»). El texto de arriba se deja como estaba.

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan.** Usan
  `https://sintetico.supabase.invalid` y un `fetch` que registra.
  - `"si el llavero lanza, la petición falla y no sale ninguna"`:
    `fetchLlamadas.length === 0`, con error o rechazo.
  - `"con token, la petición lleva Authorization: Bearer tok-B y apikey anon"`.
  - `"apagado: cliente() lanza y la fábrica no se llama"`.
  - `"memoriza por cuenta"`.
  - `"soltar quita los canales, desconecta Realtime y olvida"`, con un cliente
    falso que tiene `removeAllChannels` y `realtime.disconnect`.
  - `"soltarExcepto suelta solo las que ya no están"` *(quitada en b4a95428,
    junto con `soltarExcepto`)*.
- [ ] **Paso 2. Correr.** `node --import tsx --test lib/cuentas/cliente-de-cuenta.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar.** Después cablear en `puertos.ts`.
- [ ] **Paso 4. Correr.** Esperado: PASS.
- [ ] **Paso 5. Commit.**
  `git add apps/web/lib/chat/bandeja-unificada.ts apps/web/lib/cuentas/cliente-de-cuenta.ts apps/web/lib/cuentas/cliente-de-cuenta.test.ts apps/web/lib/cuentas/puertos.ts`
  y `git commit -m "feat(cuentas): un cliente de Supabase por cuenta guardada, detras del interruptor"`.

### Tarea 7: La lista y la carga del chat en módulos isomorfos

**Archivos:**

- Crear, en `apps/web/lib/chat/`: `contexto.ts`, `lista-core.ts`,
  `cargar-chat.ts`, `lista-core.test.ts` y `cargar-chat.test.ts`.
- Modificar:
  - `apps/web/lib/chat-list-data.ts`
  - `apps/web/app/(marketplace)/chat/[id]/page.tsx`

**Interfaces que produce:**

```ts
export interface ContextoChat { supabase: SupabaseClient<Database>; userId: string }
export async function listaDeChats(ctx: ContextoChat): Promise<{ userId: string; value: { visibleChats: ChatDeLista[]; userId: string } }>;
export type ChatDeLista = /* la fila que hoy arma chat-list-data.ts:25-37 */;
export type DatosChat = Omit<ChatWindowProps, "readinessToken" | "initialSaleConfirmations" | "medirNavegacion">; // import type desde chat-window.tsx (se exporta si hoy no lo está): las props de datos que hoy pasa page.tsx
export type ResultadoCargarChat = { estado: "ok"; datos: DatosChat } | { estado: "no_encontrado" } | { estado: "error"; motivo: "chat" | "mensajes" };
export async function cargarChat(ctx: ContextoChat, entrada: { chatId: string; consultaProducto?: string }): Promise<ResultadoCargarChat>;
```

**Qué queda en cada archivo:**

- **`chat-list-data.ts`** sigue siendo `server-only`. Conserva
  `ChatListContext` como alias de `ContextoChat`, y `getChatList(ctx?)` llama a
  `listaDeChats`.
- **La página** conserva `getUser()` sola y primero (el comentario de las
  líneas 26-32). Después llama a `cargarChat` y traduce el resultado:
  - `no_encontrado` → `notFound()`, por ahora.
  - `error chat` → `throw new Error("No se pudo cargar la conversación. Intenta de nuevo.")`.
  - `error mensajes` → `throw new Error("No se pudieron cargar los mensajes. Intenta de nuevo.")`.

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan.** Usan un supabase-js real con
  un `fetch` falso, ruteado por `url.pathname`, como en
  `scripts/test-navigation-critical.ts`.
  - Lista:
    - `"pide los chats donde participa"`: la query contiene
      `or=(comprador_id.eq.<id>,vendedor_id.eq.<id>)`.
    - `"devuelve solo los visibles de su lado"`.
  - Carga:
    - `"no participante: no_encontrado sin pedir mensajes"`.
    - `"PGRST116: no_encontrado"`.
    - `"error de chats: error chat"`.
    - `"error de mensajes: error mensajes"`.
    - `"los 50 más recientes en orden ascendente y la semilla de ventas no
      bloquea"`.
- [ ] **Paso 2. Correr.**
  `node --import tsx --test lib/chat/lista-core.test.ts lib/chat/cargar-chat.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Mover el código sin cambiar las consultas.** Mismas columnas,
  mismo orden y mismos límites.
- [ ] **Paso 4. Correr las pruebas nuevas** y
  `pnpm exec tsx --test scripts/test-navigation-critical.ts` desde la raíz.
  Esperado: PASS, con el mismo resultado que en la línea base (la cuenta de 3
  GET incluida).
- [ ] **Paso 5. Commit.** `git add` de los siete archivos, más
  `chat-window.tsx` si hubo que exportar `ChatWindowProps`, y
  `git commit -m "refactor(chat): lista y carga del chat en modulos que sirven en servidor y navegador"`.

### Tarea 8: Núcleos y envolturas

**Archivos:**

- Crear, en `apps/web/lib/chat/nucleos/`: `enviar.ts`, `marcar-leido.ts`,
  `ocultar.ts`, `anteriores.ts`, `no-leidos.ts` y `nucleos.test.ts`.
- Modificar `apps/web/app/(marketplace)/chat/actions.ts`:
  - `getMessagesBefore`, líneas 187-291
  - `sendMessage`, 293-379
  - `markAsRead`, 423-466
  - `getTotalUnreadChats`, 651-669
  - `hideChat`, 671-711

**Interfaces:**

- Usa: `ContextoChat` (tarea 7).
- Produce:

```ts
// enviar.ts
export function prevalidarTexto(texto: unknown, adjuntos: readonly unknown[]): { ok: true; texto: string } | { ok: false }; // quita etiquetas HTML, trim, máximo 2000, no vacío sin adjuntos
export interface EntradaEnviar { chatId: string; texto: string; adjuntos: ChatAttachment[]; inquiryProductId?: string | null; replyToMessageId?: string | null }
export type ResultadoEnviar = { success: true; data: { id: string } } | { error: string };
export async function enviarMensaje(ctx: ContextoChat, entrada: EntradaEnviar): Promise<ResultadoEnviar>;
// marcar-leido.ts
export type ResultadoLeido = { ok: boolean; status: 200 | 400 | 404 | 503 };
export async function marcarLeido(ctx: ContextoChat, chatId: string): Promise<ResultadoLeido>;
// ocultar.ts
export type ResultadoOcultar = { success: true } | { error: string };
export async function ocultarChat(ctx: ContextoChat, chatId: string): Promise<ResultadoOcultar>;
// anteriores.ts
export interface MensajeDelChat { /* las 12 columnas que hoy devuelve getMessagesBefore */ }
export type ResultadoAnteriores = { items: MensajeDelChat[]; nextCursor: string | null; error?: string };
export async function mensajesAnteriores(ctx: ContextoChat, entrada: { chatId: string; cursor: string; limit?: number }): Promise<ResultadoAnteriores>;
// no-leidos.ts
export type ResultadoNoLeidos = { count: number; userId: string; error: string | null };
export async function contarNoLeidos(ctx: ContextoChat): Promise<ResultadoNoLeidos>;
```

**Reglas:**

- **Firmas y retornos.** Las acciones exportadas no cambian de firma ni de
  forma de retorno.
- **Orden en `sendMessage`:** `prevalidarTexto`, después `getUser`, después
  `enforce(writeRateLimit, "write:<uid>")` y al final `enviarMensaje`.
  `enviarMensaje` vuelve a prevalidar, sin efecto si el texto ya está limpio.
- **Las demás acciones:** `getUser`, después el rate limit de hoy, después el
  núcleo y al final el `revalidatePath` de hoy.
- **Qué hace cada núcleo:**
  - `enviarMensaje`: el Zod de `sendMessageSchema`, el prefijo
    `<chatId>/<ctx.userId>/` y las métricas con
    `VICINO_BEHAVIOR_ATTRIBUTION_ENABLED`. El insert lleva
    `autor_id: ctx.userId` y traduce el 23514 a «El mensaje o sus fotos no son
    válidos».
  - `marcarLeido`: comprueba la membresía antes de la RPC, y conserva el
    `Sentry.captureException` con los tags y extras de hoy (sin userId).
  - Ningún núcleo aplica rate limit ni llama a `@/lib/supabase/server`. Lo que
    hoy usa la sesión de la cookie dentro de las acciones, métricas incluidas,
    pasa a usar `ctx`.
  - `anteriores.ts` y `no-leidos.ts` también corren en el navegador, así que no
    importan nada solo de servidor. `enviar.ts`, `marcar-leido.ts` y
    `ocultar.ts` corren solo en el servidor.

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan** (`nucleos.test.ts`), con
  supabase-js real y `fetch` falso.
  - Enviar:
    - `"enviar quita HTML"`: `"<b>hola</b>"` se inserta como `"hola"`.
    - `"enviar rechaza 2001 caracteres con «Mensaje inválido»"`.
    - `"enviar rechaza un adjunto fuera de <chat>/<userId>/ sin insertar"`, con
      «Adjunto inválido».
    - `"enviar inserta autor_id = ctx.userId"`.
    - `"enviar traduce 23514"`.
    - `"enviar en un chat ajeno: si la RLS rechaza el insert, devuelve lo mismo
      que hoy"`. El valor se anotó en el paso 4 de la tarea 1.
  - Marcar leído:
    - `"marcarLeido: no participante 404 sin RPC"`.
    - `"marcarLeido: la RPC recibe p_user_id = ctx.userId"`.
    - `"marcarLeido: error de RPC da 503"`.
  - Ocultar:
    - `"ocultar como comprador solo toca oculto_para_comprador y deleted_at_comprador"`.
    - `"ocultar no participante: «Sin permiso» sin PATCH"`.
  - Anteriores:
    - `"anteriores: cursor inválido no pide nada"`.
    - `"anteriores: el límite se acota a 50"`.
    - `"anteriores: respeta deleted_at de su lado"`.
  - No leídos:
    - `"contarNoLeidos suma los dos lados"`.
- [ ] **Paso 2. Correr.** `node --import tsx --test lib/chat/nucleos/nucleos.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Extraer cada núcleo moviendo el código de la acción** sin
  cambiar la lógica. Las acciones quedan como envolturas.
- [ ] **Paso 4. Correr las pruebas de regresión.** Esperado: PASS e igual que
  en la línea base.
  - Desde `apps/web`: las pruebas nuevas, `lib/chat/*.test.ts` y
    `node --import tsx --test lib/atribucion/actions.test.ts`.
  - Desde la raíz: `pnpm exec tsx --test scripts/test-s04b-server.ts scripts/test-navigation-critical.ts`.
- [ ] **Paso 5. Commit.** `git add` de los siete archivos y
  `git commit -m "refactor(chat): nucleos compartidos para enviar, leer, ocultar, anteriores y no leidos"`.

### Tarea 9: Identidad Bearer y `POST /api/chat/como`

**Archivos:**

- Crear:
  - `apps/web/lib/chat/identidad-bearer.ts` e `identidad-bearer.test.ts`
  - `apps/web/app/api/chat/como/route.ts`
  - `scripts/test-chat-como-server.ts`
  - `apps/web/lib/observability/saneo-chat-como.test.ts`

**Interfaces:**

- Usa: los núcleos (tarea 8), y `enforce`, `writeRateLimit` y
  `chatReadRateLimit` de `@/lib/rate-limit`.
- Produce:

```ts
export function tokenBearer(headers: Headers): string | null; // solo "Bearer <tres partes base64url>"; nunca lee cookie
export type IdentidadBearer = { ok: true; userId: string; supabase: SupabaseClient<Database> } | { ok: false; status: 401 | 503 };
export async function identidadBearer(token: string, crearCliente?: (token: string) => SupabaseClient<Database>): Promise<IdentidadBearer>; // getUser(token); credencial → 401, red → 503
export async function POST(request: Request): Promise<Response>;
```

**El contrato de la ruta.** Todas las respuestas llevan
`Cache-Control: no-store`. Los pasos van en este orden:

1. `Origin` distinto de `new URL(request.url).origin`, la misma comprobación
   que `app/api/chat/read/route.ts:7` → 403 `{ error: "origen" }`.
2. Sin un Bearer válido → 401 `{ error: "sesion" }`, sin red.
3. Un cuerpo de más de 16 384 caracteres, un JSON roto o un fallo del Zod (la
   unión por `accion`) → 400 `{ error: "datos" }`.
   - `enviar` lleva: `chatId` uuid, `texto` string, `adjuntos` como arreglo de
     hasta 20 (opcional), e `inquiryProductId` y `replyToMessageId`, que son
     uuid o null y opcionales.
   - `leer` y `ocultar` llevan solo `chatId` uuid.
4. Para `enviar`, `prevalidarTexto`. Si falla → 422 `{ error: "Mensaje inválido" }`.
5. `identidadBearer` → 401 `{ error: "sesion" }` o 503 `{ error: "auth" }`.
6. Rate limit con la misma llave que la acción. Si se pasa → 429
   `{ error: "limite" }`.
7. El núcleo:
   - `enviar` → 200 `{ ok: true, datos: { id } }`, o 422 `{ error: <texto de la acción> }`.
   - `leer` → el `status` del núcleo con `{ ok }`.
   - `ocultar` → 200 `{ ok: true }` o 422 `{ error }`.
8. Si algo lanza → 503 `{ error: "servicio" }` y
   `Sentry.captureException(error, { tags: { ruta: "chat-como", accion } })`, sin
   `extra`.

Sin `revalidatePath` y sin `Set-Cookie`.

Pasos:

- [ ] **Paso 0.** Leer los Route Handlers en `apps/web/node_modules/next/dist/docs/`.
- [ ] **Paso 1. Escribir las pruebas que fallan.**
  - `identidad-bearer.test.ts`:
    - Sin encabezado, «Basic x», «bearer x» y dos partes → `null`.
    - Una cookie presente no cambia nada.
    - `getUser` con 401 o 403 da 401.
    - Un error de red da 503.
  - `scripts/test-chat-como-server.ts`, con el arnés de
    `scripts/test-s04b-server.ts`. Los dobles son `@supabase/supabase-js`,
    `@/lib/rate-limit` (registra las llaves), `@sentry/nextjs`,
    `@/lib/revalidate-session` (registra) y `@/lib/supabase/server` (lanza si
    se llama). Casos:
    - `"sin Authorization 401 sin llamar a Auth ni a la base, aunque venga
      cookie"`
    - `"Origin ajeno 403 antes de todo"`
    - `"cuerpo inválido 400"`: JSON roto, una `accion` desconocida, un
      `chatId` que no es uuid y más de 16 KB.
    - `"token vencido o revocado 401; Auth caído 503"`
    - `"enviar usa write:<uid>, leer chat-read:<uid>, ocultar write:<uid>; con
      límite 429 sin tocar la base"`
    - `"enviar inserta autor_id del token aunque el cuerpo traiga otro"`
    - `"saneo, 2000 y prefijo iguales que la acción (422)"`
    - `"leer: no participante 404; ok 200 con p_user_id del token"`
    - `"ocultar solo cambia su lado"`
    - `"ninguna respuesta pone Set-Cookie ni llama a revalidatePath"`
    - `"nada usa la cookie: el doble de @/lib/supabase/server no se llama"`
    - `"todas las respuestas llevan no-store"`
  - `saneo-chat-como.test.ts`: un evento con la forma de `EventoSaneable`
    (`saneo-ubicacion.ts:143`), con `request.url` de `/api/chat/como`,
    `headers.authorization`, `headers.cookie` y `data` con texto. Tras
    `sanearEvento`, el JSON no contiene ni el token, ni la cookie, ni el texto.
- [ ] **Paso 2. Correr.**
  - Desde `apps/web`: `node --import tsx --test lib/chat/identidad-bearer.test.ts lib/observability/saneo-chat-como.test.ts`.
  - Desde la raíz: `pnpm exec tsx --test scripts/test-chat-como-server.ts`.

  Esperado: FAIL. La de saneo puede pasar desde el inicio: si pasa, fija el
  comportamiento de hoy, que es lo que se busca.
- [ ] **Paso 3. Implementar** `identidad-bearer.ts` y `route.ts`. El cliente
  sin estado es `createClient(URL, ANON, { global: { headers: { Authorization } }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })`.
- [ ] **Paso 4. Correr.** Esperado: PASS.
- [ ] **Paso 5. Commit.** `git add` de los cinco archivos y
  `git commit -m "feat(chat): ruta Bearer para escribir como una cuenta dormida"`.

### Tarea 10: Las acciones de otra cuenta, en el navegador

**Archivos:**

- Crear, en `apps/web/lib/chat/`: `acciones-de-otra-cuenta.ts`,
  `acciones-de-otra-cuenta.test.ts`, `textos-de-cuenta.ts` y
  `textos-de-cuenta.test.ts`.
- Modificar: `apps/web/hooks/use-visible-chat-read.ts`.

**Interfaces:**

- Usa: `Llavero.token` con `rechazado` (tarea 4), `mensajesAnteriores` (tarea 8)
  y el contrato de la tarea 9.
- Produce:

```ts
export interface AccionesDelChat {
  enviar(chatId: string, texto: string, adjuntos: ChatAttachment[], inquiryProductId?: string | null, replyToMessageId?: string | null): Promise<ResultadoEnviar>;
  anteriores(chatId: string, cursor: string, limit?: number): Promise<ResultadoAnteriores>;
}
export interface AccionesDeOtraCuenta extends AccionesDelChat {
  leer(chatId: string, signal?: AbortSignal): Promise<boolean>;
  ocultar(chatId: string): Promise<ResultadoOcultar>;
}
export interface DepsAcciones { userId: string; nombre: string; token(userId: string, rechazado?: string): Promise<string>; supabase: SupabaseClient<Database>; fetch?: typeof fetch }
export function accionesDeOtraCuenta(deps: DepsAcciones): AccionesDeOtraCuenta;
// use-visible-chat-read.ts
export function useVisibleChatRead(chatId: string, userId: string, lastIncomingId: string, leer?: (chatId: string, signal: AbortSignal) => Promise<boolean>): void; // por defecto, el fetch de hoy a /api/chat/read más invalidateSessionData
// textos-de-cuenta.ts: el texto exacto de cada aviso; también lo usan las tareas 12 a 16
export function respondesComo(nombre: string): string;     // "Respondes como <nombre>"
export function escribeComo(nombre: string): string;       // "Escribe como <nombre>…"
export function paraCuenta(nombre: string): string;        // "Para <nombre> · "
export function cambiaParaHacerlo(nombre: string): string; // "Cambia a <nombre> para hacer esto"
export function sesionVencida(nombre: string): string;     // "La sesión de <nombre> venció. Vuelve a entrar."
export function noPudimosCargar(nombre: string): string;   // "No pudimos cargar los chats de <nombre>. Reintentando."
export const CUENTA_YA_NO_ESTA = "Esa cuenta ya no está en este teléfono.";
export function etiquetaNoLeidos(n: number): string;       // "<n> no leídos"
```

**Cómo responde el adaptador:**

- **Cada petición:** `POST "/api/chat/como"` con `credentials: "omit"`,
  `cache: "no-store"` y el encabezado `Authorization: Bearer <token>`.
- **Un 401:** pide `token(userId, usado)` y reintenta una sola vez.
  - Si el llavero lanza `vencida`, devuelve
    `{ error: sesionVencida(nombre) }`.
  - Si vuelve a dar 401, devuelve `{ error: "No se pudo enviar. Intenta de nuevo." }`.
- **Un 429:** devuelve
  `{ error: "Demasiadas solicitudes. Espera un momento e intenta de nuevo." }`.
- **Un 422:** devuelve el `error` del servidor.
- **Un 400:** devuelve `{ error: "Mensaje inválido" }`.
- **Red, 5xx o cualquier otro status:** la promesa rechaza, igual que una
  acción de servidor caída. Un envío fallido como otra cuenta se comporta
  como hoy con la activa: se deshace el mensaje optimista y el texto escrito
  se pierde, salvo que el envío llevara fotos. Con la sesión vencida, el
  llavero quita esa cuenta y el chat muestra el aviso de cuenta ausente.
  Conservar el texto escrito queda fuera de la fase 1.
- **`leer`:** nunca lanza.
- **`anteriores`:** llama directo a
  `mensajesAnteriores({ supabase, userId }, …)`.

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan**, con `fetch` falso.
  - `"el token va solo en Authorization: la URL es exactamente /api/chat/como y
    el cuerpo no lo contiene; credentials omit"`
  - `"401 pide un token con el rechazado y reintenta una vez"`
  - `"si el llavero dice vencida, devuelve el aviso de sesión vencida"`
  - `"429 da el mismo texto que la acción"`
  - `"422 devuelve el texto del servidor"`
  - `"red rechaza la promesa"`
  - `"leer devuelve false sin lanzar ante 401 o red"`
  - `textos-de-cuenta.test.ts` fija cada texto exacto y comprueba que ninguna
    etiqueta termina en «sin leer».
- [ ] **Paso 2. Correr.**
  `node --import tsx --test lib/chat/acciones-de-otra-cuenta.test.ts lib/chat/textos-de-cuenta.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar los textos, el adaptador y el parámetro `leer` del
  hook.** Sin `leer`, el hook se comporta como hoy.
- [ ] **Paso 4. Correr.** Esperado: PASS.
- [ ] **Paso 5. Commit.** `git add` de los cinco archivos y
  `git commit -m "feat(chat): adaptador para leer, enviar y ocultar como otra cuenta"`.

### Tarea 11: `unirBandeja`

**Archivos:**

- Crear, en `apps/web/lib/chat/`: `fila-de-chat.ts`, `bandeja.ts` y `bandeja.test.ts`.
- Modificar: `apps/web/app/(marketplace)/chat/chat-list.tsx`, para que use
  `filaDeChat` sin ningún cambio visible.

**Interfaces que produce:**

```ts
export interface FilaDeChat { id: string; updated_at: string | null; otherUser: { id: string; nombre: string; foto: string | null } | null; unread: number; productoTitulo: string | null }
export function filaDeChat(chat: ChatDeLista, userId: string): FilaDeChat; // lo que hoy arma chat-list.tsx:61-83
export interface CuentaDeBandeja { userId: string; nombre: string; foto: string | null; ultimoUso: number }
export interface FilaDeBandeja { llave: string; cuenta: CuentaDeBandeja; esActiva: boolean; fila: FilaDeChat }
export interface Bandeja { filas: FilaDeBandeja[]; noLeidos: ReadonlyMap<string, number>; total: number }
export type FiltroBandeja = "todas" | string; // string = userId
export function unirBandeja(listas: ReadonlyMap<string, readonly ChatDeLista[]>, activa: string, cuentas: readonly CuentaDeBandeja[]): Bandeja;
export function filasDe(bandeja: Bandeja, filtro: FiltroBandeja): FilaDeBandeja[];
```

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan.**
  - `"ordena por updated_at, de más nuevo a más viejo, con null al final"`
  - `"la llave es <cuenta>:<chatId>"`
  - `"un chat de dos cuentas del teléfono sale una vez, con la activa si
    participa"`
  - `"sin la activa, con la de ultimoUso más reciente"`
  - `"no leídos por cuenta y total"`: suman el `unread` de las filas que
    quedan.
  - `"una cuenta sin lista (cargando o con error) no quita filas de las
    demás"`
  - `"filasDe filtra por cuenta y «todas» devuelve todo"`
- [ ] **Paso 2. Correr.** `node --import tsx --test lib/chat/bandeja.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar.** Es una función pura y no copia el código de
  `chat-list.tsx`: este pasa a usar `filaDeChat`.
- [ ] **Paso 4. Correr.** Esperado: PASS, y `pnpm type-check` en verde.
- [ ] **Paso 5. Commit.** `git add` de los cuatro archivos y
  `git commit -m "feat(chat): unir, ordenar y deduplicar la bandeja de varias cuentas"`.

### Tarea 12: En vivo y no leídos de las cuentas dormidas

**Archivos:**

- Crear:
  - `apps/web/lib/chat/vivo-de-cuenta.ts` y `vivo-de-cuenta.test.ts`
  - `apps/web/hooks/use-no-leidos-cuentas.ts`
- Modificar:
  - `apps/web/components/layout/chat-unread-provider.tsx`
  - `apps/web/components/cuentas/hoja-cuentas.tsx`, para poner un globo en cada
    fila dormida.

**Interfaces:**

- Usa: `contarNoLeidos` (tarea 8), `clienteDeCuenta` y `soltarClientesExcepto`
  (tarea 6; esta última se quitó en b4a95428 por no tener llamadas),
  `RETRASOS_REINTENTO_MS` (tarea 4), y `canalesGestionados`,
  `refrescoCoalescido` e `iniciarPausaNativa`.
- Produce:

```ts
export interface VivoDeCuenta { cerrar(): void; alVolver(): void }
export interface OpcionesVivo { userId: string; supabase: SupabaseClient<Database>; controlador: Pick<CanalesGestionados, "registrar">; contar(): Promise<ResultadoNoLeidos>; alConteo(count: number): void; alCambio(): void; alFallar(error: unknown): void }
export function abrirVivoDeCuenta(opciones: OpcionesVivo): VivoDeCuenta;
export function cuentasParaVivo(cuentas: readonly Cuenta[], activa: string, activo: boolean): Cuenta[]; // [] si está apagado, si activa es "" o si no hay dormidas
export interface NoLeidosCuentas { porCuenta: ReadonlyMap<string, number>; revision: ReadonlyMap<string, number> }
export function useNoLeidosCuentas(activa: string): NoLeidosCuentas;
export function useChatUnread(): number; // misma firma: ahora es la activa más las dormidas
export function useNoLeidosPorCuenta(): NoLeidosCuentas;
```

**Qué hace `abrirVivoDeCuenta`:**

- Cuenta primero. Si el conteo falla, reintenta a los 30 s, 1, 2 y 5 min.
- **Solo después del primer conteo bueno** registra `chat-unread-buyer:<id>`
  (`comprador_id=eq.<id>`) y `chat-unread-seller:<id>` (`vendedor_id=eq.<id>`).
  Los canales usan la misma fábrica que `use-chat-unread-count.ts`.
- Un cambio de la base espera 300 ms y entonces llama a `alCambio()` y hace
  una sola relectura con `refrescoCoalescido`.

**Cables del hook** (sin prueba unitaria; los cubre el E2E):

- Por cada cuenta de `cuentasParaVivo`, `controlador = canalesGestionados(clienteDeCuenta(id))`.
- En la app nativa, `iniciarPausaNativa(controlador)`. En el navegador,
  `visibilitychange` llama a `controlador.confirmarEstado(visible)`, y al volver
  a visible, a `vivo.alVolver()`.
- `soltarClientesExcepto(new Set(ids))` cada vez que cambia la lista de
  dormidas. *(Quitada en b4a95428: no tenía llamadas.)*
- Con el interruptor apagado devuelve mapas vacíos sin crear nada.

**La hoja:** pone `<span aria-label={etiquetaNoLeidos(n)}>` junto a cada dormida
con n > 0. `etiquetaNoLeidos` sale de la tarea 10.

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan.** Usan `t.mock.timers` y un
  controlador falso.
  - `"no registra canales hasta que el primer conteo responde"`: si el conteo
    lanza o devuelve `error`, `registrar` se llama 0 veces.
  - `"tras el primer conteo registra los dos canales de esa cuenta"`
  - `"un cambio relee una sola vez a los 300 ms y avisa a la bandeja"`
  - `"si el conteo falla reintenta a los 30 s, 1, 2 y 5 min"`
  - `"cerrar quita los canales y no relee más"`
  - `"alVolver relee el conteo y avisa a la bandeja"`
  - `"cuentasParaVivo: apagado, sin activa o sin dormidas da []"`
- [ ] **Paso 2. Correr.** `node --import tsx --test lib/chat/vivo-de-cuenta.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar la función, el hook, el proveedor y el globo de la
  hoja.**
- [ ] **Paso 4. Correr.** Esperado: PASS, y `pnpm type-check` en verde.
- [ ] **Paso 5. Commit.** `git add` de los cinco archivos y
  `git commit -m "feat(chat): no leidos en vivo de las cuentas dormidas en el globo y la hoja"`.

### Tarea 13: La bandeja en `/chat`

**Archivos:**

- Crear:
  - `apps/web/components/chat/bandeja-unificada.tsx`, `filtros-cuentas.tsx` y
    `etiqueta-cuenta.tsx`
  - `apps/web/lib/chat/pista-de-cuenta.ts` y `pista-de-cuenta.test.ts`
  - `apps/web/lib/chat/cargar-lista-de-cuenta.ts` y `cargar-lista-de-cuenta.test.ts`
- Modificar:
  - `apps/web/app/(marketplace)/chat/chat-list.tsx`
  - `apps/web/app/(marketplace)/chat/chat-item-card.tsx`

**Interfaces:**

- Usa: `listaDeChats` (tarea 7), `accionesDeOtraCuenta(…).ocultar` (tarea 10),
  `unirBandeja` y `filasDe` (tarea 11), `useNoLeidosPorCuenta().revision`
  (tarea 12), `Llavero.suscribirVencidas` (tarea 4) y los textos (tarea 10).
- Produce:

```ts
export const PREFIJO_PISTA = "vicino_chat_cuenta:";
export function guardarPista(chatId: string, userId: string): void;
export function leerPista(chatId: string): string | null;
export function borrarPista(chatId: string): void;
export type EstadoLista = { estado: "ok"; chats: ChatDeLista[] } | { estado: "vencida" } | { estado: "fuera" } | { estado: "reintentando"; dentroDeMs: number };
export async function cargarListaDeCuenta(userId: string, deps: { supabase: SupabaseClient<Database>; token(userId: string, rechazado?: string): Promise<string>; intento: number }): Promise<EstadoLista>; // pide primero token(userId) para saber qué token usó
```

**Qué devuelve el cargador según lo que pase:**

| Qué pasa | Resultado |
|---|---|
| Lanza `SesionDeCuentaNoDisponible("vencida")` | `vencida` |
| Lanza con `fuera` o `activa` | `fuera`, sin aviso |
| Un error de PostgREST con código `PGRST301` o `PGRST303` | Una sola vez: `token(userId, usado)` y reintento; `usado` es el token de la primera llamada |
| Cualquier otro error | `reintentando`, con `RETRASOS_REINTENTO_MS[min(intento, 3)]` |

**Las piezas de la pantalla:**

- **`ChatItemCard`** suma tres props opcionales:
  - `cuenta?: { nombre: string; foto: string | null }`: la etiqueta y «Para
    <cuenta> · ».
  - `ocultar?`: por defecto, `hideChat`.
  - `alAbrir?`: llama a `guardarPista` antes de navegar.
- **`ChatList`** pinta `<BandejaUnificada>` cuando
  `bandejaUnificadaActiva() && cuentasParaVivo(useCuentas(), userId, true).length > 0`.
  Si no, pinta la lista de hoy sin cambios.
- **Las filas de la activa** salen del mismo
  `useSessionData("/api/session/chats", seed)` de hoy. Las de cada dormida
  salen de `cargarListaDeCuenta`, con `clienteDeCuenta(id)` y
  `llaveroDelTelefono().token`.
- **Los filtros** son botones con `aria-pressed`, de 36 px de alto y 44 px de
  área de toque. Su `aria-label` es «<cuenta>, <n> no leídos».
- **Las filas** muestran el mini avatar de 20 px, con borde, abajo a la derecha
  del avatar de 48 px.
- **Los avisos** son los textos exactos de las restricciones globales.

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan.**
  - Pista:
    - `"guardar, leer y borrar con la llave vicino_chat_cuenta:<id>"`
    - `"almacenamiento que lanza: leer da null sin lanzar"`
  - Cargador:
    - `"vencida"`
    - `"fuera sin aviso"`
    - `"401 de PostgREST: refresca con rechazado y reintenta una vez"`
    - `"otro error: reintentando a los 30 s, 1, 2 y 5 min"`
    - `"ok"`
- [ ] **Paso 2. Correr.**
  `node --import tsx --test lib/chat/pista-de-cuenta.test.ts lib/chat/cargar-lista-de-cuenta.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar las dos funciones y los componentes.**
- [ ] **Paso 4. Correr.** Esperado: PASS, y `pnpm type-check` y `pnpm lint` en
  verde.
- [ ] **Paso 5. Commit.** `git add` de los nueve archivos y
  `git commit -m "feat(chat): bandeja unificada en /chat con filtros por cuenta"`.

### Tarea 14: La cuenta del chat llega por contexto

**Archivos:**

- Crear: `apps/web/components/chat/cuenta-del-chat.tsx`.
- Modificar: `apps/web/app/(marketplace)/chat/[id]/chat-window.tsx`.

**Interfaces:**

- Usa: `AccionesDelChat` y los textos (tarea 10), y `cuentasParaVivo`
  (tarea 12).
- Produce:

```ts
export interface CuentaDelChat { userId: string; nombre: string; foto: string | null; esOtraCuenta: boolean; supabase: SupabaseClient<Database>; acciones: AccionesDelChat; leer(chatId: string, signal: AbortSignal): Promise<boolean>; pedirCambio(): void }
export function CuentaDelChatProvider(props: { value: CuentaDelChat; children: ReactNode }): JSX.Element;
export function useCuentaDelChat(): CuentaDelChat | null; // null = el chat de la cuenta activa, igual que hoy
```

**Lo que cambia en `chat-window.tsx`:**

- **Cliente:** `const cuenta = useCuentaDelChat();`. La línea 266 pasa a
  `useMemo(() => cuenta?.supabase ?? createClient(), [cuenta])`.
- **Acciones:** `const acciones = cuenta?.acciones ?? ACCIONES_DE_LA_ACTIVA`.
  `ACCIONES_DE_LA_ACTIVA = { enviar: sendMessage, anteriores: getMessagesBefore }`
  se queda en este archivo, con el `import … from "../actions"` de hoy. Así los
  dobles de `scripts/test-s04a-browser.ts` y `scripts/test-s04b-browser.ts`
  siguen sirviendo.
- **Llamadas:** las líneas 128 y 309 usan `acciones.anteriores` y
  `acciones.enviar`. La 145 llama a `useVisibleChatRead(…, cuenta?.leer)`.
- **Encabezado:** pone `respondesComo(nombre)` si `cuenta` existe, o si
  `cuentasParaVivo(useCuentas(), currentUserId, bandejaUnificadaActiva())` no
  está vacía. Con la cuenta activa, el nombre sale de donde lo toma hoy la hoja
  «Cuentas» (paso 4 de la tarea 1).
- **Caja:** el `placeholder` (línea 1088) es `escribeComo(nombre)` cuando hay
  `cuenta`.
- **Fotos:** sin código nuevo. `subirAdjuntos` y `useFirmasAdjuntos` ya reciben
  `supabase` y `currentUserId`, que para B son su cliente y su id (5.5).

Pasos:

- [ ] **Paso 1.** Sin prueba unitaria nueva. Sin proveedor, el comportamiento
  de hoy lo fijan `scripts/test-s04a-browser.ts` y
  `scripts/test-s04b-browser.ts`. Con proveedor, lo prueba el E2E de la
  tarea 17.
- [ ] **Paso 2. Implementar el contexto y los cambios de `chat-window.tsx`.**
  Sin `CuentaDelChatProvider`, el chat de la cuenta activa se comporta igual
  que hoy.
- [ ] **Paso 3. Correr** `pnpm type-check` y las dos pruebas de navegador del
  paso 3 de la tarea 1. Esperado: iguales que en la línea base.
- [ ] **Paso 4. Commit.** `git add` de los dos archivos y
  `git commit -m "refactor(chat): ChatWindow toma la cuenta, el cliente y las acciones del contexto"`.

### Tarea 15: El cascarón del chat de otra cuenta

**Archivos:**

- Crear:
  - `apps/web/lib/chat/sondear-cuenta.ts` y `sondear-cuenta.test.ts`
  - `apps/web/lib/chat/navegacion-del-chat.ts` y `navegacion-del-chat.test.ts`
  - `apps/web/app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx`
- Modificar:
  - `apps/web/app/(marketplace)/chat/[id]/page.tsx`
  - `chat-window.tsx`, con la prop `medirNavegacion`.

**Interfaces:**

- Usa: `cargarChat` (tarea 7), `llaveroDelTelefono` (tarea 4),
  `clienteDeCuenta` y `soltarClienteDeCuenta` (tarea 6),
  `accionesDeOtraCuenta` y `CUENTA_YA_NO_ESTA` (tarea 10), `leerPista` y
  `borrarPista` (tarea 13), `CuentaDelChatProvider` (tarea 14) y
  `cuentasDormidas` (`boveda.ts`).
- Produce:

```ts
export type Participacion = "participa" | "no" | "error";
export type ResultadoSondeo = { estado: "encontrada"; userId: string } | { estado: "nadie" } | { estado: "error" };
export async function sondearCuentaDelChat(candidatas: readonly { userId: string; ultimoUso: number }[], participa: (userId: string) => Promise<Participacion>): Promise<ResultadoSondeo>; // en paralelo; si participan varias, gana el ultimoUso más reciente (D12)
export function atributosDeNavegacion(medir: boolean, token: string | undefined): Record<string, string | undefined>; // medir false → {}
export function ChatDeOtraCuenta(props: { chatId: string; activa: string }): JSX.Element;
```

**Reglas:**

- **`page.tsx`.** Con `no_encontrado`:
  `bandejaUnificadaActiva() ? <ChatDeOtraCuenta chatId={chatId} activa={user.id} /> : notFound()`.
  No se consulta nada más.
- **`participa(userId)`** consulta
  `clienteDeCuenta(userId).from("chats").select("id").eq("id", chatId).maybeSingle()`.
  Con fila es `participa`; con error, `error`; sin fila, `no`.
- **El cascarón:**
  - Prueba primero la pista, si esa cuenta sigue dormida. Si no hay pista, o
    con ella `cargarChat` da `no_encontrado`, borra la pista y sondea las
    dormidas (`cuentasDormidas(activa)`).
  - Con la cuenta encontrada, `cargarChat({ supabase: clienteDeCuenta(B), userId: B }, { chatId })`.
  - Pinta `<CuentaDelChatProvider value={…}><ChatWindow currentUserId={B} medirNavegacion={false} readinessToken={undefined} … /></CuentaDelChatProvider>`.
  - Escucha la bóveda con `useCuentas`. Si B deja de estar entre las dormidas
    con el chat abierto, desmonta `ChatWindow`, llama a
    `soltarClienteDeCuenta(B)` y pregunta `getSession()` desde el efecto. Si la
    sesión principal ahora es B, hace `router.refresh()` para que cargue la
    página normal. Si no, muestra `CUENTA_YA_NO_ESTA`.
- **Estados del cascarón:**
  - `cargando`: el mismo esqueleto que `loading.tsx`.
  - `nadie`: la misma pantalla de no encontrado de hoy. Con `notFound()` si la
    guía de Next lo permite en un Client Component; si no, con el mismo
    componente que pinta `not-found`.
  - `error`: un aviso con «Reintentar».
- **Métricas.** `chat-window.tsx:762` reparte
  `atributosDeNavegacion(medirNavegacion ?? true, readinessToken)`. También se
  apaga lo que el paso 4 de la tarea 1 haya encontrado (D15).

Pasos:

- [ ] **Paso 1. Escribir las pruebas que fallan.**
  - `"sin pista encuentra a la que participa"`
  - `"si participan dos, gana el ultimoUso más reciente"`
  - `"todas no: nadie"`
  - `"ninguna participa y alguna dio error: error"`
  - `"sondea en paralelo"`
  - `"medir false no pone data-navigation-*; medir true pone chat_detail y el
    token"`
- [ ] **Paso 2. Correr.**
  `node --import tsx --test lib/chat/sondear-cuenta.test.ts lib/chat/navegacion-del-chat.test.ts`.
  Esperado: FAIL.
- [ ] **Paso 3. Implementar.** Antes, leer `notFound()` en la guía de Next.
- [ ] **Paso 4. Correr.** Esperado: PASS; además,
  `pnpm exec tsx --test scripts/test-navigation-critical.ts` desde la raíz,
  igual que en la línea base, porque el interruptor está apagado en las
  pruebas.
- [ ] **Paso 5. Commit.** `git add` de los siete archivos y
  `git commit -m "feat(chat): abrir el chat de una cuenta dormida en la misma URL"`.

### Tarea 16: Vender, reportar o ver el perfil piden cambiar de cuenta

**Archivos:**

- Crear: `apps/web/components/chat/hoja-cambiar-para-actuar.tsx`.
- Modificar:
  - `chat-window.tsx`: líneas 777, 797-807, 862, 981 y 1019.
  - Los botones de venta que haya encontrado el paso 4 de la tarea 1.

**Interfaces:**

- Usa: `cambiarACuenta`, `puertoCambioReal` y `buscarCuenta`; `borrarPista`
  (tarea 13); `cambiaParaHacerlo` y `CUENTA_YA_NO_ESTA` (tarea 10).
- Produce:

```ts
export function HojaCambiarParaActuar(props: { open: boolean; onClose(): void; cuenta: { userId: string; nombre: string }; chatId: string }): JSX.Element;
```

**La hoja:**

- Usa `BottomSheet`. El título es `cambiaParaHacerlo(nombre)` y los botones son
  [Cambiar a <nombre>] y [Cancelar].
- Al confirmar:
  1. `buscarCuenta`. Si no está, muestra `CUENTA_YA_NO_ESTA`.
  2. `cambiarACuenta(destino, puertoCambioReal())`.
  3. Si sale bien: `borrarPista(chatId)`, `router.refresh()` y
     `setTimeout(() => router.replace(\`/chat/${chatId}\`), 50)`, igual que
     `hoja-cuentas.tsx:111-112`.
  4. Si falla, muestra `resultado.mensaje`.

**En el chat de B** (`cuenta?.esOtraCuenta`), estos lugares abren la hoja:

- El avatar y el nombre del encabezado, en lugar de ir a `/vendedor/<id>`.
- El botón de venta.
- El selector de producto.
- «Reportar mensaje».

Además, `useChatOperations(…, enabled = false)`, y en lugar del panel de
operaciones se pinta «Las ventas de este chat se manejan desde <B>.» con el
botón «Cambiar a <B>». En el chat de A no cambia nada.

Pasos:

- [ ] **Paso 1.** Sin prueba unitaria nueva: el texto lo fija la tarea 14 y el
  recorrido lo prueba el E2E de la tarea 17.
- [ ] **Paso 2.** Implementar la hoja y los puntos de entrada.
- [ ] **Paso 3.** `pnpm type-check` y `pnpm lint` en verde.
- [ ] **Paso 4.** Prueba manual en `pnpm dev` con el interruptor encendido:
  cada punto de entrada abre la hoja y, tras cambiar, se aterriza en el mismo
  chat como B.
- [ ] **Paso 5. Commit.** `git add` de los archivos tocados y
  `git commit -m "feat(chat): en el chat de otra cuenta, vender, reportar y el perfil piden cambiar"`.

### Tarea 17: CI, E2E y revisión visual

**Archivos:**

- Modificar: `.github/workflows/security.yml`.
- Crear: `apps/web/tests/bandeja-unificada.spec.ts`.

- [ ] **Paso 1. CI (6.1).** Después de «Actividad diaria del proxy» se agrega el
  paso «Cuentas y chat multicuenta», con:
  - `cd apps/web && node --import tsx --test "lib/cuentas/*.test.ts" "lib/chat/*.test.ts" "lib/chat/nucleos/*.test.ts"`
  - `pnpm exec tsx --test scripts/test-chat-como-server.ts`

  `saneo-chat-como.test.ts` ya entra por el patrón de `lib/observability`.
- [ ] **Paso 2. E2E (6.2).** Proyecto `mobile`, a 375×812. Reutiliza los
  ayudantes de `tests/cuentas.spec.ts` para meter B a la bóveda. La suite corre
  dos veces, con el interruptor en `1` y sin él: son dos arranques de
  `pnpm dev`, porque `NEXT_PUBLIC_*` se fija al arrancar. Cada caso se salta
  según el valor y según qué cuentas existan.
  - **Apagado:** `/chat` queda igual que hoy, sin filtros, y un chat ajeno da
    404.
  - **Bandeja con A y B:** muestra los filtros «Todas», «A» y «B», y las filas
    de B empiezan con «Para <B> · ».
  - **Con la tercera cuenta, sin escribir en el chat:** abrir el chat de B con
    C desde la bandeja y quitar B desde la hoja con ese chat abierto. Aparece
    el aviso `CUENTA_YA_NO_ESTA`.
  - **Con la tercera cuenta y el OK de escritura:**
    - Contestar como B: se ve «Respondes como <B>», el mensaje aparece y sigue
      ahí tras recargar.
    - Mandar una foto como B.
    - El conteo de B baja al abrir el chat.
    - Ocultar como B.
    - Tocar el avatar o el botón de venta abre «Cambia a <B> para hacer esto»;
      al cambiar se aterriza en el mismo chat como B.
- [ ] **Paso 3. Revisión visual (6.3).** Capturas a 375×812 y a 1280×800 de la
  bandeja, del chat como B y de la hoja para cambiar. Van al PR.
- [ ] **Paso 4. (6.4)** Desde `apps/web`: `pnpm type-check`, `pnpm lint` y
  `pnpm build`, todo en verde. Además, las regresiones locales del paso 3 de la
  tarea 1, iguales que en la línea base.
- [ ] **Paso 5. Commit.**
  `git add .github/workflows/security.yml apps/web/tests/bandeja-unificada.spec.ts`
  y `git commit -m "test(chat): bandeja multicuenta en CI y en el E2E movil"`.

### Tarea 18: Revisión y PR

- [ ] **Paso 1.** Correr la skill `codex-review-loop` hasta su reporte final.
  El pase de seguridad lo hace un solo agente en Fable, sobre:
  - el llavero, el candado y el cliente por cuenta;
  - la identidad Bearer y la ruta;
  - el cascarón y el adaptador.
- [ ] **Paso 2.** Arreglar cada hallazgo crítico con su prueba, y hacer commit.
- [ ] **Paso 3.** `pnpm build` en verde y
  `git push -u origin claude/chat-multicuentas-f05cf9`.
- [ ] **Paso 4. PR a `master`, sin merge.**
  - El cuerpo va en español y lleva el resumen, el plan de pruebas, las
    capturas y la nota de que el interruptor va apagado en producción.
  - Termina con `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
  - Después, `get_status` y `bind_pr` con las herramientas de ccd_pr.
- [ ] **Paso 5.** Con el CI en verde, actualizar la subpágina de Notion
  (📍 Estado y Registro) y la nota compartida.

## Después del PR (Pedro)

- **7.1** Encender el interruptor en Preview de Vercel y probar en el navegador
  del teléfono con 2 o 3 cuentas.
- **7.2** Decidir el merge, encender el interruptor en producción y probar en la
  APK de Android y en iOS.
- **7.3** Revisar Sentry durante 24 h y las conexiones de Realtime en Supabase.
- **7.4** Archivar el change con `/opsx:archive`.

## Decisiones de este plan que la spec no fijaba

Para que Pedro las revise:

- **Errores de validación del núcleo.** La ruta responde 422 con el texto de la
  acción. 400 queda para un cuerpo mal formado.
- **Cuerpo de la ruta:** máximo 16 KB.
- **Refresco forzado.** El llavero acepta `rechazado` para forzar un refresco
  después de un 401. Cubre un reloj desfasado y una sesión revocada.
- **Margen de vida:** 10 s. Un token con menos vida ya cuenta como vencido.
- **`cuentaActiva()` que falla** cuenta como `sin_red`, con la misma espera.
- **Una escritura de tokens que la bóveda rechaza** cuenta como `fuera`: no se
  usan tokens que no quedaron guardados.
- **Ventas en el chat de B.** El panel de operaciones no se carga como B. En su
  lugar va el aviso para cambiar de cuenta, como todo lo que mueve una venta.
- **E2E.** Contestar como B necesita una tercera cuenta de prueba y el OK de
  Pedro para escribir en la base de `.env.local`.
- **Dónde va el plan.** Vive junto a la spec, en
  `openspec/changes/chat-multicuentas/plan.md`, para archivarse con ella.
