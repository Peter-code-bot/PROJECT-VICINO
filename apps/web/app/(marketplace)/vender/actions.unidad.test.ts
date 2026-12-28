/**
 * Al publicar y al editar se guarda por qué se cobra el precio (por hora, por mes…). Es opcional, y una base que
 * todavía no tiene la columna no impide publicar ni guardar: queda el precio solo, y a quien eligió una se le dice.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const UID = "00000000-0000-4000-8000-000000000001";
const PID = "00000000-0000-4000-8000-0000000000aa";
const YA_SALIO: RespuestaFalsa = {
  status: 409, body: { code: "23505", message: 'duplicate key value violates unique constraint "products_services_pkey"' },
};
/** Lo que contesta PostgREST si el cuerpo nombra una columna que no conoce. No escribe nada. */
const sinColumna = (columna: string): RespuestaFalsa => ({
  status: 400, body: { code: "PGRST204", message: `Could not find the '${columna}' column of 'products_services' in the schema cache` },
});

const SIN_LA_COLUMNA: Caso["contesta"] = (_metodo, cuerpo) => ("unidad_precio" in cuerpo ? sinColumna("unidad_precio") : undefined);

interface Caso {
  accion?: "publicar" | "guardar";
  campos?: Record<string, string>;
  /** Lo que contesta la base a cada escritura de la publicación. Sin nada, queda. */
  contesta?: (metodo: string, cuerpo: Record<string, unknown>) => RespuestaFalsa | undefined;
}

async function mandar({ accion = "publicar", campos = {}, contesta }: Caso) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: UID },
    tablas: { products_services: [{ id: PID, slug: "cuarto-a1b2", categoria: "inmuebles", tipo: "servicio", estatus: "disponible", galeria_imagenes: [] }] },
    rpc: { cambiar_categorias_de_publicacion: () => ({ status: 200, body: null }) },
    alPedir: ({ metodo, recurso, cuerpo }) =>
      recurso === "products_services" && metodo !== "GET" ? contesta?.(metodo, cuerpo as Record<string, unknown>) : undefined,
  });
  const sentry = sentryEspia();
  const acciones = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/media/cleanup": { cleanupRemovedMedia: async () => {} },
      "next/navigation": { redirect: (url: string) => { throw new Error(`redirect:${url}`); }, RedirectType: { replace: "replace" } },
      "@sentry/nextjs": sentry,
    },
  });
  const formData = new FormData();
  for (const [nombre, valor] of Object.entries({
    titulo: "Cuarto amueblado", precio: "3500", modo_precio: "precio", tipo: "servicio", tipo_entrega: "acordar_chat",
    categories: JSON.stringify([{ slug: "inmuebles", is_primary: true }]), ubicacion_lat: "19.04", ubicacion_lng: "-98.21",
    galeria_imagenes: "[]", termina_lo_que_falte: "1", ...(accion === "publicar" ? { publicacion_id: PID } : {}), ...campos,
  })) formData.set(nombre, valor);
  let fin: unknown;
  try {
    fin = accion === "publicar" ? await acciones.createProduct(formData) : await acciones.updateProductFull(PID, formData);
  } catch (error) { fin = (error as Error).message; }
  const escrituras = peticiones.filter(({ metodo, recurso }) => recurso === "products_services" && metodo !== "GET");
  return {
    fin,
    metodos: escrituras.map(({ metodo }) => metodo),
    /** Lo que se mandó en cada escritura; «no va» si el cuerpo no nombra la columna. */
    unidades: escrituras.map(({ cuerpo }) => ("unidad_precio" in (cuerpo as object) ? (cuerpo as { unidad_precio: unknown }).unidad_precio : "no va")),
    precios: escrituras.map(({ cuerpo }) => (cuerpo as { precio: unknown }).precio),
    avisos: [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas],
  };
}

const PUBLICADA = "redirect:/inmuebles/cuarto-a1b2?from=publication&nueva=1";
const GUARDADA = "redirect:/inmuebles/cuarto-a1b2?from=publication";
const FALTA = {
  publicar: "Tu publicación ya salió, pero todavía no pudimos guardar por qué se cobra: el precio se ve solo. En unos minutos vuelve a tocar «Publicar» para terminar: no saldrá repetida.",
  guardar: "Se guardó todo menos por qué se cobra el precio. En unos minutos vuelve a tocar «Guardar» para terminar.",
};

test("al publicar se guarda la que se eligió, con el precio como se escribió", async () => {
  const { fin, unidades, precios, avisos } = await mandar({ campos: { unidad_precio: "mes" } });
  assert.deepEqual([fin, unidades, precios, avisos], [PUBLICADA, ["mes"], [3500], []]);
});

test("sin elegir, o sin precio, al publicar ni se nombra", async () => {
  const casos: Array<Record<string, string>> = [{}, { unidad_precio: "" }, { unidad_precio: "mes", modo_precio: "cotizacion", precio: "" }];
  for (const campos of casos) {
    const { fin, unidades } = await mandar({ campos });
    assert.deepEqual([fin, unidades], [PUBLICADA, ["no va"]], JSON.stringify(campos));
  }
});

test("al editar se cambia, se quita, y un formulario que no la trae no la toca", async () => {
  for (const [campos, queda] of [
    [{ unidad_precio: "hora" }, "hora"],
    [{ unidad_precio: "" }, null],
    [{ unidad_precio: "hora", modo_precio: "cotizacion", precio: "" }, null],
    [{}, "no va"],
  ] as const) {
    const { fin, unidades, avisos } = await mandar({ accion: "guardar", campos });
    assert.deepEqual([fin, unidades, avisos], [GUARDADA, [queda], []], JSON.stringify(campos));
  }
});

test("otra palabra no pasa, y se dice en español", async () => {
  for (const accion of ["publicar", "guardar"] as const) {
    const { fin, metodos } = await mandar({ accion, campos: { unidad_precio: "semana" } });
    assert.deepEqual([fin, metodos], [{ error: "Elige de la lista por qué se cobra" }, []]);
  }
});

for (const [accion, fin, metodo] of [["publicar", PUBLICADA, "POST"], ["guardar", GUARDADA, "PATCH"]] as const) {
  test(`al ${accion}, si la base todavía no tiene la columna, queda todo lo demás y se dice qué faltó`, async () => {
    const elegida = await mandar({ accion, contesta: SIN_LA_COLUMNA, campos: { unidad_precio: "mes" } });
    assert.deepEqual([elegida.fin, elegida.metodos, elegida.unidades], [{ error: FALTA[accion], guardada: true }, [metodo, metodo], ["mes", "no va"]]);
    assert.equal(elegida.avisos.length, 1, "también a Sentry");
    assert.doesNotMatch(JSON.stringify(elegida.avisos), new RegExp(`${UID}|${PID}|Cuarto`));
    // Quien no eligió ninguna no pierde nada: termina como siempre.
    const vacia = await mandar({ accion, contesta: SIN_LA_COLUMNA, campos: { unidad_precio: "" } });
    assert.deepEqual([vacia.fin, vacia.unidades, vacia.avisos], [fin, accion === "guardar" ? [null, "no va"] : ["no va"], []]);
    const sinNombrarla = await mandar({ accion, contesta: SIN_LA_COLUMNA });
    assert.deepEqual([sinNombrarla.fin, sinNombrarla.unidades, sinNombrarla.avisos], [fin, ["no va"], []]);
  });

  test(`al ${accion}, cualquier otro rechazo se dice y no se repite`, async () => {
    for (const rechazo of [sinColumna("color"), { status: 400, body: { code: "23514", message: 'violates check constraint "products_services_unidad_precio_check"' } }]) {
      const { fin: contestado, metodos } = await mandar({ accion, contesta: () => rechazo, campos: { unidad_precio: "mes" } });
      assert.match((contestado as { error: string }).error, /^No se pudo (publicar|guardar)\./);
      assert.deepEqual(metodos, [metodo]);
    }
  });
}

test("otro toque en «Publicar» la termina en cuanto la base la guarda; mientras no, lo vuelve a decir", async () => {
  const yaSalio: Caso["contesta"] = (metodo) => (metodo === "POST" ? YA_SALIO : undefined);
  const todavia = await mandar({ contesta: (metodo, cuerpo) => SIN_LA_COLUMNA(metodo, cuerpo) ?? yaSalio(metodo, cuerpo), campos: { unidad_precio: "mes" } });
  assert.deepEqual([todavia.fin, todavia.metodos], [{ error: FALTA.publicar, guardada: true }, ["POST", "POST", "PATCH", "PATCH"]]);
  const terminada = await mandar({ contesta: yaSalio, campos: { unidad_precio: "mes" } });
  assert.deepEqual([terminada.fin, terminada.unidades.at(-1), terminada.avisos], [PUBLICADA, "mes", []]);
});

test("al repetir una que ya había salido queda la de este envío, también si se recuperó: lo recuperado trae la que tenía", async () => {
  const contesta: Caso["contesta"] = (metodo) => (metodo === "POST" ? YA_SALIO : undefined);
  const elegida = await mandar({ contesta, campos: { unidad_precio: "mes" } });
  assert.deepEqual([elegida.metodos, elegida.unidades], [["POST", "PATCH"], ["mes", "mes"]]);
  const quitada = await mandar({ contesta, campos: { unidad_precio: "" } });
  assert.deepEqual(quitada.unidades, ["no va", null]);
  const recuperada = await mandar({ contesta, campos: { unidad_precio: "", recuperado: "1" } });
  assert.deepEqual(recuperada.unidades, ["no va", null]);
});
