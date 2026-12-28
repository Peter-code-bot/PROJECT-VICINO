// PostgreSQL en WASM, sin red, cuentas ni llaves reales: el navegador y Meta son fingidos.
//
// Conectar Messenger, Instagram o WhatsApp hasta recibir sus mensajes: la ventana de Meta, el canje, confirmar, prender los avisos
// y volver a comprobar; y en Instagram, que llegue un mensaje y se conteste. El proxy, las rutas, las acciones, lo que habla
// con Meta y la base son los de verdad (scripts/lib/viaje-de-redes.ts); el Meta de mentira contesta por direccion
// (apps/web/lib/pruebas/meta-falso.ts).
//
//   pnpm exec tsx scripts/test-conectar-con-meta.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  PERMISOS_DE_MESSENGER, USUARIO_DE_SISTEMA, deCuentaPersonal, errorDeMeta, relojDeMentira, type OpcionesDeMeta, type PeticionAMeta,
} from "../apps/web/lib/pruebas/meta-falso";
import { contestarEnElChat } from "./lib/contestar-en-el-chat";
import { ADMIN, TEXTOS, avisoDeInstagram, como, entorno, idDeMeta, llamar, nuevaTienda, type Fila } from "./lib/pglite-redes";
import {
  CON_META, DE_LOS_AVISOS, LOS_DOS, abrirBase, canalDe, canalesDe, cerrarBase, cofre, conectaElEquipo, db, filas, finalDe, llavesDe, nuevaPagina,
  nuevoInstagram, nuevoNumero, nuevoWhatsApp, pausaElEquipo, preparar, seQuita, type Escena, type Preparada, type RedConMeta,
} from "./lib/tienda-con-meta";
import { CONECTAR, CONFIGURADO, Navegador, comprobanteDe, conEntorno, encender, regresoDe, textoDe, type OpcionesDelServidor } from "./lib/viaje-de-redes";

before(abrirBase);
after(cerrarBase);

const AVISOS = ["messages", "message_echoes", "message_deliveries", "message_reads", "message_edits", "messaging_postbacks"];

test("de «Conectar» a «Conectado»: la ventana, la llave cifrada, la confirmación y los avisos prendidos", async () => {
  const ana = await preparar({ deMeta: { portafolio: idDeMeta() } });
  const [pagina] = ana.cuentas;
  assert.equal((await ana.enPantalla()).estado, "no_conectado");

  const { estado, destino } = await ana.hastaMeta();
  const ventana = new URL(destino!);
  assert.equal(`${ventana.origin}${ventana.pathname}`, "https://www.facebook.com/v27.0/dialog/oauth");
  assert.deepEqual(Object.fromEntries(ventana.searchParams), {
    client_id: CONFIGURADO.META_APP_ID, config_id: CONFIGURADO.META_LOGIN_CONFIG_MESSENGER, redirect_uri: `${CONECTAR}/api/redes/vuelta`,
    state: estado, response_type: "code",
  });

  const listo = await ana.volver(estado);
  assert.match(textoDe(listo.html), /reciba y conteste los mensajes de Panadería Ana en Messenger/);
  assert.match(regresoDe(listo.html), /^https:\/\/vicinomarket\.com\/vender\/redes#conexion=/);
  const comprobante = comprobanteDe(listo.html);
  assert.deepEqual(await ana.vicino.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "messenger", cuentas: [{ id: pagina!.id, nombre: "Panadería Ana" }] });
  // Hasta que la tienda confirma no hay nada conectado, ni avisos.
  assert.deepEqual([await canalesDe(ana.tienda), ana.meta.avisos.size, (await llavesDe(ana.tienda))[0]!.estado], [[], 0, "pendiente"]);

  const confirmada = await ana.confirmar(comprobante);
  const CONECTADA = { red: "messenger", estado: "conectado", cuenta: "Panadería Ana", permisos: LOS_DOS, ...(await seQuita(ana.tienda)) };
  assert.deepEqual(confirmada, { conexion: CONECTADA });
  assert.deepEqual(await canalesDe(ana.tienda), [
    { plataforma: "messenger", cuenta_id: pagina!.id, pagina_id: pagina!.id, nombre_mostrado: "Panadería Ana", estado: "activo", origen: "vendedor", conexion: "bien" }]);
  assert.deepEqual(ana.meta.avisos.get(pagina!.id), AVISOS);
  assert.deepEqual([await ana.enPantalla(), ana.vicino.revalidadas], [CONECTADA, ["/vender/redes"]]);

  // Lo guardado es la llave de Meta, y solo se abre con la clave del cofre.
  const [guardada] = await filas<{ id: string; llave_cifrada: string }>("select id, llave_cifrada from redes_privadas.llaves where negocio_id = $1", [ana.tienda]);
  assert.equal(cofre.abrirLlave(guardada!.llave_cifrada, { fila: guardada!.id, tienda: ana.tienda, red: "messenger" }, entorno(1)).revelar(), ana.meta.llave);
  assert.deepEqual(ana.avisosDeSentry(), []);
  ana.sinRastro();
});

test("Instagram, de «Conectar» a «Conectado»: con su propia ventana y sin página de Facebook", async () => {
  const ana = await preparar({ red: "instagram" });
  const [cuenta] = ana.cuentas;
  const { estado, destino } = await ana.hastaMeta();
  const ventana = new URL(destino!);
  assert.equal(`${ventana.origin}${ventana.pathname}`, "https://www.facebook.com/v27.0/dialog/oauth");
  assert.deepEqual(Object.fromEntries(ventana.searchParams), {
    client_id: CONFIGURADO.META_APP_ID, config_id: CONFIGURADO.META_LOGIN_CONFIG_INSTAGRAM, redirect_uri: `${CONECTAR}/api/redes/vuelta`,
    state: estado, response_type: "code", prompt: "login",
  });

  const listo = await ana.volver(estado);
  assert.match(textoDe(listo.html), /reciba y conteste los mensajes de @panaderia\.ana en Instagram/);
  const comprobante = comprobanteDe(listo.html);
  assert.deepEqual(await ana.vicino.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "instagram", cuentas: [{ id: cuenta!.id, nombre: "@panaderia.ana" }] });
  assert.deepEqual([await canalesDe(ana.tienda), ana.meta.avisos.size], [[], 0]);

  const confirmada = await ana.confirmar(comprobante);
  const CONECTADA = { red: "instagram", estado: "conectado", cuenta: "@panaderia.ana", permisos: LOS_DOS, ...(await seQuita(ana.tienda)) };
  assert.deepEqual(confirmada, { conexion: CONECTADA });
  // Donde iria la pagina queda la misma cuenta: por ella se contesta.
  assert.deepEqual(await canalesDe(ana.tienda), [
    { plataforma: "instagram", cuenta_id: cuenta!.id, pagina_id: cuenta!.id, nombre_mostrado: "@panaderia.ana", estado: "activo", origen: "vendedor", conexion: "bien" }]);
  assert.deepEqual(ana.meta.avisos.get(cuenta!.id), ["messages", "messaging_postbacks", "messaging_seen"]);
  assert.deepEqual([await ana.enPantalla(), ana.vicino.revalidadas], [CONECTADA, ["/vender/redes"]]);
  assert.ok(ana.meta.peticiones.every(({ bearer }) => bearer === null || bearer === ana.meta.llave), "no se pide la llave de ninguna página");

  const [guardada] = await filas<{ id: string; llave_cifrada: string }>("select id, llave_cifrada from redes_privadas.llaves where negocio_id = $1", [ana.tienda]);
  assert.equal(cofre.abrirLlave(guardada!.llave_cifrada, { fila: guardada!.id, tienda: ana.tienda, red: "instagram" }, entorno(1)).revelar(), ana.meta.llave);
  assert.deepEqual(ana.avisosDeSentry(), []);
  ana.sinRastro();
});

test("WhatsApp, de «Conectar» a «Conectado»: el código lo manda la página, y los avisos se prenden en la cuenta de ese número", async () => {
  const ana = await preparar({ red: "whatsapp" });
  const { id: numero, avisosEn: suCuenta } = ana.cuentas[0]!;
  const { estado, destino, ventana } = await ana.hastaMeta();
  const { segundos, ...conQue } = ventana!;
  assert.deepEqual([destino, conQue], [null, { app: CONFIGURADO.META_APP_ID, version: "v27.0", configuracion: CONFIGURADO.META_LOGIN_CONFIG_WHATSAPP, estado }]);
  // Lo que le queda al viaje, que acaba de empezar: la pagina cuenta desde ahi.
  assert.ok(Number(segundos) > 840 && Number(segundos) <= 900, String(segundos));

  const listo = await ana.volver(estado);
  assert.match(textoDe(listo.html), /reciba y conteste los mensajes de \+52 222 555 0101 en WhatsApp/);
  const comprobante = comprobanteDe(listo.html);
  assert.deepEqual(await ana.vicino.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "whatsapp", cuentas: [{ id: numero, nombre: "+52 222 555 0101" }] });
  assert.deepEqual([await canalesDe(ana.tienda), ana.meta.avisos.size], [[], 0]);

  const antes = ana.meta.peticiones.length;
  const confirmada = await ana.confirmar(comprobante);
  const CONECTADA = { red: "whatsapp", estado: "conectado", cuenta: "+52 222 555 0101", permisos: LOS_DOS, ...(await seQuita(ana.tienda)) };
  assert.deepEqual(confirmada, { conexion: CONECTADA });
  assert.deepEqual(await canalesDe(ana.tienda), [
    { plataforma: "whatsapp", cuenta_id: numero, pagina_id: suCuenta, nombre_mostrado: "+52 222 555 0101", estado: "activo", origen: "vendedor", conexion: "bien" }]);
  assert.deepEqual(await filas("select convive_con_telefono from public.canales_whatsapp where negocio_id = $1", [ana.tienda]), [{ convive_con_telefono: true }]);
  // El numero ya funciona con Meta: no se registra. Tampoco se le pide su historial.
  assert.deepEqual(ana.meta.pedidas().slice(antes), [`GET /${numero}`, `POST /${suCuenta}/subscribed_apps`, `GET /${suCuenta}/subscribed_apps`]);
  assert.deepEqual([...ana.meta.avisos.keys()], [suCuenta]);
  assert.deepEqual([await ana.enPantalla(), ana.vicino.revalidadas], [CONECTADA, ["/vender/redes"]]);
  assert.ok(ana.meta.peticiones.every(({ bearer }) => bearer === null || bearer === ana.meta.llave), "todo con la llave de la tienda");

  const [guardada] = await filas<{ id: string; llave_cifrada: string; usuario_meta_id: string }>(
    "select id, llave_cifrada, usuario_meta_id from redes_privadas.llaves where negocio_id = $1", [ana.tienda]);
  assert.equal(cofre.abrirLlave(guardada!.llave_cifrada, { fila: guardada!.id, tienda: ana.tienda, red: "whatsapp" }, entorno(1)).revelar(), ana.meta.llave);
  // Con esto Meta puede avisar que alguien quito el permiso, o pide que se borre lo suyo.
  assert.equal(guardada!.usuario_meta_id, USUARIO_DE_SISTEMA);
  assert.deepEqual(ana.avisosDeSentry(), []);
  ana.sinRastro();
});

test("si ese número no está conectado con Meta, o Meta no lo dice, sigue como estaba: puede volver solo, y con la misma llave", async () => {
  const ana = await preparar({ red: "whatsapp" });
  const { cuenta } = await ana.conectada();
  const numero = ana.cuentas[0]!.id;
  const contesta = (como: () => Response) => { ana.enVivo.enSuLugar = ({ url }) => (url.pathname.endsWith(`/${numero}`) ? como() : undefined); };
  // Que contesta Meta de un numero que su tienda desconecto desde el telefono no esta en su documentacion.
  for (const como of [() => Response.json({ id: numero }), () => errorDeMeta(100, { subcodigo: 33 })]) {
    contesta(como);
    assert.deepEqual(await ana.comprobar(), { error: "Meta no contestó. Inténtalo de nuevo en un momento." });
    assert.deepEqual([(await ana.enPantalla()).estado, (await llavesDe(ana.tienda))[0]!.estado], ["conectado", "activa"]);
  }

  const [suLlave] = await llavesDe(ana.tienda);
  const pedidas = ana.meta.peticiones.length;
  contesta(() => Response.json({ id: numero, platform_type: "NOT_APPLICABLE" }));
  assert.deepEqual(await ana.comprobar(), {
    error: "Tu WhatsApp no está conectado con Meta en este momento. Si acabas de cambiar de teléfono, espera unos minutos y toca «Comprobar de nuevo». Si sigue igual, desconéctalo y vuelve a conectarlo.",
  });
  assert.deepEqual(ana.meta.pedidas().slice(pedidas), [`GET /${numero}`], "no hay nada que prenderle");
  assert.equal((await ana.enPantalla()).estado, "conectado");

  ana.enVivo.enSuLugar = undefined;
  assert.deepEqual(await ana.comprobar(), { conexion: { red: "whatsapp", estado: "conectado", cuenta, permisos: LOS_DOS, ...(await seQuita(ana.tienda)) } });
  const [laMisma, ...otras] = await llavesDe(ana.tienda);
  assert.deepEqual([laMisma, otras], [suLlave, []]);
  assert.equal(laMisma!.estado, "activa");
  ana.sinRastro();
});

test("sin lo que enciende una red, esa dice que todavía no se puede; las otras se conectan, y la que ya estaba se comprueba y se suelta", async () => {
  // Lo que le falta a cada una, y las que siguen con eso apagado. La bandeja de Instagram y Messenger es la misma.
  const CASOS: Array<[red: RedConMeta, nombre: string, falta: OpcionesDelServidor, siguen: RedConMeta[]]> = [
    ["instagram", "Instagram", { env: { META_LOGIN_CONFIG_INSTAGRAM: undefined } }, ["messenger", "whatsapp"]],
    ["messenger", "Messenger", { env: { META_LOGIN_CONFIG_MESSENGER: undefined } }, ["instagram", "whatsapp"]],
    ["whatsapp", "WhatsApp", { env: { META_LOGIN_CONFIG_WHATSAPP: undefined } }, ["instagram", "messenger"]],
    ["instagram", "Instagram", { bandejaDeMeta: "0" }, ["whatsapp"]],
    ["messenger", "Messenger", { bandejaDeMeta: "0" }, ["whatsapp"]],
    ["whatsapp", "WhatsApp", { bandejaDeWhatsApp: "0" }, ["instagram", "messenger"]],
  ];
  for (const [red, nombre, falta, siguen] of CASOS) {
    const caso = `${red} ${JSON.stringify(Object.keys(falta.env ?? falta))}`;
    const TODAVIA_NO = { error: `Todavía no se puede conectar ${nombre}. Por ahora, contesta a tus clientes en la app de ${nombre}.` };
    const beto = await preparar({ red, servidor: falta });
    assert.deepEqual(await beto.vicino.enMisRedes(beto.navegador, (a) => a.empezarConexion(red)), TODAVIA_NO, caso);
    assert.deepEqual([await finalDe(beto.tienda), beto.avisosDeSentry()], [undefined, []], `${caso}: ni se abre un intento, no hay nada que abrir`);
    assert.equal((await beto.enPantalla()).estado, "no_conectado", caso);
    for (const otra of siguen) assert.equal((await (await preparar({ red: otra, servidor: falta })).conectada()).estado, "conectado", `${caso}: ${otra}`);

    const ana = await preparar({ red });
    await ana.conectada();
    const sinEncender = await encender(db, cofre, { ...falta, meta: ana.meta });
    for (const [accion, estado] of [["comprobarConexion", "conectado"], ["desconectarConexion", "desconectado"]] as const) {
      const respuesta = await sinEncender.enMisRedes(ana.navegador, (a) => a[accion](red));
      assert.equal("conexion" in respuesta && respuesta.conexion.estado, estado, `${caso}: ${accion}`);
    }
    assert.deepEqual(await sinEncender.enMisRedes(ana.navegador, (a) => a.empezarConexion(red)), TODAVIA_NO, `${caso}: ni volver a conectarla`);
  }
});

test("lo que le escriben a ese Instagram llega a su tienda, y se contesta por la misma cuenta con su llave", async () => {
  const [ana, beto] = [await preparar({ red: "instagram" }), await preparar({ red: "instagram" })];
  for (const suya of [ana, beto]) await suya.conectada();
  const cuenta = ana.cuentas[0]!.id;
  await filas("insert into vault.secrets (name, secret) values ('meta_app_secret', $1)", [CONFIGURADO.META_APP_SECRET]);
  // Meta avisa con el id de la cuenta de Instagram: con ese se encuentra a la tienda, aunque no haya pagina.
  const { firma, cuerpo } = avisoDeInstagram(CONFIGURADO.META_APP_SECRET, cuenta, "mid_prueba_0001");
  const [{ r: recibido }] = await como<{ r: Fila }>(db, "anon", null, "select public.ingerir_webhook_meta($1, $2) as r", [firma, cuerpo]) as [{ r: Fila }];
  assert.deepEqual([recibido.nuevos, recibido.sin_canal], [1, 0], JSON.stringify(recibido));

  const conversacionesDe = (tienda: string) => como<{ id: string }>(db, "authenticated", tienda, "select id from public.conversaciones_meta");
  assert.deepEqual(await conversacionesDe(beto.tienda), []);
  const [conversacion] = await conversacionesDe(ana.tienda);
  assert.ok(conversacion);

  const contestar = (tienda: string) => conEntorno({ ...CONFIGURADO, NEXT_PUBLIC_VICINO_BANDEJA_META: "1", META_GRAPH_VERSION: "v27.0" }, () =>
    contestarEnElChat(db, { tienda, red: "instagram", conversacion: conversacion.id, meta: ana.meta.fetch }));
  const antes = ana.meta.peticiones.length;
  const { resultado, avisos } = await contestar(ana.tienda);
  assert.deepEqual([resultado.ok, avisos], [true, []], JSON.stringify(resultado));
  assert.deepEqual(ana.meta.enviados, [{ desde: cuenta, cuerpo: { recipient: { id: "900000000000001" }, message: { text: "Hola" } } }]);
  assert.deepEqual(ana.meta.pedidas().slice(antes), [`POST /${cuenta}/messages`], "una sola petición: no hay token de página que pedir");
  assert.equal(ana.meta.peticiones.at(-1)!.bearer, ana.meta.llave);
  assert.deepEqual((await contestar(beto.tienda)).resultado, { ok: false, error: "No se encontró la conversación." });

  // Si despues apaga los mensajes en Instagram, lo lee al contestar, y «Mis redes» le dice como prenderlos.
  ana.meta.mensajesApagados.add(cuenta);
  assert.deepEqual((await contestar(ana.tienda)).resultado, { ok: false, error: "Instagram tiene apagado el acceso a mensajes de tu cuenta. En Mis redes te decimos cómo prenderlo." });
  assert.equal((await ana.enPantalla()).estado, "mensajes_apagados");
  ana.meta.mensajesApagados.clear();
  assert.equal((await contestar(ana.tienda)).resultado.ok, true, "sigue con su llave");
  await ana.comprobar();
  assert.equal((await ana.enPantalla()).estado, "conectado");

  // Y si la vuelve personal, ahi puede volver a conectarla.
  ana.meta.personales.add(cuenta);
  assert.deepEqual((await contestar(ana.tienda)).resultado, { ok: false, error: "Tu Instagram es personal. Cámbialo a cuenta profesional en su app y luego entra a Mis redes." });
  assert.deepEqual([(await ana.enPantalla()).estado, (await llavesDe(ana.tienda)).map(({ estado: guardada }) => guardada)], ["reconectar", ["retirada"]]);
  assert.deepEqual((await contestar(ana.tienda)).resultado, { ok: false, error: "Tu Instagram dejó de funcionar en VICINO. En Mis redes te decimos qué hacer." });
  assert.equal(ana.meta.enviados.length, 2);
  ana.sinRastro();
});

test("con los mensajes apagados en Instagram queda conectada y lo dice; al prenderlos, «Comprobar de nuevo» la deja bien", async () => {
  const ana = await preparar({ red: "instagram" });
  ana.meta.mensajesApagados.add(ana.cuentas[0]!.id);
  const conectada = await ana.conectada();
  const APAGADA = { red: "instagram", estado: "mensajes_apagados", cuenta: "@panaderia.ana", permisos: LOS_DOS, ...(await seQuita(ana.tienda)) };
  assert.deepEqual(conectada, APAGADA);
  assert.deepEqual([await ana.enPantalla(), (await llavesDe(ana.tienda)).map(({ estado }) => estado)], [APAGADA, ["activa"]], "la llave no se tira");
  assert.deepEqual(await ana.comprobar(), { conexion: APAGADA });
  assert.deepEqual(ana.avisosDeSentry(), [], "lo arregla quien vende");

  ana.meta.mensajesApagados.clear();
  const prendida = await ana.comprobar();
  assert.equal("conexion" in prendida && prendida.conexion.estado, "conectado");
  assert.deepEqual([(await ana.enPantalla()).estado, (await llavesDe(ana.tienda)).length], ["conectado", 1], "con la misma llave");
  ana.sinRastro();
});

test("si ese Instagram resulta personal no queda ninguna llave y lee qué hacer; ya profesional, se vuelve a conectar", async () => {
  const ana = await preparar({ red: "instagram" });
  ana.meta.personales.add(ana.cuentas[0]!.id);
  const conectada = await ana.conectada();
  const PERSONAL = {
    red: "instagram", estado: "reconectar", cuenta: "@panaderia.ana", permisos: [], ...(await seQuita(ana.tienda)),
    aviso: "Tu Instagram es personal. Cámbialo a cuenta profesional en la app de Instagram y vuelve a intentarlo.",
  };
  assert.deepEqual(conectada, PERSONAL);
  assert.deepEqual(await llavesDe(ana.tienda), [{ estado: "retirada", retirada_por: "revocada", llave_cifrada: null }]);
  assert.equal((await ana.enPantalla()).estado, "reconectar");

  ana.meta.personales.clear();
  assert.equal((await ana.conectada()).estado, "conectado");
  // Tambien si la cambio despues de conectarla.
  ana.meta.personales.add(ana.cuentas[0]!.id);
  assert.deepEqual(await ana.comprobar(), { conexion: PERSONAL });
  assert.deepEqual([(await canalesDe(ana.tienda)).length, (await llavesDe(ana.tienda)).map(({ estado }) => estado)], [1, ["retirada", "retirada"]]);
  assert.deepEqual(ana.avisosDeSentry(), []);
  ana.sinRastro();
});

test("con dos cuentas se elige una y solo esa recibe avisos; otra no se puede confirmar, y repetir no rompe nada", async () => {
  for (const [red, deMeta, nombres] of [
    ["messenger", { paginas: [nuevaPagina("Panadería Ana"), nuevaPagina("Café Ana")] }, ["Panadería Ana", "Café Ana"]],
    ["instagram", { instagram: [nuevoInstagram("panaderia.ana"), nuevoInstagram("cafe.ana")] }, ["@panaderia.ana", "@cafe.ana"]],
    ["whatsapp", { whatsapp: [nuevoWhatsApp(), nuevoWhatsApp(nuevoNumero("+52 222 555 0102"))] }, ["+52 222 555 0101", "+52 222 555 0102"]],
  ] as Array<[Escena["red"], Escena["deMeta"], string[]]>) {
    const ana = await preparar({ red, deMeta });
    const [una, otra] = ana.cuentas;
    const comprobante = await ana.hastaListo();
    const vista = await ana.vicino.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante));
    assert.deepEqual("cuentas" in vista && vista.cuentas.map(({ nombre }) => nombre), nombres);

    assert.deepEqual(await ana.confirmar(comprobante, idDeMeta()), { error: TEXTOS.noLaCompartiste });
    assert.deepEqual([await canalesDe(ana.tienda), ana.meta.avisos.size], [[], 0]);

    const terminada = await ana.confirmar(comprobante, otra!.id);
    assert.deepEqual("conexion" in terminada && [terminada.conexion.estado, terminada.conexion.cuenta], ["conectado", nombres[1]]);
    assert.deepEqual([...ana.meta.avisos.keys()], [otra!.avisosEn]);

    const pedidas = ana.meta.peticiones.length;
    assert.deepEqual(await ana.confirmar(comprobante, otra!.id), { error: TEXTOS.yaNoVale });
    assert.deepEqual(await ana.confirmar(comprobante, una!.id), { error: TEXTOS.yaNoVale });
    assert.equal(ana.meta.peticiones.length, pedidas);
    assert.deepEqual([(await ana.enPantalla()).estado, (await canalesDe(ana.tienda)).length], ["conectado", 1]);
    ana.sinRastro();
  }
});

test("la cuenta de otra tienda no se conecta, y sus avisos no se tocan", async () => {
  for (const [red, deMeta] of [
    ["messenger", { paginas: [nuevaPagina()] }], ["instagram", { instagram: [nuevoInstagram()] }], ["whatsapp", { whatsapp: [nuevoWhatsApp()] }],
  ] as const) {
    const ana = await preparar({ red, deMeta });
    await ana.conectada();
    const beto = await preparar({ red, deMeta });
    assert.deepEqual(await beto.confirmar(await beto.hastaListo()), { error: `${TEXTOS.deOtraTienda} Si es tuya, escríbenos.` });
    assert.deepEqual([beto.meta.avisos.size, await canalesDe(beto.tienda), (await ana.enPantalla()).estado], [0, [], "conectado"], red);
  }
});

test("cada final malo se explica, se guarda con su motivo y no deja llave", async () => {
  const falla = (ruta: RegExp, contesta: () => Response | Error) => ({ enSuLugar: ({ url }: PeticionAMeta) => (ruta.test(url.pathname) ? contesta() : undefined) });
  const FINALES: Array<[caso: string, motivo: string, dice: RegExp, deMeta: Partial<OpcionesDeMeta>, resultado?: string, red?: RedConMeta]> = [
    ["canceló", "cancelada", /No se conectó nada/, {}, "error=access_denied&error_reason=user_denied"],
    ["el código ya no vale", "codigo_vencido", /Esto se venció/, {}, "code=inventado"],
    ["le faltó prender los mensajes", "falta_permiso", /Falta un permiso/, { permisos: PERMISOS_DE_MESSENGER.filter((permiso) => permiso !== "pages_messaging") }],
    ["no compartió ninguna página", "sin_cuentas", /No encontramos ninguna página/, { paginas: [] }],
    ["en la que compartió no se puede contestar", "sin_cuentas", /No encontramos ninguna página/, { paginas: [{ ...nuevaPagina(), tasks: ["ANALYZE"] }] }],
    ["Meta no contesta al canjear", "meta_no_responde", /Meta no contestó/, falla(/access_token$/, () => new TypeError("fetch failed"))],
    ["Meta falla al ver los permisos", "meta_no_responde", /Meta no contestó/, falla(/^\/v27\.0$/, () => new Response("<html>", { status: 502 }))],
    ["Meta contesta otra cosa al leer las páginas", "meta_no_responde", /Meta no contestó/, falla(/assigned_pages$/, () => Response.json({ data: "x" }))],
    ["canceló Instagram", "cancelada", /No se conectó nada/, {}, "error=access_denied&error_reason=user_denied", "instagram"],
    ["el código de Instagram ya no vale", "codigo_vencido", /Esto se venció/, {}, "code=inventado", "instagram"],
    ["le faltó prender los mensajes de Instagram", "falta_permiso", /Falta un permiso/, { permisos: ["instagram_basic"] }, undefined, "instagram"],
    ["no aparece ningún Instagram", "sin_cuentas", /ninguna cuenta profesional.*es personal, cámbialo/, { instagram: [] }, undefined, "instagram"],
    ["Meta dice que ese Instagram es personal", "cuenta_personal", /Tu Instagram es personal/, falla(/assigned_instagram_accounts$/, deCuentaPersonal), undefined, "instagram"],
    ["Meta falla al leer las cuentas de Instagram", "meta_no_responde", /Meta no contestó/, falla(/assigned_instagram_accounts$/, () => errorDeMeta(2, { status: 500 })), undefined, "instagram"],
    ["el código de WhatsApp ya no vale", "codigo_vencido", /Esto se venció/, {}, "code=inventado", "whatsapp"],
    ["le faltó dejar contestar por WhatsApp", "falta_permiso", /Falta un permiso/, { permisos: ["whatsapp_business_management"] }, undefined, "whatsapp"],
    ["su número no sale en la lista de Meta", "sin_cuentas", /ningún número para conectar.*el que ya usas en la app WhatsApp Business/, { whatsapp: [{ id: idDeMeta() }] }, undefined, "whatsapp"],
    ["su número es nuevo y todavía no funciona con Meta", "sin_cuentas", /ningún número para conectar/, { whatsapp: [nuevoWhatsApp({ ...nuevoNumero(), is_on_biz_app: false, platform_type: "NOT_APPLICABLE" })] }, undefined, "whatsapp"],
    ["Meta falla al leer sus números", "meta_no_responde", /Meta no contestó/, falla(/phone_numbers$/, () => errorDeMeta(2, { status: 500 })), undefined, "whatsapp"],
  ];
  for (const [caso, motivo, dice, deMeta, resultado, red] of FINALES) {
    const ana = await preparar({ red, deMeta });
    const { html } = await ana.volver((await ana.hastaMeta()).estado, resultado);
    assert.match(textoDe(html), dice, caso);
    assert.doesNotMatch(html, /conexion=|<form/, caso);
    assert.deepEqual([await finalDe(ana.tienda), await llavesDe(ana.tienda), await canalesDe(ana.tienda)], [{ paso: "fallido", motivo }, [], []], caso);
    ana.sinRastro();
  }
});

test("si Meta contesta despacio la vuelta termina sola: el intento queda cerrado, sin llave, y se puede empezar otro", async (t) => {
  for (const [red, deMeta] of [
    ["messenger", { paginas: Array.from({ length: 12 }, () => nuevaPagina()) }], ["instagram", { instagram: Array.from({ length: 12 }, () => nuevoInstagram()) }],
    ["whatsapp", { whatsapp: [nuevoWhatsApp(...Array.from({ length: 12 }, () => nuevoNumero()))] }],
  ] as const) {
    const ana = await preparar({ red, deMeta: { ...deMeta, porRespuesta: 1 } });
    const reloj = relojDeMentira(t.mock);
    ana.enVivo.enSuLugar = () => { reloj.pasar(5_000); return undefined; };
    const { html } = await ana.volver((await ana.hastaMeta()).estado);
    t.mock.restoreAll();
    assert.match(textoDe(html), /Meta no contestó/, red);
    assert.deepEqual([await finalDe(ana.tienda), await llavesDe(ana.tienda), await canalesDe(ana.tienda)], [{ paso: "fallido", motivo: "meta_no_responde" }, [], []]);

    ana.enVivo.enSuLugar = undefined;
    assert.equal((await ana.conectada()).estado, "conectado", red);
    ana.sinRastro();
  }
});

test("si Meta no contesta al confirmar queda «Conectando…», y Reintentar la termina sin conectar otra vez", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    ana.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? new TypeError("fetch failed") : undefined);
    assert.equal((await ana.conectada()).estado, "conectando");
    assert.equal((await ana.enPantalla()).estado, "conectando");
    assert.deepEqual(ana.avisosDeSentry(), [{ action: "prenderAvisos", red, paso: "prender", codigo: "sin_codigo" }]);

    assert.deepEqual(await ana.comprobar(), { error: "Meta no contestó. Inténtalo de nuevo en un momento." });
    assert.equal((await ana.enPantalla()).estado, "conectando");
    assert.equal(ana.vicino.revalidadas.length, 1, "sin nada nuevo no se vuelve a leer la pantalla");

    ana.enVivo.enSuLugar = undefined;
    const terminada = await ana.comprobar();
    assert.equal(ana.vicino.revalidadas.length, 2);
    assert.deepEqual("conexion" in terminada && terminada.conexion.estado, "conectado");
    assert.equal((await ana.enPantalla()).estado, "conectado");
    assert.deepEqual((await llavesDe(ana.tienda)).map(({ estado }) => estado), ["activa"], "con la misma llave");
    ana.sinRastro();
  }
});

test("un permiso que se quita se nota al comprobar, y al devolverlo vuelve a estar bien", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    const { cuenta } = await ana.conectada();
    ana.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? errorDeMeta(200, { status: 403 }) : undefined);
    assert.deepEqual(await ana.comprobar(), { conexion: { red, estado: "falta_permiso", cuenta, permisos: ["ver_cuenta"], ...(await seQuita(ana.tienda)) } });
    assert.deepEqual([(await ana.enPantalla()).estado, (await llavesDe(ana.tienda))[0]!.estado], ["falta_permiso", "activa"], "la llave se queda");

    ana.enVivo.enSuLugar = undefined;
    await ana.comprobar();
    assert.equal((await ana.enPantalla()).estado, "conectado");
  }
});

test("una llave que Meta rechaza dos veces se tira; volver a conectar la misma cuenta la deja bien", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    const { cuenta } = await ana.conectada();
    ana.enVivo.enSuLugar = ({ bearer }) => (bearer === null ? undefined : errorDeMeta(190, { status: 401 }));
    assert.deepEqual(await ana.comprobar(), { conexion: { red, estado: "reconectar", cuenta, permisos: [], ...(await seQuita(ana.tienda)) } });
    assert.deepEqual(await llavesDe(ana.tienda), [{ estado: "retirada", retirada_por: "revocada", llave_cifrada: null }]);

    // Ya no hay llave: ni se le pregunta a Meta, ni deja de decir que hay que volver a conectar.
    const pedidas = ana.meta.peticiones.length;
    const otraVez = await ana.comprobar();
    assert.deepEqual(["conexion" in otraVez && otraVez.conexion.estado, ana.meta.peticiones.length], ["reconectar", pedidas]);

    ana.enVivo.enSuLugar = undefined;
    assert.equal((await ana.conectada()).estado, "conectado");
    assert.deepEqual([(await canalesDe(ana.tienda)).length, (await llavesDe(ana.tienda)).map(({ estado }) => estado)], [1, ["retirada", "activa"]]);
    ana.sinRastro();
  }
});

test("la pausa del equipo sigue aunque la tienda compruebe o vuelva a conectar", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    await ana.conectada();
    await pausaElEquipo(red, (await canalDe(ana.tienda)).id);
    const comprobada = await ana.comprobar();
    assert.equal("conexion" in comprobada && comprobada.conexion.estado, "en_pausa");
    assert.equal((await ana.conectada()).estado, "en_pausa");
    assert.deepEqual((await canalesDe(ana.tienda)).map(({ estado, conexion }) => [estado, conexion]), [["pausado", "bien"]]);
  }
});

test("la que su tienda ya desconectó se queda así: comprobarla no la vuelve a prender", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    await ana.conectada();
    await llamar(db, "authenticated", ana.tienda, "desconectar_mi_red", { p_red: red, p_canal_id: (await canalDe(ana.tienda)).id });
    const pedidas = ana.meta.peticiones.length;
    const comprobada = await ana.comprobar();
    assert.deepEqual(["conexion" in comprobada && comprobada.conexion.estado, ana.meta.peticiones.length], ["desconectado", pedidas]);
  }
});

test("la cuenta que conectó el equipo se ve conectada, y desde aquí no se toca", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    const { id, avisosEn } = ana.cuentas[0]!;
    // La de Instagram del equipo va por la pagina que tiene vinculada.
    const pagina = red === "instagram" ? idDeMeta() : avisosEn;
    await conectaElEquipo(red, ana.tienda, { id, avisosEn: pagina }, red === "whatsapp" ? "+52 222 555 0101" : "Panadería Ana");
    const antes = await canalesDe(ana.tienda);
    assert.deepEqual([(await ana.enPantalla()).estado, antes[0]!.origen, antes[0]!.pagina_id], ["conectado", "equipo", pagina]);
    assert.deepEqual(await ana.comprobar(), { error: "Esta cuenta la conectó el equipo de VICINO. Si algo no funciona, escríbenos." });
    assert.deepEqual([ana.meta.peticiones, await canalesDe(ana.tienda)], [[], antes], red);
  }
});

test("cada quien comprueba solo lo suyo: ni otra tienda, ni quien administra, ni alguien sin sesión", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    ana.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? new TypeError("fetch failed") : undefined);
    await ana.conectada();
    ana.enVivo.enSuLugar = undefined;
    const antes = await canalesDe(ana.tienda);
    const pedidas = ana.meta.peticiones.length;
    for (const persona of [await nuevaTienda(db, { nombre: "Beto" }), ADMIN]) {
      const suyo = new Navegador("web");
      suyo.entrar(persona);
      const NADA = { red, estado: "no_conectado", cuenta: null, permisos: [] };
      assert.deepEqual(await ana.comprobar(suyo), { conexion: NADA });
      assert.deepEqual(await ana.enPantalla(suyo), NADA);
    }
    assert.deepEqual(await ana.comprobar(new Navegador("web")), { error: "Necesitas iniciar sesión." });
    for (const rara of ["tiktok", "", null, undefined, { red }]) {
      assert.deepEqual(await ana.vicino.enMisRedes(ana.navegador, (a) => a.comprobarConexion(rara)), { error: "Esa red no se puede comprobar." }, String(rara));
    }
    assert.deepEqual([await canalesDe(ana.tienda), ana.meta.peticiones.length], [antes, pedidas]);
  }
});

test("sin algo de lo que hace falta no hay ventana, y la persona lee qué pasa", async () => {
  for (const [variable, red] of [
    ["META_APP_ID"], ["META_APP_ID", "instagram"], ["META_APP_SECRET"], ["REDES_LLAVE_MAESTRA_1"], ["REDES_LLAVE_MAESTRA_ACTIVA"],
    ["META_APP_ID", "whatsapp"], ["WHATSAPP_APP_SECRET", "whatsapp"], ["REDES_LLAVE_MAESTRA_1", "whatsapp"],
  ] as Array<[string, Escena["red"]?]>) {
    // Es la misma app: sin el App Secret de estas dos vale el de WhatsApp.
    const env = { [variable]: undefined, ...(variable === "META_APP_SECRET" ? { WHATSAPP_APP_SECRET: undefined } : {}) };
    const ana = await preparar({ red, servidor: { env } });
    const { estado, destino, ventana } = await ana.hastaMeta();
    assert.deepEqual([destino, ventana], [null, null], variable);
    assert.deepEqual(ana.avisosDeSentry(), [{ action: "viaje-de-redes", paso: "abrir", codigo: "sin_configurar" }], variable);
    // Si alguien regresa de Meta de todos modos, no se pide una llave que no se podria guardar.
    assert.match(textoDe((await ana.volver(estado)).html), /Meta no contestó/, variable);
    assert.deepEqual([ana.meta.peticiones, await llavesDe(ana.tienda)], [[], []], variable);
    ana.sinRastro();
  }
});

test("si lo que falla es la base, se dice y se puede repetir", async () => {
  for (const [red, nombre, tabla, cuenta] of [["messenger", "Messenger", "canales_meta", "Panadería Ana"], ["whatsapp", "WhatsApp", "canales_whatsapp", "+52 222 555 0101"]] as const) {
    let cae = "";
    const alLlamar = (que: string) => { if (que === cae) throw Object.assign(new Error("sin base"), { code: "57P01" }); };
    const ana = await preparar({ red, servidor: { alLlamar } });
    const NO_SE_PUDO = { error: `No pudimos comprobar ${nombre}. Inténtalo de nuevo en un momento.` };
    const comprobante = await ana.hastaListo();
    // La cuenta ya quedo conectada: que no se pueda leer despues no es motivo para decir que no.
    cae = tabla;
    const terminada = await ana.confirmar(comprobante);
    assert.deepEqual(terminada, { conexion: { red, estado: "conectando", cuenta, permisos: LOS_DOS } });
    assert.deepEqual(ana.avisosDeSentry(), [{ action: "viaje-de-redes", paso: "comprobar", codigo: "57P01" }]);
    for (const cosa of [tabla, "leer_llave_de_red", "anotar_conexion_de_red"]) {
      cae = cosa;
      assert.deepEqual(await ana.comprobar(), NO_SE_PUDO, cosa);
    }
    cae = "";
    await ana.comprobar();
    assert.equal((await ana.enPantalla()).estado, "conectado");
    ana.sinRastro();
  }
});

test("la llave no sale en ningún lado aunque Meta la repita en un error, en una forma rara o en una excepción", async () => {
  const REPITE: Array<(llave: string) => Response | Error> = [
    (llave) => errorDeMeta(100, { mensaje: `Malformed access token ${llave}` }),
    (llave) => errorDeMeta(190, { mensaje: llave }),
    (llave) => new TypeError(`fetch https://graph.facebook.com/me?access_token=${llave}`),
    (llave) => Response.json({ id: llave, data: [{ id: llave, name: llave }], paging: { next: `https://graph.facebook.com/?access_token=${llave}` } }),
  ];
  const conLaLlave = (ana: Preparada, repite: (llave: string) => Response | Error, cuales: (peticion: PeticionAMeta) => boolean) => {
    ana.enVivo.enSuLugar = (peticion) => (cuales(peticion) ? repite(peticion.bearer ?? ana.meta.llave) : undefined);
  };
  for (const [red, repite] of CON_META.flatMap((una) => REPITE.map((repite) => [una, repite] as const))) {
    for (const cuales of [
      ({ url }: PeticionAMeta) => url.pathname.endsWith("access_token"), ({ url }: PeticionAMeta) => url.pathname === "/v27.0",
      ({ url }: PeticionAMeta) => /(assigned_(pages|instagram_accounts)|phone_numbers)$/.test(url.pathname),
      ...(red === "whatsapp" ? [({ url }: PeticionAMeta) => url.search.includes("platform_type")] : []),
    ]) {
      const ana = await preparar({ red });
      const { estado } = await ana.hastaMeta();
      conLaLlave(ana, repite, cuales);
      assert.doesNotMatch((await ana.volver(estado)).html, /conexion=/);
      ana.sinRastro();
    }
    const beto = await preparar({ red });
    const comprobante = await beto.hastaListo();
    conLaLlave(beto, repite, () => true);
    assert.ok("conexion" in (await beto.confirmar(comprobante)));
    await beto.comprobar();
    beto.sinRastro();
  }
});

test("apagada la bandera, para quien no conectó nada no existe ninguna", async () => {
  const apagada = await preparar({ servidor: { bandera: "" } });
  for (const red of ["messenger", "whatsapp", "x"]) {
    for (const accion of ["comprobarConexion", "desconectarConexion"] as const) {
      await assert.rejects(apagada.vicino.enMisRedes(apagada.navegador, (a) => a[accion](red)), /NEXT_HTTP_ERROR_FALLBACK;404/, `${accion}, ${red}`);
    }
  }
  assert.deepEqual(apagada.vicino.argumentos, []);
});
