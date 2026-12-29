/**
 * Cada alerta de /admin/pagos dice en español que paso y que hacer. Los tipos se
 * leen de donde se crean (migraciones y Edge Functions): uno nuevo sin texto
 * rompe esta prueba.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { vistaDelUltimoMensaje } from "../chat/ultimo-mensaje";
import { WEB, buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../pruebas/supabase-falso";
import { etiquetaDeEstado } from "./acciones";
import { TEXTOS_DE_ALERTA, datosDeAlerta, textoDeAlerta, textoDeDetencion } from "./alertas";

const SUPABASE = path.join(WEB, "..", "..", "supabase");
const ORDEN = "00000000-0000-4000-8000-000000000001";
const CUENTA = "00000000-0000-4000-8000-000000000002";
const NUMERO = "00000000-0000-4000-8000-000000000003";
const VENDEDOR = "00000000-0000-4000-8000-000000000004";
const RECLAMO = "00000000-0000-4000-8000-000000000005";

function leer(carpeta: string, extension: string): string[] {
  return readdirSync(path.join(SUPABASE, carpeta), { recursive: true, encoding: "utf8" })
    .filter((archivo) => archivo.endsWith(extension) && !archivo.endsWith(`.test${extension}`))
    .map((archivo) => readFileSync(path.join(SUPABASE, carpeta, archivo), "utf8"));
}

/** Los que acepta la tabla y los que nombra el codigo que las crea. */
function tiposDeLaFuente(): string[] {
  const migraciones = leer("migrations", ".sql").filter((sql) => sql.includes("pagos_alerta"));
  const aceptados = migraciones
    .flatMap((sql) => [...sql.matchAll(/(?:CREATE TABLE public\.pagos_alertas|ALTER TABLE public\.pagos_alertas)\b[^;]*?\btipo\s+IN\s*\(([^)]*)\)/g)])
    .flatMap(([, lista = ""]) => [...lista.matchAll(/'(\w+)'/g)].map(([, tipo]) => tipo!));
  const creados = migraciones.flatMap((sql) =>
    [...sql.matchAll(/(?:pagos_alertar\(\s*|v_alerta\s*:=\s*(?:coalesce\(v_alerta,\s*)?)'(\w+)'/g)].map(([, tipo]) => tipo!));
  const avisados = leer("functions", ".ts").flatMap((ts) => [...ts.matchAll(/\bavisar(?:\?\.)?\(\s*"(\w+)"/g)].map(([, tipo]) => tipo!));
  for (const [de, tipos] of Object.entries({ aceptados, creados, avisados })) assert.ok(tipos.length > 0, `no se leyo ninguno de los ${de}`);
  return [...new Set([...aceptados, ...creados, ...avisados])].sort();
}

test("cada tipo de alerta que el codigo puede crear tiene su propio texto", () => {
  const tipos = tiposDeLaFuente();
  assert.deepEqual(Object.keys(TEXTOS_DE_ALERTA).sort(), tipos);
  const textos = tipos.map((tipo) => textoDeAlerta(tipo, {}));
  for (const [i, { titulo, paso, hacer }] of textos.entries()) {
    for (const texto of [titulo, paso, hacer]) {
      assert.ok(texto.length > 10, tipos[i]);
      assert.doesNotMatch(texto, /_/, `${tipos[i]} enseña un nombre interno`);
    }
  }
  assert.equal(new Set(textos.map(({ titulo }) => titulo)).size, tipos.length, "dos tipos con el mismo titulo");
});

test("cada aviso que la base escribe en el chat tiene su texto en la alerta de que falló y en la lista de chats", () => {
  const avisos = new Set(leer("migrations", ".sql")
    .flatMap((sql) => [...sql.matchAll(/FUNCTION public\.pagos_aviso_chat\([^]*?\$\$;/g)])
    .flatMap(([cuerpo]) => [...cuerpo.matchAll(/'(pago_\w+)'/g)].map(([, tipo]) => tipo!)));
  assert.ok(avisos.size > 10, "no se leyeron los avisos");
  for (const message_type of avisos) {
    assert.doesNotMatch(datosDeAlerta({ aviso: message_type }).join(), /pago_/, message_type);
    const mensaje = { message_type, autor_id: VENDEDOR, texto: "el de la base", attachments: [], created_at: "2026-01-15T18:30:00+00:00" };
    assert.notEqual(vistaDelUltimoMensaje(mensaje, VENDEDOR, null), "el de la base", message_type);
  }
});

test("cada motivo por el que la base detiene una cuenta se lee en español", () => {
  const motivos = [...new Set(leer("migrations", ".sql").filter((sql) => sql.includes("suspendida_motivo"))
    .flatMap((sql) => [...sql.matchAll(/suspendida_motivo\s*(?:=\s*|=\s*CASE\b[^;]*?\bELSE\s*)'(\w+)'/g)].map(([, motivo]) => motivo!)))].sort();
  assert.deepEqual(motivos, ["codigos_fallidos", "fuera_de_banda", "pausa_con_alerta", "pausa_general"]);
  const textos = motivos.map(textoDeDetencion);
  for (const texto of textos) assert.doesNotMatch(texto, /_/);
  assert.equal(new Set(textos).size, motivos.length, "dos motivos dicen lo mismo");
  assert.equal(textoDeDetencion("motivo_nuevo"), "motivo_nuevo");
  assert.equal(textoDeDetencion("constructor"), "constructor");
});

test("el motivo de quien se quedó detenido al terminar una pausa sigue siendo cierto después de atender su alerta", () => {
  // La base no lo cambia al atenderla, y para entonces puede haber otra pausa puesta.
  assert.equal(textoDeDetencion("pausa_con_alerta"), "tenía una alerta abierta al terminar una pausa general");
});

test("un tipo desconocido lleva un texto general y su nombre", () => {
  for (const tipo of ["tipo_nuevo", "constructor", "__proto__", ""]) {
    const texto = textoDeAlerta(tipo, null);
    assert.match(texto.titulo, /^Alerta de pagos sin explicación/);
    assert.ok(texto.titulo.includes(tipo), tipo);
    assert.ok(texto.paso && texto.hacer);
  }
});

test("la orden que no pudo vencer no se cuenta como una diferencia con el procesador", () => {
  assert.notEqual(textoDeAlerta("inconsistencia", { motivo: "vencimiento_fallido" }).titulo, textoDeAlerta("inconsistencia", {}).titulo);
});

/** Las funciones de la base que comparan cada día los pagos con el procesador. */
const comparacion = (nombre: string): string =>
  leer("migrations", ".sql").flatMap((sql) => [...sql.matchAll(new RegExp(`FUNCTION public\\.${nombre}\\([^]*?\\$\\$;`, "g"))]).at(-1)?.[0] ?? "";

test("los pagos sin comparar tienen su propio texto, y sus plazos son los de la base", () => {
  const { titulo, paso, hacer } = textoDeAlerta("inconsistencia", { motivo: "sin_comparar", ordenes: "12" });
  for (const otra of [textoDeAlerta("inconsistencia", {}), textoDeAlerta("inconsistencia", { motivo: "vencimiento_fallido" })]) {
    assert.notEqual(titulo, otra.titulo);
    assert.notEqual(hacer, otra.hacer);
  }
  assert.match(paso, /una vez al día/);
  assert.match(comparacion("pagos_por_comparar"), /desde < now\(\) - interval '1 day'/);
  assert.match(paso, /más de dos días sin compararse/);
  assert.match(comparacion("pagos_revisar_latido"), /< now\(\) - interval '2 days'/);
  assert.match(hacer, /si siguen faltando, sale otra al día siguiente/);
  assert.match(comparacion("pagos_revisar_latido"), /atendida_at > now\(\) - interval '24 hours'/);
});

test("si ya no falta ninguno por comparar, la alerta que sigue abierta no dice que faltan", () => {
  // La base le pone el número de ahora: `ordenes` puede bajar a cero sin que nadie la atienda.
  assert.match(comparacion("pagos_revisar_latido"), /UPDATE public\.pagos_alertas a SET detalle = a\.detalle \|\| jsonb_build_object\('ordenes', v_faltan::text\)/);
  const faltan = textoDeAlerta("inconsistencia", { motivo: "sin_comparar", ordenes: "1" });
  const { titulo, paso, hacer } = textoDeAlerta("inconsistencia", { motivo: "sin_comparar", ordenes: "0" });
  assert.match(faltan.titulo, /^Faltan pagos/);
  assert.match(titulo, /^Ya no hay pagos atrasados/);
  assert.match(paso, /pasó más de dos días sin compararse/);
  assert.doesNotMatch([titulo, paso, hacer].join(" "), /[Ff]altan|lleva más/);
});

test("la cuenta que ya no da acceso se explica aparte de los pagos sin comparar, y dice si ya volvió", () => {
  const sinAcceso = textoDeAlerta("inconsistencia", { motivo: "cuenta_sin_acceso", ordenes: "2" });
  const yaVolvio = textoDeAlerta("inconsistencia", { motivo: "cuenta_sin_acceso", ordenes: "0" });
  const otras = [{}, { motivo: "sin_comparar", ordenes: "2" }, { motivo: "sin_comparar", ordenes: "0" }].map((d) => textoDeAlerta("inconsistencia", d));
  assert.equal(new Set([sinAcceso, yaVolvio, ...otras].map(({ titulo }) => titulo)).size, 5);
  assert.match(sinAcceso.hacer, /«Vendedores del piloto»/);
  // Sin cuenta que enseñar, la base la cuelga de una orden; y sale otra si quedan más compras.
  assert.match(sinAcceso.hacer, /Si solo trae una orden, el vendedor ya no tiene cuenta en VICINO/);
  assert.match(sinAcceso.hacer, /solo sale otra si quedan más compras sin comparar/);
  assert.match(comparacion("pagos_revisar_latido"), /v_cuenta\.cuantas > v_ultima\.ordenes/);
  assert.match(yaVolvio.titulo, /ya volvió a dar acceso/);
  assert.deepEqual(datosDeAlerta({ motivo: "cuenta_sin_acceso", ordenes: "2" }), ["Motivo: la cuenta ya no da acceso", "Pagos sin comparar: 2"]);
});

test("cada diferencia que encuentra la comparación se lee en español", () => {
  const cuerpos = comparacion("pagos_anotar_comparacion") + comparacion("pagos_revisar_latido");
  const motivos = [...cuerpos.matchAll(/(?:\bTHEN|'motivo',)\s*'(\w+)'/g)].map(([, motivo]) => motivo!).sort();
  assert.deepEqual(motivos, ["cuenta_sin_acceso", "otra_disputa", "otro_cobrado", "otro_devuelto", "sigue_apartado", "sin_comparar"]);
  const textos = motivos.map((motivo) => datosDeAlerta({ motivo }).join());
  for (const [i, texto] of textos.entries()) assert.doesNotMatch(texto, /_/, motivos[i]);
  assert.equal(new Set(textos).size, motivos.length, "dos motivos dicen lo mismo");
});

test("que hacer nombra cada lugar y cada estado en que puede estar la orden", () => {
  const { hacer: cobro } = textoDeAlerta("captura_fallida", {});
  // Con un reclamo abierto, la orden sale de «Cobros fallidos» y la alerta sigue abierta.
  for (const lugar of ["Cobros fallidos", "Reclamos abiertos", "Disputas sin reclamo"]) assert.ok(cobro.includes(`«${lugar}»`), lugar);
  for (const estado of ["cobrada", "cancelada"] as const) assert.ok(cobro.includes(`«${etiquetaDeEstado(estado)}»`), estado);
  // La que no se pago vence; la apartada que no se entrego se cancela.
  const { hacer: vencida } = textoDeAlerta("inconsistencia", { motivo: "vencimiento_fallido" });
  for (const estado of ["expirada", "cancelada"] as const) assert.ok(vencida.includes(`«${etiquetaDeEstado(estado)}»`), estado);
  assert.match(textoDeAlerta("reembolso_fallido", {}).hacer, /Si no está en ninguna de las dos, pide ayuda/);
});

test("los datos del detalle se leen en español, y lo que no se conoce no sale", () => {
  const casos: Array<[unknown, string[]]> = [
    [{ evento: "pago_capturado" }, ["Cómo se supo: por un aviso de cobro"]],
    [{ operacion_id: NUMERO, codigo: "card_declined" }, ["Motivo del rechazo: card_declined", `Número del movimiento: ${NUMERO}`]],
    [{ evento: "reserva_autorizada" }, ["Cómo se supo: por un aviso de monto apartado"]],
    [{ evento: "reembolso_fallido" }, ["Cómo se supo: el banco rechazó la devolución después de pedirla"]],
    [{ evento: "reserva_fallida" }, ["Cómo se supo: por un aviso de pago fallido"]],
    [{ codigo: "estado_no_permite" }, ["Motivo del rechazo: el pago ya no admitía ese movimiento"]],
    [{ codigo: "sin_pago_externo" }, ["Motivo del rechazo: la orden no tiene un pago en el procesador"]],
    [{ codigo: "rechazo_proveedor" }, ["Motivo del rechazo: el procesador no dijo por qué"]],
    [{ operacion_id: NUMERO, tipo: "reembolsar" }, ["Movimiento: devolver el dinero", `Número del movimiento: ${NUMERO}`]],
    [{ operacion: "anular", estado_pago: "requiere_captura" }, ["Movimiento: liberar el monto", "En el procesador, el pago estaba: apartado, sin cobrar"]],
    [{ estado: "perdido" }, ["Cuando salió esta alerta: el banco le dio la razón al comprador"]],
    [{ motivo: "codigos_fallidos" }, ["Motivo: demasiados códigos de entrega incorrectos"]],
    [{ motivo: "otro_devuelto", estado_pago: "capturado", capturado: 15_000, reembolsado: 0 },
      ["En el procesador, el pago estaba: cobrado", "Motivo: el monto devuelto es distinto"]],
    [{ motivo: "sin_comparar", ordenes: "12" }, ["Motivo: más de dos días sin compararse", "Pagos sin comparar: 12"]],
    [{ evento_id: NUMERO }, [`Número del aviso: ${NUMERO}`]],
    [{ ultimo_at: "2026-01-15T18:30:00+00:00" }, ["Última señal: 15/01/26, 12:30 p.m."]],
    [{ ultimo_at: null }, ["Última señal: nunca"]],
    [{ aviso: "pago_vencido", sqlstate: "57014" }, ["Aviso que faltó: se acabó el plazo de entrega", "Código técnico: 57014"]],
    // Un valor nuevo sale tal cual si es un codigo; un texto suelto, no: podria traer datos de alguien.
    [{ aviso: "pago_nuevo", codigo: "Ana Ruiz, ana@correo.invalid" }, ["Aviso que faltó: pago_nuevo"]],
    [{ estado: "constructor", ultimo_at: "ayer", telefono: "2220000000", codigo: 7 }, ["Cuando salió esta alerta: constructor"]],
    [{}, []], [null, []], ["texto", []], [[1], []],
  ];
  for (const [detalle, esperado] of casos) {
    // Intl separa «p.m.» con espacios especiales, y cambian entre versiones.
    assert.deepEqual(datosDeAlerta(detalle).map((dato) => dato.replace(/[\u00a0\u202f]/g, " ").replace("p. m.", "p.m.")), esperado);
  }
});

const alerta = (n: number, cambios: Fila = {}): Fila => ({
  id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`, tipo: "contracargo", orden_id: ORDEN, cuenta_id: null, detalle: { estado: "abierto" },
  creada_at: "2026-01-15T18:30:00+00:00", ...cambios,
});

/** La pagina real, con esto en la base: lo que se lee y el arbol, donde se ve que formularios ofrece. */
async function abrirPanel(tablas: OpcionesSupabaseFalso["tablas"], errores?: OpcionesSupabaseFalso["errores"]) {
  const cuenta = {
    id: CUENTA, user_id: VENDEDOR, habilitado_piloto: true, estado: "suspendida", puede_cobrar: false, suspendida_motivo: "codigos_fallidos",
    cuenta_externa_id: null, ventas_protegidas_ok: 0, vinculaciones: 1, actualizada_at: "2026-01-15T18:30:00+00:00",
  };
  const { cliente } = crearSupabaseFalso({ usuario: null, tablas: { pagos_cuentas_vendedor: [cuenta], ...tablas }, errores });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactNode> }>("app/admin/pagos/page.tsx", {
    stubs: { "@/lib/auth/require-admin-page": { requireAdminPage: async () => {} }, "@/lib/supabase/admin": { createAdminClient: () => cliente } },
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/chat/attachments", "@/lib/pagos/acciones", "@/lib/pagos/alertas", "@/lib/pagos/montos", "@/lib/pagos/tipos"],
    },
  });
  const arbol = await Pagina();
  return { arbol, html: renderToStaticMarkup(arbol) };
}

const pintar = async (alertas: Fila[]): Promise<string> => (await abrirPanel({ pagos_alertas: alertas })).html;

test("la pagina explica cada alerta y ensena sus datos, no su nombre interno", async () => {
  const html = await pintar([alerta(1), alerta(2, { tipo: "vendedor_suspendido", orden_id: null, cuenta_id: CUENTA, detalle: { motivo: "codigos_fallidos" } }), alerta(3, { tipo: "tipo_nuevo" })]);
  const alertas = html.slice(html.indexOf("Alertas abiertas"), html.indexOf("Reclamos abiertos</h2>"));
  for (const tipo of ["contracargo", "vendedor_suspendido"]) {
    const { titulo, paso, hacer } = textoDeAlerta(tipo, {});
    for (const texto of [titulo, paso, hacer]) assert.ok(alertas.includes(texto), texto);
  }
  assert.match(alertas, /Cuando salió esta alerta: el banco todavía no decidía/);
  assert.match(alertas, /Motivo: demasiados códigos de entrega incorrectos/);
  assert.match(alertas, new RegExp(`Orden ${ORDEN}`));
  assert.doesNotMatch(alertas, /vendedor_suspendido|codigos_fallidos/);
  assert.match(alertas, /tipo_nuevo/, "el desconocido lleva su nombre");
  // La alerta de una cuenta manda a buscarla en su seccion: ahi tiene que estar el mismo numero.
  assert.match(alertas, new RegExp(`Cuenta ${CUENTA}`));
  const vendedores = html.slice(html.indexOf("Vendedores del piloto</h2>"));
  assert.match(vendedores, new RegExp(`Cuenta ${CUENTA}`));
  assert.match(vendedores, /motivo: demasiados códigos de entrega incorrectos/);
  assert.doesNotMatch(vendedores, /codigos_fallidos/);
});

test("la alerta de los pagos sin comparar no es de una orden: la pagina la explica y dice cuantos son", async () => {
  for (const ordenes of ["12", "0"]) {
    const detalle = { motivo: "sin_comparar", ordenes };
    const html = await pintar([alerta(1, { tipo: "inconsistencia", orden_id: null, detalle })]);
    const alertas = html.slice(html.indexOf("Alertas abiertas"), html.indexOf("Reclamos abiertos</h2>"));
    const { titulo, paso, hacer } = textoDeAlerta("inconsistencia", detalle);
    for (const texto of [titulo, paso, hacer, `Pagos sin comparar: ${ordenes}`]) assert.ok(alertas.includes(texto), texto);
    assert.doesNotMatch(alertas, /sin_comparar|inconsistencia|Orden /);
  }
});

test("la alerta de una cuenta sin acceso dice de que tienda es y cuantas compras son", async () => {
  const detalle = { motivo: "cuenta_sin_acceso", ordenes: "2" };
  const html = await pintar([alerta(1, { tipo: "inconsistencia", orden_id: null, cuenta_id: CUENTA, detalle })]);
  const alertas = html.slice(html.indexOf("Alertas abiertas"), html.indexOf("Reclamos abiertos</h2>"));
  const { titulo, paso, hacer } = textoDeAlerta("inconsistencia", detalle);
  for (const texto of [titulo, paso, hacer, "Pagos sin comparar: 2", `Cuenta ${CUENTA}`]) assert.ok(alertas.includes(texto), texto);
  assert.doesNotMatch(alertas, /cuenta_sin_acceso|inconsistencia/);
  assert.match(html.slice(html.indexOf("Vendedores del piloto</h2>")), new RegExp(`Cuenta ${CUENTA}`));
});

/** Una orden en revision y, si hay, la disputa que abrio un banco. Sin pedir solo las abiertas, la base tambien da las cerradas. */
function enRevision(disputa: { estado: string; fecha_limite: string | null } | null, orden: Fila = {}, reclamos: Fila[] = []) {
  const fila: Fila = {
    id: ORDEN, sale_confirmation_id: null, chat_id: null, buyer_id: null, seller_id: VENDEDOR, estado: "en_disputa", clase_plazo: "general",
    monto_autorizado: 10_000, monto_capturado: 10_000, monto_reembolsado: 0, intentos_pago_fallidos: 0, creada_at: "2026-01-15T18:30:00+00:00",
    autorizada_at: null, cobrada_at: null, entregar_antes_de: null, reclamo_hasta: null, ...orden,
  };
  const conEstado = (url: URL, estado: unknown) => [null, `eq.${String(estado)}`].includes(url.searchParams.get("estado"));
  return {
    ordenes_pago: (url: URL) => (conEstado(url, fila.estado) ? [fila] : []),
    pagos_contracargos: (url: URL) => (disputa && conEstado(url, disputa.estado) ? [{ orden_id: ORDEN, fecha_limite: disputa.fecha_limite }] : []),
    ordenes_reclamos: reclamos,
  };
}

const LIMITE = "2026-01-20T05:59:00+00:00";
const reclamo: Fila = {
  id: RECLAMO, orden_id: ORDEN, motivo: "no_recibido", descripcion: null, evidencia: [], codigo_en_chat: false, respuesta: null,
  responder_hasta: "2026-01-16T18:30:00+00:00", abierto_at: "2026-01-15T18:30:00+00:00",
};
const LAS_MANDA_EL_VENDEDOR = /Las pruebas de la entrega las manda el vendedor desde su panel de Stripe, no VICINO/;

test("mientras un banco revisa el cobro, dice quien manda las pruebas y hasta cuando, sin el formulario que la base rechaza", async () => {
  const { arbol, html } = await abrirPanel({ ...enRevision({ estado: "abierto", fecha_limite: LIMITE }), pagos_alertas: [alerta(1)] });
  const disputas = html.slice(html.indexOf("Disputas sin reclamo</h2>"), html.indexOf("Cobros fallidos</h2>"));
  assert.deepEqual(buscarPorProp(arbol, "ordenId", ORDEN), []);
  assert.match(disputas, LAS_MANDA_EL_VENDEDOR);
  assert.match(disputas, /Fecha límite para mandarlas:<\/strong> 19\/01\/26/);
  assert.doesNotMatch(disputas, /por fuera de VICINO/);
  const alertas = html.slice(0, html.indexOf("Reclamos abiertos</h2>"));
  assert.match(alertas, LAS_MANDA_EL_VENDEDOR);
  assert.match(alertas, /Fecha límite: 19\/01\/26/);
  const sinFecha = await abrirPanel(enRevision({ estado: "abierto", fecha_limite: null }));
  assert.match(sinFecha.html, /Fecha límite para mandarlas:<\/strong> sale en el panel de Stripe del vendedor/);
});

test("si no la revisa un banco, o el banco ya decidio, la orden en revision se resuelve aqui", async () => {
  for (const disputa of [null, { estado: "ganado", fecha_limite: LIMITE }, { estado: "perdido", fecha_limite: LIMITE }]) {
    const { arbol, html } = await abrirPanel({ ...enRevision(disputa), pagos_alertas: [alerta(1)] });
    assert.equal(buscarPorProp(arbol, "ordenId", ORDEN).length, 1, disputa?.estado);
    assert.match(html, /el pago se movió por fuera de VICINO o tiene un reembolso sin terminar/);
    assert.doesNotMatch(html, /Fecha límite/, disputa?.estado);
  }
});

test("un reclamo abierto tambien espera al banco; si la orden ya salio de la revision, se puede cerrar", async () => {
  const disputa = { estado: "abierto", fecha_limite: LIMITE };
  const espera = await abrirPanel(enRevision(disputa, {}, [reclamo]));
  assert.deepEqual(buscarPorProp(espera.arbol, "reclamoId", RECLAMO), []);
  assert.match(espera.html, /Podrás resolver el reclamo cuando el banco decida\./);
  for (const tablas of [enRevision(null, {}, [reclamo]), enRevision(disputa, { estado: "reembolsada" }, [reclamo])]) {
    assert.equal(buscarPorProp((await abrirPanel(tablas)).arbol, "reclamoId", RECLAMO).length, 1);
  }
});

test("si no se pudo leer que pagos revisa un banco, lo dice y deja resolver: la base vuelve a comprobarlo", async () => {
  const caida = { pagos_contracargos: { status: 500, body: { code: "57014", message: "sintetico" } } };
  // Con el reclamo abierto no queda ninguna «Disputa sin reclamo»: el aviso no puede depender de esa seccion.
  for (const [prop, id, reclamos] of [["ordenId", ORDEN, []], ["reclamoId", RECLAMO, [reclamo]]] as const) {
    const { arbol, html } = await abrirPanel(enRevision(null, {}, [...reclamos]), caida);
    assert.equal(html.match(/No se pudo leer qué pagos revisa un banco\. Recarga la página\./g)?.length, 1, prop);
    assert.equal(buscarPorProp(arbol, prop, id).length, 1, prop);
  }
});

test("con dos disputas de un banco en la misma orden, la fecha limite es la mas proxima", async () => {
  // Como la base: solo en orden ascendente sale primero la mas proxima, y la que no tiene fecha va al final.
  const pagos_contracargos = (url: URL): Fila[] => {
    const lejana = "2026-01-27T18:00:00+00:00";
    const fechas = url.searchParams.get("order") === "fecha_limite.asc" ? [LIMITE, lejana, null] : [lejana, LIMITE, null];
    return fechas.map((fecha_limite) => ({ orden_id: ORDEN, fecha_limite }));
  };
  const { html } = await abrirPanel({ ...enRevision(null), pagos_contracargos, pagos_alertas: [alerta(1)] });
  assert.match(html, /<li>Fecha límite: 19\/01\/26/);
  assert.match(html, /Fecha límite para mandarlas:<\/strong> 19\/01\/26/);
});

test("con mas alertas que el tope, la pagina lo dice; con las justas, no", async () => {
  const muchas = Array.from({ length: 130 }, (_, n) => alerta(n));
  assert.match(await pintar(muchas), /Hay 130 alertas abiertas\. Aquí ves las 100 más antiguas/);
  assert.doesNotMatch(await pintar(muchas.slice(0, 100)), /más antiguas/);
});
