/** Las sugerencias de la barra de búsqueda cuando una de sus dos lecturas falla. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../lib/pruebas/supabase-falso";

const CAIDA = { status: 500, body: { code: "57014", message: "corte" } };

async function sugerir(errores: OpcionesSupabaseFalso["errores"], publicaciones: Array<{ titulo: string }> = []) {
  const reportarError = espia<[unknown, { tags?: { action?: string } }]>();
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const { cliente } = crearSupabaseFalso({ usuario: null, tablas: { products_services: publicaciones, profiles: [] }, errores });
  const { useSearchSuggestions } = await cargarReal<typeof import("./use-search-suggestions")>("hooks/use-search-suggestions.ts", {
    stubs: { react, "@/lib/supabase/client": { createClient: () => cliente }, "@/lib/observability/reportar": { reportarError } },
  });
  const pantalla = pintor.montar(() => useSearchSuggestions("pan"), {});
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    pantalla.arbol();
    correr();
    mock.timers.tick(300);
  } finally {
    mock.timers.reset();
  }
  const estado = () => pantalla.arbol() as unknown as ReturnType<typeof useSearchSuggestions>;
  for (let i = 0; i < 50 && estado().loading; i++) await new Promise((listo) => setImmediate(listo));
  return { ...estado(), acciones: reportarError.llamadas.map(([, contexto]) => contexto?.tags?.action) };
}

test("si una lectura falla se sabe y se reporta, y lo que sí llegó se sigue sugiriendo", async () => {
  assert.deepEqual(await sugerir({}), { suggestions: [], loading: false, fallo: false, acciones: [] });
  assert.deepEqual(await sugerir({ products_services: CAIDA }), { suggestions: [], loading: false, fallo: true, acciones: ["sugerencias_busqueda"] });
  assert.deepEqual(await sugerir({ profiles: CAIDA }, [{ titulo: "Pan de muerto" }]), {
    suggestions: ["pan de muerto"], loading: false, fallo: true, acciones: ["sugerencias_busqueda"],
  });
});
