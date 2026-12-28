import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { inspect } from "node:util";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import {
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_RESPUESTA_INESPERADA,
  CODIGO_SIN_CONFIGURAR,
} from "../whatsapp/presentacion";
import type { RedConLlave } from "./cofre";

type Modulo = typeof import("./llave-de-canal");
type Cofre = typeof import("./cofre");

const TIENDA = randomUUID();
const OTRA_TIENDA = randomUUID();
const CUENTA = randomUUID();
const FILA = randomUUID();
/** De mentira y hechos al correr la prueba. */
const LLAVE = `EAAfalsa${randomBytes(24).toString("hex")}`;
const SECRETO_DE_META = randomBytes(16).toString("hex");
const SECRETO_DE_WHATSAPP = randomBytes(16).toString("hex");

const COMPLETO = {
  REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64"),
  REDES_LLAVE_MAESTRA_2: undefined,
  REDES_LLAVE_MAESTRA_ACTIVA: "1",
  META_APP_SECRET: SECRETO_DE_META,
  WHATSAPP_APP_SECRET: SECRETO_DE_WHATSAPP,
  META_GRAPH_VERSION: "v29.0",
  WHATSAPP_GRAPH_VERSION: "v28.0",
  META_ACCESS_TOKEN: undefined,
  WHATSAPP_ACCESS_TOKEN: undefined,
};
type Entorno = Partial<Record<keyof typeof COMPLETO, string | undefined>>;
type Respuesta = { data: unknown; error: null } | { data: null; error: { code: string; message: string } };

function ponerEntorno(env: Entorno): void {
  for (const [variable, valor] of Object.entries({ ...COMPLETO, ...env })) {
    if (valor === undefined) delete process.env[variable];
    else process.env[variable] = valor;
  }
}

interface Opciones {
  red?: RedConLlave;
  /** Donde se cifro, si no es donde esta guardada. */
  cifradaPara?: { fila?: string; tienda?: string; red?: RedConLlave };
  env?: Entorno;
  leer?: Respuesta;
  anotar?: Respuesta;
  recifrar?: Respuesta;
  nube?: Respuesta;
  sinCredencial?: boolean;
}

/** La base guarda una llave y, como la de verdad, solo se la da a su cuenta, su tienda y su red. */
async function cargar({ red = "instagram", cifradaPara, env = {}, leer, anotar, recifrar, nube, sinCredencial }: Opciones = {}) {
  ponerEntorno({});
  const cofre = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const guardada = {
    llave_id: FILA,
    llave_cifrada: cofre.cifrarLlave(new cofre.Llave(LLAVE), { fila: FILA, tienda: TIENDA, red, ...cifradaPara }),
    vence_at: null,
  };
  ponerEntorno(env);

  const rpc: Array<[string, Record<string, unknown>]> = [];
  const visto = { credenciales: 0 };
  const sentry = sentryEspia();
  const modulo = await cargarReal<Modulo>("lib/redes/llave-de-canal.ts", {
    stubs: {
      "@/lib/supabase/admin": {
        createAdminClient: () => {
          visto.credenciales++;
          if (sinCredencial) throw new Error("Falta la credencial de servicio.");
          return {
            rpc: async (nombre: string, args: Record<string, unknown>) => {
              rpc.push([nombre, args]);
              if (nombre === "anotar_conexion_de_red") return anotar ?? { data: true, error: null };
              if (nombre === "recifrar_llave_de_red") return recifrar ?? { data: true, error: null };
              if (nombre === "anotar_numero_en_la_nube") return nube ?? { data: true, error: null };
              if (nombre === "llaves_de_red_por_revisar") {
                const { llave_id, llave_cifrada } = guardada;
                return leer ?? { data: [{ llave_id, red, canal_id: CUENTA, negocio_id: TIENDA, llave_cifrada }], error: null };
              }
              const suya = args.p_red === red && args.p_canal_id === CUENTA && args.p_negocio_id === TIENDA;
              return leer ?? { data: suya ? guardada : null, error: null };
            },
          };
        },
      },
      "@sentry/nextjs": sentry,
    },
  });
  const pedir = (cuenta: { origen?: string | null } = { origen: "vendedor" }, tienda = TIENDA, de: RedConLlave = red) =>
    modulo.llaveDeCanal({ id: CUENTA, ...cuenta }, de, tienda);
  const avisos = () => [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas];
  return { pedir, porRevisar: modulo.llavesPorRevisar, abrir: cofre.abrirLlave, cifrada: guardada.llave_cifrada, rpc, visto, avisos };
}

/** Ni entera ni en trozos. */
function sinRastroDeLaLlave(...cosas: unknown[]): void {
  const impreso = cosas.map((cosa) => `${inspect(cosa, { depth: 10, showHidden: true })} ${JSON.stringify(cosa)} ${String(cosa)}`).join(" ");
  for (let i = 0; i + 10 <= LLAVE.length; i++) assert.ok(!impreso.includes(LLAVE.slice(i, i + 10)));
}

test("una cuenta del equipo se contesta con el token de VICINO: no se pide ninguna llave", async () => {
  // Sin origen: la base de antes de 20261228000000, donde todas las cuentas eran del equipo.
  for (const cuenta of [{ origen: "equipo" }, { origen: null }, {}]) {
    const f = await cargar();
    assert.deepEqual(await f.pedir(cuenta), { ok: true, cliente: null });
    assert.deepEqual([f.rpc, f.visto.credenciales, f.avisos()], [[], 0, []]);
  }
});

test("la de un vendedor se pide para su cuenta, su tienda y su red, y sale lista para hablar con Meta", async () => {
  for (const [red, version, secreto] of [
    ["instagram", "v29.0", SECRETO_DE_META],
    ["messenger", "v29.0", SECRETO_DE_META],
    ["whatsapp", "v28.0", SECRETO_DE_WHATSAPP],
  ] as const) {
    const f = await cargar({ red });
    const r = await f.pedir();
    assert.ok(r.ok && r.cliente, red);
    assert.deepEqual(f.rpc, [["leer_llave_de_red", { p_red: red, p_canal_id: CUENTA, p_negocio_id: TIENDA }]]);
    assert.equal(r.cliente.token.revelar(), LLAVE);
    assert.deepEqual([r.cliente.version, r.cliente.baseUrl], [version, "https://graph.facebook.com"]);
    assert.equal(r.cliente.tienda.prueba(r.cliente.token), createHmac("sha256", secreto).update(LLAVE).digest("hex"));
    assert.deepEqual(f.avisos(), []);
    sinRastroDeLaLlave(r);
  }
});

test("un origen que no se conoce tambien pide su llave: el token de VICINO es solo para las del equipo", async () => {
  const f = await cargar({ leer: { data: null, error: null } });
  assert.deepEqual(await f.pedir({ origen: "otro" }), { ok: false, codigo: CODIGO_HAY_QUE_RECONECTAR });
  assert.equal(f.rpc.length, 1);
});

test("con otra tienda u otra red no hay llave, y sin llave se pide volver a conectar", async () => {
  const f = await cargar();
  for (const [tienda, red] of [[OTRA_TIENDA, "instagram"], [TIENDA, "messenger"], [TIENDA, "whatsapp"]] as const)
    assert.deepEqual(await f.pedir({ origen: "vendedor" }, tienda, red), { ok: false, codigo: CODIGO_HAY_QUE_RECONECTAR });
  assert.deepEqual(f.avisos(), [], "lo arregla el vendedor, no el equipo");
});

test("si la base falla se puede intentar otra vez, y se avisa", async () => {
  const caida = { code: "57P01", message: "caida" };
  const f = await cargar({ leer: { data: null, error: caida } });
  assert.deepEqual(await f.pedir(), { ok: false, codigo: null });
  assert.deepEqual(f.avisos(), [[caida, { tags: { action: "llaveDeCanal", red: "instagram", paso: "leer" }, extra: { cuenta: CUENTA } }]]);
});

test("si lo que falla es nuestro no se le pide a nadie que vuelva a conectar, y la llave se queda como esta", async () => {
  const casos: Array<[string, Opciones, number]> = [
    ["sin App Secret", { env: { META_APP_SECRET: undefined, WHATSAPP_APP_SECRET: undefined } }, CODIGO_SIN_CONFIGURAR],
    ["sin clave maestra", { env: { REDES_LLAVE_MAESTRA_1: undefined } }, CODIGO_SIN_CONFIGURAR],
    ["clave maestra mal pegada", { env: { REDES_LLAVE_MAESTRA_1: "corta" } }, CODIGO_SIN_CONFIGURAR],
    ["sin la credencial de servicio", { sinCredencial: true }, CODIGO_RESPUESTA_INESPERADA],
    ["con otra clave maestra", { env: { REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64") } }, CODIGO_RESPUESTA_INESPERADA],
    ["cifrada para otra tienda", { cifradaPara: { tienda: OTRA_TIENDA } }, CODIGO_RESPUESTA_INESPERADA],
    ["cifrada para otra red", { cifradaPara: { red: "messenger" } }, CODIGO_RESPUESTA_INESPERADA],
    ["cifrada para otra fila", { cifradaPara: { fila: randomUUID() } }, CODIGO_RESPUESTA_INESPERADA],
    ["una forma que no se espera", { leer: { data: { llave_id: FILA, llave: LLAVE }, error: null } }, CODIGO_RESPUESTA_INESPERADA],
  ];
  for (const [nombre, opciones, codigo] of casos) {
    const f = await cargar(opciones);
    assert.deepEqual(await f.pedir(), { ok: false, codigo }, nombre);
    assert.equal(f.avisos().length, 1, nombre);
    assert.ok(!f.rpc.some(([funcion]) => funcion === "anotar_conexion_de_red"), nombre);
    sinRastroDeLaLlave(f.avisos());
  }
});

test("si Meta la da por mala se anota en esa llave; si ya no era la de la cuenta, la nueva no se toca", async () => {
  for (const [anotar, codigo, avisos] of [
    [{ data: true, error: null }, CODIGO_HAY_QUE_RECONECTAR, 0],
    [{ data: false, error: null }, CODIGO_LLAVE_EN_DUDA, 0],
    [{ data: null, error: { code: "57P01", message: "caida" } }, CODIGO_LLAVE_EN_DUDA, 1],
  ] as const) {
    const f = await cargar({ anotar });
    const r = await f.pedir();
    assert.ok(r.ok && r.cliente);
    assert.equal(await r.cliente.tienda.rechazada(), codigo);
    assert.deepEqual(f.rpc.slice(1), [["anotar_conexion_de_red", { p_llave_id: FILA, p_conexion: "reconectar" }]]);
    assert.equal(f.avisos().length, avisos);
  }
});

const CLAVE_2 = { REDES_LLAVE_MAESTRA_2: randomBytes(32).toString("base64"), REDES_LLAVE_MAESTRA_ACTIVA: "2" };

test("las que toca revisar salen con su cuenta y su tienda, listas para abrir, y sin su texto cifrado", async () => {
  for (const red of ["instagram", "messenger", "whatsapp"] as const) {
    const f = await cargar({ red });
    const todas = await f.porRevisar(7);
    assert.deepEqual(f.rpc, [["llaves_de_red_por_revisar", { p_limite: 7 }]]);
    const [llave] = todas;
    assert.deepEqual([todas.length, llave!.red, llave!.cuenta, llave!.tienda, llave!.conLaAnterior()], [1, red, CUENTA, TIENDA, false]);
    assert.ok(![inspect(todas, { depth: 10, showHidden: true }), JSON.stringify(todas)].some((texto) => texto.includes(f.cifrada)));

    const { cliente, anotar } = llave!.abrir();
    assert.equal(cliente.token.revelar(), LLAVE);
    assert.equal(await anotar("falta_permiso"), true);
    assert.equal(await cliente.tienda.rechazada(), CODIGO_HAY_QUE_RECONECTAR);
    assert.deepEqual(f.rpc.slice(1), [
      ["anotar_conexion_de_red", { p_llave_id: FILA, p_conexion: "falta_permiso" }],
      ["anotar_conexion_de_red", { p_llave_id: FILA, p_conexion: "reconectar" }],
    ]);
    sinRastroDeLaLlave(todas, cliente);
  }
});

test("la que sigue con la clave maestra anterior se cifra con la vigente: es la misma llave, y solo si nadie la cambio", async () => {
  for (const [recifrar, quedo] of [[{ data: true, error: null }, true], [{ data: false, error: null }, false]] as const) {
    const f = await cargar({ env: CLAVE_2, recifrar });
    const [llave] = await f.porRevisar(200);
    assert.equal(llave!.conLaAnterior(), true);
    assert.equal(await llave!.recifrar(), quedo);
    const [, [funcion, { p_nueva: nueva, ...lo }]] = f.rpc as [unknown, [string, Record<string, unknown>]];
    assert.deepEqual([funcion, lo], ["recifrar_llave_de_red", { p_llave_id: FILA, p_anterior: f.cifrada }]);
    assert.match(String(nueva), /^v1\.2\./);
    assert.equal(f.abrir(String(nueva), { fila: FILA, tienda: TIENDA, red: "instagram" }).revelar(), LLAVE);
  }
  const caida = { code: "57P01", message: "caida" };
  const [llave] = await (await cargar({ env: CLAVE_2, recifrar: { data: null, error: caida } })).porRevisar(200);
  await assert.rejects(llave!.recifrar(), caida);
  const sinLaSuya = await cargar({ env: { ...CLAVE_2, REDES_LLAVE_MAESTRA_1: undefined } });
  const [cerrada] = await sinLaSuya.porRevisar(200);
  await assert.rejects(cerrada!.recifrar(), { name: "LlaveQueNoAbre" });
  assert.equal(sinLaSuya.rpc.length, 1, "no se escribe nada");
  assert.throws(() => cerrada!.abrir(), { name: "LlaveQueNoAbre" });
});

test("si la lista no se puede leer se dice: no es que no haya ninguna", async () => {
  const caida = { code: "57P01", message: "caida" };
  await assert.rejects((await cargar({ leer: { data: null, error: caida } })).porRevisar(200), caida);
  for (const data of [null, {}, [{ llave_id: FILA, llave: LLAVE }], [{ llave_id: FILA, red: "otra", canal_id: CUENTA, negocio_id: TIENDA, llave_cifrada: LLAVE }]]) {
    const error = await (await cargar({ leer: { data, error: null } })).porRevisar(200).then(() => assert.fail("no falla"), (fallo: unknown) => fallo);
    assert.match(String(error), /forma inesperada/);
    sinRastroDeLaLlave(error);
  }
  assert.deepEqual(await (await cargar({ leer: { data: [], error: null } })).porRevisar(200), []);
});

test("si Meta todavia tiene el numero se anota en esa llave; sin esa funcion en la base no pasa nada, y otro fallo lo ve el equipo", async () => {
  const falla = (code: string) => ({ data: null, error: { code, message: "caida" } });
  for (const [nube, avisos] of [[{ data: true, error: null }, 0], [{ data: false, error: null }, 0], [falla("PGRST202"), 0], [falla("57P01"), 1]] as const) {
    for (const sigue of [false, true]) {
      const f = await cargar({ red: "whatsapp", nube });
      const r = await f.pedir();
      assert.ok(r.ok && r.cliente);
      await r.anotarEnLaNube(sigue);
      assert.deepEqual(f.rpc.slice(1), [["anotar_numero_en_la_nube", { p_llave_id: FILA, p_sigue: sigue }]]);
      assert.equal(f.avisos().length, avisos);
    }
  }
});

test("como quedo al revisarla tambien se anota en esa llave, y dice si se pudo", async () => {
  for (const como of ["bien", "falta_permiso", "mensajes_apagados"] as const) {
    for (const [anotar, quedo, avisos] of [
      [{ data: true, error: null }, true, 0],
      [{ data: false, error: null }, false, 0],
      [{ data: null, error: { code: "57P01", message: "caida" } }, false, 1],
    ] as const) {
      const f = await cargar({ anotar });
      const r = await f.pedir();
      assert.ok(r.ok && r.cliente);
      assert.equal(await r.anotar(como), quedo);
      assert.deepEqual(f.rpc.slice(1), [["anotar_conexion_de_red", { p_llave_id: FILA, p_conexion: como }]]);
      assert.equal(f.avisos().length, avisos);
    }
  }
});
