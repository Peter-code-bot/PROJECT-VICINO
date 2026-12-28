// Qué dice cada aviso del teléfono, con una base falsa. Corre con `deno test` y con
// `pnpm exec tsx --test supabase/functions/send-push/textos.test.ts`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { cortarTexto } from "../../../apps/web/lib/cortar-texto.ts";
import { publicProfileName } from "../../../packages/shared/src/utils/profile-name.ts";
import { cuandoEs, nombrePublico, recortar, textoDelAviso } from "./textos.ts";

type Fila = Record<string, unknown>;

const ANA = { nombre: "Ana Pérez", es_vendedor: false, seller_type: "casual", nombre_negocio: null };
const TIENDA = { nombre: "Marta Prueba", es_vendedor: true, seller_type: "business", nombre_negocio: " Zafiro " };

/** Una base con esas filas por tabla e id. Lo que no está no existe. */
function base(filas: Record<string, Record<string, Fila>>) {
  const pedidas: string[] = [];
  return {
    pedidas,
    from(tabla: string) {
      let columnas = "";
      let id = "";
      const consulta = {
        select: (c: string) => { columnas = c; return consulta; },
        eq: (_: string, valor: string) => { id = valor; return consulta; },
        abortSignal: () => consulta,
        maybeSingle: async () => {
          pedidas.push(`${tabla}/${id}: ${columnas}`);
          return { data: filas[tabla]?.[id] ?? null, error: null };
        },
      };
      return consulta;
    },
  };
}

const FILAS = {
  profiles: { ana: ANA, marta: TIENDA },
  products_services: { corte: { titulo: "Corte de cabello" }, mesa: { titulo: "Mesa de madera" } },
};
const CITA = { id: "a1", buyer_id: "ana", seller_id: "marta", product_id: "corte", appointment_date: "2026-12-26", appointment_start: "16:00:00" };
const VENTA = { id: "s1", buyer_id: "ana", seller_id: "marta", initiated_by: "ana", product_id: "mesa", terms_snapshot: { title: "Mesa de madera" } };

test("un mensaje lleva el nombre de quien lo escribe y lo que escribió", async () => {
  const db = base(FILAS);
  assert.deepEqual(await textoDelAviso(db, "messages", { autor_id: "ana", texto: "¿Sigue disponible?" }), {
    titulo: "Ana Pérez",
    cuerpo: "¿Sigue disponible?",
  });
  assert.deepEqual(db.pedidas, ["profiles/ana: nombre, es_vendedor, seller_type, nombre_negocio"]);
  // Una foto sola no trae texto.
  assert.equal((await textoDelAviso(db, "messages", { autor_id: "ana", texto: "" })).cuerpo, "Tienes un nuevo mensaje");
});

test("una solicitud de compra dice quién en el título y qué en el cuerpo, sin otro nombre", async () => {
  const solicitud = (autor_id: string, texto: string) =>
    textoDelAviso(base(FILAS), "messages", { autor_id, message_type: "purchase_intent", texto });
  assert.deepEqual(await solicitud("ana", "🛒 Ana Pérez quiere comprar: Mesa de madera por $1,500 MXN"), {
    titulo: "Ana Pérez",
    cuerpo: "🛒 Quiere comprar: Mesa de madera por $1,500 MXN",
  });
  assert.deepEqual(await solicitud("marta", "🛒 Marta\nPrueba quiere comprar: Lo que quiere comprar: todo (Cotización)"), {
    titulo: "Zafiro",
    cuerpo: "🛒 Quiere comprar: Lo que quiere comprar: todo (Cotización)",
  });
  assert.equal((await solicitud("ana", "Una solicitud nueva")).cuerpo, "Una solicitud nueva", "otro texto sale tal cual");
  // Lo que escribe una persona no se toca.
  const suyo = "🛒 Mi hermana quiere comprar: dos";
  assert.equal((await textoDelAviso(base(FILAS), "messages", { autor_id: "ana", message_type: "user_text", texto: suyo })).cuerpo, suyo);
});

test("una cita nueva dice qué, quién y cuándo", async () => {
  assert.deepEqual(await textoDelAviso(base(FILAS), "appointments", CITA), {
    titulo: "Nueva cita: Corte de cabello",
    cuerpo: "Ana Pérez · sáb 26 dic, 4:00 p. m.",
  });
});

test("una venta por confirmar dice quién la pide y de qué", async () => {
  const db = base(FILAS);
  assert.deepEqual(await textoDelAviso(db, "sale_confirmations", VENTA), {
    titulo: "Confirma una venta",
    cuerpo: "Ana Pérez · Mesa de madera",
  });
  assert.equal(db.pedidas.length, 1, "el título acordado ya viene en la venta");
  assert.equal(
    (await textoDelAviso(base(FILAS), "sale_confirmations", { ...VENTA, initiated_by: "marta" })).cuerpo,
    "Zafiro · Mesa de madera",
  );
  // Sin lo acordado, el título de la publicación.
  for (const terms_snapshot of [null, {}, { title: "  " }, { title: 7 }]) {
    assert.equal((await textoDelAviso(base(FILAS), "sale_confirmations", { ...VENTA, terms_snapshot })).cuerpo, "Ana Pérez · Mesa de madera");
  }
});

test("un aviso de la campana dice lo mismo que la campana", async () => {
  const db = base(FILAS);
  assert.deepEqual(await textoDelAviso(db, "notifications", { titulo: "Cita mañana", mensaje: "Recordatorio" }), {
    titulo: "Cita mañana",
    cuerpo: "Recordatorio",
  });
  assert.deepEqual(db.pedidas, []);
});

test("lo que llega de otra red dice por dónde, y nunca quién ni qué", async () => {
  const db = base(FILAS);
  // La base no los manda; si algún día la fila los trae, tampoco van a la pantalla de bloqueo.
  const cliente = { wa_id: "5215512345678", nombre_perfil: "Clara", usuario_perfil: "clara.mx", ultimo_mensaje_texto: "¿Tienen pan?" };
  for (const [tabla, plataforma, red] of [
    ["conversaciones_whatsapp", null, "WhatsApp"],
    ["conversaciones_meta", "instagram", "Instagram"],
    ["conversaciones_meta", "messenger", "Messenger"],
  ] as const) {
    assert.deepEqual(await textoDelAviso(db, tabla, { id: "c1", negocio_id: "marta", plataforma, ...cliente }), {
      titulo: `Te escribieron por ${red}`,
      cuerpo: "Toca para leer y contestar.",
    });
  }
  assert.deepEqual(db.pedidas, []);
});

const GENERALES: Array<[string, Fila, { titulo: string; cuerpo: string }]> = [
  ["messages", { autor_id: "ana", texto: "hola" }, { titulo: "Nuevo mensaje en Vicino", cuerpo: "hola" }],
  ["appointments", CITA, { titulo: "¡Nueva solicitud de cita!", cuerpo: "Alguien ha solicitado reservar un servicio contigo." }],
  ["sale_confirmations", VENTA, { titulo: "Confirma una venta", cuerpo: "Un usuario quiere confirmar la venta de un producto." }],
];

/** Una base que a todo contesta lo mismo. */
const rota = (respuesta: () => unknown) => ({
  from: () => {
    const consulta: Fila = {};
    for (const paso of ["select", "eq", "abortSignal"]) consulta[paso] = () => consulta;
    consulta.maybeSingle = respuesta;
    return consulta;
  },
});

test("lo que no se pudo leer queda anotado con su tabla y el motivo, sin datos de nadie", async (t) => {
  const registro = t.mock.method(console, "warn", () => {});
  // Sin respuesta, supabase-js contesta un error con el codigo vacio.
  for (const [code, motivo] of [["57014", "57014"], ["", "sin respuesta"]]) {
    await textoDelAviso(rota(async () => ({ data: null, error: { code, message: "de Ana Pérez" } })), "messages", { autor_id: "ana", texto: "hola" });
    assert.deepEqual(registro.mock.calls.at(-1)?.arguments, ["send-push: el aviso sale sin un dato", "profiles", motivo]);
  }
});

test("si un dato no se puede leer, el aviso sale con el texto general", async (t) => {
  t.mock.method(console, "warn", () => {});
  const bases: Array<[string, { from: (tabla: string) => unknown }]> = [
    ["no existe", base({})],
    ["contesta un error", rota(async () => ({ data: null, error: { code: "57014" } }))],
    ["no contesta", rota(async () => { throw new TypeError("sin red"); })],
    ["revienta al armar la consulta", { from: () => { throw new TypeError("sin cliente"); } }],
    ["sin nombre", base({ profiles: { ana: { ...ANA, nombre: "  " } } })],
    ["con un correo de nombre", base({ profiles: { ana: { ...ANA, nombre: "ana@correo.mx" } } })],
  ];
  for (const [caso, db] of bases) {
    for (const [tabla, fila, esperado] of GENERALES) {
      assert.deepEqual(await textoDelAviso(db, tabla, fila), esperado, `${tabla}: ${caso}`);
    }
  }
});

test("lo que falta en un renglón no borra lo que se sabe en el otro", async () => {
  const sinAna = base({ products_services: FILAS.products_services });
  assert.deepEqual(await textoDelAviso(sinAna, "appointments", CITA), {
    titulo: "Nueva cita: Corte de cabello",
    cuerpo: "Alguien ha solicitado reservar un servicio contigo.",
  });
  const sinServicio = base({ profiles: FILAS.profiles });
  assert.deepEqual(await textoDelAviso(sinServicio, "appointments", CITA), {
    titulo: "¡Nueva solicitud de cita!",
    cuerpo: "Ana Pérez · sáb 26 dic, 4:00 p. m.",
  });
});

test("el nombre es el mismo que enseña la app; con tienda, el del negocio", () => {
  const perfiles = [
    ANA,
    TIENDA,
    { ...TIENDA, es_vendedor: false },
    { ...TIENDA, es_vendedor: null },
    { ...TIENDA, seller_type: "casual" },
    { ...TIENDA, seller_type: null },
    { ...TIENDA, nombre_negocio: null },
    { ...TIENDA, nombre_negocio: " \t\n\u00a0\ufeff" },
    { ...ANA, nombre: "  Ana  " },
    { ...ANA, nombre: "" },
    { ...ANA, nombre: null },
    null,
  ];
  for (const perfil of perfiles) assert.equal(nombrePublico(perfil), publicProfileName(perfil, ""), JSON.stringify(perfil));
  assert.equal(nombrePublico(TIENDA), "Zafiro");
  assert.equal(nombrePublico({ ...ANA, nombre: "Ana\n  María\tPérez" }), "Ana María Pérez", "en un renglón");
});

test("un correo nunca sale como nombre", () => {
  for (const nombre of ["ana@correo.mx", "Ana ana.perez@correo.com.mx", "  ANA@CORREO.MX "]) {
    assert.equal(nombrePublico({ ...ANA, nombre }), "", nombre);
    assert.equal(nombrePublico({ ...TIENDA, nombre_negocio: nombre }), "", `tienda: ${nombre}`);
  }
  assert.equal(nombrePublico({ ...ANA, nombre: "Tacos @ Centro" }), "Tacos @ Centro");
});

test("un nombre que se lee como el de la app no sale: ese aviso lleva el texto general", async () => {
  for (const nombre of ["VICINO", "Equipo Vicino", "V.I.C.I.N.O", "vícino ✅", "ＶＩＣＩＮＯ soporte"]) {
    assert.equal(nombrePublico({ ...ANA, nombre }), "", nombre);
    assert.equal(nombrePublico({ ...TIENDA, nombre_negocio: nombre }), "", `tienda: ${nombre}`);
    const db = base({ profiles: { ana: { ...ANA, nombre } } });
    assert.equal((await textoDelAviso(db, "messages", { autor_id: "ana", texto: "hola" })).titulo, "Nuevo mensaje en Vicino");
  }
  for (const nombre of ["Vicente Nolasco", "Servicio No. 1", "Vecino"]) assert.equal(nombrePublico({ ...ANA, nombre }), nombre);
});

test("la fecha y la hora de la cita, que ya vienen en Puebla, se escriben tal cual", () => {
  const casos: Array<[unknown, unknown, string]> = [
    ["2026-12-26", "16:00:00", "sáb 26 dic, 4:00 p. m."],
    ["2026-12-25", "09:05", "vie 25 dic, 9:05 a. m."],
    ["2026-12-31", "23:30:00", "jue 31 dic, 11:30 p. m."],
    ["2027-01-01", "00:30:00", "vie 1 ene, 12:30 a. m."],
    ["2027-02-03", "12:00:00", "mié 3 feb, 12:00 p. m."],
    ["2028-02-29", "11:59:59.5", "mar 29 feb, 11:59 a. m."],
    ["2026-02-31", "16:00:00", ""],
    ["2026-13-01", "16:00:00", ""],
    ["infinity", "16:00:00", ""],
    ["2026-12-26", "24:00:00", ""],
    ["2026-12-26", "16:75:00", ""],
    ["2026-12-26", null, ""],
    [undefined, "16:00:00", ""],
  ];
  for (const [fecha, hora, esperado] of casos) assert.equal(cuandoEs(fecha, hora), esperado, `${fecha} ${hora}`);
});

test("los doce meses y los siete días, contra el calendario de verdad", () => {
  const partes = new Intl.DateTimeFormat("es-MX", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
  for (let i = 0; i < 366; i += 5) {
    const dia = new Date(Date.UTC(2027, 0, 1 + i));
    const p = Object.fromEntries(partes.formatToParts(dia).map(({ type, value }) => [type, value.replace(".", "")]));
    assert.equal(cuandoEs(dia.toISOString().slice(0, 10), "10:00:00"), `${p.weekday} ${p.day} ${p.month}, 10:00 a. m.`);
  }
});

test("título y cuerpo caben en la pantalla de bloqueo, sin partir un carácter", async () => {
  assert.equal(recortar("Mesa de madera", 14), "Mesa de madera", "justo cabe");
  assert.equal(recortar("Mesa de madera", 13), "Mesa de made…");
  assert.equal(recortar("Mesa de madera", 9), "Mesa de…", "sin espacio antes de los puntos");

  const familia = "👨‍👩‍👧";
  for (const [texto, tope] of [["Hola " + familia.repeat(9), 30], ["🇲🇽".repeat(20), 11], ["e\u0301".repeat(30), 8], ["a".repeat(60), 50]] as const) {
    const corto = recortar(texto, tope);
    assert.ok(corto.length <= tope, `${corto.length} <= ${tope}`);
    // El corte es el mismo que hace la app (apps/web/lib/cortar-texto.ts), con los puntos.
    assert.equal(corto, `${cortarTexto(texto, tope - 1)}…`);
  }

  const largo = { profiles: { ana: { ...ANA, nombre: "Ana ".repeat(25).trim() } }, products_services: { corte: { titulo: "Corte ".repeat(20).trim() } } };
  const cita = await textoDelAviso(base(largo), "appointments", CITA);
  assert.ok(cita.titulo.length <= 50 && cita.titulo.startsWith("Nueva cita: Corte") && cita.titulo.endsWith("…"), cita.titulo);
  assert.match(cita.cuerpo, /^(Ana )+Ana… · sáb 26 dic, 4:00 p\. m\.$/, "un nombre largo no se come la fecha");
  const mensaje = await textoDelAviso(base(largo), "messages", { autor_id: "ana", texto: "¿Sigue disponible? ".repeat(200) });
  assert.ok(mensaje.titulo.length <= 50 && mensaje.titulo.endsWith("…"), mensaje.titulo);
  assert.ok(mensaje.cuerpo.length <= 178 && mensaje.cuerpo.endsWith("…"), mensaje.cuerpo);
});

test("el recordatorio más largo cabe con todo y su hora", async () => {
  const titulo = "x".repeat(120); // el tope de una publicación, y el del lugar de un evento
  for (const mensaje of [
    `Recordatorio: "${titulo}" mañana, miércoles 23, a las 15:30`,
    `Tu cita "${titulo}" es en menos de 1 hora (16:00)`,
    `Mañana, miércoles 23, a las 12:30 p.m. en ${titulo}`,
  ]) {
    assert.equal((await textoDelAviso(base({}), "notifications", { titulo: "Cita mañana", mensaje })).cuerpo, mensaje);
  }
});

test("sin Intl.Segmenter el aviso sale igual, sin medio emoji", () => {
  const original = Object.getOwnPropertyDescriptor(Intl, "Segmenter")!;
  Object.defineProperty(Intl, "Segmenter", { ...original, value: undefined });
  try {
    assert.equal(recortar("abc😀def", 5), "abc…");
    assert.equal(recortar("abc😀def", 6), "abc😀…");
  } finally {
    Object.defineProperty(Intl, "Segmenter", original);
  }
});
