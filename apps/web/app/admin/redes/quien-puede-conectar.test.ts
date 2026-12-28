/**
 * «Quién puede conectar sus redes», en /admin/redes: de dónde sale la lista y qué hace cada botón.
 * Con las políticas de la base va en scripts/test-panel-de-redes.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorConHijos, pintorDeCliente, textoDe, type ComponentePintado } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
import type { AbiertoATodas } from "./abierto-a-todas";
import type { TiendaHabilitada } from "./tiendas-habilitadas";

const [ANA, BETO, CARO, DANI] = [1, 2, 3, 4].map((n) => `30000000-0000-4000-8000-00000000000${n}`) as [string, string, string, string];
const perfil = (id: string, usuario: string, mas: Fila = {}): Fila =>
  ({ id, nombre: usuario, nombre_negocio: `Tienda de ${usuario}`, username: usuario, es_vendedor: true, seller_type: "business", ...mas });

const las = (...tiendas: string[]): RespuestaFalsa => ({ status: 200, body: tiendas });

/** `dentro`: lo que la base le contesta al servidor, o null si no conoce la función. Los perfiles se piden con la sesión de quien administra. */
async function leer(dentro: RespuestaFalsa | null, perfiles: Fila[] = [], errores?: Record<string, RespuestaFalsa>) {
  const servidor = crearSupabaseFalso({ usuario: null, rpc: dentro ? { tiendas_habilitadas_para_redes: () => dentro } : {} });
  const sesion = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { profiles: perfiles }, errores });
  const { tiendasHabilitadas } = await cargarReal<typeof import("./tiendas-habilitadas")>("app/admin/redes/tiendas-habilitadas.ts", {
    stubs: { "@/lib/supabase/admin": { createAdminClient: () => servidor.cliente } },
  });
  return { tiendas: tiendasHabilitadas(sesion.cliente as never), conLaSesion: sesion.peticiones };
}

test("quién está lo dice la base, en su orden, y con la sesión solo se piden los perfiles; la que borró su cuenta ya no sale", async () => {
  const { tiendas, conLaSesion } = await leer(las(BETO, CARO, DANI), [perfil(CARO, "caro", { es_vendedor: false }), perfil(BETO, "beto")]);
  assert.deepEqual(await tiendas, [
    { id: BETO, nombre: "Tienda de beto", usuario: "beto", vende: true },
    { id: CARO, nombre: "caro", usuario: "caro", vende: false },
  ]);
  assert.deepEqual(conLaSesion.map(({ recurso, url }) => [recurso, new URL(url).searchParams.get("id")]), [["profiles", `in.(${BETO},${CARO},${DANI})`]]);
});

test("sin ninguna no se busca a nadie, y un fallo no se confunde con una lista vacía", async () => {
  const vacia = await leer(las());
  assert.deepEqual([await vacia.tiendas, vacia.conLaSesion], [[], []]);
  const roto: RespuestaFalsa = { status: 503, body: { code: "PGRST000", message: "sin base", details: null, hint: null } };
  // Con null, la base sin 20261231001300.
  for (const dentro of [roto, null]) await assert.rejects((await leer(dentro)).tiendas);
  await assert.rejects((await leer(las(ANA), [], { profiles: roto })).tiendas);
});

test("si está abierto a todas lo dice la base; la de antes no lo sabe y no se ofrece cambiarlo, y un fallo no es un no", async () => {
  const falla = (code: string) => () => ({ data: null, error: { code, message: "x" } });
  for (const [caso, contesta, dice, avisos] of [
    ["abierto", () => ({ data: true, error: null }), { abierto: true, sePuedeCambiar: true }, 0],
    ["solo la lista", () => ({ data: false, error: null }), { abierto: false, sePuedeCambiar: true }, 0],
    ["la base de antes", falla("PGRST202"), { abierto: false, sePuedeCambiar: false }, 0],
    ["sin base", falla("57P01"), null, 1],
    ["sin la credencial del servidor", () => { throw new Error("falta la credencial"); }, null, 1],
  ] as const) {
    const sentry = sentryEspia();
    const { abiertoATodas } = await cargarReal<typeof import("./abierto-a-todas")>("app/admin/redes/abierto-a-todas.ts", {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async (funcion: string) => (assert.equal(funcion, "redes_abiertas_a_todos"), contesta()) }) },
      },
    });
    assert.deepEqual([await abiertoATodas(), sentry.captureException.llamadas.length], [dice, avisos], caso);
  }
});

const LISTA: TiendaHabilitada[] = [
  { id: ANA, nombre: "Panadería Ana", usuario: "ana", vende: true },
  { id: BETO, nombre: "Beto", usuario: null, vende: false },
];

async function cargarPantalla() {
  const pintor = pintorConHijos();
  const AbrirATodas = () => null;
  const [mandadas, avisos] = [espia<[string, string, string]>(), espia<[string]>()];
  const contesta = { ok: true, mensaje: "Hecho." };
  const manda = (accion: string) => async (cual: string, clave: string) => (mandadas(accion, cual, clave), { ...contesta });
  const pantalla = await cargarReal<typeof import("./quien-puede-conectar")>("app/admin/redes/quien-puede-conectar.tsx", {
    stubs: {
      react: pintor.react,
      "@/components/ui/button": { Button: "button" },
      "@/components/ui/boton-de-confirmar": { BotonDeConfirmar: "button" },
      "@/components/ui/dialog": {
        Dialog: "dialog", DialogContent: "div", DialogDescription: "p", DialogHeader: "header", DialogTitle: "h2", DialogTrigger: "span",
      },
      "../whatsapp/conectar-form": { CAMPO: "campo", sinCorte: (accion: Promise<unknown>) => accion },
      "./abrir-a-todas": { AbrirATodas },
      "./actions": { habilitarTienda: manda("agregar"), deshabilitarTienda: manda("quitar") },
      sonner: { toast: { success: avisos } },
    },
  });
  return { ...pantalla, pintor, AbrirATodas, mandadas, avisos, contesta };
}

/** La pregunta que abre ese botón, el único de la pantalla con la suya. */
function preguntaDe(pantalla: ComponentePintado) {
  type Campo = { type: string; value: string; onChange: (evento: unknown) => void };
  const uno = <T>(tipo: string): T => buscarElementos(pantalla.arbol(), tipo)[0]!.props as T;
  const campos = () => buscarElementos(pantalla.arbol(), "input").map(({ props }) => props as unknown as Campo);
  const dialogo = () => uno<{ open: boolean; onOpenChange: (abierto: boolean) => void }>("dialog");
  return {
    abierta: () => dialogo().open,
    abrir: () => dialogo().onOpenChange(true),
    dice: () => ["header", "form"].map((parte) => textoDe(buscarElementos(pantalla.arbol(), parte))),
    /** Lo escrito en cada campo, con su tipo. */
    escrito: () => campos().map(({ type, value }) => [type, value]),
    escribir: (...valores: string[]) => { for (const [i, value] of valores.entries()) campos()[i]!.onChange({ target: { value } }); },
    alerta: () => buscarPorProp(pantalla.arbol(), "role", "alert").map(({ children }) => textoDe(children)),
    enviar: async () => {
      uno<{ onSubmit: (evento: unknown) => void }>("form").onSubmit({ preventDefault: () => {} });
      await new Promise((listo) => setImmediate(listo));
    },
  };
}

/** Solo las de la lista, que es como nace. */
const SOLO_LA_LISTA: AbiertoATodas = { abierto: false, sePuedeCambiar: true };

test("la lista dice quién es cada una y si ya no vende; vacía y sin poder leerla se dicen distinto", async () => {
  const { QuienPuedeConectar, QuitarTienda } = await cargarPantalla();
  const texto = (tiendas: TiendaHabilitada[] | null) => pintorDeCliente().montar(QuienPuedeConectar, { tiendas, aTodas: SOLO_LA_LISTA }).arbol();
  const conDos = texto(LISTA);
  for (const parte of ["Quién puede conectar sus redes", "Panadería Ana", "@ana", "Beto", "ya no vende"]) assert.ok(textoDe(conDos).includes(parte), parte);
  assert.deepEqual(buscarElementos(conDos, QuitarTienda).map((e) => (e.props as { tienda: TiendaHabilitada }).tienda.id), [ANA, BETO]);
  assert.match(textoDe(texto([])), /Todavía no hay ninguna/);
  const sinLeer = textoDe(texto(null));
  assert.match(sinLeer, /No se pudo cargar la lista/);
  assert.doesNotMatch(sinLeer, /Todavía no hay/);
});

test("dice si pueden todas o solo las de la lista, y el botón para cambiarlo sale solo si se sabe cómo está y se puede", async () => {
  const { QuienPuedeConectar, QuitarTienda, AbrirATodas } = await cargarPantalla();
  const SOLO_ESTAS = "Solo estas tiendas pueden conectar sus propias cuentas desde «Mis redes».";
  for (const [aTodas, dice, boton] of [
    [SOLO_LA_LISTA, SOLO_ESTAS, [false]],
    [{ abierto: true, sePuedeCambiar: true }, "Cualquier tienda puede conectar sus propias cuentas desde «Mis redes». Esta lista vuelve a contar si lo cierras.", [true]],
    // La base de antes de 20261231000700: se ve igual que siempre.
    [{ abierto: false, sePuedeCambiar: false }, SOLO_ESTAS, []],
    [null, "No se pudo saber si está abierto a todas las tiendas. Recarga la página.", []],
  ] as const) {
    const arbol = pintorDeCliente().montar(QuienPuedeConectar, { tiendas: LISTA, aTodas }).arbol();
    assert.ok(textoDe(arbol).includes(dice), dice);
    assert.deepEqual(buscarElementos(arbol, AbrirATodas).map(({ props }) => (props as { abierto: boolean }).abierto), boton, dice);
    // Quitar de la lista se explica según eso.
    assert.ok(buscarElementos(arbol, QuitarTienda).every(({ props }) => (props as { aTodas: boolean }).aTodas === (aTodas?.abierto ?? false)), dice);
  }
});

test("quitar pregunta antes y pide la clave; si no era, lo dice ahí mismo", async () => {
  const { QuitarTienda, pintor, mandadas, avisos, contesta } = await cargarPantalla();
  const boton = pintor.montar(QuitarTienda, { tienda: LISTA[0]!, aTodas: false });
  const pregunta = preguntaDe(boton);
  assert.deepEqual([boton.botones()[0], pregunta.abierta()], ["Quitar a Panadería Ana", false]);
  pregunta.abrir();
  assert.deepEqual([pregunta.abierta(), pregunta.escrito(), mandadas.llamadas], [true, [["password", ""]], []]);
  assert.match(pregunta.dice().join(" "), /^¿Quitar a Panadería Ana\?Ya no podrá conectar.*siguen igual.*Clave de seguridad del panel.*Quitar$/);

  Object.assign(contesta, { ok: false, mensaje: "Clave de seguridad incorrecta." });
  pregunta.escribir("mala");
  await pregunta.enviar();
  assert.deepEqual([pregunta.abierta(), pregunta.alerta(), pregunta.escrito(), avisos.llamadas], [true, ["Clave de seguridad incorrecta."], [["password", "mala"]], []]);

  Object.assign(contesta, { ok: true, mensaje: "Hecho." });
  pregunta.escribir("buena");
  await pregunta.enviar();
  assert.deepEqual([pregunta.abierta(), avisos.llamadas], [false, [["Hecho."]]]);
  assert.deepEqual(mandadas.llamadas, [["quitar", ANA, "mala"], ["quitar", ANA, "buena"]]);

  // Con todas abiertas, quitarla de la lista no le quita nada todavía.
  const conTodas = await cargarPantalla();
  assert.match(preguntaDe(conTodas.pintor.montar(conTodas.QuitarTienda, { tienda: LISTA[0]!, aTodas: true })).dice()[0]!,
    /Mientras esté abierto a todas las tiendas podrá seguir conectando sus redes\. Si lo cierras, ya no\.$/);
});

test("agregar pide el usuario y la clave; si algo no era, lo escrito se queda para corregirlo", async () => {
  const { QuienPuedeConectar, pintor, mandadas, avisos, contesta } = await cargarPantalla();
  const pantalla = pintor.montar(QuienPuedeConectar, { tiendas: [], aTodas: SOLO_LA_LISTA });
  const pregunta = preguntaDe(pantalla);
  assert.deepEqual([pantalla.botones()[0], pregunta.abierta()], ["Agregar una tienda", false]);
  pregunta.abrir();
  assert.deepEqual([pregunta.abierta(), pregunta.escrito()], [true, [["text", ""], ["password", ""]]]);
  assert.match(pregunta.dice().join(" "), /Usuario de la tienda en VICINO.*Clave de seguridad del panel/);

  Object.assign(contesta, { ok: false, mensaje: "No hay ningún perfil con el usuario @anna." });
  pregunta.escribir("@anna", "la clave");
  await pregunta.enviar();
  assert.deepEqual([pregunta.abierta(), pregunta.alerta(), pregunta.escrito()],
    [true, ["No hay ningún perfil con el usuario @anna."], [["text", "@anna"], ["password", "la clave"]]]);

  Object.assign(contesta, { ok: true, mensaje: "Panadería Ana ya puede conectar sus redes." });
  pregunta.escribir("@ana");
  await pregunta.enviar();
  assert.deepEqual([pregunta.abierta(), avisos.llamadas], [false, [["Panadería Ana ya puede conectar sus redes."]]]);
  assert.deepEqual(mandadas.llamadas, [["agregar", "@anna", "la clave"], ["agregar", "@ana", "la clave"]]);
  pregunta.abrir();
  assert.deepEqual(pregunta.escrito(), [["text", ""], ["password", ""]], "la siguiente empieza en blanco");
});
