/**
 * El perfil enseñaba 10 reseñas de cada lado y no decía que había más.
 * «Ver más» trae las siguientes 10, por fecha, sin repetir ni saltarse ninguna.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";
import { leerResenas, leerResenasDelPerfil, type CursorDeResena } from "./resenas";

const PERSONA = "50000000-0000-4000-8000-000000000001";
interface Resena { id: string; created_at: string }
type Cliente = Parameters<typeof leerResenas>[0];

const idDe = (numero: number) => `60000000-0000-4000-8000-${String(numero).padStart(12, "0")}`;
/** `cuantas` reseñas, de la mas vieja a la mas nueva. De la 11 a la 14 llegaron en el mismo instante. */
const crear = (cuantas: number): Resena[] => Array.from({ length: cuantas }, (_, i) => ({
  id: idDe(i), created_at: `2026-11-${String(i >= 11 && i <= 14 ? 11 : i + 1).padStart(2, "0")}T18:00:00.123456+00:00`,
}));
const nuevasPrimero = (a: Resena, b: Resena) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);

/** Una tabla de reseñas que ordena, corta y entiende el cursor, como PostgREST. */
function tabla(filas: Resena[]) {
  const fallos: RespuestaFalsa[] = [];
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    alPedir: ({ url }) => {
      const fallo = fallos.shift();
      if (fallo) return fallo;
      const pedido = new URL(url).searchParams;
      assert.equal(pedido.get("order"), "created_at.desc.nullslast,id.desc");
      const cursor = pedido.get("or")?.match(/^\(created_at\.lt\."([^"]+)",and\(created_at\.eq\."([^"]+)",id\.lt\.([\w-]+)\)\)$/);
      if (pedido.has("or")) assert.ok(cursor && cursor[1] === cursor[2], `cursor que PostgREST no entiende: ${pedido.get("or")}`);
      const siguen = cursor
        ? filas.filter((r) => r.created_at < cursor[1]! || (r.created_at === cursor[1] && r.id < cursor[3]!))
        : filas;
      return { status: 200, body: [...siguen].sort(nuevasPrimero).slice(0, Number(pedido.get("limit"))) };
    },
  });
  return { cliente: cliente as unknown as Cliente, peticiones, fallos };
}

async function todas(cliente: Cliente, entrePaginas: () => void = () => undefined) {
  const paginas: string[][] = [];
  let cursor: CursorDeResena | null = null;
  do {
    const pagina: Awaited<ReturnType<typeof leerResenas>> = await leerResenas(cliente, { persona: PERSONA, lado: "buyer_to_seller", cursor });
    paginas.push(pagina.resenas.map(({ id }) => id));
    cursor = pagina.siguiente;
    entrePaginas();
  } while (cursor);
  return paginas;
}

test("de 10 en 10, por fecha, sin repetir ni saltarse ninguna aunque varias sean del mismo instante", async () => {
  const filas = crear(25);
  const paginas = await todas(tabla(filas).cliente);
  assert.deepEqual(paginas.map(({ length }) => length), [10, 10, 5]);
  assert.deepEqual(paginas.flat(), [...filas].sort(nuevasPrimero).map(({ id }) => id));
});

test("con 10 justas no se ofrece una página vacía", async () => {
  assert.deepEqual((await todas(tabla(crear(10)).cliente)).map(({ length }) => length), [10]);
  assert.deepEqual((await todas(tabla([]).cliente)).map(({ length }) => length), [0]);
});

test("una reseña que llega mientras alguien lee no hace repetir otra", async () => {
  const filas = crear(12);
  let llego = false;
  const paginas = await todas(tabla(filas).cliente, () => {
    if (!llego) filas.push({ id: idDe(99), created_at: "2026-12-01T00:00:00+00:00" });
    llego = true;
  });
  assert.equal(new Set(paginas.flat()).size, 12);
  assert.equal(paginas.flat().length, 12);
});

test("el perfil dice cuántas hay, no cuántas cargó", async () => {
  const { cliente } = crearSupabaseFalso({ usuario: null, tablas: { reviews: crear(23).map((r) => ({ ...r })) } });
  const { reviewsAsSeller, reviewsAsBuyer, masResenas } = await leerResenasDelPerfil(cliente as unknown as Cliente, PERSONA);
  assert.deepEqual([reviewsAsSeller.length, reviewsAsBuyer.length, masResenas.total], [10, 10, 46]);
  assert.equal(masResenas.persona, PERSONA);
});

test("si la lectura falla, lanza: el perfil lo dice en vez de quedarse sin reseñas", async () => {
  const { cliente, fallos } = tabla(crear(3));
  fallos.push({ status: 500, body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null } });
  await assert.rejects(leerResenas(cliente, { persona: PERSONA, lado: "buyer_to_seller" }), /statement timeout/);
});

async function grupo(filas: Resena[]) {
  const pintor = pintorDeCliente();
  const base = tabla(filas);
  const { resenas, siguiente } = await leerResenas(base.cliente, { persona: PERSONA, lado: "buyer_to_seller" });
  const { GrupoDeResenas } = await cargarReal<Record<"GrupoDeResenas", (props: object) => unknown>>("app/(marketplace)/perfil/profile-tabs.tsx", {
    stubs: {
      react: { ...pintor.react, useCallback: (hacer: unknown) => hacer },
      "@sentry/nextjs": { ...sentryEspia(), getClient: () => undefined },
      "@/lib/supabase/client": { createClient: () => base.cliente },
    },
    aislarEntrada: { reales: ["@/hooks/use-infinite-cursor", "@/lib/perfil/cargar-mas-resenas", "@/lib/perfil/resenas"] },
  });
  const pintado = pintor.montar(GrupoDeResenas, { lado: "buyer_to_seller", resenas, persona: PERSONA, siguiente, currentUserId: null });
  const enPantalla = () => ((pintado.arbol() as { props: { children: [Array<{ props: { r: Resena } }>] } }).props.children[0]).map(({ props }) => props.r.id);
  return { ...pintado, enPantalla, texto: () => textoDe(pintado.arbol()), fallos: base.fallos };
}

test("«Ver más» agrega las siguientes y se va cuando ya no hay", async () => {
  const filas = crear(15);
  const lista = await grupo(filas);
  assert.equal(lista.enPantalla().length, 10);
  await lista.tocar("Ver más reseñas como vendedor");
  assert.deepEqual(lista.enPantalla(), [...filas].sort(nuevasPrimero).map(({ id }) => id));
  assert.deepEqual(lista.botones(), []);
});

test("si las siguientes no cargan se dice, lo leído se queda y se puede reintentar", async () => {
  const lista = await grupo(crear(15));
  lista.fallos.push({ status: 500, body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null } });
  await lista.tocar("Ver más reseñas como vendedor");
  assert.match(lista.texto(), /No pudimos cargar más reseñas\. Intenta de nuevo\./);
  assert.equal(lista.enPantalla().length, 10);
  await lista.tocar("Reintentar: ver más reseñas como vendedor");
  assert.equal(lista.enPantalla().length, 15);
  assert.doesNotMatch(lista.texto(), /No pudimos/);
});
