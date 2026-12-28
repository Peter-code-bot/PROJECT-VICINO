/**
 * Citas y cupones usan el reloj de Puebla, corra el proceso donde corra.
 *
 * Una cita guarda el dia y la hora tal como se eligieron, en hora de Puebla, y
 * un cupon guarda el dia en que vence. Vercel corre en UTC, seis horas adelante:
 * sin convertir, a las 18:00 de Puebla la web ya cree que es mañana.
 *
 * Todo corre aqui con el proceso en UTC y el reloj fijo, en los archivos reales.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "./pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "./pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "./pruebas/supabase-falso";

process.env.TZ = "UTC";

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const SIN_PINTAR = () => null;

/** Corre `hacer` con el reloj puesto en esa fecha y hora de Puebla. */
async function aLas<T>(momento: string, hacer: () => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ["Date"], now: new Date(`${momento.replace(" ", "T")}:00-06:00`) });
  try {
    return await hacer();
  } finally {
    mock.timers.reset();
  }
}

/** Una cita como la devuelve la base. */
const cita = (fecha: string, inicio: string, fin: string, id = "c1") => ({
  id, appointment_date: fecha, appointment_start: `${inicio}:00`, appointment_end: `${fin}:00`,
  status: "confirmed", notes: null, buyer_id: COMPRA, seller_id: VENDE, created_at: "2026-12-20T18:00:00Z",
  products_services: null, buyer: { id: COMPRA, nombre: "Ana", foto: null }, seller: { id: VENDE, nombre: "Beto", foto: null },
});
const DE_LA_TARDE = cita("2026-12-22", "16:00", "17:00");
/** Termina a las 00:30 del dia siguiente. */
const DE_MEDIANOCHE = cita("2026-12-22", "23:30", "00:30");

async function cancelar(momento: string, status = "confirmed", fila = DE_LA_TARDE) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: COMPRA }, tablas: { appointments: [{ ...fila, status }] } });
  const releidas: string[] = [];
  const { cancelAppointment } = await cargarReal<{ cancelAppointment: (id: string) => Promise<{ ok: boolean; message?: string }> }>(
    "app/(marketplace)/citas/[id]/actions.ts",
    {
      stubs: {
        "@/lib/revalidate-session": { revalidatePath: async (ruta: string) => { releidas.push(ruta); } },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: {} },
      },
    },
  );
  const respuesta = await aLas(momento, () => cancelAppointment(DE_LA_TARDE.id));
  // Con o sin éxito, la lista y la cita se vuelven a leer: la pantalla ofrecía algo que ya cambió.
  assert.deepEqual(releidas, ["/citas", `/citas/${DE_LA_TARDE.id}`]);
  return { ...respuesta, escribio: peticiones.some(({ metodo }) => metodo === "PATCH") };
}

test("una cita se puede cancelar hasta la hora en que empieza", async () => {
  for (const momento of ["2026-12-22 10:00", "2026-12-22 15:59", "2026-12-21 18:30"]) {
    assert.deepEqual(await cancelar(momento), { ok: true, escribio: true }, momento);
  }
  // Mientras esta en curso no se le dice que ya paso.
  for (const [momento, message] of [
    ["2026-12-22 16:00", "Tu cita ya empezó: ya no se puede cancelar."],
    ["2026-12-22 17:00", "Tu cita ya empezó: ya no se puede cancelar."],
    ["2026-12-22 17:01", "No puedes cancelar una cita pasada"],
    ["2026-12-23 09:00", "No puedes cancelar una cita pasada"],
  ] as const) {
    assert.deepEqual(await cancelar(momento), { ok: false, message, escribio: false }, momento);
  }
  // La que termina despues de la medianoche sigue en curso al cambiar el dia.
  assert.equal((await cancelar("2026-12-23 00:10", "confirmed", DE_MEDIANOCHE)).message, "Tu cita ya empezó: ya no se puede cancelar.");
});

test("si la otra persona ya la canceló, o ya se completó, lo dice y no escribe nada", async () => {
  for (const [status, message] of [["cancelled", "La cita ya está cancelada"], ["completed", "No puedes cancelar una cita completada"]] as const) {
    assert.deepEqual(await cancelar("2026-12-22 10:00", status), { ok: false, message, escribio: false });
  }
});

/** El letrero del detalle y si ofrece cancelar. */
async function detalle(momento: string, fila = DE_LA_TARDE) {
  const BotonCancelar = () => createElement("button", null, "Cancelar cita");
  const { cliente } = crearSupabaseFalso({ usuario: { id: COMPRA }, tablas: { appointments: [fila] } });
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/citas/[id]/page.tsx", {
    stubs: {
      "next/navigation": { redirect: () => assert.fail("no deberia redirigir"), notFound: () => assert.fail("la cita existe") },
      "next/link": { default: ({ children }: { children?: unknown }) => children },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/ui/user-avatar": { UserAvatar: SIN_PINTAR },
      "@/components/shared/price-display": { PriceDisplay: SIN_PINTAR },
      "@/components/appointments/cancel-appointment-button": { CancelAppointmentButton: BotonCancelar },
    },
  });
  const html = await aLas(momento, async () => renderToStaticMarkup(await Pagina({ params: Promise.resolve({ id: fila.id }) })));
  return { letrero: /Próxima|Pasada/.exec(html)?.[0], cancelar: html.includes("Cancelar cita") };
}

test("el detalle dice «Pasada» cuando la cita ya termino en Puebla, y ofrece cancelar hasta que empieza", async () => {
  const proxima = { letrero: "Próxima", cancelar: true };
  const enCurso = { letrero: "Próxima", cancelar: false };
  const pasada = { letrero: "Pasada", cancelar: false };
  assert.deepEqual(await detalle("2026-12-22 11:01"), proxima);
  // Los mismos minutos que acepta cancelAppointment, en la prueba de arriba.
  assert.deepEqual(await detalle("2026-12-22 15:59"), proxima);
  assert.deepEqual(await detalle("2026-12-22 16:00"), enCurso);
  assert.deepEqual(await detalle("2026-12-22 17:00"), enCurso);
  assert.deepEqual(await detalle("2026-12-22 17:01"), pasada);
  // De noche, cuando en UTC ya es el dia siguiente.
  const nocturna = cita("2026-12-22", "22:00", "23:00");
  assert.deepEqual(await detalle("2026-12-22 18:00", nocturna), proxima);
  assert.deepEqual(await detalle("2026-12-22 23:01", nocturna), pasada);
  assert.deepEqual(await detalle("2026-12-23 00:01", nocturna), pasada);
});

/** «Mis citas» con esas citas, abierta en «Próximas». */
async function lista(momento: string, appointments: object[]): Promise<string> {
  const { CitasList } = await cargarReal<{ CitasList: ComponentType<Record<string, unknown>> }>("components/appointments/citas-list.tsx", {
    stubs: {
      "next/link": { default: ({ children }: { children?: unknown }) => children },
      "@/components/ui/user-avatar": { UserAvatar: SIN_PINTAR },
    },
  });
  return aLas(momento, async () => renderToStaticMarkup(createElement(CitasList, { appointments, currentUserId: COMPRA })));
}

/** En que pestaña de «Mis citas» queda una cita. */
const pestana = async (momento: string, fila: object) =>
  /(Próximas|Pasadas|Canceladas)<span[^>]*>1</.exec(await lista(momento, [fila]))?.[1];

/** Lo que se lee en «Próximas»: el dia de cada cita, en orden. Terminan a las 23:59 para que la de hoy siga ahi. */
async function proximas(momento: string): Promise<string[]> {
  const html = await lista(momento, ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-31"].map((dia) => cita(dia, "20:00", "23:59", dia)));
  return [...html.matchAll(/<li[\s\S]*?<\/li>/g)].map(([fila]) => /Hoy|Mañana|\b31 (?=(de )?dic)/.exec(fila)?.[0].trim() ?? fila);
}

test("«Hoy» y «Mañana» cambian a medianoche de Puebla", async () => {
  for (const momento of ["2026-12-22 09:00", "2026-12-22 18:00", "2026-12-22 23:59"]) {
    assert.deepEqual(await proximas(momento), ["Hoy", "Mañana", "31"], momento);
  }
  assert.deepEqual(await proximas("2026-12-23 00:00"), ["Hoy", "31"]);
});

/** Que dias pide «Citas esta semana» y el texto de cada cita. */
async function textosDeLaSemana(momento: string, filas: object[], rpc?: OpcionesSupabaseFalso["rpc"]) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: COMPRA }, tablas: { appointments: filas.map((fila) => ({ ...fila })) }, rpc });
  const pintor = pintorDeCliente();
  let alMontar: (() => void) | undefined;
  const { WeeklyAppointmentsWidget } = await cargarReal<{ WeeklyAppointmentsWidget: (props: object) => unknown }>("components/appointments/weekly-widget.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => void) => { alMontar ??= efecto; } },
      "@/lib/supabase/client": { createClient: () => cliente },
    },
  });
  const pintado = pintor.montar(WeeklyAppointmentsWidget, {});
  return aLas(momento, async () => {
    pintado.arbol();
    alMontar?.();
    // Sin citas que enseñar no pinta nada: no se espera para siempre.
    for (let i = 0; i < 20 && pintado.arbol() === null; i++) await new Promise((listo) => setImmediate(listo));
    const url = new URL(peticiones.find(({ recurso }) => recurso === "appointments")?.url ?? "");
    return { dias: url.searchParams.getAll("appointment_date"), textos: buscarElementos(pintado.arbol(), "li").map((fila) => textoDe(fila)) };
  });
}

/** Que dias pide y que citas marca como pasadas. */
async function semana(momento: string, filas = [DE_LA_TARDE, cita("2026-12-22", "20:00", "21:00", "noche")]) {
  const { dias, textos } = await textosDeLaSemana(momento, filas);
  return { dias, pasadas: textos.map((texto) => texto.includes("(Pasada)")) };
}

test("«Citas esta semana» no desaparece si no se pudieron leer: lo dice y se reporta", async () => {
  const { cliente } = crearSupabaseFalso({ usuario: { id: COMPRA }, errores: { appointments: { status: 500, body: { code: "57014", message: "corte" } } } });
  const pintor = pintorDeCliente();
  const reportadas: unknown[] = [];
  let alMontar: (() => void) | undefined;
  const { WeeklyAppointmentsWidget } = await cargarReal<{ WeeklyAppointmentsWidget: (props: object) => unknown }>("components/appointments/weekly-widget.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => void) => { alMontar ??= efecto; } },
      "@/lib/supabase/client": { createClient: () => cliente },
      "@/lib/observability/reportar": { reportarError: (_: unknown, contexto: { tags: object }) => void reportadas.push(contexto.tags) },
    },
  });
  const pintado = pintor.montar(WeeklyAppointmentsWidget, {});
  pintado.arbol();
  alMontar?.();
  for (let i = 0; i < 20 && pintado.arbol() === null; i++) await new Promise((listo) => setImmediate(listo));
  assert.match(textoDe(pintado.arbol()), /No pudimos cargar tus citas\..*Ver todas mis citas/);
  assert.deepEqual(reportadas, [{ action: "citas_de_la_semana" }]);
});

test("«Citas esta semana» dice que cita es aunque la publicacion este en pausa", async () => {
  const oculta = { cita_id: DE_LA_TARDE.id, titulo: "Corte de prueba", ubicacion: null };
  const { textos } = await textosDeLaSemana("2026-12-22 09:00", [DE_LA_TARDE], { publicaciones_de_mis_citas: () => ({ status: 200, body: [oculta] }) });
  assert.equal(textos.length, 1);
  assert.match(textos[0] ?? "", /Corte de prueba/);
});

test("«Citas esta semana» pide los dias de Puebla y marca lo que ya paso", async () => {
  // Desde ayer, por la que empezo anoche y sigue en curso.
  const dias = ["gte.2026-12-21", "lte.2026-12-29"];
  assert.deepEqual(await semana("2026-12-22 15:59"), { dias, pasadas: [false, false] });
  assert.deepEqual(await semana("2026-12-22 16:30"), { dias, pasadas: [false, false] });
  assert.deepEqual(await semana("2026-12-22 18:00"), { dias, pasadas: [true, false] });
  assert.deepEqual(await semana("2026-12-22 23:59"), { dias, pasadas: [true, true] });
});

test("«Citas esta semana» enseña ocho, y las de ayer que ya terminaron no les quitan el lugar", async () => {
  const seguidas = (dia: string, cuantas: number) =>
    Array.from({ length: cuantas }, (_, i) => cita(dia, `${10 + i}:00`, `${10 + i}:50`, `${dia}-${i}`));
  const { pasadas } = await semana("2026-12-22 09:00", [...seguidas("2026-12-21", 8), ...seguidas("2026-12-22", 10)]);
  assert.deepEqual(pasadas, Array(8).fill(false));
});

// La misma regla en las tres pantallas: pasa cuando termina.
const EN_CURSO = { lista: "Próximas", widget: [false], detalle: { letrero: "Próxima", cancelar: false } };
const TERMINADA = { lista: "Pasadas", widget: [true], detalle: { letrero: "Pasada", cancelar: false } };
for (const [momento, fila, esperado] of [
  ["2026-12-22 16:30", DE_LA_TARDE, EN_CURSO],
  ["2026-12-22 17:01", DE_LA_TARDE, TERMINADA],
  ["2026-12-22 23:29", DE_MEDIANOCHE, { ...EN_CURSO, detalle: { letrero: "Próxima", cancelar: true } }],
  ["2026-12-22 23:45", DE_MEDIANOCHE, EN_CURSO],
  ["2026-12-23 00:10", DE_MEDIANOCHE, EN_CURSO],
  ["2026-12-23 00:30", DE_MEDIANOCHE, EN_CURSO],
  // Terminada y de ayer: el widget ya no la enseña.
  ["2026-12-23 00:31", DE_MEDIANOCHE, { ...TERMINADA, widget: [] }],
] as const) {
  const horario = `${fila.appointment_start.slice(0, 5)} a ${fila.appointment_end.slice(0, 5)}`;
  test(`la cita del 22 de ${horario}, vista el ${momento}, en la lista, el widget y el detalle`, async () => {
    const { pasadas } = await semana(momento, [fila]);
    assert.deepEqual({ lista: await pestana(momento, fila), widget: pasadas, detalle: await detalle(momento, fila) }, esperado);
  });
}

test("en «Mis citas» la completada va en «Pasadas» y la cancelada en «Canceladas», a la hora que sea", async () => {
  for (const momento of ["2026-12-22 10:00", "2026-12-22 16:30", "2026-12-23 09:00"]) {
    assert.equal(await pestana(momento, { ...DE_LA_TARDE, status: "completed" }), "Pasadas", momento);
    assert.equal(await pestana(momento, { ...DE_LA_TARDE, status: "cancelled" }), "Canceladas", momento);
  }
});

/** El agendador abierto, con un servicio de 9:00 a 21:00 en turnos de una hora. */
async function agendador() {
  const { cliente } = crearSupabaseFalso({ usuario: { id: COMPRA }, rpc: { get_booked_ranges: () => ({ status: 200, body: [] }) } });
  const pintor = pintorDeCliente();
  let efectos: Array<() => unknown> = [];
  const { AppointmentScheduler } = await cargarReal<{ AppointmentScheduler: (props: object) => unknown }>("components/product/appointment-scheduler.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => unknown) => { efectos.push(efecto); } },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
      "@/lib/supabase/client": { createClient: () => cliente },
      "@/app/(marketplace)/chat/actions": { avisarCitaEnChat: async () => ({}) },
    },
  });
  const pintado = pintor.montar(AppointmentScheduler, {
    open: true, onClose: () => {},
    product: {
      id: "p1", titulo: "Corte", creador_id: VENDE,
      appointment_start_time: "09:00", appointment_end_time: "21:00", appointment_duration_minutes: 60,
    },
  });
  const boton = (nombre: string) => buscarElementos(pintado.arbol(), "button")
    .find((b) => textoDe(b) === nombre || b.props?.["aria-label"] === nombre);
  return {
    seOfrece: (dia: string) => boton(dia)?.props?.disabled === false,
    /** Avanza un mes; false si ya no se puede. */
    mesSiguiente: () => {
      const { disabled, onClick } = boton("Mes siguiente")?.props ?? {};
      if (disabled === false) (onClick as () => void)();
      return disabled === false;
    },
    /** Toca el dia y espera a su lista de ocupados: sin ella no hay horarios. */
    elegir: async (dia: string) => {
      await pintado.tocar(dia);
      efectos = [];
      pintado.arbol();
      for (const efecto of efectos) efecto();
      for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo));
    },
    horarios: () => pintado.botones().filter((nombre) => /^\d+:\d\d (AM|PM) - /.test(nombre)),
    texto: () => textoDe(pintado.arbol()),
  };
}

test("se puede agendar para hoy hasta la medianoche de Puebla", async () => {
  for (const momento of ["2026-12-22 09:00", "2026-12-22 18:00", "2026-12-22 23:59"]) {
    await aLas(momento, async () => {
      const cal = await agendador();
      assert.deepEqual(["21", "22", "23"].map(cal.seOfrece), [false, true, true], momento);
    });
  }
  await aLas("2026-12-23 00:00", async () => {
    const cal = await agendador();
    assert.deepEqual(["22", "23"].map(cal.seOfrece), [false, true]);
  });
});

test("el calendario abre en el mes de Puebla, no en el del telefono", async () => {
  // El 31 a las 6 de la tarde, en UTC ya es enero.
  for (const [momento, mes, hoy] of [["2026-12-31 18:00", "diciembre", "31"], ["2027-01-01 00:00", "enero", "1"]] as const) {
    await aLas(momento, async () => {
      const cal = await agendador();
      assert.match(cal.texto(), new RegExp(`${mes} de 202[67]`), momento);
      assert.equal(cal.seOfrece(hoy), true, momento);
    });
  }
});

test("se agenda de hoy a 180 dias, contados en Puebla", async () => {
  // El 22 de diciembre mas 180 dias es el 20 de junio. A las 18:00, en UTC ya es 23.
  for (const momento of ["2026-12-22 09:00", "2026-12-22 18:00"]) {
    await aLas(momento, async () => {
      const cal = await agendador();
      assert.equal(cal.seOfrece("Mes anterior"), false, "antes de este mes no hay nada que agendar");
      let meses = 0;
      while (meses < 12 && cal.mesSiguiente()) meses++;
      assert.match(cal.texto(), /junio de 2027/, momento);
      assert.equal(cal.seOfrece("Mes anterior"), true);
      assert.deepEqual(["19", "20", "21", "30"].map(cal.seOfrece), [true, true, false, false], momento);
    });
  }
});

test("para hoy solo se ofrecen las horas que faltan", async () => {
  await aLas("2026-12-22 18:30", async () => {
    const cal = await agendador();
    await cal.elegir("22");
    assert.deepEqual(cal.horarios(), ["7:00 PM - 8:00 PM", "8:00 PM - 9:00 PM"]);
    await cal.elegir("23");
    assert.equal(cal.horarios().length, 12, "mañana sigue con todo su horario");
  });
  await aLas("2026-12-22 21:30", async () => {
    const cal = await agendador();
    await cal.elegir("22");
    assert.deepEqual(cal.horarios(), []);
    assert.match(cal.texto(), /Ya no quedan horarios para hoy/);
    assert.doesNotMatch(cal.texto(), /no tiene horarios configurados/);
  });
});

/** Si la ficha enseña un cupon que vence el dia que se eligio (la base guarda su medianoche UTC). */
async function cuponVigente(momento: string, vence: string | null): Promise<boolean> {
  const filtros: string[] = [];
  const consulta = (tabla: string, data: unknown): object => {
    const respuesta = Promise.resolve({ data, error: null });
    const cadena: object = new Proxy({}, {
      get: (_objetivo, metodo) => {
        if (metodo === "then") return respuesta.then.bind(respuesta);
        return (valor: string) => {
          if (tabla === "coupons" && metodo === "or") filtros.push(valor);
          return cadena;
        };
      },
    });
    return cadena;
  };
  const publicacion = {
    id: "p1", creador_id: VENDE, titulo: "Pan", slug: "pan", categoria: "comida", tipo: "producto", estatus: "disponible",
    created_at: "2026-12-01T12:00:00Z", profiles: { id: VENDE, nombre: "Beto" },
    product_categories: [{ is_primary: true, categories: { slug: "comida", nombre: "Comida" } }],
  };
  const { default: Ficha } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/[categoria]/[slug]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": {},
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: COMPRA } }, error: null }) },
          from: (tabla: string) => consulta(tabla, tabla === "products_services" ? publicacion : null),
        }),
      },
      "@/lib/supabase/admin": { createAdminClient: () => ({}) },
      "@/lib/geo/ubicacion-publica-servidor": {
        leerUbicacionPublica: async () => ({ estado: "ok", ubicacion: { disponible: false, precision: "aproximada", revision: null, decimales: 2 } }),
      },
      "@/lib/reviews/read": { readSellerReviews: async () => ({ reviews: [], summary: null, own_local_review: null }) },
    },
    aislarEntrada: {
      reales: [
        "react", "@vicino/shared", "@/lib/public-product", "@/lib/geo/ubicacion-publica", "@/lib/navigation/ruta-de-ficha",
        "@/lib/auth/acceso-invitado", "@/lib/og-image", "@/lib/comunidades/eventos/hora-puebla",
      ],
    },
  });
  await aLas(momento, () => Ficha({ params: Promise.resolve({ categoria: "comida", slug: "pan" }) }));

  // El filtro tal como lo lee PostgREST: basta con que se cumpla una de las dos.
  const partes = /^fecha_expiracion\.is\.null,fecha_expiracion\.(gte?)\.(.+)$/.exec(filtros[0] ?? "");
  assert.ok(partes, `la ficha ya no filtra los cupones por su vencimiento: ${filtros[0]}`);
  if (vence === null) return true;
  const guardado = Date.parse(`${vence}T00:00:00Z`);
  const limite = Date.parse(partes[2] ?? "");
  return partes[1] === "gte" ? guardado >= limite : guardado > limite;
}

test("un cupon sirve todo el dia que se eligio, hasta la medianoche de Puebla", async () => {
  for (const momento of ["2026-12-30 18:00", "2026-12-31 00:00", "2026-12-31 12:00", "2026-12-31 18:00", "2026-12-31 23:59"]) {
    assert.equal(await cuponVigente(momento, "2026-12-31"), true, momento);
  }
  assert.equal(await cuponVigente("2027-01-01 00:00", "2026-12-31"), false);
  assert.equal(await cuponVigente("2027-01-01 00:00", null), true, "sin fecha no vence");
});
