// PostgreSQL en WASM, sin red, cuentas ni llaves reales: Meta es fingido.
//
// La revision de cada dia de lo que conecto cada tienda: que Meta siga mandando sus mensajes, que su llave siga valiendo y que
// su numero de WhatsApp siga funcionando con Meta. Cada cuenta queda anotada como esta, un tropiezo de Meta no cambia nada, si
// rechaza muchas llaves de varias tiendas no se tira ninguna, lo cifrado con una clave maestra anterior se vuelve a cifrar, y a
// Sentry va un solo aviso por corrida. La ruta, lo que habla con Meta y la base son los de verdad.
//
//   pnpm exec tsx scripts/test-revisar-mis-redes.ts
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { errorDeMeta } from "../apps/web/lib/pruebas/meta-falso";
import { ADMIN, entorno, idDeMeta, llamar, nuevaTienda, pagina, pasosEn, telefono, type Cuenta, type Fila } from "./lib/pglite-redes";
import {
  CANALES, CON_META, DE_LOS_AVISOS, TABLA, abrirBase, canalDe, cerrarBase, cofre, conectaElEquipo, db, filas, llavesDe, preparar, type Escena, type Preparada, type RedConMeta,
} from "./lib/tienda-con-meta";
import { encender, type OpcionesDelServidor, type Servidor } from "./lib/viaje-de-redes";

before(abrirBase);
after(cerrarBase);
/** Todo lo que hay ya se reviso hoy: no vuelve a tocar. */
const nadaPorRevisar = () => db.query("update redes_privadas.llaves set comprobada_at = now() where estado = 'activa'");
beforeEach(nadaPorRevisar);
/** Las que dejo el equipo en otra prueba. */
beforeEach(() => db.query("delete from public.canales_meta where origen = 'equipo'"));

type EnSuLugar = NonNullable<Preparada["enVivo"]["enSuLugar"]>;
const CEROS = { ok: true, revisadas: 0, caidas: 0, prendidas: 0, recifradas: 0, porRecifrar: 0, pendientes: 0 };
const VIVA = { llave: "activa", retirada_por: null, guardada: true };
const TIRADA = { llave: "retirada", retirada_por: "revocada", guardada: false };
const sinBase = () => { throw Object.assign(new Error("sin base"), { code: "57P01" }); };
const CAIDO = () => new TypeError("fetch failed");

/** Las que conecto el equipo se revisan solo con la bandeja de Instagram y Messenger: tienen su prueba al final. */
const SOLO_LAS_DE_TIENDAS = { bandeja: "0" };

/** Una corrida que termino, con lo que conto. */
async function corrida(servidor: Servidor): Promise<Fila> {
  const [una] = await servidor.revisar(SOLO_LAS_DE_TIENDAS);
  assert.equal(una!.status, 200, JSON.stringify(una!.cuerpo));
  return una!.cuerpo;
}

const pasaUnDia = (tienda: string) =>
  db.query("update redes_privadas.llaves set comprobada_at = now() - interval '24 hours' where negocio_id = $1 and estado = 'activa'", [tienda]);

/** Una tienda que conecto su cuenta hace dias: hoy toca revisarla. */
async function deHaceDias(escena: Escena = {}) {
  const ana = await preparar(escena);
  assert.equal((await ana.conectada()).estado, "conectado");
  await pasaUnDia(ana.tienda);
  ana.meta.peticiones.length = 0;
  // `cuenta` es donde se prenden sus avisos. En WhatsApp no es la que se conecta: esa es el numero.
  const { id, avisosEn: cuenta } = ana.cuentas[0]!;
  return { ...ana, red: escena.red ?? "messenger", id, cuenta };
}
type DeHaceDias = Awaited<ReturnType<typeof deHaceDias>>;

/** Una tras otra, repartidas entre esas redes. */
async function variasTiendas(cuantas: number, redes: readonly RedConMeta[] = CON_META): Promise<DeHaceDias[]> {
  const tiendas: DeHaceDias[] = [];
  for (let i = 0; i < cuantas; i += 1) tiendas.push(await deHaceDias({ red: redes[i % redes.length] }));
  return tiendas;
}

/** La misma que ya tenia, como la vuelve a compartir su tienda. */
const laMisma = ({ red, id, cuenta }: Pick<DeHaceDias, "red" | "id" | "cuenta">): Cuenta => ({
  cuenta_id: id,
  ...{ messenger: { pagina_id: cuenta, nombre: "Ana" }, instagram: { nombre: "Ana" }, whatsapp: { waba_id: cuenta, nombre: "+52 222 555 0101" } }[red],
});

/** La cuenta y su ultima llave. `hoy`: en esta prueba se supo algo de ella. */
const comoEsta = async (tienda: string) => (await filas(`
  select canales.conexion, l.estado as llave, l.retirada_por, l.llave_cifrada is not null as guardada,
         coalesce(l.comprobada_at > now() - interval '1 hour', false) as hoy
    from ${CANALES} join redes_privadas.llaves l on coalesce(l.canal_meta_id, l.canal_whatsapp_id) = canales.id
   where canales.negocio_id = $1 order by l.created_at desc limit 1`, [tienda]))[0];

/** Un solo servidor para varias tiendas: por cada una contesta su Meta, segun de quien es la llave. */
const entreTodas = (tiendas: ReadonlyArray<{ meta: Pick<Preparada["meta"], "secretas" | "fetch"> }>): { fetch: typeof fetch } => ({
  fetch: async (entrada, opciones) => {
    const llave = new Headers(opciones?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    const suya = tiendas.find(({ meta }) => meta.secretas.includes(llave)) ?? assert.fail("una llave que no es de ninguna");
    return suya.meta.fetch(entrada, opciones);
  },
});

const enSentry = ({ sentry }: Servidor) => ({
  avisos: sentry.captureMessage.llamadas.map(([titulo, contexto]) => {
    const { fingerprint, ...lo } = contexto as { fingerprint: string[] };
    return { titulo, ...lo, fingerprint: fingerprint.map((parte) => (/^\d{4}-\d\d-\d\d$/.test(parte) ? "ese día" : parte)) };
  }),
  fallos: sentry.captureException.llamadas.map(([, contexto]) => contexto!.tags),
});
const NADA = { avisos: [], fallos: [] };
const aviso = (titulo: string, cual: string, extra: Fila) => ({
  titulo, level: "warning", tags: { action: "cron_redes_revision" }, fingerprint: ["cron_redes_revision", cual],
  extra: { sinTirar: {}, caidas: {}, quedaron: {}, prendidas: {}, sinRevisar: {}, sinRecifrar: {}, ...extra },
});
const seFreno = (extra: Fila) => ({
  ...aviso("Meta rechazó muchas llaves de «Mis redes» a la vez: no se tiró ninguna", "", extra), level: "error", fingerprint: ["cron_redes_revision", "freno", "ese día"],
});
const seCayeron = (extra: Fila) => aviso("Se cayeron cuentas de «Mis redes»", "ese día", extra);
const noSePudo = (extra: Fila) => aviso("La revisión de «Mis redes» no pudo con todas las cuentas", "no_pudo", extra);

test("la que sigue bien se queda igual, y hasta el otro día no se le vuelve a preguntar", async () => {
  for (const red of CON_META) {
    const ana = await deHaceDias({ red });
    const desdeCuando = () => filas(`select conexion_at from ${CANALES} where negocio_id = $1`, [ana.tienda]);
    const desde = await desdeCuando();
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 });
    assert.deepEqual(ana.meta.pedidas(), {
      // De una pagina Meta dice que avisos tiene prendidos. De un Instagram no: se prenden otra vez, que no cambia nada.
      messenger: [`GET /${ana.cuenta}`, `GET /${ana.cuenta}/subscribed_apps`],
      instagram: [`POST /${ana.cuenta}/subscribed_apps`, `GET /${ana.cuenta}/conversations`],
      // Primero si el numero sigue funcionando con Meta: los avisos son de toda su cuenta de WhatsApp.
      whatsapp: [`GET /${ana.id}`, `GET /${ana.cuenta}/subscribed_apps`],
    }[red]);
    assert.ok(ana.meta.peticiones.every(({ conLimite, sinGuardar }) => conLimite && sinGuardar));
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: true });
    assert.deepEqual(await desdeCuando(), desde);

    assert.deepEqual(await corrida(ana.vicino), CEROS);
    assert.equal(ana.meta.peticiones.length, 2);
    assert.deepEqual(enSentry(ana.vicino), NADA);
  }
});

test("si Meta había dejado de mandar sus avisos, se vuelven a prender y se comprueba", async () => {
  for (const red of CON_META) {
    // De WhatsApp Meta no dice cuales manda, solo si manda.
    for (const quedaban of red === "whatsapp" ? [null] : [null, ["messages"]]) {
      const ana = await deHaceDias({ red });
      const completos = ana.meta.avisos.get(ana.cuenta);
      if (quedaban) ana.meta.avisos.set(ana.cuenta, quedaban);
      else ana.meta.avisos.delete(ana.cuenta);

      const seNota = red !== "instagram";
      assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1, prendidas: seNota ? 1 : 0 });
      assert.deepEqual(ana.meta.avisos.get(ana.cuenta), completos);
      if (seNota) {
        const susAvisos = `/${ana.cuenta}/subscribed_apps`;
        assert.deepEqual(ana.meta.pedidas(), [`GET /${ana.id}`, `GET ${susAvisos}`, `POST ${susAvisos}`, `GET ${susAvisos}`]);
      }
      assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: true });
      // Mientras estuvieron apagados no llego nada: quien vende no lo ve en ningun lado, y el equipo tiene que saberlo.
      assert.deepEqual(enSentry(ana.vicino), { avisos: seNota ? [seCayeron({ prendidas: { [red]: 1 } })] : [], fallos: [] });
    }
  }
});

const contesta = (que: EnSuLugar) => ({ enVivo }: DeHaceDias) => { enVivo.enSuLugar = que; };
const SE_CAEN: ReadonlyArray<{ caso: string; red: RedConMeta; pasa: (ana: DeHaceDias) => void; conexion: string; viva: boolean }> = [
  { caso: "la página ya no le da permiso a VICINO", red: "messenger", pasa: contesta(() => errorDeMeta(200, { status: 403 })), conexion: "falta_permiso", viva: true },
  { caso: "la cuenta ya no le da permiso a VICINO", red: "instagram", pasa: contesta(() => errorDeMeta(10, { status: 403 })), conexion: "falta_permiso", viva: true },
  { caso: "apagó los mensajes en Instagram", red: "instagram", pasa: ({ meta, cuenta }) => { meta.mensajesApagados.add(cuenta); }, conexion: "mensajes_apagados", viva: true },
  { caso: "volvió personal su Instagram", red: "instagram", pasa: ({ meta, cuenta }) => { meta.personales.add(cuenta); }, conexion: "reconectar", viva: false },
  { caso: "Meta rechaza la llave de su página", red: "messenger", pasa: contesta(() => errorDeMeta(190)), conexion: "reconectar", viva: false },
  { caso: "Meta rechaza la llave de su Instagram", red: "instagram", pasa: contesta(() => errorDeMeta(190)), conexion: "reconectar", viva: false },
  { caso: "su WhatsApp ya no le da permiso a VICINO", red: "whatsapp", pasa: contesta(() => errorDeMeta(200, { status: 403 })), conexion: "falta_permiso", viva: true },
  { caso: "Meta rechaza la llave de su WhatsApp", red: "whatsapp", pasa: contesta(() => errorDeMeta(190)), conexion: "reconectar", viva: false },
];

test("lo que se cayó queda anotado y se cuenta ese día, no todos; si se arregla, vuelve a estar bien", async () => {
  for (const { caso, red, pasa, conexion, viva } of SE_CAEN) {
    const ana = await deHaceDias({ red });
    pasa(ana);
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1, caidas: 1 }, caso);
    assert.deepEqual(await comoEsta(ana.tienda), { conexion, ...(viva ? VIVA : TIRADA), hoy: true }, caso);
    assert.equal((await ana.enPantalla()).estado, conexion, caso);
    const unaVez = { avisos: [seCayeron({ caidas: { [red]: 1 }, quedaron: { [conexion]: 1 } })], fallos: [] };
    assert.deepEqual(enSentry(ana.vicino), unaVez, caso);

    await pasaUnDia(ana.tienda);
    assert.deepEqual(await corrida(ana.vicino), viva ? { ...CEROS, revisadas: 1 } : CEROS, caso);
    if (viva) {
      ana.enVivo.enSuLugar = undefined;
      ana.meta.mensajesApagados.clear();
      await pasaUnDia(ana.tienda);
      assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 }, caso);
      assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: true }, caso);
    }
    assert.deepEqual(enSentry(ana.vicino), unaVez, caso);
  }
});

const TROPIEZOS: ReadonlyArray<readonly [caso: string, contesta: () => Response | Error]> = [
  ["Meta falla por dentro", () => errorDeMeta(2, { status: 500 })],
  ["Meta falla por dentro y dice que la llave no vale", () => errorDeMeta(190, { status: 500 })],
  ["una página de error", () => new Response("<html></html>", { status: 502 })],
  ["no hubo respuesta", CAIDO],
  ...[4, 17, 613, 80001, 80002, 80006, 80007].map((codigo) => [`va muy rápido (${codigo})`, () => errorDeMeta(codigo)] as const),
  ...[1, 2, 1200].map((codigo) => [`pide repetirlo después (${codigo})`, () => errorDeMeta(codigo)] as const),
];

test("un tropiezo de Meta no cambia nada ni tira la llave: queda pendiente y al otro día se repite", async () => {
  for (const red of CON_META) {
    const ana = await deHaceDias({ red });
    const [llave] = await llavesDe(ana.tienda);
    for (const [caso, responde] of TROPIEZOS) {
      ana.enVivo.enSuLugar = responde;
      assert.deepEqual(await corrida(ana.vicino), { ...CEROS, pendientes: 1 }, caso);
      assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: false }, caso);
      assert.deepEqual(await llavesDe(ana.tienda), [llave], caso);
    }
    assert.deepEqual(enSentry(ana.vicino), NADA, "nadie tiene nada que hacer");
    ana.enVivo.enSuLugar = undefined;
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 });
  }
});

test("un rechazo suelto no tira la llave: se vuelve a preguntar", async () => {
  for (const red of CON_META) {
    const ana = await deHaceDias({ red });
    let rechazos = 0;
    ana.enVivo.enSuLugar = () => (rechazos++ === 0 ? errorDeMeta(190) : undefined);
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 });
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: true });
  }
});

test("si Meta contesta algo que no se entiende la cuenta se queda como estaba, y el equipo se entera", async () => {
  const ana = await deHaceDias({ red: "messenger" });
  ana.enVivo.enSuLugar = () => errorDeMeta(100, { subcodigo: 33 });
  for (const vez of [1, 2]) {
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, pendientes: 1 });
    // Es lo mismo cada dia: siempre va al mismo problema.
    assert.deepEqual(enSentry(ana.vicino), { avisos: Array.from({ length: vez }, () => noSePudo({ sinRevisar: { 33: 1 } })), fallos: [] });
  }
  assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: false });

  const deLosAvisos = (contesta: (metodo: string) => unknown): EnSuLugar => ({ metodo, url }) =>
    url.pathname.endsWith("/subscribed_apps") ? Response.json(contesta(metodo)) : undefined;
  const PREGUNTA = ["GET", "GET"];
  for (const [caso, enSuLugar, porque, pide] of [
    ["dice que sí a prenderlos y luego no están", deLosAvisos((metodo) => (metodo === "POST" ? { success: true } : { data: [] })), "incompletos", [...PREGUNTA, "POST", "GET"]],
    ["no dice que sí", deLosAvisos((metodo) => (metodo === "POST" ? { success: false } : { data: [] })), "sin_codigo", [...PREGUNTA, "POST"]],
    // Un 200 sin la lista no dice que esten apagados: no hay nada que prender.
    ["no contesta con la lista", deLosAvisos(() => ({})), "sin_codigo", PREGUNTA],
  ] as const) {
    await nadaPorRevisar();
    const beto = await deHaceDias({ red: "messenger" });
    beto.enVivo.enSuLugar = enSuLugar;
    assert.deepEqual(await corrida(beto.vicino), { ...CEROS, pendientes: 1 }, caso);
    assert.deepEqual(beto.meta.peticiones.map(({ metodo }) => metodo), pide, caso);
    assert.deepEqual(enSentry(beto.vicino), { avisos: [noSePudo({ sinRevisar: { [porque]: 1 } })], fallos: [] }, caso);
  }
});

/** Desde cuando esta su WhatsApp fuera de la nube de Meta. */
const fueraDesde = async (tienda: string) =>
  (await filas<{ desde: Date | null }>("select fuera_de_la_nube_desde as desde from public.canales_whatsapp where negocio_id = $1", [tienda]))[0]!.desde;

test("si un número no está conectado con Meta, o Meta no lo dice, su cuenta se queda como estaba y con su llave, y el equipo se entera", async () => {
  for (const [caso, responde, porque] of [
    // Puede volver solo: al cambiar de telefono Meta lo saca unos minutos.
    ["dice que no", () => Response.json({ platform_type: "NOT_APPLICABLE" }), "fuera_de_la_nube"],
    ["no lo dice", () => Response.json({ id: "1" }), "sin_codigo"],
    // Que contesta Meta de un numero que su tienda desconecto desde el telefono no esta en su documentacion.
    ["dice que no existe", () => errorDeMeta(100, { subcodigo: 33 }), "33"],
  ] as const) {
    const ana = await deHaceDias({ red: "whatsapp" });
    ana.enVivo.enSuLugar = responde;
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, pendientes: 1 }, caso);
    assert.deepEqual(ana.meta.pedidas(), [`GET /${ana.id}`], caso);
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: false }, caso);
    assert.equal((await fueraDesde(ana.tienda)) !== null, porque === "fuera_de_la_nube", `${caso}: se anota solo si Meta lo dijo`);
    assert.deepEqual(enSentry(ana.vicino), { avisos: [noSePudo({ sinRevisar: { [porque]: 1 } })], fallos: [] }, caso);

    // En cuanto vuelve se revisa como cualquier otra, sin que su tienda haga nada.
    ana.enVivo.enSuLugar = undefined;
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 }, caso);
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: true }, caso);
  }
});

test("un número que salió de la nube de Meta se dice en «Mis redes» cuando Meta lo repite otro día, y se quita solo si vuelve o si se conecta otra vez", async () => {
  /** Lo que la revision le dijo a la base de ese numero. */
  const anotado = ({ vicino }: DeHaceDias) => vicino.argumentos.filter((args) => "p_sigue" in args).map(({ p_sigue }) => p_sigue);
  for (const vuelve of ["solo", "y se comprueba", "conectándolo otra vez"]) {
    const ana = await deHaceDias({ red: "whatsapp" });
    ana.enVivo.enSuLugar = () => Response.json({ platform_type: "NOT_APPLICABLE" });
    await corrida(ana.vicino);
    assert.ok(await fueraDesde(ana.tienda));
    assert.equal((await ana.enPantalla()).estado, "conectado", "puede estar cambiando de teléfono");

    // Paso mas de un dia y no se le ha podido preguntar otra vez: no se sabe si ya volvio.
    await filas(`update public.canales_whatsapp set fuera_de_la_nube_desde = fuera_de_la_nube_desde - interval '27 hours',
      fuera_de_la_nube_hasta = fuera_de_la_nube_hasta - interval '27 hours' where negocio_id = $1`, [ana.tienda]);
    const primero = await fueraDesde(ana.tienda);
    assert.equal((await ana.enPantalla()).estado, "conectado", "Meta lo dijo una sola vez");

    // Meta lo repite, y cuenta desde la primera.
    await corrida(ana.vicino);
    assert.deepEqual([await fueraDesde(ana.tienda), anotado(ana)], [primero, [false, false]]);
    assert.equal((await ana.enPantalla()).estado, "sin_meta");
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: false }, "su llave sirve: puede volver solo");
    const comprobado = await ana.comprobar();
    assert.ok("error" in comprobado && comprobado.error.endsWith("Si sigue igual, toca «Volver a conectar»."), JSON.stringify(comprobado));

    ana.enVivo.enSuLugar = undefined;
    if (vuelve === "solo") await corrida(ana.vicino);
    else {
      const comprobada = vuelve === "y se comprueba" ? await ana.comprobar() : { conexion: await ana.conectada() };
      assert.ok("conexion" in comprobada && comprobada.conexion.estado === "conectado", vuelve);
    }
    assert.deepEqual([await fueraDesde(ana.tienda), (await ana.enPantalla()).estado], [null, "conectado"], vuelve);
    const hastaAqui = anotado(ana).length;
    await pasaUnDia(ana.tienda);
    await corrida(ana.vicino);
    assert.equal(anotado(ana).length, hastaAqui, "del que está bien no se anota nada cada día");
  }

  // Volvio, y ahora lo que falta es un permiso: eso es lo que se dice.
  const beto = await deHaceDias({ red: "whatsapp" });
  beto.enVivo.enSuLugar = () => Response.json({ platform_type: "NOT_APPLICABLE" });
  await corrida(beto.vicino);
  beto.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? errorDeMeta(200, { status: 403 }) : undefined);
  await corrida(beto.vicino);
  assert.deepEqual([await fueraDesde(beto.tienda), (await beto.enPantalla()).estado, anotado(beto)], [null, "falta_permiso", [false, true]]);
});

test("«Comprobar» un WhatsApp que no está con Meta manda a conectarlo otra vez a quien puede; a quien ya no puede, a escribirnos", async () => {
  const ana = await deHaceDias({ red: "whatsapp" });
  ana.enVivo.enSuLugar = () => Response.json({ platform_type: "NOT_APPLICABLE" });
  const queHace = async () => {
    const comprobado = await ana.comprobar();
    return "error" in comprobado ? comprobado.error.split("Si sigue igual, ")[1] : JSON.stringify(comprobado);
  };
  assert.equal(await queHace(), "desconéctalo y vuelve a conectarlo.");
  await llamar(db, "authenticated", ADMIN, "habilitar_redes_de_vendedor", { p_negocio_id: ana.tienda, p_habilitado: false });
  assert.equal(await queHace(), "escríbenos.");
});

test("«Comprobar» un Instagram que ya es personal dice cómo cambiarlo: quien puede conectar vuelve a intentarlo; quien ya no puede, nos escribe", async () => {
  for (const [puede, luego] of [[true, "vuelve a intentarlo"], [false, "escríbenos"]] as const) {
    const ana = await deHaceDias({ red: "instagram" });
    ana.meta.personales.add(ana.cuenta);
    if (!puede) await llamar(db, "authenticated", ADMIN, "habilitar_redes_de_vendedor", { p_negocio_id: ana.tienda, p_habilitado: false });
    const comprobado = await ana.comprobar();
    assert.ok("conexion" in comprobado, JSON.stringify(comprobado));
    const { estado, aviso } = comprobado.conexion;
    assert.deepEqual([estado, aviso], ["reconectar", `Tu Instagram es personal. Cámbialo a cuenta profesional en la app de Instagram y ${luego}.`]);
  }
});

test("con la base de antes, que no guarda desde cuándo salió de la nube, la revisión y la pantalla siguen como siempre", async () => {
  const sinFuncion = (funcion: string) => {
    if (funcion === "anotar_numero_en_la_nube") throw Object.assign(new Error("Could not find the function"), { code: "PGRST202" });
  };
  const ana = await deHaceDias({ red: "whatsapp", servidor: { alLlamar: sinFuncion } });
  ana.enVivo.enSuLugar = () => Response.json({ platform_type: "NOT_APPLICABLE" });
  assert.deepEqual(await corrida(ana.vicino), { ...CEROS, pendientes: 1 });
  assert.equal((await ana.enPantalla()).estado, "conectado");
  assert.deepEqual(enSentry(ana.vicino), { avisos: [noSePudo({ sinRevisar: { fuera_de_la_nube: 1 } })], fallos: [] });
});

test("si Meta no admite la pregunta por los mensajes de un Instagram, eso no arregla ni descompone nada", async () => {
  const alPreguntar = (contesta: () => Response): EnSuLugar => ({ url }) => (url.pathname.endsWith("/conversations") ? contesta() : undefined);
  const noLaAdmite = alPreguntar(() => errorDeMeta(100));
  // Tampoco si dice que la llave no vale, que acaba de prender los avisos, ni si son las reglas de Europa y Japon.
  for (const enSuLugar of [noLaAdmite, alPreguntar(() => errorDeMeta(102)), alPreguntar(() => errorDeMeta(10, { status: 403, subcodigo: 2018336 }))]) {
    const ana = await deHaceDias({ red: "instagram" });
    ana.enVivo.enSuLugar = enSuLugar;
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 });
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: true });
    assert.deepEqual(enSentry(ana.vicino), NADA);
  }

  // Con los mensajes apagados, o sin permiso, no se sabe si ya lo arreglo.
  for (const [mal, pasa] of [
    ["mensajes_apagados", ({ meta, cuenta }: DeHaceDias) => { meta.mensajesApagados.add(cuenta); }],
    ["falta_permiso", ({ enVivo }: DeHaceDias) => { enVivo.enSuLugar = () => errorDeMeta(10, { status: 403 }); }],
  ] as const) {
    await nadaPorRevisar();
    const beto = await deHaceDias({ red: "instagram" });
    pasa(beto);
    assert.deepEqual(await corrida(beto.vicino), { ...CEROS, revisadas: 1, caidas: 1 });
    await pasaUnDia(beto.tienda);
    beto.enVivo.enSuLugar = noLaAdmite;
    beto.vicino.sentry.captureMessage.llamadas.length = 0;
    assert.deepEqual(await corrida(beto.vicino), { ...CEROS, pendientes: 1 }, mal);
    assert.deepEqual(await comoEsta(beto.tienda), { conexion: mal, ...VIVA, hoy: false }, mal);
    assert.deepEqual(enSentry(beto.vicino), { avisos: [noSePudo({ sinRevisar: { 100: 1 } })], fallos: [] }, mal);
  }
});

test("si Meta no ve vinculados su Instagram y su página, la cuenta se queda como estaba, el equipo se entera y «Comprobar» dice qué revisar", async () => {
  const ana = await deHaceDias({ red: "instagram" });
  ana.enVivo.enSuLugar = () => errorDeMeta(10, { status: 403, subcodigo: 2534077 });
  assert.deepEqual(await corrida(ana.vicino), { ...CEROS, pendientes: 1 });
  assert.deepEqual(enSentry(ana.vicino), { avisos: [noSePudo({ sinRevisar: { 2534077: 1 } })], fallos: [] });
  assert.deepEqual(await ana.comprobar(), {
    error: "Meta no pudo comprobar que tu Instagram y tu página de Facebook estén vinculados. Revisa que lo estén y que tengas activada la verificación en dos pasos.",
  });
  assert.deepEqual([await comoEsta(ana.tienda), (await ana.enPantalla()).estado], [{ conexion: "bien", ...VIVA, hoy: false }, "conectado"]);
});

test("la que se quedó en «Conectando…» se termina de conectar", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    ana.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? CAIDO() : undefined);
    assert.equal((await ana.conectada()).estado, "conectando");
    ana.enVivo.enSuLugar = undefined;
    assert.deepEqual(await corrida(ana.vicino), CEROS, "su llave se acaba de comprobar, al conectarla");
    await pasaUnDia(ana.tienda);
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 });
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: true });
    assert.ok(ana.meta.avisos.has(ana.cuentas[0]!.avisosEn));
    assert.deepEqual(enSentry(ana.vicino).avisos, [], "no se había caído: apenas se estaba conectando");
  }
});

test("con varias caídas va un solo aviso: cuántas y de qué red, sin decir de quién ni lo que escribió Meta", async () => {
  const caidas = [
    await deHaceDias({ red: "messenger" }), await deHaceDias({ red: "messenger" }), await deHaceDias({ red: "instagram" }), await deHaceDias({ red: "whatsapp" }),
  ];
  for (const { enVivo } of caidas) enVivo.enSuLugar = () => errorDeMeta(190, { mensaje: "Texto de Meta" });
  const apagada = await deHaceDias({ red: "instagram" });
  apagada.meta.mensajesApagados.add(apagada.cuenta);
  const todas = [...caidas, apagada, ...(await variasTiendas(3))];
  const servidor = await encender(db, cofre, { meta: entreTodas(todas) });

  const cuerpo = await corrida(servidor);
  assert.deepEqual(cuerpo, { ...CEROS, revisadas: 8, caidas: 5 });
  assert.deepEqual(enSentry(servidor), {
    avisos: [seCayeron({ caidas: { messenger: 2, instagram: 2, whatsapp: 1 }, quedaron: { reconectar: 4, mensajes_apagados: 1 } })], fallos: [],
  });
  const canales = await filas(`select id from ${CANALES} where negocio_id = any($1)`, [todas.map(({ tienda }) => tienda)]);
  assert.equal(canales.length, 8);
  const escrito = JSON.stringify([cuerpo, servidor.sentry.captureMessage.llamadas]);
  const deQuien = todas.flatMap(({ tienda, id, cuenta }) => [tienda, id, cuenta]);
  for (const algo of [...deQuien, ...canales.map(({ id }) => String(id)), "Texto de Meta", "Ana", "222 555"]) {
    assert.ok(!escrito.includes(algo), algo);
  }
});

// --- El freno ---

/** Lo que contesta Meta de una cuenta cuya llave hay que tirar. */
const rechaza = ({ red, meta, cuenta, enVivo }: DeHaceDias, vez: number): void => {
  // Volver personal su Instagram tambien la tira, aunque Meta no lo diga con un 190.
  if (red === "instagram" && vez % 2 === 1) meta.personales.add(cuenta);
  else enVivo.enSuLugar = () => errorDeMeta(190);
};
const seArregla = ({ meta, enVivo }: DeHaceDias): void => {
  meta.personales.clear();
  enVivo.enSuLugar = undefined;
};

/** Una sola tienda con esas redes, de hace dias, y Meta le rechaza todas. */
async function rechazadaEn(redes: readonly RedConMeta[]) {
  const [tienda, pasos] = [await nuevaTienda(db), pasosEn(db, cofre)];
  const secretas: string[] = [];
  for (const red of redes) {
    const { llave } = await pasos.conectar(tienda, red, red === "whatsapp" ? telefono() : pagina());
    assert.equal(await pasos.anotar(llave.id, "bien"), true);
    secretas.push(llave.valor);
  }
  await pasaUnDia(tienda);
  return { tienda, meta: { secretas, fetch: (async () => errorDeMeta(190)) satisfies typeof fetch } };
}

test("si Meta rechaza tres llaves o más, y son la mayoría, no se tira ninguna: va un solo aviso y al otro día se repite", async () => {
  const [rechazadas, bien, muda] = [await variasTiendas(3), await variasTiendas(2), await deHaceDias()];
  rechazadas.forEach(rechaza);
  // De esta Meta no dijo nada: no cuenta ni para un lado ni para el otro.
  muda.enVivo.enSuLugar = CAIDO;
  const servidor = await encender(db, cofre, { meta: entreTodas([...rechazadas, ...bien, muda]) });
  const susLlaves = async () => (await filas("select id, estado, llave_cifrada, comprobada_at from redes_privadas.llaves where negocio_id = any($1) order by id",
    [rechazadas.map(({ tienda }) => tienda)]));
  const antes = await susLlaves();
  assert.equal(antes.length, 3);

  assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 2, pendientes: 4 });
  assert.deepEqual(await susLlaves(), antes, "ni tiradas ni anotadas como comprobadas");
  for (const { tienda } of rechazadas) assert.deepEqual(await comoEsta(tienda), { conexion: "bien", ...VIVA, hoy: false });
  assert.deepEqual(enSentry(servidor), { avisos: [seFreno({ sinTirar: { messenger: 1, instagram: 1, whatsapp: 1 } })], fallos: [] });

  // Al otro dia dos ya contestan bien: la que sigue rechazada ya no es la mayoria, y esa si se tira.
  servidor.sentry.captureMessage.llamadas.length = 0;
  for (const una of [...rechazadas.slice(1), muda]) seArregla(una);
  assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 4, caidas: 1 });
  assert.deepEqual(await comoEsta(rechazadas[0]!.tienda), { conexion: "reconectar", ...TIRADA, hoy: true });
  assert.deepEqual(enSentry(servidor), { avisos: [seCayeron({ caidas: { [rechazadas[0]!.red]: 1 }, quedaron: { reconectar: 1 } })], fallos: [] });
});

test("con una o dos rechazadas, o con la mitad justa, se tiran: es cosa de cada tienda", async () => {
  for (const [malas, buenas, fuera, frena] of [
    [2, 0, 0, false], [3, 3, 0, false], [4, 3, 0, true],
    // Un numero que Meta dice que no esta en su nube tambien es de una llave que acepto.
    [3, 2, 1, false],
  ] as const) {
    await nadaPorRevisar();
    const [rechazadas, bien, sinNube] = [await variasTiendas(malas), await variasTiendas(buenas), await variasTiendas(fuera, ["whatsapp"])];
    rechazadas.forEach(rechaza);
    for (const { enVivo } of sinNube) enVivo.enSuLugar = () => Response.json({ platform_type: "NOT_APPLICABLE" });
    const servidor = await encender(db, cofre, { meta: entreTodas([...rechazadas, ...bien, ...sinNube]) });
    const caso = `${malas} de ${malas + buenas + fuera}`;
    assert.deepEqual(await corrida(servidor), {
      ...CEROS, ...(frena ? { revisadas: buenas, pendientes: malas + fuera } : { revisadas: malas + buenas, caidas: malas, pendientes: fuera }),
    }, caso);
    for (const { tienda } of rechazadas) {
      assert.deepEqual(await comoEsta(tienda), frena ? { conexion: "bien", ...VIVA, hoy: false } : { conexion: "reconectar", ...TIRADA, hoy: true }, caso);
    }
    assert.equal(enSentry(servidor).avisos.length, 1, caso);
  }
});

test("si falla una sola red también se frena, aunque sus llaves no sean la mayoría de todas, y al otro día siguen conectadas", async () => {
  const [rechazadas, bien] = [await variasTiendas(4, ["instagram"]), await variasTiendas(6, ["messenger", "whatsapp"])];
  for (const { enVivo } of rechazadas) enVivo.enSuLugar = () => errorDeMeta(190);
  const servidor = await encender(db, cofre, { meta: entreTodas([...rechazadas, ...bien]) });
  assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 6, pendientes: 4 });
  assert.deepEqual(enSentry(servidor), { avisos: [seFreno({ sinTirar: { instagram: 4 } })], fallos: [] });

  rechazadas.forEach(seArregla);
  assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 4 });
  for (const una of rechazadas) assert.equal((await una.enPantalla()).estado, "conectado");
});

test("si las tres rechazadas son de una sola tienda se tiran: es ella la que le quitó el permiso a VICINO, y si no se quedarían para siempre", async () => {
  for (const sanas of [0, 2]) {
    await nadaPorRevisar();
    const [ana, bien] = [await rechazadaEn(CON_META), await variasTiendas(sanas)];
    const servidor = await encender(db, cofre, { meta: entreTodas([ana, ...bien]) });
    assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 3 + sanas, caidas: 3 }, `con otras ${sanas}`);
    assert.deepEqual((await llavesDe(ana.tienda)).map(({ retirada_por }) => retirada_por), ["revocada", "revocada", "revocada"]);
  }

  // Dos a las que les pasa lo mismo el mismo dia ya no son casualidad.
  await nadaPorRevisar();
  const dos = [await rechazadaEn(["messenger", "instagram"]), await rechazadaEn(["messenger", "instagram"])];
  const servidor = await encender(db, cofre, { meta: entreTodas(dos) });
  assert.deepEqual(await corrida(servidor), { ...CEROS, pendientes: 4 });
  assert.deepEqual(enSentry(servidor), { avisos: [seFreno({ sinTirar: { messenger: 2, instagram: 2 } })], fallos: [] });
});

test("la rechazada que ya no es de la cuenta, o que la base no deja tirar, se queda como está", async () => {
  for (const red of CON_META) {
    await nadaPorRevisar();
    const [ana, beto] = [await deHaceDias({ red }), await deHaceDias({ red })];
    rechaza(ana, 0);
    let nueva: string | undefined;
    // Ana la vuelve a conectar cuando Meta ya rechazo la anterior y falta tirarla.
    const servidor = await encender(db, cofre, { meta: entreTodas([ana, beto]), alLlamar: async (que) => {
      if (que !== "anotar_conexion_de_red" || nueva || ana.meta.peticiones.length < 2) return;
      nueva = (await pasosEn(db, cofre).conectar(ana.tienda, red, laMisma(ana))).llave.cifrada;
    } });
    assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 1, pendientes: 1 }, red);
    assert.deepEqual((await llavesDe(ana.tienda)).at(-1), { estado: "activa", retirada_por: null, llave_cifrada: nueva }, red);
    assert.deepEqual(enSentry(servidor), NADA, red);

    await nadaPorRevisar();
    const carla = await deHaceDias({ red });
    rechaza(carla, 0);
    const sinTirarla = await encender(db, cofre, { meta: carla.meta, alLlamar: (que) => (que === "anotar_conexion_de_red" ? sinBase() : undefined) });
    assert.deepEqual(await corrida(sinTirarla), { ...CEROS, pendientes: 1 }, red);
    assert.deepEqual(await comoEsta(carla.tienda), { conexion: "bien", ...VIVA, hoy: false }, red);
    assert.deepEqual(enSentry(sinTirarla), { avisos: [], fallos: [{ action: "llaveDeCanal", red, paso: "anotar" }] }, red);
  }
});

// --- La clave maestra ---

const SIN_LA_1 = { ...entorno(2), REDES_LLAVE_MAESTRA_1: "" };

test("lo cifrado con la clave maestra anterior se vuelve a cifrar con la vigente, conteste Meta o no", async () => {
  for (const red of CON_META) {
    for (const responde of [true, false]) {
      const ana = await deHaceDias({ red });
      if (!responde) ana.enVivo.enSuLugar = CAIDO;
      const conLas2 = await encender(db, cofre, { meta: ana.meta, env: entorno(2) });
      assert.deepEqual(await corrida(conLas2), { ...CEROS, [responde ? "revisadas" : "pendientes"]: 1, recifradas: 1 });
      const [llave] = await llavesDe(ana.tienda);
      assert.match(llave!.llave_cifrada!, /^v1\.2\./);

      // Sin la anterior se sigue abriendo, y es la misma llave.
      ana.enVivo.enSuLugar = undefined;
      ana.meta.peticiones.length = 0;
      await pasaUnDia(ana.tienda);
      const conLa2 = await encender(db, cofre, { meta: ana.meta, env: SIN_LA_1 });
      assert.deepEqual(await corrida(conLa2), { ...CEROS, revisadas: 1 });
      assert.equal(ana.meta.peticiones[0]!.bearer, ana.meta.llave);
      assert.deepEqual(await llavesDe(ana.tienda), [llave], "ya estaba con la vigente: no se vuelve a escribir");
      for (const servidor of [conLas2, conLa2]) assert.deepEqual(enSentry(servidor), NADA);
    }
  }
});

test("si su tienda la volvió a conectar mientras tanto, la llave nueva no se toca", async () => {
  for (const red of CON_META) {
    const ana = await deHaceDias({ red });
    const viaje = pasosEn(db, cofre);
    let nueva: Awaited<ReturnType<typeof viaje.conectar>>["llave"] | undefined;
    const servidor = await encender(db, cofre, { meta: ana.meta, env: entorno(2), alLlamar: async (que) => {
      if (que !== "recifrar_llave_de_red" || nueva) return;
      nueva = (await viaje.conectar(ana.tienda, red, laMisma(ana))).llave;
    } });
    assert.deepEqual(await corrida(servidor), { ...CEROS, pendientes: 1 });
    const [vieja, suya] = await llavesDe(ana.tienda);
    assert.deepEqual(vieja, { estado: "retirada", retirada_por: "reemplazada", llave_cifrada: null });
    assert.deepEqual(suya, { estado: "activa", retirada_por: null, llave_cifrada: nueva!.cifrada });
    assert.deepEqual(await comoEsta(ana.tienda), { conexion: "conectando", ...VIVA, hoy: true }, "lo que se supo es de la anterior: no se le anota a la nueva");
    assert.deepEqual(enSentry(servidor), NADA);
  }
});

test("si no se puede volver a cifrar, la llave se queda como estaba, la cuenta se revisa igual y se dice", async () => {
  const CASOS: ReadonlyArray<readonly [caso: string, servidor: OpcionesDelServidor, porque: string]> = [
    ["la base no contesta", { env: entorno(2), alLlamar: (que) => (que === "recifrar_llave_de_red" ? sinBase() : undefined) }, "57P01"],
    ["la 2 es la misma clave que la 1", { env: { ...entorno(2), REDES_LLAVE_MAESTRA_2: entorno(1).REDES_LLAVE_MAESTRA_1 } }, "CofreSinConfigurar"],
  ];
  for (const [caso, opciones, porque] of CASOS) {
    const ana = await deHaceDias();
    const [antes] = await llavesDe(ana.tienda);
    const servidor = await encender(db, cofre, { ...opciones, meta: ana.meta });
    assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 1, porRecifrar: 1 }, caso);
    assert.deepEqual(await llavesDe(ana.tienda), [antes], caso);
    assert.deepEqual(enSentry(servidor), { avisos: [noSePudo({ sinRecifrar: { [porque]: 1 } })], fallos: [] }, caso);
  }
});

test("una llave que no abre no se tira ni se le enseña a Meta: queda pendiente y va un solo aviso", async () => {
  const [ana, beto] = [await deHaceDias({ red: "messenger" }), await deHaceDias({ red: "instagram" })];
  const guardadas = [await llavesDe(ana.tienda), await llavesDe(beto.tienda)];
  const servidor = await encender(db, cofre, { meta: entreTodas([ana, beto]), env: SIN_LA_1 });
  assert.deepEqual(await corrida(servidor), { ...CEROS, pendientes: 2, porRecifrar: 2 });
  assert.deepEqual([await llavesDe(ana.tienda), await llavesDe(beto.tienda)], guardadas);
  assert.deepEqual([ana, beto].flatMap(({ meta }) => meta.peticiones), []);
  assert.deepEqual(enSentry(servidor), { avisos: [noSePudo({ sinRevisar: { LlaveQueNoAbre: 2 }, sinRecifrar: { LlaveQueNoAbre: 2 } })], fallos: [] });
  assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: false });
});

// --- Lo que no hay que revisar, o no se puede ---

/** Un Meta al que no se le puede preguntar nada. */
const MUDO = { fetch: async () => assert.fail("a Meta no se le pregunta") };

test("sin ninguna que revisar no se le pregunta nada a Meta, y no hace falta tener nada configurado", async () => {
  const servidor = await encender(db, cofre, { meta: MUDO, env: { META_APP_ID: "", META_APP_SECRET: "", REDES_LLAVE_MAESTRA_ACTIVA: "" } });
  assert.deepEqual(await corrida(servidor), CEROS);
  assert.deepEqual(enSentry(servidor), NADA);
});

test("si a VICINO le falta algo configurado lo dice una vez y no toca ninguna", async () => {
  const [ana, beto] = [await deHaceDias({ red: "messenger" }), await deHaceDias({ red: "instagram" })];
  const antes = [await llavesDe(ana.tienda), await llavesDe(beto.tienda)];
  for (const [falta, env] of [
    ["META_APP_ID", { META_APP_ID: "" }],
    // Es la misma app: sin el App Secret de las otras dos vale el de WhatsApp.
    ["META_APP_SECRET", { META_APP_SECRET: "", WHATSAPP_APP_SECRET: "" }],
    ["REDES_LLAVE_MAESTRA", { REDES_LLAVE_MAESTRA_ACTIVA: "" }],
    ["REDES_LLAVE_MAESTRA", { REDES_LLAVE_MAESTRA_ACTIVA: "2", REDES_LLAVE_MAESTRA_2: "" }],
  ] as const) {
    const pasos: string[] = [];
    const servidor = await encender(db, cofre, { meta: MUDO, env, alLlamar: (que) => { pasos.push(que); } });
    assert.deepEqual(await servidor.revisar(SOLO_LAS_DE_TIENDAS), [{ status: 500, cuerpo: { ok: false, error: "not_configured", pendientes: 2 } }], falta);
    assert.deepEqual(pasos, ["vencer_conexiones_de_red", "llaves_de_red_por_revisar"], falta);
    const { avisos, fallos } = { avisos: servidor.sentry.captureMessage.llamadas, fallos: servidor.sentry.captureException.llamadas };
    assert.deepEqual([avisos, fallos], [[["No se puede revisar «Mis redes»: falta algo configurado", { level: "error", tags: { action: "cron_redes_revision", falta } }]], []], falta);
  }
  assert.deepEqual([await llavesDe(ana.tienda), await llavesDe(beto.tienda)], antes);
  assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: false });
});

test("sin el App Secret de WhatsApp solo esas cuentas quedan pendientes, y se dice", async () => {
  const [ana, beto] = [await deHaceDias({ red: "messenger" }), await deHaceDias({ red: "whatsapp" })];
  const servidor = await encender(db, cofre, { meta: entreTodas([ana, beto]), env: { WHATSAPP_APP_SECRET: "" } });
  assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 1, pendientes: 1 });
  assert.deepEqual([ana.meta.peticiones.length, beto.meta.peticiones.length], [2, 0]);
  assert.deepEqual(await comoEsta(beto.tienda), { conexion: "bien", ...VIVA, hoy: false });
  assert.deepEqual(enSentry(servidor), { avisos: [noSePudo({ sinRevisar: { CofreSinConfigurar: 1 } })], fallos: [] });
});

const suelta = async ({ tienda, red }: DeHaceDias) => assert.equal(await pasosEn(db, cofre).desconectar(tienda, red, (await canalDe(tienda)).id), true);
const SE_VA: ReadonlyArray<readonly [caso: string, hacer: (ana: DeHaceDias) => Promise<unknown>]> = [
  ["la soltó", suelta],
  ["se dio de baja", ({ tienda }) => db.query("delete from public.profiles where id = $1", [tienda])],
];

test("si la soltó o se dio de baja mientras tanto, a Meta ya no se le pide nada", async () => {
  for (const red of CON_META) {
    for (const [caso, hacer] of SE_VA) {
      const ana = await deHaceDias({ red });
      // Ya estaba en la lista de hoy: pasa justo antes de que le toque.
      const servidor = await encender(db, cofre, { meta: ana.meta, env: entorno(2), alLlamar: async (que) => {
        if (que === TABLA[red]) await hacer(ana);
      } });
      assert.deepEqual(await corrida(servidor), CEROS, caso);
      assert.deepEqual(ana.meta.peticiones, [], caso);
      assert.deepEqual(enSentry(servidor), NADA, caso);
    }
  }
});

/**
 * Una corrida que se encuentra los avisos apagados, porque la tienda acaba de pedir soltar su cuenta o darse de baja. Los
 * vuelve a prender, y entonces la tienda termina de irse.
 */
async function seVaAMedias(red: RedConMeta, hacer: (typeof SE_VA)[number][1], { antes, luego, alLlamar }: {
  antes?: (ana: DeHaceDias) => Promise<unknown>;
  /** Lo que contesta Meta cuando ya se fue. */
  luego?: EnSuLugar;
  alLlamar?: OpcionesDelServidor["alLlamar"];
} = {}) {
  const ana = await deHaceDias({ red });
  await antes?.(ana);
  ana.meta.avisos.delete(ana.cuenta);
  const servidor = await encender(db, cofre, { alLlamar, meta: { fetch: async (entrada, opciones) => {
    const contesta = await ana.meta.fetch(entrada, opciones);
    if (opciones?.method === "POST") {
      assert.ok(ana.meta.avisos.has(ana.cuenta));
      await hacer(ana);
      ana.enVivo.enSuLugar = luego;
    }
    return contesta;
  } } });
  const cuerpo = await corrida(servidor);
  const quitados = ana.meta.pedidas().filter((pedida) => pedida.startsWith("DELETE"));
  return { ana, servidor, cuerpo, quitados, siguen: ana.meta.avisos.has(ana.cuenta) };
}

test("si la suelta o se da de baja cuando ya se volvieron a prender, se apagan otra vez", async () => {
  for (const red of CON_META) {
    for (const [caso, hacer] of SE_VA) {
      // También si Meta ya no contesta cómo quedaron.
      for (const luego of [undefined, ({ metodo }) => (metodo === "GET" ? CAIDO() : undefined)] satisfies Array<EnSuLugar | undefined>) {
        const { ana, servidor, cuerpo, quitados, siguen } = await seVaAMedias(red, hacer, { luego });
        assert.deepEqual([quitados, siguen], [[`DELETE /${ana.cuenta}/subscribed_apps`], false], caso);
        assert.deepEqual(cuerpo, CEROS, "ya no es de nadie: ni se prendió ni queda pendiente");
        assert.deepEqual(enSentry(servidor), NADA, caso);
        ana.sinRastro(servidor);
      }
    }
  }
});

test("si por esa página o esa cuenta de WhatsApp recibe alguien más, o su tienda la volvió a conectar, los avisos se quedan", async () => {
  const beto = () => nuevaTienda(db, { nombre: "Beto" });
  const DE_BETO = {
    messenger: async ({ cuenta }: DeHaceDias) => db.query(
      "insert into public.canales_meta (negocio_id, plataforma, cuenta_id, pagina_id, conectado_por) values ($1, 'instagram', $2, $3, $4)",
      [await beto(), idDeMeta(), cuenta, ADMIN]),
    whatsapp: async ({ cuenta }: DeHaceDias) => pasosEn(db, cofre).conectar(await beto(), "whatsapp", telefono(cuenta)),
  };
  for (const red of ["messenger", "whatsapp"] as const) {
    for (const [caso, hacer] of SE_VA) {
      const { quitados, siguen, cuerpo } = await seVaAMedias(red, hacer, { antes: DE_BETO[red] });
      assert.deepEqual([quitados, siguen], [[], true], caso);
      assert.deepEqual(cuerpo, { ...CEROS, pendientes: 1, prendidas: 1 }, caso);
    }
  }
  for (const red of CON_META) {
    const { quitados, siguen, servidor } = await seVaAMedias(red, async (ana) => {
      await suelta(ana);
      await pasosEn(db, cofre).conectar(ana.tienda, red, laMisma(ana));
    });
    assert.deepEqual([quitados, siguen, enSentry(servidor).fallos], [[], true, []], red);
  }
});

test("si Meta no quiere apagarlos queda de qué cuenta quitarlos a mano; si no se sabe de quién es, se dejan", async () => {
  for (const red of CON_META) {
    for (const [caso, hacer] of SE_VA) {
      const noQuiere = await seVaAMedias(red, hacer, { luego: ({ metodo }) => (metodo === "DELETE" ? errorDeMeta(100) : undefined) });
      assert.deepEqual(noQuiere.servidor.sentry.captureMessage.llamadas.map(([, contexto]) => contexto), [
        { level: "warning", tags: { action: "apagarAvisos", red, paso: "quitar", codigo: "100" }, extra: { cuentaEnMeta: noQuiere.ana.cuenta } }], caso);

      let leidas = 0;
      const sinSaber = await seVaAMedias(red, hacer, { alLlamar: (que) => (que === TABLA[red] && ++leidas === 2 ? sinBase() : undefined) });
      assert.deepEqual([leidas, sinSaber.quitados, sinSaber.siguen], [2, [], true], caso);
      assert.deepEqual(enSentry(sinSaber.servidor).fallos, [{ action: "apagarAvisos", red, paso: "releer" }], caso);
    }
  }
});

test("la de una tienda suspendida o en pausa también se revisa, y sigue en pausa", async () => {
  for (const red of CON_META) {
    const ana = await deHaceDias({ red });
    await db.query("update public.profiles set is_hidden = true where id = $1", [ana.tienda]);
    await db.query(`update public.${TABLA[red]} set estado = 'pausado' where negocio_id = $1`, [ana.tienda]);
    assert.deepEqual(await corrida(ana.vicino), { ...CEROS, revisadas: 1 });
    const { estado, conexion } = await canalDe(ana.tienda);
    assert.deepEqual([estado, conexion], ["pausado", "bien"]);
  }
});

test("también tira las llaves que nadie confirmó a tiempo; si eso falla se dice, y lo demás se revisa igual", async () => {
  for (const falla of [true, false]) {
    const [ana, beto] = [await deHaceDias(), await nuevaTienda(db)];
    await pasosEn(db, cofre).hastaConfirmar(beto, "instagram", [pagina()]);
    await db.query("update redes_privadas.intentos set vence_at = now() - interval '1 minute' where negocio_id = $1", [beto]);
    const servidor = await encender(db, cofre, { meta: ana.meta, alLlamar: (que) => (falla && que === "vencer_conexiones_de_red" ? sinBase() : undefined) });
    assert.deepEqual(await corrida(servidor), { ...CEROS, revisadas: 1 });
    const [suya] = await llavesDe(beto);
    assert.deepEqual([suya!.estado, suya!.llave_cifrada === null], falla ? ["pendiente", false] : ["retirada", true]);
    assert.deepEqual(enSentry(servidor), { avisos: [], fallos: falla ? [{ action: "cron_redes_revision", paso: "vencer" }] : [] });
  }
});

test("si la base todavía no tiene las conexiones de cada tienda, no hay nada que revisar", async () => {
  const noExiste = () => { throw Object.assign(new Error("Could not find the function"), { code: "PGRST202" }); };
  const pasos: string[] = [];
  const servidor = await encender(db, cofre, { meta: MUDO, alLlamar: (que) => { pasos.push(que); return noExiste(); } });
  assert.deepEqual(await servidor.revisar(SOLO_LAS_DE_TIENDAS), [{ status: 200, cuerpo: { ok: true, omitido: "sin_migracion" } }]);
  assert.deepEqual([pasos, enSentry(servidor)], [["vencer_conexiones_de_red"], NADA]);
});

test("si la base falla no es que todo esté bien", async () => {
  const ana = await deHaceDias();
  const conFalla = (en: string) => encender(db, cofre, { meta: ana.meta, alLlamar: (que) => (que === en ? sinBase() : undefined) });

  const sinLista = await conFalla("llaves_de_red_por_revisar");
  assert.deepEqual(await sinLista.revisar(), [{ status: 500, cuerpo: { ok: false, error: "query_failed" } }]);
  assert.deepEqual(enSentry(sinLista), { avisos: [], fallos: [{ action: "cron_redes_revision", paso: "revisar" }] });

  const sinCuenta = await conFalla("canales_meta");
  assert.deepEqual(await corrida(sinCuenta), { ...CEROS, pendientes: 1 });
  assert.deepEqual(ana.meta.peticiones, [], "sin saber si la soltó, a Meta no se le pide nada");
  assert.deepEqual(enSentry(sinCuenta), { avisos: [noSePudo({ sinRevisar: { "57P01": 1 } })], fallos: [] });

  const sinAnotar = await conFalla("anotar_conexion_de_red");
  assert.deepEqual(await corrida(sinAnotar), { ...CEROS, pendientes: 1 });
  assert.deepEqual(enSentry(sinAnotar), { avisos: [], fallos: [{ action: "llaveDeCanal", red: "messenger", paso: "anotar" }] });
  assert.deepEqual(await comoEsta(ana.tienda), { conexion: "bien", ...VIVA, hoy: false });

  // Aunque no quede anotado, el equipo se entera de que Meta habia dejado de mandar sus mensajes: manana ya no se nota.
  ana.meta.avisos.delete(ana.cuenta);
  const sinAnotarPrendida = await conFalla("anotar_conexion_de_red");
  assert.deepEqual(await corrida(sinAnotarPrendida), { ...CEROS, pendientes: 1, prendidas: 1 });
  assert.deepEqual(enSentry(sinAnotarPrendida).avisos, [seCayeron({ prendidas: { messenger: 1 } })]);
});

test("dos corridas a la vez no se estorban", async () => {
  for (const red of CON_META) {
    const [bien, rechazada] = [await deHaceDias({ red }), await deHaceDias({ red })];
    rechazada.enVivo.enSuLugar = () => errorDeMeta(190);
    const servidor = await encender(db, cofre, { meta: entreTodas([bien, rechazada]), env: entorno(2) });
    const dos = await servidor.revisar({ aLaVez: 2 });
    assert.deepEqual(dos.map(({ status }) => status), [200, 200]);
    assert.equal(bien.meta.peticiones.length, 4, "las dos llegaron a preguntar por la misma");
    const entreLasDos = (que: string) => dos.reduce((total, { cuerpo }) => total + Number(cuerpo[que]), 0);
    // La rechazada la tira una de las dos, y solo esa la cuenta.
    assert.deepEqual(["revisadas", "caidas", "recifradas", "porRecifrar", "pendientes"].map(entreLasDos), [3, 1, 2, 0, 1]);
    assert.deepEqual(await comoEsta(bien.tienda), { conexion: "bien", ...VIVA, hoy: true });
    assert.match((await llavesDe(bien.tienda))[0]!.llave_cifrada!, /^v1\.2\./);
    assert.deepEqual(await comoEsta(rechazada.tienda), { conexion: "reconectar", ...TIRADA, hoy: true });
    assert.deepEqual(enSentry(servidor), { avisos: [seCayeron({ caidas: { [red]: 1 }, quedaron: { reconectar: 1 } })], fallos: [] });
  }
});

test("apagadas las tres banderas no se consulta nada; con cualquiera encendida se revisa", async () => {
  const ana = await deHaceDias();
  const pasos: string[] = [];
  const conBandera = (bandera: string) => encender(db, cofre, { bandera, meta: ana.meta, alLlamar: (que) => { pasos.push(que); } });
  const apagadas = { bandeja: "0", bandejaDeWhatsApp: "0" };
  assert.deepEqual(await (await conBandera("0")).revisar(apagadas), [{ status: 200, cuerpo: { ok: true, omitido: "redes_apagadas" } }]);
  assert.deepEqual([pasos, ana.meta.peticiones], [[], []]);
  for (const [bandera, bandejas] of [["1", apagadas], ["0", { ...apagadas, bandeja: "1" }], ["0", { ...apagadas, bandejaDeWhatsApp: "1" }]] as const) {
    await pasaUnDia(ana.tienda);
    const [una] = await (await conBandera(bandera)).revisar(bandejas);
    assert.deepEqual(una, { status: 200, cuerpo: { ...CEROS, revisadas: 1 } });
  }
});

test("las que conectó el equipo se revisan en la misma corrida, aunque la de las tiendas falle", async () => {
  const [ana, beto, suya] = [await deHaceDias(), await nuevaTienda(db, { nombre: "Beto" }), idDeMeta()];
  await conectaElEquipo("messenger", beto, { id: suya, avisosEn: suya }, "Panadería Beto");
  const token = `token-del-equipo-${idDeMeta()}`;
  // La pagina de Beto existe, y Meta ya no le manda a VICINO lo que le escriben.
  const deBeto = (direccion: string) => Response.json(direccion.includes("/subscribed_apps") ? { data: [] } : { id: suya, access_token: token });
  const meta = { fetch: (async (entrada, opciones) =>
    new Headers(opciones?.headers).get("authorization") === `Bearer ${token}` ? deBeto(String(entrada)) : ana.meta.fetch(entrada, opciones)) satisfies typeof fetch };
  const deBetoNada = {
    titulo: "Meta ya no manda los mensajes de una cuenta que conectó el equipo, o no deja comprobarlo", level: "error", tags: { action: "cron_redes_revision" },
    fingerprint: ["cron_redes_revision", "del_equipo", suya], extra: { paginas: { [suya]: "sin_avisos" } },
  };

  const servidor = await encender(db, cofre, { meta, env: { META_ACCESS_TOKEN: token } });
  assert.deepEqual(await servidor.revisar(), [{ status: 200, cuerpo: { ...CEROS, revisadas: 1, delEquipo: { reciben: 0, conProblema: 1, pendientes: 0 } } }]);
  assert.deepEqual(enSentry(servidor), { avisos: [deBetoNada], fallos: [] });

  const sinLista = await encender(db, cofre, { meta, env: { META_ACCESS_TOKEN: token }, alLlamar: (que) => (que === "llaves_de_red_por_revisar" ? sinBase() : undefined) });
  assert.deepEqual(await sinLista.revisar(), [{ status: 500, cuerpo: { ok: false, error: "query_failed" } }]);
  assert.deepEqual(enSentry(sinLista), { avisos: [deBetoNada], fallos: [{ action: "cron_redes_revision", paso: "revisar" }] });
});

/** Lo que Meta contesta mal repitiendo la llave que se le mando. */
const REPITE: ReadonlyArray<(llave: string) => Response | Error | undefined> = [
  () => undefined,
  (llave) => errorDeMeta(190, { mensaje: llave }),
  (llave) => errorDeMeta(100, { mensaje: llave }),
  (llave) => new TypeError(`fetch https://graph.facebook.com/me?access_token=${llave}`),
  (llave) => Response.json({ id: llave, success: llave, access_token: 7, data: [{ id: llave }] }),
];
const FALLAN = [null, "vencer_conexiones_de_red", "recifrar_llave_de_red", "anotar_conexion_de_red"];

test("la llave no sale en ningún lado: ni bien, ni con error, ni con excepción", async () => {
  for (const red of CON_META) {
    for (const repite of REPITE) {
      for (const falla of [...FALLAN, TABLA[red]]) {
        const ana = await deHaceDias({ red });
        ana.enVivo.enSuLugar = ({ bearer }) => repite(bearer!);
        const servidor = await encender(db, cofre, { meta: ana.meta, env: entorno(2), alLlamar: (que) => (que === falla ? sinBase() : undefined) });
        const cuerpo = JSON.stringify(await servidor.revisar());
        for (const secreta of ana.meta.secretas) assert.ok(!cuerpo.includes(secreta.slice(8, 24)));
        ana.sinRastro(servidor);
      }
    }
  }
});
