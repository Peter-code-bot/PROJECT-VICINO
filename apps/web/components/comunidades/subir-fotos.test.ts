/**
 * Que se le dice a la persona cuando una foto no se sube, en el muro y en el
 * formulario de un evento.
 *
 * El cliente del almacen es el real y solo se finge la red: lo que se mira es
 * que un fallo del servidor no culpe a la conexion y llegue a Sentry con su
 * estado, y que quedarse sin red no llegue. Si la peticion no termino, lo que
 * los distingue es si VICINO contesta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { buscarPorProp, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const COMUNIDAD = "00000000-0000-4000-8000-000000000001";
const YO = "00000000-0000-4000-8000-000000000002";

type Red = () => Promise<Response>;
const contesta = (estado: number, cuerpo: object | string): Red => async () =>
  new Response(typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo), { status: estado });
const seCorta = (mensaje: string): Red => async () => {
  throw new TypeError(mensaje);
};

const CONEXION = {
  muro: "No se pudieron subir las imágenes: revisa tu conexión e inténtalo de nuevo.",
  evento: "No se pudo subir la foto: revisa tu conexión e inténtalo de nuevo.",
};
const PESA = {
  muro: "Una de las imágenes pesa demasiado para subirse. Elige otra más ligera.",
  evento: "La foto pesa demasiado para subirse. Elige otra más ligera.",
};
const NO_ABRE = {
  muro: "Una de las imágenes no se pudo abrir. Puede estar dañada o no ser una imagen; elige otra.",
  evento: "La foto no se pudo abrir. Puede estar dañada o no ser una imagen; elige otra.",
};
const SIN_CULPAR = {
  muro: "No se pudieron subir las imágenes. Vuelve a intentarlo.",
  evento: "No se pudo subir la foto. Vuelve a intentarlo.",
};

interface Caso {
  que: string;
  red: Red;
  texto: typeof CONEXION;
  /** El estado HTTP con el que llega a Sentry. Sin el, no se reporta. */
  estado?: number | "sin estado";
  /** VICINO contesta: el telefono si tiene red. */
  hayRed?: boolean;
  /** La foto no se puede abrir: ni siquiera se intenta subir. */
  daniada?: boolean;
}

const CASOS: Caso[] = [
  { que: "sin red", red: seCorta("Failed to fetch"), texto: CONEXION },
  { que: "sin red, dicho en español por el teléfono", red: seCorta("Se ha perdido la conexión de red."), texto: CONEXION },
  { que: "el almacén no llegó a contestar, y el teléfono sí tiene red", red: seCorta("Failed to fetch"), hayRed: true, texto: SIN_CULPAR, estado: "sin estado" },
  { que: "el almacén contestó algo que no se entiende", red: contesta(200, "<html></html>"), hayRed: true, texto: SIN_CULPAR, estado: "sin estado" },
  { que: "el servidor tardó demasiado", red: contesta(504, { message: "upstream request timeout" }), texto: SIN_CULPAR, estado: 504 },
  { que: "el servidor falló al leer la petición", red: contesta(500, { message: "fetch failed: socket aborted" }), texto: SIN_CULPAR, estado: 500 },
  { que: "el almacén no deja", red: contesta(403, { message: "new row violates row-level security policy" }), texto: SIN_CULPAR, estado: 403 },
  { que: "pesa de más, dicho por el almacén", red: contesta(400, { statusCode: "413", message: "The object exceeded the maximum allowed size" }), texto: PESA },
  { que: "pesa de más, dicho por quien va antes del almacén", red: contesta(413, "<html></html>"), texto: PESA },
  { que: "la foto está dañada", red: contesta(200, {}), texto: NO_ABRE, daniada: true },
];

function preparar({ red, daniada, hayRed = false }: Caso) {
  const preguntas: string[] = [];
  const sentry = { ...sentryEspia(), getClient: () => ({}) };
  const supabase = createClient("https://almacen.example.invalid", "llave-de-prueba", {
    global: { fetch: red },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  Object.assign(supabase.auth, { getUser: async () => ({ data: { user: { id: YO } }, error: null }) });
  const lienzo = {
    getContext: () => ({ drawImage: () => undefined }),
    toBlob: (listo: (foto: Blob) => void) => listo(new Blob(["x"], { type: "image/webp" })),
  };
  return {
    sentry,
    supabase,
    preguntas,
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/client": { createClient: () => supabase },
      "@/lib/hay-conexion": { hayConexion: async () => { preguntas.push("hay red"); return hayRed; } },
      "@/lib/comunidades/descartar-fotos": { descartarFotosDeComunidad: async () => undefined },
    },
    globales: {
      createImageBitmap: async () => {
        if (daniada) throw new DOMException("The source image could not be decoded.", "InvalidStateError");
        return { width: 10, height: 10, close: () => undefined };
      },
      document: { createElement: () => ({ ...lienzo }) },
    },
  };
}

const foto = () => new File(["x"], "foto.png", { type: "image/png" });

/** Lo reportado: con que etiqueta y con que estado HTTP. */
function reportado(sentry: ReturnType<typeof preparar>["sentry"]) {
  return sentry.captureException.llamadas.map(([error, contexto]) => ({
    action: (contexto?.tags as { action?: string } | undefined)?.action,
    estado: (error as { status?: number }).status ?? "sin estado",
  }));
}

for (const caso of CASOS) {
  test(`las fotos del muro: ${caso.que}`, async () => {
    const { sentry, stubs, globales } = preparar(caso);
    const pintor = pintorDeCliente();
    const { PostComposer } = await cargarReal<{ PostComposer: (props: Record<string, unknown>) => unknown }>(
      "components/comunidades/post-composer.tsx",
      {
        aislarEntrada: {
          reales: ["@/lib/comunidades/fallo-de-subida", "@/lib/comunidades/media", "@/lib/nuevo-uuid", "@vicino/shared"],
        },
        stubs: { ...stubs, react: pintor.react },
        globales,
      },
    );
    let envios = 0;
    const cuadro = pintor.montar(PostComposer, {
      placeholder: "Escribe", communityId: COMUNIDAD, autorId: YO, accionInteraccion: "publicar_post_comunidad",
      onEnviar: async () => {
        envios += 1;
        return null;
      },
    });
    (buscarPorProp(cuadro.arbol(), "type", "file")[0]?.onChange as (evento: unknown) => void)({ target: { files: [foto()], value: "" } });
    await cuadro.tocar("Publicar");
    for (let i = 0; i < 20; i += 1) await new Promise((listo) => setImmediate(listo));

    assert.equal(textoDe(buscarPorProp(cuadro.arbol(), "role", "status").map((aviso) => aviso.children)), caso.texto.muro);
    assert.deepEqual(reportado(sentry), caso.estado ? [{ action: "subirFotosDelMuro", estado: caso.estado }] : []);
    assert.equal(envios, 0, "sin sus fotos no se publica");
  });

  test(`la foto de un evento: ${caso.que}`, async () => {
    const { sentry, supabase, stubs, globales } = preparar(caso);
    const { subirFotoEvento } = await cargarReal<typeof import("./eventos/guardar-evento")>("components/comunidades/eventos/guardar-evento.ts", {
      stubs: { ...stubs, "@/app/(marketplace)/comunidades/acciones-eventos": {} },
      globales,
    });
    const subida = await subirFotoEvento(supabase as unknown as Parameters<typeof subirFotoEvento>[0], COMUNIDAD, foto());
    assert.deepEqual(subida, { ok: false, error: caso.texto.evento });
    assert.deepEqual(reportado(sentry), caso.estado ? [{ action: "formulario_evento", estado: caso.estado }] : []);
  });
}
