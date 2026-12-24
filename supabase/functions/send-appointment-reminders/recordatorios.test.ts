// Recordatorios de citas: la decision (recordatorios.ts) y el index.ts real, de
// punta a punta, con un Deno y un Supabase falsos. El proceso va en UTC, como
// en produccion, y el reloj es fijo. Nada sale a la red.
//
//   pnpm exec tsx --test supabase/functions/send-appointment-reminders/recordatorios.test.ts
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { getNotificationHref } from "../../../apps/web/lib/notificaciones/destino.ts";
import { fechasEnPuebla, recordatoriosPorEnviar, type Cita } from "./recordatorios.ts";

process.env.TZ = "UTC";
assert.equal(new Date().getTimezoneOffset(), 0, "la prueba corre en UTC, como la funcion");

const COMPRA = "11111111-1111-4111-8111-111111111111";
const VENDE = "22222222-2222-4222-8222-222222222222";
const CITA = "33333333-3333-4333-8333-333333333333";
const OTRA = "44444444-4444-4444-8444-444444444444";
const MEDIA_HORA = 30 * 60_000;

type Fila = Record<string, unknown>;

/** Instante de un reloj de Puebla, sin pasar por el calculo que se prueba. */
const enPuebla = (fecha: string, hora: string): Date => new Date(`${fecha}T${hora}:00-06:00`);

/** Lo mismo al reves, con la zona horaria de verdad: "2026-12-22 15:00". */
const relojDePuebla = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Mexico_City",
  dateStyle: "short",
  timeStyle: "short",
});

const cita = (id: string, fecha: string, hora: string | null, cambios: Fila = {}) => ({
  id,
  buyer_id: COMPRA,
  seller_id: VENDE,
  appointment_date: fecha,
  appointment_start: hora,
  status: "confirmed",
  reminder_1d_sent: false,
  reminder_1h_sent: false,
  products_services: { titulo: "Corte de pelo" },
  ...cambios,
});

// ---------------------------------------------------------------------------
// La decision, sola
// ---------------------------------------------------------------------------

/** Que avisos tocan para una cita en ese instante: ninguno, "1d" o "1h". */
function tocan(c: Cita, ahora: Date): string[] {
  return recordatoriosPorEnviar({ para1d: [c], para1h: [c] }, ahora).map(({ marca }) => marca.slice(9, 11));
}

test("1 hora: la cita de las 16:00 avisa cuando faltan de 15 a 75 minutos", () => {
  const casos: Array<[string, string[]]> = [
    ["09:00", []], // a esta hora salia cuando se leia como UTC
    ["14:44", []],
    ["14:45", []], // 75 minutos justos: todavia no
    ["14:46", ["1h"]],
    ["15:00", ["1h"]],
    ["15:30", ["1h"]],
    ["15:45", ["1h"]], // 15 minutos justos: todavia si
    ["15:46", []],
    ["16:00", []],
    ["16:30", []],
  ];
  for (const [hora, esperado] of casos) {
    assert.deepEqual(tocan(cita(CITA, "2026-12-22", "16:00:00"), enPuebla("2026-12-22", hora)), esperado, hora);
  }
});

test("1 hora: el aviso nunca promete mas tiempo del que queda", () => {
  const dice = (reloj: string) => {
    const [recordatorio] = recordatoriosPorEnviar({ para1d: [], para1h: [cita(CITA, "2026-12-22", "16:00:00")] }, enPuebla("2026-12-22", reloj));
    assert.equal(recordatorio?.avisos.length, 2, reloj);
    const [{ titulo, mensaje, tipo }] = recordatorio!.avisos;
    assert.equal(tipo, "recordatorio_cita_1h", reloj);
    return [titulo, mensaje, recordatorio!.repaso];
  };
  for (const reloj of ["14:46", "15:00", "15:15"]) {
    assert.deepEqual(dice(reloj), ["Cita en 1 hora", 'Tu cita "Corte de pelo" es en 1 hora (16:00)', false], reloj);
  }
  for (const reloj of ["15:16", "15:30", "15:45"]) {
    assert.deepEqual(dice(reloj), ["Cita en menos de 1 hora", 'Tu cita "Corte de pelo" es en menos de 1 hora (16:00)', true], reloj);
  }
});

test("1 hora: la cita de las 00:30 avisa a las 23:30 del dia anterior", () => {
  const c = cita(CITA, "2026-12-22", "00:30:00");
  assert.deepEqual(tocan(c, enPuebla("2026-12-21", "23:30")), ["1h"]);
  assert.deepEqual(tocan(c, enPuebla("2026-12-22", "23:30")), []);
});

test("1 dia: la cita de las 16:00 avisa la vispera, de 25 a 23 horas antes, y no dos dias antes", () => {
  const casos: Array<[string, string, string[]]> = [
    ["2026-12-20", "16:00", []],
    ["2026-12-20", "17:00", []], // a esta hora salia cuando solo se miraba el dia UTC
    ["2026-12-21", "15:00", []], // 25 horas justas: todavia no
    ["2026-12-21", "15:01", ["1d"]],
    ["2026-12-21", "16:00", ["1d"]],
    ["2026-12-21", "17:00", ["1d"]], // 23 horas justas: todavia si
    ["2026-12-21", "17:01", []],
    ["2026-12-22", "00:30", []],
  ];
  for (const [fecha, hora, esperado] of casos) {
    assert.deepEqual(tocan(cita(CITA, "2026-12-22", "16:00:00"), enPuebla(fecha, hora)), esperado, `${fecha} ${hora}`);
  }
});

test("1 dia: de 22:00 a 8:00 no suena; el de madrugada espera a las 8:00 y el de noche se adelanta", () => {
  // Hora de la cita del 22, y cuando toca su aviso el 21: desde la primera hora hasta la segunda.
  const casos: Array<[string, string, string]> = [
    ["00:00", "08:01", "10:00"],
    ["01:00", "08:01", "10:00"], // antes sonaba a medianoche
    ["07:59", "08:01", "10:00"],
    ["08:30", "08:01", "10:00"],
    ["09:00", "08:01", "10:00"],
    ["09:30", "08:31", "10:30"],
    ["20:30", "19:31", "21:30"],
    ["21:00", "20:01", "21:59"],
    ["21:30", "20:01", "21:59"],
    ["22:00", "20:01", "21:59"],
    ["23:59", "20:01", "21:59"],
  ];
  const minutos = Array.from({ length: 24 * 60 }, (_, i) => new Date(i * 60_000).toISOString().slice(11, 16));
  for (const [hora, desde, hasta] of casos) {
    const c = cita(CITA, "2026-12-22", hora);
    const suena = (fecha: string) =>
      minutos.filter((reloj) => recordatoriosPorEnviar({ para1d: [c], para1h: [] }, enPuebla(fecha, reloj)).length > 0);
    const [vispera, ...otros] = ["2026-12-21", "2026-12-20", "2026-12-22"].map(suena);
    assert.deepEqual([vispera?.[0], vispera?.at(-1)], [desde, hasta], hora);
    assert.deepEqual(otros, [[], []], hora);
  }
});

test("a las 18:00 y a las 23:59 de Puebla, cuando UTC ya cambio de dia", () => {
  for (const hora of ["17:59", "18:00", "23:59"]) {
    assert.deepEqual(fechasEnPuebla(enPuebla("2026-12-22", hora)), { hoy: "2026-12-22", manana: "2026-12-23" }, hora);
  }
  assert.deepEqual(fechasEnPuebla(enPuebla("2026-12-23", "00:00")), { hoy: "2026-12-23", manana: "2026-12-24" });

  const casos: Array<[string, string, string, string[]]> = [
    ["18:00", "2026-12-22", "19:00:00", ["1h"]],
    ["18:00", "2026-12-23", "18:00:00", ["1d"]],
    ["18:00", "2026-12-24", "18:00:00", []],
    ["23:59", "2026-12-23", "00:59:00", ["1h"]],
    ["23:59", "2026-12-23", "23:59:00", []], // su aviso de 1 dia ya salio antes de las 22:00
    ["23:59", "2026-12-24", "00:00:00", []], // faltan 24 h y 1 min, pero es pasado manana
  ];
  for (const [ahora, fecha, inicio, esperado] of casos) {
    assert.deepEqual(tocan(cita(CITA, fecha, inicio), enPuebla("2026-12-22", ahora)), esperado, `${ahora} -> ${fecha} ${inicio}`);
  }
});

test("citas que cruzan el fin de mes y el fin de ano", () => {
  assert.deepEqual(fechasEnPuebla(enPuebla("2026-12-31", "23:30")), { hoy: "2026-12-31", manana: "2027-01-01" });
  assert.deepEqual(fechasEnPuebla(enPuebla("2027-02-28", "20:00")), { hoy: "2027-02-28", manana: "2027-03-01" });
  assert.deepEqual(fechasEnPuebla(enPuebla("2028-02-28", "20:00")), { hoy: "2028-02-28", manana: "2028-02-29" });

  assert.deepEqual(tocan(cita(CITA, "2026-12-01", "10:00:00"), enPuebla("2026-11-30", "10:00")), ["1d"]);
  assert.deepEqual(tocan(cita(CITA, "2026-12-01", "00:15:00"), enPuebla("2026-11-30", "23:15")), ["1h"]);
  assert.deepEqual(tocan(cita(CITA, "2027-01-01", "20:00:00"), enPuebla("2026-12-31", "20:00")), ["1d"]);
  assert.deepEqual(tocan(cita(CITA, "2027-01-01", "00:30:00"), enPuebla("2026-12-31", "23:30")), ["1h"]);
});

test("empiece a la hora que empiece, el cron de 30 minutos la alcanza y «manana» no miente", () => {
  const inicio = enPuebla("2026-12-20", "00:00").getTime() + 5_000;
  const instantes = Array.from({ length: 3 * 48 }, (_, i) => new Date(inicio + i * MEDIA_HORA));
  for (let minuto = 0; minuto < 24 * 60; minuto += 5) {
    const hora = new Date(minuto * 60_000).toISOString().slice(11, 19);
    const c = cita(CITA, "2026-12-22", hora);
    const de1d = instantes.filter((ahora) => tocan(c, ahora).includes("1d"));
    const de1h = instantes.flatMap((ahora) =>
      recordatoriosPorEnviar({ para1d: [], para1h: [c] }, ahora).map(({ repaso }) => repaso));
    // Cuatro corridas para el de 1 dia, sea la hora que sea: si fallan tres, queda otra.
    assert.equal(de1d.length, 4, hora);
    for (const ahora of de1d) assert.match(relojDePuebla.format(ahora), /^2026-12-21 (0[89]|1\d|2[01]):/, hora);
    // Dos para el de 1 hora: la suya y la de repaso.
    assert.deepEqual(de1h, [false, true], hora);
  }
});

test("el aviso de 1 dia dice que dia es la cita, por si se lee tarde", () => {
  const diaDePuebla = new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", weekday: "long", day: "numeric" });
  // Dos semanas que cruzan el fin de ano: todos los dias de la semana y un cambio de mes.
  for (let i = 0; i < 14; i++) {
    const citaA = new Date(enPuebla("2026-12-24", "10:00").getTime() + i * 48 * MEDIA_HORA);
    const visperaA = new Date(citaA.getTime() - 48 * MEDIA_HORA);
    const c = cita(CITA, relojDePuebla.format(citaA).slice(0, 10), "10:00:00");
    const [recordatorio] = recordatoriosPorEnviar({ para1d: [c], para1h: [] }, visperaA);
    const partes = Object.fromEntries(diaDePuebla.formatToParts(citaA).map(({ type, value }) => [type, value]));
    assert.equal(recordatorio?.avisos[0]?.mensaje, `Recordatorio: "Corte de pelo" mañana, ${partes.weekday} ${partes.day}, a las 10:00`);
  }
});

test("una hora nula o rara se salta sin tumbar a las demas", () => {
  // Cada una, una hora antes de cuando empezaria si se leyera a la fuerza.
  const casos: Array<[string | null, string, string]> = [
    [null, "2026-12-21", "23:00"],
    ["", "2026-12-21", "23:00"],
    ["16", "2026-12-22", "15:00"],
    ["4:00 pm", "2026-12-22", "03:00"],
    ["24:00:00", "2026-12-22", "23:00"],
    ["25:00:00", "2026-12-23", "00:00"],
    ["16:75:00", "2026-12-22", "16:15"],
  ];
  for (const [hora, fecha, reloj] of casos) {
    const ahora = enPuebla(fecha, reloj);
    const enUnaHora = relojDePuebla.format(ahora.getTime() + 2 * MEDIA_HORA);
    const buena = cita(OTRA, enUnaHora.slice(0, 10), enUnaHora.slice(11));
    const rara = cita(CITA, "2026-12-22", hora);
    const tocan = recordatoriosPorEnviar({ para1d: [rara], para1h: [rara, buena] }, ahora);
    assert.deepEqual(tocan.map((r) => [r.cita, r.marca, r.avisos.length]), [[OTRA, "reminder_1h_sent", 2]], String(hora));
  }
});

test("sin publicacion o sin titulo, el aviso dice Servicio", () => {
  for (const products_services of [null, [], { titulo: null }]) {
    const c = { ...cita(CITA, "2026-12-22", "16:00"), products_services };
    const [recordatorio] = recordatoriosPorEnviar({ para1d: [], para1h: [c] }, enPuebla("2026-12-22", "15:00"));
    assert.equal(recordatorio?.avisos[0]?.mensaje, 'Tu cita "Servicio" es en 1 hora (16:00)');
  }
});

// ---------------------------------------------------------------------------
// index.ts real, con un Supabase que aplica los filtros a filas en memoria
// ---------------------------------------------------------------------------

interface Respuesta {
  data: Fila[] | null;
  error: { message: string } | null;
}
type Cumple = (fila: Fila) => boolean;

class Consulta implements PromiseLike<Respuesta> {
  private filtros: Cumple[] = [];
  private columnas: string[] = [];
  private readonly resolver: (cumple: Cumple, columnas: string[]) => Respuesta;

  constructor(resolver: (cumple: Cumple, columnas: string[]) => Respuesta) {
    this.resolver = resolver;
  }

  private filtrar(columna: string, cumple: (valor: unknown) => boolean): this {
    const filtro: Cumple = (fila) => {
      assert.ok(columna in fila, `la tabla no tiene la columna ${columna}`);
      return cumple(fila[columna]);
    };
    this.filtros = [...this.filtros, filtro];
    this.columnas = [...this.columnas, columna];
    return this;
  }

  eq(columna: string, valor: unknown): this {
    return this.filtrar(columna, (v) => v === valor);
  }
  in(columna: string, valores: unknown[]): this {
    return this.filtrar(columna, (v) => valores.includes(v));
  }
  gte(columna: string, valor: string): this {
    return this.filtrar(columna, (v) => String(v) >= valor);
  }
  lte(columna: string, valor: string): this {
    return this.filtrar(columna, (v) => String(v) <= valor);
  }

  then<A = Respuesta, B = never>(
    bien?: ((respuesta: Respuesta) => A | PromiseLike<A>) | null,
    mal?: ((motivo: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return Promise.resolve()
      .then(() => this.resolver((fila) => this.filtros.every((filtro) => filtro(fila)), this.columnas))
      .then(bien, mal);
  }
}

/** Solo las columnas pedidas, como PostgREST: la que index.ts no pida, no llega. */
const elegir = (fila: Fila, columnas: string): Fila =>
  Object.fromEntries(
    columnas.split(",").map((c) => c.trim().replace(/\(.*\)$/, "")).map((c) => [c, fila[c]]),
  );

class SupabaseFalso {
  citas: Fila[];
  avisos: Fila[] = [];
  escrituras: string[] = [];
  /** Citas cuyo aviso no entra. */
  sinAviso: string[] = [];
  /** Columna de una lectura o de una marca que falla. */
  fallaLeer: string | null = null;
  fallaMarcar = false;
  /** No se puede ver que avisos hay ya. */
  fallaVerAvisos = false;

  constructor(citas: Fila[]) {
    this.citas = citas;
  }

  from(tabla: string) {
    if (tabla === "notifications") {
      return {
        insert: (filas: Fila[]) => this.insertar(filas),
        select: (columnas: string) =>
          new Consulta((cumple) => this.fallaVerAvisos
            ? { data: null, error: { message: "base caida" } }
            : {
                data: this.avisos
                  .map((aviso) => ({ ...aviso, "data->>appointment_id": (aviso.data as Fila).appointment_id }))
                  .filter(cumple)
                  .map((aviso) => elegir(aviso, columnas)),
                error: null,
              }),
      };
    }
    assert.equal(tabla, "appointments");
    return {
      select: (columnas: string) =>
        new Consulta((cumple, filtradas) =>
          this.fallaLeer !== null && filtradas.includes(this.fallaLeer)
            ? { data: null, error: { message: "base caida" } }
            : { data: this.citas.filter(cumple).map((fila) => elegir(fila, columnas)), error: null }),
      update: (cambios: Fila) =>
        new Consulta((cumple) => {
          if (this.fallaMarcar) return { data: null, error: { message: "base caida" } };
          this.escrituras = [...this.escrituras, ...Object.keys(cambios)];
          this.citas = this.citas.map((fila) => (cumple(fila) ? { ...fila, ...cambios } : fila));
          return { data: null, error: null };
        }),
    };
  }

  private async insertar(filas: Fila[]): Promise<Respuesta> {
    if (filas.some((fila) => this.sinAviso.includes(String((fila.data as Fila).appointment_id)))) {
      return { data: null, error: { message: "base caida" } };
    }
    this.escrituras = [...this.escrituras, "notifications"];
    // Por JSON, como viaja: un campo undefined se pierde.
    this.avisos = [...this.avisos, ...(JSON.parse(JSON.stringify(filas)) as Fila[])];
    return { data: null, error: null };
  }
}

interface Esbuild {
  build(opciones: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>;
}
interface Constructor {
  onResolve(filtro: { filter: RegExp }, cb: (args: { path: string }) => { path: string; namespace: string }): void;
  onLoad(filtro: { filter: RegExp; namespace: string }, cb: () => { contents: string; loader: string }): void;
}
type Manejador = (peticion: Request) => Promise<Response>;

const requireRaiz = createRequire(path.resolve(__dirname, "../../../package.json"));
// esbuild es el que trae tsx, igual que en apps/web/lib/pruebas/cargar-real.ts.
const esbuild = requireRaiz(requireRaiz.resolve("esbuild", { paths: [requireRaiz.resolve("tsx")] })) as Esbuild;

async function empaquetar(): Promise<string> {
  const salida = await esbuild.build({
    entryPoints: [path.join(__dirname, "index.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    logLevel: "silent",
    plugins: [{
      name: "supabase-falso",
      setup(build: Constructor) {
        build.onResolve({ filter: /^https:\/\/esm\.sh\/@supabase\/supabase-js@/ }, (args) => ({
          path: args.path,
          namespace: "falso",
        }));
        build.onLoad({ filter: /.*/, namespace: "falso" }, () => ({
          contents: "module.exports = { createClient: __createClient };",
          loader: "js",
        }));
      },
    }],
  });
  const codigo = salida.outputFiles[0]?.text;
  assert.ok(codigo, "esbuild no produjo salida para index.ts");
  return codigo;
}

const LLAVE = "prueba";
let paquete: Promise<string> | undefined;

/** Una llamada del cron al index.ts real. */
async function llamar(base: SupabaseFalso, autorizacion = `Bearer ${LLAVE}`) {
  paquete ??= empaquetar();
  const codigo = await paquete;
  const manejadores: Manejador[] = [];
  const deno = {
    env: { get: () => LLAVE },
    serve: (manejador: Manejador) => {
      manejadores.push(manejador);
    },
  };
  const modulo = { exports: {} };
  const evaluar = new Function("module", "exports", "require", "Deno", "__createClient", codigo);
  evaluar(modulo, modulo.exports, requireRaiz, deno, () => base);
  const manejador = manejadores[0];
  assert.ok(manejador, "index.ts no registro su manejador con Deno.serve");
  const respuesta = await manejador(
    new Request("https://funcion.invalid/", { method: "POST", headers: { authorization: autorizacion } }),
  );
  return { status: respuesta.status, cuerpo: (await respuesta.json()) as unknown };
}

/** El cron de cada 30 minutos, 5 s tarde, entre dos dias: que salio y a que hora de Puebla. */
async function correrCron(t: TestContext, base: SupabaseFalso, desde: string, hasta: string): Promise<string[]> {
  const inicio = enPuebla(desde, "00:00").getTime() + 5_000;
  const fin = enPuebla(hasta, "00:00").getTime();
  t.mock.timers.enable({ apis: ["Date"], now: inicio });
  let salidas: string[] = [];
  for (let ahora = inicio; ahora < fin; ahora += MEDIA_HORA) {
    t.mock.timers.setTime(ahora);
    const previos = base.avisos.length;
    assert.equal((await llamar(base)).status, 200);
    const nuevos = base.avisos.slice(previos).map((aviso) => `${relojDePuebla.format(ahora)} ${String(aviso.tipo)}`);
    salidas = [...salidas, ...nuevos];
  }
  return salidas;
}

test("index.ts: la cita de las 16:00 avisa la vispera a las 15:00 y ese dia a las 15:00, una vez cada uno", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00")]);
  assert.deepEqual(await correrCron(t, base, "2026-12-19", "2026-12-24"), [
    "2026-12-21 15:00 recordatorio_cita_1d",
    "2026-12-21 15:00 recordatorio_cita_1d",
    "2026-12-22 15:00 recordatorio_cita_1h",
    "2026-12-22 15:00 recordatorio_cita_1h",
  ]);
});

test("index.ts: la cita de las 00:30 de ano nuevo avisa a las 8:00 y a las 23:30 del dia anterior", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2027-01-01", "00:30:00")]);
  assert.deepEqual(await correrCron(t, base, "2026-12-29", "2027-01-03"), [
    "2026-12-31 08:00 recordatorio_cita_1d",
    "2026-12-31 08:00 recordatorio_cita_1d",
    "2026-12-31 23:30 recordatorio_cita_1h",
    "2026-12-31 23:30 recordatorio_cita_1h",
  ]);
});

test("index.ts: la cita de las 23:30 avisa la vispera a las 20:00", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "23:30:00")]);
  assert.deepEqual(await correrCron(t, base, "2026-12-19", "2026-12-24"), [
    "2026-12-21 20:00 recordatorio_cita_1d",
    "2026-12-21 20:00 recordatorio_cita_1d",
    "2026-12-22 22:30 recordatorio_cita_1h",
    "2026-12-22 22:30 recordatorio_cita_1h",
  ]);
});

test("index.ts: la cita de las 19:00 avisa a las 18:00, cuando en UTC ya es manana", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "19:00:00")]);
  assert.deepEqual(await correrCron(t, base, "2026-12-19", "2026-12-24"), [
    "2026-12-21 18:00 recordatorio_cita_1d",
    "2026-12-21 18:00 recordatorio_cita_1d",
    "2026-12-22 18:00 recordatorio_cita_1h",
    "2026-12-22 18:00 recordatorio_cita_1h",
  ]);
});

test("index.ts: quien compra y quien vende reciben el suyo, y al tocarlo se abre la cita", async (t) => {
  const base = new SupabaseFalso([
    cita(CITA, "2026-12-22", "16:00:00"),
    cita(OTRA, "2026-12-23", "15:30:00", { products_services: [{ titulo: "Masaje" }] }),
  ]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  assert.deepEqual(await llamar(base), { status: 200, cuerpo: { ok: true, reminders_1d: 1, reminders_1h: 1, failed: 0 } });

  const manana = {
    tipo: "recordatorio_cita_1d",
    titulo: "Cita mañana",
    mensaje: 'Recordatorio: "Masaje" mañana, miércoles 23, a las 15:30',
    data: { appointment_id: OTRA },
  };
  const enUnaHora = {
    tipo: "recordatorio_cita_1h",
    titulo: "Cita en 1 hora",
    mensaje: 'Tu cita "Corte de pelo" es en 1 hora (16:00)',
    data: { appointment_id: CITA },
  };
  assert.deepEqual(base.avisos, [
    { user_id: COMPRA, ...manana },
    { user_id: VENDE, ...manana },
    { user_id: COMPRA, ...enUnaHora },
    { user_id: VENDE, ...enUnaHora },
  ]);
  // La campana de la web abre la cita con lo que se guardo.
  assert.deepEqual(
    base.avisos.map((aviso) => getNotificationHref(String(aviso.tipo), aviso.data as Fila)),
    [`/citas/${OTRA}`, `/citas/${OTRA}`, `/citas/${CITA}`, `/citas/${CITA}`],
  );
  // Primero insertar, luego marcar; y cada bandera en su cita.
  assert.deepEqual(base.escrituras, ["notifications", "reminder_1d_sent", "notifications", "reminder_1h_sent"]);
  assert.deepEqual(
    base.citas.map((c) => [c.id, c.reminder_1d_sent, c.reminder_1h_sent]),
    [[CITA, false, true], [OTRA, true, false]],
  );
});

test("index.ts: una cita ya marcada o cancelada no la trae la consulta", async (t) => {
  const base = new SupabaseFalso([
    cita("a", "2026-12-22", "16:00:00", { reminder_1h_sent: true }),
    cita("b", "2026-12-23", "15:00:00", { reminder_1d_sent: true }),
    cita("c", "2026-12-22", "16:00:00", { status: "cancelled" }),
    cita("d", "2026-12-23", "15:00:00", { status: "completed" }),
  ]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  assert.deepEqual(await llamar(base), { status: 200, cuerpo: { ok: true, reminders_1d: 0, reminders_1h: 0, failed: 0 } });
  assert.deepEqual(base.avisos, []);
  assert.deepEqual(base.escrituras, []);
});

test("index.ts: una hora nula o rara se salta y las demas citas avisan", async (t) => {
  const base = new SupabaseFalso([
    cita("a", "2026-12-22", null),
    cita("b", "2026-12-23", "a las 4"),
    cita(CITA, "2026-12-22", "16:00:00"),
  ]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  assert.deepEqual(await llamar(base), { status: 200, cuerpo: { ok: true, reminders_1d: 0, reminders_1h: 1, failed: 0 } });
  assert.deepEqual(base.avisos.map((aviso) => aviso.data), [{ appointment_id: CITA }, { appointment_id: CITA }]);
});

test("index.ts: sin la llave del cron no entra", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00")]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  assert.equal((await llamar(base, "Bearer otra")).status, 401);
  assert.deepEqual(base.escrituras, []);
});

test("index.ts: la cita cuyo aviso no entra no se marca ni deja sin aviso a las demas", async (t) => {
  const base = new SupabaseFalso([
    cita(CITA, "2026-12-22", "16:00:00"),
    cita(OTRA, "2026-12-22", "16:00:00"),
    cita("a", "2026-12-23", "15:30:00"),
    cita("b", "2026-12-23", "15:30:00"),
  ]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  t.mock.method(console, "error", () => {});
  base.sinAviso = [CITA, "a"];
  assert.deepEqual(await llamar(base), {
    status: 500,
    cuerpo: { ok: false, reminders_1d: 1, reminders_1h: 1, failed: 2 },
  });
  assert.deepEqual(base.citas.map((c) => [c.id, c.reminder_1d_sent, c.reminder_1h_sent]), [
    [CITA, false, false],
    [OTRA, false, true],
    ["a", false, false],
    ["b", true, false],
  ]);

  // Media hora despues, el cron recoge las dos que faltaron, y solo esas. La de 1 hora ya no
  // dice «en 1 hora»: faltan 30 minutos.
  base.sinAviso = [];
  const previos = base.avisos.length;
  t.mock.timers.setTime(enPuebla("2026-12-22", "15:30").getTime());
  assert.deepEqual(await llamar(base), { status: 200, cuerpo: { ok: true, reminders_1d: 1, reminders_1h: 1, failed: 0 } });
  assert.deepEqual(base.avisos.slice(previos).map((aviso) => [(aviso.data as Fila).appointment_id, aviso.user_id, aviso.titulo]), [
    ["a", COMPRA, "Cita mañana"],
    ["a", VENDE, "Cita mañana"],
    [CITA, COMPRA, "Cita en menos de 1 hora"],
    [CITA, VENDE, "Cita en menos de 1 hora"],
  ]);
});

test("index.ts: si el cron no corrio una hora antes, el repaso avisa, una vez a cada persona", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00")]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "14:30") });
  for (const [reloj, avisos] of [["14:30", 0], ["15:30", 2], ["15:40", 2], ["16:00", 2]] as const) {
    t.mock.timers.setTime(enPuebla("2026-12-22", reloj).getTime());
    assert.equal((await llamar(base)).status, 200, reloj);
    assert.equal(base.avisos.length, avisos, reloj);
  }
  assert.deepEqual(base.avisos.map((aviso) => aviso.user_id), [COMPRA, VENDE]);
});

test("index.ts: si el aviso de una hora antes salio y fallo su marca, el repaso lo marca sin repetirlo", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00")]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  t.mock.method(console, "error", () => {});
  base.fallaMarcar = true;
  assert.equal((await llamar(base)).status, 500);
  assert.equal(base.avisos.length, 2);

  base.fallaMarcar = false;
  t.mock.timers.setTime(enPuebla("2026-12-22", "15:30").getTime());
  assert.equal((await llamar(base)).status, 200);
  assert.equal(base.avisos.length, 2, "no suena otra vez");
  assert.deepEqual(base.citas.map((c) => c.reminder_1h_sent), [true]);
});

test("index.ts: en el repaso, sin poder ver si ya salio, ni se manda ni se marca, y cuenta como fallo", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00"), cita(OTRA, "2026-12-23", "15:30:00")]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:30") });
  t.mock.method(console, "error", () => {});
  base.fallaVerAvisos = true;
  // El de un dia antes sale igual, como siempre: le quedan mas corridas y es peor quedarse sin aviso.
  assert.deepEqual(await llamar(base), { status: 500, cuerpo: { ok: false, reminders_1d: 1, reminders_1h: 0, failed: 1 } });
  assert.deepEqual(base.avisos.map((aviso) => aviso.data), [{ appointment_id: OTRA }, { appointment_id: OTRA }]);
  assert.deepEqual(base.citas.map((c) => [c.reminder_1d_sent, c.reminder_1h_sent]), [[false, false], [true, false]]);
});

test("index.ts: si una lectura falla lo dice con un 500, y los recordatorios de la otra salen", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  t.mock.method(console, "error", () => {});
  for (const [columna, tipo] of [
    ["reminder_1d_sent", "recordatorio_cita_1h"],
    ["reminder_1h_sent", "recordatorio_cita_1d"],
  ] as const) {
    const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00"), cita(OTRA, "2026-12-23", "15:30:00")]);
    base.fallaLeer = columna;
    const { status, cuerpo } = await llamar(base);
    assert.equal(status, 500, columna);
    assert.equal((cuerpo as Fila).ok, false, columna);
    assert.deepEqual(base.avisos.map((aviso) => aviso.tipo), [tipo, tipo], columna);
  }
});

test("index.ts: si el aviso salio y fallo su marca, la corrida siguiente lo marca sin repetirlo", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-23", "15:30:00"), cita(OTRA, "2026-12-23", "15:30:00")]);
  // La otra ya tiene un aviso de otro tipo: ese no cuenta como el suyo.
  base.avisos = [{ user_id: COMPRA, tipo: "nueva_cita", data: { appointment_id: OTRA } }];
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  t.mock.method(console, "error", () => {});
  base.fallaMarcar = true;
  assert.equal((await llamar(base)).status, 500);
  assert.equal(base.avisos.length, 5, "a cada persona, el de cada cita");

  base.fallaMarcar = false;
  t.mock.timers.setTime(enPuebla("2026-12-22", "15:30").getTime());
  assert.equal((await llamar(base)).status, 200);
  assert.equal(base.avisos.length, 5, "no suena otra vez");
  assert.deepEqual(base.citas.map((c) => c.reminder_1d_sent), [true, true]);
});

test("index.ts: si no se puede ver que avisos hay, el recordatorio sale igual", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00")]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  const registro = t.mock.method(console, "error", () => {});
  base.fallaVerAvisos = true;
  assert.deepEqual(await llamar(base), { status: 200, cuerpo: { ok: true, reminders_1d: 0, reminders_1h: 1, failed: 0 } });
  assert.equal(base.avisos.length, 2);
  assert.equal(registro.mock.callCount(), 1, "queda anotado");
});

test("index.ts: un aviso que salio y no se pudo marcar cuenta como fallo", async (t) => {
  const base = new SupabaseFalso([cita(CITA, "2026-12-22", "16:00:00")]);
  t.mock.timers.enable({ apis: ["Date"], now: enPuebla("2026-12-22", "15:00") });
  t.mock.method(console, "error", () => {});
  base.fallaMarcar = true;
  assert.deepEqual(await llamar(base), { status: 500, cuerpo: { ok: false, reminders_1d: 0, reminders_1h: 0, failed: 1 } });
});
