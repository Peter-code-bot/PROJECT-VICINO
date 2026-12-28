import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const ANA = { nombre: "Ana", nombre_negocio: "Panaderia Ana", username: "ana", es_vendedor: true, seller_type: "negocio" };
/** Como estaban todas antes de que las tiendas conectaran las suyas: sin `origen` ni `conexion`. */
const CANAL = {
  id: "c1", plataforma: "instagram", cuenta_id: "17841400000000001", pagina_id: "100200300400500", nombre_mostrado: "@panaderia.ana",
  estado: "activo", created_at: "2026-12-22T15:00:00Z", negocio: ANA,
};

const SOLICITUDES = { sinAnotar: 0, abiertas: [] };
const ABIERTO = { abierto: true, sePuedeCambiar: true };

interface Escena {
  activa?: boolean;
  /** La bandeja de WhatsApp. */
  whatsapp?: boolean;
  /** «Mis redes» deja conectar. */
  conectar?: boolean;
  respuesta?: { data: unknown; error: unknown };
  habilitadas?: unknown[] | Error;
  sinRol?: true;
  /** Lo que se fue leyendo: para verlo también si la página no sale. */
  tablas?: string[];
}

async function abrir({ activa = true, whatsapp = false, conectar = false, respuesta = { data: [], error: null }, habilitadas = [], sinRol, tablas = [] }: Escena) {
  const AccionesCanal = () => null;
  const ConectarPaginaForm = () => null;
  const QuienPuedeConectar = () => null;
  const AtenderBorrados = () => null;
  const acciones = { cambiarEstadoCanalMeta: async () => {}, eliminarCanalMeta: async () => {} };
  const { default: Pagina, metadata } = await cargarReal<{ default: () => Promise<unknown>; metadata: { title: string } }>("app/admin/redes/page.tsx", {
    aislarEntrada: {
      reales: ["@/lib/redes/presentacion", "@/lib/redes/conexiones", "@/lib/redes/estados-de-conexion", "@/lib/redes/bandera-lista", "../whatsapp/color-de-tono"],
    },
    stubs: {
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: activa },
      "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: whatsapp },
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
      "./solicitudes-de-borrado": { solicitudesDeBorrado: async () => (tablas.push("solicitudes"), SOLICITUDES) },
      "./atender-borrados": { AtenderBorrados },
      "next/navigation": {
        notFound: () => {
          throw new Error("NEXT_NOT_FOUND");
        },
      },
      "@/lib/auth/require-admin-page": {
        requireAdminPage: async () => {
          if (sinRol) throw new Error("NEXT_NOT_FOUND");
          return { supabase: { from: (tabla: string) => (tablas.push(tabla), { select: () => ({ order: async () => respuesta }) }) } };
        },
      },
      "@vicino/shared": { cleanDisplayName: (t: string) => t, publicProfileName: (p: typeof ANA) => p.nombre_negocio, formatDate: (fecha: string) => fecha.slice(0, 10) },
      "../whatsapp/conectar-form": { AccionesCanal },
      "./conectar-form": { ConectarPaginaForm },
      "./actions": acciones,
    },
  });
  return { arbol: await Pagina(), titulo: metadata.title, AccionesCanal, ConectarPaginaForm, QuienPuedeConectar, AtenderBorrados, acciones, tablas };
}

test("con la bandeja apagada la página no existe, tampoco para un admin; ni con «Mis redes» o la de WhatsApp solas", async () => {
  for (const encendida of [{}, { conectar: true }, { whatsapp: true }]) await assert.rejects(abrir({ activa: false, ...encendida }), /NEXT_NOT_FOUND/);
});

test("sin el rol la página no existe, y no se leyó nada: quién puede conectar y quién pide que se borre lo suyo lo lee el servidor, sin las reglas de la sesión", async () => {
  for (const encendida of [{ conectar: true }, { activa: false, whatsapp: true, conectar: true }]) {
    const tablas: string[] = [];
    await assert.rejects(abrir({ ...encendida, sinRol: true, tablas }), /NEXT_NOT_FOUND/);
    assert.deepEqual(tablas, []);
  }
});

test("con WhatsApp y «Mis redes», sin esa bandeja, queda quién puede conectar y quién pide que se borre lo suyo: lo de Instagram y Messenger ni se pide", async () => {
  const p = await abrir({ activa: false, whatsapp: true, conectar: true, habilitadas: [ANA], respuesta: { data: [CANAL], error: null } });
  assert.deepEqual([p.titulo, textoDe(p.arbol), p.tablas], ["Mis redes", "Mis redes", ["habilitadas", "abierto a todas", "solicitudes"]]);
  assert.deepEqual(buscarElementos(p.arbol, p.QuienPuedeConectar).map(({ props }) => props), [{ tiendas: [ANA], aTodas: ABIERTO }]);
  assert.deepEqual(buscarElementos(p.arbol, p.AtenderBorrados).map(({ props }) => props), [{ solicitudes: SOLICITUDES }]);
  assert.deepEqual(buscarElementos(p.arbol, p.ConectarPaginaForm), []);

  // Con esa bandeja es la página de siempre, esté o no la de WhatsApp.
  for (const whatsapp of [false, true]) {
    const conTodo = await abrir({ whatsapp, conectar: true, respuesta: { data: [CANAL], error: null } });
    assert.deepEqual([conTodo.titulo, buscarElementos(conTodo.arbol, "h1").map(textoDe)], ["Instagram y Messenger", ["Instagram y Messenger"]]);
    for (const que of [conTodo.QuienPuedeConectar, conTodo.AtenderBorrados, conTodo.ConectarPaginaForm, conTodo.AccionesCanal]) assert.equal(buscarElementos(conTodo.arbol, que).length, 1);
  }
});

test("cada cuenta dice de qué red es y de quién, y sus botones son los de su red", async () => {
  const { arbol, AccionesCanal, acciones, tablas } = await abrir({
    respuesta: { data: [CANAL, { ...CANAL, id: "c2", plataforma: "messenger", nombre_mostrado: null, estado: "pausado" }], error: null },
  });
  assert.deepEqual(tablas, ["canales_meta", "solicitudes"]);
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
  assert.match(textoDe(arbol), /quiere conectar otra, la quita ella con «Quitar y borrar», en «Mis redes»\. Si no le sale ese botón, como cuando está en pausa, quítala de aquí cuando te lo pida: también se borran sus conversaciones\./);
  const props = buscarElementos(arbol, AccionesCanal)[0]?.props;
  assert.deepEqual([props?.yaDesconectado, props?.eliminar], [true, acciones.eliminarCanalMeta]);
});

test("la que está en pausa y su tienda ya desconectó dice que la pausa sigue, y que se pierde si se quita de aquí", async () => {
  const sigue = async (cambios: object) =>
    /sigue en pausa: si la quitas de aquí, la pausa se pierde/.test(textoDe((await abrir({ respuesta: { data: [{ ...CANAL, origen: "vendedor", ...cambios }], error: null } })).arbol));
  assert.equal(await sigue({ conexion: "desconectada", estado: "pausado" }), true);
  for (const cambios of [{ conexion: "desconectada" }, { conexion: "bien", estado: "pausado" }]) assert.equal(await sigue(cambios), false, JSON.stringify(cambios));
});

test("quién puede conectar sus redes sale solo cuando se puede conectar, y si no se pudo leer se dice", async () => {
  const lista = async (escena: Escena) => {
    const { arbol, QuienPuedeConectar, tablas } = await abrir(escena);
    return { tablas, ...buscarElementos(arbol, QuienPuedeConectar)[0]?.props as { tiendas?: unknown; aTodas?: unknown } };
  };
  assert.deepEqual(await lista({}), { tablas: ["canales_meta", "solicitudes"] });
  assert.deepEqual(await lista({ conectar: true, habilitadas: [ANA] }), {
    tablas: ["canales_meta", "habilitadas", "abierto a todas", "solicitudes"], tiendas: [ANA], aTodas: ABIERTO,
  });
  const conFallo = await abrir({ conectar: true, habilitadas: new Error("sin base"), respuesta: { data: [CANAL], error: null } });
  assert.equal((buscarElementos(conFallo.arbol, conFallo.QuienPuedeConectar)[0]!.props as { tiendas: unknown }).tiendas, null);
  assert.match(textoDe(conFallo.arbol), /Panaderia Ana/, "las cuentas se ven igual");
});

test("si no se pudo leer la lista se dice, y no se confunde con una lista vacía", async () => {
  assert.match(textoDe((await abrir({ respuesta: { data: null, error: { code: "57P01" } } })).arbol), /No se pudieron cargar/);
  assert.match(textoDe((await abrir({ respuesta: { data: [], error: null } })).arbol), /Todavía no hay/);
});

test("cuando existen las dos páginas, cada una lleva a la otra; con una sola no hay a dónde ir", async () => {
  const pestanas = async (whatsapp: boolean, meta: boolean, conectar = false) => {
    const { PestanasDeRedes } = await cargarReal<{ PestanasDeRedes: (props: { activa: string }) => unknown }>("app/admin/whatsapp/pestanas-de-redes.tsx", {
      stubs: {
        "next/link": { default: "a" },
        "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: whatsapp },
        "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: meta },
        "@/lib/redes/bandera-conectar": { CONECTAR_REDES_ACTIVO: conectar },
      },
    });
    return buscarElementos(PestanasDeRedes({ activa: "/admin/redes" }), "a").map((a) => [a.props?.href, textoDe(a), a.props?.["aria-current"]]);
  };
  const DE_WHATSAPP = ["/admin/whatsapp", "WhatsApp", undefined];
  for (const conectar of [false, true]) {
    assert.deepEqual(await pestanas(true, true, conectar), [DE_WHATSAPP, ["/admin/redes", "Instagram y Messenger", "page"]]);
    assert.deepEqual(await pestanas(false, true, conectar), []);
  }
  // Sin la de Instagram y Messenger, la otra página es la lista de quién puede conectar.
  assert.deepEqual(await pestanas(true, false, true), [DE_WHATSAPP, ["/admin/redes", "Mis redes", "page"]]);
  assert.deepEqual(await pestanas(true, false), []);
});

test("los botones de una cuenta preguntan antes, por la cuenta y no por un número, y llaman a las acciones que recibe", async () => {
  const pintor = pintorDeCliente();
  const avisos = espia<[string]>();
  const cambiarEstado = espia<[string, boolean]>();
  const eliminar = espia<[string]>();
  const { AccionesCanal } = await cargarReal<{ AccionesCanal: (props: object) => unknown }>("app/admin/whatsapp/conectar-form.tsx", {
    aislarEntrada: { reales: ["@/lib/sin-lanzar"] },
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
  /** Lo que pregunta la hoja que se abrio, y sus botones. */
  type Pintado = { arbol: () => unknown };
  const hoja = (pintado: Pintado) => buscarPorProp(pintado.arbol(), "open", true) as Array<{
    titulo: string; cuerpo: string; confirmar: string; peligroso?: boolean; onConfirmar: () => void; onOpenChange: (abierta: boolean) => void;
  }>;
  const decirQueSi = async (pintado: Pintado) => {
    hoja(pintado)[0]?.onConfirmar();
    await new Promise((listo) => setImmediate(listo));
    assert.equal(hoja(pintado).length, 0, "se cierra");
  };
  await botones.tocar("Pausar");
  assert.deepEqual(hoja(botones).map((h) => [h.titulo, h.confirmar, h.peligroso ?? false]), [["¿Pausar @panaderia.ana?", "Pausar", false]]);
  hoja(botones)[0]?.onOpenChange(false);
  assert.deepEqual([hoja(botones).length, cambiarEstado.llamadas], [0, []], "cancelar no hace nada");
  await botones.tocar("Pausar");
  await decirQueSi(botones);
  assert.deepEqual([textoDe(botones.arbol()).includes("Hecho."), avisos.llamadas], [true, []]);
  resultado = { ok: true, mensaje: "Desconectada." };
  await botones.tocar("Desconectar @panaderia.ana");
  assert.deepEqual(hoja(botones).map((h) => [h.titulo, h.cuerpo, h.confirmar, h.peligroso]), [[
    "¿Desconectar @panaderia.ana?", "Se borran la cuenta, sus conversaciones y sus mensajes. No se puede deshacer.", "Desconectar", true]]);
  assert.deepEqual(eliminar.llamadas, []);
  await decirQueSi(botones);
  assert.deepEqual([cambiarEstado.llamadas, eliminar.llamadas], [[["c1", false]], [["c1"]]]);
  assert.deepEqual(avisos.llamadas, [["Desconectada."]], "la fila desaparece con la cuenta: lo que diga va aparte");
  resultado = { ok: false, mensaje: "No se pudo." };
  await botones.tocar("Desconectar @panaderia.ana");
  await decirQueSi(botones);
  assert.deepEqual([textoDe(botones.arbol()).includes("No se pudo."), avisos.llamadas.length], [true, 1]);
  assert.deepEqual(pintor.montar(AccionesCanal, { canalId: "c1", activo: true, etiqueta: "@ana", eliminar: null }).botones(), ["Pausar"]);

  const soltada = pintor.montar(AccionesCanal, { canalId: "c1", activo: true, etiqueta: "@ana", que: "la cuenta", yaDesconectado: true, eliminar: async () => resultado });
  assert.deepEqual(soltada.botones(), ["Quitar @ana"]);
  await soltada.tocar("Quitar @ana");
  assert.deepEqual(hoja(soltada).map((h) => [h.titulo, h.cuerpo, h.confirmar]), [["¿Quitar @ana?",
    "Se borran la cuenta, sus conversaciones y sus mensajes, que su tienda todavía ve. Hazlo solo si ella lo pidió. No se puede deshacer.", "Quitar"]]);
});
