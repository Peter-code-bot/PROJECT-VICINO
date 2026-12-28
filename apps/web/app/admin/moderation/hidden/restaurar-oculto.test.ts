/**
 * El boton de «Contenido oculto»: devuelve cada cosa con la misma accion que su
 * cola. Una cuenta ademas pide la clave de seguridad del panel.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { TipoQueSeOculta } from "../../../../lib/admin/contenido-oculto";
import { MENSAJE_SIN_RESPUESTA } from "../../../../lib/sin-lanzar";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../../lib/pruebas/pintar-cliente";

type Acciones = typeof import("../actions");
type Modulo = typeof import("./restaurar-oculto");

const ID = "00000000-0000-4000-8000-00000000000a";

const RESTAURABLES = [
  ["listing", "Restaurar producto", "unhideListing"],
  ["review", "Restaurar reseña", "unhideReview"],
  ["message", "Restaurar mensaje", "unhideMessage"],
  ["community_post", "Restaurar publicación", "unhideCommunityPost"],
  ["community_event", "Restaurar evento", "unhideCommunityEvent"],
  ["community", "Restaurar comunidad", "unhideCommunity"],
] as const satisfies ReadonlyArray<readonly [TipoQueSeOculta, string, keyof Acciones]>;

async function pintar(tipo: TipoQueSeOculta, respuesta: { error?: string; success?: boolean } | Error = { success: true }) {
  const llamadas: unknown[][] = [];
  const avisos: Array<["bien" | "mal", string]> = [];
  const refrescos: true[] = [];
  const pintor = pintorDeCliente();
  const accion = (nombre: string) => async (...argumentos: unknown[]) => {
    llamadas.push([nombre, ...argumentos]);
    // Sin red, una accion del servidor lanza en vez de contestar.
    if (respuesta instanceof Error) throw respuesta;
    return respuesta;
  };
  const { RestaurarOculto } = await cargarReal<Modulo>("app/admin/moderation/hidden/restaurar-oculto.tsx", {
    stubs: {
      react: pintor.react,
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      sonner: {
        toast: {
          success: (texto: string) => avisos.push(["bien", texto]),
          error: (texto: string) => avisos.push(["mal", texto]),
        },
      },
      "next/navigation": { useRouter: () => ({ refresh: () => refrescos.push(true) }) },
      // Lo trae report-row-actions, de donde sale como se restaura cada cosa.
      "@/components/comunidades/confirmar-dialog": { ConfirmarDialog: () => null },
      "./actions": Object.fromEntries(
        [...RESTAURABLES.map(([, , nombre]) => nombre), "resolveReport", "dismissReport", "suspendUser", "unsuspendUser"].map(
          (nombre) => [nombre, accion(nombre)],
        ),
      ),
      "../actions": { unsuspendUser: accion("unsuspendUser") },
    },
  });
  return { boton: pintor.montar(RestaurarOculto, { tipo, id: ID }), llamadas, avisos, refrescos };
}

for (const [tipo, nombre, accion] of RESTAURABLES) {
  test(`${tipo}: «${nombre}» lo devuelve y la lista se actualiza`, async () => {
    const { boton, llamadas, avisos, refrescos } = await pintar(tipo);
    assert.deepEqual(boton.botones(), [nombre]);
    await boton.tocar(nombre);
    assert.deepEqual(llamadas, [[accion, ID]]);
    assert.equal(avisos[0]?.[0], "bien");
    assert.equal(refrescos.length, 1);
  });
}

test("si la base dice que no, sale el motivo y la lista se queda igual", async () => {
  const { boton, avisos, refrescos } = await pintar("listing", { error: "No tienes permiso para hacer esto." });
  await boton.tocar("Restaurar producto");
  assert.deepEqual(avisos, [["mal", "No tienes permiso para hacer esto."]]);
  assert.equal(refrescos.length, 0);
});

test("si la llamada se corta no dice que fallo: no se sabe", async () => {
  const { boton, avisos } = await pintar("review", new TypeError("Failed to fetch"));
  await boton.tocar("Restaurar reseña");
  assert.deepEqual(avisos, [["mal", MENSAJE_SIN_RESPUESTA]]);
});

test("una cuenta no se restaura sin la clave, y con ella si", async () => {
  const { boton, llamadas, avisos, refrescos } = await pintar("user");
  await assert.rejects(boton.tocar("Restaurar cuenta"), /desactivado/);
  const uno = (etiqueta: string) =>
    buscarElementos(boton.arbol(), etiqueta)[0]?.props as Record<string, (evento: unknown) => unknown>;
  uno("input").onChange?.({ target: { value: "la-clave" } });
  uno("form").onSubmit?.({ preventDefault: () => {} });
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual(llamadas, [["unsuspendUser", ID, "la-clave"]]);
  assert.equal(avisos[0]?.[0], "bien");
  assert.equal(refrescos.length, 1);
});
