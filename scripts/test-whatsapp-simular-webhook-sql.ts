// PostgreSQL en WASM, sin red de fuera, cuentas ni llaves reales.
//
// scripts/whatsapp-simular-webhook.mjs manda lo mismo que Meta: cada aviso del simulador, corrido como se corre a mano, entra a
// la base por la funcion del webhook y queda como debe.
//
//   pnpm exec tsx scripts/test-whatsapp-simular-webhook-sql.ts
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { conversacionesEn, type Suya } from "./lib/conversaciones-de-redes";
import { aplicar } from "./lib/pglite-moderacion";
import { cargarCofre, crearBaseDeRedes, lasQueSiguen, llamar, nuevaLlave, type Fila } from "./lib/pglite-redes";

const SECRETO = nuevaLlave();
let db: PGlite;
let r: ReturnType<typeof conversacionesEn>;
let ruta: Server;
let suya: Suya;

before(async () => {
  db = await crearBaseDeRedes();
  await db.query("insert into vault.secrets (name, secret) values ('meta_app_secret', $1), ('whatsapp_app_secret', $1)", [SECRETO]);
  for (const migracion of lasQueSiguen()) await aplicar(db, migracion);
  r = conversacionesEn(db, await cargarCofre(), SECRETO);
  suya = await r.conCuenta("whatsapp");
  // Como la ruta: la firma y el cuerpo tal cual, y la base decide.
  ruta = createServer((peticion, respuesta) => {
    const trozos: Buffer[] = [];
    peticion.on("data", (trozo: Buffer) => trozos.push(trozo));
    peticion.on("end", () => {
      llamar<Fila>(db, "anon", null, "ingerir_webhook_whatsapp", { p_firma: peticion.headers["x-hub-signature-256"], p_cuerpo: Buffer.concat(trozos).toString("utf8") })
        .then((resumen) => respuesta.end(JSON.stringify(resumen)), (error: Error) => respuesta.writeHead(500).end(error.message));
    });
  });
  await new Promise<void>((listo) => ruta.listen(0, "127.0.0.1", listo));
});
after(async () => {
  ruta?.closeAllConnections();
  ruta?.close();
  await db?.close();
});

/** Lo corre como a mano. Contesta con que codigo acabo, lo que imprimio y en que lo conto la base. */
async function simular(...argumentos: string[]) {
  const url = `http://127.0.0.1:${(ruta.address() as AddressInfo).port}/`;
  const { codigo, dijo } = await new Promise<{ codigo: number; dijo: string }>((listo) => {
    execFile(process.execPath, ["scripts/whatsapp-simular-webhook.mjs", "--url", url, "--phone-number-id", suya.cuenta.cuenta_id, ...argumentos],
      { env: { ...process.env, WHATSAPP_APP_SECRET: SECRETO } },
      (error, salida, errores) => listo({ codigo: error ? Number(error.code) : 0, dijo: salida + errores }));
  });
  assert.ok(!dijo.includes(SECRETO), "nunca imprime el secreto");
  const resumen = /HTTP 200 (\{.*\})/.exec(dijo)?.[1];
  const contados = resumen ? Object.entries(JSON.parse(resumen) as Fila).filter(([, cuantos]) => cuantos).map(([que]) => que).join() : null;
  return { codigo, dijo, contados, wamid: /wamid\.\w+/.exec(dijo)?.[0] ?? "" };
}
const elHilo = async () => (await r.mensajes(suya)).map(({ direccion, texto, editado_at }) => [direccion, texto, editado_at !== null]);

test("un mensaje, su edicion, la respuesta desde el telefono y la edicion de esa respuesta", async () => {
  const mensaje = await simular("--texto", "Quiero dos");
  assert.deepEqual([mensaje.codigo, mensaje.contados], [0, "nuevos"], mensaje.dijo);
  assert.ok(mensaje.wamid, "dice su id, para poder editarlo");

  const editado = await simular("--editar", mensaje.wamid, "--texto", "Quiero tres");
  assert.deepEqual([editado.codigo, editado.contados], [0, "editados"], editado.dijo);
  assert.deepEqual(await elHilo(), [["entrante", "Quiero tres", true]]);

  const respuesta = await simular("--desde-telefono", "--texto", "Van tres");
  assert.deepEqual([respuesta.codigo, respuesta.contados], [0, "ecos"], respuesta.dijo);
  const corregida = await simular("--desde-telefono", "--editar", respuesta.wamid, "--texto", "Van tres, a las 5");
  assert.deepEqual([corregida.codigo, corregida.contados], [0, "editados"], corregida.dijo);
  assert.deepEqual((await elHilo()).sort(), [["entrante", "Quiero tres", true], ["saliente", "Van tres, a las 5", true]]);
  await r.laConversacion(suya);
});

test("los avisos de estado siguen igual, y lo que no se entiende no se manda", async () => {
  const respuesta = await simular("--desde-telefono", "--texto", "Listo");
  assert.equal((await simular("--estado", `${respuesta.wamid}:delivered`)).contados, "estados");
  const antes = await elHilo();
  for (const mal of [["--editar"], ["--editar", "--texto", "Hola"], ["--estado", "wamid.X:delivered", "--editar", "wamid.X"], ["--estado", "wamid.X:delivered", "--desde-telefono"]]) {
    const { codigo, dijo } = await simular(...mal);
    assert.equal(codigo, 2, `${mal.join(" ")}: ${dijo}`);
    assert.doesNotMatch(dijo, /HTTP/);
  }
  assert.deepEqual(await elHilo(), antes);
});
