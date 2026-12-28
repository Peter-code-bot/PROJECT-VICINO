/**
 * Mientras una cuenta está en revisión su tienda solo le abre a su dueño: el enlace que
 * compartiera no le serviría a nadie. Ni su perfil ni su tienda se lo ofrecen.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

const ANA = { id: "11111111-1111-4111-8111-111111111111", nombre: "Ana", es_vendedor: true, is_hidden: true };

/** La base de Ana: solo devuelve `is_hidden` a quien lo pide. */
const baseDeAna = () => crearSupabaseFalso({
  usuario: { id: ANA.id },
  tablas: {
    profiles: (url) => {
      const { is_hidden, ...loDemas } = ANA;
      const pedidas = (url.searchParams.get("select") ?? "").split(",").map((columna) => columna.trim());
      return [pedidas.includes("is_hidden") ? { ...loDemas, is_hidden } : loDemas];
    },
  },
  rpc: { mi_perfil: () => ({ status: 200, body: [{ alta_vendedor_paso: null }] }) },
}).cliente;

async function ofreceCompartir(perfil: object, isPublic: boolean): Promise<boolean> {
  const { ProfileHeader } = await cargarReal<{ ProfileHeader: ComponentType<Record<string, unknown>> }>(
    "app/(marketplace)/perfil/profile-header.tsx",
    {
      stubs: {
        "@/components/moderation/report-menu-button": {
          ReportMenuButton: ({ compartirPerfil }: { compartirPerfil?: { url: string } }) => createElement("i", null, compartirPerfil && "Compartir perfil"),
        },
      },
      aislarEntrada: { reales: ["@vicino/shared", "lucide-react", "@/lib/utils", "@/lib/perfil/confianza", "@/lib/chat/entrada-chat", "@/lib/navigation/url-perfil-vendedor"] },
    },
  );
  return /Compartir perfil/.test(renderToStaticMarkup(createElement(ProfileHeader, { profile: perfil, productCount: 0, isPublic, currentUserId: ANA.id })));
}

for (const [donde, isPublic] of [["su perfil", false], ["su tienda", true]] as const) {
  test(`en ${donde} se ofrece compartir, y deja de ofrecerse mientras la cuenta está en revisión`, async () => {
    assert.equal(await ofreceCompartir({ ...ANA, is_hidden: false }, isPublic), true);
    assert.equal(await ofreceCompartir(ANA, isPublic), false);
  });
}

test("ese dato llega con el perfil propio", async () => {
  const { getProfileSession } = await cargarReal<typeof import("../../../lib/profile-session-data")>("lib/profile-session-data.ts", {
    stubs: { "server-only": {}, "@/lib/supabase/server": {}, "@/lib/session-auth": {} },
  });
  const sesion = await getProfileSession("core", { supabase: baseDeAna() as never, user: { id: ANA.id } });
  assert.equal(sesion?.value.is_hidden, true);
});

test("y con la tienda", async () => {
  const ProfileHeader = () => null;
  const { default: Tienda } = await cargarReal<{ default: (props: { params: Promise<{ id: string }> }) => Promise<unknown> }>(
    "app/(marketplace)/vendedor/[id]/page.tsx",
    {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/navigation": { notFound: () => { throw new Error("404"); } },
        "@/lib/supabase/server": { createClient: async () => baseDeAna() },
        "@/lib/lealtad/datos": { membresiaPropiaEn: async () => null, programaActivoDe: async () => null },
        "../../perfil/profile-header": { ProfileHeader },
      },
      aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/perfil/resenas", "@/lib/precio/leer-unidades"] },
    },
  );
  const [cabecera] = buscarElementos(await Tienda({ params: Promise.resolve({ id: ANA.id }) }), ProfileHeader);
  assert.equal((cabecera?.props?.profile as { is_hidden?: boolean }).is_hidden, true);
});
