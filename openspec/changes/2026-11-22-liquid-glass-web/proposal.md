# Proposal — Liquid Glass web con glisse

## Why

Javier aprobó el 22-nov-2026 (Notion del equipo, página
«2026-11-22-liquid-glass-web-glisse-para-pedro», rastros `LG-WEB-20261122` en
🎨 Diseño y `PLAN-20261122-liquid-glass-web` en Plan Vigente) llevar a la web
el mismo vidrio que la app iOS V6 dibuja de forma nativa (`CromoNativo.swift`).

La app de Google Play (`com.vicino.mx`) carga https://vicinomarket.com en el
WebView de Capacitor (`server.url`), así que desplegar la web la actualiza sin
subir un `.aab` nuevo. Chromium aplica `backdrop-filter: url(#filtro-svg)`, que
es lo que usa glisse para la refracción.

## What

Nueve elementos, con `glisse` 0.5.0 (MIT, `0kzh/glisse`) como receta única del
vidrio:

1. Barra inferior → `<TabBar>`: una cápsula centrada, cinco pestañas con los
   Phosphor de iOS (contorno / relleno activo), sin el botón verde elevado.
2. Header → una cápsula de 44 px con Admin, Rankings, Notificaciones y Menú,
   limpia en reposo y con la lente de glisse al tocar o arrastrar.
3. Ficha de producto → regreso redondo de 44 px + cápsula `[♡ | ⋯]` de 92 × 44,
   fijos bajo el header al hacer scroll, y el `<Menu>` de glisse en `⋯`.
4. Chip de zona sobre el mapa del Home en vidrio. (El buscador «¿Qué buscas
   hoy?» de la spec ya no existe en master: ver design.md.)
5. Mi tienda → círculos `[☰]` `[🏠]` de 44 px y cápsula con el nombre.
6. Sub-tabs de comunidades → `<SegmentedControl>`.
7. FAB `+` de solicitudes y comunidades → círculo de vidrio de 56 px (y el
   estado alargado con reloj cuando no hay cupo para fundar).
8. Modo oscuro y Comunidad privada → `<Switch>` de glisse.
9. Chat e hilos, «iOS 26 Flotante» → cabecera en vidrio y composer flotante:
   botón de fotos en su círculo y cápsula de escribir con el enviar (↑) dentro.

Cero cambios de navegación, rutas, permisos o datos: es piel.
