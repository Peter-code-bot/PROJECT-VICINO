# Tasks — Chat multicuentas

> **Estado al 28-dic-2026.** El código está en `master` desde el 22-dic (PR #143, `8f2fc5d4`), detrás de
> `NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA`; el PR se unió con el interruptor apagado. Las secciones 2 a 5 están
> marcadas porque lo que nombran existe en el código, con sus pruebas; hoy no se volvieron a correr. La
> excepción es 5.8: está construido (`chat-window.tsx`), pero no encontré la prueba que pide. 1.1 a 1.4,
> 6.4 y 6.5 eran pasos previos a unir el PR y no dejaron constancia aquí. Lo que falta es de Pedro: 1.5,
> 1.6, 6.2 (la prueba está escrita y necesita sus dos cuentas) y la sección 7. Las casillas de `plan.md`
> son los pasos de cada tarea y no se llevan al día: manda este archivo.

> Cada tarea de código va en TDD: primero la prueba que falla, luego el código
> y luego todo en verde. Las referencias `archivo:línea` de `design.md` son de
> `master` en `df021126`; la tarea 1.1 las vuelve a confirmar.
>
> Lo que sigue a este change (fase 1b, fase 2 `avisos-todas-las-cuentas`, (b)
> y los huecos de seguridad del chat que ya existían) va en changes propios.
> Ver `proposal.md` y `design.md`.

## 1. GATE 0 — antes de tocar código

- [ ] 1.1 `git fetch origin master` y rebase de `claude/chat-multicuentas-f05cf9`. Si `master` cambió `chat-window.tsx`, `chat/actions.ts`, `chat/[id]/page.tsx`, `lib/chat-list-data.ts`, `lib/cuentas/` o `lib/realtime/` desde `df021126`, actualizar las referencias de `design.md` antes de seguir.
- [ ] 1.2 `pnpm install` en el worktree y línea base en verde: `pnpm type-check`, `pnpm lint`, `scripts/test-s04b-server.ts`, las suites de `.github/workflows/security.yml` y `lib/cuentas/*.test.ts`. Anotar cualquier prueba que ya falle antes de tocar nada.
- [ ] 1.3 Leer lo que el diseño da por hecho y anotar en `design.md` lo que lo contradiga: `chat/[id]/layout.tsx`, `hooks/use-cuentas.ts`, `hooks/use-visible-chat-read.ts`, `lib/realtime/recuperacion-conexion.ts`, quién llama hoy a `iniciarPausaNativa`, qué registran en `/chat/[id]` las métricas de navegación del commit `51639e53` y cómo navega la hoja «Cuentas» tras un cambio.
- [ ] 1.4 Confirmar el soporte de `navigator.locks` en los objetivos (Android `minSdk` 24 con WebView actualizado, iOS desde 15.0) y que el mutex por pestaña basta en iOS 15.0 a 15.3.
- [ ] 1.5 Pedro confirma en el panel de Supabase, en solo lectura, la rotación activa, el reuso de 10 s y que no hay límite de vida ni de inactividad de sesión (T-03 de CUENTAS). Anotar el resultado en `design.md`.
- [ ] 1.6 Pedro crea dos cuentas de prueba para el E2E y pone sus credenciales en `apps/web/.env.local`. La sesión no abre ese archivo.

## 2. Candado y llavero (TDD)

- [x] 2.1 `expDeJwt(token)` en `lib/cuentas/jwt.ts`, con pruebas: token válido, sin `exp` y malformado.
- [x] 2.2 `lib/cuentas/candado.ts` con `conCandadoDeCuenta(userId, tarea)` sobre `navigator.locks` y el mutex por pestaña de respaldo, que avisa a Sentry como `warning` y sin tokens. Pruebas: exclusión por cuenta, cuentas distintas no se esperan, respaldo sin `navigator.locks`, el candado se suelta si la tarea falla.
- [x] 2.3 `refrescarSesion(tokens)` en `lib/cuentas/sesion-aislada.ts`: refresco forzado dentro de `enSerie`, tope de 35 s y `olvidar()` al final. Pruebas de `ok`, `credencial` y `red`, incluido el tope.
- [x] 2.4 `lib/cuentas/llavero.ts` con `token(userId)` según D3. Pruebas con reloj, bóveda y auth falsos: token fresco sin red ni candado; refresco dentro del candado con relectura; un solo vuelo por pestaña; otra pestaña ya refrescó; nunca refresca la cuenta activa; no refresca con un cambio en curso; 4xx quita la cuenta y emite `vencida`; red, 5xx, 429 y tope conservan la cuenta y reintentan a los 30 s, 1, 2 y 5 min; sin poder refrescar, devuelve el token si aún vive y lanza si ya venció; nunca devuelve `null`.
- [x] 2.5 `lib/cuentas/cambio.ts`: `cambiarACuenta` y `aplicarCuenta` toman el candado de B del paso 3 al 6 y releen B dentro. `cierre.ts` y `cuentas-guardadas-section.tsx` toman el candado de cada cuenta al revocarla, una a la vez. Pruebas: el cambio espera al llavero y aplica los tokens releídos; el llavero no refresca B mientras el cambio tiene su candado; `cambio.test.ts` sigue en verde.
- [x] 2.6 `lib/cuentas/cliente-de-cuenta.ts`: `clienteDeCuenta(userId)` memorizado, con la opción `accessToken`, y `soltarClienteDeCuenta(userId)`. Prueba: si el llavero lanza, la petición falla y nunca sale solo con la anon key.

## 3. Núcleos del chat y ruta Bearer (TDD)

- [x] 3.1 Mover la consulta de `getChatList` a `lib/chat/lista-core.ts`. `lib/chat-list-data.ts` sigue `server-only` y la reexporta. Sin cambio de comportamiento.
- [x] 3.2 Mover la carga de `chat/[id]/page.tsx` a `lib/chat/cargar-chat.ts`. Sin cambio de comportamiento.
- [x] 3.3 Extraer `lib/chat/nucleos/{enviar,marcar-leido,ocultar,anteriores,no-leidos}.ts`. Las acciones de `chat/actions.ts` quedan como envolturas: cookie, rate limit, núcleo y `revalidatePath`. `scripts/test-s04b-server.ts` sigue en verde sin cambiar lo que comprueba.
- [x] 3.4 `lib/chat/identidad-bearer.ts`. Pruebas: sin encabezado, con un esquema distinto de `Bearer`, con token malformado, vencido o revocado (`getUser` falla) responde 401; nunca lee cookies, aunque vengan.
- [x] 3.5 `app/api/chat/como/route.ts` según D8: `Origin`, Zod con unión por `accion`, rate limit con las mismas llaves que las acciones y el núcleo; sin `revalidatePath` ni la cookie `vicino_data_revision`. Prueba de servidor en `scripts/test-chat-como-server.ts`: 401, 403, 400, 429 y 200; el autor del mensaje es la cuenta del token; saneo de HTML, límite de 2000 caracteres y prefijo de adjuntos iguales que en la acción.
- [x] 3.6 Prueba del saneo de Sentry: ni el encabezado `Authorization` ni el cuerpo de `/api/chat/como` llegan a un evento.

## 4. Bandeja unificada

- [x] 4.1 `bandejaUnificadaActiva()`, que lee `NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA`. Prueba: apagado, no se crea ningún cliente por cuenta ni corre el llavero.
- [x] 4.2 `lib/chat/bandeja.ts` con `unirBandeja`. Pruebas: orden por `updated_at`, etiqueta por cuenta, llave `<cuenta>:<chatId>`, un chat entre dos cuentas del teléfono sale una vez (D12), y suma de no leídos por cuenta y en total.
- [x] 4.3 `bandeja-unificada.tsx`, `filtros-cuentas.tsx` y `etiqueta-cuenta.tsx`. `chat/page.tsx` monta la bandeja solo con 2 o más cuentas y el interruptor encendido; con una cuenta, la lista de hoy sin cambios.
- [x] 4.4 Avisos por cuenta: «La sesión de <B> venció. Vuelve a entrar.» y «No pudimos cargar los chats de <B>. Reintentando.». Las filas de A se quedan.
- [x] 4.5 Realtime de las cuentas dormidas según D13: canales solo después del primer token, pausa nativa y de pestaña oculta, recuperación con `reintentar` y relectura al volver.
- [x] 4.6 `hooks/use-no-leidos-cuentas.ts`. El globo de Chat suma todas las cuentas y la hoja «Cuentas» muestra los no leídos de cada dormida (D14). Ninguna etiqueta nueva termina en «sin leer».

## 5. El chat de otra cuenta

- [x] 5.1 `components/chat/cuenta-del-chat.tsx`, cuyo valor por defecto es el comportamiento de hoy. `chat-window.tsx` toma el cliente y las acciones del contexto. Las pruebas de la cuenta activa no cambian.
- [x] 5.2 Cascarón `chat/[id]/chat-de-otra-cuenta.tsx` y el cambio en `chat/[id]/page.tsx` según D9: pista en `sessionStorage`, sondeo con cada cuenta guardada y, si ninguna participa, la lista de chats con su aviso, igual que con el interruptor apagado.
- [x] 5.3 Adaptador de acciones hacia `/api/chat/como` con `credentials: "omit"`. `use-visible-chat-read.ts` manda `leer` por la ruta cuando el chat es de otra cuenta.
- [x] 5.4 «Respondes como <cuenta>» en el encabezado, con 2 o más cuentas, y «Escribe como <B>…» en la caja.
- [x] 5.5 Fotos como B en `chat-media/<chatId>/<B>/…` y firmas con el cliente de B.
- [x] 5.6 `hoja-cambiar-para-actuar.tsx`: venta, intención, producto, reportar y el avatar o el nombre del otro en el encabezado piden cambiar a B, y tras el cambio se vuelve al mismo chat con B activa. En el chat de A, el avatar sigue llevando a `/vendedor/<id>`.
- [x] 5.7 Casos de borde: B sale de la bóveda con su chat abierto («Esa cuenta ya no está en este teléfono.») y B pasa a ser la activa (recarga a la página normal). En los dos se llama a `soltarClienteDeCuenta`.
- [ ] 5.8 Métricas según D15: el cascarón no emite visitas, con una prueba que lo fija.

## 6. Calidad y PR

- [x] 6.1 `.github/workflows/security.yml` corre las pruebas nuevas, `scripts/test-chat-como-server.ts` y `lib/cuentas/*.test.ts`.
- [ ] 6.2 E2E local `tests/bandeja-unificada.spec.ts` (Playwright, proyecto `mobile`, 375×812) con las dos cuentas de prueba: bandeja, contestar como B, foto, leído, ocultar, pedir el cambio para vender y al tocar el avatar, e interruptor apagado.
- [x] 6.3 Revisión visual a 375×812 y a 1280×800, con capturas para el PR.
- [ ] 6.4 `pnpm type-check`, `pnpm lint` y `pnpm build` en verde.
- [ ] 6.5 `codex-review-loop` hasta su reporte final. El pase de seguridad (llavero, ruta Bearer y cascarón) lo hace un solo agente en Fable.
- [x] 6.6 PR a `master` sin merge, con el interruptor apagado en producción y el CI en verde.

## 7. Prueba en el teléfono y encendido (Pedro)

- [ ] 7.1 Pedro enciende el interruptor en Preview de Vercel y prueba el preview en el navegador de su teléfono con 2 o 3 cuentas.
- [ ] 7.2 Pedro decide el merge y enciende el interruptor en producción. Prueba en la APK de Android y en iOS.
- [ ] 7.3 Revisar Sentry durante 24 h y las conexiones de Realtime en el panel de Supabase, sin errores nuevos del chat.
- [ ] 7.4 Archivar el change con `/opsx:archive`.
