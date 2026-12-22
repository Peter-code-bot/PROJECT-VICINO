/**
 * La busqueda de usuarios, pagina a pagina.
 *
 * La lista se ordena por calificacion y casi todas las cuentas tienen la misma
 * (las nuevas, 0). Postgres no promete ningun orden entre filas empatadas, y
 * con LIMIT/OFFSET lo resuelve distinto en cada pagina: al pasar de pagina unas
 * personas salian dos veces y otras nunca. Aqui la pagina real corre contra un
 * PostgREST de mentira que ordena como se le pide y, entre empatadas, entrega
 * un orden distinto en cada pagina, que es lo que la base tiene permitido.
 *
 * Tambien: «volver» conserva lo buscado aunque lleve signos.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type Peticion, type RespuestaFalsa } from "../../../../lib/pruebas/supabase-falso";

type Parametros = { q?: string; page?: string };
type Pagina = { default: (props: { searchParams: Promise<Parametros> }) => Promise<unknown> };

interface Elemento { type: unknown; props: Record<string, unknown> }
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (!esElemento(nodo)) return [];
  return [nodo, ...elementos(nodo.props.children)];
}

async function abrir(parametros: Parametros, alPedir?: (peticion: Peticion) => RespuestaFalsa | undefined) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null, alPedir });
  const { default: Usuarios } = await cargarReal<Pagina>("app/(marketplace)/buscar/usuarios/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta"] },
  });
  const arbol = await Usuarios({ searchParams: Promise.resolve(parametros) });
  return { arbol, peticiones };
}

const deTipo = (arbol: unknown, nombre: string) => elementos(arbol).filter((e) => (e.type as { name?: string }).name === `Vacio(${nombre})`);

/** Los ids de las personas que pinta la pagina, en orden. */
const personasDe = (arbol: unknown) => elementos(arbol)
  .map((e) => e.props.href).filter((href): href is string => typeof href === "string" && href.startsWith("/vendedor/"))
  .map((href) => href.slice("/vendedor/".length));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** 120 cuentas: tres con calificacion y el resto, como casi todas las reales, en 0. */
const PERSONAS: Fila[] = Array.from({ length: 120 }, (_, i) => ({
  id: id(i + 1), nombre: `Persona ${i + 1}`, avatar_url: null, trust_level: "nuevo",
  average_rating: i < 3 ? 5 - i * 0.5 : 0, reviews_count: i < 3 ? 4 : 0, es_vendedor: false, seller_type: null, nombre_negocio: null,
}));

/**
 * Contesta como PostgREST: ordena por lo que diga `order`, y las filas que
 * siguen empatadas despues de aplicar TODO el orden pedido las entrega en un
 * orden que depende de la pagina.
 */
function postgrest(peticion: Peticion): RespuestaFalsa | undefined {
  if (peticion.recurso !== "profiles" || peticion.metodo !== "GET") return undefined;
  const url = new URL(peticion.url);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? PERSONAS.length);
  const claves = (url.searchParams.get("order") ?? "").split(",").filter(Boolean).map((clave) => {
    const [columna = "", ...resto] = clave.split(".");
    return { columna, desc: resto.includes("desc") };
  });
  const comparar = (a: Fila, b: Fila) => {
    for (const { columna, desc } of claves) {
      const [x, y] = [a[columna] as string | number, b[columna] as string | number];
      if (x !== y) return (x < y ? -1 : 1) * (desc ? -1 : 1);
    }
    return 0;
  };
  // Lo que queda empatado sale segun la pagina: del derecho en unas, del reves en otras.
  const libre = (a: Fila, b: Fila) => ((offset / limit) % 2 === 0 ? 1 : -1) * String(a.nombre).localeCompare(String(b.nombre));
  const filas = [...PERSONAS].sort((a, b) => comparar(a, b) || libre(a, b));
  return { status: 200, body: filas.slice(offset, offset + limit) };
}

test("pasar de pagina no repite ni se salta a nadie, aunque casi todos empaten en calificacion", async () => {
  const vistas: string[] = [];
  for (let pagina = 1; pagina <= 6; pagina += 1) {
    const { arbol } = await abrir({ page: String(pagina) }, postgrest);
    const personas = personasDe(arbol);
    assert.equal(personas.length, 20, `la pagina ${pagina} trae ${personas.length} personas`);
    vistas.push(...personas);
  }
  const repetidas = vistas.filter((persona, i) => vistas.indexOf(persona) !== i);
  assert.deepEqual(repetidas, [], `${repetidas.length} personas salen en dos paginas`);
  assert.equal(new Set(vistas).size, PERSONAS.length, "hay personas que no salen en ninguna pagina");
  // Los mejor calificados siguen primero: el desempate no cambia el criterio.
  assert.deepEqual(vistas.slice(0, 3), [id(1), id(2), id(3)]);
});

test("una cuenta sin calificacion no se pone por delante de las calificadas", async () => {
  const { peticiones } = await abrir({}, postgrest);
  const orden = new URL(peticiones.find((p) => p.recurso === "profiles")!.url).searchParams.get("order") ?? "";
  assert.match(orden.split(",")[0] ?? "", /^average_rating\.desc\.nullslast$/, `orden pedido: ${orden}`);
});

test("«volver» conserva lo buscado aunque lleve signos", async () => {
  const { arbol } = await abrir({ q: "pan & café #1" }, postgrest);
  const [volver] = deTipo(arbol, "BotonRegresar");
  assert.ok(volver, "la pagina ya no pinta el boton de volver");
  const destino = new URL(String(volver.props.href), "https://vicino.invalid");
  assert.equal(destino.pathname, "/buscar");
  assert.equal(destino.searchParams.get("q"), "pan & café #1", `volvia a ${String(volver.props.href)}`);
  assert.equal(destino.hash, "");
});

test("«volver» sin busqueda va al buscador, sin un q vacio", async () => {
  const { arbol } = await abrir({}, postgrest);
  assert.equal(deTipo(arbol, "BotonRegresar")[0]?.props.href, "/buscar");
});

test("los enlaces de las paginas conservan lo buscado", async () => {
  const { cliente } = crearSupabaseFalso({ usuario: null, tablas: { profiles: PERSONAS } });
  const { default: Usuarios } = await cargarReal<Pagina>("app/(marketplace)/buscar/usuarios/page.tsx", {
    stubs: { "@sentry/nextjs": sentryEspia(), "@/lib/supabase/server": { createClient: async () => cliente } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta"] },
  });
  const arbol = await Usuarios({ searchParams: Promise.resolve({ q: "pan & café", page: "2" }) });
  const enlaces = elementos(arbol).map((e) => e.props.href).filter((href): href is string => typeof href === "string" && href.startsWith("/buscar/usuarios"));
  const destinos = enlaces.map((href) => new URL(href, "https://vicino.invalid"));
  assert.deepEqual(destinos.map((d) => [d.searchParams.get("q"), d.searchParams.get("page")]), [["pan & café", null], ["pan & café", "3"]], enlaces.join(" · "));
});
