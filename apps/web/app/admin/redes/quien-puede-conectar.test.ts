/**
 * «Quién puede conectar sus redes», en /admin/redes: de dónde sale la lista y qué hace cada botón.
 * Con las políticas de la base va en scripts/test-panel-de-redes.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
import type { AbiertoATodas } from "./abierto-a-todas";
import type { TiendaHabilitada } from "./tiendas-habilitadas";

const [ANA, BETO, CARO, DANI] = [1, 2, 3, 4].map((n) => `30000000-0000-4000-8000-00000000000${n}`) as [string, string, string, string];
const perfil = (id: string, usuario: string, mas: Fila = {}): Fila =>
  ({ id, nombre: usuario, nombre_negocio: `Tienda de ${usuario}`, username: usuario, es_vendedor: true, seller_type: "business", ...mas });
const cambio = (tienda: string | null, habilitado: unknown): Fila => ({ target_id: tienda, metadata: { habilitado } });

async function leer(tablas: Record<string, Fila[]>, errores?: Record<string, RespuestaFalsa>) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: ANA }, tablas, errores });
  const { tiendasHabilitadas } = await cargarReal<typeof import("./tiendas-habilitadas")>("app/admin/redes/tiendas-habilitadas.ts");
  return { tiendas: tiendasHabilitadas(cliente as never), peticiones };
}

test("lo último que se hizo con cada tienda dice si puede; la que borró su cuenta ya no sale", async () => {
  const { tiendas, peticiones } = await leer({
    // De la mas nueva a la mas vieja, como se piden.
    audit_log: [cambio(BETO, true), cambio(ANA, false), cambio(CARO, true), cambio(DANI, true), cambio(ANA, true), cambio(BETO, false), cambio(null, true), cambio(ANA, "true")],
    profiles: [perfil(CARO, "caro", { es_vendedor: false }), perfil(BETO, "beto")],
  });
  assert.deepEqual(await tiendas, [
    { id: BETO, nombre: "Tienda de beto", usuario: "beto", vende: true },
    { id: CARO, nombre: "caro", usuario: "caro", vende: false },
  ]);
  const [bitacora, perfiles] = peticiones.map(({ recurso, url }) => [recurso, new URL(url).searchParams] as const);
  assert.deepEqual([bitacora![0], bitacora![1].get("action"), bitacora![1].get("order")], ["audit_log", "eq.redes.habilitar", "created_at.desc"]);
  assert.deepEqual([perfiles![0], perfiles![1].get("id")], ["profiles", `in.(${BETO},${CARO},${DANI})`]);
});

test("sin ninguna no se busca a nadie, y un fallo no se confunde con una lista vacía", async () => {
  const vacia = await leer({ audit_log: [cambio(ANA, false)] });
  assert.deepEqual([await vacia.tiendas, vacia.peticiones.length], [[], 1]);
  const roto: RespuestaFalsa = { status: 503, body: { code: "PGRST000", message: "sin base", details: null, hint: null } };
  for (const tabla of ["audit_log", "profiles"]) await assert.rejects((await leer({ audit_log: [cambio(ANA, true)] }, { [tabla]: roto })).tiendas);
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
  const pintor = pintorDeCliente();
  const ConfirmarDialog = () => null;
  const AbrirATodas = () => null;
  const [quitadas, avisos] = [espia<[string]>(), espia<[string, string]>()];
  const contesta = { ok: true, mensaje: "Hecho." };
  const pantalla = await cargarReal<typeof import("./quien-puede-conectar")>("app/admin/redes/quien-puede-conectar.tsx", {
    aislarEntrada: { reales: ["@/hooks/use-formulario-que-conserva"] },
    stubs: {
      react: pintor.react,
      "@/components/ui/button": { Button: "button" },
      "@/components/comunidades/confirmar-dialog": { ConfirmarDialog },
      "../whatsapp/conectar-form": { CAMPO: "campo", INICIAL: { ok: false, mensaje: null }, sinCorte: (accion: Promise<unknown>) => accion },
      "./abrir-a-todas": { AbrirATodas },
      "./actions": { habilitarTienda: async () => contesta, deshabilitarTienda: async (id: string) => (quitadas(id), contesta) },
      sonner: { toast: { success: (texto: string) => avisos("bien", texto), error: (texto: string) => avisos("mal", texto) } },
    },
  });
  return { ...pantalla, pintor, ConfirmarDialog, AbrirATodas, quitadas, avisos, contesta };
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

test("quitar pregunta antes, y si no se pudo se dice", async () => {
  const { QuitarTienda, pintor, ConfirmarDialog, quitadas, avisos, contesta } = await cargarPantalla();
  const boton = pintor.montar(QuitarTienda, { tienda: LISTA[0]!, aTodas: false });
  const dialogo = () => buscarElementos(boton.arbol(), ConfirmarDialog)[0]!.props as {
    open: boolean; titulo: string; cuerpo: string; peligroso: boolean; onConfirmar: () => void; onOpenChange: (abierto: boolean) => void;
  };
  assert.deepEqual([boton.botones(), dialogo().open], [["Quitar a Panadería Ana"], false]);
  await boton.tocar("Quitar a Panadería Ana");
  assert.deepEqual([dialogo().open, dialogo().peligroso, quitadas.llamadas], [true, true, []]);
  assert.match(`${dialogo().titulo} ${dialogo().cuerpo}`, /Panadería Ana.*Ya no podrá conectar.*siguen igual/);
  // Con todas abiertas, quitarla de la lista no le quita nada todavía.
  const { ConfirmarDialog: conTodas, QuitarTienda: Quitar } = await cargarPantalla();
  const [abierto] = buscarElementos(pintorDeCliente().montar(Quitar, { tienda: LISTA[0]!, aTodas: true }).arbol(), conTodas);
  assert.equal((abierto!.props as { cuerpo: string }).cuerpo, "Mientras esté abierto a todas las tiendas podrá seguir conectando sus redes. Si lo cierras, ya no.");
  dialogo().onOpenChange(false);
  assert.equal(dialogo().open, false);

  for (const ok of [true, false]) {
    contesta.ok = ok;
    await boton.tocar("Quitar a Panadería Ana");
    dialogo().onConfirmar();
    await new Promise((listo) => setImmediate(listo));
    assert.equal(dialogo().open, false);
  }
  assert.deepEqual([quitadas.llamadas, avisos.llamadas], [[[ANA], [ANA]], [["bien", "Hecho."], ["mal", "Hecho."]]]);
});
