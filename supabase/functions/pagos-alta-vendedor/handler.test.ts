// Pruebas de pagos-alta-vendedor con proveedor y RPC falsos. Usan node:test,
// asi corren con `deno test` y con `pnpm exec tsx --test`.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  depsDePrueba,
  leer,
  peticion,
  UUID_CUENTA_FILA,
  UUID_TERCERO,
  UUID_VENDEDOR,
} from "../_shared/pagos/dobles.ts";
import { crearManejadorAlta } from "./handler.ts";

function datosCuenta(o: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: UUID_CUENTA_FILA, habilitado_piloto: true, estado: "pendiente", puede_cobrar: false, proveedor: "falso",
    cuenta_externa_id: null, vinculaciones: 0, ...o };
}

/** Base con una fila de cuenta en memoria que siguen las RPC de servicio. */
function escenario(fila: Record<string, unknown> | null) {
  let actual = fila ? datosCuenta(fila) : null;
  const deps = depsDePrueba({
    usuarios: { [UUID_VENDEDOR]: {} },
    servicio: {
      pagos_datos_cuenta: () => (actual ? { ...actual } : null),
      pagos_registrar_cuenta: (a) => {
        assert.ok(actual);
        actual = { ...actual, cuenta_externa_id: a.p_cuenta_externa_id as string };
        return null;
      },
      pagos_actualizar_cuenta: (a) => {
        assert.ok(actual);
        if (actual.estado !== "suspendida" && actual.estado !== "desconectada") actual = { ...actual, estado: a.p_estado as string };
        actual = { ...actual, puede_cobrar: a.p_puede_cobrar as boolean };
        return true;
      },
    },
  });
  return { deps, fila: () => actual };
}

test("alta: apagado -> 503 pagos_apagados", async () => {
  const { deps } = escenario({});
  deps.config.habilitado = false;
  const r = await leer(await crearManejadorAlta(deps)(peticion({ accion: "iniciar" }, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(r, { status: 503, cuerpo: { ok: false, error: "pagos_apagados" } });
  assert.equal(deps.servicio.llamadas.length, 0);
  assert.equal(deps.proveedor.llamadas.length, 0);
});

test("alta: sin sesion -> 401 sesion_invalida", async () => {
  const { deps } = escenario({});
  const manejar = crearManejadorAlta(deps);
  assert.deepEqual(await leer(await manejar(peticion({ accion: "iniciar" }))),
    { status: 401, cuerpo: { ok: false, error: "sesion_invalida" } });
  assert.equal((await manejar(peticion({ accion: "iniciar" }, { usuario: UUID_TERCERO }))).status, 401);
  assert.equal(deps.servicio.llamadas.length, 0);
});

test("alta: sin piloto -> 409 vendedor_no_habilitado", async () => {
  for (const fila of [null, { habilitado_piloto: false }]) {
    const { deps } = escenario(fila);
    const r = await leer(await crearManejadorAlta(deps)(peticion({ accion: "iniciar" }, { usuario: UUID_VENDEDOR })));
    assert.deepEqual(r, { status: 409, cuerpo: { ok: false, error: "vendedor_no_habilitado" } });
    assert.equal(deps.proveedor.llamadas.length, 0);
  }
});

test("alta: iniciar sin cuenta crea una, la registra y da el enlace", async () => {
  const { deps, fila } = escenario({ vinculaciones: 2 });
  const r = await leer(await crearManejadorAlta(deps)(peticion({ accion: "iniciar" }, { usuario: UUID_VENDEDOR })));
  assert.equal(r.status, 200);
  const creaciones = deps.proveedor.llamadas.filter((l) => l.metodo === "crearCuentaVendedor");
  assert.equal(creaciones.length, 1);
  assert.equal(creaciones[0]?.clave, `cuenta-${UUID_CUENTA_FILA}-2`);
  const registro = deps.servicio.llamadas.find((l) => l.funcion === "pagos_registrar_cuenta");
  assert.deepEqual(registro?.args, { p_user_id: UUID_VENDEDOR, p_proveedor: "falso", p_cuenta_externa_id: fila()?.cuenta_externa_id });
  const url = new URL(r.cuerpo.datos.url);
  assert.equal(url.searchParams.get("volver"), "https://vicino.test/vender/pagos?volver=1");
  assert.equal(url.searchParams.get("reintentar"), "https://vicino.test/vender/pagos?reintentar=1");
});

test("alta: iniciar con cuenta no crea otra", async () => {
  const { deps } = escenario({ cuenta_externa_id: "acct_falso_9" });
  const r = await leer(await crearManejadorAlta(deps)(peticion({ accion: "iniciar" }, { usuario: UUID_VENDEDOR })));
  assert.equal(r.status, 200);
  assert.equal(deps.proveedor.llamadas.some((l) => l.metodo === "crearCuentaVendedor"), false);
  assert.equal(deps.servicio.nombres().includes("pagos_registrar_cuenta"), false);
  assert.match(r.cuerpo.datos.url, /\/alta\/acct_falso_9\?/);
});

test("alta: estado lee al proveedor y actualiza; ignora un cuentaId del cuerpo", async () => {
  const { deps } = escenario({ cuenta_externa_id: "acct_falso_9" });
  deps.proveedor.fijarCuenta("acct_falso_9", { estado: "activa", puedeCobrar: true });
  deps.proveedor.fijarCuenta("acct_ajena", { estado: "restringida", puedeCobrar: false });
  const r = await leer(await crearManejadorAlta(deps)(
    peticion({ accion: "estado", cuentaId: "acct_ajena" }, { usuario: UUID_VENDEDOR }),
  ));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { estado: "activa", puedeCobrar: true, habilitado: true } } });
  const act = deps.servicio.llamadas.find((l) => l.funcion === "pagos_actualizar_cuenta");
  assert.deepEqual(act?.args, { p_proveedor: "falso", p_cuenta_externa_id: "acct_falso_9", p_estado: "activa", p_puede_cobrar: true });

  // Suspendida en la base: el proveedor no la levanta.
  const s = escenario({ cuenta_externa_id: "acct_falso_9", estado: "suspendida" });
  s.deps.proveedor.fijarCuenta("acct_falso_9", { estado: "activa", puedeCobrar: true });
  const r2 = await leer(await crearManejadorAlta(s.deps)(peticion({ accion: "estado" }, { usuario: UUID_VENDEDOR })));
  assert.equal(r2.cuerpo.datos.estado, "suspendida");

  // Sin fila: no es error, el vendedor no esta en el piloto.
  const n = escenario(null);
  const r3 = await leer(await crearManejadorAlta(n.deps)(peticion({ accion: "estado" }, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(r3.cuerpo.datos, { estado: null, puedeCobrar: false, habilitado: false });

  // Recien agregado al piloto: no ha empezado. A medias en el proveedor: le falta terminar.
  const consultar = async (fila: Record<string, unknown>) => (await leer(await crearManejadorAlta(escenario(fila).deps)(
    peticion({ accion: "estado" }, { usuario: UUID_VENDEDOR }),
  ))).cuerpo.datos.estado;
  assert.equal(await consultar({}), null);
  assert.equal(await consultar({ estado: "suspendida" }), "suspendida");
  const m = escenario({ cuenta_externa_id: "acct_falso_9" });
  m.deps.proveedor.fijarCuenta("acct_falso_9", { estado: "pendiente", puedeCobrar: false });
  const r4 = await leer(await crearManejadorAlta(m.deps)(peticion({ accion: "estado" }, { usuario: UUID_VENDEDOR })));
  assert.equal(r4.cuerpo.datos.estado, "pendiente");

  // Accion desconocida o cuerpo que no es objeto.
  const manejar = crearManejadorAlta(deps);
  assert.equal((await manejar(peticion({ accion: "borrar" }, { usuario: UUID_VENDEDOR }))).status, 400);
  assert.equal((await manejar(peticion(null, { usuario: UUID_VENDEDOR, crudo: "[]" }))).status, 400);
});

test("alta: a quien detuvo la pausa de todos se le dice, y de otro motivo no se le dice nada", async () => {
  /** Lo que se le contesta de su cuenta, y de quien se pregunto por la pausa. */
  const consultar = async (fila: Record<string, unknown>, enPausaGeneral: () => Promise<boolean>) => {
    const preguntas: string[] = [];
    const { deps } = escenario(fila);
    deps.proveedor.fijarCuenta("acct_falso_9", { estado: "activa", puedeCobrar: true });
    deps.enPausaGeneral = (vendedorId) => { preguntas.push(vendedorId); return enPausaGeneral(); };
    const { status, cuerpo } = await leer(await crearManejadorAlta(deps)(peticion({ accion: "estado" }, { usuario: UUID_VENDEDOR })));
    assert.equal(status, 200);
    return [cuerpo.datos, preguntas];
  };
  // La pausa detiene tambien a quien todavia no tiene cuenta en el proveedor.
  for (const cuenta_externa_id of ["acct_falso_9", null]) {
    const detenida = { estado: "suspendida", cuenta_externa_id };
    const contesta = { estado: "suspendida", puedeCobrar: cuenta_externa_id !== null, habilitado: true };
    assert.deepEqual(await consultar(detenida, async () => true), [{ ...contesta, pausaGeneral: true }, [UUID_VENDEDOR]]);
    assert.deepEqual(await consultar(detenida, async () => false), [contesta, [UUID_VENDEDOR]]);
    // Si no se pudo averiguar, se contesta igual.
    assert.deepEqual(await consultar(detenida, async () => { throw new Error("sin base"); }), [contesta, [UUID_VENDEDOR]]);
  }
  // Solo se pregunta si esta detenida.
  assert.deepEqual(await consultar({ cuenta_externa_id: "acct_falso_9" }, async () => true), [{ estado: "activa", puedeCobrar: true, habilitado: true }, []]);
  assert.deepEqual(await consultar({}, async () => true), [{ estado: null, puedeCobrar: false, habilitado: true }, []]);
});
