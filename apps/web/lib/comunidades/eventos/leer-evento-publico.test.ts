/**
 * Prueba real de lectura publica, metadata y .ics de eventos sin sesion.
 *
 * Carga con `cargarReal`:
 *   - lib/comunidades/eventos/leer-evento-publico.ts
 *   - app/(marketplace)/comunidades/[id]/eventos/[eventId]/page.tsx
 *   - app/(marketplace)/comunidades/[id]/eventos/[eventId]/calendario/route.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Metadata } from "next";
import { buscarElementos, cargarReal, sentryEspia } from "../../pruebas/cargar-real";
import type { ResultadoEventoPublico } from "./leer-evento-publico";

const COMUNIDAD = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EVENTO = "11111111-2222-4333-8444-555555555555";
const DUENO = "22222222-3333-4444-8555-666666666666";
const OTRO_USUARIO = "33333333-4444-4555-8666-777777777777";

interface OpcionesFake {
  comunidad?: Record<string, unknown> | null;
  comunidadError?: { code: string; message: string } | null;
  evento?: Record<string, unknown> | null;
  eventoError?: { code: string; message: string } | null;
  perfil?: Record<string, unknown> | null;
  perfilError?: { code: string; message: string } | null;
  signedUrl?: string | null;
  signedError?: { message: string } | null;
  userId?: string | null;
  /** Esta conexion ya abrio las paginas que caben en un minuto. */
  alTope?: boolean;
}

function crearComunidadBase(overrides: Record<string, unknown> = {}) {
  return {
    id: COMUNIDAD,
    nombre: "Bazar Centro Puebla",
    es_privada: false,
    is_hidden: false,
    archived_at: null,
    owner_id: DUENO,
    organizador_id: DUENO,
    organizador_verificado_at: "2026-12-01T12:00:00.000Z",
    ...overrides,
  };
}

function crearEventoBase(overrides: Record<string, unknown> = {}) {
  return {
    id: EVENTO,
    community_id: COMUNIDAD,
    titulo: "Mercado de Fin de Semana",
    descripcion: "Emprendedores locales y comida tradicional.",
    inicia_at: "2026-12-25T01:30:00+00:00",
    termina_at: "2026-12-25T05:30:00+00:00",
    lugar_nombre: "Parque El Carmen",
    lugar_direccion: "Calle 17 Ote 201, Puebla",
    lugar_lat: 19.038,
    lugar_lng: -98.202,
    foto_path: null,
    cupo: 40,
    asistentes_count: 12,
    cancelado_at: null,
    oculto_por_moderacion: false,
    ...overrides,
  };
}

function crearPerfilBase(overrides: Record<string, unknown> = {}) {
  return {
    nombre: "Ana Perez",
    es_vendedor: true,
    seller_type: "business",
    nombre_negocio: "Colectivo Bazar Puebla",
    is_hidden: false,
    ...overrides,
  };
}

function crearClientesFalsos(opciones: OpcionesFake) {
  const consultas: string[] = [];
  const storageCalls: string[][] = [];

  const adminClient = {
    from(tabla: string) {
      consultas.push(tabla);
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          if (tabla === "communities") {
            return {
              data: opciones.comunidad === undefined ? crearComunidadBase() : opciones.comunidad,
              error: opciones.comunidadError ?? null,
            };
          }
          if (tabla === "community_events") {
            return {
              data: opciones.evento === undefined ? crearEventoBase() : opciones.evento,
              error: opciones.eventoError ?? null,
            };
          }
          if (tabla === "profiles") {
            return {
              data: opciones.perfil === undefined ? crearPerfilBase() : opciones.perfil,
              error: opciones.perfilError ?? null,
            };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
    storage: {
      from: () => ({
        createSignedUrls: async (rutas: string[]) => {
          storageCalls.push(rutas);
          if (opciones.signedError) return { data: null, error: opciones.signedError };
          return {
            data: rutas.map((r) => ({
              path: r,
              signedUrl: opciones.signedUrl ?? `https://storage.synthetic.invalid/${r}?sig=1`,
            })),
            error: null,
          };
        },
      }),
    },
  };

  const serverClient = {
    auth: {
      getUser: async () => ({
        data: { user: opciones.userId ? { id: opciones.userId } : null },
        error: null,
      }),
    },
  };

  return { adminClient, serverClient, consultas, storageCalls };
}

async function cargarLector(opciones: OpcionesFake) {
  const { adminClient, consultas, storageCalls } = crearClientesFalsos(opciones);
  const mod = await cargarReal<{
    leerEventoPublico: (communityId: string, eventId: string) => Promise<ResultadoEventoPublico>;
  }>("lib/comunidades/eventos/leer-evento-publico.ts", {
    stubs: {
      "@/lib/supabase/admin": { createAdminClient: () => adminClient },
    },
  });
  return { leerEventoPublico: mod.leerEventoPublico, consultas, storageCalls };
}

const NO_ENCONTRADO = /NEXT_NOT_FOUND/;
const navegacion = {
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
};

const DemasiadasVisitas = () => null;
const ComunidadNoDisponible = () => null;

async function cargarPagina(opciones: OpcionesFake) {
  const { adminClient, serverClient, consultas } = crearClientesFalsos(opciones);
  const sentry = sentryEspia();
  const claves: Array<[unknown, string]> = [];
  const mod = await cargarReal<{
    default: (props: { params: Promise<{ id: string; eventId: string }> }) => Promise<unknown>;
    generateMetadata: (props: { params: Promise<{ id: string; eventId: string }> }) => Promise<Metadata>;
  }>("app/(marketplace)/comunidades/[id]/eventos/[eventId]/page.tsx", {
    stubs: {
      "next/navigation": navegacion,
      "@/lib/supabase/server": { createClient: async () => serverClient },
      "@/lib/supabase/admin": { createAdminClient: () => adminClient },
      "@/lib/rate-limit": {
        paginaRateLimit: "paginaRateLimit",
        getClientIp: () => "203.0.113.7",
        enforce: async (limitador: unknown, clave: string) => {
          claves.push([limitador, clave]);
          return opciones.alTope ? { ok: false, error: "Demasiadas solicitudes." } : { ok: true };
        },
      },
      "next/headers": { headers: async () => new Headers() },
      "@/components/shared/demasiadas-visitas": { DemasiadasVisitas },
      "@/components/comunidades/no-disponible": { ComunidadNoDisponible },
      "@sentry/nextjs": sentry,
    },
    aislarEntrada: {
      reales: [
        "react",
        "@/lib/comunidades/eventos/leer-evento-publico",
        "@/lib/comunidades/eventos/vista-evento",
        "@/lib/auth/acceso-invitado",
        "@/lib/auth/destino-seguro",
        "@vicino/shared",
      ],
    },
  });
  return { page: mod, consultas, sentry, claves };
}

async function cargarCalendario(opciones: OpcionesFake) {
  const { adminClient, serverClient, consultas } = crearClientesFalsos(opciones);
  const sentry = sentryEspia();
  const mod = await cargarReal<{
    GET: (request: Request, ctx: { params: Promise<{ id: string; eventId: string }> }) => Promise<Response>;
  }>("app/(marketplace)/comunidades/[id]/eventos/[eventId]/calendario/route.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => serverClient },
      "@/lib/supabase/admin": { createAdminClient: () => adminClient },
      "@/lib/rate-limit": {
        readHeavyRateLimit: null,
        getClientIp: () => "127.0.0.1",
        enforce: async () => ({ ok: true }),
      },
      "@sentry/nextjs": sentry,
    },
  });
  return { route: mod, consultas, sentry };
}

test("lector publico: comunidad publica viva y evento visible devuelve evento, foto firmada y organizador verificado", async () => {
  const { leerEventoPublico, storageCalls } = await cargarLector({
    evento: crearEventoBase({ foto_path: `${COMUNIDAD}/${DUENO}/cartel.webp` }),
  });
  const res = await leerEventoPublico(COMUNIDAD, EVENTO);
  assert.equal(res.estado, "publico");
  assert.equal(res.organizadorNombre, "Colectivo Bazar Puebla");
  assert.equal(res.evento.community_nombre, "Bazar Centro Puebla");
  assert.equal(res.evento.es_privada, false);
  assert.equal(res.evento.soy_miembro, false);
  assert.equal(res.evento.foto_url, `https://storage.synthetic.invalid/${COMUNIDAD}/${DUENO}/cartel.webp?sig=1`);
  assert.deepEqual(storageCalls, [[`${COMUNIDAD}/${DUENO}/cartel.webp`]]);
});

test("lector publico: insignia de organizador se apaga si cambia de dueno, falta fecha o perfil esta oculto", async () => {
  for (const [caso, comunidad, perfil] of [
    ["dueno distinto", crearComunidadBase({ organizador_id: OTRO_USUARIO }), crearPerfilBase()],
    ["sin fecha de verificacion", crearComunidadBase({ organizador_verificado_at: null }), crearPerfilBase()],
    ["perfil oculto", crearComunidadBase(), crearPerfilBase({ is_hidden: true })],
  ] as const) {
    const { leerEventoPublico } = await cargarLector({ comunidad, perfil });
    const res = await leerEventoPublico(COMUNIDAD, EVENTO);
    assert.equal(res.estado, "publico", caso);
    assert.equal(res.organizadorNombre, null, caso);
  }
});

test("comunidad privada: invitado recibe redirect a /login y .ics 401 sin consultar community_events (sin oraculo)", async () => {
  const opts: OpcionesFake = {
    comunidad: crearComunidadBase({ es_privada: true }),
    evento: crearEventoBase(),
  };

  const { page, consultas: cPage } = await cargarPagina(opts);
  const meta = await page.generateMetadata({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
  assert.equal(meta.title, "Evento — Comunidades");
  assert.deepEqual(meta.robots, { index: false, follow: false });

  await assert.rejects(
    page.default({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) }),
    (err: unknown) =>
      err instanceof Error &&
      err.message === "NEXT_REDIRECT" &&
      (err as { url?: string }).url === `/login?next=${encodeURIComponent(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}`)}`,
  );
  assert.equal(cPage.includes("community_events"), false);

  const { route, consultas: cCal } = await cargarCalendario(opts);
  const icsRes = await route.GET(new Request(`https://vicinomarket.com/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`), {
    params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }),
  });
  assert.equal(icsRes.status, 401);
  assert.equal(cCal.includes("community_events"), false);
});

test("comunidad oculta/archivada, evento moderado o de otra comunidad: 404 para pagina, metadata y .ics", async () => {
  for (const [caso, opts] of [
    ["comunidad oculta", { comunidad: crearComunidadBase({ is_hidden: true }) }],
    ["comunidad archivada", { comunidad: crearComunidadBase({ archived_at: "2026-12-10T00:00:00Z" }) }],
    ["evento moderado", { evento: crearEventoBase({ oculto_por_moderacion: true }) }],
    ["evento inexistente", { evento: null }],
    ["otra comunidad", { evento: crearEventoBase({ community_id: OTRO_USUARIO }) }],
  ] as const) {
    const { page } = await cargarPagina(opts);
    const meta = await page.generateMetadata({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
    assert.equal(meta.title, "Evento — Comunidades", caso);
    assert.deepEqual(meta.robots, { index: false, follow: false }, caso);
    await assert.rejects(
      page.default({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) }),
      NO_ENCONTRADO,
      caso,
    );

    const { route } = await cargarCalendario(opts);
    const icsRes = await route.GET(new Request(`https://vicinomarket.com/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`), {
      params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }),
    });
    assert.equal(icsRes.status, 404, caso);
  }
});

test("pagina y .ics publicos: invitado ve EventoDetalle con CTA de cuenta, metadata SEO y descarga .ics 200", async () => {
  const { page } = await cargarPagina({});
  const meta = await page.generateMetadata({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
  assert.equal(meta.title, "Mercado de Fin de Semana · Bazar Centro Puebla");
  assert.match(String(meta.description), /24\/12\/2026, 7:30 p\.m\. – 11:30 p\.m\./);
  assert.match(String(meta.description), /Parque El Carmen/);
  assert.match(String(meta.description), /Organiza Colectivo Bazar Puebla/);
  assert.equal(meta.robots, undefined);

  const tree = await page.default({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
  // Con EventoDetalle vaciado por aislarEntrada, buscamos por nombre del prop accesoInvitado en el arbol.
  const nodoDetalle = (function encontrar(n: unknown): Record<string, unknown> | null {
    if (!n || typeof n !== "object") return null;
    if (Array.isArray(n)) {
      for (const h of n) {
        const hallado = encontrar(h);
        if (hallado) return hallado;
      }
      return null;
    }
    const el = n as { props?: Record<string, unknown> };
    if (el.props && "accesoInvitado" in el.props) return el.props;
    return el.props?.children ? encontrar(el.props.children) : null;
  })(tree);

  assert.ok(nodoDetalle, "la pagina debe pasar accesoInvitado a EventoDetalle");
  assert.equal(nodoDetalle.organizadorNombre, "Colectivo Bazar Puebla");
  assert.deepEqual(nodoDetalle.accesoInvitado, {
    registro: `/register?next=${encodeURIComponent(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}`)}`,
    login: `/login?next=${encodeURIComponent(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}`)}`,
  });

  const { route } = await cargarCalendario({});
  const icsRes = await route.GET(new Request(`https://vicinomarket.com/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`), {
    params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }),
  });
  assert.equal(icsRes.status, 200);
  assert.equal(icsRes.headers.get("content-type"), "text/calendar; charset=utf-8");
  const cuerpo = await icsRes.text();
  assert.match(cuerpo, /SUMMARY:Mercado de Fin de Semana/);
});

test("la pagina de un evento cuenta por conexion, y al tope lo dice sin leer la base", async () => {
  const params = () => ({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
  const libre = await cargarPagina({});
  await libre.page.default(params());
  assert.deepEqual(libre.claves, [["paginaRateLimit", "evento:203.0.113.7"]]);

  const { page, consultas, sentry } = await cargarPagina({ alTope: true });
  const meta = await page.generateMetadata(params());
  assert.equal(meta.title, "Evento — Comunidades");
  const pantalla = await page.default(params());
  assert.equal(buscarElementos(pantalla, DemasiadasVisitas).length, 1, "dice que espere");
  assert.equal(buscarElementos(pantalla, ComunidadNoDisponible).length, 0, "el evento sigue ahi: no se dice que ya no exista");
  assert.deepEqual(consultas, []);
  assert.equal(sentry.captureException.llamadas.length, 0, "llegar al tope no es una falla");
});

test("evento cancelado publico: la vista previa del enlace lo dice antes que la fecha y el lugar", async () => {
  const { page } = await cargarPagina({
    evento: crearEventoBase({ cancelado_at: "2026-12-10T10:00:00Z" }),
  });
  const meta = await page.generateMetadata({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
  assert.equal(meta.title, "Cancelado: Mercado de Fin de Semana · Bazar Centro Puebla");
  assert.equal(meta.openGraph?.title, "Cancelado: Mercado de Fin de Semana · Bazar Centro Puebla");
  assert.match(String(meta.description), /^Cancelado: 24\/12\/2026/);
  assert.equal(meta.openGraph?.description, meta.description);
});

test("evento cancelado publico: noindex en metadata y .ics con STATUS:CANCELLED; error 503 no se vuelve 404", async () => {
  const { page } = await cargarPagina({
    evento: crearEventoBase({ cancelado_at: "2026-12-10T10:00:00Z" }),
  });
  const meta = await page.generateMetadata({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
  assert.deepEqual(meta.robots, { index: false, follow: false });

  const { route } = await cargarCalendario({
    evento: crearEventoBase({ cancelado_at: "2026-12-10T10:00:00Z" }),
  });
  const icsCancelado = await route.GET(new Request(`https://vicinomarket.com/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`), {
    params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }),
  });
  assert.equal(icsCancelado.status, 200);
  assert.match(await icsCancelado.text(), /STATUS:CANCELLED/);

  const { page: pageError, sentry: sentryPage } = await cargarPagina({
    comunidadError: { code: "08006", message: "synthetic unavailable" },
  });
  const arbolError = await pageError.default({ params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }) });
  assert.ok(arbolError);
  assert.equal(sentryPage.captureException.llamadas.length, 1);

  const { route: routeError, sentry: sentryCal } = await cargarCalendario({
    comunidadError: { code: "08006", message: "synthetic unavailable" },
  });
  const resError = await routeError.GET(new Request(`https://vicinomarket.com/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`), {
    params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }),
  });
  assert.equal(resError.status, 503);
  assert.equal(sentryCal.captureException.llamadas.length, 1);
});

test("evento cancelado publico: sin direccion ni punto del mapa, ni en la lectura ni en el .ics", async () => {
  const vigente = await (await cargarLector({})).leerEventoPublico(COMUNIDAD, EVENTO);
  assert.equal(vigente.estado, "publico");
  assert.equal(vigente.evento.lugar_direccion, "Calle 17 Ote 201, Puebla");
  assert.notEqual(vigente.evento.lugar_lat, null);

  const opciones: OpcionesFake = { evento: crearEventoBase({ cancelado_at: "2026-12-10T10:00:00Z" }) };
  const cancelado = await (await cargarLector(opciones)).leerEventoPublico(COMUNIDAD, EVENTO);
  assert.equal(cancelado.estado, "publico");
  assert.equal(cancelado.evento.titulo, "Mercado de Fin de Semana");
  assert.equal(cancelado.evento.lugar_nombre, "Parque El Carmen");
  assert.equal(cancelado.evento.lugar_direccion, null);
  assert.equal(cancelado.evento.lugar_lat, null);
  assert.equal(cancelado.evento.lugar_lng, null);

  const { route } = await cargarCalendario(opciones);
  const ics = await route.GET(new Request(`https://vicinomarket.com/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`), {
    params: Promise.resolve({ id: COMUNIDAD, eventId: EVENTO }),
  });
  assert.equal(ics.status, 200);
  assert.doesNotMatch(await ics.text(), /Calle 17 Ote|GEO:/);
});
