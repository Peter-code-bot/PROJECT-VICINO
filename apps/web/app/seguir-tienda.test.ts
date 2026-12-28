/** «Seguir» a una tienda: la acción real contra una base que contesta con un error. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../lib/pruebas/supabase-falso";

const VISITA = "22222222-2222-4222-8222-222222222222";
const TIENDA = "11111111-1111-4111-8111-111111111111";

async function seguir(code: string, status: number) {
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({ usuario: { id: VISITA }, errores: { store_follows: { status, body: { code, message: "fallo sintetico" } } } });
  const { toggleFollowStore } = await cargarReal<{ toggleFollowStore: (tienda: string, laSigue: boolean) => Promise<object> }>("app/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    },
  });
  return { respuesta: await toggleFollowStore(TIENDA, false), reportes: sentry.captureException.llamadas.length };
}

test("seguir a quien ya se seguía es lo mismo que seguirla: no es un error", async () => {
  assert.deepEqual(await seguir("23505", 409), { respuesta: { success: true }, reportes: 0 });
});

test("cualquier otro fallo al seguir se dice", async () => {
  const { respuesta, reportes } = await seguir("XX000", 500);
  assert.deepEqual([respuesta, reportes], [{ error: "No se pudo seguir a la tienda. Intenta de nuevo." }, 1]);
});

test("la cabecera de la tienda no pinta «Seguir» si no se sabe si ya la sigue", async () => {
  const { ProfileHeader } = await cargarReal<{ ProfileHeader: (props: { profile: object; productCount: number; isPublic: boolean; currentUserId: string; isFollowing: boolean | null }) => null }>("app/(marketplace)/perfil/profile-header.tsx", {
    stubs: {
      "@/components/shared/follow-button": { FollowButton: ({ following }: { following: boolean }) => (following ? "SIGUIENDO" : "SEGUIR") },
      "@/components/profile/avatar-with-upload": { AvatarWithUpload: () => null },
      "@/components/moderation/report-menu-button": { ReportMenuButton: () => null },
      "@/components/profile/trust-progress-badge": { TrustProgressBadge: () => null },
      "@/components/profile/payment-methods-badge": { PaymentMethodsBadge: () => null },
    },
  });
  const profile = { id: TIENDA, nombre: "Ana", es_vendedor: true };
  const html = (isFollowing: boolean | null) =>
    renderToStaticMarkup(createElement(ProfileHeader, { profile, productCount: 1, isPublic: true, currentUserId: VISITA, isFollowing }));
  assert.match(html(false), /SEGUIR/);
  assert.match(html(true), /SIGUIENDO/);
  assert.doesNotMatch(html(null), /SEGUIR|SIGUIENDO/);
  assert.match(html(null), /Mensaje/);
});
