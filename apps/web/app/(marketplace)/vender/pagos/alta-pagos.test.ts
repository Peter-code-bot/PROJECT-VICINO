/**
 * El alta del vendedor dentro de la app. El navegador de Stripe se abre encima y la
 * pantalla sigue montada: lo que decia antes de abrirlo no puede quedarse si ya no es cierto.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";

type Modulo = typeof import("./alta-pagos");
type Enlace = { ok: true; datos: { url: string } } | { ok: false; error: string };

const ENLACE = "https://connect.stripe.com/setup/e/sintetico";
const VENCIDO = /El enlace para completar tus datos venció/;
const siguiente = () => new Promise((listo) => setImmediate(listo));

/** La pantalla real, con un React que recuerda sus estados entre una pintada y la siguiente. */
async function abrirPantalla(enlaceVencido: boolean, enlace: Enlace = { ok: true, datos: { url: ENLACE } }) {
  const memoria: unknown[] = [];
  const abiertos: string[] = [];
  let turno = 0;
  let montada = false;
  let alCerrar = () => {};
  const { AltaPagos } = await cargarReal<Modulo>("app/(marketplace)/vender/pagos/alta-pagos.tsx", {
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = turno++;
          if (!(n in memoria)) memoria[n] = inicial;
          return [memoria[n], (valor: unknown) => { memoria[n] = valor; }];
        },
        useMemo: (crear: () => unknown) => {
          const n = turno++;
          return (memoria[n] ??= crear());
        },
        useCallback: (fn: unknown) => fn,
        useEffect: (efecto: () => void) => {
          if (!montada) efecto();
          montada = true;
        },
      },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => true } },
      "@capacitor/browser": {
        Browser: {
          open: async ({ url }: { url: string }) => { abiertos.push(url); },
          addListener: async (_evento: string, cb: () => void) => {
            alCerrar = cb;
            return { remove: async () => {} };
          },
        },
      },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/lib/pagos/cliente": {
        crearClientePagos: () => ({
          estadoAlta: async () => ({ ok: true, datos: { habilitado: true, estado: "pendiente", puedeCobrar: false } }),
          iniciarAlta: async () => enlace,
        }),
      },
    },
  });
  const pintar = () => {
    turno = 0;
    return AltaPagos({ volviendoDelProveedor: false, enlaceVencido });
  };
  const texto = () => renderToStaticMarkup(pintar()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  texto();
  await siguiente();
  return {
    abiertos,
    texto,
    continuar: async () => {
      const boton = buscarElementos(pintar(), "button").find(({ props }) =>
        JSON.stringify(props?.children).includes("Continuar con el alta"));
      assert.ok(boton, "no sale el boton para continuar");
      (boton.props?.onClick as () => void)();
      await siguiente();
    },
    cerrarNavegador: async () => {
      alCerrar();
      await siguiente();
    },
  };
}

test("al abrir un enlace nuevo se quita el aviso de que el anterior venció", async () => {
  const pantalla = await abrirPantalla(true);
  assert.match(pantalla.texto(), VENCIDO);
  await pantalla.continuar();
  assert.deepEqual(pantalla.abiertos, [ENLACE]);
  assert.doesNotMatch(pantalla.texto(), VENCIDO);
  await pantalla.cerrarNavegador();
  assert.match(pantalla.texto(), /Falta completar tus datos con el procesador de pagos/);
  assert.doesNotMatch(pantalla.texto(), VENCIDO);
});

test("si el enlace nuevo no se pudo abrir, el aviso se queda junto al error", async () => {
  // Stripe no lo da.
  const sinEnlace = await abrirPantalla(true, { ok: false, error: "proveedor_no_disponible" });
  await sinEnlace.continuar();
  assert.deepEqual(sinEnlace.abiertos, []);
  assert.match(sinEnlace.texto(), VENCIDO);
  assert.match(sinEnlace.texto(), /El procesador de pagos no responde/);
  // Stripe lo da y el navegador no abre: uno que no es https no se abre nunca.
  const sinNavegador = await abrirPantalla(true, { ok: true, datos: { url: "http://connect.stripe.com/x" } });
  await sinNavegador.continuar();
  assert.deepEqual(sinNavegador.abiertos, []);
  assert.match(sinNavegador.texto(), VENCIDO);
  assert.match(sinNavegador.texto(), /No se pudo completar\. Intenta de nuevo\./);
});

test("le dice que acepte la compra antes de entregar: sin eso, a quien compra no le sale el boton para pagar", async () => {
  assert.match((await abrirPantalla(false)).texto(), /Acepta su compra en el chat antes de entregar/);
});

test("sin un enlace vencido no se habla de vencimientos", async () => {
  const pantalla = await abrirPantalla(false);
  assert.doesNotMatch(pantalla.texto(), VENCIDO);
  await pantalla.continuar();
  assert.doesNotMatch(pantalla.texto(), VENCIDO);
});
