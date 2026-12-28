/**
 * Abrir una solicitud se cuenta por conexion, con el tope de las demas paginas publicas y en
 * su propio cubo. Al tope se dice que espere y se deja volver a intentar.
 *
 * Vive fuera de la carpeta [id] a proposito: node --test lee los corchetes de
 * una ruta como un patron y se saltaria el archivo sin avisar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, never>> };
type Pagina = { default: (props: Props) => Promise<unknown>; generateMetadata: (props: Props) => Promise<{ title: string }> };

const ID = "30000000-0000-4000-8000-000000000020";
const DemasiadasVisitas = () => null;
const props = (): Props => ({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });

async function abrir(cabe: boolean) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: {
      purchase_requests: [{
        id: ID, buyer_id: "30000000-0000-4000-8000-000000000001", title: "Busco una silla", description: null, budget_estimated: null,
        image_url: null, status: "open", expires_at: "2099-01-01T00:00:00Z", created_at: "2026-12-20T18:00:00Z",
        profiles: { nombre: "Ana", avatar_url: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
      }],
      purchase_request_categories: [], request_responses: [],
    },
    rpc: { contar_ofertas: () => ({ status: 200, body: 0 }) },
  });
  const sentry = sentryEspia();
  const contado: Array<[unknown, string]> = [];
  const pagina = await cargarReal<Pagina>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      // Como en el servidor: lo que va con cache corre una vez por peticion.
      react: { ...React, cache: (correr: () => unknown) => { let hecho: unknown; return () => (hecho ??= correr()); } },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { notFound: () => { throw new Error("notFound"); } },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/rate-limit": {
        paginaRateLimit: "paginaRateLimit",
        getClientIp: () => "203.0.113.7",
        enforce: async (limitador: unknown, cubo: string) => {
          contado.push([limitador, cubo]);
          return cabe ? { ok: true } : { ok: false, error: "Demasiadas solicitudes." };
        },
      },
      "@/components/shared/demasiadas-visitas": { DemasiadasVisitas },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/solicitudes/mis-solicitudes", "@/lib/solicitudes/request-navigation", "@/lib/perfil/inicial-de-nombre"] },
  });
  return { pagina, contado, peticiones, sentry };
}

test("cada visita se cuenta por conexión, y si cabe la solicitud se ve", async () => {
  const { pagina, contado } = await abrir(true);
  const arbol = await pagina.default(props());
  assert.match(textoDe(arbol), /Busco una silla/);
  assert.equal(buscarElementos(arbol, DemasiadasVisitas).length, 0);
  assert.equal((await pagina.generateMetadata(props())).title, "Busco una silla — Solicitudes");
  assert.deepEqual(contado, [["paginaRateLimit", "solicitud:203.0.113.7"]], "el título y la página son una sola visita");
});

test("al tope pide esperar, sin leer la base ni avisar de una falla", async () => {
  const { pagina, peticiones, sentry } = await abrir(false);
  assert.equal((await pagina.generateMetadata(props())).title, "Solicitud");
  assert.equal(buscarElementos(await pagina.default(props()), DemasiadasVisitas).length, 1);
  assert.deepEqual(peticiones, []);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("el aviso dice que espere y vuelva a intentar, y vuelve a pedir la página", async () => {
  const pintor = pintorDeCliente();
  const refresh = espia<[]>();
  const { DemasiadasVisitas: Aviso } = await cargarReal<{ DemasiadasVisitas: (props: object) => unknown }>("components/shared/demasiadas-visitas.tsx", {
    stubs: { react: pintor.react, "next/navigation": { useRouter: () => ({ refresh }) } },
  });
  const pantalla = pintor.montar(Aviso, {});
  const texto = textoDe(pantalla.arbol());
  assert.match(texto, /Espera un momento y vuelve a intentar\./);
  assert.doesNotMatch(texto, /ya no exista|solicitudes/i);
  await pantalla.tocar("Reintentar");
  assert.equal(refresh.llamadas.length, 1);
});
