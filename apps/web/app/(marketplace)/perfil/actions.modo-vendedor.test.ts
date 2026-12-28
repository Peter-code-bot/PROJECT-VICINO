/**
 * Un «Editar perfil» que se quedó abierto no sabe si el modo vendedor cambió en
 * otra pantalla. Aquí va con el cliente de Supabase real y una base de mentira.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./actions");

const NEGOCIO = { seller_type: "business", nombre_negocio: "Panes Ana", descripcion_negocio: "Pan del día", metodos_pago_aceptados: "Efectivo" };
const VENDE = { es_vendedor: true, ...NEGOCIO };
/** Al apagarlo, la base conserva los datos del negocio y devuelve el tipo a «casual». */
const NO_VENDE = { ...NEGOCIO, es_vendedor: false, seller_type: "casual" };

/** Lo que manda siempre el formulario, aunque la sección del vendedor esté cerrada. */
const SIN_TOCAR = { nombre: "Ana", bio: "La bio nueva", seller_type: "casual", metodos_pago_aceptados: "", whatsapp_numero: "", enlaces_formulario: "2" };
const COMO_VENDEDOR = { ...SIN_TOCAR, ...NEGOCIO, whatsapp_numero: "522221234567" };

/** Guarda `campos` con `perfil` en la base y devuelve lo que se mandó a escribir. */
async function guardar(campos: Record<string, string>, perfil: object, errores?: OpcionesSupabaseFalso["errores"]) {
  const bien = () => ({ status: 200, body: {} });
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "00000000-0000-4000-8000-000000000001" },
    tablas: { profiles: [{ ...perfil }] },
    errores,
    rpc: { update_profile_and_pause_products: bien, guardar_enlaces_negocio: bien },
  });
  const { updateProfile } = await cargarReal<Acciones>("app/(marketplace)/perfil/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
      "next/headers": { cookies: async () => ({ get: () => undefined, delete: () => undefined }) },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  const datos = new FormData();
  for (const [campo, valor] of Object.entries(campos)) datos.set(campo, valor);
  const resultado = await updateProfile(datos);
  const mandado = (rpc: string) => peticiones.find(({ recurso }) => recurso === `rpc/${rpc}`)?.cuerpo as Record<string, unknown> | undefined;
  return {
    resultado,
    perfil: mandado("update_profile_and_pause_products"),
    enlaces: mandado("guardar_enlaces_negocio")?.p_enlaces as Record<string, unknown> | undefined,
  };
}

test("un formulario abierto antes de empezar a vender guarda lo personal y no apaga la venta", async () => {
  const { resultado, perfil, enlaces } = await guardar({ ...SIN_TOCAR, es_vendedor_al_abrir: "no" }, VENDE);
  assert.deepEqual(resultado, { success: true });
  assert.equal(perfil?.p_bio, "La bio nueva");
  assert.equal(perfil?.p_es_vendedor, true);
  assert.deepEqual(
    [perfil?.p_seller_type, perfil?.p_nombre_negocio, perfil?.p_descripcion_negocio, perfil?.p_metodos_pago_aceptados],
    ["business", "Panes Ana", "Pan del día", "Efectivo"],
    "su negocio se queda como estaba",
  );
  assert.equal(enlaces, undefined, "sus enlaces tampoco se tocan");
});

test("ni pide el nombre de la tienda en un formulario que no lo enseña", async () => {
  // Quien se registró como «Negocio» sin ponerle nombre lleva el tipo escondido.
  const { resultado, perfil } = await guardar({ ...SIN_TOCAR, seller_type: "business", es_vendedor_al_abrir: "no" }, VENDE);
  assert.deepEqual(resultado, { success: true });
  assert.equal(perfil?.p_nombre_negocio, "Panes Ana");
});

test("un formulario abierto cuando vendía no vuelve a encender lo que se apagó después", async () => {
  const { resultado, perfil, enlaces } = await guardar({ ...COMO_VENDEDOR, es_vendedor_al_abrir: "si", es_vendedor: "on" }, NO_VENDE);
  assert.deepEqual(resultado, { success: true });
  assert.equal(perfil?.p_bio, "La bio nueva");
  assert.equal(perfil?.p_es_vendedor, false);
  assert.equal(enlaces?.whatsapp_numero ?? null, null, "ni vuelve a publicar los enlaces que se quitaron");
});

test("quien apaga la casilla sí lo apaga, y quien sigue vendiendo guarda su negocio", async () => {
  const apagado = await guardar({ ...COMO_VENDEDOR, es_vendedor_al_abrir: "si" }, VENDE);
  assert.equal(apagado.perfil?.p_es_vendedor, false);
  assert.equal(apagado.enlaces, undefined, "el mismo RPC apaga el modo, pausa las publicaciones y quita los enlaces");

  const encendido = await guardar({ ...COMO_VENDEDOR, nombre_negocio: "Panes de Ana", es_vendedor_al_abrir: "si", es_vendedor: "on" }, VENDE);
  assert.equal(encendido.perfil?.p_es_vendedor, true);
  assert.equal(encendido.perfil?.p_nombre_negocio, "Panes de Ana");
  assert.equal(encendido.enlaces?.whatsapp_numero, "522221234567");
});

test("un nombre en blanco no se guarda: quedaba como «Usuario»", async () => {
  for (const nombre of ["", "   ", "\u00a0\t"]) {
    const { resultado, perfil } = await guardar({ ...SIN_TOCAR, nombre, es_vendedor_al_abrir: "no" }, NO_VENDE);
    assert.deepEqual(resultado, { error: "Escribe tu nombre." });
    assert.equal(perfil, undefined, "no se manda nada a la base");
  }
});

test("el nombre de la tienda en blanco tampoco", async () => {
  const { resultado, perfil } = await guardar({ ...COMO_VENDEDOR, nombre_negocio: "   ", es_vendedor_al_abrir: "si", es_vendedor: "on" }, VENDE);
  assert.match(String("error" in resultado && resultado.error), /Escribe el nombre de la tienda/);
  assert.equal(perfil, undefined);
});

test("quien no vende guarda como siempre", async () => {
  const { resultado, perfil } = await guardar({ ...SIN_TOCAR, es_vendedor_al_abrir: "no" }, { ...NO_VENDE, es_vendedor: null });
  assert.deepEqual(resultado, { success: true });
  assert.equal(perfil?.p_es_vendedor, false);
});

test("si no se puede leer cómo está el modo vendedor, no se guarda nada a ciegas", async () => {
  const { resultado, perfil, enlaces } = await guardar({ ...SIN_TOCAR, es_vendedor_al_abrir: "no" }, VENDE, {
    profiles: { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } },
  });
  assert.deepEqual(resultado, { error: "No se pudo guardar tu perfil. Intenta de nuevo." });
  assert.deepEqual([perfil, enlaces], [undefined, undefined]);
});
