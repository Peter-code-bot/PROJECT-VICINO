# Proposal: Selector de Radio de Búsqueda y Ajuste de Cerca de ti

> **Archivado el 28-dic-2026.** Está en vivo desde `46c29b0f` (17-jun-2026): el selector de radio, la cookie
> `vicino_radius` y el inicio sin productos de otras ciudades cuando hay una zona elegida. Cambió un punto:
> «Cerca de ti» ya no usa 1 km fijo, sino el radio que eligió la persona (`location-bar.tsx`). No traía
> deltas.

## Problema
Actualmente la pantalla principal usa un radio de 25 km por defecto. Si el usuario no tiene la cookie de ubicación, o si la base de datos falla al cargar productos locales, la aplicación recae (fallback) en mostrar los 150 productos más recientes de toda la plataforma. Esto provoca que usuarios en ciudades como Villahermosa vean productos de Puebla.
Aunado a esto, los usuarios no tienen control sobre qué tan amplio o estricto quieren que sea su feed de productos.

## Solución
1. Añadir un menú desplegable en el modal de **Cambiar ubicación** para escoger el radio de búsqueda (1 km a 50 km).
2. Forzar que la sección "Cerca de ti" utilice estrictamente un radio hiperlocal fijo de 1 km.
3. Eliminar el fallback global en el feed principal: si el usuario configuró su ubicación, nunca se cargarán productos globales, solo los correspondientes al radio establecido.
