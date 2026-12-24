/**
 * «Quién puede conectar sus redes», en /admin/redes: de dónde sale la lista y qué hace cada botón.
 * Con las políticas de la base va en scripts/test-panel-de-redes.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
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

const LISTA: TiendaHabilitada[] = [
  { id: ANA, nombre: "Panadería Ana", usuario: "ana", vende: true },
  { id: BETO, nombre: "Beto", usuario: null, vende: false },
];

async function cargarPantalla() {
  const pintor = pintorDeCliente();
  const ConfirmarDialog = () => null;
  const [quitadas, avisos] = [espia<[string]>(), espia<[string, string]>()];
  const contesta = { ok: true, mensaje: "Hecho." };
  const pantalla = await cargarReal<typeof import("./quien-puede-conectar")>("app/admin/redes/quien-puede-conectar.tsx", {
    aislarEntrada: { reales: ["@/hooks/use-formulario-que-conserva"] },
    stubs: {
      react: pintor.react,
      "@/components/ui/button": { Button: "button" },
      "@/components/comunidades/confirmar-dialog": { ConfirmarDialog },
      "../whatsapp/conectar-form": { CAMPO: "campo", INICIAL: { ok: false, mensaje: null }, sinCorte: (accion: Promise<unknown>) => accion },
      "./actions": { habilitarTienda: async () => contesta, deshabilitarTienda: async (id: string) => (quitadas(id), contesta) },
      sonner: { toast: { success: (texto: string) => avisos("bien", texto), error: (texto: string) => avisos("mal", texto) } },
    },
  });
  return { ...pantalla, pintor, ConfirmarDialog, quitadas, avisos, contesta };
}

test("la lista dice quién es cada una y si ya no vende; vacía y sin poder leerla se dicen distinto", async () => {
  const { QuienPuedeConectar, QuitarTienda } = await cargarPantalla();
  const texto = (tiendas: TiendaHabilitada[] | null) => pintorDeCliente().montar(QuienPuedeConectar, { tiendas }).arbol();
  const conDos = texto(LISTA);
  for (const parte of ["Quién puede conectar sus redes", "Panadería Ana", "@ana", "Beto", "ya no vende"]) assert.ok(textoDe(conDos).includes(parte), parte);
  assert.deepEqual(buscarElementos(conDos, QuitarTienda).map((e) => (e.props as { tienda: TiendaHabilitada }).tienda.id), [ANA, BETO]);
  assert.match(textoDe(texto([])), /Todavía no hay ninguna/);
  const sinLeer = textoDe(texto(null));
  assert.match(sinLeer, /No se pudo cargar la lista/);
  assert.doesNotMatch(sinLeer, /Todavía no hay/);
});

test("quitar pregunta antes, y si no se pudo se dice", async () => {
  const { QuitarTienda, pintor, ConfirmarDialog, quitadas, avisos, contesta } = await cargarPantalla();
  const boton = pintor.montar(QuitarTienda, { tienda: LISTA[0]! });
  const dialogo = () => buscarElementos(boton.arbol(), ConfirmarDialog)[0]!.props as {
    open: boolean; titulo: string; cuerpo: string; peligroso: boolean; onConfirmar: () => void; onOpenChange: (abierto: boolean) => void;
  };
  assert.deepEqual([boton.botones(), dialogo().open], [["Quitar a Panadería Ana"], false]);
  await boton.tocar("Quitar a Panadería Ana");
  assert.deepEqual([dialogo().open, dialogo().peligroso, quitadas.llamadas], [true, true, []]);
  assert.match(`${dialogo().titulo} ${dialogo().cuerpo}`, /Panadería Ana.*siguen igual/);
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
