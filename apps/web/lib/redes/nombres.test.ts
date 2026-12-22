import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";

type Nombres = typeof import("./nombres");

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

async function montar(filas: unknown[], contesta: (url: string) => Respuesta, { sinToken = false } = {}) {
  delete process.env.META_ACCESS_TOKEN;
  if (sinToken) delete process.env.WHATSAPP_ACCESS_TOKEN;
  else process.env.WHATSAPP_ACCESS_TOKEN = "TOKEN-DEL-SISTEMA";
  const urls: string[] = [];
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
    stubs: { "@sentry/nextjs": sentry },
    globales: {
      fetch: async (url: string) => {
        urls.push(url.replace("https://graph.facebook.com/v27.0/", ""));
        const r = url.includes("fields=access_token") ? { json: { access_token: "TOKEN-DE-LA-PAGINA" } } : contesta(url);
        if (r instanceof Error) throw r;
        return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
      },
    },
  });
  const pedir = () => completarNombres({ supabase: supabase as never, userId: NEGOCIO });
  return { pedir, urls, guardados, pasos, sentry };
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

test("sin el permiso para leer nombres se avisa una vez, no una por persona", async () => {
  const m = await montar([fila(1), fila(2)], () => errorDeMeta(200));
  await m.pedir();
  await m.pedir();
  assert.equal(m.guardados.length, 4);
  assert.equal(m.sentry.captureMessage.llamadas.length, 1);
  assert.deepEqual((m.sentry.captureMessage.llamadas[0]?.[1] as { tags: object }).tags, { surface: "chat", codigo: "200" });
});

test("sin token en el servidor no se le pide nada a nadie", async () => {
  const m = await montar([fila(1)], () => errorDeMeta(190), { sinToken: true });
  await m.pedir();
  assert.deepEqual([m.urls, m.guardados], [[], []]);
});
