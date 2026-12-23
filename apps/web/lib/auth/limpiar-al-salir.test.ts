/**
 * En un teléfono prestado, después de cerrar sesión se quedaban la zona elegida, las zonas
 * recientes y lo último que se buscó: quien lo usara después lo encontraba.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { crearAlmacenFalso } from "../cuentas/pruebas-entorno";

const LOCALES = ["vicino_last_location", "vicino_recent_locations", "vicino:search-history"];
const COOKIES = ["vicino_location", "vicino_radius"];
const DE_LA_APP = "vicino:cuentas";
/** Lo que dos cuentas de este teléfono dejaron a medias en Publicar y al fundar una comunidad. */
const A_MEDIAS = ["vicino:publicar:ana", "vicino:publicar:beto", "vicino:fundar:ana", "vicino:fundar:beto"];

interface Telefono {
  /** Safari puede negar las cookies o el almacenamiento, cada uno por su lado. */
  sinCookies?: boolean;
  sinAlmacen?: boolean;
}

async function salir({ sinCookies = false, sinAlmacen = false }: Telefono = {}) {
  const cookies = new Map([["vicino_location", "19.040,-98.200"], ["vicino_radius", "10000"], ["tema", "oscuro"]]);
  const localStorage = crearAlmacenFalso();
  for (const clave of [...LOCALES, ...A_MEDIAS, DE_LA_APP]) localStorage.setItem(clave, "algo");
  localStorage.lanzar = sinAlmacen;
  const avisos: unknown[] = [];
  const { limpiarAlSalir } = await cargarReal<typeof import("./limpiar-al-salir")>("lib/auth/limpiar-al-salir.ts", {
    globales: {
      localStorage,
      window: { localStorage, dispatchEvent: (evento: CustomEvent) => avisos.push([evento.type, evento.detail]) },
      document: {
        get cookie() {
          if (sinCookies) throw new Error("cookies bloqueadas");
          return [...cookies].map(([clave, valor]) => `${clave}=${valor}`).join("; ");
        },
        set cookie(valor: string) {
          if (sinCookies) throw new Error("cookies bloqueadas");
          if (valor.includes("max-age=0")) cookies.delete(valor.split("=")[0]!);
        },
      },
    },
  });
  limpiarAlSalir();
  return { cookies: [...cookies.keys()], locales: [...localStorage.datos.keys()], avisos };
}

test("no queda ninguna de las cinco, lo demás no se toca, y la pantalla se entera", async () => {
  assert.deepEqual(await salir(), { cookies: ["tema"], locales: [DE_LA_APP], avisos: [["vicino_location_updated", null]] });
});

test("si las cookies no se dejan borrar, lo demás sí se borra", async () => {
  assert.deepEqual(await salir({ sinCookies: true }), { cookies: [...COOKIES, "tema"], locales: [DE_LA_APP], avisos: [] });
});

test("con el almacenamiento bloqueado no truena, y las cookies se borran", async () => {
  assert.deepEqual((await salir({ sinAlmacen: true })).cookies, ["tema"]);
});
