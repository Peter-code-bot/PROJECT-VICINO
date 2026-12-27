/**
 * Al buscar personas, el sello es de quien tiene la identidad aprobada: ni el nivel ni las ventas lo dan.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };

const Sello = () => null;
const persona = (id: string, trust_level: string, is_verified: boolean | null): Fila => ({
  id, nombre: id, avatar_url: null, trust_level, is_verified, average_rating: 0, reviews_count: 0, es_vendedor: true, seller_type: null, nombre_negocio: null,
});
const PERSONAS = [persona("aprobada", "nuevo", true), persona("activa", "verificado", false), persona("activa-sin-dato", "verificado", null), persona("nueva", "nuevo", false)];

for (const [donde, archivo] of [["el buscador", "app/(marketplace)/buscar/page.tsx"], ["la lista de personas", "app/(marketplace)/buscar/usuarios/page.tsx"]] as const) {
  test(`${donde}: el sello lo lleva quien tiene la identidad aprobada, y nadie más`, async () => {
    const { cliente, peticiones } = crearSupabaseFalso({
      usuario: null, tablas: { profiles: PERSONAS }, rpc: { buscar_publicaciones: () => ({ status: 200, body: [{ total: 0, ids: [] }] }) },
    });
    const { default: Pagina } = await cargarReal<Pagina>(archivo, {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/headers": { cookies: async () => ({ get: () => undefined }) },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/session-auth": { usuarioOInvitado: async () => null },
        "@/components/shared/sello-verificado": { SelloVerificado: Sello },
      },
      aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/orden-por-cercania", "@/lib/catalogo/estado-consulta", "@/lib/university"] },
    });
    const pantalla = await Pagina({ searchParams: Promise.resolve({ q: "a" }) });
    const conSello = PERSONAS.filter(({ id }) => {
      const [fila] = buscarPorProp(pantalla, "href", `/vendedor/${id}`);
      assert.ok(fila, `sale ${id}`);
      return buscarElementos(fila.children, Sello).length > 0;
    });
    assert.deepEqual(conSello.map(({ id }) => id), ["aprobada"]);
    const pedido = new URL(peticiones.find(({ recurso }) => recurso === "profiles")!.url).searchParams.get("select") ?? "";
    assert.ok(pedido.split(",").includes("is_verified"), `se pidió ${pedido}`);
  });
}
