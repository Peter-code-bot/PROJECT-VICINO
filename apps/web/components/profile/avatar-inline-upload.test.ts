/**
 * La foto avisa a su pantalla que está ocupada, y la pantalla apaga sus botones.
 *
 * Si la foto desaparecía estando ocupada (Atrás con el recortador abierto o a
 * media subida) nadie retiraba el aviso y el registro se quedaba trabado.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const esperar = () => new Promise((seguir) => setTimeout(seguir, 5));

/** La pantalla que tiene la foto: su aviso de ocupada y la foto que recibe. */
function pantallaConFoto() {
  const avisos: boolean[] = [];
  const fotos: string[] = [];
  return { avisos, fotos, ocupada: () => avisos.at(-1), onBusyChange: (busy: boolean) => { avisos.push(busy); } };
}

/** Monta la foto real. Como en React, primero corren las limpiezas y luego los efectos que cambiaron. */
async function montarFoto(pantalla: ReturnType<typeof pantallaConFoto>, { conRecorte = false } = {}) {
  const pintor = pintorDeCliente();
  const efectos: Array<{ deps: unknown[]; limpiar?: () => void }> = [];
  let turno = 0;
  let cambiaron: Array<{ numero: number; deps: unknown[]; efecto: () => void | (() => void) }> = [];
  let terminarSubida!: (resultado: { error: null }) => void;
  const subida = new Promise((listo) => { terminarSubida = listo; });
  const url = `https://x.invalid/foto-${pantalla.avisos.length}.jpg`;
  const { AvatarInlineUpload } = await cargarReal<{ AvatarInlineUpload: (props: object) => unknown }>(
    "components/profile/avatar-inline-upload.tsx",
    {
      stubs: {
        react: {
          ...pintor.react,
          useCallback: (funcion: unknown) => funcion,
          useEffect: (efecto: () => void, deps: unknown[]) => {
            const numero = turno++;
            const antes = efectos[numero]?.deps;
            if (!antes || deps.some((dep, i) => !Object.is(dep, antes[i]))) cambiaron.push({ numero, deps, efecto });
          },
        },
        "next/dynamic": { default: () => "recortador" },
        "@/lib/crop-image": { fileToDataURL: async () => "data:image/jpeg;base64,AA==" },
        "@/lib/supabase/client": {
          createClient: () => ({
            auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
            storage: { from: () => ({ upload: () => subida, getPublicUrl: () => ({ data: { publicUrl: url } }) }) },
          }),
        },
      },
      aislarEntrada: { reales: ["@/lib/storage/cache"] },
      globales: {
        window: { createImageBitmap: async () => ({ width: 10, height: 10, close() {} }) },
        document: {
          createElement: () => ({
            getContext: () => ({ drawImage() {} }),
            toBlob: (listo: (blob: Blob) => void) => listo(new Blob(["x"])),
          }),
        },
      },
    },
  );
  const vista = pintor.montar(AvatarInlineUpload, {
    initial: "A", avatarUrl: "", conRecorte, onError() {},
    onUploadSuccess: (foto: string) => { pantalla.fotos.push(foto); },
    onBusyChange: pantalla.onBusyChange,
  });
  const pintar = () => {
    turno = 0;
    cambiaron = [];
    const arbol = vista.arbol();
    for (const { numero } of cambiaron) efectos[numero]?.limpiar?.();
    for (const { numero, deps, efecto } of cambiaron) efectos[numero] = { deps, limpiar: efecto() ?? undefined };
    return arbol;
  };
  pintar();
  return {
    url,
    /** Elige una foto y deja que avance hasta el recortador o hasta la subida. */
    elegir: async () => {
      const alElegir = buscarElementos(pintar(), "input")[0]!.props!.onChange as (evento: object) => void;
      alElegir({ target: { value: "", files: [new File(["x"], "foto.jpg", { type: "image/jpeg" })] } });
      pintar();
      await esperar();
      pintar();
    },
    terminarSubida: async () => { terminarSubida({ error: null }); await esperar(); },
    pintar,
    desaparecer: () => { for (const { limpiar } of efectos) limpiar?.(); },
  };
}

for (const [caso, conRecorte] of [["con el recortador abierto", true], ["a media subida", false]] as const) {
  test(`si la foto desaparece ${caso}, la pantalla deja de estar ocupada`, async () => {
    const pantalla = pantallaConFoto();
    const foto = await montarFoto(pantalla, { conRecorte });
    await foto.elegir();
    assert.equal(pantalla.ocupada(), true);
    foto.desaparecer();
    assert.equal(pantalla.ocupada(), false, "la siguiente pantalla no se queda con los botones apagados");
  });
}

test("mientras sigue a la vista, no deja de estar ocupada entre un paso y otro", async () => {
  const pantalla = pantallaConFoto();
  const foto = await montarFoto(pantalla);
  await foto.elegir();
  assert.deepEqual(pantalla.avisos, [false, true]);
  await foto.terminarSubida();
  foto.pintar();
  assert.deepEqual(pantalla.avisos, [false, true, false]);
});

test("al volver a entrar, lo que termina de la foto anterior no apaga la que se está subiendo", async () => {
  const pantalla = pantallaConFoto();
  const anterior = await montarFoto(pantalla);
  await anterior.elegir();
  anterior.desaparecer();
  const nueva = await montarFoto(pantalla);
  assert.equal(pantalla.ocupada(), false, "se entra con los botones encendidos");
  await nueva.elegir();
  assert.equal(pantalla.ocupada(), true);
  await anterior.terminarSubida();
  assert.deepEqual(pantalla.fotos, [anterior.url], "la foto elegida antes llega aunque se haya regresado");
  assert.equal(pantalla.ocupada(), true, "la nueva sigue subiendo");
  await nueva.terminarSubida();
  nueva.pintar();
  assert.equal(pantalla.ocupada(), false);
});
