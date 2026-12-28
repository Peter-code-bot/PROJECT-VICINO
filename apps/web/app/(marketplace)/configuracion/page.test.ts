/**
 * La fila «Mis redes» de Configuración (configuracion/page.tsx): sale con la bandera encendida
 * para las tiendas que habilitó el equipo, y también sin ella para quien ya conectó alguna por
 * su cuenta. Apagada, la página ni pregunta si está habilitada.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const ANA = "30000000-0000-4000-8000-000000000001";
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
/** Las de las bandejas: apagadas las tres, las tablas de las cuentas pueden no existir. */
const BANDEJAS = ["NEXT_PUBLIC_VICINO_BANDEJA_META", "NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP"] as const;

/** `puede`: si el equipo la habilitó, o cómo falla la pregunta. */
interface Escena { bandera?: string; bandeja?: (typeof BANDEJAS)[number]; puede?: boolean | RespuestaFalsa; canales?: Fila[]; numeros?: Fila[]; fallos?: Record<string, RespuestaFalsa> }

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
async function abrir({ bandera, bandeja, puede = true, canales = [], numeros = [], fallos }: Escena) {
  poner(BANDERA, bandera);
  for (const una of BANDEJAS) poner(una, una === bandeja ? "1" : undefined);
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: ANA }, tablas: { canales_meta: canales, canales_whatsapp: numeros }, errores: fallos,
    rpc: { puedo_conectar_redes: () => (typeof puede === "boolean" ? { status: 200, body: puede } : puede) },
  });
  const { default: Configuracion } = await cargarReal<{ default: (props: { searchParams: Promise<object> }) => Promise<unknown> }>(
    "app/(marketplace)/configuracion/page.tsx",
    {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/server": { createClient: async () => cliente },
        "next/navigation": { redirect: (destino: string) => assert.fail(`redirige a ${destino}`) },
      },
      aislarEntrada: { reales: ["next/link", "lucide-react", "@/lib/pagos/flag", "@/lib/redes/conexiones"] },
    },
  );
  const arbol = await Configuracion({ searchParams: Promise.resolve({}) });
  // Que la página se pintó: sin esto, «no sale la fila» pasaría con la página vacía.
  assert.equal(buscarPorProp(arbol, "href", "/configuracion/notificaciones").length, 1);
  const avisos = sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { action: string }).action);
  return { filas: buscarPorProp(arbol, "href", "/vender/redes"), peticiones, avisos };
}

for (const bandera of [undefined, "0", "true"]) {
  test(`con la bandera ${bandera ?? "sin poner"} no sale la fila ni se pregunta si está habilitada`, async () => {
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

test("encendida, la ve la tienda que habilitó el equipo, y no hace falta mirar qué conectó", async () => {
  const { filas, peticiones, avisos } = await abrir({ bandera: "1" });
  assert.deepEqual(filas.map((fila) => textoDe(fila.children)), ["Mis redes"]);
  assert.deepEqual([peticiones.map(({ recurso }) => recurso), avisos], [["rpc/puedo_conectar_redes"], []]);
});

test("encendida, quien ya no está en la lista la sigue viendo si conectó alguna", async () => {
  assert.equal((await abrir({ bandera: "1", puede: false, canales: [SUYA] })).filas.length, 1);
});

for (const [caso, escena, seReporta] of [
  ["el equipo no la habilitó", { puede: false }, []],
  ["no se pudo saber si está habilitada", { puede: SIN_BASE }, ["puedeConectar"]],
  ["no se puede leer nada", { puede: SIN_BASE, fallos: { canales_meta: SIN_BASE } }, ["puedeConectar", "veMisRedes"]],
] satisfies Array<[string, Escena, string[]]>) {
  test(`encendida, si ${caso} no sale y el resto de la página sigue`, async () => {
    const { filas, avisos } = await abrir({ bandera: "1", ...escena });
    assert.deepEqual([filas, avisos], [[], seReporta]);
  });
}
