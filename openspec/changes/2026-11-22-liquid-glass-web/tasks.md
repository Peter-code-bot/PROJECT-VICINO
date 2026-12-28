# Tasks — Liquid Glass web con glisse

> Rama `feat/liquid-glass-web-20261122`, desde `master` `6dbb0031` (merge de
> #87). Lo hizo Pedro con Claude el 22-nov-2026.

- [x] Leer la spec y los rastros en el Notion del equipo.
- [x] Comprobar glisse (licencia, tamaño, SSR, CSP, WebKit, movimiento y
      transparencia reducidos) y fijarlo en 0.5.0; `osv-scanner` sin avisos nuevos.
- [x] Tema: `next-themes` con `attribute={["class","data-theme"]}` y
      `theme-init.js` fijando `data-theme` antes del primer pintado.
- [x] 1 Barra inferior · 2 Header · 3 Ficha · 4 Chip de zona · 5 Mi tienda ·
      6 Sub-tabs · 7 FAB · 8 Interruptores · 9 Chat e hilos.
- [x] Contrato con `CromoNativo.swift` intacto y con prueba en la CI.
- [x] type-check, lint y pruebas (`components/vidrio/vidrio.test.tsx`).
- [x] Revisión visual (375 px y escritorio, claro y oscuro) con el conteo de
      capas por pantalla. Se hizo en producción: el login del Preview
      redirige a producción.
- [x] Loop de revisión con Codex.
- [x] Merge, despliegue de producción, smoke y rollback anotado (#111 y #112,
      que puso `:root` delante de cada selector).
- [ ] Pendiente de dispositivo: probar en el WebView de Android (Play Store) con
      el teclado abierto en `/chat/[id]` y en un hilo, claro/oscuro y «Reducir
      movimiento»; y en la app iOS, que la barra, el header y la ficha nativos
      sigan apareciendo y respondiendo.

## Corrección del chat (Pedro, 22-nov)

> Rama `fix/chat-vidrio-20261122`, desde `master` `fdb80066`. Detalle en
> `design.md`.

- [x] Sin cabecera global dentro de una conversación; `/chat` la conserva.
- [x] Sin la línea verde de foco en el campo de escribir del chat.
- [x] Cápsula del header con vidrio de verdad y rellenos más ligeros en el
      header y la barra, claro y oscuro.
- [x] Pruebas en `components/vidrio/vidrio.test.tsx`.
- [x] Revisión a 375 px en claro y oscuro, Codex, merge y producción (#115).
- [ ] Que Pedro decida si el hilo de una publicación va como el chat (sin
      cabecera y sin la línea verde en su composer).

## Corazones de las tarjetas sin vidrio (22-nov)

> Rama `fix/corazones-sin-vidrio-20261122`, desde `master` `b062cdf`. PR #116.
> Detalle en `design.md`.

- [x] Sin `backdrop-blur` en los corazones de `ProductCard` y de
      `FavoritoInactivoCard`; el negro del corazón sin guardar, al 55 %.
- [x] Pruebas en `components/vidrio/vidrio.test.tsx`.
- [x] Revisión a 375 px en claro y oscuro con el conteo de capas, en el
      Preview (capturas en `capturas/`).
- [x] Loop de revisión con Codex.
- [x] Merge y producción, con el OK de Pedro (en `master` desde el 15-dic, `4788cfa3`).
- [ ] Decidir aparte el vidrio del feed «Siguiendo» (`StorePost` y
      `FavoriteButton`) y el de la tira de rankings si se llena.
