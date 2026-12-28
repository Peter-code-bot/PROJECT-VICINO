// PostgreSQL en WASM, sin red, cuentas ni llaves reales. El navegador y Meta son fingidos.
//
// El viaje de «Mis redes» de punta a punta: «Conectar», el boleto, la vuelta de Meta, «Listo», «Cancelar» y confirmar. El
// proxy, las rutas, las acciones y la base son los de verdad (scripts/lib/viaje-de-redes.ts).
//
//   pnpm exec tsx scripts/test-viaje-de-redes.ts
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar } from "./lib/pglite-moderacion";
import {
  MIGRACION, SOLTAR, TEXTOS, cargarCofre, crearBaseDeRedes, lasQueSiguen, nuevaTienda, pagina, telefono, usuarioDe, type Cofre, type Cuenta, type Fila,
} from "./lib/pglite-redes";
import {
  CONECTAR, CONFIGURADO, Navegador, VICINO, boletoDe, codigoDeMeta, comprobanteDe, encender, regresoDe, textoDe, type OpcionesDelServidor, type Servidor,
} from "./lib/viaje-de-redes";

let db: PGlite;
let cofre: Cofre;
let s: Servidor;

before(async () => {
  db = await crearBaseDeRedes();
  for (const migracion of lasQueSiguen()) await aplicar(db, migracion);
  cofre = await cargarCofre();
  s = await encender(db, cofre);
});
after(() => db?.close());

const filas = async <T = Fila>(sql: string, valores: unknown[] = []) => (await db.query<T>(sql, valores)).rows;
const intentosDe = (tienda: string) => filas<{ paso: string; motivo: string | null; superficie: string }>(
  "select paso, motivo, superficie from redes_privadas.intentos where negocio_id = $1 order by created_at", [tienda]);
const llavesDe = (tienda: string) => filas<{ estado: string; retirada_por: string | null; llave_cifrada: string | null }>(
  "select estado, retirada_por, llave_cifrada from redes_privadas.llaves where negocio_id = $1 order by created_at", [tienda]);
const canalesDe = (tienda: string) => filas("select plataforma, cuenta_id, conexion from public.canales_meta where negocio_id = $1", [tienda]);

/** Lo que lee quien trae un comprobante que no sirve: repetir no lo arregla. */
const YA_NO_SIRVE = { error: TEXTOS.noLaEncontramos, vencida: true };
/** Y lo que lee la pagina de un viaje que ya no puede terminar. */
const SE_VENCIO = { error: "Esto se venció. Empieza de nuevo en «Mis redes»." };

/** Una tienda con su sesion abierta en su navegador. */
async function tiendaEnSuNavegador(datos: Parameters<typeof nuevaTienda>[1] = {}, donde: "web" | "app" = "web") {
  const tienda = await nuevaTienda(db, { nombre: "Ana", negocio: "Panadería Ana", ...datos });
  const navegador = new Navegador(donde);
  navegador.entrar(tienda);
  return { tienda, navegador };
}
type Quien = Awaited<ReturnType<typeof tiendaEnSuNavegador>>;

/** «Conectar» hasta que se abre la direccion de conectar. */
async function empezar({ navegador }: Quien, red = "instagram", servidor = s): Promise<{ irA: string; boleto: string; estado: string }> {
  const respuesta = await servidor.enMisRedes(navegador, (a) => a.empezarConexion(red));
  assert.ok("irA" in respuesta, JSON.stringify(respuesta));
  const boleto = boletoDe(respuesta.irA);
  return { irA: respuesta.irA, boleto, estado: cofre.huellaDePase(boleto) };
}
const cambiarBoleto = (navegador: Navegador, boleto: string, servidor = s) =>
  servidor.pedir(navegador, `${CONECTAR}/api/redes/boleto`, { metodo: "POST", cuerpo: JSON.stringify({ boleto }), desde: `${CONECTAR}/conectar/instagram` });
/** Meta regresa al navegador con lo que la persona decidio ahi. */
const volverDeMeta = (navegador: Navegador, estado: string, resultado: string, servidor = s) =>
  servidor.visitar(navegador, `${CONECTAR}/api/redes/vuelta?state=${estado}&${resultado}`, { desde: "https://www.facebook.com/" });
/** Lo que hace la pagina de WhatsApp cuando la ventana le da un codigo: la ventana no regresa a ninguna direccion. */
const mandarCodigo = (navegador: Navegador, estado: string, codigo: string, { servidor = s, ...pedido }: { servidor?: Servidor; cuerpo?: string; desde?: string | null } = {}) =>
  servidor.pedir(navegador, `${CONECTAR}/api/redes/whatsapp/codigo`, {
    metodo: "POST", cuerpo: JSON.stringify({ estado, codigo }), desde: `${CONECTAR}/conectar/whatsapp`, ...pedido,
  });
const verListo = (navegador: Navegador, estado: string, servidor = s) => servidor.visitar(navegador, `${CONECTAR}/conectar/listo?v=${estado.slice(0, 8)}`);
const cancelar = (navegador: Navegador, estado: string, servidor = s) =>
  servidor.visitar(navegador, `${CONECTAR}/api/redes/cancelar`, { metodo: "POST", cuerpo: `v=${estado.slice(0, 8)}`, cabeceras: { "content-type": "application/x-www-form-urlencoded" }, desde: `${CONECTAR}/conectar/listo` });

/** El viaje entero hasta «Listo». `en` es donde se da el permiso: en la app, el navegador del telefono. */
async function hastaListo(quien: Quien, { cuentas = [pagina()] as Cuenta[], red = "instagram", en = quien.navegador, servidor = s } = {}) {
  const { boleto, estado } = await empezar(quien, red, servidor);
  assert.equal((await cambiarBoleto(en, boleto, servidor)).status, 200);
  const codigo = codigoDeMeta(cuentas);
  if (red === "whatsapp") assert.equal((await mandarCodigo(en, estado, codigo, { servidor })).status, 200);
  const listo = red === "whatsapp" ? await verListo(en, estado, servidor) : await volverDeMeta(en, estado, `code=${codigo}`, servidor);
  return { boleto, estado, cuentas, listo, comprobante: comprobanteDe(listo.html) };
}

/** Con el boleto abierto, justo antes de la ventana de Meta. */
async function anteLaVentana(red: string, servidor = s) {
  const ana = await tiendaEnSuNavegador();
  const { boleto, estado } = await empezar(ana, red, servidor);
  assert.equal((await cambiarBoleto(ana.navegador, boleto, servidor)).status, 200);
  return { ...ana, boleto, estado };
}

/** Las cookies del viaje que tiene ese navegador. */
const delViaje = ({ cookies }: Navegador) => cookies.map(({ nombre }) => nombre).filter((nombre) => nombre.includes("vicino")).sort();

/** Lo que vio quien hizo el viaje, en orden: ninguna direccion lleva un pase. */
function sinPases(servidor: Servidor, navegadores: Navegador[], pases: string[]): void {
  const secretos = [...pases, ...servidor.pases, ...navegadores.flatMap(({ cookies }) => cookies.filter(({ nombre }) => nombre.includes("vicino")).map(({ valor }) => valor))];
  assert.ok(secretos.length >= 3 && secretos.every((secreto) => secreto.length > 20), "sin pases que buscar, esto no prueba nada");
  const lugares: Record<string, unknown> = {
    "una dirección": navegadores.map(({ pedidas }) => pedidas),
    Sentry: [servidor.sentry.captureException.llamadas.map(([error, contexto]) => [String(error), (error as Error)?.stack, { ...(error as object) }, contexto]), servidor.sentry.captureMessage.llamadas],
    "la base": servidor.argumentos,
  };
  for (const [lugar, contenido] of Object.entries(lugares)) {
    const escrito = JSON.stringify(contenido);
    // A la base si le llega la llave, ya cifrada: la de verdad, nunca.
    for (const secreto of secretos) assert.equal(escrito.includes(secreto), false, `${lugar} lleva un pase`);
  }
}

// --- El viaje completo ---

test("en la web: Conectar, Meta, «Listo» y confirmar en VICINO", async () => {
  const ana = await tiendaEnSuNavegador();
  const { irA, boleto, estado } = await empezar(ana);
  assert.match(irA, /^https:\/\/conectar\.vicinomarket\.com\/conectar\/instagram#boleto=[A-Za-z0-9_-]{43}$/);
  const clave = estado.slice(0, 8);
  assert.deepEqual(delViaje(ana.navegador), [`vicino-red-inicio-${clave}`]);

  const abierta = await s.visitar(ana.navegador, irA, { desde: `${VICINO}/vender/redes` });
  assert.equal(abierta.respuesta.status, 200);
  assert.match(textoDe(abierta.html), /Vas a conectar tu Instagram a/);

  const cambio = await cambiarBoleto(ana.navegador, boleto);
  assert.equal(cambio.status, 200);
  assert.deepEqual(await cambio.json(), {
    red: "instagram", tienda: "Panadería Ana", usuario: usuarioDe(ana.tienda), desde: "1 de marzo de 2026",
    destino: `https://www.facebook.com/dialog/oauth?config=instagram&state=${estado}`,
  });
  assert.equal(estado.includes(boleto), false, "a Meta va la huella, no el boleto");
  assert.deepEqual(delViaje(ana.navegador), [`__Host-vicino-red-${clave}`], "la de inicio ya sirvió, y se quita");

  const cuenta = { ...pagina(), nombre: "@panaderia.ana" };
  const listo = await volverDeMeta(ana.navegador, estado, `code=${codigoDeMeta([cuenta])}`);
  assert.equal(listo.url, `${CONECTAR}/conectar/listo?v=${estado.slice(0, 8)}`);
  assert.match(textoDe(listo.html), new RegExp(`la tienda Panadería Ana \\(@${usuarioDe(ana.tienda)}, en VICINO desde el 1 de marzo de 2026\\) reciba y conteste los mensajes de @panaderia\\.ana en Instagram`));
  assert.match(regresoDe(listo.html), /^https:\/\/vicinomarket\.com\/vender\/redes#conexion=[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(delViaje(ana.navegador), [`__Host-vicino-listo-${clave}`, `__Host-vicino-red-${clave}`], "la del navegador sigue: con ella se cancela");

  const comprobante = comprobanteDe(listo.html);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "instagram", cuentas: [{ id: cuenta.cuenta_id, nombre: "@panaderia.ana" }] });
  const terminada = await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuenta.cuenta_id));
  const [suya] = await filas<{ id: string }>("select id from public.canales_meta where negocio_id = $1", [ana.tienda]);
  assert.deepEqual(terminada,
    { conexion: { red: "instagram", estado: "conectado", cuenta: "@panaderia.ana", permisos: ["ver_cuenta", "mensajes"], seBorra: true, paraQuitar: suya!.id } });
  assert.deepEqual(await canalesDe(ana.tienda), [{ plataforma: "instagram", cuenta_id: cuenta.cuenta_id, conexion: "bien" }]);
  assert.deepEqual((await intentosDe(ana.tienda)).map(({ paso, superficie }) => [paso, superficie]), [["terminado", "web"]]);
  sinPases(s, [ana.navegador], [boleto, comprobante]);
});

test("en la app: el permiso se da en el navegador del teléfono, y «Listo» regresa a la app", async () => {
  const ana = await tiendaEnSuNavegador({}, "app");
  // Otro tarro de cookies: ahi nadie ha entrado a VICINO.
  const delTelefono = new Navegador("web");
  const { boleto, listo, comprobante, cuentas } = await hastaListo(ana, { en: delTelefono, red: "messenger" });
  assert.equal(ana.navegador.cookies.length, 1, "a la app no se le pone nada: solo su sesion");
  assert.deepEqual((await intentosDe(ana.tienda)).map(({ paso, superficie }) => [paso, superficie]), [["por_confirmar", "app"]]);
  assert.match(regresoDe(listo.html), /^vicino:\/\/app\/vender\/redes#conexion=[A-Za-z0-9_-]{43}$/);
  const terminado = await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuentas[0]!.cuenta_id));
  assert.ok("conexion" in terminado, JSON.stringify(terminado));
  sinPases(s, [ana.navegador, delTelefono], [boleto, comprobante]);
});

test("con varias cuentas se elige una, y solo de las que compartió", async () => {
  const ana = await tiendaEnSuNavegador();
  const cuentas = [{ ...pagina(), nombre: "@una" }, { ...pagina(), nombre: "@dos" }];
  const { comprobante, listo } = await hastaListo(ana, { cuentas });
  assert.match(textoDe(listo.html), /una de las cuentas que compartiste en Instagram: @una y @dos\./);
  const vista = await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante));
  assert.deepEqual("cuentas" in vista && vista.cuentas.map(({ nombre }) => nombre), ["@una", "@dos"]);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, pagina().cuenta_id)), { error: TEXTOS.noLaCompartiste });
  const terminado = await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuentas[1]!.cuenta_id));
  assert.equal("conexion" in terminado && terminado.conexion.cuenta, "@dos");
});

test("una cuenta con el nombre en blanco es una cuenta sin nombre", async () => {
  const ana = await tiendaEnSuNavegador();
  const cuenta = { ...pagina(), nombre: "   " };
  const { comprobante, listo } = await hastaListo(ana, { cuentas: [cuenta] });
  assert.match(textoDe(listo.html), /los mensajes de tu cuenta en Instagram\./);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "instagram", cuentas: [{ id: cuenta.cuenta_id, nombre: null }] });
  const terminado = await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuenta.cuenta_id));
  assert.equal("conexion" in terminado && terminado.conexion.cuenta, null);
});

// --- Las pruebas que pide el diseño ---

test("1. otra tienda con el comprobante no ve ni termina; la que empezó, sin él, tampoco", async () => {
  const [ana, beto] = [await tiendaEnSuNavegador(), await tiendaEnSuNavegador({ negocio: "Beto" })];
  const { comprobante, cuentas } = await hastaListo(ana);
  const cuenta = cuentas[0]!.cuenta_id;

  assert.deepEqual(await s.enMisRedes(beto.navegador, (a) => a.verConexion(comprobante)), YA_NO_SIRVE);
  assert.deepEqual(await s.enMisRedes(beto.navegador, (a) => a.confirmarConexion(comprobante, cuenta)), { error: TEXTOS.noLaEncontramos });
  const conInventado = async (inventado: unknown) => {
    assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.verConexion(inventado)), YA_NO_SIRVE, String(inventado));
    assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(inventado, cuenta)), { error: TEXTOS.noLaEncontramos }, String(inventado));
  };
  await conInventado(cofre.generarPase());
  // Lo que ni siquiera tiene la forma no llega a la base.
  const antes = s.argumentos.length;
  for (const sinForma of ["", "x", null, undefined, { comprobante }, [comprobante], `${comprobante}x`]) await conInventado(sinForma);
  for (const sinForma of ["", "x", null, undefined, Number(cuenta), [cuenta], `${cuenta} `, "1".repeat(31)]) {
    assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, sinForma)), { error: TEXTOS.noLaEncontramos }, String(sinForma));
  }
  assert.equal(s.argumentos.length, antes);
  assert.deepEqual([await canalesDe(ana.tienda), await canalesDe(beto.tienda)], [[], []]);
  // Y a quien si tiene las dos cosas no se le estropeo nada.
  assert.ok("conexion" in (await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuenta))));
  assert.equal((await canalesDe(ana.tienda)).length, 1);
});

test("2. sin abrir el boleto, desde otro navegador, con uno inventado o repetido: no pasa nada y el bueno sigue vivo", async () => {
  const ana = await tiendaEnSuNavegador();
  const otro = new Navegador("web");
  const { boleto, estado } = await empezar(ana);
  const codigo = `code=${codigoDeMeta([pagina()])}`;
  const nadaDeNada = ({ respuesta, html }: { respuesta: Response; html: string }, caso: string) => {
    assert.equal(respuesta.status, 200, caso);
    assert.match(textoDe(html), /Esta página ya no sirve/, caso);
    assert.doesNotMatch(html, /conexion=/, caso);
  };

  nadaDeNada(await volverDeMeta(ana.navegador, estado, codigo), "Meta regresa y nadie abrio el boleto");
  assert.equal((await cambiarBoleto(otro, boleto)).status, 410, "el enlace de la web, en otro navegador");
  assert.equal((await cambiarBoleto(ana.navegador, cofre.generarPase())).status, 410, "un boleto inventado");
  assert.equal((await cambiarBoleto(ana.navegador, estado)).status, 400, "la huella no es el boleto");

  assert.equal((await cambiarBoleto(ana.navegador, boleto)).status, 200, "el bueno abre");
  assert.equal((await cambiarBoleto(ana.navegador, boleto)).status, 410, "una sola vez");
  assert.equal((await cambiarBoleto(otro, boleto)).status, 410, "tampoco en otro");
  nadaDeNada(await volverDeMeta(otro, estado, codigo), "la vuelta en otro navegador");
  nadaDeNada(await volverDeMeta(ana.navegador, cofre.huellaDePase(cofre.generarPase()), codigo), "una vuelta inventada");
  nadaDeNada(await volverDeMeta(ana.navegador, boleto, codigo), "el boleto donde va su huella");

  const listo = await volverDeMeta(ana.navegador, estado, codigo);
  const comprobante = comprobanteDe(listo.html);
  // Recargar la vuelta no la repite ni borra lo que ya se logro.
  assert.equal(comprobanteDe((await volverDeMeta(ana.navegador, estado, codigo)).html), comprobante);
  assert.deepEqual((await intentosDe(ana.tienda)).map(({ paso }) => paso), ["por_confirmar"]);
  assert.ok("red" in (await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante))));
});

test("17. el comprobante sin la sesión correcta no sirve", async () => {
  const ana = await tiendaEnSuNavegador();
  const { comprobante, cuentas } = await hastaListo(ana);
  const cuenta = cuentas[0]!.cuenta_id;
  const SIN_SESION = { error: "Necesitas iniciar sesión." };
  for (const navegador of [new Navegador("web"), new Navegador("app")]) {
    assert.deepEqual(await s.enMisRedes(navegador, (a) => a.verConexion(comprobante)), SIN_SESION);
    assert.deepEqual(await s.enMisRedes(navegador, (a) => a.confirmarConexion(comprobante, cuenta)), SIN_SESION);
    assert.deepEqual(await s.enMisRedes(navegador, (a) => a.empezarConexion("instagram")), SIN_SESION);
  }
  // El mismo navegador, ya con otra cuenta de VICINO.
  ana.navegador.entrar(await nuevaTienda(db, { nombre: "La otra cuenta" }));
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuenta)), { error: TEXTOS.noLaEncontramos });
  ana.navegador.entrar(ana.tienda);
  assert.ok("conexion" in (await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuenta))));
});

test("18. a conectar. nunca llega la sesión, ahí no existe el resto de VICINO, y desde ahí no se escribe en VICINO", async () => {
  const ana = await tiendaEnSuNavegador();
  const { estado } = await hastaListo(ana);
  await cancelar(ana.navegador, estado);

  const enConectar = s.peticiones.filter(({ host }) => host === new URL(CONECTAR).host);
  assert.ok(enConectar.length > 20 && enConectar.some(({ cookies }) => cookies.length > 0));
  for (const { ruta, cookies } of enConectar) for (const cookie of cookies) assert.match(cookie, /^(?:__Host-vicino-(?:red|listo)|vicino-red-inicio)-[0-9a-f]{8}$/, `${ruta} recibió ${cookie}`);
  // Y ninguna del viaje la puede leer un guion de esa pagina.
  for (const { nombre, httpOnly } of ana.navegador.cookies) assert.equal(httpOnly, !nombre.startsWith("sb-"), nombre);

  for (const ruta of ["/", "/login", "/vender/redes", "/api/session/datos", "/api/chat/como", "/conectar/otra"]) {
    for (const metodo of ["GET", "POST"]) assert.equal((await s.pedir(ana.navegador, `${CONECTAR}${ruta}`, { metodo })).status, 404, `${metodo} ${ruta}`);
  }
  for (const ruta of ["/vender/redes", "/api/account/delete", "/api/chat/como"]) {
    const mandado = { metodo: "POST", cuerpo: "{}", desde: `${CONECTAR}/conectar/instagram` };
    assert.equal((await s.pedir(ana.navegador, `${VICINO}${ruta}`, mandado)).status, 403, ruta);
    assert.ok(s.peticiones.at(-1)!.cookies.some((cookie) => cookie.startsWith("sb-")), "la sesion iba: lo que la frena es de donde viene");
    assert.equal((await s.pedir(ana.navegador, `${VICINO}${ruta}`, { ...mandado, desde: `${VICINO}/vender/redes` })).status, 200, ruta);
  }
});

test("19. un destino metido en la dirección se ignora, a la ida y a la vuelta", async () => {
  const METIDO = "next=https%3A%2F%2Fotro.example%2F&redirect_uri=https%3A%2F%2Fotro.example%2F&superficie=app&red=whatsapp&v=ffffffff&destino=vicino%3A%2F%2Fotro";
  const ana = await tiendaEnSuNavegador();
  const { boleto, estado } = await empezar(ana);
  await cambiarBoleto(ana.navegador, boleto);
  const vuelta = await s.pedir(ana.navegador, `${CONECTAR}/api/redes/vuelta?${METIDO}&state=${estado}&code=${codigoDeMeta([pagina()])}`, { desde: "https://www.facebook.com/" });
  assert.deepEqual([vuelta.status, vuelta.headers.get("location")], [303, `/conectar/listo?v=${estado.slice(0, 8)}`]);
  const limpia = await s.visitar(ana.navegador, `${CONECTAR}/conectar/listo?v=${estado.slice(0, 8)}`);
  const metida = await s.visitar(ana.navegador, `${CONECTAR}/conectar/listo?v=${estado.slice(0, 8)}&${METIDO.replace("&v=ffffffff", "")}`);
  assert.equal(metida.html, limpia.html);
  assert.match(regresoDe(metida.html), /^https:\/\/vicinomarket\.com\/vender\/redes#conexion=/);
  // Ni un estado que no lo es: no llega a la direccion de «Listo».
  for (const mal of ["", "corto", "A".repeat(64), "%0d%0aLocation:https://otro.example", `${estado}%0a`]) {
    const { status, headers } = await s.pedir(ana.navegador, `${CONECTAR}/api/redes/vuelta?state=${mal}&code=x`, { desde: "https://www.facebook.com/" });
    assert.deepEqual([status, headers.get("location")], [303, "/conectar/listo"], mal);
  }
  // Ni una clave que no lo es, aunque hubiera una cookie con ese nombre.
  const { valor } = ana.navegador.cookies.find(({ nombre }) => nombre.startsWith("__Host-vicino-listo-"))!;
  ana.navegador.guardar(new URL(CONECTAR).host, new Response(null, { headers: { "set-cookie": `__Host-vicino-listo-otra=${valor}; Path=/; Secure; HttpOnly; SameSite=lax` } }));
  assert.match(textoDe((await s.visitar(ana.navegador, `${CONECTAR}/conectar/listo?v=otra`)).html), /Esta página ya no sirve/);
  // Tampoco sin nada que enseñar.
  assert.equal(regresoDe((await s.visitar(new Navegador("web"), `${CONECTAR}/conectar/listo?${METIDO}`)).html), `${VICINO}/vender/redes`);
});

test("20. el intento 11 de la misma hora se rechaza, y no deja nada abierto", async () => {
  const ana = await tiendaEnSuNavegador();
  for (let i = 1; i <= 10; i += 1) await empezar(ana, i % 2 ? "instagram" : "messenger");
  const cookies = ana.navegador.cookies.length;
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.empezarConexion("instagram")), { error: TEXTOS.muchosIntentos });
  assert.equal(ana.navegador.cookies.length, cookies);
  assert.equal((await intentosDe(ana.tienda)).length, 10);
  // El tope es de esa tienda.
  await empezar(await tiendaEnSuNavegador());
});

// --- Quien puede empezar ---

test("solo empieza quien vende, está en el piloto y no está suspendido, y una red que existe", async () => {
  const [sinPiloto, yaNoVende, suspendida, ana] = [
    await tiendaEnSuNavegador({ piloto: false }), await tiendaEnSuNavegador(), await tiendaEnSuNavegador(), await tiendaEnSuNavegador()];
  await filas("update public.profiles set es_vendedor = false where id = $1", [yaNoVende.tienda]);
  await filas("update public.profiles set is_hidden = true where id = $1", [suspendida.tienda]);
  for (const [{ navegador, tienda }, error] of [[sinPiloto, TEXTOS.noDisponible], [yaNoVende, TEXTOS.noDisponible], [suspendida, TEXTOS.suspendida]] as const) {
    assert.deepEqual(await s.enMisRedes(navegador, (a) => a.empezarConexion("instagram")), { error });
    assert.deepEqual([navegador.cookies.length, await intentosDe(tienda)], [1, []]);
  }
  for (const red of ["tiktok", "", null, undefined, { red: "instagram" }]) {
    const respuesta = await s.enMisRedes(ana.navegador, (a) => a.empezarConexion(red));
    assert.ok("error" in respuesta, String(red));
  }
  assert.deepEqual(await intentosDe(ana.tienda), []);
});

test("dónde se empezó lo dice el servidor, y desde una vista previa no se puede", async () => {
  const [web, app] = [await tiendaEnSuNavegador(), await tiendaEnSuNavegador({}, "app")];
  await empezar(web);
  await empezar(app);
  assert.deepEqual([(await intentosDe(web.tienda))[0]!.superficie, (await intentosDe(app.tienda))[0]!.superficie], ["web", "app"]);
  for (const host of ["startup-marketplace-git-rama-equipo.vercel.app", "otro.example", "conectar.vicinomarket.com"]) {
    const respuesta = await s.enMisRedes(web.navegador, (a) => a.empezarConexion("instagram"), host);
    assert.match("error" in respuesta ? respuesta.error : "", /vicinomarket\.com/, host);
  }
  assert.equal((await intentosDe(web.tienda)).length, 1, "no gasto un intento");
});

test("dos pestañas a la vez no se estorban", async () => {
  const ana = await tiendaEnSuNavegador();
  const [una, dos] = [await empezar(ana, "instagram"), await empezar(ana, "messenger")];
  assert.equal((await cambiarBoleto(ana.navegador, una.boleto)).status, 200);
  assert.equal((await cambiarBoleto(ana.navegador, dos.boleto)).status, 200);
  const deDos = await volverDeMeta(ana.navegador, dos.estado, `code=${codigoDeMeta([pagina()])}`);
  const deUna = await volverDeMeta(ana.navegador, una.estado, `code=${codigoDeMeta([pagina()])}`);
  assert.match(textoDe(deUna.html), /en Instagram/);
  assert.match(textoDe(deDos.html), /en Messenger/);
  assert.notEqual(comprobanteDe(deUna.html), comprobanteDe(deDos.html));
});

// --- «Cancelar» ---

test("cancelar tira la llave en ese momento, y la tienda ya no puede confirmar", async () => {
  const ana = await tiendaEnSuNavegador();
  const { estado, comprobante, cuentas } = await hastaListo(ana);
  assert.equal((await llavesDe(ana.tienda))[0]!.estado, "pendiente");
  const cancelada = await cancelar(ana.navegador, estado);
  assert.equal(cancelada.url, `${CONECTAR}/conectar/listo?v=${estado.slice(0, 8)}`);
  assert.match(textoDe(cancelada.html), /No se conectó nada Puedes intentarlo cuando quieras\./);
  assert.doesNotMatch(cancelada.html, /conexion=|<form/);
  assert.deepEqual(await llavesDe(ana.tienda), [{ estado: "retirada", retirada_por: "cancelada", llave_cifrada: null }]);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), YA_NO_SIRVE);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuentas[0]!.cuenta_id)), { error: TEXTOS.yaNoVale });
  // Tocarlo dos veces, o recargar, dice lo mismo.
  assert.match(textoDe((await cancelar(ana.navegador, estado)).html), /No se conectó nada/);
  assert.match(textoDe((await s.visitar(ana.navegador, cancelada.url)).html), /No se conectó nada/);
});

test("solo cancela el navegador que dio el permiso, y solo desde su página", async () => {
  const ana = await tiendaEnSuNavegador();
  const { estado, comprobante } = await hastaListo(ana);
  const mandado = { metodo: "POST", cuerpo: `v=${estado.slice(0, 8)}`, cabeceras: { "content-type": "application/x-www-form-urlencoded" } };
  await cancelar(new Navegador("web"), estado);
  for (const [caso, pedido] of Object.entries({
    "otro sitio": { ...mandado, desde: "https://otro.example/" }, "el sitio de VICINO": { ...mandado, desde: VICINO },
    "un Safari viejo, desde otro sitio": { ...mandado, desde: "https://otro.example/", cabeceras: { ...mandado.cabeceras, "sec-fetch-site": "" } },
    "nadie dice de donde viene": { ...mandado, cabeceras: { ...mandado.cabeceras, "sec-fetch-site": "" } },
  })) assert.equal((await s.pedir(ana.navegador, `${CONECTAR}/api/redes/cancelar`, pedido)).status, 403, caso);
  assert.ok("red" in (await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante))), "sigue viva");
  // Un formulario puede mandar Origin: null aunque sea de la misma pagina: vale lo que dice Sec-Fetch-Site.
  const suyo = { ...mandado, desde: `${CONECTAR}/conectar/listo`, cabeceras: { ...mandado.cabeceras, origin: "null" } };
  assert.equal((await s.pedir(ana.navegador, `${CONECTAR}/api/redes/cancelar`, suyo)).status, 303);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), YA_NO_SIRVE);
});

test("si la tienda ya confirmó, no dice que canceló: dice cómo quitar el permiso", async () => {
  const ana = await tiendaEnSuNavegador();
  const { estado, comprobante, cuentas } = await hastaListo(ana);
  await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuentas[0]!.cuenta_id));
  const { html } = await cancelar(ana.navegador, estado);
  assert.match(textoDe(html), /ya confirmó esta conexión, y desde aquí no se puede cancelar/);
  assert.equal((await canalesDe(ana.tienda)).length, 1);
  assert.equal((await llavesDe(ana.tienda))[0]!.estado, "activa");
});

test("si la base no contesta al cancelar, lo dice y se puede cancelar otra vez", async () => {
  let caida = false;
  const servidor = await encender(db, cofre, { alLlamar: (funcion) => { if (caida && funcion === "cancelar_conexion_de_red") throw Object.assign(new Error("fetch failed"), { code: "" }); } });
  const ana = await tiendaEnSuNavegador();
  const { estado, comprobante } = await hastaListo(ana, { servidor });
  caida = true;
  const fallida = await cancelar(ana.navegador, estado, servidor);
  assert.match(textoDe(fallida.html), /No pudimos cancelar\. Inténtalo de nuevo\./);
  assert.equal(comprobanteDe(fallida.html), comprobante);
  assert.equal(servidor.sentry.captureException.llamadas.length, 1);
  caida = false;
  assert.match(textoDe((await cancelar(ana.navegador, estado, servidor)).html), /No se conectó nada/);
  assert.equal((await llavesDe(ana.tienda))[0]!.estado, "retirada");
});

// --- La vuelta que no conecta ---

test("cada final malo se guarda con su motivo, se explica y no deja llave", async () => {
  const FINALES: Array<[string, () => string, string, RegExp]> = [
    ["canceló en la ventana", () => "error=access_denied&error_reason=user_denied", "cancelada", /No se conectó nada/],
    ["canceló, y aun así llega un código", () => `error=access_denied&code=${codigoDeMeta([pagina()])}`, "cancelada", /No se conectó nada/],
    ["Meta dio otro error", () => "error=server_error&error_description=algo", "meta_no_responde", /Meta no contestó/],
    ["no trae nada", () => "x=1", "meta_no_responde", /Meta no contestó/],
    ["falta un permiso", () => `code=${codigoDeMeta("falta_permiso")}`, "falta_permiso", /Falta un permiso/],
    ["es personal", () => `code=${codigoDeMeta("cuenta_personal")}`, "cuenta_personal", /Tu Instagram es personal/],
    ["sin cuentas", () => `code=${codigoDeMeta("sin_cuentas")}`, "sin_cuentas", /No encontramos ninguna cuenta/],
    ["el código venció", () => "code=inventado", "codigo_vencido", /Esto se venció/],
  ];
  for (const [caso, resultado, motivo, dice] of FINALES) {
    const ana = await tiendaEnSuNavegador();
    const { boleto, estado } = await empezar(ana);
    await cambiarBoleto(ana.navegador, boleto);
    const { html } = await volverDeMeta(ana.navegador, estado, resultado());
    assert.match(textoDe(html), dice, caso);
    assert.doesNotMatch(html, /conexion=|<form|algo|user_denied/, caso);
    assert.deepEqual((await intentosDe(ana.tienda)).map(({ paso, motivo: guardado }) => [paso, guardado]), [["fallido", motivo]], caso);
    assert.deepEqual(await llavesDe(ana.tienda), [], caso);
    assert.deepEqual(delViaje(ana.navegador), [`__Host-vicino-listo-${estado.slice(0, 8)}`], `${caso}: no queda nada que cancelar`);
  }
});

test("si a una red se le quita algo del servidor a medio viaje: enseña la tienda sin a dónde ir, y lo que regrese dice que Meta no contestó", async () => {
  const CASOS: Array<[red: "instagram" | "messenger" | "whatsapp", falta: OpcionesDelServidor, sinIr: Fila]> = [
    ["messenger", { env: { META_LOGIN_CONFIG_MESSENGER: undefined } }, { destino: null }],
    ["messenger", { bandejaDeMeta: "" }, { destino: null }], ["instagram", { bandejaDeMeta: "" }, { destino: null }],
    ["whatsapp", { env: { WHATSAPP_APP_SECRET: undefined } }, { ventana: null }], ["whatsapp", { bandejaDeWhatsApp: "" }, { ventana: null }],
  ];
  for (const [red, falta, sinIr] of CASOS) {
    const servidor = await encender(db, cofre, { ...falta, meta: { fetch: () => assert.fail("no hay nada que preguntarle a Meta") } });
    const ana = await tiendaEnSuNavegador();
    // Empezo cuando todavia estaba todo: sin eso, «Conectar» ya no abre nada.
    const { boleto, estado } = await empezar(ana, red);
    const cambio = await (await cambiarBoleto(ana.navegador, boleto, servidor)).json() as Fila;
    assert.deepEqual(cambio, { red, tienda: "Panadería Ana", usuario: usuarioDe(ana.tienda), desde: "1 de marzo de 2026", ...sinIr });
    if (red === "whatsapp") await mandarCodigo(ana.navegador, estado, "cualquiera", { servidor });
    else await volverDeMeta(ana.navegador, estado, "code=cualquiera", servidor);
    assert.match(textoDe((await verListo(ana.navegador, estado, servidor)).html), /Meta no contestó No se conectó nada/, red);
    assert.deepEqual((await intentosDe(ana.tienda)).map(({ motivo }) => motivo), ["meta_no_responde"], red);
  }
});

// --- WhatsApp: la ventana la abre un guion, y el codigo lo manda la pagina ---

test("WhatsApp: el boleto dice con qué abrir la ventana, el código va a su ruta y «Listo» es el de las otras redes", async () => {
  const ana = await tiendaEnSuNavegador();
  const { irA, boleto, estado } = await empezar(ana, "whatsapp");
  assert.match(irA, /^https:\/\/conectar\.vicinomarket\.com\/conectar\/whatsapp#boleto=/);
  const { ventana: { segundos, ...ventana }, ...quien } = (await (await cambiarBoleto(ana.navegador, boleto)).json()) as { ventana: Fila };
  assert.deepEqual(quien, { red: "whatsapp", tienda: "Panadería Ana", usuario: usuarioDe(ana.tienda), desde: "1 de marzo de 2026" });
  assert.deepEqual(ventana, { app: CONFIGURADO.META_APP_ID, version: "v27.0", configuracion: CONFIGURADO.META_LOGIN_CONFIG_WHATSAPP, estado });
  assert.ok(Number(segundos) > 840 && Number(segundos) <= 900, `lo que le queda al viaje: ${segundos}`);

  const numero = telefono();
  const codigo = codigoDeMeta([{ ...numero, convive: true }]);
  // Lo que diga la ventana de que cuenta es no cuenta: solo valen el estado y el codigo.
  const cuerpo = JSON.stringify({ estado, codigo, red: "instagram", waba_id: "1".repeat(15), phone_number_id: "2".repeat(15), destino: "https://otro.example" });
  const respuesta = await mandarCodigo(ana.navegador, estado, codigo, { cuerpo });
  assert.equal(respuesta.status, 200);
  assert.deepEqual(await respuesta.json(), { clave: estado.slice(0, 8) }, "solo a donde ir");
  assert.match(respuesta.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(delViaje(ana.navegador), [`__Host-vicino-listo-${estado.slice(0, 8)}`, `__Host-vicino-red-${estado.slice(0, 8)}`]);

  const { html } = await verListo(ana.navegador, estado);
  assert.match(textoDe(html), /la tienda Panadería Ana \(@[^)]+\) reciba y conteste los mensajes de \+52 222 000 0000 en WhatsApp/);
  const comprobante = comprobanteDe(html);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "whatsapp", cuentas: [{ id: numero.cuenta_id, nombre: "+52 222 000 0000" }] });
  assert.ok("conexion" in (await s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, numero.cuenta_id))));
  assert.deepEqual(await filas("select phone_number_id, waba_id, numero_mostrado, origen, convive_con_telefono from public.canales_whatsapp where negocio_id = $1", [ana.tienda]),
    [{ phone_number_id: numero.cuenta_id, waba_id: numero.waba_id, numero_mostrado: "+52 222 000 0000", origen: "vendedor", convive_con_telefono: true }]);
  sinPases(s, [ana.navegador], [boleto, comprobante, codigo]);
});

test("quien dio el permiso de WhatsApp lo cancela en «Listo», y la llave se tira", async () => {
  const ana = await tiendaEnSuNavegador();
  const { estado, comprobante } = await hastaListo(ana, { red: "whatsapp", cuentas: [telefono()] });
  assert.match(textoDe((await cancelar(ana.navegador, estado)).html), /No se conectó nada/);
  assert.deepEqual(await llavesDe(ana.tienda), [{ estado: "retirada", retirada_por: "cancelada", llave_cifrada: null }]);
  assert.deepEqual(await s.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), YA_NO_SIRVE);
});

test("cada red vuelve por su puerta: por la otra no se conecta nada, no se le pregunta a Meta y no queda nada a medias", async () => {
  const servidor = await encender(db, cofre, { meta: { fetch: () => assert.fail("no se canjea nada por la puerta de otra red") } });
  for (const red of ["instagram", "messenger", "whatsapp"]) {
    const { navegador, tienda, estado } = await anteLaVentana(red, servidor);
    const antes = servidor.sentry.captureException.llamadas.length;
    if (red === "whatsapp") await volverDeMeta(navegador, estado, "code=uno-de-whatsapp", servidor);
    else assert.deepEqual(await (await mandarCodigo(navegador, estado, "uno-de-otra-red", { servidor })).json(), { clave: estado.slice(0, 8) });

    const { html } = await verListo(navegador, estado, servidor);
    assert.match(textoDe(html), /Esto se venció No se conectó nada/, red);
    assert.doesNotMatch(html, /conexion=|<form/, red);
    assert.deepEqual((await intentosDe(tienda)).map(({ paso, motivo }) => [paso, motivo]), [["fallido", "vencida"]], red);
    assert.deepEqual(await llavesDe(tienda), [], red);
    assert.deepEqual(delViaje(navegador), [`__Host-vicino-listo-${estado.slice(0, 8)}`], `${red}: no queda nada que cancelar`);
    assert.deepEqual(servidor.sentry.captureException.llamadas.slice(antes).map(([, contexto]) => (contexto as { tags: Fila }).tags),
      [{ action: "viaje-de-redes", paso: "volver", codigo: "otra_red" }], red);
  }
});

test("un código de WhatsApp solo vale en el navegador que abrió el boleto, y el viaje de los demás no se gasta", async () => {
  const { navegador, tienda, estado } = await anteLaVentana("whatsapp");
  const codigo = codigoDeMeta([telefono()]);
  const antes = s.argumentos.length;
  const otro = new Navegador("web");
  const deOtro = await mandarCodigo(otro, estado, codigo);
  assert.deepEqual([deOtro.status, await deOtro.json()], [410, SE_VENCIO], "no hay nada que enseñarle en «Listo»");
  assert.match(textoDe((await verListo(otro, estado)).html), /Esta página ya no sirve/);
  assert.deepEqual([s.argumentos.length, otro.cookies.length], [antes, 0], "sin su cookie no se pregunta nada a la base");
  // Con la de otro viaje, la base dice que no.
  const ajeno = await anteLaVentana("whatsapp");
  assert.equal((await mandarCodigo(ajeno.navegador, estado, codigo)).status, 410);
  assert.match(textoDe((await verListo(ajeno.navegador, estado)).html), /Esta página ya no sirve/);
  assert.deepEqual((await intentosDe(tienda)).map(({ paso }) => paso), ["abierto"]);

  await mandarCodigo(navegador, estado, codigo);
  assert.match(textoDe((await verListo(navegador, estado)).html), /Falta confirmarlo en VICINO/, "el bueno sigue valiendo");
});

test("el mismo código dos veces, seguidas o a la vez: se conecta una y la otra no estropea nada", async () => {
  for (const aLaVez of [false, true]) {
    const { navegador, tienda, estado } = await anteLaVentana("whatsapp");
    const codigo = codigoDeMeta([telefono()]);
    const mandar = () => mandarCodigo(navegador, estado, codigo);
    const respuestas = aLaVez ? await Promise.all([mandar(), mandar()]) : [await mandar(), await mandar()];
    // A la vez, la segunda llega cuando su navegador todavia no sabe como termino la primera.
    assert.deepEqual(respuestas.map(({ status }) => status).sort(), aLaVez ? [200, 410] : [200, 200]);
    assert.match(textoDe((await verListo(navegador, estado)).html), /Falta confirmarlo en VICINO/, `a la vez: ${aLaVez}`);
    assert.deepEqual((await intentosDe(tienda)).map(({ paso }) => paso), ["por_confirmar"]);
    assert.deepEqual((await llavesDe(tienda)).map(({ estado: suyo }) => suyo), ["pendiente"]);

    // Como si la primera respuesta se hubiera perdido: aqui ya no hay como terminar, y se dice.
    navegador.olvidar("__Host-vicino-listo-");
    const perdida = await mandar();
    assert.deepEqual([perdida.status, await perdida.json()], [410, SE_VENCIO]);
  }
});

test("un código de WhatsApp que no sirve termina en «Listo» con su motivo, y no deja llave", async () => {
  for (const [motivo, dice] of [
    ["codigo_vencido", /Esto se venció/], ["sin_cuentas", /No encontramos ningún número para conectar/],
    ["falta_permiso", /Falta un permiso/], ["meta_no_responde", /Meta no contestó/],
  ] as const) {
    const { navegador, tienda, estado } = await anteLaVentana("whatsapp");
    assert.deepEqual(await (await mandarCodigo(navegador, estado, codigoDeMeta(motivo))).json(), { clave: estado.slice(0, 8) }, "el motivo lo dice «Listo»");
    const { html } = await verListo(navegador, estado);
    assert.match(textoDe(html), dice, motivo);
    assert.doesNotMatch(html, /conexion=|<form/, motivo);
    assert.deepEqual((await intentosDe(tienda)).map(({ paso, motivo: guardado }) => [paso, guardado]), [["fallido", motivo]]);
    assert.deepEqual([await llavesDe(tienda), delViaje(navegador)], [[], [`__Host-vicino-listo-${estado.slice(0, 8)}`]], motivo);
  }
});

test("lo que no es un código, o no lo manda su página, no llega a la base y el viaje sigue vivo", async () => {
  const { navegador, estado } = await anteLaVentana("whatsapp");
  const codigo = codigoDeMeta([telefono()]);
  const antes = s.argumentos.length;
  const con = (cuerpo: object) => JSON.stringify({ estado, codigo, ...cuerpo });
  for (const cuerpo of [
    "", "{", "null", "[]", "{}", con({ codigo: undefined }), con({ codigo: "" }), con({ codigo: [codigo] }), con({ codigo: `${codigo}\n` }), con({ codigo: "con espacio" }),
    con({ codigo: "x".repeat(2_049) }), con({ estado: undefined }), con({ estado: estado.toUpperCase() }), con({ estado: `${estado}0` }), con({ relleno: "x".repeat(5_000) }),
  ]) {
    const respuesta = await mandarCodigo(navegador, estado, codigo, { cuerpo });
    assert.equal(respuesta.status, 400, cuerpo.slice(0, 60));
    assert.deepEqual(await respuesta.json(), SE_VENCIO);
  }
  for (const desde of ["https://otro.example/", VICINO, null]) assert.equal((await mandarCodigo(navegador, estado, codigo, { desde })).status, 403, String(desde));
  assert.equal(s.argumentos.length, antes);
  // Uno tan largo como el tope si cabe.
  assert.equal((await mandarCodigo(navegador, estado, "x".repeat(2_048))).status, 200);
  assert.match(textoDe((await verListo(navegador, estado)).html), /Esto se venció/);
});

test("si el servidor no puede con el código, lo dice, y con el mismo se intenta otra vez", async () => {
  let [frenado, cae] = [false, false];
  const servidor = await encender(db, cofre, {
    frenado: () => frenado, alLlamar: (funcion) => { if (cae && funcion === "recibir_vuelta_de_red") throw Object.assign(new Error("fetch failed"), { code: "" }); },
  });
  const { navegador, estado } = await anteLaVentana("whatsapp", servidor);
  const codigo = codigoDeMeta([telefono()]);
  const antes = servidor.argumentos.length;
  frenado = true;
  const muchas = await mandarCodigo(navegador, estado, codigo, { servidor });
  assert.deepEqual([muchas.status, await muchas.json()], [429, { error: "Hay muchas visitas desde tu internet. Espera un minuto y toca Reintentar." }]);
  assert.equal(servidor.argumentos.length, antes);
  [frenado, cae] = [false, true];
  const sinBase = await mandarCodigo(navegador, estado, codigo, { servidor });
  assert.deepEqual([sinBase.status, await sinBase.json()], [503, { error: "No pudimos terminar tu conexión. Inténtalo de nuevo en un momento." }]);
  cae = false;
  assert.equal((await mandarCodigo(navegador, estado, codigo, { servidor })).status, 200);
  assert.match(textoDe((await verListo(navegador, estado, servidor)).html), /Falta confirmarlo en VICINO/);
});

test("pasados los 15 minutos no abre, no vuelve y no se confirma", async () => {
  const vencer = (tienda: string) => filas("update redes_privadas.intentos set vence_at = now() - interval '1 second' where negocio_id = $1", [tienda]);
  const [ana, beto, caro, dani] = [await tiendaEnSuNavegador(), await tiendaEnSuNavegador(), await tiendaEnSuNavegador(), await anteLaVentana("whatsapp")];
  const sinAbrir = await empezar(ana);
  await vencer(ana.tienda);
  assert.equal((await cambiarBoleto(ana.navegador, sinAbrir.boleto)).status, 410);

  const sinVolver = await empezar(beto);
  await cambiarBoleto(beto.navegador, sinVolver.boleto);
  await vencer(beto.tienda);
  assert.match(textoDe((await volverDeMeta(beto.navegador, sinVolver.estado, `code=${codigoDeMeta([pagina()])}`)).html), /Esta página ya no sirve/);

  // En WhatsApp se entera la pagina que manda el codigo, que es la que tiene enfrente.
  await vencer(dani.tienda);
  const tarde = await mandarCodigo(dani.navegador, dani.estado, codigoDeMeta([telefono()]));
  assert.deepEqual([tarde.status, await tarde.json(), await llavesDe(dani.tienda)], [410, SE_VENCIO, []]);

  const { comprobante, cuentas, estado } = await hastaListo(caro);
  await vencer(caro.tienda);
  assert.deepEqual(await s.enMisRedes(caro.navegador, (a) => a.verConexion(comprobante)), YA_NO_SIRVE);
  assert.deepEqual(await s.enMisRedes(caro.navegador, (a) => a.confirmarConexion(comprobante, cuentas[0]!.cuenta_id)), { error: TEXTOS.yaNoVale });
  // El navegador tampoco la recuerda, y la pagina no afirma nada.
  caro.navegador.olvidar("__Host-");
  const { html } = await cancelar(caro.navegador, estado);
  assert.match(textoDe(html), /Esta página ya no sirve/);
  assert.doesNotMatch(textoDe(html), /No se conectó nada/);
});

// --- Lo que contesta la base al confirmar ---

test("al confirmar se dice por qué no: de otra tienda, ya tiene una, ya se usó o está suspendida", async () => {
  const [ana, beto, caro, dani] = [await tiendaEnSuNavegador(), await tiendaEnSuNavegador(), await tiendaEnSuNavegador(), await tiendaEnSuNavegador()];
  const deAna = await hastaListo(ana);
  const cuenta = deAna.cuentas[0]!;
  const confirmar = ({ navegador }: Quien, comprobante: string, id: string) => s.enMisRedes(navegador, (a) => a.confirmarConexion(comprobante, id));
  assert.ok("conexion" in (await confirmar(ana, deAna.comprobante, cuenta.cuenta_id)));
  assert.deepEqual(await confirmar(ana, deAna.comprobante, cuenta.cuenta_id), { error: TEXTOS.yaNoVale });

  const deBeto = await hastaListo(beto, { cuentas: [cuenta] });
  assert.deepEqual(await confirmar(beto, deBeto.comprobante, cuenta.cuenta_id), { error: `${TEXTOS.deOtraTienda} Si es tuya, escríbenos.` });
  // El equipo se entera, y solo de en qué red fue: ni la cuenta, ni su nombre, ni de quién es.
  const alEquipo = s.sentry.captureMessage.llamadas;
  assert.equal(alEquipo.length, 1);
  assert.deepEqual((alEquipo[0]![1] as { tags: Fila }).tags, { action: "viaje-de-redes", paso: "terminar", red: "instagram", motivo: "de_otra_tienda" });
  for (const dato of [cuenta.cuenta_id, cuenta.nombre, ana.tienda, beto.tienda]) assert.equal(JSON.stringify(alEquipo).includes(String(dato)), false, String(dato));

  const otra = await hastaListo(ana);
  assert.deepEqual(await confirmar(ana, otra.comprobante, otra.cuentas[0]!.cuenta_id), {
    error: "Ya tienes otra cuenta de esa red. Primero quítala abajo con «Quitar y borrar»: con «Desconectar» no basta.",
  });

  const [numero, segundo] = [telefono(), telefono()];
  const deCaro = await hastaListo(caro, { red: "whatsapp", cuentas: [numero] });
  assert.ok("conexion" in (await confirmar(caro, deCaro.comprobante, numero.cuenta_id)));
  const otroNumero = await hastaListo(caro, { red: "whatsapp", cuentas: [segundo] });
  assert.deepEqual(await confirmar(caro, otroNumero.comprobante, segundo.cuenta_id), {
    error: "Ya tienes otro número. Primero quítalo abajo con «Quitar y borrar»: con «Desconectar» no basta.",
  });

  const deDani = await hastaListo(dani);
  await filas("update public.profiles set is_hidden = true where id = $1", [dani.tienda]);
  assert.deepEqual(await confirmar(dani, deDani.comprobante, deDani.cuentas[0]!.cuenta_id), { error: TEXTOS.suspendida });
  assert.deepEqual(s.sentry.captureException.llamadas, [], "que la base diga que no, no es una falla");
  assert.equal(alEquipo.length, 1, "los demás rechazos los resuelve quien los lee");
});

// --- Apagado, frenado o roto ---

test("con la bandera apagada no existe nada: ni las direcciones ni las acciones", async () => {
  for (const bandera of ["", "0", "true"]) {
    const servidor = await encender(db, cofre, { bandera });
    const ana = await tiendaEnSuNavegador();
    for (const ruta of [
      "/conectar/instagram", "/conectar/whatsapp", "/conectar/listo", "/conectar/viaje.js", "/conectar/whatsapp.js",
      "/api/redes/boleto", "/api/redes/vuelta", "/api/redes/whatsapp/codigo", "/api/redes/cancelar",
    ]) {
      for (const sitio of [CONECTAR, VICINO]) for (const metodo of ["GET", "POST"]) {
        assert.equal((await servidor.pedir(ana.navegador, `${sitio}${ruta}`, { metodo })).status, 404, `${bandera}: ${metodo} ${sitio}${ruta}`);
      }
    }
    const NO_EXISTE = /NEXT_HTTP_ERROR_FALLBACK;404/;
    await assert.rejects(servidor.enMisRedes(ana.navegador, (a) => a.empezarConexion("instagram")), NO_EXISTE);
    await assert.rejects(servidor.enMisRedes(ana.navegador, (a) => a.verConexion(cofre.generarPase())), NO_EXISTE);
    await assert.rejects(servidor.enMisRedes(ana.navegador, (a) => a.confirmarConexion(cofre.generarPase(), "1")), NO_EXISTE);
    assert.deepEqual([servidor.argumentos, await intentosDe(ana.tienda)], [[], []], "no se pregunto nada a la base");
  }
});

test("cada ruta se cierra sola, aunque el proxy no corra delante", async () => {
  const ana = await tiendaEnSuNavegador();
  const RUTAS = [
    ["GET", "/conectar/instagram"], ["GET", "/conectar/listo"], ["POST", "/api/redes/boleto"], ["GET", "/api/redes/vuelta"], ["POST", "/api/redes/whatsapp/codigo"],
    ["POST", "/api/redes/cancelar"],
  ] as const;
  for (const [bandera, sitios] of [["", [CONECTAR, VICINO]], ["1", [VICINO, "https://vicino-git-rama.vercel.app"]]] as const) {
    const servidor = await encender(db, cofre, { bandera, sinProxy: true });
    for (const sitio of sitios) for (const [metodo, ruta] of RUTAS) {
      assert.equal((await servidor.pedir(ana.navegador, `${sitio}${ruta}`, { metodo, desde: `${sitio}/conectar/listo` })).status, 404, `${bandera}: ${metodo} ${sitio}${ruta}`);
    }
    assert.deepEqual(servidor.argumentos, []);
  }
});

test("con el freno puesto no se toca la base, y cada quien se entera", async () => {
  let frenado = false;
  const servidor = await encender(db, cofre, { frenado: () => frenado });
  const ana = await tiendaEnSuNavegador();
  const { boleto, estado } = await empezar(ana, "instagram", servidor);
  const antes = servidor.argumentos.length;
  frenado = true;
  assert.ok("error" in (await servidor.enMisRedes(ana.navegador, (a) => a.empezarConexion("instagram"))));
  const cambio = await cambiarBoleto(ana.navegador, boleto, servidor);
  assert.equal(cambio.status, 429);
  assert.match(((await cambio.json()) as { error: string }).error, /Espera un minuto/);
  assert.match(textoDe((await volverDeMeta(ana.navegador, estado, "code=x", servidor)).html), /Esta página ya no sirve/);
  assert.equal(servidor.argumentos.length, antes);
  frenado = false;
  assert.equal((await cambiarBoleto(ana.navegador, boleto, servidor)).status, 200, "el boleto no se gasto");

  const codigo = `code=${codigoDeMeta([pagina()])}`;
  const abierto = servidor.argumentos.length;
  frenado = true;
  assert.match(textoDe((await volverDeMeta(ana.navegador, estado, codigo, servidor)).html), /Esta página ya no sirve/);
  assert.equal(servidor.argumentos.length, abierto);
  frenado = false;
  assert.match(textoDe((await volverDeMeta(ana.navegador, estado, codigo, servidor)).html), /Falta confirmarlo en VICINO/, "la vuelta no se gasto");
  frenado = true;
  assert.match(textoDe((await cancelar(ana.navegador, estado, servidor)).html), /No pudimos cancelar\. Inténtalo de nuevo\./);
  assert.equal((await llavesDe(ana.tienda))[0]!.estado, "pendiente");
  frenado = false;
  assert.match(textoDe((await cancelar(ana.navegador, estado, servidor)).html), /No se conectó nada/);
});

test("si la base falla se dice, y ni Sentry ni la consola ven un pase, un nombre ni lo que dijo Postgres", async () => {
  let cae = "";
  const servidor = await encender(db, cofre, { alLlamar: (funcion) => {
    if (funcion === cae) throw Object.assign(new Error("new row violates check constraint"), { code: "23514", detail: "Failing row contains (secreto-de-la-fila)" });
  } });
  const consola = (["log", "info", "warn", "error"] as const).map((nivel) => mock.method(console, nivel, () => {}));
  try {
    const ana = await tiendaEnSuNavegador({ nombre: "Nombre Privado", negocio: undefined });
    cae = "empezar_conexion_de_red";
    const respuesta = await servidor.enMisRedes(ana.navegador, (a) => a.empezarConexion("instagram"));
    assert.deepEqual(respuesta, { error: "No pudimos abrir la conexión. Inténtalo de nuevo en un momento." });
    assert.equal(ana.navegador.cookies.length, 1, "sin intento no hay cookie");

    cae = "";
    const { boleto, estado } = await empezar(ana, "instagram", servidor);
    cae = "abrir_conexion_de_red";
    const cambio = await cambiarBoleto(ana.navegador, boleto, servidor);
    assert.equal(cambio.status, 503);
    assert.deepEqual(await cambio.json(), { error: "No pudimos abrir tu conexión. Inténtalo de nuevo en un momento." });
    cae = "";
    assert.equal((await cambiarBoleto(ana.navegador, boleto, servidor)).status, 200);

    cae = "recibir_vuelta_de_red";
    assert.match(textoDe((await volverDeMeta(ana.navegador, estado, "code=x", servidor)).html), /Esta página ya no sirve/);
    cae = "fallar_conexion_de_red";
    assert.match(textoDe((await volverDeMeta(ana.navegador, estado, "error=access_denied", servidor)).html), /No se conectó nada/, "la persona se entera igual");

    cae = "";
    const listo = await hastaListo(ana, { servidor });
    cae = "ver_conexion_de_red";
    assert.deepEqual(await servidor.enMisRedes(ana.navegador, (a) => a.verConexion(listo.comprobante)), { error: "No pudimos leer tu conexión. Inténtalo de nuevo en un momento." });
    cae = "terminar_conexion_de_red";
    assert.deepEqual(await servidor.enMisRedes(ana.navegador, (a) => a.confirmarConexion(listo.comprobante, listo.cuentas[0]!.cuenta_id)), { error: "No sabemos si se conectó. Inténtalo de nuevo en un momento.", enDuda: true });

    const avisos = servidor.sentry.captureException.llamadas;
    assert.deepEqual(avisos.map(([, contexto]) => (contexto as { tags: Fila }).tags), [
      { action: "viaje-de-redes", paso: "empezar", codigo: "23514" }, { action: "viaje-de-redes", paso: "abrir", codigo: "23514" },
      { action: "viaje-de-redes", paso: "volver", codigo: "23514" }, { action: "viaje-de-redes", paso: "fallar", codigo: "23514" },
      { action: "viaje-de-redes", paso: "ver", codigo: "23514" }, { action: "viaje-de-redes", paso: "terminar", codigo: "23514" },
    ]);
    sinPases(servidor, [ana.navegador], [boleto, listo.boleto, listo.comprobante]);
    const escrito = JSON.stringify([avisos.map(([error, contexto]) => [String(error), (error as Error).stack, { ...(error as object) }, contexto]), consola.map(({ mock: { calls } }) => calls.map((c) => c.arguments.map(String)))]);
    for (const dato of ["secreto-de-la-fila", "violates", "Nombre Privado", ana.tienda]) assert.equal(escrito.includes(dato), false, dato);
    assert.deepEqual(consola.map(({ mock: { calls } }) => calls.length), [0, 0, 0, 0]);
  } finally {
    for (const { mock: espia } of consola) espia.restore();
  }
});

test("si la base contesta otra cosa no se enseña nada a medias, y se avisa sin decir qué llegó", async () => {
  const servidor = await encender(db, cofre, { alLlamar: (funcion) => (funcion === "abrir_conexion_de_red" ? { red: "instagram", tienda: "Nombre Privado" } : undefined) });
  const ana = await tiendaEnSuNavegador();
  const { boleto } = await empezar(ana, "instagram", servidor);
  const cambio = await cambiarBoleto(ana.navegador, boleto, servidor);
  assert.equal(cambio.status, 503);
  const avisos = servidor.sentry.captureException.llamadas;
  assert.deepEqual(avisos.map(([, contexto]) => (contexto as { tags: Fila }).tags), [{ action: "viaje-de-redes", paso: "abrir", codigo: "forma_inesperada" }]);
  for (const escrito of [await cambio.text(), JSON.stringify(avisos.map(([error, contexto]) => [String(error), contexto]))]) assert.doesNotMatch(escrito, /Nombre Privado/);
});

test("si el canje con Meta truena, no se conecta nada y no queda ninguna llave: ni la que alcanzó a guardarse", async () => {
  const CASOS: Array<[caso: string, codigo: (cuenta: Cuenta) => string, motivo: string, llaves: Fila[]]> = [
    // La base no acepta una lista vacia: truena antes de guardar.
    ["antes de guardarla", () => codigoDeMeta([]), "meta_no_responde", []],
    ["después de guardarla", (cuenta) => codigoDeMeta([cuenta], { truena: true }), "cancelada", [{ estado: "retirada", retirada_por: "cancelada", llave_cifrada: null }]],
  ];
  for (const red of ["instagram", "whatsapp"]) for (const [cuando, nuevo, motivo, llaves] of CASOS) {
    const caso = `${red}, ${cuando}`;
    const servidor = await encender(db, cofre);
    const { navegador, tienda, boleto, estado } = await anteLaVentana(red, servidor);
    const codigo = nuevo(red === "whatsapp" ? telefono() : pagina());
    if (red === "whatsapp") assert.deepEqual(await (await mandarCodigo(navegador, estado, codigo, { servidor })).json(), { clave: estado.slice(0, 8) });
    else await volverDeMeta(navegador, estado, `code=${codigo}`, servidor);
    const { html } = await verListo(navegador, estado, servidor);
    assert.match(textoDe(html), /Meta no contestó No se conectó nada/, caso);
    assert.doesNotMatch(html, /conexion=|<form/, caso);
    assert.deepEqual((await intentosDe(tienda)).map(({ paso, motivo: guardado }) => [paso, guardado]), [["fallido", motivo]], caso);
    assert.deepEqual(await llavesDe(tienda), llaves, caso);
    assert.deepEqual(servidor.sentry.captureException.llamadas.map(([, contexto]) => (contexto as { tags: Fila }).tags.paso), ["canjear"], caso);
    // Instagram regresa con el codigo en la direccion: en WhatsApp no sale ni ahi.
    sinPases(servidor, [navegador], red === "whatsapp" ? [boleto, codigo] : [boleto]);
  }
});

test("nada de esto se guarda en ninguna caché, y un cuerpo que no es un boleto no llega a la base", async () => {
  const ana = await tiendaEnSuNavegador();
  const { boleto, estado } = await empezar(ana);
  const desde = `${CONECTAR}/conectar/instagram`;
  const antes = s.argumentos.length;
  for (const cuerpo of ["", "{", "null", "[]", "{}", JSON.stringify({ boleto: "corto" }), JSON.stringify({ boleto: [boleto] }), JSON.stringify({ boleto: `${boleto}\n` }), "x".repeat(100_000)]) {
    assert.equal((await s.pedir(ana.navegador, `${CONECTAR}/api/redes/boleto`, { metodo: "POST", cuerpo, desde })).status, 400, cuerpo.slice(0, 60));
  }
  for (const pedido of [{ desde: "https://otro.example/" }, { desde: VICINO }, { desde: null }]) {
    assert.equal((await s.pedir(ana.navegador, `${CONECTAR}/api/redes/boleto`, { metodo: "POST", cuerpo: JSON.stringify({ boleto }), ...pedido })).status, 403, String(pedido.desde));
  }
  assert.equal(s.argumentos.length, antes);
  const respuestas = [
    await s.pedir(ana.navegador, `${CONECTAR}/conectar/instagram`), await cambiarBoleto(ana.navegador, boleto), await cambiarBoleto(ana.navegador, boleto),
    await s.pedir(ana.navegador, `${CONECTAR}/api/redes/vuelta?state=${estado}&error=access_denied`), await s.pedir(ana.navegador, `${CONECTAR}/conectar/listo?v=${estado.slice(0, 8)}`),
    await s.pedir(ana.navegador, `${CONECTAR}/conectar/listo?v=../..`), await s.pedir(ana.navegador, `${CONECTAR}/api/redes/vuelta`),
    await s.pedir(ana.navegador, `${CONECTAR}/api/redes/cancelar`, { metodo: "POST", cuerpo: "v=x", desde: `${CONECTAR}/conectar/listo` }),
    await s.pedir(ana.navegador, `${CONECTAR}/conectar/whatsapp`), await mandarCodigo(ana.navegador, estado, "x"), await mandarCodigo(ana.navegador, "x", "x"),
    await mandarCodigo(ana.navegador, estado, "x", { desde: null }),
  ];
  for (const [i, respuesta] of respuestas.entries()) assert.match(respuesta.headers.get("cache-control") ?? "", /no-store/, String(i));
});

test("sobre la base de antes de 20261231000600, 20261231000700 y 20261231001100 el viaje tambien termina, y para cambiar de cuenta nos escribe", async () => {
  const deHoy = { db, s };
  db = await crearBaseDeRedes();
  try {
    for (const migracion of [MIGRACION, SOLTAR]) await aplicar(db, migracion);
    s = await encender(db, cofre);
    for (const red of ["instagram", "messenger", "whatsapp"]) {
      const ana = await tiendaEnSuNavegador();
      const conectarUna = async () => {
        const { comprobante, cuentas } = await hastaListo(ana, { red, cuentas: [red === "whatsapp" ? telefono() : pagina()] });
        return s.enMisRedes(ana.navegador, (a) => a.confirmarConexion(comprobante, cuentas[0]!.cuenta_id));
      };
      const terminado = await conectarUna();
      assert.ok("conexion" in terminado, `${red}: ${JSON.stringify(terminado)}`);
      assert.ok(!("paraQuitar" in terminado.conexion), `${red}: esa base no la sabe quitar`);
      assert.deepEqual(await conectarUna(), {
        error: red === "whatsapp"
          ? "Tu tienda ya tiene otro número en VICINO. Para cambiarlo, escríbenos a admin@vicinomarket.com."
          : "Tu tienda ya tiene otra cuenta de esa red en VICINO. Para cambiarla, escríbenos a admin@vicinomarket.com.",
      });
    }
  } finally {
    await db.close();
    ({ db, s } = deHoy);
  }
});
