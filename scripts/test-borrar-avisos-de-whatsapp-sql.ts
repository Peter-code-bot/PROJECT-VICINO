// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231001100_borrar_en_las_redes: de WhatsApp se guarda hasta 7 dias lo que mando Meta, con nombre, numero y texto. Al
// quitar un numero se vacian los suyos y los de nadie mas: lo quite su tienda, el equipo, la tarea de la madrugada o la baja de
// la cuenta. Al borrar una conversacion, los que hablan de esa persona. Y lo que borra el equipo a mano, con la llamada que
// traen las guias.
//
//   pnpm exec tsx scripts/test-borrar-avisos-de-whatsapp-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { avisoDe, conversacionesEn, hace, nuevoId, unico, type Suceso, type Suya } from "./lib/conversaciones-de-redes";
import { aplicar } from "./lib/pglite-moderacion";
import {
  AL_DIA, AVISOS, A_TODOS, BORRAR, CON_CLAVE, LO_QUE_BORRA_LA_BAJA, MIGRACION, PAPELES, SOLTAR, avisoDeWhatsApp, cargarCofre, como, crearBaseDeRedes, idDeMeta,
  lasQueSiguen, llamar, nuevaLlave, nuevaTienda, rechaza, type Red,
} from "./lib/pglite-redes";

const LAS_TRES = ["whatsapp", "instagram", "messenger"] as const;
const SECRETO = nuevaLlave();
const [MINUTO, HORA] = [60_000, 3_600_000];
const GUARDADOS = "public.eventos_webhook_whatsapp";

/** La base con todo, y la misma sin esta migracion: para comparar la baja de una cuenta. */
let db: PGlite;
let deAntes: PGlite;
type Conversaciones = ReturnType<typeof conversacionesEn>;
let r: Conversaciones;
let antes: Conversaciones;

async function crear(): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  await base.exec(LO_QUE_BORRA_LA_BAJA);
  await base.query("insert into vault.secrets (name, secret) values ('meta_app_secret', $1), ('whatsapp_app_secret', $1)", [SECRETO]);
  for (const migracion of [MIGRACION, SOLTAR, AVISOS, AL_DIA, A_TODOS, CON_CLAVE]) await aplicar(base, migracion);
  return base;
}

before(async () => {
  const cofre = await cargarCofre();
  [db, deAntes] = [await crear(), await crear()];
  await aplicar(db, BORRAR);
  for (const siguiente of lasQueSiguen(BORRAR)) await aplicar(db, siguiente);
  [r, antes] = [conversacionesEn(db, cofre, SECRETO), conversacionesEn(deAntes, cofre, SECRETO)];
});
after(async () => { await Promise.all([db?.close(), deAntes?.close()]); });

let personas = 100;
/** Alguien mas cada vez. En WhatsApp, su celular como lo manda Meta: con 521. */
const alguien = (red: Red = "whatsapp") => `${red === "whatsapp" ? "521222" : "90000000"}${String(++personas).padStart(7, "0")}`;
/** Como quede escrito, sus diez digitos son los mismos. */
const suCelular = (persona: string) => persona.slice(-10);

/** Los avisos guardados de un numero de una tienda: los que traen todo, y los que ya solo dicen de que numero eran. */
async function avisosDe({ cuenta }: Suya) {
  const guardados = await r.filas<{ cuerpo: object }>(`select cuerpo from ${GUARDADOS} where strpos(cuerpo::text, $1) > 0 order by recibido_at, id`, [cuenta.cuenta_id]);
  const vacios = guardados.filter(({ cuerpo }) => "redactado" in cuerpo);
  return { llenos: guardados.filter((uno) => !vacios.includes(uno)), vacios };
}

/** Uno de cada aviso que se guarda entero. `dicen`: lo que no debe quedar cuando se vacien. */
async function conAvisos(suya: Suya, cuando = hace(HORA)) {
  const [persona, otra, salio, dijo, dijimos, nombre] = [alguien(), alguien(), nuevoId(), unico("Vivo en"), unico("Te lo llevo a"), unico("Lupe")];
  const primero = avisoDe(SECRETO, "whatsapp", suya.cuenta.cuenta_id, { que: "escribe", dice: dijo, nombre, de: persona, cuando });
  assert.equal(await r.recibir("whatsapp", primero), "nuevos");
  assert.equal(await r.pasa(suya, { que: "contesta", id: salio, dice: dijimos, de: persona, cuando: cuando + MINUTO }), "ecos");
  // Los de entregado y leido no traen texto, pero si el numero. El ultimo es de un mensaje que no esta aqui.
  for (const que of ["entregado", "leyo"] as const) assert.equal(await r.pasa(suya, { que, id: salio, de: persona, cuando: cuando + 2 * MINUTO }), "estados");
  assert.equal(await r.pasa(suya, { que: "leyo", de: otra, cuando: cuando + 2 * MINUTO }), "estados_sin_mensaje");
  return { primero, persona, dicen: [dijo, dijimos, nombre], numeros: [suCelular(persona), suCelular(otra)] };
}
const CUANTOS = 5;

/** Como si todo lo de ese numero hubiera llegado hace tantas horas. Un aviso y lo que trajo tienen la misma hora. */
async function yaPasaron(horas: number, { canal, cuenta }: Suya): Promise<void> {
  await r.filas(`update ${GUARDADOS} set recibido_at = recibido_at - make_interval(hours => $2) where strpos(cuerpo::text, $1) > 0`, [cuenta.cuenta_id, horas]);
  await r.filas(`update public.mensajes_whatsapp m set created_at = m.created_at - make_interval(hours => $2)
    from public.conversaciones_whatsapp c where c.id = m.conversacion_id and c.canal_id = $1`, [canal, horas]);
}

/** Como la llama delete-account. Contesta cuanto borro de cada cosa. */
const darDeBaja = async (base: PGlite, tienda: string) =>
  (await llamar<{ summary: Record<string, number> }>(base, "service_role", null, "delete_user_data", { target_user_id: tienda })).summary;

// --- Quitar un numero ---

async function pideSuBorrado(suya: Suya): Promise<void> {
  const persona = idDeMeta();
  await r.deQuien(suya, persona);
  const codigo = await r.pideElBorrado(persona);
  await r.limpiar();
  assert.equal(await r.terminada(codigo), true);
}

const CAMINOS: ReadonlyArray<[si: string, quita: (suya: Suya) => Promise<unknown>, conecta?: () => Promise<Suya>]> = [
  ["lo quita su tienda", (suya) => r.quitar(suya)],
  ["lo quita el equipo, que lo conecto", (suya) => r.quitaElEquipo(suya), () => r.delEquipo("whatsapp")],
  ["lo quita el equipo cuando su tienda ya lo desconecto", async (suya) => { await r.soltar(suya); await r.quitaElEquipo(suya); }],
  ["pasa un mes desde que su tienda lo desconecto", async (suya) => { await r.soltarHace(suya, 31); await r.limpiar(); }],
  ["quien lo conecto pide en Meta que se borre lo suyo", pideSuBorrado],
  ["su tienda borra su cuenta", (suya) => darDeBaja(db, suya.tienda)],
  ["la cuenta que se borra es de una tienda a la que se lo conecto el equipo", (suya) => darDeBaja(db, suya.tienda), () => r.delEquipo("whatsapp")],
];

for (const [si, quita, conecta = () => r.conCuenta("whatsapp")] of CAMINOS) {
  test(`si ${si}, sus avisos guardados se vacian, y los de otra tienda no`, async () => {
    const [suya, ajena] = [await conecta(), await r.conCuenta("whatsapp")];
    const [{ primero, dicen, numeros }] = [await conAvisos(suya), await conAvisos(ajena)];
    const losAjenos = await avisosDe(ajena);
    assert.deepEqual([(await avisosDe(suya)).llenos.length, losAjenos.llenos.length], [CUANTOS, CUANTOS]);

    await quita(suya);
    for (const algo of [...dicen, ...numeros]) assert.deepEqual(await r.dondeDice(algo), [], algo);
    const { llenos, vacios } = await avisosDe(suya);
    assert.deepEqual([llenos.length, vacios.length], [0, CUANTOS]);
    // Con su numero sabe la revision diaria (/api/cron/whatsapp-latido) que lo ultimo que llego era de uno que ya no esta.
    for (const { cuerpo } of vacios) assert.deepEqual((cuerpo as { phone_number_ids?: unknown }).phone_number_ids, [suya.cuenta.cuenta_id]);
    assert.deepEqual(await avisosDe(ajena), losAjenos);
    // Su huella se queda: uno que Meta repita no vuelve a entrar.
    assert.equal(await r.recibir("whatsapp", primero), "duplicado");
    assert.deepEqual((await avisosDe(suya)).llenos, []);
  });
}

test("un aviso que trae tambien el numero de otra tienda se vacia entero, y lo que ella ya guardo sigue", async () => {
  const [suya, ajena] = [await r.conCuenta("whatsapp"), await r.conCuenta("whatsapp")];
  const [dijo, aLaOtra, enUnoSuyo] = [unico("Vivo en"), unico("Buenas"), unico("¿Tienes pan?")];
  const cambio = ({ cuenta }: Suya, body: string) => ({
    numero: cuenta.cuenta_id, value: { messages: [{ id: nuevoId(), from: alguien(), timestamp: String(Math.floor(hace(HORA) / 1000)), type: "text", text: { body } }] },
  });
  assert.equal(await r.recibir("whatsapp", avisoDeWhatsApp(SECRETO, [cambio(suya, dijo), cambio(ajena, aLaOtra)])), "nuevos");
  await r.pasa(ajena, { que: "escribe", dice: enUnoSuyo, de: alguien() });
  const deLaOtra = async () => [await r.conversaciones(ajena), await r.mensajes(ajena)];
  const estaba = await deLaOtra();

  assert.equal(await r.quitar(suya), true);
  assert.deepEqual(await r.dondeDice(dijo), []);
  assert.deepEqual(await deLaOtra(), estaba);
  assert.deepEqual([(await r.dondeDice(aLaOtra)).includes(GUARDADOS), (await r.dondeDice(enUnoSuyo)).includes(GUARDADOS)], [false, true]);
});

test("si lo volvieron a conectar despues de pedir en Meta que se borre, se vacian los de antes y los de ahora se quedan", async () => {
  const [suya, persona] = [await r.conCuenta("whatsapp"), idDeMeta()];
  await r.deQuien(suya, persona);
  const viejos = await conAvisos(suya, hace(4 * HORA));
  await yaPasaron(4, suya);
  const codigo = await r.pideElBorrado(persona, hace(3 * HORA));
  const { llave } = await r.pasos.conectar(suya.tienda, "whatsapp", suya.cuenta);
  // Se desconecto hace dos horas, y hace una lo volvieron a conectar.
  await r.filas("update redes_privadas.solicitudes_de_borrado set cortada_at = now() - interval '2 hours' where codigo = $1", [codigo]);
  await r.filas("update redes_privadas.llaves set created_at = now() - interval '1 hour' where id = $1", [llave.id]);
  await r.filas("update public.canales_whatsapp set conectada_at = now() - interval '1 hour' where id = $1", [suya.canal]);
  const nuevos = await conAvisos(suya, hace(10 * MINUTO));
  const deAhora = (await avisosDe(suya)).llenos.slice(CUANTOS);

  await r.limpiar();
  assert.equal(await r.terminada(codigo), true);
  const { llenos, vacios } = await avisosDe(suya);
  assert.deepEqual([llenos, vacios.length], [deAhora, CUANTOS]);
  for (const algo of viejos.dicen) assert.deepEqual(await r.dondeDice(algo), [], algo);
  // La fila vacia dice de quien era ocho dias mas.
  assert.deepEqual(await Promise.all(viejos.numeros.map((numero) => r.dondeDice(numero))), [["public.conversaciones_whatsapp"], []]);
  for (const algo of nuevos.dicen) assert.ok((await r.dondeDice(algo)).includes(GUARDADOS), algo);
});

test("la baja borra lo mismo que antes y dice cuantos avisos vacio; sin un WhatsApp no dice nada de ellos", async () => {
  const deCadaUna = async (base: PGlite, en: Conversaciones) => {
    const resumenes = [];
    for (const red of ["whatsapp", "instagram"] as const) {
      // Sin conCuenta, que les pone una fecha que la base de antes no guarda.
      const [tienda, cuenta] = [await nuevaTienda(base), en.otraCuenta(red)];
      await en.pasos.conectar(tienda, red, cuenta);
      assert.equal(await en.pasa({ red, cuenta }, { que: "escribe" }), "nuevos");
      const resumen = await darDeBaja(base, tienda);
      assert.deepEqual(await en.filas("select summary from public.account_deletion_log where deleted_user_id = $1", [tienda]), [{ summary: resumen }]);
      resumenes.push(resumen);
    }
    return resumenes;
  };
  const [[conEl, sinEl], [conElAntes, sinElAntes]] = [await deCadaUna(db, r), await deCadaUna(deAntes, antes)];
  assert.equal(conEl!.profile, 1);
  // Sus citas las cuenta la que vino despues (20261231005400), que en la base de antes no esta.
  const sinCitas = { appointments: 0, citas_avisadas: 0 };
  assert.deepEqual(conEl, { ...conElAntes, ...sinCitas, whatsapp_avisos_vaciados: 1 });
  assert.deepEqual(sinEl, { ...sinElAntes, ...sinCitas });

  // Y sigue siendo solo del servidor: ni para la propia cuenta.
  const { tienda } = await r.conCuenta("whatsapp");
  for (const papel of ["anon", "authenticated"] as const) {
    await rechaza(llamar(db, papel, papel === "anon" ? null : tienda, "delete_user_data", { target_user_id: tienda }), "42501", /permission denied/);
  }
});

// --- Borrar una conversacion ---

test("al borrar una conversacion se vacian los avisos que hablan de esa persona, venga escrita como venga, y los demas no", async () => {
  const [suya, otraTienda] = [await r.conCuenta("whatsapp"), await r.conCuenta("whatsapp")];
  const [persona, otra, bsuid, salio] = [alguien(), alguien(), `MX.${idDeMeta()}`, nuevoId()];
  const sin1 = persona.replace(/^521/, "52");
  const suyos: Suceso[] = [
    { que: "escribe", de: persona, bsuid }, { que: "escribe", de: sin1 }, { que: "escribe", de: null, bsuid }, { que: "contesta", id: salio, de: sin1 },
    { que: "entregado", id: salio, de: sin1 }, { que: "leyo", id: salio, de: null, bsuid }, { que: "leyo", de: persona },
  ];
  for (const suceso of suyos) await r.pasa(suya, { ...suceso, dice: unico("Vivo en"), cuando: hace(MINUTO) });
  for (const [donde, de] of [[suya, otra], [otraTienda, persona]] as const) await r.pasa(donde, { que: "escribe", de });
  const { llenos } = await avisosDe(suya);
  assert.equal(llenos.length, suyos.length + 1);

  const { id } = (await r.conversaciones(suya)).find(({ wa_id }) => suCelular(String(wa_id)) === suCelular(persona))!;
  assert.equal(await r.borrarConversacion(suya, id as string), true);
  assert.deepEqual((await avisosDe(suya)).llenos, llenos.filter(({ cuerpo }) => JSON.stringify(cuerpo).includes(suCelular(otra))));
  assert.equal((await avisosDe(otraTienda)).llenos.length, 1, "y lo que esta le escribio a otra tienda");
});

test("si la persona cambio de numero, tambien se vacia lo que escribio con el de antes", async () => {
  const [suya, elDeAntes, elNuevo, dijo] = [await r.conCuenta("whatsapp"), alguien(), alguien(), unico("Vivo en")];
  await r.pasa(suya, { que: "escribe", de: elDeAntes, dice: dijo, cuando: hace(HORA) });
  const cambio = {
    id: nuevoId(), from: elDeAntes, timestamp: String(Math.floor(hace(MINUTO) / 1000)), type: "system",
    system: { type: "user_changed_number", wa_id: elNuevo, body: "Cambio de numero" },
  };
  assert.equal(await r.recibir("whatsapp", avisoDeWhatsApp(SECRETO, [{ numero: suya.cuenta.cuenta_id, value: { messages: [cambio] } }])), "nuevos");
  const { id, wa_id } = await r.laConversacion(suya);
  assert.equal(wa_id, elNuevo);
  assert.equal(await r.borrarConversacion(suya, id), true);
  assert.deepEqual((await avisosDe(suya)).llenos, []);
  assert.deepEqual(await r.dondeDice(dijo), []);
});

test("si queda algo que la persona escribio despues, su aviso se queda y los de antes se vacian", async () => {
  const [suya, de, salio] = [await r.conCuenta("whatsapp"), alguien(), nuevoId()];
  await r.pasa(suya, { que: "escribe", de, dice: unico("Vivo en"), cuando: hace(3 * MINUTO) });
  await r.pasa(suya, { que: "contesta", de, id: salio, cuando: hace(2 * MINUTO) });
  await r.pasa(suya, { que: "leyo", de, id: salio, cuando: hace(2 * MINUTO) });
  await yaPasaron(1, suya);
  const { id, ultimo_mensaje_at: aLaVista } = await r.laConversacion(suya);
  await r.pasa(suya, { que: "escribe", de, dice: "¿Sigues ahi?", cuando: hace(MINUTO) });
  const { llenos } = await avisosDe(suya);
  assert.equal(llenos.length, 4);
  assert.equal(await r.borrarConversacion(suya, id, aLaVista), true);
  assert.deepEqual((await avisosDe(suya)).llenos, llenos.filter(({ cuerpo }) => JSON.stringify(cuerpo).includes("¿Sigues ahi?")));
  assert.deepEqual((await r.mensajes(suya)).map(({ texto }) => texto), ["¿Sigues ahi?"]);
});

// --- Lo que borra el equipo, cuando alguien pide que se borre lo que le escribio a una tienda ---

/** Tal como esta en las guias. */
const aMano = (red: string, id: string) => r.filas(`SELECT redes_privadas.vaciar_conversacion('${red}', '${id}');`);

for (const red of LAS_TRES) {
  test(`${red}: con una sola llamada el equipo borra lo que alguien le escribio a una tienda, y lo de los demas sigue`, async () => {
    const [suya, persona, otra] = [await r.conCuenta(red), alguien(red), alguien(red)];
    const [dijo, dijimos, nombre] = [unico("Vivo en"), unico("Te lo llevo a"), unico("Lupe")];
    const primero = avisoDe(SECRETO, red, suya.cuenta.cuenta_id, { que: "escribe", dice: dijo, nombre, de: persona, cuando: hace(HORA) });
    await r.recibir(red, primero);
    const { id } = await r.laConversacion(suya);
    if (red !== "whatsapp") await r.deLaTienda(suya, "guardar_perfil_conversacion_meta", { p_conversacion_id: id, p_nombre: nombre, p_usuario: nombre });
    await r.pasa(suya, { que: "contesta", dice: dijimos, de: persona, cuando: hace(MINUTO) });
    await r.pasa(suya, { que: "escribe", dice: "Buenas", de: otra });
    const deLosDemas = async () => [(await r.conversaciones(suya)).filter((una) => una.id !== id), (await r.mensajes(suya)).filter((uno) => uno.conversacion_id !== id)];
    const estaba = await deLosDemas();
    for (const algo of [dijo, dijimos, nombre]) assert.notDeepEqual(await r.dondeDice(algo), [], algo);

    await aMano(red, id);
    for (const algo of [dijo, dijimos, nombre]) assert.deepEqual(await r.dondeDice(algo), [], algo);
    assert.deepEqual(await deLosDemas(), estaba);
    const vacia = (await r.conversaciones(suya)).find((una) => una.id === id)!;
    assert.deepEqual([vacia.ultimo_mensaje_at, vacia.no_leidos], [null, 0]);
    // La fila se queda para esto: lo que Meta repita, en otro aviso, no la llena.
    assert.equal(await r.pasa(suya, { que: "escribe", dice: dijo, de: persona, cuando: hace(HORA) }), "ignorados");
    assert.deepEqual(await r.dondeDice(dijo), []);
  });

  test(`${red}: con otra red, o con un id que no es de una conversacion, contesta que no hay una asi y no borra nada`, async () => {
    const [suya, dijo] = [await r.conCuenta(red), unico("Vivo en")];
    await r.pasa(suya, { que: "escribe", dice: dijo });
    const { id } = await r.laConversacion(suya);
    const estaba = async () => [await r.conversaciones(suya), await r.mensajes(suya), await r.dondeDice(dijo)];
    const todo = await estaba();
    const otras = [...LAS_TRES.filter((una) => una !== red), "Instagram", ""].map((una): [string, string] => [una, id]);
    const queNoSon = [randomUUID(), (await r.mensajes(suya))[0]!.id, suya.canal].map((otro): [string, string] => [red, otro]);
    for (const [cual, que] of [...otras, ...queNoSon]) {
      await rechaza(aMano(cual, que), "P0002", `No hay una conversación de ${cual} con ese id: no se borró nada.`);
      assert.deepEqual(await estaba(), todo, `${cual} ${que}`);
    }
  });
}

test("si esa conversacion ya se junto con otra de la misma persona, con el id de cualquiera de las dos se borra la que quedo", async () => {
  for (const cual of ["la que quedo", "la que se junto"]) {
    const suya = await r.conCuenta("whatsapp");
    const [de, bsuid, dijo] = [alguien(), `MX.${idDeMeta()}`, unico("Vivo en")];
    await r.pasa(suya, { que: "escribe", dice: dijo, de });
    await r.pasa(suya, { que: "escribe", dice: dijo, de: null, bsuid });
    // Hasta aqui eran dos: este trae los dos datos.
    await r.pasa(suya, { que: "escribe", dice: dijo, de, bsuid });
    const conversaciones = await r.conversaciones(suya);
    assert.equal(conversaciones.length, 2);
    await aMano("whatsapp", conversaciones.find(({ unida_a }) => (unida_a === null) === (cual === "la que quedo"))!.id as string);
    assert.deepEqual(await r.mensajes(suya), [], cual);
    assert.deepEqual(await r.dondeDice(dijo), [], cual);
  }
});

test("lo que vacia avisos y conversaciones no lo puede llamar nadie de fuera, tampoco con lo suyo", async () => {
  const suya = await r.conCuenta("whatsapp");
  await r.pasa(suya, { que: "escribe" });
  const { id } = await r.laConversacion(suya);
  for (const papel of PAPELES) {
    for (const [llamada, cual] of [["vaciar_conversacion('whatsapp', $1)", id], ["vaciar_avisos($1)", suya.canal]] as const) {
      await rechaza(como(db, papel, papel === "authenticated" ? suya.tienda : null, `select redes_privadas.${llamada}`, [cual]), "42501", /permission denied/);
    }
  }
  assert.deepEqual([(await r.mensajes(suya)).length, (await avisosDe(suya)).llenos.length], [1, 1]);
});
