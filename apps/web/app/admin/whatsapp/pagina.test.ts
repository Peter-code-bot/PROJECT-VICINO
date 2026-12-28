import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const ANA = { nombre: "Ana", nombre_negocio: "Panaderia Ana", username: "ana", es_vendedor: true, seller_type: "negocio" };
/** Como estaban todos antes de que las tiendas conectaran los suyos: sin `origen` ni `conexion`. */
const NUMERO = {
  id: "n1", phone_number_id: "400000000000004", waba_id: "600000000000006", numero_mostrado: "+52 222 555 0101",
  estado: "activo", created_at: "2026-11-17T15:00:00Z", negocio: ANA,
};

async function abrir({ activa = true, respuesta = { data: [], error: null } }: { activa?: boolean; respuesta?: { data: unknown; error: unknown } } = {}) {
  const AccionesCanal = () => null;
  const eliminarCanalWhatsApp = async () => {};
  const consultas: string[][] = [];
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/admin/whatsapp/page.tsx", {
    aislarEntrada: { reales: ["@/lib/redes/conexiones", "@/lib/redes/estados-de-conexion", "./color-de-tono"] },
    stubs: {
      "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: activa },
      "next/navigation": {
        notFound: () => {
          throw new Error("NEXT_NOT_FOUND");
        },
      },
      "@/lib/auth/require-admin-page": {
        requireAdminPage: async () => ({
          supabase: { from: (tabla: string) => ({ select: (columnas: string) => (consultas.push([tabla, columnas]), { order: async () => respuesta }) }) },
        }),
      },
      "@vicino/shared": { cleanDisplayName: (t: string) => t, publicProfileName: (p: typeof ANA) => p.nombre_negocio, formatDate: (fecha: string) => fecha.slice(0, 10) },
      "./conectar-form": { AccionesCanal, ConectarCanalForm: () => null },
      "./actions": { eliminarCanalWhatsApp },
    },
  });
  return { arbol: await Pagina(), AccionesCanal, eliminarCanalWhatsApp, consultas };
}

/** Lo que se lee de un número, y con qué se pintan sus botones. */
async function conUno(cambios: object) {
  const { arbol, AccionesCanal, eliminarCanalWhatsApp } = await abrir({ respuesta: { data: [{ ...NUMERO, ...cambios }], error: null } });
  const [botones] = buscarElementos(arbol, AccionesCanal).map(({ props }) => props as Record<string, unknown>);
  return { texto: textoDe(arbol), botones: botones!, eliminarCanalWhatsApp };
}

test("con la bandeja apagada la página no existe, tampoco para un admin", async () => {
  await assert.rejects(abrir({ activa: false }), /NEXT_NOT_FOUND/);
});

test("el que conectó el equipo lo dice, y se pausa y se desconecta desde aquí; también en una base sin esas columnas", async () => {
  for (const [cambios, etiqueta, activo] of [
    [{}, "Conectado", true],
    [{ origen: "equipo", conexion: "bien" }, "Conectado", true],
    [{ origen: "equipo", conexion: "bien", estado: "pausado" }, "En pausa por el equipo de VICINO", false],
  ] as const) {
    const { texto, botones, eliminarCanalWhatsApp } = await conUno(cambios);
    for (const parte of ["Panaderia Ana", "@ana", etiqueta, "+52 222 555 0101", "400000000000004", "600000000000006", "lo conectó el equipo", "desde el 2026-11-17"]) {
      assert.ok(texto.includes(parte), parte);
    }
    assert.deepEqual([botones.canalId, botones.activo, botones.etiqueta], ["n1", activo, "+52 222 555 0101"]);
    assert.deepEqual([botones.yaDesconectado, botones.eliminar], [false, eliminarCanalWhatsApp]);
    assert.doesNotMatch(texto, /sigue en pausa/);
  }
});

test("el que conectó su tienda lo dice, con las palabras de «Mis redes», y solo se puede pausar", async () => {
  for (const [conexion, etiqueta, mas] of [
    ["bien", "Conectado", {}], ["conectando", "Conectando…", {}], ["falta_permiso", "Falta un permiso", {}],
    ["mensajes_apagados", "Mensajes apagados en WhatsApp", {}], ["reconectar", "Hay que volver a conectarlo", {}],
    ["bien", "Ya no está conectado con Meta", { fuera_de_la_nube_desde: "2026-01-01T00:00:00Z", fuera_de_la_nube_hasta: "2026-01-02T00:00:00Z" }],
  ] as const) {
    const { texto, botones } = await conUno({ origen: "vendedor", conexion, ...mas });
    for (const parte of [etiqueta, "lo conectó su tienda"]) assert.ok(texto.includes(parte), `${conexion}: ${parte}`);
    assert.deepEqual([botones.yaDesconectado, botones.eliminar], [false, null], etiqueta);
  }
});

test("el que su tienda ya desconectó no sale como activo, y se puede quitar; si estaba en pausa dice que sigue, y que así se pierde", async () => {
  for (const estado of ["activo", "pausado"]) {
    const { texto, botones, eliminarCanalWhatsApp } = await conUno({ origen: "vendedor", conexion: "desconectada", estado, numero_mostrado: null });
    assert.match(texto, /Desconectado.*lo conectó su tienda/);
    assert.match(texto, /quiere conectar otro, lo quita ella con «Quitar y borrar», en «Mis redes»\. Si no le sale ese botón, como cuando está en pausa, quítalo de aquí cuando te lo pida: también se borran sus conversaciones\./);
    assert.equal(/sigue en pausa: si lo quitas de aquí, la pausa se pierde/.test(texto), estado === "pausado");
    assert.deepEqual([botones.yaDesconectado, botones.eliminar, botones.etiqueta], [true, eliminarCanalWhatsApp, "el número 400000000000004"]);
  }
});

test("se lee con «*»: las columnas nuevas pueden no estar; y un fallo no se confunde con una lista vacía", async () => {
  const vacia = await abrir();
  assert.deepEqual(vacia.consultas.map(([tabla, columnas]) => [tabla, columnas!.startsWith("*, negocio:")]), [["canales_whatsapp", true]]);
  assert.match(textoDe(vacia.arbol), /Todavía no hay/);
  const conFallo = textoDe((await abrir({ respuesta: { data: null, error: { code: "57P01" } } })).arbol);
  assert.match(conFallo, /No se pudieron cargar/);
  assert.doesNotMatch(conFallo, /Todavía no hay/);
});

test("al quitar uno ya desconectado se avisa que se borran sus conversaciones, y no se ofrece pausarlo", async () => {
  const pintor = pintorDeCliente();
  const eliminar = espia<[string]>();
  const { AccionesCanal } = await cargarReal<{ AccionesCanal: (props: object) => unknown }>("app/admin/whatsapp/conectar-form.tsx", {
    aislarEntrada: { reales: ["@/lib/sin-lanzar"] },
    stubs: { react: pintor.react, "@/components/ui/button": { Button: "button" }, sonner: { toast: { success: () => {} } } },
  });
  const botones = pintor.montar(AccionesCanal, {
    canalId: "n1", activo: true, etiqueta: "+52 222 555 0101", yaDesconectado: true,
    eliminar: async (id: string) => (eliminar(id), { ok: true, mensaje: "Número quitado." }),
  });
  const quitar = "Quitar +52 222 555 0101";
  assert.deepEqual(botones.botones(), [quitar]);
  const hoja = () => buscarPorProp(botones.arbol(), "open", true)[0] as { titulo: string; cuerpo: string; onOpenChange: (abierta: boolean) => void; onConfirmar: () => void } | undefined;
  await botones.tocar(quitar);
  assert.equal(hoja()?.titulo, "¿Quitar +52 222 555 0101?");
  assert.equal(hoja()?.cuerpo, "Se borran el número, sus conversaciones y sus mensajes, que su tienda todavía ve. Hazlo solo si ella lo pidió. No se puede deshacer.");
  hoja()?.onOpenChange(false);
  assert.deepEqual([hoja(), eliminar.llamadas], [undefined, []], "dijo que no");
  await botones.tocar(quitar);
  hoja()?.onConfirmar();
  assert.deepEqual(eliminar.llamadas, [["n1"]]);
});
