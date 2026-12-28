/**
 * unirBandeja y filasDe: la bandeja unica de varias cuentas, sin red.
 * Spec: openspec/changes/chat-multicuentas/design.md, D11 y D12.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  contenidoDeBandeja,
  filasDe,
  filtroVigente,
  pendienteDelFiltro,
  porTraerDe,
  unirBandeja,
  type CuentaDeBandeja,
  type FilaDeBandeja,
  type ListaAMedias,
} from "./bandeja";
import type { ChatDeLista } from "./lista-core";
import type { FilaExterna } from "./fila-externa";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";
const X = "xxxxxxxx-0000-4000-8000-000000000009";

const cuenta = (userId: string, ultimoUso: number): CuentaDeBandeja => ({
  userId,
  nombre: `Cuenta ${userId.slice(0, 1)}`,
  foto: null,
  ultimoUso,
});

const perfil = (id: string) => ({
  id,
  nombre: `Perfil ${id.slice(0, 1)}`,
  foto: null,
  es_vendedor: false,
  seller_type: null,
  nombre_negocio: null,
});

/** Un chat entre `comprador` y `vendedor`, con los no leidos de cada lado. */
function chat(
  id: string,
  updated_at: string | null,
  comprador: string,
  vendedor: string,
  noLeidos: { comprador?: number; vendedor?: number } = {},
): ChatDeLista {
  return {
    id,
    updated_at,
    no_leidos_comprador: noLeidos.comprador ?? 0,
    no_leidos_vendedor: noLeidos.vendedor ?? 0,
    oculto_para_comprador: false,
    oculto_para_vendedor: false,
    comprador: perfil(comprador),
    vendedor: perfil(vendedor),
    ultimo_producto: null,
    ultimo_mensaje: null,
  } as unknown as ChatDeLista;
}

test("cada fila lleva las etiquetas de la cuenta con la que se ve; un chat entre dos cuentas, las de la que se queda con el", () => {
  const con = (deEste: ChatDeLista, ...etiquetas: string[]): ChatDeLista => ({ ...deEste, etiquetas });
  const entreLasDos = chat("ab", "2026-12-03T00:00:00Z", B, A);
  const { filas } = unirBandeja(
    new Map([
      [A, [con(entreLasDos, "Socia"), con(chat("a", "2026-12-02T00:00:00Z", X, A), "Mayoreo")]],
      [B, [entreLasDos, con(chat("b", "2026-12-01T00:00:00Z", X, B), "Vecina")]],
    ]),
    A,
    [cuenta(A, 1), cuenta(B, 2)],
  );
  assert.deepEqual(filas.map(({ cuenta: { userId }, fila }) => [fila.id, userId, fila.etiquetas]), [
    ["ab", A, ["Socia"]],
    ["a", A, ["Mayoreo"]],
    ["b", B, ["Vecina"]],
  ]);
});

/** La fila en la posicion i; falla con un mensaje claro si no existe. */
function en(filas: readonly FilaDeBandeja[], i: number): FilaDeBandeja {
  const fila = filas[i];
  assert.ok(fila, `falta la fila ${i}`);
  return fila;
}

const lista = (...entradas: Array<[string, ChatDeLista[]]>) => new Map<string, readonly ChatDeLista[]>(entradas);

test("ordena por updated_at, de más nuevo a más viejo, con null al final", () => {
  const bandeja = unirBandeja(
    lista(
      [A, [chat("c1", "2026-12-01T10:00:00Z", A, X), chat("c2", null, A, X)]],
      [B, [chat("c3", "2026-12-03T10:00:00Z", B, X), chat("c4", "2026-12-02T10:00:00Z", X, B)]],
    ),
    A,
    [cuenta(A, 2), cuenta(B, 1)],
  );
  assert.deepEqual(bandeja.filas.map((f) => f.fila.id), ["c3", "c4", "c1", "c2"]);
});

test("el orden compara instantes, no texto: +00:00 y Z, con o sin milisegundos", () => {
  const bandeja = unirBandeja(
    lista([A, [chat("viejo", "2026-12-02T10:00:00.5+00:00", A, X), chat("nuevo", "2026-12-02T10:00:01Z", A, X)]]),
    A,
    [cuenta(A, 1)],
  );
  assert.deepEqual(bandeja.filas.map((f) => f.fila.id), ["nuevo", "viejo"]);
});

test("la llave es <cuenta>:<chatId>", () => {
  const bandeja = unirBandeja(lista([A, [chat("c1", "2026-12-01T10:00:00Z", A, X)]]), A, [cuenta(A, 1)]);
  assert.equal(en(bandeja.filas, 0).llave, `${A}:c1`);
});

test("cada fila trae su cuenta y si es la activa", () => {
  const bandeja = unirBandeja(
    lista(
      [A, [chat("c1", "2026-12-02T10:00:00Z", A, X)]],
      [B, [chat("c2", "2026-12-01T10:00:00Z", B, X)]],
    ),
    A,
    [cuenta(A, 2), cuenta(B, 1)],
  );
  assert.equal(en(bandeja.filas, 0).cuenta.userId, A);
  assert.equal(en(bandeja.filas, 0).esActiva, true);
  assert.equal(en(bandeja.filas, 1).cuenta.userId, B);
  assert.equal(en(bandeja.filas, 1).esActiva, false);
});

test("un chat de dos cuentas del teléfono sale una vez, con la activa si participa", () => {
  // c1 es entre A (comprador) y B (vendedor): aparece en la lista de las dos.
  const compartido = chat("c1", "2026-12-02T10:00:00Z", A, B, { comprador: 1, vendedor: 4 });
  const propio = chat("c2", "2026-12-01T10:00:00Z", B, X);
  // B se uso despues que A, y aun asi gana la activa.
  const bandeja = unirBandeja(lista([B, [compartido, propio]], [A, [compartido]]), A, [cuenta(A, 1), cuenta(B, 9)]);
  assert.equal(bandeja.filas.filter((f) => f.fila.id === "c1").length, 1);
  const fila = bandeja.filas.find((f) => f.fila.id === "c1");
  assert.equal(fila?.cuenta.userId, A);
  assert.equal(fila?.llave, `${A}:c1`);
  // Los no leidos son los del lado de A (comprador), no los de B.
  assert.equal(fila?.fila.unread, 1);
});

test("sin la activa, con la de ultimoUso más reciente", () => {
  const compartido = chat("c1", "2026-12-02T10:00:00Z", B, C, { comprador: 2, vendedor: 7 });
  const bandeja = unirBandeja(
    lista([B, [compartido]], [C, [compartido]]),
    A,
    [cuenta(A, 100), cuenta(B, 5), cuenta(C, 8)],
  );
  assert.equal(bandeja.filas.length, 1);
  assert.equal(en(bandeja.filas, 0).cuenta.userId, C);
  assert.equal(en(bandeja.filas, 0).fila.unread, 7);
});

test("la elección no depende del orden en que llegan las listas", () => {
  const compartido = chat("c1", "2026-12-02T10:00:00Z", B, C);
  const cuentas = [cuenta(A, 100), cuenta(B, 5), cuenta(C, 8)];
  const uno = unirBandeja(lista([B, [compartido]], [C, [compartido]]), A, cuentas);
  const otro = unirBandeja(lista([C, [compartido]], [B, [compartido]]), A, cuentas);
  assert.equal(en(uno.filas, 0).llave, en(otro.filas, 0).llave);
});

test("con el mismo ultimoUso gana el userId menor, en cualquier orden de las listas y del Map", () => {
  const compartido = chat("c1", "2026-12-02T10:00:00Z", B, C);
  const cuentas = [cuenta(A, 100), cuenta(B, 5), cuenta(C, 5)];
  const ordenes: Array<Array<[string, ChatDeLista[]]>> = [
    [[B, [compartido]], [C, [compartido]]],
    [[C, [compartido]], [B, [compartido]]],
  ];
  for (const orden of ordenes) {
    for (const cuentasEnOrden of [cuentas, [...cuentas].reverse()]) {
      const bandeja = unirBandeja(lista(...orden), A, cuentasEnOrden);
      assert.equal(bandeja.filas.length, 1);
      assert.equal(en(bandeja.filas, 0).cuenta.userId, B, "B < C: gana B");
    }
  }
  // Si el menor es la de mas uso, tambien gana ella; si la otra se uso despues, gana la otra.
  const menorYMasUsada = unirBandeja(lista([B, [compartido]], [C, [compartido]]), A, [cuenta(A, 100), cuenta(B, 6), cuenta(C, 5)]);
  assert.equal(en(menorYMasUsada.filas, 0).cuenta.userId, B);
  const masReciente = unirBandeja(lista([B, [compartido]], [C, [compartido]]), A, [cuenta(A, 100), cuenta(B, 5), cuenta(C, 6)]);
  assert.equal(en(masReciente.filas, 0).cuenta.userId, C);
});

test("a igual updated_at, o sin fecha las dos, las filas van por llave <cuenta>:<chatId>", () => {
  const mismaFecha = "2026-12-02T10:00:00Z";
  const entradas: Array<[string, ChatDeLista[]]> = [
    [B, [chat("c9", mismaFecha, B, X), chat("c1", mismaFecha, B, X), chat("s2", null, B, X)]],
    [A, [chat("c5", mismaFecha, A, X), chat("s1", null, A, X)]],
  ];
  const cuentas = [cuenta(A, 2), cuenta(B, 1)];
  const esperado = [`${A}:c5`, `${B}:c1`, `${B}:c9`, `${A}:s1`, `${B}:s2`];
  for (const orden of [entradas, [...entradas].reverse()]) {
    const bandeja = unirBandeja(lista(...orden), A, cuentas);
    assert.deepEqual(bandeja.filas.map((f) => f.llave), esperado);
  }
});

test("no leídos por cuenta y total", () => {
  const compartido = chat("c1", "2026-12-03T10:00:00Z", A, B, { comprador: 2, vendedor: 50 });
  const bandeja = unirBandeja(
    lista(
      [A, [compartido, chat("c2", "2026-12-02T10:00:00Z", A, X, { comprador: 3 })]],
      [B, [compartido, chat("c3", "2026-12-01T10:00:00Z", X, B, { vendedor: 4 })]],
    ),
    A,
    [cuenta(A, 2), cuenta(B, 1)],
  );
  // c1 queda con A (2 no leidos); los 50 de B no suman porque su fila no sale.
  assert.equal(bandeja.noLeidos.get(A), 5);
  assert.equal(bandeja.noLeidos.get(B), 4);
  assert.equal(bandeja.total, 9);
});

test("una cuenta con lista vacía cuenta cero; una sin lista no aparece", () => {
  const bandeja = unirBandeja(lista([A, []]), A, [cuenta(A, 1), cuenta(B, 0)]);
  assert.equal(bandeja.noLeidos.get(A), 0);
  assert.equal(bandeja.noLeidos.has(B), false);
  assert.equal(bandeja.total, 0);
});

test("una cuenta sin lista (cargando o con error) no quita filas de las demás", () => {
  const compartido = chat("c1", "2026-12-02T10:00:00Z", A, B);
  const solaA = unirBandeja(lista([A, [compartido, chat("c2", "2026-12-01T10:00:00Z", A, X)]]), A, [
    cuenta(A, 2),
    cuenta(B, 1),
  ]);
  assert.deepEqual(solaA.filas.map((f) => f.fila.id), ["c1", "c2"]);
  // Si la que falta es la activa, las demas siguen ahi.
  const sinActiva = unirBandeja(lista([B, [compartido]]), A, [cuenta(A, 2), cuenta(B, 1)]);
  assert.deepEqual(sinActiva.filas.map((f) => f.llave), [`${B}:c1`]);
});

test("una lista de una cuenta que ya no está en el teléfono se ignora", () => {
  const bandeja = unirBandeja(lista([X, [chat("c1", "2026-12-01T10:00:00Z", X, A)]]), A, [cuenta(A, 1)]);
  assert.equal(bandeja.filas.length, 0);
  assert.equal(bandeja.total, 0);
});

test("filasDe filtra por cuenta y «todas» devuelve todo", () => {
  const bandeja = unirBandeja(
    lista(
      [A, [chat("c1", "2026-12-02T10:00:00Z", A, X)]],
      [B, [chat("c2", "2026-12-01T10:00:00Z", B, X)]],
    ),
    A,
    [cuenta(A, 2), cuenta(B, 1)],
  );
  assert.equal(filasDe(bandeja, "todas").length, 2);
  assert.deepEqual(filasDe(bandeja, B).map((f) => f.fila.id), ["c2"]);
  assert.deepEqual(filasDe(bandeja, C), []);
});

const aMedias = (cuenta: string, fecha: string, cambios: Partial<ListaAMedias> = {}): ListaAMedias => ({
  cuenta,
  siguiente: { fecha, id: "c", desde: fecha },
  cargando: false,
  error: null,
  verMas: () => {},
  ...cambios,
});

test("si a una cuenta le faltan chats, lo leído más viejo que su último espera; lo que está sin leer, no", () => {
  const bandeja = unirBandeja(
    lista(
      [A, [chat("a1", "2026-12-05T10:00:00Z", A, X), chat("a2", "2026-12-02T10:00:00Z", A, X), chat("a3", "2026-12-01T10:00:00Z", A, X, { comprador: 3 })]],
      [B, [chat("b1", "2026-12-04T10:00:00Z", B, X), chat("b2", "2026-12-03T10:00:00Z", B, X)]],
    ),
    A,
    [cuenta(A, 1), cuenta(B, 2)],
  );
  const ids = (...listas: ListaAMedias[]) => filasDe(bandeja, "todas", listas).map(({ fila }) => fila.id);
  assert.deepEqual(ids(aMedias(B, "2026-12-03T10:00:00Z")), ["a1", "b1", "b2", "a3"]);
  // Manda la que llega menos lejos.
  assert.deepEqual(ids(aMedias(A, "2026-12-01T10:00:00Z"), aMedias(B, "2026-12-03T10:00:00Z")), ["a1", "b1", "b2", "a3"]);
  // La que no pudo traer mas no detiene a las otras.
  assert.deepEqual(ids(aMedias(B, "2026-12-03T10:00:00Z", { error: "No se pudo." })), ["a1", "b1", "b2", "a2", "a3"]);
  assert.deepEqual(ids(), ["a1", "b1", "b2", "a2", "a3"]);
});

test("«Ver más» trae a la vez lo que sigue de cada cuenta; si alguna falló, reintenta solo esa", () => {
  const pedidas: string[] = [];
  const de = (cuenta: string, cambios: Partial<ListaAMedias> = {}) => aMedias(cuenta, "2026-12-03T10:00:00Z", { verMas: () => pedidas.push(cuenta), ...cambios });

  assert.equal(porTraerDe([]), null);
  const todas = porTraerDe([de(A), de(B, { cargando: true })])!;
  assert.deepEqual([todas.cargando, todas.error], [true, null]);
  todas.verMas();
  assert.deepEqual(pedidas.splice(0), [A, B]);

  const conCaida = porTraerDe([de(A), de(B, { error: "No se pudo." })])!;
  assert.deepEqual([conCaida.cargando, conCaida.error], [false, "No se pudo."]);
  conCaida.verMas();
  assert.deepEqual(pedidas, [B]);
});

test("bajo los filtros, sin filas y con una dormida sin contestar, va el esqueleto y no un hueco", () => {
  assert.equal(contenidoDeBandeja(0, true), "esqueleto");
});

test("bajo los filtros: con filas, las filas aunque falte una dormida; sin filas y sin pendientes, el vacío", () => {
  assert.equal(contenidoDeBandeja(2, true), "filas");
  assert.equal(contenidoDeBandeja(2, false), "filas");
  assert.equal(contenidoDeBandeja(0, false), "vacio");
});

test("pendienteDelFiltro: «Todas» espera a cualquier dormida sin contestar", () => {
  assert.equal(pendienteDelFiltro("todas", [B]), true);
  assert.equal(pendienteDelFiltro("todas", [B, C]), true);
  assert.equal(pendienteDelFiltro("todas", []), false);
});

test("pendienteDelFiltro: el filtro de una dormida espera solo a esa dormida", () => {
  assert.equal(pendienteDelFiltro(B, [B, C]), true);
  assert.equal(pendienteDelFiltro(B, [C]), false);
  assert.equal(pendienteDelFiltro(B, []), false);
});

test("pendienteDelFiltro: el filtro de la activa nunca espera: la activa no es una dormida", () => {
  // A es la activa: no aparece entre las dormidas sin contestar, aunque falten otras.
  assert.equal(pendienteDelFiltro(A, [B, C]), false);
  assert.equal(pendienteDelFiltro(A, []), false);
});

test("filtroVigente: un filtro cuya cuenta ya no esta vuelve a «Todas», y entonces vale la regla de «Todas»", () => {
  const userIds = [A, B];
  assert.equal(filtroVigente(B, userIds), B);
  assert.equal(filtroVigente("todas", userIds), "todas");
  assert.equal(filtroVigente(C, userIds), "todas");
  // C se fue de la boveda mientras estaba elegida y B aun no contesta: se espera como en «Todas».
  assert.equal(pendienteDelFiltro(filtroVigente(C, userIds), [B]), true);
  assert.equal(pendienteDelFiltro(filtroVigente(C, userIds), []), false);
});

test("no muta lo que recibe", () => {
  const compartido = chat("c1", "2026-12-02T10:00:00Z", A, B);
  const listaA = [compartido, chat("c2", "2026-12-03T10:00:00Z", A, X)];
  const antes = JSON.stringify(listaA);
  unirBandeja(lista([A, listaA]), A, [cuenta(A, 1)]);
  assert.equal(JSON.stringify(listaA), antes);
});

/** Una conversacion de WhatsApp de la activa, ya como fila (filaDeWhatsApp). */
const deWhatsApp = (id: string, updated_at: string | null, unread = 0): FilaExterna => ({
  id,
  origen: "whatsapp",
  updated_at,
  otherUser: { id: "5212220000001", nombre: "+5212220000001", foto: null },
  unread,
  productoTitulo: null,
  vistaPrevia: "Hola",
});

test("las conversaciones de WhatsApp de la activa se intercalan por fecha con los chats de todas", () => {
  const bandeja = unirBandeja(
    lista([A, [chat("a1", "2026-12-01T10:00:00Z", A, X)]], [B, [chat("b1", "2026-12-01T12:00:00Z", B, X)]]),
    A,
    [cuenta(A, 2), cuenta(B, 1)],
    [deWhatsApp("w1", "2026-12-01T11:00:00Z"), deWhatsApp("w2", null)],
  );
  assert.deepEqual(bandeja.filas.map((f) => f.fila.id), ["b1", "w1", "a1", "w2"]);
  assert.deepEqual(bandeja.filas.map((f) => f.origen), ["vicino", "whatsapp", "vicino", "whatsapp"]);
  const w1 = en(bandeja.filas, 1);
  assert.equal(w1.cuenta.userId, A);
  assert.equal(w1.esActiva, true);
  assert.equal(w1.fila.vistaPrevia, "Hola");
});

test("los no leidos de WhatsApp suman en la activa y en el total", () => {
  const bandeja = unirBandeja(
    lista(
      [A, [chat("a1", "2026-12-01T10:00:00Z", A, X, { comprador: 1 })]],
      [B, [chat("b1", "2026-12-01T12:00:00Z", B, X, { comprador: 4 })]],
    ),
    A,
    [cuenta(A, 2), cuenta(B, 1)],
    [deWhatsApp("w1", "2026-12-01T11:00:00Z", 2)],
  );
  assert.equal(bandeja.noLeidos.get(A), 3);
  assert.equal(bandeja.noLeidos.get(B), 4);
  assert.equal(bandeja.total, 7);
});

test("WhatsApp sale en «Todas» y en el filtro de la activa, no en el de una dormida", () => {
  const bandeja = unirBandeja(
    lista([A, []], [B, [chat("b1", "2026-12-01T12:00:00Z", B, X)]]),
    A,
    [cuenta(A, 2), cuenta(B, 1)],
    [deWhatsApp("w1", "2026-12-01T11:00:00Z")],
  );
  assert.deepEqual(filasDe(bandeja, "todas").map((f) => f.fila.id), ["b1", "w1"]);
  assert.deepEqual(filasDe(bandeja, A).map((f) => f.fila.id), ["w1"]);
  assert.deepEqual(filasDe(bandeja, B).map((f) => f.fila.id), ["b1"]);
});

test("una conversacion de WhatsApp y un chat con el mismo id no chocan", () => {
  const bandeja = unirBandeja(
    lista([A, [chat("igual", "2026-12-01T10:00:00Z", A, X)]]),
    A,
    [cuenta(A, 1)],
    [deWhatsApp("igual", "2026-12-01T10:00:00Z")],
  );
  // A igual fecha gana el chat de VICINO, como en la lista de una cuenta (mezclarPorFecha).
  assert.deepEqual(bandeja.filas.map((f) => f.llave), [`${A}:igual`, `${A}:wa:igual`]);
});

test("las de Instagram y Messenger entran igual, cada una con su red", () => {
  const hora = "2026-12-01T10:00:00Z";
  const de = (origen: FilaExterna["origen"]): FilaExterna => ({ ...deWhatsApp("igual", hora, 1), origen });
  const bandeja = unirBandeja(lista([A, []]), A, [cuenta(A, 1)], [de("whatsapp"), de("messenger"), de("instagram")]);
  assert.deepEqual(bandeja.filas.map((f) => [f.llave, f.origen]), [
    [`${A}:ig:igual`, "instagram"],
    [`${A}:ms:igual`, "messenger"],
    [`${A}:wa:igual`, "whatsapp"],
  ]);
  assert.equal(bandeja.noLeidos.get(A), 3);
});

test("sin conversaciones de WhatsApp la bandeja solo lleva los chats de VICINO", () => {
  const entrada = lista([A, [chat("a1", "2026-12-01T10:00:00Z", A, X, { comprador: 1 })]]);
  for (const bandeja of [unirBandeja(entrada, A, [cuenta(A, 1)]), unirBandeja(entrada, A, [cuenta(A, 1)], [])]) {
    assert.deepEqual(bandeja.filas.map((f) => [f.llave, f.origen, f.fila.vistaPrevia]), [[`${A}:a1`, "vicino", undefined]]);
  }
});
