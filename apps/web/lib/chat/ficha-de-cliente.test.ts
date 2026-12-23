import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type Peticion, type RespuestaFalsa } from "../pruebas/supabase-falso";
import type { ContextoChat } from "./contexto";
import { alas9, conEsaEtiqueta, conEtiqueta, etiquetasSugeridas, paraCampo, type FichaDeCliente } from "./ficha-de-cliente";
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
  const { cliente } = crearSupabaseFalso({
    usuario: { id: YO },
    tablas: { fichas_de_cliente: fila ? [{ cliente_id: ANA, recordar_el: null, recordar_que: null, etiquetas: [], ...fila }] : [] },
    alPedir: (p) => { pedidas.push(p); return contesta?.(p); },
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
  return { ver, reposo, pedidas };
}

const ESTA: FichaDeCliente = { etiquetas: ["Mayoreo"], recordarEl: "2027-01-02T15:00:00.000Z", recordarQue: " Pedido " };

test("a quien compra no se le pide nada; a quien vende, solo la de ese cliente", async () => {
  assert.equal((await chat({ clienteId: null })).pedidas.length, 0);
  const c = await chat({ fila: { etiquetas: ["Mayoreo"] } });
  assert.equal(c.pedidas.length, 1);
  assert.match(c.pedidas[0]!.url, new RegExp(`user_id=eq\\.${YO}.*cliente_id=eq\\.${ANA}`));
  assert.deepEqual(c.ver().ficha.etiquetas, ["Mayoreo"]);
});

test("guardar no manda el dueño, y vaciarla la borra", async () => {
  const c = await chat({ contesta: (p) => (p.metodo === "GET" ? undefined : { status: 201, body: [] }) });
  assert.equal(await c.ver().guardar(ESTA), true);
  assert.equal(await c.ver().guardar({ etiquetas: [], recordarEl: null, recordarQue: "" }), true);
  const [alta, baja] = c.pedidas.filter((p) => p.metodo !== "GET");
  assert.equal(alta?.metodo, "POST");
  assert.deepEqual(alta?.cuerpo, { cliente_id: ANA, etiquetas: ["Mayoreo"], recordar_el: ESTA.recordarEl, recordar_que: "Pedido" });
  assert.match(alta!.url, /on_conflict=user_id%2Ccliente_id/);
  assert.equal(baja?.metodo, "DELETE");
  assert.match(baja!.url, new RegExp(`user_id=eq\\.${YO}.*cliente_id=eq\\.${ANA}`));
});

test("si no se guarda, lo dice y no enseña lo que no quedo", async () => {
  const c = await chat({ fila: { etiquetas: ["Vecina"] }, contesta: (p) => (p.metodo === "POST" ? MALA : undefined) });
  assert.equal(await c.ver().guardar(ESTA), false);
  assert.equal(c.ver().error, "No pudimos guardar tus cambios. Inténtalo de nuevo.");
  assert.deepEqual(c.ver().ficha.etiquetas, ["Vecina"]);
});

test("si no carga, la hoja no deja guardar encima: podria borrar lo que hay", async () => {
  const c = await chat({ contesta: () => MALA });
  assert.equal(c.ver().lista, false);
  assert.equal(c.ver().error, "No pudimos cargar tus etiquetas. Inténtalo de nuevo.");
});

test("la hoja guarda la etiqueta que se quedo escrita, y no un recordatorio que ya paso", async () => {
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
  const abrir = (ficha: FichaDeCliente) => {
    const props = { ficha: { ficha, lista: true, abierta: true, error: "", guardando: false, usadas: [["Vecina"]], cerrar: () => { cerrada += 1; },
      guardar: async (f: FichaDeCliente) => { guardadas.push(f); return true; } }, nombre: "Ana" };
    const [formulario] = buscarPorProp(pantallas.HojaDeFicha!(props), "ficha", props.ficha);
    assert.ok(formulario);
    const Formulario = (buscarElementos(pantallas.HojaDeFicha!(props), "BottomSheet")[0]?.props?.children as { type: (p: unknown) => unknown }).type;
    return pintor.montar(Formulario, { ficha: props.ficha });
  };
  const enviar = async (p: { arbol: () => unknown }) => {
    (buscarElementos(p.arbol(), "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: () => {} });
    await new Promise((listo) => setImmediate(listo));
  };

  const hoja = abrir({ etiquetas: ["Mayoreo"], recordarEl: "2020-01-01T15:00:00.000Z", recordarQue: "" });
  (buscarPorProp(hoja.arbol(), "aria-label", "Nueva etiqueta")[0]?.onChange as (e: object) => void)({ target: { value: "Apartado" } });
  await enviar(hoja);
  assert.deepEqual(guardadas, []);
  assert.match(textoDe(hoja.arbol()), /todavía no pase/);

  await hoja.tocar("Quitar recordatorio");
  await hoja.tocar("Poner «Vecina»");
  await enviar(hoja);
  assert.deepEqual(guardadas, [{ etiquetas: ["Mayoreo", "Vecina", "Apartado"], recordarEl: null, recordarQue: "" }]);
  assert.equal(cerrada, 1);
});
