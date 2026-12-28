/**
 * La pantalla /pagar cuando la base todavia no sabe que el banco aparto el monto, cuando la orden dejo de estar
 * pendiente (la pago otra pestaña, la cancelaron, ya se cobro o se le acabo el tiempo) y cuando algo falla a
 * media compra: pregunta antes de pedir la tarjeta, siempre dice como quedo y siempre deja algo que hacer.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { createElement, type ElementType, type ReactNode } from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { TOPE_ACCION_MS } from "../auth/con-tope";
import { cargarReal, espia } from "../pruebas/cargar-real";
import type { DatosPrepararPago, EstadoOrden } from "./tipos";

type Modulo = typeof import("../../app/(marketplace)/pagar/[orden]/pagar-orden");
type Fallo = { ok: false; error: string };
interface Guion {
  /** Con que falla el preparar; sin esto sale el formulario de la tarjeta. */
  preparar?: string;
  /** Como esta la orden cuando la pantalla pregunta. */
  sincronizar: EstadoOrden | Fallo;
  /** Lo que contesta Stripe.js al tocar «Apartar el pago»; `null` es que si. */
  tarjeta?: { type: string; code?: string; message?: string } | "revienta" | "no contesta" | null;
  /** Stripe.js no se pudo descargar (sin conexion o con un bloqueador), o la descarga se queda a medias. */
  sinStripe?: boolean | "no termina";
}

const siguiente = () => new Promise((listo) => setImmediate(listo));
const REINTENTAR = /Reintentar/;
const FORMULARIO = /Apartar el pago/;
const APARTADO = /Listo: el monto quedó apartado/;
const SIN_RED: Fallo = { ok: false, error: "proveedor_no_disponible" };
const PAGO = { clientSecret: "secreto-sintetico", llavePublicable: "pk_test_1", cuentaConectada: "acct_1", monto: 10_000 } as unknown as DatosPrepararPago;

/** La pantalla real, ya asentada. Relee el guion en cada llamada: la prueba lo cambia entre toques. */
async function montar(guion: Guion) {
  const memoria: unknown[] = [];
  const llamadas: string[] = [];
  // Los reportes salen por aqui y no por @sentry/nextjs, que dentro de la app no manda nada.
  const reportarError = espia();
  let turno = 0;
  let efectos: Array<() => unknown> = [];
  let enviar: ((evento: { preventDefault: () => void }) => void) | undefined;
  let noCarga: ((evento: { error: { type: string; code?: string; payment_intent?: object } }) => void) | undefined;
  let aparece: (() => void) | undefined;
  let opcionesDelRecuadro: unknown;
  let botones = new Map<unknown, () => void>();
  const crear = (como: "jsx" | "jsxs") => (tipo: ElementType, props: Record<string, unknown>, clave?: string) => {
    if (tipo === "form") enviar = props.onSubmit as typeof enviar;
    if (props.onLoadError) {
      noCarga = props.onLoadError as typeof noCarga;
      aparece = props.onReady as typeof aparece;
      opcionesDelRecuadro = props.options;
    }
    if (tipo === "button" && props.onClick) botones.set(props.children, props.onClick as () => void);
    return runtime[como](tipo, props, clave);
  };
  const { PagarOrden } = await cargarReal<Modulo>("app/(marketplace)/pagar/[orden]/pagar-orden.tsx", {
    globales: { window: { location: { origin: "https://vicinomarket.com" } } },
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = turno++;
          if (!(n in memoria)) memoria[n] = inicial;
          return [memoria[n], (valor: unknown) => { memoria[n] = valor; }];
        },
        useRef: (inicial: unknown) => {
          const n = turno++;
          return (memoria[n] ??= { current: inicial });
        },
        useMemo: (calcular: () => unknown) => calcular(),
        useCallback: (fn: unknown) => fn,
        useEffect: (efecto: () => unknown) => void efectos.push(efecto),
      },
      "react/jsx-runtime": { ...runtime, jsx: crear("jsx"), jsxs: crear("jsxs") },
      "@sentry/nextjs": { getReplay: () => undefined, captureException: () => {} },
      "@/lib/observability/reportar": { reportarError },
      "@stripe/stripe-js/pure": {
        loadStripe: async () => {
          if (guion.sinStripe === "no termina") return new Promise(() => {});
          if (guion.sinStripe) throw new Error("Failed to load Stripe.js");
          return null;
        },
      },
      "@stripe/react-stripe-js": {
        Elements: (p: { children: ReactNode }) => p.children,
        PaymentElement: () => null,
        useStripe: () => ({
          confirmPayment: async () => {
            llamadas.push("confirmar");
            if (guion.tarjeta === "revienta") throw new Error("elements should have a mounted Payment Element");
            if (guion.tarjeta === "no contesta") return new Promise(() => {});
            return { error: guion.tarjeta ?? undefined };
          },
        }),
        useElements: () => ({}),
      },
      "next/link": { default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/lib/pagos/cliente": {
        crearClientePagos: () => ({
          prepararPago: async () => {
            llamadas.push("preparar");
            return guion.preparar ? { ok: false, error: guion.preparar } : { ok: true, datos: PAGO };
          },
          sincronizar: async () => {
            llamadas.push("sincronizar");
            const { sincronizar } = guion;
            return typeof sincronizar === "string" ? { ok: true, datos: { estado: sincronizar } } : sincronizar;
          },
        }),
      },
    },
  });
  const pintar = () => {
    turno = 0;
    efectos = [];
    botones = new Map();
    return renderToStaticMarkup(PagarOrden({ ordenId: "o1", rutaChat: "/chat/c1", montoCentavos: 10_000 }));
  };
  pintar();
  const DE_LA_PANTALLA = efectos.length;
  for (const efecto of efectos) efecto();
  await siguiente();
  return {
    pintar,
    llamadas,
    avisosASentry: reportarError.llamadas,
    recuadro: () => opcionesDelRecuadro,
    /** Stripe.js si cargo, pero el recuadro de la tarjeta no. */
    fallaElRecuadro: async () => {
      pintar();
      assert.ok(noCarga, "nadie escucha si el recuadro no carga");
      noCarga({ error: { type: "api_connection_error", payment_intent: { client_secret: PAGO.clientSecret } } });
      assert.doesNotMatch(pintar(), FORMULARIO, "mientras se pregunta como quedo no hay un boton que no responde");
      await siguiente();
    },
    /** Pone el recuadro en la pantalla: corre lo que deja puesto el formulario, sin repetir lo de la pantalla. */
    ponerElRecuadro: () => {
      assert.match(pintar(), FORMULARIO);
      const quitar = efectos.slice(DE_LA_PANTALLA).map((efecto) => efecto());
      return () => quitar.forEach((fn) => { if (typeof fn === "function") fn(); });
    },
    apareceElRecuadro: () => {
      assert.ok(aparece, "nadie escucha si el recuadro aparece");
      aparece();
    },
    /** Lo que haria un toque o un Enter antes de que aparezca el recuadro. */
    enviarSinRecuadro: async () => {
      assert.match(pintar(), /disabled=""[^>]*>(?:(?!<\/button>)[^])*Apartar el pago/, "sin recuadro no hay que pagar");
      enviar?.({ preventDefault: () => {} });
      await siguiente();
    },
    /** Con el recuadro ya puesto, toca «Apartar el pago» tantas veces seguidas, antes de que React vuelva a pintar. */
    pagar: async (veces = 1) => {
      pintar();
      aparece?.();
      const html = pintar();
      assert.match(html, FORMULARIO);
      assert.doesNotMatch(html, /disabled=""/, "el boton no responde");
      for (let n = 0; n < veces; n++) enviar?.({ preventDefault: () => {} });
      await siguiente();
    },
    tocar: async (texto: string) => {
      pintar();
      const boton = botones.get(texto);
      assert.ok(boton, `no hay boton «${texto}»`);
      boton();
      assert.ok(!pintar().includes(texto), "mientras contesta, se nota que el toque sirvio");
      await siguiente();
    },
  };
}

/** Abre la pantalla y devuelve lo que se lee al asentarse. */
async function abrir(guion: Guion) {
  const { pintar, llamadas } = await montar(guion);
  return { html: pintar(), llamadas };
}

/** Abre una orden pendiente, toca «Apartar el pago» y, cuando la pantalla vuelve a preguntar, la orden esta en `despues`. */
async function pagarCon(tarjeta: Guion["tarjeta"], despues: EstadoOrden, veces = 1) {
  const guion: Guion = { sincronizar: "pendiente_pago", tarjeta };
  const { pintar, pagar, llamadas } = await montar(guion);
  guion.sincronizar = despues;
  await pagar(veces);
  return { html: pintar(), llamadas };
}

test("antes de pedir la tarjeta se pregunta como va el pago: el banco pudo apartarlo y su aviso venir en camino", async () => {
  // Recargar, volver a entrar, regresar del banco o de iniciar sesion: la base todavia dice «pendiente».
  const { html, llamadas } = await abrir({ sincronizar: "autorizada" });
  assert.match(html, APARTADO);
  assert.doesNotMatch(html, FORMULARIO);
  assert.deepEqual(llamadas, ["sincronizar"], "no se prepara otro intento de un pago que ya quedo");

  const pendiente = await abrir({ sincronizar: "pendiente_pago" });
  assert.match(pendiente.html, FORMULARIO);
  assert.deepEqual(pendiente.llamadas, ["sincronizar", "preparar"]);
});

test("si no se pudo saber como va el pago, no pide la tarjeta: «Reintentar» vuelve a preguntar", async () => {
  const guion: Guion = { sincronizar: SIN_RED };
  const pantalla = await montar(guion);
  assert.match(pantalla.pintar(), REINTENTAR);
  assert.doesNotMatch(pantalla.pintar(), FORMULARIO);
  guion.sincronizar = "autorizada";
  await pantalla.tocar("Reintentar");
  assert.match(pantalla.pintar(), APARTADO);
  assert.deepEqual(pantalla.llamadas, ["sincronizar", "sincronizar"]);
});

test("si la orden ya se cerro, lo dice y manda al chat en vez de ofrecer otro intento", async () => {
  for (const [estado, dice] of [["cancelada", /Esta orden se canceló/], ["expirada", /Se acabó el tiempo/], ["reembolsada", /ya se reembolsó/]] as const) {
    const { html } = await abrir({ sincronizar: estado });
    assert.match(html, dice, estado);
    assert.match(html, /<a href="\/chat\/c1">Volver al chat/, estado);
    assert.doesNotMatch(html, REINTENTAR, estado);
  }
});

test("un pago que ya avanzo no dice que quedo apartado, ni manda por un codigo que ya se dio, ni parece un error", async () => {
  for (const estado of ["captura_pendiente", "captura_fallida", "cobrada", "en_disputa"] as const) {
    const { html } = await abrir({ sincronizar: estado });
    assert.match(html, /Este pago ya avanzó\. Mira cómo va en el chat\./, estado);
    assert.match(html, /<a href="\/chat\/c1">Volver al chat/, estado);
    assert.doesNotMatch(html, /quedó apartado|Ya estoy con el vendedor|Reintentar|text-danger/, estado);
  }
});

test("antes de apartar dice con que nombre sale el cargo: quien no lo reconoce lo reclama a su banco", async () => {
  const { html } = await abrir({ sincronizar: "pendiente_pago" });
  const antes = html.slice(0, html.indexOf("Apartar el pago"));
  assert.match(antes, /En tu estado de cuenta, el cargo no sale a nombre de VICINO\. Sale lo que registró quien te vende: su nombre, el de su negocio o la dirección de su página web\./);
  assert.equal(html.match(/tarjeta de débito/g)?.length, 1, "lo del debito se dice una vez");
});

test("cuando ya no hay nada que apartar, la pantalla deja de explicar el apartado", async () => {
  const explicacion = /Monto a apartar|nadie lo cobra todavía|puede mostrar el apartado|estado de cuenta/;
  for (const estado of ["captura_pendiente", "captura_fallida", "cobrada", "en_disputa", "cancelada", "expirada", "reembolsada"] as const) {
    const { html } = await abrir({ sincronizar: estado });
    assert.doesNotMatch(html, explicacion, estado);
  }
  assert.match((await abrir({ sincronizar: "pendiente_pago" })).html, explicacion);
});

test("si el servidor no deja pagar, dice por que y no lo repite solo", async () => {
  const NEGATIVAS = [["orden_no_disponible", /Este pago ya no está disponible\./], ["cobro_suspendido", /están pausados/],
    ["pagos_apagados", /no está disponible por ahora/], ["demasiados_intentos", /Intenta mañana\./],
    ["proveedor_no_disponible", /El procesador de pagos no responde/]] as const;
  for (const [error, dice] of NEGATIVAS) {
    const { html, llamadas } = await abrir({ preparar: error, sincronizar: "pendiente_pago" });
    assert.match(html, dice, error);
    assert.match(html, REINTENTAR, error);
    assert.deepEqual(llamadas, ["sincronizar", "preparar"], error);
  }
});

test("cancelada o vencida no prometen que el banco nunca aparto nada: pudo apartarlo y soltarlo despues", async () => {
  for (const estado of ["cancelada", "expirada"] as const) {
    const { html } = await abrir({ sincronizar: estado });
    assert.doesNotMatch(html, /no se apartó nada/, estado);
    assert.match(html, /No se cobró nada; si tu banco apartó el monto, lo libera\./, estado);
  }
});

test("con el monto apartado dice que sigue: revisar el producto, el codigo y llevárselo cuando diga Cobrado", async () => {
  const { html } = await abrir({ sincronizar: "autorizada" });
  assert.match(html, /revisa el producto[^]*Ya estoy con el vendedor[^]*tu código[^]*Llévatelo cuando diga Cobrado/);
});

test("el recuadro de la tarjeta va en pestañas y sin el bloque de Link", async () => {
  const pantalla = await montar({ sincronizar: "pendiente_pago" });
  assert.match(pantalla.pintar(), FORMULARIO);
  assert.deepEqual(pantalla.recuadro(), { layout: "tabs", wallets: { link: "never" } });
});

test("si el formulario de la tarjeta no se pudo descargar, lo dice y deja intentar otra vez", async () => {
  const guion: Guion = { sincronizar: "pendiente_pago", sinStripe: true };
  const pantalla = await montar(guion);
  assert.match(pantalla.pintar(), /No pudimos abrir el formulario de la tarjeta/);
  assert.doesNotMatch(pantalla.pintar(), FORMULARIO, "un boton que no responde");
  assert.equal(pantalla.avisosASentry.length, 1, "tambien puede ser una regla nuestra que bloquea el script");
  guion.sinStripe = false;
  await pantalla.tocar("Reintentar");
  await pantalla.pagar();
});

test("si el formulario de la tarjeta no termina de cargar, a los 20 segundos lo dice y ofrece «Reintentar»", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const guion: Guion = { sincronizar: "pendiente_pago", sinStripe: "no termina" };
  const pantalla = await montar(guion);
  assert.match(pantalla.pintar(), /Preparando el pago/);
  t.mock.timers.tick(TOPE_ACCION_MS);
  await siguiente();
  assert.match(pantalla.pintar(), /No pudimos abrir el formulario de la tarjeta\. Revisa tu conexión/);
  assert.match(pantalla.pintar(), REINTENTAR);
  guion.sinStripe = false;
  await pantalla.tocar("Reintentar");
  await pantalla.pagar();
});

test("si Stripe.js cargo pero el recuadro de la tarjeta no, tambien lo dice, y a Sentry no llega el secreto del pago", async () => {
  const guion: Guion = { sincronizar: "pendiente_pago" };
  const pantalla = await montar(guion);
  await pantalla.fallaElRecuadro();
  assert.match(pantalla.pintar(), /No pudimos abrir el formulario de la tarjeta/);
  assert.doesNotMatch(pantalla.pintar(), FORMULARIO);
  const avisado = inspect(pantalla.avisosASentry, { depth: 9 });
  assert.match(avisado, /api_connection_error/);
  assert.doesNotMatch(avisado, /secreto-sintetico/);
  await pantalla.tocar("Reintentar");
  // El recuadro tampoco abre un pago que ya se aparto en otra pestaña: no es la conexion.
  guion.sincronizar = "autorizada";
  await pantalla.fallaElRecuadro();
  assert.match(pantalla.pintar(), APARTADO);
});

test("si el recuadro de la tarjeta nunca aparece ni da error, a los 20 segundos lo dice y ofrece «Reintentar»", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const guion: Guion = { sincronizar: "pendiente_pago" };
  const pantalla = await montar(guion);
  pantalla.ponerElRecuadro();
  t.mock.timers.tick(TOPE_ACCION_MS - 1);
  await siguiente();
  assert.match(pantalla.pintar(), FORMULARIO, "todavía puede aparecer");
  t.mock.timers.tick(1);
  await siguiente();
  assert.match(pantalla.pintar(), /No pudimos abrir el formulario de la tarjeta\. Revisa tu conexión/);
  assert.doesNotMatch(pantalla.pintar(), FORMULARIO, "un boton que no responde");
  assert.match(inspect(pantalla.avisosASentry, { depth: 9 }), /payment_element no_aparecio/);
  await pantalla.tocar("Reintentar");
  await pantalla.pagar();
});

test("mientras el recuadro no aparece no se puede pagar, y tocar el botón no esconde que nunca llegó", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pantalla = await montar({ sincronizar: "pendiente_pago", tarjeta: "no contesta" });
  pantalla.ponerElRecuadro();
  await pantalla.enviarSinRecuadro();
  assert.deepEqual(pantalla.llamadas, ["sincronizar", "preparar"], "no se confirma un pago sin tarjeta");
  t.mock.timers.tick(TOPE_ACCION_MS);
  await siguiente();
  assert.match(pantalla.pintar(), /No pudimos abrir el formulario de la tarjeta/);
  assert.match(pantalla.pintar(), REINTENTAR);
});

test("si el recuadro ya apareció, se quitó o se está pagando, su plazo no interrumpe", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pasa = async () => {
    t.mock.timers.tick(TOPE_ACCION_MS * 2);
    await siguiente();
  };
  const listo = await montar({ sincronizar: "pendiente_pago" });
  // Al aparecer se vuelve a pintar: el plazo de antes se quita y no se pone otro.
  const quitar = listo.ponerElRecuadro();
  listo.apareceElRecuadro();
  quitar();
  listo.ponerElRecuadro();
  await pasa();
  assert.match(listo.pintar(), FORMULARIO);
  assert.equal(listo.avisosASentry.length, 0);

  const pagando = await montar({ sincronizar: "pendiente_pago", tarjeta: "no contesta" });
  const quitarElDeAntes = pagando.ponerElRecuadro();
  await pagando.pagar();
  quitarElDeAntes();
  pagando.ponerElRecuadro();
  await pasa();
  assert.match(pagando.pintar(), FORMULARIO, "su banco puede estar preguntándole algo");
  assert.equal(pagando.avisosASentry.length, 0);
});

test("fallar o cerrar el reto del banco se dice como es: ni la conexion ni los datos de la tarjeta", async () => {
  // Stripe.js lo contesta con el tipo de un error de programacion, no con el de la tarjeta.
  const tarjeta = { type: "invalid_request_error", code: "payment_intent_authentication_failure", message: "We are unable to authenticate your payment method." };
  const { html } = await pagarCon(tarjeta, "pendiente_pago");
  assert.match(html, /Tu banco no pudo confirmar que eres tú\. Intenta otra vez o usa otra tarjeta\./);
  assert.doesNotMatch(html, /conexión|Revisa los datos|authenticate/);
  assert.match(html, FORMULARIO);
  assert.match((await pagarCon(tarjeta, "cancelada")).html, /Esta orden se canceló/, "el quinto intento fallido la cierra");
});

test("si la orden se cerro con el formulario abierto, lo dice en vez de pedir que revise su tarjeta", async () => {
  // Asi contesta Stripe.js cuando el cobro ya se anulo: por el quinto rechazo, el plazo o el vendedor.
  const tarjeta = { type: "invalid_request_error", message: "This PaymentIntent's status is canceled" };
  for (const [estado, dice] of [["cancelada", /Esta orden se canceló/], ["expirada", /Se acabó el tiempo/], ["autorizada", /quedó apartado/]] as const) {
    const { html, llamadas } = await pagarCon(tarjeta, estado);
    assert.match(html, dice, estado);
    assert.doesNotMatch(html, /Revisa|Apartar el pago<|PaymentIntent/, estado);
    assert.deepEqual(llamadas, ["sincronizar", "preparar", "confirmar", "sincronizar"], estado);
  }
});

test("si la orden sigue pendiente, o no se pudo saber, el formulario se queda con la tarjeta ya escrita y se puede volver a tocar", async () => {
  for (const tarjeta of [{ type: "api_connection_error", message: "network" }, "revienta"] as const) {
    for (const sincronizar of ["pendiente_pago", SIN_RED] as const) {
      const guion: Guion = { sincronizar: "pendiente_pago", tarjeta };
      const pantalla = await montar(guion);
      guion.sincronizar = sincronizar;
      await pantalla.pagar();
      // No se sabe por que fallo: no se afirma que sea la tarjeta.
      assert.match(pantalla.pintar(), /No pudimos confirmar tu pago\. Revisa tu conexión e intenta otra vez, o usa otra tarjeta\./);
      assert.doesNotMatch(pantalla.pintar(), /Revisa los datos|network|mounted/, "no sale el texto interno");
      Object.assign(guion, { tarjeta: null, sincronizar: "autorizada" });
      await pantalla.pagar();
      assert.match(pantalla.pintar(), APARTADO);
      assert.equal(pantalla.avisosASentry.length, tarjeta === "revienta" ? 1 : 0);
    }
  }
});

test("un rechazo de la tarjeta dice lo que dijo el banco, sin preguntar por la orden", async () => {
  const { html, llamadas } = await pagarCon({ type: "card_error", message: "Tu tarjeta fue rechazada." }, "cancelada");
  assert.match(html, /Tu tarjeta fue rechazada\./);
  assert.match(html, FORMULARIO);
  assert.deepEqual(llamadas, ["sincronizar", "preparar", "confirmar"]);
  assert.match((await pagarCon({ type: "card_error" }, "cancelada")).html, /Revisa los datos de tu tarjeta o intenta con otra\./);
});

test("un doble toque confirma una sola vez", async () => {
  const { llamadas } = await pagarCon(null, "autorizada", 2);
  assert.deepEqual(llamadas, ["sincronizar", "preparar", "confirmar", "sincronizar"]);
});

test("el si de Stripe.js no basta: manda lo que diga la orden", async () => {
  assert.match((await pagarCon(null, "autorizada")).html, APARTADO);
  assert.match((await pagarCon(null, "cancelada")).html, /Esta orden se canceló/);
});

test("con el si de Stripe.js, si la orden no ha cambiado o no se pudo saber, se vuelve a preguntar y no se pide otra vez la tarjeta", async () => {
  for (const sincronizar of ["pendiente_pago", SIN_RED] as const) {
    const guion: Guion = { sincronizar: "pendiente_pago", tarjeta: null };
    const pantalla = await montar(guion);
    guion.sincronizar = sincronizar;
    await pantalla.pagar();
    for (let vez = 0; vez < 2; vez++) {
      assert.match(pantalla.pintar(), /Todavía no tenemos la respuesta de tu banco/);
      assert.doesNotMatch(pantalla.pintar(), /Apartar el pago|Reintentar/);
      await pantalla.tocar("Revisar otra vez");
    }
    guion.sincronizar = "autorizada";
    await pantalla.tocar("Revisar otra vez");
    assert.match(pantalla.pintar(), APARTADO);
    assert.deepEqual(pantalla.llamadas, ["sincronizar", "preparar", "confirmar", "sincronizar", "sincronizar", "sincronizar", "sincronizar"]);
  }
});
