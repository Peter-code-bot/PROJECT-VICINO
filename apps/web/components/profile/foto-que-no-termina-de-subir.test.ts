/**
 * Guardar la foto de perfil con una red que deja de contestar sin cortarse. Mientras guarda, la ventana del recorte no se
 * puede cerrar: ni Cancelar, ni Escape, ni el fondo. Así que la espera tiene un tope: al llegar se dice, y se puede
 * reintentar o salir.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const NO_SE_GUARDO = "No se pudo guardar tu foto. Revisa tu conexión e intenta de nuevo.";
const CORTE = new Blob(["corte"], { type: "image/jpeg" });
const Recortador = () => null;
type Ventana = { saving: boolean; onSave: (corte: Blob) => Promise<void> };
type Respuesta = { error: null };

async function conLaFotoRecortada(red: { subir: () => Promise<Respuesta>; anotar?: () => Promise<Respuesta> }) {
  const avisos: string[] = [];
  const anotadas: unknown[] = [];
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const { AvatarWithUpload } = await cargarReal<{ AvatarWithUpload: (props: object) => unknown }>("components/profile/avatar-with-upload.tsx", {
    stubs: {
      react,
      "next/dynamic": { default: () => Recortador },
      "next/navigation": { useRouter: () => ({ refresh: () => undefined }) },
      "./avatar-cropper-modal": { AvatarCropperModal: Recortador },
      "@/lib/crop-image": { fileToDataURL: async () => "data:image/jpeg;base64,AA==" },
      "@/lib/avisar-error": { avisarError: (texto: string) => void avisos.push(texto) },
      "@/lib/supabase/client": {
        createClient: () => ({
          storage: { from: () => ({ upload: red.subir, getPublicUrl: (ruta: string) => ({ data: { publicUrl: `https://fotos.invalid/${ruta}` } }) }) },
          from: () => ({ update: (fila: unknown) => ({ eq: () => { anotadas.push(fila); return red.anotar?.() ?? Promise.resolve({ error: null }); } }) }),
        }),
      },
    },
    aislarEntrada: { reales: ["@/components/home/pestana-diferida", "@/lib/auth/con-tope"] },
  });
  const pantalla = pintor.montar(AvatarWithUpload, { userId: "u1", currentAvatarUrl: null, displayName: "Ana", isOwnProfile: true });
  const pintar = () => { pantalla.arbol(); correr(); return pantalla.arbol(); };
  const campo = buscarElementos(pintar(), "input")[0]!.props as { onChange: (evento: object) => Promise<void> };
  await campo.onChange({ target: { value: "", files: [new File(["x"], "foto.jpg", { type: "image/jpeg" })] } });
  return { avisos, anotadas, ventana: () => buscarElementos(pintar(), Recortador)[0]?.props as Ventana | undefined };
}

const asentar = () => new Promise((listo) => setImmediate(listo));

test("si la subida deja de contestar, lo dice y la ventana se puede usar otra vez", async (t) => {
  let llegar: (respuesta: Respuesta) => void = () => undefined;
  const foto = await conLaFotoRecortada({ subir: () => new Promise((listo) => { llegar = listo; }) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  void foto.ventana()!.onSave(CORTE);
  assert.equal(foto.ventana()?.saving, true);
  t.mock.timers.tick(89_000);
  await asentar();
  assert.deepEqual([foto.ventana()?.saving, foto.avisos], [true, []], "a una red lenta se le espera");
  t.mock.timers.tick(1_000);
  await asentar();
  assert.deepEqual([foto.ventana()?.saving, foto.avisos], [false, [NO_SE_GUARDO]]);

  // Ya se dijo que no se guardó, y quizá canceló: si la subida termina tarde, su perfil no cambia.
  llegar({ error: null });
  await asentar();
  assert.deepEqual(foto.anotadas, []);
});

test("si lo que no contesta es el perfil, tampoco se queda esperando", async (t) => {
  const foto = await conLaFotoRecortada({ subir: async () => ({ error: null }), anotar: () => new Promise(() => undefined) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  void foto.ventana()!.onSave(CORTE);
  await asentar();
  assert.equal(foto.anotadas.length, 1);
  t.mock.timers.tick(20_000);
  await asentar();
  assert.deepEqual([foto.ventana()?.saving, foto.avisos], [false, [NO_SE_GUARDO]]);
});

test("con red, guarda la foto y cierra la ventana", async () => {
  const foto = await conLaFotoRecortada({ subir: async () => ({ error: null }) });
  await foto.ventana()!.onSave(CORTE);
  assert.equal(foto.ventana(), undefined);
  assert.equal(foto.anotadas.length, 1);
  assert.match(String((foto.anotadas[0] as { foto: string }).foto), /^https:\/\/fotos\.invalid\/u1\/avatar-\d+\.jpg$/);
  assert.deepEqual(foto.avisos, []);
});
