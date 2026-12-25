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
  es_vendedor: true, seller_type: null, nombre_negocio: null, descripcion_negocio: null, categoria_negocio: null, metodos_pago_aceptados: null,
  trust_level: "nuevo", trust_points: 0, total_sales: 0, average_rating: 0, reviews_count: 0, is_verified: false, created_at: null,
};

async function cabecera(cambios: Partial<Record<keyof typeof PERFIL, unknown>>, isPublic: boolean): Promise<string> {
  const { ProfileHeader } = await cargarReal<{ ProfileHeader: ComponentType<Record<string, unknown>> }>(
    "app/(marketplace)/perfil/profile-header.tsx",
    {
      aislarEntrada: {
        reales: ["react", "@vicino/shared", "lucide-react", "@/lib/utils", "@/lib/perfil/confianza", "@/components/shared/sello-verificado",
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

  test(`${donde}, se lee de qué va el negocio y lo que cuenta quien lo lleva`, async () => {
    const textos = { descripcion_negocio: "Cortes desde 1998\nCita previa", bio: "Estilista en Puebla" };
    const negocio = await cabecera({ ...textos, seller_type: "business" }, isPublic);
    assert.match(negocio, /whitespace-pre-line[^>]*>Cortes desde 1998\nCita previa<[\s\S]*>Estilista en Puebla</);
    assert.doesNotMatch(negocio, /Ver más/);
    // Con lo mismo en los dos sitios sale una vez, y lo largo se pliega.
    assert.equal((await cabecera({ bio: "Lo mismo", descripcion_negocio: " Lo mismo ", seller_type: "business" }, isPublic)).split("Lo mismo").length, 2);
    assert.match(await cabecera({ descripcion_negocio: "a ".repeat(400), seller_type: "business" }, isPublic), /line-clamp-5[\s\S]*Ver más/);
    // Quien vende sin negocio ya no tiene uno que describir.
    assert.doesNotMatch(await cabecera({ ...textos, seller_type: "casual" }, isPublic), /Cortes desde/);
  });
}
