/**
 * El perfil y la tienda usan la misma cabecera: ahí se lee si la identidad está aprobada.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "@/lib/pruebas/cargar-real";

const PERFIL = {
  id: "v1", nombre: "Ana", email: "", foto: null, bio: null, user_id: "0001", username: "ana", ubicacion: null,
  es_vendedor: true, seller_type: null, nombre_negocio: null, categoria_negocio: null, metodos_pago_aceptados: null,
  trust_level: "nuevo", trust_points: 0, total_sales: 0, average_rating: 0, reviews_count: 0, is_verified: false, created_at: null,
};

async function cabecera(cambios: Partial<Record<keyof typeof PERFIL, unknown>>, isPublic: boolean): Promise<string> {
  const { ProfileHeader } = await cargarReal<{ ProfileHeader: ComponentType<Record<string, unknown>> }>(
    "app/(marketplace)/perfil/profile-header.tsx",
    {
      aislarEntrada: {
        reales: ["@vicino/shared", "lucide-react", "@/lib/utils", "@/lib/perfil/confianza", "@/components/shared/sello-verificado",
          "@/lib/chat/entrada-chat", "@/lib/navigation/url-perfil-vendedor"],
      },
    },
  );
  return renderToStaticMarkup(createElement(ProfileHeader, {
    profile: { ...PERFIL, ...cambios }, productCount: 0, isPublic, currentUserId: isPublic ? "u2" : "v1",
  }));
}

for (const isPublic of [false, true]) {
  const donde = isPublic ? "en la tienda" : "en el perfil";

  test(`${donde}, la identidad aprobada se lee aunque no haya ventas`, async () => {
    const html = await cabecera({ is_verified: true }, isPublic);
    assert.match(html, /#7A4FCC/i);
    assert.match(html.replace(/<[^>]+>/g, " "), /\bVerificado\b/);
  });

  test(`${donde}, sin identidad aprobada no se dice «Verificado», sea cual sea el nivel`, async () => {
    for (const trust_level of ["nuevo", "verificado", "confiable", "elite"]) {
      const html = await cabecera({ trust_level, trust_points: 400, total_sales: 30 }, isPublic);
      assert.doesNotMatch(html, /verificado|#7A4FCC/i, trust_level);
    }
  });
}
