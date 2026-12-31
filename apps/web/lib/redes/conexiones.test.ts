import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";
import type { CanalDeMeta } from "./conexiones";

type Modulo = typeof import("./conexiones");
const cargar = (stubs: Record<string, object> = {}) => cargarReal<Modulo>("lib/redes/conexiones.ts", { stubs });
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
const antes = process.env[BANDERA];
const poner = (valor: string | undefined) => {
  if (valor === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = valor;
};
afterEach(() => poner(antes));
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
  const soltada = (conexion_at: string | null, cambios: Partial<CanalDeMeta> = {}) => canal({ conexion: "desconectada", conexion_at, seBorra: true, ...cambios });
  for (const [cuando, dia] of [
    // La limpieza corre de 3:00 a 3:55, hora de Puebla, y borra la que ya cumplió los 30 días.
    ["2026-12-24T18:00:00Z", "23 de enero de 2027"],
    ["2026-12-25T08:59:00Z", "23 de enero de 2027"],
    ["2026-12-25T10:00:00Z", "24 de enero de 2027"],
  ] as const) {
    assert.equal(conexionDe(soltada(cuando)).siguenHasta, dia, cuando);
  }
  // La que está en pausa se vacía y se queda, ya sin fecha: no se dice que sus conversaciones siguen.
  assert.equal(conexionDe(soltada(null, { estado: "pausado" })).siguenHasta, null);
  // Las del equipo no se borran solas, una conectada no se borra, y la base de antes no borra nada.
  const SOLTADA = "2026-12-24T18:00:00Z";
  for (const sinDia of [soltada(SOLTADA, { origen: "equipo" }), soltada(SOLTADA, { conexion: "reconectar" }), soltada(SOLTADA, { seBorra: false }), soltada(null, { seBorra: false })]) {
    assert.ok(!("siguenHasta" in conexionDe(sinDia)));
  }
});

test("su tienda puede quitar la que conectó ella, esté como esté, y dice cuál es; la del equipo no, ni la que está en pausa, ni con la base de antes", async () => {
  const { conexionDe } = await cargar();
  for (const cambios of [{}, { conexion: "conectando" }, { conexion: "reconectar" }, { conexion: "desconectada" }]) {
    const suya = conexionDe(canal({ ...cambios, seBorra: true }));
    assert.deepEqual([suya.seBorra, suya.paraQuitar], [true, "canal"], JSON.stringify(cambios));
    // En pausa la quita el equipo, también ya desconectada. Sus conversaciones se borran solas igual.
    const enPausa = conexionDe(canal({ ...cambios, seBorra: true, estado: "pausado" }));
    assert.deepEqual([enPausa.seBorra, "paraQuitar" in enPausa], [true, false], JSON.stringify(cambios));
    for (const no of [{ origen: "equipo", seBorra: true }, { origen: null as never, seBorra: true }, { seBorra: false }, {}]) {
      const otra = conexionDe(canal({ ...cambios, ...no }));
      assert.ok(!("seBorra" in otra) && !("paraQuitar" in otra), JSON.stringify({ ...cambios, ...no }));
    }
  }
});

test("antes de ofrecer quitarlas se pregunta si la base ya las borra: si no conoce la columna, no; otro fallo no se calla", async () => {
  const { leerLasSuyas } = await cargar();
  const falla = (status: number, code: string): Record<string, RespuestaFalsa> => ({ conversaciones_meta: { status, body: { code, message: "", details: null, hint: null } } });
  const leer = async (origen: string | null, errores?: Record<string, RespuestaFalsa>) => {
    const tablas = { canales_meta: [canal({ origen: "equipo", plataforma: "instagram" }) as unknown as Fila], canales_whatsapp: origen ? [numero({ origen })] : [] };
    const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: ANA }, tablas, errores });
    const suyas = (await leerLasSuyas(cliente as never, ANA)).map(({ plataforma, seBorra }) => [plataforma, seBorra]);
    return { suyas, preguntas: peticiones.filter(({ recurso }) => recurso === "conversaciones_meta").map(({ url }) => new URL(url).searchParams.get("select")) };
  };
  assert.deepEqual(await leer("vendedor"), { suyas: [["instagram", true], ["whatsapp", true]], preguntas: ["borrada_hasta"] });
  assert.deepEqual((await leer("vendedor", falla(400, "42703"))).suyas, [["instagram", false], ["whatsapp", false]]);
  await assert.rejects(leer("vendedor", falla(503, "PGRST000")), { code: "PGRST000" });
  // Sin ninguna que pueda quitar no hace falta preguntar.
  for (const origen of ["equipo", null]) assert.deepEqual((await leer(origen)).preguntas, []);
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
    [{ fuera_de_la_nube_desde: "2026-01-01T00:00:00Z", fuera_de_la_nube_hasta: "2026-01-02T00:00:00Z" }, "sin_meta", "+52 1 222 555 0101"],
  ] as const) {
    const { cliente } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_whatsapp: [numero(cambios)] } });
    const redes = conexionesDe(await leerCanales(cliente as never, ANA));
    assert.deepEqual(redes.map(({ red, estado: suyo, cuenta: suya }) => [red, suyo, suya]), [
      ["instagram", "no_conectado", null], ["messenger", "no_conectado", null], ["whatsapp", estado, cuenta],
    ]);
  }
});

test("un número desconectado también dice hasta qué día siguen sus conversaciones", async () => {
  const { conexionesDe, leerLasSuyas } = await cargar();
  const suelto = numero({ conexion: "desconectada", conexion_at: "2026-12-24T18:00:00Z" });
  const { cliente } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_whatsapp: [suelto] } });
  const whatsapp = conexionesDe(await leerLasSuyas(cliente as never, ANA)).find(({ red }) => red === "whatsapp");
  assert.equal(whatsapp?.siguenHasta, "23 de enero de 2027");
});

test("un número que salió de la nube de Meta se dice cuando Meta lo repite otro día, y solo si lo demás está bien", async () => {
  const { conexionDe } = await cargar();
  const PRIMERA = "2026-01-01T11:15:30.5+00:00";
  const hasta = (ultima: string | null) => ({ fuera_de_la_nube_desde: PRIMERA, fuera_de_la_nube_hasta: ultima });
  const dosDias = hasta("2026-01-02T11:15:02.1+00:00");
  for (const [caso, cambios, estado] of [
    ["lo dijo una vez, aunque sea hace mucho: ya pudo volver", hasta(PRIMERA), "conectado"],
    ["lo repitió el mismo día: puede estar cambiando de teléfono", hasta("2026-01-01T23:00:00+00:00"), "conectado"],
    ["lo repitió al otro día, aunque la revisión saliera un poco antes", dosDias, "sin_meta"],
    ["sigue ahí", { fuera_de_la_nube_desde: null, fuera_de_la_nube_hasta: null }, "conectado"],
    ["la base de antes no lo dice", {}, "conectado"],
    // Lo que se sabe de su llave manda, y ya dice qué hacer.
    ["sin un permiso", { ...dosDias, conexion: "falta_permiso" }, "falta_permiso"],
    ["se está conectando otra vez", { ...dosDias, conexion: "conectando" }, "conectando"],
    ["su llave ya no sirve", { ...dosDias, conexion: "reconectar" }, "reconectar"],
    ["ya lo soltó su tienda", { ...dosDias, conexion: "desconectada" }, "desconectado"],
    ["lo pausó el equipo", { ...dosDias, estado: "pausado" }, "en_pausa"],
  ] as const) {
    assert.equal(conexionDe(canal({ plataforma: "whatsapp", ...cambios })).estado, estado, caso);
  }
  // Su llave sirve: los permisos que dio son los mismos.
  assert.deepEqual(conexionDe(canal({ plataforma: "whatsapp", ...dosDias })).permisos, ["ver_cuenta", "mensajes"]);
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

/** Quien pregunta con su sesión, y lo que la base le contesta a si puede conectar. */
async function preguntando(bandera: string | undefined, contesta: () => RespuestaFalsa, canales: Fila[] = [], errores?: Record<string, RespuestaFalsa>) {
  poner(bandera);
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_meta: canales }, errores, rpc: { puedo_conectar_redes: contesta } });
  const { puedeConectar, veMisRedes } = await cargar({ "@sentry/nextjs": sentry });
  return {
    puede: () => puedeConectar(cliente as never), ve: () => veMisRedes(cliente as never, ANA),
    pedidas: () => peticiones.map(({ recurso }) => recurso).sort(), avisos: () => sentry.captureException.llamadas.map(([, contexto]) => contexto?.tags),
  };
}
const dice = (body: unknown) => (): RespuestaFalsa => ({ status: 200, body });
const NO_CONTESTA: ReadonlyArray<[string, () => RespuestaFalsa]> = [
  ["sin base", () => ({ status: 503, body: { code: "PGRST000", message: "", details: null, hint: null } })],
  ["sin esa función", () => ({ status: 404, body: { code: "PGRST202", message: "", details: null, hint: null } })],
  ["se cortó", () => { throw new TypeError("fetch failed"); }],
];

test("puede conectar quien dice la base, y nadie más; apagada ni se pregunta", async () => {
  for (const [contesta, puede] of [[true, true], [false, false], [null, false], ["true", false]] as const) {
    const ana = await preguntando("1", dice(contesta));
    assert.equal(await ana.puede(), puede, String(contesta));
    assert.deepEqual([ana.pedidas(), ana.avisos()], [["rpc/puedo_conectar_redes"], []]);
  }
  for (const bandera of [undefined, "0", "true"]) {
    const ana = await preguntando(bandera, dice(true));
    assert.deepEqual([await ana.puede(), ana.pedidas()], [false, []], String(bandera));
  }
});

test("si la base no contesta si puede conectar es que no, y el equipo se entera", async () => {
  for (const [caso, contesta] of NO_CONTESTA) {
    const ana = await preguntando("1", contesta);
    assert.deepEqual([await ana.puede(), ana.avisos()], [false, [{ action: "puedeConectar" }]], caso);
  }
});

test("la entrada a «Mis redes» la ve quien puede conectar y quien ya conectó alguna; lo que no se pudo leer la esconde y se reporta", async () => {
  const SUYA = canal() as unknown as Fila;
  const LAS_DOS_TABLAS = ["canales_meta", "canales_whatsapp"];
  for (const [caso, contesta, canales, ve] of [
    ["puede", dice(true), [], true], ["no puede", dice(false), [], false], ["no puede, pero ya tiene una", dice(false), [SUYA], true],
  ] as const) {
    const ana = await preguntando("1", contesta, [...canales]);
    assert.deepEqual([await ana.ve(), ana.avisos()], [ve, []], caso);
    assert.deepEqual(ana.pedidas(), [...(caso === "puede" ? [] : LAS_DOS_TABLAS), "rpc/puedo_conectar_redes"], caso);
  }
  const SIN_BASE = NO_CONTESTA[0]![1];
  const conUna = await preguntando("1", SIN_BASE, [SUYA]);
  assert.deepEqual([await conUna.ve(), conUna.avisos()], [true, [{ action: "puedeConectar" }]]);
  const sinNada = await preguntando("1", SIN_BASE, [SUYA], { canales_meta: SIN_BASE() });
  assert.deepEqual([await sinNada.ve(), sinNada.avisos()], [false, [{ action: "puedeConectar" }, { action: "veMisRedes" }]]);
});

test("se leen solo las de esa tienda, y un fallo no se ve como «sin conectar»", async () => {
  const { leerCanales } = await cargar();
  const marca = { fuera_de_la_nube_desde: "2026-12-20T09:20:00+00:00", fuera_de_la_nube_hasta: "2026-12-21T09:20:00+00:00" };
  const bien = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { canales_meta: [canal() as unknown as Fila], canales_whatsapp: [numero(marca)] } });
  // Del número, con los mismos nombres que las otras: por su cuenta de WhatsApp llegan los avisos, como por la página de un Messenger.
  const suNumero = canal({
    id: "numero", plataforma: "whatsapp", cuenta_id: "400000000000004", pagina_id: "600000000000006", nombre_mostrado: "+52 1 222 555 0101", conexion_at: null, ...marca,
  });
  assert.deepEqual(await leerCanales(bien.cliente as never, ANA), [canal(), suNumero]);
  assert.deepEqual(bien.peticiones.map(({ recurso, url }) => `${recurso} ${new URL(url).searchParams.get("negocio_id")}`).sort(), [`canales_meta eq.${ANA}`, `canales_whatsapp eq.${ANA}`]);

  for (const tabla of ["canales_meta", "canales_whatsapp"]) {
    const mal = crearSupabaseFalso({ usuario: { id: ANA }, errores: { [tabla]: { status: 503, body: { code: "PGRST000", message: "sin base", details: null, hint: null } } } });
    await assert.rejects(leerCanales(mal.cliente as never, ANA), { code: "PGRST000" });
  }
});
