/**
 * La fila «Mis redes» de Configuración (configuracion/page.tsx): sale con la bandera encendida
 * para quien vende, y también sin ella para quien ya conectó alguna por su cuenta. Apagada, la
 * página ni pregunta si vende.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const ANA = "30000000-0000-4000-8000-000000000001";
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
/** Las de las bandejas: apagadas las tres, las tablas de las cuentas pueden no existir. */
const BANDEJAS = ["NEXT_PUBLIC_VICINO_BANDEJA_META", "NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP"] as const;

interface Escena { bandera?: string; bandeja?: (typeof BANDEJAS)[number]; perfil?: Fila[]; canales?: Fila[]; numeros?: Fila[]; fallos?: Record<string, RespuestaFalsa> }

const SIN_BASE: RespuestaFalsa = { status: 503, body: { code: "PGRST000", message: "sin conexion con la base", details: null, hint: null } };
const SUYA: Fila = { id: "c1", negocio_id: ANA, plataforma: "messenger", origen: "vendedor", conexion: "bien" };
const SU_NUMERO: Fila = { id: "c2", negocio_id: ANA, phone_number_id: "400000000000004", waba_id: "600000000000006", origen: "vendedor", conexion: "bien" };

const poner = (nombre: string, valor: string | undefined) => {
  if (valor === undefined) delete process.env[nombre];
  else process.env[nombre] = valor;
};
const antes = [BANDERA, ...BANDEJAS].map((nombre) => [nombre, process.env[nombre]] as const);
afterEach(() => { for (const [nombre, valor] of antes) poner(nombre, valor); });

/** Los enlaces a «Mis redes», y lo que la página le pidió a la base. */
async function abrir({ bandera, bandeja, perfil = [{ es_vendedor: true }], canales = [], numeros = [], fallos }: Escena) {
  poner(BANDERA, bandera);
  for (const una of BANDEJAS) poner(una, una === bandeja ? "1" : undefined);
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { profiles: perfil, canales_meta: canales, canales_whatsapp: numeros }, errores: fallos });
  const { default: Configuracion } = await cargarReal<{ default: (props: { searchParams: Promise<object> }) => Promise<unknown> }>(
    "app/(marketplace)/configuracion/page.tsx",
    {
      stubs: {
        "@/lib/supabase/server": { createClient: async () => cliente },
        "next/navigation": { redirect: (destino: string) => assert.fail(`redirige a ${destino}`) },
      },
      aislarEntrada: { reales: ["next/link", "lucide-react", "@/lib/pagos/flag", "@/lib/redes/conexiones"] },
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

  for (const bandeja of BANDEJAS) {
    test(`con la bandera ${bandera ?? "sin poner"} y ${bandeja} encendida, la ve solo quien ya conectó alguna por su cuenta`, async () => {
      for (const [canales, numeros, cuantas] of [
        [[], [], 0],
        [[{ ...SUYA, origen: "equipo" }], [{ ...SU_NUMERO, origen: "equipo" }], 0],
        [[SUYA], [], 1],
        [[{ ...SUYA, conexion: "desconectada" }], [], 1],
        [[], [SU_NUMERO], 1],
        [[], [{ ...SU_NUMERO, conexion: "desconectada" }], 1],
      ] as const) {
        const { filas, peticiones } = await abrir({ bandera, bandeja, canales: [...canales], numeros: [...numeros] });
        assert.equal(filas.length, cuantas, JSON.stringify([canales, numeros]));
        assert.deepEqual(peticiones.map(({ recurso }) => recurso).sort(), ["canales_meta", "canales_whatsapp"]);
        for (const { url } of peticiones) assert.equal(new URL(url).searchParams.get("negocio_id"), `eq.${ANA}`);
      }
      assert.deepEqual((await abrir({ bandera, bandeja, canales: [SUYA], fallos: { canales_meta: SIN_BASE } })).filas, []);
    });
  }
}

test("encendida, quien vende la ve, y no hace falta mirar qué conectó", async () => {
  const { filas, peticiones } = await abrir({ bandera: "1" });
  assert.deepEqual(filas.map((fila) => textoDe(fila.children)), ["Mis redes"]);
  assert.equal(new URL(peticiones[0]!.url).searchParams.get("id"), `eq.${ANA}`);
  assert.deepEqual(peticiones.map(({ recurso }) => recurso), ["profiles"]);
});

test("encendida, quien dejó de vender la sigue viendo si conectó alguna", async () => {
  assert.equal((await abrir({ bandera: "1", perfil: [{ es_vendedor: false }], canales: [SUYA] })).filas.length, 1);
});

for (const [caso, escena] of [
  ["no vende", { perfil: [{ es_vendedor: false }] }],
  ["no se sabe si vende", { perfil: [{ es_vendedor: null }] }],
  ["no se puede leer su perfil", { fallos: { profiles: SIN_BASE } }],
  ["no se puede leer nada", { fallos: { profiles: SIN_BASE, canales_meta: SIN_BASE } }],
] as const) {
  test(`encendida, si ${caso} no sale y el resto de la página sigue`, async () => {
    const { filas } = await abrir({ bandera: "1", ...escena, perfil: "perfil" in escena ? [...escena.perfil] : undefined });
    assert.deepEqual(filas, []);
  });
}
