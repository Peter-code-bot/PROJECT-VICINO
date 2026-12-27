import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const ANA = { nombre: "Ana", nombre_negocio: "Panaderia Ana", username: "ana", es_vendedor: true, seller_type: "negocio" };
/** Como estaban todas antes de que las tiendas conectaran las suyas: sin `origen` ni `conexion`. */
const CANAL = {
  id: "c1", plataforma: "instagram", cuenta_id: "17841400000000001", pagina_id: "100200300400500", nombre_mostrado: "@panaderia.ana",
  estado: "activo", created_at: "2026-12-22T15:00:00Z", negocio: ANA,
};

const ABIERTO = { abierto: true, sePuedeCambiar: true };

interface Escena {
  activa?: boolean;
  /** «Mis redes» deja conectar. */
  conectar?: boolean;
  respuesta?: { data: unknown; error: unknown };
  habilitadas?: unknown[] | Error;
}

async function abrir({ activa = true, conectar = false, respuesta = { data: [], error: null }, habilitadas = [] }: Escena) {
  const AccionesCanal = () => null;
  const QuienPuedeConectar = () => null;
  const acciones = { cambiarEstadoCanalMeta: async () => {}, eliminarCanalMeta: async () => {} };
  const tablas: string[] = [];
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/admin/redes/page.tsx", {
    aislarEntrada: { reales: ["@/lib/redes/presentacion", "@/lib/redes/conexiones", "@/lib/redes/estados-de-conexion", "../whatsapp/color-de-tono"] },
    stubs: {
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: activa },
      "@/lib/redes/bandera-conectar": { CONECTAR_REDES_ACTIVO: conectar },
      "./tiendas-habilitadas": {
        tiendasHabilitadas: async () => {
          tablas.push("habilitadas");
          if (habilitadas instanceof Error) throw habilitadas;
          return habilitadas;
        },
      },
      "./abierto-a-todas": { abiertoATodas: async () => (tablas.push("abierto a todas"), ABIERTO) },
      "./quien-puede-conectar": { QuienPuedeConectar },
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
      "@vicino/shared": { cleanDisplayName: (t: string) => t, publicProfileName: (p: typeof ANA) => p.nombre_negocio, formatDate: (fecha: string) => fecha.slice(0, 10) },
      "../whatsapp/conectar-form": { AccionesCanal },
      "./actions": acciones,
    },
  });
  return { arbol: await Pagina(), AccionesCanal, QuienPuedeConectar, acciones, tablas };
}

test("con la bandeja apagada la página no existe, tampoco para un admin", async () => {
  await assert.rejects(abrir({ activa: false, conectar: true }), /NEXT_NOT_FOUND/);
});

test("cada cuenta dice de qué red es y de quién, y sus botones son los de su red", async () => {
  const { arbol, AccionesCanal, acciones, tablas } = await abrir({
    respuesta: { data: [CANAL, { ...CANAL, id: "c2", plataforma: "messenger", nombre_mostrado: null, estado: "pausado" }], error: null },
  });
  assert.deepEqual(tablas, ["canales_meta"]);
  const texto = textoDe(arbol);
  for (const parte of ["Panaderia Ana", "@ana", "Instagram", "@panaderia.ana", "Messenger", "Conectado", "En pausa por el equipo de VICINO", "la conectó el equipo el 2026-12-22"]) assert.ok(texto.includes(parte), parte);
  const [instagram, messenger] = buscarElementos(arbol, AccionesCanal).map((e) => e.props as Record<string, unknown>);
  assert.deepEqual([instagram?.canalId, instagram?.activo, messenger?.canalId, messenger?.activo], ["c1", true, "c2", false]);
  for (const props of [instagram, messenger]) {
    assert.equal(props?.cambiarEstado, acciones.cambiarEstadoCanalMeta);
    assert.equal(props?.eliminar, acciones.eliminarCanalMeta);
  }
});

test("la que conectó su tienda lo dice, con las palabras de «Mis redes», y solo se puede pausar; la que ya soltó, solo quitar", async () => {
  const deSuTienda = (conexion: string, mas: object = {}) => ({ ...CANAL, origen: "vendedor", conexion, conectada_at: "2026-12-28T15:00:00Z", ...mas });
  for (const [conexion, etiqueta] of [
    ["bien", "Conectado"], ["conectando", "Conectando…"], ["falta_permiso", "Falta un permiso"],
    ["mensajes_apagados", "Mensajes apagados en Instagram"], ["reconectar", "Hay que volver a conectarlo"],
  ] as const) {
    const { arbol, AccionesCanal, acciones } = await abrir({ respuesta: { data: [deSuTienda(conexion)], error: null } });
    const texto = textoDe(arbol);
    for (const parte of [etiqueta, "la conectó su tienda el 2026-12-28", "página 100200300400500"]) assert.ok(texto.includes(parte), `${conexion}: ${parte}`);
    const props = buscarElementos(arbol, AccionesCanal)[0]?.props;
    assert.deepEqual([props?.yaDesconectado, props?.cambiarEstado, props?.eliminar], [false, acciones.cambiarEstadoCanalMeta, null]);
  }
  // Un Instagram que se conecto sin pagina, y una que ya se solto: a esa no le llega nada que pausar, y ocupa el lugar de otra.
  const { arbol, AccionesCanal, acciones } = await abrir({ respuesta: { data: [deSuTienda("desconectada", { pagina_id: CANAL.cuenta_id })], error: null } });
  assert.match(textoDe(arbol), /Desconectado.*cuenta 17841400000000001/);
  assert.match(textoDe(arbol), /Si ya la desconectó y quiere conectar otra, primero quítala de aquí: también se borran sus conversaciones\./);
  const props = buscarElementos(arbol, AccionesCanal)[0]?.props;
  assert.deepEqual([props?.yaDesconectado, props?.eliminar], [true, acciones.eliminarCanalMeta]);
});

test("quién puede conectar sus redes sale solo cuando se puede conectar, y si no se pudo leer se dice", async () => {
  const lista = async (escena: Escena) => {
    const { arbol, QuienPuedeConectar, tablas } = await abrir(escena);
    return { tablas, ...buscarElementos(arbol, QuienPuedeConectar)[0]?.props as { tiendas?: unknown; aTodas?: unknown } };
  };
  assert.deepEqual(await lista({}), { tablas: ["canales_meta"] });
  assert.deepEqual(await lista({ conectar: true, habilitadas: [ANA] }), {
    tablas: ["canales_meta", "habilitadas", "abierto a todas"], tiendas: [ANA], aTodas: ABIERTO,
  });
  const conFallo = await abrir({ conectar: true, habilitadas: new Error("sin base"), respuesta: { data: [CANAL], error: null } });
  assert.equal((buscarElementos(conFallo.arbol, conFallo.QuienPuedeConectar)[0]!.props as { tiendas: unknown }).tiendas, null);
  assert.match(textoDe(conFallo.arbol), /Panaderia Ana/, "las cuentas se ven igual");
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
  await botones.tocar("Desconectar @panaderia.ana");
  assert.deepEqual([cambiarEstado.llamadas, eliminar.llamadas], [[["c1", false]], [["c1"]]]);
  assert.match(preguntas[1] ?? "", /^Desconectar @panaderia\.ana: se borran la cuenta, sus conversaciones/);
  assert.deepEqual(avisos.llamadas, [["Desconectada."]], "la fila desaparece con la cuenta: lo que diga va aparte");
  resultado = { ok: false, mensaje: "No se pudo." };
  await botones.tocar("Desconectar @panaderia.ana");
  assert.deepEqual([textoDe(botones.arbol()).includes("No se pudo."), avisos.llamadas.length], [true, 1]);
  assert.deepEqual(pintor.montar(AccionesCanal, { canalId: "c1", activo: true, etiqueta: "@ana", eliminar: null }).botones(), ["Pausar"]);

  const soltada = pintor.montar(AccionesCanal, { canalId: "c1", activo: true, etiqueta: "@ana", que: "la cuenta", yaDesconectado: true, eliminar: async () => resultado });
  assert.deepEqual(soltada.botones(), ["Quitar @ana"]);
  await soltada.tocar("Quitar @ana");
  assert.equal(preguntas.at(-1), "Quitar @ana: se borran la cuenta, sus conversaciones y sus mensajes, que su tienda todavía ve. " +
    "Hazlo solo si ella lo pidió. No se puede deshacer. ¿Continuar?");
});
