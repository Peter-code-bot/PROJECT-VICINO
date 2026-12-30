/**
 * La hoja de agendar con los dias y el horario de quien vende: abre en el primer dia con lugar, los que no atiende salen
 * apagados y, si la base no acepta el dia o la hora, se dice con palabras y se leen los de ahora. Corre en UTC con el
 * reloj fijo en hora de Puebla.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { diaAnterior, diaSiguiente } from "../comunidades/eventos/hora-puebla";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";

process.env.TZ = "UTC";
afterEach(() => mock.timers.reset());

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const ENTRE_SEMANA = [1, 2, 3, 4, 5];
/** Como contesta PostgREST si una regla de la base no deja entrar la cita. */
const noLaDeja = (regla: string): RespuestaFalsa => ({ status: 403, body: {
  code: "42501", details: null, hint: null, message: `new row violates row-level security policy "${regla}" for table "appointments"`,
} });
const NO_ATIENDE = noLaDeja("Citas en dias de atencion");
const NO_CABE = noLaDeja("Citas dentro del horario");
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo de prueba" } };

interface Escena extends Partial<OpcionesSupabaseFalso> {
  /** Fecha y hora de Puebla. */
  momento: string;
  /** null son todos; undefined, que no se pudieron leer. */
  dias?: number[] | null;
  horario?: [abre: string, cierra: string, minutos: number];
  /** Los dias que ya no tienen lugar. */
  lleno?: (dia: string) => boolean;
  abierta?: boolean;
}

async function hoja({ momento, dias, horario = ["09:00", "18:00", 60], lleno = () => false, abierta = true, ...base }: Escena) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date(`${momento.replace(" ", "T")}:00-06:00`) });
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: COMPRA },
    rpc: { get_booked_ranges: (cuerpo) => {
      const { p_date: dia } = cuerpo as { p_date: string };
      const llenos = [diaAnterior(dia), dia, diaSiguiente(dia)].filter(lleno);
      return { status: 200, body: llenos.map((fecha) => ({ appointment_date: fecha, appointment_start: "00:00:00", appointment_end: "23:59:00" })) };
    } },
    ...base,
  });
  const pintor = pintorDeCliente();
  type Efecto = { hacer: () => unknown; deps: unknown[]; limpiar?: unknown };
  let efectos: Efecto[] = [];
  let vistos: Efecto[] = [];
  const fuera: string[] = [];
  const duran: Array<number | undefined> = [];
  const reportados: unknown[] = [];
  const viajes: string[] = [];
  const { AppointmentScheduler } = await cargarReal<{ AppointmentScheduler: (props: object) => unknown }>("components/product/appointment-scheduler.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (hacer: () => unknown, deps: unknown[]) => { vistos.push({ hacer, deps }); } },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
      "@/lib/supabase/client": { createClient: () => cliente },
      "@/app/(marketplace)/chat/actions": { avisarCitaEnChat: async () => ({}) },
      "@/lib/observability/reportar": {
        reportarError: (_error: unknown, { tags }: { tags: { query: string } }) => { reportados.push(tags.query); },
      },
      sonner: { toast: {
        success: (aviso: string, { description, duration }: { description: string; duration?: number }) => {
          fuera.push(`${aviso} ${description}`);
          duran.push(duration);
        },
        error: (aviso: string) => { fuera.push(aviso); },
      } },
    },
    globales: {
      console: { ...console, error: () => {}, warn: () => {} },
      window: { location: { pathname: "/servicios/clases", search: "", replace: (ruta: string) => { viajes.push(ruta); } } },
    },
  });
  const props = {
    open: abierta, onClose: () => { props.open = false; },
    product: {
      id: "p1", titulo: "Clases", creador_id: VENDE, appointment_days: dias,
      appointment_start_time: horario[0], appointment_end_time: horario[1], appointment_duration_minutes: horario[2],
    },
  };
  const pintado = pintor.montar(AppointmentScheduler, props);
  /** Pinta y corre los efectos como React, sin esperar a la base. */
  const pintar = () => {
    vistos = [];
    pintado.arbol();
    efectos = vistos.map((nuevo, i) => {
      const antes = efectos[i];
      if (antes?.deps.every((dep, j) => Object.is(dep, nuevo.deps[j]))) return antes;
      (antes?.limpiar as (() => void) | undefined)?.();
      return { ...nuevo, limpiar: nuevo.hacer() };
    });
  };
  /** Y con sus respuestas, hasta que ya no cambia nada. */
  const asentar = async () => {
    for (let vuelta = 0; vuelta < 12; vuelta++) {
      pintar();
      for (let i = 0; i < 8; i++) await new Promise((listo) => setImmediate(listo));
    }
  };
  const botones = () => buscarElementos(pintado.arbol(), "button");
  const numeros = () => botones().filter((boton) => /^\d+$/.test(textoDe(boton)));
  /** Con la X, el primer boton sin texto. */
  const cerrar = async () => {
    (botones().find((boton) => textoDe(boton) === "")?.props?.onClick as () => void)();
    assert.equal(props.open, false);
    await asentar();
  };
  await asentar();
  return {
    pintar, asentar, props, viajes,
    boton: (nombre: string) => botones().find((boton) => boton.props?.["aria-label"] === nombre),
    texto: () => textoDe(pintado.arbol()),
    /** El dia elegido en el calendario y su mes. */
    dia: () => {
      const elegido = numeros().find((boton) => String(boton.props?.className).includes("bg-primary"));
      const mes = buscarElementos(pintado.arbol(), "span").map(textoDe).find((texto) => /^\p{L}+ de \d{4}$/u.test(texto));
      return elegido ? `${textoDe(elegido)} de ${mes}` : `ninguno, en ${mes}`;
    },
    /** Los numeros del mes a la vista que no se pueden tocar porque ese dia no atiende. */
    sinAtender: () => numeros().filter(({ props: suyas }) => suyas?.["aria-label"] !== undefined).map((boton) => {
      assert.equal(boton.props?.disabled, true);
      assert.equal(boton.props?.["aria-label"], `${textoDe(boton)}, no atiende`);
      return Number(textoDe(boton));
    }),
    sePuedeTocar: (dia: string) => numeros().find((boton) => textoDe(boton) === dia)?.props?.disabled === false,
    horarios: () => botones().map(textoDe).filter((nombre) => /Ocupado|^\d+:\d\d (AM|PM) - /.test(nombre)),
    alerta: () => buscarElementos(pintado.arbol(), "p").filter(({ props: suyas }) => suyas?.role === "alert").map(textoDe).join(""),
    /** Lo que el lector de pantalla dice solo, sin ir a buscarlo. */
    anunciado: () => buscarElementos(pintado.arbol(), "div").filter(({ props: suyas }) => suyas?.role === "status").map(textoDe).join(""),
    confirmar: () => botones().find((boton) => /Agendar|Agendando/.test(textoDe(boton)))?.props?.disabled === false,
    tocar: async (nombre: string) => { await pintado.tocar(nombre); await asentar(); },
    /** La caja de la nota: escribe en ella y devuelve lo que dice abajo. */
    escribirNota: async (nota: string) => {
      const [caja] = buscarElementos(pintado.arbol(), "textarea");
      assert.equal(caja?.props?.maxLength, 1000);
      (caja?.props?.onChange as (evento: object) => void)({ target: { value: nota } });
      await asentar();
      const abajo = buscarElementos(pintado.arbol(), "p").find(({ props: suyas }) => suyas?.id === caja?.props?.["aria-describedby"]);
      assert.equal(abajo?.props?.role, "status");
      return textoDe(abajo);
    },
    /** Toca sin esperar a que conteste la base. */
    soloTocar: (nombre: string) => pintado.tocar(nombre),
    /** Los avisos que salieron fuera de la hoja. */
    fuera: () => fuera,
    /** Cuanto se quedan a la vista los que dicen que si se agendo; sin nada, los 4 segundos de siempre. */
    duran: () => duran,
    /** Las lecturas que fallaron y se reportaron. */
    reportados: () => reportados,
    /** De que publicaciones se leyo lo que atienden. */
    leidas: () => peticiones.filter(({ recurso }) => recurso === "products_services").map(({ url }) => new URL(url).searchParams.get("id")),
    /** Pasan los 10 segundos que se espera a la base. */
    esperar: async () => { mock.timers.tick(10_000); await asentar(); },
    cerrar,
    cerrarYAbrir: async () => {
      await cerrar();
      props.open = true;
      await asentar();
    },
    preguntas: () => peticiones.filter(({ recurso }) => recurso === "rpc/get_booked_ranges").length,
    guardada: () => {
      const cita = peticiones.find(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments")?.cuerpo as Record<string, string> | undefined;
      return cita && [cita.appointment_date, cita.appointment_start];
    },
  };
}

test("abre en el primer dia con lugar, ya elegido y con su fecha completa", async () => {
  // Martes 22 a las 10:00: hoy quedan horas.
  const hoy = await hoja({ momento: "2026-12-22 10:00", dias: ENTRE_SEMANA });
  assert.equal(hoy.dia(), "22 de diciembre de 2026");
  assert.match(hoy.texto(), /\(martes,? 22 de diciembre\)/);
  assert.equal(hoy.horarios()[0], "11:00 AM - 12:00 PM");
  assert.equal(hoy.confirmar(), false, "falta elegir la hora");
  assert.equal(hoy.preguntas(), 1);
  // El mismo dia, ya sin horas: mañana.
  assert.equal((await hoja({ momento: "2026-12-22 18:30", dias: ENTRE_SEMANA })).dia(), "23 de diciembre de 2026");
  // Viernes 25 en la noche: el lunes. Y si solo atiende los lunes, el que siga, aunque sea de otro mes.
  assert.equal((await hoja({ momento: "2026-12-25 19:00", dias: ENTRE_SEMANA })).dia(), "28 de diciembre de 2026");
  assert.equal((await hoja({ momento: "2026-12-29 09:00", dias: [1] })).dia(), "4 de enero de 2027");
});

test("los dias que no atiende salen apagados y dicen «No atiende»", async () => {
  const cal = await hoja({ momento: "2026-12-22 10:00", dias: ENTRE_SEMANA });
  assert.deepEqual(cal.sinAtender(), [26, 27]);
  assert.deepEqual(["21", "22", "25", "28"].map(cal.sePuedeTocar), [false, true, true, true]);
  assert.match(cal.texto(), /No atiende/, "la señal del calendario se explica a la vista");
  await cal.tocar("Mes siguiente");
  assert.deepEqual(cal.sinAtender(), [2, 3, 9, 10, 16, 17, 23, 24, 30, 31]);
});

test("si atiende todos los dias, o no se sabe cuales, no se apaga ninguno", async () => {
  for (const dias of [null, undefined]) {
    const cal = await hoja({ momento: "2026-12-22 10:00", dias });
    assert.deepEqual(cal.sinAtender(), []);
    assert.doesNotMatch(cal.texto(), /[Nn]o atiende/);
    assert.equal(cal.sePuedeTocar("27"), true);
  }
});

test("si el primer dia esta lleno, abre en el siguiente con lugar", async () => {
  const llenos = ["2026-12-22", "2026-12-23", "2026-12-24"];
  const cal = await hoja({ momento: "2026-12-22 08:00", dias: [2, 3, 4, 7], lleno: (dia) => llenos.includes(dia) });
  assert.equal(cal.dia(), "27 de diciembre de 2026");
  assert.equal(cal.horarios()[0], "9:00 AM - 10:00 AM");
  // Lleno hasta febrero.
  const lejos = await hoja({ momento: "2026-12-22 08:00", dias: ENTRE_SEMANA, lleno: (dia) => dia < "2027-02-11" });
  assert.equal(lejos.dia(), "11 de febrero de 2027");
});

test("si en los proximos 180 dias no hay lugar, lo dice", async () => {
  const cal = await hoja({ momento: "2026-12-22 08:00", dias: ENTRE_SEMANA, lleno: () => true });
  assert.match(cal.texto(), /No hay lugar en los próximos 180 días/);
  assert.equal(cal.dia(), "ninguno, en diciembre de 2026");
  assert.deepEqual([cal.horarios(), cal.confirmar()], [[], false]);
  assert.ok(cal.preguntas() <= 70, `${cal.preguntas()} preguntas a la base`);
  // Se puede mirar cualquier dia.
  await cal.tocar("23");
  assert.deepEqual([...new Set(cal.horarios())], ["Ocupado"]);
});

test("si no se pudo buscar, lo dice sin decir que no hay lugar, y se puede reintentar", async () => {
  let pedidas = 0;
  let hayRed = false;
  const cal = await hoja({
    momento: "2026-12-22 08:00", dias: null, lleno: (dia) => dia < "2026-12-30",
    // Contesta la del primer dia y se cae.
    alPedir: ({ recurso }) => (recurso === "rpc/get_booked_ranges" && ++pedidas > 1 && !hayRed ? FALLO : undefined),
  });
  assert.equal(cal.dia(), "22 de diciembre de 2026");
  assert.match(cal.alerta(), /Este día ya está lleno y no pudimos buscar otro/);
  assert.doesNotMatch(cal.texto(), /No hay lugar/);
  hayRed = true;
  await cal.tocar("Reintentar");
  assert.equal(cal.alerta(), "");
  assert.equal(cal.dia(), "30 de diciembre de 2026");
});

test("si la sesion se cerro, lo dice y deja entrar en vez de reintentar", async () => {
  const cal = await hoja({ momento: "2026-12-07 08:00", dias: null, usuario: null, rpc: { get_booked_ranges: () => FALLO } });
  assert.equal(cal.alerta(), "Tu sesión se cerró. Entra otra vez para agendar.");
  assert.doesNotMatch(cal.texto(), /Reintentar/);
  await cal.tocar("Entrar");
  assert.deepEqual(cal.viajes, [`/login?next=${encodeURIComponent("/servicios/clases")}`]);
});

test("si se cierra con la hoja abierta, al agendar lo dice y deja entrar", async () => {
  const cal = await hoja({ momento: "2026-12-07 08:00", dias: null, usuario: null });
  await cal.tocar(cal.horarios()[0]!);
  await cal.tocar("Confirmar y Agendar");
  assert.equal(cal.alerta(), "Tu sesión se cerró. Entra otra vez para agendar.");
  await cal.tocar("Entrar");
  assert.equal(cal.viajes.length, 1);
});

test("si alguien toca un dia mientras se busca, se queda en el que toco", async () => {
  let contestar = () => {};
  const espera = new Promise<undefined>((listo) => { contestar = () => listo(undefined); });
  let pedidas = 0;
  const cal = await hoja({
    momento: "2026-12-22 08:00", dias: null, lleno: (dia) => dia < "2026-12-30",
    alPedir: ({ recurso }) => (recurso === "rpc/get_booked_ranges" && ++pedidas > 1 && pedidas <= 12 ? espera : undefined),
  });
  assert.match(cal.texto(), /Buscando el siguiente día con lugar/);
  await cal.tocar("31");
  contestar();
  await cal.asentar();
  assert.equal(cal.dia(), "31 de diciembre de 2026");
  assert.doesNotMatch(cal.texto(), /Buscando/);
});

test("quien atiende de noche: la madrugada es del dia en que empezo la jornada", async () => {
  // Solo los viernes, de 20:00 a 02:00.
  const cal = await hoja({ momento: "2026-12-22 10:00", dias: [5], horario: ["20:00", "02:00", 60] });
  assert.equal(cal.dia(), "25 de diciembre de 2026");
  const viernes = cal.horarios();
  assert.deepEqual(viernes.slice(0, 4), ["8:00 PM - 9:00 PM", "9:00 PM - 10:00 PM", "10:00 PM - 11:00 PM", "11:00 PM - 12:00 AM"]);
  assert.match(viernes.slice(4).join("|"), /^12:00 AM - 1:00 AM \(sábado,? 26\)\|1:00 AM - 2:00 AM \(sábado,? 26\)$/);
  // El sabado solo quedan esas dos horas; el domingo no atiende.
  assert.deepEqual(cal.sinAtender(), [22, 23, 24, 27, 28, 29, 30, 31]);
  await cal.tocar("26");
  assert.deepEqual(cal.horarios(), ["12:00 AM - 1:00 AM", "1:00 AM - 2:00 AM"]);
  // Pasada la medianoche del viernes, abre en el sabado con lo que queda de esa noche.
  const madrugada = await hoja({ momento: "2026-12-26 00:30", dias: [5], horario: ["20:00", "02:00", 60] });
  assert.deepEqual([madrugada.dia(), madrugada.horarios()], ["26 de diciembre de 2026", ["1:00 AM - 2:00 AM"]]);
  // Y ya terminada, ese sabado tampoco atiende; el siguiente si, por la madrugada del viernes 1.
  const despues = await hoja({ momento: "2026-12-26 02:30", dias: [5], horario: ["20:00", "02:00", 60] });
  assert.deepEqual([despues.dia(), despues.sinAtender().slice(0, 2)], ["1 de enero de 2027", [3, 4]]);
  await despues.tocar("Mes anterior");
  assert.deepEqual(despues.sinAtender(), [26, 27, 28, 29, 30, 31]);
});

/** La hoja en el domingo 27, que atendia al abrir la ficha, con la hora elegida y la cita rechazada por la base. */
async function domingoRechazado(dias: number[] | null, alLeerDias: RespuestaFalsa, alAgendar = NO_ATIENDE) {
  const cal = await hoja({
    momento: "2026-12-22 10:00", dias,
    alPedir: ({ metodo, recurso }) => (recurso === "products_services" ? alLeerDias
      : recurso === "appointments" ? (metodo === "POST" ? alAgendar : { status: 200, body: [] }) : undefined),
  });
  await cal.tocar("27");
  await cal.tocar("9:00 AM - 10:00 AM");
  await cal.tocar("Confirmar y Agendar");
  return cal;
}

test("si la nota llega a lo que cabe, la hoja lo dice: el navegador corta lo demas sin avisar", async () => {
  const { escribirNota, tocar, horarios } = await hoja({ momento: "2026-12-28 08:00", dias: ENTRE_SEMANA });
  await tocar(horarios()[0]!);
  assert.equal(await escribirNota("x".repeat(999)), "");
  assert.match(await escribirNota("x".repeat(1000)), /1,000 letras/);
  assert.equal(await escribirNota("corta"), "");
});

test("si ya agendo muchas, dice cual tope es y la hora elegida se queda", async () => {
  const message = "Ya tienes 30 citas por venir con este vendedor.";
  const cal = await domingoRechazado(null, { status: 200, body: [] }, { status: 429, body: { code: "PT429", details: null, hint: null, message } });
  assert.equal(cal.alerta(), message);
  assert.equal(cal.confirmar(), true);
});

test("si dejo de atender ese dia con la hoja abierta, se dice por que y el dia se apaga", async () => {
  const cal = await domingoRechazado(null, { status: 200, body: [{ appointment_days: ENTRE_SEMANA }] });
  assert.deepEqual(cal.guardada(), ["2026-12-27", "09:00"]);
  assert.equal(cal.alerta(), "Ya no atiende los domingos. Elige otro día.");
  assert.deepEqual(cal.sinAtender(), [26, 27], "con sus dias de ahora");
  assert.deepEqual([cal.horarios(), cal.confirmar()], [[], false]);
  assert.match(cal.texto(), /No atiende los domingos/);
  assert.doesNotMatch(cal.texto(), /todavía no tiene horarios configurados/);
  // Al elegir otro se quita el aviso y se puede agendar.
  await cal.tocar("28");
  assert.equal(cal.alerta(), "");
  await cal.tocar("9:00 AM - 10:00 AM");
  assert.equal(cal.confirmar(), true);
});

test("si no se pueden volver a leer sus dias, al menos ese se apaga", async () => {
  const cal = await domingoRechazado([1, 7], FALLO);
  assert.equal(cal.alerta(), "Ya no atiende los domingos. Elige otro día.");
  assert.deepEqual(["27", "28"].map(cal.sePuedeTocar), [false, true]);
  assert.deepEqual(cal.sinAtender(), [22, 23, 24, 25, 26, 27, 29, 30, 31]);
});

const ELEGIDA = "4:00 PM - 5:00 PM";
const CAMBIO = "El vendedor cambió su horario y ya no atiende a esa hora.";
/** Lo que atiende ahora: de 9:00 a 14:00 en citas de hora y media, entre semana. */
const DE_AHORA = { appointment_start_time: "09:00:00", appointment_end_time: "14:00:00", appointment_duration_minutes: 90, appointment_days: ENTRE_SEMANA };
const TURNOS_DE_AHORA = ["9:00 AM - 10:30 AM", "10:30 AM - 12:00 PM", "12:00 PM - 1:30 PM"];

/** El jueves 24 a las 4 de la tarde, cuando la base ya solo acepta citas antes de las 13:00: `temprano`, lo que contesta a esas. */
async function tardeQueNoCabe(alLeer: () => RespuestaFalsa | Promise<RespuestaFalsa>, temprano?: RespuestaFalsa) {
  const cal = await hoja({
    momento: "2026-12-22 10:00", dias: null, tablas: { appointments: [{ id: "c1" }] },
    alPedir: ({ metodo, recurso, cuerpo }) => {
      if (recurso === "products_services") return alLeer();
      if (recurso !== "appointments") return undefined;
      if (metodo !== "POST") return { status: 200, body: [] };
      return (cuerpo as { appointment_start: string }).appointment_start < "13:00" ? temprano : NO_CABE;
    },
  });
  await cal.tocar("24");
  await cal.tocar(ELEGIDA);
  // Sin esperar al boton: puede que la base no conteste.
  void cal.soloTocar("Confirmar y Agendar");
  await cal.asentar();
  return cal;
}

test("si cambio su horario con la hoja abierta, se dice por que y salen sus horas de ahora", async () => {
  const cal = await tardeQueNoCabe(() => ({ status: 200, body: [DE_AHORA] }));
  assert.deepEqual(cal.guardada(), ["2026-12-24", "16:00"]);
  assert.equal(cal.alerta(), `${CAMBIO} Elige otra.`);
  assert.equal(cal.dia(), "24 de diciembre de 2026", "en el mismo dia");
  assert.deepEqual([cal.horarios(), cal.confirmar()], [TURNOS_DE_AHORA, false]);
  assert.deepEqual(cal.sinAtender(), [26, 27], "y con sus dias de ahora");
  assert.deepEqual([...new Set(cal.leidas())], ["eq.p1"]);
  // Al elegir otra se quita el aviso y se puede agendar.
  await cal.tocar("10:30 AM - 12:00 PM");
  assert.deepEqual([cal.alerta(), cal.confirmar()], ["", true]);
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.texto(), /¡Cita agendada!jueves,? 24 a las 10:30 AM/);
});

test("si volvio a su horario de antes mientras se leia, esa hora se ofrece otra vez y hay que elegirla", async () => {
  const cal = await tardeQueNoCabe(() => ({ status: 200, body: [{ ...DE_AHORA, appointment_end_time: "18:00:00", appointment_duration_minutes: 60 }] }));
  assert.equal(cal.alerta(), `${CAMBIO} Elige otra.`);
  assert.deepEqual([cal.horarios().includes(ELEGIDA), cal.confirmar()], [true, false]);
});

test("si con lo que atiende ahora ese dia ya no tiene horas, lo dice", async () => {
  const sinJueves = await tardeQueNoCabe(() => ({ status: 200, body: [{ ...DE_AHORA, appointment_days: [1, 2, 3] }] }));
  assert.match(sinJueves.texto(), /No atiende los jueves\. Elige otro día\./);
  assert.deepEqual([sinJueves.horarios(), sinJueves.confirmar()], [[], false]);
  const sinLlenar = await tardeQueNoCabe(() => ({ status: 200, body: [{ ...DE_AHORA, appointment_end_time: "09:00:00" }] }));
  assert.match(sinLlenar.texto(), /todavía no tiene horarios configurados/);
  assert.deepEqual([sinLlenar.horarios(), sinLlenar.confirmar()], [[], false]);
});

test("si no se pudo leer el horario nuevo, se dice y con el mismo boton se intenta otra vez", async () => {
  const colgada = () => new Promise<never>(() => {});
  for (const [sinRespuesta, reportado] of [[() => FALLO, true], [() => ({ status: 200, body: [] }), false], [colgada, false]] as const) {
    let alLeer: () => RespuestaFalsa | Promise<RespuestaFalsa> = sinRespuesta;
    const cal = await tardeQueNoCabe(() => alLeer());
    if (sinRespuesta === colgada) await cal.esperar();
    assert.equal(cal.alerta(), `${CAMBIO} No pudimos leer el nuevo: revisa tu conexión y vuelve a intentarlo.`);
    assert.equal(cal.confirmar(), true, "la hora sigue elegida");
    assert.equal(cal.reportados().includes("horario_de_citas"), reportado);
    alLeer = () => ({ status: 200, body: [DE_AHORA] });
    await cal.tocar("Confirmar y Agendar");
    assert.equal(cal.alerta(), `${CAMBIO} Elige otra.`);
    assert.deepEqual([cal.horarios(), cal.confirmar()], [TURNOS_DE_AHORA, false]);
  }
});

test("mientras se lee el horario nuevo no se puede tocar nada; si la hoja ya se cerro, se dice fuera de ella", async () => {
  let contestar = () => {};
  const espera = new Promise<RespuestaFalsa>((listo) => { contestar = () => listo({ status: 200, body: [DE_AHORA] }); });
  const cal = await tardeQueNoCabe(() => espera);
  assert.match(cal.texto(), /Agendando\.\.\./);
  assert.deepEqual([cal.alerta(), cal.confirmar(), cal.sePuedeTocar("23")], ["", false, false]);
  await cal.cerrar();
  contestar();
  await cal.asentar();
  assert.deepEqual(cal.fuera(), [`${CAMBIO} Elige otra.`]);
});

test("si dejo de atender ese dia y tambien cambio su horario, en otro dia salen sus horas de ahora", async () => {
  const cal = await domingoRechazado(null, { status: 200, body: [DE_AHORA] });
  assert.equal(cal.alerta(), "Ya no atiende los domingos. Elige otro día.");
  await cal.tocar("28");
  assert.deepEqual(cal.horarios(), TURNOS_DE_AHORA);
});

test("si ahora atiende de noche, la madrugada que ya no atiende es del dia en que empezo la jornada", async () => {
  const deNoche = { ...DE_AHORA, appointment_start_time: "20:00:00", appointment_end_time: "02:00:00", appointment_days: null };
  const cal = await tardeQueNoCabe(() => ({ status: 200, body: [deNoche] }), NO_ATIENDE);
  await cal.tocar(cal.horarios().find((nombre) => /^12:30 AM.*\(viernes/.test(nombre)) ?? "la madrugada del viernes");
  await cal.tocar("Confirmar y Agendar");
  assert.equal(cal.alerta(), "Ya no atiende los jueves. Elige otro día.");
});

const DURA_MENOS = "El vendedor cambió cuánto dura la cita: termina a las 9:30 AM.";
/** El jueves 24 a las 9:00, ofrecida hasta las 10:00. Lo que contesta la base al guardarla y, si hace falta, al buscarla. */
async function alasNueve(alGuardar: () => RespuestaFalsa | Promise<RespuestaFalsa>, alBuscar: RespuestaFalsa = { status: 200, body: [] }) {
  const columnas = new Set<string | null>();
  const cal = await hoja({
    momento: "2026-12-22 10:00", dias: null,
    alPedir: ({ metodo, recurso, url }) => {
      if (recurso === "products_services") return { status: 200, body: [{ ...DE_AHORA, appointment_duration_minutes: 30, appointment_days: null }] };
      if (recurso !== "appointments") return undefined;
      columnas.add(new URL(url).searchParams.get("select"));
      return metodo === "POST" ? alGuardar() : alBuscar;
    },
  });
  await cal.tocar("24");
  await cal.tocar("9:00 AM - 10:00 AM");
  void cal.soloTocar("Confirmar y Agendar");
  await cal.asentar();
  // La base de mentira contesta la hora de fin aunque no se le pida.
  assert.deepEqual([...columnas], ["appointment_end"]);
  return cal;
}
const guardadaHasta = (fin: string): RespuestaFalsa => ({ status: 201, body: { appointment_end: fin } });

test("si solo cambio cuanto dura, al agendar se dice a que hora termina y la hoja no se cierra sola", async () => {
  // Tambien si la respuesta se perdio y la cita aparece al buscarla.
  for (const [alGuardar, alBuscar] of [
    [guardadaHasta("09:30:00"), undefined], [FALLO, { status: 200, body: [{ appointment_end: "09:30:00" }] }],
  ] as const) {
    const cal = await alasNueve(() => alGuardar, alBuscar);
    assert.match(cal.anunciado(), new RegExp(`¡Cita agendada!jueves,? 24 a las 9:00 AM${DURA_MENOS}$`));
    await cal.esperar();
    assert.equal(cal.props.open, true, "se queda hasta que la lea");
    // Al volver a abrirla ya salen sus horas de ahora, sin la cita de antes.
    await cal.cerrarYAbrir();
    assert.doesNotMatch(cal.texto(), /¡Cita agendada!|cambió/);
    await cal.tocar("24");
    assert.deepEqual(cal.horarios().slice(0, 2), ["9:00 AM - 9:30 AM", "9:30 AM - 10:00 AM"]);
  }
});

test("si termina a la hora que se ofrecio, no se dice nada mas y se cierra a los 2 segundos", async () => {
  const cal = await alasNueve(() => guardadaHasta("10:00:00"));
  assert.match(cal.texto(), /¡Cita agendada!jueves,? 24 a las 9:00 AM$/);
  assert.deepEqual(cal.leidas(), [], "no hace falta volver a leer su horario");
  mock.timers.tick(2_000);
  assert.equal(cal.props.open, false);
});

test("si cambio cuanto dura y la hoja ya se cerro, se dice fuera de ella", async () => {
  let contestar = () => {};
  const espera = new Promise<RespuestaFalsa>((listo) => { contestar = () => listo(guardadaHasta("09:30:00")); });
  const cal = await alasNueve(() => espera);
  await cal.cerrar();
  contestar();
  await cal.asentar();
  assert.match(cal.fuera().join("|"), new RegExp(`^¡Cita agendada! jueves,? 24 a las 9:00 AM\\. ${DURA_MENOS}$`));
  assert.deepEqual(cal.duran(), [10_000], "son dos frases: 4 segundos no alcanzan para leerlas");
});

test("si ahora dura mas y choca con la cita que sigue, al decir que se ocupo salen ya sus horas de ahora", async () => {
  // Hay una de 10 a 11. La de las 9 cabe en una hora, y ya no en las dos que dura ahora.
  const cal = await hoja({
    momento: "2026-12-22 10:00", dias: null,
    rpc: { get_booked_ranges: () => ({ status: 200, body: [{ appointment_date: "2026-12-24", appointment_start: "10:00:00", appointment_end: "11:00:00" }] }) },
    alPedir: ({ metodo, recurso }) => {
      if (recurso === "products_services") return { status: 200, body: [{ ...DE_AHORA, appointment_end_time: "15:00:00", appointment_duration_minutes: 120, appointment_days: null }] };
      if (recurso !== "appointments") return undefined;
      return metodo === "POST" ? { status: 409, body: { code: "23505", message: "duplicate key value violates unique constraint" } } : { status: 200, body: [] };
    },
  });
  await cal.tocar("24");
  await cal.tocar("9:00 AM - 10:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.equal(cal.alerta(), "Ese horario acaba de ocuparse. Elige otro.");
  assert.deepEqual([cal.horarios(), cal.confirmar()], [["Ocupado", "11:00 AM - 1:00 PM", "1:00 PM - 3:00 PM"], false]);
});

test("con la hora ya elegida, el dia no se mueve solo aunque esa hora pase", async () => {
  const cal = await hoja({ momento: "2026-12-22 16:30", dias: ENTRE_SEMANA });
  await cal.tocar("5:00 PM - 6:00 PM");
  mock.timers.setTime(new Date("2026-12-22T17:01:00-06:00").getTime());
  await cal.asentar();
  assert.equal(cal.dia(), "22 de diciembre de 2026");
  await cal.tocar("Confirmar y Agendar");
  assert.equal(cal.alerta(), "Ese horario ya pasó. Elige otro.");
  assert.equal(cal.guardada(), undefined);
});

test("cerrada no pregunta nada a la base", async () => {
  const cal = await hoja({ momento: "2026-12-22 10:00", dias: null, abierta: false });
  assert.equal(cal.preguntas(), 0);
});

test("sin horario configurado lo dice al abrir, sin dar por lleno ningun dia", async () => {
  const cal = await hoja({ momento: "2026-12-22 10:00", dias: ENTRE_SEMANA, horario: ["09:00", "09:00", 60] });
  assert.match(cal.texto(), /todavía no tiene horarios configurados/);
  assert.doesNotMatch(cal.texto(), /No hay lugar/);
  assert.deepEqual([cal.preguntas(), cal.confirmar()], [0, false]);
});

test("despues de agendar abre otra vez en el primer dia con lugar", async () => {
  const cal = await hoja({ momento: "2026-12-22 10:00", dias: ENTRE_SEMANA, tablas: { appointments: [{ id: "c1" }] } });
  await cal.tocar("Mes siguiente");
  await cal.tocar("12");
  await cal.tocar("9:00 AM - 10:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.deepEqual(cal.guardada(), ["2027-01-12", "09:00"]);
  await cal.cerrarYAbrir();
  assert.deepEqual([cal.dia(), cal.confirmar()], ["22 de diciembre de 2026", false]);
});

test("la X se llama «Cerrar», y ella y las flechas de mes se tocan en 44 px", async () => {
  const cal = await hoja({ momento: "2026-12-22 10:00", dias: null });
  for (const nombre of ["Cerrar", "Mes anterior", "Mes siguiente"]) {
    const clases = String(cal.boton(nombre)?.props?.className).split(" ");
    assert.ok(clases.includes("h-11") && clases.includes("w-11"), `«${nombre}» mide menos de 44 px`);
  }
});
