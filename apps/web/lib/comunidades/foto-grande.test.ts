/**
 * Una foto de camara pasa de 5 MB: se encoge antes de subirla, en el muro, en la
 * foto de la comunidad y en la de un evento, en vez de rechazarla.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";

const MB = 1024 * 1024;
/** Un archivo que dice pesar eso, sin ocupar la memoria. */
function foto(megas: number): File {
  const archivo = new File(["x"], "foto.jpg", { type: "image/jpeg" });
  Object.defineProperty(archivo, "size", { value: megas * MB });
  return archivo;
}
const PREPARAR = "@/lib/media/prepare-product-image";
const reposo = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((listo) => setImmediate(listo));
};

async function subir(archivo: File, preparar: () => Promise<Blob>) {
  const abiertas: number[] = [];
  const { subirImagenesComunidad, admitirImagenes } = await cargarReal<typeof import("./media")>("lib/comunidades/media.ts", {
    stubs: {
      [PREPARAR]: { prepareProductImage: preparar },
      "@/lib/chat/attachments": {
        FIRMA_TTL_SEGUNDOS: 1,
        comprimirFoto: async (f: File) => {
          abiertas.push(f.size);
          return { blob: new Blob(["y"]), w: 1, h: 1 };
        },
      },
    },
  });
  const supabase = { storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({}) }) } };
  const { imagenes, aviso } = admitirImagenes([], [archivo]);
  const rutas = await subirImagenesComunidad(supabase as unknown as Parameters<typeof subirImagenesComunidad>[0], "c", "u", imagenes);
  return { aviso, rutas, abiertas };
}

test("una foto de 6 MB entra, y se encoge antes de abrirla", async () => {
  const { aviso, rutas, abiertas } = await subir(foto(6), async () => new Blob(["chica"]));
  assert.equal(aviso, "");
  assert.equal(rutas.length, 1);
  assert.deepEqual(abiertas, [5], "se abre la encogida, no la de 6 MB");
});

test("una foto ligera se sube como siempre", async () => {
  const { abiertas } = await subir(foto(2), () => assert.fail("no hace falta encogerla"));
  assert.deepEqual(abiertas, [2 * MB]);
});

test("si no se puede encoger, es una foto que no se pudo abrir", async () => {
  await assert.rejects(
    subir(foto(6), async () => {
      throw new Error("No pudimos decodificar esta foto.");
    }),
    { name: "InvalidStateError" },
  );
});

test("solo se rechaza lo que ni asi se puede", async () => {
  const { aviso, rutas } = await subir(foto(151), async () => new Blob(["x"]));
  assert.equal(aviso, "No se añadieron todas: cada imagen debe pesar 150 MB o menos.");
  assert.deepEqual(rutas, []);
});

/** El campo real de una pantalla, con una foto elegida. */
async function elegir(archivo: string, exporta: string, props: Record<string, unknown>, elegida: File, preparar: () => Promise<Blob>) {
  const avisos: string[] = [];
  const pintor = pintorDeCliente();
  const modulo = await cargarReal<Record<string, (props: Record<string, unknown>) => unknown>>(archivo, {
    aislarEntrada: { reales: ["@/lib/comunidades/foto-grande"] },
    stubs: { react: pintor.react, sonner: { toast: { error: (texto: string) => avisos.push(texto) } }, [PREPARAR]: { prepareProductImage: preparar } },
    globales: { URL: { createObjectURL: (f: File) => `blob:${f.name}`, revokeObjectURL() {} } },
  });
  const campo = pintor.montar(modulo[exporta]!, props);
  const tocarArchivo = () =>
    (buscarPorProp(campo.arbol(), "type", "file")[0]?.onChange as (e: unknown) => void)({ target: { files: [elegida], value: "" } });
  tocarArchivo();
  return { campo, avisos };
}

test("la foto de un evento admite 6 MB", async () => {
  const elegidas: File[] = [];
  const props = { vista: { tipo: "ninguna" }, deshabilitado: false, onElegir: (f: File) => elegidas.push(f), onQuitar() {} };
  const con = (megas: number) =>
    elegir("components/comunidades/eventos/evento-foto-campo.tsx", "EventoFotoCampo", props, foto(megas), async () => new Blob());
  assert.deepEqual((await con(6)).avisos, []);
  assert.deepEqual((await con(151)).avisos, ["La foto debe pesar 150 MB o menos."]);
  assert.equal(elegidas.length, 1);
});

const GRUPO = ["components/comunidades/community-photo-input.tsx", "CommunityPhotoInput", { nombre: "Vecinos", foto: null, onChange() {} }] as const;

test("la foto de la comunidad se encoge antes de recortarla, y mientras lo dice", async () => {
  const { campo, avisos } = await elegir(...GRUPO, foto(6), async () => new Blob(["chica"]));
  assert.match(textoDe(campo.arbol()), /Preparando la foto…/);
  await reposo();
  assert.equal(buscarPorProp(campo.arbol(), "mediaType", "image")[0]?.mediaSrc, "blob:foto.jpg");
  assert.match(textoDe(campo.arbol()), /Elegir foto/);
  assert.deepEqual(avisos, []);
});

test("si la foto de la comunidad no se puede abrir, lo dice y deja elegir otra", async () => {
  const { campo, avisos } = await elegir(...GRUPO, foto(6), async () => {
    throw new Error("x");
  });
  await reposo();
  assert.deepEqual(avisos, ["No pudimos abrir esa foto. Elige otra."]);
  assert.equal(buscarPorProp(campo.arbol(), "type", "file")[0]?.disabled, false);
});
