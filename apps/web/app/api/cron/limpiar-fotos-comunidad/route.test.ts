import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { WEB, cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";

type Ruta = typeof import("./route");

const RUTA = "/api/cron/limpiar-fotos-comunidad";
const FOTOS = ["1", "2", "3"].map((n) => `00000000-0000-4000-8000-00000000000a/00000000-0000-4000-8000-00000000000b/${n}.webp`);

interface Opciones {
  secreto?: string | null;
  /** Lo que la base dice que nadie usa. */
  sinUso?: string[];
  /** Cuantas de ellas quita el almacen; por omision, todas. */
  quita?: number;
  fallaLaBase?: boolean;
  fallaElAlmacen?: boolean;
}

async function cargar(o: Opciones = {}) {
  if (o.secreto === null) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = o.secreto ?? "secreto-de-prueba";

  const sinUso = o.sinUso ?? FOTOS;
  const pasos: unknown[][] = [];
  const sentry = sentryEspia();
  const cliente = {
    rpc: async (nombre: string, args: unknown) => {
      pasos.push(["rpc", nombre, args]);
      return o.fallaLaBase
        ? { data: null, error: { code: "57014", message: "caida" } }
        : { data: sinUso.map((ruta) => ({ ruta })), error: null };
    },
    storage: {
      from: (bucket: string) => ({
        remove: async (rutas: string[]) => {
          pasos.push(["remove", bucket, rutas]);
          return o.fallaElAlmacen
            ? { data: null, error: new Error("almacen caido") }
            : { data: rutas.slice(0, o.quita ?? rutas.length).map((name) => ({ name })), error: null };
        },
      }),
    },
  };
  const ruta = await cargarReal<Ruta>("app/api/cron/limpiar-fotos-comunidad/route.ts", {
    stubs: { "@/lib/supabase/admin": { createAdminClient: () => cliente }, "@sentry/nextjs": sentry },
  });
  const llamar = async (cabecera = "Bearer secreto-de-prueba", metodo: "GET" | "POST" = "GET") => {
    const r = await ruta[metodo](new NextRequest(`https://vicino.example${RUTA}`, { method: metodo, headers: { authorization: cabecera } }));
    return { status: r.status, cuerpo: await r.json() };
  };
  return { llamar, pasos, sentry };
}

test("solo con el secreto del cron: sin configurar 500, con otra cabecera 401, y no toca nada", async () => {
  const sinSecreto = await cargar({ secreto: null });
  assert.equal((await sinSecreto.llamar()).status, 500);
  const otro = await cargar();
  assert.equal((await otro.llamar("Bearer otro-secreto-igual")).status, 401);
  assert.equal((await otro.llamar("")).status, 401);
  assert.deepEqual([...sinSecreto.pasos, ...otro.pasos], []);
});

test("quita de community-media lo que la base dice que nadie usa, en una sola tanda", async () => {
  for (const metodo of ["GET", "POST"] as const) {
    const f = await cargar();
    assert.deepEqual(await f.llamar(undefined, metodo), { status: 200, cuerpo: { ok: true, sinUso: 3, quitadas: 3 } });
    assert.deepEqual(f.pasos, [
      ["rpc", "fotos_de_comunidad_sin_uso", { p_limite: 500 }],
      ["remove", "community-media", FOTOS],
    ]);
    assert.equal(f.sentry.captureException.llamadas.length + f.sentry.captureMessage.llamadas.length, 0);
  }
});

test("sin nada que quitar no llama al almacen", async () => {
  const f = await cargar({ sinUso: [] });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, sinUso: 0, quitadas: 0 } });
  assert.deepEqual(f.pasos.map(([paso]) => paso), ["rpc"]);
});

test("si la base falla no quita nada y avisa", async () => {
  const f = await cargar({ fallaLaBase: true });
  assert.deepEqual(await f.llamar(), { status: 500, cuerpo: { ok: false, error: "query_failed" } });
  assert.deepEqual(f.pasos.map(([paso]) => paso), ["rpc"]);
  assert.equal(f.sentry.captureException.llamadas.length, 1);
});

test("si el almacen falla avisa y contesta 500", async () => {
  const f = await cargar({ fallaElAlmacen: true });
  assert.deepEqual(await f.llamar(), { status: 500, cuerpo: { ok: false, error: "storage_failed" } });
  assert.equal(f.sentry.captureException.llamadas.length, 1);
});

test("si quedan fotos sin quitar lo avisa con cuentas, nunca con rutas", async () => {
  const f = await cargar({ quita: 1 });
  assert.deepEqual(await f.llamar(), { status: 200, cuerpo: { ok: true, sinUso: 3, quitadas: 1 } });
  const [aviso, ...mas] = f.sentry.captureMessage.llamadas;
  assert.equal(mas.length, 0);
  assert.deepEqual([aviso?.[1]?.level, aviso?.[1]?.extra], ["warning", { sinUso: 3, quitadas: 1 }]);
  assert.doesNotMatch(JSON.stringify(aviso), /\.webp|00000000-/);
});

test("Vercel la llama una vez al dia", () => {
  const { crons } = JSON.parse(readFileSync(path.join(WEB, "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  assert.match(crons.find((c) => c.path === RUTA)?.schedule ?? "", /^\d+ \d+ \* \* \*$/);
});

test("solo suben a community-media los sitios cuya tabla conoce la limpieza", () => {
  // Otro sitio que suba guarda la ruta en alguna parte: si no es community_posts.imagenes ni
  // community_events.foto_path, fotos_de_comunidad_sin_uso la daria por perdida. Suma ahi su
  // tabla, y despues el archivo aqui.
  const usan = ["app", "components", "hooks", "lib"].flatMap((carpeta) =>
    readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" })
      .map((relativo) => `${carpeta}/${relativo.replaceAll("\\", "/")}`)
      .filter((archivo) => /(?<!\.test)\.tsx?$/.test(archivo))
      .filter((archivo) => /\bsubirImagenesComunidad\(|\bCOMMUNITY_BUCKET\b|["'`]community-media["'`]/.test(readFileSync(path.join(WEB, archivo), "utf8"))));
  assert.deepEqual(usan.sort(), [
    "app/api/cron/limpiar-fotos-comunidad/route.ts", // quita
    "components/comunidades/eventos/guardar-evento.ts", // community_events.foto_path
    "components/comunidades/post-composer.tsx", // community_posts.imagenes
    "lib/comunidades/media.ts",
  ]);
});
