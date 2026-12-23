/**
 * La cola de disputas del panel. Quien borra su cuenta deja la disputa sin su id
 * (20261223233000_baja_conserva_disputas): el caso se queda para resolverlo.
 *
 *   cd apps/web && node --import tsx --test app/admin/disputes/page.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

const PERFIL = { es_vendedor: false, seller_type: null, nombre_negocio: null };
const DISPUTA: Fila = {
  id: "00000000-0000-4000-8000-000000000033",
  motivo: "No llegó",
  descripcion: "Pagué y no me entregaron nada",
  status: "open",
  created_at: "2026-12-21T18:00:00Z",
  reporter_id: "00000000-0000-4000-8000-000000000001",
  reported_id: "00000000-0000-4000-8000-000000000002",
  reporter: { ...PERFIL, nombre: "Quien Compra" },
  reported: { ...PERFIL, nombre: "Quien Vende" },
  sale_confirmations: { precio_acordado: 100, products_services: { titulo: "Bicicleta" } },
};

async function pintar(cambios: Fila = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "00000000-0000-4000-8000-000000000009" },
    tablas: { user_roles: [{ role: "admin" }], disputes: [{ ...DISPUTA, ...cambios }] },
  });
  const DisputeActions = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/admin/disputes/page.tsx", {
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/auth/require-admin-page"] },
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./dispute-actions": { DisputeActions },
    },
  });
  const arbol = await Pagina();
  return {
    texto: textoDe(arbol).replace(/\s+/g, " "),
    acciones: buscarElementos(arbol, DisputeActions).map((fila) => fila.props),
    columnas: new URL(peticiones.find((p) => p.recurso === "disputes")?.url ?? "").searchParams.get("select") ?? "",
  };
}

test("enseña quién reporta, a quién y sobre qué producto", async () => {
  const { texto, acciones } = await pintar();
  for (const dato of ["No llegó", "Pagué y no me entregaron nada", "Reporta: Quien Compra", "Reportado: Quien Vende", "Producto: Bicicleta"]) {
    assert.ok(texto.includes(dato), `falta «${dato}» en: ${texto}`);
  }
  assert.deepEqual(acciones, [{ id: DISPUTA.id }]);
});

test("si una de las dos personas borró su cuenta lo dice, y el caso se puede resolver", async () => {
  const sinReportar = await pintar({ reporter_id: null, reporter: null, sale_confirmations: null });
  assert.match(sinReportar.texto, /Reporta: Cuenta eliminada/);
  assert.match(sinReportar.texto, /Reportado: Quien Vende/);
  assert.doesNotMatch(sinReportar.texto, /Producto/);
  assert.deepEqual(sinReportar.acciones, [{ id: DISPUTA.id }]);

  const sinReportado = await pintar({ reported_id: null, reported: null, sale_confirmations: null });
  assert.match(sinReportado.texto, /Reporta: Quien Compra/);
  assert.match(sinReportado.texto, /Reportado: Cuenta eliminada/);
});

test("si la cuenta existe y su perfil no llegó, no la da por eliminada", async () => {
  const { texto, columnas } = await pintar({ reporter: null, reported: null });
  assert.match(texto, /Reporta: Usuario/);
  assert.match(texto, /Reportado: Usuario/);
  // Sin los dos ids no hay como distinguir un caso del otro.
  assert.match(columnas, /(^|,)reporter_id(,|$)/);
  assert.match(columnas, /(^|,)reported_id(,|$)/);
});
