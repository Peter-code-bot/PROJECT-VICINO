/**
 * La foto de una solicitud que no carga dejaba un cuadro roto. Se pinta la
 * pagina real, se hace fallar la foto y se comprueba que lo dice y que lo demas
 * sigue en su sitio.
 *
 * Vive fuera de la carpeta [id] a proposito: node --test lee los corchetes de
 * una ruta como un patron y se saltaria el archivo sin avisar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";
import { visitaQueCabe } from "../../../lib/pruebas/visita-que-cabe";

type Pagina = { default: (props: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, never>> }) => Promise<unknown> };

const ID = "30000000-0000-4000-8000-000000000020";
const FOTO = "https://fotos.test/silla.jpg";
const HUECO = /Foto no disponible/;
const Imagen = () => null;

interface Elemento {
  type: unknown;
  props: Record<string, unknown>;
}
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
const esHoja = (tipo: { name: string }) => (tipo as unknown) === Imagen || tipo.name.startsWith("Vacio(");

/** El arbol con los componentes hijos ya pintados, salvo la imagen y los vacios. */
function expandir(nodo: unknown): unknown {
  if (Array.isArray(nodo)) return nodo.map(expandir);
  if (!esElemento(nodo)) return nodo;
  if (typeof nodo.type === "function" && !esHoja(nodo.type)) return expandir(nodo.type(nodo.props));
  return { ...nodo, props: { ...nodo.props, children: expandir(nodo.props.children) } };
}

test("la foto de la solicitud que no carga dice que no esta disponible, con su categoria encima", async () => {
  const { cliente } = crearSupabaseFalso({
    usuario: null,
    tablas: {
      purchase_requests: [{
        id: ID, buyer_id: "30000000-0000-4000-8000-000000000001", title: "Busco una silla", description: "De madera",
        budget_estimated: 500, image_url: FOTO, status: "open", expires_at: "2099-01-01T00:00:00Z", created_at: "2026-12-20T18:00:00Z",
        profiles: { nombre: "Ana", avatar_url: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
      }],
      purchase_request_categories: [{ categories: { slug: "hogar", nombre: "Hogar" } }],
      request_responses: [],
    },
    rpc: { contar_ofertas: () => ({ status: 200, body: 0 }) },
  });
  const pintor = pintorDeCliente();
  const { default: Solicitud } = await cargarReal<Pagina>("app/(marketplace)/solicitudes/[id]/page.tsx", {
    stubs: {
      ...visitaQueCabe,
      react: { ...pintor.react, useCallback: (f: unknown) => f, cache: (f: unknown) => f },
      "next/image": { default: Imagen },
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { notFound: () => { throw new Error("notFound"); } },
    },
    aislarEntrada: {
      reales: [
        "@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/solicitudes/mis-solicitudes", "@/lib/solicitudes/request-navigation", "@/lib/perfil/inicial-de-nombre",
        "@/components/product/foto-publicacion",
      ],
    },
  });
  const pagina = await Solicitud({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });
  const pantalla = pintor.montar(() => expandir(pagina), undefined);
  const fotos = () => buscarPorProp(pantalla.arbol(), "src", FOTO);

  const [foto] = fotos();
  assert.ok(foto, "no se pinta la foto");
  assert.doesNotMatch(textoDe(pantalla.arbol()), HUECO, "con la foto bien no hay hueco");
  assert.equal(typeof foto.onError, "function", "nadie se entera de que la foto fallo");

  (foto.onError as () => void)();
  assert.equal(fotos().length, 0, "sigue la foto rota");
  assert.match(textoDe(pantalla.arbol()), HUECO);
  assert.match(textoDe(pantalla.arbol()), /Busco una silla.*Hogar/);
});
