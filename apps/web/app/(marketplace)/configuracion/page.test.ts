/**
 * La fila «Mis redes» de Configuración (configuracion/page.tsx): sale con la bandera
 * encendida y para quien vende. Apagada, la página ni pregunta si vende.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const ANA = "30000000-0000-4000-8000-000000000001";
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";

interface Escena { bandera?: string; perfil?: Fila[]; fallo?: RespuestaFalsa }

const antes = process.env[BANDERA];
afterEach(() => {
  if (antes === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = antes;
});

/** Los enlaces a «Mis redes», y lo que la página le pidió a la base. */
async function abrir({ bandera, perfil = [{ es_vendedor: true }], fallo }: Escena) {
  if (bandera === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = bandera;
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { profiles: perfil }, errores: fallo && { profiles: fallo } });
  const { default: Configuracion } = await cargarReal<{ default: (props: { searchParams: Promise<object> }) => Promise<unknown> }>(
    "app/(marketplace)/configuracion/page.tsx",
    {
      stubs: {
        "@/lib/supabase/server": { createClient: async () => cliente },
        "next/navigation": { redirect: (destino: string) => assert.fail(`redirige a ${destino}`) },
      },
      aislarEntrada: { reales: ["next/link", "lucide-react", "@/lib/pagos/flag", "@/lib/redes/bandera-conectar"] },
    },
  );
  const arbol = await Configuracion({ searchParams: Promise.resolve({}) });
  // Que la página se pintó: sin esto, «no sale la fila» pasaría con la página vacía.
  assert.equal(buscarPorProp(arbol, "href", "/configuracion/notificaciones").length, 1);
  return { filas: buscarPorProp(arbol, "href", "/vender/redes"), peticiones };
}

for (const bandera of [undefined, "0", "true"]) {
  test(`con la bandera ${bandera ?? "sin poner"} no sale la fila ni se pregunta si vende`, async () => {
    const { filas, peticiones } = await abrir({ bandera });
    assert.deepEqual(filas, []);
    assert.deepEqual(peticiones, []);
  });
}

test("encendida, quien vende la ve", async () => {
  const { filas, peticiones } = await abrir({ bandera: "1" });
  assert.deepEqual(filas.map((fila) => textoDe(fila.children)), ["Mis redes"]);
  assert.equal(new URL(peticiones[0]!.url).searchParams.get("id"), `eq.${ANA}`);
});

for (const [caso, escena] of [
  ["no vende", { perfil: [{ es_vendedor: false }] }],
  ["no se sabe si vende", { perfil: [{ es_vendedor: null }] }],
  ["no se puede leer su perfil", { fallo: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base", details: null, hint: null } } }],
] as const) {
  test(`encendida, si ${caso} no sale y el resto de la página sigue`, async () => {
    const { filas } = await abrir({ bandera: "1", ...escena, perfil: "perfil" in escena ? [...escena.perfil] : undefined });
    assert.deepEqual(filas, []);
  });
}
