/**
 * Un error pintado en la pantalla que pide recargar tiene que traer con qué hacerlo.
 *
 * Dentro de la app casi ninguna pantalla tiene cómo: ni barra del navegador ni jalar
 * para actualizar.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Componente = (props: Record<string, unknown>) => unknown;

async function boton(mensaje: string) {
  let recargas = 0;
  const { BotonActualizar } = await cargarReal<{ BotonActualizar: Componente }>("components/shared/boton-actualizar.tsx", {
    globales: { window: { location: { reload: () => { recargas += 1; } } } },
  });
  const [pintado] = buscarElementos(BotonActualizar({ mensaje }), "button");
  return { texto: pintado ? textoDe(pintado) : null, tocar: () => (pintado?.props?.onClick as () => void)(), recargas: () => recargas };
}

test("solo sale si el error pide recargar, y recarga", async () => {
  assert.equal((await boton("No se pudo guardar. Intenta de nuevo.")).texto, null);
  assert.equal((await boton("")).texto, null);
  const visible = await boton("No encontramos tu perfil. Recarga la página para continuar.");
  assert.equal(visible.texto, "Actualizar");
  visible.tocar();
  assert.equal(visible.recargas(), 1);
});

/** El mensaje que la pantalla le pasa al botón: el mismo que está pintado. */
function mensajeDelBoton(arbol: unknown, Boton: unknown): unknown {
  return buscarElementos(arbol, Boton)[0]?.props?.mensaje;
}

test("Verificación: si la solicitud ya no está, el error trae el botón", async () => {
  const pintor = pintorDeCliente();
  const BotonActualizar = () => null;
  const { VerificationUpload } = await cargarReal<{ VerificationUpload: Componente }>("app/seller/verificacion/verification-upload.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ refresh: () => undefined }) },
      "@/components/shared/boton-actualizar": { BotonActualizar },
      "@/lib/verificacion/preparar-documento": { prepararDocumento: async () => new Blob(["foto"], { type: "image/jpeg" }) },
      "@/lib/supabase/client": {
        createClient: () => ({
          storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ data: [], error: null }) }) },
          // La fila no aparece ni para leerla ni para guardarla: la borraron desde otro lado.
          from: () => ({
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { status: "pending" }, error: null }) }) }),
            update: () => ({ eq: () => ({ filter: () => ({ select: async () => ({ data: [], error: null }) }) }) }),
          }),
        }),
      },
    },
    aislarEntrada: { reales: ["lucide-react", "@vicino/shared", "@/lib/utils", "@/lib/auth/con-tope"] },
    globales: { URL: { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined } },
  });
  const pantalla = pintor.montar(VerificationUpload, {
    userId: "u1", yaConsintio: true, verification: null, sellerVerification: { id: "fila", status: "pending" },
  });
  const campo = buscarElementos(pantalla.arbol(), "input").find((input) => input.props?.id === "file-upload-ine_front");
  (campo?.props?.onChange as (evento: object) => void)({ target: { files: [{ type: "image/jpeg", size: 1000 }], value: "" } });
  await new Promise((seguir) => setTimeout(seguir, 30));
  const mensaje = mensajeDelBoton(pantalla.arbol(), BotonActualizar);
  assert.equal(mensaje, "No encontramos tu verificación. Recarga la pantalla e intenta de nuevo.");
  assert.ok(textoDe(pantalla.arbol()).includes(String(mensaje)));
});

test("Confirmar un canje: si la respuesta pide recargar, el error trae el botón", async () => {
  const pintor = pintorDeCliente();
  const BotonActualizar = () => null;
  const { ConfirmarCanjeForm } = await cargarReal<{ ConfirmarCanjeForm: Componente }>("app/seller/lealtad/confirmar-canje-form.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { success: () => undefined } },
      "next/navigation": { useRouter: () => ({ refresh: () => undefined }) },
      "./actions": { confirmarCanje: async () => ({ error: "No se pudo leer la respuesta. Actualiza la página." }) },
      "@/components/shared/boton-actualizar": { BotonActualizar },
    },
  });
  const pantalla = pintor.montar(ConfirmarCanjeForm, {});
  const [formulario] = buscarElementos(pantalla.arbol(), "form");
  (formulario?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => undefined });
  await new Promise((seguir) => setTimeout(seguir, 10));
  const mensaje = mensajeDelBoton(pantalla.arbol(), BotonActualizar);
  assert.equal(mensaje, "No se pudo leer la respuesta. Actualiza la página.");
  assert.ok(textoDe(pantalla.arbol()).includes(String(mensaje)));
});
