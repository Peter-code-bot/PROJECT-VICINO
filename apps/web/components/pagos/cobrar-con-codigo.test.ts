/**
 * Quien vende teclea el codigo: el campo se abre listo para escribir, un error se ve completo aunque la caja de texto
 * del chat flote encima, y en cuanto contesta el cobro la tarjeta dice una sola cosa, sin esperar a volver a leerse.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import type { EstadoOrden, OrdenPagoVista } from "../../lib/pagos/tipos";

const FECHA = "2099-12-23T02:21:00.000Z";
const nada = () => {};

type Respuesta = { ok: true; datos: { estado: EstadoOrden } } | { ok: false; error: string; datos?: Record<string, unknown> };

/** El campo del codigo, ya abierto, con lo que va a contestar el cobro. */
async function abrirCampo(contesta: Respuesta) {
  const pintor = pintorDeCliente();
  const contestado = espia<[EstadoOrden]>();
  const onCambio = espia();
  const { TeclearCodigo } = await cargarReal<typeof import("./teclear-codigo")>("components/pagos/teclear-codigo.tsx", {
    stubs: {
      react: { ...pintor.react, useMemo: (crear: () => unknown) => crear() },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/lib/pagos/cliente": { crearClientePagos: () => ({ entregar: async () => contesta }) },
    },
  });
  const pantalla = pintor.montar(TeclearCodigo, { ordenId: "o1", alContestar: contestado, onCambio });
  await pantalla.tocar("Teclear código");
  return {
    contestado, onCambio,
    campo: () => buscarElementos(pantalla.arbol(), "input")[0]?.props,
    aviso: () => buscarPorProp(pantalla.arbol(), "role", "alert")[0],
    texto: () => textoDe(pantalla.arbol()),
    cobrar: async (codigo: string) => {
      (buscarElementos(pantalla.arbol(), "input")[0]?.props?.onChange as (e: object) => void)({ target: { value: codigo } });
      (buscarElementos(pantalla.arbol(), "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: nada });
      await new Promise((listo) => setImmediate(listo));
    },
  };
}

test("al abrir el campo del código ya se puede escribir en él", async () => {
  const { campo } = await abrirCampo({ ok: true, datos: { estado: "cobrada" } });
  assert.equal(campo()?.autoFocus, true);
});

test("un código equivocado baja a la vista con los intentos que quedan", async () => {
  const pantalla = await abrirCampo({ ok: false, error: "codigo_incorrecto", datos: { intentosRestantes: 4 } });
  assert.equal(pantalla.aviso(), undefined);
  await pantalla.cobrar("111111");
  const aviso = pantalla.aviso();
  assert.match(textoDe({ props: aviso }), /^Código incorrecto\.Intentos restantes: 4\.$/, "el error y los intentos van juntos");
  const bajo = espia();
  // React se lo pone al recuadro en cuanto sale en la pantalla, y le avisa con null al quitarlo.
  const alSalir = aviso?.ref as (recuadro: object | null) => void;
  alSalir({ scrollIntoView: bajo });
  alSalir(null);
  assert.deepEqual(bajo.llamadas, [[{ block: "nearest" }]]);
  assert.deepEqual(pantalla.contestado.llamadas, [], "no hubo cobro");
  assert.equal(pantalla.onCambio.llamadas.length, 1);
});

test("con los cobros en pausa, a quien vende se le habla de los suyos, de qué pasa con lo apartado y de dónde ver qué hacer", async (t) => {
  t.after(() => { delete process.env.NEXT_PUBLIC_PAGOS_HABILITADO; });
  process.env.NEXT_PUBLIC_PAGOS_HABILITADO = "true";
  for (const [datos, empieza, termina] of [
    [undefined, "Tus cobros con tarjeta están pausados.", "el banco lo libera. Si en Configuración te sale «Cobros con tarjeta», ahí dice qué hacer."],
    [{ pausaGeneral: true }, "Los cobros con tarjeta están en pausa en todo VICINO.", "el banco lo libera."],
  ] as const) {
    const pantalla = await abrirCampo({ ok: false, error: "cobro_suspendido", datos });
    await pantalla.cobrar("048213");
    const aviso = textoDe({ props: pantalla.aviso() });
    assert.ok(aviso.startsWith(empieza), aviso);
    assert.match(aviso, /El monto sigue apartado, pero no se cobra .* Si el plazo vence antes, /);
    assert.ok(aviso.endsWith(termina), aviso);
    assert.doesNotMatch(aviso, /este vendedor/);
  }
});

test("con el cobro contestado avisa cómo quedó y pide volver a leer", async () => {
  const pantalla = await abrirCampo({ ok: true, datos: { estado: "captura_pendiente" } });
  await pantalla.cobrar("048213");
  assert.deepEqual(pantalla.contestado.llamadas, [["captura_pendiente"]]);
  assert.equal(pantalla.onCambio.llamadas.length, 1);
  assert.equal(pantalla.aviso(), undefined);
});

/** La tarjeta de quien vende, con el codigo por teclear. Los pedazos de adentro no se pintan: solo se ven sus props. */
async function tarjetaPorCobrar() {
  const pintor = pintorDeCliente();
  const Teclear = () => null;
  const { OrdenPagoCard } = await cargarReal<typeof import("./orden-pago-card")>("components/pagos/orden-pago-card.tsx", {
    stubs: { react: { ...pintor.react, useMemo: (crear: () => unknown) => crear() }, "./teclear-codigo": { TeclearCodigo: Teclear } },
    aislarEntrada: { reales: ["@/lib/pagos/acciones", "@/lib/pagos/entrega", "@/lib/pagos/fechas", "@/lib/pagos/montos", "@/lib/utils"] },
  });
  const props = {
    orden: {
      id: "o1", sale_confirmation_id: "v1", buyer_id: "b", seller_id: "s", estado: "autorizada", clase_plazo: "general",
      monto_autorizado: 10_000, monto_capturado: 0, monto_reembolsado: 0, pagar_antes_de: FECHA, autorizada_at: FECHA,
      entregar_antes_de: FECHA, cobrada_at: null, reclamo_hasta: null, creada_at: FECHA, actualizada_at: "2099-12-23T02:21:00.000Z",
    } as OrdenPagoVista,
    reclamo: null, disputaDelBanco: false, rol: "vendedor" as const, chatId: "c1", userId: "s", onCambio: nada,
  };
  const pantalla = pintor.montar(OrdenPagoCard, props);
  const adentro = () => (buscarElementos(pantalla.arbol(), "section")[0]?.props?.children as unknown[]).flat() as Array<{ type?: { name?: string }; props?: Record<string, unknown> } | false>;
  return {
    /** El estado que enseña la tarjeta: su etiqueta, lo que explica y si deja teclear o cancelar. */
    dice: () => ({
      etiqueta: textoDe(buscarElementos(pantalla.arbol(), "span")[0]),
      explica: (adentro().map((pieza) => pieza && buscarPorProp([pieza], "rol", "vendedor")[0]).find(Boolean) as { orden: OrdenPagoVista }).orden.estado,
      teclear: buscarElementos(pantalla.arbol(), Teclear).length === 1,
      cancelar: adentro().some((pieza) => pieza && pieza.type?.name === "CancelarOrden"),
    }),
    contesta: (estado: EstadoOrden) => (buscarElementos(pantalla.arbol(), Teclear)[0]?.props?.alContestar as (e: EstadoOrden) => void)(estado),
    /** Llega otra lectura de la orden. */
    seLee: (cambio: Partial<OrdenPagoVista>) => { props.orden = { ...props.orden, ...cambio }; },
  };
}

test("en cuanto contesta el cobro, la tarjeta ya no ofrece cancelar ni dice que el monto sigue apartado", async () => {
  for (const [estado, etiqueta] of [["cobrada", "Cobrado"], ["captura_pendiente", "Cobrando…"], ["captura_fallida", "No se pudo cobrar"], ["en_disputa", "En revisión"]] as const) {
    const tarjeta = await tarjetaPorCobrar();
    assert.deepEqual(tarjeta.dice(), { etiqueta: "Monto apartado", explica: "autorizada", teclear: true, cancelar: true });
    tarjeta.contesta(estado);
    assert.deepEqual(tarjeta.dice(), { etiqueta, explica: estado, teclear: false, cancelar: false }, estado);
    // Una lectura que salio antes de cobrar llega tarde: no la regresa a como estaba.
    tarjeta.seLee({});
    assert.equal(tarjeta.dice().etiqueta, etiqueta, estado);
  }
});

test("la siguiente lectura de la orden manda sobre lo que contestó el cobro", async () => {
  const tarjeta = await tarjetaPorCobrar();
  tarjeta.contesta("captura_pendiente");
  tarjeta.seLee({ estado: "cobrada", monto_capturado: 10_000, actualizada_at: "2099-12-23T02:22:00.000Z" });
  assert.deepEqual(tarjeta.dice(), { etiqueta: "Cobrado", explica: "cobrada", teclear: false, cancelar: false });
});
