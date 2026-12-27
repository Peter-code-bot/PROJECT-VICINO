// La pausa general se lee con la llave de servicio, y de por que se detuvo una cuenta no sale nada mas. Con un fetch
// falso: sin red y sin llaves. Solo corre en Deno, porque supabase.ts importa su cliente con `npm:`.
import assert from "node:assert/strict";

import { enPausaGeneral } from "./supabase.ts";

const VENDEDOR = "00000000-0000-4000-8000-00000000000b";

/** Lo que contesta si la base responde eso, y lo que se le pidio. */
async function preguntar(status: number, cuerpo: unknown) {
  const deAntes = globalThis.fetch;
  const pedidas: Request[] = [];
  Deno.env.set("SUPABASE_URL", "https://base.test");
  Deno.env.set("SB_SECRET_KEY", "llave_falsa");
  globalThis.fetch = (entrada, init) => {
    pedidas.push(new Request(entrada, init));
    return Promise.resolve(new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } }));
  };
  try {
    return { es: await enPausaGeneral(VENDEDOR), pedidas };
  } finally {
    globalThis.fetch = deAntes;
  }
}

Deno.test("enPausaGeneral lee solo el motivo de esa persona, con la llave de servicio", async () => {
  const { es, pedidas } = await preguntar(200, [{ suspendida_motivo: "pausa_general" }]);
  assert.equal(es, true);
  assert.deepEqual(pedidas.map((p) => [p.method, p.url, p.headers.get("apikey")]), [
    ["GET", `https://base.test/rest/v1/pagos_cuentas_vendedor?select=suspendida_motivo&user_id=eq.${VENDEDOR}`, "llave_falsa"],
  ]);
});

Deno.test("enPausaGeneral dice que no si la detuvo otra cosa, si no tiene cuenta o si no se puede leer", async () => {
  for (const suspendida_motivo of ["codigos_fallidos", "pausa_con_alerta", null]) {
    assert.equal((await preguntar(200, [{ suspendida_motivo }])).es, false, String(suspendida_motivo));
  }
  assert.equal((await preguntar(200, [])).es, false);
  assert.equal((await preguntar(500, { message: "sin base" })).es, false);
});
