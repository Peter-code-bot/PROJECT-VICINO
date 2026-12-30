/**
 * Cupones y lealtad cuando guardar falla, la llamada se corta o se toca dos
 * veces, con las pantallas reales. Las acciones del servidor son de mentira.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PALETA_LEALTAD } from "@vicino/shared";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION, MENSAJE_SIN_RESPUESTA } from "../../../lib/sin-lanzar";

const CORTE = new TypeError("Failed to fetch");
/** La red se cae a medias y la llamada no vuelve nunca. */
const COLGADA = new Promise<never>(() => {});
const REDIRECT = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/seller/cupones;307;" });

type Respuesta = object | Error;

/** Monta una pantalla real; sus acciones contestan `respuesta`, o lanzan si es un error. */
async function montar(ruta: string, componente: string, props: object, acciones: { archivo: string; nombre: string }, respuesta: Respuesta) {
  const pintor = pintorDeCliente();
  const accion = espia<[unknown]>();
  const avisos: string[] = [];
  const refrescos = espia<[]>();
  const BotonActualizar = () => null;
  /** Los avisos flotantes que traen el botón «Actualizar». */
  const conActualizar: string[] = [];
  let enEspera: Array<() => Promise<unknown>> = [];
  let alMontar: Array<() => void> = [];
  /** React no pinta lo que cambia en una transición hasta que acaba: aquí espera entera a `terminar`. */
  const startTransition = (tarea: () => Promise<unknown>) => { enEspera = [...enEspera, tarea]; };
  const modulo = await cargarReal<Record<string, (props: object) => unknown>>(ruta, {
    stubs: {
      react: { ...pintor.react, startTransition, useEffect: (efecto: () => void) => { alMontar = [...alMontar, efecto]; } },
      sonner: { toast: { success: (texto: string) => avisos.push(`bien: ${texto}`), error: (texto: string, opciones?: { action?: { label: string } }) => {
        avisos.push(texto);
        if (opciones?.action?.label === "Actualizar") conActualizar.push(texto);
      } } },
      "next/navigation": { useRouter: () => ({ refresh: refrescos }) },
      "@/components/shared/boton-actualizar": { BotonActualizar },
      // El tope real espera 20 segundos.
      "@/lib/auth/con-tope": {
        conTope: (promesa: Promise<unknown>) =>
          Promise.race([promesa, new Promise((_, no) => { setTimeout(() => no(new Error("tope")), 20); })]),
      },
      [acciones.archivo]: {
        [acciones.nombre]: async (argumento: unknown) => {
          accion(argumento);
          if (respuesta instanceof Error) throw respuesta;
          return respuesta;
        },
      },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/sin-lanzar", "@/lib/avisar-error"] },
    // Sin navegador no hay formulario que leer: lo escrito llega ya como FormData.
    globales: { FormData: class { constructor(escrito: FormData) { return escrito; } } },
  });
  const pantalla = pintor.montar(modulo[componente]!, props);
  const primero = (tipo: string) => buscarElementos(pantalla.arbol(), tipo)[0]?.props as Record<string, unknown>;
  const boton = () => {
    const [props] = buscarPorProp(pantalla.arbol(), "type", "submit");
    return { dice: textoDe(props?.children), apagado: props?.disabled };
  };
  /** Toca el botón de enviar. Con el botón apagado, el navegador no envía. */
  const tocarEnviar = (campos: Record<string, string> = {}) => {
    if (boton().apagado) return;
    const escrito = new FormData();
    for (const [campo, valor] of Object.entries(campos)) escrito.set(campo, valor);
    const props = primero("form");
    const preventDefault = espia<[]>();
    assert.equal(typeof props.onSubmit, "function", "solo con `action`, React vacía el formulario al terminar aunque haya error");
    (props.onSubmit as (evento: object) => void)({ preventDefault, currentTarget: escrito });
    assert.equal(preventDefault.llamadas.length, 1, "sin preventDefault React lo envía otra vez por `action`");
  };
  /** Deja terminar lo que se envió y devuelve cómo acabó cada transición. */
  const terminar = async () => {
    const tareas = enEspera;
    enEspera = [];
    const resultados = await Promise.allSettled(tareas.map((tarea) => tarea()));
    await new Promise((seguir) => setImmediate(seguir));
    return resultados;
  };
  return {
    ...pantalla,
    accion,
    avisos,
    conActualizar,
    /** Lo que se le pasa al botón «Actualizar» de la pantalla. */
    actualizar: () => buscarElementos(pantalla.arbol(), BotonActualizar).map(({ props }) => props?.mensaje).filter(Boolean),
    refrescos,
    primero,
    boton,
    startTransition,
    tocarEnviar,
    terminar,
    leer: () => textoDe(pantalla.arbol()),
    /** La página termina de cargar con esto ya escrito en los campos. */
    cargar: (campos: Record<string, string>) => {
      alMontar = [];
      const { ref } = primero("form") as { ref: { current: FormData } };
      ref.current = new FormData();
      for (const [campo, valor] of Object.entries(campos)) ref.current.set(campo, valor);
      for (const efecto of alMontar) efecto();
    },
    enviar: async (campos: Record<string, string> = {}) => {
      tocarEnviar(campos);
      return terminar();
    },
  };
}

const cupon = (respuesta: Respuesta) =>
  montar("app/seller/cupones/nuevo/coupon-form.tsx", "CouponForm", {}, { archivo: "../actions", nombre: "createCoupon" }, respuesta);
const programa = (respuesta: Respuesta, inicial: object | null = null) =>
  montar("app/seller/lealtad/editar/programa-form.tsx", "ProgramaForm", { negocio: "Tienda", inicial, carteras: { apple: false, google: false } }, { archivo: "../actions", nombre: "guardarPrograma" }, respuesta);

for (const [nombre, abrir, cargando] of [["cupón", cupon, "Creando..."], ["programa de lealtad", programa, "Guardando…"]] as const) {
  test(`${nombre}: el botón queda en «${cargando}» en cuanto se toca`, async () => {
    const pantalla = await abrir(REDIRECT);
    pantalla.tocarEnviar();
    assert.deepEqual(pantalla.boton(), { dice: cargando, apagado: true });
    await pantalla.terminar();
    assert.deepEqual(pantalla.boton(), { dice: cargando, apagado: true }, "ya guardado, sigue así hasta que cambia la pantalla");
  });

  test(`${nombre}: otro toque mientras se envía no lo manda dos veces`, async () => {
    const pantalla = await abrir(REDIRECT);
    pantalla.tocarEnviar();
    pantalla.tocarEnviar();
    await pantalla.terminar();
    assert.equal(pantalla.accion.llamadas.length, 1);
  });

  test(`${nombre}: lo tocado antes de que cargue la página tampoco se manda dos veces`, async () => {
    const pantalla = await abrir(REDIRECT);
    // Al cargar, React repite por `action` cada toque que retuvo, en su propia transición.
    const action = pantalla.primero("form").action as (escrito: FormData) => Promise<void>;
    pantalla.startTransition(() => action(new FormData()));
    pantalla.startTransition(() => action(new FormData()));
    pantalla.tocarEnviar();
    await pantalla.terminar();
    assert.equal(pantalla.accion.llamadas.length, 1);
  });

  test(`${nombre}: tras un fallo, el siguiente toque sí se manda y quita el motivo anterior`, async () => {
    const pantalla = await abrir({ error: "Revisa los datos" });
    await pantalla.enviar();
    pantalla.tocarEnviar();
    assert.doesNotMatch(pantalla.leer(), /Revisa los datos/);
    await pantalla.terminar();
    assert.equal(pantalla.accion.llamadas.length, 2);
  });

  test(`${nombre}: si guardar falla, sale el motivo y el formulario no se vacía`, async () => {
    const pantalla = await abrir({ error: "Revisa los datos" });
    await pantalla.enviar({ codigo: "NUEVO10", nombre: "Mi tarjeta" });
    assert.match(pantalla.leer(), /Revisa los datos/);
    assert.equal(buscarPorProp(pantalla.arbol(), "type", "submit")[0]?.disabled, false, "se puede volver a intentar");
    assert.equal((pantalla.accion.llamadas[0]?.[0] as FormData).get("codigo"), "NUEVO10");
  });

  test(`${nombre}: si la pantalla es de la versión anterior, el motivo trae con qué actualizarla`, async () => {
    const pantalla = await abrir({ error: MENSAJE_OTRA_VERSION });
    assert.deepEqual(pantalla.actualizar(), []);
    await pantalla.enviar({ codigo: "NUEVO10", nombre: "Mi tarjeta" });
    assert.ok(pantalla.leer().includes(MENSAJE_OTRA_VERSION));
    assert.deepEqual(pantalla.actualizar(), [MENSAJE_OTRA_VERSION]);
  });

  test(`${nombre}: lo enviado antes de que cargue la página no se pierde`, async () => {
    // React solo retiene ese envío si el formulario tiene una función en `action`.
    assert.equal(typeof (await abrir({})).primero("form").action, "function");
  });

  test(`${nombre}: si falla lo enviado antes de que cargue la página, tampoco se vacía`, async () => {
    // Al terminar lo que retuvo, React reinicia el formulario aunque haya error.
    const preventDefault = espia<[]>();
    ((await abrir({})).primero("form").onReset as (evento: object) => void)({ preventDefault });
    assert.equal(preventDefault.llamadas.length, 1);
  });

  test(`${nombre}: el redirect del guardado no se toma por un fallo`, async () => {
    const pantalla = await abrir(REDIRECT);
    const [envio] = await pantalla.enviar();
    assert.equal(envio?.status === "rejected" && envio.reason, REDIRECT);
    assert.doesNotMatch(pantalla.leer(), /No sabemos|Sin conexión/);
  });
}

test("programa de lealtad: lo escrito antes de que cargue la página no vuelve atrás al volver a pintar", async () => {
  const pantalla = await programa({});
  const [, otroColor] = PALETA_LEALTAD;
  const escrito = { nombre: "Mi tarjeta", premio: "1 café", meta_sellos: "8", condiciones: "Sin vigencia", plantilla: "sellos" };
  pantalla.cargar({ ...escrito, color: otroColor });
  const valor = (campo: string) => buscarPorProp(pantalla.arbol(), "name", campo)[0]?.value;
  assert.deepEqual(Object.fromEntries(Object.keys(escrito).map((campo) => [campo, valor(campo)])), escrito);
  const elegido = buscarPorProp(pantalla.arbol(), "name", "color").find((color) => color.checked);
  assert.equal(elegido?.value, otroColor);
});

test("programa de lealtad: las condiciones enviadas antes de que cargue la página vuelven a su campo", async () => {
  // Al cargar, React devuelve ese campo a lo guardado.
  const pantalla = await programa({ error: "Revisa los datos" });
  const enviado = new FormData();
  enviado.set("condiciones", "Sin vigencia");
  await (pantalla.primero("form").action as (enviado: FormData) => Promise<void>)(enviado);
  assert.equal(buscarPorProp(pantalla.arbol(), "name", "condiciones")[0]?.value, "Sin vigencia");
});

test("programa de lealtad: unas condiciones guardadas con saltos de Windows también vuelven a lo enviado", async () => {
  // El campo contesta con `\n` aunque lo guardado traiga `\r\n`.
  const pantalla = await programa({ error: "Revisa los datos" }, { nombre: "Mi tarjeta", premio: "1 café", meta_sellos: 5, condiciones: "Uno\r\nDos", color: "#2E8773", plantilla: "minimal", status: "activo" });
  pantalla.cargar({ nombre: "Mi tarjeta", condiciones: "Uno\nDos" });
  const enviado = new FormData();
  enviado.set("condiciones", "Sin vigencia");
  await (pantalla.primero("form").action as (enviado: FormData) => Promise<void>)(enviado);
  assert.equal(buscarPorProp(pantalla.arbol(), "name", "condiciones")[0]?.value, "Sin vigencia");
});

test("programa de lealtad: las condiciones que se siguieron escribiendo después de enviar no se pierden", async () => {
  const pantalla = await programa({ error: "Revisa los datos" });
  pantalla.cargar({ nombre: "Mi tarjeta", condiciones: "Sin vigencia ni mínimo" });
  const enviado = new FormData();
  enviado.set("condiciones", "Sin vigencia");
  await (pantalla.primero("form").action as (enviado: FormData) => Promise<void>)(enviado);
  assert.equal(buscarPorProp(pantalla.arbol(), "name", "condiciones")[0]?.value, "Sin vigencia ni mínimo");
});

test("cupón: si la llamada se corta, se dice y el botón vuelve", async () => {
  const pantalla = await cupon(CORTE);
  const [envio] = await pantalla.enviar({ codigo: "NUEVO10" });
  assert.equal(envio?.status, "fulfilled", "lanzar aquí cambia la pantalla por la de error");
  assert.match(pantalla.leer(), /No sabemos si el cupón se creó/);
  assert.equal(buscarPorProp(pantalla.arbol(), "type", "submit")[0]?.disabled, false);
});

for (const [caso, fallo] of [
  ["la llamada se corta", CORTE],
  ["el servidor falla", new Error("An unexpected response was received from the server.")],
] as const) {
  test(`programa de lealtad: si ${caso}, dice que no se sabe si se guardó y no culpa a la conexión`, async () => {
    const pantalla = await programa(fallo);
    const [envio] = await pantalla.enviar({ nombre: "Mi tarjeta" });
    assert.equal(envio?.status, "fulfilled", "lanzar aquí cambia la pantalla por la de error");
    assert.match(pantalla.leer(), /No sabemos si el programa se guardó\. Vuelve a guardarlo: no saldrá repetido\./);
    assert.doesNotMatch(pantalla.leer(), /[Cc]onexión/);
    assert.deepEqual(pantalla.boton(), { dice: "Guardar borrador", apagado: false });
  });
}

const canje = (respuesta: Respuesta) =>
  montar("app/seller/lealtad/confirmar-canje-form.tsx", "ConfirmarCanjeForm", {}, { archivo: "./actions", nombre: "confirmarCanje" }, respuesta);

function escribirCodigo(pantalla: Awaited<ReturnType<typeof canje>>) {
  (pantalla.primero("input").onChange as (evento: object) => void)({ target: { value: "123456" } });
  return pantalla.enviar();
}

test("si la llamada se queda colgada, cada pantalla lo dice y su botón vuelve", { timeout: 5_000 }, async () => {
  const deCupon = await cupon(COLGADA);
  await deCupon.enviar({ codigo: "NUEVO10" });
  assert.match(deCupon.leer(), /No sabemos si el cupón se creó/);
  assert.equal(deCupon.boton().apagado, false);

  const dePrograma = await programa(COLGADA);
  await dePrograma.enviar({ nombre: "Mi tarjeta" });
  assert.match(dePrograma.leer(), /No sabemos si el programa se guardó/);
  assert.equal(dePrograma.boton().apagado, false);

  const deCanje = await canje(COLGADA);
  const envio = escribirCodigo(deCanje);
  // Con `useTransition` no volvería: su «en curso» espera a la llamada colgada.
  assert.deepEqual(deCanje.boton(), { dice: "Confirmando…", apagado: true });
  await envio;
  await new Promise((seguir) => setTimeout(seguir, 40));
  assert.match(deCanje.leer(), /No pudimos comprobar el resultado/);
  assert.deepEqual(deCanje.boton(), { dice: "Confirmar canje", apagado: false });
});

test("canje: si la llamada se corta, se dice y el código sigue escrito para repetirlo", async () => {
  const pantalla = await canje(CORTE);
  await escribirCodigo(pantalla);
  assert.match(pantalla.leer(), /Vuelve a tocar «Confirmar canje» con el mismo código/);
  assert.equal(pantalla.primero("input").value, "123456");
  assert.deepEqual([pantalla.avisos, pantalla.refrescos.llamadas], [[], []], "no se da por hecho");
});

test("canje: el aviso no pide recargar la página, que en la app no se puede", async () => {
  const pantalla = await canje(CORTE);
  await escribirCodigo(pantalla);
  assert.match(pantalla.leer(), /Si sigue igual, sal de esta pantalla y vuelve a entrar\./);
  assert.doesNotMatch(pantalla.leer(), /recarga/i);
});

test("canje: confirmado, dice qué entregar y a quién", async () => {
  const pantalla = await canje({ success: true, cliente: "Ana", premio: "1 café", repetido: false });
  await escribirCodigo(pantalla);
  assert.match(pantalla.leer(), /Entrega\s+1 café\s+a\s+Ana/);
  assert.equal(pantalla.primero("input").value, "");
});

const EVENTO = { id: "e1", tipo: "earn", sellos: 1, motivo: null, created_at: "2026-12-01T18:00:00Z", cliente: "Ana", revertido: false };
const VENTA = { sale_id: "v1", created_at: "2026-12-01T18:00:00Z", error: null };

for (const [nombre, ruta, componente, props, accion, botones] of [
  ["publicar el programa", "app/seller/lealtad/estado-programa.tsx", "EstadoPrograma", { status: "borrador" }, "cambiarEstadoPrograma", ["Publicar programa"]],
  ["revertir un movimiento", "app/seller/lealtad/actividad-lista.tsx", "ActividadLista", { eventos: [EVENTO] }, "revertirEvento", ["Revertir", "Confirmar reversa"]],
  ["registrar un sello", "app/seller/lealtad/ventas-sin-sello.tsx", "VentasSinSello", { ventas: [VENTA] }, "selloDesdeVenta", ["Registrar sello"]],
] as const) {
  test(`${nombre}: si la llamada se corta, se avisa y se puede seguir`, async () => {
    const pantalla = await montar(ruta, componente, props, { archivo: "./actions", nombre: accion }, CORTE);
    for (const boton of botones) await pantalla.tocar(boton);
    assert.equal(pantalla.accion.llamadas.length, 1);
    assert.deepEqual(pantalla.avisos, [MENSAJE_SIN_RESPUESTA]);
    assert.deepEqual(pantalla.conActualizar, [MENSAJE_SIN_RESPUESTA], "pide recargar: trae con qué");
    assert.deepEqual(pantalla.refrescos.llamadas, []);
    await pantalla.tocar(botones[botones.length - 1]!);
    assert.equal(pantalla.accion.llamadas.length, 2, "el botón sigue vivo");
  });
}
