import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";

type PuertaPagina = typeof import("./require-admin-or-moderator-page");

const NOT_FOUND = new Error("NEXT_NOT_FOUND");

async function evaluar(
  roles: Fila[],
  usuario: { id: string } | null = { id: "staff-1" },
  errores?: Record<string, RespuestaFalsa>,
) {
  const { cliente } = crearSupabaseFalso({ usuario, tablas: { user_roles: roles }, errores });
  const modulo = await cargarReal<PuertaPagina>("lib/auth/require-admin-or-moderator-page.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": {
        notFound: () => {
          throw NOT_FOUND;
        },
      },
    },
  });
  return modulo.requireAdminOrModeratorPage();
}

test("sin sesion responde notFound", async () => {
  await assert.rejects(() => evaluar([{ role: "admin" }], null), /NEXT_NOT_FOUND/);
});

test("sin roles administrativos responde notFound", async () => {
  await assert.rejects(() => evaluar([]), /NEXT_NOT_FOUND/);
});

test("si falla la consulta a user_roles falla cerrado con notFound", async () => {
  await assert.rejects(
    () =>
      evaluar([{ role: "admin" }], { id: "staff-1" }, {
        user_roles: { status: 500, body: { code: "XX000", message: "fallo" } },
      }),
    /NEXT_NOT_FOUND/,
  );
});

test("solo moderator entra con isAdmin=false", async () => {
  const ctx = await evaluar([{ role: "moderator" }]);
  assert.equal(ctx.user.id, "staff-1");
  assert.equal(ctx.isAdmin, false);
});

test("admin o usuario con ambos roles entra con isAdmin=true", async () => {
  const soloAdmin = await evaluar([{ role: "admin" }]);
  assert.equal(soloAdmin.isAdmin, true);

  const dual = await evaluar([{ role: "moderator" }, { role: "admin" }]);
  assert.equal(dual.isAdmin, true);
});
