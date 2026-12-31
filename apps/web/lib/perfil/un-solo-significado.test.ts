/**
 * «Verificado» quiere decir una sola cosa en toda la app: el equipo revisó la
 * identificación de esa persona y la aprobó. Lo que se gana con actividad tiene
 * otros nombres. Se recorre el código para que una pantalla nueva no los mezcle.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { TRUST_LEVELS } from "@vicino/shared";

/** Lo que revisa solicitudes de identidad trata con las dos cosas por oficio. */
const COLA_DE_IDENTIDAD = "app/admin/verifications/";
/** Datos inventados y ayudas de las pruebas: no son pantallas. */
const DE_LAS_PRUEBAS = "lib/pruebas/";

const sinComentarios = (codigo: string) => codigo.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const archivos = ["app", "components", "hooks", "lib"].flatMap((carpeta) =>
  readdirSync(carpeta, { recursive: true, encoding: "utf8" })
    .map((ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`)
    .filter((ruta) => /\.tsx?$/.test(ruta) && !/\.test\.tsx?$/.test(ruta) && !ruta.startsWith(COLA_DE_IDENTIDAD) && !ruta.startsWith(DE_LAS_PRUEBAS))
    .map((ruta) => ({ ruta, codigo: sinComentarios(readFileSync(ruta, "utf8")) })));

const donde = (patron: RegExp) => archivos.filter(({ codigo }) => patron.test(codigo)).map(({ ruta }) => ruta).sort();

test("ningún nivel que se gane con actividad se llama «Verificado»", () => {
  assert.ok(archivos.length > 500, `solo se recorrieron ${archivos.length} archivos`);
  assert.deepEqual(Object.values(TRUST_LEVELS).filter(({ label }) => /verificad/i.test(label)), []);
});

test("el nivel guardado solo se interpreta en leerConfianza; las demás son tablas por nivel", () => {
  assert.deepEqual(donde(/["'`]verificado["'`]/), [
    "components/profile/trust-levels-modal.tsx",
    "components/profile/trust-progress-badge.tsx",
    "lib/perfil/confianza.ts",
  ]);
});

/** Leen el nivel y no lo enseñan. */
const NO_LO_ENSEÑAN: Record<string, number> = {
  "app/seller/layout.tsx": 1,
  // «Te sugerimos seguir»: solo foto, nombre y botón.
  "lib/home-session-data.ts": 1,
};

test("quien lee el nivel de una cuenta lee también si tiene la identidad aprobada", () => {
  const listas = archivos.flatMap(({ ruta, codigo }) =>
    [...codigo.matchAll(/\(([^()]*\btrust_level\b[^()]*)\)|["'`]([^"'`()]*\btrust_level\b[^"'`()]*)["'`]/g)]
      .map(([, enParentesis, suelta]) => ({ ruta, columnas: enParentesis ?? suelta ?? "" }))
      // Una lista de columnas: ni código entre dos comillas, ni el nombre suelto de la columna.
      .filter(({ columnas }) => columnas.includes(",") && /^[\s\w,:!*"'`]+$/.test(columnas) && !/["'`]trust_level["'`]/.test(columnas)));
  assert.ok(listas.length > 10, `solo se encontraron ${listas.length} lecturas`);
  const incompletas = listas.filter(({ columnas }) => !/\bis_verified\b/.test(columnas)).map(({ ruta }) => ruta);
  const cuentas = Object.fromEntries([...new Set(incompletas)].map((ruta) => [ruta, incompletas.filter((otra) => otra === ruta).length]));
  assert.deepEqual(cuentas, NO_LO_ENSEÑAN);
});

test("el morado es solo del sello y de donde se explica", () => {
  assert.deepEqual(donde(/#7A4FCC/i), ["components/profile/trust-levels-modal.tsx", "components/shared/sello-verificado.tsx"]);
});

test("la app no se da por verificada a sí misma ni a todos sus vendedores", () => {
  const pie = archivos.find(({ ruta }) => ruta === "components/layout/footer.tsx");
  assert.ok(pie);
  assert.doesNotMatch(pie.codigo, /verificad/i);
});
