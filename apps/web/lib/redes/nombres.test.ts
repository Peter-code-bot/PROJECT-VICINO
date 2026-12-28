import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";

type Nombres = typeof import("./nombres");
type Cofre = typeof import("./cofre");

const NEGOCIO = "00000000-0000-4000-8000-00000000000a";
const PAGINA = "100200300400500";
const fila = (n: number, plataforma = "instagram") => ({
  id: `11111111-1111-4111-8111-11111111111${n}`,
  plataforma,
  contacto_id: `800000000000000${n}`,
  canales_meta: { pagina_id: PAGINA },
});
const errorDeMeta = (code: number) => ({ status: 400, json: { error: { message: "sintetico", code } } });

type Respuesta = { status?: number; json?: unknown } | Error;

type LeerLlave = (args: Record<string, unknown>) => unknown;

async function montar(
  filas: unknown[],
  contesta: (url: string, bearer: string) => Respuesta,
  { sinToken = false, llaves }: { sinToken?: boolean; llaves?: LeerLlave } = {},
) {
  delete process.env.META_ACCESS_TOKEN;
  if (sinToken) delete process.env.WHATSAPP_ACCESS_TOKEN;
  else process.env.WHATSAPP_ACCESS_TOKEN = "TOKEN-DEL-SISTEMA";
  const urls: string[] = [];
  const bearers: string[] = [];
  const deServicio: unknown[][] = [];
  const guardados: unknown[] = [];
  const pasos: unknown[][] = [];
  const sentry = sentryEspia();
  const consulta = new Proxy({} as Record<string, unknown>, {
    get: (_, clave) =>
      clave === "then"
        ? (ok: (r: unknown) => void) => ok({ data: filas, error: null })
        : (...args: unknown[]) => {
            pasos.push([clave, ...args]);
            return consulta;
          },
  });
  const supabase = {
    from: () => consulta,
    rpc: async (nombre: string, args: unknown) => {
      assert.equal(nombre, "guardar_perfil_conversacion_meta");
      guardados.push(args);
      return { data: true, error: null };
    },
  };
  const { completarNombres } = await cargarReal<Nombres>("lib/redes/nombres.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/admin": {
        createAdminClient: () => {
          assert.ok(llaves, "una cuenta del equipo no usa la credencial de servicio");
          return {
            rpc: async (nombre: string, args: Record<string, unknown>) => {
              deServicio.push([nombre, args]);
              return { data: nombre === "leer_llave_de_red" ? llaves(args) : true, error: null };
            },
          };
        },
      },
    },
    globales: {
      fetch: async (url: string, init: RequestInit) => {
        const bearer = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "";
        urls.push(url.replace("https://graph.facebook.com/v27.0/", ""));
        bearers.push(bearer);
        const r = url.includes("fields=access_token") && !llaves ? { json: { access_token: "TOKEN-DE-LA-PAGINA" } } : contesta(url, bearer);
        if (r instanceof Error) throw r;
        return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
      },
    },
  });
  const pedir = () => completarNombres({ supabase: supabase as never, userId: NEGOCIO });
  return { pedir, urls, bearers, guardados, pasos, sentry, deServicio };
}

test("pide los nombres que faltan y los guarda; el token de la pagina, una sola vez", async () => {
  const m = await montar([fila(1), fila(2, "messenger")], (url) =>
    url.includes("fields=name,username") ? { json: { name: "Ana López", username: "ana.lopez" } } : { json: { first_name: "Beto", last_name: "Ruiz" } },
  );
  await m.pedir();
  assert.deepEqual(m.urls.toSorted(), [
    `${PAGINA}?fields=access_token`,
    "8000000000000001?fields=name,username",
    "8000000000000002?fields=first_name,last_name",
  ]);
  assert.deepEqual(m.guardados, [
    { p_conversacion_id: fila(1).id, p_nombre: "Ana López", p_usuario: "ana.lopez" },
    { p_conversacion_id: fila(2).id, p_nombre: "Beto Ruiz", p_usuario: undefined },
  ]);
});

test("solo pide los del negocio con sesion que nunca se han pedido, de diez en diez", async () => {
  const m = await montar([], () => errorDeMeta(100));
  await m.pedir();
  assert.deepEqual(
    m.pasos.filter(([paso]) => paso !== "select" && paso !== "order"),
    [["eq", "negocio_id", NEGOCIO], ["is", "perfil_consultado_at", null], ["limit", 10]],
  );
});

test("si Meta no da el nombre, queda apuntado para no insistir en cada visita", async () => {
  for (const respuesta of [{ json: { id: "8000000000000001" } }, errorDeMeta(230), errorDeMeta(100)]) {
    const m = await montar([fila(1)], () => respuesta);
    await m.pedir();
    assert.deepEqual(m.guardados, [{ p_conversacion_id: fila(1).id, p_nombre: undefined, p_usuario: undefined }]);
  }
});

test("si Meta no contesta o pide bajar el ritmo, no se apunta: se vuelve a pedir en la siguiente visita", async () => {
  for (const respuesta of [new TypeError("fetch failed"), errorDeMeta(2), errorDeMeta(613)]) {
    const m = await montar([fila(1)], () => respuesta);
    await m.pedir();
    assert.deepEqual(m.guardados, []);
  }
});

test("sin el permiso para leer nombres, o sin una llave que sirva, se avisa una vez y no una por persona", async () => {
  for (const codigo of [200, 190]) {
    const m = await montar([fila(1), fila(2)], () => errorDeMeta(codigo));
    await m.pedir();
    await m.pedir();
    assert.equal(m.guardados.length, 4);
    assert.equal(m.sentry.captureMessage.llamadas.length, 1);
    assert.deepEqual((m.sentry.captureMessage.llamadas[0]?.[1] as { tags: object }).tags, { surface: "chat", codigo: String(codigo) });
  }
});

test("sin token en el servidor no se le pide nada a nadie", async () => {
  const m = await montar([fila(1)], () => errorDeMeta(190), { sinToken: true });
  await m.pedir();
  assert.deepEqual([m.urls, m.guardados], [[], []]);
});

/** Una cuenta que conecto el vendedor, con su llave cifrada por el cofre de verdad. Todo inventado al correr. */
async function cuentaDelVendedor(plataforma: "instagram" | "messenger") {
  const appSecret = randomBytes(16).toString("hex");
  Object.assign(process.env, { REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64"), REDES_LLAVE_MAESTRA_ACTIVA: "1", WHATSAPP_APP_SECRET: appSecret });
  delete process.env.META_APP_SECRET;
  const { Llave, cifrarLlave } = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const [canal, fila] = [randomUUID(), randomUUID()];
  const [llave, dePagina] = [randomBytes(24).toString("hex"), randomBytes(24).toString("hex")];
  const guardada = { llave_id: fila, llave_cifrada: cifrarLlave(new Llave(llave), { fila, tienda: NEGOCIO, red: plataforma }), vence_at: null };
  return {
    llave, dePagina, fila, guardada,
    cuenta: { id: canal, plataforma, pagina_id: PAGINA, origen: "vendedor" },
    pide: { p_red: plataforma, p_canal_id: canal, p_negocio_id: NEGOCIO },
    prueba: (de: string) => createHmac("sha256", appSecret).update(de).digest("hex"),
  };
}

test("en un Instagram que conecto el vendedor se piden con su llave, que se lee una vez; las del equipo siguen con la de VICINO", async () => {
  const suya = await cuentaDelVendedor("instagram");
  const delEquipo = (n: number, plataforma: string) => ({ ...fila(n, plataforma), canales_meta: { id: randomUUID(), plataforma, pagina_id: PAGINA, origen: "equipo" } });
  const m = await montar(
    [{ ...fila(1), canales_meta: suya.cuenta }, { ...fila(2), canales_meta: suya.cuenta }, delEquipo(3, "messenger"), delEquipo(4, "instagram")],
    (url, bearer) =>
      url.includes("fields=access_token")
        ? { json: { access_token: bearer === suya.llave ? assert.fail("un Instagram sin pagina no tiene otra llave que pedir") : "TOKEN-DE-LA-PAGINA" } }
        : { json: { name: "Ana López", username: "ana.lopez", first_name: "Beto", last_name: "Ruiz" } },
    { llaves: () => suya.guardada },
  );
  await m.pedir();
  assert.deepEqual(m.deServicio, [["leer_llave_de_red", suya.pide]]);
  assert.deepEqual(
    m.urls.map((url, i) => `${m.bearers[i]} ${url}`).toSorted(),
    [
      `${suya.llave} 8000000000000001?fields=name,username&appsecret_proof=${suya.prueba(suya.llave)}`,
      `${suya.llave} 8000000000000002?fields=name,username&appsecret_proof=${suya.prueba(suya.llave)}`,
      `TOKEN-DEL-SISTEMA ${PAGINA}?fields=access_token`,
      "TOKEN-DE-LA-PAGINA 8000000000000003?fields=first_name,last_name",
      "TOKEN-DE-LA-PAGINA 8000000000000004?fields=name,username",
    ].toSorted(),
  );
  assert.equal(m.guardados.length, 4);
});

test("en su Messenger se piden con el token de su pagina, que se pide una vez", async () => {
  const suya = await cuentaDelVendedor("messenger");
  const m = await montar(
    [{ ...fila(1, "messenger"), canales_meta: suya.cuenta }, { ...fila(2, "messenger"), canales_meta: suya.cuenta }],
    (url, bearer) => ({ json: url.includes("fields=access_token") && bearer === suya.llave ? { access_token: suya.dePagina } : { first_name: "Beto", last_name: "Ruiz" } }),
    { llaves: () => suya.guardada },
  );
  await m.pedir();
  assert.deepEqual(m.deServicio, [["leer_llave_de_red", suya.pide]]);
  assert.deepEqual(
    m.urls.map((url, i) => `${m.bearers[i]} ${url}`).toSorted(),
    [
      `${suya.llave} ${PAGINA}?fields=access_token&appsecret_proof=${suya.prueba(suya.llave)}`,
      `${suya.dePagina} 8000000000000001?fields=first_name,last_name&appsecret_proof=${suya.prueba(suya.dePagina)}`,
      `${suya.dePagina} 8000000000000002?fields=first_name,last_name&appsecret_proof=${suya.prueba(suya.dePagina)}`,
    ].toSorted(),
  );
  assert.equal(m.guardados.length, 2);
});

test("con los mensajes apagados en su Instagram no se apuntan sin nombre: se vuelven a pedir", async () => {
  const suya = await cuentaDelVendedor("instagram");
  const apagados = { status: 403, json: { error: { code: 200, message: "(#200) The account owner has disabled access to Instagram Direct Messaging Outside of Instagram App." } } };
  const m = await montar([{ ...fila(1), canales_meta: suya.cuenta }], () => apagados, { llaves: () => suya.guardada });
  await m.pedir();
  assert.deepEqual([m.urls.length, m.guardados, m.sentry.captureMessage.llamadas], [1, [], []]);
});

test("de lo que Meta contesta al pedir un nombre, falta de permiso o de acceso a esa persona nunca tira la llave de la tienda", async () => {
  for (const plataforma of ["instagram", "messenger"] as const) {
    for (const codigo of [0, 3, 10, 100, 102, 200, 230, 299, 551]) {
      const suya = await cuentaDelVendedor(plataforma);
      const m = await montar(
        [{ ...fila(1, plataforma), canales_meta: suya.cuenta }],
        (url) => (url.includes("fields=access_token") ? { json: { access_token: suya.dePagina } } : errorDeMeta(codigo)),
        { llaves: () => suya.guardada },
      );
      await m.pedir();
      assert.deepEqual(m.deServicio, [["leer_llave_de_red", suya.pide]], `${plataforma} ${codigo}`);
    }
  }
});

test("sin la llave del vendedor, o si Meta la rechaza, no se apunta: se piden cuando vuelva a conectar", async () => {
  const suya = await cuentaDelVendedor("messenger");
  const filas = [{ ...fila(1, "messenger"), canales_meta: suya.cuenta }];
  const sinLlave = await montar(filas, () => errorDeMeta(190), { llaves: () => null });
  await sinLlave.pedir();
  assert.deepEqual([sinLlave.urls, sinLlave.guardados, sinLlave.sentry.captureMessage.llamadas], [[], [], []]);

  const rechazada = await montar(filas, () => errorDeMeta(190), { llaves: () => suya.guardada });
  await rechazada.pedir();
  assert.deepEqual(rechazada.deServicio.at(-1), ["anotar_conexion_de_red", { p_llave_id: suya.fila, p_conexion: "reconectar" }]);
  assert.deepEqual([rechazada.urls.length, rechazada.guardados, rechazada.sentry.captureMessage.llamadas], [2, [], []]);

  // En su Instagram tampoco se apunta, y la llave se queda: con ella todavia puede contestar.
  const instagram = await cuentaDelVendedor("instagram");
  const enDuda = await montar([{ ...fila(1), canales_meta: instagram.cuenta }], () => errorDeMeta(190), { llaves: () => instagram.guardada });
  await enDuda.pedir();
  assert.deepEqual([enDuda.deServicio, enDuda.urls.length, enDuda.guardados], [[["leer_llave_de_red", instagram.pide]], 2, []]);
});
