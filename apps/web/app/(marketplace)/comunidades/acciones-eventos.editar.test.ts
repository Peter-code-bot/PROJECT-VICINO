/**
 * Editar un evento manda como estaba al abrir el formulario. Si alguien mas lo
 * cambio mientras tanto, la base no guarda nada y la accion contesta tambien
 * como quedo, para enseñarlo.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./acciones-eventos");
type Entrada = Parameters<Acciones["editarEvento"]>[0];

const EVENTO = "00000000-0000-4000-8000-0000000000e1";
const FOTO = "00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-0000000000a1/foto.webp";

/** Lo que el formulario edita, tal como lo da la base. */
const ABIERTO = {
  titulo: "Bazar de diciembre",
  descripcion: "Trae tu mesa. ",
  inicia_at: "2099-12-25T01:30:00.123456+00:00",
  termina_at: null,
  lugar_nombre: "Parque Juárez",
  lugar_direccion: null,
  lugar_lat: 19.04,
  lugar_lng: -98.2,
  foto_path: FOTO,
  cupo: 40,
};
/** La fila completa, como la tiene la lista de Administrar. */
const FILA = {
  id: EVENTO,
  community_id: "00000000-0000-4000-8000-000000000001",
  ...ABIERTO,
  asistentes_count: 3,
  yo_asisto: false,
  cancelado_at: null,
  post_id: null,
};

const SIN_DECIR_COMO_ESTABA: Entrada = {
  eventId: EVENTO,
  titulo: "Bazar de enero",
  descripcion: "Trae tu mesa.",
  inicio: ABIERTO.inicia_at,
  fin: null,
  lugarNombre: "Parque Juárez",
  lugarDireccion: null,
  lat: 19.04,
  lng: -98.2,
  fotoPath: FOTO,
  cupo: 40,
};
const ENTRADA: Entrada = { ...SIN_DECIR_COMO_ESTABA, abierto: FILA };
/** Lo que se le manda a cualquiera de las dos funciones. */
const ARGUMENTOS = {
  p_event_id: EVENTO,
  p_titulo: "Bazar de enero",
  p_descripcion: "Trae tu mesa.",
  p_inicia_at: ABIERTO.inicia_at,
  p_lugar_nombre: "Parque Juárez",
  p_lugar_lat: 19.04,
  p_lugar_lng: -98.2,
  p_foto_path: FOTO,
  p_cupo: 40,
};

const bien = (body: unknown): RespuestaFalsa => ({ status: 200, body });
const rechazo = (status: number, code: string, message: string): RespuestaFalsa => ({
  status,
  body: { code, message, details: null, hint: null },
});
const GUARDADO = bien({ event_id: EVENTO, aviso_cambio: true });
const CAMBIO = rechazo(409, "PT409", "Alguien mas cambio este evento mientras lo editabas.");
const SE_DICE = "Alguien más cambió este evento mientras lo editabas.";

async function editar(rpc: Record<string, () => RespuestaFalsa>, entrada: Entrada = ENTRADA) {
  const supabase = crearSupabaseFalso({ usuario: { id: "u1" }, rpc });
  const cliente = {
    ...supabase.cliente,
    storage: {
      from: () => ({
        createSignedUrls: async (rutas: string[]) => ({
          data: rutas.map((path) => ({ path, signedUrl: `https://fotos.invalid/${path}` })),
          error: null,
        }),
      }),
    },
  };
  const reportes: unknown[] = [];
  const { editarEvento } = await cargarReal<Acciones>("app/(marketplace)/comunidades/acciones-eventos.ts", {
    stubs: {
      "@sentry/nextjs": { captureException: (e: unknown) => void reportes.push(e) },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": {
        enforce: async () => ({ ok: true }),
        getClientIp: () => "192.0.2.1",
        readHeavyRateLimit: null,
        writeRateLimit: null,
      },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    },
  });
  const resultado = await editarEvento(entrada);
  return { resultado, reportes, llamadas: supabase.peticiones.map((p) => [p.recurso.replace("rpc/", ""), p.cuerpo]) };
}

test("manda lo escrito y como estaba el evento al abrirlo, sin tocarlo ni agregarle nada", async () => {
  const { resultado, llamadas, reportes } = await editar({ editar_evento_comunidad_v2: () => GUARDADO });
  assert.deepEqual(resultado, { data: { avisoCambio: true } });
  assert.deepEqual(llamadas, [["editar_evento_comunidad_v2", { ...ARGUMENTOS, p_abierto: ABIERTO }]]);
  assert.deepEqual(reportes, []);
});

test("una pagina que no dice como estaba guarda igual", async () => {
  const { resultado, llamadas } = await editar({ editar_evento_comunidad_v2: () => GUARDADO }, SIN_DECIR_COMO_ESTABA);
  assert.deepEqual(resultado, { data: { avisoCambio: true } });
  assert.deepEqual(llamadas, [["editar_evento_comunidad_v2", ARGUMENTOS]]);
});

test("si la base todavia no tiene la funcion, guarda con la de siempre", async () => {
  const { resultado, llamadas, reportes } = await editar({ editar_evento_comunidad: () => GUARDADO });
  assert.deepEqual(resultado, { data: { avisoCambio: true } });
  assert.deepEqual(llamadas, [
    ["editar_evento_comunidad_v2", { ...ARGUMENTOS, p_abierto: ABIERTO }],
    ["editar_evento_comunidad", ARGUMENTOS],
  ]);
  assert.deepEqual(reportes, []);
});

test("si alguien mas lo cambio, contesta tambien como quedo, con su foto", async () => {
  const ahora = { ...FILA, titulo: "Bazar de Reyes", soy_mando: true };
  const { resultado, llamadas, reportes } = await editar({
    editar_evento_comunidad_v2: () => CAMBIO,
    detalle_evento: () => bien([ahora]),
  });
  assert.deepEqual(resultado, { error: SE_DICE, comoQuedo: { ...ahora, foto_url: `https://fotos.invalid/${FOTO}` } });
  assert.deepEqual(llamadas.at(-1), ["detalle_evento", { p_event_id: EVENTO }]);
  assert.deepEqual(llamadas.map(([funcion]) => funcion), ["editar_evento_comunidad_v2", "detalle_evento"]);
  assert.deepEqual(reportes, [], "es una respuesta, no un fallo");
});

for (const [caso, detalle, reportados] of [
  ["la lectura falla", rechazo(503, "PGRST000", "sin base"), 1],
  ["la base no lo devuelve", bien([]), 0],
] as const) {
  test(`si ${caso}, el motivo llega igual y no se inventa como quedo`, async () => {
    const { resultado, reportes } = await editar({ editar_evento_comunidad_v2: () => CAMBIO, detalle_evento: () => detalle });
    assert.deepEqual(resultado, { error: SE_DICE });
    assert.equal(reportes.length, reportados);
  });
}

test("con otro rechazo no se lee nada mas", async () => {
  const { resultado, llamadas, reportes } = await editar({
    editar_evento_comunidad_v2: () => rechazo(400, "22023", "Ese evento esta cancelado."),
  });
  assert.deepEqual(resultado, { error: "Ese evento está cancelado." });
  assert.equal(llamadas.length, 1);
  assert.deepEqual(reportes, []);
});
