// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231000600_redes_whatsapp_al_dia: lo que llega a un WhatsApp que su tienda solto no se guarda; si lo quito desde su
// telefono queda por reconectar; se sabe desde cuando no esta un numero en la nube de Meta, y cuanto le queda a un viaje.
// Lo que conecto el equipo recibe igual que antes.
//
//   pnpm exec tsx scripts/test-redes-whatsapp-al-dia-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, AL_DIA, AVISOS, MIGRACION, REVERSION, REVERSION_DE_AL_DIA, REVERSION_DE_AVISOS, REVERSION_DE_SOLTAR, SOLTAR,
  avisoDeCuentaDeWhatsApp, avisoDeWhatsApp, cargarCofre, como, crearBaseDeRedes, foto, idDeMeta, lasQueSiguen, llamar, nuevaLlave,
  nuevaTienda, pagina, pasosEn, rechaza, telefono, type Cofre, type Cuenta, type Fila,
} from "./lib/pglite-redes";
import { entrante, haceMinutos, texto, wamid, type Persona } from "./lib/pglite-whatsapp";

const INGERIR = "public.ingerir_webhook_whatsapp(text,text)";
const ANOTAR = "public.anotar_conexion_de_red(uuid,text)";
const ABRIR = "public.abrir_conexion_de_red(text,text,text)";
const DE_CUENTA = "public.whatsapp_ingerir_cuenta(jsonb,text)";
const EN_LA_NUBE = "public.anotar_numero_en_la_nube(uuid,boolean)";
/** De donde sale la version anterior del webhook. */
const TELEFONO = "supabase/migrations/20261227000800_whatsapp_telefono_y_ediciones.sql";
const REVERSION_DE_TELEFONO = "docs/rollback/20261227000800_whatsapp_telefono_y_ediciones_rollback.sql";
const SECRETO = nuevaLlave();
const CLARA: Persona = { numero: "5215512345678", bsuid: "MX.13491208655302741918", nombre: "Clara" };
const DIEGO: Persona = { numero: "5215587654321", nombre: "Diego" };
const MINUTO = 60;
const HORA = 60 * MINUTO;

let cofre: Cofre;
/** La base con todo, hasta las que siguieron, y la misma sin esta migracion: para comparar lo que contesta cada una. */
let db: PGlite;
let deAntes: PGlite;
/** La primera, recien puesta esta y sin las que siguieron: lo que cambia es solo de ella. */
let recienPuesta: Awaited<ReturnType<typeof foto>>;

async function crear(...migraciones: string[]): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  await base.query("insert into vault.secrets (name, secret) values ('whatsapp_app_secret', $1)", [SECRETO]);
  for (const migracion of migraciones) await aplicar(base, migracion);
  return base;
}

before(async () => {
  cofre = await cargarCofre();
  [db, deAntes] = [await crear(MIGRACION, SOLTAR, AVISOS, AL_DIA), await crear(MIGRACION, SOLTAR, AVISOS)];
  recienPuesta = await foto(db);
  for (const siguiente of lasQueSiguen(AL_DIA)) await aplicar(db, siguiente);
});
after(async () => { await Promise.all([db?.close(), deAntes?.close()]); });

const filas = async <T = Fila>(sql: string, valores: unknown[] = [], base = db) => (await base.query<T>(sql, valores)).rows;
const canal = async (id: string) => (await filas("select * from public.canales_whatsapp where id = $1", [id]))[0]!;
const delEquipo = (base: PGlite, tienda: string, { cuenta_id, waba_id, nombre }: Cuenta) =>
  llamar<string>(base, "authenticated", ADMIN, "conectar_canal_whatsapp", {
    p_negocio_id: tienda, p_phone_number_id: cuenta_id, p_waba_id: waba_id, p_numero_mostrado: nombre,
  });

/** Una tienda con su WhatsApp conectado y comprobado. */
async function conSuNumero(numero = telefono(), base = db) {
  const tienda = await nuevaTienda(base);
  const { canal: id, llave } = await pasosEn(base, cofre).conectar(tienda, "whatsapp", numero);
  assert.equal(await pasosEn(base, cofre).anotar(llave.id, "bien"), true);
  return { tienda, numero: numero.cuenta_id, cuenta: numero.waba_id, canal: id, llave: llave.id };
}
const soltar = async ({ tienda, canal: id }: { tienda: string; canal: string }) =>
  assert.equal(await pasosEn(db, cofre).desconectar(tienda, "whatsapp", id), true);

/** Como va su conexion y que fue de su ultima llave. */
const comoQuedo = async (id: string) => (await filas<{ conexion: string; llave: string; tirada: boolean }>(`
  select c.conexion, coalesce(l.retirada_por, l.estado) as llave, l.llave_cifrada is null as tirada
    from public.canales_whatsapp c join redes_privadas.llaves l on l.canal_whatsapp_id = c.id
   where c.id = $1 order by l.created_at desc limit 1`, [id]))[0];
const EN_USO = { conexion: "bien", llave: "activa", tirada: false };
const POR_RECONECTAR = { conexion: "reconectar", llave: "revocada", tirada: true };
/** La hora que anoto la base es la de ahora. */
const esDeAhora = (hora: unknown) => hora instanceof Date && Math.abs(hora.getTime() - Date.now()) < MINUTO * 1000;

// --- Lo que manda Meta ---

type Aviso = ReturnType<typeof avisoDeWhatsApp>;
interface Cambio { field?: string; value: Fila }

let folio = 0;
const nuevoWamid = () => wamid(`prueba ${String(++folio).padStart(6, "0")} fin`);
const dice = (body: string, id = nuevoWamid()) => ({ id, timestamp: haceMinutos(0), ...texto(body) });
const escribe = (body: string, id?: string, quien = CLARA): Cambio => ({ value: entrante(quien, dice(body, id)) });
const retira = (original_message_id: string, mas: Fila = {}): Cambio => ({
  value: entrante(CLARA, { id: nuevoWamid(), timestamp: haceMinutos(0), type: "revoke", revoke: { original_message_id }, ...mas }),
});
const edita = (original_message_id: string, body: string): Cambio => ({
  value: entrante(CLARA, {
    id: nuevoWamid(), timestamp: haceMinutos(0), type: "edit", edit: { original_message_id, message: { type: "text", ...texto(body) } },
  }),
});
/** Un minuto despues de lo que le escribieron: con la misma hora no se sabe quien fue el ultimo. */
const contesta = (body: string, id?: string): Cambio => ({
  field: "smb_message_echoes",
  value: { message_echoes: [{ from: "5212220000000", to: CLARA.numero, to_user_id: CLARA.bsuid, type: "text", ...dice(body, id), timestamp: haceMinutos(-1) }] },
});
const estado = (id: string, status: string): Cambio =>
  ({ value: { statuses: [{ id, status, timestamp: haceMinutos(0), recipient_id: CLARA.numero }] } });

/** En que conto la base lo que trae un aviso, sin los ceros. */
const recibir = async (aviso: Aviso, base = db): Promise<Fila> =>
  Object.fromEntries(Object.entries(await pasosEn(base, cofre).avisar(aviso)).filter(([, cuantos]) => cuantos));
const llega = (numero: string, cambio: Cambio) => recibir(avisoDeWhatsApp(SECRETO, [{ numero, ...cambio }]));

/** Lo que la tienda tiene guardado, sin los identificadores, las horas que pone la base ni la columna que agrego 20261231001100. */
async function guardado(tienda: string, base = db) {
  const de = async (tabla: string, orden: string) => (await filas<{ fila: Fila }>(`
    select to_jsonb(t) - array['id', 'canal_id', 'conversacion_id', 'negocio_id', 'created_at', 'updated_at', 'borrada_hasta'] as fila
      from public.${tabla} t where negocio_id = $1 order by ${orden}`, [tienda], base)).map(({ fila }) => fila);
  return {
    conversaciones: await de("conversaciones_whatsapp", "wa_id"), mensajes: await de("mensajes_whatsapp", "wamid"),
    estados: await filas("select wamid, estado from public.estados_huerfanos_whatsapp where negocio_id = $1 order by 1", [tienda], base),
  };
}
const textos = async (tienda: string) => (await guardado(tienda)).mensajes.map((mensaje) => mensaje.texto).sort();
/** Lo que quedo del ultimo aviso. */
const ultimoAviso = async () =>
  (await filas<{ cuerpo: Fila }>("select cuerpo from public.eventos_webhook_whatsapp order by recibido_at desc limit 1"))[0]!.cuerpo;
const recortado = (...numeros: string[]) => ({ object: "whatsapp_business_account", redactado: true, phone_number_ids: numeros.sort() });

/** Uno de cada cosa que Meta avisa de un numero. `hola` es algo que ya le escribieron, y `dime`, algo que ya contesto. */
const deTodo = (hola: string, dime: string): Array<[que: string, cambio: Cambio]> => [
  ["un mensaje", escribe("Sigue disponible?")],
  ["un mensaje de alguien nuevo", escribe("Buenas tardes", undefined, DIEGO)],
  ["una edicion", edita(hola, "Hola, buenas")],
  ["lo que contesto desde su telefono", contesta("Todavia")],
  ["entregado", estado(dime, "delivered")],
  ["leido", estado(dime, "read")],
  ["el estado de un envio que no se conoce", estado(nuevoWamid(), "sent")],
  ["el retiro de algo que no estaba", retira(nuevoWamid())],
];

// --- El que su tienda solto ---

test("conectado guarda; suelto no guarda nada, y cuenta como un numero que nadie conecto", async () => {
  const suyo = await conSuNumero();
  const [hola, dime] = [nuevoWamid(), nuevoWamid()];
  assert.deepEqual(await llega(suyo.numero, escribe("Hola", hola)), { nuevos: 1 });
  assert.deepEqual(await llega(suyo.numero, contesta("Dime", dime)), { ecos: 1 });
  for (const [que, cambio] of deTodo(hola, dime)) assert.equal((await llega(suyo.numero, cambio)).sin_canal, undefined, que);

  await soltar(suyo);
  const antes = await guardado(suyo.tienda);
  assert.deepEqual([antes.conversaciones.length, antes.estados.length], [2, 1]);
  for (const numero of [idDeMeta(), suyo.numero]) {
    for (const [que, cambio] of deTodo(hola, dime)) {
      assert.deepEqual(await llega(numero, cambio), { sin_canal: 1 }, que);
      assert.deepEqual(await ultimoAviso(), recortado(numero), `${que}: tampoco se queda en los avisos`);
    }
  }
  assert.deepEqual(await guardado(suyo.tienda), antes, "ni un mensaje, ni un visto, ni uno mas sin leer");
});

test("solo el que se solto: por reconectar, sin permiso o a medio conectar sigue guardando", async () => {
  const suyo = await conSuNumero();
  for (const conexion of ["conectando", "bien", "reconectar", "falta_permiso", "mensajes_apagados"]) {
    await filas("update public.canales_whatsapp set conexion = $2 where id = $1", [suyo.canal, conexion]);
    assert.deepEqual(await llega(suyo.numero, escribe("Hola")), { nuevos: 1 }, conexion);
  }
});

test("lo que la clienta elimina se elimina tambien aqui, aunque el numero ya este suelto", async () => {
  const [suyo, otro] = [await conSuNumero(), await conSuNumero()];
  const [mio, ajeno] = [nuevoWamid(), nuevoWamid()];
  await llega(suyo.numero, escribe("Mi direccion es Reforma 1", mio));
  await llega(otro.numero, escribe("A la otra tienda", ajeno));
  await soltar(suyo);
  assert.deepEqual(await llega(suyo.numero, retira(ajeno)), { sin_canal: 1 }, "de otra tienda");
  assert.deepEqual(await textos(otro.tienda), ["A la otra tienda"]);
  assert.deepEqual(await llega(suyo.numero, retira(mio, { type: "text", ...texto("Uno nuevo") })), { sin_canal: 1 }, "solo un retiro");

  assert.deepEqual(await llega(suyo.numero, retira(mio)), { eliminados: 1 });
  const { conversaciones: [conversacion], mensajes } = await guardado(suyo.tienda);
  assert.deepEqual([mensajes.map((mensaje) => mensaje.texto), conversacion!.no_leidos], [[null], 1], "no cuenta como un mensaje mas");
  assert.doesNotMatch(JSON.stringify([conversacion, await filas("select cuerpo from public.eventos_webhook_whatsapp")]), /Reforma|Uno nuevo/);
});

test("soltar uno no calla a los demas, tampoco si vienen en el mismo aviso", async () => {
  const [suyo, vecino] = [await conSuNumero(), await conSuNumero()];
  await soltar(suyo);
  const losDos = [{ numero: suyo.numero, ...escribe("Al que se solto") }, { numero: vecino.numero, ...escribe("Al de junto") }];
  assert.deepEqual(await recibir(avisoDeWhatsApp(SECRETO, losDos)), { nuevos: 1, sin_canal: 1 });
  assert.deepEqual([await textos(suyo.tienda), await textos(vecino.tienda)], [[], ["Al de junto"]]);
  assert.deepEqual(await ultimoAviso(), recortado(suyo.numero, vecino.numero), "traia algo del que se solto");
});

test("vuelto a conectar guarda otra vez, en la conversacion de siempre", async () => {
  const numero = telefono();
  const suyo = await conSuNumero(numero);
  await llega(suyo.numero, escribe("De antes"));
  await soltar(suyo);
  await llega(suyo.numero, escribe("De mientras"));
  assert.equal((await pasosEn(db, cofre).conectar(suyo.tienda, "whatsapp", numero)).canal, suyo.canal);
  assert.deepEqual(await llega(suyo.numero, escribe("De ahora")), { nuevos: 1 });
  assert.deepEqual(await textos(suyo.tienda), ["De ahora", "De antes"]);
  assert.equal((await guardado(suyo.tienda)).conversaciones.length, 1);
});

test("los numeros del equipo, y los que estan conectados, reciben igual que antes de esta migracion", async () => {
  const [delEquipoSuyo, deUnaTienda] = [telefono(), telefono()];
  const conectarlos = async (base: PGlite) => {
    const tienda = await nuevaTienda(base, { piloto: false });
    const pausado = await delEquipo(base, tienda, delEquipoSuyo);
    await llamar(base, "authenticated", ADMIN, "cambiar_estado_canal_whatsapp", { p_canal_id: pausado, p_activo: false });
    return { base, tienda, conectada: (await conSuNumero(deUnaTienda, base)).tienda };
  };
  // Primero se conectan: lo que le escribieron antes a una tienda no entra desde 20261231001100.
  const [enLaDeHoy, enLaDeAntes] = [await conectarlos(db), await conectarlos(deAntes)];
  const avisos = [delEquipoSuyo, deUnaTienda].flatMap(({ cuenta_id: numero }) => {
    const [hola, dime, direccion] = [nuevoWamid(), nuevoWamid(), nuevoWamid()];
    const cambios: Cambio[] = [
      escribe("Hola", hola), contesta("Dime", dime), escribe("Mi direccion", direccion), ...deTodo(hola, dime).map(([, cambio]) => cambio), retira(direccion),
      { field: "message_template_status_update", value: { event: "APPROVED" } }, { value: {} },
    ];
    return cambios.map((cambio) => avisoDeWhatsApp(SECRETO, [{ numero, ...cambio }]));
  });
  const recibirlos = async ({ base, tienda, conectada }: typeof enLaDeHoy) => {
    const contados: Fila[] = [];
    for (const aviso of avisos) contados.push(await recibir(aviso, base));
    return {
      contados, delEquipo: await guardado(tienda, base), deLaTienda: await guardado(conectada, base),
      crudos: await filas("select resultado, cuerpo from public.eventos_webhook_whatsapp where huella = any($1) order by huella",
        [avisos.map(({ cuerpo }) => cofre.huellaDePase(cuerpo))], base),
    };
  };
  const [ahora, antes] = [await recibirlos(enLaDeHoy), await recibirlos(enLaDeAntes)];
  assert.equal(ahora.crudos.length, avisos.length);
  /** Lo unico que cambio despues, y a proposito (20261231001100): contestar desde el telefono deja leida la conversacion. */
  const yaLeida = ({ conversaciones: [clara, ...lasDemas], ...resto }: typeof antes.delEquipo) => {
    assert.equal(clara!.no_leidos, 3);
    return { ...resto, conversaciones: [{ ...clara, no_leidos: 0 }, ...lasDemas] };
  };
  assert.deepEqual(ahora, { ...antes, delEquipo: yaLeida(antes.delEquipo), deLaTienda: yaLeida(antes.deLaTienda) });
  assert.deepEqual([...new Set(ahora.contados.flatMap(Object.keys))].sort(),
    ["ecos", "editados", "eliminados", "estados", "estados_sin_mensaje", "ignorados", "nuevos"], "paso de todo");
});

// --- Lo que le pasa a una cuenta entera ---

/** «Desconectar» desde el telefono, como lo avisa Meta. Un minuto adelante es «ahorita», sin depender del segundo. */
function quitada(cuenta: string, cambios: Fila = {}, { hace = -MINUTO, ...entry }: Fila & { hace?: number } = {}, mas: Fila[] = []): Aviso {
  return avisoDeCuentaDeWhatsApp(SECRETO, {
    event: "PARTNER_REMOVED", waba_info: { waba_id: cuenta, owner_business_id: idDeMeta() },
    disconnection_info: { reason: "ACCOUNT_DISCONNECTED", initiated_by: "USER" }, ...cambios,
  }, { time: Math.floor(Date.now() / 1000) - hace, ...entry }, mas);
}

test("quitarla desde el telefono deja por reconectar lo que conectaron las tiendas en esa cuenta, y tira sus llaves", async () => {
  const cuenta = idDeMeta();
  const [uno, dos, deOtraCuenta, suelto] = [
    await conSuNumero(telefono(cuenta)), await conSuNumero(telefono(cuenta)), await conSuNumero(), await conSuNumero(telefono(cuenta)),
  ];
  await soltar(suelto);
  const equipo = await delEquipo(db, await nuevaTienda(db, { piloto: false }), telefono(cuenta));
  const intactos = () => Promise.all([deOtraCuenta.canal, suelto.canal, equipo].map(canal));
  const antes = await intactos();

  // El id de `entry` es el de otra cuenta conectada: no se le cree.
  assert.deepEqual(await recibir(quitada(cuenta, {}, { id: deOtraCuenta.cuenta })), { desconectados: 1 });
  for (const { canal: id } of [uno, dos]) {
    assert.deepEqual(await comoQuedo(id), POR_RECONECTAR);
    assert.ok(esDeAhora((await canal(id)).conexion_at), "desde ahora");
  }
  assert.deepEqual(await intactos(), antes, "ni el de otra cuenta, ni el que ya se habia soltado, ni el del equipo");
  assert.deepEqual(await comoQuedo(deOtraCuenta.canal), EN_USO);
  assert.deepEqual(await ultimoAviso(), recortado(), "de quien es la cuenta no se queda");
});

test("repetido no la mueve, y vuelta a conectar no la tumba un aviso de antes", async () => {
  const numero = telefono();
  const suyo = await conSuNumero(numero);
  const aviso = quitada(suyo.cuenta);
  assert.deepEqual(await recibir(aviso), { desconectados: 1 });
  const { conexion_at: desde } = await canal(suyo.canal);
  assert.deepEqual(await recibir(aviso), { duplicado: true });
  assert.deepEqual(await recibir(quitada(suyo.cuenta)), { ignorados: 1 }, "el mismo, con otro cuerpo");
  assert.deepEqual((await canal(suyo.canal)).conexion_at, desde);

  const { llave } = await pasosEn(db, cofre).conectar(suyo.tienda, "whatsapp", numero);
  await pasosEn(db, cofre).anotar(llave.id, "bien");
  for (const hace of [MINUTO, HORA, 24 * HORA]) assert.deepEqual(await recibir(quitada(suyo.cuenta, {}, { hace })), { ignorados: 1 }, `de hace ${hace} segundos`);
  assert.deepEqual(await comoQuedo(suyo.canal), EN_USO);
  // Si la conecto hace dos horas, el de hace una si es de esta.
  await filas("update redes_privadas.llaves set created_at = now() - interval '2 hours' where id = $1", [llave.id]);
  assert.deepEqual(await recibir(quitada(suyo.cuenta, {}, { hace: HORA })), { desconectados: 1 });
  assert.deepEqual(await comoQuedo(suyo.canal), POR_RECONECTAR);
});

test("recien confirmada tambien se cae, y la hora vale en segundos o en milisegundos", async () => {
  for (const time of [Math.floor(Date.now() / 1000) + MINUTO, String(Date.now() + MINUTO * 1000)]) {
    const numero = telefono();
    const { canal: id } = await pasosEn(db, cofre).conectar(await nuevaTienda(db), "whatsapp", numero);
    assert.equal((await comoQuedo(id))!.conexion, "conectando");
    assert.deepEqual(await recibir(quitada(numero.waba_id, {}, { time })), { desconectados: 1 }, String(time));
    assert.deepEqual(await comoQuedo(id), POR_RECONECTAR);
  }
});

test("lo que no dice que la quitaron, o no dice de cual o cuando, no toca nada ni tumba el aviso", async () => {
  const suyo = await conSuNumero();
  const { cuenta } = suyo;
  const sinEfecto: Aviso[] = [
    // Registro su numero en otro telefono: puede volver solo, y lo sigue la revision de cada dia.
    quitada(cuenta, { disconnection_info: { reason: "USER_RE_REGISTERED", initiated_by: "USER" } }),
    ...["ACCOUNT_OFFBOARDED", "ACCOUNT_RECONNECTED", "ACCOUNT_DELETED", "PARTNER_ADDED", "PARTNER_APP_UNINSTALLED", "partner_removed", null, 7]
      .map((event) => quitada(cuenta, { event })),
    ...[undefined, null, "", "1", "123 456 789", `${cuenta}' or true --`, { waba_id: cuenta }].map((waba_id) => quitada(cuenta, { waba_info: { waba_id } }, { id: cuenta })),
    ...[undefined, null, "PARTNER_REMOVED", [cuenta]].map((waba_info) => quitada(cuenta, { waba_info }, { id: cuenta })),
    ...[undefined, null, "", "ayer", 0, -1, 99_999_999_999, 1.5, [1]].map((time) => quitada(cuenta, {}, { time })),
    ...[null, "PARTNER_REMOVED", 7, [], {}].map((value) => avisoDeCuentaDeWhatsApp(SECRETO, value, { id: cuenta })),
  ];
  const antes = await canal(suyo.canal);
  for (const aviso of sinEfecto) assert.deepEqual(await recibir(aviso), { ignorados: 1 }, aviso.cuerpo);
  assert.deepEqual(await recibir(quitada(idDeMeta())), { sin_canal: 1 }, "una cuenta que nadie conecto");
  const delEquipoSolo = telefono();
  await delEquipo(db, await nuevaTienda(db, { piloto: false }), delEquipoSolo);
  assert.deepEqual(await recibir(quitada(delEquipoSolo.waba_id)), { sin_canal: 1 }, "o que solo tiene numeros del equipo");
  const suelto = await conSuNumero();
  await soltar(suelto);
  assert.deepEqual(await recibir(quitada(suelto.cuenta)), { sin_canal: 1 }, "o que ya se solto");
  const { cuerpo } = quitada(cuenta);
  for (const firma of [`sha256=${"0".repeat(64)}`, quitada(cuenta).firma]) await rechaza(recibir({ firma, cuerpo }), "P0401");
  assert.deepEqual([await canal(suyo.canal), await comoQuedo(suyo.canal)], [antes, EN_USO]);
});

test("con otra razon, o sin ella, tambien la quitaron; y los mensajes que vengan en el mismo aviso entran", async () => {
  const razones = ["BUSINESS_DOWNGRADE", "CHANGE_NUMBER", "COMPANION_INACTIVITY", "PRIMARY_INACTIVITY", "UNA_NUEVA"].map((reason) => ({ reason, initiated_by: "SYSTEM" }));
  const vecino = await conSuNumero();
  for (const disconnection_info of [undefined, null, "sin forma", ...razones]) {
    const suyo = await conSuNumero();
    const mensaje = { field: "messages", value: { metadata: { phone_number_id: vecino.numero }, ...escribe("Hola").value } };
    assert.deepEqual(await recibir(quitada(suyo.cuenta, { disconnection_info }, {}, [mensaje])), { nuevos: 1, desconectados: 1 }, JSON.stringify(disconnection_info));
    assert.deepEqual(await comoQuedo(suyo.canal), POR_RECONECTAR);
  }
  assert.deepEqual(await comoQuedo(vecino.canal), EN_USO);
});

// --- El numero que ya no esta en la nube de Meta ---

const enLaNube = (llave: string | null, sigue: boolean | null) =>
  llamar<boolean>(db, "service_role", null, "anotar_numero_en_la_nube", { p_llave_id: llave, p_sigue: sigue });
/** La primera y la ultima vez que Meta dijo que ya no esta. */
const marca = async (id: string) => {
  const { fuera_de_la_nube_desde: desde, fuera_de_la_nube_hasta: hasta } = await canal(id);
  return [desde, hasta] as [Date | null, Date | null];
};
const SIN_MARCA = [null, null];

test("la marca dice desde cuando salio y la ultima vez que Meta lo dijo; se quita al volver y no cambia nada mas", async () => {
  const suyo = await conSuNumero();
  const loDemas = async () => {
    const { fuera_de_la_nube_desde: _, fuera_de_la_nube_hasta: __, ...resto } = await canal(suyo.canal);
    return [resto, await filas("select * from redes_privadas.llaves where id = $1", [suyo.llave])];
  };
  const antes = await loDemas();
  assert.equal(await enLaNube(suyo.llave, true), true);
  assert.deepEqual(await marca(suyo.canal), SIN_MARCA);

  assert.equal(await enLaNube(suyo.llave, false), true);
  const [primera, ultima] = await marca(suyo.canal);
  assert.ok(esDeAhora(primera));
  assert.deepEqual(ultima, primera, "lo ha dicho una sola vez");
  await filas("update public.canales_whatsapp set fuera_de_la_nube_desde = now() - interval '1 day', fuera_de_la_nube_hasta = now() - interval '1 day' where id = $1", [suyo.canal]);
  const [ayer] = await marca(suyo.canal);
  assert.equal(await enLaNube(suyo.llave, false), true);
  const [desde, hasta] = await marca(suyo.canal);
  assert.deepEqual(desde, ayer, "sigue fuera desde ayer");
  assert.ok(esDeAhora(hasta), "y hoy lo volvio a decir");
  assert.equal(await enLaNube(suyo.llave, true), true);
  assert.deepEqual(await marca(suyo.canal), SIN_MARCA);
  assert.deepEqual(await loDemas(), antes, "ni su conexion, ni su llave, ni cuando se comprobo");
});

test("comprobar que esta bien tambien la quita, aunque ya lo estuviera; otro resultado no", async () => {
  const suyo = await conSuNumero();
  const { anotar } = pasosEn(db, cofre);
  await enLaNube(suyo.llave, false);
  const { conexion_at: desde } = await canal(suyo.canal);
  assert.equal(await anotar(suyo.llave, "bien"), true);
  assert.deepEqual([await marca(suyo.canal), (await canal(suyo.canal)).conexion_at], [SIN_MARCA, desde]);

  await enLaNube(suyo.llave, false);
  for (const conexion of ["falta_permiso", "mensajes_apagados", "reconectar"]) {
    assert.equal(await anotar(suyo.llave, conexion), true);
    assert.ok((await marca(suyo.canal)).every(esDeAhora), conexion);
  }
});

test("la respuesta de una llave que ya no se usa no marca a la nueva, y la de otra red no marca nada", async () => {
  const numero = telefono();
  const suyo = await conSuNumero(numero);
  const { llave: nueva } = await pasosEn(db, cofre).conectar(suyo.tienda, "whatsapp", numero);
  const { llave: deMessenger } = await pasosEn(db, cofre).conectar(await nuevaTienda(db), "messenger", pagina());
  for (const llave of [suyo.llave, deMessenger.id, randomUUID(), null]) assert.equal(await enLaNube(llave, false), false);
  assert.deepEqual(await marca(suyo.canal), SIN_MARCA);
  await rechaza(enLaNube(nueva.id, null), "22023");
  await soltar(suyo);
  assert.equal(await enLaNube(nueva.id, false), false, "suelta, ya no se le pregunta a Meta");
  assert.deepEqual(await marca(suyo.canal), SIN_MARCA);
});

test("cada tienda lee su marca con su sesion, y no la de otra", async () => {
  const [suyo, otra] = [await conSuNumero(), await nuevaTienda(db)];
  await enLaNube(suyo.llave, false);
  const leer = (quien: string) =>
    como(db, "authenticated", quien, "select fuera_de_la_nube_desde, fuera_de_la_nube_hasta from public.canales_whatsapp where id = $1", [suyo.canal]);
  assert.deepEqual([(await leer(suyo.tienda)).length, await leer(otra)], [1, []]);
});

// --- El plazo de un viaje ---

test("al abrirlo dice ademas cuantos segundos le quedan; lo demas sigue igual", async () => {
  const abrirlo = async (base: PGlite, faltan?: string) => {
    const pasos = pasosEn(base, cofre);
    const viaje = await pasos.empezar(await nuevaTienda(base, { negocio: "Fonda Lupe" }), "whatsapp");
    if (faltan) await filas("update redes_privadas.intentos set vence_at = now() + $2::interval where id = $1", [viaje.intento, faltan], base);
    return pasos.abrir(viaje);
  };
  const { segundos, usuario: _, ...abierto } = (await abrirlo(db))!;
  const { usuario: __, ...antes } = (await abrirlo(deAntes))!;
  assert.deepEqual(abierto, antes);
  const entre = (cuantos: unknown, menos: number, mas: number) => Number.isInteger(cuantos) && (cuantos as number) >= menos && (cuantos as number) <= mas;
  assert.ok(entre(segundos, 880, 900), `quince minutos: ${segundos}`);
  const { segundos: pocos } = (await abrirlo(db, "95.9 seconds"))!;
  assert.ok(entre(pocos, 75, 95), `sin redondear para arriba: ${pocos}`);
  assert.equal(await abrirlo(db, "-1 second"), null, "vencido no se abre");
});

// --- Quien ---

test("lo de adentro no lo llama nadie, y lo del servidor, solo el servidor", async () => {
  const suyo = await conSuNumero();
  const { cuerpo } = quitada(suyo.cuenta);
  const [{ time, changes: [{ value }] }] = (JSON.parse(cuerpo) as { entry: [{ time: number; changes: [{ value: Fila }] }] }).entry;
  const deAdentro = ["select public.whatsapp_ingerir_cuenta($1, $2)", [JSON.stringify(value), String(time)]] as const;
  const delServidor = [
    ["select public.anotar_numero_en_la_nube($1, false)", [suyo.llave]], ["select public.anotar_conexion_de_red($1, 'reconectar')", [suyo.llave]],
    ["select public.abrir_conexion_de_red($1, $1)", ["a"]],
  ] as const;
  const NO = /^permission denied for function/;
  await rechaza(como(db, "service_role", null, deAdentro[0], [...deAdentro[1]]), "42501", NO);
  for (const [papel, persona] of [["anon", null], ["authenticated", suyo.tienda], ["authenticated", ADMIN]] as const) {
    for (const [sql, valores] of [deAdentro, ...delServidor]) await rechaza(como(db, papel, persona, sql, [...valores]), "42501", NO);
  }
  assert.deepEqual([await comoQuedo(suyo.canal), await marca(suyo.canal)], [EN_USO, SIN_MARCA]);
});

// --- Aplicarla y quitarla ---

const LAS_COLUMNAS = ["desde", "hasta"].map((cual) => `public canales_whatsapp fuera_de_la_nube_${cual} timestamp with time zone YES`);

test("cambia tres funciones por dentro, y agrega dos y dos columnas: nada mas", async () => {
  const [ahora, antes] = [recienPuesta, await foto(deAntes)];
  assert.deepEqual(ahora.columnas.filter((linea) => !antes.columnas.includes(linea)), LAS_COLUMNAS);
  const deAntesDe = new Map(antes.funciones.map((funcion) => [funcion.firma, funcion]));
  const [viejas, nuevas] = [ahora.funciones.filter(({ firma }) => deAntesDe.has(firma)), ahora.funciones.filter(({ firma }) => !deAntesDe.has(firma))];
  assert.deepEqual(viejas.filter(({ firma, cuerpo }) => deAntesDe.get(firma)!.cuerpo !== cuerpo).map(({ firma }) => firma).sort(), [INGERIR, ANOTAR, ABRIR].sort());
  const sinCuerpo = (lista: typeof viejas) => lista.map(({ cuerpo: _, ...resto }) => resto);
  assert.deepEqual(sinCuerpo(viejas), sinCuerpo(antes.funciones), "mismos permisos, search_path y dueño");
  assert.deepEqual(Object.fromEntries(nuevas.map(({ firma, permisos }) => [firma, permisos])),
    { [DE_CUENTA]: "postgres:EXECUTE", [EN_LA_NUBE]: "postgres:EXECUTE service_role:EXECUTE" });
  assert.deepEqual(nuevas.filter(({ forma }) => !forma.includes('search_path=""')), []);
  const { funciones: _f, columnas: _c, ledger: _l, ...forma } = ahora;
  const { funciones: _g, columnas: _d, ledger: _m, ...formaDeAntes } = antes;
  assert.deepEqual(forma, formaDeAntes, "ni una politica, una restriccion, un indice o una tarea");
});

test("el texto no lleva ninguna orden de borrar, ni su propia transaccion", async () => {
  const sql = await leerDelRepo(AL_DIA);
  assert.doesNotMatch(sql, /\b(?:delete|drop|truncate)\b/i);
  assert.doesNotMatch(sql, /^\s*(?:begin|commit)\s*;/im);
});

test("se puede aplicar otra vez, ya con numeros conectados, sueltos y marcados", async () => {
  const base = await crear(MIGRACION, SOLTAR, AVISOS, AL_DIA);
  try {
    const [marcado, suelto] = [await conSuNumero(telefono(), base), await conSuNumero(telefono(), base)];
    await llamar(base, "service_role", null, "anotar_numero_en_la_nube", { p_llave_id: marcado.llave, p_sigue: false });
    assert.equal(await pasosEn(base, cofre).desconectar(suelto.tienda, "whatsapp", suelto.canal), true);
    const todo = async () => ({
      ...(await foto(base)),
      guardado: await Promise.all(["public.canales_whatsapp", "redes_privadas.llaves"].map((tabla) => filas(`select * from ${tabla} order by id`, [], base))),
    });
    const primera = await todo();
    await aplicar(base, AL_DIA);
    assert.deepEqual(await todo(), primera);
  } finally {
    await base.close();
  }
});

test("con ella puesta, las dos de donde salen sus funciones ya no se repiten: se detienen y no cambian nada", async () => {
  const antes = await foto(db);
  await rechaza(aplicar(db, TELEFONO), "P0001", /ingerir_webhook_whatsapp\(text,text\) no es la conocida/);
  const { message } = await rechaza(aplicar(db, MIGRACION), "P0001");
  assert.deepEqual(await foto(db), antes);
  // A ninguna tabla le falta RLS. Que es lo que dice y por que lo explican la nota de arriba y la guia.
  assert.equal(message, "redes_privadas: alguna tabla quedo sin RLS");
  assert.deepEqual(await filas("select relname from pg_class where relnamespace = 'redes_privadas'::regnamespace and relkind = 'r' and not relrowsecurity"), []);
  for (const donde of [AL_DIA, "docs/BANDEJA-WHATSAPP-2026-11-08.md"]) assert.ok((await leerDelRepo(donde)).includes("alguna tabla quedo sin RLS"), donde);
});

test("si alguna funcion no es la que se reviso, o falta, no se aplica nada", async () => {
  const base = await crear();
  try {
    await rechaza(aplicar(base, AL_DIA), "P0001", /anotar_conexion_de_red.*no esta/);
    await aplicar(base, MIGRACION);
    const nuevas: Record<string, string> = {
      [DE_CUENTA]: "(jsonb, text) returns text language sql as 'select null::text'",
      [EN_LA_NUBE]: "(uuid, boolean) returns boolean language sql as 'select true'",
    };
    for (const firma of [INGERIR, ANOTAR, ABRIR, ...Object.keys(nuevas)]) {
      const nombre = firma.slice(0, firma.indexOf("("));
      const [{ def }] = (await filas<{ def: string | null }>("select pg_get_functiondef(to_regprocedure($1)) as def", [firma], base)) as [{ def: string | null }];
      await base.exec(def ? def.replace("AS $function$", (inicio) => `${inicio}\n  -- Otra cosa.`) : `create function ${nombre}${nuevas[firma]}`);
      const antes = await foto(base);
      const error = await rechaza(aplicar(base, AL_DIA), "P0001");
      assert.ok(error.message.includes(nombre), error.message);
      assert.deepEqual(await foto(base), antes, "ni las columnas");
      await base.exec(def ?? `drop function ${firma}`);
    }
    await aplicar(base, AL_DIA);
  } finally {
    await base.close();
  }
});

test("la reversion devuelve las tres funciones, se puede repetir, y la migracion vuelve a entrar", async () => {
  const base = await crear(MIGRACION, SOLTAR, AVISOS);
  try {
    const antes = await foto(base);
    await aplicar(base, AL_DIA);
    const suyo = await conSuNumero(telefono(), base);
    await llamar(base, "service_role", null, "anotar_numero_en_la_nube", { p_llave_id: suyo.llave, p_sigue: false });
    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION_DE_AL_DIA);
      assert.deepEqual(await foto(base), antes);
    }
    assert.deepEqual(await recibir(quitada(suyo.cuenta), base), { ignorados: 1 }, "como antes, no se lee");
    await pasosEn(base, cofre).desconectar(suyo.tienda, "whatsapp", suyo.canal);
    assert.deepEqual(await recibir(avisoDeWhatsApp(SECRETO, [{ numero: suyo.numero, ...escribe("Hola") }]), base), { nuevos: 1 });
    await aplicar(base, AL_DIA);
    assert.deepEqual(await recibir(avisoDeWhatsApp(SECRETO, [{ numero: suyo.numero, ...escribe("Otra vez") }]), base), { sin_canal: 1 });
  } finally {
    await base.close();
  }
});

test("va antes que las de donde salen sus funciones, y al final no queda nada de ninguna", async () => {
  const base = await crear();
  try {
    const sinNinguna = await foto(base);
    for (const migracion of [MIGRACION, SOLTAR, AVISOS, AL_DIA]) await aplicar(base, migracion);
    for (const reversion of [REVERSION_DE_AVISOS, REVERSION_DE_SOLTAR]) await revertir(base, reversion);
    const conEsta = await foto(base);
    for (const reversion of [REVERSION, REVERSION_DE_TELEFONO]) await rechaza(revertir(base, reversion), "P0001", /20261231000600/);
    assert.deepEqual(await foto(base), conEsta);
    for (const reversion of [REVERSION_DE_AL_DIA, REVERSION]) await revertir(base, reversion);
    assert.deepEqual(await foto(base), sinNinguna);
    await revertir(base, REVERSION_DE_TELEFONO);
  } finally {
    await base.close();
  }
});
