/**
 * Los avisos de una cita, en los archivos reales:
 *
 *   - quien cancela no deja plantada a la otra persona: le llega un aviso en
 *     la campana y un mensaje en el chat, que es el que suena en el telefono;
 *   - el agendador enseña los horarios que ya aparto otra persona;
 *   - «Confirmar y Agendar» siempre contesta algo, tambien sin sesion;
 *   - la cita de madrugada se guarda en su dia, y no se ofrece lo que se cruza con otra.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { getNotificationHref } from "./notificaciones/destino";
import { buscarElementos, cargarReal, sentryEspia } from "./pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "./pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso, type RespuestaFalsa } from "./pruebas/supabase-falso";

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const CHAT = "00000000-0000-4000-8000-00000000000c";
const CITA = {
  id: "00000000-0000-4000-8000-00000000000d", buyer_id: COMPRA, seller_id: VENDE, status: "confirmed",
  appointment_date: "2099-12-24", appointment_start: "16:00:00", products_services: { titulo: "Corte de pelo" },
};
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo de prueba" } };

/** Cancela la cita como `quien` y junta lo que se escribio, con cada cliente. */
async function cancelar(quien: string, fallan: { cita?: boolean; campana?: boolean; mensaje?: boolean } = {}, chats = [{ id: CHAT }]) {
  const sesion = crearSupabaseFalso({
    usuario: { id: quien },
    tablas: { appointments: [CITA], chats, messages: [{ id: "m1" }] },
    errores: fallan.mensaje ? { messages: FALLO } : {},
  });
  const sinCancelar = crearSupabaseFalso({ usuario: { id: quien }, errores: { appointments: FALLO } }).cliente;
  const servicio = crearSupabaseFalso({ usuario: null, errores: fallan.campana ? { notifications: FALLO } : {} });
  const sentry = sentryEspia();
  const { cancelAppointment } = await cargarReal<{ cancelAppointment: (id: string) => Promise<{ ok: boolean; message?: string }> }>(
    "app/(marketplace)/citas/[id]/actions.ts",
    {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/revalidate-session": { revalidatePath: async () => {} },
        "@/lib/supabase/server": {
          createClient: async () => !fallan.cita ? sesion.cliente : {
            ...sesion.cliente,
            from: (tabla: string) => ({
              select: (columnas: string) => sesion.cliente.from(tabla).select(columnas),
              update: (fila: object) => sinCancelar.from(tabla).update(fila),
            }),
          },
        },
        "@/lib/supabase/admin": { createAdminClient: () => servicio.cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: {} },
      },
    },
  );
  const respuesta = await cancelAppointment(CITA.id);
  const escrito = (peticiones: typeof sesion.peticiones, tabla: string) =>
    peticiones.filter(({ metodo, recurso }) => metodo === "POST" && recurso === tabla).map(({ cuerpo }) => cuerpo as Record<string, unknown>);
  return {
    respuesta, sentry,
    campana: escrito(servicio.peticiones, "notifications"),
    mensajes: escrito(sesion.peticiones, "messages"),
    buscoElChat: sesion.peticiones.find(({ recurso }) => recurso === "chats")?.url ?? "",
  };
}

test("quien cancela una cita le avisa a la otra persona, en la campana y en el chat", async () => {
  for (const [quien, otra] of [[COMPRA, VENDE], [VENDE, COMPRA]] as const) {
    const { respuesta, campana, mensajes, buscoElChat } = await cancelar(quien);
    assert.deepEqual(respuesta, { ok: true });

    assert.equal(campana.length, 1);
    assert.equal(campana[0]?.user_id, otra);
    assert.equal(campana[0]?.tipo, "cita_cancelada");
    assert.match(String(campana[0]?.mensaje), /Corte de pelo.*24\/12.*4:00 PM/);
    assert.equal(getNotificationHref("cita_cancelada", campana[0]?.data as Record<string, unknown>), `/citas/${CITA.id}`);

    assert.equal(mensajes.length, 1);
    assert.deepEqual([mensajes[0]?.chat_id, mensajes[0]?.autor_id], [CHAT, quien]);
    assert.match(String(mensajes[0]?.texto), /Cancelé la cita.*Corte de pelo.*24\/12.*4:00 PM/);
    // El chat de la pareja pudo abrirlo cualquiera de las dos.
    const filtro = decodeURIComponent(buscoElChat);
    assert.ok(filtro.includes(`comprador_id.eq.${COMPRA},vendedor_id.eq.${VENDE}`), filtro);
    assert.ok(filtro.includes(`comprador_id.eq.${VENDE},vendedor_id.eq.${COMPRA}`), filtro);
  }
});

test("un aviso que falla no deshace la cancelacion ni se lleva al otro aviso", async () => {
  const sinCampana = await cancelar(COMPRA, { campana: true });
  assert.deepEqual(sinCampana.respuesta, { ok: true });
  assert.equal(sinCampana.mensajes.length, 1);
  assert.equal(sinCampana.sentry.captureException.llamadas.length, 1, "alguien tiene que enterarse de que no se aviso");

  const sinMensaje = await cancelar(COMPRA, { mensaje: true });
  assert.deepEqual(sinMensaje.respuesta, { ok: true });
  assert.equal(sinMensaje.campana.length, 1);

  const sinChat = await cancelar(COMPRA, {}, []);
  assert.deepEqual(sinChat.respuesta, { ok: true });
  assert.deepEqual([sinChat.campana.length, sinChat.mensajes.length], [1, 0]);
});

test("si la cita no se cancelo, no se avisa", async () => {
  const { respuesta, campana, mensajes } = await cancelar(COMPRA, { cita: true });
  assert.equal(respuesta.ok, false);
  assert.deepEqual([campana.length, mensajes.length], [0, 0]);
});

/** Lo que contesta get_booked_ranges: los ratos apartados del dia pedido, el anterior y el siguiente. */
const apartado = (dia: string, inicio: string, fin: string) =>
  ({ appointment_date: dia, appointment_start: `${inicio}:00`, appointment_end: `${fin}:00` });
const elDia = (cuerpo: unknown) => (cuerpo as { p_date: string }).p_date;

/** El agendador abierto, con un servicio de 9:00 a 13:00 en turnos de una hora. */
async function agendador(
  { getUser, avisar = async () => ({}), horario = ["09:00", "13:00", 60], ...opciones }: Partial<OpcionesSupabaseFalso> & {
    getUser?: () => Promise<unknown>; avisar?: (cita: object) => Promise<object>;
    horario?: [abre: string, cierra: string, minutos: number];
  },
  dia?: string,
) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: COMPRA }, rpc: { get_booked_ranges: () => ({ status: 200, body: [] }) }, ...opciones,
  });
  const pintor = pintorDeCliente();
  let efectos: Array<{ hacer: () => unknown; deps: unknown[]; limpiar?: unknown }> = [];
  const pendientes: Array<{ hacer: () => unknown; deps: unknown[] }> = [];
  let turno = 0;
  let cierre: { hacer: () => void; plazo: number } | undefined;
  const avisos: string[][] = [];
  const { AppointmentScheduler } = await cargarReal<{ AppointmentScheduler: (props: object) => unknown }>("components/product/appointment-scheduler.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (hacer: () => unknown, deps: unknown[]) => { pendientes[turno++] = { hacer, deps }; } },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
      "@/lib/supabase/client": {
        createClient: () => (getUser ? { ...cliente, auth: { getUser } } : cliente),
      },
      "@/app/(marketplace)/chat/actions": { avisarCitaEnChat: avisar },
      sonner: { toast: {
        success: (titulo: string, { description }: { description: string }) => { avisos.push([titulo, description]); },
        error: (titulo: string) => { avisos.push([titulo]); },
      } },
    },
    globales: {
      console: { ...console, error: () => {}, warn: () => {} },
      setTimeout: (hacer: () => void, plazo: number) => { cierre = { hacer, plazo }; return 1; },
      clearTimeout: () => { cierre = undefined; },
    },
  });
  const props = {
    open: true, onClose: () => { props.open = false; },
    product: {
      id: "p1", titulo: "Corte de pelo", creador_id: VENDE,
      appointment_start_time: horario[0], appointment_end_time: horario[1], appointment_duration_minutes: horario[2],
    },
  };
  const pintado = pintor.montar(AppointmentScheduler, props);
  // Sin dia, el 15 del mes que viene: no ha pasado, corra cuando corra la prueba.
  if (!dia) {
    const flechas = buscarElementos(pintado.arbol(), "button").filter((b) => textoDe(b) === "");
    (flechas.at(-1)?.props?.onClick as () => void)();
  }
  await pintado.tocar(dia ?? "15");
  /** Pinta y corre los efectos como React: si cambian sus dependencias, y antes la limpieza del anterior. */
  const asentar = () => {
    turno = 0;
    pintado.arbol();
    efectos = pendientes.slice(0, turno).map((nuevo, i) => {
      const antes = efectos[i];
      if (antes?.deps.every((dep, j) => Object.is(dep, nuevo.deps[j]))) return antes;
      (antes?.limpiar as (() => void) | undefined)?.();
      return { ...nuevo, limpiar: nuevo.hacer() };
    });
  };
  asentar();
  for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo));
  return {
    horarios: () => pintado.botones().filter((nombre) => /Ocupado|^\d+:\d\d (AM|PM) - /.test(nombre)),
    tocar: (nombre: string) => pintado.tocar(nombre),
    alerta: () => buscarElementos(pintado.arbol(), "p").filter((p) => p.props?.role === "alert").map(textoDe).join(""),
    texto: () => textoDe(pintado.arbol()),
    confirmar: () => buscarElementos(pintado.arbol(), "button").find((b) => /Agendar|Agendando/.test(textoDe(b)))?.props?.disabled,
    desactivado: (boton: string) => buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b) === boton)?.props?.disabled,
    asentar,
    /** Los avisos que salieron fuera de la hoja. */
    avisos: () => avisos,
    /** Se fue a otra pagina: React corre las limpiezas de todos los efectos. */
    desmontar: () => efectos.forEach((efecto) => (efecto.limpiar as (() => void) | undefined)?.()),
    /** El cierre automatico que esta en marcha, si lo hay. */
    cierre: () => cierre,
    abierta: () => props.open,
    abrir: () => { props.open = true; asentar(); },
    // La X es el primer boton sin texto; los otros son las flechas del mes.
    cerrar: () => {
      (buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b) === "")?.props?.onClick as () => void)();
      asentar();
    },
    agendo: () => peticiones.some(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments"),
    citas: () => peticiones.filter(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments").length,
    /** Dia, inicio y fin de la cita que se mando guardar. */
    guardada: () => {
      const cita = peticiones.find(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments")?.cuerpo as Record<string, string>;
      return [cita.appointment_date, cita.appointment_start, cita.appointment_end];
    },
  };
}

test("los horarios que aparto otra persona salen ocupados", async () => {
  // La tabla solo deja leer las citas propias: los horarios de los demas los da get_booked_ranges.
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo), "10:00", "11:00")] }) } });
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
});

test("si alguien aparta el horario mientras tanto, se dice y deja de ofrecerse", async () => {
  const cal = await agendador({ errores: { appointments: { status: 409, body: { code: "23505", message: "duplicate key" } } } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.alerta(), /Ese horario acaba de ocuparse/);
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
  assert.equal(cal.confirmar(), true, "sin horario elegido no se puede confirmar");
  await cal.tocar("11:00 AM - 12:00 PM");
  assert.equal(cal.confirmar(), false, "con otro horario, si");
});

test("sin sesion o sin conexion, «Confirmar y Agendar» lo dice y se puede volver a intentar", async () => {
  const sinConexion = async () => { throw new Error("sin conexion"); };
  for (const opciones of [{ usuario: null }, { getUser: sinConexion }]) {
    const cal = await agendador(opciones);
    await cal.tocar("10:00 AM - 11:00 AM");
    await cal.tocar("Confirmar y Agendar");
    assert.match(cal.alerta(), /No pudimos comprobar tu sesión/);
    assert.equal(cal.confirmar(), false);
    assert.equal(cal.agendo(), false);
  }
});

test("mientras se guarda no se puede confirmar otra vez ni cambiar de dia ni de hora", async () => {
  let entrar = () => {};
  const sesion = new Promise((listo) => { entrar = () => listo({ data: { user: { id: COMPRA } } }); });
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] }, getUser: () => sesion });
  await cal.tocar("10:00 AM - 11:00 AM");
  const enCurso = cal.tocar("Confirmar y Agendar");
  assert.deepEqual([cal.confirmar(), cal.desactivado("16"), cal.desactivado("11:00 AM - 12:00 PM")], [true, true, true]);
  entrar();
  await enCurso;
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00/);
});

test("el exito sale en cuanto la cita queda guardada, sin esperar al mensaje del chat", async () => {
  // Con mala red esa llamada puede no terminar, y la cita ya existe.
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] }, avisar: () => new Promise<object>(() => {}) });
  await cal.tocar("10:00 AM - 11:00 AM");
  void cal.tocar("Confirmar y Agendar");
  for (let i = 0; i < 40; i++) await new Promise((listo) => setImmediate(listo));
  assert.equal(cal.agendo(), true);
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00/);
});

test("despues de una cita la hoja se cierra sola y queda lista para otra", async () => {
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } });
  assert.equal(cal.cierre(), undefined);
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  cal.asentar();
  assert.equal(cal.cierre()?.plazo, 2000);
  cal.cierre()?.hacer();
  assert.equal(cal.abierta(), false);
  // Antes, al abrirla de nuevo seguia diciendo «¡Cita agendada!».
  cal.abrir();
  assert.doesNotMatch(cal.texto(), /¡Cita agendada!/);
  assert.deepEqual([cal.horarios(), cal.confirmar()], [[], true], "hay que elegir dia y hora otra vez");
});

test("cerrarla antes quita el cierre automatico: no cierra la que se abra despues", async () => {
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  cal.asentar();
  cal.cerrar();
  cal.abrir();
  assert.deepEqual([cal.abierta(), cal.cierre()], [true, undefined]);
});

test("si se cierra mientras se guarda, al volver sigue ahi: no se agendan dos", async () => {
  let entrar = () => {};
  const sesion = new Promise((listo) => { entrar = () => listo({ data: { user: { id: COMPRA } } }); });
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] }, getUser: () => sesion });
  await cal.tocar("10:00 AM - 11:00 AM");
  const enCurso = cal.tocar("Confirmar y Agendar");
  cal.cerrar();
  cal.abrir();
  assert.match(cal.texto(), /Agendando/);
  assert.equal(cal.confirmar(), true);
  cal.cerrar();
  entrar();
  await enCurso;
  cal.asentar();
  assert.equal(cal.cierre(), undefined, "cerrada, el aviso espera a que la abran");
  cal.abrir();
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00/);
  assert.deepEqual([cal.citas(), cal.cierre()?.plazo], [1, 2000]);
});

test("si la hoja ya no esta a la vista cuando termina de guardar, el resultado se dice fuera de ella", async () => {
  const ocupada = { appointments: { status: 409, body: { code: "23505", message: "duplicate key" } } };
  for (const irse of ["cerrar", "desmontar"] as const) {
    for (const { errores, sesion, sale } of [
      { errores: undefined, sesion: { id: COMPRA }, sale: /^¡Cita agendada!\|\S+,? 15 a las 10:00$/ },
      { errores: ocupada, sesion: { id: COMPRA }, sale: /^Ese horario acaba de ocuparse/ },
      { errores: undefined, sesion: null, sale: /^No pudimos comprobar tu sesión/ },
    ]) {
      let contestar = (_: unknown) => {};
      const cal = await agendador({
        tablas: { appointments: [{ id: "c1" }] }, errores, getUser: () => new Promise((listo) => { contestar = listo; }),
      });
      await cal.tocar("10:00 AM - 11:00 AM");
      const guardando = cal.tocar("Confirmar y Agendar");
      cal[irse]();
      contestar({ data: { user: sesion } });
      await guardando;
      await new Promise((listo) => setTimeout(listo, 20));
      const [aviso, ...otros] = cal.avisos();
      assert.match(aviso?.join("|") ?? "sin aviso", sale, irse);
      assert.deepEqual(otros, []);
    }
  }
});

test("con la hoja a la vista el resultado sale en ella, sin aviso aparte", async () => {
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.texto(), /¡Cita agendada!/);
  assert.deepEqual(cal.avisos(), []);
});

test("una hora que paso con la hoja abierta ya no se agenda", async () => {
  // Elegida a las 9:59 y confirmada a las 10:05, en Puebla.
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T09:59:00-06:00") });
  try {
    const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } }, "22");
    await cal.tocar("10:00 AM - 11:00 AM");
    mock.timers.setTime(Date.parse("2026-12-22T10:05:00-06:00"));
    await cal.tocar("Confirmar y Agendar");
    assert.equal(cal.agendo(), false);
    assert.match(cal.alerta(), /Ese horario ya pasó/);
    assert.deepEqual(cal.horarios(), ["11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
    assert.equal(cal.confirmar(), true, "hay que elegir otro");
  } finally {
    mock.timers.reset();
  }
});

/** De 8:30 PM a 2:00 AM: el ultimo turno ya es del dia siguiente. */
const NOCHE: [string, string, number] = ["20:30", "02:00", 60];

test("la cita de madrugada se guarda en su dia y con horas que existen", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T09:00:00-06:00") });
  try {
    const avisos: object[] = [];
    const abrir = () => agendador({
      horario: NOCHE, tablas: { appointments: [{ id: "c1" }] }, avisar: async (cita) => { avisos.push(cita); return {}; },
    }, "31");

    // Termina a las 12:30 AM: antes mandaba «24:30» y la base no la aceptaba nunca.
    const antes = await abrir();
    await antes.tocar("11:30 PM - 12:30 AM");
    await antes.tocar("Confirmar y Agendar");
    assert.deepEqual(antes.guardada(), ["2026-12-31", "23:30", "00:30"]);

    // Empieza a las 12:30 AM: ya es viernes 1, y antes quedaba guardada el jueves 31.
    const despues = await abrir();
    const madrugada = despues.horarios().at(-1) ?? "";
    assert.match(madrugada, /^12:30 AM - 1:30 AM \(viernes,? 1\)$/);
    await despues.tocar(madrugada);
    await despues.tocar("Confirmar y Agendar");
    assert.deepEqual(despues.guardada(), ["2027-01-01", "00:30", "01:30"]);
    assert.match(despues.texto(), /¡Cita agendada!viernes,? 1 a las 00:30/);
    assert.deepEqual(
      avisos.map((cita) => { const { fecha, hora } = cita as { fecha: string; hora: string }; return [fecha, hora]; }),
      [["2026-12-31", "23:30"], ["2027-01-01", "00:30"]],
    );
  } finally {
    mock.timers.reset();
  }
});

test("de esta noche se ofrecen tambien las horas de despues de medianoche", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T22:00:00-06:00") });
  try {
    const cal = await agendador({ horario: NOCHE, tablas: { appointments: [{ id: "c1" }] } }, "22");
    assert.deepEqual(cal.horarios().map((nombre) => nombre.split(" - ")[0]), ["10:30 PM", "11:30 PM", "12:30 AM"]);
    await cal.tocar(cal.horarios().at(-1) ?? "");
    await cal.tocar("Confirmar y Agendar");
    assert.deepEqual(cal.guardada(), ["2026-12-23", "00:30", "01:30"]);
  } finally {
    mock.timers.reset();
  }
});

test("un horario que se cruza con una cita sale ocupado, aunque no empiecen igual", async () => {
  // Quedo una cita de 10:30 a 11:00 y quien vende cambio la duracion: ahora los turnos son de 10:00 y de 11:00.
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo), "10:30", "11:00")] }) } });
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
});

test("los turnos que caen dentro de una cita mas larga salen ocupados", async () => {
  // La cita es de 9:30 a 11:30, de cuando los turnos eran de dos horas.
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo), "09:30", "11:30")] }) } });
  assert.deepEqual(cal.horarios(), ["Ocupado", "Ocupado", "Ocupado", "12:00 PM - 1:00 PM"]);
});

test("una cita de anoche que termina hoy ocupa la primera hora de hoy", async () => {
  const cal = await agendador({
    horario: ["00:00", "03:00", 60],
    // De 11:30 PM del 14 a 12:30 AM del 15.
    rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo).replace(/15$/, "14"), "23:30", "00:30")] }) },
  });
  assert.deepEqual(cal.horarios(), ["Ocupado", "1:00 AM - 2:00 AM", "2:00 AM - 3:00 AM"]);
});

test("si la hora elegida resulta ocupada cuando llega la lista, no se puede confirmar", async () => {
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({
    status: 200, body: elDia(cuerpo).endsWith("-16") ? [apartado(elDia(cuerpo), "10:30", "11:00")] : [],
  }) } });
  await cal.tocar("16");
  cal.asentar();
  // La lista del 16 todavia no llega.
  const eleccion = cal.tocar("10:00 AM - 11:00 AM");
  await eleccion;
  await new Promise((listo) => setTimeout(listo, 20));
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
  assert.equal(cal.desactivado("Confirmar y Agendar"), true);
});

test("la que termina pasada la medianoche mira tambien las citas del dia siguiente", async () => {
  const cal = await agendador({
    horario: ["20:30", "00:30", 60],
    rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo).replace(/15$/, "16"), "00:00", "01:00")] }) },
  });
  assert.deepEqual(cal.horarios(), ["8:30 PM - 9:30 PM", "9:30 PM - 10:30 PM", "10:30 PM - 11:30 PM", "Ocupado"]);
});

test("las horas de madrugada se revisan en el dia que les toca", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T09:00:00-06:00") });
  try {
    const cal = await agendador({
      horario: NOCHE,
      rpc: { get_booked_ranges: () => ({
        status: 200, body: [apartado("2026-12-31", "21:30", "22:30"), apartado("2027-01-01", "00:30", "01:30")],
      }) },
    }, "31");
    assert.deepEqual(cal.horarios(), ["8:30 PM - 9:30 PM", "Ocupado", "10:30 PM - 11:30 PM", "11:30 PM - 12:30 AM", "Ocupado"]);
  } finally {
    mock.timers.reset();
  }
});
