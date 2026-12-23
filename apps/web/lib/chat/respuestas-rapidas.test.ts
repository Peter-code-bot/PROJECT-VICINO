import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type Peticion, type RespuestaFalsa } from "../pruebas/supabase-falso";
import type { ContextoChat } from "./contexto";
import { buscarRespuestas, busquedaConBarra, enOrden, limpiarBorrador, ponerEnLaCaja } from "./respuestas-rapidas";

const YO = "00000000-0000-4000-8000-00000000000a";
const HORARIO = { id: "1", nombre: "Horario", texto: "Abrimos de 9 a 6." };
const DIRECCION = { id: "2", nombre: "Dirección", texto: "Estamos en el centro." };
const ENVIO = { id: "3", nombre: "Costo de envío", texto: "El envío cuesta 50 pesos." };

test("«/» busca solo al principio de la caja", () => {
  assert.deepEqual(["/", "/hor", "/costo de"].map(busquedaConBarra), ["", "hor", "costo de"]);
  for (const mensaje of ["", "hola /hor", "/ hola", " /hor", "/hor\n", `/${"a".repeat(41)}`]) assert.equal(busquedaConBarra(mensaje), null, mensaje);
});

test("se busca por nombre, sin acentos ni mayusculas, y primero las que empiezan asi", () => {
  const todas = enOrden([HORARIO, DIRECCION, ENVIO]);
  const nombres = (buscado: string) => buscarRespuestas(todas, buscado).map((r) => r.nombre);
  assert.deepEqual(nombres(""), ["Costo de envío", "Dirección", "Horario"]);
  assert.deepEqual(nombres("DIRECCION"), ["Dirección"]);
  assert.deepEqual(nombres("envio"), ["Costo de envío"]);
  assert.deepEqual(nombres("o"), ["Costo de envío", "Dirección", "Horario"]);
  assert.deepEqual(nombres("d"), ["Dirección", "Costo de envío"]);
  assert.deepEqual(nombres("nada"), []);
});

test("entra en lugar de la busqueda, o detras de lo escrito, y nunca cortada", () => {
  assert.equal(ponerEnLaCaja("", "Hola"), "Hola");
  assert.equal(ponerEnLaCaja("/hor", "Hola"), "Hola");
  assert.equal(ponerEnLaCaja("Buenas tardes. ", "Abrimos a las 9."), "Buenas tardes. Abrimos a las 9.");
  assert.equal(ponerEnLaCaja("a".repeat(1000), "b".repeat(999))?.length, 2000);
  assert.equal(ponerEnLaCaja("a".repeat(1000), "b".repeat(1000)), null);
});

test("se guarda en un renglon", () => {
  assert.deepEqual(limpiarBorrador({ nombre: "  Horario ", texto: "Lunes a viernes  \n\n de 9 a 6\r\n" }), { nombre: "Horario", texto: "Lunes a viernes de 9 a 6" });
});

/** El gancho de verdad, con una caja que recuerda lo que se le escribe. */
async function chat({ caja = "", tabla = [HORARIO, DIRECCION], alPedir }: {
  caja?: string;
  tabla?: Array<typeof HORARIO>;
  alPedir?: (p: Peticion) => RespuestaFalsa | undefined;
} = {}) {
  const pintor = pintorDeCliente();
  const react = { ...pintor.react, useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f(), useId: () => "x" };
  const reportes: unknown[] = [];
  const stubs = {
    react,
    "@/lib/observability/reportar": { reportarError: (e: unknown) => reportes.push(e) },
    "@/components/product/bottom-sheet": { BottomSheet: "BottomSheet" },
  };
  const { useRespuestasRapidas } = await cargarReal<typeof import("../../hooks/use-respuestas-rapidas")>("hooks/use-respuestas-rapidas.ts", {
    stubs, globales: { requestAnimationFrame: (f: () => void) => f() },
  });
  const pedidas: Peticion[] = [];
  const { cliente } = crearSupabaseFalso({
    usuario: { id: YO },
    tablas: { respuestas_rapidas: tabla },
    alPedir: (p) => { pedidas.push(p); return alPedir?.(p); },
  });
  let enfocada = 0;
  const cajaRef = { current: { focus: () => { enfocada += 1; } } as unknown as HTMLTextAreaElement };
  const estado = { caja };
  const pantalla = pintor.montar(
    () => useRespuestasRapidas({ supabase: cliente as unknown as ContextoChat["supabase"], userId: YO, caja: estado.caja, escribir: (t) => { estado.caja = t; }, cajaRef }),
    undefined,
  );
  const ver = () => pantalla.arbol() as ReturnType<typeof useRespuestasRapidas>;
  const reposo = async () => { for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo)); };
  /** Toca una tecla y dice si la caja la dejo pasar: con Enter, dejarla pasar es enviar. */
  const tecla = (key: string, componiendo = false) => {
    let paso = true;
    ver().alTeclear({ key, nativeEvent: { isComposing: componiendo }, preventDefault: () => { paso = false; } } as never);
    return paso;
  };
  return { estado, ver, tecla, reposo, reportes, pedidas, enfocada: () => enfocada, stubs };
}

test("un chat donde no se usan no las pide; al escribir «/» se piden una vez", async () => {
  const c = await chat();
  c.ver().alEscribir("hola");
  await c.reposo();
  assert.equal(c.pedidas.length, 0);
  c.ver().alEscribir("/");
  c.ver().alEscribir("/d");
  await c.reposo();
  assert.equal(c.pedidas.length, 1);
  assert.match(c.pedidas[0]!.url, new RegExp(`user_id=eq\\.${YO}`));
  assert.deepEqual(c.ver().sugeridas.map((r) => r.nombre), ["Dirección"]);
});

test("Enter pone la respuesta en la caja y no envia; el siguiente Enter si", async () => {
  const c = await chat();
  c.ver().alEscribir("/hor");
  assert.equal(c.tecla("Enter"), false, "mientras cargan no se le manda «/hor» al cliente");
  await c.reposo();
  assert.equal(c.tecla("Enter"), false);
  assert.equal(c.estado.caja, HORARIO.texto);
  assert.equal(c.enfocada(), 1);
  assert.equal(c.tecla("Enter"), true);
});

test("sin coincidencias, o con un mensaje normal, Enter envia como siempre", async () => {
  const c = await chat();
  c.ver().alEscribir("/nada");
  await c.reposo();
  assert.equal(c.tecla("Enter"), true);
  c.ver().alEscribir("hola");
  assert.equal(c.tecla("Enter"), true);
});

test("las flechas escogen otra y Escape cierra la lista", async () => {
  const c = await chat();
  c.ver().alEscribir("/");
  await c.reposo();
  assert.equal(c.ver().indice, 0);
  c.tecla("ArrowDown");
  assert.equal(c.ver().indice, 1);
  c.tecla("ArrowDown");
  assert.equal(c.ver().indice, 0, "da la vuelta");
  c.tecla("ArrowUp");
  assert.equal(c.tecla("Enter", true), true, "ese Enter confirma una palabra que se esta componiendo");
  c.tecla("Enter");
  assert.equal(c.estado.caja, HORARIO.texto);

  c.ver().alEscribir("/");
  assert.equal(c.ver().sugeridas.length, 2);
  c.tecla("Escape");
  assert.equal(c.ver().sugeridas.length, 0);
  assert.equal(c.estado.caja, "/");
  c.ver().alEscribir("/h");
  assert.equal(c.ver().sugeridas.length, 1);
});

test("si no cabe, avisa y deja la caja como estaba", async () => {
  const c = await chat({ caja: "a".repeat(1990) });
  c.ver().abrir();
  await c.reposo();
  assert.equal(c.ver().insertar(HORARIO), false);
  assert.equal(c.estado.caja.length, 1990);
  assert.match(c.ver().error, /^No cabe/);
  assert.equal(c.ver().abierta, true);
});

test("guardar: una nueva, una cambiada, un nombre repetido y el tope", async () => {
  const contesta: Array<RespuestaFalsa> = [
    { status: 201, body: ENVIO },
    { status: 200, body: { ...HORARIO, texto: "Cerramos a las 8." } },
    { status: 409, body: { code: "23505", message: "duplicate key value violates unique constraint", details: null, hint: null } },
    { status: 409, body: { code: "PT409", message: "Ya tienes 20 respuestas rápidas. Borra una para agregar otra.", details: null, hint: null } },
    { status: 500, body: { code: "XX000", message: "algo por dentro", details: null, hint: null } },
  ];
  const c = await chat({ alPedir: (p) => (p.metodo === "GET" ? undefined : contesta.shift()) });
  c.ver().abrir();
  await c.reposo();
  assert.equal(await c.ver().guardar({ nombre: " ", texto: "x" }, null), false);
  assert.match(c.ver().error, /nombre y texto/);

  assert.equal(await c.ver().guardar({ nombre: ENVIO.nombre, texto: ENVIO.texto }, null), true);
  assert.equal(await c.ver().guardar({ nombre: "Horario", texto: "Cerramos a las 8." }, "1"), true);
  assert.deepEqual(c.ver().lista?.map((r) => [r.nombre, r.texto]), [
    ["Costo de envío", ENVIO.texto], ["Dirección", DIRECCION.texto], ["Horario", "Cerramos a las 8."],
  ]);
  const escrituras = c.pedidas.filter((p) => p.metodo !== "GET");
  // El dueño lo pone la base: el cliente no lo manda.
  assert.deepEqual(escrituras.map((p) => [p.metodo, p.cuerpo]), [
    ["POST", { nombre: ENVIO.nombre, texto: ENVIO.texto }],
    ["PATCH", { nombre: "Horario", texto: "Cerramos a las 8." }],
  ]);

  assert.equal(await c.ver().guardar({ nombre: "horario", texto: "x" }, null), false);
  assert.equal(c.ver().error, "Ya tienes una respuesta con ese nombre.");
  assert.equal(await c.ver().guardar({ nombre: "Otra", texto: "x" }, null), false);
  assert.equal(c.ver().error, "Ya tienes 20 respuestas rápidas. Borra una para agregar otra.");
  assert.equal(c.reportes.length, 0, "son respuestas, no fallos");
  assert.equal(await c.ver().guardar({ nombre: "Otra", texto: "x" }, null), false);
  assert.equal(c.ver().error, "No pudimos guardar tu respuesta. Inténtalo de nuevo.");
  assert.equal(c.reportes.length, 1);
  assert.equal(c.ver().lista?.length, 3);
});

test("cambiar una que ya se borro en otro telefono lo dice", async () => {
  // Lo que contesta PostgREST cuando el UPDATE no toco ninguna fila.
  const c = await chat({ alPedir: (p) => (p.metodo === "PATCH" ? { status: 406, body: { code: "PGRST116", message: "x", details: "The result contains 0 rows", hint: null } } : undefined) });
  assert.equal(await c.ver().guardar({ nombre: "Horario", texto: "x" }, "1"), false);
  assert.equal(c.ver().error, "Esa respuesta ya no existe. Guárdala como nueva.");
});

test("dos toques seguidos en «Guardar» guardan una vez", async () => {
  const c = await chat({ alPedir: (p) => (p.metodo === "POST" ? { status: 201, body: ENVIO } : undefined) });
  const { guardar } = c.ver();
  const borrador = { nombre: ENVIO.nombre, texto: ENVIO.texto };
  assert.deepEqual(await Promise.all([guardar(borrador, null), guardar(borrador, null)]), [true, false]);
  assert.equal(c.pedidas.length, 1);
  assert.equal(c.ver().error, "");
});

test("borrar la quita solo cuando la base dice que si", async () => {
  const contesta = [{ status: 500, body: { code: "XX000", message: "x", details: null, hint: null } }, { status: 200, body: [] }];
  const c = await chat({ alPedir: (p) => (p.metodo === "DELETE" ? contesta.shift() : undefined) });
  c.ver().abrir();
  await c.reposo();
  assert.equal(await c.ver().borrar("1"), false);
  assert.equal(c.ver().lista?.length, 2);
  assert.equal(await c.ver().borrar("1"), true);
  assert.deepEqual(c.ver().lista?.map((r) => r.id), ["2"]);
});

test("si fallan, no se vuelven a pedir con cada letra: solo al empezar otra busqueda", async () => {
  const c = await chat({ alPedir: () => ({ status: 500, body: { code: "XX000", message: "x", details: null, hint: null } }) });
  for (const texto of ["/", "/h", "/ho", "/hor"]) {
    c.ver().alEscribir(texto);
    await c.reposo();
  }
  assert.equal(c.pedidas.length, 1);
  assert.equal(c.reportes.length, 1);
  c.ver().alEscribir("");
  c.ver().alEscribir("/");
  await c.reposo();
  assert.equal(c.pedidas.length, 2);
});

test("si no cargan, la hoja lo dice y deja reintentar", async () => {
  let falla = true;
  const c = await chat({ alPedir: () => (falla ? { status: 500, body: { code: "XX000", message: "x", details: null, hint: null } } : undefined) });
  c.ver().abrir();
  await c.reposo();
  assert.equal(c.ver().lista, null);
  assert.equal(c.ver().error, "No pudimos cargar tus respuestas. Inténtalo de nuevo.");
  falla = false;
  await c.ver().cargar();
  assert.equal(c.ver().lista?.length, 2);
  assert.equal(c.ver().error, "");
});

test("la hoja pone la que se toca, y al llegar a 20 no deja agregar", async () => {
  const pantallas = await cargarReal<Record<string, (p: unknown) => unknown>>("app/(marketplace)/chat/[id]/respuestas-rapidas.tsx", {
    stubs: {
      react: { ...pintorDeCliente().react, useId: () => "x" },
      "@/components/product/bottom-sheet": { BottomSheet: "BottomSheet" },
      "@/components/ui/button": { Button: "boton" },
      "@/components/ui/boton-de-confirmar": { BotonDeConfirmar: "confirmar" },
    },
  });
  const puestas: string[] = [];
  const respuestas = (cuantas: number) => ({
    lista: Array.from({ length: cuantas }, (_, i) => ({ id: `${i}`, nombre: `R${i}`, texto: "x" })),
    error: "", cargando: false, abierta: true, limpiarError: () => {}, insertar: (r: { nombre: string }) => puestas.push(r.nombre),
  });
  const agregar = (cuantas: number) => {
    const arbol = pantallas.HojaDeRespuestas!({ respuestas: respuestas(cuantas) });
    return { arbol, boton: buscarElementos(arbol, "boton").find((b) => textoDe(b).includes("Nueva respuesta")) };
  };
  assert.equal(agregar(19).boton?.props?.disabled, false);
  const llena = agregar(20);
  assert.equal(llena.boton?.props?.disabled, true);
  assert.match(textoDe(llena.arbol), /Llegaste a 20/);

  const lista = pantallas.SugerenciasDeRespuestas!({ respuestas: { ...respuestas(0), sugeridas: [HORARIO], indice: 0 }, id: "s" });
  const [opcion] = buscarElementos(lista, "li");
  assert.equal(opcion?.props?.["aria-selected"], true);
  (opcion?.props?.onClick as () => void)();
  assert.deepEqual(puestas, ["Horario"]);
});
