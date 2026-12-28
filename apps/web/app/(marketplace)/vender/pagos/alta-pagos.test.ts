/**
 * El alta del vendedor dentro de la app. El navegador de Stripe se abre encima y la
 * pantalla sigue montada: lo que decia antes de abrirlo no puede quedarse si ya no es cierto.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PAGO_CON_TARJETA } from "../../../../lib/ayuda/pago-con-tarjeta";
import { datosEstadoAltaSchema, type DatosEstadoAlta } from "../../../../lib/pagos/tipos";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";

type Modulo = typeof import("./alta-pagos");
type Enlace = { ok: true; datos: { url: string } } | { ok: false; error: string };

const ENLACE = "https://connect.stripe.com/setup/e/sintetico";
const VENCIDO = /El enlace para completar tus datos venció/;
const PENDIENTE: DatosEstadoAlta = { habilitado: true, estado: "pendiente", puedeCobrar: false };
const siguiente = () => new Promise((listo) => setImmediate(listo));

/** La pantalla real, con un React que recuerda sus estados entre una pintada y la siguiente. */
async function abrirPantalla(enlaceVencido: boolean, enlace: Enlace = { ok: true, datos: { url: ENLACE } }, alta = PENDIENTE) {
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
          estadoAlta: async () => ({ ok: true, datos: datosEstadoAltaSchema.parse(alta) }),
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

test("antes de mandar a Stripe dice lo que pide, y que ese teléfono lo verán sus clientes", async () => {
  for (const [estado, boton] of [[null, "Activar Pago al recibir"], ["pendiente", "Continuar con el alta"], ["restringida", "Continuar con el alta"]] as const) {
    const texto = (await abrirPantalla(false, undefined, { ...PENDIENTE, estado })).texto();
    const lista = texto.slice(texto.indexOf("Ten esto a la mano"), texto.indexOf(boton));
    for (const dato of [/Stripe/, /unos minutos/, /RFC/, /CLABE/, /identificación oficial/, /A qué te dedicas/, /teléfono que verán tus clientes/]) {
      assert.match(lista, dato, `${estado}: antes de «${boton}»`);
    }
    assert.match(lista, /página donde se vea lo que vendes\. Si no tienes, .*página de Facebook o Instagram, si se ve sin contraseña/);
  }
});

test("a quien no tiene página web le propone primero la suya de VICINO, con las mismas palabras que la ayuda", async () => {
  const lista = (await abrirPantalla(false)).texto();
  const ayuda = PAGO_CON_TARJETA.preguntas.find(({ id }) => id === "pagina-web-para-stripe");
  const enLaAyuda = [...(ayuda?.pasos ?? []), ayuda?.texto].join(" ").toLowerCase();
  const palabras = [
    "pon el enlace de tu página pública de VICINO",
    "abre tu perfil, toca los tres puntos y elige «Compartir perfil»",
    "al menos una publicación activa",
    "también puedes poner el enlace completo de tu página de Facebook o Instagram, si se ve sin contraseña",
  ];
  const lugares = palabras.map((frase) => {
    assert.ok(enLaAyuda.includes(frase.toLowerCase()), `la ayuda ya no dice «${frase}»`);
    return lista.toLowerCase().indexOf(frase.toLowerCase());
  });
  assert.ok(!lugares.includes(-1), lista);
  assert.deepEqual(lugares, [...lugares].sort((a, b) => a - b), "primero la de VICINO");
});

test("a quien ya no tiene nada que llenar no se le pide nada", async () => {
  for (const alta of [
    { habilitado: true, estado: "activa", puedeCobrar: true },
    { habilitado: true, estado: "suspendida", puedeCobrar: false },
    { habilitado: true, estado: "desconectada", puedeCobrar: false },
    { habilitado: false, estado: null, puedeCobrar: false },
  ] as const) {
    const texto = (await abrirPantalla(false, undefined, alta)).texto();
    assert.doesNotMatch(texto, /Ten esto a la mano|RFC|Activar Pago al recibir|Continuar con el alta/, String(alta.estado));
  }
});

test("en la pausa de todos no se le habla de sus cobros ni se le pide que escriba; si solo es la suya, como siempre", async () => {
  const detenida: DatosEstadoAlta = { habilitado: true, estado: "suspendida", puedeCobrar: false };
  const deTodos = (await abrirPantalla(false, undefined, { ...detenida, pausaGeneral: true })).texto();
  assert.match(deTodos, /Los cobros con tarjeta están en pausa en todo VICINO\. Por ahora no tienes que hacer nada\./);
  assert.doesNotMatch(deTodos, /tus cobros|escríbenos/i);
  // Sin ese dato no se sabe por qué está detenida.
  for (const alta of [detenida, { ...detenida, pausaGeneral: false }]) {
    assert.match((await abrirPantalla(false, undefined, alta)).texto(), /Tus cobros con tarjeta están pausados\. Si no sabes por qué, escríbenos\./);
  }
});

test("sin un enlace vencido no se habla de vencimientos", async () => {
  const pantalla = await abrirPantalla(false);
  assert.doesNotMatch(pantalla.texto(), VENCIDO);
  await pantalla.continuar();
  assert.doesNotMatch(pantalla.texto(), VENCIDO);
});
