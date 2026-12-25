// El panel del equipo (/admin/redes y /admin/whatsapp) con las cuentas que conecto cada tienda: se ven y se pausan, pero solo su
// dueño las suelta; el numero que ya solto lo quita el equipo. Y quien puede conectar las suyas, que sale de la bitacora con la
// sesion de un administrador.
// Las acciones, la base y las politicas de la bitacora son las de verdad; Meta, no.
//   pnpm exec tsx scripts/test-panel-de-redes.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nuevaLlaveDeMeta, type PaginaFalsa } from "../apps/web/lib/pruebas/meta-falso";
import { leerDelRepo } from "./lib/pglite-moderacion";
import { ADMIN, como, idDeMeta, nuevaTienda, usuarioDe } from "./lib/pglite-redes";
import {
  CON_META, abrirBase, canalDe, canalesDe, cerrarBase, cofre, db, filas, llavesDe, nuevaPagina, nuevoNumero, nuevoWhatsApp, preparar,
} from "./lib/tienda-con-meta";
import { Navegador, encender } from "./lib/viaje-de-redes";

before(async () => {
  await abrirBase();
  // La bitacora, con quien la puede leer segun las migraciones que lo deciden.
  const laCrea = await leerDelRepo("supabase/migrations/20260425000003_audit_log.sql");
  await db.exec(laCrea.slice(laCrea.indexOf("ALTER TABLE audit_log ENABLE"), laCrea.indexOf("-- No UPDATE/DELETE")));
  const laAjusta = await leerDelRepo("supabase/migrations/20260602000001_optimize_rls_performance.sql");
  await db.exec(/ALTER POLICY "admins_read_audit"[^;]+;/.exec(laAjusta)![0]);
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

test("quién puede conectar: el equipo la agrega y la quita, y solo un administrador ve la lista", async () => {
  const [ana, beto, caro] = [await nuevaTienda(db, { nombre: "Ana", piloto: false }), await nuevaTienda(db, { nombre: "Beto", piloto: false }), await nuevaTienda(db, { nombre: "Caro", piloto: false })];
  const vicino = await encender(db, cofre);
  const enLaLista = async (quien = equipo()) => (await vicino.enElPanel(quien, (panel) => panel.habilitadas())).map(({ id }) => id).filter((id) => [ana, beto, caro].includes(id));
  const puede = async (tienda: string) => (await como<{ puede: boolean }>(db, "authenticated", tienda, "select public.puedo_conectar_redes() as puede"))[0]!.puede;
  const habilitar = (tienda: string, quien = equipo()) => vicino.enElPanel(quien, (panel) => panel.habilitarTienda(NADA, conLosDatos({ username: usuarioDe(tienda) })));
  assert.deepEqual(await enLaLista(), []);
  for (const tienda of [ana, beto, caro]) assert.equal((await habilitar(tienda)).ok, true);
  assert.deepEqual([await enLaLista(), await puede(ana)], [[caro, beto, ana], true]);
  // Lo demas que el equipo hace con una tienda tambien queda en la bitacora, y no dice nada de sus redes.
  await filas("insert into public.audit_log (actor_id, action, target_type, target_id, metadata) values ($1, 'user.suspend', 'profile', $2, '{}')", [ADMIN, ana]);
  assert.deepEqual(await enLaLista(), [caro, beto, ana]);

  assert.equal((await vicino.enElPanel(equipo(), (panel) => panel.deshabilitarTienda(beto))).ok, true);
  assert.deepEqual([await enLaLista(), await puede(beto)], [[caro, ana], false]);
  await filas("delete from public.profiles where id = $1", [caro]);
  assert.deepEqual(await enLaLista(), [ana], "la que borró su cuenta ya no sale");

  const comoAna = new Navegador("web");
  comoAna.entrar(ana);
  assert.deepEqual(await enLaLista(comoAna), [], "una tienda no lee la bitácora");
  assert.equal((await habilitar(beto, comoAna)).ok, false);
  assert.equal(await puede(beto), false);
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
  assert.deepEqual(conectar, { ok: false, mensaje: "Messenger: esa cuenta la conectó su tienda, y solo ella la conecta o la quita, desde «Mis redes»." });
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

test("quien pidió en Meta que se borre lo suyo: la consulta de la guía trae el número que conectó, y el equipo lo quita", async () => {
  const persona = idDeMeta();
  const [ana, beto] = [await preparar({ red: "whatsapp", deMeta: { usuario: persona } }), await preparar({ red: "whatsapp", deMeta: { usuario: idDeMeta() } })];
  for (const tienda of [ana, beto]) await tienda.conectada();
  const { id } = await canalDe(ana.tienda);
  const [solicitud] = await filas<{ codigo: string }>("select public.pedir_borrado_de_meta($1, now()) ->> 'codigo' as codigo", [persona]);
  // La de la guía, tal cual: es la que el equipo va a copiar.
  const consulta = /SELECT DISTINCT c\.id[^;]+;/.exec(await leerDelRepo("docs/BANDEJA-WHATSAPP-2026-11-08.md"))![0].replace("<código>", solicitud!.codigo);
  assert.deepEqual(await filas(consulta), [{ id, numero_mostrado: "+52 222 555 0101", conexion: "desconectada", retirada_por: "revocada" }]);

  assert.equal((await ana.vicino.enElPanel(equipo(), (panel) => panel.eliminarCanalWhatsApp(id))).ok, true);
  assert.deepEqual([await canalesDe(ana.tienda), await llavesDe(ana.tienda)], [[], []]);
  assert.equal((await canalDe(beto.tienda)).conexion, "bien");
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
