# Design — Liquid Glass web con glisse

## glisse 0.5.0, comprobado antes de instalarlo (22-nov-2026)

- Existe tal cual: npm `glisse` y GitHub `0kzh/glisse` (MIT, creado el 23-oct,
  último push el 13-nov). Sin dependencias; `react` y `react-dom` >= 18 como
  peer. `dist/index.js` pesa ~100 KB sin minificar y la hoja ~27 KB.
- Versión fijada exacta en 0.5.0, la de la spec. La 0.6.0 (13-nov) tiene la
  misma API y mejora el canto en WebKit: queda como siguiente paso opcional.
- Next 16 / React 19 / SSR: el bundle empieza con `"use client"` y la única
  acción a nivel de módulo (inyectar su `<style>`) va protegida con
  `typeof document`. La hoja se importa además en `app/layout.tsx` para que
  venga en el HTML: sin eso la barra se pintaba sin estilos hasta hidratar.
- CSP (hoy en Report-Only): inyecta un `<style>` (lo cubre `style-src
  'unsafe-inline'`) y usa `data:` para el canto y los mapas de desplazamiento
  (lo cubre `img-src data:`). No hace peticiones de red.
- WebKit (Safari, iOS) y Firefox no aplican filtros SVG al fondo: glisse lo
  detecta por user agent y deja el desenfoque y el canto iluminado.
- `prefers-reduced-motion`: los resortes de glisse saltan al final. glisse no
  atiende `prefers-reduced-transparency` ni `prefers-contrast`: los cubre
  `globals.css` (sección LIQUID GLASS) con superficie opaca, como `.vidrio`.
- `osv-scanner` sobre el lockfile: los mismos 14 avisos que master (fast-uri,
  glob, next, serialize-javascript…); glisse no añade ninguno.

## El contrato con la app iOS

La app iOS carga la misma web y `CromoNativo.swift` OCULTA la barra, las
acciones del header y los controles de la ficha para dibujar los suyos,
leyendo el DOM. Si el marcado cambia, no falla nada: lo nativo desaparece. Se
conserva:

- Barra: `nav[aria-label="Navegación principal"]` con `a[id^="nav-"]`,
  `aria-label`, `aria-current="page"` y el badge `span[aria-label$="sin leer"]`
  DENTRO del enlace. Sin la clase `liquid-nav-fab` (ya no hay botón central),
  la app nativa ordena las pestañas como vienen: Vender queda en medio.
- Header: `header a[aria-label="Panel de admin"|"Rankings"|"Notificaciones"]`
  y `header button[aria-label="Menú de cuenta"]` con el mismo padre. La cápsula
  de glisse lleva `data-cromo-cabecera` para que en iOS no quede su vidrio
  vacío debajo del nativo.
- Ficha: `[data-cromo-galeria] button.regresar-flotante` (la clase se conserva
  como marca; el material lo pone glisse), `button[aria-pressed]` y
  `button[aria-label="Mas opciones"]` dentro del padre del regreso. La app
  abre el menú con un `pointerdown` sintético (así abría el de Radix): el
  contenedor del `<Menu>` lo traduce a `click`, y la tarjeta del menú se hace
  visible dentro de la fila oculta (`[data-cromo-fila] .lg-menu-card`). Como la
  fila ya no se va con el scroll, se anula el `translateY` con que el puente
  la seguía.
- Menú de cuenta: el interruptor de tema es `h3 ~ div button` y su estado se
  lee con `/\bbg-primary\b/`: el `<Switch>` lleva la marca `cromo-bg-primary`
  cuando está encendido (no es una utilidad de Tailwind; no pinta nada).

`components/vidrio/vidrio.test.tsx` comprueba este marcado en la CI.

## Tope de 3 capas por pantalla

Cada `backdrop-filter` obliga a recomponer lo de detrás en cada fotograma.
Solo desenfoca lo que flota sobre contenido que se mueve (barra inferior, FAB,
controles de la ficha, chip sobre el mapa, composer del chat y del hilo, Mi
tienda). El vidrio que va sobre el fondo liso lleva `.vidrio-plano`: mismo
material sin desenfoque (sub-tabs, cabecera del chat; el header también, hasta
la corrección de abajo). Por lo mismo, la barra del header deja su
`backdrop-blur`.
`lib/vidrio/capas.ts` cuenta las capas; la revisión visual lo midió en el
Preview por pantalla.

## Corrección de Pedro del 22-nov: chat y cápsula del header

- Dentro de una conversación (`/chat/[id]`) no hay cabecera global: `Header`
  devuelve `null` con la misma regla que ya escondía la barra inferior
  (`esConversacion`). La cabecera de `ChatWindow` ya dejaba el área segura de
  arriba. En la app iOS el puente no encuentra acciones y esconde su cápsula.
  La lista de chats (`/chat`) conserva el header.
- El campo de escribir del chat ya no enseña el anillo verde del
  `:focus-visible` global (`.campo-sin-anillo`); el resto de los formularios lo
  conserva. El composer compacto del hilo queda igual hasta que Pedro decida.
- La cápsula del header «se veía muy blanca»: deja de ser plana y el header
  pasa a un fondo opaco solo bajo la barra de estado y el logo
  (`.cabecera-fondo`), así que el contenido pasa por detrás de la cápsula y su
  vidrio lo desenfoca, como la barra inferior. Relleno: header 36 % de blanco
  (oscuro: gris 40 %), barra 50 % (52 %), contra el 60 % (62 %) de glisse. Con
  «Reducir transparencia» o «Aumentar contraste» el header vuelve a ser opaco.
- Capas: ahora la cápsula del header cuenta. Home = barra + chip de zona +
  cápsula = 3 de vidrio de glisse. En el hilo de una publicación ya hay 3
  (barra, fotos y composer), así que ahí la cápsula sigue plana
  (`esHiloDeComunidad`).
- Ojo, medido en producción a 375 px antes de este cambio: los corazones de
  favoritos de las tarjetas de producto (`components/product/product-card.tsx`,
  `backdrop-blur-md`, anteriores a esta spec) también desenfocan, y en la
  primera pantalla del Home suman 2 capas más (había 4; con la cápsula, 5).
  Decidir aparte si pierden el desenfoque; aquí no se tocan.

## Decisiones donde la spec no encajaba con master

- La spec se escribió sobre `4b6be862` (16-sep); master llevaba 289 commits
  más. El buscador «¿Qué buscas hoy?» ya no existe en el Home: el elemento 4 se
  aplicó al chip de zona que flota sobre el mapa del Home
  (`location-map-preview.tsx`). El de `/mapa` va sobre la página y conserva su
  estado «elegido».
- Chat: la cabecera no flota sobre los mensajes. Entre ella y la lista viven el
  formulario de Confirmar venta, el selector de producto y el Historial, que no
  deben irse con el scroll. Las burbujas sí pasan por detrás del composer.
- «Confirmar venta» y el enviar (↑) van en la tinta del vidrio, no en el verde
  de marca: la spec prohíbe verde dentro del vidrio.
- Los interruptores usan el verde del sistema de iOS (el de glisse), el mismo
  que el `UISwitch` de la hoja nativa.
- El badge de pendientes de las sub-tabs pasa a rojo y en línea: glisse dibuja
  la etiqueta dos veces y un número en la esquina caería en otro sitio.
- Dueño de la ficha: el menú suma «Compartir» (la spec lista Compartir,
  Editar, Reportar y Eliminar) y conserva «Mostrar/Ocultar publicación».
- Los iconos del header son dibujos propios: la licencia de SF Symbols solo
  permite usarlos en plataformas de Apple.
- `SellerBackButton` (texto «← Regresar» dentro de las páginas de Mi tienda) no
  cambia: la spec no le asigna diseño.
