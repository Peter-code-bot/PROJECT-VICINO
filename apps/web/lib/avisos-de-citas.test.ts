/**
 * Los avisos de una cita, en los archivos reales:
 *
 *   - quien cancela no deja plantada a la otra persona: le llega un aviso en
 *     la campana y un mensaje en el chat, que es el que suena en el telefono;
 *   - el agendador enseña los horarios que ya aparto otra persona;
 *   - «Confirmar y Agendar» siempre contesta algo, tambien sin sesion.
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

/** El agendador abierto, con un servicio de 9:00 a 13:00 en turnos de una hora. */
async function agendador(
  { getUser, avisar = async () => ({}), ...opciones }: Partial<OpcionesSupabaseFalso> & {
    getUser?: () => Promise<unknown>; avisar?: () => Promise<object>;
  },
  dia?: string,
) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: COMPRA }, rpc: { get_booked_slots: () => ({ status: 200, body: [] }) }, ...opciones,
  });
  const pintor = pintorDeCliente();
  let efectos: Array<() => unknown> = [];
  let cierre: (() => void) | undefined;
  const { AppointmentScheduler } = await cargarReal<{ AppointmentScheduler: (props: object) => unknown }>("components/product/appointment-scheduler.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (hacer: () => unknown) => { efectos.push(hacer); } },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
      "@/lib/supabase/client": {
        createClient: () => (getUser ? { ...cliente, auth: { getUser } } : cliente),
      },
      "@/app/(marketplace)/chat/actions": { avisarCitaEnChat: avisar },
    },
    globales: {
      console: { ...console, error: () => {}, warn: () => {} },
      setTimeout: (hacer: () => void) => { cierre = hacer; return 1; },
      clearTimeout: () => { cierre = undefined; },
    },
  });
  const pintado = pintor.montar(AppointmentScheduler, {
    open: true, onClose: () => {},
    product: {
      id: "p1", titulo: "Corte de pelo", creador_id: VENDE,
      appointment_start_time: "09:00", appointment_end_time: "13:00", appointment_duration_minutes: 60,
    },
  });
  // Sin dia, el 15 del mes que viene: no ha pasado, corra cuando corra la prueba.
  if (!dia) {
    const flechas = buscarElementos(pintado.arbol(), "button").filter((b) => textoDe(b) === "");
    (flechas.at(-1)?.props?.onClick as () => void)();
  }
  await pintado.tocar(dia ?? "15");
  /** Corre los efectos de la ultima pintada y da lo que devuelven: sus limpiezas. */
  const correrEfectos = () => {
    efectos = [];
    pintado.arbol();
    return efectos.map((hacer) => hacer());
  };
  correrEfectos();
  for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo));
  return {
    horarios: () => pintado.botones().filter((nombre) => /Ocupado|^\d+:\d\d (AM|PM) - /.test(nombre)),
    tocar: (nombre: string) => pintado.tocar(nombre),
    alerta: () => buscarElementos(pintado.arbol(), "p").filter((p) => p.props?.role === "alert").map(textoDe).join(""),
    texto: () => textoDe(pintado.arbol()),
    confirmar: () => buscarElementos(pintado.arbol(), "button").find((b) => /Agendar|Agendando/.test(textoDe(b)))?.props?.disabled,
    desactivado: (boton: string) => buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b) === boton)?.props?.disabled,
    correrEfectos,
    seVaACerrar: () => cierre !== undefined,
    agendo: () => peticiones.some(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments"),
  };
}

test("los horarios que aparto otra persona salen ocupados", async () => {
  // La tabla solo deja leer las citas propias: los horarios de los demas los da get_booked_slots.
  const cal = await agendador({ rpc: { get_booked_slots: () => ({ status: 200, body: [{ appointment_start: "10:00:00" }] }) } });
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

test("el cierre automatico es de esta hoja: si se cierra antes, no cierra la siguiente", async () => {
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  const limpiezas = cal.correrEfectos();
  assert.equal(cal.seVaACerrar(), true);
  for (const limpiar of limpiezas) (limpiar as (() => void) | undefined)?.();
  assert.equal(cal.seVaACerrar(), false);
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

test("al cerrar la hoja se vacia: despues de una cita se puede agendar otra", async () => {
  // Montada siempre, al abrirla de nuevo seguia diciendo «¡Cita agendada!».
  const pintor = pintorDeCliente();
  const Hoja = () => null;
  const { AppointmentButton } = await cargarReal<{ AppointmentButton: (props: object) => unknown }>("components/product/appointment-button.tsx", {
    aislarEntrada: { reales: [] },
    stubs: { react: pintor.react, "./appointment-scheduler": { AppointmentScheduler: Hoja } },
  });
  const pintado = pintor.montar(AppointmentButton, { product: { id: "p1" } });
  const hojas = () => buscarElementos(pintado.arbol(), Hoja);
  assert.equal(hojas().length, 0);
  await pintado.tocar("Agendar cita");
  assert.equal(hojas().length, 1);
  (hojas()[0]?.props?.onClose as () => void)();
  assert.equal(hojas().length, 0);
});
