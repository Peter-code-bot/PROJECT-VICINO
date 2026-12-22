/**
 * «Resolver y ocultar» en el reporte de una persona abre el mismo dialogo de la
 * clave que «Suspender autor»: ocultarla es suspenderla. En los demas reportes
 * sigue siendo un solo toque.
 *
 * Sin navegador: el componente se llama como una funcion, con unos hooks
 * minimos que guardan su estado entre pintadas.
 *
 *   cd apps/web && node --import tsx --test app/admin/moderation/resolver-y-ocultar-persona.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { MENSAJE_SIN_RESPUESTA } from "../../../lib/sin-lanzar";

type Fila = typeof import("./report-row-actions");
type Props = Parameters<Fila["ReportRowActions"]>[0];

const texto = (nodo: unknown): string => {
  if (Array.isArray(nodo)) return nodo.map(texto).join("");
  if (typeof nodo === "object" && nodo !== null) return texto((nodo as { props?: { children?: unknown } }).props?.children);
  return typeof nodo === "string" || typeof nodo === "number" ? String(nodo) : "";
};

async function pintar(
  props: Partial<Props>,
  respuesta: { error?: string; success?: boolean } | Error = { success: true },
) {
  const llamadas: unknown[][] = [];
  const avisos: string[] = [];
  const casillas: unknown[] = [];
  let turno = 0;
  const accion = (nombre: string) => async (...argumentos: unknown[]) => {
    llamadas.push([nombre, ...argumentos]);
    // Sin red, una accion del servidor lanza en vez de contestar.
    if (respuesta instanceof Error) throw respuesta;
    return respuesta;
  };
  const { ReportRowActions } = await cargarReal<Fila>("app/admin/moderation/report-row-actions.tsx", {
    globales: { document: { body: null } },
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const numero = turno++;
          if (!(numero in casillas)) casillas[numero] = inicial;
          return [casillas[numero], (valor: unknown) => void (casillas[numero] = valor)];
        },
        useRef: (inicial: unknown) => ({ current: inicial }),
        useEffect: () => {},
        useTransition: () => [false, (fn: () => unknown) => void fn()],
      },
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      sonner: { toast: { success: (t: string) => avisos.push(t), error: (t: string) => avisos.push(t) } },
      "next/navigation": { useRouter: () => ({ refresh: () => {} }) },
      "./actions": {
        resolveReport: accion("resolveReport"),
        suspendUser: accion("suspendUser"),
        unsuspendUser: accion("unsuspendUser"),
        dismissReport: accion("dismissReport"),
      },
    },
  });
  const arbol = () => {
    turno = 0;
    return ReportRowActions({ reportId: "reporte", targetId: "persona", targetType: "user", ...props });
  };
  const uno = (tipo: string, nombre?: string) => {
    const hallados = buscarElementos(arbol(), tipo).filter((el) => nombre === undefined || texto(el) === nombre);
    assert.equal(hallados.length, 1, `${tipo} ${nombre ?? ""}`);
    return hallados[0]?.props as Record<string, (...argumentos: unknown[]) => unknown>;
  };
  return {
    llamadas,
    avisos,
    dialogo: () => buscarElementos(arbol(), "form").length === 1,
    texto: () => texto(arbol()),
    tocar: (nombre: string) => uno("button", nombre).onClick?.(),
    escribirClave: (value: string) => uno("input").onChange?.({ target: { value } }),
    confirmar: async () => {
      uno("form").onSubmit?.({ preventDefault: () => {} });
      await new Promise((listo) => setImmediate(listo));
    },
  };
}

test("en una persona pide la clave, dice las dos cosas que hace y la manda con el reporte", async () => {
  const fila = await pintar({ isAdmin: true });
  fila.tocar("Resolver y ocultar");
  assert.deepEqual(fila.llamadas, [], "tocar el boton no resuelve nada todavia");
  assert.equal(fila.dialogo(), true);
  assert.match(fila.texto(), /Resolver el reporte y suspender la cuenta\./);

  fila.escribirClave("la-clave");
  await fila.confirmar();
  assert.deepEqual(fila.llamadas, [["resolveReport", "reporte", { hideTarget: true, claveDeSeguridad: "la-clave" }]]);
  assert.deepEqual(fila.avisos, ["Resuelto y ocultado"]);
  assert.equal(fila.dialogo(), false);
});

test("si no se acepta, el motivo se queda en el dialogo para corregir la clave", async () => {
  const fila = await pintar({ isAdmin: true }, { error: "Clave de seguridad incorrecta." });
  fila.tocar("Resolver y ocultar");
  fila.escribirClave("otra");
  await fila.confirmar();
  assert.equal(fila.dialogo(), true);
  assert.match(fila.texto(), /Clave de seguridad incorrecta\./);
  assert.deepEqual(fila.avisos, []);
});

test("si la llamada se corta, el dialogo lo dice y se puede cerrar", async () => {
  const fila = await pintar({ isAdmin: true }, new Error("Failed to fetch"));
  fila.tocar("Resolver y ocultar");
  fila.escribirClave("la-clave");
  await fila.confirmar();
  assert.equal(fila.dialogo(), true);
  assert.ok(fila.texto().includes(MENSAJE_SIN_RESPUESTA));
  assert.deepEqual(fila.avisos, []);
  fila.tocar("Cancelar");
  assert.equal(fila.dialogo(), false);
});

test("cancelar no se arrastra: «Suspender autor» despues solo suspende", async () => {
  const fila = await pintar({ isAdmin: true });
  fila.tocar("Resolver y ocultar");
  fila.tocar("Cancelar");
  assert.equal(fila.dialogo(), false);
  fila.tocar("Suspender autor");
  assert.match(fila.texto(), /Suspender cuenta de usuario\./);
  fila.escribirClave("la-clave");
  await fila.confirmar();
  assert.deepEqual(fila.llamadas, [["suspendUser", "persona", "la-clave"]]);
  assert.deepEqual(fila.avisos, ["Usuario suspendido"]);
});

test("lo demas sigue siendo un solo toque: otros reportes, y quien modera en el de una persona", async () => {
  const anuncio = await pintar({ targetType: "listing", isAdmin: true });
  anuncio.tocar("Resolver y ocultar");
  assert.equal(anuncio.dialogo(), false);
  assert.deepEqual(anuncio.llamadas, [["resolveReport", "reporte", { hideTarget: true }]]);

  const moderador = await pintar({ isAdmin: false });
  moderador.tocar("Marcar resuelto");
  assert.equal(moderador.dialogo(), false);
  assert.deepEqual(moderador.llamadas, [["resolveReport", "reporte", { hideTarget: false }]]);
});
