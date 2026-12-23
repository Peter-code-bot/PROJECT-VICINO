import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const ANA = { nombre: "Ana", nombre_negocio: "Panaderia Ana", username: "ana", es_vendedor: true, seller_type: "negocio" };
const CANAL = { id: "c1", plataforma: "instagram", pagina_id: "100200300400500", nombre_mostrado: "@panaderia.ana", estado: "activo", created_at: "2026-12-22T15:00:00Z", negocio: ANA };

async function abrir({ activa = true, respuesta }: { activa?: boolean; respuesta: { data: unknown; error: unknown } }) {
  const AccionesCanal = () => null;
  const acciones = { cambiarEstadoCanalMeta: async () => {}, eliminarCanalMeta: async () => {} };
  const tablas: string[] = [];
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/admin/redes/page.tsx", {
    aislarEntrada: { reales: ["@/lib/redes/presentacion"] },
    stubs: {
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: activa },
      "next/navigation": {
        notFound: () => {
          throw new Error("NEXT_NOT_FOUND");
        },
      },
      "@/lib/auth/require-admin-page": {
        requireAdminPage: async () => ({
          supabase: { from: (tabla: string) => (tablas.push(tabla), { select: () => ({ order: async () => respuesta }) }) },
        }),
      },
      "@vicino/shared": { cleanDisplayName: (t: string) => t, publicProfileName: (p: typeof ANA) => p.nombre_negocio, formatDate: () => "22 de diciembre" },
      "../whatsapp/conectar-form": { AccionesCanal },
      "./actions": acciones,
    },
  });
  return { arbol: await Pagina(), AccionesCanal, acciones, tablas };
}

test("con la bandeja apagada la página no existe, tampoco para un admin", async () => {
  await assert.rejects(abrir({ activa: false, respuesta: { data: [], error: null } }), /NEXT_NOT_FOUND/);
});

test("cada cuenta dice de qué red es y de quién, y sus botones son los de su red", async () => {
  const { arbol, AccionesCanal, acciones, tablas } = await abrir({
    respuesta: { data: [CANAL, { ...CANAL, id: "c2", plataforma: "messenger", nombre_mostrado: null, estado: "pausado" }], error: null },
  });
  assert.deepEqual(tablas, ["canales_meta"]);
  const texto = textoDe(arbol);
  for (const parte of ["Panaderia Ana", "@ana", "Instagram", "@panaderia.ana", "Messenger", "pausado"]) assert.ok(texto.includes(parte), parte);
  const [instagram, messenger] = buscarElementos(arbol, AccionesCanal).map((e) => e.props as Record<string, unknown>);
  assert.deepEqual([instagram?.canalId, instagram?.activo, messenger?.canalId, messenger?.activo], ["c1", true, "c2", false]);
  for (const props of [instagram, messenger]) {
    assert.equal(props?.cambiarEstado, acciones.cambiarEstadoCanalMeta);
    assert.equal(props?.eliminar, acciones.eliminarCanalMeta);
  }
});

test("si no se pudo leer la lista se dice, y no se confunde con una lista vacía", async () => {
  assert.match(textoDe((await abrir({ respuesta: { data: null, error: { code: "57P01" } } })).arbol), /No se pudieron cargar/);
  assert.match(textoDe((await abrir({ respuesta: { data: [], error: null } })).arbol), /Todavía no hay/);
});

test("con las dos bandejas encendidas cada página lleva a la otra; con una sola no hay a dónde ir", async () => {
  const pestanas = async (whatsapp: boolean, meta: boolean) => {
    const { PestanasDeRedes } = await cargarReal<{ PestanasDeRedes: (props: { activa: string }) => unknown }>("app/admin/whatsapp/pestanas-de-redes.tsx", {
      stubs: {
        "next/link": { default: "a" },
        "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: whatsapp },
        "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: meta },
      },
    });
    return buscarElementos(PestanasDeRedes({ activa: "/admin/redes" }), "a").map((a) => [a.props?.href, a.props?.["aria-current"]]);
  };
  assert.deepEqual(await pestanas(true, true), [
    ["/admin/whatsapp", undefined],
    ["/admin/redes", "page"],
  ]);
  assert.deepEqual(await pestanas(true, false), []);
  assert.deepEqual(await pestanas(false, true), []);
});

test("los botones de una cuenta llaman a las acciones que recibe y preguntan por la cuenta, no por un número", async () => {
  const pintor = pintorDeCliente();
  const preguntas: string[] = [];
  const avisos = espia<[string]>();
  const cambiarEstado = espia<[string, boolean]>();
  const eliminar = espia<[string]>();
  const { AccionesCanal } = await cargarReal<{ AccionesCanal: (props: object) => unknown }>("app/admin/whatsapp/conectar-form.tsx", {
    aislarEntrada: { reales: ["@/lib/sin-lanzar"] },
    globales: { window: { confirm: (pregunta: string) => (preguntas.push(pregunta), true) } },
    stubs: { react: pintor.react, "@/components/ui/button": { Button: "button" }, sonner: { toast: { success: avisos } } },
  });
  let resultado = { ok: true, mensaje: "Hecho." };
  const botones = pintor.montar(AccionesCanal, {
    canalId: "c1",
    activo: true,
    etiqueta: "@panaderia.ana",
    que: "la cuenta",
    cambiarEstado: async (id: string, activo: boolean) => (cambiarEstado(id, activo), resultado),
    eliminar: async (id: string) => (eliminar(id), resultado),
  });
  await botones.tocar("Pausar");
  assert.deepEqual([textoDe(botones.arbol()).includes("Hecho."), avisos.llamadas], [true, []]);
  resultado = { ok: true, mensaje: "Desconectada." };
  await botones.tocar("Desconectar");
  assert.deepEqual([cambiarEstado.llamadas, eliminar.llamadas], [[["c1", false]], [["c1"]]]);
  assert.match(preguntas[1] ?? "", /^Desconectar @panaderia\.ana: se borran la cuenta, sus conversaciones/);
  assert.deepEqual(avisos.llamadas, [["Desconectada."]], "la fila desaparece con la cuenta: lo que diga va aparte");
  resultado = { ok: false, mensaje: "No se pudo." };
  await botones.tocar("Desconectar");
  assert.deepEqual([textoDe(botones.arbol()).includes("No se pudo."), avisos.llamadas.length], [true, 1]);
});
