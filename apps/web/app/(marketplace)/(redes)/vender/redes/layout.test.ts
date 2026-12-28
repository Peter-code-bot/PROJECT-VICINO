/**
 * La puerta de «Mis redes»: su dirección contesta 404, como si no existiera, a quien no puede
 * conectar ni conectó ninguna por su cuenta. Apagada, conectar no puede nadie.
 *
 * La página también lo comprueba, pero su notFound() llega con la respuesta ya empezada
 * y sale con estado 200. El de la puerta solo sale como 404 si no hay ningún
 * loading.tsx por encima; por eso esta carpeta no cuelga de la de Vender, que tiene uno.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { cargarReal, WEB } from "../../../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../../../lib/pruebas/supabase-falso";

const ANA = "30000000-0000-4000-8000-000000000001";
const NO_PASA = { message: "NEXT_NOT_FOUND" };
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
const antes = process.env[BANDERA];
afterEach(() => {
  if (antes === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = antes;
});

const suya = (datos: Fila = {}): Fila => ({ id: "c1", negocio_id: ANA, plataforma: "messenger", origen: "vendedor", conexion: "bien", ...datos });

/** Llega a la puerta, con sesión salvo que se diga otra cosa. */
async function llegar({ bandera, conSesion = true, puede = true, canales = [], fallo }: {
  bandera?: string; conSesion?: boolean; /** Si el equipo la habilitó, o cómo falla la pregunta. */ puede?: boolean | RespuestaFalsa; canales?: Fila[]; fallo?: RespuestaFalsa;
}) {
  if (bandera === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = bandera;
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: conSesion ? { id: ANA } : null, tablas: { canales_meta: canales }, errores: fallo && { canales_meta: fallo },
    rpc: { puedo_conectar_redes: () => (typeof puede === "boolean" ? { status: 200, body: puede } : puede) },
  });
  const { default: Puerta } = await cargarReal<{ default: (props: { children: unknown }) => Promise<unknown> }>("app/(marketplace)/(redes)/vender/redes/layout.tsx", {
    stubs: {
      "next/navigation": { notFound: () => { throw new Error("NEXT_NOT_FOUND"); } },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  return { pasar: async () => Puerta({ children: "la página" }), peticiones };
}

for (const bandera of [undefined, "0", "true"]) {
  test(`con la bandera ${bandera ?? "sin poner"} solo pasa quien ya conectó alguna por su cuenta`, async () => {
    const sinSesion = await llegar({ bandera, conSesion: false, canales: [suya()] });
    await assert.rejects(sinSesion.pasar(), NO_PASA);
    assert.deepEqual(sinSesion.peticiones, []);
    for (const canales of [[], [suya({ origen: "equipo" })], [suya({ origen: undefined })]]) {
      await assert.rejects((await llegar({ bandera, canales })).pasar(), NO_PASA);
    }
    for (const canales of [[suya()], [suya({ conexion: "desconectada" })]]) {
      const { pasar, peticiones } = await llegar({ bandera, canales });
      assert.equal(await pasar(), "la página");
      assert.equal(new URL(peticiones[0]!.url).searchParams.get("negocio_id"), `eq.${ANA}`);
    }
  });
}

const falla = (status: number, code: string): RespuestaFalsa => ({ status, body: { code, message: "", details: null, hint: null } });

test("apagada, en una base sin esa tabla no pasa nadie; si no se pudo leer, falla y se puede reintentar", async () => {
  await assert.rejects((await llegar({ fallo: falla(404, "PGRST205") })).pasar(), NO_PASA);
  await assert.rejects((await llegar({ fallo: falla(503, "PGRST000") })).pasar(), { code: "PGRST000" });
});

test("encendida, a quien no ha entrado lo deja pasar sin consultar nada: la página lo manda a entrar", async () => {
  const { pasar, peticiones } = await llegar({ bandera: "1", conSesion: false });
  assert.equal(await pasar(), "la página");
  assert.deepEqual(peticiones, []);
});

test("encendida, pasa quien el equipo habilitó; los demás, solo si ya conectaron alguna por su cuenta", async () => {
  const habilitada = await llegar({ bandera: "1" });
  assert.equal(await habilitada.pasar(), "la página");
  assert.deepEqual(habilitada.peticiones.map(({ recurso }) => recurso), ["rpc/puedo_conectar_redes"]);
  for (const puede of [false, falla(503, "PGRST000"), falla(404, "PGRST202")]) {
    for (const canales of [[], [suya({ origen: "equipo" })]]) await assert.rejects((await llegar({ bandera: "1", puede, canales })).pasar(), NO_PASA);
    assert.equal(await (await llegar({ bandera: "1", puede, canales: [suya()] })).pasar(), "la página");
  }
});

test("ningún loading.tsx queda por encima de la puerta", () => {
  const app = path.join(WEB, "app");
  const porEncima: string[] = [];
  for (let carpeta = path.dirname(__dirname); carpeta.startsWith(app); carpeta = path.dirname(carpeta)) porEncima.push(carpeta);
  assert.equal(porEncima.at(-1), app);
  assert.deepEqual(porEncima.filter((carpeta) => existsSync(path.join(carpeta, "loading.tsx"))), []);
});
