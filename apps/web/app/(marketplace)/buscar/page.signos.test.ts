/**
 * Lo que se escribe en el buscador se compara tal cual, sin distinguir acentos ni
 * mayúsculas. Para ignorar los acentos se cambiaba cada vocal por el comodín «_»:
 * sin ubicación guardada, «auto» traía 22 publicaciones y solo una lo decía. Y un
 * «%» valía por cualquier texto al buscar vendedores.
 *
 * También vigila los signos del filtro .or() de PostgREST: una coma separa
 * condiciones y un paréntesis las cierra, así que el término va entre comillas.
 *
 * Corre las páginas y el gancho reales con supabase-js de verdad. Aquí se lee el
 * filtro que sale como lo lee PostgREST y se aplica como lo aplica Postgres.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Peticion } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<{ q: string }> }) => Promise<unknown> };
type Condicion = { columna: string; operador: string; patron: string };

const REALES = ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/catalogo/estado-consulta", "@/lib/precio/leer-unidades", "@/lib/university", "@/lib/perfil/filtro-de-personas"];
const sinComillas = (valor: string) => (valor.startsWith('"') ? valor.slice(1, -1).replace(/\\(.)/g, "$1") : valor);

/** Las condiciones de un .or() sin grupos. Donde algo no encaja, PostgREST rechaza el filtro o deja de leerlo. */
function condicionesDe(or: string): Condicion[] {
  const condicion = /([a-z_]+)\.(ilike|imatch)\.("(?:[^"\\]|\\.)*"|[^,)]*)(?:,|$)/y;
  const texto = or.slice(1, -1);
  const leidas: Condicion[] = [];
  while (condicion.lastIndex < texto.length) {
    const partes = condicion.exec(texto);
    assert.ok(partes, `PostgREST no lee entero ${or}`);
    leidas.push({ columna: partes[1] ?? "", operador: partes[2] ?? "", patron: sinComillas(partes[3] ?? "") });
  }
  return leidas;
}

/** ILIKE con sus comodines, o una expresión regular sin distinguir mayúsculas. */
function encuentra({ operador, patron }: Condicion, texto: string): boolean {
  if (operador === "imatch") return new RegExp(patron, "iu").test(texto);
  const literal = (signo: string) => signo.replace(/[\\^$.|?*+()[\]{}/]/g, "\\$&");
  const partes = patron.match(/\\[\s\S]|[\s\S]/gu) ?? [];
  const like = partes.map((p) => (p === "%" ? "[\\s\\S]*" : p === "_" ? "[\\s\\S]" : literal(p.length > 1 ? p.slice(1) : p)));
  return new RegExp(`^${like.join("")}$`, "iu").test(texto);
}

const filtroDe = (peticiones: readonly Peticion[], recurso: string, parametro: string) => {
  const consulta = peticiones.find((peticion) => peticion.recurso === recurso);
  assert.ok(consulta, `consulta ${recurso}`);
  return new URL(consulta.url).searchParams.get(parametro) ?? "";
};

/** Los nombres que mira la búsqueda de personas: el de la tienda y el propio. */
const nombresDe = (or: string): Condicion[] =>
  [...or.matchAll(/\b(nombre_negocio|nombre)\.(ilike|imatch)\.("(?:[^"\\]|\\.)*")/g)]
    .map(([, columna = "", operador = "", patron = ""]) => ({ columna, operador, patron: sinComillas(patron) }));

async function abrir(pagina: string, texto: string): Promise<readonly Peticion[]> {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null });
  const { default: Buscar } = await cargarReal<Pagina>(pagina, {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/session-auth": { usuarioOInvitado: async () => null },
      "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
    },
    aislarEntrada: { reales: REALES },
  });
  await Buscar({ searchParams: Promise.resolve({ q: texto }) });
  return peticiones;
}

/** Lo que se escribe, un texto que debe salir y otro que no. */
const BUSQUEDAS: readonly (readonly [texto: string, sale: string, noSale: string])[] = [
  ["mesa", "MESA de centro", "Masa para tamales"],
  ["auto", "Lavado de autos", "Postres y antojitos"],
  ["jamon", "Jamón serrano", "Jabón de coco"],
  ["JAMÓN", "jamon de pavo", "Jabón de coco"],
  ["crepe", "Crêpes dulces", "Carpeta escolar"],
  ["pina", "Piña colada", "Pinzas"],
  ["jia", "Jiā 360", "Joyería"],
  ["sao", "São Paulo", "Sal de grano"],
  ["mesa, silla", "Mesa, silla y banco", "Mesa sin silla"],
  ["maria perez", "María José Pérez", "Mariana Peralta"],
  // El teclado del teléfono deja un espacio al final.
  ["zafiro ", "Joyería Zafiro", "Zafir"],
  ["sillón (usado)", "Sillon (usado)", "Sillón usado"],
  ['monitor 24"', 'Monitor 24" LG', "Monitor 24 LG"],
  ["100% algodón", "Playera 100% algodon", "100 piezas de algodón"],
  ["%", "50% de descuento", "Mesa de centro"],
  ["a_b", "Clave A_B", "Clave a-b"],
  ["cable a\\b", "Cable A\\B", "Cable a/b"],
  ["c++", "Clases de C++", "Clases de C"],
];

for (const [texto, sale, noSale] of BUSQUEDAS) {
  test(`«${texto}» encuentra «${sale}» y no «${noSale}»`, async () => {
    const peticiones = await abrir("app/(marketplace)/buscar/page.tsx", texto);
    const productos = condicionesDe(filtroDe(peticiones, "products_services", "or"));
    const vendedores = nombresDe(filtroDe(peticiones, "profiles", "or"));
    assert.deepEqual(productos.map(({ columna }) => columna), ["titulo", "descripcion"]);
    assert.deepEqual(vendedores.map(({ columna }) => columna), ["nombre_negocio", "nombre"]);
    for (const condicion of [...productos, ...vendedores]) {
      assert.equal(encuentra(condicion, sale), true, `${condicion.columna} encuentra «${sale}»`);
      assert.equal(encuentra(condicion, noSale), false, `${condicion.columna} no trae «${noSale}»`);
    }
  });
}

test("«%» no lista a todas las personas en la búsqueda de usuarios", async () => {
  const personas = nombresDe(filtroDe(await abrir("app/(marketplace)/buscar/usuarios/page.tsx", "%"), "profiles", "or"));
  assert.deepEqual(personas.map((condicion) => encuentra(condicion, "Ana Prueba")), [false, false]);
});

test("las sugerencias al escribir solo traen lo que lo dice", async () => {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null });
  const { useSearchSuggestions } = await cargarReal<{ useSearchSuggestions: (texto: string) => unknown }>("hooks/use-search-suggestions.ts", {
    stubs: {
      react: { useState: (inicial: unknown) => [inicial, () => {}], useEffect: (efecto: () => void) => { efecto(); } },
      "@/lib/supabase/client": { createClient: () => cliente },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/perfil/filtro-de-personas"] },
  });
  useSearchSuggestions("auto");
  await new Promise((listo) => setTimeout(listo, 400));
  assert.match(filtroDe(peticiones, "profiles", "or"), /username\.imatch\."\^auto"/, "y a quien tiene ese ID");
  const [, operador = "", patron = ""] = /^(ilike|imatch)\.([\s\S]*)$/.exec(filtroDe(peticiones, "products_services", "titulo")) ?? [];
  for (const condicion of [{ columna: "titulo", operador, patron }, ...nombresDe(filtroDe(peticiones, "profiles", "or"))]) {
    assert.equal(encuentra(condicion, "Lavado de Autos"), true);
    assert.equal(encuentra(condicion, "Postres y antojitos"), false);
  }
});

test("un texto larguísimo no hace una dirección que la base rechace", async () => {
  const peticiones = await abrir("app/(marketplace)/buscar/page.tsx", "á".repeat(1000));
  for (const { url } of peticiones) assert.ok(url.length < 8000, `${url.length} caracteres`);
});
