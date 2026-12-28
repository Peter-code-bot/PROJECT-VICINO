# Prueba de carga

`paginas-publicas.js` abre, sin sesión y con [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/), la portada, buscar, comunidades y una ficha. Sube poco a poco hasta 225 visitas por minuto entre las cuatro y dura cuatro minutos y medio.

## Contra qué

Solo contra pruebas. Se niega a correr:

- contra `vicinomarket.com` y lo que cuelga de él, antes de mandar nada;
- contra cualquier otra dirección (una vista previa, la de Vercel) cuya portada diga que usa el proyecto de producción de Supabase, o que no diga cuál usa. Para saberlo pide la portada una vez.

## Cómo se corre

Desde la raíz del repo, con el entorno de pruebas ya creado (`scripts/staging/crear.mjs`):

```
node scripts/staging/dev-contra-staging.mjs
k6 run -e BASE=http://localhost:3100 scripts/carga/paginas-publicas.js
```

Eso levanta `next dev`, que compila al vuelo: sirve para ver que el guion corre, no para medir. Para tiempos de verdad usa una web compilada (`next build` y `next start`) o una vista previa abierta, siempre con las variables del proyecto de pruebas:

```
k6 run -e BASE=https://la-vista-previa.vercel.app scripts/carga/paginas-publicas.js
```

`-e FICHA=/comida/mi-publicacion` cambia la ficha que se abre.

## Cómo se lee

- `checks`: cada página abrió donde debe. Si baja de 95 %, la prueba se para sola.
- `http_req_duration{pagina:…}`: 95 de cada 100 respuestas en menos de 2.5 s. Es un punto de partida: ajústalo con la primera medición.
- `frenadas_por_el_tope`: debe ser 0. El sitio acepta 300 cargas por minuto y por conexión entre portada, buscar y comunidades, y la prueba se queda abajo. Si sale otra cosa, alguien más usaba esa conexión o el tope cambió.
- `dropped_iterations`: debe ser 0. Si no, el sitio tardó tanto que no se alcanzó el ritmo.

Sin sesión, buscar y la ficha mandan a entrar, y comunidades manda a su pestaña del inicio. Se mide esa vuelta completa; los resultados de una búsqueda y la ficha abierta piden una sesión y no están aquí.
