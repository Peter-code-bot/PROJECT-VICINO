/**
 * Los días que atiende quien da citas se guardan con la publicación, en el mismo insert o update. Un formulario que no
 * los manda no los toca, y si la base todavía no tiene dónde guardarlos, lo demás se guarda y se dice qué faltó.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Peticion } from "../../../lib/pruebas/supabase-falso";

const UID = "00000000-0000-4000-8000-000000000001";
const PID = "00000000-0000-4000-8000-0000000000aa";
// Lo que contesta PostgREST a una columna que no conoce, y Postgres si PostgREST todavía la recuerda.
const SIN_COLUMNA = {
  PGRST204: "Could not find the 'appointment_days' column of 'products_services' in the schema cache",
  "42703": 'column "appointment_days" of relation "products_services" does not exist',
};

interface Caso {
  accion: "publicar" | "guardar";
  /** Lo que manda el formulario además de lo de siempre. null quita el campo. */
  campos?: Record<string, string | null>;
  /** La base de antes, que no tiene la columna. */
  sinColumna?: keyof typeof SIN_COLUMNA;
  /** Ese id ya se había guardado: es el segundo toque. */
  yaSalio?: boolean;
}

/** Lo que contesta la acción y, de cada escritura de la publicación, su método y sus columnas. */
async function guardar({ accion, campos = {}, sinColumna, yaSalio = false }: Caso) {
  const esDeLaPublicacion = ({ recurso, metodo }: Peticion) => recurso === "products_services" && metodo !== "GET";
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: UID },
    tablas: {
      products_services: [{ id: PID, slug: "clases-a1b2", categoria: "educacion", tipo: "servicio", estatus: "disponible", galeria_imagenes: [] }],
    },
    rpc: {
      avanzar_alta_vendedor: () => ({ status: 200, body: null }),
      cambiar_categorias_de_publicacion: () => ({ status: 200, body: null }),
    },
    alPedir: (peticion) => {
      if (!esDeLaPublicacion(peticion)) return undefined;
      if (sinColumna && "appointment_days" in (peticion.cuerpo as object)) {
        return { status: 400, body: { code: sinColumna, details: null, hint: null, message: SIN_COLUMNA[sinColumna] } };
      }
      return yaSalio && peticion.metodo === "POST"
        ? { status: 409, body: { code: "23505", message: 'duplicate key value violates unique constraint "products_services_pkey"' } }
        : undefined;
    },
  });
  const sentry = sentryEspia();
  const acciones = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "next/navigation": { redirect: (url: string) => { throw new Error(`redirect:${url}`); }, RedirectType: { replace: "replace" } },
      "@sentry/nextjs": sentry,
    },
  });
  const formData = new FormData();
  for (const [nombre, valor] of Object.entries({
    titulo: "Clases de guitarra", precio: "200", modo_precio: "precio", tipo: "servicio", tipo_entrega: "acordar_chat",
    categories: JSON.stringify([{ slug: "educacion", is_primary: true }]), ubicacion_lat: "19.04", ubicacion_lng: "-98.21",
    galeria_imagenes: "[]", termina_lo_que_falte: "1", ...(accion === "publicar" ? { publicacion_id: PID } : {}),
    allow_appointments: "true", appointment_start_time: "09:00", appointment_end_time: "18:00", appointment_duration_minutes: "60",
    appointment_days: "1,2,3,4,5", ...campos,
  })) if (valor !== null) formData.set(nombre, valor);
  let fin: unknown;
  try {
    fin = accion === "publicar" ? await acciones.createProduct(formData) : await acciones.updateProductFull(PID, formData);
  } catch (error) { fin = (error as Error).message; }
  return {
    fin,
    escrituras: peticiones.filter(esDeLaPublicacion).map(({ metodo, cuerpo }) => [metodo, cuerpo as Record<string, unknown>] as const),
    avisos: [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas],
  };
}

const A_LA_FICHA = {
  publicar: "redirect:/educacion/clases-a1b2?from=publication&nueva=1",
  guardar: "redirect:/educacion/clases-a1b2?from=publication",
};
const METODO = { publicar: "POST", guardar: "PATCH" };
const FALTAN = {
  publicar: "Tu publicación ya salió, pero todavía no pudimos guardar los días que atiendes: por ahora son todos. En unos minutos vuelve a tocar «Publicar» para terminar: no saldrá repetida.",
  guardar: "Se guardó todo menos los días que atiendes. En unos minutos vuelve a tocar «Guardar» para terminar.",
};

for (const accion of ["publicar", "guardar"] as const) {
  test(`al ${accion}, los días van con lo demás en una sola escritura`, async () => {
    const { fin, escrituras, avisos } = await guardar({ accion });
    assert.equal(fin, A_LA_FICHA[accion]);
    assert.deepEqual(escrituras.map(([metodo, fila]) => [metodo, fila.appointment_days, fila.appointment_start_time]), [[METODO[accion], [1, 2, 3, 4, 5], "09:00"]]);
    assert.deepEqual(avisos, []);
  });

  test(`al ${accion}, los siete días son «todos»: sin valor, como lo publicado de antes`, async () => {
    const { fin, escrituras } = await guardar({ accion, campos: { appointment_days: "1,2,3,4,5,6,7" } });
    assert.equal(fin, A_LA_FICHA[accion]);
    assert.deepEqual(escrituras.map(([, fila]) => fila.appointment_days), [null]);
  });

  test(`al ${accion}, un formulario que no manda los días, o sin citas, no los toca`, async () => {
    const sinDias: Record<string, string | null>[] = [{ appointment_days: null }, { allow_appointments: "false" }, { allow_appointments: null }];
    for (const campos of sinDias) {
      const { fin, escrituras } = await guardar({ accion, campos });
      assert.equal(fin, A_LA_FICHA[accion]);
      assert.equal(escrituras.length, 1);
      assert.equal("appointment_days" in escrituras[0]![1], false, JSON.stringify(campos));
    }
  });

  test(`al ${accion}, sin ningún día o con uno que no existe no se guarda nada y se dice`, async () => {
    for (const appointment_days of ["", "0", "1,8", "lunes"]) {
      const { fin, escrituras } = await guardar({ accion, campos: { appointment_days } });
      assert.deepEqual([fin, escrituras], [{ error: "Elige al menos un día para dar citas." }, []], appointment_days);
    }
  });

  test(`al ${accion}, si la base todavía no guarda los días, queda lo demás y se dice qué falta`, async () => {
    for (const sinColumna of ["PGRST204", "42703"] as const) {
      const { fin, escrituras, avisos } = await guardar({ accion, sinColumna });
      assert.deepEqual(fin, { error: FALTAN[accion], guardada: true });
      assert.deepEqual(escrituras.map(([metodo, fila]) => [metodo, fila.appointment_days, fila.titulo]), [
        [METODO[accion], [1, 2, 3, 4, 5], "Clases de guitarra"], [METODO[accion], undefined, "Clases de guitarra"],
      ]);
      assert.deepEqual(avisos, []);
    }
  });

  test(`al ${accion}, si la base todavía no guarda los días y son todos, no hay nada que decir`, async () => {
    const { fin, avisos } = await guardar({ accion, sinColumna: "PGRST204", campos: { appointment_days: "1,2,3,4,5,6,7" } });
    assert.deepEqual([fin, avisos], [A_LA_FICHA[accion], []]);
  });
}

test("el segundo toque en «Publicar» guarda los días en la misma publicación", async () => {
  const { fin, escrituras } = await guardar({ accion: "publicar", yaSalio: true });
  assert.equal(fin, A_LA_FICHA.publicar);
  assert.deepEqual(escrituras.map(([metodo, fila]) => [metodo, fila.appointment_days]), [["POST", [1, 2, 3, 4, 5]], ["PATCH", [1, 2, 3, 4, 5]]]);
  // Mientras la base no los guarde, sigue hablando de publicar.
  assert.deepEqual((await guardar({ accion: "publicar", yaSalio: true, sinColumna: "PGRST204" })).fin, { error: FALTAN.publicar, guardada: true });
});

test("un formulario recuperado con las citas apagadas deja los días como estaban", async () => {
  const { fin, escrituras } = await guardar({ accion: "publicar", yaSalio: true, campos: { recuperado: "1", allow_appointments: "false" } });
  assert.equal(fin, A_LA_FICHA.publicar);
  const [, cambio] = escrituras.find(([metodo]) => metodo === "PATCH")!;
  assert.deepEqual(Object.keys(cambio).filter((columna) => columna.startsWith("appointment_") || columna === "allow_appointments"), []);
});

test("un formulario recuperado nace con los siete días: así no cambia los de la que ya salió, y si apagó alguno, sí", async () => {
  const cambio = async (appointment_days: string) => {
    const { fin, escrituras } = await guardar({ accion: "publicar", yaSalio: true, campos: { recuperado: "1", appointment_days } });
    assert.equal(fin, A_LA_FICHA.publicar);
    return escrituras.find(([metodo]) => metodo === "PATCH")![1];
  };
  const comoNace = await cambio("1,2,3,4,5,6,7");
  assert.deepEqual([comoNace.allow_appointments, "appointment_days" in comoNace], [true, false]);
  assert.deepEqual((await cambio("1,2,3")).appointment_days, [1, 2, 3]);
});
