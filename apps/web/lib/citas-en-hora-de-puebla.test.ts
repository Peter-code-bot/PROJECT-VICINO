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
import { crearSupabaseFalso } from "./pruebas/supabase-falso";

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

async function cancelar(momento: string) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: COMPRA }, tablas: { appointments: [DE_LA_TARDE] } });
  const { cancelAppointment } = await cargarReal<{ cancelAppointment: (id: string) => Promise<{ ok: boolean; message?: string }> }>(
    "app/(marketplace)/citas/[id]/actions.ts",
    {
      stubs: {
        "@/lib/revalidate-session": { revalidatePath: async () => {} },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: {} },
      },
    },
  );
  const respuesta = await aLas(momento, () => cancelAppointment(DE_LA_TARDE.id));
  return { ...respuesta, escribio: peticiones.some(({ metodo }) => metodo === "PATCH") };
}

test("una cita se puede cancelar hasta la hora en que empieza", async () => {
  for (const momento of ["2026-12-22 10:00", "2026-12-22 15:59", "2026-12-21 18:30"]) {
    assert.deepEqual(await cancelar(momento), { ok: true, escribio: true }, momento);
  }
  for (const momento of ["2026-12-22 16:00", "2026-12-22 23:59", "2026-12-23 09:00"]) {
    assert.deepEqual(await cancelar(momento), { ok: false, message: "No puedes cancelar una cita pasada", escribio: false }, momento);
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
  return { letrero: /Próxima|Vencida/.exec(html)?.[0], cancelar: html.includes("Cancelar cita") };
}

test("el detalle dice «Vencida» cuando la cita ya termino en Puebla", async () => {
  const proxima = { letrero: "Próxima", cancelar: true };
  const vencida = { letrero: "Vencida", cancelar: false };
  assert.deepEqual(await detalle("2026-12-22 11:01"), proxima);
  assert.deepEqual(await detalle("2026-12-22 17:00"), proxima);
  assert.deepEqual(await detalle("2026-12-22 17:01"), vencida);
  // De noche, cuando en UTC ya es el dia siguiente.
  const nocturna = cita("2026-12-22", "22:00", "23:00");
  assert.deepEqual(await detalle("2026-12-22 18:00", nocturna), proxima);
  assert.deepEqual(await detalle("2026-12-22 23:01", nocturna), vencida);
  assert.deepEqual(await detalle("2026-12-23 00:01", nocturna), vencida);
});

/** Lo que se lee en «Próximas»: el dia de cada cita, en orden. */
async function proximas(momento: string): Promise<string[]> {
  const { CitasList } = await cargarReal<{ CitasList: ComponentType<Record<string, unknown>> }>("components/appointments/citas-list.tsx", {
    stubs: {
      "next/link": { default: ({ children }: { children?: unknown }) => children },
      "@/components/ui/user-avatar": { UserAvatar: SIN_PINTAR },
    },
  });
  const appointments = [
    cita("2026-12-21", "20:00", "21:00", "ayer"), cita("2026-12-22", "20:00", "21:00", "hoy"),
    cita("2026-12-23", "20:00", "21:00", "manana"), cita("2026-12-31", "20:00", "21:00", "fin"),
  ];
  const html = await aLas(momento, async () => renderToStaticMarkup(createElement(CitasList, { appointments, currentUserId: COMPRA })));
  return [...html.matchAll(/<li[\s\S]*?<\/li>/g)].map(([fila]) => /Hoy|Mañana|\b31 (?=(de )?dic)/.exec(fila)?.[0].trim() ?? fila);
}

test("«Hoy» y «Mañana» cambian a medianoche de Puebla", async () => {
  for (const momento of ["2026-12-22 09:00", "2026-12-22 18:00", "2026-12-22 23:59"]) {
    assert.deepEqual(await proximas(momento), ["Hoy", "Mañana", "31"], momento);
  }
  assert.deepEqual(await proximas("2026-12-23 00:00"), ["Hoy", "31"]);
});

/** Que dias pide «Citas esta semana» y que citas marca como vencidas. */
async function semana(momento: string) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: COMPRA },
    tablas: { appointments: [cita("2026-12-22", "16:00", "17:00", "tarde"), cita("2026-12-22", "20:00", "21:00", "noche")] },
  });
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
    while (pintado.arbol() === null) await new Promise((listo) => setImmediate(listo));
    const url = new URL(peticiones.find(({ recurso }) => recurso === "appointments")?.url ?? "");
    return {
      dias: url.searchParams.getAll("appointment_date"),
      vencidas: buscarElementos(pintado.arbol(), "li").map((fila) => textoDe(fila).includes("(Vencida)")),
    };
  });
}

test("«Citas esta semana» pide los dias de Puebla y marca lo que ya paso", async () => {
  const dias = ["gte.2026-12-22", "lte.2026-12-29"];
  assert.deepEqual(await semana("2026-12-22 15:59"), { dias, vencidas: [false, false] });
  assert.deepEqual(await semana("2026-12-22 18:00"), { dias, vencidas: [true, false] });
  assert.deepEqual(await semana("2026-12-22 23:59"), { dias, vencidas: [true, true] });
});

/** El agendador abierto, con un servicio de 9:00 a 21:00 en turnos de una hora. */
async function agendador() {
  const pintor = pintorDeCliente();
  const { AppointmentScheduler } = await cargarReal<{ AppointmentScheduler: (props: object) => unknown }>("components/product/appointment-scheduler.tsx", {
    stubs: {
      react: pintor.react,
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
      "@/lib/supabase/client": { createClient: () => crearSupabaseFalso({ usuario: { id: COMPRA } }).cliente },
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
  const boton = (nombre: string) => buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b) === nombre);
  return {
    seOfrece: (dia: string) => boton(dia)?.props?.disabled === false,
    elegir: (dia: string) => pintado.tocar(dia),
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
