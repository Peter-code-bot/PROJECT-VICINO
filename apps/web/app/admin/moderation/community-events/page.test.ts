/**
 * La cola de eventos reportados.
 *
 * community_events no tiene permiso de lectura para nadie con sesion: el evento
 * se lee con el cliente de servidor, despues de comprobar el rol, y sin pedir
 * el punto del mapa.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../../lib/pruebas/supabase-falso";

const MODERADOR = "00000000-0000-4000-8000-000000000001";
const PERSONA = "00000000-0000-4000-8000-000000000002";
const COMUNIDAD = "00000000-0000-4000-8000-000000000003";
const EVENTO = "00000000-0000-4000-8000-000000000004";
const FOTO = `${COMUNIDAD}/${PERSONA}/cartel.webp`;

const PERFIL = { es_vendedor: false, seller_type: null, nombre_negocio: null, user_id: "persona" };
const REPORTE: Fila = {
  id: "00000000-0000-4000-8000-000000000005",
  reason: "fraud_or_scam",
  description: "Piden un deposito por fuera",
  status: "pending",
  created_at: "2026-12-21T18:00:00Z",
  target_id: EVENTO,
  reporter_id: PERSONA,
};
const FILA_EVENTO: Fila = {
  id: EVENTO,
  community_id: COMUNIDAD,
  titulo: "Evento de prueba",
  descripcion: "Texto del evento",
  inicia_at: "2026-12-25T01:30:00+00:00",
  termina_at: null,
  lugar_nombre: "Parque de prueba",
  lugar_direccion: "Calle de prueba 1",
  foto_path: FOTO,
  cancelado_at: null,
  oculto_por_moderacion: true,
  comunidad: { nombre: "Comunidad de prueba", es_privada: false },
  creador: { ...PERFIL, nombre: "Quien Organiza" },
};

const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };

async function pintarCola({
  reportes = [REPORTE],
  eventos = [FILA_EVENTO],
  deSeguridadInfantil = [],
  errorReportes,
  errorEventos,
}: {
  reportes?: Fila[];
  eventos?: Fila[];
  deSeguridadInfantil?: Fila[];
  errorReportes?: RespuestaFalsa;
  errorEventos?: RespuestaFalsa;
} = {}) {
  const sesion = crearSupabaseFalso({
    usuario: { id: MODERADOR },
    tablas: {
      user_roles: [{ role: "moderator" }],
      reports: reportes,
      profiles: [{ ...PERFIL, id: PERSONA, nombre: "Quien Reporta" }],
    },
    errores: errorReportes ? { reports: errorReportes } : {},
  });
  const servidor = crearSupabaseFalso({
    usuario: null,
    tablas: { community_events: eventos, reports: deSeguridadInfantil },
    errores: errorEventos ? { community_events: errorEventos } : {},
  });
  const storage = {
    from: () => ({
      createSignedUrls: async (rutas: string[]) => ({
        data: rutas.map((path) => ({ path, signedUrl: `https://storage.synthetic.invalid/${path}?sig=1` })),
        error: null,
      }),
    }),
  };
  const sentry = sentryEspia();
  const ReportRowActions = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>(
    "app/admin/moderation/community-events/page.tsx",
    {
      aislarEntrada: {
        reales: [
          "@vicino/shared",
          "@/lib/auth/require-admin-or-moderator-page",
          "@/lib/admin/reporteros",
          "@/lib/admin/seguridad-infantil",
          "@/lib/comunidades/eventos/leer-eventos",
          "@/lib/comunidades/eventos/vista-evento",
        ],
      },
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/lib/supabase/admin": { createAdminClient: () => ({ ...servidor.cliente, storage }) },
        "../report-row-actions": { ReportRowActions },
      },
    },
  );
  const arbol = await Pagina();
  return {
    arbol,
    texto: textoDe(arbol),
    acciones: buscarElementos(arbol, ReportRowActions).map((fila) => fila.props),
    leidoConSesion: sesion.peticiones,
    leidoConServidor: servidor.peticiones,
    sentry,
  };
}

test("enseña lo que se reporto y si ya esta oculto", async () => {
  const { arbol, texto, acciones } = await pintarCola();
  for (const dato of [
    "Quien Reporta",
    "Fraude o estafa",
    "Piden un deposito por fuera",
    "Evento de prueba",
    "Texto del evento",
    "24/12/2026, 7:30 p.m.",
    "Parque de prueba",
    "Calle de prueba 1",
    "Comunidad de prueba",
    "Quien Organiza",
    "Oculto",
  ]) {
    assert.ok(texto.includes(dato), `falta «${dato}» en: ${texto}`);
  }
  assert.equal(buscarElementos(arbol, "img")[0]?.props?.src, `https://storage.synthetic.invalid/${FOTO}?sig=1`);
  assert.deepEqual(acciones, [
    {
      reportId: REPORTE.id,
      targetType: "community_event",
      targetId: EVENTO,
      targetHidden: true,
      isAdmin: false,
      seguridadInfantil: false,
    },
  ]);
});

test("lleva la marca si alguien reporto por seguridad infantil la publicacion de su hilo", async () => {
  const HILO = "00000000-0000-4000-8000-000000000007";
  const { acciones } = await pintarCola({
    eventos: [{ ...FILA_EVENTO, post_id: HILO }],
    deSeguridadInfantil: [{ target_id: HILO }],
  });
  assert.equal(acciones[0]?.seguridadInfantil, true);
});

test("si quien reporto borro su cuenta, lo dice en vez de un signo de interrogacion", async () => {
  const { texto, acciones, leidoConSesion } = await pintarCola({ reportes: [{ ...REPORTE, reporter_id: null }] });
  assert.match(texto, /Reportado por una cuenta eliminada/);
  assert.equal(acciones.length, 1, "el reporte se sigue pudiendo cerrar");
  assert.equal(leidoConSesion.some(({ recurso }) => recurso === "profiles"), false);
});

test("un evento a la vista no ofrece restaurar", async () => {
  const { texto, acciones } = await pintarCola({ eventos: [{ ...FILA_EVENTO, oculto_por_moderacion: false }] });
  assert.match(texto, /Visible/);
  assert.equal(acciones[0]?.targetHidden, false);
});

test("el enlace a su pagina no sale si el evento esta oculto o su comunidad es privada", async () => {
  const enlaces = async (evento: Fila) => {
    const { arbol } = await pintarCola({ eventos: [{ ...FILA_EVENTO, ...evento }] });
    return buscarPorProp(arbol, "href", `/comunidades/${COMUNIDAD}/eventos/${EVENTO}`).length;
  };
  const privada = { nombre: "Comunidad de prueba", es_privada: true };
  assert.equal(await enlaces({ oculto_por_moderacion: false }), 1);
  assert.equal(await enlaces({ oculto_por_moderacion: true }), 0);
  assert.equal(await enlaces({ oculto_por_moderacion: false, comunidad: privada }), 0);
});

test("solo pide reportes de eventos sin cerrar, y cada evento una vez", async () => {
  const otro = { ...REPORTE, id: "00000000-0000-4000-8000-000000000006" };
  const { acciones, leidoConSesion, leidoConServidor } = await pintarCola({ reportes: [REPORTE, otro] });
  assert.equal(acciones.length, 2);
  const filtros = (peticion: { url: string } | undefined) => new URL(peticion?.url ?? "").searchParams;
  const reportes = filtros(leidoConSesion.find(({ recurso }) => recurso === "reports"));
  assert.equal(reportes.get("target_type"), "eq.community_event");
  assert.equal(reportes.get("status"), "in.(pending,reviewed)");
  assert.equal(filtros(leidoConServidor[0]).get("id"), `in.(${EVENTO})`);
});

test("el evento se lee con el cliente de servidor y sin el punto del mapa", async () => {
  const { leidoConSesion, leidoConServidor } = await pintarCola();
  assert.deepEqual(leidoConSesion.map(({ recurso }) => recurso), ["user_roles", "reports", "profiles"]);
  // El evento, y despues la marca: con que hilo va y si se reporto por seguridad infantil.
  assert.deepEqual(leidoConServidor.map(({ recurso }) => recurso), ["community_events", "community_events", "reports"]);
  const columnas = new URL(leidoConServidor[0]?.url ?? "").searchParams.get("select") ?? "";
  assert.match(columnas, /oculto_por_moderacion/);
  assert.doesNotMatch(columnas, /lugar_lat|lugar_lng|\*/);
});

test("sin reportes no se lee ningun evento", async () => {
  const { texto, leidoConServidor } = await pintarCola({ reportes: [] });
  assert.match(texto, /Sin eventos reportados pendientes/);
  assert.deepEqual(leidoConServidor, []);
});

test("un evento que ya no existe deja cerrar su reporte", async () => {
  const { texto, acciones } = await pintarCola({ eventos: [] });
  assert.match(texto, /Evento no encontrado/);
  assert.equal(acciones[0]?.targetHidden, false);
});

test("si falla la lectura lo dice: ni «sin reportes» ni «no encontrado»", async () => {
  const sinReportes = await pintarCola({ errorReportes: FALLO });
  assert.match(sinReportes.texto, /No se pudieron cargar los reportes/);
  assert.doesNotMatch(sinReportes.texto, /Sin eventos reportados/);
  assert.equal(sinReportes.sentry.captureException.llamadas.length, 1);

  const sinEventos = await pintarCola({ errorEventos: FALLO });
  assert.match(sinEventos.texto, /No se pudo leer el evento/);
  assert.doesNotMatch(sinEventos.texto, /no encontrado/i);
  // La pagina y la marca de seguridad infantil leen los eventos: avisa cada una.
  assert.equal(sinEventos.sentry.captureException.llamadas.length, 2);
});
