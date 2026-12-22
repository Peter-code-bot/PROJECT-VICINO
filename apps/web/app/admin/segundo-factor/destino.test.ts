/**
 * A dónde vuelve el admin después de verificarse.
 *
 * El panel de métricas de producto ya se mudó una vez, de /admin a los
 * indicadores generales de /admin/estadisticas, y la pantalla del segundo
 * factor siguió mandando a /admin: con el código bueno se llegaba a una página
 * sin las métricas. Aquí se abre la página REAL del destino y se comprueba que
 * pinta el panel, y que el enlace al segundo factor sale solo cuando falta.
 *
 * Lo mismo con las páginas del panel cuyas acciones lo piden: avisan antes de
 * que alguien escriba nada, y se vuelve a la página de la que se salió.
 *
 *   cd apps/web && node --import tsx --test app/admin/segundo-factor/destino.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { RUTA_METRICAS_PRODUCTO, VUELTAS_AL_PANEL, type VueltaAlPanel } from "../../../lib/admin/segundo-factor";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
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

// ------------------------------------------- las paginas con acciones delicadas

const FILA = { id: "1", target_id: "2", reporter_id: "3", created_at: "2026-12-01T10:00:00Z", report: { id: "9", reporter_id: "3" } };

/** Abre la pagina REAL a la que vuelve `volver` y devuelve los avisos que pinta. */
async function avisosDe(volver: VueltaAlPanel, { aal = "aal1", rol = "admin", pendientes = [FILA], exige = true } = {}) {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "admin-1" },
    tablas: { user_roles: [{ role: rol }], disputes: pendientes, reports: pendientes, critical_reports: pendientes },
    rpc: { segundo_factor_exigido: () => ({ status: 200, body: exige }) },
  });
  const mfa = { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: aal }, error: null }) };
  const pagina = await cargarReal<Pagina>(`app${VUELTAS_AL_PANEL[volver]}/page.tsx`, {
    aislarEntrada: {
      reales: [
        "@/lib/auth/require-admin-page",
        "@/lib/auth/require-admin-or-moderator-page",
        "@/lib/admin/exigir-segundo-factor",
        "@/lib/admin/reporteros",
        "@/lib/admin/busqueda-usuarios",
        "@/types/database.types",
      ],
    },
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => ({ ...cliente, auth: { ...cliente.auth, mfa } }) },
      "@/lib/admin/usuarios-del-panel": { leerUsuariosDelPanel: async () => ({ ok: false }) },
      "@/lib/admin/cuentas-internas": { leerCuentasInternas: async () => ({ ok: false }) },
      // De lo oculto, solo restaurar una cuenta lo pide. Con alTope, su seccion sale aunque no haya ninguna.
      "@/lib/admin/contenido-oculto": {
        leerOcultos: async (tipo: string) => ({
          fallo: false,
          ocultos: tipo === "user" ? pendientes : [FILA],
          reservados: 0,
          alTope: true,
        }),
      },
      "@/components/admin/aviso-segundo-factor": { AvisoSegundoFactor: Aviso },
    },
  });
  return buscarElementos(await pagina.default({ searchParams: Promise.resolve({}) }), Aviso);
}

for (const volver of Object.keys(VUELTAS_AL_PANEL) as VueltaAlPanel[]) {
  test(`${VUELTAS_AL_PANEL[volver]}: avisa si falta el segundo factor, y el aviso trae de vuelta`, async () => {
    const avisos = await avisosDe(volver);
    assert.deepEqual(avisos.map((aviso) => aviso.props?.volver), [volver]);
    assert.ok(avisos[0]?.props?.children, "dice para que se pide");
    assert.equal((await avisosDe(volver, { aal: "aal2" })).length, 0);
    assert.equal((await avisosDe(volver, { exige: false })).length, 0, "si no se exige, la pagina se ve como siempre");
  });
}

test("no se avisa a quien modera, que no suspende cuentas, ni donde no hay nada pendiente", async () => {
  for (const volver of ["usuarios-reportados", "contenido-oculto"] as const) {
    assert.equal((await avisosDe(volver, { rol: "moderator" })).length, 0, volver);
  }
  for (const volver of ["disputas", "usuarios-reportados", "denuncias", "contenido-oculto"] as const) {
    assert.equal((await avisosDe(volver, { pendientes: [] })).length, 0, volver);
  }
});

test("el enlace del aviso lleva el nombre de la pagina, no su ruta", async () => {
  const Enlace = () => null;
  const { AvisoSegundoFactor } = await cargarReal<typeof import("../../../components/admin/aviso-segundo-factor")>(
    "components/admin/aviso-segundo-factor.tsx",
    { stubs: { "next/link": { default: Enlace } } },
  );
  const enlaces = (arbol: unknown) => buscarElementos(arbol, Enlace).map((enlace) => enlace.props?.href);
  assert.deepEqual(enlaces(AvisoSegundoFactor({})), ["/admin/segundo-factor"]);
  assert.deepEqual(enlaces(AvisoSegundoFactor({ volver: "disputas", children: "Para resolver" })), [
    "/admin/segundo-factor?volver=disputas",
  ]);
});

test("la pantalla vuelve a donde dice la direccion si esta en la lista; si no, a las metricas", async () => {
  const Pantalla = () => null;
  const { cliente } = crearSupabaseFalso({ usuario: { id: "admin-1" }, tablas: { user_roles: [{ role: "admin" }] } });
  const pagina = await cargarReal<Pagina>("app/admin/segundo-factor/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/admin/segundo-factor/segundo-factor": { SegundoFactor: Pantalla },
    },
  });
  for (const [direccion, esperado] of [
    [{ volver: "disputas" }, "/admin/disputes"],
    [{ volver: "https://otro.example" }, RUTA_METRICAS_PRODUCTO],
    [{}, RUTA_METRICAS_PRODUCTO],
  ] as Array<[Record<string, string>, string]>) {
    const arbol = await pagina.default({ searchParams: Promise.resolve(direccion) });
    assert.deepEqual(buscarElementos(arbol, Pantalla).map((pantalla) => pantalla.props?.destino), [esperado]);
  }
});
