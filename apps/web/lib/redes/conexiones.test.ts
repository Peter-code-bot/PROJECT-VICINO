import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";
import type { CanalDeMeta } from "./conexiones";

type Modulo = typeof import("./conexiones");
const cargar = () => cargarReal<Modulo>("lib/redes/conexiones.ts");
const ANA = "30000000-0000-4000-8000-000000000001";

const canal = (cambios: Partial<CanalDeMeta> = {}): CanalDeMeta => ({
  id: "canal", plataforma: "messenger", cuenta_id: "500000000000005", pagina_id: "500000000000005",
  nombre_mostrado: "Panadería Ana", estado: "activo", origen: "vendedor", conexion: "bien",
  ...cambios,
});

/** Una fila de canales_whatsapp, como la guarda la base. */
const numero = (cambios: Fila = {}): Fila => ({
  id: "numero", negocio_id: ANA, phone_number_id: "400000000000004", waba_id: "600000000000006", numero_mostrado: "+52 1 222 555 0101",
  estado: "activo", origen: "vendedor", conexion: "bien", conexion_at: null, convive_con_telefono: true,
  ...cambios,
});

test("cada estado de la base tiene el suyo en la pantalla, con los permisos que quedan", async () => {
  const { conexionDe } = await cargar();
  const LOS_DOS = ["ver_cuenta", "mensajes"];
  for (const [conexion, estado, permisos] of [
    ["conectando", "conectando", LOS_DOS],
    ["bien", "conectado", LOS_DOS],
    ["falta_permiso", "falta_permiso", ["ver_cuenta"]],
    ["mensajes_apagados", "mensajes_apagados", LOS_DOS],
    ["reconectar", "reconectar", []],
    ["desconectada", "desconectado", []],
  ] as const) {
    assert.deepEqual(conexionDe(canal({ conexion })), { red: "messenger", estado, cuenta: "Panadería Ana", permisos });
  }
});

test("la pausa del equipo se dice antes que lo demás, menos en una cuenta ya desconectada", async () => {
  const { conexionDe } = await cargar();
  for (const conexion of ["bien", "conectando", "reconectar", "falta_permiso"]) {
    assert.equal(conexionDe(canal({ estado: "pausado", conexion })).estado, "en_pausa");
  }
  assert.equal(conexionDe(canal({ estado: "pausado", conexion: "desconectada" })).estado, "desconectado");
});

test("una desconectada dice hasta qué día siguen sus conversaciones: nunca uno en que ya se hayan borrado", async () => {
  const { conexionDe } = await cargar();
  const soltada = (conexion_at: string | null, cambios: Partial<CanalDeMeta> = {}) => ({ ...canal({ conexion: "desconectada", ...cambios }), conexion_at });
  for (const [cuando, dia] of [
    // La limpieza corre de 3:00 a 3:55, hora de Puebla, y borra la que ya cumplió los 30 días.
    ["2026-12-24T18:00:00Z", "23 de enero de 2027"],
    ["2026-12-25T08:59:00Z", "23 de enero de 2027"],
    ["2026-12-25T10:00:00Z", "24 de enero de 2027"],
  ] as const) {
    assert.equal(conexionDe(soltada(cuando)).siguenHasta, dia, cuando);
  }
  // Las del equipo no se borran solas, y una conectada no se borra.
  for (const sinDia of [soltada(null), soltada("2026-12-24T18:00:00Z", { origen: "equipo" }), soltada("2026-12-24T18:00:00Z", { conexion: "reconectar" })]) {
    assert.ok(!("siguenHasta" in conexionDe(sinDia)));
  }
});

test("salen las tres redes: con su cuenta la que la tiene, y sin conectar las demás", async () => {
  const { conexionesDe } = await cargar();
  assert.deepEqual(conexionesDe([]).map(({ red, estado }) => [red, estado]), [["instagram", "no_conectado"], ["messenger", "no_conectado"], ["whatsapp", "no_conectado"]]);
  const redes = conexionesDe([canal({ nombre_mostrado: null, conexion: "conectando" }), canal({ plataforma: "instagram", nombre_mostrado: "@panaderia.ana" })]);
  assert.deepEqual(redes.map(({ red, estado, cuenta }) => [red, estado, cuenta]), [
    ["instagram", "conectado", "@panaderia.ana"], ["messenger", "conectando", null], ["whatsapp", "no_conectado", null],
  ]);
});

test("el número de WhatsApp sale en su red, con los mismos estados que las otras dos", async () => {
  const { conexionesDe, leerCanales } = await cargar();
  for (const [cambios, estado, cuenta] of [
    [{}, "conectado", "+52 1 222 555 0101"],
    // La base no guarda un nombre que no tenga forma de teléfono.
    [{ conexion: "conectando", numero_mostrado: null }, "conectando", null],
    [{ estado: "pausado" }, "en_pausa", "+52 1 222 555 0101"],
    [{ conexion: "desconectada" }, "desconectado", "+52 1 222 555 0101"],
    [{ origen: "equipo" }, "conectado", "+52 1 222 555 0101"],
  ] as const) {
    const { cliente } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_whatsapp: [numero(cambios)] } });
    const redes = conexionesDe(await leerCanales(cliente as never, ANA));
    assert.deepEqual(redes.map(({ red, estado: suyo, cuenta: suya }) => [red, suyo, suya]), [
      ["instagram", "no_conectado", null], ["messenger", "no_conectado", null], ["whatsapp", estado, cuenta],
    ]);
  }
});

test("un número desconectado también dice hasta qué día siguen sus conversaciones", async () => {
  const { conexionesDe, leerCanales } = await cargar();
  const suelto = numero({ conexion: "desconectada", conexion_at: "2026-12-24T18:00:00Z" });
  const { cliente } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_whatsapp: [suelto] } });
  const whatsapp = conexionesDe(await leerCanales(cliente as never, ANA)).find(({ red }) => red === "whatsapp");
  assert.equal(whatsapp?.siguenHasta, "23 de enero de 2027");
});

test("una cuenta que conectó el equipo, en una base sin esas columnas, sale conectada", async () => {
  const { conexionesDe } = await cargar();
  const NUEVAS = new Set(["origen", "conexion"]);
  const deAntes = Object.fromEntries(Object.entries(canal()).filter(([columna]) => !NUEVAS.has(columna)));
  assert.equal(conexionesDe([deAntes as unknown as CanalDeMeta])[1]!.estado, "conectado");
});

test("el código de un error es el de la base, y no el número de un corte por tiempo", async () => {
  const { codigoDeLaBase } = await cargar();
  assert.equal(codigoDeLaBase(Object.assign(new Error("sin base"), { code: "57P01" })), "57P01");
  for (const error of [new DOMException("se acabó la espera", "TimeoutError"), new TypeError("fetch failed"), { code: "" }, null, undefined]) {
    assert.equal(codigoDeLaBase(error), null);
  }
});

test("sigue entrando a «Mis redes» quien conectó alguna por su cuenta, aunque ya la haya soltado; con las del equipo no", async () => {
  const { conectoAlguna, esDelEquipo } = await cargar();
  const deAntes = { id: "canal", negocio_id: ANA, plataforma: "messenger" };
  for (const [caso, filas, numeros, si] of [
    ["ninguna", [], [], false],
    ["las del equipo", [canal({ origen: "equipo" })], [numero({ origen: "equipo" })], false],
    ["una de antes de que se supiera quién", [deAntes], [], false],
    ["una suya", [canal({ origen: "equipo", plataforma: "instagram" }), canal()], [], true],
    ["una suya, ya soltada", [canal({ conexion: "desconectada" })], [], true],
    ["su WhatsApp", [canal({ origen: "equipo" })], [numero()], true],
    ["su WhatsApp, ya soltado", [], [numero({ conexion: "desconectada" })], true],
  ] as const) {
    const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_meta: filas as unknown as Fila[], canales_whatsapp: [...numeros] } });
    assert.equal(await conectoAlguna(cliente as never, ANA), si, caso);
    assert.deepEqual(peticiones.map(({ url }) => new URL(url).searchParams.get("negocio_id")), [`eq.${ANA}`, `eq.${ANA}`]);
  }
  assert.deepEqual([{}, { origen: null }, { origen: "equipo" }, { origen: "vendedor" }].map(esDelEquipo), [true, true, true, false]);
});

test("en una base que todavía no tiene esa tabla nadie ha conectado nada; otro fallo no se calla", async () => {
  const { conectoAlguna } = await cargar();
  for (const tabla of ["canales_meta", "canales_whatsapp"]) {
    const falla = (status: number, code: string) =>
      crearSupabaseFalso({ usuario: { id: ANA }, errores: { [tabla]: { status, body: { code, message: "", details: null, hint: null } } } }).cliente as never;
    assert.equal(await conectoAlguna(falla(404, "PGRST205"), ANA), false);
    await assert.rejects(conectoAlguna(falla(503, "PGRST000"), ANA), { code: "PGRST000" });
  }
});

test("se leen solo las de esa tienda, y un fallo no se ve como «sin conectar»", async () => {
  const { leerCanales } = await cargar();
  const bien = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_meta: [canal() as unknown as Fila], canales_whatsapp: [numero()] } });
  // Del número, con los mismos nombres que las otras: por su cuenta de WhatsApp llegan los avisos, como por la página de un Messenger.
  const suNumero = canal({ id: "numero", plataforma: "whatsapp", cuenta_id: "400000000000004", pagina_id: "600000000000006", nombre_mostrado: "+52 1 222 555 0101", conexion_at: null });
  assert.deepEqual(await leerCanales(bien.cliente as never, ANA), [canal(), suNumero]);
  assert.deepEqual(bien.peticiones.map(({ recurso, url }) => `${recurso} ${new URL(url).searchParams.get("negocio_id")}`).sort(), [`canales_meta eq.${ANA}`, `canales_whatsapp eq.${ANA}`]);

  for (const tabla of ["canales_meta", "canales_whatsapp"]) {
    const mal = crearSupabaseFalso({ usuario: { id: ANA }, errores: { [tabla]: { status: 503, body: { code: "PGRST000", message: "sin base", details: null, hint: null } } } });
    await assert.rejects(leerCanales(mal.cliente as never, ANA), { code: "PGRST000" });
  }
});
