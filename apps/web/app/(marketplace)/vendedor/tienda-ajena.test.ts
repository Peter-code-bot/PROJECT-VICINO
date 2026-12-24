/**
 * La tienda de otra persona no invita a publicar a quien la mira. Usa las pestañas
 * del perfil propio y les decía que sí vende, por la persona visitada: en una tienda
 * vacía salía «Publicar mi primer producto».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { params: Promise<{ id: string }> }) => Promise<unknown> };

const TIENDA = "11111111-1111-4111-8111-111111111111";
const ProfileTabs = () => null;

async function pestanasPara(visitante: string | null) {
  const { cliente } = crearSupabaseFalso({
    usuario: visitante ? { id: visitante } : null,
    tablas: { profiles: [{ id: TIENDA, nombre: "Ana", es_vendedor: true }] },
  });
  const { default: Tienda } = await cargarReal<Pagina>("app/(marketplace)/vendedor/[id]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/lealtad/datos": { membresiaPropiaEn: async () => null, programaActivoDe: async () => null },
      "../../perfil/profile-tabs": { ProfileTabs },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/perfil/resenas", "@/lib/precio/leer-unidades"] },
  });
  const [pestanas] = buscarElementos(await Tienda({ params: Promise.resolve({ id: TIENDA }) }), ProfileTabs);
  assert.ok(pestanas?.props, "la tienda tiene pestañas");
  return pestanas.props;
}

test("quien visita la tienda no recibe la invitación a publicar", async () => {
  assert.equal((await pestanasPara(null)).isVendedor, false, "sin cuenta");
  assert.equal((await pestanasPara("22222222-2222-4222-8222-222222222222")).isVendedor, false, "con otra cuenta");
});

test("quien vende la sigue viendo en su propia tienda", async () => {
  assert.equal((await pestanasPara(TIENDA)).isVendedor, true);
});
