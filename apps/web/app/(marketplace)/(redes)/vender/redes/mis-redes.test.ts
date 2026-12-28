/**
 * «Mis redes» en la mano de quien vende: qué pasa al tocar cada botón, qué se lee
 * mientras contesta y dónde sale lo que falló. Las acciones son dobles: la pantalla
 * las recibe como propiedades.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../../lib/pruebas/pintar-cliente";
import type { AccionesDeRedes, ConexionDeRed, FormaDeSoltar, RespuestaDeRed } from "../../../../../lib/redes/estados-de-conexion";

const SIN_CONECTAR: ConexionDeRed = { red: "instagram", estado: "no_conectado", cuenta: null, permisos: [] };
const CONECTADA: ConexionDeRed = { red: "instagram", estado: "conectado", cuenta: "@panaderia.ejemplo", permisos: ["ver_cuenta", "mensajes"], seBorra: true, paraQuitar: "primera" };
/** La que conectó después de quitar esa. */
const OTRA: ConexionDeRed = { ...CONECTADA, cuenta: "@cafe.ejemplo", paraQuitar: "segunda" };
const CANCELO = "No se conectó nada. Puedes intentarlo cuando quieras.";

const turno = () => new Promise((listo) => setImmediate(listo));

/** Una acción que contesta cuando la prueba quiere. */
function enEspera() {
  const llamadas: string[] = [];
  let contestar: (respuesta: RespuestaDeRed) => void = () => {};
  return {
    llamadas,
    accion: (...que: unknown[]) => {
      llamadas.push(que.join(" "));
      return new Promise<RespuestaDeRed>((listo) => { contestar = listo; });
    },
    contestar: async (respuesta: RespuestaDeRed) => {
      contestar(respuesta);
      await turno();
    },
  };
}

async function pintarFila(conexion: ConexionDeRed, acciones: Partial<AccionesDeRedes> = {}, sePuedeConectar = true) {
  const pintor = pintorDeCliente();
  const PreguntaDesconectar = () => null;
  const { FilaDeRed, AvisoDeRed } = await cargarReal<typeof import("./fila-de-red")>("app/(marketplace)/(redes)/vender/redes/fila-de-red.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "opciones" },
      "./pregunta-desconectar": { PreguntaDesconectar },
    },
  });
  const sobra = (nombre: string) => async () => assert.fail(`no tocaba ${nombre}`);
  let props = {
    conexion, sePuedeConectar,
    acciones: { conectar: sobra("conectar"), comprobar: sobra("comprobar"), desconectar: sobra("desconectar"), quitar: sobra("quitar"), ...acciones },
  };
  const fila = pintor.montar(() => FilaDeRed(props), null);
  return {
    ...fila,
    /** La página se vuelve a pintar con lo que dice el servidor. */
    llega: (nueva: ConexionDeRed) => {
      props = { ...props, conexion: nueva };
      fila.arbol();
    },
    texto: () => textoDe(fila.arbol()),
    avisos: () => buscarElementos(fila.arbol(), AvisoDeRed)
      .flatMap(({ props }) => buscarPorProp(AvisoDeRed(props as { texto: string }), "role", "alert"))
      .map((aviso) => textoDe(aviso.children)),
    /** El botón tal como está pintado ahora: tocarlo dos veces es tocar dos veces lo mismo. */
    boton: (nombre: string) => {
      const encontrado = buscarElementos(fila.arbol(), "button").find((boton) => textoDe(boton) === nombre);
      assert.ok(encontrado, `no sale «${nombre}»: ${fila.botones().join(", ")}`);
      return encontrado.props as { onClick: () => void; "aria-disabled"?: boolean };
    },
    pregunta: (como: FormaDeSoltar = "desconectar") => {
      const dialogo = buscarElementos(fila.arbol(), PreguntaDesconectar).find(({ props }) => props?.como === como);
      return dialogo?.props as undefined | {
        red: string; cuenta: string | null; abierta: boolean; soltando: boolean; sePuedeConectar: boolean; seBorra?: boolean;
        onCerrar: () => void; onConfirmar: () => void;
      };
    },
  };
}

test("dos toques seguidos en Conectar cuentan uno; con la respuesta se puede volver a tocar", async () => {
  const { llamadas, accion, contestar } = enEspera();
  const fila = await pintarFila(SIN_CONECTAR, { conectar: accion });
  const conectar = fila.boton("Conectar Instagram");
  conectar.onClick();
  conectar.onClick();
  assert.deepEqual(llamadas, ["instagram"]);

  // Mientras contesta se ve, y otro toque en el botón ya repintado tampoco cuenta.
  const ocupado = fila.boton("Conectando… Instagram");
  assert.equal(ocupado["aria-disabled"], true);
  ocupado.onClick();
  assert.deepEqual(llamadas, ["instagram"]);

  await contestar({ error: "Meta no contestó. No se conectó nada." });
  assert.equal(fila.boton("Conectar Instagram")["aria-disabled"], false);
  fila.boton("Conectar Instagram").onClick();
  assert.deepEqual(llamadas, ["instagram", "instagram"]);
});

test("lo que falló se lee debajo de esa red, y se quita al volver a intentar", async () => {
  const { accion, contestar } = enEspera();
  const fila = await pintarFila(SIN_CONECTAR, { conectar: accion });
  assert.deepEqual(fila.avisos(), []);
  fila.boton("Conectar Instagram").onClick();
  await contestar({ error: "Meta no contestó. No se conectó nada." });
  assert.deepEqual(fila.avisos(), ["Meta no contestó. No se conectó nada."]);

  fila.boton("Conectar Instagram").onClick();
  assert.deepEqual(fila.avisos(), []);
  await contestar({ conexion: CONECTADA });
  assert.deepEqual(fila.avisos(), []);
  assert.match(fila.texto(), /@panaderia\.ejemplo/);
  assert.match(fila.texto(), /Instagram: Conectado/);
});

test("si la petición se corta, lo dice en español y el botón vuelve", async () => {
  const fila = await pintarFila(SIN_CONECTAR, { conectar: () => Promise.reject(new TypeError("Failed to fetch")) });
  await fila.tocar("Conectar Instagram");
  assert.deepEqual(fila.avisos(), ["No pudimos conectar Instagram. Revisa tu internet e inténtalo de nuevo."]);
  assert.equal(fila.boton("Conectar Instagram")["aria-disabled"], false);
});

test("si se abrió la página de la red, la fila se queda como estaba y se puede volver a tocar", async () => {
  const fila = await pintarFila({ ...SIN_CONECTAR, aviso: CANCELO }, { conectar: async () => ({ abierta: true }) });
  await fila.tocar("Conectar Instagram");
  assert.deepEqual(fila.avisos(), [], "el aviso del intento anterior se quita");
  assert.match(fila.texto(), /Instagram: No conectado/);
  assert.equal(fila.boton("Conectar Instagram")["aria-disabled"], false);
});

test("en Opciones están los permisos, Comprobar de nuevo, Desconectar y Quitar y borrar", async () => {
  const fila = await pintarFila(CONECTADA);
  assert.deepEqual(fila.botones(), ["Opciones de Instagram"]);
  assert.doesNotMatch(fila.texto(), /Permisos/);

  await fila.tocar("Opciones de Instagram");
  assert.deepEqual(fila.botones(), ["Opciones de Instagram", "Comprobar de nuevo Instagram", "Desconectar Instagram", "Quitar y borrar Instagram"]);
  assert.match(fila.texto(), /Permisos que diste/);
  assert.match(fila.texto(), /Leer y contestar tus mensajes/);
  assert.doesNotMatch(fila.texto(), /\(falta\)/);

  await fila.tocar("Opciones de Instagram");
  assert.deepEqual(fila.botones(), ["Opciones de Instagram"]);
});

test("la que su tienda no puede quitar, por ser del equipo o por la base de antes, solo se desconecta", async () => {
  const { seBorra: _, paraQuitar: __, ...sinQuitar } = CONECTADA;
  const fila = await pintarFila(sinQuitar);
  await fila.tocar("Opciones de Instagram");
  assert.deepEqual(fila.botones(), ["Opciones de Instagram", "Comprobar de nuevo Instagram", "Desconectar Instagram"]);
  // Y la pregunta no dice que después se borra.
  assert.equal(fila.pregunta()?.seBorra, undefined);
  fila.llega({ ...sinQuitar, estado: "desconectado", permisos: [] });
  assert.deepEqual(fila.botones(), ["Volver a conectar Instagram"]);
  fila.llega(CONECTADA);
  assert.equal(fila.pregunta()?.seBorra, true);
});

test("si ya se ofrece Comprobar de nuevo, Opciones no lo repite; el permiso que falta se dice", async () => {
  const apagados = await pintarFila({ ...CONECTADA, estado: "mensajes_apagados" });
  await apagados.tocar("Opciones de Instagram");
  assert.deepEqual(apagados.botones(), ["Comprobar de nuevo Instagram", "Opciones de Instagram", "Desconectar Instagram", "Quitar y borrar Instagram"]);

  const incompleta = await pintarFila({ ...CONECTADA, estado: "falta_permiso", permisos: ["ver_cuenta"] });
  await incompleta.tocar("Opciones de Instagram");
  assert.match(incompleta.texto(), /Leer y contestar tus mensajes \(falta\)/);
});

test("un WhatsApp que Meta ya no tiene conectado lo dice y ofrece volver a conectar; también se puede comprobar, por si volvió solo", async () => {
  const { llamadas, accion } = enEspera();
  const fila = await pintarFila({ ...CONECTADA, red: "whatsapp", estado: "sin_meta", cuenta: "+52 222 555 0101" }, { conectar: accion });
  assert.match(fila.texto(), /WhatsApp: Ya no está conectado con Meta/);
  assert.match(fila.texto(), /no recibes ni contestas WhatsApp en VICINO/);
  await fila.tocar("Opciones de WhatsApp");
  assert.deepEqual(fila.botones(), [
    "Volver a conectar WhatsApp", "Opciones de WhatsApp", "Comprobar de nuevo WhatsApp", "Desconectar WhatsApp", "Quitar y borrar WhatsApp",
  ]);
  fila.boton("Volver a conectar WhatsApp").onClick();
  assert.deepEqual(llamadas, ["whatsapp"]);
});

test("conectando ya hay una cuenta enlazada: se puede desconectar sin esperar la confirmación", async () => {
  const fila = await pintarFila({ ...CONECTADA, estado: "conectando" });
  assert.deepEqual(fila.botones(), ["Reintentar con Instagram", "Opciones de Instagram"]);
  await fila.tocar("Opciones de Instagram");
  // Reintentar ya es comprobar de nuevo: no sale dos veces.
  assert.deepEqual(fila.botones(), ["Reintentar con Instagram", "Opciones de Instagram", "Desconectar Instagram", "Quitar y borrar Instagram"]);
  await fila.tocar("Desconectar Instagram");
  assert.equal(fila.pregunta()?.abierta, true);
});

test("Desconectar pregunta antes, y solo desconecta quien confirma", async () => {
  const { llamadas, accion, contestar } = enEspera();
  const fila = await pintarFila(CONECTADA, { desconectar: accion });
  await fila.tocar("Opciones de Instagram");
  assert.equal(fila.pregunta()?.abierta, false);

  await fila.tocar("Desconectar Instagram");
  assert.equal(fila.pregunta()?.abierta, true);
  assert.equal(fila.pregunta()?.red, "instagram");
  fila.pregunta()?.onCerrar();
  assert.equal(fila.pregunta()?.abierta, false);
  assert.deepEqual(llamadas, []);

  await fila.tocar("Desconectar Instagram");
  const pregunta = fila.pregunta()!;
  pregunta.onConfirmar();
  pregunta.onConfirmar();
  assert.deepEqual(llamadas, ["instagram"]);
  await contestar({ conexion: { ...CONECTADA, estado: "desconectado", permisos: [], siguenHasta: "23 de enero de 2027" } });
  assert.match(fila.texto(), /Instagram: Desconectado/);
  assert.match(fila.texto(), /siguen en Mensajes, a lo más hasta el 23 de enero de 2027\./);
  assert.deepEqual(fila.botones(), ["Volver a conectar Instagram", "Quitar y borrar Instagram"]);
});

test("Quitar y borrar hace su propia pregunta, y solo quita quien confirma; ya desconectada, también", async () => {
  const casos: Array<[ConexionDeRed, string[]]> = [
    [CONECTADA, ["Opciones de Instagram"]],
    [{ ...CONECTADA, estado: "desconectado", permisos: [] }, []],
  ];
  for (const [conexion, antes] of casos) {
    const { llamadas, accion, contestar } = enEspera();
    const fila = await pintarFila(conexion, { quitar: accion });
    for (const boton of antes) await fila.tocar(boton);
    await fila.tocar("Quitar y borrar Instagram");
    assert.deepEqual([fila.pregunta("quitar")?.abierta, fila.pregunta("desconectar")?.abierta], [true, false]);
    assert.equal(fila.pregunta("quitar")?.cuenta, "@panaderia.ejemplo");
    fila.pregunta("quitar")?.onCerrar();
    assert.equal(fila.pregunta("quitar")?.abierta, false);
    assert.deepEqual(llamadas, []);

    await fila.tocar("Quitar y borrar Instagram");
    fila.pregunta("quitar")?.onConfirmar();
    assert.deepEqual(llamadas, ["instagram primera"], "dice cuál: la que se ve");
    assert.deepEqual([fila.pregunta("quitar")?.soltando, fila.pregunta("desconectar")?.soltando], [true, false]);
    assert.match(fila.texto(), /Quitando… Instagram/);
    await contestar({ conexion: SIN_CONECTAR });
    assert.equal(fila.pregunta("quitar")?.abierta, false);
    assert.match(fila.texto(), /Instagram: No conectado/);
    assert.doesNotMatch(fila.texto(), /@panaderia\.ejemplo/);
    assert.deepEqual(fila.botones(), ["Conectar Instagram"]);
  }
});

test("si la cuenta cambia con la pregunta abierta, se cierra: por la de ahora se pregunta otra vez", async () => {
  const { llamadas, accion } = enEspera();
  const fila = await pintarFila(CONECTADA, { quitar: accion });
  await fila.tocar("Opciones de Instagram");
  await fila.tocar("Quitar y borrar Instagram");
  fila.llega({ ...CONECTADA });
  assert.equal(fila.pregunta("quitar")?.abierta, true, "es la misma");
  fila.llega(OTRA);
  assert.equal(fila.pregunta("quitar")?.abierta, false);
  await fila.tocar("Quitar y borrar Instagram");
  assert.equal(fila.pregunta("quitar")?.cuenta, "@cafe.ejemplo");
  fila.pregunta("quitar")?.onConfirmar();
  assert.deepEqual(llamadas, ["instagram segunda"]);
});

test("si al quitarla ya tenía otra, se ve la de ahora y por qué no se quitó nada", async () => {
  const aviso = "No quitamos nada: Instagram se volvió a conectar.";
  const fila = await pintarFila(CONECTADA, { quitar: async () => ({ conexion: { ...OTRA, aviso } }) });
  await fila.tocar("Opciones de Instagram");
  await fila.tocar("Quitar y borrar Instagram");
  fila.pregunta("quitar")?.onConfirmar();
  await turno();
  // La página también se vuelve a leer, y eso no se lleva el aviso.
  fila.llega(OTRA);
  assert.deepEqual([fila.pregunta("quitar")?.abierta, fila.avisos()], [false, [aviso]]);
  assert.match(fila.texto(), /@cafe\.ejemplo/);
});

test("si no se pudo quitar, el motivo queda en la fila y la cuenta sigue ahí", async () => {
  const fila = await pintarFila(CONECTADA, { quitar: async () => ({ error: "No sabemos si Instagram se quitó." }) });
  await fila.tocar("Opciones de Instagram");
  await fila.tocar("Quitar y borrar Instagram");
  fila.pregunta("quitar")?.onConfirmar();
  await turno();
  assert.equal(fila.pregunta("quitar")?.abierta, false);
  assert.deepEqual(fila.avisos(), ["No sabemos si Instagram se quitó."]);
  assert.match(fila.texto(), /Instagram: Conectado/);
});

test("si ya no se puede conectar, lo suyo se ve, se comprueba y se suelta, y al soltarlo no se ofrece volver", async () => {
  const fila = await pintarFila(CONECTADA, {
    comprobar: async () => ({ conexion: { ...CONECTADA, estado: "reconectar", permisos: [] } }),
    desconectar: async () => ({ conexion: { ...CONECTADA, estado: "desconectado", permisos: [] } }),
  }, false);
  const escribir = () => buscarPorProp(fila.arbol(), "href", "/centro-de-ayuda").map(({ children }) => textoDe(children));
  await fila.tocar("Opciones de Instagram");
  assert.deepEqual(fila.botones(), ["Opciones de Instagram", "Comprobar de nuevo Instagram", "Desconectar Instagram", "Quitar y borrar Instagram"]);
  await fila.tocar("Comprobar de nuevo Instagram");
  assert.deepEqual([fila.botones().filter((boton) => /onectar/.test(boton)), escribir()], [["Desconectar Instagram"], ["Escríbenos sobre Instagram"]]);

  await fila.tocar("Desconectar Instagram");
  assert.deepEqual([fila.pregunta()?.sePuedeConectar, fila.pregunta("quitar")?.sePuedeConectar], [false, false], "las dos preguntas también lo dicen");
  fila.pregunta()?.onConfirmar();
  await turno();
  assert.match(fila.texto(), /Instagram: Desconectado/);
  assert.deepEqual([fila.botones(), escribir()], [["Quitar y borrar Instagram"], ["Escríbenos sobre Instagram"]]);
});

test("si no se pudo desconectar, se cierra la pregunta y el motivo queda en la fila", async () => {
  const fila = await pintarFila(CONECTADA, { desconectar: async () => ({ error: "Meta no contestó. Instagram sigue conectado." }) });
  await fila.tocar("Opciones de Instagram");
  await fila.tocar("Desconectar Instagram");
  fila.pregunta()?.onConfirmar();
  await turno();
  assert.equal(fila.pregunta()?.abierta, false);
  assert.deepEqual(fila.avisos(), ["Meta no contestó. Instagram sigue conectado."]);
  assert.match(fila.texto(), /Instagram: Conectado/);
});

test("comprobar y seguir igual también se dice: sin eso parece que el botón no hizo nada", async () => {
  const apagados: ConexionDeRed = { ...CONECTADA, estado: "mensajes_apagados" };
  const respuestas: ConexionDeRed[] = [apagados, CONECTADA];
  const fila = await pintarFila(apagados, { comprobar: async () => ({ conexion: respuestas.shift()! }) });
  assert.doesNotMatch(fila.texto(), /sigue igual/);
  await fila.tocar("Comprobar de nuevo Instagram");
  assert.match(fila.texto(), /sigue igual/);
  await fila.tocar("Comprobar de nuevo Instagram");
  assert.doesNotMatch(fila.texto(), /sigue igual/);
  assert.match(fila.texto(), /Instagram: Conectado/);
});

test("al volver a conectar, Opciones se cierra: lo que decía ya no es", async () => {
  const fila = await pintarFila(
    { ...CONECTADA, estado: "falta_permiso", permisos: ["ver_cuenta"] },
    { conectar: async () => ({ conexion: CONECTADA }) },
  );
  await fila.tocar("Opciones de Instagram");
  await fila.tocar("Volver a conectar Instagram");
  assert.deepEqual(fila.botones(), ["Opciones de Instagram"]);
});

test("lo que manda el servidor gana a lo que la fila ya sabía, y se lleva el error si cambió el estado", async () => {
  const fila = await pintarFila(SIN_CONECTAR, { conectar: async () => ({ error: "Meta no contestó. No se conectó nada." }) });
  await fila.tocar("Conectar Instagram");
  fila.llega({ ...SIN_CONECTAR });
  assert.deepEqual(fila.avisos(), ["Meta no contestó. No se conectó nada."], "sigue sin conectar: el motivo se queda");

  fila.llega(CONECTADA);
  assert.deepEqual(fila.avisos(), []);
  assert.match(fila.texto(), /Instagram: Conectado/);
});

test("al volver de la red la página es nueva: lo que pasó allá se lee debajo de esa red hasta volver a intentar", async () => {
  const { accion, contestar } = enEspera();
  const fila = await pintarFila({ ...SIN_CONECTAR, aviso: CANCELO }, { conectar: accion });
  assert.deepEqual(fila.avisos(), [CANCELO]);
  assert.match(fila.texto(), /Instagram: No conectado/);

  fila.boton("Conectar Instagram").onClick();
  assert.deepEqual(fila.avisos(), []);
  await contestar({ conexion: CONECTADA });
  assert.deepEqual(fila.avisos(), []);
});

test("si la página no se fue, el aviso llega con los datos nuevos: gana al anterior y sale también cuando se repite", async () => {
  const fila = await pintarFila(SIN_CONECTAR, { conectar: async () => ({ error: "Meta no contestó. No se conectó nada." }) });
  await fila.tocar("Conectar Instagram");
  fila.llega({ ...SIN_CONECTAR, aviso: CANCELO });
  assert.deepEqual(fila.avisos(), [CANCELO]);

  await fila.tocar("Conectar Instagram");
  fila.llega({ ...SIN_CONECTAR, aviso: CANCELO });
  assert.deepEqual(fila.avisos(), [CANCELO]);

  fila.llega({ ...CONECTADA, aviso: "Falta el permiso para leer y contestar mensajes." });
  assert.deepEqual(fila.avisos(), ["Falta el permiso para leer y contestar mensajes."], "también si cambió el estado");
  fila.llega({ ...CONECTADA, estado: "desconectado" });
  assert.deepEqual(fila.avisos(), []);
});

test("el aviso tampoco se pierde si viene en lo que contesta la acción, ni si llegó mientras contestaba", async () => {
  const { accion, contestar } = enEspera();
  const fila = await pintarFila(SIN_CONECTAR, { conectar: accion });
  fila.boton("Conectar Instagram").onClick();
  await contestar({ conexion: { ...SIN_CONECTAR, aviso: CANCELO } });
  assert.deepEqual(fila.avisos(), [CANCELO]);

  fila.boton("Conectar Instagram").onClick();
  assert.deepEqual(fila.avisos(), []);
  fila.llega({ ...SIN_CONECTAR, aviso: CANCELO });
  await contestar({ conexion: SIN_CONECTAR });
  assert.deepEqual(fila.avisos(), [CANCELO]);
});

test("en pausa no se ofrece conectar ni quitar: Escríbenos lleva a la ayuda, y todavía se puede desconectar", async () => {
  const { paraQuitar: _, ...enPausa } = CONECTADA;
  const fila = await pintarFila({ ...enPausa, estado: "en_pausa" });
  const [ayuda] = buscarPorProp(fila.arbol(), "href", "/centro-de-ayuda");
  assert.equal(textoDe(ayuda?.children), "Escríbenos sobre Instagram");
  await fila.tocar("Opciones de Instagram");
  assert.deepEqual(fila.botones(), ["Opciones de Instagram", "Comprobar de nuevo Instagram", "Desconectar Instagram"]);
});

test("en pausa y ya desconectada tampoco se ofrece quitarla: la base le diría que no. Si ya se vació, lo dice", async () => {
  const { paraQuitar: _, ...enPausa } = CONECTADA;
  const fila = await pintarFila({ ...enPausa, estado: "desconectado", permisos: [], siguenHasta: null });
  assert.deepEqual(fila.botones(), ["Volver a conectar Instagram"]);
  assert.match(fila.texto(), /Tus conversaciones ya se borraron\./);
});
