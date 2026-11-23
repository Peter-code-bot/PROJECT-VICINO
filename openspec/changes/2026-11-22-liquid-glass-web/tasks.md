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
- [ ] Revisión visual en el Preview (375 px y escritorio, claro y oscuro) con
      el conteo de capas por pantalla.
- [ ] Loop de revisión con Codex.
- [ ] Merge, despliegue de producción, smoke y rollback anotado.
- [ ] Pendiente de dispositivo: probar en el WebView de Android (Play Store) con
      el teclado abierto en `/chat/[id]` y en un hilo, claro/oscuro y «Reducir
      movimiento»; y en la app iOS, que la barra, el header y la ficha nativos
      sigan apareciendo y respondiendo.
