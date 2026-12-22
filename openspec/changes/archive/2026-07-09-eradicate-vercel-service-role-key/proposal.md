# Proposal -- Eradicate SUPABASE_SERVICE_ROLE_KEY from the Vercel runtime

> **Archivado sin completar el 22-dic-2026.** Este change no se terminó: se archiva porque
> su meta dejó de estar en pie. La premisa («exactly TWO consumers») ya no describe el
> repo: el 22-dic-2026 eran **27 archivos** de `apps/web` los que importaban el cliente
> administrador. A la pregunta de si la meta seguía (que ningún código del runtime de
> Vercel use `SUPABASE_SERVICE_ROLE_KEY`), Pedro contestó «Ya no» el 22-dic-2026.
>
> - **Quedó hecho:** la Subfase 1. El botón de eliminar cuenta llama a
>   `/api/account/delete`; está en `master` desde el 9-jul-2026 (commit `aa601e01`).
> - **No se hizo y ya no se persigue:** la Subfase 2 (FASE C de `tasks.md`) y borrar
>   `apps/web/lib/supabase/admin.ts`.
> - **Sus deltas no se fusionaron en `openspec/specs/`.**
>   `specs/service-role-isolation/spec.md` se queda aquí como registro; no es una spec
>   vigente.
> - **La regla vigente** sobre la service role está en
>   [`openspec/project.md`](../../../project.md) (sección 2, fila Backend).
>
> El inventario, la pregunta y la respuesta están al final, en
> [«Inventario real al 22-dic-2026 y pregunta para Pedro»](#inventario-real-al-22-dic-2026-y-pregunta-para-pedro).
> Lo de abajo se conserva tal cual, como registro del 9-jul-2026.

## Why

Exactly TWO consumers of `createAdminClient()` (`apps/web/lib/supabase/admin.ts`, which
reads `process.env.SUPABASE_SERVICE_ROLE_KEY!`) live in the Vercel runtime, where that
key does NOT exist (confirmed: Vercel env only carries the NEXT_PUBLIC_* set). Both crash
at runtime with the same silent-collapse pattern as the onboarding saga's "Obstaculo 4":

1. **`deleteAccount()`** (`apps/web/app/(marketplace)/configuracion/actions.ts:14-15`) --
   the "Eliminar mi cuenta" button in `/configuracion` calls this Server Action, which
   instantiates the admin client and calls `auth.admin.deleteUser`. With the key missing,
   the action throws and the user cannot delete their account. Impact:
   - **Active violation of Apple App Store Guideline 5.1.1(v)** -- VICINO iOS IS published
     (confirmed by Pedro, July 2026; `openspec/project.md` is stale marking it as prep).
     Apps offering account creation MUST offer working in-app account deletion.
   - **LFPDPPP (ARCO) exposure**: a visible production button that fails, while the public
     page `/eliminar-cuenta` (the Google Play Data-deletion URL) promises "Opcion 1 --
     Desde la app ... eliminados de inmediato". The documentation promises a flow that
     does not work.
   - **Blocker for the pending Google Play launch** (Data deletion policy requires working
     in-app deletion plus the web URL).
   - Even if the key existed, this action is WRONG: it skips `delete_user_data`
     (relational data) and storage cleanup entirely.
2. **Admin verifications panel** (`apps/web/app/admin/verifications/page.tsx:57`) -- uses
   the same admin client to generate signed URLs for INE/selfie verification docs. With
   the key missing, `createClient(url, undefined)` throws and the page render crashes.

The correct account-deletion circuit ALREADY EXISTS, orphaned but live:
- Edge Function `delete-account` (`supabase/functions/delete-account/index.ts`) --
  DEPLOYED and verified alive (OPTIONS 200 / POST-noauth 401, probes 2026-07-09). The
  service-role key lives in Supabase Function secrets (`Deno.env.get`), never in Vercel.
  It runs the three layers: `delete_user_data` RPC -> storage cleanup (5 buckets) ->
  `auth.admin.deleteUser`.
- API route `apps/web/app/api/account/delete/route.ts` -- validates the `ELIMINAR`
  confirmation server-side and forwards the caller's JWT to the Edge Function.
  **Zero callers today.**

Git archaeology: commit `8b382d2` ("feat: account deletion (Google Play Data Safety
compliance)") built the correct circuit and wired the button to it. Commit `962b5e8`
("feat: eliminar cuenta, fix FK cascades, remover netlify") later REWIRED the button to
the broken admin-client action -- the regression this change reverts. The fix is to
RECONNECT, not to build.

## What

Two subphases, one guiding thread: after this change, **ZERO code in the Vercel runtime
needs `SUPABASE_SERVICE_ROLE_KEY`** -- the house rule "Service Role solo en Edge
Functions, jamas en cliente" (`openspec/project.md`) is left with no live exceptions.

- **Subfase 1 (deleteAccount)**: rewire `DeleteAccountSection` back to
  `fetch('/api/account/delete')` (restores the `8b382d2` pattern) and eradicate the
  broken `deleteAccount()` action plus its `createAdminClient` import. Redeploy the Edge
  Function to guarantee the deployed version includes the avatars-bucket fix (`4a2d5a1`).
- **Subfase 2 (admin panel)**: remove the key dependency from
  `admin/verifications/page.tsx` via the documented no-key pattern: re-create the storage
  policy `"Admin read verification docs"` on `storage.objects` (the original migration
  `20260429000001` was deleted from the repo as dead code on 2026-06-03 -- it must be
  re-authored) and generate signed URLs with the authenticated admin's user-context
  client.

Each subphase lands as its own commit with independent validation and its own CODEX
review. Deletion semantics are unchanged: **hard-delete with selective anonymization**,
exactly what `delete_user_data` already implements (decision: do not reinvent the schema).

## Scope

### IN
- Subfase 1: rewire button -> API route -> existing Edge Function; delete the broken
  action; Edge Function redeploy (infra step, run by Pedro); e2e smoke via
  `apps/web/scripts/qa-delete-account.mjs`.
- Subfase 2: re-author the admin-read storage policy (Camino 2, Studio) + switch the
  verifications page to the user-context client; validate the panel renders signed URLs.
- Final sweep: confirm `lib/supabase/admin.ts` has zero importers and decide
  delete-vs-keep (report the real grep).

### OUT
- Chat-cascade change (preserving the surviving participant's conversation via SET NULL +
  placeholder) -- future product decision, documented in design.md. Schema untouched.
- MP#07, MP#08, growth/marketing, onboarding (closed and merged).
- Any new deletion semantics (retention windows, soft-delete, etc.).

## Stakeholders

| Role | Person | Responsibility |
|---|---|---|
| Founder, sole deployer | Pedro | Approves design, runs Studio SQL (Camino 2) + Edge Function redeploy, validates, merges ff-only |
| Authoring | Claude Code | OpenSpec, code rewire, policy draft, verification; no deploy, no DB writes |

## Success criteria (objective, measurable)

1. Account deletion works e2e in a prod-like run without `SUPABASE_SERVICE_ROLE_KEY` in
   Vercel: button -> `ELIMINAR` -> API route -> Edge Function -> `delete_user_data` +
   storage cleanup + auth deletion; verified with `qa-delete-account.mjs` and a manual
   flow on 2 viewports (mobile 375x812 + desktop 1280x800).
2. `/admin/verifications` renders signed INE/selfie URLs with NO service-role key in the
   Vercel runtime.
3. `grep -r "SUPABASE_SERVICE_ROLE_KEY" apps/web/app apps/web/lib apps/web/components`
   returns ZERO matches (local seed/QA scripts under `apps/web/*.ts` root and
   `apps/web/scripts/` are dev-tooling and out of the runtime; Edge Functions read it via
   `Deno.env` on Supabase, which is the sanctioned home).
4. `apps/web/lib/supabase/admin.ts` is deleted, or every remaining importer is documented
   with a reason.

## References

- Correct original circuit: commit `8b382d2` (button -> `/api/account/delete` -> Edge Function)
- Regression: commit `962b5e8` (rewired to admin client; same commit shipped
  `20260505000001_fix_delete_user_cascade.sql`, so FK cascades are already sane)
- Relational deletion: `supabase/migrations/20260320000019_account_deletion.sql`
  (`delete_user_data`, SECURITY DEFINER, guard `auth.uid() != target`, anonymizes received
  reviews, `account_deletion_log` with 90-day retention)
- Edge Function: `supabase/functions/delete-account/index.ts` (+ avatars fix `4a2d5a1`)
- Admin no-key pattern: comment block `apps/web/app/admin/verifications/page.tsx:50-56`;
  deleted policy migration `20260429000001` (rls-performance spec follow-ups)
- FASE 0 audit: full FK cascade graph + store/legal analysis (session 2026-07-09)

---

## Inventario real al 22-dic-2026 y pregunta para Pedro

> Sección añadida el 22-dic-2026, contada sobre `master` `c4a706a1`. No cambia nada de lo de
> arriba, que queda como registro del 9-jul-2026. Es solo documentación: no acompaña ningún
> cambio de código.

### Qué cambió desde el 9-jul-2026

- El «Why» parte de «exactly TWO consumers» y `design.md` planea borrar
  `apps/web/lib/supabase/admin.ts` cuando se quede sin importadores. Hoy ese helper tiene
  **27 importadores** en el runtime de `apps/web`: 20 en `app/`, 7 en `lib/` y ninguno en
  `components/`. De los 27, 26 crean el cliente y 1 importa solo el tipo y recibe el cliente
  ya creado.
- La cuenta en `master` a lo largo del tiempo, con el mismo comando: 1 (16-jul) → 2 (31-ago)
  → 6 (30-sep) → 14 (24-oct) → 16 (22-nov) → 20 (17-dic) → 22 (20-dic) → 27 (22-dic).
  Sube casi a diario: antes de usar el número, vuelve a contarlo con el comando de abajo.
- **Subfase 1:** el código ya está en `master` (commit `aa601e01`, del 9-jul-2026). El botón
  llama a `/api/account/delete` y `configuracion/actions.ts` ya no existe. Las casillas B-01
  a B-10 de `tasks.md` siguen sin marcar; los pasos de infraestructura (B-07 a B-09) no se
  pueden comprobar desde el repo.
- **Subfase 2:** no se hizo. `app/admin/verifications/page.tsx` sigue importando el helper.
- La única lectura de `SUPABASE_SERVICE_ROLE_KEY` en `app/`, `lib/` y `components/` sigue
  siendo `lib/supabase/admin.ts`: ningún otro archivo del runtime la lee por su cuenta.
- Para esta nota **no se comprobó** si la variable existe hoy en el entorno de Vercel (no se
  consultó el panel). El «Why» decía que no existía; los 27 usos de abajo dependen de ella.

### Cómo se contó

```bash
# Importadores del helper en apps/web (hoy: 27)
git grep -l -E "from ['\"]@/lib/supabase/admin['\"]" -- apps/web | wc -l

# Lecturas directas de la variable en el runtime (hoy: solo lib/supabase/admin.ts)
git grep -l "SUPABASE_SERVICE_ROLE_KEY" -- apps/web/app apps/web/lib apps/web/components
```

Qué **no** entra en los 27, porque este change habla del runtime de Vercel:

- **Pruebas.** 13 archivos `*.test.ts` de `apps/web` y 6 scripts de `scripts/` sustituyen el
  helper por uno falso; ninguno lo importa.
- **Herramientas locales** que leen la variable directo y no se despliegan: los 9 scripts
  sueltos de `apps/web/*.ts` (seeds y utilidades), `apps/web/scripts/qa-delete-account.mjs` y
  la prueba `scripts/test-registro-http.ts`. El criterio 3 de arriba ya dejaba fuera las de
  `apps/web`.
- **`workers/product-media/worker.mjs`**: un proceso aparte, que no corre en Vercel.
- **Las Edge Functions** de `supabase/functions/`: leen su propio secreto con `Deno.env`, que
  es el lugar que este change da por bueno.
- **Módulos que reciben el cliente ya creado** como parámetro sin importar el helper (por
  ejemplo, los lectores que usan las páginas de admin y las rutas de Wallet). No aparecen en
  el grep y no se contaron.

### Los 27 archivos, por área

Rutas relativas a `apps/web/`. Cada línea dice para qué se usa el cliente ahí, nada más.

**Panel de administración (9)**

- `app/admin/page.tsx` — cifras del tablero.
- `app/admin/users/page.tsx` — lista y búsqueda de usuarios.
- `app/admin/users/actions.ts` — asignar y quitar roles.
- `app/admin/verifications/page.tsx` — cola de verificaciones y enlaces firmados de sus
  documentos (la Subfase 2 de este change).
- `app/admin/pagos/page.tsx` — lecturas del panel de pagos.
- `app/admin/pagos/actions.ts` — acciones del panel de pagos.
- `app/admin/moderation/community-events/page.tsx` — eventos reportados y su foto.
- `app/admin/moderation/community-posts/page.tsx` — fotos de las publicaciones reportadas.
- `lib/admin/seguridad-infantil.ts` — qué contenidos de la cola de moderación tienen un
  reporte de seguridad infantil.

**Registro y verificación de identidad (2)**

- `app/(auth)/actions.ts` — registro de cuenta (comprobación previa del correo).
- `app/actions/verify-document.ts` — verificación de documento: historial del trámite y
  guardado del resultado.

**Tareas programadas (3)**

- `app/api/cron/recompute-rankings/route.ts` — recálculo de rankings.
- `app/api/cron/wallet-sync/route.ts` — cola de actualizaciones de los pases de Wallet.
- `app/api/cron/whatsapp-latido/route.ts` — aviso cuando WhatsApp deja de recibir mensajes.

**Pases de Wallet y lealtad (4)**

- `app/api/wallet/apple/v1/devices/[deviceId]/registrations/[passTypeId]/[serial]/route.ts` —
  alta y baja de un dispositivo para un pase.
- `app/api/wallet/apple/v1/devices/[deviceId]/registrations/[passTypeId]/route.ts` — lista
  de pases que cambiaron.
- `app/api/wallet/apple/v1/passes/[passTypeId]/[serial]/route.ts` — descarga del pase.
- `lib/wallet/sincronizar.ts` — vaciado de la cola de Wallet después de una acción.

**Mapa y ubicación pública (4)**

- `app/api/publications/map/coverage/route.ts` — búsqueda del mapa de publicaciones.
- `app/api/products/[id]/location-map/route.ts` — imagen del minimapa de una ficha.
- `app/(marketplace)/[categoria]/[slug]/page.tsx` — ubicación pública en la ficha.
- `lib/geo/ubicacion-publica-servidor.ts` — lectura de la ubicación pública de una
  publicación (es el que importa solo el tipo).

**Comunidades e inicio (3)**

- `app/(marketplace)/comunidades/unirse/[token]/page.tsx` — página de un enlace de
  invitación.
- `lib/comunidades/eventos/leer-evento-publico.ts` — lectura de un evento de una comunidad
  pública.
- `lib/home-guest-preview.ts` — vista previa del inicio.

**Otros (2)**

- `lib/university-data.ts` — vendedores verificados de una misma universidad (modo campus).
- `lib/citas/avisar-cancelacion.ts` — aviso en la campana al cancelar una cita.

### Quién cita hoy este change

- Como regla vigente («la service_role no está en Vercel»):
  `openspec/changes/2026-11-08-bandeja-whatsapp/proposal.md` y su `tasks.md`,
  `apps/web/lib/supabase/sin-sesion.ts` y la migración `20261217100000_bandeja_whatsapp.sql`.
- Como change abierto cuya premisa ya no se cumple:
  `openspec/changes/2026-12-06-pago-al-recibir/design.md` (sección 2) y su `tasks.md` (B1).
- `openspec/project.md` conserva la regla «Service Role solo en Edge Functions, jamás en
  cliente».

> **Al archivar (22-dic-2026).** Esta lista es la del inventario, antes de archivar. En el
> cambio que archivó este change se pusieron al día la regla de `openspec/project.md`, los
> documentos de `openspec/changes/2026-11-08-bandeja-whatsapp/` (con una nota fechada) y el
> comentario de `apps/web/lib/supabase/sin-sesion.ts`. La migración
> `20261217100000_bandeja_whatsapp.sql` conserva en su comentario la ruta anterior de este
> change, porque las migraciones no se editan. `2026-12-06-pago-al-recibir` lo sigue
> nombrando como abierto.

### Pregunta para Pedro

> **¿Sigue en pie la meta de este change —que ningún código del runtime de Vercel use
> `SUPABASE_SERVICE_ROLE_KEY`— ahora que 27 archivos de `apps/web` importan el cliente
> administrador (eran 2 cuando se escribió)?**

**Respuesta de Pedro (22-dic-2026): «Ya no».** La meta de sacar
`SUPABASE_SERVICE_ROLE_KEY` del runtime de Vercel deja de estar en pie. Eso deja por hacer lo
de la opción «No, ya no» de abajo; este cambio de documentos no lo hace, porque cerrar o
archivar un change y reescribir una regla del proyecto es un paso aparte.

> **Hecho el 22-dic-2026**, en un cambio aparte y solo de documentos: el change quedó
> archivado sin completar (ver la nota del principio) y la regla de `openspec/project.md`
> se puso al día.

Lo que cambiaba según la respuesta, como se planteó antes de tenerla:

- **Sí, sigue en pie.** El alcance ya no son dos subfases: habría que planear por áreas los
  27 usos de arriba y decidir qué pasa con los usos nuevos mientras tanto.
- **No, ya no.** Habría que cerrar o archivar este change y poner al día la regla de
  `openspec/project.md` y los documentos que la citan como vigente.
- **A medias.** Habría que dejar escrito qué áreas pueden usar el cliente administrador en
  Vercel y cuáles no.

Con la respuesta en «Ya no», C-04 de `tasks.md` (borrar `lib/supabase/admin.ts` si no
quedan importadores) ya no se persigue: hoy quedan 27 y la meta que lo pedía no sigue.
