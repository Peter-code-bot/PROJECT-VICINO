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
import { WEB, cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";
import { etiquetaDeEstado } from "./acciones";
import { TEXTOS_DE_ALERTA, datosDeAlerta, textoDeAlerta } from "./alertas";

const SUPABASE = path.join(WEB, "..", "..", "supabase");
const ORDEN = "00000000-0000-4000-8000-000000000001";
const CUENTA = "00000000-0000-4000-8000-000000000002";
const NUMERO = "00000000-0000-4000-8000-000000000003";
const VENDEDOR = "00000000-0000-4000-8000-000000000004";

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
    [{ evento: "reserva_fallida" }, ["Cómo se supo: por un aviso de pago fallido"]],
    [{ codigo: "estado_no_permite" }, ["Motivo del rechazo: el pago ya no admitía ese movimiento"]],
    [{ codigo: "sin_pago_externo" }, ["Motivo del rechazo: la orden no tiene un pago en el procesador"]],
    [{ codigo: "rechazo_proveedor" }, ["Motivo del rechazo: el procesador no dijo por qué"]],
    [{ operacion_id: NUMERO, tipo: "reembolsar" }, ["Movimiento: devolver el dinero", `Número del movimiento: ${NUMERO}`]],
    [{ operacion: "anular", estado_pago: "requiere_captura" }, ["Movimiento: liberar el monto", "En el procesador, el pago estaba: apartado, sin cobrar"]],
    [{ estado: "perdido" }, ["Cuando salió esta alerta: el banco le dio la razón al comprador"]],
    [{ motivo: "codigos_fallidos" }, ["Motivo: demasiados códigos de entrega incorrectos"]],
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

/** La pagina real, con estas alertas abiertas en la base. */
async function pintar(alertas: Fila[]): Promise<string> {
  const cuenta = {
    id: CUENTA, user_id: VENDEDOR, habilitado_piloto: true, estado: "suspendida", puede_cobrar: false, suspendida_motivo: "codigos_fallidos",
    cuenta_externa_id: null, ventas_protegidas_ok: 0, vinculaciones: 1, actualizada_at: "2026-01-15T18:30:00+00:00",
  };
  const { cliente } = crearSupabaseFalso({ usuario: null, tablas: { pagos_alertas: alertas, pagos_cuentas_vendedor: [cuenta] } });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactNode> }>("app/admin/pagos/page.tsx", {
    stubs: { "@/lib/auth/require-admin-page": { requireAdminPage: async () => {} }, "@/lib/supabase/admin": { createAdminClient: () => cliente } },
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/chat/attachments", "@/lib/pagos/acciones", "@/lib/pagos/alertas", "@/lib/pagos/montos", "@/lib/pagos/tipos"],
    },
  });
  return renderToStaticMarkup(await Pagina());
}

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
  assert.match(html.slice(html.indexOf("Vendedores del piloto</h2>")), new RegExp(`Cuenta ${CUENTA}`));
});

test("con mas alertas que el tope, la pagina lo dice; con las justas, no", async () => {
  const muchas = Array.from({ length: 130 }, (_, n) => alerta(n));
  assert.match(await pintar(muchas), /Hay 130 alertas abiertas\. Aquí ves las 100 más antiguas/);
  assert.doesNotMatch(await pintar(muchas.slice(0, 100)), /más antiguas/);
});
