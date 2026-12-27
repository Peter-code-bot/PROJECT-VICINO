/**
 * A quien compra le pueden cobrar mientras escribe su reclamo. En lo que se cobra la base no recibe reclamos, pero dura
 * poco: lo que lleva escrito espera ahi mismo, dice por que no se puede mandar y se manda en cuanto termina.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { abrirTarjeta, asentar, FECHA_LEJANA, RECLAMO, type Contestacion } from "../../lib/pruebas/tarjeta-de-pago";

const ESPERA = "Se está cobrando el pago. Podrás enviar tu reclamo en cuanto termine.";
const NO_SALIO = "Tu reclamo no se envió: el pago estaba cambiando.";
const GUARDADO = { datos: RECLAMO.id };
const LLENO = { motivo: "danado", descripcion: "Llegó rota del asa.", fotos: "Elegir fotos (1 de 3)", foto: true };

/** Quien compra, con el monto apartado y su reclamo a medio escribir. */
async function escribiendo(t: TestContext, contesta: () => Contestacion | Promise<Contestacion> = () => GUARDADO) {
  const tarjeta = await abrirTarjeta(t, { rol: "comprador", contesta });
  await tarjeta.tocar("Reportar un problema");
  (tarjeta.porProp("value", "danado").onChange as () => void)();
  tarjeta.escribir("textarea", LLENO.descripcion);
  (tarjeta.porProp("type", "file").onChange as (evento: object) => void)({ target: { files: [{ name: "asa.jpg", type: "image/jpeg", size: 10 }] } });
  const lleva = () => ({
    motivo: tarjeta.porProp("checked", true).value,
    descripcion: tarjeta.elemento("textarea").value,
    fotos: /Elegir fotos \(\d de 3\)/.exec(tarjeta.texto())?.[0],
    foto: tarjeta.texto().includes("asa.jpg"),
  });
  assert.deepEqual(lleva(), LLENO);
  return { ...tarjeta, lleva, sePuedeMandar: () => tarjeta.boton("Enviar reclamo")?.disabled === false };
}

for (const alTerminar of ["cobrada", "captura_fallida"] as const) {
  test(`lo escrito sigue ahí mientras se cobra, y se manda al terminar en ${alTerminar}`, async (t) => {
    const reclamo = await escribiendo(t);
    assert.equal(reclamo.sePuedeMandar(), true);

    reclamo.seLee({ estado: "captura_pendiente" });
    assert.deepEqual(reclamo.lleva(), LLENO);
    assert.equal(reclamo.sePuedeMandar(), false);
    assert.equal(reclamo.porProp("role", "status").children, ESPERA);
    assert.equal(reclamo.boton("Enviar reclamo")?.["aria-describedby"], reclamo.porProp("role", "status").id, "el botón apagado dice por qué");
    await reclamo.mandar();
    assert.deepEqual(reclamo.pedidos.llamadas, [], "ni con Enter");

    reclamo.seLee({ estado: alTerminar, reclamo_hasta: FECHA_LEJANA });
    assert.deepEqual(reclamo.lleva(), LLENO);
    assert.doesNotMatch(reclamo.texto(), /Se está cobrando/);
    await reclamo.mandar();
    assert.deepEqual(reclamo.pedidos.llamadas, [["abrir_reclamo_orden", {
      p_orden_id: RECLAMO.orden_id, p_motivo: LLENO.motivo, p_descripcion: LLENO.descripcion, p_evidencia: ["c1/u1/asa.jpg"],
    }]]);
    assert.equal(reclamo.boton("Enviar reclamo"), undefined, "ya se mandó");
  });
}

test("mientras se cobra se puede seguir escribiendo", async (t) => {
  const reclamo = await escribiendo(t);
  reclamo.seLee({ estado: "captura_pendiente" });
  reclamo.escribir("textarea", "Llegó rota del asa y sin tapa.");
  assert.equal(reclamo.lleva().descripcion, "Llegó rota del asa y sin tapa.");
});

test("si se manda justo cuando empieza el cobro, dice que no salió, lo conserva y se puede repetir", async (t) => {
  let contestacion: Contestacion = { rechazo: "estado_no_permite" };
  const reclamo = await escribiendo(t, () => contestacion);
  await reclamo.mandar();
  for (const estado of ["captura_pendiente", "cobrada"] as const) {
    reclamo.seLee({ estado, reclamo_hasta: FECHA_LEJANA });
    assert.equal(reclamo.aviso(), NO_SALIO, estado);
    assert.deepEqual(reclamo.lleva(), LLENO, estado);
  }
  contestacion = GUARDADO;
  await reclamo.mandar();
  assert.equal(reclamo.pedidos.llamadas.length, 2);
  assert.equal(reclamo.aviso(), "");
});

test("al que ya va en camino cuando empieza el cobro no se le dice que espere", async (t) => {
  let contestar: (r: Contestacion) => void = () => {};
  const reclamo = await escribiendo(t, () => new Promise((listo) => { contestar = listo; }));
  await reclamo.mandar();
  reclamo.seLee({ estado: "captura_pendiente" });
  assert.equal(reclamo.sePuedeMandar(), false, "ya se está mandando");
  assert.doesNotMatch(reclamo.texto(), /Se está cobrando/);
  contestar({ rechazo: "estado_no_permite" });
  await asentar();
  assert.equal(reclamo.porProp("role", "status").children, ESPERA);
  assert.deepEqual(reclamo.lleva(), LLENO);
});

/** Las cajas que de verdad quedan en la tarjeta: la separacion entre ellas la pone la tarjeta, y una vacia abre un hueco. */
function cajas(nodo: unknown): string[] {
  if (Array.isArray(nodo)) return nodo.flatMap(cajas);
  if (typeof nodo !== "object" || nodo === null) return [];
  const { type, props } = nodo as { type: unknown; props?: { children?: unknown } };
  return typeof type === "string" ? [type] : cajas(props?.children);
}

test("mientras se cobra no se empieza un reclamo, ni queda un hueco donde iría", async (t) => {
  for (const rol of ["comprador", "vendedor"] as const) {
    const tarjeta = await abrirTarjeta(t, { rol, orden: { estado: "captura_pendiente" } });
    assert.deepEqual(tarjeta.botones(), [], rol);
    assert.deepEqual(cajas(tarjeta.elemento("section").children), ["div", "p", "div"], `${rol}: el título, el monto y lo que pasa`);
  }
});
