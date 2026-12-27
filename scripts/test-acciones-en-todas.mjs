/**
 * Toda acción de servidor que también atienda una ruta tiene que estar registrada en todas las pantallas. Next la manda a la
 * pantalla en la que se está cuando le toca salir; si esa no la tiene, se la pasa a la primera dirección que sí, y una ruta
 * no la corre: el mensaje que alguien mandó antes de salir del chat se pierde.
 *
 * Las registra apps/web/lib/net/acciones-en-todas.ts. Se mira en lo compilado porque es Next quien decide dónde queda cada una.
 *
 * node scripts/test-acciones-en-todas.mjs [app]   (la app ya compilada; por omisión, apps/web)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../apps/web"));
const leer = (archivo) => JSON.parse(readFileSync(path.join(app, ".next/server", archivo), "utf8"));

// La que sale cuando falla el marco mismo no lo usa, y desde ella no se manda nada.
const pantallas = Object.keys(leer("app-paths-manifest.json"))
  .filter((cual) => cual.endsWith("/page") && cual !== "/_global-error/page")
  .map((cual) => `app${cual}`);
const acciones = Object.values(leer("server-reference-manifest.json").node)
  .filter(({ workers }) => Object.keys(workers).some((donde) => donde.endsWith("/route")));

// Si Next cambia cómo lo escribe, que se note: sin acciones o sin pantallas, este resultado no diría nada.
assert.ok(pantallas.length > 50, `Solo encontré ${pantallas.length} pantallas en ${app}`);
for (const nombre of ["sendMessage", "publicarEnComunidad", "markAsRead"]) {
  assert.ok(acciones.some(({ exportedName }) => exportedName === nombre), `${nombre} no aparece entre las que atiende una ruta`);
}

const faltan = acciones.flatMap(({ exportedName, filename, workers }) => {
  const sin = pantallas.filter((pantalla) => !Object.hasOwn(workers, pantalla));
  return sin.length ? [`${exportedName}, de ${filename}, no está en ${sin.length} pantallas: ${sin.slice(0, 3).join(", ")}`] : [];
});
for (const falta of faltan) console.error(`FALLA ${falta}`);
assert.equal(faltan.length, 0, "Se perderían al salir desde ahí: agrega su archivo a apps/web/lib/net/acciones-en-todas.ts");
console.log(`PASA: las ${acciones.length} acciones que también atiende una ruta están en las ${pantallas.length} pantallas`);
