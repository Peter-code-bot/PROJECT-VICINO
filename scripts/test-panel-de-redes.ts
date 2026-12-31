// El panel del equipo (/admin/redes y /admin/whatsapp) con las cuentas que conecto cada tienda: se ven y se pausan, pero solo su
// dueño las suelta; la que ya solto la quita el equipo. Y quien puede conectar las suyas, que sale de la lista de la base y no de
// la bitacora; cambiarlo, de una en una o para todas, pide la clave de seguridad del panel.
// Las acciones, la base y las politicas de la bitacora son las de verdad; Meta, no.
//   pnpm exec tsx scripts/test-panel-de-redes.ts
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nuevaLlaveDeMeta, type PaginaFalsa } from "../apps/web/lib/pruebas/meta-falso";
import { leerDelRepo } from "./lib/pglite-moderacion";
import { ADMIN, avisoDeMeta, avisoDeWhatsApp, como, idDeMeta, llamar, nuevaTienda, usuarioDe, type Fila } from "./lib/pglite-redes";
import { entrante, haceMinutos, texto, wamid } from "./lib/pglite-whatsapp";
import {
  CON_META, abrirBase, canalDe, canalesDe, cerrarBase, cofre, db, filas, llavesDe, nuevaPagina, nuevoInstagram, nuevoNumero, nuevoWhatsApp, preparar,
  type RedConMeta,
} from "./lib/tienda-con-meta";
import { Navegador, encender } from "./lib/viaje-de-redes";

/** Con el que Meta firma lo que manda. */
const secreto = randomBytes(16).toString("hex");

before(async () => {
  await abrirBase();
  await filas("insert into vault.secrets (name, secret) values ('whatsapp_app_secret', $1)", [secreto]);
  // La bitacora, con quien la puede leer y escribir segun las migraciones que lo deciden.
  const laCrea = await leerDelRepo("supabase/migrations/20260425000003_audit_log.sql");
  await db.exec(laCrea.slice(laCrea.indexOf("ALTER TABLE audit_log ENABLE"), laCrea.indexOf("-- No UPDATE/DELETE")));
  const laAjusta = await leerDelRepo("supabase/migrations/20260602000001_optimize_rls_performance.sql");
  await db.exec(/ALTER POLICY "admins_read_audit"[^;]+;/.exec(laAjusta)![0]);
  const laFirma = await leerDelRepo("supabase/migrations/20261221201500_moderacion_permisos_del_equipo.sql");
  for (const parte of [/ALTER POLICY "admins_insert_audit"[^;]+;/, /REVOKE INSERT ON public\.audit_log[^;]+;/, /GRANT INSERT \(actor_id[^;]+;/]) {
    await db.exec(parte.exec(laFirma)![0]);
  }
  // Los perfiles los lee cualquiera, como en la app.
  await db.exec("create policy todos on public.profiles for select using (true); create policy suyos on public.user_roles for select using (true)");
});
after(cerrarBase);

const equipo = () => {
  const navegador = new Navegador("web");
  navegador.entrar(ADMIN);
  return navegador;
};
const conLosDatos = (campos: Record<string, string>) => {
  const datos = new FormData();
  for (const [campo, valor] of Object.entries(campos)) datos.set(campo, valor);
  return datos;
};
const NADA = { ok: false, mensaje: null };
/** Se escribe con la cuenta ya conectada: lo de antes no entra. */
const ahora = () => ({ timestamp: haceMinutos(0) });

/** El equipo con su propio token de Meta, que ve esa pagina. Contesta lo que se le pidio. */
async function conMetaDelEquipo(pagina: PaginaFalsa) {
  const pedidas: string[] = [];
  const llaveDeLaPagina = nuevaLlaveDeMeta();
  const fetch = (async (entrada: string | URL, opciones?: RequestInit) => {
    const { pathname } = new URL(String(entrada));
    pedidas.push(`${opciones?.method ?? "GET"} ${pathname.replace(/^\/v[\d.]+/, "")}`);
    return Response.json(pathname.endsWith("/subscribed_apps") ? { success: true } : { name: pagina.name, access_token: llaveDeLaPagina });
  }) as typeof globalThis.fetch;
  return { pedidas, vicino: await encender(db, cofre, { meta: { fetch }, env: { META_ACCESS_TOKEN: nuevaLlaveDeMeta() } }) };
}

/** La de seguridad del panel, inventada en cada corrida. */
const CLAVE = randomBytes(12).toString("hex");
const CON_CLAVE = { env: { ADMIN_SECURITY_PASSWORD: CLAVE } };

test("quién puede conectar: el equipo la agrega y la quita con la clave del panel, y la lista dice quién puede de verdad", async () => {
  const nueva = (nombre: string) => nuevaTienda(db, { nombre, piloto: false });
  const [ana, beto, caro, dani] = [await nueva("Ana"), await nueva("Beto"), await nueva("Caro"), await nueva("Dani")];
  const vicino = await encender(db, cofre, CON_CLAVE);
  const enLaLista = async () => (await vicino.enElPanel(equipo(), (panel) => panel.habilitadas())).map(({ id }) => id).filter((id) => [ana, beto, caro, dani].includes(id));
  const puede = async (tienda: string) => (await como<{ puede: boolean }>(db, "authenticated", tienda, "select public.puedo_conectar_redes() as puede"))[0]!.puede;
  const habilitar = (tienda: string, quien = equipo(), clave = CLAVE) => vicino.enElPanel(quien, (panel) => panel.habilitarTienda(usuarioDe(tienda), clave));
  const quitar = (tienda: string, quien = equipo(), clave = CLAVE) => vicino.enElPanel(quien, (panel) => panel.deshabilitarTienda(tienda, clave));
  const NO_ES = { ok: false, mensaje: "Clave de seguridad incorrecta." };
  assert.deepEqual(await enLaLista(), []);
  assert.deepEqual(await habilitar(ana, equipo(), "otra"), NO_ES);
  assert.deepEqual([await enLaLista(), await puede(ana)], [[], false]);
  for (const tienda of [ana, beto, caro]) assert.equal((await habilitar(tienda)).ok, true);
  assert.deepEqual([await enLaLista(), await puede(ana)], [[caro, beto, ana], true]);
  // En la bitacora un administrador tambien escribe con su pura sesion, sin la clave: eso no mete ni saca a nadie.
  for (const [tienda, habilitado] of [[ana, false], [dani, true]] as const) {
    await como(db, "authenticated", ADMIN, "insert into public.audit_log (actor_id, action, target_type, target_id, metadata) values ($1, 'redes.habilitar', 'profile', $2, $3)",
      [ADMIN, tienda, { habilitado }]);
  }
  assert.deepEqual([await enLaLista(), await puede(ana), await puede(dani)], [[caro, beto, ana], true, false]);

  assert.deepEqual(await quitar(beto, equipo(), "otra"), NO_ES);
  assert.equal(await puede(beto), true);
  assert.equal((await quitar(beto)).ok, true);
  assert.deepEqual([await enLaLista(), await puede(beto)], [[caro, ana], false]);
  // La base sabe quien fue, y no con que clave.
  assert.deepEqual(await filas("select actor_id, metadata from public.audit_log where action = 'redes.habilitar' and target_id = $1 order by created_at", [beto]),
    [{ actor_id: ADMIN, metadata: { habilitado: true } }, { actor_id: ADMIN, metadata: { habilitado: false } }]);
  assert.ok(!JSON.stringify(vicino.argumentos).includes(CLAVE));
  await filas("delete from public.profiles where id = $1", [caro]);
  assert.deepEqual(await enLaLista(), [ana], "la que borró su cuenta ya no sale");

  const comoAna = new Navegador("web");
  comoAna.entrar(ana);
  assert.equal((await habilitar(beto, comoAna)).ok, false, "una tienda no la cambia, aunque sepa la clave");
  assert.equal((await quitar(ana, comoAna)).ok, false);
  assert.deepEqual([await puede(beto), await puede(ana)], [false, true]);
});

test("abrir a todas: con la clave del panel conecta una tienda que no está en la lista; al cerrarlo sigue conectada, y ya no puede conectar otra", async () => {
  const ana = await preparar({ servidor: CON_CLAVE });
  const { vicino, tienda, navegador } = ana;
  const abrir = (abierto: boolean, clave = CLAVE, quien = equipo()) => vicino.enElPanel(quien, (panel) => panel.abrirATodas(abierto, clave));
  const empezar = async () => Object.keys(await vicino.enMisRedes(navegador, (a) => a.empezarConexion("messenger")));
  assert.equal((await vicino.enElPanel(equipo(), (panel) => panel.deshabilitarTienda(tienda, CLAVE))).ok, true);
  assert.deepEqual(await empezar(), ["error"]);

  assert.deepEqual(await abrir(true, "otra"), { ok: false, mensaje: "Clave de seguridad incorrecta." });
  assert.equal((await abrir(true, CLAVE, navegador)).ok, false, "una tienda no, ni con la clave");
  assert.deepEqual(await empezar(), ["error"]);

  assert.equal((await abrir(true)).ok, true);
  assert.equal((await ana.conectada()).estado, "conectado");
  assert.equal((await abrir(false)).ok, true);
  assert.deepEqual([(await ana.enPantalla()).estado, Object.keys(await ana.comprobar())], ["conectado", ["conexion"]]);
  assert.deepEqual(await empezar(), ["error"]);

  assert.deepEqual(await filas("select actor_id, metadata from public.audit_log where action = 'redes.abrir_a_todos' order by created_at"),
    [{ actor_id: ADMIN, metadata: { abierto: true } }, { actor_id: ADMIN, metadata: { abierto: false } }]);
  assert.ok(!JSON.stringify(vicino.argumentos).includes(CLAVE), "la clave no llega a la base");
  ana.sinRastro();
});

test("la que conectó su tienda no se desconecta desde el panel, y en pausa sigue siendo suya", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    await ana.conectada();
    const { id } = await canalDe(ana.tienda);
    const [antes, llaves, pedidas] = [await canalesDe(ana.tienda), await llavesDe(ana.tienda), ana.meta.pedidas().length];

    const quitar = await ana.vicino.enElPanel(equipo(), (panel) => (red === "whatsapp" ? panel.eliminarCanalWhatsApp(id) : panel.eliminarCanalMeta(id)));
    assert.deepEqual([quitar.ok, /l[ao] conectó su tienda/.test(quitar.mensaje ?? "")], [false, true]);
    assert.deepEqual([await canalesDe(ana.tienda), await llavesDe(ana.tienda), ana.meta.pedidas().length], [antes, llaves, pedidas]);

    const pausar = await ana.vicino.enElPanel(equipo(), (panel) => (red === "whatsapp" ? panel.cambiarEstadoCanalWhatsApp(id, false) : panel.cambiarEstadoCanalMeta(id, false)));
    assert.equal(pausar.ok, true);
    assert.equal((await ana.enPantalla()).estado, "en_pausa");
    const suelta = await ana.desconectar();
    assert.ok("conexion" in suelta && suelta.conexion.estado === "desconectado", "su dueño la suelta aunque esté en pausa");
    ana.sinRastro();
  }
});

test("el equipo no vuelve a conectar la que su tienda soltó: se queda como estaba y se dice", async () => {
  const pagina = nuevaPagina();
  const ana = await preparar({ deMeta: { paginas: [pagina] } });
  await ana.conectada();
  await ana.desconectar();
  const antes = await canalesDe(ana.tienda);
  const { vicino, pedidas } = await conMetaDelEquipo(pagina);
  const conectar = await vicino.enElPanel(equipo(), (panel) => panel.conectarPagina(NADA, conLosDatos({ username: usuarioDe(ana.tienda), pagina_id: pagina.id })));
  assert.equal(conectar.ok, false);
  assert.match(conectar.mensaje ?? "", /^Messenger: esa cuenta la conectó su tienda, y ya la desconectó\./);
  assert.deepEqual([await canalesDe(ana.tienda), pedidas], [antes, [`GET /${pagina.id}`]]);
});

test("el equipo tampoco vuelve a conectar un número de WhatsApp que conectó su tienda, ni le cambia su cuenta", async () => {
  const ana = await preparar({ red: "whatsapp" });
  await ana.conectada();
  const datos = conLosDatos({ username: usuarioDe(ana.tienda), phone_number_id: ana.cuentas[0]!.id, waba_id: idDeMeta() });
  for (const dice of [/^Ese número lo conectó su tienda, y solo ella/, /^Ese número lo conectó su tienda, y ya lo desconectó\./]) {
    const antes = await canalesDe(ana.tienda);
    const { ok, mensaje } = await ana.vicino.enElPanel(equipo(), (panel) => panel.conectarCanalWhatsApp(NADA, datos));
    assert.equal(ok, false);
    assert.match(mensaje ?? "", dice);
    assert.deepEqual(await canalesDe(ana.tienda), antes);
    await ana.desconectar();
  }
});

test("el número que su tienda ya soltó lo quita el equipo, con sus conversaciones, y entonces ella puede conectar otro", async () => {
  const [viejo, nuevo] = [nuevoNumero(), nuevoNumero("+52 222 555 0202")];
  const ana = await preparar({ red: "whatsapp", deMeta: { whatsapp: [nuevoWhatsApp(viejo, nuevo)] } });
  await ana.conectada();
  const { id } = await canalDe(ana.tienda);
  await filas("insert into public.conversaciones_whatsapp (canal_id, negocio_id, wa_id) values ($1, $2, '5212220000001')", [id, ana.tienda]);
  const conversaciones = async () => (await filas("select 1 from public.conversaciones_whatsapp where negocio_id = $1", [ana.tienda])).length;
  await ana.desconectar();
  assert.deepEqual(await ana.confirmar(await ana.hastaListo(), nuevo.id), {
    error: "Ya tienes otro número. Primero quítalo abajo con «Quitar y borrar»: con «Desconectar» no basta.",
  });
  assert.equal(await conversaciones(), 1);

  const quitar = await ana.vicino.enElPanel(equipo(), (panel) => panel.eliminarCanalWhatsApp(id));
  assert.deepEqual(quitar, { ok: true, mensaje: "Número quitado; sus conversaciones y mensajes se borraron." });
  assert.deepEqual([await canalesDe(ana.tienda), await conversaciones()], [[], 0]);

  const terminada = await ana.confirmar(await ana.hastaListo(), nuevo.id);
  assert.ok("conexion" in terminada && terminada.conexion.estado === "conectado", JSON.stringify(terminada));
  assert.deepEqual((await canalesDe(ana.tienda)).map(({ cuenta_id }) => cuenta_id), [nuevo.id]);
  ana.sinRastro();
});

test("la cuenta de Instagram o Messenger que su tienda ya soltó también la quita el equipo, y entonces ella puede conectar otra", async () => {
  for (const [red, deMeta] of [
    ["messenger", { paginas: [nuevaPagina(), nuevaPagina("Panadería Ana Centro")] }],
    ["instagram", { instagram: [nuevoInstagram(), nuevoInstagram("panaderia.ana.centro")] }],
  ] as const) {
    const ana = await preparar({ red, deMeta });
    await ana.conectada();
    const [{ id }, otra] = [await canalDe(ana.tienda), ana.cuentas[1]!];
    await filas("insert into public.conversaciones_meta (canal_id, negocio_id, plataforma, contacto_id) values ($1, $2, $3, '900000000000002')", [id, ana.tienda, red]);
    const conversaciones = async () => (await filas("select 1 from public.conversaciones_meta where negocio_id = $1", [ana.tienda])).length;
    await ana.desconectar();
    assert.deepEqual(await ana.confirmar(await ana.hastaListo(), otra.id), {
      error: "Ya tienes otra cuenta de esa red. Primero quítala abajo con «Quitar y borrar»: con «Desconectar» no basta.",
    }, red);
    assert.equal(await conversaciones(), 1, red);

    const quitar = await ana.vicino.enElPanel(equipo(), (panel) => panel.eliminarCanalMeta(id));
    assert.deepEqual(quitar, { ok: true, mensaje: "Cuenta quitada; sus conversaciones y mensajes se borraron." }, red);
    assert.deepEqual([await canalesDe(ana.tienda), await conversaciones()], [[], 0], red);

    const terminada = await ana.confirmar(await ana.hastaListo(), otra.id);
    assert.ok("conexion" in terminada && terminada.conexion.estado === "conectado", JSON.stringify(terminada));
    assert.deepEqual((await canalesDe(ana.tienda)).map(({ cuenta_id }) => cuenta_id), [otra.id], red);
    ana.sinRastro();
  }
});

test("quien pidió en Meta que se borre lo suyo: con el paso de la guía sale el número que conectó, y al quitarlo se vacían sus avisos", async () => {
  const persona = idDeMeta();
  const [ana, beto] = [await preparar({ red: "whatsapp", deMeta: { usuario: persona } }), await preparar({ red: "whatsapp", deMeta: { usuario: idDeMeta() } })];
  for (const tienda of [ana, beto]) await tienda.conectada();
  // A cada tienda le escribe alguien.
  const clientas = [["5212220000021", "Clara", "¿Hacen roscas?"], ["5212220000022", "Diana", "¿Tienen conchas?"]] as const;
  for (const [i, { cuentas }] of [ana, beto].entries()) {
    const [numero, nombre, dice] = clientas[i]!;
    const aviso = avisoDeWhatsApp(secreto, [{ numero: cuentas[0]!.id, value: entrante({ numero, nombre }, { id: wamid(`borrado${i}`), ...ahora(), ...texto(dice) }) }]);
    assert.equal((await llamar<Fila>(db, "anon", null, "ingerir_webhook_whatsapp", { p_firma: aviso.firma, p_cuerpo: aviso.cuerpo })).nuevos, 1);
  }
  const { id } = await canalDe(ana.tienda);
  const [solicitud] = await filas<{ codigo: string }>("select public.pedir_borrado_de_meta($1, now()) ->> 'codigo' as codigo", [persona]);
  // La de la guía, tal cual: es la que el equipo va a copiar.
  const consulta = /SELECT DISTINCT c\.id[^;]+;/.exec(await leerDelRepo("docs/BANDEJA-WHATSAPP-2026-11-08.md"))?.[0];
  assert.ok(consulta, "la guía la trae");
  assert.deepEqual(await filas(consulta.replace("<código>", solicitud!.codigo)), [{ id, numero_mostrado: "+52 222 555 0101", conexion: "desconectada", retirada_por: "revocada" }]);

  assert.equal((await ana.vicino.enElPanel(equipo(), (panel) => panel.eliminarCanalWhatsApp(id))).ok, true);
  assert.deepEqual([await canalesDe(ana.tienda), await llavesDe(ana.tienda)], [[], []]);
  assert.equal((await canalDe(beto.tienda)).conexion, "bien");
  // De lo que Meta mandó tampoco queda nada de quien le escribió a ese número; lo que llegó a otro no se toca.
  const crudo = JSON.stringify(await filas("select cuerpo from public.eventos_webhook_whatsapp"));
  assert.deepEqual(clientas.map((suyo) => suyo.map((dato) => crudo.includes(dato))), [[false, false, false], [true, true, true]]);
});

test("quien pide que se borre lo que le escribió a una tienda: los pasos de la guía encuentran su conversación, y borran solo esa", async () => {
  const guia = await leerDelRepo("docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md");
  // Los dos, tal cual: son los que el equipo va a copiar. Borrar es una sola llamada, la misma para las tres redes.
  const pasos = guia.split("## Si alguien pide que se borre lo que le escribió a una tienda")[1]!.split("\n## ")[0]!;
  const [buscar, borrar, ...mas] = [...pasos.matchAll(/```sql\r?\n([^`]+)```/g)].map(([, sql]) => sql!.trim()) as [string, string, ...string[]];
  assert.deepEqual([borrar, mas], ["SELECT redes_privadas.vaciar_conversacion('<red>', '<id>');", []]);

  let folio = 0;
  const escribe = (red: RedConMeta, cuenta: string, quien: string, dice: string) => {
    folio += 1;
    if (red !== "whatsapp") return avisoDeMeta(secreto, red, cuenta, [{ sender: { id: quien }, recipient: { id: cuenta }, timestamp: Date.now(), message: { mid: `mid_guia_${folio}`, text: dice } }]);
    const persona = /^\d+$/.test(quien) ? { numero: quien } : { bsuid: quien };
    return avisoDeWhatsApp(secreto, [{ numero: cuenta, value: entrante(persona, { id: wamid(`guia${folio}`), ...ahora(), ...texto(dice) }) }]);
  };
  const llega = (red: RedConMeta, { firma, cuerpo }: ReturnType<typeof escribe>) =>
    llamar<Fila>(db, "anon", null, red === "whatsapp" ? "ingerir_webhook_whatsapp" : "ingerir_webhook_meta", { p_firma: firma, p_cuerpo: cuerpo });

  for (const [red, clienta, otra] of [
    ["messenger", "900000000000011", "900000000000012"],
    ["instagram", "900000000000011", "900000000000012"],
    ["whatsapp", "5212220000011", "5212220000012"],
    // Quien no enseña su número: Meta manda un identificador.
    ["whatsapp", "MX.1000000000011", "MX.1000000000012"],
  ] as const) {
    const ana = await preparar({ red });
    await ana.conectada();
    const cuenta = ana.cuentas[0]!.id;
    // Un celular de México es el mismo con el 1 o sin él, y Meta lo manda de las dos formas.
    const suyos = [escribe(red, cuenta, clienta, "¿Tienen pan de muerto?"), escribe(red, cuenta, clienta.replace(/^521/, "52"), "Va la palabra: Jacaranda")];
    for (const aviso of [...suyos, escribe(red, cuenta, otra, "¿A qué hora abren?")]) assert.equal((await llega(red, aviso)).nuevos, 1, `${red} ${clienta}`);
    const guardado = async () => [
      await filas("select id from public.conversaciones_meta where negocio_id = $1 union all select id from public.conversaciones_whatsapp where negocio_id = $1 order by id", [ana.tienda]),
      await filas("select texto from public.mensajes_meta where negocio_id = $1 union all select texto from public.mensajes_whatsapp where negocio_id = $1", [ana.tienda]),
    ] as const;
    const [antes] = await guardado();
    /** Lo que se sabe de quien escribió. */
    const loQueSeSabe = (id: unknown) => filas(`select nombre_perfil, usuario_perfil, ultimo_mensaje_texto, borrada_hasta is not null as vacia from (
      select id, nombre_perfil, usuario_perfil, ultimo_mensaje_texto, borrada_hasta from public.conversaciones_meta
      union all select id, nombre_perfil, usuario_perfil, ultimo_mensaje_texto, borrada_hasta from public.conversaciones_whatsapp) v where id = $1`, [id]);

    const encontradas = await filas(buscar.replaceAll("<palabra>", "jacaranda"));
    assert.deepEqual(encontradas.map(({ nombre_negocio, red: enCual }) => [nombre_negocio, enCual]), [["Panadería Ana", red]]);
    const { id } = encontradas[0]!;
    await db.exec(borrar.replaceAll("<red>", String(encontradas[0]!.red)).replaceAll("<id>", String(id)));
    // La fila se queda, sin nada suyo: es lo que impide que un aviso repetido la vuelva a llenar.
    const queda = [antes, [{ texto: "¿A qué hora abren?" }]];
    assert.equal(antes.length, 2);
    assert.deepEqual(await guardado(), queda, `${red} ${clienta}`);
    assert.deepEqual(await loQueSeSabe(id), [{ nombre_perfil: null, usuario_perfil: null, ultimo_mensaje_texto: null, vacia: true }]);

    // Ni de lo que Meta mando, ni si Meta lo repite.
    const crudo = JSON.stringify(await filas("select cuerpo from public.eventos_webhook_whatsapp"));
    for (const suyo of [clienta.slice(-10), "pan de muerto", "Jacaranda"]) assert.ok(!crudo.includes(suyo), `${red} ${suyo}`);
    assert.equal(crudo.includes(otra), red === "whatsapp", "el de otra persona no se toca");
    for (const aviso of suyos) assert.equal((await llega(red, aviso)).duplicado, true);
    assert.deepEqual(await guardado(), queda);
  }
});

test("quien pide que se borre lo suyo, desde el panel: se busca, se vacía y se cierra; con la clave, solo el equipo, y todo queda anotado", async () => {
  const [ana, beto] = [await preparar({ red: "messenger" }), await preparar({ red: "instagram" })];
  for (const tienda of [ana, beto]) await tienda.conectada();
  const vicino = await encender(db, cofre, CON_CLAVE);
  type Panel = Parameters<Parameters<typeof vicino.enElPanel>[1]>[0];
  const enElPanel = <T>(hacer: (panel: Panel) => Promise<T>, quien = equipo()): Promise<T> => vicino.enElPanel(quien, hacer);
  let folio = 0;
  const escribe = async (red: "messenger" | "instagram", cuenta: string, dice: string) => {
    folio += 1;
    const quien = "900000000000071";
    const aviso = avisoDeMeta(secreto, red, cuenta, [{ sender: { id: quien }, recipient: { id: cuenta }, timestamp: Date.now(), message: { mid: `mid_panel_${folio}`, text: dice } }]);
    assert.equal((await llamar<Fila>(db, "anon", null, "ingerir_webhook_meta", { p_firma: aviso.firma, p_cuerpo: aviso.cuerpo })).nuevos, 1);
  };
  await escribe("messenger", ana.cuentas[0]!.id, "¿Hacen roscas?");
  await escribe("messenger", ana.cuentas[0]!.id, "Tulipanes88");
  await escribe("instagram", beto.cuentas[0]!.id, "¿Tienen conchas?");

  // Alguien pidió que se borre lo suyo, y aquí no conectó nada. Lleva tres días.
  await filas("update redes_privadas.llaves set usuario_meta_id = '99999' where estado = 'activa' and usuario_meta_id is null");
  const [{ codigo }] = (await filas<{ codigo: string }>("select public.pedir_borrado_de_meta($1, now()) ->> 'codigo' as codigo", [idDeMeta()])) as [{ codigo: string }];
  await filas("update redes_privadas.solicitudes_de_borrado set recibida_at = recibida_at - interval '3 days' where codigo = $1", [codigo]);
  const suya = async () => (await enElPanel((panel) => panel.solicitudesDeBorrado()))!.abiertas.find((una) => una.codigo === codigo);
  const abierta = await suya();
  assert.deepEqual([abierta?.dias, abierta?.falta, abierta?.redes], [3, "cerrar", []]);

  // Ni una tienda ni un moderador, aunque sepan la clave; ni el equipo sin ella.
  const moderador = await nuevaTienda(db);
  await filas("insert into public.user_roles values ($1, 'moderator')", [moderador]);
  for (const persona of [ana.tienda, moderador]) {
    const otra = new Navegador("web");
    otra.entrar(persona);
    const NO_PUEDE = { ok: false, mensaje: "Solo un administrador puede hacer esto." };
    assert.deepEqual(await enElPanel((panel) => panel.buscarConversacion("tulipanes88", CLAVE), otra), NO_PUEDE);
    assert.deepEqual(await enElPanel((panel) => panel.cerrarSolicitud(codigo, CLAVE), otra), NO_PUEDE);
  }
  assert.deepEqual(await enElPanel((panel) => panel.buscarConversacion("tulipanes88", "otra")), { ok: false, mensaje: "Clave de seguridad incorrecta." });

  const encontrada = await enElPanel((panel) => panel.buscarConversacion("tulipanes88", CLAVE));
  assert.equal(encontrada.conversaciones?.length, 1, JSON.stringify(encontrada));
  assert.ok(!/roscas|tulipanes/i.test(JSON.stringify(encontrada)), "lo que escribió no sale");
  const [{ id, red }] = encontrada.conversaciones as [{ id: string; red: string }];
  const mensajes = () => Promise.all([ana.tienda, beto.tienda].map(async (tienda) => (await filas("select 1 from public.mensajes_meta where negocio_id = $1", [tienda])).length));
  assert.equal((await enElPanel((panel) => panel.vaciarConversacion(red, id, "otra"))).ok, false);
  assert.deepEqual(await mensajes(), [2, 1]);
  assert.equal((await enElPanel((panel) => panel.vaciarConversacion(red, id, CLAVE))).ok, true);
  assert.deepEqual(await mensajes(), [0, 1], "la de la otra tienda sigue");
  assert.equal((await enElPanel((panel) => panel.buscarConversacion("tulipanes88", CLAVE))).ok, false, "ya no sale");

  assert.equal((await enElPanel((panel) => panel.cerrarSolicitud(codigo, CLAVE))).ok, true);
  assert.equal(await suya(), undefined);
  assert.equal((await llamar<Fila>(db, "service_role", null, "ver_solicitud_de_borrado", { p_codigo: codigo })).terminada, true);
  assert.deepEqual(
    await filas("select actor_id, action, target_id from public.audit_log where action in ('redes.vaciar_conversacion', 'redes.cerrar_solicitud') order by action"),
    [{ actor_id: ADMIN, action: "redes.cerrar_solicitud", target_id: codigo }, { actor_id: ADMIN, action: "redes.vaciar_conversacion", target_id: id }],
  );
  assert.ok(!JSON.stringify(vicino.argumentos).includes(CLAVE), "la clave no llega a la base");
});

test("al desconectar la última que usa una página, sus avisos se quitan aunque quede una que su tienda ya soltó", async () => {
  for (const soltada of [true, false]) {
    const pagina = nuevaPagina();
    const ana = await preparar({ deMeta: { paginas: [pagina] } });
    await ana.conectada();
    const canal = randomUUID();
    await filas(`insert into public.canales_meta (id, negocio_id, plataforma, cuenta_id, pagina_id, conectado_por) values ($1, $2, 'instagram', $3, $4, $5)`,
      [canal, ana.tienda, idDeMeta(), pagina.id, ADMIN]);
    if (soltada) await ana.desconectar();
    const { vicino, pedidas } = await conMetaDelEquipo(pagina);
    assert.equal((await vicino.enElPanel(equipo(), (panel) => panel.eliminarCanalMeta(canal))).ok, true);
    assert.deepEqual(pedidas, soltada ? [`GET /${pagina.id}`, `DELETE /${pagina.id}/subscribed_apps`] : []);
    assert.equal((await canalesDe(ana.tienda)).length, 1);
  }
});
