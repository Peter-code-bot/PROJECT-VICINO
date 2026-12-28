# VICINO

Compra y vende cerca de ti, con gente de tu zona. VICINO es un mercado local que nació en Puebla, México. Está en [vicinomarket.com](https://vicinomarket.com), y las apps de Android y iPhone abren ese mismo sitio.

## Qué se puede hacer hoy

- **Comprar:** buscar por texto, categoría y cercanía, ver las publicaciones en un mapa, guardar favoritos y seguir tiendas.
- **Vender:** publicar productos y servicios con fotos y video, llevar las ventas, ver estadísticas y ofrecer tarjetas de lealtad.
- **Ponerse de acuerdo:** chat en vivo, citas para servicios y solicitudes («busco esto») a las que responde quien lo tiene.
- **Confiar:** las dos personas confirman la venta en el chat y después se reseñan. Hay verificación de identidad, niveles de confianza, reportes y bloqueos.
- **Comunidades:** grupos con publicaciones, comercios y eventos.
- **Cuidar el lugar:** un panel de administración para verificaciones, moderación y disputas.

Hoy el pago lo acuerdan entre quien compra y quien vende. VICINO no recibe ese dinero.

## Apagado a propósito

Esto ya está en el código, detrás de un interruptor que nace apagado:

- **Pago al recibir:** pagar con tarjeta y confirmar la entrega con un código.
- **Mis redes:** contestar desde VICINO lo que llega por Instagram, Messenger y WhatsApp.
- **Bandeja unificada:** los chats de varias cuentas del mismo teléfono en una sola lista.
- **Fichas de cliente:** etiquetas y recordatorios para quien vende.

Que algo aparezca en el código no significa que esté disponible para el público.

## Con qué está hecho

| Parte | Tecnología |
|---|---|
| Web | Next.js 16 (App Router), React 19, TypeScript |
| Estilos | Tailwind CSS 4, Radix UI |
| Base de datos, cuentas, archivos y chat en vivo | Supabase (PostgreSQL con PostGIS) |
| Apps | Capacitor 8, Android y iOS |
| Mapas | Apple MapKit |
| Correo, errores y límites de uso | Resend, Sentry, Upstash Redis |
| Repositorio | pnpm 9 y Turborepo |
| Publicación | Vercel |

```
apps/web/          La web, y los proyectos de Android y iOS
packages/shared/   Validaciones, constantes y utilidades compartidas
supabase/          Cambios de la base y funciones del servidor
scripts/           Pruebas y revisiones
workers/           Proceso de video
docs/              Guías y registros
openspec/          Especificaciones de los cambios grandes
```

## Correrlo en tu computadora

Necesitas Node.js 22, pnpm 9.15 y un proyecto de Supabase **de desarrollo**. Nunca uses las llaves de producción.

```bash
git clone https://github.com/Peter-code-bot/PROJECT-VICINO.git
cd PROJECT-VICINO
pnpm install --frozen-lockfile
cp apps/web/.env.example apps/web/.env.local
pnpm dev
```

Antes de `pnpm dev`, llena en `apps/web/.env.local` la dirección y la llave pública de tu Supabase. Abre <http://localhost:3000>.

- Un proyecto de Supabase recién creado está vacío y no basta: le falta el esquema de `supabase/migrations`. El equipo lo prepara con `scripts/staging/crear.mjs` y `scripts/staging/replicar-esquema.mjs`; lee su encabezado antes, porque piden permisos del equipo y el proyecto cuesta mientras exista.
- Las demás variables son opcionales: sin ellas, su función se queda apagada o avisa que no está disponible.
- Crear una cuenta desde la pantalla de registro también pide las dos variables de Upstash y la llave de servicio de tu Supabase de desarrollo. Las tres están en el [`.env.example` de la raíz](.env.example).
- Los archivos `.env.local` no se suben al repositorio.

## Probarlo

```bash
pnpm type-check
pnpm lint
```

Una prueba de la web, desde `apps/web`:

```bash
node --import tsx --test lib/rate-limit.test.ts
```

Una prueba de la base, desde la raíz. Usa una base temporal en memoria y no se conecta a ninguna real:

```bash
pnpm exec tsx scripts/test-chat-bloqueo-y-permisos-sql.ts
```

`pnpm test`, dentro de `apps/web`, corre todas las de la web; necesita bash. GitHub Actions corre la lista completa en cada pull request, y también las pruebas en navegador, la búsqueda de secretos y la revisión de dependencias: ver [`.github/workflows`](.github/workflows).

## Publicarlo

- **Web:** cada cambio que llega a `master` se publica solo en Vercel. Las demás ramas generan una vista previa, menos `noche*`, `claude/**`, `laptop/**` y `dependabot/**`.
- **Base de datos:** los cambios viven en `supabase/migrations` y los aplica una persona del equipo, uno por uno, después de revisarlos. No se aplican solos al publicar la web.
- **Apps:** los pasos están en la [guía para publicar las apps](docs/PUBLICAR-APPS-2026-12-21.md).

Antes de cambiar algo, lee [CLAUDE.md](CLAUDE.md): ahí están las reglas del proyecto. Lo que está en curso va en [PROGRESS.md](PROGRESS.md).

## Seguridad

Si encuentras una falla de seguridad, no abras un issue público con el detalle: escribe al correo de [security.txt](https://vicinomarket.com/.well-known/security.txt). No pongas llaves, datos de personas ni cifras de producción en el código, los commits o los pull requests.
