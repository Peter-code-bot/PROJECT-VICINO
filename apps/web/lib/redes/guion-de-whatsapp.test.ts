/**
 * public/conectar/whatsapp.js, corrido junto con viaje.js sobre la página real y un script de
 * Facebook fingido: cuándo se pide, con qué abre la ventana, qué manda, y cómo se explica que
 * no haya llegado un código. Nada de esto pasó por un navegador ni por Meta.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LO_QUE_NO_USAN, abrirPagina, leerGuion, loLeeSafari154, type PaginaFingida } from "../pruebas/pagina-fingida";
import { paginaParaAbrir } from "./paginas-del-viaje";

const GUION = leerGuion("whatsapp.js");
const BOLETO = "b".repeat(43);
const CODIGO = "AQB-un_codigo.de/la+ventana=";
const VENTANA = { app: "100000000000001", version: "v27.0", configuracion: "100000000000002", estado: `0a1b2c3d${"e".repeat(56)}` };
const DATOS = { red: "whatsapp", tienda: "Panadería Ana", usuario: "panaderia-ana", desde: "1 de marzo de 2026", ventana: VENTANA };
const FACEBOOK = "https://www.facebook.com";

type AlVolver = (respuesta: unknown) => void;
type Contesta = (cuerpo: string) => Response | Promise<Response>;

/** Lo que se creó dentro de la página es de otro contexto: se compara por su contenido. */
const plano = (valor: unknown): unknown => JSON.parse(JSON.stringify(valor));

const abrir = ({ contesta = () => Response.json({ clave: "0a1b2c3d" }), boleto = () => Response.json(DATOS) }: { contesta?: Contesta; boleto?: () => Response } = {}): Promise<PaginaFingida> =>
  abrirPagina({
    html: paginaParaAbrir({ red: "whatsapp", vicino: "https://vicinomarket.com" }), guiones: ["whatsapp.js", "viaje.js"],
    direccion: `/conectar/whatsapp#boleto=${BOLETO}`, contesta: (cuerpo, url) => (url === "/api/redes/boleto" ? boleto() : contesta(cuerpo)),
  });

/** El script de Facebook ya cargó: deja su FB y llama a la función que la página le dejó. */
function llegaFacebook(pagina: PaginaFingida) {
  const inicios: unknown[] = [];
  const abiertas: Array<[alVolver: AlVolver, opciones: unknown]> = [];
  pagina.ventana.FB = {
    init: (con: unknown) => { inicios.push(plano(con)); },
    login: (alVolver: AlVolver, opciones: unknown) => { abiertas.push([alVolver, plano(opciones)]); },
  };
  (pagina.ventana.fbAsyncInit as () => void)();
  return { inicios, abiertas, volver: (respuesta: unknown, cual = -1) => abiertas.at(cual)![0](respuesta) };
}

async function conElBoton(opciones: Parameters<typeof abrir>[0] = {}) {
  const pagina = await abrir(opciones);
  return { pagina, facebook: llegaFacebook(pagina) };
}

/** Los avisos de la página que se ven ahora, por su `data-paso` o sus números de error. */
const seLee = (pagina: PaginaFingida): string[] =>
  pagina.todos.filter((e) => !e.hidden && (e.dataset.paso ?? e.dataset.errores) !== undefined).map((e) => e.dataset.paso ?? e.dataset.errores!);
const aviso = (event: string, data: object = {}, type = "WA_EMBEDDED_SIGNUP"): string => JSON.stringify({ type, event, data });
const botones = (pagina: PaginaFingida): string[] => ["seguir", "otra-vez"].filter((id) => !pagina.uno(id).hidden);
const enviados = (pagina: PaginaFingida): unknown[] => pagina.pedidos.slice(1).map(({ url, opciones }) => [url, JSON.parse(String(opciones.body))]);
const EL_ENVIO = ["/api/redes/whatsapp/codigo", { estado: VENTANA.estado, codigo: CODIGO }];
const CON_CODIGO = { authResponse: { code: CODIGO }, status: "unknown" };
const SIN_CODIGO = { authResponse: null, status: "unknown" };

// --- El script de Facebook ---

test("el script de Facebook se pide hasta que el boleto valió y ya no está en la barra", async () => {
  const pagina = await abrir();
  assert.deepEqual([pagina.seVe(), pagina.barra()], [["tienda"], "/conectar/whatsapp"]);
  assert.equal(pagina.puestos.length, 1);
  const { onerror, ...guion } = pagina.puestos[0]!;
  assert.deepEqual([typeof onerror, guion], ["function", { etiqueta: "script", src: "https://connect.facebook.net/en_US/sdk.js", async: true, crossOrigin: "anonymous" }]);
  assert.doesNotMatch(JSON.stringify([pagina.puestos, Object.keys(pagina.ventana)]), new RegExp(`${BOLETO}|boleto`), "ni se lo deja a la mano");

  for (const boleto of [() => Response.json({ error: "x" }, { status: 410 }), () => Response.json({}, { status: 503 }), () => Response.json({ ...DATOS, red: "instagram" })]) {
    assert.deepEqual((await abrir({ boleto })).puestos, [], "sin boleto que valga no se le pide nada a Facebook");
  }
});

test("el botón sale cuando el script está listo, y arranca sin nada que no haga falta", async () => {
  const pagina = await abrir();
  assert.deepEqual([botones(pagina), seLee(pagina)], [[], ["preparando"]]);
  // El cargador deja un FB de relleno antes de estar listo.
  pagina.ventana.FB = { init: () => assert.fail("todavía no está listo") };
  await pagina.asentar();
  assert.deepEqual(botones(pagina), []);
  const { inicios, abiertas } = llegaFacebook(pagina);
  // Que ya se puede se dice en la misma región: quien no ve la pantalla solo oyó que se estaba preparando.
  assert.deepEqual([botones(pagina), seLee(pagina), abiertas], [["seguir"], ["lista"], []]);
  assert.deepEqual(inicios, [{ appId: VENTANA.app, version: "v27.0" }], "ni xfbml, ni cookie, ni estado");
  // El reloj de la carga ya no dice nada.
  await pagina.avanzar(60_000);
  assert.deepEqual([botones(pagina), seLee(pagina)], [["seguir"], ["lista"]]);
  // Nadie tocó nada: el foco se queda en el título, que es desde donde se lee la página.
  assert.equal(pagina.uno("seguir").enfocado, 0);
});

test("si a VICINO le falta configurarlo, lo dice y no se le pide nada a Facebook", async () => {
  const pagina = await abrir({ boleto: () => Response.json({ ...DATOS, ventana: null }) });
  assert.deepEqual([pagina.seVe(), pagina.puestos, botones(pagina), seLee(pagina)], [["tienda"], [], [], []]);
  assert.equal(pagina.uno("sin-meta").hidden, false);
  assert.equal((await abrir()).uno("sin-meta").hidden, true);
});

test("si el script no carga, se dice y se puede reintentar; el que llega tarde también vale", async () => {
  const pagina = await abrir();
  pagina.ventana.FB = { deRelleno: true };
  pagina.puestos[0]!.onerror!();
  assert.deepEqual([botones(pagina), seLee(pagina)], [["otra-vez"], ["sin-script"]]);
  // Lo que se esperó en el primer intento no se le descuenta al segundo.
  await pagina.avanzar(10_000);
  pagina.uno("otra-vez").tocar();
  assert.deepEqual([pagina.puestos.length, botones(pagina), seLee(pagina)], [2, [], ["preparando"]]);
  assert.equal(pagina.ventana.FB, undefined, "el de Facebook no se vuelve a cargar si encuentra uno a medias");

  // El reloj cuenta desde el último intento.
  await pagina.avanzar(5_000);
  assert.deepEqual(seLee(pagina), ["preparando"]);
  await pagina.avanzar(9_999);
  assert.deepEqual(seLee(pagina), ["preparando"]);
  await pagina.avanzar(1);
  assert.deepEqual([botones(pagina), seLee(pagina)], [["otra-vez"], ["sin-script"]]);
  const { inicios } = llegaFacebook(pagina);
  assert.deepEqual([botones(pagina), seLee(pagina), inicios.length], [["seguir"], ["lista"], 1]);
  // Si llega también el otro, no se arranca dos veces.
  (pagina.ventana.fbAsyncInit as () => void)();
  pagina.puestos[0]!.onerror!();
  assert.deepEqual([botones(pagina), seLee(pagina), inicios.length], [["seguir"], ["lista"], 1]);

  // Cargó, pero no arranca: para quien espera es lo mismo.
  const otra = await abrir();
  otra.ventana.FB = { init: () => { throw new Error("no arranca"); } };
  assert.throws(() => (otra.ventana.fbAsyncInit as () => void)(), /no arranca/);
  await otra.avanzar(15_000);
  assert.deepEqual([botones(otra), seLee(otra)], [["otra-vez"], ["sin-script"]]);
});

test("después de «Reintentar», que se esconde con el foco puesto, el foco va al botón que salga", async () => {
  const pagina = await abrir();
  const focos = () => ["seguir", "otra-vez"].map((id) => pagina.uno(id).enfocado);
  pagina.puestos[0]!.onerror!();
  assert.deepEqual(focos(), [0, 0], "la primera vez nadie había tocado nada");
  pagina.uno("otra-vez").tocar();
  pagina.puestos[1]!.onerror!();
  assert.deepEqual([botones(pagina), focos()], [["otra-vez"], [0, 1]], "tampoco cargó: se puede tocar otra vez");
  // El reloj de ese intento ya no cuenta: no le vuelve a quitar el foco de donde esté.
  await pagina.avanzar(15_000);
  assert.deepEqual(focos(), [0, 1]);
  pagina.uno("otra-vez").tocar();
  llegaFacebook(pagina);
  assert.deepEqual([botones(pagina), focos()], [["seguir"], [1, 1]]);
});

// --- El plazo ---

const DIEZ_MINUTOS = 600_000;

/** El servidor dice cuántos segundos le quedan al viaje. Sin eso, como el de antes, se cuentan los 15 minutos desde que abre la página. */
const leQuedan = (segundos: number) => ({ boleto: () => Response.json({ ...DATOS, ventana: { ...VENTANA, segundos } }) });

test("el plazo cuenta lo que le queda al viaje, que empezó antes de abrir la página", async () => {
  // Lo abrió cinco minutos después de pedirlo: le quedan diez, y en la ventana se van hasta cinco.
  for (const [segundos, hasta] of [[600, 300_000], [900, DIEZ_MINUTOS]] as const) {
    const { pagina, facebook } = await conElBoton(leQuedan(segundos));
    await pagina.avanzar(hasta - 1);
    assert.deepEqual([pagina.seVe(), botones(pagina)], [["tienda"], ["seguir"]], String(segundos));
    await pagina.avanzar(1);
    assert.deepEqual(pagina.seVe(), ["vencida"], String(segundos));

    // Y al tocar, si el reloj de la página se atrasó.
    const otra = await conElBoton(leQuedan(segundos));
    otra.pagina.enSegundoPlano(hasta);
    otra.pagina.uno("seguir").tocar();
    assert.deepEqual([otra.pagina.seVe(), otra.facebook.abiertas.length, facebook.abiertas.length], [["vencida"], 0, 0], String(segundos));
  }
});

test("si al llegar ya queda muy poco, lo dice antes de que empiece nada", async () => {
  for (const segundos of [0, 60, 359]) {
    const pagina = await abrir(leQuedan(segundos));
    assert.deepEqual([pagina.seVe(), pagina.puestos, "fbAsyncInit" in pagina.ventana], [["vencida"], [], false], `${segundos}: a Facebook no se le pide nada`);
    assert.ok(pagina.conFoco().includes("vencida h1"), String(segundos));
    assert.deepEqual(pagina.dato("fin"), ["Ya no alcanza el tiempo"], `${segundos}: todavía no se vence`);
    await pagina.avanzar(DIEZ_MINUTOS);
    assert.deepEqual([pagina.seVe(), pagina.puestos], [["vencida"], []], String(segundos));
  }
  // Un minuto para leer y tocar: justo alcanza.
  const pagina = await abrir(leQuedan(360));
  assert.deepEqual([pagina.seVe(), pagina.puestos.length], [["tienda"], 1]);
});

test("a los 10 minutos sin una ventana abierta, en vez del botón sale que se venció", async () => {
  const CASOS: Array<[string, () => Promise<PaginaFingida>]> = [
    ["con el botón", async () => (await conElBoton()).pagina],
    ["sin el script de Facebook", () => abrir()],
    ["después de cancelar", async () => {
      const { pagina, facebook } = await conElBoton();
      pagina.uno("seguir").tocar();
      pagina.avisar(FACEBOOK, aviso("CANCEL"));
      facebook.volver(SIN_CODIGO);
      return pagina;
    }],
  ];
  for (const [caso, preparar] of CASOS) {
    const pagina = await preparar();
    await pagina.avanzar(DIEZ_MINUTOS - 1);
    assert.deepEqual(pagina.seVe(), ["tienda"], caso);
    await pagina.avanzar(1);
    assert.deepEqual(pagina.seVe(), ["vencida"], caso);
    assert.ok(pagina.conFoco().includes("vencida h1"), caso);
    assert.deepEqual(pagina.dato("fin"), [""], `${caso}: lo que ya decía la página`);
  }
  // Aunque la hora del teléfono se haya atrasado.
  const { pagina } = await conElBoton();
  pagina.ventana.Date = { now: () => 0 };
  await pagina.avanzar(DIEZ_MINUTOS);
  assert.deepEqual(pagina.seVe(), ["vencida"]);
});

test("con la ventana abierta no se le quita: si termina, se manda; si la cierra, ya no alcanza para otra", async () => {
  const termina = await conElBoton();
  termina.pagina.uno("seguir").tocar();
  await termina.pagina.avanzar(DIEZ_MINUTOS + 60_000);
  assert.deepEqual([termina.pagina.seVe(), seLee(termina.pagina)], [["tienda"], ["abierta"]]);
  termina.facebook.volver(CON_CODIGO);
  await termina.pagina.asentar();
  assert.deepEqual([enviados(termina.pagina), termina.pagina.destinos], [[EL_ENVIO], ["/conectar/listo?v=0a1b2c3d"]]);

  const cierra = await conElBoton();
  cierra.pagina.uno("seguir").tocar();
  await cierra.pagina.avanzar(DIEZ_MINUTOS);
  cierra.facebook.volver(SIN_CODIGO);
  await cierra.pagina.avanzar(1_500);
  assert.deepEqual(cierra.pagina.seVe(), ["vencida"]);
});

test("si falló con el plazo ya cumplido se queda dicho por qué, y el siguiente toque dice que se venció", async () => {
  const { pagina, facebook } = await conElBoton();
  pagina.uno("seguir").tocar();
  await pagina.avanzar(DIEZ_MINUTOS);
  pagina.avisar(FACEBOOK, aviso("ERROR", { error_code: 4563015 }));
  facebook.volver(SIN_CODIGO);
  await pagina.avanzar(1_500);
  assert.deepEqual([pagina.seVe(), seLee(pagina)], [["tienda"], ["4563015"]]);
  pagina.uno("seguir").tocar();
  assert.deepEqual(pagina.seVe(), ["vencida"]);
});

test("al tocar con el plazo cumplido no se abre otra ventana, aunque el reloj de la página se haya atrasado", async () => {
  const { pagina, facebook } = await conElBoton();
  pagina.enSegundoPlano(DIEZ_MINUTOS);
  assert.deepEqual(pagina.seVe(), ["tienda"], "su reloj todavía no suena");
  pagina.uno("seguir").tocar();
  assert.deepEqual([pagina.seVe(), facebook.abiertas.length], [["vencida"], 0]);

  // El script no cargó y se quedó así: tampoco se pide otra vez.
  const sinScript = await abrir();
  sinScript.puestos[0]!.onerror!();
  sinScript.enSegundoPlano(DIEZ_MINUTOS);
  sinScript.uno("otra-vez").tocar();
  assert.deepEqual([sinScript.seVe(), sinScript.puestos.length], [["vencida"], 1]);

  // Hay una abierta, o Meta nunca dijo que se bloqueó: no se abre la segunda. Si la primera trae el código, vale.
  const otra = await conElBoton();
  otra.pagina.uno("seguir").tocar();
  await otra.pagina.avanzar(DIEZ_MINUTOS);
  otra.pagina.uno("seguir").tocar();
  assert.deepEqual([otra.pagina.seVe(), otra.facebook.abiertas.length], [["vencida"], 1]);
  otra.facebook.volver(CON_CODIGO);
  await otra.pagina.asentar();
  assert.deepEqual([enviados(otra.pagina), otra.pagina.destinos.length], [[EL_ENVIO], 1]);
});

test("con el código en la mano el plazo ya no cuenta: se puede volver a mandar", async () => {
  let intentos = 0;
  const { pagina, facebook } = await conElBoton({ contesta: () => (++intentos === 1 ? Response.json({}, { status: 500 }) : Response.json({ clave: "0a1b2c3d" })) });
  await pagina.avanzar(DIEZ_MINUTOS - 60_000);
  // Abrió dos: cerró una, y terminó en la otra.
  pagina.uno("seguir").tocar();
  pagina.uno("seguir").tocar();
  facebook.volver(SIN_CODIGO, 0);
  facebook.volver(CON_CODIGO);
  await pagina.asentar();
  await pagina.avanzar(120_000);
  assert.deepEqual(pagina.seVe(), ["sin-terminar"]);
  pagina.uno("mandar-otra-vez").tocar();
  await pagina.asentar();
  assert.deepEqual([enviados(pagina), pagina.destinos.length], [[EL_ENVIO, EL_ENVIO], 1]);
});

// --- La ventana y el código ---

test("la ventana se abre dentro del toque, con lo que pide la versión 5", async () => {
  const { pagina, facebook } = await conElBoton();
  pagina.uno("seguir").tocar();
  // Sin esperar nada: fuera del toque, el navegador la bloquea.
  assert.equal(facebook.abiertas.length, 1);
  const [alVolver, opciones] = facebook.abiertas[0]!;
  assert.deepEqual(opciones, {
    config_id: VENTANA.configuracion, response_type: "code", override_default_response_type: true, extras: { setup: {}, version: "v5" },
  });
  assert.equal(Object.prototype.toString.call(alVolver), "[object Function]", "el de Facebook no acepta una función async");
  assert.deepEqual([seLee(pagina), pagina.seVe(), botones(pagina)], [["abierta"], ["tienda"], ["seguir"]]);
});

test("con el código: lo manda una vez, con el estado de su viaje, y sigue en «Listo»", async () => {
  const { pagina, facebook } = await conElBoton();
  pagina.uno("seguir").tocar();
  pagina.avisar(FACEBOOK, aviso("FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", { phone_number_id: "3".repeat(15), waba_id: "4".repeat(15), is_on_biz_app: true }));
  assert.deepEqual(seLee(pagina), ["abierta"], "terminó: falta que llegue el código");
  facebook.volver(CON_CODIGO);
  assert.deepEqual(pagina.seVe(), ["terminando"]);
  assert.ok(pagina.conFoco().includes("terminando h1"));
  // Lo que llegue de más, de la misma ventana o de otra que quedó abierta, ya no cuenta.
  facebook.volver({ authResponse: { code: "otro" } });
  facebook.volver(SIN_CODIGO);
  pagina.avisar(FACEBOOK, aviso("CANCEL", { current_step: "x" }));
  await pagina.avanzar(5_000);
  assert.deepEqual(enviados(pagina), [EL_ENVIO], "solo el estado y el código: ningún id de la ventana");
  assert.deepEqual(pagina.destinos, ["/conectar/listo?v=0a1b2c3d"]);
  assert.deepEqual([pagina.seVe(), pagina.consola], [["terminando"], []]);
});

test("si se corta la red o el servidor falla, se dice y se manda otra vez el mismo código", async () => {
  const REVISA = "Revisa tu internet e inténtalo de nuevo.";
  const FALLOS: Array<[string, Contesta, string]> = [
    ["sin internet", () => { throw new TypeError("Failed to fetch"); }, REVISA],
    ["no contesta", () => new Promise<Response>(() => undefined), REVISA],
    ["500", () => Response.json({}, { status: 500 }), REVISA],
    ["503", () => Response.json({ error: "No pudimos terminar." }, { status: 503 }), "No pudimos terminar."],
    ["429", () => Response.json({ error: "Espera un minuto." }, { status: 429 }), "Espera un minuto."],
    ["una respuesta que no es JSON", () => new Response("<html>", { status: 200 }), REVISA],
  ];
  for (const [caso, falla, motivo] of FALLOS) {
    let intentos = 0;
    const { pagina, facebook } = await conElBoton({ contesta: (cuerpo) => (++intentos === 1 ? falla(cuerpo) : Response.json({ clave: "0a1b2c3d" })) });
    pagina.uno("seguir").tocar();
    facebook.volver(CON_CODIGO);
    // Canjear y leer las cuentas se lleva hasta 60 s: antes no se corta.
    await pagina.avanzar(60_000);
    if (caso === "no contesta") assert.deepEqual(pagina.seVe(), ["terminando"], caso);
    await pagina.avanzar(5_000);
    assert.deepEqual([pagina.seVe(), pagina.destinos], [["sin-terminar"], []], caso);
    assert.deepEqual(new Set(pagina.dato("motivo")), new Set([motivo]), caso);
    pagina.uno("mandar-otra-vez").tocar();
    assert.deepEqual(pagina.seVe(), ["terminando"], caso);
    await pagina.asentar();
    assert.deepEqual([enviados(pagina), pagina.destinos, pagina.consola], [[EL_ENVIO, EL_ENVIO], ["/conectar/listo?v=0a1b2c3d"], []], caso);
  }
});

test("un viaje que ya no vale al mandar el código, se venció", async () => {
  for (const status of [400, 403, 404, 410]) {
    const { pagina, facebook } = await conElBoton({ contesta: () => Response.json({ error: "x" }, { status }) });
    pagina.uno("seguir").tocar();
    facebook.volver(CON_CODIGO);
    await pagina.asentar();
    assert.deepEqual([pagina.seVe(), pagina.destinos], [["vencida"], []], String(status));
  }
});

// --- Por qué no hubo código ---

test("canceló: se dice, y se puede volver a tocar sin empezar de nuevo", async () => {
  const { pagina, facebook } = await conElBoton();
  pagina.uno("seguir").tocar();
  pagina.avisar(FACEBOOK, aviso("CANCEL", { current_step: "PHONE_NUMBER_SETUP" }));
  facebook.volver(SIN_CODIGO);
  await pagina.avanzar(1_500);
  assert.deepEqual([seLee(pagina), pagina.seVe(), botones(pagina), enviados(pagina)], [["cancelada"], ["tienda"], ["seguir"], []]);

  pagina.uno("seguir").tocar();
  assert.deepEqual([seLee(pagina), facebook.abiertas.length], [["abierta"], 2]);
  facebook.volver(CON_CODIGO);
  await pagina.asentar();
  assert.deepEqual([enviados(pagina), pagina.destinos.length, pagina.pedidos.length], [[EL_ENVIO], 1, 2], "el mismo viaje: el boleto no se cambia otra vez");
});

test("cerró en la última pantalla: faltó tocar Finish, llegue antes el aviso o la respuesta sin código", async () => {
  for (const event of ["FINISH", "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"]) {
    for (const orden of ["aviso", "respuesta", "aviso tarde"] as const) {
      const { pagina, facebook } = await conElBoton();
      pagina.uno("seguir").tocar();
      if (orden === "aviso") pagina.avisar(FACEBOOK, aviso(event));
      facebook.volver(SIN_CODIGO);
      assert.deepEqual(seLee(pagina), ["abierta"], "Meta no dice cuál llega primero: se espera un momento");
      if (orden === "respuesta") pagina.avisar(FACEBOOK, aviso(event));
      await pagina.avanzar(1_500);
      if (orden === "aviso tarde") {
        assert.deepEqual(seLee(pagina), ["sin-aviso"]);
        pagina.avisar(FACEBOOK, aviso(event));
      }
      assert.deepEqual([seLee(pagina), enviados(pagina)], [["sin-finish"], []], `${event}, ${orden}`);
    }
  }
});

test("sin código y sin ningún aviso, dice que no se conectó nada y qué hacer si no se abrió la ventana", async () => {
  for (const respuesta of [SIN_CODIGO, undefined, null, {}, { authResponse: {} }, { authResponse: { code: "" } }, { authResponse: { code: 7 } }, { authResponse: { accessToken: "x" } }]) {
    const { pagina, facebook } = await conElBoton();
    pagina.uno("seguir").tocar();
    facebook.volver(respuesta);
    await pagina.avanzar(1_500);
    assert.deepEqual([seLee(pagina), pagina.seVe(), enviados(pagina)], [["sin-aviso"], ["tienda"], []], JSON.stringify(respuesta));
  }
  // Ya tocó otra vez: la que se cerró antes no dice nada de la nueva.
  const { pagina, facebook } = await conElBoton();
  pagina.uno("seguir").tocar();
  facebook.volver(SIN_CODIGO);
  pagina.uno("seguir").tocar();
  await pagina.avanzar(1_500);
  assert.deepEqual(seLee(pagina), ["abierta"]);
});

test("un error con número se explica por su grupo, y uno que no conocemos sale con su número", async () => {
  const { pagina, facebook } = await conElBoton();
  const grupos = pagina.todos.flatMap((e) => (e.dataset.errores ? [e.dataset.errores] : []));
  assert.ok(grupos.length > 5);
  for (const grupo of grupos) for (const numero of grupo.split(" ")) {
    pagina.uno("seguir").tocar();
    // Lo dice en cuanto pasa, sin esperar a que se cierre la ventana. Meta manda el número como número.
    pagina.avisar(FACEBOOK, aviso("ERROR", { error_message: "<b>algo de Meta</b>", error_code: Number(numero), session_id: "x", timestamp: "1" }));
    assert.deepEqual([seLee(pagina), new Set(pagina.dato("numero"))], [[grupo], new Set([numero])]);
    // Cerrar la ventana después no lo tapa.
    pagina.avisar(FACEBOOK, aviso("CANCEL", { current_step: "x" }));
    facebook.volver(SIN_CODIGO);
    await pagina.avanzar(1_500);
    assert.deepEqual([seLee(pagina), botones(pagina)], [[grupo], ["seguir"]], numero);
  }
  for (const [error_code, dice, numero] of [
    [1234567, "otro", "1234567"], ["1234567", "otro", "1234567"], [344106, "otro", "344106"], [34410690, "otro", "34410690"],
    [undefined, "error", ""], [null, "error", ""], ["<b>7</b>", "error", ""], [{ a: 1 }, "error", ""], [-5, "error", ""], ["3441069 2655095", "error", ""],
  ] as const) {
    pagina.uno("seguir").tocar();
    pagina.avisar(FACEBOOK, aviso("ERROR", { error_message: "algo de Meta", error_code }));
    assert.deepEqual([seLee(pagina), new Set(pagina.dato("numero"))], [[dice], new Set([numero])], String(error_code));
  }
  assert.doesNotMatch(JSON.stringify(pagina.todos.map((e) => e.textContent)), /algo de Meta/, "su texto no se enseña");
  // Lo arregló en la misma ventana y llegó al final sin tocar Finish.
  pagina.uno("seguir").tocar();
  pagina.avisar(FACEBOOK, aviso("ERROR", { error_code: 4563015 }));
  pagina.avisar(FACEBOOK, aviso("FINISH"));
  facebook.volver(SIN_CODIGO);
  await pagina.avanzar(1_500);
  assert.deepEqual(seLee(pagina), ["sin-finish"]);
});

test("lo que falló en una ventana no se le achaca a la siguiente", async () => {
  const { pagina, facebook } = await conElBoton();
  pagina.uno("seguir").tocar();
  pagina.avisar(FACEBOOK, aviso("ERROR", { error_code: 4563015 }));
  facebook.volver(SIN_CODIGO);
  await pagina.avanzar(1_500);
  assert.deepEqual(seLee(pagina), ["4563015"]);

  pagina.uno("seguir").tocar();
  pagina.avisar(FACEBOOK, aviso("CANCEL"));
  facebook.volver(SIN_CODIGO);
  await pagina.avanzar(1_500);
  assert.deepEqual(seLee(pagina), ["cancelada"]);

  // Ni la que se cierra sin decir nada.
  pagina.uno("seguir").tocar();
  facebook.volver(SIN_CODIGO);
  await pagina.avanzar(1_500);
  assert.deepEqual(seLee(pagina), ["sin-aviso"]);
});

test("solo se le cree a https y a facebook.com o un subdominio suyo", async () => {
  const seCree = async (origen: string): Promise<boolean> => {
    const { pagina, facebook } = await conElBoton();
    pagina.uno("seguir").tocar();
    pagina.avisar(origen, aviso("CANCEL"));
    facebook.volver(SIN_CODIGO);
    await pagina.avanzar(1_500);
    return seLee(pagina)[0] === "cancelada";
  };
  for (const origen of [FACEBOOK, "https://facebook.com", "https://business.facebook.com", "https://a.b-1.facebook.com"]) assert.equal(await seCree(origen), true, origen);
  for (const origen of [
    "https://otrofacebook.com", "https://www.otrofacebook.com", "https://facebook.com.otro.com", "https://www.facebook.com.otro.com", "https://otro.com/facebook.com",
    "https://facebook.co", "https://facebookxcom", "https://-facebook.com", "https://.facebook.com", "https://otro.com#.facebook.com", "https://otro.com\n.facebook.com",
    "http://www.facebook.com", "http://facebook.com", "https://www.facebook.com:8443", "https://facebook.com@otro.com", "wss://www.facebook.com", "null", "", "www.facebook.com",
  ]) assert.equal(await seCree(origen), false, origen);
});

test("lo que no sea un aviso de esa ventana se ignora, aunque venga de Facebook", async () => {
  const { pagina, facebook } = await conElBoton();
  pagina.uno("seguir").tocar();
  for (const datos of [
    "", "hola", "null", "7", "[]", "{}", "{", undefined, null, 7, { type: "WA_EMBEDDED_SIGNUP", event: "CANCEL" }, aviso("CANCEL", {}, "OTRO"), aviso("OTRO"),
    JSON.stringify({ type: "WA_EMBEDDED_SIGNUP" }), JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: 7 }), "cb=f1&domain=www.facebook.com&relation=opener",
  ]) {
    assert.doesNotThrow(() => pagina.avisar(FACEBOOK, datos));
    assert.deepEqual(seLee(pagina), ["abierta"], String(datos));
  }
  // Uno sin `data` también se entiende.
  pagina.avisar(FACEBOOK, JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "CANCEL" }));
  assert.deepEqual(seLee(pagina), ["cancelada"]);
  facebook.volver(CON_CODIGO);
  await pagina.asentar();
  assert.deepEqual(enviados(pagina), [EL_ENVIO], "un aviso solo explica: el que manda es el código");
});

test("el guion no lee los ids de la ventana, no guarda nada y no escribe en la consola", () => {
  assert.doesNotMatch(GUION, LO_QUE_NO_USAN);
  assert.doesNotMatch(GUION, /phone_number_id|waba_id|messaging_account|business_id|error_message|session_id|xfbml|autoLogAppEvents/);
});

test("lo lee un Safari 15.4 tal como está, sin compilar", () => loLeeSafari154(GUION));
