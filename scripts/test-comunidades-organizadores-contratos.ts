import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  asistenciaSchema,
  crearEventoSchema,
  crearInvitacionSchema,
  editarEventoSchema,
  expulsarMiembroSchema,
  fijarPublicacionSchema,
  revocarInvitacionSchema,
  tokenInvitacionSchema,
  verificarOrganizadorSchema,
  vetoSchema,
} from "../packages/shared/src/validators/community-organizadores";
import { acentuar, traducirErrorComunidad } from "../apps/web/lib/comunidades/errores";

const id = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MIN = 60_000;
const DIA = 24 * 60 * MIN;
const INICIO = "2026-12-24T19:30:00.000Z";
const mas = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

const evento = (extra: Record<string, unknown> = {}) => ({
  communityId: id(1),
  titulo: "Posada del barrio",
  inicio: INICIO,
  lugarNombre: "Parque central",
  ...extra,
});

const ok = (r: { success: boolean }) => r.success;

test("bordes del evento", () => {
  // titulo 3 y 120 pasan, 2 y 121 no
  assert.ok(ok(crearEventoSchema.safeParse(evento({ titulo: "abc" }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ titulo: "a".repeat(120) }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ titulo: "ab" }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ titulo: "a".repeat(121) }))));
  // el titulo se recorta antes de medir, como btrim en la base
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ titulo: "  ab  " }))));
  // lugar 3 y 120 pasan, 2 y 121 no
  assert.ok(ok(crearEventoSchema.safeParse(evento({ lugarNombre: "abc" }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ lugarNombre: "a".repeat(120) }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ lugarNombre: "ab" }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ lugarNombre: "a".repeat(121) }))));
  // descripcion 2000 pasa, 2001 no; direccion 200 pasa, 201 no
  assert.ok(ok(crearEventoSchema.safeParse(evento({ descripcion: "a".repeat(2000) }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ descripcion: "a".repeat(2001) }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ lugarDireccion: "a".repeat(200) }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ lugarDireccion: "a".repeat(201) }))));
  // cupo 1 y 100000 pasan, 0 y 100001 no
  assert.ok(ok(crearEventoSchema.safeParse(evento({ cupo: 1 }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ cupo: 100000 }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ cupo: 0 }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ cupo: 100001 }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ cupo: 1.5 }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ cupo: null }))));
  // fin: a 14 dias pasa, a 14 dias y 1 minuto no; igual al inicio o antes no
  assert.ok(ok(crearEventoSchema.safeParse(evento({ fin: mas(INICIO, 14 * DIA) }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ fin: mas(INICIO, 14 * DIA + MIN) }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ fin: mas(INICIO, MIN) }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ fin: INICIO }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ fin: mas(INICIO, -MIN) }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ fin: null }))));
  // coordenadas: las dos o ninguna, y dentro de rango
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ lat: 19.04 }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ lng: -98.2 }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ lat: 19.04, lng: -98.2 }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ lat: null, lng: null }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ lat: 91, lng: -98.2 }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ lat: 19.04, lng: 181 }))));
});

test("las fechas del evento son instantes ISO", () => {
  // Z y desplazamiento explicito pasan; sin zona o basura no
  assert.ok(ok(crearEventoSchema.safeParse(evento({ inicio: "2026-12-24T13:30:00-06:00" }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ inicio: INICIO }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ inicio: "2026-12-24T13:30:00" }))));
  assert.ok(!ok(crearEventoSchema.safeParse(evento({ inicio: "manana" }))));
  // se comparan instantes: 13:30-06:00 es 19:30Z
  assert.ok(
    ok(crearEventoSchema.safeParse(evento({ inicio: "2026-12-24T13:30:00-06:00", fin: "2026-12-24T20:30:00Z" }))),
  );
  assert.ok(
    !ok(crearEventoSchema.safeParse(evento({ inicio: "2026-12-24T13:30:00-06:00", fin: "2026-12-24T19:30:00Z" }))),
  );
  // "en el futuro" y "a lo mas un ano" los decide la base, no el esquema
  assert.ok(ok(crearEventoSchema.safeParse(evento({ inicio: "2001-01-01T00:00:00Z" }))));
  assert.ok(ok(crearEventoSchema.safeParse(evento({ inicio: "2099-01-01T00:00:00Z" }))));
});

test("editarEventoSchema lleva eventId en lugar de communityId", () => {
  const { communityId: _omitido, ...base } = evento();
  assert.ok(ok(editarEventoSchema.safeParse({ ...base, eventId: id(2) })));
  assert.ok(!ok(editarEventoSchema.safeParse(base)));
  assert.ok(!ok(editarEventoSchema.safeParse({ ...base, eventId: id(2), fin: mas(INICIO, 14 * DIA + MIN) })));
  assert.ok(!ok(editarEventoSchema.safeParse({ ...base, eventId: id(2), lat: 19.04 })));
  assert.ok(!ok(crearEventoSchema.safeParse({ ...base, eventId: id(2) })));
});

test("editarEventoSchema admite como estaba el evento al abrirlo, y lo deja tal cual", () => {
  const { communityId: _omitido, ...base } = evento({ eventId: id(2) });
  const abierto = {
    titulo: " Posada ",
    descripcion: "",
    inicia_at: "2026-12-24T19:30:00.123456+00:00",
    termina_at: null,
    lugar_nombre: "Parque central",
    lugar_direccion: null,
    lugar_lat: 19.04,
    lugar_lng: -98.2,
    foto_path: null,
    cupo: null,
  };
  // De la fila se queda solo lo que edita el formulario, sin recortar ni rehacer fechas.
  const fila = { id: id(2), ...abierto, asistentes_count: 4, cancelado_at: null };
  assert.deepEqual(editarEventoSchema.parse({ ...base, abierto: fila }).abierto, abierto);
  assert.equal(editarEventoSchema.parse(base).abierto, undefined);

  const { cupo: _cupo, ...incompleto } = abierto;
  for (const mal of [incompleto, { ...abierto, inicia_at: "ayer" }, { ...abierto, titulo: null }, "x", null]) {
    const r = editarEventoSchema.safeParse({ ...base, abierto: mal });
    assert.equal(r.error?.issues[0]?.message, "Evento inválido", JSON.stringify(mal));
  }
});

test("el evento se normaliza", () => {
  const r = crearEventoSchema.parse(evento({ titulo: "  Posada  ", lugarDireccion: "   ", descripcion: undefined }));
  assert.equal(r.titulo, "Posada");
  assert.equal(r.lugarDireccion, null);
  assert.equal(r.descripcion, "");
});

test("bordes de la invitacion", () => {
  for (const dias of [7, 30, 90, 365]) {
    assert.ok(ok(crearInvitacionSchema.safeParse({ communityId: id(1), dias })));
  }
  for (const dias of [10, 0, 366, "30"]) {
    assert.ok(!ok(crearInvitacionSchema.safeParse({ communityId: id(1), dias })));
  }
  for (const maxUsos of [1, 5000, null]) {
    assert.ok(ok(crearInvitacionSchema.safeParse({ communityId: id(1), maxUsos })));
  }
  for (const maxUsos of [0, 5001, 1.5]) {
    assert.ok(!ok(crearInvitacionSchema.safeParse({ communityId: id(1), maxUsos })));
  }
  assert.deepEqual(crearInvitacionSchema.parse({ communityId: id(1) }), {
    communityId: id(1),
    dias: 30,
    maxUsos: null,
    entraDirecto: true,
  });
  assert.ok(!ok(crearInvitacionSchema.safeParse({ communityId: "no-es-uuid" })));
  assert.ok(ok(revocarInvitacionSchema.safeParse({ inviteId: id(3) })));
  assert.ok(!ok(revocarInvitacionSchema.safeParse({ inviteId: "x" })));
});

test("el token se normaliza", () => {
  const hex = "0123456789abcdef".repeat(4);
  assert.equal(hex.length, 64);
  assert.equal(tokenInvitacionSchema.parse(`  ${hex.toUpperCase()}  `), hex);
  assert.equal(tokenInvitacionSchema.parse(hex), hex);
  assert.ok(!ok(tokenInvitacionSchema.safeParse(hex.slice(0, 63))));
  assert.ok(!ok(tokenInvitacionSchema.safeParse(`${hex}a`)));
  assert.ok(!ok(tokenInvitacionSchema.safeParse(`${hex.slice(0, 63)}g`)));
  assert.ok(!ok(tokenInvitacionSchema.safeParse("")));
  assert.ok(!ok(tokenInvitacionSchema.safeParse(undefined)));
});

test("los demas esquemas piden uuid y booleano", () => {
  assert.ok(ok(asistenciaSchema.safeParse({ eventId: id(1), asistir: false })));
  assert.ok(!ok(asistenciaSchema.safeParse({ eventId: id(1) })));
  assert.ok(ok(fijarPublicacionSchema.safeParse({ postId: id(1), fijar: true })));
  assert.ok(!ok(fijarPublicacionSchema.safeParse({ postId: "x", fijar: true })));
  assert.equal(expulsarMiembroSchema.parse({ communityId: id(1), userId: id(2) }).vetar, true);
  assert.equal(expulsarMiembroSchema.parse({ communityId: id(1), userId: id(2), vetar: false }).vetar, false);
  assert.ok(!ok(expulsarMiembroSchema.safeParse({ communityId: id(1) })));
  assert.ok(ok(vetoSchema.safeParse({ communityId: id(1), userId: id(2) })));
  assert.ok(!ok(vetoSchema.safeParse({ communityId: id(1), userId: "x" })));
  assert.ok(ok(verificarOrganizadorSchema.safeParse({ communityId: id(1), verificar: false })));
  assert.ok(!ok(verificarOrganizadorSchema.safeParse({ communityId: id(1) })));
});

/** Cada mensaje nuevo de la migracion: texto de la base (ASCII) y su copia acentuada. */
const NUEVOS: ReadonlyArray<readonly [string, string]> = [
  [
    "Alguien mas cambio este evento mientras lo editabas.",
    "Alguien más cambió este evento mientras lo editabas.",
  ],
  ["Caducidad invalida: elige 7, 30, 90 o 365 dias.", "Caducidad inválida: elige 7, 30, 90 o 365 días."],
  ["El evento no puede ser dentro de mas de un ano.", "El evento no puede ser dentro de más de un año."],
  [
    "El fin debe ser despues del inicio y a lo mas 14 dias despues.",
    "El fin debe ser después del inicio y a lo más 14 días después.",
  ],
  ["El titulo debe tener entre 3 y 120 caracteres.", "El título debe tener entre 3 y 120 caracteres."],
  ["Esa comunidad no tiene dueno.", "Esa comunidad no tiene dueño."],
  ["Ese evento esta cancelado.", "Ese evento está cancelado."],
  ["Ese evento no esta disponible.", "Ese evento no está disponible."],
  ["Ese evento ya paso.", "Ese evento ya pasó."],
  ["Este enlace no existe o ya no esta disponible.", "Este enlace no existe o ya no está disponible."],
  [
    "Este enlace ya caduco. Pide uno nuevo a quien te lo compartio.",
    "Este enlace ya caducó. Pide uno nuevo a quien te lo compartió.",
  ],
  [
    "Este enlace ya no esta activo. Pide uno nuevo a quien te lo compartio.",
    "Este enlace ya no está activo. Pide uno nuevo a quien te lo compartió.",
  ],
  [
    "Este enlace ya se uso todas las veces permitidas. Pide uno nuevo a quien te lo compartio.",
    "Este enlace ya se usó todas las veces permitidas. Pide uno nuevo a quien te lo compartió.",
  ],
  ["Foto invalida.", "Foto inválida."],
  ["Ese envio ya se publico con otro contenido.", "Ese envío ya se publicó con otro contenido."],
  ["La descripcion no puede pasar de 2000 caracteres.", "La descripción no puede pasar de 2000 caracteres."],
  ["La direccion no puede pasar de 200 caracteres.", "La dirección no puede pasar de 200 caracteres."],
  ["Unete a la comunidad para asistir.", "Únete a la comunidad para asistir."],
  // Con numero (el % de la base): se prueban con dos cifras distintas.
  [
    "Esta comunidad ya creo 10 eventos hoy. Intentalo manana.",
    "Esta comunidad ya creó 10 eventos hoy. Inténtalo mañana.",
  ],
  ["Ya hay 50 eventos proximos en esta comunidad.", "Ya hay 50 eventos próximos en esta comunidad."],
  [
    "Ya se crearon 20 enlaces hoy en esta comunidad. Intentalo manana.",
    "Ya se crearon 20 enlaces hoy en esta comunidad. Inténtalo mañana.",
  ],
  ["Esta comunidad ya creo 3 eventos hoy. Intentalo manana.", "Esta comunidad ya creó 3 eventos hoy. Inténtalo mañana."],
  ["Ya hay 7 eventos proximos en esta comunidad.", "Ya hay 7 eventos próximos en esta comunidad."],
  [
    "Ya se crearon 5 enlaces hoy en esta comunidad. Intentalo manana.",
    "Ya se crearon 5 enlaces hoy en esta comunidad. Inténtalo mañana.",
  ],
];

/** Mensajes de la migracion que se leen bien sin tilde: acentuar() los deja pasar. */
const SIN_ACENTO: readonly string[] = [
  "Faltan datos.",
  "Solo quien administra la comunidad puede hacer esto.",
  "El tope de usos va de 1 a 5000.",
  "Ya hay 5 enlaces activos. Revoca alguno para crear otro.",
  "El evento debe empezar en el futuro.",
  "El lugar debe tener entre 3 y 120 caracteres.",
  "El cupo va de 1 a 100000.",
  "Ya van 5 personas: el cupo no puede ser menor.",
  "Ya no hay lugares para este evento.",
  "Solo se pueden fijar publicaciones, no comentarios.",
  "Ya hay 5 publicaciones fijadas. Quita una para fijar otra.",
  "Solo un admin de VICINO puede verificar comunidades.",
  "No puedes sacar tu propia cuenta.",
  "Un moderador solo puede sacar a miembros.",
  "Esa persona no es miembro de la comunidad.",
  "No puedes unirte a esa comunidad.",
  "Falta la comunidad.",
  "El texto no puede pasar de 1500 caracteres.",
  "Escribe algo o adjunta una imagen.",
  "No se puede responder a un comentario.",
];

/** Mensajes internos de las migraciones (comprobaciones y guardas): nadie los lee en la app. */
const INTERNOS = ["PREFLIGHT", "FRENO", "VERIFY", "SOBRECARGAS", "Unauthorized", "limite desconocido", "eventos: "];

/** Las migraciones de organizadores, en el orden en que se aplican: la ultima definicion de cada funcion gana. */
const MIGRACIONES: readonly string[] = [
  "supabase/migrations/20261214120000_comunidades_organizadores.sql",
  "supabase/migrations/20261221234500_comunidades_indices_y_cursores.sql",
  "supabase/migrations/20261227001100_comunidades_eventos_dos_organizadores.sql",
];
/** Vuelve a crear publicar_en_comunidad, que no es de organizadores: aqui solo se miran sus mensajes. */
const PUBLICAR_UNA_VEZ = "supabase/migrations/20261223180000_comunidades_publicar_una_vez.sql";
const leerMigraciones = (rutas: readonly string[] = MIGRACIONES): string =>
  rutas.map((ruta) => readFileSync(resolve(process.cwd(), ruta), "utf8")).join("\n");

test("traducirErrorComunidad acentua cada mensaje nuevo", () => {
  for (const [crudo, esperado] of NUEVOS) {
    assert.equal(acentuar(crudo), esperado, `acentuar: ${crudo}`);
    assert.notEqual(crudo, esperado);
    for (const code of ["22023", "42501", "P0002", "23514", "PT409"]) {
      assert.equal(traducirErrorComunidad({ code, message: crudo }), esperado, `${code}: ${crudo}`);
    }
  }
  for (const frase of SIN_ACENTO) {
    assert.equal(acentuar(frase), frase);
    assert.equal(traducirErrorComunidad({ code: "22023", message: frase }), frase, "le llega a la persona, no se cambia por el generico");
  }
});

const TIPO_TS: Record<string, string> = {
  uuid: "string",
  text: "string",
  timestamptz: "string",
  integer: "number",
  "double precision": "number",
  boolean: "boolean",
  "uuid[]": "string[]",
  jsonb: "Json",
};

interface ArgSql {
  nombre: string;
  tipo: string;
  opcional: boolean;
}

/** Argumentos de public.<nombre>(...) leidos de su ultimo CREATE OR REPLACE FUNCTION. */
function argumentosSql(sql: string, nombre: string): ArgSql[] {
  const firma = new RegExp(`create or replace function public\\.${nombre}\\s*\\(([^)]*)\\)\\s*returns`, "gi");
  const m = [...sql.matchAll(firma)].at(-1);
  assert.ok(m, `no se encontro la firma de ${nombre} en las migraciones`);
  return m[1]!
    .split(",")
    .map((p) => p.trim().replace(/\s+/g, " "))
    .filter((p) => p !== "")
    .map((p) => {
      const partes = p.match(/^(p_[a-z_0-9]+) (.+?)(?: default .+)?$/i);
      assert.ok(partes, `parametro ilegible en ${nombre}: ${p}`);
      return { nombre: partes[1]!, tipo: partes[2]!.toLowerCase(), opcional: / default /i.test(p) };
    });
}

/** Claves de Args de la entrada <nombre> en public.Functions de database.types.ts. */
function argsDeTipos(tipos: string, nombre: string): Array<{ nombre: string; tipo: string; opcional: boolean }> {
  // El generador escribe Args en varias lineas o, cuando cabe, en una sola
  // (`Args: { p_a: string; p_b?: number }`), a veces con toda la entrada en
  // una linea (`nombre: { Args: { ... }; Returns: Json }`). Las tres valen.
  const multi = tipos.match(new RegExp(`\\n      ${nombre}: \\{\\n        Args: \\{\\n([^}]*?) {8}\\}\\n`));
  const una = multi
    ? null
    : (tipos.match(new RegExp(`\\n      ${nombre}: \\{\\n        Args: \\{ ([^}\\n]*?) \\}\\n`)) ??
      tipos.match(new RegExp(`\\n      ${nombre}: \\{ Args: \\{ ([^}\\n]*?) \\}; Returns: `)));
  assert.ok(multi || una, `no hay entrada con Args para ${nombre} en database.types.ts`);
  const lineas = multi ? multi[1]!.split("\n") : una![1]!.split("; ").map((l) => `          ${l}`);
  return lineas
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const k = l.match(/^ {10}([a-z_0-9]+)(\?)?: (.+)$/);
      assert.ok(k, `linea de Args ilegible en ${nombre}: ${l}`);
      return { nombre: k[1]!, opcional: k[2] === "?", tipo: k[3]! };
    });
}

test("database.types.ts lleva los argumentos de las 23 RPC como su ultima definicion", () => {
  const sql = leerMigraciones();
  const tipos = readFileSync(resolve(process.cwd(), "apps/web/types/database.types.ts"), "utf8");
  const rpc = [...sql.matchAll(/grant execute on function public\.([a-z_0-9]+)\(/gi)]
    .map((m) => m[1]!)
    .filter((n) => n !== "comunidades_limite" && n !== "delete_user_data");
  assert.equal(new Set(rpc).size, 23);
  for (const nombre of rpc) {
    const esperado = argumentosSql(sql, nombre)
      .map((a) => ({ nombre: a.nombre, opcional: a.opcional, tipo: TIPO_TS[a.tipo] ?? `?${a.tipo}` }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
    assert.ok(esperado.length > 0, `${nombre} sin argumentos`);
    const real = argsDeTipos(tipos, nombre).sort((a, b) => a.nombre.localeCompare(b.nombre));
    assert.deepEqual(real, esperado, `Args de ${nombre}`);
  }
});

test("ningun mensaje de las migraciones se queda sin su version acentuada", () => {
  const sql = leerMigraciones([...MIGRACIONES, PUBLICAR_UNA_VEZ]);
  const literales = [...sql.matchAll(/raise\s+exception\s+'((?:[^']|'')*)'/gi)].map((m) =>
    // '' es la comilla escapada y % el hueco del numero.
    m[1]!.replace(/''/g, "'").replace(/%/g, "5"),
  );
  assert.ok(literales.length > 50, `se esperaban muchos RAISE EXCEPTION, hay ${literales.length}`);

  const conocidos = new Set<string>([...NUEVOS.map(([crudo]) => crudo), ...SIN_ACENTO]);
  const faltantes = new Set<string>();
  for (const literal of literales) {
    if (INTERNOS.some((prefijo) => literal.startsWith(prefijo))) continue;
    // Un mensaje ya acentuado en el diccionario de antes tambien cuenta.
    if (conocidos.has(literal) || acentuar(literal) !== literal) continue;
    faltantes.add(literal);
  }
  assert.deepEqual(
    [...faltantes],
    [],
    "mensajes nuevos sin copia acentuada en errores.ts (o sin anotar como libres de tilde en esta prueba)",
  );
});
