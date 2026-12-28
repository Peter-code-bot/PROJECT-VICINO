import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import type { Fila } from "../../lib/pruebas/supabase-falso";

type PageFn = (props?: { searchParams?: Promise<Record<string, string | undefined>> }) => Promise<unknown>;
type LayoutFn = (props: { children: unknown }) => Promise<unknown>;

const REDIRECT_PREFIX = "NEXT_REDIRECT:";

function crearClienteConRolesFiltrados(
  roles: Fila[],
  usuario: { id: string } | null,
  tablasExtra: Record<string, Fila[]>,
) {
  const peticiones: Array<{ metodo: string; recurso: string }> = [];

  const fetchFalso: typeof fetch = async (entrada, init) => {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    const metodo = (init?.method ?? "GET").toUpperCase();
    const recurso = url.pathname.replace(/^\/rest\/v1\//, "");
    peticiones.push({ metodo, recurso });

    if (recurso.startsWith("rpc/")) {
      return new Response(JSON.stringify(null), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    let filas: Fila[] = recurso === "user_roles" ? roles : (tablasExtra[recurso] ?? []);
    if (recurso === "user_roles") {
      const filtroRol = url.searchParams.get("role");
      if (filtroRol?.startsWith("eq.")) {
        const buscado = filtroRol.slice(3);
        filas = filas.filter((r) => r.role === buscado);
      } else if (filtroRol?.startsWith("in.(") && filtroRol.endsWith(")")) {
        const permitidos = filtroRol.slice(4, -1).split(",");
        filas = filas.filter((r) => permitidos.includes(String(r.role)));
      }
    }

    if (recurso === "reports" && url.searchParams.has("target_type")) {
      filas = filas.filter(({ target_type }) => target_type === undefined || `eq.${String(target_type)}` === url.searchParams.get("target_type"));
    }

    const rango = { "Content-Range": `0-${Math.max(filas.length - 1, 0)}/${filas.length}` };
    if (metodo === "HEAD") {
      return new Response(null, { status: 200, headers: { "Content-Type": "application/json", ...rango } });
    }
    if (new Headers(init?.headers).get("Accept") === "application/vnd.pgrst.object+json") {
      return filas.length === 1
        ? new Response(JSON.stringify(filas[0]), { status: 200, headers: { "Content-Type": "application/json", ...rango } })
        : new Response(JSON.stringify({ code: "PGRST116", details: `found ${filas.length}` }), {
            status: 406,
            headers: { "Content-Type": "application/json", ...rango },
          });
    }
    return new Response(JSON.stringify(filas), { status: 200, headers: { "Content-Type": "application/json", ...rango } });
  };

  const client = createClient("https://supabase-falso.invalid", "anon-de-prueba", {
    global: { fetch: fetchFalso },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return {
    peticiones,
    cliente: {
      from: client.from.bind(client),
      rpc: client.rpc.bind(client),
      auth: {
        getUser: async () =>
          usuario
            ? { data: { user: usuario }, error: null }
            : { data: { user: null }, error: new Error("Auth session missing") },
      },
    },
  };
}

async function cargarPagina(
  relativo: string,
  roles: Fila[],
  usuario: { id: string } | null = { id: "staff-1" },
  tablasExtra: Record<string, Fila[]> = {},
) {
  const { cliente, peticiones } = crearClienteConRolesFiltrados(roles, usuario, tablasExtra);
  const createAdminSpy = espia();
  const ReportRowActionsStub = () => null;
  const AdminSidebarStub = () => null;
  const AdminShellStub = () => null;

  const stubs: Record<string, object> = {
    "@sentry/nextjs": { captureMessage: () => {}, captureException: () => {} },
    "@/lib/supabase/server": { createClient: async () => cliente },
    "@/lib/supabase/admin": {
      createAdminClient: () => {
        createAdminSpy();
        return cliente;
      },
    },
    "next/navigation": {
      notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
      },
      redirect: (url: string) => {
        throw new Error(`${REDIRECT_PREFIX}${url}`);
      },
    },
    "./report-row-actions": { ReportRowActions: ReportRowActionsStub },
    "../report-row-actions": { ReportRowActions: ReportRowActionsStub },
    "./verificar-boton": { VerificarBoton: () => null },
    "@/components/layout/admin-sidebar": { AdminSidebar: AdminSidebarStub },
    "@/components/layout/admin-shell": { AdminShell: AdminShellStub },
    "@/lib/metricas/read-report.server": {
      loadBehaviorReport: async () => ({ estado: "desactivado" }),
    },
    "@/lib/admin/reporteros": {
      reporterosPorId: async () => new Map(),
      nombreDeReportero: () => "Usuario",
    },
    "@/lib/chat/attachments": {
      leerAdjuntos: () => [],
      firmarAdjuntos: async () => new Map(),
    },
    "@vicino/shared": {
      publicProfileName: () => "Usuario",
      formatDate: () => "2026-12-15",
      formatPrice: () => "$100",
      primaryCategorySlug: () => "comida",
      REPORT_REASON_LABELS: {},
    },
  };

  const mod = await cargarReal<{ default: PageFn & LayoutFn }>(relativo, {
    aislarEntrada: {
      reales: [
        "@/lib/auth/require-admin-page",
        "@/lib/auth/require-admin-or-moderator-page",
        "@/lib/admin/publicaciones-conservadas",
        "@/lib/admin/seguridad-infantil",
        "@/lib/precio/leer-unidades",
      ],
    },
    stubs,
  });

  return {
    componente: mod.default,
    peticiones,
    createAdminSpy,
    ReportRowActionsStub,
    AdminSidebarStub,
    AdminShellStub,
  };
}

const ADMIN_ONLY_PAGES = [
  "app/admin/estadisticas/page.tsx",
  "app/admin/segundo-factor/page.tsx",
  "app/admin/users/page.tsx",
  "app/admin/verifications/page.tsx",
  "app/admin/comunidades/page.tsx",
  "app/admin/disputes/page.tsx",
  "app/admin/whatsapp/page.tsx",
  "app/admin/redes/page.tsx",
  "app/admin/moderation/critical/page.tsx",
] as const;

const MODERATION_PAGES = [
  "app/admin/moderation/page.tsx",
  "app/admin/moderation/listings/page.tsx",
  "app/admin/moderation/reviews/page.tsx",
  "app/admin/moderation/users/page.tsx",
  "app/admin/moderation/messages/page.tsx",
  "app/admin/moderation/community-posts/page.tsx",
  "app/admin/moderation/community-events/page.tsx",
  "app/admin/moderation/communities/page.tsx",
  "app/admin/moderation/requests/page.tsx",
  "app/admin/moderation/hidden/page.tsx",
] as const;

test("invitados y cuentas sin rol reciben notFound en todas las rutas admin sin tocar service_role", async () => {
  const todas = ["app/admin/page.tsx", ...ADMIN_ONLY_PAGES, ...MODERATION_PAGES] as const;
  for (const perfil of [{ label: "guest", user: null, roles: [] }, { label: "user", user: { id: "u-1" }, roles: [] }]) {
    for (const pagina of todas) {
      const { componente, createAdminSpy, peticiones } = await cargarPagina(pagina, perfil.roles, perfil.user);
      await assert.rejects(
        () => componente({ searchParams: Promise.resolve({}) }),
        /NEXT_NOT_FOUND/,
        `${perfil.label} en ${pagina}`,
      );
      assert.equal(createAdminSpy.llamadas.length, 0, `${pagina} no debe crear service_role`);
      assert.equal(
        peticiones.some((p) => p.recurso === "reports" || p.recurso === "critical_reports"),
        false,
        `${pagina} no debe consultar reportes antes de validar rol`,
      );
    }
  }
});

test("moderator recibe 404 en todas las paginas admin-only y redirect a /admin/moderation desde /admin", async () => {
  const modRoles = [{ role: "moderator" }];

  for (const pagina of ADMIN_ONLY_PAGES) {
    const { componente, createAdminSpy } = await cargarPagina(pagina, modRoles);
    await assert.rejects(
      () => componente({ searchParams: Promise.resolve({}) }),
      /NEXT_NOT_FOUND/,
      `moderator debe recibir 404 en ${pagina}`,
    );
    assert.equal(createAdminSpy.llamadas.length, 0);
  }

  const overview = await cargarPagina("app/admin/page.tsx", modRoles);
  await assert.rejects(
    () => overview.componente({ searchParams: Promise.resolve({}) }),
    /NEXT_REDIRECT:\/admin\/moderation$/,
  );
  assert.equal(overview.createAdminSpy.llamadas.length, 0);
});

test("layout pasa esAdmin=false al AdminShell para moderadores y esAdmin=true para admins; AdminShell propaga esAdmin y solo a los admins les enlaza su segundo factor", async () => {
  const layoutMod = await cargarPagina("app/admin/layout.tsx", [{ role: "moderator" }]);
  const arbolMod = await layoutMod.componente({ children: null });
  const shellsMod = buscarElementos(arbolMod, layoutMod.AdminShellStub);
  assert.equal(shellsMod.length, 1);
  assert.equal(shellsMod[0]?.props?.esAdmin, false);

  const layoutAdmin = await cargarPagina("app/admin/layout.tsx", [{ role: "admin" }]);
  const arbolAdmin = await layoutAdmin.componente({ children: null });
  const shellsAdmin = buscarElementos(arbolAdmin, layoutAdmin.AdminShellStub);
  assert.equal(shellsAdmin.length, 1);
  assert.equal(shellsAdmin[0]?.props?.esAdmin, true);

  const AdminSidebarShellStub = () => null;
  const shellMod = await cargarReal<{
    AdminShell: (props: { children: unknown; esAdmin?: boolean }) => unknown;
  }>("components/layout/admin-shell.tsx", {
    aislarEntrada: { reales: [] },
    stubs: { "./admin-sidebar": { AdminSidebar: AdminSidebarShellStub } },
  });

  const arbolShellMod = shellMod.AdminShell({ children: null, esAdmin: false });
  const sidebarsShellMod = buscarElementos(arbolShellMod, AdminSidebarShellStub);
  assert.equal(sidebarsShellMod.length, 1);
  assert.equal(sidebarsShellMod[0]?.props?.esAdmin, false);
  assert.ok(JSON.stringify(arbolShellMod).includes("Panel de moderación"));
  assert.ok(!JSON.stringify(arbolShellMod).includes("Panel de admin"));
  assert.ok(!JSON.stringify(arbolShellMod).includes("/admin/segundo-factor"));

  const arbolShellAdmin = shellMod.AdminShell({ children: null, esAdmin: true });
  const sidebarsShellAdmin = buscarElementos(arbolShellAdmin, AdminSidebarShellStub);
  assert.equal(sidebarsShellAdmin.length, 1);
  assert.equal(sidebarsShellAdmin[0]?.props?.esAdmin, true);
  assert.ok(JSON.stringify(arbolShellAdmin).includes("Panel de admin"));
  assert.ok(JSON.stringify(arbolShellAdmin).includes("/admin/segundo-factor"));
});

test("moderator en /admin/moderation nunca consulta critical_reports ni recibe banner CSAM", async () => {
  const repCrit = [{ id: "crit-1" }];
  const mod = await cargarPagina("app/admin/moderation/page.tsx", [{ role: "moderator" }], { id: "mod-1" }, {
    reports: [{ target_type: "listing" }],
    critical_reports: repCrit,
  });
  const arbolMod = await mod.componente();
  assert.equal(
    mod.peticiones.some((p) => p.recurso === "critical_reports"),
    false,
    "moderator no debe consultar critical_reports",
  );
  assert.ok(!JSON.stringify(arbolMod).includes("/admin/moderation/critical"));

  const adm = await cargarPagina("app/admin/moderation/page.tsx", [{ role: "admin" }], { id: "adm-1" }, {
    reports: [{ target_type: "listing" }],
    critical_reports: repCrit,
  });
  const arbolAdmin = await adm.componente();
  assert.equal(
    adm.peticiones.some((p) => p.recurso === "critical_reports"),
    true,
    "admin si debe consultar critical_reports",
  );
  assert.ok(JSON.stringify(arbolAdmin).includes("/admin/moderation/critical"));
});

test("las 8 colas de moderacion pasan isAdmin=false al renderizar para un moderador", async () => {
  const queues = [
    ["app/admin/moderation/listings/page.tsx", "listing"],
    ["app/admin/moderation/reviews/page.tsx", "review"],
    ["app/admin/moderation/users/page.tsx", "user"],
    ["app/admin/moderation/messages/page.tsx", "message"],
    ["app/admin/moderation/community-posts/page.tsx", "community_post"],
    ["app/admin/moderation/community-events/page.tsx", "community_event"],
    ["app/admin/moderation/communities/page.tsx", "community"],
    ["app/admin/moderation/requests/page.tsx", "purchase_request"],
  ] as const;

  for (const [ruta, targetType] of queues) {
    const rep = {
      id: "rep-1",
      reason: "spam",
      description: "Prueba",
      status: "pending",
      created_at: "2026-12-15T10:00:00Z",
      target_id: "target-1",
      reporter_id: "user-1",
    };
    const { componente, ReportRowActionsStub } = await cargarPagina(
      ruta,
      [{ role: "moderator" }],
      { id: "mod-1" },
      { reports: [rep] },
    );
    const arbol = await componente();
    const acciones = buscarElementos(arbol, ReportRowActionsStub);
    assert.equal(acciones.length, 1, `${ruta} debe renderizar acciones de fila`);
    assert.equal(acciones[0]?.props?.isAdmin, false, `${ruta} debe pasar isAdmin=false al moderador`);
    assert.equal(acciones[0]?.props?.targetType, targetType);
  }
});

test("el indice de moderacion lleva a lo que se oculto y ya no esta en ninguna cola", async () => {
  const { componente } = await cargarPagina("app/admin/moderation/page.tsx", [{ role: "moderator" }]);
  assert.equal(buscarPorProp(await componente(), "href", "/admin/moderation/hidden").length, 1);
});

test("el indice de moderacion cuenta los eventos reportados y lleva a su cola", async () => {
  const { componente } = await cargarPagina("app/admin/moderation/page.tsx", [{ role: "moderator" }], { id: "mod-1" }, {
    reports: [{ target_type: "community_event" }, { target_type: "community_event" }, { target_type: "listing" }],
  });
  const tarjetas = buscarPorProp(await componente(), "href", "/admin/moderation/community-events");
  assert.equal(tarjetas.length, 1);
  assert.equal(tarjetas[0]?.count, 2);
  assert.equal(tarjetas[0]?.label, "Eventos reportados");
});
