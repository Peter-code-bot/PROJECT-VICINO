/**
 * Quien pide que se borre lo suyo, en /admin/redes: qué se lee, qué hace cada acción y qué dice la pantalla.
 * El recorrido entero, con la base, va en scripts/test-panel-de-redes.ts.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorConHijos, pintorDeCliente, textoDe, type ComponentePintado } from "../../../lib/pruebas/pintar-cliente";
import type { ConversacionEncontrada } from "./acciones-de-borrado";
import type { SolicitudesDeBorrado } from "./solicitudes-de-borrado";

const QUIEN = "00000000-0000-4000-8000-00000000000d";
const CONVERSACION = "40000000-0000-4000-8000-000000000001";
const CODIGO = "0123456789abcdef0123456789abcdef";
const DIA = 24 * 60 * 60 * 1000;
/** La de seguridad del panel, inventada en cada corrida. */
const CLAVE = randomBytes(12).toString("hex");

type Respuesta = { data: unknown; error: { code: string; message: string } | null };
const bien = (data: unknown = null): Respuesta => ({ data, error: null });
const mal = (code: string, message = "x"): Respuesta => ({ data: null, error: { code, message } });

// --- Lo que se lee ---

async function leer(contesta: () => Respuesta) {
  const sentry = sentryEspia();
  const { solicitudesDeBorrado } = await cargarReal<typeof import("./solicitudes-de-borrado")>("app/admin/redes/solicitudes-de-borrado.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async (funcion: string) => (assert.equal(funcion, "solicitudes_de_borrado_abiertas"), contesta()) }) },
    },
  });
  return { leidas: await solicitudesDeBorrado(), avisos: sentry.captureException.llamadas.length };
}

const abierta = (mas: object = {}) => ({ codigo: CODIGO, encontrada: false, recibida_at: new Date().toISOString(), redes: [], ...mas });

test("de cada solicitud: cuántos días enteros lleva, sus redes con su nombre y qué le falta", async () => {
  const hace = (ms: number) => new Date(Date.now() - ms).toISOString();
  for (const [sin_anotar, solicitud, dias, redes, falta] of [
    [0, { encontrada: true, redes: ["messenger", "whatsapp"], recibida_at: hace(DIA - 60_000) }, 0, ["Messenger", "WhatsApp"], "esperar"],
    [0, { encontrada: true, redes: ["instagram"], recibida_at: hace(DIA + 60_000) }, 1, ["Instagram"], "tarde"],
    [0, { recibida_at: hace(3 * DIA + 60_000) }, 3, [], "cerrar"],
    [2, {}, 0, [], "revisar"],
    // Alguien anotó una cuenta a su nombre después de que llegó.
    [0, { redes: ["messenger"] }, 0, ["Messenger"], "repetir"],
  ] as const) {
    const { leidas, avisos } = await leer(() => bien({ sin_anotar, solicitudes: [abierta(solicitud)] }));
    assert.deepEqual([leidas?.sinAnotar, avisos], [sin_anotar, 0]);
    const [una] = leidas!.abiertas;
    assert.deepEqual([una!.codigo, una!.dias, una!.redes, una!.falta], [CODIGO, dias, redes, falta]);
    assert.match(una!.llego, /20\d\d/);
  }
});

test("sin ninguna es una lista vacía; si no se pudo leer, no: se dice y se avisa", async () => {
  assert.deepEqual(await leer(() => bien({ sin_anotar: 0, solicitudes: [] })), { leidas: { sinAnotar: 0, abiertas: [] }, avisos: 0 });
  for (const contesta of [
    () => mal("57P01"), () => mal("PGRST202"), () => bien(null), () => bien({ solicitudes: "?" }),
    () => { throw new Error("falta la credencial"); },
  ]) assert.deepEqual(await leer(contesta), { leidas: null, avisos: 1 });
});

// --- Las acciones ---

interface Opciones { apagado?: true; sinRol?: true; responde?: Respuesta }

async function cargarAcciones({ apagado, sinRol, responde = bien() }: Opciones = {}) {
  const [pedidas, revalidadas, comprobadas] = [espia<[string, unknown]>(), espia<[string]>(), espia<[string]>()];
  const sentry = sentryEspia();
  process.env.ADMIN_SECURITY_PASSWORD = CLAVE;
  const acciones = await cargarReal<typeof import("./acciones-de-borrado")>("app/admin/redes/acciones-de-borrado.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/redes/bandera-lista": { PANEL_DE_REDES_ACTIVO: !apagado },
      "@/lib/auth/require-admin": {
        requireAdmin: async () => {
          if (sinRol) throw new Error("Forbidden");
          return { user: { id: QUIEN }, supabase: {} };
        },
      },
      "@/lib/admin/clave-de-seguridad": {
        comprobarClaveDeSeguridad: async (quien: string, clave: string | null, { accion }: { accion: string }) => {
          assert.equal(quien, QUIEN);
          comprobadas(accion);
          return clave === CLAVE ? { ok: true } : { ok: false, error: "Clave de seguridad incorrecta." };
        },
      },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async (funcion: string, args: unknown) => (pedidas(funcion, args), responde) }) },
      "next/cache": { revalidatePath: revalidadas },
    },
  });
  return { ...acciones, pedidas, revalidadas, comprobadas, sentry };
}
type Acciones = Awaited<ReturnType<typeof cargarAcciones>>;

const LAS_TRES: ReadonlyArray<[que: string, hacer: (a: Acciones, clave: string) => Promise<{ ok: boolean; mensaje: string | null }>, funcion: string, args: object]> = [
  ["buscar", (a, clave) => a.buscarConversacion(" Jacaranda77 ", clave), "buscar_conversacion_para_vaciar", { p_palabra: "Jacaranda77" }],
  ["vaciar", (a, clave) => a.vaciarConversacion("whatsapp", CONVERSACION, clave), "vaciar_conversacion_de_red", { p_red: "whatsapp", p_conversacion_id: CONVERSACION }],
  ["cerrar", (a, clave) => a.cerrarSolicitud(CODIGO, clave), "cerrar_solicitud_de_borrado", { p_codigo: CODIGO }],
];
const NINGUNA = { demasiadas: false, conversaciones: [] };

test("cada una pide la clave del panel y va a nombre de quien administra; la clave no llega a la base", async () => {
  for (const [que, hacer, funcion, args] of LAS_TRES) {
    const a = await cargarAcciones({ responde: bien(NINGUNA) });
    await hacer(a, CLAVE);
    assert.deepEqual(a.pedidas.llamadas, [[funcion, { p_actor_id: QUIEN, ...args }]], que);
    assert.deepEqual(a.comprobadas.llamadas, [[funcion]], que);
  }
});

test("sin la clave, sin rol o con el panel apagado no se le pide nada a la base", async () => {
  for (const [que, hacer] of LAS_TRES) {
    for (const [opciones, clave, mensaje] of [
      [{}, "otra", "Clave de seguridad incorrecta."],
      [{ sinRol: true }, CLAVE, "Solo un administrador puede hacer esto."],
      [{ apagado: true }, CLAVE, "Esto no está disponible."],
    ] as const) {
      const a = await cargarAcciones(opciones);
      assert.deepEqual(await hacer(a, clave), { ok: false, mensaje }, `${que}: ${mensaje}`);
      assert.deepEqual([a.pedidas.llamadas, a.revalidadas.llamadas], [[], []]);
    }
  }
});

test("lo que está mal escrito se dice antes de comprobar la clave, que tiene un tope de intentos", async () => {
  const a = await cargarAcciones();
  for (const palabra of ["", "gracias", "dos palabras", "a".repeat(41), null]) {
    assert.deepEqual(await a.buscarConversacion(palabra as string, CLAVE), { ok: false, mensaje: "Usa una sola palabra inventada, de 8 a 40 letras." });
  }
  for (const [red, id] of [["telegram", CONVERSACION], ["messenger", "x"], [null, null]]) {
    assert.deepEqual(await a.vaciarConversacion(red as string, id as string, CLAVE), { ok: false, mensaje: "Datos inválidos." });
  }
  assert.deepEqual(await a.cerrarSolicitud("no-es", CLAVE), { ok: false, mensaje: "Datos inválidos." });
  assert.deepEqual([a.comprobadas.llamadas, a.pedidas.llamadas], [[], []]);
});

const DE_LA_BASE = { id: CONVERSACION, red: "whatsapp", tienda: "Panadería Ana", nombre: "Clara", usuario: null, termina_en: "0011", escribio_at: "2026-12-28T15:00:00Z" };

test("buscar enseña lo justo para reconocerla; sin ninguna o con demasiadas, dice qué hacer", async () => {
  const una = await (await cargarAcciones({ responde: bien({ demasiadas: false, conversaciones: [DE_LA_BASE] }) })).buscarConversacion("jacaranda", CLAVE);
  assert.equal(una.ok, true);
  assert.deepEqual(una.conversaciones, [{ id: CONVERSACION, red: "whatsapp", quien: "Clara", detalle: "WhatsApp · Panadería Ana · número que termina en 0011 · 28 dic 2026" }]);

  // Meta no siempre da el nombre.
  for (const [mas, quien] of [[{ nombre: null, usuario: "clara.pan", red: "instagram", termina_en: null }, "@clara.pan"], [{ nombre: null }, "Sin nombre"]] as const) {
    const { conversaciones } = await (await cargarAcciones({ responde: bien({ demasiadas: false, conversaciones: [{ ...DE_LA_BASE, ...mas }] }) })).buscarConversacion("jacaranda", CLAVE);
    assert.equal(conversaciones![0]!.quien, quien);
  }
  for (const [responde, dice] of [[bien(NINGUNA), /^No salió ninguna/], [bien({ demasiadas: true, conversaciones: [] }), /^Esa palabra sale en muchas/]] as const) {
    const r = await (await cargarAcciones({ responde })).buscarConversacion("jacaranda", CLAVE);
    assert.equal(r.ok, false);
    assert.match(r.mensaje ?? "", dice);
  }
});

test("lo que la base rechaza se dice con sus palabras; un fallo suyo, no, y se avisa", async () => {
  for (const [que, hacer] of LAS_TRES) {
    const rechazada = await cargarAcciones({ responde: mal("22023", "Esa solicitud ya no está abierta.") });
    assert.deepEqual(await hacer(rechazada, CLAVE), { ok: false, mensaje: "Esa solicitud ya no está abierta." }, que);
    const rota = await cargarAcciones({ responde: mal("57014", "canceling statement") });
    assert.deepEqual(await hacer(rota, CLAVE), { ok: false, mensaje: "No se pudo completar. Intenta de nuevo." }, que);
    assert.deepEqual([rota.sentry.captureException.llamadas.length, rota.revalidadas.llamadas], [1, []], que);
  }
  const cerrada = await cargarAcciones();
  assert.equal((await cerrada.cerrarSolicitud(CODIGO, CLAVE)).ok, true);
  assert.deepEqual(cerrada.revalidadas.llamadas, [["/admin/redes"]], "sale de la lista");
});

// --- La pantalla ---

const CLARA: ConversacionEncontrada = { id: CONVERSACION, red: "whatsapp", quien: "Clara", detalle: "WhatsApp · Panadería Ana" };
const solicitud = (mas: object = {}): SolicitudesDeBorrado["abiertas"][number] =>
  ({ codigo: CODIGO, redes: [], llego: "28 dic 2026", dias: 0, falta: "cerrar", ...mas });

async function cargarPantalla() {
  const pintor = pintorConHijos();
  const [mandadas, avisos] = [espia<string[]>(), espia<[string]>()];
  const contesta: { ok: boolean; mensaje: string; conversaciones?: ConversacionEncontrada[] } = { ok: true, mensaje: "Hecho." };
  const manda = (accion: string) => async (...datos: string[]) => (mandadas(accion, ...datos), { ...contesta });
  const pantalla = await cargarReal<typeof import("./atender-borrados")>("app/admin/redes/atender-borrados.tsx", {
    stubs: {
      react: pintor.react,
      "@/components/ui/button": { Button: "button" },
      "@/components/ui/boton-de-confirmar": { BotonDeConfirmar: "rojo" },
      "@/components/ui/dialog": {
        Dialog: "dialog", DialogContent: "div", DialogDescription: "p", DialogHeader: "header", DialogTitle: "h2", DialogTrigger: "span",
      },
      "../whatsapp/conectar-form": { CAMPO: "campo", sinCorte: (accion: Promise<unknown>) => accion },
      "./acciones-de-borrado": { buscarConversacion: manda("buscar"), vaciarConversacion: manda("vaciar"), cerrarSolicitud: manda("cerrar") },
      sonner: { toast: { success: avisos } },
    },
  });
  return { ...pantalla, pintor, mandadas, avisos, contesta };
}

type Campo = { type: string; value: string; onChange: (evento: unknown) => void };
const campos = (p: ComponentePintado) => buscarElementos(p.arbol(), "input").map(({ props }) => props as unknown as Campo);
const abrir = (p: ComponentePintado) => (buscarElementos(p.arbol(), "dialog")[0]!.props as { onOpenChange: (si: boolean) => void }).onOpenChange(true);
const abierto = (p: ComponentePintado) => (buscarElementos(p.arbol(), "dialog")[0]!.props as { open: boolean }).open;
const escribir = (p: ComponentePintado, ...valores: string[]) => { for (const [i, value] of valores.entries()) campos(p)[i]!.onChange({ target: { value } }); };
async function enviar(p: ComponentePintado): Promise<void> {
  (buscarElementos(p.arbol(), "form")[0]!.props as { onSubmit: (evento: unknown) => void }).onSubmit({ preventDefault: () => {} });
  await new Promise((listo) => setImmediate(listo));
}

test("las abiertas dicen su red, cuándo llegaron, cuántos días llevan y qué falta; se cierra solo la que ya no tiene nada", async () => {
  const { AtenderBorrados, CerrarSolicitud } = await cargarPantalla();
  const pintar = (solicitudes: SolicitudesDeBorrado | null) => pintorDeCliente().montar(AtenderBorrados, { solicitudes }).arbol();
  for (const [cambios, sinAnotar, partes, seCierra] of [
    [{ redes: ["Messenger", "WhatsApp"], falta: "esperar" }, 0, ["Messenger y WhatsApp", "28 dic 2026", "llegó hoy", "de madrugada"], 0],
    [{ redes: ["Instagram"], falta: "tarde", dias: 1 }, 0, ["Instagram", "lleva 1 día", "Ya debió borrarse"], 0],
    [{ dias: 3 }, 0, ["Sin cuenta conectada", "lleva 3 días", "no queda nada que borrar", CODIGO], 1],
    [{ falta: "revisar" }, 1, ["hay 1 cuenta conectada sin anotar de quién es"], 0],
    [{ falta: "revisar" }, 2, ["hay 2 cuentas conectadas sin anotar de quién son"], 0],
    [{ falta: "repetir", redes: ["Messenger"] }, 0, ["Repite la solicitud"], 0],
  ] as const) {
    const arbol = pintar({ sinAnotar, abiertas: [solicitud(cambios)] });
    for (const parte of partes) assert.ok(textoDe(arbol).includes(parte), `${cambios}: ${parte} en ${textoDe(arbol)}`);
    assert.equal(buscarElementos(arbol, CerrarSolicitud).length, seCierra, JSON.stringify(cambios));
  }
});

test("si nada quedó abierto lo dice, y no se confunde con no haberlo podido leer; buscar funciona igual", async () => {
  const { AtenderBorrados, pintor } = await cargarPantalla();
  const [vacia, sinLeer] = [{ sinAnotar: 0, abiertas: [] }, null].map((solicitudes) => pintorDeCliente().montar(AtenderBorrados, { solicitudes }).arbol());
  assert.match(textoDe(vacia), /No hay ninguna solicitud abierta\./);
  assert.match(textoDe(sinLeer), /No se pudieron cargar las solicitudes\. Recarga la página\./);
  assert.doesNotMatch(textoDe(sinLeer), /No hay ninguna/);
  assert.equal(pintor.montar(AtenderBorrados, { solicitudes: null }).botones()[0], "Buscar su conversación");
});

test("cerrar pregunta antes y pide la clave", async () => {
  const { CerrarSolicitud, pintor, mandadas, avisos } = await cargarPantalla();
  const boton = pintor.montar(CerrarSolicitud, { solicitud: solicitud() });
  assert.deepEqual([boton.botones()[0], abierto(boton)], ["Cerrar la solicitud que llegó el 28 dic 2026", false]);
  abrir(boton);
  assert.match(textoDe(boton.arbol()), /¿Cerrar esta solicitud\?.*no se encontró nada suyo/);
  escribir(boton, "la clave");
  await enviar(boton);
  assert.deepEqual([mandadas.llamadas, avisos.llamadas, abierto(boton)], [[["cerrar", CODIGO, "la clave"]], [["Hecho."]], false]);
});

test("al buscar otra vez se quita lo de la búsqueda anterior: lo que se puede vaciar es siempre de la última palabra", async () => {
  const { BuscarYVaciar, pintor, contesta } = await cargarPantalla();
  const pantalla = pintor.montar(BuscarYVaciar, {});
  abrir(pantalla);
  Object.assign(contesta, { conversaciones: [CLARA] });
  escribir(pantalla, "jacaranda", "la clave");
  await enviar(pantalla);
  assert.match(textoDe(pantalla.arbol()), /Clara/);

  abrir(pantalla);
  Object.assign(contesta, { ok: false, mensaje: "No salió ninguna.", conversaciones: undefined });
  escribir(pantalla, "bugambilia", "la clave");
  await enviar(pantalla);
  assert.match(textoDe(pantalla.arbol()), /No salió ninguna/);
  assert.doesNotMatch(textoDe(pantalla.arbol()), /Clara/);
});

test("de la palabra a la conversación, y de ahí a vaciarla: qué se borra, que no se puede deshacer, y la clave cada vez", async () => {
  const { BuscarYVaciar, pintor, mandadas, avisos, contesta } = await cargarPantalla();
  const pantalla = pintor.montar(BuscarYVaciar, {});
  abrir(pantalla);
  assert.deepEqual(campos(pantalla).map(({ type }) => type), ["text", "password"]);
  Object.assign(contesta, { ok: false, mensaje: "No salió ninguna." });
  escribir(pantalla, "jacaranda", "la clave");
  await enviar(pantalla);
  assert.deepEqual([abierto(pantalla), buscarPorProp(pantalla.arbol(), "role", "alert").map(({ children }) => textoDe(children)), campos(pantalla)[0]!.value], [true, ["No salió ninguna."], "jacaranda"]);

  Object.assign(contesta, { ok: true, mensaje: "Salió 1.", conversaciones: [CLARA] });
  await enviar(pantalla);
  assert.equal(abierto(pantalla), false);
  assert.match(textoDe(pantalla.arbol()), /Clara.*WhatsApp · Panadería Ana/);

  // Su pregunta es la segunda de la pantalla, y su clave el tercer campo.
  const pregunta = () => buscarElementos(pantalla.arbol(), "dialog")[1]!;
  const abierta = () => (pregunta().props as { open: boolean }).open;
  const escribirClave = (value: string) => campos(pantalla)[2]!.onChange({ target: { value } });
  assert.ok(pantalla.botones().includes("Vaciar la conversación de Clara"));
  (pregunta().props as { onOpenChange: (si: boolean) => void }).onOpenChange(true);
  for (const parte of ["¿Vaciar la conversación de Clara?", "todos sus mensajes", "también los que mandó la tienda", "No se puede deshacer."]) assert.ok(textoDe(pregunta()).includes(parte), parte);
  // En rojo, que es el que espera un momento antes de dejarse tocar.
  const rojo = () => buscarElementos(pregunta(), "rojo")[0]!.props as { disabled: boolean; onClick: () => void };
  const tocar = async () => { rojo().onClick(); await new Promise((listo) => setImmediate(listo)); };
  assert.equal(rojo().disabled, true, "sin la clave no");
  await tocar();
  assert.equal(mandadas.llamadas.length, 2);

  Object.assign(contesta, { ok: false, mensaje: "Clave de seguridad incorrecta." });
  escribirClave("mala");
  assert.equal(rojo().disabled, false);
  await tocar();
  assert.equal(abierta(), true);
  assert.match(textoDe(pregunta()), /Clave de seguridad incorrecta\./);

  Object.assign(contesta, { ok: true, mensaje: "Conversación vaciada." });
  escribirClave("buena");
  await tocar();
  assert.deepEqual(avisos.llamadas.at(-1), ["Conversación vaciada."]);
  assert.doesNotMatch(textoDe(pantalla.arbol()), /Clara/, "ya vaciada, sale de lo encontrado");
  assert.deepEqual(mandadas.llamadas, [
    ["buscar", "jacaranda", "la clave"], ["buscar", "jacaranda", "la clave"],
    ["vaciar", "whatsapp", CONVERSACION, "mala"], ["vaciar", "whatsapp", CONVERSACION, "buena"],
  ]);
});
