/**
 * Las dos direcciones a las que Meta avisa de una persona: /desautorizar (le quitó el permiso
 * a VICINO) y /borrado (pide que se borre lo suyo). Se cargan las rutas tal cual; de mentira
 * son la base, el freno y Sentry. Los números son inventados y el secreto se hace al correr.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { inspect } from "node:util";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { pedidoFirmado } from "../../../../lib/pruebas/pedido-firmado";
import { getClientIp } from "../../../../lib/rate-limit";

interface Ruta {
  POST(request: Request): Promise<Response>;
}
type Aviso = "desautorizar" | "borrado";
const AVISOS: readonly Aviso[] = ["desautorizar", "borrado"];

const SECRETO = randomBytes(16).toString("hex");
const PERSONA = "7000000000000001";
const CODIGO = "0a".repeat(16);
const FIRMADO_AT = "2026-12-24T18:00:00.000Z";
const DATOS = { algorithm: "HMAC-SHA256", expires: 0, issued_at: Date.parse(FIRMADO_AT) / 1000, user_id: PERSONA };
const PEDIDO = pedidoFirmado(DATOS, SECRETO);
// Rango de documentación (RFC 5737): no es la IP de nadie.
const IP = "203.0.113.7";

const FUNCION: Record<Aviso, string> = { desautorizar: "quitar_permiso_de_meta", borrado: "pedir_borrado_de_meta" };
/** Lo que contesta la base, y lo que se le contesta a Meta. */
const DIJO: Record<Aviso, unknown> = { desautorizar: 1, borrado: { codigo: CODIGO, encontrada: true } };
const CONTESTA: Record<Aviso, object> = {
  desautorizar: { ok: true },
  borrado: { url: `https://vicinomarket.com/borrado-de-datos/${CODIGO}`, confirmation_code: CODIGO },
};

const VARIABLES = [
  "META_APP_SECRET", "WHATSAPP_APP_SECRET", "NEXT_PUBLIC_VICINO_BANDEJA_META", "NEXT_PUBLIC_VICINO_CONECTAR_REDES", "NEXT_PUBLIC_SITE_URL",
];

interface Mundo {
  entorno?: Record<string, string>;
  /** Si no se dice, la base lo hace bien. */
  base?: () => Promise<{ data: unknown; error: { code: string; message: string } | null }>;
  sinCliente?: boolean;
  frenada?: boolean;
}

async function cargar(aviso: Aviso, { entorno = { META_APP_SECRET: SECRETO }, base, sinCliente = false, frenada = false }: Mundo = {}) {
  for (const variable of VARIABLES) delete process.env[variable];
  Object.assign(process.env, entorno);
  const llamadas: Array<[string, unknown]> = [];
  const cubetas: string[] = [];
  const sentry = sentryEspia();
  const ruta = await cargarReal<Ruta & Record<string, unknown>>(`app/api/redes/meta/${aviso}/route.ts`, {
    stubs: {
      "@/lib/supabase/admin": {
        createAdminClient: () => {
          if (sinCliente) throw new TypeError(`Invalid URL ${PERSONA}`);
          return {
            rpc: async (funcion: string, datos: unknown) => {
              llamadas.push([funcion, datos]);
              return base ? base() : { data: DIJO[aviso], error: null };
            },
          };
        },
      },
      "@/lib/rate-limit": {
        webhookMetaRateLimit: null,
        getClientIp,
        check: async (_limite: unknown, cubeta: string) => {
          cubetas.push(cubeta);
          return { success: !frenada };
        },
      },
      "@sentry/nextjs": sentry,
    },
  });
  const alEquipo = () => [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas];
  return { ruta, llamadas, cubetas, sentry, alEquipo };
}

const post = (cuerpo?: BodyInit, cabeceras: Record<string, string> = {}, url = "https://vicinomarket.com/api/redes/meta/aviso"): Request =>
  new Request(url, { method: "POST", headers: { "x-forwarded-for": `${IP}, 10.0.0.1`, ...cabeceras }, body: cuerpo });
/** Un formulario normal, como el del ejemplo de Meta. */
const formulario = (pedido: string): URLSearchParams => new URLSearchParams({ signed_request: pedido });
function conPartes(...pedidos: Array<string | Blob>): FormData {
  const datos = new FormData();
  for (const pedido of pedidos) datos.append("signed_request", pedido);
  return datos;
}

/** Lo que se avisó de un fallo: qué aviso era y un código. */
const fallosDe = (sentry: ReturnType<typeof sentryEspia>) => sentry.captureException.llamadas.map(([, contexto]) => contexto);

test("cada aviso llega a su función con la persona y la hora en que Meta lo firmó, y no se guarda la respuesta", async () => {
  for (const aviso of AVISOS) {
    const { ruta, llamadas } = await cargar(aviso);
    const respuesta = await ruta.POST(post(formulario(PEDIDO)));
    assert.equal(respuesta.status, 200, aviso);
    assert.deepEqual(await respuesta.json(), CONTESTA[aviso]);
    assert.match(respuesta.headers.get("content-type") ?? "", /^application\/json/);
    assert.equal(respuesta.headers.get("cache-control"), "no-store");
    assert.deepEqual(llamadas, [[FUNCION[aviso], { p_usuario_meta_id: PERSONA, p_firmada_at: FIRMADO_AT }]]);
  }
});

test("vale en un formulario normal o con partes, y con los «=» del final", async () => {
  for (const aviso of AVISOS) {
    const { ruta, llamadas } = await cargar(aviso);
    // Con 4,000 letras de más: lo que Meta agregue a los datos no estorba.
    const conMas = pedidoFirmado({ ...DATOS, otro: "x".repeat(4_000) }, SECRETO, { relleno: true });
    for (const cuerpo of [conPartes(PEDIDO), formulario(pedidoFirmado(DATOS, SECRETO, { relleno: true })), formulario(conMas), conPartes(conMas)]) {
      assert.equal((await ruta.POST(post(cuerpo))).status, 200, aviso);
    }
    assert.equal(llamadas.length, 4);
  }
});

test("«quité el permiso» contesta 200 aunque esa persona no tuviera ninguna llave", async () => {
  for (const retiradas of [0, 1, 5]) {
    const { ruta, alEquipo } = await cargar("desautorizar", { base: async () => ({ data: retiradas, error: null }) });
    const respuesta = await ruta.POST(post(formulario(PEDIDO)));
    assert.deepEqual([respuesta.status, await respuesta.json()], [200, { ok: true }]);
    assert.deepEqual(alEquipo(), []);
  }
});

test("si aquí nadie conoce a quien quitó el permiso, también 200, y queda anotado sin decir quién", async () => {
  const { ruta, alEquipo } = await cargar("desautorizar", { base: async () => ({ data: null, error: null }) });
  const respuesta = await ruta.POST(post(formulario(PEDIDO)));
  assert.deepEqual([respuesta.status, await respuesta.json()], [200, { ok: true }]);
  // Puede no ser nada: quien no terminó de conectar nunca tuvo una llave. No despierta a nadie.
  assert.deepEqual(alEquipo(), [["Meta avisó de alguien que aquí nadie conoce", {
    level: "warning", tags: { route: "redes/meta/desautorizar" }, fingerprint: ["redes/meta/desautorizar", "no_encontrada"],
  }]]);
});

test("la dirección de la solicitud es la del sitio, no la que diga quien pregunta", async () => {
  const mentiras = { host: "ajeno.example", "x-forwarded-host": "ajeno.example", "x-forwarded-proto": "http", origin: "https://ajeno.example" };
  const pedir = () => post(formulario(PEDIDO), mentiras, "https://ajeno.example/api/redes/meta/borrado");
  assert.deepEqual(await (await (await cargar("borrado")).ruta.POST(pedir())).json(), CONTESTA.borrado);

  const enOtroSitio = await cargar("borrado", { entorno: { META_APP_SECRET: SECRETO, NEXT_PUBLIC_SITE_URL: "https://sitio.example" } });
  assert.deepEqual(await (await enOtroSitio.ruta.POST(pedir())).json(), {
    url: `https://sitio.example/borrado-de-datos/${CODIGO}`, confirmation_code: CODIGO,
  });
});

test("con «Mis redes» apagado, o a medias, siguen contestando: lo que las cierra es la firma", async () => {
  const comoEsten: Array<Record<string, string>> = [
    {},
    { NEXT_PUBLIC_VICINO_BANDEJA_META: "0", NEXT_PUBLIC_VICINO_CONECTAR_REDES: "0" },
    { NEXT_PUBLIC_VICINO_BANDEJA_META: "1" },
    { NEXT_PUBLIC_VICINO_BANDEJA_META: "1", NEXT_PUBLIC_VICINO_CONECTAR_REDES: "1" },
  ];
  for (const banderas of comoEsten) {
    for (const aviso of AVISOS) {
      const { ruta, llamadas } = await cargar(aviso, { entorno: { META_APP_SECRET: SECRETO, ...banderas } });
      assert.equal((await ruta.POST(post(formulario(PEDIDO)))).status, 200, JSON.stringify(banderas));
      assert.equal(llamadas.length, 1);
    }
  }
});

test("solo existe POST, en Node y sin nada guardado", async () => {
  for (const aviso of AVISOS) {
    const { ruta } = await cargar(aviso);
    assert.deepEqual(Object.keys(ruta).sort(), ["POST", "dynamic", "runtime"], aviso);
    assert.deepEqual([ruta.runtime, ruta.dynamic], ["nodejs", "force-dynamic"]);
  }
});

test("sin la firma de Meta no se toca la base ni se avisa a nadie: 400, siempre el mismo", async () => {
  const sinTipo = post(Buffer.from(formulario(PEDIDO).toString()));
  assert.equal(sinTipo.headers.get("content-type"), null);
  const deMas = conPartes(PEDIDO, PEDIDO);
  const casos: Array<[string, Request]> = [
    ["nada", post()],
    ["un formulario vacío", post(new URLSearchParams())],
    ["otro campo", post(new URLSearchParams({ signed_requests: PEDIDO }))],
    ["dos veces", post(new URLSearchParams([["signed_request", PEDIDO], ["signed_request", PEDIDO]]))],
    ["dos partes", post(deMas)],
    ["un archivo", post(conPartes(new Blob([PEDIDO])))],
    ["un JSON", post(JSON.stringify({ signed_request: PEDIDO }), { "content-type": "application/json" })],
    ["sin decir qué es", sinTipo],
    ["un tipo que no es", post(formulario(PEDIDO).toString(), { "content-type": "no soy un tipo" })],
    ["partes sin separador", post("x", { "content-type": "multipart/form-data" })],
    ["en la dirección", post(undefined, {}, `https://vicinomarket.com/api/redes/meta/borrado?signed_request=${PEDIDO}`)],
    ["firmado con otro secreto", post(formulario(pedidoFirmado(DATOS, randomBytes(16).toString("hex"))))],
    ["la firma de otros datos", post(formulario(`${PEDIDO.split(".")[0]}.${pedidoFirmado({ ...DATOS, user_id: "7000000000000002" }, SECRETO).split(".")[1]}`))],
    ["sin firma", post(formulario(`.${PEDIDO.split(".")[1]}`))],
    ["cualquier cosa", post(formulario("hola"))],
  ];
  for (const aviso of AVISOS) {
    const { ruta, llamadas, alEquipo } = await cargar(aviso);
    for (const [caso, peticion] of casos) {
      const respuesta = await ruta.POST(peticion.clone());
      assert.deepEqual([respuesta.status, await respuesta.json()], [400, { error: "Aviso no válido" }], `${aviso}: ${caso}`);
      assert.equal(respuesta.headers.get("cache-control"), "no-store");
    }
    assert.deepEqual([llamadas, alEquipo()], [[], []], aviso);
  }
});

test("firmado por Meta y con otra forma: 400 sin tocar la base, y el equipo se entera", async () => {
  for (const aviso of AVISOS) {
    const { ruta, llamadas, sentry } = await cargar(aviso);
    const raros = [{ ...DATOS, user_id: Number(PERSONA) }, { ...DATOS, user_id: undefined }, { ...DATOS, issued_at: undefined }, { ...DATOS, algorithm: "HMAC-SHA1" }, "no es json"];
    for (const datos of raros) {
      const respuesta = await ruta.POST(post(formulario(pedidoFirmado(datos, SECRETO))));
      assert.deepEqual([respuesta.status, await respuesta.json()], [400, { error: "Aviso no válido" }]);
    }
    assert.deepEqual(llamadas, []);
    assert.deepEqual(fallosDe(sentry), raros.map(() => ({ tags: { route: `redes/meta/${aviso}`, codigo: "forma_inesperada" } })));
  }
});

test("más de 8 KB no se lee: por lo que dice la cabecera y por lo que llega", async () => {
  for (const aviso of AVISOS) {
    const { ruta, llamadas, alEquipo } = await cargar(aviso);
    const grande = formulario(pedidoFirmado({ ...DATOS, otro: "x".repeat(8_000) }, SECRETO));
    const dichoGrande = post(formulario(PEDIDO), { "content-length": String(8 * 1024 + 1) });
    // Un «ñ» son dos bytes: se cuentan bytes y no letras.
    const conAcentos = post(new URLSearchParams({ signed_request: PEDIDO }).toString() + "ñ".repeat(4_096), { "content-type": "application/x-www-form-urlencoded" });
    for (const peticion of [post(grande), dichoGrande, conAcentos]) assert.equal((await ruta.POST(peticion)).status, 413, aviso);
    assert.deepEqual([llamadas, alEquipo()], [[], []], aviso);
  }
});

test("con el freno puesto, 429 y nada más; a la cubeta no va la IP", async () => {
  for (const aviso of AVISOS) {
    const frenada = await cargar(aviso, { frenada: true });
    assert.equal((await frenada.ruta.POST(post(formulario(PEDIDO)))).status, 429, aviso);
    assert.deepEqual([frenada.llamadas, frenada.alEquipo()], [[], []]);

    const { ruta, cubetas } = await cargar(aviso);
    await ruta.POST(post(formulario("hola")));
    await ruta.POST(post(formulario("hola"), { "x-forwarded-for": "203.0.113.8" }));
    assert.match(cubetas[0] ?? "", /^meta-aviso:[A-Za-z0-9_-]{22}$/);
    assert.equal(new Set(cubetas).size, 2, "cada IP lleva su cuenta");
  }
});

test("sin el App Secret, 503 y el equipo se entera; vale el de WhatsApp, que es la misma app", async () => {
  for (const aviso of AVISOS) {
    const { ruta, llamadas, sentry } = await cargar(aviso, { entorno: {} });
    assert.equal((await ruta.POST(post(formulario(PEDIDO)))).status, 503, aviso);
    assert.deepEqual(llamadas, []);
    assert.deepEqual(fallosDe(sentry), [{ tags: { route: `redes/meta/${aviso}`, codigo: "sin_secreto" } }]);
    const conElOtro = await cargar(aviso, { entorno: { WHATSAPP_APP_SECRET: SECRETO } });
    assert.equal((await conElOtro.ruta.POST(post(formulario(PEDIDO)))).status, 200, aviso);
  }
});

test("si la base no puede, 500: Meta no se lleva un «listo» que no es", async () => {
  const fallas: Array<[Mundo, string]> = [
    [{ base: async () => ({ data: null, error: { code: "55P03", message: `falló con ${PERSONA}` } }) }, "55P03"],
    [{ base: async () => ({ data: null, error: { code: "", message: "fetch failed" } }) }, "sin_respuesta"],
    [{ base: () => Promise.reject(new RangeError(PERSONA)) }, "RangeError"],
    [{ sinCliente: true }, "TypeError"],
  ];
  const sinCodigo: Array<[Mundo, string]> = [
    null, 1, CODIGO, { codigo: CODIGO }, { encontrada: true },
    ...["", "0A".repeat(16), `${CODIGO}0`, `/${CODIGO}`].map((codigo) => ({ codigo, encontrada: true })),
  ].map((data) => [{ base: async () => ({ data, error: null }) }, "forma_inesperada"]);
  for (const aviso of AVISOS) {
    for (const [mundo, codigo] of aviso === "borrado" ? [...fallas, ...sinCodigo] : fallas) {
      const { ruta, sentry } = await cargar(aviso, mundo);
      const respuesta = await ruta.POST(post(formulario(PEDIDO)));
      assert.deepEqual([respuesta.status, await respuesta.json()], [500, { error: "Error interno" }], `${aviso}: ${codigo}`);
      assert.deepEqual(fallosDe(sentry), [{ tags: { route: `redes/meta/${aviso}`, codigo } }]);
      assert.deepEqual(sentry.captureMessage.llamadas, [], "no hay ninguna solicitud que atender");
    }
  }
});

test("de cada solicitud de borrado se entera el equipo: cada día abre su aviso, y otro si no se encontró nada suyo", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  for (const encontrada of [true, false]) {
    const { ruta, sentry } = await cargar("borrado", { base: async () => ({ data: { codigo: CODIGO, encontrada }, error: null }) });
    const dias = ["2026-12-24", "2026-12-25"];
    for (const dia of dias) {
      t.mock.timers.setTime(Date.parse(`${dia}T18:00:05Z`));
      assert.deepEqual(await (await ruta.POST(post(formulario(PEDIDO)))).json(), CONTESTA.borrado);
    }
    const dijo = encontrada ? "si" : "no";
    // Con "warning" no le llega a nadie (lib/sesion-sin-perfil.ts).
    assert.deepEqual(sentry.captureMessage.llamadas, dias.map((dia) => ["Alguien pidió en Meta que se borre lo suyo", {
      level: "error", tags: { route: "redes/meta/borrado", encontrada: dijo }, fingerprint: ["redes/meta/borrado", dijo, dia],
    }]));
    assert.deepEqual(sentry.captureException.llamadas, []);
  }
});

/** Todo lo que se escribe en la consola mientras dura la prueba. */
function oirLaConsola(t: TestContext): unknown[] {
  const dicho: unknown[] = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, metodo, (...cosas: unknown[]) => dicho.push(cosas));
  return dicho;
}

test("de quién es el aviso no sale de aquí: ni a Sentry, ni a la consola, ni en lo que se contesta", async (t) => {
  const consola = oirLaConsola(t);
  const mundos: Mundo[] = [
    {}, { sinCliente: true }, { entorno: {} }, { frenada: true },
    { base: async () => ({ data: null, error: { code: "23514", message: `Failing row contains (${PERSONA}, ${CODIGO})` } }) },
    { base: () => Promise.reject(new Error(`${PERSONA} ${CODIGO}`)) },
    { base: async () => ({ data: null, error: null }) },
    { base: async () => ({ data: { codigo: `${CODIGO}${PERSONA}`, encontrada: true }, error: null }) },
  ];
  for (const aviso of AVISOS) {
    for (const mundo of mundos) {
      const { ruta, alEquipo } = await cargar(aviso, mundo);
      for (const datos of [DATOS, { ...DATOS, algorithm: "otro" }]) {
        const respuesta = await ruta.POST(post(formulario(pedidoFirmado(datos, SECRETO))));
        const contestado = `${await respuesta.text()} ${inspect([...respuesta.headers])}`;
        assert.ok(!contestado.includes(PERSONA), `${aviso}: ${contestado}`);
      }
      const contado = inspect([alEquipo(), consola], { depth: null });
      for (const secreto of [PERSONA, CODIGO, PEDIDO, SECRETO, IP]) assert.ok(!contado.includes(secreto), contado);
    }
  }
});
