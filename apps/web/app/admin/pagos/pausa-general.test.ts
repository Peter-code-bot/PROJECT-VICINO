/**
 * La pausa general de /admin/pagos: cómo dice que están los cobros, que pregunte antes con a cuántos afecta, qué pasa si
 * la llamada falla, y que las acciones pidan la clave y manden a nombre de quién va.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { mensajePagos } from "../../../lib/pagos/errores";
import { WEB, buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";
import { MENSAJE_SIN_RESPUESTA } from "../../../lib/sin-lanzar";
import type { SeccionPausaProps } from "./seccion-pausa";

const SeccionPausa = () => null;
const FormularioAdmin = () => null;
const DESDE = "26 de diciembre de 2026, 12:30 p.m.";

type Enviar = (previo: object, datos: unknown) => Promise<object>;
interface PropsDelFormulario {
  accion: Enviar;
  boton: string;
  hecho: string;
  peligroso?: boolean;
  alCancelar?: () => void;
  children?: unknown;
}

// ── La lectura ──────────────────────────────────────────────────────────────

/** Cuentas detenidas con ese motivo, cada una de quien vende. */
const detenidas = (motivo: string, ...quienes: string[]): Fila[] =>
  quienes.map((quien) => ({ id: `cuenta-${quien}`, user_id: quien, suspendida_motivo: motivo }));
/** Una alerta abierta, como la da la base: de una cuenta, de la orden de quien vende, o de ninguna. */
const abierta = (de: { cuenta?: string; vende?: string } = {}): Fila =>
  ({ cuenta_id: de.cuenta ? `cuenta-${de.cuenta}` : null, ordenes_pago: de.vende ? { seller_id: de.vende } : null });
const EN_PAUSA: Fila[] = [{ desde: "2026-12-26T18:30:00+00:00" }];

/** Lo que pinta la sección con esa pausa, `cobran` cuentas que detener, y las detenidas y las alertas que haya. */
async function leer({ pausa = [], cobran = 0, suspendidas = [], alertas = [], ...falla }: {
  pausa?: Fila[]; cobran?: number; suspendidas?: Fila[]; alertas?: Fila[];
} & Pick<OpcionesSupabaseFalso, "errores" | "alPedir"> = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    ...falla,
    tablas: {
      pagos_pausa_general: pausa,
      pagos_cuentas_vendedor: ({ searchParams }) => searchParams.get("estado") === "eq.suspendida"
        ? suspendidas : Array.from({ length: cobran }, (_, n) => ({ id: String(n) })),
      pagos_alertas: alertas,
    },
  });
  const { PausaGeneral } = await cargarReal<{ PausaGeneral: () => Promise<{ props?: unknown } | null> }>("app/admin/pagos/pausa-general.tsx", {
    stubs: { "@/lib/supabase/admin": { createAdminClient: () => cliente }, "./seccion-pausa": { SeccionPausa } },
  });
  const nodo = await PausaGeneral();
  return { nodo, props: buscarElementos(nodo, SeccionPausa)[0]?.props, consultas: peticiones.map(({ url }) => new URL(url)) };
}

test("dice si hay una pausa, desde cuándo en hora de México, y a cuántos detendría o detuvo", async () => {
  assert.deepEqual((await leer({ cobran: 3 })).props, { desde: null, cobran: 3, detenidos: 0, vuelven: 0 });
  const suspendidas = [...detenidas("pausa_general", "ana", "beto", "caro", "dora"), ...detenidas("pausa_con_alerta", "eva")];
  const { props } = await leer({ pausa: EN_PAUSA, suspendidas });
  assert.match(String(props?.desde), /^26 de diciembre de 2026.*\b12:30/);
  assert.deepEqual([props?.cobran, props?.detenidos], [0, 4]);
  // La fila se queda después de volver, sin fecha. Ya no cuenta a los de la pausa, sino a quien se quedó al terminar una.
  assert.equal((await leer({ pausa: [{ desde: null }], cobran: 2, suspendidas })).props?.detenidos, 1);
});

test("al volver cuenta solo a los que regresan: quien tiene una alerta abierta, de su cuenta o de una orden, se queda", async () => {
  const suspendidas = detenidas("pausa_general", "ana", "beto", "caro", "dora");
  for (const [alertas, vuelven] of [
    [[], 4],
    [[abierta(), abierta({ cuenta: "otra" }), abierta({ vende: "otra" })], 4], // ninguna es de ellos
    [[abierta({ cuenta: "ana" }), abierta({ vende: "beto" })], 2],
    [[abierta({ cuenta: "ana" }), abierta({ vende: "ana" }), abierta({ vende: "ana" })], 3], // tres de la misma persona
    [["ana", "beto", "caro", "dora"].map((vende) => abierta({ vende })), 0],
  ] as const) {
    const { props } = await leer({ pausa: EN_PAUSA, suspendidas, alertas: [...alertas] });
    assert.deepEqual([props?.detenidos, props?.vuelven], [4, vuelven]);
  }
});

test("cuenta a los mismos que detiene y regresa la base, y no a las cuentas de quien se dio de baja", async () => {
  const { consultas } = await leer();
  const preguntas = (tabla: string) => consultas.filter(({ pathname }) => pathname.endsWith(`/${tabla}`))
    .map(({ searchParams }) => Object.fromEntries(searchParams));
  const [cobran, detenidos] = preguntas("pagos_cuentas_vendedor");
  assert.deepEqual(cobran, {
    select: "id", user_id: "not.is.null", estado: "in.(activa,pendiente,restringida)",
    or: "(habilitado_piloto.eq.true,cuenta_externa_id.not.is.null)",
  });
  assert.deepEqual(detenidos, {
    select: "id,user_id,suspendida_motivo", user_id: "not.is.null", estado: "eq.suspendida", suspendida_motivo: "in.(pausa_general,pausa_con_alerta)",
  });
  assert.deepEqual(preguntas("pagos_alertas"), [{ select: "cuenta_id,ordenes_pago(seller_id)", atendida_at: "is.null" }]);
  const sql = readFileSync(path.join(WEB, "../../supabase/migrations/20261231000400_pagos_pausa_general.sql"), "utf8");
  const [, filtro = ""] = /suspendida_motivo = 'pausa_general', actualizada_at = now\(\)\s+WHERE ([^;]+);/.exec(sql) ?? [];
  assert.equal(filtro.replace(/\s+/g, " "), "cv.user_id IS NOT NULL AND cv.estado IN ('activa', 'pendiente', 'restringida') "
    + "AND (cv.habilitado_piloto OR cv.cuenta_externa_id IS NOT NULL)", "si cambia, cambia también lo que cuenta la página");
  assert.deepEqual([...sql.matchAll(/suspendida_motivo = '(\w+)', actualizada_at = now\(\)/g)].map(([, motivo]) => motivo), ["pausa_general", "pausa_con_alerta"]);
  assert.match(sql, /WHERE a\.atendida_at IS NULL AND \(a\.cuenta_id = cv\.id OR o\.seller_id = cv\.user_id\)\);/, "si cambia quién se queda, cambia también");
});

test("antes de la migración no enseña nada; con otro error lo dice; y si no puede contar, deja los botones", async () => {
  for (const code of ["PGRST205", "42P01"])
    assert.equal((await leer({ errores: { pagos_pausa_general: { status: 404, body: { code, message: "no existe" } } } })).nodo, null);

  const caida = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } };
  const { nodo } = await leer({ errores: { pagos_pausa_general: caida } });
  const [aviso] = buscarPorProp(nodo, "role", "alert");
  assert.equal(textoDe(aviso?.children), "No se pudo leer si los cobros están en pausa. Recarga la página.");

  assert.deepEqual((await leer({ errores: { pagos_cuentas_vendedor: caida } })).props, { desde: null, cobran: null, detenidos: null, vuelven: null });
  const suspendidas = detenidas("pausa_general", "ana", "beto");
  // Sin las alertas, o sin saber si llegaron todas, no se sabe cuántos regresan.
  const recortada: OpcionesSupabaseFalso["alPedir"] = ({ recurso }) => (recurso === "pagos_alertas" ? { status: 200, body: [] } : undefined);
  for (const falla of [{ errores: { pagos_alertas: caida } }, { alPedir: recortada }]) {
    const { props } = await leer({ pausa: EN_PAUSA, suspendidas, ...falla });
    assert.deepEqual([props?.detenidos, props?.vuelven], [2, null]);
  }
});

test("la página de pagos la enseña", async () => {
  const PausaGeneral = () => null;
  const { cliente } = crearSupabaseFalso({ usuario: null });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/admin/pagos/page.tsx", {
    stubs: {
      "@/lib/auth/require-admin-page": { requireAdminPage: async () => {} },
      "@/lib/supabase/admin": { createAdminClient: () => cliente },
      "./pausa-general": { PausaGeneral },
    },
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/chat/attachments", "@/lib/pagos/acciones", "@/lib/pagos/alertas", "@/lib/pagos/montos", "@/lib/pagos/tipos"],
    },
  });
  assert.equal(buscarElementos(await Pagina(), PausaGeneral).length, 1);
});

// ── Los botones ─────────────────────────────────────────────────────────────

const ACCIONES = { pausarCobros: async () => ({}), reanudarCobros: async () => ({}) };

async function abrir() {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const { SeccionPausa: Seccion } = await cargarReal<{ SeccionPausa: (props: SeccionPausaProps) => unknown }>("app/admin/pagos/seccion-pausa.tsx", {
    stubs: { react, "./actions": ACCIONES, "./panel-pagos": { FormularioAdmin, control: "" } },
  });
  /** La misma pantalla con otros datos: así le llegan cuando la página se vuelve a leer. */
  const con = (props: Partial<SeccionPausaProps>) => {
    const pintada = pintor.montar(Seccion, { desde: null, cobran: 0, detenidos: 0, vuelven: 0, ...props });
    return {
      ...pintada,
      texto: () => textoDe(pintada.arbol()),
      pregunta: () => buscarElementos(pintada.arbol(), FormularioAdmin)[0]?.props as unknown as PropsDelFormulario | undefined,
    };
  };
  return { con, correr };
}

test("dice en llano cómo están los cobros, con uno, con varios y sin poder contarlos", async () => {
  for (const [props, dice, boton] of [
    [{ cobran: 0 }, "Hoy ningún vendedor puede cobrar ni va a medio alta.", "Pausar todos los cobros"],
    [{ cobran: 1 }, "Hoy 1 vendedor puede cobrar o va a medio alta.", "Pausar todos los cobros"],
    [{ cobran: 3 }, "Hoy 3 vendedores pueden cobrar o van a medio alta.", "Pausar todos los cobros"],
    [{ cobran: null }, "No se pudo contar a cuántos vendedores afecta.", "Pausar todos los cobros"],
    [{ cobran: 3, detenidos: 1 }, "1 vendedor sigue detenido desde una pausa anterior porque tenía una alerta abierta. "
      + "Después de atenderla, decide si reactivas su cuenta en «Vendedores del piloto».", "Pausar todos los cobros"],
    [{ cobran: 3, detenidos: 2 }, "2 vendedores siguen detenidos desde una pausa anterior porque tenían una alerta abierta. "
      + "Después de atenderlas, decide si reactivas sus cuentas en «Vendedores del piloto».", "Pausar todos los cobros"],
    [{ desde: DESDE, detenidos: 0 }, `Desde el ${DESDE} están en pausa los cobros de todos. No hay ningún vendedor detenido por la pausa.`, "Volver a permitirlos"],
    [{ desde: DESDE, detenidos: 1 }, "Hay 1 vendedor detenido por la pausa.", "Volver a permitirlos"],
    [{ desde: DESDE, detenidos: 5 }, "Hay 5 vendedores detenidos por la pausa.", "Volver a permitirlos"],
    [{ desde: DESDE, detenidos: null }, "No se pudo contar a cuántos vendedores afecta.", "Volver a permitirlos"],
  ] as const) {
    const pantalla = (await abrir()).con(props);
    assert.ok(pantalla.texto().includes(dice), `${pantalla.texto()} ≠ ${dice}`);
    assert.deepEqual(pantalla.botones(), [boton]);
    assert.doesNotMatch(pantalla.texto(), /_/);
  }
});

test("antes de pausar o de volver pregunta con a cuántos afecta, y se puede cancelar", async () => {
  for (const [props, boton, pregunta, explica, accion, confirma, peligroso] of [
    [{ cobran: 3 }, "Pausar todos los cobros", "¿Pausar los cobros de 3 vendedores?", /cancelar.*se libera solo.*Un cobro que ya empezó termina/,
      ACCIONES.pausarCobros, "Sí, pausar todos los cobros", true],
    // Es lo que pasa en la base: scripts/test-pagos-pausa-general-sql.ts.
    [{ cobran: 2 }, "Pausar todos los cobros", "¿Pausar los cobros de 2 vendedores?",
      /ya tenía abierto el formulario de la tarjeta, el banco todavía le puede apartar el monto, pero no se le cobra mientras dure la pausa/,
      ACCIONES.pausarCobros, "Sí, pausar todos los cobros", true],
    [{ cobran: 1 }, "Pausar todos los cobros", "¿Pausar los cobros de 1 vendedor?", /no podrás habilitar ni reactivar a nadie/,
      ACCIONES.pausarCobros, "Sí, pausar todos los cobros", true],
    [{ cobran: null }, "Pausar todos los cobros", "¿Pausar los cobros de todos los vendedores?", /Nadie podrá empezar a pagarles con tarjeta/,
      ACCIONES.pausarCobros, "Sí, pausar todos los cobros", true],
    // Con el número de los que regresan, no el de los detenidos.
    ...([[3, "¿Volver a permitir los cobros de 3 vendedores?"], [1, "¿Volver a permitir los cobros de 1 vendedor?"],
      [0, "¿Volver a permitir los cobros? Por ahora ningún vendedor vuelve a cobrar."], [null, "¿Volver a permitir los cobros?"]] as const)
      .map(([vuelven, pregunta]) => [{ desde: DESDE, detenidos: 5, vuelven }, "Volver a permitirlos", pregunta,
        /solo los que detuvo la pausa.*otra causa.*alerta abierta, sigue detenido/, ACCIONES.reanudarCobros, "Sí, volver a permitirlos", false] as const),
  ] as const) {
    const pantalla = (await abrir()).con(props);
    assert.equal(pantalla.pregunta(), undefined, "nada se manda con el primer toque");
    await pantalla.tocar(boton);
    const formulario = pantalla.pregunta();
    assert.ok(formulario);
    assert.deepEqual([formulario.accion, formulario.boton, formulario.peligroso], [accion, confirma, peligroso]);
    assert.equal(textoDe(buscarElementos(formulario.children, "h3")[0]), pregunta);
    assert.match(textoDe(formulario.children), explica);
    assert.deepEqual(pantalla.botones(), [], "mientras pregunta, el botón de antes no está");

    formulario.alCancelar?.();
    assert.equal(pantalla.pregunta(), undefined);
    assert.deepEqual(pantalla.botones(), [boton]);
  }
});

test("el foco sigue a lo que se hace: a la pregunta, de vuelta al botón, y a cómo quedaron", async () => {
  const { con, correr } = await abrir();
  const refDe = (arbol: unknown, tipo: string) => buscarElementos(arbol, tipo)[0]?.props?.ref;
  const enfocado = (ref: unknown): number => {
    const focus = espia<[]>();
    assert.ok(typeof ref === "function");
    ref({ focus });
    return focus.llamadas.length;
  };
  const antes = con({ cobran: 2 });
  assert.equal(refDe(antes.arbol(), "button"), null, "al abrir la página no se lo quita a nadie");
  await antes.tocar("Pausar todos los cobros");
  assert.equal(enfocado(refDe(antes.pregunta()?.children, "h3")), 1);
  // La misma función en cada pintada: otra lo volvería a pedir mientras se escribe la nota.
  assert.equal(refDe(antes.pregunta()?.children, "h3"), refDe(antes.pregunta()?.children, "h3"));
  antes.pregunta()?.alCancelar?.();
  assert.equal(enfocado(refDe(antes.arbol(), "button")), 1);

  await antes.tocar("Pausar todos los cobros");
  const focus = espia<[]>();
  (refDe(antes.arbol(), "p") as { current: unknown }).current = { focus };
  correr();
  assert.equal(focus.llamadas.length, 0);
  // La página se vuelve a leer con la pausa puesta: la pregunta ya no va.
  const despues = con({ desde: DESDE, detenidos: 2 });
  assert.equal(despues.pregunta(), undefined);
  assert.deepEqual(despues.botones(), ["Volver a permitirlos"]);
  correr();
  assert.equal(focus.llamadas.length, 1);
});

// ── El envío ────────────────────────────────────────────────────────────────

/** El formulario de verdad, con lo que le pasa la sección al preguntar. */
async function abrirFormulario(props: PropsDelFormulario, enviando = false) {
  const pintor = pintorDeCliente();
  const { FormularioAdmin: Formulario } = await cargarReal<{ FormularioAdmin: (props: PropsDelFormulario) => unknown }>("app/admin/pagos/panel-pagos.tsx", {
    stubs: { react: { ...pintor.react, useId: () => "id", ...(enviando && { useTransition: () => [true, () => {}] }) }, "./actions": {} },
    globales: { FormData: class { constructor(readonly formulario: unknown) {} } },
  });
  const pintada = pintor.montar(Formulario, props);
  const vaciados = espia<[]>();
  return {
    texto: () => textoDe(pintada.arbol()),
    botones: () => buscarElementos(pintada.arbol(), "button").map((boton) => [textoDe(boton), boton.props?.disabled === true]),
    vaciados,
    enviar: async () => {
      const enviarlo = buscarElementos(pintada.arbol(), "form")[0]?.props?.onSubmit;
      assert.ok(typeof enviarlo === "function");
      enviarlo({ preventDefault: () => {}, currentTarget: { reset: vaciados } });
      await new Promise((listo) => setImmediate(listo));
    },
  };
}

test("si la llamada se corta o la clave no es, lo dice sin borrar lo escrito; al salir bien, dice que ya están en pausa", async () => {
  const contesta: Array<() => Promise<object>> = [
    async () => { throw new TypeError("Failed to fetch"); },
    async () => ({ error: "La clave no es correcta." }),
    async () => ({ ok: true }),
  ];
  const pantalla = await abrirFormulario({
    accion: () => contesta.shift()!(), boton: "Sí, pausar todos los cobros", hecho: "Listo: los cobros están en pausa.", alCancelar: () => {},
  });
  assert.deepEqual(pantalla.botones(), [["Sí, pausar todos los cobros", false], ["Cancelar", false]]);
  for (const dice of [MENSAJE_SIN_RESPUESTA, "La clave no es correcta."]) {
    await pantalla.enviar();
    assert.ok(pantalla.texto().includes(dice), pantalla.texto());
    assert.equal(pantalla.vaciados.llamadas.length, 0);
  }
  await pantalla.enviar();
  assert.ok(pantalla.texto().includes("Listo: los cobros están en pausa."));
  assert.equal(pantalla.vaciados.llamadas.length, 1);
});

test("mientras se envía no se puede mandar otra vez ni cancelar", async () => {
  const { botones } = await abrirFormulario({ accion: async () => ({}), boton: "Sí, pausar", hecho: "Listo", alCancelar: () => {} }, true);
  assert.deepEqual(botones(), [["Sí, pausar", true], ["Cancelar", true]]);
});

const ADMIN = "00000000-0000-4000-8000-000000000004";
const BIEN = { clave: "la-clave", nota: "  el procesador no responde " };

for (const [accion, funcion] of [["pausarCobros", "pagos_pausar_todos"], ["reanudarCobros", "pagos_reanudar_todos"]] as const) {
  /** Llama a la acción de verdad con esos campos. */
  const llamar = async (campos: Record<string, string>, { admin = true, error }: { admin?: boolean; error?: Fila } = {}) => {
    const revalidadas = espia<[string]>();
    const { cliente, peticiones } = crearSupabaseFalso({
      usuario: null, rpc: { [funcion]: () => (error ? { status: 409, body: error } : { status: 200, body: { vendedores: 3 } }) },
    });
    const acciones = await cargarReal<Record<string, Enviar>>("app/admin/pagos/actions.ts", {
      stubs: {
        "next/cache": { revalidatePath: revalidadas },
        "@/lib/auth/require-admin": { requireAdmin: async () => { if (!admin) throw new Error("no"); return { user: { id: ADMIN } }; } },
        "@/lib/admin/clave-de-seguridad": {
          comprobarClaveDeSeguridad: async (_quien: string, clave: string | null) =>
            clave === BIEN.clave ? { ok: true } : { ok: false, error: "La clave no es correcta." },
        },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: null },
        "@/lib/supabase/admin": { createAdminClient: () => cliente },
      },
    });
    const datos = new FormData();
    for (const [campo, valor] of Object.entries(campos)) datos.set(campo, valor);
    return { dijo: await acciones[accion]!({}, datos), peticiones: peticiones.map(({ recurso, cuerpo }) => [recurso, cuerpo]), revalidadas };
  };

  test(`${accion}: con la clave y la nota llama a la base a nombre de quien entró, y la página se vuelve a leer`, async () => {
    const { dijo, peticiones, revalidadas } = await llamar({ ...BIEN, p_actor_id: "otra-persona" });
    assert.deepEqual(dijo, { ok: true });
    assert.deepEqual(peticiones, [[`rpc/${funcion}`, { p_actor_id: ADMIN, p_nota: "el procesador no responde" }]]);
    assert.deepEqual(revalidadas.llamadas, [["/admin/pagos"]]);
  });

  test(`${accion}: sin sesión de administración, sin la clave o sin la nota no llega a la base`, async () => {
    for (const [campos, admin, motivo] of [
      [BIEN, false, mensajePagos("no_es_admin")],
      [{ ...BIEN, clave: "otra" }, true, "La clave no es correcta."],
      [{ ...BIEN, nota: "corta" }, true, mensajePagos("nota_requerida")],
    ] as const) {
      const { dijo, peticiones, revalidadas } = await llamar(campos, { admin });
      assert.deepEqual([dijo, peticiones, revalidadas.llamadas], [{ error: motivo }, [], []]);
    }
  });

  test(`${accion}: si la base dice que no, da su motivo y no lo da por hecho`, async () => {
    const { dijo, revalidadas } = await llamar(BIEN, { error: { code: "42501", hint: "no_es_admin", message: "pagos: el actor no es admin", details: null } });
    assert.deepEqual([dijo, revalidadas.llamadas], [{ error: mensajePagos("no_es_admin") }, []]);
  });
}
