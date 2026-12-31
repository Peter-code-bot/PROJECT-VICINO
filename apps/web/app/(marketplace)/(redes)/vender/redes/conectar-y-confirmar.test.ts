/**
 * Conectar una red desde «Mis redes»: salir a dar el permiso y, de vuelta, confirmar qué
 * cuenta se conecta a qué tienda. Las acciones del servidor, el navegador del teléfono y
 * la barra de direcciones son dobles.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../../lib/pruebas/pintar-cliente";
import { SIN_CONEXIONES, type AccionesDeRedes, type ConexionDeRed, type RedConectable } from "../../../../../lib/redes/estados-de-conexion";
import type { ConexionPorConfirmar } from "../../../../../lib/redes/viaje";

const CARPETA = "app/(marketplace)/(redes)/vender/redes";
const COMPROBANTE = "comprobante-de-prueba";
const TIENDA = "Panadería Ana";
const NOMBRE_DE_ANA = "@panaderia.ana";
const UNA: ConexionPorConfirmar = { red: "instagram", cuentas: [{ id: "17840000000004321", nombre: NOMBRE_DE_ANA }] };
const CONECTANDO: ConexionDeRed = { red: "instagram", estado: "conectando", cuenta: NOMBRE_DE_ANA, permisos: ["ver_cuenta", "mensajes"] };

/** El aviso y las clases de los botones, que esta pantalla comparte con la fila. */
const AvisoDeRed = () => null;
const BotonActualizar = () => null;
const DE_LA_FILA = { AvisoDeRed, BOTON: "", LLENO: "", DE_CONTORNO: "", GIRANDO: "" };

const turno = () => new Promise<void>((seguir) => setImmediate(seguir));
const sinTocar = (nombre: string) => async (): Promise<never> => assert.fail(`no tocaba ${nombre}`);

interface Efecto { deps: readonly unknown[]; limpiar: unknown }
type ConRef = { props?: { ref?: { current: unknown }; children?: unknown } };

/** El pintor de siempre, que además corre los efectos y pone un elemento en cada ref. */
function pintorConEfectos() {
  const pintor = pintorDeCliente();
  const { useRef } = pintor.react as { useRef: (inicial: null) => { current: Efecto | null } };
  let pendientes: Array<() => void> = [];
  const focos: string[] = [];
  const ponerElementos = (nodo: unknown): void => {
    if (Array.isArray(nodo)) return nodo.forEach(ponerElementos);
    if (typeof nodo !== "object" || nodo === null) return;
    const { props } = nodo as ConRef;
    if (props?.ref) props.ref.current = { focus: () => { focos.push(textoDe(nodo)); } };
    ponerElementos(props?.children);
  };
  const react = {
    ...pintor.react,
    useId: () => "id",
    useEffect: (efecto: () => unknown, deps: readonly unknown[]) => {
      const puesto = useRef(null);
      if (puesto.current && deps.every((dep, i) => Object.is(dep, puesto.current!.deps[i]))) return;
      const anterior = puesto.current;
      const nuevo: Efecto = { deps, limpiar: null };
      puesto.current = nuevo;
      pendientes = [...pendientes, () => {
        if (typeof anterior?.limpiar === "function") anterior.limpiar();
        nuevo.limpiar = efecto();
      }];
    },
  };
  return {
    react,
    /** Lo que recibió el foco, por su texto. */
    focos,
    montar<P>(componente: (props: P) => unknown, props: () => P) {
      const pintado = pintor.montar<null>(() => componente(props()), null);
      const asentar = async () => {
        for (let i = 0; i < 10; i++) {
          // Como React: lo que cambia mientras se pinta se pinta otra vez, antes de los efectos.
          pintado.arbol();
          ponerElementos(pintado.arbol());
          const tocan = pendientes;
          pendientes = [];
          for (const efecto of tocan) efecto();
          await turno();
          if (tocan.length === 0) return;
        }
        assert.fail("los efectos no dejan de correr");
      };
      return {
        ...pintado, asentar,
        texto: () => textoDe(pintado.arbol()).replace(/\s+/g, " ").trim(),
        avisos: () => buscarElementos(pintado.arbol(), AvisoDeRed).map((aviso) => aviso.props?.texto),
        async tocar(nombre: string) {
          await pintado.tocar(nombre);
          await asentar();
        },
      };
    },
  };
}

type Acciones = typeof import("./actions");

async function preguntar(vista: ConexionPorConfirmar, confirmarConexion: Acciones["confirmarConexion"] = sinTocar("confirmar")) {
  const pintor = pintorConEfectos();
  const { PreguntaConectar } = await cargarReal<typeof import("./pregunta-conectar")>(`${CARPETA}/pregunta-conectar.tsx`, {
    stubs: {
      react: pintor.react, "./actions": { confirmarConexion }, "./fila-de-red": DE_LA_FILA,
      "@/components/shared/boton-actualizar": { BotonActualizar },
    },
  });
  const confirmadas: ConexionDeRed[] = [];
  const pregunta = pintor.montar(PreguntaConectar, () => ({
    comprobante: COMPROBANTE, vista, tienda: TIENDA, alConfirmar: (conexion: ConexionDeRed) => { confirmadas.push(conexion); },
  }));
  await pregunta.asentar();
  return {
    ...pregunta, confirmadas, focos: pintor.focos,
    /** Lo que se le pasa al botón «Actualizar». */
    actualizar: () => buscarElementos(pregunta.arbol(), BotonActualizar).map((boton) => boton.props?.mensaje),
    opciones: () => buscarElementos(pregunta.arbol(), "label").map((opcion) => textoDe(opcion).trim()),
    elegir: async (n: number) => {
      const marca = buscarPorProp(pregunta.arbol(), "type", "radio")[n] as { onChange: () => void };
      marca.onChange();
      await pregunta.asentar();
    },
    elegida: () => buscarPorProp(pregunta.arbol(), "type", "radio").findIndex((marca) => marca.checked === true),
  };
}

test("con una cuenta dice cuál va a qué tienda, y Confirmar la conecta", async () => {
  const pedidas: unknown[] = [];
  const pregunta = await preguntar(UNA, async (...que) => { pedidas.push(que); return { conexion: CONECTANDO }; });
  assert.match(pregunta.texto(), /^Vas a conectar tu cuenta de Instagram @panaderia\.ana a tu tienda Panadería Ana/);
  assert.deepEqual(pregunta.botones(), ["Confirmar", "No conectar"]);
  // Quien no ve la pantalla se entera de que hay algo que contestar.
  assert.equal(pregunta.focos.length, 1);
  assert.match(pregunta.focos[0]!, /^Vas a conectar/);

  await pregunta.tocar("Confirmar");
  assert.deepEqual(pedidas, [[COMPROBANTE, UNA.cuentas[0]!.id]]);
  assert.deepEqual(pregunta.confirmadas, [CONECTANDO]);
});

test("en cada red dice qué se conecta, y sin nombre la distingue por su id", async () => {
  const casos: Array<[RedConectable, string | null, RegExp]> = [
    ["messenger", "Panadería Ana", /Vas a conectar tu página de Facebook Panadería Ana a tu tienda Panadería Ana/],
    ["whatsapp", "+52 222 000 0000", /Vas a conectar tu número de WhatsApp \+52 222 000 0000 a tu tienda/],
    ["whatsapp", null, /Vas a conectar tu número de WhatsApp \(id que termina en 4321\) a tu tienda/],
  ];
  for (const [red, nombre, dice] of casos) {
    const pregunta = await preguntar({ red, cuentas: [{ id: "17840000000004321", nombre }] });
    assert.match(pregunta.texto(), dice);
  }
});

test("con varias se elige una antes de confirmar, y dos que se llaman igual se distinguen", async () => {
  const pedidas: unknown[] = [];
  const pregunta = await preguntar({
    red: "messenger",
    cuentas: [{ id: "1001", nombre: "Panadería Ana" }, { id: "1002", nombre: "Panadería Ana" }, { id: "1003", nombre: "Café Ana" }],
  }, async (...que) => { pedidas.push(que); return { conexion: { ...CONECTANDO, red: "messenger" } }; });
  assert.match(pregunta.texto(), /^¿Qué página de Facebook conectas a tu tienda Panadería Ana\?/);
  assert.deepEqual(pregunta.opciones(), ["Panadería Ana (id que termina en 1001)", "Panadería Ana (id que termina en 1002)", "Café Ana"]);
  assert.equal(pregunta.elegida(), -1, "ninguna viene marcada");

  await pregunta.tocar("Confirmar");
  assert.deepEqual(pedidas, []);
  assert.deepEqual(pregunta.avisos(), ["Elige una para continuar."]);

  await pregunta.elegir(1);
  assert.equal(pregunta.elegida(), 1);
  assert.deepEqual(pregunta.avisos(), []);
  await pregunta.tocar("Confirmar");
  assert.deepEqual(pedidas, [[COMPROBANTE, "1002"]]);
});

test("No conectar no conecta nada, lo dice y quita la pregunta", async () => {
  const pregunta = await preguntar(UNA);
  await pregunta.tocar("No conectar");
  assert.equal(pregunta.texto(), "No se conectó nada. Puedes intentarlo cuando quieras.");
  assert.deepEqual(pregunta.botones(), []);
  // El botón que tenía el foco se fue: pasa a lo que quedó escrito.
  assert.equal(pregunta.focos.at(-1), "No se conectó nada. Puedes intentarlo cuando quieras.");
  assert.deepEqual(pregunta.confirmadas, []);
  assert.deepEqual(pregunta.actualizar(), [], "sin duda no hay nada que volver a mirar");

  // Tampoco hay duda si antes el servidor dijo que no.
  const rechazada = await preguntar(UNA, async () => ({ error: "Ya tienes otra cuenta conectada. Quita esa primero." }));
  await rechazada.tocar("Confirmar");
  await rechazada.tocar("No conectar");
  assert.equal(rechazada.texto(), "No se conectó nada. Puedes intentarlo cuando quieras.");
});

test("con un WhatsApp, No conectar dice también cómo se quita del teléfono: en Meta ya había terminado", async () => {
  const pregunta = await preguntar({ red: "whatsapp", cuentas: [{ id: "17840000000004321", nombre: "+52 222 000 0000" }] });
  await pregunta.tocar("No conectar");
  assert.equal(pregunta.texto(), "No se conectó nada. Puedes intentarlo cuando quieras. " +
    "Para desconectar el número en WhatsApp Business: Ajustes > Cuenta > Plataforma de negocio > Desconectar.");
});

test("si no se pudo dice por qué y se repite; mientras contesta, otro toque no cuenta", async () => {
  const YA_TIENE = "Ya tienes otra cuenta conectada. Quita esa primero.";
  const respuestas = [{ error: YA_TIENE }, { conexion: CONECTANDO }];
  let pedidas = 0;
  let contestar = () => {};
  const pregunta = await preguntar(UNA, () => {
    pedidas += 1;
    return new Promise((listo) => { contestar = () => listo(respuestas.shift()!); });
  });
  const confirmar = buscarElementos(pregunta.arbol(), "button")[0]!.props as { onClick: () => void };
  confirmar.onClick();
  confirmar.onClick();
  assert.equal(pedidas, 1);
  const [ocupado, no] = buscarElementos(pregunta.arbol(), "button").map((boton) => boton.props as { "aria-disabled": boolean; onClick: () => void });
  assert.deepEqual([ocupado!["aria-disabled"], no!["aria-disabled"]], [true, true]);
  no!.onClick();
  assert.deepEqual(pregunta.botones(), ["Confirmando…", "No conectar"], "tampoco se puede descartar a medias");

  contestar();
  await pregunta.asentar();
  assert.deepEqual(pregunta.avisos(), [YA_TIENE]);
  assert.deepEqual(pregunta.confirmadas, []);
  const otraVez = pregunta.tocar("Confirmar");
  assert.deepEqual(pregunta.avisos(), [], "el motivo de antes se quita");
  contestar();
  await otraVez;
  assert.equal(pedidas, 2);
  assert.deepEqual(pregunta.confirmadas, [CONECTANDO]);
});

test("si la respuesta se pierde al confirmar no dice que falló: no se sabe, tampoco al descartarla", async () => {
  const DEL_SERVIDOR = { error: "No sabemos si se conectó. Inténtalo de nuevo en un momento.", enDuda: true } as const;
  const casos: Array<[() => ReturnType<Acciones["confirmarConexion"]>, string]> = [
    [() => Promise.reject(new TypeError("Failed to fetch")), "No sabemos si se conectó. Revisa tu internet y toca Confirmar otra vez."],
    [async () => DEL_SERVIDOR, DEL_SERVIDOR.error],
  ];
  for (const [sePierde, dice] of casos) {
    const respuestas = [sePierde, async () => ({ error: "Esta conexión ya se usó o se venció. Empieza de nuevo." })];
    const pregunta = await preguntar(UNA, () => respuestas.shift()!());
    await pregunta.tocar("Confirmar");
    assert.deepEqual(pregunta.avisos(), [dice]);
    assert.deepEqual(pregunta.botones(), ["Confirmar", "No conectar"]);

    // Ya se había conectado, y por eso ahora dice que no.
    await pregunta.tocar("Confirmar");
    await pregunta.tocar("No conectar");
    assert.equal(pregunta.texto(), "No sabemos si se conectó. Recarga la página para verlo.");
    // En la app no hay barra del navegador: el botón va con el texto que lo pide.
    assert.deepEqual(pregunta.actualizar(), [pregunta.texto()]);
  }
});

async function regresar(verConexion: Acciones["verConexion"]) {
  const pintor = pintorConEfectos();
  const PreguntaConectar = () => null;
  const { ConfirmarConexion } = await cargarReal<typeof import("./confirmar-conexion")>(`${CARPETA}/confirmar-conexion.tsx`, {
    stubs: {
      react: pintor.react, "./actions": { verConexion }, "./fila-de-red": DE_LA_FILA, "./pregunta-conectar": { PreguntaConectar },
    },
  });
  const panel = pintor.montar(ConfirmarConexion, () => ({ comprobante: COMPROBANTE, tienda: TIENDA, alConfirmar: () => {} }));
  return { ...panel, focos: pintor.focos, preguntas: () => buscarElementos(panel.arbol(), PreguntaConectar).map(({ props }) => props) };
}

test("al volver lee lo que se compartió y lo dice mientras; luego pregunta", async () => {
  const leidos: unknown[] = [];
  let contestar: (vista: ConexionPorConfirmar) => void = () => {};
  const panel = await regresar((comprobante) => { leidos.push(comprobante); return new Promise((listo) => { contestar = listo; }); });
  await panel.asentar();
  assert.deepEqual(leidos, [COMPROBANTE]);
  assert.equal(panel.texto(), "Buscando lo que compartiste…");
  assert.deepEqual(panel.preguntas(), []);

  contestar(UNA);
  await panel.asentar();
  assert.equal(panel.texto(), "");
  const [pregunta] = panel.preguntas();
  assert.deepEqual([pregunta?.comprobante, pregunta?.vista, pregunta?.tienda], [COMPROBANTE, UNA, TIENDA]);
});

test("si no se pudo leer se reintenta con el mismo comprobante, y el foco no se pierde", async () => {
  const leidos: unknown[] = [];
  const respuestas = [() => Promise.reject(new TypeError("Failed to fetch")), async () => ({ error: "Espera un momento." }), async () => UNA];
  const panel = await regresar((comprobante) => { leidos.push(comprobante); return respuestas.shift()!(); });
  await panel.asentar();
  assert.deepEqual(panel.avisos(), ["No pudimos leer tu conexión. Revisa tu internet e inténtalo de nuevo."]);
  assert.deepEqual(panel.focos, ["Reintentar"]);

  await panel.tocar("Reintentar");
  assert.deepEqual(panel.avisos(), ["Espera un momento."]);
  assert.deepEqual(panel.focos, ["Reintentar", "Reintentar"]);
  await panel.tocar("Reintentar");
  assert.deepEqual(panel.avisos(), []);
  assert.equal(panel.preguntas().length, 1);
  assert.deepEqual(leidos, [COMPROBANTE, COMPROBANTE, COMPROBANTE]);
});

test("si ese comprobante ya no sirve lo dice, y no ofrece repetir lo que no va a servir", async () => {
  const panel = await regresar(async () => ({ error: "No encontramos esta conexión. Empieza de nuevo.", vencida: true }));
  await panel.asentar();
  assert.deepEqual(panel.avisos(), ["No encontramos esta conexión. Empieza de nuevo."]);
  assert.deepEqual(panel.botones(), []);
});

async function abrirMisRedes({
  empezarConexion = sinTocar("empezar"), comprobarConexion = sinTocar("comprobar"), desconectarConexion = sinTocar("desconectar"), quitarConexion = sinTocar("quitar"),
  irAlViaje = sinTocar("salir"), sePuedeConectar = true, deInicio = SIN_CONEXIONES,
}: Partial<Pick<Acciones, "empezarConexion" | "comprobarConexion" | "desconectarConexion" | "quitarConexion">> & {
  irAlViaje?: (direccion: string) => Promise<void>; sePuedeConectar?: boolean; deInicio?: readonly ConexionDeRed[];
} = {}) {
  const pintor = pintorConEfectos();
  const [FilaDeRed, ConfirmarConexion] = [() => null, () => null];
  let llega: (comprobante: string) => void = () => {};
  let seCierra = () => {};
  let recargas = 0;
  let releidos = 0;
  const { MisRedes } = await cargarReal<typeof import("./mis-redes")>(`${CARPETA}/mis-redes.tsx`, {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => router },
      "./actions": { empezarConexion, comprobarConexion, desconectarConexion, quitarConexion },
      "./fila-de-red": { FilaDeRed },
      "./confirmar-conexion": { ConfirmarConexion },
      "@/lib/redes/comprobante": { escucharComprobantes: (alLlegar: typeof llega) => { llega = alLlegar; return () => {}; } },
      "@/lib/redes/ir-al-viaje": { irAlViaje, alCerrarElNavegador: (avisar: () => void) => { seCierra = avisar; return () => {}; } },
      "@/lib/session-events": { invalidateSessionData: (cual?: string) => { assert.equal(cual, undefined, "la lista y el globo"); releidos += 1; } },
    },
  });
  const router = { refresh: () => { recargas += 1; } };
  let redes = deInicio;
  const pantalla = pintor.montar(MisRedes, () => ({ redes, tienda: TIENDA, sePuedeConectar }));
  await pantalla.asentar();
  const hacer = async (algo: () => void) => { algo(); await pantalla.asentar(); };
  return {
    ...pantalla, focos: pintor.focos,
    filas: () => buscarElementos(pantalla.arbol(), FilaDeRed)
      .map(({ props }) => props as unknown as { conexion: ConexionDeRed; acciones: AccionesDeRedes; sePuedeConectar: boolean }),
    preguntas: () => buscarElementos(pantalla.arbol(), ConfirmarConexion)
      .map(({ key, props }) => ({ key, ...props }) as unknown as { key: string; comprobante: string; tienda: string; alConfirmar: (conexion: ConexionDeRed) => void }),
    llega: (comprobante: string) => hacer(() => llega(comprobante)),
    seCierraElNavegador: () => hacer(() => seCierra()),
    mandaElServidor: (nuevas: readonly ConexionDeRed[]) => hacer(() => { redes = nuevas; }),
    /** Lo que dice esta pantalla sin que se lo pregunten, fuera de sus filas. */
    dice: () => buscarPorProp(pantalla.arbol(), "role", "status").map(({ children }) => textoDe(children)),
    recargas: () => recargas,
    /** Cuántas veces se pidió leer Mensajes otra vez. */
    releidos: () => releidos,
    hacer,
  };
}

test("sale una fila por red, y Desconectar se lo pide al servidor con esa red y nada más", async () => {
  const pedidas: unknown[] = [];
  const SOLTADA: ConexionDeRed = { red: "messenger", estado: "desconectado", cuenta: TIENDA, permisos: [] };
  const filas = (await abrirMisRedes({ desconectarConexion: async (...que) => { pedidas.push(que); return { conexion: SOLTADA }; } })).filas();
  assert.deepEqual(filas.map(({ conexion, sePuedeConectar }) => [conexion.red, sePuedeConectar]), [["instagram", true], ["messenger", true], ["whatsapp", true]]);
  assert.deepEqual(await filas[1]!.acciones.desconectar("messenger"), { conexion: SOLTADA });
  assert.deepEqual(pedidas, [["messenger"]]);
});

test("«Quitar y borrar» se lo pide al servidor con esa red y la cuenta que se ve, y Mensajes se vuelve a leer solo si se quitó", async () => {
  const pedidas: unknown[] = [];
  const respuestas = [{ error: "Espera un momento." }, { conexion: SIN_CONEXIONES[1]! }];
  const pantalla = await abrirMisRedes({ quitarConexion: async (...que) => { pedidas.push(que); return respuestas.shift()!; } });
  const { quitar } = pantalla.filas()[1]!.acciones;
  assert.deepEqual([await quitar("messenger", "la-que-se-ve"), pantalla.releidos()], [{ error: "Espera un momento." }, 0]);
  assert.deepEqual([await quitar("messenger", "la-que-se-ve"), pantalla.releidos()], [{ conexion: SIN_CONEXIONES[1] }, 1]);
  assert.deepEqual(pedidas, [["messenger", "la-que-se-ve"], ["messenger", "la-que-se-ve"]]);
});

test("si ya no se puede conectar, volver con un comprobante no pregunta nada, y cada fila lo sabe", async () => {
  const pantalla = await abrirMisRedes({ sePuedeConectar: false });
  await pantalla.llega("uno");
  assert.deepEqual(pantalla.preguntas(), []);
  assert.deepEqual(pantalla.filas().map(({ sePuedeConectar }) => sePuedeConectar), [false, false, false]);
});

test("si ya no se puede conectar, la que se quita se va de la lista: se dice, y el foco pasa a las que quedan", async () => {
  const [instagram, messenger] = (["instagram", "messenger"] as const).map((red): ConexionDeRed => ({ red, estado: "desconectado", cuenta: TIENDA, permisos: [] }));
  const pantalla = await abrirMisRedes({ sePuedeConectar: false, deInicio: [instagram!, messenger!, SIN_CONEXIONES[2]!] });
  assert.deepEqual([pantalla.dice(), pantalla.focos], [[""], []], "el sitio del aviso está desde antes: si llega ya escrito, no se oye");
  await pantalla.mandaElServidor([instagram!, messenger!]);
  assert.deepEqual([pantalla.dice(), pantalla.focos], [[""], []], "la que nunca se conectó también deja de venir, y nadie la quitó");
  await pantalla.mandaElServidor([{ ...messenger! }]);
  assert.deepEqual([pantalla.dice(), pantalla.focos.length], [["Se quitó Instagram con sus conversaciones."], 1]);
  await pantalla.mandaElServidor([{ ...messenger! }]);
  assert.equal(pantalla.focos.length, 1, "repintar lo mismo no mueve el foco");
});

test("Reintentar y «Comprobar de nuevo» le preguntan al servidor por esa red", async () => {
  const pedidas: unknown[] = [];
  const CONECTADA: ConexionDeRed = { red: "messenger", estado: "conectado", cuenta: TIENDA, permisos: ["ver_cuenta", "mensajes"] };
  const pantalla = await abrirMisRedes({ comprobarConexion: async (red) => { pedidas.push(red); return { conexion: CONECTADA }; } });
  assert.deepEqual(await pantalla.filas()[1]!.acciones.comprobar("messenger"), { conexion: CONECTADA });
  assert.deepEqual(pedidas, ["messenger"]);
});

test("Conectar pide el viaje de esa red y abre su página", async () => {
  const pasos: string[] = [];
  const pantalla = await abrirMisRedes({
    empezarConexion: async (red) => { pasos.push(`empezar ${String(red)}`); return { irA: "https://conectar.vicinomarket.com/conectar/messenger#boleto=x" }; },
    irAlViaje: async (direccion) => { pasos.push(direccion); },
  });
  const { acciones } = pantalla.filas()[1]!;
  assert.deepEqual(await acciones.conectar("messenger"), { abierta: true });
  assert.deepEqual(pasos, ["empezar messenger", "https://conectar.vicinomarket.com/conectar/messenger#boleto=x"]);
});

test("si el servidor dice que no, no se abre nada; y si no se puede abrir, no dice que sí", async () => {
  const error = "Conectar redes todavía no está disponible en tu cuenta.";
  const sinPermiso = await abrirMisRedes({ empezarConexion: async () => ({ error }) });
  assert.deepEqual(await sinPermiso.filas()[0]!.acciones.conectar("instagram"), { error });

  const sinNavegador = await abrirMisRedes({ empezarConexion: async () => ({ irA: "https://x.example" }), irAlViaje: () => Promise.reject(new Error("Unable to display URL")) });
  await assert.rejects(sinNavegador.filas()[0]!.acciones.conectar("instagram"));
});

test("al volver con un comprobante pregunta por esa conexión; con otro empieza de nuevo", async () => {
  const pantalla = await abrirMisRedes();
  assert.deepEqual(pantalla.preguntas(), []);
  await pantalla.llega("uno");
  const [primera] = pantalla.preguntas();
  assert.deepEqual([primera?.comprobante, primera?.tienda], ["uno", TIENDA]);
  await pantalla.llega("dos");
  const [segunda] = pantalla.preguntas();
  assert.equal(segunda?.comprobante, "dos");
  assert.notEqual(segunda?.key, primera?.key, "nada de la anterior se queda en pantalla");
});

test("al confirmar se quita la pregunta y su fila cambia; lo siguiente que mande el servidor gana", async () => {
  const pantalla = await abrirMisRedes();
  await pantalla.llega("uno");
  await pantalla.hacer(() => pantalla.preguntas()[0]!.alConfirmar(CONECTANDO));
  assert.deepEqual(pantalla.preguntas(), []);
  assert.deepEqual(pantalla.filas().map(({ conexion }) => conexion), [CONECTANDO, SIN_CONEXIONES[1], SIN_CONEXIONES[2]]);
  assert.equal(pantalla.focos.length, 1, "el botón que tenía el foco se fue: pasa a la lista");

  const conectada: ConexionDeRed = { ...CONECTANDO, estado: "conectado" };
  await pantalla.mandaElServidor([conectada, SIN_CONEXIONES[1]!, SIN_CONEXIONES[2]!]);
  assert.equal(pantalla.filas()[0]!.conexion, conectada);
});

test("en la app, al cerrarse el navegador del teléfono se vuelve a pedir la página", async () => {
  const pantalla = await abrirMisRedes();
  assert.equal(pantalla.recargas(), 0);
  await pantalla.seCierraElNavegador();
  assert.equal(pantalla.recargas(), 1);
});
