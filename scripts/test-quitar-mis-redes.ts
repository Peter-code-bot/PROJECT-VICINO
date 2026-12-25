// PostgreSQL en WASM, sin red, cuentas ni llaves reales: el navegador y Meta son fingidos.
//
// «Quitar y borrar» desde «Mis redes»: a Meta se le pide que deje de avisar, y despues la base borra la cuenta con sus
// conversaciones y la deja libre. Con eso, y no con «Desconectar», quien se equivoco de cuenta puede conectar la buena.
// Lo que habla con Meta, las acciones y la base son los de verdad. Que borra la base y que no, en
// test-borrar-en-las-redes-sql.ts.
//
//   pnpm exec tsx scripts/test-quitar-mis-redes.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { conversacionesEn, unico } from "./lib/conversaciones-de-redes";
import { ADMIN, idDeMeta, llamar, nuevaLlave, nuevaTienda } from "./lib/pglite-redes";
import {
  CON_META, LOS_DOS, TABLA, abrirBase, canalDe, canalesDe, cerrarBase, cofre, db, filas, llavesDe, nuevaPagina, nuevoInstagram, nuevoNumero, nuevoWhatsApp,
  pausaElEquipo, preparar,
} from "./lib/tienda-con-meta";
import { Navegador, encender } from "./lib/viaje-de-redes";

const SECRETO = nuevaLlave();
before(async () => {
  await abrirBase();
  await filas("insert into vault.secrets (name, secret) values ('meta_app_secret', $1), ('whatsapp_app_secret', $1)", [SECRETO]);
  // Los perfiles los lee cualquiera, como en la app.
  await db.exec("create policy todos on public.profiles for select using (true)");
});
after(cerrarBase);

type Red = (typeof CON_META)[number];
const NOMBRE = { messenger: "Messenger", instagram: "Instagram", whatsapp: "WhatsApp" };
const CUENTA = { messenger: "Panadería Ana", instagram: "@panaderia.ana", whatsapp: "+52 222 555 0101" };
const nada = (red: Red) => ({ conexion: { red, estado: "no_conectado", cuenta: null, permisos: [] } });
const conectada = (red: Red) => ({ conexion: { red, estado: "conectado", cuenta: CUENTA[red], permisos: LOS_DOS } });
const sinBase = () => { throw Object.assign(new Error("sin base"), { code: "57P01" }); };
const ESTA_PANTALLA = "/vender/redes";
const conSesionDe = (persona: string) => {
  const navegador = new Navegador("web");
  navegador.entrar(persona);
  return navegador;
};

/** Una tienda con una cuenta por conectar. `pasos`: que se le pide a Meta y a la base, en orden. */
async function conCuenta(red: Red) {
  const pasos: string[] = [];
  const cambia: { enLaBase?: (que: string) => unknown; frenado: boolean } = { frenado: false };
  const ana = await preparar({ red, servidor: {
    frenado: () => cambia.frenado,
    alLlamar: (que, papel) => {
      // Las suyas estan en dos tablas y se leen a la vez: con una basta.
      if (!(que === "canales_whatsapp" && papel === "authenticated")) pasos.push(`${que} (${papel})`);
      return cambia.enLaBase?.(que);
    },
  } });
  ana.enVivo.enSuLugar = ({ metodo, url }) => {
    pasos.push(`Meta: ${metodo} ${url.pathname.replace(/^\/v[\d.]+/, "")}`);
    return undefined;
  };
  /** `avisosEn`: donde se quitan sus avisos en Meta; los de un numero, en su cuenta de WhatsApp. */
  const { id: cuenta, avisosEn } = ana.cuentas[0]!;
  const enMensajes = conversacionesEn(db, cofre, SECRETO);
  /** Lo de antes ya no se cuenta. */
  const desdeAqui = () => {
    for (const lista of [pasos, ana.meta.peticiones, ana.vicino.revalidadas]) lista.length = 0;
  };
  /** La conecta, y un cliente le escribe. */
  async function conectar() {
    await ana.conectada();
    const dijo = unico("Vivo en");
    assert.equal(await enMensajes.pasa({ red, cuenta: { cuenta_id: cuenta } }, { que: "escribe", dice: dijo }), "nuevos");
    const { id } = await canalDe(ana.tienda);
    desdeAqui();
    return { id, dondeSeLee: () => enMensajes.dondeDice(dijo) };
  }
  return { ...ana, pasos, cambia, cuenta, avisosEn, desdeAqui, conectar };
}

test("se le pide a Meta que deje de avisar, y la cuenta se va con sus conversaciones", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta(red);
    for (const yaSuelta of [false, true]) {
      const { dondeSeLee } = await ana.conectar();
      if (yaSuelta) {
        // Conectada hace semanas: el dia que se le dice cuenta desde que la suelta, como en la base.
        await filas(`update public.${TABLA[red]} set conexion_at = now() - interval '20 days' where negocio_id = $1`, [ana.tienda]);
        assert.deepEqual(await ana.desconectar(), { conexion: await ana.enPantalla() });
      }
      ana.desdeAqui();
      assert.deepEqual(await ana.quitar(), nada(red));

      const seApagan = {
        messenger: ["canales_meta (service_role)", `Meta: DELETE /${ana.avisosEn}/subscribed_apps`],
        instagram: ["leer_llave_de_red (service_role)", `Meta: DELETE /${ana.avisosEn}/subscribed_apps`],
        whatsapp: ["leer_llave_de_red (service_role)", "otra_tienda_usa_la_cuenta_de_whatsapp (service_role)", `Meta: DELETE /${ana.avisosEn}/subscribed_apps`],
      }[red];
      // De una ya suelta, Meta dejo de avisar entonces. Al final se mira si esta pantalla sigue siendo para ella.
      assert.deepEqual(ana.pasos, ["canales_meta (authenticated)", ...(yaSuelta ? [] : seApagan), "quitar_mi_red (authenticated)", "profiles (authenticated)"]);
      assert.deepEqual([ana.meta.avisos.size, await canalesDe(ana.tienda), await llavesDe(ana.tienda), await dondeSeLee()], [0, [], [], []]);
      assert.deepEqual([await ana.enPantalla(), ana.vicino.revalidadas], [nada(red).conexion, [ESTA_PANTALLA]]);
      assert.deepEqual(await ana.quitar(), nada(red), "repetirlo contesta lo mismo");
    }
    assert.deepEqual(ana.avisosDeSentry(), []);
    ana.sinRastro();
  }
});

/** La que se conectó por error y la buena, y cómo las comparte. */
function lasDosDe(red: Red): [cuentas: [{ id: string }, { id: string }], deMeta: NonNullable<Parameters<typeof preparar>[0]>["deMeta"]] {
  if (red === "whatsapp") {
    const numeros: [ReturnType<typeof nuevoNumero>, ReturnType<typeof nuevoNumero>] = [nuevoNumero("+52 222 555 0999"), nuevoNumero()];
    return [numeros, { whatsapp: numeros.map((numero) => nuevoWhatsApp(numero)) }];
  }
  if (red === "instagram") {
    const instagram: [ReturnType<typeof nuevoInstagram>, ReturnType<typeof nuevoInstagram>] = [nuevoInstagram("la.equivocada"), nuevoInstagram()];
    return [instagram, { instagram }];
  }
  const paginas: [ReturnType<typeof nuevaPagina>, ReturnType<typeof nuevaPagina>] = [nuevaPagina("La equivocada"), nuevaPagina()];
  return [paginas, { paginas }];
}

test("quien se equivocó de cuenta la desconecta y no puede conectar la buena: se le dice qué botón es, y con ese puede", async () => {
  for (const red of CON_META) {
    const [[equivocada, buena], deMeta] = lasDosDe(red);
    const ana = await preparar({ red, deMeta });
    assert.ok("conexion" in (await ana.confirmar(await ana.hastaListo(), equivocada.id)));
    await ana.desconectar();

    const permiso = await ana.hastaListo();
    assert.deepEqual(await ana.confirmar(permiso, buena.id), {
      error: red === "whatsapp"
        ? "Ya tienes otro número. Primero quítalo abajo con «Quitar y borrar»: con «Desconectar» no basta."
        : "Ya tienes otra cuenta de esa red. Primero quítala abajo con «Quitar y borrar»: con «Desconectar» no basta.",
    });
    assert.deepEqual(await ana.quitar(), nada(red));
    // El permiso que ya dio le sirve: no tiene que volver a Meta.
    assert.deepEqual(await ana.confirmar(permiso, buena.id), conectada(red));
    assert.deepEqual([...ana.meta.avisos.keys()], [ana.cuentas.find(({ id }) => id === buena.id)!.avisosEn]);
    assert.deepEqual((await canalesDe(ana.tienda)).map(({ cuenta_id }) => cuenta_id), [buena.id]);
  }
});

test("si la base falla se dice, y Meta vuelve a avisar solo si la cuenta sigue conectada", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta(red);
    const { id } = await ana.conectar();
    ana.cambia.enLaBase = (que) => (que === TABLA[red] ? sinBase() : undefined);
    assert.deepEqual(await ana.quitar(), { error: `No pudimos quitar ${NOMBRE[red]}. Inténtalo de nuevo en un momento.` });
    assert.deepEqual(ana.meta.peticiones, [], "sin saber qué cuenta es, no se le pide nada a Meta");

    // La base pudo quitarla y perderse la respuesta: no se asegura ni que si ni que no.
    const falla = (siSeQuito: boolean) => async (que: string) => {
      if (que !== "quitar_mi_red") return undefined;
      if (siSeQuito) await llamar(db, "authenticated", ana.tienda, que, { p_red: red, p_canal_id: id });
      return sinBase();
    };
    const NO_SABEMOS = { error: `No sabemos si ${NOMBRE[red]} se quitó. Inténtalo de nuevo en un momento.` };
    ana.cambia.enLaBase = falla(false);
    assert.deepEqual([await ana.quitar(), ana.meta.avisos.has(ana.avisosEn), await ana.enPantalla()], [NO_SABEMOS, true, conectada(red).conexion]);
    assert.deepEqual(ana.vicino.revalidadas, []);

    await ana.desconectar();
    ana.desdeAqui();
    for (const [siSeQuito, estado] of [[false, "desconectado"], [true, "no_conectado"]] as const) {
      ana.cambia.enLaBase = falla(siSeQuito);
      assert.deepEqual([await ana.quitar(), ana.meta.peticiones, (await ana.enPantalla()).estado], [NO_SABEMOS, [], estado], "ya suelta, a Meta no se le pide nada");
    }
    assert.deepEqual(ana.avisosDeSentry(), Array(4).fill({ action: "viaje-de-redes", paso: "quitar", codigo: "57P01" }));
    ana.sinRastro();
  }
});

test("la que está en pausa y la que conectó el equipo se le piden al equipo, y la de otra tienda no se toca", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta(red);
    const { id, dondeSeLee } = await ana.conectar();
    const sigue = async (caso: string) => {
      assert.deepEqual([ana.meta.peticiones, ana.meta.avisos.has(ana.avisosEn), (await canalesDe(ana.tienda)).length], [[], true, 1], caso);
      assert.notDeepEqual(await dondeSeLee(), [], caso);
    };
    // Quien administra puede leer las de todos, y desde aqui tampoco quita ninguna.
    for (const quien of [await nuevaTienda(db, { nombre: "Beto" }), ADMIN]) assert.deepEqual(await ana.quitar(conSesionDe(quien)), nada(red));
    for (const rara of [id, { red, canal: id }, ana.cuenta, null]) assert.ok("error" in (await ana.quitar(ana.navegador, rara)));
    assert.deepEqual(await ana.quitar(new Navegador("web")), { error: "Necesitas iniciar sesión." });
    ana.cambia.frenado = true;
    assert.deepEqual(await ana.quitar(), { error: "Demasiadas solicitudes. Espera un momento e intenta de nuevo." });
    ana.cambia.frenado = false;
    await sigue("de otra tienda, sin sesión o muy rápido");

    await pausaElEquipo(red, id);
    assert.deepEqual(await ana.quitar(), { error: "El equipo de VICINO puso esta cuenta en pausa. Para quitarla, escríbenos." });
    await sigue("en pausa");

    await filas(`update public.${TABLA[red]} set origen = 'equipo', estado = 'activo' where id = $1`, [id]);
    assert.deepEqual(await ana.quitar(), { error: "Esta cuenta la conectó el equipo de VICINO. Si quieres quitarla, escríbenos." });
    await sigue("del equipo");
  }
});

test("apagada la bandera también se quita; con la última ya no se vuelve a pintar esta pantalla, que dejó de existir", async () => {
  const apagada = await encender(db, cofre, { bandera: "0" });
  const tienda = await nuevaTienda(db);
  for (const red of ["messenger", "instagram"]) {
    await filas(`insert into public.canales_meta (negocio_id, plataforma, cuenta_id, pagina_id, conectado_por, origen, conexion, conexion_at)
      values ($1, $2, $3, $3, $1, 'vendedor', 'desconectada', now())`, [tienda, red, idDeMeta()]);
  }
  await filas(`insert into public.canales_whatsapp (negocio_id, phone_number_id, waba_id, conectado_por, origen, conexion, conexion_at)
    values ($1, $2, $3, $1, 'vendedor', 'desconectada', now())`, [tienda, idDeMeta(), idDeMeta()]);
  const quitar = (red: Red) => apagada.enMisRedes(conSesionDe(tienda), (a) => a.quitarConexion(red));
  assert.deepEqual([await quitar("messenger"), apagada.revalidadas], [nada("messenger"), [ESTA_PANTALLA]]);
  assert.deepEqual([await quitar("whatsapp"), apagada.revalidadas], [nada("whatsapp"), [ESTA_PANTALLA, ESTA_PANTALLA]]);
  // Repintarla le contestaria un 404 a quien acaba de quitar la ultima.
  assert.deepEqual([await quitar("instagram"), apagada.revalidadas], [nada("instagram"), [ESTA_PANTALLA, ESTA_PANTALLA]]);
  await assert.rejects(quitar("instagram"), /NEXT_HTTP_ERROR_FALLBACK;404/);
});
