/** El signed_request de Meta: cuál se cree y cuál no. Los secretos, las personas y las firmas son inventados. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { inspect } from "node:util";
import { cargarReal } from "../pruebas/cargar-real";
import { pedidoFirmado } from "../pruebas/pedido-firmado";

type AvisoFirmado = typeof import("./aviso-firmado");

const SECRETO = randomBytes(16).toString("hex");
const PERSONA = "900000000000009";
/** En segundos, como lo manda Meta. */
const FIRMADO = Math.floor(Date.now() / 1000);
const DATOS = { algorithm: "HMAC-SHA256", expires: FIRMADO + 3600, issued_at: FIRMADO, user_id: PERSONA };
const LEIDO = { usuario: PERSONA, firmadoAt: new Date(FIRMADO * 1000) };

const abrir = async () => (await cargarReal<AvisoFirmado>("lib/redes/aviso-firmado.ts")).leerAvisoFirmado;
/** Ninguno de estos vale, y ninguno lanza. */
async function noVale(porque: "sin_firma" | "forma_inesperada", casos: Record<string, string>): Promise<void> {
  const leer = await abrir();
  for (const [que, pedido] of Object.entries(casos)) assert.equal(leer(pedido, SECRETO), porque, que);
}
/** Los mismos datos con algo cambiado, y bien firmados. */
const con = (cambio: Record<string, unknown>): string => pedidoFirmado({ ...DATOS, ...cambio }, SECRETO);

test("dice quién es y cuándo se firmó, con relleno o sin él", async () => {
  const leer = await abrir();
  // Tres largos seguidos: con cero, uno y dos «=» al final.
  for (const nota of ["", "a", "ab"]) {
    for (const relleno of [false, true]) {
      const pedido = pedidoFirmado({ ...DATOS, nota }, SECRETO, { relleno });
      assert.equal(pedido.includes("="), relleno);
      assert.deepEqual(leer(pedido, SECRETO), LEIDO, pedido);
    }
  }
});

test("la firma es del texto tal como llegó: con otro texto no vale, aunque diga lo mismo", async () => {
  const [conRelleno, sinRelleno] = [true, false].map((relleno) => pedidoFirmado({ ...DATOS, nota: "a" }, SECRETO, { relleno }).split("."));
  const mismosDatos = pedidoFirmado(JSON.stringify(DATOS, null, 1), SECRETO).split(".")[1];
  const [firma, datos] = pedidoFirmado(DATOS, SECRETO).split(".");
  await noVale("sin_firma", {
    "sin su relleno": `${conRelleno![0]}.${sinRelleno![1]}`,
    "con uno que no traía": `${sinRelleno![0]}.${conRelleno![1]}`,
    "el mismo JSON escrito de otra forma": `${firma}.${mismosDatos}`,
    "de otra persona": `${firma}.${con({ user_id: "900000000000008" }).split(".")[1]}`,
    "al revés": `${datos}.${firma}`,
  });
});

test("firmado con otro secreto, o con la firma tocada, no vale", async () => {
  const [firma = "", datos] = pedidoFirmado(DATOS, SECRETO).split(".");
  await noVale("sin_firma", {
    "otro secreto": pedidoFirmado(DATOS, randomBytes(16).toString("hex")),
    "una letra cambiada": `${firma.startsWith("A") ? "B" : "A"}${firma.slice(1)}.${datos}`,
    "cortada": `${firma.slice(0, -1)}.${datos}`,
    "más larga": `${firma}A.${datos}`,
    "en hexadecimal": `${Buffer.from(firma, "base64url").toString("hex")}.${datos}`,
    "vacía": `.${datos}`,
    "sin firma": String(datos),
  });
});

test("primero la firma: sin ella no se lee lo que trae", async (t) => {
  const leer = await abrir();
  const parse = t.mock.method(JSON, "parse");
  assert.equal(leer(pedidoFirmado(DATOS, "otro-secreto-cualquiera"), SECRETO), "sin_firma");
  assert.equal(parse.mock.callCount(), 0);
  assert.deepEqual(leer(pedidoFirmado(DATOS, SECRETO), SECRETO), LEIDO);
  assert.equal(parse.mock.callCount(), 1);
});

test("otro algoritmo no vale, aunque la firma cuadre", async () => {
  await noVale("forma_inesperada", Object.fromEntries(["HMAC-SHA1", "HMAC-SHA512", "none", "", null, undefined, ["HMAC-SHA256"]].map((algorithm) => [inspect(algorithm), con({ algorithm })])));
});

test("el usuario son solo cifras y viene como texto: como número ya habría perdido cifras", async () => {
  const mal = [900000000000009, "persona", "9000a", " 900000000000009", "900000000000009\n", "-90000000", "9.0e15", "1234", "9".repeat(33), "", null, undefined, [PERSONA], { id: PERSONA }, true];
  await noVale("forma_inesperada", Object.fromEntries(mal.map((user_id) => [inspect(user_id), con({ user_id })])));
  await noVale("forma_inesperada", { "un número que JSON no guarda entero": pedidoFirmado(JSON.stringify(DATOS).replace(`"${PERSONA}"`, "10210000000000000001"), SECRETO) });
});

test("sin una hora que se entienda no vale: con ella se sabe qué llaves ya existían", async () => {
  const mal = [undefined, null, 0, -FIRMADO, FIRMADO + 0.5, FIRMADO * 1000, 1e300, String(FIRMADO), new Date(FIRMADO * 1000).toISOString(), [FIRMADO], true];
  await noVale("forma_inesperada", Object.fromEntries(mal.map((issued_at) => [inspect(issued_at), con({ issued_at })])));
});

test("lo demás que traiga no importa: ni lo que no se conoce ni cuándo caduca", async () => {
  const leer = await abrir();
  for (const otro of [{ expires: 0 }, { expires: FIRMADO - 86_400 }, { expires: undefined }, { oauth_token: "x", page: { id: "1" }, user: null }]) {
    assert.deepEqual(leer(con(otro), SECRETO), LEIDO, inspect(otro));
  }
});

test("con basura contesta que no, y nunca lanza", async () => {
  const [firma, datos] = pedidoFirmado(DATOS, SECRETO).split(".");
  await noVale("sin_firma", {
    ...Object.fromEntries(["", ".", "..", "a.b", "undefined", "=.=", "ñ.🥐", "\u0000.\u0000", "a".repeat(8000), ".".repeat(8000), `${"A".repeat(43)}.`].map((malo) => [malo.slice(0, 20), malo])),
    "tres partes": `${firma}.${datos}.${datos}`,
    "un espacio delante": ` ${firma}.${datos}`,
    "un salto de línea al final": `${firma}.${datos}\n`,
    "base64 del otro": `${firma}.${datos}+/`,
    "tres de relleno": `${firma}.${datos}===`,
    "nada, bien firmado": pedidoFirmado("", SECRETO),
  });
  await noVale("forma_inesperada", {
    ...Object.fromEntries(["no es json", " ", "null", "[]", '"texto"', "12", "{}", "[".repeat(5000), `{"__proto__":${JSON.stringify(DATOS)}}`].map((texto) => [`firmado: ${texto.slice(0, 20)}`, pedidoFirmado(texto, SECRETO)])),
    "bytes que no son texto": pedidoFirmado(Buffer.from([0xff, 0xfe, 0x00]).toString("latin1"), SECRETO),
  });
});
