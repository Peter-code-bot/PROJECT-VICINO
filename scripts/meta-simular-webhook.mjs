#!/usr/bin/env node
/**
 * Manda a la ruta del webhook un mensaje de Instagram o de Messenger FIRMADO como lo
 * firmaria Meta (X-Hub-Signature-256 = sha256=HMAC-SHA256(cuerpo, App Secret)).
 *
 *   META_APP_SECRET=<app secret> node scripts/meta-simular-webhook.mjs \
 *     --url https://vicinomarket.com/api/webhooks/meta \
 *     [--red instagram|messenger] [--cuenta 100200300400500] [--de 8000000000000001] [--texto "Hola"]
 *
 * Comprueba, sin tocar Meta, que la ruta, el RPC y el secreto del Vault estan
 * alineados. `--cuenta` es el identificador de la pagina de Facebook (messenger) o de la
 * cuenta profesional (instagram):
 *   - Sin ella manda uno ficticio: la respuesta esperada es 200 {"ok":true,...,"sin_canal":1}
 *     y no se escribe en ninguna conversacion.
 *   - Con la de una cuenta conectada, el mensaje APARECE en la lista de ese negocio.
 *
 * El secreto se lee SOLO del entorno (META_APP_SECRET o, si no esta, WHATSAPP_APP_SECRET).
 * Nunca se imprime ni viaja por argumentos. Sale con 0 solo si la ruta respondio 200.
 */
import { createHmac, randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const leer = (nombre, porDefecto) => {
  const i = args.indexOf(nombre);
  return i >= 0 && args[i + 1] ? args[i + 1] : porDefecto;
};

const url = leer("--url", "http://localhost:3000/api/webhooks/meta");
const red = leer("--red", "instagram");
const cuenta = leer("--cuenta", "000000000000000");
const de = leer("--de", "8000000000000001");
const texto = leer("--texto", "Hola, es una prueba del webhook de VICINO.");
const secreto = process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET;

if (!secreto) {
  console.error("Falta META_APP_SECRET o WHATSAPP_APP_SECRET en el entorno (el App Secret de la app de Meta). No se manda nada.");
  process.exit(2);
}
if (!["instagram", "messenger"].includes(red) || ![cuenta, de].every((id) => /^[0-9]{5,32}$/.test(id))) {
  console.error("--red es instagram o messenger; --cuenta y --de son solo digitos.");
  process.exit(2);
}

const ahora = Date.now();
const cuerpo = JSON.stringify({
  object: red === "instagram" ? "instagram" : "page",
  entry: [
    {
      id: cuenta,
      time: ahora,
      messaging: [{ sender: { id: de }, recipient: { id: cuenta }, timestamp: ahora, message: { mid: `m_SIMULADO${randomUUID()}`, text: texto } }],
    },
  ],
});
const firma = "sha256=" + createHmac("sha256", secreto).update(cuerpo, "utf8").digest("hex");

const respuesta = await fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", "x-hub-signature-256": firma },
  body: cuerpo,
});
console.log(`HTTP ${respuesta.status} ${(await respuesta.text()).slice(0, 500)}`);
process.exit(respuesta.status === 200 ? 0 : 1);
