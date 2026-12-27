/**
 * Los guiones sueltos que escriben con la llave maestra: contra produccion se niegan aunque se les
 * confirme, y en otra base piden la confirmacion. Se corre cada uno, sin red.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const WEB = path.resolve(__dirname, "..");
/** Los mismos nombres que tsconfig.json deja fuera: uno nuevo entra solo a esta prueba. */
const GUIONES = readdirSync(WEB).filter((nombre) => /^(?:seed|fix|update|clean)-.*\.ts$/.test(nombre));

const PRODUCCION = "https://oxxdkwywprkfghhbnoto.supabase.co";
const OTRA = "https://base-de-prueba.invalid";
const SALIO = "SALIO A LA RED";
/** Lo primero que el guion quiera mandar lo delata, y ahi termina. */
const SIN_RED = `data:text/javascript,${encodeURIComponent(`globalThis.fetch = () => { console.error("${SALIO}"); process.exit(9); };`)}`;

function correr(guion: string, base: string, confirma: "" | "si"): Promise<{ codigo: number | null; salida: string }> {
  return new Promise((listo, fallo) => {
    const proceso = spawn(process.execPath, ["--import", "tsx", "--import", SIN_RED, guion], {
      cwd: WEB,
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "falsa",
        VICINO_CONFIRMO_ESCRITURA: confirma,
        VICINO_CONFIRMO_BORRADO: confirma,
      },
    });
    let salida = "";
    for (const flujo of [proceso.stdout, proceso.stderr]) flujo.on("data", (trozo: Buffer) => { salida += trozo.toString(); });
    proceso.on("error", fallo);
    proceso.on("close", (codigo) => listo({ codigo, salida }));
  });
}

test("estan los siete que siembran o corrigen y el que borra", () => {
  assert.ok(GUIONES.length >= 8, GUIONES.join(", "));
});

for (const guion of GUIONES) {
  test(`${guion}: en produccion no escribe ni confirmado; en otra base, solo confirmado`, async () => {
    const [enProduccion, sinConfirmar, confirmado] = await Promise.all([correr(guion, PRODUCCION, "si"), correr(guion, OTRA, ""), correr(guion, OTRA, "si")]);
    assert.equal(enProduccion.codigo, 1, enProduccion.salida);
    assert.match(enProduccion.salida, /no corre contra produccion/);
    assert.equal(sinConfirmar.codigo, 1, sinConfirmar.salida);
    assert.match(sinConfirmar.salida, /VICINO_CONFIRMO_(?:ESCRITURA|BORRADO)=si/);
    for (const { salida } of [enProduccion, sinConfirmar]) assert.ok(!salida.includes(SALIO), salida);
    // Con las dos cosas en orden si trabaja: el candado no lo dejo inservible.
    assert.ok(confirmado.salida.includes(SALIO), confirmado.salida);
  });
}
