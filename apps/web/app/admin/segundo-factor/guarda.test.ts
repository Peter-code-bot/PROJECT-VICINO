/**
 * La página del segundo factor es solo para admins, igual que el resto de
 * /admin: comprueba el rol ella misma (requireAdminPage) porque el guard del
 * layout no corre en una navegación RSC parcial. Sin sesión, sin ningún rol o
 * con la consulta del rol rota: 404, y la pantalla no se pinta. Que un
 * moderador tampoco entre lo prueba app/admin/pages-rsc-guards.test.ts (aquí el
 * Supabase falso no aplica los filtros de la consulta).
 *
 *   cd apps/web && node --import tsx --test app/admin/segundo-factor/guarda.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };

/** Sustituye a la pantalla de cliente: aquí solo importa si la página la pinta. */
function Pantalla() {
  return null;
}

const NO_ENCONTRADO = /NEXT_NOT_FOUND/;

async function pintar(opciones: { usuario: OpcionesSupabaseFalso["usuario"]; roles?: Fila[]; errores?: OpcionesSupabaseFalso["errores"] }) {
  const { cliente } = crearSupabaseFalso({ usuario: opciones.usuario, tablas: { user_roles: opciones.roles ?? [] }, errores: opciones.errores });
  const pagina = await cargarReal<Pagina>("app/admin/segundo-factor/page.tsx", {
    stubs: {
      "next/navigation": {
        notFound: () => {
          throw new Error("NEXT_NOT_FOUND");
        },
      },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/admin/segundo-factor/segundo-factor": { SegundoFactor: Pantalla },
    },
  });
  return pagina.default({ searchParams: Promise.resolve({}) });
}

test("un admin ve la pantalla del segundo factor", async () => {
  const arbol = await pintar({ usuario: { id: "admin-1" }, roles: [{ role: "admin" }] });
  assert.equal(buscarElementos(arbol, Pantalla).length, 1);
});

test("sin ningun rol: 404", async () => {
  await assert.rejects(pintar({ usuario: { id: "vendedor-1" }, roles: [] }), NO_ENCONTRADO);
});

test("sin sesion: 404", async () => {
  await assert.rejects(pintar({ usuario: null, roles: [{ role: "admin" }] }), NO_ENCONTRADO);
});

test("si la consulta del rol falla, ante la duda: 404", async () => {
  await assert.rejects(
    pintar({
      usuario: { id: "admin-1" },
      roles: [{ role: "admin" }],
      errores: { user_roles: { status: 500, body: { code: "XX000", message: "fallo", details: null, hint: null } } },
    }),
    NO_ENCONTRADO,
  );
});
