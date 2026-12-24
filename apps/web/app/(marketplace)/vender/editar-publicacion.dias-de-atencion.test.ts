/**
 * Abrir «Editar publicación» de quien da citas: el formulario recibe los días que atiende y las citas que tiene por
 * venir. Se leen aparte de la publicación: si fallan, el formulario abre igual y no los da por «todos».
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

process.env.TZ = "UTC";

const PUBLICACION = "00000000-0000-4000-8000-0000000000c1";
const SERVICIO: Fila = {
  id: PUBLICACION, titulo: "Clases de prueba", descripcion: "Sintético", precio: 100, modo_precio: "precio",
  tipo: "servicio", categoria: "educacion", ubicacion: "Colonia Inventada", tipo_entrega: "acordar_chat",
  estado: null, color: null, precio_negociable: false, allow_appointments: true, appointment_start_time: "09:00:00",
  appointment_end_time: "18:00:00", appointment_duration_minutes: 60, imagen_principal: null, galeria_imagenes: [],
};
const cita = (fecha: string, empieza: string, termina: string): Fila =>
  ({ appointment_date: fecha, appointment_start: `${empieza}:00`, appointment_end: `${termina}:00` });
const conError = (code: string, message: string): RespuestaFalsa => ({ status: 400, body: { code, message, details: null, hint: null } });
const SIN_COLUMNA = conError("42703", "column products_services.appointment_days does not exist");
const FALLO = conError("57014", "canceling statement due to statement timeout");

interface Escena {
  servicio?: Fila;
  /** Lo que contesta la base al pedir los días, o los días. */
  dias?: number[] | null | RespuestaFalsa;
  citas?: Fila[] | RespuestaFalsa;
}
const esFalla = (algo: unknown): algo is RespuestaFalsa => typeof algo === "object" && algo !== null && "status" in algo;

/** Lo que recibe el formulario al abrirse un martes, 22 de diciembre de 2026, a esa hora de Puebla. */
async function abrir({ servicio = SERVICIO, dias = null, citas = [] }: Escena, hora = "10:00") {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "00000000-0000-4000-8000-0000000000b1" },
    tablas: { products_services: [servicio], product_categories: [{ is_primary: true, categories: { slug: "educacion" } }] },
    rpc: { ubicacion_de_mi_publicacion: () => ({ status: 200, body: { lat: 19.04, lng: -98.2, precision: "exacta", revision: 2 } }) },
    alPedir: ({ recurso, url }) => {
      const pide = new URL(url).searchParams;
      if (recurso === "appointments") return esFalla(citas) ? citas : { status: 200, body: citas };
      if (recurso !== "products_services" || !pide.get("select")?.includes("appointment_days")) return undefined;
      // La publicación no puede depender de una columna que la base quizá no tiene.
      assert.equal(pide.get("select"), "appointment_days");
      return esFalla(dias) ? dias : { status: 200, body: [{ appointment_days: dias }] };
    },
  });
  const ProductForm = () => null;
  const reportarError = espia();
  const { default: Pagina } = await cargarReal<{ default: (props: { params: Promise<{ id: string }> }) => Promise<unknown> }>(
    "app/(marketplace)/vender/[id]/editar/page.tsx",
    {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "@/lib/observability/reportar": { reportarError },
        "next/navigation": { redirect: () => assert.fail("no debería redirigir"), notFound: () => assert.fail("la publicación existe") },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "../../product-form": { ProductForm },
      },
    },
  );
  mock.timers.enable({ apis: ["Date"], now: new Date(`2026-12-22T${hora}:00-06:00`) });
  try {
    const arbol = await Pagina({ params: Promise.resolve({ id: PUBLICACION }) });
    const props = buscarElementos(arbol, ProductForm)[0]?.props as { initialValues: Record<string, unknown>; citasPorVenir?: unknown };
    return {
      titulo: props.initialValues.titulo,
      dias: props.initialValues.appointment_days,
      citasPorVenir: props.citasPorVenir,
      avisos: reportarError.llamadas.length,
      consultaDeCitas: peticiones.filter(({ recurso }) => recurso === "appointments").map(({ url }) => new URL(url).searchParams),
    };
  } finally {
    mock.timers.reset();
  }
}

test("abre con los días guardados; sin valor son todos", async () => {
  assert.deepEqual((await abrir({ dias: [1, 2, 3, 4, 5] })).dias, [1, 2, 3, 4, 5]);
  assert.equal((await abrir({ dias: null })).dias, null);
});

test("en una base que todavía no guarda los días abre igual, con todos", async () => {
  const { titulo, dias, avisos } = await abrir({ dias: SIN_COLUMNA });
  assert.deepEqual([titulo, dias, avisos], ["Clases de prueba", null, 0]);
});

test("si los días no se pueden leer abre igual, sin darlos por «todos», y se reporta", async () => {
  const { titulo, dias, avisos } = await abrir({ dias: FALLO });
  assert.deepEqual([titulo, dias, avisos], ["Clases de prueba", undefined, 1]);
});

test("recibe las citas confirmadas de esa publicación que no han terminado: su día y sus horas", async () => {
  const citas = [
    cita("2026-12-22", "09:00", "10:00"), // Hoy martes, y ya terminó a las 10:30.
    cita("2026-12-22", "10:00", "11:00"),
    cita("2026-12-26", "09:00", "10:00"),
    cita("2026-12-27", "09:00", "10:00"),
    cita("2027-01-03", "17:00", "18:00"),
  ];
  const { citasPorVenir, consultaDeCitas } = await abrir({ citas }, "10:30");
  assert.deepEqual(citasPorVenir, [
    { dia: 2, empieza: "10:00", termina: "11:00" },
    { dia: 6, empieza: "09:00", termina: "10:00" },
    { dia: 7, empieza: "09:00", termina: "10:00" },
    { dia: 7, empieza: "17:00", termina: "18:00" },
  ]);
  assert.equal(consultaDeCitas.length, 1);
  const [consulta] = consultaDeCitas;
  assert.deepEqual(["product_id", "status", "appointment_date"].map((filtro) => consulta?.get(filtro)), [`eq.${PUBLICACION}`, "eq.confirmed", "gte.2026-12-21"]);
  // Quién agendó no hace falta.
  assert.equal(consulta?.get("select"), "appointment_date,appointment_start,appointment_end");
});

test("una cita de madrugada cuenta en el día en que empezó la jornada", async () => {
  const servicio = { ...SERVICIO, appointment_start_time: "20:00:00", appointment_end_time: "02:00:00" };
  // La 1:00 del domingo es de la noche del sábado.
  const { citasPorVenir } = await abrir({ servicio, citas: [cita("2026-12-27", "01:00", "02:00"), cita("2026-12-27", "20:00", "21:00")] });
  assert.deepEqual(citasPorVenir, [{ dia: 6, empieza: "01:00", termina: "02:00" }, { dia: 7, empieza: "20:00", termina: "21:00" }]);
});

test("si las citas no se pueden leer abre igual, lo dice el formulario y se reporta", async () => {
  const { titulo, citasPorVenir, avisos } = await abrir({ dias: [1], citas: FALLO });
  assert.deepEqual([titulo, citasPorVenir, avisos], ["Clases de prueba", null, 1]);
});

test("en un producto no se pregunta por días ni por citas", async () => {
  const { dias, citasPorVenir, consultaDeCitas } = await abrir({ servicio: { ...SERVICIO, tipo: "producto", allow_appointments: false }, dias: FALLO });
  assert.deepEqual([dias, citasPorVenir, consultaDeCitas], [undefined, undefined, []]);
});
