/**
 * A dónde vuelve el admin después de verificarse.
 *
 * El panel de métricas de producto ya se mudó una vez, de /admin a los
 * indicadores generales de /admin/estadisticas, y la pantalla del segundo
 * factor siguió mandando a /admin: con el código bueno se llegaba a una página
 * sin las métricas. Aquí se abre la página REAL del destino y se comprueba que
 * pinta el panel, y que el enlace al segundo factor sale solo cuando falta.
 *
 *   cd apps/web && node --import tsx --test app/admin/segundo-factor/destino.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { RUTA_METRICAS_PRODUCTO } from "../../../lib/admin/segundo-factor";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };

const destino = new URL(RUTA_METRICAS_PRODUCTO, "https://admin.test");

/** Sustituyen al panel y al enlace: aquí solo importa si la página los pinta. */
function Panel() {
  return null;
}
function Aviso() {
  return null;
}

async function abrirDestino(comportamiento: { estado: string }) {
  const { cliente } = crearSupabaseFalso({ usuario: { id: "admin-1" }, tablas: { user_roles: [{ role: "admin" }] } });
  const pagina = await cargarReal<Pagina>(`app${destino.pathname}/page.tsx`, {
    aislarEntrada: {
      reales: [
        "@/lib/auth/require-admin-page",
        "@/lib/admin/activacion-panel",
        "@/lib/admin/estadisticas-catalogo",
        "@/lib/admin/recorrido-compra-panel",
        "@/lib/admin/respuesta-consultas-panel",
        "@/lib/metricas/read-report",
      ],
    },
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/metricas/read-report.server": { loadBehaviorReport: async () => comportamiento },
      "@/components/metricas/behavior-panel": { BehaviorPanel: Panel },
      "@/components/admin/aviso-segundo-factor": { AvisoSegundoFactor: Aviso },
    },
  });
  return pagina.default({ searchParams: Promise.resolve(Object.fromEntries(destino.searchParams)) });
}

test("con la sesion verificada, el destino pinta el panel de metricas y ya no pide el segundo factor", async () => {
  const arbol = await abrirDestino({ estado: "disponible" });
  const paneles = buscarElementos(arbol, Panel);
  assert.equal(paneles.length, 1);
  assert.equal(paneles[0]?.props?.scope, "admin");
  assert.equal(buscarElementos(arbol, Aviso).length, 0);
});

test("si a la sesion le falta el segundo factor, esa misma pagina enlaza a la pantalla", async () => {
  const arbol = await abrirDestino({ estado: "requiere_verificacion" });
  assert.equal(buscarElementos(arbol, Panel).length, 1);
  assert.equal(buscarElementos(arbol, Aviso).length, 1);
});
