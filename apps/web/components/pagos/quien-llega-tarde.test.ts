/**
 * Las dos partes tocan a la vez: una cancela y la otra cobra, o reclama. A quien llega tarde la base la rechaza, y en
 * cuanto se vuelve a leer la orden se va el boton que toco. Lo que paso se queda dicho en la tarjeta, no unos
 * milisegundos, y se quita en cuanto deja de ser cierto o la persona hace otra cosa.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { TOPE_ACCION_MS } from "../../lib/auth/con-tope";
import type { EstadoOrden } from "../../lib/pagos/tipos";
import { abrirTarjeta, asentar, FECHA_LEJANA, RECLAMO, type Contestacion } from "../../lib/pruebas/tarjeta-de-pago";

type Tarjeta = Awaited<ReturnType<typeof abrirTarjeta>>;
type Rol = "comprador" | "vendedor";

const EN_SU_BOTON = { cancelar: "Esta acción ya no está disponible para este pago.", cobrar: "Este pago ya cambió. Espera a que se actualice." };

const cancelar = async (tarjeta: Tarjeta) => {
  await tarjeta.tocar("Cancelar pago");
  await tarjeta.tocar("Sí, cancelar");
};
const cobrar = async (tarjeta: Tarjeta) => {
  await tarjeta.tocar("Teclear código");
  tarjeta.escribir("input", "048213");
  await tarjeta.mandar();
};
const reclamar = async (tarjeta: Tarjeta) => {
  await tarjeta.tocar("Reportar un problema");
  (tarjeta.porProp("value", "danado").onChange as () => void)();
  tarjeta.escribir("textarea", "Llegó rota del asa.");
  await tarjeta.mandar();
};
const leer = (tarjeta: Tarjeta, estado: EstadoOrden) => tarjeta.seLee({ estado, reclamo_hasta: FECHA_LEJANA });

interface Dicho {
  /** Lo que dice el boton que toco, mientras no se vuelva a leer. */
  alMomento: string;
  /** Como se va leyendo la orden, mientras siga siendo cierto. */
  lecturas: EstadoOrden[];
  dice: string;
  /** Si despues cambia otra vez, ya no aplica. */
  luego?: EstadoOrden;
}

interface Caso extends Dicho {
  que: string;
  rol: Rol;
  /** Como estaba el pago al tocar el boton; si no se dice, con el monto apartado. */
  desde?: EstadoOrden;
  intentar: (tarjeta: Tarjeta) => Promise<void>;
  rechazo: string;
}

const CASOS: Caso[] = [
  {
    que: "quien compra cancela cuando ya le están cobrando", rol: "comprador", intentar: cancelar, rechazo: "estado_no_permite", alMomento: EN_SU_BOTON.cancelar,
    lecturas: ["captura_pendiente", "cobrada"], dice: "No se canceló: el cobro ya había empezado.", luego: "en_disputa",
  },
  {
    que: "quien compra cancela y el cobro falla", rol: "comprador", intentar: cancelar, rechazo: "estado_no_permite", alMomento: EN_SU_BOTON.cancelar,
    lecturas: ["captura_pendiente", "captura_fallida"], dice: "No se canceló: el cobro ya había empezado.", luego: "cancelada",
  },
  {
    que: "quien vende cancela cuando ya le reclamaron", rol: "vendedor", intentar: cancelar, rechazo: "estado_no_permite", alMomento: EN_SU_BOTON.cancelar,
    lecturas: ["en_disputa"], dice: "No se canceló: el pago está en revisión.", luego: "captura_pendiente",
  },
  {
    que: "quien vende teclea el código cuando ya le cancelaron", rol: "vendedor", intentar: cobrar, rechazo: "orden_no_autorizada", alMomento: EN_SU_BOTON.cobrar,
    lecturas: ["cancelada"], dice: "El pago se canceló: ya no se puede cobrar. No entregues el producto.",
  },
  {
    que: "quien vende teclea el código cuando ya le reclamaron", rol: "vendedor", intentar: cobrar, rechazo: "orden_no_autorizada", alMomento: EN_SU_BOTON.cobrar,
    lecturas: ["en_disputa"], dice: "El pago está en revisión: por ahora no se puede cobrar. No entregues hasta ver Cobrado.", luego: "captura_pendiente",
  },
  {
    que: "quien compra reclama cuando ya le cancelaron", rol: "comprador", intentar: reclamar, rechazo: "estado_no_permite", alMomento: "Tu reclamo no se envió: el pago estaba cambiando.",
    lecturas: ["cancelada"], dice: "Tu reclamo no se envió: el pago se canceló.",
  },
  {
    que: "quien compra reclama cuando su banco ya abrió una disputa", rol: "comprador", intentar: reclamar, rechazo: "estado_no_permite", alMomento: "Tu reclamo no se envió: el pago estaba cambiando.",
    lecturas: ["en_disputa"], dice: "Tu reclamo no se envió: el pago está en revisión.", luego: "captura_pendiente",
  },
  {
    que: "quien compra reclama un cobro que falló cuando ya se lo cancelaron", rol: "comprador", desde: "captura_fallida", intentar: reclamar, rechazo: "estado_no_permite",
    alMomento: "Tu reclamo no se envió: el pago estaba cambiando.", lecturas: ["cancelada"], dice: "Tu reclamo no se envió: el pago se canceló.",
  },
];

/** Desde que se toco el boton: lo que dice en cada lectura, y cuando se calla. */
function seQuedaDicho(tarjeta: Tarjeta, { alMomento, lecturas, dice, luego }: Dicho): void {
  assert.equal(tarjeta.aviso(), alMomento, "todavía no se sabe qué pasó");
  // Una lectura que venia en camino la trae como estaba: no dice nada nuevo.
  tarjeta.seLee();
  assert.equal(tarjeta.aviso(), alMomento);
  for (const estado of lecturas) {
    leer(tarjeta, estado);
    assert.equal(tarjeta.aviso(), dice, estado);
    tarjeta.seLee();
    assert.equal(tarjeta.aviso(), dice, `${estado}, leída otra vez`);
  }
  if (!luego) return;
  leer(tarjeta, luego);
  assert.equal(tarjeta.aviso(), "", `en ${luego} ya no aplica`);
  leer(tarjeta, lecturas.at(-1)!);
  assert.equal(tarjeta.aviso(), "", "y no vuelve");
}

for (const { que, rol, desde = "autorizada", intentar, rechazo, ...dicho } of CASOS) {
  test(`${que}: lo que pasó se queda dicho mientras sea cierto`, async (t) => {
    const tarjeta = await abrirTarjeta(t, { rol, orden: { estado: desde }, contesta: () => ({ rechazo }) });
    await intentar(tarjeta);
    seQuedaDicho(tarjeta, dicho);
  });
}

test("si la orden se vuelve a leer antes de que contesten, también se dice", async (t) => {
  let contestar: (r: Contestacion) => void = () => {};
  const tarjeta = await abrirTarjeta(t, { rol: "vendedor", contesta: () => new Promise((listo) => { contestar = listo; }) });
  await cobrar(tarjeta);
  leer(tarjeta, "cancelada");
  assert.equal(tarjeta.aviso(), "");
  contestar({ rechazo: "orden_no_autorizada" });
  await asentar();
  assert.equal(tarjeta.aviso(), "El pago se canceló: ya no se puede cobrar. No entregues el producto.");
});

/** La orden pasa por esos estados: el aviso no sale en ninguno. */
function seCalla(tarjeta: Tarjeta, estados: EstadoOrden[], por: string): void {
  for (const estado of estados) {
    leer(tarjeta, estado);
    assert.equal(tarjeta.aviso(), "", `${por}: ${estado}`);
  }
}

async function nadaQueDecir(t: TestContext, rol: Rol, intentar: Caso["intentar"], rechazo: string, estados: EstadoOrden[]) {
  const tarjeta = await abrirTarjeta(t, { rol, contesta: () => ({ rechazo }) });
  await intentar(tarjeta);
  seCalla(tarjeta, estados, rechazo);
}

test("no cuenta algo que no fue: lo que pase después no es de ese intento", async (t) => {
  // Lo cobro desde otro telefono. Que dias despues se cancele no fue por lo que se rechazo.
  await nadaQueDecir(t, "vendedor", cobrar, "orden_no_autorizada", ["captura_pendiente", "captura_fallida", "cancelada"]);
  // Un codigo equivocado no es llegar tarde.
  await nadaQueDecir(t, "vendedor", cobrar, "codigo_incorrecto", ["cancelada"]);
  // Queria cancelar, y quedo cancelado o vencido.
  await nadaQueDecir(t, "comprador", cancelar, "estado_no_permite", ["cancelada"]);
  await nadaQueDecir(t, "comprador", cancelar, "estado_no_permite", ["expirada"]);
});

test("se quita cuando la persona hace otra cosa en esa tarjeta", async (t) => {
  const tarjeta = await abrirTarjeta(t, { rol: "vendedor", contesta: (nombre) => (nombre === "responder_reclamo_orden" ? { datos: null } : { rechazo: "estado_no_permite" }) });
  await cancelar(tarjeta);
  tarjeta.seLee({ estado: "en_disputa" }, RECLAMO);
  assert.equal(tarjeta.aviso(), "No se canceló: el pago está en revisión.");
  tarjeta.escribir("textarea", "Se empacó con cuidado.");
  await tarjeta.mandar();
  assert.deepEqual(tarjeta.pedidos.llamadas.at(-1)?.[0], "responder_reclamo_orden");
  assert.equal(tarjeta.aviso(), "");
});

/** Contestaciones que no dicen que el pago ya hubiera cambiado, y lo que se lee en el boton. */
const SIN_SABER = [
  ["no le contestan", () => new Promise<never>(() => {}), "No sabemos si se completó. Si en un momento no ves el cambio, inténtalo de nuevo."],
  ["se corta", () => ({ seCorta: true }) as const, "Se cortó la conexión y no sabemos si se completó. Revisa tu internet y, si no ves el cambio, inténtalo de nuevo."],
  ["falla", () => ({ rechazo: "error_interno" }), "No se pudo completar. Intenta de nuevo."],
] as const;

for (const [como, contesta, alMomento] of SIN_SABER) {
  const sinSaber = async (t: TestContext, rol: Rol, intentar: Caso["intentar"]): Promise<Tarjeta> => {
    const tarjeta = await abrirTarjeta(t, { rol, contesta });
    await intentar(tarjeta);
    t.mock.timers.tick(TOPE_ACCION_MS);
    await asentar();
    assert.equal(tarjeta.aviso(), alMomento);
    return tarjeta;
  };

  test(`cancela y ${como}: si luego no se lee cancelado, no se canceló, y no se afirma cuándo empezó el cobro`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const dice = "El pago no se canceló.";
    seQuedaDicho(await sinSaber(t, "comprador", cancelar), { alMomento, lecturas: ["captura_pendiente", "cobrada"], dice, luego: "en_disputa" });
    seQuedaDicho(await sinSaber(t, "comprador", cancelar), { alMomento, lecturas: ["captura_pendiente", "captura_fallida"], dice, luego: "cancelada" });
    seQuedaDicho(await sinSaber(t, "vendedor", cancelar), { alMomento, lecturas: ["en_disputa"], dice: "No se canceló: el pago está en revisión.", luego: "captura_pendiente" });
    // Si se hizo, o vencio: quedo como queria.
    seCalla(await sinSaber(t, "comprador", cancelar), ["cancelada"], como);
    seCalla(await sinSaber(t, "comprador", cancelar), ["expirada"], como);
  });

  test(`cobra o reclama y ${como}: de eso no se afirma nada`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const estado of ["cancelada", "en_disputa"] as const) {
      seCalla(await sinSaber(t, "vendedor", cobrar), [estado], como);
      seCalla(await sinSaber(t, "comprador", reclamar), [estado], como);
    }
  });
}

test("si después pide su código ya no quiere cancelar: cuando le cobran no se le avisa de nada", async (t) => {
  const codigo = { codigo: "048213", vence_at: FECHA_LEJANA, revelaciones_restantes: 9 };
  const tarjeta = await abrirTarjeta(t, { rol: "comprador", contesta: (nombre) => (nombre === "revelar_codigo_entrega" ? { datos: codigo } : { seCorta: true }) });
  await cancelar(tarjeta);
  await tarjeta.tocar("Ya estoy con el vendedor");
  assert.match(tarjeta.texto(), /048213/);
  seCalla(tarjeta, ["captura_pendiente", "cobrada"], "con su código");
});
