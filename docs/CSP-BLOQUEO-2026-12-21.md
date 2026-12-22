# La política de contenido (CSP) pasa de avisar a bloquear (21-dic-2026)

Rama `fix/csp-bloqueo-20261221`. Es la T-34 de `openspec/changes/2026-10-13-cambio-de-cuenta`.

## Qué cambia

La política vive en `apps/web/next.config.ts` y va en todas las rutas. Hasta ahora solo avisaba a
Sentry. Desde este cambio, lo que venga de un sitio que no esté en la lista **no carga**, y
producción sigue avisando a Sentry de cada bloqueo.

Tres ajustes van con el cambio:

1. **El service worker deja de volver a pedir lo de otros sitios.** next-pwa repetía con `fetch()`
   todo lo ajeno, y el navegador mide ese `fetch` contra `connect-src` aunque sea una foto. De ahí
   salían los avisos de las fotos de Google y del traductor de Chrome. Ahora solo atiende las fotos
   y videos de Supabase.
2. **Entran en la lista** `capacitor://localhost` (el video que prepara la app del iPhone) y lo que
   Apple documenta para MapKit y faltaba: `blob:` en `connect-src`, y `*.apple-mapkit.com` en
   `worker-src` y `frame-src`. En desarrollo entra también un Supabase en la misma máquina, solo si
   `NEXT_PUBLIC_SUPABASE_URL` apunta a él. El 22-dic-2026 salió `capacitor://localhost`: el iPhone
   no deja que una página `https` lea esa dirección, con permiso o sin él, y el video llega por el
   puente de la app.
3. **`/pagar` ya no lleva una política propia.** Dos reglas con la misma cabecera no se suman, gana
   la última: la suya habría quitado la completa. La global ya trae `frame-ancestors 'none'`.

## Cómo se comprobó

Con un build de producción servido en local como si fuera `vicinomarket.com`: Chrome, sesión iniciada,
datos inventados y el service worker instalado.

| Pantalla | Con el bloqueo puesto | ¿Llega el aviso a Sentry? |
| --- | --- | --- |
| Inicio | Carga la foto de Google de la cuenta | Sí |
| Lista del chat | Carga | Sí |
| Chat | Se ven las fotos, conecta en vivo y sube una foto | Sí |
| Mapa | Comprobado aparte, abajo | Sí |
| Cámara (verificación) | Vista previa y subida de la foto | Sí |
| Publicar | Prepara una foto y un video | Sí |
| Pago | Sale el formulario de tarjeta de Stripe completo | Sí |

Para el aviso, cada pantalla pidió a propósito una imagen de un sitio ajeno: no cargó, y el informe
llegó con la dirección de esa pantalla. El buzón era local, no el Sentry de verdad.

- **Mapa.** Apple pide un token que solo da producción y con sesión. Se miró ahí, sin tocar nada: con
  la política que hoy solo avisa, el mapa, la lista del chat, verificación y publicar dieron cero
  avisos. La nueva es esa misma más cuatro permisos, sin quitar ninguno.
- **Las demás rutas.** 89 visitas, con sesión, como administrador y sin sesión: cero bloqueos.
- **El día del despliegue.** Un navegador con el service worker anterior carga todo antes y después
  del relevo. Al volver atrás, también.
- **Si solo se hubiera cambiado el nombre de la cabecera,** no habrían cargado las fotos de Google ni
  el script de Stripe: la pantalla de pago se quedaba sin formulario.

## Para añadir un sitio

1. Mira qué directiva lo mide: un script, `script-src`; una imagen, `img-src`; un `fetch` o un
   websocket, `connect-src`; un marco, `frame-src`.
2. Añádelo a esa línea en `next.config.ts`, con `https://` y sin ruta.
3. Añade el caso en `apps/web/lib/security/politica-de-contenido.test.ts`, en la lista `usa`.

Tiene que ir en el mismo cambio que estrena el servicio: sin eso no carga en producción. En Sentry
se ve como «Blocked '…' from '…'».

## Para volver atrás

- **Al momento, sin código:** en Vercel, proyecto `vicinomarket` → Deployments → el despliegue
  anterior → Instant Rollback.
- **Con código:** revertir el commit de unión del PR y dejar que despliegue. La cabecera se calcula
  en el build: no hay una variable que la apague.

En los dos casos la página nueva ya llega sin bloqueo. El service worker instalado conserva la
política con la que llegó hasta su siguiente actualización, y no estorba: solo pide cosas propias y
de Supabase, que caben en las dos.

## Lo que no cubre

- `script-src` conserva `'unsafe-inline'` y `'unsafe-eval'`. Un script inyectado dentro de la propia
  página sigue corriendo; lo que se cierra es cargar código, marcos o conexiones de otros sitios.
  Quitarlos (con nonce) es la tarea I8.
- No se ha probado en un teléfono de verdad. El 22-dic-2026, ya bloqueando en producción, se abrió en
  WebKit como iPhone, en la app de iPhone (simulador, iOS 26.5) y en la de Android (emulador,
  Android 16): inicio, ficha con galería y video, perfil con foto de Google, mapa de Apple,
  registro, entrar y los plugins. No se bloqueó nada de la app.
- En las vistas previas deja de cargar la barra de comentarios de Vercel (`vercel.live`). Hoy no
  tiene ningún hilo.
