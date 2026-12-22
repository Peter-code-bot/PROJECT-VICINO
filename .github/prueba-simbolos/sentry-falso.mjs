// Sentry de mentira: contesta lo justo para que sentry-cli suba y anota lo que recibe.
// TEMPORAL: se borra antes de dejar listo el PR. uso: sentry-falso.mjs <registro> [rechaza]
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import http from "node:http";
import { gunzipSync } from "node:zlib";

const [registro, modo] = process.argv.slice(2);
const PUERTO = 8787;
const trozos = new Map();
const sha1 = (datos) => createHash("sha1").update(datos).digest("hex");

/** Las partes de un formulario: nombre de archivo y contenido. */
function partes(cuerpo, tipo) {
  const borde = Buffer.from(`--${/boundary="?([^";]+)/.exec(tipo)?.[1]}`);
  const salida = [];
  for (let i = cuerpo.indexOf(borde); i !== -1; ) {
    const fin = cuerpo.indexOf(borde, i + borde.length);
    if (fin === -1) break;
    const parte = cuerpo.subarray(i + borde.length + 2, fin - 2);
    const corte = parte.indexOf("\r\n\r\n");
    const cabecera = parte.subarray(0, corte).toString("utf8");
    salida.push({ campo: /name="([^"]*)"/.exec(cabecera)?.[1], archivo: /filename="([^"]*)"/.exec(cabecera)?.[1], datos: parte.subarray(corte + 4) });
    i = fin;
  }
  return salida;
}

http.createServer(async (req, res) => {
  const recibido = [];
  for await (const trozo of req) recibido.push(trozo);
  const cuerpo = Buffer.concat(recibido);
  const ruta = req.url.split("?")[0];
  const anotar = (extra = {}) => appendFileSync(registro, `${JSON.stringify({ metodo: req.method, ruta, token: req.headers.authorization, bytes: cuerpo.length, ...extra })}\n`);
  const contestar = (estado, datos) => {
    res.writeHead(estado, { "content-type": "application/json" });
    res.end(JSON.stringify(datos));
  };

  if (modo === "rechaza") {
    anotar();
    return contestar(401, { detail: "Invalid token" });
  }
  if (ruta.endsWith("/chunk-upload/")) {
    anotar();
    return contestar(200, {
      url: `http://127.0.0.1:${PUERTO}/trozos`, chunkSize: 8388608, chunksPerRequest: 64, maxFileSize: 2147483648,
      maxRequestSize: 33554432, concurrency: 1, hashAlgorithm: "sha1", compression: ["gzip"],
      accept: ["debug_files", "release_files", "pdbs", "sources", "bcsymbolmaps", "portablepdbs", "artifact_bundles", "artifact_bundles_v2", "proguard"],
    });
  }
  if (ruta === "/trozos") {
    const llegan = partes(cuerpo, req.headers["content-type"] ?? "").map(({ campo, datos }) => (campo === "file_gzip" ? gunzipSync(datos) : datos));
    llegan.forEach((datos) => trozos.set(sha1(datos), datos));
    anotar({ trozos: llegan.length });
    return contestar(200, {});
  }
  if (ruta.endsWith("/files/difs/assemble/")) {
    const pedido = JSON.parse(cuerpo.toString("utf8"));
    const respuesta = Object.entries(pedido).map(([suma, archivo]) => {
      const faltan = archivo.chunks.filter((trozo) => !trozos.has(trozo));
      if (faltan.length > 0) return [suma, { state: "not_found", missingChunks: faltan }];
      const entero = Buffer.concat(archivo.chunks.map((trozo) => trozos.get(trozo)));
      anotar({ archivo: archivo.name, id: archivo.debug_id, bytesDelArchivo: entero.length, sumaCorrecta: sha1(entero) === suma, empieza: entero.subarray(0, 60).toString("latin1") });
      return [suma, { state: "ok", missingChunks: [], dif: { id: "1", uuid: archivo.debug_id, debugId: archivo.debug_id, objectName: archivo.name, cpuName: "any", symbolType: "x", sha1: suma, size: entero.length, headers: { "Content-Type": "application/octet-stream" }, dateCreated: "2026-12-22T00:00:00Z", data: { type: "dbg", features: ["debug"] } } }];
    });
    return contestar(200, Object.fromEntries(respuesta));
  }
  if (ruta.endsWith("/files/dsyms/")) {
    anotar({ zip: partes(cuerpo, req.headers["content-type"] ?? "").map(({ datos }) => [...new Set(datos.toString("latin1").match(/proguard\/[0-9a-f-]{36}\.txt/g) ?? [])]).flat() });
    return contestar(200, []);
  }
  anotar();
  return contestar(200, {});
}).listen(PUERTO, "127.0.0.1", () => process.stdout.write(`sentry falso en ${PUERTO}${modo ? ` (${modo})` : ""}\n`));
