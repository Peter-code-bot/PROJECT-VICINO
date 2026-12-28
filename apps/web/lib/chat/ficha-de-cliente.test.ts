import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type Peticion, type RespuestaFalsa } from "../pruebas/supabase-falso";
import type { ContextoChat } from "./contexto";
import { FICHA_VACIA, YA_HABIA_CAMBIADO, alas9, conEsaEtiqueta, conEtiqueta, etiquetasSugeridas, paraCampo, type FichaDeCliente } from "./ficha-de-cliente";
import { clienteDelChat } from "./fila-de-chat";
import { getNotificationHref } from "../notificaciones/destino";

const YO = "00000000-0000-4000-8000-00000000000a";
const ANA = "00000000-0000-4000-8000-00000000000b";
const MALA: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "algo por dentro", details: null, hint: null } };

test("una etiqueta entra limpia, sin repetir y hasta cinco", () => {
  assert.deepEqual(conEtiqueta(["Mayoreo"], "  Paga   puntual "), ["Mayoreo", "Paga puntual"]);
  for (const nueva of ["", "   ", "MAYOREO"]) assert.deepEqual(conEtiqueta(["Mayoreo"], nueva), ["Mayoreo"]);
  assert.deepEqual(conEtiqueta(["a", "b", "c", "d", "e"], "f"), ["a", "b", "c", "d", "e"]);
  assert.equal(conEtiqueta([], `${"a".repeat(23)} bc`)[0], "a".repeat(23), "cortada no termina en espacio: la tabla no lo acepta");
});

test("se sugieren las que ya usa, primero las mas usadas y sin las puestas", () => {
  assert.deepEqual(etiquetasSugeridas([["Mayoreo", "Vecina"], ["mayoreo"], ["Apartado"]], []), ["Mayoreo", "Apartado", "Vecina"]);
  assert.deepEqual(etiquetasSugeridas([["Mayoreo", "Vecina"]], ["mayoreo"]), ["Vecina"]);
});

test("la lista se filtra por etiqueta", () => {
  const filas = [["Mayoreo"], [], ["Vecina", "mayoreo"]];
  assert.deepEqual(conEsaEtiqueta(filas, "Mayoreo", (f) => f), [["Mayoreo"], ["Vecina", "mayoreo"]]);
  assert.equal(conEsaEtiqueta(filas, null, (f) => f), filas);
});

test("los plazos caen a las 9 de este telefono, tambien al cruzar de mes", () => {
  assert.equal(paraCampo(alas9(3, new Date(2026, 11, 30, 22, 15))), "2027-01-02T09:00");
  assert.equal(new Date(paraCampo(alas9(1, new Date(2026, 5, 1)))).getHours(), 9);
});

test("solo hay cliente en los chats donde esa persona vende", () => {
  const chat = { comprador: { id: ANA }, vendedor: { id: YO } } as unknown as Parameters<typeof clienteDelChat>[0];
  assert.equal(clienteDelChat(chat, YO), ANA);
  assert.equal(clienteDelChat(chat, ANA), null);
  assert.equal(clienteDelChat({ ...chat, comprador: null } as never, YO), null);
});

test("el recordatorio de la campana abre ese chat", () => {
  assert.equal(getNotificationHref("recordatorio_cliente", { chat_id: ANA }), `/chat/${ANA}`);
});

/** El gancho de verdad con los efectos corriendo al montar, y la hoja que lo usa. */
async function chat({ clienteId = ANA as string | null, fila, contesta }: {
  clienteId?: string | null;
  fila?: Record<string, unknown>;
  contesta?: (p: Peticion) => RespuestaFalsa | undefined;
} = {}) {
  const pintor = pintorDeCliente();
  let efectos: Array<() => unknown> = [];
  const react = {
    ...pintor.react, useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f(), useId: () => "x",
    useEffect: (f: () => unknown) => void efectos.push(f),
  };
  const stubs = {
    react,
    "@/lib/observability/reportar": { reportarError: () => {} },
    "@/components/product/bottom-sheet": { BottomSheet: "BottomSheet" },
    "@/components/ui/button": { Button: "button" },
  };
  const { useFichaDeCliente } = await cargarReal<typeof import("../../hooks/use-ficha-de-cliente")>("hooks/use-ficha-de-cliente.ts", { stubs });
  const pedidas: Peticion[] = [];
  /** Lo que hay guardado. Queda lo que se escriba, y la prueba lo cambia como desde otro telefono. */
  const base = { fila };
  const { cliente } = crearSupabaseFalso({
    usuario: { id: YO },
    tablas: { fichas_de_cliente: () => (base.fila ? [{ cliente_id: ANA, recordar_el: null, recordar_que: null, etiquetas: [], ...base.fila }] : []) },
    alPedir: (p) => {
      pedidas.push(p);
      const antes = contesta?.(p);
      if (antes || p.metodo === "GET") return antes;
      base.fila = p.metodo === "DELETE" ? undefined : comoLaDevuelve(p.cuerpo as Record<string, unknown>);
      return { status: 201, body: [] };
    },
  });
  const pantalla = pintor.montar(
    () => useFichaDeCliente({ supabase: cliente as unknown as ContextoChat["supabase"], userId: YO, clienteId }),
    undefined,
  );
  const ver = () => pantalla.arbol() as ReturnType<typeof useFichaDeCliente>;
  const reposo = async () => { for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo)); };
  ver();
  efectos.splice(0).forEach((f) => f());
  efectos = [];
  await reposo();
  return { ver, reposo, pedidas, base, escrituras: () => pedidas.filter((p) => p.metodo !== "GET") };
}

/** Postgres devuelve la hora con otro formato que el telefono. */
const comoLaDevuelve = (fila: Record<string, unknown>) =>
  ({ ...fila, recordar_el: typeof fila.recordar_el === "string" ? fila.recordar_el.replace(".000Z", "+00:00") : null });

const ESTA: FichaDeCliente = { etiquetas: ["Mayoreo"], recordarEl: "2027-01-02T15:00:00.000Z", recordarQue: " Pedido " };

test("a quien compra no se le pide nada; a quien vende, solo la de ese cliente", async () => {
  assert.equal((await chat({ clienteId: null })).pedidas.length, 0);
  const c = await chat({ fila: { etiquetas: ["Mayoreo"] } });
  assert.equal(c.pedidas.length, 1);
  assert.match(c.pedidas[0]!.url, new RegExp(`user_id=eq\\.${YO}.*cliente_id=eq\\.${ANA}`));
  assert.deepEqual(c.ver().ficha.etiquetas, ["Mayoreo"]);
});

test("guardar no manda el dueño, y vaciarla la borra", async () => {
  const c = await chat();
  assert.equal(await c.ver().guardar(ESTA), true);
  assert.equal(await c.ver().guardar(FICHA_VACIA), true, "nadie mas la toco: la hora escrita de otra forma no cuenta");
  const [alta, baja] = c.escrituras();
  assert.equal(alta?.metodo, "POST");
  assert.deepEqual(alta?.cuerpo, { cliente_id: ANA, etiquetas: ["Mayoreo"], recordar_el: ESTA.recordarEl, recordar_que: "Pedido" });
  assert.match(alta!.url, /on_conflict=user_id%2Ccliente_id/);
  assert.equal(baja?.metodo, "DELETE");
  assert.match(baja!.url, new RegExp(`user_id=eq\\.${YO}.*cliente_id=eq\\.${ANA}`));
});

test("si no se guarda, lo dice y no enseña lo que no quedo", async () => {
  // Al comprobar que nadie la cambio, o al escribirla.
  for (const falla of ["GET", "POST"]) {
    let cargada = false;
    const c = await chat({ fila: { etiquetas: ["Vecina"] }, contesta: (p) => (cargada && p.metodo === falla ? MALA : undefined) });
    cargada = true;
    assert.equal(await c.ver().guardar(ESTA), false, falla);
    assert.equal(c.ver().error, "No pudimos guardar tus cambios. Inténtalo de nuevo.", falla);
    assert.deepEqual(c.ver().ficha.etiquetas, ["Vecina"], falla);
  }
});

test("lo que se guardó en otro telefono no se pisa ni se borra: se enseña, y ya revisado se puede guardar", async () => {
  const c = await chat({ fila: { etiquetas: ["Vecina"], recordar_el: "2027-01-02T15:00:00+00:00" } });
  const con = (...etiquetas: string[]): FichaDeCliente => ({ ...FICHA_VACIA, etiquetas });
  for (const [mia, enElOtro] of [
    [con("Vecina", "Apartado"), { etiquetas: ["Vecina", "Mayoreo"], recordar_el: "2027-01-02T15:00:00+00:00" }],
    [FICHA_VACIA, { etiquetas: ["Vecina", "Mayoreo"], recordar_el: "2027-01-09T15:00:00+00:00" }],
    // Llego la hora: el recordatorio lo quito la base.
    [con("Apartado"), { etiquetas: ["Vecina", "Mayoreo"] }],
  ] as const) {
    c.base.fila = { ...enElOtro };
    assert.equal(await c.ver().guardar(mia), false);
    assert.equal(c.ver().error, YA_HABIA_CAMBIADO);
    assert.deepEqual([c.ver().ficha.etiquetas, c.ver().ficha.recordarEl], [enElOtro.etiquetas, "recordar_el" in enElOtro ? enElOtro.recordar_el : null]);
    assert.deepEqual(c.escrituras(), [], "no se escribe encima");
  }
  assert.equal(await c.ver().guardar(con("Vecina", "Mayoreo", "Apartado")), true);
  assert.equal(c.ver().error, "");
  assert.deepEqual(c.base.fila?.etiquetas, ["Vecina", "Mayoreo", "Apartado"]);
});

test("si lo de antes sí se guardo y solo se perdio la respuesta, guardar otra vez no dice que alguien lo cambio", async () => {
  const c = await chat({ contesta: (p) => (p.metodo === "POST" ? MALA : undefined) });
  assert.equal(await c.ver().guardar(ESTA), false);
  c.base.fila = comoLaDevuelve(c.escrituras()[0]?.cuerpo as Record<string, unknown>);
  assert.equal(await c.ver().guardar(ESTA), true);
  assert.equal(c.ver().error, "");
  assert.deepEqual(c.ver().ficha, ESTA);
});

test("si no carga, la hoja no deja guardar encima: podria borrar lo que hay", async () => {
  const c = await chat({ contesta: () => MALA });
  assert.equal(c.ver().lista, false);
  assert.equal(c.ver().error, "No pudimos cargar tus etiquetas. Inténtalo de nuevo.");
});

/** La hoja de verdad, con lo que le da el gancho a la mano. `alGuardar`: si se guarda. */
async function hojaDe(ficha: FichaDeCliente, alGuardar: () => boolean = () => true) {
  const pintor = pintorDeCliente();
  const pantallas = await cargarReal<Record<string, (p: unknown) => unknown>>("app/(marketplace)/chat/[id]/ficha-de-cliente.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "x" },
      "@/components/product/bottom-sheet": { BottomSheet: "BottomSheet" },
      "@/components/ui/button": { Button: "button" },
    },
  });
  const guardadas: FichaDeCliente[] = [];
  let cerrada = 0;
  const delGancho = {
    ficha, lista: true, abierta: true, error: "", guardando: false, usadas: [["Vecina"]], cerrar: () => { cerrada += 1; },
    guardar: async (f: FichaDeCliente) => { guardadas.push(f); return alGuardar(); },
  };
  const props = { ficha: delGancho, nombre: "Ana" };
  const [formulario] = buscarPorProp(pantallas.HojaDeFicha!(props), "ficha", delGancho);
  assert.ok(formulario);
  const Formulario = (buscarElementos(pantallas.HojaDeFicha!(props), "BottomSheet")[0]?.props?.children as { type: (p: unknown) => unknown }).type;
  const hoja = pintor.montar(Formulario, { ficha: delGancho });
  return {
    ...hoja, delGancho, guardadas,
    cierres: () => cerrada,
    escribir: (value: string) => (buscarPorProp(hoja.arbol(), "aria-label", "Nueva etiqueta")[0]?.onChange as (e: object) => void)({ target: { value } }),
    enviar: async () => {
      (buscarElementos(hoja.arbol(), "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: () => {} });
      await new Promise((listo) => setImmediate(listo));
    },
  };
}

test("la hoja guarda la etiqueta que se quedo escrita, y no un recordatorio que ya paso", async () => {
  const hoja = await hojaDe({ etiquetas: ["Mayoreo"], recordarEl: "2020-01-01T15:00:00.000Z", recordarQue: "" });
  hoja.escribir("Apartado");
  await hoja.enviar();
  assert.deepEqual(hoja.guardadas, []);
  assert.match(textoDe(hoja.arbol()), /todavía no pase/);

  await hoja.tocar("Quitar recordatorio");
  await hoja.tocar("Poner «Vecina»");
  await hoja.enviar();
  assert.deepEqual(hoja.guardadas, [{ etiquetas: ["Mayoreo", "Vecina", "Apartado"], recordarEl: null, recordarQue: "" }]);
  assert.equal(hoja.cierres(), 1);
});

test("si al guardar ya habia cambiado, la hoja sigue abierta con lo nuevo, lo dice, y conserva lo que se escribia", async () => {
  const hoja = await hojaDe({ etiquetas: ["Mayoreo"], recordarEl: null, recordarQue: "" }, () => {
    Object.assign(hoja.delGancho, { ficha: { etiquetas: ["Paga puntual"], recordarEl: null, recordarQue: "" }, error: YA_HABIA_CAMBIADO });
    return false;
  });
  hoja.escribir("Apartado");
  await hoja.enviar();
  // Al notar que cambio, React vuelve a pintar; aqui se le pide.
  hoja.arbol();
  assert.deepEqual(hoja.botones().filter((nombre) => nombre.startsWith("Quitar")), ["Quitar «Paga puntual»"]);
  assert.equal(textoDe(buscarPorProp(hoja.arbol(), "role", "alert")[0]?.children), YA_HABIA_CAMBIADO);
  assert.equal(hoja.cierres(), 0);
  await hoja.enviar();
  assert.deepEqual(hoja.guardadas[1], { etiquetas: ["Paga puntual", "Apartado"], recordarEl: null, recordarQue: "" });
});
