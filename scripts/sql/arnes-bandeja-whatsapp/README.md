# Arnes de la bandeja de WhatsApp

Ejecuta `supabase/migrations/20261217100000_bandeja_whatsapp.sql` completa, y encima las
migraciones que la cambian despues (la lista `POSTERIORES` de `arnes.mjs`), hasta la ultima: lo
que se prueba son las funciones de hoy. Si otra migracion vuelve a escribir una de ellas y no
esta en esa lista, una comprobacion falla y dice cual falta. Corre en un
PostgreSQL embebido (PGlite, `@electric-sql/pglite` con pgcrypto, devDependency de la
raiz del repo) imitando lo minimo
de Supabase que la migracion toca (roles `anon`/`authenticated`/`service_role`,
`auth.uid()`, `vault.decrypted_secrets`, `extensions.hmac`, `has_role`, `profiles`,
`user_roles`, `audit_log`, `cron.job`, la publicacion `supabase_realtime`) y ejercita los RPC bajo roles
reales con `SET LOCAL ROLE` + `request.jwt.claims`.

Existe porque `scripts/db-probe.mjs` no acepta PL/pgSQL (rechaza la palabra END) y
`scripts/apply-migration.mjs --dry-run` solo imprime: sin esto, los seis RPC no se
pueden ejercitar antes de produccion.

```bash
pnpm install   # el del repo; no hace falta instalar nada aparte
node scripts/sql/arnes-bandeja-whatsapp/arnes.mjs
```

Corre en memoria (sin puerto ni carpeta de datos), imprime una linea `ok`/`FALLO` por comprobacion y sale con 0 solo si
todo esta en verde. No tiene nada que ver con produccion ni lee ningun `.env`.

Las comprobaciones cubren: privilegios y RLS, firma valida/invalida/mal formada
(P0401), cuerpo no JSON y con U+0000, duplicados por cuerpo y por wamid, contactos
que no son array, timestamps del futuro, avisos fuera de orden, numero no conectado
(evento recortado), aislamiento entre dos negocios y el admin, quien no ensena su numero, lo que se contesta desde
el telefono, lo editado y lo eliminado, preparar/cerrar envio,
estados que no retroceden y estados huerfanos (carrera con cerrar_envio, y que los dos
lados toman el mismo candado), ventana de 24 h, ritmo, cuenta suspendida, marcar leida, pausa (solo admin; sigue recibiendo, no responde),
desconectar un canal (cascada), FK compuestas, las cuatro purgas y que borrar el
perfil del negocio (lo que hace `delete_user_data` al final) no deja nada de su bandeja.

Tres partes tienen ademas su propia prueba, con todos los casos: quien no ensena su numero
(`pnpm exec tsx scripts/test-whatsapp-sin-numero-sql.ts`), lo que se contesta desde el
telefono, lo editado y lo eliminado (`pnpm exec tsx scripts/test-whatsapp-telefono-sql.ts`), y los
avisos guardados cuando se quita un numero o se borra una conversacion
(`pnpm exec tsx scripts/test-borrar-avisos-de-whatsapp-sql.ts`).

Hasta el 16-dic-2026 usaba `embedded-postgres` + `pg`, instalados aparte con npm.
